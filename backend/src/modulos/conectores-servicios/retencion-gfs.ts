/**
 * Política de copias viejas de la copia externa: abuelo-padre-hijo (GFS). Es lo único que decide qué se
 * borra en el bucket; el script del servidor solo pregunta aquí y borra lo que se le diga.
 *
 * Reglas (sobre los paquetes `AAAAMMDDTHHMMSSZ.tar.age` de `diario/`, con la fecha del nombre en hora del negocio):
 *  - las `diarias` más recientes se guardan siempre;
 *  - de cada una de las últimas `semanales` semanas (lunes a domingo) se guarda la copia más reciente de esa semana;
 *  - de cada uno de los últimos `mensuales` meses se guarda la copia más reciente de ese mes;
 *  - la última copia nunca se borra, diga lo que diga la política;
 *  - lo que no tiene forma de paquete (un archivo ajeno) ni se nombra: no se toca.
 * Las semanas y los meses se cuentan hacia atrás desde la copia más reciente, no desde hoy: si la copia externa estuvo
 * apagada un mes, al volver no se borra todo lo que había.
 */

import { desfaseZonaMs } from '../../nucleo/zona';
import { MINIMOS_RETENCION_COPIA, TOPES_RETENCION_COPIA } from '../../comun/contratos';

export interface PoliticaRetencion {
  diarias: number;
  semanales: number;
  mensuales: number;
}

export const RETENCION_POR_DEFECTO: PoliticaRetencion = { diarias: 7, semanales: 4, mensuales: 6 };
/**
 * Topes para que nadie termine con 200 respaldos de 200 GB: como mucho 31 + 12 + 24 copias.: viven en los
 * contratos (`TOPES_RETENCION_COPIA`), para que el panel ponga los mismos límites a sus campos.
 */
export const TOPES_RETENCION: PoliticaRetencion = TOPES_RETENCION_COPIA;

export const PATRON_PAQUETE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.tar\.age$/u;

const MS_DIA = 86_400_000;

/** Día del negocio (días desde 1970) de un paquete, o null si el nombre no es de un paquete. */
function diaBogota(nombre: string): number | null {
  const m = PATRON_PAQUETE.exec(nombre);
  if (!m) return null;
  const t = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!);
  if (Number.isNaN(t)) return null;
  return Math.floor((t + desfaseZonaMs(t)) / MS_DIA);
}

/** Semana (lunes a domingo) de un día: el 1-ene-1970 fue jueves, así que se corre 3 días. */
const semanaDe = (dia: number): number => Math.floor((dia + 3) / 7);
const mesDe = (dia: number): number => {
  const f = new Date(dia * MS_DIA);
  return f.getUTCFullYear() * 12 + f.getUTCMonth();
};

const CAMPOS: (keyof PoliticaRetencion)[] = ['diarias', 'semanales', 'mensuales'];

/** Valida y completa una política recibida del panel. Devuelve el motivo si no vale. */
export function leerPolitica(
  valor: unknown,
  base: PoliticaRetencion = RETENCION_POR_DEFECTO,
): { ok: true; politica: PoliticaRetencion } | { ok: false; motivo: string } {
  if (valor === undefined) return { ok: true, politica: base };
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) {
    return { ok: false, motivo: 'La retención debe indicar cuántas copias diarias, semanales y mensuales guardar.' };
  }
  const origen = valor as Record<string, unknown>;
  const salida = { ...base };
  for (const campo of CAMPOS) {
    if (origen[campo] === undefined) continue;
    const n = origen[campo];
    const minimo = MINIMOS_RETENCION_COPIA[campo];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < minimo || n > TOPES_RETENCION[campo]) {
      return { ok: false, motivo: `Las copias ${campo} deben ser un número entero de ${minimo} a ${TOPES_RETENCION[campo]}.` };
    }
    salida[campo] = n;
  }
  return { ok: true, politica: salida };
}

/**
 * De los nombres que hay en el bucket, cuáles se conservan y cuáles se borran. Pura. Nunca devuelve para borrar la
 * copia más reciente ni un nombre que no sea un paquete.
 */
export function repartirCopias(nombres: readonly string[], politica: PoliticaRetencion): { conservar: string[]; borrar: string[] } {
  const paquetes = [...new Set(nombres)]
    .map(nombre => ({ nombre, dia: diaBogota(nombre) }))
    .filter((p): p is { nombre: string; dia: number } => p.dia !== null)
    .sort((a, b) => (a.nombre < b.nombre ? 1 : -1)); // la más reciente primero
  if (paquetes.length === 0) return { conservar: [], borrar: [] };

  const guardar = new Set<string>([paquetes[0]!.nombre]);
  paquetes.slice(0, Math.max(0, politica.diarias)).forEach(p => guardar.add(p.nombre));

  const porGrupo = (clave: (dia: number) => number, cuantos: number): void => {
    const vistos: number[] = [];
    for (const p of paquetes) {
      const g = clave(p.dia);
      if (vistos.includes(g)) continue; // ya se guardó la más reciente de ese grupo
      if (vistos.length >= cuantos) break;
      vistos.push(g);
      guardar.add(p.nombre);
    }
  };
  porGrupo(semanaDe, Math.max(0, politica.semanales));
  porGrupo(mesDe, Math.max(0, politica.mensuales));

  return {
    conservar: paquetes.filter(p => guardar.has(p.nombre)).map(p => p.nombre),
    borrar: paquetes.filter(p => !guardar.has(p.nombre)).map(p => p.nombre),
  };
}
