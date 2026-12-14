/**
 * E-P3X ·: lista de exclusión «ya gestionado».
 *
 * Lo que comparten la API (`backend/src/modulos/ya-gestionado/`) y el panel
 * (pestaña «Ya gestionados» de Campañas). La tabla es la 046.
 */

/**
 * Interruptor del marcado automático y del uso en las campañas de P5. Vacío o
 * `apagado` (por defecto): no se marca a nadie solo y ninguna audiencia
 * cambia. Marcar a mano, revertir y exportar funcionan igual.
 */
export const INTERRUPTOR_EXCLUSION_YA_GESTIONADO = 'CRM_EXCLUSION_YA_GESTIONADO';

export const ORIGENES_YA_GESTIONADO = ['automatico', 'manual'] as const;
export type OrigenYaGestionado = (typeof ORIGENES_YA_GESTIONADO)[number];

export const ESTADOS_YA_GESTIONADO = ['vigente', 'revertida'] as const;
export type EstadoYaGestionado = (typeof ESTADOS_YA_GESTIONADO)[number];

/** Qué originó la inclusión: la primera respuesta de una persona del equipo (automático) o una marca a mano. */
export type EventoYaGestionado = 'primera_respuesta' | 'marca_manual';

export type TipoPersonaYaGestionado = 'lead' | 'cliente';

/** Justificación de una marca a mano o de una reversión: de 5 a 300 caracteres (como «levantar una baja»). */
export const JUSTIFICACION_YA_GESTIONADO = { minimo: 5, maximo: 300 } as const;

/** Estado del interruptor tal como lo lee el servidor. `desconocido` (un valor mal escrito) cuenta como apagado. */
export type EstadoInterruptorYaGestionado = 'encendido' | 'apagado' | 'desconocido';

/** Una inclusión en la lista. Sin teléfono ni correo: solo el primer nombre. */
export interface MarcaYaGestionado {
  id: string;
  tipo: TipoPersonaYaGestionado;
  personaId: string;
  /** Solo el primer nombre (null si no se puede leer o es de demostración). */
  nombre: string | null;
  origen: OrigenYaGestionado;
  evento: EventoYaGestionado;
  /** Fecha del evento que la originó (ISO 8601). */
  eventoEn: string;
  estado: EstadoYaGestionado;
  /** Por qué se marcó a mano; null si fue automática. */
  justificacion: string | null;
  /** Quién la marcó; null si fue el trabajo automático. */
  marcadaPor: string | null;
  marcadaEn: string;
  revertida: { en: string; por: string | null; justificacion: string } | null;
}

/** Una exportación registrada (quién, cuándo, qué lista, cuántas filas y el SHA-256). */
export interface ExportacionRegistradaYaGestionado {
  id: string;
  lista: 'ya_gestionado';
  filas: number;
  omitidas: number;
  sha256: string;
  por: string | null;
  en: string;
}

/** `GET /api/exclusiones/ya-gestionado`. */
export interface VistaYaGestionado {
  interruptor: EstadoInterruptorYaGestionado;
  /** Variable del interruptor, para que el panel la nombre. */
  variable: typeof INTERRUPTOR_EXCLUSION_YA_GESTIONADO;
  vigentes: number;
  revertidas: number;
  items: MarcaYaGestionado[];
  siguienteCursor: string | null;
  /** Las últimas exportaciones de la cuenta, la más reciente primero. */
  exportaciones: ExportacionRegistradaYaGestionado[];
}

/** `GET /api/exclusiones/ya-gestionado/candidatos?telefono=`: leads y clientes de la cuenta con ese teléfono. */
export interface CandidatoYaGestionado {
  tipo: TipoPersonaYaGestionado;
  id: string;
  nombre: string | null;
  /** Ya tiene una inclusión vigente. */
  vigente: boolean;
}

/** `POST /api/exclusiones/ya-gestionado/marcar`. */
export interface MarcarYaGestionadoEntrada {
  tipo: TipoPersonaYaGestionado;
  id: string;
  justificacion: string;
}

/** Una columna del archivo exportado. */
export interface CampoExportacionYaGestionado {
  campo: string;
  descripcion: string;
}

/** `POST /api/exclusiones/ya-gestionado/exportar`: el archivo tal cual y su SHA-256. */
export interface ExportacionYaGestionado {
  exportacionId: string;
  lista: 'ya_gestionado';
  nombre: string;
  tipoContenido: string;
  /** El archivo tal cual: el SHA-256 es de estos bytes (UTF-8). */
  contenido: string;
  sha256: string;
  bytes: number;
  filas: number;
  omitidas: number;
  avisos: string[];
  esquema: CampoExportacionYaGestionado[];
  generadoEn: string;
}
