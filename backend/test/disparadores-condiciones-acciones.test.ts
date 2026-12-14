import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import {
  cumplenCondiciones,
  fraseAccion,
  fraseCondicionExtra,
  fraseCuando,
  fraseDisparador,
  validarEntradaDisparador,
  type CondicionExtraValidada,
  type PipelineVista,
} from '../../contratos/src/index';
import { CasosDisparadores } from '../src/modulos/pipeline-asesoras/casos-disparadores';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { cuerpoAvisoDisparador, ramaQueToca } from '../src/modulos/pipeline-asesoras/disparadores';
import { MotorDisparadores } from '../src/modulos/pipeline-asesoras/motor-disparadores';
import type { PersonaPipeline } from '../src/modulos/pipeline-asesoras/persona-de-conversacion';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorValidacion } from '../src/nucleo/errores-http';
import { VerificadorFirma } from '../src/nucleo/firma-webhook';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearLead, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Disparadores con condiciones «y / o», «si no se cumple», varias acciones en orden y el aviso a otro sistema (migración
 * 174), contra PostgreSQL real (PGlite) y con dobles: ninguna prueba sale a la red.
 *
 * Lo que se fija:
 * - la validación: lista de acciones (de 1 a 5), «si no se cumple» solo con condiciones, el aviso solo a https con una
 *   clave de 16 a 200 caracteres, nunca con las palabras de un mensaje ni con etiquetas sensibles; la forma de siempre
 *   (una acción en el cuerpo) sigue valiendo;
 * - las reglas puras: «y» y «o», la rama (fijada no cambia), el cuerpo del aviso solo con lo elegido, la frase;
 * - los casos: la clave del aviso se guarda cifrada, nunca vuelve en la vista ni en la auditoría (ni la ruta de la URL);
 *   un disparador guardado sin lista usa su acción de siempre y la migración lo copia a la lista;
 * - el motor: acciones en orden; el aviso firmado (HMAC-SHA256) con solo identificadores; un fallo del aviso se
 *   reintenta sin repetir lo hecho; la rama «si» o «si no» según las condiciones, y «omitida» si no hay nada para ese caso.
 * Todo dato es inventado ([EJEMPLO]).
 */

const SECRETO = 'clave-de-ejemplo-muy-larga-123';
const UUID_A = '00000000-0000-4000-8000-0000000000aa';
const UUID_B = '00000000-0000-4000-8000-0000000000bb';
const HORA = 3_600_000;

/** Cifra de verdad (cambia el texto) y se puede abrir: así se ve que lo guardado no es la clave. */
const cifradorDoble = {
  cifrar: (t: string) => `cifrado:${Buffer.from(t).toString('base64')}`,
  descifrar: (s: string) => Buffer.from(s.slice('cifrado:'.length), 'base64').toString(),
};

describe('Disparadores · reglas puras de condiciones y acciones', () => {
  it('validación: lista de acciones, «si no se cumple» y el aviso a otro sistema', () => {
    const base = { nombre: 'Sin respuesta [EJEMPLO]', condicion: 'sin_respuesta', horas: 24 };
    const aviso = { tipo: 'webhook', url: 'https://crm.ejemplo.com/avisos', campos: ['persona', 'conversacion', 'persona'], secreto: SECRETO };
    const ok = validarEntradaDisparador({
      ...base,
      acciones: [{ tipo: 'etiqueta', etiqueta: 'Seguimiento' }, aviso],
      condiciones: [{ tipo: 'etapa', etapaId: UUID_A }, { tipo: 'tiene_etiqueta', etiqueta: 'VIP' }],
      combinar: 'o',
      accionesSiNo: [{ tipo: 'nota', nota: 'No es vip.' }],
    });
    assert.deepEqual(ok.detalles, []);
    assert.equal(ok.valor?.accion, 'etiqueta', 'la primera acción, también en los campos de siempre');
    assert.equal(ok.valor?.etiqueta, 'seguimiento');
    assert.deepEqual(ok.valor?.acciones[1]?.campos, ['conversacion', 'persona'], 'en el orden de la lista, sin repetir');
    assert.equal(ok.valor?.combinar, 'o');
    assert.equal(ok.valor?.condiciones[1]?.etiqueta, 'vip');

    // La forma de siempre sigue valiendo.
    const vieja = validarEntradaDisparador({ ...base, accion: 'nota', nota: 'n' });
    assert.deepEqual(vieja.valor?.acciones.map(a => [a.tipo, a.nota]), [['nota', 'n']]);

    const rechaza = (cuerpo: Record<string, unknown>, patron: RegExp, por: string) => {
      const r = validarEntradaDisparador({ ...base, ...cuerpo });
      assert.equal(r.valor, null, por);
      assert.ok(r.detalles.some(d => patron.test(d.mensaje)), `${por}: ${JSON.stringify(r.detalles)}`);
    };
    rechaza({ acciones: [{ tipo: 'nota', nota: 'n' }], accionesSiNo: [{ tipo: 'nota', nota: 'm' }] }, /necesita al menos una condición/, 'si no sin condiciones');
    rechaza({ accion: 'nota', nota: 'n', acciones: [{ tipo: 'nota', nota: 'n' }] }, /dentro de la lista/, 'las dos formas a la vez');
    rechaza({ acciones: [] }, /al menos una acción/, 'lista vacía');
    rechaza({ acciones: Array.from({ length: 6 }, () => ({ tipo: 'nota', nota: 'n' })) }, /Como máximo 5/, 'seis acciones');
    rechaza({ acciones: [{ ...aviso, url: 'http://crm.ejemplo.com' }] }, /https/, 'sin https');
    rechaza({ acciones: [{ ...aviso, url: 'https://usuario:clave@crm.ejemplo.com' }] }, /usuario ni contraseña/, 'usuario en la URL');
    rechaza({ acciones: [{ ...aviso, secreto: 'corta' }] }, /clave para firmar/, 'clave corta');
    rechaza({ acciones: [{ ...aviso, campos: ['telefono'] }] }, /de la lista/, 'un campo que no está en la lista');
    rechaza({ condicion: 'mensaje', horas: undefined, palabras: ['precio'], acciones: [aviso] }, /dato de salud/, 'aviso por palabras de un mensaje');
    rechaza({ acciones: [{ tipo: 'nota', nota: 'n', url: 'https://x.ejemplo.com' }] }, /no aplica/, 'URL en una nota');
    rechaza({ acciones: [{ tipo: 'nota', nota: 'n' }], condiciones: [{ tipo: 'etapa' }] }, /Elige la etapa/, 'condición sin etapa');
  });

  it('«y» y «o», la rama y el cuerpo del aviso solo con lo elegido; la frase se lee', () => {
    const h = { etapaId: UUID_A, etiquetas: ['vip'], temperatura: 'tibio' as const };
    const enA: CondicionExtraValidada = { tipo: 'etapa', etapaId: UUID_A, etiqueta: null, temperatura: null };
    const enB: CondicionExtraValidada = { ...enA, etapaId: UUID_B };
    const vip: CondicionExtraValidada = { tipo: 'tiene_etiqueta', etapaId: null, etiqueta: 'vip', temperatura: null };
    const noVip: CondicionExtraValidada = { ...vip, tipo: 'no_tiene_etiqueta' };
    assert.equal(cumplenCondiciones([], 'y', h), true);
    assert.equal(cumplenCondiciones([enA, vip], 'y', h), true);
    assert.equal(cumplenCondiciones([enB, vip], 'y', h), false);
    assert.equal(cumplenCondiciones([enB, vip], 'o', h), true);
    assert.equal(cumplenCondiciones([enB, noVip], 'o', h), false);
    assert.equal(cumplenCondiciones([{ tipo: 'temperatura', etapaId: null, etiqueta: null, temperatura: 'tibio' }], 'y', h), true);

    assert.equal(ramaQueToca('si_no', [enA], 'y', h, true), 'si_no', 'un reintento no cambia de rama');
    assert.equal(ramaQueToca(null, [], 'y', null, false), 'si');
    assert.equal(ramaQueToca(null, [enB], 'y', h, true), 'si_no');
    assert.equal(ramaQueToca(null, [enB], 'y', h, false), null);

    const cuerpo = cuerpoAvisoDisparador(['persona'], {
      ejecucionId: 'e-1',
      disparadorId: 'd-1',
      disparadorNombre: 'Seguimiento [EJEMPLO]',
      rama: 'si',
      paso: 2,
      ocurridoEn: '2026-11-27T15:00:00.000Z',
      conversacionId: 50,
      persona: { tipo: 'lead', id: UUID_A },
      etapa: { pipelineId: UUID_B, etapaId: UUID_A },
      lineaId: 4,
      temperatura: 'tibio',
    });
    assert.deepEqual(Object.keys(cuerpo), ['evento', 'id', 'paso', 'rama', 'ocurridoEn', 'disparador', 'persona'], 'solo lo elegido');

    assert.equal(
      fraseDisparador({
        cuando: fraseCuando({ condicion: 'mensaje', palabras: ['precio', 'cuanto cuesta'], modoPalabras: 'alguna', horas: null, temperatura: null, origen: null, salvoEtiqueta: null }),
        condiciones: [fraseCondicionExtra(enA, 'Interesada'), fraseCondicionExtra(vip)],
        combinar: 'y',
        acciones: [fraseAccion({ tipo: 'etiqueta', etiqueta: 'pregunto-precio' }), fraseAccion({ tipo: 'mover_etapa' }, 'Quiere agendar')],
        siNo: [fraseAccion({ tipo: 'nota' })],
      }),
      'Si llega un mensaje con «precio» o «cuanto cuesta», y además está en «Interesada» y tiene la etiqueta «vip», entonces pone la etiqueta «pregunto-precio» y mueve a «Quiere agendar». Si no se cumple, deja una nota interna.',
    );
  });
});

//****  Con base de datos  ****//

let pg: PGlite;
let cuentaId: string;
let admin: Contexto;
const db = () => baseConTransaccion(pg);
const casosPipeline = () => new CasosPipelineAsesoras(db() as never, cifradorTransparente as never, new Auditor(db() as never), { resolver: async () => assert.fail('no se consulta Chatwoot') } as never);
const lecturaDisponible = { estado: () => ({ disponible: true, bandejas: [{ id: 4, nombre: 'Línea B [EJEMPLO]' }] }) };
const casos = (cifrador: unknown = cifradorDoble) =>
  new CasosDisparadores(db() as never, new Auditor(db() as never), lecturaDisponible as never, { configurada: () => true, equipos: async () => [] } as never, cifrador as never);

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  admin = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Administración [EJEMPLO]', ['ADMIN']));
});

after(async () => {
  await pg?.close();
});

afterEach(async () => {
  await pg.query(`DELETE FROM disparador_ejecuciones`);
  await pg.query(`DELETE FROM disparadores`);
});

async function pipelineCon(etapas: string[]): Promise<PipelineVista> {
  let p = await casosPipeline().crearPipeline(admin, { nombre: `Condiciones ${randomUUID().slice(0, 6)} [EJEMPLO]`, equipo: 'contact_center', tipoPersona: 'lead' });
  for (const e of etapas) p = await casosPipeline().crearEtapa(admin, p.id, { nombre: e });
  return p;
}

describe('Disparadores · casos: guardar condiciones, acciones y la clave del aviso', () => {
  it('la clave se guarda cifrada y no vuelve; la auditoría lleva el dominio, no la ruta; nunca a la red interna', async () => {
    const p = await pipelineCon(['Interesada']);
    const d = await casos().crear(admin, {
      nombre: 'Avisar [EJEMPLO]',
      condicion: 'sin_respuesta',
      horas: 2,
      condiciones: [{ tipo: 'etapa', etapaId: p.etapas[0]!.id }],
      acciones: [
        { tipo: 'etiqueta', etiqueta: 'seguimiento' },
        { tipo: 'webhook', url: 'https://crm.ejemplo.com/avisos/ruta-privada', campos: ['persona'], secreto: SECRETO },
      ],
      accionesSiNo: [{ tipo: 'nota', nota: 'Fuera de Interesada.' }],
    });
    assert.equal(d.accion, 'etiqueta');
    assert.equal(d.etiqueta, 'seguimiento');
    assert.deepEqual(d.acciones.map(a => a.tipo), ['etiqueta', 'webhook']);
    assert.equal(d.acciones[1]!.tieneSecreto, true);
    assert.equal(d.condiciones[0]!.etapaNombre, 'Interesada');
    assert.deepEqual(d.accionesSiNo.map(a => a.nota), ['Fuera de Interesada.']);
    const vistas = JSON.stringify([d, await casos().listar(admin)]);
    assert.ok(!vistas.includes(SECRETO) && !vistas.includes('cifrado:'), 'la clave no sale en la vista');
    const guardado = (await pg.query<{ t: string }>(`SELECT acciones::text AS t FROM disparadores WHERE id = $1`, [d.id])).rows[0]!.t;
    assert.ok(guardado.includes('cifrado:') && !guardado.includes(SECRETO), 'guardada cifrada');
    const auditoria = (await pg.query<{ t: string }>(`SELECT coalesce(string_agg(despues::text, ' '), '') AS t FROM auditoria WHERE recurso = 'disparador'`)).rows[0]!.t;
    assert.ok(auditoria.includes('crm.ejemplo.com'));
    assert.ok(!auditoria.includes(SECRETO) && !auditoria.includes('ruta-privada'), 'ni la clave ni la ruta en la auditoría');

    const conAviso = (url: string) => ({ nombre: 'x [EJEMPLO]', condicion: 'sin_respuesta', horas: 2, acciones: [{ tipo: 'webhook', url, campos: [], secreto: SECRETO }] });
    await assert.rejects(casos().crear(admin, conAviso('https://10.0.0.5/avisos')), ErrorValidacion, 'IP privada');
    await assert.rejects(casos().crear(admin, conAviso('https://crm-api/avisos')), ErrorValidacion, 'servicio interno');
    await assert.rejects(casos(null).crear(admin, conAviso('https://crm.ejemplo.com/a')), ErrorValidacion, 'sin cifrado no se guarda la clave');
  });

  it('con «activo: false» nace pausada; «asignar» solo acepta y ofrece personas que atienden leads', async () => {
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]', ['ASESOR']);
    const profesional = await crearUsuario(pg, cuentaId, 'Profesional [EJEMPLO]', ['PROFESIONAL']);
    const auditoria = await crearUsuario(pg, cuentaId, 'Auditoría [EJEMPLO]', ['AUDITORIA']);
    const asignarA = (usuarioId: string, extra: Record<string, unknown> = {}) => ({
      nombre: `Asignar ${randomUUID().slice(0, 4)} [EJEMPLO]`,
      condicion: 'sin_respuesta',
      horas: 2,
      acciones: [{ tipo: 'asignar', usuarioId }],
      ...extra,
    });

    const pausada = await casos().crear(admin, asignarA(asesora, { activo: false }));
    assert.equal(pausada.activo, false);
    assert.equal((await pg.query<{ activo: boolean }>(`SELECT activo FROM disparadores WHERE id = $1`, [pausada.id])).rows[0]?.activo, false);
    assert.equal((await casos().crear(admin, asignarA(asesora))).activo, true, 'sin decirlo, activa como siempre');
    // «activo» que no es sí o no: dice qué campo falla y qué espera, al crear y al editar.
    const diceElCampo = (e: unknown) => {
      assert.ok(e instanceof ErrorValidacion);
      assert.doesNotMatch(e.message, /Valor inválido/);
      assert.deepEqual(e.detalles, [{ campo: 'activo', mensaje: 'Sí o no.' }]);
      return true;
    };
    await assert.rejects(casos().crear(admin, asignarA(asesora, { activo: 'no' })), diceElCampo);
    await assert.rejects(casos().editar(admin, pausada.id, { activo: 'no' }), diceElCampo);

    for (const sinLeads of [profesional, auditoria]) {
      await assert.rejects(casos().crear(admin, asignarA(sinLeads)), (e: Error) => e instanceof ErrorValidacion && /no atiende leads/.test(e.message));
    }
    const personas = (await casos().opciones(admin)).personas ?? [];
    assert.deepEqual(
      [asesora, profesional, auditoria].map(id => personas.find(p => p.id === id)?.conLeads),
      [true, false, false],
    );
  });


});

//****  El motor, con dobles  ****//

interface Llamada {
  url: string;
  cabeceras: Record<string, string>;
  cuerpo: string;
}

function motor(o: { respuestas?: number[]; persona?: PersonaPipeline | null; etiquetasDe?: Record<number, string[]>; conversaciones?: unknown[] } = {}) {
  const etiquetas: { conversacion: number; poner: readonly string[] }[] = [];
  const notas: { conversacion: number; texto: string }[] = [];
  const avisos: Llamada[] = [];
  const respuestas = [...(o.respuestas ?? [])];
  const lectura = {
    estado: () => ({ disponible: true }),
    todas: () => o.conversaciones ?? [],
    conversacion: (id: number) => ({ asignadaA: null, bandejaId: 4, etiquetas: o.etiquetasDe?.[id] ?? [] }),
    alMensajesEntrantes: () => undefined,
  };
  const chatwoot = {
    configurada: () => true,
    async cambiarEtiquetas(conversacion: number, _q: readonly string[], poner: readonly string[]) {
      etiquetas.push({ conversacion, poner });
    },
    equipos: async () => [],
    asignarEquipo: async () => assert.fail('no se pasa a ningún equipo'),
  };
  const notasDoble = {
    async notaPrivada(conversacion: number, texto: string) {
      notas.push({ conversacion, texto });
      return 1;
    },
  };
  const personas = { resolver: async (_c: string, conversacion: unknown) => ({ conversacionId: Number(conversacion), persona: o.persona ?? null }) };
  const webhook = {
    async enviar(url: string, datos: { cabeceras: Record<string, string>; cuerpo: string }) {
      avisos.push({ url, cabeceras: datos.cabeceras, cuerpo: datos.cuerpo });
      return { estado: respuestas.shift() ?? 200 };
    },
  };
  const m = new MotorDisparadores(
    db() as never,
    { modoProceso: 'api' } as never,
    lectura as never,
    chatwoot as never,
    notasDoble as never,
    personas as never,
    { moverPorDisparador: async () => assert.fail('no se mueve') } as never,
    webhook as never,
    cifradorDoble as never,
  );
  m.entorno = { CRM_DISPARADORES: 'encendido' };
  return { motor: m, etiquetas, notas, avisos };
}

/** Una conversación abierta en la que el negocio escribió hace 3 horas y el cliente no ha respondido. */
function sinRespuesta(id: number, ahora: number) {
  return { id, bandejaId: 4, estado: 'open', creadaEn: ahora - 10 * HORA, ultimaActividad: ahora - 3 * HORA, ultimoEntrante: ahora - 4 * HORA, ultimoNegocio: ahora - 3 * HORA, ficha: null, identidadHash: null, anuncio: null };
}

async function crearSinRespuesta(cuerpo: Record<string, unknown>): Promise<string> {
  const d = await casos().crear(admin, { nombre: 'Sin respuesta [EJEMPLO]', condicion: 'sin_respuesta', horas: 2, ...cuerpo });
  await pg.query(`UPDATE disparadores SET activo_desde = now() - interval '1 day' WHERE id = $1`, [d.id]);
  return d.id;
}

async function ejecuciones() {
  return (
    await pg.query<{ id: string; estado: string; rama: string | null; pasos: { orden: number; tipo: string; estado: string; detalle: string }[]; ultimo_error: string | null; chatwoot_conversacion_id: number }>(
      `SELECT id, estado, rama, pasos, ultimo_error, chatwoot_conversacion_id FROM disparador_ejecuciones ORDER BY chatwoot_conversacion_id`,
    )
  ).rows;
}

describe('Disparadores · el motor con varias acciones, condiciones y el aviso', () => {
  it('acciones en orden; el aviso va firmado y solo con lo elegido; si falla, se reintenta sin repetir lo hecho', async () => {
    const leadId = await crearLead(pg, cuentaId);
    await crearSinRespuesta({
      acciones: [
        { tipo: 'etiqueta', etiqueta: 'seguimiento' },
        { tipo: 'webhook', url: 'https://crm.ejemplo.com/avisos', campos: ['conversacion', 'persona'], secreto: SECRETO },
        { tipo: 'nota', nota: 'Avisado al otro sistema.' },
      ],
    });
    const ahora = Date.now();
    const { motor: m, etiquetas, notas, avisos } = motor({ respuestas: [500, 200], persona: { tipo: 'lead', id: leadId }, conversaciones: [sinRespuesta(70, ahora)] });

    const primera = await m.ejecutar(new Date(ahora));
    assert.equal(primera.reintentos, 1);
    let [fila] = await ejecuciones();
    assert.equal(fila!.estado, 'pendiente');
    assert.deepEqual(fila!.pasos.map(p => [p.tipo, p.estado]), [['etiqueta', 'hecha'], ['webhook', 'error']]);
    assert.match(fila!.pasos[1]!.detalle, /respondió 500/);
    assert.deepEqual(notas, [], 'la nota espera a que el aviso salga');

    await m.ejecutar(new Date(ahora + 2 * 60_000));
    [fila] = await ejecuciones();
    assert.equal(fila!.estado, 'hecha');
    assert.equal(fila!.rama, 'si');
    assert.deepEqual(fila!.pasos.map(p => [p.orden, p.tipo, p.estado]), [[1, 'etiqueta', 'hecha'], [2, 'webhook', 'hecha'], [3, 'nota', 'hecha']]);
    assert.equal(fila!.pasos[1]!.detalle, 'Respondió 200.');
    assert.deepEqual(etiquetas, [{ conversacion: 70, poner: ['seguimiento'] }], 'la etiqueta no se repite');
    assert.deepEqual(notas, [{ conversacion: 70, texto: 'Disparador «Sin respuesta [EJEMPLO]»: Avisado al otro sistema.' }]);

    assert.equal(avisos.length, 2);
    for (const aviso of avisos) {
      assert.equal(aviso.url, 'https://crm.ejemplo.com/avisos');
      assert.equal(aviso.cabeceras['X-CRM-Idempotencia'], `${fila!.id}:2`, 'el reintento lleva la misma marca');
      assert.equal(aviso.cabeceras['X-CRM-Evento'], 'disparador');
      const marca = aviso.cabeceras['X-CRM-Marca-Tiempo']!;
      assert.equal(aviso.cabeceras['X-CRM-Firma'], `sha256=${new VerificadorFirma(SECRETO).calcular(aviso.cuerpo, marca)}`);
      const cuerpo = JSON.parse(aviso.cuerpo) as Record<string, unknown>;
      assert.deepEqual(Object.keys(cuerpo), ['evento', 'id', 'paso', 'rama', 'ocurridoEn', 'disparador', 'conversacion', 'persona']);
      assert.deepEqual(cuerpo['conversacion'], { id: 70 });
      assert.deepEqual(cuerpo['persona'], { tipo: 'lead', id: leadId });
      assert.ok(!aviso.cuerpo.includes('seguimiento') && !aviso.cuerpo.includes('Avisado'), 'ni etiquetas ni notas');
    }
  });

  it('«y además»: si se cumple, «entonces»; si no, «si no se cumple»; sin nada para ese caso, omitida', async () => {
    await crearSinRespuesta({
      condiciones: [{ tipo: 'tiene_etiqueta', etiqueta: 'vip' }],
      acciones: [{ tipo: 'etiqueta', etiqueta: 'vip-sin-respuesta' }],
      accionesSiNo: [{ tipo: 'nota', nota: 'No es vip.' }],
    });
    const ahora = Date.now();
    const doble = motor({ etiquetasDe: { 60: ['vip'] }, conversaciones: [sinRespuesta(60, ahora), sinRespuesta(61, ahora)] });
    await doble.motor.ejecutar(new Date(ahora));
    assert.deepEqual(doble.etiquetas, [{ conversacion: 60, poner: ['vip-sin-respuesta'] }]);
    assert.deepEqual(doble.notas.map(n => n.conversacion), [61]);
    assert.deepEqual((await ejecuciones()).map(f => [f.chatwoot_conversacion_id, f.estado, f.rama]), [[60, 'hecha', 'si'], [61, 'hecha', 'si_no']]);

    await pg.query(`DELETE FROM disparador_ejecuciones`);
    await pg.query(`DELETE FROM disparadores`);
    await crearSinRespuesta({ condiciones: [{ tipo: 'temperatura', temperatura: 'caliente' }], acciones: [{ tipo: 'nota', nota: 'Caliente.' }] });
    const sinSiNo = motor({ persona: null, conversaciones: [sinRespuesta(62, ahora)] });
    await sinSiNo.motor.ejecutar(new Date(ahora));
    assert.deepEqual(sinSiNo.notas, []);
    const [omitida] = await ejecuciones();
    assert.equal(omitida!.estado, 'omitida');
    assert.match(omitida!.ultimo_error!, /No se cumplen las condiciones/);
  });
});
