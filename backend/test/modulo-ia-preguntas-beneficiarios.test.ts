import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { validarPreguntaSinRespuesta } from '../../contratos/src/index';
import { CasosAgendaIa } from '../src/modulos/agenda-ia/casos-agenda-ia';
import { CasosCrm } from '../src/modulos/crm/casos-crm';
import { CasosFichaIa } from '../src/modulos/modulo-ia/casos-ficha-ia';
import { CasosIaDatos } from '../src/modulos/modulo-ia/casos-ia-datos';
import { CasosPreguntasSinRespuesta } from '../src/modulos/modulo-ia/casos-preguntas-sin-respuesta';
import { CasosReglasAgente } from '../src/modulos/agente/casos-reglas';
import { CasosCatalogoAgente } from '../src/modulos/catalogo-agente/casos-catalogo-agente';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, contextoDe, crearCuenta, crearLead, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * MODULO-IA v0.5 (lado del agente): la 070, «Preguntas que el agente no supo responder» y la ficha propia del beneficiario, la persona para quien es la cita, con la reserva a su nombre.
 * PostgreSQL de verdad (PGlite); datos inventados.
 */

let pg: PGlite;
let cuentaId: string;
let adminId: string;
let db: ReturnType<typeof baseConTransaccion>;
let auditor: Auditor;
let preguntas: CasosPreguntasSinRespuesta;
let fichas: CasosFichaIa;
let datos: CasosIaDatos;
const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
let mensaje = 900_000;
const otroMensaje = () => String((mensaje += 1));

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg, 300000);
  adminId = await crearUsuario(pg, cuentaId, 'Administradora inventada', ['ADMIN']);
  db = baseConTransaccion(pg);
  auditor = new Auditor(db as never);
  preguntas = new CasosPreguntasSinRespuesta(db as never, auditor);
  fichas = new CasosFichaIa(db as never, cifrador, auditor);
  datos = new CasosIaDatos(db as never, auditor, new CasosReglasAgente(db as never, auditor), new CasosCatalogoAgente(db as never, auditor), fichas);
});

after(async () => {
  await pg?.close();
});

const ctx = () => contextoDe(cuentaId, adminId, 'user', 'Administradora inventada');

async function temaDeConocimiento(cuenta: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO negocio_temas_agente (id, cuenta_id, clave, categoria, tema, valor) VALUES ($1, $2, $3, 'pregunta_frecuente', 'Plan para el sudor', 'Sí, se hace con asesoría previa.')`,
    [id, cuenta, `plan-sudor-${id.slice(0, 8)}`],
  );
  return id;
}

async function leadCifrado(nombre: string, cuenta = cuentaId): Promise<string> {
  const id = await crearLead(pg, cuenta);
  await pg.query(`UPDATE leads SET nombre_cifrado = $2 WHERE id = $1`, [id, cifrador.cifrar(nombre)]);
  return id;
}

describe('070: migración', () => {
  it('crea las tablas, amplía el tipo de la ficha y agrega el beneficiario a la reserva', async () => {
    const tablas = await pg.query<{ t: string }>(
      `SELECT table_name AS t FROM information_schema.tables WHERE table_name IN ('ia_preguntas_sin_respuesta', 'ia_preguntas_avisos', 'ia_beneficiarios') ORDER BY 1`,
    );
    assert.deepEqual(tablas.rows.map(r => r.t), ['ia_beneficiarios', 'ia_preguntas_avisos', 'ia_preguntas_sin_respuesta']);
    const columna = await pg.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'agenda_ia_reservas' AND column_name = 'beneficiario_id'`);
    assert.equal(columna.rows.length, 1);
    await assert.rejects(
      pg.query(`INSERT INTO ficha_ia_campos (cuenta_id, persona_tipo, persona_id, campo, valor_cifrado, fuente) VALUES ($1, 'tercero', $2, 'edad', 'x', 'cliente')`, [cuentaId, randomUUID()]),
      /ficha_ia_campos_persona_tipo_valido/,
    );
  });
});

describe('contratos: validarPreguntaSinRespuesta', () => {
  it('acepta una pregunta resumida; recorta espacios', () => {
    const r = validarPreguntaSinRespuesta({ clave: 'plan-sudor-axilas', tema: ' Servicio de ejemplo ', pregunta: '¿Hacen membresía para el sudor de las axilas?', chatwootMensajeId: 12 });
    assert.deepEqual(r, {
      detalles: [],
      valor: { clave: 'plan-sudor-axilas', tema: 'Servicio de ejemplo', pregunta: '¿Hacen membresía para el sudor de las axilas?', chatwootMensajeId: '12' },
    });
    assert.deepEqual(validarPreguntaSinRespuesta({ clave: 'precio-plan', tema: 'Plan', pregunta: '¿El plan cuesta 1.500.000?' }).detalles, []);
  });

  it('todos los errores a la vez: clave sin normalizar, textos cortos y datos personales', () => {
    const r = validarPreguntaSinRespuesta({ clave: 'Plan Sudor', tema: 'x', pregunta: 'hola', chatwootMensajeId: 'abc' });
    assert.deepEqual(r.detalles.map(d => d.campo).sort(), ['chatwootMensajeId', 'clave', 'pregunta', 'tema']);
    for (const pregunta of ['Mi cédula es 1000000001, ¿me agendan?', 'Escríbanme al 300 123 4567', 'Mi correo es ana@ejemplo.co']) {
      assert.deepEqual(validarPreguntaSinRespuesta({ clave: 'dato', tema: 'Agenda', pregunta }).detalles.map(d => d.campo), ['pregunta'], pregunta);
    }
  });
});

describe('preguntas que el agente no supo responder', () => {
  it('la primera vez la crea pendiente; otra igual (otro mensaje) suma una vez; el mismo mensaje no cuenta dos veces', async () => {
    const m = otroMensaje();
    const primera = await preguntas.registrarDesdeAgente(cuentaId, { clave: 'plan-sudor', tema: 'Servicio de ejemplo', pregunta: '¿El membresía para el sudor de las axilas también lo hacen?', chatwootMensajeId: m });
    assert.equal(primera.nueva, true);
    assert.equal(primera.contada, true);
    assert.equal(primera.veces, 1);
    assert.equal(primera.estado, 'pendiente');
    const reintento = await preguntas.registrarDesdeAgente(cuentaId, { clave: 'plan-sudor', tema: 'Servicio de ejemplo', pregunta: '¿El membresía para el sudor de las axilas también lo hacen?', chatwootMensajeId: m });
    assert.deepEqual([reintento.id, reintento.veces, reintento.contada, reintento.nueva], [primera.id, 1, false, false]);
    const otra = await preguntas.registrarDesdeAgente(cuentaId, { clave: 'plan-sudor', tema: 'Sudoración', pregunta: '¿Hacen plan para el sudor?', chatwootMensajeId: otroMensaje() });
    assert.deepEqual([otra.id, otra.veces, otra.contada, otra.nueva], [primera.id, 2, true, false]);
    // Sin chatwootMensajeId también cuenta (no hay con qué deduplicar).
    const sinMensaje = await preguntas.registrarDesdeAgente(cuentaId, { clave: 'plan-sudor', tema: 'x x', pregunta: '¿Y para el sudor?' });
    assert.equal(sinMensaje.veces, 3);
    const lista = await preguntas.listar(ctx(), {});
    const fila = lista.items.find(i => i.id === primera.id)!;
    assert.equal(fila.pregunta, '¿El membresía para el sudor de las axilas también lo hacen?', 'se queda con la primera redacción');
    assert.equal(fila.tema, 'Servicio de ejemplo');
    assert.ok(fila.ultimaEn >= fila.primeraEn);
    assert.equal((await auditoriaDe(pg, 'ia_pregunta_sin_respuesta_registrada')).filter(a => a.recurso_id === primera.id).length, 1, 'se audita solo la primera');
  });

  it('un cuerpo inválido es un 422 con todos los detalles', async () => {
    await assert.rejects(preguntas.registrarDesdeAgente(cuentaId, { clave: 'a', tema: 'Agenda', pregunta: 'Llámenme al 3001234567' }), (e: unknown) => {
      assert.ok(e instanceof ErrorValidacion);
      assert.deepEqual(e.detalles.map(d => d.campo), ['pregunta']);
      return true;
    });
  });

  it('la bandeja va por frecuencia (más veces primero) y cuenta por estado', async () => {
    for (let i = 0; i < 3; i++) await preguntas.registrarDesdeAgente(cuentaId, { clave: 'parqueadero-motos', tema: 'Parqueadero', pregunta: '¿Hay parqueadero para motos?', chatwootMensajeId: otroMensaje() });
    await preguntas.registrarDesdeAgente(cuentaId, { clave: 'mascotas', tema: 'Sede', pregunta: '¿Puedo ir con mi perro?', chatwootMensajeId: otroMensaje() });
    const lista = await preguntas.listar(ctx(), { estado: 'pendiente' });
    const veces = lista.items.map(i => i.veces);
    assert.deepEqual(veces, [...veces].sort((a, b) => b - a));
    assert.equal(lista.items[0]!.veces >= 3, true);
    assert.equal(lista.conteo.pendiente, lista.items.length);
  });

  it('resolver con el dato de conocimiento que se creó; si se vuelve a preguntar, vuelve a pendiente', async () => {
    const p = await preguntas.registrarDesdeAgente(cuentaId, { clave: 'plan-bruxismo', tema: 'Plan', pregunta: '¿La plan sirve para el bruxismo?', chatwootMensajeId: otroMensaje() });
    const tema = await temaDeConocimiento(cuentaId);
    const resuelta = await preguntas.actualizar(ctx(), p.id, { estado: 'resuelta', temaConocimientoId: tema });
    assert.equal(resuelta.estado, 'resuelta');
    assert.equal(resuelta.temaConocimientoId, tema);
    assert.equal(resuelta.resueltaPor, 'Administradora inventada');
    assert.ok(resuelta.resueltaEn);
    const otra = await preguntas.registrarDesdeAgente(cuentaId, { clave: 'plan-bruxismo', tema: 'Plan', pregunta: '¿Y para el bruxismo?', chatwootMensajeId: otroMensaje() });
    assert.equal(otra.estado, 'pendiente', 'el conocimiento no bastó');
    const auditada = (await auditoriaDe(pg, 'ia_pregunta_sin_respuesta_actualizada')).find(a => a.recurso_id === p.id)!;
    assert.deepEqual(auditada.despues.campos, { estado: 'resuelta', temaConocimientoId: tema });
  });

  it('una descartada sigue descartada aunque se vuelva a preguntar, y cuenta; volver a pendiente limpia quién la resolvió', async () => {
    const p = await preguntas.registrarDesdeAgente(cuentaId, { clave: 'horoscopo', tema: 'Otros', pregunta: '¿Qué signo es mejor para operarse?', chatwootMensajeId: otroMensaje() });
    await preguntas.actualizar(ctx(), p.id, { estado: 'descartada' });
    const otra = await preguntas.registrarDesdeAgente(cuentaId, { clave: 'horoscopo', tema: 'Otros', pregunta: '¿Y el horóscopo?', chatwootMensajeId: otroMensaje() });
    assert.deepEqual([otra.estado, otra.veces], ['descartada', 2]);
    const pendiente = await preguntas.actualizar(ctx(), p.id, { estado: 'pendiente' });
    assert.deepEqual([pendiente.estado, pendiente.resueltaPor, pendiente.resueltaEn], ['pendiente', null, null]);
  });

  it('el dato de conocimiento debe ser de la cuenta y solo va al resolver; una pregunta que no existe es 404', async () => {
    const p = await preguntas.registrarDesdeAgente(cuentaId, { clave: 'tatuajes', tema: 'Servicio I', pregunta: '¿Quitan tatuajes?', chatwootMensajeId: otroMensaje() });
    const otraCuenta = await crearCuenta(pg);
    const ajeno = await temaDeConocimiento(otraCuenta);
    await assert.rejects(preguntas.actualizar(ctx(), p.id, { estado: 'resuelta', temaConocimientoId: ajeno }), ErrorValidacion);
    await assert.rejects(preguntas.actualizar(ctx(), p.id, { estado: 'descartada', temaConocimientoId: await temaDeConocimiento(cuentaId) }), ErrorValidacion);
    await assert.rejects(preguntas.actualizar(ctx(), p.id, { estado: 'cerrada' }), ErrorValidacion);
    await assert.rejects(preguntas.actualizar(ctx(), randomUUID(), { estado: 'resuelta' }), ErrorNoEncontrado);
  });
});

describe('beneficiario: la persona para quien es la cita', () => {
  it('se crea a partir de la conversación; la misma relación (sin importar mayúsculas ni espacios) no crea otra', async () => {
    const lead = await leadCifrado('Quien escribe inventada');
    const conversacion = '7001';
    const b = await fichas.crearBeneficiario(cuentaId, { solicitante: { tipo: 'lead', id: lead }, relacion: ' Mamá ', chatwootConversacionId: conversacion });
    assert.equal(b.nueva, true);
    assert.equal(b.relacion, 'Mamá');
    assert.deepEqual(b.solicitante, { tipo: 'lead', id: lead, nombre: 'Quien escribe inventada' });
    const otra = await fichas.crearBeneficiario(cuentaId, { solicitante: { tipo: 'lead', id: lead }, relacion: 'mamá', chatwootConversacionId: 7001 });
    assert.deepEqual([otra.id, otra.nueva], [b.id, false]);
    const hija = await fichas.crearBeneficiario(cuentaId, { solicitante: { tipo: 'lead', id: lead }, relacion: 'hija', chatwootConversacionId: conversacion });
    assert.notEqual(hija.id, b.id);
    const lista = await fichas.beneficiariosDeConversacion(cuentaId, conversacion);
    assert.deepEqual(lista.beneficiarios.map(x => x.relacion), ['Mamá', 'hija']);
    const auditadas = await auditoriaDe(pg, 'beneficiario_ia_creada');
    const suya = auditadas.find(a => a.recurso_id === b.id)!;
    assert.deepEqual(suya.despues, { solicitanteTipo: 'lead', solicitanteId: lead, chatwootConversacionId: conversacion });
    assert.ok(!JSON.stringify(auditadas).includes('Mamá'), 'la auditoría no guarda la relación');
  });

  it('valida: quien escribe debe existir, la relación de 2 a 40 y la conversación en dígitos', async () => {
    await assert.rejects(fichas.crearBeneficiario(cuentaId, { solicitante: { tipo: 'lead', id: randomUUID() }, relacion: 'mamá', chatwootConversacionId: '1' }), ErrorNoEncontrado);
    await assert.rejects(fichas.crearBeneficiario(cuentaId, { solicitante: { tipo: 'beneficiario', id: randomUUID() }, relacion: 'x', chatwootConversacionId: 'abc' }), (e: unknown) => {
      assert.ok(e instanceof ErrorValidacion);
      assert.deepEqual(e.detalles.map(d => d.campo).sort(), ['chatwootConversacionId', 'relacion', 'solicitante']);
      return true;
    });
  });

  it('su ficha es propia: los datos para agendar se exigen sobre ella y no tocan los del lead que escribe', async () => {
    const lead = await leadCifrado('Hija inventada');
    const b = await fichas.crearBeneficiario(cuentaId, { solicitante: { tipo: 'lead', id: lead }, relacion: 'mamá', chatwootConversacionId: '7002' });
    const r = await fichas.actualizar(cuentaId, {
      persona: { tipo: 'beneficiario', id: b.id },
      campos: [
        { campo: 'nombres', valor: 'Rosa Inventada', fuente: 'cliente', chatwootConversacionId: '7002' },
        { campo: 'apellidos', valor: 'Pérez Prueba', fuente: 'cliente' },
        { campo: 'edad', valor: '67', fuente: 'cliente' },
      ],
    });
    assert.deepEqual(r.rechazados, []);
    assert.deepEqual(r.persona, { tipo: 'beneficiario', id: b.id });
    assert.equal(r.campos['nombres']?.valor, 'Rosa Inventada');
    assert.equal(r.beneficiario?.relacion, 'mamá');
    assert.equal(r.beneficiario?.solicitante.id, lead);
    assert.ok(r.faltan.apartar.some(f => f.campo === 'numeroDocumento'), 'falta el documento de ella');
    assert.ok(!r.faltan.apartar.some(f => f.campo === 'nombres'));
    const delLead = await pg.query<{ nombres_cifrado: string | null }>(`SELECT nombres_cifrado FROM leads WHERE id = $1`, [lead]);
    assert.equal(delLead.rows[0]?.nombres_cifrado, null, 'el lead de quien escribe no cambia');
    const fichaLead = await fichas.leer(cuentaId, { tipo: 'lead', id: lead });
    assert.equal(fichaLead.campos['nombres'], undefined);
    assert.equal(fichaLead.beneficiario, undefined);
    const guardado = await pg.query<{ valor_cifrado: string }>(`SELECT valor_cifrado FROM ficha_ia_campos WHERE persona_tipo = 'beneficiario' AND persona_id = $1 AND campo = 'nombres'`, [b.id]);
    assert.notEqual(guardado.rows[0]?.valor_cifrado, 'Rosa Inventada', 'va cifrado');
    await assert.rejects(fichas.leer(cuentaId, { tipo: 'beneficiario', id: randomUUID() }), ErrorNoEncontrado);
  });

  it('en el panel, su ficha se ve con el permiso de quien escribe (lead:leer)', async () => {
    const lead = await leadCifrado('Quien escribe inventada');
    const b = await fichas.crearBeneficiario(cuentaId, { solicitante: { tipo: 'lead', id: lead }, relacion: 'amiga', chatwootConversacionId: '7003' });
    const ficha = await datos.ficha(ctx(), 'beneficiario', b.id);
    assert.equal(ficha.beneficiario?.relacion, 'amiga');
    // Plataforma sin permisos propios y solo el rol de negocio PROFESIONAL (cliente:leer, sin lead:leer).
    // Cuenta nueva (079): solo su rol de negocio, sin el acceso anterior.
    const profesional = await crearUsuario(pg, cuentaId, 'Profesional inventada', ['PROFESIONAL']);
    const sinLeads = { ...contextoDe(cuentaId, profesional), rol: { nombre: 'user', puede: () => false, codigos: () => [] } } as never;
    await assert.rejects(datos.ficha(sinLeads, 'beneficiario', b.id), ErrorProhibido);
  });

  it('al eliminar el lead que escribe, se van sus beneficiarios y las fichas de ellas', async () => {
    const lead = await leadCifrado('Para eliminar inventada');
    const b = await fichas.crearBeneficiario(cuentaId, { solicitante: { tipo: 'lead', id: lead }, relacion: 'tía', chatwootConversacionId: '7004' });
    await fichas.actualizar(cuentaId, { persona: { tipo: 'beneficiario', id: b.id }, campos: [{ campo: 'edad', valor: '70', fuente: 'cliente' }] });
    const crm = new CasosCrm(db as never, cifrador as never, { hash: (v: string) => v } as never, auditor);
    await crm.eliminarLead(ctx(), lead);
    assert.equal((await pg.query(`SELECT 1 FROM ia_beneficiarios WHERE id = $1`, [b.id])).rows.length, 0);
    assert.equal((await pg.query(`SELECT 1 FROM ficha_ia_campos WHERE persona_tipo = 'beneficiario' AND persona_id = $1`, [b.id])).rows.length, 0);
  });
});

describe('beneficiario: la reserva queda a su nombre', () => {
  it('apartar con beneficiarioId de la misma conversación; de otra conversación es un 422', async () => {
    await pg.query(`UPDATE cuentas SET estado = 'archivada' WHERE estado = 'activa'`);
    const cuenta = await crearCuenta(pg);
    await crearServicio(pg, cuenta, 'Servicio de ejemplo');
    const admin = contextoDe(cuenta, await crearUsuario(pg, cuenta, 'Administradora agenda inventada', ['ADMIN']), 'user', 'Administradora agenda inventada');
    const reloj = { ahora: new Date('2026-11-03T12:00:00Z') };
    const agenda = new CasosAgendaIa(db as never, auditor, () => reloj.ahora);
    for (const dia of [1, 2, 3, 4, 5, 6]) await agenda.cambiarHorario(admin, String(dia), { activo: true, inicio: '08:00', fin: '17:00' });
    await agenda.cambiarAjustes(admin, { activo: true });
    const lead = await leadCifrado('Quien escribe agenda inventada', cuenta);
    const b = await fichas.crearBeneficiario(cuenta, { solicitante: { tipo: 'lead', id: lead }, relacion: 'mamá', chatwootConversacionId: '8001' });
    const r = await agenda.apartar({ inicio: '2026-11-04T10:00:00-05:00', conversacionId: '8001', idempotencia: `benef-${randomUUID().slice(0, 8)}`, leadId: lead, beneficiarioId: b.id, servicio: 'Servicio de ejemplo' });
    assert.equal(r.ok, true);
    const fila = await pg.query<{ beneficiario_id: string | null; lead_id: string | null }>(`SELECT beneficiario_id, lead_id FROM agenda_ia_reservas WHERE id = $1`, [(r as { reservaId: string }).reservaId]);
    assert.deepEqual(fila.rows[0], { beneficiario_id: b.id, lead_id: lead });
    await assert.rejects(
      agenda.apartar({ inicio: '2026-11-04T11:00:00-05:00', conversacionId: '8002', idempotencia: `benef-${randomUUID().slice(0, 8)}`, beneficiarioId: b.id, servicio: 'Servicio de ejemplo' }),
      (e: unknown) => e instanceof ErrorValidacion && e.detalles[0]?.campo === 'beneficiarioId',
    );
  });
});
