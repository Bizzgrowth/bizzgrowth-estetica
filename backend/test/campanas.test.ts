import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { MensajeriaSimulada } from '../src/integraciones/mocks';
import type { MensajeEnviado, MensajeSaliente, ProveedorMensajeria } from '../src/integraciones/puertos';
import {
  CasosCampanas,
  contienePrecio,
  CORTES,
  ENVIO_NO_ACTIVO,
  MOTIVOS_EXCLUSION,
  type OpcionesEnvioCampanas,
  PROVEEDOR_SIMULADO,
} from '../src/modulos/supervision/casos-campanas';
import { Auditor } from '../src/nucleo/auditor';
import type { Contexto } from '../src/nucleo/contexto';
import { ErrorReglaNegocio } from '../src/nucleo/errores-http';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';
import { autorizarComercial } from './apoyo-autorizacion';

/**
 * Campañas de remarketing (P5) contra PostgreSQL de verdad (PGlite), con el
 * código real de `casos-campanas.ts` y un puerto de mensajería falso.
 *
 * Nacen de la trazabilidad:
 * `enviar` marcaba «enviado» sin enviar nada y no miraba el
 *   consentimiento por destinatario (spec de P5 l.31 y l.67).
 * los segmentos no excluían a quien pidió no recibir mensajes.
 * la regla de precios citaba la regla equivocada.
 * «descuento» y «promoción» se bloqueaban en toda campaña, contra la
 *   spec de P5 l.51.
 *
 * Y de la auditoría independiente del mismo día: el detector de
 * precios dejaba pasar «80.000», «900 mil», «1.5M» o «El valor de…»; el envío
 * no miraba el kill switch, ni la cita próxima ni el mensaje sin responder
 * (spec P5 l.23), ni si el puerto era el simulador; y la excepción de acoso
 * vencida y la reevaluación entre lotes no tenían prueba que fallara.
 */

let pg: PGlite;

/**
 * Lo que una prueba quiere que pase justo después de la próxima transacción
 * (cada envío va en la suya): así se simula que alguien retira el
 * consentimiento o activa un corte entre el lote 1 y el 2. Se ejecuta fuera
 * de la transacción porque PGlite es una sola sesión.
 */
const despuesDeTransaccion: (() => Promise<void>)[] = [];

/**
 * Corre `accion` en cuanto haya salido el primer mensaje, al cerrar la transacción
 * siguiente. No depende de cuántas transacciones abra el envío antes de llamar al
 * proveedor (la reserva con cerrojo del tope diario, A-ENV, abre una más).
 */
function trasElPrimerMensaje(mensajeria: { enviados: unknown[] }, accion: () => Promise<void>): void {
  const esperar = async (): Promise<void> => {
    if (mensajeria.enviados.length === 0) {
      despuesDeTransaccion.push(esperar);
      return;
    }
    await accion();
  };
  despuesDeTransaccion.push(esperar);
}

/** `BaseDatos` sobre PGlite, con transacciones de verdad. */
function baseDatos(base: PGlite) {
  const simple = comoBaseDatos(base);
  return {
    query: simple.query,
    async transaccion<T>(trabajo: (clienteBd: { query: typeof simple.query }) => Promise<T>): Promise<T> {
      const resultado = await base.transaction(async tx =>
        trabajo({
          async query(texto: string, params: unknown[] = []) {
            const resultado = await tx.query(texto, params);
            const filas = resultado.rows;
            return { rows: filas, rowCount: filas.length > 0 ? filas.length : (resultado.affectedRows ?? 0) };
          },
        }),
      );
      await despuesDeTransaccion.shift()?.();
      return resultado;
    },
  };
}

/** Puerto falso: guarda lo que se le pide y falla con los teléfonos indicados. */
class MensajeriaFalsa implements ProveedorMensajeria {
  readonly nombre = 'falsa';
  readonly enviados: MensajeSaliente[] = [];
  constructor(private readonly fallan: Set<string> = new Set()) {}
  async disponible(): Promise<boolean> {
    return true;
  }
  async enviar(mensaje: MensajeSaliente): Promise<MensajeEnviado> {
    if (this.fallan.has(mensaje.destinatario)) throw new Error('Meta rechazó el mensaje');
    this.enviados.push(mensaje);
    return { idExterno: `wamid.${this.enviados.length}`, estado: 'enviado' };
  }
}

/** El cifrador real necesita claves; aquí los campos se guardan en claro. */
const cifradorTransparente = { descifrar: (texto: string) => texto, cifrar: (texto: string) => texto };

function casos(mensajeria: ProveedorMensajeria, envio?: OpcionesEnvioCampanas): CasosCampanas {
  const db = baseDatos(pg);
  return new CasosCampanas(db as never, new Auditor(db as never), cifradorTransparente as never, mensajeria, envio);
}

function contexto(cuentaId: string, usuarioId: string): Contexto {
  return {
    solicitudId: randomUUID(),
    cuentaId,
    actor: { id: usuarioId, rol: 'user', cuentaId, email: `${usuarioId}@x.co`, nombreCompleto: usuarioId, estado: 'activo' },
    rol: {} as never,
  } as Contexto;
}

interface Escenario {
  cuentaId: string;
  autor: string;
  aprobador: string;
  profesionalId: string;
}

/** Una cuenta por prueba: así las pruebas no se pisan aunque compartan base. */
async function escenario(): Promise<Escenario> {
  const cuentaId = randomUUID();
  const autor = randomUUID();
  const aprobador = randomUUID();
  const profesionalId = randomUUID();
  await pg.query(`INSERT INTO cuentas (id, nombre) VALUES ($1, 'Negocio de prueba')`, [cuentaId]);
  for (const [id, nombre] of [[autor, 'Autora'], [aprobador, 'Aprobadora']] as const) {
    await pg.query(
      `INSERT INTO usuarios (id, nombre_completo, email, password_hash, rol, cuenta_id)
       VALUES ($1, $2, $3, 'x', 'user', $4)`,
      [id, nombre, `${id}@prueba.co`, cuentaId],
    );
  }
  await pg.query(
    `INSERT INTO profesionales (id, cuenta_id, usuario_id, nombre_visible) VALUES ($1, $2, $3, 'Profesional Prueba')`,
    [profesionalId, cuentaId, aprobador],
  );
  return { cuentaId, autor, aprobador, profesionalId };
}

interface OpcionesCliente {
  /** Último registro de consentimiento en WhatsApp; `null` = ninguno. */
  consentimiento?: 'aceptado' | 'rechazado' | null;
  /** Si el consentimiento se dio como lead que luego se convirtió en cliente. */
  comoLead?: boolean;
  modo?: 'formal' | 'calido' | 'no_escribir';
  estado?: 'activo' | 'inactivo' | 'no_contactar';
  controlPendiente?: boolean;
  /** Cita futura en ese estado (spec P5 l.23, caso a). */
  citaFutura?: 'propuesta' | 'confirmada_local' | 'cancelada';
  /** Lead suyo sin primera respuesta, creado hace estas horas (spec P5 l.23, caso b). */
  sinResponderHaceHoras?: number;
}

/** Registro de consentimiento con la forma que deja `casos-agente-interno.ts`. */
async function registrarConsentimiento(
  e: Escenario,
  recurso: 'cliente' | 'lead',
  recursoId: string,
  estado: 'aceptado' | 'rechazado',
  haceMinutos: number,
): Promise<void> {
  await pg.query(
    `INSERT INTO auditoria (id, cuenta_id, actor_id, accion, recurso, recurso_id, despues, solicitud_id, ocurrido_en)
     VALUES ($1, $2, NULL, $3, $4, $5, $6::jsonb, $7, now() - make_interval(mins => $8))`,
    [
      randomUUID(),
      e.cuentaId,
      estado === 'aceptado' ? 'consentimiento_datos_aceptado' : 'consentimiento_datos_rechazado',
      recurso,
      recursoId,
      JSON.stringify({ canal: 'whatsapp', chatwootConversacionId: '1', chatwootMensajeId: '2' }),
      randomUUID(),
      haceMinutos,
    ],
  );
}

/** Cliente del segmento «no asistió» con las condiciones pedidas. */
async function cliente(
  e: Escenario,
  opciones: OpcionesCliente = {},
): Promise<{ id: string; telefono: string; telefonoHash: string }> {
  const id = randomUUID();
  const telefono = `+57300${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
  const telefonoHash = randomUUID().replace(/-/g, '');
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, telefono_cifrado, telefono_hash,
                            modo_comunicacion, estado)
     VALUES ($1, $2, 'Ana', 'Prueba', $3, $4, $5, $6)`,
    [id, e.cuentaId, telefono, telefonoHash, opciones.modo ?? 'calido', opciones.estado ?? 'activo'],
  );
  // toda campaña exige la autorización comercial por plantilla; esta persona la tiene (apoyo-autorizacion.ts).
  await autorizarComercial(pg, e.cuentaId, 'cliente', id);
  await pg.query(
    `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado)
     VALUES ($1, $2, $3, $4, 'asesoria', 'Asesoría', now() - interval '3 days', now() - interval '3 days' + interval '30 minutes', 'no_asistio')`,
    [randomUUID(), e.cuentaId, id, e.profesionalId],
  );

  const consentimiento = opciones.consentimiento === undefined ? 'aceptado' : opciones.consentimiento;
  if (consentimiento) {
    if (opciones.comoLead) {
      const leadId = randomUUID();
      // Un lead que se convirtió ya recibió respuesta: si no, contaría como
      // «escribió y espera respuesta».
      await pg.query(
        `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, cliente_id,
                            creado_en, primera_respuesta_en)
         VALUES ($1, $2, 'Ana', $3, $4, 'whatsapp', 'convertido', $5, now() - interval '2 hours', now() - interval '1 hour')`,
        [leadId, e.cuentaId, telefono, randomUUID().replace(/-/g, ''), id],
      );
      await registrarConsentimiento(e, 'lead', leadId, consentimiento, 60);
    } else {
      await registrarConsentimiento(e, 'cliente', id, consentimiento, 60);
    }
  }

  if (opciones.controlPendiente) await controlPendiente(e, id);
  if (opciones.citaFutura) {
    await pg.query(
      `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado)
       VALUES ($1, $2, $3, $4, 'asesoria', 'Asesoría', now() + interval '2 days', now() + interval '2 days 30 minutes', $5)`,
      [randomUUID(), e.cuentaId, id, e.profesionalId, opciones.citaFutura],
    );
  }
  if (opciones.sinResponderHaceHoras !== undefined) {
    await leadSinResponder(e, { clienteId: id, telefonoHash: randomUUID().replace(/-/g, '') }, opciones.sinResponderHaceHoras);
  }
  return { id, telefono, telefonoHash };
}

/** Lead que escribió y nadie le ha respondido, de hace `horas`. */
async function leadSinResponder(
  e: Escenario,
  datos: { clienteId: string | null; telefonoHash: string },
  horas: number,
  respondido = false,
): Promise<void> {
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, cliente_id,
                        creado_en, primera_respuesta_en)
     VALUES ($1, $2, 'Ana', '+573000000000', $3, 'whatsapp', 'nuevo', $4,
             now() - make_interval(hours => $5), CASE WHEN $6::boolean THEN now() ELSE NULL END)`,
    [randomUUID(), e.cuentaId, datos.telefonoHash, datos.clienteId, horas, respondido],
  );
}

async function controlPendiente(e: Escenario, clienteId: string): Promise<void> {
  const protocoloId = randomUUID();
  const hitoId = randomUUID();
  const instanciaId = randomUUID();
  await pg.query(
    `INSERT INTO protocolos (id, cuenta_id, codigo, nombre, descripcion) VALUES ($1, $2, $3, 'Plan', 'Prueba')`,
    [protocoloId, e.cuentaId, `PLN-${protocoloId.slice(0, 8)}`],
  );
  await pg.query(
    `INSERT INTO hitos_protocolo (id, protocolo_id, orden, nombre, tipo, dias_desde_servicio)
     VALUES ($1, $2, 1, 'Control', 'control', 15)`,
    [hitoId, protocoloId],
  );
  await pg.query(
    `INSERT INTO instancias_protocolo (id, cuenta_id, protocolo_id, cliente_id, ejecutado_en)
     VALUES ($1, $2, $3, $4, now() - interval '5 days')`,
    [instanciaId, e.cuentaId, protocoloId, clienteId],
  );
  await pg.query(
    `INSERT INTO tareas_protocolo (id, cuenta_id, instancia_id, hito_id, tipo, nombre, objetivo_en, ventana_hasta)
     VALUES ($1, $2, $3, $4, 'control', 'Control', now() + interval '10 days', now() + interval '12 days')`,
    [randomUUID(), e.cuentaId, instanciaId, hitoId],
  );
}

/** Crea, prepara y aprueba (otra persona) una campaña del segmento «no asistió». */
async function campanaAprobada(c: CasosCampanas, e: Escenario, mensaje = 'Hola, ¿te ayudamos a reagendar tu asesoría?') {
  const creada = await c.crear(contexto(e.cuentaId, e.autor), { nombre: 'Reagendar', segmento: 'no_asistio', mensaje });
  const preparada = await c.preparar(contexto(e.cuentaId, e.autor), creada.id);
  await c.aprobar(contexto(e.cuentaId, e.aprobador), creada.id, { aprobar: true });
  return { id: creada.id, preparada };
}

async function envios(campanaId: string): Promise<Map<string, { estado: string; motivo: string | null; enviadoEn: Date | null }>> {
  const r = await pg.query<{ cliente_id: string; estado: string; motivo_exclusion: string | null; enviado_en: Date | null }>(
    `SELECT cliente_id, estado, motivo_exclusion, enviado_en FROM envios_campana WHERE campana_id = $1`,
    [campanaId],
  );
  return new Map(r.rows.map(f => [f.cliente_id, { estado: f.estado, motivo: f.motivo_exclusion, enviadoEn: f.enviado_en }]));
}

async function estadoCampana(campanaId: string): Promise<string> {
  const r = await pg.query<{ estado: string }>(`SELECT estado FROM campanas WHERE id = $1`, [campanaId]);
  return r.rows[0]!.estado;
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
});

after(async () => {
  await pg.close();
});

describe('campañas · lo que no se envió no queda como enviado', () => {
  it('sin envío real activo, «enviar» lo dice, no marca a nadie y no llama al proveedor', async () => {
    const e = await escenario();
    const ana = await cliente(e);
    const mensajeria = new MensajeriaFalsa();
    const c = casos(mensajeria);
    const { id } = await campanaAprobada(c, e);

    await assert.rejects(
      c.enviar(contexto(e.cuentaId, e.aprobador), id),
      (error: unknown) => error instanceof ErrorReglaNegocio && error.message === ENVIO_NO_ACTIVO,
    );

    assert.equal(mensajeria.enviados.length, 0);
    const fila = (await envios(id)).get(ana.id);
    assert.equal(fila?.estado, 'pendiente');
    assert.equal(fila?.enviadoEn, null);
    assert.equal(await estadoCampana(id), 'aprobada');
    const auditado = await pg.query(
      `SELECT 1 FROM auditoria WHERE recurso_id = $1 AND accion = 'campana_envio_no_activo'`,
      [id],
    );
    assert.equal(auditado.rows.length, 1);
  });

  it('con envío activo, solo queda «enviado» lo que el proveedor aceptó; lo demás, «fallido»', async () => {
    const e = await escenario();
    const ana = await cliente(e);
    const bea = await cliente(e);
    const mensajeria = new MensajeriaFalsa(new Set([bea.telefono]));
    const c = casos(mensajeria, { plantilla: 'reagendar_asesoria' });
    const { id } = await campanaAprobada(c, e);

    const resultado = await c.enviar(contexto(e.cuentaId, e.aprobador), id);

    assert.deepEqual(resultado, { enviados: 1, excluidos: 0, fallidos: 1, pendientes: 0, detenidaPor: [] });
    const filas = await envios(id);
    assert.equal(filas.get(ana.id)?.estado, 'enviado');
    assert.notEqual(filas.get(ana.id)?.enviadoEn, null);
    assert.equal(filas.get(bea.id)?.estado, 'fallido');
    assert.equal(filas.get(bea.id)?.enviadoEn, null);
    assert.equal(mensajeria.enviados[0]?.plantilla, 'reagendar_asesoria');
    assert.equal(mensajeria.enviados[0]?.destinatario, ana.telefono);
    assert.equal(await estadoCampana(id), 'enviada');
  });

  it('si el proveedor no aceptó ninguno, la campaña no pasa a «enviada»', async () => {
    const e = await escenario();
    const ana = await cliente(e);
    const c = casos(new MensajeriaFalsa(new Set([ana.telefono])), { plantilla: 'p' });
    const { id } = await campanaAprobada(c, e);

    const resultado = await c.enviar(contexto(e.cuentaId, e.aprobador), id);

    assert.equal(resultado.enviados, 0);
    assert.equal(await estadoCampana(id), 'aprobada');
  });
});

describe('campañas · consentimiento por destinatario (spec P5 l.31 y l.67)', () => {
  it('al preparar, queda fuera quien no tiene consentimiento aceptado en WhatsApp', async () => {
    const e = await escenario();
    const conConsentimiento = await cliente(e, { consentimiento: 'aceptado' });
    const sinRegistro = await cliente(e, { consentimiento: null });
    const rechazo = await cliente(e, { consentimiento: 'rechazado' });
    const c = casos(new MensajeriaFalsa());

    const { id, preparada } = await campanaAprobada(c, e);

    const filas = await envios(id);
    assert.equal(filas.get(conConsentimiento.id)?.estado, 'pendiente');
    for (const fuera of [sinRegistro, rechazo]) {
      assert.equal(filas.get(fuera.id)?.estado, 'excluido');
    }
    assert.equal(preparada.destinatarios, 1);
    assert.equal(preparada.excluidos, 2);
  });

  it('cuenta el último registro: un rechazo posterior a la aceptación deja fuera, y al revés no', async () => {
    const e = await escenario();
    const retiro = await cliente(e, { consentimiento: 'aceptado' });
    await registrarConsentimiento(e, 'cliente', retiro.id, 'rechazado', 5);
    const vuelve = await cliente(e, { consentimiento: 'rechazado' });
    await registrarConsentimiento(e, 'cliente', vuelve.id, 'aceptado', 5);
    const c = casos(new MensajeriaFalsa());

    const { id } = await campanaAprobada(c, e);

    const filas = await envios(id);
    assert.equal(filas.get(retiro.id)?.estado, 'excluido');
    assert.equal(filas.get(vuelve.id)?.estado, 'pendiente');
  });

  it('vale el consentimiento que dio como lead antes de convertirse en cliente', async () => {
    const e = await escenario();
    const convertido = await cliente(e, { consentimiento: 'aceptado', comoLead: true });
    const c = casos(new MensajeriaFalsa());

    const { id } = await campanaAprobada(c, e);

    assert.equal((await envios(id)).get(convertido.id)?.estado, 'pendiente');
  });

  it('en cada lote se vuelve a mirar: quien retira el consentimiento tras la aprobación no recibe nada', async () => {
    const e = await escenario();
    const ana = await cliente(e);
    const bea = await cliente(e);
    const mensajeria = new MensajeriaFalsa();
    const c = casos(mensajeria, { plantilla: 'p', tamanoLote: 1 });
    const { id } = await campanaAprobada(c, e);

    await registrarConsentimiento(e, 'cliente', bea.id, 'rechazado', 0);
    const resultado = await c.enviar(contexto(e.cuentaId, e.aprobador), id);

    assert.deepEqual(resultado, { enviados: 1, excluidos: 1, fallidos: 0, pendientes: 0, detenidaPor: [] });
    assert.deepEqual(mensajeria.enviados.map(m => m.destinatario), [ana.telefono]);
    const filas = await envios(id);
    assert.equal(filas.get(bea.id)?.estado, 'excluido');
    assert.equal(filas.get(bea.id)?.motivo, MOTIVOS_EXCLUSION.sinConsentimiento);
  });
});

describe('campañas · quien pidió no recibir mensajes queda fuera (spec P5 l.23)', () => {
  it('al preparar se excluye el modo «no_escribir» y el estado «no_contactar»', async () => {
    const e = await escenario();
    const normal = await cliente(e);
    const noEscribir = await cliente(e, { modo: 'no_escribir' });
    const noContactar = await cliente(e, { estado: 'no_contactar' });
    const c = casos(new MensajeriaFalsa());

    const { id } = await campanaAprobada(c, e);

    const filas = await envios(id);
    assert.equal(filas.get(normal.id)?.estado, 'pendiente');
    for (const fuera of [noEscribir, noContactar]) {
      assert.equal(filas.get(fuera.id)?.estado, 'excluido');
      assert.equal(filas.get(fuera.id)?.motivo, MOTIVOS_EXCLUSION.noContactar);
    }
  });

  it('si lo pide después de la aprobación, el lote lo excluye', async () => {
    const e = await escenario();
    const ana = await cliente(e);
    const mensajeria = new MensajeriaFalsa();
    const c = casos(mensajeria, { plantilla: 'p' });
    const { id } = await campanaAprobada(c, e);

    await pg.query(`UPDATE clientes SET modo_comunicacion = 'no_escribir' WHERE id = $1`, [ana.id]);
    const resultado = await c.enviar(contexto(e.cuentaId, e.aprobador), id);

    assert.equal(resultado.enviados, 0);
    assert.equal(mensajeria.enviados.length, 0);
    assert.equal((await envios(id)).get(ana.id)?.motivo, MOTIVOS_EXCLUSION.noContactar);
  });

  it('el control pendiente sigue excluyendo y se cuenta aparte', async () => {
    const e = await escenario();
    const conControl = await cliente(e, { controlPendiente: true });
    const c = casos(new MensajeriaFalsa());

    const { id, preparada } = await campanaAprobada(c, e);

    assert.equal((await envios(id)).get(conControl.id)?.estado, 'excluido');
    assert.equal(preparada.excluidosPorControl, 1);
  });
});

describe('campañas · el detector de precios, que  no frena campañas', () => {
  it('la regla de precios cita , no ', () => {
    const fuente = readFileSync(join(__dirname, '../src/modulos/supervision/casos-campanas.ts'), 'utf8');
    const ancla = fuente.indexOf('const SIMBOLOS_MONEDA');
    assert.ok(ancla > 0, 'el comentario de la regla de precios va justo antes de SIMBOLOS_MONEDA');
    const bloque = fuente.slice(0, ancla);
    const comentario = bloque.slice(bloque.lastIndexOf('/**'));
  });

  it('permite anunciar promociones y descuentos sin montos', () => {
    for (const texto of [
      'Promoción de aniversario: agenda tu asesoría',
      'Aprovecha el descuento de septiembre en tu asesoría',
      'Este sábado, 50 % en la asesoría. ¿Te reservo un espacio?',
    ]) {
      assert.equal(contienePrecio(texto), false, texto);
    }
  });

  it('sigue rechazando precios y montos', () => {
    for (const texto of [
      'Plan desde $1.500.000, agenda ya',
      'Promoción: el servicio en 1.500.000',
      'Descuento: te cuesta menos de lo que crees',
      'el precio incluye la asesoría',
      'son 900000 COP',
    ]) {
      assert.equal(contienePrecio(texto), true, texto);
    }
  });

  it('rechaza montos sin símbolo: cifras de 4 o más dígitos, con o sin separadores', () => {
    for (const texto of [
      'Limpieza general a 80.000',
      'Plan por 900000',
      'Hilos en 1,500,000',
      'Hilos en 1 500 000',
      "Hilos en 1'500.000",
    ]) {
      assert.equal(contienePrecio(texto), true, texto);
    }
  });

  it('rechaza montos con unidad o escritos con letras', () => {
    for (const texto of [
      'Plan en 900 mil',
      'Hilos por 1,5 millones',
      'Hilos por 1.5M',
      'Todo por un millón',
      'Quinientos mil la sesión',
      'Solo 900k',
      'Desde 300 USD',
      'Desde 300 dólares',
    ]) {
      assert.equal(contienePrecio(texto), true, texto);
    }
  });

  it('rechaza las palabras de precio: valor, costo, cuestan, inversión, y «vale» como precio', () => {
    for (const texto of [
      'El valor de la plan',
      'Costo especial',
      'Costos especiales este mes',
      'Cuestan menos este mes',
      'Inversión de 2 millones',
      '¿Cuánto vale la plan?',
      'La plan vale menos en octubre',
    ]) {
      assert.equal(contienePrecio(texto), true, texto);
    }
  });

  it('deja pasar promociones sin monto, «¿vale?» como interjección, años y fechas', () => {
    for (const texto of [
      'Este mes hay promoción en limpieza general',
      'Descuento especial, pregúntanos',
      'Te esperamos el sábado, ¿vale?',
      'Vale, te esperamos el sábado',
      'Cuidarte vale la pena',
      'Novedades para tu piel en 2027',
      'Te esperamos el 12/10/2026',
      'Mil gracias por confiar en nosotras',
      'Del 1 al 15, mil gracias por venir',
    ]) {
      assert.equal(contienePrecio(texto), false, texto);
    }
  });

});

describe('campañas ·  «Permitir con aviso»: precios y ofertas salen', () => {
  // El texto de las ofertas típicas de una línea: precio, precio tachado, «sin costo» y porcentaje.
  const OFERTA = 'Hola, esta semana: Asesoría sin costo y la Servicio HD en $1.700.000 (su valor es $2.300.000). 50 % OFF en la segunda zona. ¿Te reservo?';

  it('una campaña con «$1.700.000» y «sin costo» se crea sin aviso, se aprueba sin marca y sale', async () => {
    const e = await escenario();
    const ana = await cliente(e);
    const mensajeria = new MensajeriaFalsa();
    const c = casos(mensajeria, { plantilla: 'p' });

    const creada = await c.crear(contexto(e.cuentaId, e.autor), { nombre: 'Servicio HD noviembre', segmento: 'no_asistio', mensaje: OFERTA });
    assert.deepEqual(creada.avisos, [], 'un precio o una oferta no dan aviso');
    await c.preparar(contexto(e.cuentaId, e.autor), creada.id);
    // Sin avisos no hace falta la marca de revisado.
    await c.aprobar(contexto(e.cuentaId, e.aprobador), creada.id, { aprobar: true });

    const resultado = await c.enviar(contexto(e.cuentaId, e.aprobador), creada.id);
    assert.equal(resultado.enviados, 1);
    assert.equal(mensajeria.enviados[0]?.destinatario, ana.telefono);
    assert.equal((await envios(creada.id)).get(ana.id)?.estado, 'enviado');
    assert.equal(await estadoCampana(creada.id), 'enviada');
    const bloqueos = await pg.query(`SELECT 1 FROM auditoria WHERE recurso_id = $1 AND accion LIKE 'campana_bloqueada%'`, [creada.id]);
    assert.equal(bloqueos.rows.length, 0);
  });

  it('un precio puesto después de aprobar tampoco frena «Enviar» (antes: campana_bloqueada_precio)', async () => {
    const e = await escenario();
    await cliente(e);
    const mensajeria = new MensajeriaFalsa();
    const c = casos(mensajeria, { plantilla: 'p' });
    const { id } = await campanaAprobada(c, e);
    await pg.query(`UPDATE campanas SET mensaje = 'Limpieza general a 80.000 este mes' WHERE id = $1`, [id]);

    const resultado = await c.enviar(contexto(e.cuentaId, e.aprobador), id);
    assert.equal(resultado.enviados, 1);
    assert.equal(mensajeria.enviados.length, 1);
  });

  it('las de siempre siguen: quien la escribió no la aprueba, y sin consentimiento no le llega', async () => {
    const e = await escenario();
    const sinConsentimiento = await cliente(e, { consentimiento: null });
    const c = casos(new MensajeriaFalsa(), { plantilla: 'p' });
    const creada = await c.crear(contexto(e.cuentaId, e.autor), { nombre: 'Oferta', segmento: 'no_asistio', mensaje: OFERTA });
    await c.preparar(contexto(e.cuentaId, e.autor), creada.id);
    await assert.rejects(c.aprobar(contexto(e.cuentaId, e.autor), creada.id, { aprobar: true }), /escribiste tú/);
    assert.equal((await envios(creada.id)).get(sinConsentimiento.id)?.estado, 'excluido');
  });
});

describe('campañas · el simulador no envía', () => {
  it('con el envío activo pero el puerto simulado, se niega, no marca a nadie y lo deja auditado', async () => {
    const e = await escenario();
    const ana = await cliente(e);
    const simulada = new MensajeriaSimulada();
    const c = casos(simulada, { plantilla: 'p' });
    const { id } = await campanaAprobada(c, e);

    await assert.rejects(
      c.enviar(contexto(e.cuentaId, e.aprobador), id),
      (error: unknown) => error instanceof ErrorReglaNegocio && error.message === PROVEEDOR_SIMULADO,
    );

    assert.equal(simulada.historial().length, 0);
    assert.equal((await envios(id)).get(ana.id)?.estado, 'pendiente');
    assert.equal(await estadoCampana(id), 'aprobada');
    const auditado = await pg.query(`SELECT 1 FROM auditoria WHERE recurso_id = $1 AND accion = 'campana_envio_simulado'`, [id]);
    assert.equal(auditado.rows.length, 1);
  });
});

/** Activa uno de los tres cortes del agente para la cuenta (o el de plataforma). */
async function activarCorte(e: Escenario, corte: string): Promise<void> {
  if (corte === CORTES.plataforma) {
    await pg.query(
      `INSERT INTO ajustes_plataforma (id, bot_pausado_global) VALUES (1, true)
       ON CONFLICT (id) DO UPDATE SET bot_pausado_global = true`,
    );
  } else if (corte === CORTES.cuenta) {
    await pg.query(
      `INSERT INTO ajustes_cuenta (cuenta_id, texto_identificacion, bot_pausado) VALUES ($1, 'Asistente', true)
       ON CONFLICT (cuenta_id) DO UPDATE SET bot_pausado = true`,
      [e.cuentaId],
    );
  } else {
    await pg.query(
      `INSERT INTO canales_pausados (cuenta_id, canal, motivo, pausado_por) VALUES ($1, 'whatsapp', 'Prueba', $2)`,
      [e.cuentaId, e.aprobador],
    );
  }
}

async function levantarCortes(e: Escenario): Promise<void> {
  await pg.query(`UPDATE ajustes_plataforma SET bot_pausado_global = false WHERE id = 1`);
  await pg.query(`UPDATE ajustes_cuenta SET bot_pausado = false WHERE cuenta_id = $1`, [e.cuentaId]);
  await pg.query(`DELETE FROM canales_pausados WHERE cuenta_id = $1`, [e.cuentaId]);
}

describe('campañas · el kill switch del agente detiene los lotes (spec P5 l.75)', () => {
  for (const corte of [CORTES.plataforma, CORTES.cuenta, CORTES.canal]) {
    it(`con el corte «${corte}» activo no sale nada, la campaña sigue aprobada y queda constancia`, async () => {
      const e = await escenario();
      const ana = await cliente(e);
      const mensajeria = new MensajeriaFalsa();
      const c = casos(mensajeria, { plantilla: 'p' });
      const { id } = await campanaAprobada(c, e);
      await activarCorte(e, corte);
      try {
        const resultado = await c.enviar(contexto(e.cuentaId, e.aprobador), id);

        assert.deepEqual(resultado, { enviados: 0, excluidos: 0, fallidos: 0, pendientes: 1, detenidaPor: [corte] });
        assert.equal(mensajeria.enviados.length, 0);
        assert.equal((await envios(id)).get(ana.id)?.estado, 'pendiente');
        assert.equal(await estadoCampana(id), 'aprobada');
        const auditado = await pg.query(
          `SELECT despues FROM auditoria WHERE recurso_id = $1 AND accion = 'campana_detenida_por_corte'`,
          [id],
        );
        assert.equal(auditado.rows.length, 1);
      } finally {
        await levantarCortes(e);
      }
    });
  }

  it('un corte entre el lote 1 y el 2 detiene lo que falta; al levantarlo, otro «Enviar» manda solo lo pendiente', async () => {
    const e = await escenario();
    await cliente(e);
    await cliente(e);
    const mensajeria = new MensajeriaFalsa();
    const c = casos(mensajeria, { plantilla: 'p', tamanoLote: 1 });
    const { id } = await campanaAprobada(c, e);

    trasElPrimerMensaje(mensajeria, () => activarCorte(e, CORTES.cuenta));
    try {
      const primero = await c.enviar(contexto(e.cuentaId, e.aprobador), id);
      assert.deepEqual(primero, { enviados: 1, excluidos: 0, fallidos: 0, pendientes: 1, detenidaPor: [CORTES.cuenta] });
      assert.equal(mensajeria.enviados.length, 1);
      assert.equal(await estadoCampana(id), 'aprobada');
    } finally {
      despuesDeTransaccion.length = 0;
      await levantarCortes(e);
    }

    const segundo = await c.enviar(contexto(e.cuentaId, e.aprobador), id);
    assert.deepEqual(segundo, { enviados: 1, excluidos: 0, fallidos: 0, pendientes: 0, detenidaPor: [] });
    // Dos personas, dos mensajes: nadie recibió dos veces.
    assert.equal(new Set(mensajeria.enviados.map(m => m.destinatario)).size, 2);
    assert.equal(await estadoCampana(id), 'enviada');
  });
});

describe('campañas · cita próxima y mensaje sin responder (spec P5 l.23)', () => {
  it('al preparar se excluye a quien tiene cita futura propuesta o confirmada, no a quien la canceló', async () => {
    const e = await escenario();
    const propuesta = await cliente(e, { citaFutura: 'propuesta' });
    const confirmada = await cliente(e, { citaFutura: 'confirmada_local' });
    const cancelada = await cliente(e, { citaFutura: 'cancelada' });
    const c = casos(new MensajeriaFalsa());

    const { id } = await campanaAprobada(c, e);

    const filas = await envios(id);
    for (const fuera of [propuesta, confirmada]) {
      assert.equal(filas.get(fuera.id)?.estado, 'excluido');
      assert.equal(filas.get(fuera.id)?.motivo, MOTIVOS_EXCLUSION.citaProxima);
    }
    assert.equal(filas.get(cancelada.id)?.estado, 'pendiente');
  });

  it('al preparar se excluye a quien escribió y espera respuesta dentro de la ventana, por lead propio o por su teléfono', async () => {
    const e = await escenario();
    const convertido = await cliente(e, { sinResponderHaceHoras: 2 });
    const mismoTelefono = await cliente(e);
    await leadSinResponder(e, { clienteId: null, telefonoHash: mismoTelefono.telefonoHash }, 1);
    const fueraDeVentana = await cliente(e, { sinResponderHaceHoras: 48 });
    const respondido = await cliente(e);
    await leadSinResponder(e, { clienteId: respondido.id, telefonoHash: randomUUID().replace(/-/g, '') }, 1, true);
    const c = casos(new MensajeriaFalsa());

    const { id } = await campanaAprobada(c, e);

    const filas = await envios(id);
    for (const fuera of [convertido, mismoTelefono]) {
      assert.equal(filas.get(fuera.id)?.estado, 'excluido');
      assert.equal(filas.get(fuera.id)?.motivo, MOTIVOS_EXCLUSION.sinResponder);
    }
    assert.equal(filas.get(fueraDeVentana.id)?.estado, 'pendiente');
    assert.equal(filas.get(respondido.id)?.estado, 'pendiente');
  });

  it('si agenda después de la aprobación, el lote lo excluye con su motivo', async () => {
    const e = await escenario();
    const ana = await cliente(e);
    const mensajeria = new MensajeriaFalsa();
    const c = casos(mensajeria, { plantilla: 'p' });
    const { id } = await campanaAprobada(c, e);

    await pg.query(
      `INSERT INTO citas (id, cuenta_id, cliente_id, profesional_id, tipo, motivo, inicio, fin, estado)
       VALUES ($1, $2, $3, $4, 'asesoria', 'Asesoría', now() + interval '1 day', now() + interval '1 day 30 minutes', 'propuesta')`,
      [randomUUID(), e.cuentaId, ana.id, e.profesionalId],
    );
    const resultado = await c.enviar(contexto(e.cuentaId, e.aprobador), id);

    assert.equal(resultado.enviados, 0);
    assert.equal(mensajeria.enviados.length, 0);
    assert.equal((await envios(id)).get(ana.id)?.motivo, MOTIVOS_EXCLUSION.citaProxima);
  });

  it('con los cinco motivos a la vez, la preparación no se rompe y los guarda todos', async () => {
    assert.ok(Object.values(MOTIVOS_EXCLUSION).join(' ').length <= 200, 'motivo_exclusion es varchar(200)');
    const e = await escenario();
    const todo = await cliente(e, {
      consentimiento: null,
      modo: 'no_escribir',
      controlPendiente: true,
      citaFutura: 'propuesta',
      sinResponderHaceHoras: 1,
    });
    const c = casos(new MensajeriaFalsa());

    const { id } = await campanaAprobada(c, e);

    const motivo = (await envios(id)).get(todo.id)?.motivo ?? '';
    for (const esperado of Object.values(MOTIVOS_EXCLUSION)) assert.ok(motivo.includes(esperado), esperado);
  });
});

describe('campañas · bordes de las exclusiones', () => {
  it('una excepción de acoso vencida no saca a nadie de la exclusión; una vigente sí', async () => {
    const e = await escenario();
    const vencida = await cliente(e, { controlPendiente: true });
    const vigente = await cliente(e, { controlPendiente: true });
    for (const [p, vence] of [[vencida, `now() - interval '1 day'`], [vigente, `now() + interval '1 day'`]] as const) {
      await pg.query(
        `INSERT INTO excepciones_acoso (id, cuenta_id, cliente_id, justificacion, aprobada_por, vence_en)
         VALUES ($1, $2, $3, 'Lo pidió el cliente', $4, ${vence})`,
        [randomUUID(), e.cuentaId, p.id, e.aprobador],
      );
    }
    const c = casos(new MensajeriaFalsa());

    const { id, preparada } = await campanaAprobada(c, e);

    const filas = await envios(id);
    assert.equal(filas.get(vencida.id)?.estado, 'excluido');
    assert.equal(filas.get(vencida.id)?.motivo, MOTIVOS_EXCLUSION.control);
    assert.equal(filas.get(vigente.id)?.estado, 'pendiente');
    assert.equal(preparada.excluidosPorControl, 1);
  });

  it('quien retira el consentimiento mientras sale el lote 1 no recibe el lote 2', async () => {
    const e = await escenario();
    const ana = await cliente(e);
    const bea = await cliente(e);
    const mensajeria = new MensajeriaFalsa();
    const c = casos(mensajeria, { plantilla: 'p', tamanoLote: 1 });
    const { id } = await campanaAprobada(c, e);

    // Justo después del primer envío, la otra persona dice que no.
    trasElPrimerMensaje(mensajeria, async () => {
      const primero = mensajeria.enviados[0]?.destinatario;
      const otra = primero === ana.telefono ? bea : ana;
      await registrarConsentimiento(e, 'cliente', otra.id, 'rechazado', 0);
    });
    try {
      const resultado = await c.enviar(contexto(e.cuentaId, e.aprobador), id);
      assert.deepEqual(resultado, { enviados: 1, excluidos: 1, fallidos: 0, pendientes: 0, detenidaPor: [] });
    } finally {
      despuesDeTransaccion.length = 0;
    }

    assert.equal(mensajeria.enviados.length, 1);
    const otra = mensajeria.enviados[0]?.destinatario === ana.telefono ? bea : ana;
    assert.equal((await envios(id)).get(otra.id)?.motivo, MOTIVOS_EXCLUSION.sinConsentimiento);
  });
});
