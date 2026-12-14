/**
 * CHATWOOT-UI: `public/chatwoot/ficha-contacto.js`, la «Ficha» del panel «Contacto» de Chatwoot, en un
 * navegador real (Karma, ChromeHeadless) sobre un DOM sintético con la forma del de Chatwoot v4.17.1, sacado de su código:
 * ContactPanel.vue (`div.w-full` > SidebarActionsHeader, ContactInfo y `div.list-group` > Draggable > una `div` por
 * sección), AccordionItem.vue (`div.text-sm` > `button.drag-handle` > … > `h5` con el título) y FeatureToggle.vue (las
 * macros van dentro de otra `div`). Los títulos, de app/javascript/dashboard/i18n/locale/{es,en}/conversation.json.
 *
 * FICHA v2: jerarquía «alertas → Para agendar → Datos de la persona → Cliente (plegado)», ✔/✖ y «faltan N»,
 * clic en un dato = copiarlo, «Copiar todo» sin el resumen de la IA, completar en sitio (Enter guarda, Esc cancela, 422 junto
 * al campo) contra `PATCH /api/chatwoot-botones/ficha/datos`.
 *
 * LLENAR-IA-9NOV («Si le dan clic al número o a los datos, ellos deberían poder editarlos»; decisión «Clic en
 * el dato = editar»): en «Datos de la persona», clic en un dato editable = editarlo; copiar, con el botón siempre visible
 * de cada dato; un dato no editable se sigue copiando con el clic; el celular se edita si el CRM lo manda `editable: true`
 * y dice «Número de WhatsApp» con `fuente: 'whatsapp'`; un `chatwoot:<id>` nunca se pinta.
 *
 * Cada regla, una prueba que falla si se quita: apagada no toca nada; con la ficha cargada se ocultan 7 secciones
 * y solo ellas («Conversaciones anteriores» se queda a la vista, EVAL-ANDRES); con error o sin el DOM
 * esperado se ve el panel de siempre; los datos van como texto; al cambiar de
 * conversación nunca quedan datos de la anterior; al CRM solo va el número de la conversación, con la sesión de Chatwoot.
 * Ninguna prueba sale a la red. Datos inventados ([EJEMPLO], .invalid, +5700…).
 */

// Módulo propio (sin esto, sus constantes chocarían con las de botones-ia.spec.ts en el ámbito global).
export {};

interface Global {
  __negocioFichaContacto?: { detener(): void; textoParaCopiar(f: unknown): string };
  __negocioFichaContactoSrc?: string;
  /** vuelve a mostrar temperatura, autorizaciones y el enlace al CRM en «Cliente». */
  NEGOCIO_FICHA_CLIENTE_COMPLETA?: boolean;
}

interface Campo {
  clave: string;
  etiqueta: string;
  valor: string | null;
  obligatorio: boolean;
  editable: boolean;
  opciones?: string[];
  edad?: number;
  cumpleMes?: boolean;
}

const SRC = 'https://crm.ejemplo.invalid/chatwoot/ficha-contacto.js';
const API = 'https://crm.ejemplo.invalid/api/chatwoot-botones/ficha';
const API_DATOS = 'https://crm.ejemplo.invalid/api/chatwoot-botones/ficha/datos';
const API_ETAPA = 'https://crm.ejemplo.invalid/api/chatwoot-botones/ficha/etapa';
const API_TEMPERATURA = 'https://crm.ejemplo.invalid/api/chatwoot-botones/ficha/temperatura';
const API_LLENAR = 'https://crm.ejemplo.invalid/api/chatwoot-botones/ficha/llenar-ia';
const API_PASAR = 'https://crm.ejemplo.invalid/api/chatwoot-botones/ficha/pasar-a-cliente';
const API_LLAMADA = 'https://crm.ejemplo.invalid/api/chatwoot-botones/ficha/llamada';
const API_TAREA = 'https://crm.ejemplo.invalid/api/chatwoot-botones/ficha/tarea';
const API_DOCUMENTOS = 'https://crm.ejemplo.invalid/api/chatwoot-botones/ficha/documentos';
const SESION = { 'access-token': 'tok-sesion-ejemplo', client: 'cli-ejemplo', uid: 'asesora@ejemplo.invalid', 'token-type': 'Bearer' };

const SECCIONES_ES = [
  'Acciones de conversación',
  'Participantes de la conversación',
  'Macros',
  'Información de la conversación',
  'Atributos de contacto',
  'Conversaciones anteriores',
  'Notas de contacto',
  'Adjuntos',
];
const SECCIONES_EN = ['Conversation Actions', 'Conversation participants', 'Macros', 'Conversation Information', 'Contact Attributes', 'Previous Conversations', 'Contact Notes', 'Attachments'];
/**
 * (EVAL-ANDRES): con la ficha a la vista, «Conversaciones anteriores»
 * NO se oculta. Es el único camino de la asesora al historial de un cliente que vuelve (la bandeja 4 abre una
 * conversación nueva tras una resuelta y el menú «Contactos» está oculto).
 */
const ANTERIORES = ['Conversaciones anteriores', 'Previous Conversations'];
const OCULTAS_ES = SECCIONES_ES.filter((t) => !ANTERIORES.includes(t));
const OCULTAS_EN = SECCIONES_EN.filter((t) => !ANTERIORES.includes(t));

const OPCIONES = ['CC', 'CE', 'PA', 'TI'];
/** Los campos de la persona en el orden del contrato, con sus valores. Los totales se calculan, no se teclean. */
function datosDe(valores: Record<string, string | null>, editable = true, extra: Partial<Campo> = {}) {
  const def: [string, string, boolean, string[]?][] = [
    ['nombres', 'Nombres', true],
    ['primer_apellido', 'Primer apellido', true],
    ['segundo_apellido', 'Segundo apellido', false],
    ['tipo_documento', 'Tipo de documento', true, OPCIONES],
    ['documento', 'Documento', true],
    ['fecha_nacimiento', 'Fecha de nacimiento', false],
    ['celular', 'Celular', false],
    ['correo', 'Correo', false],
    ['direccion', 'Dirección', false],
  ];
  const campos: Campo[] = def.map(([clave, etiqueta, obligatorio, opciones]) => ({
    clave,
    etiqueta,
    valor: valores[clave] ?? null,
    obligatorio,
    editable: editable && clave !== 'celular',
    ...(opciones ? { opciones } : {}),
    ...(clave === 'fecha_nacimiento' ? extra : {}),
  }));
  const vacio = (c: Campo) => c.valor === null || c.valor === '';
  return { editable, aviso: editable ? null : 'Este lead ya se convirtió en cliente: completa sus datos en la ficha del cliente en el CRM.', campos, faltan: campos.filter(vacio).length, faltanObligatorios: campos.filter((c) => c.obligatorio && vacio(c)).length };
}

const DATOS = {
  nombres: 'Laura',
  primer_apellido: 'Ejemplo',
  segundo_apellido: 'Prueba',
  tipo_documento: 'CC',
  documento: '1000000001',
  fecha_nacimiento: '1990-03-14',
  celular: '+570000000101',
  correo: null,
  direccion: 'Calle [EJEMPLO] 1-2',
};

const RESUMEN_IA = 'Agente de IA: paso esta conversación a una persona. Por qué: Pregunta delicada. Resumen del agente: tiene una alergia [EJEMPLO].';

/** CRM-ANUNCIO: el anuncio de la conversación 816 (id y titular reales; no son datos de una persona). */
const ID_ANUNCIO = '120252817492100202';
const TITULAR_ANUNCIO = 'Programa Corporativo con soporte y proyección';
const URL_ANUNCIO = 'https://fb.me/cZtWfZ0l2';
const CLID = 'ARAkLkA8rmlFeiCktEJQ-CTWA-CLID-EJEMPLO';
const ORIGEN = { tipo: 'anuncio', anuncioId: ID_ANUNCIO, titular: TITULAR_ANUNCIO, url: URL_ANUNCIO, tipoMedio: 'video', fecha: '2026-11-01T14:58:42.000Z', fuente: 'lead' };

const FICHA = {
  activo: true,
  conversacion: 42,
  persona: { tipo: 'cliente', nombre: 'Laura Ejemplo', estado: 'activo', rutaCrm: '/panel/clientes?ficha=p-1' },
  contacto: { nombre: 'Laura WhatsApp', telefono: '+570000000101' },
  intereses: ['Bótox', 'labios'],
  citas: {
    proxima: { inicio: '2026-11-06T15:00:00.000Z', tipo: 'asesoria', estado: 'confirmada_local', profesional: 'Profesional [EJEMPLO]' },
    lista: [
      { inicio: '2026-11-06T15:00:00.000Z', tipo: 'asesoria', estado: 'confirmada_local', profesional: 'Profesional [EJEMPLO]' },
      { inicio: '2025-10-20T15:00:00.000Z', tipo: 'servicio', estado: 'asistio', profesional: null },
    ],
  },
  pipeline: [{ pipeline: 'Contact center [EJEMPLO]', etapa: 'Asesoría agendada', desde: '2026-10-30T15:00:00.000Z' }],
  temperatura: 'caliente',
  consentimientoDatos: { estado: 'aceptado', fecha: '2026-10-29T15:00:00.000Z' },
  autorizacionComercial: 'aceptada',
  resumenTraspaso: { texto: RESUMEN_IA, linea: 'Pregunta delicada · servicio de ejemplo; día jueves', fecha: '2026-10-31T14:00:00.000Z' },
  notas: { texto: 'Prefiere la tarde [EJEMPLO]', gestiones: [{ fecha: '2026-10-30T16:00:00.000Z', tipo: 'llamada_saliente', resultado: 'contesto', nota: 'Confirmó [EJEMPLO]' }] },
  alertas: [] as { clave: string; texto: string }[],
  agendar: {
    servicio: 'Consultoría estratégica [EJEMPLO]',
    profesionalPreferido: 'Profesional [EJEMPLO]',
    cupoIa: null as null | Record<string, unknown>,
    cita: { inicio: '2026-11-06T15:00:00.000Z', tipo: 'asesoria', estado: 'confirmada_local', profesional: 'Profesional [EJEMPLO]', confirmoCliente: false },
    valor: { montoCop: 150000, motivo: 'antigua_2_a_3', texto: 'Vino hace 2 a 3 años: 50 %' },
    pago: { montoCop: 75000, estado: 'pago_pendiente_validacion', fecha: '2026-10-31T16:00:00.000Z' },
  },
  antiguedad: { ultimaAtencion: '2024-03-10T15:00:00.000Z', tramo: '2_a_3' },
  datosPersona: datosDe(DATOS, true, { edad: 36, cumpleMes: false }),
};

const g = window as unknown as Global;
const fetchReal = window.fetch.bind(window);
const esperar = (ms = 80) => new Promise<void>((r) => setTimeout(r, ms));
let codigo = '';
let rutaOriginal = '';
let contenedor: HTMLElement;
let pedidos: { url: string; metodo: string; cabeceras: Record<string, string>; cuerpo: unknown }[] = [];
/** Lo que responde el CRM por conversación (o un código de error) y al PATCH. */
let respuestas: Record<string, { codigo: number; cuerpo: unknown }>;
let respuestaPatch: (cuerpo: { conversacion: number; campos: Record<string, string | null> }) => { codigo: number; cuerpo: unknown };
/** lo que responde el CRM al PATCH de la etapa y al de la temperatura. */
let respuestaCliente: Record<string, (cuerpo: any) => { codigo: number; cuerpo: unknown }>;
/** lo que responde el CRM a «Llenar con IA». */
let respuestaLlenar: (cuerpo: any) => { codigo: number; cuerpo: unknown };
/** lo que responde el CRM a «Pasar a cliente». */
let respuestaPasar: (cuerpo: any) => { codigo: number; cuerpo: unknown };
/** Lo que responde el CRM a registrar una llamada y a crear o cerrar una tarea. */
let respuestaSeguimiento: (url: string, metodo: string, cuerpo: any) => { codigo: number; cuerpo: unknown };
/** «Enviar documento»: lo que responde el CRM a la lista y al envío. */
let respuestaDocumentos: (url: string, metodo: string, cuerpo: any) => { codigo: number; cuerpo: unknown };
/** Respuestas que se retienen hasta que la prueba suelte su promesa («GET 42», «PATCH», «POST» o «PATCH <url>»). */
let retener: Record<string, Promise<void>>;
function retenida(): { promesa: Promise<void>; soltar: () => void } {
  let soltar = () => undefined as void;
  const promesa = new Promise<void>((r) => (soltar = r));
  return { promesa, soltar };
}

function seccion(titulo: string, envoltura = true): string {
  const acordeon =
    '<div class="text-sm"><button class="flex items-center select-none w-full rounded-lg drag-handle">' +
    `<div class="flex justify-between"><span class="inline-block w-5"></span><h5 class="text-n-slate-12 text-sm mb-0">${titulo}</h5></div>` +
    '<div class="flex flex-row"><div class="flex justify-end w-3"></div></div></button>' +
    `<div class="outline outline-1 outline-n-weak" data-contenido>contenido de ${titulo}</div></div>`;
  // Acciones y participantes llevan `.conversation--actions`; Macros va dentro de FeatureToggle (otra div).
  return envoltura ? `<div class="${/acciones|actions|participant/i.test(titulo) ? 'conversation--actions' : ''}" data-seccion="${titulo}">${acordeon}</div>` : acordeon;
}

/** ContactInfo.vue (v4.17.1): avatar, nombre (h3), los enlaces «info» y al perfil del contacto, las filas y los botones. */
const CONTACT_INFO =
  '<div class="relative items-center w-full p-4" data-contact-info><div class="flex flex-col w-full gap-2">' +
  '<div class="flex flex-row justify-between"><span class="avatar">L</span></div>' +
  '<div class="flex items-center w-full min-w-0 gap-2"><h3 class="text-base">Laura WhatsApp</h3>' +
  '<a href="/app/accounts/1/contacts/7" target="_blank" rel="noopener nofollow noreferrer" class="leading-3"><span class="i-lucide-external-link"></span></a></div>' +
  '<div class="flex flex-col"><a href="tel:+570000000101">+570000000101</a></div>' +
  '<div class="flex items-center w-full mt-0.5 gap-2"><button>nueva</button><button>editar</button><button>fusionar</button></div></div></div>';

function panel(titulos: string[] = SECCIONES_ES, extra = '', contactInfo = CONTACT_INFO): string {
  return (
    '<div class="bg-n-surface-2 h-full overflow-hidden flex flex-col"><div class="flex flex-1 overflow-auto"><div class="w-full" data-panel>' +
    '<div class="flex items-center justify-between px-4 py-2 border-b border-n-weak h-12"><div class="flex items-center"><span class="font-medium">Contacto</span></div></div>' +
    contactInfo +
    '<div class="px-2 pb-8 list-group"><div class="flex flex-col gap-3">' +
    titulos.map((t) => seccion(t)).join('') +
    extra +
    '</div></div></div></div></div>'
  );
}

function conSesion(): void {
  document.cookie = `cw_d_session_info=${encodeURIComponent(JSON.stringify(SESION))}; path=/`;
}

function cargarScript(): void {
  g.__negocioFichaContactoSrc = SRC;
  const s = document.createElement('script');
  s.textContent = codigo;
  document.head.appendChild(s);
  s.remove();
}

/** F5: lo que devuelve Chatwoot en GET …/contacts/:id/conversations. */
let historialContacto: { id: number; inbox_id: number; status: string; last_activity_at: number }[] = [];
/** lo que devuelve Chatwoot al buscar contactos, y cómo responde la unión. */
let busquedaContactos: Record<string, unknown>[] = [];
let unionResponde = 200;

async function abrir(cuerpo: unknown = FICHA): Promise<HTMLElement> {
  respuestas['42'] = { codigo: 200, cuerpo };
  contenedor.innerHTML = panel();
  cargarScript();
  await esperar();
  return ficha()!;
}

/** Detiene el script cargado (para volver a montarlo en la misma prueba). */
function quitarScript(): void {
  g.__negocioFichaContacto?.detener();
  delete g.__negocioFichaContacto;
}

const ficha = () => document.getElementById('negocio-ficha-contacto');
const visible = (el: Element | null) => !!el && getComputedStyle(el).display !== 'none';
const seccionDe = (titulo: string) => document.querySelector(`[data-seccion="${titulo}"]`);
const campo = (nombre: string) => ficha()?.querySelector(`[data-campo="${nombre}"]`)?.textContent ?? null;
const personaDe = (clave: string) => ficha()!.querySelector(`[data-persona="${clave}"]`) as HTMLElement | null;
const anuncio = () => ficha()!.querySelector('[data-anuncio]')!.textContent ?? '';
const clic = (sel: string) => (ficha()!.querySelector(sel) as HTMLElement).click();
const tecla = (el: Element, key: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
/** Los espacios que no parten línea se leen como espacios normales. */
const plano = (t: string | null | undefined) => String(t ?? '').replace(/[\u00a0\u202f]/g, ' ');

describe('ficha-contacto.js (la ficha del panel «Contacto» de Chatwoot, CHATWOOT-UI, ficha v2)', () => {
  let copiado: string[];

  beforeAll(async () => {
    const r = await fetchReal('/chatwoot/ficha-contacto.js');
    expect(r.ok).withContext('el script se sirve desde public/').toBeTrue();
    codigo = await r.text();
    rutaOriginal = window.location.pathname + window.location.search;
  });

  beforeEach(() => {
    // la vista por defecto ya no lleva temperatura, autorizaciones ni enlace al CRM; estas pruebas los encienden
    // (la prueba «quita esto de la vista» lo apaga).
    g.NEGOCIO_FICHA_CLIENTE_COMPLETA = true;
    pedidos = [];
    copiado = [];
    respuestas = { '42': { codigo: 200, cuerpo: FICHA } };
    respuestaPatch = () => ({ codigo: 500, cuerpo: { mensaje: 'sin respuesta preparada' } });
    respuestaCliente = {};
    respuestaLlenar = () => ({ codigo: 500, cuerpo: { mensaje: 'sin respuesta preparada' } });
    respuestaPasar = () => ({ codigo: 500, cuerpo: { mensaje: 'sin respuesta preparada' } });
    respuestaSeguimiento = () => ({ codigo: 500, cuerpo: { mensaje: 'sin respuesta preparada' } });
    respuestaDocumentos = () => ({ codigo: 500, cuerpo: { mensaje: 'sin respuesta preparada' } });
    retener = {};
    contenedor = document.createElement('div');
    document.body.appendChild(contenedor);
    conSesion();
    history.pushState(null, '', '/app/accounts/1/conversations/42');
    spyOn(navigator.clipboard, 'writeText').and.callFake((t: string) => {
      copiado.push(t);
      return Promise.resolve();
    });
    spyOn(window, 'fetch').and.callFake((entrada: RequestInfo | URL, init: RequestInit = {}) => {
      const url = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
      const metodo = init.method ?? 'GET';
      const cuerpo = typeof init.body === 'string' ? JSON.parse(init.body) : null;
      pedidos.push({ url, metodo, cabeceras: (init.headers ?? {}) as Record<string, string>, cuerpo });
      const conv = metodo === 'GET' && url.startsWith(API + '?') ? new URL(url).searchParams.get('conversacion') ?? '' : '';
      const espera = retener[`${metodo} ${url}`] ?? retener[metodo === 'PATCH' || metodo === 'POST' ? metodo : `GET ${conv}`] ?? Promise.resolve();
      return espera.then(() => {
        let r: { codigo: number; cuerpo: unknown };
        if (metodo === 'PATCH' && url === API_DATOS) r = respuestaPatch(cuerpo);
        else if (metodo === 'PATCH' && respuestaCliente[url]) r = respuestaCliente[url]!(cuerpo);
        else if (metodo === 'POST' && url === API_LLENAR) r = respuestaLlenar(cuerpo);
        else if (metodo === 'POST' && url === API_PASAR) r = respuestaPasar(cuerpo);
        else if (url === API_LLAMADA || url === API_TAREA) r = respuestaSeguimiento(url, metodo, cuerpo);
        else if (url.startsWith(API_DOCUMENTOS)) r = respuestaDocumentos(url, metodo, cuerpo);
        else if (metodo === 'GET' && url.startsWith(API + '?')) r = respuestas[conv] ?? { codigo: 403, cuerpo: { mensaje: 'Chatwoot no te deja ver esta conversación.' } };
        // F5: las otras conversaciones del contacto y los nombres de las líneas (API de Chatwoot, mismo origen).
        else if (metodo === 'GET' && /^\/api\/v1\/accounts\/1\/contacts\/\d+\/conversations$/.test(url)) r = { codigo: 200, cuerpo: { payload: historialContacto } };
        else if (metodo === 'GET' && url.startsWith('/api/v1/accounts/1/contacts/search?')) r = { codigo: 200, cuerpo: { payload: busquedaContactos } };
        else if (metodo === 'POST' && url === '/api/v1/accounts/1/actions/contact_merge') r = { codigo: unionResponde, cuerpo: {} };
        else if (metodo === 'GET' && url === '/api/v1/accounts/1/inboxes') r = { codigo: 200, cuerpo: { payload: [{ id: 4, name: 'WhatsApp 300 [EJEMPLO]' }, { id: 6, name: 'WhatsApp 304 [EJEMPLO]' }] } };
        else r = { codigo: 404, cuerpo: {} };
        return new Response(JSON.stringify(r.cuerpo), { status: r.codigo, headers: { 'Content-Type': 'application/json' } });
      });
    });
  });

  afterEach(() => {
    delete g.NEGOCIO_FICHA_CLIENTE_COMPLETA;
    g.__negocioFichaContacto?.detener();
    delete g.__negocioFichaContacto;
    document.getElementById('negocio-ficha-contacto-estilo')?.remove();
    contenedor.remove();
    document.cookie = 'cw_d_session_info=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
    history.replaceState(null, '', rutaOriginal);
  });

  // ───────────────────────────── lo que ya funcionaba ─────────────────────────────

  it('apagada en el CRM ({activo:false}): no pone nada y no oculta nada', async () => {
    respuestas['42'] = { codigo: 200, cuerpo: { activo: false } };
    contenedor.innerHTML = panel();
    cargarScript();
    await esperar();
    expect(ficha()).toBeNull();
    SECCIONES_ES.forEach((t) => expect(visible(seccionDe(t))).withContext(t).toBeTrue());
  });

  it('cargada: la ficha va encima de las secciones (debajo del bloque del contacto) y oculta 7 secciones, y solo esas', async () => {
    contenedor.innerHTML = panel(SECCIONES_ES, seccion('Sección nueva de otra versión'));
    cargarScript();
    await esperar();
    const f = ficha()!;
    expect(f).not.toBeNull();
    expect(f.previousElementSibling!.hasAttribute('data-contact-info')).toBeTrue();
    expect(f.nextElementSibling!.classList.contains('list-group')).toBeTrue();
    expect(OCULTAS_ES.length).toBe(7);
    OCULTAS_ES.forEach((t) => expect(visible(seccionDe(t))).withContext(t).toBeFalse());
    expect(visible(seccionDe('Conversaciones anteriores'))).withContext('el historial del cliente se queda a la vista').toBeTrue();
    expect(visible(seccionDe('Sección nueva de otra versión'))).withContext('lo que no se reconoce se queda').toBeTrue();
    expect(visible(document.querySelector('[data-contact-info]'))).withContext('el bloque nativo del contacto se oculta').toBeFalse();
  });

  it('la ficha encierra sus textos solo para lector (.f-sr, absolutos) y no hace crecer la página (dos barras)', async () => {
    const f = await abrir();
    expect(getComputedStyle(f).position).toBe('relative');
    const sr = f.querySelectorAll('.f-sr');
    expect(sr.length).toBeGreaterThan(0);
    sr.forEach((e) => expect((e as HTMLElement).offsetParent).toBe(f));
  });

  it('también con Chatwoot en inglés (los títulos de en)', async () => {
    contenedor.innerHTML = panel(SECCIONES_EN);
    cargarScript();
    await esperar();
    OCULTAS_EN.forEach((t) => expect(visible(seccionDe(t))).withContext(t).toBeFalse());
    expect(visible(seccionDe('Previous Conversations'))).withContext('el historial del cliente se queda a la vista').toBeTrue();
  });

  it('al CRM solo va el número de la conversación, con la sesión de Chatwoot (X-Cw-*)', async () => {
    await abrir();
    expect(pedidos.length).toBe(1);
    expect(pedidos[0].url).toBe(`${API}?conversacion=42`);
    expect(pedidos[0].cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
    expect(pedidos[0].cabeceras['X-Cw-Uid']).toBe('asesora@ejemplo.invalid');
  });

  it('los datos van como texto: un nombre con HTML no crea elementos', async () => {
    const malo = '<img src=x onerror="window.__xss=1">';
    await abrir({ ...FICHA, datosPersona: datosDe({ ...DATOS, nombres: malo }) });
    expect(ficha()!.querySelector('img')).toBeNull();
    expect(personaDe('nombres')!.textContent).toContain(malo);
  });

  it('falla segura: si el CRM falla (403/500), se ven las secciones nativas, la ficha dice por qué y ofrece «Reintentar»', async () => {
    respuestas['42'] = { codigo: 403, cuerpo: { mensaje: 'Chatwoot no te deja ver esta conversación.' } };
    contenedor.innerHTML = panel();
    cargarScript();
    await esperar();
    expect(ficha()!.querySelector('[data-error]')!.textContent).toContain('Chatwoot no te deja ver esta conversación.');
    expect(ficha()!.querySelector('[data-reintentar]')).not.toBeNull();
    SECCIONES_ES.forEach((t) => expect(visible(seccionDe(t))).withContext(t).toBeTrue());
  });

  it('falla segura: si el DOM de Chatwoot cambia (sin la lista de secciones), no pone nada ni oculta nada', async () => {
    contenedor.innerHTML = panel().replace('list-group', 'lista-renombrada');
    cargarScript();
    await esperar();
    expect(ficha()).toBeNull();
    SECCIONES_ES.forEach((t) => expect(visible(seccionDe(t))).withContext(t).toBeTrue());
    expect(document.querySelectorAll('[data-negocio-oculta], [data-negocio-oculto-contacto]').length).toBe(0);
    expect(visible(document.querySelector('[data-contact-info]'))).toBeTrue();
  });

  it('al cambiar de conversación no quedan datos de la anterior a la vista (mientras carga, «Cargando»)', async () => {
    await abrir();
    expect(personaDe('nombres')!.textContent).toContain('Laura');
    // La 43 no responde nunca.
    (window.fetch as jasmine.Spy).and.callFake(() => new Promise<Response>(() => undefined));
    history.pushState(null, '', '/app/accounts/1/conversations/43');
    contenedor.appendChild(document.createElement('span')); // Chatwoot repinta al cambiar de ruta
    await esperar();
    expect(ficha()!.textContent).not.toContain('Laura');
    expect(ficha()!.textContent).toContain('Cargando');
  });

  it('fuera de una conversación, no hay ficha y nada oculto', async () => {
    history.pushState(null, '', '/app/accounts/1/contacts');
    contenedor.innerHTML = panel();
    cargarScript();
    await esperar();
    expect(ficha()).toBeNull();
    expect(pedidos.length).toBe(0);
    SECCIONES_ES.forEach((t) => expect(visible(seccionDe(t))).withContext(t).toBeTrue());
  });

  // ───────────────────────────── jerarquía ─────────────────────────────

  it('jerarquía: alertas → «Cliente» → «Datos de la persona» → «Para agendar», y «Cliente» siempre abierto, sin plegar («deja la sección de etapa fija, que no se deba abrir»)', async () => {
    const f = await abrir({ ...FICHA, alertas: [{ clave: 'consulta_negocio', texto: 'Consulta negocio pendiente [EJEMPLO].' }] });
    const orden = ['[data-alertas]', '[data-seccion="cliente"]', '[data-seccion="persona"]', '[data-seccion="agendar"]'].map((s) => f.querySelector(s)!);
    orden.forEach((el, i) => expect(el).withContext(`bloque ${i}`).not.toBeNull());
    for (let i = 1; i < orden.length; i++) {
      expect(orden[i - 1].compareDocumentPosition(orden[i]) & Node.DOCUMENT_POSITION_FOLLOWING).withContext(`bloque ${i}`).toBeTruthy();
    }
    expect(f.querySelector('[data-cliente]')).withContext('sin botón para plegar').toBeNull();
    expect((f.querySelector('[data-panel-cliente]') as HTMLElement).hidden).toBeFalse();
    expect(campo('Etapa')).withContext('la etapa se ve sin abrir nada').not.toBeNull();
  });

  it('«Para agendar»: servicio, profesional, la cita en hora del negocio con su estado, el valor y el pago', async () => {
    await abrir();
    expect(campo('Servicio')).toContain('Consultoría estratégica [EJEMPLO]');
    expect(campo('Profesional')).toContain('Profesional [EJEMPLO]');
    const cita = plano(campo('Cita'));
    // 15:00 UTC = 10:00 a. m. en hora del negocio (UTC−5), viernes 6 de noviembre.
    expect(cita).toMatch(/vie 6 nov( 2026)? · 10:00 a\. m\./);
    expect(cita).toContain('Asesoría · Profesional [EJEMPLO]');
    expect(cita).toContain('Confirmada');
    expect(cita).toContain('Sin confirmar por el cliente');
    expect(plano(campo('Valor'))).toContain('$ 150.000');
    expect(plano(campo('Valor'))).toContain('Vino hace 2 a 3 años: 50 %');
    expect(plano(campo('Pago'))).toContain('$ 75.000');
    expect(campo('Pago')).toContain('Por validar');
  });

  it('el porqué del valor no repite el monto que ya se ve (textos del CRM)', async () => {
    const casos: [number, string, string][] = [
      [150000, '$150.000 (50 %): la atendieron hace 2 a 3 años; podría abonarse al servicio.', '50 %: la atendieron hace 2 a 3 años; podría abonarse al servicio.'],
      [0, 'Gratis: la atendieron hace menos de 2 años.', 'La atendieron hace menos de 2 años.'],
      [300000, '$300.000 (cliente nueva).', 'Cliente nueva.'],
    ];
    for (const [montoCop, texto, porque] of casos) {
      await abrir({ ...FICHA, agendar: { ...FICHA.agendar, valor: { montoCop, motivo: 'nueva', texto } } });
      const valor = ficha()!.querySelector('[data-campo="Valor"]')!;
      expect(valor.querySelector('.f-meta')!.textContent).withContext(texto).toBe(porque);
      g.__negocioFichaContacto?.detener();
      delete g.__negocioFichaContacto;
    }
  });

  it('el cupo de la IA dice cuándo vence; un lead nuevo sin datos ve «Sin definir», «Sin cupo ni cita»…', async () => {
    const vence = new Date(Date.now() + 3 * 3600_000).toISOString();
    await abrir({ ...FICHA, agendar: { ...FICHA.agendar, cita: null, cupoIa: { inicio: '2026-11-04T19:00:00.000Z', estado: 'apartada', vence, servicio: null } } });
    expect(plano(campo('Cupo de la IA'))).toMatch(/mié 4 nov( 2026)? · 2:00 p\. m\./);
    expect(campo('Cupo de la IA')).toContain('Apartado');
    expect(campo('Cupo de la IA')).toContain('Vence');
    g.__negocioFichaContacto?.detener();
    delete g.__negocioFichaContacto;
    await abrir({
      ...FICHA,
      persona: { tipo: 'lead', nombre: '', estado: 'nuevo', rutaCrm: '/panel/leads?ficha=l-1' },
      intereses: [],
      agendar: { servicio: null, profesionalPreferido: null, cupoIa: null, cita: null, valor: null, pago: null },
      datosPersona: datosDe({}, false),
    });
    expect(campo('Servicio')).toBe('Sin definir');
    expect(campo('Cita')).toBe('Sin cupo ni cita');
    expect(campo('Pago')).toBe('Sin pago');
  });

  it('alertas: solo si las hay, y las de bloqueo (riesgo vital) arriba', async () => {
    let f = await abrir();
    expect(f.querySelector('[data-alertas]')).withContext('sin alertas no hay bloque').toBeNull();
    g.__negocioFichaContacto?.detener();
    delete g.__negocioFichaContacto;
    f = await abrir({
      ...FICHA,
      alertas: [
        { clave: 'ia_apagada', texto: 'La IA está apagada en esta conversación.' },
        { clave: 'riesgo_vital', texto: 'URGENTE: riesgo vital [EJEMPLO].' },
      ],
    });
    const claves = Array.from(f.querySelectorAll('[data-alerta]')).map((a) => a.getAttribute('data-alerta'));
    expect(claves).toEqual(['riesgo_vital', 'ia_apagada']);
    expect(f.querySelector('[data-alerta="riesgo_vital"]')!.getAttribute('data-tono')).toBe('bloqueo');
    expect(f.querySelector('[data-alerta="ia_apagada"]')!.getAttribute('data-tono')).toBe('pendiente');
  });

  // ───────────────────────────── datos de la persona ─────────────────────────────

  it('«Datos de la persona»: ✔/✖ por dato y la cuenta «faltan N» (con los obligatorios)', async () => {
    const f = await abrir();
    const faltan = FICHA.datosPersona.faltan;
    expect(f.querySelector('[data-faltan]')!.textContent).toBe(`faltan ${faltan}`);
    expect(f.querySelectorAll('[data-persona][data-estado="falta"]').length).toBe(faltan);
    expect(personaDe('nombres')!.getAttribute('data-estado')).toBe('ok');
    expect(personaDe('correo')!.getAttribute('data-estado')).toBe('falta');
    expect(personaDe('correo')!.previousElementSibling!.textContent).toContain('Falta: ');
    // La cédula se ve completa; el celular, legible.
    expect(personaDe('documento')!.textContent).toContain('1.000.000.001');
    expect(plano(personaDe('celular')!.textContent)).toContain('+57 000 000 0101');
    // Sin un obligatorio, la cuenta lo dice.
    g.__negocioFichaContacto?.detener();
    delete g.__negocioFichaContacto;
    const sinDoc = datosDe({ ...DATOS, documento: null });
    await abrir({ ...FICHA, datosPersona: sinDoc });
    expect(ficha()!.querySelector('[data-faltan]')!.textContent).toBe(`faltan ${sinDoc.faltan} · 1 obligatorio`);
    expect(ficha()!.querySelector('[data-faltan]')!.getAttribute('data-tono')).toBe('bloqueo');
  });

  it('#36: la ficha de una conversación vista hace un momento no se pide otra vez al volver; dos pedidos a la vez, una petición', async () => {
    respuestas['43'] = { codigo: 200, cuerpo: { ...FICHA, conversacion: 43 } };
    await abrir();
    const gets = (n: string) => pedidos.filter((p) => p.metodo === 'GET' && p.url === `${API}?conversacion=${n}`).length;
    expect(gets('42')).toBe(1);
    history.pushState(null, '', '/app/accounts/1/conversations/43');
    contenedor.appendChild(document.createElement('span'));
    await esperar();
    expect(gets('43')).toBe(1);
    history.pushState(null, '', '/app/accounts/1/conversations/42');
    contenedor.appendChild(document.createElement('span'));
    await esperar();
    expect(gets('42')).withContext('vista hace un momento: la que ya estaba').toBe(1);
    expect(personaDe('nombres')!.textContent).toContain('Laura');
    // «Actualizar» sí la pide; dos veces seguidas, una sola petición en vuelo.
    const lenta = retenida();
    retener['GET 42'] = lenta.promesa;
    clic('[data-actualizar]');
    clic('[data-actualizar]');
    lenta.soltar();
    await esperar();
    expect(gets('42')).toBe(2);
  });

  it('LLENAR-IA-9NOV: el botón de copiar, siempre visible junto a cada dato lleno, copia el valor (tal cual), deja un «Copiado» discreto, lo anuncia y NO abre el editor', async () => {
    await abrir();
    const llenos = FICHA.datosPersona.campos.filter((c) => c.valor !== null).map((c) => c.clave);
    expect(Array.from(ficha()!.querySelectorAll('[data-copiar-dato]')).map((b) => b.getAttribute('data-copiar-dato'))).withContext('uno por dato lleno').toEqual(llenos);
    const b = ficha()!.querySelector('[data-copiar-dato="documento"]') as HTMLButtonElement;
    expect(b.getAttribute('aria-label')).toBe('Copiar Documento');
    expect(b.getAttribute('title')).toBe('Copiar');
    expect(b.querySelector('svg')).withContext('el icono «copy»').not.toBeNull();
    expect(visible(b) && getComputedStyle(b).opacity === '1').withContext('a la vista sin pasar el ratón').toBeTrue();
    b.click();
    await esperar();
    expect(copiado).toEqual(['1000000001']);
    expect(ficha()!.querySelector('[data-editor]')).withContext('copiar no edita').toBeNull();
    expect(personaDe('documento')!.querySelector('[data-copiado]')!.textContent).toBe('Copiado');
    expect(anuncio()).toContain('Copiado: Documento');
    clic('[data-copiar-dato="fecha_nacimiento"]');
    await esperar();
    expect(copiado[1]).toBe('14/03/1990');
  });

  it('«Copiar todo»: texto plano en el orden de la ficha y la agenda, SIN el resumen de la IA ni las notas', async () => {
    await abrir();
    clic('[data-copiar]');
    await esperar();
    expect(copiado.length).toBe(1);
    const t = copiado[0];
    const orden = ['Nombres: Laura', 'Primer apellido: Ejemplo', 'Tipo de documento: CC', 'Documento: 1000000001', 'Fecha de nacimiento: 14/03/1990', 'Correo: (falta)', 'Servicio: Consultoría estratégica [EJEMPLO]', 'Cita: ', 'Valor: $ 150.000', 'Pago: $ 75.000'];
    let antes = -1;
    for (const linea of orden) {
      const i = t.indexOf(linea);
      expect(i).withContext(linea).toBeGreaterThan(antes);
      antes = i;
    }
    expect(t).not.toContain('alergia');
    expect(t).not.toContain('Resumen');
    expect(t).not.toContain('Prefiere la tarde');
    expect(t).not.toMatch(/<[a-z]/i);
    expect(t).not.toMatch(/[\u00a0\u202f]/);
    expect(anuncio()).toContain('Copiado');
  });

  it('completar en sitio: «Completar» abre el campo, Enter guarda por PATCH con la sesión y repinta con la ficha que devuelve', async () => {
    respuestaPatch = (cuerpo) => ({ codigo: 200, cuerpo: { ...FICHA, datosPersona: datosDe({ ...DATOS, correo: cuerpo.campos['correo'] }) } });
    await abrir();
    clic('[data-completar="correo"]');
    await esperar();
    const entrada = ficha()!.querySelector('[data-entrada="correo"]') as HTMLInputElement;
    expect(entrada.type).toBe('email');
    expect(document.activeElement).withContext('el foco va al campo').toBe(entrada);
    entrada.value = 'laura@ejemplo.invalid';
    tecla(entrada, 'Enter');
    await esperar();
    const patch = pedidos.find((p) => p.metodo === 'PATCH')!;
    expect(patch.url).toBe(API_DATOS);
    expect(patch.cuerpo).toEqual({ conversacion: 42, campos: { correo: 'laura@ejemplo.invalid' } });
    expect(patch.cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
    expect(patch.cabeceras['X-Cw-Client']).toBe('cli-ejemplo');
    expect(personaDe('correo')!.getAttribute('data-estado')).toBe('ok');
    expect(personaDe('correo')!.textContent).toContain('laura@ejemplo.invalid');
    expect(ficha()!.querySelector('[data-editor]')).toBeNull();
    expect(anuncio()).toContain('Guardado: Correo');
    expect(document.activeElement?.getAttribute('data-foco')).toBe('valor:correo');
  });

  it('completar en sitio: Esc cancela sin llamar al CRM y el foco vuelve a «Completar»', async () => {
    await abrir();
    clic('[data-completar="correo"]');
    await esperar();
    const entrada = ficha()!.querySelector('[data-entrada="correo"]') as HTMLInputElement;
    entrada.value = 'algo';
    tecla(entrada, 'Escape');
    await esperar();
    expect(ficha()!.querySelector('[data-editor]')).toBeNull();
    expect(pedidos.filter((p) => p.metodo === 'PATCH').length).toBe(0);
    expect(document.activeElement?.getAttribute('data-foco')).toBe('editar:correo');
  });

  it('completar en sitio: un 422 se ve junto al campo, con su mensaje, sin perder lo escrito', async () => {
    respuestaPatch = () => ({ codigo: 422, cuerpo: { codigo: 'validacion', mensaje: 'Revisa los datos.', errores: { documento: 'El documento lleva solo dígitos: de 6 a 10.' } } });
    await abrir({ ...FICHA, datosPersona: datosDe({ ...DATOS, documento: null }) });
    clic('[data-completar="documento"]');
    await esperar();
    let entrada = ficha()!.querySelector('[data-entrada="documento"]') as HTMLInputElement;
    entrada.value = '12AB';
    tecla(entrada, 'Enter');
    await esperar();
    entrada = ficha()!.querySelector('[data-entrada="documento"]') as HTMLInputElement;
    const error = ficha()!.querySelector('[data-error-campo="documento"]')!;
    expect(error.textContent).toBe('El documento lleva solo dígitos: de 6 a 10.');
    expect(personaDe('documento')!.contains(error)).withContext('junto al campo').toBeTrue();
    expect(entrada.value).toBe('12AB');
    expect(entrada.getAttribute('aria-invalid')).toBe('true');
    expect(entrada.getAttribute('aria-describedby')).toContain(error.id);
    expect(document.activeElement).toBe(entrada);
    expect(anuncio()).toContain('El documento lleva solo dígitos');
  });

  it('completar en sitio: el tipo de documento es un select con las opciones; un valor existente se edita con un clic en el dato (LLENAR-IA-9NOV)', async () => {
    await abrir({ ...FICHA, datosPersona: datosDe({ ...DATOS, tipo_documento: null }) });
    clic('[data-completar="tipo_documento"]');
    await esperar();
    const select = ficha()!.querySelector('[data-entrada="tipo_documento"]') as HTMLSelectElement;
    expect(select.tagName).toBe('SELECT');
    expect(Array.from(select.options).map((o) => o.value).filter(Boolean)).toEqual(OPCIONES);
    tecla(select, 'Escape');
    await esperar();
    clic('[data-editar="nombres"]');
    await esperar();
    expect((ficha()!.querySelector('[data-entrada="nombres"]') as HTMLInputElement).value).toBe('Laura');
    expect(ficha()!.querySelector('[data-editar="celular"]')).withContext('con el celular de solo lectura (CRM anterior), no se edita').toBeNull();
  });

  it('sin persona en el CRM (o con un lead ya convertido) no ofrece «Completar» y la ficha dice por qué', async () => {
    await abrir({ ...FICHA, persona: null, datosPersona: datosDe({ celular: '+570000000101' }, false) });
    expect(ficha()!.querySelector('[data-tipo]')!.textContent).toBe('Sin ficha en el CRM');
    expect(ficha()!.querySelectorAll('[data-completar], [data-editar]').length).toBe(0);
    expect(ficha()!.querySelector('[data-aviso-persona]')!.textContent).toContain('ya se convirtió en cliente');
  });

  it('un lead sin convertir se completa desde la ficha (decisión «Guardarlos en el lead»)', async () => {
    await abrir({ ...FICHA, persona: { tipo: 'lead', nombre: '', estado: 'nuevo', rutaCrm: '/panel/leads?ficha=l-1' }, datosPersona: datosDe({ celular: '+570000000101' }, true) });
    expect(ficha()!.querySelector('[data-aviso-persona]')).toBeNull();
    expect(ficha()!.querySelector('[data-completar="nombres"]')).not.toBeNull();
    expect(ficha()!.querySelector('[data-completar="celular"]')).withContext('con el celular de solo lectura (CRM anterior), no se edita').toBeNull();
  });

  it('pasaporte (PA): el número lleva letras, se ve tal cual y el teclado no es numérico; con CC sí', async () => {
    await abrir({ ...FICHA, datosPersona: datosDe({ ...DATOS, tipo_documento: 'PA', documento: 'AB123456' }) });
    expect(personaDe('documento')!.textContent).toContain('AB123456');
    clic('[data-editar="documento"]');
    await esperar();
    const pa = ficha()!.querySelector('[data-entrada="documento"]') as HTMLInputElement;
    expect(pa.hasAttribute('inputmode')).toBeFalse();
    expect(pa.getAttribute('autocapitalize')).toBe('characters');
    tecla(pa, 'Escape');
    await esperar();
  });

  it('«Cliente»: lo que ya dio según la IA en una línea; el resumen completo solo con «Ver el resumen completo»', async () => {
    await abrir();
    const f = ficha()!;
    expect(f.querySelector('[data-linea-ia]')!.textContent).toBe('Pregunta delicada · servicio de ejemplo; día jueves');
    expect(f.querySelector('[data-resumen]')).toBeNull();
    clic('[data-ver-resumen]');
    await esperar();
    expect(ficha()!.querySelector('[data-resumen]')!.textContent).toBe(RESUMEN_IA);
    expect((ficha()!.querySelector('[data-panel-cliente]') as HTMLElement).hidden).toBeFalse();
    expect(campo('Temperatura')).toBe('Caliente');
    expect(campo('Autorización comercial')).toBe('Aceptada');
    expect(ficha()!.textContent).toContain('Llamada saliente · Contestó · Confirmó [EJEMPLO]');
    expect(ficha()!.querySelector('[data-bloque="crm"] a')!.getAttribute('href')).toBe('https://crm.ejemplo.invalid/panel/clientes?ficha=p-1');
  });

  // el resumen del caso que deja la IA en la ficha al cerrar cada tramo, en el mismo bloque, arriba.
  it('el resumen del caso va arriba del bloque, con su fecha; lo del paso a una persona sigue debajo', async () => {
    await abrir({ ...FICHA, resumenCaso: { texto: 'Busca un servicio de ejemplo; se le dieron los cupos del jueves y apartó uno.', fecha: '2026-11-21T15:00:00.000Z' } });
    const b = ficha()!.querySelector('[data-bloque="resumen"]')!;
    expect(b.querySelector('.f-bloque-titulo')!.textContent).toContain('Resumen del caso');
    expect(b.querySelector('[data-resumen-caso]')!.textContent).toBe('Busca un servicio de ejemplo; se le dieron los cupos del jueves y apartó uno.');
    expect(b.querySelector('[data-linea-ia]')!.textContent).toBe('Al pasarla a una persona: Pregunta delicada · servicio de ejemplo; día jueves');
  });

  it('con solo el resumen del caso (sin paso a una persona), el bloque sale igual y sin «ver más»', async () => {
    await abrir({ ...FICHA, resumenTraspaso: null, resumenCaso: { texto: 'Pregunta por plan premium; quedó pensándolo.', fecha: '2026-11-21T15:00:00.000Z' } });
    const b = ficha()!.querySelector('[data-bloque="resumen"]')!;
    expect(b.querySelector('[data-resumen-caso]')!.textContent).toBe('Pregunta por plan premium; quedó pensándolo.');
    expect(b.querySelector('[data-linea-ia]')).toBeNull();
    expect(b.querySelector('[data-ver-resumen]')).toBeNull();
  });

  it('«quita esto de la vista»: por defecto «Cliente» no muestra temperatura, «Datos personales», «Autorización comercial» ni el enlace al CRM; la etapa sigue', async () => {
    delete g.NEGOCIO_FICHA_CLIENTE_COMPLETA;
    await abrir();
    const f = ficha()!;
    for (const t of ['Temperatura', 'Datos personales', 'Autorización comercial']) expect(campo(t)).withContext(t).toBeNull();
    expect(f.querySelector('[data-bloque="crm"]')).toBeNull();
    expect(f.querySelector('[data-temperatura]')).toBeNull();
    expect(f.querySelector('[data-seccion="cliente"]')!.textContent).not.toContain('Caliente');
    expect(campo('Etapa')).withContext('Etapa').not.toBeNull();
    expect(f.querySelector('[data-linea-ia]')).withContext('lo que ya dio según la IA sigue').not.toBeNull();
  });

  // ───────────────────────────── auditoría F2 ─────────────────────────────

  it('F2-1: sin tipo, «Completar» el documento abre el tipo y el número juntos y Enter guarda los dos', async () => {
    respuestaPatch = (cuerpo) => ({ codigo: 200, cuerpo: { ...FICHA, datosPersona: datosDe({ ...DATOS, ...cuerpo.campos }) } });
    await abrir({ ...FICHA, datosPersona: datosDe({ ...DATOS, tipo_documento: null, documento: null }) });
    clic('[data-completar="documento"]');
    await esperar();
    const editor = ficha()!.querySelector('[data-editor="documento"]')!;
    const entradas = Array.from(editor.querySelectorAll('[data-entrada]')).map((x) => x.getAttribute('data-entrada'));
    expect(entradas).withContext('el tipo primero, en la misma línea').toEqual(['tipo_documento', 'documento']);
    const numero = editor.querySelector('[data-entrada="documento"]') as HTMLInputElement;
    expect(document.activeElement).withContext('el foco empieza en el que se pulsó').toBe(numero);
    expect(personaDe('tipo_documento')!.textContent).toContain('Se completa junto con Documento');
    const tipo = editor.querySelector('[data-entrada="tipo_documento"]') as HTMLSelectElement;
    tipo.value = 'CC';
    tipo.dispatchEvent(new Event('change', { bubbles: true }));
    numero.value = '1000000001';
    numero.dispatchEvent(new Event('input', { bubbles: true }));
    tecla(numero, 'Enter');
    await esperar();
    const patch = pedidos.find((x) => x.metodo === 'PATCH')!;
    expect(patch.cuerpo).toEqual({ conversacion: 42, campos: { tipo_documento: 'CC', documento: '1000000001' } });
    expect(personaDe('documento')!.getAttribute('data-estado')).toBe('ok');
    expect(anuncio()).toContain('Guardado: Tipo de documento y Documento');
  });

  it('F2-6: un 422 con el error en la otra clave de la pareja lo dice con su etiqueta (y la marca si está en el editor)', async () => {
    respuestaPatch = () => ({ codigo: 422, cuerpo: { codigo: 'validacion', mensaje: 'Revisa los datos marcados.', errores: { tipo_documento: 'Indica el tipo de documento.' } } });
    // Con el tipo puesto, el documento se edita solo: el error del tipo llega aparte.
    await abrir({ ...FICHA, datosPersona: datosDe({ ...DATOS, documento: null }) });
    clic('[data-completar="documento"]');
    await esperar();
    let numero = ficha()!.querySelector('[data-entrada="documento"]') as HTMLInputElement;
    numero.value = '1000000001';
    tecla(numero, 'Enter');
    await esperar();
    expect(ficha()!.querySelector('[data-error-campo="tipo_documento"]')!.textContent).toBe('Tipo de documento: Indica el tipo de documento.');
    numero = ficha()!.querySelector('[data-entrada="documento"]') as HTMLInputElement;
    expect(numero.hasAttribute('aria-invalid')).withContext('el número no es el del error').toBeFalse();
    expect(ficha()!.textContent).not.toContain('Revisa los datos marcados.');
    g.__negocioFichaContacto?.detener();
    delete g.__negocioFichaContacto;
    // Con los dos en el editor, el del error queda marcado y recibe el foco.
    await abrir({ ...FICHA, datosPersona: datosDe({ ...DATOS, tipo_documento: null, documento: null }) });
    clic('[data-completar="documento"]');
    await esperar();
    numero = ficha()!.querySelector('[data-entrada="documento"]') as HTMLInputElement;
    numero.value = '1000000001';
    numero.dispatchEvent(new Event('input', { bubbles: true }));
    tecla(numero, 'Enter');
    await esperar();
    const tipo = ficha()!.querySelector('[data-entrada="tipo_documento"]') as HTMLSelectElement;
    const error = ficha()!.querySelector('[data-error-campo="tipo_documento"]')!;
    expect(error.textContent).toBe('Tipo de documento: Indica el tipo de documento.');
    expect(tipo.getAttribute('aria-invalid')).toBe('true');
    expect(tipo.getAttribute('aria-describedby')).toContain(error.id);
    expect(document.activeElement).toBe(tipo);
    expect((ficha()!.querySelector('[data-entrada="documento"]') as HTMLInputElement).value).withContext('sin perder lo escrito').toBe('1000000001');
  });

  it('F2-10: si la ficha no se puede dibujar, pasa a error y se ven las secciones nativas (nunca «Cargando» sin panel)', async () => {
    await abrir({ ...FICHA, pipeline: [null] });
    expect(ficha()!.querySelector('[data-error]')!.textContent).toContain('no se pudo dibujar');
    expect(ficha()!.textContent).not.toContain('Cargando');
    SECCIONES_ES.forEach((t) => expect(visible(seccionDe(t))).withContext(t).toBeTrue());
  });

  it('F2-11: una respuesta TARDÍA de la conversación anterior (GET o PATCH) no se pinta en la actual', async () => {
    const OTRA = {
      ...FICHA,
      conversacion: 43,
      persona: { ...FICHA.persona, nombre: 'Marta Otra' },
      contacto: { nombre: 'Marta WhatsApp', telefono: '+570000000143' },
      datosPersona: datosDe({ ...DATOS, nombres: 'Marta' }),
    };
    // GET: la 42 tarda; la 43 llega antes.
    const lenta = retenida();
    retener['GET 42'] = lenta.promesa;
    respuestas['43'] = { codigo: 200, cuerpo: OTRA };
    contenedor.innerHTML = panel();
    cargarScript();
    await esperar();
    history.pushState(null, '', '/app/accounts/1/conversations/43');
    contenedor.appendChild(document.createElement('span'));
    await esperar();
    expect(personaDe('nombres')!.textContent).toContain('Marta');
    lenta.soltar();
    await esperar();
    expect(personaDe('nombres')!.textContent).withContext('la 42 llegó tarde').toContain('Marta');
    expect(ficha()!.textContent).not.toContain('Laura');
    g.__negocioFichaContacto?.detener();
    delete g.__negocioFichaContacto;
    // PATCH: se guarda en la 42, se cambia a la 43 y la respuesta del PATCH llega después.
    history.pushState(null, '', '/app/accounts/1/conversations/42');
    retener = {};
    const patch = retenida();
    retener['PATCH'] = patch.promesa;
    respuestaPatch = () => ({ codigo: 200, cuerpo: { ...FICHA, datosPersona: datosDe({ ...DATOS, correo: 'tarde@ejemplo.invalid' }) } });
    await abrir();
    clic('[data-completar="correo"]');
    await esperar();
    const correo = ficha()!.querySelector('[data-entrada="correo"]') as HTMLInputElement;
    correo.value = 'tarde@ejemplo.invalid';
    tecla(correo, 'Enter');
    await esperar();
    history.pushState(null, '', '/app/accounts/1/conversations/43');
    contenedor.appendChild(document.createElement('span'));
    await esperar();
    expect(personaDe('nombres')!.textContent).toContain('Marta');
    patch.soltar();
    await esperar();
    expect(ficha()!.textContent).not.toContain('tarde@ejemplo.invalid');
    expect(personaDe('nombres')!.textContent).toContain('Marta');
    expect(anuncio()).not.toContain('Guardado');
  });

  // ───────────────────────────── bloque nativo del contacto e identidad ─────────────────────────────

  it('el bloque nativo del contacto (ContactInfo) se oculta SOLO con la ficha lista: cargando la primera vez, a la vista', async () => {
    const lenta = retenida();
    retener['GET 42'] = lenta.promesa;
    contenedor.innerHTML = panel();
    cargarScript();
    await esperar();
    expect(ficha()!.textContent).toContain('Cargando');
    expect(visible(document.querySelector('[data-contact-info]'))).withContext('cargando, el nativo se ve').toBeTrue();
    lenta.soltar();
    await esperar();
    const bloque = document.querySelector('[data-contact-info]')!;
    expect(bloque.getAttribute('data-negocio-oculto-contacto')).toBe('1');
    expect(visible(bloque)).toBeFalse();
    expect((bloque.querySelector('h3') as HTMLElement).offsetParent).withContext('el nombre nativo no se pinta').toBeNull();
  });

  it('con un error del CRM, o con la ficha apagada, el bloque nativo del contacto se ve', async () => {
    respuestas['42'] = { codigo: 500, cuerpo: { mensaje: 'El CRM no respondió' } };
    contenedor.innerHTML = panel();
    cargarScript();
    await esperar();
    expect(ficha()!.querySelector('[data-error]')).not.toBeNull();
    expect(visible(document.querySelector('[data-contact-info]'))).toBeTrue();
    g.__negocioFichaContacto?.detener();
    delete g.__negocioFichaContacto;
    respuestas['42'] = { codigo: 200, cuerpo: { activo: false } };
    contenedor.innerHTML = panel();
    cargarScript();
    await esperar();
    expect(ficha()).toBeNull();
    expect(visible(document.querySelector('[data-contact-info]'))).toBeTrue();
  });

  it('sin la estructura esperada (el bloque no trae el enlace al perfil del contacto) se queda a la vista; la ficha sigue', async () => {
    const sinPerfil = CONTACT_INFO.replace('href="/app/accounts/1/contacts/7"', 'href="https://otra-cosa.invalid/"');
    respuestas['42'] = { codigo: 200, cuerpo: FICHA };
    contenedor.innerHTML = panel(SECCIONES_ES, '', sinPerfil);
    cargarScript();
    await esperar();
    expect(ficha()).not.toBeNull();
    OCULTAS_ES.forEach((t) => expect(visible(seccionDe(t))).withContext(t).toBeFalse());
    expect(visible(seccionDe('Conversaciones anteriores'))).toBeTrue();
    expect(visible(document.querySelector('[data-contact-info]'))).toBeTrue();
    expect(document.querySelectorAll('[data-negocio-oculto-contacto]').length).toBe(0);
  });

  it('la identidad arriba: el nombre del CRM (o el de Chatwoot), el teléfono legible que se copia tal cual, y el tipo', async () => {
    await abrir();
    const identidad = ficha()!.querySelector('[data-identidad]')!;
    expect(identidad.querySelector('[data-nombre]')!.textContent).toBe('Laura Ejemplo');
    expect(identidad.querySelector('[data-tipo]')!.textContent).toBe('Cliente · activo');
    const tel = identidad.querySelector('[data-foco="valor:telefono"]') as HTMLButtonElement;
    expect(plano(tel.textContent)).toBe('+57 000 000 0101');
    tel.click();
    await esperar();
    expect(copiado).toEqual(['+570000000101']);
    expect(anuncio()).toContain('Copiado: Teléfono');
    g.__negocioFichaContacto?.detener();
    delete g.__negocioFichaContacto;
    await abrir({ ...FICHA, persona: null, datosPersona: datosDe({ celular: '+570000000101' }, false) });
    expect(ficha()!.querySelector('[data-nombre]')!.textContent).withContext('sin persona, el nombre de Chatwoot').toBe('Laura WhatsApp');
    expect(ficha()!.querySelector('[data-tipo]')!.textContent).toBe('Sin ficha en el CRM');
    quitarScript();
    // Un lead sin nombre: Chatwoot pone el teléfono como nombre; arriba no se repite.
    await abrir({ ...FICHA, persona: { tipo: 'lead', nombre: '', estado: 'nuevo', rutaCrm: '/panel/leads?ficha=l-1' }, contacto: { nombre: '+57 000 000 0101', telefono: '+570000000101' } });
    expect(ficha()!.querySelector('[data-nombre]')!.textContent).toBe('Sin nombre');
    expect(ficha()!.querySelectorAll('[data-identidad] [data-foco="valor:telefono"]').length).toBe(1);
    quitarScript();
    // F5: quien escribe sin número (Instagram, Facebook, WhatsApp con usuario): el lead quedó con su id; se ve el nombre del perfil.
    await abrir({ ...FICHA, persona: { tipo: 'lead', nombre: '17841400000000001', estado: 'nuevo', rutaCrm: '/panel/leads?ficha=l-1' }, contacto: { nombre: 'Ana Perfil [EJEMPLO]', telefono: null } });
    expect(ficha()!.querySelector('[data-nombre]')!.textContent).toBe('Ana Perfil [EJEMPLO]');
    quitarScript();
    // Sin nombre en ningún lado: su usuario de la red.
    await abrir({ ...FICHA, persona: { tipo: 'lead', nombre: 'US.1234567890', estado: 'nuevo', rutaCrm: '/panel/leads?ficha=l-1' }, contacto: { nombre: '17841400000000001', telefono: null, usuario: 'ana.ejemplo' } });
    expect(ficha()!.querySelector('[data-nombre]')!.textContent).toBe('@ana.ejemplo');
  });

  it('F5: «Otras conversaciones» de la misma persona arriba, con su línea y estado, sin la abierta', async () => {
    historialContacto = [
      { id: 42, inbox_id: 6, status: 'open', last_activity_at: 1795000000 },
      { id: 17, inbox_id: 4, status: 'resolved', last_activity_at: 1790000000 },
      { id: 30, inbox_id: 6, status: 'resolved', last_activity_at: 1793000000 },
    ];
    await abrir({ ...FICHA, contacto: { nombre: 'Laura WhatsApp', telefono: '+570000000101', id: 77 } });
    await esperar();
    const lista = ficha()!.querySelector('[data-historial]')!;
    const filas = [...lista.querySelectorAll('a')];
    expect(filas.map((a) => a.getAttribute('data-conversacion'))).toEqual(['30', '17']);
    expect(filas[1].textContent).toContain('WhatsApp 300 [EJEMPLO]');
    expect(filas[1].textContent).toContain('Resuelta');
    expect(filas[0].getAttribute('href')).toBe('/app/accounts/1/conversations/30');
    const seccionHist = ficha()!.querySelector('[data-seccion="historial"]')!;
    // QA (#29): el mismo nombre que el bloque nativo, que se oculta mientras la ficha las lista todas.
    expect(seccionHist.querySelector('h4')!.textContent).toBe('Conversaciones anteriores (2)');
    expect(visible(seccionDe('Conversaciones anteriores'))).withContext('el nativo no repite la lista').toBeFalse();
    // Va antes que «Cliente».
    const orden = [...ficha()!.querySelectorAll('[data-seccion]')].map((x) => x.getAttribute('data-seccion'));
    expect(orden.indexOf('historial')).toBeLessThan(orden.indexOf('cliente'));
    // Con más de las que caben (8), el nativo se queda a la vista con las demás.
    quitarScript();
    historialContacto = Array.from({ length: 10 }, (_, i) => ({ id: 100 + i, inbox_id: 4, status: 'resolved', last_activity_at: 1790000000 + i }));
    await abrir({ ...FICHA, contacto: { nombre: 'Laura WhatsApp', telefono: '+570000000101', id: 77 } });
    await esperar();
    expect(ficha()!.querySelectorAll('[data-historial] a').length).toBe(8);
    expect(visible(seccionDe('Conversaciones anteriores'))).toBeTrue();
    historialContacto = [];
  });

  it('«Posible mismo contacto» con el mismo nombre y sin número; «Unir» pide confirmación y une en el que tiene teléfono', async () => {
    busquedaContactos = [
      { id: 77, name: 'Laura Gómez [EJEMPLO]', phone_number: '+570000000101' },
      { id: 90, name: 'laura gomez [ejemplo]', phone_number: null, additional_attributes: { social_whatsapp_user_name: 'laura.g' } },
      { id: 91, name: 'Laura Gómez [EJEMPLO]', phone_number: '+570000000202' },
      { id: 92, name: 'Laura Otra [EJEMPLO]', phone_number: null },
    ];
    await abrir({ ...FICHA, contacto: { nombre: 'Laura Gómez [EJEMPLO]', telefono: '+570000000101', id: 77 } });
    await esperar();
    const sec = ficha()!.querySelector('[data-seccion="duplicados"]')!;
    const filas = [...sec.querySelectorAll('[data-duplicado]')].map((x) => x.getAttribute('data-duplicado'));
    expect(filas).withContext('solo el del mismo nombre y sin número (no él mismo, ni otro con teléfono, ni otro nombre)').toEqual(['90']);
    clic('[data-duplicado="90"] [data-unir]');
    await esperar();
    expect(pedidos.filter((p) => p.url.endsWith('/actions/contact_merge')).length).withContext('nada sin confirmar').toBe(0);
    clic('[data-duplicado="90"] [data-unir-si]');
    await esperar();
    const union = pedidos.filter((p) => p.url.endsWith('/actions/contact_merge'));
    expect(union.length).toBe(1);
    expect(union[0].cuerpo).toEqual({ base_contact_id: 77, mergee_contact_id: 90 });
    expect(union[0].cabeceras['access-token']).toBeTruthy();
    busquedaContactos = [];
  });

  // ───────────────────────────── CRM-ANUNCIO: por dónde llegó ─────────────────────────────

  it('CRM-ANUNCIO: «Origen» debajo del servicio: «Anuncio: titular», el id, el medio y la fecha, y el enlace en otra pestaña', async () => {
    await abrir({ ...FICHA, origen: ORIGEN });
    const dd = ficha()!.querySelector('[data-origen]')!;
    expect(dd).withContext('hay fila «Origen»').not.toBeNull();
    expect(dd.closest('[data-seccion="agendar"]')).withContext('en «Para agendar»').not.toBeNull();
    const servicio = ficha()!.querySelector('[data-campo="Servicio"]')!;
    const profesional = ficha()!.querySelector('[data-campo="Profesional"]')!;
    expect(servicio.compareDocumentPosition(dd) & Node.DOCUMENT_POSITION_FOLLOWING).withContext('después del servicio').toBeTruthy();
    expect(dd.compareDocumentPosition(profesional) & Node.DOCUMENT_POSITION_FOLLOWING).withContext('antes del profesional').toBeTruthy();
    expect(dd.previousElementSibling!.textContent).toBe('Origen');
    expect(dd.querySelector('[data-foco="valor:origen"]')!.textContent).toBe('Anuncio: ' + TITULAR_ANUNCIO);
    expect(dd.querySelector('[data-anuncio-id]')!.textContent).toBe('Id ' + ID_ANUNCIO);
    expect(plano(dd.textContent)).toMatch(/Video · escribió el 1 nov( 2026)?/);
    const enlace = dd.querySelector('a[data-anuncio-enlace]') as HTMLAnchorElement;
    expect(enlace.getAttribute('href')).toBe(URL_ANUNCIO);
    expect(enlace.getAttribute('target')).toBe('_blank');
    expect(enlace.getAttribute('rel')!.split(' ')).toEqual(jasmine.arrayContaining(['noopener', 'noreferrer']));
    expect(enlace.textContent).toContain('(se abre en otra pestaña)');
  });

  it('CRM-ANUNCIO: el origen y su id se copian con un clic, y «Copiar todo» lleva «Origen» debajo del servicio', async () => {
    await abrir({ ...FICHA, origen: ORIGEN });
    const linea = 'Anuncio: ' + TITULAR_ANUNCIO + ' · id ' + ID_ANUNCIO + ' · ' + URL_ANUNCIO;
    clic('[data-foco="valor:origen"]');
    await esperar();
    expect(copiado).toEqual([linea]);
    expect(anuncio()).toContain('Copiado: Origen');
    clic('[data-foco="valor:anuncio-id"]');
    await esperar();
    expect(copiado[1]).toBe(ID_ANUNCIO);
    clic('[data-copiar]');
    await esperar();
    const t = copiado[2];
    const i = t.indexOf('Origen: ' + linea);
    expect(i).withContext('la línea del origen').toBeGreaterThan(t.indexOf('Servicio: '));
    expect(i).toBeLessThan(t.indexOf('Profesional: '));
    expect(g.__negocioFichaContacto!.textoParaCopiar({ ...FICHA, origen: ORIGEN })).toBe(t);
  });

  it('CRM-ANUNCIO: sin origen no hay fila ni línea; un origen raro no rompe nada ni pinta un enlace peligroso; el ctwa_clid ni se pinta ni se copia', async () => {
    await abrir();
    expect(ficha()!.querySelector('[data-origen]')).toBeNull();
    expect(g.__negocioFichaContacto!.textoParaCopiar(FICHA)).not.toContain('Origen');
    quitarScript();
    const malo = '<img src=x onerror="window.__xss=1">';
    const raro = { ...ORIGEN, titular: malo, url: 'javascript:alert(1)', tipoMedio: 'carrusel_raro', ctwa_clid: CLID, ctwaClid: CLID };
    await abrir({ ...FICHA, origen: raro });
    const dd = ficha()!.querySelector('[data-origen]')!;
    expect(dd.querySelector('a')).withContext('sin enlace si no es https').toBeNull();
    expect(ficha()!.querySelector('img')).toBeNull();
    expect(dd.textContent).toContain(malo);
    expect(ficha()!.textContent).not.toContain(CLID);
    clic('[data-copiar]');
    await esperar();
    expect(copiado[0]).not.toContain(CLID);
    expect(copiado[0]).not.toContain('javascript:');
    quitarScript();
    // Un id que no es de dígitos (o un origen que no es un anuncio): sin fila, y la ficha sale igual.
    for (const o of [{ ...ORIGEN, anuncioId: '12ab' }, { ...ORIGEN, tipo: 'otro' }, 'Anuncio: x', null]) {
      await abrir({ ...FICHA, origen: o });
      expect(ficha()!.querySelector('[data-error]')).withContext(String(o)).toBeNull();
      expect(ficha()!.querySelector('[data-origen]')).withContext(String(o)).toBeNull();
      expect(campo('Servicio')).toContain('Consultoría estratégica [EJEMPLO]');
      quitarScript();
    }
  });

  // ─────────────────────────────: la línea de WhatsApp por QR ─────────────────────────────

  it('una línea por QR sale como «Origen: WhatsApp QR · <línea>», como texto, se copia con un clic y va en «Copiar todo»', async () => {
    const LINEA = { tipo: 'linea_qr', linea: 'WhatsApp QR · Recepción [EJEMPLO]' };
    await abrir({ ...FICHA, origen: LINEA });
    const dd = ficha()!.querySelector('[data-origen]')!;
    expect(dd).withContext('hay fila «Origen»').not.toBeNull();
    expect(dd.hasAttribute('data-linea-qr')).toBeTrue();
    expect(dd.closest('[data-seccion="agendar"]')).withContext('en «Para agendar»').not.toBeNull();
    expect(dd.previousElementSibling!.textContent).toBe('Origen');
    expect(dd.querySelector('[data-foco="valor:origen"]')!.textContent).toBe(LINEA.linea);
    expect(dd.querySelector('a')).withContext('sin enlace').toBeNull();
    expect(dd.querySelector('[data-anuncio-id]')).withContext('sin id de anuncio').toBeNull();
    clic('[data-foco="valor:origen"]');
    await esperar();
    expect(copiado).toEqual([LINEA.linea]);
    expect(g.__negocioFichaContacto!.textoParaCopiar({ ...FICHA, origen: LINEA })).toContain('Origen: ' + LINEA.linea);
    quitarScript();
    // Un rótulo con marcado o saltos de línea se pinta como texto, en una línea; vacío, sin fila.
    await abrir({ ...FICHA, origen: { tipo: 'linea_qr', linea: 'WhatsApp QR · <b>x</b>\nfin' } });
    expect(ficha()!.querySelector('b')).toBeNull();
    expect(ficha()!.querySelector('[data-foco="valor:origen"]')!.textContent).toBe('WhatsApp QR · <b>x</b> fin');
    quitarScript();
    await abrir({ ...FICHA, origen: { tipo: 'linea_qr', linea: '  ' } });
    expect(ficha()!.querySelector('[data-origen]')).toBeNull();
    expect(ficha()!.querySelector('[data-error]')).toBeNull();
  });

  // ───────────────────────────── etapa y temperatura editables ─────────────────────────────

  describe('etapa y temperatura editables (decisión 2)', () => {
    const ETAPAS = [
      { id: 'e-general', nombre: 'General' },
      { id: 'e-potencial', nombre: 'potencial' },
      { id: 'e-asesoria', nombre: 'Asesoría' },
    ];
    const LEAD = {
      ...FICHA,
      persona: { tipo: 'lead', nombre: 'Sofía [EJEMPLO]', estado: 'nuevo', rutaCrm: '/panel/leads?ficha=l-1' },
      pipeline: [{ pipeline: 'Contact center', etapa: 'General', desde: '2026-11-03T15:00:00.000Z' }],
      temperatura: 'frio',
      temperaturaFijada: null as null | { por: string | null; en: string },
      editar: { temperatura: true, etapa: { pipelineId: 'p-1', pipeline: 'Contact center', actualId: 'e-general' as string | null, enOtroPipeline: false, etapas: ETAPAS } },
    };
    // QA (#28): la etapa es el desplegable propio (botón `role=combobox` + lista `role=listbox`), con el
    // valor elegido en `data-valor`.
    const selEtapa = () => ficha()!.querySelector('[data-etapa]') as HTMLButtonElement | null;
    const opcionesEtapa = () => Array.from(ficha()!.querySelectorAll('[data-desplegable="etapa"] [role="option"]')) as HTMLElement[];
    const boton = (nivel: string) => ficha()!.querySelector(`[data-temperatura="${nivel}"]`) as HTMLButtonElement | null;
    const elegir = (valor: string) => {
      selEtapa()!.click();
      const op = opcionesEtapa().find((o) => o.getAttribute('data-valor') === valor)!;
      op.click();
    };
    const parches = (url: string) => pedidos.filter((p) => p.metodo === 'PATCH' && p.url === url);

    it('sin `editar` (cliente, sin verificar, CRM anterior): etapa y temperatura de solo lectura, como siempre', async () => {
      await abrir();
      expect(selEtapa()).toBeNull();
      expect(boton('caliente')).toBeNull();
      expect(campo('Etapa')).toContain('Contact center [EJEMPLO] › Asesoría agendada');
      expect(campo('Temperatura')).toContain('Caliente');
    });

    it('la etapa es un desplegable con las etapas del pipeline estandarizado; al cambiarla, PATCH con la etapa que vio y repinta con la ficha que devuelve', async () => {
      respuestaCliente[API_ETAPA] = () => ({
        codigo: 200,
        cuerpo: { ...LEAD, pipeline: [{ pipeline: 'Contact center', etapa: 'potencial', desde: '2026-11-04T15:00:00.000Z' }], editar: { ...LEAD.editar, etapa: { ...LEAD.editar.etapa, actualId: 'e-potencial' } } },
      });
      await abrir(LEAD);
      const s = selEtapa()!;
      expect(s.tagName).toBe('BUTTON');
      expect(s.getAttribute('role')).toBe('combobox');
      expect(s.textContent).toBe('General');
      expect(opcionesEtapa().map((o) => o.textContent)).toEqual(['General', 'potencial', 'Asesoría']);
      expect(s.getAttribute('data-valor')).toBe('e-general');
      // #28: a lo ancho (la etiqueta arriba): la fila ocupa las dos columnas.
      expect(s.closest('dd')!.classList.contains('f-ancha')).toBeTrue();
      elegir('e-potencial');
      await esperar();
      const p = parches(API_ETAPA);
      expect(p.length).toBe(1);
      expect(p[0].cuerpo).toEqual({ conversacion: 42, etapaId: 'e-potencial', desdeEtapaId: 'e-general' });
      expect(p[0].cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
      expect(selEtapa()!.getAttribute('data-valor')).toBe('e-potencial');
      expect(anuncio()).toContain('Etapa cambiada a potencial.');
    });

    it('sin etapa todavía: «Sin etapa: elige una» y el PATCH dice que la vio sin etapa (null); elegir la misma no manda nada', async () => {
      const sinEtapa = { ...LEAD, pipeline: [], editar: { ...LEAD.editar, etapa: { ...LEAD.editar.etapa, actualId: null } } };
      respuestaCliente[API_ETAPA] = () => ({ codigo: 200, cuerpo: LEAD });
      await abrir(sinEtapa);
      expect(selEtapa()!.textContent).toBe('Sin etapa: elige una');
      expect(opcionesEtapa().length).withContext('el texto de «sin etapa» no es una opción').toBe(3);
      // Abrir y cerrar con Esc no manda nada.
      selEtapa()!.click();
      tecla(selEtapa()!, 'Escape');
      await esperar();
      expect(parches(API_ETAPA).length).toBe(0);
      elegir('e-general');
      await esperar();
      expect(parches(API_ETAPA)[0].cuerpo).toEqual({ conversacion: 42, etapaId: 'e-general', desdeEtapaId: null });
    });

    it('corrección (c): un lead de una bandeja que el CRM no gestiona (`editar: null` con `motivoNoEditable`): solo lectura y el motivo bajo la etapa', async () => {
      const motivo = 'Esta conversación es de una bandeja que el CRM aún no gestiona: la etapa y la temperatura no se cambian desde aquí.';
      await abrir({ ...LEAD, pipeline: [], editar: null, motivoNoEditable: motivo });
      expect(selEtapa()).toBeNull();
      expect(boton('caliente')).toBeNull();
      expect(ficha()!.querySelector('[data-no-editable]')!.textContent).toBe(motivo);
      expect(plano(campo('Etapa'))).toContain('Sin pipeline');
      // Sin motivo (cliente, sin verificar, CRM anterior), como siempre: nada más bajo la etapa.
      quitarScript();
      await abrir({ ...LEAD, editar: null, motivoNoEditable: null });
      expect(ficha()!.querySelector('[data-no-editable]')).toBeNull();
    });

    it('#28: el desplegable de la etapa se maneja con el teclado (flechas, Enter, Esc) y sus teclas no llegan a Chatwoot', async () => {
      respuestaCliente[API_ETAPA] = () => ({ codigo: 200, cuerpo: LEAD });
      await abrir(LEAD);
      const b = selEtapa()!;
      const lista = ficha()!.querySelector('[data-desplegable="etapa"] [role="listbox"]') as HTMLElement;
      const aChatwoot = jasmine.createSpy('atajo de Chatwoot');
      document.addEventListener('keydown', aChatwoot);
      expect(lista.hidden).toBeTrue();
      expect(b.getAttribute('aria-expanded')).toBe('false');
      tecla(b, 'ArrowDown');
      expect(lista.hidden).withContext('la flecha abre la lista').toBeFalse();
      expect(b.getAttribute('aria-expanded')).toBe('true');
      expect(b.getAttribute('aria-activedescendant')).toBe(opcionesEtapa()[0].id);
      expect(opcionesEtapa()[0].getAttribute('aria-selected')).toBe('true');
      tecla(b, 'ArrowDown');
      tecla(b, 'ArrowDown');
      expect(b.getAttribute('aria-activedescendant')).toBe(opcionesEtapa()[2].id);
      tecla(b, 'Home');
      expect(b.getAttribute('aria-activedescendant')).toBe(opcionesEtapa()[0].id);
      tecla(b, 'Escape');
      expect(lista.hidden).withContext('Esc cierra sin elegir').toBeTrue();
      tecla(b, 'p'); // una letra: la primera que empieza por ella
      expect(lista.hidden).toBeFalse();
      expect(b.getAttribute('aria-activedescendant')).toBe(opcionesEtapa()[1].id);
      tecla(b, 'Enter');
      await esperar();
      expect(parches(API_ETAPA)[0].cuerpo).toEqual({ conversacion: 42, etapaId: 'e-potencial', desdeEtapaId: 'e-general' });
      expect(aChatwoot).not.toHaveBeenCalled();
      document.removeEventListener('keydown', aChatwoot);
    });

    it('en otro pipeline (`enOtroPipeline`): sin desplegable, solo lectura «Ahora: X › Y» (corrección 3 de la auditoría)', async () => {
      const enOtro = {
        ...LEAD,
        pipeline: [{ pipeline: 'Marketing [EJEMPLO]', etapa: 'Otra', desde: '2026-11-02T15:00:00.000Z' }],
        editar: { ...LEAD.editar, etapa: { ...LEAD.editar.etapa, actualId: null, enOtroPipeline: true } },
      };
      await abrir(enOtro);
      expect(selEtapa()).toBeNull();
      expect(ficha()!.querySelector('[data-otro-pipeline]')!.textContent).toBe('Ahora: Marketing [EJEMPLO] › Otra');
      expect(plano(campo('Etapa'))).toContain('Desde 2 nov');
      // La temperatura sigue editable.
      expect(boton('caliente')).not.toBeNull();
      expect(parches(API_ETAPA).length).toBe(0);
    });

    it('409 (otra persona la movió): el error queda bajo la etapa y se relee la ficha', async () => {
      respuestaCliente[API_ETAPA] = () => ({ codigo: 409, cuerpo: { mensaje: 'Otra persona movió esta tarjeta mientras tanto. Recarga para ver dónde está.' } });
      await abrir(LEAD);
      const gets = () => pedidos.filter((p) => p.metodo === 'GET').length;
      const antes = gets();
      elegir('e-asesoria');
      await esperar(150);
      expect(ficha()!.querySelector('[data-error-cliente="etapa"]')!.textContent).toContain('Otra persona movió esta tarjeta');
      expect(selEtapa()!.getAttribute('aria-invalid')).toBe('true');
      expect(gets()).toBe(antes + 1);
    });

    it('422 (teléfono sin verificar, por ejemplo): el aviso del CRM bajo la fila; nada cambia', async () => {
      respuestaCliente[API_TEMPERATURA] = () => ({ codigo: 422, cuerpo: { mensaje: 'x', errores: { general: 'El teléfono de este contacto no coincide con el de su WhatsApp.' } } });
      await abrir(LEAD);
      boton('caliente')!.click();
      await esperar();
      expect(ficha()!.querySelector('[data-error-cliente="temperatura"]')!.textContent).toContain('no coincide con el de su WhatsApp');
      expect(campo('Temperatura')).toContain('Frío');
    });

    it('temperatura: tres botones; uno la FIJA (PATCH con el nivel) y se ve «Fijada por <nombre>, <fecha>», el botón marcado y «Volver a automática»', async () => {
      respuestaCliente[API_TEMPERATURA] = (c) => ({
        codigo: 200,
        cuerpo: { ...LEAD, temperatura: c.nivel, temperaturaFijada: { por: 'Asesora [EJEMPLO]', en: '2026-11-04T15:00:00.000Z' } },
      });
      await abrir(LEAD);
      expect(['frio', 'tibio', 'caliente'].map((n) => boton(n)!.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false']);
      expect(campo('Temperatura')).toContain('Automática');
      expect(ficha()!.querySelector('[data-automatica]')).toBeNull();
      boton('caliente')!.click();
      await esperar();
      expect(parches(API_TEMPERATURA)[0].cuerpo).toEqual({ conversacion: 42, nivel: 'caliente' });
      expect(boton('caliente')!.getAttribute('aria-pressed')).toBe('true');
      expect(plano(campo('Temperatura'))).toContain('Fijada por Asesora [EJEMPLO], 4 nov');
      expect(anuncio()).toContain('Temperatura fijada: Caliente.');
      // El mismo nivel ya fijado no manda nada.
      boton('caliente')!.click();
      await esperar();
      expect(parches(API_TEMPERATURA).length).toBe(1);
    });

    it('cada petición lleva un número (auditoría): una temperatura que responde después de «Actualizar» no pinta lo que trae y suelta los botones', async () => {
      const r = retenida();
      retener['PATCH'] = r.promesa;
      respuestaCliente[API_TEMPERATURA] = () => ({ codigo: 200, cuerpo: { ...LEAD, temperatura: 'caliente', temperaturaFijada: { por: 'Asesora [EJEMPLO]', en: '2026-11-04T15:00:00.000Z' } } });
      await abrir(LEAD);
      boton('caliente')!.click();
      await esperar();
      respuestas['42'] = { codigo: 200, cuerpo: { ...LEAD, temperatura: 'tibio' } };
      clic('[data-actualizar]');
      await esperar();
      r.soltar();
      await esperar();
      expect(boton('caliente')!.getAttribute('aria-pressed')).withContext('la respuesta vieja no pinta').toBe('false');
      expect(plano(campo('Temperatura'))).not.toContain('Fijada por');
      boton('caliente')!.click();
      await esperar();
      expect(parches(API_TEMPERATURA).length).withContext('los botones quedaron libres').toBe(2);
    });

    it('y un dato guardado que responde DESPUÉS de fijar la temperatura no tapa la temperatura', async () => {
      const lento = retenida();
      retener[`PATCH ${API_DATOS}`] = lento.promesa;
      respuestaPatch = (c) => ({ codigo: 200, cuerpo: { ...LEAD, datosPersona: datosDe({ ...DATOS, correo: c.campos['correo'] }) } });
      respuestaCliente[API_TEMPERATURA] = () => ({ codigo: 200, cuerpo: { ...LEAD, temperatura: 'caliente', temperaturaFijada: { por: 'Asesora [EJEMPLO]', en: '2026-11-04T15:00:00.000Z' } } });
      await abrir(LEAD);
      clic('[data-completar="correo"]');
      await esperar();
      const entrada = ficha()!.querySelector('[data-entrada="correo"]') as HTMLInputElement;
      entrada.value = 'laura@ejemplo.invalid';
      tecla(entrada, 'Enter');
      await esperar();
      boton('caliente')!.click();
      await esperar();
      expect(boton('caliente')!.getAttribute('aria-pressed')).toBe('true');
      lento.soltar();
      await esperar();
      expect(boton('caliente')!.getAttribute('aria-pressed')).withContext('la respuesta vieja del dato no tapa la temperatura').toBe('true');
    });

    it('«Volver a automática» (el mismo nombre que en el CRM) manda `automatica` y la ficha vuelve a decir «Automática»', async () => {
      const fijada = { ...LEAD, temperatura: 'tibio', temperaturaFijada: { por: 'Asesora [EJEMPLO]', en: '2026-11-04T15:00:00.000Z' } };
      respuestaCliente[API_TEMPERATURA] = () => ({ codigo: 200, cuerpo: { ...LEAD, temperatura: 'frio' } });
      await abrir(fijada);
      expect(boton('tibio')!.getAttribute('aria-pressed')).toBe('true');
      expect(ficha()!.querySelector('[data-automatica]')!.textContent).toContain('Volver a automática');
      clic('[data-automatica]');
      await esperar();
      expect(parches(API_TEMPERATURA)[0].cuerpo).toEqual({ conversacion: 42, nivel: 'automatica' });
      expect(campo('Temperatura')).toContain('Automática');
      expect(ficha()!.querySelector('[data-automatica]')).toBeNull();
    });

    it('mientras guarda no se manda otra vez; el nombre de quien la fijó va como texto', async () => {
      const r = retenida();
      retener['PATCH'] = r.promesa;
      respuestaCliente[API_TEMPERATURA] = () => ({ codigo: 200, cuerpo: { ...LEAD, temperatura: 'tibio', temperaturaFijada: { por: '<img src=x onerror="window.__xssF=1">', en: '2026-11-04T15:00:00.000Z' } } });
      await abrir(LEAD);
      boton('tibio')!.click();
      await esperar();
      boton('caliente')!.click();
      elegir('e-asesoria');
      await esperar();
      expect(pedidos.filter((p) => p.metodo === 'PATCH').length).toBe(1);
      expect(campo('Temperatura')).toContain('Guardando…');
      r.soltar();
      await esperar();
      expect(ficha()!.querySelector('img')).toBeNull();
      expect(campo('Temperatura')).toContain('<img src=x');
      expect((window as unknown as { __xssF?: number }).__xssF).toBeUndefined();
    });
  });

  // ───────────────────────────── «Llenar con IA» ─────────────────────────────

  describe('«Llenar con IA» («que las asesoras simplemente opriman el botón y automáticamente se llene»)', () => {
    const FALTAN = { ...DATOS, documento: null, tipo_documento: null, correo: null, direccion: null };
    const CON_IA = { ...FICHA, llenarIa: true, datosPersona: datosDe(FALTAN) };
    const llenarBoton = () => ficha()!.querySelector('[data-llenar-ia]') as HTMLButtonElement | null;
    const posts = () => pedidos.filter((p) => p.metodo === 'POST');

    it('el botón sale en el encabezado de «Datos de la persona» solo si el CRM lo ofrece, la ficha es editable y falta algún dato', async () => {
      await abrir(CON_IA);
      const b = llenarBoton()!;
      expect(b).not.toBeNull();
      expect(b.closest('[data-persona-estado]')).withContext('bajo el título, junto a la cuenta').not.toBeNull();
      expect(b.closest('[data-seccion="persona"]')).not.toBeNull();
      expect(b.textContent).toBe('Llenar con IA');
      quitarScript();
      await abrir({ ...CON_IA, llenarIa: false });
      expect(llenarBoton()).withContext('el CRM no lo ofrece (apagado o bandeja fuera)').toBeNull();
      quitarScript();
      await abrir({ ...FICHA, datosPersona: datosDe(FALTAN) });
      expect(llenarBoton()).withContext('un CRM sin «llenarIa» (versión anterior)').toBeNull();
      quitarScript();
      await abrir({ ...CON_IA, datosPersona: datosDe({ ...DATOS, correo: 'c@ejemplo.invalid' }) });
      expect(llenarBoton()).withContext('sin datos que falten').toBeNull();
      quitarScript();
      await abrir({ ...CON_IA, datosPersona: datosDe(FALTAN, false) });
      expect(llenarBoton()).withContext('ficha no editable').toBeNull();
    });

    it('al pulsar: «Leyendo la conversación…», desactivado y sin doble clic; al CRM va solo la conversación, con la sesión', async () => {
      const r = retenida();
      retener['POST'] = r.promesa;
      respuestaLlenar = () => ({ codigo: 200, cuerpo: { ficha: CON_IA, llenados: [], para_revisar: [], sin_datos: true } });
      await abrir(CON_IA);
      llenarBoton()!.click();
      await esperar();
      expect(llenarBoton()!.textContent).toBe('Leyendo la conversación…');
      expect(llenarBoton()!.getAttribute('aria-disabled')).toBe('true');
      llenarBoton()!.click();
      llenarBoton()!.click();
      await esperar();
      expect(posts().length).withContext('un solo POST').toBe(1);
      expect(posts()[0].url).toBe(API_LLENAR);
      expect(posts()[0].cuerpo).toEqual({ conversacion: 42 });
      expect(posts()[0].cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
      expect(anuncio()).toContain('Leyendo la conversación');
      // Mientras lee, no se abre otro dato para completar.
      clic('[data-completar="correo"]');
      await esperar();
      expect(ficha()!.querySelector('[data-editor]')).toBeNull();
      r.soltar();
      await esperar();
      expect(llenarBoton()!.textContent).toBe('Llenar con IA');
      expect(llenarBoton()!.hasAttribute('aria-disabled')).toBeFalse();
    });

    it('al terminar repinta con la ficha que devuelve el CRM y avisa: «Se llenaron N datos. Revisa: X», con el motivo bajo el dato', async () => {
      const despues = { ...CON_IA, datosPersona: datosDe({ ...FALTAN, correo: 'laura@ejemplo.invalid', direccion: 'Calle IA [EJEMPLO]' }) };
      respuestaLlenar = () => ({
        codigo: 200,
        cuerpo: { ficha: despues, llenados: ['correo', 'direccion'], para_revisar: [{ clave: 'documento', motivo: 'Solo dígitos, entre 6 y 10, sin puntos ni espacios.' }], sin_datos: false },
      });
      await abrir(CON_IA);
      llenarBoton()!.click();
      await esperar();
      expect(personaDe('correo')!.getAttribute('data-estado')).toBe('ok');
      expect(personaDe('correo')!.textContent).toContain('laura@ejemplo.invalid');
      expect(personaDe('direccion')!.textContent).toContain('Calle IA [EJEMPLO]');
      const aviso = ficha()!.querySelector('[data-aviso-llenar]')!;
      expect(aviso.textContent).toBe('Se llenaron 2 datos. Revisa: Documento.');
      expect(aviso.closest('[data-seccion="persona"]')).not.toBeNull();
      expect(anuncio()).toContain('Se llenaron 2 datos. Revisa: Documento.');
      expect(ficha()!.querySelector('[data-revisar="documento"]')!.textContent).toBe('Revisa: Solo dígitos, entre 6 y 10, sin puntos ni espacios.');
      expect(document.activeElement?.getAttribute('data-foco')).toBe('llenar-ia');
    });

    it('sin nada que llenar: «No encontramos datos en la conversación»; un dato llenado: en singular', async () => {
      respuestaLlenar = () => ({ codigo: 200, cuerpo: { ficha: CON_IA, llenados: [], para_revisar: [], sin_datos: true } });
      await abrir(CON_IA);
      llenarBoton()!.click();
      await esperar();
      expect(ficha()!.querySelector('[data-aviso-llenar]')!.textContent).toBe('No encontramos datos en la conversación.');
      respuestaLlenar = () => ({ codigo: 200, cuerpo: { ficha: { ...CON_IA, datosPersona: datosDe({ ...FALTAN, correo: 'x@ejemplo.invalid' }) }, llenados: ['correo'], para_revisar: [], sin_datos: false } });
      llenarBoton()!.click();
      await esperar();
      expect(ficha()!.querySelector('[data-aviso-llenar]')!.textContent).toBe('Se llenó 1 dato.');
    });

    it('si el CRM o la IA fallan: el aviso lo dice, la ficha sigue como estaba y el botón vuelve a estar disponible', async () => {
      respuestaLlenar = () => ({ codigo: 502, cuerpo: { codigo: 'error_interno', mensaje: 'La IA tardó más de 25 s en leer la conversación: no se guardó nada. Vuelve a intentarlo.' } });
      await abrir(CON_IA);
      llenarBoton()!.click();
      await esperar();
      expect(ficha()!.querySelector('[data-aviso-llenar]')!.textContent).toBe('No se pudo llenar con IA: La IA tardó más de 25 s en leer la conversación: no se guardó nada. Vuelve a intentarlo.');
      expect(ficha()!.querySelector('[data-aviso-llenar]')!.getAttribute('data-tono')).toBe('bloqueo');
      expect(personaDe('correo')!.getAttribute('data-estado')).toBe('falta');
      expect(llenarBoton()!.hasAttribute('aria-disabled')).toBeFalse();
      respuestaLlenar = () => ({ codigo: 422, cuerpo: { codigo: 'validacion', mensaje: 'Revisa los datos marcados.', errores: { general: 'Ya están todos los datos: no hay nada que llenar.' } } });
      llenarBoton()!.click();
      await esperar();
      expect(ficha()!.querySelector('[data-aviso-llenar]')!.textContent).toBe('No se pudo llenar con IA: Ya están todos los datos: no hay nada que llenar.');
    });

    it('«Copiar todo» va frente a «Datos de la persona» (no en la cabecera); la cuenta y «Llenar con IA», en la línea de abajo', async () => {
      await abrir(CON_IA);
      const f = ficha()!;
      expect(f.querySelector('[data-seccion="persona"] > .f-seccion-cabecera [data-copiar]')).withContext('frente al título').not.toBeNull();
      expect(f.querySelector('[data-identidad] [data-copiar]')).withContext('ya no en la cabecera').toBeNull();
      expect(f.querySelectorAll('[data-copiar]').length).toBe(1);
      const abajo = f.querySelector('[data-seccion="persona"] > [data-persona-estado]')!;
      expect(abajo.querySelector('[data-faltan]')).not.toBeNull();
      expect(abajo.querySelector('[data-llenar-ia]')).not.toBeNull();
      expect(getComputedStyle(f.querySelector('[data-seccion="persona"] > .f-seccion-cabecera')!).flexWrap).toBe('nowrap');
    });

    it('cada petición lleva un número: si después de pulsar sale «Actualizar», la respuesta de la IA ya no pinta (solo suelta el botón)', async () => {
      const r = retenida();
      retener['POST'] = r.promesa;
      const deLaIa = { ...CON_IA, datosPersona: datosDe({ ...FALTAN, correo: 'de-la-ia@ejemplo.invalid' }) };
      respuestaLlenar = () => ({ codigo: 200, cuerpo: { ficha: deLaIa, llenados: ['correo'], para_revisar: [], sin_datos: false } });
      await abrir(CON_IA);
      llenarBoton()!.click();
      await esperar();
      respuestas['42'] = { codigo: 200, cuerpo: { ...CON_IA, datosPersona: datosDe({ ...FALTAN, direccion: 'Calle del GET [EJEMPLO]' }) } };
      clic('[data-actualizar]');
      await esperar();
      expect(personaDe('direccion')!.textContent).toContain('Calle del GET [EJEMPLO]');
      r.soltar();
      await esperar();
      expect(ficha()!.textContent).withContext('la respuesta vieja no pinta').not.toContain('de-la-ia@ejemplo.invalid');
      expect(personaDe('direccion')!.textContent).toContain('Calle del GET [EJEMPLO]');
      expect(ficha()!.querySelector('[data-aviso-llenar]')).toBeNull();
      expect(llenarBoton()!.textContent).toBe('Llenar con IA');
      expect(llenarBoton()!.hasAttribute('aria-disabled')).toBeFalse();
    });

    it('y una lectura que salió ANTES de pulsar y llega después no tapa lo que llenó la IA', async () => {
      await abrir(CON_IA);
      const lenta = retenida();
      retener['GET 42'] = lenta.promesa;
      clic('[data-actualizar]');
      await esperar();
      const deLaIa = { ...CON_IA, datosPersona: datosDe({ ...FALTAN, correo: 'de-la-ia@ejemplo.invalid' }) };
      respuestaLlenar = () => ({ codigo: 200, cuerpo: { ficha: deLaIa, llenados: ['correo'], para_revisar: [], sin_datos: false } });
      llenarBoton()!.click();
      await esperar();
      expect(personaDe('correo')!.textContent).toContain('de-la-ia@ejemplo.invalid');
      lenta.soltar();
      await esperar();
      expect(personaDe('correo')!.textContent).withContext('la lectura vieja no pinta').toContain('de-la-ia@ejemplo.invalid');
      expect(ficha()!.querySelector('[data-aviso-llenar]')!.textContent).toBe('Se llenó 1 dato.');
    });

    it('una respuesta TARDÍA de otra conversación no se pinta en la actual', async () => {
      const r = retenida();
      retener['POST'] = r.promesa;
      respuestaLlenar = () => ({ codigo: 200, cuerpo: { ficha: { ...CON_IA, datosPersona: datosDe({ ...FALTAN, correo: 'de-la-42@ejemplo.invalid' }) }, llenados: ['correo'], para_revisar: [], sin_datos: false } });
      respuestas['43'] = { codigo: 200, cuerpo: { ...CON_IA, conversacion: 43 } };
      await abrir(CON_IA);
      llenarBoton()!.click();
      await esperar();
      history.pushState(null, '', '/app/accounts/1/conversations/43');
      contenedor.appendChild(document.createElement('span'));
      await esperar();
      r.soltar();
      await esperar();
      expect(ficha()!.textContent).not.toContain('de-la-42@ejemplo.invalid');
      expect(ficha()!.querySelector('[data-aviso-llenar]')).toBeNull();
      expect(llenarBoton()!.textContent).toBe('Llenar con IA');
    });
  });

  // ───────────────────────────── LLENAR-IA-9NOV: clic en el dato = editar ─────────────────────────────

  describe('LLENAR-IA-9NOV («Si le dan clic al número o a los datos, ellos deberían poder editarlos»; «Clic en el dato = editar»)', () => {
    /**
     * El celular como lo manda el CRM: el nuevo, con `editable` y `fuente`; el anterior, con `editable: false` o sin
     * `editable` (`{}`). Los demás datos, como `datosDe()`.
     */
    function conCelular(valor: string | null, celular: { editable?: boolean; fuente?: 'ficha' | 'whatsapp' }) {
      const d = datosDe({ ...DATOS, celular: valor });
      return {
        ...d,
        campos: d.campos.map((c) => {
          if (c.clave !== 'celular') return c;
          const sinEditable: Record<string, unknown> = { ...c };
          delete sinEditable['editable'];
          return { ...sinEditable, ...celular };
        }),
      };
    }

    it('clic en un dato lleno y editable = editarlo (es un botón: Enter y Espacio también), con la pista a la vista; no copia; al cancelar el foco vuelve al dato', async () => {
      await abrir();
      const valor = ficha()!.querySelector('[data-foco="valor:nombres"]') as HTMLButtonElement;
      // Un <button type="button"> lo activa el navegador con Enter y con Espacio (un KeyboardEvent sintético no lo hace:
      // por eso se comprueba el elemento).
      expect(valor.tagName).toBe('BUTTON');
      expect(valor.type).toBe('button');
      expect(valor.getAttribute('data-editar')).toBe('nombres');
      expect(valor.getAttribute('title')).toBe('Clic para editar');
      expect(valor.getAttribute('aria-label')).toBe('Editar Nombres: Laura');
      expect(getComputedStyle(valor).cursor).toBe('text');
      expect(getComputedStyle(valor).textDecorationStyle).toBe('dotted');
      const estilo = document.getElementById('negocio-ficha-contacto-estilo')!.textContent!;
      expect(estilo).withContext('subrayado al pasar el ratón o al enfocar').toMatch(/\.f-valor-editable:hover, [^{]*\.f-valor-editable:focus-visible \{ text-decoration-line: underline; \}/);
      expect(estilo).withContext('el lápiz oculto se fue').not.toContain('f-lapiz');
      expect(ficha()!.querySelector('.f-lapiz')).toBeNull();
      valor.click();
      await esperar();
      const entrada = ficha()!.querySelector('[data-entrada="nombres"]') as HTMLInputElement;
      expect(entrada).withContext('se abre el editor').not.toBeNull();
      expect(entrada.value).toBe('Laura');
      expect(document.activeElement).toBe(entrada);
      expect(copiado).withContext('el clic ya no copia').toEqual([]);
      tecla(entrada, 'Escape');
      await esperar();
      expect(ficha()!.querySelector('[data-editor]')).toBeNull();
      expect(document.activeElement?.getAttribute('data-foco')).withContext('el foco vuelve al dato').toBe('valor:nombres');
    });

    it('un dato NO editable (ficha no editable) se sigue copiando con el clic, como antes, y también tiene su botón de copiar', async () => {
      await abrir({ ...FICHA, datosPersona: datosDe(DATOS, false) });
      const valor = ficha()!.querySelector('[data-foco="valor:documento"]') as HTMLButtonElement;
      expect(valor.hasAttribute('data-editar')).toBeFalse();
      expect(valor.getAttribute('title')).toBe('Copiar');
      valor.click();
      await esperar();
      expect(copiado).toEqual(['1000000001']);
      expect(ficha()!.querySelector('[data-editor]')).toBeNull();
      expect(personaDe('documento')!.querySelector('[data-copiado]')!.textContent).toBe('Copiado');
      expect(personaDe('documento')!.querySelector('[data-copiar-dato="documento"]')).not.toBeNull();
    });

    it('celular con `editable: true` y `fuente: whatsapp`: «Número de WhatsApp» debajo; clic = editarlo con el teclado de teléfono; se guarda por PATCH', async () => {
      respuestaPatch = (cuerpo) => ({ codigo: 200, cuerpo: { ...FICHA, datosPersona: conCelular(cuerpo.campos['celular'], { editable: true, fuente: 'ficha' }) } });
      await abrir({ ...FICHA, datosPersona: conCelular('+570000000101', { editable: true, fuente: 'whatsapp' }) });
      const fuente = personaDe('celular')!.querySelector('[data-fuente-celular]')!;
      expect(fuente.textContent).toBe('Número de WhatsApp');
      expect(fuente.classList.contains('f-meta')).toBeTrue();
      clic('[data-editar="celular"]');
      await esperar();
      const entrada = ficha()!.querySelector('[data-entrada="celular"]') as HTMLInputElement;
      expect(entrada.value).toBe('+570000000101');
      expect(entrada.type).toBe('tel');
      expect(entrada.getAttribute('inputmode')).toBe('tel');
      expect(entrada.getAttribute('autocomplete')).toBe('off');
      entrada.value = '+570000000199';
      tecla(entrada, 'Enter');
      await esperar();
      expect(pedidos.find((p) => p.metodo === 'PATCH')!.cuerpo).toEqual({ conversacion: 42, campos: { celular: '+570000000199' } });
      expect(plano(personaDe('celular')!.textContent)).toContain('+57 000 000 0199');
      expect(personaDe('celular')!.querySelector('[data-fuente-celular]')).withContext('el escrito en la ficha no dice «de WhatsApp»').toBeNull();
      expect(document.activeElement?.getAttribute('data-foco')).toBe('valor:celular');
    });

    it('celular de 10 cifras sin indicativo (3XXXXXXXXX, el escrito en la ficha): se ve «+57 3XX XXX XXXX» como el de WhatsApp; se copia y se edita sin formato', async () => {
      await abrir({ ...FICHA, datosPersona: conCelular('3000000102', { editable: true, fuente: 'ficha' }) });
      const valor = personaDe('celular')!.querySelector('[data-foco="valor:celular"]')!;
      expect(plano(valor.textContent)).toBe('+57 300 000 0102');
      clic('[data-copiar-dato="celular"]');
      await esperar();
      expect(copiado).toEqual(['3000000102']);
      clic('[data-copiar]');
      await esperar();
      expect(copiado[1]).toContain('Celular: 3000000102');
      clic('[data-editar="celular"]');
      await esperar();
      expect((ficha()!.querySelector('[data-entrada="celular"]') as HTMLInputElement).value).withContext('el editor muestra lo guardado').toBe('3000000102');
      // Lo que no es un celular de 10 cifras se ve tal cual.
      quitarScript();
      await abrir({ ...FICHA, datosPersona: conCelular('300000010', { editable: true, fuente: 'ficha' }) });
      expect(plano(personaDe('celular')!.querySelector('[data-foco="valor:celular"]')!.textContent)).toBe('300000010');
    });

    it('celular vacío y editable: «Completar», como los demás; con un CRM anterior (sin `editable` o con `editable: false`), solo lectura como antes', async () => {
      await abrir({ ...FICHA, datosPersona: conCelular(null, { editable: true }) });
      expect(ficha()!.querySelector('[data-completar="celular"]')).not.toBeNull();
      quitarScript();
      for (const celular of [{}, { editable: false }]) {
        const ctx = JSON.stringify(celular);
        await abrir({ ...FICHA, datosPersona: conCelular('+570000000101', celular) });
        expect(ficha()!.querySelector('[data-editar="celular"]')).withContext(ctx).toBeNull();
        expect(personaDe('celular')!.querySelector('[data-foco="valor:celular"]')!.getAttribute('title')).withContext(ctx).toBe('Copiar');
        quitarScript();
        await abrir({ ...FICHA, datosPersona: conCelular(null, celular) });
        expect(ficha()!.querySelector('[data-completar="celular"]')).withContext(ctx).toBeNull();
        expect(personaDe('celular')!.textContent).withContext(ctx).toContain('Falta');
        quitarScript();
      }
    });

    it('`chatwoot:<id>` (la llave interna del CRM, H2) nunca se pinta ni se copia: cuenta como vacío, suma en «faltan N» y no se edita', async () => {
      for (const celular of [{ editable: false }, { editable: true, fuente: 'whatsapp' as const }]) {
        const ctx = JSON.stringify(celular);
        const d = conCelular('chatwoot:1887', celular);
        await abrir({ ...FICHA, contacto: { nombre: 'Laura WhatsApp', telefono: 'chatwoot:1887' }, datosPersona: d });
        expect(ficha()!.outerHTML).withContext(ctx).not.toContain('chatwoot:');
        expect(personaDe('celular')!.getAttribute('data-estado')).withContext(ctx).toBe('falta');
        expect(personaDe('celular')!.textContent).withContext(ctx).toContain('Falta');
        expect(ficha()!.querySelector('[data-completar="celular"], [data-editar="celular"], [data-copiar-dato="celular"], [data-fuente-celular]')).withContext(ctx).toBeNull();
        expect(ficha()!.querySelector('[data-faltan]')!.textContent).withContext('el CRM anterior lo contó como lleno').toBe(`faltan ${d.faltan + 1}`);
        clic('[data-copiar]');
        await esperar();
        expect(copiado[copiado.length - 1]).withContext(ctx).toContain('Celular: (falta)');
        expect(copiado.join('\n')).withContext(ctx).not.toContain('chatwoot:');
        quitarScript();
      }
    });
  });

  describe('«Pasar a cliente» (pasar a cliente con los datos que ya tiene, sin digitar)', () => {
    const PLAN = {
      leadId: 'l-1',
      accion: 'crear',
      clienteId: null,
      enlazaPor: null,
      faltan: [],
      mensaje: 'Se crea el cliente con los datos que ya tiene.',
      datos: { nombres: 'Sofía', primerApellido: 'Ejemplo', segundoApellido: null, tipoDocumento: 'CC', documento: '••••4321' },
      saleDe: { pipeline: 'Contact center', etapa: 'Asesoría realizada' },
    };
    const LEAD = {
      ...FICHA,
      persona: { tipo: 'lead', nombre: 'Sofía [EJEMPLO]', estado: 'nuevo', rutaCrm: '/panel/leads?ficha=l-1' },
      pasarACliente: { puede: true, motivo: null, plan: PLAN },
    };
    const CLIENTE = { ...FICHA, pasarACliente: null };
    const pasar = () => ficha()!.querySelector('[data-pasar-cliente]') as HTMLButtonElement | null;
    const confirmar = () => ficha()!.querySelector('[data-confirmar-paso]') as HTMLButtonElement | null;
    const posts = () => pedidos.filter((p) => p.metodo === 'POST' && p.url === API_PASAR);

    it('sin `pasarACliente` (cliente, CRM anterior): no hay botón', async () => {
      await abrir(CLIENTE);
      expect(pasar()).toBeNull();
      expect(ficha()!.querySelector('[data-bloque="cliente"]')).toBeNull();
    });

    it('sin permiso o sin datos: el motivo en texto, sin botón', async () => {
      const motivo = 'Para pasar a cliente desde aquí, tu usuario de Chatwoot tiene que estar vinculado a tu usuario del CRM (Pipeline › Asesoras en Chatwoot).';
      await abrir({ ...LEAD, pasarACliente: { puede: false, motivo, plan: null } });
      expect(pasar()).toBeNull();
      expect(ficha()!.querySelector('[data-paso-motivo]')!.textContent).toContain('vinculado a tu usuario del CRM');
    });

    it('pide confirmación con lo que pasará (documento enmascarado, de qué pipeline sale); confirmar manda solo la conversación y repinta como cliente', async () => {
      respuestaPasar = () => ({
        codigo: 200,
        cuerpo: { resultado: { leadId: 'l-1', clienteId: 'p-1', resultado: 'creado', enlazaPor: null, salioDelPipeline: true }, ficha: CLIENTE },
      });
      await abrir(LEAD);
      expect(posts().length).toBe(0);
      pasar()!.click();
      await esperar();
      expect(ficha()!.querySelector('[data-paso-plan]')!.textContent).toBe('Se crea el cliente con los datos que ya tiene.');
      expect(ficha()!.querySelector('[data-paso-datos]')!.textContent).toBe('Sofía Ejemplo · CC ••••4321');
      expect(ficha()!.querySelector('[data-paso-sale]')!.textContent).toContain('Asesoría realizada');
      expect(posts().length).withContext('nada sale sin confirmar').toBe(0);
      confirmar()!.click();
      await esperar();
      expect(posts().length).toBe(1);
      expect(posts()[0].cuerpo).toEqual({ conversacion: 42 });
      expect(posts()[0].cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
      expect(pasar()).toBeNull();
      expect(ficha()!.querySelector('[data-aviso-paso]')!.textContent).toBe('Listo: ya está en Clientes.');
      expect(anuncio()).toContain('Listo: ya está en Clientes.');
    });

    it('«Cancelar» vuelve al botón sin pedir nada; un 422 del CRM se dice con su motivo', async () => {
      respuestaPasar = () => ({ codigo: 422, cuerpo: { mensaje: 'Revisa', errores: { general: 'Falta primer apellido. La IA los pide en el chat.' } } });
      await abrir(LEAD);
      pasar()!.click();
      await esperar();
      clic('[data-cancelar-paso]');
      await esperar();
      expect(confirmar()).toBeNull();
      expect(pasar()).not.toBeNull();
      pasar()!.click();
      await esperar();
      confirmar()!.click();
      await esperar();
      expect(ficha()!.querySelector('[data-aviso-paso]')!.textContent).toBe('No se pasó a cliente: Falta primer apellido. La IA los pide en el chat.');
      expect(pasar()).withContext('sigue siendo lead: se puede volver a intentar').not.toBeNull();
    });
  });

  // ───────────────────────────── tareas y llamadas ─────────────────────────────

  describe('«Tareas y llamadas»: tareas con fecha y llamadas', () => {
    const hoyIso = () => new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10);
    const manana = () => new Date(Date.now() - 5 * 3600_000 + 86_400_000).toISOString().slice(0, 10);
    const TAREA = { id: 't-1', titulo: 'Llamar: no asistió [EJEMPLO]', fecha: '2026-11-20', hora: null, responsable: 'Dayana [EJEMPLO]', vencida: true, automatica: true };
    const conSeguimiento = (seguimiento: unknown) => ({ ...FICHA, seguimiento });
    const bloque = () => ficha()!.querySelector<HTMLElement>('[data-bloque="seguimiento"]');
    const enviados = () => pedidos.filter((p) => p.url === API_LLAMADA || p.url === API_TAREA);

    it('sin `seguimiento` (CRM anterior) no pinta el bloque', async () => {
      await abrir();
      expect(bloque()).toBeNull();
    });

    it('enseña las tareas pendientes (vencida a la vista) y «Hecha» la cierra con la sesión de Chatwoot', async () => {
      respuestaSeguimiento = () => ({ codigo: 200, cuerpo: conSeguimiento({ tareas: [], noAsistio: 2, puede: true, motivo: null }) });
      await abrir(conSeguimiento({ tareas: [TAREA], noAsistio: 2, puede: true, motivo: null }));
      const fila = bloque()!.querySelector('[data-tarea="t-1"]')!;
      expect(fila.hasAttribute('data-vencida')).toBeTrue();
      expect(fila.textContent).toContain('Vencida');
      expect(fila.textContent).toContain('Llamar: no asistió [EJEMPLO]');
      clic('[data-hecha="t-1"]');
      await esperar();
      expect(enviados().length).toBe(1);
      expect(enviados()[0].metodo).toBe('PATCH');
      expect(enviados()[0].url).toBe(API_TAREA);
      expect(enviados()[0].cuerpo).toEqual({ conversacion: 42, tareaId: 't-1', estado: 'hecha' });
      expect(enviados()[0].cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
      expect(bloque()!.textContent).toContain('Sin tareas pendientes.');
      expect(anuncio()).toContain('Tarea hecha.');
    });

    it('«Registrar llamada» con «Volver a llamar» pide el día (mañana por defecto) y envía resultado, nota y día', async () => {
      respuestaSeguimiento = () => ({
        codigo: 200,
        cuerpo: conSeguimiento({ tareas: [{ ...TAREA, id: 't-2', titulo: 'Volver a llamar', fecha: manana(), vencida: false, automatica: false }], noAsistio: 0, puede: true, motivo: null }),
      });
      await abrir(conSeguimiento({ tareas: [], noAsistio: 0, puede: true, motivo: null }));
      clic('[data-abrir-llamada]');
      await esperar();
      clic('[data-resultado="volver_a_llamar"]');
      await esperar();
      const dia = bloque()!.querySelector<HTMLInputElement>('[data-volver-el]')!;
      expect(dia.value).toBe(manana());
      expect(dia.min).toBe(hoyIso());
      const nota = bloque()!.querySelector<HTMLInputElement>('[data-nota]')!;
      nota.value = 'Pide que la llamen el jueves';
      nota.dispatchEvent(new Event('input', { bubbles: true }));
      clic('[data-registrar-llamada]');
      await esperar();
      expect(enviados().length).toBe(1);
      expect(enviados()[0].url).toBe(API_LLAMADA);
      expect(enviados()[0].cuerpo).toEqual({ conversacion: 42, resultado: 'volver_a_llamar', nota: 'Pide que la llamen el jueves', volverEl: manana() });
      expect(bloque()!.querySelector('[data-form-llamada]')).withContext('se cierra al guardar').toBeNull();
      expect(bloque()!.textContent).toContain('Mañana · Volver a llamar');
    });

    it('un 422 del CRM se dice en el bloque y el formulario sigue abierto; sin elegir resultado no se envía', async () => {
      respuestaSeguimiento = () => ({ codigo: 422, cuerpo: { mensaje: 'Revisa', errores: { general: 'Elige hoy o un día que venga.' } } });
      await abrir(conSeguimiento({ tareas: [], noAsistio: 0, puede: true, motivo: null }));
      clic('[data-abrir-tarea]');
      await esperar();
      expect(bloque()!.querySelector<HTMLInputElement>('[data-titulo]')!.value).toBe('Volver a llamar');
      clic('[data-guardar-tarea]');
      await esperar();
      expect(enviados()[0].cuerpo).toEqual({ conversacion: 42, titulo: 'Volver a llamar', fecha: manana() });
      expect(bloque()!.querySelector('[data-aviso-seg]')!.textContent).toBe('Elige hoy o un día que venga.');
      expect(bloque()!.querySelector('[data-form-tarea]')).not.toBeNull();

      clic('[data-form-tarea] .f-texto-boton');
      await esperar();
      clic('[data-abrir-llamada]');
      await esperar();
      clic('[data-registrar-llamada]');
      await esperar();
      expect(enviados().length).withContext('sin resultado no sale nada').toBe(1);
      expect(bloque()!.querySelector('[data-aviso-seg]')!.textContent).toBe('Elige cómo salió la llamada.');
    });

    it('si quien mira no puede registrar, dice por qué y no ofrece botones', async () => {
      await abrir(conSeguimiento({ tareas: [TAREA], noAsistio: 0, puede: false, motivo: 'Tu usuario de Chatwoot no está vinculado [EJEMPLO].' }));
      expect(bloque()!.textContent).toContain('no está vinculado');
      expect(bloque()!.querySelector('[data-hecha], [data-abrir-llamada], [data-abrir-tarea]')).toBeNull();
    });
  });

  describe('«Enviar documento»: los documentos de «Enviar por chat», a esta conversación', () => {
    const conDocumentos = { ...FICHA, enviarDocumentos: true };
    const bloque = () => ficha()!.querySelector<HTMLElement>('[data-bloque="documentos"]');
    const enviados = () => pedidos.filter((p) => p.url.startsWith(API_DOCUMENTOS));
    const LISTA = {
      documentos: [
        { id: 'd-1', titulo: 'Cuidados después del servicio [EJEMPLO]', categoria: 'Para clientes' },
        { id: 'd-2', titulo: 'Preparación para la asesoría [EJEMPLO]', categoria: 'Para clientes' },
      ],
      texto: 'Hola, te compartimos «{documento}». Ábrelo aquí: {enlace}\nEl enlace sirve hasta el {vence}.',
      horasVigencia: 24,
      aperturas: 3,
    };

    it('sin el módulo Documentos (o un CRM anterior) no hay bloque ni botón', async () => {
      await abrir();
      expect(bloque()).toBeNull();
      quitarScript();
      await abrir({ ...FICHA, enviarDocumentos: false });
      expect(bloque()).toBeNull();
    });

    it('elegir, revisar el mensaje con su vista previa, confirmar y enviar a esta conversación con la sesión de Chatwoot', async () => {
      respuestaDocumentos = (_url, metodo) =>
        metodo === 'GET'
          ? { codigo: 200, cuerpo: LISTA }
          : { codigo: 200, cuerpo: { id: 'e-1', documentoId: 'd-1', conversacionId: 42, estado: 'vigente', venceEn: '2026-11-29T20:40:00.000Z' } };
      await abrir(conDocumentos);
      clic('[data-enviar-documento]');
      await esperar();
      expect(enviados()[0].url).toBe(`${API_DOCUMENTOS}?conversacion=42`);
      expect(enviados()[0].cabeceras['X-Cw-Access-Token']).toBe('tok-sesion-ejemplo');
      const opciones = Array.from(bloque()!.querySelectorAll<HTMLElement>('[data-documento]'));
      expect(opciones.map((o) => o.getAttribute('data-documento'))).toEqual(['d-1', 'd-2']);
      expect(opciones[0]!.textContent).toContain('Para clientes');

      clic('[data-documento="d-1"]');
      await esperar();
      const mensaje = bloque()!.querySelector<HTMLTextAreaElement>('[data-mensaje-doc]')!;
      expect(mensaje.value).toBe(LISTA.texto);
      expect(document.activeElement).withContext('el foco va al mensaje').toBe(mensaje);
      const previa = () => plano(bloque()!.querySelector('[data-vista-previa-doc]')!.textContent);
      expect(previa()).toContain('Hola, te compartimos «Cuidados después del servicio [EJEMPLO]». Ábrelo aquí: [enlace al documento]');
      expect(previa()).not.toContain('{vence}');
      expect(previa()).not.toMatch(/\.\.$/);
      expect(bloque()!.textContent).toContain('El enlace sirve 24 horas y se abre hasta 3 veces.');

      // La vista previa sigue lo que se escribe, sin perder el foco.
      mensaje.value = 'Te mando {documento}';
      mensaje.dispatchEvent(new Event('input', { bubbles: true }));
      expect(previa()).toBe('Te mando Cuidados después del servicio [EJEMPLO]\n[enlace al documento]');

      clic('[data-enviar-doc]');
      await esperar();
      expect(enviados().length).withContext('pide confirmar antes de enviar').toBe(1);
      expect(bloque()!.querySelector('[data-confirmar-doc]')!.textContent).toContain('¿Enviar «Cuidados después del servicio [EJEMPLO]» a esta conversación?');
      clic('[data-volver-doc]');
      await esperar();
      expect(bloque()!.querySelector('[data-confirmar-doc]')).toBeNull();
      clic('[data-enviar-doc]');
      await esperar();
      clic('[data-si-enviar-doc]');
      await esperar();
      expect(enviados().length).toBe(2);
      expect(enviados()[1].metodo).toBe('POST');
      expect(enviados()[1].url).toBe(`${API_DOCUMENTOS}/d-1/enviar`);
      expect(enviados()[1].cuerpo).toEqual({ conversacion: 42, texto: 'Te mando {documento}' });
      expect(enviados()[1].cabeceras['X-Cw-Uid']).toBe('asesora@ejemplo.invalid');
      expect(bloque()!.querySelector('[data-mensaje-doc]')).withContext('se cierra al enviar').toBeNull();
      expect(plano(bloque()!.querySelector('[data-aviso-doc]')!.textContent)).toContain('«Cuidados después del servicio [EJEMPLO]» enviado. El enlace sirve hasta el 29 de noviembre');
      expect(anuncio()).toContain('enviado');
    });

    it('sin tocar el mensaje va el de la configuración (texto vacío); un error del CRM se dice y deja reintentar', async () => {
      let vez = 0;
      respuestaDocumentos = (_url, metodo) => {
        if (metodo === 'GET') return { codigo: 200, cuerpo: LISTA };
        vez += 1;
        return vez === 1
          ? { codigo: 409, cuerpo: { mensaje: 'Chatwoot no aceptó el mensaje: no se envió. Revisa que la conversación exista y vuelve a intentarlo.' } }
          : { codigo: 200, cuerpo: { id: 'e-2', venceEn: '2026-11-29T20:40:00.000Z' } };
      };
      await abrir(conDocumentos);
      clic('[data-enviar-documento]');
      await esperar();
      clic('[data-documento="d-2"]');
      await esperar();
      clic('[data-enviar-doc]');
      await esperar();
      clic('[data-si-enviar-doc]');
      await esperar();
      expect(enviados()[1].cuerpo).toEqual({ conversacion: 42, texto: null });
      expect(bloque()!.querySelector('[data-error-docs]')!.textContent).toContain('No se envió: Chatwoot no aceptó el mensaje');
      expect(bloque()!.querySelector('[data-mensaje-doc]')).withContext('el mensaje sigue a la vista').not.toBeNull();
      clic('[data-enviar-doc]');
      await esperar();
      clic('[data-si-enviar-doc]');
      await esperar();
      expect(enviados().length).toBe(3);
      expect(bloque()!.querySelector('[data-aviso-doc]')).not.toBeNull();
    });

    it('sin documentos para enviar lo dice en palabras del negocio; sin permiso, el motivo del CRM', async () => {
      respuestaDocumentos = () => ({ codigo: 200, cuerpo: { ...LISTA, documentos: [] } });
      await abrir(conDocumentos);
      clic('[data-enviar-documento]');
      await esperar();
      expect(bloque()!.querySelector('[data-sin-docs]')!.textContent).toContain('«Se envía a clientes»');
      clic('[data-cerrar-docs]');
      await esperar();
      expect(bloque()!.querySelector('[data-enviar-documento]')).not.toBeNull();

      respuestaDocumentos = () => ({ codigo: 422, cuerpo: { mensaje: 'Revisa', errores: { general: 'Tu usuario del CRM no tiene acceso a Documentos [EJEMPLO].' } } });
      clic('[data-enviar-documento]');
      await esperar();
      expect(bloque()!.querySelector('[data-error-docs]')!.textContent).toBe('Tu usuario del CRM no tiene acceso a Documentos [EJEMPLO].');
      expect(bloque()!.querySelector('[data-reintentar-docs]')).not.toBeNull();
    });
  });
});
