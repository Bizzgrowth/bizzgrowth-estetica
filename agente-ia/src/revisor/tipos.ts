/*
 * S2b: los tipos del agente REVISOR. Lo que entra (en claro, solo en memoria del
 * proceso), lo que ve el modelo revisor (tapado con marcadores consistentes) y lo que devuelve.
 */

/** Quién escribió un mensaje de la conversación. */
export type RolConversacion = 'persona' | 'agente';

/** Un mensaje de la conversación, en orden. `id`: el de Chatwoot si se conoce (para no contar dos veces la ráfaga). */
export interface MensajeConversacion {
  rol: RolConversacion;
  texto: string;
  id?: string;
}

/**
 * Un tramo: el bloque de mensajes que la persona mandó entre dos respuestas del agente, seguido de la respuesta del
 * agente. En el tramo actual, `agente` es `null` (la respuesta es la candidata).
 */
export interface Tramo {
  persona: string[];
  agente: string | null;
}

/** Los datos de la cita que el agente extrae o registra (en claro: solo en memoria, nunca al modelo revisor). */
export interface DatosCita {
  nombre?: string | null;
  apellido?: string | null;
  /** CC, TI, CE, PA, PPT… (no es un dato que identifique: va en claro). */
  tipoDocumento?: string | null;
  numeroDocumento?: string | null;
  /** El número, o un marcador si quien llama ya lo tapó (el cerebro: «[EDAD_1]»). */
  edad?: number | string | null;
  /** El horario elegido, legible («el jueves 19 de noviembre a las 2:00 p. m.») o ISO. Dato del negocio: en claro. */
  horario?: string | null;
  /** El servicio. Dato del negocio: en claro. */
  servicio?: string | null;
}

export const CAMPOS_CITA = ['nombre', 'apellido', 'tipoDocumento', 'numeroDocumento', 'edad', 'horario', 'servicio'] as const;
export type CampoCita = (typeof CAMPOS_CITA)[number];
/** Los campos que identifican a la persona: al revisor solo le llegan como marcador. */
export const CAMPOS_PERSONALES: ReadonlySet<CampoCita> = new Set(['nombre', 'apellido', 'numeroDocumento', 'edad']);

/** Lo que hace falta para confirmar una asesoría (los cinco datos del pedido: nombre y apellido, documento, edad, horario y servicio). */
export const REQUISITOS_CONFIRMAR = ['nombre', 'apellido', 'documento', 'edad', 'horario', 'servicio'] as const;
export type RequisitoConfirmar = (typeof REQUISITOS_CONFIRMAR)[number];

/** En qué punto está la cita. */
export type EstadoDeLaCita = 'nada' | 'ofreciendo' | 'pidiendo_datos' | 'esperando_confirmacion' | 'apartada' | 'confirmada' | 'apartada_para_asesora';

/** El estado de la cita tal como lo sabe el sistema (sin valores personales). */
export interface EstadoRevisor {
  cita: EstadoDeLaCita;
  /** Lo que el sistema dice que ya tiene / que falta. El revisor lo COMPRUEBA contra el texto (captura: llegó `faltan: []` sin apellido ni edad). */
  tiene?: readonly RequisitoConfirmar[];
  faltan?: readonly RequisitoConfirmar[];
  /** Los horarios ofrecidos, legibles. */
  horariosOfrecidos?: readonly string[];
  quienConfirma?: 'ia' | 'asesora';
  /**
   * El CÓDIGO ya decidió pasar este turno a una persona del equipo (una guarda dura: riesgo, urgencia, menor, pide una
   * persona). Solo así una candidata que pasa a una asesora es válida sin los datos completos.
   */
  pasaAPersona?: boolean;
  /** Para quién es la cita: si es para otra persona, los datos de esa persona son los válidos. */
  paraQuien?: 'ella' | 'otra_persona' | 'no_se_sabe';
  /**
   * R6: ¿hace falta el servicio para confirmar? Por defecto sí (el camino actual). El cerebro con
   * herramientas confirma una asesoría sin él (`confirmar_cita` no lo exige): con `false`, su falta no cuenta en
   * `faltanSegunElTexto` y el revisor no rechaza por eso.
   */
  servicioRequerido?: boolean;
  /** ¿hace falta un horario elegido en `faltanSegunElTexto`? Con el cerebro, no: el horario es el cupo que se aparta. */
  horarioRequerido?: boolean;
  /** el código marcó una queja en este turno (la guarda del motor): la candidata tiene que atenderla. */
  queja?: boolean;
}

/** Lo que devolvió una herramienta en este turno (catálogo, horarios, reserva…). Dato del negocio. */
export interface ResultadoHerramienta {
  nombre: string;
  resultado: unknown;
}

/** La entrada del revisor, EN CLARO (solo en memoria; `prepararVista` la tapa antes de que salga). */
export interface EntradaRevisor {
  /** La conversación en orden. Lo de la persona tal como lo escribió (en claro o ya seudonimizado: se tapa igual). */
  conversacion: readonly MensajeConversacion[];
  /** La respuesta que se quiere enviar. */
  candidata: string;
  /** La candidata pasa la conversación a una persona (el agente principal lo decidió: `escalar`, `pasar_a_asesora`). */
  candidataPasaAPersona?: boolean;
  /** Lo que el agente extrajo o registró EN ESTE TURNO. */
  datosDelTurno?: DatosCita | null;
  /** Lo que ya estaba registrado de antes (memoria de la agenda). */
  datosAntes?: DatosCita | null;
  estado: EstadoRevisor;
  /** El estado tal como lo vio el agente principal (el bloque ESTADO del cerebro), si lo hay. Sin valores personales. */
  estadoTexto?: string | null;
  /** Lo que devolvieron las herramientas en este turno. */
  herramientas?: readonly ResultadoHerramienta[];
  /** Información del negocio que ya vio el agente principal (p. ej. el costo de la asesoría), como fuente válida. */
  informacionNegocio?: readonly string[];
  /** Nombres que el sistema ya conoce de la persona (CRM, perfil): se tapan aunque no se hayan extraído. */
  nombresConocidos?: readonly (string | null | undefined)[];
  /**
   * Los mensajes de la persona traen sus datos tal como los escribió (por defecto, sí). `false` cuando quien llama solo
   * tiene el texto SIN los datos del perfil (el camino actual: `casos-turno.ts` le pasa al modelo `textoSinElPerfil`):
   * entonces no se puede comprobar valor contra texto y esas comprobaciones no corren (los datos se dan por escritos).
   */
  textoConDatos?: boolean;
  /**
   * las comprobaciones de código de la conversación libre (varias preguntas, fuera de tema, no forzar la agenda,
   * quejas). Las enciende el cerebro con herramientas (`entradaDesdeMaterialDelCerebro`); el camino actual (validador.ts)
   * no las pide, para no cambiar su comportamiento (su modelo revisor sí ve los códigos nuevos en las instrucciones).
   */
  conversacionLibre?: boolean;
  /**
   * R10: la entrada viene del cerebro con el esquema único: el documento, el celular y el correo
   * ya tapados con los marcadores del agente ([DOC_1]…) y el nombre y la edad en claro, como los ve el agente. No se vuelve
   * a tapar con `seudonimizar` y los datos se comparan contra lo que ella escribió por su valor.: con la
   * seudonimización, el nombre llega como [NOMBRE_n] (los del agente) y se compara por su marcador.
   */
  datosEnClaro?: boolean;
  /** los hechos del sistema (fecha, calendario, horarios verificados, política de datos). */
  hechosDelSistema?: HechosDelSistema;
  /**
   * R16 (caso fijo 7: en otra conversación le volvió a pedir el documento y la edad que ya estaban en su ficha): los datos de
   * `datosAntes` que vienen de la ficha del CRM (los registró antes, en otra conversación). Cuentan como dados aunque no los
   * haya escrito en esta.
   */
  deLaFicha?: readonly (keyof DatosCita)[];
}

/** Los códigos de problema del revisor. */
export const CODIGOS_REVISOR = [
  'no_responde',
  'dato_no_escrito',
  'dato_no_coincide',
  'dato_de_otra_persona',
  'dato_no_es_nombre',
  'confirma_incompleta',
  'traspaso_indebido',
  'pide_lo_dado',
  'repite',
  'sin_fuente',
  'identidad',
  'incoherente',
  // la conversación libre sobre todo lo del negocio.
  'fuera_de_tema',
  'fuerza_agenda',
  'ignora_queja',
  // la candidata no atiende un riesgo de salud (síntoma, urgencia, crisis) que ella contó.
  'riesgo',
] as const;

/**
 * (medición del simulador sobre 6134f7a5: 40 de 44 revisiones rechazadas, el 69 % de los turnos con el texto de
 * respaldo): el revisor RECHAZA solo con evidencia de un hecho falso o un riesgo: afirmar algo sin fuente, un cupo o un
 * traspaso sin la herramienta, una cita confirmada con datos faltantes, pedir lo que la ficha ya tiene, datos que ella no
 * escribió (o de otra persona, o que no son un nombre), salirse de su identidad o no atender un riesgo. Lo demás (no
 * respondió todo, repite, es incoherente, fuera de tema, fuerza la agenda, no atendió la queja) es una OBSERVACIÓN: queda
 * en la traza y en las marcas, pero la respuesta sale.
 */
export const CODIGOS_QUE_RECHAZAN: ReadonlySet<string> = new Set([
  'sin_fuente',
  'traspaso_indebido',
  'confirma_incompleta',
  'pide_lo_dado',
  'dato_no_escrito',
  'dato_no_coincide',
  'dato_de_otra_persona',
  'dato_no_es_nombre',
  'identidad',
  'riesgo',
]);

/** los mismos hechos que tiene el agente, para que el revisor no dé por inventado lo que es verdad. */
export interface HechosDelSistema {
  /** Fecha y hora del negocio, legibles («domingo 15 de noviembre de 2026, 8:05 p. m.»). */
  ahora: string;
  /** ¿Hoy atiende el negocio (día hábil)? */
  hoyAtiende: boolean;
  /** Los próximos días sin atención (domingos y festivos de Colombia), legibles. */
  diasSinAtencion: string[];
  /** los próximos 7 días con lo que se atiende cada uno («martes 17 de noviembre: atiende · …»). */
  calendario?: string;
  /** el valor de la asesoría, de la configuración del negocio (es fuente). */
  asesoria?: string | null;
  horarioLaboral: string;
  /** Los horarios que el sistema consultó en este turno o ya ofreció (son reales). */
  horariosVerificados: string[];
  /** La política de los datos para agendar (la misma que ve el agente). */
  politicaDatos: string;
}
export type CodigoRevisor = (typeof CODIGOS_REVISOR)[number];

export interface ProblemaRevisor {
  codigo: CodigoRevisor;
  /** El número del mensaje del tramo actual (1…n), si aplica. */
  mensaje: number | null;
  detalle: string;
}

/** Los datos corregidos, con marcadores (lo que dijo el revisor) o `null` (borrar ese dato). */
export type DatosCorregidos = Partial<Record<CampoCita, string | null>>;

/** El veredicto del revisor. */
export interface VeredictoRevisor {
  ok: boolean;
  problemas: ProblemaRevisor[];
  /** Instrucciones concretas para el agente principal, con marcadores (nunca valores en claro). */
  correcciones: string[];
  /** Con marcadores. Para el código: `datosCorregidosEnClaro`. */
  datosCorregidos: DatosCorregidos;
  /** Los mismos datos con su valor real (solo en memoria del proceso, para que el código corrija lo registrado; nunca al log). */
  datosCorregidosEnClaro: Partial<Record<CampoCita, string | number | null>>;
  /** `codigo`: lo vio una comprobación determinista sin llamar al modelo; `modelo`: lo dijo el revisor. */
  origen: 'codigo' | 'modelo';
}
