import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nombresDelManual } from '../conocimiento/manual';
import { ALIAS } from '../conocimiento/nombres-servicios';
import { normalizar } from '../motor/salida';

/**
 * Seudonimización antes de que un texto salga hacia el modelo (ADR-005).
 *
 * Por código y sin modelo, cambia por marcadores lo que se reconoce: correo,
 * fecha, dirección, documento (con o sin puntos, o tras «CC», «cédula»…),
 * teléfono, el nombre que la persona se da («me llamo…», «mi nombre es…»,
 * «soy …» con mayúscula) y el nombre que ya conocen el CRM o el perfil.
 *
 * No basta sola: lo que no reconoce (un barrio, un nombre en minúsculas sin
 * «me llamo») saldría tal cual. Por eso `puerta-entrada.ts` mira lo ya
 * seudonimizado y, si el mensaje sigue pareciendo una respuesta con datos
 * personales, no se llama al modelo.
 */
export interface Seudonimizado {
  texto: string;
  /** marcador → valor original, para restaurar lo que el modelo devuelva. */
  mapa: Record<string, string>;
}

const CORREO = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
// Correo disfrazado: «laura.gomez(at)gmail.com», «laura arroba gmail punto com».
const CORREO_DISFRAZADO = /[\w.+-]+\s?(?:\(at\)|\[at\]|\barroba\b)\s?[\w-]+(?:\s?(?:\.|\(dot\)|\bpunto\b)\s?[\w-]+)+/giu;

const MESES = 'enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|ene|feb|mar|abr|may|jun|jul|ago|sept?|oct|nov|dic';
// Antes que el teléfono: «15-03-1990» tiene ocho cifras y separadores.
const FECHA = new RegExp(
  [
    String.raw`\b\d{1,2}\s?[/.-]\s?\d{1,2}\s?[/.-]\s?\d{2,4}\b`, // 15/03/1990 · 15-03-90 · 15.03.1990
    String.raw`\b\d{4}\s?[/.-]\s?\d{1,2}\s?[/.-]\s?\d{1,2}\b`, // 1990-03-15
    String.raw`\b\d{1,2}\s+(?:de\s+)?(?:${MESES})\b\.?(?:\s*(?:de|del)?\s*\d{2,4}\b)?`, // 15 de marzo de 1990
    String.raw`\b(?:${MESES})\.?\s+\d{1,2}\b(?:\s*(?:de|del|,)?\s*\d{4}\b)?`, // marzo 15 de 1990
  ].join('|'),
  'giu',
);

// Nomenclatura de la ciudad del negocio y del resto del país: «Cra 7 # 45-12 apto 301»,
// «Calle 100 No. 15-20», «Av. 68 # 22 31 sur», «Mz 5 casa 3».
// la misma forma la usa `taparIdentificadores` (cerebro/seudonimiza.ts) para el [DIRECCION_n].
const VIA = 'calle|cll|cl|carrera|cra|kra|kr|cr|crr|avenida|av|ak|ac|transversal|tv|trans|diagonal|dg|diag|circular|cq|autopista';
const COMPLEMENTO = String.raw`(?:\s*,?\s*(?:apto|apartamento|apt|interior|int|torre|casa|bloque|piso|oficina|of|local)\.?\s*[\p{L}\d-]+)*`;
const DIRECCION = new RegExp(
  [
    String.raw`\b(?:${VIA})\.?\s*\d{1,3}\s*[a-z]?(?:\s*bis)?\s*[a-z]?(?:\s*(?:sur|norte|este|oeste))?\s*(?:#|n[oº°]\.?|num(?:ero)?\.?|n[uú]mero)?\s*\d{1,3}\s*[a-z]?\s*(?:-|\s)\s*\d{1,3}(?:\s*(?:sur|norte|este|oeste))?${COMPLEMENTO}`,
    String.raw`\b(?:mz|manzana)\.?\s*[\p{L}\d]+\s*(?:casa|lote|lt)\.?\s*\d+${COMPLEMENTO}`,
    // Cruces: «Calle 80 con carrera 30», «Av Boyacá con 80».
    String.raw`\b(?:${VIA})\.?\s+(?:\d{1,3}\s*[a-z]?|\p{Lu}\p{Ll}+)\s+con\s+(?:(?:${VIA})\.?\s*)?(?:\d{1,3}\s*[a-z]?|\p{Lu}\p{Ll}+)\b`,
  ].join('|'),
  'giu',
);
/** la forma de una dirección postal (la de arriba), para `taparIdentificadores`. Global: úsese con `replace`. */
export const DIRECCION_POSTAL: RegExp = DIRECCION;
// Lo que sigue a «vivo en», «mi dirección es» o «barrio», hasta el signo o el conector.
const FIN_DE_TRAMO = String.raw`(?=\s+(?:y|e|pero|quiero|me|para|porque|que|donde|de|en)\b|[.,;:!?\n]|$)`;
const DIRECCION_DICHA = new RegExp(
  String.raw`\b(vivo en|vivo por|vivo cerca (?:de|a|al)|resido en|mi direcci[oó]n(?:\s+es)?:?|direcci[oó]n:)\s+(?:(?:la|el)\s+)?[^.,;:!?\n]+?${FIN_DE_TRAMO}`,
  'giu',
);
const BARRIO = new RegExp(String.raw`\b(barrio|urbanizaci[oó]n|conjunto|vereda)\s+[^.,;:!?\n]+?${FIN_DE_TRAMO}`, 'giu');

// Documento con su nombre delante: «CC 1.000.000.001», «cédula: 52345678», «mi cc es 52 345 678».
const DOCUMENTO_CON_NOMBRE =
  /\b(c\.?\s?c\.?|c[eé]dula(?:\s+de\s+ciudadan[ií]a)?|documento(?:\s+de\s+identidad)?|t\.?\s?i\.?|pasaporte|nit)(\s*(?:es(?: el)?|n[oº°]\.?|n[uú]mero(?: es)?|#|:)?\s*)(\d[\d.\s-]{4,16}\d)/giu;
// Cédula con puntos de miles. Va antes del teléfono, que la tomaba por uno.
const DOCUMENTO_CON_PUNTOS = /(?<![\d.,])\d{1,3}(?:\.\d{3}){2,3}(?!\d|[.,]\d)/g;
// Teléfono: 7 o más dígitos con separadores opcionales y prefijo +.
const TELEFONO = /\+?\d[\d\s().-]{6,}\d/g;
// Documento: 6 a 10 dígitos seguidos (cédula); va después del teléfono.
const DOCUMENTO = /\b\d{6,10}\b/g;

/**
 * Partículas de un nombre compuesto («María de los Ángeles»). No identifican
 * a nadie y son palabras de cualquier frase: cambiarlas por [NOMBRE] rompía
 * el mensaje («¿Cuánto duran [NOMBRE] resultados?»).
 */
export const PARTICULAS: ReadonlySet<string> = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e', 'da', 'das', 'do', 'dos', 'di', 'van', 'von', 'san', 'santa']);
/**
 * Nombres o apellidos que también son palabras corrientes en un negocio
 * («luz pulsada», «piel clara», «caída del cabello», «¿cuánto cuesta?», «vale
 * la pena», «patas de gallo»). Solo se cambian si en el mensaje van con
 * mayúscula inicial. La lista es a mano: un apellido que sea otra palabra del
 * oficio y no esté aquí se seudonimiza también en minúsculas (se pierde la
 * palabra, no sale el dato).
 */
export const AMBIGUAS: ReadonlySet<string> = new Set([
  'luz', 'paz', 'sol', 'mar', 'rosa', 'rosas', 'flor', 'cruz', 'pilar', 'gloria', 'angeles', 'dolores', 'mercedes', 'rocio', 'alba',
  'angel', 'aurora', 'estrella', 'perla', 'nieves', 'blanca', 'blanco', 'clara', 'claro', 'victoria', 'esperanza', 'consuelo', 'amparo',
  'soledad', 'salud', 'luna', 'cielo', 'paloma', 'morena', 'moreno', 'rubio', 'rubia', 'delgado', 'castillo', 'flores', 'torres',
  'campos', 'campo', 'rios', 'rio', 'vega', 'franco', 'leal', 'bravo', 'leon', 'rey', 'reyes', 'prado', 'santos', 'rico', 'rica', 'bello', 'linda',
  'cabello', 'pelo', 'cara', 'grasa', 'marca', 'marcas', 'mancha', 'manchas', 'piel', 'labio', 'labios', 'boca', 'frente', 'nariz',
  'mano', 'manos', 'pecho', 'cuello', 'barba', 'vello', 'ceja', 'cejas', 'oreja', 'orejas', 'lunar',
  'pena', 'cuesta', 'calle', 'gallo', 'toro', 'lobo', 'cordero', 'palma', 'pino', 'roble', 'bueno', 'nieto', 'calvo', 'cano',
  'prieto', 'mora', 'sierra', 'arroyo', 'monte', 'montes', 'hermoso', 'hermosa', 'alegre', 'fuerte', 'grande', 'parra',
  // palabras corrientes de los perfiles de WhatsApp («Persona», «Tienda Laura»,
  // «Mamá», «La Mona»). En minúscula son la palabra de siempre («una persona del equipo», «mi mamá», «medicina
  // servicio»): sin el nombre del perfil para restaurarlas (ya no lo usa si no es fiable), se perdían.
  'persona', 'personas', 'cliente', 'clienta', 'cliente', 'clientes', 'contacto', 'familia', 'amor', 'belleza',
  'salon', 'spa', 'info', 'negocio', 'equipo', 'asesora', 'mama', 'mami', 'papa', 'papi', 'dios', 'gorda',
  'flaca', 'bebe', 'chica', 'ejemplo', 'prueba',
]);
/**
 * Palabras sueltas que se ven en el nombre de un perfil de WhatsApp o de un contacto («Daniela Ruiz QA», «Laura trabajo») y
 * no son parte del nombre de una persona.
 */
export const NO_SON_NOMBRE_EN_PERFIL: ReadonlySet<string> = new Set([
  'qa', 'final', 'test', 'tests', 'demo', 'ensayo', 'trabajo', 'oficina', 'personal', 'empresa', 'negocio', 'ventas', 'oficial',
  'celular', 'cel', 'movil', 'whatsapp', 'wa', 'business', 'work', 'nuevo', 'nueva', 'numero',
]);

/**
 * El nombre de un perfil de WhatsApp o de un contacto sin lo que no es el nombre: lo que va entre paréntesis, corchetes o
 * llaves («Daniela Ruiz (QA final)» → «Daniela Ruiz»), los emojis, cifras y signos, y las palabras sueltas de
 * NO_SON_NOMBRE_EN_PERFIL. Puede quedar vacío. Pura.
 */
export function nombreDePerfilLimpio(crudo: string): string {
  return crudo
    .normalize('NFC')
    .replace(/\([^)]*\)?|\[[^\]]*\]?|\{[^}]*\}?/g, ' ')
    .replace(/[^\p{L}\p{M}\s'’-]+/gu, ' ')
    .split(/\s+/)
    .filter((p) => p && !NO_SON_NOMBRE_EN_PERFIL.has(normalizar(p).replace(/[^a-z]/g, '')))
    .join(' ');
}

/** Palabras que nunca son parte del nombre que sigue a «soy», «me llamo», un saludo o un familiar. */
export const NO_NOMBRE: ReadonlySet<string> = new Set([
  'y', 'e', 'o', 'u', 'pero', 'tengo', 'tiene', 'naci', 'nacio', 'vivo', 'vive', 'mi', 'mis', 'con', 'quiero', 'quiere', 'queria',
  'quisiera', 'para', 'que', 'quien', 'porque', 'cc', 'cedula', 'documento', 'una', 'un', 'al', 'a', 'en', 'por', 'su', 'tu',
  'muy', 'mas', 'cliente', 'nueva', 'nuevo', 'cliente', 'clienta', 'interesada', 'interesado', 'mama', 'papa', 'madre', 'padre',
  'hija', 'hijo', 'esposa', 'esposo', 'amiga', 'amigo', 'gracias', 'hola', 'buenas', 'buenos', 'dias', 'tardes', 'noches',
  'bien', 'asi', 'aqui', 'yo', 'como', 'cuando', 'desde', 'hace', 'ya', 'no', 'si', 'es', 'esta', 'estoy', 'tambien', 'solo',
  'me', 'te', 'le', 'lo', 'les', 'nos', 'se', 'la', 'el', 'los', 'las', 'de', 'del', 'necesita', 'necesito', 'pregunta', 'sabe',
  'estudiante', 'hombre', 'mujer', 'menor', 'mayor', 'joven', 'adulta', 'adulto', 'colombiana', 'colombiano', 'extranjera',
  'extranjero', 'venezolana', 'venezolano', 'usuaria', 'usuario', 'alergica', 'alergico', 'diabetica', 'diabetico', 'hipertensa',
  'hipertenso', 'asmatica', 'asmatico', 'fumadora', 'fumador', 'feliz', 'profesional', 'profesional', 'dra', 'dr', 'senora', 'senor',
  'senorita', 'medica', 'medico', 'enfermera', 'enfermero', 'profesional', 'asistente', 'tia', 'tio', 'abuela', 'abuelo',
  'hermana', 'hermano', 'novia', 'novio', 'prima', 'primo', 'quiero', 'escribo', 'escribe', 'pregunto', 'consulto', 'info',
  // IA28 (informe del negocio: «Soy sorda» se tomó como el nombre «Sorda»): condiciones y rasgos.
  'sorda', 'sordo', 'sordomuda', 'sordomudo', 'ciega', 'ciego', 'muda', 'mudo', 'invidente', 'discapacitada', 'discapacitado',
  'embarazada', 'lactante', 'operada', 'operado', 'casada', 'casado', 'soltera', 'soltero', 'viuda', 'viudo', 'divorciada',
  'divorciado', 'mayorcita', 'jubilada', 'jubilado', 'pensionada', 'pensionado', 'nerviosa', 'nervioso', 'timida', 'timido',
]);
const COLA = String.raw`([\p{L}\p{M}'’-]+(?:\s+[\p{L}\p{M}'’-]+){0,5})`;
/**
 * Dónde suele ir un nombre de persona. `libre`: vale también en minúsculas
 * («soy laura gómez»); si no, solo con mayúscula inicial (tras un saludo o en
 * una firma, «Buenas, Laura»). `propio`: es el del cliente y sirve para
 * saludarla (solo «me llamo» y «mi nombre es»; «soy» puede no ser un nombre).
 */
const CONTEXTOS_NOMBRE: { patron: RegExp; libre: boolean; propio: boolean; minimo?: number; soy?: true }[] = [
  { patron: new RegExp(String.raw`\b(me llamo|mi nombre es|mi nombre:|te habla|le habla|les habla|te escribe|les escribe)(\s+)` + COLA, 'giu'), libre: true, propio: true },
  //: el nombre que da al agendar, también en minúsculas.
  {
    patron: new RegExp(String.raw`\b(a nombre de|la cita es para|la cita para|la asesor[ií]a es para|la asesor[ií]a para|nombre completo:?|nombre\s*:)(\s*)` + COLA, 'giu'),
    libre: true,
    propio: false,
  },
  // «es para camila rodríguez», «para andrea gómez el sábado»: con dos palabras de nombre o más
  // («es para bajar de peso» o «para mañana» no lo son).
  {
    patron: new RegExp(String.raw`(\b(?:es|ser[ií]a|ser[aá]) para|(?:^|[.!?¡¿\n,;])\s*para)(\s+)` + COLA, 'giu'),
    libre: true,
    propio: false,
    minimo: 2,
  },
  { patron: new RegExp(String.raw`\b(soy)(\s+)` + COLA, 'giu'), libre: true, propio: false, soy: true },
  {
    patron: new RegExp(String.raw`((?:^|[.!?¡¿\n])\s*(?:hola|buenas|buen d[ií]a|buenos d[ií]as|buenas tardes|buenas noches)[,!.]*)(\s+)` + COLA, 'giu'),
    libre: false,
    propio: false,
  },
  { patron: new RegExp(String.raw`(\b(?:att|atte|atentamente|cordialmente|saludos|bendiciones)\b\.?:?,?)(\s*)` + COLA, 'giu'), libre: false, propio: false },
  {
    patron: new RegExp(
      String.raw`(\b(?:mi|para mi|de mi|a mi) (?:hija|hijo|mam[aá]|madre|pap[aá]|padre|esposa|esposo|novia|novio|hermana|hermano|amiga|amigo|t[ií]a|t[ií]o|abuela|abuelo|prima|primo|sobrina|sobrino|pareja|cu[nñ]ada|cu[nñ]ado|suegra|suegro|nieta|nieto|vecina|vecino|jefa|jefe|compa[nñ]era|compa[nñ]ero))(\s+)` +
        COLA,
      'giu',
    ),
    libre: true,
    propio: false,
  },
];

/**
 * R3 (F-21 de -r1/flujo.md): una cifra de DINERO («$1.500.000», «1.500.000 pesos», «$ 450000»,
 * «800 mil pesos») no es un dato del cliente: es un valor o un presupuesto. Antes pasaba a [DOCUMENTO] (la cédula con
 * puntos) o a [TELEFONO] y el modelo no sabía de qué valor hablaba. Solo con el signo «$» delante o «pesos»/«COP» detrás:
 * un número suelto con puntos sigue siendo un documento.
 */
const MONTO = /\$\s?\d{1,3}(?:[.,'’]\d{3})+(?:,\d{1,2})?(?!\d)|\$\s?\d{4,9}(?![\d.,]\d)|\b\d{1,3}(?:[.,'’]\d{3})+\s?(?:pesos|cop)\b|\b\d{4,9}\s?(?:pesos|cop)\b|\b\d{1,4}\s?mil\s?(?:pesos|cop)\b/giu;
/** Marca interna (caracteres de uso privado) con que se aparta un monto mientras se seudonimiza; ningún patrón la toca. */
const INICIO_APARTADO = String.fromCharCode(0xe000);
const FIN_APARTADO = String.fromCharCode(0xe001);
const APARTADO = new RegExp(`${INICIO_APARTADO}(\\d+)${FIN_APARTADO}`, 'g');

/** R3 (F-21): las fechas de la agenda («martes 17 de noviembre») van tras el día de la semana; una de nacimiento, no. */
const DIA_DE_LA_SEMANA_ANTES = /(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo),?\s*(?:el\s+)?$/;
const CONTEXTO_DE_NACIMIENTO = /\bnac[ií]|\bnacimiento\b|\bcumple|\bcumplo\b|\bedad\b/;
/**
 * R4: lo que dice que el número que sigue es suyo (documento o teléfono): entonces no es un monto, aunque
 * lleve «$» o «pesos», y se tapa como siempre.
 */
const ANTES_DE_UN_NUMERO_PERSONAL =
  /(?:\bc\.?\s?c\.?|\bcedula(?: de ciudadania)?|\bdocumento(?: de identidad)?|\bt\.\s?i\.?|\btarjeta de identidad|\bpasaporte|\bnit|\bcelular|\bcel|\btelefono|\btel|\bwhatsapp|\bmovil|\bnumero)\s*(?:es(?: el)?|n[oº°]\.?|#|:)?\s*$/;
const FECHA_SIN_ANIO = new RegExp(String.raw`^(?:\d{1,2}\s+(?:de\s+)?(?:${MESES})\.?|(?:${MESES})\.?\s+\d{1,2})$`, 'iu');

/**
 * R3-I (H-G de -r4/verificador-r4b.md): un pasaporte (o un PPT) alfanumérico junto a su nombre
 * («pasaporte C01X00T47», «passport AB123456», «PA X1234567», «PPT 1234567»). El número tiene que llevar al menos una
 * cifra: «pasaporte venezolano» no es un dato. «PA» y «PPT» solo en mayúsculas («pa que» es «para que»).
 */
const NUMERO_ALFANUMERICO = String.raw`([A-Za-z0-9][A-Za-z0-9-]{3,18}[A-Za-z0-9])(?![\p{L}\p{N}])`;
const PASAPORTE = new RegExp(
  String.raw`\b(pasaporte|passport)(\s*(?:(?:es|is)(?:\s+el)?|n[oº°]\.?|n[uú]mero(?:\s+es)?|number|#|:)?\s*)` + NUMERO_ALFANUMERICO,
  'giu',
);
const PA_PPT = new RegExp(String.raw`(?<![\p{L}\p{N}])(P\.?\s?A\.?|PPT|[Pp]pt)(\s*(?:n[oº°]\.?|#|:)?\s*)` + NUMERO_ALFANUMERICO, 'gu');
/**
 * R3-I (H-G): la edad que ella dice, en cifras o en letras: «tengo 30», «tengo 30 años», «tengo treinta y dos años», «mi
 * edad es 30», «cumplí 30», «30 años de edad», «I'm 30», «30 years old». No «tengo 3 años con estas manchas» (cuánto
 * lleva), «tengo 2 preguntas», «hace 30 años» ni «dura 2 años»: solo con su verbo o su contexto de edad.
 */
const EDAD_EN_LETRAS = String.raw`(?:diez|once|doce|trece|catorce|quince|dieci(?:s[eé]is|siete|ocho|nueve)|veinte|veinti(?:uno|una|d[oó]s|tr[eé]s|cuatro|cinco|s[eé]is|siete|ocho|nueve)|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa)(?:\s+y\s+(?:uno|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve))?`;
const ANIOS_QUE_NO_SON_DURACION = String.raw`\s*(?:a[nñ]os|a[nñ]itos|years?(?:\s+old)?)(?!\s+(?:con|de(?!\s+edad)|que|sin|en|usando|haciendo|sufriendo|esperando|tratando|luchando|asi|así|ya)(?![\p{L}]))`;
const EDAD_DICHA = new RegExp(
  String.raw`(\b(?:tengo|cumplo|cumpl[ií]|cumplir[eé]|mi\s+edad(?:\s+es)?|edad\s*:|i'?m|i\s+am)\s*)(\d{1,3}|${EDAD_EN_LETRAS})(?![\p{L}\p{N}])(?=${ANIOS_QUE_NO_SON_DURACION}|\s*(?:[.,;:!?\n)]|$)|\s+(?:y|and|pero|but|cc|c\.c|pasaporte|passport|nac[ií])(?![\p{L}]))`,
  'giu',
);
const EDAD_CON_CONTEXTO = new RegExp(String.raw`(?<![\d.,$])()(\d{1,3}|${EDAD_EN_LETRAS})(?=\s+(?:a[nñ]os|years?)\s+(?:de\s+edad|old)\b)`, 'giu');
/**
 * R3-I (H-G): una fecha de nacimiento parcial (el mes, el año, el mes y el año) junto a «nací», «nacimiento», «born» o
 * «cumpleaños»: «nací en marzo de 1990», «naci en 1990», «born in March 1990», «nacimiento 03/1990». La completa ya la
 * tapa `FECHA`. Una fecha de la agenda («el martes 17») no lleva esas palabras.
 */
const MESES_EN = 'january|february|march|april|may|june|july|august|september|october|november|december';
const NACIMIENTO_PARCIAL = new RegExp(
  String.raw`(\b(?:nac[ií]|naci[oó]|nacid[oa]|nacimiento|born|birth(?:day|date)?|cumplea[nñ]os)(?![\p{L}])[^.!?\n\d\[]{0,30}?)((?:${MESES}|${MESES_EN})(?![\p{L}])\.?(?:\s*(?:de|del|of|,)?\s*(?:19|20)\d{2}(?!\d))?|(?:19|20)\d{2}(?!\d)|\d{1,2}\s?[/.-]\s?(?:19|20)\d{2}(?!\d))`,
  'giu',
);

/** R3-I (H-G): el documento que validó la agenda, donde aparezca (con o sin puntos, espacios o guiones). Pura. */
export function sinElDocumento(texto: string, documento: string | readonly (string | null | undefined)[] | null | undefined): string {
  const documentos = typeof documento === 'string' ? [documento] : (documento ?? []);
  return documentos.reduce<string>((salida, d) => {
    const limpio = (d ?? '').replace(/[^\p{L}\p{N}]/gu, '');
    if (limpio.length < 5) return salida;
    const patron = new RegExp(`(?<![\\p{L}\\p{N}])${[...limpio].join('[\\s.-]?')}(?![\\p{L}\\p{N}])`, 'giu');
    return salida.replace(patron, '[DOCUMENTO]');
  }, texto);
}

/**
 * R4 (pendiente heredado): la edad del cliente en un texto («con tus 34 años» → «con tus [EDAD]
 * años»), solo si se conoce su valor. No toca «hace 34 años», «durante/por/hasta 34 años», ni «34 años de
 * experiencia/trayectoria» (del negocio), ni otra cifra (la duración de un servicio). R3-I: vive aquí (antes en
 * agente-llm.ts) para que `seudonimizar` también tape la edad validada. Pura.
 */
export function sinLaEdad(texto: string, edad: number | null | undefined): string {
  if (typeof edad !== 'number' || !Number.isInteger(edad) || edad <= 0) return texto;
  const patron = new RegExp(String.raw`(?<!\d)${edad}(\s+)(años|anos|añitos)\b(?!\s+de\s+(?:experiencia|trayectoria|historia|funcionamiento))`, 'giu');
  return texto.replace(patron, (todo, espacio: string, palabra: string, desde: number, entero: string) => {
    const antes = normalizar(entero.slice(Math.max(0, desde - 25), desde));
    if (/\b(?:hace|desde hace|durante|por|hasta|mas de|menos de|cada|dura|duran|en)\s*$/.test(antes)) return todo;
    return `[EDAD]${espacio}${palabra}`;
  });
}

/** R3-I (H-G): la edad que ella dice (`EDAD_DICHA`, `EDAD_CON_CONTEXTO`) pasa a [EDAD]; en cifras, solo de 1 a 120. */
function sinLaEdadDicha(texto: string): string {
  const tapar = (todo: string, antes: string, numero: string) => (/^\d+$/.test(numero) && (Number(numero) < 1 || Number(numero) > 120) ? todo : `${antes}[EDAD]`);
  return texto.replace(EDAD_DICHA, tapar).replace(EDAD_CON_CONTEXTO, tapar);
}

export interface OpcionesSeudonimizar {
  /**
   * R3 (F-21): el mensaje del cliente en el turno: una fecha sin año justo tras un día de la semana («el martes 17 de
   * noviembre», como la ofrece la agenda) se deja en claro, salvo que hable de su nacimiento o su cumpleaños. Sin esto
   * (lo importado de Chatwoot, la voz), toda fecha pasa a [FECHA] como siempre.
   */
  fechasDeAgenda?: boolean;
  /** R3-I (H-G): el número de documento que validó la agenda; donde aparezca, [DOCUMENTO]. */
  documento?: string | readonly (string | null | undefined)[] | null;
  /** R3-I (H-G): la edad que validó la agenda; «<edad> años» (sin «hace», «dura»…), [EDAD]. */
  edad?: number | null;
  /**
   * R7 (H-R7-2, conversaciones C03, C05, C28 y N11: «¡Listo, Prueba!», el nombre del contacto de Chatwoot, en vez del que
   * ella dio): con esta opción, [NOMBRE] se restaura SOLO con este nombre (el de pila que ella registró, o el de una
   * cliente del CRM) o, si es `null`, con el que dijo en el mensaje («me llamo…»); nunca con el primero de `nombres`, que
   * puede ser el perfil de WhatsApp (un apodo, «Mamá de Juan»). Sin la opción, como siempre.
   */
  nombreParaRestaurar?: string | null;
  /**
   * (en producción la nota decía «protocolo del agente, para [NOMBRE]»): en una
   * nota privada para el equipo los nombres de personas (el cliente, el responsable de un protocolo) se quedan reales;
   * se tapa lo demás (el documento, la fecha de nacimiento, un teléfono…). Solo para notas: `notaParaElEquipo`.
   */
  conservarNombres?: boolean;
}

export function seudonimizar(texto: string, nombres: (string | null | undefined)[], opciones: OpcionesSeudonimizar = {}): Seudonimizado {
  const mapa: Record<string, string> = {};
  const marcar = (marcador: string) => (original: string) => ((mapa[marcador] = original), marcador);
  // R3 (F-21): los montos se apartan antes de todo (ni documento, ni teléfono, ni la red de seguridad) y vuelven al final.
  const montos: string[] = [];
  // R4 (H11): no tras «cédula», «cc», «celular»… («mi cedula 1.000.000.001 pesos» es su documento, aunque diga «pesos»).
  let salida = texto
    .normalize('NFC')
    .replace(MONTO, (m: string, desde: number, entero: string) =>
      ANTES_DE_UN_NUMERO_PERSONAL.test(normalizar(entero.slice(Math.max(0, desde - 30), desde))) ? m : `${INICIO_APARTADO}${montos.push(m) - 1}${FIN_APARTADO}`,
    );
  salida = salida.replace(CORREO, marcar('[CORREO]')).replace(CORREO_DISFRAZADO, marcar('[CORREO]'));
  // R3-I (H-G): el documento validado, un pasaporte alfanumérico y la edad que dice, antes que las fechas y los números.
  salida = sinElDocumento(salida, opciones.documento);
  const marcarDocumento = (todo: string, nombre: string, separador: string, numero: string) =>
    /\d/.test(numero) && numero.replace(/[^\p{L}\p{N}]/gu, '').length >= 5 ? ((mapa['[DOCUMENTO]'] = numero), `${nombre}${separador}[DOCUMENTO]`) : todo;
  salida = salida.replace(PASAPORTE, marcarDocumento).replace(PA_PPT, marcarDocumento);
  salida = sinLaEdadDicha(sinLaEdad(salida, opciones.edad));
  salida = salida.replace(FECHA, (m: string, desde: number, entero: string) => {
    if (opciones.fechasDeAgenda && FECHA_SIN_ANIO.test(m.trim())) {
      const antes = normalizar(entero.slice(Math.max(0, desde - 40), desde));
      // R4 (H11): tampoco si lo que sigue habla de su nacimiento («el martes 17 de noviembre, mi fecha de nacimiento»).
      // Solo lo que sigue hasta el próximo dato (una cifra) o el fin de la frase.
      const despues = normalizar(entero.slice(desde + m.length, desde + m.length + 40)).split(/[\d.;!?\n]/)[0] ?? '';
      if (DIA_DE_LA_SEMANA_ANTES.test(antes) && !CONTEXTO_DE_NACIMIENTO.test(antes) && !CONTEXTO_DE_NACIMIENTO.test(despues)) return m;
    }
    mapa['[FECHA]'] = m;
    return '[FECHA]';
  });
  // R3-I (H-G): el mes o el año de su nacimiento («nací en marzo de 1990»).
  salida = salida.replace(NACIMIENTO_PARCIAL, (_todo, antes: string, fecha: string) => ((mapa['[FECHA]'] = fecha), `${antes}[FECHA]`));
  salida = salida.replace(DIRECCION, marcar('[DIRECCION]'));
  salida = salida.replace(DIRECCION_DICHA, (tramo, inicio: string) => ((mapa['[DIRECCION]'] = tramo), `${inicio} [DIRECCION]`));
  salida = salida.replace(BARRIO, (tramo, inicio: string) => ((mapa['[DIRECCION]'] = tramo), `${inicio} [DIRECCION]`));
  salida = salida.replace(DOCUMENTO_CON_NOMBRE, (todo, nombre: string, separador: string, numero: string) =>
    numero.replace(/\D/g, '').length >= 5 ? ((mapa['[DOCUMENTO]'] = numero), `${nombre}${separador}[DOCUMENTO]`) : todo,
  );
  salida = salida.replace(DOCUMENTO_CON_PUNTOS, marcar('[DOCUMENTO]'));
  salida = salida.replace(TELEFONO, (m) => (m.replace(/\D/g, '').length >= 7 ? ((mapa['[TELEFONO]'] = m), '[TELEFONO]') : m));
  salida = salida.replace(DOCUMENTO, marcar('[DOCUMENTO]'));

  // Nombres de personas por su contexto: el que la persona se da, el de un
  // saludo o una firma, el de un familiar. Lo sepa o no el CRM.
  let presentado: string | null = null;
  // Una nota para el equipo (`conservarNombres`): los nombres se quedan como están.
  if (!opciones.conservarNombres) for (const { patron, libre, propio, minimo = 1 } of CONTEXTOS_NOMBRE) {
    salida = salida.replace(patron, (todo, antes: string, espacio: string, siguiente: string) => {
      const partes = siguiente.split(/(\s+)/); // palabras y separadores, alternados
      let fin = 0; // índice (en `partes`) tras la última palabra del nombre
      for (let i = 0; i < partes.length; i += 2) {
        const palabra = partes[i] ?? '';
        const n = normalizar(palabra);
        if (PARTICULAS.has(n)) {
          // Solo dentro del nombre y seguidas de otra parte del nombre: «Ana de
          // la Cruz» sí, «soy de la ciudad del negocio» y «Laura y quiero…» no.
          let j = i + 2;
          while (PARTICULAS.has(normalizar(partes[j] ?? ''))) j += 2;
          if (fin > 0 && esNombre(partes[j], libre)) continue;
          break;
        }
        if (!esNombre(palabra, libre)) break;
        fin = i + 1;
      }
      if (fin === 0) return todo;
      const palabrasNombre = partes.slice(0, fin).filter((p, k) => k % 2 === 0 && !PARTICULAS.has(normalizar(p))).length;
      if (palabrasNombre < minimo) return todo;
      // R3 (F-21): «es para Plan completo», «hola, Plan especial…»: un servicio del negocio no es un nombre. Nunca
      // tras «me llamo» o «mi nombre es» (`propio`): ahí manda lo que ella dice que es su nombre.
      if (!propio && esDelCatalogo(partes.slice(0, fin).join(''))) return todo;
      if (propio && !presentado) presentado = capitalizar(partes[0] ?? '');
      return `${antes}${espacio}[NOMBRE]${partes.slice(fin).join('')}`;
    });
  }

  // Nombre conocido: cada palabra de 3 o más letras, sin importar tildes ni
  // mayúsculas, en los dos sentidos («María» en el CRM y «maria» en el
  // mensaje, o al revés). Se compara palabra a palabra ya normalizada; NFC
  // primero para que una tilde escrita como carácter combinado no parta la
  // palabra en dos.
  const validos = nombres.filter((n): n is string => !!n && n.trim().length > 0);
  const objetivos = new Set(
    validos
      // Partido por lo que no es letra: «Ana-María» son dos palabras, como en el mensaje.
      .flatMap((n) => n.normalize('NFC').split(/[^\p{L}\p{M}]+/u))
      .filter((p) => p.length >= 3)
      .map(normalizar)
      .filter((p) => !PARTICULAS.has(p)),
  );
  const conocido = validos[0]?.trim().split(/\s+/)[0] ?? null;
  if (objetivos.size && !opciones.conservarNombres) {
    salida = salida.replace(/[\p{L}\p{M}]+/gu, (palabra) => {
      const n = normalizar(palabra);
      if (!objetivos.has(n)) return palabra;
      if (AMBIGUAS.has(n) && !/^\p{Lu}/u.test(palabra)) return palabra;
      return '[NOMBRE]';
    });
    // R4: una palabra ambigua de su nombre en minúscula («rosa», «rico») junto a otra parte de su nombre
    // ya no es la palabra corriente: «rosa rico cc …» o «laura rico, …» salían en claro (o «[NOMBRE] rico»). Sola («agua de
    // rosa») sigue siendo la palabra.
    const ambiguaSuya = (p: string) => objetivos.has(normalizar(p)) && AMBIGUAS.has(normalizar(p));
    for (let antes = ''; antes !== salida; ) {
      antes = salida;
      salida = salida
        .replace(/\[NOMBRE\]([ \t]+)([\p{L}\p{M}]+)/gu, (todo, esp: string, p: string) => (ambiguaSuya(p) ? `[NOMBRE]${esp}[NOMBRE]` : todo))
        .replace(/([\p{L}\p{M}]+)([ \t]+)\[NOMBRE\]/gu, (todo, p: string, esp: string) => (ambiguaSuya(p) ? `[NOMBRE]${esp}[NOMBRE]` : todo))
        .replace(/([\p{L}\p{M}]+)([ \t]+)([\p{L}\p{M}]+)/gu, (todo, a: string, esp: string, b: string) => (ambiguaSuya(a) && ambiguaSuya(b) ? `[NOMBRE]${esp}[NOMBRE]` : todo));
    }
  }
  // «[NOMBRE] [NOMBRE]» o «[NOMBRE] de los [NOMBRE]» es una sola persona.
  salida = salida.replace(/\[NOMBRE\](?:[ \t]+(?:(?:de|del|la|las|los|y|san)[ \t]+)*\[NOMBRE\])+/giu, '[NOMBRE]');
  // Para restaurar: el nombre de pila del CRM o del perfil si lo hay; si no,
  // el que la persona dijo con «me llamo» o «mi nombre es» (tras «soy» puede
  // no ser un nombre, y entonces el saludo va sin nombre).
  const pila = opciones.nombreParaRestaurar?.trim().split(/\s+/)[0];
  const dado = pila ? capitalizar(pila) : null;
  const restaurable = 'nombreParaRestaurar' in opciones ? (dado ?? presentado) : ((objetivos.size ? conocido : null) ?? presentado);
  if (restaurable) mapa['[NOMBRE]'] = restaurable;
  return { texto: redDeSeguridad(salida, mapa, !opciones.conservarNombres).replace(APARTADO, (_m, i: string) => montos[Number(i)] ?? ''), mapa };
}

/**
 * R3: los nombres de lo que hace (o no hace) el negocio, como listas de palabras normalizadas sin
 * partículas: el manual, los sinónimos de la base (`ALIAS`), las fichas y «otros servicios» de la base, lo que se
 * ofrece si preguntan por algo que no se hace («Plan completo», «PLAN_PLUS») y el catálogo de servicios de la web
 * («Plan especial en plan base»). Son datos del NEGOCIO: nunca el nombre de un cliente. Se carga una vez.
 */
let frasesDelCatalogo: string[][] | null = null;
function leerJson(archivo: string): unknown {
  const candidatas = [join(process.cwd(), 'conocimiento', archivo), join(__dirname, '..', '..', 'conocimiento', archivo), join(__dirname, '..', '..', '..', '..', 'conocimiento', archivo)];
  const ruta = candidatas.find((r) => existsSync(r));
  if (!ruta) return null;
  try {
    return JSON.parse(readFileSync(ruta, 'utf8')) as unknown;
  } catch {
    return null;
  }
}
const palabrasDe = (t: string): string[] => normalizar(t).split(/[^a-z0-9ñ]+/).filter((w) => w && !PARTICULAS.has(w));
function catalogo(): string[][] {
  if (frasesDelCatalogo) return frasesDelCatalogo;
  const nombres = new Set<string>(nombresDelManual());
  for (const [nombre, sinonimos] of Object.entries(ALIAS)) {
    nombres.add(nombre);
    for (const s of sinonimos) nombres.add(s.replace(/\*$/, ''));
  }
  const base = leerJson('base-conocimiento.json') as {
    servicios?: { nombre?: string }[];
    otros_servicios?: { nombre?: string }[];
    si_preguntan_por_ofrecer?: { pregunta?: string; ofrecer?: string }[];
  } | null;
  for (const p of [...(base?.servicios ?? []), ...(base?.otros_servicios ?? [])]) if (p.nombre) nombres.add(p.nombre);
  for (const o of base?.si_preguntan_por_ofrecer ?? []) {
    if (o.pregunta) nombres.add(o.pregunta);
    // «Plan corporal, epsilonex o deltacel»: cada uno por su lado.
    for (const parte of (o.ofrecer ?? '').split(/,|\(|\)|\s+(?:y|o)\s+/)) if (parte.trim()) nombres.add(parte.trim());
  }
  const web = leerJson('tratamientos.json') as { tratamientos?: { nombre?: string; sinonimos?: string[] }[] } | null;
  for (const t of web?.tratamientos ?? []) {
    if (t.nombre) nombres.add(t.nombre);
    for (const s of t.sinonimos ?? []) nombres.add(s);
  }
  frasesDelCatalogo = [...nombres].map(palabrasDe).filter((ws) => ws.length > 0);
  return frasesDelCatalogo;
}

/**
 * R3 (F-21): ¿es esta frase («Plan completo», «Plan especial») un servicio del catálogo del negocio? Sus palabras
 * (sin partículas) tienen que ir SEGUIDAS dentro de un nombre del catálogo, y si es una sola palabra, ser el nombre entero
 * («betacal»): «Laura Rico» o «Camila Torres» no lo son aunque «rico» esté en «Plan especial en plan base». Pura.
 */
export function esDelCatalogo(frase: string): boolean {
  const ws = palabrasDe(frase);
  if (!ws.length) return false;
  return catalogo().some((c) => {
    if (ws.length === 1) return c.length === 1 && c[0] === ws[0];
    for (let i = 0; i + ws.length <= c.length; i++) if (ws.every((w, k) => c[i + k] === w)) return true;
    return false;
  });
}

/**
 * IA28 («quitar la ocultación»; el modelo ve todos los mensajes, solo con los identificadores
 * cambiados por marcas): la red de seguridad que antes era la ocultación, por si lo de arriba no reconoce un dato. Tras
 * seudonimizar, toda secuencia de 7 o más dígitos (con espacios, puntos, comas o guiones sueltos en medio) que quede se
 * cambia por [NUMERO]; un correo que quede, por [CORREO]; un enlace con datos (una consulta «?…=…» o una «@»), por [URL].
 * Los marcadores no se restauran (solo [NOMBRE]). Pura.
 */
const NUMERO_LARGO = /\d(?:[ .,\-]?\d){6,}/g;
const CORREO_QUE_QUEDA = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const ENLACE_CON_DATOS = /\b(?:https?:\/\/|www\.)[^\s]*(?:[?&][^\s=]+=|@)[^\s]*/gi;
export function redDeSeguridad(texto: string, mapa: Record<string, string> = {}, conNombres = true): string {
  const tapado = texto
    .replace(ENLACE_CON_DATOS, (m) => ((mapa['[URL]'] = m), '[URL]'))
    .replace(CORREO_QUE_QUEDA, (m) => ((mapa['[CORREO]'] = m), '[CORREO]'))
    .replace(NUMERO_LARGO, (m) => ((mapa['[NUMERO]'] = m), '[NUMERO]'));
  return conNombres ? nombresCompletos(tapado, mapa) : tapado;
}

/**
 * IA28 (sin la agenda por código, «Camila Rodríguez, el sábado» llegaba al modelo en claro): dos o más palabras
 * seguidas con mayúscula inicial son un nombre completo y pasan a [NOMBRE], salvo lo que no es una persona: el negocio,
 * lugares, días, meses, saludos y los servicios del manual. Si ya hay un [NOMBRE] conocido, no se pisa su mapa.
 */
const NOMBRE_COMPLETO = /\b\p{Lu}[\p{Ll}áéíóúñü]+(?:\s+(?:de(?:\s+la)?|del|y)?\s*\p{Lu}[\p{Ll}áéíóúñü]+)+\b/gu;
const NO_SON_PERSONAS = [
  'ejemplo', 'negocio', 'colombia', 'medellin', 'cali', 'cl', 'calle', 'carrera',
  'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo',
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
  'hola', 'buenas', 'buenos', 'tardes', 'noches', 'dias', 'gracias', 'dra', 'profesional', 'profesional', 'whatsapp', 'instagram', 'facebook',
];
let terminosNegocio: Set<string> | null = null;
function noEsPersona(frase: string): boolean {
  const terminos = (terminosNegocio ??= new Set(nombresDelManual().map((t) => normalizar(t))));
  const n = normalizar(frase);
  if (terminos.has(n)) return true;
  // R3 (F-21): «Plan especial», «Plan completo»: del catálogo del negocio (no solo del manual).
  if (esDelCatalogo(frase)) return true;
  const palabras = n.split(/\s+/).filter((w) => !['de', 'la', 'del', 'y'].includes(w));
  return palabras.every((w) => NO_SON_PERSONAS.includes(w) || [...terminos].some((t) => t.split(/\s+/).includes(w)));
}
/** Solo cuando da datos para agendar (un día o una hora): fuera de eso, las mayúsculas suelen ser productos o marcas. */
const DATO_DE_AGENDA = /\b(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo|hoy|manana|tarde|a las \d|\d{1,2}(?::\d{2})?\s*(?:am|pm|a\. ?m|p\. ?m))\b/;
const NO_EMPIEZA_NOMBRE = new Set(['quiero', 'me', 'mi', 'vi', 'tengo', 'hola', 'buenas', 'buenos', 'para', 'el', 'la', 'los', 'las', 'soy', 'es', 'se', 'si', 'yo', 'una', 'un', 'en', 'con', 'por', 'que', 'como']);
/**
 * R3-I (H-G): o junto a un dato suyo ya tapado (un documento, su edad, una fecha, un teléfono, un correo o un número):
 * «Sofía Müller pasaporte C01X00T47 tengo 30» llegaba con el nombre en claro (no tiene contexto de nombre ni de agenda).
 */
const DATO_TAPADO = /\[(?:DOCUMENTO|EDAD|FECHA|TELEFONO|CORREO|NUMERO)\]/;
function nombresCompletos(texto: string, mapa: Record<string, string>): string {
  if (!DATO_DE_AGENDA.test(normalizar(texto)) && !DATO_TAPADO.test(texto)) return texto;
  return texto.replace(NOMBRE_COMPLETO, (m) => {
    if (NO_EMPIEZA_NOMBRE.has(normalizar(m.split(/\s+/)[0] ?? ''))) return m;
    if (noEsPersona(m)) return m;
    if (!mapa['[NOMBRE]']) mapa['[NOMBRE]'] = m;
    return '[NOMBRE]';
  });
}

/**
 * los nombres de persona que el texto da por su CONTEXTO («me llamo…», «a nombre de…», «mi hija…»,
 * un saludo o una firma), con las mismas reglas que `seudonimizar`, pero devueltos (no cambiados): el cerebro los numera
 * ([NOMBRE_n], `src/cerebro/seudonimiza.ts`). Diferencia: tras «soy» solo cuenta con mayúscula inicial («soy alta» no es un
 * nombre; «soy Rosa», sí). Nunca un servicio del catálogo (salvo tras «me llamo» o «mi nombre es»). Pura.
 */
export function nombresPorContexto(texto: string): string[] {
  const salida: string[] = [];
  const t = texto.normalize('NFC');
  for (const { patron, libre: libreDelContexto, propio, minimo = 1, soy } of CONTEXTOS_NOMBRE) {
    const libre = libreDelContexto && !soy;
    // Uno por uno y desde justo después del contexto: «soy alta y soy Paz» tiene dos (la cola del primero no se come el segundo).
    const re = new RegExp(patron.source, patron.flags);
    for (let m = re.exec(t); m; m = re.exec(t)) {
      re.lastIndex = m.index + Math.max(1, (m[1] ?? '').length);
      const siguiente = m[3] ?? '';
      const partes = siguiente.split(/(\s+)/);
      let fin = 0;
      for (let i = 0; i < partes.length; i += 2) {
        const n = normalizar(partes[i] ?? '');
        if (PARTICULAS.has(n)) {
          let j = i + 2;
          while (PARTICULAS.has(normalizar(partes[j] ?? ''))) j += 2;
          if (fin > 0 && esNombre(partes[j], libre)) continue;
          break;
        }
        if (!esNombre(partes[i], libre)) break;
        fin = i + 1;
      }
      if (fin === 0) continue;
      const frase = partes.slice(0, fin).join('');
      if (frase.split(/\s+/).filter((p) => !PARTICULAS.has(normalizar(p))).length < minimo) continue;
      if (!propio && esDelCatalogo(frase)) continue;
      salida.push(frase);
    }
  }
  return salida;
}

/**
 * dos o más palabras seguidas con mayúscula inicial que no son el negocio, un lugar, un día, un saludo ni un
 * servicio (`NOMBRE_COMPLETO`, `noEsPersona`). Quien llama decide cuándo valen (junto a un documento o una edad). Pura.
 */
export function nombresCompletosEn(texto: string): string[] {
  return [...texto.normalize('NFC').matchAll(NOMBRE_COMPLETO)].map((m) => m[0]).filter((m) => !NO_EMPIEZA_NOMBRE.has(normalizar(m.split(/\s+/)[0] ?? '')) && !noEsPersona(m));
}

/**
 * días, franjas, servicios y verbos que siguen a «para» o a
 * un nombre al agendar («a nombre de Ana el sábado temprano»): no son parte
 * del nombre (el modelo los necesita y no identifican a nadie).
 */
export const COMUNES: ReadonlySet<string> = new Set([
  'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'sabados', 'domingo', 'manana', 'mananas', 'tarde', 'tardes',
  'noche', 'temprano', 'mediodia', 'semana', 'hoy', 'pasado', 'proximo', 'proxima', 'siguiente', 'cita', 'citas', 'asesoria',
  'plan', 'premium', 'avanzado', 'relleno', 'rellenos', 'labios', 'limpieza', 'mensual', 'cuidado', 'integral', 'especial', 'completo', 'trimestral', 'base', 'total',
  'servicio', 'tratamiento', 'consulta', 'agendar', 'bajar', 'quitar', 'quitarme', 'mejorar', 'eliminar', 'reducir', 'tratar',
  'rellenar', 'aclarar', 'levantar', 'hacer', 'hacerme', 'saber', 'ver', 'manchas', 'acne', 'cicatrices',
  'todo', 'toda', 'todos', 'ti', 'usted', 'ustedes', 'ella', 'ellas', 'ellos', 'hombre', 'hombres', 'mujer', 'mujeres', 'eso', 'esto',
  'esa', 'ese', 'este', 'esta', 'cuando', 'cuanto', 'cual', 'donde', 'mi', 'mis', 'piel', 'grasa', 'cara', 'rostro', 'cuerpo',
  'abdomen', 'nariz', 'frente', 'ojos', 'cabello', 'pelo', 'cuello', 'manos', 'piernas', 'senos', 'gluteos', 'adolescentes',
  'jovenes', 'mayores', 'ninos', 'ninas', 'embarazadas', 'sensible', 'seca', 'mixta',
]);

/**
 * R19 (batería, conversación 16: «ni con mi mama acompañandome» tapó «acompañandome» como el nombre de la mamá y
 * el agente escribió «tu mamá Acompañandome acompañándote»; también «mi mamá viene conmigo»): tras «mi mamá», «soy» o «a
 * nombre de», una palabra EN MINÚSCULAS que es un gerundio o un verbo corriente no es un nombre. Con mayúscula se sigue
 * tomando como nombre. Los nombres que terminan como un gerundio («fernando», «armando») siguen contando.
 */
const GERUNDIO = /(?:ando|iendo|yendo)(?:me|te|se|la|lo|le|nos|las|los|les)?$/;
const NOMBRES_EN_ANDO: ReadonlySet<string> = new Set(['fernando', 'orlando', 'armando', 'rolando', 'hernando', 'ernando', 'nando']);
const VERBOS_TRAS_PARIENTE: ReadonlySet<string> = new Set([
  'viene', 'vienen', 'vino', 'vendra', 'vendria', 'va', 'van', 'iba', 'ira', 'iria', 'acompana', 'acompanan', 'acompanara',
  'acompanaria', 'acompano', 'puede', 'pueden', 'podria', 'dice', 'dijo', 'paga', 'pagaria', 'pagara', 'autoriza', 'autorizo',
  'firma', 'firmaria', 'llega', 'llego', 'trabaja', 'estara', 'estaria', 'estuvo', 'fue', 'era', 'seria', 'sera', 'tampoco',
  'nunca', 'siempre', 'todavia', 'aun', 'ahora', 'conmigo', 'contigo', 'tiene', 'tenia', 'cumple', 'cumplio', 'decia', 'opina',
  'piensa', 'cree', 'manda', 'mando', 'escribio', 'llamo', 'llama', 'agenda', 'agendo', 'pide', 'pidio', 'quedo', 'queda',
]);
function pareceVerbo(n: string): boolean {
  return VERBOS_TRAS_PARIENTE.has(n) || (GERUNDIO.test(n) && !NOMBRES_EN_ANDO.has(n));
}

function esNombre(palabra: string | undefined, libre: boolean): boolean {
  if (!palabra || palabra.length < 2) return false;
  const n = normalizar(palabra);
  if (NO_NOMBRE.has(n) || COMUNES.has(n) || /\d|\[/.test(palabra)) return false;
  if (!/^\p{Lu}/u.test(palabra) && pareceVerbo(n)) return false;
  // Tras un saludo o en una firma solo cuenta con mayúscula: «hola, quiero…» no es un nombre.
  return libre || /^\p{Lu}/u.test(palabra);
}

function capitalizar(palabra: string): string {
  return palabra.charAt(0).toLocaleUpperCase('es') + palabra.slice(1);
}

/**
 * EVAL-REV A3 (B cambio 5, #872: «Quiere agendar asesoría para el [FECHA]»): la nota privada para el equipo
 * con el nombre y la FECHA repuestos (la fecha ya está en el chat y la nota es privada); si la fecha no es de este
 * mensaje (no está en el mapa), «la fecha que dijo en el chat». Los demás datos siguen ocultos. Pura.
 */
export function restaurarNota(texto: string, mapa: Record<string, string>): string {
  const fecha = mapa['[FECHA]'];
  return restaurar(texto, mapa).replace(/(\b(?:el|la)\s+)?\[FECHA\]/g, (_m, articulo?: string) => (fecha ? `${articulo ?? ''}${fecha}` : 'la fecha que dijo (ver el chat)'));
}

/** Donde la nota nombra al responsable de un protocolo (`aplicarServicio` y las notas del turno en `cerebro.ts`). */
const RESPONSABLE_ANTES = /(?:protocolo del agente,|servicio)\s+para\s*$/i;

/**
 * La nota privada para el equipo en Chatwoot (en producción salía «protocolo del
 * agente, para [NOMBRE]»). Los nombres se ven reales: el del responsable del protocolo (del CRM) y el del cliente. Se
 * siguen tapando el documento y lo demás que tapa `seudonimizar` (la edad no). Un marcador de nombre nunca queda a la
 * vista: `[NOMBRE_n]` con su valor (`restaurarMarcadores`, el de `NombresSeudonimos`); `[NOMBRE]` (o un `[NOMBRE_n]` sin
 * valor) donde va el responsable del protocolo, «el equipo»; en otro sitio, el nombre del cliente o, sin él, «el cliente». Pura.
 */
export function notaParaElEquipo(
  nota: string,
  opciones: {
    documento?: OpcionesSeudonimizar['documento'];
    edad?: number | null;
    /** El nombre de pila del cliente, si se sabe. */
    nombreCliente?: string | null;
    restaurarMarcadores?: (texto: string) => string;
  } = {},
): string {
  const conValores = opciones.restaurarMarcadores ? opciones.restaurarMarcadores(nota) : nota;
  const tapada = seudonimizar(conValores, [], { fechasDeAgenda: true, documento: opciones.documento ?? null, edad: null, conservarNombres: true }).texto;
  const edad = opciones.edad;
  const cliente = opciones.nombreCliente?.trim() || 'el cliente';
  return tapada
    .replace(/\[EDAD(?:_\d+)?\]\s*/g, edad !== null && edad !== undefined ? `${edad} ` : '')
    .replace(/[[{]{1,2}\s*nombre(?:_\d+)?\s*[\]}]{1,2}/gi, (_m, desde: number, entero: string) =>
      RESPONSABLE_ANTES.test(entero.slice(Math.max(0, desde - 40), desde)) ? 'el equipo' : cliente,
    );
}

/**
 * Lo que vuelve del modelo: solo se restaura el nombre (con él se saluda).
 * Se limpian los espacios que deja un marcador vacío, sin tocar los saltos
 * de línea: en WhatsApp separan las ideas.
 */
export function restaurar(texto: string, mapa: Record<string, string>): string {
  const nombre = mapa['[NOMBRE]'];
  // (auditoría): «[Nombre]», «{NOMBRE}» o «{{nombre}}» del modelo valen como [NOMBRE].
  texto = texto.replace(/[[{]{1,2}\s*nombre\s*[\]}]{1,2}/gi, '[NOMBRE]');
  // sin nombre que poner, el marcador se va con su coma («Claro, [NOMBRE].» → «Claro.»).
  const conNombre = nombre
    ? texto.replace(/\[NOMBRE\]/g, nombre)
    : texto
        .replace(/^[ \t]*\[NOMBRE\][ \t]*,?[ \t]*(\p{L})/gmu, (_m, letra: string) => letra.toLocaleUpperCase('es'))
        .replace(/[ \t]*,?[ \t]*\[NOMBRE\][ \t]*(?=[,.!?¡¿]|$)/gm, '')
        .replace(/\[NOMBRE\],?[ \t]*/g, '');
  return conNombre
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .trim();
}
