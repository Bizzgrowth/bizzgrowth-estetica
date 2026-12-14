/**
 * «Pipeline» en el menú de Conversaciones de Chatwoot
 * (`public/chatwoot/pipeline.js`, lo carga `cargador.js` desde `DASHBOARD_SCRIPTS`), en un navegador
 * real (Karma, ChromeHeadless), sobre un DOM sintético con la forma MEDIDA en producción
 * (`BOT/VER-NAV`): los grupos con hijos son `div[name="Conversation"]` y `div[name="Contacts"]`
 * (SidebarGroupHeader.vue sin `to`), las hojas `li[name="All"]`, `li[name="Mentions"]`…
 * (SidebarGroupLeaf.vue: el `name` cae en el `<li>`), y el área principal es `<main>` junto al
 * `<aside>` (Dashboard.vue). Ninguna prueba sale a la red: `fetch` es un doble. Datos inventados
 * ([EJEMPLO], .invalid).
 */

// Módulo propio: sus nombres (`servidor`, `llamadas`…) no chocan con los de otros .spec.ts sin imports.
export {};

interface Llamada {
  metodo: string;
  url: string;
  cuerpo: any;
  cabeceras: Record<string, string>;
  credenciales: RequestCredentials | undefined;
}

interface Etapa {
  id: string;
  nombre: string;
  orden: number;
  color: string;
  provisional: boolean;
}

interface Pipeline {
  id: string;
  nombre: string;
  descripcion: string | null;
  equipo: string;
  tipoPersona: 'lead' | 'cliente';
  activo: boolean;
  orden: number;
  etapas: Etapa[];
}

interface Persona {
  tipo: 'lead' | 'cliente';
  id: string;
  nombre: string;
  temperatura: string | null;
  diasEnEtapa: number;
  conversacion: number | null;
  /** PIPELINE-AUTO: la colocó el motor automático del CRM. */
  automatica?: true;
}

interface Global {
  __negocioPipeline?: { detener(): void };
  __negocioPipelineSrc?: string;
  __negocioBotonesIa?: { detener(): void };
  __negocioBotonesIaSrc?: string;
}

const SRC = 'https://crm.ejemplo.invalid/chatwoot/pipeline.js?v=';
const API = 'https://crm.ejemplo.invalid/api/chatwoot-botones/pipeline';
const SESION = { 'access-token': 'tok-sesion-ejemplo', client: 'cli-ejemplo', uid: 'asesora@ejemplo.invalid', 'token-type': 'Bearer', expiry: '1893456000' };
const INICIO = '/app/accounts/1/dashboard';

const etapa = (id: string, nombre: string, orden: number, provisional = false, color = '#385897'): Etapa => ({ id, nombre, orden, color, provisional });

const CONTACT_CENTER: Pipeline = {
  id: 'pipe-cc',
  nombre: 'Contact center',
  descripcion: 'Leads de WhatsApp después de la IA [EJEMPLO]',
  equipo: 'contact_center',
  tipoPersona: 'lead',
  activo: true,
  orden: 0,
  etapas: [etapa('et-asesoria', 'Asesoría', 0, true, '#16a34a'), etapa('et-compra', 'Compra efectiva', 1, true), etapa('et-seguimiento', 'Seguimiento', 2)],
};
const MARKETING: Pipeline = {
  id: 'pipe-mk',
  nombre: 'Marketing [EJEMPLO]',
  descripcion: null,
  equipo: 'marketing',
  tipoPersona: 'lead',
  activo: true,
  orden: 1,
  etapas: [etapa('et-nuevo', 'Nuevo [EJEMPLO]', 0)],
};
const CLIENTES: Pipeline = {
  id: 'pipe-rec',
  nombre: 'Recepción [EJEMPLO]',
  descripcion: null,
  equipo: 'recepcion',
  tipoPersona: 'cliente',
  activo: false,
  orden: 2,
  etapas: [etapa('et-llegada', 'Llegada [EJEMPLO]', 0)],
};

let codigo = '';
/** botones-ia.js : en Chatwoot corre en la MISMA ventana que pipeline.js (los carga cargador.js). */
let codigoBotones = '';
let rutaOriginal = '';
let contenedor: HTMLElement;
let llamadas: Llamada[] = [];
let servidor: {
  estado: 'ok' | 'apagado' | 'red' | 'error500' | 'sin-sesion';
  tablero: 'ok' | 'red' | 'error500';
  mover: 'ok' | 'conflicto';
  administrador: boolean;
  pipelines: Pipeline[];
  aviso: string | null;
  /** personaId → [pipeline, etapa] */
  posiciones: Record<string, [string, string]>;
  personas: Record<string, Persona>;
  /** pipelines eliminados en el CRM: su tablero responde 404. */
  eliminados: string[];
};

const g = window as unknown as Global;
const esperar = (ms = 80) => new Promise<void>((r) => setTimeout(r, ms));

/** Espera a que `leer()` dé algo (sondeo cada 20 ms); si no llega a tiempo, falla diciendo qué faltó. */
async function esperarA<T>(leer: () => T | null | undefined, que: string, ms = 2000): Promise<T> {
  const fin = Date.now() + ms;
  for (;;) {
    const v = leer();
    if (v) return v;
    if (Date.now() > fin) throw new Error(`No apareció ${que} en ${ms} ms`);
    await esperar(20);
  }
}

/**
 * Deja la ventana sin restos de pipeline.js. Karma corre todas las pruebas en la misma ventana y en
 * orden aleatorio: la prueba de cargador.js (botones-ia.spec.ts) carga el pipeline.js REAL y no lo
 * detiene, y esa instancia viva (con su guarda `window.__negocioPipeline`) hacía que la siguiente
 * prueba de aquí no cargara el script (fallo del en la integración, karma-integ.log).
 */
function limpiarPipeline(): void {
  g.__negocioPipeline?.detener();
  delete g.__negocioPipeline;
  for (const id of ['negocio-pipeline-menu', 'negocio-pipeline-vista', 'negocio-pipeline-estilo']) document.getElementById(id)?.remove();
  document.documentElement.removeAttribute('data-negocio-pipeline');
}

/** Lo mismo para botones-ia.js, por si una prueba de aquí lo cargó (o lo dejó otra). */
function limpiarBotones(): void {
  g.__negocioBotonesIa?.detener();
  delete g.__negocioBotonesIa;
  for (const id of ['negocio-botones-ia-estilo', 'negocio-ia-general', 'negocio-ia-chat']) document.getElementById(id)?.remove();
}

function conSesion(): void {
  document.cookie = `cw_d_session_info=${encodeURIComponent(JSON.stringify(SESION))}; path=/`;
}

function sinSesion(): void {
  document.cookie = 'cw_d_session_info=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
}

function cargarScript(): void {
  g.__negocioPipelineSrc = SRC;
  const s = document.createElement('script');
  s.textContent = codigo;
  document.head.appendChild(s);
  s.remove();
}

/** Una hoja de SidebarGroupLeaf.vue: el `name` en el `<li>`, el router-link dentro. */
function hoja(nombre: string, ruta: string, texto: string, activa = false): string {
  const clasesA = 'flex h-8 items-center gap-2 px-2 py-1 rounded-lg group min-w-0' + (activa ? ' text-n-slate-12 bg-n-alpha-2 active router-link-active' : '');
  return (
    `<li class="py-0.5 ps-2 ms-3 relative text-n-slate-11 min-w-0 child-item" name="${nombre}">` +
    `<a href="/app/accounts/1/${ruta}" title="${texto}" class="${clasesA}">` +
    `<span class="size-4 grid place-content-center rounded-full"><span class="i-lucide-inbox size-4 inline-block"></span></span>` +
    `<div class="flex-1 truncate min-w-0 text-sm">${texto}</div></a></li>`
  );
}

/** El menú medido en producción: `div[name=Conversation]` y `div[name=Contacts]`, hojas `li[name=…]`. */
function hojasConversaciones(todasActiva = true): string {
  return (
    hoja('All', 'dashboard', 'Todas las conversaciones', todasActiva) +
    hoja('Mentions', 'mentions/conversations', 'Menciones') +
    hoja('Participating', 'participating/conversations', 'Participar') +
    hoja('Unattended', 'unattended/conversations', 'Desatendido') +
    '<li class="grid gap-1 min-w-0" data-canales><div class="flex items-center">Canales</div><ul class="m-0 list-none">' +
    hoja('WhatsApp 3001110001-4', 'inbox/4', 'WhatsApp 3001110001') +
    '</ul></li>'
  );
}

function chatwoot(opciones: { todasActiva?: boolean; sinTodas?: boolean } = {}): string {
  return (
    '<div id="app"><div class="flex flex-grow overflow-hidden text-n-slate-12" style="display:flex;height:480px">' +
    '<aside class="bg-n-background flex flex-col text-sm" style="width:200px;flex:none"><nav class="grid gap-2"><ul class="flex flex-col gap-1 m-0 list-none min-w-0">' +
    '<li class="grid gap-1 text-sm cursor-pointer select-none min-w-0"><a class="flex items-center gap-2 px-1.5 py-1 rounded-lg h-8" role="button" name="Inbox" href="/app/accounts/1/inbox-view"><span class="truncate">Mi bandeja de entrada</span></a></li>' +
    '<li class="grid gap-1 text-sm cursor-pointer select-none min-w-0" data-grupo="conversaciones">' +
    '<div class="flex items-center gap-2 px-1.5 py-1 rounded-lg h-8" role="button" name="Conversation"><span class="truncate">Conversaciones</span></div>' +
    '<ul class="grid m-0 list-none min-w-0" data-hojas>' +
    (opciones.sinTodas ? hoja('Mentions', 'mentions/conversations', 'Menciones') : hojasConversaciones(opciones.todasActiva ?? true)) +
    '</ul></li>' +
    '<li class="grid gap-1 text-sm cursor-pointer select-none min-w-0"><div class="flex items-center gap-2 px-1.5 py-1 rounded-lg h-8" role="button" name="Contacts"><span class="truncate">Contactos</span></div>' +
    '<ul class="grid m-0 list-none min-w-0">' + hoja('All Contacts', 'contacts', 'Todos los contactos') + '</ul></li>' +
    '<li class="grid gap-1 text-sm cursor-pointer select-none min-w-0"><a class="flex items-center gap-2 px-1.5 py-1 rounded-lg h-8" role="button" name="Settings" href="/app/accounts/1/settings"><span class="truncate">Ajustes</span></a></li>' +
    '</ul></nav></aside>' +
    '<main class="flex flex-1 h-full w-full min-h-0 px-0 overflow-hidden bg-n-surface-1" style="flex:1"><section data-chatwoot-lista>Lista de conversaciones de Chatwoot</section></main>' +
    '</div></div>'
  );
}

function cargarBotones(): void {
  g.__negocioBotonesIaSrc = 'https://crm.ejemplo.invalid/chatwoot/botones-ia.js';
  const s = document.createElement('script');
  s.textContent = codigoBotones;
  document.head.appendChild(s);
  s.remove();
}

function montar(html: string): void {
  contenedor.innerHTML = html;
}

const entrada = () => document.getElementById('negocio-pipeline-menu');
const enlaceEntrada = () => entrada()?.querySelector('a') as HTMLAnchorElement | null;
const vista = () => document.getElementById('negocio-pipeline-vista');
const enVista = <T extends Element = HTMLElement>(sel: string) => vista()?.querySelector(sel) as T | null;
const todasEnVista = (sel: string) => Array.from(vista()?.querySelectorAll(sel) ?? []);
const llamadasA = (parte: string, metodo?: string) => llamadas.filter((l) => l.url.includes(parte) && (!metodo || l.metodo === metodo));

function tarjetaDe(id: string): HTMLElement | null {
  return enVista(`[data-prueba="tarjeta"][data-persona="${id}"]`);
}

function json(datos: unknown, status = 200): Response {
  return new Response(JSON.stringify(datos), { status, headers: { 'Content-Type': 'application/json' } });
}

function tableroDe(pipelineId: string) {
  const pipeline = servidor.pipelines.find((p) => p.id === pipelineId) ?? [CONTACT_CENTER, MARKETING, CLIENTES].find((p) => p.id === pipelineId)!;
  return {
    pipeline,
    limitePorColumna: 50,
    columnas: pipeline.etapas.map((et) => {
      const ids = Object.keys(servidor.posiciones).filter((id) => servidor.posiciones[id][0] === pipelineId && servidor.posiciones[id][1] === et.id);
      return {
        etapa: et,
        total: ids.length + (et.id === 'et-seguimiento' ? 60 : 0),
        personas: ids.map((id) => {
          const p = servidor.personas[id];
          return { ...p, desde: '2026-10-26T15:00:00.000Z', rutaCrm: `/panel/leads?ficha=${id}` };
        }),
      };
    }),
  };
}

function responder(entradaFetch: RequestInfo | URL, init: RequestInit): Response | Promise<Response> {
  const url = typeof entradaFetch === 'string' ? entradaFetch : entradaFetch instanceof URL ? entradaFetch.href : entradaFetch.url;
  const metodo = init.method ?? 'GET';
  const cuerpo = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  llamadas.push({ metodo, url, cuerpo, cabeceras: (init.headers ?? {}) as Record<string, string>, credenciales: init.credentials });
  if (url === 'https://crm.ejemplo.invalid/api/chatwoot-botones/interruptores' && metodo === 'GET') {
    // El de botones-ia.js («IA de WhatsApp»), para la prueba de convivencia.
    return json({ puedeCambiar: false, lineas: [{ bandeja: '4', nombre: 'WhatsApp [EJEMPLO]', encendido: true }] });
  }
  if (url === API && metodo === 'GET') {
    if (servidor.estado === 'red') return Promise.reject(new TypeError('Failed to fetch'));
    if (servidor.estado === 'error500') return json({ codigo: 'error_interno', mensaje: 'No pudimos consultar Chatwoot.' }, 502);
    if (servidor.estado === 'sin-sesion') return json({ codigo: 'no_autenticado', mensaje: 'Sesión de Chatwoot no válida para esta cuenta.' }, 401);
    if (servidor.estado === 'apagado') return json({ activo: false });
    return json({ activo: true, administrador: servidor.administrador, cuentaChatwoot: 1, pipelines: servidor.pipelines, aviso: servidor.aviso });
  }
  let m = /\/pipeline\/([^/]+)\/tablero$/.exec(url);
  if (m && metodo === 'GET') {
    if (servidor.tablero === 'red') return Promise.reject(new TypeError('Failed to fetch'));
    if (servidor.tablero === 'error500') return json({ codigo: 'error_interno', mensaje: 'No pudimos leer tus equipos en Chatwoot: Chatwoot respondió 500' }, 502);
    if (servidor.eliminados.includes(decodeURIComponent(m[1]))) return json({ codigo: 'no_encontrado', mensaje: 'No encontramos ese pipeline en esta cuenta.' }, 404);
    return json(tableroDe(decodeURIComponent(m[1])));
  }
  m = /\/pipeline\/([^/]+)\/mover$/.exec(url);
  if (m && metodo === 'POST') {
    if (servidor.mover === 'conflicto') return json({ codigo: 'conflicto', mensaje: 'Otra persona movió esta tarjeta mientras tanto. Recarga para ver dónde está.' }, 409);
    servidor.posiciones[cuerpo.persona.id] = [decodeURIComponent(m[1]), cuerpo.etapaId];
    return json({ pipelineId: m[1], etapaId: cuerpo.etapaId, cambio: true, desde: '2026-10-26T16:00:00.000Z', pipelineAnteriorId: null });
  }
  return json({ error: 'no encontrado' }, 404);
}

describe('pipeline.js («Pipeline» en el menú de Conversaciones de Chatwoot, )', () => {
  beforeAll(async () => {
    const r = await fetch('/chatwoot/pipeline.js');
    expect(r.ok).withContext('el script se sirve desde public/ (Angular lo copia al build)').toBeTrue();
    codigo = await r.text();
    codigoBotones = await (await fetch('/chatwoot/botones-ia.js')).text();
    rutaOriginal = window.location.pathname + window.location.search;
  });

  beforeEach(() => {
    limpiarPipeline();
    limpiarBotones();
    llamadas = [];
    servidor = {
      estado: 'ok',
      tablero: 'ok',
      mover: 'ok',
      administrador: true,
      pipelines: [CONTACT_CENTER, MARKETING, CLIENTES],
      aviso: null,
      eliminados: [],
      posiciones: { 'lead-1': ['pipe-cc', 'et-asesoria'], 'lead-2': ['pipe-cc', 'et-asesoria'], 'lead-3': ['pipe-cc', 'et-seguimiento'] },
      personas: {
        'lead-1': { tipo: 'lead', id: 'lead-1', nombre: 'Persona Uno [EJEMPLO]', temperatura: 'frio', diasEnEtapa: 0, conversacion: 42 },
        'lead-2': { tipo: 'lead', id: 'lead-2', nombre: 'Persona Dos [EJEMPLO]', temperatura: null, diasEnEtapa: 3, conversacion: null },
        'lead-3': { tipo: 'lead', id: 'lead-3', nombre: 'Persona Tres [EJEMPLO]', temperatura: 'caliente', diasEnEtapa: 1, conversacion: 77 },
      },
    };
    contenedor = document.createElement('div');
    contenedor.setAttribute('data-prueba-pipeline', '');
    document.body.appendChild(contenedor);
    conSesion();
    history.pushState(null, '', INICIO);
    spyOn(window, 'fetch').and.callFake((e: RequestInfo | URL, init: RequestInit = {}) => Promise.resolve(responder(e, init)));
  });

  afterEach(() => {
    limpiarPipeline();
    limpiarBotones();
    contenedor.remove();
    sinSesion();
    history.replaceState(null, '', rutaOriginal);
  });

  /** Chatwoot cargado con la entrada ya puesta. */
  async function arrancar(html = chatwoot()): Promise<void> {
    montar(html);
    cargarScript();
    await esperar();
  }

  /** Pulsa «Pipeline» como lo haría una persona (navegación a `#pipeline`) y espera el tablero. */
  async function abrir(): Promise<void> {
    const a = await esperarA(enlaceEntrada, 'la entrada «Pipeline» del menú');
    a.click();
    await esperarA(vista, 'el tablero');
    await esperar(120);
  }

  describe('la entrada del menú', () => {
    it('aparece dentro de Conversaciones, justo después de «Todas las conversaciones», como una hoja de Chatwoot', async () => {
      await arrancar();
      const li = entrada();
      expect(li).withContext('la entrada «Pipeline»').not.toBeNull();
      const lista = document.querySelector('[data-grupo="conversaciones"] > ul[data-hojas]');
      expect(li!.parentElement).toBe(lista as HTMLElement);
      expect(li!.previousElementSibling!.getAttribute('name')).toBe('All');
      expect(li!.className).toBe(document.querySelector('li[name="All"]')!.className);
      const a = enlaceEntrada()!;
      expect(a.textContent.trim()).toBe('Pipeline');
      expect(a.getAttribute('href')).toBe('#pipeline');
      expect(a.classList.contains('active')).withContext('no copia lo activo de «Todas»').toBeFalse();
      expect(a.classList.contains('router-link-active')).toBeFalse();
      expect(document.querySelectorAll('#negocio-pipeline-menu').length).toBe(1);
      // La sesión de Chatwoot va en X-Cw-*, sin cookies.
      const estado = llamadasA('/api/chatwoot-botones/pipeline', 'GET')[0];
      expect(estado.url).toBe(API);
      expect(estado.cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
      expect(estado.cabeceras['X-Cw-Client']).toBe('cli-ejemplo');
      expect(estado.cabeceras['X-Cw-Uid']).toBe('asesora@ejemplo.invalid');
      expect(estado.credenciales).toBe('omit');
    });

    it('vuelve a ponerse tras un redibujado de Chatwoot (Vue rehace la lista o el menú entero)', async () => {
      await arrancar();
      const lista = document.querySelector<HTMLElement>('ul[data-hojas]')!;
      lista.innerHTML = hojasConversaciones(false);
      await esperar();
      expect(entrada()).not.toBeNull();
      expect(entrada()!.previousElementSibling!.getAttribute('name')).toBe('All');
      montar(chatwoot());
      await esperar();
      expect(document.querySelectorAll('#negocio-pipeline-menu').length).toBe(1);
      expect(entrada()!.previousElementSibling!.getAttribute('name')).toBe('All');
    });

    it('con el grupo plegado (Chatwoot oculta «Todas» con v-show) también se oculta', async () => {
      await arrancar(chatwoot({ todasActiva: false }));
      document.querySelector<HTMLElement>('li[name="All"]')!.style.display = 'none';
      document.body.appendChild(document.createElement('i')).remove(); // un cambio cualquiera del DOM
      await esperar();
      expect(getComputedStyle(entrada()!).display).toBe('none');
    });

    it('sin sesión de Chatwoot no pide nada ni pone nada', async () => {
      sinSesion();
      await arrancar();
      expect(llamadas).toEqual([]);
      expect(entrada()).toBeNull();
    });
  });

  describe('la vista', () => {
    it('al pulsar «Pipeline» se ve el tablero encima del área principal, sin tocar Chatwoot; al pulsar otra entrada se va', async () => {
      await arrancar();
      const main = document.querySelector('main')!;
      const antes = main.innerHTML;
      await abrir();
      expect(location.hash).toBe('#pipeline');
      const v = vista();
      expect(v).withContext('el tablero').not.toBeNull();
      expect(v!.parentElement).toBe(document.body);
      const rv = v!.getBoundingClientRect();
      const rm = main.getBoundingClientRect();
      expect(Math.round(rv.left)).toBe(Math.round(rm.left));
      expect(Math.round(rv.top)).toBe(Math.round(rm.top));
      expect(Math.round(rv.width)).toBe(Math.round(rm.width));
      expect(Math.round(rv.height)).toBe(Math.round(rm.height));
      expect(enVista('h1')!.textContent).toBe('Pipeline');
      expect(enlaceEntrada()!.getAttribute('aria-current')).toBe('page');
      expect(enlaceEntrada()!.classList.contains('active')).toBeTrue();
      expect(document.documentElement.hasAttribute('data-negocio-pipeline')).toBeTrue();
      expect(main.innerHTML).withContext('el contenido de Chatwoot no se toca').toBe(antes);

      // «Todas las conversaciones»: el router-link de Chatwoot hace pushState a su ruta (sin #pipeline).
      history.pushState(null, '', INICIO);
      await esperar(300);
      expect(vista()).toBeNull();
      expect(enlaceEntrada()!.hasAttribute('aria-current')).toBeFalse();
      expect(enlaceEntrada()!.classList.contains('active')).toBeFalse();
      expect(document.documentElement.hasAttribute('data-negocio-pipeline')).toBeFalse();
      expect(main.innerHTML).toBe(antes);
    });

    it('atrás y adelante del navegador: atrás lo quita y adelante lo vuelve a poner', async () => {
      await arrancar();
      await abrir();
      expect(vista()).not.toBeNull();
      const vuelta = new Promise<void>((r) => window.addEventListener('popstate', () => r(), { once: true }));
      history.back();
      await vuelta;
      await esperar();
      expect(location.hash).toBe('');
      expect(vista()).toBeNull();
      const ida = new Promise<void>((r) => window.addEventListener('popstate', () => r(), { once: true }));
      history.forward();
      await ida;
      await esperar(150);
      expect(location.hash).toBe('#pipeline');
      expect(vista()).not.toBeNull();
      expect(todasEnVista('[data-prueba="columna"]').length).toBe(3);
    });

    it('si la página se abre con #pipeline (recargar o pestaña nueva), sale el tablero en cuanto el CRM contesta', async () => {
      history.replaceState(null, '', INICIO + '#pipeline');
      await arrancar();
      await esperar(80);
      expect(vista()).not.toBeNull();
      expect(todasEnVista('[data-prueba="tarjeta"]').length).toBe(3);
    });

    it('pulsar «Pipeline» con el tablero abierto no navega: lo actualiza', async () => {
      await arrancar();
      await abrir();
      const antes = llamadasA('/tablero').length;
      const largo = history.length;
      enlaceEntrada()!.click();
      await esperar(150);
      expect(history.length).toBe(largo);
      expect(llamadasA('/tablero').length).toBe(antes + 1);
    });
  });

  describe('el tablero', () => {
    it('carga las etapas y las tarjetas: color, chapa «provisional», contador, temperatura, «Hoy» y «Nadie en esta etapa.»', async () => {
      await arrancar();
      await abrir();
      const sel = enVista<HTMLSelectElement>('[data-prueba="elegir-pipeline"]')!;
      expect(Array.from(sel.options).map((o) => o.textContent)).toEqual([
        'Contact center · Contact center · Leads',
        'Marketing [EJEMPLO] · Marketing · Leads',
        'Recepción [EJEMPLO] · Recepción · Clientes (desactivado)',
      ]);
      expect(sel.value).toBe('pipe-cc');
      expect(enVista('[data-prueba="descripcion"]')!.textContent).toBe('Leads de WhatsApp después de la IA [EJEMPLO]');
      const columnas = todasEnVista('[data-prueba="columna"]');
      expect(columnas.map((c) => c.querySelector('h2')!.textContent)).toEqual(['Asesoría', 'Compra efectiva', 'Seguimiento']);
      expect(columnas.map((c) => !!c.querySelector('[data-prueba="provisional"]'))).toEqual([true, true, false]);
      expect(columnas[0].querySelector('[data-prueba="provisional"]')!.textContent).toBe('provisional');
      expect(getComputedStyle(columnas[0].querySelector('[data-prueba="provisional"]')!).textTransform).toBe('uppercase');
      expect(columnas.map((c) => c.querySelector('[data-prueba="conteo"]')!.firstChild!.textContent)).toEqual(['2', '0', '61']);
      expect(columnas[0].querySelector<HTMLElement>('.cp-color')!.style.backgroundColor).toBe('rgb(22, 163, 74)');
      expect(columnas[1].querySelector('.cp-vacia')!.textContent).toBe('Nadie en esta etapa.');
      expect(columnas[2].querySelector('.cp-limite')!.textContent).toBe('Se ven 1 de 61: las que llevan más tiempo.');
      const uno = tarjetaDe('lead-1')!;
      expect(uno.querySelector('[data-prueba="abrir"]')!.textContent).toBe('Persona Uno [EJEMPLO]');
      expect(uno.querySelector('[data-prueba="temperatura"]')!.textContent).toBe('Frío');
      expect(uno.querySelector('[data-prueba="dias"]')!.textContent).toBe('Hoy');
      expect(tarjetaDe('lead-2')!.querySelector('[data-prueba="dias"]')!.textContent).toBe('3 días');
      expect(tarjetaDe('lead-3')!.querySelector('[data-prueba="dias"]')!.textContent).toBe('1 día');
      expect(tarjetaDe('lead-2')!.querySelector('[data-prueba="temperatura"]')).toBeNull();
      const mover = uno.querySelector<HTMLSelectElement>('[data-prueba="mover-a"]')!;
      expect(mover.options[0].textContent).toBe('Mover a…');
      expect(Array.from(mover.querySelectorAll(':scope > option')).map((o) => o.textContent)).toEqual(['Mover a…', 'Compra efectiva', 'Seguimiento']);
      // A otro pipeline: solo los activos del mismo tipo de persona (el de clientes no; el desactivado tampoco).
      expect(Array.from(mover.querySelectorAll('optgroup')).map((o) => o.label)).toEqual(['A otro pipeline: Marketing [EJEMPLO]']);
      expect(uno.querySelector<HTMLButtonElement>('[data-prueba="mover"]')!.disabled).toBeTrue();
      expect(llamadasA('/pipeline/pipe-cc/tablero', 'GET').length).toBe(1);
      expect(llamadasA('/pipeline/pipe-cc/tablero', 'GET')[0].cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
    });

    it('PIPELINE-AUTO: dice que las personas entran solas y marca con «auto» solo las tarjetas que colocó el CRM', async () => {
      servidor.personas['lead-3'] = { ...servidor.personas['lead-3'], automatica: true };
      await arrancar();
      await abrir();
      expect(enVista('.cp-texto')!.textContent).toContain('Cada conversación activa aparece sola en su etapa');
      expect(enVista('.cp-texto')!.textContent).not.toContain('Pipeline asesoras');
      const marca = tarjetaDe('lead-3')!.querySelector<HTMLElement>('[data-prueba="automatica"]')!;
      expect(marca.textContent).toBe('auto');
      expect(marca.title).toContain('Colocada automáticamente');
      expect(tarjetaDe('lead-1')!.querySelector('[data-prueba="automatica"]')).toBeNull();
      expect(tarjetaDe('lead-2')!.querySelector('[data-prueba="automatica"]')).toBeNull();
    });

    it('PIPELINE-AUTO: con el tablero abierto lo vuelve a pedir cada 20 s, salvo mientras se elige a dónde mover a alguien', async () => {
      const relojes: { ms: number; f: () => void }[] = [];
      const real = window.setInterval.bind(window);
      spyOn(window, 'setInterval').and.callFake(((f: () => void, ms?: number) => {
        relojes.push({ ms: ms ?? 0, f });
        return real(f, ms);
      }) as typeof window.setInterval);
      await arrancar();
      await abrir();
      const sondeo = relojes.find((r) => r.ms === 20000);
      expect(sondeo).withContext('un reloj de 20 s al abrir el tablero').toBeDefined();
      const antes = llamadasA('/pipeline/pipe-cc/tablero', 'GET').length;
      sondeo!.f();
      await esperar(60);
      expect(llamadasA('/pipeline/pipe-cc/tablero', 'GET').length).toBe(antes + 1);
      // Eligiendo destino: no se repinta bajo la mano.
      const sel = tarjetaDe('lead-1')!.querySelector<HTMLSelectElement>('[data-prueba="mover-a"]')!;
      sel.value = 'et-compra';
      sel.dispatchEvent(new Event('change'));
      sondeo!.f();
      await esperar(60);
      expect(llamadasA('/pipeline/pipe-cc/tablero', 'GET').length).toBe(antes + 1);
    });

    it('administración ve «Abrir en el CRM» y «Equipos» (vista del Pipeline), que llevan al CRM en una pestaña nueva', async () => {
      await arrancar();
      await abrir();
      const editar = enVista<HTMLAnchorElement>('[data-prueba="editar-pipelines"]')!;
      const equipos = enVista<HTMLAnchorElement>('[data-prueba="equipos-acciones"]')!;
      expect(editar.textContent).toBe('Abrir en el CRM');
      expect(editar.href).toBe('https://crm.ejemplo.invalid/panel/pipeline-asesoras?pipeline=pipe-cc');
      expect(editar.target).toBe('_blank');
      expect(editar.rel).toContain('noopener');
      expect(equipos.textContent).toBe('Equipos');
      expect(equipos.href).toBe('https://crm.ejemplo.invalid/panel/pipeline-asesoras?vista=equipos');
      expect(equipos.target).toBe('_blank');
    });

    it('una asesora (agente) no ve los enlaces de administración; si sus equipos no tienen pipelines, lo dice', async () => {
      servidor.administrador = false;
      servidor.pipelines = [];
      servidor.aviso = 'Tus equipos de Chatwoot no tienen pipelines asignados. Pídeselo a quien administra.';
      await arrancar();
      await abrir();
      expect(enVista('[data-prueba="editar-pipelines"]')).toBeNull();
      expect(enVista('[data-prueba="equipos-acciones"]')).toBeNull();
      expect(enVista('[data-prueba="aviso"]')!.textContent).toBe(servidor.aviso);
      expect(enVista('[data-prueba="tablero"]')).toBeNull();
      expect(llamadasA('/tablero')).toEqual([]);
    });

    it('si el pipeline que se ve se eliminó en el CRM, vuelve a pedir la lista y pasa a otro, sin error', async () => {
      const relojes: { ms: number; f: () => void }[] = [];
      const real = window.setInterval.bind(window);
      spyOn(window, 'setInterval').and.callFake(((f: () => void, ms?: number) => {
        relojes.push({ ms: ms ?? 0, f });
        return real(f, ms);
      }) as typeof window.setInterval);
      await arrancar();
      await abrir();
      // Solo la lista (la URL exacta del estado; la del tablero también empieza por ella).
      const estado = () => llamadas.filter((l) => l.url === API && l.metodo === 'GET').length;
      const estados = estado();
      // Se elimina «Contact center» en el CRM: deja la lista y su tablero da 404.
      servidor.eliminados = ['pipe-cc'];
      servidor.pipelines = [MARKETING, CLIENTES];
      relojes.find((r) => r.ms === 20000)!.f();
      await esperar(200);
      expect(estado()).withContext('vuelve a pedir la lista').toBe(estados + 1);
      expect(llamadasA('/pipeline/pipe-mk/tablero', 'GET').length).withContext('pasa al siguiente activo').toBe(1);
      expect(enVista('[data-prueba="error"]')).toBeNull();
      const sel = enVista<HTMLSelectElement>('[data-prueba="elegir-pipeline"]')!;
      expect(Array.from(sel.options).map((o) => o.value)).not.toContain('pipe-cc');
      expect(sel.value).toBe('pipe-mk');
      expect(todasEnVista('[data-prueba="columna"]').map((c) => c.querySelector('h2')!.textContent)).toEqual(['Nuevo [EJEMPLO]']);
    });

    it('un 404 de un pipeline que sigue en la lista no da vueltas: avisa una vez', async () => {
      await arrancar();
      await abrir();
      servidor.eliminados = ['pipe-mk'];
      const sel = enVista<HTMLSelectElement>('[data-prueba="elegir-pipeline"]')!;
      sel.value = 'pipe-mk';
      sel.dispatchEvent(new Event('change'));
      await esperar(200);
      expect(llamadasA('/pipeline/pipe-mk/tablero', 'GET').length).toBe(1);
      expect(enVista('[data-prueba="error"]')!.textContent).toContain('No encontramos ese pipeline en esta cuenta.');
    });

    it('elegir otro pipeline carga su tablero', async () => {
      await arrancar();
      await abrir();
      const sel = enVista<HTMLSelectElement>('[data-prueba="elegir-pipeline"]')!;
      sel.value = 'pipe-mk';
      sel.dispatchEvent(new Event('change'));
      await esperar();
      expect(llamadasA('/pipeline/pipe-mk/tablero', 'GET').length).toBe(1);
      expect(todasEnVista('[data-prueba="columna"]').map((c) => c.querySelector('h2')!.textContent)).toEqual(['Nuevo [EJEMPLO]']);
    });
  });

  describe('mover una tarjeta', () => {
    it('«Mover a…» y «Mover»: la API del CRM con la persona, la etapa y la etapa de origen; luego se mide otra vez', async () => {
      await arrancar();
      await abrir();
      const uno = tarjetaDe('lead-1')!;
      const sel = uno.querySelector<HTMLSelectElement>('[data-prueba="mover-a"]')!;
      sel.value = 'et-compra';
      sel.dispatchEvent(new Event('change'));
      const boton = uno.querySelector<HTMLButtonElement>('[data-prueba="mover"]')!;
      expect(boton.disabled).toBeFalse();
      boton.click();
      await esperar(150);
      const post = llamadasA('/mover', 'POST');
      expect(post.length).toBe(1);
      expect(post[0].url).toBe(API + '/pipe-cc/mover');
      expect(post[0].cuerpo).toEqual({ persona: { tipo: 'lead', id: 'lead-1' }, etapaId: 'et-compra', desdeEtapaId: 'et-asesoria' });
      expect(post[0].cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
      expect(post[0].cabeceras['Content-Type']).toBe('application/json');
      expect(llamadasA('/pipeline/pipe-cc/tablero').length).withContext('se vuelve a leer el tablero').toBe(2);
      expect(enVista('[data-prueba="mensaje"]')!.textContent).toBe('Persona Uno [EJEMPLO] pasó a «Compra efectiva».');
      const columnas = todasEnVista('[data-prueba="columna"]');
      expect(columnas[1].querySelector('[data-persona="lead-1"]')).not.toBeNull();
      expect(columnas[0].querySelector('[data-persona="lead-1"]')).toBeNull();
    });

    it('a otro pipeline: va contra ese pipeline y el aviso dice de dónde salió', async () => {
      await arrancar();
      await abrir();
      const sel = tarjetaDe('lead-2')!.querySelector<HTMLSelectElement>('[data-prueba="mover-a"]')!;
      sel.value = 'et-nuevo';
      sel.dispatchEvent(new Event('change'));
      tarjetaDe('lead-2')!.querySelector<HTMLButtonElement>('[data-prueba="mover"]')!.click();
      await esperar(150);
      expect(llamadasA('/mover', 'POST')[0].url).toBe(API + '/pipe-mk/mover');
      expect(enVista('[data-prueba="mensaje"]')!.textContent).toBe(
        'Persona Dos [EJEMPLO] pasó a «Nuevo [EJEMPLO]» en Marketing [EJEMPLO]; salió de Contact center.',
      );
      expect(tarjetaDe('lead-2')).toBeNull();
    });

    it('si otra persona la movió antes (409), lo dice y vuelve a leer el tablero', async () => {
      servidor.mover = 'conflicto';
      await arrancar();
      await abrir();
      const sel = tarjetaDe('lead-1')!.querySelector<HTMLSelectElement>('[data-prueba="mover-a"]')!;
      sel.value = 'et-seguimiento';
      sel.dispatchEvent(new Event('change'));
      tarjetaDe('lead-1')!.querySelector<HTMLButtonElement>('[data-prueba="mover"]')!.click();
      await esperar(150);
      const mensaje = enVista('[data-prueba="mensaje"]')!;
      expect(mensaje.textContent).toBe('No pudimos moverla: Otra persona movió esta tarjeta mientras tanto. Recarga para ver dónde está.');
      expect(mensaje.classList.contains('cp-aviso--error')).toBeTrue();
      expect(llamadasA('/pipeline/pipe-cc/tablero').length).toBe(2);
    });
  });

  describe('pulsar una tarjeta', () => {
    it('abre la conversación con el enrutador de Chatwoot', async () => {
      await arrancar();
      const push = jasmine.createSpy('push').and.callFake((ruta: string) => {
        history.pushState(null, '', ruta);
        return Promise.resolve();
      });
      (document.getElementById('app') as any).__vue_app__ = { config: { globalProperties: { $router: { push } } } };
      await abrir();
      tarjetaDe('lead-1')!.click();
      await esperar(300);
      expect(push).toHaveBeenCalledOnceWith('/app/accounts/1/conversations/42');
      expect(location.pathname).toBe('/app/accounts/1/conversations/42');
      expect(vista()).withContext('el tablero se va al abrir la conversación').toBeNull();
    });

    it('pulsar el nombre también, y sin enrutador visible navega como un «atrás» del navegador (popstate) sin recargar', async () => {
      await arrancar();
      await abrir();
      const avisos: PopStateEvent[] = [];
      const oir = (ev: PopStateEvent) => avisos.push(ev);
      window.addEventListener('popstate', oir);
      tarjetaDe('lead-3')!.querySelector<HTMLAnchorElement>('[data-prueba="abrir"]')!.click();
      await esperar(100);
      window.removeEventListener('popstate', oir);
      expect(location.pathname).toBe('/app/accounts/1/conversations/77');
      expect(avisos.length).toBe(1);
      expect(avisos[0].state).toBeNull();
      expect(vista()).toBeNull();
    });

    it('«Mover a…» dentro de la tarjeta no abre la conversación', async () => {
      await arrancar();
      const push = jasmine.createSpy('push').and.returnValue(Promise.resolve());
      (document.getElementById('app') as any).__vue_app__ = { config: { globalProperties: { $router: { push } } } };
      await abrir();
      tarjetaDe('lead-1')!.querySelector<HTMLSelectElement>('[data-prueba="mover-a"]')!.click();
      await esperar();
      expect(push).not.toHaveBeenCalled();
    });

    it('sin conversación conocida en Chatwoot, el nombre lleva a su ficha del CRM en una pestaña nueva', async () => {
      await arrancar();
      await abrir();
      const a = tarjetaDe('lead-2')!.querySelector<HTMLAnchorElement>('[data-prueba="abrir"]')!;
      expect(a.href).toBe('https://crm.ejemplo.invalid/panel/leads?ficha=lead-2');
      expect(a.target).toBe('_blank');
      expect(tarjetaDe('lead-2')!.hasAttribute('data-conversacion')).toBeFalse();
    });
  });

  describe('convivencia con botones-ia.js en la misma ventana, como en Chatwoot', () => {
    it('cada uno en su sitio: «Pipeline» bajo «Todas», «IA de WhatsApp» al final del menú y los menús ocultos siguen ocultos', async () => {
      montar(chatwoot());
      cargarBotones();
      cargarScript();
      const ia = await esperarA(() => document.getElementById('negocio-ia-general'), 'el módulo «IA de WhatsApp»');
      const li = await esperarA(entrada, 'la entrada «Pipeline»');
      expect(li.previousElementSibling!.getAttribute('name')).toBe('All');
      expect(li.closest('[data-grupo="conversaciones"]')).not.toBeNull();
      expect(getComputedStyle(li).display).not.toBe('none');
      expect(ia.parentElement).toBe(document.querySelector<HTMLElement>('aside nav > ul'));
      expect(getComputedStyle(document.querySelector('li[name="Mentions"]')!).display).toBe('none');
      expect(getComputedStyle(document.querySelector('aside nav > ul > li:has(> [name="Inbox"])')!).display).toBe('none');
      expect(getComputedStyle(document.querySelector('aside nav > ul > li:has(> [name="Contacts"])')!).display).toBe('none');

      // Abrir el tablero no tapa el menú ni toca el módulo de ; salir deja todo como estaba.
      await abrir();
      const aside = document.querySelector('aside')!.getBoundingClientRect();
      expect(vista()!.getBoundingClientRect().left).toBeGreaterThanOrEqual(Math.floor(aside.right));
      expect(document.getElementById('negocio-ia-general')).toBe(ia);
      expect(getComputedStyle(ia).display).not.toBe('none');
      expect(todasEnVista('[data-prueba="tarjeta"]').length).toBe(3);
      history.pushState(null, '', INICIO);
      await esperar(300);
      expect(vista()).toBeNull();
      expect(entrada()!.previousElementSibling!.getAttribute('name')).toBe('All');
      expect(document.getElementById('negocio-ia-general')).toBe(ia);
      expect(document.querySelectorAll('#negocio-pipeline-menu').length).toBe(1);
      expect(document.querySelectorAll('#negocio-ia-general').length).toBe(1);
    });

    it('si quedó viva otra instancia de pipeline.js (la cargó cargador.js), la de la prueba no se duplica tras limpiarla', async () => {
      // Lo que deja la prueba de cargador.js: pipeline.js cargado con otro SRC y sin detener.
      g.__negocioPipelineSrc = 'http://localhost:9876/chatwoot/pipeline.js?v=prueba1';
      const s = document.createElement('script');
      s.textContent = codigo;
      document.head.appendChild(s);
      s.remove();
      expect(g.__negocioPipeline).toBeDefined();
      limpiarPipeline();
      expect(g.__negocioPipeline).toBeUndefined();
      await arrancar();
      await esperarA(entrada, 'la entrada «Pipeline»');
      expect(document.querySelectorAll('#negocio-pipeline-menu').length).toBe(1);
      expect(llamadas.filter((l) => l.url.startsWith('http://localhost:9876/')).length).withContext('la instancia vieja ya no pide nada').toBeLessThanOrEqual(1);
    });
  });

  describe('falla cerrado', () => {
    it('con la API caída al abrir el tablero sale el aviso, Chatwoot sigue entero y «Reintentar» lo recupera', async () => {
      const depurar = spyOn(console, 'debug');
      await arrancar();
      const menuAntes = document.querySelector('aside')!.querySelectorAll('li[name]').length;
      servidor.tablero = 'red';
      await abrir();
      const error = enVista('[data-prueba="error"]')!;
      expect(error).not.toBeNull();
      expect(error.getAttribute('role')).toBe('alert');
      expect(error.textContent).toContain('No pudimos cargar el pipeline');
      expect(error.textContent).toContain('No pudimos conectar con el CRM.');
      expect(enVista('[data-prueba="tablero"]')).toBeNull();
      expect(depurar.calls.allArgs().some((a) => String(a[0]).startsWith('[pipeline] no se pudo cargar el tablero'))).toBeTrue();
      expect(document.querySelector('main [data-chatwoot-lista]')).not.toBeNull();
      expect(document.querySelector('aside')!.querySelectorAll('li[name]').length).toBe(menuAntes);
      servidor.tablero = 'error500';
      enVista<HTMLButtonElement>('[data-prueba="reintentar"]')!.click();
      await esperar();
      expect(enVista('[data-prueba="error"]')!.textContent).toContain('No pudimos leer tus equipos en Chatwoot');
      servidor.tablero = 'ok';
      enVista<HTMLButtonElement>('[data-prueba="reintentar"]')!.click();
      await esperar();
      expect(enVista('[data-prueba="error"]')).toBeNull();
      expect(todasEnVista('[data-prueba="tarjeta"]').length).toBe(3);
    });

    it('si el CRM no contesta al cargar, no pone la entrada, lo dice en console.debug y Chatwoot no se rompe', async () => {
      const depurar = spyOn(console, 'debug');
      servidor.estado = 'red';
      history.replaceState(null, '', INICIO + '#pipeline');
      await arrancar();
      expect(entrada()).toBeNull();
      expect(vista()).toBeNull();
      expect(depurar).toHaveBeenCalledWith(jasmine.stringMatching(/^\[pipeline\] el CRM no dio el estado del pipeline/));
      expect(document.querySelectorAll('aside li[name]').length).toBeGreaterThan(0);
      expect(document.querySelector('main [data-chatwoot-lista]')).not.toBeNull();
    });

    it('con la sesión rechazada por el CRM (401) tampoco pone nada', async () => {
      servidor.estado = 'sin-sesion';
      await arrancar();
      expect(entrada()).toBeNull();
    });

    it('apagado en el CRM (CRM_PIPELINE_CHATWOOT): sin entrada y, aunque la URL pida #pipeline, sin tablero', async () => {
      const depurar = spyOn(console, 'debug');
      servidor.estado = 'apagado';
      history.replaceState(null, '', INICIO + '#pipeline');
      await arrancar();
      expect(entrada()).toBeNull();
      expect(vista()).toBeNull();
      expect(llamadasA('/tablero')).toEqual([]);
      expect(depurar).toHaveBeenCalledWith(jasmine.stringMatching(/apagado/));
    });

    it('si el estado falla con el tablero abierto, lo dice en la vista sin cerrarla', async () => {
      await arrancar();
      await abrir();
      servidor.estado = 'error500';
      enVista<HTMLButtonElement>('[data-prueba="actualizar"]')!.click();
      await esperar();
      expect(vista()).not.toBeNull();
      expect(enVista('[data-prueba="error"]')!.textContent).toContain('No pudimos consultar Chatwoot.');
    });

    it('sin «Todas las conversaciones» en el menú no pone nada y lo dice en console.debug', async () => {
      const depurar = spyOn(console, 'debug');
      await arrancar(chatwoot({ sinTodas: true }));
      expect(entrada()).toBeNull();
      expect(depurar).toHaveBeenCalledWith(jasmine.stringMatching(/no encuentro «Todas las conversaciones»/));
    });

    it('al cerrar sesión en Chatwoot se quitan la entrada y el tablero', async () => {
      await arrancar();
      await abrir();
      sinSesion();
      await esperar(300);
      expect(vista()).toBeNull();
      expect(entrada()).toBeNull();
    });

    it('los textos del CRM no se interpretan como HTML', async () => {
      servidor.personas['lead-1'].nombre = '<img src=x onerror="window.__inyectado=1">[EJEMPLO]';
      await arrancar();
      await abrir();
      expect(tarjetaDe('lead-1')!.querySelector('img')).toBeNull();
      expect(tarjetaDe('lead-1')!.querySelector('[data-prueba="abrir"]')!.textContent).toContain('<img');
      expect((window as any).__inyectado).toBeUndefined();
    });
  });
});
