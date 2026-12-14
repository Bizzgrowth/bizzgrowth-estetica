#!/usr/bin/env node
/**
 * Sandbox del agente de IA (entorno LOCAL): escribes como cliente en una página web y ves en vivo lo que hace el agente
 * real con el modelo real: sus respuestas, las etiquetas, si la conversación sigue con la IA o pasó a una asesora, las
 * notas internas que deja y los datos que va tomando para agendar. Con el modo asesora se prueba el traspaso: tomar el
 * control (la IA calla), escribir como asesora y devolverla a la IA (que retoma con lo que se habló).
 * «Reiniciar» borra la conversación y el contacto en Chatwoot y libera sus reservas, para volver a empezar.
 *
 *   node ops/sandbox/servidor.mjs      → http://localhost:4180
 *
 * Usa las credenciales del .env de la raíz del repositorio (las deja instalar.sh y ops/chatwoot/configurar.sh;
 * requiere AGENTE_SANDBOX=1 en ese .env). Solo escribe en una bandeja de tipo API (Channel::Api), que nunca sale a WhatsApp: si la bandeja
 * configurada no lo es, se niega. Sin dependencias (Node ≥ 20). Solo datos inventados: cada mensaje va al modelo.
 *
 * R3-C (r1/rendimiento.md):
 *  · el panel lee el estado del agente por HTTP (`GET /sandbox/…` del agente, que solo existe con AGENTE_SANDBOX=1), sin
 *    ningún `docker exec` (R-04, R-10: cada uno costaba 1,45 s);
 *  · escucha en 127.0.0.1 y en ::1 (R-03: en Windows «localhost» prueba primero ::1 y perdía 2 s por petición);
 *  · `/api/pulso` es el sondeo barato (una sola consulta al agente): la página solo pide la conversación entera cuando
 *    algo cambió (R-05, R-09).
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = dirname(fileURLToPath(import.meta.url));
const ENV_RAIZ = process.env.SANDBOX_ENV || join(AQUI, '..', '..', '.env');

function leerEnv(ruta) {
  if (!existsSync(ruta)) return {};
  return Object.fromEntries(
    readFileSync(ruta, 'utf8')
      .split('\n')
      .filter((l) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(l))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
  );
}
const LOCAL = leerEnv(ENV_RAIZ);
// R-03: 127.0.0.1 y no «localhost» (los puertos de Docker se publican solo en IPv4; «localhost» prueba antes ::1).
const C = {
  puerto: Number(process.env.SANDBOX_PUERTO || 4180),
  cwUrl: (process.env.SANDBOX_CHATWOOT_URL || `http://127.0.0.1:${LOCAL.CHATWOOT_PUERTO || 3010}`).replace(/\/$/, ''),
  cwToken: process.env.SANDBOX_CHATWOOT_TOKEN || LOCAL.CHATWOOT_TOKEN || '',
  cwCuenta: process.env.SANDBOX_CHATWOOT_CUENTA || '1',
  bandeja: Number(process.env.SANDBOX_BANDEJA || LOCAL.CHATWOOT_INBOX_ID || 1),
  crmUrl: (process.env.SANDBOX_CRM_URL || `http://127.0.0.1:${LOCAL.API_PUERTO || 4000}/api`).replace(/\/$/, ''),
  crmCorreo: process.env.SANDBOX_CRM_CORREO || LOCAL.SEED_OWNER_EMAIL || 'owner@crm.local',
  crmClave: process.env.SANDBOX_CRM_CLAVE || LOCAL.SEED_OWNER_PASSWORD || '',
  crmCuenta: process.env.SANDBOX_CRM_CUENTA || LOCAL.CUENTA_CRM || '',
  agenteUrl: (process.env.SANDBOX_AGENTE_URL || `http://127.0.0.1:${LOCAL.AGENTE_PUERTO || 4100}`).replace(/\/$/, ''),
};

// ── Chatwoot ─────────────────────────────────────────────────────────────────────────────────────────────────
async function cw(metodo, ruta, cuerpo) {
  const r = await fetch(`${C.cwUrl}/api/v1/accounts/${C.cwCuenta}${ruta}`, {
    method: metodo,
    headers: { api_access_token: C.cwToken, 'Content-Type': 'application/json' },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`Chatwoot ${metodo} ${ruta} → ${r.status} ${t.slice(0, 160)}`);
  return t ? JSON.parse(t) : {};
}

let bandejaOk = null;
async function verificarBandeja() {
  if (bandejaOk) return bandejaOk;
  const d = await cw('GET', '/inboxes');
  const b = (d.payload ?? d).find((x) => Number(x.id) === C.bandeja);
  if (!b) throw new Error(`la bandeja ${C.bandeja} no existe en Chatwoot`);
  if (b.channel_type !== 'Channel::Api') throw new Error(`la bandeja ${C.bandeja} («${b.name}») es ${b.channel_type}: el sandbox solo escribe en una bandeja API, que no sale a WhatsApp`);
  bandejaOk = { id: b.id, nombre: b.name, canal: b.channel_type };
  return bandejaOk;
}

// ── CRM (solo para «Reiniciar»: liberar las reservas de la conversación) ──────────────────────────────────────
let tokenCrm = null;
async function crm(metodo, ruta, cuerpo, reintento = true) {
  if (!tokenCrm) {
    const r = await fetch(`${C.crmUrl}/sesion`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: C.crmCorreo, contrasena: C.crmClave }) });
    if (!r.ok) throw new Error(`CRM: no se pudo iniciar sesión (${r.status})`);
    tokenCrm = (await r.json()).accessToken;
  }
  const r = await fetch(`${C.crmUrl}${ruta}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${tokenCrm}`, 'X-Cuenta-Id': C.crmCuenta, 'Content-Type': 'application/json' },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  if (r.status === 401 && reintento) {
    tokenCrm = null;
    return crm(metodo, ruta, cuerpo, false);
  }
  const t = await r.text();
  if (!r.ok) throw new Error(`CRM ${metodo} ${ruta} → ${r.status} ${t.slice(0, 160)}`);
  return t ? JSON.parse(t) : {};
}
async function reservasDe(conv) {
  const d = await crm('GET', '/agenda-ia/reservas');
  const items = Array.isArray(d) ? d : (d.items ?? []);
  return items.filter((r) => String(r.conversacionId) === String(conv)).map((r) => ({ id: r.id, estado: r.estado, inicio: r.inicio, servicio: r.servicio ?? null }));
}

// ── El agente: su estado por HTTP (solo lectura; el agente lo ofrece solo con AGENTE_SANDBOX=1) ───────────────
const SIN_MODO_SANDBOX = 'El agente no tiene encendido el modo sandbox. Vuelve a levantarlo con docker compose (con AGENTE_SANDBOX=1 en el .env; solo para pruebas locales).';
/** `{ datos }` o `{ error }` (legible). Nunca lanza: el chat no depende del panel. */
async function agente(ruta, plazoMs = 3000) {
  try {
    const r = await fetch(`${C.agenteUrl}${ruta}`, { signal: AbortSignal.timeout(plazoMs) });
    if (r.status === 404) return { error: SIN_MODO_SANDBOX };
    if (!r.ok) return { error: `El agente respondió con un error (${r.status}).` };
    return { datos: await r.json() };
  } catch {
    return { error: `El agente no responde en ${C.agenteUrl}.` };
  }
}
const idValido = (conv) => Number.isInteger(conv) && conv > 0;

// ── Casos ────────────────────────────────────────────────────────────────────────────────────────────────────
async function nueva(nombre) {
  await verificarBandeja();
  // Teléfono inventado del rango +57 390 999 … (NDC 390 sin asignar en Colombia): nunca es de una persona real.
  const telefono = `+57390999${String(Math.floor(Math.random() * 10_000)).padStart(4, '0')}`;
  const c = await cw('POST', '/contacts', { name: nombre || 'Cliente de prueba', phone_number: telefono, inbox_id: C.bandeja });
  const contacto = c.payload?.contact ?? c;
  const ci = await cw('POST', `/contacts/${contacto.id}/contact_inboxes`, { inbox_id: C.bandeja, source_id: telefono.replace('+', '') });
  const conv = await cw('POST', '/conversations', { source_id: ci.source_id, inbox_id: C.bandeja, contact_id: contacto.id, status: 'pending' });
  return { conversacion: conv.id, contacto: contacto.id, telefono, nombre: contacto.name };
}

async function enviar(conv, texto) {
  await verificarBandeja();
  const m = await cw('POST', `/conversations/${conv}/messages`, { content: texto, message_type: 'incoming', private: false });
  return { id: m.id };
}

// ── Asesora: tomar el control, escribirle al cliente y devolverla a la IA ─────────────────────────────────
// Lo mismo que hace una persona del equipo en Chatwoot: pasar la conversación a «abierta» (la IA calla), escribir como
// persona (el agente lo lee como «asesora» al retomar) y volver a «pendiente», que es la vuelta al bot (equivale a «Que
// siga la IA»: si lo último es del cliente, la IA lo responde ya con todo el contexto).
async function asesora(conv, accion, texto) {
  await verificarBandeja();
  const c = await cw('GET', `/conversations/${conv}`);
  if (Number(c.inbox_id) !== C.bandeja) throw new Error('la conversación no es de la bandeja del sandbox');
  if (accion === 'tomar') return cw('POST', `/conversations/${conv}/toggle_status`, { status: 'open' });
  if (accion === 'devolver') return cw('POST', `/conversations/${conv}/toggle_status`, { status: 'pending' });
  if (accion === 'escribir') {
    if (!texto || !String(texto).trim()) throw new Error('falta el texto');
    const m = await cw('POST', `/conversations/${conv}/messages`, { content: String(texto), message_type: 'outgoing', private: false });
    return { id: m.id };
  }
  throw new Error(`acción desconocida: ${accion}`);
}

const TIPO = { 0: 'cliente', 1: 'saliente', 2: 'actividad', 3: 'plantilla', incoming: 'cliente', outgoing: 'saliente', activity: 'actividad', template: 'plantilla' };
/** La conversación entera: Chatwoot (2 lecturas) y el estado del agente (1), las tres a la vez. */
async function conversacion(conv) {
  if (!idValido(conv)) throw new Error('conversación inválida');
  const [c, m, a] = await Promise.all([cw('GET', `/conversations/${conv}`), cw('GET', `/conversations/${conv}/messages`), agente(`/sandbox/conversaciones/${conv}`)]);
  const mensajes = (m.payload ?? [])
    .sort((x, y) => x.id - y.id)
    .map((x) => {
      const tipo = TIPO[x.message_type] ?? String(x.message_type);
      const quien = x.sender?.type === 'agent_bot' ? 'IA' : x.sender?.type === 'user' ? (x.sender?.name ?? 'persona') : null;
      // Un saliente de una persona (no del bot) es lo que escribió la asesora.
      const t = x.private ? 'nota' : tipo === 'saliente' && x.sender?.type === 'user' ? 'asesora' : tipo;
      return { id: x.id, tipo: t, quien, texto: x.content ?? '', hora: x.created_at, adjuntos: (x.attachments ?? []).map((y) => y.file_type) };
    });
  return {
    conversacion: c.id,
    estado: c.status,
    etiquetas: c.labels ?? [],
    asignada: c.meta?.assignee?.name ?? null,
    equipo: c.meta?.team?.name ?? null,
    contacto: { id: c.meta?.sender?.id, nombre: c.meta?.sender?.name, telefono: c.meta?.sender?.phone_number },
    mensajes,
    // Lo que sabe el agente (datos para agendar con su valor, agenda, último turno y ráfaga), o por qué no se pudo leer.
    agente: a.datos ?? null,
    errorAgente: a.error ?? null,
  };
}

/** El sondeo barato: solo la ráfaga y una «versión» que cambia cuando el agente hace algo. Una lectura al agente. */
async function pulso(conv) {
  if (!idValido(conv)) throw new Error('conversación inválida');
  const a = await agente(`/sandbox/conversaciones/${conv}/pulso`, 1500);
  return a.datos ? { disponible: true, version: a.datos.version, rafaga: a.datos.rafaga } : { disponible: false, error: a.error };
}

async function reiniciar(conv) {
  await verificarBandeja();
  const hecho = { reservasLiberadas: 0, conversacionBorrada: false, contactoBorrado: false };
  try {
    for (const r of await reservasDe(conv)) {
      if (r.estado === 'apartada' || r.estado === 'confirmada') {
        await crm('POST', `/agenda-ia/reservas/${r.id}/liberar`, { nota: 'sandbox: reinicio de la prueba' });
        hecho.reservasLiberadas += 1;
      }
    }
  } catch (e) {
    hecho.errorCrm = e.message;
  }
  let contacto = null;
  try {
    const c = await cw('GET', `/conversations/${conv}`);
    if (Number(c.inbox_id) !== C.bandeja) throw new Error('la conversación no es de la bandeja del sandbox: no se borra');
    contacto = c.meta?.sender?.id ?? null;
    await cw('DELETE', `/conversations/${conv}`);
    hecho.conversacionBorrada = true;
  } catch (e) {
    hecho.errorChatwoot = e.message;
  }
  if (contacto) {
    try {
      await cw('DELETE', `/contacts/${contacto}`);
      hecho.contactoBorrado = true;
    } catch (e) {
      hecho.errorContacto = e.message;
    }
  }
  return hecho;
}

// ── Salud de la cadena: ¿el agente responde, llega al CRM y le quedan tokens? ─────────────────────────────────
// el CRM se recreó sin su archivo local (red y claves) y el agente dejó de llegar a él: cada mensaje
// agotaba los reintentos y pasaba a una persona sin responder.: el tope diario de tokens se agotó con los bancos de
// prueba. Las dos cosas las comprueba el propio agente (GET /sandbox/salud: con su token y su base) y aquí solo se leen.
const RESERVA_TOKENS_TURNO = 15_000; // llm/agente-llm.ts: lo que un turno aparta antes de llamar al modelo.
async function salud() {
  let vivo;
  try {
    const r = await fetch(`${C.agenteUrl}/salud`, { signal: AbortSignal.timeout(4000) });
    vivo = { ok: r.ok, detalle: r.ok ? 'responde' : `responde ${r.status}` };
  } catch {
    vivo = { ok: false, detalle: `no responde en ${C.agenteUrl}` };
  }
  if (!vivo.ok) return { agente: vivo, crm: { ok: false, detalle: 'sin agente' }, consumo: { ok: false, detalle: 'sin agente' } };
  const a = await agente('/sandbox/salud', 7000);
  if (!a.datos) return { agente: vivo, crm: { ok: false, detalle: a.error }, consumo: { ok: false, detalle: 'no se pudo leer' } };
  const { crm: c, consumo: k } = a.datos;
  const crmSalud = c.ok
    ? { ok: true, detalle: 'conectado' }
    : c.estado === 401
      ? { ok: false, detalle: 'el CRM rechaza el token del agente (¿el CRM se levantó sin crm-local.env?)' }
      : { ok: false, detalle: `sin conexión (${c.estado ?? c.error ?? 'sin respuesta'}): levanta el CRM con «docker compose up -d» en la raíz, que incluye docker-compose.override.yml` };
  const mil = (n) => `${Math.round(n / 1000).toLocaleString('es-CO')} mil`;
  let consumo;
  if (k.gastado === null) consumo = { ok: false, detalle: 'no se pudo leer el consumo' };
  else if (k.gastado + RESERVA_TOKENS_TURNO > k.tope) consumo = { ok: false, detalle: `tope diario alcanzado (${mil(k.gastado)} de ${mil(k.tope)} tokens hoy): la IA pasa todo a personas hasta la medianoche; sube LLM_TOKENS_DIA_LOCAL y vuelve a levantar el agente` };
  else consumo = { ok: true, detalle: `(${mil(k.gastado)} de ${mil(k.tope)} tokens hoy)` };
  return { agente: vivo, crm: crmSalud, consumo };
}

function horaBogota() {
  return new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }).format(new Date());
}

// ── HTTP ─────────────────────────────────────────────────────────────────────────────────────────────────────
async function leerCuerpo(r) {
  const partes = [];
  for await (const p of r) partes.push(p);
  return partes.length ? JSON.parse(Buffer.concat(partes).toString('utf8')) : {};
}
const json = (s, datos, codigo = 200) => {
  s.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  s.end(JSON.stringify(datos));
};

async function atender(r, s) {
  const url = new URL(r.url, 'http://localhost');
  try {
    if (r.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      s.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return s.end(readFileSync(join(AQUI, 'index.html')));
    }
    if (r.method === 'GET' && url.pathname === '/api/estado') {
      let bandeja = null;
      let error = null;
      const [laSalud] = await Promise.all([
        salud(),
        verificarBandeja().then(
          (b) => (bandeja = b),
          (e) => (error = e.message),
        ),
      ]);
      return json(s, { bandeja, error, hora: horaBogota(), chatwoot: C.cwUrl, crm: C.crmUrl.replace(/\/api$/, ''), salud: laSalud });
    }
    if (r.method === 'POST' && url.pathname === '/api/nueva') return json(s, await nueva((await leerCuerpo(r)).nombre));
    if (r.method === 'POST' && url.pathname === '/api/enviar') {
      const { conversacion: conv, texto } = await leerCuerpo(r);
      if (!conv || !String(texto ?? '').trim()) return json(s, { error: 'faltan la conversación o el texto' }, 400);
      return json(s, await enviar(Number(conv), String(texto).trim().slice(0, 2000)));
    }
    if (r.method === 'GET' && url.pathname === '/api/conversacion') return json(s, await conversacion(Number(url.searchParams.get('id'))));
    if (r.method === 'GET' && url.pathname === '/api/pulso') return json(s, await pulso(Number(url.searchParams.get('id'))));
    if (r.method === 'POST' && url.pathname === '/api/asesora') {
      const b = await leerCuerpo(r);
      return json(s, await asesora(Number(b.conversacion), b.accion, b.texto));
    }
    if (r.method === 'POST' && url.pathname === '/api/reiniciar') return json(s, await reiniciar(Number((await leerCuerpo(r)).conversacion)));
    return json(s, { error: 'ruta desconocida' }, 404);
  } catch (e) {
    return json(s, { error: String(e.message ?? e).slice(0, 300) }, 500);
  }
}

// R-03: en las dos direcciones de esta máquina, y solo en ellas (nunca en la red). «localhost» en Windows prueba primero
// ::1; si ahí no hay nadie, cada petición que no viene del navegador pierde 2 s antes de probar 127.0.0.1.
// (pruebas): SANDBOX_ESCUCHA cambia esas direcciones (separadas por comas) SOLO para el contenedor del entorno de
// pruebas en un contenedor, que escucha en la red de Docker.
const DIRECCIONES = (process.env.SANDBOX_ESCUCHA || '127.0.0.1,::1').split(',').map((d) => d.trim()).filter(Boolean);
let escuchando = 0;
for (const direccion of DIRECCIONES) {
  const servidor = createServer(atender);
  servidor.on('error', (e) => {
    // Una máquina sin IPv6 no tiene ::1: basta con 127.0.0.1. Lo demás (puerto ocupado) sí es un error.
    if (direccion === '::1' && ['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EINVAL'].includes(e.code)) return;
    console.error(`No se pudo escuchar en ${direccion}:${C.puerto}: ${e.message}`);
    process.exitCode = 1;
  });
  servidor.listen(C.puerto, direccion, () => {
    escuchando += 1;
    if (escuchando === 1) {
      console.log(`Sandbox del agente → http://localhost:${C.puerto}`);
      if (!C.cwToken) console.log(`AVISO: sin token de Chatwoot (CHATWOOT_TOKEN en ${ENV_RAIZ} o SANDBOX_CHATWOOT_TOKEN).`);
    }
  });
}
