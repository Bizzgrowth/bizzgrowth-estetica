import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { Module, type INestApplication, type LoggerService } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { PGlite } from '@electric-sql/pglite';
import { FabricaRol, MATRIZ_ROLES, PERMISOS, textoSinCanal } from '../../contratos/src/index';
import { AppModule } from '../src/app.module';
import {
  ErrorEnvioNoIntentado,
  type MensajeEnviado,
  type MensajeSaliente,
  type ProveedorMensajeria,
} from '../src/integraciones/puertos';
import { CasosAgenda } from '../src/modulos/agenda/casos-agenda';
import { CasosConfirmacionProfesional } from '../src/modulos/agenda/casos-confirmacion-profesional';
import {
  CONTROLADORES_CONFIRMACION_PROFESIONAL,
  CRON_CONFIRMACION_PROFESIONAL,
  PROVEEDORES_CONFIRMACION_PROFESIONAL,
  TRABAJO_CONFIRMACION_PROFESIONAL,
  TrabajoConfirmacionProfesional,
} from '../src/modulos/agenda/confirmacion-profesional';
import {
  ControladorAvisosAgenda,
  ControladorConfirmacionProfesional,
  ControladorInternoProfesional,
} from '../src/modulos/agenda/controlador-confirmacion-profesional';
import {
  ESPACIO_MINUTOS_POR_DEFECTO,
  MAX_INTENTOS_PROFESIONAL,
  OPCIONES_CONFIRMACION_PROFESIONAL,
  RELOJ_CONFIRMACION_PROFESIONAL,
  citaTrasRespuesta,
  decidirSolicitud,
  faltasCanal,
  opcionesConfirmacionProfesionalDesdeEntorno,
  siguienteHueco,
  validarPropuesta,
  type OpcionesConfirmacionProfesional,
} from '../src/modulos/agenda/reglas-confirmacion-profesional';
import { TrabajosAgenda } from '../src/modulos/agenda/trabajos-agenda';
import { PROVEEDOR_MENSAJERIA } from '../src/integraciones/puertos';
import { Auditor } from '../src/nucleo/auditor';
import { BaseDatos } from '../src/nucleo/base-datos';
import { Cifrador } from '../src/nucleo/cifrador';
import { Colas } from '../src/nucleo/colas';
import { Configuracion } from '../src/nucleo/configuracion';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';
import { FiltroErrores } from '../src/nucleo/filtro-errores';
import { GuardiaAcceso } from '../src/nucleo/guardia';
import { GuardiaServicio } from '../src/nucleo/guardia-servicio';
import { baseConTransaccion, cifradorTransparente, contextoDe, crearCitaDirecta, crearCuenta, crearCliente, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, diferencias, esquema, hasta, migracionesDelMigrador } from './apoyo-pglite';

/**
 * E-P2E ·: el profesional confirma, rechaza o propone
 * otra hora; sin respuesta escala;: cada cita creada, reagendada o
 * cancelada deja un aviso para recepción en el panel.
 *
 * Primero las reglas puras; después el servicio sobre PostgreSQL de verdad
 * (PGlite con el migrador real, que incluye la 045) con `CasosAgenda` real y
 * una mensajería falsa que guarda lo que se le pide: **ningún mensaje sale de
 * la máquina**. Al final, el cableado HTTP con la guardia de permisos real y
 * `GuardiaServicio`. Reloj fijo en el martes a las 10:00 de
 * zona del negocio; la cita, el miércoles a las 09:00. Las personas son [EJEMPLO].
 */

const b = (fecha: string, hora: string) => new Date(`${fecha}T${hora}:00-05:00`);
const MARTES_10 = b('2026-11-03', '10:00');
const minutos = (n: number) => n * 60_000;
const PLANTILLA = 'confirmacion_profesional_v1';
const TEL_PROFESIONAL = '+573101112233';

//*************************************************//
//****  Reglas puras                           ****//
//*************************************************//

describe('confirmación del profesional · configuración', () => {
  it('apagado por defecto; solo «encendido» enciende; la plantilla vacía o con un nombre que Meta no acepta no cuenta', () => {
    assert.deepEqual(opcionesConfirmacionProfesionalDesdeEntorno({}), { encendido: false, plantilla: null, espacioMinutos: ESPACIO_MINUTOS_POR_DEFECTO });
    assert.equal(opcionesConfirmacionProfesionalDesdeEntorno({ CRM_CONFIRMACION_PROFESIONAL: 'si' }).encendido, false);
    assert.equal(opcionesConfirmacionProfesionalDesdeEntorno({ CRM_CONFIRMACION_PROFESIONAL: ' Encendido ' }).encendido, true);
    assert.equal(opcionesConfirmacionProfesionalDesdeEntorno({ CRM_PLANTILLA_CONFIRMACION_PROFESIONAL: ` ${PLANTILLA} ` }).plantilla, PLANTILLA);
    assert.equal(opcionesConfirmacionProfesionalDesdeEntorno({ CRM_PLANTILLA_CONFIRMACION_PROFESIONAL: 'Confirmación Profesional' }).plantilla, null);
  });

  it('el espaciamiento [PENDIENTE CLIENTE d5]: 120 min por defecto; se acepta entre 15 y 1440', () => {
    assert.equal(ESPACIO_MINUTOS_POR_DEFECTO, 120);
    assert.equal(opcionesConfirmacionProfesionalDesdeEntorno({ CRM_CONFIRMACION_PROFESIONAL_ESPACIO_MIN: '30' }).espacioMinutos, 30);
    assert.equal(opcionesConfirmacionProfesionalDesdeEntorno({ CRM_CONFIRMACION_PROFESIONAL_ESPACIO_MIN: '15' }).espacioMinutos, 15);
    assert.equal(opcionesConfirmacionProfesionalDesdeEntorno({ CRM_CONFIRMACION_PROFESIONAL_ESPACIO_MIN: '14' }).espacioMinutos, 120);
    assert.equal(opcionesConfirmacionProfesionalDesdeEntorno({ CRM_CONFIRMACION_PROFESIONAL_ESPACIO_MIN: '1441' }).espacioMinutos, 120);
    assert.equal(opcionesConfirmacionProfesionalDesdeEntorno({ CRM_CONFIRMACION_PROFESIONAL_ESPACIO_MIN: 'dos horas' }).espacioMinutos, 120);
  });

  it('lo que falta para el canal, en orden, y el texto del panel', () => {
    const listo: OpcionesConfirmacionProfesional = { encendido: true, plantilla: PLANTILLA, espacioMinutos: 120 };
    assert.deepEqual(faltasCanal(listo, true), []);
    assert.deepEqual(faltasCanal({ encendido: false, plantilla: null, espacioMinutos: 120 }, false), ['interruptor', 'telefono', 'plantilla']);
    assert.deepEqual(faltasCanal({ ...listo, plantilla: null }, true), ['plantilla']);
    assert.equal(textoSinCanal(['telefono']), 'Sin aviso automático: falta el teléfono del profesional');
    assert.equal(
      textoSinCanal(['plantilla', 'telefono']),
      'Sin aviso automático: falta el teléfono del profesional y la plantilla aprobada por Meta',
    );
    assert.equal(textoSinCanal([]), '');
  });
});

describe('confirmación del profesional · qué hace el trabajo con una solicitud', () => {
  const cita = { estado: 'propuesta' as const, inicio: b('2026-11-04', '09:00') };
  const pendiente = (intentos: number, ultimo: Date | null) => ({ estado: 'pendiente' as const, intentos, ultimoIntentoEn: ultimo });

  it('primer aviso enseguida; el siguiente solo pasado el espaciamiento', () => {
    assert.deepEqual(decidirSolicitud(pendiente(0, null), cita, MARTES_10, 120), { tipo: 'avisar', numero: 1 });
    assert.equal(decidirSolicitud(pendiente(1, MARTES_10), cita, new Date(MARTES_10.getTime() + minutos(119)), 120).tipo, 'esperar');
    assert.deepEqual(decidirSolicitud(pendiente(1, MARTES_10), cita, new Date(MARTES_10.getTime() + minutos(120)), 120), { tipo: 'avisar', numero: 2 });
  });

  it('tres avisos y el espaciamiento cumplido: escala', () => {
    assert.equal(decidirSolicitud(pendiente(3, MARTES_10), cita, new Date(MARTES_10.getTime() + minutos(60)), 120).tipo, 'esperar');
    assert.deepEqual(decidirSolicitud(pendiente(3, MARTES_10), cita, new Date(MARTES_10.getTime() + minutos(120)), 120), { tipo: 'escalar' });
    assert.equal(MAX_INTENTOS_PROFESIONAL, 3);
  });

  it('cita fuera de la agenda o ya ocurrida: se cierra; escalada o respondida: no se toca', () => {
    assert.deepEqual(decidirSolicitud(pendiente(1, null), { ...cita, estado: 'cancelada' }, MARTES_10, 120), { tipo: 'cerrar', motivo: 'cita_cancelada' });
    assert.deepEqual(decidirSolicitud(pendiente(0, null), { ...cita, estado: 'liberada' }, MARTES_10, 120), { tipo: 'cerrar', motivo: 'cita_liberada' });
    assert.deepEqual(decidirSolicitud(pendiente(0, null), { ...cita, inicio: MARTES_10 }, MARTES_10, 120), { tipo: 'cerrar', motivo: 'cita_ocurrio' });
    assert.deepEqual(decidirSolicitud({ estado: 'escalada', intentos: 3, ultimoIntentoEn: null }, { ...cita, estado: 'liberada' }, MARTES_10, 120), { tipo: 'nada' });
    assert.deepEqual(decidirSolicitud({ estado: 'confirmada', intentos: 1, ultimoIntentoEn: null }, cita, MARTES_10, 120), { tipo: 'nada' });
  });

  it('la cita tras cada respuesta, sin inventar estados', () => {
    assert.equal(citaTrasRespuesta('confirmar', 'propuesta'), 'confirmada_local');
    assert.equal(citaTrasRespuesta('confirmar', 'confirmada_local'), 'confirmada_local');
    assert.equal(citaTrasRespuesta('rechazar', 'propuesta'), 'liberada');
    assert.equal(citaTrasRespuesta('rechazar', 'confirmada_local'), 'cancelada');
    assert.equal(citaTrasRespuesta('proponer_otra', 'propuesta'), 'propuesta');
    assert.equal(citaTrasRespuesta('confirmar', 'liberada'), null);
    assert.equal(citaTrasRespuesta('rechazar', 'asistio'), null);
  });
});

describe('confirmación del profesional · disponibilidad', () => {
  const franjas = [{ diaSemana: 3, horaInicio: '08:00', horaFin: '12:00' }];
  const otra = [{ inicio: b('2026-11-04', '11:00'), fin: b('2026-11-04', '11:30') }];
  const media = (fecha: string, hora: string) => ({ inicio: b(fecha, hora), fin: new Date(b(fecha, hora).getTime() + minutos(30)) });

  it('la hora propuesta: futura, dentro de la jornada de ese día y sin cruces', () => {
    assert.equal(validarPropuesta(media('2026-11-04', '10:00'), MARTES_10, franjas, otra), null);
    assert.equal(validarPropuesta(media('2026-11-04', '11:30'), MARTES_10, franjas, otra), null, 'justo después de la otra cita');
    assert.equal(validarPropuesta(media('2026-11-03', '09:00'), MARTES_10, franjas, otra), 'pasada');
    assert.equal(validarPropuesta(media('2026-11-04', '11:45'), MARTES_10, franjas, otra), 'fuera_de_franja', 'termina 12:15');
    assert.equal(validarPropuesta(media('2026-11-05', '10:00'), MARTES_10, franjas, otra), 'fuera_de_franja', 'jueves sin jornada');
    assert.equal(validarPropuesta(media('2026-11-04', '07:30'), MARTES_10, franjas, otra), 'fuera_de_franja');
    assert.equal(validarPropuesta(media('2026-11-04', '10:45'), MARTES_10, franjas, otra), 'cruce');
  });

  it('siguiente disponibilidad: el primer hueco futuro que no se cruza con la hora rechazada', () => {
    const hueco = (fecha: string, hora: string) => ({ inicio: media(fecha, hora).inicio.toISOString(), fin: media(fecha, hora).fin.toISOString(), desborde: false });
    const rechazada = media('2026-11-04', '09:00');
    const huecos = [hueco('2026-11-04', '09:00'), hueco('2026-11-04', '09:30'), hueco('2026-11-03', '09:30'), hueco('2026-11-03', '10:30')];
    assert.deepEqual(siguienteHueco(huecos, MARTES_10, rechazada), { inicio: b('2026-11-03', '10:30').toISOString(), fin: b('2026-11-03', '11:00').toISOString() });
    assert.equal(siguienteHueco([hueco('2026-11-04', '09:00')], MARTES_10, rechazada), null);
    assert.equal(siguienteHueco([], MARTES_10, rechazada), null);
  });
});

//*************************************************//
//****  Servicio sobre PostgreSQL (PGlite)     ****//
//*************************************************//

/** Mensajería falsa: guarda lo pedido y puede fallar a voluntad. Nada sale de la máquina. */
class MensajeriaFalsa implements ProveedorMensajeria {
  readonly nombre = 'mensajeria-falsa';
  readonly enviados: (MensajeSaliente & { idExterno: string })[] = [];
  fallo: Error | null = null;
  async disponible(): Promise<boolean> {
    return true;
  }
  async enviar(mensaje: MensajeSaliente): Promise<MensajeEnviado> {
    if (this.fallo) {
      const error = this.fallo;
      this.fallo = null;
      throw error;
    }
    const idExterno = `wamid.FALSO-${randomUUID()}`;
    this.enviados.push({ ...mensaje, idExterno });
    return { idExterno, estado: 'enviado' };
  }
}

let pg: PGlite;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg?.close();
});

interface Montaje {
  cuentaId: string;
  recepcion: string;
  profesionalId: string;
  profesionalUsuario: string;
  clienteId: string;
  agenda: CasosAgenda;
  casos: CasosConfirmacionProfesional;
  mensajeria: MensajeriaFalsa;
  opciones: OpcionesConfirmacionProfesional;
  reloj: { ahora: Date };
  ctx: ReturnType<typeof contextoDe>;
}

let telefonos = 0;

/** Una cuenta nueva por prueba. Canal listo por defecto (encendido, teléfono y plantilla). */
async function montar(opciones: Partial<OpcionesConfirmacionProfesional> = {}, conTelefono = true): Promise<Montaje> {
  const cuentaId = await crearCuenta(pg);
  const recepcion = await crearUsuario(pg, cuentaId, '[EJEMPLO] Recepción', ['RECEPCION']);
  const profesionalUsuario = await crearUsuario(pg, cuentaId, '[EJEMPLO] Profesional Prueba', ['PROFESIONAL']);
  if (conTelefono) await pg.query(`UPDATE usuarios SET telefono_cifrado = $2 WHERE id = $1`, [profesionalUsuario, TEL_PROFESIONAL]);
  const profesionalId = randomUUID();
  await pg.query(`INSERT INTO profesionales (id, cuenta_id, usuario_id, nombre_visible) VALUES ($1, $2, $3, '[EJEMPLO] Profesional Prueba')`, [
    profesionalId,
    cuentaId,
    profesionalUsuario,
  ]);
  // Jornada de lunes a viernes, 08:00–12:00 (con la preferencia 9/8 por defecto).
  for (const dia of [1, 2, 3, 4, 5]) {
    await pg.query(
      `INSERT INTO disponibilidad (id, cuenta_id, profesional_id, dia_semana, hora_inicio, hora_fin, tipo) VALUES ($1,$2,$3,$4,'08:00','12:00','habitual')`,
      [randomUUID(), cuentaId, profesionalId, dia],
    );
  }
  telefonos += 1;
  const clienteId = await crearCliente(pg, cuentaId, { nombres: '[EJEMPLO] Cliente', telefono: `+5731500${String(telefonos).padStart(5, '0')}` });
  const db = baseConTransaccion(pg);
  const auditor = new Auditor(db as never);
  const agenda = new CasosAgenda(db as never, auditor, cifradorTransparente as never);
  const mensajeria = new MensajeriaFalsa();
  const reloj = { ahora: MARTES_10 };
  const todas: OpcionesConfirmacionProfesional = { encendido: true, plantilla: PLANTILLA, espacioMinutos: 120, ...opciones };
  const casos = new CasosConfirmacionProfesional(db as never, auditor, cifradorTransparente as never, agenda, mensajeria, todas, () => reloj.ahora);
  return { cuentaId, recepcion, profesionalId, profesionalUsuario, clienteId, agenda, casos, mensajeria, opciones: todas, reloj, ctx: contextoDe(cuentaId, recepcion) };
}

/** Cita propuesta desde el panel (el camino real: crea la solicitud en la misma transacción). */
async function proponerCita(m: Montaje, inicio = b('2026-11-04', '09:00')): Promise<string> {
  const fin = new Date(inicio.getTime() + minutos(30));
  const cita = await m.agenda.crearCita(m.ctx, {
    clienteId: m.clienteId,
    profesionalId: m.profesionalId,
    tipo: 'asesoria',
    motivo: '[EJEMPLO] Asesoría general',
    inicio: inicio.toISOString(),
    fin: fin.toISOString(),
  });
  return cita.id;
}

/**
 * Un miércoles a las 09:00 del negocio (dentro de la jornada de `montar`) a más de una semana de hoy, sea cual sea el día
 * en que corre la prueba.
 */
function miercolesPorVenir(): Date {
  const enBogota = new Date(Date.now() + 7 * 86_400_000 - 5 * 3_600_000);
  const faltan = (3 - enBogota.getUTCDay() + 7) % 7;
  return b(new Date(enBogota.getTime() + faltan * 86_400_000).toISOString().slice(0, 10), '09:00');
}

async function solicitudDe(citaId: string) {
  const r = await pg.query<any>(`SELECT * FROM confirmaciones_profesional WHERE cita_id = $1`, [citaId]);
  return r.rows[0];
}

async function estadoCita(citaId: string): Promise<string> {
  return (await pg.query<{ estado: string }>(`SELECT estado FROM citas WHERE id = $1`, [citaId])).rows[0]!.estado;
}

async function auditoriaDe(cuentaId: string, accion: string) {
  return (await pg.query<any>(`SELECT actor_id, recurso_id, antes, despues FROM auditoria WHERE cuenta_id = $1 AND accion = $2 ORDER BY ocurrido_en`, [cuentaId, accion])).rows;
}

async function avisosDe(cuentaId: string) {
  return (await pg.query<any>(`SELECT evento, para, cita_id, detalle FROM avisos_agenda WHERE cuenta_id = $1 ORDER BY creado_en, evento`, [cuentaId])).rows;
}

describe('notificación al profesional con botones', () => {
  it('la cita propuesta crea la solicitud y el trabajo manda la plantilla de tres botones, sin datos del cliente', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    const solicitud = await solicitudDe(citaId);
    assert.equal(solicitud.estado, 'pendiente');
    assert.equal(solicitud.profesional_id, m.profesionalId);

    const vuelta = await m.casos.procesar(m.cuentaId);
    assert.equal(vuelta.avisados, 1);
    assert.equal(m.mensajeria.enviados.length, 1);
    const [enviado] = m.mensajeria.enviados;
    assert.equal(enviado!.destinatario, TEL_PROFESIONAL);
    assert.equal(enviado!.plantilla, PLANTILLA);
    assert.equal(enviado!.referencia, `profesional:${citaId}:1`);
    assert.equal(enviado!.equipo, 'recepcion');
    const cuerpo = (enviado!.variables?.body ?? []) as string[];
    assert.equal(cuerpo.length, 3);
    assert.equal(cuerpo[0], '[EJEMPLO] Profesional Prueba');
    assert.match(cuerpo[1]!, /miércoles, 4 de noviembre/);
    assert.equal(cuerpo[2], 'asesoría');
    assert.ok(!JSON.stringify(enviado).includes('Cliente'), 'ni el nombre del cliente');
    assert.ok(!JSON.stringify(enviado).includes('Asesoría general'), 'ni el motivo, que puede ser de salud');

    const intento = (await pg.query<any>(`SELECT * FROM intentos_confirmacion_profesional WHERE cita_id = $1`, [citaId])).rows;
    assert.equal(intento.length, 1);
    assert.equal(intento[0].estado, 'enviado');
    assert.equal(intento[0].id_externo, enviado!.idExterno);
    assert.equal(intento[0].referencia, `profesional:${citaId}:1`);
    const despues = await solicitudDe(citaId);
    assert.equal(despues.intentos, 1);
    assert.equal(despues.sin_canal_motivo, null);
    assert.equal((await auditoriaDe(m.cuentaId, 'profesional_aviso_enviado')).length, 1);
  });

  it('idempotencia del envío: repetir la vuelta no reenvía; dos vueltas a la vez mandan un solo aviso', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    await Promise.all([m.casos.procesar(m.cuentaId), m.casos.procesar(m.cuentaId)]);
    await m.casos.procesar(m.cuentaId);
    assert.equal(m.mensajeria.enviados.length, 1);
    assert.equal((await solicitudDe(citaId)).intentos, 1);
    m.reloj.ahora = new Date(MARTES_10.getTime() + minutos(120));
    await m.casos.procesar(m.cuentaId);
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), [`profesional:${citaId}:1`, `profesional:${citaId}:2`]);
  });

  it('falta de teléfono: no envía, queda el motivo y el panel dice «Sin aviso automático: falta el teléfono»', async () => {
    const m = await montar({}, false);
    const citaId = await proponerCita(m);
    const vuelta = await m.casos.procesar(m.cuentaId);
    assert.deepEqual([vuelta.avisados, vuelta.sinCanal], [0, 1]);
    assert.equal(m.mensajeria.enviados.length, 0);
    const solicitud = await solicitudDe(citaId);
    assert.equal(solicitud.sin_canal_motivo, 'sin_telefono');
    assert.equal(solicitud.intentos, 0);
    const lista = await m.casos.listar(m.ctx);
    assert.deepEqual(lista.items.map(i => [i.citaId, i.estado, i.faltasCanal]), [[citaId, 'pendiente', ['telefono']]]);
    assert.equal(textoSinCanal(lista.items[0]!.faltasCanal), 'Sin aviso automático: falta el teléfono del profesional');
  });

  it('falta de plantilla: no envía y el panel lo dice', async () => {
    const m = await montar({ plantilla: null });
    const citaId = await proponerCita(m);
    await m.casos.procesar(m.cuentaId);
    assert.equal(m.mensajeria.enviados.length, 0);
    assert.equal((await solicitudDe(citaId)).sin_canal_motivo, 'sin_plantilla');
    assert.deepEqual((await m.casos.listar(m.ctx)).items[0]!.faltasCanal, ['plantilla']);
  });

  it('interruptor apagado: nada externo; la solicitud, la lista y el registro en el panel funcionan', async () => {
    const m = await montar({ encendido: false });
    const citaId = await proponerCita(m);
    for (let i = 0; i < 5; i += 1) {
      await m.casos.procesar(m.cuentaId);
      m.reloj.ahora = new Date(m.reloj.ahora.getTime() + minutos(120));
    }
    assert.equal(m.mensajeria.enviados.length, 0);
    const solicitud = await solicitudDe(citaId);
    assert.deepEqual([solicitud.estado, solicitud.intentos, solicitud.sin_canal_motivo], ['pendiente', 0, 'interruptor_apagado']);
    assert.equal(await estadoCita(citaId), 'propuesta', 'apagado nunca escala ni libera');
    m.reloj.ahora = MARTES_10;
    const lista = await m.casos.listar(m.ctx);
    assert.deepEqual(lista.canal, { interruptor: false, plantilla: true, espacioMinutos: 120, maxIntentos: 3 });
    assert.deepEqual(lista.items[0]!.faltasCanal, ['interruptor']);
    const r = await m.casos.registrarEnPanel(m.ctx, solicitud.id, 'confirmar', { nota: 'Lo confirmó por teléfono [EJEMPLO]' });
    assert.deepEqual([r.estado, r.citaEstado, r.aplicada], ['confirmada', 'confirmada_local', true]);
    assert.equal(m.mensajeria.enviados.length, 0);
  });

  it('el proveedor no lo intentó: no cuenta y la vuelta siguiente lo reintenta con el mismo número', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    m.mensajeria.fallo = new ErrorEnvioNoIntentado('plantilla_no_aprobada', 'La plantilla no está APROBADA por Meta.');
    const vuelta = await m.casos.procesar(m.cuentaId);
    assert.deepEqual([vuelta.avisados, vuelta.sinCanal], [0, 1]);
    const solicitud = await solicitudDe(citaId);
    assert.deepEqual([solicitud.intentos, solicitud.sin_canal_motivo], [0, 'proveedor_plantilla_no_aprobada']);
    assert.equal((await pg.query(`SELECT 1 FROM intentos_confirmacion_profesional WHERE cita_id = $1`, [citaId])).rows.length, 0);
    await m.casos.procesar(m.cuentaId);
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), [`profesional:${citaId}:1`]);
    assert.equal((await solicitudDe(citaId)).sin_canal_motivo, null);
  });

  it('el proveedor falló sin saber si salió: cuenta como intento, queda «fallido» y no se repite ese número', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    m.mensajeria.fallo = new Error('tiempo de espera agotado');
    assert.equal((await m.casos.procesar(m.cuentaId)).fallidos, 1);
    await m.casos.procesar(m.cuentaId);
    assert.equal(m.mensajeria.enviados.length, 0, 'no se reintenta enseguida');
    const intentos = (await pg.query<any>(`SELECT numero, estado FROM intentos_confirmacion_profesional WHERE cita_id = $1`, [citaId])).rows;
    assert.deepEqual(intentos.map(i => [i.numero, i.estado]), [[1, 'fallido']]);
    assert.equal((await solicitudDe(citaId)).intentos, 1);
    assert.equal((await auditoriaDe(m.cuentaId, 'profesional_aviso_fallido')).length, 1);
    m.reloj.ahora = new Date(MARTES_10.getTime() + minutos(120));
    await m.casos.procesar(m.cuentaId);
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), [`profesional:${citaId}:2`]);
  });
});

describe('respuesta del profesional por WhatsApp', () => {
  async function conAviso(m: Montaje) {
    const citaId = await proponerCita(m);
    await m.casos.procesar(m.cuentaId);
    const aviso = m.mensajeria.enviados.at(-1)!;
    return { citaId, idExternoMensaje: aviso.idExterno, solicitudId: (await solicitudDe(citaId)).id as string };
  }

  it('confirmar: la cita pasa a confirmada_local (el siguiente estado del flujo) y se audita', async () => {
    const m = await montar();
    const { citaId, idExternoMensaje, solicitudId } = await conAviso(m);
    const r = await m.casos.responderPorWhatsapp({ telefono: '+57 310 111 2233', respuesta: 'confirmar', idExternoMensaje, idRespuesta: 'wamid.RESP-1' });
    assert.deepEqual([r.solicitudId, r.estado, r.citaEstado, r.aplicada], [solicitudId, 'confirmada', 'confirmada_local', true]);
    assert.equal(await estadoCita(citaId), 'confirmada_local');
    const solicitud = await solicitudDe(citaId);
    assert.deepEqual([solicitud.canal_respuesta, solicitud.respondida_por], ['whatsapp', m.profesionalUsuario]);
    const auditoria = await auditoriaDe(m.cuentaId, 'profesional_confirmada');
    assert.equal(auditoria.length, 1);
    assert.equal(auditoria[0].actor_id, m.profesionalUsuario);
    assert.deepEqual(auditoria[0].despues, { estado: 'confirmada', citaEstado: 'confirmada_local', canal: 'whatsapp' });
    const transicion = await auditoriaDe(m.cuentaId, 'cita_transicion');
    assert.deepEqual(transicion.map(t => [t.recurso_id, t.antes.estado, t.despues.estado, t.despues.origen]), [[citaId, 'propuesta', 'confirmada_local', 'profesional']]);
  });

  it('idempotencia de la respuesta: el mismo mensaje dos veces se aplica una vez; otra respuesta después de confirmar es 409', async () => {
    const m = await montar();
    const { idExternoMensaje } = await conAviso(m);
    const cuerpo = { telefono: TEL_PROFESIONAL, respuesta: 'confirmar', idExternoMensaje, idRespuesta: 'wamid.RESP-2' };
    assert.equal((await m.casos.responderPorWhatsapp(cuerpo)).aplicada, true);
    const repetida = await m.casos.responderPorWhatsapp(cuerpo);
    assert.deepEqual([repetida.aplicada, repetida.estado], [false, 'confirmada']);
    const otroClic = await m.casos.responderPorWhatsapp({ ...cuerpo, idRespuesta: 'wamid.RESP-3' });
    assert.equal(otroClic.aplicada, false, 'pulsar «Confirmar» otra vez no cambia nada');
    assert.equal((await auditoriaDe(m.cuentaId, 'profesional_confirmada')).length, 1);
    await assert.rejects(
      m.casos.responderPorWhatsapp({ ...cuerpo, respuesta: 'rechazar', idRespuesta: 'wamid.RESP-4' }),
      (e: Error & { estadoHttp?: number }) => e.estadoHttp === 409 && /ya respondió/.test(e.message),
    );
  });

  it('remitente inválido: 403, queda en la auditoría sin el número y no cambia nada', async () => {
    const m = await montar();
    const { citaId, idExternoMensaje } = await conAviso(m);
    await assert.rejects(
      m.casos.responderPorWhatsapp({ telefono: '+573209998877', respuesta: 'rechazar', idExternoMensaje }),
      (e: Error & { estadoHttp?: number }) => e.estadoHttp === 403,
    );
    assert.equal(await estadoCita(citaId), 'propuesta');
    assert.equal((await solicitudDe(citaId)).estado, 'pendiente');
    const auditoria = await auditoriaDe(m.cuentaId, 'profesional_respuesta_remitente_invalido');
    assert.equal(auditoria.length, 1);
    assert.ok(!JSON.stringify(auditoria).includes('3209998877'));
    await assert.rejects(m.casos.responderPorWhatsapp({ telefono: 'no es un teléfono', respuesta: 'confirmar', idExternoMensaje }), /teléfono/);
    await assert.rejects(m.casos.responderPorWhatsapp({ telefono: TEL_PROFESIONAL, respuesta: 'quizas', idExternoMensaje }), /Respuesta/);
    await assert.rejects(m.casos.responderPorWhatsapp({ telefono: TEL_PROFESIONAL, respuesta: 'confirmar' }), /aviso/);
    await assert.rejects(m.casos.responderPorWhatsapp({ telefono: TEL_PROFESIONAL, respuesta: 'confirmar', idExternoMensaje: 'wamid.no-existe' }), /No encontramos/);
  });

  it('un profesional sin teléfono no puede responder por WhatsApp (nadie coincide)', async () => {
    const m = await montar();
    const { idExternoMensaje } = await conAviso(m);
    await pg.query(`UPDATE usuarios SET telefono_cifrado = NULL WHERE id = $1`, [m.profesionalUsuario]);
    await assert.rejects(m.casos.responderPorWhatsapp({ telefono: TEL_PROFESIONAL, respuesta: 'confirmar', idExternoMensaje }), (e: Error & { estadoHttp?: number }) => e.estadoHttp === 403);
  });
});

describe('rechazo del profesional', () => {
  it('libera la cita y deja la siguiente disponibilidad como sugerencia para recepción, sin escribir al cliente', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    await m.casos.procesar(m.cuentaId);
    const solicitudId = (await solicitudDe(citaId)).id;
    const r = await m.casos.responderPorWhatsapp({ telefono: TEL_PROFESIONAL, respuesta: 'rechazar', solicitudId, idRespuesta: 'wamid.R-1' });
    assert.deepEqual([r.estado, r.citaEstado], ['rechazada', 'liberada']);
    assert.equal(await estadoCita(citaId), 'liberada');
    // Hoy martes a las 10:00: el primer hueco futuro de su jornada (09:00–12:00 propios) es 10:30.
    assert.deepEqual(r.sugerencia, { inicio: b('2026-11-03', '10:30').toISOString(), fin: b('2026-11-03', '11:00').toISOString() });
    const solicitud = await solicitudDe(citaId);
    assert.equal(new Date(solicitud.sugerencia_inicio).toISOString(), b('2026-11-03', '10:30').toISOString());
    assert.deepEqual(m.mensajeria.enviados.map(e => e.destinatario), [TEL_PROFESIONAL], 'solo el aviso al profesional');
    const avisos = await avisosDe(m.cuentaId);
    assert.deepEqual(avisos.map(a => a.evento).sort(), ['cita_creada', 'cita_liberada', 'profesional_rechazo']);
    assert.match(avisos.find(a => a.evento === 'profesional_rechazo').detalle, /Siguiente disponibilidad/);
    const auditoria = await auditoriaDe(m.cuentaId, 'profesional_rechazada');
    assert.deepEqual(auditoria[0].despues, { estado: 'rechazada', citaEstado: 'liberada', canal: 'whatsapp', haySugerencia: true });
  });

  it('sobre una cita que el cliente ya confirmó, el rechazo la cancela (la máquina no deja liberarla)', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    await pg.query(`UPDATE citas SET estado = 'confirmada_local' WHERE id = $1`, [citaId]);
    const solicitudId = (await solicitudDe(citaId)).id;
    const r = await m.casos.registrarEnPanel(m.ctx, solicitudId, 'rechazar', {});
    assert.deepEqual([r.citaEstado, await estadoCita(citaId)], ['cancelada', 'cancelada']);
    const solicitud = await solicitudDe(citaId);
    assert.deepEqual([solicitud.canal_respuesta, solicitud.respondida_por], ['panel', m.recepcion]);
  });

  it('sin huecos en 14 días la sugerencia queda vacía y el aviso lo dice', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    await pg.query(`DELETE FROM disponibilidad WHERE profesional_id = $1`, [m.profesionalId]);
    const r = await m.casos.registrarEnPanel(m.ctx, (await solicitudDe(citaId)).id, 'rechazar', {});
    assert.equal(r.sugerencia, null);
    assert.match((await avisosDe(m.cuentaId)).find(a => a.evento === 'profesional_rechazo').detalle, /Sin disponibilidad/);
  });
});

describe('proponer otra hora', () => {
  it('queda la hora, se valida contra la disponibilidad y se muestra a recepción', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    const otra = await proponerCita(m, b('2026-11-04', '11:00'));
    assert.ok(otra);
    const solicitudId = (await solicitudDe(citaId)).id;

    const valida = await m.casos.registrarEnPanel(m.ctx, solicitudId, 'proponer_otra', { inicio: b('2026-11-04', '10:00').toISOString() });
    assert.deepEqual([valida.estado, valida.citaEstado], ['propone_otra', 'propuesta']);
    assert.deepEqual(valida.propuesta, { inicio: b('2026-11-04', '10:00').toISOString(), fin: b('2026-11-04', '10:30').toISOString(), valida: true, motivo: null });
    assert.equal(await estadoCita(citaId), 'propuesta', 'la cita no cambia hasta que recepción decida');

    const casos: [string, string][] = [
      [b('2026-11-04', '11:15').toISOString(), 'cruce'],
      [b('2026-11-04', '13:00').toISOString(), 'fuera_de_franja'],
      [b('2026-11-02', '10:00').toISOString(), 'pasada'],
    ];
    for (const [inicio, motivo] of casos) {
      const r = await m.casos.registrarEnPanel(m.ctx, solicitudId, 'proponer_otra', { inicio });
      assert.deepEqual([r.propuesta?.valida, r.propuesta?.motivo], [false, motivo], inicio);
    }
    const lista = await m.casos.listar(m.ctx, { filtro: 'respondidas' });
    const fila = lista.items.find(i => i.id === solicitudId)!;
    assert.deepEqual([fila.estado, fila.propuesta?.motivo, fila.canalRespuesta], ['propone_otra', 'pasada', 'panel']);
    const avisos = (await avisosDe(m.cuentaId)).filter(a => a.evento === 'profesional_propone_otra');
    assert.equal(avisos.length, 4);
    assert.match(avisos[0].detalle, /cabe en su agenda/);

    // La misma hora otra vez no cambia nada; después, recepción llama y confirma la original.
    const repetida = await m.casos.registrarEnPanel(m.ctx, solicitudId, 'proponer_otra', { inicio: b('2026-11-02', '10:00').toISOString() });
    assert.equal(repetida.aplicada, false);
    const confirmada = await m.casos.registrarEnPanel(m.ctx, solicitudId, 'confirmar', {});
    assert.deepEqual([confirmada.estado, confirmada.citaEstado], ['confirmada', 'confirmada_local']);
  });

  it('por WhatsApp sin decir la hora: queda «propone otra» sin hora y el aviso pide llamar', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    await m.casos.procesar(m.cuentaId);
    const r = await m.casos.responderPorWhatsapp({ telefono: TEL_PROFESIONAL, respuesta: 'proponer_otra', idExternoMensaje: m.mensajeria.enviados[0]!.idExterno });
    assert.deepEqual([r.estado, r.propuesta], ['propone_otra', null]);
    assert.match((await avisosDe(m.cuentaId)).find(a => a.evento === 'profesional_propone_otra').detalle, /llamar al profesional/);
    assert.equal((await solicitudDe(citaId)).propuesta_inicio, null);
  });

  it('en el panel la hora es obligatoria y la nota tiene tope', async () => {
    const m = await montar();
    const solicitudId = (await solicitudDe(await proponerCita(m))).id;
    await assert.rejects(m.casos.registrarEnPanel(m.ctx, solicitudId, 'proponer_otra', {}), /hora/);
    await assert.rejects(m.casos.registrarEnPanel(m.ctx, solicitudId, 'proponer_otra', { inicio: 'mañana' }), /hora/);
    await assert.rejects(m.casos.registrarEnPanel(m.ctx, solicitudId, 'confirmar', { nota: 'x'.repeat(301) }), /nota/);
    await assert.rejects(m.casos.registrarEnPanel(m.ctx, randomUUID(), 'confirmar', {}), /No encontramos/);
    await assert.rejects(m.casos.registrarEnPanel(m.ctx, 'no-es-uuid', 'confirmar', {}), /No encontramos/);
  });
});

describe('profesional sin respuesta', () => {
  it('tres avisos espaciados y, cumplido el espaciamiento, escala a supervisión; la cita propuesta se libera como en casos-confirmaciones', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    for (const despues of [0, 60, 120, 240]) {
      m.reloj.ahora = new Date(MARTES_10.getTime() + minutos(despues));
      await m.casos.procesar(m.cuentaId);
    }
    assert.equal(m.mensajeria.enviados.length, 3);
    assert.equal((await solicitudDe(citaId)).estado, 'pendiente', 'aún no se cumple el espaciamiento tras el tercero');

    m.reloj.ahora = new Date(MARTES_10.getTime() + minutos(360));
    const vuelta = await m.casos.procesar(m.cuentaId);
    assert.deepEqual([vuelta.escaladas, vuelta.liberadas, vuelta.avisados], [1, 1, 0]);
    const solicitud = await solicitudDe(citaId);
    assert.equal(solicitud.estado, 'escalada');
    assert.equal(new Date(solicitud.escalada_en).toISOString(), m.reloj.ahora.toISOString());
    assert.equal(await estadoCita(citaId), 'liberada', 'el hueco no queda bloqueado');
    const escalada = (await avisosDe(m.cuentaId)).filter(a => a.evento === 'profesional_escalada');
    assert.deepEqual(escalada.map(a => a.para), ['supervision']);
    assert.equal((await auditoriaDe(m.cuentaId, 'profesional_escalada')).length, 1);
    const liberada = await auditoriaDe(m.cuentaId, 'cita_liberada_sin_respuesta_profesional');
    assert.deepEqual([liberada.length, liberada[0].actor_id, liberada[0].despues.estado], [1, null, 'liberada']);

    // Idempotente: más vueltas no mandan un cuarto aviso ni duplican el aviso ni la auditoría.
    m.reloj.ahora = new Date(MARTES_10.getTime() + minutos(600));
    await m.casos.procesar(m.cuentaId);
    await m.casos.procesar(m.cuentaId);
    assert.equal(m.mensajeria.enviados.length, 3);
    assert.equal((await avisosDe(m.cuentaId)).filter(a => a.evento === 'profesional_escalada').length, 1);
    assert.equal((await solicitudDe(citaId)).estado, 'escalada', 'el sistema no vuelve a tocar una escalada');
    // La respuesta tardía ya no puede confirmar una cita liberada.
    await assert.rejects(m.casos.registrarEnPanel(m.ctx, solicitud.id, 'confirmar', {}), /liberada/);
  });

  it('si el cliente pulsó «Confirmo» en un recordatorio, se escala igual pero la cita propuesta no se libera («Con «Confirmo» no se libera», V-1)', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    await pg.query(`UPDATE citas SET confirmo_cliente_en = now() WHERE id = $1`, [citaId]);
    for (const despues of [0, 60, 120, 240]) {
      m.reloj.ahora = new Date(MARTES_10.getTime() + minutos(despues));
      await m.casos.procesar(m.cuentaId);
    }
    m.reloj.ahora = new Date(MARTES_10.getTime() + minutos(360));
    const vuelta = await m.casos.procesar(m.cuentaId);
    assert.deepEqual([vuelta.escaladas, vuelta.liberadas], [1, 0]);
    assert.equal((await solicitudDe(citaId)).estado, 'escalada');
    assert.equal(await estadoCita(citaId), 'propuesta', 'la sigue confirmando recepción');
    assert.deepEqual((await avisosDe(m.cuentaId)).filter(a => a.evento === 'profesional_escalada').map(a => a.para), ['supervision']);
    assert.equal((await auditoriaDe(m.cuentaId, 'cita_liberada_sin_respuesta_profesional')).length, 0);
  });

  it('si el cliente ya confirmó, se escala pero la cita no se toca: lo decide supervisión, y el profesional aún puede responder', async () => {
    const m = await montar({ espacioMinutos: 15 });
    const citaId = await proponerCita(m);
    await pg.query(`UPDATE citas SET estado = 'confirmada_local' WHERE id = $1`, [citaId]);
    for (let i = 0; i <= 3; i += 1) {
      m.reloj.ahora = new Date(MARTES_10.getTime() + minutos(15 * i));
      await m.casos.procesar(m.cuentaId);
    }
    assert.equal((await solicitudDe(citaId)).estado, 'escalada');
    assert.equal(await estadoCita(citaId), 'confirmada_local');
    const lista = await m.casos.listar(m.ctx);
    assert.deepEqual(lista.items.map(i => i.estado), ['escalada'], 'sigue en «esperando profesional»');
    const r = await m.casos.registrarEnPanel(m.ctx, lista.items[0]!.id, 'confirmar', {});
    assert.deepEqual([r.estado, r.citaEstado, r.aplicada], ['confirmada', 'confirmada_local', true]);
  });

  it('si la cita sale de la agenda antes, la solicitud se cierra sin respuesta y ya no admite respuestas', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    const solicitudId = (await solicitudDe(citaId)).id;
    await m.agenda.transicionar(m.ctx, citaId, { estado: 'cancelada' });
    const vuelta = await m.casos.procesar(m.cuentaId);
    assert.equal(vuelta.cerradas, 1);
    const solicitud = await solicitudDe(citaId);
    assert.deepEqual([solicitud.estado, solicitud.cerrada_motivo], ['sin_respuesta', 'cita_cancelada']);
    assert.equal(m.mensajeria.enviados.length, 0);
    await assert.rejects(m.casos.registrarEnPanel(m.ctx, solicitudId, 'confirmar', {}), /salió de la agenda/);
    assert.equal((await auditoriaDe(m.cuentaId, 'profesional_sin_respuesta')).length, 1);
  });

  it('sin cuenta (como lo llama el trabajo programado) la vuelta barre todas las cuentas', async () => {
    const una = await montar({ plantilla: null });
    const otra = await montar({ plantilla: null });
    const citaUna = await proponerCita(una);
    const citaOtra = await proponerCita(otra);
    const vuelta = await una.casos.procesar();
    assert.ok(vuelta.sinCanal >= 2);
    assert.equal((await solicitudDe(citaUna)).sin_canal_motivo, 'sin_plantilla');
    assert.equal((await solicitudDe(citaOtra)).sin_canal_motivo, 'sin_plantilla');
    assert.equal(una.mensajeria.enviados.length, 0);
  });

  it('el trabajo programado se registra en la cola scheduled cada 5 minutos', () => {
    const registrados: string[] = [];
    const programados: [string, string, string][] = [];
    const colas = { registrar: (tipo: string) => registrados.push(tipo), programar: async (c: string, t: string, cron: string) => void programados.push([c, t, cron]) };
    new TrabajoConfirmacionProfesional(colas as never, {} as never).onModuleInit();
    assert.deepEqual(registrados, [TRABAJO_CONFIRMACION_PROFESIONAL]);
    assert.deepEqual(programados, [['scheduled', TRABAJO_CONFIRMACION_PROFESIONAL, CRON_CONFIRMACION_PROFESIONAL]]);
    assert.equal(CRON_CONFIRMACION_PROFESIONAL, '*/5 * * * *');
  });
});

describe('confirmación al cliente con identificación de IA (fuera de esta ronda)', () => {
  it('confirmar no le escribe al cliente: el único mensaje es el aviso al profesional', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    await m.casos.procesar(m.cuentaId);
    await m.casos.responderPorWhatsapp({ telefono: TEL_PROFESIONAL, respuesta: 'confirmar', idExternoMensaje: m.mensajeria.enviados[0]!.idExterno });
    await m.casos.procesar(m.cuentaId);
    assert.equal(await estadoCita(citaId), 'confirmada_local');
    assert.deepEqual(m.mensajeria.enviados.map(e => e.destinatario), [TEL_PROFESIONAL]);
  });
});

describe('avisos de agenda a recepción', () => {
  it('cita creada, cancelada, repuesta (reagendada) y liberada: cada una deja su aviso, venga de donde venga', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    await m.agenda.transicionar(m.ctx, citaId, { estado: 'cancelada' });
    await m.agenda.transicionar(m.ctx, citaId, { estado: 'propuesta' });
    await pg.query(`UPDATE citas SET inicio = inicio + interval '1 hour', fin = fin + interval '1 hour' WHERE id = $1`, [citaId]);
    // Liberación por tiempo (trabajos-agenda), sin pasar por el panel.
    await pg.query(`UPDATE citas SET creado_en = now() - interval '3 days' WHERE id = $1`, [citaId]);
    const trabajos = new TrabajosAgenda({} as never, baseConTransaccion(pg) as never, new Auditor(baseConTransaccion(pg) as never), {} as never);
    await trabajos.liberarVencidas(m.cuentaId);
    assert.deepEqual(
      (await avisosDe(m.cuentaId)).map(a => [a.evento, a.para, a.cita_id]),
      [
        ['cita_creada', 'recepcion', citaId],
        ['cita_cancelada', 'recepcion', citaId],
        ['cita_reagendada', 'recepcion', citaId],
        ['cita_reagendada', 'recepcion', citaId],
        ['cita_liberada', 'recepcion', citaId],
      ],
    );
  });

  it('confirmar o marcar asistencia no avisa; las citas de demostración tampoco', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    await m.agenda.transicionar(m.ctx, citaId, { estado: 'confirmada_local' });
    await crearCitaDirecta(pg, { cuentaId: m.cuentaId, clienteId: m.clienteId, profesionalId: m.profesionalId, inicio: '2026-11-05T14:00:00Z' });
    const demo = randomUUID();
    await pg.query(
      `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado, es_demo)
       VALUES ($1,$2,$3,$4,'asesoria','Demo',$5,$6,'propuesta',true)`,
      [demo, m.cuentaId, m.clienteId, m.profesionalId, '2026-11-06T14:00:00Z', '2026-11-06T14:30:00Z'],
    );
    await pg.query(`UPDATE citas SET estado = 'cancelada' WHERE id = $1`, [demo]);
    assert.deepEqual((await avisosDe(m.cuentaId)).map(a => a.evento), ['cita_creada', 'cita_creada']);
  });

  it('el panel lista los avisos sin ver; marcarlo visto es idempotente y no cambia quién lo vio primero', async () => {
    const m = await montar();
    await proponerCita(m);
    const sinVer = await m.casos.avisos(m.ctx);
    assert.deepEqual(sinVer.items.map(a => a.evento), ['cita_creada']);
    const id = sinVer.items[0]!.id;
    await m.casos.marcarVisto(m.ctx, id);
    const otraPersona = contextoDe(m.cuentaId, await crearUsuario(pg, m.cuentaId, '[EJEMPLO] Otra', ['RECEPCION']));
    await m.casos.marcarVisto(otraPersona, id);
    assert.equal((await m.casos.avisos(m.ctx)).items.length, 0);
    const todos = await m.casos.avisos(m.ctx, { todos: '1' });
    assert.equal(todos.items.length, 1);
    assert.ok(todos.items[0]!.vistoEn);
    assert.equal((await pg.query<any>(`SELECT visto_por FROM avisos_agenda WHERE id = $1`, [id])).rows[0].visto_por, m.recepcion);
    await assert.rejects(m.casos.marcarVisto(m.ctx, randomUUID()), /No encontramos/);
  });

  it('los avisos que pide el cliente van primero y traen al cliente de la cita, para su acción', async () => {
    const m = await montar();
    const citaId = await proponerCita(m);
    await pg.query(
      `INSERT INTO avisos_agenda (id, cuenta_id, cita_id, profesional_id, evento, para, inicio, detalle, referencia)
       VALUES ($1, $2, $3, $4, 'cliente_pide_cambio', 'recepcion', now(), 'Reagendar con ella.', $5)`,
      [randomUUID(), m.cuentaId, citaId, m.profesionalId, `cliente_pide_cambio:${randomUUID()}`],
    );
    // Uno más nuevo que no es del cliente: igual va detrás.
    await proponerCita(m, b('2026-11-04', '10:00'));
    const lista = (await m.casos.avisos(m.ctx)).items;
    assert.equal(lista[0]!.evento, 'cliente_pide_cambio');
    assert.equal(lista[0]!.clienteId, m.clienteId);
    assert.ok(lista.slice(1).every(a => a.evento === 'cita_creada'));
  });
});

describe('lista del panel', () => {
  it('«esperando profesional» solo trae pendientes o escaladas de citas vivas; respondidas y todas, el resto', async () => {
    const m = await montar({ encendido: false });
    const espera = await proponerCita(m);
    const confirmada = await proponerCita(m, b('2026-11-04', '10:00'));
    const cancelada = await proponerCita(m, b('2026-11-04', '11:00'));
    await m.casos.registrarEnPanel(m.ctx, (await solicitudDe(confirmada)).id, 'confirmar', {});
    await m.agenda.transicionar(m.ctx, cancelada, { estado: 'cancelada' });
    assert.deepEqual((await m.casos.listar(m.ctx)).items.map(i => i.citaId), [espera]);
    assert.deepEqual((await m.casos.listar(m.ctx, { filtro: 'respondidas' })).items.map(i => i.citaId), [confirmada]);
    assert.equal((await m.casos.listar(m.ctx, { filtro: 'todas' })).items.length, 3);
    const fila = (await m.casos.listar(m.ctx)).items[0]!;
    assert.equal(fila.clienteNombre, '[EJEMPLO] Cliente Prueba');
    assert.equal(fila.profesionalNombre, '[EJEMPLO] Profesional Prueba');
    assert.deepEqual((await m.casos.listar(m.ctx, { filtro: 'respondidas' })).items[0]!.faltasCanal, [], 'respondida: ya no hay canal que pedir');
    await assert.rejects(m.casos.listar(m.ctx, { filtro: 'otra' }), /Filtro/);
  });

  it('no ve ni registra solicitudes de otra cuenta', async () => {
    const m = await montar();
    const otra = await montar();
    const citaOtra = await proponerCita(otra);
    assert.equal((await m.casos.listar(m.ctx, { filtro: 'todas' })).items.length, 0);
    await assert.rejects(m.casos.registrarEnPanel(m.ctx, (await solicitudDe(citaOtra)).id, 'confirmar', {}), /No encontramos/);
    assert.equal(await estadoCita(citaOtra), 'propuesta');
  });
});

describe('045 · migración', () => {

});

//*************************************************//
//****  HTTP: cableado y permisos              ****//
//*************************************************//

describe('por HTTP con la guardia de permisos y el token de servicio', () => {
  const TOKEN = 'token-de-servicio-de-prueba-profesional';
  let app: INestApplication;
  let base: string;
  let m: Montaje;
  const personas = { asesora: '', auditora: '', supervisora: '' };
  const silencio: LoggerService = { log: () => undefined, error: () => undefined, warn: () => undefined, debug: () => undefined, verbose: () => undefined };

  before(async () => {
    m = await montar();
    personas.asesora = await crearUsuario(pg, m.cuentaId, '[EJEMPLO] Asesora', ['ASESOR']);
    personas.auditora = await crearUsuario(pg, m.cuentaId, '[EJEMPLO] Auditoría', ['AUDITORIA']);
    personas.supervisora = await crearUsuario(pg, m.cuentaId, '[EJEMPLO] Supervisora', ['SUPERVISOR']);
    const db = baseConTransaccion(pg);
    const guardia = new GuardiaAcceso(new Reflector(), { leerAcceso: (token: string) => ({ sub: token, rol: 'user' }) } as never, comoBaseDatos(pg) as never);
    // Bajo tsx no se emiten los tipos de los constructores (ver agenda-ia-http.test.ts).
    Reflect.defineMetadata('design:paramtypes', [Configuracion], GuardiaServicio);
    @Module({
      controllers: CONTROLADORES_CONFIRMACION_PROFESIONAL,
      providers: [
        ...PROVEEDORES_CONFIRMACION_PROFESIONAL,
        { provide: RELOJ_CONFIRMACION_PROFESIONAL, useValue: () => MARTES_10 },
        { provide: OPCIONES_CONFIRMACION_PROFESIONAL, useValue: m.opciones },
        { provide: PROVEEDOR_MENSAJERIA, useValue: m.mensajeria },
        { provide: CasosAgenda, useValue: m.agenda },
        { provide: Colas, useValue: { registrar: () => undefined, programar: async () => undefined } },
        { provide: BaseDatos, useValue: db },
        { provide: Cifrador, useValue: cifradorTransparente },
        { provide: Auditor, useValue: new Auditor(db as never) },
        { provide: Configuracion, useValue: { agenteTokenServicio: TOKEN } },
        GuardiaServicio,
        { provide: APP_GUARD, useValue: guardia },
      ],
    })
    class ModuloPrueba {}
    app = await NestFactory.create(ModuloPrueba, { logger: silencio });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new FiltroErrores());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });

  after(async () => {
    await app?.close();
  });

  async function pedir(metodo: 'GET' | 'POST', ruta: string, cabecera: string | null, cuerpo?: unknown) {
    const cabeceras: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cabecera) cabeceras['Authorization'] = `Bearer ${cabecera}`;
    const r = await fetch(`${base}/api/${ruta}`, { method: metodo, headers: cabeceras, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    const texto = await r.text();
    return { estado: r.status, json: (texto ? JSON.parse(texto) : {}) as any };
  }

  it('el registro: AppModule monta controladores y proveedores; cada ruta del panel pide un permiso del catálogo; la interna va con token', () => {
    const controladores = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AppModule) ?? []) as unknown[];
    const proveedores = (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppModule) ?? []) as unknown[];
    for (const c of CONTROLADORES_CONFIRMACION_PROFESIONAL) assert.ok(controladores.includes(c));
    for (const p of PROVEEDORES_CONFIRMACION_PROFESIONAL) assert.ok(proveedores.includes(p));
    const permisos: Record<string, string> = {};
    for (const controlador of [ControladorConfirmacionProfesional, ControladorAvisosAgenda]) {
      for (const nombre of Object.getOwnPropertyNames(controlador.prototype).filter(n => n !== 'constructor')) {
        const permiso = Reflect.getMetadata(PERMISO, (controlador.prototype as any)[nombre]);
        assert.ok((PERMISOS as readonly string[]).includes(permiso), `${nombre}: ${permiso}`);
        permisos[`${controlador.name}.${nombre}`] = permiso;
      }
    }
    assert.deepEqual(permisos, {
      'ControladorConfirmacionProfesional.listar': 'cita:leer',
      'ControladorConfirmacionProfesional.confirmar': 'cita:leer',
      'ControladorConfirmacionProfesional.rechazar': 'cita:leer',
      'ControladorConfirmacionProfesional.proponer': 'cita:leer',
      'ControladorAvisosAgenda.listar': 'cita:leer',
      'ControladorAvisosAgenda.visto': 'cita:leer',
    });
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorInternoProfesional), true);
    assert.deepEqual(Reflect.getMetadata('__guards__', ControladorInternoProfesional), [GuardiaServicio]);
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorConfirmacionProfesional), undefined);
  });

  it('panel: sin sesión 401; auditoría ve y no registra; con Agenda se ve y se registra (supervisión, recepción)', async () => {
    const citaId = await proponerCita(m);
    const solicitudId = (await solicitudDe(citaId)).id;
    assert.equal((await pedir('GET', 'confirmaciones/profesional', null)).estado, 401);
    assert.equal((await pedir('POST', `confirmaciones/profesional/${solicitudId}/confirmar`, null, {})).estado, 401);
    // AUDITORÍA ve la agenda y es de solo lectura.
    assert.equal((await pedir('GET', 'confirmaciones/profesional', personas.auditora)).estado, 200);
    assert.equal((await pedir('POST', `confirmaciones/profesional/${solicitudId}/rechazar`, personas.auditora, {})).estado, 403);
    assert.equal(await estadoCita(citaId), 'propuesta', 'un 403 no toca nada');
    assert.equal((await pedir('GET', 'confirmaciones/profesional', personas.asesora)).estado, 200);

    const propuesta = await pedir('POST', `confirmaciones/profesional/${solicitudId}/proponer`, personas.supervisora, { inicio: b('2026-11-04', '10:00').toISOString() });
    assert.equal(propuesta.estado, 200);
    assert.equal(propuesta.json.estado, 'propone_otra');
    const r = await pedir('POST', `confirmaciones/profesional/${solicitudId}/confirmar`, m.recepcion, { nota: 'Por teléfono [EJEMPLO]' });
    assert.equal(r.estado, 200);
    assert.deepEqual([r.json.estado, r.json.citaEstado], ['confirmada', 'confirmada_local']);
    assert.equal((await pedir('POST', `confirmaciones/profesional/${solicitudId}/rechazar`, m.recepcion, {})).estado, 409);
    assert.equal((await pedir('GET', 'confirmaciones/profesional?filtro=nada', m.recepcion)).estado, 422);
  });

  it('avisos: verlos y marcarlos como vistos es de Agenda y confirmaciones (cita:leer)', async () => {
    assert.equal((await pedir('GET', 'agenda/avisos', null)).estado, 401);
    assert.equal((await pedir('GET', 'agenda/avisos', personas.auditora)).estado, 200, 'AUDITORÍA ve');
    // La asesora (cita:leer «propios», `ambito-propios.ts`) ve los avisos de las citas que agendó; los demás, no.
    const conCita = await pg.query<{ id: string; cita_id: string }>(
      `SELECT id, cita_id::text FROM avisos_agenda WHERE cuenta_id = $1 AND cita_id IS NOT NULL ORDER BY creado_en LIMIT 1`,
      [m.cuentaId],
    );
    const ajeno = conCita.rows[0]!;
    assert.equal((await pedir('POST', `agenda/avisos/${ajeno.id}/visto`, personas.asesora)).estado, 404, 'el aviso de una cita ajena no existe para ella');
    await pg.query(`UPDATE citas SET creada_por = $2 WHERE id = $1`, [ajeno.cita_id, personas.asesora]);
    const lista = await pedir('GET', 'agenda/avisos', personas.asesora);
    assert.equal(lista.estado, 200);
    assert.ok(lista.json.items.length > 0);
    assert.ok(lista.json.items.every((a: { citaId: string | null }) => a.citaId === null || a.citaId === ajeno.cita_id));
    const visto = await pedir('POST', `agenda/avisos/${ajeno.id}/visto`, personas.asesora);
    assert.equal(visto.estado, 200);
  });

  it('ruta interna: sin token o con otro 401; con el token y otro remitente 403; con el del profesional 200', async () => {
    const citaId = await proponerCita(m, b('2026-11-05', '09:00'));
    const solicitudId = (await solicitudDe(citaId)).id;
    const cuerpo = { telefono: TEL_PROFESIONAL, respuesta: 'confirmar', solicitudId, idRespuesta: `wamid.HTTP-${randomUUID()}` };
    assert.equal((await pedir('POST', 'interno/profesional/respuesta', null, cuerpo)).estado, 401);
    assert.equal((await pedir('POST', 'interno/profesional/respuesta', 'otro-token', cuerpo)).estado, 401);
    assert.equal((await pedir('POST', 'interno/profesional/respuesta', m.recepcion, cuerpo)).estado, 401, 'una sesión del panel no entra');
    assert.equal((await pedir('POST', 'interno/profesional/respuesta', TOKEN, { ...cuerpo, telefono: '+573001234567' })).estado, 403);
    const r = await pedir('POST', 'interno/profesional/respuesta', TOKEN, cuerpo);
    assert.equal(r.estado, 200);
    assert.deepEqual([r.json.estado, r.json.citaEstado, r.json.aplicada], ['confirmada', 'confirmada_local', true]);
    const otraVez = await pedir('POST', 'interno/profesional/respuesta', TOKEN, cuerpo);
    assert.deepEqual([otraVez.estado, otraVez.json.aplicada], [200, false]);
  });
});
