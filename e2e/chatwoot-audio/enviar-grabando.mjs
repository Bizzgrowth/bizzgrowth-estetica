// AUDIO: prueba de regresión, con navegador real, de «grabar una nota de voz en Chatwoot y pulsar Enviar».
//
// «cuando él empieza a grabar el audio, simplemente con el botón de enviar se envíe el audio
// que él grabe». Lo resuelve frontend-crm/public/chatwoot/audio-guardia.js (lo carga cargador.js desde
// DASHBOARD_SCRIPTS). Esta prueba hace lo que hace la asesora: abre la conversación, pulsa el micrófono, «habla»
// (micrófono simulado de Chromium) y pulsa «Enviar» con el ratón donde SE VE (dentro de la caja y sin nada encima), o
// Enter. Juzga por la API de Chatwoot si salió un mensaje con audio. Escenario «mudo»: micrófono en silencio digital; no
// debe salir nada y debe verse el aviso. Escenario «texto»: sin grabar, escribe y pulsa «Enviar» con el ratón; debe salir
// ese texto. Medido en producción (bandeja 5, panel «Contacto» abierto, 1366×768, 1440×900 y 1920×1080 al
// 125 %): con el guardia de entonces «Enviar» quedaba fuera de la caja mientras se grababa (0 px a la vista), y también
// sin grabar a 1366×768 y a 1920×1080 al 125 %, así que una persona no tenía dónde pulsar.
//
// Solo en una bandeja Channel::Api (sin salida a WhatsApp) y con un contacto sintético +57 300 999 9NNN que el script
// busca o crea. Aborta si la bandeja no es Channel::Api, si es la 4 o si el teléfono no es de ese rango.
// Las credenciales se leen de CRED (archivo fuera de git, formato CLAVE=valor) y nunca se imprimen.
//
// Uso (producción, bandeja 5 «WhatsApp CRM»):
//   CW=https://chat.ejemplo.invalid CRED=~/.config/bizzgrowth-crm/credenciales-e2e.txt \
//   VAR_EMAIL=CHATWOOT_ADMIN_EMAIL VAR_CLAVE=CHATWOOT_ADMIN_PASSWORD CUENTA=1 BANDEJA=5 TELEFONO=+573009999801 \
//   node e2e/chatwoot-audio/enviar-grabando.mjs
// Opcionales:
//   GUARDIA=frontend-crm/public/chatwoot/audio-guardia.js  quita el guardia que cargó la página e inyecta este archivo
//                                                          (para probar un cambio sin desplegar)
//   SIN_GUARDIA=1             quita el guardia de la página y no pone ninguno (Chatwoot tal cual: referencia)
//   ESCENARIOS=raton,enter    (por defecto todos: ver ESCENARIOS abajo)
//   VIEWPORT=1366x768 ESCALA=1.25 (zoom del 125 %: el viewport se divide por la escala, como en Windows)
//   CANAL=chrome              Google Chrome instalado en vez del Chromium de Playwright
//   SALIDA=/ruta              capturas y resultado.json (por defecto, una carpeta temporal)
//   PANEL=abierto|cerrado     el panel «Contacto» como lo tenga la asesora (solo en esta página; lo que Chatwoot
//                             guarde de ui_settings lleva los valores reales de la cuenta)
//   SIDEBAR=200               ancho del menú lateral (200 = el de las asesoras; AutoIA lo tiene en 320), igual que PANEL
//   AJUSTES_LOCALES=1         (Chatwoot local, sin DASHBOARD_SCRIPTS) carga cargador.js y todos los ajustes desde
//                             AJUSTES_DIR (por defecto frontend-crm/public/chatwoot de este repo), como en producción:
//                             así la fila tiene también los botones de la IA de botones-ia.js
//   SESION=/ruta.json         guarda la sesión (fuera de git) para la siguiente corrida; CERRAR_SESION=1 la cierra
// Escenario «texto» (enviar texto con el ratón, panel «Contacto» abierto), en las dos pantallas medidas:
//   … PANEL=abierto VIEWPORT=1366x768 ESCENARIOS=texto node e2e/chatwoot-audio/enviar-grabando.mjs
//   … PANEL=abierto VIEWPORT=1920x1080 ESCALA=1.25 ESCENARIOS=texto node e2e/chatwoot-audio/enviar-grabando.mjs
// Sale con 0 si todos los escenarios dan lo esperado y con 1 si no.
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// Playwright: el de PLAYWRIGHT_DIR (carpeta con node_modules/playwright) o, sin ella, el global (`npm root -g`).
const raizPlaywright = process.env.PLAYWRIGHT_DIR
  ? `${process.env.PLAYWRIGHT_DIR}/noop.js`
  : `${execSync('npm root -g').toString().trim()}/noop.js`;
const require = createRequire(raizPlaywright);
const { chromium } = require('playwright');

const CW = (process.env.CW ?? 'http://localhost:3000').replace(/\/$/, '');
const CUENTA = Number(process.env.CUENTA);
const BANDEJA = Number(process.env.BANDEJA);
const TELEFONO = process.env.TELEFONO ?? '';
const GUARDIA = process.env.GUARDIA;
const SIN_GUARDIA = process.env.SIN_GUARDIA === '1';
const [ANCHO, ALTO] = (process.env.VIEWPORT ?? '1440x900').split('x').map(Number);
const ESCALA = Number(process.env.ESCALA ?? '1');
const SALIDA = process.env.SALIDA ?? mkdtempSync(join(tmpdir(), 'chatwoot-audio-'));
const SESION = process.env.SESION;
const AJUSTES_DIR = process.env.AJUSTES_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '../../frontend-crm/public/chatwoot');
const AJUSTES_LOCALES = process.env.AJUSTES_LOCALES === '1';
const PANEL = process.env.PANEL;
/** Ancho del menú lateral de Chatwoot (56–320; por defecto 200, el de las asesoras; AutoIA lo tiene en 320). */
const SIDEBAR = process.env.SIDEBAR ? Number(process.env.SIDEBAR) : null;
mkdirSync(SALIDA, { recursive: true });

// ── puertas: nunca la bandeja 4, nunca un número fuera del rango sintético ──
const fallar = (m) => { console.error(`ABORTA: ${m}`); process.exit(2); };
/** Dentro de la corrida (ya con navegador y quizá con sesión): se lanza para que `finally` cierre la sesión abierta. */
class Aborto extends Error {}
const abortar = (m) => { throw new Aborto(m); };
if (!Number.isInteger(CUENTA) || !Number.isInteger(BANDEJA)) fallar('faltan CUENTA y BANDEJA');
if (BANDEJA === 4) fallar('la bandeja 4 es la de clientes reales: nunca se prueba ahí (en ningún Chatwoot)');
if (!/^\+573009999\d{3}$/.test(TELEFONO)) fallar('TELEFONO debe ser +57 300 999 9NNN (sintético), p. ej. +573009999801');
if (GUARDIA && SIN_GUARDIA) fallar('GUARDIA y SIN_GUARDIA a la vez');
if (PANEL && PANEL !== 'abierto' && PANEL !== 'cerrado') fallar('PANEL es abierto o cerrado');
if (SIDEBAR !== null && !(SIDEBAR >= 56 && SIDEBAR <= 320)) fallar('SIDEBAR va de 56 a 320 (Chatwoot: components-next/sidebar/provider.js)');
if (AJUSTES_LOCALES && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(CW)) fallar('AJUSTES_LOCALES solo con el Chatwoot local (localhost): producción ya los carga');
const cred = Object.fromEntries(readFileSync(process.env.CRED ?? fallar('falta CRED'), 'utf8').split('\n')
  .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const EMAIL = cred[process.env.VAR_EMAIL ?? 'CW_EMAIL'];
const CLAVE = cred[process.env.VAR_CLAVE ?? 'CW_CLAVE'];
if (!EMAIL || !CLAVE) fallar('CRED no tiene el correo o la clave (VAR_EMAIL / VAR_CLAVE)');

/**
 * Cada escenario: qué hace la asesora y qué se espera.
 *  espera  ms desde que aparece el ⏹ (grabando) hasta que pulsa
 *  accion  raton = clic donde se ve «Enviar»; enter = tecla Enter; ctrl-enter = Ctrl+Enter
 *  texto   escrito en el editor antes de grabar
 *  mudo    micrófono en silencio digital (el del PC que no capta nada)
 *  graba   false = no se graba: se escribe el texto y se pulsa «Enviar» (esperado: sale ese texto, sin adjuntos)
 */
const ESCENARIOS = {
  raton: { espera: 3000, accion: 'raton', esperado: 'audio' },
  'raton-primer-segundo': { espera: 700, accion: 'raton', esperado: 'audio' },
  enter: { espera: 3000, accion: 'enter', esperado: 'audio' },
  'ctrl-enter': { espera: 3000, accion: 'ctrl-enter', esperado: 'audio' },
  'con-texto': { espera: 3000, accion: 'raton', texto: 'Prueba AUDIO: texto y nota de voz', esperado: 'audio' },
  mudo: { espera: 3000, accion: 'raton', mudo: true, esperado: 'nada' },
  // Sin grabar: con el panel «Contacto» abierto, a 1366×768 y a 1920×1080 al 125 %, «Enviar» estaba fuera de la caja.
  texto: { graba: false, accion: 'raton', texto: 'Prueba AUDIO: texto enviado con el ratón', esperado: 'texto' },
};
const elegidos = (process.env.ESCENARIOS ?? Object.keys(ESCENARIOS).join(',')).split(',').map((s) => s.trim()).filter(Boolean);
for (const e of elegidos) if (!ESCENARIOS[e]) fallar(`escenario desconocido: ${e}`);

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

/** WAV de silencio digital (16 bits, mono, 48 kHz): el micrófono simulado que no capta nada. */
function wavSilencio(segundos = 10, tasa = 48000) {
  const datos = segundos * tasa * 2;
  const b = Buffer.alloc(44 + datos);
  b.write('RIFF', 0); b.writeUInt32LE(36 + datos, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(tasa, 24);
  b.writeUInt32LE(tasa * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(datos, 40);
  return b;
}
const SILENCIO = join(SALIDA, 'silencio.wav');
writeFileSync(SILENCIO, wavSilencio());

const argsBase = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];
const lanzar = (mudo) => chromium.launch({
  headless: true,
  ...(process.env.CANAL ? { channel: process.env.CANAL } : {}),
  args: mudo ? [...argsBase, `--use-file-for-fake-audio-capture=${SILENCIO}`] : argsBase,
});
const opcionesContexto = () => ({
  permissions: ['microphone'],
  viewport: { width: Math.round(ANCHO / ESCALA), height: Math.round(ALTO / ESCALA) },
  deviceScaleFactor: ESCALA,
});

/** La API de Chatwoot con la sesión de la página (cookie cw_d_session_info de devise_token_auth). */
async function api(pagina, metodo, ruta, cuerpo) {
  return pagina.evaluate(async ({ metodo, ruta, cuerpo }) => {
    const crudo = document.cookie.split('; ').find((c) => c.startsWith('cw_d_session_info='));
    if (!crudo) return { status: 0, json: null };
    const s = JSON.parse(decodeURIComponent(crudo.slice('cw_d_session_info='.length)));
    const r = await fetch(ruta, {
      method: metodo,
      headers: { 'content-type': 'application/json', 'access-token': s['access-token'], client: s.client, uid: s.uid, 'token-type': s['token-type'] || 'Bearer' },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    });
    let json = null;
    try { json = await r.json(); } catch { /* sin cuerpo */ }
    return { status: r.status, json };
  }, { metodo, ruta: `/api/v1/accounts/${CUENTA}${ruta}`, cuerpo });
}

async function iniciarSesion(navegador) {
  const ctx = await navegador.newContext(opcionesContexto());
  const p = await ctx.newPage();
  await p.goto(`${CW}/app/login`, { waitUntil: 'networkidle' });
  await p.locator('input[name=email_address]').first().fill(EMAIL);
  await p.locator('input[name=password]').first().fill(CLAVE);
  await p.locator('button[type="submit"]').first().click();
  await p.waitForURL(/\/app\/accounts\/\d+/, { timeout: 30000 }).catch(async () => {
    // Chatwoot admite 25 sesiones por usuario (max_number_of_devices): no se revoca ninguna ajena desde aquí.
    const limite = await p.getByText(/sesiones activas|active sessions/i).count();
    abortar(limite ? 'la cuenta tiene el límite de sesiones activas: no revoco sesiones ajenas' : 'no se pudo iniciar sesión');
  });
  return { ctx, p };
}

/** Cierra la sesión que abrió esta prueba (cada inicio ocupa una de las 25 de la cuenta). */
async function cerrarSesion(navegador, estado) {
  const ctx = await navegador.newContext({ storageState: estado });
  const p = await ctx.newPage();
  await p.goto(`${CW}/app/login`, { waitUntil: 'domcontentloaded' });
  const status = await p.evaluate(async () => {
    const crudo = document.cookie.split('; ').find((c) => c.startsWith('cw_d_session_info='));
    if (!crudo) return 0;
    const s = JSON.parse(decodeURIComponent(crudo.slice('cw_d_session_info='.length)));
    const r = await fetch('/auth/sign_out', { method: 'DELETE', headers: { 'access-token': s['access-token'], client: s.client, uid: s.uid, 'token-type': s['token-type'] || 'Bearer' } });
    return r.status;
  });
  await ctx.close();
  return status;
}

/** Busca o crea el contacto sintético y su conversación en la bandeja; antes comprueba que la bandeja es Channel::Api. */
async function prepararConversacion(p) {
  const bandeja = await api(p, 'GET', `/inboxes/${BANDEJA}`);
  if (bandeja.status !== 200) abortar(`no puedo leer la bandeja ${BANDEJA} (HTTP ${bandeja.status})`);
  if (bandeja.json.channel_type !== 'Channel::Api') abortar(`la bandeja ${BANDEJA} es ${bandeja.json.channel_type}, no Channel::Api`);
  let contacto = null;
  const busca = await api(p, 'GET', `/contacts/search?q=${encodeURIComponent(TELEFONO)}`);
  contacto = (busca.json?.payload ?? []).find((c) => c.phone_number === TELEFONO) ?? null;
  if (!contacto) {
    const nuevo = await api(p, 'POST', '/contacts', { name: `Prueba AUDIO sintética ${TELEFONO.slice(-3)}`, phone_number: TELEFONO, inbox_id: BANDEJA });
    if (nuevo.status >= 300) abortar(`no pude crear el contacto (HTTP ${nuevo.status})`);
    contacto = nuevo.json.payload.contact;
  }
  const convs = await api(p, 'GET', `/contacts/${contacto.id}/conversations`);
  let conv = (convs.json?.payload ?? []).find((c) => c.inbox_id === BANDEJA && c.status !== 'resolved');
  if (!conv) {
    const ci = (contacto.contact_inboxes ?? []).find((x) => x.inbox?.id === BANDEJA);
    let sourceId = ci?.source_id;
    if (!sourceId) {
      const r = await api(p, 'POST', `/contacts/${contacto.id}/contact_inboxes`, { inbox_id: BANDEJA });
      sourceId = r.json?.source_id;
    }
    const r = await api(p, 'POST', '/conversations', { source_id: sourceId, inbox_id: BANDEJA, contact_id: contacto.id, status: 'open' });
    if (r.status >= 300) abortar(`no pude crear la conversación (HTTP ${r.status})`);
    conv = r.json;
  }
  if (conv.inbox_id !== BANDEJA) abortar('la conversación no es de la bandeja pedida');
  return { contacto: contacto.id, conversacion: conv.id };
}

async function salientes(p, conv) {
  const r = await api(p, 'GET', `/conversations/${conv}/messages`);
  return (r.json?.payload ?? []).filter((m) => m.message_type === 1)
    .map((m) => ({ id: m.id, texto: m.content ?? null, adjuntos: (m.attachments ?? []).map((a) => [a.file_type, a.extension ?? null, a.file_size ?? null]) }));
}

async function escenario(navegador, estado, nombre) {
  const ctx = await navegador.newContext({ ...opcionesContexto(), storageState: estado });
  const p = await ctx.newPage();
  if (PANEL === 'abierto' || PANEL === 'cerrado' || SIDEBAR) {
    // El panel «Contacto» abierto o cerrado y el ancho del menú lateral como los tenga la asesora: se cambian solo en la
    // respuesta que ve esta página (ui_settings.is_contact_sidebar_open, ui_settings.sidebar_width); no se guarda nada.
    // Los valores reales de la cuenta, tal como llegan del servidor (para devolverlos en lo que Chatwoot guarde).
    const reales = {};
    const ajustar = (o) => {
      if (!o || typeof o !== 'object') return;
      if (o.ui_settings && typeof o.ui_settings === 'object') {
        if (!('panel' in reales)) {
          reales.panel = o.ui_settings.is_contact_sidebar_open;
          reales.menu = o.ui_settings.sidebar_width;
        }
        if (PANEL) o.ui_settings.is_contact_sidebar_open = PANEL === 'abierto';
        if (SIDEBAR) o.ui_settings.sidebar_width = SIDEBAR;
      }
      Object.values(o).forEach(ajustar);
    };
    const devolver = (ui, clave, valor) => { if (valor === undefined) delete ui[clave]; else ui[clave] = valor; };
    await p.route(/\/(api\/v1\/profile|auth\/validate_token)(\?|$)/, async (ruta) => {
      const pedido = ruta.request();
      if (pedido.method() === 'GET') {
        const r = await ruta.fetch();
        const j = await r.json();
        ajustar(j);
        return ruta.fulfill({ response: r, json: j });
      }
      // Chatwoot guarda TODO ui_settings (PUT /api/v1/profile, auth.js updateUISettings): sin esto, lo cambiado aquí
      // quedaba guardado en la cuenta (medido: el menú de AutoIA pasó de 320 a 200 px). Al servidor van los
      // valores reales; a la página, los pedidos: Chatwoot carga en su estado la RESPUESTA del PUT y, si trae los
      // reales, el panel vuelve a como lo tiene guardado la cuenta (auditoría).
      let cuerpo = null;
      try { cuerpo = pedido.postDataJSON(); } catch { cuerpo = null; }
      if (!('panel' in reales)) return ruta.continue();
      const ui = cuerpo?.profile?.ui_settings;
      // Un cuerpo que no se puede leer podría llevar los valores de la prueba: no sale.
      if (!ui) return cuerpo ? ruta.continue() : ruta.abort();
      if (PANEL) devolver(ui, 'is_contact_sidebar_open', reales.panel);
      if (SIDEBAR) devolver(ui, 'sidebar_width', reales.menu);
      const r = await ruta.fetch({ postData: JSON.stringify(cuerpo) });
      const j = await r.json();
      ajustar(j);
      return ruta.fulfill({ response: r, json: j });
    });
  }
  try {
    return await pasos(p, estado, nombre);
  } catch (err) {
    // Lo que se veía cuando falló: la captura y los iconos de la fila de la caja de respuesta.
    await captura(p, `${nombre}-error.png`);
    const fila = await p.evaluate(() => [...document.querySelectorAll('.reply-box .left-wrap button, .reply-box .right-wrap button')]
      .map((b) => (String(b.innerHTML).match(/i-ph-[a-z-]+/g) || [b.textContent.trim().slice(0, 20)]).join('|') + (b.disabled ? ':desactivado' : ''))).catch(() => null);
    return { escenario: nombre, ok: false, error: String(err.message).split('\n')[0].slice(0, 300), fila };
  } finally {
    await ctx.close();
  }
}

/** Captura SOLO de la caja de respuesta (no de la ventana: la lista y el panel pueden mostrar clientes). */
async function captura(p, archivo) {
  await p.locator('.reply-box').first().screenshot({ path: join(SALIDA, archivo), timeout: 5000 }).catch(() => {});
}

/**
 * En la página: ¿está abierto el panel «Contacto»? Es la columna de ConversationSidebar.vue:54 (v4.17.1, clases
 * `md:w-[320px] md:min-w-[320px]`): cerrado no se monta (ConversationView.vue:216, v-if) o queda `md:hidden`.
 */
function panelContacto() {
  const d = [...document.querySelectorAll('div')].find((x) => String(x.className).includes('md:min-w-[320px]'));
  return !!(d && d.getBoundingClientRect().width > 0);
}

/** En la página: el punto de «Enviar» que se ve (dentro de la caja de respuesta y sin otra cosa encima). */
function dondeSeVeEnviar() {
  const b = document.querySelector('.reply-box .right-wrap button[type="submit"]');
  const caja = document.querySelector('.reply-box').getBoundingClientRect();
  const r = b.getBoundingClientRect();
  const izq = Math.max(r.left, caja.left, 0);
  const der = Math.min(r.right, caja.right, innerWidth);
  const arr = Math.max(r.top, caja.top, 0);
  const aba = Math.min(r.bottom, caja.bottom, innerHeight);
  const cajaPx = Math.round(caja.width);
  if (der - izq < 8 || aba - arr < 8) return { visible: false, px: Math.max(0, Math.round(der - izq)), cajaPx };
  const x = (izq + der) / 2;
  const y = (arr + aba) / 2;
  // Lo de más arriba en ese punto sin contar la capa transparente del guardia.
  const encima = document.elementsFromPoint(x, y).find((el) => el.id !== 'negocio-audio-enviar') ?? null;
  const nombre = encima ? (encima.id || `${encima.tagName}.${String(encima.className).slice(0, 40)}`) : null;
  const rect = [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)];
  return { visible: b.contains(encima), px: Math.round(der - izq), x, y, encima: nombre, cajaPx, rect };
}

async function pasos(p, estado, nombre) {
  const e = ESCENARIOS[nombre];
  const consola = [];
  const envios = [];
  p.on('console', (m) => { if (/audio-guardia|cargador/i.test(m.text()) || m.type() === 'error') consola.push(m.text().slice(0, 200)); });
  p.on('response', (r) => { if (r.request().method() === 'POST' && /\/messages(\?|$)/.test(r.url())) envios.push(r.status()); });
  await p.goto(`${CW}/app/accounts/${CUENTA}/conversations/${estado.conversacion}`, { waitUntil: 'networkidle' });
  await p.waitForSelector('.reply-box .left-wrap', { timeout: 30000 });
  if (AJUSTES_LOCALES) {
    // Como DASHBOARD_SCRIPTS en producción: el cargador y, desde su mismo origen, los ajustes (servidos desde el disco).
    // …y el CRM responde que «La IA continúa» está encendida (como en producción): así la fila tiene también ese botón.
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST' };
    await p.route('https://ajustes.invalid/**', (ruta) => {
      const u = new URL(ruta.request().url());
      if (ruta.request().method() === 'OPTIONS') return ruta.fulfill({ status: 204, headers: cors });
      if (u.pathname.startsWith('/chatwoot/')) {
        return ruta.fulfill({ path: join(AJUSTES_DIR, u.pathname.split('/').pop()), contentType: 'application/javascript', headers: cors });
      }
      if (u.pathname === '/api/chatwoot-botones/ia-continua' && ruta.request().method() === 'GET') {
        return ruta.fulfill({ json: { activo: true }, headers: cors });
      }
      return ruta.fulfill({ status: 404, json: {}, headers: cors });
    });
    await p.addScriptTag({ url: 'https://ajustes.invalid/chatwoot/cargador.js?v=local' });
    await p.waitForSelector('#negocio-ia-continua', { timeout: 10000 }).catch(() => {});
  }
  // Con el agente IA en la bandeja, la conversación nueva es del bot (pending) y Chatwoot solo deja notas privadas hasta
  // «Tomar el control» (ReplyBox.vue `canSendPublicReply`). Es lo que hace la asesora antes de responder.
  const tomar = p.getByText(/^(Tomar el control|Take control)$/);
  if (await tomar.count()) {
    await tomar.first().click();
    await p.waitForSelector('.reply-box .left-wrap button:has(.i-ph-microphone)', { timeout: 15000 });
  }
  // ¿El cargador de producción puso el guardia? (se mide, no se supone)
  const cargadoPorLaPagina = await p.waitForFunction(() => !!window.__negocioAudioGuardia, null, { timeout: 15000 }).then(() => true, () => false);
  if (GUARDIA || SIN_GUARDIA) {
    await p.evaluate(() => { if (window.__negocioAudioGuardia) { window.__negocioAudioGuardia.detener(); delete window.__negocioAudioGuardia; } });
    if (GUARDIA) await p.addScriptTag({ content: readFileSync(GUARDIA, 'utf8') });
  }
  const antes = await salientes(p, estado.conversacion);
  const antesDeGrabar = await p.evaluate(dondeSeVeEnviar);
  // El panel «Contacto» se mide (no se supone): al cargar, al pulsar y al final, con el ancho de la caja.
  const panel = { pedido: PANEL ?? null, alCargar: await p.evaluate(panelContacto), alPulsar: null, alFinal: null };
  if (e.texto) {
    await p.locator('.reply-box .ProseMirror').first().click();
    await p.keyboard.type(e.texto);
  }
  const graba = e.graba !== false;
  if (graba) {
    await p.locator('.reply-box .left-wrap button:has(.i-ph-microphone)').click();
    await p.waitForSelector('.reply-box .left-wrap .i-ph-stop', { timeout: 10000 });
    await espera(e.espera);
  }
  // El estado justo antes de pulsar (grabando, o con el texto escrito si el escenario no graba).
  const grabando = await p.evaluate(() => {
    const b = document.querySelector('.reply-box .right-wrap button[type="submit"]');
    const capa = document.getElementById('negocio-audio-enviar');
    const r = b.getBoundingClientRect();
    const enElCentro = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    // Cuánto de «Enviar» se ve dentro de la caja (los botones de la IA ensanchan la fila y lo pueden empujar fuera).
    const caja = document.querySelector('.reply-box').getBoundingClientRect();
    const visible = Math.max(0, Math.min(r.right, caja.right, innerWidth) - Math.max(r.left, caja.left));
    const nombre = (x) => (x ? (x.id || `${x.tagName}.${String(x.className).slice(0, 40)}`) : null);
    const cr = capa ? capa.getBoundingClientRect() : null;
    return {
      enviarDesactivado: b.disabled,
      capa: !!capa,
      recibeElClic: nombre(enElCentro),
      enviar: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
      enviarVisiblePx: Math.round(visible),
      capaRect: cr ? [Math.round(cr.left), Math.round(cr.top), Math.round(cr.width), Math.round(cr.height)] : null,
    };
  });
  await captura(p, `${nombre}-${graba ? 'grabando' : 'antes-de-pulsar'}.png`);
  // Como una persona: se pulsa «Enviar» donde SE VE (dentro de la caja y sin nada encima, sin contar la capa
  // transparente del guardia). Si no se ve, no se puede pulsar y el escenario falla.
  const punto = await p.evaluate(dondeSeVeEnviar);
  grabando.enviarSeVe = punto.visible;
  grabando.cajaPx = punto.cajaPx;
  panel.alPulsar = await p.evaluate(panelContacto);
  if (e.accion === 'raton') {
    if (!punto.visible) {
      await captura(p, `${nombre}-despues.png`);
      return { escenario: nombre, ok: false, error: `«Enviar» no se ve${graba ? ' mientras se graba' : ''} (${punto.px} px a la vista; encima: ${punto.encima}): una persona no lo puede pulsar`, panel, cargadoPorLaPagina, enviarAntesDeGrabar: { px: antesDeGrabar.px, seVe: antesDeGrabar.visible, cajaPx: antesDeGrabar.cajaPx, rect: antesDeGrabar.rect ?? null }, grabando, consola: consola.slice(0, 10) };
    }
    await p.mouse.click(punto.x, punto.y);
  } else if (e.accion === 'enter') {
    await p.keyboard.press('Enter');
  } else {
    await p.keyboard.press('Control+Enter');
  }
  // Se espera el mensaje hasta 15 s; en el escenario mudo se mira 8 s que no salga nada.
  let nuevos = [];
  const hasta = Date.now() + (e.esperado === 'nada' ? 8000 : 15000);
  while (Date.now() < hasta) {
    await espera(1000);
    const ahora = await salientes(p, estado.conversacion);
    nuevos = ahora.filter((m) => !antes.some((a) => a.id === m.id));
    if (e.esperado === 'audio' && nuevos.some((m) => m.adjuntos.some((a) => a[0] === 'audio'))) break;
    if (e.esperado === 'texto' && nuevos.some((m) => m.texto === e.texto)) break;
  }
  const despues = await p.evaluate(() => ({
    aviso: document.getElementById('negocio-audio-aviso')?.textContent ?? null,
    grabadorAbierto: !!document.querySelector('.reply-box .left-wrap .i-ph-microphone-slash'),
    grabando: !!document.querySelector('.reply-box .left-wrap .i-ph-stop'),
  }));
  panel.alFinal = await p.evaluate(panelContacto);
  await captura(p, `${nombre}-despues.png`);
  // Lo que quede en la caja (un audio mudo, o una grabación que no salió) se descarta con el micrófono tachado.
  if (despues.grabadorAbierto) await p.locator('.reply-box .left-wrap button:has(.i-ph-microphone-slash)').click().catch(() => {});
  const audioEnviado = nuevos.some((m) => m.adjuntos.some((a) => a[0] === 'audio'));
  const textoEnviado = nuevos.some((m) => m.texto === e.texto && m.adjuntos.length === 0);
  const panelBien = !PANEL || [panel.alCargar, panel.alPulsar, panel.alFinal].every((v) => v === (PANEL === 'abierto'));
  const ok = !panelBien ? false : e.esperado === 'audio' ? (audioEnviado && nuevos.length === 1)
    : e.esperado === 'texto' ? (textoEnviado && nuevos.length === 1)
      : (nuevos.length === 0 && !!despues.aviso);
  return { escenario: nombre, ok, ...(panelBien ? {} : { error: 'el panel «Contacto» no estuvo como se pidió (PANEL)' }), panel, esperado: e.esperado, cargadoPorLaPagina, enviarAntesDeGrabar: { px: antesDeGrabar.px, seVe: antesDeGrabar.visible, cajaPx: antesDeGrabar.cajaPx, rect: antesDeGrabar.rect ?? null }, grabando, envios, mensajesNuevos: nuevos, audioEnviado, textoEnviado, despues, consola: consola.slice(0, 10) };
}

const normal = await lanzar(false);
let silencioso = null;
// Una sesión por corrida (o la guardada en SESION): Chatwoot limita a 5 inicios por IP cada 5 min y 25 sesiones por usuario.
let sesion = null; // la sesión de esta corrida (storageState), en cuanto existe
let guardada = false; // está en SESION para la siguiente corrida
let conv = null;
let codigo = 1;
let cierre = 'sin sesión';
const resultados = [];
try {
  let ctxSesion;
  let pSesion;
  if (SESION && existsSync(SESION)) {
    ctxSesion = await normal.newContext({ ...opcionesContexto(), storageState: SESION });
    pSesion = await ctxSesion.newPage();
    await pSesion.goto(`${CW}/app/login`, { waitUntil: 'domcontentloaded' });
    if ((await api(pSesion, 'GET', '/inboxes')).status === 200) {
      guardada = true;
    } else {
      await ctxSesion.close();
      ({ ctx: ctxSesion, p: pSesion } = await iniciarSesion(normal));
    }
  } else {
    ({ ctx: ctxSesion, p: pSesion } = await iniciarSesion(normal));
  }
  sesion = await ctxSesion.storageState();
  conv = await prepararConversacion(pSesion);
  if (SESION) {
    writeFileSync(SESION, JSON.stringify(sesion), { mode: 0o600 });
    guardada = true;
  }
  await ctxSesion.close();
  const estado = { ...sesion, conversacion: conv.conversacion };
  for (const nombre of elegidos) {
    let nav = normal;
    if (ESCENARIOS[nombre].mudo) nav = silencioso ??= await lanzar(true);
    try {
      resultados.push(await escenario(nav, estado, nombre));
    } catch (err) {
      resultados.push({ escenario: nombre, ok: false, error: String(err.message).split('\n')[0].slice(0, 300) });
    }
    console.log(JSON.stringify(resultados.at(-1)));
  }
  codigo = resultados.every((r) => r.ok) ? 0 : 1;
} catch (err) {
  console.error(`ABORTA: ${err instanceof Aborto ? err.message : String(err.message).split('\n')[0].slice(0, 300)}`);
  codigo = 2;
} finally {
  // Se cierra la sesión salvo que quede guardada en SESION para la siguiente corrida (CERRAR_SESION=1 la cierra igual).
  // También si la corrida aborta después de iniciarla.
  if (sesion && (!guardada || process.env.CERRAR_SESION === '1')) {
    cierre = await cerrarSesion(normal, sesion).catch(() => 'no se pudo cerrar');
    if (SESION && existsSync(SESION)) rmSync(SESION);
  } else if (sesion) {
    cierre = 'guardada';
  }
  await normal.close();
  if (silencioso) await silencioso.close();
}
const resumen = {
  cw: CW, cuenta: CUENTA, bandeja: BANDEJA, conversacion: conv?.conversacion ?? null, guardia: GUARDIA ? 'inyectado' : SIN_GUARDIA ? 'ninguno' : 'el de la página',
  viewport: `${ANCHO}x${ALTO}@${ESCALA}`, panel: PANEL ?? 'el de la cuenta', menuLateral: SIDEBAR ?? 'el de la cuenta', canal: process.env.CANAL ?? 'chromium', cierreDeSesion: cierre,
  ok: resultados.filter((r) => r.ok).length, total: resultados.length, resultados,
};
writeFileSync(join(SALIDA, 'resultado.json'), JSON.stringify(resumen, null, 1));
console.log(`RESUMEN ok=${resumen.ok}/${resumen.total} salida=${SALIDA}`);
process.exit(codigo);
