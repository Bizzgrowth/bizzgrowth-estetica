import type { CampanaVista, NivelLead } from './modelo';
import type { AvisoContenido, CategoriaPlantilla, EstadoPlantilla } from './plantillas-whatsapp';

/**
 * Campañas: segmentos y exclusión por etapa., opción por
 * defecto; frente del cierre.
 *
 * Contrato de `/api/segmentacion-campanas/**` y de los campos nuevos de
 * `/api/campanas` entre el backend (`backend/src/modulos/supervision/campanas-*.ts`)
 * y el panel (`frontend-crm/src/app/paginas/panel/campanas/`). Tablas en
 * `backend/sql/033_campanas_segmentos_plantillas.sql`.
 */

//**** Segmentos ****//

// `lista`, las personas de un archivo (CSV) que sube el negocio.
export const MODOS_SEGMENTO = ['filtros', 'pipeline', 'manual', 'lista'] as const;
export type ModoSegmento = (typeof MODOS_SEGMENTO)[number];

export const NOMBRE_MODO_SEGMENTO: Readonly<Record<ModoSegmento, string>> = {
  filtros: 'Por filtros',
  pipeline: 'Por pipeline y etapa',
  manual: 'Leads elegidos a mano',
  lista: 'Desde un archivo',
};

/**
 * Filtros de leads. Todos opcionales y se combinan con «y»; dentro de una
 * lista, con «o». Las fechas son días `AAAA-MM-DD` en la hora de Bogotá, ambos
 * extremos incluidos.
 */
export interface FiltrosSegmento {
  /** `lead_scores.nivel`. Un lead sin puntaje no entra si se filtra por temperatura. */
  temperaturas?: NivelLead[];
  /** Etiquetas de su conversación en Chatwoot (cualquiera de ellas). Necesita la lectura de Chatwoot. */
  etiquetas?: string[];
  /** Servicio de interés (`leads.servicio_interes_id`). */
  servicioIds?: string[];
  /** Categoría del servicio de interés (`servicios.categoria`, p. ej. `facial`). */
  categoriasInteres?: string[];
  /** Origen del lead (`leads.utm_origen`). */
  origenes?: string[];
  creadoDesde?: string;
  creadoHasta?: string;
  /**
   * Último contacto: la gestión más reciente registrada en el CRM
   * (`interacciones`) o la última actividad de su conversación en Chatwoot
   * (si está leída), la más reciente; sin ninguna, el día en que se creó.
   */
  ultimoContactoDesde?: string;
  ultimoContactoHasta?: string;
}

export interface PipelineSegmento {
  pipelineId: string;
  /** Vacía o ausente: todas las etapas del pipeline. */
  etapaIds?: string[];
}

export type DefinicionSegmento =
  | { modo: 'filtros'; filtros: FiltrosSegmento }
  | { modo: 'pipeline'; pipeline: PipelineSegmento }
  | { modo: 'manual'; leadIds: string[] }
  // las personas van en su tabla (`segmentos_campana_personas`, 107); aquí, solo las cifras de la carga.
  | { modo: 'lista'; lista: CifrasListaGuardada };

/** Leads como máximo en una selección manual. */
export const MAXIMO_LEADS_MANUAL = 500;

//**** Lista subida por el negocio ****//

/** Filas de datos como máximo en una lista (sin contar el encabezado ni las líneas vacías). */
export const MAXIMO_FILAS_LISTA = 5000;
/** Caracteres como máximo del archivo (cabe en el cuerpo de la petición, 300 KB). */
export const MAXIMO_CARACTERES_LISTA = 250_000;

/** Por qué una fila no vale. Nunca se devuelve el número: solo la línea del archivo. */
export type MotivoFilaInvalida = 'sin_telefono' | 'no_es_celular_colombiano' | 'demostracion';

export const TEXTO_FILA_INVALIDA: Readonly<Record<MotivoFilaInvalida, string>> = {
  sin_telefono: 'Sin teléfono',
  no_es_celular_colombiano: 'No es un celular colombiano (10 cifras que empiezan por 3, con o sin +57)',
  demostracion: 'Número de demostración',
};

/**
 * Lo que se sabe de una lista al revisarla o al guardarla. Sin teléfonos ni
 * nombres: líneas del archivo y cifras.
 */
export interface ResumenListaCampana {
  /** Filas de datos leídas (sin el encabezado ni las líneas vacías). */
  filas: number;
  conEncabezado: boolean;
  separador: ';' | ',' | 'tabulador' | null;
  /** Celulares colombianos distintos. */
  validas: number;
  invalidas: {
    total: number;
    porMotivo: { motivo: MotivoFilaInvalida; texto: string; total: number }[];
    /** Las primeras `LINEAS_EN_RESUMEN` líneas del archivo (1 = la primera). */
    lineas: number[];
  };
  /** Filas con un número que ya apareció antes en el archivo: cuentan una vez. */
  duplicadas: { total: number; lineas: number[] };
  /** Ya estaban en el CRM (por el teléfono). */
  existentes: { total: number; clientes: number; leads: number };
  /** No estaban: se crean como leads al guardar (origen «Otro», campaña «Lista: …»). */
  nuevos: number;
  /** Leads creados (0 al revisar). */
  creados: number;
  /** Válidas sin nombre en el archivo: si la plantilla usa {{1}} (primer nombre), a los nuevos no les llega. */
  sinNombre: number;
  guardado: boolean;
}

/** Líneas como máximo que se listan por grupo (inválidas, duplicadas). */
export const LINEAS_EN_RESUMEN = 50;

/** Lo que queda guardado del segmento de lista: las cifras de la carga, sin las líneas. */
export type CifrasListaGuardada = Pick<ResumenListaCampana, 'filas' | 'validas' | 'nuevos' | 'creados'> & {
  invalidas: number;
  duplicadas: number;
  existentes: number;
};

/** `POST /api/segmentacion-campanas/lista/revisar`. */
export interface RevisarListaEntrada {
  contenido: string;
}

/** `POST /api/segmentacion-campanas/lista`: revisa, crea los leads que faltan y guarda el segmento. */
export interface GuardarListaEntrada {
  nombre: string;
  descripcion?: string | null;
  contenido: string;
}

export interface ListaGuardada {
  segmento: SegmentoCampanaVista;
  resumen: ResumenListaCampana;
}

export interface SegmentoCampanaVista {
  id: string;
  nombre: string;
  descripcion: string | null;
  definicion: DefinicionSegmento;
  creadoPor: string | null;
  creadoEn: string;
  /** Campañas que lo usan. */
  campanas: number;
  /** Dato inventado y marcado (`[EJEMPLO]` en el nombre). */
  esEjemplo: boolean;
}

export interface GuardarSegmentoEntrada {
  nombre: string;
  descripcion?: string | null;
  definicion: DefinicionSegmento;
}

//****  Exclusiones  ****//

/**
 * Por qué alguien queda fuera. `control`, `noContactar`, `sinConsentimiento`,
 * `citaProxima` y `sinResponder` son las de siempre (P5);
 * `sinAutorizacionComercial` y `decisionComercial`, las de la autorización
 * comercial por plantilla; `etapa` y `cliente` son las de; `yaGestionado`, la lista de exclusión
 * de (solo con `CRM_EXCLUSION_YA_GESTIONADO` encendido);
 * `demostracion`, la última barrera del envío. Se aplican SIEMPRE encima del
 * público, sea cual sea.
 */
export const CLAVES_MOTIVO_EXCLUSION = [
  'control',
  'noContactar',
  'sinConsentimiento',
  // sin la autorización comercial vigente («Sí, acepto» a la plantilla de autorización).
  'sinAutorizacionComercial',
  // la plantilla de autorización no se vuelve a pedir a quien ya respondió («Sí, acepto» o «No, gracias»).
  'decisionComercial',
  'citaProxima',
  'sinResponder',
  'etapa',
  'cliente',
  // E-P3X: está «vigente» en la lista «ya gestionado».
  'yaGestionado',
  'demostracion',
] as const;
export type ClaveMotivoExclusion = (typeof CLAVES_MOTIVO_EXCLUSION)[number];

export interface ConteoMotivo {
  clave: ClaveMotivoExclusion;
  motivo: string;
  total: number;
}

/** Una persona de la muestra. Sin teléfono ni documento: solo lo que hace falta para reconocerla. */
export interface PersonaMuestra {
  tipo: 'lead' | 'cliente';
  id: string;
  /** Solo el primer nombre. */
  nombre: string;
  temperatura: NivelLead | null;
  /** «Pipeline · Etapa» si está en uno. */
  etapa: string | null;
  excluida: boolean;
  motivos: ClaveMotivoExclusion[];
}

export interface VistaPreviaSegmentoEntrada {
  definicion: DefinicionSegmento;
  /** Etapas que se excluirían; ausente: las de por defecto. */
  etapasExcluidas?: string[];
}

export interface VistaPreviaSegmento {
  /** Personas del público, antes de excluir. */
  total: number;
  destinatarios: number;
  excluidos: number;
  /** Una persona puede tener varios motivos: la suma puede pasar de `excluidos`. */
  porMotivo: ConteoMotivo[];
  /** Hasta `TAMANO_MUESTRA` personas. */
  muestra: PersonaMuestra[];
  avisos: string[];
}

export const TAMANO_MUESTRA = 10;

//**** Etapas excluidas ****//

export interface EtapaExcluible {
  id: string;
  nombre: string;
  pipelineId: string;
  pipelineNombre: string;
  /** Etapa sin confirmar por el negocio. */
  provisional: boolean;
  /** La excluye la regla por defecto (compra y asesoría). */
  porDefecto: boolean;
  /** La excluye esta campaña. */
  excluida: boolean;
}

export interface EtapasExcluidasVista {
  /** `false`: la campaña usa las de por defecto. */
  propia: boolean;
  etapas: EtapaExcluible[];
}

//****  Opciones para armar un segmento  ****//

export interface OpcionesSegmentacion {
  temperaturas: NivelLead[];
  origenes: string[];
  servicios: { id: string; nombre: string; categoria: string }[];
  categorias: string[];
  pipelines: {
    id: string;
    nombre: string;
    tipoPersona: 'lead' | 'cliente';
    activo: boolean;
    etapas: { id: string; nombre: string; provisional: boolean }[];
  }[];
  /** Etiquetas vistas en las conversaciones leídas de Chatwoot. */
  etiquetas: string[];
  /** ¿Está leída Chatwoot? Sin ella no se filtra por etiquetas. */
  etiquetasDisponibles: boolean;
}

/** Un lead para elegir a mano. Sin teléfono. */
export interface LeadElegible {
  id: string;
  nombre: string;
  temperatura: NivelLead | null;
  origen: string;
  creadoEn: string;
  /** Ya es cliente: se puede elegir, pero lo excluye. */
  convertido: boolean;
}

//****  Campaña con lo nuevo  ****//

//****  Mensajes automáticos (185)  ****//

/**
 * `campana`: la de siempre (su lista, «Enviar campaña», «Programar envío»). `automatico`: un «Mensaje automático», con su
 * plantilla de WhatsApp y la aprobación de otra persona, sin lista propia ni «Enviar»: solo lo usan las reglas del
 * pipeline («Mandarle un WhatsApp»), cada persona una sola vez.
 */
export const TIPOS_CAMPANA = ['campana', 'automatico'] as const;
export type TipoCampana = (typeof TIPOS_CAMPANA)[number];

export const NOMBRE_TIPO_CAMPANA: Readonly<Record<TipoCampana, string>> = {
  campana: 'Campaña',
  automatico: 'Mensaje automático',
};

/**
 * Cuánto tarda Meta en revisar una plantilla. Fuente: «Review can take up to 24 hours», guía de plantillas de WhatsApp
 * de Meta (https://developers.facebook.com/docs/whatsapp/business-management-api/message-templates/).
 */
export const ESPERA_REVISION_META = 'Meta revisa el texto antes de que pueda salir: puede tardar hasta un día.';

/** Cómo va la plantilla de un mensaje automático en Meta, para el negocio. */
export type EstadoMetaMensaje = 'esperando' | 'aprobada' | 'rechazada' | 'sin_enviar';

export function estadoMetaDePlantilla(estado: EstadoPlantilla | 'inactiva' | null | undefined): EstadoMetaMensaje {
  if (estado === 'aprobada') return 'aprobada';
  if (estado === 'en_revision') return 'esperando';
  if (estado === 'borrador' || estado === null || estado === undefined) return 'sin_enviar';
  return 'rechazada';
}

/** «Esperando a Meta», «Aprobada por Meta», «Rechazada por Meta: …», «Pausada por Meta». */
export function estadoMetaEnPalabras(estado: EstadoPlantilla | 'inactiva' | null | undefined, motivoMeta?: string | null): string {
  const motivo = (motivoMeta ?? '').trim();
  const conMotivo = (texto: string) => (motivo ? `${texto}: ${motivo}` : texto);
  switch (estado) {
    case 'aprobada':
      return 'Aprobada por Meta';
    case 'en_revision':
      return 'Esperando a Meta';
    case 'rechazada':
      return conMotivo('Rechazada por Meta');
    case 'pausada':
      return conMotivo('Pausada por Meta');
    case 'deshabilitada':
      return conMotivo('Deshabilitada por Meta');
    case 'inactiva':
      return 'Ya no está aprobada en la línea de WhatsApp';
    default:
      return 'Sin mandar a Meta';
  }
}

/** Para crear un mensaje automático desde una receta: un nombre, el texto sugerido y para qué sirve. */
export interface MensajeAutomaticoSugerido {
  /** El nombre del mensaje («Recordatorio: retomar la conversación»). */
  nombre: string;
  /** El nombre de su plantilla en Meta (minúsculas, números y guion bajo). */
  plantilla: string;
  /** El texto, con {{1}} para el primer nombre. */
  cuerpo: string;
  /** El ejemplo del {{1}} que pide Meta. */
  ejemplo: string;
  categoria: CategoriaPlantilla;
}

export interface CampanaVistaAmpliada extends CampanaVista {
  /** `automatico`: un mensaje automático (solo lo usan las reglas). Sin el campo, una campaña. */
  tipo?: TipoCampana;
  /** El segmento guardado, si la campaña usa uno en vez de un segmento del ciclo. */
  segmentoGuardado: { id: string; nombre: string } | null;
  plantilla: {
    id: string;
    nombre: string;
    categoria: CategoriaPlantilla;
    categoriaMeta: CategoriaPlantilla | null;
    estado: EstadoPlantilla;
    /** Lo que dijo Meta al rechazarla, si lo dijo. */
    motivoMeta?: string | null;
    /** Las {{n}} de la plantilla con su ejemplo (para corregirla y reenviarla). */
    ejemplos?: string[];
  } | null;
  /** Todos los que quedan fuera, por cualquier motivo. */
  excluidos: number;
  excluidosPorMotivo: ConteoMotivo[];
  exclusionEtapasPropia: boolean;
  /**
   * lo sensible del texto que sale (el de la campaña y el cuerpo de su
   * plantilla). Quien aprueba lo ve y, para aprobar, marca «Lo revisé, apruebo
   * el texto así» (`avisoRevisado: true` en `POST /api/campanas/:id/aprobar`).
   * Opcional en el tipo para no romper a quien construye vistas; el backend lo da siempre.
   */
  avisos?: AvisoContenido[];
  /** oculta de la lista (se ve con «Ver archivadas»). Opcional por compatibilidad. */
  archivada?: boolean;
  /** el envío está saliendo ahora; no se borra ni se archiva hasta detenerlo. */
  enCurso?: boolean;
  /** las etapas excluidas de esta campaña (para editarla). */
  etapasExcluidas?: string[];
  /** La fecha y hora para la que está programada y qué pasó a esa hora; `null` si no se programó. */
  programacion?: ProgramacionCampana | null;
}

//****  Envío programado  ****//

/**
 * `programada`: espera su hora (se puede cambiar o cancelar). `en_marcha`: a su hora se puso en marcha y sale sola.
 * `no_salio`: a su hora algo lo impidió (`motivo`); se puede programar de nuevo.
 */
export type EstadoProgramacion = 'programada' | 'en_marcha' | 'no_salio';

export interface ProgramacionCampana {
  /** El momento elegido (ISO). */
  para: string;
  /** Quien la programó; `null` si su cuenta ya no existe. */
  por: string | null;
  estado: EstadoProgramacion;
  /** Por qué no salió (solo con `no_salio`). */
  motivo: string | null;
}

/** `POST /api/campanas/:id/programar`: día `AAAA-MM-DD` y hora `HH:MM`, en hora de Colombia. */
export interface ProgramarCampanaEntrada {
  fecha: string;
  hora: string;
}

/** Minutos como mínimo entre ahora y la hora programada. */
export const ANTICIPACION_MINIMA_PROGRAMACION_MINUTOS = 5;
/** Días como máximo hacia adelante. */
export const DIAS_MAXIMOS_PROGRAMACION = 60;

/** Lo que acepta `POST /api/campanas` (además de lo de antes). */
export interface CrearCampanaEntrada {
  /** `automatico`: un mensaje automático (sin lista: ni `segmento` ni `segmentoGuardadoId`, y con `plantillaId`). */
  tipo?: TipoCampana;
  nombre: string;
  mensaje: string;
  /** Uno de los cinco segmentos del ciclo… */
  segmento?: string;
  /** …o un segmento guardado. */
  segmentoGuardadoId?: string;
  /** Plantilla aprobada por Meta. Con ella, el mensaje es su cuerpo. */
  plantillaId?: string;
  /** Si se da, la campaña excluye exactamente estas etapas. */
  etapasExcluidas?: string[];
}
