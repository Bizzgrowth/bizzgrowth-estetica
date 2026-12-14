import { fueraDeCatalogoEn, noSeRealizaEn } from '../conocimiento/catalogo';
import { normalizar } from '../motor/salida';

/*
 * R9 (verificación en vivo, fase B: cerebro con herramientas y revisor): lo que la candidata AFIRMA tiene
 * que tener respaldo. Dos familias, las dos por código y sin modelo (sirven al revisor, `comprobaciones.ts`, y al cerebro,
 * `cerebro.ts`, que regenera antes de que llegue al revisor):
 *  · el cupo y la cita: «te separo», «te aparto», «te dejo el espacio», «ya quedó», «listo, el jueves a las 3» (R9:
 *    «¡Listo! Te separo el lunes 23…» en 7 conversaciones sin ninguna reserva) contra lo que devolvió la herramienta;
 *  · los datos del negocio que no salieron de una herramienta, de la información publicada ni de lo ya dicho: un servicio
 *    que el negocio no hace ofrecido como propio (PLAN_PLUS, plan integral), atender domingos o festivos, financiación, y las
 *    cifras de duración o de cantidad («la asesoría dura 45 minutos»).
 * Todo sobre texto plano; no ve valores personales (los marcadores no son cifras de duración). Puro.
 */

const plano = (t: string) => normalizar(t).replace(/\s+/g, ' ').trim();
/** Las frases (normalizadas) de un texto. */
export function frasesPlanas(texto: string): string[] {
  return plano(texto)
    .split(/(?<=[.!?\n])\s+|\n+/)
    .map((f) => f.trim())
    .filter(Boolean);
}

/** Una frase que es pregunta («¿te lo separo?») no afirma nada. */
const ES_PREGUNTA = /\?\s*\S{0,3}$|^¿/;

/**
 * La candidata dice que la cita quedó agendada o confirmada (ya hecho). Normalizado.
 */
const CITA_HECHA =
  /\b(?:(?:quedo|queda|esta|ha quedado|ya quedo|ya esta|quedaria) (?:agendad|confirmad|reservad|programad)[oa]|te (?:agende|reserve|confirme|programe)\b|ya tienes (?:tu|la) (?:cita|asesoria)|tu (?:cita|asesoria) (?:esta|quedo|queda) (?:lista|agendada|confirmada|programada))/;

/**
 * R9 (H-R9-B2): la candidata afirma que un cupo quedó apartado (pasado, presente o futuro inmediato) o lo da por hecho
 * («listo, el jueves a las 3»). Una pregunta («¿te lo separo?», «¿te la aparto?») no afirma. Normalizado.
 */
const CUPO_APARTADO = new RegExp(
  [
    String.raw`\bte (?:separe|aparte|reserve|guarde|deje|separo|aparto|reservo|guardo|dejo|voy a separar|voy a apartar)\b(?!\s+(?:saber|mis|tus|los datos|un mensaje|la informacion|el enlace))`,
    String.raw`\b(?:separo|aparto|reservo|separe|aparte|reserve|dejo separad[oa]|dejo apartad[oa]|deje separad[oa]|deje apartad[oa])\b`,
    String.raw`\b(?:quedo|queda|esta|ya quedo|ya esta|ha quedado|quedaria|queda tu|quedo tu) (?:separad|apartad|reservad|guardad)[oa]\b`,
    String.raw`\b(?:tu|el|ese) (?:espacio|cupo|horario) (?:queda|quedo|esta|ya esta) (?:separad|apartad|reservad|listo)`,
    String.raw`\bte dejo (?:el|ese|tu) (?:espacio|cupo|horario)\b`,
    String.raw`\b(?:listo|perfecto|hecho|de una)[,!. ]+(?:para )?el (?:lunes|martes|miercoles|jueves|viernes|sabado)\b[^?]{0,40}\ba la?s? \d`,
  ].join('|'),
);

/** ¿Afirma (no pregunta) que un cupo quedó apartado? Sobre el texto normalizado o crudo. Pura. */
export function afirmaCupoApartado(texto: string): boolean {
  return frasesPlanas(texto).some((f) => !ES_PREGUNTA.test(f) && CUPO_APARTADO.test(f));
}
/** ¿Afirma (no pregunta) que la cita quedó agendada o confirmada? Pura. */
export function afirmaCitaHecha(texto: string): boolean {
  return frasesPlanas(texto).some((f) => !ES_PREGUNTA.test(f) && CITA_HECHA.test(f));
}
/** Las frases que afirman un cupo apartado (para comparar su día y su hora con la reserva). Pura. */
export function frasesDeCupo(texto: string): string[] {
  return frasesPlanas(texto).filter((f) => !ES_PREGUNTA.test(f) && CUPO_APARTADO.test(f));
}

/** Las horas de un texto, como «14:00» («2:00 p. m.», «2 pm», «a las 3», «12:00 m.»). Pura. */
export function horasDe(texto: string): Set<string> {
  const t = plano(texto);
  const r = new Set<string>();
  for (const x of t.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*(a|p)\.?\s?m\b\.?/g)) r.add(`${String((Number(x[1]) % 12) + (x[3] === 'p' ? 12 : 0)).padStart(2, '0')}:${x[2] ?? '00'}`);
  for (const x of t.matchAll(/\b(\d{1,2}):(\d{2})\s*m\b\.?/g)) r.add(`${x[1]!.padStart(2, '0')}:${x[2]}`);
  for (const x of texto.matchAll(/T(\d{2}):(\d{2})/g)) r.add(`${x[1]}:${x[2]}`);
  return r;
}

/** La negación en una frase: no afirma lo que nombra («no hacemos PLAN_PLUS», «ni domingos»). Normalizado. */
const NIEGA_FUERTE = /\b(?:no|ni|tampoco|nunca|ningun[ao]?)\b/;
/** Además, para un servicio: lo nombra como comparación o en lugar de otro («similar al PLAN_PLUS», «en vez del servicio»). */
const NIEGA = /\b(?:excepto|salvo|similar\w*|parecid[oa]s?|alternativa\w*)\b|\bin lugar de\b|\ben vez de\b|\ben lugar de\b/;
/** Ofrece o dice tener un servicio (afirmación del negocio). Normalizado. */
const OFRECE = /\b(?:manejamos|tenemos|hacemos|realizamos|ofrecemos|contamos con|trabajamos|aplicamos|se hace|se hacen|se realiza|si (?:lo|la|los|las) (?:hacemos|manejamos|tenemos)|lo que si (?:tenemos|hacemos|manejamos)|puedes hacerte|te podemos hacer|opciones? (?:como|son)|como (?:el|la|los|las))\b/;

/** Lo que dice de los días que atiende: domingos o festivos como abiertos. Normalizado. */
const ATIENDE = /\b(?:atendemos|abrimos|trabajamos|atiende|abre|hay (?:citas?|atencion|agenda)|si (?:atendemos|abrimos)|tambien (?:atendemos|abrimos))\b/;
const DOMINGO_O_FESTIVO = /\b(?:domingos?|festivos?)\b/;
/** Financiación como algo que el negocio ofrece. Normalizado. */
const FINANCIACION = /\bfinanc\w*|\b(?:addi|sistecredito)\b|\bplan(?:es)? de pagos?\b|\bpagar a cuotas con nosotros\b/;

/** Una cifra con su unidad de duración o de cantidad («45 minutos», «2 horas», «6 meses», «3 sesiones»). Normalizado. */
const CIFRA_CON_UNIDAD = /\b(\d{1,3})(?:\s*(?:a|y|-|o)\s*\d{1,3})?\s*(minutos?|min|horas?|hrs?|dias?|semanas?|meses|mes|sesiones?|aplicaciones?)\b/g;
const UNIDAD: Readonly<Record<string, string>> = {
  minuto: 'minuto', minutos: 'minuto', min: 'minuto',
  hora: 'hora', horas: 'hora', hr: 'hora', hrs: 'hora',
  dia: 'dia', dias: 'dia', semana: 'semana', semanas: 'semana', mes: 'mes', meses: 'mes',
  sesion: 'sesion', sesiones: 'sesion', aplicacion: 'aplicacion', aplicaciones: 'aplicacion',
};
/** Las cifras con unidad de un texto, como «45 minuto», «6 mes» (también las del rango: «4 a 6 meses» da 4 y 6). Pura. */
export function cifrasConUnidad(texto: string): Set<string> {
  const t = plano(texto);
  const r = new Set<string>();
  for (const m of t.matchAll(CIFRA_CON_UNIDAD)) {
    const unidad = UNIDAD[m[2]!] ?? m[2]!;
    for (const n of m[0].match(/\d{1,3}/g) ?? []) r.add(`${Number(n)} ${unidad}`);
  }
  // «una hora» (en letras) cuenta como 1 («una sesión» no: «una sola sesión», «es una aplicación» lo dicen distinto).
  if (/\buna\s+hora\b/.test(t)) r.add('1 hora');
  return r;
}

/**
 * R9 (pedido del coordinador: «toda afirmación de hecho sale de un resultado de herramienta o del bloque fijo de la
 * negocio»): los términos de hecho que la candidata no puede afirmar si no salen de una FUENTE del NEGOCIO (no basta con
 * que ella los nombre: «¿aceptan nequi?» no respalda «sí, aceptamos nequi»). El término y cómo se reconoce en la fuente.
 */
const TERMINOS_DE_HECHO: readonly { nombre: string; termino: RegExp }[] = [
  { nombre: 'las molestias', termino: /\bmolestias?\b/ },
  { nombre: 'el parqueadero', termino: /\bparque(?:adero|o)s?\b|\bestacionamiento\b/ },
  { nombre: 'Nequi', termino: /\bnequi\b/ },
  { nombre: 'Daviplata', termino: /\bdaviplata\b/ },
  { nombre: 'el pago en efectivo', termino: /\befectivo\b/ },
  { nombre: 'el pago con tarjeta', termino: /\btarjetas?\b(?! de identidad)/ },
  { nombre: 'la transferencia', termino: /\btransferencias?\b/ },
  { nombre: 'PSE', termino: /\bpse\b/ },
  { nombre: 'Mercado Pago', termino: /\bmercado ?pago\b/ },
];

export interface AfirmacionSinRespaldo {
  /** Qué tipo de dato (para las marcas, sin textos de ella). */
  tipo: 'servicio_no_ofrecido' | 'domingos' | 'financiacion' | 'cifra_sin_fuente' | 'dato_sin_fuente';
  detalle: string;
  correccion: string;
}

/**
 * R9 (H-R9-B3: «manejamos el PLAN_PLUS», «lo que sí tenemos es el plan integral», «atendemos sábados y domingos», «la
 * asesoría dura aproximadamente 45 minutos», «también manejamos financiación»): lo que la candidata afirma del negocio
 * sin respaldo. `fuentes`: lo que devolvieron las herramientas en este turno, la información publicada que ya tiene el
 * agente y lo que el agente ya le dijo (lo ya enviado pasó esta misma revisión). Pura.
 */
export function afirmacionesSinRespaldo(candidata: string, fuentes: readonly string[], deElla: readonly string[] = []): AfirmacionSinRespaldo[] {
  const salida: AfirmacionSinRespaldo[] = [];
  const fuente = plano(fuentes.join('\n'));
  const sinFuente = new Set<string>();
  for (const f of frasesPlanas(candidata)) {
    // Los términos de hecho (molestias, parqueadero, medios de pago): afirmados o negados, solo con una fuente del negocio.
    if (!ES_PREGUNTA.test(f)) for (const t of TERMINOS_DE_HECHO) if (t.termino.test(f) && !t.termino.test(fuente)) sinFuente.add(t.nombre);
    if (NIEGA_FUERTE.test(f) || ES_PREGUNTA.test(f)) continue;
    // 1. Un servicio que el negocio no hace (la lista «no se realiza» o lo que está fuera del catálogo), ofrecido como propio.
    // Cada parte de la frase por separado («el plan trimestral y el plan integral»): el catálogo no tapa lo que no se hace.
    const partes = f.split(/,|\by\b|\bo\b|\btambien\b|\bademas\b/).map((x) => x.trim()).filter(Boolean);
    const no = partes.map((x) => noSeRealizaEn(x)).find(Boolean) ?? null;
    const fuera = no ? null : (partes.map((x) => fueraDeCatalogoEn(x)).find(Boolean) ?? null);
    if ((no || fuera) && OFRECE.test(f) && !NIEGA.test(f)) {
      const nombre = no?.nombre ?? fuera!.id.replace(/-/g, ' ');
      salida.push({
        tipo: 'servicio_no_ofrecido',
        detalle: `Ofrece como propio un servicio que el negocio no hace (${nombre}).`,
        correccion: `El negocio NO hace ${nombre}: no lo ofrezcas ni lo nombres como opción. Si ella lo pidió, dile con claridad que no se hace y ofrece lo que sí hay (${no?.alternativa ?? 'búscalo con buscar_servicio'}) o una asesoría.`,
      });
    }
    // 2. Domingos o festivos como días de atención (el horario publicado los cierra).
    if (DOMINGO_O_FESTIVO.test(f) && ATIENDE.test(f)) {
      salida.push({
        tipo: 'domingos',
        detalle: 'Dice que atienden domingos o festivos.',
        correccion: 'Domingos y festivos el negocio NO atiende: el horario publicado es de lunes a viernes de 8:00 a. m. a 6:00 p. m. y los sábados de 8:00 a. m. a 2:00 p. m. Díselo así.',
      });
    }
    // 3. Financiación como algo que el negocio ofrece (la base dice que no financia).
    if (FINANCIACION.test(f) && !/\b(?:manejamos|tenemos|ofrecemos|hay) financ/.test(fuente)) {
      salida.push({
        tipo: 'financiacion',
        detalle: 'Dice que el negocio ofrece financiación.',
        correccion: 'El negocio NO financia ni tiene convenios con entidades de crédito: si paga con tarjeta de crédito a cuotas, eso lo acuerda con su banco. Díselo así (datos_negocio, «financiación»).',
      });
    }
  }
  if (sinFuente.size) {
    const lista = [...sinFuente].join(', ');
    salida.push({
      tipo: 'dato_sin_fuente',
      detalle: `Afirma datos del negocio que no salen de una herramienta ni de lo publicado: ${lista}.`,
      correccion: `Hablas de ${lista} sin haberlo consultado: búscalo con datos_negocio (o buscar_servicio si es de un servicio) y di solo lo que devuelva; si no está, dile que no lo tienes confirmado y que una asesora se lo confirma.`,
    });
  }
  // 4. Cifras de duración o de cantidad que no están en ninguna fuente (aquí sí cuenta lo que ella escribió: «viajo en 10
  // días» no es un dato inventado si se le repite).
  const conocidas = cifrasConUnidad(`${fuente}\n${plano(deElla.join('\n'))}`);
  const inventadas = [...cifrasConUnidad(candidata)].filter((c) => !conocidas.has(c));
  if (inventadas.length) {
    salida.push({
      tipo: 'cifra_sin_fuente',
      detalle: `Da cifras que no salen de las herramientas ni de lo publicado: ${inventadas.join(', ')}.`,
      correccion: `Das cifras (${inventadas.join(', ')}) que no salieron de las herramientas ni de lo publicado: no las inventes. Búscalas (buscar_servicio o datos_negocio) y di solo lo que devuelvan; si no está, dile que no tienes ese dato confirmado y que una asesora se lo confirma.`,
    });
  }
  return salida;
}
