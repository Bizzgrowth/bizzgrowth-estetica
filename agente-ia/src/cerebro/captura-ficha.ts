/*
 * ───: lo que ella escribe de sí misma, leído por el CÓDIGO y puesto en su ficha ─────────────────────
 *
 * Falla de producción (conversaciones 5290 y 5304, medida sin sus textos): el cliente escribió su nombre
 * completo en un mensaje suelto y después lo que quería («líneas de expresión», «plan premium para frente y patas de gallina»). La
 * IA respondió bien, pero en la ficha del lead solo quedó el nombre del perfil de WhatsApp: nombres, apellidos, documento,
 * correo, fecha de nacimiento y servicio de interés, vacíos. Y en la 5290 la IA la llamó «Expresiones». Además, quien
 * manda todos sus datos en un mensaje («un formulario ya todo lleno», con o sin «Nombre:») recibía el aviso de datos y nada
 * quedaba en su ficha. La causa: todo dependía de que el modelo llamara registrar_datos (no siempre lo hace con un nombre
 * suelto, y un nombre que nada reconoce le llegaba en claro), registrar_datos solo conoce nombre, documento y edad, y la
 * fecha de nacimiento no se escribía en la ficha.
 *
 * Aquí, antes de la primera llamada al modelo, el código lee con reglas fijas lo que ella escribió en este turno (en claro,
 * solo en memoria) y devuelve cada dato con su campo: nombres y apellidos, tipo y número de documento, fecha de nacimiento,
 * edad, celular, correo, ciudad y dirección. Quien llama los escribe en su ficha del CRM (fuente «cliente»: lo dijo ella y
 * lo llenó la IA) y los pone en los datos del turno, así:
 *  · el modelo ve el nombre como [NOMBRE_n] (nunca el real) y sabe que ya está: no lo vuelve a pedir y la llama por él;
 *  · el documento, el correo, el celular, la fecha y la dirección ya salían como [DOC_n], [CORREO_n]… y ahora además
 *    quedan guardados sin depender del modelo.
 *
 * Reglas (sin listas de nombres más allá de los nombres de pila):
 *  · con etiqueta («Nombre:», «Cédula:», «Correo:», «Fecha de nacimiento:», «Ciudad:», «Dirección:»…), cada valor a su
 *    campo si tiene su forma;
 *  · sin etiqueta, por su forma: un correo, un celular, un documento con su tipo delante («CC 52…»), una fecha
 *    de nacimiento con «nací» o un año de hace 10 o más, una dirección postal; si el mensaje trae varios datos (un
 *    «formulario»), también un número de documento solo, una ciudad conocida y la línea del nombre;
 *  · el nombre: tras «me llamo», «mi nombre es», «soy» o con etiqueta; o un tramo que es solo un nombre y la lista de
 *    nombres de pila lo separa con certeza en nombres y apellidos («Laura Gómez»); si el agente le acababa de pedir el
 *    nombre, también uno de dos o cuatro palabras;
 *  · nunca una palabra de un servicio o de una zona («Expresiones», «Frente», «Patas»), un saludo, el negocio ni una
 *    palabra corriente: eso no es un nombre.
 * No captura nada si habla de otra persona (la cita es para su hija, su mamá…): eso lo lleva el modelo. Puro.
 */
import { COMUNES, DIRECCION_POSTAL, esDelCatalogo, NO_NOMBRE } from '../llm/seudonimizar';
import type { DatosAgendaExtraidos, TipoDocumento } from '../llm/extractor-agenda';
import { noEsNombre } from '../motor/palabras-que-no-son-nombre';
import { normalizar } from '../motor/salida';
import { edadEnFecha, fusionarDatosAgenda, nombrePropio, normalizarDocumento, validarDatosAgenda, type DatosValidados } from '../motor/validar-datos';
import type { EstadoCerebro } from './estado';
import { leerFicha, type FichaLeida, type FuenteFichaCrm, type PersonaFicha } from './ficha';
import { servicioElegido, servicioVerificado } from './politica-datos';
import { esNombreDePila, separarNombreCompleto } from './nombres-de-pila';
import { ANIOS_FECHA_DE_NACIMIENTO, fechaIsoEscrita } from './seudonimiza';

/** Lo que el código leyó de lo que ella escribió, cada dato en su campo (los de la ficha del CRM). */
export interface DatosCapturados {
  nombres?: string;
  apellidos?: string;
  tipoDocumento?: TipoDocumento;
  numeroDocumento?: string;
  /** AAAA-MM-DD. */
  fechaNacimiento?: string;
  edad?: number;
  /** 10 cifras que empiezan por 3. */
  celular?: string;
  correo?: string;
  ciudad?: string;
  direccion?: string;
}
export type CampoCapturado = keyof DatosCapturados;
export const CAMPOS_CAPTURADOS: readonly CampoCapturado[] = ['nombres', 'apellidos', 'tipoDocumento', 'numeroDocumento', 'fechaNacimiento', 'edad', 'celular', 'correo', 'ciudad', 'direccion'];

export interface Captura {
  datos: DatosCapturados;
  /** El mensaje traía varios datos juntos (con etiquetas o sin ellas). */
  formulario: boolean;
  /** No se capturó nada por prudencia: los datos pueden ser de otra persona, */
  omitida: 'otra_persona' | null;
}

/**
 * Palabras de un servicio, de una zona o de lo que se quiere mejorar: nunca son un nombre (la 5290: «Expresiones»).
 * Sin tildes y en minúscula.
 */
const DE_SERVICIO: ReadonlySet<string> = new Set(
  `
expresion expresiones linea lineas frente ojos ojo
ceja cejas labio labios boca cara rostro facial faciales cuello escote manos mano piel poros cicatriz
cicatrices acne grasa
marioneta marionetas codigo barras sonrisa encias axilas sudor plan premium plan premium plan base
base betacal alfavit complemento complementos plan completo plan especial plan base plan de cuidado limpieza plan mensual
servicio mensual plan avanzado plan integral plan personalizado perfilado armonizacion plan mensual
microagujas dermapen hidrafacial asesoria servicio servicios tratamiento tratamientos zona zonas consulta cita
precio precios informacion info promocion promociones
`
    .split(/\s+/)
    .filter(Boolean),
);
/** Ciudades y municipios frecuentes (para la ciudad sin etiqueta dentro de un «formulario»). Sin tildes. */
const CIUDADES: ReadonlySet<string> = new Set(
  [
    'medellin', 'cali', 'barranquilla', 'cartagena', 'bucaramanga', 'pereira', 'manizales', 'ibague',
    'villavicencio', 'cucuta', 'pasto', 'armenia', 'santa marta', 'tunja', 'monteria', 'sincelejo', 'valledupar', 'popayan',
    'riohacha', 'florencia', 'yopal', 'quibdo', 'leticia', 'soacha', 'chia', 'zipaquira', 'cajica', 'funza', 'mosquera', 'madrid',
    'facatativa', 'fusagasuga', 'girardot', 'sopo', 'tocancipa', 'cota', 'la calera', 'tabio', 'tenjo', 'sibate', 'envigado',
    'itagui', 'bello', 'rionegro', 'sabaneta', 'palmira', 'jamundi', 'soledad', 'floridablanca', 'giron', 'piedecuesta', 'dosquebradas',
    'duitama', 'sogamoso', 'barrancabermeja', 'tulua', 'buga', 'cartago', 'apartado', 'turbo', 'ocana', 'pamplona', 'chiquinquira',
  ],
);
const DE_LA_NEGOCIO: ReadonlySet<string> = new Set(['ejemplo', 'negocio ejemplo', 'negocio']);
const PARTICULAS: ReadonlySet<string> = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'san', 'santa']);
const clave = (p: string) => normalizar(p).replace(/[^a-z]/g, '');

/** ¿Es una palabra de un servicio o de una zona (nunca un nombre)? Pura. */
export function esPalabraDeServicio(palabra: string): boolean {
  return DE_SERVICIO.has(clave(palabra));
}

/** ¿Lleva el texto alguna palabra de un servicio o de una zona? Pura. */
export function llevaPalabraDeServicio(texto: string): boolean {
  return normalizar(texto)
    .split(/[^a-z]+/)
    .some((p) => p && DE_SERVICIO.has(p));
}

/** Las palabras de un posible nombre, o `null` si no lo es (solo letras, de 1 a 5 sin partículas, ninguna corriente). Pura. */
function palabrasDeNombre(texto: string): string[] | null {
  const t = texto.replace(/^[\s\-•*:]+|[\s\-•*.,;:!?¡¿)(]+$/g, '').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 80) return null;
  const ws = t.split(' ');
  if (!ws.every((w) => /^[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*$/u.test(w))) return null;
  const llenas = ws.filter((w) => !PARTICULAS.has(clave(w)));
  if (llenas.length < 1 || llenas.length > 5) return null;
  if (DE_LA_NEGOCIO.has(normalizar(t)) || llenas.some((w) => DE_LA_NEGOCIO.has(clave(w)))) return null;
  const corriente = (w: string) => {
    const k = clave(w);
    return k.length < 2 || DE_SERVICIO.has(k) || NO_NOMBRE.has(k) || COMUNES.has(k) || CIUDADES.has(k);
  };
  if (llenas.some(corriente) || noEsNombre(t) || esDelCatalogo(t)) return null;
  return ws;
}

/**
 * Nombres y apellidos de un nombre completo. `seguro`: solo si la lista de pila lo separa con certeza; si no, también la
 * forma colombiana con 2 (1 + 1) o 4 palabras (2 + 2), y una sola palabra que es un nombre de pila (solo el nombre).
 */
function separar(ws: string[], seguro: boolean): { nombres: string; apellidos?: string } | null {
  const s = separarNombreCompleto(ws);
  if (s) return { nombres: nombrePropio(s.nombres.join(' ')), apellidos: nombrePropio(s.apellidos.join(' ')).replace(/\b(De|Del|La|Las|Los|Y)\b/g, (m) => m.toLowerCase()) };
  if (seguro) return null;
  const llenas = ws.filter((w) => !PARTICULAS.has(clave(w)));
  if (ws.length === 1) return esNombreDePila(ws[0]!) ? { nombres: nombrePropio(ws[0]!) } : null;
  if (llenas.length !== ws.length) return null;
  if (ws.length === 2) return { nombres: nombrePropio(ws[0]!), apellidos: nombrePropio(ws[1]!) };
  if (ws.length === 4) return { nombres: nombrePropio(ws.slice(0, 2).join(' ')), apellidos: nombrePropio(ws.slice(2).join(' ')) };
  return null;
}

/** «cc», «cédula», «C.C.», «tarjeta de identidad», «pasaporte»… → su tipo. Pura. */
function tipoDe(texto: string): TipoDocumento | null {
  const t = normalizar(texto).replace(/[.\s]/g, '');
  if (/^(?:cc|cedula|ceduladeciudadania|cedulaciudadania|cedulacolombiana)$/.test(t)) return 'CC';
  if (/^(?:ce|ceduladeextranjeria|cedulaextranjeria)$/.test(t)) return 'CE';
  if (/^(?:ti|tarjetadeidentidad|tarjetaidentidad)$/.test(t)) return 'TI';
  if (/^(?:rc|registrocivil)$/.test(t)) return 'RC';
  if (/^(?:pa|pasaporte)$/.test(t)) return 'PA';
  if (/^(?:ppt|permisodeproteccion\w*)$/.test(t)) return 'PPT';
  return null;
}
const TIPO_DELANTE = String.raw`c\.?\s?c\.?|c[eé]dula(?:\s+de\s+(?:ciudadan[ií]a|extranjer[ií]a))?|c\.?\s?e\.?|t\.?\s?i\.?|tarjeta\s+de\s+identidad|r\.?\s?c\.?|registro\s+civil|pasaporte|ppt`;
const DOC_CON_TIPO = new RegExp(String.raw`(?<![\p{L}\d])(${TIPO_DELANTE})\s*(?:n[oº°]\.?|n[uú]mero|#|:)?\s*([A-Za-z]{0,3}\d[\d.\s'’-]{3,16}\d)(?![\d])`, 'iu');

/** Un número de documento válido para su tipo (o sin tipo: 6 a 10 cifras), nunca un celular, un fijo ni un valor en pesos. */
function documentoValido(crudo: string, tipo: TipoDocumento | null): string | null {
  const n = normalizarDocumento(crudo);
  if (/^(?:57)?3\d{9}$/.test(n) || /^(?:57)?60\d{8}$/.test(n) || /^\d{1,4}000$/.test(n)) return null;
  const formas: Record<TipoDocumento, RegExp> = { CC: /^\d{6,10}$/, CE: /^\d{5,10}$/, TI: /^\d{8,11}$/, RC: /^\d{8,11}$/, PA: /^[A-Z0-9]{5,15}$/, PPT: /^[A-Z0-9]{5,15}$/ };
  return (tipo ? formas[tipo] : /^\d{6,10}$/).test(n) ? n : null;
}

const CORREO = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.[\p{L}]{2,}/u;
const CELULAR = /(?<![\d+])(?:\+?\s?57[\s.-]?)?(3\d{2})[\s.-]?(\d{3})[\s.-]?(\d{4})(?!\d)/;
const CONTEXTO_NACIMIENTO = /(?:nac[ií]|naci[oó]|nacid[oa]|nacimiento|f\.?\s?nac|cumplea[nñ]os)/i;

/** Una fecha de nacimiento escrita (sin «nací» delante, con un año de hace 10 o más) en AAAA-MM-DD, o `null`. */
function fechaDeNacimiento(texto: string, hoy: string, conContexto: boolean): string | null {
  const limpio = texto.replace(/^\D*?(?=\d|enero|febrero|marzo|abril|mayo|junio|julio|agosto|sep|octubre|noviembre|diciembre)/i, '').replace(/[.,;\s]+$/, '');
  const iso = fechaIsoEscrita(limpio);
  if (!iso) return null;
  const edad = edadEnFecha(iso, hoy);
  if (edad === null || edad < 1 || edad > 119) return null;
  if (!conContexto && edad < ANIOS_FECHA_DE_NACIMIENTO) return null;
  return iso;
}

/** Las etiquetas de un «formulario» y su campo. La más larga primero. */
const ETIQUETAS: readonly [string, string][] = [
  ['nombreCompleto', String.raw`nombres?\s+(?:y|e)\s+apellidos?|nombre\s+completo|nombres?\s+completos?`],
  ['segundoApellido', String.raw`segundo\s+apellido`],
  ['apellidos', String.raw`primer\s+apellido|apellidos?`],
  ['nombres', String.raw`primer\s+nombre|nombres?`],
  ['tipoDocumento', String.raw`tipo\s+(?:de\s+)?(?:documento|doc|identificaci[oó]n)`],
  ['fechaNacimiento', String.raw`fecha\s+(?:de\s+)?nacimiento|f\.?\s?(?:de\s+)?nac(?:imiento)?\.?|nacimiento|cumplea[nñ]os`],
  ['documento', String.raw`(?:n[uú]mero|no\.?|nro\.?|n[oº°])?\s*(?:de\s+)?(?:documento(?:\s+de\s+identidad)?|identificaci[oó]n|${TIPO_DELANTE}|doc)`],
  ['edad', String.raw`edad`],
  ['correo', String.raw`correo(?:\s+electr[oó]nico)?|e-?\s?mail|mail`],
  ['celular', String.raw`(?:n[uú]mero\s+de\s+)?(?:celular|cel|tel[eé]fono(?:\s+celular)?|tel|whats\s?app|wpp|m[oó]vil|contacto)`],
  ['ciudad', String.raw`ciudad(?:\s+de\s+residencia)?|municipio`],
  ['direccion', String.raw`direcci[oó]n(?:\s+de\s+residencia)?|dir|domicilio`],
];
const ETIQUETA = new RegExp(String.raw`(?<![\p{L}\d])(${ETIQUETAS.map(([, p]) => `(?:${p})`).join('|')})\s*[:=]\s*`, 'giu');
const tipoDeEtiqueta = (etiqueta: string): string | null => ETIQUETAS.find(([, p]) => new RegExp(`^(?:${p})$`, 'iu').test(etiqueta.trim()))?.[0] ?? null;

/** Habla de otra persona: la cita o los datos pueden ser de ella (su hija, su mamá…). */
const OTRA_PERSONA =
  /\b(?:mi|mis|de mi|para mi|a mi)\s+(?:hija|hijo|hijas|hijos|mama|mami|madre|papa|papi|padre|esposo|esposa|novio|novia|amiga|amigo|hermana|hermano|sobrina|sobrino|nieta|nieto|tia|tio|prima|primo|abuela|abuelo|suegra|suegro|cunada|cunado|pareja|bebe|nina|nino|hijastra|hijastro)\b|\bpara otra persona\b|\ba nombre de\b|\bno es para mi\b/;
/** Los datos son de un tercero: «ella se llama…», «su nombre es…», «tiene 62 años», «nació…», «sus datos». */
const TERCERA_PERSONA = /\b(?:se llama|su nombre(?: completo)? es|sus datos|los datos de (?:ella|el)|de ella|ella tiene|el tiene|tiene \d{1,3} anos|nacio)\b/;

/** Lo que se lee de lo que ELLA escribió en este turno. `pidioNombre`: el agente le acababa de preguntar su nombre. Pura. */
export function capturarDatosEscritos(mensajes: readonly string[], o: { pidioNombre?: boolean; hoy: string; anteriores?: readonly string[] }): Captura {
  const datos: DatosCapturados = {};
  const todo = mensajes.join('\n');
  const n = normalizar(todo);
  const vacia = (omitida: Captura['omitida']): Captura => ({ datos: {}, formulario: false, omitida });
  if (!todo.trim()) return vacia(null);
  let segundoApellido: string | null = null;
  let completo: string[] | null = null;
  let etiquetados = 0;

  const ponerNombre = (ws: string[] | null, seguro: boolean) => {
    if (!ws || datos.nombres) return;
    const s = separar(ws, seguro);
    if (!s) return;
    datos.nombres = s.nombres;
    if (s.apellidos) datos.apellidos = s.apellidos;
  };

  for (const mensaje of mensajes) {
    // 1. Con etiqueta: cada valor, hasta la siguiente etiqueta o el fin de la línea.
    const marcas = [...mensaje.matchAll(ETIQUETA)].map((m) => ({ desde: m.index ?? 0, hasta: (m.index ?? 0) + m[0].length, tipo: tipoDeEtiqueta(m[1] ?? '') }));
    let sinEtiqueta = mensaje;
    for (let i = 0; i < marcas.length; i += 1) {
      const m = marcas[i]!;
      // El valor llega hasta la siguiente etiqueta o el fin de la línea; el de un nombre o una ciudad, también hasta una coma
      // («Nombre: Ana Pérez, CC 52…»). La dirección puede llevar comas («Calle 1 # 2-3, apto 4»).
      const cortes = [mensaje.indexOf('\n', m.hasta), ...(m.tipo && ['nombreCompleto', 'nombres', 'apellidos', 'segundoApellido', 'ciudad'].includes(m.tipo) ? [mensaje.indexOf(',', m.hasta), mensaje.indexOf(';', m.hasta)] : [])];
      const fin = Math.min(marcas[i + 1]?.desde ?? mensaje.length, ...cortes.filter((x) => x >= 0));
      const valor = mensaje.slice(m.hasta, fin).replace(/[\s,;|•*-]+$/g, '').trim();
      sinEtiqueta = sinEtiqueta.replace(mensaje.slice(m.desde, fin), '\n');
      if (!valor || !m.tipo) continue;
      etiquetados += 1;
      switch (m.tipo) {
        case 'nombreCompleto':
          completo = palabrasDeNombre(valor);
          break;
        case 'nombres': {
          const ws = palabrasDeNombre(valor);
          if (ws && !datos.nombres) {
            // «Nombre: Laura Gómez» (sin otra etiqueta de apellidos): es el nombre completo.
            if (ws.length >= 2 && !marcas.some((x) => x.tipo === 'apellidos')) completo = ws;
            else datos.nombres = nombrePropio(ws.join(' '));
          }
          break;
        }
        case 'apellidos': {
          const ws = palabrasDeNombre(valor);
          if (ws && !datos.apellidos) datos.apellidos = nombrePropio(ws.join(' ')).replace(/\b(De|Del|La|Las|Los|Y)\b/g, (x) => x.toLowerCase());
          break;
        }
        case 'segundoApellido': {
          const ws = palabrasDeNombre(valor);
          if (ws) segundoApellido = nombrePropio(ws.join(' '));
          break;
        }
        case 'tipoDocumento': {
          const t = tipoDe(valor);
          if (t) datos.tipoDocumento = t;
          break;
        }
        case 'documento': {
          const conTipo = DOC_CON_TIPO.exec(valor);
          const tipoEtiqueta = tipoDe(mensaje.slice(m.desde, m.hasta).replace(/[:=\s]+$/, '').replace(/^(?:n[uú]mero|no\.?|nro\.?|n[oº°])\s*(?:de\s+)?/i, ''));
          const tipo = conTipo ? tipoDe(conTipo[1]!) : tipoEtiqueta;
          const numero = documentoValido(conTipo ? conTipo[2]! : valor, tipo ?? datos.tipoDocumento ?? null);
          if (numero) {
            datos.numeroDocumento = numero;
            if (tipo) datos.tipoDocumento = tipo;
          }
          break;
        }
        case 'fechaNacimiento': {
          const f = fechaDeNacimiento(valor, o.hoy, true);
          if (f) datos.fechaNacimiento = f;
          break;
        }
        case 'edad': {
          const e = /^(\d{1,3})\b/.exec(valor);
          if (e && Number(e[1]) >= 1 && Number(e[1]) <= 119) datos.edad = Number(e[1]);
          break;
        }
        case 'correo': {
          const c = CORREO.exec(valor);
          if (c) datos.correo = c[0].toLowerCase();
          break;
        }
        case 'celular': {
          const c = CELULAR.exec(valor);
          if (c) datos.celular = `${c[1]}${c[2]}${c[3]}`;
          break;
        }
        case 'ciudad': {
          const ws = valor.replace(/[.,;]+$/, '').trim();
          if (/^[\p{L}\p{M} .'-]{2,60}$/u.test(ws)) datos.ciudad = nombrePropio(ws);
          break;
        }
        case 'direccion':
          if (valor.length >= 5 && valor.length <= 120 && /\d/.test(valor)) datos.direccion = valor.replace(/\s+/g, ' ');
          break;
      }
    }

    // 2. Sin etiqueta: por su forma, tramo por tramo (líneas, comas, punto y coma).
    const tramos = sinEtiqueta
      .split(/\n|;|\||,(?!\s*(?:apto|apartamento|apt|interior|int|torre|casa|bloque|piso|oficina|local)\b)/i)
      .map((t) => t.trim())
      .filter(Boolean);
    const candidatosNombre: string[][] = [];
    const ciudadesSueltas: string[] = [];
    const numerosSueltos: string[] = [];
    let conForma = 0;
    for (const t of tramos) {
      const c = CORREO.exec(t);
      if (c) {
        if (!datos.correo) datos.correo = c[0].toLowerCase();
        conForma += 1;
        continue;
      }
      const d = DOC_CON_TIPO.exec(t);
      if (d) {
        const tipo = tipoDe(d[1]!);
        const numero = documentoValido(d[2]!, tipo);
        if (numero && !datos.numeroDocumento) {
          datos.numeroDocumento = numero;
          if (tipo) datos.tipoDocumento = tipo;
        }
        conForma += 1;
        continue;
      }
      const f = fechaDeNacimiento(t, o.hoy, CONTEXTO_NACIMIENTO.test(t));
      if (f) {
        if (!datos.fechaNacimiento) datos.fechaNacimiento = f;
        conForma += 1;
        continue;
      }
      const cel = CELULAR.exec(t);
      if (cel && t.replace(/\D/g, '').length <= 12) {
        if (!datos.celular) datos.celular = `${cel[1]}${cel[2]}${cel[3]}`;
        conForma += 1;
        continue;
      }
      DIRECCION_POSTAL.lastIndex = 0;
      const dir = DIRECCION_POSTAL.exec(t);
      DIRECCION_POSTAL.lastIndex = 0;
      if (dir && dir[0].length >= t.length * 0.5 && t.length <= 120) {
        if (!datos.direccion) datos.direccion = t.replace(/^(?:vivo en|mi direcci[oó]n es)\s+/i, '').replace(/\s+/g, ' ');
        conForma += 1;
        continue;
      }
      // «tengo 30 años» solo, o seguido de otra frase en el mismo tramo («tengo 30 años. ¿Tienen parqueadero?»).
      const edad = /^(?:tengo\s+)?(\d{1,3})\s*a(?:ñ|n)os(?:\s*[.!?¿¡]|$)/i.exec(t);
      if (edad) {
        const e = Number(edad[1]);
        if (e >= 1 && e <= 119 && datos.edad === undefined) datos.edad = e;
        conForma += 1;
        continue;
      }
      if (/^\d[\d.\s'’-]{4,14}\d$/.test(t)) {
        numerosSueltos.push(t);
        continue;
      }
      if (CIUDADES.has(normalizar(t).replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim())) {
        ciudadesSueltas.push(t);
        continue;
      }
      // El nombre en una frase: «me llamo…», «mi nombre es…», «soy…» (con un nombre de pila), «te escribe…».
      const frase = /(?:^|\s)(me\s+llamo|mi\s+nombre\s+es|soy|te\s+escribe|le\s+escribe|les\s+escribe|habla)\s+(.+)$/iu.exec(t);
      if (frase) {
        const cola = frase[2]!.split(/\s+/);
        // Las palabras de nombre seguidas, hasta la primera que no lo es («soy Laura Gómez y quiero…» → «Laura Gómez»).
        const ws: string[] = [];
        for (const w of cola) {
          if (palabrasDeNombre(w) || (ws.length && PARTICULAS.has(clave(w)))) ws.push(w.replace(/[.,;:!?]+$/, ''));
          else break;
          if (/[.,;:!?]$/.test(w)) break;
        }
        while (ws.length && PARTICULAS.has(clave(ws[ws.length - 1]!))) ws.pop();
        // Tras «soy», solo con un nombre de pila («soy sorda», «soy nueva» no son nombres: IA28).
        if (ws.length && (!/^soy$/i.test(frase[1]!) || esNombreDePila(ws[0]!))) candidatosNombre.push(ws);
        continue;
      }
      const ws = palabrasDeNombre(t);
      if (ws) candidatosNombre.push(ws);
    }
    const varios = etiquetados >= 2 || conForma >= 2 || (conForma >= 1 && etiquetados >= 1);
    if (varios) {
      if (!datos.numeroDocumento) {
        for (const s of numerosSueltos) {
          const numero = documentoValido(s, datos.tipoDocumento ?? null);
          if (numero) {
            datos.numeroDocumento = numero;
            break;
          }
        }
      }
      if (!datos.ciudad && ciudadesSueltas[0]) datos.ciudad = nombrePropio(ciudadesSueltas[0]);
    }
    // El nombre: con certeza por la lista de pila; con el nombre pedido o en un formulario, también 2 o 4 palabras.
    for (const ws of candidatosNombre) ponerNombre(ws, !(o.pidioNombre || varios));
  }
  if (completo) {
    const s = separar(completo, false);
    if (s && !datos.nombres) {
      datos.nombres = s.nombres;
      if (s.apellidos && !datos.apellidos) datos.apellidos = s.apellidos;
    }
  }
  if (segundoApellido && datos.apellidos && !normalizar(datos.apellidos).includes(normalizar(segundoApellido))) datos.apellidos = `${datos.apellidos} ${segundoApellido}`;
  else if (segundoApellido && !datos.apellidos) datos.apellidos = segundoApellido;
  if (datos.fechaNacimiento && datos.edad === undefined) {
    const e = edadEnFecha(datos.fechaNacimiento, o.hoy);
    if (e !== null) datos.edad = e;
  }

  const hay = CAMPOS_CAPTURADOS.some((k) => datos[k] !== undefined);
  if (!hay) return vacia(null);
  // La cita o los datos pueden ser de otra persona: en este turno o en lo que ella escribió antes en la conversación
  // («quiero una asesoría para mi mamá» … «ella se llama Rosa…»). Eso lo lleva el modelo (beneficiario).
  const antes = normalizar((o.anteriores ?? []).join('\n'));
  if (OTRA_PERSONA.test(n) || TERCERA_PERSONA.test(n) || OTRA_PERSONA.test(antes)) return vacia('otra_persona');
  const cuantos = CAMPOS_CAPTURADOS.filter((k) => datos[k] !== undefined && k !== 'edad' && k !== 'tipoDocumento').length;
  return { datos, formulario: cuantos >= 3, omitida: null };
}

/** Cómo se nombra cada campo al modelo y al negocio (sin valores). */
export const NOMBRE_CAMPO_CAPTURADO: Readonly<Record<CampoCapturado, string>> = {
  nombres: 'nombre',
  apellidos: 'apellidos',
  tipoDocumento: 'tipo de documento',
  numeroDocumento: 'número de documento',
  fechaNacimiento: 'fecha de nacimiento',
  edad: 'edad',
  celular: 'celular',
  correo: 'correo',
  ciudad: 'ciudad',
  direccion: 'dirección',
};

/**
 * El aviso para el modelo (sin valores): qué quedó guardado de lo que ella escribió en este turno, para que no lo vuelva a
 * pedir y, si eran varios, se lo confirme en una frase. Pura.
 */
export function avisoDeCaptura(campos: readonly CampoCapturado[], formulario: boolean): string | null {
  const nombres = [...new Set(campos.filter((k) => k !== 'edad' || !campos.includes('fechaNacimiento')).map((k) => NOMBRE_CAMPO_CAPTURADO[k]))];
  if (!nombres.length) return null;
  // Corto: va en cada turno con datos nuevos y cuenta en el tamaño de la petición.
  const nombre = campos.includes('nombres') ? ' Llámala por su nombre (ESTADO).' : '';
  const confirma = formulario || nombres.length >= 3 ? ' Confírmale en una frase corta cuáles recibiste, sin repetir los datos.' : '';
  return `[Aviso del sistema] Ya registrados en su ficha: ${nombres.join(', ')}. No los pidas ni registres de nuevo.${nombre}${confirma}`;
}

/** Saludos o agradecimientos seguidos de la palabra con que se la llama («¡Hola, Expresiones!», «Gracias, Frente»). */
const SALUDOS = ['hola', 'holi', 'gracias', 'muchas gracias', 'mucho gusto', 'un gusto', 'encantad[ao]', 'bienvenid[ao]', 'perfecto', 'listo', 'claro', 'con gusto', 'qu[eé] bien', 'genial', String.raw`buen[oa]s?(?:\s+(?:d[ií]as|tardes|noches))?`]
  // La primera letra en mayúscula o minúscula (sin la bandera «i», que haría que \p{Lu} aceptara minúsculas).
  .map((w) => w.replace(/^\p{L}/u, (c) => `[${c.toUpperCase()}${c}]`))
  .join('|');
const VOCATIVO = new RegExp(String.raw`(?:^|[¡!.?\n]\s*)(?:${SALUDOS})[,\s]+(\p{Lu}[\p{L}\p{M}]+)(?=\s*[,!.?¿¡]|\s*$)|^(\p{Lu}[\p{L}\p{M}]+),\s`, 'gmu');

/**
 * (la 5290: la IA la llamó «Expresiones»): la palabra con que la respuesta llama a la persona, si es una palabra de un
 * servicio o de una zona (no es su nombre), o `null`. Los marcadores [NOMBRE_n] no cuentan. Pura.
 */
export function tratoConPalabraDeServicio(texto: string): string | null {
  for (const m of texto.matchAll(VOCATIVO)) {
    const palabra = m[1] ?? m[2];
    if (palabra && esPalabraDeServicio(palabra)) return palabra;
  }
  return null;
}

/** La respuesta sin esa palabra como trato («¡Hola, Expresiones!» → «¡Hola!»). Pura. */
export function sinTratoDeServicio(texto: string): string {
  const limpio = texto.replace(VOCATIVO, (todo: string, a?: string, b?: string) => {
    const palabra = a ?? b;
    if (!palabra || !esPalabraDeServicio(palabra)) return todo;
    if (b) return '';
    return todo.replace(new RegExp(String.raw`[,\s]+${palabra}`, 'u'), '');
  });
  // «Expresiones, te cuento…» → «Te cuento…».
  return limpio.replace(/^(\s*)(\p{Ll})/u, (_m, esp: string, letra: string) => `${esp}${letra.toLocaleUpperCase('es')}`);
}

//*****************************************//
//****  Escribirlo en su ficha           ****//
//*****************************************//

/** Lo que quedó de la captura del turno. */
export interface ResultadoCaptura {
  /** Los datos del turno con lo capturado (lo que ya tenía no se cambia: una corrección la registra el modelo). */
  datos: DatosValidados | null;
  /** La ficha después de escribir (lo que falta y los campos, al día); la de antes si no se escribió. */
  ficha: FichaLeida | null;
  /** Lo que quedó registrado (en los datos del turno o en su ficha), sin valores. */
  aceptados: CampoCapturado[];
  /** Los campos de los datos de la agenda que cambiaron (para el registro del turno). */
  aceptadosDatos: string[];
  /** Lo que el CRM rechazó, con su mensaje (sin valores). */
  rechazados: { campo: string; motivo: string }[];
  formulario: boolean;
}

const CAMPOS_DE_DATOS = ['nombres', 'apellidos', 'tipoDocumento', 'numeroDocumento', 'edad', 'fechaNacimiento'] as const;
const CAMPOS_SOLO_FICHA = ['celular', 'correo', 'ciudad', 'direccion'] as const;

/**
 * lee lo que ella escribió en este turno (`capturarDatosEscritos`), lo une con lo que ya se sabía (solo llena lo que
 * falta: una corrección la registra el modelo con registrar_datos) y lo escribe en su ficha del CRM, con fuente «cliente»
 * (lo dijo ella; lo llenó la IA) y el mensaje del turno. Sin persona del CRM o en «Probar» (simulado), solo en los datos del
 * turno. `null`: nada que capturar, o era de otra persona o de una menor (eso lo lleva el modelo). Nunca lanza.
 */
export async function guardarCaptura(p: {
  mensajes: readonly string[];
  /** Lo que ella escribió antes en la conversación (el historial reciente): si habló de otra persona, no se captura. */
  anteriores?: readonly string[];
  pidioNombre: boolean;
  hoy: string;
  datos: DatosValidados | null;
  ficha: FichaLeida | null;
  persona: PersonaFicha | null;
  fuente: FuenteFichaCrm;
  conversacionId: string;
  mensajeId: string | null;
  simulado: boolean;
}): Promise<ResultadoCaptura | null> {
  const captura = capturarDatosEscritos(p.mensajes, { pidioNombre: p.pidioNombre, hoy: p.hoy, ...(p.anteriores ? { anteriores: p.anteriores } : {}) });
  if (captura.omitida) return null;
  const c = captura.datos;
  const antes = p.datos;
  // Solo lo que falta en los datos del turno.
  const leidos: DatosAgendaExtraidos = { nombres: null, apellidos: null, tipoDocumento: null, numeroDocumento: null, edad: null, fechaNacimiento: null, datosDe: 'ella', eleccion: null, servicio: null, correccion: false, ambiguo: false };
  if (c.nombres && !antes?.nombres) leidos.nombres = c.nombres;
  if (c.apellidos && !antes?.apellidos) leidos.apellidos = c.apellidos;
  if (c.numeroDocumento && !antes?.numeroDocumento) {
    leidos.numeroDocumento = c.numeroDocumento;
    leidos.tipoDocumento = c.tipoDocumento ?? null;
  } else if (c.tipoDocumento && !antes?.tipoDocumento && antes?.numeroDocumento && antes.numeroDocumento === c.numeroDocumento) leidos.tipoDocumento = c.tipoDocumento;
  const sinEdad = antes?.edad === null || antes?.edad === undefined;
  if (c.fechaNacimiento && !antes?.fechaNacimiento && (sinEdad || antes!.edad === c.edad)) leidos.fechaNacimiento = c.fechaNacimiento;
  if (c.edad !== undefined && sinEdad) leidos.edad = c.edad;
  const validados = validarDatosAgenda(leidos, p.hoy, { sinLexico: true });
  const unidos = fusionarDatosAgenda(antes, validados, p.hoy);
  const cambiados = CAMPOS_DE_DATOS.filter((k) => unidos[k] !== null && unidos[k] !== undefined && unidos[k] !== (antes?.[k] ?? null));
  // Lo que solo vive en la ficha: si la ficha todavía no lo tiene.
  const extra = CAMPOS_SOLO_FICHA.filter((k) => c[k] !== undefined && !p.ficha?.campos[k]);
  if (!cambiados.length && !extra.length) return null;
  const campos = [...cambiados.map((k) => ({ campo: k, valor: String(unidos[k]) })), ...extra.map((k) => ({ campo: k, valor: String(c[k]) }))];
  let ficha = p.ficha;
  const rechazados: { campo: string; motivo: string }[] = [];
  let escritos: string[] = [];
  if (p.persona && p.fuente.actualizarFichaIa && !p.simulado) {
    try {
      const r = leerFicha(
        await p.fuente.actualizarFichaIa({
          persona: p.persona,
          campos: campos.map((x) => ({ ...x, fuente: 'cliente', chatwootConversacionId: p.conversacionId, chatwootMensajeId: p.mensajeId, turnoId: null })),
        }),
      );
      if (r) {
        for (const x of r.rechazados) rechazados.push({ campo: x.campo, motivo: `el CRM no lo acepta: ${x.mensaje}` });
        // La ficha del turno: la nueva (campos y lo que falta), con las reservas que trajo la lectura.
        ficha = { ...r, ...(p.ficha?.reservas ? { reservas: p.ficha.reservas } : {}) };
        escritos = campos.map((x) => x.campo).filter((k) => !r.rechazados.some((y) => y.campo === k));
      }
    } catch {
      // Sin el CRM, lo de los datos del turno sigue (como registrar_datos); lo que solo vive en la ficha no queda.
    }
  }
  const aceptadosDatos = cambiados.filter((k) => !rechazados.some((r) => r.campo === k));
  const final: DatosValidados = { ...unidos };
  for (const r of rechazados) if ((CAMPOS_DE_DATOS as readonly string[]).includes(r.campo)) (final as unknown as Record<string, unknown>)[r.campo] = antes?.[r.campo as (typeof CAMPOS_DE_DATOS)[number]] ?? null;
  const aceptados = [...aceptadosDatos, ...extra.filter((k) => escritos.includes(k))] as CampoCapturado[];
  if (!aceptados.length) return null;
  return { datos: aceptadosDatos.length ? final : antes, ficha, aceptados, aceptadosDatos, rechazados, formulario: captura.formulario };
}

/** ¿Le acababa de pedir el agente su nombre? («¿Con quién tengo el gusto?», «¿cómo te llamas?», «tu nombre»). Pura. */
export function pidioElNombre(preguntaDelAgente: string | null | undefined): boolean {
  const t = normalizar(preguntaDelAgente ?? '');
  return /\bnombres?\b|\bcon quien tengo el gusto\b|\bcomo te llamas\b|\bcomo se llama\b|\bcon quien hablo\b|\bwhat(?:'s| is) your name\b/.test(t);
}

/**
 * el servicio del catálogo que la IA identificó con certeza (verificado con el catálogo), para la ficha como de
 * la IA (fuente «agente»), y así enlazar el servicio de interés del lead. No si ella ya lo eligió (ese va como suyo),
 * si la ficha ya tiene uno de ella o del equipo, si ya se escribió ese mismo o con una cita para otra persona. `null`: nada que escribir. Pura.
 *
 * (evidencia v2, caso 3: «algo para mejorar mis ventas»): el servicio lo elige ella; buscarlo nunca escribe en la ficha.
 * Solo va si ELLA lo nombró en lo que escribió (`textosDeElla`: la palabra que lo encabeza en el catálogo, «plan premium» de
 * «Plan premium»); lo que el modelo dedujo de lo que quiere mejorar («ventas», «costos») no se registra.
 */
export function servicioParaLaFicha(
  estado: Pick<EstadoCerebro, 'servicio' | 'servicioCatalogo' | 'servicioElegido' | 'servicioIdentificadoEnFicha' | 'paraOtraPersona'>,
  ficha: FichaLeida | null,
  textosDeElla: readonly string[],
): string | null {
  if (estado.paraOtraPersona) return null;
  const v = servicioVerificado(estado);
  if (!v || servicioElegido(estado) || estado.servicioIdentificadoEnFicha === v) return null;
  if (!loNombro(v, textosDeElla)) return null;
  const actual = ficha?.campos['servicioInteres'];
  if (actual && actual.fuente !== 'agente') return null;
  return v;
}

/** ¿escribió ella la palabra que encabeza el nombre del catálogo («plan premium» de «Plan premium (tercio superior)»)? Pura. */
function loNombro(servicio: string, textos: readonly string[]): boolean {
  const cabeza = normalizar(servicio).replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9ñ]+/g, ' ').trim().split(' ')[0] ?? '';
  if (cabeza.length < 3) return false;
  return textos.some((t) => ` ${normalizar(t).replace(/[^a-z0-9ñ]+/g, ' ')} `.includes(` ${cabeza} `));
}
