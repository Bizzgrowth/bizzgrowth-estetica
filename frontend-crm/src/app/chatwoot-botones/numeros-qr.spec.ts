/**
 * `public/chatwoot/numeros-qr.js` en un navegador real (Karma, ChromeHeadless), sobre el menú de
 * Chatwoot v4.17.1 imitado como en botones-ia.spec.ts (`aside nav > ul > li > [name=…]`, Sidebar.vue).
 *
 * Lo que se fija (cada regla, una prueba que falla si se quita):
 * quien es de la cuenta (administrador o asesora) le pregunta al CRM, que decide; con `{activo:false}` no ve nada;
 *   quien no es de la cuenta de la URL no pregunta NADA al CRM;
 * - el rol es el de la cuenta de la URL (/api/v1/profile), no el de otra cuenta;
 * - un administrador con `{activo:true}` ve «Números por QR» después de «IA de WhatsApp» y la lista con sus chips;
 * - crear: un 422 se dice junto al nombre y no abre el QR; un 201 abre la vista del QR;
 * - la vista del QR pide /qr al abrir y lo renueva (por defecto cada 5 s: tras el primer escaneo WhatsApp cambia el código,
 * ); consulta el estado; al pasar a `open` dice «¡Conectado!» con el número y se dejan de hacer peticiones;
 *   cerrar la vista (o el panel, o Escape) las detiene; a los 10 min (por defecto) «El código caducó»;
 * - «Desconectar» pide confirmación antes del POST;
 * «Quitar número»: en cada fila; pide los conteos (GET /quitar) y dice «Se borrarán N conversaciones y N leads de
 *   este número. No se puede deshacer.»; el botón no se habilita hasta escribir el nombre; el POST lleva lo escrito; si el
 *   CRM dice que quedó a medias, enseña qué se hizo y deja repetir;
 * - un `qr` que no es `data:image/` no se pinta; nada del servidor se interpreta como HTML; los errores se dicen tal cual;
 * el QR de un número recién creado dice en llano que la línea solo aparece en Chatwoot al conectarse y ofrece
 *   «Cancelar» (POST /cancelar al momento); cerrarlo sin escanear también cancela; uno ya existente o ya conectado, no.
 * Ninguna prueba sale a la red: `fetch` es un doble. Datos inventados ([EJEMPLO], .invalid).
 */

// Módulo propio (sin esto, sus constantes chocarían con las de las otras pruebas en el ámbito global).
export {};

interface Tiempos {
  qrMs: number;
  estadoMs: number;
  maxMs: number;
  releerMs: number;
}

interface Global {
  __negocioNumerosQr?: { detener(): void; qrValido(v: unknown): boolean; numeroLegible(v: unknown): string; tiempos(): Tiempos };
  __negocioNumerosQrSrc?: string;
  __negocioNumerosQrTiempos?: { qrMs?: number; estadoMs?: number; maxMs?: number; releerMs?: number };
}

interface Llamada {
  metodo: string;
  url: string;
  cuerpo: unknown;
  cabeceras: Record<string, string>;
}

interface Numero {
  instancia: string;
  nombre: string;
  bandejaId: number | null;
  estado: 'open' | 'connecting' | 'close';
  numero: string | null;
  perfil: string | null;
}

const g = window as unknown as Global;
const fetchReal = window.fetch.bind(window);
const esperar = (ms = 60) => new Promise<void>((r) => setTimeout(r, ms));

const SRC = 'https://crm.ejemplo.invalid/chatwoot/numeros-qr.js';
const API = 'https://crm.ejemplo.invalid/api/chatwoot-botones/numeros-qr';
const SESION = { 'access-token': 'tok-sesion-ejemplo', client: 'cli-ejemplo', uid: 'admin@ejemplo.invalid', 'token-type': 'Bearer', expiry: '1893456000' };
/** Un PNG de 1×1 en base64 (válido). */
const QR_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const QR_PNG_2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

const CONECTADO: Numero = { instancia: 'negocio-sede-norte', nombre: 'WhatsApp · Línea norte [EJEMPLO]', bandejaId: 11, estado: 'open', numero: '573001112233', perfil: 'Negocio [EJEMPLO]' };
const ESPERANDO: Numero = { instancia: 'negocio-carolina', nombre: 'WhatsApp · Carolina [EJEMPLO]', bandejaId: 12, estado: 'connecting', numero: null, perfil: null };
const DESCONECTADO: Numero = { instancia: 'negocio-sede-sur', nombre: 'WhatsApp · Línea sur [EJEMPLO]', bandejaId: 13, estado: 'close', numero: null, perfil: null };
const NUEVA = 'negocio-recepcion';
const QUITADO = {
  completo: true,
  pasos: [
    { paso: 'desconectar', estado: 'ya_estaba', detalle: null },
    { paso: 'chatwoot', estado: 'hecho', detalle: null },
    { paso: 'crm', estado: 'hecho', detalle: null },
    { paso: 'evolution', estado: 'hecho', detalle: null },
  ],
  conteos: { conversaciones: 12, contactosBorrados: 9, contactosConservados: 1, leadsBorrados: 3, leadsConservados: 0 },
};
const A_MEDIAS = {
  completo: false,
  pasos: [
    { paso: 'desconectar', estado: 'hecho', detalle: null },
    { paso: 'chatwoot', estado: 'fallo', detalle: 'Chatwoot respondió 500 al borrar la bandeja.' },
    { paso: 'crm', estado: 'pendiente', detalle: null },
    { paso: 'evolution', estado: 'pendiente', detalle: null },
  ],
  conteos: { conversaciones: 12, contactosBorrados: 2, contactosConservados: 1, leadsBorrados: 0, leadsConservados: 0 },
};

let codigo = '';
let rutaOriginal = '';
let contenedor: HTMLElement;
let llamadas: Llamada[] = [];
let servidor: {
  rol: string;
  /** Las cuentas del perfil; si es null, una sola (la 1) con `rol`. */
  cuentas: { id: number; role: string }[] | null;
  activo: boolean;
  infoStatus: number;
  infoError: Record<string, unknown>;
  numeros: Numero[];
  /** el tope de números por QR que dice el CRM. */
  maximo: number;
  crear: { status: number; cuerpo: unknown };
  qr: { status: number; cuerpo: unknown };
  desconectar: { status: number; cuerpo: unknown };
  cancelar: { status: number; cuerpo: unknown };
  resumenQuitar: { status: number; cuerpo: unknown };
  /** Las respuestas del POST /quitar, una por llamada (la última se repite). */
  quitar: { status: number; cuerpo: unknown }[];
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
  if (url === '/api/v1/profile') {
    return json({ id: 7, available_name: 'Persona [EJEMPLO]', role: servidor.rol, accounts: servidor.cuentas ?? [{ id: 1, role: servidor.rol }] });
  }
  if (url === API && metodo === 'GET') {
    if (servidor.infoStatus !== 200) return json(servidor.infoError, servidor.infoStatus);
    return json(servidor.activo ? { activo: true, numeros: servidor.numeros.map((n) => ({ ...n })), maximo: servidor.maximo } : { activo: false });
  }
  if (url === API && metodo === 'POST') return json(servidor.crear.cuerpo, servidor.crear.status);
  const qr = /\/numeros-qr\/([^/]+)\/qr$/.exec(url);
  if (qr && metodo === 'GET') return json(servidor.qr.cuerpo, servidor.qr.status);
  const desc = /\/numeros-qr\/([^/]+)\/desconectar$/.exec(url);
  if (desc && metodo === 'POST') {
    if (servidor.desconectar.status === 200) {
      const n = servidor.numeros.find((x) => x.instancia === decodeURIComponent(desc[1]));
      if (n) n.estado = 'close';
    }
    return json(servidor.desconectar.cuerpo, servidor.desconectar.status);
  }
  if (/\/numeros-qr\/([^/]+)\/cancelar$/.test(url) && metodo === 'POST') return json(servidor.cancelar.cuerpo, servidor.cancelar.status);
  const quitar = /\/numeros-qr\/([^/]+)\/quitar$/.exec(url);
  if (quitar && metodo === 'GET') return json(servidor.resumenQuitar.cuerpo, servidor.resumenQuitar.status);
  if (quitar && metodo === 'POST') {
    const r = servidor.quitar.length > 1 ? servidor.quitar.shift()! : servidor.quitar[0]!;
    if (r.status === 200 && (r.cuerpo as { completo?: boolean }).completo) {
      servidor.numeros = servidor.numeros.filter((x) => x.instancia !== decodeURIComponent(quitar[1]));
    }
    return json(r.cuerpo, r.status);
  }
  return json({ mensaje: 'no encontrado' }, 404);
}

function menuDeChatwoot(conIa = true): string {
  const grupo = (nombre: string, texto: string) =>
    `<li class="grid gap-1 text-sm"><a class="flex items-center gap-2 h-8 text-n-slate-11 hover:bg-n-alpha-2" role="button" name="${nombre}" href="#">${texto}</a></li>`;
  return (
    '<aside><nav><ul data-arriba>' +
    grupo('Inbox', 'Mi bandeja') +
    (conIa ? '<li id="negocio-ia-general" class="grid gap-1 text-sm"><a role="button" href="#">IA de WhatsApp</a></li>' : '') +
    grupo('Settings', 'Ajustes') +
    '</ul></nav></aside>'
  );
}

/** Con `null`, sin tiempos de prueba: los del script (los de producción). */
function cargarScript(tiempos: Global['__negocioNumerosQrTiempos'] | null = {}): void {
  g.__negocioNumerosQrSrc = SRC;
  if (tiempos === null) delete g.__negocioNumerosQrTiempos;
  else g.__negocioNumerosQrTiempos = { qrMs: 150, estadoMs: 40, maxMs: 5000, releerMs: 60_000, ...tiempos };
  const s = document.createElement('script');
  s.textContent = codigo;
  document.head.appendChild(s);
  s.remove();
}

const entrada = () => document.getElementById('negocio-numeros-qr');
const panel = () => document.querySelector<HTMLElement>('#negocio-numeros-qr-capa [role="dialog"]');
const en = <T extends Element = HTMLElement>(sel: string) => panel()?.querySelector<T>(sel) ?? null;
const pulsar = (sel: string) => en<HTMLButtonElement>(sel)!.click();
const alCrm = () => llamadas.filter((l) => l.url.startsWith(API));
const pedidosQr = () => llamadas.filter((l) => l.url.endsWith('/qr'));
const lecturasLista = () => llamadas.filter((l) => l.url === API && l.metodo === 'GET');
const cancelaciones = () => llamadas.filter((l) => l.url.endsWith('/cancelar')).map((l) => `${l.metodo} ${l.url}`);
const fila = (instancia: string) => en(`[data-lista] li[data-instancia="${instancia}"]`);

async function abrirPanel(): Promise<void> {
  cargarScript();
  await esperar();
  entrada()!.querySelector('a')!.click();
  await esperar();
}

async function crearNumero(nombre = 'WhatsApp · Recepción [EJEMPLO]'): Promise<void> {
  pulsar('[data-conectar]');
  await esperar(10);
  const input = en<HTMLInputElement>('[data-nombre]')!;
  input.value = nombre;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  pulsar('[data-crear]');
  await esperar();
}

describe('numeros-qr.js («Números por QR» en Chatwoot)', () => {
  beforeAll(async () => {
    const r = await fetchReal('/chatwoot/numeros-qr.js');
    expect(r.ok).withContext('el script se sirve desde public/').toBeTrue();
    codigo = await r.text();
    rutaOriginal = window.location.pathname + window.location.search;
  });

  beforeEach(() => {
    // Lo que pudo dejar vivo la prueba de cargador.js (botones-ia.spec.ts), con otro SRC.
    g.__negocioNumerosQr?.detener();
    delete g.__negocioNumerosQr;
    llamadas = [];
    servidor = {
      rol: 'administrator',
      cuentas: null,
      activo: true,
      infoStatus: 200,
      infoError: {},
      numeros: [{ ...CONECTADO }, { ...ESPERANDO }, { ...DESCONECTADO }],
      maximo: 10,
      crear: { status: 201, cuerpo: { instancia: NUEVA } },
      qr: { status: 200, cuerpo: { estado: 'connecting', qr: QR_PNG } },
      desconectar: { status: 200, cuerpo: { estado: 'close' } },
      cancelar: { status: 200, cuerpo: { cancelado: true } },
      resumenQuitar: { status: 200, cuerpo: { instancia: DESCONECTADO.instancia, nombre: DESCONECTADO.nombre, bandejaId: 13, conversaciones: 12, leads: 3, contactos: 9 } },
      quitar: [{ status: 200, cuerpo: QUITADO }],
    };
    contenedor = document.createElement('div');
    contenedor.setAttribute('data-prueba-numeros-qr', '');
    document.body.appendChild(contenedor);
    contenedor.innerHTML = menuDeChatwoot();
    conSesion();
    history.pushState(null, '', '/app/accounts/1/dashboard');
    spyOn(window, 'fetch').and.callFake((e: RequestInfo | URL, i?: RequestInit) => Promise.resolve(responder(e, i)));
  });

  afterEach(() => {
    g.__negocioNumerosQr?.detener();
    delete g.__negocioNumerosQr;
    delete g.__negocioNumerosQrSrc;
    delete g.__negocioNumerosQrTiempos;
    document.getElementById('negocio-numeros-qr-capa')?.remove();
    contenedor.remove();
    sinSesion();
    history.replaceState(null, '', rutaOriginal);
  });

  describe('quién lo ve', () => {
    it('una asesora (agent) le pregunta al CRM; sin el permiso «Conexiones» ({activo:false}) no ve nada', async () => {
      servidor.rol = 'agent';
      servidor.activo = false;
      cargarScript();
      await esperar(120);
      expect(entrada()).toBeNull();
      expect(document.getElementById('negocio-numeros-qr-capa')).toBeNull();
      expect(alCrm().length).withContext('decide el CRM').toBe(1);
    });

    it('una asesora con el permiso «Conexiones» en el CRM ({activo:true}) sí lo ve', async () => {
      servidor.rol = 'agent';
      cargarScript();
      await esperar(120);
      expect(entrada()).not.toBeNull();
    });

    it('la cuenta es la de la URL: administradora en otra cuenta y nada en esta → no se pregunta al CRM', async () => {
      servidor.cuentas = [{ id: 2, role: 'administrator' }];
      cargarScript();
      await esperar(120);
      expect(entrada()).toBeNull();
      expect(alCrm().length).toBe(0);
    });

    it('sin sesión de Chatwoot: no se pide nada', async () => {
      sinSesion();
      cargarScript();
      await esperar(120);
      expect(entrada()).toBeNull();
      expect(llamadas.length).toBe(0);
    });

    it('un administrador con {activo:false}: no ve nada (ni la entrada del menú)', async () => {
      servidor.activo = false;
      cargarScript();
      await esperar(120);
      expect(entrada()).toBeNull();
      expect(alCrm().map((l) => `${l.metodo} ${l.url}`)).toEqual([`GET ${API}`]);
    });

    it('un CRM que contesta 403: no ve nada', async () => {
      servidor.infoStatus = 403;
      servidor.infoError = { mensaje: 'Solo los administradores autorizados [EJEMPLO]' };
      cargarScript();
      await esperar(120);
      expect(entrada()).toBeNull();
    });

    it('un administrador con {activo:true}: «Números por QR» con ícono, justo después de «IA de WhatsApp»; la sesión va en X-Cw-* sin cookies', async () => {
      cargarScript();
      await esperar(120);
      const li = entrada()!;
      expect(li).not.toBeNull();
      expect(li.textContent).toContain('Números por QR');
      expect(li.previousElementSibling!.id).toBe('negocio-ia-general');
      const a = li.querySelector('a')!;
      expect(a.getAttribute('role')).toBe('button');
      expect(a.querySelector('svg')).not.toBeNull();
      expect(a.className).toContain('text-n-slate-11');
      const l = alCrm()[0];
      expect(l.cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
      expect(l.cabeceras['X-Cw-Uid']).toBe('admin@ejemplo.invalid');
      // más la marca del dispositivo, si este navegador ya la tiene (la crea cargador.js).
      expect(Object.keys(l.cabeceras).filter((k) => k !== 'X-Dispositivo').sort()).toEqual(['Content-Type', 'X-Cw-Access-Token', 'X-Cw-Client', 'X-Cw-Uid']);
      const init = (window.fetch as jasmine.Spy).calls.all().find((c) => c.args[0] === API)!.args[1] as RequestInit;
      expect(init.credentials).toBe('omit');
    });

    it('sin «IA de WhatsApp» va al final del menú; si Vue repinta el menú, vuelve', async () => {
      contenedor.innerHTML = menuDeChatwoot(false);
      cargarScript();
      await esperar(120);
      expect(entrada()!.parentElement!.lastElementChild).toBe(entrada());
      contenedor.innerHTML = menuDeChatwoot(false);
      await esperar();
      expect(entrada()).not.toBeNull();
    });
  });

  describe('la lista', () => {
    it('cada número con su nombre, su número y su chip: Conectado (verde), Esperando escaneo (ámbar), Desconectado (gris)', async () => {
      await abrirPanel();
      const p = panel()!;
      expect(p.getAttribute('aria-modal')).toBe('true');
      expect(p.getAttribute('aria-labelledby')).toBe('negocio-numeros-qr-titulo');
      const chips = Array.from(p.querySelectorAll('[data-chip]')).map((c) => [c.textContent, c.getAttribute('data-tono')]);
      expect(chips).toEqual([['Conectado', 'ok'], ['Esperando escaneo', 'pendiente'], ['Desconectado', 'gris']]);
      expect(fila(CONECTADO.instancia)!.textContent).toContain('WhatsApp · Línea norte [EJEMPLO]');
      expect(fila(CONECTADO.instancia)!.textContent).toContain('+57 300 111 2233');
      expect(fila(CONECTADO.instancia)!.querySelector('[data-desconectar]')).not.toBeNull();
      expect(fila(CONECTADO.instancia)!.querySelector('[data-mostrar-qr]')).toBeNull();
      expect(fila(DESCONECTADO.instancia)!.querySelector('[data-mostrar-qr]')!.tagName).toBe('BUTTON');
      expect(fila(ESPERANDO.instancia)!.querySelector('[data-mostrar-qr]')).not.toBeNull();
      expect(en('[data-conectar]')!.textContent).toBe('Conectar otro número');
      expect(en('[data-uso]')!.textContent).toBe('3 de 10 en uso.');
    });

    it('con el tope lleno (3 de 3) lo dice y no deja conectar otro', async () => {
      servidor.maximo = 3;
      await abrirPanel();
      expect(en('[data-uso]')!.textContent).toBe('3 de 3 en uso. Para conectar otro, quita uno.');
      const conectar = en('[data-conectar]') as HTMLButtonElement;
      expect(conectar.disabled).toBeTrue();
      conectar.click();
      expect(en('[data-conectar]')).not.toBeNull();
    });

    it('los nombres del servidor no se interpretan como HTML', async () => {
      servidor.numeros = [{ ...DESCONECTADO, nombre: '<img src=x onerror="window.__xss=1">[EJEMPLO]', perfil: '<b>negrita</b>' }];
      await abrirPanel();
      const f = fila(DESCONECTADO.instancia)!;
      expect(f.querySelector('img, b')).toBeNull();
      expect(f.textContent).toContain('<img src=x');
      expect((window as unknown as { __xss?: number }).__xss).toBeUndefined();
    });

    it('un error del CRM al leer la lista se dice tal cual', async () => {
      cargarScript();
      await esperar(120);
      servidor.infoStatus = 502;
      servidor.infoError = { errores: { general: 'El servicio de WhatsApp no responde [EJEMPLO]' } };
      entrada()!.querySelector('a')!.click();
      await esperar();
      expect(en('[data-error-lista]')!.textContent).toBe('El servicio de WhatsApp no responde [EJEMPLO]');
    });

    it('Escape cierra el panel y el foco vuelve a la entrada del menú', async () => {
      await abrirPanel();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(panel()).toBeNull();
      expect(document.activeElement).toBe(entrada()!.querySelector('a'));
    });
  });

  describe('crear', () => {
    it('pide el nombre con la sugerencia «WhatsApp · …»; un 422 lo dice junto al nombre y no abre el QR', async () => {
      servidor.crear = { status: 422, cuerpo: { errores: { nombre: 'Ya hay una bandeja con ese nombre [EJEMPLO]' } } };
      await abrirPanel();
      pulsar('[data-conectar]');
      await esperar(10);
      const input = en<HTMLInputElement>('[data-nombre]')!;
      expect(input.value).toBe('WhatsApp · ');
      expect(document.activeElement).toBe(input);
      expect(en<HTMLLabelElement>('label')!.htmlFor).toBe(input.id);
      input.value = 'WhatsApp · Línea norte [EJEMPLO]';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      pulsar('[data-crear]');
      await esperar();
      const post = llamadas.find((l) => l.metodo === 'POST' && l.url === API)!;
      expect(post.cuerpo).toEqual({ nombre: 'WhatsApp · Línea norte [EJEMPLO]' });
      expect(en('[data-error-nombre]')!.textContent).toBe('Ya hay una bandeja con ese nombre [EJEMPLO]');
      const input2 = en<HTMLInputElement>('[data-nombre]')!;
      expect(input2.getAttribute('aria-invalid')).toBe('true');
      expect(input2.getAttribute('aria-describedby')).toContain(en('[data-error-nombre]')!.id);
      expect(input2.value).withContext('lo escrito no se pierde').toBe('WhatsApp · Línea norte [EJEMPLO]');
      expect(en('img[data-qr]')).toBeNull();
      expect(pedidosQr().length).toBe(0);
    });

    it('sin nombre (solo la sugerencia) no se envía', async () => {
      await abrirPanel();
      pulsar('[data-conectar]');
      await esperar(10);
      pulsar('[data-crear]');
      await esperar();
      expect(llamadas.some((l) => l.metodo === 'POST')).toBeFalse();
      expect(en('[data-error-nombre]')).not.toBeNull();
    });

    it('un 201 abre la vista del QR de la instancia creada', async () => {
      await abrirPanel();
      await crearNumero();
      expect(pedidosQr()[0].url).toBe(`${API}/${NUEVA}/qr`);
      expect(en('[data-titulo-qr]')!.textContent).toContain('WhatsApp · Recepción [EJEMPLO]');
    });
  });

  describe('la vista del QR', () => {
    it('pinta el QR con los pasos, lo renueva (cada qrMs) y consulta el estado (cada estadoMs)', async () => {
      await abrirPanel();
      await crearNumero();
      const img = en<HTMLImageElement>('img[data-qr]')!;
      expect(img.hidden).toBeFalse();
      expect(img.getAttribute('src')).toBe(QR_PNG);
      expect(img.alt).toContain('Código QR');
      const pasos = en('[data-pasos]')!.textContent!;
      expect(pasos).toContain('Abre WhatsApp en el celular de ese número');
      expect(pasos).toContain('Dispositivos vinculados › Vincular un dispositivo');
      expect(pasos).toContain('Escanea este código');
      expect(en('[data-estado-qr]')!.textContent).toContain('Esperando que escanees');
      servidor.qr = { status: 200, cuerpo: { estado: 'connecting', qr: QR_PNG_2 } };
      const lecturas = lecturasLista().length;
      await esperar(400);
      expect(pedidosQr().length).withContext('se renueva el código').toBeGreaterThanOrEqual(3);
      expect(en<HTMLImageElement>('img[data-qr]')!.getAttribute('src')).toBe(QR_PNG_2);
      expect(lecturasLista().length - lecturas).withContext('consulta el estado').toBeGreaterThanOrEqual(4);
    });

    it('por defecto: el QR se pide cada 5 s (no 20 s), el estado cada 3 s y se deja de mirar a los 10 min', async () => {
      cargarScript(null);
      await esperar();
      expect(g.__negocioNumerosQr!.tiempos()).toEqual({ qrMs: 5000, estadoMs: 3000, maxMs: 600_000, releerMs: 300_000 });
    });

    it('con los tiempos de producción, el código que WhatsApp renueva tras el escaneo se enseña a los 5 s', async () => {
      cargarScript(null);
      await esperar();
      entrada()!.querySelector('a')!.click();
      await esperar();
      await crearNumero();
      expect(pedidosQr().length).withContext('al abrir').toBe(1);
      expect(en<HTMLImageElement>('img[data-qr]')!.getAttribute('src')).toBe(QR_PNG);
      // El escaneo hace que Evolution emita otro código (companion_reg_refresh).
      servidor.qr = { status: 200, cuerpo: { estado: 'connecting', qr: QR_PNG_2 } };
      await esperar(4300);
      expect(pedidosQr().length).withContext('antes de 5 s, nada').toBe(1);
      await esperar(1200);
      expect(pedidosQr().length).withContext('a los 5 s, otra vez').toBe(2);
      expect(en<HTMLImageElement>('img[data-qr]')!.getAttribute('src')).toBe(QR_PNG_2);
    }, 10_000);

    it('al pasar a open: «¡Conectado!» con el número, el recordatorio de las asesoras, y deja de consultar', async () => {
      servidor.numeros.push({ instancia: NUEVA, nombre: 'WhatsApp · Recepción [EJEMPLO]', bandejaId: null, estado: 'connecting', numero: null, perfil: null });
      await abrirPanel();
      await crearNumero();
      expect(en('img[data-qr]')!.hidden).toBeFalse();
      const n = servidor.numeros.find((x) => x.instancia === NUEVA)!;
      n.estado = 'open';
      n.numero = '573004445566';
      n.bandejaId = 14;
      await esperar(120);
      const listo = en('[data-conectado]')!;
      expect(listo.hidden).toBeFalse();
      expect(listo.textContent).toContain('¡Conectado!');
      expect(listo.textContent).toContain('+57 300 444 5566');
      expect(en('[data-recordatorio]')!.textContent).toBe('Ahora agrega a las asesoras a la bandeja: Ajustes › Bandejas › WhatsApp · Recepción [EJEMPLO] › Agentes.');
      expect(en('[data-zona-qr]')!.hidden).withContext('el QR ya no se enseña').toBeTrue();
      expect(en('[data-estado-qr]')!.textContent).toContain('¡Conectado!');
      const antes = llamadas.length;
      await esperar(400);
      expect(llamadas.length).withContext('ya no pregunta nada').toBe(antes);
    });

    it('si /qr dice open, también se conecta, lee el número una vez y no sigue consultando', async () => {
      servidor.numeros.push({ instancia: NUEVA, nombre: 'WhatsApp · Recepción [EJEMPLO]', bandejaId: 14, estado: 'connecting', numero: null, perfil: null });
      servidor.qr = { status: 200, cuerpo: { estado: 'open', qr: null } };
      cargarScript({ estadoMs: 10_000 });
      await esperar(120);
      entrada()!.querySelector('a')!.click();
      await esperar();
      servidor.numeros[3].estado = 'open';
      servidor.numeros[3].numero = '573004445566';
      await crearNumero();
      await esperar();
      expect(en('[data-conectado]')!.textContent).toContain('+57 300 444 5566');
      const antes = llamadas.length;
      await esperar(300);
      expect(llamadas.length).toBe(antes);
    });

    it('«Volver a la lista» detiene todos los temporizadores', async () => {
      await abrirPanel();
      pulsar(`[data-instancia="${DESCONECTADO.instancia}"] [data-mostrar-qr]`);
      await esperar();
      pulsar('[data-volver]');
      await esperar();
      expect(en('[data-lista]')).not.toBeNull();
      const qr = pedidosQr().length;
      const lista = lecturasLista().length;
      await esperar(400);
      expect(pedidosQr().length).toBe(qr);
      expect(lecturasLista().length).toBe(lista);
    });

    it('cerrar el panel (Escape) en la vista del QR detiene todos los temporizadores', async () => {
      await abrirPanel();
      pulsar(`[data-instancia="${DESCONECTADO.instancia}"] [data-mostrar-qr]`);
      await esperar();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(panel()).toBeNull();
      const antes = llamadas.length;
      await esperar(400);
      expect(llamadas.length).toBe(antes);
    });

    it('a los maxMs: «El código caducó», deja de preguntar, y «Mostrar otro código» vuelve a empezar', async () => {
      cargarScript({ maxMs: 250 });
      await esperar(120);
      entrada()!.querySelector('a')!.click();
      await esperar();
      pulsar(`[data-instancia="${DESCONECTADO.instancia}"] [data-mostrar-qr]`);
      await esperar(400);
      expect(en('[data-nota-qr]')!.textContent).toBe('El código caducó');
      expect(en('img[data-qr]')!.hidden).toBeTrue();
      const otro = en<HTMLButtonElement>('[data-otro]')!;
      expect(otro.hidden).toBeFalse();
      const antes = llamadas.length;
      await esperar(300);
      expect(llamadas.length).withContext('nunca para siempre').toBe(antes);
      otro.click();
      await esperar();
      expect(pedidosQr().length).toBeGreaterThan(0);
      expect(pedidosQr()[pedidosQr().length - 1].url).toBe(`${API}/${DESCONECTADO.instancia}/qr`);
      expect(en('img[data-qr]')!.hidden).toBeFalse();
      expect(en<HTMLButtonElement>('[data-otro]')!.hidden).toBeTrue();
    });

    it('un qr que no empieza por data:image/ no se pinta', async () => {
      servidor.qr = { status: 200, cuerpo: { estado: 'connecting', qr: 'https://atacante.invalid/qr.png' } };
      await abrirPanel();
      pulsar(`[data-instancia="${DESCONECTADO.instancia}"] [data-mostrar-qr]`);
      await esperar();
      const img = en<HTMLImageElement>('img[data-qr]')!;
      expect(img.hidden).toBeTrue();
      expect(img.hasAttribute('src')).toBeFalse();
      expect(en('[data-estado-qr]')!.textContent).toContain('No llegó un código válido');
      const v = g.__negocioNumerosQr!.qrValido;
      expect(v(QR_PNG)).toBeTrue();
      expect(v('javascript:alert(1)')).toBeFalse();
      expect(v(' data:image/png;base64,x')).toBeFalse();
      expect(v('data:text/html,<script>1</script>')).toBeFalse();
      expect(v(null)).toBeFalse();
    });

    it('un 502 de /qr se dice tal cual y se sigue intentando', async () => {
      servidor.qr = { status: 502, cuerpo: { mensaje: 'El servicio de WhatsApp no responde [EJEMPLO]' } };
      await abrirPanel();
      pulsar(`[data-instancia="${DESCONECTADO.instancia}"] [data-mostrar-qr]`);
      await esperar();
      expect(en('[data-estado-qr]')!.textContent).toBe('El servicio de WhatsApp no responde [EJEMPLO]');
      expect(en('[data-estado-qr]')!.hasAttribute('data-error-qr')).toBeTrue();
      const antes = pedidosQr().length;
      await esperar(200);
      expect(pedidosQr().length).toBeGreaterThan(antes);
    });
  });

  describe('cancelar sin escanear', () => {
    const NOMBRE = 'WhatsApp · Recepción [EJEMPLO]';

    it('el formulario y el QR dicen en llano que la línea solo aparece en Chatwoot al conectarse', async () => {
      await abrirPanel();
      pulsar('[data-conectar]');
      await esperar(10);
      expect(en('#negocio-numeros-qr-nombre-ayuda')!.textContent).toContain('La bandeja aparece en Chatwoot cuando escanees el código y el número quede conectado.');
      pulsar('[data-cancelar]');
      await esperar(10);
      await crearNumero();
      const explica = en('[data-explica-bandeja]')!;
      expect(explica.hidden).toBeFalse();
      expect(explica.textContent).toBe('La línea aparece en Chatwoot solo cuando el número queda conectado. Si cancelas o cierras sin escanear, no queda nada creado.');
      expect(en<HTMLButtonElement>('[data-cancelar-qr]')!.hidden).toBeFalse();
      expect(en<HTMLButtonElement>('[data-volver]')!.hidden).withContext('no se vuelve dejándolo a medias').toBeTrue();
    });

    it('«Cancelar» hace el POST al momento, vuelve a la lista con el aviso y deja de preguntar', async () => {
      await abrirPanel();
      await crearNumero();
      pulsar('[data-cancelar-qr]');
      await esperar();
      expect(cancelaciones()).toEqual([`POST ${API}/${NUEVA}/cancelar`]);
      expect(en('[data-lista]')).not.toBeNull();
      expect(en('[data-aviso]')!.textContent).toBe(`Se canceló «${NOMBRE}». No quedó nada en Chatwoot.`);
      const qr = pedidosQr().length;
      await esperar(400);
      expect(pedidosQr().length).withContext('ya no pide el QR').toBe(qr);
      // Cerrar después no lo vuelve a cancelar.
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(cancelaciones().length).toBe(1);
    });

    it('cerrar sin escanear (✕ o Escape) también lo cancela, una vez', async () => {
      await abrirPanel();
      await crearNumero();
      pulsar('[data-cerrar]');
      expect(panel()).toBeNull();
      expect(cancelaciones()).toEqual([`POST ${API}/${NUEVA}/cancelar`]);
      entrada()!.querySelector('a')!.click();
      await esperar();
      await crearNumero();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(cancelaciones().length).toBe(2);
    });

    it('un error al cancelar se dice tal cual y se puede repetir; un 409 (escaneó justo antes) enseña «¡Conectado!»', async () => {
      await abrirPanel();
      await crearNumero();
      servidor.cancelar = { status: 502, cuerpo: { mensaje: 'Evolution API no responde [EJEMPLO]' } };
      pulsar('[data-cancelar-qr]');
      await esperar();
      expect(en('[data-estado-qr]')!.textContent).toBe('Evolution API no responde [EJEMPLO]');
      expect(en<HTMLButtonElement>('[data-cancelar-qr]')!.disabled).toBeFalse();
      servidor.cancelar = { status: 409, cuerpo: { mensaje: 'Este número ya se conectó [EJEMPLO]' } };
      pulsar('[data-cancelar-qr]');
      await esperar();
      expect(en('[data-conectado]')!.hidden).toBeFalse();
      expect(en<HTMLButtonElement>('[data-cancelar-qr]')!.hidden).toBeTrue();
      expect(en<HTMLButtonElement>('[data-volver]')!.hidden).toBeFalse();
    });

    it('conectado: sin «Cancelar», con «Volver a la lista»; cerrar no cancela nada', async () => {
      servidor.numeros.push({ instancia: NUEVA, nombre: NOMBRE, bandejaId: null, estado: 'connecting', numero: null, perfil: null });
      await abrirPanel();
      await crearNumero();
      servidor.numeros[3].estado = 'open';
      await esperar(120);
      expect(en('[data-conectado]')!.hidden).toBeFalse();
      expect(en<HTMLButtonElement>('[data-cancelar-qr]')!.hidden).toBeTrue();
      expect(en<HTMLButtonElement>('[data-volver]')!.hidden).toBeFalse();
      expect(en('[data-explica-bandeja]')!.hidden).toBeTrue();
      pulsar('[data-cerrar]');
      expect(cancelaciones()).toEqual([]);
    });

    it('«Mostrar QR» de un número que ya estaba: sin «Cancelar»; cerrar no lo borra', async () => {
      await abrirPanel();
      pulsar(`[data-instancia="${ESPERANDO.instancia}"] [data-mostrar-qr]`);
      await esperar();
      expect(en<HTMLButtonElement>('[data-cancelar-qr]')!.hidden).toBeTrue();
      expect(en<HTMLButtonElement>('[data-volver]')!.hidden).toBeFalse();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(cancelaciones()).toEqual([]);
    });
  });

  describe('desconectar', () => {
    it('pide confirmación explícita antes del POST; «Cancelar» no hace nada', async () => {
      await abrirPanel();
      pulsar(`[data-instancia="${CONECTADO.instancia}"] [data-desconectar]`);
      await esperar(10);
      expect(en('[data-consecuencia]')!.textContent).toBe('Las asesoras dejarán de recibir los mensajes de este número hasta que se vuelva a escanear.');
      expect(llamadas.some((l) => l.url.endsWith('/desconectar'))).withContext('todavía no').toBeFalse();
      expect(document.activeElement).withContext('el foco, en lo seguro').toBe(en('[data-cancelar]'));
      pulsar('[data-cancelar]');
      await esperar(10);
      expect(en('[data-lista]')).not.toBeNull();
      expect(llamadas.some((l) => l.url.endsWith('/desconectar'))).toBeFalse();
    });

    it('«Sí, desconectar» hace el POST y la lista vuelve con el número desconectado', async () => {
      await abrirPanel();
      pulsar(`[data-instancia="${CONECTADO.instancia}"] [data-desconectar]`);
      await esperar(10);
      pulsar('[data-si]');
      await esperar(120);
      const post = llamadas.find((l) => l.url.endsWith('/desconectar'))!;
      expect(post.metodo).toBe('POST');
      expect(post.url).toBe(`${API}/${CONECTADO.instancia}/desconectar`);
      expect(en('[data-aviso]')!.textContent).toContain('quedó desconectado');
      expect(fila(CONECTADO.instancia)!.querySelector('[data-chip]')!.textContent).toBe('Desconectado');
    });

    it('un error al desconectar se dice tal cual y no sale de la confirmación', async () => {
      servidor.desconectar = { status: 502, cuerpo: { errores: { general: 'No se pudo desconectar [EJEMPLO]' } } };
      await abrirPanel();
      pulsar(`[data-instancia="${CONECTADO.instancia}"] [data-desconectar]`);
      await esperar(10);
      pulsar('[data-si]');
      await esperar();
      expect(en('[data-error-confirmar]')!.textContent).toBe('No se pudo desconectar [EJEMPLO]');
      expect(en('[data-si]')).not.toBeNull();
    });
  });

  describe('quitar número', () => {
    const escribir = (texto: string) => {
      const input = en<HTMLInputElement>('[data-confirmacion]')!;
      input.value = texto;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const posts = () => llamadas.filter((l) => l.url.endsWith('/quitar') && l.metodo === 'POST');

    it('está en cada fila, también en la desconectada; «Desconectar» sigue solo en la conectada', async () => {
      await abrirPanel();
      for (const n of [CONECTADO, ESPERANDO, DESCONECTADO]) {
        const b = fila(n.instancia)!.querySelector('[data-quitar]')!;
        expect(b.tagName).toBe('BUTTON');
        expect(b.textContent).toBe('Quitar número');
      }
      expect(fila(DESCONECTADO.instancia)!.querySelector('[data-desconectar]')).toBeNull();
    });

    it('pide los conteos y los dice; sin escribir el nombre no se puede; «Cancelar» no borra nada', async () => {
      await abrirPanel();
      pulsar(`[data-instancia="${DESCONECTADO.instancia}"] [data-quitar]`);
      await esperar();
      const get = llamadas.find((l) => l.url.endsWith('/quitar'))!;
      expect(get.metodo).toBe('GET');
      expect(get.url).toBe(`${API}/${DESCONECTADO.instancia}/quitar`);
      expect(en('[data-consecuencia-quitar]')!.textContent).toBe('Se borrarán 12 conversaciones y 3 leads de este número. No se puede deshacer.');
      expect(document.activeElement).withContext('el foco, en el campo del nombre').toBe(en('[data-confirmacion]'));
      expect(en<HTMLButtonElement>('[data-si-quitar]')!.disabled).toBeTrue();
      escribir('Línea sur');
      expect(en<HTMLButtonElement>('[data-si-quitar]')!.disabled).toBeTrue();
      pulsar('[data-cancelar]');
      await esperar(10);
      expect(en('[data-lista]')).not.toBeNull();
      expect(posts().length).toBe(0);
    });

    it('en singular: «1 conversación y 1 lead»', async () => {
      servidor.resumenQuitar = { status: 200, cuerpo: { nombre: DESCONECTADO.nombre, conversaciones: 1, leads: 1, contactos: 1 } };
      await abrirPanel();
      pulsar(`[data-instancia="${DESCONECTADO.instancia}"] [data-quitar]`);
      await esperar();
      expect(en('[data-consecuencia-quitar]')!.textContent).toBe('Se borrarán 1 conversación y 1 lead de este número. No se puede deshacer.');
    });

    it('con el nombre escrito (sin contar mayúsculas) hace el POST con lo escrito y vuelve a la lista sin el número', async () => {
      await abrirPanel();
      pulsar(`[data-instancia="${DESCONECTADO.instancia}"] [data-quitar]`);
      await esperar();
      escribir(`  ${DESCONECTADO.nombre.toUpperCase()} `);
      expect(en<HTMLButtonElement>('[data-si-quitar]')!.disabled).toBeFalse();
      pulsar('[data-si-quitar]');
      await esperar(120);
      expect(posts().length).toBe(1);
      expect(posts()[0]!.url).toBe(`${API}/${DESCONECTADO.instancia}/quitar`);
      expect(posts()[0]!.cuerpo).toEqual({ confirmacion: `  ${DESCONECTADO.nombre.toUpperCase()} ` });
      expect(en('[data-aviso]')!.textContent).toBe('«WhatsApp · Línea sur [EJEMPLO]» se quitó: se borraron 12 conversaciones y 3 leads.');
      expect(fila(DESCONECTADO.instancia)).toBeNull();
    });

    it('a medias: enseña qué quedó hecho y deja repetir; repetir termina', async () => {
      servidor.quitar = [{ status: 200, cuerpo: A_MEDIAS }, { status: 200, cuerpo: QUITADO }];
      await abrirPanel();
      pulsar(`[data-instancia="${DESCONECTADO.instancia}"] [data-quitar]`);
      await esperar();
      escribir(DESCONECTADO.nombre);
      pulsar('[data-si-quitar]');
      await esperar();
      const pasos = Array.from(panel()!.querySelectorAll('[data-informe-quitar] [data-paso]')).map((li) => [li.getAttribute('data-paso'), li.getAttribute('data-estado')]);
      expect(pasos).toEqual([['desconectar', 'hecho'], ['chatwoot', 'fallo'], ['crm', 'pendiente'], ['evolution', 'pendiente']]);
      expect(en('[data-informe-quitar]')!.textContent).toContain('Chatwoot respondió 500 al borrar la bandeja.');
      expect(en('[data-error-quitar]')!.textContent).toContain('Volver a intentar');
      const otra = en<HTMLButtonElement>('[data-si-quitar]')!;
      expect(otra.textContent).toBe('Volver a intentar');
      expect(otra.disabled).withContext('lo escrito se conserva').toBeFalse();
      otra.click();
      await esperar(120);
      expect(posts().length).toBe(2);
      expect(en('[data-aviso]')!.textContent).toContain('se quitó');
    });

    it('un 422 de la confirmación o un error del CRM se dicen tal cual y no salen de la vista', async () => {
      servidor.quitar = [{ status: 422, cuerpo: { mensaje: 'x', errores: { confirmacion: 'Para confirmar, escribe el nombre [EJEMPLO]' } } }];
      await abrirPanel();
      pulsar(`[data-instancia="${DESCONECTADO.instancia}"] [data-quitar]`);
      await esperar();
      escribir(DESCONECTADO.nombre);
      pulsar('[data-si-quitar]');
      await esperar();
      expect(en('[data-error-quitar]')!.textContent).toBe('Para confirmar, escribe el nombre [EJEMPLO]');
      expect(en('[data-si-quitar]')).not.toBeNull();
    });

    it('si el CRM no da los conteos, no se ofrece borrar', async () => {
      servidor.resumenQuitar = { status: 422, cuerpo: { mensaje: 'Esa bandeja de Chatwoot no es una línea por QR de este número: no se toca.' } };
      await abrirPanel();
      pulsar(`[data-instancia="${DESCONECTADO.instancia}"] [data-quitar]`);
      await esperar();
      expect(en('[data-error-quitar]')!.textContent).toBe('Esa bandeja de Chatwoot no es una línea por QR de este número: no se toca.');
      expect(en('[data-si-quitar]')).toBeNull();
      expect(en('[data-confirmacion]')).toBeNull();
    });

    it('los nombres del servidor no se interpretan como HTML', async () => {
      const malo = '<img src=x onerror="window.__malo=1">[EJEMPLO]';
      servidor.numeros = [{ ...DESCONECTADO, nombre: malo }];
      servidor.resumenQuitar = { status: 200, cuerpo: { nombre: malo, conversaciones: 0, leads: 0, contactos: 0 } };
      await abrirPanel();
      pulsar(`[data-instancia="${DESCONECTADO.instancia}"] [data-quitar]`);
      await esperar();
      expect(panel()!.querySelector('img')).toBeNull();
      expect(panel()!.textContent).toContain(malo);
    });
  });

  it('numeroLegible: el número con espacios; lo que no es número, tal cual', async () => {
    cargarScript();
    await esperar();
    const f = g.__negocioNumerosQr!.numeroLegible;
    expect(f('573001112233')).toBe('+57 300 111 2233');
    expect(f('573001112233@s.whatsapp.net')).toBe('+57 300 111 2233');
    expect(f('14155550100')).toBe('+14155550100');
    expect(f('[EJEMPLO]')).toBe('[EJEMPLO]');
  });

  it('detener() quita la entrada, el panel y los temporizadores', async () => {
    await abrirPanel();
    await crearNumero();
    g.__negocioNumerosQr!.detener();
    expect(entrada()).toBeNull();
    expect(panel()).toBeNull();
    const antes = llamadas.length;
    await esperar(300);
    expect(llamadas.length).toBe(antes);
  });
});
