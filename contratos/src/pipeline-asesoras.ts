import type { LineaConversacion } from './conversaciones';
import type { NivelLead } from './modelo';
import type { CodigoPermiso } from './permisos';

/**
 * Pipeline de las asesoras (opciones 1, 4 y 5).
 *
 * Contrato de `/api/pipeline-asesoras/**` entre el backend
 * (`backend/src/modulos/pipeline-asesoras/`) y el panel
 * (`frontend-crm/src/app/paginas/pipeline-asesoras/`, `…/chatwoot-pipeline/` y
 * `…/pipeline-asesoras/configuracion/`). Tablas y semilla en `backend/sql/029_pipeline_asesoras.sql`;
 * equipos, acceso por equipo y acciones de etapa en `032_equipos_y_acciones_pipeline.sql`
 * (CIERRE).
 */

//****  Permisos  ****//

/**
 * Los permisos del pipeline (029). Aquí viven sus códigos; la matriz por rol, en
 * `MATRIZ_ROLES` (`permisos.ts`) y la 080. Dos módulos: «Pipeline»
 * (`pipeline:leer`: verlo y mover a una persona de etapa) y «Configuración del
 * pipeline» (`pipeline:administrar`: pipelines, etapas, equipos y acciones).
 */
export const PERMISOS_PIPELINE = ['pipeline:leer', 'pipeline:administrar'] as const;
export type CodigoPermisoPipeline = (typeof PERMISOS_PIPELINE)[number];

/**
 * Los mismos códigos, tipados para `@Permiso()` y `SesionService.puede()`.
 *
 * `CodigoPermiso` sale del catálogo `PERMISOS` de `permisos.ts`, que este
 * frente no edita. Hasta que el catálogo los incluya (sustitución S-1 del
 * frente `...PERMISOS_PIPELINE` en `PERMISOS` y en `RolAdmin`), la
 * conversión es necesaria para compilar, la guardia los concede por la matriz
 * de la 029 y `/sesion/yo` no los anuncia, así que el panel no enseña nada
 * del pipeline (falla cerrado). Con S-1 aplicada, la conversión no cambia nada.
 */
export const PERMISO_PIPELINE: Readonly<Record<'leer' | 'administrar', CodigoPermiso>> = {
  leer: 'pipeline:leer' satisfies CodigoPermisoPipeline as string as CodigoPermiso,
  administrar: 'pipeline:administrar' satisfies CodigoPermisoPipeline as string as CodigoPermiso,
};

//**** Equipos y tipos de persona ****//

export const EQUIPOS_PIPELINE = ['contact_center', 'recepcion', 'aplicaciones', 'marketing'] as const;
export type EquipoPipeline = (typeof EQUIPOS_PIPELINE)[number];

export const NOMBRE_EQUIPO_PIPELINE: Readonly<Record<EquipoPipeline, string>> = {
  contact_center: 'Contact center',
  recepcion: 'Recepción',
  aplicaciones: 'Aplicaciones',
  marketing: 'Marketing',
};

export const TIPOS_PERSONA_PIPELINE = ['lead', 'cliente'] as const;
export type TipoPersonaPipeline = (typeof TIPOS_PERSONA_PIPELINE)[number];

/** Tarjetas por columna como máximo en el tablero (hay unos 100 leads; el total sí se informa). */
export const LIMITE_TABLERO_POR_DEFECTO = 50;
export const LIMITE_TABLERO_MAXIMO = 200;
/**
 * tarjetas por columna que pide el tablero del panel, y las que suma cada «Ver más». Con 12 etapas
 * y 50 por columna el tablero pintaba 600 tarjetas, cada una con su selector «Mover a…» (27.838 nodos y una tarea de
 * 279 ms con 12.000 leads sembrados); con 20, 240. El resto se ve con «Ver más», columna a columna. El menú del
 * pipeline en Chatwoot sigue con {@link LIMITE_TABLERO_POR_DEFECTO}.
 */
export const TARJETAS_POR_COLUMNA_PANEL = 20;

/**
 * (094): si la etapa cierra el lead. `null`, la etapa no cierra (sigue
 * en curso); `ganado`, llegar aquí es una venta lograda; `perdido`, una venta
 * perdida. Un lead en una etapa que cierra deja de ser activo
 * (`backend/src/modulos/crm/lead-activo.ts`); se edita en la configuración del
 * pipeline, nunca por el nombre de la etapa.
 */
export const RESULTADOS_ETAPA = ['ganado', 'perdido'] as const;
export type ResultadoEtapa = (typeof RESULTADOS_ETAPA)[number];

//****  Vistas  ****//

export interface EtapaPipelineVista {
  id: string;
  nombre: string;
  orden: number;
  /** `#rrggbb`. */
  color: string;
  /** Etapa sin confirmar por el negocio: se marca «provisional». */
  provisional: boolean;
  /** si cierra el lead (`null`: no cierra). */
  resultado: ResultadoEtapa | null;
}

export interface PipelineVista {
  id: string;
  nombre: string;
  descripcion: string | null;
  equipo: EquipoPipeline;
  tipoPersona: TipoPersonaPipeline;
  activo: boolean;
  orden: number;
  /** En su orden. */
  etapas: EtapaPipelineVista[];
}

export interface TarjetaPipeline {
  tipo: TipoPersonaPipeline;
  id: string;
  nombre: string;
  /** Solo leads, con `lead:leer` y score calculado; si no, `null`. */
  temperatura: NivelLead | null;
  /** Desde cuándo está en esta etapa (ISO). */
  desde: string;
  /** Días completos en la etapa. */
  diasEnEtapa: number;
  /** Ruta del panel con la ficha de la persona. */
  rutaCrm: string;
  /**
   * PIPELINE-AUTO: la colocó el motor automático (no una
   * persona). Solo aparece en ese caso; sin el campo, la movió una persona.
   */
  automatica?: true;
  /**
   * Las líneas de WhatsApp por las que escribió, la de su última conversación primero (de la lectura de Chatwoot, sin
   * pedir nada por persona). Sin el campo o vacío: ninguna conversación en las líneas que lee el CRM.
   */
  lineas?: LineaConversacion[];
}

/**
 * PIPELINE-AUTO («Sí, que el agente lo
 * publique»): el paso de la agenda que el agente de IA escribe en el atributo
 * `paso_agenda` de la conversación de Chatwoot y que el pipeline automático lee.
 * En el orden del embudo; el agente publica el más avanzado al que llegó la
 * conversación (nunca retrocede).
 *
 * - `interes`: quiere agendar o pregunta por un tratamiento, sin día ni hora.
 * - `dia_hora`: ya dio o eligió día y hora.
 * - `datos`: la agenda se completó o pasó al equipo con la hora; faltan sus datos.
 * - `pago`: está en el paso del pago o del abono.
 * - `cita`: la agenda de la IA le apartó un cupo. Pedir reprogramar o cancelar una cita que ya tiene no cuenta
 * (auditoría PIPELINE-AUTO).
 */
export const PASOS_AGENDA = ['interes', 'dia_hora', 'datos', 'pago', 'cita'] as const;
export type PasoAgenda = (typeof PASOS_AGENDA)[number];
/** La clave del atributo de conversación en Chatwoot (lo define `ops/compose/prod/configurar-chatwoot.sh`). */
export const ATRIBUTO_PASO_AGENDA = 'paso_agenda';

export interface ColumnaTablero {
  etapa: EtapaPipelineVista;
  /** Personas en la etapa; puede ser mayor que `personas.length` (límite por columna). */
  total: number;
  /** Las que llevan más tiempo en la etapa primero. */
  personas: TarjetaPipeline[];
}

/**
 * `GET /api/pipeline-asesoras/pipelines/:id/etapas/:etapaId/personas?desde=N&limite=M` («Ver más» de una
 * columna): las personas de la etapa en el orden del tablero (las que llevan más tiempo primero), saltando las `desde`
 * primeras. Si alguien se movió entretanto, puede repetirse o faltar una: el panel no repite tarjetas (por id).
 */
export interface PaginaColumnaTablero {
  etapaId: string;
  total: number;
  desde: number;
  personas: TarjetaPipeline[];
}

export interface TableroPipeline {
  pipeline: PipelineVista;
  limitePorColumna: number;
  columnas: ColumnaTablero[];
  /**
   * Las líneas de WhatsApp que lee el CRM, para el filtro «Línea» del tablero (`?linea=<id>` en el tablero y en «Ver
   * más»: las columnas, sus totales y sus tarjetas cuentan solo a quien escribió por esa línea). Opcional.
   */
  lineas?: LineaConversacion[];
  /** La línea por la que se filtró, si se pidió una. */
  linea?: number | null;
}

/**
 * Lo que devuelve un movimiento. `cambio: false`: ya estaba en esa etapa (no
 * deja historial). `pipelineAnteriorId`: si la persona estaba en OTRO pipeline,
 * el movimiento la trasladó y salió de ese (v-07); si no, `null`.
 */
export interface ResultadoMovimiento {
  pipelineId: string;
  etapaId: string;
  cambio: boolean;
  desde: string;
  pipelineAnteriorId: string | null;
}

/**
 * El único pipeline en el que está una persona (v-07, migración 030: a lo sumo
 * una posición por persona en la cuenta).
 */
export interface PosicionActual {
  /** Puede estar desactivado: la persona sigue ahí hasta que la lleven a otro. */
  pipeline: PipelineVista;
  etapaId: string;
  /** Desde cuándo está en esa etapa (ISO). */
  desde: string;
}

/** `GET /api/pipeline-asesoras/chatwoot?conversacion=<n>` (Dashboard App «Pipeline asesoras»). */
export interface PipelineChatwootVista {
  conversacionId: number;
  /** `null`: el contacto no tiene ficha en el CRM (ni lead ni cliente). */
  persona: { tipo: TipoPersonaPipeline; nombre: string; rutaCrm: string } | null;
  /** Dónde está la persona; `null`: «sin pipeline». */
  actual: PosicionActual | null;
  /**
   * Pipelines activos del tipo de la persona, en su orden: se la puede llevar a
   * una etapa de cualquiera. Llevarla a otro pipeline la saca del actual.
   */
  pipelines: PipelineVista[];
  /**
   * Quien mira puede mover: tiene el módulo Pipeline (`pipeline:leer`, la
   * misma regla que la guardia) y la persona no está en un pipeline de otro
   * equipo. Lo dice el backend porque dentro del iframe el panel no carga
   * `/sesion/yo`, como `acciones` en la Ficha CRM.
   */
  puedeMover: boolean;
  /**
   * La persona está en un pipeline de un equipo al que quien mira no
   * pertenece: `actual` va en `null`, no se dice cuál y no se la
   * puede mover. Solo aparece cuando es `true`.
   */
  pipelineDeOtroEquipo?: true;
}

//****  Entradas  ****//

export interface CrearPipelineEntrada {
  nombre: string;
  descripcion?: string | null;
  equipo: EquipoPipeline;
  tipoPersona: TipoPersonaPipeline;
  /**
   * Opcional: las etapas con las que nace, en su orden (entre 1 y 20, sin
   * nombres repetidos sin importar mayúsculas). El pipeline y sus etapas se
   * crean en una sola transacción: si una falla, no se crea nada. Sin el
   * campo, el pipeline nace vacío y las etapas se añaden después.
   */
  etapas?: CrearEtapaEntrada[];
}

/** `tipoPersona` no se cambia: las posiciones dependen de él. */
export interface EditarPipelineEntrada {
  nombre?: string;
  descripcion?: string | null;
  equipo?: EquipoPipeline;
  activo?: boolean;
  orden?: number;
}

//**** Eliminar un pipeline ****//

/**
 * Por qué no se puede eliminar un pipeline:
 * - `pipeline_automatico`: tiene etapas con reglas del pipeline automático (`pipeline_etapa_auto`
 *   distinta de `manual`); es el estandarizado del que dependen el motor y el alta desde Chatwoot.
 * - `acciones_meta`: alguna etapa tiene activa una acción que pone `cita-agendada` en Chatwoot, la
 *   etiqueta que dispara el envío a Meta. Se desactiva antes.
 * - `sin_destino`: tiene personas y no hay otro pipeline activo de su tipo, con etapas, al que pasarlas.
 */
export const BLOQUEOS_ELIMINAR_PIPELINE = ['pipeline_automatico', 'acciones_meta', 'sin_destino'] as const;
export type BloqueoEliminarPipeline = (typeof BLOQUEOS_ELIMINAR_PIPELINE)[number];

/**
 * `GET /api/pipeline-asesoras/pipelines/:id/eliminacion` (`pipeline:administrar`): lo que pasaría al
 * eliminarlo, para la confirmación del panel. Las cuentas las hace el backend.
 */
export interface EliminacionPipelineVista {
  pipelineId: string;
  nombre: string;
  tipoPersona: TipoPersonaPipeline;
  etapas: number;
  personas: number;
  /** `null`: se puede eliminar (con destino si tiene personas). */
  bloqueo: { motivo: BloqueoEliminarPipeline; mensaje: string } | null;
  /** Pipelines activos del mismo tipo de persona, con etapas, a los que pueden pasar sus personas. */
  destinos: PipelineVista[];
}

/**
 * `DELETE /api/pipeline-asesoras/pipelines/:id?confirmacion=<nombre>&destino=<etapa>`. `confirmacion`
 * es el nombre del pipeline escrito por quien elimina; `destino`, la etapa de otro pipeline a la que
 * pasan sus personas (obligatoria si tiene personas).
 */
export interface PipelineEliminadoVista {
  pipelineId: string;
  nombre: string;
  etapas: number;
  personasMovidas: number;
  destino: { pipelineId: string; pipelineNombre: string; etapaId: string; etapaNombre: string } | null;
}

export interface CrearEtapaEntrada {
  nombre: string;
  color?: string;
  provisional?: boolean;
  /** ausente o `null`, la etapa no cierra el lead. */
  resultado?: ResultadoEtapa | null;
}

export interface EditarEtapaEntrada {
  nombre?: string;
  color?: string;
  provisional?: boolean;
  resultado?: ResultadoEtapa | null;
}

/** Orden nuevo de TODAS las etapas del pipeline, por id. */
export interface OrdenEtapasEntrada {
  etapas: string[];
}

/**
 * Mover desde el tablero del panel. `desdeEtapaId` (opcional) es la etapa que
 * veía quien mueve; si ya no es la actual, 409 y no se mueve. Si la persona
 * está en otro pipeline, moverla a este la traslada (v-07).
 */
export interface MoverPersonaEntrada {
  persona: { tipo: TipoPersonaPipeline; id: string };
  etapaId: string;
  desdeEtapaId?: string | null;
}

/**
 * Mover desde Chatwoot. La persona NO va en el cuerpo: la resuelve el servidor
 * a partir de la conversación, consultando a Chatwoot. `desdeEtapaId`: la etapa
 * en la que se la veía, en el pipeline que sea, o `null` si estaba «sin
 * pipeline». Si `pipelineId` no es el suyo, la traslada (v-07).
 */
export interface MoverChatwootEntrada {
  conversacion: number;
  pipelineId: string;
  etapaId: string;
  desdeEtapaId?: string | null;
}

//*******************************************************************//
//**** Equipos y visibilidad por equipo (CIERRE, 032) ****//
//*******************************************************************//

/**
 * qué tipo de persona trabaja cada área. Contact center, leads (no
 * clientes); recepción y aplicaciones, clientes; marketing, los dos. Vale
 * para el área de un pipeline (`pipelines.equipo`) y para dar a un equipo
 * acceso a un pipeline. La base lo comprueba igual (032).
 */
export function areaAdmiteTipo(area: EquipoPipeline, tipo: TipoPersonaPipeline): boolean {
  if (area === 'contact_center') return tipo === 'lead';
  if (area === 'recepcion' || area === 'aplicaciones') return tipo === 'cliente';
  return true;
}

export interface MiembroEquipoVista {
  usuarioId: string;
  nombre: string;
}

/** Un equipo del CRM (no de Chatwoot). Se desactiva, no se borra. */
export interface EquipoVista {
  id: string;
  nombre: string;
  area: EquipoPipeline;
  activo: boolean;
  /** Por nombre. */
  miembros: MiembroEquipoVista[];
}

/** Persona usuaria activa de la cuenta que se puede poner en un equipo. */
export interface CandidatoEquipoVista {
  usuarioId: string;
  nombre: string;
}

export interface CrearEquipoEntrada {
  nombre: string;
  area: EquipoPipeline;
}

/** El área no se cambia: el acceso a los pipelines depende de ella. */
export interface EditarEquipoEntrada {
  nombre?: string;
  activo?: boolean;
}

/** `PUT …/equipos/:id/miembros`: la lista completa de personas del equipo. */
export interface MiembrosEquipoEntrada {
  usuarios: string[];
}

/** Qué equipos tienen acceso a cada pipeline. `equipos` vacío: lo ve todo el que tiene `pipeline:leer`. */
export interface AccesoPipelineVista {
  pipelineId: string;
  equipos: string[];
}

/** `PUT …/pipelines/:id/equipos`: la lista completa de equipos con acceso. */
export interface AccesoPipelineEntrada {
  equipos: string[];
}

//*********************************************************************//
//**** Acciones al cambiar de etapa (opción 5, apagadas) ****//
//*********************************************************************//

/**
 * Interruptor de entorno del CRM. Solo `encendido` encola y ejecuta (vacío o
 * `apagado`, no), como `CRM_ETIQUETAS_TEMPERATURA`. Va apagado hasta.
 */
export const INTERRUPTOR_ACCIONES_PIPELINE = 'CRM_PIPELINE_ACCIONES';

/**
 * `meta_pagina`: «Enviar a Meta (agendó asesoría)». Al
 * entrar alguien a la etapa, el CRM encola el aviso a la página del negocio
 * (la misma cola y la misma marca anti-duplicados que la etiqueta
 * `cita-agendada`). No lleva etiqueta ni URL.
 *
 * `marcar_cliente`: «Marcar como cliente». Al entrar
 * alguien a la etapa, el CRM lo pasa a «Clientes» con los datos que ya tiene (crea o
 * une, sin duplicar; `clientes-carga.ts`). No lleva etiqueta ni URL.
 */
export const TIPOS_ACCION_ETAPA = ['etiqueta_chatwoot', 'webhook', 'meta_pagina', 'marcar_cliente'] as const;
export type TipoAccionEtapa = (typeof TIPOS_ACCION_ETAPA)[number];

export const NOMBRE_TIPO_ACCION: Readonly<Record<TipoAccionEtapa, string>> = {
  etiqueta_chatwoot: 'Poner etiqueta en la conversación de Chatwoot',
  webhook: 'Avisar a otro sistema (dirección https)',
  meta_pagina: 'Enviar a Meta (agendó asesoría)',
  marcar_cliente: 'Marcar como cliente',
};

/** La explicación del tipo `meta_pagina` en el panel, en lenguaje simple. */
export const AYUDA_ACCION_META_PAGINA =
  'Avisa a la página del negocio que esta persona agendó asesoría, para medir los anuncios. Sale una sola vez por persona y día, y solo con «Envío a Meta» encendido.';

export const ESTADOS_ACCION_PENDIENTE = ['pendiente', 'hecha', 'fallida', 'omitida'] as const;
export type EstadoAccionPendiente = (typeof ESTADOS_ACCION_PENDIENTE)[number];

/** Acciones activas por etapa, como máximo. */
export const ACCIONES_POR_ETAPA_MAX = 5;

export interface AccionEtapaVista {
  id: string;
  pipelineId: string;
  etapaId: string;
  tipo: TipoAccionEtapa;
  nombre: string;
  /** Solo `etiqueta_chatwoot`. */
  etiqueta: string | null;
  /** Solo `webhook`. */
  url: string | null;
  activa: boolean;
}

export interface CrearAccionEtapaEntrada {
  tipo: TipoAccionEtapa;
  nombre: string;
  etiqueta?: string;
  url?: string;
}

export interface EditarAccionEtapaEntrada {
  nombre?: string;
  activa?: boolean;
}

/** Lo que la pantalla tiene que decir del interruptor. */
export interface EstadoAccionesPipelineVista {
  /** `false`: se configuran, pero mover no encola nada. */
  encendidas: boolean;
  interruptor: string;
  maxIntentos: number;
}

/** Una acción encolada por un movimiento, con su estado. Sin datos de la persona: solo su tipo y su id. */
export interface AccionPendienteVista {
  id: string;
  pipelineId: string;
  pipelineNombre: string;
  etapaId: string;
  etapaNombre: string;
  tipo: TipoAccionEtapa;
  nombre: string;
  /** La etiqueta, o el dominio del webhook (sin ruta ni consulta). */
  destino: string;
  persona: { tipo: TipoPersonaPipeline; id: string };
  origen: 'panel' | 'chatwoot' | 'automatico';
  estado: EstadoAccionPendiente;
  intentos: number;
  maxIntentos: number;
  ultimoError: string | null;
  creadoEn: string;
  proximoIntentoEn: string | null;
  terminadoEn: string | null;
}

//*************************************************************************//
//**** Acciones al añadirse una etiqueta en Chatwoot ****//
//*************************************************************************//

/**
 * Interruptor de entorno del receptor de webhooks de Chatwoot. Solo
 * `encendido` encola (vacío, `apagado` o cualquier otro valor, no): apagado,
 * el receptor contesta 200 sin encolar nada. El ejecutor sigue mandado por
 * {@link INTERRUPTOR_ACCIONES_PIPELINE}: con ese apagado tampoco se encola.
 */
export const INTERRUPTOR_ACCIONES_ETIQUETA = 'CRM_ACCIONES_ETIQUETA';

/** Ruta del receptor (detrás del nginx del panel: `https://crm.<dominio>` + esto). */
export const RUTA_RECEPTOR_CHATWOOT = '/api/webhooks/chatwoot-etiquetas';

export const TIPOS_ACCION_ETIQUETA = ['mover_etapa', 'webhook'] as const;
export type TipoAccionEtiqueta = (typeof TIPOS_ACCION_ETIQUETA)[number];

export const NOMBRE_TIPO_ACCION_ETIQUETA: Readonly<Record<TipoAccionEtiqueta, string>> = {
  mover_etapa: 'Mover a la persona a una etapa de un pipeline',
  webhook: 'Avisar a otro sistema (dirección https)',
};

/** Reglas por etiqueta, como máximo. */
export const REGLAS_POR_ETIQUETA_MAX = 5;

/**
 * Tope de la cadena: una regla dispara otra (mover → acción de etapa que pone
 * una etiqueta → otra regla…) a lo sumo hasta este número de reglas. Y la
 * misma regla nunca dos veces en la misma cadena.
 */
export const PROFUNDIDAD_CADENA_MAX = 3;

export interface ReglaEtiquetaVista {
  id: string;
  etiqueta: string;
  tipo: TipoAccionEtiqueta;
  nombre: string;
  /** Solo `mover_etapa`. */
  pipelineId: string | null;
  pipelineNombre: string | null;
  etapaId: string | null;
  etapaNombre: string | null;
  /** Solo `webhook`. */
  url: string | null;
  activa: boolean;
}

export interface CrearReglaEtiquetaEntrada {
  etiqueta: string;
  tipo: TipoAccionEtiqueta;
  nombre: string;
  /** `mover_etapa`: la etapa destino (el pipeline sale de ella). */
  etapaId?: string;
  /** `webhook`. */
  url?: string;
}

export interface EditarReglaEtiquetaEntrada {
  nombre?: string;
  activa?: boolean;
}

/** Lo último que llegó al receptor (en memoria del proceso: se pierde al reiniciar). */
export interface UltimoEventoEtiquetaVista {
  recibidoEn: string;
  /** `true` si pasó la firma. */
  autenticado: boolean;
  procesado: boolean;
  motivo: string | null;
}

/** Lo que la pantalla tiene que decir del receptor y de sus interruptores. */
export interface EstadoAccionesEtiquetaVista {
  /** `CRM_ACCIONES_ETIQUETA=encendido`. */
  encendidas: boolean;
  interruptor: string;
  /** `CRM_PIPELINE_ACCIONES=encendido` (el ejecutor). */
  ejecutorEncendido: boolean;
  interruptorEjecutor: string;
  /** Hay secreto para verificar la firma de Chatwoot. Sin él, todo llega 401. */
  secretoConfigurado: boolean;
  /** `CHATWOOT_CUENTA_ID`: la única cuenta de Chatwoot que se procesa. */
  cuentaChatwoot: number | null;
  /** Bandejas que se procesan (`CRM_ACCIONES_ETIQUETA_BANDEJAS`). Vacía: ninguna. */
  bandejas: number[];
  profundidadMax: number;
  maxIntentos: number;
  ruta: string;
  ultimoEvento: UltimoEventoEtiquetaVista | null;
}

/** Una acción encolada por una etiqueta, con su estado. Sin datos de la persona: solo ids. */
export interface AccionEtiquetaPendienteVista {
  id: string;
  reglaId: string | null;
  tipo: TipoAccionEtiqueta;
  nombre: string;
  etiqueta: string;
  /** «Pipeline · etapa», o el dominio del webhook (sin ruta ni consulta). */
  destino: string;
  conversacionId: number;
  profundidad: number;
  persona: { tipo: TipoPersonaPipeline; id: string } | null;
  estado: EstadoAccionPendiente;
  intentos: number;
  maxIntentos: number;
  ultimoError: string | null;
  creadoEn: string;
  proximoIntentoEn: string | null;
  terminadoEn: string | null;
}

//**** Asesoras en Chatwoot ****//

/**
 * Qué usuario de Chatwoot es cada usuario del CRM. Con el vínculo, la asesora
 * asignada en Chatwoot a la conversación más reciente de un lead pasa a
 * `leads.asignado_a` (Chatwoot manda). `GET /api/pipeline-asesoras/asesoras-chatwoot`.
 */
export interface AsesorasChatwootVista {
  chatwoot: { conectado: boolean; error: string | null };
  /** Usuarios de Chatwoot elegibles (sin las cuentas técnicas): solo id y nombre. */
  agentes: { id: number; nombre: string }[];
  /**
   * Usuarios del CRM del negocio (personas activas), con su vínculo si lo tienen. F5: `sugeridoId`, el
   * usuario de Chatwoot que parece ser la misma persona (mismo correo o, si no, el mismo nombre y uno solo), libre y sin
   * vincular: el panel lo ofrece para vincular con un clic. `null` si no hay ninguno claro o ya está vinculada.
   */
  usuarios: { usuarioId: string; nombre: string; chatwootUserId: number | null; sugeridoId?: number | null }[];
}

/** `PUT /api/pipeline-asesoras/asesoras-chatwoot/:usuarioId`. `null` desvincula. */
export interface VincularAsesoraChatwootEntrada {
  chatwootUserId: number | null;
}

/**
 * dónde está una persona y a qué pipelines se la puede llevar, desde su ficha del panel
 * (`GET /api/pipeline-asesoras/persona?tipo=lead&id=…`). Mover sigue siendo `POST pipelines/:id/mover`.
 */
export interface UbicacionPersonaPipelineVista {
  /** `null`: «sin pipeline» (o en uno de otro equipo, ver `pipelineDeOtroEquipo`). */
  actual: PosicionActual | null;
  /** Pipelines activos de su tipo que quien mira puede ver, con sus etapas. */
  pipelines: PipelineVista[];
  /** Está en un pipeline de otro equipo: no se dice cuál ni se la mueve. */
  pipelineDeOtroEquipo: boolean;
}
