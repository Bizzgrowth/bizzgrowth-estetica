/**
 * Motor de scoring de leads.
 *
 * Regla de oro, del informe  y de la propia dueña del negocio: **el score
 * ordena la atención, nunca descarta a nadie**. «Aquí no hay cliente pequeño».
 * Por eso este motor devuelve una prioridad y jamás una decisión de excluir, y
 * por eso el nivel más bajo se llama «frío» y no «descartado».
 *
 * La lógica vive aquí, separada de la base y del HTTP, para poder probarla sin
 * levantar nada. Los criterios y sus pesos los define el negocio y llegan como
 * parámetro: cambiarlos no exige desplegar.
 */

export type NivelLead = 'frio' | 'tibio' | 'caliente';

export type TipoCriterio =
  | 'servicio_interes'
  | 'ticket_potencial'
  | 'intencion'
  | 'capacidad_pago'
  | 'urgencia_comercial'
  | 'recencia'
  | 'canal'
  // Señales derivadas de las conversaciones reales de WhatsApp (P2,
  // ): el sincronizador de Chatwoot las deriva por lead y
  // `CasosScoring.recalcular()` las pasa aquí. Pesos ESTIMACIÓN, ver
  // `criterios-iniciales.ts`.
  | 'respuesta_whatsapp'
  | 'etapa_embudo'
  | 'recencia_actividad_whatsapp'
  | 'intencion_agendar_o_precio'
  | 'tomada_por_asesora'
  // Señal definida por el negocio: sus palabras van en `terminos`.
  | 'palabras_clave';

/** Etapa del embudo de una conversación, como la deriva `conversaciones-derivadas.ts`. Se repite el tipo aquí (y no se importa `EtapaEmbudo` de `contratos`) para que el motor siga sin depender de nada fuera de este archivo. */
export type EtapaEmbudoScoring = 'saludo' | 'informacion' | 'agendar' | 'pago' | 'cita';

export interface Criterio {
  codigo: string;
  nombre: string;
  tipo: TipoCriterio;
  peso: number;
  /**
   * Las palabras de una señal del negocio (`palabras_clave`, 083). Vacío u
   * omitido en los demás tipos: su vocabulario es parte del idioma, no una
   * política del negocio (ver `SENALES_INTENCION`).
   */
  terminos?: readonly string[];
}

export interface Umbrales {
  umbralTibio: number;
  umbralCaliente: number;
}

/**
 * Señales de las conversaciones de WhatsApp de un lead que tiene AL MENOS UNA
 * (frente A, `conversaciones-derivadas.ts`; las junta
 * `senales-whatsapp-scoring.ts`). Todos los campos son obligatorios: si el
 * objeto existe, la conversación existe y cada criterio de WhatsApp APLICA,
 * aunque valga 0 (ver `puntuar`).
 */
export interface SenalesWhatsappScoring {
  /** Mensajes que escribió el cliente, sumados en todas sus conversaciones (puede ser 0). */
  mensajesCliente: number;
  /** La etapa más avanzada alcanzada en sus conversaciones. */
  etapa: EtapaEmbudoScoring;
  /** Horas desde la última actividad en WhatsApp (puede ser distinto de `horasDesdeIngreso`). */
  horasDesdeUltimaActividad: number;
  /** Pidió agendar, disponibilidad o precio: por las intenciones del clasificador o por lo que marcó el agente (etiqueta o `paso_agenda`;, EVAL-ANDRES cambio 6). */
  pidioAgendarOPrecio: boolean;
  /** Una asesora (persona del equipo, no el agente de IA) ya tomó alguna de sus conversaciones. */
  tomadaPorAsesora: boolean;
}

/** Lo que se sabe del lead en el momento de puntuar. */
export interface SenalesLead {
  /** Texto de lo que escribió, ya normalizado. */
  texto: string;
  /** Precio de referencia del servicio que le interesa, si se identificó. */
  precioServicioCop: number | null;
  /** Precio del servicio más caro del catálogo, para normalizar. */
  precioMaximoCop: number;
  /**
   * ¿el servicio que le interesa está marcado «Servicio de alto valor» en Servicios? `null` = no se
   * identificó servicio. Con el campo presente, el criterio `ticket_potencial` usa esta marca y no los precios
   * (es lo que manda siempre el CRM, `casos-scoring.ts`); sin él (llamadas anteriores), la proporción de precios de antes.
   */
  altoValor?: boolean | null;
  canal: string;
  /** Horas transcurridas desde que entró el lead. */
  horasDesdeIngreso: number;

  /**
   * Señales de WhatsApp del lead (P2). `null` o ausente = el lead NO tiene
   * ninguna conversación de WhatsApp: entonces los 5 criterios de WhatsApp
   * NO APLICAN a este lead y salen de su denominador, de modo que su puntaje,
   * su nivel y su detalle son exactamente los de antes de la 027 (no se
   * inventa actividad que no hubo; cierre del hallazgo de dilución de la
   * auditoría independiente de P).
   */
  whatsapp?: SenalesWhatsappScoring | null;
}

/**
 * Lo que devuelve `puntuar` cuando un criterio NO APLICA al lead, frente a
 * `0`, que es «aplica y vale 0». Hoy solo lo devuelven los 5 criterios de
 * WhatsApp en un lead sin conversación (`senales.whatsapp` ausente o `null`).
 * `calcular` saca del denominador los criterios que no aplican y no los lista
 * en el detalle.
 */
const NO_APLICA = null;

export interface AporteCriterio {
  codigo: string;
  nombre: string;
  /** Puntos que aportó, ya ponderados. */
  aporte: number;
}

export interface ResultadoScoring {
  score: number;
  nivel: NivelLead;
  detalle: AporteCriterio[];
  valorEstimadoCop: number | null;
}

/**
 * Palabras que delatan intención de agendar. Están aquí y no en la base
 * porque son parte de cómo se interpreta el idioma, no una política de la
 * negocio: el negocio decide el peso, no el vocabulario.
 */
const SENALES_INTENCION = [
  'cita', 'agendar', 'agenda', 'cuando', 'disponible', 'disponibilidad',
  'asesoria', 'asesoría', 'separar', 'reservar', 'horario', 'turno',
];

/** Señales de urgencia comercial: una fecha que empuja. No es urgencia especializada. */
const SENALES_URGENCIA = [
  'urgente', 'pronto', 'esta semana', 'mañana', 'manana', 'viaje', 'viajo',
  'boda', 'matrimonio', 'grado', 'evento', 'antes de', 'ya mismo',
];

/** Normaliza para comparar sin acentos ni mayúsculas. */
export function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

/**
 * ¿El texto contiene alguno de estos términos como palabra completa?
 *
 * Se compara por palabras y no por subcadena porque «sangrado» contiene
 * «grado»: buscar dentro de la palabra hacía que un cliente describiendo un
 * sangrado puntuara como si tuviera un grado próximo. Los términos de varias
 * palabras se comparan contra el texto con separadores a los lados.
 */
function contiene(texto: string, terminos: string[]): boolean {
  const plano = ` ${normalizar(texto).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  return terminos.some(termino => {
    const buscado = normalizar(termino).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return buscado.length > 0 && plano.includes(` ${buscado} `);
  });
}

/** ¿El texto del lead (nombre y notas) habla de agendar, de una fecha o de urgencia comercial? Lo usa la temperatura por señales. */
export function hayIntencionEnTexto(texto: string): boolean {
  return contiene(texto, SENALES_INTENCION) || contiene(texto, SENALES_URGENCIA);
}

/**
 * Puntúa un criterio de 0 a 1, o devuelve `NO_APLICA` (`null`) si el criterio
 * no aplica a este lead. Multiplicar por el peso es tarea de `calcular`.
 *
 * - **Aplica y vale 0** (`0`): el dato existe y no suma. Un cliente que
 *   escribió por WhatsApp y no pidió precio puntúa 0 en
 *   `intencion_agendar_o_precio`, y ese 0 sí pesa en el denominador.
 * - **No aplica** (`null`): el dato no existe para este lead. Un lead sin
 *   ninguna conversación de WhatsApp no tiene «respuestas», «etapa» ni
 *   «actividad» que medir: los 5 criterios de WhatsApp no aplican, y el lead
 *   se mide solo con los demás, como antes de la 027.
 *
 * Los criterios de texto, precio, recencia y canal aplican siempre (como
 * antes de P2): sin señal valen 0, no `null`.
 */
function puntuar(criterio: Criterio, senales: SenalesLead): number | typeof NO_APLICA {
  switch (criterio.tipo) {
    case 'servicio_interes':
      // Identificar el servicio ya es señal: significa que preguntó por
      // algo concreto y no solo «información».
      return senales.precioServicioCop === null ? 0 : 1;

    case 'ticket_potencial': {
      // la marca del negocio, no los precios internos.
      if (senales.altoValor !== undefined) return senales.altoValor === true ? 1 : 0;
      if (senales.precioServicioCop === null || senales.precioMaximoCop <= 0) return 0;
      // Proporcional al servicio más caro del catálogo, acotado a 1.
      return Math.min(1, senales.precioServicioCop / senales.precioMaximoCop);
    }

    case 'intencion':
      return contiene(senales.texto, SENALES_INTENCION) ? 1 : 0;

    case 'urgencia_comercial':
      return contiene(senales.texto, SENALES_URGENCIA) ? 1 : 0;

    case 'recencia': {
      // Un lead de hoy vale 1; a las 72 h ya no aporta. No baja de 0: la
      // antigüedad reduce la prioridad, nunca la vuelve negativa.
      const horas = Math.max(0, senales.horasDesdeIngreso);
      return Math.max(0, 1 - horas / 72);
    }

    case 'canal':
      // WhatsApp e Instagram son los canales que el negocio trabaja de verdad.
      return ['whatsapp', 'instagram'].includes(senales.canal) ? 1 : 0.5;

    case 'capacidad_pago':
      // Señal aparente, sin ningún dato financiero real: si pregunta por
      // financiación, suele indicar que el precio le preocupa.
      return contiene(senales.texto, ['credito', 'crédito', 'cuotas', 'financiacion', 'financiación'])
        ? 0.5
        : 1;

    // Los 5 criterios de WhatsApp (027): sin conversación, NO APLICAN (no se
    // castiga ni se premia por algo que no existe, y no diluyen a los demás).
    case 'respuesta_whatsapp': {
      if (!senales.whatsapp) return NO_APLICA;
      // Responder una vez ya es una señal fuerte; de ahí en adelante aporta
      // cada vez menos (ESTIMACIÓN, sin casos reales para calibrar la curva).
      const mensajes = senales.whatsapp.mensajesCliente;
      if (mensajes <= 0) return 0;
      return Math.min(1, mensajes / 4);
    }

    case 'etapa_embudo':
      if (!senales.whatsapp) return NO_APLICA;
      return ORDEN_ETAPA_SCORING[senales.whatsapp.etapa] ?? 0;

    case 'recencia_actividad_whatsapp':
      if (!senales.whatsapp) return NO_APLICA;
      // Misma curva que `recencia`, pero sobre la última actividad de
      // WhatsApp y no sobre la fecha de ingreso del lead: una conversación
      // reactivada hoy debe subir aunque el lead sea viejo.
      return Math.max(0, 1 - Math.max(0, senales.whatsapp.horasDesdeUltimaActividad) / 72);

    case 'intencion_agendar_o_precio':
      if (!senales.whatsapp) return NO_APLICA;
      return senales.whatsapp.pidioAgendarOPrecio ? 1 : 0;

    case 'tomada_por_asesora':
      if (!senales.whatsapp) return NO_APLICA;
      return senales.whatsapp.tomadaPorAsesora ? 1 : 0;

    case 'palabras_clave':
      // la señal la define el negocio con sus palabras y su peso.
      // Aplica siempre (como `intencion`): sin las palabras vale 0. Una señal
      // sin palabras no suma nada (la base tampoco la admite, 083).
      return criterio.terminos && criterio.terminos.length > 0 && contiene(senales.texto, [...criterio.terminos]) ? 1 : 0;

    default:
      return 0;
  }
}

/** Orden de la etapa del embudo, 0 (saludo) a 1 (cita), para puntuar `etapa_embudo`. */
const ORDEN_ETAPA_SCORING: Record<EtapaEmbudoScoring, number> = {
  saludo: 0,
  informacion: 0.25,
  agendar: 0.6,
  pago: 0.85,
  cita: 1,
};

/**
 * Calcula el score de un lead.
 *
 * El resultado es siempre 0-100 y siempre trae un nivel: ningún lead queda
 * fuera de la lista. Si no hay criterios activos, o ninguno de los activos
 * aplica a este lead, todo el mundo es «tibio», que es lo neutro, y no
 * «frío», para no penalizar por una configuración incompleta del negocio
 * ni por un dato que el lead no tiene.
 *
 * El denominador es la suma de los pesos de los criterios activos QUE
 * APLICAN a este lead (ver `puntuar` y `NO_APLICA`): los que no aplican no
 * cuentan ni aparecen en el detalle. Así, un lead sin conversación de
 * WhatsApp da el mismo puntaje, nivel y detalle que antes de la 027.
 */
export function calcular(
  criterios: Criterio[],
  umbrales: Umbrales,
  senales: SenalesLead,
): ResultadoScoring {
  const aplicables: { criterio: Criterio; valor: number }[] = [];
  for (const criterio of criterios) {
    if (!(criterio.peso > 0)) continue; // mismo filtro que antes de P2 («activos»: peso > 0).
    const valor = puntuar(criterio, senales);
    if (valor !== NO_APLICA) aplicables.push({ criterio, valor });
  }
  const pesoTotal = aplicables.reduce((suma, { criterio }) => suma + criterio.peso, 0);

  if (aplicables.length === 0 || pesoTotal === 0) {
    return { score: 50, nivel: 'tibio', detalle: [], valorEstimadoCop: senales.precioServicioCop };
  }

  const detalle: AporteCriterio[] = [];
  let acumulado = 0;
  for (const { criterio, valor } of aplicables) {
    // Se normaliza por el peso total de los que aplican para que el score sea
    // 0-100 aunque el negocio configure pesos que no sumen 100.
    const aporte = (valor * criterio.peso * 100) / pesoTotal;
    acumulado += aporte;
    detalle.push({
      codigo: criterio.codigo,
      nombre: criterio.nombre,
      aporte: Math.round(aporte * 10) / 10,
    });
  }

  const score = Math.max(0, Math.min(100, Math.round(acumulado)));
  return {
    score,
    nivel: nivelDe(score, umbrales),
    detalle,
    valorEstimadoCop: senales.precioServicioCop,
  };
}

/** Traduce un score a nivel de prioridad. */
export function nivelDe(score: number, umbrales: Umbrales): NivelLead {
  if (score >= umbrales.umbralCaliente) return 'caliente';
  if (score >= umbrales.umbralTibio) return 'tibio';
  return 'frio';
}

/**
 * Estado del SLA de primera respuesta.
 *
 * Las alertas salen al 50, 100 y 150 % del tiempo acordado: la primera avisa
 * a tiempo de reaccionar, la segunda dice que ya se incumplió, y la tercera
 * que lleva demasiado.
 *
 * Esta es la **única** regla del SLA del backend (plan «leads y pipeline»,
 * T1): el tablero por temperatura, el panel de leads, el escalamiento del
 * routing, los avisos (`trabajos-sla.ts`) y las métricas del Dashboard toman
 * de aquí los minutos por defecto, los umbrales, el porcentaje y la hora de
 * vencimiento. Nadie más calcula porcentajes ni pone 30 a mano.
 *
 * El tipo se repite aquí (y no se importa `EstadoSla` de `contratos`) por la
 * misma razón que `EtapaEmbudoScoring`: el motor no depende de nada fuera de
 * este archivo. Son el mismo conjunto de valores.
 */
export type EstadoSla = 'a_tiempo' | 'por_vencer' | 'vencido' | 'critico';

/** Minutos del SLA de primera respuesta cuando la cuenta no tiene `umbrales_scoring.sla_primera_respuesta_min`. */
export const SLA_MINUTOS_POR_DEFECTO = 30;

/** Umbrales del SLA, en porcentaje del tiempo de la cuenta. */
export const UMBRALES_SLA = { porVencer: 50, vencido: 100, critico: 150 } as const;

export function estadoSla(minutosTranscurridos: number, slaMinutos: number): EstadoSla {
  if (slaMinutos <= 0) return 'a_tiempo';
  const porcentaje = (minutosTranscurridos / slaMinutos) * 100;
  if (porcentaje >= UMBRALES_SLA.critico) return 'critico';
  if (porcentaje >= UMBRALES_SLA.vencido) return 'vencido';
  if (porcentaje >= UMBRALES_SLA.porVencer) return 'por_vencer';
  return 'a_tiempo';
}

/**
 * Cuánto del SLA lleva consumido un lead, en porcentaje sin redondear (quien
 * lo muestra redondea). `null` si ya tiene primera respuesta (el reloj se
 * detuvo) o si el SLA de la cuenta no es positivo (no se inventan
 * incumplimientos). Nunca negativo: un reloj adelantado cuenta 0 %.
 */
export function porcentajeSla(
  creadoEn: Date,
  primeraRespuestaEn: Date | null,
  slaMinutos: number,
  ahora: number,
): number | null {
  if (primeraRespuestaEn || slaMinutos <= 0) return null;
  const minutos = Math.max(0, (ahora - creadoEn.getTime()) / 60_000);
  return (minutos / slaMinutos) * 100;
}

/**
 * `porcentajeSla` en SQL, para contar en la base sin traer los leads a memoria
 * (las secciones `porCanal` y `sla` del Dashboard). La misma regla: `NULL` con
 * primera respuesta o con un SLA no positivo, y nunca negativo. Cada argumento
 * es una expresión SQL escrita en el código (una columna o un parámetro con su
 * tipo, p. ej. `'$4::numeric'`), nunca texto de la petición. La prueba
 * `scoring-sla.test.ts` compara las dos versiones en PostgreSQL.
 */
export function sqlPorcentajeSla(sql: { creadoEn: string; primeraRespuestaEn: string; slaMinutos: string; ahora: string }): string {
  return (
    `(CASE WHEN ${sql.primeraRespuestaEn} IS NOT NULL OR ${sql.slaMinutos} <= 0 THEN NULL ` +
    `ELSE greatest(0, extract(epoch FROM (${sql.ahora} - ${sql.creadoEn})) / 60) / ${sql.slaMinutos} * 100 END)`
  );
}

/** Cuándo vence el SLA de un lead (entrada + minutos del SLA); `null` si ya tiene primera respuesta. */
export function venceSlaEn(creadoEn: Date, primeraRespuestaEn: Date | null, slaMinutos: number): Date | null {
  if (primeraRespuestaEn) return null;
  return new Date(creadoEn.getTime() + slaMinutos * 60_000);
}

/**
 * Estado del SLA de un lead: el reloj corre desde que entra y se detiene con
 * la primera respuesta. Una sola regla para el pipeline
 * y el panel de leads.
 */
export function slaDeLead(
  creadoEn: Date,
  primeraRespuestaEn: Date | null,
  slaMinutos: number,
  ahora: number,
): EstadoSla {
  if (primeraRespuestaEn) return 'a_tiempo';
  return estadoSla((ahora - creadoEn.getTime()) / 60_000, slaMinutos);
}
