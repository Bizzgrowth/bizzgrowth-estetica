/**
 * MODULO-IA (del y su ajuste del mismo día): la categoría «Inteligencia
 * artificial» del CRM. Todo lo configurable del agente de WhatsApp vive aquí, con borrador y publicada, y el agente lo
 * lee en caliente.
 *
 * Contrato dueño: (v0.2). Este archivo es su versión en código: tipos,
 * límites, valores por defecto y validadores puros (los usan el backend y el panel). Si difieren, manda este archivo y
 * el documento se corrige en el mismo commit.
 *
 * Reglas de oro:
 *  · comportamiento y servicios son TEXTO PARA EL MODELO: aquí se valida la forma y el tamaño, nunca el contenido;
 *  · `null` = «usa el valor por defecto del agente»;
 *  · lo corto va en el documento (`DocumentoIa`); las listas son elementos (`ia_elementos`) que el agente consulta.
 */
import type { DetalleCampo } from './errores';
import { TIPOS_DOCUMENTO, TONOS_AGENTE, type TipoDocumento, type TonoAgente } from './modelo';
import { DocumentoColombia } from './validar';
import { CAMPOS_EXIGIDOS_IA, DATOS_DEL_CUPO, esDatoAgendarFijo, type CampoExigidoIa } from './datos-agendar';

//*************************************//
//****  Claves y catálogos         ****//
//*************************************//

/** Secciones del documento corto con borrador. Agregar una = agregar su clave aquí y su validador. */
export const CLAVES_SECCION_IA = ['comportamiento', 'horarios', 'voz', 'datosPersonales', 'datosParaAgendar', 'negocio', 'asistenteDocumentos', 'mensajesFijos'] as const;
export type ClaveSeccionIa = (typeof CLAVES_SECCION_IA)[number];

export const TITULOS_SECCION_IA: Readonly<Record<ClaveSeccionIa, string>> = {
  comportamiento: 'Comportamiento',
  horarios: 'Horarios de la IA',
  voz: 'Voz y fotos',
  datosPersonales: 'Datos personales',
  datosParaAgendar: 'Datos para agendar',
  negocio: 'Datos del negocio',
  asistenteDocumentos: 'Asistente de documentos',
  mensajesFijos: 'Mensajes fijos',
};

/** Listas con borrador: un `tipo` de `ia_elementos`. Agregar una = agregar el tipo aquí y en el CHECK. */
export const TIPOS_ELEMENTO_IA = ['servicio', 'responsable', 'dato_agendar'] as const;
export type TipoElementoIa = (typeof TIPOS_ELEMENTO_IA)[number];

/** El segmento de la ruta del panel de cada tipo (`/api/ia/listas/:ruta`). */
export const RUTA_TIPO_ELEMENTO_IA: Readonly<Record<TipoElementoIa, string>> = {
  servicio: 'servicios',
  responsable: 'responsables',
  dato_agendar: 'datos-agendar',
};

export const TITULOS_TIPO_ELEMENTO_IA: Readonly<Record<TipoElementoIa, string>> = {
  servicio: 'Servicios de la IA',
  responsable: 'Responsables',
  dato_agendar: 'Datos para agendar',
};

export function tipoElementoDeRuta(ruta: unknown): TipoElementoIa | null {
  const encontrado = TIPOS_ELEMENTO_IA.find(tipo => RUTA_TIPO_ELEMENTO_IA[tipo] === ruta);
  return encontrado ?? null;
}

export const ESTADOS_CONFIGURACION_IA = ['borrador', 'publicada'] as const;
export type EstadoConfiguracionIa = (typeof ESTADOS_CONFIGURACION_IA)[number];

/** Con qué voz responde el agente. */
export const PROVEEDORES_VOZ_IA = ['elevenlabs', 'gemini'] as const;
export type ProveedorVozIa = (typeof PROVEEDORES_VOZ_IA)[number];
/** Con qué servicio entiende las notas de voz: los de la voz más `local` (Whisper propio, en el servidor del agente). */
export const PROVEEDORES_TRANSCRIPCION_IA = [...PROVEEDORES_VOZ_IA, 'local'] as const;
export type ProveedorTranscripcionIa = (typeof PROVEEDORES_TRANSCRIPCION_IA)[number];
/**
 * las voces que el agente todavía no sabe usar para responder (solo genera voz con ElevenLabs,
 * `agente-ia/src/voz/elevenlabs.ts`). Siguen en `PROVEEDORES_VOZ_IA` para leer lo ya guardado, pero no se pueden elegir:
 * el validador las rechaza y el panel las muestra deshabilitadas, «no disponible».
 */
export const PROVEEDORES_VOZ_NO_DISPONIBLES_IA: readonly ProveedorVozIa[] = ['gemini'];

export const REGISTROS_SERVICIO_IA = ['solicitud_datos'] as const;
export type RegistroServicioIa = (typeof REGISTROS_SERVICIO_IA)[number];

/** Servicios iniciales: clave fija; en su fila, un campo `null` toma el valor por defecto de su clave. */
export const SERVICIOS_INICIALES_IA = ['comprobante-pago', 'solicitud-datos', 'crisis', 'sintoma-post-servicio', 'pide-persona', 'queja'] as const;
/** Obligatorios: su texto se edita, pero no se desactivan. */
export const SERVICIOS_OBLIGATORIOS_IA: readonly string[] = ['crisis', 'sintoma-post-servicio'];
/**
 * Guardar el día o la hora como «Dato para agendar» no se acepta: los trae el cupo que la persona elige. Va aparte de
 * `validarElementoIa` porque las filas sembradas antes los traen (y la lista efectiva las ignora). Pura.
 */
export function rechazoDatoDelCupo(tipo: string, clave: string): DetalleCampo | null {
  return tipo === 'dato_agendar' && (DATOS_DEL_CUPO as readonly string[]).includes(clave)
    ? { campo: 'clave', mensaje: 'El día y la hora los trae el cupo que la persona elige: no se piden aparte.' }
    : null;
}
/** Por qué un dato fijo de «Datos para agendar» (`DATOS_AGENDAR_FIJOS`) no se quita ni deja de exigirse. */
export const MENSAJE_DATO_FIJO =
  'Este dato se pide siempre: lo necesita el CRM para crear a la persona y para el servicio de la cita. Puedes cambiar cómo se pide, no quitarlo.';

export const ESTADOS_CONOCIMIENTO_IA = ['vigente', 'por_confirmar', 'retirado'] as const;
export type EstadoConocimientoIa = (typeof ESTADOS_CONOCIMIENTO_IA)[number];

export const TIPOS_SOLICITUD_DATOS = ['revocar_autorizacion', 'no_publicidad', 'no_contacto', 'suprimir_datos', 'otra'] as const;
export type TipoSolicitudDatos = (typeof TIPOS_SOLICITUD_DATOS)[number];
export const ETIQUETAS_TIPO_SOLICITUD_DATOS: Readonly<Record<TipoSolicitudDatos, string>> = {
  revocar_autorizacion: 'Revocar la autorización',
  no_publicidad: 'No recibir publicidad',
  no_contacto: 'No ser contactada',
  suprimir_datos: 'Suprimir sus datos',
  otra: 'Otra solicitud sobre sus datos',
};

export const ESTADOS_SOLICITUD_DATOS = ['recibida', 'en_tramite', 'respondida'] as const;
export type EstadoSolicitudDatos = (typeof ESTADOS_SOLICITUD_DATOS)[number];
/** Transiciones permitidas. Una respondida no se reabre. */
export const TRANSICIONES_SOLICITUD_DATOS: Readonly<Record<EstadoSolicitudDatos, readonly EstadoSolicitudDatos[]>> = {
  recibida: ['en_tramite', 'respondida'],
  en_tramite: ['respondida'],
  respondida: [],
};

/**
 * «Preguntas que el agente no supo responder». `pendiente`: nadie la ha atendido; `resuelta`: el negocio
 * cargó la respuesta en el conocimiento; `descartada`: el negocio decidió no responderla.
 */
export const ESTADOS_PREGUNTA_SIN_RESPUESTA = ['pendiente', 'resuelta', 'descartada'] as const;
export type EstadoPreguntaSinRespuesta = (typeof ESTADOS_PREGUNTA_SIN_RESPUESTA)[number];
/**
 * La clave con la que el CRM agrupa las preguntas iguales o muy parecidas. La normaliza el agente (minúsculas, sin
 * tildes ni signos, palabras con guion); el CRM no la interpreta: solo agrupa por ella.
 */
export const CLAVE_PREGUNTA_SIN_RESPUESTA = /^[a-z0-9][a-z0-9-]{0,119}$/;
/**
 * Lo que parece un dato personal en el resumen de una pregunta: una cifra de 7 o más dígitos seguidos (documento o
 * celular), un celular con espacios o guiones, o un correo. El agente las manda seudonimizadas; el CRM las rechaza
 * por si acaso. Un precio con puntos («1.500.000») no cuenta.
 */
export const PARECE_DATO_PERSONAL = /\d{7,}|\+?\d{2,3}[ -]\d{3}[ -]?\d{4}\b|[\w.+-]+@[\w-]+\.[\w.-]+/;

/** Señales de «una asesora tomó el control». */
export const SENALES_TRAS_TRASPASO = ['escribe', 'asigna', 'nota'] as const;
export type SenalTrasTraspaso = (typeof SENALES_TRAS_TRASPASO)[number];

export const TIPOS_VALIDACION_DATO = ['texto', 'entero', 'opcion', 'documento', 'fecha', 'hora'] as const;
export type TipoValidacionDato = (typeof TIPOS_VALIDACION_DATO)[number];

/** Campos estándar de la ficha del cliente. Además, cualquier clave de un `dato_agendar` publicado. */
export const CAMPOS_FICHA_IA = [
  'nombres',
  'apellidos',
  'tipoDocumento',
  'numeroDocumento',
  'edad',
  'servicioInteres',
  'diaPreferido',
  'horaPreferida',
  'paraQuien',
  'notas',
  // el resumen breve y vigente del caso que deja el agente al cerrar cada tramo (qué busca, qué se le
  // respondió y en qué quedó), sin datos personales ni detalles de salud. Lo ve la asesora en el panel de Chatwoot.
  'resumenCaso',
  // (conversaciones 5290 y 5304 de producción): lo que el cliente da en un mensaje con varios datos
  // («formulario lleno») va cada uno a su campo. En un lead se escriben también en sus columnas (fecha de nacimiento, correo,
  // celular de contacto y dirección); la ciudad, solo en la ficha (el lead no tiene columna de ciudad).
  'fechaNacimiento',
  'correo',
  'celular',
  'ciudad',
  'direccion',
] as const;
export type CampoFichaIa = (typeof CAMPOS_FICHA_IA)[number];
/** Los que en un lead se escriben también en sus columnas de la 056. */
export const CAMPOS_FICHA_IDENTIDAD: readonly CampoFichaIa[] = ['nombres', 'apellidos', 'tipoDocumento', 'numeroDocumento'];
/**
 * De quién es una ficha: el lead o el cliente de la conversación, o la `beneficiario`, la persona para
 * quien es la cita cuando no es quien escribe (su mamá, su hija…), con su ficha propia.
 */
export const TIPOS_PERSONA_FICHA_IA = ['lead', 'cliente', 'beneficiario'] as const;
export type TipoPersonaFichaIa = (typeof TIPOS_PERSONA_FICHA_IA)[number];

/** Los tipos de documento que admite la ficha. */
export const TIPOS_DOCUMENTO_FICHA_IA = [...TIPOS_DOCUMENTO, 'RC'] as const;
export const FUENTES_FICHA_IA = ['cliente', 'equipo', 'agente'] as const;
export type FuenteFichaIa = (typeof FUENTES_FICHA_IA)[number];

/** Tamaños máximos. */
export const LIMITES_IA = {
  textoComportamiento: { min: 20, max: 4000 },
  /** R17: los textos cortos de una situación (opciones, precio, paso a una persona): una o dos frases para el modelo. */
  textoSituacion: { min: 20, max: 600 },
  /** R17: «Cuándo pasa a una persona»: cada situación, en una frase corta. */
  motivosTraspaso: { max: 10, largo: 120 },
  servicios: { max: 30 },
  servicioNombre: { min: 2, max: 80 },
  cuandoAplica: { min: 10, max: 1500 },
  cuandoAplicaIndice: 300,
  queHace: { min: 10, max: 2000 },
  mensajeCliente: { min: 10, max: 1000 },
  palabrasClave: { max: 30, largo: 60 },
  responsables: { max: 20 },
  responsableNombre: { min: 2, max: 120 },
  notaHorario: { max: 300 },
  datosAgendar: { max: 20 },
  datoEtiqueta: { min: 2, max: 60 },
  datoDescripcion: { min: 10, max: 600 },
  datoMensaje: { max: 300 },
  franjas: { min: 1, max: 21 },
  rafagaEsperaS: { min: 0, max: 120 },
  plazoRespuestaDiasHabiles: { min: 1, max: 30 },
  documentoBytes: 65_536,
  elementoBytes: 16_384,
  notaPublicacion: { max: 300 },
  campoFicha: { max: 200 },
  notasFicha: { max: 2000 },
  /** el resumen del caso en la ficha (dos o tres frases). */
  resumenCaso: { max: 600 },
  /** el nombre propio de la asistente («Clara»), configurable en Comportamiento. */
  nombreAsistente: { min: 2, max: 30 },
  /** «Datos del negocio» (cómo se llama, dónde queda, cómo llegar y teléfono). */
  negocioNombre: { min: 3, max: 80 },
  negocioDireccion: { min: 8, max: 200 },
  negocioComoLlegar: { min: 10, max: 400 },
  negocioTelefono: { min: 7, max: 20 },
  /** el aviso de tratamiento de datos (sin el enlace) y el enlace de la política. */
  avisoDatos: { min: 20, max: 300 },
  enlacePolitica: { min: 12, max: 300 },
  contactoPrivacidad: { min: 3, max: 200 },
  /** el mensaje de seguimiento cuando el cliente deja de responder y cuándo va. */
  textoSeguimiento: { min: 10, max: 300 },
  seguimientoEsperaMin: { min: 30, max: 600 },
  seguimientoHastaHoras: { min: 1, max: 23 },
  camposFichaPorPeticion: 20,
  resumenSolicitud: { min: 5, max: 1000 },
  notaCierreSolicitud: { min: 5, max: 2000 },
  mensajePrueba: { min: 1, max: 2000 },
  chatwootId: { max: 40 },
  relacionBeneficiario: { min: 2, max: 40 },
  parentescoDetalle: { min: 2, max: 40 },
  preguntaClave: { max: 120 },
  preguntaTema: { min: 2, max: 120 },
  preguntaResumen: { min: 5, max: 500 },
  /** «Mensajes fijos»: lo que la IA le escribe tal cual al cliente (un acuse, un agradecimiento, un cierre). */
  mensajeFijo: { min: 2, max: 300 },
  /** «Mensajes fijos»: las variantes del agradecimiento por un comprobante (se alternan). */
  graciasComprobante: { max: 5, largo: 300 },
  /** «Mensajes fijos › Cómo pide cada dato»: la frase para el cliente y la explicación para la IA. */
  pedirDato: { min: 2, max: 200 },
  /** Comportamiento › «Agendar» del modo de respaldo: con tope propio para que el prompt no crezca de más. */
  reglaAgendar: { min: 20, max: 1200 },
  /** Comportamiento › Naturalidad: cada cuántos mensajes puede ofrecer agendar. */
  ofertaCadaMensajes: { min: 1, max: 20 },
  /** Comportamiento › Naturalidad: largo máximo de un mensaje, en caracteres. */
  largoMensaje: { min: 150, max: 1500 },
  /** Comportamiento › Precios: en qué vez que pide un precio no publicado le ofrece una asesora y en cuál la pasa. */
  precioInsistencia: { min: 2, max: 6 },
} as const;

/** Clave de un elemento (servicio, responsable o dato para agendar). Admite camelCase por los campos de ficha. */
export const CLAVE_ELEMENTO_IA = /^[a-z0-9][a-zA-Z0-9-]{0,59}$/;
const ETIQUETA_CHATWOOT = /^[a-z0-9][a-z0-9_-]{0,49}$/;
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;

//*************************************//
//****  Documento corto     ****//
//*************************************//

export interface ComportamientoIa {
  tono: TonoAgente | null;
  identidad: string | null;
  asesorar: string | null;
  agendar: string | null;
  nuncaHacer: string | null;
  /*
   * R17 («no quiero más lógica quemada en código ni prompts, ni tono, ni reglas»): el
   * contenido de negocio que estaba escrito en el código del agente. El agente lo pone EN EL MISMO SITIO donde iba el texto
   * fijo (el prompt no cambia con la siembra de la 081); lo que hace cumplir cada regla (cuándo se insiste, la verificación,
   * la urgencia que pasa siempre) sigue en el código.
   */
  /** «Cómo presenta las opciones»: lo que quiere mejorar (también por salud) se asesora con las opciones del catálogo. */
  presentarOpciones: string | null;
  /** «Precio de un servicio»: qué dice cuando pregunta cuánto cuesta un servicio. */
  precioServicio: string | null;
  /** «Si insiste en un precio»: qué hace si vuelve a pedir un precio que no se le dio (cuándo, lo cuenta el código). */
  insistePrecio: string | null;
  /** «Cuándo pasa a una persona»: las situaciones del negocio. La urgencia de salud la añade siempre el código. */
  motivosTraspaso: string[] | null;
  /** «Qué le dice al pasarla»: cuando la pasa a una persona porque la pidió o insistió. */
  alPasarAPersona: string | null;
  /** «Mientras nadie del equipo la atiende»: después de dejar el caso al equipo, mientras ninguna asesora lo toma. */
  trasTraspaso: string | null;
  /**
   * «Al volver de una persona»: lo que hace el agente en el primer turno después de que una persona del
   * equipo le devuelve la conversación («Que siga la IA» o «Marcar como pendiente»). Cuándo va, lo decide el código.
   */
  alVolverDePersona: string | null;
  /**
   * «Si pide una promoción que no está vigente»: qué le dice cuando nombra una promoción, un descuento o
   * un código que no está entre las vigentes hoy del módulo «Promociones» (vencida, inexistente, la de una campaña o «me
   * dijeron»). Que no se confirma ni se repite su cifra lo hace cumplir el código del agente; el tono y qué ofrece, el negocio.
   */
  promocionNoVigente?: string | null;
  /**
   * «Nota si pide una promoción que no le aplica»: la nota interna que deja la IA al pasar a una persona a quien pidió una
   * promoción de Promociones que no le aplica. `{promocion}` es cuál (su descripción y a qué aplica) y `{porque}`, por qué
   * no le aplica; los dos los arma el CRM con la promoción encontrada. No la ve el cliente.
   */
  notaPromocionNoAplica?: string | null;
  /**
   * (reuniones del 18 y): el nombre propio con que se presenta la asistente
   * («Clara»). Sin él, sin nombre propio. Con él, sigue diciendo que es la asistente virtual del negocio y nunca
   * lo niega si se lo preguntan. Solo letras y espacios, sin cargos («asesora», «gerente»).
   */
  nombreAsistente?: string | null;
  /**
   * «Si encajan varios servicios»: qué hace cuando el servicio es del catálogo pero ella no lo eligió ni lo
   * confirmó. Que vuelva a llamar la herramienta con el nombre exacto y que no diga que algo quedó apartado lo añade el
   * código (verificación de hechos).
   */
  eligeServicio?: string | null;
  /**
   * «Agendar» del modo de respaldo (la IA sin sus herramientas): la regla 6 del prompt según cómo se agenda (con la agenda
   * de la IA, con una asesora que confirma la hora o sin agenda) y la versión corta de los turnos que no son de agenda. El
   * número y el título («6. Agendar:») los pone el código.
   */
  reglaAgendarConAgenda?: string | null;
  reglaAgendarConAsesora?: string | null;
  reglaAgendarSinAgenda?: string | null;
  reglaAgendarCorta?: string | null;
  /** Naturalidad: ofrecer agendar como mucho una vez cada N mensajes. */
  ofertaCadaMensajes?: number | null;
  /** Naturalidad: largo máximo del primer mensaje, de los demás y de uno que explica un servicio (caracteres). */
  largoPrimerMensaje?: number | null;
  largoMensaje?: number | null;
  largoInformacion?: number | null;
  /** Precio no publicado: en qué vez que lo pide le ofrece una asesora y en cuál la pasa (contando la primera). */
  precioOfreceAsesoraEn?: number | null;
  precioPasaEn?: number | null;
}

/** Los campos de texto que se agregaron a «Comportamiento» con «Mensajes fijos» (se siembran con su valor por defecto). */
export const TEXTOS_COMPORTAMIENTO_AGENTE = ['eligeServicio', 'reglaAgendarConAgenda', 'reglaAgendarConAsesora', 'reglaAgendarSinAgenda', 'reglaAgendarCorta'] as const;
/** Los números de «Comportamiento» (naturalidad y precio insistente), con sus límites. */
export const NUMEROS_COMPORTAMIENTO_AGENTE = ['ofertaCadaMensajes', 'largoPrimerMensaje', 'largoMensaje', 'largoInformacion', 'precioOfreceAsesoraEn', 'precioPasaEn'] as const;
export type NumeroComportamientoAgente = (typeof NUMEROS_COMPORTAMIENTO_AGENTE)[number];

/**
 * lo que no puede llevar el nombre de la asistente: un cargo de una persona del equipo (decir «Soy la gerente
 * Clara» sería hacerse pasar por una persona) ni palabras que nieguen que es una asistente virtual. Sobre el texto sin
 * tildes y en minúsculas.
 */
const CARGO_EN_NOMBRE = /\b(?:asesor|asesora|doctor|doctora|dra|dr|enfermer[oa]|medic[oa]|profesional|recepcionista|coordinador|coordinadora|auxiliar|persona|humano|humana|real)\b/;
/** solo letras (con tildes), espacios, guion o apóstrofo, empezando por letra. */
const FORMA_NOMBRE = /^\p{L}[\p{L} '-]*$/u;

/** R17: la situación que pasa a una persona siempre, la ponga o no el negocio; no se edita). */
export const MOTIVO_TRASPASO_OBLIGATORIO = 'urgencia de salud';

export interface FranjaIa {
  /** 0 domingo … 6 sábado. */
  dia: number;
  /** HH:MM, hora de Bogotá. */
  desde: string;
  hasta: string;
}

export type AtencionAgenteIa = { modo: '24x7' } | { modo: 'franjas'; franjas: FranjaIa[] };

/** un día del horario en que atienden las personas del equipo (0 domingo … 6 sábado, hora de Bogotá). */
export interface DiaAtencionIa {
  dia: number;
  activo: boolean;
  desde: string;
  hasta: string;
}

/**
 * («siempre ajustable en el CRM»): cuándo atienden el chat las personas del equipo. Hasta estaba
 * fijo en el código del agente (`HORARIO_CHAT_PERSONAS`: lunes a viernes de 8:00 a 18:00 y el sábado hasta la 1:00 p. m.).
 * Lo usa el agente para saber si una persona puede atender ahora (seguimientos, la línea «equipo del negocio»), nunca
 * para prometer contacto. Los festivos son los mismos de la agenda (nacionales hasta 2100 y los del negocio).
 */
export interface AtencionPersonasIa {
  /** Los siete días, uno por día. */
  dias: DiaAtencionIa[];
  /** Si atienden también los festivos (por defecto, no). */
  atiendeFestivos: boolean;
}

export interface HorariosIa {
  rafagaEsperaS: number | null;
  atencionAgente: AtencionAgenteIa | null;
  /** el horario de las personas del equipo; `null`: el de siempre (`IA_POR_DEFECTO.horarios.atencionPersonas`). */
  atencionPersonas?: AtencionPersonasIa | null;
  /**
   * el seguimiento cuando el cliente deja de responder (antes fijo en el código del agente y en
   * `AGENTE_SEGUIMIENTO_DESDE_MIN`). Si el seguimiento está encendido lo sigue diciendo el servidor (`AGENTE_SEGUIMIENTO`);
   * qué dice y cuándo, el negocio (cuántas veces no: una por conversación). Cada campo `null`: el de siempre.
   */
  seguimiento?: SeguimientoIa | null;
}

/** el mensaje de seguimiento y cuándo va. */
export interface SeguimientoIa {
  /** Lo que le escribe la IA cuando deja de responder. */
  texto: string | null;
  /** Minutos sin respuesta antes de escribirle. */
  esperaMin: number | null;
  /** Hasta cuántas horas después de la última respuesta de la IA se puede escribir (menos de 24: la ventana de WhatsApp). */
  hastaHoras: number | null;
}

export interface VozIa {
  /**
   * los tres interruptores del negocio (por defecto, los tres prendidos, como antes).
   * Apagado, nada de ese tipo sale al proveedor: `leerFotos` (las fotos y documentos no van a leerse: el agente agradece y
   * pasa la conversación a una persona con nota interna), `transcripcion` (igual con las notas de voz) y `responderConVoz`
   * (el agente responde solo por escrito: ni voz generada ni audios de la biblioteca). Lo que decide el servidor del
   * agente (`AGENTE_VISION`, `AGENTE_VOZ`, `AGENTE_VOZ_TRANSCRIPCION`): `apagado`, el panel no lo prende; `panel`, el
   * panel lo enciende y lo apaga (sin valor publicado, apagado); `encendido`/`produccion`, el panel solo lo apaga (sin
   * valor publicado, prendido).
   */
  leerFotos: boolean | null;
  transcripcion: boolean | null;
  responderConVoz: boolean | null;
  proveedorTranscripcion: ProveedorTranscripcionIa | null;
  proveedorVoz: ProveedorVozIa | null;
}

export interface DatosPersonalesIa {
  plazoRespuestaDiasHabiles: number | null;
  /**
   * el aviso de tratamiento de datos que va en el primer mensaje del chat, sin el enlace (el agente le pega el
   * enlace al final). `null`: el de siempre. Puede usar {{nombreNegocio}}, {{enlacePolitica}} y {{contactoPrivacidad}}.
   * Que el aviso vaya siempre en el primer mensaje es regla dura del código (protección de datos): el negocio cambia
   * las palabras y el enlace, no si va.
   */
  avisoDatos?: string | null;
  /** el enlace de la política de tratamiento de datos (https://). `null`: el de siempre. */
  enlacePolitica?: string | null;
  /** el correo o teléfono al que se dirigen las solicitudes sobre datos personales (se usa en {{contactoPrivacidad}}). `null`: ninguno. */
  contactoPrivacidad?: string | null;
}

export interface DatosParaAgendarIa {
  sinDatosEnRiesgoVital: boolean | null;
  sinDatosEnUrgenciaGrave: boolean | null;
}

/**
 * («que el negocio cambie sola, desde el CRM, todo lo que hoy está fijo en el código»): los datos de la
 * negocio que dice el asistente. Hasta vivían en el código del agente (`motor/negocio.ts`, que ahora los toma de
 * `IA_POR_DEFECTO.negocio`): con un campo vacío, el agente dice el de por defecto, igual que antes.
 */
export interface DatosNegocioIa {
  /** Cómo se llama el negocio cuando el asistente se presenta («asistente virtual de …»). */
  nombre: string | null;
  /** La dirección que dice el asistente cuando preguntan dónde queda. */
  direccion: string | null;
  /** Cómo llegar (indicaciones o un enlace del mapa). Vacío: no lo dice por su cuenta. */
  comoLlegar: string | null;
  /** El teléfono del negocio para llamar. Vacío: no da ningún teléfono. */
  telefono: string | null;
}

/**
 * «Asistente de documentos» (P7): las preguntas en lenguaje natural sobre los documentos del negocio, en «Documentos ›
 * Preguntar a la IA». Apagado por defecto. No lo lee el agente de WhatsApp: lo mira el CRM antes de cada pregunta.
 */
export interface AsistenteDocumentosIa {
  activo: boolean | null;
}

/** «Mensajes fijos › Cómo pide cada dato»: la explicación para la IA y la frase para el cliente en cada trato. */
export interface PedirDatoIa {
  /** Cómo se le explica a la IA lo que falta («su nombre»). */
  modelo: string | null;
  /** Trato cálido («tu nombre»). */
  tu: string | null;
  /** Trato formal («su nombre»). */
  usted: string | null;
  /** Trato personalizado, neutro («el nombre»). */
  neutro: string | null;
}

/**
 * «Mensajes fijos»: lo que la IA escribe tal cual, sin pasar por el modelo (un acuse, un agradecimiento, un cierre) y las
 * frases con que pide cada dato para agendar. Cada campo `null`: el de siempre (`IA_POR_DEFECTO.mensajesFijos`). Cuándo
 * sale cada uno lo decide el código; las palabras, el negocio. Las plantillas del cupo apartado llevan `{cuando}` (el día y
 * la hora) y, según el caso, `{relacion}` (para quién es) o `{para}` (« para tu hija» o nada).
 */
export interface MensajesFijosIa {
  acuseTraspaso: string | null;
  graciasFoto: string | null;
  graciasDocumento: string | null;
  graciasComprobante: string[] | null;
  reenviarArchivo: string | null;
  sinElAnuncio: string | null;
  sinElAnuncioSinNota: string | null;
  datosRecibidos: string | null;
  citaYaConfirmada: string | null;
  queTratamiento: string | null;
  cupoApartado: string | null;
  cupoApartadoBeneficiario: string | null;
  cupoYaApartado: string | null;
  /** 192: cómo pide el abono cuando la cita es a más de los días de la regla del abono (Agenda › Lo que agenda la IA). */
  pedirAbono: string | null;
  pedirDatos: Partial<Record<CampoExigidoIa, Partial<PedirDatoIa>>> | null;
}

/** Los textos sueltos de «Mensajes fijos» (todo menos las variantes del comprobante y cómo pide cada dato). */
export const TEXTOS_MENSAJES_FIJOS = [
  'acuseTraspaso',
  'graciasFoto',
  'graciasDocumento',
  'reenviarArchivo',
  'sinElAnuncio',
  'sinElAnuncioSinNota',
  'datosRecibidos',
  'citaYaConfirmada',
  'queTratamiento',
  'cupoApartado',
  'cupoApartadoBeneficiario',
  'cupoYaApartado',
  'pedirAbono',
] as const;
export type TextoMensajeFijo = (typeof TEXTOS_MENSAJES_FIJOS)[number];

/** Los marcadores que admite cada plantilla del cupo apartado (los obligatorios primero). */
export const MARCADORES_MENSAJE_FIJO: Readonly<Partial<Record<TextoMensajeFijo, { obligatorios: readonly string[]; opcionales: readonly string[] }>>> = {
  cupoApartado: { obligatorios: ['cuando'], opcionales: [] },
  cupoApartadoBeneficiario: { obligatorios: ['cuando', 'relacion'], opcionales: [] },
  cupoYaApartado: { obligatorios: ['cuando'], opcionales: ['para'] },
  pedirAbono: { obligatorios: ['monto'], opcionales: ['cuando'] },
};

/** Una plantilla con sus marcadores (`{cuando}`) reemplazados; un marcador sin valor queda vacío. Pura. */
export function rellenarPlantillaIa(plantilla: string, valores: Readonly<Record<string, string>>): string {
  return plantilla.replace(/\{([a-z]+)\}/g, (_m, k: string) => valores[k] ?? '');
}

export interface SeccionesIa {
  comportamiento: ComportamientoIa | null;
  horarios: HorariosIa | null;
  voz: VozIa | null;
  datosPersonales: DatosPersonalesIa | null;
  datosParaAgendar: DatosParaAgendarIa | null;
  /** «Datos del negocio». */
  negocio: DatosNegocioIa | null;
  asistenteDocumentos: AsistenteDocumentosIa | null;
  mensajesFijos: MensajesFijosIa | null;
}

/** El contenido guardado: cada sección es opcional (ausente = `null` = por defecto). */
export type DocumentoIa = Partial<SeccionesIa>;

//*************************************//
//****  Elementos           ****//
//*************************************//

/** Datos de un servicio del agente (skill). En una clave inicial, `null` = valor por defecto. */
export interface ServicioIa {
  nombre: string | null;
  cuandoAplica: string | null;
  queHace: string | null;
  responsable: string | null;
  etiqueta: string | null;
  mensajeCliente: string | null;
  sigueAtendiendo: boolean | null;
  /**
   * al aplicarlo, la conversación pasa a una persona (su responsable) con la nota, además de la
   * etiqueta. `false`: solo la nota y la etiqueta, sin pasarla. `pideDatos` sigue mandando sobre los datos que se exigen.
   */
  pasaAPersona: boolean | null;
  urgente: boolean | null;
  registra: RegistroServicioIa | null;
  pideDatos: boolean | null;
  palabrasClave: string[] | null;
}

export interface ResponsableIa {
  nombre: string | null;
  tipo: 'persona' | 'equipo' | null;
  chatwootEquipoId: number | null;
  chatwootUsuarioId: number | null;
  horario: FranjaIa[] | null;
  notaHorario: string | null;
}

export interface ValidacionDatoIa {
  tipo: TipoValidacionDato;
  min: number | null;
  max: number | null;
  opciones: string[] | null;
  mensaje: string | null;
}

export interface DatoAgendarIa {
  etiqueta: string | null;
  descripcion: string | null;
  validacion: ValidacionDatoIa | null;
  exigidoPara: { apartar: boolean; traspaso: boolean } | null;
}

export interface DatosElementoIa {
  servicio: ServicioIa;
  responsable: ResponsableIa;
  dato_agendar: DatoAgendarIa;
}

/** Una fila de `ia_elementos`, tal como la lee el backend. */
export interface FilaElementoIa<T extends TipoElementoIa = TipoElementoIa> {
  tipo: T;
  clave: string;
  datos: DatosElementoIa[T];
  activo: boolean;
  orden: number;
}

export interface ServicioEfectivoIa {
  nombre: string;
  cuandoAplica: string;
  queHace: string;
  responsable: string | null;
  etiqueta: string | null;
  mensajeCliente: string | null;
  sigueAtendiendo: boolean;
  pasaAPersona: boolean;
  urgente: boolean;
  registra: RegistroServicioIa | null;
  pideDatos: boolean;
  palabrasClave: string[];
}

export interface ResponsableEfectivoIa {
  nombre: string;
  tipo: 'persona' | 'equipo';
  chatwootEquipoId: number | null;
  chatwootUsuarioId: number | null;
  horario: FranjaIa[] | null;
  notaHorario: string | null;
}

export interface DatoAgendarEfectivoIa {
  etiqueta: string;
  descripcion: string;
  validacion: ValidacionDatoIa;
  exigidoPara: { apartar: boolean; traspaso: boolean };
}

export interface EfectivoElementoIa {
  servicio: ServicioEfectivoIa;
  responsable: ResponsableEfectivoIa;
  dato_agendar: DatoAgendarEfectivoIa;
}

//*************************************//
//****  Valores por defecto   ****//
//*************************************//

interface DefectoElemento<T extends TipoElementoIa> {
  clave: string;
  activo: boolean;
  datos: EfectivoElementoIa[T];
}

/**
 * El comportamiento ACTUAL del agente (agente-ia/src/llm/agente-llm.ts, motor/reglas.ts, turnos/acuse-traspaso.ts y
 * nucleo/configuracion.ts al), redactado por secciones. El agente es el dueño: con un campo `null` usa el
 * suyo; si cambia un texto por defecto, cambia también este, en el mismo PR. El panel lo muestra como guía.
 */
/**
 * el precio de la asesoría con que se siembra una cuenta (`ajustes_cuenta.costo_asesoria_cop`). Su dueño
 * es «Inteligencia artificial › Asesoría» (`PATCH /api/ia/asesoria`); el agente lo lee del CRM en cada turno y usa
 * este valor solo de respaldo si no lo recibe. No se escribe en otro sitio.
 */
export const ASESORIA_POR_DEFECTO_COP = 300_000;

/**
 * `GET /api/ia/chatwoot-destinos`: los equipos y las personas de Chatwoot, para elegir a quién avisa cada
 * responsable (antes se escribía su número). Sin Chatwoot configurado o sin respuesta: `conectado: false` y listas vacías.
 */
export interface DestinosChatwootIa {
  conectado: boolean;
  equipos: { id: number; nombre: string }[];
  personas: { id: number; nombre: string }[];
}

export const IA_POR_DEFECTO: {
  comportamiento: {
    tono: TonoAgente;
    identidad: string;
    asesorar: string;
    agendar: string;
    nuncaHacer: string;
    presentarOpciones: string;
    precioServicio: string;
    insistePrecio: string;
    motivosTraspaso: string[];
    alPasarAPersona: string;
    trasTraspaso: string;
    alVolverDePersona: string;
    promocionNoVigente: string;
    notaPromocionNoAplica: string;
    /** sin nombre propio por defecto (el negocio lo pone en Comportamiento): el campo no va. */
    nombreAsistente?: string | null;
    eligeServicio: string;
    reglaAgendarConAgenda: string;
    reglaAgendarConAsesora: string;
    reglaAgendarSinAgenda: string;
    reglaAgendarCorta: string;
    ofertaCadaMensajes: number;
    largoPrimerMensaje: number;
    largoMensaje: number;
    largoInformacion: number;
    precioOfreceAsesoraEn: number;
    precioPasaEn: number;
  };
  horarios: {
    rafagaEsperaS: number;
    atencionAgente: AtencionAgenteIa;
    atencionPersonas: AtencionPersonasIa;
    seguimiento: { texto: string; esperaMin: number; hastaHoras: number };
  };
  voz: { leerFotos: boolean; transcripcion: boolean; responderConVoz: boolean; proveedorTranscripcion: ProveedorTranscripcionIa; proveedorVoz: ProveedorVozIa };
  datosPersonales: { plazoRespuestaDiasHabiles: number | null; avisoDatos: string; enlacePolitica: string; contactoPrivacidad: string };
  datosParaAgendar: { sinDatosEnRiesgoVital: boolean; sinDatosEnUrgenciaGrave: boolean };
  /** los de `agente-ia/src/motor/negocio.ts` hasta, literales (el agente los toma de aquí). */
  negocio: { nombre: string; direccion: string; comoLlegar: string | null; telefono: string | null };
  asistenteDocumentos: { activo: boolean };
  mensajesFijos: { [K in TextoMensajeFijo]: string } & { graciasComprobante: string[]; pedirDatos: Record<CampoExigidoIa, PedirDatoIa> };
  /** Guía para cargar el horario de la agenda (`agenda_ia_horario`): el backend NO lo escribe solo.. */
  horarioLaboral: { dia: number; activo: boolean; desde: string; hasta: string }[];
  elementos: { [T in TipoElementoIa]: DefectoElemento<T>[] };
} = {
  comportamiento: {
    tono: 'calido',
    identidad:
      'Eres el asistente virtual de Negocio Ejemplo (negocio), por WhatsApp. Atiendes 24/7 y respondes tú mismo. ' +
      'Nunca digas ni insinúes que eres una persona ni uses como propio el nombre de una asesora o de otra persona del equipo; si te preguntan, ' +
      'di con brevedad que eres el asistente virtual del negocio. ' +
      'Escribes como una asesora por WhatsApp: español neutro, claro, con el trato que fija el tono; mensajes cortos (2 o 3 frases, y menos de 600 ' +
      'caracteres si explicas un servicio), en párrafos de 1 o 2 frases. Como mucho una pregunta, al final y solo si hace falta. ' +
      'Como mucho un emoji y ninguno si habla de una queja o del precio. Sin negritas ni enlaces. ' +
      'Saluda solo en tu primer mensaje.',
    asesorar:
      'Tu objetivo es ayudar a la persona a decidir si una asesoría tiene sentido para ella; agendar es el resultado, no el fin de cada mensaje. ' +
      'Primero responde completo lo que pregunta, con la información del negocio. Si cuenta una necesidad, conecta lo que dijo con las ' +
      'opciones del negocio y para qué sirve cada una, sin precios ni promesas de resultado, y haz una sola pregunta para entender mejor ' +
      '(qué espera lograr; nunca datos personales sensibles). Si cuenta una preocupación o un deseo, valídalo primero en una frase corta. ' +
      'Si pregunta el precio de un servicio, explica por qué depende de la asesoría (lo que necesita, el alcance, la cantidad), di el valor de la ' +
      'asesoría publicado en «Asesoría» (nunca lo escribas de memoria), que se abona al servicio bajo términos y condiciones, y qué incluye. Ante una objeción («está caro», «lo voy a pensar»), ' +
      'reconócela en una frase y déjale una salida concreta, sin urgencia falsa. Usa lo que ya dijo: no repitas preguntas ni frases. ' +
      // Agente lo que decía `agente-ia/src/cerebro/instrucciones.ts` y ahora configura el negocio.
      'La gente divaga, bromea, escribe sin tildes y cambia de opinión, de día o de servicio: síguela. Lo que quiere lograr, sea lo que sea, ' +
      'se asesora y se agenda. Una pregunta especializada («¿esto me sirve con mi caso particular?») no ' +
      'se responde con una indicación: dile que eso se revisa en la asesoría y sigue. Si solo quiere información, dásela y ofrece la ' +
      'asesoría una vez, sin insistir.',
    agendar:
      'Ofrece la asesoría solo después de entender su necesidad y resolver su duda, de vez en cuando y con tus palabras; nunca si ya está ' +
      'agendando, ya dio un día o una hora, o dijo que no. Si pide agendar, se agenda de inmediato. La agenda la lleva el sistema: tú no ' +
      'inventas días ni horas; solo apartas el espacio que ella elige y no das una cita por confirmada si el sistema no lo dice. ' +
      'Antes de apartar un cupo o de pasar a una persona, el sistema necesita los ' +
      '«Datos para agendar»; pídelos de forma natural, uno o dos a la vez, sin repetir lo que ya te dijo. Solo se ofrecen espacios dentro ' +
      'del horario laboral del negocio.',
    nuncaHacer:
      'Nunca das el precio de un servicio (solo el de la asesoría). Nunca das diagnósticos, asesoría legal, financiera ni médica personalizada, ' +
      'ni dices si una persona es apta para un servicio: eso lo revisa el profesional en la asesoría (lo ' +
      'general que publica el negocio sí lo das: cómo es, cuánto dura y cuidados generales). Nunca prometes ' +
      'resultados ni inventas datos, cifras, duraciones o promociones; lo que está por confirmar no lo afirmas. Nunca prometes que una ' +
      'persona la va a contactar, a escribir o a llamar. Nunca pasas la conversación a una persona sin los «Datos para agendar», salvo ' +
      'riesgo vital o una emergencia. Nunca ' +
      'pides teléfono, correo ni dirección. Nunca usas ' +
      '«milagroso», «el mejor del mundo», promesas absolutas ni diminutivos infantiles.',
    // Escritos con palabras del negocio, sin nombres de herramientas: el agente añade cuál usar en cada caso
    // (`agente-ia/src/cerebro/frases-herramientas.ts`). Dónde los pone: `agente-ia/src/cerebro/textos-negocio.ts`.
    presentarOpciones:
      'lo que quiere lograr se asesora y se agenda: desde el primer mensaje en que lo plantea, ' +
      'búscalo en el catálogo y preséntale cada opción que corresponda en una línea (qué es); el profesional define en la asesoría y ella elige (si no hay ' +
      'nada para eso, díselo y no agendes). Sin asesoría personalizada, pero nunca le digas que no puedes recomendarle.',
    precioServicio: 'Precios de servicios: solo el que el catálogo marque como decible; si no hay, el profesional lo define en la asesoría.',
    // (135): sin anunciar un traspaso ni prometer contacto.
    insistePrecio: 'díselo con honestidad y dile que, si prefiere, puede hablarlo con una persona del equipo, sin anunciarle un traspaso ni prometerle contacto',
    // R18 (batería de regresión; la 082 los cambia solo donde siguen como los sembró la 081): saldos, pagos y
    // devoluciones, y cambiar una cita que ya tiene, pasan a una persona; al pasarla, qué sigue, sin prometer contacto.
    motivosTraspaso: ['pide una persona', 'pregunta por su saldo, un pago o una devolución', 'quiere cambiar o cancelar una cita que ya tiene'],
    // (batería sobre f58a77; la 084 lo cambia solo donde sigue como lo sembró la 082): qué sigue
    // y cuándo, con el horario real del negocio (la línea «equipo del negocio» del ESTADO), sin prometer contacto.
    // el traspaso es interno.
    alPasarAPersona:
      'el traspaso es interno: no le digas que la pasas con alguien, que su caso quedó con el equipo, quién ni cuándo la atiende, ' +
      'ni le prometas contacto; responde con naturalidad lo que necesita y sigue atendiéndola. Si ella pidió hablar con una ' +
      'persona, confírmale en una frase corta que su pedido quedó.',
    trasTraspaso:
      'tú sigues atendiéndola (responde, informa y, si ella quiere, agenda o deja otra nota para el equipo). No le digas que ya ' +
      'no la puedes atender ni le prometas que alguien la contactará.',
    // (producción, conversación 3441: al volver de la asesora repitió «tu caso quedó con el equipo» y la
    // pasó otra vez por el motivo viejo): el primer turno después de que una persona la devuelve.
    alVolverDePersona:
      'una persona del equipo atendió esta conversación y te la devolvió: lo que motivó el traspaso anterior ya lo atendió ella. ' +
      'Lee lo que hablaron la asesora y el cliente; no repitas lo que la asesora ya dijo ni lo que le dijiste al pasarla (que su caso quedó ' +
      'con el equipo, cuándo lo revisan); retoma desde donde quedaron (si la asesora le ofreció algo y ella respondió, continúa eso) y sigue ' +
      'atendiéndola tú. Pásala otra vez a una persona solo si en lo nuevo hay un motivo (vuelve a pedir una persona, una urgencia de salud…).',
    // las campañas salen por la 304 y a la respuesta la atiende la IA. Una promoción que ella nombra y no
    // está entre las que le aplican hoy en el módulo «Promociones» (la 103 sembró «dile que no está vigente hoy»).
    // (121, que lo siembra con este texto donde seguía el de la 103; igual a `ia_promocion_121()`): no se la niega
    // (puede ser un cliente que aún no está en «Clientes», o una campaña que salió por fuera del CRM): lo confirma con el
    // equipo. Que la conversación pase de verdad a una persona lo pide la regla fija del agente (`H-REGLA-PROMOCIONES`).
    promocionNoVigente:
      'no se la niegues ni digas que no está vigente, que ya pasó o que no existe, y tampoco la confirmes ni repitas lo que ' +
      'ofrecía. Dile con amabilidad que lo estás revisando, sin anunciarle un traspaso ni prometerle contacto. Si ' +
      'hay promociones vigentes que sí apliquen a lo que busca, cuéntale esas.',
    // La nota interna al pasarla a una persona por una promoción que no le aplica (no se siembra: sin valor, esta).
    notaPromocionNoAplica: 'Pidió la promoción {promocion}, que no le aplica porque {porque}. No se le negó ni se le confirmó: revisa con ella las condiciones.',
    // Lo que el agente tenía en su código (la nota de cuando ella no eligió el servicio, la regla 6 del modo de
    // respaldo, los límites de naturalidad y el conteo del precio insistente), literal: la 176 lo siembra así.
    eligeServicio:
      'Ni tú ni el sistema eligen el servicio por ella: solo se registra el que ELLA eligió o confirmó. Si encajan varios del catálogo con lo que quiere mejorar, ' +
      'preséntaselos (qué es cada uno, en una línea; el profesional define en la asesoría) y pregúntale cuál quiere; si es uno solo, confírmalo con ella.',
    reglaAgendarConAgenda:
      'la agenda la lleva el sistema, no tú. Si ya dijo que quiere agendar, deja la nota de agendar: en ese mismo mensaje, justo después de lo que escribas, el sistema sigue con la agenda (le muestra los espacios libres o le pregunta lo que falta). Tú no inventas días ni horas, no pides datos y no reservas ni confirmas citas; y no le cuentes lo que hará el sistema ni qué pasará con su cita (ni notas, ni reservas, ni confirmaciones, ni quién la confirma): eso se lo dicen los mensajes del sistema. En ese mensaje responde solo lo que preguntó; si no preguntó nada, agradece en una frase corta. Cuando el sistema te pase los espacios libres, escríbelos todos tal cual, con su día y su hora, y pregúntale cuál prefiere. Ofrécele agendar solo de vez en cuando, cuando ya resolviste sus dudas, y con tus palabras; nunca si ya está agendando, ya dio un día o una hora, o dijo que no.',
    reglaAgendarConAsesora:
      'no reservas ni confirmas citas y nunca das ni prometes una hora exacta (no tienes la agenda: la hora la confirma el negocio después). Cuando quiera agendar, el sistema te dice qué pedirle: el día y la franja (mañana o tarde) y, después, los datos de su perfil de salud; pide solo eso y nunca lo que ya te dijo. Ofrécele agendar solo de vez en cuando, cuando ya resolviste sus dudas, y con tus palabras; nunca si ya está agendando, ya dio un día o una franja, o dijo que no. Si ya dijo que quiere agendar, pregúntale qué día y en qué franja le sirve y deja la nota de agendar con lo que te dijo. Nunca digas que el equipo le escribirá para coordinar.',
    reglaAgendarSinAgenda:
      'no reservas ni confirmas citas, no ofreces días ni horas y no pides tú los datos para agendar (de eso se encarga el sistema). Ofrécele agendar solo de vez en cuando, cuando ya resolviste sus dudas, y con tus palabras (por ejemplo, preguntándole qué día de la semana le quedaría bien para la asesoría); nunca si ya está agendando, ya dio un día o una hora, o dijo que no. Si ya dijo que quiere agendar, deja la nota de agendar con lo que te dijo.',
    reglaAgendarCorta:
      'no inventas días ni horas, no pides datos y no reservas ni confirmas citas (lo hace el sistema). Si dice que quiere agendar, deja la nota de agendar: el sistema sigue con la agenda justo después de tu mensaje; no le cuentes lo que hará el sistema ni qué pasará con su cita.',
    ofertaCadaMensajes: 4,
    largoPrimerMensaje: 350,
    largoMensaje: 300,
    largoInformacion: 600,
    precioOfreceAsesoraEn: 2,
    precioPasaEn: 3,
  },
  // el horario de las personas es el que tenía el agente en el código (`HORARIO_CHAT_PERSONAS`: «a la 1 se deja
  // de recibir personas, a las 2 cierran»), y el seguimiento, el de `turnos/seguimiento.ts` (`TEXTO_SEGUIMIENTO`, 180 minutos
  // de `AGENTE_SEGUIMIENTO_DESDE_MIN` y hasta 22 horas), literales.
  horarios: {
    rafagaEsperaS: 8,
    atencionAgente: { modo: '24x7' },
    atencionPersonas: {
      dias: [
        { dia: 0, activo: false, desde: '08:00', hasta: '18:00' },
        { dia: 1, activo: true, desde: '08:00', hasta: '18:00' },
        { dia: 2, activo: true, desde: '08:00', hasta: '18:00' },
        { dia: 3, activo: true, desde: '08:00', hasta: '18:00' },
        { dia: 4, activo: true, desde: '08:00', hasta: '18:00' },
        { dia: 5, activo: true, desde: '08:00', hasta: '18:00' },
        { dia: 6, activo: true, desde: '08:00', hasta: '13:00' },
      ],
      atiendeFestivos: false,
    },
    seguimiento: { texto: '¿Pudiste ver la información? Si quieres, te cuento cómo es la asesoría 💕', esperaMin: 180, hastaHoras: 22 },
  },
  // los tres interruptores prendidos, como atendía el agente antes de tenerlos (la 072 ya publicó la transcripción en sí).
  voz: { leerFotos: true, transcripcion: true, responderConVoz: true, proveedorTranscripcion: 'elevenlabs', proveedorVoz: 'elevenlabs' },
  // el aviso y el enlace que tenía el agente en el código (`AVISO_DATOS` y `DATOS_NEGOCIO.politicaDatos`), literales.
  datosPersonales: {
    plazoRespuestaDiasHabiles: null,
    avisoDatos: 'Al escribir por este chat se acepta la política de datos de {{nombreNegocio}}:',
    enlacePolitica: 'https://ejemplo.com/politica-de-datos',
    contactoPrivacidad: '',
  },
  datosParaAgendar: { sinDatosEnRiesgoVital: true, sinDatosEnUrgenciaGrave: true },
  // lo que decía el agente hasta hoy (web del negocio y conversaciones del 4-5 nov, AUD-IA). Sin «cómo llegar»
  // ni teléfono: hoy no los dice por su cuenta (cómo llegar sale del tema «negocio-como-llegar» del conocimiento).
  negocio: { nombre: 'Negocio Ejemplo', direccion: 'Calle 1 # 2-3, Ciudad', comoLlegar: null, telefono: null },
  // Apagado hasta que el negocio lo encienda y publique.
  asistenteDocumentos: { activo: false },
  // Los textos que el agente tenía en su código, literales (la 176 los siembra así: desplegar no cambia lo que dice).
  mensajesFijos: {
    acuseTraspaso: 'Recibimos tu mensaje 🌸',
    graciasFoto: '¡Gracias por la foto! 🌸',
    graciasDocumento: '¡Gracias! 🌸 Lo recibí y lo estamos revisando.',
    graciasComprobante: [
      '¡Gracias! Recibimos tu comprobante y lo estamos revisando 🌸',
      '¡Gracias por enviarlo! Ya tenemos tu comprobante y lo estamos revisando 🌸',
      'Recibimos tu comprobante, ¡gracias! 🌸 Lo estamos revisando.',
    ],
    reenviarArchivo: 'No pude abrir el archivo que me enviaste 🌸 ¿Me lo reenvías como foto o captura de pantalla?',
    sinElAnuncio: 'Listo, quedó anotado 🌸',
    sinElAnuncioSinNota: '¿En qué más puedo ayudar? 🌸',
    datosRecibidos: '¡Gracias! Ya tengo tus datos para la asesoría. La cita queda pendiente de confirmación según la agenda disponible.',
    citaYaConfirmada: 'Tu asesoría ya quedó agendada 🌸 Si necesitas algo más, aquí estoy.',
    queTratamiento: 'Con gusto 🌸 Cuéntame, ¿qué te gustaría mejorar o qué servicio te interesa? Así te doy la información.',
    cupoApartado: 'Te dejé apartado el cupo de {cuando}; la cita queda pendiente de confirmación del negocio',
    cupoApartadoBeneficiario: 'Te dejé apartado el cupo de {cuando} para tu {relacion}; queda pendiente de confirmación del negocio',
    cupoYaApartado: 'Listo, quedó así: {cuando}{para}, pendiente de confirmación del negocio 🌸',
    pedirAbono: 'Para dejar confirmada tu asesoría del {cuando} te pedimos un abono de {monto}. Cuando nos envíes el comprobante, el equipo lo revisa y con eso tu cita queda confirmada 🌸',
    pedirDatos: {
      nombres: { modelo: 'su nombre', tu: 'tu nombre', usted: 'su nombre', neutro: 'el nombre' },
      apellidos: { modelo: 'su apellido', tu: 'tus apellidos', usted: 'sus apellidos', neutro: 'los apellidos' },
      tipoDocumento: { modelo: 'el tipo de documento (CC, CE, PA, PPT)', tu: 'tu tipo de documento (CC, CE, PA o PPT)', usted: 'su tipo de documento (CC, CE, PA o PPT)', neutro: 'el tipo de documento (CC, CE, PA o PPT)' },
      numeroDocumento: { modelo: 'el número de documento', tu: 'tu número de documento', usted: 'su número de documento', neutro: 'el número de documento' },
      edad: { modelo: 'su edad en años (un número)', tu: 'tu edad', usted: 'su edad', neutro: 'la edad' },
      servicio: { modelo: 'el servicio que le interesa (de los del catálogo)', tu: 'qué servicio te interesa valorar', usted: 'qué servicio le interesa valorar', neutro: 'el servicio que interesa valorar' },
    },
  },
  horarioLaboral: [
    { dia: 0, activo: false, desde: '08:00', hasta: '18:00' },
    { dia: 1, activo: true, desde: '08:00', hasta: '18:00' },
    { dia: 2, activo: true, desde: '08:00', hasta: '18:00' },
    { dia: 3, activo: true, desde: '08:00', hasta: '18:00' },
    { dia: 4, activo: true, desde: '08:00', hasta: '18:00' },
    { dia: 5, activo: true, desde: '08:00', hasta: '18:00' },
    // [: sábado 8:00–14:00, pendiente de confirmación escrita de gerencia] (antes en agente-ia/src/motor/negocio.ts)
    { dia: 6, activo: true, desde: '08:00', hasta: '14:00' },
  ],
  elementos: {
    servicio: [
      {
        clave: 'comprobante-pago',
        activo: true,
        datos: {
          nombre: 'Comprobante de pago',
          cuandoAplica:
            'El cliente envía en imagen o PDF el comprobante de un pago. Si solo dice que ya pagó o abonó, no aplica: ' +
            'pídele amablemente el comprobante (foto, captura o PDF) y no pases la conversación por eso.',
          queHace:
            'No puedes verificar pagos ni confirmar que un pago llegó: lo revisa una persona. Deja una nota para la persona responsable de pagos con lo que envió y pon la etiqueta; ' +
            'la conversación pasa a esa persona para revisarlo. Dile al cliente que lo recibiste y que el equipo lo verifica, sin darlo por pagado ni dar la cita por confirmada. ' +
            'Después sigue atendiendo cualquier otra duda que tenga.',
          responsable: 'pagos',
          etiqueta: 'pago-por-verificar',
          mensajeCliente: 'Recibí tu comprobante 🌸 Quedó anotado para que el equipo de pagos lo verifique. ¿Te ayudo con algo más mientras tanto?',
          sigueAtendiendo: true,
          pasaAPersona: true,
          urgente: true,
          registra: null,
          pideDatos: false,
          palabrasClave: ['comprobante', 'pago', 'transferencia', 'consignación', 'abono'],
        },
      },
      {
        clave: 'solicitud-datos',
        activo: true,
        datos: {
          nombre: 'Solicitud sobre sus datos personales',
          cuandoAplica: 'El cliente pide revocar la autorización para tratar sus datos, no recibir publicidad, no ser contactada o que se supriman sus datos.',
          queHace:
            'Confirma en una frase lo que entendiste que pide. Registra la solicitud de datos con su tipo y avisa a la persona responsable de datos personales. ' +
            'Dile que quedó registrada y que el negocio le responde en el plazo de ley; si el negocio configuró el plazo, dilo con esa cifra. No le ofrezcas nada más.',
          responsable: 'datos-personales',
          etiqueta: 'solicitud-datos',
          mensajeCliente: 'Entendido: quedó registrada tu solicitud sobre tus datos. El negocio te responde dentro del plazo de ley.',
          sigueAtendiendo: false,
          pasaAPersona: false,
          urgente: false,
          registra: 'solicitud_datos',
          pideDatos: false,
          palabrasClave: ['datos', 'autorización', 'publicidad', 'no me escriban', 'borrar mis datos', 'suprimir'],
        },
      },
      {
        clave: 'crisis',
        activo: true,
        datos: {
          nombre: 'Crisis o riesgo vital',
          // (reunión, E3-60): también dicha a medias; avisa a una persona con una nota URGENTE.
          // Cambio de: la IA no se calla, sigue acompañándola. Si el negocio pone «Después,
          // sigue atendiendo» en No, la IA deja de responder en esa conversación hasta que alguien pulse «Que siga la IA».
          cuandoAplica:
            'La persona habla de quitarse la vida, de hacerse daño o de estar en peligro, también a medias («ya no sé para qué sigo»).',
          queHace:
            'Responde con calidez y sin juzgar. Si está en peligro ahora, que llame a la línea de emergencias de su país; si habla de hacerse daño, que busque ayuda profesional de inmediato. ' +
            'No le pidas datos ni la lleves a la asesoría. Deja una nota URGENTE al equipo y dile que ya le avisaste a una persona del equipo para que también la acompañe. ' +
            'Mientras la conversación siga contigo, acompáñala: no la cortes ni la dejes sin respuesta.',
          responsable: 'especializado',
          etiqueta: 'urgente',
          mensajeCliente:
            'Gracias por contármelo. Si estás en peligro ahora, llama a la línea de emergencias de tu país. Ya le estoy avisando a una persona del equipo.',
          sigueAtendiendo: true,
          pasaAPersona: true,
          urgente: true,
          registra: null,
          pideDatos: false,
          palabrasClave: ['crisis', 'riesgo vital', 'hacerme daño', 'quitarme la vida'],
        },
      },
      {
        clave: 'sintoma-post-servicio',
        activo: true,
        datos: {
          nombre: 'Problema urgente con un servicio recibido',
          cuandoAplica: 'El cliente cuenta un problema, una falla o una complicación urgente con un servicio que ya recibió.',
          queHace:
            'No des diagnósticos ni indicaciones personalizadas. Dile que es importante que la atiendan ya y que, si es una emergencia, busque ayuda de inmediato. Deja una nota al equipo para que la contacte.',
          responsable: 'especializado',
          etiqueta: 'consulta-urgente',
          mensajeCliente: 'Por lo que me cuentas, es importante que te atiendan ya. Si es una emergencia, busca ayuda de inmediato. Ya le estoy avisando al equipo del negocio.',
          sigueAtendiendo: true,
          pasaAPersona: false,
          urgente: true,
          registra: null,
          pideDatos: false,
          palabrasClave: ['problema', 'falla', 'complicación', 'urgente', 'accidente', 'no funciona', 'urgencia'],
        },
      },
      {
        clave: 'pide-persona',
        activo: true,
        datos: {
          nombre: 'Pide hablar con una persona',
          cuandoAplica: 'El cliente pide explícitamente hablar con una persona o con una asesora.',
          queHace:
            'Antes de pasarla, mira en su ficha qué «Datos para agendar» faltan. Si falta alguno, explícale en una frase que los necesitas para pasar su ' +
            'conversación a una persona del equipo y pídeselos, uno o dos a la vez. Con los datos completos, pasa la conversación, díselo sin prometer ' +
            'que la van a contactar ni cuándo, y sigue atendiendo sus dudas. Solo con riesgo vital o una emergencia se pasa sin datos. ' +
            'El precio, «lo voy a pensar», la ubicación, el horario o una duda que no entendiste no son motivo.',
          responsable: 'agenda',
          etiqueta: null,
          mensajeCliente: 'Con gusto 🌸 Para pasar tu conversación a una persona del equipo necesito primero unos datos. ¿Me compartes tus nombres y apellidos?',
          sigueAtendiendo: true,
          pasaAPersona: false,
          urgente: false,
          registra: null,
          pideDatos: true,
          palabrasClave: ['asesora', 'persona', 'humano', 'hablar con alguien'],
        },
      },
      {
        clave: 'queja',
        activo: true,
        datos: {
          nombre: 'Queja',
          cuandoAplica: 'El cliente expresa una queja o una inconformidad con la atención, con un servicio o con el negocio.',
          queHace: 'Discúlpate con calidez, pregúntale qué necesita y deja una nota a la persona responsable de quejas con el resumen.',
          responsable: 'quejas',
          etiqueta: 'queja',
          mensajeCliente: null,
          sigueAtendiendo: true,
          pasaAPersona: false,
          urgente: false,
          registra: null,
          pideDatos: false,
          palabrasClave: ['queja', 'reclamo', 'inconforme', 'molesta', 'mala atención'],
        },
      },
      {
        // (reunión, E3-60): una amenaza de demanda o de denuncia avisa a una persona («Quejas», URGENTE).
        // Cambio de: la IA sigue atendiendo, sin discutir el caso. Lo reconoce el modelo
        // («Cuándo aplica»); el código ejecuta lo que dice el protocolo (con «Sigue atendiendo» en No, la IA deja de responder).
        clave: 'amenaza-legal',
        activo: true,
        datos: {
          nombre: 'Amenaza de demanda o denuncia',
          cuandoAplica:
            'Dice que va a demandar o denunciar al negocio o a alguien del equipo, o acudir a un abogado o a la Superintendencia de Salud.',
          queHace:
            'No discutas el caso, no des explicaciones, no admitas ni niegues responsabilidad y no le ofrezcas nada. Dile con respeto que ya le ' +
            'avisaste a una persona del equipo del negocio para que revise su caso. Deja la nota con lo que dijo, sin opinar. Si vuelve sobre el ' +
            'caso, dile que ya lo revisa una persona del equipo, sin discutirlo; si pregunta otra cosa, respóndela con normalidad.',
          responsable: 'quejas',
          etiqueta: 'riesgo-legal',
          mensajeCliente: 'Entiendo la molestia. Ya le avisé a una persona del equipo del negocio para que revise el caso.',
          sigueAtendiendo: true,
          pasaAPersona: true,
          urgente: true,
          registra: null,
          pideDatos: false,
          palabrasClave: ['demanda', 'demandar', 'denuncia', 'denunciar', 'abogado', 'supersalud', 'superintendencia'],
        },
      },
    ],
    responsable: [
      { clave: 'pagos', activo: true, datos: { nombre: 'Pagos', tipo: 'equipo', chatwootEquipoId: null, chatwootUsuarioId: null, horario: null, notaHorario: null } },
      { clave: 'datos-personales', activo: true, datos: { nombre: 'Datos personales', tipo: 'persona', chatwootEquipoId: null, chatwootUsuarioId: null, horario: null, notaHorario: null } },
      { clave: 'especializado', activo: true, datos: { nombre: 'Atención especializada', tipo: 'equipo', chatwootEquipoId: null, chatwootUsuarioId: null, horario: null, notaHorario: null } },
      { clave: 'quejas', activo: true, datos: { nombre: 'Quejas', tipo: 'persona', chatwootEquipoId: null, chatwootUsuarioId: null, horario: null, notaHorario: null } },
      { clave: 'agenda', activo: true, datos: { nombre: 'Agenda', tipo: 'equipo', chatwootEquipoId: null, chatwootUsuarioId: null, horario: null, notaHorario: null } },
    ],
    dato_agendar: [
      dato('nombres', 'Nombres', 'Los nombres de la persona que se va a atender, como aparecen en su documento.', { tipo: 'texto', min: 2, max: 80 }),
      dato('apellidos', 'Apellidos', 'Los apellidos de la persona que se va a atender, como aparecen en su documento.', { tipo: 'texto', min: 2, max: 80 }),
      dato(
        'tipoDocumento',
        'Tipo de documento',
        'CC (cédula de ciudadanía), CE (cédula de extranjería), PA (pasaporte), TI (tarjeta de identidad) o RC (registro civil).',
        {
          tipo: 'opcion',
          opciones: [...TIPOS_DOCUMENTO_FICHA_IA],
        },
      ),
      dato('numeroDocumento', 'Número de documento', 'El número del documento, sin puntos ni espacios. Es para crear su perfil.', { tipo: 'documento' }),
      dato('edad', 'Edad', 'La edad en años de la persona que se va a atender.', {
        tipo: 'entero',
        min: 1,
        max: 120,
      }),
      dato('servicioInteres', 'Servicio', 'El servicio del catálogo del negocio que le interesa.', { tipo: 'texto', min: 2, max: 120 }),
      // El día y la hora no van: los trae el cupo que ella elige (DATOS_DEL_CUPO).
    ],
  },
};

function dato(
  clave: string,
  etiqueta: string,
  descripcion: string,
  validacion: Partial<ValidacionDatoIa> & { tipo: TipoValidacionDato },
): DefectoElemento<'dato_agendar'> {
  return {
    clave,
    activo: true,
    datos: {
      etiqueta,
      descripcion,
      validacion: { min: null, max: null, opciones: null, mensaje: null, ...validacion },
      exigidoPara: { apartar: true, traspaso: true },
    },
  };
}

//*************************************//
//****  Validación          ****//
//*************************************//

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return !!valor && typeof valor === 'object' && !Array.isArray(valor);
}

/** Texto opcional: recorta; vacío → null; fuera de rango → detalle. */
function texto(valor: unknown, campo: string, min: number, max: number, detalles: DetalleCampo[]): string | null {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== 'string') {
    detalles.push({ campo, mensaje: 'Debe ser texto.' });
    return null;
  }
  const limpio = valor.trim();
  if (!limpio) return null;
  if (limpio.length < min || limpio.length > max) detalles.push({ campo, mensaje: `Entre ${min} y ${max} caracteres, o vacío para usar el valor por defecto.` });
  return limpio;
}

function booleanoONulo(valor: unknown, campo: string, detalles: DetalleCampo[]): boolean | null {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== 'boolean') {
    detalles.push({ campo, mensaje: 'Sí, no o vacío (por defecto).' });
    return null;
  }
  return valor;
}

function enteroONulo(valor: unknown, campo: string, min: number, max: number, detalles: DetalleCampo[]): number | null {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== 'number' || !Number.isInteger(valor) || valor < min || valor > max) {
    detalles.push({ campo, mensaje: `Un número entero entre ${min} y ${max}, o vacío para usar el valor por defecto.` });
    return null;
  }
  return valor;
}

function deLista<T extends string>(valor: unknown, lista: readonly T[], campo: string, detalles: DetalleCampo[]): T | null {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== 'string' || !(lista as readonly string[]).includes(valor)) {
    detalles.push({ campo, mensaje: `Uno de: ${lista.join(', ')}, o vacío.` });
    return null;
  }
  return valor as T;
}

function listaTextos(valor: unknown, campo: string, maxItems: number, maxLargo: number, detalles: DetalleCampo[]): string[] | null {
  if (valor === undefined || valor === null) return null;
  if (!Array.isArray(valor) || valor.some(v => typeof v !== 'string')) {
    detalles.push({ campo, mensaje: 'Debe ser una lista de textos.' });
    return null;
  }
  const vistos = new Set<string>();
  const salida: string[] = [];
  for (const crudo of valor as string[]) {
    const limpio = crudo.replace(/\s+/g, ' ').trim();
    if (!limpio || vistos.has(limpio.toLowerCase())) continue;
    if (limpio.length > maxLargo) {
      detalles.push({ campo, mensaje: `Cada elemento, hasta ${maxLargo} caracteres.` });
      continue;
    }
    vistos.add(limpio.toLowerCase());
    salida.push(limpio);
  }
  if (salida.length > maxItems) detalles.push({ campo, mensaje: `Hasta ${maxItems} elementos.` });
  return salida.length ? salida : null;
}

function minutos(hora: string): number {
  const [h, m] = hora.split(':');
  return Number(h) * 60 + Number(m);
}

function franjas(valor: unknown, campo: string, detalles: DetalleCampo[]): FranjaIa[] | null {
  if (valor === undefined || valor === null) return null;
  if (!Array.isArray(valor)) {
    detalles.push({ campo, mensaje: 'Debe ser una lista de franjas.' });
    return null;
  }
  const { min, max } = LIMITES_IA.franjas;
  if (valor.length < min || valor.length > max) detalles.push({ campo, mensaje: `Entre ${min} y ${max} franjas.` });
  const salida: FranjaIa[] = [];
  valor.forEach((crudo, i) => {
    const ruta = `${campo}[${i}]`;
    if (!esObjeto(crudo)) {
      detalles.push({ campo: ruta, mensaje: 'Cada franja necesita día, hora de inicio y hora de fin.' });
      return;
    }
    const dia = crudo.dia;
    const desde = typeof crudo.desde === 'string' ? crudo.desde.trim() : '';
    const hasta = typeof crudo.hasta === 'string' ? crudo.hasta.trim() : '';
    if (typeof dia !== 'number' || !Number.isInteger(dia) || dia < 0 || dia > 6) detalles.push({ campo: `${ruta}.dia`, mensaje: 'Elige un día de domingo a sábado.' });
    if (!HORA.test(desde)) detalles.push({ campo: `${ruta}.desde`, mensaje: 'Usa una hora como 08:00.' });
    if (!HORA.test(hasta)) detalles.push({ campo: `${ruta}.hasta`, mensaje: 'Usa una hora como 08:00.' });
    if (HORA.test(desde) && HORA.test(hasta) && minutos(hasta) <= minutos(desde)) detalles.push({ campo: ruta, mensaje: '«Hasta» debe ser después de «desde».' });
    salida.push({ dia: typeof dia === 'number' ? dia : 0, desde, hasta });
  });
  return salida;
}

function validarComportamiento(valor: Record<string, unknown>, detalles: DetalleCampo[]): ComportamientoIa {
  const { min, max } = LIMITES_IA.textoComportamiento;
  const s = LIMITES_IA.textoSituacion;
  const m = LIMITES_IA.motivosTraspaso;
  // La urgencia de salud la pone siempre el agente: escrita aquí, sobra (no se repite en la lista).
  const motivos = listaTextos(valor.motivosTraspaso, 'motivosTraspaso', m.max, m.largo, detalles)?.filter(t => t.toLowerCase() !== MOTIVO_TRASPASO_OBLIGATORIO);
  return {
    tono: deLista(valor.tono, TONOS_AGENTE, 'tono', detalles),
    identidad: texto(valor.identidad, 'identidad', min, max, detalles),
    asesorar: texto(valor.asesorar, 'asesorar', min, max, detalles),
    agendar: texto(valor.agendar, 'agendar', min, max, detalles),
    nuncaHacer: texto(valor.nuncaHacer, 'nuncaHacer', min, max, detalles),
    presentarOpciones: texto(valor.presentarOpciones, 'presentarOpciones', s.min, s.max, detalles),
    precioServicio: texto(valor.precioServicio, 'precioServicio', s.min, s.max, detalles),
    insistePrecio: texto(valor.insistePrecio, 'insistePrecio', s.min, s.max, detalles),
    motivosTraspaso: motivos?.length ? motivos : null,
    alPasarAPersona: texto(valor.alPasarAPersona, 'alPasarAPersona', s.min, s.max, detalles),
    trasTraspaso: texto(valor.trasTraspaso, 'trasTraspaso', s.min, s.max, detalles),
    alVolverDePersona: texto(valor.alVolverDePersona, 'alVolverDePersona', s.min, s.max, detalles),
    promocionNoVigente: texto(valor.promocionNoVigente, 'promocionNoVigente', s.min, s.max, detalles),
    // Solo va con valor (sin él, la de siempre), como un documento anterior a este campo.
    ...conNotaPromocionNoAplica(notaPromocionNoAplica(valor.notaPromocionNoAplica, detalles)),
    // sin nombre, el campo no va (como un documento anterior a): la asistente se presenta sin nombre propio.
    ...conNombreAsistente(nombreAsistente(valor.nombreAsistente, detalles)),
    // Los que se agregaron con «Mensajes fijos»: solo van con valor (sin él, el de siempre).
    ...textosYNumerosDelAgente(valor, detalles),
  };
}

/** Límites de cada número de «Comportamiento» (naturalidad y precio insistente). */
const LIMITES_NUMERO_COMPORTAMIENTO: Readonly<Record<NumeroComportamientoAgente, { min: number; max: number }>> = {
  ofertaCadaMensajes: LIMITES_IA.ofertaCadaMensajes,
  largoPrimerMensaje: LIMITES_IA.largoMensaje,
  largoMensaje: LIMITES_IA.largoMensaje,
  largoInformacion: LIMITES_IA.largoMensaje,
  precioOfreceAsesoraEn: LIMITES_IA.precioInsistencia,
  precioPasaEn: LIMITES_IA.precioInsistencia,
};

/** Los textos y números de «Comportamiento» que se agregaron con «Mensajes fijos», solo los que traen valor. Pura. */
function textosYNumerosDelAgente(valor: Record<string, unknown>, detalles: DetalleCampo[]): Partial<ComportamientoIa> {
  const salida: Record<string, unknown> = {};
  const s = LIMITES_IA.textoSituacion;
  const l = LIMITES_IA.reglaAgendar;
  for (const clave of TEXTOS_COMPORTAMIENTO_AGENTE) {
    const lim = clave === 'eligeServicio' ? s : l;
    const t = texto(valor[clave], clave, lim.min, lim.max, detalles);
    if (t !== null) salida[clave] = t;
  }
  for (const clave of NUMEROS_COMPORTAMIENTO_AGENTE) {
    const { min, max } = LIMITES_NUMERO_COMPORTAMIENTO[clave];
    const n = enteroONulo(valor[clave], clave, min, max, detalles);
    if (n !== null) salida[clave] = n;
  }
  const ofrece = (salida.precioOfreceAsesoraEn as number | undefined) ?? IA_POR_DEFECTO.comportamiento.precioOfreceAsesoraEn;
  const pasa = (salida.precioPasaEn as number | undefined) ?? IA_POR_DEFECTO.comportamiento.precioPasaEn;
  if (pasa <= ofrece) detalles.push({ campo: 'precioPasaEn', mensaje: 'La pasa a una asesora después de ofrecérsela: tiene que ser una vez más tarde.' });
  return salida as Partial<ComportamientoIa>;
}

/** Los marcadores de una plantilla (`{cuando}` → `cuando`). Pura. */
function marcadoresDe(t: string): string[] {
  return [...t.matchAll(/\{([^{}]*)\}/g)].map(m => m[1]!);
}

/** «Mensajes fijos»: cada texto con su tamaño; las plantillas del cupo, con sus marcadores. Pura. */
function validarMensajesFijos(valor: Record<string, unknown>, detalles: DetalleCampo[]): MensajesFijosIa {
  const L = LIMITES_IA;
  const salida = {} as Record<TextoMensajeFijo, string | null>;
  for (const clave of TEXTOS_MENSAJES_FIJOS) {
    const t = texto(valor[clave], clave, L.mensajeFijo.min, L.mensajeFijo.max, detalles);
    const marcas = MARCADORES_MENSAJE_FIJO[clave];
    if (t !== null) {
      const usados = marcadoresDe(t);
      const validos = marcas ? [...marcas.obligatorios, ...marcas.opcionales] : [];
      const raros = usados.filter(m => !validos.includes(m));
      if (raros.length) {
        detalles.push({
          campo: clave,
          mensaje: validos.length ? `Solo se puede usar ${validos.map(m => `{${m}}`).join(' y ')}.` : 'Este mensaje no lleva marcadores entre llaves.',
        });
      } else if (marcas) {
        const faltan = marcas.obligatorios.filter(m => !usados.includes(m));
        if (faltan.length) detalles.push({ campo: clave, mensaje: `Tiene que llevar ${faltan.map(m => `{${m}}`).join(' y ')}.` });
      }
    }
    salida[clave] = t;
  }
  const g = L.graciasComprobante;
  const variantes = listaTextos(valor.graciasComprobante, 'graciasComprobante', g.max, g.largo, detalles);
  for (const v of variantes ?? []) if (v.length < L.mensajeFijo.min) detalles.push({ campo: 'graciasComprobante', mensaje: `Cada mensaje, al menos ${L.mensajeFijo.min} caracteres.` });
  return { ...salida, graciasComprobante: variantes, pedirDatos: validarPedirDatos(valor.pedirDatos, detalles) };
}

/** «Cómo pide cada dato»: solo los datos fijos y sus cuatro frases; lo vacío, el de siempre. Pura. */
function validarPedirDatos(valor: unknown, detalles: DetalleCampo[]): MensajesFijosIa['pedirDatos'] {
  if (valor === undefined || valor === null) return null;
  if (!esObjeto(valor)) {
    detalles.push({ campo: 'pedirDatos', mensaje: 'Debe ser un objeto con un dato por clave.' });
    return null;
  }
  const { min, max } = LIMITES_IA.pedirDato;
  const salida: Partial<Record<CampoExigidoIa, Partial<PedirDatoIa>>> = {};
  for (const [campo, crudo] of Object.entries(valor)) {
    if (!(CAMPOS_EXIGIDOS_IA as readonly string[]).includes(campo)) {
      detalles.push({ campo: `pedirDatos.${campo}`, mensaje: 'Ese dato no está en la lista de datos para agendar.' });
      continue;
    }
    if (crudo === null || crudo === undefined) continue;
    if (!esObjeto(crudo)) {
      detalles.push({ campo: `pedirDatos.${campo}`, mensaje: 'Debe traer modelo, tu, usted y neutro.' });
      continue;
    }
    const d: Partial<PedirDatoIa> = {};
    for (const k of ['modelo', 'tu', 'usted', 'neutro'] as const) {
      const t = texto(crudo[k], `pedirDatos.${campo}.${k}`, min, max, detalles);
      if (t !== null) d[k] = t;
    }
    if (Object.keys(d).length) salida[campo as CampoExigidoIa] = d;
  }
  return Object.keys(salida).length ? salida : null;
}

/** `{ nombreAsistente }` solo con un nombre; sin él, nada. Pura. */
function conNombreAsistente(nombre: string | null): { nombreAsistente?: string } {
  return nombre ? { nombreAsistente: nombre } : {};
}

/** Los marcadores de «Nota si pide una promoción que no le aplica»: los dos van siempre. */
export const MARCADORES_NOTA_PROMOCION_NO_APLICA = ['promocion', 'porque'] as const;

/** ¿La nota lleva `{promocion}` y `{porque}`, y ningún otro marcador? Pura. */
export function notaPromocionNoAplicaValida(t: string): boolean {
  const usados = [...t.matchAll(/\{([^{}]*)\}/g)].map(m => m[1]!);
  const validos: readonly string[] = MARCADORES_NOTA_PROMOCION_NO_APLICA;
  return usados.every(m => validos.includes(m)) && validos.every(m => usados.includes(m));
}

/** La nota interna validada: su largo y sus dos marcadores (sin valor, `null`). Pura salvo `detalles`. */
function notaPromocionNoAplica(valor: unknown, detalles: DetalleCampo[]): string | null {
  const s = LIMITES_IA.textoSituacion;
  const t = texto(valor, 'notaPromocionNoAplica', s.min, s.max, detalles);
  if (t !== null && !notaPromocionNoAplicaValida(t)) {
    detalles.push({ campo: 'notaPromocionNoAplica', mensaje: 'Tiene que llevar {promocion} y {porque}, y ningún otro marcador entre llaves.' });
  }
  return t;
}

function conNotaPromocionNoAplica(t: string | null): { notaPromocionNoAplica?: string } {
  return t ? { notaPromocionNoAplica: t } : {};
}

/** el nombre propio de la asistente, validado (sin él, `null`). Pura. */
function nombreAsistente(valor: unknown, detalles: DetalleCampo[]): string | null {
  const { min, max } = LIMITES_IA.nombreAsistente;
  const t = texto(valor, 'nombreAsistente', min, max, detalles);
  if (t === null) return null;
  const limpio = t.replace(/\s+/g, ' ');
  const plano = limpio.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  if (!FORMA_NOMBRE.test(limpio)) detalles.push({ campo: 'nombreAsistente', mensaje: 'Solo letras y espacios, como «Clara».' });
  else if (CARGO_EN_NOMBRE.test(plano)) detalles.push({ campo: 'nombreAsistente', mensaje: 'Solo el nombre, sin cargos como «asesora» o «doctora»: siempre se presenta como asistente virtual.' });
  return limpio;
}

/** un teléfono como lo escribe el negocio: dígitos, espacios, guiones, paréntesis y un «+» al principio. */
const FORMA_TELEFONO = /^\+?[\d\s()-]+$/;

/** «Datos del negocio». Sin enlaces raros ni cifras de clientes: son datos públicos de la sede. Pura. */
function validarDatosNegocio(valor: Record<string, unknown>, detalles: DetalleCampo[]): DatosNegocioIa {
  const L = LIMITES_IA;
  const telefono = texto(valor.telefono, 'telefono', L.negocioTelefono.min, L.negocioTelefono.max, detalles);
  if (telefono && !FORMA_TELEFONO.test(telefono)) detalles.push({ campo: 'telefono', mensaje: 'Solo números, espacios, guiones y un «+» al principio, como +57 601 234 5678.' });
  const comoLlegar = texto(valor.comoLlegar, 'comoLlegar', L.negocioComoLlegar.min, L.negocioComoLlegar.max, detalles);
  if (comoLlegar && /https?:\/\//i.test(comoLlegar) && !/https:\/\//i.test(comoLlegar)) detalles.push({ campo: 'comoLlegar', mensaje: 'Si pones un enlace, que empiece por https://.' });
  return {
    nombre: texto(valor.nombre, 'nombre', L.negocioNombre.min, L.negocioNombre.max, detalles),
    direccion: texto(valor.direccion, 'direccion', L.negocioDireccion.min, L.negocioDireccion.max, detalles),
    comoLlegar,
    telefono,
  };
}

function validarHorarios(valor: Record<string, unknown>, detalles: DetalleCampo[]): HorariosIa {
  let atencionAgente: AtencionAgenteIa | null = null;
  const crudo = valor.atencionAgente;
  if (crudo !== undefined && crudo !== null) {
    if (!esObjeto(crudo) || (crudo.modo !== '24x7' && crudo.modo !== 'franjas')) {
      detalles.push({ campo: 'atencionAgente', mensaje: '{ modo: "24x7" } o { modo: "franjas", franjas: [...] }.' });
    } else if (crudo.modo === '24x7') {
      atencionAgente = { modo: '24x7' };
    } else {
      const lista = franjas(crudo.franjas ?? [], 'atencionAgente.franjas', detalles);
      atencionAgente = { modo: 'franjas', franjas: lista ?? [] };
    }
  }
  const { min, max } = LIMITES_IA.rafagaEsperaS;
  const salida: HorariosIa = { rafagaEsperaS: enteroONulo(valor.rafagaEsperaS, 'rafagaEsperaS', min, max, detalles), atencionAgente };
  const personas = atencionPersonas(valor.atencionPersonas, detalles);
  const seguimiento = validarSeguimiento(valor.seguimiento, detalles);
  return { ...salida, ...(personas ? { atencionPersonas: personas } : {}), ...(seguimiento ? { seguimiento } : {}) };
}

/** el seguimiento; un objeto con todo vacío es `null` (el de siempre). Pura. */
function validarSeguimiento(valor: unknown, detalles: DetalleCampo[]): SeguimientoIa | null {
  if (valor === undefined || valor === null) return null;
  if (!esObjeto(valor)) {
    detalles.push({ campo: 'seguimiento', mensaje: '{ texto, esperaMin, hastaHoras }.' });
    return null;
  }
  const L = LIMITES_IA;
  const s: SeguimientoIa = {
    texto: texto(valor.texto, 'seguimiento.texto', L.textoSeguimiento.min, L.textoSeguimiento.max, detalles),
    esperaMin: enteroONulo(valor.esperaMin, 'seguimiento.esperaMin', L.seguimientoEsperaMin.min, L.seguimientoEsperaMin.max, detalles),
    hastaHoras: enteroONulo(valor.hastaHoras, 'seguimiento.hastaHoras', L.seguimientoHastaHoras.min, L.seguimientoHastaHoras.max, detalles),
  };
  if (s.esperaMin !== null && s.hastaHoras !== null && s.esperaMin >= s.hastaHoras * 60) {
    detalles.push({ campo: 'seguimiento.hastaHoras', mensaje: 'Tiene que quedar tiempo después de la espera: sube las horas o baja los minutos.' });
  }
  return Object.values(s).some(v => v !== null) ? s : null;
}

/** el horario de las personas: los siete días (uno por día) y si atienden los festivos. `null`: el de siempre. Pura. */
function atencionPersonas(valor: unknown, detalles: DetalleCampo[]): AtencionPersonasIa | null {
  if (valor === undefined || valor === null) return null;
  const campo = 'atencionPersonas';
  if (!esObjeto(valor) || !Array.isArray(valor.dias)) {
    detalles.push({ campo, mensaje: '{ dias: [...], atiendeFestivos }.' });
    return null;
  }
  const dias: DiaAtencionIa[] = [];
  for (const [i, crudo] of (valor.dias as unknown[]).entries()) {
    const ruta = `${campo}.dias[${i}]`;
    if (!esObjeto(crudo) || typeof crudo.dia !== 'number' || !Number.isInteger(crudo.dia) || crudo.dia < 0 || crudo.dia > 6 || typeof crudo.activo !== 'boolean') {
      detalles.push({ campo: ruta, mensaje: 'Cada día necesita si se atiende, hora de inicio y hora de fin.' });
      continue;
    }
    const desde = typeof crudo.desde === 'string' ? crudo.desde.trim() : '';
    const hasta = typeof crudo.hasta === 'string' ? crudo.hasta.trim() : '';
    if (!HORA.test(desde) || !HORA.test(hasta)) detalles.push({ campo: ruta, mensaje: 'Usa horas como 08:00.' });
    else if (crudo.activo && minutos(hasta) <= minutos(desde)) detalles.push({ campo: ruta, mensaje: '«Hasta» debe ser después de «desde».' });
    if (dias.some(d => d.dia === crudo.dia)) detalles.push({ campo: ruta, mensaje: 'Cada día, una sola vez.' });
    dias.push({ dia: crudo.dia, activo: crudo.activo, desde, hasta });
  }
  if (dias.length !== 7) detalles.push({ campo: `${campo}.dias`, mensaje: 'Los siete días, de domingo a sábado.' });
  if (typeof valor.atiendeFestivos !== 'boolean') detalles.push({ campo: `${campo}.atiendeFestivos`, mensaje: 'Sí o no.' });
  return { dias: [...dias].sort((a, b) => a.dia - b.dia), atiendeFestivos: valor.atiendeFestivos === true };
}

/** un enlace de la política de datos: https:// y sin espacios. */
const FORMA_ENLACE_POLITICA = /^https:\/\/[^\s<>"]+$/;

/**
 * el aviso de tratamiento de datos tal como lo manda el agente en el primer mensaje: las palabras y, al final, el
 * enlace, publicados en «Datos personales» o, sin valor, los de siempre (`IA_POR_DEFECTO.datosPersonales`). Pura.
 */
export function textoAvisoDatosIa(
  datos: Pick<DatosPersonalesIa, 'avisoDatos' | 'enlacePolitica'> & { contactoPrivacidad?: string | null } | null | undefined,
  nombreNegocio?: string | null,
): string {
  const d = IA_POR_DEFECTO.datosPersonales;
  const aviso = (datos?.avisoDatos ?? '').trim() || d.avisoDatos;
  const enlace = (datos?.enlacePolitica ?? '').trim() || d.enlacePolitica;
  const contacto = (datos?.contactoPrivacidad ?? '').trim() || d.contactoPrivacidad;
  const nombre = (nombreNegocio ?? '').trim() || IA_POR_DEFECTO.negocio.nombre;
  const lleno = aviso.split('{{nombreNegocio}}').join(nombre).split('{{contactoPrivacidad}}').join(contacto);
  return lleno.includes('{{enlacePolitica}}') ? lleno.split('{{enlacePolitica}}').join(enlace) : `${lleno} ${enlace}`;
}

/** Las marcas que admite el aviso de datos personales. */
export const MARCAS_AVISO_DATOS_IA = ['{{nombreNegocio}}', '{{enlacePolitica}}', '{{contactoPrivacidad}}'] as const;

/**
 * Valida una sección del documento corto (el `valor` de un `PATCH`). Pura. `null` = toda la sección por defecto.
 */
export function validarSeccionIa<K extends ClaveSeccionIa>(clave: K, valor: unknown): { detalles: DetalleCampo[]; valor: SeccionesIa[K] | null } {
  const detalles: DetalleCampo[] = [];
  if (valor === null || valor === undefined) return { detalles, valor: null };
  if (!esObjeto(valor)) return { detalles: [{ campo: clave, mensaje: 'Debe ser un objeto.' }], valor: null };
  let salida: unknown;
  switch (clave) {
    case 'comportamiento':
      salida = validarComportamiento(valor, detalles);
      break;
    case 'horarios':
      salida = validarHorarios(valor, detalles);
      break;
    case 'voz': {
      const proveedorVoz = deLista(valor.proveedorVoz, PROVEEDORES_VOZ_IA, 'proveedorVoz', detalles);
      // una voz que el agente no sabe usar no se elige (se guardaba y no hacía nada).
      if (proveedorVoz !== null && PROVEEDORES_VOZ_NO_DISPONIBLES_IA.includes(proveedorVoz)) {
        detalles.push({ campo: 'proveedorVoz', mensaje: 'Esa voz no está disponible: la IA usa la voz de ElevenLabs.' });
      }
      salida = {
        leerFotos: booleanoONulo(valor.leerFotos, 'leerFotos', detalles),
        transcripcion: booleanoONulo(valor.transcripcion, 'transcripcion', detalles),
        responderConVoz: booleanoONulo(valor.responderConVoz, 'responderConVoz', detalles),
        proveedorTranscripcion: deLista(valor.proveedorTranscripcion, PROVEEDORES_TRANSCRIPCION_IA, 'proveedorTranscripcion', detalles),
        proveedorVoz,
      } satisfies VozIa;
      break;
    }
    case 'datosPersonales': {
      const { min, max } = LIMITES_IA.plazoRespuestaDiasHabiles;
      const L = LIMITES_IA;
      // las palabras del aviso (el enlace va aparte) y el enlace de la política, https://.
      const avisoDatos = texto(valor.avisoDatos, 'avisoDatos', L.avisoDatos.min, L.avisoDatos.max, detalles);
      if (avisoDatos && /https?:\/\/|www\./i.test(avisoDatos)) detalles.push({ campo: 'avisoDatos', mensaje: 'Escribe solo las palabras: el enlace va en su propio campo.' });
      const marcas = avisoDatos?.match(/\{\{[^}]*\}\}/g) ?? [];
      if (marcas.some((m) => !(MARCAS_AVISO_DATOS_IA as readonly string[]).includes(m))) detalles.push({ campo: 'avisoDatos', mensaje: 'Solo se admiten {{nombreNegocio}}, {{enlacePolitica}} y {{contactoPrivacidad}}.' });
      const contactoPrivacidad = texto(valor.contactoPrivacidad, 'contactoPrivacidad', L.contactoPrivacidad.min, L.contactoPrivacidad.max, detalles);
      const enlacePolitica = texto(valor.enlacePolitica, 'enlacePolitica', L.enlacePolitica.min, L.enlacePolitica.max, detalles);
      if (enlacePolitica && !FORMA_ENLACE_POLITICA.test(enlacePolitica)) detalles.push({ campo: 'enlacePolitica', mensaje: 'Un enlace que empiece por https://, sin espacios.' });
      salida = {
        plazoRespuestaDiasHabiles: enteroONulo(valor.plazoRespuestaDiasHabiles, 'plazoRespuestaDiasHabiles', min, max, detalles),
        avisoDatos,
        enlacePolitica,
        contactoPrivacidad,
      } satisfies DatosPersonalesIa;
      break;
    }
    case 'datosParaAgendar':
      salida = {
        sinDatosEnRiesgoVital: booleanoONulo(valor.sinDatosEnRiesgoVital, 'sinDatosEnRiesgoVital', detalles),
        sinDatosEnUrgenciaGrave: booleanoONulo(valor.sinDatosEnUrgenciaGrave, 'sinDatosEnUrgenciaGrave', detalles),
      } satisfies DatosParaAgendarIa;
      break;
    case 'negocio':
      salida = validarDatosNegocio(valor, detalles);
      break;
    case 'asistenteDocumentos':
      salida = { activo: booleanoONulo(valor.activo, 'activo', detalles) } satisfies AsistenteDocumentosIa;
      break;
    case 'mensajesFijos':
      salida = validarMensajesFijos(valor, detalles);
      break;
    default:
      return { detalles: [{ campo: 'seccion', mensaje: 'Sección desconocida.' }], valor: null };
  }
  return detalles.length ? { detalles, valor: null } : { detalles: [], valor: salida as SeccionesIa[K] };
}

export function esClaveSeccionIa(valor: unknown): valor is ClaveSeccionIa {
  return typeof valor === 'string' && (CLAVES_SECCION_IA as readonly string[]).includes(valor);
}

function claveDefecto(tipo: TipoElementoIa, clave: string): boolean {
  return IA_POR_DEFECTO.elementos[tipo].some(d => d.clave === clave);
}

function validarServicio(clave: string, o: Record<string, unknown>, responsables: ReadonlySet<string>, detalles: DetalleCampo[]): ServicioIa {
  const L = LIMITES_IA;
  const p: ServicioIa = {
    nombre: texto(o.nombre, 'nombre', L.servicioNombre.min, L.servicioNombre.max, detalles),
    cuandoAplica: texto(o.cuandoAplica, 'cuandoAplica', L.cuandoAplica.min, L.cuandoAplica.max, detalles),
    queHace: texto(o.queHace, 'queHace', L.queHace.min, L.queHace.max, detalles),
    responsable: null,
    etiqueta: null,
    mensajeCliente: texto(o.mensajeCliente, 'mensajeCliente', L.mensajeCliente.min, L.mensajeCliente.max, detalles),
    sigueAtendiendo: booleanoONulo(o.sigueAtendiendo, 'sigueAtendiendo', detalles),
    pasaAPersona: booleanoONulo(o.pasaAPersona, 'pasaAPersona', detalles),
    urgente: booleanoONulo(o.urgente, 'urgente', detalles),
    registra: deLista(o.registra, REGISTROS_SERVICIO_IA, 'registra', detalles),
    pideDatos: booleanoONulo(o.pideDatos, 'pideDatos', detalles),
    palabrasClave: listaTextos(o.palabrasClave, 'palabrasClave', L.palabrasClave.max, L.palabrasClave.largo, detalles),
  };
  if (o.responsable !== undefined && o.responsable !== null && o.responsable !== '') {
    if (typeof o.responsable !== 'string' || !responsables.has(o.responsable)) {
      detalles.push({ campo: 'responsable', mensaje: 'No existe ese responsable: créalo primero en «Responsables».' });
    } else p.responsable = o.responsable;
  }
  if (o.etiqueta !== undefined && o.etiqueta !== null && o.etiqueta !== '') {
    const etiqueta = typeof o.etiqueta === 'string' ? o.etiqueta.trim().toLowerCase() : '';
    if (!ETIQUETA_CHATWOOT.test(etiqueta)) detalles.push({ campo: 'etiqueta', mensaje: 'Etiqueta de Chatwoot: minúsculas, números, guion o guion bajo; hasta 50.' });
    else p.etiqueta = etiqueta;
  }
  if (!claveDefecto('servicio', clave)) {
    if (!p.nombre) detalles.push({ campo: 'nombre', mensaje: 'Un servicio nuevo necesita nombre.' });
    if (!p.cuandoAplica) detalles.push({ campo: 'cuandoAplica', mensaje: 'Un servicio nuevo necesita «cuándo aplica».' });
    if (!p.queHace) detalles.push({ campo: 'queHace', mensaje: 'Un servicio nuevo necesita «qué hace la IA».' });
  }
  return p;
}

function validarResponsable(clave: string, o: Record<string, unknown>, detalles: DetalleCampo[]): ResponsableIa {
  const { min, max } = LIMITES_IA.responsableNombre;
  const tipo = o.tipo === undefined || o.tipo === null ? null : o.tipo === 'persona' || o.tipo === 'equipo' ? o.tipo : undefined;
  if (tipo === undefined) detalles.push({ campo: 'tipo', mensaje: 'Persona o equipo.' });
  const r: ResponsableIa = {
    nombre: texto(o.nombre, 'nombre', min, max, detalles),
    tipo: tipo ?? null,
    chatwootEquipoId: enteroONulo(o.chatwootEquipoId, 'chatwootEquipoId', 1, 2_147_483_647, detalles),
    chatwootUsuarioId: enteroONulo(o.chatwootUsuarioId, 'chatwootUsuarioId', 1, 2_147_483_647, detalles),
    horario: franjas(o.horario, 'horario', detalles),
    notaHorario: texto(o.notaHorario, 'notaHorario', 1, LIMITES_IA.notaHorario.max, detalles),
  };
  if (!claveDefecto('responsable', clave)) {
    if (!r.nombre) detalles.push({ campo: 'nombre', mensaje: 'Un responsable nuevo necesita nombre.' });
    if (!r.tipo) detalles.push({ campo: 'tipo', mensaje: 'Un responsable nuevo necesita tipo (persona o equipo).' });
  }
  return r;
}

function validarDatoAgendar(clave: string, o: Record<string, unknown>, detalles: DetalleCampo[]): DatoAgendarIa {
  const L = LIMITES_IA;
  let validacion: ValidacionDatoIa | null = null;
  if (o.validacion !== undefined && o.validacion !== null) {
    if (!esObjeto(o.validacion)) {
      detalles.push({ campo: 'validacion', mensaje: 'Debe ser un objeto.' });
    } else {
      const v = o.validacion;
      const tipo = deLista(v.tipo, TIPOS_VALIDACION_DATO, 'validacion.tipo', detalles);
      if (!tipo) detalles.push({ campo: 'validacion.tipo', mensaje: `Elige un tipo: ${TIPOS_VALIDACION_DATO.join(', ')}.` });
      const vmin = enteroONulo(v.min, 'validacion.min', 0, 100_000, detalles);
      const vmax = enteroONulo(v.max, 'validacion.max', 0, 100_000, detalles);
      if (vmin !== null && vmax !== null && vmin > vmax) detalles.push({ campo: 'validacion.max', mensaje: 'El máximo no puede ser menor que el mínimo.' });
      if (tipo === 'texto' && vmax !== null && vmax > L.campoFicha.max) detalles.push({ campo: 'validacion.max', mensaje: `Un texto de la ficha tiene como mucho ${L.campoFicha.max} caracteres.` });
      const opciones = listaTextos(v.opciones, 'validacion.opciones', 30, 60, detalles);
      if (tipo === 'opcion' && !opciones) detalles.push({ campo: 'validacion.opciones', mensaje: 'Una validación de opción necesita al menos una opción.' });
      validacion = { tipo: tipo ?? 'texto', min: vmin, max: vmax, opciones, mensaje: texto(v.mensaje, 'validacion.mensaje', 1, L.datoMensaje.max, detalles) };
    }
  }
  let exigidoPara: DatoAgendarIa['exigidoPara'] = null;
  if (o.exigidoPara !== undefined && o.exigidoPara !== null) {
    if (!esObjeto(o.exigidoPara) || typeof o.exigidoPara.apartar !== 'boolean' || typeof o.exigidoPara.traspaso !== 'boolean') {
      detalles.push({ campo: 'exigidoPara', mensaje: 'Indica si el dato hace falta para apartar la cita y para pasar a una persona.' });
    } else if (esDatoAgendarFijo(clave) && (!o.exigidoPara.apartar || !o.exigidoPara.traspaso)) {
      detalles.push({ campo: 'exigidoPara', mensaje: MENSAJE_DATO_FIJO });
    } else exigidoPara = { apartar: o.exigidoPara.apartar, traspaso: o.exigidoPara.traspaso };
  }
  const d: DatoAgendarIa = {
    etiqueta: texto(o.etiqueta, 'etiqueta', L.datoEtiqueta.min, L.datoEtiqueta.max, detalles),
    descripcion: texto(o.descripcion, 'descripcion', L.datoDescripcion.min, L.datoDescripcion.max, detalles),
    validacion,
    exigidoPara,
  };
  if (!claveDefecto('dato_agendar', clave)) {
    if ((CAMPOS_FICHA_IA as readonly string[]).includes(clave) === false && !/^[a-z][a-zA-Z0-9]{1,39}$/.test(clave)) {
      detalles.push({ campo: 'clave', mensaje: 'El nombre interno del dato: letras y números, sin espacios ni guiones, empezando en minúscula (por ejemplo, «ciudad»); hasta 40.' });
    }
    if (!d.etiqueta) detalles.push({ campo: 'etiqueta', mensaje: 'Un dato nuevo necesita etiqueta.' });
    if (!d.descripcion) detalles.push({ campo: 'descripcion', mensaje: 'Un dato nuevo necesita una descripción para la IA.' });
    if (!d.validacion) detalles.push({ campo: 'validacion', mensaje: 'Un dato nuevo necesita su validación.' });
  }
  return d;
}

/**
 * Valida un elemento de una lista (el cuerpo de un `PUT /api/ia/listas/:tipo/:clave`). Pura.
 * `responsables`: las claves de los responsables efectivos del borrador (para `servicio.responsable`).
 */
export function validarElementoIa<T extends TipoElementoIa>(
  tipo: T,
  clave: unknown,
  cuerpo: unknown,
  responsables: ReadonlySet<string> = new Set(IA_POR_DEFECTO.elementos.responsable.map(r => r.clave)),
): { detalles: DetalleCampo[]; valor: { clave: string; datos: DatosElementoIa[T]; activo: boolean; orden: number | null } | null } {
  const detalles: DetalleCampo[] = [];
  const c = typeof clave === 'string' ? clave.trim() : '';
  if (!CLAVE_ELEMENTO_IA.test(c)) detalles.push({ campo: 'clave', mensaje: 'Letras, números y guiones; empieza en minúscula o número; hasta 60.' });
  if (!esObjeto(cuerpo)) return { detalles: [...detalles, { campo: 'cuerpo', mensaje: 'Debe ser un objeto.' }], valor: null };
  const valor = cuerpo.valor === undefined || cuerpo.valor === null ? {} : cuerpo.valor;
  if (!esObjeto(valor)) return { detalles: [...detalles, { campo: 'valor', mensaje: 'Debe ser un objeto.' }], valor: null };
  const activo = cuerpo.activo === undefined ? true : cuerpo.activo;
  if (typeof activo !== 'boolean') detalles.push({ campo: 'activo', mensaje: 'Sí o no.' });
  if (tipo === 'servicio' && activo === false && SERVICIOS_OBLIGATORIOS_IA.includes(c)) {
    detalles.push({ campo: 'activo', mensaje: 'Este servicio es obligatorio: su texto se edita, pero no se desactiva.' });
  }
  if (tipo === 'dato_agendar' && activo === false && esDatoAgendarFijo(c)) detalles.push({ campo: 'activo', mensaje: MENSAJE_DATO_FIJO });
  const orden = enteroONulo(cuerpo.orden, 'orden', 0, 10_000, detalles);
  let datos: unknown;
  if (tipo === 'servicio') datos = validarServicio(c, valor, responsables, detalles);
  else if (tipo === 'responsable') datos = validarResponsable(c, valor, detalles);
  else if (tipo === 'dato_agendar') datos = validarDatoAgendar(c, valor, detalles);
  else return { detalles: [{ campo: 'tipo', mensaje: 'Lista desconocida.' }], valor: null };
  if (JSON.stringify(datos).length > LIMITES_IA.elementoBytes) detalles.push({ campo: 'valor', mensaje: 'El elemento es demasiado grande.' });
  return detalles.length ? { detalles, valor: null } : { detalles: [], valor: { clave: c, datos: datos as DatosElementoIa[T], activo: activo !== false, orden } };
}

//*************************************//
//****  Fusión con los defectos    ****//
//*************************************//

export interface ElementoEfectivoIa<T extends TipoElementoIa = TipoElementoIa> {
  clave: string;
  /** La fila tal cual (con sus null), o null si no hay fila. */
  valor: DatosElementoIa[T] | null;
  efectivo: EfectivoElementoIa[T];
  porDefecto: EfectivoElementoIa[T] | null;
  origen: 'por_defecto' | 'editado' | 'negocio';
  activo: boolean;
  orden: number;
}

/** Campo a campo: el de la fila si no es null; si no, el por defecto. */
function fusionar<T extends object>(porDefecto: T | null, fila: object | null): T {
  const salida: Record<string, unknown> = { ...(porDefecto ?? {}) };
  for (const [k, v] of Object.entries(fila ?? {})) if (v !== null && v !== undefined) salida[k] = v;
  return salida as T;
}

/** Valores mínimos de un elemento del negocio sin el campo (no debería pasar: la validación los exige). */
const VACIOS: EfectivoElementoIa = {
  servicio: {
    nombre: '',
    cuandoAplica: '',
    queHace: '',
    responsable: null,
    etiqueta: null,
    mensajeCliente: null,
    sigueAtendiendo: true,
    pasaAPersona: false,
    urgente: false,
    registra: null,
    pideDatos: false,
    palabrasClave: [],
  },
  responsable: { nombre: '', tipo: 'equipo', chatwootEquipoId: null, chatwootUsuarioId: null, horario: null, notaHorario: null },
  dato_agendar: {
    etiqueta: '',
    descripcion: '',
    validacion: { tipo: 'texto', min: null, max: null, opciones: null, mensaje: null },
    exigidoPara: { apartar: true, traspaso: true },
  },
};

/**
 * La lista efectiva de un tipo: las filas en su `orden` (fusionadas con su valor por defecto si su clave es
 * por defecto) y, después, los elementos por defecto sin fila. Incluye los inactivos (el panel los muestra);
 * `soloActivos` los quita (lo que recibe el agente). Los obligatorios siempre quedan activos.
 */
export function elementosEfectivosIa<T extends TipoElementoIa>(tipo: T, filas: readonly FilaElementoIa<T>[], soloActivos = false): ElementoEfectivoIa<T>[] {
  const defectos = IA_POR_DEFECTO.elementos[tipo] as DefectoElemento<T>[];
  const porClave = new Map(defectos.map(d => [d.clave, d]));
  const ordenadas = [...filas].filter(f => f.tipo === tipo).sort((a, b) => a.orden - b.orden || a.clave.localeCompare(b.clave));
  const vistos = new Set<string>();
  const salida: ElementoEfectivoIa<T>[] = [];
  const obligatorio = (clave: string) =>
    (tipo === 'servicio' && SERVICIOS_OBLIGATORIOS_IA.includes(clave)) || (tipo === 'dato_agendar' && esDatoAgendarFijo(clave));
  for (const f of ordenadas) {
    // El día y la hora los trae el cupo: una fila de antes con ellos no es un dato para agendar.
    if (tipo === 'dato_agendar' && (DATOS_DEL_CUPO as readonly string[]).includes(f.clave)) continue;
    vistos.add(f.clave);
    const d = porClave.get(f.clave) ?? null;
    const efectivo = fusionar<EfectivoElementoIa[T]>(d?.datos ?? (VACIOS[tipo] as EfectivoElementoIa[T]), f.datos);
    // Un dato fijo se exige siempre, para apartar y para pasar a una persona, aunque una fila diga otra cosa.
    if (tipo === 'dato_agendar' && esDatoAgendarFijo(f.clave)) (efectivo as DatoAgendarEfectivoIa).exigidoPara = { apartar: true, traspaso: true };
    salida.push({
      clave: f.clave,
      valor: f.datos,
      efectivo,
      porDefecto: d?.datos ?? null,
      origen: d ? 'editado' : 'negocio',
      activo: obligatorio(f.clave) ? true : f.activo,
      orden: f.orden,
    });
  }
  let siguiente = ordenadas.length ? Math.max(...ordenadas.map(f => f.orden)) + 1 : 0;
  for (const d of defectos) {
    if (vistos.has(d.clave)) continue;
    salida.push({ clave: d.clave, valor: null, efectivo: d.datos, porDefecto: d.datos, origen: 'por_defecto', activo: d.activo, orden: siguiente++ });
  }
  return soloActivos ? salida.filter(e => e.activo) : salida;
}

/** La sección del documento fusionada con su valor por defecto (lo que el panel muestra como «efectivo»). */
export function seccionEfectivaIa(clave: ClaveSeccionIa, doc: DocumentoIa): unknown {
  switch (clave) {
    case 'comportamiento':
      return fusionar(IA_POR_DEFECTO.comportamiento, doc.comportamiento ?? null);
    case 'horarios':
      return fusionar(IA_POR_DEFECTO.horarios, doc.horarios ?? null);
    case 'voz':
      return fusionar(IA_POR_DEFECTO.voz, doc.voz ?? null);
    case 'datosPersonales':
      return fusionar(IA_POR_DEFECTO.datosPersonales, doc.datosPersonales ?? null);
    case 'datosParaAgendar':
      return fusionar(IA_POR_DEFECTO.datosParaAgendar, doc.datosParaAgendar ?? null);
    case 'negocio':
      return fusionar(IA_POR_DEFECTO.negocio, doc.negocio ?? null);
    case 'asistenteDocumentos':
      return fusionar(IA_POR_DEFECTO.asistenteDocumentos, doc.asistenteDocumentos ?? null);
    case 'mensajesFijos':
      return mensajesFijosEfectivosIa(doc.mensajesFijos ?? null);
  }
}

/** «Mensajes fijos» con su valor por defecto; «Cómo pide cada dato», frase por frase. Pura. */
export function mensajesFijosEfectivosIa(fila: Partial<MensajesFijosIa> | null | undefined): (typeof IA_POR_DEFECTO)['mensajesFijos'] {
  const d = IA_POR_DEFECTO.mensajesFijos;
  const base = fusionar(d, { ...(fila ?? {}), pedirDatos: null });
  const pedirDatos = Object.fromEntries(
    CAMPOS_EXIGIDOS_IA.map(campo => [campo, fusionar(d.pedirDatos[campo], fila?.pedirDatos?.[campo] ?? null)]),
  ) as Record<CampoExigidoIa, PedirDatoIa>;
  const graciasComprobante = fila?.graciasComprobante?.length ? fila.graciasComprobante : d.graciasComprobante;
  return { ...base, graciasComprobante, pedirDatos };
}

/** ¿Está encendido el asistente de documentos en este documento (el publicado)? Sin valor, el de por defecto (apagado). */
export function asistenteDocumentosActivo(doc: DocumentoIa): boolean {
  return doc.asistenteDocumentos?.activo ?? IA_POR_DEFECTO.asistenteDocumentos.activo;
}

/** El valor por defecto de una sección del documento, para el panel. */
export function porDefectoSeccionIa(clave: ClaveSeccionIa): unknown {
  return IA_POR_DEFECTO[clave];
}

/** Estado del conocimiento desde las columnas de `negocio_temas_agente`. */
export function estadoConocimiento(activo: boolean, porConfirmar: boolean): EstadoConocimientoIa {
  if (!activo) return 'retirado';
  return porConfirmar ? 'por_confirmar' : 'vigente';
}

/** Las columnas de `negocio_temas_agente` desde un estado. `retirado` conserva `por_confirmar`. */
export function columnasDeEstadoConocimiento(estado: EstadoConocimientoIa, porConfirmarActual: boolean): { activo: boolean; porConfirmar: boolean } {
  if (estado === 'retirado') return { activo: false, porConfirmar: porConfirmarActual };
  return { activo: true, porConfirmar: estado === 'por_confirmar' };
}

//*************************************//
//****  Ficha del cliente ****//
//*************************************//

/** La validación de un campo estándar de la ficha que no está en «Datos para agendar». */
const VALIDACION_ESTANDAR: Readonly<Record<CampoFichaIa, ValidacionDatoIa>> = {
  nombres: { tipo: 'texto', min: 2, max: 80, opciones: null, mensaje: null },
  apellidos: { tipo: 'texto', min: 2, max: 80, opciones: null, mensaje: null },
  tipoDocumento: { tipo: 'opcion', min: null, max: null, opciones: [...TIPOS_DOCUMENTO_FICHA_IA], mensaje: null },
  numeroDocumento: { tipo: 'documento', min: null, max: null, opciones: null, mensaje: null },
  edad: { tipo: 'entero', min: null, max: null, opciones: null, mensaje: null },
  servicioInteres: { tipo: 'texto', min: 2, max: 120, opciones: null, mensaje: null },
  diaPreferido: { tipo: 'fecha', min: null, max: null, opciones: null, mensaje: null },
  horaPreferida: { tipo: 'hora', min: null, max: null, opciones: null, mensaje: null },
  paraQuien: { tipo: 'texto', min: 2, max: 200, opciones: null, mensaje: null },
  notas: { tipo: 'texto', min: 1, max: LIMITES_IA.notasFicha.max, opciones: null, mensaje: null },
  resumenCaso: { tipo: 'texto', min: 10, max: LIMITES_IA.resumenCaso.max, opciones: null, mensaje: null },
  // la forma exacta (correo, celular, fecha real) la comprueban el agente al leerla y el CRM al pasarla al lead.
  fechaNacimiento: { tipo: 'fecha', min: null, max: null, opciones: null, mensaje: null },
  correo: { tipo: 'texto', min: 6, max: 120, opciones: null, mensaje: null },
  celular: { tipo: 'texto', min: 8, max: 20, opciones: null, mensaje: null },
  ciudad: { tipo: 'texto', min: 2, max: 60, opciones: null, mensaje: null },
  direccion: { tipo: 'texto', min: 5, max: 120, opciones: null, mensaje: null },
};

export function esCampoFichaEstandar(campo: string): campo is CampoFichaIa {
  return (CAMPOS_FICHA_IA as readonly string[]).includes(campo);
}

/**
 * La validación de un campo de la ficha: la de su «dato para agendar» publicado si lo hay; si no, la estándar; null
 * si el campo no se conoce (se rechaza).
 */
export function validacionDeCampoFicha(campo: string, datosAgendar: readonly { clave: string; efectivo: DatoAgendarEfectivoIa }[]): ValidacionDatoIa | null {
  const definido = datosAgendar.find(d => d.clave === campo);
  if (definido) return definido.efectivo.validacion;
  return esCampoFichaEstandar(campo) ? VALIDACION_ESTANDAR[campo] : null;
}

function fechaValida(texto: string): boolean {
  if (!FECHA.test(texto)) return false;
  const d = new Date(`${texto}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === texto;
}

/**
 * Formato de un valor de la ficha: normaliza o devuelve el error. Una edad de 16 tiene formato
 * válido (se guarda); que no deje apartar lo dice `cumpleCampoFicha`. `tipoDocumento`: el de la ficha, para validar el
 * número.
 */
export function validarCampoFicha(
  campo: string,
  valor: string,
  validacion: ValidacionDatoIa,
  tipoDocumento: string | null = null,
): { valor: string } | { error: string } {
  const limpio = valor.replace(/\s+/g, ' ').trim();
  const maximo = campo === 'notas' ? LIMITES_IA.notasFicha.max : campo === 'resumenCaso' ? LIMITES_IA.resumenCaso.max : LIMITES_IA.campoFicha.max;
  if (!limpio) return { error: 'Está vacío.' };
  if (limpio.length > maximo) return { error: `Hasta ${maximo} caracteres.` };
  switch (validacion.tipo) {
    case 'texto':
      return { valor: limpio };
    case 'entero':
      return /^\d{1,6}$/.test(limpio) ? { valor: String(Number(limpio)) } : { error: 'Debe ser un número entero.' };
    case 'opcion': {
      const opcion = (validacion.opciones ?? []).find(o => o.toLowerCase() === limpio.toLowerCase());
      return opcion ? { valor: opcion } : { error: `Debe ser una de: ${(validacion.opciones ?? []).join(', ')}.` };
    }
    case 'documento': {
      // Registro civil (RC): solo dígitos, de 6 a 11.
      if (tipoDocumento === 'RC') {
        const rc = limpio.replace(/[.\s-]/g, '');
        return /^\d{6,11}$/.test(rc) ? { valor: rc } : { error: 'Registro civil: solo dígitos, entre 6 y 11, sin puntos ni espacios.' };
      }
      const tipo = tipoDocumento && (TIPOS_DOCUMENTO as readonly string[]).includes(tipoDocumento) ? (tipoDocumento as TipoDocumento) : null;
      const doc = DocumentoColombia.parse(limpio.replace(/[.\s-]/g, ''), tipo);
      return doc ? { valor: doc } : { error: DocumentoColombia.mensaje(tipo) };
    }
    case 'fecha':
      return fechaValida(limpio) ? { valor: limpio } : { error: 'Fecha AAAA-MM-DD.' };
    case 'hora':
      return HORA.test(limpio) ? { valor: limpio } : { error: 'Hora HH:MM (24 horas).' };
  }
}

/**
 * ¿Cumple el valor (ya con formato válido) las condiciones para agendar? null si cumple; si
 * no, el mensaje para el cliente. `hoy`: AAAA-MM-DD en Bogotá.
 */
export function cumpleCampoFicha(valor: string, validacion: ValidacionDatoIa, hoy: string): string | null {
  const { tipo, min, max, mensaje } = validacion;
  const fallo = (porDefecto: string) => mensaje ?? porDefecto;
  if (tipo === 'entero') {
    const n = Number(valor);
    if (min !== null && n < min) return fallo(`Debe ser al menos ${min}.`);
    if (max !== null && n > max) return fallo(`Debe ser como mucho ${max}.`);
  } else if (tipo === 'texto') {
    if (min !== null && valor.length < min) return fallo(`Al menos ${min} caracteres.`);
    if (max !== null && valor.length > max) return fallo(`Como mucho ${max} caracteres.`);
  } else if (tipo === 'fecha') {
    if (valor < hoy) return fallo('El día ya pasó.');
  } else if (tipo === 'opcion') {
    if (!(validacion.opciones ?? []).includes(valor)) return fallo('No es una de las opciones.');
  }
  return null;
}

export interface FaltanteFicha {
  /** El campo de la ficha. */
  campo: string;
  motivo: 'falta' | 'no_cumple';
  mensaje: string | null;
}

/** Lo que falta para apartar y para pasar a una persona, con los «Datos para agendar» efectivos y activos. */
export function faltanFicha(
  datosAgendar: readonly { clave: string; efectivo: DatoAgendarEfectivoIa }[],
  valores: Readonly<Record<string, string | null | undefined>>,
  hoy: string,
): { apartar: FaltanteFicha[]; traspaso: FaltanteFicha[] } {
  const apartar: FaltanteFicha[] = [];
  const traspaso: FaltanteFicha[] = [];
  for (const d of datosAgendar) {
    const valor = valores[d.clave];
    let faltante: FaltanteFicha | null = null;
    if (valor === null || valor === undefined || valor === '') faltante = { campo: d.clave, motivo: 'falta', mensaje: null };
    else {
      const problema = cumpleCampoFicha(valor, d.efectivo.validacion, hoy);
      if (problema) faltante = { campo: d.clave, motivo: 'no_cumple', mensaje: problema };
    }
    if (!faltante) continue;
    if (d.efectivo.exigidoPara.apartar) apartar.push(faltante);
    if (d.efectivo.exigidoPara.traspaso) traspaso.push(faltante);
  }
  return { apartar, traspaso };
}

//*************************************//
//****  API del panel         ****//
//*************************************//

export interface ResumenIa {
  borrador: { revision: number; versionBase: number; hayCambios: boolean; actualizadoEn: string | null; actualizadoPor: string | null };
  publicada: { version: number; publicadaEn: string | null; publicadaPor: string | null };
  secciones: { clave: ClaveSeccionIa | TipoElementoIa; titulo: string; conBorrador: true; cambiada: boolean }[];
  /**
   * Un solo permiso para todo el módulo (`ia:gestionar`, migración 074): quien recibe este resumen lo tiene, así que
   * `gestionar` siempre llega en true; queda por claridad. `plataforma`: la sesión es owner o admin de plataforma.
   */
  permisos: { gestionar: boolean; plataforma: boolean };
}

export interface VistaSeccionIa<K extends ClaveSeccionIa = ClaveSeccionIa> {
  clave: K;
  estado: EstadoConfiguracionIa;
  valor: SeccionesIa[K] | null;
  efectivo: unknown;
  porDefecto: unknown;
  revision: number;
  version: number;
  /**
   * solo en «Voz y fotos». Los servicios que no se pueden elegir porque no están autorizados en la lista
   * (`CRM_PROVEEDORES_PERMITIDOS` del CRM, la misma lista que el modelo), con el texto para el negocio. Ausente: ninguno.
   */
  noAutorizados?: { proveedor: ProveedorTranscripcionIa; aviso: string }[];
}

export interface PeticionSeccionIa {
  valor: unknown;
  revision: number;
}

export interface VistaListaIa<T extends TipoElementoIa = TipoElementoIa> {
  tipo: T;
  estado: EstadoConfiguracionIa;
  revision: number;
  version: number;
  items: ElementoEfectivoIa<T>[];
}

export interface PeticionElementoIa {
  valor: unknown;
  activo?: boolean;
  orden?: number;
  revision: number;
}

export interface CambioIa {
  seccion: string;
  campo: string;
  publicada: unknown;
  borrador: unknown;
}

export interface VersionIaResumen {
  version: number;
  origen: 'publicacion' | 'restauracion';
  restauradaDe: number | null;
  nota: string | null;
  publicadaPor: string | null;
  publicadaEn: string;
}

/** Foto de una versión publicada (`ia_configuracion_versiones.contenido`). */
export interface ContenidoVersionIa {
  documento: DocumentoIa;
  elementos: { tipo: TipoElementoIa; clave: string; datos: unknown; activo: boolean; orden: number }[];
}

export interface TemaConocimientoIa {
  id: string;
  clave: string;
  categoria: string;
  tema: string;
  valor: string;
  palabrasClave: string[];
  visibleAgente: boolean;
  estado: EstadoConocimientoIa;
  fuente: string | null;
  orden: number;
  version: number;
  origen: 'panel' | 'carga';
  actualizadoEn: string;
}

export interface AsesoriaIa {
  precioCop: number | null;
  condiciones: string | null;
  mediosPago: string | null;
  estado: 'vigente' | 'por_confirmar';
  fuente: string | null;
}

export interface SolicitudDatosVista {
  id: string;
  tipo: TipoSolicitudDatos;
  estado: EstadoSolicitudDatos;
  persona: { tipo: 'cliente' | 'lead'; id: string; nombre: string | null } | null;
  chatwootConversacionId: string | null;
  canal: string;
  origen: 'agente' | 'panel';
  resumen: string;
  recibidaEn: string;
  venceEn: string | null;
  respondidaEn: string | null;
  responsable: string | null;
  notaCierre: string | null;
}

/** Una «pregunta que el agente no supo responder» en el panel (`GET /api/ia/preguntas-sin-respuesta`, ). */
export interface PreguntaSinRespuestaVista {
  id: string;
  clave: string;
  tema: string;
  pregunta: string;
  /** Cuántas veces se preguntó (cada mensaje cuenta una vez). */
  veces: number;
  primeraEn: string;
  ultimaEn: string;
  estado: EstadoPreguntaSinRespuesta;
  /** El dato de conocimiento con el que se resolvió, si se creó desde la bandeja. */
  temaConocimientoId: string | null;
  resueltaPor: string | null;
  resueltaEn: string | null;
}

export interface ListaPreguntasSinRespuestaIa {
  /** Por frecuencia: más veces primero y, a igual número, la preguntada más recientemente. */
  items: PreguntaSinRespuestaVista[];
  conteo: Record<EstadoPreguntaSinRespuesta, number>;
}

/** `PATCH /api/ia/preguntas-sin-respuesta/:id`. */
export interface CambioPreguntaSinRespuesta {
  estado: EstadoPreguntaSinRespuesta;
  /** Solo con `resuelta`: el dato de conocimiento que la responde (de la misma cuenta). */
  temaConocimientoId?: string | null;
}

//*************************************//
//****  Lo que recibe el agente ****//
//*************************************//

/** Marca que va en `POST /api/interno/agente/contexto`. */
export interface MarcaIa {
  version: number;
  actualizadoEn: string | null;
  /**
   * huella de lo que el agente lee de otros módulos y cambia sin publicar en «Inteligencia artificial» (el margen,
   * la caducidad y el horario de la agenda, los festivos del negocio): si cambia, el agente vuelve a leer `/ia` aunque la
   * versión sea la misma. Opcional: un CRM anterior no la manda.
   */
  huella?: string;
}

/** `GET /api/interno/agente/ia`. Cada campo sin valor va como `null`, nunca se omite. */
export interface ConfiguracionIaParaAgente {
  version: number;
  estado: EstadoConfiguracionIa;
  actualizadoEn: string | null;
  comportamiento: ComportamientoIa;
  horarios: {
    zonaHoraria: string;
    laboral: { dia: number; activo: boolean; desde: string; hasta: string }[];
    festivos: string[];
    festivosConocidosHasta: string | null;
    rafagaEsperaS: number | null;
    atencionAgente: AtencionAgenteIa | null;
    /** el horario de las personas del equipo (`null`: el de siempre). Opcional: un CRM anterior no lo manda. */
    atencionPersonas?: AtencionPersonasIa | null;
    /** el seguimiento (`null`: el de siempre). Opcional: un CRM anterior no lo manda. */
    seguimiento?: SeguimientoIa | null;
  };
  /**
   * lo de «Reglas de la agenda de la IA» que el agente usa por su cuenta: el margen mínimo para ofrecer un cupo (el
   * mismo que aplica la agenda; antes el agente tenía su propio `MARGEN_MINIMO_MIN`) y las horas que se guarda un cupo
   * apartado (antes `CADUCIDAD_RESERVA_HORAS`). Opcional: un CRM anterior no lo manda.
   */
  agenda?: {
    margenMin: number;
    caducidadHoras: number;
    /**
     * 182: «La IA confirma las citas» (Agenda › Lo que agenda la IA › Reglas). `true`: con el cupo apartado y los datos
     * completos, la IA deja la cita confirmada; `false`: la aparta y una asesora la confirma. Opcional: un CRM anterior no
     * lo manda y el agente usa su variable de respaldo.
     */
    iaConfirma?: boolean;
  };
  asesoria: { precioCop: number | null; condiciones: string | null; mediosPago: string | null; estado: 'vigente' | 'por_confirmar' };
  voz: VozIa;
  /**
   * 195: lo que decidió el negocio en «Inteligencia artificial» para lo que aplica el agente (`null`: nunca lo tocó). El
   * agente lo resuelve con su variable de freno (`AGENTE_SEGUIMIENTO`, `AGENTE_SEGUIMIENTO_AGENDA`,
   * `AGENTE_QUE_SIGA_LA_IA`). Opcional: un CRM anterior no lo manda.
   */
  interruptores?: { seguimiento: boolean | null; seguimientoAgenda: boolean | null; queSigaLaIa: boolean | null };
  datosPersonales: DatosPersonalesIa;
  /** «Datos del negocio» (cada campo `null`: el de por defecto del agente). Opcional: un CRM anterior no lo manda. */
  negocio?: DatosNegocioIa;
  /** «Mensajes fijos» publicados (cada campo `null`: el de siempre del agente). Opcional: un CRM anterior no lo manda. */
  mensajesFijos?: MensajesFijosIa;
  datosParaAgendar: {
    campos: ({ clave: string } & DatoAgendarEfectivoIa)[];
    sinDatosEnRiesgoVital: boolean;
    sinDatosEnUrgenciaGrave: boolean;
  };
  herramientas: {
    /**
     * `detieneIa`, el protocolo pasa la conversación a una persona y la IA deja de responder en ella
     * (`pasaAPersona` y no `sigueAtendiendo`; desde, ninguno por defecto: lo decide el negocio en cada
     * protocolo). Opcional: un CRM anterior no lo manda.
     */
    servicios: { clave: string; nombre: string; detieneIa?: boolean }[];
    reglasActivas: number;
    conocimientoVigente: number;
    catalogoActivos: number;
    profesionales: number;
  };
}

/** `GET /api/interno/agente/ia/servicios`. */
export interface RespuestaIndiceServiciosIa {
  servicios: { clave: string; nombre: string; cuandoAplica: string; urgente: boolean }[];
  version: number;
  estado: EstadoConfiguracionIa;
}

/** `GET /api/interno/agente/ia/servicios/:clave`. */
export interface ServicioIaParaAgente extends Omit<ServicioEfectivoIa, 'responsable'> {
  clave: string;
  responsable: ({ clave: string } & ResponsableEfectivoIa) | null;
  editado: boolean;
}

/** `GET /api/interno/agente/ia/profesionales`. */
export interface RespuestaProfesionalesIa {
  profesionales: { nombre: string; especialidades: string[]; servicios: string[]; esReferente: boolean }[];
}

/** Un campo de la ficha. `fuente: 'crm'` = tomado de las columnas del lead o del cliente. */
export interface CampoFichaVista {
  valor: string;
  fuente: FuenteFichaIa | 'crm';
  turnoId: string | null;
  chatwootMensajeId: string | null;
  actualizadoEn: string | null;
}

/** `GET /api/interno/agente/ficha`. */
export interface FichaIa {
  persona: { tipo: TipoPersonaFichaIa; id: string };
  campos: Record<string, CampoFichaVista>;
  faltan: { apartar: FaltanteFicha[]; traspaso: FaltanteFicha[] };
  datosAgendarVersion: number;
  /** Solo en la ficha de un beneficiario: quién escribe y su relación con ella. */
  beneficiario?: BeneficiarioIa;
  /**
   * R14 (batería de regresión, caso «memoria»): solo en la ficha que lee el agente (`GET /api/interno/agente/ficha`) de
   * un lead o un cliente: sus reservas vivas de la agenda de la IA (apartadas o confirmadas, por venir, a su nombre y no
   * de un beneficiario), de cualquier conversación, ordenadas por inicio. Así, si vuelve por otra conversación, el agente
   * ve el cupo que ya tiene y no aparta otro sin liberarlo.
   */
  reservas?: ReservaVivaFichaIa[];
}

/** Una reserva viva de quien escribe (R14, `FichaIa.reservas`). `inicio` y `fin` en hora de Bogotá con su desfase. */
export interface ReservaVivaFichaIa {
  id: string;
  inicio: string;
  fin: string;
  estado: 'apartada' | 'confirmada';
  /** El nombre del catálogo con que se apartó, o `null` (reservas anteriores a la regla). */
  servicio: string | null;
}

/**
 * La persona para quien es la cita cuando no es quien escribe. Su ficha es la de `persona.tipo:
 * 'beneficiario'` y `persona.id: id`. De quien escribe (`solicitante`) solo se guarda la relación; su nombre es el
 * del lead o el cliente.
 */
export interface BeneficiarioIa {
  id: string;
  solicitante: { tipo: 'lead' | 'cliente'; id: string; nombre: string | null };
  /** Qué es de quien escribe, en sus palabras: «mamá», «hija», «amiga» (2 a 40). */
  relacion: string;
  chatwootConversacionId: string;
  creadaEn: string;
}

/** `POST /api/interno/agente/beneficiarios`: crea el beneficiario a partir de la conversación, o devuelve la que ya hay. */
export interface PeticionBeneficiarioIa {
  solicitante: { tipo: 'lead' | 'cliente'; id: string };
  relacion: string;
  chatwootConversacionId: string;
}

export interface RespuestaBeneficiarioIa extends BeneficiarioIa {
  /** false si ya existía para esa conversación, ese solicitante y esa relación. */
  nueva: boolean;
}

/** `PATCH /api/interno/agente/ficha`. */
export interface PeticionFichaIa {
  persona: { tipo: TipoPersonaFichaIa; id: string };
  campos: {
    campo: string;
    valor: string | null;
    fuente: FuenteFichaIa;
    chatwootConversacionId?: string | null;
    chatwootMensajeId?: string | null;
    turnoId?: string | null;
  }[];
}

export interface RespuestaFichaIa extends FichaIa {
  rechazados: { campo: string; mensaje: string }[];
}

/** `POST /api/interno/agente/solicitudes-datos`. */
export interface PeticionSolicitudDatosAgente {
  tipo: TipoSolicitudDatos;
  persona: { tipo: 'cliente' | 'lead'; id: string } | null;
  chatwootConversacionId: string;
  chatwootMensajeId: string;
  resumen: string;
}

export interface RespuestaSolicitudDatosAgente {
  id: string;
  estado: EstadoSolicitudDatos;
  recibidaEn: string;
  venceEn: string | null;
  plazoRespuestaDiasHabiles: number | null;
  nueva: boolean;
}

/** `POST /api/interno/agente/preguntas-sin-respuesta`: lo manda el agente cuando no supo responder. */
export interface PeticionPreguntaSinRespuesta {
  /** Normalizada por el agente ({@link CLAVE_PREGUNTA_SIN_RESPUESTA}): preguntas iguales o muy parecidas, misma clave. */
  clave: string;
  /** De qué trata, en pocas palabras («Servicio de ejemplo»). */
  tema: string;
  /** La pregunta resumida, sin datos personales (seudonimizada). */
  pregunta: string;
  /** Idempotencia: el mismo mensaje no cuenta dos veces. Opcional. */
  chatwootMensajeId?: string | null;
}

export interface RespuestaPreguntaSinRespuestaAgente {
  id: string;
  clave: string;
  veces: number;
  estado: EstadoPreguntaSinRespuesta;
  /** true si es la primera vez que llega esa clave. */
  nueva: boolean;
  /** false si ese `chatwootMensajeId` ya se había contado (reintento). */
  contada: boolean;
}

/** Valida y normaliza el cuerpo de {@link PeticionPreguntaSinRespuesta} (recorta espacios). Todos los errores a la vez. */
export function validarPreguntaSinRespuesta(cuerpo: unknown): { detalles: DetalleCampo[]; valor: PeticionPreguntaSinRespuesta | null } {
  const detalles: DetalleCampo[] = [];
  if (!esObjeto(cuerpo)) return { detalles: [{ campo: 'cuerpo', mensaje: 'Debe ser un objeto.' }], valor: null };
  const texto = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const clave = texto(cuerpo.clave);
  if (!CLAVE_PREGUNTA_SIN_RESPUESTA.test(clave)) {
    detalles.push({ campo: 'clave', mensaje: `Minúsculas, números y guiones; empieza en minúscula o número; hasta ${LIMITES_IA.preguntaClave.max}.` });
  }
  const tema = texto(cuerpo.tema);
  if (tema.length < LIMITES_IA.preguntaTema.min || tema.length > LIMITES_IA.preguntaTema.max) {
    detalles.push({ campo: 'tema', mensaje: `Entre ${LIMITES_IA.preguntaTema.min} y ${LIMITES_IA.preguntaTema.max} caracteres.` });
  }
  const pregunta = texto(cuerpo.pregunta);
  if (pregunta.length < LIMITES_IA.preguntaResumen.min || pregunta.length > LIMITES_IA.preguntaResumen.max) {
    detalles.push({ campo: 'pregunta', mensaje: `Entre ${LIMITES_IA.preguntaResumen.min} y ${LIMITES_IA.preguntaResumen.max} caracteres.` });
  }
  for (const [campo, valor] of [['tema', tema], ['pregunta', pregunta]] as const) {
    if (PARECE_DATO_PERSONAL.test(valor)) detalles.push({ campo, mensaje: 'Parece traer un dato personal (documento, celular o correo): mándala seudonimizada.' });
  }
  let chatwootMensajeId: string | null = null;
  if (cuerpo.chatwootMensajeId !== undefined && cuerpo.chatwootMensajeId !== null) {
    const id = typeof cuerpo.chatwootMensajeId === 'number' ? String(cuerpo.chatwootMensajeId) : texto(cuerpo.chatwootMensajeId);
    if (!/^\d{1,40}$/.test(id)) detalles.push({ campo: 'chatwootMensajeId', mensaje: 'El número del mensaje en Chatwoot, o vacío.' });
    else chatwootMensajeId = id;
  }
  if (detalles.length) return { detalles, valor: null };
  return { detalles, valor: { clave, tema, pregunta, chatwootMensajeId } };
}

//*************************************//
//****  Endpoints del agente ****//
//*************************************//

/** Rutas del agente, relativas a su raíz (`AGENTE_IA_URL`). */
export const RUTAS_AGENTE_IA = {
  vistaPrevia: '/interno/ia/vista-previa',
  probar: '/interno/ia/probar',
  trazas: '/interno/ia/trazas',
} as const;

/** Retención máxima de las trazas en el agente (propuesta, . */
export const TRAZAS_RETENCION_MAX_DIAS = 30;

export interface PeticionVistaPreviaAgente {
  estado: EstadoConfiguracionIa;
  ejemplo: { mensaje: string } | null;
  conversacion: { chatwootConversacionId: string } | null;
}

export interface RespuestaVistaPrevia {
  generadoEn: string;
  seudonimizado: true;
  estado: EstadoConfiguracionIa;
  version: number;
  instrucciones: string;
  reglas: { origen: 'obligatoria' | 'negocio' | 'agente'; texto: string }[];
  servicios: { clave: string; nombre: string; origen: 'negocio' | 'por_defecto' }[];
  conocimiento: { clave: string; tema: string; estado: 'vigente' | 'por_confirmar'; usado: boolean }[];
  ficha: { campos: string[]; faltan: string[] } | null;
  horarios: { laboralResumen: string; atencionAgente: string; festivosProximos: string[]; rafagaEsperaS: number };
  herramientas: { nombre: string; descripcion: string }[];
  mensajes: { rol: 'usuario' | 'asistente'; texto: string }[];
  avisos: string[];
}

export const ETAPAS_TRAZA = ['contexto_crm', 'guardas', 'conocimiento', 'modelo', 'herramientas', 'revisor', 'envio', 'otra'] as const;
export const DECISIONES_TRAZA = ['respondio', 'aparto_cupo', 'paso_a_persona', 'nota_al_equipo', 'silencio', 'pausado'] as const;

export interface TrazaTurno {
  turnoId: string;
  conversacionId: string;
  inicio: string;
  duracionMs: number;
  prueba?: boolean;
  /**
   * La configuración del módulo IA con la que atendió el turno (DEF-M2-07). `origen`: leída del CRM en este turno
   * (`crm`), la última guardada porque el CRM no respondió (`cache`) o la del agente porque nunca la leyó (`por_defecto`).
   */
  configuracion: { version: number; estado: EstadoConfiguracionIa; origen?: 'crm' | 'cache' | 'por_defecto' };
  recibido: { texto: string; adjuntos: string[]; rafaga: number };
  etapas: { nombre: (typeof ETAPAS_TRAZA)[number]; ms: number }[];
  herramientas: { nombre: string; argumentos: Record<string, unknown>; resultado: string; ok: boolean; ms: number; simulado: boolean }[];
  conocimiento: { clave: string; estado: 'vigente' | 'por_confirmar' }[];
  servicio: string | null;
  ficha: { escritos: string[]; faltan: string[] } | null;
  decision: { tipo: (typeof DECISIONES_TRAZA)[number]; motivo: string };
  revisor: { veredicto: 'aprobado' | 'corregido' | 'bloqueado'; observaciones: string } | null;
  respuesta: string | null;
  /**
   * (DEF-M2-07): `usados`, cada modelo que respondió de verdad en el turno (el alias que pidió el agente al gateway y
   * el `model` que devolvió), con cuántas llamadas. Con el respaldo de proveedor, aparecen los dos.
   * los tokens los escribe el agente en su traza (interno), pero el CRM los quita antes de responder al panel
   * (`backend/src/nucleo/sin-consumo.ts`): en lo que llega al panel nunca vienen.
   */
  modelo: { proveedor: string; llamadas: number; tokensEntrada?: number; tokensSalida?: number; usados?: ModeloUsadoTraza[] } | null;
  error: string | null;
}

/** Un modelo que respondió en el turno: proveedor, alias del gateway, el modelo que el gateway dijo usar y las llamadas. */
export interface ModeloUsadoTraza {
  proveedor: string;
  alias: string;
  id: string | null;
  llamadas: number;
}

export interface PeticionProbarAgente {
  sesionId: string;
  estado: EstadoConfiguracionIa;
  mensaje: string;
  reiniciar: boolean;
}

export interface RespuestaProbar {
  sesionId: string;
  respuestas: string[];
  traza: TrazaTurno;
}

export interface RespuestaTrazas {
  turnos: TrazaTurno[];
  siguiente: string | null;
  retencionDias: number;
}

/**
 * `GET /api/ia/trazas` del panel: lo del agente más la persona del CRM de esa conversación, para pedir su ficha
 * (`GET /api/ia/fichas/:personaTipo/:personaId`). Los dos van en `null` si el CRM no la encuentra o si quien consulta
 * no tiene `lead:leer` (para un lead) o `cliente:leer` (para un cliente).
 */
export interface RespuestaTrazasPanelIa extends RespuestaTrazas {
  personaTipo: 'lead' | 'cliente' | null;
  personaId: string | null;
}
