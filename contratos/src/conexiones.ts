import type { AppMetaConexion, CuentaMetaConexion } from './conexiones-meta';
import type { DetalleCampo } from './errores';

/**
 * el módulo «Conexiones» del CRM (`/panel/conexiones`, permiso `conexiones:administrar`, migración
 * 140). Una tarjeta por conector, con lo mínimo: su estado, una línea de resumen, un botón principal, «Probar conexión»
 * y «¿Cómo se hace?» plegado. Lo comparten la API (`backend/src/modulos/conexiones/`) y el panel
 * (`frontend-crm/src/app/paginas/panel/conexiones/`).
 *
 *  · WhatsApp: el CRM enseña TODAS las líneas de WhatsApp que tiene Chatwoot (las de la API oficial de Meta y las de QR),
 *    leídas por la API de Chatwoot en cada consulta. Chatwoot es el dueño de las líneas: el CRM no guarda ninguna.
 *  · «WhatsApp API oficial»: agrega un número creando la bandeja en Chatwoot (`POST /inboxes`, canal `whatsapp`,
 *    proveedor `whatsapp_cloud`). Pide tres datos; el nombre de la línea es opcional. La clave de acceso se entrega a
 * Chatwoot, que la guarda; el CRM no la guarda ni la devuelve.
 *  · Facebook e Instagram: los comentarios necesitan la clave de acceso de la página. Con ella el CRM sabe solo cuál es
 *    la página y su cuenta de Instagram; se guarda cifrada y nunca vuelve al panel. Los mensajes directos se conectan en
 *    Chatwoot (sus canales de Messenger e Instagram no se crean por la API de bandejas de Chatwoot 4.17.1).
 */

/**
 * El estado de una tarjeta, en palabras del negocio (`TEXTO_ESTADO_CONECTOR`). Uno solo para todas las tarjetas del
 * módulo: WhatsApp, Facebook e Instagram (los calcula el panel) la copia externa y Mercado Pago (los da la API,
 * `conectores.ts`).
 */
export type EstadoConector = 'conectado' | 'falta' | 'falla' | 'apagado' | 'pendiente';

/**
 * Las palabras del chip. `pendiente` se lee «Sin conectar»: un estado neutro, sin hablar de autorizaciones ni de
 * contratos. `falta`: falta un dato por pegar o una prueba por hacer. `falla`: los datos están, pero la última prueba (o
 * el último uso) salió mal; el resumen de la fila dice qué hacer.
 */
export const TEXTO_ESTADO_CONECTOR: Readonly<Record<EstadoConector, string>> = {
  conectado: 'Conectado',
  falta: 'Falta un dato',
  falla: 'Falla',
  apagado: 'Apagado',
  pendiente: 'Sin conectar',
};

/**
 * Qué es cada conector, en una frase del negocio. La fila la enseña siempre debajo del nombre (por su `clave`), para
 * que nadie tenga que adivinar para qué sirve antes de conectarlo. Las listas de correos de avisos traen la suya
 * (`descripcion` de la fila).
 */
export const QUE_ES_CONECTOR: Readonly<Record<string, string>> = {
  'whatsapp-oficial': 'Los números de WhatsApp del negocio conectados con Meta. Son los que atiende la IA.',
  'whatsapp-qr': 'Números de WhatsApp de un celular, conectados escaneando un código. Los atienden las asesoras.',
  'whatsapp-otras': 'La línea de pruebas y las de otros proveedores.',
  'whatsapp-quien': 'Las personas del equipo que pueden conectar y quitar números.',
  'meta-app': 'La app de Meta del negocio. Es la llave para conectar Facebook e Instagram.',
  facebook: 'Mensajes y comentarios de las páginas de Facebook del negocio, en la bandeja de las asesoras.',
  instagram: 'Mensajes y comentarios de las cuentas de Instagram del negocio, en la bandeja de las asesoras.',
  elevenlabs: 'La voz de la IA: escucha las notas de voz de los clientes y responde con voz.',
  mercadopago: 'Enlaces de pago para que el cliente pague en línea, por ejemplo el anticipo de una cita.',
  'copia-externa': 'Una copia de seguridad de cada noche, cifrada, en la cuenta de Google Cloud del negocio.',
};

/**
 * Un paso de «¿Cómo se hace?». Corto: el título dice qué; el detalle, qué copiar y dónde pegarlo.: con `enlace`,
 * la pantalla exacta del proveedor (o del CRM, si empieza por «/»), que se abre en otra pestaña.
 */
export interface PasoConector {
  titulo: string;
  detalle: string;
  enlace?: { texto: string; url: string };
}

// ───────────────────────────── WhatsApp ─────────────────────────────

/**
 * `oficial`: API oficial de Meta (Cloud API). `qr`: WhatsApp del celular por QR (Evolution). `pruebas`: una bandeja de
 * API de Chatwoot que no es de un número por QR y que lleva IA o se llama «WhatsApp…» (la 5 «WhatsApp CRM» de producción,
 * la de las pruebas). `otro`: otro proveedor.
 */
export type TipoLineaWhatsapp = 'oficial' | 'qr' | 'pruebas' | 'otro';

export const TEXTO_TIPO_LINEA: Readonly<Record<TipoLineaWhatsapp, string>> = {
  oficial: 'API oficial',
  qr: 'QR',
  pruebas: 'Pruebas',
  otro: 'Otro proveedor',
};

/**
 * si las conversaciones de la línea entran al CRM (lead, ficha en Chatwoot y pipeline).
 *  · `fija`: siempre; la pone el equipo técnico en el servidor (`CHATWOOT_BANDEJAS_CRM`, las líneas principales).
 *  · `si` / `no`: una línea por QR o una oficial adicional; se registra o se deja de registrar desde «Conexiones». Lo
 *    guarda Chatwoot: el usuario de lectura del CRM es miembro de la bandeja o no lo es (un solo dueño, sin tabla nueva).
 *  · `nunca`: una línea de pruebas o de otro proveedor; no entra.
 */
export type EntradaAlCrm = 'fija' | 'si' | 'no' | 'nunca';

export const TEXTO_ENTRADA_CRM: Readonly<Record<EntradaAlCrm, string>> = {
  fija: 'Entra al CRM',
  si: 'Entra al CRM',
  no: 'No entra al CRM',
  nunca: 'No entra al CRM',
};

/** Lo que dice Chatwoot de la conexión de una línea (la regla de `chatwoot-botones/lineas.ts`). */
export type EstadoConexionLinea = 'conectada' | 'revisar' | 'sin-actividad' | 'sin-medida';

export const TEXTO_CONEXION_LINEA: Readonly<Record<EstadoConexionLinea, string>> = {
  conectada: 'Conectada',
  revisar: 'Revisar',
  'sin-actividad': 'Sin mensajes hoy',
  'sin-medida': 'Sin dato',
};

export interface LineaWhatsapp {
  /** El id de la bandeja en Chatwoot. */
  bandejaId: number;
  /** El nombre de la bandeja en Chatwoot. */
  nombre: string;
  /** `+57 300 123 4567`; `null` si Chatwoot no lo dice (una línea QR todavía sin escanear). */
  numero: string | null;
  tipo: TipoLineaWhatsapp;
  conexion: { estado: EstadoConexionLinea; motivo: string };
  /**
   * La IA en esa línea: el interruptor por línea que ya existía (`CRM_INTERRUPTORES_IA`). `disponible` = la línea
   * tiene interruptor; `encendida` = medido en Chatwoot (null si no se pudo leer o no tiene interruptor).
   */
  ia: { disponible: boolean; encendida: boolean | null };
  /** si sus conversaciones entran al CRM y si se puede cambiar desde aquí. */
  crm: { entrada: EntradaAlCrm; cambiable: boolean };
  /** si se puede quitar desde aquí y, si no, por qué (en palabras del negocio). */
  quitar: { disponible: boolean; motivo: string | null };
  /** si se puede editar (nombre) y cambiar la clave desde aquí: solo las oficiales que se agregaron después. */
  editar: { disponible: boolean; motivo: string | null };
  /** La bandeja en Chatwoot (`/app/accounts/<cuenta>/settings/inboxes/<id>`); null sin la dirección pública de Chatwoot. */
  enlaceChatwoot: string | null;
  /** «Enviar citas a Meta» en esta línea y si de verdad se envía (las tres capas). */
  meta: EnvioMetaLinea;
}

// ───────────────────────────── Envío a Meta por línea ─────────────────────────────

/**
 * las tres capas del envío a Meta, en orden. El envío real exige las tres activas:
 *  · `general`: el tope del servidor (`CRM_META_CAPI`); solo lectura en el panel;
 * `cuenta`: el interruptor de la cuenta (Dirección › Conexiones);
 *  · `linea`: el interruptor de cada línea de WhatsApp (Conexiones › WhatsApp).
 */
export type CapaEnvioMeta = 'general' | 'cuenta' | 'linea';

/** El nombre de cada capa en la pantalla (rótulos cortos y neutros). */
export const TEXTO_CAPA_META: Readonly<Record<CapaEnvioMeta, string>> = {
  general: 'General',
  cuenta: 'Negocio',
  linea: 'Esta línea',
};

/** El estado de la capa General: `solo_pruebas` = el servidor en `prueba` (solo sale el botón «Probar»). */
export type EstadoGeneralMeta = 'activo' | 'inactivo' | 'solo_pruebas';

export const TEXTO_ESTADO_GENERAL_META: Readonly<Record<EstadoGeneralMeta, string>> = {
  activo: 'Activo',
  inactivo: 'Inactivo',
  solo_pruebas: 'Solo pruebas',
};

/** El tope del servidor (`CRM_META_CAPI`) en palabras de la pantalla. `prueba` no deja salir eventos reales. */
export function estadoGeneralMeta(tope: 'apagado' | 'prueba' | 'encendido'): EstadoGeneralMeta {
  return tope === 'encendido' ? 'activo' : tope === 'prueba' ? 'solo_pruebas' : 'inactivo';
}

/** La única pista de la capa General (sin historia, sin nombres, sin fechas). */
export const PISTA_GENERAL_META = 'Se activa cuando el negocio autoriza por escrito el envío a Meta.';

/** Una línea del interruptor de la cuenta y de la línea: «Enviar citas a Meta». */
export const TEXTO_ENVIAR_CITAS_META = 'Avisa a Meta cuando una persona de esta línea agenda asesoría, para medir los anuncios.';

/** «¿Cómo se activa?»: el orden exacto, en pasos cortos (y cómo se detiene todo). */
export const PASOS_ACTIVAR_META: readonly string[] = [
  'El negocio autoriza por escrito el envío a Meta.',
  'Con esa autorización se activa el nivel General.',
  'Dirección activa el envío del negocio en Dirección › Conexiones › Envío a Meta.',
  'Activa «Enviar citas a Meta» en cada línea que quieras medir.',
  'Usa «Probar» en esa línea y revisa el evento en el Administrador de eventos de Meta.',
];

/** Cómo se detiene todo al instante. */
export const DETENER_META = 'Para detener todo al instante, desactiva el envío del negocio. Para una sola línea, desactiva esa línea.';

/** Lo que falta para que una línea envíe de verdad: «Falta activar: General, Cuenta». */
export function textoFaltaActivar(falta: readonly CapaEnvioMeta[]): string {
  return `Falta activar: ${falta.map(c => TEXTO_CAPA_META[c]).join(', ')}`;
}

/**
 * Las capas que faltan para el envío real, en orden. Pura: la usan el CRM (al leer) y el panel (al cambiar un
 * interruptor, antes de volver a leer). `solo_pruebas` no deja salir eventos reales: falta General.
 */
export function capasQueFaltan(general: EstadoGeneralMeta, cuenta: boolean, linea: boolean): CapaEnvioMeta[] {
  const falta: CapaEnvioMeta[] = [];
  if (general !== 'activo') falta.push('general');
  if (!cuenta) falta.push('cuenta');
  if (!linea) falta.push('linea');
  return falta;
}

/** el envío a Meta de una línea. `envioReal` = las tres capas activas; si no, `falta` dice cuáles. */
export interface EnvioMetaLinea {
  activo: boolean;
  /** Último cambio del interruptor de la línea (ISO) y quién; null si nunca se tocó (activo por defecto). */
  cambiadoEn: string | null;
  cambiadoPor: string | null;
  envioReal: boolean;
  falta: CapaEnvioMeta[];
}

/** el estado de las capas de arriba (lo mismo en Conexiones y en el interruptor de la cuenta). */
export interface EnvioMetaGeneral {
  general: {
    estado: EstadoGeneralMeta;
    /** El servidor tiene la dirección y la clave de la página del negocio (sin ellas no sale nada, ni la prueba). */
    paginaConfigurada: boolean;
    /** Hay un contacto de prueba del equipo (`CRM_META_CAPI_PRUEBA_CONTACTOS`): «Probar» solo usa ese. */
    contactoPrueba: boolean;
  };
  cuenta: { activo: boolean; cambiadoEn: string | null; cambiadoPor: string | null };
  /** El código de prueba de Meta que usará «Probar» (el guardado o el del servidor); null si no hay. No es secreto. */
  codigoPrueba: string | null;
  /** Cuántos correos reciben el aviso a marketing cuando se apaga el envío (Conexiones › Avisos de marketing). */
  avisosMarketing: number;
}

/** El motivo al apagar el envío a Meta (la Cuenta o una línea): obligatorio, corto, va en el correo a marketing. */
export const MOTIVO_APAGAR_META_MIN = 5;
export const MOTIVO_APAGAR_META_MAX = 300;

/** El motivo limpio (espacios de sobra fuera), o el mensaje para personas de por qué no vale. */
export function leerMotivoApagarMeta(valor: unknown): { ok: true; motivo: string } | { ok: false; mensaje: string } {
  const motivo = typeof valor === 'string' ? valor.replace(/\s+/gu, ' ').trim() : '';
  if (motivo.length < MOTIVO_APAGAR_META_MIN) {
    return { ok: false, mensaje: `Escribe por qué se apaga (al menos ${MOTIVO_APAGAR_META_MIN} caracteres): se le envía a marketing.` };
  }
  if (motivo.length > MOTIVO_APAGAR_META_MAX) return { ok: false, mensaje: `El motivo cabe en ${MOTIVO_APAGAR_META_MAX} caracteres.` };
  return { ok: true, motivo };
}

/**
 * `PUT /api/conexiones/whatsapp/:bandeja/meta` y `PATCH /api/ajustes/meta-capi`. Apagar pide `motivo`
 * (`leerMotivoApagarMeta`); encender no lo pide y, si llega, no se usa.
 */
export interface EntradaMetaLinea {
  encendido: boolean;
  motivo?: string | null;
}

export function validarEntradaMetaLinea(cuerpo: unknown): { valor: EntradaMetaLinea | null; detalles: DetalleCampo[] } {
  const o = objeto(cuerpo);
  if (!o || typeof o['encendido'] !== 'boolean') return { valor: null, detalles: [{ campo: 'encendido', mensaje: 'Debe ser sí o no.' }] };
  if (o['encendido']) return { valor: { encendido: true, motivo: null }, detalles: [] };
  const motivo = leerMotivoApagarMeta(o['motivo']);
  if (!motivo.ok) return { valor: null, detalles: [{ campo: 'motivo', mensaje: motivo.mensaje }] };
  return { valor: { encendido: false, motivo: motivo.motivo }, detalles: [] };
}

/** La forma de un código de prueba de Meta (`TEST12345`): letras, dígitos, `_` y `-`. */
export const PATRON_CODIGO_PRUEBA_META = /^[A-Za-z0-9_-]{4,40}$/;

/** `POST /api/conexiones/whatsapp/:bandeja/meta/probar`: el código de prueba (opcional si ya hay uno guardado). */
export interface EntradaProbarMetaLinea {
  codigoPrueba: string | null;
}

export function validarEntradaProbarMetaLinea(cuerpo: unknown): { valor: EntradaProbarMetaLinea | null; detalles: DetalleCampo[] } {
  const o = objeto(cuerpo) ?? {};
  const crudo = o['codigoPrueba'];
  if (crudo === undefined || crudo === null || (typeof crudo === 'string' && !crudo.trim())) return { valor: { codigoPrueba: null }, detalles: [] };
  if (typeof crudo !== 'string' || !PATRON_CODIGO_PRUEBA_META.test(crudo.trim())) {
    return { valor: null, detalles: [{ campo: 'codigoPrueba', mensaje: 'Copia el código tal cual aparece en Meta (por ejemplo TEST12345).' }] };
  }
  return { valor: { codigoPrueba: crudo.trim() }, detalles: [] };
}

/**
 * el resultado de «Probar» en una línea. Un solo evento de prueba, con el contacto de prueba del equipo y el
 * código de prueba de Meta. `pagina`: lo que contestó la página del negocio (contesta antes de llamar a Meta);
 * `meta`: lo que dice su registro de la respuesta de Meta, si ya está (null si no se pudo leer).
 */
export interface PruebaEnvioMeta {
  bandejaId: number;
  codigoPrueba: string;
  pagina: { estado: number; recibido: boolean; mensaje: string };
  meta: {
    encontrado: boolean;
    estado: number | null;
    eventosRecibidos: number | null;
    fbtraceId: string | null;
    duplicado: boolean;
    error: string | null;
  } | null;
  probadoEn: string;
}

export interface EstadoWhatsappConexiones {
  /** `sin_configurar`: el CRM no tiene Chatwoot; `sin_respuesta`: Chatwoot no contestó. */
  chatwoot: 'conectado' | 'sin_configurar' | 'sin_respuesta';
  lineas: LineaWhatsapp[];
  /** Si se puede agregar un número de la API oficial desde aquí y, si no, por qué (en palabras del negocio). */
  agregarOficial: { activo: boolean; motivo: string | null };
  /** Si se puede encender o apagar la IA desde aquí (Chatwoot configurado y rol que escribe). */
  puedeCambiarIa: boolean;
  /** Las bandejas en Chatwoot (para conectar un número por QR); null sin la dirección pública de Chatwoot. */
  enlaceChatwoot: string | null;
  /** quién puede conectar números (aquí y en Chatwoot). */
  quienConecta: QuienConectaNumeros;
  /**
   * cuántas líneas hay en uso. Por QR, con su tope (`CRM_NUMEROS_QR_MAX`, 10 por defecto; al llegar no se conectan
   * más). De la API oficial no hay tope propio (el que ponga Meta).
   */
  limites: { qr: { enUso: number; maximo: number }; oficial: { enUso: number } };
  medidoEn: string;
  /** las capas General y Cuenta del envío a Meta (cada línea trae la suya en `lineas[].meta`). */
  meta: EnvioMetaGeneral;
}

/** una persona con el permiso «Conexiones», que puede conectar números. */
export interface PersonaQueConecta {
  nombre: string;
  /** El rol que le da el permiso: «Gestión del negocio» o el de la plataforma. */
  rol: string;
  /** `vinculada`: también en Chatwoot; `sin_vincular`: solo aquí; `plataforma`: cuenta de la plataforma (no se vincula). */
  chatwoot: 'vinculada' | 'sin_vincular' | 'plataforma';
}

/**
 * quién puede conectar números de WhatsApp, aquí y en Chatwoot («Números por QR» y «Números oficiales»). Un solo
 * dueño: el permiso «Conexiones» del CRM. En Chatwoot cuenta con el usuario de Chatwoot vinculado (Pipeline › Asesoras en
 * Chatwoot). `respaldo`: cuántos usuarios de Chatwoot sin vínculo deja además el ajuste del servidor
 * (`CRM_NUMEROS_QR_USUARIOS`), solo si son administradores de Chatwoot.
 */
export interface QuienConectaNumeros {
  personas: PersonaQueConecta[];
  respaldo: number;
}

/** Lo que se ve de la página conectada. Nunca la clave: solo sus 4 últimos caracteres. */
export interface PaginaMetaConectada {
  paginaId: string;
  paginaNombre: string;
  instagramId: string | null;
  instagramUsuario: string | null;
  claveTermina: string;
  conectadaEn: string;
  conectadaPor: string | null;
}

/** «La atiende la IA» en una cuenta de Facebook o Instagram: preparado y apagado («Disponible pronto»). */
export interface IaRedPreparada {
  disponible: false;
  encendida: boolean;
  nota: string;
}

/** una página conectada aquí, con su interruptor de la IA preparado. */
export interface PaginaMetaEnConexiones extends PaginaMetaConectada {
  ia: IaRedPreparada;
}

/** una bandeja de mensajes de Facebook o Instagram que tiene Chatwoot (ocupada). */
export interface BandejaRedConectada {
  bandejaId: number;
  nombre: string;
  red: 'facebook' | 'instagram';
  ia: IaRedPreparada;
  enlaceChatwoot: string | null;
}

export interface EstadoMetaConexion {
  /** La primera página guardada en el CRM (la que usan las respuestas a comentarios); null si no hay. */
  pagina: PaginaMetaConectada | null;
  /** todas las páginas conectadas aquí (se pueden tener varias), la primera primero. */
  paginas: PaginaMetaEnConexiones[];
  /** las bandejas de mensajes de Facebook e Instagram que tiene Chatwoot. */
  bandejas: BandejaRedConectada[];
  /** `sin_bandejas`: Chatwoot no tiene ninguna (hoy, porque falta su aplicación de Meta en el servidor). */
  chatwoot: 'con_bandejas' | 'sin_bandejas' | 'sin_respuesta' | 'sin_configurar';
  /** `crm`: la guardó el negocio aquí; `servidor`: la puso el equipo técnico en el servidor; null: ninguna. */
  origen: 'crm' | 'servidor' | null;
  /**
   * Lo que falta para responder comentarios, en palabras del negocio (vacío si nada).: la aplicación de Meta la
   * pega el negocio aquí (`app`); ya no hay nada que dependa del equipo técnico.
   */
  faltaTecnico: string[];
  /** la aplicación de Meta que guardó el negocio (y si Chatwoot ya la tiene). */
  app: AppMetaConexion;
  /** las cuentas de Facebook e Instagram: las bandejas de Chatwoot, con lo que sabe el CRM de cada página. */
  cuentas: CuentaMetaConexion[];
}

export interface EstadoConexiones {
  whatsapp: EstadoWhatsappConexiones;
  meta: EstadoMetaConexion;
}

/** Lo que dice Meta de una clave de página al probarla (sin la clave). */
export interface PruebaPaginaMeta {
  paginaId: string;
  paginaNombre: string;
  instagramId: string | null;
  instagramUsuario: string | null;
}

/** Lo que dice Meta de un número de la API oficial al probarlo (sin la clave). */
export interface PruebaNumeroOficial {
  numero: string;
  nombreVerificado: string | null;
  /** El nombre con que quedará la línea en Chatwoot si no se escribe otro. */
  nombrePropuesto: string;
}

/**
 * lo que se borraría al quitar una línea (`GET /api/conexiones/whatsapp/:bandeja/quitar`), contado en Chatwoot y en
 * el CRM, sin datos de nadie. Es el mismo flujo de «Quitar número» de Chatwoot: por QR, además, se desconecta el
 * celular; en una de la API oficial no se toca la cuenta de Meta (Chatwoot solo deja de recibir sus mensajes).
 */
export interface ResumenQuitarLinea {
  bandejaId: number;
  /** Lo que hay que escribir para confirmar: el nombre de la línea. */
  nombre: string;
  tipo: TipoLineaWhatsapp;
  /** Conversaciones de la línea en Chatwoot (se borran con ella). */
  conversaciones: number;
  /** Leads del CRM que nacieron en esa línea y no tienen actividad en otra (se borran). */
  leads: number;
  /** Contactos de Chatwoot que solo hablaron por esa línea (se borran). */
  contactos: number;
}

/** Un paso de quitar una línea: `desconectar` (QR), `chatwoot`, `crm`, `evolution` (QR). */
export type PasoQuitarLinea = 'desconectar' | 'chatwoot' | 'crm' | 'evolution';

export const TEXTO_PASO_QUITAR: Readonly<Record<PasoQuitarLinea, string>> = {
  desconectar: 'Desconectar el celular',
  chatwoot: 'Borrar la línea en Chatwoot',
  crm: 'Borrar los leads que solo eran de esa línea',
  evolution: 'Quitar el número del servidor de QR',
};

/** `POST /api/conexiones/whatsapp/:bandeja/quitar` `{ confirmacion }`. Incompleto: lo hecho queda y se puede repetir. */
export interface InformeQuitarLinea {
  completo: boolean;
  pasos: { paso: PasoQuitarLinea; estado: 'hecho' | 'ya_estaba' | 'fallo' | 'pendiente'; detalle: string | null }[];
  conteos: { conversaciones: number; contactosBorrados: number; contactosConservados: number; leadsBorrados: number; leadsConservados: number };
}

/** Lo que devuelve conectar un número oficial: la línea creada en Chatwoot y si Meta ya le manda los mensajes. */
export interface ResultadoNumeroOficial {
  linea: { bandejaId: number; nombre: string; numero: string | null };
  estado: { conectado: boolean; motivo: string | null };
}

// ───────────────────────────── Entradas ─────────────────────────────

/** `POST /api/conexiones/whatsapp-oficial[/probar]`. */
export interface EntradaNumeroOficial {
  /** Opcional: si va vacío, «WhatsApp <número>». */
  nombre: string | null;
  phoneNumberId: string;
  wabaId: string;
  clave: string;
}

/** `POST /api/conexiones/meta/probar` y `PUT /api/conexiones/meta`. */
export interface EntradaPaginaMeta {
  clave: string;
}

/** `PUT /api/conexiones/whatsapp/:bandeja/ia`. */
export interface EntradaIaLinea {
  encendido: boolean;
}

/** `PUT /api/conexiones/whatsapp-oficial/:bandeja`: un nombre nuevo, una clave nueva o los dos. */
export interface EntradaEditarOficial {
  nombre?: string;
  clave?: string;
}

/** `PUT /api/conexiones/whatsapp/:bandeja/crm`. */
export interface EntradaCrmLinea {
  incluir: boolean;
}

export const NOMBRE_LINEA_MAX = 60;
const ID_META = /^\d{5,25}$/;
const CLAVE_META = /^[A-Za-z0-9._|-]{30,2048}$/;

/**
 * Atajo: acepta el identificador solo, el texto donde aparece o el enlace que lo lleva, y devuelve solo los números.
 * Con un enlace, mira primero los parámetros que lo nombran (`phone_number_id`, `waba_id`, `asset_id`,
 * `business_account_id`, `id`); si no, la única serie de 5 a 25 cifras del texto. `null` si no hay ninguna o hay varias
 * y no se sabe cuál es. Pura.
 */
export function idDeMetaDesdeTexto(crudo: unknown, preferidos: readonly string[] = []): string | null {
  const t = typeof crudo === 'string' || typeof crudo === 'number' ? String(crudo).trim() : '';
  if (!t) return null;
  if (ID_META.test(t)) return t;
  const parametros = [...preferidos, 'phone_number_id', 'waba_id', 'asset_id', 'business_account_id', 'id'];
  for (const p of parametros) {
    const m = new RegExp(`[?&#]${p}=(\\d{5,25})(?:[&#]|$)`).exec(t);
    if (m) return m[1]!;
  }
  const series = [...new Set(t.match(/\d{5,25}/g) ?? [])];
  return series.length === 1 ? series[0]! : null;
}

/** La clave de acceso de Meta: sin espacios ni comillas. Si viene con «Bearer » o entre comillas, se limpia. Pura. */
export function claveDeMeta(crudo: unknown): string | null {
  const t = typeof crudo === 'string' ? crudo.trim().replace(/^bearer\s+/i, '').replace(/^["']|["']$/g, '') : '';
  return CLAVE_META.test(t) ? t : null;
}

function objeto(cuerpo: unknown): Record<string, unknown> | null {
  return cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : null;
}

/** Valida y limpia el formulario del número oficial. Los errores, por campo y en palabras del negocio. Pura. */
export function validarEntradaNumeroOficial(cuerpo: unknown): { valor: EntradaNumeroOficial | null; detalles: DetalleCampo[] } {
  const o = objeto(cuerpo);
  if (!o) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };
  const detalles: DetalleCampo[] = [];
  const nombreCrudo = typeof o['nombre'] === 'string' ? o['nombre'].replace(/\s+/g, ' ').trim() : '';
  if (o['nombre'] !== undefined && o['nombre'] !== null && typeof o['nombre'] !== 'string') detalles.push({ campo: 'nombre', mensaje: 'Escribe un nombre o déjalo vacío.' });
  if (nombreCrudo && (nombreCrudo.length < 3 || nombreCrudo.length > NOMBRE_LINEA_MAX)) {
    detalles.push({ campo: 'nombre', mensaje: `Entre 3 y ${NOMBRE_LINEA_MAX} caracteres, o déjalo vacío.` });
  }
  const phoneNumberId = idDeMetaDesdeTexto(o['phoneNumberId'], ['phone_number_id']);
  if (!phoneNumberId) detalles.push({ campo: 'phoneNumberId', mensaje: 'Pega el identificador del número: solo números.' });
  const wabaId = idDeMetaDesdeTexto(o['wabaId'], ['waba_id', 'business_account_id', 'asset_id']);
  if (!wabaId) detalles.push({ campo: 'wabaId', mensaje: 'Pega el identificador de la cuenta de WhatsApp Business: solo números.' });
  if (phoneNumberId && wabaId && phoneNumberId === wabaId) detalles.push({ campo: 'wabaId', mensaje: 'Es el mismo número del identificador del número. Revisa los dos.' });
  const clave = claveDeMeta(o['clave']);
  if (!clave) detalles.push({ campo: 'clave', mensaje: 'Pega la clave de acceso completa, sin espacios.' });
  if (detalles.length) return { valor: null, detalles };
  return { valor: { nombre: nombreCrudo || null, phoneNumberId: phoneNumberId!, wabaId: wabaId!, clave: clave! }, detalles };
}

/** Valida la clave de la página. Pura. */
export function validarEntradaPaginaMeta(cuerpo: unknown): { valor: EntradaPaginaMeta | null; detalles: DetalleCampo[] } {
  const o = objeto(cuerpo);
  if (!o) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };
  const clave = claveDeMeta(o['clave']);
  if (!clave) return { valor: null, detalles: [{ campo: 'clave', mensaje: 'Pega la clave de acceso de la página completa, sin espacios.' }] };
  return { valor: { clave }, detalles: [] };
}

export function validarEntradaCrmLinea(cuerpo: unknown): { valor: EntradaCrmLinea | null; detalles: DetalleCampo[] } {
  const o = objeto(cuerpo);
  if (!o || typeof o['incluir'] !== 'boolean') return { valor: null, detalles: [{ campo: 'incluir', mensaje: 'Debe ser sí o no.' }] };
  return { valor: { incluir: o['incluir'] }, detalles: [] };
}

export function validarEntradaIaLinea(cuerpo: unknown): { valor: EntradaIaLinea | null; detalles: DetalleCampo[] } {
  const o = objeto(cuerpo);
  if (!o || typeof o['encendido'] !== 'boolean') return { valor: null, detalles: [{ campo: 'encendido', mensaje: 'Debe ser sí o no.' }] };
  return { valor: { encendido: o['encendido'] }, detalles: [] };
}

// ───────────────────────────── Textos de las tarjetas ─────────────────────────────

/**
 * «¿Cómo se hace?» de cada conector: de 3 a 5 pasos cortos; cada uno dice qué copiar y dónde pegarlo y, si el
 * proveedor tiene una pantalla para eso, lleva el enlace directo. Nada de anexos, artículos ni decisiones: solo lo que
 * hace el negocio. Lo de Meta sale de la guía.
 */
const ENLACE_USUARIOS_SISTEMA = { texto: 'Abrir usuarios del sistema', url: 'https://business.facebook.com/settings/system-users' };
const ENLACE_APPS_META = { texto: 'Abrir Mis apps de Meta', url: 'https://developers.facebook.com/apps' };
const ENLACE_BUCKETS = { texto: 'Abrir Cloud Storage', url: 'https://console.cloud.google.com/storage/browser' };
const ENLACE_CUENTAS_SERVICIO = { texto: 'Abrir cuentas de servicio', url: 'https://console.cloud.google.com/iam-admin/serviceaccounts' };
/** Mercado Pago: «Integraciones» de su panel de desarrolladores (mercadopago.com.co/developers, consultado). */
const ENLACE_APPS_MERCADO_PAGO = { texto: 'Abrir tus integraciones', url: 'https://www.mercadopago.com.co/developers/panel/app' };

export const PASOS_CONECTOR = {
  quienConecta: [
    { titulo: 'Dale el permiso', detalle: 'En Usuarios, abre a la persona y dale el rol «Gestión del negocio».', enlace: { texto: 'Abrir Usuarios', url: '/panel/usuarios' } },
    {
      titulo: 'Vincula su usuario de Chatwoot',
      detalle: 'En Pipeline › Equipos › «Asesoras en Chatwoot», elige su usuario de Chatwoot.',
      enlace: { texto: 'Abrir Asesoras en Chatwoot', url: '/panel/pipeline-asesoras?vista=equipos' },
    },
    { titulo: 'Listo', detalle: 'Desde ese momento puede conectar y quitar números aquí y en Chatwoot.' },
  ],
  whatsappQr: [
    { titulo: 'Abre «Números por QR»', detalle: 'Pulsa «Agregar otra línea»: se abre Chatwoot. Allí, «Conectar otro número».' },
    { titulo: 'Escanea el código', detalle: 'En el celular: WhatsApp › Dispositivos vinculados › Vincular un dispositivo, y apunta al código.' },
    { titulo: 'Regístrala en el CRM', detalle: 'Vuelve aquí y pulsa «Registrar en el CRM» en la línea nueva: sus conversaciones tendrán ficha y lugar en el pipeline.' },
  ],
  whatsappOficial: [
    { titulo: 'Usa un número libre', detalle: 'El número no puede estar en la app de WhatsApp del celular. Si lo está, borra primero esa cuenta en la app.' },
    {
      titulo: 'Copia los dos identificadores',
      detalle: 'En WhatsApp Manager › Números de teléfono están el del número y el de la cuenta. Cópialos y pégalos aquí.',
      enlace: { texto: 'Abrir WhatsApp Manager', url: 'https://business.facebook.com/wa/manage/phone-numbers/' },
    },
    {
      titulo: 'Crea la clave de acceso',
      detalle: 'En Usuarios del sistema, genera una clave de acceso («token») que no caduque, con los permisos de WhatsApp. Cópiala: Meta no la vuelve a mostrar.',
      enlace: ENLACE_USUARIOS_SISTEMA,
    },
    { titulo: 'Prueba y conecta', detalle: 'Pulsa «Agregar otra línea», pega los tres datos y «Probar conexión». Si sale bien, «Conectar» crea la línea en Chatwoot.' },
  ],
  metaApp: [
    { titulo: 'Abre la app del negocio', detalle: 'En Mis apps de Meta, abre la app del negocio (o crea una de tipo «Empresa»).', enlace: ENLACE_APPS_META },
    { titulo: 'Copia los dos datos', detalle: 'En Configuración de la app › Básica: copia el «Identificador de la app» y la «Clave secreta» (pulsa «Mostrar»).' },
    { titulo: 'Pégalos aquí', detalle: 'Pulsa «Configurar», pégalos y guarda. La clave secreta se guarda cifrada y no se vuelve a mostrar.' },
  ],
  facebook: [
    { titulo: 'Primero, la app de Meta', detalle: 'Es la primera fila de esta sección. Sin ella no se puede conectar ninguna página.' },
    {
      titulo: 'Genera la clave de la página',
      detalle: 'En el Explorador de la API Graph, elige la app del negocio y la página, y genera la clave de acceso de la página («token»).',
      enlace: { texto: 'Abrir el Explorador', url: 'https://developers.facebook.com/tools/explorer/' },
    },
    {
      titulo: 'Hazla de larga duración',
      detalle: 'Pega esa clave en el Depurador de tokens y pulsa «Ampliar token de acceso». Copia la nueva.',
      enlace: { texto: 'Abrir el Depurador', url: 'https://developers.facebook.com/tools/debug/accesstoken/' },
    },
    { titulo: 'Conecta la página', detalle: 'Pulsa «Conectar página», pega la clave y guarda. Puedes conectar varias.' },
  ],
  instagram: [
    { titulo: 'Cuenta profesional', detalle: 'En la app de Instagram: Configuración › Tipo de cuenta › Cambiar a cuenta profesional.' },
    {
      titulo: 'Vincúlala a la página',
      detalle: 'En la configuración del negocio de Meta › Cuentas de Instagram, vincula la cuenta a la página de Facebook.',
      enlace: { texto: 'Abrir cuentas de Instagram', url: 'https://business.facebook.com/settings/instagram-account-assets' },
    },
    { titulo: 'Permite los mensajes', detalle: 'En la app: Configuración › Mensajes › Herramientas conectadas › «Permitir acceso a los mensajes».' },
    { titulo: 'Conecta la cuenta', detalle: 'Pulsa «Conectar cuenta» y pega la clave de la página a la que está vinculada.' },
  ],
  copiaExterna: [
    { titulo: 'Crea el bucket', detalle: 'En Cloud Storage › Buckets › Crear: un nombre único y «Impedir el acceso público» activado. Copia el nombre.', enlace: ENLACE_BUCKETS },
    { titulo: 'Crea la cuenta de servicio', detalle: 'En Cuentas de servicio › Crear cuenta de servicio (por ejemplo «respaldo-crm»), sin roles en el proyecto.', enlace: ENLACE_CUENTAS_SERVICIO },
    {
      titulo: 'Dale permiso en el bucket',
      detalle: 'En el bucket › Permisos › Otorgar acceso: esa cuenta con el rol «Usuario de objetos de Storage» (sube y borra las copias viejas).',
      enlace: ENLACE_BUCKETS,
    },
    { titulo: 'Descarga la clave', detalle: 'En la cuenta de servicio › Claves › Agregar clave › JSON. Sube aquí ese archivo y escribe el nombre del bucket.', enlace: ENLACE_CUENTAS_SERVICIO },
    { titulo: 'Prueba y enciende', detalle: 'Pulsa «Probar conexión» y, si sale bien, enciende la copia. Después borra el archivo de tu computador.' },
  ],
  mercadoPago: [
    {
      titulo: 'Abre la aplicación del negocio',
      detalle: 'Con la cuenta de Mercado Pago del negocio, entra a «Tus integraciones» y abre su aplicación (o crea una).',
      enlace: ENLACE_APPS_MERCADO_PAGO,
    },
    {
      titulo: 'Copia el Access Token',
      detalle: 'En Credenciales › Producción. Si lo pide, pulsa «Activar ambiente de producción» antes. Copia el Access Token.',
      enlace: ENLACE_APPS_MERCADO_PAGO,
    },
    {
      titulo: 'Configura los avisos',
      detalle: 'En Webhooks › Configurar notificación: pega la dirección de avisos de esta fila, marca «Pagos» y guarda. Revela la clave secreta y cópiala.',
      enlace: ENLACE_APPS_MERCADO_PAGO,
    },
    { titulo: 'Pega, prueba y enciende', detalle: 'Pulsa «Configurar», pega los dos datos y «Guardar y probar». La prueba solo consulta: no cobra nada. Si sale bien, enciende.' },
  ],
} as const satisfies Record<string, readonly PasoConector[]>;

/** Las ayudas (?) de cada campo. */
export const AYUDAS_CONEXIONES = {
  nombreLinea: 'Así verán la línea las asesoras en Chatwoot. Si lo dejas vacío, se llama «WhatsApp» y el número.',
  phoneNumberId: 'Un número largo que Meta le da a cada teléfono (Phone Number ID). No es el número de celular.',
  wabaId: 'El número de la cuenta de WhatsApp Business donde está el teléfono (WABA ID).',
  claveWhatsapp: 'La clave de acceso del usuario del sistema en Meta. La guarda Chatwoot: aquí no se guarda ni se vuelve a mostrar.',
  clavePagina: 'La clave de la página de Facebook (token de acceso de la página). Se guarda cifrada y no se vuelve a mostrar: solo sus 4 últimos caracteres.',
  quitarLinea:
    'Borramos la línea en Chatwoot con sus conversaciones, y los contactos y leads que solo eran de esa línea. Si es por QR, además desconectamos el celular. Si es una línea oficial, la cuenta de WhatsApp Business en Meta no se toca. No se puede deshacer.',
  appIdMeta: 'El número de la app de Meta del negocio (App ID). Está en Configuración de la app › Básica.',
  appSecretMeta: 'La clave secreta de esa misma app (App Secret). Se guarda cifrada y no se vuelve a mostrar.',
  mercadoPagoToken: 'El Access Token de producción de la aplicación del negocio. Se guarda cifrado y no se vuelve a mostrar.',
  mercadoPagoClaveAvisos: 'La clave secreta que muestra Mercado Pago en Webhooks › Configurar notificación. Sirve para saber que cada aviso de pago viene de Mercado Pago.',
  mercadoPagoDireccion: 'Pega esta dirección en Mercado Pago, en Webhooks › Configurar notificación, con el evento «Pagos».',
  cuentaServicio: 'El archivo .json que descarga Google Cloud al crear la clave de la cuenta de servicio. Se guarda cifrado.',
  bucket: 'El nombre de la carpeta de Cloud Storage («bucket») donde se guardan las copias. Está en Cloud Storage › Buckets.',
  horaCopia: 'A qué hora de la noche se sube la copia (hora de Colombia).',
  retencion: 'Cuántas copias se guardan de cada tipo. Las más viejas se borran solas.',
  registrarCrm:
    'Desde ahora y también con quienes ya escribieron por esa línea: el CRM crea su ficha y la pone en el pipeline, y sus conversaciones se reparten entre las asesoras de la línea principal, igual que allí. La IA no atiende las líneas por QR.',
} as const;
