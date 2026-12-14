/**
 * (lista única fila 30, E2-45: «visibilidad de lo que hace la IA y por qué un chat no se asigna»).
 * Supervisión › «Chats sin persona y por qué»: las conversaciones abiertas o con la IA que no tienen a una persona del
 * equipo, cada una con el motivo que el CRM sabe explicar. Sin nombres, teléfonos ni mensajes: solo el número de la
 * conversación, la línea, el motivo y desde cuándo escribió el cliente.
 *
 * Contrato entre `backend/src/modulos/supervision/sin-asignar.ts` (`GET /api/ejecutivo/sin-asignar`, `panel:ejecutivo`)
 * y `frontend-crm/src/app/paginas/panel/ejecutivo/sin-asignar.component.ts`.
 */

export const MOTIVOS_SIN_ASIGNAR = ['con_ia', 'linea_sin_personas', 'linea_no_reparte', 'nadie_conectado', 'por_repartir'] as const;
export type MotivoSinAsignar = (typeof MOTIVOS_SIN_ASIGNAR)[number];

/** Qué quiere decir cada motivo, en palabras del negocio. */
export const TEXTO_MOTIVO_SIN_ASIGNAR: Readonly<Record<MotivoSinAsignar, string>> = {
  con_ia: 'La atiende la IA. Pasa a una persona cuando la IA la traspasa o alguien la toma.',
  linea_sin_personas: 'Nadie del equipo está en esta línea de Chatwoot, así que no se le puede asignar a nadie.',
  linea_no_reparte: 'Esta línea no reparte sola las conversaciones: alguien del equipo tiene que tomarla.',
  nadie_conectado: 'Hay personas en la línea, pero ninguna está conectada en Chatwoot en este momento.',
  por_repartir: 'Debería repartirse sola en unos minutos. Si no, alguien del equipo puede tomarla.',
};

/** El motivo en dos o tres palabras, para la tabla. */
export const ETIQUETA_MOTIVO_SIN_ASIGNAR: Readonly<Record<MotivoSinAsignar, string>> = {
  con_ia: 'Con la IA',
  linea_sin_personas: 'Línea sin personas',
  linea_no_reparte: 'La línea no reparte sola',
  nadie_conectado: 'Nadie conectado',
  por_repartir: 'Por repartir',
};

/** Como mucho, las conversaciones que se listan (las que más esperan primero). */
export const SIN_ASIGNAR_MAX = 50;

export interface ConversacionSinAsignar {
  /** El número de la conversación en Chatwoot. */
  conversacionId: number;
  lineaId: number;
  linea: string;
  motivo: MotivoSinAsignar;
  /** El último mensaje del cliente (ISO), si escribió. */
  ultimoMensajeCliente: string | null;
}

export interface SinAsignarVista {
  /** `false`: el CRM no está leyendo Chatwoot ahora, y no se puede decir nada. */
  disponible: boolean;
  /** no disponible porque la lectura está arrancando (primera pasada): se dice en neutro, no en alarma. */
  conectando?: boolean;
  /** Algo que no se pudo leer (p. ej. quién está en cada línea): los motivos pueden ser menos precisos. */
  aviso: string | null;
  total: number;
  /** Cuántas hay por motivo (solo los que tienen alguna). */
  porMotivo: { motivo: MotivoSinAsignar; texto: string; cantidad: number }[];
  conversaciones: ConversacionSinAsignar[];
  calculadoEn: string;
}
