/**
 * P7 · Agente documental: repositorio propio, vencimientos con
 * alarmas, búsqueda en lenguaje natural y log de accesos (
 * frente E-P).
 *
 * Contrato de `/api/documentos/**` entre el backend
 * (`backend/src/modulos/documental/`) y el panel
 * (`frontend-crm/src/app/paginas/panel/documentos/`). Tablas en
 * `backend/sql/043_documental.sql`; diseño en
 *.
 *
 * Historias, -005, -012, -013, -014, -015, -016 y -017, y la configuración
 *  Sin Documenti (sin acceso): la carga
 * es manual al repositorio propio.
 */

import type { EnvioChatDocumento } from './documentos-por-chat';

/** Permisos de la ruta. La categoría del documento se comprueba además con la matriz rol ↔ categoría. */
export const PERMISO_DOCUMENTAL = {
  leer: 'documento:leer',
  cargar: 'documento:cargar',
  administrar: 'documento:administrar',
} as const;

/** Estados de vigencia de un documento. Se calculan con la fecha de hoy en Bogotá; no se guardan. */
export const ESTADOS_DOCUMENTO = ['vigente', 'por_vencer', 'vencido', 'incompleto'] as const;
export type EstadoDocumento = (typeof ESTADOS_DOCUMENTO)[number];

export const NOMBRE_ESTADO_DOCUMENTO: Readonly<Record<EstadoDocumento, string>> = {
  vigente: 'Vigente',
  por_vencer: 'Por vencer',
  vencido: 'Vencido',
  incompleto: 'Falta la fecha',
};

/** «Por vencer»: faltan estos días o menos (el mismo umbral que el amarillo del semáforo). */
export const DIAS_POR_VENCER = 30;

export const TIPOS_PERSONA_DOCUMENTO = ['empleado', 'cliente', 'proveedor', 'institucion'] as const;
export type TipoPersonaDocumento = (typeof TIPOS_PERSONA_DOCUMENTO)[number];

export const NOMBRE_TIPO_PERSONA: Readonly<Record<TipoPersonaDocumento, string>> = {
  empleado: 'Empleado',
  cliente: 'Cliente',
  proveedor: 'Proveedor',
  institucion: 'Institución',
};

/** De dónde viene el documento. Hoy solo hay repositorio propio (carga manual). */
export const ORIGENES_DOCUMENTO = ['repositorio_propio', 'documenti'] as const;
export type OrigenDocumento = (typeof ORIGENES_DOCUMENTO)[number];

/** Archivos que acepta la carga. El servidor comprueba los primeros bytes, no solo lo que declara el navegador. */
export const TIPOS_ARCHIVO_DOCUMENTO = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'text/plain',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
] as const;
export type TipoArchivoDocumento = (typeof TIPOS_ARCHIVO_DOCUMENTO)[number];

/** Word (.docx). Los .doc antiguos no se aceptan: se guardan como PDF o .docx antes de subirlos. */
export const TIPO_ARCHIVO_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' as const;

/** Archivos cuyo texto lee el CRM en segundo plano (los .txt se leen al subirlos). */
export const TIPOS_ARCHIVO_CON_LECTURA: readonly TipoArchivoDocumento[] = ['application/pdf', TIPO_ARCHIVO_DOCX];

/**
 * En qué va la lectura del texto del archivo (173). `null`: no aplica (referencia, imagen) o un PDF/Word aún sin leer.
 * `sin_texto`: PDF escaneado o solo con imágenes (no hay OCR). `reservado`: categoría sensible, solo metadatos.
 */
export const ESTADOS_LECTURA_TEXTO = ['pendiente', 'leyendo', 'leido', 'sin_texto', 'error', 'reservado'] as const;
export type EstadoLecturaTexto = (typeof ESTADOS_LECTURA_TEXTO)[number];

/** Páginas que se leen de un PDF, como mucho; del resto solo cuentan los metadatos. */
export const PAGINAS_MAXIMAS_LECTURA = 300;

/** Tope por archivo (10 MB). Lo exigen la ruta, el caso de uso y la base (043). */
export const TAMANO_MAXIMO_DOCUMENTO = 10 * 1024 * 1024;

export const LARGO_TITULO_DOCUMENTO = 200;
export const LARGO_DESCRIPCION_DOCUMENTO = 1000;
export const LARGO_REFERENCIA_EXTERNA = 300;
export const LARGO_CONSULTA_DOCUMENTAL = 200;
/** Resultados de la búsqueda en lenguaje natural (top-5). */
export const RESULTADOS_BUSQUEDA = 5;

//*********************************************//
//**** Vencimientos y alarmas ****//
//*********************************************//

/** Hitos de aviso: días antes de la fecha límite («/30/15/7/1 [parametrizable]»). */
export const HITOS_ALARMA_DIAS = [60, 30, 15, 7, 1] as const;
/** Últimos días con aviso diario y copia al siguiente nivel. */
export const DIAS_ESCALAMIENTO_DIARIO = 15;
/** Horas sin confirmación tras las que un aviso queda «sin atender» y escala. */
export const HORAS_CHECK_OBLIGATORIO = 48;
/** Responsables mínimos por vencimiento. Lo exige también la base (043). */
export const MINIMO_RESPONSABLES = 2;

export const CRITICIDADES_VENCIMIENTO = ['critico', 'alto'] as const;
export type CriticidadVencimiento = (typeof CRITICIDADES_VENCIMIENTO)[number];

export const ESTADOS_VENCIMIENTO = ['pendiente', 'en_tramite', 'resuelto'] as const;
export type EstadoVencimiento = (typeof ESTADOS_VENCIMIENTO)[number];

export const NOMBRE_ESTADO_VENCIMIENTO: Readonly<Record<EstadoVencimiento, string>> = {
  pendiente: 'Pendiente',
  en_tramite: 'En trámite',
  resuelto: 'Resuelto',
};

/** Semáforo del tablero: verde > 30 días; amarillo ≤ 30; rojo ≤ 15 o sin atender; vencido; resuelto. */
export const SEMAFOROS_VENCIMIENTO = ['verde', 'amarillo', 'rojo', 'vencido', 'resuelto'] as const;
export type SemaforoVencimiento = (typeof SEMAFOROS_VENCIMIENTO)[number];

/**
 * Clases de aviso. `hito`, `diario` y `alta_tardia` piden confirmación (check
 * a 48 h); `sin_atender` e `incidente` son escalamientos y no la piden.
 */
export const TIPOS_AVISO_DOCUMENTAL = ['hito', 'diario', 'alta_tardia', 'sin_atender', 'incidente'] as const;
export type TipoAvisoDocumental = (typeof TIPOS_AVISO_DOCUMENTAL)[number];

export const NOMBRE_TIPO_AVISO: Readonly<Record<TipoAvisoDocumental, string>> = {
  hito: 'Aviso programado',
  diario: 'Recordatorio diario',
  alta_tardia: 'Aviso de alta tardía',
  sin_atender: 'Sin atender (48 h)',
  incidente: 'Incidente: venció sin resolver',
};

export const PAPELES_DESTINATARIO = ['responsable', 'siguiente_nivel', 'direccion'] as const;
export type PapelDestinatario = (typeof PAPELES_DESTINATARIO)[number];

/** Acciones del log de accesos. */
export const ACCIONES_ACCESO_DOCUMENTAL = ['ver', 'descargar', 'buscar', 'denegado'] as const;
export type AccionAccesoDocumental = (typeof ACCIONES_ACCESO_DOCUMENTAL)[number];

//*********************************************//
//****  Vistas                               ****//
//*********************************************//

export interface CategoriaDocumentalVista {
  codigo: string;
  nombre: string;
  /** Ficha del cliente o contenido asistencial: solo referencia, nunca contenido ni índice. */
  negocio: boolean;
  /** Sus accesos van al log como sensibles. */
  sensible: boolean;
  /** Sin fecha de vencimiento, el documento queda «incompleto». */
  exigeVencimiento: boolean;
  criticidadDefecto: CriticidadVencimiento | null;
  /**
   * Por qué sus documentos se conservan (por ley) y no se borran: «Borrar» los anula. Vacío o ausente: se pueden borrar.
   */
  conservarMotivo?: string | null;
  /** Sus documentos se pueden enviar a clientes por chat (Configuración › Envío por chat). Nunca los negocios ni las sensibles. */
  seEnvia?: boolean;
}

export interface PersonaDocumentoVista {
  id: string;
  tipo: TipoPersonaDocumento;
  /** Nulo si es cliente: su nombre vive cifrado en la ficha del CRM y aquí no se copia. */
  nombre: string | null;
  clienteId: string | null;
  usuarioId: string | null;
}

export interface ArchivoDocumentoVista {
  nombre: string;
  tipoMime: TipoArchivoDocumento;
  tamanoBytes: number;
  sha256: string;
}

export interface DocumentoVista {
  id: string;
  titulo: string;
  categoria: string;
  categoriaNombre: string;
  negocio: boolean;
  sensible: boolean;
  descripcion: string | null;
  fechaExpedicion: string | null;
  fechaVencimiento: string | null;
  estado: EstadoDocumento;
  origen: OrigenDocumento;
  /** Id o URL en el sistema externo. Obligatoria en las categorías negocios. */
  referenciaExterna: string | null;
  archivo: ArchivoDocumentoVista | null;
  /** En qué va la lectura del texto del archivo; `null` si no aplica o aún no se leyó. */
  lecturaTexto: EstadoLecturaTexto | null;
  /** Una frase para la pantalla (motivo del error, páginas leídas). Nunca el contenido. */
  lecturaTextoDetalle: string | null;
  personas: PersonaDocumentoVista[];
  creadoPor: string | null;
  creadoEn: string;
  /** Anulado (se conserva por ley en vez de borrarse): cuándo, quién y por qué. Ausente o nulo: vigente. */
  anulado?: AnulacionDocumentoVista | null;
  /** «Enviar por chat»: si se puede enviar a un cliente y si la IA lo puede enviar. */
  envioChat?: EnvioChatDocumento;
}

export interface AnulacionDocumentoVista {
  en: string;
  /** Nombre de quien lo anuló; nulo si esa persona ya no existe. */
  por: string | null;
  motivo: string | null;
}

/** Lo que se corrige de un documento ya cargado (todos los campos: editar reemplaza). La categoría y el archivo no cambian. */
export interface CambioDocumento {
  titulo: string;
  descripcion: string | null;
  fechaExpedicion: string | null;
  fechaVencimiento: string | null;
  referenciaExterna: string | null;
}

/** Lo que pasó al pedir «Borrar»: se borró, o se anuló porque su categoría se conserva por ley. */
export interface ResultadoBorrarDocumento {
  resultado: 'borrado' | 'anulado';
  /** Con «anulado», el motivo de conservación de su categoría. */
  motivo: string | null;
}

/** Largo máximo del motivo de anular un documento. */
export const LARGO_MOTIVO_ANULAR_DOCUMENTO = 300;

/** Progreso de la lectura del texto de los PDF y Word de la cuenta (configuración documental). */
export interface ProgresoLecturaTexto {
  /** PDF y Word de la cuenta (sin las referencias negocios, que no tienen archivo). */
  total: number;
  /** Subidos antes de que el CRM leyera su texto: esperan «Leer el texto de los documentos ya subidos». */
  sinLeer: number;
  /** En la cola o leyéndose ahora. */
  enCola: number;
  leidos: number;
  sinTexto: number;
  errores: number;
  /** De categorías sensibles: solo metadatos. */
  reservados: number;
}

/** Respuesta de «Leer el texto de los documentos ya subidos». */
export interface ResultadoPedirLectura {
  /** Documentos que entraron a la cola con este pedido. */
  pedidos: number;
  progreso: ProgresoLecturaTexto;
}

export interface ListaDocumentos {
  items: DocumentoVista[];
  hoy: string;
}

export interface ResultadoBusquedaItem extends DocumentoVista {
  /** 0 a 3,5: todas las palabras (1), seguidas (0,5), rango de texto completo (0–1) y parecido del título (0–1). Solo para ordenar. */
  puntaje: number;
}

export interface ResultadoBusquedaDocumental {
  consulta: string;
  /** Lo que se buscó después de quitar «búsqueme», «la», «de»… */
  terminos: string;
  modo: 'natural' | 'exacta';
  items: ResultadoBusquedaItem[];
  /** Sin resultados: categorías parecidas a la consulta, para volver a intentar. */
  sugerencias: string[];
  hoy: string;
}

export interface ResponsableVista {
  usuarioId: string;
  nombre: string;
}

export interface AvisoDocumentalVista {
  id: string;
  tipo: TipoAvisoDocumental;
  dia: string;
  diasRestantes: number;
  emitidoEn: string;
  /** Solo los avisos que piden check (`hito`, `diario`, `alta_tardia`). */
  pideCheck: boolean;
  confirmadoEn: string | null;
  sinAtenderEn: string | null;
  destinatarios: { usuarioId: string; nombre: string; papel: PapelDestinatario }[];
}

export interface ConfirmacionVista {
  usuarioNombre: string;
  estado: Exclude<EstadoVencimiento, 'pendiente'>;
  nota: string | null;
  confirmadoEn: string;
}

export interface VencimientoVista {
  id: string;
  titulo: string;
  categoria: string;
  categoriaNombre: string;
  documentoId: string | null;
  fechaLimite: string;
  /** Negativo: días desde que venció. */
  diasRestantes: number;
  criticidad: CriticidadVencimiento;
  estado: EstadoVencimiento;
  semaforo: SemaforoVencimiento;
  /** Algún aviso lleva más de 48 h sin confirmación. */
  sinAtender: boolean;
  /** Avisos que piden check y nadie confirmó. */
  avisosPorConfirmar: number;
  incidente: boolean;
  responsables: ResponsableVista[];
  /** Menos de dos responsables activos (p. ej., se eliminó a uno): hay que completar. */
  faltanResponsables: boolean;
  escalamiento: ResponsableVista | null;
  /** Quien mira es responsable o administra: puede confirmar el check. */
  puedeConfirmar: boolean;
}

export interface ListaVencimientos {
  items: VencimientoVista[];
  hoy: string;
}

export interface DetalleVencimiento extends VencimientoVista {
  avisos: AvisoDocumentalVista[];
  confirmaciones: ConfirmacionVista[];
}

export interface ResultadoAlarmasDocumentales {
  estado: 'hecha' | 'apagado' | 'en_curso' | 'fuera_de_horario';
  vencimientos: number;
  avisos: number;
  escalamientos: number;
  incidentes: number;
  chatwoot: { enviadas: number; fallidas: number };
}

/**
 * «Lo que lee el asistente» (Configuración documental, 182): por cada categoría, si el CRM lee el texto de sus archivos
 * para la búsqueda y el asistente de documentos.
 *  · Las categorías corrientes: siempre (`fija: 'si'`).
 *  · Los negocios (ficha del cliente, consentimiento firmado): nunca (`fija: 'no'`); solo son referencia.
 *  · Las sensibles (contratos, nómina): no, salvo que Dirección lo encienda (`fija: null`, `lee`).
 * `GET /api/documentos/lectura-asistente` (`documento:administrar`) y `PUT /api/documentos/lectura-asistente/:codigo`
 * (`{ lee: boolean }`, `documento:administrar` y solo Dirección).
 */
export interface CategoriaLecturaAsistente {
  codigo: string;
  nombre: string;
  /** `si` o `no` si no se puede cambiar; `null` en las sensibles, que decide Dirección. */
  fija: 'si' | 'no' | null;
  lee: boolean;
  /** Quién y cuándo la cambió por última vez (solo las sensibles). */
  cambiadoPor: string | null;
  cambiadoEn: string | null;
}

export interface LecturaAsistenteVista {
  categorias: CategoriaLecturaAsistente[];
  /** Solo Dirección enciende o apaga la lectura de una categoría sensible. */
  puedeCambiar: boolean;
}

/** Lo que pasa al encender la lectura de una categoría sensible, en palabras del negocio. */
export const AVISO_LECTURA_SENSIBLE =
  'El CRM leerá el contenido de los archivos de esta categoría (sueldos, datos de empleados, condiciones de contratos). Quien tenga acceso a la categoría podrá encontrarlos buscando por lo que dicen, y el asistente usará fragmentos del texto para responder, con los nombres y documentos de las personas tapados. Al apagarlo, el CRM borra el texto leído y vuelve a guardar solo los datos del documento.';

export interface MatrizDocumental {
  /** Roles de negocio configurables. ADMIN y AUDITORÍA ven todas las categorías por regla y no se listan. */
  roles: { codigo: string; nombre: string }[];
  categorias: CategoriaDocumentalVista[];
  /** Pares rol ↔ categoría con acceso (ver y descargar). */
  asignaciones: { rol: string; categoria: string }[];
}

export interface AccesoDocumentalVista {
  id: string;
  usuarioNombre: string;
  accion: AccionAccesoDocumental;
  documentoId: string | null;
  categoria: string | null;
  sensible: boolean;
  consulta: string | null;
  resultados: number | null;
  origen: string | null;
  ocurridoEn: string;
}

/** Usuarios activos de la cuenta que pueden ser responsables (tienen `documento:leer`). */
export interface ResponsablePosible {
  id: string;
  nombre: string;
}

/** Lo que la categoría y el formulario necesitan para cargar. */
export interface CatalogoDocumental {
  categorias: CategoriaDocumentalVista[];
  /** Categorías en las que quien pregunta puede ver y cargar. */
  permitidas: string[];
  responsables: ResponsablePosible[];
  /** Personas ya registradas (empleados, proveedores e instituciones; los clientes van por su ficha). */
  personas: PersonaDocumentoVista[];
}

//*********************************************//
//****  Asistente de documentos (P7)         ****//
//*********************************************//

/**
 * «Preguntar a la IA» en Documentos: una pregunta en lenguaje natural sobre los documentos del negocio.
 *
 * El CRM recupera los documentos con la búsqueda de texto completo y los filtros de categoría y vencimiento, solo de las
 * categorías que el rol puede ver, y el modelo responde SOLO con lo recuperado, citando cada documento. Las categorías
 * negocios nunca van al modelo: salen aparte, como referencia. Se enciende en «Inteligencia artificial › Asistente de
 * documentos» (apagado por defecto).
 *
 * Rutas (`documento:leer`): `GET /api/documentos/asistente` → {@link EstadoAsistenteDocumental};
 * `POST /api/documentos/asistente` con {@link PreguntaDocumental} → {@link RespuestaAsistenteDocumental}.
 */
export const LARGO_PREGUNTA_DOCUMENTAL = 500;
/** Documentos que van al modelo como mucho en una pregunta. */
export const DOCUMENTOS_POR_PREGUNTA = 8;

/** Filtro de vencimiento de una pregunta. */
export const VENCIMIENTOS_PREGUNTA = ['vencidos', 'este_mes', 'proximo_mes', 'proximos_30', 'proximos_90'] as const;
export type VencimientoPregunta = (typeof VENCIMIENTOS_PREGUNTA)[number];

export const NOMBRE_VENCIMIENTO_PREGUNTA: Readonly<Record<VencimientoPregunta, string>> = {
  vencidos: 'Ya vencidos',
  este_mes: 'Vencen este mes',
  proximo_mes: 'Vencen el próximo mes',
  proximos_30: 'Vencen en los próximos 30 días',
  proximos_90: 'Vencen en los próximos 90 días',
};

export interface PreguntaDocumental {
  pregunta: string;
  /** Código de una categoría que el rol puede ver. Vacío: todas las del rol. */
  categoria?: string | null;
  /** Vacío: lo que diga la pregunta («este mes», «vencidos», «en diciembre»…) o ninguno. */
  vencimiento?: VencimientoPregunta | null;
}

/** Un documento citado o consultado: lo justo para nombrarlo y enlazar su ficha (`/panel/documentos/:id`). */
export interface CitaDocumental {
  id: string;
  titulo: string;
  categoriaNombre: string;
  estado: EstadoDocumento;
  fechaVencimiento: string | null;
}

/**
 * Qué clase de respuesta es: `respuesta` (la IA leyó documentos), `saludo` (un saludo o «¿qué puedes hacer?»: se contesta
 * sin la IA, con preguntas de ejemplo) o `sin_resultados` (no hubo documentos que leer; puede traer los de título parecido).
 */
export const TIPOS_RESPUESTA_DOCUMENTAL = ['respuesta', 'saludo', 'sin_resultados'] as const;
export type TipoRespuestaDocumental = (typeof TIPOS_RESPUESTA_DOCUMENTAL)[number];

export interface RespuestaAsistenteDocumental {
  pregunta: string;
  tipo: TipoRespuestaDocumental;
  /** La respuesta se apoya en al menos un documento citado. */
  encontrado: boolean;
  respuesta: string;
  /** Preguntas que se pueden pulsar (sobre todo en un saludo), hechas con los documentos que el rol puede ver. */
  sugerencias: string[];
  /** Si no se encontró la respuesta: hasta 3 documentos de título parecido (o los próximos a vencer), con su enlace. */
  parecidos: CitaDocumental[];
  /** Los documentos en los que se apoya la respuesta, en el orden en que los cita. */
  citas: CitaDocumental[];
  /** Cuántos documentos leyó el modelo para responder (como mucho {@link DOCUMENTOS_POR_PREGUNTA}). */
  revisados: number;
  /** Cuántos documentos no reservados coincidían (si son más que `revisados`, la IA leyó los primeros). */
  coinciden: number;
  /** Documentos de categorías negocios que coinciden: solo referencia, nunca van al modelo. */
  referencias: CitaDocumental[];
  /** Lo que se aplicó: la categoría y el rango de vencimiento (de los filtros o de la pregunta). */
  filtros: { categoria: string | null; vencimiento: VencimientoPregunta | null; desde: string | null; hasta: string | null };
  hoy: string;
}

export interface EstadoAsistenteDocumental {
  encendido: boolean;
  /** Preguntas de ejemplo hechas con los documentos que el rol puede ver (vacía si está apagado). */
  sugerencias: string[];
}

/**
 * Lo que el CRM le pasa al agente (`POST /interno/documental/responder`, token de servicio, red interna) y lo que el
 * agente devuelve. Cada documento va con una referencia corta (`D1`, `D2`…), nunca con su id; los datos de personas que
 * aparezcan en su texto ya van seudonimizados (`[NOMBRE_1]`, `[DOC_1]`…) y el CRM los repone en la respuesta.
 */
export const RUTA_AGENTE_DOCUMENTAL = 'interno/documental/responder';
export const LARGO_TEXTO_DOCUMENTO_ASISTENTE = 4_000;
export const LARGO_RESPUESTA_DOCUMENTAL = 2_000;

export interface DocumentoParaAsistente {
  ref: string;
  titulo: string;
  categoria: string;
  fechaExpedicion: string | null;
  fechaVencimiento: string | null;
  /** Nombre del estado («Vigente», «Por vencer»…). */
  estado: string;
  /** Nula en las categorías sensibles: de ellas solo van los metadatos. */
  descripcion: string | null;
  /** Extracto del texto del documento (solo de los .txt de categorías no sensibles). */
  texto: string | null;
}

export interface PeticionAgenteDocumental {
  pregunta: string;
  /** Hoy en Bogotá (AAAA-MM-DD), para que «vence este mes» se lea bien. */
  hoy: string;
  documentos: DocumentoParaAsistente[];
}

export interface RespuestaAgenteDocumental {
  encontrado: boolean;
  respuesta: string;
  /** Referencias (`D1`…) de los documentos en los que se apoya, solo de las que se mandaron. */
  citas: string[];
  llamadas: number;
  tokens: number;
}
