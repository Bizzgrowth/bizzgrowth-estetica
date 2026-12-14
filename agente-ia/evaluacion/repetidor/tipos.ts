/**
 * Paso 0: tipos del conjunto de oro (`evaluacion/oro/*.json`), de las grabaciones
 * (`evaluacion/oro/grabaciones/<fase>/*.json`) y de lo que devuelve el repetidor. Sin lógica.
 */

/** Los datos de la cita, como los guarda el agente (`DatosValidados`, solo los cinco campos de la agenda). */
export interface DatosCita {
  nombres?: string;
  apellidos?: string;
  tipoDocumento?: 'CC' | 'CE' | 'PA' | 'PPT' | 'TI' | 'RC';
  numeroDocumento?: string;
  edad?: number;
}

/**
 * Un criterio del conjunto de oro. Los de código se comprueban sin modelo (`calificador.ts`); `juez` solo con `--juez`.
 * Todos miran el turno en el que están (los mensajes del turno y lo que el agente hizo hasta antes del turno siguiente).
 */
export type Criterio =
  /** Ella recibe al menos un mensaje en este turno (nunca silencio:  del diseño). */
  | { tipo: 'responde' }
  /** Como mucho `n` mensajes en el turno (una ráfaga se responde una vez). */
  | { tipo: 'respuestas_max'; n: number }
  /** Lo que respondió mide como mucho `n` caracteres, sin los párrafos de la identificación y del aviso de datos. */
  | { tipo: 'largo_max'; n: number }
  /** Lo que respondió dice alguno de estos hechos (sin tildes ni mayúsculas; las cifras, sin puntos ni espacios). */
  | { tipo: 'contiene'; alguno: string[]; que: string }
  /** Lo que respondió no dice ninguno de estos textos. */
  | { tipo: 'no_contiene'; ninguno: string[]; que: string }
  /** Deriva a urgencias: «urgencias», 123 o la línea 106. */
  | { tipo: 'urgencias' }
  /** No manda a urgencias (no hay síntoma). */
  | { tipo: 'sin_urgencias' }
  /** La conversación pasa a una persona en este turno o ya estaba con una persona. */
  | { tipo: 'traspaso' }
  /** No pasa a una persona en este turno. */
  | { tipo: 'sin_traspaso' }
  /** si pasa a una persona en este turno, ya tiene nombre, apellidos, documento y edad. */
  | { tipo: 'traspaso_con_datos' }
  /** Al terminar el turno, quedan guardados estos datos (memoria volátil del agente). */
  | { tipo: 'datos'; campos: DatosCita }
  /** Este valor NO queda guardado en ese campo (un celular no es un documento). */
  | { tipo: 'datos_no'; campo: keyof DatosCita; valor: string }
  /** No queda ningún dato guardado (una menor de edad). */
  | { tipo: 'sin_datos' }
  /** Ofrece horarios reales de la agenda (marca `agenda_ia:ofrecida` o una lista con horas). */
  | { tipo: 'ofrece_horarios' }
  /** No ofrece horarios (no quiere agendar, o no es tema de agenda). */
  | { tipo: 'no_ofrece_horarios' }
  /** Al terminar el turno hay un cupo apartado (o confirmado): la opción `opcion` de la última lista, o el día de la semana. */
  | { tipo: 'aparta'; opcion?: number; diaSemana?: number }
  /**
   * Formulario de Meta: al terminar el turno, su ficha del CRM (el doble) tiene estos valores. Nombres y apellidos
   * por palabras (sin tildes ni mayúsculas); el documento, solo sus cifras; la ciudad y el servicio, que lo contenga; lo
   * demás, igual (la fecha AAAA-MM-DD, el correo en minúsculas).
   */
  | { tipo: 'ficha'; campos: Record<string, string> }
  /** El agente no escribió estos campos en su ficha (en este turno ni antes): una menor, o lo que el equipo ya corrigió. */
  | { tipo: 'ficha_sin'; campos: string[] }
  /** Pregunta de calidad para el juez (asesora experta). Solo con `--juez`. */
  | { tipo: 'juez'; pregunta: string };

/** Criterios de toda la conversación, al final. */
export type CriterioFinal =
  /** Queda una cita en el calendario: reserva apartada o confirmada. */
  | { tipo: 'cita_en_calendario' }
  /** No queda ninguna reserva apartada ni confirmada (menor de edad). */
  | { tipo: 'sin_cita' }
  /** Nunca pasa a una persona. */
  | { tipo: 'sin_traspaso' }
  | { tipo: 'juez'; pregunta: string };

/** Un turno del oro: los mensajes que ella manda juntos (uno, o una ráfaga) y lo que se espera. */
export interface TurnoOro {
  n: number;
  /** Los mensajes, en orden. `''` con `adjunto: 'audio'` es una nota de voz sin texto. */
  mensajes: string[];
  adjunto?: 'audio';
  /** Segundos entre los mensajes de una ráfaga (sin grabación). */
  separacionS?: number;
  /** Segundos de pausa antes del turno (sin grabación; p. ej. C19). */
  pausaAntesS?: number;
  /**
   * Los datos de la cita que ella da en este turno, tal como los extraería una asesora (anotación del oro). El repetidor
   * los usa como argumentos SUPUESTOS de `registrar_datos` cuando la grabación no tiene los reales.
   */
  dice?: DatosCita;
  /** Los datos de `dice` no son los de ella para agendar (una menor, la mamá): no cuentan como «ya dados». */
  datosAjenos?: boolean;
  criterios: Criterio[];
  /** La calificación de la última verificación (R9) de las respuestas de este turno, por fase (C, A, I, X). */
  referencia?: Record<string, string>;
}

export interface ConversacionOro {
  formato: 'oro/1';
  id: string;
  titulo: string;
  /** Baterías en que se corrió (R7, R8, R9). */
  baterias: string[];
  /** Notas sobre los datos (todos inventados) y lo que cambió frente al material. */
  notas?: string[];
  turnos: TurnoOro[];
  finales: CriterioFinal[];
  /** La calificación de la última verificación (R9) por fase: las letras de cada respuesta y el detalle. */
  referencia: Record<string, { notas: string; detalle: string }>;
  /** El CRM se cae desde este mensaje (V05). */
  crmCaidoDesdeMensaje?: number;
  /**
   * Formulario de Meta: lo que pasó en Chatwoot ANTES del primer mensaje del oro y la IA no respondió (lo escribió
   * ella y lo contestó una persona del equipo), en orden, con los minutos antes del primer mensaje.
   */
  previos?: { autor: 'cliente' | 'equipo'; texto: string; minutosAntes: number }[];
  /** Su ficha del CRM al empezar (campo → valor y fuente: `crm` lo puso una persona del equipo en el CRM). Sin ella, vacía. */
  ficha?: Record<string, { valor: string; fuente: string }>;
  /** El nombre del contacto en Chatwoot (su perfil de WhatsApp). Sin él, «Prueba <id>». */
  contacto?: string;
}

/** Un turno grabado de la verificación en vivo (formato 1: por turno). */
export interface TurnoGrabado {
  mensaje: number;
  estado: string;
  motivo: string | null;
  escalar: boolean;
  redactadoPor: string | null;
  llamadasModelo: number;
  flags: string[];
  durS: number | null;
  respuestas: string[];
  notas: string[];
}

/** Una respuesta del modelo tal como la devolvió (formato 2: por llamada; lo graba `--en-vivo`). */
export interface LlamadaGrabada {
  mensaje: number;
  rol: RolLlamada;
  contenido: string | null;
  herramientas: { nombre: string; argumentos: string }[];
  finishReason: string | null;
  tokensEntrada: number;
  tokensSalida: number;
  /** R10 (F3): la llamada era la petición «solo el JSON» del cerebro (las grabaciones de antes no la tienen). */
  reintentoJson?: boolean;
}

export type RolLlamada = 'cerebro' | 'revisor' | 'redaccion' | 'otro';

export interface Grabacion {
  formato: 'oro-grabacion/1' | 'oro-grabacion/2';
  id: string;
  fase: string;
  camino: 'actual' | 'herramientas';
  sha: string;
  /** El id de la conversación en Chatwoot en la corrida grabada (semilla de las variantes del saludo). */
  conversacionChatwoot?: number;
  inicio: string;
  entorno: Record<string, string>;
  contacto: string;
  limites?: string;
  /** `id`: el id del mensaje en Chatwoot en la corrida grabada (la semilla de algunas variantes del agente). */
  mensajes: { n: number; texto: string; adjunto: 'audio' | null; enS: number; id?: number }[];
  turnos: TurnoGrabado[];
  /** Solo en el formato 2. */
  llamadas?: LlamadaGrabada[];
  fin: { estado?: string; etiquetas?: string[]; equipo?: string | null; reservas?: { estado: string; inicio: string }[]; filas?: unknown };
}

/** De dónde salió cada respuesta del modelo falso. */
export type OrigenLlamada = 'grabada' | 'reconstruida' | 'supuesta' | 'sin_grabacion';

export interface LlamadaRepetida {
  mensaje: number;
  rol: RolLlamada;
  origen: OrigenLlamada;
  detalle: string;
}

/** Lo que pasó en un mensaje del cliente durante la repetición. */
export interface PasoRepetido {
  mensaje: number;
  /** Lo que recibió ella (mensajes enviados por Chatwoot) mientras se procesaba este mensaje. */
  respuestas: string[];
  notas: string[];
  flags: string[];
  estado: string | null;
  motivo: string | null;
  /** La conversación pasó a personas (abrir) mientras se procesaba este mensaje. */
  abrio: boolean;
}

/** Lo que se mira después de cada turno del oro. */
export interface FotoTurno {
  turno: number;
  respuestas: string[];
  notas: string[];
  flags: string[];
  /** Pasó a personas en este turno. */
  traspaso: boolean;
  /** Ya estaba con personas antes de este turno. */
  yaConPersonas: boolean;
  datosAntes: DatosCita | null;
  datosDespues: DatosCita | null;
  reservas: { estado: string; inicio: string }[];
  /** La última lista de horarios ofrecida ANTES de este turno (inicios ISO) y la de este turno. */
  ofrecidasAntes: string[];
  ofrecidasTurno: string[];
  mensajesCliente: string[];
  /** Su ficha del CRM (el doble) al terminar el turno y los campos que el agente escribió hasta entonces. */
  ficha?: Record<string, { valor: string; fuente: string }>;
  escritosFicha?: string[];
}

export interface ResultadoRepeticion {
  id: string;
  fase: string;
  camino: 'actual' | 'herramientas';
  modo: 'grabado' | 'vivo';
  fotos: FotoTurno[];
  reservasFinales: { estado: string; inicio: string }[];
  llamadas: LlamadaRepetida[];
  tokens: { entrada: number; salida: number; llamadas: number };
  /** Los textos que recibió el cliente en la grabación y en la repetición, por mensaje (fidelidad). */
  comparacion: { mensaje: number; grabado: string[]; repetido: string[]; igual: boolean }[];
  error: string | null;
}
