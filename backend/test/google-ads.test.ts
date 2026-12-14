import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import { idAccionConversionDesde, idClienteGoogleAdsDesde } from '../../contratos/src/index';
import { AlmacenConectores } from '../src/modulos/conectores-servicios/almacen-conectores';
import { ClienteGoogleAds, type FetchGoogle } from '../src/modulos/google-ads/cliente-google-ads';
import { CasosConectorGoogleAds } from '../src/modulos/google-ads/conector-google-ads';
import { EjecutorGoogleAds } from '../src/modulos/google-ads/ejecutor-google-ads';
import {
  MOTIVO_LINEA_APAGADA,
  MOTIVO_SIN_AUTORIZACION,
  clicDeGoogle,
  correoParaGoogle,
  resultadoIngesta,
} from '../src/modulos/google-ads/reglas-google-ads';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import { ErrorConflicto, ErrorValidacion } from '../src/nucleo/errores-http';
import { auditoriaDe, baseConTransaccion, cifradorTransparente, contextoDe, crearCuenta, crearLead, crearCliente, crearServicio, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, comoBaseDatos, migracionesDelMigrador } from './apoyo-pglite';

/**
 * Conversiones en Google Ads (Data Manager API), sin red: Google es un `fetch` falso y la base es PostgreSQL real
 * (PGlite) con todas las migraciones. Se fija: el envío con el clic (sin datos de la persona) y sin él (correo y celular
 * con hash normalizado); el error parcial (avisos de campo y un 400 con campos); credenciales inválidas; el duplicado
 * (en la cola y en Google); que no sale nada de quien no autorizó o escribe por una línea apagada; y la fila de
 * «Conexiones» (segundo factor, el archivo no vuelve, no se enciende sin prueba, «Probar» con `validateOnly`).
 * Datos inventados.
 */

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const CUENTA_SERVICIO = JSON.stringify({
  type: 'service_account',
  project_id: 'proyecto-prueba',
  private_key_id: 'abc123',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  client_email: 'conversiones@proyecto-prueba.iam.gserviceaccount.com',
});
const GCLID = 'Cj0KCQiAprueba1234567890_abc';

let pg: PGlite;
let cuentaId: string;
let admin: string;
const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);
const almacen = () => new AlmacenConectores(comoBaseDatos(pg) as never, cifrador);
const auditor = () => new Auditor(baseConTransaccion(pg) as never);
const ctx = () => contextoDe(cuentaId, admin, 'user', 'Administración [EJEMPLO]');
const mfa = {
  async exigirSegundoFactor(_c: unknown, codigo: unknown) {
    if (codigo !== '123456') throw new ErrorValidacion('El código no es válido.', [{ campo: 'codigo', mensaje: 'x' }]);
  },
};

//****  Google falso  ****//

interface Llamada {
  url: string;
  cuerpo: any;
}
let llamadas: Llamada[] = [];
let respuestaToken: { status: number; cuerpo: unknown } = { status: 200, cuerpo: { access_token: 'token-prueba', expires_in: 3600 } };
let respuestaIngesta: { status: number; cuerpo: unknown } = { status: 200, cuerpo: { requestId: 'req-1' } };

const fetchFalso: FetchGoogle = async (url, init) => {
  const esToken = url.includes('token');
  llamadas.push({ url, cuerpo: esToken ? init.body : JSON.parse(init.body) });
  const r = esToken ? respuestaToken : respuestaIngesta;
  return { status: r.status, text: async () => JSON.stringify(r.cuerpo) };
};
function clienteBd(): ClienteGoogleAds {
  const c = new ClienteGoogleAds();
  c.hacerFetch = fetchFalso;
  return c;
}
const ingestas = () => llamadas.filter(l => !l.url.includes('token'));

//****  Chatwoot falso  ****//

const BANDEJA = 4;
let mensajes: unknown[] = [];
const conversacion = (id: number) => ({
  id,
  inbox_id: BANDEJA,
  status: 'open',
  created_at: 1,
  custom_attributes: {},
  meta: { sender: { id: 77, phone_number: '+573009998877' } },
});
const chatwoot = {
  conversacion: async (id: number) => conversacion(id) as never,
  contacto: async () => ({ id: 77, phone_number: '+573009998877', email: 'Ana.Prueba+promo@Gmail.com' }),
};
let fichas: { id: number; ficha: { tipo: 'lead' | 'cliente'; id: string } }[] = [];
const conversaciones = {
  estado: () => ({ disponible: true }),
  todas: () => fichas.map(f => ({ ...f, identidadHash: null, ultimaActividad: 1 })) as never,
};

function ejecutor(c = clienteBd()): EjecutorGoogleAds {
  return new EjecutorGoogleAds(
    comoBaseDatos(pg) as never,
    almacen(),
    c,
    auditor(),
    chatwoot,
    { primerosMensajes: async () => mensajes } as never,
    cifradorTransparente as never,
    { hash: (x: string) => x },
    conversaciones,
    null,
  );
}

/** La fila completa, encendida y probada, desde hace un día. */
async function conectar(acciones: Record<string, string> = { lead_calificado: '111', asesoria_agendada: '222', compra: '444' }): Promise<void> {
  const a = almacen();
  await a.guardar(
    'google_ads',
    { encendido: true, datos: { idCliente: '1234567890', acciones, desde: new Date(Date.now() - 86_400_000).toISOString() }, secreto: CUENTA_SERVICIO },
    admin,
  );
  await a.anotarPrueba('google_ads', true, 'ok');
}

/** Un lead caliente desde ahora, con conversación (y autorización de datos si `autorizo`). */
async function leadCaliente(autorizo = true): Promise<string> {
  const lead = await crearLead(pg, cuentaId);
  await pg.query(`INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel, calculado_en) VALUES ($1, $2, 85, 'caliente', now())`, [lead, cuentaId]);
  if (autorizo) {
    await pg.query(
      `INSERT INTO auditoria (id, cuenta_id, accion, recurso, recurso_id, despues) VALUES ($1, $2, 'consentimiento_datos_aceptado', 'lead', $3, '{"canal":"whatsapp"}')`,
      [randomUUID(), cuentaId, lead],
    );
  }
  fichas.push({ id: 500 + fichas.length, ficha: { tipo: 'lead', id: lead } });
  return lead;
}

const envios = async () => (await pg.query<any>(`SELECT * FROM google_ads_envios ORDER BY creado_en`)).rows;

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg, 150_000);
  admin = await crearUsuario(pg, cuentaId, 'Administración [EJEMPLO]', ['ADMIN']);
});

after(async () => {
  await pg.close();
});

beforeEach(async () => {
  await pg.query('DELETE FROM google_ads_envios');
  await pg.query('DELETE FROM google_ads_lineas');
  await pg.query('DELETE FROM lead_scores');
  await pg.query('DELETE FROM pagos');
  await pg.query('DELETE FROM ordenes_servicio');
  await pg.query('DELETE FROM conectores_servicio');
  llamadas = [];
  fichas = [];
  mensajes = [];
  respuestaToken = { status: 200, cuerpo: { access_token: 'token-prueba', expires_in: 3600 } };
  respuestaIngesta = { status: 200, cuerpo: { requestId: 'req-1' } };
});

describe('Google Ads: reglas puras', () => {
  it('normaliza el correo como pide Google, lee los ids pegados y encuentra el clic', () => {
    assert.equal(correoParaGoogle(' Ana.Prueba+promo@Gmail.com '), 'anaprueba@gmail.com');
    assert.equal(correoParaGoogle('Ana.Prueba+x@negocio.co'), 'ana.prueba+x@negocio.co');
    assert.equal(idClienteGoogleAdsDesde('123-456-7890'), '1234567890');
    assert.equal(idClienteGoogleAdsDesde('12345'), null);
    assert.equal(idAccionConversionDesde('https://ads.google.com/aw/conversions/detail?ocid=1&ctId=987654321'), '987654321');
    // El botón de la web escribe el clic en el primer mensaje; un mensaje del equipo no cuenta.
    const clic = clicDeGoogle({
      mensajes: [
        { message_type: 1, content: `gclid=OTROvalor1234567890` },
        { message_type: 0, content: `Hola, quiero una asesoría (ref wbraid=WB1234567890abc gclid=${GCLID})` },
      ],
    });
    assert.deepEqual(clic, { tipo: 'gclid', valor: GCLID });
    assert.equal(clicDeGoogle({ atributos: [{ gbraid: 'GB1234567890xyz' }] })?.tipo, 'gbraid');
    assert.equal(resultadoIngesta(409, { error: { status: 'ALREADY_EXISTS' } }).tipo, 'duplicado');
  });
});

describe('Google Ads: envío', () => {
  it('éxito con clic: solo el gclid, sin datos de la persona, con su referencia y auditado', async () => {
    await conectar();
    const lead = await leadCaliente();
    mensajes = [{ id: 1, message_type: 0, content: `Hola gclid=${GCLID}`, created_at: 1 }];
    const r = await ejecutor().ejecutar();
    assert.equal(r.enviados, 1, JSON.stringify(r));
    const [i] = ingestas();
    assert.equal(i!.url, 'https://datamanager.googleapis.com/v1/events:ingest');
    assert.equal(i!.cuerpo.validateOnly, false);
    assert.deepEqual(i!.cuerpo.destinations, [{ operatingAccount: { accountType: 'GOOGLE_ADS', accountId: '1234567890' }, productDestinationId: '111' }]);
    const evento = i!.cuerpo.events[0];
    assert.deepEqual(evento.adIdentifiers, { gclid: GCLID });
    assert.equal(evento.userData, undefined);
    assert.equal(evento.transactionId, `lead-${lead}`);
    const [fila] = await envios();
    assert.equal(fila.estado, 'enviado');
    assert.equal(fila.identificador, 'gclid');
    assert.equal(fila.solicitud_google, 'req-1');
    const auditados = await auditoriaDe(pg, 'google_ads_envio');
    assert.equal(auditados.at(-1)!.despues.estado, 'enviado');
    assert.ok(!JSON.stringify(auditados).includes(GCLID), 'la auditoría no guarda el clic');
  });

  it('sin clic: correo y celular normalizados con hash SHA-256; la compra lleva su valor en COP', async () => {
    await conectar();
    await leadCaliente();
    await ejecutor().ejecutar();
    const evento = ingestas()[0]!.cuerpo.events[0];
    const sha = (t: string) => createHash('sha256').update(t).digest('hex');
    assert.deepEqual(evento.userData.userIdentifiers[0], { emailAddress: sha('anaprueba@gmail.com') });
    assert.ok(evento.userData.userIdentifiers.some((u: any) => u.phoneNumber === sha('+573009998877')));
    assert.equal(evento.adIdentifiers, undefined);
    assert.equal((await envios())[0].identificador, 'datos');

    // Compra: los pagos revisados de la orden cubren su total → una conversión con el valor de la orden.
    llamadas = [];
    const cliente = await crearCliente(pg, cuentaId);
    await pg.query(
      `INSERT INTO auditoria (id, cuenta_id, accion, recurso, recurso_id, despues) VALUES ($1, $2, 'consentimiento_datos_aceptado', 'cliente', $3, '{"canal":"whatsapp"}')`,
      [randomUUID(), cuentaId, cliente],
    );
    fichas.push({ id: 900, ficha: { tipo: 'cliente', id: cliente } });
    const servicio = await crearServicio(pg, cuentaId, 'Servicio de prueba');
    const orden = randomUUID();
    await pg.query(`INSERT INTO ordenes_servicio (id, cuenta_id, cliente_id, estado, emitida_en) VALUES ($1, $2, $3, 'emitida', now())`, [orden, cuentaId, cliente]);
    await pg.query(`INSERT INTO items_orden (id, orden_id, servicio_id, descripcion, cantidad, precio_unitario_cop) VALUES ($1, $2, $3, 'Sesión', 2, 600000)`, [
      randomUUID(),
      orden,
      servicio,
    ]);
    const pago = (monto: number) =>
      pg.query(
        `INSERT INTO pagos (id, cuenta_id, cliente_id, concepto, monto_cop, estado, validado_por, validado_en, orden_id)
         VALUES ($1, $2, $3, 'Abono', $4, 'validado_humano', $5, now(), $6)`,
        [randomUUID(), cuentaId, cliente, monto, admin, orden],
      );
    await pago(700_000);
    await ejecutor().ejecutar();
    assert.equal(ingestas().length, 0, 'con la orden a medio pagar no es compra');
    await pago(500_000);
    await ejecutor().ejecutar();
    const compra = ingestas()[0]!.cuerpo;
    assert.equal(compra.destinations[0].productDestinationId, '444');
    assert.equal(compra.events[0].conversionValue, 1_200_000);
    assert.equal(compra.events[0].currency, 'COP');
    assert.equal(compra.events[0].transactionId, `orden-${orden}`);
  });

  it('error parcial: con avisos de campo se envía y queda la nota; un 400 con campos queda fallido sin reintentos', async () => {
    await conectar();
    await leadCaliente();
    respuestaIngesta = { status: 200, cuerpo: { requestId: 'req-2', fieldWarnings: [{ field: 'events[0].conversionValue', reason: 'X' }] } };
    await ejecutor().ejecutar();
    let [fila] = await envios();
    assert.equal(fila.estado, 'enviado');
    assert.match(fila.ultimo_error, /no tomó: events\[0\]\.conversionValue/);

    await pg.query('DELETE FROM google_ads_envios');
    await pg.query('DELETE FROM lead_scores');
    await leadCaliente();
    respuestaIngesta = {
      status: 400,
      cuerpo: { error: { status: 'INVALID_ARGUMENT', details: [{ fieldViolations: [{ field: 'events[0].eventTimestamp', description: 'too old' }] }] } },
    };
    await ejecutor().ejecutar();
    [fila] = await envios();
    assert.equal(fila.estado, 'fallido');
    assert.equal(fila.intentos, 1);
    assert.match(fila.ultimo_error, /eventTimestamp: too old/);
  });

  it('credenciales inválidas: Google no da el token; queda fallido y la fila de Conexiones lo dice', async () => {
    await conectar();
    await leadCaliente();
    respuestaToken = { status: 400, cuerpo: { error: 'invalid_grant' } };
    await ejecutor().ejecutar();
    const [fila] = await envios();
    assert.equal(fila.estado, 'fallido');
    assert.match(fila.ultimo_error, /no aceptó la clave/);
    const conector = await almacen().leer('google_ads');
    assert.equal(conector!.usoOk, false);
    assert.equal(ingestas().length, 0);
  });

  it('duplicado: la misma conversión no se encola dos veces y, si Google ya la tenía, no se reintenta', async () => {
    await conectar();
    await leadCaliente();
    respuestaIngesta = { status: 409, cuerpo: { error: { status: 'ALREADY_EXISTS', message: 'Event already exists' } } };
    const e = ejecutor();
    await e.ejecutar();
    await e.ejecutar();
    const filas = await envios();
    assert.equal(filas.length, 1);
    assert.equal(filas[0].estado, 'enviado');
    assert.match(filas[0].ultimo_error, /no se cuenta dos veces/);
    assert.equal(ingestas().length, 1);
  });

  it('no sale nada de quien no autorizó, ni de una línea apagada; apagado, no sale nada', async () => {
    await conectar();
    await leadCaliente(false);
    await ejecutor().ejecutar();
    const motivos = (await envios()).map(f => [f.estado, f.ultimo_error]);
    assert.deepEqual(motivos.sort(), [['omitido', MOTIVO_SIN_AUTORIZACION]].sort());

    await pg.query('DELETE FROM google_ads_envios');
    await pg.query('DELETE FROM lead_scores');
    await pg.query(`INSERT INTO google_ads_lineas (cuenta_id, bandeja_id, activo) VALUES ($1, $2, false)`, [cuentaId, BANDEJA]);
    await leadCaliente();
    await ejecutor().ejecutar();
    assert.equal((await envios())[0].ultimo_error, MOTIVO_LINEA_APAGADA);
    assert.equal(ingestas().length, 0);

    await pg.query('DELETE FROM google_ads_envios');
    await pg.query(`UPDATE conectores_servicio SET encendido = false WHERE servicio = 'google_ads'`);
    const r = await ejecutor().ejecutar();
    assert.equal(r.estado, 'apagado');
    assert.equal((await envios()).length, 0);
    assert.equal(ingestas().length, 0);
  });
});

describe('Google Ads: la fila de Conexiones', () => {
  it('el archivo pide segundo factor y no vuelve; no se enciende sin prueba; «Probar» usa validateOnly', async () => {
    const casos = new CasosConectorGoogleAds(almacen(), comoBaseDatos(pg) as never, auditor(), mfa as never, clienteBd());
    await assert.rejects(casos.guardar(ctx(), { cuentaServicioJson: CUENTA_SERVICIO, codigoSegundoFactor: '000000' }), ErrorValidacion);
    let v = await casos.guardar(ctx(), {
      idCliente: '123-456-7890',
      acciones: { asesoria_agendada: 'https://ads.google.com/aw/conversions/detail?ctId=222' },
      cuentaServicioJson: CUENTA_SERVICIO,
      codigoSegundoFactor: '123456',
    });
    assert.equal(v.datos.idCliente, '123-456-7890');
    assert.equal(v.datos.acciones.asesoria_agendada, '222');
    assert.equal(v.datos.cuentaServicio.correo, 'conversiones@proyecto-prueba.iam.gserviceaccount.com');
    assert.ok(!JSON.stringify(v).includes('PRIVATE KEY'), 'la clave no vuelve al panel');
    await assert.rejects(casos.guardar(ctx(), { encendido: true }), ErrorConflicto);

    v = await casos.probar(ctx());
    assert.equal(v.ultimaPrueba?.ok, true, v.ultimaPrueba?.mensaje);
    const prueba = ingestas()[0]!.cuerpo;
    assert.equal(prueba.validateOnly, true);
    assert.ok(prueba.events[0].userData, 'la prueba usa un correo inventado, no una persona');
    v = await casos.guardar(ctx(), { encendido: true });
    assert.equal(v.estado, 'conectado');
    assert.equal(v.datos.enviosReales, true);

    v = await casos.linea(ctx(), String(BANDEJA), { activo: false });
    assert.deepEqual(v.datos.lineasApagadas, [BANDEJA]);
    assert.equal((await auditoriaDe(pg, 'google_ads_linea')).length, 1);
  });
});
