/**
 * Tablas de festivos nacionales por país. Para añadir un país: una función `(año) => { fecha, nombre }[]` en
 * `PAISES_FESTIVOS` con su código ISO. Hoy hay una: `CO`. Lógica pura, sin base ni HTTP.
 */

export interface FestivoNombrado {
  fecha: string;
  nombre: string;
}

/** Primer y último año para el que se calcula la lista nacional. */
export const PRIMER_ANIO_FESTIVOS = 2026;
export const ULTIMO_ANIO_FESTIVOS = 2100;

/** AAAA-MM-DD de un instante UTC (las fechas del calendario se calculan a medianoche UTC). */
function diaUtc(milisegundos: number): string {
  return new Date(milisegundos).toISOString().slice(0, 10);
}

/** Medianoche UTC de un día AAAA-MM-DD, más `dias` días. */
function sumarDiasUtc(fecha: string, dias = 0): number {
  const momento = new Date(`${fecha}T00:00:00Z`);
  momento.setUTCDate(momento.getUTCDate() + dias);
  return momento.getTime();
}

/**
 * Lunes siguiente, o el mismo día si ya es lunes (Ley 51 de 1983, Art. 1,
 * num. 2: «cuando no caigan en día lunes se trasladarán al lunes siguiente»;
 * y el domingo también pasa al lunes).
 */
function alLunes(milisegundos: number): number {
  const dia = new Date(milisegundos).getUTCDay(); // 0 domingo … 6 sábado
  const saltar = (8 - dia) % 7; // lunes 0, martes 6, …, domingo 1
  return milisegundos + saltar * 86_400_000;
}

/**
 * Domingo de Pascua del calendario gregoriano, como AAAA-MM-DD.
 *
 * Es el cómputo eclesiástico («computus»), en la forma aritmética conocida
 * como algoritmo anónimo gregoriano (Meeus/Jones/Butcher). Ninguna ley lo
 * fija: es aritmética del calendario. Se comprueba contra `ncal -e` (macOS)
 * en `test/festivos-2027.test.ts`.
 */
export function domingoDePascua(anio: number): string {
  if (!Number.isInteger(anio) || anio < 1583) {
    throw new RangeError('El cómputo gregoriano de la Pascua vale desde 1583.');
  }
  const a = anio % 19;
  const b = Math.floor(anio / 100);
  const c = anio % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return diaUtc(Date.UTC(anio, mes - 1, dia));
}

/**
 * Festivos de Colombia de un año con su nombre, según la Ley 51 de 1983, Art. 1 (descanso remunerado): los fijos
 * se quedan donde caen; los demás pasan al lunes siguiente (num. 2); los móviles se cuentan desde el domingo de
 * Pascua (Jueves Santo −3, Viernes Santo −2, Ascensión +39, Corpus Christi +60, Sagrado Corazón +68). Si dos fiestas
 * caen el mismo día, se unen con « y ». Pura.
 */
export function festivosColombiaConNombre(anio: number): FestivoNombrado[] {
  if (!Number.isInteger(anio) || anio < 1984) {
    throw new RangeError('La Ley 51 de 1983 rige desde 1984.');
  }
  const fijo = (mesDia: string) => sumarDiasUtc(`${anio}-${mesDia}`);
  const pascua = domingoDePascua(anio);
  const desdePascua = (dias: number) => sumarDiasUtc(pascua, dias);
  const lista: [number, string][] = [
    [fijo('01-01'), 'Año Nuevo'],
    [fijo('05-01'), 'Día del Trabajo'],
    [fijo('07-20'), 'Día de la Independencia'],
    [fijo('08-07'), 'Batalla de Boyacá'],
    [fijo('12-08'), 'Inmaculada Concepción'],
    [fijo('12-25'), 'Navidad'],
    [desdePascua(-3), 'Jueves Santo'],
    [desdePascua(-2), 'Viernes Santo'],
    [alLunes(fijo('01-06')), 'Día de los Reyes Magos'],
    [alLunes(fijo('03-19')), 'Día de San José'],
    [alLunes(fijo('06-29')), 'San Pedro y San Pablo'],
    [alLunes(fijo('08-15')), 'Asunción de la Virgen'],
    [alLunes(fijo('10-12')), 'Día de la Raza'],
    [alLunes(fijo('11-01')), 'Todos los Santos'],
    [alLunes(fijo('11-11')), 'Independencia de Cartagena'],
    [alLunes(desdePascua(39)), 'Ascensión del Señor'],
    [alLunes(desdePascua(60)), 'Corpus Christi'],
    [alLunes(desdePascua(68)), 'Sagrado Corazón de Jesús'],
  ];
  const porFecha = new Map<string, string[]>();
  for (const [ms, nombre] of lista) porFecha.set(diaUtc(ms), [...(porFecha.get(diaUtc(ms)) ?? []), nombre]);
  return [...porFecha.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([fecha, nombres]) => ({ fecha, nombre: nombres.join(' y ') }));
}

/** Fechas de los festivos de Colombia de un año (Ley 51 de 1983, Art. 1), ordenadas y sin repetidos. Pura. */
export function festivosColombiaDelAnio(anio: number): string[] {
  return festivosColombiaConNombre(anio).map(f => f.fecha);
}

/** Tabla de festivos por código de país. */
export const PAISES_FESTIVOS: Readonly<Record<string, (anio: number) => FestivoNombrado[]>> = {
  CO: festivosColombiaConNombre,
};

/** Código del país de los festivos: `PAIS_FESTIVOS` (por defecto `CO`); `ninguno` o un código sin tabla → ''. */
export function paisDeFestivos(valor: string | undefined): string {
  const codigo = (valor?.trim() || 'CO').toUpperCase();
  return codigo in PAISES_FESTIVOS ? codigo : '';
}

/** Las fechas AAAA-MM-DD de los festivos de un país entre dos años; vacío si el país es `ninguno` o no tiene tabla. Pura. */
export function festivosDelPais(pais: string | undefined, desde: number, hasta: number): string[] {
  const tabla = PAISES_FESTIVOS[paisDeFestivos(pais)];
  if (!tabla) return [];
  return Array.from({ length: hasta - desde + 1 }, (_, i) => tabla(desde + i).map(f => f.fecha)).flat();
}

/** El nombre del festivo de esa fecha (AAAA-MM-DD) según el país configurado, o `null` si no es festivo. Pura. */
export function nombreDelFestivo(fecha: string, pais: string | undefined = process.env.PAIS_FESTIVOS): string | null {
  const anio = Number(fecha.slice(0, 4));
  const tabla = PAISES_FESTIVOS[paisDeFestivos(pais)];
  if (!tabla || !Number.isInteger(anio) || anio < 1984) return null;
  return tabla(anio).find(f => f.fecha === fecha)?.nombre ?? null;
}

/**
 * Festivos nacionales del negocio, por país y configurables por entorno:
 * - `PAIS_FESTIVOS` (código ISO, por defecto `CO`; `ninguno` los desactiva): elige la tabla de `PAISES_FESTIVOS`.
 * - `FESTIVOS_NACIONALES_EXTRA`: fechas AAAA-MM-DD separadas por coma que se suman (o la lista completa de otro país).
 * Los propios del negocio se cargan desde el panel. Es la única lista de festivos del CRM: la ventana de envío de
 * campañas (`FESTIVOS_CONOCIDOS_HASTA`) y el calendario de la IA derivan de aquí.
 */
export const FESTIVOS_NACIONALES: ReadonlySet<string> = new Set([
  ...festivosDelPais(process.env.PAIS_FESTIVOS, PRIMER_ANIO_FESTIVOS, ULTIMO_ANIO_FESTIVOS),
  ...(process.env.FESTIVOS_NACIONALES_EXTRA ?? '')
    .split(',')
    .map(f => f.trim())
    .filter(f => /^\d{4}-\d{2}-\d{2}$/.test(f)),
]);
