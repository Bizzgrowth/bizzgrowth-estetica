import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { INestApplication } from '@nestjs/common';
import { corsConBotonesIa } from '../src/modulos/chatwoot-botones/cors';
import {
  AVISO_LEAD_CONVERTIDO,
  AVISO_SIN_PERSONA,
  AVISO_SIN_VERIFICAR,
  CasosFichaContacto,
  celularMostrado,
  ControladorFichaContacto,
  datosPersonaDe,
  edadDe,
  ETIQUETAS_ALERTA,
  hoyEnBogota,
  INICIO_NOTA_TRASPASO,
  lineaDeTraspaso,
  numeroDeWhatsapp,
  recordatorioPromociones,
  telefonoVerificadoEnWhatsapp,
  tramoDeAntiguedad,
  valorDeAsesoria,
} from '../src/modulos/chatwoot-botones/ficha-contacto';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { CasosCrm, CELULAR_CONTACTO_INVALIDO, celularDeContacto } from '../src/modulos/crm/casos-crm';
import { CasosFichaIa } from '../src/modulos/modulo-ia/casos-ficha-ia';
import { BaseDatos } from '../src/nucleo/base-datos';
import { ControladorLeads } from '../src/modulos/http/controladores';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import { PERMISO, PUBLICO } from '../src/nucleo/decoradores';
import { ErrorConflicto, ErrorNoEncontrado } from '../src/nucleo/errores-http';
import { baseConTransaccion, contextoDe, crearCitaDirecta, crearCuenta, crearProfesional, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, diferencias, esquema, migracionesDelMigrador } from './apoyo-pglite';
import { CHAT, chatwootFalso, levantarPanel, sellador, SESION_AGENTE, SESION_OTRA_CUENTA, TOKEN_CRM, type ChatwootFalso, type ConvFalsa } from './apoyo-panel-chatwoot';

/**
 * Ficha v2 del panel «Contacto» de Chatwoot (brief y contrato confirmados por el equipo, con la
 * sección «Cambios» del contrato). Lo que se fija:
 *
 * GET `/api/chatwoot-botones/ficha`: además de lo de la v1,
 *  - `datosPersona` de un cliente completa (descifrado con el cifrador DE VERDAD), de un lead sin datos y de un
 *    contacto que no está en el CRM; celular editable con su `fuente` (LLENAR-IA-9NOV); `faltan` y `faltanObligatorios`;
 *    edad y «cumple este mes»;
 *  - `agendar`: el cupo vigente de la IA (por conversación o por la persona, nunca el de otra), con su vencimiento; la
 *    próxima cita con «Confirmo»; el último pago; el profesional preferido; el servicio;
 *  - `antiguedad` y `valor` en cada tramo (regla de la base de conocimiento) y `alertas` (etiquetas de ESA
 *    conversación, edad y atención reciente), en el orden del brief;
 *  - `resumenTraspaso.linea`.
 * PATCH `/api/chatwoot-botones/ficha/datos`:
 *  - guarda CIFRADO en las columnas del CRM (por su caso de uso);
 *  - 401, 403, 404 (apagada) y un 422 con `errores` por cada validación, sin escribir nada ni auditar;
 *  - la auditoría dice quién y qué claves, nunca los valores; sin cambios reales, no escribe ni audita;
 *  - nunca escribe en otra persona; un contacto sin ficha y un lead ya convertido no se editan;
 * un lead sin convertir SÍ («Guardarlos en el lead»): sus datos van
 *    cifrados a las columnas de la 056, sin convertirlo ni sacarlo de su pipeline, y el GET los lee de ahí;
 * el pasaporte (PA) admite letras (decisión) y se guarda en mayúscula.
 * `CasosCrm.convertirLead` lleva los datos del lead al cliente donde este no tiene los suyos (y su acompañante).
 * La 055 y la 056 se aplican dos veces sobre PGlite sin cambiar nada.
 * Datos inventados ([EJEMPLO], .invalid, +5700…).
 */

const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
const HOY = hoyEnBogota();
const MES = HOY.slice(5, 7);
const NACIMIENTO = `1990-${MES}-01`;
const EDAD = Number(HOY.slice(0, 4)) - 1990;

let pg: PGlite;
let chatwoot: ChatwootFalso;
let app: INestApplication;
let base = '';
let cuentaId = '';
let profesional = '';
let completaId = '';
let otraId = '';
let leadId = '';
const convsBase: ConvFalsa[] = [];
let siguiente = 700;

const dias = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

interface DatosPrueba {
  nombres?: string;
  primerApellido?: string;
  segundoApellido?: string | null;
  tipoDocumento?: string | null;
  documento?: string | null;
  fechaNacimiento?: string | null;
  email?: string | null;
  direccion?: string | null;
  profesionalPreferido?: string | null;
}

/** Un cliente con sus datos cifrados como los guarda el CRM. */
async function insertarCliente(telefono: string, d: DatosPrueba = {}): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado, tipo_documento, documento_cifrado,
       documento_hash, telefono_cifrado, telefono_hash, email_cifrado, fecha_nacimiento, direccion_cifrado, profesional_preferido_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      id,
      cuentaId,
      cifrador.cifrar(d.nombres ?? 'Ana'),
      cifrador.cifrar(d.primerApellido ?? 'Ejemplo'),
      cifrador.sellar(d.segundoApellido ?? null),
      d.tipoDocumento ?? null,
      cifrador.sellar(d.documento ?? null),
      d.documento ? sellador.hash(d.documento) : null,
      cifrador.cifrar(telefono),
      sellador.hash(telefono),
      cifrador.sellar(d.email ?? null),
      d.fechaNacimiento ?? null,
      cifrador.sellar(d.direccion ?? null),
      d.profesionalPreferido ?? null,
    ],
  );
  return id;
}

/** Un cliente nueva con su conversación en la bandeja de la asesora (para las pruebas que escriben). */
async function clienteNueva(d: DatosPrueba = {}, conv: Partial<ConvFalsa> = {}): Promise<{ id: string; conv: number; tel: string }> {
  const n = siguiente++;
  const tel = `+570000000${n}`;
  const id = await insertarCliente(tel, d);
  chatwoot.convs.push({ id: n, inbox_id: 4, status: 'open', telefono: tel, ...conv });
  convsBase.push({ id: n, inbox_id: 4, status: 'open', telefono: tel, ...conv });
  return { id, conv: n, tel };
}

/** Un lead sin cliente, con sus datos (056) cifrados y su conversación en la bandeja de la asesora. */
async function leadNuevo(d: DatosPrueba = {}, opciones: { estado?: string; tel?: string } = {}): Promise<{ id: string; conv: number; tel: string }> {
  const n = siguiente++;
  const tel = opciones.tel ?? `+570000000${n}`;
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, nombres_cifrado, primer_apellido_cifrado,
       segundo_apellido_cifrado, tipo_documento, documento_cifrado, fecha_nacimiento, email_cifrado, direccion_cifrado)
     VALUES ($1,$2,$3,$4,$5,'whatsapp',$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      id,
      cuentaId,
      cifrador.cifrar('Lead [EJEMPLO]'),
      cifrador.cifrar(tel),
      sellador.hash(tel),
      opciones.estado ?? 'nuevo',
      cifrador.sellar(d.nombres ?? null),
      cifrador.sellar(d.primerApellido ?? null),
      cifrador.sellar(d.segundoApellido ?? null),
      d.tipoDocumento ?? null,
      cifrador.sellar(d.documento ?? null),
      d.fechaNacimiento ?? null,
      cifrador.sellar(d.email ?? null),
      cifrador.sellar(d.direccion ?? null),
    ],
  );
  chatwoot.convs.push({ id: n, inbox_id: 4, status: 'open', telefono: tel });
  convsBase.push({ id: n, inbox_id: 4, status: 'open', telefono: tel });
  return { id, conv: n, tel };
}

const filaLead = async (id: string) =>
  (await pg.query<Record<string, unknown>>(`SELECT *, to_char(fecha_nacimiento, 'YYYY-MM-DD') AS fn FROM leads WHERE id = $1`, [id])).rows[0]!;

/** El lead en la etapa de un pipeline de leads (como el «Contact center»). */
async function enPipeline(leadId: string): Promise<void> {
  const pipeline = randomUUID();
  const etapa = randomUUID();
  await pg.query(`INSERT INTO pipelines (id, cuenta_id, nombre, equipo, tipo_persona) VALUES ($1,$2,$3,'contact_center','lead')`, [pipeline, cuentaId, `Contact center [EJEMPLO] ${pipeline.slice(0, 6)}`]);
  await pg.query(`INSERT INTO pipeline_etapas (id, pipeline_id, nombre, orden) VALUES ($1,$2,'pendiente datos',3)`, [etapa, pipeline]);
  await pg.query(`INSERT INTO pipeline_posiciones (id, pipeline_id, cuenta_id, tipo_persona, lead_id, etapa_id) VALUES ($1,$2,$3,'lead',$4,$5)`, [randomUUID(), pipeline, cuentaId, leadId, etapa]);
}
const posiciones = async (leadId: string) => Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM pipeline_posiciones WHERE lead_id = $1`, [leadId])).rows[0]!.n);

async function reserva(datos: { conv: string; estado: string; inicio: string; leadId?: string | null; clienteId?: string | null; creadoEn?: string; servicio?: string }) {
  const inicio = new Date(datos.inicio);
  await pg.query(
    `INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, chatwoot_conversacion_id, servicio, lead_id, cliente_id, idempotencia, creado_en)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,coalesce($11::timestamptz, now()))`,
    [
      randomUUID(),
      cuentaId,
      inicio.toISOString(),
      new Date(inicio.getTime() + 3_600_000).toISOString(),
      datos.estado,
      datos.conv,
      datos.servicio ?? null,
      datos.leadId ?? null,
      datos.clienteId ?? null,
      `clave-${randomUUID()}`,
      datos.creadoEn ?? null,
    ],
  );
}

const fila = async (id: string) =>
  (await pg.query<Record<string, unknown>>(`SELECT *, to_char(fecha_nacimiento, 'YYYY-MM-DD') AS fn FROM clientes WHERE id = $1`, [id])).rows[0]!;
const editadas = async () => Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM auditoria WHERE accion = 'ficha_contacto_chatwoot_editada'`)).rows[0]!.n);
const valores = (f: any): Record<string, string | null> => Object.fromEntries(f.datosPersona.campos.map((c: any) => [c.clave, c.valor]));
const campo = (f: any, clave: string) => f.datosPersona.campos.find((c: any) => c.clave === clave);

/** La fuente única del acompañante (la de la IA). Con fábrica: tsx no emite los metadatos de los decoradores. */
const proveedorFichasIa = {
  provide: CasosFichaIa,
  inject: [BaseDatos, Auditor],
  useFactory: (d: never, a: Auditor) => new CasosFichaIa(d, cifrador, a),
};

const TEL_COMPLETA = '+570000000511';
const TEL_LEAD = '+570000000512';
const TEL_OTRA = '+570000000514';
const CREADA_RESERVA = new Date(Date.now() - 2 * 3_600_000).toISOString();

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg, 300_000);
  profesional = await crearProfesional(pg, cuentaId, 'Profesional [EJEMPLO]');
  await pg.query(`INSERT INTO agenda_ia_ajustes (cuenta_id, caducidad_horas) VALUES ($1, 10)`, [cuentaId]);

  // Cliente completa: todos los datos, profesional preferido, una cita asistida hace 6 meses, una próxima
  // con «Confirmo», un abono y un cupo apartado por la IA en ESTA conversación.
  completaId = await insertarCliente(TEL_COMPLETA, {
    nombres: 'Laura',
    primerApellido: 'Ejemplo',
    segundoApellido: 'Prueba',
    tipoDocumento: 'CC',
    documento: '1000000001',
    fechaNacimiento: NACIMIENTO,
    email: 'laura@ejemplo.invalid',
    direccion: 'Calle 1 # 2-3 [EJEMPLO]',
    profesionalPreferido: profesional,
  });
  await crearCitaDirecta(pg, { cuentaId, clienteId: completaId, profesionalId: profesional, inicio: dias(-182), estado: 'asistio' });
  const proxima = await crearCitaDirecta(pg, { cuentaId, clienteId: completaId, profesionalId: profesional, inicio: dias(4), estado: 'propuesta' });
  await pg.query(`UPDATE citas SET confirmo_cliente_en = now() WHERE id = $1`, [proxima]);
  await pg.query(`INSERT INTO pagos (id, cuenta_id, cliente_id, cita_id, concepto, monto_cop, estado, motivo_rechazo, creado_en) VALUES ($1,$2,$3,$4,'Abono asesoría',50000,'rechazado', 'Comprobante ilegible [EJEMPLO]', now() - interval '1 day')`, [
    randomUUID(),
    cuentaId,
    completaId,
    proxima,
  ]);
  await pg.query(`INSERT INTO pagos (id, cuenta_id, cliente_id, cita_id, concepto, monto_cop, estado) VALUES ($1,$2,$3,$4,'Abono asesoría',75000,'pago_pendiente_validacion')`, [
    randomUUID(),
    cuentaId,
    completaId,
    proxima,
  ]);
  await reserva({ conv: '51', estado: 'apartada', inicio: dias(2), creadoEn: CREADA_RESERVA, servicio: 'membresía [EJEMPLO]' });
  // Ni una liberada de la misma conversación ni la apartada de OTRA conversación (y otra persona) son su cupo.
  await reserva({ conv: '51', estado: 'liberada', inicio: dias(1) });
  await reserva({ conv: '54', estado: 'apartada', inicio: dias(1), servicio: 'Paquete de OTRA' });

  // Otro cliente de la misma cuenta, con documento: nunca se toca ni aparece.
  otraId = await insertarCliente(TEL_OTRA, { nombres: 'Marta', primerApellido: 'Otra', tipoDocumento: 'CC', documento: '7777777777', email: 'marta@ejemplo.invalid' });

  // Un lead sin cliente y sin datos, con un cupo CONFIRMADO de la IA que se apartó en otra conversación (por lead_id).
  leadId = randomUUID();
  await pg.query(`INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado) VALUES ($1,$2,$3,$4,$5,'whatsapp','nuevo')`, [
    leadId,
    cuentaId,
    cifrador.cifrar('Sofía [EJEMPLO]'),
    cifrador.cifrar(TEL_LEAD),
    sellador.hash(TEL_LEAD),
  ]);
  await reserva({ conv: '999', estado: 'confirmada', inicio: dias(3), leadId, servicio: 'Paquete [EJEMPLO]' });

  convsBase.push(
    { id: 51, inbox_id: 4, status: 'open', telefono: TEL_COMPLETA, interes: 'membresía [EJEMPLO]' },
    { id: 52, inbox_id: 4, status: 'open', telefono: TEL_LEAD },
    { id: 54, inbox_id: 4, status: 'open', telefono: TEL_OTRA },
    { id: 59, inbox_id: 4, status: 'open', telefono: '+570000000599', nombre: 'Desconocida [EJEMPLO]' },
  );
  chatwoot = await chatwootFalso();
  ({ app, base } = await levantarPanel(pg, chatwoot, null, {}, { cifrador, proveedores: [proveedorFichasIa] }));
});

after(async () => {
  await app.close();
  await chatwoot.cerrar();
  await pg.close();
});

beforeEach(() => {
  olvidarSesionesChatwoot();
  chatwoot.peticiones.length = 0;
  chatwoot.convs = convsBase.map((c) => ({ ...c }));
});

const pedir = (conversacion: number, cabeceras: Record<string, string> = SESION_AGENTE) =>
  fetch(`${base}/api/chatwoot-botones/ficha?conversacion=${conversacion}`, { headers: cabeceras });
const ficha = async (conversacion: number) => {
  const r = await pedir(conversacion);
  assert.equal(r.status, 200);
  return (await r.json()) as any;
};
const patch = (cuerpo: unknown, cabeceras: Record<string, string> = SESION_AGENTE, url = base) =>
  fetch(`${url}/api/chatwoot-botones/ficha/datos`, { method: 'PATCH', headers: { ...cabeceras, 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });

describe('ficha v2 · GET', () => {
  it('cliente completa: los datos descifrados, sin faltantes; celular editable, de WhatsApp; edad y cumpleaños', async () => {
    const f = await ficha(51);
    assert.equal(f.persona.nombre, 'Laura Ejemplo Prueba', 'lo de la v1 sigue');
    assert.deepEqual(valores(f), {
      nombres: 'Laura',
      primer_apellido: 'Ejemplo',
      segundo_apellido: 'Prueba',
      tipo_documento: 'CC',
      documento: '1000000001',
      fecha_nacimiento: NACIMIENTO,
      celular: TEL_COMPLETA,
      correo: 'laura@ejemplo.invalid',
      direccion: 'Calle 1 # 2-3 [EJEMPLO]',
    });
    assert.equal(f.datosPersona.editable, true);
    assert.equal(f.datosPersona.aviso, null);
    assert.equal(f.datosPersona.faltan, 0);
    assert.equal(f.datosPersona.faltanObligatorios, 0);
    assert.deepEqual(f.datosPersona.campos.filter((c: any) => c.obligatorio).map((c: any) => c.clave), ['nombres', 'primer_apellido', 'tipo_documento', 'documento']);
    // LLENAR-IA-9NOV: el celular se edita (es el de contacto, 061); sin él, el de WhatsApp.
    assert.equal(campo(f, 'celular').editable, true);
    assert.equal(campo(f, 'celular').fuente, 'whatsapp');
    assert.ok(f.datosPersona.campos.every((c: any) => c.editable));
    assert.deepEqual(campo(f, 'tipo_documento').opciones, ['CC', 'CE', 'PA', 'TI']);
    assert.equal(campo(f, 'fecha_nacimiento').edad, EDAD);
    assert.equal(campo(f, 'fecha_nacimiento').cumpleMes, true);
    assert.ok(!JSON.stringify(f).includes('Marta') && !JSON.stringify(f).includes('7777777777'), 'nada de otra persona');
  });

  it('cliente completa: para agendar (cupo de la IA con su vencimiento, cita con «Confirmo», último pago, profesional, servicio)', async () => {
    const { agendar } = await ficha(51);
    assert.equal(agendar.servicio, 'membresía [EJEMPLO]');
    assert.equal(agendar.profesionalPreferido, 'Profesional [EJEMPLO]');
    assert.deepEqual(agendar.cupoIa, {
      inicio: agendar.cupoIa.inicio,
      estado: 'apartada',
      vence: new Date(Date.parse(CREADA_RESERVA) + 10 * 3_600_000).toISOString(),
      servicio: 'membresía [EJEMPLO]',
    });
    assert.ok(Date.parse(agendar.cupoIa.inicio) > Date.now() + 1.5 * 86_400_000, 'ni la liberada ni la de otra conversación, aunque sean antes');
    assert.equal(agendar.cita.tipo, 'asesoria');
    assert.equal(agendar.cita.estado, 'propuesta');
    assert.equal(agendar.cita.profesional, 'Profesional [EJEMPLO]');
    assert.equal(agendar.cita.confirmoCliente, true);
    assert.equal(agendar.pago.montoCop, 75000, 'el último pago');
    assert.equal(agendar.pago.estado, 'pago_pendiente_validacion');
  });

  it('lead sin datos: editable (sus datos van al lead), faltan los 4 obligatorios y todo menos el celular; su cupo CONFIRMADO por lead, sin vencimiento', async () => {
    const f = await ficha(52);
    assert.equal(f.persona.tipo, 'lead');
    assert.equal(f.datosPersona.editable, true);
    assert.equal(f.datosPersona.aviso, null);
    assert.equal(f.datosPersona.faltanObligatorios, 4);
    assert.equal(f.datosPersona.faltan, 8);
    assert.equal(campo(f, 'celular').valor, TEL_LEAD);
    assert.equal(campo(f, 'celular').fuente, 'whatsapp');
    assert.ok(f.datosPersona.campos.every((c: any) => c.editable === true), 'LLENAR-IA-9NOV: también el celular');
    assert.equal(campo(f, 'fecha_nacimiento').edad, null);
    assert.deepEqual(f.agendar.cupoIa, { inicio: f.agendar.cupoIa.inicio, estado: 'confirmada', vence: null, servicio: 'Paquete [EJEMPLO]' });
    assert.equal(f.agendar.servicio, 'Paquete [EJEMPLO]', 'sin interés en el CRM ni en Chatwoot, el del cupo');
    assert.equal(f.agendar.cita, null);
    assert.equal(f.agendar.pago, null);
    assert.deepEqual(f.antiguedad, { ultimaAtencion: null, tramo: null });
    assert.equal(f.agendar.valor.montoCop, 300000);
    assert.match(f.agendar.valor.texto, /cliente nueva/, 'sin historia en el CRM, cliente nueva');
    assert.deepEqual(f.alertas, []);
  });

  it('contacto que no está en el CRM: datosPersona no editable (AVISO_SIN_PERSONA) con el celular de Chatwoot', async () => {
    const f = await ficha(59);
    assert.equal(f.persona, null);
    assert.equal(f.datosPersona.editable, false);
    assert.equal(f.datosPersona.aviso, AVISO_SIN_PERSONA);
    assert.equal(campo(f, 'celular').valor, '+570000000599');
    assert.equal(campo(f, 'celular').fuente, 'whatsapp', 'el que envía Chatwoot');
    assert.equal(campo(f, 'celular').editable, false);
    assert.equal(f.agendar.cupoIa, null);
    assert.equal(f.agendar.valor.motivo, 'nueva');
  });

  it('cada tramo de antigüedad da su valor (base de conocimiento) y solo el de menos de 1 año avisa del equipo del negocio', async () => {
    const casos: [number | null, string | null, number, string][] = [
      [-182, 'menos_1', 0, 'antigua_menos_2'],
      [-548, 'menos_2', 0, 'antigua_menos_2'],
      [-913, '2_a_3', 150000, 'antigua_2_a_3'],
      [-1217, 'mas_3', 300000, 'nueva'],
      [null, null, 300000, 'nueva'],
    ];
    for (const [hace, tramo, monto, motivo] of casos) {
      const p = await clienteNueva();
      if (hace !== null) await crearCitaDirecta(pg, { cuentaId, clienteId: p.id, profesionalId: profesional, inicio: dias(hace), estado: 'asistio' });
      // Una cita a la que NO asistió más reciente no cuenta como atención.
      await crearCitaDirecta(pg, { cuentaId, clienteId: p.id, profesionalId: profesional, inicio: dias(-30), estado: 'no_asistio' });
      chatwoot.convs = convsBase.map((c) => ({ ...c }));
      const f = await ficha(p.conv);
      assert.equal(f.antiguedad.tramo, tramo, String(hace));
      assert.equal(f.antiguedad.ultimaAtencion === null, hace === null);
      assert.equal(f.agendar.valor.montoCop, monto, String(hace));
      assert.equal(f.agendar.valor.motivo, motivo, String(hace));
      assert.equal(f.alertas.some((a: any) => a.clave === 'area_negocio'), tramo === 'menos_1', String(hace));
    }
  });

  it('alertas: las etiquetas de ESA conversación, en el orden del brief', async () => {
    chatwoot.convs.find((c) => c.id === 51)!.etiquetas = ['riesgo-vital', 'ia-apagada', 'otra-cosa', 'consulta-negocio'];
    const f = await ficha(51);
    assert.deepEqual(
      f.alertas.map((a: any) => a.clave),
      ['consulta_negocio', 'area_negocio', 'ia_apagada', 'riesgo_vital'],
    );
    assert.ok(f.alertas.every((a: any) => typeof a.texto === 'string' && a.texto.length > 10));
    const sinEtiquetas = await ficha(54);
    assert.deepEqual(sinEtiquetas.alertas, [], 'las etiquetas de la 51 no son de la 54');
  });

  it('resumenTraspaso.linea: el motivo y lo que ya dio, en una línea', async () => {
    chatwoot.convs.find((c) => c.id === 51)!.mensajes = [
      {
        id: 600,
        content: `${INICIO_NOTA_TRASPASO} Por qué: el cliente pidió hablar con una persona. Lo que ya dio: servicio membresía; día jueves; hora 10:00.`,
        private: true,
        message_type: 1,
        created_at: 1_793_000_600,
        sender: { type: 'agent_bot', id: 1 },
      },
    ];
    const f = await ficha(51);
    assert.equal(f.resumenTraspaso.linea, 'El cliente pidió hablar con una persona · servicio membresía; día jueves; hora 10:00');
  });
});

describe('ficha v2 · PATCH', () => {
  it('la ruta es pública para la guardia del CRM y el CORS del panel deja pasar el PATCH desde Chatwoot', async () => {
    assert.equal(Reflect.getMetadata(PUBLICO, ControladorFichaContacto.prototype.guardarDatos), true);
    const r = await fetch(`${base}/api/chatwoot-botones/ficha/datos`, {
      method: 'OPTIONS',
      headers: { Origin: CHAT, 'Access-Control-Request-Method': 'PATCH', 'Access-Control-Request-Headers': 'content-type,x-cw-access-token' },
    });
    assert.match(r.headers.get('access-control-allow-methods') ?? '', /PATCH/);
    let opciones: any;
    corsConBotonesIa({}, CHAT)({ url: '/api/chatwoot-botones/ficha/datos' }, (_e, o) => (opciones = o));
    assert.ok(opciones.methods.includes('PATCH'));
  });

  it('guarda CIFRADO en las columnas del CRM; devuelve la ficha; la auditoría dice quién y qué claves, sin valores', async () => {
    const p = await clienteNueva({ nombres: 'Ana', primerApellido: 'Ejemplo' });
    const r = await patch({
      conversacion: p.conv,
      campos: {
        segundo_apellido: 'Gómez',
        tipo_documento: 'CC',
        documento: '1122334455',
        fecha_nacimiento: '1985-03-04',
        correo: 'Ana.Ejemplo@Ejemplo.INVALID',
        direccion: 'Carrera 7 # 8-9 [EJEMPLO]',
      },
    });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const f = (await r.json()) as any;
    assert.equal(f.activo, true);
    assert.deepEqual(valores(f), {
      nombres: 'Ana',
      primer_apellido: 'Ejemplo',
      segundo_apellido: 'Gómez',
      tipo_documento: 'CC',
      documento: '1122334455',
      fecha_nacimiento: '1985-03-04',
      celular: p.tel,
      correo: 'ana.ejemplo@ejemplo.invalid',
      direccion: 'Carrera 7 # 8-9 [EJEMPLO]',
    });
    assert.equal(f.datosPersona.faltan, 0);
    assert.equal(campo(f, 'fecha_nacimiento').edad, edadDe('1985-03-04', HOY), 'recalculada');

    const guardada = await fila(p.id);
    const cifradas: [string, string][] = [
      ['segundo_apellido_cifrado', 'Gómez'],
      ['documento_cifrado', '1122334455'],
      ['email_cifrado', 'ana.ejemplo@ejemplo.invalid'],
      ['direccion_cifrado', 'Carrera 7 # 8-9 [EJEMPLO]'],
    ];
    for (const [columna, plano] of cifradas) {
      const sobre = String(guardada[columna]);
      assert.match(sobre, /^v1\./, `${columna} cifrada`);
      assert.equal(cifrador.descifrar(sobre), plano, columna);
    }
    assert.equal(guardada['tipo_documento'], 'CC');
    assert.equal(guardada['fn'], '1985-03-04');
    assert.equal(guardada['documento_hash'], sellador.hash('1122334455'), 'el hash de búsqueda del CRM, como al editar en el panel');
    const { documento_hash: _hash, ...sinHash } = guardada;
    const crudo = JSON.stringify(sinHash);
    for (const plano of ['1122334455', 'Gómez', 'Carrera', 'ana.ejemplo']) assert.ok(!crudo.includes(plano), `${plano} no queda en claro`);

    const auditoria = await pg.query<{ accion: string; actor_id: string | null; recurso_id: string; despues: any; solicitud_id: string }>(
      `SELECT accion, actor_id, recurso_id, despues, solicitud_id FROM auditoria WHERE recurso_id = $1 AND accion IN ('ficha_contacto_chatwoot_editada', 'cliente_actualizado') ORDER BY ocurrido_en`,
      [p.id],
    );
    const editada = auditoria.rows.find((a) => a.accion === 'ficha_contacto_chatwoot_editada')!;
    assert.equal(editada.actor_id, null);
    assert.equal(editada.despues.chatwootConversacionId, p.conv);
    assert.equal(editada.despues.chatwootUsuarioId, 9, 'quién: el usuario de Chatwoot');
    assert.deepEqual(
      [...editada.despues.claves].sort(),
      ['correo', 'direccion', 'documento', 'fecha_nacimiento', 'segundo_apellido', 'tipo_documento'],
    );
    const crm = auditoria.rows.find((a) => a.accion === 'cliente_actualizado')!;
    assert.equal(crm.solicitud_id, editada.solicitud_id, 'el caso de uso del CRM, con la misma solicitud');
    const textoAuditoria = JSON.stringify(auditoria.rows);
    for (const plano of ['1122334455', 'Gómez', 'Carrera', 'ejemplo.invalid', '1985-03-04']) assert.ok(!textoAuditoria.includes(plano), `la auditoría no lleva ${plano}`);

    // Lo mismo otra vez: nada cambia, nada se escribe ni se audita.
    const antes = await editadas();
    const otra = await patch({ conversacion: p.conv, campos: { documento: '1122334455', correo: 'ana.ejemplo@ejemplo.invalid' } });
    assert.equal(otra.status, 200);
    assert.equal(await editadas(), antes);
    assert.deepEqual(await fila(p.id), guardada);
  });

  it('tipo y número van juntos: con solo el número se queda el tipo que ya tenía; un opcional con null se borra', async () => {
    const p = await clienteNueva({ tipoDocumento: 'CE', documento: '123456', direccion: 'Calle vieja 1 [EJEMPLO]' });
    const r = await patch({ conversacion: p.conv, campos: { documento: '654321', direccion: null } });
    assert.equal(r.status, 200);
    const guardada = await fila(p.id);
    assert.equal(guardada['tipo_documento'], 'CE');
    assert.equal(cifrador.descifrar(String(guardada['documento_cifrado'])), '654321');
    assert.equal(guardada['direccion_cifrado'], null);
  });

  it('nunca escribe en otra persona: la persona sale de la conversación, no del cuerpo', async () => {
    const p = await clienteNueva();
    const otraAntes = await fila(otraId);
    const r = await patch({ conversacion: p.conv, clienteId: otraId, persona: { id: otraId }, campos: { correo: 'nuevo@ejemplo.invalid' } });
    assert.equal(r.status, 200);
    assert.equal(cifrador.descifrar(String((await fila(p.id))['email_cifrado'])), 'nuevo@ejemplo.invalid');
    assert.deepEqual(await fila(otraId), otraAntes);
  });

  it('401 sin sesión o de otra cuenta; 403 si Chatwoot no le deja ver la conversación; 404 con la ficha apagada; nada se escribe', async () => {
    const p = await clienteNueva();
    chatwoot.convs.push({ id: 77, inbox_id: 5, status: 'open', telefono: p.tel });
    const antes = await fila(p.id);
    const cuerpo = { conversacion: p.conv, campos: { correo: 'x@ejemplo.invalid' } };
    assert.equal((await patch(cuerpo, {})).status, 401);
    assert.equal((await patch(cuerpo, SESION_OTRA_CUENTA)).status, 401);
    assert.equal((await patch({ ...cuerpo, conversacion: 77 })).status, 403);
    const apagada = await levantarPanel(pg, chatwoot, null, { ficha: false }, { cifrador });
    try {
      assert.equal((await patch(cuerpo, SESION_AGENTE, apagada.base)).status, 404);
    } finally {
      await apagada.app.close();
    }
    assert.deepEqual(await fila(p.id), antes);
  });

  it('un contacto sin ficha y un lead ya convertido: no editables, 422 con el aviso; no se crea nada', async () => {
    const clientes = Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM clientes`)).rows[0]!.n);
    const nadie = await patch({ conversacion: 59, campos: { nombres: 'Sofía' } });
    assert.equal(nadie.status, 422);
    assert.equal(((await nadie.json()) as any).errores.general, AVISO_SIN_PERSONA);
    const convertido = await leadNuevo({}, { estado: 'convertido' });
    const f = await ficha(convertido.conv);
    assert.equal(f.datosPersona.editable, false);
    assert.equal(f.datosPersona.aviso, AVISO_LEAD_CONVERTIDO);
    const r = await patch({ conversacion: convertido.conv, campos: { nombres: 'Sofía' } });
    assert.equal(r.status, 422);
    assert.equal(((await r.json()) as any).errores.general, AVISO_LEAD_CONVERTIDO);
    assert.equal((await filaLead(convertido.id))['nombres_cifrado'], null);
    assert.equal(Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM clientes`)).rows[0]!.n), clientes);
  });

  it('lead sin convertir: guarda CIFRADO en el lead (056), sin convertirlo ni sacarlo de su pipeline; el GET lo lee de ahí; la auditoría dice lead y claves', async () => {
    const l = await leadNuevo();
    await enPipeline(l.id);
    const clientes = Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM clientes`)).rows[0]!.n);
    const r = await patch({
      conversacion: l.conv,
      campos: {
        nombres: 'Sofía',
        primer_apellido: 'Ejemplo',
        segundo_apellido: 'Ruiz',
        tipo_documento: 'PA',
        documento: 'ab123456',
        fecha_nacimiento: '1992-05-06',
        correo: 'Sofia@Ejemplo.INVALID',
        direccion: 'Calle 9 # 9-9 [EJEMPLO]',
      },
    });
    assert.equal(r.status, 200);
    const esperado = {
      nombres: 'Sofía',
      primer_apellido: 'Ejemplo',
      segundo_apellido: 'Ruiz',
      tipo_documento: 'PA',
      documento: 'AB123456',
      fecha_nacimiento: '1992-05-06',
      celular: l.tel,
      correo: 'sofia@ejemplo.invalid',
      direccion: 'Calle 9 # 9-9 [EJEMPLO]',
    };
    const f = (await r.json()) as any;
    assert.equal(f.persona.tipo, 'lead');
    assert.equal(f.persona.nombre, 'Lead [EJEMPLO]', 'el nombre con que llegó no cambia');
    assert.deepEqual(valores(f), esperado);
    assert.equal(f.datosPersona.faltan, 0);
    assert.deepEqual(valores(await ficha(l.conv)), esperado, 'el GET los lee del lead');

    const guardado = await filaLead(l.id);
    const cifradas: [string, string][] = [
      ['nombres_cifrado', 'Sofía'],
      ['primer_apellido_cifrado', 'Ejemplo'],
      ['segundo_apellido_cifrado', 'Ruiz'],
      ['documento_cifrado', 'AB123456'],
      ['email_cifrado', 'sofia@ejemplo.invalid'],
      ['direccion_cifrado', 'Calle 9 # 9-9 [EJEMPLO]'],
    ];
    for (const [columna, plano] of cifradas) {
      assert.match(String(guardado[columna]), /^v1\./, `${columna} cifrada`);
      assert.equal(cifrador.descifrar(String(guardado[columna])), plano, columna);
    }
    assert.equal(guardado['tipo_documento'], 'PA');
    assert.equal(guardado['fn'], '1992-05-06');
    const crudo = JSON.stringify(guardado);
    for (const plano of ['Sofía', 'AB123456', 'Ruiz', 'Calle 9', 'sofia@']) assert.ok(!crudo.includes(plano), `${plano} no queda en claro`);
    assert.equal(guardado['estado'], 'nuevo', 'no se convierte');
    assert.equal(guardado['cliente_id'], null);
    assert.equal(await posiciones(l.id), 1, 'sigue en su pipeline de leads');
    assert.equal(Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM clientes`)).rows[0]!.n), clientes, 'no crea cliente');

    const editada = (await pg.query<{ recurso: string; actor_id: string | null; despues: any }>(
      `SELECT recurso, actor_id, despues FROM auditoria WHERE accion = 'ficha_contacto_chatwoot_editada' AND recurso_id = $1`,
      [l.id],
    )).rows;
    assert.equal(editada.length, 1);
    assert.equal(editada[0]!.recurso, 'lead');
    assert.equal(editada[0]!.actor_id, null);
    assert.equal(editada[0]!.despues.chatwootUsuarioId, 9);
    assert.deepEqual([...editada[0]!.despues.claves].sort(), Object.keys(esperado).filter((k) => k !== 'celular').sort());
    const textoAuditoria = JSON.stringify(editada);
    for (const plano of ['Sofía', 'AB123456', '3344556677', 'Marta', 'ejemplo.invalid']) assert.ok(!textoAuditoria.includes(plano), `la auditoría no lleva ${plano}`);

    // Lo mismo otra vez: nada cambia ni se audita.
    const otra = await patch({ conversacion: l.conv, campos: { documento: 'AB123456', correo: 'sofia@ejemplo.invalid' } });
    assert.equal(otra.status, 200);
    assert.deepEqual(await filaLead(l.id), guardado);
  });

  it('pasaporte (PA) con letras: el CRM lo guarda en mayúscula en la ficha del cliente; CC sigue solo con dígitos', async () => {
    const p = await clienteNueva();
    const r = await patch({ conversacion: p.conv, campos: { tipo_documento: 'PA', documento: 'x9y8z7' } });
    assert.equal(r.status, 200);
    assert.equal(cifrador.descifrar(String((await fila(p.id))['documento_cifrado'])), 'X9Y8Z7');
    assert.equal((await fila(p.id))['documento_hash'], sellador.hash('X9Y8Z7'));
    const cc = await patch({ conversacion: p.conv, campos: { tipo_documento: 'CC', documento: 'x9y8z7' } });
    assert.equal(cc.status, 422);
    assert.match(((await cc.json()) as any).errores.documento, /^Solo dígitos/);
  });

  it('422 con `errores` por clave, en español, por cada validación, en un cliente y en un lead; nada se escribe ni se audita', async () => {
    for (const sujeto of ['cliente', 'lead'] as const) {
    const p = sujeto === 'cliente' ? await clienteNueva({ tipoDocumento: 'CC', documento: '1234567890' }) : await leadNuevo({ tipoDocumento: 'CC', documento: '1234567890' });
    const leer = sujeto === 'cliente' ? fila : filaLead;
    const antes = await leer(p.id);
    const auditadas = await editadas();
    const casos: [Record<string, unknown>, string, RegExp][] = [
      [{ documento: 'ABC123' }, 'documento', /^Solo dígitos, entre 6 y 10/],
      [{ documento: '12345' }, 'documento', /^Solo dígitos, entre 6 y 10/],
      [{ tipo_documento: 'XX' }, 'tipo_documento', /^Valor no permitido\. Usa: CC, CE, PA, TI/],
      [{ correo: 'no-es-correo' }, 'correo', /^Correo no válido/],
      [{ fecha_nacimiento: '2026-02-30' }, 'fecha_nacimiento', /^Fecha real/],
      [{ fecha_nacimiento: '2999-01-01' }, 'fecha_nacimiento', /^Fecha real, entre 1900 y hoy/],
      [{ fecha_nacimiento: '04/03/1985' }, 'fecha_nacimiento', /AAAA-MM-DD/],
      [{ nombres: 'A' }, 'nombres', /^Entre 2 y 80 caracteres/],
      [{ primer_apellido: 'x'.repeat(81) }, 'primer_apellido', /^Entre 2 y 80 caracteres/],
      [{ direccion: 'abc' }, 'direccion', /^Entre 4 y 300 caracteres/],
      [{ nombres: null }, 'nombres', /^Es obligatorio\.$/],
      [{ documento: '' }, 'documento', /^Es obligatorio\.$/],
      // LLENAR-IA-9NOV: el celular se edita, pero solo un número (nunca un usuario).
      [{ celular: 'chatwoot:1887' }, 'celular', /^Celular no válido/],
      [{ celular: '300 123' }, 'celular', /^Celular no válido/],
      [{ sexo: 'femenino' }, 'sexo', /^Ese dato no se puede cambiar desde la ficha/],
      [{ correo: 123 }, 'correo', /^Debe ser texto/],
      [{}, 'general', /ningún dato/],
      [{ documento: '7777777777' }, 'documento', /otra ficha del CRM/],
      [{ tipo_documento: 'PA', documento: 'AB 12' }, 'documento', /^Pasaporte: letras y números, entre 5 y 20/],
      [{ tipo_documento: 'PA', documento: 'A'.repeat(21) }, 'documento', /^Pasaporte/],
    ];
    for (const [campos, clave, mensaje] of casos) {
      const r = await patch({ conversacion: p.conv, campos });
      const cuerpo = (await r.json()) as any;
      assert.equal(r.status, 422, `${sujeto} ${JSON.stringify(campos)}`);
      assert.equal(cuerpo.codigo, 'validacion');
      assert.match(cuerpo.errores?.[clave] ?? '', mensaje, `${JSON.stringify(campos)} → ${JSON.stringify(cuerpo.errores)}`);
      assert.ok(cuerpo.detalles.some((d: any) => d.campo === clave), 'también en el formato de siempre del CRM');
    }
    const varios = (await (await patch({ conversacion: p.conv, campos: { correo: 'x', documento: '1', direccion: 'abc' } })).json()) as any;
    assert.deepEqual(Object.keys(varios.errores).sort(), ['correo', 'direccion', 'documento'], 'todos los errores a la vez');
    assert.deepEqual(await leer(p.id), antes, `${sujeto}: nada se escribió`);
    assert.equal(await editadas(), auditadas, `${sujeto}: nada se auditó`);
    }
  });
});

describe('ficha v2 · piezas', () => {
  it('tramoDeAntiguedad: umbral de recurrencia, 2 y 3 años', () => {
    const ahora = new Date('2026-10-15T15:00:00Z');
    const hace = (meses: number, dias = 0) => {
      const d = new Date(ahora);
      d.setUTCMonth(d.getUTCMonth() - meses);
      d.setUTCDate(d.getUTCDate() + dias);
      return d;
    };
    assert.equal(tramoDeAntiguedad(null, ahora, 12), null);
    assert.equal(tramoDeAntiguedad(hace(12, 1), ahora, 12), 'menos_1');
    assert.equal(tramoDeAntiguedad(hace(12), ahora, 12), 'menos_2', 'el día que cumple el año ya no es «menos de 1»');
    assert.equal(tramoDeAntiguedad(hace(6), ahora, 6), 'menos_2', 'el primer tramo es el umbral de la cuenta');
    assert.equal(tramoDeAntiguedad(hace(24, 1), ahora, 12), 'menos_2');
    assert.equal(tramoDeAntiguedad(hace(24), ahora, 12), '2_a_3');
    assert.equal(tramoDeAntiguedad(hace(36), ahora, 12), '2_a_3', 'a los 3 años justos, todavía 50 %');
    assert.equal(tramoDeAntiguedad(hace(36, -1), ahora, 12), 'mas_3');
    // Fin de mes: 31-ago + 2 meses es, no (como en SQL).
    assert.equal(tramoDeAntiguedad(new Date('2026-08-31T15:00:00Z'), new Date('2026-10-31T15:00:00Z'), 2), 'menos_2');
    assert.equal(tramoDeAntiguedad(new Date('2026-08-31T15:00:00Z'), new Date('2026-10-31T14:59:00Z'), 2), 'menos_1');
  });

  it('valorDeAsesoria: 300.000 nueva, gratis con menos de 2 años, 50 % entre 2 y 3, completo después; sin monto, null', () => {
    assert.deepEqual(valorDeAsesoria(null, 300000, 12)?.montoCop, 300000);
    assert.equal(valorDeAsesoria('menos_1', 300000, 12)?.montoCop, 0);
    assert.match(valorDeAsesoria('menos_1', 300000, 12)!.texto, /equipo del negocio/);
    assert.equal(valorDeAsesoria('menos_2', 300000, 12)?.montoCop, 0);
    assert.deepEqual(valorDeAsesoria('2_a_3', 300000, 12), { montoCop: 150000, motivo: 'antigua_2_a_3', texto: '$150.000 (50 %): la atendieron hace 2 a 3 años; podría abonarse al servicio.' });
    assert.match(valorDeAsesoria(null, 300000, 12)!.texto, /^\$300\.000 \(cliente nueva\)\./, 'el monto con «$» al comienzo: la ficha lo quita para no repetirlo');
    assert.match(valorDeAsesoria('mas_3', 300000, 12)!.texto, /^\$300\.000: /);
    assert.equal(valorDeAsesoria('mas_3', 300000, 12)?.motivo, 'nueva');
    assert.equal(valorDeAsesoria(null, 0, 12), null, 'sin costo configurado en el CRM no se inventa');
  });

  it('edadDe y datosPersonaDe: la edad cambia el día del cumpleaños; las cuentas de faltantes', () => {
    assert.equal(edadDe('2000-11-01', '2026-10-31'), 25);
    assert.equal(edadDe('2000-10-31', '2026-10-31'), 26);
    const vacio = { nombres: 'Ana', primer_apellido: null, segundo_apellido: null, tipo_documento: null, documento: null, fecha_nacimiento: '2000-10-02', celular: '+570000000001', correo: null, direccion: null };
    const d = datosPersonaDe(vacio, true, 'aviso', '2026-10-31');
    assert.equal(d.faltanObligatorios, 3);
    assert.equal(d.faltan, 6);
    assert.equal(d.aviso, null, 'editable: sin aviso');
    assert.equal(d.campos.find((c) => c.clave === 'fecha_nacimiento')!.cumpleMes, true);
    assert.equal(datosPersonaDe(vacio, false, 'aviso', '2026-10-31').aviso, 'aviso');
  });

  it('lineaDeTraspaso: motivo corto y lo que ya dio, del texto del agente o de su resumen de agenda', () => {
    assert.equal(
      lineaDeTraspaso(`${INICIO_NOTA_TRASPASO} Por qué: quiere agendar una asesoría: el agente le pide el día y la hora. Lo que ya dio: interés paquete; día viernes.`),
      'Quiere agendar una asesoría · interés paquete; día viernes',
    );
    assert.equal(
      lineaDeTraspaso(
        `${INICIO_NOTA_TRASPASO} Por qué: ya dio el día y la hora que prefiere para su asesoría (y el servicio o el nombre, si los dijo). Confirmarle.\nResumen del agente: Pidió agendar su asesoría. Servicio: membresía. Día: jueves 5 de nov. Hora: 10:00 a. m. Si su nombre no aparece en la conversación, pedírselo.`,
      ),
      'Ya dio el día y la hora que prefiere para su asesoría · servicio membresía; día jueves 5 de nov; hora 10:00 a. m.',
    );
    assert.equal(
      lineaDeTraspaso(`${INICIO_NOTA_TRASPASO} Por qué: URGENTE: el mensaje habla de que ella u otra persona se quite la vida. Escribirle ya.`),
      'URGENTE: El mensaje habla de que ella u otra persona se quite la vida',
    );
    assert.equal(lineaDeTraspaso(`${INICIO_NOTA_TRASPASO}`), null);
    assert.equal(lineaDeTraspaso(`${INICIO_NOTA_TRASPASO} Por qué: x.\nResumen del agente: Servicio: sin decir. Día: sin entender. Hora: sin decir.`), 'X');
  });

  it('el agente sigue usando las etiquetas de las alertas (paridad con agente-ia/src/turnos/decidir.ts)', () => {
    const decidir = readFileSync(join(__dirname, '..', '..', 'agente-ia', 'src', 'turnos', 'decidir.ts'), 'utf8');
    for (const etiqueta of [ETIQUETAS_ALERTA.negocio, ETIQUETAS_ALERTA.riesgoVital]) assert.ok(decidir.includes(`'${etiqueta}'`), etiqueta);
    assert.ok(decidir.includes(`ETIQUETA_IA_APAGADA = '${ETIQUETAS_ALERTA.iaApagada}'`));
  });
});

describe('ficha v2 · migración 055', () => {

});

describe('ficha v2 · al convertir el lead (CasosCrm.convertirLead)', () => {
  const casos = () => {
    const db = baseConTransaccion(pg);
    return new CasosCrm(db as never, cifrador as never, sellador as never, new Auditor(db as never));
  };
  const contexto = async () => contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]'));
  const completo = {
    nombres: 'Sofía',
    primerApellido: 'Ejemplo',
    segundoApellido: 'Ruiz',
    tipoDocumento: 'CC',
    documento: '4455667788',
    fechaNacimiento: '1992-05-06',
    email: 'sofia.lead@ejemplo.invalid',
    direccion: 'Calle del lead 1 [EJEMPLO]',
  };

  it('los datos del lead pasan al cliente nuevo donde la conversión no trae los suyos; lo que se escribe al convertir manda', async () => {
    const l = await leadNuevo(completo, { tel: '+573000000801' });
    await enPipeline(l.id);
    const vista = await casos().convertirLead(await contexto(), l.id, { nombres: 'Sofi', primerApellido: 'Ejemplo', email: 'escrita@ejemplo.invalid' });
    assert.equal(vista.nombres, 'Sofi', 'lo escrito al convertir manda');
    assert.equal(vista.email, 'escrita@ejemplo.invalid', 'lo escrito al convertir manda');
    assert.equal(vista.segundoApellido, 'Ruiz');
    assert.equal(vista.tipoDocumento, 'CC');
    assert.equal(vista.documento, '4455667788');
    assert.equal(vista.fechaNacimiento, '1992-05-06');
    assert.equal(vista.direccion, 'Calle del lead 1 [EJEMPLO]');
    const p = await fila(vista.id);
    assert.equal(p['documento_hash'], sellador.hash('4455667788'), 'con su hash de búsqueda (único por cuenta)');
    const lead = await filaLead(l.id);
    assert.equal(lead['estado'], 'convertido');
    assert.equal(await posiciones(l.id), 0, 'sale de su pipeline al convertirse, como siempre (v-07)');

    // Con documento al convertir, el del lead no lo pisa.
    const otro = await leadNuevo({ ...completo, documento: '5566778899' }, { tel: '+573000000802' });
    const conDocumento = await casos().convertirLead(await contexto(), otro.id, { nombres: 'Ana', primerApellido: 'Ejemplo', tipoDocumento: 'CE', documento: '111222' });
    assert.equal(conDocumento.tipoDocumento, 'CE');
    assert.equal(conDocumento.documento, '111222');
    assert.equal((await fila(conDocumento.id))['documento_hash'], sellador.hash('111222'));
  });

  it('con un cliente que ya tenía ese teléfono: solo rellena lo que le falta', async () => {
    const tel = '+573000000803';
    const clienteId = await insertarCliente(tel, { nombres: 'Cliente', primerApellido: 'Previa', email: 'ya@ejemplo.invalid' });
    const l = await leadNuevo({ ...completo, documento: '6677889900' }, { tel });
    const vista = await casos().convertirLead(await contexto(), l.id, { nombres: 'Otra', primerApellido: 'Cosa' });
    assert.equal(vista.id, clienteId);
    assert.equal(vista.nombres, 'Cliente', 'nombres y apellido nunca faltan en un cliente');
    assert.equal(vista.email, 'ya@ejemplo.invalid', 'el que ya tenía');
    assert.equal(vista.documento, '6677889900', 'no tenía: el del lead');
    assert.equal(vista.segundoApellido, 'Ruiz');
  });

  it('el documento del lead ya es de otro cliente: no se convierte (409) y nada cambia', async () => {
    const l = await leadNuevo({ ...completo, documento: '7777777777' }, { tel: '+573000000804' });
    const clientes = Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM clientes`)).rows[0]!.n);
    await assert.rejects(casos().convertirLead(await contexto(), l.id, { nombres: 'Sofía', primerApellido: 'Ejemplo' }), ErrorConflicto);
    assert.equal(Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM clientes`)).rows[0]!.n), clientes);
    const lead = await filaLead(l.id);
    assert.equal(lead['estado'], 'nuevo');
    assert.equal(lead['cliente_id'], null);
  });

  it('un lead sin datos de la 056 se convierte como siempre', async () => {
    const l = await leadNuevo({}, { tel: '+573000000805' });
    const vista = await casos().convertirLead(await contexto(), l.id, { nombres: 'Lina', primerApellido: 'Ejemplo' });
    assert.equal(vista.documento, null);
    assert.equal(vista.email, null);
  });
});

describe('ficha v2 · migración 056', () => {

});

describe('ficha v2 · auditoría independiente (F2-2, F2-7, F2-8, F2-9, F2-12)', () => {
  const digitos = (tel: string) => tel.replace(/^\+/, '');
  const WA = 'Channel::Whatsapp';

  it('F2-2: el teléfono del contacto cambiado a mano (≠ wa_id de su WhatsApp en ESA bandeja): ni datos del CRM ni PATCH', async () => {
    const antes = await fila(completaId);
    const editadasAntes = await editadas();
    const casos: [string, Partial<ConvFalsa>][] = [
      ['otro wa_id', { contactInboxes: [{ source_id: '570000000998', inbox: { id: 4, channel_type: WA } }] }],
      ['su wa_id, pero en otra bandeja', { contactInboxes: [{ source_id: digitos(TEL_COMPLETA), inbox: { id: 5, channel_type: WA } }] }],
      ['bandeja que no es de WhatsApp', { contactInboxes: [{ source_id: digitos(TEL_COMPLETA), inbox: { id: 4, channel_type: 'Channel::Api' } }] }],
      ['sin contact_inboxes', { contactInboxes: [] }],
      ['Chatwoot falla al leer el contacto', { contactoResponde: 500 }],
      ['Chatwoot no le deja ver el contacto', { contactoResponde: 404 }],
    ];
    let id = 900;
    for (const [nombre, extra] of casos) {
      const conv = ++id;
      chatwoot.convs.push({ id: conv, inbox_id: 4, status: 'open', telefono: TEL_COMPLETA, ...extra });
      const f = await ficha(conv);
      assert.equal(f.persona, null, nombre);
      assert.equal(f.datosPersona.editable, false, nombre);
      assert.equal(f.datosPersona.aviso, AVISO_SIN_VERIFICAR, nombre);
      assert.equal(f.autorizacionComercial, 'sin_registro', `${nombre}: sin hash, nada por el teléfono`);
      assert.deepEqual(f.citas, { proxima: null, lista: [] }, nombre);
      const todo = JSON.stringify(f);
      for (const dato of ['Laura', '1000000001', 'Pedro', 'laura@ejemplo.invalid', 'Calle 1']) assert.ok(!todo.includes(dato), `${nombre}: no se ve ${dato}`);
      const r = await patch({ conversacion: conv, campos: { correo: 'intrusa@ejemplo.invalid' } });
      assert.equal(r.status, 422, nombre);
      assert.equal(((await r.json()) as any).errores.general, AVISO_SIN_VERIFICAR, nombre);
    }
    assert.deepEqual(await fila(completaId), antes, 'la ficha del cliente no cambió');
    assert.equal(await editadas(), editadasAntes);
  });

  it('F2-2: se comprueba con la sesión de quien mira; vale el wa_id aunque el contacto tenga también un BSUID; sin teléfono no hace falta', async () => {
    chatwoot.convs.push({
      id: 910,
      inbox_id: 4,
      status: 'open',
      telefono: TEL_COMPLETA,
      contactInboxes: [
        { source_id: 'CO.1234567890123456', inbox: { id: 4, channel_type: WA } },
        { source_id: digitos(TEL_COMPLETA), inbox: { id: 4, channel_type: WA } },
      ],
    });
    const f = await ficha(910);
    assert.equal(f.persona.tipo, 'cliente');
    assert.equal(f.datosPersona.editable, true);
    assert.ok(chatwoot.peticiones.includes('GET /api/v1/accounts/1/contacts/5910?include_contact_inboxes=true'));
    assert.equal(chatwoot.peticiones.filter((p) => p.includes('/contacts/')).length, 1);

    // Sin teléfono, la identidad es el id del contacto (el agente no lo cambia): no pregunta y la encuentra.
    const sinTel = randomUUID();
    await pg.query(`INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado) VALUES ($1,$2,$3,$4,$5,'whatsapp','nuevo')`, [
      sinTel,
      cuentaId,
      cifrador.cifrar('Sin teléfono [EJEMPLO]'),
      cifrador.cifrar('chatwoot:5911'),
      sellador.hash('chatwoot:5911'),
    ]);
    chatwoot.peticiones.length = 0;
    chatwoot.convs.push({ id: 911, inbox_id: 4, status: 'open', telefono: null });
    const g = await ficha(911);
    assert.equal(g.persona.tipo, 'lead');
    assert.equal(chatwoot.peticiones.filter((p) => p.includes('/contacts/')).length, 0);
  });

  it('F2-2 (pieza): telefonoVerificadoEnWhatsapp', () => {
    const contacto = (extra: Record<string, unknown> = {}) => ({
      id: 7,
      phone_number: '+573001112233',
      contact_inboxes: [{ source_id: '573001112233', inbox: { id: 4, channel_type: WA } }],
      ...extra,
    });
    assert.equal(telefonoVerificadoEnWhatsapp(contacto(), 7, '+573001112233', 4), true);
    assert.equal(telefonoVerificadoEnWhatsapp(contacto(), 8, '+573001112233', 4), false, 'otro contacto');
    assert.equal(telefonoVerificadoEnWhatsapp(contacto(), 7, '+573001112244', 4), false, 'el teléfono de la conversación no es el del contacto leído');
    assert.equal(telefonoVerificadoEnWhatsapp(contacto(), 7, '+573001112233', 5), false, 'otra bandeja');
    assert.equal(telefonoVerificadoEnWhatsapp(contacto({ contact_inboxes: [{ source_id: '573001112233', inbox: { id: 4, channel_type: 'Channel::Api' } }] }), 7, '+573001112233', 4), false);
    assert.equal(telefonoVerificadoEnWhatsapp(contacto({ contact_inboxes: [{ source_id: '573009999999', inbox: { id: 4, channel_type: WA } }] }), 7, '+573001112233', 4), false);
    assert.equal(telefonoVerificadoEnWhatsapp(contacto({ contact_inboxes: undefined }), 7, '+573001112233', 4), false);
  });

  it('F2-9: el PATCH al lead escribe solo las columnas que cambiaron (otro PATCH a la vez sobre otra clave no se pierde)', async () => {
    const l = await leadNuevo({ email: 'vieja@ejemplo.invalid' });
    const base = baseConTransaccion(pg);
    let interpuesto = false;
    const sentencias: string[] = [];
    const db = {
      ...base,
      query: async (texto: string, params?: unknown[]) => {
        if (texto.startsWith('UPDATE leads SET') && !interpuesto) {
          interpuesto = true;
          sentencias.push(texto);
          // Otro PATCH (u otra asesora) cambia el correo entre la lectura y esta escritura.
          await pg.query(`UPDATE leads SET email_cifrado = $1 WHERE id = $2`, [cifrador.cifrar('concurrente@ejemplo.invalid'), l.id]);
        }
        return base.query(texto, params);
      },
    };
    const auditor = new Auditor(base as never);
    const casos = new CasosFichaContacto(
      { cuenta: { baseUrl: chatwoot.url, accountId: '1', token: TOKEN_CRM }, iaContinua: false, ficha: true },
      db as never,
      cifrador,
      sellador,
      auditor,
      new CasosCrm(base as never, cifrador as never, sellador as never, auditor),
    );
    await casos.guardarDatos({ 'x-cw-access-token': 'tok-agente', 'x-cw-client': 'cli-b', 'x-cw-uid': 'asesora@ejemplo.invalid' }, { conversacion: l.conv, campos: { nombres: 'Sofía' } });
    const guardado = await filaLead(l.id);
    assert.equal(cifrador.descifrar(String(guardado['nombres_cifrado'])), 'Sofía');
    assert.equal(cifrador.descifrar(String(guardado['email_cifrado'])), 'concurrente@ejemplo.invalid', 'el correo del otro PATCH sigue');
    assert.match(sentencias[0]!, /^UPDATE leads SET nombres_cifrado = \$3 WHERE id = \$1 AND cuenta_id = \$2 AND cliente_id IS NULL$/);
  });

  it('F2-7: al convertir, el documento del lead se relee DENTRO de la transacción con FOR UPDATE', async () => {
    const l = await leadNuevo({ tipoDocumento: 'CC', documento: '2233445566' }, { tel: '+573000000806' });
    const base = baseConTransaccion(pg);
    const dentro: string[] = [];
    const db = {
      ...base,
      // Un PATCH de la ficha cambia el documento justo antes de la transacción de la conversión.
      transaccion: async <T>(trabajo: (cliente: any) => Promise<T>) => {
        await pg.query(`UPDATE leads SET documento_cifrado = $1 WHERE id = $2`, [cifrador.cifrar('3344556677'), l.id]);
        return base.transaccion((cliente) => trabajo({ query: (texto: string, params?: unknown[]) => (dentro.push(texto), cliente.query(texto, params)) }));
      },
    };
    const vista = await new CasosCrm(db as never, cifrador as never, sellador as never, new Auditor(base as never)).convertirLead(
      contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]')),
      l.id,
      { nombres: 'Sofía', primerApellido: 'Ejemplo' },
    );
    assert.equal(vista.documento, '3344556677');
    assert.equal((await fila(vista.id))['documento_hash'], sellador.hash('3344556677'), 'el hash es del documento que se copió');
    const i = dentro.findIndex((t) => /SELECT documento_cifrado FROM leads WHERE id = \$1 AND cuenta_id = \$2 FOR UPDATE/.test(t));
    assert.ok(i >= 0, 'se relee con FOR UPDATE');
    assert.ok(i < dentro.findIndex((t) => t.includes('UPDATE clientes p SET')), 'antes de copiar');
  });

  it('F2-12 (099): con el valor completo, recuerda la promoción vigente del módulo «Promociones»; sin ninguna o con descuento, no', () => {
    const vigentes = [{ servicio: 'Servicio de ejemplo' }, { servicio: 'Masaje reductor' }];
    const recordatorio = recordatorioPromociones(vigentes, ['servicio de ejemplo']);
    assert.equal(recordatorio, 'Promoción vigente de Servicio de ejemplo: revisa en Promociones si aplica.');
    assert.equal(recordatorioPromociones(vigentes, []), 'Hay promociones vigentes: revisa en Promociones si alguna aplica.');
    assert.equal(recordatorioPromociones(vigentes, ['Servicio E']), null, 'ninguna para lo que le interesa');
    assert.equal(recordatorioPromociones([], ['Servicio de ejemplo']), null, 'sin promociones vigentes, nada (ya no hay una escrita en el código)');
    assert.ok(valorDeAsesoria(null, 300000, 12, recordatorio)!.texto.endsWith(recordatorio!));
    assert.ok(valorDeAsesoria('mas_3', 300000, 12, recordatorio)!.texto.endsWith(recordatorio!));
    assert.ok(!valorDeAsesoria(null, 300000, 12)!.texto.includes('promoción'), 'sin promoción vigente no se recuerda ninguna');
    for (const tramo of ['menos_1', 'menos_2', '2_a_3'] as const) assert.ok(!valorDeAsesoria(tramo, 300000, 12, recordatorio)!.texto.includes('romoción'), tramo);
  });

  it('F2-8: GET /leads/:id/datos-ficha da al diálogo de conversión lo que la asesora guardó en el lead (con el permiso de Leads), sin valores en la auditoría', async () => {
    assert.equal(Reflect.getMetadata(PERMISO, ControladorLeads.prototype.datosFicha), 'lead:leer');
    assert.equal(Reflect.getMetadata('path', ControladorLeads.prototype.datosFicha), ':id/datos-ficha');
    const db = baseConTransaccion(pg);
    const crm = new CasosCrm(db as never, cifrador as never, sellador as never, new Auditor(db as never));
    const contexto = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]'));
    const con = await leadNuevo({ nombres: 'Sofía', primerApellido: 'Ejemplo', segundoApellido: 'Ruiz', tipoDocumento: 'PA', documento: 'AB123456', email: 'no-va@ejemplo.invalid' });
    assert.deepEqual(await crm.datosFichaLead(contexto, con.id), { nombres: 'Sofía', primerApellido: 'Ejemplo', segundoApellido: 'Ruiz', tipoDocumento: 'PA', documento: 'AB123456' });
    const sin = await leadNuevo();
    assert.deepEqual(await crm.datosFichaLead(contexto, sin.id), { nombres: null, primerApellido: null, segundoApellido: null, tipoDocumento: null, documento: null });
    const otraCuenta = await crearCuenta(pg);
    await assert.rejects(crm.datosFichaLead(contextoDe(otraCuenta, await crearUsuario(pg, otraCuenta, 'Otra [EJEMPLO]')), con.id), ErrorNoEncontrado);
    const auditoria = (await pg.query<{ actor_id: string; antes: unknown; despues: unknown }>(`SELECT actor_id, antes, despues FROM auditoria WHERE accion = 'lead_datos_ficha_leidos' AND recurso_id = $1`, [con.id])).rows;
    assert.equal(auditoria.length, 1);
    assert.equal(auditoria[0]!.actor_id, contexto.actor.id);
    assert.ok(!JSON.stringify(auditoria).includes('AB123456') && !JSON.stringify(auditoria).includes('Sofía'));
  });
});

//*****************************************************************//
//**** LLENAR-IA-9NOV: el celular (H2) y el acompañante (H1) ****//
//*****************************************************************//

/** Un lead sin número de WhatsApp: su identidad es `chatwoot:<id del contacto>` y su conversación no trae teléfono. */
async function leadSinNumero(celularContacto: string | null = null): Promise<{ id: string; conv: number; identidad: string }> {
  const n = siguiente++;
  const contactoId = 60_000 + n;
  const identidad = `chatwoot:${contactoId}`;
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, celular_contacto_cifrado)
     VALUES ($1,$2,$3,$4,$5,'whatsapp','nuevo',$6)`,
    [id, cuentaId, cifrador.cifrar('Sin número [EJEMPLO]'), cifrador.cifrar(identidad), sellador.hash(identidad), cifrador.sellar(celularContacto)],
  );
  const c: ConvFalsa = { id: n, inbox_id: 4, status: 'open', telefono: null, contactoId };
  chatwoot.convs.push(c);
  convsBase.push(c);
  return { id, conv: n, identidad };
}
const auditoriasEditadas = async (recursoId: string) =>
  (await pg.query<{ despues: any }>(`SELECT despues FROM auditoria WHERE accion = 'ficha_contacto_chatwoot_editada' AND recurso_id = $1 ORDER BY ocurrido_en, id`, [recursoId])).rows;

describe('LLENAR-IA-9NOV · el celular de la ficha (H2)', () => {
  it('sin número de WhatsApp, la ficha nunca muestra `chatwoot:<id>`: «Falta», sin fuente, editable y contado como faltante', async () => {
    const l = await leadSinNumero();
    const f = await ficha(l.conv);
    assert.equal(f.persona.tipo, 'lead', 'la identidad sigue encontrando a la persona');
    assert.equal(campo(f, 'celular').valor, null);
    assert.equal(campo(f, 'celular').fuente, undefined);
    assert.equal(campo(f, 'celular').editable, true);
    assert.equal(f.datosPersona.faltan, 9, 'los 9 datos, también el celular');
    assert.ok(!JSON.stringify(f).includes('chatwoot:'), 'ni en otro sitio de la ficha');
  });

  it('prioridad: el celular de contacto (`ficha`) > el de WhatsApp (`whatsapp`) > nada; en el lead y en el cliente', async () => {
    const conAmbos = await leadNuevo();
    await pg.query(`UPDATE leads SET celular_contacto_cifrado = $2 WHERE id = $1`, [conAmbos.id, cifrador.cifrar('3001112233')]);
    let c = campo(await ficha(conAmbos.conv), 'celular');
    assert.deepEqual([c.valor, c.fuente], ['3001112233', 'ficha'], 'el escrito manda sobre el de WhatsApp');
    const soloWhatsapp = await leadNuevo();
    c = campo(await ficha(soloWhatsapp.conv), 'celular');
    assert.deepEqual([c.valor, c.fuente], [soloWhatsapp.tel, 'whatsapp']);
    const sinNumero = await leadSinNumero('3004445566');
    c = campo(await ficha(sinNumero.conv), 'celular');
    assert.deepEqual([c.valor, c.fuente], ['3004445566', 'ficha']);
    const p = await clienteNueva();
    await pg.query(`UPDATE clientes SET celular_contacto_cifrado = $2 WHERE id = $1`, [p.id, cifrador.cifrar('+5491123456789')]);
    c = campo(await ficha(p.conv), 'celular');
    assert.deepEqual([c.valor, c.fuente], ['+5491123456789', 'ficha']);
  });

  it('piezas: celularMostrado y numeroDeWhatsapp nunca dan un usuario; celularDeContacto normaliza o rechaza', () => {
    assert.deepEqual(celularMostrado(null, 'chatwoot:1887', null), { valor: null, fuente: null });
    assert.deepEqual(celularMostrado(null, 'chatwoot:1887', '+573001234567'), { valor: '+573001234567', fuente: 'whatsapp' });
    assert.deepEqual(celularMostrado('3001234567', '+573009999999'), { valor: '3001234567', fuente: 'ficha' });
    assert.deepEqual(celularMostrado('  ', '+573009999999'), { valor: '+573009999999', fuente: 'whatsapp' });
    assert.equal(numeroDeWhatsapp('chatwoot:1887'), null);
    assert.equal(numeroDeWhatsapp('usuario_whatsapp [EJEMPLO]'), null);
    assert.equal(numeroDeWhatsapp(null), null);
    assert.equal(numeroDeWhatsapp('+570000000511'), '+570000000511');
    const casos: [string, string | null][] = [
      ['+57 300 123 4567', '3001234567'],
      ['57 3001234567', '3001234567'],
      ['300-123-45.67', '3001234567'],
      ['(300) 123 4567', '3001234567'],
      ['3001234567', '3001234567'],
      ['+54 9 11 2345-6789', '+5491123456789'],
      ['+1 (305) 555-0100', '+13055550100'],
      // A6 de la auditoría independiente: con «57» delante, solo 57 + 3XXXXXXXXX; «+3XXXXXXXXX» es ambiguo.
      ['+3001234567', null],
      ['+57 601 234 5678', null],
      ['+57 1 234 5678', null],
      ['+57300123456', null],
      ['573001234567', '3001234567'],
      ['chatwoot:1887', null],
      ['300 123', null],
      ['6012345678', null],
      ['+0123456789', null],
      ['+1234567', null],
      ['+1234567890123456', null],
      ['300123456a', null],
      ['', null],
    ];
    for (const [entrada, esperado] of casos) assert.equal(celularDeContacto(entrada), esperado, entrada);
  });

  it('PATCH con un celular válido: normalizado y cifrado en el celular de contacto (lead y cliente); la identidad no se toca; la auditoría, sin el valor', async () => {
    for (const sujeto of ['lead', 'cliente'] as const) {
      const p = sujeto === 'lead' ? await leadNuevo() : await clienteNueva();
      const leer = sujeto === 'lead' ? filaLead : fila;
      const antes = await leer(p.id);
      const r = await patch({ conversacion: p.conv, campos: { celular: '+57 300 123 4567' } });
      assert.equal(r.status, 200, sujeto);
      const c = campo(await r.json(), 'celular');
      assert.deepEqual([c.valor, c.fuente, c.editable], ['3001234567', 'ficha', true], sujeto);
      const despues = await leer(p.id);
      assert.match(String(despues['celular_contacto_cifrado']), /^v1\./, `${sujeto}: cifrado`);
      assert.equal(cifrador.descifrar(String(despues['celular_contacto_cifrado'])), '3001234567');
      assert.equal(despues['telefono_cifrado'], antes['telefono_cifrado'], `${sujeto}: la identidad no se toca`);
      assert.equal(despues['telefono_hash'], antes['telefono_hash'], `${sujeto}: la llave de la conversación no se toca`);
      const a = await auditoriasEditadas(p.id);
      assert.deepEqual(a.map((x) => x.despues.claves), [['celular']]);
      assert.ok(!JSON.stringify(a).includes('3001234567'), 'la auditoría no lleva el número');
      const otra = await patch({ conversacion: p.conv, campos: { celular: '+54 9 11 2345-6789' } });
      assert.deepEqual([campo(await otra.json(), 'celular').valor], ['+5491123456789'], `${sujeto}: internacional`);
      // El mismo número otra vez: nada cambia ni se audita.
      assert.equal((await patch({ conversacion: p.conv, campos: { celular: '+5491123456789' } })).status, 200);
      assert.equal((await auditoriasEditadas(p.id)).length, 2);
    }
  });

  it('PATCH con un celular inválido (un usuario, chatwoot:, corto, fijo sin «+»): 422 en `celular`; nada se escribe ni se audita', async () => {
    const l = await leadNuevo();
    const antes = await filaLead(l.id);
    const auditadas = await editadas();
    for (const celular of ['chatwoot:1887', 'usuario.whatsapp', '300 123', '6012345678', '+0123456789', 3001234567]) {
      const r = await patch({ conversacion: l.conv, campos: { celular } });
      assert.equal(r.status, 422, String(celular));
      const j = (await r.json()) as any;
      assert.equal(j.errores.celular, typeof celular === 'number' ? 'Debe ser texto.' : CELULAR_CONTACTO_INVALIDO, String(celular));
    }
    assert.deepEqual(await filaLead(l.id), antes);
    assert.equal(await editadas(), auditadas);
  });

  it('PATCH con el celular vacío o null: borra el de contacto y la ficha vuelve a mostrar el de WhatsApp', async () => {
    for (const vacio of ['', '   ', null]) {
      const l = await leadNuevo();
      await pg.query(`UPDATE leads SET celular_contacto_cifrado = $2 WHERE id = $1`, [l.id, cifrador.cifrar('3001112233')]);
      const r = await patch({ conversacion: l.conv, campos: { celular: vacio } });
      assert.equal(r.status, 200, JSON.stringify(vacio));
      const c = campo(await r.json(), 'celular');
      assert.deepEqual([c.valor, c.fuente], [l.tel, 'whatsapp'], 'vuelve el de WhatsApp');
      assert.equal((await filaLead(l.id))['celular_contacto_cifrado'], null);
      assert.deepEqual((await auditoriasEditadas(l.id)).map((x) => x.despues.claves), [['celular']]);
    }
    const p = await clienteNueva();
    await pg.query(`UPDATE clientes SET celular_contacto_cifrado = $2 WHERE id = $1`, [p.id, cifrador.cifrar('3001112233')]);
    assert.equal((await patch({ conversacion: p.conv, campos: { celular: null } })).status, 200);
    assert.equal((await fila(p.id))['celular_contacto_cifrado'], null);
    // Sin número de WhatsApp, vacío es «Falta» (nunca `chatwoot:`).
    const s = await leadSinNumero('3001112233');
    const f = (await (await patch({ conversacion: s.conv, campos: { celular: '' } })).json()) as any;
    assert.equal(campo(f, 'celular').valor, null);
    assert.ok(!JSON.stringify(f).includes('chatwoot:'));
  });

  it('un lead sin número de WhatsApp: la asesora escribe el celular, la ficha lo muestra y la identidad sigue igual', async () => {
    const l = await leadSinNumero();
    const antes = await filaLead(l.id);
    const r = await patch({ conversacion: l.conv, campos: { celular: '300 765 4321' } });
    assert.equal(r.status, 200);
    const f = (await r.json()) as any;
    assert.equal(f.persona.tipo, 'lead');
    assert.deepEqual([campo(f, 'celular').valor, campo(f, 'celular').fuente], ['3007654321', 'ficha']);
    const despues = await filaLead(l.id);
    assert.equal(cifrador.descifrar(String(despues['telefono_cifrado'])), l.identidad, 'la identidad sigue siendo chatwoot:<id>');
    assert.equal(despues['telefono_hash'], antes['telefono_hash']);
    assert.equal(campo(await ficha(l.conv), 'celular').valor, '3007654321', 'el GET la sigue encontrando y lo muestra');
  });
});

describe('LLENAR-IA-9NOV · al convertir el lead, el celular de contacto pasa al cliente (CasosCrm.convertirLead)', () => {
  const casos = () => {
    const db = baseConTransaccion(pg);
    return new CasosCrm(db as never, cifrador as never, sellador as never, new Auditor(db as never));
  };

  it('si el cliente no lo tiene, se copia; si ya tiene el suyo, no se pisa; la identidad no cambia', async () => {
    const contexto = contextoDe(cuentaId, await crearUsuario(pg, cuentaId, 'Asesora [EJEMPLO]'));
    const l = await leadNuevo({}, { tel: '+573000000811' });
    await pg.query(`UPDATE leads SET celular_contacto_cifrado = $2 WHERE id = $1`, [l.id, cifrador.cifrar('3001110000')]);
    const vista = await casos().convertirLead(contexto, l.id, { nombres: 'Lina', primerApellido: 'Ejemplo' });
    const p = await fila(vista.id);
    assert.equal(cifrador.descifrar(String(p['celular_contacto_cifrado'])), '3001110000');
    assert.equal(cifrador.descifrar(String(p['telefono_cifrado'])), '+573000000811', 'la identidad es la del lead');

    const tel = '+573000000812';
    const clienteId = await insertarCliente(tel);
    await pg.query(`UPDATE clientes SET celular_contacto_cifrado = $2 WHERE id = $1`, [clienteId, cifrador.cifrar('3002220000')]);
    const l2 = await leadNuevo({}, { tel });
    await pg.query(`UPDATE leads SET celular_contacto_cifrado = $2 WHERE id = $1`, [l2.id, cifrador.cifrar('3003330000')]);
    const v2 = await casos().convertirLead(contexto, l2.id, { nombres: 'Otra', primerApellido: 'Cosa' });
    assert.equal(v2.id, clienteId);
    assert.equal(cifrador.descifrar(String((await fila(clienteId))['celular_contacto_cifrado'])), '3002220000', 'el del cliente manda');
  });
});

describe('LLENAR-IA-9NOV · migración 061', () => {

});
