/**
 * el script que Chatwoot carga con `DASHBOARD_SCRIPTS`
 * (`public/chatwoot/botones-ia.js`) en un navegador real (Karma, ChromeHeadless), sobre un DOM
 * sintético con la forma del de Chatwoot v4.17.1, sacado de su código fuente:
 * - la caja de respuesta: `ReplyBottomPanel.vue` (`.left-wrap` con el botón de plantillas
 *   `i-ph-whatsapp-logo`, `.right-wrap` con «Enviar», `type="submit"`);
 * - el menú: `Sidebar.vue`, `SidebarGroupHeader.vue` (`a[name="Contacts"]`), `SidebarGroupLeaf.vue`
 *   (el `name` del hijo cae en el `<li>` por herencia de atributos de Vue: `li[name="Mentions"]`) y
 *   `SidebarCollapsedPopover.vue` (menú plegado, sin `name`);
 * - la lista: `ConversationCard.vue` (`div.conversation`, `.active` la abierta, `.selected` la
 *   marcada) y el árbol de Vue en `#app._vnode` con la prop `chat` de cada tarjeta.
 * Ninguna prueba sale a la red: `fetch` es un doble. Datos inventados ([EJEMPLO], .invalid).
 */
import { contarAtajo, leerPedidoConteos } from '@bizzgrowth-crm/contratos';

interface Llamada {
  metodo: string;
  url: string;
  cuerpo: any;
  cabeceras: Record<string, string>;
}

interface Linea {
  bandeja: string;
  nombre: string;
  encendido: boolean;
}

interface Global {
  __negocioBotonesIa?: { detener(): void; planCarpetas?: (existentes: unknown[], deseadas: unknown[]) => { accion: string; id?: number }[] };
  __negocioBotonesIaSrc?: string;
  __negocioFechasLista?: { detener(): void };
  __negocioCargadorChatwoot?: boolean;
  __negocioCargadorChatwootSrc?: string;
  __negocioFichaContacto?: { detener(): void };
  __negocioAudioGuardia?: { detener(): void };
  __negocioNumerosQr?: { detener(): void };
  __negocioFuncionesNativas?: { detener(): void };
}

const SRC = 'https://crm.ejemplo.invalid/chatwoot/botones-ia.js';
const API_CRM = 'https://crm.ejemplo.invalid/api/chatwoot-botones/interruptores';
const API_CONTINUA = 'https://crm.ejemplo.invalid/api/chatwoot-botones/ia-continua';
/** Req. 05: el detalle de las líneas. */
const API_LINEAS = 'https://crm.ejemplo.invalid/api/chatwoot-botones/lineas';
/** los números de los atajos, en una llamada al CRM (que cuenta con la misma función que el backend). */
const API_CONTEOS = 'https://crm.ejemplo.invalid/api/chatwoot-botones/conteos-atajos';
/** Tomar una conversación sin quitársela a nadie (sección 8). `null`: el CRM no tiene la ruta (404). */
const API_TOMAR = 'https://crm.ejemplo.invalid/api/chatwoot-botones/tomar';
let tomarCrm: { estado: string; quien?: string } | null = null;
/** el aviso de «IA en este chat» a la auditoría del CRM. */
const API_TRAZA_IA_CHAT = 'https://crm.ejemplo.invalid/api/chatwoot-botones/traza/ia-chat';
/** Horas fijas (epoch s) para el detalle: 07:56 y 10:14 en hora del negocio (UTC−5). */
const T_HOY = Date.UTC(2026, 10, 8, 12, 56) / 1000;
const T_AYER = Date.UTC(2026, 10, 7, 15, 14) / 1000;
const REGLA = 'Conectada: [EJEMPLO de regla]. Revisar conexión: [EJEMPLO]. Sin actividad desde …: [EJEMPLO].';
const SESION = { 'access-token': 'tok-sesion-ejemplo', client: 'cli-ejemplo', uid: 'asesora@ejemplo.invalid', 'token-type': 'Bearer', expiry: '1893456000' };
const CONVERSACION = '/app/accounts/1/conversations/42';

let codigo = '';
let rutaOriginal = '';
let contenedor: HTMLElement;
let llamadas: Llamada[] = [];
/** los mensajes que devuelve GET …/conversations/:id/messages (la forma de Chatwoot: `{ payload }`). */
let mensajesPorConv: Record<string, unknown[] | 'falla'> = {};
let etiquetas: string[] = [];
let servidor: {
  puedeCambiar: boolean;
  lineas: Linea[];
  falla: boolean;
  /** Req. 05: cómo responde /lineas (`no-existe` = un CRM sin la ruta: 404). */
  detalle: 'normal' | 'no-existe';
  /** El estado de conexión de cada bandeja en /lineas (si falta, conectada). */
  conexiones: Record<string, unknown>;
  /** Bandejas sin interruptor que /lineas también enseña (un CRM anterior a las mandaba todas, p. ej. la 5). */
  sinInterruptor: unknown[];
  /** Lo que /lineas manda de una línea con interruptor en lugar de lo normal (p. ej. sin poder leer su bot). */
  reemplazos: Record<string, unknown>;
  /** las bandejas con IA que dice /interruptores (`CRM_BANDEJAS_IA`); undefined = un CRM que no lo dice. */
  bandejasIa?: string[] | null;
  /** los atajos de la bandeja que dice /interruptores; undefined = un CRM anterior (sin fila de atajos). */
  atajos?: Record<string, unknown>[];
  /** `bandeja` de /interruptores (orden al entrar, ficha abierta y CRM_BANDEJA_CARPETAS); undefined = un CRM anterior. */
  bandeja?: { orden: string; fichaAbierta: boolean; carpetas: string };
};
/** las carpetas (custom_filters) de quien mira en Chatwoot, y el número que da el filtro avanzado. */
let carpetasCw: { id: number; name: string; filter_type: string; query: Record<string, unknown> }[] = [];
let conteoFiltro = 0;
let falloNota = false;
/** La conversación 42 en Chatwoot: su estado y si su bandeja (4) tiene el Agent Bot. */
let estadoConv = 'pending';
let conBot = true;
/** Rol de quien está conectado en la cuenta 1 (/api/v1/profile). */
let rolPerfil = 'agent';
/** «La IA continúa» en el CRM: si está encendida, si falla y qué responde. */
let continuaCrm: { activo: boolean; falla: boolean; resultado: string; mensaje: string; resolver?: () => void; espera?: Promise<void> };
/**
 * lo que tiene Chatwoot en cada pestaña propia. `espera` = status=open + conversation_type=unattended,
 * `ia` = status=pending (GET …/conversations y …/conversations/meta, con la forma de v4.17.1). 25 por página.
 */
let listas: { espera: unknown[]; ia: unknown[]; todos: unknown[]; mias: unknown[]; falla: boolean };
/** (req. 14): las etiquetas de la cuenta (GET …/labels). */
let etiquetasCuenta: string[] = [];
let nombreBandeja = '';
/**
 * la asesora de la conversación 42 (null = sin asesora) y los fallos simulados de «✓ Resolver»
 * (toggle_status de cualquier conversación) y de la asignación (assignments).
 */
let asignadaConv: { id: number; available_name: string } | null = null;
let fallaResolver = false;
let fallaAsignar = false;

const g = window as unknown as Global;
/** El `fetch` de verdad (antes del doble), para leer los scripts que sirve Karma desde public/. */
const fetchReal = window.fetch.bind(window);
const esperar = (ms = 60) => new Promise<void>((r) => setTimeout(r, ms));
/** Hasta que `listo()` se cumpla (cada 20 ms, como mucho `tope` ms): con la laptop cargada, 60 ms fijos no alcanzan (suite). */
const esperarHasta = async (listo: () => boolean, tope = 2000) => {
  for (let t = 0; t < tope && !listo(); t += 20) await esperar(20);
};
/** Hasta que se cumple la condición (se mira cada 10 ms; como mucho `maxMs`): no depende de lo rápido que vaya el navegador. */
async function hastaQue(condicion: () => boolean, maxMs = 3000): Promise<void> {
  const fin = Date.now() + maxMs;
  while (!condicion() && Date.now() < fin) await esperar(10);
}

function conSesion(): void {
  document.cookie = `cw_d_session_info=${encodeURIComponent(JSON.stringify(SESION))}; path=/`;
}

function sinSesion(): void {
  document.cookie = 'cw_d_session_info=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
}

function cargarScript(): void {
  g.__negocioBotonesIaSrc = SRC;
  const s = document.createElement('script');
  s.textContent = codigo;
  document.head.appendChild(s);
  s.remove();
}

function cajaDeRespuesta(conWhatsapp = true): string {
  return (
    '<div class="reply-box"><div data-v-7a1b class="flex justify-between p-3">' +
    '<div data-v-7a1b class="left-wrap">' +
    '<button class="inline-flex items-center"><span class="i-ph-smiley-sticker flex-shrink-0"></span></button>' +
    '<button class="inline-flex items-center"><span class="i-ph-paperclip flex-shrink-0"></span></button>' +
    (conWhatsapp ? '<button data-whatsapp class="inline-flex items-center"><span class="i-ph-whatsapp-logo flex-shrink-0"></span></button>' : '<!--v-if-->') +
    '<button data-articulo class="inline-flex items-center"><span class="i-ph-article-ny-times flex-shrink-0"></span></button>' +
    '</div>' +
    '<div data-v-7a1b class="right-wrap"><button type="submit" class="flex-shrink-0"><span class="min-w-0 truncate">Enviar (⌘ + ↵)</span></button></div>' +
    '</div></div>'
  );
}

function hoja(nombre: string, ruta: string, texto: string): string {
  return (
    `<li class="py-0.5 ps-2 ms-3 relative text-n-slate-11 min-w-0 child-item" name="${nombre}">` +
    `<a href="/app/accounts/1/${ruta}" title="${texto}" class="flex h-8 items-center gap-2 px-2 py-1 rounded-lg">` +
    `<div class="flex-1 truncate min-w-0 text-sm">${texto}</div></a></li>`
  );
}

/** Clases del encabezado de grupo (SidebarGroupHeader.vue), inactivo. */
const CABECERA = 'flex items-center gap-2 px-1.5 py-1 rounded-lg h-8 min-w-0 text-n-slate-11 hover:bg-n-alpha-2';
const LI_GRUPO = 'grid gap-1 text-sm cursor-pointer select-none min-w-0';

/** Un grupo de arriba. MEDIDO en producción: con hijos, el encabezado es un DIV con `name`; sin hijos, un A. */
function grupo(nombre: string, texto: string, hijos = '', extra = '', clases = CABECERA): string {
  const cab = hijos
    ? `<div class="${clases}" role="button" name="${nombre}"><div class="relative flex items-center gap-2"><span class="i-lucide-x size-4"></span></div><span class="truncate">${texto}</span></div>`
    : `<a class="${clases}" role="button" name="${nombre}" href="/app/accounts/1/inbox-view"><span class="truncate">${texto}</span></a>`;
  return `<li class="${LI_GRUPO}" ${extra}>${cab}${hijos ? `<ul class="grid m-0 list-none min-w-0">${hijos}</ul>` : ''}</li>`;
}

/**
 * Un subgrupo de Conversaciones (Carpetas, Equipos, Canales, Etiquetas). MEDIDO en Chatwoot v4.17.1
 * local: la cabecera NO lleva `name`; li > div > button > div > span.<icono> y las hojas en
 * ul.group > div > li. Plegado, sin hojas.
 */
function subgrupo(marca: string, icono: string, texto: string, hojas: string): string {
  return (
    `<li class="grid gap-1" data-sub="${marca}"><div class="flex items-center"><button type="button" class="flex items-center"><div class="flex items-center gap-2"><span class="${icono} size-4"></span><span>${texto}</span></div></button>` +
    '<div class="flex"><div><button type="button"><span class="i-lucide-arrow-up-down size-3"></span></button></div><button type="button"><span class="i-lucide-chevron-up size-3"></span></button></div></div>' +
    (hojas ? `<ul class="group m-0 list-none"><div>${hojas}</div></ul>` : '') +
    '</li>'
  );
}

function menuDeChatwoot(claseAjustes = CABECERA): string {
  return (
    '<aside class="bg-n-background flex flex-col text-sm"><nav class="grid overflow-y-scroll flex-grow gap-2"><ul class="flex flex-col gap-1 m-0 list-none min-w-0" data-arriba>' +
    grupo('Inbox', 'Mi bandeja') +
    grupo(
      'Conversation',
      'Conversaciones',
      hoja('All', 'dashboard', 'Todas las conversaciones') +
        hoja('Mentions', 'mentions/conversations', 'Menciones') +
        hoja('Participating', 'participating/conversations', 'Participar') +
        hoja('Unattended', 'unattended/conversations', 'Desatendido') +
        subgrupo('carpetas', 'i-lucide-folder', 'Carpetas', hoja('Mi carpeta-3', 'custom_view/3', 'Mi carpeta [EJEMPLO]')) +
        subgrupo('equipos', 'i-lucide-users', 'Equipos', hoja('contact center-1', 'team/1', 'contact center')) +
        subgrupo('canales', 'i-lucide-mailbox', 'Canales', hoja('WhatsApp 3001110001-4', 'inbox/4', 'WhatsApp 3001110001')) +
        subgrupo('etiquetas', 'i-lucide-tag', 'Etiquetas', hoja('caliente-20', 'label/caliente', 'caliente')) +
        // Carpetas PLEGADA: sin hojas, solo la cabecera (como en la captura del equipo).
        subgrupo('carpetas-plegada', 'i-lucide-folder', 'Carpetas', ''),
      'data-grupo="conversaciones"',
    ) +
    // Captain tiene una HOJA «Settings» (Sidebar.vue:569): el ancla no puede caer aquí.
    grupo('Captain', 'Captain', hoja('Overview', 'captain/overview', 'Resumen') + hoja('Settings', 'captain/settings', 'Configuración'), 'data-grupo="captain"') +
    grupo(
      'Contacts',
      'Contactos',
      hoja('All Contacts', 'contacts?page=1', 'Todos los contactos') +
        hoja('Active', 'contacts/active', 'Activo') +
        '<li class="grid gap-1"><div class="flex items-center">Etiquetado con</div><ul>' + hoja('caliente-19', 'contacts/labels/caliente?page=1', 'caliente') + '</ul></li>',
      'data-grupo="contactos"',
    ) +
    grupo('Companies', 'Empresas', hoja('All Companies', 'companies?page=1', 'Todas las empresas'), 'data-grupo="empresas"') +
    grupo('Reports', 'Informes', hoja('Report Overview', 'reports/overview', 'Resumen'), 'data-grupo="informes"') +
    grupo('Campaigns', 'Campañas', hoja('WhatsApp', 'campaigns/whatsapp', 'WhatsApp'), 'data-grupo="campanas"') +
    grupo('Settings', 'Ajustes', hoja('Settings Account Settings', 'settings/general', 'Cuenta'), 'data-grupo="ajustes"', claseAjustes) +
    '</ul></nav></aside>' +
    // Menú plegado (SidebarCollapsedPopover.vue): sin `name`, solo la ruta.
    '<div class="fixed z-[100]" data-plegado><ul class="m-0 p-0 list-none">' +
    '<li class="py-0.5"><a href="/app/accounts/1/dashboard" class="flex items-center"><span class="i-lucide-inbox size-4"></span>Todas las conversaciones</a></li>' +
    '<li class="py-0.5"><a href="/app/accounts/1/mentions/conversations" class="flex items-center">Menciones</a></li>' +
    '<li class="py-0.5"><a href="/app/accounts/1/unattended/conversations" class="flex items-center">Desatendido</a></li>' +
    '<li class="py-0.5"><a href="/app/accounts/1/contacts?page=1" class="flex items-center">Todos los contactos</a></li>' +
    '<li class="py-0.5"><a href="/app/accounts/1/contacts/active" class="flex items-center">Activo</a></li>' +
    '<li class="py-0.5"><a href="/app/accounts/1/contacts/labels/caliente?page=1" class="flex items-center">caliente</a></li>' +
    '<li class="py-0.5"><a href="/app/accounts/1/companies?page=1" class="flex items-center">Todas las empresas</a></li>' +
    '<li class="py-0.5" data-plegado-hoja="carpeta"><a href="/app/accounts/1/custom_view/3" class="flex items-center">Mi carpeta [EJEMPLO]</a></li>' +
    '<li class="py-0.5" data-plegado-hoja="equipo"><a href="/app/accounts/1/team/1" class="flex items-center">contact center</a></li>' +
    '<li class="py-0.5" data-plegado-hoja="canal"><a href="/app/accounts/1/inbox/4" class="flex items-center">WhatsApp 3001110001</a></li>' +
    '<li class="py-0.5" data-plegado-hoja="etiqueta"><a href="/app/accounts/1/label/caliente" class="flex items-center">caliente</a></li>' +
    '</ul></div>' +
    // Menú plegado (SidebarGroup con isCollapsed): el icono de cada grupo, li > div > a, sin `name`.
    '<aside data-plegada><nav data-iconos><ul>' +
    '<li class="grid gap-1" data-icono="bandeja"><div class="relative"><a href="/app/accounts/1/inbox-view" title="Mi bandeja" class="flex size-10"><span class="i-lucide-inbox size-4"></span></a></div></li>' +
    '<li class="grid gap-1" data-icono="conversaciones"><div class="relative"><a href="/app/accounts/1/dashboard" title="Conversaciones" class="flex size-10"><span class="i-lucide-message-circle size-4"></span></a></div></li>' +
    '<li class="grid gap-1" data-icono="contactos"><div class="relative"><a href="/app/accounts/1/contacts?page=1" title="Contactos" class="flex size-10"></a></div></li>' +
    '<li class="grid gap-1" data-icono="ajustes"><div class="relative"><a href="/app/accounts/1/settings" title="Ajustes" class="flex size-10"></a></div></li>' +
    // Grupo plegado cuyo disparador es un botón (sin enlace): se reconoce por su icono de Sidebar.vue.
    '<li class="grid gap-1" data-icono="contactos-boton"><div class="relative"><button type="button" title="Contactos" class="flex size-10"><span class="i-lucide-contact size-4"></span></button></div></li>' +
    '<li class="grid gap-1" data-icono="informes-boton"><div class="relative"><button type="button" title="Informes" class="flex size-10"><span class="i-lucide-chart-spline size-4"></span></button></div></li>' +
    '</ul></nav></aside>'
  );
}

function montar(html: string): void {
  contenedor.innerHTML = html;
}

const botonChat = () => document.getElementById('negocio-ia-chat') as HTMLButtonElement | null;
const moduloGeneral = () => document.getElementById('negocio-ia-general');
const visible = (el: Element | null) => !!el && getComputedStyle(el).display !== 'none';
const llamadasA = (parte: string, metodo?: string) => llamadas.filter((l) => l.url.includes(parte) && (!metodo || l.metodo === metodo));

function dobleFetch(): void {
  spyOn(window, 'fetch').and.callFake((entrada: RequestInfo | URL, init: RequestInit = {}) => Promise.resolve(responder(entrada, init)));
}

/**
 * el CRM cuenta los atajos con `contarAtajo` (contratos), preguntando a Chatwoot con la sesión de quien mira. Aquí
 * se cuenta con la misma función contra este mismo doble de Chatwoot; esas llamadas quedan en `llamadas` (son las que le
 * llegan a Chatwoot), pero no pasan por el `fetch` del navegador.
 */
async function conteosDelCrm(cuerpo: unknown): Promise<Response> {
  const pedido = leerPedidoConteos(cuerpo);
  if (!pedido) return new Response(JSON.stringify({ mensaje: 'forma no válida' }), { status: 422 });
  const llamar = async (metodo: 'GET' | 'POST', ruta: string, c?: unknown) => {
    const r = responder('/api/v1/accounts/1' + ruta, { method: metodo, body: c === undefined ? undefined : JSON.stringify(c) }) as Response;
    if (!r.ok) throw new Error('Chatwoot ' + r.status);
    return (await r.json()) as Record<string, unknown>;
  };
  const conteos: Record<string, unknown> = {};
  for (const a of pedido.atajos) {
    try { conteos[a.clave] = await contarAtajo(llamar, pedido, a, Math.floor(Date.now() / 1000)); } catch { conteos[a.clave] = null; }
  }
  return new Response(JSON.stringify({ conteos }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

function responder(entrada: RequestInfo | URL, init: RequestInit): Response | Promise<Response> {
  const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
  const metodo = init.method ?? 'GET';
  const cuerpo = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  llamadas.push({ metodo, url, cuerpo, cabeceras: (init.headers ?? {}) as Record<string, string> });
  const json = (datos: unknown, status = 200) => new Response(JSON.stringify(datos), { status, headers: { 'Content-Type': 'application/json' } });
  if (url === API_CONTEOS && metodo === 'POST') return conteosDelCrm(cuerpo);
  if (url === API_TOMAR && metodo === 'POST') return tomarCrm ? json(tomarCrm) : json({ mensaje: 'no' }, 404);
  if (url === API_CONTINUA) {
    if (metodo === 'GET') return json({ activo: continuaCrm.activo });
    if (continuaCrm.falla) return json({ mensaje: 'La IA está apagada en toda esta línea' }, 409);
    return json({ conversacion: String(cuerpo.conversacion), resultado: continuaCrm.resultado, mensaje: continuaCrm.mensaje });
  }
  if (url === API_LINEAS && metodo === 'GET') {
    if (servidor.falla) return json({ mensaje: 'sesión de Chatwoot no válida' }, 401);
    if (servidor.detalle === 'no-existe') return json({ mensaje: 'Cannot GET /api/chatwoot-botones/lineas' }, 404);
    return json({
      puedeCambiar: servidor.puedeCambiar,
      medidoEn: T_HOY + 60,
      regla: REGLA,
      lineas: servidor.lineas
        .map((l) => servidor.reemplazos[l.bandeja] ?? ({
          bandeja: l.bandeja,
          nombre: l.nombre,
          nombreBandeja: l.bandeja === '6' ? 'WhatsApp 3001110002' : 'WhatsApp 3001110001',
          numero: l.bandeja === '6' ? '+57 300 111 0002' : '+57 300 111 0001',
          canal: 'WhatsApp Cloud API (claves de Meta)',
          // Lo mismo que el CRM: con la IA encendida, el bot está conectado.
          agenteIa: l.encendido ? 'Agente IA CRM Negocio' : null,
          interruptor: { encendido: l.encendido },
          conexion: servidor.conexiones[l.bandeja] ?? {
            estado: 'conectada',
            motivo: 'Entró un mensaje en las últimas 24 h.',
            ultimoEntrante: T_HOY,
            ultimoSaliente: T_HOY + 9,
            desde: null,
            reautorizar: false,
            exacta: true,
          },
        }))
        .concat(servidor.sinInterruptor as never[]),
    });
  }
  if (url.startsWith(API_CRM)) {
    if (servidor.falla) return json({ mensaje: 'sesión de Chatwoot no válida' }, 401);
    if (metodo === 'POST') {
      const bandeja = url.split('/').pop();
      const l = servidor.lineas.find((x) => x.bandeja === bandeja);
      if (!l) return json({ mensaje: 'no' }, 404);
      l.encendido = cuerpo.encendido;
      return json({ ...l, abiertas: cuerpo.encendido ? 0 : 2 });
    }
    return json({
      puedeCambiar: servidor.puedeCambiar,
      lineas: servidor.lineas,
      ...(servidor.bandejasIa !== undefined ? { bandejasIa: servidor.bandejasIa } : {}),
      ...(servidor.atajos !== undefined ? { atajos: servidor.atajos } : {}),
      ...(servidor.bandeja !== undefined ? { bandeja: servidor.bandeja } : {}),
    });
  }
  if (url === '/api/v1/profile') return json({ id: 7, available_name: 'Asesora [EJEMPLO]', role: rolPerfil, accounts: [{ id: 1, role: rolPerfil }] });
  if (url === '/api/v1/accounts/1/conversations/42' && metodo === 'GET')
    return json({ id: 42, inbox_id: 4, status: estadoConv, labels: etiquetas, meta: asignadaConv ? { assignee: asignadaConv, assignee_type: 'User' } : {} });
  if (url === '/api/v1/accounts/1/inboxes/4/agent_bot') return json({ agent_bot: conBot ? { id: 1, name: 'Agente IA CRM Negocio' } : {} });
  if (url === '/api/v1/accounts/1/conversations/42/toggle_status' && metodo === 'POST') {
    estadoConv = cuerpo.status;
    return json({ payload: { success: true, current_status: estadoConv } });
  }
  if (url === '/api/v1/accounts/1/conversations/42/labels') {
    if (metodo === 'POST') etiquetas = [...cuerpo.labels];
    return json({ payload: etiquetas });
  }
  const lectura = /^\/api\/v1\/accounts\/1\/conversations\/(\d+)\/messages$/.exec(url);
  if (lectura && metodo === 'GET' && mensajesPorConv[lectura[1]] !== undefined) {
    const m = mensajesPorConv[lectura[1]];
    return m === 'falla' ? json({ error: 'caído' }, 500) : json({ payload: m });
  }
  if (url === '/api/v1/accounts/1/conversations/42/messages' && metodo === 'POST') {
    if (falloNota) return json({ error: 'caído' }, 500);
    return json({ id: 900, content: cuerpo.content, private: cuerpo.private });
  }
  // «✓ Resolver» y la asignación a quien abre.
  const estado = /^\/api\/v1\/accounts\/1\/conversations\/(\d+)\/toggle_status$/.exec(url);
  if (estado && metodo === 'POST') {
    if (fallaResolver) return json({ error: 'caído [EJEMPLO]' }, 500);
    return json({ payload: { success: true, current_status: cuerpo.status, conversation_id: Number(estado[1]) } });
  }
  if (/^\/api\/v1\/accounts\/1\/conversations\/\d+\/assignments$/.test(url) && metodo === 'POST') {
    if (fallaAsignar) return json({ error: 'sin permiso [EJEMPLO]' }, 403);
    return json({ id: cuerpo.assignee_id, available_name: 'Asesora [EJEMPLO]' });
  }
  // las carpetas de quien mira (custom_filters_controller.rb: solo las suyas) y el filtro avanzado.
  if (url === '/api/v1/accounts/1/custom_filters?filter_type=conversation' && metodo === 'GET') return json(carpetasCw);
  if (url === '/api/v1/accounts/1/custom_filters' && metodo === 'POST') {
    const nueva = { id: 100 + carpetasCw.length + Math.floor(Math.random() * 1000), filter_type: 'conversation', ...cuerpo.custom_filter };
    carpetasCw.push(nueva);
    return json(nueva);
  }
  const carpeta = /^\/api\/v1\/accounts\/1\/custom_filters\/(\d+)$/.exec(url);
  if (carpeta && (metodo === 'PATCH' || metodo === 'DELETE')) {
    const i = carpetasCw.findIndex((c) => c.id === Number(carpeta[1]));
    if (i < 0) return json({ error: 'no' }, 404);
    if (metodo === 'DELETE') {
      carpetasCw.splice(i, 1);
      return new Response(null, { status: 204 });
    }
    carpetasCw[i] = { ...carpetasCw[i], ...cuerpo.custom_filter };
    return json(carpetasCw[i]);
  }
  if (url === '/api/v1/accounts/1/conversations/filter?page=1' && metodo === 'POST') {
    return json({ meta: { mine_count: 0, unassigned_count: 0, all_count: conteoFiltro }, payload: [] });
  }
  // el listado y el meta de ConversationFinder (perform / perform_meta_only).
  const listado = /^\/api\/v1\/accounts\/1\/conversations(\/meta)?\?(.*)$/.exec(url);
  if (listado && metodo === 'GET') {
    const q = new URLSearchParams(listado[2]);
    // (medido en producción): con `updated_within`, Chatwoot devuelve todo sin paginar y con 1 o 7
    // días responde 500 a los 15 s (Rack::Timeout). El script ya no debe mandarlo nunca.
    if (q.has('updated_within')) return json({ error: 'Rack::Timeout' }, 500);
    if (listas.falla) return json({ error: 'caído' }, 500);
    const asignado = q.get('assignee_type') || 'all';
    const estado = q.get('status') || 'open';
    const tipo = q.get('conversation_type');
    type C = { status?: string; labels?: string[]; last_activity_at?: number; waiting_since?: number; meta?: { assignee?: unknown } };
    // Qué conversaciones hay en cada combinación (status, conversation_type, assignee_type), como las pestañas.
    let base: C[] | null = null;
    if (asignado === 'me') base = estado === 'open' && !tipo ? (listas.mias as C[]) : null;
    else if (tipo === 'unattended') base = estado === 'open' ? (listas.espera as C[]) : null;
    else if (estado === 'pending') base = listas.ia as C[];
    else if (estado === 'all') base = listas.todos as C[];
    else if (estado === 'open') base = (listas.todos as C[]).filter((c) => c.status === 'open');
    if (!base || !['me', 'all', 'unassigned'].includes(asignado)) return json({ error: 'caído' }, 500);
    // Como ConversationFinder: labels[] con tagged_with(any: true); los números, antes de filtrar por asignación.
    const etqs = q.getAll('labels[]');
    const antes = base.filter((c) => !etqs.length || etqs.some((e) => (c.labels ?? []).includes(e)));
    const sinAsesora = (c: C) => !c.meta?.assignee;
    const meta = { mine_count: asignado === 'me' ? antes.length : 0, assigned_count: 0, unassigned_count: antes.filter(sinAsesora).length, all_count: antes.length };
    if (listado[1]) return json({ meta });
    const todas = asignado === 'unassigned' ? antes.filter(sinAsesora) : [...antes];
    if (q.get('sort_by') === 'last_activity_at_desc') todas.sort((a, b) => (b.last_activity_at ?? 0) - (a.last_activity_at ?? 0));
    // sort_on_waiting_since, las que no esperan al final.
    if (q.get('sort_by') === 'waiting_since_asc') todas.sort((a, b) => (a.waiting_since ? 0 : 1) - (b.waiting_since ? 0 : 1) || (a.waiting_since ?? 0) - (b.waiting_since ?? 0));
    const pagina = Number(q.get('page') || 1);
    return json({ data: { meta, payload: todas.slice((pagina - 1) * 25, pagina * 25) } });
  }
  if (url === '/api/v1/accounts/1/labels' && metodo === 'GET') return json({ payload: etiquetasCuenta.map((title, i) => ({ id: i + 1, title, color: '#75a7f0' })) });
  if (url === '/api/v1/accounts/1/inboxes' && metodo === 'GET') return json({ payload: [{ id: 4, name: nombreBandeja, channel_type: 'Channel::Whatsapp' }] });
  return json({ error: 'no encontrado' }, 404);
}

describe('botones-ia.js (DASHBOARD_SCRIPTS de Chatwoot, )', () => {
  beforeAll(async () => {
    const r = await fetch('/chatwoot/botones-ia.js');
    expect(r.ok).withContext('el script se sirve desde public/ (Angular lo copia al build)').toBeTrue();
    codigo = await r.text();
    rutaOriginal = window.location.pathname + window.location.search;
  });

  beforeEach(() => {
    llamadas = [];
    mensajesPorConv = {};
    etiquetas = ['seguimiento'];
    falloNota = false;
    estadoConv = 'pending';
    conBot = true;
    rolPerfil = 'agent';
    continuaCrm = { activo: false, falla: false, resultado: 'respondera', mensaje: 'La IA atiende ya el último mensaje del cliente.' };
    servidor = { puedeCambiar: true, lineas: [{ bandeja: '4', nombre: 'WhatsApp +57 300 111 0001', encendido: true }], falla: false, detalle: 'normal', conexiones: {}, sinInterruptor: [], reemplazos: {} };
    listas = { espera: [], ia: [], todos: [], mias: [], falla: false };
    etiquetasCuenta = ['datos-minimos', 'caliente'];
    asignadaConv = { id: 3, available_name: 'Otra asesora [EJEMPLO]' };
    carpetasCw = [];
    conteoFiltro = 0;
    try { localStorage.removeItem('negocio.carpetas.candado'); } catch { /* nada */ }
    // lo que el script guarda en el navegador (catálogo, etiquetas, filtros y números) no pasa de una prueba a otra.
    for (const almacen of [localStorage, sessionStorage]) {
      Object.keys(almacen).filter((k) => k.startsWith('negocio.bandeja.')).forEach((k) => almacen.removeItem(k));
    }
    fallaResolver = false;
    fallaAsignar = false;
    tomarCrm = null;
    nombreBandeja = 'WhatsApp +57 300 111 0001 [EJEMPLO]';
    contenedor = document.createElement('div');
    contenedor.setAttribute('data-prueba-botones-ia', '');
    document.body.appendChild(contenedor);
    conSesion();
    history.pushState(null, '', CONVERSACION);
    dobleFetch();
  });

  afterEach(() => {
    g.__negocioBotonesIa?.detener();
    delete g.__negocioBotonesIa;
    g.__negocioFechasLista?.detener();
    delete g.__negocioFechasLista;
    // los ajustes nuevos que trae el cargador (la ficha y la guardia del audio).
    g.__negocioFichaContacto?.detener();
    delete g.__negocioFichaContacto;
    g.__negocioAudioGuardia?.detener();
    delete g.__negocioAudioGuardia;
    // «Números por QR», que también trae el cargador.
    g.__negocioNumerosQr?.detener();
    delete g.__negocioNumerosQr;
    // QA: los textos de Chatwoot en llano (también los trae el cargador).
    (g as unknown as { __negocioTextosChatwoot?: { detener(): void } }).__negocioTextosChatwoot?.detener();
    delete (g as unknown as { __negocioTextosChatwoot?: unknown }).__negocioTextosChatwoot;
    delete g.__negocioCargadorChatwoot;
    // el aviso «se abrió el panel» de cargador.js se repite cada minuto; no sigue vivo en otras pruebas.
    clearInterval((window as unknown as { __negocioCargadorAviso?: number }).__negocioCargadorAviso);
    document.querySelectorAll('script[data-negocio-chatwoot]').forEach((s) => s.remove());
    document.getElementById('negocio-botones-ia-estilo')?.remove();
    document.getElementById('negocio-ia-continua-aviso')?.remove();
    document.getElementById('negocio-aviso-breve')?.remove();
    document.documentElement.removeAttribute('data-negocio-admin');
    contenedor.remove();
    sinSesion();
    history.replaceState(null, '', rutaOriginal);
  });

  describe('«IA en este chat» (caja de respuesta)', () => {
    // F5: con una conversación abierta, repintar el botón escribía el mismo texto otra vez; eso despertaba
    // al observador, que repintaba… (en producción, ~45 vueltas por segundo y el navegador ocupado todo el tiempo).
    it('con la conversación quieta no vuelve a tocar el DOM (sin bucle con su propio observador)', async () => {
      const botonContinua = () => document.getElementById('negocio-ia-continua');
      continuaCrm.activo = true;
      montar(cajaDeRespuesta());
      cargarScript();
      await esperarHasta(() => !!botonChat() && botonChat()!.getAttribute('data-estado') === 'encendida' && !!botonContinua());
      await esperar(100);
      let cambios = 0;
      const vigia = new MutationObserver((l) => { cambios += l.filter((m) => m.type !== 'attributes').length; });
      vigia.observe(document.body, { childList: true, subtree: true, characterData: true });
      // Un cambio ajeno despierta al observador del script: repinta, pero sin escribir nada nuevo.
      const ajeno = document.createElement('i');
      document.body.appendChild(ajeno);
      await esperar(200);
      vigia.disconnect();
      ajeno.remove();
      expect(cambios).toBe(1);
      expect(botonChat()!.textContent).toContain('IA encendida');
      expect(botonContinua()!.textContent).toContain('La IA continúa');
    });

    it('aparece justo después del botón de plantillas de WhatsApp, encendida si no hay «ia-apagada»', async () => {
      montar(cajaDeRespuesta());
      cargarScript();
      await esperarHasta(() => !!botonChat() && botonChat()!.getAttribute('data-estado') !== 'desconocido');
      const b = botonChat();
      expect(b).not.toBeNull();
      expect(b!.previousElementSibling!.hasAttribute('data-whatsapp')).toBeTrue();
      expect(b!.getAttribute('data-estado')).toBe('encendida');
      expect(b!.textContent).toContain('IA encendida');
      expect(b!.title).toBe('IA encendida en esta conversación. Pulsa para apagarla.');
      // F5: las etiquetas vienen en la misma conversación; no se piden aparte.
      expect(llamadasA('/conversations/42/labels', 'GET').length).toBe(0);
      const lectura = llamadasA('/conversations/42', 'GET')[0];
      expect(lectura.cabeceras['access-token']).toBe('tok-sesion-ejemplo');
      expect(lectura.cabeceras.client).toBe('cli-ejemplo');
      expect(lectura.cabeceras.uid).toBe('asesora@ejemplo.invalid');
    });

    it('muestra «IA apagada» si la conversación tiene la etiqueta «ia-apagada»', async () => {
      etiquetas = ['ia-apagada', 'seguimiento'];
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar();
      expect(botonChat()!.getAttribute('data-estado')).toBe('apagada');
      expect(botonChat()!.textContent).toContain('IA apagada');
    });

    it('al pulsar actúa sin pedir confirmación (responsable: «simplemente actívalo y desactívalo»)', async () => {
      const confirmar = spyOn(window, 'confirm').and.returnValue(false);
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar();
      botonChat()!.click();
      await esperar(120);
      expect(confirmar).not.toHaveBeenCalled();
      expect(etiquetas).toEqual(['seguimiento', 'ia-apagada']);
    });

    it('apagar: añade «ia-apagada» sin quitar las otras y deja una nota privada con quién lo hizo', async () => {
      spyOn(window, 'confirm').and.returnValue(true);
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar();
      botonChat()!.click();
      await esperar(120);
      const escritura = llamadasA('/conversations/42/labels', 'POST');
      expect(escritura.length).toBe(1);
      expect(escritura[0].cuerpo).toEqual({ labels: ['seguimiento', 'ia-apagada'] });
      expect(escritura[0].cabeceras['access-token']).toBe('tok-sesion-ejemplo');
      const nota = llamadasA('/conversations/42/messages', 'POST');
      expect(nota.length).toBe(1);
      expect(nota[0].cuerpo.private).toBeTrue();
      expect(nota[0].cuerpo.content).toBe('IA apagada en este chat por Asesora [EJEMPLO] (botón «IA» de la caja de respuesta).');
      expect(botonChat()!.getAttribute('data-estado')).toBe('apagada');
      // el CRM recibe el aviso con la sesión de quien pulsó y la marca de su dispositivo (lo coteja con Chatwoot).
      const aviso = llamadasA(API_TRAZA_IA_CHAT, 'POST');
      expect(aviso.length).toBe(1);
      expect(aviso[0].cuerpo).toEqual({ conversacion: 42, encendida: false, retoma: false });
      expect(aviso[0].cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
      expect(aviso[0].cabeceras['X-Dispositivo']).toMatch(/^[A-Za-z0-9-]{8,64}$/);
    });

    it('encender: quita «ia-apagada» y deja la nota de encendido', async () => {
      etiquetas = ['ia-apagada', 'caliente'];
      const confirmar = spyOn(window, 'confirm').and.returnValue(true);
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar();
      botonChat()!.click();
      await esperar(120);
      expect(confirmar).not.toHaveBeenCalled();
      expect(llamadasA('/conversations/42/labels', 'POST')[0].cuerpo).toEqual({ labels: ['caliente'] });
      expect(llamadasA('/conversations/42/messages', 'POST')[0].cuerpo.content).toBe(
        'IA encendida otra vez en este chat por Asesora [EJEMPLO] (botón «IA» de la caja de respuesta).',
      );
      expect(botonChat()!.getAttribute('data-estado')).toBe('encendida');
      expect(llamadasA('/toggle_status')).withContext('pending: no hace falta devolverla a la IA').toEqual([]);
    });

    it('encender en una conversación abierta (la lleva una persona): la devuelve a la IA (pending) tras confirmarlo', async () => {
      etiquetas = ['ia-apagada'];
      estadoConv = 'open';
      const confirmar = spyOn(window, 'confirm').and.returnValue(true);
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar();
      expect(botonChat()!.getAttribute('data-estado')).toBe('apagada');
      botonChat()!.click();
      await esperar(150);
      expect(confirmar).not.toHaveBeenCalled();
      expect(etiquetas).toEqual([]);
      // Las escrituras en Chatwoot (el aviso a la auditoría del CRM, va aparte).
      const posts = llamadas.filter((l) => l.metodo === 'POST' && l.url.startsWith('/api/v1/')).map((l) => l.url.split('/').pop());
      expect(posts).toEqual(['labels', 'messages', 'toggle_status']);
      expect(llamadasA(API_TRAZA_IA_CHAT, 'POST')[0].cuerpo).toEqual({ conversacion: 42, encendida: true, retoma: true });
      expect(llamadasA('/toggle_status')[0].cuerpo).toEqual({ status: 'pending' });
      expect(llamadasA('/toggle_status')[0].cabeceras['access-token']).toBe('tok-sesion-ejemplo');
      expect(llamadasA('/messages', 'POST')[0].cuerpo.content).toContain('la IA retoma la conversación');
      expect(botonChat()!.getAttribute('data-estado')).toBe('encendida');
    });

    it('estado real: abierta sin la etiqueta → «IA en pausa» (la lleva una persona); pulsar la apaga del todo', async () => {
      estadoConv = 'open';
      const confirmar = spyOn(window, 'confirm').and.returnValue(true);
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar();
      const b = botonChat()!;
      expect(b.getAttribute('data-estado')).toBe('persona');
      expect(b.textContent).toContain('IA en pausa');
      expect(b.title).toContain('una persona lleva esta conversación');
      b.click();
      await esperar(150);
      expect(confirmar).not.toHaveBeenCalled();
      expect(etiquetas).toEqual(['seguimiento', 'ia-apagada']);
      expect(llamadasA('/toggle_status')).toEqual([]);
      expect(botonChat()!.getAttribute('data-estado')).toBe('apagada');
    });

    it('en una línea sin IA según el CRM (la 300 fuera de bandejasIa): «Sin IA en esta línea», gris y no se pulsa', async () => {
      servidor.bandejasIa = ['5', '6'];
      montar(cajaDeRespuesta());
      cargarScript();
      await esperarHasta(() => botonChat()?.getAttribute('data-estado') === 'sin-ia');
      const b = botonChat()!;
      expect(b.getAttribute('data-estado')).toBe('sin-ia');
      expect(b.textContent).toContain('Sin IA en esta línea');
      expect(b.title).toBe('Línea atendida solo por asesoras: aquí no hay IA.');
      expect(b.disabled).toBeTrue();
      b.click();
      await esperar();
      expect(llamadas.filter((l) => l.metodo !== 'GET')).toEqual([]);
    });

    it('en una línea con IA (la bandeja en bandejasIa), el botón de siempre', async () => {
      servidor.bandejasIa = ['4'];
      montar(cajaDeRespuesta());
      cargarScript();
      await esperarHasta(() => !!botonChat() && botonChat()!.getAttribute('data-estado') !== 'desconocido');
      await esperar();
      expect(botonChat()!.getAttribute('data-estado')).toBe('encendida');
    });

    it('estado real: la bandeja sin bot (apagado general) → gris, «IA apagada en la línea» y no se pulsa', async () => {
      conBot = false;
      const confirmar = spyOn(window, 'confirm').and.returnValue(true);
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar();
      const b = botonChat()!;
      expect(b.getAttribute('data-estado')).toBe('sin-bot');
      expect(b.textContent).toContain('IA apagada en la línea');
      expect(b.disabled).toBeTrue();
      b.click();
      await esperar();
      expect(confirmar).not.toHaveBeenCalled();
      expect(llamadas.filter((l) => l.metodo === 'POST')).toEqual([]);
    });

    it('si otra persona ya la apagó antes del clic (la etiqueta se relee al escribir), no escribe ni deja nota', async () => {
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar();
      etiquetas = ['seguimiento', 'ia-apagada'];
      botonChat()!.click();
      await esperar(120);
      expect(llamadas.filter((l) => l.metodo === 'POST')).toEqual([]);
      expect(botonChat()!.getAttribute('data-estado')).toBe('apagada');
    });

    it('si falla la nota, avisa y el estado que muestra es el medido', async () => {
      spyOn(window, 'confirm').and.returnValue(true);
      const alerta = spyOn(window, 'alert');
      falloNota = true;
      montar(cajaDeRespuesta());
      cargarScript();
      // se espera a lo medido, no un tiempo fijo. Con el navegador ocupado (primera prueba de la suite
      // completa) la primera lectura (etiquetas, conversación, bot de la bandeja) no había terminado a los 60 ms: el
      // botón seguía «desconocido» y deshabilitado, y el clic no hacía nada.
      await hastaQue(() => botonChat()?.getAttribute('data-estado') === 'encendida');
      expect(botonChat()!.getAttribute('data-estado')).withContext('estado medido antes de pulsar').toBe('encendida');
      expect(botonChat()!.disabled).toBeFalse();
      botonChat()!.click();
      // Termina cuando avisó, dejó de trabajar y volvió a medir (el botón pulsable otra vez).
      await hastaQue(() => alerta.calls.count() > 0 && !botonChat()!.disabled && botonChat()!.getAttribute('data-estado') !== 'encendida');
      expect(alerta).toHaveBeenCalledTimes(1);
      expect(String(alerta.calls.mostRecent().args[0])).toContain('no se pudo dejar la nota privada');
      expect(botonChat()!.getAttribute('data-estado')).toBe('apagada');
    });

    it('vuelve a ponerse si Chatwoot redibuja la caja de respuesta', async () => {
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar();
      expect(botonChat()).not.toBeNull();
      montar(cajaDeRespuesta());
      await esperar();
      const b = botonChat();
      expect(b).not.toBeNull();
      expect(b!.previousElementSibling!.hasAttribute('data-whatsapp')).toBeTrue();
      expect(document.querySelectorAll('#negocio-ia-chat').length).toBe(1);
    });

    it('sin el botón de WhatsApp (nota privada) se pone al final de la fila', async () => {
      montar(cajaDeRespuesta(false));
      cargarScript();
      await esperar();
      const fila = document.querySelector('.left-wrap')!;
      expect(fila.lastElementChild).toBe(botonChat());
    });

    it('no pone nada si no encuentra la caja de respuesta, y lo dice en console.debug', async () => {
      const depurar = spyOn(console, 'debug');
      montar('<div class="flex justify-between p-3"><div class="otra-fila"><button><span class="i-ph-whatsapp-logo"></span></button></div></div>');
      cargarScript();
      await esperar();
      expect(botonChat()).toBeNull();
      expect(llamadasA('/labels')).toEqual([]);
      expect(depurar.calls.allArgs().some((a) => String(a[0]).includes('no encuentro la caja de respuesta'))).toBeTrue();
    });

    it('una .left-wrap sin «Enviar» al lado no es la caja de respuesta', async () => {
      montar('<div><div class="left-wrap"><button><span class="i-ph-whatsapp-logo"></span></button></div><div class="right-wrap"></div></div>');
      cargarScript();
      await esperar();
      expect(botonChat()).toBeNull();
    });

    it('fuera de una conversación no se pone', async () => {
      history.replaceState(null, '', '/app/accounts/1/contacts');
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar();
      expect(botonChat()).toBeNull();
    });

    it('sin sesión de Chatwoot no pinta nada ni llama a nadie', async () => {
      sinSesion();
      montar(cajaDeRespuesta() + menuDeChatwoot());
      cargarScript();
      await esperar();
      expect(botonChat()).toBeNull();
      expect(moduloGeneral()).toBeNull();
      expect(llamadas).toEqual([]);
    });
  });

  describe('«La IA continúa» (el «Que siga la IA» de una instalación real)', () => {
    const botonContinua = () => document.getElementById('negocio-ia-continua') as HTMLButtonElement | null;

    it('apagada en el CRM (CRM_IA_CONTINUA): no aparece', async () => {
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar();
      expect(botonChat()).not.toBeNull();
      expect(botonContinua()).toBeNull();
      expect(llamadasA(API_CONTINUA, 'GET').length).toBe(1);
    });

    it('encendida: aparece justo después de «IA encendida», también con la IA en pausa o apagada en el chat', async () => {
      continuaCrm.activo = true;
      estadoConv = 'open';
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar(120);
      const b = botonContinua();
      expect(b).not.toBeNull();
      expect(b!.previousElementSibling!.id).toBe('negocio-ia-chat');
      expect(b!.textContent).toContain('La IA continúa');
      expect(b!.disabled).toBeFalse();
    });

    it('con la IA apagada en la línea (sin bot) no se puede pulsar', async () => {
      continuaCrm.activo = true;
      conBot = false;
      const confirmar = spyOn(window, 'confirm').and.returnValue(true);
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar(120);
      expect(botonContinua()!.disabled).toBeTrue();
      botonContinua()!.click();
      await esperar();
      expect(confirmar).not.toHaveBeenCalled();
      expect(llamadasA(API_CONTINUA, 'POST')).toEqual([]);
    });

    it('pulsar: sin confirmación, manda SOLO el número de la conversación, con la sesión de Chatwoot (X-Cw-*)', async () => {
      continuaCrm.activo = true;
      estadoConv = 'open';
      const confirmar = spyOn(window, 'confirm').and.returnValue(true);
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar(120);
      botonContinua()!.click();
      await esperar(150);
      expect(confirmar).not.toHaveBeenCalled();
      const p = llamadasA(API_CONTINUA, 'POST');
      expect(p.length).toBe(1);
      expect(p[0].cuerpo).toEqual({ conversacion: 42 });
      expect(p[0].cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
      expect(document.getElementById('negocio-ia-continua-aviso')!.textContent).toContain('La IA atiende ya el último mensaje');
      // El estado se vuelve a medir en Chatwoot después (F5: la conversación trae sus etiquetas).
      expect(llamadas.filter((l) => /\/conversations\/42$/.test(l.url) && l.metodo === 'GET').length).toBeGreaterThan(1);
    });

    it('no pide confirmación: aunque el navegador la rechazara, el clic manda la petición (responsable)', async () => {
      continuaCrm.activo = true;
      const confirmar = spyOn(window, 'confirm').and.returnValue(false);
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar(120);
      botonContinua()!.click();
      await esperar(150);
      expect(confirmar).not.toHaveBeenCalled();
      expect(llamadasA(API_CONTINUA, 'POST').length).toBe(1);
    });

    it('doble clic: una sola petición (el botón se desactiva mientras trabaja)', async () => {
      continuaCrm.activo = true;
      spyOn(window, 'confirm').and.returnValue(true);
      montar(cajaDeRespuesta());
      cargarScript();
      // Esperas por condición, no por tiempo fijo: con la máquina cargada (primera prueba de la corrida) 120/150 ms no bastaban.
      // se espera a que el botón esté HABILITADO, no solo a que exista. Nace desactivado mientras lee el
      // estado del chat; con la suite completa a veces los dos clics caían ahí y no salía ninguna petición (0 en vez de 1).
      await esperarHasta(() => !!botonContinua() && !botonContinua()!.disabled, 6000);
      const b = botonContinua()!;
      expect(b.disabled).withContext('habilitado antes de pulsar').toBeFalse();
      b.click();
      b.click();
      expect(b.disabled).toBeTrue();
      await esperarHasta(() => llamadasA(API_CONTINUA, 'POST').length > 0 && !botonContinua()!.disabled, 6000);
      await esperar(50);
      expect(llamadasA(API_CONTINUA, 'POST').length).toBe(1);
      expect(botonContinua()!.disabled).toBeFalse();
    }, 15000); // dos esperas de hasta 6 s cada una con la suite completa y cobertura

    it('si el CRM lo rechaza, avisa con el motivo', async () => {
      continuaCrm.activo = true;
      continuaCrm.falla = true;
      spyOn(window, 'confirm').and.returnValue(true);
      const alerta = spyOn(window, 'alert');
      montar(cajaDeRespuesta());
      cargarScript();
      await esperar(120);
      botonContinua()!.click();
      await esperar(150);
      expect(alerta).toHaveBeenCalledOnceWith('La IA no pudo continuar: La IA está apagada en toda esta línea');
    });
  });

  describe('menú: «Menciones», «Participar» y «Desatendido» ocultas', () => {
    it('oculta las tres por su `name` y deja visibles las demás', async () => {
      rolPerfil = 'administrator'; // Ajustes visible: vista de un administrador (a las asesoras se les oculta)
      montar(menuDeChatwoot());
      cargarScript();
      await esperar();
      for (const n of ['Mentions', 'Participating', 'Unattended']) {
        expect(visible(contenedor.querySelector(`aside li[name="${n}"]`))).withContext(n).toBeFalse();
      }
      expect(visible(contenedor.querySelector('aside li[name="All"]'))).toBeTrue();
      expect(visible(contenedor.querySelector('[data-grupo="conversaciones"]'))).toBeTrue();
      expect(visible(contenedor.querySelector('[data-grupo="empresas"]'))).toBeTrue();
      expect(visible(contenedor.querySelector('[data-grupo="ajustes"]'))).toBeTrue();
      expect(visible(contenedor.querySelector('[data-grupo="informes"]'))).toBeTrue();
      expect(visible(contenedor.querySelector('[data-grupo="captain"]'))).toBeTrue();
      expect(visible(contenedor.querySelector('aside li[name="Settings"]'))).withContext('la hoja «Settings» de Captain').toBeTrue();
      expect(visible(contenedor.querySelector('[data-grupo="campanas"]'))).toBeTrue();
    });

    it('a la asesora le oculta «Carpetas» (también plegada y sin hojas), «Equipos» y «Canales», y le deja «Etiquetas» y «Todas»', async () => {
      montar(menuDeChatwoot());
      cargarScript();
      await esperar();
      for (const m of ['carpetas', 'carpetas-plegada', 'equipos', 'canales']) {
        const li = contenedor.querySelector<HTMLElement>(`[data-sub="${m}"]`)!;
        expect(li.isConnected).withContext(m).toBeTrue();
        expect(visible(li)).withContext(m).toBeFalse();
      }
      for (const n of ['Mi carpeta-3', 'contact center-1', 'WhatsApp 3001110001-4']) {
        expect(contenedor.querySelector<HTMLElement>(`aside li[name="${n}"]`)!.offsetParent).withContext(n).toBeNull();
      }
      expect(visible(contenedor.querySelector('[data-sub="etiquetas"]'))).withContext('Etiquetas').toBeTrue();
      expect(visible(contenedor.querySelector('aside li[name="caliente-20"]'))).withContext('la etiqueta caliente').toBeTrue();
      expect(visible(contenedor.querySelector('aside li[name="All"]'))).toBeTrue();
      expect(visible(contenedor.querySelector('[data-grupo="conversaciones"]'))).toBeTrue();
      // Menú plegado: en la ventana flotante caen las hojas de carpeta, equipo y canal; la etiqueta y «Todas» siguen.
      for (const h of ['carpeta', 'equipo', 'canal']) {
        expect(visible(contenedor.querySelector(`[data-plegado-hoja="${h}"]`))).withContext(`plegado: ${h}`).toBeFalse();
      }
      expect(visible(contenedor.querySelector('[data-plegado-hoja="etiqueta"]'))).withContext('plegado: etiqueta').toBeTrue();
      expect(visible(contenedor.querySelector('[data-plegado] li'))).withContext('plegado: Todas').toBeTrue();
    });

    it('a la asesora le oculta Ajustes (también plegado); al administrador le deja ver Ajustes, Carpetas, Equipos y Canales', async () => {
      montar(menuDeChatwoot());
      cargarScript();
      await esperar();
      expect(visible(contenedor.querySelector('[data-grupo="ajustes"]'))).withContext('asesora: Ajustes').toBeFalse();
      expect(visible(contenedor.querySelector('[data-icono="ajustes"]'))).withContext('asesora: Ajustes plegado').toBeFalse();
      expect(visible(contenedor.querySelector('aside li[name="Settings"]'))).withContext('la hoja «Settings» de Captain no cae').toBeTrue();
      expect(llamadasA('/api/v1/profile', 'GET').length).withContext('una sola lectura del rol').toBeGreaterThan(0);

      document.documentElement.removeAttribute('data-negocio-admin');
      g.__negocioBotonesIa?.detener();
      delete g.__negocioBotonesIa;
      rolPerfil = 'administrator';
      montar(menuDeChatwoot());
      cargarScript();
      await esperar();
      expect(document.documentElement.getAttribute('data-negocio-admin')).toBe('1');
      for (const s of ['[data-grupo="ajustes"]', '[data-icono="ajustes"]', '[data-sub="carpetas"]', '[data-sub="carpetas-plegada"]', '[data-sub="equipos"]', '[data-sub="canales"]', '[data-plegado-hoja="canal"]']) {
        expect(visible(contenedor.querySelector(s))).withContext(`administrador: ${s}`).toBeTrue();
      }
      // Lo que se oculta a todos sigue oculto también al administrador.
      expect(visible(contenedor.querySelector('aside li[name="Mentions"]'))).withContext('administrador: Menciones').toBeFalse();
      expect(visible(contenedor.querySelector('[data-grupo="contactos"]'))).withContext('administrador: Contactos').toBeFalse();
    });

    it('si falla la lectura del rol, Ajustes y los subgrupos siguen ocultos y no se reintenta en bucle', async () => {
      (window.fetch as jasmine.Spy).and.callFake((entrada: RequestInfo | URL, init: RequestInit = {}) => {
        const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
        if (url === '/api/v1/profile') { llamadas.push({ metodo: 'GET', url, cuerpo: undefined, cabeceras: {} }); return Promise.resolve(new Response('{}', { status: 500 })); }
        return Promise.resolve(responder(entrada, init));
      });
      rolPerfil = 'administrator';
      montar(menuDeChatwoot());
      cargarScript();
      await esperar();
      montar(menuDeChatwoot());
      await esperar();
      expect(visible(contenedor.querySelector('[data-grupo="ajustes"]'))).toBeFalse();
      expect(visible(contenedor.querySelector('[data-sub="canales"]'))).toBeFalse();
      expect(llamadasA('/api/v1/profile', 'GET').length).withContext('una lectura por cuenta, sin bucle').toBe(1);
    });

    it('oculta el grupo «Contactos» entero (sigue en el DOM) y «IA de WhatsApp» sigue visible, al final y con su forma', async () => {
      montar(menuDeChatwoot());
      cargarScript();
      await esperar();
      const contactos = contenedor.querySelector<HTMLElement>('[data-grupo="contactos"]')!;
      expect(contactos.isConnected).toBeTrue();
      expect(visible(contactos)).toBeFalse();
      for (const n of ['All Contacts', 'Active', 'caliente-19']) {
        expect(contenedor.querySelector<HTMLElement>(`aside li[name="${n}"]`)!.offsetParent).withContext(n).toBeNull();
      }
      const modulo = moduloGeneral()!;
      expect(visible(modulo)).toBeTrue();
      expect(modulo.offsetParent).not.toBeNull();
      expect(modulo.parentElement!.lastElementChild).toBe(modulo);
      // La forma de un grupo VISIBLE (Ajustes), no la de Contactos (oculto).
      const ajustes = contenedor.querySelector('[data-grupo="ajustes"]')!;
      expect(modulo.className).toBe(ajustes.className);
      expect(modulo.querySelector('a')!.className.split(' ').sort()).toEqual(CABECERA.split(' ').sort());
      expect(modulo.textContent).toContain('IA de WhatsApp');
    });

    it('oculta «Mi bandeja de entrada» (a[name=Inbox]) y deja visibles Conversaciones, Informes, Campañas, Ajustes e «IA de WhatsApp» con la forma de Ajustes', async () => {
      rolPerfil = 'administrator'; // Ajustes visible: vista de un administrador (a las asesoras se les oculta)
      montar(menuDeChatwoot());
      cargarScript();
      await esperar();
      const bandeja = contenedor.querySelector('aside a[name="Inbox"]')!.parentElement!;
      expect(bandeja.isConnected).toBeTrue();
      expect(visible(bandeja)).toBeFalse();
      for (const g of ['conversaciones', 'informes', 'campanas', 'ajustes']) {
        expect(visible(contenedor.querySelector(`[data-grupo="${g}"]`))).withContext(g).toBeTrue();
      }
      expect(visible(contenedor.querySelector('aside li[name="All"]'))).withContext('la hoja «Todas» (mismo icono i-lucide-inbox)').toBeTrue();
      const modulo = moduloGeneral()!;
      expect(visible(modulo)).toBeTrue();
      expect(modulo.className).toBe(contenedor.querySelector('[data-grupo="ajustes"]')!.className);
      expect(modulo.querySelector('a')!.className.split(' ').sort()).toEqual(CABECERA.split(' ').sort());
      // En la ventana flotante del menú plegado, «Todas» (con el icono de bandeja) sigue.
      expect(visible(contenedor.querySelector('[data-plegado] li'))).toBeTrue();
    });

    it('DOM medido en producción (grupos = DIV): el selector viejo `aside a[name="Contacts"]` no encuentra nada y el módulo sale igual, en la lista de arriba', async () => {
      montar(menuDeChatwoot());
      expect(contenedor.querySelector('aside a[name="Contacts"]')).withContext('con el selector viejo no aparecía (medido)').toBeNull();
      expect(contenedor.querySelector('aside a[name="Settings"]')).toBeNull();
      cargarScript();
      await esperar();
      const modulo = moduloGeneral();
      expect(modulo).not.toBeNull();
      expect(modulo!.parentElement!.hasAttribute('data-arriba')).withContext('no dentro de Captain (su hoja «Settings»)').toBeTrue();
      expect(contenedor.querySelector('[data-grupo="captain"] #negocio-ia-general')).toBeNull();
    });

    it('si el grupo modelo está activo, el módulo no copia el estado activo', async () => {
      montar(menuDeChatwoot('flex items-center gap-2 px-1.5 py-1 rounded-lg h-8 min-w-0 text-n-slate-12 bg-n-alpha-2 font-medium'));
      cargarScript();
      await esperar();
      const clases = moduloGeneral()!.querySelector('a')!.className.split(' ');
      expect(clases).not.toContain('bg-n-alpha-2');
      expect(clases).not.toContain('font-medium');
      expect(clases).toContain('text-n-slate-11');
      expect(clases).toContain('hover:bg-n-alpha-2');
    });

    it('en el menú plegado oculta el icono de «Contactos» y deja los demás', async () => {
      rolPerfil = 'administrator'; // Ajustes visible: vista de un administrador (a las asesoras se les oculta)
      montar(menuDeChatwoot());
      cargarScript();
      await esperar();
      const iconos = ['bandeja', 'conversaciones', 'contactos', 'ajustes', 'contactos-boton', 'informes-boton'].map((n) => visible(contenedor.querySelector(`[data-icono="${n}"]`)));
      expect(iconos).toEqual([false, true, false, true, false, true]);
    });

    it('en el menú plegado también, por la ruta', async () => {
      montar(menuDeChatwoot());
      cargarScript();
      await esperar();
      const items = Array.from(contenedor.querySelectorAll('[data-plegado] li'));
      // Todas, Menciones, Desatendido, 3 de Contactos, Empresas, y carpeta, equipo, canal y etiqueta.
      expect(items.map((li) => visible(li))).toEqual([true, false, false, false, false, false, true, false, false, false, true]);
    });

    it('sigue oculto tras redibujar el menú', async () => {
      montar(menuDeChatwoot());
      cargarScript();
      await esperar();
      montar(menuDeChatwoot());
      await esperar();
      expect(visible(contenedor.querySelector('aside li[name="Mentions"]'))).toBeFalse();
      expect(document.querySelectorAll('#negocio-botones-ia-estilo').length).toBe(1);
    });
  });

  describe('«IA de WhatsApp» (apagado general, al final del menú)', () => {
    it('un administrador ve la línea y la apaga tras confirmar; la sesión va en X-Cw-*', async () => {
      montar(menuDeChatwoot());
      cargarScript();
      await esperar();
      const modulo = moduloGeneral()!;
      expect(modulo).not.toBeNull();
      expect(modulo.parentElement!.lastElementChild).toBe(modulo);
      expect(modulo.querySelector('a')!.title).toBe('IA de WhatsApp: ENCENDIDA. Pulsa para ver cada línea.');
      const lectura = llamadasA(API_CRM, 'GET')[0];
      expect(lectura.cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
      expect(lectura.cabeceras['X-Cw-Client']).toBe('cli-ejemplo');
      expect(lectura.cabeceras['X-Cw-Uid']).toBe('asesora@ejemplo.invalid');
      modulo.querySelector('a')!.click();
      await esperar();
      const apagar = Array.from(modulo.querySelectorAll('button')).find((b) => b.textContent === 'Apagar')!;
      apagar.click();
      await esperar();
      expect(llamadasA(API_CRM, 'POST')).toEqual([]);
      const si = Array.from(modulo.querySelectorAll('button')).find((b) => b.textContent === 'Sí, apagar')!;
      si.click();
      await esperar(120);
      const post = llamadasA(API_CRM, 'POST');
      expect(post.length).toBe(1);
      expect(post[0].url).toBe(API_CRM + '/4');
      expect(post[0].cuerpo).toEqual({ encendido: false });
      expect(modulo.querySelector('[data-estado]')!.getAttribute('data-valor')).toBe('apagada');
      expect(modulo.textContent).toContain('2 conversaciones pasaron a contact center');
    });

    it('quien no es administrador ve el estado sin botones', async () => {
      servidor.puedeCambiar = false;
      montar(menuDeChatwoot());
      cargarScript();
      await esperar();
      moduloGeneral()!.querySelector('a')!.click();
      await esperar();
      expect(moduloGeneral()!.querySelectorAll('button').length).toBe(0);
      expect(moduloGeneral()!.textContent).toContain('Solo administración puede encender o apagar la IA de una línea.');
    });

    describe('req. 05 del negocio: líneas conectadas e IA por cuenta', () => {
      const tarjeta = (b: string) => moduloGeneral()!.querySelector(`[data-linea="${b}"]`) as HTMLElement;
      const texto = (b: string, sel: string) => tarjeta(b).querySelector(sel)!.textContent!.trim();
      const botones = (b: string) => Array.from(tarjeta(b).querySelectorAll('button')).map((x) => x.textContent);
      const abrir = async () => {
        montar(menuDeChatwoot());
        cargarScript();
        await esperar();
        moduloGeneral()!.querySelector('a')!.click();
        await esperar();
      };

      beforeEach(() => {
        servidor.lineas = [
          { bandeja: '4', nombre: 'WhatsApp +57 300 111 0001', encendido: true },
          { bandeja: '6', nombre: 'WhatsApp +57 300 111 0002', encendido: true },
        ];
      });

      it('cada línea: identificación (bandeja, número, canal), conexión con la regla en el title, agente de IA e interruptor', async () => {
        servidor.lineas[1]!.encendido = false;
        servidor.conexiones['4'] = { estado: 'sin-actividad', motivo: 'Ningún mensaje entrante en las últimas 24 h.', ultimoEntrante: T_AYER, ultimoSaliente: T_AYER + 60, desde: T_AYER, reautorizar: false, exacta: true };
        servidor.sinInterruptor = [
          {
            bandeja: '5',
            nombre: 'WhatsApp CRM',
            nombreBandeja: 'WhatsApp CRM',
            numero: null,
            canal: 'API (canal propio, sin Meta)',
            agenteIa: 'Agente IA CRM Negocio',
            interruptor: null,
            conexion: { estado: 'sin-actividad', motivo: 'Esta línea no tiene ningún mensaje entrante.', ultimoEntrante: null, ultimoSaliente: null, desde: null, reautorizar: false, exacta: true },
          },
        ];
        await abrir();
        const lectura = llamadasA(API_LINEAS, 'GET')[0];
        expect(lectura).withContext('al abrir el panel se pide el detalle').toBeDefined();
        expect(lectura.cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
        expect(Array.from(moduloGeneral()!.querySelectorAll('[data-linea]')).map((x) => x.getAttribute('data-linea')))
          .withContext('solo las líneas con interruptor; la 5 que manda un CRM anterior no se pinta')
          .toEqual(['4', '6']);

        // La 300: encendida, sin actividad desde ayer 10:14 (hora local).
        expect(texto('4', '[data-nombre]')).toBe('WhatsApp +57 300 111 0001');
        expect(texto('4', '[data-identificacion]')).toBe('En Chatwoot: «WhatsApp 3001110001» · +57 300 111 0001 · WhatsApp Cloud API (claves de Meta)');
        const con4 = tarjeta('4').querySelector('[data-conexion]') as HTMLElement;
        expect(con4.getAttribute('data-conexion')).toBe('sin-actividad');
        expect(con4.textContent).toBe('Conexión: Sin actividad desde 7-nov 10:14');
        expect(con4.title).toContain(REGLA);
        expect(con4.title).toContain('Último entrante: 7-nov 10:14. Último enviado: 7-nov 10:15.');
        expect(texto('4', '[data-agente]')).toBe('IA: Agente IA CRM Negocio');
        expect(texto('4', '[data-atencion]')).toBe('Contesta primero la IA; las asesoras pueden tomar cualquier conversación.');
        expect(botones('4')).toEqual(['Apagar']);

        // La 304: conectada, IA apagada → la atienden asesoras.
        const con6 = tarjeta('6').querySelector('[data-conexion]') as HTMLElement;
        expect(con6.textContent).toBe('Conexión: Conectada');
        expect(con6.title).toContain('Último entrante: 8-nov 07:56.');
        expect(texto('6', '[data-agente]')).toBe('IA: ninguna, atienden las asesoras');
        expect(texto('6', '[data-atencion]')).toBe('Contestan las asesoras, como siempre.');
        expect(botones('6')).toEqual(['Encender']);

        expect(tarjeta('5')).toBeNull();
        expect(moduloGeneral()!.querySelector('[data-sin-interruptor]')).toBeNull();

        expect(moduloGeneral()!.querySelector('[data-nota-lineas]')!.textContent).toBe(
          'Cada línea va por separado: encender o apagar la IA de una no cambia las demás. Con la IA apagada, las asesoras siguen atendiendo.',
        );
        expect(moduloGeneral()!.querySelector('[data-medido]')!.textContent).toBe('Medido a las 07:57 (hora local).');
      });

      it('«Revisar conexión» y «No se pudo medir» se ven tal cual, con el motivo medido en el title', async () => {
        servidor.conexiones['4'] = { estado: 'revisar', motivo: 'Los 2 últimos mensajes enviados por la línea quedaron «fallidos» en Chatwoot.', ultimoEntrante: T_HOY, ultimoSaliente: T_HOY, desde: null, reautorizar: false, exacta: true };
        servidor.reemplazos['6'] = {
          bandeja: '6',
          nombre: 'WhatsApp +57 300 111 0002',
          nombreBandeja: 'WhatsApp 3001110002',
          numero: '+57 300 111 0002',
          canal: 'WhatsApp Cloud API (claves de Meta)',
          agenteIa: null,
          agenteIaError: 'No se pudo leer (Chatwoot GET /inboxes/6/agent_bot respondió 500)',
          interruptor: null,
          conexion: { estado: 'sin-medida', motivo: 'No se pudo medir: Chatwoot respondió 500', ultimoEntrante: null, ultimoSaliente: null, desde: null, reautorizar: false, exacta: false },
        };
        await abrir();
        // Sin leer el bot: lo dice, no afirma quién contesta primero ni enseña un interruptor con un estado que no se sabe.
        expect(texto('6', '[data-agente]')).toBe('IA: No se pudo leer (Chatwoot GET /inboxes/6/agent_bot respondió 500)');
        expect(tarjeta('6').querySelector('[data-atencion]')).toBeNull();
        expect(botones('6')).toEqual([]);
        expect(texto('4', '[data-conexion]')).toBe('Conexión: Revisar conexión');
        expect((tarjeta('4').querySelector('[data-conexion]') as HTMLElement).title).toContain('Medido: Los 2 últimos mensajes enviados');
        expect(texto('6', '[data-conexion]')).toBe('Conexión: No se pudo medir');
        expect((tarjeta('6').querySelector('[data-conexion]') as HTMLElement).title).toContain('Según las conversaciones más recientes');
      });

      it('comprobación: apagar la 304 manda UNA petición, a la 6; al volver a medir, la 300 sigue encendida con su agente', async () => {
        await abrir();
        Array.from(tarjeta('6').querySelectorAll('button')).find((b) => b.textContent === 'Apagar')!.click();
        await esperar();
        expect(tarjeta('6').textContent).toContain('Las demás líneas no cambian.');
        expect(botones('4')).withContext('confirmar una no toca los botones de la otra').toEqual(['Apagar']);
        Array.from(tarjeta('6').querySelectorAll('button')).find((b) => b.textContent === 'Sí, apagar')!.click();
        await esperar(150);
        const posts = llamadas.filter((l) => l.metodo !== 'GET');
        expect(posts.map((l) => l.url)).toEqual([API_CRM + '/6']);
        expect(posts[0].cuerpo).toEqual({ encendido: false });
        expect(llamadasA(API_LINEAS, 'GET').length).withContext('tras el cambio se vuelve a medir').toBe(2);
        expect(botones('4')).toEqual(['Apagar']);
        expect(texto('4', '[data-agente]')).toBe('IA: Agente IA CRM Negocio');
        expect(botones('6')).toEqual(['Encender']);
        expect(texto('6', '[data-agente]')).toBe('IA: ninguna, atienden las asesoras');
        expect(moduloGeneral()!.querySelector('[data-estado]')!.getAttribute('data-valor')).toBe('parcial');
        expect(moduloGeneral()!.textContent).toContain('WhatsApp +57 300 111 0002: IA apagada, contesta el equipo.');
      });

      it('la IA solo en la 304: el menú enseña solo la 304, aunque el CRM mande otras bandejas', async () => {
        servidor.lineas = [{ bandeja: '6', nombre: 'WhatsApp +57 300 111 0002', encendido: true }];
        servidor.bandejasIa = ['5', '6'];
        const otra = (bandeja: string, nombre: string) => ({
          bandeja,
          nombre,
          nombreBandeja: nombre,
          numero: null,
          canal: 'API (canal propio, sin Meta)',
          agenteIa: null,
          interruptor: null,
          conexion: { estado: 'sin-actividad', motivo: 'Esta línea no tiene ningún mensaje entrante.', ultimoEntrante: null, ultimoSaliente: null, desde: null, reautorizar: false, exacta: true },
        });
        servidor.sinInterruptor = [otra('4', 'WhatsApp 3001110001'), otra('5', 'WhatsApp CRM'), otra('7', 'WhatsApp QR · Prueba [EJEMPLO]')];
        await abrir();
        expect(Array.from(moduloGeneral()!.querySelectorAll('[data-linea]')).map((x) => x.getAttribute('data-linea'))).toEqual(['6']);
        expect(texto('6', '[data-nombre]')).toBe('WhatsApp +57 300 111 0002');
        expect(botones('6')).toEqual(['Apagar']);
        expect(moduloGeneral()!.querySelector('[data-estado]')!.getAttribute('data-valor')).toBe('encendida');
      });

      it('un CRM sin la ruta /lineas (404): se ven los interruptores de antes y dice que no pudo medir la conexión', async () => {
        servidor.detalle = 'no-existe';
        await abrir();
        expect(moduloGeneral()!.querySelector('[data-conexion]')).toBeNull();
        expect(tarjeta('4').textContent).toContain('WhatsApp +57 300 111 0001: encendida');
        expect(botones('4')).toEqual(['Apagar']);
        expect(moduloGeneral()!.querySelector('[data-sin-detalle]')!.textContent).toContain('No se pudo medir el estado de conexión de las líneas');
      });

      it('lo que viene del CRM se pinta como texto, nunca como HTML', async () => {
        servidor.lineas[0]!.nombre = '<img src=x onerror="window.__xss=1">';
        await abrir();
        expect(tarjeta('4').querySelector('img')).toBeNull();
        expect(texto('4', '[data-nombre]')).toBe('<img src=x onerror="window.__xss=1">');
      });
    });

    it('si el CRM no responde o no hay líneas, no se pone', async () => {
      servidor.falla = true;
      montar(menuDeChatwoot());
      cargarScript();
      await esperar();
      expect(moduloGeneral()).toBeNull();
    });

    it('vuelve a ponerse si Chatwoot redibuja el menú', async () => {
      montar(menuDeChatwoot());
      cargarScript();
      await esperar();
      expect(moduloGeneral()).not.toBeNull();
      montar(menuDeChatwoot());
      await esperar();
      expect(moduloGeneral()).not.toBeNull();
      expect(document.querySelectorAll('#negocio-ia-general').length).toBe(1);
    });
  });

  describe('lista: conversaciones sin respuesta en verde', () => {
    interface Msj {
      id: number;
      message_type: number;
      created_at: number;
      private?: boolean;
    }
    interface Conv {
      id: number;
      messages: Msj[];
      last_non_activity_message: Msj | null;
    }

    const VERDE = 'rgba(117, 167, 240, 0.14)';
    const AZUL = 'rgba(59, 130, 246, 0.16)';
    let convs: Conv[];
    let tarjetasDom: HTMLElement[];

    /** `#app` con el árbol de Vue: ConversationList (`.conversations-list`) → ConversationCard (prop `chat`). */
    function listaDeChatwoot(activa?: number): void {
      const app = document.createElement('div');
      app.id = 'app';
      const lista = document.createElement('div');
      lista.className = 'flex-1 min-h-0 overflow-y-auto conversations-list';
      tarjetasDom = convs.map((c) => {
        const t = document.createElement('div');
        t.className = 'relative flex items-start conversation' + (c.id === activa ? ' active animate-card-select bg-n-background' : '');
        t.innerHTML = `<div class="px-0 py-3"><h4 class="conversation--user">Contacto ${c.id} [EJEMPLO]</h4><p data-vista>último</p></div>`;
        lista.appendChild(t);
        return t;
      });
      app.appendChild(lista);
      contenedor.appendChild(app);
      const tarjetasVue = convs.map((c, i) => ({ type: {}, children: null, component: { props: { chat: c, isActiveChat: c.id === activa }, subTree: { el: tarjetasDom[i], children: [] } } }));
      (app as unknown as { _vnode: unknown })._vnode = {
        type: {},
        children: [{ type: 'div', children: [{ type: {}, component: { isUnmounted: false, props: {}, subTree: { el: lista, children: [{ type: {}, children: tarjetasVue }] } } }] }],
      };
    }

    const marcada = (i: number) => tarjetasDom[i].getAttribute('data-negocio-sin-respuesta') === '1';
    const fondo = (i: number) => getComputedStyle(tarjetasDom[i]).backgroundColor;

    beforeEach(() => {
      const entrante = (id: number, t: number): Msj => ({ id, message_type: 0, created_at: t });
      const saliente = (id: number, t: number): Msj => ({ id, message_type: 1, created_at: t });
      convs = [
        { id: 1, messages: [entrante(11, 100)], last_non_activity_message: entrante(11, 100) },
        { id: 2, messages: [saliente(22, 200)], last_non_activity_message: saliente(22, 200) },
        { id: 3, messages: [entrante(31, 100), { id: 32, message_type: 1, created_at: 150, private: true }], last_non_activity_message: { id: 32, message_type: 1, created_at: 150, private: true } },
        { id: 4, messages: [entrante(41, 100), { id: 42, message_type: 2, created_at: 160 }], last_non_activity_message: entrante(41, 100) },
        { id: 5, messages: [entrante(51, 100)], last_non_activity_message: entrante(51, 100) },
      ];
    });

    it('entrante → verde; respondida → normal; la nota privada y la actividad no cuentan como respuesta', async () => {
      listaDeChatwoot();
      cargarScript();
      await esperar();
      expect([0, 1, 2, 3, 4].map(marcada)).toEqual([true, false, true, true, true]);
      expect(fondo(0)).toBe(VERDE);
      expect(fondo(1)).not.toBe(VERDE);
      expect(fondo(2)).toBe(VERDE);
    });

    it('la abierta (.active) va en azul con borde izquierdo, también sin respuesta; otra sin respuesta, verde', async () => {
      listaDeChatwoot(5);
      cargarScript();
      await esperar();
      expect(marcada(4)).withContext('la abierta tampoco tiene respuesta').toBeTrue();
      expect(fondo(4)).toBe(AZUL);
      expect(getComputedStyle(tarjetasDom[4]).boxShadow).toContain('rgb(59, 130, 246)');
      expect(getComputedStyle(tarjetasDom[4]).boxShadow).toContain('3px 0px 0px');
      expect(fondo(0)).withContext('otra sin respuesta').toBe(VERDE);
      expect(fondo(1)).withContext('otra respondida').not.toBe(AZUL);
    });

    it('la abierta respondida también va en azul', async () => {
      listaDeChatwoot(2);
      cargarScript();
      await esperar();
      expect(marcada(1)).toBeFalse();
      expect(fondo(1)).toBe(AZUL);
    });

    it('la selección múltiple (.selected) no se pinta: ni azul ni verde', async () => {
      listaDeChatwoot();
      cargarScript();
      await esperar();
      tarjetasDom[0].classList.add('selected');
      tarjetasDom[1].classList.add('selected');
      expect(fondo(0)).not.toBe(VERDE);
      expect(fondo(0)).not.toBe(AZUL);
      expect(fondo(1)).not.toBe(AZUL);
    });

    it('cuando alguien responde deja de estar en verde (sin pedir nada al servidor)', async () => {
      history.replaceState(null, '', '/app/accounts/1/dashboard'); // sin conversación abierta: nada que asignar (8)
      listaDeChatwoot();
      cargarScript();
      await esperar();
      expect(marcada(0)).toBeTrue();
      convs[0].messages.push({ id: 12, message_type: 1, created_at: 300 });
      tarjetasDom[0].querySelector('[data-vista]')!.textContent = 'Hola, te ayudo [EJEMPLO]';
      await esperar();
      expect(marcada(0)).toBeFalse();
      expect(fondo(0)).not.toBe(VERDE);
      expect(llamadas.filter((l) => l.url.includes('/conversations'))).toEqual([]);
    });

    it('resuelta, pospuesta o de un contacto bloqueado: nunca en verde, aunque lo último sea del cliente', async () => {
      const c = convs as unknown as Array<Conv & { status?: string; meta?: { sender?: { blocked?: boolean } } }>;
      c[0].status = 'resolved';
      c[2].status = 'snoozed';
      c[3].meta = { sender: { blocked: true } };
      c[4].status = 'open';
      listaDeChatwoot();
      cargarScript();
      await esperar();
      expect([0, 1, 2, 3, 4].map(marcada)).toEqual([false, false, false, false, true]);
      expect(fondo(0)).not.toBe(VERDE);
    });

    it('ámbar: abierta y lo último lo dijo la IA (ninguna asesora ha respondido); nunca a la vez que el verde', async () => {
      type C = Conv & { status?: string; meta?: { sender?: { blocked?: boolean } } };
      type M = Msj & { sender_type?: string; sender?: { type: string } };
      const bot = (id: number, t: number, conSender = false): M =>
        conSender ? { id, message_type: 1, created_at: t, sender: { type: 'agent_bot' } } : { id, message_type: 1, created_at: t, sender_type: 'AgentBot' };
      const asesora = (id: number, t: number): M => ({ id, message_type: 1, created_at: t, sender_type: 'User' });
      const c = [
        { id: 1, status: 'open', messages: [bot(11, 100)], last_non_activity_message: null },
        { id: 2, status: 'pending', messages: [bot(21, 100)], last_non_activity_message: null },
        { id: 3, status: 'open', messages: [bot(31, 100), asesora(32, 200)], last_non_activity_message: null },
        { id: 4, status: 'open', messages: [bot(41, 100), { id: 42, message_type: 0, created_at: 200 }], last_non_activity_message: null },
        { id: 5, status: 'resolved', messages: [bot(51, 100)], last_non_activity_message: null },
        { id: 6, status: 'open', messages: [bot(61, 100, true)], last_non_activity_message: null },
        { id: 7, status: 'open', meta: { sender: { blocked: true } }, messages: [bot(71, 100)], last_non_activity_message: null },
      ] as unknown as C[];
      convs = c;
      listaDeChatwoot();
      cargarScript();
      await esperar();
      const ambar = (i: number) => tarjetasDom[i].getAttribute('data-negocio-espera-persona') === '1';
      expect([0, 1, 2, 3, 4, 5, 6].map(ambar)).toEqual([true, false, false, false, false, true, false]);
      expect(marcada(3)).withContext('el cliente escribió después: verde, no ámbar').toBeTrue();
      expect(fondo(0)).toBe('rgba(245, 158, 11, 0.16)');
      expect(fondo(3)).toBe(VERDE);
    });

    it('morado: la lleva la IA (pending) y ya le respondió; si el cliente escribe después, verde', async () => {
      const bot = (id: number, t: number) => ({ id, message_type: 1, created_at: t, sender_type: 'AgentBot' });
      convs = [
        { id: 1, status: 'pending', messages: [bot(11, 100)], last_non_activity_message: null },
        { id: 2, status: 'pending', messages: [bot(21, 100), { id: 22, message_type: 0, created_at: 200 }], last_non_activity_message: null },
        { id: 3, status: 'open', messages: [bot(31, 100)], last_non_activity_message: null },
        { id: 4, status: 'resolved', messages: [bot(41, 100)], last_non_activity_message: null },
      ] as unknown as Conv[];
      listaDeChatwoot();
      cargarScript();
      await esperar();
      const morado = (i: number) => tarjetasDom[i].getAttribute('data-negocio-lleva-ia') === '1';
      expect([0, 1, 2, 3].map(morado)).toEqual([true, false, false, false]);
      expect(marcada(1)).withContext('el cliente escribió: verde').toBeTrue();
      expect(tarjetasDom[2].getAttribute('data-negocio-espera-persona')).withContext('abierta con la IA al final: ámbar').toBe('1');
      expect(fondo(0)).toBe('rgba(114, 138, 173, 0.12)');
    });

    it('ámbar: cuando la asesora responde, deja de estar en ámbar', async () => {
      convs = [{ id: 1, status: 'open', messages: [{ id: 11, message_type: 1, created_at: 100, sender_type: 'AgentBot' }], last_non_activity_message: null }] as unknown as Conv[];
      listaDeChatwoot();
      cargarScript();
      await esperar();
      expect(tarjetasDom[0].getAttribute('data-negocio-espera-persona')).toBe('1');
      convs[0].messages.push({ id: 12, message_type: 1, created_at: 200, sender_type: 'User' } as Msj);
      tarjetasDom[0].querySelector('[data-vista]')!.textContent = 'Hola, soy la asesora [EJEMPLO]';
      await esperar();
      expect(tarjetasDom[0].getAttribute('data-negocio-espera-persona')).toBeNull();
    });

    it('con la forma real de 4.17.1 (lo último es una nota privada o una actividad): pide los mensajes y pinta ámbar o morado', async () => {
      const nota = (id: number, t: number) => ({ id, message_type: 1, created_at: t, private: true, sender_type: 'AgentBot' });
      const actividad = (id: number, t: number) => ({ id, message_type: 2, created_at: t });
      convs = [
        { id: 77, status: 'open', messages: [actividad(5, 300)], last_non_activity_message: nota(4, 200) },
        { id: 78, status: 'pending', messages: [nota(14, 200)], last_non_activity_message: nota(14, 200) },
        { id: 79, status: 'open', messages: [actividad(25, 300)], last_non_activity_message: nota(24, 200) },
      ] as unknown as Conv[];
      mensajesPorConv = {
        '77': [{ id: 3, message_type: 1, created_at: 200, sender_type: 'AgentBot' }, nota(4, 200), actividad(5, 300)],
        '78': [{ id: 12, message_type: 0, created_at: 100 }, { id: 13, message_type: 1, created_at: 200, sender_type: 'AgentBot' }, nota(14, 200)],
        '79': 'falla',
      };
      listaDeChatwoot();
      cargarScript();
      await esperar();
      await esperar();
      expect(tarjetasDom[0].getAttribute('data-negocio-espera-persona')).withContext('abierta + IA al final: ámbar').toBe('1');
      expect(tarjetasDom[1].getAttribute('data-negocio-lleva-ia')).withContext('pending + IA al final: morado').toBe('1');
      expect(tarjetasDom[2].getAttribute('data-negocio-espera-persona')).withContext('si falla: sin color').toBeNull();
      expect(llamadasA('/conversations/79/messages', 'GET').length).withContext('un fallo no se repite en bucle').toBe(1);
      await esperar();
      expect(llamadasA('/conversations/77/messages', 'GET').length).withContext('una sola petición por estado').toBe(1);
    });

    it('al resolverla deja de estar en verde', async () => {
      listaDeChatwoot();
      cargarScript();
      await esperar();
      expect(marcada(0)).toBeTrue();
      (convs[0] as Conv & { status?: string }).status = 'resolved';
      tarjetasDom[0].querySelector('[data-vista]')!.textContent = 'resuelta [EJEMPLO]';
      await esperar();
      expect(marcada(0)).toBeFalse();
    });

    it('si no encuentra el árbol de Vue no pinta nada y lo dice en console.debug', async () => {
      const depurar = spyOn(console, 'debug');
      contenedor.innerHTML = '<div class="conversations-list"><div class="conversation"></div></div>';
      cargarScript();
      await esperar();
      expect(contenedor.querySelector('[data-negocio-sin-respuesta]')).toBeNull();
      expect(depurar.calls.allArgs().some((a) => String(a[0]).includes('no pinto las conversaciones sin respuesta'))).toBeTrue();
    });

    describe('«✓ Resolver» en cada tarjeta abierta', () => {
      const boton = (i: number) => tarjetasDom[i].querySelector<HTMLButtonElement>('[data-negocio-resolver]');
      const aviso = () => document.getElementById('negocio-aviso-breve');
      const conEstados = () => {
        const c = convs as unknown as Array<Conv & { status?: string }>;
        c[0].status = 'open';
        c[1].status = 'pending';
        c[2].status = 'resolved';
        c[3].status = 'open';
        c[4].status = 'snoozed';
      };

      it('se pinta solo en las abiertas (ni pending ni resolved), con title «Marcar como resuelta»', async () => {
        conEstados();
        listaDeChatwoot();
        cargarScript();
        await esperar();
        expect([0, 1, 2, 3, 4].map((i) => !!boton(i))).toEqual([true, false, false, true, false]);
        expect(boton(0)!.title).toBe('Marcar como resuelta');
        expect(boton(0)!.textContent).toBe('✓');
        // Si la conversación deja de estar abierta, el botón se quita (y los colores siguen como estaban).
        (convs[0] as Conv & { status?: string }).status = 'pending';
        tarjetasDom[0].querySelector('[data-vista]')!.textContent = 'pasó a la IA [EJEMPLO]';
        await esperar();
        expect(boton(0)).toBeNull();
        expect(tarjetasDom[3].getAttribute('data-negocio-sin-respuesta')).toBe('1');
      });

      it('al pulsarlo: toggle_status resolved con la sesión, sin abrir la conversación; «Resuelta · Deshacer» reabre (open)', async () => {
        conEstados();
        listaDeChatwoot();
        cargarScript();
        await esperar();
        const abrir = jasmine.createSpy('abrir la conversación');
        tarjetasDom[3].addEventListener('click', abrir);
        boton(3)!.click();
        await esperar();
        expect(abrir).not.toHaveBeenCalled();
        const p = llamadasA('/conversations/4/toggle_status', 'POST');
        expect(p.length).toBe(1);
        expect(p[0].cuerpo).toEqual({ status: 'resolved' });
        expect(p[0].cabeceras['access-token']).toBe('tok-sesion-ejemplo');
        expect(aviso()!.textContent).toBe('Resuelta · Deshacer');
        expect(aviso()!.textContent).not.toContain('[EJEMPLO]');
        aviso()!.querySelector('button')!.click();
        await esperar();
        const todas = llamadasA('/conversations/4/toggle_status', 'POST');
        expect(todas.length).toBe(2);
        expect(todas[1].cuerpo).toEqual({ status: 'open' });
        expect(aviso()!.textContent).toBe('Abierta otra vez');
      });

      it('resuelve la conversación que la tarjeta tiene AL PULSAR (la lista virtual recicla tarjetas)', async () => {
        conEstados();
        listaDeChatwoot();
        cargarScript();
        await esperar();
        // Virtualizer: la misma tarjeta (mismo elemento) pasa a mostrar otra conversación abierta.
        convs[0] = { id: 77, status: 'open', messages: [], last_non_activity_message: null } as unknown as Conv;
        const vnode = ((document.getElementById('app') as unknown as { _vnode: { children: Array<{ children: Array<{ component: { subTree: { children: Array<{ children: Array<{ component: { props: { chat: unknown } } }> }> } } }> }> } })._vnode);
        vnode.children[0].children[0].component.subTree.children[0].children[0].component.props.chat = convs[0];
        boton(0)!.click();
        await esperar();
        expect(llamadasA('/conversations/77/toggle_status', 'POST').length).toBe(1);
        expect(llamadasA('/conversations/1/toggle_status', 'POST')).toEqual([]);
      });

      it('si falla, lo dice (nunca en silencio) y el botón vuelve a poder pulsarse', async () => {
        fallaResolver = true;
        conEstados();
        listaDeChatwoot();
        cargarScript();
        await esperar();
        boton(0)!.click();
        expect(boton(0)!.disabled).toBeTrue();
        await esperar();
        expect(aviso()!.textContent).toContain('No se pudo marcar como resuelta');
        expect(boton(0)!.disabled).toBeFalse();
      });
    });

    it('un «gracias» suelto (solo cortesía, solo emoji o un sticker) no pone la tarjeta en verde; si dice algo más, sí', async () => {
      const entrante = (id: number, content: string | null, attachments?: unknown[]) => ({ id, message_type: 0, created_at: 100, content, ...(attachments ? { attachments } : {}) });
      const sticker = { file_type: 'image', extension: 'webp', content_type: 'image/webp', data_url: 'https://ejemplo.invalid/s.webp' };
      const foto = { file_type: 'image', extension: 'jpeg', content_type: 'image/jpeg', data_url: 'https://ejemplo.invalid/f.jpeg' };
      const casos: Array<[string, ReturnType<typeof entrante>, boolean]> = [
        ['gracias', entrante(1, 'gracias'), false],
        ['Muchas gracias!!', entrante(2, 'Muchas gracias!!'), false],
        ['ok gracias 🙏', entrante(3, 'ok gracias 🙏'), false],
        ['👍', entrante(4, '👍'), false],
        ['❤️😊', entrante(5, '❤️😊'), false],
        ['sticker', entrante(6, null, [sticker]), false],
        ['Sí, gracias', entrante(7, 'Sí, gracias'), false],
        ['graciaaas a ti', entrante(8, 'graciaaas a ti'), false],
        ['Listo, perfecto. Igualmente', entrante(9, 'Listo, perfecto. Igualmente'), false],
        ['gracias, ¿y el precio?', entrante(10, 'gracias, ¿y el precio?'), true],
        ['Sí', entrante(11, 'Sí'), true],
        ['foto', entrante(12, null, [foto]), true],
        ['gracias + foto', entrante(13, 'gracias', [foto]), true],
        ['?', entrante(14, '?'), true],
      ];
      convs = casos.map(([, m], i) => ({ id: 500 + i, messages: [m], last_non_activity_message: m })) as unknown as Conv[];
      listaDeChatwoot();
      cargarScript();
      await esperar();
      const verdes = casos.map((_, i) => tarjetasDom[i].getAttribute('data-negocio-sin-respuesta') === '1');
      expect(verdes).withContext(casos.map((c) => c[0]).join(' | ')).toEqual(casos.map((c) => c[2]));
      const sinColor = tarjetasDom[0];
      expect(sinColor.hasAttribute('data-negocio-espera-persona') || sinColor.hasAttribute('data-negocio-lleva-ia')).withContext('sin color').toBeFalse();
    });
  });
  describe('asignar a quien abre', () => {
    const asignaciones = () => llamadasA('/conversations/42/assignments', 'POST');

    it('una asesora (agent) que abre una conversación abierta sin asesora se la queda: assignments con su id de /api/v1/profile', async () => {
      estadoConv = 'open';
      asignadaConv = null;
      cargarScript();
      await esperar();
      expect(asignaciones().length).toBe(1);
      expect(asignaciones()[0].cuerpo).toEqual({ assignee_id: 7 });
      expect(asignaciones()[0].cabeceras['access-token']).toBe('tok-sesion-ejemplo');
      // Una sola vez por conversación y por carga de la página.
      contenedor.appendChild(document.createElement('i'));
      await esperar();
      expect(asignaciones().length).toBe(1);
      expect(llamadasA('/api/v1/profile', 'GET').length).withContext('una lectura del perfil compartida con el rol').toBe(1);
    });

    for (const [caso, preparar] of [
      ['pending (la lleva la IA)', () => { estadoConv = 'pending'; asignadaConv = null; }],
      ['ya tiene otra asesora', () => { estadoConv = 'open'; }],
      ['quien abre es administrador', () => { estadoConv = 'open'; asignadaConv = null; rolPerfil = 'administrator'; }],
    ] as const) {
      it(`nunca si ${caso}`, async () => {
        preparar();
        cargarScript();
        await esperar();
        expect(asignaciones()).toEqual([]);
      });
    }

    it('si falla, un aviso discreto', async () => {
      estadoConv = 'open';
      asignadaConv = null;
      fallaAsignar = true;
      cargarScript();
      await esperar();
      expect(asignaciones().length).toBe(1);
      expect(document.getElementById('negocio-aviso-breve')!.textContent).toContain('No se pudo asignarte esta conversación');
    });

    it('con el CRM, la asigna el CRM (en fila, sin quitársela a nadie); el navegador no asigna nada', async () => {
      estadoConv = 'open';
      asignadaConv = null;
      tomarCrm = { estado: 'tomada' };
      cargarScript();
      await hastaQue(() => llamadasA(API_TOMAR, 'POST').length > 0);
      await esperar();
      expect(llamadasA(API_TOMAR, 'POST').map((l) => l.cuerpo)).toEqual([{ conversacion: 42, modo: 'abrir' }]);
      expect(llamadasA(API_TOMAR, 'POST')[0].cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
      expect(asignaciones()).toEqual([]);
    });

    it('un administrador que solo abre no le pregunta nada al CRM', async () => {
      estadoConv = 'open';
      asignadaConv = null;
      rolPerfil = 'administrator';
      tomarCrm = { estado: 'tomada' };
      cargarScript();
      await esperar(120);
      expect(llamadasA(API_TOMAR, 'POST')).toEqual([]);
    });
  });

  describe('«Tomar el control»: gana la primera; la segunda ve quién la tiene', () => {
    function banner(texto = 'Tomar el control'): HTMLButtonElement {
      contenedor.insertAdjacentHTML(
        'beforeend',
        '<div class="banner woot-banner"><span class="banner-message">Esta conversación está siendo gestionada por Agente IA.</span>' +
          '<div class="actions"><button type="button"><span>' + texto + '</span></button></div></div>',
      );
      const b = contenedor.querySelector('.woot-banner button') as HTMLButtonElement;
      return b;
    }

    it('el clic no llega a Chatwoot: lo hace el CRM y, si ya la tiene otra, lo dice con su nombre', async () => {
      asignadaConv = null;
      const b = banner();
      let nativo = 0;
      b.addEventListener('click', () => { nativo += 1; });
      cargarScript();
      await esperar();
      tomarCrm = { estado: 'ocupada', quien: 'Otra asesora [EJEMPLO]' };
      b.querySelector('span')!.click();
      await hastaQue(() => !!document.getElementById('negocio-aviso-breve'));
      expect(nativo).withContext('Chatwoot no recibe el clic').toBe(0);
      expect(llamadasA(API_TOMAR, 'POST').map((l) => l.cuerpo)).toContain({ conversacion: 42, modo: 'tomar' });
      expect(document.getElementById('negocio-aviso-breve')!.textContent).toContain('Este chat ya lo tiene Otra asesora [EJEMPLO].');
      expect(llamadasA('/conversations/42/assignments', 'POST')).toEqual([]);
    });

    it('sin CRM: si ya tiene asesora no se toca; si no, se abre y se asigna a quien pulsa', async () => {
      const b = banner('Take over');
      cargarScript();
      await esperar();
      b.click();
      await hastaQue(() => !!document.getElementById('negocio-aviso-breve'));
      expect(document.getElementById('negocio-aviso-breve')!.textContent).toContain('Este chat ya lo tiene Otra asesora [EJEMPLO].');
      expect(llamadasA('/conversations/42/assignments', 'POST')).toEqual([]);

      document.getElementById('negocio-aviso-breve')!.remove();
      asignadaConv = null;
      estadoConv = 'pending';
      b.click();
      await hastaQue(() => !!document.getElementById('negocio-aviso-breve'));
      expect(llamadasA('/conversations/42/toggle_status', 'POST').map((l) => l.cuerpo)).toEqual([{ status: 'open' }]);
      expect(llamadasA('/conversations/42/assignments', 'POST').map((l) => l.cuerpo)).toEqual([{ assignee_id: 7 }]);
      expect(document.getElementById('negocio-aviso-breve')!.textContent).toContain('Listo: este chat es tuyo.');
    });

    it('otros botones de avisos de Chatwoot no se tocan', async () => {
      const b = banner('Asignar a mi');
      let nativo = 0;
      b.addEventListener('click', () => { nativo += 1; });
      cargarScript();
      await esperar();
      b.click();
      await esperar();
      expect(nativo).toBe(1);
      expect(llamadasA(API_TOMAR, 'POST').filter((l) => (l.cuerpo as { modo: string }).modo === 'tomar')).toEqual([]);
    });
  });

  describe('leyenda de los colores: quitada ', () => {
    function listaConPestanas(conPestanas = true): HTMLElement {
      const envoltura = document.createElement('div');
      envoltura.className = 'flex flex-col conversations-list-wrap';
      envoltura.innerHTML =
        '<div data-cabecera>Conversaciones</div>' +
        (conPestanas ? '<div class="w-full px-3 -mt-1 py-0 h-10" data-pestanas><ul><li>Mías</li><li>Sin asignar</li><li>Todos</li></ul></div>' : '') +
        '<div class="conversations-list"></div>';
      contenedor.appendChild(envoltura);
      return envoltura;
    }

    it('ya no se pinta («quita esta convención»; la sustituyen las pestañas de colores) y se quita la que hubiera', async () => {
      const envoltura = listaConPestanas();
      const vieja = document.createElement('div');
      vieja.id = 'negocio-leyenda-colores';
      envoltura.insertBefore(vieja, envoltura.querySelector('[data-pestanas]'));
      cargarScript();
      await esperar();
      expect(document.getElementById('negocio-leyenda-colores')).toBeNull();
    });

    it('sin pestañas (filtro o carpeta activa) no se pinta', async () => {
      listaConPestanas(false);
      cargarScript();
      await esperar();
      expect(document.getElementById('negocio-leyenda-colores')).toBeNull();
    });
  });

  describe('pestañas «Pendiente asignación inicial», «La lleva la IA» y «Todos»: la lista nativa con su filtro', () => {
    /** TabsItem.vue de v4.17.1: el <li> (con las clases que le pasa ChatTypeTabs.vue), el <a> y la chapa del número. */
    const CLASE_LI = 'flex-shrink-0 my-0 mx-2 ltr:first:ml-0 rtl:first:mr-0 ltr:last:mr-0 rtl:last:ml-0 hover:text-n-slate-12 text-sm [&_a]:font-medium';
    const CLASE_A =
      'flex items-center flex-row select-none cursor-pointer relative after:absolute after:bottom-px after:left-0 after:right-0 after:h-[2px] after:rounded-full after:transition-all after:duration-200 text-button';
    const CLASE_CHAPA = 'rounded-full h-5 flex items-center justify-center text-xs font-medium my-0 ltr:ml-1 rtl:mr-1 px-1.5 py-0 min-w-[20px]';
    const ESPERA = 'negocio-pestana-espera';
    const IA = 'negocio-pestana-ia';
    const TODOS = 'negocio-pestana-todos';

    const A_ACTIVA = 'text-n-blue-11 after:bg-n-brand after:opacity-100';
    const A_INACTIVA = 'text-n-slate-11 after:bg-transparent after:opacity-0';

    function nativa(nombre: string, n: number, activa: boolean): string {
      const chapa = activa ? 'bg-n-blue-3 text-n-blue-11' : 'bg-n-alpha-1 text-n-slate-10';
      return `<li class="${CLASE_LI}"><a class="${CLASE_A} ${activa ? A_ACTIVA : A_INACTIVA} py-2.5">${nombre}<div class="${CLASE_CHAPA} ${chapa}"><span>${n}</span></div></a></li>`;
    }

    /**
     * Lo que hace Chatwoot por debajo, simulado: la pestaña nativa activa (TabsItem → updateAssigneeTab), el
     * `activeStatus` de ChatList.vue (lo cambia `basicFilterChange` de ChatListHeader.vue), el $router y el $store.
     * Y lo que hace la persona: `elegir` un estado en el desplegable, `alt` (Alt+N: cambia la pestaña nativa sin clic) y
     * `cabecera` (desmontar ChatListHeader con null, p. ej. en Informes, o montarlo con el estado de sus uiSettings).
     */
    let vue: {
      asignada: string;
      estado: string;
      estados: string[];
      push: jasmine.Spy;
      dispatch: jasmine.Spy;
      elegir: (estado: string) => void;
      /** los órdenes que llegaron a ChatList (basicFilterChange con tipo `sort`). */
      ordenes: string[];
      alt: (clave: 'me' | 'unassigned' | 'all') => void;
      cabecera: (estado: string | null) => void;
    };

    /** ChatList.vue (`.conversations-list-wrap`) con ChatTypeTabs (Tabs.vue: div.h-10.px-3 > ul) y ConversationList. */
    function chatList(activa: 'me' | 'unassigned' | 'all' = 'me', ancho = 340, forma = true): HTMLElement {
      const app = document.createElement('div') as HTMLElement & { _vnode?: unknown; __vue_app__?: unknown };
      app.id = 'app';
      const items = forma
        ? nativa('Mías', 3, activa === 'me') + nativa('Sin asignar', 1, activa === 'unassigned') + nativa('Todos', 12, activa === 'all')
        : '<li>Mías</li><li>Sin asignar</li><li>Todos</li>';
      app.innerHTML =
        `<div class="flex flex-col flex-shrink-0 conversations-list-wrap bg-n-surface-1 relative" style="display:flex;flex-direction:column;width:${ancho}px;height:640px">` +
        '<div data-titulo>Conversaciones</div>' +
        '<div class="flex border-b border-b-n-weak w-full px-3 -mt-1 py-0 [&_ul]:p-0 h-10" data-pestanas>' +
        `<ul class="border-r-0 border-l-0 border-t-0 flex min-w-[6.25rem] py-0 px-4 list-none mb-0" style="display:flex;margin:0;padding:0"><!--[-->${items}<!--]--></ul></div>` +
        '<div class="flex-1 min-h-0 overflow-y-auto conversations-list" data-lista-nativa><div>tarjeta nativa [EJEMPLO]</div></div>' +
        '</div>';
      contenedor.appendChild(app);
      const claves = ['me', 'unassigned', 'all'];
      const as = forma ? Array.from(app.querySelectorAll<HTMLAnchorElement>('[data-pestanas] li > a')) : [];
      const activar = (i: number) => {
        vue.asignada = claves[i];
        as.forEach((x, k) => (x.className = `${CLASE_A} ${k === i ? A_ACTIVA : A_INACTIVA} py-2.5`));
      };
      as.forEach((a, i) => a.addEventListener('click', () => activar(i)));
      type Cabecera = { isUnmounted: boolean; props: { activeStatus: string }; vnode: { props: Record<string, (v: string, t: string) => void> }; subTree: unknown; emit: (e: string, v: string, t: string) => void };
      let cabecera: Cabecera | null = null;
      const montar = (estado: string | null) => {
        if (cabecera) cabecera.isUnmounted = true;
        cabecera = null;
        if (estado === null) {
          app._vnode = { type: {}, children: [] };
          return;
        }
        const c: Cabecera = {
          isUnmounted: false,
          props: { activeStatus: estado },
          vnode: { props: {} },
          subTree: { children: [] },
          emit: (evento, valor, tipo) => {
            if (evento === 'basicFilterChange') c.vnode.props['onBasicFilterChange'](valor, tipo);
          },
        };
        c.vnode.props['onBasicFilterChange'] = (valor, tipo) => {
          if (tipo === 'sort') vue.ordenes.push(valor);
          if (tipo !== 'status') return;
          vue.estado = valor;
          vue.estados.push(valor);
          c.props.activeStatus = valor;
        };
        vue.estado = estado;
        cabecera = c;
        app._vnode = { type: {}, children: [{ type: {}, component: c }] };
      };
      vue = {
        asignada: activa,
        estado: 'open',
        estados: [],
        ordenes: [],
        push: jasmine.createSpy('$router.push').and.callFake((ruta: string) => {
          history.pushState(null, '', ruta);
          despertar();
          return Promise.resolve();
        }),
        dispatch: jasmine.createSpy('$store.dispatch'),
        elegir: (estado) => {
          cabecera!.vnode.props['onBasicFilterChange'](estado, 'status');
          despertar();
        },
        alt: (clave) => {
          activar(claves.indexOf(clave));
          despertar();
        },
        cabecera: montar,
      };
      montar('open');
      app.__vue_app__ = { config: { globalProperties: { $router: { push: vue.push }, $store: { dispatch: vue.dispatch, getters: { getChatSortFilter: 'last_activity_at_desc' } } } } };
      return app;
    }

    const ahora = () => Math.floor(Date.now() / 1000);
    /** Una conversación del listado de Chatwoot (`_conversation.json.jbuilder`): `id` es el display_id. */
    function conv(id: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
      const m = { id: id * 10, message_type: 0, created_at: ahora() - 300, private: false, content: `Hola, soy ${id} [EJEMPLO]` };
      return { id, inbox_id: 4, status: 'open', last_activity_at: ahora() - 300, meta: { sender: { name: `Cliente ${id} [EJEMPLO]` } }, messages: [m], last_non_activity_message: m, ...extra };
    }

    const pestana = (id: string) => document.getElementById(id) as HTMLElement;
    const chapa = (id: string) => pestana(id).querySelector('[data-chapa]')!.textContent;
    const listaPropia = () => document.getElementById('negocio-lista-propia');
    const listaNativa = () => contenedor.querySelector('[data-lista-nativa]') as HTMLElement;
    const envoltura = () => contenedor.querySelector('.conversations-list-wrap') as HTMLElement;
    const nativaA = (nombre: string) => Array.from(contenedor.querySelectorAll<HTMLAnchorElement>('[data-pestanas] li:not([data-negocio-propia]) > a')).find((a) => a.firstChild!.textContent === nombre)!;
    const nombreDe = (li: Element) => (li.querySelector('[data-nombre]') ?? li.querySelector('a')!.firstChild)!.textContent!.trim();
    const despertar = () => contenedor.appendChild(document.createElement('i'));

    it('orden visual: Mías · Pendiente asignación inicial · La lleva la IA · Todos (propia); «Sin asignar» y la «Todos» nativa ocultas (siguen en el DOM); con la forma de la nativa', async () => {
      chatList('me', 340);
      cargarScript();
      await esperar();
      const ul = contenedor.querySelector('[data-pestanas] ul')!;
      const vistas = Array.from(ul.children).filter((li) => visible(li));
      const lugar = (li: Element) => li.getBoundingClientRect();
      vistas.sort((x, y) => Math.round(lugar(x).top - lugar(y).top) || lugar(x).left - lugar(y).left);
      expect(vistas.map(nombreDe)).toEqual(['Mías', 'Pendiente asignación inicial', 'La lleva la IA', 'Todos']);
      expect(pestana(ESPERA).querySelector('a')!.title).withContext('req. 14: la definición en el title').toContain('sin primera respuesta del equipo');
      expect(pestana(ESPERA).querySelector('a')!.title).withContext('F5: sin nombres internos de Chatwoot').not.toContain('conversation_type');
      const sin = Array.from(ul.children).find((li) => li.textContent!.includes('Sin asignar'))!;
      expect(sin.isConnected).toBeTrue();
      expect(visible(sin)).toBeFalse();
      const todosNativa = nativaA('Todos').parentElement!;
      expect(todosNativa.isConnected).toBeTrue();
      expect(visible(todosNativa)).withContext('la «Todos» nativa').toBeFalse();
      expect(vistas[3].id).withContext('la «Todos» que se ve es la propia').toBe(TODOS);
      expect(pestana(TODOS).querySelector('[data-punto]')).withContext('«Todos» sin color propio').toBeNull();
      // Las cuatro caben en 340 px: la fila envuelve, no se sale.
      const caja = contenedor.querySelector<HTMLElement>('[data-pestanas]')!;
      expect(ul.scrollWidth).toBeLessThanOrEqual(caja.clientWidth + 1);
      // La forma de la nativa (sus clases sin las de estado) y su color.
      const espera = pestana(ESPERA);
      expect(espera.className).toBe(CLASE_LI);
      const clasesA = espera.querySelector('a')!.className.split(' ');
      expect(clasesA).toContain('after:absolute');
      expect(clasesA).toContain('text-n-slate-11');
      expect(clasesA).not.toContain('text-n-blue-11');
      expect((espera.querySelector('[data-punto]') as HTMLElement).style.backgroundColor).toBe('rgb(245, 158, 11)');
      expect((pestana(IA).querySelector('[data-punto]') as HTMLElement).style.backgroundColor).toBe('rgb(114, 138, 173)');
      despertar();
      await esperar();
      expect(document.querySelectorAll(`#${ESPERA}, #${IA}, #${TODOS}`).length).withContext('no se duplican').toBe(3);
    });

    it('números de la API de Chatwoot (…/conversations/meta, con la sesión): 8 y 98; se refrescan cada 30 s y al cambiar de ruta', async () => {
      listas.espera = Array.from({ length: 8 }, (_, i) => conv(100 + i));
      listas.ia = Array.from({ length: 98 }, (_, i) => conv(200 + i, { status: 'pending' }));
      const intervalo = spyOn(window, 'setInterval').and.callThrough();
      chatList();
      cargarScript();
      await esperar();
      const metas = llamadasA('/conversations/meta', 'GET');
      expect(metas.length).withContext('una lectura por pestaña').toBe(3);
      const consultas = metas.map((l) => Object.fromEntries(new URLSearchParams(l.url.split('?')[1])));
      expect(consultas).toContain({ status: 'open', conversation_type: 'unattended', assignee_type: 'all' });
      expect(consultas).toContain({ status: 'pending', assignee_type: 'all' });
      expect(metas[0].url.startsWith('/api/v1/accounts/1/conversations/meta?')).toBeTrue();
      expect(metas[0].cabeceras['access-token']).toBe('tok-sesion-ejemplo');
      expect(chapa(ESPERA)).toBe('8');
      expect(chapa(IA)).toBe('98');
      expect(pestana(ESPERA).querySelector('[data-chapa]')!.getAttribute('data-hay')).toBe('1');
      expect(getComputedStyle(pestana(ESPERA).querySelector('[data-chapa]')!).backgroundColor).toBe('rgb(245, 158, 11)');
      // el reloj de 30 s no vuelve a pedir lo que sigue fresco (60 s)…
      listas.espera.push(conv(108));
      const cada30 = intervalo.calls.allArgs().find((a) => a[1] === 30000);
      expect(cada30).withContext('un reloj de 30 s').toBeDefined();
      (cada30![0] as () => void)();
      await esperar();
      expect(llamadasA('/conversations/meta', 'GET').length).withContext('fresco: no se pide otra vez').toBe(3);
      expect(chapa(ESPERA)).toBe('8');
      // …y pasado el minuto, sí (una vez).
      const despues = Date.now() + 61_000;
      spyOn(Date, 'now').and.returnValue(despues);
      (cada30![0] as () => void)();
      await hastaQue(() => chapa(ESPERA) === '9');
      expect(chapa(ESPERA)).toBe('9');
      expect(llamadasA('/conversations/meta', 'GET').length).toBe(6);
      // abrir otra conversación de la MISMA lista no pide nada (antes, 17 peticiones cada vez).
      listas.ia.pop();
      history.pushState(null, '', '/app/accounts/1/conversations/77');
      despertar();
      await esperar();
      expect(llamadasA('/conversations/meta', 'GET').length).withContext('misma lista, nada nuevo').toBe(6);
      // Otra lista (una línea): sus números.
      history.pushState(null, '', '/app/accounts/1/inbox/4');
      despertar();
      await hastaQue(() => llamadasA('/conversations/meta', 'GET').length === 9);
      expect(llamadasA('inbox_id=4', 'GET').length).toBe(3);
      await hastaQue(() => chapa(IA) === '97');
      expect(chapa(IA)).toBe('97');
    });

    it('si la API falla, el número dice «?» y no se reintenta en bucle', async () => {
      listas.falla = true;
      chatList();
      cargarScript();
      await esperar();
      despertar();
      await esperar();
      expect(chapa(ESPERA)).toBe('?');
      expect(llamadasA('/conversations/meta', 'GET').length).toBe(3);
    });

    describe('la bandeja de las asesoras (reuniones del 18 y)', () => {
      const ATAJOS = [
        { etiqueta: 'agendar-asesoria', nombre: 'Agendó con la IA', titulo: 'La IA confirmó la asesoría y tiene los datos.' },
        { etiqueta: 'caliente', nombre: 'Calientes', titulo: 'Las más cerca de agendar.' },
        { etiqueta: 'pide-humano', nombre: 'Pide una persona', titulo: 'El cliente pidió hablar con una persona.' },
      ];
      const fila = () => document.getElementById('negocio-atajos');
      const atajo = (e: string) => fila()!.querySelector<HTMLButtonElement>(`[data-atajo="${e}"]`);
      const numero = (e: string) => atajo(e)!.querySelector('[data-n]')!.textContent;

      it('fila 24: «La lleva la IA» y «Todos» ya no enseñan su total (sigue en el title); «Pendiente asignación inicial», sí', async () => {
        listas.espera = Array.from({ length: 8 }, (_, i) => conv(100 + i));
        listas.ia = Array.from({ length: 284 }, (_, i) => conv(200 + i, { status: 'pending' }));
        chatList();
        cargarScript();
        await esperarHasta(() => chapa(IA) === '284');
        expect(visible(pestana(IA).querySelector('[data-chapa]'))).withContext('sin cifra a la vista').toBeFalse();
        expect(visible(pestana(TODOS).querySelector('[data-chapa]'))).toBeFalse();
        expect(pestana(IA).querySelector('a')!.title).toContain('En total: 284.');
        expect(visible(pestana(ESPERA).querySelector('[data-chapa]'))).toBeTrue();
        expect(chapa(ESPERA)).toBe('8');
      });

      it('atajos: solo los que existen en la cuenta, con cuántas lleva la vista activa (Mías: mine_count; «La lleva la IA»: pending)', async () => {
        servidor.atajos = ATAJOS;
        etiquetasCuenta = ['agendar-asesoria', 'caliente', 'datos-minimos']; // sin pide-humano: no se enseña
        listas.mias = [conv(1, { labels: ['caliente'] }), conv(2, { labels: ['caliente', 'agendar-asesoria'] }), conv(3)];
        listas.ia = [conv(4, { status: 'pending', labels: ['agendar-asesoria'] }), conv(5, { status: 'pending', labels: ['agendar-asesoria'] }), conv(6, { status: 'pending' })];
        chatList();
        cargarScript();
        await esperarHasta(() => !!fila() && numero('caliente') === '2');
        const filtros = document.getElementById('negocio-filtros')!;
        expect(filtros.nextElementSibling).withContext('debajo de la fila de filtros').toBe(fila());
        expect(Array.from(fila()!.querySelectorAll('[data-atajo]')).map((b) => b.textContent)).toEqual(['Agendó con la IA1', 'Calientes2']);
        expect(atajo('pide-humano')).toBeNull();
        const consultas = llamadasA('/conversations/meta?', 'GET')
          .map((l) => Object.fromEntries(new URLSearchParams(l.url.split('?')[1])))
          .filter((q) => q['labels[]']);
        expect(consultas).toContain({ status: 'open', assignee_type: 'me', 'labels[]': 'caliente' });
        expect(atajo('caliente')!.hasAttribute('title')).withContext('la explicación va en el «?»').toBeFalse();
        expect(atajo('caliente')!.getAttribute('data-hay')).toBe('1');
        // En «La lleva la IA»: los de la IA, aunque sigan con ella.
        pestana(IA).querySelector('a')!.click();
        await esperarHasta(() => numero('agendar-asesoria') === '2');
        expect(numero('caliente')).toBe('0');
        expect(atajo('caliente')!.getAttribute('data-hay')).toBeNull();
      });

      it('tocar un atajo lo marca (sin cambiar de ruta ni soltar la pestaña) y se pueden marcar varios: «cualquiera de las marcadas», con «Quitar filtros»', async () => {
        servidor.atajos = ATAJOS;
        etiquetasCuenta = ['agendar-asesoria', 'caliente', 'pide-humano'];
        history.replaceState(null, '', '/app/accounts/1/dashboard');
        // La lista nativa pide por XMLHttpRequest: se graba lo que sale (después de los filtros del script).
        const registro: string[] = [];
        const original = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
          registro.push(String(args[1]));
          return (original as (...a: unknown[]) => void).apply(this, args);
        } as typeof original;
        try {
          chatList();
          cargarScript();
          await esperarHasta(() => !!fila() && !!atajo('agendar-asesoria'));
          pestana(IA).querySelector('a')!.click();
          await esperar();
          const pedidasAntes = vue.estados.length;
          atajo('agendar-asesoria')!.click();
          await esperar();
          expect(vue.push).not.toHaveBeenCalled();
          expect(window.location.pathname).withContext('la ruta no cambia').toBe('/app/accounts/1/dashboard');
          expect(atajo('agendar-asesoria')!.getAttribute('aria-pressed')).toBe('true');
          expect(vue.estados.length).withContext('Chatwoot vuelve a pedir su lista').toBeGreaterThan(pedidasAntes);
          atajo('caliente')!.click();
          await esperar();
          expect(atajo('agendar-asesoria')!.getAttribute('data-activo')).toBe('1');
          expect(atajo('caliente')!.getAttribute('data-activo')).withContext('dos a la vez').toBe('1');
          expect(pestana(IA).getAttribute('data-activa')).withContext('la pestaña sigue').toBe('1');
          const resumen = () => document.getElementById('negocio-resumen-filtros')!;
          expect(visible(resumen())).toBeTrue();
          expect(resumen().textContent).toContain('cualquiera de: Agendó con la IA, Calientes');
          // La lista nativa: las dos etiquetas en labels[] (Chatwoot las junta con «cualquiera»).
          new XMLHttpRequest().open('GET', '/api/v1/accounts/1/conversations?status=pending&assignee_type=all&page=1');
          const u = new URL(registro.pop()!, window.location.origin);
          expect(u.searchParams.getAll('labels[]')).toEqual(['agendar-asesoria', 'caliente']);
          expect(u.searchParams.get('status')).toBe('pending');
          // Al recargar, lo marcado se recuerda (este navegador) y la lista se vuelve a pedir con ello.
          g.__negocioBotonesIa!.detener();
          delete g.__negocioBotonesIa;
          const pedidasAlRecargar = vue.estados.length;
          cargarScript();
          await esperarHasta(() => atajo('caliente')?.getAttribute('data-activo') === '1');
          expect(atajo('agendar-asesoria')!.getAttribute('data-activo')).withContext('se recuerda al recargar').toBe('1');
          expect(vue.estados.length).withContext('la lista se pide otra vez con los filtros').toBeGreaterThan(pedidasAlRecargar);
          // «Quitar filtros»: todo fuera y la lista tal cual.
          document.querySelector<HTMLButtonElement>('#negocio-resumen-filtros [data-quitar-filtros]')!.click();
          await esperar();
          expect(atajo('caliente')!.getAttribute('aria-pressed')).toBe('false');
          expect(atajo('agendar-asesoria')!.getAttribute('aria-pressed')).toBe('false');
          expect(visible(resumen())).toBeFalse();
          new XMLHttpRequest().open('GET', '/api/v1/accounts/1/conversations?status=pending&assignee_type=all&page=1');
          expect(registro.pop()).toBe('/api/v1/accounts/1/conversations?status=pending&assignee_type=all&page=1');
        } finally {
          g.__negocioBotonesIa?.detener();
          delete g.__negocioBotonesIa;
          XMLHttpRequest.prototype.open = original;
        }
      });

      it('todos se pueden tocar: sin cursor de ayuda, sin desactivados y sin title; la ayuda, en un «?» aparte', async () => {
        servidor.atajos = ATAJOS;
        etiquetasCuenta = ['agendar-asesoria', 'caliente', 'pide-humano'];
        chatList();
        cargarScript();
        await esperarHasta(() => !!fila() && !!atajo('pide-humano'));
        const botones = Array.from(fila()!.querySelectorAll<HTMLButtonElement>('[data-atajo]'));
        expect(botones.length).toBe(3);
        for (const b of botones) {
          expect(b.disabled).withContext(b.textContent!).toBeFalse();
          expect(getComputedStyle(b).cursor).withContext(b.textContent!).toBe('pointer');
          expect(b.hasAttribute('title')).withContext(b.textContent!).toBeFalse();
        }
        const ayuda = fila()!.querySelector<HTMLButtonElement>('[data-ayuda-atajos]')!;
        expect(ayuda.textContent).toBe('?');
        expect(visible(document.getElementById('negocio-atajos-ayuda')!)).toBeFalse();
        ayuda.click();
        await esperar();
        const caja = document.getElementById('negocio-atajos-ayuda')!;
        expect(visible(caja)).toBeTrue();
        expect(caja.textContent).toContain('cualquiera de ellos');
        expect(caja.textContent).toContain('Las más cerca de agendar.');
      });

      it('en «Pendiente asignación inicial» los atajos también cuentan y filtran (la petición admite labels[] con unattended)', async () => {
        servidor.atajos = ATAJOS;
        etiquetasCuenta = ['agendar-asesoria', 'caliente'];
        listas.espera = [conv(1, { labels: ['caliente'] }), conv(2), conv(3, { labels: ['caliente'] })];
        history.replaceState(null, '', '/app/accounts/1/unattended/conversations');
        chatList();
        cargarScript();
        await esperarHasta(() => !!fila() && !!atajo('caliente') && numero('caliente') === '2');
        expect(atajo('caliente')!.disabled).toBeFalse();
        expect(numero('caliente')).toBe('2');
        const q = new URLSearchParams(llamadasA('labels[]=caliente', 'GET')[0].url.split('?')[1]);
        expect(q.get('conversation_type')).toBe('unattended');
        atajo('caliente')!.click();
        await esperar();
        expect(atajo('caliente')!.getAttribute('aria-pressed')).toBe('true');
        expect(window.location.pathname).toBe('/app/accounts/1/unattended/conversations');
      });

      it('un CRM sin atajos (anterior a): no hay fila', async () => {
        chatList();
        cargarScript();
        await esperar();
        await esperar();
        expect(fila()).toBeNull();
      });

      it('orden a la vista: llegada y sin respuesta, como «Ordenar por» nativo (ChatList y el store), sin guardar nada', async () => {
        chatList();
        cargarScript();
        await esperarHasta(() => !!document.querySelector('#negocio-filtros [data-filtro="orden"]'));
        const sel = document.querySelector<HTMLSelectElement>('#negocio-filtros [data-filtro="orden"]')!;
        expect(Array.from(sel.options).map((o) => o.value)).toEqual(['last_activity_at_desc', 'created_at_asc', 'created_at_desc', 'waiting_since_asc']);
        expect(sel.value).toBe('last_activity_at_desc');
        sel.value = 'waiting_since_asc';
        sel.dispatchEvent(new Event('change'));
        await esperar();
        expect(vue.ordenes).toEqual(['waiting_since_asc']);
        expect(vue.dispatch).toHaveBeenCalledWith('setChatSortFilter', 'waiting_since_asc');
        expect(llamadas.filter((l) => l.metodo !== 'GET')).withContext('nada se escribe (tampoco uiSettings)').toEqual([]);
      });
    });

    describe('la bandeja que elige el negocio en el CRM (filas 23, 24, 25 y 27)', () => {
      const fila = () => document.getElementById('negocio-atajos');
      const atajo = (e: string) => fila()?.querySelector<HTMLButtonElement>(`[data-atajo="${e}"]`) ?? null;
      const numero = (e: string) => atajo(e)!.querySelector('[data-n]')!.textContent;
      const PENDIENTES = {
        clave: 'pendientes-gestion',
        tipo: 'carpeta',
        nombre: 'Pendientes de gestión',
        titulo: 'Abiertas que ninguna asesora ha tomado todavía.',
        requiere: [],
        consulta: { payload: [{ attribute_key: 'status', filter_operator: 'equal_to', values: ['open'], query_operator: 'and' }, { attribute_key: 'assignee_id', filter_operator: 'is_not_present', values: [] }] },
      };
      const AGENDO = {
        clave: 'agendo-ia',
        tipo: 'etiqueta',
        etiqueta: 'agendar-asesoria',
        nombre: 'Agendó con la IA',
        titulo: 'La IA confirmó la asesoría.',
        requiere: ['agendar-asesoria'],
        consulta: { payload: [{ attribute_key: 'labels', filter_operator: 'equal_to', values: ['agendar-asesoria'], query_operator: 'and' }, { attribute_key: 'status', filter_operator: 'equal_to', values: ['open', 'pending'] }] },
      };
      const ESPERA_10 = { clave: 'sin-responder', tipo: 'espera', nombre: 'Sin responder', titulo: 'El cliente escribió y nadie contestó. (Más de 10 min.)', requiere: [], minutos: 10 };
      const CALIENTES_SIN_AGENDAR = {
        clave: 'calientes-sin-agendar',
        tipo: 'carpeta',
        nombre: 'Calientes sin agendar',
        titulo: 'Las más cerca de agendar que todavía no tienen cita.',
        requiere: ['caliente'],
        consulta: {
          payload: [
            { attribute_key: 'labels', filter_operator: 'equal_to', values: ['caliente'], query_operator: 'and' },
            { attribute_key: 'labels', filter_operator: 'not_equal_to', values: ['agendar-asesoria', 'cita-agendada'], query_operator: 'and' },
            { attribute_key: 'status', filter_operator: 'equal_to', values: ['open', 'pending'] },
          ],
        },
      };

      it('«Sin responder»: cuenta las abiertas de la vista que esperan más de N min; al tocarlo filtra (solo esas, la que más espera primero) y, otra vez, vuelve al orden del negocio', async () => {
        servidor.atajos = [ESPERA_10];
        servidor.bandeja = { orden: 'created_at_asc', fichaAbierta: true, carpetas: 'apagado' };
        const t = ahora();
        listas.todos = [
          conv(1, { waiting_since: t - 30 * 60 }),
          conv(2, { waiting_since: t - 11 * 60 }),
          conv(3, { waiting_since: t - 2 * 60 }), // aún no
          conv(4), // no espera
          conv(5, { status: 'pending', waiting_since: t - 60 * 60 }), // la lleva la IA: no cuenta
        ];
        history.replaceState(null, '', '/app/accounts/1/dashboard');
        chatList();
        cargarScript();
        await esperarHasta(() => !!atajo('sin-responder'));
        pestana(TODOS).querySelector('a')!.click(); // : el número es de la vista activa
        await esperarHasta(() => numero('sin-responder') === '2');
        expect(numero('sin-responder')).toBe('2');
        expect(atajo('sin-responder')!.hasAttribute('title')).withContext('la ayuda va en el «?»').toBeFalse();
        atajo('sin-responder')!.click();
        await esperar();
        expect(atajo('sin-responder')!.getAttribute('aria-pressed')).toBe('true');
        expect(vue.dispatch).toHaveBeenCalledWith('setChatSortFilter', 'waiting_since_asc');
        expect(vue.ordenes).toContain('waiting_since_asc');
        expect(document.getElementById('negocio-resumen-filtros')!.textContent).toContain('Mostrando: Sin responder');
        // El store dice ahora waiting_since_asc: al tocar otra vez, se quita y vuelve el del negocio.
        (document.querySelector('#app') as unknown as { __vue_app__: { config: { globalProperties: { $store: { getters: Record<string, string> } } } } }).__vue_app__.config.globalProperties.$store.getters['getChatSortFilter'] = 'waiting_since_asc';
        atajo('sin-responder')!.click();
        await esperar();
        expect(atajo('sin-responder')!.getAttribute('aria-pressed')).toBe('false');
        expect(vue.ordenes[vue.ordenes.length - 1]).toBe('created_at_asc');
      });

      it('CH-20 · «Quitar filtros» suelta todo de una vez (listas, etiquetas de «Etiqueta…» y fecha) sin soltar la pestaña; con «Sin responder», la lista vuelve al orden del negocio', async () => {
        servidor.atajos = [ESPERA_10, PENDIENTES];
        servidor.bandeja = { orden: 'created_at_asc', fichaAbierta: true, carpetas: 'apagado' };
        history.replaceState(null, '', '/app/accounts/1/dashboard');
        chatList();
        cargarScript();
        await esperarHasta(() => !!atajo('sin-responder') && !!atajo('pendientes-gestion'));
        pestana(TODOS).querySelector('a')!.click();
        await esperar();
        atajo('sin-responder')!.click();
        await esperar();
        expect(vue.ordenes).toContain('waiting_since_asc');
        (document.querySelector('#app') as unknown as { __vue_app__: { config: { globalProperties: { $store: { getters: Record<string, string> } } } } }).__vue_app__.config.globalProperties.$store.getters['getChatSortFilter'] = 'waiting_since_asc';
        atajo('pendientes-gestion')!.click();
        await esperar();
        const barra = document.getElementById('negocio-filtros')!;
        const elegir = (tipo: 'etiqueta' | 'fecha', valor: string) => {
          const s = barra.querySelector<HTMLSelectElement>(`[data-filtro="${tipo}"]`)!;
          s.value = valor;
          s.dispatchEvent(new Event('change'));
        };
        elegir('etiqueta', 'caliente');
        await esperar();
        elegir('fecha', 'hoy');
        await esperar();
        const resumen = () => document.getElementById('negocio-resumen-filtros')!;
        expect(visible(resumen())).toBeTrue();
        expect(resumen().textContent).toContain('Sin responder');
        expect(resumen().textContent).toContain('caliente');
        expect(resumen().textContent).toContain('actividad: hoy');

        resumen().querySelector<HTMLButtonElement>('[data-quitar-filtros]')!.click();
        await esperar();
        expect(atajo('sin-responder')!.getAttribute('aria-pressed')).toBe('false');
        expect(atajo('pendientes-gestion')!.getAttribute('aria-pressed')).toBe('false');
        expect(barra.querySelector('[data-chapa-filtro="sel-etiqueta"]')).withContext('sin etiquetas elegidas').toBeNull();
        const fecha = barra.querySelector<HTMLElement>('[data-chapa-filtro="fecha"]');
        expect(!fecha || !visible(fecha)).withContext('sin fecha').toBeTrue();
        expect(visible(resumen())).withContext('sin filtros, sin «Mostrando»').toBeFalse();
        expect(vue.ordenes[vue.ordenes.length - 1]).withContext('vuelve el orden del negocio').toBe('created_at_asc');
        expect(pestana(TODOS).getAttribute('data-activa')).withContext('la pestaña sigue').toBe('1');
        expect(window.location.pathname).toBe('/app/accounts/1/dashboard');
      });

      it('«Sin responder»: con más de 4 páginas de 25 que esperan, «100+»', async () => {
        servidor.atajos = [ESPERA_10];
        const t = ahora();
        listas.todos = Array.from({ length: 120 }, (_, i) => conv(500 + i, { waiting_since: t - 3600 - i }));
        history.replaceState(null, '', '/app/accounts/1/dashboard');
        chatList();
        cargarScript();
        await esperarHasta(() => !!atajo('sin-responder'));
        pestana(TODOS).querySelector('a')!.click();
        await esperarHasta(() => numero('sin-responder') === '100+', 4000);
        expect(numero('sin-responder')).toBe('100+');
        expect(llamadasA('sort_by=waiting_since_asc', 'GET').filter((l) => l.url.includes('assignee_type=all')).length).toBe(4);
      });

      it('el orden que eligió el negocio se pone una vez al entrar si la lista está en el de Chatwoot', async () => {
        servidor.atajos = [AGENDO];
        servidor.bandeja = { orden: 'created_at_asc', fichaAbierta: true, carpetas: 'apagado' };
        etiquetasCuenta = ['agendar-asesoria'];
        chatList();
        cargarScript();
        await esperarHasta(() => vue.ordenes.length > 0);
        expect(vue.ordenes).toEqual(['created_at_asc']);
        despertar();
        await esperar();
        expect(vue.ordenes).withContext('una sola vez').toEqual(['created_at_asc']);
      });

      it('listas de varias condiciones: cuentan en la vista activa sin filtro avanzado y al tocarlas filtran la lista (sin carpeta); con CRM_BANDEJA_CARPETAS apagado no se lee ni escribe nada de carpetas', async () => {
        servidor.atajos = [PENDIENTES, AGENDO, CALIENTES_SIN_AGENDAR];
        servidor.bandeja = { orden: 'last_activity_at_desc', fichaAbierta: true, carpetas: 'apagado' };
        etiquetasCuenta = ['agendar-asesoria', 'cita-agendada', 'caliente'];
        listas.todos = [
          conv(1), // abierta sin asesora
          conv(2, { meta: { assignee: { id: 3 } } }), // abierta con asesora
          conv(3, { status: 'pending', labels: ['caliente'] }), // caliente sin agendar (con la IA)
          conv(4, { labels: ['caliente', 'agendar-asesoria'] }), // caliente ya agendada, abierta sin asesora
          conv(5, { status: 'resolved', labels: ['caliente'] }), // resuelta: no cuenta
          conv(6, { labels: ['caliente'], meta: { assignee: { id: 3 } } }), // caliente sin agendar, con asesora
        ];
        listas.ia = [listas.todos[2]]; // la que lleva la IA (status=pending)
        // La lista nativa por XMLHttpRequest (antes de cargar el script, que envuelve lo que encuentra): lo que sale y la respuesta.
        const proto = XMLHttpRequest.prototype;
        const originales = (['responseText', 'response', 'readyState'] as const).map((k) => [k, Object.getOwnPropertyDescriptor(proto, k)!] as const);
        let cuerpo = '';
        Object.defineProperty(proto, 'responseText', { configurable: true, get: () => cuerpo });
        Object.defineProperty(proto, 'response', { configurable: true, get: () => cuerpo });
        Object.defineProperty(proto, 'readyState', { configurable: true, get: () => 4 });
        const registro: string[] = [];
        const original = proto.open;
        proto.open = function (this: XMLHttpRequest, ...args: unknown[]) {
          registro.push(String(args[1]));
          return (original as (...a: unknown[]) => void).apply(this, args);
        } as typeof original;
        try {
          history.replaceState(null, '', '/app/accounts/1/dashboard');
          chatList();
          cargarScript();
          await esperarHasta(() => !!atajo('pendientes-gestion'));
          // En Mías, «Pendientes de gestión» es 0 sin preguntar nada (las de Mías tienen asesora), y se puede tocar igual.
          await esperarHasta(() => numero('pendientes-gestion') === '0');
          expect(atajo('pendientes-gestion')!.disabled).toBeFalse();
          pestana(TODOS).querySelector('a')!.click();
          await esperarHasta(() => numero('pendientes-gestion') === '2' && numero('calientes-sin-agendar') === '2');
          expect(numero('pendientes-gestion')).withContext('abiertas sin asesora: la 1 y la 4').toBe('2');
          expect(numero('calientes-sin-agendar')).withContext('caliente, sin agendar, abiertas o con la IA: la 3 y la 6').toBe('2');
          expect(llamadasA('/conversations/filter', 'POST')).withContext('sin filtro avanzado').toEqual([]);
          expect(llamadasA('/custom_filters')).withContext('apagado: nada de carpetas').toEqual([]);
          // Tocar «Calientes sin agendar»: la lista nativa pide `caliente` y se recorta sin las agendadas.
          atajo('calientes-sin-agendar')!.click();
          await esperar();
          expect(vue.push).not.toHaveBeenCalled();
          expect(atajo('calientes-sin-agendar')!.getAttribute('aria-pressed')).toBe('true');
          const x = new XMLHttpRequest();
          x.open('GET', '/api/v1/accounts/1/conversations?status=all&assignee_type=all&page=1');
          const u = new URL(registro.pop()!, window.location.origin);
          expect(u.searchParams.getAll('labels[]')).toEqual(['caliente']);
          cuerpo = JSON.stringify({ data: { meta: {}, payload: listas.todos.filter((c) => ((c as { labels?: string[] }).labels ?? []).includes('caliente')) } });
          expect(JSON.parse(x.responseText).data.payload.map((c: { id: number }) => c.id)).toEqual([3, 6]);
          // Con «Pendientes de gestión» también: solo las sin asesora (Chatwoot ya filtra estado y asesora) y, de esas, las calientes sin agendar.
          atajo('pendientes-gestion')!.click();
          await esperar();
          expect(document.getElementById('negocio-resumen-filtros')!.textContent).toContain('Pendientes de gestión, y de esas, Calientes sin agendar');
          const x2 = new XMLHttpRequest();
          x2.open('GET', '/api/v1/accounts/1/conversations?status=all&assignee_type=all&page=1');
          const u2 = new URL(registro.pop()!, window.location.origin);
          expect(u2.searchParams.get('status')).toBe('open');
          expect(u2.searchParams.get('assignee_type')).toBe('unassigned');
          cuerpo = JSON.stringify({ data: { meta: {}, payload: [listas.todos[0], listas.todos[3]] } });
          expect(JSON.parse(x2.responseText).data.payload.map((c: { id: number }) => c.id)).withContext('la 1 no es caliente; la 4 está agendada').toEqual([]);
        } finally {
          g.__negocioBotonesIa?.detener();
          delete g.__negocioBotonesIa;
          proto.open = original;
          for (const [k, d] of originales) Object.defineProperty(proto, k, d);
        }
      });

      it('«Abiertas» y «Resueltas» se excluyen entre sí y se suman a una etapa: la lista pide ese estado y la etiqueta de la etapa', async () => {
        const ABIERTAS = { clave: 'abiertas', tipo: 'carpeta', nombre: 'Abiertas', titulo: 'Solo las abiertas.', requiere: [], consulta: { payload: [{ attribute_key: 'status', filter_operator: 'equal_to', values: ['open'] }] } };
        const RESUELTAS = { ...ABIERTAS, clave: 'resueltas', nombre: 'Resueltas', consulta: { payload: [{ attribute_key: 'status', filter_operator: 'equal_to', values: ['resolved'] }] } };
        const ETAPA = {
          clave: 'etapa-0a1b2c3d000040008000000000000001',
          tipo: 'carpeta',
          nombre: 'Etapa: Potencial',
          titulo: 'Las que están en la etapa «Potencial».',
          requiere: ['etapa-potencial'],
          // La etiqueta de la etapa siguiente (Asesoría) la saca de esta lista.
          consulta: { payload: [{ attribute_key: 'labels', filter_operator: 'equal_to', values: ['etapa-potencial'], query_operator: 'and' }, { attribute_key: 'labels', filter_operator: 'not_equal_to', values: ['etapa-asesoria'] }] },
        };
        servidor.atajos = [ABIERTAS, RESUELTAS, ETAPA];
        etiquetasCuenta = ['etapa-asesoria', 'etapa-potencial'];
        listas.todos = [conv(1, { labels: ['etapa-potencial'] }), conv(2, { status: 'resolved', labels: ['etapa-potencial'] }), conv(3, { status: 'resolved', labels: ['etapa-potencial', 'etapa-asesoria'] })];
        const proto = XMLHttpRequest.prototype;
        const registro: string[] = [];
        const original = proto.open;
        proto.open = function (this: XMLHttpRequest, ...args: unknown[]) {
          registro.push(String(args[1]));
          return (original as (...a: unknown[]) => void).apply(this, args);
        } as typeof original;
        try {
          history.replaceState(null, '', '/app/accounts/1/dashboard');
          chatList();
          cargarScript();
          await esperarHasta(() => !!atajo(ETAPA.clave));
          pestana(TODOS).querySelector('a')!.click();
          await esperarHasta(() => numero(ETAPA.clave) === '2');
          expect(numero(ETAPA.clave)).withContext('la 3 ya pasó a otra etapa').toBe('2');
          atajo('abiertas')!.click();
          await esperar();
          atajo('resueltas')!.click();
          await esperar();
          expect(atajo('abiertas')!.getAttribute('aria-pressed')).withContext('marcar una quita la otra').toBe('false');
          expect(atajo('resueltas')!.getAttribute('aria-pressed')).toBe('true');
          atajo(ETAPA.clave)!.click();
          await esperar();
          new XMLHttpRequest().open('GET', '/api/v1/accounts/1/conversations?status=all&assignee_type=all&page=1');
          const u = new URL(registro.pop()!, window.location.origin);
          expect(u.searchParams.get('status')).toBe('resolved');
          expect(u.searchParams.getAll('labels[]')).toEqual(['etapa-potencial']);
        } finally {
          g.__negocioBotonesIa?.detener();
          delete g.__negocioBotonesIa;
          proto.open = original;
        }
      });

      it('la página que se queda vacía sin haber llegado al final deja la última que cumplió (si no, Chatwoot daría la lista por terminada)', async () => {
        servidor.atajos = [CALIENTES_SIN_AGENDAR];
        etiquetasCuenta = ['agendar-asesoria', 'cita-agendada', 'caliente'];
        const proto = XMLHttpRequest.prototype;
        const originales = (['responseText', 'response', 'readyState'] as const).map((k) => [k, Object.getOwnPropertyDescriptor(proto, k)!] as const);
        let cuerpo = '';
        Object.defineProperty(proto, 'responseText', { configurable: true, get: () => cuerpo });
        Object.defineProperty(proto, 'response', { configurable: true, get: () => cuerpo });
        Object.defineProperty(proto, 'readyState', { configurable: true, get: () => 4 });
        try {
          chatList();
          cargarScript();
          await esperarHasta(() => !!atajo('calientes-sin-agendar'));
          atajo('calientes-sin-agendar')!.click();
          await esperar();
          const pagina = (n: number, lista: unknown[]) => {
            const x = new XMLHttpRequest();
            x.open('GET', `/api/v1/accounts/1/conversations?status=open&assignee_type=me&page=${n}`);
            cuerpo = JSON.stringify({ data: { meta: {}, payload: lista } });
            return JSON.parse(x.responseText).data.payload.map((c: { id: number }) => c.id);
          };
          expect(pagina(1, [conv(1, { labels: ['caliente'] }), conv(2, { labels: ['caliente', 'cita-agendada'] })])).toEqual([1]);
          const agendadas = Array.from({ length: 25 }, (_, i) => conv(100 + i, { labels: ['caliente', 'agendar-asesoria'] }));
          expect(pagina(2, agendadas)).withContext('la 1 otra vez (el store no la repite)').toEqual([1]);
        } finally {
          for (const [k, d] of originales) Object.defineProperty(proto, k, d);
        }
      });

      it('con CRM_BANDEJA_CARPETAS=encendido crea SUS carpetas con la marca, una vez (para el menú «Carpetas»); tocar la lista filtra aquí, sin abrir la carpeta', async () => {
        servidor.atajos = [PENDIENTES, AGENDO];
        servidor.bandeja = { orden: 'last_activity_at_desc', fichaAbierta: true, carpetas: 'encendido' };
        etiquetasCuenta = ['agendar-asesoria'];
        carpetasCw = [{ id: 3, name: 'Mi carpeta [EJEMPLO]', filter_type: 'conversation', query: { payload: [] } }];
        chatList();
        cargarScript();
        await esperarHasta(() => carpetasCw.length === 3);
        const nuestras = carpetasCw.filter((c) => c.query['negocio_vista']);
        expect(nuestras.map((c) => [c.name, c.query['negocio_vista']])).toEqual([['Pendientes de gestión', 'pendientes-gestion'], ['Agendó con la IA', 'agendo-ia']]);
        expect(nuestras[0].query['payload']).toEqual(PENDIENTES.consulta.payload);
        expect(carpetasCw[0]).withContext('la de la persona no se toca').toEqual({ id: 3, name: 'Mi carpeta [EJEMPLO]', filter_type: 'conversation', query: { payload: [] } });
        await esperarHasta(() => vue.dispatch.calls.allArgs().some((a) => a[0] === 'customViews/get'));
        expect(vue.dispatch).toHaveBeenCalledWith('customViews/get', 'conversation');
        atajo('pendientes-gestion')!.click();
        await esperar();
        expect(vue.push).not.toHaveBeenCalled();
        expect(atajo('pendientes-gestion')!.getAttribute('aria-pressed')).toBe('true');
        // Otra vuelta no crea nada (idempotente).
        const creadas = llamadasA('/custom_filters', 'POST').length;
        despertar();
        await esperar();
        expect(llamadasA('/custom_filters', 'POST').length).toBe(creadas);
      });

      it('el plan de carpetas: usa la de la persona con el mismo nombre, actualiza la nuestra cambiada, quita la repetida y la que el negocio ocultó', () => {
        cargarScript();
        const plan = g.__negocioBotonesIa!.planCarpetas!(
          [
            { id: 1, name: 'Calientes', query: { payload: [{ attribute_key: 'labels' }] } }, // de vistas-guardadas.sh, sin marca
            { id: 2, name: 'Agendó (viejo)', query: { payload: [], negocio_vista: 'agendo-ia' } },
            { id: 4, name: 'Agendó con la IA', query: { payload: [], negocio_vista: 'agendo-ia' } },
            { id: 5, name: 'Fríos', query: { payload: [], negocio_vista: 'frio' } },
          ],
          [
            { clave: 'caliente', nombre: 'Calientes', query: { payload: [], negocio_vista: 'caliente' } },
            { clave: 'agendo-ia', nombre: 'Agendó con la IA', query: { payload: [], negocio_vista: 'agendo-ia' } },
          ],
        );
        expect(plan.map((p: { accion: string; id?: number }) => [p.accion, p.id ?? null])).toEqual([
          ['usar', 1],
          ['actualizar', 2],
          ['quitar', 4],
          ['quitar', 5],
        ]);
      });

      it('en modo simular solo lo dice en la consola', async () => {
        const info = spyOn(console, 'info');
        servidor.atajos = [AGENDO];
        servidor.bandeja = { orden: 'last_activity_at_desc', fichaAbierta: true, carpetas: 'simular' };
        etiquetasCuenta = ['agendar-asesoria'];
        chatList();
        cargarScript();
        await esperarHasta(() => info.calls.count() > 0);
        expect(String(info.calls.mostRecent().args[0])).toContain('crear «Agendó con la IA»');
        expect(carpetasCw).toEqual([]);
        expect(llamadasA('/custom_filters', 'POST')).toEqual([]);
      });
    });

    describe('rápido: pinta al instante, cuenta en segundo plano y no pelea con la lista de Chatwoot', () => {
      const CALIENTE = { clave: 'caliente', tipo: 'etiqueta', etiqueta: 'caliente', nombre: 'Calientes', titulo: 'Las más cerca de agendar.', requiere: ['caliente'] };
      const fila = () => document.getElementById('negocio-atajos');
      const atajo = (e: string) => fila()?.querySelector<HTMLButtonElement>(`[data-atajo="${e}"]`) ?? null;
      const numero = (e: string) => atajo(e)?.querySelector('[data-n]')?.textContent ?? null;
      const getters = () => (document.querySelector('#app') as unknown as { __vue_app__: { config: { globalProperties: { $store: { getters: Record<string, unknown> } } } } }).__vue_app__.config.globalProperties.$store.getters;

      it('al recargar, la fila y sus números salen de lo guardado aunque el CRM y Chatwoot aún no contesten', async () => {
        servidor.atajos = [CALIENTE];
        etiquetasCuenta = ['caliente'];
        listas.mias = [conv(1, { labels: ['caliente'] })];
        chatList();
        cargarScript();
        await esperarHasta(() => numero('caliente') === '1');
        g.__negocioBotonesIa!.detener();
        delete g.__negocioBotonesIa;
        let soltar!: () => void;
        const espera = new Promise<void>((r) => (soltar = r));
        (window.fetch as jasmine.Spy).and.callFake(async (e: RequestInfo | URL, init: RequestInit = {}) => {
          await espera;
          return responder(e, init);
        });
        cargarScript();
        await esperar();
        expect(atajo('caliente')).withContext('la fila, sin esperar al CRM').not.toBeNull();
        expect(numero('caliente')).withContext('el número de hace un momento').toBe('1');
        soltar();
      });

      it('los números esperan a que Chatwoot termine su lista (getChatListLoadingStatus) y van como mucho de a dos', async () => {
        servidor.atajos = [CALIENTE, { ...CALIENTE, clave: 'tibio', etiqueta: 'tibio', nombre: 'Tibios', requiere: ['tibio'] }, { ...CALIENTE, clave: 'frio', etiqueta: 'frio', nombre: 'Fríos', requiere: ['frio'] }];
        etiquetasCuenta = ['caliente', 'tibio', 'frio'];
        let enVuelo = 0;
        let maximo = 0;
        (window.fetch as jasmine.Spy).and.callFake(async (e: RequestInfo | URL, init: RequestInit = {}) => {
          const url = typeof e === 'string' ? e : e instanceof URL ? e.href : e.url;
          const cuenta = url.includes('/conversations/meta');
          if (cuenta) { enVuelo++; maximo = Math.max(maximo, enVuelo); }
          await esperar(30);
          if (cuenta) enVuelo--;
          return responder(e, init);
        });
        chatList();
        getters()['getChatListLoadingStatus'] = true; // Chatwoot está cargando su lista
        cargarScript();
        await esperar(400);
        expect(llamadasA('/conversations/meta')).withContext('mientras Chatwoot carga, nada').toEqual([]);
        getters()['getChatListLoadingStatus'] = false;
        await hastaQue(() => numero('frio') === '0' && llamadasA('/conversations/meta').length >= 6);
        expect(llamadasA('/conversations/meta').length).withContext('3 pestañas + 3 atajos (estos, desde el CRM)').toBe(6);
        expect(llamadasA(API_CONTEOS, 'POST').length).withContext('los 3 atajos en UNA llamada al CRM').toBe(1);
        expect(maximo).withContext('de a dos').toBeLessThanOrEqual(2);
      });

      it('en la lista de una línea se ve su canal (API oficial o QR, Instagram, Facebook) con su nombre, también con varias cuentas de la misma red', async () => {
        const lineas = [
          { id: 4, name: 'WhatsApp 3001110001 [EJEMPLO]', channel_type: 'Channel::Whatsapp' },
          { id: 6, name: 'WhatsApp 3001110002 [EJEMPLO]', channel_type: 'Channel::Whatsapp' },
          { id: 7, name: 'WhatsApp QR · Prueba [EJEMPLO]', channel_type: 'Channel::Api' },
          { id: 9, name: 'Instagram negocio [EJEMPLO]', channel_type: 'Channel::Instagram' },
          { id: 10, name: 'Facebook negocio [EJEMPLO]', channel_type: 'Channel::FacebookPage' },
        ];
        (window.fetch as jasmine.Spy).and.callFake((e: RequestInfo | URL, init: RequestInit = {}) => {
          const url = typeof e === 'string' ? e : e instanceof URL ? e.href : e.url;
          if (url === '/api/v1/accounts/1/inboxes') return Promise.resolve(new Response(JSON.stringify({ payload: lineas }), { status: 200 }));
          return Promise.resolve(responder(e, init));
        });
        const canal = () => document.querySelector<HTMLElement>('#negocio-filtros [data-canal]')!;
        history.replaceState(null, '', '/app/accounts/1/dashboard');
        chatList();
        cargarScript();
        await esperar();
        expect(visible(canal())).withContext('en la vista general, sin canal').toBeFalse();
        const casos: [number, string, string][] = [
          [6, 'WhatsApp · API oficial', 'WhatsApp 3001110002 [EJEMPLO]'],
          [4, 'WhatsApp · API oficial', 'WhatsApp 3001110001 [EJEMPLO]'],
          [7, 'WhatsApp · QR', 'WhatsApp QR · Prueba [EJEMPLO]'],
          [9, 'Instagram', 'Instagram negocio [EJEMPLO]'],
          [10, 'Facebook', 'Facebook negocio [EJEMPLO]'],
        ];
        for (const [id, red, nombre] of casos) {
          history.pushState(null, '', `/app/accounts/1/inbox/${id}`);
          despertar();
          await hastaQue(() => canal().querySelector('[data-nombre-linea]')!.textContent === nombre);
          expect(visible(canal())).withContext(String(id)).toBeTrue();
          expect(canal().querySelector('[data-red]')!.textContent).withContext(String(id)).toBe(red);
          expect(canal().querySelector('[data-nombre-linea]')!.textContent).toBe(nombre);
        }
        expect(llamadasA('/inboxes', 'GET').length).withContext('una lectura por carga').toBeLessThanOrEqual(1);
      });

      it('la tarjeta que no cumple los filtros (p. ej. llegó por el websocket) se oculta; la abierta, nunca', async () => {
        servidor.atajos = [CALIENTE];
        etiquetasCuenta = ['caliente'];
        const app = chatList();
        const lista = app.querySelector('[data-lista-nativa]')!;
        lista.innerHTML = '<div class="conversation" data-c="1"></div><div class="conversation" data-c="2"></div><div class="conversation active" data-c="3"></div>';
        const tarjeta = (i: number) => lista.querySelector<HTMLElement>(`[data-c="${i}"]`)!;
        // El árbol de Vue con la prop `chat` de cada tarjeta (ConversationCard.vue).
        const vnode = app as unknown as { _vnode: { children: unknown[] } };
        const chats = [conv(1, { labels: ['caliente'] }), conv(2), conv(3)];
        vnode._vnode.children.push(...chats.map((chat, i) => ({ component: { props: { chat }, subTree: { el: tarjeta(i + 1) } } })));
        cargarScript();
        await esperarHasta(() => !!atajo('caliente'));
        atajo('caliente')!.click();
        await esperarHasta(() => tarjeta(2).hasAttribute('data-negocio-fuera-filtro'));
        expect(tarjeta(1).hasAttribute('data-negocio-fuera-filtro')).toBeFalse();
        expect(tarjeta(2).hasAttribute('data-negocio-fuera-filtro')).toBeTrue();
        expect(tarjeta(3).hasAttribute('data-negocio-fuera-filtro')).withContext('la abierta se ve siempre').toBeFalse();
        expect(getComputedStyle(tarjeta(2)).display).toBe('none');
        atajo('caliente')!.click();
        await esperarHasta(() => !tarjeta(2).hasAttribute('data-negocio-fuera-filtro'));
        expect(tarjeta(2).hasAttribute('data-negocio-fuera-filtro')).toBeFalse();
      });
    });

    for (const [id, estado] of [['negocio-pestana-ia', 'pending'], ['negocio-pestana-todos', 'all']] as const) {
      it(`al tocar ${id}: la LISTA NATIVA (sin lista propia) con la «Todos» nativa (clic en su <a>) y el estado «${estado}» por su valor, sin escribir nada`, async () => {
        history.replaceState(null, '', '/app/accounts/1/dashboard');
        chatList();
        cargarScript();
        await esperar();
        pestana(id).querySelector('a')!.click();
        await esperar();
        expect(listaPropia()).toBeNull();
        expect(contenedor.querySelector('.negocio-fila')).toBeNull();
        expect(visible(listaNativa())).withContext('la lista nativa se ve').toBeTrue();
        expect(vue.asignada).withContext('clic en la «Todos» nativa').toBe('all');
        expect(visible(nativaA('Todos').parentElement)).withContext('la «Todos» nativa sigue oculta').toBeFalse();
        expect(vue.estados).toEqual([estado]);
        expect(vue.dispatch).withContext('auditoría 1: el store se queda con lo que eligió la persona').not.toHaveBeenCalled();
        expect(vue.push).not.toHaveBeenCalled();
        expect(llamadas.filter((l) => l.metodo !== 'GET')).withContext('nada se escribe (tampoco uiSettings)').toEqual([]);
        expect(pestana(id).getAttribute('data-activa')).toBe('1');
        expect(getComputedStyle(nativaA('Mías'), '::after').opacity).withContext('Mías no parece activa').toBe('0');
        despertar();
        await esperar();
        expect(vue.estados).withContext('sin repetir').toEqual([estado]);
      });
    }

    it('«Pendiente asignación inicial»: $router.push a la ruta nativa unattended (con la conversación abierta), «Todos» nativa y «Abiertas»', async () => {
      chatList();
      cargarScript();
      await esperar();
      pestana(IA).querySelector('a')!.click();
      await esperar();
      pestana(ESPERA).querySelector('a')!.click();
      await esperar();
      expect(vue.push).toHaveBeenCalledOnceWith('/app/accounts/1/unattended/conversations/42');
      expect(window.location.pathname).toBe('/app/accounts/1/unattended/conversations/42');
      expect(vue.asignada).toBe('all');
      expect(vue.estados).toEqual(['pending', 'open']);
      expect(pestana(ESPERA).getAttribute('data-activa')).toBe('1');
      expect(pestana(IA).getAttribute('data-activa')).toBe('0');
      expect(listaPropia()).toBeNull();
      expect(visible(listaNativa())).toBeTrue();
    });

    it('al volver a Mías: «Mías», «Abiertas» y, desde unattended, la ruta de antes', async () => {
      // (req. 14): desde un equipo; con una etiqueta, «Pendiente asignación inicial» no se puede activar, y desde una
      // línea se queda en ella.
      history.replaceState(null, '', '/app/accounts/1/team/1');
      chatList();
      cargarScript();
      await esperar();
      pestana(ESPERA).querySelector('a')!.click();
      await esperar();
      expect(window.location.pathname).toBe('/app/accounts/1/unattended/conversations');
      pestana(TODOS).querySelector('a')!.click();
      await esperar();
      expect(window.location.pathname).withContext('«Todos» sale de unattended').toBe('/app/accounts/1/team/1');
      expect(vue.estado).toBe('all');
      pestana(ESPERA).querySelector('a')!.click();
      await esperar();
      expect(vue.estado).toBe('open');
      nativaA('Mías').click();
      await esperar();
      expect(vue.push.calls.mostRecent().args[0]).toBe('/app/accounts/1/team/1');
      expect(window.location.pathname).toBe('/app/accounts/1/team/1');
      expect(vue.asignada).toBe('me');
      expect(vue.estado).toBe('open');
      expect(pestana(ESPERA).getAttribute('data-activa')).toBe('0');
      expect(envoltura().hasAttribute('data-negocio-pestana')).toBeFalse();
      expect(getComputedStyle(nativaA('Mías'), '::after').opacity).not.toBe('0');
      // De «La lleva la IA» a Mías: «Abiertas», sin tocar la ruta.
      pestana(IA).querySelector('a')!.click();
      await esperar();
      expect(vue.estado).toBe('pending');
      const rutas = vue.push.calls.count();
      nativaA('Mías').click();
      await esperar();
      expect(vue.estado).toBe('open');
      expect(vue.asignada).toBe('me');
      expect(vue.push.calls.count()).toBe(rutas);
      expect(llamadas.filter((l) => l.metodo !== 'GET')).withContext('nada se escribe (tampoco uiSettings)').toEqual([]);
    });

    it('al recargar en la ruta unattended, «Pendiente asignación inicial» queda activa sin navegar', async () => {
      history.replaceState(null, '', '/app/accounts/1/unattended/conversations');
      chatList();
      cargarScript();
      await esperar();
      expect(pestana(ESPERA).getAttribute('data-activa')).toBe('1');
      expect(vue.push).not.toHaveBeenCalled();
      expect(vue.asignada).toBe('all');
      expect(vue.estado).toBe('open');
    });

    it('cambiar de línea no suelta la pestaña propia (sin volver a pedir la lista); otra lista del menú sí, y deja «Abiertas»', async () => {
      history.replaceState(null, '', '/app/accounts/1/dashboard');
      chatList();
      cargarScript();
      await esperar();
      pestana(TODOS).querySelector('a')!.click();
      await esperar();
      expect(vue.estado).toBe('all');
      history.pushState(null, '', '/app/accounts/1/inbox/4');
      despertar();
      await esperar();
      await esperar();
      expect(pestana(TODOS).getAttribute('data-activa')).withContext('otra línea: sigue en «Todos»').toBe('1');
      expect(vue.estado).toBe('all');
      expect(vue.asignada).toBe('all');
      history.pushState(null, '', '/app/accounts/1/team/2'); // una etiqueta o una línea ya no la sueltan (req. 14)
      despertar();
      await esperar();
      await esperar();
      expect(pestana(TODOS).getAttribute('data-activa')).toBe('0');
      expect(vue.estado).toBe('open');
      expect(vue.asignada).withContext('ninguna oculta queda activa: Mías').toBe('me');
    });

    it('auditoría 2: si la persona elige otro estado en el desplegable con una pestaña propia activa, se respeta (sin rebotes); volver a tocar la pestaña lo pone otra vez', async () => {
      history.replaceState(null, '', '/app/accounts/1/dashboard');
      chatList();
      cargarScript();
      await esperar();
      pestana(IA).querySelector('a')!.click();
      await esperar();
      expect(vue.estado).toBe('pending');
      vue.elegir('resolved');
      await esperar();
      despertar();
      await esperar();
      expect(vue.estado).withContext('lo que eligió la persona').toBe('resolved');
      expect(vue.estados).toEqual(['pending', 'resolved']);
      expect(pestana(IA).getAttribute('data-activa')).toBe('1');
      pestana(IA).querySelector('a')!.click();
      await esperar();
      expect(vue.estado).withContext('tocar la pestaña otra vez').toBe('pending');
    });

    for (const [ruta, filtro] of [
      ['/app/accounts/1/label/caliente', { 'labels[]': 'caliente' }],
      ['/app/accounts/1/inbox/4', { inbox_id: '4' }],
      ['/app/accounts/1/team/2/conversations/42', { team_id: '2' }],
    ] as const) {
      it(`auditoría 3: en ${ruta} el número de «La lleva la IA» y de «Todos» lleva el filtro de la lista (${Object.keys(filtro)[0]}); «Espera», solo el de una línea`, async () => {
        history.replaceState(null, '', ruta);
        chatList();
        cargarScript();
        await esperar();
        const consultas = llamadasA('/conversations/meta', 'GET').map((l) => Object.fromEntries(new URLSearchParams(l.url.split('?')[1])));
        expect(consultas).toContain({ status: 'pending', assignee_type: 'all', ...filtro });
        expect(consultas).toContain({ status: 'all', assignee_type: 'all', ...filtro });
        expect(consultas).toContain({ status: 'open', conversation_type: 'unattended', assignee_type: 'all', ...('inbox_id' in filtro ? filtro : {}) });
      });
    }

    it('auditoría 3: estando en unattended, el número de «La lleva la IA» cuenta la lista a la que se volverá (el equipo de antes)', async () => {
      // (req. 14): con etiqueta, «Pendiente» está bloqueada;: desde una línea se queda en ella.
      history.replaceState(null, '', '/app/accounts/1/team/2');
      chatList();
      cargarScript();
      await esperar();
      pestana(ESPERA).querySelector('a')!.click();
      await esperar();
      expect(window.location.pathname).toBe('/app/accounts/1/unattended/conversations');
      const ultima = llamadasA('/conversations/meta?status=pending', 'GET').pop()!;
      expect(new URLSearchParams(ultima.url.split('?')[1]).get('team_id')).toBe('2');
    });

    describe('pestañas por línea (la IA solo en la 304)', () => {
      const aviso = () => document.querySelector<HTMLElement>('#negocio-filtros [data-aviso-linea]');
      const vistas = () => Array.from(contenedor.querySelectorAll('[data-pestanas] ul > li')).filter((li) => visible(li)).map(nombreDe);

      beforeEach(() => {
        servidor.bandejasIa = ['5', '6'];
      });

      it('en una línea sin IA (la 300): sin «La lleva la IA» y con el aviso discreto «Línea atendida solo por asesoras»', async () => {
        history.replaceState(null, '', '/app/accounts/1/inbox/4');
        chatList();
        cargarScript();
        await esperarHasta(() => !!aviso() && visible(aviso()));
        expect(vistas()).toEqual(['Mías', 'Pendiente asignación inicial', 'Todos']);
        expect(pestana(IA).isConnected).withContext('sigue en el DOM').toBeTrue();
        expect(pestana(IA).getAttribute('data-oculta')).toBe('1');
        expect(visible(aviso())).toBeTrue();
        expect(aviso()!.textContent).toBe('Línea atendida solo por asesoras');
        // Con una conversación abierta de esa línea, igual.
        history.pushState(null, '', '/app/accounts/1/inbox/4/conversations/42');
        despertar();
        await esperar();
        expect(vistas()).not.toContain('La lleva la IA');
        expect(visible(aviso())).toBeTrue();
      });

      it('en una línea con IA (la 304) y en la vista general: las cuatro pestañas y sin aviso', async () => {
        history.replaceState(null, '', '/app/accounts/1/inbox/6');
        chatList();
        cargarScript();
        await esperarHasta(() => llamadasA(API_CRM, 'GET').length > 0);
        await esperar();
        expect(vistas()).toEqual(['Mías', 'Pendiente asignación inicial', 'La lleva la IA', 'Todos']);
        expect(visible(aviso())).toBeFalse();
        history.pushState(null, '', '/app/accounts/1/dashboard');
        despertar();
        await esperar();
        expect(vistas()).toEqual(['Mías', 'Pendiente asignación inicial', 'La lleva la IA', 'Todos']);
        expect(visible(aviso())).toBeFalse();
      });

      it('un CRM que no dice qué líneas tienen IA: en cualquier línea, todo como antes', async () => {
        servidor.bandejasIa = undefined;
        history.replaceState(null, '', '/app/accounts/1/inbox/4');
        chatList();
        cargarScript();
        await esperarHasta(() => llamadasA(API_CRM, 'GET').length > 0);
        await esperar();
        expect(vistas()).toEqual(['Mías', 'Pendiente asignación inicial', 'La lleva la IA', 'Todos']);
        expect(visible(aviso())).toBeFalse();
      });

      it('«Pendiente asignación inicial» con una línea elegida: se queda en la línea (sin ir a unattended) y cuenta solo las de ella', async () => {
        listas.espera = [conv(101), conv(102, { inbox_id: 6 }), conv(103, { inbox_id: 6 })];
        history.replaceState(null, '', '/app/accounts/1/inbox/6');
        chatList();
        cargarScript();
        await esperar();
        pestana(ESPERA).querySelector('a')!.click();
        await esperar();
        expect(vue.push).withContext('no va a la ruta unattended, que no admite línea').not.toHaveBeenCalled();
        expect(window.location.pathname).toBe('/app/accounts/1/inbox/6');
        expect(vue.asignada).toBe('all');
        expect(vue.estado).toBe('open');
        expect(pestana(ESPERA).getAttribute('data-activa')).toBe('1');
        const ultima = llamadasA('/conversations/meta?status=open&conversation_type=unattended', 'GET').pop()!;
        expect(Object.fromEntries(new URLSearchParams(ultima.url.split('?')[1]))).toEqual({ status: 'open', conversation_type: 'unattended', assignee_type: 'all', inbox_id: '6' });
        // Al volver a Mías, se queda en la línea.
        nativaA('Mías').click();
        await esperar();
        expect(window.location.pathname).toBe('/app/accounts/1/inbox/6');
        expect(vue.asignada).toBe('me');
        expect(pestana(ESPERA).getAttribute('data-activa')).toBe('0');
      });

      it('sin línea elegida (vista general), «Pendiente asignación inicial» como hoy: la ruta unattended, de todas las líneas', async () => {
        history.replaceState(null, '', '/app/accounts/1/dashboard');
        chatList();
        cargarScript();
        await esperar();
        pestana(ESPERA).querySelector('a')!.click();
        await esperar();
        expect(vue.push).toHaveBeenCalledOnceWith('/app/accounts/1/unattended/conversations');
        const ultima = llamadasA('/conversations/meta?status=open&conversation_type=unattended', 'GET').pop()!;
        expect(new URLSearchParams(ultima.url.split('?')[1]).has('inbox_id')).toBeFalse();
      });

      it('la petición de la lista nativa de la línea lleva conversation_type=unattended solo mientras manda «Pendiente» (XHR); detener() lo deshace', async () => {
        const registro: string[] = [];
        const original = XMLHttpRequest.prototype.open;
        const grabar = function (this: XMLHttpRequest, ...args: unknown[]) {
          registro.push(String(args[1]));
          return (original as (...a: unknown[]) => void).apply(this, args);
        };
        XMLHttpRequest.prototype.open = grabar as typeof original;
        try {
          history.replaceState(null, '', '/app/accounts/1/inbox/6');
          chatList();
          cargarScript();
          await esperar();
          const abrir = (u: string, m = 'GET') => {
            new XMLHttpRequest().open(m, u);
            return registro.pop()!;
          };
          const LISTA = '/api/v1/accounts/1/conversations?inbox_id=6&status=open&assignee_type=all&page=1';
          expect(abrir(LISTA)).withContext('sin «Pendiente», tal cual').toBe(LISTA);
          pestana(ESPERA).querySelector('a')!.click();
          await esperar();
          const u = new URL(abrir(LISTA), window.location.origin);
          expect(u.searchParams.get('conversation_type')).toBe('unattended');
          expect(u.searchParams.get('inbox_id')).toBe('6');
          expect(u.searchParams.get('status')).toBe('open');
          const p2 = new URL(abrir(LISTA.replace('page=1', 'page=2')), window.location.origin);
          expect(p2.searchParams.get('conversation_type')).withContext('también las páginas siguientes').toBe('unattended');
          for (const otra of ['/api/v1/accounts/1/conversations/meta?status=open', '/api/v1/accounts/1/conversations/42/messages']) {
            expect(abrir(otra)).withContext(otra).toBe(otra);
          }
          nativaA('Mías').click();
          await esperar();
          expect(abrir(LISTA)).withContext('fuera de «Pendiente», tal cual').toBe(LISTA);
          g.__negocioBotonesIa!.detener();
          delete g.__negocioBotonesIa;
          expect(XMLHttpRequest.prototype.open).toBe(grabar as typeof original);
        } finally {
          XMLHttpRequest.prototype.open = original;
        }
      });

      it('si la lista que se ve no lleva el filtro de «Pendiente» (Chatwoot no la volvió a pedir), se pide otra vez (con tope de intentos)', async () => {
        history.replaceState(null, '', '/app/accounts/1/inbox/6');
        chatList();
        cargarScript();
        await esperar();
        pestana(TODOS).querySelector('a')!.click();
        await esperar();
        vue.elegir('open'); // la persona deja «Todos» en «Abiertas»: al tocar «Pendiente» ni el estado ni la pestaña nativa cambian
        await esperar();
        const antes = vue.estados.length;
        pestana(ESPERA).querySelector('a')!.click();
        await esperar();
        expect(vue.estados.length).withContext('nada cambió todavía').toBe(antes);
        // Una petición de la lista que llega sin el filtro (Chatwoot no ha vuelto a pedir): tras un respiro, se pide otra vez.
        await hastaQue(() => vue.estados.length > antes, 2500);
        expect(vue.estados.slice(antes)).toEqual(['open']);
      });
    });

    it('auditoría 4: Alt+N en «Pendiente asignación inicial» sale de unattended (a la lista de antes) y la pestaña no se vuelve a activar', async () => {
      history.replaceState(null, '', '/app/accounts/1/dashboard');
      chatList();
      cargarScript();
      await esperar();
      pestana(ESPERA).querySelector('a')!.click();
      await esperar();
      expect(window.location.pathname).toBe('/app/accounts/1/unattended/conversations');
      vue.alt('me');
      await esperar();
      await esperar();
      expect(window.location.pathname).toBe('/app/accounts/1/dashboard');
      expect(pestana(ESPERA).getAttribute('data-activa')).toBe('0');
      expect(vue.asignada).toBe('me');
      expect(vue.estado).toBe('open');
    });

    it('auditoría 5: sin ChatListHeader (Informes) no se pisa al volver el estado que trae ChatList de los uiSettings', async () => {
      history.replaceState(null, '', '/app/accounts/1/dashboard');
      chatList();
      cargarScript();
      await esperar();
      pestana(IA).querySelector('a')!.click();
      await esperar();
      expect(vue.estado).toBe('pending');
      vue.cabecera(null);
      history.pushState(null, '', '/app/accounts/1/reports/overview');
      despertar();
      await esperar();
      expect(pestana(IA).getAttribute('data-activa')).toBe('0');
      vue.cabecera('resolved'); // ChatList vuelve a montarse con lo que la persona tiene en uiSettings
      history.pushState(null, '', '/app/accounts/1/dashboard');
      despertar();
      await esperar();
      despertar();
      await esperar();
      expect(vue.estado).toBe('resolved');
    });

    it('si el $router.push falla, se limpia la navegación y se suelta la pestaña', async () => {
      chatList();
      vue.push.and.callFake(() => Promise.reject(new Error('guard [EJEMPLO]')));
      cargarScript();
      await esperar();
      pestana(ESPERA).querySelector('a')!.click();
      await esperar();
      expect(vue.push).toHaveBeenCalledTimes(1);
      expect(pestana(ESPERA).getAttribute('data-activa')).toBe('0');
      expect(window.location.pathname).toBe('/app/accounts/1/conversations/42');
      // Ya no espera a la ruta: otra pestaña se aplica en seguida.
      pestana(IA).querySelector('a')!.click();
      await esperar();
      expect(vue.estado).toBe('pending');
      expect(pestana(IA).getAttribute('data-activa')).toBe('1');
    });

    describe('req. 14: filtros de etiqueta y actividad dentro de la vista activa', () => {
      const barra = () => document.getElementById('negocio-filtros') as HTMLElement;
      const elegir = (tipo: 'etiqueta' | 'fecha', valor: string) => {
        const s = barra().querySelector<HTMLSelectElement>(`[data-filtro="${tipo}"]`)!;
        s.value = valor;
        s.dispatchEvent(new Event('change'));
      };
      const chip = (tipo: 'etiqueta' | 'fecha') => barra().querySelector<HTMLElement>(`[data-chapa-filtro="${tipo}"]`)!;
      const chipSel = (e: string) => barra().querySelector<HTMLElement>(`[data-chapa-filtro="sel-etiqueta"][data-etiqueta="${e}"]`);
      const chapaMias = () => document.querySelector('[data-negocio-chapa-mias]')?.textContent ?? null;
      const hace = (segundos: number) => Math.floor(Date.now() / 1000) - segundos;

      it('Mías + etiqueta + Hoy: la asignación personal se mantiene, los números son los de lo filtrado y quitar una condición conserva la otra (la etiqueta ya no cambia la ruta)', async () => {
        history.replaceState(null, '', '/app/accounts/1/dashboard');
        listas.mias = [
          conv(1, { labels: ['datos-minimos'], last_activity_at: hace(60) }),
          conv(2, { labels: ['datos-minimos'], last_activity_at: hace(3 * 86400) }),
          conv(3, { labels: [], last_activity_at: hace(60) }),
        ];
        listas.ia = [conv(4, { status: 'pending', labels: ['datos-minimos'], last_activity_at: hace(60) }), conv(5, { status: 'pending', labels: [], last_activity_at: hace(60) })];
        listas.todos = [...listas.mias, ...listas.ia];
        chatList();
        cargarScript();
        await esperar();
        expect(barra().previousElementSibling!.hasAttribute('data-pestanas')).withContext('la fila va bajo las pestañas').toBeTrue();
        elegir('etiqueta', 'datos-minimos');
        await esperar();
        expect(vue.push).withContext('sin cambiar de ruta').not.toHaveBeenCalled();
        expect(window.location.pathname).toBe('/app/accounts/1/dashboard');
        await hastaQue(() => chapa(TODOS) === '3' && chapaMias() === '2');
        expect(chapa(TODOS)).withContext('Todos + etiqueta').toBe('3');
        expect(chapaMias()).withContext('Mías + etiqueta').toBe('2');
        elegir('fecha', 'hoy');
        await esperar();
        expect(vue.asignada).withContext('Mías se mantiene').toBe('me');
        expect(vue.estados.length).withContext('ChatList vuelve a pedir su lista').toBeGreaterThan(0);
        await hastaQue(() => chapaMias() === '1' && chapa(TODOS) === '2');
        expect(chapaMias()).withContext('Mías + etiqueta + hoy').toBe('1');
        expect(chapa(IA)).toBe('1');
        expect(chapa(TODOS)).toBe('2');
        const numeroMias = llamadasA('assignee_type=me', 'GET').pop()!;
        const q = new URLSearchParams(numeroMias.url.split('?')[1]);
        expect(q.get('labels[]')).toBe('datos-minimos');
        // paginada y por última actividad, nunca `updated_within` (que en producción da 500 con 1 o 7 días).
        expect(q.get('sort_by')).toBe('last_activity_at_desc');
        expect(q.get('page')).toBe('1');
        expect(llamadas.some((l) => l.url.includes('updated_within'))).withContext('ninguna petición con updated_within').toBeFalse();
        expect(chipSel('datos-minimos')!.textContent).toContain('Etiqueta: datos-minimos');
        expect(chip('fecha').textContent).toContain('Actividad: hoy');
        expect(chip('fecha').title).toContain('último mensaje');
        expect(visible(chipSel('datos-minimos')!) && visible(chip('fecha'))).withContext('los dos filtros a la vista').toBeTrue();
        expect(document.getElementById('negocio-resumen-filtros')!.textContent).toContain('Mostrando: datos-minimos · actividad: hoy');
        // Quitar la etiqueta conserva la fecha.
        chipSel('datos-minimos')!.querySelector('button')!.click();
        await esperar();
        expect(window.location.pathname).toBe('/app/accounts/1/dashboard');
        expect(visible(chip('fecha'))).toBeTrue();
        expect(chipSel('datos-minimos')).toBeNull();
        await hastaQue(() => chapaMias() === '2');
        expect(chapaMias()).withContext('Mías + hoy').toBe('2');
        // Quitar la fecha conserva la etiqueta.
        elegir('etiqueta', 'datos-minimos');
        await esperar();
        chip('fecha').querySelector('button')!.click();
        await esperar();
        expect(visible(chip('fecha'))).toBeFalse();
        expect(chipSel('datos-minimos')).not.toBeNull();
        await hastaQue(() => chapa(TODOS) === '3');
        expect(chapa(TODOS)).toBe('3');
        expect(chapaMias()).withContext('con la etiqueta, la chapa de Mías sigue siendo la nuestra').toBe('2');
      });

      it('el selector «Etiqueta…» admite varias (✓ las elegidas; elegir otra vez la quita): cualquiera de ellas', async () => {
        history.replaceState(null, '', '/app/accounts/1/dashboard');
        listas.todos = [conv(1, { labels: ['datos-minimos'] }), conv(2, { labels: ['caliente'] }), conv(3)];
        chatList();
        cargarScript();
        await esperar();
        pestana(TODOS).querySelector('a')!.click();
        await esperar();
        elegir('etiqueta', 'datos-minimos');
        await esperar();
        elegir('etiqueta', 'caliente');
        await esperar();
        const sel = barra().querySelector<HTMLSelectElement>('[data-filtro="etiqueta"]')!;
        expect(Array.from(sel.options).map((o) => o.textContent)).toEqual(['Etiquetas (2)…', '✓ caliente', '✓ datos-minimos']);
        await hastaQue(() => chapa(TODOS) === '2');
        expect(chapa(TODOS)).withContext('una u otra').toBe('2');
        expect(document.getElementById('negocio-resumen-filtros')!.textContent).toContain('cualquiera de: datos-minimos, caliente');
        elegir('etiqueta', 'datos-minimos');
        await esperar();
        expect(chipSel('datos-minimos')).toBeNull();
        expect(chipSel('caliente')).not.toBeNull();
      });

      it('la fecha va en la petición de la lista nativa (XHR): solo al GET de …/conversations; las páginas siguientes, vacías; detener() lo deshace', async () => {
        const registro: string[] = [];
        const original = XMLHttpRequest.prototype.open;
        const grabar = function (this: XMLHttpRequest, ...args: unknown[]) {
          registro.push(String(args[1]));
          return (original as (...a: unknown[]) => void).apply(this, args);
        };
        XMLHttpRequest.prototype.open = grabar as typeof original;
        try {
          chatList();
          cargarScript();
          await esperar();
          const abrir = (u: string, m = 'GET') => {
            new XMLHttpRequest().open(m, u);
            return registro.pop()!;
          };
          const sinFecha = '/api/v1/accounts/1/conversations?status=open&assignee_type=me&page=1';
          expect(abrir(sinFecha)).withContext('sin fecha, tal cual').toBe(sinFecha);
          elegir('fecha', 'hoy');
          await esperar();
          const u = new URL(abrir('/api/v1/accounts/1/conversations?status=open&assignee_type=me&page=1&labels[]=caliente&updated_within=60'), window.location.origin);
          // la lista se pide paginada y por última actividad; `updated_within` no sale nunca (ni si alguien lo pone).
          expect(u.searchParams.has('updated_within')).toBeFalse();
          expect(u.searchParams.get('sort_by')).toBe('last_activity_at_desc');
          expect(u.searchParams.get('page')).toBe('1');
          expect(u.searchParams.get('labels[]')).toBe('caliente');
          expect(u.searchParams.get('assignee_type')).toBe('me');
          const u2 = new URL(abrir('/api/v1/accounts/1/conversations?status=open&assignee_type=me&page=2'), window.location.origin);
          expect(u2.searchParams.get('page')).withContext('sin haber pasado el corte, la página 2 de verdad').toBe('2');
          expect(u2.searchParams.has('updated_within')).toBeFalse();
          for (const otra of ['/api/v1/accounts/1/conversations/meta?status=open', '/api/v1/accounts/1/conversations/search?q=x', '/api/v1/accounts/1/conversations/42/messages']) {
            expect(abrir(otra)).withContext(otra).toBe(otra);
          }
          expect(abrir('/api/v1/accounts/1/conversations?status=open', 'POST')).toBe('/api/v1/accounts/1/conversations?status=open');
          g.__negocioBotonesIa!.detener();
          delete g.__negocioBotonesIa;
          expect(XMLHttpRequest.prototype.open).withContext('detener() devuelve el open de antes').toBe(grabar as typeof original);
        } finally {
          XMLHttpRequest.prototype.open = original;
        }
      });

      it('con fecha, la página se recorta en el navegador (solo las de último mensaje desde el corte) y, pasado el corte, las páginas siguientes van vacías', async () => {
        const proto = XMLHttpRequest.prototype;
        const originales = (['responseText', 'response', 'readyState'] as const).map((k) => [k, Object.getOwnPropertyDescriptor(proto, k)!] as const);
        let cuerpo = '';
        // Una respuesta ya recibida (readyState 4) con el cuerpo que se elija: sin red.
        Object.defineProperty(proto, 'responseText', { configurable: true, get: () => cuerpo });
        Object.defineProperty(proto, 'response', { configurable: true, get: () => cuerpo });
        Object.defineProperty(proto, 'readyState', { configurable: true, get: () => 4 });
        const registro: string[] = [];
        const original = proto.open;
        proto.open = function (this: XMLHttpRequest, ...args: unknown[]) {
          registro.push(String(args[1]));
          return (original as (...a: unknown[]) => void).apply(this, args);
        } as typeof original;
        try {
          chatList();
          cargarScript();
          await esperar();
          elegir('fecha', '7d');
          await esperar();
          const lista = '/api/v1/accounts/1/conversations?status=open&assignee_type=all';
          const x1 = new XMLHttpRequest();
          x1.open('GET', lista + '&page=1');
          cuerpo = JSON.stringify({ data: { meta: { all_count: 3 }, payload: [{ id: 1, last_activity_at: hace(60) }, { id: 2, last_activity_at: hace(86400) }, { id: 3, last_activity_at: hace(10 * 86400) }] } });
          expect(JSON.parse(x1.responseText).data.payload.map((c: { id: number }) => c.id)).toEqual([1, 2]);
          expect(JSON.parse(x1.response as string).data.payload.map((c: { id: number }) => c.id)).withContext('lo mismo por `response`').toEqual([1, 2]);
          const x2 = new XMLHttpRequest();
          x2.open('GET', lista + '&page=2');
          expect(new URL(registro.pop()!, window.location.origin).searchParams.get('page')).withContext('ya pasó el corte: el scroll termina').toBe('999999');
          // Otra lista (otra pestaña) no hereda el fin; una página 1 empieza de nuevo.
          const otra = new XMLHttpRequest();
          otra.open('GET', '/api/v1/accounts/1/conversations?status=pending&assignee_type=all&page=2');
          expect(new URL(registro.pop()!, window.location.origin).searchParams.get('page')).toBe('2');
          // Sin fecha, la respuesta no se toca.
          chip('fecha').querySelector('button')!.click();
          await esperar();
          const x3 = new XMLHttpRequest();
          x3.open('GET', lista + '&page=1');
          expect(JSON.parse(x3.responseText).data.payload.length).toBe(3);
          // Como la prueba del XHR de arriba: detener() devuelve el open de antes, y aquí se pone el de verdad.
          g.__negocioBotonesIa!.detener();
          delete g.__negocioBotonesIa;
        } finally {
          proto.open = original;
          for (const [k, d] of originales) Object.defineProperty(proto, k, d);
        }
      });

      it('los números con fecha se cuentan por páginas hasta el corte; más de 4 páginas se pinta «100+»', async () => {
        history.replaceState(null, '', '/app/accounts/1/dashboard');
        listas.todos = Array.from({ length: 130 }, (_, i) => conv(100 + i, { status: 'open', last_activity_at: hace(60 + i) }));
        listas.ia = [conv(1, { status: 'pending', last_activity_at: hace(60) }), conv(2, { status: 'pending', last_activity_at: hace(20 * 86400) })];
        chatList();
        cargarScript();
        await esperar();
        elegir('fecha', '7d');
        await esperar();
        expect(chapa(IA)).toBe('1');
        expect(chapa(TODOS)).toBe('100+');
        expect(llamadas.some((l) => l.url.includes('updated_within'))).toBeFalse();
      });

      it('con una etiqueta, «Pendiente asignación inicial» queda desactivada y lo explica (no sería exacto); estando en ella, la etiqueta no se puede elegir', async () => {
        history.replaceState(null, '', '/app/accounts/1/label/caliente');
        chatList();
        cargarScript();
        await esperar();
        expect(pestana(ESPERA).getAttribute('data-desactivada')).toBe('1');
        expect(pestana(ESPERA).querySelector('a')!.title).toContain('Quita esa etiqueta para verla');
        expect(chapa(ESPERA)).toBe('—');
        pestana(ESPERA).querySelector('a')!.click();
        await esperar();
        expect(vue.push).not.toHaveBeenCalled();
        expect(pestana(ESPERA).getAttribute('data-activa')).toBe('0');
        chip('etiqueta').querySelector('button')!.click();
        await esperar();
        expect(pestana(ESPERA).hasAttribute('data-desactivada')).toBeFalse();
        pestana(ESPERA).querySelector('a')!.click();
        await esperar();
        expect(window.location.pathname).toBe('/app/accounts/1/unattended/conversations');
        // estando en ella, «Etiqueta…» sí se puede usar (va en la petición, no en la ruta).
        const sel = barra().querySelector<HTMLSelectElement>('[data-filtro="etiqueta"]')!;
        expect(sel.disabled).toBeFalse();
      });

      it('al volver de «Pendiente asignación inicial» se vuelve a la ÚLTIMA lista (si se quitó la etiqueta, sin ella; medido en vivo)', async () => {
        history.replaceState(null, '', '/app/accounts/1/label/caliente');
        chatList();
        cargarScript();
        await esperar();
        pestana(TODOS).querySelector('a')!.click();
        await esperar();
        chip('etiqueta').querySelector('button')!.click();
        await esperar();
        expect(window.location.pathname).toBe('/app/accounts/1/dashboard');
        pestana(ESPERA).querySelector('a')!.click();
        await esperar();
        expect(window.location.pathname).toBe('/app/accounts/1/unattended/conversations');
        nativaA('Mías').click();
        await esperar();
        expect(window.location.pathname).toBe('/app/accounts/1/dashboard');
      });

      it('con «La lleva la IA» activa, agregar una etiqueta (desde la fila o desde el menú) no la suelta ni devuelve a todas', async () => {
        history.replaceState(null, '', '/app/accounts/1/dashboard');
        chatList();
        cargarScript();
        await esperar();
        pestana(IA).querySelector('a')!.click();
        await esperar();
        elegir('etiqueta', 'caliente');
        await esperar();
        expect(window.location.pathname).withContext('la etiqueta va en la petición').toBe('/app/accounts/1/dashboard');
        expect(chipSel('caliente')).not.toBeNull();
        expect(pestana(IA).getAttribute('data-activa')).toBe('1');
        expect(vue.estado).toBe('pending');
        expect(vue.asignada).toBe('all');
        history.pushState(null, '', '/app/accounts/1/label/datos-minimos'); // una etiqueta del menú de Chatwoot
        despertar();
        await esperar();
        expect(pestana(IA).getAttribute('data-activa')).toBe('1');
        expect(vue.estado).toBe('pending');
      });
    });

    for (const oculta of ['unassigned', 'all'] as const) {
      it(`si la nativa activa es una oculta (${oculta}, p. ej. con Alt+N) pasa a Mías, una sola vez`, async () => {
        chatList(oculta);
        const mias = jasmine.createSpy('Mías');
        const otra = jasmine.createSpy('otra');
        nativaA('Mías').addEventListener('click', mias);
        nativaA(oculta === 'all' ? 'Sin asignar' : 'Todos').addEventListener('click', otra);
        cargarScript();
        await esperar();
        despertar();
        await esperar();
        expect(mias).toHaveBeenCalledTimes(1);
        expect(otra).not.toHaveBeenCalled();
      });
    }

    it('sin la forma de v4.17.1 (los <li> sin <a>) no pone nada, no pide nada y lo dice en console.debug', async () => {
      const depurar = spyOn(console, 'debug');
      chatList('me', 340, false);
      cargarScript();
      await esperar();
      expect(pestana(ESPERA)).toBeNull();
      expect(llamadasA('/conversations/meta')).toEqual([]);
      expect(contenedor.querySelector('[data-negocio-nativa]')).toBeNull();
      expect(depurar.calls.allArgs().some((a) => String(a[0]).includes('no tienen la forma de v4.17.1'))).toBeTrue();
    });

    it('detener() lo deshace: sin pestañas propias, «Sin asignar» a la vista y la lista en «Abiertas»', async () => {
      chatList();
      cargarScript();
      await esperar();
      pestana(IA).querySelector('a')!.click();
      await esperar();
      expect(vue.estado).toBe('pending');
      g.__negocioBotonesIa!.detener();
      delete g.__negocioBotonesIa;
      expect(pestana(IA)).toBeNull();
      expect(vue.estado).toBe('open');
      expect(visible(nativaA('Sin asignar').parentElement)).toBeTrue();
      expect(visible(listaNativa())).toBeTrue();
      expect(contenedor.querySelector('[data-negocio-nativa], [data-negocio-pestanas], [data-negocio-pestana]')).toBeNull();
    });
  });

  describe('la conversación: actividad de temperatura oculta y la ficha abierta', () => {
    function burbuja(id: number, texto: string): string {
      return `<div id="message${id}" class="flex w-full mb-2 message-bubble-container" data-message-id="${id}"><div>` +
        `<div class="px-3 py-1" data-bubble-name="activity"><span title="${texto}">${texto}</span></div></div></div>`;
    }

    it('oculta solo las actividades de una cuenta «Sistema · …» que ponen o quitan temperatura', async () => {
      montar(
        '<div data-mensajes>' +
          burbuja(1, 'Sistema · CRM administración (no borrar) agregó caliente') +
          burbuja(2, 'Sistema · CRM administración (no borrar) eliminó a tibio, frio') +
          burbuja(3, 'Asesora [EJEMPLO] agregó caliente') +
          burbuja(4, 'Sistema · CRM administración (no borrar) agregó capi_ok') +
          burbuja(5, 'Conversación resuelta por Asesora [EJEMPLO]') +
          '</div>',
      );
      cargarScript();
      await esperar();
      const vista = (id: number) => visible(document.getElementById(`message${id}`));
      expect([1, 2, 3, 4, 5].map(vista)).toEqual([false, false, true, true, true]);
    });

    it('fila 25: al abrir una conversación con el panel cerrado, lo abre una vez; si la asesora lo cierra, se queda cerrado; en la siguiente, otra vez', async () => {
      spyOnProperty(window, 'innerWidth').and.returnValue(1280);
      montar('<div class="absolute top-24"><button type="button" class="!rounded-full" data-panel><span class="i-ph-user-bold flex-shrink-0"></span></button></div>');
      const boton = contenedor.querySelector<HTMLButtonElement>('[data-panel]')!;
      let clics = 0;
      boton.addEventListener('click', () => { clics++; boton.classList.add('bg-n-alpha-2'); });
      cargarScript();
      await esperar();
      expect(clics).toBe(1);
      expect(boton.hasAttribute('data-negocio-boton-ficha')).toBeTrue();
      expect(boton.getAttribute('aria-label')).toBe('Ficha del cliente');
      expect(getComputedStyle(boton, '::after').content).toBe('"Ficha"');
      // La asesora lo cierra (la X del panel): no se vuelve a abrir en esta conversación.
      boton.classList.remove('bg-n-alpha-2');
      contenedor.appendChild(document.createElement('i'));
      await esperar();
      expect(clics).toBe(1);
      // Otra conversación: abierta por defecto otra vez.
      history.pushState(null, '', '/app/accounts/1/conversations/43');
      contenedor.appendChild(document.createElement('i'));
      await esperar();
      expect(clics).toBe(2);
    });

    it('si el negocio eligió en el CRM que la ficha no se abra sola, no la abre (el botón sigue a la vista)', async () => {
      spyOnProperty(window, 'innerWidth').and.returnValue(1280);
      servidor.bandeja = { orden: 'last_activity_at_desc', fichaAbierta: false, carpetas: 'apagado' };
      montar('<div><button type="button" data-panel><span class="i-ph-user-bold"></span></button></div>');
      const boton = contenedor.querySelector<HTMLButtonElement>('[data-panel]')!;
      const clic = spyOn(boton, 'click').and.callThrough();
      cargarScript();
      await hastaQue(() => llamadasA('/interruptores').length > 0);
      await esperar();
      history.pushState(null, '', '/app/accounts/1/conversations/45');
      contenedor.appendChild(document.createElement('i'));
      await esperar();
      expect(clic).not.toHaveBeenCalled();
      expect(boton.hasAttribute('data-negocio-boton-ficha')).toBeTrue();
    });

    it('fila 25: con el panel ya abierto no lo toca; en pantalla pequeña (< 768 px) no lo abre', async () => {
      const ancho = spyOnProperty(window, 'innerWidth').and.returnValue(1280);
      montar('<div><button type="button" class="bg-n-alpha-2" data-panel><span class="i-ph-user-bold"></span></button></div>');
      const boton = contenedor.querySelector<HTMLButtonElement>('[data-panel]')!;
      const clic = spyOn(boton, 'click').and.callThrough();
      cargarScript();
      await esperar();
      expect(clic).not.toHaveBeenCalled();
      expect(boton.getAttribute('data-abierta')).toBe('1');
      ancho.and.returnValue(500);
      boton.classList.remove('bg-n-alpha-2');
      history.pushState(null, '', '/app/accounts/1/conversations/44');
      contenedor.appendChild(document.createElement('i'));
      await esperar();
      expect(clic).not.toHaveBeenCalled();
    });
  });

  describe('QA  (#35/#36): una petición idéntica en vuelo no sale dos veces', () => {
    it('la lista: la segunda espera a la primera y recibe su respuesta (estado, texto y eventos); los datos de la cuenta se reusan un rato', async () => {
      const proto = XMLHttpRequest.prototype;
      const sendOriginal = proto.send;
      const enviadas: string[] = [];
      // Un servidor de mentira debajo del script: responde 200 con el cuerpo de la URL, cuando la prueba lo suelta.
      const pendientes: (() => void)[] = [];
      let ultimaUrl = '';
      const openOriginal = proto.open;
      proto.open = function (this: XMLHttpRequest & { __url?: string }, ...args: unknown[]) {
        this.__url = String(args[1]);
        ultimaUrl = this.__url;
        return (openOriginal as (...a: unknown[]) => void).apply(this, args);
      } as typeof openOriginal;
      proto.send = function (this: XMLHttpRequest & { __url?: string }) {
        const x = this;
        enviadas.push(x.__url!);
        pendientes.push(() => {
          const fijo = (k: string, v: unknown) => Object.defineProperty(x, k, { configurable: true, get: () => v });
          fijo('readyState', 4);
          fijo('status', 200);
          fijo('statusText', 'OK');
          fijo('responseText', JSON.stringify({ url: x.__url }));
          fijo('response', JSON.stringify({ url: x.__url }));
          x.getAllResponseHeaders = () => 'content-type: application/json\r\n';
          ['readystatechange', 'load', 'loadend'].forEach((t) => x.dispatchEvent(new Event(t)));
        });
      };
      const falso = proto.send;
      try {
        cargarScript();
        await esperar();
        const lista = '/api/v1/accounts/1/conversations?inbox_id=6&status=all&assignee_type=all&page=1';
        const pedir = (url: string) => {
          const x = new XMLHttpRequest();
          const fin = jasmine.createSpy('onloadend');
          x.onloadend = fin;
          x.open('GET', url);
          x.send();
          return { x, fin };
        };
        const a = pedir(lista);
        const b = pedir(lista);
        expect(enviadas.filter((u) => u.includes('/conversations?')).length).withContext('la segunda no sale').toBe(1);
        pendientes.splice(0).forEach((f) => f());
        expect(a.fin).toHaveBeenCalledTimes(1);
        expect(b.fin).withContext('la que esperaba termina con la respuesta de la primera').toHaveBeenCalledTimes(1);
        expect(b.x.status).toBe(200);
        expect(b.x.readyState).toBe(4);
        expect(JSON.parse(b.x.responseText).url).toContain('/conversations?inbox_id=6');
        expect(b.x.getResponseHeader('content-type')).toBe('application/json');
        // Ya terminada, la lista se pide de verdad otra vez (solo se junta lo que está en vuelo).
        pedir(lista);
        expect(enviadas.filter((u) => u.includes('/conversations?')).length).toBe(2);
        pendientes.splice(0).forEach((f) => f());
        // Los datos de la cuenta (integraciones, apps del panel, atributos): una vez, y se reusan durante 30 s.
        pedir('/api/v1/accounts/1/integrations/apps');
        pendientes.splice(0).forEach((f) => f());
        const c = pedir('/api/v1/accounts/1/integrations/apps');
        await esperar(20);
        expect(enviadas.filter((u) => u.endsWith('/integrations/apps')).length).toBe(1);
        expect(c.fin).toHaveBeenCalledTimes(1);
        expect(c.x.status).toBe(200);
        // Lo demás, tal cual (aquí, un mensaje de una conversación).
        pedir('/api/v1/accounts/1/conversations/42/messages');
        pedir('/api/v1/accounts/1/conversations/42/messages');
        expect(enviadas.filter((u) => u.endsWith('/messages')).length).toBe(2);
        expect(ultimaUrl).toContain('/messages');
        g.__negocioBotonesIa?.detener();
        delete g.__negocioBotonesIa;
        expect(proto.send).withContext('detener() devuelve el send de antes').toBe(falso);
      } finally {
        proto.send = sendOriginal;
        proto.open = openOriginal;
      }
    });
  });

  describe('«las horas» de la lista (fechas-de-la-lista.js, portado de abogados)', () => {
    let codigoFechas = '';
    beforeAll(async () => {
      codigoFechas = await (await fetchReal('/chatwoot/fechas-de-la-lista.js')).text();
    });

    /** La tarjeta de ConversationCard.vue + TimeAgo.vue (v4.17.1, línea 117). */
    function tarjetaHora(texto: string): string {
      return (
        '<div class="absolute flex flex-col right-3 top-8"><span class="ml-auto font-normal leading-4 text-xxs">' +
        `<div class="ml-auto leading-4 text-xxs text-n-slate-10 hover:text-n-slate-11"><span>${texto}</span></div></span></div>`
      );
    }
    function cargarFechas(): void {
      const s = document.createElement('script');
      s.textContent = codigoFechas;
      document.head.appendChild(s);
      s.remove();
    }
    const renglones = (i = 0) => Array.from(contenedor.querySelectorAll('[data-negocio-fechas]')[i].querySelectorAll('span')).map((x) => x.textContent);

    it('«2h • 7m» pasa a dos renglones: último mensaje y creada; el de Chatwoot se esconde', async () => {
      montar(tarjetaHora('2h • 7m'));
      cargarFechas();
      await esperar();
      expect(renglones()).toEqual(['Último mensaje hace 7 min', 'Creada hace 2 h']);
      expect(contenedor.querySelector<HTMLElement>('.text-xxs > span:first-child')!.style.display).toBe('none');
      expect(contenedor.querySelector<HTMLElement>('[data-negocio-fechas]')!.style.fontSize).toBe('8px');
    });

    it('QA  (#33): en la lista a lo ancho, la columna fija de la hora toma el ancho del texto (no tapa las etiquetas)', async () => {
      montar(
        '<div class="flex items-center justify-end gap-1.5 flex-shrink-0"><div class="min-w-0 w-full"><div data-labels-container=""><div data-label="">frio</div></div></div>' +
        '<div class="flex-shrink-0 w-[4.375rem] text-end"><div class="ml-auto leading-4 text-xxs text-n-slate-10"><span>6d • 4m</span></div></div></div>',
      );
      cargarFechas();
      await esperar();
      expect(renglones()).toEqual(['Último mensaje hace 4 min', 'Creada hace 6 días']);
      const columna = contenedor.querySelector<HTMLElement>('.w-\\[4\\.375rem\\]')!;
      expect(columna.style.width).toBe('auto');
      expect(contenedor.querySelector<HTMLElement>('[data-negocio-fechas]')!.style.fontSize).toBe('0.625rem');
    });

    it('días, meses, años, singular, «now» y el espacio de «about 2 hours ago»', async () => {
      montar(tarjetaHora('30d • 1d') + tarjetaHora('1y • 2mo') + tarjetaHora('now • now') + tarjetaHora(' 2h •  1m'));
      cargarFechas();
      await esperar();
      expect(renglones(0)).toEqual(['Último mensaje hace 1 día', 'Creada hace 30 días']);
      expect(renglones(1)).toEqual(['Último mensaje hace 2 meses', 'Creada hace 1 año']);
      expect(renglones(2)).toEqual(['Último mensaje ahora mismo', 'Creada ahora mismo']);
      expect(renglones(3)).toEqual(['Último mensaje hace 1 min', 'Creada hace 2 h']);
    });

    it('cuando Chatwoot actualiza el minuto, el nuestro lo sigue (sin duplicarse)', async () => {
      montar(tarjetaHora('2h • 7m'));
      cargarFechas();
      await esperar();
      contenedor.querySelector('.text-xxs > span:first-child')!.firstChild!.nodeValue = '2h • 8m';
      await esperar();
      expect(renglones()).toEqual(['Último mensaje hace 8 min', 'Creada hace 2 h']);
      expect(contenedor.querySelectorAll('[data-negocio-fechas]').length).toBe(1);
    });

    it('lo que no tiene la forma de la fecha no se toca', async () => {
      montar('<div class="text-xxs"><span>Ventas</span></div>');
      cargarFechas();
      await esperar();
      expect(contenedor.querySelector('[data-negocio-fechas]')).toBeNull();
      expect(contenedor.querySelector<HTMLElement>('.text-xxs > span')!.style.display).toBe('');
    });
  });

  describe('cargador.js (el único en DASHBOARD_SCRIPTS)', () => {
    it('carga botones-ia.js y fechas-de-la-lista.js de su mismo origen, con su ?v=, una sola vez', async () => {
      const codigoCargador = await (await fetchReal('/chatwoot/cargador.js')).text();
      const cargar = () => {
        g.__negocioCargadorChatwootSrc = `${window.location.origin}/chatwoot/cargador.js?v=prueba1`;
        const s = document.createElement('script');
        s.textContent = codigoCargador;
        document.head.appendChild(s);
        s.remove();
      };
      cargar();
      // QA (#37): primero lo que hace falta para arrancar y, como la página está en una conversación, lo de
      // la conversación; el resto, cuando el navegador queda libre.
      const nombres = () => Array.from(document.querySelectorAll<HTMLScriptElement>('script[data-negocio-chatwoot]')).map((t) => t.getAttribute('data-negocio-chatwoot'));
      expect(nombres().slice(0, 6)).toEqual(['funciones-nativas', 'botones-ia', 'fechas-de-la-lista', 'ficha-contacto', 'audio-guardia', 'textos-chatwoot']);
      await esperar(400);
      // Las etiquetas cargan en paralelo y su tiempo depende de la máquina: se espera a que estén (hasta 5 s), no un tiempo fijo.
      for (let i = 0; i < 50 && !(g.__negocioBotonesIa && g.__negocioFechasLista && nombres().length === 9); i++) await esperar(100);
      const tags = Array.from(document.querySelectorAll<HTMLScriptElement>('script[data-negocio-chatwoot]'));
      // `pipeline` (otro frente) puede no existir todavía: su 404 no impide los demás.
      expect(nombres().sort()).toEqual(['audio-guardia', 'botones-ia', 'fechas-de-la-lista', 'ficha-contacto', 'funciones-nativas', 'numeros-oficiales', 'numeros-qr', 'pipeline', 'textos-chatwoot']);
      expect(tags.every((t) => t.async)).withContext('ninguno frena la página').toBeTrue();
      expect(tags[1].src).toBe(`${window.location.origin}/chatwoot/botones-ia.js?v=prueba1`);
      expect(g.__negocioBotonesIa).toBeDefined();
      expect(g.__negocioFechasLista).toBeDefined();
      // «se abrió el panel», con la sesión de Chatwoot y la marca aleatoria del dispositivo (guardada en este navegador).
      const panel = llamadas.filter((l) => l.metodo === 'POST' && l.url.endsWith('/api/chatwoot-botones/traza/panel'));
      expect(panel.length).toBe(1);
      expect(panel[0].cabeceras['X-Cw-Client']).toBe('cli-ejemplo');
      expect(panel[0].cabeceras['X-Dispositivo']).toBe(localStorage.getItem('negocio.dispositivo')!);
      delete g.__negocioCargadorChatwoot;
      cargar();
      await esperar();
      expect(document.querySelectorAll('script[data-negocio-chatwoot]').length).withContext('no duplica').toBe(9);
      expect(g.__negocioFichaContacto).toBeDefined();
      expect(g.__negocioAudioGuardia).toBeDefined();
      expect(g.__negocioNumerosQr).toBeDefined();
      // quien mira es asesora (agent) de la cuenta: «Números por QR» le pregunta al CRM, que decide con el
      // permiso «Conexiones» (un solo dueño); solo lee, nunca cambia nada (numeros-qr.spec.ts cubre el {activo:false}).
      const alCrm = (parte: string) => llamadas.filter((l) => l.url.includes(`/api/chatwoot-botones/${parte}`));
      expect(alCrm('numeros-qr').length).withContext('una asesora le pregunta al CRM').toBeGreaterThan(0);
      expect(alCrm('numeros-qr').every((l) => l.metodo === 'GET')).withContext('solo lee').toBeTrue();
      // «Números oficiales (API de Meta)», igual (numeros-oficiales.spec.ts).
      expect((g as unknown as { __negocioNumerosOficiales?: unknown }).__negocioNumerosOficiales).toBeDefined();
      expect(alCrm('numeros-oficiales').length).withContext('una asesora le pregunta al CRM').toBeGreaterThan(0);
      expect(alCrm('numeros-oficiales').every((l) => l.metodo === 'GET')).withContext('solo lee').toBeTrue();
      (g as unknown as { __negocioNumerosOficiales?: { detener(): void } }).__negocioNumerosOficiales?.detener();
      delete (g as unknown as { __negocioNumerosOficiales?: unknown }).__negocioNumerosOficiales;
      // pipeline.js, vivo, quitaba «#negocio-pipeline-menu» del menú imitado de otra prueba (funciones-nativas.spec.ts) según
      // el orden aleatorio de Jasmine: fallo intermitente medido (2 de 3 corridas). No queda vivo.
      (g as unknown as { __negocioPipeline?: { detener(): void } }).__negocioPipeline?.detener();
      delete (g as unknown as { __negocioPipeline?: unknown }).__negocioPipeline;
      // a una asesora tampoco se le pregunta si es técnica; y no queda vivo para las demás pruebas.
      expect(g.__negocioFuncionesNativas).toBeDefined();
      expect(llamadas.some((l) => l.url.includes('/api/chatwoot-botones/funciones-nativas'))).withContext('una asesora no llama al CRM').toBeFalse();
      g.__negocioFuncionesNativas?.detener();
      delete g.__negocioFuncionesNativas;
    });
  });
});
