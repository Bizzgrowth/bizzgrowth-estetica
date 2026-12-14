import type { DetalleCampo } from './errores';
import type { NivelLead } from './modelo';
import type { EstadoAccionPendiente } from './pipeline-asesoras';
import { normalizarPalabra } from './redes-sociales';

/**
 * Disparadores por mensaje o por condición (lista única fila 17, «lógica tipo GoHighLevel»,
 * E1-108 y E1-112). El negocio los arma sola en el Pipeline › Automatizaciones:
 *
 *   «Cuando llegue un mensaje que diga X (en la línea Y)» o «cuando el cliente lleve N horas sin responder», «cuando el
 *   lead sea caliente», «cuando la conversación llegue de Instagram»… → mover a una etapa, poner una etiqueta, pasar a un
 *   equipo de Chatwoot o dejar una nota interna.
 *
 *   «Si lleva 2 días en Pendiente seguimiento diario»: se programa al entrar a la etapa y, al vencer el plazo, se vuelve
 *   a mirar; si ya salió de la etapa (o tiene la etiqueta de excepción), no se hace.
 *
 * «Cada lunes a las 8» o «el 1 de diciembre a las 9» ({@link CONDICIONES_PROGRAMADAS}): a esa hora actúa sobre las
 * personas del pipeline que cumplen sus condiciones, con un tope por vez y una sola vez por persona en cada corrida.
 * Las acciones «asignar a una persona», «crear una tarea» y «cambiar un dato» (lista blanca, {@link CAMPOS_DATO_REGLA})
 * cambian a la persona en el CRM y quedan en la auditoría; no le escriben.
 *
 * Además del «cuándo», un disparador puede llevar condiciones que se miran justo antes de actuar («y además está en la
 * etapa X y tiene la etiqueta Y»), combinadas con «y» (todas) o con «o» (alguna); varias acciones que se hacen en orden;
 * y, si se quiere, acciones para cuando esas condiciones no se cumplen («si no…»). Una de las acciones es avisar a otro
 * sistema (webhook https firmado) con solo los identificadores que el negocio elige de una lista cerrada.
 *
 * Organizan y, solo con la acción `plantilla`, le escriben al cliente por el camino de las campañas: la persona entra
 * como destinataria de un mensaje automático aprobado (Campañas, tipo «Mensaje automático», con su plantilla aprobada por
 * Meta) y sale con todas sus reglas (autorización comercial, bajas y exclusiones, horario de envío, topes, freno de la
 * IA, apagado de emergencia), una sola vez por mensaje y persona. Ninguna otra acción escribe al cliente (la nota es privada y la IA no la lee), no ponen las
 * etiquetas que manejan la IA, Meta o la temperatura, y no pasan a un equipo que asigna solo a una persona. El aviso a
 * otro sistema nunca lleva textos, nombres, teléfonos, etiquetas ni palabras, y no se permite cuando lo que dispara
 * puede revelar un dato de salud (las palabras de un mensaje o las etiquetas sensibles que pone la IA). Van detrás de
 * {@link INTERRUPTOR_DISPARADORES}, apagado por defecto.
 *
 * Contrato entre `backend/src/modulos/pipeline-asesoras/{disparadores,casos-disparadores,motor-disparadores}.ts` y el
 * panel (`frontend-crm/src/app/paginas/pipeline-asesoras/configuracion/disparadores.component.ts`). Tablas en
 * `backend/sql/129_disparadores.sql`. Todo con `pipeline:administrar`.
 */

/** Solo `encendido` mira mensajes y condiciones y ejecuta. Vacío, `apagado` o cualquier otro valor: nada. */
export const INTERRUPTOR_DISPARADORES = 'CRM_DISPARADORES';

export const CONDICIONES_DISPARADOR = ['mensaje', 'sin_respuesta', 'sin_atender', 'temperatura', 'origen', 'en_etapa', 'fecha_hora', 'recurrente'] as const;
export type CondicionDisparador = (typeof CONDICIONES_DISPARADOR)[number];

export const NOMBRE_CONDICION_DISPARADOR: Readonly<Record<CondicionDisparador, string>> = {
  mensaje: 'Llega un mensaje con ciertas palabras',
  sin_respuesta: 'El cliente no responde en unas horas',
  sin_atender: 'El cliente escribió y nadie le responde',
  temperatura: 'El lead tiene cierta temperatura',
  origen: 'La conversación llega de cierto origen',
  en_etapa: 'Lleva un tiempo en una etapa',
  fecha_hora: 'En una fecha y hora',
  recurrente: 'Cada día, semana o mes',
};

/**
 * Condiciones de tiempo: no esperan a que pase algo en una conversación, sino que llegan a una hora y actúan sobre las
 * personas del pipeline que cumplen las condiciones de «a quién» (al menos una), como mucho {@link TOPE_CORRIDA_MAX} por
 * vez. Cada vez que llega la hora es una «corrida»: una persona recibe lo de la regla una sola vez por corrida.
 */
export const CONDICIONES_PROGRAMADAS = ['fecha_hora', 'recurrente'] as const;
export type CondicionProgramada = (typeof CONDICIONES_PROGRAMADAS)[number];
export function esProgramada(c: CondicionDisparador): c is CondicionProgramada {
  return c === 'fecha_hora' || c === 'recurrente';
}

/** `dia`: cada día; `semana`: un día de la semana; `mes`: un día del mes. */
export const FRECUENCIAS_REGLA = ['dia', 'semana', 'mes'] as const;
export type FrecuenciaRegla = (typeof FRECUENCIAS_REGLA)[number];
export const NOMBRE_FRECUENCIA_REGLA: Readonly<Record<FrecuenciaRegla, string>> = { dia: 'Cada día', semana: 'Cada semana', mes: 'Cada mes' };
/** Día de la semana: 1 = lunes … 7 = domingo. */
export const NOMBRE_DIA_SEMANA: Readonly<Record<number, string>> = { 1: 'lunes', 2: 'martes', 3: 'miércoles', 4: 'jueves', 5: 'viernes', 6: 'sábado', 7: 'domingo' };
/** Día del mes: si el mes es más corto (el 31 en abril), se hace el último día de ese mes. */
export const DIA_MES_MAX = 31;
/** Personas por corrida: como mucho las que diga la regla (de 1 a 500); por defecto, 50. */
export const TOPE_CORRIDA_MIN = 1;
export const TOPE_CORRIDA_MAX = 500;
export const TOPE_CORRIDA_POR_DEFECTO = 50;
const HORA_REGLA = /^([01]\d|2[0-3]):[0-5]\d$/;

export const ACCIONES_DISPARADOR = ['mover_etapa', 'etiqueta', 'equipo', 'nota', 'webhook', 'plantilla', 'asignar', 'tarea', 'cambiar_dato'] as const;
export type AccionDisparador = (typeof ACCIONES_DISPARADOR)[number];

export const NOMBRE_ACCION_DISPARADOR: Readonly<Record<AccionDisparador, string>> = {
  mover_etapa: 'Mover a una etapa del pipeline',
  etiqueta: 'Poner una etiqueta en Chatwoot',
  equipo: 'Pasar a un equipo de Chatwoot',
  nota: 'Dejar una nota interna en Chatwoot',
  webhook: 'Avisar a otro sistema',
  plantilla: 'Mandarle un WhatsApp',
  asignar: 'Asignar a una persona',
  tarea: 'Crear una tarea',
  cambiar_dato: 'Cambiar un dato',
};

/**
 * «Cambiar un dato»: solo estos, con estos valores (lista blanca). Lo que decide la persona o la ley (no escribirle, dar
 * por convertido, el documento, el teléfono…) no lo cambia una regla.
 * - `temperatura`: la del lead, que queda fija como si la pusiera una persona (el recálculo no la pisa);
 * - `quitar_etiqueta`: quita una etiqueta de su conversación en Chatwoot (poner una es otra acción);
 * - `estado_lead`: el estado del lead (nuevo, en atención o perdido);
 * - `estado_cliente`: activo o inactivo;
 * - `trato`: cómo se le habla al cliente (formal o cálido).
 */
export const CAMPOS_DATO_REGLA = ['temperatura', 'quitar_etiqueta', 'estado_lead', 'estado_cliente', 'trato'] as const;
export type CampoDatoRegla = (typeof CAMPOS_DATO_REGLA)[number];
export const NOMBRE_CAMPO_DATO_REGLA: Readonly<Record<CampoDatoRegla, string>> = {
  temperatura: 'La temperatura del lead',
  quitar_etiqueta: 'Quitarle una etiqueta',
  estado_lead: 'El estado del lead',
  estado_cliente: 'El estado del cliente',
  trato: 'Cómo se le habla (cliente)',
};
/** Los valores que admite cada dato (`quitar_etiqueta`: una etiqueta, no una lista). */
export const VALORES_DATO_REGLA: Readonly<Record<Exclude<CampoDatoRegla, 'quitar_etiqueta'>, readonly string[]>> = {
  temperatura: ['frio', 'tibio', 'caliente'],
  estado_lead: ['nuevo', 'en_atencion', 'perdido'],
  estado_cliente: ['activo', 'inactivo'],
  trato: ['formal', 'calido'],
};
export const NOMBRE_VALOR_DATO_REGLA: Readonly<Record<string, string>> = {
  frio: 'Frío',
  tibio: 'Tibio',
  caliente: 'Caliente',
  nuevo: 'Nuevo',
  en_atencion: 'En atención',
  perdido: 'Perdido',
  activo: 'Activo',
  inactivo: 'Inactivo',
  formal: 'Formal',
  calido: 'Cálido',
};
/** A quién se le aplica cada dato: los de lead, solo a leads; los de cliente, solo a clientes. */
export const PERSONA_DATO_REGLA: Readonly<Record<CampoDatoRegla, 'lead' | 'cliente' | 'ambos'>> = {
  temperatura: 'lead',
  quitar_etiqueta: 'ambos',
  estado_lead: 'lead',
  estado_cliente: 'cliente',
  trato: 'cliente',
};

/**
 * «Crear una tarea»: de quién es.
 * - `asesora`: de la asesora de la persona (si no tiene, de cualquiera del equipo);
 * - `equipo`: de cualquiera del equipo (la ven todos en «Para hoy»);
 * - `persona`: de una persona elegida.
 */
export const RESPONSABLES_TAREA_REGLA = ['asesora', 'equipo', 'persona'] as const;
export type ResponsableTareaRegla = (typeof RESPONSABLES_TAREA_REGLA)[number];
export const NOMBRE_RESPONSABLE_TAREA: Readonly<Record<ResponsableTareaRegla, string>> = {
  asesora: 'Su asesora',
  equipo: 'Cualquiera del equipo',
  persona: 'Una persona',
};
export const TITULO_TAREA_REGLA_MAX = 160;
/** «En N días»: de 0 (hoy) a un año. */
export const DIAS_TAREA_REGLA_MAX = 366;

/** Acciones de una rama («entonces» o «si no»), como mucho. Se hacen en el orden de la lista. */
export const ACCIONES_POR_RAMA_MAX = 5;

/** Condiciones que se miran justo antes de actuar, además del «cuándo». */
export const TIPOS_CONDICION_EXTRA = ['etapa', 'tiene_etiqueta', 'no_tiene_etiqueta', 'temperatura'] as const;
export type TipoCondicionExtra = (typeof TIPOS_CONDICION_EXTRA)[number];
export const NOMBRE_CONDICION_EXTRA: Readonly<Record<TipoCondicionExtra, string>> = {
  etapa: 'Está en una etapa',
  tiene_etiqueta: 'Tiene una etiqueta',
  no_tiene_etiqueta: 'No tiene una etiqueta',
  temperatura: 'El lead tiene cierta temperatura',
};
export const CONDICIONES_EXTRA_MAX = 5;
/** `y`: se tienen que cumplir todas; `o`: basta una. */
export const COMBINAR_CONDICIONES = ['y', 'o'] as const;
export type CombinarCondiciones = (typeof COMBINAR_CONDICIONES)[number];

/**
 * Lo que el negocio puede elegir mandar en un aviso a otro sistema, además del disparador y la ejecución. Solo
 * identificadores y datos de gestión: nunca nombres, teléfonos, documentos, textos, palabras ni etiquetas.
 */
export const CAMPOS_WEBHOOK_DISPARADOR = ['conversacion', 'persona', 'etapa', 'linea', 'temperatura'] as const;
export type CampoWebhookDisparador = (typeof CAMPOS_WEBHOOK_DISPARADOR)[number];
export const NOMBRE_CAMPO_WEBHOOK: Readonly<Record<CampoWebhookDisparador, string>> = {
  conversacion: 'Número de la conversación',
  persona: 'Identificador del lead o cliente en el CRM',
  etapa: 'Etapa del pipeline en la que está',
  linea: 'Línea por la que escribió',
  temperatura: 'Temperatura del lead',
};
export const URL_WEBHOOK_DISPARADOR_MAX = 500;
/** La clave con la que se firma cada aviso (HMAC-SHA256). Se guarda cifrada y no se vuelve a mostrar. */
export const SECRETO_WEBHOOK_MIN = 16;
export const SECRETO_WEBHOOK_MAX = 200;

/**
 * Etiquetas que dicen algo de la salud o de la edad de la persona: un disparador que las mira no puede avisar a otro
 * sistema (el aviso mismo revelaría el dato).
 */
export const ETIQUETAS_SENSIBLES_WEBHOOK: Readonly<Record<string, string>> = {
  'pidio-urgente': 'puede indicar una urgencia de salud',
};

export const MODOS_PALABRAS = ['alguna', 'todas'] as const;
export type ModoPalabras = (typeof MODOS_PALABRAS)[number];

export const NIVELES_DISPARADOR: readonly NivelLead[] = ['frio', 'tibio', 'caliente'];
export const NOMBRE_NIVEL_DISPARADOR: Readonly<Record<NivelLead, string>> = { frio: 'Frío', tibio: 'Tibio', caliente: 'Caliente' };

/** `anuncio`: llegó por un anuncio de Meta (clic a WhatsApp). Los demás, el canal del lead. */
export const ORIGENES_DISPARADOR = ['anuncio', 'whatsapp', 'instagram', 'facebook', 'referido', 'local'] as const;
export type OrigenDisparador = (typeof ORIGENES_DISPARADOR)[number];
export const NOMBRE_ORIGEN_DISPARADOR: Readonly<Record<OrigenDisparador, string>> = {
  anuncio: 'Un anuncio de Meta',
  whatsapp: 'WhatsApp',
  instagram: 'Instagram',
  facebook: 'Facebook',
  referido: 'Referido',
  local: 'En el negocio',
};

export const DISPARADORES_MAX = 50;
export const NOMBRE_DISPARADOR_MAX = 80;
export const PALABRAS_DISPARADOR_MAX = 10;
export const PALABRA_DISPARADOR_MIN = 2;
export const PALABRA_DISPARADOR_MAX = 40;
export const HORAS_MIN = 1;
/** Una semana (sin respuesta). */
export const HORAS_MAX = 168;
/** Treinta días (en una etapa). */
export const HORAS_ETAPA_MAX = 720;
export const HORAS_DIA = 24;
/** Cómo se escribe el plazo de «en una etapa» en el panel: en horas o en días. Se guarda siempre en horas. */
export const UNIDADES_PLAZO = ['horas', 'dias'] as const;
export type UnidadPlazo = (typeof UNIDADES_PLAZO)[number];
export const NOTA_DISPARADOR_MAX = 500;
export const LINEAS_DISPARADOR_MAX = 20;
/** Lo más largo que se prueba en «Probar con un texto». */
export const TEXTO_PRUEBA_MAX = 2_000;
/** Un mensaje más viejo que esto nunca dispara (p. ej. lo que se relee al arrancar el CRM). */
export const FRESCURA_MENSAJE_MS = 24 * 3_600_000;

/**
 * Etiquetas que un disparador no pone, porque otras partes del sistema actúan al verlas: callar a la IA, avisar a
 * Meta, la temperatura a mano, el retorno de Meta, y las que pone la propia IA o la vigilancia.
 */
export const ETIQUETAS_RESERVADAS_DISPARADOR: Readonly<Record<string, string>> = {
  'ia-apagada': 'apaga la IA en la conversación',
  'cita-agendada': 'avisa a Meta que agendó asesoría',
  capi_ok: 'la pone el CRM con el resultado del envío a Meta',
  capi_error: 'la pone el CRM con el resultado del envío a Meta',
  capi_duplicado: 'la pone el CRM con el resultado del envío a Meta',
  frio: 'fija la temperatura a mano',
  tibio: 'fija la temperatura a mano',
  caliente: 'fija la temperatura a mano',
  'agendar-asesoria': 'la usa la IA al agendar',
  'ia-agendando': 'la usa la IA al agendar',
  'agenda-asesora': 'la usa el pipeline automático',
  'sin-respuesta': 'la pone el aviso de traspasos sin respuesta',
  'pidio-urgente': 'la pone la IA',
  'datos-minimos': 'la pone la IA',
};

const ETIQUETA = /^[a-z0-9][a-z0-9_-]{0,49}$/;

/** Un disparador como lo ve el panel. Sin datos de clientes. */
export interface DisparadorVista {
  id: string;
  nombre: string;
  activo: boolean;
  condicion: CondicionDisparador;
  /** `mensaje`: las palabras o frases, ya sin mayúsculas ni tildes. */
  palabras: string[];
  modoPalabras: ModoPalabras;
  /** Las líneas (bandejas de Chatwoot) donde mira. Vacía: todas. */
  lineas: number[];
  /** `sin_respuesta`, `sin_atender` y `en_etapa`. */
  horas: number | null;
  /** `temperatura`. */
  temperatura: NivelLead | null;
  /** `origen`. */
  origen: OrigenDisparador | null;
  /** `en_etapa`: la etapa que mira, su nombre y el de su pipeline. */
  etapaCondicionId: string | null;
  etapaCondicionNombre: string | null;
  pipelineCondicionNombre: string | null;
  /** `en_etapa`: si la conversación tiene esta etiqueta al vencer el plazo, no se ejecuta. */
  salvoEtiqueta: string | null;
  /**
   * `true`: como mucho una vez por conversación. `false` (solo mensaje y sin respuesta): cada mensaje o cada espera.
   * `en_etapa`: siempre `true`, una vez por cada vez que entra a la etapa.
   */
  unaVez: boolean;
  accion: AccionDisparador;
  etapaId: string | null;
  etapaNombre: string | null;
  pipelineNombre: string | null;
  etiqueta: string | null;
  equipoId: number | null;
  equipoNombre: string | null;
  nota: string | null;
  /**
   * Lo de arriba (`accion`, `etapaId`… `nota`) es la primera acción, para quien solo conoce una. Lo completo está aquí:
   * las condiciones de «y además», cómo se combinan, las acciones en orden y las de «si no se cumple».
   */
  condiciones: CondicionExtraVista[];
  combinar: CombinarCondiciones;
  acciones: AccionDisparadorVista[];
  accionesSiNo: AccionDisparadorVista[];
  /** Las condiciones de tiempo ({@link CONDICIONES_PROGRAMADAS}); `null` en las demás. */
  programada: ProgramacionRegla | null;
  /** La última vez que llegó su hora: cuándo, a cuántas personas cumplían y a cuántas tocó (el tope deja fuera al resto). */
  ultimaCorrida: { en: string; cumplian: number; tocadas: number } | null;
  /** La próxima vez que llega su hora (ISO), o `null` si ya no vuelve (una fecha que pasó). */
  proximaCorrida: string | null;
  /** Desde cuándo mira (al crearlo o al volver a activarlo): lo de antes no lo dispara. */
  activoDesde: string;
  creadoEn: string;
}

/**
 * Cuándo llega la hora de una regla de tiempo. Horas de Colombia.
 * - `fecha_hora`: `fecha` (AAAA-MM-DD) y `hora` (HH:MM), una sola vez;
 * - `recurrente`: `frecuencia` y `hora`; `diaSemana` (1 = lunes) si es cada semana; `diaMes` (1 a 31) si es cada mes.
 * `tope`: cuántas personas como mucho en cada corrida.
 */
export interface ProgramacionRegla {
  fecha: string | null;
  hora: string;
  frecuencia: FrecuenciaRegla | null;
  diaSemana: number | null;
  diaMes: number | null;
  tope: number;
}

export interface CondicionExtraEntrada {
  tipo: TipoCondicionExtra;
  etapaId?: string | null;
  etiqueta?: string | null;
  temperatura?: NivelLead | null;
}

export interface CondicionExtraValidada {
  tipo: TipoCondicionExtra;
  etapaId: string | null;
  etiqueta: string | null;
  temperatura: NivelLead | null;
}

export interface CondicionExtraVista extends CondicionExtraValidada {
  etapaNombre: string | null;
  pipelineNombre: string | null;
}

export interface AccionDisparadorEntrada {
  tipo: AccionDisparador;
  etapaId?: string | null;
  etiqueta?: string | null;
  equipoId?: number | null;
  nota?: string | null;
  /** `webhook`: la URL https, lo que se manda y la clave con la que se firma (solo al crearlo; nunca vuelve). */
  url?: string | null;
  campos?: CampoWebhookDisparador[];
  secreto?: string | null;
  /** `plantilla`: el mensaje automático aprobado que le llega (una campaña de tipo `automatico`). */
  campanaId?: string | null;
  /** `asignar`: a una persona del CRM (`usuarioId`) o a quien menos leads tenga de un equipo del CRM (`equipoCrmId`). `tarea` con `persona`: de quién es. */
  usuarioId?: string | null;
  equipoCrmId?: string | null;
  /** `tarea`: qué hay que hacer, en cuántos días desde que actúa la regla y de quién es. */
  titulo?: string | null;
  dias?: number | null;
  responsable?: ResponsableTareaRegla | null;
  /** `cambiar_dato`: qué dato y a qué valor (o la etiqueta que se quita). */
  campo?: CampoDatoRegla | null;
  valor?: string | null;
}

export interface AccionDisparadorValidada {
  tipo: AccionDisparador;
  etapaId: string | null;
  etiqueta: string | null;
  equipoId: number | null;
  nota: string | null;
  url: string | null;
  campos: CampoWebhookDisparador[];
  /** En claro solo aquí, para cifrarla al guardar. */
  secreto: string | null;
  campanaId: string | null;
  usuarioId: string | null;
  equipoCrmId: string | null;
  titulo: string | null;
  dias: number | null;
  responsable: ResponsableTareaRegla | null;
  campo: CampoDatoRegla | null;
  valor: string | null;
}

/** Una acción como la ve el panel. La clave del aviso nunca sale: solo si la tiene. */
export interface AccionDisparadorVista {
  tipo: AccionDisparador;
  etapaId: string | null;
  etapaNombre: string | null;
  pipelineNombre: string | null;
  etiqueta: string | null;
  equipoId: number | null;
  equipoNombre: string | null;
  nota: string | null;
  url: string | null;
  campos: CampoWebhookDisparador[];
  tieneSecreto: boolean;
  /** `plantilla`: el mensaje automático y su nombre. */
  campanaId?: string | null;
  campanaNombre?: string | null;
  /** `plantilla`: por qué hoy no saldría (Meta lo rechazó, falta aprobarlo…); `null` si saldría. Solo en la lista. */
  campanaAviso?: string | null;
  /** `asignar` y `tarea`: la persona y el equipo elegidos, con el nombre que tenían al guardar la regla. */
  usuarioId?: string | null;
  usuarioNombre?: string | null;
  equipoCrmId?: string | null;
  equipoCrmNombre?: string | null;
  titulo?: string | null;
  dias?: number | null;
  responsable?: ResponsableTareaRegla | null;
  campo?: CampoDatoRegla | null;
  valor?: string | null;
}

export interface EntradaDisparador {
  nombre: string;
  /** Al crearla: `false`, nace pausada. Por defecto, activa. */
  activo?: boolean;
  condicion: CondicionDisparador;
  palabras?: string[];
  modoPalabras?: ModoPalabras;
  lineas?: number[];
  horas?: number | null;
  temperatura?: NivelLead | null;
  origen?: OrigenDisparador | null;
  etapaCondicionId?: string | null;
  salvoEtiqueta?: string | null;
  unaVez?: boolean;
  /** Una sola acción (la forma de siempre). Con `acciones`, va vacía: cada acción, dentro de la lista. */
  accion?: AccionDisparador;
  etapaId?: string | null;
  etiqueta?: string | null;
  equipoId?: number | null;
  nota?: string | null;
  /** Varias acciones, en orden. */
  acciones?: AccionDisparadorEntrada[];
  /** Condiciones de «y además» y cómo se combinan (por defecto, `y`). */
  condiciones?: CondicionExtraEntrada[];
  combinar?: CombinarCondiciones;
  /** Lo que se hace si las condiciones no se cumplen. Exige al menos una condición. */
  accionesSiNo?: AccionDisparadorEntrada[];
  /** Condiciones de tiempo: cuándo llega la hora y cuántas personas como mucho por vez. */
  programada?: Partial<ProgramacionRegla> | null;
}

export interface EditarDisparadorEntrada {
  nombre?: string;
  activo?: boolean;
}

/** Lo validado (pura): cada campo en su sitio y lo que no aplica, en `null` o vacío. */
export interface DisparadorValidado {
  nombre: string;
  condicion: CondicionDisparador;
  palabras: string[];
  modoPalabras: ModoPalabras;
  lineas: number[];
  horas: number | null;
  temperatura: NivelLead | null;
  origen: OrigenDisparador | null;
  etapaCondicionId: string | null;
  salvoEtiqueta: string | null;
  unaVez: boolean;
  /** La primera acción (como en {@link DisparadorVista}). */
  accion: AccionDisparador;
  etapaId: string | null;
  etiqueta: string | null;
  equipoId: number | null;
  nota: string | null;
  acciones: AccionDisparadorValidada[];
  accionesSiNo: AccionDisparadorValidada[];
  condiciones: CondicionExtraValidada[];
  combinar: CombinarCondiciones;
  programada: ProgramacionRegla | null;
}

export interface LineaDisparador {
  id: number;
  nombre: string;
}

export interface EquipoDisparador {
  id: number;
  nombre: string;
  /** El equipo asigna solo a una persona (Chatwoot «asignación automática»): un disparador no pasa a él. */
  asignaSolo: boolean;
}

/** Una persona del equipo del negocio (para «Asignar a una persona» y el responsable de una tarea). */
export interface PersonaReglaVista {
  id: string;
  nombre: string;
  /** Tiene su usuario de Chatwoot vinculado (sin él, no se le asigna un lead que tiene conversación). */
  enChatwoot: boolean;
  /** Atiende leads (tiene el módulo Leads y no es de solo consulta): solo a ella se le puede asignar un lead. */
  conLeads?: boolean;
}

/** Un equipo del CRM (Pipeline › Equipos), para «a quien menos leads tenga del equipo». */
export interface EquipoCrmReglaVista {
  id: string;
  nombre: string;
  personas: number;
}

export interface OpcionesDisparadoresVista {
  lineas: LineaDisparador[];
  equipos: EquipoDisparador[];
  personas?: PersonaReglaVista[];
  equiposCrm?: EquipoCrmReglaVista[];
  /** No se pudo leer Chatwoot: las listas pueden venir vacías. */
  aviso: string | null;
}

export interface EstadoDisparadoresVista {
  /** `false`: se configuran y se prueban, pero no se mira ni se ejecuta nada. */
  encendidos: boolean;
  interruptor: string;
  /** El CRM está leyendo Chatwoot (sin eso, no ve los mensajes ni las conversaciones). */
  lecturaChatwoot: boolean;
  /** la primera lectura tras un arranque está en curso (unos minutos): no es una falla. */
  conectandoChatwoot?: boolean;
  maxIntentos: number;
}

export interface ProbarDisparadorEntrada {
  texto: string;
  /** La línea donde llegaría el mensaje. Sin ella, se prueban todos. */
  lineaId?: number | null;
}

export interface CoincidenciaPrueba {
  disparadorId: string;
  nombre: string;
  activo: boolean;
  /** Las palabras del disparador que aparecen en el texto. */
  palabras: string[];
  accion: AccionDisparador;
  /** Lleva condiciones de «y además»: esas se miran al actuar, no con un texto. */
  conCondiciones?: boolean;
}

export interface ProbarDisparadorResultado {
  coinciden: CoincidenciaPrueba[];
  /** Cuántos disparadores por mensaje se probaron. */
  probados: number;
}

/** Lo que disparó, con su estado. Nunca el texto del cliente: solo la palabra del disparador o la condición. */
export interface EjecucionDisparadorVista {
  id: string;
  disparadorId: string | null;
  nombre: string;
  condicion: CondicionDisparador;
  accion: AccionDisparador;
  /** «palabra: precio», «sin respuesta 24 h», «temperatura: caliente», «origen: instagram», «2 días en Pendiente». */
  detalle: string;
  /** `en_etapa`: `null` hasta que se ejecuta (la conversación se busca en ese momento). */
  conversacionId: number | null;
  estado: EstadoAccionPendiente;
  /** Pendiente: cuándo se ejecuta (en `en_etapa`, al vencer el plazo, si sigue en la etapa). Terminada: `null`. */
  programadaPara: string | null;
  intentos: number;
  maxIntentos: number;
  ultimoError: string | null;
  /** `si`: se cumplieron las condiciones (o no tenía); `si_no`: se hizo lo de «si no se cumple»; `null`: aún no se miró. */
  rama: RamaDisparador | null;
  /** Cada acción, en orden, con lo que pasó. */
  pasos: PasoEjecucionVista[];
  creadoEn: string;
  terminadoEn: string | null;
}

export const RAMAS_DISPARADOR = ['si', 'si_no'] as const;
export type RamaDisparador = (typeof RAMAS_DISPARADOR)[number];

/** `error`: falló y se vuelve a intentar (o se agotaron los intentos). `hecha` y `omitida` no se repiten. */
export const ESTADOS_PASO_DISPARADOR = ['hecha', 'omitida', 'error'] as const;
export type EstadoPasoDisparador = (typeof ESTADOS_PASO_DISPARADOR)[number];

export interface PasoEjecucionVista {
  orden: number;
  tipo: AccionDisparador;
  estado: EstadoPasoDisparador;
  /** «Respondió 200», el motivo de omitirla o el error. Nunca datos del cliente. */
  detalle: string;
}

//****  Reglas puras (las usan la API y el panel)  ****//

/** Las palabras del disparador que aparecen como palabra o frase completa (sin mayúsculas ni tildes). */
export function palabrasEnTexto(texto: string, palabras: readonly string[]): string[] {
  const normal = ` ${normalizarPalabra(texto ?? '')} `;
  if (!normal.trim()) return [];
  const halladas: string[] = [];
  for (const p of palabras) {
    const n = normalizarPalabra(p);
    if (n && normal.includes(` ${n} `) && !halladas.includes(n)) halladas.push(n);
  }
  return halladas;
}

/** ¿El texto cumple el disparador? `alguna`: una basta; `todas`: tienen que estar todas. Devuelve las que están. */
export function coincideMensaje(texto: string, d: Pick<DisparadorValidado, 'palabras' | 'modoPalabras'>): string[] | null {
  const halladas = palabrasEnTexto(texto, d.palabras);
  if (halladas.length === 0) return null;
  if (d.modoPalabras === 'todas' && halladas.length < new Set(d.palabras.map(normalizarPalabra)).size) return null;
  return halladas;
}

/** ¿Mira esta línea? Sin líneas: todas. */
export function miraLinea(lineas: readonly number[], lineaId: number | null | undefined): boolean {
  return lineas.length === 0 || lineaId === null || lineaId === undefined || lineas.includes(lineaId);
}

/** Por qué no se puede poner esta etiqueta, o `null` si se puede. */
export function motivoEtiquetaReservada(etiqueta: string): string | null {
  const motivo = ETIQUETAS_RESERVADAS_DISPARADOR[etiqueta];
  if (motivo) return `La etiqueta «${etiqueta}» no se pone con un disparador: ${motivo}.`;
  if (etiqueta.startsWith('base-')) return `Las etiquetas «base-…» las pone la carga de bases: no se ponen con un disparador.`;
  return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function texto(valor: unknown): string {
  return typeof valor === 'string' ? valor.replace(/\r\n?/g, '\n').trim() : '';
}

const vacio = (v: unknown) => v === undefined || v === null || v === '';

/**
 * Valida un disparador nuevo (pura). Reglas: nombre; una condición con lo suyo (mensaje: de 1 a
 * {@link PALABRAS_DISPARADOR_MAX} palabras o frases; sin respuesta o sin atender: de {@link HORAS_MIN} a {@link HORAS_MAX} horas;
 * temperatura: un nivel; origen: uno de la lista; en una etapa: la etapa, de {@link HORAS_MIN} a {@link HORAS_ETAPA_MAX}
 * horas, sin líneas y, si se quiere, una etiqueta de excepción); una acción con lo suyo (etapa distinta de la que mira,
 * etiqueta no reservada, equipo, nota o aviso a otro sistema) o, en `acciones`, de 1 a {@link ACCIONES_POR_RAMA_MAX} en
 * orden; hasta {@link CONDICIONES_EXTRA_MAX} condiciones de «y además» combinadas con `y` u `o`, y lo de «si no se
 * cumple» solo si hay alguna condición; el aviso no va con palabras de un mensaje ni con etiquetas sensibles;
 * líneas, como mucho {@link LINEAS_DISPARADOR_MAX}. Lo que no aplica a la condición o a la acción, vacío (si llega
 * lleno, se avisa: así un panel viejo no guarda algo que no se ve).
 */
export function validarEntradaDisparador(cuerpo: unknown): { valor: DisparadorValidado | null; detalles: DetalleCampo[] } {
  const detalles: DetalleCampo[] = [];
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };
  const o = cuerpo as Record<string, unknown>;

  const nombre = texto(o['nombre']);
  if (!nombre) detalles.push({ campo: 'nombre', mensaje: 'Ponle un nombre al disparador (solo lo ve el equipo).' });
  else if (nombre.length > NOMBRE_DISPARADOR_MAX) detalles.push({ campo: 'nombre', mensaje: `Como máximo ${NOMBRE_DISPARADOR_MAX} caracteres.` });

  const condicion = o['condicion'];
  if (typeof condicion !== 'string' || !(CONDICIONES_DISPARADOR as readonly string[]).includes(condicion)) {
    detalles.push({ campo: 'condicion', mensaje: 'Elige cuándo se dispara.' });
    return { valor: null, detalles };
  }
  const conLista = o['acciones'] !== undefined && o['acciones'] !== null;
  const accion = o['accion'];
  if (!conLista && (typeof accion !== 'string' || !(ACCIONES_DISPARADOR as readonly string[]).includes(accion))) {
    detalles.push({ campo: 'accion', mensaje: 'Elige qué hace.' });
    return { valor: null, detalles };
  }
  const c = condicion as CondicionDisparador;
  const a = conLista ? null : (accion as AccionDisparador);

  // Líneas (todas las condiciones).
  const lineas: number[] = [];
  if (!vacio(o['lineas'])) {
    if (!Array.isArray(o['lineas'])) detalles.push({ campo: 'lineas', mensaje: 'Elige las líneas de la lista.' });
    else if (o['lineas'].length > LINEAS_DISPARADOR_MAX) detalles.push({ campo: 'lineas', mensaje: `Como máximo ${LINEAS_DISPARADOR_MAX} líneas.` });
    else {
      for (const l of o['lineas']) {
        const n = typeof l === 'number' ? l : typeof l === 'string' && /^[0-9]+$/.test(l) ? Number(l) : NaN;
        if (!Number.isSafeInteger(n) || n <= 0) {
          detalles.push({ campo: 'lineas', mensaje: 'Elige las líneas de la lista.' });
          break;
        }
        if (!lineas.includes(n)) lineas.push(n);
      }
    }
  }

  // Condición.
  const palabras: string[] = [];
  let modoPalabras: ModoPalabras = 'alguna';
  let horas: number | null = null;
  let temperatura: NivelLead | null = null;
  let origen: OrigenDisparador | null = null;
  const sobra = (campo: string, que: string) => detalles.push({ campo, mensaje: `${que} no aplica a esta condición.` });

  if (c === 'mensaje') {
    const crudas = Array.isArray(o['palabras']) ? o['palabras'] : null;
    if (!crudas || crudas.length === 0) detalles.push({ campo: 'palabras', mensaje: 'Escribe al menos una palabra o frase.' });
    else if (crudas.length > PALABRAS_DISPARADOR_MAX) detalles.push({ campo: 'palabras', mensaje: `Como máximo ${PALABRAS_DISPARADOR_MAX} palabras o frases.` });
    else {
      for (const cruda of crudas) {
        const p = typeof cruda === 'string' ? normalizarPalabra(cruda) : '';
        if (p.length < PALABRA_DISPARADOR_MIN || p.length > PALABRA_DISPARADOR_MAX) {
          detalles.push({ campo: 'palabras', mensaje: `Cada palabra o frase, de ${PALABRA_DISPARADOR_MIN} a ${PALABRA_DISPARADOR_MAX} letras.` });
          break;
        }
        if (!palabras.includes(p)) palabras.push(p);
      }
    }
    const modo = o['modoPalabras'] ?? 'alguna';
    if (typeof modo !== 'string' || !(MODOS_PALABRAS as readonly string[]).includes(modo)) detalles.push({ campo: 'modoPalabras', mensaje: 'Una de las palabras o todas.' });
    else modoPalabras = modo as ModoPalabras;
  } else if (!vacio(o['palabras']) && !(Array.isArray(o['palabras']) && o['palabras'].length === 0)) sobra('palabras', 'Las palabras');

  if (c === 'sin_respuesta' || c === 'sin_atender' || c === 'en_etapa') {
    const h = o['horas'];
    const maximo = c === 'en_etapa' ? HORAS_ETAPA_MAX : HORAS_MAX;
    if (typeof h !== 'number' || !Number.isInteger(h) || h < HORAS_MIN || h > maximo) {
      detalles.push({
        campo: 'horas',
        mensaje: c === 'en_etapa' ? `Un plazo de ${HORAS_MIN} hora a ${maximo / HORAS_DIA} días.` : `Un número entero de horas, de ${HORAS_MIN} a ${maximo}.`,
      });
    } else horas = h;
  } else if (!vacio(o['horas'])) sobra('horas', 'Las horas');

  let etapaCondicionId: string | null = null;
  let salvoEtiqueta: string | null = null;
  if (c === 'en_etapa') {
    const e = o['etapaCondicionId'];
    if (typeof e !== 'string' || !UUID.test(e)) detalles.push({ campo: 'etapaCondicionId', mensaje: 'Elige la etapa en la que tiene que estar.' });
    else etapaCondicionId = e.toLowerCase();
    if (!vacio(o['salvoEtiqueta'])) {
      const s = texto(o['salvoEtiqueta']).toLowerCase();
      if (!ETIQUETA.test(s)) detalles.push({ campo: 'salvoEtiqueta', mensaje: 'Minúsculas, dígitos, «-» y «_»; empieza por letra o dígito; hasta 50.' });
      else salvoEtiqueta = s;
    }
    if (lineas.length > 0) sobra('lineas', 'Las líneas');
  } else {
    if (!vacio(o['etapaCondicionId'])) sobra('etapaCondicionId', 'La etapa en la que tiene que estar');
    if (!vacio(o['salvoEtiqueta'])) sobra('salvoEtiqueta', 'La etiqueta de excepción');
  }

  if (c === 'temperatura') {
    const t = o['temperatura'];
    if (typeof t !== 'string' || !(NIVELES_DISPARADOR as readonly string[]).includes(t)) detalles.push({ campo: 'temperatura', mensaje: 'Frío, tibio o caliente.' });
    else temperatura = t as NivelLead;
  } else if (!vacio(o['temperatura'])) sobra('temperatura', 'La temperatura');

  if (c === 'origen') {
    const v = o['origen'];
    if (typeof v !== 'string' || !(ORIGENES_DISPARADOR as readonly string[]).includes(v)) detalles.push({ campo: 'origen', mensaje: 'Elige el origen.' });
    else origen = v as OrigenDisparador;
  } else if (!vacio(o['origen'])) sobra('origen', 'El origen');

  // Condiciones de tiempo: cuándo llega la hora; miran personas, no líneas.
  let programada: ProgramacionRegla | null = null;
  if (esProgramada(c)) {
    programada = validarProgramada(o['programada'], c, detalles);
    if (lineas.length > 0) sobra('lineas', 'Las líneas');
  } else if (!vacio(o['programada'])) sobra('programada', 'La fecha y la hora');

  // «Una vez por conversación»: temperatura y origen, siempre una vez; en una etapa, una vez por cada entrada; las de
  // tiempo, una vez por persona en cada corrida.
  const unaVezCrudo = o['unaVez'] === undefined ? true : o['unaVez'];
  if (typeof unaVezCrudo !== 'boolean') detalles.push({ campo: 'unaVez', mensaje: 'Debe ser sí o no.' });
  const unaVez = c === 'temperatura' || c === 'origen' || c === 'en_etapa' || esProgramada(c) ? true : unaVezCrudo === true;

  // Acciones: una sola (la forma de siempre, en el cuerpo) o una lista en orden.
  let acciones: AccionDisparadorValidada[] = [];
  if (conLista) {
    for (const campo of CAMPOS_ACCION_SUELTA) {
      if (!vacio(o[campo])) detalles.push({ campo, mensaje: 'Con la lista de acciones, cada acción va dentro de la lista.' });
    }
    acciones = validarListaAcciones(o['acciones'], 'acciones', 1, etapaCondicionId, detalles);
  } else {
    const una = validarAccion(o, '', a!, etapaCondicionId, detalles);
    if (una) acciones = [una];
  }

  // Condiciones de «y además», cómo se combinan y lo que se hace si no se cumplen.
  const condiciones = validarCondicionesExtra(o['condiciones'], detalles);
  const combinarCrudo = vacio(o['combinar']) ? 'y' : o['combinar'];
  let combinar: CombinarCondiciones = 'y';
  if (typeof combinarCrudo !== 'string' || !(COMBINAR_CONDICIONES as readonly string[]).includes(combinarCrudo)) {
    detalles.push({ campo: 'combinar', mensaje: '«y» (todas) u «o» (alguna).' });
  } else combinar = combinarCrudo as CombinarCondiciones;
  const accionesSiNo = vacioOLista(o['accionesSiNo']) ? [] : validarListaAcciones(o['accionesSiNo'], 'accionesSiNo', 0, etapaCondicionId, detalles);
  if (accionesSiNo.length > 0 && condiciones.length === 0) {
    detalles.push({ campo: 'accionesSiNo', mensaje: '«Si no se cumple» necesita al menos una condición de «y además».' });
  }
  if (esProgramada(c)) {
    // Sin «a quién», actuaría sobre todo el pipeline; y «si no se cumple» serían todas las demás personas.
    if (condiciones.length === 0) detalles.push({ campo: 'condiciones', mensaje: 'Di a quién: elige al menos una condición (por ejemplo, la etapa en la que está).' });
    if (accionesSiNo.length > 0) detalles.push({ campo: 'accionesSiNo', mensaje: 'Una regla de fecha u hora no lleva «si no se cumple»: actúa solo sobre quien cumple las condiciones.' });
  }

  // El aviso a otro sistema no sale cuando lo que dispara puede revelar un dato de salud.
  if ([...acciones, ...accionesSiNo].some(x => x.tipo === 'webhook')) {
    if (c === 'mensaje') {
      detalles.push({ campo: 'acciones', mensaje: 'Avisar a otro sistema no se usa con las palabras de un mensaje: lo que escribe el cliente puede ser un dato de salud.' });
    }
    const etiquetasMiradas = [salvoEtiqueta, ...condiciones.map(x => x.etiqueta)].filter((e): e is string => e !== null);
    const sensible = etiquetasMiradas.find(e => ETIQUETAS_SENSIBLES_WEBHOOK[e]);
    if (sensible) {
      detalles.push({ campo: 'acciones', mensaje: `Avisar a otro sistema no se usa con la etiqueta «${sensible}»: ${ETIQUETAS_SENSIBLES_WEBHOOK[sensible]}.` });
    }
  }

  if (detalles.length) return { valor: null, detalles };
  const primera = acciones[0]!;
  return {
    valor: {
      nombre,
      condicion: c,
      palabras,
      modoPalabras,
      lineas: lineas.sort((x, y) => x - y),
      horas,
      temperatura,
      origen,
      etapaCondicionId,
      salvoEtiqueta,
      unaVez,
      accion: primera.tipo,
      etapaId: primera.etapaId,
      etiqueta: primera.etiqueta,
      equipoId: primera.equipoId,
      nota: primera.nota,
      acciones,
      accionesSiNo,
      condiciones,
      combinar,
      programada,
    },
    detalles,
  };
}

/** Lo de una condición de tiempo: la fecha (una vez) o la frecuencia (con su día), la hora y el tope por corrida. */
function validarProgramada(cruda: unknown, c: CondicionProgramada, detalles: DetalleCampo[]): ProgramacionRegla | null {
  const x = cruda && typeof cruda === 'object' && !Array.isArray(cruda) ? (cruda as Record<string, unknown>) : null;
  if (!x) {
    detalles.push({ campo: 'programada', mensaje: c === 'fecha_hora' ? 'Elige el día y la hora.' : 'Elige cada cuánto y a qué hora.' });
    return null;
  }
  const antes = detalles.length;
  const hora = typeof x['hora'] === 'string' && HORA_REGLA.test(x['hora']) ? x['hora'] : null;
  if (!hora) detalles.push({ campo: 'programada.hora', mensaje: 'Elige la hora (de 00:00 a 23:59).' });
  const topeCrudo = vacio(x['tope']) ? TOPE_CORRIDA_POR_DEFECTO : x['tope'];
  const tope = typeof topeCrudo === 'number' && Number.isInteger(topeCrudo) && topeCrudo >= TOPE_CORRIDA_MIN && topeCrudo <= TOPE_CORRIDA_MAX ? topeCrudo : null;
  if (tope === null) detalles.push({ campo: 'programada.tope', mensaje: `De ${TOPE_CORRIDA_MIN} a ${TOPE_CORRIDA_MAX} personas por vez.` });
  let fecha: string | null = null;
  let frecuencia: FrecuenciaRegla | null = null;
  let diaSemana: number | null = null;
  let diaMes: number | null = null;
  const sobra = (nombre: string, que: string) => detalles.push({ campo: `programada.${nombre}`, mensaje: `${que} no aplica aquí.` });
  if (c === 'fecha_hora') {
    const f = x['fecha'];
    if (typeof f !== 'string' || !fechaValida(f)) detalles.push({ campo: 'programada.fecha', mensaje: 'Elige el día.' });
    else fecha = f;
    if (!vacio(x['frecuencia'])) sobra('frecuencia', 'Cada cuánto');
    if (!vacio(x['diaSemana'])) sobra('diaSemana', 'El día de la semana');
    if (!vacio(x['diaMes'])) sobra('diaMes', 'El día del mes');
  } else {
    const fr = x['frecuencia'];
    if (typeof fr !== 'string' || !(FRECUENCIAS_REGLA as readonly string[]).includes(fr)) detalles.push({ campo: 'programada.frecuencia', mensaje: 'Elige cada cuánto: cada día, cada semana o cada mes.' });
    else frecuencia = fr as FrecuenciaRegla;
    if (!vacio(x['fecha'])) sobra('fecha', 'La fecha');
    if (frecuencia === 'semana') {
      const d = x['diaSemana'];
      if (typeof d !== 'number' || !Number.isInteger(d) || d < 1 || d > 7) detalles.push({ campo: 'programada.diaSemana', mensaje: 'Elige el día de la semana.' });
      else diaSemana = d;
    } else if (!vacio(x['diaSemana'])) sobra('diaSemana', 'El día de la semana');
    if (frecuencia === 'mes') {
      const d = x['diaMes'];
      if (typeof d !== 'number' || !Number.isInteger(d) || d < 1 || d > DIA_MES_MAX) detalles.push({ campo: 'programada.diaMes', mensaje: `Elige el día del mes (de 1 a ${DIA_MES_MAX}).` });
      else diaMes = d;
    } else if (!vacio(x['diaMes'])) sobra('diaMes', 'El día del mes');
  }
  if (detalles.length > antes) return null;
  return { fecha, hora: hora!, frecuencia, diaSemana, diaMes, tope: tope! };
}

/** AAAA-MM-DD de un día que existe. */
function fechaValida(f: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) return false;
  const d = new Date(`${f}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === f;
}

/** Los campos de una acción suelta (la forma de siempre). Con `acciones`, van vacíos. */
const CAMPOS_ACCION_SUELTA = [
  'accion', 'etapaId', 'etiqueta', 'equipoId', 'nota', 'url', 'campos', 'secreto', 'campanaId', 'usuarioId', 'equipoCrmId', 'titulo', 'dias', 'responsable', 'campo', 'valor',
] as const;

const vacioOLista = (v: unknown) => vacio(v) || (Array.isArray(v) && v.length === 0);

function validarListaAcciones(
  cruda: unknown,
  campo: string,
  minimo: number,
  etapaCondicionId: string | null,
  detalles: DetalleCampo[],
): AccionDisparadorValidada[] {
  if (!Array.isArray(cruda) || cruda.length < minimo) {
    detalles.push({ campo, mensaje: 'Elige al menos una acción.' });
    return [];
  }
  if (cruda.length > ACCIONES_POR_RAMA_MAX) {
    detalles.push({ campo, mensaje: `Como máximo ${ACCIONES_POR_RAMA_MAX} acciones.` });
    return [];
  }
  const salida: AccionDisparadorValidada[] = [];
  cruda.forEach((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      detalles.push({ campo: `${campo}.${i}`, mensaje: 'Cada acción es un objeto.' });
      return;
    }
    const tipo = (item as Record<string, unknown>)['tipo'];
    if (typeof tipo !== 'string' || !(ACCIONES_DISPARADOR as readonly string[]).includes(tipo)) {
      detalles.push({ campo: `${campo}.${i}.tipo`, mensaje: 'Elige qué hace.' });
      return;
    }
    const una = validarAccion(item as Record<string, unknown>, `${campo}.${i}.`, tipo as AccionDisparador, etapaCondicionId, detalles);
    if (una) salida.push(una);
  });
  return salida;
}

/**
 * Una acción con lo suyo: etapa distinta de la que mira «en una etapa», etiqueta no reservada, equipo, nota o aviso
 * (URL https sin usuario ni contraseña, lo que se manda de la lista cerrada y la clave para firmar). Lo que no aplica,
 * vacío. `prefijo`: `''` en la forma de siempre (los campos en el cuerpo) o `acciones.0.` en una lista.
 */
function validarAccion(
  o: Record<string, unknown>,
  prefijo: string,
  a: AccionDisparador,
  etapaCondicionId: string | null,
  detalles: DetalleCampo[],
): AccionDisparadorValidada | null {
  const antes = detalles.length;
  const campo = (nombre: string) => `${prefijo}${nombre}`;
  const sobraAccion = (nombre: string, que: string) => detalles.push({ campo: campo(nombre), mensaje: `${que} no aplica a esta acción.` });
  let etapaId: string | null = null;
  let etiqueta: string | null = null;
  let equipoId: number | null = null;
  let nota: string | null = null;
  let url: string | null = null;
  const campos: CampoWebhookDisparador[] = [];
  let secreto: string | null = null;

  if (a === 'mover_etapa') {
    const e = o['etapaId'];
    if (typeof e !== 'string' || !UUID.test(e)) detalles.push({ campo: campo('etapaId'), mensaje: 'Elige la etapa destino.' });
    else if (etapaCondicionId !== null && e.toLowerCase() === etapaCondicionId) detalles.push({ campo: campo('etapaId'), mensaje: 'La etapa destino es la misma en la que ya está: elige otra.' });
    else etapaId = e.toLowerCase();
  } else if (!vacio(o['etapaId'])) sobraAccion('etapaId', 'La etapa');

  if (a === 'etiqueta') {
    const e = texto(o['etiqueta']).toLowerCase();
    if (!ETIQUETA.test(e)) detalles.push({ campo: campo('etiqueta'), mensaje: 'Minúsculas, dígitos, «-» y «_»; empieza por letra o dígito; hasta 50.' });
    else {
      const reservada = motivoEtiquetaReservada(e);
      if (reservada) detalles.push({ campo: campo('etiqueta'), mensaje: reservada });
      else etiqueta = e;
    }
  } else if (!vacio(o['etiqueta'])) sobraAccion('etiqueta', 'La etiqueta');

  if (a === 'equipo') {
    const e = o['equipoId'];
    if (typeof e !== 'number' || !Number.isSafeInteger(e) || e <= 0) detalles.push({ campo: campo('equipoId'), mensaje: 'Elige el equipo de Chatwoot.' });
    else equipoId = e;
  } else if (!vacio(o['equipoId'])) sobraAccion('equipoId', 'El equipo');

  if (a === 'nota') {
    const n = texto(o['nota']);
    if (!n) detalles.push({ campo: campo('nota'), mensaje: 'Escribe la nota interna.' });
    else if (n.length > NOTA_DISPARADOR_MAX) detalles.push({ campo: campo('nota'), mensaje: `Como máximo ${NOTA_DISPARADOR_MAX} caracteres.` });
    else nota = n;
  } else if (!vacio(o['nota'])) sobraAccion('nota', 'La nota');

  if (a === 'webhook') {
    const motivoUrl = motivoUrlWebhook(o['url']);
    if (motivoUrl) detalles.push({ campo: campo('url'), mensaje: motivoUrl });
    else url = new URL(texto(o['url'])).toString();
    const crudos = o['campos'] ?? [];
    if (!Array.isArray(crudos) || crudos.some(x => typeof x !== 'string' || !(CAMPOS_WEBHOOK_DISPARADOR as readonly string[]).includes(x))) {
      detalles.push({ campo: campo('campos'), mensaje: 'Elige lo que se manda de la lista.' });
    } else {
      // En el orden de la lista cerrada, sin repetir.
      for (const c of CAMPOS_WEBHOOK_DISPARADOR) if (crudos.includes(c)) campos.push(c);
    }
    const s = o['secreto'];
    if (typeof s !== 'string' || s.length < SECRETO_WEBHOOK_MIN || s.length > SECRETO_WEBHOOK_MAX || /\s/.test(s)) {
      detalles.push({ campo: campo('secreto'), mensaje: `La clave para firmar: de ${SECRETO_WEBHOOK_MIN} a ${SECRETO_WEBHOOK_MAX} caracteres, sin espacios.` });
    } else secreto = s;
  } else {
    if (!vacio(o['url'])) sobraAccion('url', 'La dirección');
    if (!vacioOLista(o['campos'])) sobraAccion('campos', 'Lo que se manda');
    if (!vacio(o['secreto'])) sobraAccion('secreto', 'La clave');
  }

  let campanaId: string | null = null;
  if (a === 'plantilla') {
    const c = o['campanaId'];
    if (typeof c !== 'string' || !UUID.test(c)) detalles.push({ campo: campo('campanaId'), mensaje: 'Elige el mensaje automático que le llega.' });
    else campanaId = c.toLowerCase();
  } else if (!vacio(o['campanaId'])) sobraAccion('campanaId', 'El mensaje automático');

  // Asignar: a una persona o a quien menos tenga de un equipo (una de las dos). Tarea «de una persona»: esa persona.
  let usuarioId: string | null = null;
  let equipoCrmId: string | null = null;
  const uuidDe = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : null);
  const responsableCrudo = o['responsable'];
  const tareaDePersona = a === 'tarea' && responsableCrudo === 'persona';
  if (a === 'asignar') {
    usuarioId = vacio(o['usuarioId']) ? null : uuidDe(o['usuarioId']);
    equipoCrmId = vacio(o['equipoCrmId']) ? null : uuidDe(o['equipoCrmId']);
    if ((usuarioId === null) === (equipoCrmId === null)) {
      detalles.push({ campo: campo('usuarioId'), mensaje: 'Elige a quién: una persona o un equipo (se asigna a quien menos leads tenga).' });
    }
  } else if (tareaDePersona) {
    usuarioId = uuidDe(o['usuarioId']);
    if (!usuarioId) detalles.push({ campo: campo('usuarioId'), mensaje: 'Elige de quién es la tarea.' });
    if (!vacio(o['equipoCrmId'])) sobraAccion('equipoCrmId', 'El equipo');
  } else {
    if (!vacio(o['usuarioId'])) sobraAccion('usuarioId', 'La persona');
    if (!vacio(o['equipoCrmId'])) sobraAccion('equipoCrmId', 'El equipo');
  }

  let titulo: string | null = null;
  let dias: number | null = null;
  let responsable: ResponsableTareaRegla | null = null;
  if (a === 'tarea') {
    const t = texto(o['titulo']);
    if (!t) detalles.push({ campo: campo('titulo'), mensaje: 'Escribe qué hay que hacer.' });
    else if (t.length > TITULO_TAREA_REGLA_MAX) detalles.push({ campo: campo('titulo'), mensaje: `Como máximo ${TITULO_TAREA_REGLA_MAX} caracteres.` });
    else titulo = t;
    const d = vacio(o['dias']) ? 0 : o['dias'];
    if (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > DIAS_TAREA_REGLA_MAX) detalles.push({ campo: campo('dias'), mensaje: `De 0 (hoy) a ${DIAS_TAREA_REGLA_MAX} días.` });
    else dias = d;
    const r = vacio(responsableCrudo) ? 'asesora' : responsableCrudo;
    if (typeof r !== 'string' || !(RESPONSABLES_TAREA_REGLA as readonly string[]).includes(r)) detalles.push({ campo: campo('responsable'), mensaje: 'Elige de quién es la tarea.' });
    else responsable = r as ResponsableTareaRegla;
  } else {
    if (!vacio(o['titulo'])) sobraAccion('titulo', 'La tarea');
    if (!vacio(o['dias'])) sobraAccion('dias', 'Los días');
    if (!vacio(responsableCrudo)) sobraAccion('responsable', 'El equipo');
  }

  let campoDato: CampoDatoRegla | null = null;
  let valor: string | null = null;
  if (a === 'cambiar_dato') {
    const cd = o['campo'];
    if (typeof cd !== 'string' || !(CAMPOS_DATO_REGLA as readonly string[]).includes(cd)) {
      detalles.push({ campo: campo('campo'), mensaje: 'Elige qué dato cambia.' });
    } else {
      campoDato = cd as CampoDatoRegla;
      const v = texto(o['valor']).toLowerCase();
      if (campoDato === 'quitar_etiqueta') {
        const motivo = ETIQUETA.test(v) ? motivoEtiquetaReservada(v) : null;
        if (!ETIQUETA.test(v)) detalles.push({ campo: campo('valor'), mensaje: 'Minúsculas, dígitos, «-» y «_»; empieza por letra o dígito; hasta 50.' });
        else if (motivo) detalles.push({ campo: campo('valor'), mensaje: motivo.replace('no se pone con un disparador', 'no se quita con una regla').replace('no se ponen con un disparador', 'no se quitan con una regla') });
        else valor = v;
      } else if (!VALORES_DATO_REGLA[campoDato].includes(v)) {
        detalles.push({ campo: campo('valor'), mensaje: `Elige el valor: ${VALORES_DATO_REGLA[campoDato].map(x => NOMBRE_VALOR_DATO_REGLA[x] ?? x).join(', ')}.` });
      } else valor = v;
    }
  } else {
    if (!vacio(o['campo'])) sobraAccion('campo', 'El dato');
    if (!vacio(o['valor'])) sobraAccion('valor', 'El valor');
  }

  if (detalles.length > antes) return null;
  return { tipo: a, etapaId, etiqueta, equipoId, nota, url, campos, secreto, campanaId, usuarioId, equipoCrmId, titulo, dias, responsable, campo: campoDato, valor };
}

/** Por qué no sirve esta URL para un aviso (solo la forma: el servidor mira además a dónde apunta), o `null`. */
export function motivoUrlWebhook(valor: unknown): string | null {
  const cruda = texto(valor);
  if (!cruda) return 'Escribe la dirección (https://…).';
  if (cruda.length > URL_WEBHOOK_DISPARADOR_MAX) return `Como máximo ${URL_WEBHOOK_DISPARADOR_MAX} caracteres.`;
  let url: URL;
  try {
    url = new URL(cruda);
  } catch {
    return 'No es una dirección web.';
  }
  if (url.protocol !== 'https:') return 'Solo direcciones https://.';
  if (url.username !== '' || url.password !== '') return 'Sin usuario ni contraseña en la dirección.';
  return null;
}

function validarCondicionesExtra(cruda: unknown, detalles: DetalleCampo[]): CondicionExtraValidada[] {
  if (vacioOLista(cruda)) return [];
  if (!Array.isArray(cruda)) {
    detalles.push({ campo: 'condiciones', mensaje: 'Las condiciones van en una lista.' });
    return [];
  }
  if (cruda.length > CONDICIONES_EXTRA_MAX) {
    detalles.push({ campo: 'condiciones', mensaje: `Como máximo ${CONDICIONES_EXTRA_MAX} condiciones.` });
    return [];
  }
  const salida: CondicionExtraValidada[] = [];
  cruda.forEach((item, i) => {
    const campo = (nombre: string) => `condiciones.${i}.${nombre}`;
    const x = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>) : null;
    const tipo = x?.['tipo'];
    if (!x || typeof tipo !== 'string' || !(TIPOS_CONDICION_EXTRA as readonly string[]).includes(tipo)) {
      detalles.push({ campo: campo('tipo'), mensaje: 'Elige la condición.' });
      return;
    }
    const t = tipo as TipoCondicionExtra;
    const antes = detalles.length;
    const sobra = (nombre: string, que: string) => detalles.push({ campo: campo(nombre), mensaje: `${que} no aplica a esta condición.` });
    let etapaId: string | null = null;
    let etiqueta: string | null = null;
    let temperatura: NivelLead | null = null;
    if (t === 'etapa') {
      const e = x['etapaId'];
      if (typeof e !== 'string' || !UUID.test(e)) detalles.push({ campo: campo('etapaId'), mensaje: 'Elige la etapa.' });
      else etapaId = e.toLowerCase();
    } else if (!vacio(x['etapaId'])) sobra('etapaId', 'La etapa');
    if (t === 'tiene_etiqueta' || t === 'no_tiene_etiqueta') {
      const e = texto(x['etiqueta']).toLowerCase();
      if (!ETIQUETA.test(e)) detalles.push({ campo: campo('etiqueta'), mensaje: 'Minúsculas, dígitos, «-» y «_»; empieza por letra o dígito; hasta 50.' });
      else etiqueta = e;
    } else if (!vacio(x['etiqueta'])) sobra('etiqueta', 'La etiqueta');
    if (t === 'temperatura') {
      const v = x['temperatura'];
      if (typeof v !== 'string' || !(NIVELES_DISPARADOR as readonly string[]).includes(v)) detalles.push({ campo: campo('temperatura'), mensaje: 'Frío, tibio o caliente.' });
      else temperatura = v as NivelLead;
    } else if (!vacio(x['temperatura'])) sobra('temperatura', 'La temperatura');
    if (detalles.length === antes) salida.push({ tipo: t, etapaId, etiqueta, temperatura });
  });
  return salida;
}

//****  Condiciones de «y además»  ****//

/** Lo que se sabe de la persona y de su conversación al momento de actuar. */
export interface HechosCondicion {
  /** La etapa del pipeline en la que está (una persona está en un solo pipeline), o `null`. */
  etapaId: string | null;
  /** Las etiquetas de su conversación (sin conversación: ninguna). */
  etiquetas: readonly string[];
  /** La temperatura del lead (un cliente o sin calcular: `null`). */
  temperatura: NivelLead | null;
}

export function cumpleCondicionExtra(c: CondicionExtraValidada, h: HechosCondicion): boolean {
  switch (c.tipo) {
    case 'etapa':
      return h.etapaId !== null && c.etapaId !== null && h.etapaId.toLowerCase() === c.etapaId.toLowerCase();
    case 'tiene_etiqueta':
      return c.etiqueta !== null && h.etiquetas.includes(c.etiqueta);
    case 'no_tiene_etiqueta':
      return c.etiqueta !== null && !h.etiquetas.includes(c.etiqueta);
    case 'temperatura':
      return h.temperatura !== null && h.temperatura === c.temperatura;
  }
}

/** Sin condiciones: se cumple. `y`: todas; `o`: alguna. */
export function cumplenCondiciones(condiciones: readonly CondicionExtraValidada[], combinar: CombinarCondiciones, h: HechosCondicion): boolean {
  if (condiciones.length === 0) return true;
  return combinar === 'o' ? condiciones.some(c => cumpleCondicionExtra(c, h)) : condiciones.every(c => cumpleCondicionExtra(c, h));
}

//****  La frase «Si … y además … entonces …»  ****//

/** «a», «a y b», «a, b o c». */
export function unirFrase(partes: readonly string[], conector: string): string {
  if (partes.length <= 1) return partes[0] ?? '';
  return `${partes.slice(0, -1).join(', ')} ${conector} ${partes[partes.length - 1]}`;
}

const FRASE_ORIGEN: Readonly<Record<OrigenDisparador, string>> = {
  anuncio: 'por un anuncio de Meta',
  whatsapp: 'por WhatsApp',
  instagram: 'por Instagram',
  facebook: 'por Facebook',
  referido: 'por un referido',
  local: 'desde el negocio',
};

/** El «Si …» del disparador. `etapaNombre`: la etapa de «en una etapa». */
export function fraseCuando(
  d: Pick<DisparadorValidado, 'condicion' | 'palabras' | 'modoPalabras' | 'horas' | 'temperatura' | 'origen' | 'salvoEtiqueta'> & { programada?: ProgramacionRegla | null },
  etapaNombre?: string | null,
): string {
  switch (d.condicion) {
    case 'fecha_hora':
    case 'recurrente':
      return d.programada ? fraseProgramacion(d.programada) : d.condicion === 'fecha_hora' ? 'El día…' : 'Cada…';
    case 'mensaje':
      return d.palabras.length === 0 ? 'Si llega un mensaje con…' : `Si llega un mensaje con ${unirFrase(d.palabras.map(p => `«${p}»`), d.modoPalabras === 'todas' ? 'y' : 'o')}`;
    case 'sin_respuesta':
      return `Si el cliente lleva ${d.horas === null ? '…' : plazoEnPalabras(d.horas)} sin responder`;
    case 'sin_atender':
      return `Si el cliente escribió y lleva ${d.horas === null ? '…' : plazoEnPalabras(d.horas)} sin que nadie le responda`;
    case 'temperatura':
      return `Si el lead está ${d.temperatura ? NOMBRE_NIVEL_DISPARADOR[d.temperatura].toLowerCase() : '…'}`;
    case 'origen':
      return `Si llega una conversación ${d.origen ? FRASE_ORIGEN[d.origen] : '…'}`;
    case 'en_etapa':
      return fraseEnEtapa(d.horas, etapaNombre ?? '…', d.salvoEtiqueta);
  }
}

/**
 * «está en «Interesada»», «tiene la etiqueta «vip»», «el lead está caliente». `aQuien` (reglas de fecha u hora): «es un
 * lead caliente», para leerse «a quien está en … y es un lead caliente».
 */
export function fraseCondicionExtra(c: Pick<CondicionExtraValidada, 'tipo' | 'etiqueta' | 'temperatura'>, etapaNombre?: string | null, aQuien = false): string {
  if (aQuien && c.tipo === 'temperatura') return `es un lead ${c.temperatura ? NOMBRE_NIVEL_DISPARADOR[c.temperatura].toLowerCase() : '…'}`;
  switch (c.tipo) {
    case 'etapa':
      return `está en ${etapaNombre ? `«${etapaNombre}»` : 'la etapa…'}`;
    case 'tiene_etiqueta':
      return `tiene la etiqueta «${c.etiqueta ?? '…'}»`;
    case 'no_tiene_etiqueta':
      return `no tiene la etiqueta «${c.etiqueta ?? '…'}»`;
    case 'temperatura':
      return `el lead está ${c.temperatura ? NOMBRE_NIVEL_DISPARADOR[c.temperatura].toLowerCase() : '…'}`;
  }
}

/** El dominio de la URL de un aviso, o `null` si no es una URL. */
export function dominioWebhook(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/** Lo que una acción necesita para decirse en palabras. */
export interface AccionParaFrase {
  tipo: AccionDisparador;
  etiqueta?: string | null;
  equipoNombre?: string | null;
  url?: string | null;
  campanaNombre?: string | null;
  usuarioNombre?: string | null;
  equipoCrmNombre?: string | null;
  titulo?: string | null;
  dias?: number | null;
  responsable?: ResponsableTareaRegla | null;
  campo?: CampoDatoRegla | null;
  valor?: string | null;
}

/** «hoy», «mañana», «dentro de 3 días». */
export function diasEnPalabras(dias: number | null | undefined): string {
  if (!dias) return 'hoy';
  return dias === 1 ? 'mañana' : `dentro de ${dias} días`;
}

/** «mueve a «Interesada»», «pone la etiqueta «x»», «avisa a otro sistema (ejemplo.com)», «le manda un WhatsApp…». */
export function fraseAccion(a: AccionParaFrase, etapaNombre?: string | null): string {
  switch (a.tipo) {
    case 'asignar':
      if (a.usuarioNombre) return `se la asigna a ${a.usuarioNombre}`;
      return a.equipoCrmNombre ? `se la asigna a quien menos leads tenga del equipo «${a.equipoCrmNombre}»` : 'se la asigna a…';
    case 'tarea': {
      const de = a.responsable === 'persona' ? `de ${a.usuarioNombre ?? '…'}` : a.responsable === 'equipo' ? 'para cualquiera del equipo' : 'de su asesora';
      return `crea la tarea «${a.titulo || '…'}» para ${diasEnPalabras(a.dias)}, ${de}`;
    }
    case 'cambiar_dato':
      return fraseCambioDato(a.campo ?? null, a.valor ?? null);
    case 'mover_etapa':
      return `mueve a ${etapaNombre ? `«${etapaNombre}»` : 'otra etapa'}`;
    case 'etiqueta':
      return `pone la etiqueta «${a.etiqueta || '…'}»`;
    case 'equipo':
      return `pasa al equipo ${a.equipoNombre ? `«${a.equipoNombre}»` : '…'}`;
    case 'nota':
      return 'deja una nota interna';
    case 'webhook': {
      const dominio = dominioWebhook(a.url);
      return dominio ? `avisa a otro sistema (${dominio})` : 'avisa a otro sistema';
    }
    case 'plantilla':
      return `le manda el WhatsApp ${a.campanaNombre ? `«${a.campanaNombre}»` : '…'} (solo si autorizó mensajes y en el horario de envío)`;
  }
}

/** «cambia la temperatura a caliente», «le quita la etiqueta «x»», «cambia el estado del lead a «Perdido»». */
export function fraseCambioDato(campo: CampoDatoRegla | null, valor: string | null): string {
  const v = valor ? (NOMBRE_VALOR_DATO_REGLA[valor] ?? valor) : '…';
  switch (campo) {
    case 'temperatura':
      return `cambia la temperatura a ${v.toLowerCase()}`;
    case 'quitar_etiqueta':
      return `le quita la etiqueta «${valor || '…'}»`;
    case 'estado_lead':
      return `cambia el estado del lead a «${v}»`;
    case 'estado_cliente':
      return `cambia el estado del cliente a «${v}»`;
    case 'trato':
      return `cambia cómo se le habla a «${v}»`;
    default:
      return 'cambia un dato';
  }
}

/**
 * La frase completa: «Si …, y además … y …, entonces … y …. Si no se cumple, ….». Con `aQuien` (reglas de fecha u
 * hora): «Cada lunes a las 8:00, a quien está en «Seguimiento» (como mucho 50 personas cada vez), entonces …».
 */
export function fraseDisparador(partes: {
  cuando: string;
  condiciones: readonly string[];
  combinar: CombinarCondiciones;
  acciones: readonly string[];
  siNo: readonly string[];
  aQuien?: boolean;
  tope?: number | null;
}): string {
  const lista = unirFrase(partes.condiciones, partes.combinar === 'o' ? 'o' : 'y');
  let ademas = partes.condiciones.length > 0 ? `, y además ${lista}` : '';
  if (partes.aQuien) {
    const tope = partes.tope ? ` (como mucho ${partes.tope === 1 ? '1 persona' : `${partes.tope} personas`} cada vez)` : '';
    ademas = `, a quien ${partes.condiciones.length > 0 ? lista : '…'}${tope}`;
  }
  const entonces = partes.acciones.length > 0 ? `${unirFrase(partes.acciones, 'y')}.` : '…';
  const siNo = !partes.aQuien && partes.siNo.length > 0 && partes.condiciones.length > 0 ? ` Si no se cumple, ${unirFrase(partes.siNo, 'y')}.` : '';
  return `${partes.cuando}${ademas}, entonces ${entonces}${siNo}`;
}

//****  Reglas de fecha u hora: cuándo llega cada corrida (hora de Colombia, UTC−5 todo el año)  ****//

const DESFASE_COLOMBIA_MS = 5 * 3_600_000;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** El día en Colombia de un instante: año, mes (0 a 11), día y día de la semana (1 = lunes … 7 = domingo). */
function diaColombia(ms: number): { y: number; m: number; d: number; semana: number } {
  const f = new Date(ms - DESFASE_COLOMBIA_MS);
  return { y: f.getUTCFullYear(), m: f.getUTCMonth(), d: f.getUTCDate(), semana: f.getUTCDay() || 7 };
}

/** El instante de un día y una hora de Colombia. El día puede salirse del mes (se corre al mes de al lado). */
function instanteColombia(y: number, m: number, d: number, hora: string): number {
  const [hh, mm] = hora.split(':').map(Number);
  return Date.UTC(y, m, d, hh ?? 0, mm ?? 0) + DESFASE_COLOMBIA_MS;
}

/** El día `diaMes` de ese mes, a esa hora; si el mes es más corto, su último día. `m` puede salirse del año. */
function enElMes(y: number, m: number, diaMes: number, hora: string): number {
  const base = new Date(Date.UTC(y, m, 1));
  const yy = base.getUTCFullYear();
  const mm = base.getUTCMonth();
  const ultimo = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
  return instanteColombia(yy, mm, Math.min(diaMes, ultimo), hora);
}

/** El instante de una fecha (AAAA-MM-DD) y una hora de Colombia. */
export function instanteDeFecha(fecha: string, hora: string): number {
  const [y, m, d] = fecha.split('-').map(Number);
  return instanteColombia(y!, m! - 1, d!, hora);
}

/** La corrida más reciente que ya llegó (≤ `ahora`, ms epoch), o `null` (una fecha que aún no llega). */
export function corridaVencida(p: ProgramacionRegla, ahora: number): number | null {
  if (p.fecha) {
    const m = instanteDeFecha(p.fecha, p.hora);
    return m <= ahora ? m : null;
  }
  const hoy = diaColombia(ahora);
  switch (p.frecuencia) {
    case 'dia': {
      const m = instanteColombia(hoy.y, hoy.m, hoy.d, p.hora);
      return m <= ahora ? m : instanteColombia(hoy.y, hoy.m, hoy.d - 1, p.hora);
    }
    case 'semana': {
      const atras = (hoy.semana - (p.diaSemana ?? 1) + 7) % 7;
      const m = instanteColombia(hoy.y, hoy.m, hoy.d - atras, p.hora);
      return m <= ahora ? m : instanteColombia(hoy.y, hoy.m, hoy.d - atras - 7, p.hora);
    }
    case 'mes': {
      const m = enElMes(hoy.y, hoy.m, p.diaMes ?? 1, p.hora);
      return m <= ahora ? m : enElMes(hoy.y, hoy.m - 1, p.diaMes ?? 1, p.hora);
    }
    default:
      return null;
  }
}

/** La próxima corrida (> `ahora`), o `null` si ya no vuelve (una fecha que pasó). */
export function proximaCorrida(p: ProgramacionRegla, ahora: number): number | null {
  if (p.fecha) {
    const m = instanteDeFecha(p.fecha, p.hora);
    return m > ahora ? m : null;
  }
  const hoy = diaColombia(ahora);
  switch (p.frecuencia) {
    case 'dia': {
      const m = instanteColombia(hoy.y, hoy.m, hoy.d, p.hora);
      return m > ahora ? m : instanteColombia(hoy.y, hoy.m, hoy.d + 1, p.hora);
    }
    case 'semana': {
      const adelante = ((p.diaSemana ?? 1) - hoy.semana + 7) % 7;
      const m = instanteColombia(hoy.y, hoy.m, hoy.d + adelante, p.hora);
      return m > ahora ? m : instanteColombia(hoy.y, hoy.m, hoy.d + adelante + 7, p.hora);
    }
    case 'mes': {
      const m = enElMes(hoy.y, hoy.m, p.diaMes ?? 1, p.hora);
      return m > ahora ? m : enElMes(hoy.y, hoy.m + 1, p.diaMes ?? 1, p.hora);
    }
    default:
      return null;
  }
}

/** «a las 8:00», «a la 1:00». */
function aLaHora(hora: string): string {
  const [hh, mm] = hora.split(':');
  const h = Number(hh);
  return `${h === 1 ? 'a la' : 'a las'} ${h}:${mm}`;
}

/** «lunes 30 de noviembre de 2026 a las 8:00» (hora de Colombia). */
export function instanteEnPalabras(ms: number): string {
  const d = diaColombia(ms);
  const f = new Date(ms - DESFASE_COLOMBIA_MS);
  const hora = `${String(f.getUTCHours()).padStart(2, '0')}:${String(f.getUTCMinutes()).padStart(2, '0')}`;
  return `${NOMBRE_DIA_SEMANA[d.semana]} ${d.d} de ${MESES[d.m]} de ${d.y} ${aLaHora(hora)}`;
}

/** «El lunes 30 de noviembre de 2026 a las 8:00», «Cada día a las 7:00», «Cada lunes a las 8:00», «El día 15 de cada mes a las 9:00». */
export function fraseProgramacion(p: ProgramacionRegla): string {
  if (p.fecha) return `El ${instanteEnPalabras(instanteDeFecha(p.fecha, p.hora))}`;
  switch (p.frecuencia) {
    case 'dia':
      return `Cada día ${aLaHora(p.hora)}`;
    case 'semana':
      return `Cada ${NOMBRE_DIA_SEMANA[p.diaSemana ?? 1]} ${aLaHora(p.hora)}`;
    case 'mes':
      return `El día ${p.diaMes ?? 1} de cada mes ${aLaHora(p.hora)}${(p.diaMes ?? 1) > 28 ? ' (o el último día, si el mes es más corto)' : ''}`;
    default:
      return 'Cada…';
  }
}

/** La clave de una persona en una corrida: una sola vez por persona y corrida. */
export function claveCorrida(corrida: number, persona: { tipo: 'lead' | 'cliente'; id: string }): string {
  return `c:${corrida}:${persona.tipo === 'lead' ? 'l' : 'p'}:${persona.id.toLowerCase()}`;
}

/** Un plazo en horas, en palabras: «1 hora», «5 horas», «1 día», «3 días» (días solo si es exacto). */
export function plazoEnPalabras(horas: number): string {
  if (horas >= HORAS_DIA && horas % HORAS_DIA === 0) {
    const dias = horas / HORAS_DIA;
    return dias === 1 ? '1 día' : `${dias} días`;
  }
  return horas === 1 ? '1 hora' : `${horas} horas`;
}

/** El plazo como se escribe en el formulario: en días si es exacto, si no en horas. */
export function plazoEnUnidad(horas: number): { cantidad: number; unidad: UnidadPlazo } {
  return horas >= HORAS_DIA && horas % HORAS_DIA === 0 ? { cantidad: horas / HORAS_DIA, unidad: 'dias' } : { cantidad: horas, unidad: 'horas' };
}

/** Del formulario a horas: «2 días» → 48. `null` si no es un número entero positivo. */
export function horasDePlazo(cantidad: number, unidad: UnidadPlazo): number | null {
  if (!Number.isInteger(cantidad) || cantidad < 1) return null;
  return unidad === 'dias' ? cantidad * HORAS_DIA : cantidad;
}

/** «Si lleva 2 días en Pendiente seguimiento diario (salvo si tiene la etiqueta datos-minimos)». */
export function fraseEnEtapa(horas: number | null, etapaNombre: string | null, salvoEtiqueta?: string | null): string {
  const frase = `Si lleva ${horas === null ? '?' : plazoEnPalabras(horas)} en ${etapaNombre ?? 'la etapa'}`;
  return salvoEtiqueta ? `${frase} (salvo si tiene la etiqueta «${salvoEtiqueta}»)` : frase;
}

/** Texto corto de la condición, para el registro y la lista (sin datos de clientes). `etapaNombre`: la de `en_etapa`. */
export function detalleCondicion(
  d: Pick<DisparadorValidado, 'condicion' | 'horas' | 'temperatura' | 'origen'>,
  palabras?: readonly string[],
  etapaNombre?: string | null,
): string {
  switch (d.condicion) {
    case 'fecha_hora':
    case 'recurrente':
      return 'a una hora';
    case 'mensaje':
      return `palabra: ${(palabras ?? []).join(', ')}`.slice(0, 120);
    case 'sin_respuesta':
      return `sin respuesta ${d.horas ?? '?'} h`;
    case 'sin_atender':
      return `sin atender ${d.horas ?? '?'} h`;
    case 'temperatura':
      return `temperatura: ${d.temperatura ? NOMBRE_NIVEL_DISPARADOR[d.temperatura].toLowerCase() : '?'}`;
    case 'origen':
      return `origen: ${d.origen ? NOMBRE_ORIGEN_DISPARADOR[d.origen].toLowerCase() : '?'}`;
    case 'en_etapa':
      return `${d.horas === null ? '?' : plazoEnPalabras(d.horas)} en ${etapaNombre ?? 'la etapa'}`.slice(0, 120);
  }
}
