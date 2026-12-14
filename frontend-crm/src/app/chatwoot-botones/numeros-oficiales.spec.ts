/**
 * `public/chatwoot/numeros-oficiales.js` en un navegador real (Karma, ChromeHeadless), sobre el menú
 * de Chatwoot v4.17.1 imitado como en numeros-qr.spec.ts.
 *
 * Lo que se fija (cada regla, una prueba que falla si se quita):
 * quien es de la cuenta (administrador o asesora) le pregunta al CRM, que decide; con `{activo:false}` no ve nada;
 * - con `{activo:true}`, «Números oficiales (API de Meta)» va justo después de «Números por QR» (o de «IA de WhatsApp»);
 * - la lista pide el estado de cada línea y lo dice: chip Conectado / Revisar, calidad y límite en palabras, el motivo, y
 *   «Volver a registrar el webhook» solo si el webhook no está;
 * - conectar: el token va en un campo de contraseña y solo en el POST; un 422 se dice junto a su campo; al terminar el
 *   token ya no está en el formulario;
 * - actualizar: sin token nuevo no se manda token; con él, sí;
 * - quitar: pide los conteos, exige escribir el nombre y manda lo escrito;
 * - nada del servidor se interpreta como HTML.
 * Ninguna prueba sale a la red: `fetch` es un doble. Datos inventados ([EJEMPLO], .invalid).
 */

export {};

interface Global {
  __negocioNumerosOficiales?: { detener(): void; numeroLegible(v: unknown): string; calidadLegible(v: unknown): string; limiteLegible(v: unknown): string };
  __negocioNumerosOficialesSrc?: string;
}

interface Llamada {
  metodo: string;
  url: string;
  cuerpo: any;
  cabeceras: Record<string, string>;
}

const g = window as unknown as Global;
const fetchReal = window.fetch.bind(window);
const esperar = (ms = 60) => new Promise<void>((r) => setTimeout(r, ms));

const SRC = 'https://crm.ejemplo.invalid/chatwoot/numeros-oficiales.js';
const API = 'https://crm.ejemplo.invalid/api/chatwoot-botones/numeros-oficiales';
const SESION = { 'access-token': 'tok-sesion-ejemplo', client: 'cli-ejemplo', uid: 'admin@ejemplo.invalid', 'token-type': 'Bearer', expiry: '1893456000' };
const TOKEN = 'EAATOKENDEPRUEBANODEBEQUEDAR0123456789';

const LINEA = { bandejaId: 9, nombre: 'WhatsApp · Línea norte [EJEMPLO]', numero: '+573001110009' };
const CAJA = { bandejaId: 10, nombre: 'WhatsApp · Caja <b>[EJEMPLO]</b>', numero: '+573001110010' };
const BIEN = { bandejaId: 9, conectado: true, motivo: null, estado: 'CONNECTED', calidad: 'GREEN', limite: 'TIER_1K', webhook: 'registrado', enAppWhatsapp: false, tokenRechazado: false };
const SIN_WEBHOOK = { ...BIEN, bandejaId: 10, conectado: false, calidad: 'YELLOW', limite: 'TIER_250', webhook: 'otro', motivo: 'Meta no manda los mensajes de este número a Chatwoot [EJEMPLO].' };

let codigo = '';
let rutaOriginal = '';
let contenedor: HTMLElement;
let llamadas: Llamada[] = [];
let servidor: {
  rol: string;
  activo: boolean;
  lineas: (typeof LINEA)[];
  estados: Record<number, unknown>;
  conectar: { status: number; cuerpo: unknown };
  actualizar: { status: number; cuerpo: unknown };
  resumenQuitar: { status: number; cuerpo: unknown };
  quitar: { status: number; cuerpo: unknown };
};

function conSesion(): void {
  document.cookie = `cw_d_session_info=${encodeURIComponent(JSON.stringify(SESION))}; path=/`;
}
function sinSesion(): void {
  document.cookie = 'cw_d_session_info=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
}

function responder(entrada: RequestInfo | URL, init: RequestInit = {}): Response {
  const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
  const metodo = init.method ?? 'GET';
  const cuerpo = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  llamadas.push({ metodo, url, cuerpo, cabeceras: (init.headers ?? {}) as Record<string, string> });
  const json = (datos: unknown, status = 200) => new Response(JSON.stringify(datos), { status, headers: { 'Content-Type': 'application/json' } });
  if (url === '/api/v1/profile') return json({ id: 7, role: servidor.rol, accounts: [{ id: 1, role: servidor.rol }] });
  if (url === API && metodo === 'GET') return json(servidor.activo ? { activo: true, lineas: servidor.lineas } : { activo: false });
  if (url === API && metodo === 'POST') return json(servidor.conectar.cuerpo, servidor.conectar.status);
  const m = /\/numeros-oficiales\/(\d+)\/(estado|webhook|actualizar|quitar)$/.exec(url);
  if (m) {
    const id = Number(m[1]);
    if (m[2] === 'estado') return json(servidor.estados[id] ?? BIEN);
    if (m[2] === 'webhook') return json({ ...(servidor.estados[id] as object), webhook: 'registrado', conectado: true, motivo: null });
    if (m[2] === 'actualizar') return json(servidor.actualizar.cuerpo, servidor.actualizar.status);
    if (m[2] === 'quitar' && metodo === 'GET') return json(servidor.resumenQuitar.cuerpo, servidor.resumenQuitar.status);
    if (m[2] === 'quitar') return json(servidor.quitar.cuerpo, servidor.quitar.status);
  }
  return json({ mensaje: 'no encontrado' }, 404);
}

function menuDeChatwoot(conQr = true): string {
  const grupo = (nombre: string, texto: string) =>
    `<li class="grid gap-1 text-sm"><a class="flex items-center gap-2 h-8 text-n-slate-11 hover:bg-n-alpha-2" role="button" name="${nombre}" href="#">${texto}</a></li>`;
  return (
    '<aside><nav><ul data-arriba>' +
    grupo('Inbox', 'Mi bandeja') +
    '<li id="negocio-ia-general" class="grid gap-1 text-sm"><a role="button" href="#">IA de WhatsApp</a></li>' +
    (conQr ? '<li id="negocio-numeros-qr" class="grid gap-1 text-sm"><a role="button" href="#">Números por QR</a></li>' : '') +
    grupo('Settings', 'Ajustes') +
    '</ul></nav></aside>'
  );
}

function cargarScript(): void {
  g.__negocioNumerosOficialesSrc = SRC;
  const s = document.createElement('script');
  s.textContent = codigo;
  document.head.appendChild(s);
  s.remove();
}

const entrada = () => document.getElementById('negocio-numeros-oficiales');
const panel = () => document.querySelector<HTMLElement>('#negocio-numeros-oficiales-capa [role="dialog"]');
const en = <T extends Element = HTMLElement>(sel: string) => panel()?.querySelector<T>(sel) ?? null;
const pulsar = (sel: string) => en<HTMLButtonElement>(sel)!.click();
const alCrm = () => llamadas.filter((l) => l.url.startsWith(API));
const fila = (id: number) => en(`[data-lista] li[data-bandeja="${id}"]`);
function escribir(sel: string, valor: string): void {
  const i = en<HTMLInputElement>(sel)!;
  i.value = valor;
  i.dispatchEvent(new Event('input', { bubbles: true }));
}

async function abrirPanel(): Promise<void> {
  cargarScript();
  await esperar(120);
  entrada()!.querySelector('a')!.click();
  await esperar(120);
}

describe('numeros-oficiales.js («Números oficiales (API de Meta)» en Chatwoot)', () => {
  beforeAll(async () => {
    const r = await fetchReal('/chatwoot/numeros-oficiales.js');
    expect(r.ok).withContext('el script se sirve desde public/').toBeTrue();
    codigo = await r.text();
    rutaOriginal = window.location.pathname + window.location.search;
  });

  beforeEach(() => {
    g.__negocioNumerosOficiales?.detener();
    delete g.__negocioNumerosOficiales;
    llamadas = [];
    servidor = {
      rol: 'administrator',
      activo: true,
      lineas: [{ ...LINEA }, { ...CAJA }],
      estados: { 9: BIEN, 10: SIN_WEBHOOK },
      conectar: { status: 201, cuerpo: { linea: { bandejaId: 30, nombre: 'WhatsApp · Recepción [EJEMPLO]', numero: '+573001110030' }, estado: { ...BIEN, bandejaId: 30 } } },
      actualizar: { status: 200, cuerpo: { linea: { ...LINEA }, estado: BIEN } },
      resumenQuitar: { status: 200, cuerpo: { bandejaId: 9, nombre: LINEA.nombre, conversaciones: 12, leads: 3, contactos: 9 } },
      quitar: { status: 200, cuerpo: { completo: true, pasos: [], conteos: { conversaciones: 12, leadsBorrados: 3 } } },
    };
    contenedor = document.createElement('div');
    document.body.appendChild(contenedor);
    contenedor.innerHTML = menuDeChatwoot();
    conSesion();
    history.pushState(null, '', '/app/accounts/1/dashboard');
    spyOn(window, 'fetch').and.callFake((e: RequestInfo | URL, i?: RequestInit) => Promise.resolve(responder(e, i)));
  });

  afterEach(() => {
    g.__negocioNumerosOficiales?.detener();
    delete g.__negocioNumerosOficiales;
    delete g.__negocioNumerosOficialesSrc;
    document.getElementById('negocio-numeros-oficiales-capa')?.remove();
    contenedor.remove();
    sinSesion();
    history.replaceState(null, '', rutaOriginal);
  });

  describe('quién lo ve', () => {
    it('una asesora (agent) le pregunta al CRM; sin el permiso ({activo:false}) no ve nada, con él sí', async () => {
      servidor.rol = 'agent';
      servidor.activo = false;
      cargarScript();
      await esperar(120);
      expect(entrada()).toBeNull();
      expect(alCrm().length).withContext('decide el CRM').toBe(1);
    });

    it('un administrador con {activo:false}: no ve nada', async () => {
      servidor.activo = false;
      cargarScript();
      await esperar(120);
      expect(entrada()).toBeNull();
      expect(alCrm().map((l) => `${l.metodo} ${l.url}`)).toEqual([`GET ${API}`]);
    });

    it('con {activo:true}: la entrada va justo después de «Números por QR» (o de «IA de WhatsApp» si no está); sesión en X-Cw-*, sin cookies', async () => {
      cargarScript();
      await esperar(120);
      expect(entrada()!.textContent).toContain('Números oficiales (API de Meta)');
      expect(entrada()!.previousElementSibling!.id).toBe('negocio-numeros-qr');
      expect(alCrm()[0].cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
      const init = (window.fetch as jasmine.Spy).calls.all().find((c) => c.args[0] === API)!.args[1] as RequestInit;
      expect(init.credentials).toBe('omit');
      g.__negocioNumerosOficiales!.detener();
      delete g.__negocioNumerosOficiales;
      contenedor.innerHTML = menuDeChatwoot(false);
      cargarScript();
      await esperar(120);
      expect(entrada()!.previousElementSibling!.id).toBe('negocio-ia-general');
    });
  });

  describe('la lista', () => {
    it('cada línea con su número, chip, calidad y límite en palabras; el motivo; el webhook solo donde falta; sin HTML del servidor', async () => {
      await abrirPanel();
      expect(alCrm().filter((l) => l.url.endsWith('/estado')).map((l) => l.url)).toEqual([`${API}/9/estado`, `${API}/10/estado`]);
      const linea = fila(9)!;
      expect(linea.textContent).toContain('+57 300 111 0009');
      expect(linea.textContent).toContain('Calidad alta');
      expect(linea.textContent).toContain('hasta 1.000 personas nuevas al día');
      expect(linea.querySelector('[data-chip]')!.textContent).toBe('Conectado');
      expect(linea.querySelector('[data-webhook]')).toBeNull();
      const caja = fila(10)!;
      expect(caja.querySelector('[data-chip]')!.getAttribute('data-tono')).toBe('pendiente');
      expect(caja.textContent).toContain('Calidad media');
      expect(caja.querySelector('[data-motivo]')!.textContent).toContain('Meta no manda los mensajes');
      expect(caja.querySelector('b')).withContext('el nombre no se interpreta como HTML').toBeNull();
      expect(caja.textContent).toContain('<b>[EJEMPLO]</b>');
      (caja.querySelector('[data-webhook]') as HTMLButtonElement).click();
      await esperar();
      expect(llamadas.some((l) => l.metodo === 'POST' && l.url === `${API}/10/webhook`)).toBeTrue();
      expect(fila(10)!.querySelector('[data-chip]')!.textContent).toBe('Conectado');
    });

    it('las formas: número legible, calidad y límite', async () => {
      cargarScript();
      await esperar();
      const f = g.__negocioNumerosOficiales!;
      expect(f.numeroLegible('+573001110030')).toBe('+57 300 111 0030');
      expect(f.calidadLegible('RED')).toBe('baja');
      expect(f.calidadLegible('UNKNOWN')).toBe('sin calificar');
      expect(f.limiteLegible('TIER_UNLIMITED')).toBe('sin límite de personas al día');
      expect(f.limiteLegible('raro')).toBe('');
    });
  });

  describe('conectar', () => {
    async function llenar(): Promise<void> {
      pulsar('[data-conectar]');
      await esperar(20);
      escribir('[data-campo="nombre"]', 'WhatsApp · Recepción [EJEMPLO]');
      escribir('[data-campo="phoneNumberId"]', '109876543211030');
      escribir('[data-campo="wabaId"]', '109876543212030');
      escribir('[data-campo="token"]', TOKEN);
    }

    it('el token va en un campo de contraseña y solo en el POST; al terminar, vuelve a la lista con el aviso y sin el token', async () => {
      await abrirPanel();
      await llenar();
      expect(en<HTMLInputElement>('[data-campo="token"]')!.type).toBe('password');
      pulsar('[data-enviar]');
      await esperar(120);
      const post = alCrm().filter((l) => l.metodo === 'POST' && l.url === API);
      expect(post.length).toBe(1);
      expect(post[0].cuerpo).toEqual({ nombre: 'WhatsApp · Recepción [EJEMPLO]', phoneNumberId: '109876543211030', wabaId: '109876543212030', token: TOKEN });
      expect(llamadas.filter((l) => JSON.stringify(l.cuerpo ?? '').includes(TOKEN) || l.url.includes(TOKEN)).length).withContext('solo una llamada lleva el token').toBe(1);
      expect(en('[data-aviso]')!.textContent).toContain('quedó conectado');
      expect(panel()!.querySelector('input[type="password"]')).toBeNull();
      pulsar('[data-conectar]');
      await esperar(20);
      expect(en<HTMLInputElement>('[data-campo="token"]')!.value).withContext('el formulario nuevo no trae el token').toBe('');
    });

    it('un 422 del CRM se dice junto a su campo y no sale de la vista', async () => {
      servidor.conectar = { status: 422, cuerpo: { mensaje: 'x', errores: { wabaId: 'Esa cuenta de WhatsApp es la de una línea principal [EJEMPLO].' } } };
      await abrirPanel();
      await llenar();
      pulsar('[data-enviar]');
      await esperar(120);
      expect(en('[data-error="wabaId"]')!.textContent).toContain('línea principal');
      expect(en<HTMLInputElement>('[data-campo="wabaId"]')!.getAttribute('aria-invalid')).toBe('true');
      expect(en('[data-form-nuevo]')).not.toBeNull();
    });

    it('sin los datos, no llama al CRM', async () => {
      await abrirPanel();
      pulsar('[data-conectar]');
      await esperar(20);
      pulsar('[data-enviar]');
      await esperar(20);
      expect(en('[data-error="phoneNumberId"]')).not.toBeNull();
      expect(en('[data-error="token"]')).not.toBeNull();
      expect(alCrm().some((l) => l.metodo === 'POST')).toBeFalse();
    });
  });

  describe('actualizar y quitar', () => {
    it('actualizar: solo el nombre no manda token; con token, lo manda', async () => {
      await abrirPanel();
      (fila(9)!.querySelector('[data-actualizar]') as HTMLButtonElement).click();
      await esperar(20);
      escribir('[data-campo="nombre"]', 'WhatsApp · Línea norte 2 [EJEMPLO]');
      pulsar('[data-guardar]');
      await esperar(120);
      let post = alCrm().filter((l) => l.url === `${API}/9/actualizar`);
      expect(post[0].cuerpo).toEqual({ nombre: 'WhatsApp · Línea norte 2 [EJEMPLO]' });
      (fila(9)!.querySelector('[data-actualizar]') as HTMLButtonElement).click();
      await esperar(20);
      escribir('[data-campo="token"]', TOKEN);
      pulsar('[data-guardar]');
      await esperar(120);
      post = alCrm().filter((l) => l.url === `${API}/9/actualizar`);
      expect(post[1].cuerpo).toEqual({ token: TOKEN });
      expect(en('[data-aviso]')!.textContent).toContain('con el token nuevo');
    });

    it('quitar: los conteos, el nombre escrito habilita el botón y va en el POST', async () => {
      await abrirPanel();
      (fila(9)!.querySelector('[data-quitar]') as HTMLButtonElement).click();
      await esperar(120);
      expect(en('[data-consecuencia-quitar]')!.textContent).toBe('Se borrarán 12 conversaciones y 3 leads de este número. No se puede deshacer.');
      expect(en<HTMLButtonElement>('[data-si-quitar]')!.disabled).toBeTrue();
      escribir('[data-confirmacion]', LINEA.nombre.toUpperCase());
      expect(en<HTMLButtonElement>('[data-si-quitar]')!.disabled).toBeFalse();
      pulsar('[data-si-quitar]');
      await esperar(120);
      const post = alCrm().filter((l) => l.metodo === 'POST' && l.url === `${API}/9/quitar`);
      expect(post[0].cuerpo).toEqual({ confirmacion: LINEA.nombre.toUpperCase() });
      expect(en('[data-aviso]')!.textContent).toContain('se quitó');
    });
  });
});
