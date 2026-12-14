/**
 * «Rendimiento de la IA» en Supervisión. Cuánto atiende la IA y cómo se compara con las asesoras, de un vistazo y sin
 * texto de las conversaciones: solo cuentas, tiempos y códigos.
 *
 * Contrato entre `backend/src/modulos/supervision/rendimiento-ia.ts` (`GET /api/ejecutivo/rendimiento-ia`, permiso
 * `panel:ejecutivo`, el de la página de Supervisión) y `frontend-crm/src/app/paginas/panel/ejecutivo/rendimiento-ia.component.ts`.
 *
 * Dos definiciones, una sola vez cada una:
 * - «Atendido solo por la IA»: la IA le escribió al cliente y nadie del equipo escribió en las 72 horas siguientes
 *   al primer mensaje. Es lo que se puede medir con Chatwoot; no exige un resultado.
 * - «Asesoría agendada»: la de la conversión a asesoría agendada (reserva de la IA confirmada, etiqueta
 *   «cita-agendada» o movida a mano a una etapa de asesoría), con sus tres grupos: la IA sola, la IA con una persona
 *   y una persona.
 * No hay saldo, tokens ni consumo.
 */

/**
 * Qué conversaciones se miran: `ambas` (las dos líneas con IA), una de ellas, o `sin_ia` (las líneas que atienden
 * solo personas: las conectadas por QR y las oficiales adicionales). Las líneas sin IA no se suman a las de la IA.
 */
export const LINEAS_RENDIMIENTO_IA = ['ambas', '300', '304', 'sin_ia'] as const;
export type LineaRendimientoIa = (typeof LINEAS_RENDIMIENTO_IA)[number];

export const NOMBRE_LINEA_RENDIMIENTO_IA: Readonly<Record<LineaRendimientoIa, string>> = {
  ambas: 'Las dos líneas con IA',
  '300': 'Línea +57 300',
  '304': 'Línea +57 304',
  sin_ia: 'Líneas sin IA (QR y otras)',
};

/** Días que se pueden pedir de una vez. */
export const DIAS_MAXIMOS_RENDIMIENTO_IA = 92;
/** Sin fechas, los últimos días de Bogotá (hoy incluido). */
export const DIAS_POR_DEFECTO_RENDIMIENTO_IA = 14;
/** Horas que se miran tras el primer mensaje del cliente para «atendido solo por la IA». */
export const VENTANA_HORAS_RENDIMIENTO_IA = 72;
/** Días que se miran tras el primer mensaje del cliente para «asesoría agendada» (los de la conversión). */
export const VENTANA_DIAS_ASESORIA = 7;

export interface PuntoSoloIa {
  /** Día de Bogotá (`AAAA-MM-DD`), el lunes de la semana o el código de la línea. */
  clave: string;
  conversaciones: number;
  /** Atendidas solo por la IA. `null` en una línea sin IA. */
  soloIa: number | null;
  /** `soloIa` ÷ `conversaciones` × 100, un decimal; `null` si no hay conversaciones o la línea no tiene IA. */
  porcentaje: number | null;
  /** Conversaciones cuyas 72 h aún no se cumplen: el equipo todavía puede escribirles y la cifra puede bajar. */
  ventanaAbierta: number;
  /** Con asesoría agendada. */
  asesoriaAgendada: number;
}

export interface PuntoLineaRendimiento extends PuntoSoloIa {
  linea: string;
  nombre: string;
  /** Falso en las líneas por QR y en las oficiales adicionales: ahí la IA no atiende. */
  conIa: boolean;
}

export interface MotivoTraspasoIa {
  codigo: string;
  etiqueta: string;
  cantidad: number;
  /** De los traspasos del período, un decimal. */
  porcentaje: number | null;
}

/** Una fila del comparativo: la IA o una asesora. */
export interface FilaComparativoIa {
  codigo: 'ia' | 'asesora';
  nombre: string;
  /**
   * Asesora: si su usuario de Chatwoot está vinculado a su usuario del CRM. Sin vínculo sale con su nombre de Chatwoot.
   * La IA: siempre verdadero.
   */
  vinculada: boolean;
  /** Conversaciones del período en las que escribió al menos una vez. */
  conversaciones: number;
  /** Mediana, en minutos, de la primera respuesta (ver la ayuda del indicador). `null` si no hay casos. */
  primeraRespuestaMin: number | null;
  /** Casos con los que se calculó la mediana. */
  casosPrimeraRespuesta: number;
  /** Conversaciones en las que su primera respuesta salió fuera del horario del negocio. `null` sin horario configurado. */
  fueraDeHorario: number | null;
  /** De sus conversaciones, las que terminaron en asesoría agendada. */
  asesoriasAgendadas: number;
  /** `asesoriasAgendadas` ÷ `conversaciones` × 100, un decimal. */
  conversionPorcentaje: number | null;
  /** Conversaciones que llevaban más del tiempo de espera sin respuesta y ella respondió. */
  recuperadas: number;
}

export interface IndicadorRendimientoIa {
  codigo: string;
  nombre: string;
  /** Una frase para el negocio. */
  ayuda: string;
}

export interface RendimientoIaVista {
  /** Falso si el CRM no está leyendo Chatwoot. Sin lectura no hay cifras, y no se inventa un cero. */
  disponible: boolean;
  conectando?: boolean;
  aviso: string | null;
  linea: LineaRendimientoIa;
  /** Días de Bogotá, los dos incluidos. */
  desde: string;
  hasta: string;
  resumen: {
    conversaciones: number;
    /** `null` con las líneas sin IA. */
    soloIa: number | null;
    porcentajeSoloIa: number | null;
    traspasadas: number;
    ventanaAbierta: number;
    /** Conversaciones sin ninguna respuesta pasado el tiempo de espera. */
    sinRespuestaAun: number;
    /** El tiempo de espera, en minutos (el mismo de la vigilancia de traspasos). */
    esperaMin: number;
    /** Asesoría agendada y sus tres grupos (cada conversación en uno solo). */
    asesoriaAgendada: number;
    porcentajeAgendada: number | null;
    agendadaIaSola: number;
    agendadaIaConPersona: number;
    agendadaPersona: number;
    /** Conversaciones cuyos 7 días aún no se cumplen: la asesoría todavía puede llegar. */
    ventanaAsesoriaAbierta: number;
    /** Con una línea con IA elegida: conversaciones nuevas de las líneas sin IA en las mismas fechas (se ven aparte). */
    conversacionesSinIa: number;
  };
  porDia: PuntoSoloIa[];
  porSemana: PuntoSoloIa[];
  porLinea: PuntoLineaRendimiento[];
  motivos: MotivoTraspasoIa[];
  filas: FilaComparativoIa[];
  indicadores: IndicadorRendimientoIa[];
  /** Notas sobre cómo se calculó o qué falta (sin horario, asesoras sin vincular...). */
  notas: string[];
  calculadoEn: string;
}

/** Cada indicador en una frase, para el «?» de la pantalla y para el CSV. */
export const INDICADORES_RENDIMIENTO_IA: readonly IndicadorRendimientoIa[] = [
  {
    codigo: 'solo_ia',
    nombre: '% atendido solo por la IA',
    ayuda:
      'De las conversaciones nuevas de las líneas con IA, las que la IA contestó sin que nadie del equipo escribiera en las 72 horas siguientes al primer mensaje del cliente; no mide si terminaron en cita.',
  },
  {
    codigo: 'asesoria_agendada',
    nombre: 'Asesoría agendada',
    ayuda:
      'Conversaciones nuevas que en los 7 días siguientes al primer mensaje tienen una reserva de la IA confirmada, la etiqueta «cita-agendada» o a las que una persona del equipo movió a una etapa de asesoría del pipeline.',
  },
  {
    codigo: 'grupos',
    nombre: 'La IA sola, la IA con una persona, una persona',
    ayuda:
      'La IA sola: la reserva de la IA quedó confirmada y nadie del equipo había escrito antes de que la IA apartara el cupo; la IA con una persona: alguien del equipo escribió antes; una persona: sin reserva de la IA, por la etiqueta o el pipeline.',
  },
  {
    codigo: 'motivos',
    nombre: 'Por qué pasa la IA una conversación al equipo',
    ayuda: 'El motivo que la IA anota al pasar una conversación al equipo, agrupado; cuenta una vez por conversación.',
  },
  {
    codigo: 'conversaciones',
    nombre: 'Conversaciones atendidas',
    ayuda: 'Conversaciones nuevas del período en las que esa persona (o la IA) escribió al menos una vez al cliente.',
  },
  {
    codigo: 'primera_respuesta',
    nombre: 'Primera respuesta',
    ayuda:
      'Minutos que tarda en contestar la primera vez (la mitad de los casos tarda menos que esto). Para la IA se cuenta desde el primer mensaje del cliente; para una asesora, desde que la IA le pasó la conversación, o desde el primer mensaje si no hubo traspaso, y solo cuando fue la primera persona en escribir.',
  },
  {
    codigo: 'fuera_de_horario',
    nombre: 'Respuesta fuera de horario',
    ayuda: 'Conversaciones en las que su primera respuesta salió fuera del horario de atención del negocio (noches, domingos y festivos).',
  },
  {
    codigo: 'conversion',
    nombre: 'Conversión a asesoría agendada',
    ayuda: 'De las conversaciones en las que esa persona (o la IA) escribió, las que terminaron en asesoría agendada, en porcentaje.',
  },
  {
    codigo: 'recuperadas',
    nombre: 'Chats recuperados',
    ayuda:
      'Conversaciones que llevaban más de 15 minutos sin respuesta y que esa persona (o la IA) terminó contestando. Si el negocio cambia el tiempo de espera de los avisos, este número usa el nuevo.',
  },
];
