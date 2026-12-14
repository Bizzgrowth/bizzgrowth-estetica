/**
 *: el agente nunca promete que una persona la
 * va a contactar, a escribir, a llamar o a confirmarle algo, ni «te comunico con una asesora». Esta prueba recorre TODOS los
 * textos del código del agente (cadenas y plantillas de `src/`, con el compilador de TypeScript: no los comentarios ni las
 * expresiones regulares) y falla si alguno trae una promesa de contacto. No mira lo que escribe el cliente: mira lo que el
 * agente le puede decir, o lo que se le indica al modelo como un hecho.
 *
 * Lo citado entre «…» no cuenta (son los ejemplos de lo que NO se dice), ni lo que va justo después de «sin prometer que»,
 * «no prometas», «nunca digas»… (la propia prohibición).
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, it } from 'node:test';
import ts from 'typescript';

const RAIZ = join(__dirname, '..', 'src');

function archivos(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? archivos(p) : p.endsWith('.ts') ? [p] : [];
  });
}

/** Los textos de un archivo: cadenas, plantillas sin sustitución y cada tramo de una plantilla. */
function textos(ruta: string): { texto: string; linea: number }[] {
  const fuente = ts.createSourceFile(ruta, readFileSync(ruta, 'utf8'), ts.ScriptTarget.Latest, true);
  const salida: { texto: string; linea: number }[] = [];
  const visitar = (n: ts.Node): void => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      salida.push({ texto: n.text, linea: fuente.getLineAndCharacterOfPosition(n.getStart()).line + 1 });
    }
    // Una plantilla se lee entera (sus tramos juntos), para no partir una frase en dos.
    if (ts.isTemplateExpression(n)) {
      salida.push({ texto: [n.head.text, ...n.templateSpans.map((s) => `… ${s.literal.text}`)].join(''), linea: fuente.getLineAndCharacterOfPosition(n.getStart()).line + 1 });
    }
    ts.forEachChild(n, visitar);
  };
  visitar(fuente);
  return salida;
}

// «El profesional te confirma … en la asesoría» no es un contacto: es lo que pasa en la cita.
const SUJETO = '(?:asesora|asesor|persona|equipo|alguien|negocio|recepci[oó]n|una de nuestras \\w+)';
const VERBO = '(?:contacta|contactar[áa]n?|escribe|escribir[áa]n?|llama|llamar[áa]n?|responde|responder[áa]n?|comunica|comunicar[áa]n?|confirma|confirmar[áa]n?|confirme)';
/** Las formas de una promesa de contacto. */
const PROMESAS: readonly RegExp[] = [
  /\bte (?:comunico|paso|transfiero|conecto|comunicamos|pasamos|contacto)\s+con\b/i,
  /\b(?:te|la|le) (?:va|van|vamos) a (?:contactar|escribir|llamar|responder|confirmar|comunicar)/i,
  new RegExp(`\\b${SUJETO}\\b[^.!?\\n;]{0,40}?(?<!\\bno )\\b(?:te|le) ${VERBO}\\b`, 'i'),
  // En inglés: «will write to you», «will contact you», «will get back to you», «will confirm your appointment».
  /\b(?:someone|team|advisor|person|they|we)\b[^.!?\n]{0,30}\b(?:will|'ll) (?:write to you|contact you|call you|get back to you|reach out|text you|confirm your)\b/i,
  // «ya te comunico», «y te paso», «una asesora te ayuda por este chat», «te ayuda directamente una asesora».
  /\b(?:ya )?te comunico\b|\by te paso\b|\bte ayuda(?:mos)? (?:directamente|por este chat)\b/i,
  /\bte (?:contactar[áa]n?|escribir[áa]n?|llamar[áa]n?|contactamos|escribimos|llamamos|confirmamos)\b/i,
  /\b(?:una asesora|el equipo|el negocio|una persona)[^.!?\n]{0,25}?\b(?:la|lo) (?:contacta|contactar[áa]n?|llama|llamar[áa]n?|escribe|escribir[áa]n?)\b/i,
];
/** Lo que va justo antes de una prohibición: «sin prometer que alguien la contactará» no es una promesa. */
const PROHIBICION = /(?:sin prometer|no (?:le )?prometas|nunca (?:le )?prometas|nunca promete|ni prometas|no (?:le )?digas|nunca (?:le )?digas|ni digas|prometer que|promete que|promesa|ni que|no que|sin decir|nadie)[^.!?\n]{0,60}$/i;

function promesas(texto: string): string[] {
  const sinCitas = texto.replace(/«[^»]*»/g, '«…»').replace(/"[^"\n]{0,200}"/g, '"…"');
  const halladas: string[] = [];
  for (const p of PROMESAS) {
    const g = new RegExp(p.source, p.flags.includes('g') ? p.flags : `${p.flags}g`);
    for (const m of sinCitas.matchAll(g)) {
      const antes = sinCitas.slice(Math.max(0, (m.index ?? 0) - 90), m.index);
      // La prohibición puede ir antes o dentro de lo hallado («el equipo, sin prometer que la llamarán»).
      if (!PROHIBICION.test(antes) && !/sin prometer|no prometas|nunca prometas/i.test(m[0])) halladas.push(m[0]);
    }
  }
  return halladas;
}

describe('ningún texto del agente promete contacto', () => {
  it('la prueba reconoce las promesas (y deja pasar sus prohibiciones)', () => {
    for (const t of ['Con gusto, te comunico con una asesora 🌸', 'Una asesora te escribe por este chat para terminar de agendar.', 'Una persona del equipo te escribe por este chat 🌸', 'El equipo te confirma la cita en breve.', 'te contactarán pronto', 'Para hoy en tan poco tiempo te ayuda directamente una asesora; ya te comunico 🌸', 'Si necesitas una persona del equipo, dímelo y te paso.', 'Una asesora te ayuda por este chat a terminar de agendar 🌸','Una asesora la va a llamar mañana.', 'A person from our team will write to you through this chat']) {
      assert.ok(promesas(t).length, `no reconoció: ${t}`);
    }
    for (const t of ['Pasé tu conversación al equipo 🌸 Mientras tanto, sigo aquí para lo que necesites.', 'sin prometer que alguien la contactará ni cuándo', 'No digas «te comunico con una asesora».', 'Tu cupo quedó apartado; la cita queda pendiente de confirmación del negocio.']) {
      assert.deepEqual(promesas(t), [], t);
    }
  });

  it('ningún texto de src/ trae una promesa de contacto', () => {
    const hallazgos: string[] = [];
    for (const ruta of archivos(RAIZ)) {
      for (const { texto, linea } of textos(ruta)) {
        for (const h of promesas(texto)) hallazgos.push(`${relative(RAIZ, ruta).replace(/\\/g, '/')}:${linea}: «${h}»`);
      }
    }
    assert.deepEqual([...new Set(hallazgos)], [], `promesas de contacto en los textos del agente:\n${[...new Set(hallazgos)].join('\n')}`);
  });
});
