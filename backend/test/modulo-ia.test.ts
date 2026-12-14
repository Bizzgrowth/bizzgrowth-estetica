import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import {
  IA_POR_DEFECTO,
  elementosEfectivosIa,
  faltanFicha,
  validarCampoFicha,
  validarElementoIa,
  validarSeccionIa,
} from '../../contratos/src/index';
import { sembrarReglasAgente } from '../src/chatbot/sembrar-reglas';
import { CasosAgenteInterno } from '../src/modulos/interno/casos-agente-interno';
import { CasosFichaIa } from '../src/modulos/modulo-ia/casos-ficha-ia';
import { CasosIa } from '../src/modulos/modulo-ia/casos-ia';
import { CasosIaAgente } from '../src/modulos/modulo-ia/casos-ia-agente';
import { CasosIaDatos } from '../src/modulos/modulo-ia/casos-ia-datos';
import { CasosSolicitudesDatos } from '../src/modulos/modulo-ia/casos-solicitudes-datos';
import { venceEnDiasHabiles } from '../src/modulos/modulo-ia/tiempo-ia';
import { CasosReglasAgente } from '../src/modulos/agente/casos-reglas';
import { CasosCatalogoAgente } from '../src/modulos/catalogo-agente/casos-catalogo-agente';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import { ErrorConflicto, ErrorReglaNegocio, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearProfesional, crearLead, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, esquema, hasta, migracionesDelMigrador, type Migracion } from './apoyo-pglite';

/**
 * MODULO-IA: la 069, el borrador y la publicada con su historial, lo que recibe el agente, la ficha de
 * el cliente, la bandeja de solicitudes de datos y los validadores del contrato (`contratos/src/modulo-ia.ts`).
 * Contrato: `docs/03-asistente-ia/tecnico/modulo-ia-crm.md`. Todo sobre PostgreSQL de verdad (PGlite); datos inventados.
 */

let pg: PGlite;
let cuentaId: string;
let adminId: string;
let casos: CasosIa;
let agente: CasosIaAgente;
let fichas: CasosFichaIa;
let solicitudes: CasosSolicitudesDatos;
let datos: CasosIaDatos;
const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg, 300000);
  adminId = await crearUsuario(pg, cuentaId, 'Administradora inventada', ['ADMIN']);
  const db = baseConTransaccion(pg);
  await sembrarReglasAgente(db as never, cuentaId);
  const auditor = new Auditor(db as never);
  casos = new CasosIa(db as never, auditor);
  agente = new CasosIaAgente(db as never);
  fichas = new CasosFichaIa(db as never, cifrador, auditor);
  solicitudes = new CasosSolicitudesDatos(db as never, cifrador, auditor);
  datos = new CasosIaDatos(db as never, auditor, new CasosReglasAgente(db as never, auditor), new CasosCatalogoAgente(db as never, auditor), fichas);
});

after(async () => {
  await pg?.close();
});

const ctx = () => contextoDe(cuentaId, adminId, 'user', 'Administradora inventada');

/** Las semillas de apoyo-casos guardan en claro: aquí el CRM cifra de verdad, así que se cifran como lo haría él. */
async function leadCifrado(): Promise<string> {
  const id = await crearLead(pg, cuentaId);
  await pg.query(`UPDATE leads SET nombre_cifrado = $2 WHERE id = $1`, [id, cifrador.cifrar('Lead Inventado')]);
  return id;
}
async function clienteCifrada(nombres: string): Promise<string> {
  const id = await crearCliente(pg, cuentaId, { nombres, documento: null });
  await pg.query(`UPDATE clientes SET nombres_cifrado = $2, primer_apellido_cifrado = $3 WHERE id = $1`, [id, cifrador.cifrar(nombres), cifrador.cifrar('Inventada')]);
  return id;
}
const revision = async () => (await casos.resumen(ctx())).borrador.revision;

//************************************************//
//****  Migración 069                          ****//
//************************************************//

describe('069: migración idempotente y sus restricciones', () => {


  it('con la 074 encima: un solo permiso del módulo (ADMIN, IA y SUPERVISOR) y el rol IA solo da ese', async () => {
    const r = await pg.query<{ f: string }>(
      `SELECT r.codigo || ' ' || rp.permiso_codigo AS f FROM rol_permisos rp JOIN roles r ON r.id = rp.rol_id
        WHERE rp.permiso_codigo LIKE 'ia:%' OR rp.permiso_codigo LIKE 'solicitud-datos:%' OR r.codigo IN ('IA','DATOS_PERSONALES') ORDER BY 1`,
    );
    assert.deepEqual(r.rows.map(x => x.f), ['ADMIN ia:gestionar', 'IA ia:gestionar', 'SUPERVISOR ia:gestionar']);
  });

  it('crisis y síntoma tras un servicio no se desactivan ni en la base', async () => {
    await assert.rejects(
      pg.query(`INSERT INTO ia_elementos (cuenta_id, estado, tipo, clave, datos, activo) VALUES ($1, 'borrador', 'servicio', 'crisis', '{}', false)`, [cuentaId]),
      /ia_elementos_obligatorios_activos/,
    );
  });

  it('una versión publicada no se modifica ni se borra', async () => {
    const id = randomUUID();
    const otraCuenta = await crearCuenta(pg);
    await pg.query(`INSERT INTO ia_configuracion_versiones (id, cuenta_id, version, contenido, origen) VALUES ($1, $2, 999, '{}', 'publicacion')`, [id, otraCuenta]);
    await assert.rejects(pg.query(`UPDATE ia_configuracion_versiones SET nota = 'x' WHERE id = $1`, [id]), /no se modifica/);
    await assert.rejects(pg.query(`DELETE FROM ia_configuracion_versiones WHERE id = $1`, [id]), /no se borra/);
  });

  it('trasTraspaso: el CHECK de señales rechaza una desconocida o repetida', async () => {
    await pg.query(`INSERT INTO configuracion_agente (cuenta_id, texto_identificacion) VALUES ($1, 'Asistente virtual de prueba') ON CONFLICT DO NOTHING`, [cuentaId]);
    await assert.rejects(pg.query(`UPDATE configuracion_agente SET agente_tras_traspaso_senales = ARRAY['otra'] WHERE cuenta_id = $1`, [cuentaId]));
    await assert.rejects(pg.query(`UPDATE configuracion_agente SET agente_tras_traspaso_senales = ARRAY['nota','nota'] WHERE cuenta_id = $1`, [cuentaId]));
    await pg.query(`UPDATE configuracion_agente SET agente_tras_traspaso_senales = NULL WHERE cuenta_id = $1`, [cuentaId]);
  });
});

//************************************************//
//****  Validadores del contrato               ****//
//************************************************//

describe('contratos/modulo-ia: validación pura', () => {
  it('una sección con todos los errores a la vez; vacío = null', () => {
    const r = validarSeccionIa('comportamiento', { tono: 'gritón', identidad: 'corto', asesorar: '   ' });
    assert.equal(r.valor, null);
    assert.deepEqual(r.detalles.map(d => d.campo).sort(), ['identidad', 'tono']);
    const ok = validarSeccionIa('horarios', { rafagaEsperaS: 8, atencionAgente: { modo: '24x7' } });
    assert.deepEqual(ok.valor, { rafagaEsperaS: 8, atencionAgente: { modo: '24x7' } });
    assert.equal(validarSeccionIa('horarios', { rafagaEsperaS: 121 }).detalles[0]?.campo, 'rafagaEsperaS');
    assert.equal(validarSeccionIa('datosPersonales', { plazoRespuestaDiasHabiles: 0 }).detalles.length, 1);
  });

  it('servicios: uno nuevo exige sus textos; los obligatorios no se desactivan; el equipo debe existir', () => {
    const nuevo = validarElementoIa('servicio', 'cambio-de-cita', { valor: { nombre: 'Cambio de cita' } });
    assert.deepEqual(nuevo.detalles.map(d => d.campo).sort(), ['cuandoAplica', 'queHace']);
    assert.equal(validarElementoIa('servicio', 'crisis', { valor: {}, activo: false }).detalles[0]?.campo, 'activo');
    assert.equal(validarElementoIa('servicio', 'queja', { valor: { responsable: 'nadie' } }).detalles[0]?.campo, 'responsable');
    // Un inicial con todo null es válido: vale por defecto.
    assert.equal(validarElementoIa('servicio', 'queja', { valor: {} }).detalles.length, 0);
  });

  it('la lista efectiva fusiona defectos y filas campo a campo', () => {
    const lista = elementosEfectivosIa('servicio', [
      { tipo: 'servicio', clave: 'queja', datos: { queHace: 'Texto del negocio para quejas, inventado.' } as never, activo: true, orden: 0 },
      { tipo: 'servicio', clave: 'pide-persona', datos: {} as never, activo: false, orden: 1 },
    ]);
    const queja = lista.find(p => p.clave === 'queja')!;
    assert.equal(queja.origen, 'editado');
    assert.equal(queja.efectivo.queHace, 'Texto del negocio para quejas, inventado.');
    assert.equal(queja.efectivo.nombre, 'Queja');
    assert.equal(lista.length, IA_POR_DEFECTO.elementos.servicio.length);
    // siete protocolos por defecto (se suma «Amenaza de demanda o denuncia»).
    assert.equal(elementosEfectivosIa('servicio', [], true).length, 7);
    assert.equal(lista.find(p => p.clave === 'pide-persona')!.activo, false);
  });

  it('ficha: formato al escribir, condiciones al agendar', () => {
    const edad = IA_POR_DEFECTO.elementos.dato_agendar.find(d => d.clave === 'edad')!.datos.validacion;
    assert.deepEqual(validarCampoFicha('edad', '16', edad), { valor: '16' });
    assert.ok('error' in validarCampoFicha('edad', 'dieciséis', edad));
    const documento = IA_POR_DEFECTO.elementos.dato_agendar.find(d => d.clave === 'numeroDocumento')!.datos.validacion;
    assert.deepEqual(validarCampoFicha('numeroDocumento', '1.000.000.001', documento, 'CC'), { valor: '1000000001' });
    assert.ok('error' in validarCampoFicha('numeroDocumento', 'AB123', documento, 'CC'));
    const campos = elementosEfectivosIa('dato_agendar', [], true);
    const faltan = faltanFicha(campos, { nombres: 'Ana', edad: '16', diaPreferido: '2000-01-01' }, '2026-11-16');
    // El día y la hora los trae el cupo: no son «Datos para agendar» y no faltan.
    assert.equal(faltan.apartar.some(f => f.campo === 'diaPreferido'), false);
    assert.equal(faltan.apartar.find(f => f.campo === 'apellidos')?.motivo, 'falta');
    assert.equal(faltan.apartar.some(f => f.campo === 'nombres'), false);
  });

  it('los valores por defecto siguen las reglas del equipo: datos antes de pasar, sin prometer contacto', () => {
    // Nunca promete que una persona la va a contactar o escribir, ni que «una asesora» la orienta.
    const promesa = /te comunico|te paso con|te (?:va|van) a (?:contactar|escribir|llamar)|te contacta|te escribe|te confirma|una asesora te|comunicarla con/i;
    const textos = [
      // R17 (081): «Cuándo pasa a una persona» es una lista; cuenta cada situación.
      // Los números de Comportamiento (naturalidad, precio insistente) no son textos.
      ...Object.values(IA_POR_DEFECTO.comportamiento).flat().filter((t): t is string => typeof t === 'string'),
      // «Mensajes fijos»: lo que sale tal cual hacia el cliente.
      ...Object.values(IA_POR_DEFECTO.mensajesFijos).flat().filter((t): t is string => typeof t === 'string'),
      ...IA_POR_DEFECTO.elementos.servicio.map(p => p.datos.mensajeCliente ?? ''),
      ...IA_POR_DEFECTO.elementos.dato_agendar.map(d => d.datos.validacion.mensaje ?? ''),
    ];
    for (const texto of textos) assert.doesNotMatch(texto, promesa);
    // Pide una persona: primero los datos; con ellos completos, la pasa y sigue atendiéndola.
    const pidePersona = IA_POR_DEFECTO.elementos.servicio.find(p => p.clave === 'pide-persona')!.datos;
    assert.equal(pidePersona.pideDatos, true);
    assert.equal(pidePersona.sigueAtendiendo, true);
    assert.match(pidePersona.queHace, /Datos para agendar/);
    assert.match(pidePersona.mensajeCliente ?? '', /necesito primero unos datos/);
    // La única excepción: riesgo vital o urgencia médica grave.
    assert.match(IA_POR_DEFECTO.comportamiento.nuncaHacer, /sin los «Datos para agendar», salvo riesgo vital o una emergencia/);
    assert.deepEqual(IA_POR_DEFECTO.datosParaAgendar, { sinDatosEnRiesgoVital: true, sinDatosEnUrgenciaGrave: true });
    for (const clave of ['crisis', 'sintoma-post-servicio']) {
      assert.equal(IA_POR_DEFECTO.elementos.servicio.find(p => p.clave === clave)!.datos.pideDatos, false, clave);
    }
    // Y siguen pasando los validadores del contrato.
    for (const p of IA_POR_DEFECTO.elementos.servicio) {
      assert.deepEqual(validarElementoIa('servicio', p.clave, { valor: p.datos, activo: true }).detalles, [], p.clave);
    }
    assert.deepEqual(validarSeccionIa('comportamiento', IA_POR_DEFECTO.comportamiento).detalles, []);
  });

  it('voz: la transcripción admite «local» (Whisper propio); la voz con que responde, no', () => {
    assert.deepEqual(validarSeccionIa('voz', { transcripcion: true, proveedorTranscripcion: 'local', proveedorVoz: 'elevenlabs' }), {
      detalles: [],
      valor: { leerFotos: null, transcripcion: true, responderConVoz: null, proveedorTranscripcion: 'local', proveedorVoz: 'elevenlabs' },
    });
    assert.deepEqual(validarSeccionIa('voz', { proveedorVoz: 'local' }).detalles.map(d => d.campo), ['proveedorVoz']);
    assert.deepEqual(validarSeccionIa('voz', { proveedorTranscripcion: 'whisper' }).detalles.map(d => d.campo), ['proveedorTranscripcion']);
  });

  it('días hábiles: sin domingos ni festivos', () => {
    // Viernes + 3 días hábiles: sáb 5, lun 7, (mar 8 festivo), mié 9.
    const vence = venceEnDiasHabiles(new Date('2026-12-04T15:00:00Z'), 3);
    assert.equal(vence.toISOString(), '2026-12-10T04:59:59.999Z');
  });
});

//************************************************//
//****  Borrador, publicación y versiones      ****//
//************************************************//

describe('borrador y publicada', () => {
  it('sin nada guardado: todo por defecto, versión 0, sin cambios', async () => {
    const r = await casos.resumen(ctx());
    assert.equal(r.publicada.version, 0);
    assert.equal(r.borrador.hayCambios, false);
    const v = await casos.verSeccion(ctx(), 'comportamiento', 'borrador');
    assert.equal(v.valor, null);
    assert.equal((v.efectivo as { tono: string }).tono, 'calido');
    const marca = await agente.marca(cuentaId);
    assert.deepEqual([marca.version, marca.actualizadoEn], [0, null]);
    // la huella de lo que el agente lee de la agenda.
    assert.match(String(marca.huella), /^[0-9a-f]{16}$/);
  });

  it('guardar una sección sube la revisión; una revisión vieja es un 409', async () => {
    const antes = await revision();
    const v = await casos.guardarSeccion(ctx(), 'comportamiento', { valor: { tono: 'formal', identidad: 'Eres el asistente virtual inventado del negocio de prueba.' }, revision: antes });
    assert.equal(v.revision, antes + 1);
    assert.equal((v.valor as { tono: string }).tono, 'formal');
    await assert.rejects(casos.guardarSeccion(ctx(), 'comportamiento', { valor: null, revision: antes }), ErrorConflicto);
    await assert.rejects(casos.guardarSeccion(ctx(), 'voz', { valor: { proveedorVoz: 'otro' }, revision: antes + 1 }), ErrorValidacion);
    const auditoria = await auditoriaDe(pg, 'ia_seccion_editada');
    assert.equal(auditoria.at(-1)?.despues.campos.tono, 'formal');
    assert.equal(auditoria.at(-1)?.antes.campos.tono, null);
  });

  it('listas: guardar, desactivar, proteger obligatorios y responsables en uso', async () => {
    let lista = await casos.guardarElemento(ctx(), 'servicios', 'cambio-de-cita', {
      valor: { nombre: 'Cambio de cita', cuandoAplica: 'El cliente quiere mover su cita a otro día.', queHace: 'Pásala al equipo de agenda con una nota.', responsable: 'agenda' },
      revision: await revision(),
    });
    assert.equal(lista.items.find(i => i.clave === 'cambio-de-cita')?.origen, 'negocio');
    await assert.rejects(casos.guardarElemento(ctx(), 'servicios', 'crisis', { valor: {}, activo: false, revision: await revision() }), ErrorValidacion);
    await casos.guardarElemento(ctx(), 'responsables', 'recepcion', { valor: { nombre: 'Recepción', tipo: 'equipo' }, revision: await revision() });
    await casos.guardarElemento(ctx(), 'servicios', 'queja', { valor: { responsable: 'recepcion' }, revision: await revision() });
    await assert.rejects(casos.borrarElemento(ctx(), 'responsables', 'recepcion', await revision()), ErrorValidacion);
    lista = await casos.guardarElemento(ctx(), 'servicios', 'pide-persona', { valor: {}, activo: false, revision: await revision() });
    assert.equal(lista.items.find(i => i.clave === 'pide-persona')?.activo, false);
  });

  it('publicar: versión 1, foto inmutable, tono a ajustes_cuenta y marca para el agente', async () => {
    const r = await casos.publicar(ctx(), { revision: await revision(), nota: 'Primera publicación de prueba' });
    assert.equal(r.version, 1);
    const tono = await pg.query<{ tono: string }>(`SELECT tono FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId]);
    assert.equal(tono.rows[0]?.tono, 'formal');
    const resumen = await casos.resumen(ctx());
    assert.equal(resumen.publicada.version, 1);
    assert.equal(resumen.borrador.hayCambios, false);
    assert.equal((await agente.marca(cuentaId)).version, 1);
    await assert.rejects(casos.publicar(ctx(), { revision: await revision() }), ErrorReglaNegocio);
    const versiones = await casos.versiones(ctx(), undefined);
    assert.equal(versiones.items[0]?.nota, 'Primera publicación de prueba');
    const contexto = await new CasosAgenteInterno(baseConTransaccion(pg) as never, cifradorTransparente as never, { hash: (t: string) => `h-${t}` } as never, new Auditor(baseConTransaccion(pg) as never))
      .contexto({ telefono: '+573001110777', chatwootConversacionId: '7001' });
    assert.equal(contexto.ia.version, 1);
    assert.deepEqual(contexto.operacion.trasTraspaso, { responde: null, senales: null });
  });

  it('el borrador no llega al agente hasta publicar; descartar y restaurar', async () => {
    await casos.guardarSeccion(ctx(), 'horarios', { valor: { rafagaEsperaS: 12 }, revision: await revision() });
    assert.equal((await agente.configuracion(cuentaId, 'publicada')).cuerpo.horarios.rafagaEsperaS, null);
    assert.equal((await agente.configuracion(cuentaId, 'borrador')).cuerpo.horarios.rafagaEsperaS, 12);
    const diferencias = await casos.diferencias(ctx());
    assert.deepEqual(diferencias.cambios.map(c => `${c.seccion}.${c.campo}`), ['horarios.rafagaEsperaS']);
    await casos.descartar(ctx(), { revision: await revision() });
    assert.equal((await casos.diferencias(ctx())).cambios.length, 0);
    // v2 con un cambio, luego restaurar v1 y publicar: v3 con origen «restauracion».
    await casos.guardarSeccion(ctx(), 'voz', { valor: { transcripcion: true }, revision: await revision() });
    assert.equal((await casos.publicar(ctx(), { revision: await revision() })).version, 2);
    await casos.restaurar(ctx(), 1, { revision: await revision() });
    const v3 = await casos.publicar(ctx(), { revision: await revision() });
    assert.equal(v3.version, 3);
    const items = (await casos.versiones(ctx(), undefined)).items;
    assert.deepEqual({ origen: items[0]?.origen, restauradaDe: items[0]?.restauradaDe }, { origen: 'restauracion', restauradaDe: 1 });
    assert.equal((await agente.configuracion(cuentaId, 'publicada')).cuerpo.voz.transcripcion, null);
    const historial = await casos.historial(ctx(), undefined);
    assert.ok(historial.items.some(i => i.accion === 'ia_publicada'));
    assert.ok(historial.items.some(i => i.accion === 'ia_version_restaurada'));
  });
});

//************************************************//
//****  Lo que recibe y consulta el agente     ****//
//************************************************//

describe('lo que recibe el agente', () => {
  it('la configuración: null donde no hay valor, ETag estable, datos para agendar y asesoría', async () => {
    const a = await agente.configuracion(cuentaId, 'publicada');
    const b = await agente.configuracion(cuentaId, 'publicada');
    assert.equal(a.etag, b.etag);
    assert.equal(a.cuerpo.comportamiento.tono, 'formal');
    assert.equal(a.cuerpo.datosPersonales.plazoRespuestaDiasHabiles, null);
    assert.equal(a.cuerpo.datosParaAgendar.sinDatosEnRiesgoVital, true);
    assert.deepEqual(a.cuerpo.datosParaAgendar.campos.map(c => c.clave), IA_POR_DEFECTO.elementos.dato_agendar.map(d => d.clave));
    assert.equal(a.cuerpo.asesoria.precioCop, 300000);
    assert.ok(a.cuerpo.herramientas.servicios.some(p => p.clave === 'cambio-de-cita'));
    assert.equal(a.cuerpo.herramientas.servicios.some(p => p.clave === 'pide-persona'), false);
    assert.ok(a.cuerpo.horarios.festivos.every(f => /^\d{4}-\d{2}-\d{2}$/.test(f)));
    // Ningún teléfono de una persona;: el único es el del negocio para llamar («Datos del negocio»), vacío hasta que
    // el negocio lo ponga.
    assert.deepEqual(a.cuerpo.negocio, { nombre: null, direccion: null, comoLlegar: null, telefono: null });
    assert.equal(JSON.stringify({ ...a.cuerpo, negocio: undefined }).includes('telefono'), false);
  });

  it('servicios por tema y uno con su responsable resuelto', async () => {
    const r = await agente.servicios(cuentaId, 'me mandaron el comprobante de la transferencia', undefined, 'publicada');
    assert.equal(r.cuerpo.servicios[0]?.clave, 'comprobante-pago');
    const uno = await agente.servicio(cuentaId, 'queja', 'publicada');
    assert.deepEqual({ clave: uno.responsable?.clave, nombre: uno.responsable?.nombre }, { clave: 'recepcion', nombre: 'Recepción' });
    assert.equal(uno.editado, true);
    await assert.rejects(agente.servicio(cuentaId, 'pide-persona', 'publicada'));
  });

  it('profesionales y qué hacen', async () => {
    const profesional = await crearProfesional(pg, cuentaId, 'Profesional Inventada');
    const servicio = randomUUID();
    await pg.query(
      `INSERT INTO servicios (id, cuenta_id, codigo, nombre, categoria, descripcion_publica) VALUES ($1, $2, 'PRUEBAIA', 'Plan inventada', 'General', 'Descripción inventada.')`,
      [servicio, cuentaId],
    );
    await pg.query(`INSERT INTO matriz_routing (id, cuenta_id, servicio_id, profesional_id) VALUES ($1, $2, $3, $4)`, [randomUUID(), cuentaId, servicio, profesional]);
    const r = await agente.profesionales(cuentaId, 'plan');
    assert.deepEqual(r.profesionales, [{ nombre: 'Profesional Inventada', especialidades: [], servicios: ['Plan inventada'], esReferente: false }]);
    assert.deepEqual((await agente.profesionales(cuentaId, 'ortodoncia')).profesionales, []);
  });

  it('una sola consulta de profesionales: con usuario no activo no sale en el panel, en el agente ni en el conteo', async () => {
    const profesional = await crearProfesional(pg, cuentaId, 'Profesional Inactiva Inventada');
    const visibles = async () => ({
      panel: (await datos.profesionales(ctx())).items.map(e => e.nombre),
      agente: (await agente.profesionales(cuentaId, undefined)).profesionales.map(e => e.nombre),
      conteo: (await agente.configuracion(cuentaId, 'publicada')).cuerpo.herramientas.profesionales,
    });
    const antes = await visibles();
    assert.ok(antes.panel.includes('Profesional Inactiva Inventada'));
    assert.deepEqual(antes.panel, antes.agente);
    assert.equal(antes.conteo, antes.panel.length);
    await pg.query(`UPDATE usuarios SET estado = 'suspendido' WHERE id = (SELECT usuario_id FROM profesionales WHERE id = $1)`, [profesional]);
    const despues = await visibles();
    assert.equal(despues.panel.includes('Profesional Inactiva Inventada'), false);
    assert.deepEqual(despues.panel, despues.agente);
    assert.equal(despues.conteo, despues.panel.length);
    assert.equal(despues.conteo, antes.conteo - 1);
  });
});

//************************************************//
//****  Ficha del cliente                   ****//
//************************************************//

describe('ficha del cliente', () => {
  it('guarda campo por campo cifrado, escribe la identidad en el lead y calcula lo que falta', async () => {
    const lead = await leadCifrado();
    const r = await fichas.actualizar(cuentaId, {
      persona: { tipo: 'lead', id: lead },
      campos: [
        { campo: 'numeroDocumento', valor: '1000000001', fuente: 'cliente', turnoId: 't-1', chatwootMensajeId: '91' },
        { campo: 'tipoDocumento', valor: 'cc', fuente: 'cliente', turnoId: 't-1' },
        { campo: 'nombres', valor: 'Ana María', fuente: 'cliente', turnoId: 't-1' },
        { campo: 'apellidos', valor: 'Prueba Inventada', fuente: 'cliente', turnoId: 't-1' },
        { campo: 'edad', valor: '16', fuente: 'cliente', turnoId: 't-2' },
        { campo: 'colorFavorito', valor: 'azul', fuente: 'cliente' },
      ],
    });
    assert.deepEqual(r.rechazados.map(x => x.campo), ['colorFavorito']);
    assert.equal(r.campos.tipoDocumento?.valor, 'CC');
    assert.equal(r.campos.numeroDocumento?.turnoId, 't-1');
    const guardado = await pg.query<{ valor_cifrado: string }>(`SELECT valor_cifrado FROM ficha_ia_campos WHERE persona_id = $1 AND campo = 'numeroDocumento'`, [lead]);
    assert.match(guardado.rows[0]!.valor_cifrado, /^v1\./);
    assert.equal(guardado.rows[0]!.valor_cifrado.includes('1000000001'), false);
    const enLead = await pg.query<{ tipo_documento: string; documento_cifrado: string; segundo_apellido_cifrado: string }>(
      `SELECT tipo_documento, documento_cifrado, segundo_apellido_cifrado FROM leads WHERE id = $1`,
      [lead],
    );
    assert.equal(enLead.rows[0]!.tipo_documento, 'CC');
    assert.equal(cifrador.descifrar(enLead.rows[0]!.documento_cifrado), '1000000001');
    assert.equal(cifrador.descifrar(enLead.rows[0]!.segundo_apellido_cifrado), 'Inventada');
    const auditoria = (await auditoriaDe(pg, 'ficha_ia_actualizada')).at(-1)!;
    assert.deepEqual(auditoria.despues.campos, ['tipoDocumento', 'numeroDocumento', 'nombres', 'apellidos', 'edad']);
    assert.equal(JSON.stringify(auditoria).includes('1000000001'), false);
    assert.equal(JSON.stringify(auditoria).includes('Ana'), false);
  });

  it('un documento inválido se rechaza y los demás se guardan; en un cliente sus columnas no se tocan', async () => {
    const cliente = await clienteCifrada('Lucía');
    const r = await fichas.actualizar(cuentaId, {
      persona: { tipo: 'cliente', id: cliente },
      campos: [
        { campo: 'tipoDocumento', valor: 'CC', fuente: 'cliente' },
        { campo: 'numeroDocumento', valor: 'ABC', fuente: 'cliente' },
        { campo: 'diaPreferido', valor: '2099-01-15', fuente: 'cliente' },
      ],
    });
    assert.deepEqual(r.rechazados.map(x => x.campo), ['numeroDocumento']);
    assert.equal(r.campos.nombres?.fuente, 'crm');
    assert.equal(r.campos.nombres?.valor, 'Lucía');
    const fila = await pg.query<{ tipo_documento: string | null }>(`SELECT tipo_documento FROM clientes WHERE id = $1`, [cliente]);
    assert.equal(fila.rows[0]!.tipo_documento, null);
  });

  it('el panel exige además poder ver leads o clientes, y deja la consulta en la auditoría', async () => {
    const lead = await leadCifrado();
    const ficha = await datos.ficha(ctx(), 'lead', lead);
    assert.equal(ficha.persona.id, lead);
    assert.ok((await auditoriaDe(pg, 'ficha_ia_consultada')).length >= 1);
  });
});

//************************************************//
//****  Solicitudes de datos                   ****//
//************************************************//

describe('solicitudes de datos (protección de datos)', () => {
  it('desde el agente: idempotente y sin vencimiento si el negocio no fijó plazo', async () => {
    const lead = await leadCifrado();
    const cuerpo = { tipo: 'no_contacto', persona: { tipo: 'lead', id: lead }, chatwootConversacionId: '55', chatwootMensajeId: '501', resumen: 'Pide no ser contactada por WhatsApp.' };
    const a = await solicitudes.registrarDesdeAgente(cuentaId, cuerpo);
    const b = await solicitudes.registrarDesdeAgente(cuentaId, cuerpo);
    assert.equal(a.nueva, true);
    assert.equal(b.nueva, false);
    assert.equal(a.id, b.id);
    assert.equal(a.venceEn, null);
    assert.equal(a.plazoRespuestaDiasHabiles, null);
  });

  it('con plazo publicado calcula el vencimiento; estados y cierre con nota', async () => {
    await casos.guardarSeccion(ctx(), 'datosPersonales', { valor: { plazoRespuestaDiasHabiles: 10 }, revision: await revision() });
    await casos.publicar(ctx(), { revision: await revision() });
    const r = await solicitudes.registrarDesdeAgente(cuentaId, { tipo: 'suprimir_datos', persona: null, chatwootConversacionId: '56', chatwootMensajeId: '502', resumen: 'Pide suprimir sus datos.' });
    assert.equal(r.plazoRespuestaDiasHabiles, 10);
    assert.ok(r.venceEn && new Date(r.venceEn).getTime() > Date.now() + 9 * 86_400_000);
    await assert.rejects(solicitudes.actualizar(ctx(), r.id, { estado: 'respondida' }), ErrorValidacion);
    const tramite = await solicitudes.actualizar(ctx(), r.id, { estado: 'en_tramite' });
    assert.equal(tramite.responsable, 'Administradora inventada');
    const cerrada = await solicitudes.actualizar(ctx(), r.id, { estado: 'respondida', notaCierre: 'Se suprimieron los datos y se le avisó por correo.' });
    assert.equal(cerrada.estado, 'respondida');
    await assert.rejects(solicitudes.actualizar(ctx(), r.id, { estado: 'en_tramite' }), ErrorReglaNegocio);
    const bandeja = await solicitudes.listar(ctx(), {});
    assert.ok(bandeja.conteo.respondida >= 1);
    assert.ok(bandeja.items.some(i => i.id === r.id));
    assert.ok((await auditoriaDe(pg, 'solicitudes_datos_consultadas')).length >= 1);
  });
});

//************************************************//
//****  Secciones con efecto inmediato         ****//
//************************************************//

describe('conocimiento, asesoría y reglas', () => {
  it('el estado se traduce a activo y por confirmar, y la versión vieja es un 409', async () => {
    const creado = await datos.crearConocimiento(ctx(), { clave: 'negocio-parqueo-ia', categoria: 'datos_negocio', tema: 'Parqueadero', valor: 'Parqueadero inventado.', estado: 'por_confirmar' });
    assert.equal(creado.estado, 'por_confirmar');
    const vigente = await datos.editarConocimiento(ctx(), creado.id, { estado: 'vigente', version: creado.version });
    assert.equal(vigente.estado, 'vigente');
    await assert.rejects(datos.editarConocimiento(ctx(), creado.id, { estado: 'retirado', version: creado.version }), ErrorConflicto);
    const retirado = await datos.editarConocimiento(ctx(), creado.id, { estado: 'retirado', version: vigente.version });
    assert.equal(retirado.estado, 'retirado');
    assert.equal((await datos.listarConocimiento(ctx(), { estado: 'retirado' })).items.some(t => t.id === creado.id), true);
  });

  it('asesoría: precio en ajustes y condiciones y medios de pago como temas que ve el agente', async () => {
    const v = await datos.guardarAsesoria(ctx(), { precioCop: 300000, condiciones: 'Se abona al servicio (inventado).', mediosPago: 'Tarjeta o transferencia (inventado).', estado: 'vigente' });
    assert.deepEqual({ precio: v.precioCop, estado: v.estado }, { precio: 300000, estado: 'vigente' });
    const enAgente = await agente.asesoria(baseConTransaccion(pg) as never, cuentaId);
    assert.equal(enAgente.mediosPago, 'Tarjeta o transferencia (inventado).');
    const porConfirmar = await datos.guardarAsesoria(ctx(), { estado: 'por_confirmar' });
    assert.equal(porConfirmar.estado, 'por_confirmar');
  });

  it('reglas: las de reglas_agente, con las obligatorias', async () => {
    const r = await datos.listarReglas(ctx());
    assert.ok(r.reglas.some(x => x.bloqueada && x.codigo === 'sin_precios'));
  });
});

//************************************************//
//****: «Voz y fotos» ****//
//************************************************//

describe('«Voz y fotos»: tres interruptores, auditoría y la configuración', () => {
  it('por defecto, los tres prendidos (como atendía el agente); sí, no o vacío', () => {
    assert.deepEqual(
      { leerFotos: IA_POR_DEFECTO.voz.leerFotos, transcripcion: IA_POR_DEFECTO.voz.transcripcion, responderConVoz: IA_POR_DEFECTO.voz.responderConVoz },
      { leerFotos: true, transcripcion: true, responderConVoz: true },
    );
    assert.deepEqual(validarSeccionIa('voz', { leerFotos: false, responderConVoz: null }).detalles, []);
    assert.deepEqual(validarSeccionIa('voz', { leerFotos: 'no', responderConVoz: 1 }).detalles.map(d => d.campo), ['leerFotos', 'responderConVoz']);
  });

  it('una voz que el agente no sabe usar (Gemini) no se puede elegir: se guardaba y no hacía nada', () => {
    const r = validarSeccionIa('voz', { proveedorVoz: 'gemini' });
    assert.deepEqual(r.detalles.map(d => d.campo), ['proveedorVoz']);
    assert.match(r.detalles[0]!.mensaje, /no está disponible/);
  });

  it('apagarlos queda en la auditoría (quién y cuándo, antes y después) y llega al agente al publicar', async () => {
    await casos.guardarSeccion(ctx(), 'voz', { valor: { leerFotos: false, transcripcion: false, responderConVoz: false }, revision: await revision() });
    const editada = (await auditoriaDe(pg, 'ia_seccion_editada')).at(-1)!;
    assert.equal(editada.actor_id, adminId);
    assert.deepEqual(
      { antes: [editada.antes.campos.leerFotos ?? null, editada.antes.campos.responderConVoz ?? null], despues: [editada.despues.campos.leerFotos, editada.despues.campos.transcripcion, editada.despues.campos.responderConVoz] },
      { antes: [null, null], despues: [false, false, false] },
    );
    const cuando = await pg.query<{ ocurrido_en: Date }>(`SELECT ocurrido_en FROM auditoria WHERE accion = 'ia_seccion_editada' ORDER BY ocurrido_en DESC LIMIT 1`);
    assert.ok(cuando.rows[0]?.ocurrido_en instanceof Date);
    // Lo ve en «Historial» del módulo, con su nombre.
    assert.ok((await casos.historial(ctx(), undefined)).items.some(i => i.accion === 'ia_seccion_editada'));
    // Hasta publicar, el agente sigue con lo de antes; al publicar, apagados.
    assert.equal((await agente.configuracion(cuentaId, 'publicada')).cuerpo.voz.leerFotos ?? null, null);
    await casos.publicar(ctx(), { revision: await revision() });
    assert.deepEqual(
      (({ leerFotos, transcripcion, responderConVoz }) => ({ leerFotos, transcripcion, responderConVoz }))((await agente.configuracion(cuentaId, 'publicada')).cuerpo.voz),
      { leerFotos: false, transcripcion: false, responderConVoz: false },
    );
    assert.equal((await auditoriaDe(pg, 'ia_publicada')).at(-1)?.actor_id, adminId);
  });

  it('un servicio que no está autorizado no se puede elegir (como el modelo); «Whisper propio» siempre', async () => {
    const antes = process.env.CRM_PROVEEDORES_PERMITIDOS;
    try {
      delete process.env.CRM_PROVEEDORES_PERMITIDOS; // por defecto: DeepSeek y ElevenLabs
      const vista = await casos.verSeccion(ctx(), 'voz', 'borrador');
      assert.deepEqual(vista.noAutorizados?.map(n => n.proveedor), ['gemini']);
      assert.match(vista.noAutorizados![0]!.aviso, /no está entre los servicios que el negocio autorizó/);
      await assert.rejects(
        casos.guardarSeccion(ctx(), 'voz', { valor: { proveedorTranscripcion: 'gemini' }, revision: await revision() }),
        (e: unknown) => e instanceof ErrorValidacion && e.detalles.some(d => d.campo === 'voz.proveedorTranscripcion' && /autoriz/.test(d.mensaje)),
      );
      await casos.guardarSeccion(ctx(), 'voz', { valor: { proveedorTranscripcion: 'local', proveedorVoz: 'elevenlabs' }, revision: await revision() });
      // Si ElevenLabs sale de la configuración: no se puede elegir de nuevo, pero lo ya elegido no bloquea guardar otra cosa
      // (apagar un interruptor) y volver a «por defecto» siempre se puede.
      process.env.CRM_PROVEEDORES_PERMITIDOS = 'deepseek';
      assert.deepEqual((await casos.verSeccion(ctx(), 'voz', 'borrador')).noAutorizados?.map(n => n.proveedor), ['elevenlabs', 'gemini']);
      await casos.guardarSeccion(ctx(), 'voz', { valor: { proveedorTranscripcion: 'local', proveedorVoz: 'elevenlabs', leerFotos: false }, revision: await revision() });
      await assert.rejects(casos.guardarSeccion(ctx(), 'voz', { valor: { proveedorTranscripcion: 'elevenlabs', proveedorVoz: 'elevenlabs' }, revision: await revision() }), ErrorValidacion);
      await casos.guardarSeccion(ctx(), 'voz', { valor: null, revision: await revision() });
    } finally {
      if (antes === undefined) delete process.env.CRM_PROVEEDORES_PERMITIDOS;
      else process.env.CRM_PROVEEDORES_PERMITIDOS = antes;
    }
  });
});
