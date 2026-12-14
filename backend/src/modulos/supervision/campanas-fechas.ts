import { fechaBogota } from '../protocolos/motor-protocolos';

/**
 * R3 F-CW-CAMP (F-18 de la revisión): la fecha que dice un
 * texto comercial coincide con su día de la semana.
 *
 * El salió a un cliente real una oferta para «este viernes 25 y
 * sábado 26», cuando esa semana el viernes era el 23 y el sábado el 24
 * Aquí se
 * buscan los «<día de la semana> <número>» del texto (con mes y año, si los
 * lleva) y se comprueba en el calendario. Lo que no coincide, o una fecha que
 * no existe, impide crear la plantilla o la campaña y enviarla.
 *
 * A qué fecha se refiere, contada desde hoy en la zona del negocio:
 * - con mes (`25 de octubre`, `25/10`) y sin año: la de este año; si ya pasó,
 *   la del año que viene;
 * - con año (`25 de octubre de 2026`, `25/10/26`): esa;
 * - sin mes: el día de este mes si no ha pasado, o el del mes que viene.
 *
 * Así, un texto aprobado con «viernes 30» en octubre se para solo en
 * noviembre (el 30 de noviembre de 2026 es lunes): una fecha vieja no sale.
 *
 * No son fechas, y no se miran: las horas pegadas al día («viernes 7 a 19»,
 * «sábado 8:00», «lunes 9 am»). Lo que no se reconoce (p. ej. «25 de octubre,
 * viernes», «viernes 30-10-2026», «viernes 30.10.2026», «vie 30», «viernes treinta») no se
 * comprueba: es una barrera más, no un corrector de fechas.
 */

const DIAS = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'] as const;
const NOMBRE_DIA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'] as const;
const MESES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
] as const;

/**
 * Sobre el texto en minúsculas y sin tildes (misma longitud que el original):
 * día de la semana, número de día y, si están, el mes (por nombre o `/mm`) y
 * el año. El día va de 1 a 31 y no puede ir seguido de otra cifra, de «:» ni
 * de algo que lo haga una hora, un rango, un porcentaje o una promoción
 * («h», «am», «a 19», «- 12», «%», «2x1», «3 por 2»).
 */
const PATRON = new RegExp(
  String.raw`\b(lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b[\s,]*(?:el\s+|este\s+|proximo\s+)?(3[01]|[12]\d|0?[1-9])(?![\d:.,]\d|\d|:)` +
    String.raw`(?!\s*(?:%|por\s*ciento\b|[x×]\s*\d|por\s+\d|h\b|hrs?\b|horas?\b|a\.?\s*m\b|p\.?\s*m\b|[-–]\s*\d|a\s+\d|al\s+\d|y\s+\d|hasta\b|mil\b|cupos?\b|sesion(?:es)?\b|personas?\b|citas?\b|de\s+(?:la\s+)?(?:manana|tarde|noche|descuento)\b))` +
    String.raw`(?:\s*(?:de\s+)?(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\b(?:\s*(?:de|del)?\s*(\d{4})\b)?` +
    String.raw`|\s*\/\s*(\d{1,2})(?!\d)(?:\s*\/\s*(\d{4}|\d{2})(?!\d))?)?`,
  'g',
);

export interface FechaIncoherente {
  /** El trozo del texto, tal como está escrito. */
  fragmento: string;
  /** Por qué no vale, para decirlo en pantalla. */
  motivo: string;
}

/** Minúsculas y sin tildes, carácter a carácter: el resultado tiene la misma longitud que el texto. */
function plano(texto: string): string {
  let salida = '';
  for (const unidad of texto.split('')) {
    const base = unidad.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    salida += base.length === 1 ? base : unidad;
  }
  return salida;
}

function diasDelMes(anio: number, mes: number): number {
  return new Date(Date.UTC(anio, mes, 0)).getUTCDate();
}

function diaSemana(anio: number, mes: number, dia: number): number {
  return new Date(Date.UTC(anio, mes - 1, dia)).getUTCDay();
}

function numeroMes(nombre: string): number {
  return nombre === 'setiembre' ? 9 : MESES.indexOf(nombre as (typeof MESES)[number]) + 1;
}

/**
 * Las fechas del texto que no coinciden con su día de la semana o que no
 * existen, contadas desde `ahora` (hora del negocio). Vacío si no hay ninguna.
 */
export function fechasIncoherentes(texto: string | null | undefined, ahora: Date): FechaIncoherente[] {
  const original = (texto ?? '').normalize('NFC');
  const normal = plano(original);
  const [anioHoy, mesHoy, diaHoy] = fechaBogota(ahora).split('-').map(Number) as [number, number, number];
  const problemas: FechaIncoherente[] = [];

  for (const coincidencia of normal.matchAll(PATRON)) {
    const inicio = coincidencia.index ?? 0;
    const fragmento = original.slice(inicio, inicio + coincidencia[0].length).trim();
    const escrito = DIAS.indexOf(coincidencia[1] as (typeof DIAS)[number]);
    const dia = Number(coincidencia[2]);
    const nombreMes = coincidencia[3];
    const anioNombre = coincidencia[4];
    const mesBarra = coincidencia[5];
    const anioBarra = coincidencia[6];

    let mes: number;
    let anio: number;
    if (nombreMes || mesBarra) {
      mes = nombreMes ? numeroMes(nombreMes) : Number(mesBarra);
      if (mes < 1 || mes > 12) {
        problemas.push({ fragmento, motivo: `«${fragmento}»: el mes ${mes} no existe` });
        continue;
      }
      const anioEscrito = anioNombre ?? anioBarra;
      if (anioEscrito) {
        anio = anioEscrito.length === 2 ? 2000 + Number(anioEscrito) : Number(anioEscrito);
      } else {
        anio = anioHoy;
        if (mes < mesHoy || (mes === mesHoy && dia < diaHoy)) anio += 1;
      }
    } else if (dia >= diaHoy) {
      anio = anioHoy;
      mes = mesHoy;
    } else {
      anio = mesHoy === 12 ? anioHoy + 1 : anioHoy;
      mes = mesHoy === 12 ? 1 : mesHoy + 1;
    }

    if (dia < 1 || dia > diasDelMes(anio, mes)) {
      problemas.push({ fragmento, motivo: `«${fragmento}»: ${MESES[mes - 1]} de ${anio} no tiene día ${dia}` });
      continue;
    }
    const real = diaSemana(anio, mes, dia);
    if (real !== escrito) {
      problemas.push({
        fragmento,
        motivo: `«${fragmento}»: el ${dia} de ${MESES[mes - 1]} de ${anio} es ${NOMBRE_DIA[real]}, no ${NOMBRE_DIA[escrito]}`,
      });
    }
  }
  return problemas;
}

/** Lo que se dice al crear una plantilla o una campaña con una fecha que no cuadra. */
export function textoFechasIncoherentes(problemas: readonly FechaIncoherente[]): string {
  return `La fecha no coincide con el día de la semana: ${problemas.map(p => p.motivo).join('; ')}. Corrige la fecha o escribe el mes y el año.`;
}

/** Lo que responde `enviar` si el texto que saldría lleva una fecha que no cuadra (F-18). */
export function campanaConFechaIncoherente(problemas: readonly FechaIncoherente[]): string {
  return `El mensaje de esta campaña dice una fecha que no coincide con su día de la semana (${problemas
    .map(p => p.motivo)
    .join('; ')}). No se envió a nadie: crea una plantilla y una campaña con la fecha correcta.`;
}
