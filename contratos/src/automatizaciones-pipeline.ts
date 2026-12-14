import type { MensajeAutomaticoSugerido } from './campanas-segmentos';
import type { AccionDisparadorEntrada, CondicionExtraEntrada, EntradaDisparador } from './disparadores';
import type { TipoPersonaPipeline } from './pipeline-asesoras';

/**
 * Automatizaciones del pipeline para quien no es técnica: encenderlas desde el CRM, ver por qué una persona está en
 * una etapa, probar una regla con una persona sin ejecutar nada y las recetas listas. Contrato entre
 * `backend/src/modulos/pipeline-asesoras/casos-automatizaciones.ts` y el panel
 * (`frontend-crm/src/app/paginas/pipeline-asesoras/`). Migración 180. Todo con `pipeline:administrar`, salvo el
 * historial de una persona (`pipeline:leer`, como su etapa en la ficha).
 */

//****  Interruptores: el CRM manda, el servidor frena  ****//

export const CLAVES_INTERRUPTOR_AUTOMATIZACION = ['disparadores', 'acciones_etapa', 'pipeline_auto'] as const;
export type ClaveInterruptorAutomatizacion = (typeof CLAVES_INTERRUPTOR_AUTOMATIZACION)[number];

/** La variable del servidor de cada interruptor (el freno de emergencia). */
export const VARIABLE_INTERRUPTOR_AUTOMATIZACION: Readonly<Record<ClaveInterruptorAutomatizacion, string>> = {
  disparadores: 'CRM_DISPARADORES',
  acciones_etapa: 'CRM_PIPELINE_ACCIONES',
  pipeline_auto: 'CRM_PIPELINE_AUTO',
};

export const TEXTO_INTERRUPTOR_AUTOMATIZACION: Readonly<Record<ClaveInterruptorAutomatizacion, { titulo: string; ayuda: string }>> = {
  disparadores: {
    titulo: 'Reglas automáticas',
    ayuda: 'Las reglas «Cuando… entonces…» de abajo. Apagadas, se pueden crear y probar, pero no hacen nada.',
  },
  acciones_etapa: {
    titulo: 'Acciones al llegar a una etapa',
    ayuda: 'Lo que pasa cuando alguien entra a una etapa: poner una etiqueta, marcarla como cliente, avisar a Meta o a otro sistema.',
  },
  pipeline_auto: {
    titulo: 'Colocación automática',
    ayuda: 'El CRM pone a cada lead en su etapa según su conversación: si pregunta por un tratamiento, si eligió día y hora, si mandó el comprobante.',
  },
};

/**
 * De dónde sale el estado:
 * - `crm`: lo decide quien administra el pipeline en el CRM;
 * - `freno`: la variable del servidor dice `apagado` (freno de emergencia) o trae un valor que no se entiende;
 * - `prueba`: la colocación automática está en ensayo en el servidor (calcula, no mueve).
 */
export type OrigenInterruptor = 'crm' | 'freno' | 'prueba';

export interface InterruptorAutomatizacionVista {
  clave: ClaveInterruptorAutomatizacion;
  titulo: string;
  ayuda: string;
  encendido: boolean;
  /** `false`: el CRM no lo puede cambiar (freno del servidor o ensayo). */
  editable: boolean;
  origen: OrigenInterruptor;
  /** Por qué no se puede cambiar, en palabras del negocio. */
  motivo: string | null;
  /**
   * Está encendido pero no hace nada, y cómo arreglarlo (hoy: la colocación automática sin pipeline que reciba a los
   * leads nuevos). `null` o ausente si no hay nada que decir.
   */
  aviso?: string | null;
  cambiadoEn: string | null;
  cambiadoPor: string | null;
}

//****  Dónde entran los leads nuevos (el pipeline estándar)  ****//

/**
 * El pipeline y la etapa donde entran los leads nuevos (la regla `general` de `pipeline_etapa_auto`), y desde donde
 * la colocación automática los sigue moviendo. Solo puede haber un pipeline con colocación automática: elegir otro le
 * quita la suya al anterior (nadie cambia de etapa por eso).
 */
export interface EntradaLeadsVista {
  /** Donde entran hoy, o `null` si no entran a ninguna parte. */
  actual: { pipelineId: string; pipelineNombre: string; etapaId: string; etapaNombre: string } | null;
  /** Por qué no entran a ninguna parte, en palabras del negocio; `null` si entran. */
  problema: string | null;
  /** Los pipelines activos de leads con sus etapas, para elegir. `automatico`: hoy tiene colocación automática. */
  opciones: { id: string; nombre: string; automatico: boolean; etapas: { id: string; nombre: string }[] }[];
}

export interface FijarEntradaLeadsEntrada {
  pipelineId: string;
  etapaId: string;
}

export interface CambiarInterruptorEntrada {
  encendido: boolean;
}

/** Lo que vale la variable del servidor, ya normalizado. */
export type ValorServidorInterruptor = 'crm' | 'encendido' | 'apagado' | 'ensayo' | 'desconocido';

/** `''` o `panel`: manda el CRM. `encendido`: manda el CRM y, sin decisión guardada, encendido. `apagado`: freno. */
export function valorServidorInterruptor(crudo: string | undefined, admiteEnsayo = false): ValorServidorInterruptor {
  const v = (crudo ?? '').trim().toLowerCase();
  if (v === '' || v === 'panel') return 'crm';
  if (v === 'encendido' || v === 'apagado') return v;
  if (v === 'ensayo' && admiteEnsayo) return 'ensayo';
  return 'desconocido';
}

/**
 * Si está encendido (pura). `crm`: la decisión guardada en el CRM, `null` si nunca se tocó.
 * - servidor `apagado` o desconocido: apagado y el CRM no lo cambia (freno);
 * - servidor `ensayo`: no encendido (calcula sin mover) y el CRM no lo cambia;
 * - servidor `encendido`: lo que diga el CRM; sin decisión, encendido (como antes de poder cambiarlo desde el CRM);
 * - servidor vacío o `panel`: lo que diga el CRM; sin decisión, apagado.
 */
export function resolverInterruptor(servidor: ValorServidorInterruptor, crm: boolean | null): { encendido: boolean; editable: boolean; origen: OrigenInterruptor } {
  if (servidor === 'apagado' || servidor === 'desconocido') return { encendido: false, editable: false, origen: 'freno' };
  if (servidor === 'ensayo') return { encendido: false, editable: false, origen: 'prueba' };
  if (servidor === 'encendido') return { encendido: crm ?? true, editable: true, origen: 'crm' };
  return { encendido: crm ?? false, editable: true, origen: 'crm' };
}

//****  Cómo coloca a las personas el CRM solo (reglas por etapa del pipeline automático)  ****//

/** La regla de colocación automática de cada etapa, en palabras. Las claves son las de `pipeline_etapa_auto.regla`. */
export const TEXTO_COLOCACION_AUTOMATICA: Readonly<Record<string, string>> = {
  general: 'Entra aquí cada conversación nueva que todavía no muestra interés en agendar.',
  seguimiento_diario: 'Cada día a las 7:00 entra quien lleva 24 horas o más sin responder al último mensaje del negocio. Sale cuando vuelve a escribir.',
  potencial: 'Llega quien pregunta por un tratamiento o dice que quiere agendar, sin día ni hora todavía.',
  pendiente_datos: 'Llega quien ya eligió día y hora y le faltan sus datos.',
  pago_sin_confirmar: 'Llega quien está en el paso del pago o mandó un comprobante que falta validar.',
  asesoria: 'Llega quien tiene la cita o el cupo confirmado, o cuando el equipo pone la etiqueta «cita-agendada».',
  asesoria_perdida: 'Llega quien no asistió, canceló o perdió el cupo de la asesoría.',
  logrado: 'Llega quien asistió a la cita o tiene un pago validado.',
  ventas_perdidos: 'Llega quien pidió no recibir más mensajes. De aquí no la saca nadie automáticamente.',
  manual: 'Solo se mueve a mano.',
  manual_sin_salida: 'Solo se mueve a mano, y la colocación automática nunca saca a nadie de aquí.',
};

/** Por qué la colocación automática movió a alguien (la parte de `regla.motivo` después del punto). */
export const TEXTO_MOTIVO_AUTOMATICO: Readonly<Record<string, string>> = {
  paso_pago: 'estaba en el paso del pago',
  comprobante: 'mandó un comprobante',
  paso_dia_hora: 'eligió día y hora',
  paso_datos: 'faltaban sus datos para la cita',
  paso_cita: 'la IA le propuso la cita',
  paso_interes: 'preguntó por un tratamiento',
  etiqueta_agendar: 'quiere agendar (etiqueta de la agenda)',
  intencion_agendar: 'dijo que quiere agendar',
  sin_senal: 'escribió por primera vez',
  cita_asistida: 'asistió a la cita',
  pago_validado: 'se validó su pago',
  cita_confirmada: 'se confirmó su cita',
  reserva_confirmada: 'la IA le confirmó un cupo',
  baja_vigente: 'pidió no recibir más mensajes',
  cita_no_asistio: 'no asistió a la cita',
  cita_cancelada: 'canceló la cita',
  cita_liberada: 'se liberó su cupo',
  reserva_liberada: 'se liberó el cupo que le apartó la IA',
  etiqueta_cita_agendada: 'el equipo puso la etiqueta «cita-agendada»',
  pago_por_validar: 'tiene un pago por validar',
  tope_etiqueta: 'tiene la etiqueta «consulta-negocio»',
  resuelta_sin_etapa: 'su conversación estaba cerrada y no tenía etapa',
  sin_respuesta_24h: 'llevaba 24 horas o más sin responder',
  alta_lead: 'la IA creó su ficha',
  alta_manual: 'se creó su ficha',
};

/** «la IA le confirmó un cupo» a partir de `asesoria.reserva_confirmada`; un código desconocido, una frase neutra. */
export function motivoAutomaticoEnPalabras(regla: string | null | undefined): string {
  const motivo = (regla ?? '').split('.')[1] ?? '';
  return TEXTO_MOTIVO_AUTOMATICO[motivo] ?? 'por lo que dice su conversación';
}

/** `GET …/pipelines/:id/colocacion`: la regla de colocación automática de cada etapa (solo las que tienen una). */
export interface ColocacionEtapaVista {
  etapaId: string;
  regla: string;
  texto: string;
}

//****  Historial de una persona: por qué está aquí  ****//

export const TIPOS_EVENTO_HISTORIAL = ['movimiento', 'regla', 'accion_etapa', 'whatsapp'] as const;
export type TipoEventoHistorial = (typeof TIPOS_EVENTO_HISTORIAL)[number];

/** Un hecho, en palabras: «Pasó a Agendada · la movió la regla «Abono pagado»». Sin texto del cliente. */
export interface EventoHistorialVista {
  tipo: TipoEventoHistorial;
  en: string;
  /** Lo que pasó. */
  titulo: string;
  /** Por qué o quién. */
  detalle: string;
  /** `hecha`, `pendiente`, `omitida`, `fallida` (reglas y acciones); los movimientos, `hecha`. */
  estado: 'hecha' | 'pendiente' | 'omitida' | 'fallida';
}

export interface HistorialAutomatizacionesVista {
  persona: { tipo: TipoPersonaPipeline; id: string };
  /** Lo más reciente primero (como mucho {@link HISTORIAL_MAX}). */
  eventos: EventoHistorialVista[];
}

export const HISTORIAL_MAX = 30;

//****  Mandarle un WhatsApp desde una regla  ****//

/**
 * Un mensaje automático (Campañas, tipo «Mensaje automático») que una regla puede usar. Solo se elige si está
 * `disponible`: aprobado por otra persona en el CRM y con su plantilla aprobada por Meta. Los demás se enseñan con su
 * estado en palabras para que el negocio sepa qué falta.
 */
export interface CampanaParaReglaVista {
  id: string;
  nombre: string;
  /** El nombre de la plantilla de WhatsApp. */
  plantilla: string;
  /** Lo que dice el mensaje (el cuerpo de la plantilla), para leerlo antes de elegirlo. */
  cuerpo: string | null;
  /** Se puede elegir ya. */
  disponible: boolean;
  /** «Aprobada por Meta», «Esperando a Meta», «Rechazada por Meta: …». */
  estadoMeta: string;
  /** Qué falta para poder elegirlo, en palabras (`null` si está disponible). */
  falta: string | null;
}

/** `GET …/automatizaciones/campanas`: si se puede mandar un WhatsApp desde una regla y con qué mensajes automáticos. */
export interface CampanasParaReglasVista {
  /** El envío de campañas está encendido y configurado en el servidor. Si no, la acción no se puede activar. */
  envioActivo: boolean;
  /** Por qué no, en palabras del negocio. */
  motivo: string | null;
  /** Quien mira puede enviar campañas (el mismo permiso que «Enviar campaña»). */
  puedeEnviar: boolean;
  /** Quien mira puede crear un mensaje automático en Campañas (`campana:administrar`). */
  puedeCrear?: boolean;
  campanas: CampanaParaReglaVista[];
}

/** La frase que se enseña al encender el WhatsApp en una regla. */
export const AVISO_WHATSAPP_REGLA =
  'A la persona le llega el mensaje automático elegido, solo si autorizó recibir mensajes y dentro del horario de envío. Una sola vez por persona y mensaje.';

/** El parámetro de la dirección de Campañas que abre «Nuevo mensaje automático» (con `volver` para regresar). */
export const PARAMETRO_NUEVO_MENSAJE_AUTOMATICO = 'nuevo';

//****  Probar una regla con una persona (sin ejecutar nada)  ****//

/** Una persona que está en algún pipeline, para elegirla al probar. */
export interface PersonaPruebaVista {
  tipo: TipoPersonaPipeline;
  id: string;
  nombre: string;
  pipelineNombre: string;
  etapaNombre: string;
}

export interface SimularReglaEntrada {
  /** La regla tal como está en el editor (sin guardar), con la misma forma que al crearla. */
  regla: EntradaDisparador;
  persona: { tipo: TipoPersonaPipeline; id: string };
}

/** `si`: se cumple; `no`: no se cumple; `espera`: se cumplirá más adelante; `info`: un dato. */
export type EstadoPasoSimulacion = 'si' | 'no' | 'espera' | 'info';

export interface PasoSimulacionVista {
  estado: EstadoPasoSimulacion;
  texto: string;
}

export interface SimulacionReglaVista {
  persona: { nombre: string; donde: string };
  /** El «cuándo», las condiciones y lo que haría (o por qué no). */
  pasos: PasoSimulacionVista[];
  /** Una frase final: «Con esta persona, la regla la movería a «Seguimiento»» o «… no haría nada». */
  resumen: string;
}

//****  Vista previa de una regla de fecha u hora  ****//

/** `POST …/automatizaciones/alcance` (`{ regla }`): a cuántas personas tocaría hoy, sin nombres. */
export interface AlcanceReglaVista {
  /** Cuántas cumplen hoy las condiciones de «a quién». */
  cumplen: number;
  leads: number;
  clientes: number;
  /** El tope por corrida y a cuántas les tocaría (el resto, en la corrida siguiente). */
  tope: number;
  tocaria: number;
  /** La próxima vez que llega su hora (ISO y en palabras), o `null` si ya pasó. */
  proxima: string | null;
  proximaTexto: string | null;
  /** Algo que impide contar bien (sin lectura de Chatwoot para mirar etiquetas), en palabras. */
  aviso: string | null;
}

//****  Recetas  ****//

/** Lo que una receta necesita que elija el negocio (una etapa); se propone la que más se parece por nombre. */
export interface HuecoEtapaReceta {
  clave: string;
  /** «la etapa de seguimiento». */
  pregunta: string;
  /** Palabras para proponer la etapa por su nombre (sin tildes ni mayúsculas). */
  pistas: string[];
}

export interface RecetaAutomatizacion {
  id: string;
  titulo: string;
  /** Para qué sirve, con un ejemplo de negocio. */
  descripcion: string;
  /** Lo que la regla NO hace, si hace falta decirlo (p. ej. que no le escribe al cliente). */
  aclaracion: string | null;
  /** `disparador`: una regla «cuándo → entonces»; `etiqueta`: «cuando el equipo pone la etiqueta…». */
  tipo: 'disparador' | 'etiqueta';
  etapas: HuecoEtapaReceta[];
  /**
   * Recordatorios: «Que además le llegue un WhatsApp». El texto que se sugiere para crear su mensaje automático si la
   * negocio todavía no tiene uno (la plantilla igual pasa por Meta). `null`: la receta no le escribe al cliente.
   */
  whatsapp: MensajeAutomaticoSugerido | null;
}

/** Lo que arma una receta con las etapas elegidas. */
export type RecetaArmada =
  | { tipo: 'disparador'; entrada: EntradaDisparador }
  | { tipo: 'etiqueta'; entrada: { etiqueta: string; tipo: 'mover_etapa'; nombre: string; etapaId: string } };

const accion = (a: AccionDisparadorEntrada) => a;
const condicion = (c: CondicionExtraEntrada) => c;

/**
 * Las recetas listas: cada una usa el motor que ya existe (reglas «cuándo → entonces» o reglas por etiqueta). Se abren
 * en el editor ya llenas: el negocio ve la frase y la cambia antes de guardar.
 */
export const RECETAS_AUTOMATIZACION: readonly RecetaAutomatizacion[] = [
  {
    id: 'seguimiento-sin-respuesta',
    titulo: 'Seguimiento a quien no respondió',
    descripcion: 'Si el cliente lleva 3 días sin contestar el último mensaje del negocio, pasa a Seguimiento y la asesora ve una nota para escribirle.',
    aclaracion: 'Sin el WhatsApp no le escribe al cliente: deja la nota y la etiqueta para la asesora.',
    tipo: 'disparador',
    etapas: [{ clave: 'destino', pregunta: 'A qué etapa pasa', pistas: ['seguimiento', 'sin respuesta', 'no contesta'] }],
    whatsapp: {
      nombre: 'Retomar la conversación',
      plantilla: 'retomar_conversacion',
      cuerpo:
        'Hola {{1}}, te escribimos del negocio. Seguimos atentas a tu consulta: si quieres, te ayudamos a agendar tu asesoría. Responde este mensaje y continuamos.',
      ejemplo: 'Laura',
      categoria: 'marketing',
    },
  },
  {
    id: 'abono-a-agendada',
    titulo: 'Pasar a Agendada cuando pagan el abono',
    descripcion: 'Cuando la asesora valida el comprobante y pone la etiqueta «abono-pagado» en Chatwoot, el cliente pasa sola a la etapa Agendada.',
    aclaracion: null,
    tipo: 'etiqueta',
    etapas: [{ clave: 'destino', pregunta: 'A qué etapa pasa', pistas: ['agendada', 'asesoria', 'cita', 'agend'] }],
    whatsapp: null,
  },
  {
    id: 'revisar-comprobante',
    titulo: 'Revisar el comprobante cuando lo mandan',
    descripcion: 'Si el cliente escribe «comprobante», «ya pagué» o «transferencia», queda marcada para que alguien revise el pago.',
    aclaracion: 'Un pago solo se da por hecho cuando una persona revisa el comprobante.',
    tipo: 'disparador',
    etapas: [],
    whatsapp: null,
  },
  {
    id: 'confirmar-asesoria',
    titulo: 'Confirmar la asesoría agendada',
    descripcion: 'Un día después de llegar a la etapa de asesoría, si todavía no tiene la etiqueta «confirmada», la asesora ve una nota para confirmarle día y hora.',
    aclaracion: 'El recordatorio con la fecha de la cita lo manda la agenda. Sin el WhatsApp, esta regla solo avisa al equipo.',
    tipo: 'disparador',
    etapas: [{ clave: 'etapa', pregunta: 'La etapa de la asesoría agendada', pistas: ['agendada', 'asesoria', 'cita'] }],
    whatsapp: {
      nombre: 'Confirmar la asesoría',
      plantilla: 'confirmar_asesoria',
      cuerpo:
        'Hola {{1}}, te escribimos del negocio para confirmar tu asesoría. ¿Nos confirmas que asistes? Si necesitas cambiar el día o la hora, respóndenos y te ayudamos.',
      ejemplo: 'Laura',
      categoria: 'utility',
    },
  },
  {
    id: 'reactivar',
    titulo: 'Reactivar a quien no volvió',
    descripcion: 'Si alguien lleva 30 días en una etapa sin avanzar (por ejemplo «No asistió»), pasa a Seguimiento con la etiqueta «reactivar», para incluirla en una campaña.',
    aclaracion: 'Sin el WhatsApp no le escribe al cliente: deja la nota para la asesora.',
    tipo: 'disparador',
    etapas: [
      { clave: 'etapa', pregunta: 'La etapa en la que se quedó', pistas: ['perdida', 'no asistio', 'no vino', 'cancel'] },
      { clave: 'destino', pregunta: 'A qué etapa pasa', pistas: ['seguimiento', 'reactiv'] },
    ],
    whatsapp: {
      nombre: 'Invitación a volver',
      plantilla: 'invitacion_volver',
      cuerpo:
        'Hola {{1}}, hace un tiempo no hablamos. Cuando quieras retomar, te ayudamos a agendar una nueva asesoría en el negocio. Responde este mensaje y te contamos los horarios disponibles.',
      ejemplo: 'Laura',
      categoria: 'marketing',
    },
  },
  {
    id: 'llamar-cada-lunes',
    titulo: 'Cada lunes, llamar a quien sigue en Seguimiento',
    descripcion: 'Cada lunes a las 8:00, a quien sigue en la etapa de seguimiento le aparece a su asesora una tarea para llamarla ese día, en «Para hoy». Como mucho 50 personas por semana.',
    aclaracion: 'No le escribe al cliente: deja la tarea para la asesora.',
    tipo: 'disparador',
    etapas: [{ clave: 'etapa', pregunta: 'La etapa de seguimiento', pistas: ['seguimiento', 'sin respuesta', 'no contesta'] }],
    whatsapp: null,
  },
  {
    id: 'repartir-calientes',
    titulo: 'Repartir los leads calientes sin asesora',
    descripcion: 'Cuando un lead se vuelve caliente y no tiene asesora, se le asigna a la persona del equipo que menos leads tiene hoy.',
    aclaracion: 'Si su conversación ya la tiene alguien en Chatwoot, no se la quita.',
    tipo: 'disparador',
    etapas: [],
    whatsapp: null,
  },
  {
    id: 'caliente-sin-atender',
    titulo: 'Avisar si un lead caliente espera respuesta',
    descripcion: 'Si un lead caliente escribió y lleva 2 horas sin que nadie le responda, la conversación queda marcada como prioridad con una nota para el equipo.',
    aclaracion: null,
    tipo: 'disparador',
    etapas: [],
    whatsapp: null,
  },
];

/**
 * Arma la receta con las etapas elegidas (`{ destino: etapaId, etapa: etapaId }`). Una etapa sin elegir queda vacía:
 * el editor pide elegirla antes de guardar. `null` si la receta no existe.
 */
export function armarReceta(
  receta: RecetaAutomatizacion,
  etapas: Readonly<Record<string, string | null | undefined>>,
  /** «Que además le llegue un WhatsApp» (solo en las recetas con `whatsapp`): el mensaje automático elegido, o `''` para elegirlo en el editor. */
  whatsapp?: { campanaId: string } | null,
): RecetaArmada | null {
  const armada = armarSinWhatsapp(receta, etapas);
  if (!armada || armada.tipo !== 'disparador' || !whatsapp || !receta.whatsapp) return armada;
  return { tipo: 'disparador', entrada: { ...armada.entrada, acciones: [...(armada.entrada.acciones ?? []), accion({ tipo: 'plantilla', campanaId: whatsapp.campanaId })] } };
}

function armarSinWhatsapp(receta: RecetaAutomatizacion, etapas: Readonly<Record<string, string | null | undefined>>): RecetaArmada | null {
  const destino = etapas['destino'] || '';
  const etapa = etapas['etapa'] || '';
  switch (receta.id) {
    case 'seguimiento-sin-respuesta':
      return {
        tipo: 'disparador',
        entrada: {
          nombre: receta.titulo,
          condicion: 'sin_respuesta',
          horas: 72,
          unaVez: false,
          acciones: [
            accion({ tipo: 'mover_etapa', etapaId: destino }),
            accion({ tipo: 'etiqueta', etiqueta: 'seguimiento' }),
            accion({ tipo: 'nota', nota: 'Lleva 3 días sin responder. Escríbele para retomar la conversación.' }),
          ],
        },
      };
    case 'abono-a-agendada':
      return { tipo: 'etiqueta', entrada: { etiqueta: 'abono-pagado', tipo: 'mover_etapa', nombre: receta.titulo, etapaId: destino } };
    case 'revisar-comprobante':
      return {
        tipo: 'disparador',
        entrada: {
          nombre: receta.titulo,
          condicion: 'mensaje',
          palabras: ['comprobante', 'ya pague', 'transferencia', 'consignacion'],
          modoPalabras: 'alguna',
          unaVez: false,
          acciones: [
            accion({ tipo: 'etiqueta', etiqueta: 'revisar-pago' }),
            accion({ tipo: 'nota', nota: 'Dice que pagó: revisa el comprobante y valida el pago.' }),
          ],
        },
      };
    case 'confirmar-asesoria':
      return {
        tipo: 'disparador',
        entrada: {
          nombre: receta.titulo,
          condicion: 'en_etapa',
          etapaCondicionId: etapa,
          horas: 24,
          salvoEtiqueta: 'confirmada',
          acciones: [
            accion({ tipo: 'etiqueta', etiqueta: 'confirmar-asesoria' }),
            accion({ tipo: 'nota', nota: 'Lleva un día con la asesoría agendada: confírmale el día y la hora.' }),
          ],
        },
      };
    case 'reactivar':
      return {
        tipo: 'disparador',
        entrada: {
          nombre: receta.titulo,
          condicion: 'en_etapa',
          etapaCondicionId: etapa,
          horas: 720,
          acciones: [
            accion({ tipo: 'mover_etapa', etapaId: destino }),
            accion({ tipo: 'etiqueta', etiqueta: 'reactivar' }),
            accion({ tipo: 'nota', nota: 'Pasó un mes sin avanzar. Ofrécele una nueva asesoría.' }),
          ],
        },
      };
    case 'llamar-cada-lunes':
      return {
        tipo: 'disparador',
        entrada: {
          nombre: receta.titulo,
          condicion: 'recurrente',
          programada: { frecuencia: 'semana', diaSemana: 1, hora: '08:00', tope: 50 },
          condiciones: [condicion({ tipo: 'etapa', etapaId: etapa })],
          combinar: 'y',
          acciones: [accion({ tipo: 'tarea', titulo: 'Llamar para retomar la conversación', dias: 0, responsable: 'asesora' })],
        },
      };
    case 'repartir-calientes':
      return {
        tipo: 'disparador',
        entrada: {
          nombre: receta.titulo,
          condicion: 'temperatura',
          temperatura: 'caliente',
          // El equipo se elige en el editor (`etapas.equipo` solo si ya se sabe).
          acciones: [accion({ tipo: 'asignar', equipoCrmId: etapas['equipo'] || '' })],
        },
      };
    case 'caliente-sin-atender':
      return {
        tipo: 'disparador',
        entrada: {
          nombre: receta.titulo,
          condicion: 'sin_atender',
          horas: 2,
          unaVez: false,
          condiciones: [condicion({ tipo: 'temperatura', temperatura: 'caliente' })],
          combinar: 'y',
          acciones: [
            accion({ tipo: 'etiqueta', etiqueta: 'prioridad' }),
            accion({ tipo: 'nota', nota: 'Lead caliente esperando respuesta hace 2 horas. Respóndele ya.' }),
          ],
        },
      };
    default:
      return null;
  }
}

/** Sin tildes ni mayúsculas, para comparar nombres de etapas con las pistas. */
function normal(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** La etapa que más se parece a lo que pide el hueco (la primera cuyo nombre lleva una pista), o `null`. */
export function etapaSugerida(hueco: HuecoEtapaReceta, etapas: readonly { id: string; nombre: string }[]): string | null {
  for (const pista of hueco.pistas) {
    const hallada = etapas.find(e => normal(e.nombre).includes(normal(pista)));
    if (hallada) return hallada.id;
  }
  return null;
}
