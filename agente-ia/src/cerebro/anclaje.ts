/*
 * ─── U1 (Fase U): el anclaje MÍNIMO de lo que el modelo registra con registrar_datos ────────────────────
 *
 * R9 (fase B, H-R9-B1): el modelo extraía bien sus datos, pero el código los pasaba por `leerDatosAgenda`, un extractor
 * heurístico con reglas de contexto (la etiqueta delante del número, lo que el agente le había pedido, de quién son los
 * datos). Si esas reglas no leían lo mismo, el valor del modelo se rechazaba con «no está escrito así por ella» y el agente
 * lo volvía a pedir en bucle («hola, soy jonathan, tengo 23, cc, 1009876543» no registraba el documento: «cc,» y el número
 * en tramos distintos).: extrae el modelo; el código no lo contradice con heurísticas.
 *
 * Aquí solo se comprueba que el valor ESTÁ en lo que ella escribió (este turno o los anteriores en claro):
 *  · documento: sus cifras (y letras, si es un pasaporte), comparando solo eso: «52.987.123», «cc52987123», «1 032 998 877»;
 *  · nombres y apellidos: cada palabra, sin tildes ni mayúsculas, con una letra de tolerancia («Rodrigez» por «Rodríguez»);
 *  · edad: el número escrito (en cifras o en letras) o una fecha de nacimiento escrita de la que se deriva.
 * Las reglas de negocio (forma y longitud del documento, celular, mayor de edad, menor) siguen en `validarDatosAgenda`. Puro.
 */
import { fechaEscrita, numerosEscritos } from '../llm/extractor-agenda';
import { normalizar } from '../motor/salida';

/** Las «piezas» con cifras de un mensaje: cada número (con sus letras pegadas delante) y los grupos de miles unidos. */
function piezasConCifras(mensaje: string): string[] {
  // Los separadores dentro de un número («52.987.123», «1-032-998») se quitan; los espacios, solo entre grupos de miles.
  const t = mensaje.replace(/(?<=\d)[.,'’-](?=\d)/g, '').replace(/(?<=\d) (?=\d{3}(?!\d))/g, '');
  return [...t.matchAll(/[a-z]{0,3}\d+/gi)].flatMap((m) => {
    const pieza = m[0].toUpperCase();
    const cifras = pieza.replace(/\D/g, '');
    return pieza === cifras ? [cifras] : [pieza, cifras];
  });
}

/** ¿Escribió ella este número de documento? Solo cifras (y letras de un pasaporte), sin mirar qué hay alrededor. Pura. */
export function documentoEscrito(valor: string, mensajes: readonly string[]): boolean {
  const v = valor.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/\d/.test(v)) return false;
  return mensajes.some((m) => piezasConCifras(m).includes(v));
}

/** Distancia de edición de a lo sumo `max` (Levenshtein acotado). Pura. */
export function aLoSumo(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  const fila = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let anterior = fila[0]!;
    fila[0] = i;
    let minimo = fila[0];
    for (let j = 1; j <= b.length; j++) {
      const actual = fila[j]!;
      fila[j] = Math.min(fila[j]! + 1, fila[j - 1]! + 1, anterior + (a[i - 1] === b[j - 1] ? 0 : 1));
      anterior = actual;
      minimo = Math.min(minimo, fila[j]!);
    }
    if (minimo > max) return false;
  }
  return fila[b.length]! <= max;
}

const palabras = (t: string) => normalizar(t).split(/[^a-zñ]+/).filter(Boolean);

/**
 * ¿Escribió ella este nombre o estos apellidos? Cada palabra del valor está entre las suyas, sin tildes ni mayúsculas, con
 * una letra de tolerancia (palabras de 4 letras o más; las cortas, exactas). Pura.
 */
export function nombreEscrito(valor: string, mensajes: readonly string[]): boolean {
  const delValor = palabras(valor);
  if (!delValor.length) return false;
  const suyas = new Set(mensajes.flatMap(palabras));
  return delValor.every((p) => suyas.has(p) || (p.length >= 4 && [...suyas].some((s) => aLoSumo(p, s, 1))));
}

/** ¿Escribió ella esta edad (en cifras o en letras)? Pura. */
export function edadEscrita(edad: number, mensajes: readonly string[]): boolean {
  // «3o años» (la letra o por un cero, N01 de R9) cuenta como 30.
  return mensajes.some((m) => numerosEscritos(normalizar(m).replace(/(?<=\d)o(?![a-z])/g, '0')).has(edad));
}

/** ¿Escribió ella esta fecha de nacimiento (AAAA-MM-DD)? Pura. */
export function fechaDeNacimientoEscrita(fecha: string, mensajes: readonly string[]): boolean {
  return mensajes.some((m) => fechaEscrita(normalizar(m), fecha));
}
