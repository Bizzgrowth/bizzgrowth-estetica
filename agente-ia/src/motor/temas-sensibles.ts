/**
 * Temas sensibles: asuntos que el agente no debe resolver solo y que pasan a una persona del equipo (reclamos legales,
 * emergencias, datos de salud…). Cada tema es una lista de frases; si el mensaje contiene una, el turno se traspasa con
 * el texto de siempre y la nota dice el tema (sin datos personales).
 *
 * Configuración: `TEMAS_SENSIBLES` (JSON en el entorno) sustituye la lista por defecto, con la forma
 * `[{"id":"reclamos_legales","etiqueta":"un reclamo legal","frases":["abogado","demandar"]}]`. Un valor mal formado no
 * tumba el arranque: se avisa en el log y se usa la lista por defecto.
 *
 * Los detectores de salud y de emergencia del motor (señales de síntomas, riesgo vital) siguen aparte y siempre activos:
 * esta lista los complementa con los temas propios de cada negocio.
 */

export interface TemaSensibleConfigurado {
  /** Id en minúsculas y guiones bajos: viaja en los flags como `sensible:<id>`. */
  id: string;
  /** Cómo se nombra en la nota al equipo («un reclamo legal»). */
  etiqueta: string;
  /** Frases sin tildes y en minúsculas; se buscan como palabras completas dentro del mensaje normalizado. */
  frases: readonly string[];
}

export const TEMAS_SENSIBLES_POR_DEFECTO: readonly TemaSensibleConfigurado[] = [
  {
    id: 'reclamos_legales',
    etiqueta: 'un reclamo o una acción legal',
    frases: ['abogado', 'abogada', 'demandar', 'demandarlos', 'denunciar', 'denunciarlos', 'accion legal', 'acciones legales', 'lawyer', 'attorney', 'legal action'],
  },
  {
    id: 'emergencias',
    etiqueta: 'una emergencia',
    frases: ['tengo una emergencia', 'es una emergencia', 'esto es una emergencia', 'this is an emergency', 'it is an emergency'],
  },
  {
    id: 'datos_de_salud',
    etiqueta: 'datos de salud',
    frases: ['mi historia clinica', 'mi diagnostico', 'mis examenes medicos', 'my medical history', 'my diagnosis'],
  },
];

const ID = /^[a-z][a-z0-9_]*$/;

/** Valida un valor de `TEMAS_SENSIBLES`. Lanza con el primer error. Pura. */
export function validarTemasSensibles(datos: unknown): TemaSensibleConfigurado[] {
  if (!Array.isArray(datos)) throw new Error('TEMAS_SENSIBLES debe ser una lista');
  const vistos = new Set<string>();
  return datos.map((t, i) => {
    const o = t as Partial<TemaSensibleConfigurado> | null;
    if (!o || typeof o !== 'object') throw new Error(`TEMAS_SENSIBLES[${i}] no es un objeto`);
    if (typeof o.id !== 'string' || !ID.test(o.id)) throw new Error(`TEMAS_SENSIBLES[${i}].id debe ir en minúsculas y guiones bajos`);
    if (vistos.has(o.id)) throw new Error(`TEMAS_SENSIBLES: el id «${o.id}» está dos veces`);
    vistos.add(o.id);
    if (typeof o.etiqueta !== 'string' || !o.etiqueta.trim()) throw new Error(`TEMAS_SENSIBLES[${i}].etiqueta es obligatoria`);
    if (!Array.isArray(o.frases) || !o.frases.length || o.frases.some((f) => typeof f !== 'string' || !f.trim())) {
      throw new Error(`TEMAS_SENSIBLES[${i}].frases debe ser una lista de textos`);
    }
    return { id: o.id, etiqueta: o.etiqueta.trim(), frases: o.frases.map((f) => f.trim().toLowerCase()) };
  });
}

/** La lista de un entorno: la configurada o, si falta o no vale, la de por defecto. Pura salvo el aviso. */
export function temasSensiblesDelEntorno(entorno: Record<string, string | undefined> = process.env): readonly TemaSensibleConfigurado[] {
  const crudo = entorno['TEMAS_SENSIBLES']?.trim();
  if (!crudo) return TEMAS_SENSIBLES_POR_DEFECTO;
  try {
    return validarTemasSensibles(JSON.parse(crudo));
  } catch (error) {
    console.warn(`TEMAS_SENSIBLES no válido (${String(error).slice(0, 120)}): se usa la lista por defecto.`);
    return TEMAS_SENSIBLES_POR_DEFECTO;
  }
}

const escapar = (f: string) => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const compilar = (temas: readonly TemaSensibleConfigurado[]) => temas.map((t) => ({ tema: t, rx: new RegExp(String.raw`\b(?:${t.frases.map(escapar).join('|')})\b`) }));

let activos = compilar(temasSensiblesDelEntorno());

/** Sustituye la lista activa (pruebas y configuración en caliente). */
export function usarTemasSensibles(temas: readonly TemaSensibleConfigurado[]): void {
  activos = compilar(temas);
}

/** Los temas configurados que nombra el texto normalizado (minúsculas, sin tildes). Pura. */
export function temasConfiguradosEn(textoNormalizado: string): TemaSensibleConfigurado[] {
  return activos.filter((a) => a.rx.test(textoNormalizado)).map((a) => a.tema);
}

/** ¿El texto nombra algún tema sensible configurado? */
export function hablaDeTemaConfigurado(textoNormalizado: string): boolean {
  return temasConfiguradosEn(textoNormalizado).length > 0;
}

/** La etiqueta de un tema configurado por su id (para la nota), o `null`. */
export function etiquetaDeTemaConfigurado(id: string): string | null {
  return activos.find((a) => a.tema.id === id)?.tema.etiqueta ?? null;
}
