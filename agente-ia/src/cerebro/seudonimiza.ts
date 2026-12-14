/*
 * ─── R6: seudonimizar los identificadores ANTES del modelo, detrás de AGENTE_CEREBRO_SEUDONIMIZA ──────
 *
 * Qué ve hoy el modelo del cerebro (auditoria-r4/verificador-r6.md, H8): con la agenda en curso o si el mensaje trae un
 * dato (`SesionCerebro`, `turnoEnClaro`), el mensaje de ESTE turno va EN CLARO: nombre, número de documento, edad y, si
 * vienen en ese mismo mensaje, correo y teléfono. El modelo los lee para llamar a registrar_datos, y sus argumentos (los
 * valores) vuelven al modelo en las llamadas siguientes del mismo turno (la conversación de herramientas).
 *
 * Con `AGENTE_CEREBRO_SEUDONIMIZA=encendido` (por defecto encendido desde,, en ese mensaje en claro los
 * identificadores que se reconocen con seguridad por su forma se cambian por marcadores numerados y consistentes antes de
 * salir hacia el modelo: el número de documento (6 a 12 cifras, o letras y cifras de un pasaporte) por `[DOC_n]`, el
 * celular por `[TEL_n]` y el correo por `[CORREO_n]`. El modelo registra con el marcador (`numeroDocumento: "[DOC_1]"`) y el
 * CÓDIGO pone el valor real antes de anclarlo y validarlo (`valorDelMarcador`, herramientas.ts); el registro de datos no
 * cambia. Los valores solo viven en memoria del proceso durante el turno.
 * el nombre y los apellidos de las personas de la conversación también van con marcador
 * (`[NOMBRE_n]`, `NombresSeudonimos` más abajo). Lo que este paso NO tapa: la edad (el modelo la necesita para razonar y
 * sola no identifica; registrar_datos la pide como número) ni los datos de salud que ella cuente («estoy embarazada»),
 * que son datos sensibles (protección de datos).
 */
import { AMBIGUAS, COMUNES, DIRECCION_POSTAL, esDelCatalogo, NO_NOMBRE, nombreDePerfilLimpio, nombresCompletosEn, nombresPorContexto, PARTICULAS } from '../llm/seudonimizar';
import { DATOS_NEGOCIO } from '../motor/negocio';
import { normalizar } from '../motor/salida';
import { NO_ES_NOMBRE_SUELTO, NO_SON_NOMBRES } from '../revisor/marcadores';
import { aLoSumo } from './anclaje';
import { nombresDelFormulario, pareceFormulario } from './formulario';

export const VARIABLE_SEUDONIMIZA = 'AGENTE_CEREBRO_SEUDONIMIZA';

/** `AGENTE_CEREBRO_SEUDONIMIZA`: `encendido` | `apagado` (por defecto). Otro valor hace fallar el arranque. Pura. */
export function seudonimizaEncendido(entorno: Readonly<Record<string, string | undefined>>): boolean {
  const v = (entorno[VARIABLE_SEUDONIMIZA] ?? '').trim().toLowerCase();
  //: encendida por defecto en el agente nuevo.
  if (!v || v === 'encendido') return true;
  if (v === 'apagado') return false;
  throw new Error(`${VARIABLE_SEUDONIMIZA} debe ser «encendido» o «apagado» (vale «${v.slice(0, 20)}»)`);
}

const CORREO = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
/** Un número de 6 a 12 cifras, con puntos, espacios o guiones entre grupos («52.987.123», «1 032 998 877»). */
const NUMERO = /(?<![\p{L}\p{N}$])\d(?:[\d]|[ .-](?=\d)){5,16}(?![\p{L}\p{N}])/gu;
/** Un pasaporte: de 1 a 3 letras pegadas a 5-10 cifras («AB1234567»). */
const PASAPORTE = /(?<![\p{L}\p{N}])[A-Za-z]{1,3}\d{5,10}(?![\p{L}\p{N}])/gu;
/** Lo que va detrás de un monto («300.000 pesos», «$300.000» ya excluido por el `$`). */
const DE_DINERO = /^\s*(?:pesos|cop|mil|k|lucas|palos|usd|dolares|dólares)\b/i;

/*
 * (muestreo sobre producción): en
 * 44 turnos de agenda salieron hacia el modelo 9 fechas de nacimiento y 4 direcciones, porque con la seudonimización
 * encendida este paso solo tapaba documento, celular y correo (y una fecha con puntos o guiones salía como [DOC_n]). Ahora:
 *  - la FECHA DE NACIMIENTO (fecha completa con la palabra «nací», «nacimiento», «cumpleaños»… delante, o con un año de
 *    hace 10 años o más; o el año solo con esa palabra) va como `[FECHA_n]`. registrar_datos la recibe con el marcador y
 *    el código pone la fecha real en AAAA-MM-DD (`fechaIsoEscrita`). Una fecha de la agenda (de este año o del siguiente)
 *    queda en claro: el modelo la necesita;
 *  - la DIRECCIÓN postal («Calle 45 # 12-30», la forma de `llm/seudonimizar.ts`) va como `[DIRECCION_n]`, salvo la de la
 *    negocio (`DATOS_NEGOCIO.direccion`), que el modelo sí debe poder leer y confirmar. Ninguna herramienta pide la
 *    dirección de ella.
 */
const MESES_FECHA = 'enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre';
const NUMERO_DE_MES: Readonly<Record<string, number>> = Object.fromEntries(MESES_FECHA.split('|').map((m, i) => [m, m === 'setiembre' ? 9 : i < 9 ? i + 1 : i]));
/** Una fecha completa con año de cuatro cifras: 12/03/1990 · 12-03-1990 · 12.03.1990 · 1990-03-12 · 12 de marzo de 1990 · marzo 12 de 1990. */
const FECHA_COMPLETA = new RegExp(
  String.raw`(?<![\p{L}\p{N}])(?:\d{1,2}\s?[/.-]\s?\d{1,2}\s?[/.-]\s?((?:19|20)\d{2})|((?:19|20)\d{2})\s?[/.-]\s?\d{1,2}\s?[/.-]\s?\d{1,2}|\d{1,2}\s+(?:de\s+)?(?:${MESES_FECHA})\.?\s+(?:de\s+|del\s+)?((?:19|20)\d{2})|(?:${MESES_FECHA})\.?\s+\d{1,2}\s*(?:de\s+|del\s+|,\s*)?((?:19|20)\d{2}))(?![\p{L}\p{N}])`,
  'giu',
);
/** La palabra que dice que la fecha (o el año) que sigue es la de su nacimiento. */
const CONTEXTO_NACIMIENTO = /(?:nac[ií]|naci[oó]|nacid[oa]|nacimiento|f\.?\s?nac|cumplea[nñ]os|born|birth)/iu;
/** El año solo, con esa palabra delante: «nací en 1990», «nacimiento: marzo de 1990». */
const ANIO_DE_NACIMIENTO = new RegExp(String.raw`(${CONTEXTO_NACIMIENTO.source}[^.!?\n\d\[]{0,30}?)((?:19|20)\d{2})(?!\d)`, 'giu');
/** Una fecha completa con un año de hace tantos años o más es de nacimiento aunque no lleve la palabra. */
export const ANIOS_FECHA_DE_NACIMIENTO = 10;

const tresNumeros = (direccion: string): string => (direccion.match(/\d+/g) ?? []).slice(0, 3).join('-');
/** la dirección publicada en «Datos del negocio», en caliente. */
const direccionDelNegocio = (): string => tresNumeros(DATOS_NEGOCIO.direccion);

/** «12/03/1990», «1990-03-12», «12 de marzo de 1990» o «marzo 12 de 1990» → «1990-03-12»; otra cosa → null. Pura. */
export function fechaIsoEscrita(valor: string): string | null {
  const v = normalizar(valor).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  let d: number, m: number, a: number;
  let x: RegExpExecArray | null;
  if ((x = /^(\d{1,2})\s?[/.-]\s?(\d{1,2})\s?[/.-]\s?(\d{4})$/.exec(v))) [d, m, a] = [Number(x[1]), Number(x[2]), Number(x[3])];
  else if ((x = /^(\d{4})\s?[/.-]\s?(\d{1,2})\s?[/.-]\s?(\d{1,2})$/.exec(v))) [a, m, d] = [Number(x[1]), Number(x[2]), Number(x[3])];
  else if ((x = new RegExp(String.raw`^(\d{1,2})\s+(?:de\s+)?(${MESES_FECHA})\.?\s+(?:de\s+|del\s+)?(\d{4})$`).exec(v))) [d, m, a] = [Number(x[1]), NUMERO_DE_MES[x[2]!]!, Number(x[3])];
  else if ((x = new RegExp(String.raw`^(${MESES_FECHA})\.?\s+(\d{1,2})\s*(?:de\s+|del\s+|,\s*)?(\d{4})$`).exec(v))) [m, d, a] = [NUMERO_DE_MES[x[1]!]!, Number(x[2]), Number(x[3])];
  else return null;
  const f = new Date(Date.UTC(a, m - 1, d));
  if (f.getUTCFullYear() !== a || f.getUTCMonth() !== m - 1 || f.getUTCDate() !== d) return null;
  return `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Formulario de Meta: la fecha de nacimiento que ella escribió (`valor`, el real detrás de [FECHA_n]) en
 * AAAA-MM-DD. El formulario del anuncio en inglés («Date of birth: 03/21/1990») la escribe mes/día/año: con esa etiqueta
 * delante en lo que escribió, o si día/mes no es una fecha posible y mes/día sí, se lee mes/día. Si no, como
 * `fechaIsoEscrita` (día/mes). `null` si no es una fecha. Pura.
 */
export function fechaDeNacimientoIso(valor: string, textos: readonly string[] = []): string | null {
  const v = normalizar(valor).trim();
  const x = /^(\d{1,2})\s?[/.-]\s?(\d{1,2})\s?[/.-]\s?(\d{4})$/.exec(v);
  const mesPrimero = x ? fechaIsoEscrita(`${x[2]}/${x[1]}/${x[3]}`) : null;
  if (mesPrimero) {
    const escapado = valor.trim().replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    const enIngles = new RegExp(String.raw`(?:date\s+of\s+birth\s*date|birthday|dob)\s*\??\s*:?\s*${escapado}`, 'i');
    if (textos.some((t) => enIngles.test(normalizar(t)))) return mesPrimero;
  }
  return fechaIsoEscrita(valor) ?? mesPrimero;
}

/** Lo tapado: el texto con marcadores y, para el código, cada marcador con su valor (solo en memoria). */
export interface Tapado {
  texto: string;
  mapa: Record<string, string>;
}

/**
 * Los identificadores reconocibles por su forma, cambiados por marcadores numerados y consistentes (el mismo valor, el
 * mismo marcador, también entre llamadas con el mismo `mapa`). Un monto en pesos no se toca. `anioActual`: para saber si
 * una fecha es de nacimiento. Pura salvo el año por defecto.
 */
export function taparIdentificadores(texto: string, mapa: Record<string, string> = {}, anioActual: number = new Date().getUTCFullYear()): Tapado {
  const nuevo = { ...mapa };
  const marcador = (clase: 'DOC' | 'TEL' | 'CORREO' | 'FECHA' | 'DIRECCION', valor: string) => {
    const ya = Object.entries(nuevo).find(([k, v]) => k.startsWith(`[${clase}_`) && v === valor);
    if (ya) return ya[0];
    const n = Object.keys(nuevo).filter((k) => k.startsWith(`[${clase}_`)).length + 1;
    const k = `[${clase}_${n}]`;
    nuevo[k] = valor;
    return k;
  };
  let t = texto.replace(CORREO, (m) => marcador('CORREO', m));
  // la fecha de nacimiento y la dirección, antes que los números (una fecha con puntos salía como [DOC_n]).
  t = t.replace(FECHA_COMPLETA, (m: string, a1?: string, a2?: string, a3?: string, a4?: string, ...resto: unknown[]) => {
    const desde = resto.find((r) => typeof r === 'number') as number;
    const anio = Number(a1 ?? a2 ?? a3 ?? a4);
    const nacimiento = CONTEXTO_NACIMIENTO.test(t.slice(Math.max(0, desde - 40), desde)) || anio <= anioActual - ANIOS_FECHA_DE_NACIMIENTO;
    return nacimiento ? marcador('FECHA', m.trim()) : m;
  });
  t = t.replace(ANIO_DE_NACIMIENTO, (_m: string, antes: string, anio: string) => `${antes}${marcador('FECHA', anio)}`);
  t = t.replace(DIRECCION_POSTAL, (m: string) => (tresNumeros(m) === direccionDelNegocio() ? m : marcador('DIRECCION', m.trim())));
  t = t.replace(PASAPORTE, (m) => marcador('DOC', m.toUpperCase()));
  t = t.replace(NUMERO, (m, desde: number, entero: string) => {
    const cifras = m.replace(/\D/g, '');
    if (cifras.length < 6 || cifras.length > 12 || DE_DINERO.test(entero.slice(desde + m.length))) return m;
    // una fecha que no es de nacimiento (la de la agenda, «26-11-2026») queda en claro; antes salía como [DOC_n].
    if (/^\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}$/.test(m) && fechaIsoEscrita(m)) return m;
    // Formulario de Meta: el celular con el indicativo («+573001112233») es un celular, no un documento.
    const celular = /^(?:57)?(3\d{9})$/.exec(cifras);
    return celular ? marcador('TEL', celular[1]!) : marcador('DOC', cifras);
  });
  return { texto: t, mapa: nuevo };
}

/** El valor real de un marcador que el modelo pasó a una herramienta («[DOC_1]» → «52987123»), o el valor tal cual. Pura. */
export function valorDelMarcador(valor: unknown, mapa: Readonly<Record<string, string>> | undefined): unknown {
  if (typeof valor !== 'string' || !mapa) return valor;
  const v = valor.trim();
  return /^\[(?:DOC|TEL|CORREO|FECHA|DIRECCION)_\d+\]$/.test(v) && mapa[v] !== undefined ? mapa[v] : valor;
}

/**
 * R10: el mapa de marcadores con que empieza un turno, para que el mismo dato lleve
 * el mismo marcador en el turno, en el historial y en el revisor: el documento guardado es siempre [DOC_1] y lo que ella
 * escribió en turnos anteriores (los mensajes en claro que se recuerdan para el anclaje, en orden) se numera igual que
 * cuando se guardó en el historial. Solo en memoria. Pura.
 */
export function mapaDeIdentificadores(documentoGuardado: string | null, anteriores: readonly string[]): Record<string, string> {
  // El guardado es [DOC_1] siempre (también si parece un celular), con el valor como lo guarda `taparIdentificadores`.
  const guardado = documentoGuardado?.trim() ? (/[A-Za-z]/.test(documentoGuardado) ? documentoGuardado.toUpperCase().replace(/[^A-Z0-9]/g, '') : documentoGuardado.replace(/[^0-9]/g, '')) : '';
  let mapa: Record<string, string> = guardado ? { '[DOC_1]': guardado } : {};
  for (const t of anteriores) mapa = taparIdentificadores(t, mapa).mapa;
  return mapa;
}

/*
 * ───: los nombres de persona también con marcador ───────────────────────────────────────────
 *
 * Con `AGENTE_CEREBRO_SEUDONIMIZA=encendido`, el nombre (de pila y apellidos) de cualquier persona de la conversación (la
 * cliente, su acompañante o representante, la persona para quien es la cita) sale hacia el modelo y hacia el revisor como
 * `[NOMBRE_n]`: UN marcador por palabra (el mismo número es la misma palabra en todo el turno: historial, ESTADO,
 * herramientas y revisor; las palabras de una persona se numeran seguidas, así que cada persona tiene su secuencia
 * estable). Por palabra y no uno por persona porque registrar_datos pide los nombres y los apellidos por separado y eso lo
 * decide el modelo (LLM primero): con un solo marcador para «Rosa María Pérez Gómez» no podría separarlos.
 *
 * Qué se reconoce como nombre (sin listas de nombres):
 *  1. lo que ya se sabe de la persona: sus datos registrados (lo que el modelo extrajo con registrar_datos y el código
 *     ancló), su ficha del CRM, la del beneficiario y la del acompañante, el nombre de la persona del CRM y el del contacto;
 *  2. lo que ELLA da por su contexto: «me llamo…», «a nombre de…», «mi hija…», un saludo o una firma
 *     (`nombresPorContexto`, las mismas reglas de `llm/seudonimizar.ts`);
 *  3. dos o más palabras con mayúscula junto a un dato suyo ya tapado (un documento, un celular, un correo) o a su edad;
 *  4. la respuesta a «¿tu nombre?» (lo que el agente le pidió justo antes): un tramo de dos o más palabras que no son
 *     palabras corrientes;
 *  5. una corrección de una letra de un nombre ya conocido, con mayúscula («es Rossa, no Rosa»);
 *  6. lo que el modelo pase como nombres o apellidos a una herramienta (desde ese momento se tapa en todo).
 * Lo que nada de esto reconoce antes de la primera llamada al modelo sale esa vez en claro y, en cuanto el modelo lo
 * registra, se tapa en todo lo demás (riesgo residual).
 *
 * Cuidados: una palabra corriente que también es nombre («Rosa», «Luz», «Paz», «Ángel»: `AMBIGUAS`) solo se tapa con
 * mayúscula o junto a otra palabra de un nombre; nunca dentro del nombre de un servicio del catálogo («Luz pulsada»,
 * «Plan especial») ni del del negocio («Negocio Ejemplo», «El profesional»); un insulto o un apodo (`NO_SON_NOMBRES`) no es un
 * dato personal y queda en claro para que el modelo y el revisor lo juzguen. La edad no se tapa.
 *
 * De vuelta: el texto para ella lleva el nombre real (saludo, confirmación) y los argumentos de las herramientas (registro,
 * ficha, traspaso, notas) los valores reales, con la forma con que se registran («rosa PÉREZ» → «Rosa Pérez»). Los valores
 * viven solo en la memoria del proceso durante el turno; cada turno se vuelve a armar desde las mismas fuentes.
 */

/** Un marcador de nombre de persona. */
export const MARCADOR_NOMBRE = /\[NOMBRE_(\d+)\]/g;
/** Una palabra (con apóstrofo interno: «D'Angelo») o un marcador ya puesto, que no se toca. */
const PALABRA_O_MARCADOR = /\[[A-Z]+(?:_\d+)?\]|[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;
/** Un dato suyo ya tapado o su edad: junto a él, dos palabras con mayúscula son su nombre. */
const JUNTO_A_UN_DATO = /\[(?:DOC|TEL|CORREO)_\d+\]|\b\d{1,3}\s*(?:años|anos)\b/i;
/** Lo que sigue o precede al nombre del negocio: esa palabra es el negocio o el profesional, no el cliente. */
const DE_LA_NEGOCIO_DESPUES: ReadonlySet<string> = new Set(['ejemplo']);
const DE_LA_NEGOCIO_ANTES: ReadonlySet<string> = new Set(['dra', 'profesional', 'dr', 'profesional']);

const clave = (palabra: string) => normalizar(palabra).replace(/[^a-z]/g, '');

/** «rosa» → «Rosa», «PÉREZ» → «Pérez», «McDonald» queda igual; una partícula, en minúscula. Pura. */
export function formaDeNombre(palabra: string): string {
  if (PARTICULAS.has(clave(palabra))) return palabra.toLocaleLowerCase('es');
  const pareja = palabra === palabra.toLocaleLowerCase('es') || (palabra.length > 1 && palabra === palabra.toLocaleUpperCase('es'));
  const base = pareja ? palabra.toLocaleLowerCase('es') : palabra;
  return base.charAt(0).toLocaleUpperCase('es') + base.slice(1);
}

interface Pieza {
  texto: string;
  desde: number;
  marcador: boolean;
}
const piezas = (texto: string): Pieza[] => [...texto.matchAll(PALABRA_O_MARCADOR)].map((m) => ({ texto: m[0], desde: m.index ?? 0, marcador: m[0].startsWith('[') }));

/** Los nombres de persona de la conversación con su marcador `[NOMBRE_n]` (una palabra, un número). Solo en memoria. */
export class NombresSeudonimos {
  private readonly porClave = new Map<string, string>();
  private readonly valores = new Map<string, string>();

  /** Cuántas palabras de nombre conoce. */
  get tamano(): number {
    return this.porClave.size;
  }

  /** marcador → valor (para las pruebas; nunca a un registro ni a una traza). */
  mapa(): Record<string, string> {
    return Object.fromEntries(this.valores);
  }

  /**
   * Un nombre conocido («Rosa María Pérez Gómez»): cada palabra con su marcador (las nuevas, con el siguiente número).
   * `dudoso` (el nombre del perfil de WhatsApp, que puede ser «Plan premium Lovers» o «Mamá de Juan»): sin las palabras corrientes
   * ni un servicio del catálogo, que el modelo necesita leer, y sin lo que va entre paréntesis o corchetes, los emojis
   * ni las palabras sueltas que no son de un nombre («Daniela Ruiz (QA final)»: «final» no es un nombre; tomada por uno, «al
   * final» de su mensaje salía tapado y el modelo la saludaba «Final»).
   */
  conocer(valor: string | null | undefined, dudoso = false): void {
    const texto = (valor ?? '').normalize('NFC');
    for (const p of piezas(dudoso ? nombreDePerfilLimpio(texto) : texto)) {
      if (p.marcador) continue;
      const k = clave(p.texto);
      if (k.length < 3 || PARTICULAS.has(k) || NO_SON_NOMBRES.has(k) || this.porClave.has(k)) continue;
      if (dudoso && (NO_NOMBRE.has(k) || COMUNES.has(k) || NO_ES_NOMBRE_SUELTO.has(k) || esDelCatalogo(p.texto))) continue;
      const m = `[NOMBRE_${this.porClave.size + 1}]`;
      this.porClave.set(k, m);
      this.valores.set(m, formaDeNombre(p.texto));
    }
  }

  /**
   * Lo que ELLA escribió (`texto`, ya con los identificadores tapados) da nombres nuevos: por su contexto, junto a un dato
   * suyo, como respuesta a «¿tu nombre?» (`pidio`, de `loQuePidio`, incluye «nombre») o como corrección de una letra.
   */
  descubrir(texto: string, pidio = ''): void {
    const t = texto.normalize('NFC');
    // Formulario de Meta: en un formulario el nombre es lo que sigue a su etiqueta («Full name: …»). Las demás
    // palabras con mayúscula son etiquetas o valores de otros campos («Completé», «Servicio de Interes», «Street
    // address»): tomadas por nombres, el modelo no sabía qué dato era cada uno y hasta el ESTADO salía tapado.
    if (pareceFormulario(t)) {
      for (const n of nombresDelFormulario(t)) this.conocer(n);
      this.correcciones(t);
      return;
    }
    for (const n of nombresPorContexto(t)) this.conocer(n);
    // (el «formulario lleno»): línea por línea. Juntas, «Lozada⏎Cédula» o «la ciudad⏎Dirección» parecían un nombre de
    // dos palabras y la etiqueta salía hacia el modelo como [NOMBRE_n] («[NOMBRE_5]: [DOC_1]»): no sabía qué dato era.
    if (JUNTO_A_UN_DATO.test(t)) for (const linea of t.split(/\n/)) for (const n of nombresCompletosEn(linea)) this.conocer(n);
    if (/\bnombre\b/.test(pidio)) for (const n of respuestaANombre(t)) this.conocer(n);
    this.correcciones(t);
  }

  /** «es Rossa, no Rosa»: una palabra con mayúscula (no al empezar la frase) a una letra de una ya conocida. */
  private correcciones(texto: string): void {
    const conocidas = [...this.porClave.keys()].filter((k) => k.length >= 4);
    if (!conocidas.length) return;
    for (const p of piezas(texto)) {
      const k = clave(p.texto);
      if (p.marcador || k.length < 4 || this.porClave.has(k) || !/^\p{Lu}/u.test(p.texto)) continue;
      if (/(?:^|[.!?¡¿\n])\s*$/.test(texto.slice(0, p.desde))) continue;
      if (NO_NOMBRE.has(k) || COMUNES.has(k) || AMBIGUAS.has(k) || NO_ES_NOMBRE_SUELTO.has(k)) continue;
      if (conocidas.some((c) => aLoSumo(k, c, 1))) this.conocer(p.texto);
    }
  }

  /** El texto con cada palabra de nombre conocida cambiada por su marcador (con los cuidados de arriba). */
  tapar(texto: string | null | undefined): string {
    if (!texto || !this.porClave.size) return texto ?? '';
    const t = texto.normalize('NFC');
    const ps = piezas(t);
    const deNombre = (p: Pieza | undefined) => Boolean(p && (p.marcador ? /^\[NOMBRE_\d+\]$/.test(p.texto) : this.porClave.has(clave(p.texto))));
    // La pieza vecina (saltando partículas) si entre las dos solo hay espacios: «rosa rico», «Ana de la rosa».
    const vecina = (i: number, paso: 1 | -1): Pieza | undefined => {
      let j = i + paso;
      while (ps[j] && !ps[j]!.marcador && PARTICULAS.has(clave(ps[j]!.texto))) j += paso;
      const otra = ps[j];
      if (!otra) return undefined;
      const [a, b] = paso === 1 ? [ps[i]!, otra] : [otra, ps[i]!];
      const entre = t.slice(a.desde + a.texto.length, b.desde);
      return /^[ \t\p{L}\p{M}]*$/u.test(entre) ? otra : undefined;
    };
    let salida = '';
    let hasta = 0;
    ps.forEach((p, i) => {
      if (p.marcador) return;
      const k = clave(p.texto);
      const m = this.porClave.get(k);
      if (!m) return;
      const antes = ps[i - 1];
      const despues = ps[i + 1];
      if (despues && DE_LA_NEGOCIO_DESPUES.has(clave(despues.texto))) return;
      if (antes && DE_LA_NEGOCIO_ANTES.has(clave(antes.texto))) return;
      if ((despues && !despues.marcador && esDelCatalogo(`${p.texto} ${despues.texto}`)) || (antes && !antes.marcador && esDelCatalogo(`${antes.texto} ${p.texto}`)) || esDelCatalogo(p.texto)) return;
      if (AMBIGUAS.has(k) && !/^\p{Lu}/u.test(p.texto) && !deNombre(vecina(i, 1)) && !deNombre(vecina(i, -1))) return;
      salida += t.slice(hasta, p.desde) + m;
      hasta = p.desde + p.texto.length;
    });
    return salida + t.slice(hasta);
  }

  /** El texto para ella: cada [NOMBRE_n] con su nombre real. Uno que no conoce queda (la verificación lo rechaza). */
  restaurar(texto: string): string {
    return texto.replace(MARCADOR_NOMBRE, (m) => this.valores.get(m) ?? m);
  }

  /** Los argumentos de una herramienta (JSON en texto): cada [NOMBRE_n] con su valor real, escapado para JSON. */
  restaurarEnJson(argumentos: string): string {
    return argumentos.replace(MARCADOR_NOMBRE, (m) => {
      const v = this.valores.get(m);
      return v === undefined ? m : JSON.stringify(v).slice(1, -1);
    });
  }
}

/**
 * La respuesta a «¿tu nombre?»: cada tramo (entre comas, puntos, saltos, cifras o marcadores) de 2 a 5 palabras que no son
 * palabras corrientes («rosa pérez gómez, cc [DOC_1]» → «rosa pérez gómez»; «sí claro» o «más tarde» no). Pura.
 */
export function respuestaANombre(texto: string): string[] {
  const salida: string[] = [];
  for (const tramo of texto.split(/[,.;:!?¡¿()\n]|\[[A-Z]+(?:_\d+)?\]|\d+/)) {
    const ws = tramo.trim().split(/\s+/).filter(Boolean);
    const llenas = ws.filter((w) => !PARTICULAS.has(clave(w)));
    if (llenas.length < 2 || llenas.length > 5) continue;
    if (!ws.every((w) => /^[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*$/u.test(w))) continue;
    const corriente = (w: string) => clave(w).length < 2 || NO_NOMBRE.has(clave(w)) || COMUNES.has(clave(w)) || NO_ES_NOMBRE_SUELTO.has(clave(w)) || NO_SON_NOMBRES.has(clave(w));
    if (llenas.some(corriente) || esDelCatalogo(tramo)) continue;
    salida.push(tramo.trim());
  }
  return salida;
}
