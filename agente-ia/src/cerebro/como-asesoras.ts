/*
 * ───: lo que hacen las asesoras del negocio y a la IA le faltaba ─────────────────────────────────────
 *
 * Estudio de solo lectura de las conversaciones de la bandeja 6 en que escribió una asesora. Lo que aquí se cierra es lo que depende del agente y no toca
 * la agenda, los pagos, las menores ni los textos de traspaso (eso va en otra rama). Son AVISOS DEL TURNO:
 * líneas que el cerebro le pone al modelo después del ESTADO solo en los turnos en que lo que ella escribió toca una de
 * estas brechas; en los demás turnos no existen y el prefijo en caché no cambia. Ninguno responde ni pasa a nadie por su
 * cuenta, y ninguno cambia las reglas vigentes: no se anuncia «te paso con una persona», no se promete contacto y no se
 * da un precio que no esté publicado.
 *
 *  · B2 `primerTurno`: la bienvenida de las asesoras pide el nombre («¿Con quién tengo el gusto?», 1.353 de 2.537
 * bienvenidas) y es corta; la primera respuesta de la IA tenía una mediana de 603 caracteres desde.
 *  · B4 `pidePrecioAproximado`: «más o menos», «un rango», «desde cuánto», «para mi presupuesto» (180 mensajes en 153
 *    conversaciones): se responde con empatía y sin cifra, y se explica qué gana en la asesoría.
 *  · B9 `diceQueEsCaro`: «está caro», «no me alcanza», «la asesoría es muy cara».
 *  · B8 `soloAgradece`: «gracias», «muchas gracias, feliz día» sin nada más; tras un «gracias» la IA volvía a ofrecer la
 * asesoría o a preguntar en 29 de 42 casos desde. Las asesoras cierran con «Con gusto, feliz tarde ☺️».
 *  · B10 `preguntaComoPrepararse`: qué llevar, cómo prepararse, si puede ir acompañada (lo publicado: protocolo de ingreso,
 *    acompañante, confirmación del día anterior y lo que se lleva a dermatología). Lo contestaban las asesoras (17 de 18).
 *
 * Todo puro y sobre el texto normalizado (`normalizar`: sin tildes y en minúscula).
 */
import { franjaDelNegocio } from '../turnos/naturalidad';

/** B10: las claves de `negocio_temas_agente` que publican cómo se prepara la asesoría (las de la carga). */
export const TEMAS_PREPARACION = ['hecho-h-025', 'hecho-h-026', 'hecho-h-027', 'hecho-h-028', 'negocio-citas-de-dermatologia'] as const;

const PRECIO = /\b(?:precio|precios|valor|valores|costo|costos|cuesta|cuestan|vale|valen|cobran|cotizacion|cotizar|tarifa|plata|inversion)\b|\bcuanto (?:sale|saldria|seria|es|me sale)\b/;
const APROXIMADO = new RegExp(
  [
    String.raw`\baproximad\w*`,
    String.raw`\bmas o menos\b|\bmaso\b|\bmas omenos\b|\bmas humenos\b|\bmas umenos\b`,
    String.raw`\b(?:un |algun )?rango\b|\bentre que valores\b|\bpromedio\b|\bestimad\w*\b|\bun estimado\b`,
    String.raw`\bdesde (?:que|cuanto|cuantos|como) (?:precio|valor|costo)?\b|\bdesde cuanto\b|\bprecio base\b|\bvalor (?:base|minimo)\b|\bun (?:minimo|maximo)\b`,
    String.raw`\bpresupuesto\b|\bme alcanza\b|\bpara (?:saber si|ver si) (?:me |lo |la )?(?:alcanza|puedo|cuento)\b|\bpara tener una idea\b|\buna idea del (?:valor|precio|costo)\b`,
  ].join('|'),
);
/**
 * B4: ¿pide un valor aproximado, un rango, un «desde» o un promedio de un servicio para saber si le alcanza? Tiene que
 * hablar de dinero («¿qué valor aproximado tiene?», «un rango para mi presupuesto», «más o menos cuánto vale»). Pura.
 */
export function pidePrecioAproximado(t: string): boolean {
  return APROXIMADO.test(t) && (PRECIO.test(t) || /\bpresupuesto\b|\bme alcanza\b/.test(t));
}

const CARO = new RegExp(
  [
    String.raw`\b(?:muy|super|demasiado|bastante|algo|un poco|re|tan|que) car[oa]s?\b|\bcarisim\w*\b|\b(?:esta|es|son|sale|me parece|me sale) car[oa]s?\b|\bcostos[oa]s?\b`,
    String.raw`\bno me alcanza\b|\bno (?:tengo|cuento con) (?:la |el |esa |ese )?(?:plata|dinero|presupuesto|recursos)\b|\bfuera de mi presupuesto\b|\bse sale de mi presupuesto\b`,
    String.raw`\b(?:muy|demasiado) (?:costosa|costoso|alto|alta|elevad[oa])\b|\bno (?:pago|voy a pagar|puedo pagar) (?:eso|tanto|esa plata)\b`,
  ].join('|'),
);
/** B9: ¿dice que está caro, que es costoso o que no le alcanza? Pura. */
export function diceQueEsCaro(t: string): boolean {
  return CARO.test(t);
}

const GRACIAS = /\b(?:gracias|grax|grs|thanks|thank you|agradezco|muy amable|que amable|bendiciones|feliz (?:dia|tarde|noche|fin de semana)|igualmente|chao|adios|hasta luego|buen dia|buena tarde|buena noche|que estes bien|dios (?:te|le|les) bendiga)\b/;
/** Lo que queda tras quitar los agradecimientos y las muletillas: si queda algo, no es solo un cierre. */
const MULETILLAS = /\b(?:muchas|muchisimas|mil|ok|okey|okay|oki|vale|listo|bueno|bien|perfecto|super|genial|dale|entendido|claro|a ti|a usted|a ustedes|tambien|igual|senorita|senora|nena|linda|querida|amiga|y|muy|que|tengas|tenga|un|una|lindo|linda|feliz|excelente|buen|buena|dia|tarde|noche|para|ti|usted|por|la|el|informacion|info|atencion|todo|tu|su|ayuda|amable|de|nuevo|nada|mas|ya|bendecido|bendecida|bendecid[oa]s)\b/g;
/**
 * B8: ¿solo agradece o se despide, sin preguntar, sin pedir y sin dar un dato? («Gracias», «Muchas gracias, feliz tarde»,
 * «ok gracias», «Listo, mil gracias, bendiciones»). Un «sí», una pregunta o cualquier otra cosa no lo es. Pura.
 */
export function soloAgradece(t: string): boolean {
  const limpio = t.replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, ' ').trim();
  if (!limpio || limpio.includes('?') || !GRACIAS.test(limpio) || /\bsi\b/.test(limpio)) return false;
  if (limpio.length > 90) return false;
  const resto = limpio.replace(new RegExp(GRACIAS.source, 'g'), ' ').replace(MULETILLAS, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return resto === '';
}

const PREPARARSE = new RegExp(
  [
    String.raw`\b(?:que|q) (?:debo|tengo que|hay que|necesito|toca|se debe) (?:llevar|traer|tener en cuenta|presentar)\b`,
    String.raw`\b(?:como|que) (?:me )?(?:debo |tengo que )?prepar(?:o|arme|ar|acion)\b|\bpreparacion para la (?:cita|asesoria)\b`,
    String.raw`\b(?:puedo|podemos|se puede|debo) (?:ir|llegar|asistir|entrar) (?:acompanad[oa]|con (?:alguien|mi|un|una))\b|\bacompanante\b|\bllevar (?:a|un|una) (?:acompanante|persona|mi \w+)\b`,
    String.raw`\b(?:ir|llegar|asistir) (?:en ayunas|maquillad[oa]|sin maquillaje)\b|\ben ayunas\b|\b(?:debo|tengo que) ir (?:con|sin) maquillaje\b`,
    String.raw`\b(?:recomendaciones|indicaciones) (?:para|antes de) (?:la|mi) (?:cita|asesoria)\b|\bque documentos?\b`,
  ].join('|'),
);
/** B10: ¿pregunta qué llevar, cómo prepararse o si puede ir acompañada a la asesoría? Pura. */
export function preguntaComoPrepararse(t: string): boolean {
  return PREPARARSE.test(t);
}

/** Lo que el cerebro le pasa a `lineasComoAsesoras` (además de lo de los avisos de siempre). */
export interface EntradaComoAsesoras {
  /** Lo que ella escribió en este turno, normalizado. */
  turno: string;
  ahora: Date;
  /** Es el primer mensaje del agente en la conversación (sin ninguna respuesta suya antes). */
  primerTurno?: boolean;
  /** Ya vio horarios o tiene un cupo apartado. */
  conHorarios?: boolean;
  /** B10: los ids de los HECHOS de este turno que publican cómo prepararse (vacío: el negocio no lo tiene publicado). */
  hechosPreparacion?: readonly string[];
}

/**
 * B2: con cualquier palabra de salud o de alarma en su primer mensaje, la bienvenida no pide el nombre ni se acorta: ese
 * turno lo llevan las salvaguardas (ante la duda, como un síntoma). A propósito ancha.
 */
const HABLA_DE_TEMA_SENSIBLE =
  /\b(?:duel\w*|dolor\w*|doli\w*|arde\w*|ardor|fiebre|sangr\w*|pus|hinchad\w*|hinchaz\w*|inflamad\w*|inflamacion|morad\w*|moret\w*|alergi\w*|reaccion\w*|infecc\w*|urgen\w*|emergencia|embaraz\w*|lactan\w*|medicament\w*|pastillas?|operad\w*|operaron|operacion reciente|me hice|me hicieron|me aplicaron|complicacion\w*|sintoma\w*|morir|suicid\w*|hacerme dano)\b/;

const FRANJA_TEXTO ={ manana: 'la mañana', tarde: 'la tarde', noche: 'la noche' } as const;
const CIERRE_DE_FRANJA = { manana: 'que tengas un lindo día', tarde: 'feliz tarde', noche: 'feliz noche' } as const;

/** Las líneas de aviso de para este turno (vacío: ninguna). Pura. */
export function lineasComoAsesoras(p: EntradaComoAsesoras): string[] {
  const t = p.turno;
  if (!t.trim()) return [];
  const lineas: string[] = [];
  const franja = franjaDelNegocio(p.ahora);
  if (soloAgradece(t)) {
    // B8: el cierre de las asesoras. Si quedó algo pendiente, media frase, sin insistir ni repetir la lista.
    lineas.push(
      `Solo agradece o se despide: ciérrale en una o dos frases cortas y cálidas, como cierran las asesoras del negocio («Con gusto, ${CIERRE_DE_FRANJA[franja]} 🌸»; ahora es ${FRANJA_TEXTO[franja]} en la ciudad del negocio). No le vuelvas a ofrecer la asesoría, no le repitas información y no le hagas ninguna pregunta${p.conHorarios ? '; si tiene un cupo apartado o le faltan datos, recuérdaselo en media frase, sin repetirle los horarios' : ''}. No prometas que alguien la contactará.`,
    );
    return lineas;
  }
  if (p.primerTurno && !HABLA_DE_TEMA_SENSIBLE.test(t)) {
    // B2: la bienvenida de las asesoras, corta y pidiendo el nombre. El saludo con la franja, la identificación y el aviso de
    // datos los pone el sistema: no los repitas.
    lineas.push(
      'Es tu primera respuesta en esta conversación: sé breve, como la bienvenida de las asesoras (lo que preguntó en una o dos frases, unos 350 caracteres; el saludo, tu identificación y el aviso de datos los pone el sistema). Si en todo lo que escribió (también antes o en un formulario) ya dio su nombre u otros datos que el ESTADO no tiene, regístralos con registrar_datos, salúdala por su nombre y ve a lo que busca, sin pedírselos. Si no tienes su nombre, en la pregunta final pregúntale con quién hablas («¿Con quién tengo el gusto?», y «qué te gustaría mejorar» solo si no dijo qué busca ni preguntó algo concreto); cuando lo diga, registrar_datos y llámala por su nombre.',
    );
  }
  if (pidePrecioAproximado(t)) {
    lineas.push(
      'Pide un valor aproximado, un rango, un «desde» o un promedio para saber si le alcanza: dile en una frase que entiendes que quiera saberlo para su presupuesto. No des ninguna cifra, rango ni «desde» de un servicio que no sea su precioDecible (tampoco redondeada ni de otro cliente). Explica en una frase por qué depende de lo que el profesional vea en su caso (la zona, el producto, la cantidad) y qué gana en la asesoría: el profesional dedica ese espacio a entender su caso y le entrega el plan con el valor exacto antes de hacer nada. Di el valor de la asesoría y que se abona al servicio si continúa, y termina con una sola pregunta que la ayude a avanzar (qué zona o qué quiere mejorar), sin presionarla.',
    );
  }
  if (diceQueEsCaro(t)) {
    lineas.push(
      'Dice que le parece caro o que no le alcanza: reconóceselo en una frase, sin discutirle ni presionarla. Recuérdale solo lo que es cierto y está publicado (el valor de la asesoría se abona al servicio si continúa y qué incluye); si en HECHOS hay una promoción vigente que le aplique, cuéntasela. No inventes descuentos, rebajas ni facilidades de pago. Déjale una salida concreta (resolverle una duda o retomar cuando ella quiera), sin urgencia falsa.',
    );
  }
  if (preguntaComoPrepararse(t)) {
    const ids = p.hechosPreparacion ?? [];
    lineas.push(
      ids.length
        ? `Pregunta qué llevar, cómo prepararse o si puede ir acompañada: respóndele en pocas líneas con lo publicado (${ids.map((i) => `[${i}]`).join(', ')}), solo lo que corresponda a su pregunta, sin añadir indicaciones profesionales ni condiciones que no estén ahí.`
        : 'Pregunta qué llevar, cómo prepararse o si puede ir acompañada y el negocio no lo tiene publicado: no lo inventes; díselo con naturalidad, ofrece lo que sí sabes y registrar_pregunta_sin_respuesta.',
    );
  }
  return lineas;
}

/*
 * ─── B1 · El seguimiento con lo que ella preguntó ───────────────────────────────────────────────────────────────────
 * Las asesoras retoman a quien no contestó la primera respuesta de la IA (1.594 conversaciones; mediana 21 min después) con
 * un saludo personal; el seguimiento de escribía siempre lo mismo. Con el servicio del que habló (la marca
 * `interes:` de sus turnos), el texto lo nombra.
 */
/** El nombre legible de una marca de interés (`total-face` → «Plan total»), del manual de las asesoras; `null` si no está. */
export type NombreDeInteres = (id: string) => string | null;

/** El servicio más reciente de los turnos de la sesión (del más nuevo al más viejo), o `null`. Pura. */
export function interesReciente(flagsPorTurno: readonly (readonly string[])[], prefijo = 'interes:'): string | null {
  for (const flags of flagsPorTurno) {
    const ultimo = [...flags].reverse().find((f) => f.startsWith(prefijo));
    if (ultimo) return ultimo.slice(prefijo.length) || null;
  }
  return null;
}

/**
 * El texto del seguimiento: con el servicio («¿Pudiste ver la información sobre Plan total? …») o, sin él o sin nombre
 * legible, el genérico de siempre. Sin prometer contacto ni presionar. Pura.
 */
export function textoSeguimientoConInteres(generico: string, interes: string | null, nombre: NombreDeInteres): string {
  const n = interes ? nombre(interes)?.trim() : null;
  if (!n || n.length > 60) return generico;
  return `¿Pudiste ver la información sobre ${n}? Si quieres, te cuento cómo es la asesoría o te resuelvo cualquier duda 💕`;
}
