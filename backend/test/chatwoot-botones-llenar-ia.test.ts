import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { INestApplication } from '@nestjs/common';
import {
  AVISO_LEAD_CONVERTIDO,
  AVISO_LLENAR_BANDEJA_FUERA,
  AVISO_LLENAR_LINEA_QR,
  AVISO_LLENAR_PAUSA,
  AVISO_SIN_PERSONA,
  AVISO_SIN_VERIFICAR,
  hoyEnBogota,
  MOTIVO_CELULAR,
  MOTIVO_EDAD,
  MOTIVO_SOLO_LETRAS,
  NADA_QUE_LLENAR,
  CasosFichaContacto,
  ErrorDatosFicha,
} from '../src/modulos/chatwoot-botones/ficha-contacto';
import { CasosFichaIa } from '../src/modulos/modulo-ia/casos-ficha-ia';
import { EfectosConfirmacionAgendaIa, INTERRUPTOR_LLENAR_FICHA_AGENDA_IA } from '../src/modulos/agenda-ia/efectos-confirmacion-agenda-ia';
import {
  CLAVES_LLENABLES,
  ClienteAgenteExtraerDatos,
  CLIENTE_EXTRAER_DATOS,
  ErrorExtraccionRechazada,
  leerExtraccion,
  RUTA_EXTRAER_DATOS_AGENTE,
  type ExtraccionAgente,
  type PropuestaAgente,
} from '../src/modulos/chatwoot-botones/llenar-con-ia';
import { INTERRUPTOR_LLENAR_IA, opcionesPanelChatwoot } from '../src/modulos/chatwoot-botones/panel-comun';
import { olvidarSesionesChatwoot } from '../src/modulos/chatwoot-botones/sesion-chatwoot';
import { ErrorAgenteNoDisponible } from '../src/modulos/prompt-agente/cliente-agente-prompt';
import { CELULAR_CONTACTO_INVALIDO, vaciosQueSeEscriben } from '../src/modulos/crm/casos-crm';
import { BaseDatos } from '../src/nucleo/base-datos';
import { Auditor } from '../src/nucleo/auditor';
import { Cifrador } from '../src/nucleo/cifrador';
import { baseConTransaccion, crearCuenta, crearUsuario } from './apoyo-casos';
import { aplicar, baseNueva, migracionesDelMigrador } from './apoyo-pglite';
import { chatwootFalso, levantarPanel, sellador, SESION_AGENTE, SESION_OTRA_CUENTA, TOKEN_AGENTE, type ChatwootFalso, type ConvFalsa } from './apoyo-panel-chatwoot';

/**
 * «Llenar con IA» de la ficha de Chatwoot, lado del CRM (`POST /api/chatwoot-botones/ficha/llenar-ia`,
 * `CasosFichaContacto.llenarConIa` y el cliente del agente `llenar-con-ia.ts`).
 *
 * Cada regla tiene una prueba que falla si se quita: apagado por defecto (`CRM_FICHA_LLENAR_IA`); la puerta es la del
 * PATCH de datos (mismos códigos y avisos, sin llamar al agente) y además la bandeja del CRM; solo se llenan los campos
 * vacíos y nunca se sobreescribe (tampoco lo que la asesora completó mientras la IA leía); un dato inválido va a
 * `para_revisar` con su motivo, sin el valor, y los demás se guardan; si el agente falla o tarda, error y nada guardado;
 * la auditoría dice quién y qué claves, nunca los valores.
 *
 * Auditoría («apto con correcciones»): B1, con la
 * revocación no se guarda nada y no sale nada al modelo; B2, lo que la asesora guarda mientras la IA escribe no se pisa
 * ni cuenta (la sonda de carrera, hecha prueba); el corte del agente detiene el botón; un documento igual al celular va
 * a revisar.
 *
 * Datos inventados ([EJEMPLO], .invalid, +5700…). Ninguna prueba sale a la red.
 */

const cifrador = new Cifrador({ cifradoClave: randomBytes(32) } as never);

let pg: PGlite;
let chatwoot: ChatwootFalso;
let app: INestApplication;
let base = '';
let cuentaId = '';
const convsBase: ConvFalsa[] = [];
let siguiente = 1_300;

/** El agente de mentira, dentro del proceso: lo que propone y lo que hace mientras «lee». */
const agente = {
  pedidos: [] as number[],
  propuestos: {} as Partial<PropuestaAgente>,
  falla: null as Error | null,
  mientras: null as null | (() => Promise<void>),
  /** LLENAR-IA-9NOV: el cuerpo tal cual de un agente (p. ej. uno viejo, sin `celular`), leído con `leerExtraccion`. */
  crudo: null as Record<string, unknown> | null,
  async extraer(conversacion: number): Promise<ExtraccionAgente> {
    this.pedidos.push(conversacion);
    if (this.mientras) await this.mientras();
    if (this.falla) throw this.falla;
    if (this.crudo) return leerExtraccion(this.crudo);
    const propuestos = Object.fromEntries(CLAVES_LLENABLES.map((k) => [k, this.propuestos[k] ?? null])) as PropuestaAgente;
    return { propuestos, llamadas: 1, tokens: 1234 };
  },
};

interface Datos {
  nombres?: string | null;
  primerApellido?: string | null;
  tipoDocumento?: string | null;
  documento?: string | null;
  email?: string | null;
}

async function clienteNueva(d: Datos = {}, conv: Partial<ConvFalsa> = {}): Promise<{ id: string; conv: number; tel: string }> {
  const n = siguiente++;
  const tel = `+57000000${n}`;
  const id = randomUUID();
  await pg.query(
    `INSERT INTO clientes (id, cuenta_id, nombres_cifrado, primer_apellido_cifrado, tipo_documento, documento_cifrado, documento_hash, telefono_cifrado, telefono_hash, email_cifrado)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      id,
      cuentaId,
      cifrador.cifrar(d.nombres ?? 'Ana'),
      cifrador.cifrar(d.primerApellido ?? 'Ejemplo'),
      d.tipoDocumento ?? null,
      cifrador.sellar(d.documento ?? null),
      d.documento ? sellador.hash(d.documento) : null,
      cifrador.cifrar(tel),
      sellador.hash(tel),
      cifrador.sellar(d.email ?? null),
    ],
  );
  const c = { id: n, inbox_id: 4, status: 'open', telefono: tel, ...conv };
  chatwoot.convs.push(c);
  convsBase.push(c);
  return { id, conv: n, tel };
}

async function leadNuevo(d: Datos = {}, estado = 'nuevo'): Promise<{ id: string; conv: number }> {
  const n = siguiente++;
  const tel = `+57000000${n}`;
  const id = randomUUID();
  await pg.query(
    `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, nombres_cifrado, email_cifrado)
     VALUES ($1,$2,$3,$4,$5,'whatsapp',$6,$7,$8)`,
    [id, cuentaId, cifrador.cifrar('Lead [EJEMPLO]'), cifrador.cifrar(tel), sellador.hash(tel), estado, cifrador.sellar(d.nombres ?? null), cifrador.sellar(d.email ?? null)],
  );
  const c = { id: n, inbox_id: 4, status: 'open', telefono: tel };
  chatwoot.convs.push(c);
  convsBase.push(c);
  return { id, conv: n };
}

const filaCliente = async (id: string) => (await pg.query<Record<string, any>>(`SELECT *, to_char(fecha_nacimiento, 'YYYY-MM-DD') AS fn FROM clientes WHERE id = $1`, [id])).rows[0]!;
const filaLead = async (id: string) => (await pg.query<Record<string, any>>(`SELECT *, to_char(fecha_nacimiento, 'YYYY-MM-DD') AS fn FROM leads WHERE id = $1`, [id])).rows[0]!;
const auditorias = async () =>
  (await pg.query<{ accion: string; despues: any; recurso: string; recurso_id: string }>(`SELECT accion, despues, recurso, recurso_id FROM auditoria WHERE accion = 'ficha_contacto_chatwoot_llenada_ia' ORDER BY ocurrido_en, id`)).rows;
const abrir = (x: unknown) => cifrador.abrir((x as string | null) ?? null);

const llenar = (conversacion: unknown, cabeceras: Record<string, string> = SESION_AGENTE, url = base) =>
  fetch(`${url}/api/chatwoot-botones/ficha/llenar-ia`, { method: 'POST', headers: { ...cabeceras, 'Content-Type': 'application/json' }, body: JSON.stringify({ conversacion }) });
const patch = (cuerpo: unknown, cabeceras: Record<string, string> = SESION_AGENTE, url = base) =>
  fetch(`${url}/api/chatwoot-botones/ficha/datos`, { method: 'PATCH', headers: { ...cabeceras, 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
const ficha = async (conversacion: number) => (await (await fetch(`${base}/api/chatwoot-botones/ficha?conversacion=${conversacion}`, { headers: SESION_AGENTE })).json()) as any;

async function conBandejas<T>(valor: string, trabajo: () => Promise<T>): Promise<T> {
  const previo = process.env.CHATWOOT_BANDEJAS_CRM;
  process.env.CHATWOOT_BANDEJAS_CRM = valor;
  try {
    return await trabajo();
  } finally {
    if (previo === undefined) delete process.env.CHATWOOT_BANDEJAS_CRM;
    else process.env.CHATWOOT_BANDEJAS_CRM = previo;
  }
}

before(async () => {
  pg = await baseNueva();
  await aplicar(pg, await migracionesDelMigrador());
  cuentaId = await crearCuenta(pg, 300_000);
  convsBase.push({ id: 59, inbox_id: 4, status: 'open', telefono: '+570000001299', nombre: 'Desconocida [EJEMPLO]' });
  chatwoot = await chatwootFalso();
  ({ app, base } = await levantarPanel(pg, chatwoot, null, { llenarIa: true }, {
    cifrador,
    proveedores: [
      { provide: CLIENTE_EXTRAER_DATOS, useValue: agente },
      // La fuente única del acompañante (A5). Con fábrica: tsx no emite los metadatos de los decoradores.
      { provide: CasosFichaIa, inject: [BaseDatos, Auditor], useFactory: (d: never, a: Auditor) => new CasosFichaIa(d, cifrador, a) },
    ],
  }));
});

after(async () => {
  await app.close();
  await chatwoot.cerrar();
  await pg.close();
});

beforeEach(() => {
  olvidarSesionesChatwoot();
  chatwoot.convs = convsBase.map((c) => ({ ...c }));
  chatwoot.bandejasDe['tok-agente'] = [4];
  agente.pedidos = [];
  agente.propuestos = {};
  agente.falla = null;
  agente.mientras = null;
  agente.crudo = null;
});

describe('«Llenar con IA» · interruptor', () => {
  it('CRM_FICHA_LLENAR_IA: apagado por defecto; solo «encendido» enciende', () => {
    assert.equal(opcionesPanelChatwoot(null, {}).llenarIa, false);
    assert.equal(opcionesPanelChatwoot(null, { [INTERRUPTOR_LLENAR_IA]: 'si' }).llenarIa, false);
    assert.equal(opcionesPanelChatwoot(null, { [INTERRUPTOR_LLENAR_IA]: ' Encendido ' }).llenarIa, true);
  });

  it('apagado: la ficha dice llenarIa=false y el POST da 404 sin llamar al agente ni escribir', async () => {
    const p = await clienteNueva();
    const apagado = await levantarPanel(pg, chatwoot, null, {}, { cifrador, proveedores: [{ provide: CLIENTE_EXTRAER_DATOS, useValue: agente }] });
    try {
      const f = (await (await fetch(`${apagado.base}/api/chatwoot-botones/ficha?conversacion=${p.conv}`, { headers: SESION_AGENTE })).json()) as any;
      assert.equal(f.llenarIa, false);
      assert.equal((await llenar(p.conv, SESION_AGENTE, apagado.base)).status, 404);
    } finally {
      await apagado.app.close();
    }
    assert.deepEqual(agente.pedidos, []);
  });

  it('encendido: la ficha lo ofrece a un cliente editable de una bandeja del CRM, no a un contacto sin ficha ni fuera de las bandejas', async () => {
    const p = await clienteNueva();
    assert.equal((await ficha(p.conv)).llenarIa, true);
    assert.equal((await ficha(59)).llenarIa, false, 'sin ficha en el CRM');
    const fuera = await clienteNueva({}, { inbox_id: 6 });
    chatwoot.bandejasDe['tok-agente'] = [4, 6];
    // fuera de las bandejas del CRM (p. ej. las de WhatsApp por QR) ni siquiera hay ficha: el panel nativo.
    assert.deepEqual(await conBandejas('4', () => ficha(fuera.conv)), { activo: false }, 'bandeja 6, fuera del CRM');
  });
});

describe('«Llenar con IA» ·, nunca en una línea por QR', () => {
  it('la ficha no lo ofrece y el POST da 422 con el aviso, sin llamar al agente ni escribir nada', async () => {
    const apiQr = { source_id: 'uuid-de-chatwoot', inbox: { id: 7, channel_type: 'Channel::Api' } };
    const p = await clienteNueva({}, { inbox_id: 7, contactInboxes: [apiQr] });
    const c = chatwoot.convs.find((x) => x.id === p.conv)!;
    c.identificador = `${p.tel.replace(/^\+/, '')}@s.whatsapp.net`;
    convsBase.find((x) => x.id === p.conv)!.identificador = c.identificador;
    chatwoot.bandejasDe['tok-agente'] = [4, 7];
    const sincronizador = { conversacion: () => undefined, filtroBandejas: () => new Set([4, 7]), lineaQr: (id: number) => (id === 7 ? 'WhatsApp QR · Prueba' : null) };
    const { SincronizadorChatwoot } = await import('../src/modulos/crm/sincronizador-chatwoot');
    const conQr = await levantarPanel(pg, chatwoot, null, { llenarIa: true }, {
      cifrador,
      proveedores: [{ provide: CLIENTE_EXTRAER_DATOS, useValue: agente }, { provide: SincronizadorChatwoot, useValue: sincronizador }],
    });
    try {
      const f = (await (await fetch(`${conQr.base}/api/chatwoot-botones/ficha?conversacion=${p.conv}`, { headers: SESION_AGENTE })).json()) as any;
      assert.equal(f.activo, true);
      assert.equal(f.persona.tipo, 'cliente', 'la ficha sí sale');
      assert.equal(f.llenarIa, false);
      const r = await llenar(p.conv, SESION_AGENTE, conQr.base);
      assert.equal(r.status, 422);
      assert.equal(((await r.json()) as any).errores.general, AVISO_LLENAR_LINEA_QR);
      // El mismo cliente en la 4 sí lo tiene (la diferencia es la línea).
      const en4 = await clienteNueva();
      assert.equal(((await (await fetch(`${conQr.base}/api/chatwoot-botones/ficha?conversacion=${en4.conv}`, { headers: SESION_AGENTE })).json()) as any).llenarIa, true);
    } finally {
      await conQr.app.close();
    }
    assert.deepEqual(agente.pedidos, [], 'nada sale al modelo');
    assert.equal((await auditorias()).length, 0);
  });
});

describe('«Llenar con IA» ·, nunca en una línea oficial adicional', () => {
  it('en la bandeja 9 (Cloud API conectada desde «Números oficiales») la ficha sale con su línea, sin «Llenar con IA»; el POST da 422', async () => {
    // Su contacto tiene el contact_inbox de la 9 (Channel::Whatsapp) con su wa_id: el que pone el doble por defecto.
    const p = await clienteNueva({}, { inbox_id: 9 });
    chatwoot.bandejasDe['tok-agente'] = [4, 9];
    const sincronizador = {
      conversacion: () => undefined,
      filtroBandejas: () => new Set([4, 9]),
      lineaQr: () => null,
      lineaSinIa: (id: number) => (id === 9 ? 'WhatsApp · Sede norte' : null),
    };
    const { SincronizadorChatwoot } = await import('../src/modulos/crm/sincronizador-chatwoot');
    const conOficial = await levantarPanel(pg, chatwoot, null, { llenarIa: true }, {
      cifrador,
      proveedores: [{ provide: CLIENTE_EXTRAER_DATOS, useValue: agente }, { provide: SincronizadorChatwoot, useValue: sincronizador }],
    });
    try {
      const f = (await (await fetch(`${conOficial.base}/api/chatwoot-botones/ficha?conversacion=${p.conv}`, { headers: SESION_AGENTE })).json()) as any;
      assert.equal(f.activo, true);
      assert.equal(f.persona.tipo, 'cliente', 'el teléfono se verifica con el wa_id de la 9');
      assert.equal(f.llenarIa, false);
      assert.deepEqual(f.origen, { tipo: 'linea_qr', linea: 'WhatsApp · Sede norte' });
      const r = await llenar(p.conv, SESION_AGENTE, conOficial.base);
      assert.equal(r.status, 422);
      assert.equal(((await r.json()) as any).errores.general, AVISO_LLENAR_LINEA_QR);
    } finally {
      await conOficial.app.close();
    }
    assert.deepEqual(agente.pedidos, [], 'nada sale al modelo');
  });
});

describe('«Llenar con IA» · la puerta es la del PATCH de datos', () => {
  it('mismos códigos y avisos que el PATCH (401, 403, 404, 422 sin verificar, sin persona y lead convertido); el agente no se llama', async () => {
    const p = await clienteNueva({}, {});
    chatwoot.convs.push({ id: 1_290, inbox_id: 5, status: 'open', telefono: p.tel });
    const cambiado = await clienteNueva({}, { contactInboxes: [{ source_id: '570000009999', inbox: { id: 4, channel_type: 'Channel::Whatsapp' } }] });
    const convertido = await leadNuevo({}, 'convertido');
    const casos: { caso: string; conv: number; sesion: Record<string, string>; codigo: number; aviso?: string }[] = [
      { caso: 'sin sesión', conv: p.conv, sesion: {}, codigo: 401 },
      { caso: 'sesión de otra cuenta', conv: p.conv, sesion: SESION_OTRA_CUENTA, codigo: 401 },
      { caso: 'conversación que Chatwoot no le deja ver', conv: 1_290, sesion: SESION_AGENTE, codigo: 403 },
      { caso: 'teléfono que no es el de su WhatsApp', conv: cambiado.conv, sesion: SESION_AGENTE, codigo: 422, aviso: AVISO_SIN_VERIFICAR },
      { caso: 'contacto sin ficha en el CRM', conv: 59, sesion: SESION_AGENTE, codigo: 422, aviso: AVISO_SIN_PERSONA },
      { caso: 'lead ya convertido', conv: convertido.conv, sesion: SESION_AGENTE, codigo: 422, aviso: AVISO_LEAD_CONVERTIDO },
    ];
    for (const c of casos) {
      const delPatch = await patch({ conversacion: c.conv, campos: { correo: 'x@ejemplo.invalid' } }, c.sesion);
      const deLlenar = await llenar(c.conv, c.sesion);
      assert.equal(deLlenar.status, delPatch.status, c.caso);
      assert.equal(deLlenar.status, c.codigo, c.caso);
      if (c.aviso) {
        assert.equal(((await deLlenar.json()) as any).errores.general, c.aviso, c.caso);
        assert.equal(((await delPatch.json()) as any).errores.general, c.aviso, c.caso);
      }
    }
    const apagada = await levantarPanel(pg, chatwoot, null, { ficha: false, llenarIa: true }, { cifrador, proveedores: [{ provide: CLIENTE_EXTRAER_DATOS, useValue: agente }] });
    try {
      assert.equal((await llenar(p.conv, SESION_AGENTE, apagada.base)).status, 404, 'con la ficha apagada, como el PATCH');
      assert.equal((await patch({ conversacion: p.conv, campos: { correo: 'x@ejemplo.invalid' } }, SESION_AGENTE, apagada.base)).status, 404);
    } finally {
      await apagada.app.close();
    }
    assert.deepEqual(agente.pedidos, [], 'el agente no se llama (no sale nada al modelo)');
    assert.equal((await auditorias()).length, 0);
  });

  it('además, solo en una bandeja del CRM (CHATWOOT_BANDEJAS_CRM); y si no falta nada, 422 sin llamar al agente', async () => {
    const fuera = await clienteNueva({}, { inbox_id: 6 });
    chatwoot.bandejasDe['tok-agente'] = [4, 6];
    const r = await conBandejas('4', () => llenar(fuera.conv));
    assert.equal(r.status, 422);
    assert.equal(((await r.json()) as any).errores.general, AVISO_LLENAR_BANDEJA_FUERA);
    const completa = await clienteNueva({ tipoDocumento: 'CC', documento: '5000000001', email: 'completa@ejemplo.invalid' });
    await pg.query(
      `UPDATE clientes SET segundo_apellido_cifrado = $2, fecha_nacimiento = '1990-01-01', direccion_cifrado = $3 WHERE id = $1`,
      [completa.id, cifrador.cifrar('Prueba'), cifrador.cifrar('Calle 1 [EJEMPLO]')],
    );
    // A8 de la auditoría independiente (LLENAR-IA-9NOV): como el panel, el celular que se muestra cuenta. Con todo lo
    // demás lleno y número de WhatsApp (sin celular de contacto), no hay nada que llenar y el agente no se llama.
    const nada = await llenar(completa.conv);
    assert.equal(nada.status, 422);
    assert.equal(((await nada.json()) as any).errores.general, NADA_QUE_LLENAR);
    assert.deepEqual(agente.pedidos, []);
    assert.equal((await filaCliente(completa.id))['celular_contacto_cifrado'], null);
  });

  it('A8: sin número de WhatsApp (identidad chatwoot:), el celular falta: con todo lo demás lleno sí llama; con celular de contacto, 422', async () => {
    const l = await leadSinNumero();
    await pg.query(
      `UPDATE leads SET nombres_cifrado = $2, primer_apellido_cifrado = $3, segundo_apellido_cifrado = $4, tipo_documento = 'CC', documento_cifrado = $5,
         fecha_nacimiento = '1990-01-01', email_cifrado = $6, direccion_cifrado = $7 WHERE id = $1`,
      [
        l.id,
        cifrador.cifrar('Lucía'),
        cifrador.cifrar('Ejemplo'),
        cifrador.cifrar('Prueba'),
        cifrador.cifrar('5000000011'),
        cifrador.cifrar('lucia@ejemplo.invalid'),
        cifrador.cifrar('Calle 2 [EJEMPLO]'),
      ],
    );
    agente.propuestos = { celular: '3006667777' };
    const r = await llenar(l.conv);
    assert.equal(r.status, 200, 'el celular se muestra «Falta»: hay algo que llenar');
    assert.deepEqual(((await r.json()) as any).llenados, ['celular']);
    assert.deepEqual(agente.pedidos, [l.conv]);
    agente.pedidos = [];
    const nada = await llenar(l.conv);
    assert.equal(nada.status, 422);
    assert.equal(((await nada.json()) as any).errores.general, NADA_QUE_LLENAR);
    assert.deepEqual(agente.pedidos, []);
  });
});

describe('«Llenar con IA» · solo los campos vacíos, nunca sobreescribe', () => {
  it('cliente: llena lo vacío (cifrado, por el caso de uso del CRM) y deja lo que ya tenía', async () => {
    const p = await clienteNueva({ nombres: 'Ana', primerApellido: 'Ejemplo' });
    agente.propuestos = {
      nombres: 'Otra',
      primer_apellido: 'Distinta',
      segundo_apellido: 'Prueba',
      tipo_documento: 'CC',
      documento: '5100000001',
      fecha_nacimiento: '1990-03-14',
      correo: 'Ana.Ejemplo@Ejemplo.invalid',
    };
    const r = await llenar(p.conv);
    assert.equal(r.status, 200);
    const j = (await r.json()) as any;
    assert.deepEqual(j.llenados, ['segundo_apellido', 'tipo_documento', 'documento', 'fecha_nacimiento', 'correo']);
    assert.deepEqual(j.para_revisar, []);
    assert.equal(j.sin_datos, false);
    assert.deepEqual(agente.pedidos, [p.conv]);
    const f = await filaCliente(p.id);
    assert.equal(abrir(f['nombres_cifrado']), 'Ana', 'no se sobreescribe');
    assert.equal(abrir(f['primer_apellido_cifrado']), 'Ejemplo', 'no se sobreescribe');
    assert.equal(abrir(f['segundo_apellido_cifrado']), 'Prueba');
    assert.equal(f['tipo_documento'], 'CC');
    assert.equal(abrir(f['documento_cifrado']), '5100000001');
    assert.equal(f['documento_hash'], sellador.hash('5100000001'));
    assert.equal(f['fn'], '1990-03-14');
    assert.equal(abrir(f['email_cifrado']), 'ana.ejemplo@ejemplo.invalid', 'normalizado como en el PATCH');
    // La ficha que devuelve ya tiene lo guardado.
    const campos = Object.fromEntries(j.ficha.datosPersona.campos.map((c: any) => [c.clave, c.valor]));
    assert.equal(campos.correo, 'ana.ejemplo@ejemplo.invalid');
    assert.equal(campos.nombres, 'Ana');
  });

  it('lead: llena en sus columnas de la 056, cifrado, y no toca lo que tenía', async () => {
    const l = await leadNuevo({ email: 'lead@ejemplo.invalid' });
    agente.propuestos = { nombres: 'Sofía', primer_apellido: 'Ejemplo', tipo_documento: 'CC', documento: '5200000001', correo: 'otro@ejemplo.invalid' };
    const j = (await (await llenar(l.conv)).json()) as any;
    assert.deepEqual(j.llenados, ['nombres', 'primer_apellido', 'tipo_documento', 'documento']);
    const f = await filaLead(l.id);
    assert.equal(abrir(f['nombres_cifrado']), 'Sofía');
    assert.equal(abrir(f['documento_cifrado']), '5200000001');
    assert.equal(f['tipo_documento'], 'CC');
    assert.equal(abrir(f['email_cifrado']), 'lead@ejemplo.invalid', 'no se sobreescribe');
    assert.equal(f['cliente_id'], null, 'no se convierte');
  });

  it('lo que la asesora completó MIENTRAS la IA leía no se pisa (cliente y lead)', async () => {
    const p = await clienteNueva();
    const l = await leadNuevo();
    agente.propuestos = { correo: 'ia@ejemplo.invalid', direccion: 'Calle IA 1 [EJEMPLO]' };
    agente.mientras = async () => {
      await pg.query(`UPDATE clientes SET email_cifrado = $2 WHERE id = $1`, [p.id, cifrador.cifrar('asesora@ejemplo.invalid')]);
      await pg.query(`UPDATE leads SET email_cifrado = $2 WHERE id = $1`, [l.id, cifrador.cifrar('asesora@ejemplo.invalid')]);
    };
    const jp = (await (await llenar(p.conv)).json()) as any;
    const jl = (await (await llenar(l.conv)).json()) as any;
    assert.deepEqual([jp.llenados, jl.llenados], [['direccion'], ['direccion']]);
    assert.equal(abrir((await filaCliente(p.id))['email_cifrado']), 'asesora@ejemplo.invalid');
    assert.equal(abrir((await filaLead(l.id))['email_cifrado']), 'asesora@ejemplo.invalid');
    assert.equal(abrir((await filaLead(l.id))['direccion_cifrado']), 'Calle IA 1 [EJEMPLO]');
  });

  it('nada propuesto: sin_datos, nada se escribe, y queda en la auditoría (claves vacías)', async () => {
    const p = await clienteNueva();
    const antes = await filaCliente(p.id);
    const j = (await (await llenar(p.conv)).json()) as any;
    assert.deepEqual([j.llenados, j.para_revisar, j.sin_datos], [[], [], true]);
    assert.deepEqual(await filaCliente(p.id), antes);
    const a = (await auditorias()).at(-1)!;
    assert.deepEqual(a.despues.claves, []);
  });
});

describe('«Llenar con IA» · un dato inválido va a revisar y los demás se guardan', () => {
  it('cada dato con la regla del PATCH (solo letras, edad razonable); el motivo sin el valor', async () => {
    const p = await clienteNueva({ nombres: 'Ana', primerApellido: 'Ejemplo' });
    const anioViejo = Number(hoyEnBogota().slice(0, 4)) - 120;
    agente.propuestos = {
      segundo_apellido: 'Prueba2',
      tipo_documento: 'CC',
      documento: '12AB',
      fecha_nacimiento: `${anioViejo}-01-01`,
      correo: 'no-es-un-correo',
      direccion: 'Calle 9 # 8-7 [EJEMPLO]',
    };
    const r = await llenar(p.conv);
    assert.equal(r.status, 200, 'un dato inválido no tumba a los demás');
    const j = (await r.json()) as any;
    assert.deepEqual(j.llenados, ['direccion']);
    const motivos = Object.fromEntries(j.para_revisar.map((x: any) => [x.clave, x.motivo]));
    assert.deepEqual(Object.keys(motivos), ['segundo_apellido', 'tipo_documento', 'documento', 'fecha_nacimiento', 'correo']);
    assert.equal(motivos.segundo_apellido, MOTIVO_SOLO_LETRAS);
    assert.equal(motivos.documento, 'Solo dígitos, entre 6 y 10, sin puntos ni espacios.', 'el mensaje del validador del CRM');
    assert.equal(motivos.tipo_documento, 'Va junto con «Documento», que hay que revisar.');
    assert.equal(motivos.fecha_nacimiento, MOTIVO_EDAD);
    assert.equal(motivos.correo, 'Correo no válido.');
    for (const x of j.para_revisar) assert.deepEqual(Object.keys(x).sort(), ['clave', 'motivo']);
    const texto = JSON.stringify(j.para_revisar);
    for (const valor of ['Prueba2', '12AB', 'no-es-un-correo', `${anioViejo}-01-01`]) assert.ok(!texto.includes(valor), `para_revisar lleva «${valor}»`);
    const f = await filaCliente(p.id);
    assert.equal(abrir(f['direccion_cifrado']), 'Calle 9 # 8-7 [EJEMPLO]');
    assert.deepEqual([f['segundo_apellido_cifrado'], f['tipo_documento'], f['documento_cifrado'], f['fecha_nacimiento'], f['email_cifrado']], [null, null, null, null, null]);
  });

  it('el tipo se valida con el número que ya tiene; un documento que ya está en otra ficha va a revisar (con su tipo) y lo demás se guarda', async () => {
    const conNumero = await clienteNueva({ documento: '5300000001' });
    agente.propuestos = { tipo_documento: 'CE' };
    assert.deepEqual(((await (await llenar(conNumero.conv)).json()) as any).llenados, ['tipo_documento']);
    assert.equal((await filaCliente(conNumero.id))['tipo_documento'], 'CE');

    await clienteNueva({ tipoDocumento: 'CC', documento: '5300000002' });
    const l = await leadNuevo();
    agente.propuestos = { nombres: 'Lucía', tipo_documento: 'CC', documento: '5300000002' };
    const j = (await (await llenar(l.conv)).json()) as any;
    assert.deepEqual(j.llenados, ['nombres']);
    assert.deepEqual(
      j.para_revisar.map((x: any) => x.clave),
      ['tipo_documento', 'documento'],
    );
    assert.match(j.para_revisar[1].motivo, /ya está en otra ficha/);
    const f = await filaLead(l.id);
    assert.equal(abrir(f['nombres_cifrado']), 'Lucía');
    assert.deepEqual([f['tipo_documento'], f['documento_cifrado']], [null, null]);
  });
});

describe('«Llenar con IA» · si el agente falla o tarda, no se guarda nada', () => {
  it('el agente falla: 502 con su mensaje, nada escrito y sin auditoría de llenado', async () => {
    const p = await clienteNueva();
    const antes = await filaCliente(p.id);
    const auditadas = (await auditorias()).length;
    agente.falla = new ErrorAgenteNoDisponible('El modelo de IA no respondió a tiempo. No se guardó nada.');
    agente.propuestos = { correo: 'no-debe@ejemplo.invalid' };
    const r = await llenar(p.conv);
    assert.equal(r.status, 502);
    assert.match(((await r.json()) as any).mensaje, /No se guardó nada/);
    assert.deepEqual(await filaCliente(p.id), antes);
    assert.equal((await auditorias()).length, auditadas);
  });

  it('el agente tarda más del plazo (cliente de verdad, servidor que no contesta): error claro y nada escrito', async () => {
    const colgado: Server = createServer(() => undefined);
    await new Promise<void>((listo) => colgado.listen(0, '127.0.0.1', () => listo()));
    const url = `http://127.0.0.1:${(colgado.address() as AddressInfo).port}`;
    const cliente = Object.assign(new ClienteAgenteExtraerDatos({ agenteTokenServicio: TOKEN_AGENTE }), { entorno: { AGENTE_IA_URL: url }, tiempoMaximoMs: 300 });
    const lento = await levantarPanel(pg, chatwoot, null, { llenarIa: true }, { cifrador, proveedores: [{ provide: CLIENTE_EXTRAER_DATOS, useValue: cliente }] });
    try {
      const p = await clienteNueva();
      const antes = await filaCliente(p.id);
      const r = await llenar(p.conv, SESION_AGENTE, lento.base);
      assert.equal(r.status, 502);
      assert.match(((await r.json()) as any).mensaje, /tardó más de .* no se guardó nada/);
      assert.deepEqual(await filaCliente(p.id), antes);
    } finally {
      await lento.app.close();
      colgado.closeAllConnections();
      await new Promise<void>((listo) => colgado.close(() => listo()));
    }
  });
});

describe('«Llenar con IA» · la auditoría y el registro sin valores', () => {
  it('quién lo pulsó (id de Chatwoot), las claves llenadas y las de revisar, y los tokens; nunca un valor', async () => {
    const p = await clienteNueva({ nombres: 'Ana', primerApellido: 'Ejemplo' });
    agente.propuestos = { segundo_apellido: 'Auditada', correo: 'auditada@ejemplo.invalid', documento: '99', tipo_documento: 'CC' };
    await llenar(p.conv);
    const a = (await auditorias()).at(-1)!;
    assert.equal(a.recurso, 'cliente');
    assert.equal(a.recurso_id, p.id);
    assert.deepEqual(a.despues, {
      chatwootConversacionId: p.conv,
      chatwootUsuarioId: 9,
      claves: ['segundo_apellido', 'correo'],
      paraRevisar: ['tipo_documento', 'documento'],
      tokens: 1234,
      seudonimizado: false,
    });
    const texto = JSON.stringify(a);
    for (const valor of ['Auditada', 'auditada@', '"99"', 'Ana', 'Ejemplo']) assert.ok(!texto.includes(valor), `la auditoría lleva «${valor}»`);
  });
});

describe('«Llenar con IA» · B1: con la revocación, nada se guarda', () => {
  it('el agente no lee la conversación (revocación: su 422): 422 con su mensaje, nada escrito ni auditado', async () => {
    const p = await clienteNueva();
    const antes = await filaCliente(p.id);
    const auditadas = (await auditorias()).length;
    agente.falla = new ErrorExtraccionRechazada('El cliente rechazó o revocó la autorización de sus datos (o pidió borrarlos): la IA no lee esta conversación.', 'revocacion');
    agente.propuestos = { correo: 'no-debe@ejemplo.invalid' };
    const r = await llenar(p.conv);
    assert.equal(r.status, 422);
    assert.match(((await r.json()) as any).errores.general, /revocó la autorización/);
    assert.deepEqual(await filaCliente(p.id), antes);
    assert.equal((await auditorias()).length, auditadas);
  });
});

describe('«Llenar con IA» · el corte del agente detiene el botón', () => {
  it('pausa global, de la cuenta o del canal: 422 «La IA está en pausa» sin llamar al agente; sin corte, sí', async () => {
    const p = await clienteNueva();
    const supervisora = await crearUsuario(pg, cuentaId, 'Supervisora [EJEMPLO]');
    const cortes: [string, string, string, unknown[]][] = [
      ['global', `INSERT INTO ajustes_plataforma (id, bot_pausado_global) VALUES (1, true) ON CONFLICT (id) DO UPDATE SET bot_pausado_global = true`, `UPDATE ajustes_plataforma SET bot_pausado_global = false WHERE id = 1`, []],
      ['cuenta', `UPDATE ajustes_cuenta SET bot_pausado = true WHERE cuenta_id = $1`, `UPDATE ajustes_cuenta SET bot_pausado = false WHERE cuenta_id = $1`, [cuentaId]],
      ['canal', `INSERT INTO canales_pausados (cuenta_id, canal, motivo, pausado_por) VALUES ($1, 'whatsapp', 'prueba [EJEMPLO]', $2)`, `DELETE FROM canales_pausados WHERE cuenta_id = $1`, [cuentaId, supervisora]],
    ];
    for (const [caso, poner, quitar, parametros] of cortes) {
      await pg.query(poner, parametros);
      try {
        const r = await llenar(p.conv);
        assert.equal(r.status, 422, caso);
        assert.equal(((await r.json()) as any).errores.general, AVISO_LLENAR_PAUSA, caso);
      } finally {
        await pg.query(quitar, quitar.includes('$1') ? [cuentaId] : []);
      }
    }
    assert.deepEqual(agente.pedidos, []);
    agente.propuestos = { correo: 'sin-corte@ejemplo.invalid' };
    assert.equal((await llenar(p.conv)).status, 200);
    assert.deepEqual(agente.pedidos, [p.conv]);
  });
});

describe('«Llenar con IA» · S3/S4: el celular no es un documento', () => {
  it('un documento que son las cifras del celular de la conversación va a revisar (con su tipo); lo demás se guarda', async () => {
    const p = await clienteNueva();
    agente.propuestos = { tipo_documento: 'CC', documento: p.tel.replace(/\D/g, '').slice(-10), correo: 'cel@ejemplo.invalid' };
    const j = (await (await llenar(p.conv)).json()) as any;
    assert.deepEqual(j.llenados, ['correo']);
    const motivos = Object.fromEntries(j.para_revisar.map((x: any) => [x.clave, x.motivo]));
    assert.equal(motivos.documento, MOTIVO_CELULAR);
    assert.equal(motivos.tipo_documento, 'Va junto con «Documento», que hay que revisar.');
    assert.equal((await filaCliente(p.id))['documento_cifrado'], null);
  });
});

describe('«Llenar con IA» · B2: lo que la asesora guarda mientras la IA escribe no se pisa ni cuenta', () => {
  let carrera: { app: INestApplication; base: string };
  /** Lo que hace «la asesora» justo después de que la IA relee y valida, antes de que escriba. */
  let gancho: null | (() => Promise<void>) = null;

  before(async () => {
    const db0 = baseConTransaccion(pg);
    const db = {
      ...db0,
      async query(t: string, p: unknown[] = []) {
        // La consulta del documento en otra ficha (`documentoEnOtraFicha`) va entre la relectura y la escritura.
        if (gancho && /FROM clientes WHERE cuenta_id = \$1 AND documento_hash = \$2 AND \(\$3::uuid IS NULL/.test(t)) {
          const g = gancho;
          gancho = null;
          await g();
        }
        return db0.query(t, p);
      },
    };
    carrera = await levantarPanel(pg, chatwoot, null, { llenarIa: true }, { cifrador, proveedores: [{ provide: CLIENTE_EXTRAER_DATOS, useValue: agente }, { provide: BaseDatos, useValue: db }] });
  });
  after(async () => {
    await carrera.app.close();
  });

  const auditoriaCrm = async (id: string) =>
    (await pg.query<{ despues: unknown }>(`SELECT despues FROM auditoria WHERE accion = 'cliente_actualizado' AND recurso_id = $1 ORDER BY ocurrido_en, id`, [id])).rows.map((x) => x.despues);

  it('cliente (la sonda de carrera): el correo y el documento de la asesora se quedan; la IA solo escribe lo vacío y solo eso cuenta y se audita', async () => {
    const p = await clienteNueva();
    agente.propuestos = { correo: 'ia@ejemplo.invalid', tipo_documento: 'CC', documento: '5400000001', direccion: 'Calle IA 2 [EJEMPLO]' };
    gancho = async () => {
      await pg.query(`UPDATE clientes SET email_cifrado = $2, tipo_documento = 'CE', documento_cifrado = $3, documento_hash = $4 WHERE id = $1`, [
        p.id,
        cifrador.cifrar('asesora@ejemplo.invalid'),
        cifrador.cifrar('5400000999'),
        sellador.hash('5400000999'),
      ]);
    };
    const r = await llenar(p.conv, SESION_AGENTE, carrera.base);
    assert.equal(r.status, 200);
    assert.equal(gancho, null, 'la asesora escribió entre la relectura y la escritura');
    const j = (await r.json()) as any;
    assert.deepEqual(j.llenados, ['direccion']);
    const f = await filaCliente(p.id);
    assert.equal(abrir(f['email_cifrado']), 'asesora@ejemplo.invalid', 'el correo de la asesora no se pisa');
    assert.equal(f['tipo_documento'], 'CE');
    assert.equal(abrir(f['documento_cifrado']), '5400000999');
    assert.equal(f['documento_hash'], sellador.hash('5400000999'));
    assert.equal(abrir(f['direccion_cifrado']), 'Calle IA 2 [EJEMPLO]');
    assert.deepEqual((await auditorias()).at(-1)!.despues.claves, ['direccion']);
    assert.deepEqual(await auditoriaCrm(p.id), [{ claves: ['direccion'] }]);
  });

  it('si la asesora ya llenó todo lo propuesto: nada cuenta como llenado y el CRM no audita una edición', async () => {
    const p = await clienteNueva();
    agente.propuestos = { correo: 'ia@ejemplo.invalid', tipo_documento: 'CC', documento: '5400000003' };
    gancho = async () => {
      await pg.query(`UPDATE clientes SET email_cifrado = $2, tipo_documento = 'CC', documento_cifrado = $3, documento_hash = $4 WHERE id = $1`, [
        p.id,
        cifrador.cifrar('asesora@ejemplo.invalid'),
        cifrador.cifrar('5400000004'),
        sellador.hash('5400000004'),
      ]);
    };
    const j = (await (await llenar(p.conv, SESION_AGENTE, carrera.base)).json()) as any;
    assert.deepEqual([j.llenados, j.para_revisar], [[], []]);
    assert.deepEqual((await auditorias()).at(-1)!.despues.claves, []);
    assert.deepEqual(await auditoriaCrm(p.id), [], 'sin escritura, sin cliente_actualizado');
    assert.equal(abrir((await filaCliente(p.id))['documento_cifrado']), '5400000004');
  });

  it('lead: igual, con la fila bloqueada (antes, COALESCE no pisaba pero sí decía «llenado»)', async () => {
    const l = await leadNuevo();
    agente.propuestos = { nombres: 'Lucía', correo: 'ia@ejemplo.invalid', tipo_documento: 'CC', documento: '5400000005' };
    gancho = async () => {
      await pg.query(`UPDATE leads SET email_cifrado = $2, tipo_documento = 'CE', documento_cifrado = $3 WHERE id = $1`, [l.id, cifrador.cifrar('asesora@ejemplo.invalid'), cifrador.cifrar('5400000006')]);
    };
    const j = (await (await llenar(l.conv, SESION_AGENTE, carrera.base)).json()) as any;
    assert.equal(gancho, null);
    assert.deepEqual(j.llenados, ['nombres']);
    const f = await filaLead(l.id);
    assert.equal(abrir(f['nombres_cifrado']), 'Lucía');
    assert.equal(abrir(f['email_cifrado']), 'asesora@ejemplo.invalid');
    assert.deepEqual([f['tipo_documento'], abrir(f['documento_cifrado'])], ['CE', '5400000006']);
    assert.deepEqual((await auditorias()).at(-1)!.despues.claves, ['nombres']);
  });

  it('la regla de la pareja (pura): el lado vacío solo si el otro sigue como se validó', () => {
    const vacio = { tipo: null, numero: null, correo: null } as Record<'tipo' | 'numero' | 'correo', string | null>;
    const pareja = [['tipo', 'numero']] as const;
    assert.deepEqual(vaciosQueSeEscriben(vacio, { tipo: 'CC', numero: '1', correo: 'x' }, pareja), ['tipo', 'numero', 'correo']);
    assert.deepEqual(vaciosQueSeEscriben({ ...vacio, tipo: 'CE' }, { tipo: 'CC', numero: '1' }, pareja), [], 'otro tipo puesto mientras tanto');
    assert.deepEqual(vaciosQueSeEscriben({ ...vacio, numero: '9' }, { tipo: 'CC', numero: '1' }, pareja), [], 'otro número puesto mientras tanto');
    assert.deepEqual(vaciosQueSeEscriben({ ...vacio, numero: '1' }, { tipo: 'CC', numero: '1' }, pareja), ['tipo'], 'solo falta el tipo de ese número');
    assert.deepEqual(vaciosQueSeEscriben({ ...vacio, correo: 'a' }, { correo: 'x' }, pareja), [], 'lo lleno no se toca');
  });
});

describe('«Llenar con IA» · el cliente del agente', () => {
  let servidor: Server;
  let url = '';
  const vistos: { autorizacion: string; cuerpo: string; ruta: string }[] = [];
  let respuesta: { codigo: number; cuerpo: unknown } = { codigo: 200, cuerpo: {} };

  before(async () => {
    servidor = createServer((req, res) => {
      let crudo = '';
      req.on('data', (c: Buffer) => (crudo += c.toString()));
      req.on('end', () => {
        vistos.push({ autorizacion: String(req.headers.authorization), cuerpo: crudo, ruta: `${req.method} ${req.url}` });
        res.writeHead(respuesta.codigo, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(respuesta.cuerpo));
      });
    });
    await new Promise<void>((listo) => servidor.listen(0, '127.0.0.1', () => listo()));
    url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  });
  after(async () => {
    await new Promise<void>((listo) => servidor.close(() => listo()));
  });
  const cliente = () => Object.assign(new ClienteAgenteExtraerDatos({ agenteTokenServicio: TOKEN_AGENTE }), { entorno: { AGENTE_IA_URL: url } });

  it('POST a /interno/extraer-datos con el token de servicio, el número de la conversación y el pedido de seudonimizar; la forma, validada', async () => {
    vistos.length = 0;
    respuesta = { codigo: 200, cuerpo: { propuestos: { nombres: 'Ana', documento: 1000000001, correo: '  ', otra: 'x' }, llamadas: 1, tokens: 77 } };
    const r = await cliente().extraer(42);
    assert.deepEqual(vistos, [{ autorizacion: `Bearer ${TOKEN_AGENTE}`, cuerpo: '{"conversacion":"42","seudonimizar":true}', ruta: `POST ${RUTA_EXTRAER_DATOS_AGENTE}` }]);
    assert.equal(r.seudonimizado, false, 'un agente que no lo confirma queda como no seudonimizado');
    assert.equal(r.propuestos.nombres, 'Ana');
    assert.equal(r.propuestos.documento, null, 'un número no es texto: no se adivina');
    assert.equal(r.propuestos.correo, null);
    assert.ok(!('otra' in r.propuestos));
    assert.equal(r.propuestos.celular, null, 'LLENAR-IA-9NOV: un agente que aún no manda `celular` sigue valiendo');
    assert.deepEqual([r.llamadas, r.tokens], [1, 77]);
  });

  it('401, 404, 429 y una respuesta sin «propuestos»: errores claros (502), nunca datos', async () => {
    const casos: [number, unknown, RegExp][] = [
      [401, { message: 'Token de servicio inválido.' }, /no reconoce la conexión del CRM/],
      [404, { message: 'Cannot POST' }, /no trae «Llenar con IA»: hay que actualizarla/],
      [429, { message: 'Se alcanzó el tope diario de tokens del modelo.', motivo: 'tope_diario' }, /tope diario.*No se guardó nada/],
      [200, { otra: 1 }, /respondió algo que no entendemos/],
    ];
    for (const [codigo, cuerpo, mensaje] of casos) {
      respuesta = { codigo, cuerpo };
      await assert.rejects(cliente().extraer(42), (e: Error & { estadoHttp?: number }) => mensaje.test(e.message) && e.estadoHttp === 502, String(codigo));
    }
  });

  it('B1: un 422 del agente con motivo revocacion es ErrorExtraccionRechazada (su mensaje y motivo); otro 422, un fallo', async () => {
    respuesta = { codigo: 422, cuerpo: { message: 'El cliente revocó.', motivo: 'revocacion' } };
    await assert.rejects(cliente().extraer(42), (e: Error) => e instanceof ErrorExtraccionRechazada && e.motivo === 'revocacion');
    respuesta = { codigo: 422, cuerpo: { message: 'otra cosa', motivo: 'raro' } };
    await assert.rejects(cliente().extraer(42), (e: Error) => e instanceof ErrorAgenteNoDisponible);
  });

  it('una URL del agente que no es de la red interna no recibe el token', async () => {
    const fuera = Object.assign(new ClienteAgenteExtraerDatos({ agenteTokenServicio: TOKEN_AGENTE }), { entorno: { AGENTE_IA_URL: 'https://agente.ejemplo.invalid' } });
    await assert.rejects(fuera.extraer(42), /dirección de la IA está mal configurada/);
  });
});

//*******************************************************************************//
//**** LLENAR-IA-9NOV: el celular escrito (H2) y el acompañante (H1) ****//
//*******************************************************************************//

/** Un lead sin número de WhatsApp: la identidad es `chatwoot:<id del contacto>` y la conversación no trae teléfono. */
async function leadSinNumero(): Promise<{ id: string; conv: number; identidad: string }> {
  const n = siguiente++;
  const contactoId = 70_000 + n;
  const identidad = `chatwoot:${contactoId}`;
  const id = randomUUID();
  await pg.query(`INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado) VALUES ($1,$2,$3,$4,$5,'whatsapp','nuevo')`, [
    id,
    cuentaId,
    cifrador.cifrar('Sin número [EJEMPLO]'),
    cifrador.cifrar(identidad),
    sellador.hash(identidad),
  ]);
  const c: ConvFalsa = { id: n, inbox_id: 4, status: 'open', telefono: null, contactoId };
  chatwoot.convs.push(c);
  convsBase.push(c);
  return { id, conv: n, identidad };
}
const celularDe = (j: any) => j.ficha.datosPersona.campos.find((c: any) => c.clave === 'celular');

describe('«Llenar con IA» · LLENAR-IA-9NOV: el celular que la persona escribió en el chat (H2)', () => {
  it('lo llena aunque haya WhatsApp (cliente y lead): normalizado y cifrado en el celular de contacto; la identidad no se toca', async () => {
    const p = await clienteNueva();
    const l = await leadNuevo();
    agente.propuestos = { celular: '+57 300 123 4567' };
    for (const caso of [
      { sujeto: 'cliente', conv: p.conv, id: p.id, leer: filaCliente },
      { sujeto: 'lead', conv: l.conv, id: l.id, leer: filaLead },
    ]) {
      const antes = await caso.leer(caso.id);
      const r = await llenar(caso.conv);
      assert.equal(r.status, 200, caso.sujeto);
      const j = (await r.json()) as any;
      assert.deepEqual(j.llenados, ['celular'], caso.sujeto);
      const f = await caso.leer(caso.id);
      assert.equal(abrir(f['celular_contacto_cifrado']), '3001234567', `${caso.sujeto}: normalizado`);
      assert.match(String(f['celular_contacto_cifrado']), /^v1\./, `${caso.sujeto}: cifrado`);
      assert.equal(f['telefono_cifrado'], antes['telefono_cifrado'], `${caso.sujeto}: la identidad no se toca`);
      assert.equal(f['telefono_hash'], antes['telefono_hash']);
      assert.deepEqual([celularDe(j).valor, celularDe(j).fuente], ['3001234567', 'ficha'], 'el escrito manda sobre el de WhatsApp');
      const a = (await auditorias()).at(-1)!;
      assert.deepEqual(a.despues.claves, ['celular']);
      assert.ok(!JSON.stringify(a).includes('3001234567'), 'la auditoría no lleva el número');
    }
  });

  it('no lo pisa si ya hay celular de contacto; tampoco el que la asesora escribe mientras la IA lee', async () => {
    const p = await clienteNueva();
    await pg.query(`UPDATE clientes SET celular_contacto_cifrado = $2 WHERE id = $1`, [p.id, cifrador.cifrar('3009998888')]);
    agente.propuestos = { celular: '3001234567', correo: 'cel@ejemplo.invalid' };
    const j = (await (await llenar(p.conv)).json()) as any;
    assert.deepEqual(j.llenados, ['correo']);
    assert.equal(abrir((await filaCliente(p.id))['celular_contacto_cifrado']), '3009998888');

    const l = await leadNuevo();
    agente.propuestos = { celular: '3001234567', correo: 'ia@ejemplo.invalid' };
    agente.mientras = async () => {
      await pg.query(`UPDATE leads SET celular_contacto_cifrado = $2 WHERE id = $1`, [l.id, cifrador.cifrar('3007776666')]);
    };
    const k = (await (await llenar(l.conv)).json()) as any;
    assert.deepEqual(k.llenados, ['correo']);
    assert.equal(abrir((await filaLead(l.id))['celular_contacto_cifrado']), '3007776666');
  });

  it('un celular propuesto que no vale (corto, un usuario) va a revisar con la regla del PATCH; lo demás se guarda', async () => {
    for (const celular of ['300 123', 'chatwoot:1887']) {
      const p = await clienteNueva();
      agente.propuestos = { celular, correo: 'otro@ejemplo.invalid' };
      const j = (await (await llenar(p.conv)).json()) as any;
      assert.deepEqual(j.llenados, ['correo'], celular);
      assert.deepEqual(j.para_revisar, [{ clave: 'celular', motivo: CELULAR_CONTACTO_INVALIDO }], celular);
      assert.equal((await filaCliente(p.id))['celular_contacto_cifrado'], null);
      assert.ok(!JSON.stringify(j.para_revisar).includes(celular), 'sin el valor');
    }
  });

  it('un documento con las cifras del celular propuesto va a revisar (S3/S4); el celular se guarda', async () => {
    const p = await clienteNueva();
    agente.propuestos = { tipo_documento: 'CC', documento: '3005556666', celular: '3005556666' };
    const j = (await (await llenar(p.conv)).json()) as any;
    assert.deepEqual(j.llenados, ['celular']);
    const motivos = Object.fromEntries(j.para_revisar.map((x: any) => [x.clave, x.motivo]));
    assert.equal(motivos.documento, MOTIVO_CELULAR);
    assert.equal(motivos.tipo_documento, 'Va junto con «Documento», que hay que revisar.');
    assert.equal((await filaCliente(p.id))['documento_cifrado'], null);
  });

  it('un lead sin número de WhatsApp (identidad chatwoot:): la IA llena el celular y la ficha lo muestra, nunca `chatwoot:`', async () => {
    const l = await leadSinNumero();
    const vacia = await ficha(l.conv);
    assert.equal(vacia.datosPersona.campos.find((c: any) => c.clave === 'celular').valor, null);
    agente.propuestos = { celular: '3104445555', nombres: 'Lucía' };
    const j = (await (await llenar(l.conv)).json()) as any;
    assert.deepEqual(j.llenados, ['nombres', 'celular']);
    assert.deepEqual([celularDe(j).valor, celularDe(j).fuente], ['3104445555', 'ficha']);
    assert.ok(!JSON.stringify(j).includes('chatwoot:'));
    assert.equal(cifrador.descifrar(String((await filaLead(l.id))['telefono_cifrado'])), l.identidad, 'la identidad sigue igual');
  });

  it('un agente viejo, sin `celular` en lo que propone: nada se rompe y el celular queda vacío', async () => {
    assert.equal(leerExtraccion({ propuestos: { correo: 'viejo@ejemplo.invalid' } }).propuestos.celular, null);
    // un marcador que el agente no repuso nunca llega a la ficha; el agente confirma si seudonimizó.
    const conMarcador = leerExtraccion({ propuestos: { nombres: '[NOMBRE_1] [NOMBRE_2]', documento: '[DOC_1]', correo: 'ana@ejemplo.invalid' }, seudonimizado: true });
    assert.equal(conMarcador.propuestos.nombres, null);
    assert.equal(conMarcador.propuestos.documento, null);
    assert.equal(conMarcador.propuestos.correo, 'ana@ejemplo.invalid');
    assert.equal(conMarcador.seudonimizado, true);
    const p = await clienteNueva();
    agente.crudo = { propuestos: { correo: 'viejo@ejemplo.invalid' }, llamadas: 1, tokens: 5 };
    const r = await llenar(p.conv);
    assert.equal(r.status, 200);
    const j = (await r.json()) as any;
    assert.deepEqual([j.llenados, j.para_revisar], [['correo'], []]);
    assert.equal((await filaCliente(p.id))['celular_contacto_cifrado'], null);
    assert.deepEqual([celularDe(j).valor, celularDe(j).fuente], [p.tel, 'whatsapp'], 'sigue el de WhatsApp');
  });
});



describe('«Llenar con IA» sin sesión, cuando la IA confirma una cita (agenda-ia:llenar-ficha)', () => {
  const casosFicha = () => app.get(CasosFichaContacto);
  const reservaId = '0b8f8a51-6a3e-4c3e-9a51-2f7d5c1e0d22';

  it('lee la conversación con el token del CRM (sin sesión), llena solo lo vacío y lo audita con origen agenda_ia, sin usuario de Chatwoot ni valores', async () => {
    const l = await leadNuevo();
    agente.propuestos = { nombres: 'Sofía', primer_apellido: 'Ejemplo', tipo_documento: 'CC', documento: '5399022201' };
    chatwoot.peticiones.length = 0;
    const r = await casosFicha().llenarDesdeAgendaIa(l.conv, reservaId);
    assert.deepEqual(r.llenados, ['nombres', 'primer_apellido', 'tipo_documento', 'documento']);
    assert.deepEqual(agente.pedidos, [l.conv]);
    assert.ok(!chatwoot.peticiones.some((x) => x.startsWith('GET /api/v1/profile')), 'no hay sesión que comprobar');
    assert.ok(chatwoot.peticiones.some((x) => x === `GET /api/v1/accounts/1/conversations/${l.conv}`), 'la conversación, con el token del CRM');
    const f = await filaLead(l.id);
    assert.equal(abrir(f['documento_cifrado']), '5399022201');
    const a = (await auditorias()).at(-1)!;
    assert.deepEqual(a.despues, {
      chatwootConversacionId: l.conv,
      chatwootUsuarioId: null,
      origen: 'agenda_ia',
      reservaId,
      claves: ['nombres', 'primer_apellido', 'tipo_documento', 'documento'],
      paraRevisar: [],
      tokens: 1234,
      seudonimizado: false,
    });
    for (const valor of ['Sofía', '5399022201']) assert.ok(!JSON.stringify(a).includes(valor), valor);
    // Repetido (la cola lo reintenta): solo llena lo vacío, así que lo ya escrito no se vuelve a escribir.
    const otra = await casosFicha().llenarDesdeAgendaIa(l.conv, reservaId);
    assert.deepEqual(otra.llenados, []);
    assert.equal(abrir((await filaLead(l.id))['documento_cifrado']), '5399022201');
  });

  it('las mismas puertas que el botón: IA en pausa, bandeja fuera del CRM, sin persona; no se llama al modelo', async () => {
    const fuera = await clienteNueva({}, { inbox_id: 6 });
    await conBandejas('4', () => assert.rejects(casosFicha().llenarDesdeAgendaIa(fuera.conv, reservaId), (e: unknown) => e instanceof ErrorDatosFicha && e.errores['general'] === AVISO_LLENAR_BANDEJA_FUERA));
    await assert.rejects(casosFicha().llenarDesdeAgendaIa(59, reservaId), (e: unknown) => e instanceof ErrorDatosFicha && e.errores['general'] === AVISO_SIN_PERSONA);
    const p = await clienteNueva();
    await pg.query(`UPDATE ajustes_cuenta SET bot_pausado = true WHERE cuenta_id = $1`, [cuentaId]);
    try {
      await assert.rejects(casosFicha().llenarDesdeAgendaIa(p.conv, reservaId), (e: unknown) => e instanceof ErrorDatosFicha && e.errores['general'] === AVISO_LLENAR_PAUSA);
    } finally {
      await pg.query(`UPDATE ajustes_cuenta SET bot_pausado = false WHERE cuenta_id = $1`, [cuentaId]);
    }
    assert.deepEqual(agente.pedidos, [], 'el agente no se llama');
  });

  it('con «Llenar con IA» apagado (CRM_FICHA_LLENAR_IA) no hace nada; el trabajo de la cola lo da por omitido y no reintenta', async () => {
    const p = await clienteNueva();
    const apagado = await levantarPanel(pg, chatwoot, null, {}, { cifrador, proveedores: [{ provide: CLIENTE_EXTRAER_DATOS, useValue: agente }] });
    try {
      await assert.rejects(apagado.app.get(CasosFichaContacto).llenarDesdeAgendaIa(p.conv, reservaId), /apagado/);
      const efectos = Object.assign(new EfectosConfirmacionAgendaIa(null, null, apagado.app.get(CasosFichaContacto)), { entorno: { [INTERRUPTOR_LLENAR_FICHA_AGENDA_IA]: 'encendido' } });
      assert.equal((await efectos.trabajoLlenarFicha({ conversacionId: String(p.conv), reservaId })).estado, 'omitido');
    } finally {
      await apagado.app.close();
    }
    assert.deepEqual(agente.pedidos, []);
  });

  it('el trabajo con la ficha de verdad llena y, si el agente falla, lanza para que la cola reintente', async () => {
    const l = await leadNuevo();
    const efectos = Object.assign(new EfectosConfirmacionAgendaIa(null, null, casosFicha()), { entorno: { [INTERRUPTOR_LLENAR_FICHA_AGENDA_IA]: 'encendido' } });
    agente.falla = new ErrorAgenteNoDisponible('El agente de IA no responde [EJEMPLO]');
    await assert.rejects(efectos.trabajoLlenarFicha({ conversacionId: String(l.conv), reservaId }), /no responde/);
    agente.falla = null;
    agente.propuestos = { nombres: 'Lucía', primer_apellido: 'Ejemplo' };
    assert.deepEqual(await efectos.trabajoLlenarFicha({ conversacionId: String(l.conv), reservaId }), { estado: 'hecho', llenados: 2, paraRevisar: 0 });
  });
});
