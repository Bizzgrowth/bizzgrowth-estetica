import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Logger } from '@nestjs/common';
import type { PGlite } from '@electric-sql/pglite';
import { EVENTOS_AVISO_AGENDA, IA_POR_DEFECTO } from '../src/comun/contratos';
import { ErrorEnvioNoIntentado, type MensajeEnviado, type MensajeSaliente, type ProveedorMensajeria } from '../src/integraciones/puertos';
import { CasosConfirmaciones } from '../src/modulos/agenda/casos-confirmaciones';
import {
  BOTONES_RECORDATORIO_CITA,
  CUERPO_CONFIRMACION_CITA,
  CUERPO_RECORDATORIO_CITA,
  HORA_MINIMA_RECORDATORIOS,
  IDIOMA_PLANTILLAS_CITA,
  MINUTOS_ENTRE_RECORDATORIOS,
  PLANTILLA_CONFIRMACION_CITA,
  PLANTILLA_RECORDATORIO_CITA,
  antesDePunto,
  caeAntesDeLaHoraMinima,
  cuerpoRelleno,
  diaCita,
  direccionCita,
  horaCita,
  opcionesAvisosCitaDesdeEntorno,
  respuestaBoton,
  variablesConfirmacion,
  variablesRecordatorio,
  type OpcionesAvisosCita,
} from '../src/modulos/agenda/reglas-avisos-cita';
import { CRON_CONFIRMACIONES_CITA, TRABAJO_CONFIRMACIONES_CITA, TrabajosAgenda } from '../src/modulos/agenda/trabajos-agenda';
import type { MensajesEntrantes } from '../src/modulos/crm/sincronizador-chatwoot';
import { Auditor } from '../src/nucleo/auditor';
import {
  auditoriaDe,
  baseConTransaccion,
  cifradorTransparente,
  contextoDe,
  crearCitaDirecta,
  crearCuenta,
  publicarDireccionNegocio,
  crearProfesional,
  crearCliente,
  crearUsuario,
} from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Recordatorio y confirmación de la cita al cliente con las
 * plantillas aprobadas (`recordatorio_cita_v1`, `confirmacion_cita_v1`).
 *
 * Sin red: las reglas puras, y después el servicio sobre PostgreSQL de verdad
 * (PGlite con el migrador real) con una mensajería falsa que guarda el mensaje
 * exacto que se le pide. **Ningún mensaje sale de la máquina.** El cuerpo de
 * Chatwoot (`template_params`) se fija en `mensajeria-chatwoot.test.ts`.
 * Reloj fijo: martes, 10:20 del negocio (`agenda:liberar-vencidas`
 * usa el de la base, `now()`, como en producción). Personas inventadas.
 * Incluye las decisiones del equipo (el de 3 h antes de
 * las 7:00, ningún recordatorio de 0:00 a 6:59, «Confirmo» frena la
 * liberación, «Necesito cambiarla» para los recordatorios y avisa, y la
 * confirmación al agendar sigue con la IA), la corrección C-2 de la auditoría
 * (botón sin `in_reply_to`) y las de la revisión de la (V-3 a V-10,
 * migración 054).
 */

Logger.overrideLogger(false);

const b = (fecha: string, hora: string) => new Date(`${fecha}T${hora}:00-05:00`);
const AHORA = b('2026-11-03', '10:20');
const minutos = (n: number) => n * 60_000;
const ENCENDIDO: OpcionesAvisosCita = { recordatorio: true, confirmacion: true };

//*************************************************//
//****  Reglas puras                           ****//
//*************************************************//

describe('avisos de cita · configuración', () => {
  it('los dos apagados por defecto; solo «encendido» enciende, y cada uno por su lado', () => {
    assert.deepEqual(opcionesAvisosCitaDesdeEntorno({}), { recordatorio: false, confirmacion: false });
    assert.deepEqual(opcionesAvisosCitaDesdeEntorno({ CRM_RECORDATORIO_CITA: 'si', CRM_CONFIRMACION_CITA: 'true' }), { recordatorio: false, confirmacion: false });
    assert.deepEqual(opcionesAvisosCitaDesdeEntorno({ CRM_RECORDATORIO_CITA: ' Encendido ' }), { recordatorio: true, confirmacion: false });
    assert.deepEqual(opcionesAvisosCitaDesdeEntorno({ CRM_CONFIRMACION_CITA: 'encendido' }), { recordatorio: false, confirmacion: true });
  });
});

describe('avisos de cita · variables en hora del negocio', () => {
  it('día: «lunes 3 de noviembre», sin coma ni año', () => {
    assert.equal(diaCita(b('2026-11-03', '10:00')), 'martes 3 de noviembre');
    assert.equal(diaCita(b('2026-11-02', '08:00')), 'lunes 2 de noviembre');
    assert.equal(diaCita(b('2026-11-04', '09:00')), 'miércoles 4 de noviembre');
    assert.equal(diaCita(b('2026-11-07', '08:00')), 'sábado 7 de noviembre');
    assert.equal(diaCita(b('2027-01-04', '08:00')), 'lunes 4 de enero');
  });

  it('hora: «10:00 a. m.», doce horas, sin cero delante y con espacios normales', () => {
    assert.equal(horaCita(b('2026-11-03', '10:00')), '10:00 a. m.');
    assert.equal(horaCita(b('2026-11-03', '09:05')), '9:05 a. m.');
    assert.equal(horaCita(b('2026-11-03', '12:30')), '12:30 p. m.');
    assert.equal(horaCita(b('2026-11-03', '15:05')), '3:05 p. m.');
    assert.equal(horaCita(b('2026-11-03', '00:15')), '12:15 a. m.');
    assert.doesNotMatch(horaCita(b('2026-11-03', '10:00')), /[  ]/);
  });

  it('una cita de las 7:30 p. m. del negocio ya es el día siguiente en UTC: se dice el día del negocio', () => {
    const inicio = b('2026-11-05', '19:30');
    assert.equal(inicio.toISOString(), '2026-11-06T00:30:00.000Z');
    assert.equal(diaCita(inicio), 'jueves 5 de noviembre');
    assert.equal(horaCita(inicio), '7:30 p. m.');
  });

  it('la plantilla pone el punto final tras {{3}} y {{4}}: la variable va sin el suyo y nunca sale «a. m..»', () => {
    const inicio = b('2026-11-04', '09:00');
    assert.deepEqual(variablesRecordatorio('Mariana', inicio), ['Mariana', 'miércoles 4 de noviembre', '9:00 a. m']);
    assert.deepEqual(variablesConfirmacion('Mariana', inicio, 'Cl. 1 # 2-3, zona del negocio.'), ['Mariana', 'miércoles 4 de noviembre', '9:00 a. m', 'Cl. 1 # 2-3, zona del negocio']);
    const recordatorio = cuerpoRelleno(CUERPO_RECORDATORIO_CITA, variablesRecordatorio('Mariana', inicio));
    const confirmacion = cuerpoRelleno(CUERPO_CONFIRMACION_CITA, variablesConfirmacion('Mariana', inicio, 'Cl. 1 # 2-3, zona del negocio.'));
    assert.match(recordatorio, /a las 9:00 a\. m\.\n/);
    assert.match(confirmacion, /Te esperamos en Cl\. 1 # 2-3, zona del negocio\.\n/);
    for (const texto of [recordatorio, confirmacion]) {
      assert.doesNotMatch(texto, /\.\./);
      assert.doesNotMatch(texto, /\{\{/);
    }
    assert.equal(antesDePunto('3:30 p. m.'), '3:30 p. m');
    assert.equal(antesDePunto('Barrio Centro'), 'Barrio Centro');
  });

  it('dirección: la de la cuenta con la ciudad si no la lleva, en una línea; sin dirección, null', () => {
    assert.equal(direccionCita('Cl. 1 # 2-3', 'Ciudad Ejemplo'), 'Cl. 1 # 2-3, Ciudad Ejemplo');
    assert.equal(direccionCita('Cl. 1 # 2-3, Ciudad Ejemplo', 'Ciudad Ejemplo'), 'Cl. 1 # 2-3, Ciudad Ejemplo');
    assert.equal(direccionCita(' Cl. 1 # 2-3\n  Barrio Centro ', null), 'Cl. 1 # 2-3 Barrio Centro');
    assert.equal(direccionCita('   ', 'Ciudad Ejemplo'), null);
    assert.equal(direccionCita(null, 'Ciudad Ejemplo'), null);
  });
});

describe('avisos de cita · las copias coinciden con lo que se creó en Meta', () => {
  const creadas = JSON.parse(
    readFileSync(join(__dirname, 'fixtures', 'plantillas-meta-creadas.json'), 'utf8'),
  ) as { corridas: { intentos?: { nombre: string; enviado: { name: string; language: string; category: string; components: { type: string; text?: string; example?: { body_text: string[][] }; buttons?: { text: string }[] }[] } }[] }[] };
  const enviada = (nombre: string) => creadas.corridas.flatMap(c => c.intentos ?? []).find(i => i.nombre === nombre)!.enviado;

  for (const [nombre, cuerpo] of [[PLANTILLA_RECORDATORIO_CITA, CUERPO_RECORDATORIO_CITA], [PLANTILLA_CONFIRMACION_CITA, CUERPO_CONFIRMACION_CITA]] as const) {
    it(`${nombre}: mismo cuerpo, idioma ${IDIOMA_PLANTILLAS_CITA}, UTILITY, y el ejemplo aprobado tiene el formato que se rellena`, () => {
      const plantilla = enviada(nombre);
      assert.equal(plantilla.language, IDIOMA_PLANTILLAS_CITA);
      assert.equal(plantilla.category, 'UTILITY');
      const body = plantilla.components.find(c => c.type === 'BODY')!;
      assert.equal(body.text, cuerpo);
      const ejemplo = body.example!.body_text[0]!;
      assert.equal(ejemplo[1], diaCita(b('2026-11-05', '10:00')), 'el día del ejemplo es como lo escribe diaCita');
      assert.equal(ejemplo[2], horaCita(b('2026-11-05', '10:00')), 'la hora del ejemplo es como la escribe horaCita');
    });
  }

  it('los botones del recordatorio son los que se reconocen', () => {
    const botones = enviada(PLANTILLA_RECORDATORIO_CITA).components.find(c => c.type === 'BUTTONS')!.buttons!.map(x => x.text);
    assert.deepEqual(botones, Object.values(BOTONES_RECORDATORIO_CITA));
  });
});

describe('avisos de cita · botones', () => {
  it('solo el texto exacto del botón, sin mayúsculas, tildes ni puntuación', () => {
    assert.equal(respuestaBoton('Confirmo'), 'confirma');
    assert.equal(respuestaBoton('  CONFIRMO. '), 'confirma');
    assert.equal(respuestaBoton('Necesito cambiarla'), 'pide_cambio');
    assert.equal(respuestaBoton('necesito   cambiarla!'), 'pide_cambio');
    assert.equal(respuestaBoton('confirmo que no voy'), null);
    assert.equal(respuestaBoton('Sí'), null);
    assert.equal(respuestaBoton(''), null);
    assert.equal(respuestaBoton(null), null);
  });
});

//*************************************************//
//****  Servicio sobre PostgreSQL (PGlite)     ****//
//*************************************************//

/** Ids numéricos, como los de Chatwoot, y únicos en toda la base (`recordatorios_id_externo` es único). */
let ultimoId = 9000;

/** Guarda el mensaje exacto y puede fallar a voluntad. */
class MensajeriaFalsa implements ProveedorMensajeria {
  readonly nombre = 'mensajeria-falsa';
  readonly enviados: MensajeSaliente[] = [];
  fallo: Error | null = null;
  /** Se ejecuta al empezar cada envío, con el aviso ya `encolado` en la base (otra pasada a la vez). */
  antes: (() => Promise<void>) | null = null;
  async disponible(): Promise<boolean> {
    return true;
  }
  async enviar(mensaje: MensajeSaliente): Promise<MensajeEnviado> {
    await this.antes?.();
    if (this.fallo) {
      const error = this.fallo;
      this.fallo = null;
      throw error;
    }
    this.enviados.push(mensaje);
    ultimoId += 1;
    return { idExterno: String(ultimoId), estado: 'enviado' };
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

const anteriores = { r: process.env.CRM_RECORDATORIO_CITA, c: process.env.CRM_CONFIRMACION_CITA };
beforeEach(() => {
  delete process.env.CRM_RECORDATORIO_CITA;
  delete process.env.CRM_CONFIRMACION_CITA;
});
after(() => {
  if (anteriores.r !== undefined) process.env.CRM_RECORDATORIO_CITA = anteriores.r;
  if (anteriores.c !== undefined) process.env.CRM_CONFIRMACION_CITA = anteriores.c;
});

let telefonos = 0;

interface Montaje {
  cuentaId: string;
  clienteId: string;
  profesionalId: string;
  telefono: string;
  hash: string;
  mensajeria: MensajeriaFalsa;
  reloj: { ahora: Date };
  casos: CasosConfirmaciones;
  cita: (inicio: Date, extra?: { creadoEn?: Date; tipo?: string; estado?: string }) => Promise<string>;
  avisos: (citaId: string) => Promise<{ tipo: string; estado: string; id_externo: string | null }[]>;
}

/**
 * Una cuenta nueva por prueba, con la dirección del negocio y un cliente «mariana paola».: la dirección de la
 * confirmación es la publicada en «Datos del negocio» (`null`: sin publicar, la de siempre).
 */
async function montar(opciones: OpcionesAvisosCita | null = ENCENDIDO, direccion: string | null = 'Cl. 1 # 2-3, zona del negocio'): Promise<Montaje> {
  const cuentaId = await crearCuenta(pg);
  await publicarDireccionNegocio(pg, cuentaId, direccion);
  telefonos += 1;
  const telefono = `+5730012${String(telefonos).padStart(5, '0')}`;
  const clienteId = await crearCliente(pg, cuentaId, { nombres: 'mariana paola', telefono, documento: null });
  const hash = `hash-${telefono}`;
  await pg.query(`UPDATE clientes SET telefono_hash = $2 WHERE id = $1`, [clienteId, hash]);
  const profesionalId = await crearProfesional(pg, cuentaId);
  const db = baseConTransaccion(pg);
  const mensajeria = new MensajeriaFalsa();
  const reloj = { ahora: AHORA };
  const casos = opciones
    ? new CasosConfirmaciones(db as never, cifradorTransparente as never, new Auditor(db as never), mensajeria, opciones, () => reloj.ahora)
    : new CasosConfirmaciones(db as never, cifradorTransparente as never, new Auditor(db as never), mensajeria);
  const cita = (inicio: Date, extra: { creadoEn?: Date; tipo?: string; estado?: string } = {}) =>
    crearCitaDirecta(pg, {
      cuentaId,
      clienteId,
      profesionalId,
      inicio: inicio.toISOString(),
      creadoEn: (extra.creadoEn ?? new Date(AHORA.getTime() - minutos(180))).toISOString(),
      tipo: extra.tipo,
      estado: extra.estado,
    });
  const avisos = async (citaId: string) =>
    (await pg.query<{ tipo: string; estado: string; id_externo: string | null }>(
      `SELECT tipo, estado, id_externo FROM recordatorios_cita WHERE cita_id = $1 ORDER BY creado_en, tipo`,
      [citaId],
    )).rows;
  return { cuentaId, clienteId, profesionalId, telefono, hash, mensajeria, reloj, casos, cita, avisos, pg };
}

const intentos = async (citaId: string) =>
  (await pg.query<{ intentos_confirmacion: number; estado: string }>(`SELECT intentos_confirmacion, estado FROM citas WHERE id = $1`, [citaId])).rows[0]!;

/** El botón de cada recordatorio de la cita (054). */
const respuestas = async (citaId: string) =>
  (await pg.query<{ tipo: string; estado: string; respuesta: string | null }>(
    `SELECT tipo, estado, respuesta FROM recordatorios_cita WHERE cita_id = $1 AND tipo <> 'confirmacion' ORDER BY tipo`,
    [citaId],
  )).rows;

/** `citas.confirmo_cliente_en` (054), o null. */
const confirmoDe = async (citaId: string) =>
  (await pg.query<{ confirmo_cliente_en: Date | null }>(`SELECT confirmo_cliente_en FROM citas WHERE id = $1`, [citaId])).rows[0]!.confirmo_cliente_en;

/** Avisos de agenda de la cita con ese evento. */
const avisosAgenda = async (citaId: string, evento: string) =>
  (await pg.query<{ para: string; detalle: string | null; referencia: string | null }>(
    `SELECT para, detalle, referencia FROM avisos_agenda WHERE cita_id = $1 AND evento = $2`,
    [citaId, evento],
  )).rows;

/** Lo que avisa el sincronizador: botones del cliente en su conversación de WhatsApp. */
const botones = (
  m: Montaje,
  mensajes: { id: number; texto: string; respondeA: number | null; respondeAExterno?: string | null; en?: Date }[],
  hash = m.hash,
  conversacionId = 55,
): MensajesEntrantes => ({
  conversacionId,
  bandejaId: 4,
  identidadHash: hash,
  porTelefono: true,
  mensajes: mensajes.map(x => ({ id: x.id, texto: x.texto, respondeA: x.respondeA, respondeAExterno: x.respondeAExterno ?? null, en: (x.en ?? new Date(AHORA.getTime() + minutos(10))).getTime() })),
});

/** `agenda:liberar-vencidas` con la base de las pruebas (y, si se da, otro auditor). */
const trabajos = (auditor?: Auditor) => {
  const db = baseConTransaccion(pg);
  return new TrabajosAgenda({} as never, db as never, auditor ?? new Auditor(db as never), {} as never);
};

describe('avisos de cita · apagado por defecto', () => {
  it('sin interruptores no se escribe a nadie ni queda rastro', async () => {
    const m = await montar(null);
    const recordar = await m.cita(b('2026-11-04', '09:00'));
    const confirmar = await m.cita(b('2026-11-05', '10:00'), { creadoEn: new Date(AHORA.getTime() - minutos(5)) });
    const pasada = await m.casos.procesarPendientes(m.cuentaId);
    assert.equal(pasada.avisados, 0);
    assert.equal(pasada.encendido, false);
    assert.deepEqual(await m.casos.procesarConfirmaciones(m.cuentaId), { confirmadas: 0, encendido: false, detenido: null });
    assert.equal(await m.casos.enviarAviso(m.cuentaId, recordar, 'recordatorio_1'), false);
    assert.equal(await m.casos.enviarAviso(m.cuentaId, confirmar, 'confirmacion'), false);
    assert.equal(m.mensajeria.enviados.length, 0);
    assert.deepEqual(await m.avisos(recordar), []);
    assert.deepEqual(await m.avisos(confirmar), []);
    assert.equal((await intentos(recordar)).intentos_confirmacion, 0);
  });

  it('cada interruptor enciende solo lo suyo', async () => {
    const solo = await montar({ recordatorio: false, confirmacion: true });
    await solo.cita(b('2026-11-04', '09:00'), { creadoEn: new Date(AHORA.getTime() - minutos(5)) });
    assert.equal((await solo.casos.procesarPendientes(solo.cuentaId)).avisados, 0);
    assert.equal((await solo.casos.procesarConfirmaciones(solo.cuentaId)).confirmadas, 1);
    assert.deepEqual(solo.mensajeria.enviados.map(e => e.plantilla), [PLANTILLA_CONFIRMACION_CITA]);
  });
});

describe('avisos de cita · el recordatorio sale con recordatorio_cita_v1', () => {
  it('payload exacto: plantilla, idioma, variables {{1}} {{2}} {{3}}, recepción, etiqueta y referencia', async () => {
    const m = await montar();
    const citaId = await m.cita(b('2026-11-04', '09:00'));
    const pasada = await m.casos.procesarPendientes(m.cuentaId);
    assert.deepEqual(pasada, { avisados: 1, liberadas: 0, encendido: true, detenido: null });
    assert.deepEqual(m.mensajeria.enviados, [
      {
        destinatario: m.telefono,
        nombre: 'mariana paola',
        texto:
          'Hola Mariana, te recordamos tu cita de asesoría en Negocio de prueba el miércoles 4 de noviembre a las 9:00 a. m.\n\n¿Nos confirmas que vienes? Si necesitas cambiarla, avísanos y te ayudamos a buscar otro horario.',
        plantilla: 'recordatorio_cita_v1',
        plantillaIdioma: 'es',
        variables: { body: ['Mariana', 'miércoles 4 de noviembre', '9:00 a. m'] },
        equipo: 'recepcion',
        etiqueta: 'recordatorio-cita',
        referencia: `cita:${citaId}:recordatorio_1`,
      },
    ]);
    assert.deepEqual(await m.avisos(citaId), [{ tipo: 'recordatorio_1', estado: 'enviado', id_externo: String(ultimoId) }]);
    assert.equal((await intentos(citaId)).intentos_confirmacion, 1);
    const auditado = (await auditoriaDe(pg, 'aviso_cita_enviado')).filter(a => a.recurso_id === citaId);
    assert.equal(auditado.length, 1);
    assert.equal(auditado[0]!.despues.plantilla, 'recordatorio_cita_v1');
    assert.equal(auditado[0]!.actor_id, null);
  });

  it('siempre con plantilla, con la ventana de 24 h abierta o cerrada: el CRM no manda texto libre', async () => {
    const m = await montar();
    for (const [fecha, hora] of [['2026-11-03', '12:00'], ['2026-11-04', '09:00'], ['2026-11-05', '08:00']] as const) {
      await m.cita(b(fecha, hora));
    }
    await m.casos.procesarPendientes(m.cuentaId);
    assert.equal(m.mensajeria.enviados.length, 3);
    for (const enviado of m.mensajeria.enviados) {
      assert.equal(enviado.plantilla, PLANTILLA_RECORDATORIO_CITA);
      assert.equal(enviado.plantillaIdioma, 'es');
      assert.equal((enviado.variables?.body as string[]).length, 3);
    }
  });

  it('idempotente: la misma cita no recibe dos veces el mismo recordatorio, ni en dos pasadas ni en dos a la vez', async () => {
    const m = await montar();
    // A 30 h: solo toca el de 48 h.
    const citaId = await m.cita(new Date(AHORA.getTime() + 30 * 3_600_000));
    await Promise.all([m.casos.procesarPendientes(m.cuentaId), m.casos.procesarPendientes(m.cuentaId)]);
    await m.casos.procesarPendientes(m.cuentaId);
    assert.equal(await m.casos.enviarAviso(m.cuentaId, citaId, 'recordatorio_1'), false);
    assert.equal(m.mensajeria.enviados.length, 1);
    assert.deepEqual((await m.avisos(citaId)).map(a => a.tipo), ['recordatorio_1']);
    assert.equal((await intentos(citaId)).intentos_confirmacion, 1);
  });

  it('el siguiente recordatorio sale cuando toca su hora (48, 24 y 3 h) y tras el tercero sin respuesta se libera, como antes', async () => {
    const m = await montar();
    // Jueves 10:20: el de 3 h está previsto a las 7:20, después de las 7:00 (ver «madrugada» abajo).
    const inicio = new Date(AHORA.getTime() + 48 * 3_600_000);
    const citaId = await m.cita(inicio);
    await m.casos.procesarPendientes(m.cuentaId);
    m.reloj.ahora = new Date(inicio.getTime() - 23 * 3_600_000);
    await m.casos.procesarPendientes(m.cuentaId);
    m.reloj.ahora = new Date(inicio.getTime() - 2 * 3_600_000);
    await m.casos.procesarPendientes(m.cuentaId);
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), ['recordatorio_1', 'recordatorio_2', 'recordatorio_3'].map(t => `cita:${citaId}:${t}`));
    assert.ok(m.mensajeria.enviados.every(e => e.plantilla === PLANTILLA_RECORDATORIO_CITA));
    m.reloj.ahora = new Date(inicio.getTime() - 1 * 3_600_000);
    assert.equal((await m.casos.procesarPendientes(m.cuentaId)).liberadas, 1);
    assert.equal((await intentos(citaId)).estado, 'liberada');
  });

  it('solo citas de asesoría propuestas: la plantilla dice «cita de asesoría»', async () => {
    const m = await montar();
    const control = await m.cita(b('2026-11-04', '09:00'), { tipo: 'control' });
    const servicio = await m.cita(b('2026-11-04', '10:00'), { tipo: 'servicio' });
    const confirmada = await m.cita(b('2026-11-04', '11:00'), { estado: 'confirmada_local' });
    await m.casos.procesarPendientes(m.cuentaId);
    assert.equal(m.mensajeria.enviados.length, 0);
    for (const id of [control, servicio, confirmada]) {
      assert.equal(await m.casos.enviarAviso(m.cuentaId, id, 'recordatorio_1'), false);
      assert.deepEqual(await m.avisos(id), []);
    }
  });

  it('sin un primer nombre usable no sale (nunca «Hola ,»), y no queda rastro', async () => {
    const m = await montar();
    await pg.query(`UPDATE clientes SET nombres_cifrado = '[EJEMPLO] 123' WHERE id = $1`, [m.clienteId]);
    const citaId = await m.cita(b('2026-11-04', '09:00'));
    assert.equal((await m.casos.procesarPendientes(m.cuentaId)).avisados, 0);
    assert.deepEqual(await m.avisos(citaId), []);
  });

  it('plantilla sin aprobar o canal sin configurar: no queda aviso, se detiene la pasada y la siguiente lo envía', async () => {
    const m = await montar();
    const a = await m.cita(b('2026-11-04', '09:00'));
    const bId = await m.cita(b('2026-11-04', '10:00'));
    m.mensajeria.fallo = new ErrorEnvioNoIntentado('plantilla_no_aprobada', 'La plantilla «recordatorio_cita_v1» no está APROBADA por Meta (PENDING): no se envía.');
    const detenida = await m.casos.procesarPendientes(m.cuentaId);
    assert.equal(detenida.avisados, 0);
    assert.match(detenida.detenido ?? '', /no está APROBADA/);
    assert.equal(m.mensajeria.enviados.length, 0);
    assert.deepEqual(await m.avisos(a), [], 'no queda «fallido»: se reintenta');
    assert.deepEqual(await m.avisos(bId), [], 'la otra cita ni se intentó');
    assert.equal((await intentos(a)).intentos_confirmacion, 0);

    const siguiente = await m.casos.procesarPendientes(m.cuentaId);
    assert.equal(siguiente.avisados, 2);
    assert.equal(siguiente.detenido, null);
  });

  it('un fallo que no se sabe si llegó queda «fallido», no cuenta como intento y no se repite', async () => {
    const m = await montar();
    const citaId = await m.cita(new Date(AHORA.getTime() + 30 * 3_600_000));
    m.mensajeria.fallo = new Error('Chatwoot rechazó POST /conversations/55/messages (500)');
    assert.equal((await m.casos.procesarPendientes(m.cuentaId)).avisados, 0);
    assert.deepEqual((await m.avisos(citaId)).map(a => a.estado), ['fallido']);
    await m.casos.procesarPendientes(m.cuentaId);
    assert.equal(m.mensajeria.enviados.length, 0);
    assert.equal((await intentos(citaId)).intentos_confirmacion, 0);
    assert.equal((await auditoriaDe(pg, 'aviso_cita_fallido')).filter(x => x.recurso_id === citaId).length, 1);
  });
});

describe('avisos de cita · la confirmación al agendar sale con confirmacion_cita_v1', () => {
  it('payload exacto con {{4}} la dirección de la cuenta; la conversación se queda como está («Sigue con la IA»); no cuenta como intento', async () => {
    const m = await montar();
    const citaId = await m.cita(b('2026-11-05', '15:30'), { creadoEn: new Date(AHORA.getTime() - minutos(4)) });
    assert.deepEqual(await m.casos.procesarConfirmaciones(m.cuentaId), { confirmadas: 1, encendido: true, detenido: null });
    assert.deepEqual(m.mensajeria.enviados, [
      {
        destinatario: m.telefono,
        nombre: 'mariana paola',
        texto:
          'Hola Mariana, tu cita de asesoría en Negocio de prueba quedó agendada para el jueves 5 de noviembre a las 3:30 p. m.\n\nTe esperamos en Cl. 1 # 2-3, zona del negocio.\n\nSi necesitas cambiar el día o la hora, escríbenos por este mismo chat y te ayudamos.',
        plantilla: 'confirmacion_cita_v1',
        plantillaIdioma: 'es',
        variables: { body: ['Mariana', 'jueves 5 de noviembre', '3:30 p. m', 'Cl. 1 # 2-3, zona del negocio'] },
        conversacion: 'como_esta',
        etiqueta: 'recordatorio-cita',
        referencia: `cita:${citaId}:confirmacion`,
      },
    ]);
    assert.ok(!('equipo' in m.mensajeria.enviados[0]!));
    assert.equal((await intentos(citaId)).intentos_confirmacion, 0);
    // Idempotente.
    await m.casos.procesarConfirmaciones(m.cuentaId);
    assert.equal(await m.casos.enviarAviso(m.cuentaId, citaId, 'confirmacion'), false);
    assert.equal(m.mensajeria.enviados.length, 1);
  });

  it('solo citas creadas en las últimas 2 h: encender no le escribe a citas agendadas hace días', async () => {
    const m = await montar();
    await m.cita(b('2026-11-05', '10:00'), { creadoEn: new Date(AHORA.getTime() - minutos(121)) });
    const reciente = await m.cita(b('2026-11-05', '11:00'), { creadoEn: new Date(AHORA.getTime() - minutos(119)) });
    assert.equal((await m.casos.procesarConfirmaciones(m.cuentaId)).confirmadas, 1);
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), [`cita:${reciente}:confirmacion`]);
  });

  it('también a una cita ya confirmada por recepción; no a una cancelada, pasada, de control ni de demostración', async () => {
    const m = await montar();
    const reciente = new Date(AHORA.getTime() - minutos(3));
    const confirmada = await m.cita(b('2026-11-05', '08:00'), { creadoEn: reciente, estado: 'confirmada_local' });
    await m.cita(b('2026-11-05', '09:00'), { creadoEn: reciente, estado: 'cancelada' });
    await m.cita(b('2026-11-03', '10:00'), { creadoEn: reciente });
    await m.cita(b('2026-11-05', '10:00'), { creadoEn: reciente, tipo: 'control' });
    const demo = await m.cita(b('2026-11-05', '11:00'), { creadoEn: reciente });
    await pg.query(`UPDATE citas SET es_demo = true WHERE id = $1`, [demo]);
    await m.casos.procesarConfirmaciones(m.cuentaId);
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), [`cita:${confirmada}:confirmacion`]);
  });

  it('{{4}} es la dirección de «Datos del negocio»: sin publicar, la de siempre; la de «Cuentas» ya no cuenta', async () => {
    const m = await montar(ENCENDIDO, null);
    await pg.query(`UPDATE cuentas SET direccion = 'Calle Vieja 1 # 2-3 [EJEMPLO]' WHERE id = $1`, [m.cuentaId]);
    await m.cita(b('2026-11-05', '10:00'), { creadoEn: new Date(AHORA.getTime() - minutos(2)) });
    assert.equal((await m.casos.procesarConfirmaciones(m.cuentaId)).confirmadas, 1);
    assert.equal((m.mensajeria.enviados[0]!.variables!.body as string[])[3], IA_POR_DEFECTO.negocio.direccion);
  });

  it('primero la confirmación; el recordatorio espera una hora tras crear la cita y tras la confirmación', async () => {
    const m = await montar();
    const citaId = await m.cita(new Date(AHORA.getTime() + 20 * 3_600_000), { creadoEn: new Date(AHORA.getTime() - minutos(1)) });
    await m.casos.procesarPendientes(m.cuentaId);
    assert.equal(m.mensajeria.enviados.length, 0, 'recién creada: el recordatorio espera');
    await m.casos.procesarConfirmaciones(m.cuentaId);
    m.reloj.ahora = new Date(AHORA.getTime() + minutos(59));
    await m.casos.procesarPendientes(m.cuentaId);
    assert.equal(m.mensajeria.enviados.length, 1, 'a 59 min de la confirmación, todavía no');
    m.reloj.ahora = new Date(AHORA.getTime() + minutos(61));
    await m.casos.procesarPendientes(m.cuentaId);
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), [`cita:${citaId}:confirmacion`, `cita:${citaId}:recordatorio_1`]);
  });
});

describe('avisos de cita · respuesta con los botones del recordatorio', () => {
  async function conRecordatorio(): Promise<{ m: Montaje; citaId: string; enviadoId: number }> {
    const m = await montar();
    const citaId = await m.cita(new Date(AHORA.getTime() + 30 * 3_600_000));
    await m.casos.procesarPendientes(m.cuentaId);
    const enviadoId = Number((await m.avisos(citaId))[0]!.id_externo);
    return { m, citaId, enviadoId };
  }

  it('«Confirmo» deja el recordatorio respondido y lo audita; no confirma la cita (lo hace recepción); no sale otro ni se libera por «tres sin respuesta»', async () => {
    const { m, citaId, enviadoId } = await conRecordatorio();
    assert.equal(await m.casos.registrarRespuestas(botones(m, [{ id: 700, texto: 'Confirmo', respondeA: enviadoId }])), 1);
    assert.deepEqual(await respuestas(citaId), [{ tipo: 'recordatorio_1', estado: 'respondido', respuesta: 'confirma' }]);
    assert.equal((await confirmoDe(citaId))?.toISOString(), new Date(AHORA.getTime() + minutos(10)).toISOString(), 'la marca vive en la cita, con la hora del botón');
    assert.equal((await intentos(citaId)).estado, 'propuesta');
    const auditado = (await auditoriaDe(pg, 'recordatorio_cita_respondido')).filter(a => a.recurso_id === citaId);
    assert.deepEqual(auditado.map(a => [a.despues.respuesta, a.despues.citaEstado, a.despues.confirmoCliente]), [['confirma', 'propuesta', true]]);
    assert.deepEqual(await avisosAgenda(citaId, 'confirmo_cita_no_vigente'), [], 'la cita sigue en la agenda: nada que reponer');

    m.reloj.ahora = new Date(AHORA.getTime() + 8 * 3_600_000);
    await pg.query(`UPDATE citas SET intentos_confirmacion = 3 WHERE id = $1`, [citaId]);
    assert.deepEqual(await m.casos.procesarPendientes(m.cuentaId), { avisados: 0, liberadas: 0, encendido: true, detenido: null });
    assert.equal(m.mensajeria.enviados.length, 1);
    assert.equal((await intentos(citaId)).estado, 'propuesta');
  });

  it('«Necesito cambiarla» («Parar recordatorios y avisar»): queda el botón, se audita y avisa a recepción una vez; no sale otro recordatorio ni se libera por «tres sin respuesta»', async () => {
    const { m, citaId, enviadoId } = await conRecordatorio();
    const leida = botones(m, [{ id: 701, texto: 'Necesito cambiarla', respondeA: enviadoId }]);
    assert.equal(await m.casos.registrarRespuestas(leida), 1);
    assert.equal(await m.casos.registrarRespuestas(leida), 0, 'releer los mensajes no duplica nada');
    const auditado = (await auditoriaDe(pg, 'recordatorio_cita_respondido')).filter(a => a.recurso_id === citaId);
    assert.deepEqual(auditado.map(a => [a.despues.respuesta, a.despues.citaEstado, a.despues.avisoRecepcion]), [['pide_cambio', 'propuesta', 'cliente_pide_cambio']]);
    assert.deepEqual(await respuestas(citaId), [{ tipo: 'recordatorio_1', estado: 'respondido', respuesta: 'pide_cambio' }]);
    assert.equal(await confirmoDe(citaId), null, 'no es «Confirmo»');
    const aviso = await avisosAgenda(citaId, 'cliente_pide_cambio');
    assert.equal(aviso.length, 1);
    assert.equal(aviso[0]!.para, 'recepcion');
    assert.match(aviso[0]!.detalle ?? '', /«Necesito cambiarla» en el recordatorio de 48 h: reagendar con ella\. No recibirá más recordatorios/);
    assert.equal((await intentos(citaId)).estado, 'propuesta', 'la cita sigue propuesta: la mueve recepción');

    // Cita el miércoles a las 16:20: ni el de 24 h ni el de 3 h.
    const inicio = new Date(AHORA.getTime() + 30 * 3_600_000);
    for (const horas of [23, 2]) {
      m.reloj.ahora = new Date(inicio.getTime() - horas * 3_600_000);
      assert.deepEqual(await m.casos.procesarPendientes(m.cuentaId), { avisados: 0, liberadas: 0, encendido: true, detenido: null }, `${horas} h antes`);
    }
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), [`cita:${citaId}:recordatorio_1`]);
    // Respondió: aunque llevara tres intentos, no es «tres sin respuesta». La liberan las 48 h (abajo).
    await pg.query(`UPDATE citas SET intentos_confirmacion = 3 WHERE id = $1`, [citaId]);
    assert.equal((await m.casos.procesarPendientes(m.cuentaId)).liberadas, 0);
    assert.equal((await intentos(citaId)).estado, 'propuesta');
  });

  it('tras «Confirmo» no sale el de 24 h; la misma cita sin «Confirmo» sí lo recibe a esa hora (V-5)', async () => {
    const con = await conRecordatorio();
    const sin = await conRecordatorio();
    assert.equal(await con.m.casos.registrarRespuestas(botones(con.m, [{ id: 712, texto: 'Confirmo', respondeA: con.enviadoId }])), 1);
    const inicio = new Date(AHORA.getTime() + 30 * 3_600_000);
    for (const x of [con, sin]) x.m.reloj.ahora = new Date(inicio.getTime() - 23 * 3_600_000);
    assert.deepEqual(await con.m.casos.procesarPendientes(con.m.cuentaId), { avisados: 0, liberadas: 0, encendido: true, detenido: null });
    assert.deepEqual(con.m.mensajeria.enviados.map(e => e.referencia), [`cita:${con.citaId}:recordatorio_1`]);
    assert.equal((await sin.m.casos.procesarPendientes(sin.m.cuentaId)).avisados, 1, 'control: sin el botón, el de 24 h sale');
    assert.deepEqual(sin.m.mensajeria.enviados.map(e => e.referencia), ['recordatorio_1', 'recordatorio_2'].map(t => `cita:${sin.citaId}:${t}`));
  });

  it('«Confirmo» sobre una cita ya liberada o cancelada: no la marca; log, auditoría con el estado y un aviso a recepción para reponerla, una sola vez', async () => {
    for (const estado of ['liberada', 'cancelada']) {
      const { m, citaId, enviadoId } = await conRecordatorio();
      const avisos: string[] = [];
      (m.casos as unknown as { log: { warn: (t: string) => void } }).log.warn = t => avisos.push(t);
      await pg.query(`UPDATE citas SET estado = $2 WHERE id = $1`, [citaId, estado]);
      const leida = botones(m, [{ id: 713, texto: 'Confirmo', respondeA: enviadoId }]);
      assert.equal(await m.casos.registrarRespuestas(leida), 1, estado);
      assert.equal(await m.casos.registrarRespuestas(leida), 0, 'releída, nada nuevo');
      assert.equal(await confirmoDe(citaId), null, 'una cita fuera de la agenda no se marca');
      assert.equal((await intentos(citaId)).estado, estado, 'ni se repone sola');
      const auditado = (await auditoriaDe(pg, 'recordatorio_cita_respondido')).filter(a => a.recurso_id === citaId);
      assert.deepEqual(auditado.map(a => [a.despues.respuesta, a.despues.citaEstado, a.despues.avisoRecepcion]), [['confirma', estado, 'confirmo_cita_no_vigente']]);
      const aviso = await avisosAgenda(citaId, 'confirmo_cita_no_vigente');
      assert.deepEqual(aviso.map(a => a.para), ['recepcion']);
      assert.match(aviso[0]!.detalle ?? '', new RegExp(`«Confirmo» en el recordatorio de 48 h, pero la cita ya estaba ${estado}: reponerla`));
      assert.equal(avisos.length, 1);
      assert.match(avisos[0]!, new RegExp(`que ya está ${estado}: aviso a recepción`));
    }
  });

  it('no cuenta: texto suelto sin responder al recordatorio, otro texto, o la conversación de otro teléfono', async () => {
    const { m, citaId, enviadoId } = await conRecordatorio();
    assert.equal(await m.casos.registrarRespuestas(botones(m, [{ id: 702, texto: 'Confirmo', respondeA: null }])), 0);
    assert.equal(await m.casos.registrarRespuestas(botones(m, [{ id: 703, texto: 'ok gracias', respondeA: enviadoId }])), 0);
    assert.equal(await m.casos.registrarRespuestas(botones(m, [{ id: 704, texto: 'Confirmo', respondeA: enviadoId }], 'hash-de-otra-persona')), 0);
    assert.equal(await m.casos.registrarRespuestas(botones(m, [{ id: 705, texto: 'Confirmo', respondeA: enviadoId + 500 }])), 0);
    assert.deepEqual((await m.avisos(citaId)).map(a => a.estado), ['enviado']);
  });

  it('«Confirmo» sin `in_reply_to` (la conversación del recordatorio se resolvió y el botón abrió otra): cuenta por `in_reply_to_external_id` y el oyente lo pasa (auditoría C-2)', async () => {
    const m = await montar();
    const citaId = await m.cita(new Date(AHORA.getTime() + 30 * 3_600_000));
    let oyente: ((l: MensajesEntrantes) => void) | null = null;
    const sincronizador = { alMensajesEntrantes: (fn: (l: MensajesEntrantes) => void) => { oyente = fn; } };
    const db = baseConTransaccion(pg);
    const casos = new CasosConfirmaciones(db as never, cifradorTransparente as never, new Auditor(db as never), m.mensajeria, ENCENDIDO, () => m.reloj.ahora, sincronizador as never);
    casos.onModuleInit();
    await casos.procesarPendientes(m.cuentaId);
    assert.deepEqual((await m.avisos(citaId)).map(a => a.estado), ['enviado']);

    // Conversación nueva (otro id), sin `in_reply_to`; solo el wamid citado, como lo deja Chatwoot v4.17.1.
    const nueva: MensajesEntrantes = {
      conversacionId: 56,
      bandejaId: 4,
      identidadHash: m.hash,
      porTelefono: true,
      mensajes: [{ id: 707, en: AHORA.getTime() + minutos(10), texto: 'Confirmo', respondeA: null, respondeAExterno: 'wamid.RECORDATORIO' }],
    };
    (oyente as unknown as (l: MensajesEntrantes) => void)(nueva);
    await casos.alDia();
    assert.deepEqual((await m.avisos(citaId)).map(a => a.estado), ['respondido']);
    const auditado = (await auditoriaDe(pg, 'recordatorio_cita_respondido')).filter(a => a.recurso_id === citaId);
    assert.deepEqual(auditado.map(a => [a.despues.respuesta, a.despues.recordatorio]), [['confirma', 'recordatorio_1']]);

    // Ya no sale otro ni se libera por «tres sin respuesta».
    m.reloj.ahora = new Date(AHORA.getTime() + 8 * 3_600_000);
    await pg.query(`UPDATE citas SET intentos_confirmacion = 3 WHERE id = $1`, [citaId]);
    assert.deepEqual(await casos.procesarPendientes(m.cuentaId), { avisados: 0, liberadas: 0, encendido: true, detenido: null });
    assert.equal((await intentos(citaId)).estado, 'propuesta');

    // Por este camino tampoco cuenta la conversación de otro teléfono («Confirmo» suelto: «no cuenta», arriba).
    const otra = await montar();
    const otraCita = await otra.cita(new Date(AHORA.getTime() + 30 * 3_600_000));
    await otra.casos.procesarPendientes(otra.cuentaId);
    assert.equal(await otra.casos.registrarRespuestas({ ...nueva, identidadHash: 'hash-de-otra-persona', mensajes: [{ ...nueva.mensajes[0]!, id: 709 }] }), 0);
    assert.deepEqual((await otra.avisos(otraCita)).map(a => a.estado), ['enviado']);
  });

  it('escucha al sincronizador de Chatwoot (proceso de la API)', async () => {
    const m = await montar();
    const citaId = await m.cita(new Date(AHORA.getTime() + 30 * 3_600_000));
    let oyente: ((l: MensajesEntrantes) => void) | null = null;
    const sincronizador = { alMensajesEntrantes: (fn: (l: MensajesEntrantes) => void) => { oyente = fn; } };
    const db = baseConTransaccion(pg);
    const casos = new CasosConfirmaciones(db as never, cifradorTransparente as never, new Auditor(db as never), m.mensajeria, ENCENDIDO, () => m.reloj.ahora, sincronizador as never);
    casos.onModuleInit();
    await casos.procesarPendientes(m.cuentaId);
    const enviadoId = Number((await m.avisos(citaId))[0]!.id_externo);
    assert.ok(oyente);
    (oyente as (l: MensajesEntrantes) => void)(botones(m, [{ id: 706, texto: 'Confirmo', respondeA: enviadoId }]));
    await casos.alDia();
    assert.deepEqual((await m.avisos(citaId)).map(a => a.estado), ['respondido']);
  });
});

//*************************************************//
//**** Decisiones del equipo ****//
//*************************************************//

describe('avisos de cita · el de 3 h no sale si cae antes de las 7:00 a. m. («Saltarlo antes de las 7:00»)', () => {
  it('la regla: hora del negocio, de 0:00 a 6:59', () => {
    assert.equal(HORA_MINIMA_RECORDATORIOS, 7);
    assert.equal(caeAntesDeLaHoraMinima(b('2026-11-05', '00:00')), true);
    assert.equal(caeAntesDeLaHoraMinima(b('2026-11-05', '05:00')), true);
    assert.equal(caeAntesDeLaHoraMinima(b('2026-11-05', '06:59')), true);
    assert.equal(caeAntesDeLaHoraMinima(b('2026-11-05', '07:00')), false);
    assert.equal(caeAntesDeLaHoraMinima(b('2026-11-05', '23:30')), false);
    // 11:30 UTC son las 6:30 en la zona del negocio: cuenta la hora del negocio, no la del servidor.
    assert.equal(caeAntesDeLaHoraMinima(new Date('2026-11-05T11:30:00Z')), true);
  });

  it('cita a las 8:00: salen el de 48 h y el de 24 h; el de 3 h (previsto a las 5:00) no sale ni a las 5:15 ni después, queda auditado una vez y la cita no se libera por «tres sin respuesta»', async () => {
    const m = await montar();
    const citaId = await m.cita(b('2026-11-05', '08:00'));
    await m.casos.procesarPendientes(m.cuentaId);
    m.reloj.ahora = b('2026-11-04', '08:15');
    await m.casos.procesarPendientes(m.cuentaId);
    for (const hora of ['05:15', '06:15', '07:15']) {
      m.reloj.ahora = b('2026-11-05', hora);
      assert.deepEqual(await m.casos.procesarPendientes(m.cuentaId), { avisados: 0, liberadas: 0, encendido: true, detenido: null }, hora);
    }
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), ['recordatorio_1', 'recordatorio_2'].map(t => `cita:${citaId}:${t}`));
    assert.deepEqual((await m.avisos(citaId)).map(a => a.tipo), ['recordatorio_1', 'recordatorio_2'], 'el omitido no deja fila');
    assert.deepEqual(await intentos(citaId), { intentos_confirmacion: 2, estado: 'propuesta' }, 'no suma intento: no llega a tres');

    const omitidos = (await auditoriaDe(pg, 'aviso_cita_omitido')).filter(a => a.recurso_id === citaId);
    assert.deepEqual(omitidos.map(a => [a.despues, a.actor_id]), [
      [{ tipo: 'recordatorio_3', motivo: 'madrugada', horaPrevista: '5:00 a. m.', horaMinima: '7:00 a. m.' }, null],
    ]);
    m.reloj.ahora = b('2026-11-05', '07:45');
    assert.equal((await m.casos.procesarPendientes(m.cuentaId)).liberadas, 0);
    assert.equal((await intentos(citaId)).estado, 'propuesta');
  });

  it('cuenta la hora prevista (3 h antes de la cita), no la de la pasada: a las 7:15 sale el de una cita de las 10:00 y no el de una de las 9:30', async () => {
    const m = await montar();
    const diez = await m.cita(b('2026-11-05', '10:00'));
    const nueveYMedia = await m.cita(b('2026-11-05', '09:30'));
    m.reloj.ahora = b('2026-11-05', '07:15');
    assert.equal(await m.casos.enviarAviso(m.cuentaId, diez, 'recordatorio_3'), true);
    assert.equal(await m.casos.enviarAviso(m.cuentaId, nueveYMedia, 'recordatorio_3'), false);
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), [`cita:${diez}:recordatorio_3`]);
    assert.deepEqual(
      (await auditoriaDe(pg, 'aviso_cita_omitido')).filter(a => a.recurso_id === nueveYMedia).map(a => a.despues.horaPrevista),
      ['6:30 a. m.'],
    );
  });
});

describe('avisos de cita · «Confirmo» frena la liberación («Con «Confirmo» no se libera»)', () => {
  async function conRespuesta(texto: string): Promise<{ m: Montaje; citaId: string }> {
    const m = await montar();
    const citaId = await m.cita(new Date(AHORA.getTime() + 30 * 3_600_000));
    await m.casos.procesarPendientes(m.cuentaId);
    const enviadoId = Number((await m.avisos(citaId))[0]!.id_externo);
    const leida: MensajesEntrantes = {
      conversacionId: 55,
      bandejaId: 4,
      identidadHash: m.hash,
      porTelefono: true,
      mensajes: [{ id: 720, en: AHORA.getTime() + minutos(10), texto, respondeA: enviadoId, respondeAExterno: null }],
    };
    assert.equal(await m.casos.registrarRespuestas(leida), 1);
    // Creada hace 49 h según el reloj de la base, que es el que usa agenda:liberar-vencidas.
    await pg.query(`UPDATE citas SET creado_en = now() - interval '49 hours' WHERE id = $1`, [citaId]);
    return { m, citaId };
  }

  it('agenda:liberar-vencidas (48 h) no libera una cita con «Confirmo»; la sigue confirmando recepción', async () => {
    const { m, citaId } = await conRespuesta('Confirmo');
    assert.deepEqual(await trabajos().liberarVencidas(m.cuentaId), { liberadas: 0 });
    assert.equal((await intentos(citaId)).estado, 'propuesta', 'el botón tampoco la confirma');
    assert.equal((await auditoriaDe(pg, 'cita_liberada_por_timeout')).filter(a => a.recurso_id === citaId).length, 0);

    const recepcion = await crearUsuario(pg, m.cuentaId, 'Recepción');
    assert.deepEqual(await m.casos.confirmar(contextoDe(m.cuentaId, recepcion), citaId, 'panel'), { confirmada: true });
    assert.equal((await intentos(citaId)).estado, 'confirmada_local');
  });

  it('con «Necesito cambiarla», agenda:liberar-vencidas libera igual que sin respuesta, a las horas que fijó el negocio', async () => {
    const { m, citaId } = await conRespuesta('Necesito cambiarla');
    // 182: con 72 h en «Reglas de la agenda», una de 49 h sigue esperando; con las 48 h de siempre, se libera.
    await pg.query(`INSERT INTO agenda_ia_ajustes (cuenta_id, horas_liberar_citas) VALUES ($1, 72)
                    ON CONFLICT (cuenta_id) DO UPDATE SET horas_liberar_citas = 72`, [m.cuentaId]);
    assert.deepEqual(await trabajos().liberarVencidas(m.cuentaId), { liberadas: 0 });
    assert.equal((await intentos(citaId)).estado, 'propuesta');
    await pg.query(`UPDATE agenda_ia_ajustes SET horas_liberar_citas = 48 WHERE cuenta_id = $1`, [m.cuentaId]);
    assert.deepEqual(await trabajos().liberarVencidas(m.cuentaId), { liberadas: 1 });
    assert.equal((await intentos(citaId)).estado, 'liberada');
    const liberacion = (await auditoriaDe(pg, 'cita_liberada_por_timeout')).filter(a => a.recurso_id === citaId);
    assert.equal(liberacion.length, 1);
    assert.equal((liberacion[0]!.despues as { motivo?: string }).motivo, 'sin confirmar en 48 h');
  });

  // «Tres sin respuesta» con «Confirmo»: «respuesta con los botones del recordatorio», primera prueba
  // (con `in_reply_to`) y la de la auditoría C-2 (sin él).
});

describe('avisos de cita · ningún recordatorio de 0:00 a 6:59 («Espera a las 7:00 a. m.»)', () => {
  it('una cita creada de noche para el día siguiente: de 0:00 a 6:59 no sale nada ni queda rastro; el de 48 h sale a las 7:15 y el de 24 h a las 8:15', async () => {
    const m = await montar();
    // Creada el martes a las 23:00 para el miércoles a las 15:00: le tocan el de 48 h y el de 24 h.
    const citaId = await m.cita(b('2026-11-04', '15:00'), { creadoEn: b('2026-11-03', '23:00') });
    for (const hora of ['00:15', '01:15', '03:15', '06:15', '06:59']) {
      m.reloj.ahora = b('2026-11-04', hora);
      assert.deepEqual(await m.casos.procesarPendientes(m.cuentaId), { avisados: 0, liberadas: 0, encendido: true, detenido: null }, hora);
    }
    m.reloj.ahora = b('2026-11-04', '03:00');
    assert.equal(await m.casos.enviarAviso(m.cuentaId, citaId, 'recordatorio_1'), false, 'tampoco uno a uno');
    assert.equal(m.mensajeria.enviados.length, 0);
    assert.deepEqual(await m.avisos(citaId), [], 'no deja fila: se vuelve a mirar a las 7:00');
    assert.equal((await auditoriaDe(pg, 'aviso_cita_omitido')).filter(a => a.recurso_id === citaId).length, 0);

    m.reloj.ahora = b('2026-11-04', '07:15');
    assert.equal((await m.casos.procesarPendientes(m.cuentaId)).avisados, 1);
    m.reloj.ahora = b('2026-11-04', '08:15');
    assert.equal((await m.casos.procesarPendientes(m.cuentaId)).avisados, 1);
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), ['recordatorio_1', 'recordatorio_2'].map(t => `cita:${citaId}:${t}`));
  });

  it('la confirmación al agendar no es un recordatorio y no tiene franja: a quien agenda a las 0:15 le llega a las 0:20', async () => {
    const m = await montar();
    m.reloj.ahora = b('2026-11-04', '00:20');
    const citaId = await m.cita(b('2026-11-05', '10:00'), { creadoEn: b('2026-11-04', '00:15') });
    assert.equal((await m.casos.procesarConfirmaciones(m.cuentaId)).confirmadas, 1);
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), [`cita:${citaId}:confirmacion`]);
  });
});

describe('avisos de cita · «Confirmo» en la cita y respuestas sin ambigüedad', () => {
  it('los eventos de avisos_agenda del contrato son los que admite la base', async () => {
    const def = (await pg.query<{ def: string }>(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'avisos_agenda_evento_check'`)).rows[0]!.def;
    assert.deepEqual([...def.matchAll(/'([a-z_]+)'::/g)].map(x => x[1]).sort(), [...EVENTOS_AVISO_AGENDA].sort());
  });

  it('confirmar() de recepción no escribe «Confirmo»: si se deshace la confirmación, las 48 h vuelven a liberar la cita (V-6)', async () => {
    const m = await montar();
    const citaId = await m.cita(new Date(AHORA.getTime() + 30 * 3_600_000));
    await m.casos.procesarPendientes(m.cuentaId);
    const recepcion = await crearUsuario(pg, m.cuentaId, 'Recepción');
    await m.casos.confirmar(contextoDe(m.cuentaId, recepcion), citaId, 'panel');
    assert.deepEqual(await respuestas(citaId), [{ tipo: 'recordatorio_1', estado: 'respondido', respuesta: null }]);
    assert.equal(await confirmoDe(citaId), null);
    // Recepción deshace la confirmación (la máquina de citas lo permite: confirmada_local → propuesta).
    await pg.query(`UPDATE citas SET estado = 'propuesta', creado_en = now() - interval '49 hours' WHERE id = $1`, [citaId]);
    assert.deepEqual(await trabajos().liberarVencidas(m.cuentaId), { liberadas: 1 });
    assert.equal((await intentos(citaId)).estado, 'liberada');
  });

  it('«Confirmo» que llega mientras corre una liberación: la sentencia que libera lo vuelve a mirar y esa cita no se libera (48 h y «tres sin respuesta»)', async () => {
    const m = await montar();
    const primera = await m.cita(new Date(AHORA.getTime() + 30 * 3_600_000));
    const segunda = await m.cita(new Date(AHORA.getTime() + 31 * 3_600_000));
    await m.casos.procesarPendientes(m.cuentaId);
    const idSegunda = Number((await m.avisos(segunda))[0]!.id_externo);
    const confirmoSegunda = botones(m, [{ id: 740, texto: 'Confirmo', respondeA: idSegunda }]);
    const db = baseConTransaccion(pg);
    const real = new Auditor(db as never);
    /** Un auditor que, tras liberar la primera, deja que el cliente de la segunda pulse «Confirmo». */
    const conBoton = (accion: string) => {
      let hecho = false;
      return {
        registrar: async (entrada: Parameters<Auditor['registrar']>[0]) => {
          await real.registrar(entrada);
          if (!hecho && entrada.accion === accion) {
            hecho = true;
            assert.equal(await m.casos.registrarRespuestas(confirmoSegunda), 1);
          }
        },
      } as unknown as Auditor;
    };

    // 1. agenda:liberar-vencidas (la primera es más antigua, va antes).
    await pg.query(`UPDATE citas SET creado_en = now() - interval '50 hours' WHERE id = $1`, [primera]);
    await pg.query(`UPDATE citas SET creado_en = now() - interval '49 hours' WHERE id = $1`, [segunda]);
    assert.deepEqual(await trabajos(conBoton('cita_liberada_por_timeout')).liberarVencidas(m.cuentaId), { liberadas: 1 });
    assert.deepEqual([(await intentos(primera)).estado, (await intentos(segunda)).estado], ['liberada', 'propuesta']);

    // 2. «Tres sin respuesta» (procesarPendientes recorre por hora de la cita: la primera va antes).
    const n = await montar();
    const a = await n.cita(new Date(AHORA.getTime() + 30 * 3_600_000));
    const c = await n.cita(new Date(AHORA.getTime() + 31 * 3_600_000));
    await n.casos.procesarPendientes(n.cuentaId);
    const idC = Number((await n.avisos(c))[0]!.id_externo);
    await pg.query(`UPDATE citas SET intentos_confirmacion = 3 WHERE id = ANY($1::uuid[])`, [[a, c]]);
    let hecho = false;
    const auditor = {
      registrar: async (entrada: Parameters<Auditor['registrar']>[0]) => {
        await real.registrar(entrada);
        if (!hecho && entrada.accion === 'cita_liberada_sin_respuesta') {
          hecho = true;
          assert.equal(await n.casos.registrarRespuestas(botones(n, [{ id: 741, texto: 'Confirmo', respondeA: idC }])), 1);
        }
      },
    } as unknown as Auditor;
    const casos = new CasosConfirmaciones(db as never, cifradorTransparente as never, auditor, n.mensajeria, ENCENDIDO, () => n.reloj.ahora);
    assert.equal((await casos.procesarPendientes(n.cuentaId)).liberadas, 1);
    assert.deepEqual([(await intentos(a)).estado, (await intentos(c)).estado], ['liberada', 'propuesta']);
  });

  it('botón sin `in_reply_to` con dos citas propuestas con recordatorio en ese teléfono: no se sabe a cuál responde y no cuenta; con una sola, sí (V-9)', async () => {
    const m = await montar();
    const una = await m.cita(new Date(AHORA.getTime() + 30 * 3_600_000));
    const otra = await m.cita(new Date(AHORA.getTime() + 40 * 3_600_000));
    await m.casos.procesarPendientes(m.cuentaId);
    assert.equal(m.mensajeria.enviados.length, 2);
    const sinCita = botones(m, [{ id: 750, texto: 'Confirmo', respondeA: null, respondeAExterno: 'wamid.RECORDATORIO' }], m.hash, 57);
    assert.equal(await m.casos.registrarRespuestas(sinCita), 0);
    for (const id of [una, otra]) {
      assert.equal(await confirmoDe(id), null);
      assert.deepEqual((await respuestas(id)).map(r => r.respuesta), [null]);
    }
    // La otra se cancela: queda una sola cita posible.
    await pg.query(`UPDATE citas SET estado = 'cancelada' WHERE id = $1`, [otra]);
    assert.equal(await m.casos.registrarRespuestas(sinCita), 1);
    assert.notEqual(await confirmoDe(una), null);
    const auditado = (await auditoriaDe(pg, 'recordatorio_cita_respondido')).filter(a => a.recurso_id === una);
    assert.deepEqual(auditado.map(a => [a.despues.respuesta, a.despues.atribucion]), [['confirma', 'unica_cita_del_telefono']]);
  });

  it('botón sin `in_reply_to`: solo cuentan recordatorios (no la confirmación) enviados antes del mensaje, de una cita propuesta y por venir, de ese teléfono (V-9)', async () => {
    const m = await montar();
    const inicio = new Date(AHORA.getTime() + 50 * 3_600_000);
    const citaId = await m.cita(inicio, { creadoEn: new Date(AHORA.getTime() - minutos(5)) });
    const sinCita = (id: number, en: Date, hash = m.hash) =>
      botones(m, [{ id, texto: 'Confirmo', respondeA: null, respondeAExterno: 'wamid.X', en }], hash, 58);

    // Solo la confirmación al agendar (sale a las 10:20).
    assert.equal((await m.casos.procesarConfirmaciones(m.cuentaId)).confirmadas, 1);
    assert.equal(await m.casos.registrarRespuestas(sinCita(760, new Date(AHORA.getTime() + minutos(10)))), 0, 'la confirmación no tiene botones');
    // El de 48 h sale a las 13:20.
    m.reloj.ahora = new Date(inicio.getTime() - 47 * 3_600_000);
    assert.equal((await m.casos.procesarPendientes(m.cuentaId)).avisados, 1);
    assert.equal(await m.casos.registrarRespuestas(sinCita(761, new Date(AHORA.getTime() + 2 * 3_600_000))), 0, 'mensaje anterior al recordatorio');
    assert.equal(await m.casos.registrarRespuestas(sinCita(762, new Date(inicio.getTime() + 3_600_000))), 0, 'la cita ya pasó');
    assert.equal(await m.casos.registrarRespuestas(sinCita(763, new Date(AHORA.getTime() + 4 * 3_600_000), 'hash-de-otra-persona')), 0, 'otro teléfono');
    await pg.query(`UPDATE citas SET estado = 'confirmada_local' WHERE id = $1`, [citaId]);
    assert.equal(await m.casos.registrarRespuestas(sinCita(764, new Date(AHORA.getTime() + 4 * 3_600_000))), 0, 'la cita ya no está propuesta');
    await pg.query(`UPDATE citas SET estado = 'propuesta' WHERE id = $1`, [citaId]);
    assert.equal(await confirmoDe(citaId), null);
    // Control: propuesta, por venir, recordatorio enviado antes del mensaje y su teléfono.
    assert.equal(await m.casos.registrarRespuestas(sinCita(765, new Date(AHORA.getTime() + 4 * 3_600_000))), 1);
    assert.deepEqual(await respuestas(citaId), [{ tipo: 'recordatorio_1', estado: 'respondido', respuesta: 'confirma' }]);
  });

  it('dos pasadas a la vez, o una justo detrás de otra, no mandan dos recordatorios seguidos a la misma cita; a la hora siguiente sale el otro (V-10)', async () => {
    const m = await montar();
    // A 20 h: le tocan el de 48 h y el de 24 h (entró tarde al sistema).
    const citaId = await m.cita(new Date(AHORA.getTime() + 20 * 3_600_000));
    let otra: Promise<unknown> | null = null;
    m.mensajeria.antes = async () => {
      if (otra) return;
      // POST /api/confirmaciones/procesar mientras el trabajo de la hora está enviando el de 48 h.
      otra = m.casos.procesarPendientes(m.cuentaId);
      await otra;
    };
    await m.casos.procesarPendientes(m.cuentaId);
    await otra;
    m.mensajeria.antes = null;
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), [`cita:${citaId}:recordatorio_1`], 'a la vez');
    await m.casos.procesarPendientes(m.cuentaId);
    assert.equal(m.mensajeria.enviados.length, 1, 'justo detrás');
    m.reloj.ahora = new Date(AHORA.getTime() + minutos(MINUTOS_ENTRE_RECORDATORIOS - 1));
    await m.casos.procesarPendientes(m.cuentaId);
    assert.equal(m.mensajeria.enviados.length, 1, `a ${MINUTOS_ENTRE_RECORDATORIOS - 1} min`);
    m.reloj.ahora = new Date(AHORA.getTime() + minutos(60));
    assert.equal((await m.casos.procesarPendientes(m.cuentaId)).avisados, 1, 'la pasada de la hora siguiente');
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), ['recordatorio_1', 'recordatorio_2'].map(t => `cita:${citaId}:${t}`));
  });

  it('un recordatorio que quedó «encolado» por una caída (hace más de 15 min) no frena los siguientes (verificación final, F-1/F-2)', async () => {
    const m = await montar();
    // A 20 h: le tocan el de 48 h y el de 24 h. El de 48 h se quedó a medias hace 2 días (el worker cayó al enviarlo).
    const citaId = await m.cita(new Date(AHORA.getTime() + 20 * 3_600_000));
    await m.pg.query(
      `INSERT INTO recordatorios_cita (id, cuenta_id, cita_id, tipo, estado, creado_en) VALUES ($1, $2, $3, 'recordatorio_1', 'encolado', now() - interval '2 days')`,
      [randomUUID(), m.cuentaId, citaId],
    );
    assert.equal((await m.casos.procesarPendientes(m.cuentaId)).avisados, 1, 'sale el de 24 h aunque el de 48 h siga «encolado»');
    assert.deepEqual(m.mensajeria.enviados.map(e => e.referencia), [`cita:${citaId}:recordatorio_2`]);
  });
});

describe('avisos de cita · trabajo programado', () => {
  it('la confirmación corre cada 5 minutos y llama a procesarConfirmaciones', async () => {
    const programados: { tipo: string; cron: string }[] = [];
    const manejadores = new Map<string, () => Promise<unknown>>();
    const colas = {
      registrar: (tipo: string, fn: () => Promise<unknown>) => manejadores.set(tipo, fn),
      programar: async (_cola: string, tipo: string, cron: string) => {
        programados.push({ tipo, cron });
      },
    };
    let llamadas = 0;
    const confirmaciones = { procesarConfirmaciones: async () => ((llamadas += 1), { confirmadas: 0, encendido: false, detenido: null }) };
    new TrabajosAgenda(colas as never, {} as never, {} as never, confirmaciones as never).onModuleInit();
    assert.ok(programados.some(p => p.tipo === TRABAJO_CONFIRMACIONES_CITA && p.cron === CRON_CONFIRMACIONES_CITA));
    assert.equal(CRON_CONFIRMACIONES_CITA, '*/5 * * * *');
    assert.ok(programados.some(p => p.tipo === 'agenda:recordatorios' && p.cron === '15 * * * *'), 'los recordatorios siguen cada hora');
    await manejadores.get(TRABAJO_CONFIRMACIONES_CITA)!();
    assert.equal(llamadas, 1);
  });
});

describe('avisos de cita · recordatorios programados de una cita (detalle de la Agenda)', () => {
  it('el enviado queda «enviado» y los demás «programado», con las horas de CRM_RECORDATORIO_HORAS', async () => {
    const m = await montar();
    const citaId = await m.cita(b('2026-11-04', '11:00'));
    await m.casos.procesarPendientes(m.cuentaId);
    const recepcion = await crearUsuario(pg, m.cuentaId, 'Recepción');
    const vista = await m.casos.recordatoriosProgramados(contextoDe(m.cuentaId, recepcion), citaId);
    assert.equal(vista.apagado, false);
    assert.deepEqual(vista.items.map(i => [i.tipo, i.horasAntes, i.estado]), [
      ['recordatorio_1', 48, 'enviado'],
      ['recordatorio_2', 24, 'programado'],
      ['recordatorio_3', 3, 'programado'],
    ]);
    const anterior = process.env.CRM_RECORDATORIO_HORAS;
    process.env.CRM_RECORDATORIO_HORAS = '24,2';
    try {
      const corta = await m.casos.recordatoriosProgramados(contextoDe(m.cuentaId, recepcion), citaId);
      assert.deepEqual(corta.items.map(i => [i.tipo, i.horasAntes, i.estado]), [
        ['recordatorio_1', 24, 'enviado'],
        ['recordatorio_2', 2, 'programado'],
      ]);
    } finally {
      if (anterior === undefined) delete process.env.CRM_RECORDATORIO_HORAS;
      else process.env.CRM_RECORDATORIO_HORAS = anterior;
    }
  });

  it('con el interruptor apagado lo dice y no programa nada', async () => {
    const m = await montar({ recordatorio: false, confirmacion: false });
    const citaId = await m.cita(b('2026-11-04', '11:00'));
    const recepcion = await crearUsuario(pg, m.cuentaId, 'Recepción');
    const vista = await m.casos.recordatoriosProgramados(contextoDe(m.cuentaId, recepcion), citaId);
    assert.equal(vista.apagado, true);
    assert.ok(vista.items.every(i => i.estado === 'omitido' && i.motivo === 'apagado'));
  });
});
