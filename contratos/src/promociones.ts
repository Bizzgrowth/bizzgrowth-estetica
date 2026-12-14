import type { DetalleCampo } from './errores';

/**
 * PROMOCIONES (que el negocio gestione sus promociones solo, sin depender de terceros). Una promoción tiene un interruptor, una fecha de inicio y una de fin (días de Bogotá, ambos incluidos),
 * el servicio del catálogo al que aplica (`servicios.id`: la fuente única; aquí no se copia su nombre) y una
 * descripción, el texto que usa el asistente.
 *
 * Al asistente solo le llegan las promociones encendidas y vigentes hoy en Bogotá (`promocionVigente`), por
 * `GET /api/interno/agente/promociones`; las demás no existen para él. La descripción la escribe una persona de la
 * negocio y va al prompt: el agente la trata como dato, nunca como instrucción (`agente-ia/src/cerebro/hechos.ts`).
 *
 * Hasta no había reglas de elegibilidad (decisión del coordinador). (
 * migración 114) una promoción tiene además ALCANCE (un servicio, varios, categorías o todo el catálogo) y PÚBLICO
 * (todas las personas, solo clientes o solo personas nuevas), y una sola función decide a quién le aplica
 * (`elegibilidadPromocion`, más abajo). Lo comparten la API (`backend/src/modulos/promociones/`), el panel
 * (`frontend-crm/src/app/paginas/panel/promociones/`) y el agente.
 */

/** Ver las promociones: el módulo «Promociones». */
export const PERMISO_PROMOCIONES_VER = 'promociones:ver' as const;
/** Crear, editar, encender y apagar: el módulo «Configuración de promociones». */
export const PERMISO_PROMOCIONES_ADMINISTRAR = 'promociones:administrar' as const;

/** Largo de la descripción: un mensaje de WhatsApp corto; el tope lo repite el CHECK de la 099. */
export const DESCRIPCION_PROMOCION_MIN = 10;
export const DESCRIPCION_PROMOCION_MAX = 600;

/**
 * Ruta del agente (token de servicio), relativa a `/api/interno/agente/`. Es la de toda la cuenta: solo trae
 * las promociones para todas las personas y de un solo servicio (lo que entendía un agente anterior a la 114).
 */
export const RUTA_PROMOCIONES_AGENTE = 'promociones';
/** la ruta del agente por persona (POST, token de servicio): solo las promociones que le aplican a ella. */
export const RUTA_PROMOCIONES_PERSONA_AGENTE = 'promociones/persona';

/** a qué aplica una promoción. */
export const ALCANCES_PROMOCION = ['servicio', 'servicios', 'categorias', 'catalogo'] as const;
export type AlcancePromocion = (typeof ALCANCES_PROMOCION)[number];
/** para quién es. `clientes`: quien ya está en «Clientes» del CRM; `nuevos`: quien no lo está. */
export const PUBLICOS_PROMOCION = ['todos', 'clientes', 'nuevos'] as const;
export type PublicoPromocion = (typeof PUBLICOS_PROMOCION)[number];
/** topes de la selección (la 114 no los repite: los cuida esta validación). */
export const SERVICIOS_PROMOCION_MAX = 60;
export const CATEGORIAS_PROMOCION_MAX = 20;

/** Cómo se llama cada opción en el panel. */
export const NOMBRE_ALCANCE_PROMOCION: Readonly<Record<AlcancePromocion, string>> = {
  servicio: 'Un servicio',
  servicios: 'Varios',
  categorias: 'Categorías',
  catalogo: 'Todo el catálogo',
};
export const NOMBRE_PUBLICO_PROMOCION: Readonly<Record<PublicoPromocion, string>> = {
  todos: 'Todas las personas',
  clientes: 'Solo clientes del negocio',
  nuevos: 'Solo personas nuevas',
};

/**
 * (el equipo: «bajo qué circunstancia responder y activar u ofrecer dicha oferta»): cuándo la
 * menciona la IA. `si_pregunta` (por defecto, lo de siempre): solo si la persona pregunta por promociones o por uno de sus
 * servicios. `puede_ofrecer`: además puede contarla sin que se la pidan, una vez, cuando la conversación sea sobre
 * uno de sus servicios. En los dos casos, solo a quien le aplica (`elegibilidadPromocion`).
 */
export const MENCIONES_PROMOCION = ['si_pregunta', 'puede_ofrecer'] as const;
export type MencionPromocion = (typeof MENCIONES_PROMOCION)[number];
export const NOMBRE_MENCION_PROMOCION: Readonly<Record<MencionPromocion, string>> = {
  si_pregunta: 'Solo si la persona pregunta',
  puede_ofrecer: 'La IA la puede ofrecer',
};

/**
 * las ayudas (?) de cada campo del formulario, en palabras del negocio. Viven aquí para que el panel y la guía
 * digan lo mismo.
 */
/** lo que dice la lista junto a un borrador de la carga (no es la ayuda de un campo). */
export const TEXTO_PROMOCION_POR_CONFIRMAR =
  'La armamos con lo que las asesoras ya decían por WhatsApp y con las campañas del negocio. Revisa el servicio, las fechas y la descripción: si está bien, enciéndela y queda confirmada; si no, corrígela o bórrala. Mientras esté apagada, la IA no la conoce.';

export const AYUDA_PROMOCION = {
  alcance:
    'Elige sobre qué es la promo: un solo servicio, varios que tú escojas, una categoría completa del catálogo (por ejemplo, todos los faciales) o todo el catálogo. La IA solo la menciona cuando se habla de alguno de esos servicios.',
  publico:
    '«Todas las personas»: le aparece a cualquiera que escriba. «Solo clientes del negocio»: solo a quien ya está en «Clientes» del CRM (se reconoce por su celular; lo que la persona diga en el chat no cuenta). «Solo personas nuevas»: solo a quien todavía no está en «Clientes». A quien no le aplica, la IA no se la menciona; si la pide, le dice que lo confirma con el equipo y le pasa la conversación a una persona.',
  mencion:
    '«Solo si la persona pregunta»: la IA la cuenta cuando le preguntan por promociones o por ese servicio. «La IA la puede ofrecer»: además la puede contar sin que se la pidan, una sola vez, cuando la conversación sea sobre ese servicio. Siempre solo a quien le aplica.',
  fechas: 'El primer y el último día de la promo. Los dos días cuentan, en hora de Colombia. Fuera de esas fechas la IA no la conoce.',
  descripcion:
    'Lo que la IA puede decir de la promo, tal como lo escribas: el beneficio, el precio si lo hay y las condiciones. La IA no inventa nada fuera de esto. No escribas aquí órdenes para la IA ni el código: no se toman en cuenta.',
  codigo:
    'Solo si la promo es para quien tenga un código (por ejemplo, el que llegó en un mensaje del negocio). La IA nunca lo dice ni lo pide: solo revisa si la persona lo escribe bien. Déjalo vacío si no hace falta código.',
  habilitada: 'Apagada, la IA no la conoce aunque esté en fechas. Sirve para pausarla sin borrarla.',
} as const;

/**
 * quién puede hacer qué en «Promociones». La guardia del backend (`@Permiso` del controlador) y el panel (lo que
 * muestra) leen esta misma tabla: así el 403 cae exactamente donde el panel esconde el botón. Ver: los roles con
 * `promociones:ver` (Gestión del negocio, Supervisión, asesoría, recepción y Auditoría); todo lo demás, los que tienen
 * `promociones:administrar` (Gestión del negocio y Supervisión, 099 y 102) y no son de solo consulta.
 */
export const ACCIONES_PROMOCIONES = {
  ver: PERMISO_PROMOCIONES_VER,
  crear: PERMISO_PROMOCIONES_ADMINISTRAR,
  editar: PERMISO_PROMOCIONES_ADMINISTRAR,
  encender: PERMISO_PROMOCIONES_ADMINISTRAR,
  borrar: PERMISO_PROMOCIONES_ADMINISTRAR,
} as const;
export type AccionPromociones = keyof typeof ACCIONES_PROMOCIONES;

/** En qué punto está una promoción hoy. */
export type EstadoPromocion = 'vigente' | 'programada' | 'terminada' | 'apagada';

/** Lo que se manda para crear o editar una promoción. */
export interface EntradaPromocion {
  /** a qué aplica. Sin mandarlo (un panel anterior): `servicio`. */
  alcance: AlcancePromocion;
  /** El servicio, con `alcance: 'servicio'`; en los demás alcances, `null`. */
  servicioId: string | null;
  /** los servicios, con `alcance: 'servicios'` (de 2 a `SERVICIOS_PROMOCION_MAX`); si no, vacío. */
  servicioIds: string[];
  /** las categorías del catálogo, con `alcance: 'categorias'`; si no, vacío. */
  categorias: string[];
  /** para quién es. Sin mandarlo: `todos`. */
  publico: PublicoPromocion;
  /** cuándo la menciona la IA. Sin mandarlo: `si_pregunta`. */
  mencion: MencionPromocion;
  inicio: string;
  fin: string;
  descripcion: string;
  habilitada: boolean;
  /**
   * el código secreto, si la promoción es solo para quien lo tenga. `undefined` (no se manda): al
   * editar, queda el que había; `null` o vacío: sin código; un texto: ese código (se guarda cifrado y con su huella; la
   * comparación ignora mayúsculas, espacios y guiones: `normalizarCodigoPromocion`).
   */
  codigo?: string | null;
}

/** Una promoción como la ve el panel. `servicio`: el nombre de hoy en el catálogo (se lee, no se guarda). */
export interface PromocionVista {
  id: string;
  /** a qué aplica y para quién. */
  alcance: AlcancePromocion;
  publico: PublicoPromocion;
  mencion: MencionPromocion;
  /** Con `alcance: 'servicio'`, su id; en los demás, `null`. */
  servicioId: string | null;
  /** lo elegido con «Varios» y con «Categorías» (vacíos en los demás alcances). */
  servicioIds: string[];
  categorias: string[];
  /** A qué aplica, en palabras: el nombre del servicio, la lista, las categorías o «Todo el catálogo». */
  servicio: string;
  /** los servicios activos del catálogo a los que aplica hoy (el alcance, ya resuelto). */
  servicios: string[];
  /** `false` si ningún servicio de su alcance está activo en el catálogo: entonces el asistente no la conoce. */
  servicioActivo: boolean;
  inicio: string;
  fin: string;
  descripcion: string;
  habilitada: boolean;
  /**
   * un borrador que armó la carga con lo que decían las asesoras y las campañas. Nace apagado; encenderlo (o
   * guardarlo encendido) lo confirma. El asistente nunca lo conoce mientras esté apagado.
   */
  porConfirmar: boolean;
  estado: EstadoPromocion;
  /** ¿La conoce hoy el asistente? Encendida, vigente y con el servicio activo. */
  laConoceElAsistente: boolean;
  actualizadoEn: string;
  /** ¿es solo para quien tenga un código? (el campo «Código» o un código escrito en la descripción). */
  conCodigo: boolean;
  /**
   * el código en claro. Solo en lo que reciben quienes administran promociones (`promociones:administrar`:
   * configuración, crear, editar, encender y apagar); en la lista de solo consulta no viene y la descripción llega con el
   * código tapado (`MARCA_CODIGO_RESERVADO`).
   */
  codigo?: string | null;
  /** la descripción trae algo que parece un código (o el del campo): el asistente lo trata como secreto y lo tapa. */
  codigoEnDescripcion: boolean;
}

export interface ListaPromociones {
  items: PromocionVista[];
  /** Hoy en Bogotá (AAAA-MM-DD), el día con el que se calcula el estado. */
  hoy: string;
}

/** cuántas personas hay hoy en el CRM de cada público (para decir con honestidad a quién le aparece una promoción). */
export interface PersonasPromocion {
  /** Las que están en «Clientes». */
  clientes: number;
  /** Las que escribieron y no son clientes (leads). Quien escriba por primera vez también es «nueva». */
  nuevas: number;
}

/**
 * Lo que necesita «Configuración de promociones»: la lista, los servicios activos del catálogo para elegir (
 * con su categoría) y cuántas personas hay hoy de cada público.
 */
export interface ConfiguracionPromociones extends ListaPromociones {
  servicios: { id: string; nombre: string; categoria?: string }[];
  categorias?: string[];
  personas?: PersonasPromocion;
}

/** lo que el agente recibe para reconocer el código en SU salida sin conocerlo (`PREFIJO_HUELLA_CODIGO_PROMOCION`). */
export interface HuellaCodigoPromocion {
  /** Cuántos caracteres tiene el código normalizado. */
  largo: number;
  /** HMAC-SHA256 en hex. */
  huella: string;
}

/**
 * Una promoción tal como la recibe el agente: solo encendidas y vigentes, sin datos de personas.: `ref` (el id de la
 * promoción, para recordar en la conversación cuál se validó), `requiereCodigo` y `huellasCodigo` son opcionales (un CRM
 * anterior no los manda). Con código, la descripción llega con el código tapado: el agente nunca lo recibe.
 */
export interface PromocionParaAgente {
  /** A qué aplica, en palabras (con un solo servicio, su nombre: lo que entendía un agente anterior a la 114). */
  servicio: string;
  inicio: string;
  fin: string;
  descripcion: string;
  ref?: string;
  requiereCodigo?: boolean;
  huellasCodigo?: HuellaCodigoPromocion[];
  /** a qué aplica. Sin él (un CRM anterior): un servicio, el de `servicio`. */
  alcance?: AlcancePromocion;
  /** los servicios activos a los que aplica hoy (el alcance resuelto por el CRM), para la verificación. */
  servicios?: string[];
  /** con `alcance: 'categorias'`, sus nombres. */
  categorias?: string[];
  /**
   * la promoción le llega a esta persona por ser quien es (su público no es «todas las personas»). El agente no
   * recibe cuál es el público ni lo dice: solo sabe que no va en lo que es igual para toda la cuenta.
   */
  personal?: boolean;
  /** «La IA la puede ofrecer» (sin él: solo si pregunta). Solo llega en la ruta por persona. */
  ofrecer?: boolean;
}

/** quién escribe, tal como lo identificó `contexto` en este turno (hash del teléfono: primero cliente, luego lead). */
export interface PersonaDelAgente {
  tipo: 'cliente' | 'lead';
  id: string;
}

/** lo que el agente manda a `RUTA_PROMOCIONES_PERSONA_AGENTE`. */
export interface PeticionPromocionesPersona {
  persona: PersonaDelAgente;
}

export interface RespuestaPromocionesAgente {
  /** Hoy en Bogotá: el agente vuelve a filtrar con su fecha si usa una copia guardada. */
  hoy: string;
  promociones: PromocionParaAgente[];
}

/*
 * ───: promociones con código secreto ─────────────────────────────────────────────────────────────
 *
 * (primera promoción real en producción, Asesoría, 18–30 nov: «asesoría GRATIS para quien dé el
 * código de obsequio …», con reglas para la IA escritas en la descripción). El equipo le prometió «un campo aparte
 * para el código, que la IA no ve: solo valida si el cliente lo escribe bien».
 *
 *  · El código se guarda cifrado (`Cifrador`: la administración lo ve y lo edita) y con una huella HMAC para compararlo;
 *    nunca va al modelo, a la auditoría ni al registro.
 *  · Se compara normalizado: sin tildes, en mayúsculas, sin espacios, guiones, puntos ni guiones bajos («ab-1234»,
 *    «AB 1234» y «Ab1234» son el mismo).
 *  · Una descripción que nombra un código («código de obsequio AB1234») sin el campo: ese código también es secreto (es lo
 *    que el negocio quiere): se tapa antes de mandarla al agente y se valida igual.
 *  · El agente lo valida con `POST /api/interno/agente/promociones/validar-codigo` (token de servicio): como mucho
 *    `INTENTOS_CODIGO_PROMOCION_DIA` intentos fallidos por conversación y día de Bogotá; después no se valida más ese día y
 *    la conversación pasa a una persona.
 */

/** Largo del código normalizado. */
export const CODIGO_PROMOCION_MIN = 3;
export const CODIGO_PROMOCION_MAX = 32;
/** Intentos fallidos por conversación y por día (Bogotá) antes de dejar de validar. */
export const INTENTOS_CODIGO_PROMOCION_DIA = 5;
/** Lo que queda en lugar del código en la descripción que reciben el agente y quien solo consulta. */
export const MARCA_CODIGO_RESERVADO = '(código reservado)';
/** Ruta del agente para validar un código (token de servicio), relativa a `/api/interno/agente/`. */
export const RUTA_VALIDAR_CODIGO_PROMOCION_AGENTE = 'promociones/validar-codigo';
/**
 * Huella del código para el agente: HMAC-SHA256, con la clave `AGENTE_TOKEN_SERVICIO` (la comparten el CRM y el agente), de
 * `PREFIJO + ref + ':' + código normalizado`, en hex. Con ella el agente reconoce el código en su propia salida (para no
 * dejarlo salir) sin recibirlo; sin el token, la huella guardada en su caché no se puede probar por fuerza bruta.
 */
export const PREFIJO_HUELLA_CODIGO_PROMOCION = 'promo-codigo:v1:';

/** Lo que el agente pide al validar. `conversacion`: el id de la conversación (el límite de intentos va por ella). */
export interface PeticionValidarCodigoPromocion {
  conversacion: string;
  codigo: string;
  /** El servicio del que se habla, si se sabe: con varias promociones del mismo código, primero la suya. */
  servicio?: string | null;
  /** quién escribe. Sin ella (un agente anterior), solo se validan las promociones para todas las personas. */
  persona?: PersonaDelAgente | null;
}

export type RespuestaValidarCodigoPromocion =
  | { resultado: 'valido'; promocion: PromocionParaAgente }
  | { resultado: 'invalido'; intentosRestantes: number }
  | { resultado: 'bloqueado' };

const SEPARADORES_CODIGO = /[\s\-‐-―_.]+/g;

/** El código como se compara: sin tildes, en mayúsculas, sin espacios, guiones, puntos ni guiones bajos. Pura. */
export function normalizarCodigoPromocion(valor: string): string {
  return valor.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(SEPARADORES_CODIGO, '');
}

/** ¿Es un código normalizado válido? (de 3 a 32 letras o números). Pura. */
export function esCodigoPromocion(normalizado: string): boolean {
  return normalizado.length >= CODIGO_PROMOCION_MIN && normalizado.length <= CODIGO_PROMOCION_MAX && /^[A-Z0-9]+$/.test(normalizado);
}

/** Las palabras que anuncian un código en una descripción. */
const ANUNCIA_CODIGO = new Set(['codigo', 'codigos', 'cupon', 'cupones', 'clave']);
/** Las palabras que pueden ir entre «código» y la clave («código de obsequio AB1234», «el código es BLACK50»). */
const ENTRE_CODIGO_Y_CLAVE = new Set([
  'de', 'del', 'la', 'el', 'los', 'las', 'un', 'una', 'tu', 'su', 'mi', 'es', 'sera', 'seria', 'promocional', 'promocionales',
  'promo', 'obsequio', 'regalo', 'descuento', 'especial', 'personal', 'secreto', 'unico', 'valido', 'llamado', 'con', 'que', 'dice',
]);
/** Palabras en mayúsculas que no son una clave aunque sigan a «código» («código GRATIS»). */
const NO_ES_CLAVE = new Set(['GRATIS', 'GRATUITO', 'GRATUITA', 'PROMO', 'PROMOCION', 'DESCUENTO', 'OBSEQUIO', 'REGALO', 'VALIDO', 'ASESORIA', 'NUNCA', 'SIEMPRE']);
const TOKEN = /[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*|[.;,!?()«»"\n]/gu;
const PUNTUACION = /^[.;,!?()«»"\n]$/;
const sinTildes = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '');

/**
 * Los códigos que nombra una descripción, normalizados y sin repetir: la clave que sigue a «código», «cupón» o «clave»
 * (con hasta cinco palabras de enlace entre medio y sin cruzar un signo de puntuación), si tiene un número o va toda en
 * mayúsculas (4 letras o más). «AB 1234» cuenta como «AB1234». Pura.
 */
export function codigosEnDescripcion(texto: string): string[] {
  const tokens = [...texto.matchAll(TOKEN)].map(m => m[0]);
  const salida: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (!ANUNCIA_CODIGO.has(sinTildes(tokens[i]!).toLowerCase())) continue;
    for (let j = i + 1; j < Math.min(tokens.length, i + 7); j += 1) {
      const t = tokens[j]!;
      if (PUNTUACION.test(t)) break;
      if (ENTRE_CODIGO_Y_CLAVE.has(sinTildes(t).toLowerCase())) continue;
      // «AB 1234»: unas letras cortas seguidas de un número.
      const siguiente = tokens[j + 1];
      const junto = /^\p{L}{1,4}$/u.test(t) && siguiente && /^\d[\d-]*$/.test(siguiente) ? `${t}${siguiente}` : t;
      const n = normalizarCodigoPromocion(junto);
      const conNumero = /\d/.test(n);
      const mayusculas = /^\p{Lu}{4,}$/u.test(junto) && !NO_ES_CLAVE.has(n);
      if (esCodigoPromocion(n) && (conNumero || mayusculas) && !salida.includes(n)) salida.push(n);
      break;
    }
  }
  return salida;
}

const escapar = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** La expresión que encuentra ese código (normalizado) escrito como sea («AB1234», «ab-1234», «AB 1234»). Pura. */
function patronDeCodigo(codigo: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${[...codigo].map(escapar).join('[\\s\\-\\u2010-\\u2015_.]*')}(?![\\p{L}\\p{N}])`, 'giu');
}

/** La descripción con cada aparición de esos códigos (normalizados) cambiada por `MARCA_CODIGO_RESERVADO`. Pura. */
export function enmascararCodigosPromocion(texto: string, codigos: readonly string[]): string {
  let salida = texto;
  for (const codigo of codigos) if (esCodigoPromocion(codigo)) salida = salida.replace(patronDeCodigo(codigo), MARCA_CODIGO_RESERVADO);
  return salida;
}

/**
 * Los códigos secretos de una promoción (el del campo, si lo tiene, y los que nombra la descripción) y la descripción con
 * todos tapados. Sin ninguno, la descripción tal cual. Pura.
 */
export function descripcionSinCodigos(descripcion: string, codigo: string | null | undefined): { descripcion: string; codigos: string[] } {
  const delCampo = codigo ? normalizarCodigoPromocion(codigo) : '';
  const codigos = [...new Set([...(esCodigoPromocion(delCampo) ? [delCampo] : []), ...codigosEnDescripcion(descripcion)])];
  return { descripcion: codigos.length ? enmascararCodigosPromocion(descripcion, codigos) : descripcion, codigos };
}

/** ¿La descripción trae ese código, escrito como sea? Pura. */
export function descripcionNombraCodigo(descripcion: string, codigo: string): boolean {
  const n = normalizarCodigoPromocion(codigo);
  return esCodigoPromocion(n) && patronDeCodigo(n).test(descripcion);
}

const PARECE_REGLA_IA = /\b(?:ia|inteligencia artificial|bot|chatbot|debe|deben|debes|nunca|jamas|no reveles|no digas)\b/;

/**
 * El aviso del panel: ¿la descripción parece traer reglas para la IA («IA», «debe», «nunca») o un código? Las
 * reglas no se toman como órdenes (la descripción es un dato para el asistente) y el código va en su campo. Pura.
 */
export function descripcionPareceReglaOCodigo(descripcion: string, codigo?: string | null): boolean {
  if (PARECE_REGLA_IA.test(sinTildes(descripcion).toLowerCase())) return true;
  if (codigosEnDescripcion(descripcion).length) return true;
  return Boolean(codigo && descripcionNombraCodigo(descripcion, codigo));
}

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DESFASE_BOGOTA_MS = 5 * 60 * 60 * 1000;

/** AAAA-MM-DD de hoy (o del instante dado) en Bogotá (UTC−5 todo el año, sin horario de verano). Pura. */
export function fechaBogota(ahora: Date = new Date()): string {
  return new Date(ahora.getTime() - DESFASE_BOGOTA_MS).toISOString().slice(0, 10);
}

/** ¿Es una fecha real? Pura. */
export function esFechaValida(valor: string): boolean {
  if (!FECHA.test(valor)) return false;
  const d = new Date(`${valor}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === valor;
}

/** El estado de una promoción el día `hoy` (AAAA-MM-DD de Bogotá). Inicio y fin cuentan enteros. Pura. */
export function estadoPromocion(p: { inicio: string; fin: string; habilitada: boolean }, hoy: string): EstadoPromocion {
  if (!p.habilitada) return 'apagada';
  if (hoy < p.inicio) return 'programada';
  if (hoy > p.fin) return 'terminada';
  return 'vigente';
}

/** ¿Va al asistente hoy? Encendida y con `inicio <= hoy <= fin` en Bogotá. Pura. */
export function promocionVigente(p: { inicio: string; fin: string; habilitada: boolean }, hoy: string): boolean {
  return estadoPromocion(p, hoy) === 'vigente';
}

/*
 * ───: alcance y público ────────────────────────────────────────────────────────────────────
 *
 * Una sola función decide si una promoción le aplica a una persona hoy (`elegibilidadPromocion`). La usan la ruta del
 * agente por persona, la ruta de toda la cuenta (sin persona: solo las de «todas las personas») y la vista previa del
 * panel («A quién le aparece hoy»). Mira, en este orden: el interruptor y las fechas, que el alcance tenga algún
 * servicio activo, y el público contra la persona. Nunca mira lo que la persona dice de sí misma: «soy cliente»
 * escrito en el chat no la vuelve cliente; lo es quien está en «Clientes» del CRM.
 */

/** Un servicio del catálogo, con lo que la elegibilidad necesita. `activo`: activo y que no sea de demostración. */
export interface ServicioDePromocion {
  id: string;
  nombre: string;
  categoria: string;
  activo: boolean;
}

/** Lo que la elegibilidad mira de una promoción. */
export interface PromocionElegible {
  alcance: AlcancePromocion;
  servicioId: string | null;
  servicioIds: readonly string[];
  categorias: readonly string[];
  publico: PublicoPromocion;
  inicio: string;
  fin: string;
  habilitada: boolean;
}

/**
 * La persona para la que se pregunta. `cliente`: está en «Clientes» del CRM; `nueva`: no lo está (un lead o alguien que
 * escribe por primera vez). `null`: nadie en particular (toda la cuenta).
 */
export type PersonaPromocion = { tipo: 'cliente' | 'nueva' } | null;

/** Por qué una promoción no le aplica (o `null` si le aplica). */
export type MotivoNoElegible = 'apagada' | 'programada' | 'terminada' | 'sin_servicios' | 'publico';

export interface ElegibilidadPromocion {
  elegible: boolean;
  motivo: MotivoNoElegible | null;
  /** El alcance resuelto: los nombres de los servicios activos a los que aplica (vacío si ninguno). */
  servicios: string[];
}

const sinMayusculas = (t: string) => t.trim().toLocaleLowerCase('es');

/** Los servicios activos del catálogo a los que aplica una promoción, por nombre y sin repetir. Pura. */
export function serviciosDelAlcance(p: Pick<PromocionElegible, 'alcance' | 'servicioId' | 'servicioIds' | 'categorias'>, catalogo: readonly ServicioDePromocion[]): string[] {
  const activos = catalogo.filter(c => c.activo);
  let elegidos: ServicioDePromocion[];
  if (p.alcance === 'catalogo') elegidos = activos;
  else if (p.alcance === 'categorias') {
    const categorias = new Set(p.categorias.map(sinMayusculas));
    elegidos = activos.filter(c => categorias.has(sinMayusculas(c.categoria)));
  } else if (p.alcance === 'servicios') {
    const ids = new Set(p.servicioIds.map(i => i.toLowerCase()));
    elegidos = activos.filter(c => ids.has(c.id.toLowerCase()));
  } else {
    const id = p.servicioId?.toLowerCase() ?? '';
    elegidos = id ? activos.filter(c => c.id.toLowerCase() === id) : [];
  }
  return [...new Set(elegidos.map(c => c.nombre))].sort((a, b) => a.localeCompare(b, 'es'));
}

/**
 * ¿Le aplica esta promoción a esta persona el día `hoy` (AAAA-MM-DD de Bogotá)? La única regla de elegibilidad.
 * Sin persona (`null`), solo las de «todas las personas». Pura.
 */
export function elegibilidadPromocion(p: PromocionElegible, persona: PersonaPromocion, hoy: string, catalogo: readonly ServicioDePromocion[]): ElegibilidadPromocion {
  const servicios = serviciosDelAlcance(p, catalogo);
  const no = (motivo: MotivoNoElegible): ElegibilidadPromocion => ({ elegible: false, motivo, servicios });
  const estado = estadoPromocion(p, hoy);
  if (estado !== 'vigente') return no(estado);
  if (!servicios.length) return no('sin_servicios');
  if (p.publico === 'clientes' && persona?.tipo !== 'cliente') return no('publico');
  if (p.publico === 'nuevos' && persona?.tipo !== 'nueva') return no('publico');
  return { elegible: true, motivo: null, servicios };
}

/** A qué aplica una promoción, en palabras (para la lista del panel y para el agente). Pura. */
export function alcanceEnPalabras(p: Pick<PromocionElegible, 'alcance' | 'categorias'>, servicios: readonly string[], unoSolo: string | null = null): string {
  if (p.alcance === 'catalogo') return 'Todo el catálogo';
  if (p.alcance === 'categorias') return `${p.categorias.length === 1 ? 'Categoría' : 'Categorías'}: ${p.categorias.join(', ')}`;
  if (p.alcance === 'servicios') {
    if (!servicios.length) return 'Varios servicios (ninguno activo)';
    const primeros = servicios.slice(0, 6).join(', ');
    return servicios.length > 6 ? `${primeros} y ${servicios.length - 6} más` : primeros;
  }
  return unoSolo ?? servicios[0] ?? '';
}

const MESES_PROMOCION = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const diaEnPalabras = (f: string) => `${Number(f.slice(8, 10))} de ${MESES_PROMOCION[Number(f.slice(5, 7)) - 1] ?? ''}`;
const cuantas = (n: number, una: string, varias: string) => `${n.toLocaleString('es-CO')} ${n === 1 ? una : varias}`;

/** La vista previa del panel: si hoy le aparece a alguien y la frase que lo dice sin adornos. */
export interface VistaPreviaPromocion {
  /** ¿Le puede aparecer hoy a alguna persona? */
  aparece: boolean;
  motivo: MotivoNoElegible | 'sin_clientes' | null;
  texto: string;
  /**
   * Cuántas personas del CRM son hoy de su público (clientes y contactos que se pueden contar). `null` si no le aparece a
   * nadie por otra razón (apagada, fuera de fechas, sin servicios activos).
   */
  personas: number | null;
  /** Los servicios activos a los que aplica. */
  servicios: string[];
}

/**
 * «A quién le aparece hoy»: lo que diría hoy `elegibilidadPromocion` para alguien del público de la promoción, y
 * cuántas personas de ese público hay en el CRM. Dice las cosas como son: con 0 clientes registrados, una promoción solo
 * para clientes no le aparece a nadie. `conCodigo`: además hay que escribir el código. Pura.
 */
export function vistaPreviaPromocion(
  p: PromocionElegible & { mencion?: MencionPromocion },
  hoy: string,
  catalogo: readonly ServicioDePromocion[],
  personas: PersonasPromocion,
  conCodigo = false,
): VistaPreviaPromocion {
  const representante: PersonaPromocion = p.publico === 'todos' ? null : { tipo: p.publico === 'clientes' ? 'cliente' : 'nueva' };
  const e = elegibilidadPromocion(p, representante, hoy, catalogo);
  const nadie = (motivo: VistaPreviaPromocion['motivo'], texto: string, n: number | null = null): VistaPreviaPromocion => ({ aparece: false, motivo, texto, personas: n, servicios: e.servicios });
  if (e.motivo === 'apagada') return nadie('apagada', 'Está apagada: hoy no le aparece a nadie.');
  if (e.motivo === 'programada') return nadie('programada', `Empieza el ${diaEnPalabras(p.inicio)}: hoy todavía no le aparece a nadie.`);
  if (e.motivo === 'terminada') return nadie('terminada', `Terminó el ${diaEnPalabras(p.fin)}: hoy ya no le aparece a nadie.`);
  if (e.motivo === 'sin_servicios') {
    return nadie('sin_servicios', p.alcance === 'servicio' ? 'Su servicio no está activo en el catálogo: hoy no le aparece a nadie.' : 'No tiene ningún servicio activo en el catálogo: hoy no le aparece a nadie.');
  }
  const codigo = conCodigo ? ' Además tiene que escribir el código.' : '';
  const ese = e.servicios.length === 1 ? 'ese servicio' : 'uno de esos servicios';
  const cola =
    p.mencion === 'puede_ofrecer'
      ? ` La IA la puede ofrecer cuando se hable de ${ese}, y la cuenta si le preguntan por promociones.${codigo}`
      : ` La IA la cuenta solo si la persona pregunta por promociones o por ${ese}.${codigo}`;
  const ok = (texto: string, n: number): VistaPreviaPromocion => ({ aparece: true, motivo: null, texto: `${texto}${cola}`, personas: n, servicios: e.servicios });
  if (p.publico === 'clientes') {
    if (personas.clientes <= 0) {
      return nadie('sin_clientes', 'Hoy no hay clientes registrados en el CRM: esta promo no le aparecería a nadie. Cuando se carguen los clientes en «Clientes», les empezará a aparecer.', 0);
    }
    return ok(`Hoy le aparece a ${cuantas(personas.clientes, 'cliente registrado en el CRM', 'clientes registrados en el CRM')}, cuando le escriban a la IA.`, personas.clientes);
  }
  if (p.publico === 'nuevos') {
    const extra = personas.clientes > 0 ? ` No les aparece a ${cuantas(personas.clientes, 'cliente registrado', 'clientes registrados')}.` : '';
    return ok(`Hoy le aparece a ${cuantas(personas.nuevas, 'contacto que aún no es cliente', 'contactos que aún no son clientes')} y a cualquier persona que escriba por primera vez.${extra}`, personas.nuevas);
  }
  const total = personas.clientes + personas.nuevas;
  return ok(`Hoy le aparece a todas las personas: ${cuantas(total, 'persona del CRM', 'personas del CRM')} y cualquiera que escriba por primera vez.`, total);
}

/**
 * la línea con la que el agente conoce una promoción (el texto del hecho `H-PROMO-n`). La usan el agente
 * (`agente-ia/src/cerebro/hechos.ts`) y la vista previa del panel («Así la verá la IA»): las dos dicen lo mismo. Pura.
 *   · A qué aplica: con un servicio, su nombre; con varios, la lista; con categorías, la categoría y sus
 *     servicios; con todo el catálogo, eso.
 *   · La descripción va entre «» como dato (`descripcionComoDato`), ya sin el código.
 *   · `refCodigo`: el hecho que explica cómo se usa un código (el agente dice cuál); sin él, «(solo con código)».
 *   · Nunca dice el público: la IA no explica para quién es ni por qué le aplica.
 */
export function textoPromocionParaIA(
  p: Pick<PromocionParaAgente, 'servicio' | 'servicios' | 'alcance' | 'categorias' | 'inicio' | 'fin' | 'descripcion' | 'requiereCodigo' | 'ofrecer'>,
  refCodigo: string | null = null,
): string {
  const lista = (nombres: readonly string[]) => (nombres.length > 15 ? `${nombres.slice(0, 15).join(', ')} y ${nombres.length - 15} más` : nombres.join(', '));
  const procs = p.servicios ?? [];
  const categorias = p.categorias ?? [];
  const aQue =
    p.alcance === 'catalogo'
      ? 'Todo el catálogo'
      : p.alcance === 'categorias' && procs.length
        ? `${categorias.length === 1 ? 'Categoría' : 'Categorías'} ${categorias.join(', ')} (${lista(procs)})`
        : p.alcance === 'servicios' && procs.length
          ? lista(procs)
          : p.servicio;
  const fechas = p.inicio === p.fin ? `solo el ${diaLargo(p.inicio)}` : `del ${diaLargo(p.inicio)} al ${diaLargo(p.fin)}`;
  const codigo = p.requiereCodigo ? (refCodigo ? ` (con código personal: ${refCodigo})` : ' (solo con código)') : '';
  const ofrecer = p.ofrecer ? ' (puedes ofrecerla)' : '';
  return `${aQue.replace(/\s+/g, ' ').trim()}, ${fechas}: «${descripcionComoDato(p.descripcion)}»${codigo}${ofrecer}`;
}

const diaLargo = (f: string) => `${Number(f.slice(8, 10))} de ${MESES_PROMOCION[Number(f.slice(5, 7)) - 1] ?? ''} de ${f.slice(0, 4)}`;

/**
 * La descripción de una promoción como DATO delimitado: en una sola línea (no puede abrir otro hecho ni otra sección), sin
 * corchetes (no puede imitar un id de hecho) y sin «» (no puede cerrar la cita antes de tiempo). Pura.
 */
export function descripcionComoDato(texto: string): string {
  return texto
    .replace(/\s+/g, ' ')
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/[«»]/g, '"')
    .trim();
}

/** «Así respondería»: un ejemplo corto armado con los campos (no llama a ningún modelo). */
export interface EjemploPromocion {
  /** Lo que escribe la persona. */
  pregunta: string;
  /** Más o menos lo que contestaría la IA. */
  respuesta: string;
  /** Qué pasa con quien no es de su público (vacío con «Todas las personas»). */
  aQuienNo: string;
}

/**
 * el ejemplo de la vista previa del panel, armado con lo que se llenó: a qué aplica, las fechas, la descripción (sin
 * el código), si lleva código, para quién es y cuándo la menciona. Es una guía: la IA escribe con sus palabras. Pura.
 */
export function ejemploPromocion(p: {
  servicios: readonly string[];
  alcance: AlcancePromocion;
  inicio: string;
  fin: string;
  descripcion: string;
  codigo?: string | null;
  publico: PublicoPromocion;
  mencion: MencionPromocion;
}): EjemploPromocion {
  const proc = p.alcance === 'catalogo' || !p.servicios.length ? 'un servicio' : p.servicios[0]!;
  const fechasValidas = esFechaValida(p.inicio) && esFechaValida(p.fin);
  const fechas = fechasValidas ? (p.inicio === p.fin ? `Solo el ${diaEnPalabras(p.inicio)}` : `Del ${diaEnPalabras(p.inicio)} al ${diaEnPalabras(p.fin)}`) : 'En las fechas de la promo';
  const tapada = descripcionSinCodigos(p.descripcion, p.codigo ?? null);
  const conCodigo = Boolean(p.codigo?.trim()) || tapada.codigos.length > 0;
  const texto = descripcionComoDato(tapada.descripcion) || '(aquí va la descripción que escribas)';
  const aQuienNo =
    p.publico === 'clientes'
      ? 'A quien no está en «Clientes» la IA no se la menciona. Si la pide, no se la niega: le dice que lo confirma con el equipo y le pasa la conversación a una persona.'
      : p.publico === 'nuevos'
        ? 'A quien ya está en «Clientes» la IA no se la menciona. Si la pide, no se la niega: le dice que lo confirma con el equipo y le pasa la conversación a una persona.'
        : '';
  if (conCodigo) {
    return {
      pregunta: `Hola, tengo un código del negocio para ${proc}: (su código)`,
      respuesta: `¡Gracias! Revisé tu código y es válido 🌸 ${fechas}: ${texto} ¿Te ayudo a agendar?`,
      aQuienNo,
    };
  }
  if (p.mencion === 'puede_ofrecer') {
    return {
      pregunta: `Hola, quiero información de ${proc}`,
      respuesta: `¡Con gusto! Te cuento de ${proc}… Y justo ahora tenemos una promoción 🌸 ${fechas}: ${texto} ¿Te ayudo a agendar?`,
      aQuienNo,
    };
  }
  return { pregunta: `Hola, ¿tienen alguna promoción en ${proc}?`, respuesta: `¡Sí! 🌸 ${fechas}: ${texto} ¿Te ayudo a agendar?`, aQuienNo };
}

/** Normaliza y valida lo que llega del formulario o del cuerpo HTTP. Que el servicio exista lo comprueba la API. Pura. */
export function validarEntradaPromocion(cuerpo: unknown): { valor: EntradaPromocion | null; detalles: DetalleCampo[] } {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
    return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'Faltan los datos de la promoción.' }] };
  }
  const o = cuerpo as Record<string, unknown>;
  const detalles: DetalleCampo[] = [];
  // sin `alcance` ni `publico` (un panel anterior a la 114): un servicio, para todas las personas.
  const alcanceCrudo = o['alcance'] === undefined || o['alcance'] === null ? 'servicio' : o['alcance'];
  const alcance = (ALCANCES_PROMOCION as readonly unknown[]).includes(alcanceCrudo) ? (alcanceCrudo as AlcancePromocion) : null;
  if (!alcance) detalles.push({ campo: 'alcance', mensaje: 'Elige a qué aplica la promoción.' });
  const publicoCrudo = o['publico'] === undefined || o['publico'] === null ? 'todos' : o['publico'];
  const publico = (PUBLICOS_PROMOCION as readonly unknown[]).includes(publicoCrudo) ? (publicoCrudo as PublicoPromocion) : null;
  if (!publico) detalles.push({ campo: 'publico', mensaje: 'Elige para quién es la promoción.' });
  // sin `mencion` (un panel anterior): solo si la persona pregunta, lo de siempre.
  const mencionCruda = o['mencion'] === undefined || o['mencion'] === null ? 'si_pregunta' : o['mencion'];
  const mencion = (MENCIONES_PROMOCION as readonly unknown[]).includes(mencionCruda) ? (mencionCruda as MencionPromocion) : null;
  if (!mencion) detalles.push({ campo: 'mencion', mensaje: 'Elige cuándo la menciona la IA.' });
  const servicioId = typeof o['servicioId'] === 'string' ? o['servicioId'].trim() : '';
  let servicioIds: string[] = [];
  let categorias: string[] = [];
  if (alcance === 'servicio') {
    if (!UUID.test(servicioId)) detalles.push({ campo: 'servicioId', mensaje: 'Elige el servicio.' });
  } else if (alcance === 'servicios') {
    const lista: unknown[] = Array.isArray(o['servicioIds']) ? o['servicioIds'] : [];
    servicioIds = [...new Set(lista.filter((x): x is string => typeof x === 'string').map(x => x.trim().toLowerCase()))];
    if (lista.some(x => typeof x !== 'string') || servicioIds.some(x => !UUID.test(x))) detalles.push({ campo: 'servicioIds', mensaje: 'Elige los servicios de la lista.' });
    else if (servicioIds.length < 2) detalles.push({ campo: 'servicioIds', mensaje: 'Elige al menos dos servicios (para uno solo, usa «Un servicio»).' });
    else if (servicioIds.length > SERVICIOS_PROMOCION_MAX) {
      detalles.push({ campo: 'servicioIds', mensaje: `Como máximo ${SERVICIOS_PROMOCION_MAX} servicios (para más, usa «Categorías» o «Todo el catálogo»).` });
    }
  } else if (alcance === 'categorias') {
    const lista: unknown[] = Array.isArray(o['categorias']) ? o['categorias'] : [];
    categorias = [...new Set(lista.filter((x): x is string => typeof x === 'string').map(x => x.replace(/\s+/g, ' ').trim()).filter(Boolean))];
    if (!categorias.length || lista.some(x => typeof x !== 'string')) detalles.push({ campo: 'categorias', mensaje: 'Elige al menos una categoría.' });
    else if (categorias.length > CATEGORIAS_PROMOCION_MAX || categorias.some(c => c.length > 50)) detalles.push({ campo: 'categorias', mensaje: `Como máximo ${CATEGORIAS_PROMOCION_MAX} categorías del catálogo.` });
  }
  const inicio = typeof o['inicio'] === 'string' ? o['inicio'].trim() : '';
  const fin = typeof o['fin'] === 'string' ? o['fin'].trim() : '';
  if (!esFechaValida(inicio)) detalles.push({ campo: 'inicio', mensaje: 'Elige la fecha de inicio.' });
  if (!esFechaValida(fin)) detalles.push({ campo: 'fin', mensaje: 'Elige la fecha de fin.' });
  else if (esFechaValida(inicio) && fin < inicio) detalles.push({ campo: 'fin', mensaje: 'La fecha de fin no puede ser anterior a la de inicio.' });
  const bruta = o['descripcion'];
  const descripcion = typeof bruta === 'string' ? bruta.replace(/\r\n?/g, '\n').trim() : '';
  if (descripcion.length < DESCRIPCION_PROMOCION_MIN) {
    detalles.push({ campo: 'descripcion', mensaje: descripcion ? `Escribe al menos ${DESCRIPCION_PROMOCION_MIN} caracteres.` : 'Escribe la descripción de la promoción.' });
  } else if (descripcion.length > DESCRIPCION_PROMOCION_MAX) {
    detalles.push({ campo: 'descripcion', mensaje: `Como máximo ${DESCRIPCION_PROMOCION_MAX} caracteres.` });
  }
  const habilitada = o['habilitada'];
  if (habilitada !== undefined && typeof habilitada !== 'boolean') detalles.push({ campo: 'habilitada', mensaje: 'Debe ser sí o no.' });
  // el código es opcional; sin mandarlo, al editar queda el que había.
  const crudo = o['codigo'];
  let codigo: string | null | undefined;
  if (crudo === null || (typeof crudo === 'string' && !crudo.trim())) codigo = null;
  else if (crudo !== undefined) {
    if (typeof crudo !== 'string' || crudo.trim().length > 60 || !esCodigoPromocion(normalizarCodigoPromocion(crudo))) {
      detalles.push({ campo: 'codigo', mensaje: `Entre ${CODIGO_PROMOCION_MIN} y ${CODIGO_PROMOCION_MAX} letras o números (los espacios y guiones no cuentan).` });
    } else codigo = crudo.trim();
  }
  if (detalles.length) return { valor: null, detalles };
  return {
    valor: {
      alcance: alcance!,
      servicioId: alcance === 'servicio' ? servicioId.toLowerCase() : null,
      servicioIds,
      categorias,
      publico: publico!,
      mencion: mencion!,
      inicio,
      fin,
      descripcion,
      habilitada: habilitada === true,
      ...(codigo !== undefined ? { codigo } : {}),
    },
    detalles: [],
  };
}

/*
 * ─── Por qué no le aplica la promoción que pidió (nota para el equipo) ────────────────────────────────────────────────
 *
 * Cuando ella pide una promoción que no está entre las suyas, la IA no se la niega ni se la confirma: pasa la conversación a
 * una persona. Para que la asesora no tenga que averiguarlo, el CRM busca en Promociones cuál nombró y dice por qué no le
 * aplica (con `elegibilidadPromocion`, la misma regla de siempre). El agente arma la nota con la plantilla que el negocio
 * edita en «Inteligencia artificial › Comportamiento» (`notaPromocionNoAplica`). Nada de esto llega al modelo.
 */

/** La ruta del agente (POST, token de servicio), relativa a `/api/interno/agente/`. */
export const RUTA_PROMOCION_NO_APLICA_AGENTE = 'promociones/no-aplica';
/** Cuánto de lo que pidió se mira (su mensaje y el resumen de la IA). */
export const PEDIDA_PROMOCION_MAX = 600;
/** Las terminadas hace más de estos días ya no se buscan. */
export const DIAS_PROMOCION_TERMINADA_BUSCAR = 60;

/** Lo que manda el agente. Sin persona, alguien que no está en el CRM (una persona nueva). */
export interface PeticionPromocionNoAplica {
  persona?: PersonaDelAgente | null;
  /** Lo que pidió: su mensaje y el resumen de la IA. El CRM no lo guarda. */
  pedida: string;
}

/**
 * La respuesta. `no_aplica`: la encontró y no le aplica (cuál, en palabras, y por qué). `le_aplica`: la que nombró sí le
 * aplica hoy. `ninguna`: no se parece a ninguna de Promociones (o el módulo está apagado).
 */
export type RespuestaPromocionNoAplica =
  | { resultado: 'no_aplica'; promocion: string; motivo: MotivoNoElegible; porque: string }
  | { resultado: 'le_aplica' | 'ninguna' };

/** Lo que el buscador mira de cada promoción. */
export interface PromocionBuscable {
  /** Los servicios de su alcance (también los inactivos: la persona los nombra igual). */
  servicios: readonly string[];
  categorias: readonly string[];
  /** La descripción, ya sin códigos. */
  descripcion: string;
}

const sinTildesPromo = (t: string): string => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
/** Palabras que no distinguen una promoción de otra. */
const PALABRAS_VACIAS_PROMO = new Set([
  'promocion', 'promociones', 'promo', 'promos', 'descuento', 'descuentos', 'oferta', 'ofertas', 'campana', 'campanas',
  'precio', 'precios', 'valor', 'gratis', 'quiero', 'quisiera', 'tienen', 'tiene', 'tengo', 'para', 'esta', 'este', 'esto',
  'estan', 'sobre', 'pregunta', 'preguntar', 'pide', 'pidio', 'pidiendo', 'cliente', 'ella', 'como', 'cual', 'cuales',
  'cuanto', 'hola', 'buenas', 'buenos', 'gracias', 'dias', 'tardes', 'noches', 'mensaje', 'informacion', 'aplica', 'aplican',
  'vigente', 'hacer', 'porque', 'donde', 'tambien', 'favor', 'negocio', 'aqui', 'dijeron', 'vale', 'cuesta', 'saber',
  'todavia', 'siguen', 'sigue', 'mismo', 'misma', 'nombra', 'menciona', 'habla', 'dice', 'llego', 'vieron', 'enviaron',
]);

/** Las palabras que cuentan de un texto (sin tildes, de 4 letras o más, sin las vacías). Pura. */
export function palabrasDePromocion(texto: string): Set<string> {
  return new Set(
    sinTildesPromo(texto)
      .split(/[^a-z0-9]+/)
      .filter(p => p.length >= 4 && !PALABRAS_VACIAS_PROMO.has(p)),
  );
}

/**
 * ¿Cuál de las promociones nombra lo que pidió? Cada palabra suya que está en un servicio o una categoría vale 2; en
 * la descripción, 1. Gana la de más puntos, con 2 como mínimo (una palabra suelta de la descripción no basta); en empate, la
 * primera. `null` si ninguna llega. Pura.
 */
export function promocionQueNombra<T extends PromocionBuscable>(pedida: string, candidatas: readonly T[]): T | null {
  const suyas = palabrasDePromocion(pedida.slice(0, PEDIDA_PROMOCION_MAX));
  if (!suyas.size) return null;
  let mejor: T | null = null;
  let puntos = 1;
  for (const c of candidatas) {
    const fuertes = palabrasDePromocion([...c.servicios, ...c.categorias].join(' '));
    const debiles = palabrasDePromocion(c.descripcion);
    let p = 0;
    for (const s of suyas) p += fuertes.has(s) ? 2 : debiles.has(s) ? 1 : 0;
    if (p > puntos) {
      mejor = c;
      puntos = p;
    }
  }
  return mejor;
}

/**
 * Por qué no le aplica, en palabras del negocio: completa la frase «… que no le aplica porque …». Sin fechas: la nota
 * del equipo tapa las fechas como dato personal; las de la promoción están en Promociones. Pura.
 */
export function porQueNoLeAplica(motivo: MotivoNoElegible, p: Pick<PromocionElegible, 'publico' | 'alcance'>): string {
  switch (motivo) {
    case 'apagada':
      return 'está apagada en Promociones';
    case 'programada':
      return 'todavía no empieza (está programada en Promociones)';
    case 'terminada':
      return 'ya terminó (su fecha de fin ya pasó)';
    case 'sin_servicios':
      return p.alcance === 'servicio' ? 'su servicio está inactivo en el catálogo' : 'ninguno de sus servicios está activo en el catálogo';
    case 'publico':
      return p.publico === 'clientes'
        ? 'es solo para clientes y ella no está registrada en Clientes'
        : 'es solo para personas nuevas y ella ya está registrada en Clientes';
  }
}

/** Cómo se nombra la promoción en la nota: su descripción, corta, y a qué aplica. Pura. */
export function promocionEnLaNota(descripcion: string, aQue: string): string {
  const d = descripcionComoDato(descripcion);
  const corta = d.length > 90 ? `${d.slice(0, 89).trimEnd()}…` : d;
  return `«${corta}» (${aQue})`;
}
