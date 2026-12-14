/**
 * `public/chatwoot/funciones-nativas.js` en un navegador real (Karma, ChromeHeadless), sobre el DOM
 * de Chatwoot v4.17.1 imitado (Sidebar.vue, settings/inbox/Index.vue y Settings.vue, ContactPanel.vue, Editor.vue y la
 * barra Ctrl+K; las líneas están en la cabecera del script).
 *
 * Lo que se fija (cada regla, una prueba que falla si se quita):
 * - a un administrador que NO es técnico se le ocultan Bots, Automatización, Macros, Integraciones y Captain (menú
 *   abierto y plegado) y «Añadir bandeja»; a un técnico, no; a una asesora tampoco se le enseñan y no se pregunta al CRM;
 *   si el CRM falla, todo oculto;
 * - una URL directa a Bots, Macros, Automatización, Integraciones (y Aplicaciones del panel), Captain, el asistente de
 *   bandejas nuevas o la pestaña «Configuración del bot» lleva a la lista de conversaciones con el aviso; a un técnico no;
 *   las entradas existentes, sus miembros y su horario siguen abiertos;
 * - dentro de una entrada se oculta la pestaña «Configuración del bot» y se quedan las demás;
 * - en la conversación se oculta la sección «Macros», y el selector «#» de macros se oculta, se cierra (Escape) y no deja
 *   pasar Intro; la barra Ctrl+K pierde los comandos de macros y de lo que no está en el plan;
 * - no toca lo nuestro: Pipeline, «Números por QR» e «IA de WhatsApp» siguen a la vista;
 * - `detener()` lo deja todo como estaba.
 * Ninguna prueba sale a la red: `fetch` es un doble. Datos inventados ([EJEMPLO], .invalid).
 */

// Módulo propio (sin esto, sus constantes chocarían con las de las otras pruebas en el ámbito global).
export {};

interface Global {
  __negocioFuncionesNativas?: { detener(): void; estado(): string; rutaBloqueada(r: string): boolean };
  __negocioFuncionesNativasSrc?: string;
}

const g = window as unknown as Global;
const fetchReal = window.fetch.bind(window);
const esperar = (ms = 80) => new Promise<void>((r) => setTimeout(r, ms));

const SRC = 'https://crm.ejemplo.invalid/chatwoot/funciones-nativas.js';
const API = 'https://crm.ejemplo.invalid/api/chatwoot-botones/funciones-nativas';
const SESION = { 'access-token': 'tok-sesion-ejemplo', client: 'cli-ejemplo', uid: 'admin@ejemplo.invalid', 'token-type': 'Bearer' };
const AVISO = 'Esta función no está habilitada en su plan';

let codigo = '';
let rutaOriginal = '';
let contenedor: HTMLElement;
let llamadas: string[] = [];
let servidor: { rol: string; tecnico: boolean; crmStatus: number };

function conSesion(): void {
  document.cookie = `cw_d_session_info=${encodeURIComponent(JSON.stringify(SESION))}; path=/`;
}
function sinSesion(): void {
  document.cookie = 'cw_d_session_info=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
}

function responder(entrada: RequestInfo | URL): Response {
  const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
  llamadas.push(url);
  const json = (datos: unknown, status = 200) => new Response(JSON.stringify(datos), { status, headers: { 'Content-Type': 'application/json' } });
  if (url === '/api/v1/profile') return json({ id: 22, accounts: [{ id: 1, role: servidor.rol }] });
  if (url === API) return servidor.crmStatus === 200 ? json({ tecnico: servidor.tecnico }) : json({ mensaje: 'caído' }, servidor.crmStatus);
  return json({}, 404);
}

/** El menú de Chatwoot (Sidebar.vue) con lo nuestro (Pipeline, «IA de WhatsApp», «Números por QR»). */
function menu(): string {
  const hoja = (nombre: string, ruta: string) => `<li name="${nombre}"><a href="/app/accounts/1/${ruta}">${nombre}</a></li>`;
  return (
    '<aside><nav><ul>' +
    '<li><a name="Conversation" href="/app/accounts/1/dashboard">Conversaciones</a></li>' +
    '<li data-grupo="captain"><div name="Captain">Captain</div><ul><li name="Overview"><a href="/app/accounts/1/captain/1/overview">Resumen</a></li></ul></li>' +
    '<li data-grupo="campanas"><div name="Campaigns">Campañas</div><ul><li name="WhatsApp"><a href="/app/accounts/1/campaigns/whatsapp">WhatsApp</a></li></ul></li>' +
    '<li id="negocio-pipeline-menu"><a href="#">Pipeline</a></li>' +
    '<li id="negocio-ia-general"><a href="#">IA de WhatsApp</a></li>' +
    '<li id="negocio-numeros-qr"><a href="#">Números por QR</a></li>' +
    '<li data-grupo="settings"><div name="Settings">Ajustes</div><ul>' +
    hoja('Settings Agents', 'settings/agents/list') +
    hoja('Settings Inboxes', 'settings/inboxes/list') +
    hoja('Settings Automation', 'settings/automation/list') +
    hoja('Settings Agent Bots', 'settings/agent-bots') +
    hoja('Settings Macros', 'settings/macros') +
    hoja('Settings Canned Responses', 'settings/canned-response/list') +
    hoja('Settings Integrations', 'settings/integrations') +
    '</ul></li>' +
    // Menú plegado: el icono del grupo Captain (li > div > button > span.i-woot-captain).
    '<li data-plegado="captain"><div><button><span class="i-woot-captain"></span></button></div></li>' +
    // Menú plegado: el icono del grupo Campañas (megáfono).
    '<li data-plegado="campanas"><div><button><span class="i-lucide-megaphone"></span></button></div></li>' +
    '</ul></nav></aside>' +
    // Popover del menú plegado (SidebarCollapsedPopover, `.fixed`).
    '<div class="fixed" data-popover><ul>' +
    '<li data-pop="macros"><a href="/app/accounts/1/settings/macros">Macros</a></li>' +
    '<li data-pop="agentes"><a href="/app/accounts/1/settings/agents/list">Agentes</a></li>' +
    '</ul></div>' +
    // settings/inbox/Index.vue: «Añadir bandeja» y una entrada existente.
    '<section data-bandejas><a data-nueva href="/app/accounts/1/settings/inboxes/new"><button>Añadir bandeja de entrada</button></a>' +
    '<a data-editar href="/app/accounts/1/settings/inboxes/4"><button>Ajustes</button></a></section>'
  );
}

/** settings/inbox/Settings.vue: las pestañas (ui/Tabs/TabsItem.vue: li > a con el título). */
function pestanasDeEntrada(): string {
  const p = (t: string) => `<li><a>${t}</a></li>`;
  return '<ul data-pestanas>' + p('Ajustes') + p('Colaboradores') + p('Horario comercial') + p('Configuración del bot') + '</ul>';
}

/** ContactPanel.vue: secciones (AccordionItem: div > button.drag-handle h5). */
function panelDeConversacion(): string {
  const s = (t: string) => `<div class="text-sm" data-seccion="${t}"><button class="drag-handle"><div><h5>${t}</h5></div></button></div>`;
  return '<div data-panel>' + s('Acciones de conversación') + s('Macros') + s('Conversaciones anteriores') + '</div>';
}

/** Editor.vue + CaretAnchoredPicker.vue: el selector «#» de macros (teletransportado al body). */
function selectorDeMacros(): HTMLElement {
  const d = document.createElement('div');
  d.setAttribute('data-popover-content', '');
  d.className = 'fixed z-[9999]';
  d.innerHTML = '<input placeholder="Search macros"><ul><li>IA: apagar en este chat</li></ul>';
  contenedor.appendChild(d);
  return d;
}

function cargarScript(): void {
  g.__negocioFuncionesNativasSrc = SRC;
  const s = document.createElement('script');
  s.textContent = codigo;
  document.head.appendChild(s);
  s.remove();
}

const oculto = (sel: string) => {
  const el = contenedor.querySelector<HTMLElement>(sel);
  if (!el) throw new Error(`no está: ${sel}`);
  return getComputedStyle(el).display === 'none';
};
const NATIVAS_FUERA = ['li[name="Settings Agent Bots"]', 'li[name="Settings Automation"]', 'li[name="Settings Macros"]', 'li[name="Settings Integrations"]', 'li[data-grupo="captain"]', 'li[data-plegado="captain"]', 'li[data-grupo="campanas"]', 'li[data-plegado="campanas"]', 'li[data-pop="macros"]', 'a[data-nueva]'];
const NATIVAS_QUE_SIGUEN = ['li[name="Settings Agents"]', 'li[name="Settings Inboxes"]', 'li[name="Settings Canned Responses"]', 'li[data-grupo="settings"]', 'li[data-pop="agentes"]', 'a[data-editar]'];
const LO_NUESTRO = ['#negocio-pipeline-menu', '#negocio-ia-general', '#negocio-numeros-qr'];

async function cargarEn(ruta: string, ms = 120): Promise<void> {
  history.pushState(null, '', ruta);
  cargarScript();
  await esperar(ms);
  // en la suite completa, con el navegador recién abierto, 120 ms no siempre bastan para que el script
  // termine de preguntar (quedaba «pendiente»). Se espera a que salga de «pendiente», hasta 2 s más; no cambia qué se mide.
  for (let i = 0; i < 40 && g.__negocioFuncionesNativas?.estado?.() === 'pendiente'; i++) await esperar(50);
}

describe('funciones-nativas.js (lo que no está en el contrato, fuera de la vista)', () => {
  beforeAll(async () => {
    const r = await fetchReal('/chatwoot/funciones-nativas.js');
    expect(r.ok).withContext('el script se sirve desde public/').toBeTrue();
    codigo = await r.text();
    rutaOriginal = window.location.pathname + window.location.search;
  });

  beforeEach(() => {
    // Lo que pudo dejar vivo la prueba de cargador.js (botones-ia.spec.ts), con otro SRC.
    g.__negocioFuncionesNativas?.detener();
    delete g.__negocioFuncionesNativas;
    llamadas = [];
    servidor = { rol: 'administrator', tecnico: false, crmStatus: 200 };
    contenedor = document.createElement('div');
    contenedor.setAttribute('data-prueba-funciones-nativas', '');
    document.body.appendChild(contenedor);
    contenedor.innerHTML = menu();
    conSesion();
    spyOn(window, 'fetch').and.callFake((e: RequestInfo | URL) => Promise.resolve(responder(e)));
  });

  afterEach(() => {
    g.__negocioFuncionesNativas?.detener();
    delete g.__negocioFuncionesNativas;
    delete g.__negocioFuncionesNativasSrc;
    document.querySelectorAll('ninja-keys').forEach((n) => n.remove());
    contenedor.remove();
    sinSesion();
    history.replaceState(null, '', rutaOriginal);
  });

  describe('quién lo ve', () => {
    it('administrador que NO es técnico (22): Bots, Automatización, Macros, Integraciones, Captain y «Añadir bandeja» ocultos', async () => {
      await cargarEn('/app/accounts/1/dashboard');
      expect(llamadas).toContain(API);
      expect(g.__negocioFuncionesNativas!.estado()).toBe('no');
      for (const sel of NATIVAS_FUERA) expect(oculto(sel)).withContext(sel).toBeTrue();
      for (const sel of NATIVAS_QUE_SIGUEN) expect(oculto(sel)).withContext(sel).toBeFalse();
    });

    it('técnico (en CRM_CHATWOOT_TECNICOS): lo ve todo', async () => {
      servidor.tecnico = true;
      await cargarEn('/app/accounts/1/dashboard');
      expect(g.__negocioFuncionesNativas!.estado()).toBe('tecnico');
      expect(document.documentElement.getAttribute('data-negocio-tecnico')).toBe('1');
      for (const sel of [...NATIVAS_FUERA, ...NATIVAS_QUE_SIGUEN]) expect(oculto(sel)).withContext(sel).toBeFalse();
    });

    it('una asesora (agent): oculto y NO se pregunta al CRM', async () => {
      servidor.rol = 'agent';
      await cargarEn('/app/accounts/1/dashboard');
      expect(llamadas).toEqual(['/api/v1/profile']);
      for (const sel of NATIVAS_FUERA) expect(oculto(sel)).withContext(sel).toBeTrue();
    });

    it('si el CRM falla (502), todo oculto (falla cerrado)', async () => {
      servidor.crmStatus = 502;
      await cargarEn('/app/accounts/1/dashboard');
      expect(g.__negocioFuncionesNativas!.estado()).toBe('no');
      for (const sel of NATIVAS_FUERA) expect(oculto(sel)).withContext(sel).toBeTrue();
    });

    it('no toca lo nuestro: Pipeline, «IA de WhatsApp» y «Números por QR» siguen a la vista (técnico o no)', async () => {
      await cargarEn('/app/accounts/1/dashboard');
      for (const sel of LO_NUESTRO) expect(oculto(sel)).withContext(sel).toBeFalse();
      g.__negocioFuncionesNativas!.detener();
      delete g.__negocioFuncionesNativas;
      servidor.tecnico = true;
      await cargarEn('/app/accounts/1/dashboard');
      for (const sel of LO_NUESTRO) expect(oculto(sel)).withContext(sel).toBeFalse();
    });
  });

  describe('URL directa', () => {
    const casos: [string, string][] = [
      ['Bots', '/app/accounts/1/settings/agent-bots'],
      ['Macros', '/app/accounts/1/settings/macros/new'],
      ['Automatización', '/app/accounts/1/settings/automation/list'],
      ['Integraciones', '/app/accounts/1/settings/integrations'],
      ['Aplicaciones del panel', '/app/accounts/1/settings/integrations/dashboard_apps'],
      ['Captain', '/app/accounts/1/captain/1/overview'],
      ['Campañas de Chatwoot (WhatsApp)', '/app/accounts/1/campaigns/whatsapp'],
      ['Campañas de Chatwoot (raíz)', '/app/accounts/1/campaigns'],
      ['Añadir bandeja (asistente de canales: Twilio, SMS, correo, API, web…)', '/app/accounts/1/settings/inboxes/new/whatsapp'],
      ['Configuración del bot de una entrada', '/app/accounts/1/settings/inboxes/4/bot-configuration'],
    ];
    for (const [nombre, ruta] of casos) {
      it(`${nombre}: a la lista de conversaciones con el aviso`, async () => {
        await cargarEn(ruta, 600);
        expect(window.location.pathname).toBe('/app/accounts/1/dashboard');
        expect(document.getElementById('negocio-funciones-nativas-aviso')?.textContent).toBe(AVISO);
      });
    }

    it('al navegar dentro de Chatwoot (sin recargar) a una ruta bloqueada, también', async () => {
      await cargarEn('/app/accounts/1/settings/inboxes/list');
      expect(window.location.pathname).toBe('/app/accounts/1/settings/inboxes/list');
      history.pushState(null, '', '/app/accounts/1/settings/macros');
      await esperar(600);
      expect(window.location.pathname).toBe('/app/accounts/1/dashboard');
    });

    it('un técnico entra sin que lo saquen', async () => {
      servidor.tecnico = true;
      await cargarEn('/app/accounts/1/settings/agent-bots', 600);
      expect(window.location.pathname).toBe('/app/accounts/1/settings/agent-bots');
      expect(document.getElementById('negocio-funciones-nativas-aviso')).toBeNull();
    });

    it('las entradas existentes, sus miembros y su horario siguen abiertos (y el resto de Configuración)', () => {
      cargarScript();
      const f = g.__negocioFuncionesNativas!;
      for (const r of ['settings/inboxes/list', 'settings/inboxes/4', 'settings/inboxes/4/collaborators', 'settings/inboxes/4/business-hours', 'settings/inboxes/4/configuration', 'settings/agents/list', 'settings/canned-response/list', 'dashboard']) {
        expect(f.rutaBloqueada(`/app/accounts/1/${r}`)).withContext(r).toBeFalse();
      }
      for (const [, r] of casos) expect(f.rutaBloqueada(r)).withContext(r).toBeTrue();
    });
  });

  describe('dentro de las páginas', () => {
    it('en una entrada, la pestaña «Configuración del bot» se oculta; Colaboradores y Horario se quedan', async () => {
      contenedor.insertAdjacentHTML('beforeend', pestanasDeEntrada());
      await cargarEn('/app/accounts/1/settings/inboxes/4');
      const pestana = (t: string) => Array.from(contenedor.querySelectorAll<HTMLElement>('[data-pestanas] li')).find((li) => li.textContent === t)!;
      expect(getComputedStyle(pestana('Configuración del bot')).display).toBe('none');
      for (const t of ['Ajustes', 'Colaboradores', 'Horario comercial']) expect(getComputedStyle(pestana(t)).display).withContext(t).not.toBe('none');
    });

    it('a un técnico no se le oculta la pestaña', async () => {
      servidor.tecnico = true;
      contenedor.insertAdjacentHTML('beforeend', pestanasDeEntrada());
      await cargarEn('/app/accounts/1/settings/inboxes/4');
      const bot = Array.from(contenedor.querySelectorAll<HTMLElement>('[data-pestanas] li')).find((li) => li.textContent === 'Configuración del bot')!;
      expect(getComputedStyle(bot).display).not.toBe('none');
    });

    it('en la conversación, la sección «Macros» se oculta y las demás se quedan', async () => {
      contenedor.insertAdjacentHTML('beforeend', panelDeConversacion());
      await cargarEn('/app/accounts/1/conversations/5');
      expect(oculto('[data-seccion="Macros"]')).toBeTrue();
      expect(oculto('[data-seccion="Acciones de conversación"]')).toBeFalse();
      expect(oculto('[data-seccion="Conversaciones anteriores"]')).toBeFalse();
    });

    it('con el nombre que les pone textos-chatwoot.js («Acciones rápidas»), la sección y el selector «#» se ocultan igual', async () => {
      contenedor.insertAdjacentHTML(
        'beforeend',
        '<div data-panel><div class="text-sm" data-seccion="Acciones rápidas"><button class="drag-handle"><div><h5>Acciones rápidas</h5></div></button></div></div>',
      );
      await cargarEn('/app/accounts/1/conversations/5');
      expect(oculto('[data-seccion="Acciones rápidas"]')).toBeTrue();
      const sel = document.createElement('div');
      sel.setAttribute('data-popover-content', '');
      sel.className = 'fixed z-[9999]';
      sel.innerHTML = '<input placeholder="Buscar acciones rápidas"><ul><li>IA: apagar en este chat</li></ul>';
      contenedor.appendChild(sel);
      await esperar();
      expect(getComputedStyle(sel).display).toBe('none');
    });

    it('el selector «#» de macros: oculto, se cierra con Escape y no deja pasar Intro', async () => {
      await cargarEn('/app/accounts/1/conversations/5');
      const teclas: string[] = [];
      const oir = (e: KeyboardEvent) => teclas.push(e.key);
      document.addEventListener('keydown', oir);
      try {
        const sel = selectorDeMacros();
        await esperar();
        expect(getComputedStyle(sel).display).toBe('none');
        expect(teclas).withContext('Escape cierra el CaretAnchoredPicker').toContain('Escape');
        teclas.length = 0;
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        expect(teclas).withContext('Intro no llega a Chatwoot (no ejecuta una macro)').not.toContain('Enter');
        sel.remove();
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        expect(teclas).withContext('sin selector, Intro va normal').toContain('Enter');
      } finally {
        document.removeEventListener('keydown', oir);
      }
    });

    it('la barra Ctrl+K pierde los comandos de macros, Captain, Automatización e Integraciones; los demás se quedan', async () => {
      const nk = document.createElement('ninja-keys') as HTMLElement & { data: { id: string }[] };
      nk.data = ['goto_conversation_dashboard', 'execute_a_macro', 'macro-3', 'goto_captain', 'goto_campaigns', 'open_automation_settings', 'open_macro_settings', 'open_applications_settings', 'open_inbox_settings'].map((id) => ({ id }));
      document.body.appendChild(nk);
      await cargarEn('/app/accounts/1/dashboard', 600);
      expect(nk.data.map((c) => c.id)).toEqual(['goto_conversation_dashboard', 'open_inbox_settings']);
    });
  });

  it('detener() lo deja todo como estaba', async () => {
    contenedor.insertAdjacentHTML('beforeend', panelDeConversacion());
    await cargarEn('/app/accounts/1/conversations/5');
    expect(oculto('li[name="Settings Macros"]')).toBeTrue();
    g.__negocioFuncionesNativas!.detener();
    expect(document.getElementById('negocio-funciones-nativas-estilo')).toBeNull();
    expect(document.querySelector('[data-negocio-fuera-de-plan]')).toBeNull();
    expect(oculto('li[name="Settings Macros"]')).toBeFalse();
    expect(oculto('[data-seccion="Macros"]')).toBeFalse();
  });
});
