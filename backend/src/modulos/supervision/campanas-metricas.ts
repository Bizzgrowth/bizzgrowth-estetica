import { interruptorDelPanelEncendido, modoDelInterruptor } from '../interruptores/estado';
import { type EstadoEntrega, opcionesEntregasDesdeEntorno, resumirEntregas, type ResumenEntrega } from './campanas-entregas';

/**
 * Medición por campaña: tasa de reactivación, citas reagendadas e ingreso
 * .
 * E-P5M.
 *
 * Aquí vive lo que no toca la base: la configuración (ventana e interruptor),
 * las fórmulas escritas que ve la pantalla, la regla de atribución y las
 * cuentas. Las consultas están en `casos-campanas-metricas.ts` y el registro de
 * respuestas en `respuestas-campanas.ts`.
 *
 * **Nunca se inventa un ingreso.** El ingreso atribuido solo sale de pagos que
 * una persona validó (`pagos.estado = 'validado_humano'`, 005), no de demostración.
 * Lo que no se puede medir se dice «sin dato» y por qué; un cero medido es un
 * cero.
 *
 * **Entrega.** «Enviados» son los que aceptó
 * Chatwoot; si le llegaron a la persona lo dice Meta, y el CRM lo pregunta
 * (`trabajo-entregas-campanas.ts`, columnas `entrega_*` de la 113). Un mensaje que
 * Meta no entregó no cuenta para la tasa (la persona no lo vio), no se le atribuye
 * nada.
 *
 * **Sin costo ni rentabilidad.** Ni el panel ni Chatwoot muestran lo que
 * cuestan los mensajes, ni el ROI que sale de ese costo. El freno del presupuesto sigue en `campanas-presupuesto.ts`.
 *
 * **Lo que no se mide hoy**, a propósito:
 * - Una respuesta que es solo audio o imagen, sin texto: el sincronizador de
 *   Chatwoot solo avisa de los entrantes con texto (`avisarEntrantes`).
 * - Las órdenes de servicio emitidas sin pago: una orden es lo que se cotizó,
 *   no lo que entró. Si el negocio quiere contarlas, es una decisión (ver la
 *   respuesta del frente).
 */

//*************************************************//
//****  Configuración (entorno)                ****//
//*************************************************//

/** Días de la ventana de atribución. Vacía: {@link VENTANA_PROPUESTA_DIAS}. */
export const VARIABLE_VENTANA = 'CRM_METRICAS_CAMPANAS_VENTANA_DIAS';
/** Interruptor del registro de respuestas por WhatsApp (escribe en la 049). Solo `encendido` registra. */
export const VARIABLE_RESPUESTAS = 'CRM_METRICAS_CAMPANAS_RESPUESTAS';

/**
 * **Propuesta, sin fuente** `[PENDIENTE CLIENTE: días]` (Gherkin):
 * un mes cubre escribir, agendar y pagar la asesoría. La fija Gerencia; hasta
 * entonces la pantalla dice que es la propuesta.
 */
export const VENTANA_PROPUESTA_DIAS = 30;
const VENTANA_MINIMA = 1;
const VENTANA_MAXIMA = 180;
const DIA_MS = 86_400_000;

export interface OpcionesMetricasCampanas {
  ventanaDias: number;
  /** La ventana es la propuesta (no configurada): se dice `[PENDIENTE CLIENTE]`. */
  ventanaPropuesta: boolean;
  /** El registro de respuestas está encendido. */
  respuestas: boolean;
  /** el CRM pregunta a Chatwoot la entrega de los mensajes. Sin valor, sí. */
  entregas?: boolean;
  avisos: string[];
  /** Reloj (pruebas). */
  reloj?: () => Date;
}

/** Token de las opciones (las pruebas pasan las suyas). */
export const OPCIONES_METRICAS_CAMPANAS = Symbol('OpcionesMetricasCampanas');

/** Lee el entorno. No lanza: un valor que no se entiende deja la propuesta y lo avisa. */
export function opcionesMetricasDesdeEntorno(entorno: NodeJS.ProcessEnv = process.env): OpcionesMetricasCampanas {
  const avisos: string[] = [];
  const crudo = (entorno[VARIABLE_VENTANA] ?? '').trim();
  let ventanaDias = VENTANA_PROPUESTA_DIAS;
  let ventanaPropuesta = true;
  if (crudo !== '') {
    const n = /^\d{1,3}$/.test(crudo) ? Number(crudo) : NaN;
    if (n >= VENTANA_MINIMA && n <= VENTANA_MAXIMA) {
      ventanaDias = n;
      ventanaPropuesta = false;
    } else {
      avisos.push(`Los días que se miden después de una campaña están mal configurados (van de ${VENTANA_MINIMA} a ${VENTANA_MAXIMA}): se usan ${VENTANA_PROPUESTA_DIAS}.`);
    }
  }
  if (modoDelInterruptor('respuestas_campanas', entorno) === 'desconocido') {
    avisos.push('El interruptor de las respuestas a campañas tiene un valor que no entendemos: queda apagado.');
  }
  // `respuestas` lo decide el negocio en Campañas (interruptor `respuestas_campanas`, 195): se lee en cada uso.
  return {
    ventanaDias,
    ventanaPropuesta,
    get respuestas() {
      return interruptorDelPanelEncendido('respuestas_campanas', entorno);
    },
    entregas: opcionesEntregasDesdeEntorno(entorno).activo,
    avisos,
  };
}

export function ventanaMs(dias: number): number {
  return dias * DIA_MS;
}

//*************************************************//
//****  Fórmulas y avisos (los ve la pantalla) ****//
//*************************************************//

// textos para el personal del negocio, cortos y sin nombres de variables, migraciones,
// estados internos ni marcadores. El sentido es el mismo: la regla del contrato (mediciones, no garantías), la
// atribución por último contacto dentro de la ventana, la ventana propuesta (`[PENDIENTE CLIENTE]` en la cabecera,
// no en la pantalla), los
// pagos validados por una persona (`validado_humano`) y las citas reagendadas (aviso de la agenda, 045).

/** el proveedor no garantiza ventas, ingresos, leads, clientes, conversiones ni reducción de personal. */
export const AVISO_ART_55 =
  'Son mediciones del desempeño, no garantías de resultados: muestran lo que pasó después de la campaña, no prueban que la campaña lo causara. Las cuentas finales las hace el negocio.';

export function reglaAtribucion(dias: number, propuesta: boolean): string {
  const plazo = propuesta ? `${dias} días siguientes a su último mensaje de campaña (plazo propuesto; el negocio puede cambiarlo)` : `${dias} días siguientes a su último mensaje de campaña`;
  return `Cuenta lo que hizo cada persona (responder, agendar, mover su cita o pagar) en los ${plazo}. Cada cosa cuenta para una sola campaña. Un mensaje que no le llegó no cuenta.`;
}

export const FORMULA_REACTIVACION = 'Personas que respondieron o agendaron en esos días ÷ mensajes enviados, sin los que no le llegaron a la persona.';
export const FORMULA_REAGENDADAS = 'Citas de estas personas que cambiaron de hora o se volvieron a proponer en esos días. Cada cita cuenta una vez.';
export const FORMULA_INGRESO =
  'Pagos de estas personas en esos días que alguien del equipo validó, en pesos. No cuentan los pagos sin validar, rechazados ni devueltos.';

export const SIN_ENVIOS = 'Sin dato: esta campaña aún no ha enviado mensajes.';
/** qué es cada cifra de la entrega. */
export const FORMULA_ENTREGA =
  'Le llegaron: los que WhatsApp confirmó como entregados o leídos. No le llegaron: los que Meta no entregó, con su motivo. Sin confirmar: Meta aún no ha respondido; el CRM le pregunta durante 3 días.';
/** el CRM no está preguntando (`CRM_ENTREGAS_CAMPANAS=apagado`): lo que haya es de antes. */
export const ENTREGA_SIN_CONSULTA = 'El CRM no está preguntando a WhatsApp si los mensajes llegaron: las cifras de entrega pueden estar atrasadas.';
/** salieron mensajes pero Meta no entregó ninguno: no hay a quién medir. */
export const NADIE_LO_RECIBIO = 'Sin dato: Meta no le entregó el mensaje a nadie.';
/** Sin el registro de respuestas (`CRM_METRICAS_CAMPANAS_RESPUESTAS` apagado) la tasa saldría por debajo de la real. */
export const RESPUESTAS_APAGADAS = 'Sin dato: el CRM no está contando las respuestas por WhatsApp. Abajo va lo que sí se sabe (quién agendó).';

//*************************************************//
//****  Atribución (pura)                      ****//
//*************************************************//

/** Un mensaje de campaña enviado. `persona`: `p:<cliente>` o `l:<lead>`; `null` si la persona ya no está. */
export interface EnvioMedido {
  id: string;
  campanaId: string;
  persona: string | null;
  /** ms epoch. */
  enviadoEn: number;
  /** la entrega según Meta (`null` o sin valor: aún sin confirmar). */
  entrega?: EstadoEntrega | null;
  /** el código de Meta de un no entregado. */
  codigo?: string | null;
}

export type TipoEvento = 'respuesta' | 'cita_nueva' | 'cita_reagendada' | 'pago';

export interface EventoPersona {
  tipo: TipoEvento;
  persona: string;
  /** ms epoch. */
  en: number;
  /** Lo que identifica el evento (mensaje, cita, aviso o pago): el mismo evento visto dos veces cuenta una. */
  ref: string;
  citaId?: string | null;
  citaTipo?: string | null;
  pagoId?: string | null;
  montoCop?: number | null;
}

export interface EventoAtribuido extends EventoPersona {
  envioId: string;
  campanaId: string;
}

/** ¿`a` va después de `b`? Por fecha y, a la misma hora, por id (para que el resultado no dependa del orden). */
function despues(a: EnvioMedido, b: EnvioMedido): boolean {
  return a.enviadoEn > b.enviadoEn || (a.enviadoEn === b.enviadoEn && a.id > b.id);
}

/**
 * Último contacto y ventana. Cada evento va al último envío que esa persona
 * recibió **antes** del evento, si el evento cae dentro de la ventana de ese
 * envío; si no, a ninguno (los anteriores quedan aún más lejos). El mismo
 * evento (tipo y ref) se cuenta una vez.
 */
export function atribuir(envios: readonly EnvioMedido[], eventos: readonly EventoPersona[], ventana: number): EventoAtribuido[] {
  const porPersona = new Map<string, EnvioMedido[]>();
  for (const envio of envios) {
    if (!envio.persona) continue;
    const lista = porPersona.get(envio.persona) ?? [];
    lista.push(envio);
    porPersona.set(envio.persona, lista);
  }
  const vistos = new Set<string>();
  const atribuidos: EventoAtribuido[] = [];
  for (const evento of eventos) {
    const llave = `${evento.tipo}:${evento.ref}`;
    if (vistos.has(llave)) continue;
    vistos.add(llave);
    let ultimo: EnvioMedido | null = null;
    for (const envio of porPersona.get(evento.persona) ?? []) {
      if (envio.enviadoEn >= evento.en) continue;
      if (!ultimo || despues(envio, ultimo)) ultimo = envio;
    }
    if (!ultimo || evento.en - ultimo.enviadoEn > ventana) continue;
    atribuidos.push({ ...evento, envioId: ultimo.id, campanaId: ultimo.campanaId });
  }
  return atribuidos.sort((a, b) => a.en - b.en || a.ref.localeCompare(b.ref));
}

//*************************************************//
//****  Las cuentas                            ****//
//*************************************************//

/** Lo que se cuenta de una campaña a partir de lo atribuido. */
export interface ConteoCampana {
  respondieron: number;
  agendaron: number;
  reactivados: number;
  citasReagendadas: number;
  ingresoCop: number;
  pagos: number;
}

export function contar(campanaId: string, atribuidos: readonly EventoAtribuido[], conRespuestas: boolean): ConteoCampana {
  const respondieron = new Set<string>();
  const agendaron = new Set<string>();
  const reagendadas = new Set<string>();
  const pagos = new Map<string, number>();
  for (const evento of atribuidos) {
    if (evento.campanaId !== campanaId) continue;
    if (evento.tipo === 'respuesta' && conRespuestas) respondieron.add(evento.envioId);
    if (evento.tipo === 'cita_nueva' || evento.tipo === 'cita_reagendada') agendaron.add(evento.envioId);
    if (evento.tipo === 'cita_reagendada') reagendadas.add(evento.citaId ?? evento.ref);
    if (evento.tipo === 'pago') pagos.set(evento.pagoId ?? evento.ref, evento.montoCop ?? 0);
  }
  const reactivados = new Set([...respondieron, ...agendaron]);
  return {
    respondieron: respondieron.size,
    agendaron: agendaron.size,
    reactivados: reactivados.size,
    citasReagendadas: reagendadas.size,
    ingresoCop: [...pagos.values()].reduce((suma, monto) => suma + monto, 0),
    pagos: pagos.size,
  };
}

/** `a ÷ b` redondeado a la unidad más cercana (b > 0; la mitad, lejos de cero). */
function dividirRedondeando(a: bigint, b: bigint): bigint {
  const cociente = a / b;
  const resto = a % b;
  const absoluto = resto < 0n ? -resto : resto;
  if (2n * absoluto >= b) return a < 0n ? cociente - 1n : cociente + 1n;
  return cociente;
}

/** Porcentaje con un decimal: `parte ÷ total × 100`. `null` si no hay total. */
export function porcentaje(parte: number, total: number): number | null {
  if (total <= 0) return null;
  return Number(dividirRedondeando(BigInt(parte) * 1000n, BigInt(total))) / 10;
}

//*************************************************//
//****  Lo que se ve (`/api/metricas-campanas`) ****//
//*************************************************//

export interface MetricasCampana {
  campanaId: string;
  nombre: string;
  estado: string;
  /** El público: «Segmento: <nombre>» o el código del segmento del ciclo del cliente. */
  publico: string;
  /** Primer y último mensaje enviado, y hasta cuándo puede cambiar (ISO). */
  ventana: { primerEnvio: string | null; ultimoEnvio: string | null; hasta: string | null; abierta: boolean };
  /** Mensajes que salieron (Chatwoot los aceptó), lleguen o no. */
  enviados: number;
  /** la base de la tasa: enviados menos los que Meta no entregó. */
  alcanzados: number;
  /**
   * si le llegaron. `valor`: entregados más leídos (`null` sin envíos). Los no entregados, por motivo (el
   * código de Meta va aparte, para el detalle).
   */
  entregados: ResumenEntrega & { valor: number | null; motivo: string | null; formula: string };
  respuestas: { valor: number | null; motivo: string | null };
  /** Destinatarios con una cita nueva o reagendada atribuida. */
  agendaron: number;
  reactivacion: {
    /** Porcentaje con un decimal. */
    valor: number | null;
    reactivados: number | null;
    motivo: string | null;
    /** Sin respuestas: el porcentaje de los que agendaron (la tasa real es igual o mayor). */
    cotaInferior: number | null;
    formula: string;
  };
  citasReagendadas: { valor: number; formula: string };
  ingreso: { valorCop: number; pagos: number; formula: string };
  // sin `costo` ni `roi`.
}

export interface ReporteMetricasCampanas {
  aviso: string;
  regla: string;
  ventanaDias: number;
  ventanaPropuesta: boolean;
  /** Si se registran las respuestas por WhatsApp. */
  respuestasRegistradas: boolean;
  avisos: string[];
  generadoEn: string;
  items: MetricasCampana[];
}

/** El detalle de una campaña lleva, además, los eventos atribuidos (trazabilidad de origen). */
export interface DetalleMetricasCampana extends MetricasCampana {
  aviso: string;
  regla: string;
  eventos: {
    tipo: TipoEvento;
    en: string;
    envioId: string;
    citaId: string | null;
    citaTipo: string | null;
    pagoId: string | null;
    montoCop: number | null;
  }[];
}

export interface DatosCampana {
  id: string;
  nombre: string;
  estado: string;
  publico: string;
  /** Envíos en estado `enviado` de esta campaña (también los que Meta no entregó). */
  envios: readonly EnvioMedido[];
  /** Envíos tomados para envío (`reservado_en`). */
  tomados: number;
}

/** Arma las métricas de una campaña con lo ya atribuido. Pura. */
export function metricasDe(
  campana: DatosCampana,
  atribuidos: readonly EventoAtribuido[],
  opciones: Pick<OpcionesMetricasCampanas, 'ventanaDias' | 'respuestas' | 'entregas'>,
  ahora: Date,
): MetricasCampana {
  const enviados = campana.envios.length;
  const entrega = resumirEntregas(campana.envios);
  // la base de la tasa son los que pudieron verlo (llegó o aún sin confirmar).
  const alcanzados = enviados - entrega.noEntregados;
  const conteo = contar(campana.id, atribuidos, opciones.respuestas);
  const fechas = campana.envios.map(e => e.enviadoEn).sort((a, b) => a - b);
  const primero = fechas[0] ?? null;
  const ultimo = fechas[fechas.length - 1] ?? null;
  const hasta = ultimo === null ? null : ultimo + ventanaMs(opciones.ventanaDias);
  const sinEnvios = enviados === 0;
  const reactivacion = sinEnvios
    ? { valor: null, reactivados: null, motivo: SIN_ENVIOS, cotaInferior: null }
    : alcanzados === 0
      ? { valor: null, reactivados: null, motivo: NADIE_LO_RECIBIO, cotaInferior: null }
      : opciones.respuestas
        ? { valor: porcentaje(conteo.reactivados, alcanzados), reactivados: conteo.reactivados, motivo: null, cotaInferior: null }
        : { valor: null, reactivados: null, motivo: RESPUESTAS_APAGADAS, cotaInferior: porcentaje(conteo.agendaron, alcanzados) };
  return {
    campanaId: campana.id,
    nombre: campana.nombre,
    estado: campana.estado,
    publico: campana.publico,
    ventana: {
      primerEnvio: primero === null ? null : new Date(primero).toISOString(),
      ultimoEnvio: ultimo === null ? null : new Date(ultimo).toISOString(),
      hasta: hasta === null ? null : new Date(hasta).toISOString(),
      abierta: hasta !== null && ahora.getTime() < hasta,
    },
    enviados,
    alcanzados,
    entregados: {
      ...entrega,
      valor: sinEnvios ? null : entrega.entregados,
      motivo: sinEnvios ? SIN_ENVIOS : opciones.entregas === false ? ENTREGA_SIN_CONSULTA : null,
      formula: FORMULA_ENTREGA,
    },
    respuestas: sinEnvios
      ? { valor: null, motivo: SIN_ENVIOS }
      : opciones.respuestas
        ? { valor: conteo.respondieron, motivo: null }
        : { valor: null, motivo: RESPUESTAS_APAGADAS },
    agendaron: conteo.agendaron,
    reactivacion: { ...reactivacion, formula: FORMULA_REACTIVACION },
    citasReagendadas: { valor: conteo.citasReagendadas, formula: FORMULA_REAGENDADAS },
    ingreso: { valorCop: conteo.ingresoCop, pagos: conteo.pagos, formula: FORMULA_INGRESO },
  };
}
