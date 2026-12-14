import type { AvisoContenido, TipoAvisoContenido } from '../../comun/contratos';

/**
 * Contenido sensible en el texto de una campaña o de una plantilla de
 * WhatsApp (P5; prerrequisito 13 de `OPCIONES_ENVIO_CAMPANAS`;,
 * ). Funciones puras: sin base, sin red.
 *
 * ** («Permitir con aviso»): esto ya no bloquea.** Hasta
 * entonces un monto o lo sensible impedía crear, mandar a Meta y enviar; el remarketing real de un negocio siempre lleva ofertas. La regla
 * venía de, que son de las respuestas de la IA, no de las
 * campañas que escribe el negocio, aprueba Meta y aprueba otra persona en el
 * CRM. Ahora:
 *
 * - precios, montos, porcentajes, «gratis» o «sin costo»: nada (lo normal en
 *   una campaña; `contienePrecio` sigue en `casos-campanas.ts` pero no decide);
 * - lo sensible de abajo: un **aviso** (`avisosDeContenido`) en una línea
 *   tranquila, que quien aprueba ve y reconoce con «Lo revisé, apruebo el texto
 *   así» (`TEXTO_AVISO_REVISADO`). Sin esa marca no se aprueba; con ella, sale.
 *
 * La IA no cambia: sigue sin dar precios de servicios por su cuenta y las
 * promociones solo salen del módulo Promociones (`agente-ia`, fuera de esto).
 *
 * **Qué detecta** (sobre el texto en minúsculas, sin tildes y con los
 * caracteres de ancho completo, espacios raros e invisibles normalizados):
 *
 * - Promesas de resultado: «garantizamos el resultado», «resultados
 *   garantizados», «100 % efectivo», «totalmente seguro», «sin dolor», «sin
 *   riesgos», «sin efectos secundarios», «indoloro», «no duele», «resultados
 *   permanentes / definitivos / inmediatos», «para siempre», «de por vida»,
 *   «cura», «milagroso», «elimina los problemas / las deudas / las plagas…»,
 *   «dile adiós a los problemas», «quita 10 años», «10 años más joven»,
 *   «pierde 5 kilos / 2 tallas».
 * - Diagnósticos y datos de salud: «diagnóstico», «enfermedad», «patología»,
 *   «síndrome», «trastorno», «ficha del cliente», «exámenes de laboratorio»,
 *   «biopsia», «resultados de tu examen».
 * - Indicaciones de dosis o medicamentos: «dosis», «posología», una cantidad con unidad de
 *   dosis («50 unidades», «2 ml», «500 mg»), «cada 8 horas», «medicamento»,
 *   «antibiótico», «antiinflamatorio», «analgésico», «fórmula / receta», «prescripción», «contraindicación».
 *
 * **Qué no detecta** (lo revisan la persona que aprueba y Meta):
 *
 * - Promesas dichas con otras palabras: «vas a quedar perfecta», «resultados
 *   espectaculares», «el cambio que siempre soñaste».
 * - Diagnósticos nombrados sin esas palabras: «si tienes rosácea…», «tu
 *   alergia». Haría falta un vocabulario de salud completo, y bloquearía los
 *   nombres de los servicios que el negocio sí anuncia.
 * - Faltas de ortografía, palabras partidas con signos («g.a.r.a.n.t.i.z.a»),
 *   otros idiomas, imágenes y emojis.
 * - El contexto: «no garantizamos resultados» también da aviso (falso
 *   positivo aceptado: quien aprueba lo lee y sigue).
 *
 * Ante la duda, se avisa: un aviso de más cuesta leer una línea; una promesa
 * que nadie miró, por WhatsApp, no se recoge.
 */

export type TipoProblemaContenido = 'monto' | TipoAvisoContenido;

export interface ProblemaContenido {
  tipo: TipoProblemaContenido;
  /** Qué regla saltó (estable, para pruebas y auditoría). */
  regla: string;
  /** El trozo del texto (normalizado) que la hizo saltar. Es texto de la plantilla, no de una persona. */
  fragmento: string;
}

/** Lo que se dice al rechazar, por tipo. */
export const TEXTO_PROBLEMA: Readonly<Record<TipoProblemaContenido, string>> = {
  monto: 'un precio o un monto',
  promesa_negocio: 'una promesa de resultado',
  diagnostico: 'un diagnóstico o un dato de salud',
  indicacion_dosis: 'una indicación de dosis, medicamento o plan',
};

/**
 * Minúsculas, sin tildes, con los caracteres de compatibilidad (dígitos de
 * ancho completo, espacios duros y finos) en su forma simple y sin
 * caracteres invisibles. La misma que usa el detector de precios.
 */
export function normalizarContenido(texto: string): string {
  return texto
    .normalize('NFKC')
    // Invisibles que parten palabras o cifras: espacio de ancho cero, unión, guion blando, BOM, selectores de variante.
    .replace(/[​-‍⁠﻿­︎️]/g, '')
    // Teclas de emoji (9️⃣ = «9» + U+20E3): queda el dígito.
    .replace(/⃣/g, '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

const NUMERO_EN_LETRAS = '(?:\\d+|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|quince|veinte)';

const DET = '(?:(?:las|los|la|el|tus|tu|sus|su|esas|esos|esa|ese)\\s+)?';

const CONDICIONES_A_ELIMINAR =
  '(?:problemas?|deudas?|plagas?|humedad|filtraciones?|errores|imperfecciones|dolores?|estres|cicatri\\w*)';

const REGLAS: readonly { tipo: Exclude<TipoProblemaContenido, 'monto'>; regla: string; patron: RegExp }[] = [
  //****  Promesas de resultado  ****//
  {
    tipo: 'promesa_negocio',
    regla: 'garantia',
    patron: new RegExp(
      '\\bgarantiz\\w*\\s+(?:(?:el|los|la|las|tu|tus|sus|un|una)\\s+)?(?:resultado|exito|efecto|efectividad|cambio)\\w*' +
        '|\\bresultados?\\s+(?:garantizad|asegurad)\\w*' +
        '|\\bgarantia\\s+(?:de|del)\\s+(?:resultado|exito|efectividad)\\w*' +
        '|\\b(?:te|les?|os)\\s+garantiz\\w*\\s+que\\b',
    ),
  },
  {
    tipo: 'promesa_negocio',
    regla: 'efectividad_total',
    patron:
      /\b100\s*%\s*(?:efectiv|segur|garantiz|comprobad|real)\w*|\b(?:totalmente|completamente|absolutamente|cien\s+por\s+ciento)\s+(?:efectiv|segur|indolor|garantizad|inofensiv)\w*/,
  },
  {
    tipo: 'promesa_negocio',
    regla: 'sin_riesgo',
    patron:
      /\bsin\s+(?:ningun\w*\s+)?(?:riesgos?|dolor|efectos?\s+(?:secundarios?|adversos?)|complicaciones?|contraindicaciones?|cicatri\w*)\b|\bindolor\w*|\bno\s+duele\b|\binofensiv\w*|\bcero\s+(?:riesgos?|dolor)\b/,
  },
  {
    tipo: 'promesa_negocio',
    regla: 'permanente',
    patron: /\bresultados?\s+(?:permanentes?|definitivos?|inmediatos?)\b|\bpara\s+siempre\b|\bde\s+por\s+vida\b/,
  },
  { tipo: 'promesa_negocio', regla: 'cura', patron: /\bcura(?:r|mos|n|cion|tivo|tiva)?\b/ },
  { tipo: 'promesa_negocio', regla: 'milagro', patron: /\bmilagr\w*/ },
  {
    tipo: 'promesa_negocio',
    regla: 'elimina',
    patron: new RegExp(
      `\\b(?:elimina|eliminar|eliminamos|eliminan|desaparece|desaparecer|desaparecemos|borra|borrar|borramos|adios\\s+a)\\s+${DET}${CONDICIONES_A_ELIMINAR}\\b`,
    ),
  },
  {
    tipo: 'promesa_negocio',
    regla: 'anos_menos',
    patron: new RegExp(
      `\\b(?:quita\\w*|luce|lucir|luciras|veras(?:te)?|verte|te\\s+ves|te\\s+veras)\\s+(?:hasta\\s+)?${NUMERO_EN_LETRAS}\\s+anos\\b` +
        `|\\b${NUMERO_EN_LETRAS}\\s+anos\\s+(?:mas\\s+)?joven\\w*`,
    ),
  },
  {
    tipo: 'promesa_negocio',
    regla: 'peso',
    patron: new RegExp(
      `\\b(?:pierde|perder|pierdes|perderas|baja|bajar|bajas|bajaras|reduce|reducir|reduces|elimina|eliminar)\\s+(?:hasta\\s+)?${NUMERO_EN_LETRAS}\\s*(?:kilos?|kg|kgs|tallas?|cm|centimetros?|libras?)\\b`,
    ),
  },

  //****  Diagnósticos y datos de salud  ****//
  { tipo: 'diagnostico', regla: 'diagnostico', patron: /\bdiagnostic\w*/ },
  { tipo: 'diagnostico', regla: 'enfermedad', patron: /\benfermedad\w*|\bpatologi\w*|\bsindromes?\b|\btrastornos?\b/ },
  {
    tipo: 'diagnostico',
    regla: 'historia_negocio',
    patron:
      /\bficha\s+del\s+cliente\b|\bexpediente\s+(?:del|de\s+la)\s+cliente\b|\bhistorial\s+(?:personal|privado)\b|\bex[aá]menes\s+(?:de\s+laboratorio|de\s+sangre)\b|\bresultados?\s+de\s+(?:tus?|sus?)\s+(?:examen\w*|laboratorio\w*)/,
  },

  //****  Indicaciones de dosis o medicamentos  ****//
  {
    tipo: 'indicacion_dosis',
    regla: 'dosis',
    patron: /\bdosis\b|\bposologi\w*|\b\d+(?:[.,]\d+)?\s*(?:mg|mcg|ml|cc|ui|unidades)\b|\bcada\s+\d+\s+horas\b/,
  },
  {
    tipo: 'indicacion_dosis',
    regla: 'medicamento',
    patron:
      /\bmedicament\w*|\bantibiotic\w*|\bantiinflamatori\w*|\banalgesic\w*|\bformula\s+medica\b|\breceta\s+medica\b|\bprescri\w*|\bcontraindica\w*/,
  },
];

/** Lo sensible que hay en el texto, una entrada por regla que salta. Vacío si nada. */
export function contenidoSalud(texto: string): ProblemaContenido[] {
  const normal = normalizarContenido(texto);
  const problemas: ProblemaContenido[] = [];
  for (const { tipo, regla, patron } of REGLAS) {
    const coincidencia = patron.exec(normal);
    if (coincidencia) problemas.push({ tipo, regla, fragmento: coincidencia[0].trim().slice(0, 80) });
  }
  return problemas;
}

/** «Lleva una promesa de resultado («sin dolor») y un diagnóstico («diagnóstico»).» */
export function describirProblemas(problemas: readonly ProblemaContenido[]): string {
  const partes = problemas.map(p => `${TEXTO_PROBLEMA[p.tipo]}: «${p.fragmento}»`);
  return [...new Set(partes)].join('; ');
}

//*************************************************//
//**** el aviso para quien aprueba ****//
//*************************************************//

/** Por qué se pide mirarlo, por tipo: una frase corta y sin alarma. */
const POR_QUE_AVISO: Readonly<Record<TipoAvisoContenido, string>> = {
  promesa_negocio: 'los mensajes de campaña no deberían prometer resultados',
  diagnostico: 'los mensajes de campaña no deberían hablar de diagnósticos ni de la salud de la persona',
  indicacion_dosis: 'los mensajes de campaña no deberían dar indicaciones de dosis ni de medicamentos',
};

/** «Este texto menciona «dosis». Revísalo antes de aprobar: los mensajes de campaña no deberían dar indicaciones de dosis ni de medicamentos.» */
export function textoDeAviso(tipo: TipoAvisoContenido, fragmento: string): string {
  return `Este texto menciona «${fragmento}». Revísalo antes de aprobar: ${POR_QUE_AVISO[tipo]}.`;
}

/**
 * El texto normalizado carácter a carácter, con la posición en el original de
 * cada carácter normalizado: para enseñar el trozo tal como está escrito
 * («diagnóstico», no «diagnostico»).
 */
function normalizarConPosiciones(texto: string): { normal: string; origen: number[] } {
  let normal = '';
  const origen: number[] = [];
  let posicion = 0;
  for (const caracter of texto) {
    const pieza = normalizarContenido(caracter);
    for (let i = 0; i < pieza.length; i++) origen.push(posicion);
    normal += pieza;
    posicion += caracter.length;
  }
  origen.push(texto.length);
  return { normal, origen };
}

/**
 * lo sensible del texto, como avisos para quien aprueba. Las mismas
 * reglas de `contenidoSalud`; los precios no dan aviso. Vacío si nada.
 */
export function avisosDeContenido(texto: string | null | undefined): AvisoContenido[] {
  const original = texto ?? '';
  const normal = normalizarContenido(original);
  const mapa = normalizarConPosiciones(original);
  const avisos: AvisoContenido[] = [];
  for (const { tipo, regla, patron } of REGLAS) {
    const coincidencia = patron.exec(normal);
    if (!coincidencia) continue;
    const inicio = coincidencia.index;
    const fin = inicio + coincidencia[0].length;
    // Si la normalización por carácter coincide con la del texto entero (lo normal), el trozo sale del original.
    const fragmento = (mapa.normal === normal ? original.slice(mapa.origen[inicio], mapa.origen[fin]) : coincidencia[0]).trim().slice(0, 80);
    avisos.push({ tipo, regla, fragmento, texto: textoDeAviso(tipo, fragmento) });
  }
  return avisos;
}

/** Los avisos de varios textos (la campaña y el cuerpo de su plantilla), uno por regla. */
export function avisosDeTextos(...textos: (string | null | undefined)[]): AvisoContenido[] {
  const vistos = new Map<string, AvisoContenido>();
  for (const texto of textos) {
    for (const aviso of avisosDeContenido(texto)) {
      if (!vistos.has(claveAviso(aviso))) vistos.set(claveAviso(aviso), aviso);
    }
  }
  return [...vistos.values()];
}

/** `indicacion_dosis:dosis`: lo que se guarda como revisado al aprobar (`campanas.avisos_revisados`). */
export function claveAviso(aviso: Pick<AvisoContenido, 'tipo' | 'regla'>): string {
  return `${aviso.tipo}:${aviso.regla}`;
}

/** Cuántos avisos hay de cada tipo: para la auditoría (sin el texto ni datos de nadie). */
export function conteoDeAvisos(avisos: readonly AvisoContenido[]): Partial<Record<TipoAvisoContenido, number>> {
  const conteo: Partial<Record<TipoAvisoContenido, number>> = {};
  for (const aviso of avisos) conteo[aviso.tipo] = (conteo[aviso.tipo] ?? 0) + 1;
  return conteo;
}
