import { seudonimizar } from '../llm/seudonimizar';
import { normalizar } from '../motor/salida';
import type { DatosCita } from './tipos';

/*
 * S2b · Privacidad (protección de datos): el revisor nunca recibe nombres, documentos ni edades en claro. Para que pueda
 * comprobar la extracción (valor contra texto) se tapan con MARCADORES CONSISTENTES: el mismo valor lleva el mismo marcador
 * en toda la entrada (en el texto de la persona, en la candidata, en lo ya enviado y en el dato extraído), y valores
 * distintos llevan marcadores distintos. «cédula 52.323.819» y el documento extraído «52323819» → [DOC_1] en los dos;
 * extraído «52323818» → [DOC_2]: el revisor ve que no coinciden sin ver ninguno.
 *
 * Qué se tapa y cómo (la clave de igualdad, entre paréntesis):
 *  · NOMBRE_n: cada palabra de un nombre o apellido (sin tildes ni mayúsculas). «Laura Gómez» → «[NOMBRE_1] [NOMBRE_2]».
 *    Un insulto o un apodo de la lista `NO_SON_NOMBRES` NO es un dato personal: queda en claro, para que el revisor vea que
 *    no es un nombre;
 *  · DOC_n: documento, o un número personal de 5 o más caracteres que no es un celular (letras y cifras, sin separadores);
 *  · TEL_n: celular colombiano (10 cifras que empiezan por 3);
 *  · EDAD_n: la edad (el número; «treinta y uno» y «31» son la misma);
 *  · CORREO_n, FECHA_n (fecha de nacimiento), DIRECCION_n, URL_n.
 * Lo del negocio (precios, horarios ofrecidos, servicios, la dirección de la sede, el tipo de documento) va en claro.
 *
 * Detección: `seudonimizar` (los mismos patrones que protegen al agente principal) sobre cada mensaje de la persona; de su
 * salida se recupera qué valor tapó cada marcador (alineando el texto) y se numera. Después, los valores ya conocidos
 * (extraídos, del CRM, los ya numerados) se tapan donde aparezcan, y como red, cualquier número largo que quede.
 */

export type ClaseMarcador = 'NOMBRE' | 'APELLIDO' | 'DOC' | 'TEL' | 'EDAD' | 'CORREO' | 'FECHA' | 'DIRECCION' | 'URL';

/**
 * Un marcador numerado: «[DOC_1]». APELLIDO solo llega ya puesto por quien llama (el cerebro tapa así el apellido
 * registrado); este módulo numera los nombres y apellidos como NOMBRE.
 */
export const MARCADOR_NUMERADO = /\[(NOMBRE|APELLIDO|DOC|TEL|EDAD|CORREO|FECHA|DIRECCION|URL)_(\d+)\]/g;
/** Un valor que ya viene tapado con marcadores numerados (todo él). */
const YA_TAPADO = /^\s*(?:\[(?:NOMBRE|APELLIDO|DOC|TEL|EDAD|CORREO|FECHA|DIRECCION|URL)_\d+\]\s*)+$/;
/** Los de `seudonimizar` (sin número): un dato tapado en un mensaje antiguo, del que no se sabe el valor. */
const MARCADOR_GENERICO = /\[(NOMBRE|DOCUMENTO|TELEFONO|EDAD|CORREO|FECHA|DIRECCION|NUMERO|URL)\]/;
const MARCADOR_GENERICO_PARTIR = /\[(NOMBRE|DOCUMENTO|TELEFONO|EDAD|CORREO|FECHA|DIRECCION|NUMERO|URL)\]/;

/**
 * Insultos, apodos y palabras que no son un nombre propio (sin tildes). Registrados como nombre, el revisor los ve en
 * claro y la comprobación de código los marca (`dato_no_es_nombre`). No son datos personales.
 */
export const NO_SON_NOMBRES: ReadonlySet<string> = new Set([
  // insultos
  'puta', 'puto', 'zorra', 'perra', 'perro', 'gonorrea', 'hijueputa', 'hp', 'malparida', 'malparido', 'marica', 'marico', 'guevon',
  'guevona', 'huevon', 'huevona', 'idiota', 'estupida', 'estupido', 'imbecil', 'pendeja', 'pendejo', 'mierda', 'careverga',
  'gilipollas', 'boba', 'bobo', 'tonta', 'tonto', 'culo', 'verga', 'chimba', 'loca', 'loco', 'cabrona', 'cabron', 'zunga',
  'bruta', 'bruto', 'basura', 'cerda', 'cerdo', 'vaca', 'rata', 'lambona', 'sapa', 'sapo', 'fea', 'feo', 'cagada', 'mamon',
  'mamona', 'pirobo', 'piroba', 'gueva', 'webon', 'webona', 'pelotudo', 'pelotuda', 'cojuda', 'cojudo',
  // apodos y tratos
  'mona', 'mono', 'gorda', 'gordo', 'gordita', 'gordito', 'flaca', 'flaco', 'negra', 'negro', 'negrita', 'mami', 'mamita',
  'mamacita', 'papi', 'papito', 'princesa', 'reina', 'nena', 'nene', 'bebe', 'amor', 'linda', 'lindo', 'preciosa', 'cosita',
  'muneca', 'chica', 'chico', 'chino', 'china', 'pelada', 'pelado', 'parce', 'parcera', 'parcero', 'mija', 'mijo', 'vieja',
  'viejo', 'senora', 'senor', 'senorita', 'dona', 'cliente', 'clienta', 'cliente', 'usuaria', 'usuario', 'anonima',
  'anonimo', 'nadie', 'ninguno', 'ninguna', 'nose', 'equis', 'xx', 'xxx', 'asdf', 'test', 'prueba', 'bot', 'robot',
]);

/** Partículas de un nombre compuesto: no identifican y se dejan. */
const PARTICULAS = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e', 'da', 'das', 'do', 'dos', 'di', 'van', 'von', 'san', 'santa']);

/** Quién es el dueño de un nombre, por lo que va delante («mi hija Sofía», «el profesional»). */
const DE_OTRA_PERSONA =
  /(?:\b(?:mi|mis|de mi|para mi|a mi|con mi|su)\s+(hija|hijo|mama|madre|papa|padre|esposa|esposo|novia|novio|hermana|hermano|amiga|amigo|tia|tio|abuela|abuelo|prima|primo|sobrina|sobrino|pareja|cunada|cunado|suegra|suegro|nieta|nieto|vecina|vecino|jefa|jefe|companera|companero|nena|nene|bebe)|\b(profesional|dra|dr|el profesional|el profesional|asesora))\b[^.!?\n\[]{0,25}$/;
const SE_PRESENTA = /\b(?:me llamo|mi nombre es|mi nombre:?|soy|nombre completo:?|nombre:|a nombre de)\s*$/;

/** Palabras que no son un nombre al responder «¿cuál es tu nombre?» (para la red de la respuesta suelta). */
export const NO_ES_NOMBRE_SUELTO: ReadonlySet<string> = new Set([
  'si', 'no', 'ok', 'vale', 'listo', 'dale', 'gracias', 'hola', 'buenas', 'buenos', 'dias', 'tardes', 'noches', 'claro', 'bueno',
  'perfecto', 'quiero', 'para', 'que', 'como', 'cual', 'cuanto', 'cuesta', 'precio', 'valor', 'cita', 'asesoria', 'plan', 'premium',
  'labios', 'mi', 'mis', 'el', 'la', 'los', 'las', 'un', 'una', 'y', 'o', 'de', 'del', 'en', 'con', 'por', 'pero', 'porque',
  'nombre', 'apellido', 'es', 'soy', 'me', 'llamo', 'primero', 'primera', 'segundo', 'segunda', 'tercero', 'tercera', 'esa',
  'ese', 'eso', 'esta', 'este', 'manana', 'hoy', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'domingo',
  'am', 'pm', 'jaja', 'jajaja', 'porfa', 'favor', 'ya', 'tambien', 'aun', 'todavia', 'cuando', 'donde', 'agendar', 'agenda',
  'tengo', 'anos', 'edad', 'cedula', 'documento', 'pasaporte', 'esta', 'bien', 'listo', 'espera', 'momento', 'ahora', 'luego',
  'despues', 'mismo', 'misma', 'igual', 'nada', 'algo', 'mas', 'menos', 'muy', 'super', 'genial', 'excelente', 'entonces',
]);

const UNIDADES: Record<string, number> = { uno: 1, una: 1, un: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9 };
const DECENAS: Record<string, number> = { treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90 };
const ESPECIALES: Record<string, number> = {
  diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19,
  veinte: 20, veintiuno: 21, veintiuna: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26,
  veintisiete: 27, veintiocho: 28, veintinueve: 29,
};

/** La edad como número: «31», «treinta y uno», «diez y seis», «veintidós». `null` si no se lee. Pura. */
export function numeroDeEdad(texto: string): number | null {
  const t = normalizar(texto).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  const cifra = /^(\d{1,3})(?: anos?| anitos?)?$/.exec(t);
  if (cifra) return Number(cifra[1]);
  const palabras = t.replace(/\b(?:anos?|anitos?)\b/g, '').trim().split(' ').filter(Boolean);
  if (palabras.length === 1) return ESPECIALES[palabras[0]!] ?? DECENAS[palabras[0]!] ?? null;
  // «treinta y uno», «diez y seis»
  if (palabras.length === 3 && palabras[1] === 'y') {
    const base = DECENAS[palabras[0]!] ?? (palabras[0] === 'diez' ? 10 : palabras[0] === 'veinte' ? 20 : undefined);
    const unidad = UNIDADES[palabras[2]!];
    if (base !== undefined && unidad !== undefined) return base + unidad;
  }
  return null;
}

/** Sin nada que no sea letra o cifra, en mayúsculas: la clave de un documento. */
const soloAlfanumerico = (v: string) => v.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();
const palabraClave = (v: string) => normalizar(v).replace(/[^a-z]/g, '');
const escapar = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** ¿Es un insulto, un apodo o una palabra que no es nombre? (una palabra). */
export const noEsNombre = (palabra: string) => NO_SON_NOMBRES.has(palabraClave(palabra));

/**
 * Los marcadores de una revisión: valor → marcador numerado y al revés, con lo que se sabe de cada uno (sus rasgos, sin
 * el valor). Uno por revisión: dos revisiones no comparten números. Solo en memoria del proceso.
 */
export class Marcadores {
  /**
   * R10: con el cerebro, la entrada ya llega tapada con SUS marcadores numerados
   * (el documento, el celular y el correo: [DOC_1], [TEL_1], [CORREO_1], los mismos que ve el agente) y el nombre y la edad
   * en claro, como los ve el agente. Entonces aquí no se vuelve a tapar nada con `seudonimizar` (que tomaba «para separar»
   * por un nombre, numeraba cada palabra de un nombre o daba [EDAD] y [EDAD_1] a la misma edad): solo la red de números
   * largos que hubieran quedado.: con la seudonimización, el nombre ya llega como [NOMBRE_n] (los del agente),
   * que se respetan como cualquier marcador de la entrada; la edad, en claro.
   */
  constructor(private readonly opciones: { soloIdentificadores?: boolean } = {}) {}

  /** R10: ¿la entrada trae el nombre y la edad en claro (el cerebro)? */
  get datosEnClaro(): boolean {
    return this.opciones.soloIdentificadores === true;
  }

  private readonly porClave = new Map<string, string>();
  private readonly valores = new Map<string, string>();
  private readonly cuentas = new Map<ClaseMarcador, number>();
  private readonly rasgosDe = new Map<string, Set<string>>();
  /** Las palabras de nombre ya conocidas (clave → marcador), para taparlas donde aparezcan. */
  private readonly nombres = new Map<string, string>();
  /** Los documentos conocidos (clave → marcador). */
  private readonly documentos = new Map<string, string>();
  /** Las edades conocidas (número → marcador). */
  private readonly edades = new Map<number, string>();
  /** Marcadores que ya venían puestos en la entrada (por el cerebro): se respetan y sus números no se reutilizan. */
  private readonly previos = new Set<string>();

  /**
   * Los marcadores numerados que ya traen estos textos (el cerebro tapa así los datos registrados): se respetan tal cual y
   * los nuevos se numeran después, para que dos valores distintos nunca compartan marcador.
   */
  reservar(textos: readonly (string | null | undefined)[]): void {
    for (const t of textos) {
      for (const x of (t ?? '').matchAll(MARCADOR_NUMERADO)) {
        const clase = x[1] as ClaseMarcador;
        this.cuentas.set(clase, Math.max(this.cuentas.get(clase) ?? 0, Number(x[2])));
        this.previos.add(x[0]);
      }
    }
  }

  /** ¿Venía ya puesto en la entrada (el cerebro)? */
  esPrevio(marcador: string): boolean {
    return this.previos.has(marcador);
  }

  /** El marcador de un valor (lo crea si es nuevo). */
  marcador(clase: ClaseMarcador, valor: string): string {
    if (YA_TAPADO.test(valor)) return valor.trim();
    const clave = `${clase}|${this.claveDe(clase, valor)}`;
    const ya = this.porClave.get(clave);
    if (ya) return ya;
    const n = (this.cuentas.get(clase) ?? 0) + 1;
    this.cuentas.set(clase, n);
    const marcador = `[${clase}_${n}]`;
    this.porClave.set(clave, marcador);
    this.valores.set(marcador, valor.trim());
    if (clase === 'NOMBRE') this.nombres.set(palabraClave(valor), marcador);
    if (clase === 'DOC' || clase === 'TEL') this.documentos.set(soloAlfanumerico(valor), marcador);
    if (clase === 'EDAD') {
      const edad = numeroDeEdad(valor);
      if (edad !== null) this.edades.set(edad, marcador);
    }
    return marcador;
  }

  /** El valor real de un marcador (solo en memoria; nunca al modelo ni al log). */
  valor(marcador: string): string | undefined {
    return this.valores.get(marcador);
  }

  /** Anota algo que se sabe del marcador sin el valor («va tras "mi hija"», «8 caracteres»). */
  rasgo(marcador: string, rasgo: string): void {
    if (!this.rasgosDe.has(marcador)) this.rasgosDe.set(marcador, new Set());
    this.rasgosDe.get(marcador)!.add(rasgo);
  }

  rasgos(marcador: string): string[] {
    return [...(this.rasgosDe.get(marcador) ?? [])];
  }

  /** Todos los marcadores creados, en orden. */
  todos(): string[] {
    return [...this.valores.keys()];
  }

  private claveDe(clase: ClaseMarcador, valor: string): string {
    if (clase === 'NOMBRE') return palabraClave(valor);
    if (clase === 'DOC' || clase === 'TEL') return soloAlfanumerico(valor);
    if (clase === 'EDAD') return String(numeroDeEdad(valor) ?? normalizar(valor).trim());
    return normalizar(valor).replace(/\s+/g, ' ').trim();
  }

  /** Un nombre (una o varias palabras) como marcadores, palabra a palabra. Los insultos y apodos quedan en claro. */
  nombre(valor: string): string {
    if (YA_TAPADO.test(valor)) return valor.trim();
    return valor
      .normalize('NFC')
      .trim()
      .split(/\s+/)
      .map((palabra) => {
        const limpia = palabra.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
        if (!limpia || PARTICULAS.has(palabraClave(limpia)) || noEsNombre(limpia) || palabraClave(limpia).length < 2) return palabra;
        return palabra.replace(limpia, this.marcador('NOMBRE', limpia));
      })
      .join(' ');
  }

  /** Un número personal: TEL si es un celular colombiano (y no es un documento ya conocido), si no DOC. */
  numero(valor: string): string {
    if (YA_TAPADO.test(valor)) return valor.trim();
    const clave = soloAlfanumerico(valor);
    const conocido = this.documentos.get(clave);
    if (conocido) return conocido;
    return this.marcador(/^3\d{9}$/.test(clave) ? 'TEL' : 'DOC', valor);
  }

  /** La edad como marcador (con su rasgo de mayoría de edad, que no identifica). */
  edad(valor: string | number): string {
    if (typeof valor === 'string' && YA_TAPADO.test(valor)) return valor.trim();
    const m = this.marcador('EDAD', String(valor));
    const n = typeof valor === 'number' ? valor : numeroDeEdad(valor);
    if (n !== null) this.rasgo(m, n < 18 ? 'menor de 18' : '18 o más');
    return m;
  }

  /**
   * Lo de la PERSONA, tapado: lo que detecta `seudonimizar` (numerado) y los valores ya conocidos donde aparezcan
   * (nombres sin importar mayúsculas). `pidioNombre`: el agente le acababa de pedir el nombre (una respuesta suelta de
   * palabras, «laura gomez», es su nombre aunque no lo diga).
   */
  taparPersona(texto: string, opciones: { pidioNombre?: boolean } = {}): string {
    const original = texto.normalize('NFC').slice(0, 2_000);
    if (this.datosEnClaro) return this.redDeNumeros(this.taparConocidos(original, true));
    const conocidosNombres = this.todos().filter((m) => m.startsWith('[NOMBRE_')).map((m) => this.valor(m)!);
    const docs = this.todos().filter((m) => m.startsWith('[DOC_') || m.startsWith('[TEL_')).map((m) => this.valor(m)!);
    const tapado = seudonimizar(original, conocidosNombres, { fechasDeAgenda: true, documento: docs }).texto;
    let salida = this.numerar(original, tapado);
    salida = this.taparConocidos(salida, true);
    if (opciones.pidioNombre) salida = this.respuestaSuelta(salida);
    return this.redDeNumeros(salida);
  }

  /** Lo del NEGOCIO (candidata, lo enviado, herramientas): solo los valores de la persona ya conocidos y la red de números. */
  taparNegocio(texto: string, opciones: { red?: boolean } = {}): string {
    const salida = this.taparConocidos(texto.normalize('NFC'), false);
    return opciones.red === false ? salida : this.redDeNumeros(salida);
  }

  /**
   * De la salida de `seudonimizar` a marcadores numerados: se alinea con el original para saber qué valor tapó cada
   * marcador. Si no se puede alinear, quedan los marcadores genéricos (nunca el valor).
   */
  private numerar(original: string, tapado: string): string {
    if (!MARCADOR_GENERICO.test(tapado)) return tapado;
    const partes = tapado.split(new RegExp(MARCADOR_GENERICO_PARTIR.source, 'g'));
    // partes: [literal, clase, literal, clase, …, literal]
    let patron = '^';
    for (let i = 0; i < partes.length; i += 1) patron += i % 2 === 0 ? escapar(partes[i] ?? '') : '([\\s\\S]+?)';
    let valores: RegExpExecArray | null = null;
    try {
      valores = new RegExp(`${patron}$`, 'u').exec(original);
    } catch {
      valores = null;
    }
    if (!valores) return tapado;
    let salida = '';
    let antes = '';
    for (let i = 0; i < partes.length; i += 1) {
      if (i % 2 === 0) {
        salida += partes[i] ?? '';
        antes += partes[i] ?? '';
        continue;
      }
      const clase = partes[i] ?? '';
      const valor = (valores[(i + 1) / 2] ?? '').trim();
      const reemplazo = MARCADOR_GENERICO.test(valor) && valor.startsWith('[') ? valor : this.reemplazo(clase, valor, antes);
      salida += reemplazo;
      antes += reemplazo;
    }
    return salida;
  }

  private reemplazo(clase: string, valor: string, antes: string): string {
    switch (clase) {
      case 'NOMBRE': {
        const tapado = this.nombre(valor);
        const contexto = normalizar(antes.slice(-60));
        const de = DE_OTRA_PERSONA.exec(contexto);
        for (const m of tapado.match(MARCADOR_NUMERADO) ?? []) {
          if (de) this.rasgo(m, `va tras «${(de[1] ?? de[2] ?? '').trim()}» (de otra persona)`);
          else if (SE_PRESENTA.test(contexto)) this.rasgo(m, 'ella se presenta así');
        }
        return tapado;
      }
      case 'DOCUMENTO':
      case 'TELEFONO':
      case 'NUMERO': {
        const m = this.numero(valor);
        this.rasgo(m, `${soloAlfanumerico(valor).length} caracteres`);
        return m;
      }
      case 'EDAD':
        return this.edad(valor);
      case 'CORREO':
        return this.marcador('CORREO', valor);
      case 'FECHA':
        return this.marcador('FECHA', valor);
      case 'DIRECCION':
        return this.marcador('DIRECCION', valor);
      case 'URL':
        return this.marcador('URL', valor);
      default:
        return `[${clase}]`;
    }
  }

  /** Los valores ya conocidos donde aparezcan. Nombres: en lo de la persona, sin importar mayúsculas; en lo del negocio, solo con mayúscula inicial. */
  private taparConocidos(texto: string, dePersona: boolean): string {
    let salida = texto;
    for (const [clave, marcador] of this.documentos) {
      if (clave.length < 5) continue;
      const patron = new RegExp(`(?<![\\p{L}\\p{N}])${[...clave].map(escapar).join('[\\s.-]?')}(?![\\p{L}\\p{N}])`, 'giu');
      salida = salida.replace(patron, marcador);
    }
    for (const [edad, marcador] of this.edades) {
      // «34 años», «tengo 34», o el mensaje que es solo «34» (respuesta a «¿cuántos años tienes?»).
      const conAnios = new RegExp(`(?<![\\d.,$:])${edad}(?=\\s*(?:años|anos|añitos)\\b)`, 'giu');
      salida = salida.replace(conAnios, (m, desde: number, entero: string) =>
        /\b(?:hace|desde hace|durante|por|hasta|dura|duran|cada|en)\s*$/.test(normalizar(entero.slice(Math.max(0, desde - 20), desde))) ? m : marcador,
      );
      salida = salida.replace(new RegExp(`(\\b(?:tengo|cumplo|cumpli|cumplí|edad(?:\\s+es)?:?)\\s*)${edad}(?![\\d:.,])`, 'giu'), `$1${marcador}`);
      if (dePersona) salida = salida.replace(new RegExp(`^(\\s*)${edad}(\\s*[.!]*\\s*)$`), `$1${marcador}$2`);
    }
    if (this.nombres.size) {
      salida = salida.replace(/\[[A-Z_0-9]+\]|[\p{L}\p{M}]+/gu, (palabra) => {
        if (palabra.startsWith('[')) return palabra;
        const marcador = this.nombres.get(palabraClave(palabra));
        if (!marcador || palabraClave(palabra).length < 3) return palabra;
        if (!dePersona && !/^\p{Lu}/u.test(palabra)) return palabra;
        return marcador;
      });
    }
    return salida;
  }

  /** «laura gomez» como respuesta a «¿cuál es tu nombre?»: cada palabra que no es corriente pasa a NOMBRE_n. */
  private respuestaSuelta(texto: string): string {
    // Solo una respuesta hecha SOLO de palabras: si ya se tapó algo (un documento, una edad) o hay cifras, no es eso.
    if (/\[[A-Z_0-9]+\]|\d/.test(texto)) return texto;
    const limpio = texto.replace(/[.,!¡¿?]/g, ' ').trim();
    const palabras = limpio.split(/\s+/).filter(Boolean);
    if (!palabras.length || palabras.length > 5) return texto;
    if (!palabras.every((p) => /^[\p{L}\p{M}'’-]+$/u.test(p))) return texto;
    return texto.replace(/[\p{L}\p{M}'’-]+/gu, (p) => {
      const clave = palabraClave(p);
      if (clave.length < 3 || NO_ES_NOMBRE_SUELTO.has(clave) || PARTICULAS.has(clave) || noEsNombre(p)) return p;
      const m = this.marcador('NOMBRE', p);
      this.rasgo(m, 'respuesta a «¿cuál es tu nombre?»');
      return m;
    });
  }

  /** Red: un número de 7 o más cifras que no es dinero ni una fecha ISO, que haya quedado, pasa a DOC_n/TEL_n. */
  private redDeNumeros(texto: string): string {
    return texto.replace(/(?<![$\d.,:\-/T])\d(?:[ .]?\d){6,}(?![\d:\-/])(?!\s*(?:pesos|cop|mil)\b)/giu, (m, desde: number, entero: string) => {
      if (/\$\s*$/.test(entero.slice(Math.max(0, desde - 2), desde))) return m;
      return this.numero(m);
    });
  }

  /** Los datos de la cita como los ve el revisor: lo personal como marcador; tipo de documento, horario y servicio en claro. */
  datos(d: DatosCita | null | undefined): Record<string, string | null> {
    const salida: Record<string, string | null> = {};
    if (!d) return salida;
    // R10: con el cerebro, el nombre y la edad van en claro, como los ve el agente.
    const nombre = (v: string) => (this.datosEnClaro ? v.trim().slice(0, 120) : this.nombre(v));
    if (d.nombre != null) salida['nombre'] = d.nombre.trim() ? nombre(d.nombre) : null;
    if (d.apellido != null) salida['apellido'] = d.apellido.trim() ? nombre(d.apellido) : null;
    if (d.tipoDocumento != null) salida['tipoDocumento'] = d.tipoDocumento.slice(0, 20);
    if (d.numeroDocumento != null) salida['numeroDocumento'] = d.numeroDocumento.trim() ? this.numero(d.numeroDocumento) : null;
    if (d.edad != null) salida['edad'] = this.datosEnClaro ? String(d.edad).trim() : this.edad(d.edad);
    if (d.horario != null) salida['horario'] = d.horario.slice(0, 120);
    if (d.servicio != null) salida['servicio'] = d.servicio.slice(0, 120);
    return salida;
  }

  /** Lo que el revisor sabe de cada marcador personal (sin el valor). */
  descripcion(): Record<string, string> {
    const nombreDe: Record<string, string> = {
      NOMBRE: 'palabra de un nombre o apellido',
      APELLIDO: 'apellido',
      DOC: 'número de documento (o número personal)',
      TEL: 'número de celular',
      EDAD: 'edad',
      CORREO: 'correo',
      FECHA: 'fecha personal (p. ej. de nacimiento)',
      DIRECCION: 'dirección de la persona',
      URL: 'enlace con datos',
    };
    const salida: Record<string, string> = {};
    for (const m of [...this.previos, ...this.todos()]) {
      const clase = /^\[([A-Z]+)_/.exec(m)?.[1] ?? '';
      const rasgos = this.rasgos(m);
      salida[m] = [nombreDe[clase] ?? 'dato', ...(this.previos.has(m) ? ['registrado por el sistema'] : []), ...rasgos].join('; ');
    }
    return salida;
  }

  /** El valor real que corresponde a un marcador para corregir un dato (la edad como número). */
  valorEnClaro(marcadorOTexto: string): string | number | null {
    const partes = marcadorOTexto.match(MARCADOR_NUMERADO);
    if (!partes) return null;
    if (partes.length === 1 && partes[0]!.startsWith('[EDAD_')) return numeroDeEdad(this.valor(partes[0]!) ?? '') ?? null;
    let fallo = false;
    const valor = marcadorOTexto.replace(MARCADOR_NUMERADO, (m) => {
      const v = this.valor(m);
      if (v === undefined) fallo = true;
      return v ?? '';
    });
    return fallo ? null : valor.replace(/\s+/g, ' ').trim();
  }
}

/** Para el agente principal, que trabaja con los marcadores genéricos de `seudonimizar`: «[DOC_1]» → «[DOCUMENTO]». */
export function aMarcadoresGenericos(texto: string): string {
  const generico: Record<string, string> = {
    NOMBRE: 'NOMBRE',
    APELLIDO: 'NOMBRE',
    DOC: 'DOCUMENTO',
    TEL: 'TELEFONO',
    EDAD: 'EDAD',
    CORREO: 'CORREO',
    FECHA: 'FECHA',
    DIRECCION: 'DIRECCION',
    URL: 'URL',
  };
  return texto.replace(MARCADOR_NUMERADO, (_m, clase: string) => `[${generico[clase] ?? clase}]`);
}
