import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import {
  RECETAS_AUTOMATIZACION,
  armarReceta,
  etapaSugerida,
  motivoAutomaticoEnPalabras,
  resolverInterruptor,
  validarEntradaDisparador,
  valorServidorInterruptor,
  type PipelineVista,
} from '../../contratos/src/index';
import { CasosAutomatizaciones } from '../src/modulos/pipeline-asesoras/casos-automatizaciones';
import { CasosDisparadores } from '../src/modulos/pipeline-asesoras/casos-disparadores';
import { CasosPipelineAsesoras } from '../src/modulos/pipeline-asesoras/casos-pipeline-asesoras';
import { HECHA_CON_LA_VERSION_ANTERIOR, MotorDisparadores } from '../src/modulos/pipeline-asesoras/motor-disparadores';
import { accionesEncendidas } from '../src/modulos/pipeline-asesoras/acciones-etapa';
import { cumpleCondicion, disparadoresEncendidos, type DisparadorMotor } from '../src/modulos/pipeline-asesoras/disparadores';
import { fijarDecisionCrm } from '../src/modulos/pipeline-asesoras/interruptores-automatizacion';
import { modoPipelineAuto } from '../src/modulos/pipeline-asesoras/pipeline-automatico';
import { simularRegla, type HechosSimulacion } from '../src/modulos/pipeline-asesoras/simular-regla';
import type { MensajeEnviado, MensajeSaliente, ProveedorMensajeria } from '../src/integraciones/puertos';
import { CasosCampanas } from '../src/modulos/supervision/casos-campanas';
import { ESTADO_ENVIO_CAMPANAS, OPCIONES_ENVIO_CAMPANAS, proveedoresEnvioCampanas, type OpcionesEnvioCampanas } from '../src/modulos/supervision/envio-campanas';
import { TrabajoEnvioCampanas } from '../src/modulos/supervision/trabajo-envio-campanas';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearLead, crearUsuario } from './apoyo-casos';
import { autorizarComercial } from './apoyo-autorizacion';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Automatizaciones del pipeline desde el CRM (migración 180), contra PostgreSQL real (PGlite) y sin red. Datos
 * inventados ([EJEMPLO]). Lo que se fija:
 * - el interruptor: el CRM manda, la variable del servidor frena; sin decisión del CRM, todo como antes;
 * - «el cliente escribió y nadie le responde» (`sin_atender`);
 * - cambiar una regla entera cancela lo que tenía pendiente; encender desde el CRM queda auditado y con freno;
 * - «Probar con una persona» dice qué haría sin ejecutar nada;
 * - el historial dice qué regla movió a la persona; las recetas arman reglas válidas.
 */

const HORA = 3_600_000;

afterEach(() => {
  for (const clave of ['disparadores', 'acciones_etapa', 'pipeline_auto'] as const) fijarDecisionCrm(clave, null);
});

describe('Interruptores · el CRM manda, el servidor frena', () => {
  it('matriz: vacío o «panel» manda el CRM (sin decisión, apagado); «encendido», el CRM (sin decisión, encendido); «apagado», freno', () => {
    assert.equal(valorServidorInterruptor(undefined), 'crm');
    assert.equal(valorServidorInterruptor(' Panel '), 'crm');
    assert.equal(valorServidorInterruptor('ensayo'), 'desconocido');
    assert.equal(valorServidorInterruptor('ensayo', true), 'ensayo');
    assert.deepEqual(resolverInterruptor('crm', null), { encendido: false, editable: true, origen: 'crm' });
    assert.deepEqual(resolverInterruptor('crm', true), { encendido: true, editable: true, origen: 'crm' });
    assert.deepEqual(resolverInterruptor('encendido', null), { encendido: true, editable: true, origen: 'crm' });
    assert.deepEqual(resolverInterruptor('encendido', false), { encendido: false, editable: true, origen: 'crm' });
    assert.deepEqual(resolverInterruptor('apagado', true), { encendido: false, editable: false, origen: 'freno' });
    assert.deepEqual(resolverInterruptor('desconocido', true), { encendido: false, editable: false, origen: 'freno' });

    // Sin decisión del CRM, lo de siempre.
    assert.equal(disparadoresEncendidos({}), false);
    assert.equal(disparadoresEncendidos({ CRM_DISPARADORES: 'encendido' }), true);
    // El CRM enciende; el servidor frena.
    fijarDecisionCrm('disparadores', true);
    assert.equal(disparadoresEncendidos({}), true);
    assert.equal(disparadoresEncendidos({ CRM_DISPARADORES: 'apagado' }), false);
    fijarDecisionCrm('acciones_etapa', false);
    assert.equal(accionesEncendidas({ CRM_PIPELINE_ACCIONES: 'encendido' }), false, 'el CRM apaga aunque el servidor diga encendido');
    // La colocación automática: el ensayo lo pone solo el servidor.
    fijarDecisionCrm('pipeline_auto', true);
    assert.equal(modoPipelineAuto({}), 'encendido');
    assert.equal(modoPipelineAuto({ CRM_PIPELINE_AUTO: 'ensayo' }), 'ensayo');
    assert.equal(modoPipelineAuto({ CRM_PIPELINE_AUTO: 'si' }), 'desconocido');
  });
});

describe('«Escribió y nadie le responde»', () => {
  const d: DisparadorMotor = {
    id: 'd', cuentaId: 'c', nombre: 'Caliente sin atender [EJEMPLO]', condicion: 'sin_atender', palabras: [], modoPalabras: 'alguna', lineas: [],
    horas: 2, temperatura: null, origen: null, etapaCondicionId: null, salvoEtiqueta: null, unaVez: false, accion: 'nota', activoDesde: 0,
  };
  const conv = (o: Record<string, unknown>) => ({ id: 9, bandejaId: 1, estado: 'open', creadaEn: 0, ultimaActividad: 0, ultimoEntrante: null, ultimoNegocio: null, anuncio: false, lead: null, ...o }) as never;
  it('se cumple cuando el último mensaje es suyo y pasó el plazo; no si ya le respondieron o es antes de activarla', () => {
    const ahora = 10 * HORA;
    assert.deepEqual(cumpleCondicion(d, conv({ ultimoEntrante: 7 * HORA, ultimoNegocio: 6 * HORA }), ahora), { clave: `a:${7 * HORA}`, detalle: 'sin atender 2 h' });
    assert.equal(cumpleCondicion(d, conv({ ultimoEntrante: 9 * HORA, ultimoNegocio: 6 * HORA }), ahora), null, 'todavía no pasan 2 horas');
    assert.equal(cumpleCondicion(d, conv({ ultimoEntrante: 7 * HORA, ultimoNegocio: 8 * HORA }), ahora), null, 'ya le respondieron');
    assert.equal(cumpleCondicion({ ...d, activoDesde: 8 * HORA }, conv({ ultimoEntrante: 7 * HORA }), ahora), null, 'escribió antes de activarla');
    assert.equal(cumpleCondicion({ ...d, unaVez: true }, conv({ ultimoEntrante: 7 * HORA }), ahora)?.clave, 'una');
    assert.ok(validarEntradaDisparador({ nombre: 'x', condicion: 'sin_atender', horas: 2, accion: 'nota', nota: 'n' }).valor);
    assert.equal(validarEntradaDisparador({ nombre: 'x', condicion: 'sin_atender', horas: 200, accion: 'nota', nota: 'n' }).valor, null);
  });
});

describe('Probar con una persona (pura)', () => {
  const ETAPA = '11111111-1111-4111-8111-111111111111';
  const SEGUIMIENTO = '22222222-2222-4222-8222-222222222222';
  const etapas = new Map([
    [ETAPA, { nombre: 'Agendada', tipoPersona: 'lead' as const }],
    [SEGUIMIENTO, { nombre: 'Seguimiento', tipoPersona: 'lead' as const }],
  ]);
  const regla = validarEntradaDisparador({
    nombre: 'Tres días [EJEMPLO]',
    condicion: 'en_etapa',
    etapaCondicionId: ETAPA,
    horas: 72,
    acciones: [{ tipo: 'mover_etapa', etapaId: SEGUIMIENTO }, { tipo: 'nota', nota: 'Escríbele.' }],
  }).valor!;
  const persona = (o: Partial<HechosSimulacion> = {}): HechosSimulacion => ({
    nombre: 'Ana [EJEMPLO]',
    tipo: 'lead',
    posicion: { etapaId: ETAPA, etapaNombre: 'Agendada', pipelineNombre: 'Asesorías', movidoEn: 0 },
    conversacion: { abierta: true, etiquetas: [], ultimoEntrante: null, ultimoNegocio: null, anuncio: false },
    lead: null,
    ...o,
  });

  it('se cumple, espera o no, y dice qué haría con cada acción sin hacerla', () => {
    const si = simularRegla(regla, persona(), etapas, 80 * HORA);
    assert.equal(si.pasos[0]!.estado, 'si');
    assert.match(si.resumen, /mueve a «Seguimiento» y deja una nota interna/);
    const espera = simularRegla(regla, persona(), etapas, 10 * HORA);
    assert.equal(espera.pasos[0]!.estado, 'espera');
    assert.match(espera.resumen, /^Todavía no/);
    const otra = simularRegla(regla, persona({ posicion: { etapaId: SEGUIMIENTO, etapaNombre: 'Seguimiento', pipelineNombre: 'Asesorías', movidoEn: 0 } }), etapas, 80 * HORA);
    assert.equal(otra.pasos[0]!.estado, 'no');
    assert.match(otra.resumen, /no haría nada/);
    const sinChat = simularRegla(regla, persona({ conversacion: null }), etapas, 80 * HORA);
    assert.ok(sinChat.pasos.some(p => p.estado === 'no' && /no tiene conversación en Chatwoot/.test(p.texto)), 'la nota no se haría sin conversación');
  });
});

describe('Recetas', () => {
  it('cada receta usa el motor de siempre y arma una regla válida con las etapas propuestas por nombre', () => {
    const etapas = [
      { id: '33333333-3333-4333-8333-333333333333', nombre: 'Asesoría agendada' },
      { id: '44444444-4444-4444-8444-444444444444', nombre: 'Seguimiento' },
      { id: '55555555-5555-4555-8555-555555555555', nombre: 'No asistió' },
    ];
    for (const receta of RECETAS_AUTOMATIZACION) {
      // El equipo de «Repartir los leads calientes» se elige en el editor; aquí, uno cualquiera.
      const elegidas = { ...Object.fromEntries(receta.etapas.map(h => [h.clave, etapaSugerida(h, etapas)])), equipo: '77777777-7777-4777-8777-777777777777' };
      for (const h of receta.etapas) assert.ok(elegidas[h.clave], `${receta.id}: propone «${h.pregunta}»`);
      const armada = armarReceta(receta, elegidas)!;
      if (armada.tipo === 'etiqueta') {
        assert.equal(armada.entrada.etapaId, etapas[0]!.id);
        continue;
      }
      const { valor, detalles } = validarEntradaDisparador(armada.entrada);
      assert.ok(valor, `${receta.id}: ${detalles.map(x => x.mensaje).join(' ')}`);
      // «Que además le llegue un WhatsApp»: los recordatorios suman el mensaje automático al final; los demás, nada.
      const conWhatsapp = armarReceta(receta, elegidas, { campanaId: '66666666-6666-4666-8666-666666666666' });
      const ultima = conWhatsapp?.tipo === 'disparador' ? conWhatsapp.entrada.acciones?.at(-1) : null;
      if (receta.whatsapp) {
        assert.equal(ultima?.tipo, 'plantilla', `${receta.id}: suma el WhatsApp`);
        assert.ok(validarEntradaDisparador(conWhatsapp!.entrada).valor, `${receta.id}: sigue siendo válida con el WhatsApp`);
        assert.match(receta.whatsapp.cuerpo, /^Hola \{\{1\}\},/, `${receta.id}: saluda por el primer nombre`);
        assert.match(receta.whatsapp.plantilla, /^[a-z0-9_]+$/, `${receta.id}: nombre de plantilla como lo pide Meta`);
      } else {
        assert.notEqual(ultima?.tipo, 'plantilla', `${receta.id}: no le escribe al cliente`);
      }
    }
    assert.deepEqual(
      RECETAS_AUTOMATIZACION.filter(r => r.whatsapp).map(r => r.id),
      ['seguimiento-sin-respuesta', 'confirmar-asesoria', 'reactivar'],
      'los tres recordatorios ofrecen el WhatsApp',
    );
    assert.equal(motivoAutomaticoEnPalabras('asesoria.reserva_confirmada'), 'la IA le confirmó un cupo');
    assert.equal(motivoAutomaticoEnPalabras('raro'), 'por lo que dice su conversación');
  });
});

//****  Con base de datos  ****//

let pg: PGlite;
let cuentaId: string;
let admin: Contexto;
const db = () => baseConTransaccion(pg);
const casosPipeline = () => new CasosPipelineAsesoras(db() as never, cifradorTransparente as never, new Auditor(db() as never), { resolver: async () => assert.fail('no se consulta Chatwoot') } as never);
const casosReglas = () => new CasosDisparadores(db() as never, new Auditor(db() as never), { estado: () => ({ disponible: true, bandejas: [] }) } as never, null);
function automatizaciones(entorno: NodeJS.ProcessEnv = {}) {
  const c = new CasosAutomatizaciones(db() as never, new Auditor(db() as never), cifradorTransparente as never, null);
  c.entorno = entorno;
  return c;
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg);
  admin = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Gerencia [EJEMPLO]', ['ADMIN']));
});

after(async () => {
  await pg?.close();
});

async function pipelineCon(etapas: string[]): Promise<PipelineVista> {
  let p = await casosPipeline().crearPipeline(admin, { nombre: `Asesorías ${randomUUID().slice(0, 6)} [EJEMPLO]`, equipo: 'contact_center', tipoPersona: 'lead' });
  for (const e of etapas) p = await casosPipeline().crearEtapa(admin, p.id, { nombre: e });
  return p;
}

describe('Con base de datos', () => {
  it('encender desde el CRM: guarda quién, audita y aplica al instante; con el freno del servidor no se puede', async () => {
    const lista = await automatizaciones().cambiarInterruptor(admin, 'disparadores', { encendido: true });
    const reglas = lista.find(i => i.clave === 'disparadores')!;
    assert.equal(reglas.encendido, true);
    assert.equal(reglas.cambiadoPor, 'Gerencia [EJEMPLO]');
    assert.equal(disparadoresEncendidos({}), true, 'el motor lo ve al instante');
    assert.equal((await auditoriaDe(pg, 'automatizacion_interruptor_cambiado')).at(-1)?.despues.encendido, true);
    await assert.rejects(
      automatizaciones({ CRM_DISPARADORES: 'apagado' }).cambiarInterruptor(admin, 'disparadores', { encendido: true }),
      (e: Error) => e instanceof ErrorValidacion && /Apagado desde el servidor/.test(e.message),
    );
    const frenado = (await automatizaciones({ CRM_DISPARADORES: 'apagado' }).interruptores(admin)).find(i => i.clave === 'disparadores')!;
    assert.deepEqual([frenado.encendido, frenado.editable, frenado.origen], [false, false, 'freno']);
  });

  it('cambiar una regla entera: se valida igual, cuenta desde ahora y cancela lo que tenía pendiente', async () => {
    const p = await pipelineCon(['Agendada', 'Seguimiento']);
    const [agendada, seguimiento] = p.etapas;
    const regla = await casosReglas().crear(admin, { nombre: 'Sin respuesta [EJEMPLO]', condicion: 'sin_respuesta', horas: 24, accion: 'nota', nota: 'Escríbele.' });
    await pg.query(
      `INSERT INTO disparador_ejecuciones (id, cuenta_id, disparador_id, nombre, condicion, accion, detalle, chatwoot_conversacion_id, clave)
       VALUES ($1, $2, $3, 'x', 'sin_respuesta', 'nota', 'sin respuesta 24 h', 5, 'una')`,
      [randomUUID(), cuentaId, regla.id],
    );
    const cambiada = await casosReglas().reemplazar(admin, regla.id, {
      nombre: 'Tres días en Agendada [EJEMPLO]',
      condicion: 'en_etapa',
      etapaCondicionId: agendada!.id,
      horas: 72,
      acciones: [{ tipo: 'mover_etapa', etapaId: seguimiento!.id }],
    });
    assert.equal(cambiada.condicion, 'en_etapa');
    assert.equal(cambiada.acciones[0]!.etapaNombre, 'Seguimiento');
    const pendiente = await pg.query<{ estado: string; ultimo_error: string }>(`SELECT estado, ultimo_error FROM disparador_ejecuciones WHERE disparador_id = $1`, [regla.id]);
    assert.equal(pendiente.rows[0]!.estado, 'omitida');
    assert.match(pendiente.rows[0]!.ultimo_error, /La regla cambió/);
    await assert.rejects(casosReglas().reemplazar(admin, regla.id, { nombre: 'x', condicion: 'en_etapa', horas: 2, accion: 'nota', nota: 'n' }), ErrorValidacion);
  });

  it('historial: dice qué regla la movió y en palabras la colocación automática; probar no mueve a nadie', async () => {
    const p = await pipelineCon(['Agendada', 'Seguimiento']);
    const [agendada, seguimiento] = p.etapas;
    const leadId = await crearLead(pg, cuentaId);
    await casosPipeline().mover(admin, p.id, { persona: { tipo: 'lead', id: leadId }, etapaId: agendada!.id });
    await pg.query(`UPDATE pipeline_posiciones SET movido_en = now() - interval '4 days' WHERE lead_id = $1`, [leadId]);

    const prueba = await automatizaciones().simular(admin, {
      regla: { nombre: '', condicion: 'en_etapa', etapaCondicionId: agendada!.id, horas: 72, acciones: [{ tipo: 'mover_etapa', etapaId: seguimiento!.id }] },
      persona: { tipo: 'lead', id: leadId },
    });
    assert.equal(prueba.pasos[0]!.estado, 'si');
    assert.match(prueba.resumen, /mueve a «Seguimiento»/);
    const donde = await pg.query<{ etapa_id: string }>(`SELECT etapa_id FROM pipeline_posiciones WHERE lead_id = $1`, [leadId]);
    assert.equal(donde.rows[0]!.etapa_id, agendada!.id, 'probar no ejecuta');

    await casosPipeline().moverPorDisparador({
      cuentaId, pipelineId: p.id, etapaId: seguimiento!.id, persona: { tipo: 'lead', id: leadId }, conversacionId: null, disparadorId: randomUUID(), disparadorNombre: 'Tres días [EJEMPLO]',
    });
    const h = await automatizaciones().historial(admin, 'lead', leadId);
    assert.equal(h.eventos[0]!.titulo, 'Pasó de «Agendada» a «Seguimiento»');
    assert.equal(h.eventos[0]!.detalle, 'La movió la regla «Tres días [EJEMPLO]».');
    assert.match(h.eventos[1]!.titulo, /^Entró a «Agendada»/);
    assert.match(h.eventos[1]!.detalle, /^La movió Gerencia \[EJEMPLO\] desde el CRM\.$/);
  });
});

//****  Mandarle un WhatsApp desde una regla: el camino de las campañas, con todas sus reglas  ****//

const LUNES_10 = new Date('2026-10-26T15:00:00Z');
const DOMINGO_10 = new Date('2026-10-25T15:00:00Z');
const BANDEJA = '6';
const ENVIO_ENCENDIDO: NodeJS.ProcessEnv = {
  CRM_ENVIO_CAMPANAS: 'encendido',
  CRM_ENVIO_CAMPANAS_BANDEJA: BANDEJA,
  CHATWOOT_URL: 'http://chatwoot.prueba',
  CHATWOOT_TOKEN: 'token-admin',
  CHATWOOT_CUENTA_ID: '1',
  CHATWOOT_TOKEN_ENVIO: 'token-envio',
};
const CUERPO = 'Hola {{1}}, seguimos pendientes de tu asesoría. ¿Te ayudamos a agendar?';

class MensajeriaAnotada implements ProveedorMensajeria {
  readonly nombre = 'chatwoot-prueba';
  readonly enviados: MensajeSaliente[] = [];
  async disponible(): Promise<boolean> {
    return true;
  }
  async enviar(m: MensajeSaliente): Promise<MensajeEnviado> {
    this.enviados.push(m);
    return { idExterno: String(9000 + this.enviados.length), estado: 'enviado', conversacionId: '1' };
  }
}

/** El envío de campañas de siempre, con un reloj que la prueba mueve y una mensajería que anota (nada sale a la red). */
function envioDeCampanas(entorno: NodeJS.ProcessEnv = ENVIO_ENCENDIDO) {
  const reloj = { ahora: LUNES_10 };
  const proveedores = proveedoresEnvioCampanas(entorno);
  const valor = (simbolo: symbol) =>
    (proveedores.find(x => typeof x === 'object' && x !== null && 'provide' in x && x.provide === simbolo) as { useValue?: unknown } | undefined)?.useValue;
  const registradas = valor(OPCIONES_ENVIO_CAMPANAS) as OpcionesEnvioCampanas | undefined;
  const opciones = registradas ? { ...registradas, reloj: () => reloj.ahora, dormir: async () => undefined, esperandoIa: () => 0 } : null;
  const mensajeria = new MensajeriaAnotada();
  const campanas = new CasosCampanas(db() as never, new Auditor(db() as never), cifradorTransparente as never, mensajeria, opciones, null, null, valor(ESTADO_ENVIO_CAMPANAS) as never, null);
  const trabajo = new TrabajoEnvioCampanas(db() as never, { modoProceso: 'api' }, campanas);
  const reglas = new CasosDisparadores(db() as never, new Auditor(db() as never), { estado: () => ({ disponible: true, bandejas: [] }) } as never, null, null, campanas);
  reglas.entorno = entorno;
  return { reloj, mensajeria, campanas, trabajo, reglas };
}

let numero = 0;
/** Un lead con teléfono, consentimiento de datos y, si se pide, la autorización comercial. Escribió hace días. */
async function leadConTelefono(autorizado: boolean): Promise<string> {
  numero += 1;
  const id = randomUUID();
  const telefono = `+57304${String(1_000 + numero).padStart(7, '0')}`;
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen, creado_en)
     VALUES ($1, $2, $5, $3, $4, 'whatsapp', 'nuevo', 'whatsapp', now() - interval '3 days')`,
    // Un nombre inventado sin marca: uno con «[EJEMPLO]» nunca sale (última barrera del envío de campañas).
    [id, cuentaId, telefono, `h-${telefono}`, `Persona${String.fromCharCode(97 + (numero % 26))}`],
  );
  await pg.query(
    `INSERT INTO auditoria (id, cuenta_id, accion, recurso, recurso_id, despues, ocurrido_en)
     VALUES ($1, $2, 'consentimiento_datos_aceptado', 'lead', $3, '{"canal":"whatsapp"}'::jsonb, now() - interval '2 hours')`,
    [randomUUID(), cuentaId, id],
  );
  if (autorizado) await autorizarComercial(pg, cuentaId, 'lead', id);
  return id;
}

/** Un mensaje automático aprobado por otra persona, con su plantilla (por defecto aprobada por Meta) en la línea de campañas. */
async function campanaAprobada(estadoPlantilla = 'aprobada', tipo: 'automatico' | 'campana' = 'automatico'): Promise<string> {
  numero += 1;
  const plantilla = randomUUID();
  await pg.query(
    `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, ejemplos, estado, meta_id, enviada_en, bandeja_origen)
     VALUES ($1, $2, $3, 'marketing', 'es', $4, '[]'::jsonb, $5, $6, now(), $7)`,
    [plantilla, cuentaId, `seguimiento_${numero}`, CUERPO, estadoPlantilla, `880000${numero}`, BANDEJA],
  );
  const id = randomUUID();
  const autora = await crearUsuario(pg, cuentaId, 'Marketing [EJEMPLO]', []);
  await pg.query(
    `INSERT INTO campanas (id, cuenta_id, nombre, segmento, mensaje, estado, creada_por, aprobada_en, plantilla_id, tipo, exclusion_etapas_propia)
     VALUES ($1, $2, $3, 'no_asistio', $4, 'aprobada', $5, now(), $6, $7, $8)`,
    [id, cuentaId, `Seguimiento ${numero}`, CUERPO, autora, plantilla, tipo, tipo === 'automatico'],
  );
  return id;
}

const estadoEnvio = async (campanaId: string, leadId: string) =>
  (await pg.query<{ estado: string }>(`SELECT estado FROM envios_campana WHERE campana_id = $1 AND lead_id = $2`, [campanaId, leadId])).rows[0]?.estado;

describe('Mandarle un WhatsApp desde una regla', () => {
  it('se activa solo con el envío encendido, una campaña aprobada con plantilla aprobada y el permiso de enviar campañas', async () => {
    const campana = await campanaAprobada();
    const regla = (campanaId: string) => ({ nombre: 'WhatsApp [EJEMPLO]', condicion: 'sin_respuesta', horas: 72, acciones: [{ tipo: 'plantilla', campanaId }] });
    const creada = await envioDeCampanas().reglas.crear(admin, regla(campana));
    assert.equal(creada.acciones[0]!.campanaNombre?.startsWith('Seguimiento'), true);
    await assert.rejects(envioDeCampanas({}).reglas.crear(admin, regla(campana)), (e: Error) => e instanceof ErrorValidacion && /apagad/.test(e.message));
    await assert.rejects(envioDeCampanas().reglas.crear(admin, regla(await campanaAprobada('pausada'))), (e: Error) => e instanceof ErrorValidacion && /Pausada por Meta/.test(e.message));
  });

  it('sin autorización no sale; con ella, sale una sola vez aunque la regla vuelva a sumarla, y la campaña sigue abierta', async () => {
    const m = envioDeCampanas();
    const campana = await campanaAprobada();
    await m.reglas.crear(admin, { nombre: 'Abre la campaña [EJEMPLO]', condicion: 'sin_respuesta', horas: 72, acciones: [{ tipo: 'plantilla', campanaId: campana }] });
    const sinPermiso = await leadConTelefono(false);
    const conPermiso = await leadConTelefono(true);
    const sumar = (leadId: string) => m.campanas.encolarDesdeRegla({ cuentaId, campanaId: campana, persona: { tipo: 'lead', id: leadId }, disparadorId: randomUUID(), porUsuarioId: admin.actor.id });
    assert.deepEqual(await sumar(sinPermiso), { resultado: 'encolado' });
    assert.deepEqual(await sumar(conPermiso), { resultado: 'encolado' });
    assert.deepEqual(await sumar(conPermiso), { resultado: 'ya_estaba' }, 'no se duplica');
    await m.trabajo.vuelta();
    assert.equal(await estadoEnvio(campana, sinPermiso), 'excluido', 'sin autorización comercial no sale');
    const motivo = await pg.query<{ c: string[] }>(`SELECT motivos_codigos AS c FROM envios_campana WHERE campana_id = $1 AND lead_id = $2`, [campana, sinPermiso]);
    assert.deepEqual(motivo.rows[0]!.c, ['sinAutorizacionComercial']);
    assert.equal(await estadoEnvio(campana, conPermiso), 'enviado');
    assert.equal(m.mensajeria.enviados.length, 1);
    assert.deepEqual(await sumar(conPermiso), { resultado: 'ya_estaba' }, 'ya enviado: no se repite');
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 1);
    const fila = await pg.query<{ estado: string; terminado: Date | null }>(`SELECT estado, envio_automatico_terminado_en AS terminado FROM campanas WHERE id = $1`, [campana]);
    assert.deepEqual([fila.rows[0]!.estado, fila.rows[0]!.terminado], ['aprobada', null], 'una regla activa la usa: no se cierra');
    assert.ok((await auditoriaDe(pg, 'campana_destinataria_por_regla')).some(a => a.recurso_id === conPermiso));
    const h = await automatizaciones().historial(admin, 'lead', conPermiso);
    assert.ok(h.eventos.some(e => e.tipo === 'whatsapp' && e.estado === 'hecha'), 'la ficha dice qué se le envió');
  });

  it('fuera del horario de envío espera; la plantilla que deja de estar aprobada bloquea', async () => {
    const m = envioDeCampanas();
    const campana = await campanaAprobada();
    await m.reglas.crear(admin, { nombre: 'Horario [EJEMPLO]', condicion: 'sin_respuesta', horas: 72, acciones: [{ tipo: 'plantilla', campanaId: campana }] });
    const lead = await leadConTelefono(true);
    m.reloj.ahora = DOMINGO_10;
    await m.campanas.encolarDesdeRegla({ cuentaId, campanaId: campana, persona: { tipo: 'lead', id: lead }, disparadorId: randomUUID(), porUsuarioId: admin.actor.id });
    await m.trabajo.vuelta();
    assert.equal(await estadoEnvio(campana, lead), 'pendiente', 'domingo: espera');
    assert.equal(m.mensajeria.enviados.length, 0);
    await pg.query(`UPDATE plantillas_whatsapp SET estado = 'pausada' WHERE id = (SELECT plantilla_id FROM campanas WHERE id = $1)`, [campana]);
    m.reloj.ahora = LUNES_10;
    await m.trabajo.vuelta();
    assert.equal(await estadoEnvio(campana, lead), 'pendiente', 'plantilla no aprobada: no sale');
    assert.equal(m.mensajeria.enviados.length, 0);
    await pg.query(`UPDATE plantillas_whatsapp SET estado = 'aprobada' WHERE id = (SELECT plantilla_id FROM campanas WHERE id = $1)`, [campana]);
    await m.trabajo.vuelta();
    assert.equal(await estadoEnvio(campana, lead), 'enviado', 'lunes y aprobada: sale');
  });
});

describe('Mandarle un WhatsApp: lo que no debe pasar', () => {
  it('una campaña con su propia lista no sirve para una regla (las arrastraría a todas): solo los mensajes automáticos', async () => {
    const m = envioDeCampanas();
    const campana = await campanaAprobada('aprobada', 'campana');
    const propia = await leadConTelefono(true);
    await pg.query(`INSERT INTO envios_campana (id, campana_id, cuenta_id, lead_id, estado) VALUES ($1, $2, $3, $4, 'pendiente')`, [randomUUID(), campana, cuentaId, propia]);
    assert.match((await m.campanas.motivoParaRegla(cuentaId, campana)) ?? '', /no un mensaje automático/);
    const lista = await automatizaciones(ENVIO_ENCENDIDO).campanas(admin);
    assert.equal(lista.campanas.some(c => c.id === campana), false, 'no se ofrece en el editor');
    const otra = await leadConTelefono(true);
    const r = await m.campanas.encolarDesdeRegla({ cuentaId, campanaId: campana, persona: { tipo: 'lead', id: otra }, disparadorId: randomUUID(), porUsuarioId: admin.actor.id });
    assert.equal(r.resultado, 'no');
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 0, 'la lista propia no salió');
  });

  it('si quien activó la regla ya no puede enviar campañas, no sale; pausar la regla cancela lo que no ha salido', async () => {
    const m = envioDeCampanas();
    const campana = await campanaAprobada();
    const regla = await m.reglas.crear(admin, { nombre: 'Pausa [EJEMPLO]', condicion: 'sin_respuesta', horas: 72, acciones: [{ tipo: 'plantilla', campanaId: campana }] });
    const sinPermiso = await crearUsuario(pg, cuentaId, 'Sin permiso [EJEMPLO]', []);
    const lead = await leadConTelefono(true);
    const negado = await m.campanas.encolarDesdeRegla({ cuentaId, campanaId: campana, persona: { tipo: 'lead', id: lead }, disparadorId: regla.id, porUsuarioId: sinPermiso });
    assert.equal(negado.resultado, 'no');
    m.reloj.ahora = DOMINGO_10;
    assert.equal((await m.campanas.encolarDesdeRegla({ cuentaId, campanaId: campana, persona: { tipo: 'lead', id: lead }, disparadorId: regla.id, porUsuarioId: admin.actor.id })).resultado, 'encolado');
    await m.reglas.editar(admin, regla.id, { activo: false });
    assert.equal(await estadoEnvio(campana, lead), undefined, 'pausada: lo pendiente ya no sale');
    m.reloj.ahora = LUNES_10;
    await m.trabajo.vuelta();
    assert.equal(m.mensajeria.enviados.length, 0);
  });

  it('encender las reglas desde el CRM cuenta desde ese momento', async () => {
    const regla = await casosReglas().crear(admin, { nombre: 'Desde ahora [EJEMPLO]', condicion: 'sin_respuesta', horas: 24, accion: 'nota', nota: 'n' });
    await pg.query(`UPDATE disparadores SET activo_desde = now() - interval '5 days' WHERE id = $1`, [regla.id]);
    fijarDecisionCrm('disparadores', false);
    await automatizaciones().cambiarInterruptor(admin, 'disparadores', { encendido: true });
    const desde = await pg.query<{ d: Date }>(`SELECT activo_desde AS d FROM disparadores WHERE id = $1`, [regla.id]);
    assert.ok(Date.now() - new Date(desde.rows[0]!.d).getTime() < 60_000);
  });
});

//****  Mensajes automáticos (185): la única forma de mandar un WhatsApp desde una regla  ****//

/** Una plantilla de la línea de campañas en el estado que se pida. */
async function plantillaEn(estado: string): Promise<string> {
  numero += 1;
  const id = randomUUID();
  await pg.query(
    `INSERT INTO plantillas_whatsapp (id, cuenta_id, nombre, categoria, idioma, cuerpo, ejemplos, estado, meta_id, enviada_en, bandeja_origen)
     VALUES ($1, $2, $3, 'marketing', 'es', $4, '["Laura"]'::jsonb, $5, $6, now(), $7)`,
    [id, cuentaId, `retomar_${numero}`, CUERPO, estado, `990000${numero}`, BANDEJA],
  );
  return id;
}

describe('Mensajes automáticos', () => {
  it('se crea con su plantilla (aunque Meta todavía la revise), lo aprueba otra persona, nunca se envía a mano y la regla lo usa solo cuando Meta lo aprueba', async () => {
    const m = envioDeCampanas();
    const plantilla = await plantillaEn('en_revision');
    const creado = await m.campanas.crear(admin, { tipo: 'automatico', nombre: 'Retomar la conversación', plantillaId: plantilla });
    assert.deepEqual([creado.tipo, creado.mensaje, creado.exclusionEtapasPropia], ['automatico', CUERPO, true], 'su texto es el de la plantilla y sin etapas excluidas por defecto');
    await assert.rejects(m.campanas.crear(admin, { tipo: 'automatico', nombre: 'Con lista [EJEMPLO]', plantillaId: plantilla, segmento: 'no_asistio' }), ErrorValidacion, 'no tiene lista');
    await assert.rejects(m.campanas.crear(admin, { tipo: 'automatico', nombre: 'Borrador [EJEMPLO]', plantillaId: await plantillaEn('borrador') }), ErrorValidacion, 'la plantilla tiene que estar en Meta');

    const preparada = await m.campanas.preparar(admin, creado.id);
    assert.deepEqual([preparada.destinatarios, preparada.estado], [0, 'en_revision']);
    const supervision = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Supervisión [EJEMPLO]', ['ADMIN']));
    await m.campanas.aprobar(supervision, creado.id, {});
    for (const aMano of [() => m.campanas.iniciarEnvio(admin, creado.id), () => m.campanas.enviar(admin, creado.id), () => m.campanas.programar(admin, creado.id, {})]) {
      await assert.rejects(aMano(), (e: Error) => e instanceof ErrorReglaNegocio && /no se envía a mano/.test(e.message));
    }

    const enEditor = async () => (await automatizaciones(ENVIO_ENCENDIDO).campanas(admin)).campanas.find(c => c.id === creado.id)!;
    assert.deepEqual([(await enEditor()).disponible, (await enEditor()).estadoMeta], [false, 'Esperando a Meta']);
    const regla = { nombre: 'Retomar [EJEMPLO]', condicion: 'sin_respuesta', horas: 72, acciones: [{ tipo: 'plantilla', campanaId: creado.id }] };
    await assert.rejects(m.reglas.crear(admin, regla), (e: Error) => e instanceof ErrorValidacion && /Esperando a Meta/.test(e.message));
    await pg.query(`UPDATE plantillas_whatsapp SET estado = 'aprobada' WHERE id = $1`, [plantilla]);
    assert.equal((await enEditor()).disponible, true);
    const guardada = await m.reglas.crear(admin, regla);
    assert.equal((await m.reglas.listar(admin)).find(d => d.id === guardada.id)!.acciones[0]!.campanaAviso, null);

    // Meta la rechaza: el mensaje y la regla lo dicen, y no sale.
    await pg.query(`UPDATE plantillas_whatsapp SET estado = 'rechazada', motivo_meta = 'Contenido no permitido [EJEMPLO]' WHERE id = $1`, [plantilla]);
    assert.equal((await enEditor()).estadoMeta, 'Rechazada por Meta: Contenido no permitido [EJEMPLO]');
    assert.match((await m.reglas.listar(admin)).find(d => d.id === guardada.id)!.acciones[0]!.campanaAviso ?? '', /Rechazada por Meta: Contenido no permitido/);
    const lead = await leadConTelefono(true);
    const sumar = () => m.campanas.encolarDesdeRegla({ cuentaId, campanaId: creado.id, persona: { tipo: 'lead', id: lead }, disparadorId: guardada.id, porUsuarioId: admin.actor.id });
    assert.equal((await sumar()).resultado, 'no');

    // Corregirlo: otra plantilla, vuelve a revisión de otra persona; mientras una regla lo usa, no se borra.
    const corregido = await m.campanas.editar(admin, creado.id, { nombre: 'Retomar la conversación', plantillaId: await plantillaEn('aprobada') });
    assert.equal(corregido.estado, 'borrador');
    await assert.rejects(m.campanas.eliminar(admin, creado.id, true), (e: Error) => /Lo usa la regla «Retomar \[EJEMPLO\]»/.test(e.message));
    await m.campanas.preparar(admin, creado.id);
    await m.campanas.aprobar(supervision, creado.id, {});
    assert.equal((await sumar()).resultado, 'encolado');
    await m.trabajo.vuelta();
    assert.equal(await estadoEnvio(creado.id, lead), 'enviado');
    assert.equal((await sumar()).resultado, 'ya_estaba', 'una vez por persona y mensaje');
  });
});

describe('Cambiar una regla mientras se hace', () => {
  it('si se hizo, el registro dice «hecha» (con la versión anterior), no «cancelada»', async () => {
    const regla = await casosReglas().crear(admin, { nombre: 'A mitad [EJEMPLO]', condicion: 'sin_respuesta', horas: 24, accion: 'nota', nota: 'Escríbele.' });
    const ejecucion = randomUUID();
    await pg.query(
      `INSERT INTO disparador_ejecuciones (id, cuenta_id, disparador_id, nombre, condicion, accion, detalle, chatwoot_conversacion_id, clave)
       VALUES ($1, $2, $3, 'x', 'sin_respuesta', 'nota', 'sin respuesta 24 h', 7, 'una')`,
      [ejecucion, cuentaId, regla.id],
    );
    const notas: string[] = [];
    const lectura = { estado: () => ({ disponible: true }), todas: () => [], conversacion: () => ({ asignadaA: null, bandejaId: 4, etiquetas: [] }), alMensajesEntrantes: () => undefined };
    const notasDoble = {
      async notaPrivada(_conversacion: number, texto: string) {
        notas.push(texto);
        // Alguien guarda la regla cambiada justo mientras se deja la nota.
        await casosReglas().reemplazar(admin, regla.id, { nombre: 'A mitad [EJEMPLO]', condicion: 'sin_respuesta', horas: 48, accion: 'nota', nota: 'Otra nota.' });
        return 1;
      },
    };
    const motor = new MotorDisparadores(
      db() as never,
      { modoProceso: 'api' } as never,
      lectura as never,
      { configurada: () => true } as never,
      notasDoble as never,
      { resolver: async () => ({ conversacionId: 7, persona: null }) } as never,
      { moverPorDisparador: async () => assert.fail('no se mueve') } as never,
    );
    motor.entorno = { CRM_DISPARADORES: 'encendido' };
    await motor.ejecutar(new Date(Date.now() + 1_000));
    assert.equal(notas.length, 1, 'la nota se dejó una vez');
    const fila = await pg.query<{ estado: string; ultimo_error: string | null }>(`SELECT estado, ultimo_error FROM disparador_ejecuciones WHERE id = $1`, [ejecucion]);
    assert.deepEqual([fila.rows[0]!.estado, fila.rows[0]!.ultimo_error], ['hecha', HECHA_CON_LA_VERSION_ANTERIOR]);
  });
});

describe('Probar con una persona: los mismos permisos que su ficha', () => {
  it('sin leer leads no enseña a nadie; con «propios», solo a los suyos', async () => {
    const rol = (await pg.query<{ id: string }>(`SELECT id FROM roles WHERE codigo = 'AUDITORIA'`)).rows[0]!.id;
    await pg.query(`DELETE FROM rol_permisos WHERE rol_id = $1`, [rol]);
    await pg.query(`INSERT INTO rol_permisos (rol_id, permiso_codigo, ambito) VALUES ($1, 'pipeline:administrar', 'todos')`, [rol]);
    const asesora = await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]', ['AUDITORIA']);
    const quien = contextoDe(cuentaId, asesora);
    const ajeno = await crearLead(pg, cuentaId);
    const propio = await crearLead(pg, cuentaId);
    await pg.query(`UPDATE leads SET asignado_a = $2 WHERE id = $1`, [ajeno, admin.actor.id]);
    await pg.query(`UPDATE leads SET asignado_a = $2 WHERE id = $1`, [propio, asesora]);
    const probar = (id: string) =>
      automatizaciones().simular(quien, { regla: { nombre: '', condicion: 'sin_respuesta', horas: 24, accion: 'nota', nota: 'n' }, persona: { tipo: 'lead', id } });
    await assert.rejects(probar(propio), ErrorProhibido, 'sin leer leads no se enseña el nombre');
    await pg.query(`INSERT INTO rol_permisos (rol_id, permiso_codigo, ambito) VALUES ($1, 'lead:leer', 'propios')`, [rol]);
    await assert.rejects(probar(ajeno), ErrorNoEncontrado, 'el lead de otra asesora no existe para ella');
    assert.equal((await probar(propio)).persona.nombre, 'Lead Prueba');
  });
});
