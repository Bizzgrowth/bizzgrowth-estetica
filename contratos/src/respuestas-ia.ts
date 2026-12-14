import type { EstadoSincronizacionVista } from './conversaciones';
import type { CodigoPermiso } from './permisos';

/**
 * Respuestas de la IA y correcciones ( de la del
 * [ENT l.696–714]).
 *
 * Contrato de `/api/respuestas-ia/**` entre el backend
 * (`backend/src/modulos/agente/`) y el panel
 * (`frontend-crm/src/app/paginas/panel/respuestas-ia/`). Tabla en
 * `backend/sql/034_correcciones_agente.sql`; permisos en la 074.
 *
 * **Nada de la conversación se copia al CRM.** La pregunta del cliente y
 * la respuesta del agente se leen de Chatwoot cada vez que se abre la vista;
 * en la base solo quedan los ids de Chatwoot, la categoría, el comentario de
 * quien marca y quién y cuándo.
 */

//****  Permisos  ****//

/**
 * (migración 074):
 *
 * - En el panel, «Qué hizo la IA» (`/api/respuestas-ia/**`: ver, buscar,
 *   marcar, la cola de correcciones, atenderlas y el informe) es parte del
 *   módulo «Inteligencia artificial»: todo con `PERMISO_IA_GESTIONAR`
 *   (`permisos.ts`), sin permisos por sección.
 * - Dentro de Chatwoot (Dashboard App «Respuestas de la IA»,
 *   `/api/respuestas-ia/chatwoot`), ver las respuestas de la conversación y
 *   marcar una para corregir es atención, no configuración: va con el permiso
 *   con el que se atienden conversaciones, `conversacion:leer` (módulo «Bandeja
 *   de Chatwoot»; los roles que lo dan, en `MATRIZ_ROLES`).
 */
export const PERMISO_RESPUESTAS_IA_CHATWOOT = 'conversacion:leer' as const satisfies CodigoPermiso;

//****  Categorías  ****//

/** Las de y «falta información», el caso de («No, yo no tengo toxic…», [ENT l.703–704]). */
export const CATEGORIAS_CORRECCION_IA = [
  'falta_informacion',
  'alucinacion',
  'precio_revelado',
  'tono',
  'especializado_sin_escalar',
  'otro',
] as const;
export type CategoriaCorreccionIa = (typeof CATEGORIAS_CORRECCION_IA)[number];

export const NOMBRE_CATEGORIA_CORRECCION_IA: Readonly<Record<CategoriaCorreccionIa, string>> = {
  falta_informacion: 'Le faltó información',
  alucinacion: 'Inventó algo',
  precio_revelado: 'Dio un precio',
  tono: 'Tono',
  especializado_sin_escalar: 'Tema especializado sin pasar a persona',
  otro: 'Otro',
};

//****  Filtros  ****//

/** Marca: todas las respuestas, solo las que no tienen marca, las marcadas o las marcadas sin atender. */
export const FILTROS_MARCA_RESPUESTA_IA = ['todas', 'sin_marcar', 'marcadas', 'pendientes'] as const;
export type FiltroMarcaRespuestaIa = (typeof FILTROS_MARCA_RESPUESTA_IA)[number];

/** Persona: todas, las conversaciones que la IA ya pasó a una persona, o las que solo atendió la IA. */
export const FILTROS_PERSONA_RESPUESTA_IA = ['todas', 'con_persona', 'solo_ia'] as const;
export type FiltroPersonaRespuestaIa = (typeof FILTROS_PERSONA_RESPUESTA_IA)[number];

export const ESTADOS_CORRECCION_IA = ['pendientes', 'atendidas', 'todas'] as const;
export type EstadoCorreccionIa = (typeof ESTADOS_CORRECCION_IA)[number];

/**
 * Búsqueda por cliente (31B «por cliente (nombre o
 * teléfono)»): un teléfono se busca exacto, normalizado como lo guarda el CRM;
 * un nombre, por un trozo sin tildes ni mayúsculas.
 */
export const TIPOS_BUSQUEDA_CLIENTE_IA = ['telefono', 'nombre'] as const;
export type TipoBusquedaClienteIa = (typeof TIPOS_BUSQUEDA_CLIENTE_IA)[number];
/** Letras mínimas de un trozo de nombre (con menos, casi todo coincide). */
export const LARGO_NOMBRE_BUSQUEDA_IA_MIN = 3;
export const LARGO_BUSQUEDA_CLIENTE_IA_MAX = 80;
/** Leads y clientes (de cada tabla, los más recientes) entre los que se busca un nombre. */
export const PERSONAS_BUSQUEDA_IA_MAX = 5000;

/** Rango por defecto de la vista: los últimos 7 días de Bogotá, contando hoy. */
export const DIAS_RESPUESTAS_IA_POR_DEFECTO = 7;
/** Rango máximo, para no leer media Chatwoot en una petición. */
export const DIAS_RESPUESTAS_IA_MAXIMOS = 90;
export const LARGO_COMENTARIO_CORRECCION_MIN = 3;
export const LARGO_COMENTARIO_CORRECCION_MAX = 1000;

//****  Vistas  ****//

export interface MarcaRespuestaIaVista {
  id: string;
  categoria: CategoriaCorreccionIa;
  /** Qué debía decir el agente, escrito por quien marca. */
  comentario: string;
  /** Nombre de quien marcó (o `null` si su usuario ya no existe). */
  marcadaPor: string | null;
  marcadaEn: string;
  atendidaPor: string | null;
  atendidaEn: string | null;
}

/** Una respuesta del agent bot: una tanda de mensajes públicos seguidos suyos. */
export interface RespuestaIaVista {
  /** `display_id` de Chatwoot (el número de la URL de la conversación). */
  conversacion: number;
  bandejaId: number;
  bandeja: string;
  /** Primer mensaje de la respuesta (`messages.id` de Chatwoot): la clave de la marca. */
  mensajeId: number;
  respondidaEn: string;
  /** Lo que escribió el cliente desde la última vez que alguien le contestó. Vacío si el agente habló primero. */
  pregunta: string;
  respuesta: string;
  /** Notas de voz, imágenes u otros adjuntos de la respuesta. */
  adjuntos: number;
  /** Notas privadas que dejó el agente para el equipo en ese tramo (el «por qué»). */
  notas: string[];
  /** La conversación ya la tiene una persona (abierta en Chatwoot, o una persona del equipo ya escribió). */
  conPersona: boolean;
  marca: MarcaRespuestaIaVista | null;
}

export interface PaginaRespuestasIa {
  items: RespuestaIaVista[];
  desde: string;
  hasta: string;
  /** Para pedir la página siguiente (`?cursor=`), o `null` si no hay más. */
  siguiente: string | null;
  /** Conversaciones del rango (con filtros) que tienen respuestas del agente. */
  conversacionesEnRango: number;
  /** Conversaciones leídas de Chatwoot en esta página. */
  conversacionesLeidas: number;
  /** Conversaciones de esta página que Chatwoot no devolvió (se reintenta al recargar). */
  conversacionesConError: number;
  sincronizacion: EstadoSincronizacionVista;
  /** Solo en `POST /respuestas-ia/busqueda`: qué se buscó (el tipo, nunca el término) y qué salió. */
  busqueda?: BusquedaClienteIaVista;
}

/**
 * Resultado de la búsqueda por cliente. El término no vuelve ni
 * se guarda: solo el tipo.
 */
export interface BusquedaClienteIaVista {
  tipo: TipoBusquedaClienteIa;
  /** Conversaciones de esa persona que lee el CRM, con o sin respuestas en el rango. */
  conversaciones: number;
  /**
   * Por nombre: se buscó solo entre los leads y clientes más recientes
   * (`PERSONAS_BUSQUEDA_IA_MAX` de cada uno) porque el nombre está cifrado y
   * hay que abrirlo para comparar. Por teléfono, siempre `false`.
   */
  truncada: boolean;
}

/** Cuerpo de `POST /respuestas-ia/busqueda`: los filtros de la lista más el cliente, fuera de la URL. */
export interface BuscarRespuestasIaEntrada {
  cliente: string;
  desde?: string;
  hasta?: string;
  bandeja?: number | null;
  conversacion?: number | null;
  persona?: FiltroPersonaRespuestaIa;
  marca?: FiltroMarcaRespuestaIa;
  cursor?: string | null;
}

//**** Informe mensual de correcciones (escenario 2) ****//

/** Rango por defecto del informe: los últimos 6 meses de Bogotá, contando el actual. */
export const MESES_INFORME_IA_POR_DEFECTO = 6;
export const MESES_INFORME_IA_MAXIMOS = 24;

/**
 * Conteos de un grupo del informe. El mes es el de la **marca** en Bogotá
 * (`marcada_en`; volver a marcar la mueve al mes nuevo). Los tiempos son
 * minutos enteros desde la marca hasta darla por atendida, solo de las atendidas.
 */
export interface ConteoCorreccionesIa {
  marcadas: number;
  atendidas: number;
  /** Marcadas que siguen sin atender hoy. */
  pendientes: number;
  /** Percentil 50 (rango más cercano, el mismo cálculo de los indicadores). `null` sin atendidas. */
  minutosHastaAtenderMediana: number | null;
  minutosHastaAtenderPromedio: number | null;
}

/** Una fila del informe: un mes, una bandeja (canal) y una categoría. Solo las que tienen marcas. */
export interface FilaInformeCorreccionesIa extends ConteoCorreccionesIa {
  /** AAAA-MM de Bogotá. */
  mes: string;
  bandejaId: number | null;
  bandeja: string;
  categoria: CategoriaCorreccionIa;
}

export interface InformeCorreccionesIa {
  /** AAAA-MM. */
  desde: string;
  hasta: string;
  /** Todos los meses del rango, en orden. */
  meses: string[];
  bandeja: number | null;
  filas: FilaInformeCorreccionesIa[];
  /** Un total por mes del rango, también los que no tienen marcas. */
  porMes: (ConteoCorreccionesIa & { mes: string })[];
  /** Un total por categoría, también las que no tienen marcas, en el orden de la lista. */
  porCategoria: (ConteoCorreccionesIa & { categoria: CategoriaCorreccionIa })[];
  total: ConteoCorreccionesIa;
}

/** El informe en CSV: sin textos de la conversación, comentarios, nombres ni ids de conversación. */
export interface InformeCorreccionesIaCsv {
  nombre: string;
  csv: string;
}

export interface RespuestasConversacionIa {
  conversacion: number;
  items: RespuestaIaVista[];
  cuentaChatwoot: string | null;
}

/**
 * Vista de la Dashboard App «Respuestas de la IA»: la de la conversación
 * del panel más si quien mira puede marcar. Dentro del iframe no se carga
 * `/sesion/yo`, así que el permiso lo dice el servidor.
 */
export interface RespuestasIaChatwoot extends RespuestasConversacionIa {
  /** Quien mira tiene `PERMISO_RESPUESTAS_IA_CHATWOOT` (`conversacion:leer`), el mismo con el que ve la vista. */
  puedeMarcar: boolean;
}

export interface MarcarRespuestaIaEntrada {
  conversacion: number;
  categoria: CategoriaCorreccionIa;
  comentario: string;
}

export interface CorreccionIaVista extends MarcaRespuestaIaVista {
  conversacion: number;
  mensajeId: number;
  bandejaId: number | null;
  bandeja: string | null;
  respondidaEn: string;
}

export interface ListaCorreccionesIa {
  items: CorreccionIaVista[];
  /** Total de la cola sin atender, para el contador. */
  pendientes: number;
  cuentaChatwoot: string | null;
}
