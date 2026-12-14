import { randomUUID } from 'crypto';
import type { CifrasListaGuardada, MotivoFilaInvalida, ResumenListaCampana } from '../../comun/contratos';
import { LINEAS_EN_RESUMEN, MAXIMO_CARACTERES_LISTA, MAXIMO_FILAS_LISTA, TEXTO_FILA_INVALIDA } from '../../comun/contratos';
import type { BaseDatos } from '../../nucleo/base-datos';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { normalizarTelefono } from '../crm/telefono-normalizado';

/**
 * Público de una campaña desde una lista que sube el negocio.
 *
 * **Por qué.** La campaña «Temporada Alta» salió a ~800 personas desde una
 * herramienta externa por una línea y no entró en Chatwoot: la IA respondió sin
 * contexto. Para que el negocio mande sus campañas desde el CRM (y queden en
 * cada chat) tiene que poder cargar SUS listas, que no viven en el CRM.
 *
 * **Qué acepta.** Un CSV como el que exporta Excel o Google Sheets: separador
 * `;`, `,` o tabulador (el que más aparece en la primera línea), con o sin
 * encabezado, con BOM, comillas de Excel (`"Pérez; Ana"`, `""`), un apóstrofo
 * delante del número (`'3001234567`) o un `.0` detrás. Columnas: el teléfono y,
 * opcional, el nombre. Con encabezado se reconocen por su nombre («teléfono»,
 * «celular», «whatsapp», «número»…; «nombre», «cliente», «cliente»…); sin él,
 * la columna del teléfono es la que más filas tiene con forma de teléfono.
 *
 * **Qué es un número válido.** Un celular colombiano: se normaliza con
 * `normalizarTelefono` (`crm/telefono-normalizado.ts`, el mismo que calcula el
 * `telefono_hash` de leads y clientes en todo el CRM) y tiene que quedar
 * `+573` + 9 cifras (+57 / 57 / 10 cifras que empiezan por 3). Un fijo, un
 * número de otro país, una notación científica de Excel (cifras perdidas) no valen.
 *
 * **Qué nunca sale.** Ningún teléfono ni nombre en el resumen, en los registros
 * ni en la auditoría: solo líneas del archivo y cifras.
 *
 * **Qué no cambia.** Las exclusiones (`campanas-exclusiones.ts`) van encima de
 * la lista igual que de cualquier otro público: estar en el archivo no da
 * consentimiento ni autorización comercial.
 */

/**
 * Comienzo de `leads.utm_campana` de los leads que crea la carga de una lista («Lista: <nombre>»). Con origen `otro`,
 * dice que la persona no escribió: la exclusión «espera respuesta» no se le aplica con la plantilla de autorización
 * (`campanas-exclusiones.ts`).
 */
export const PREFIJO_CAMPANA_LISTA = 'Lista: ';

/** Nombre guardado de una persona nueva que llegó sin nombre: `primerNombre` no lo acepta y {{1}} no sale con él. */
export const NOMBRE_SIN_NOMBRE = '(sin nombre)';

const ENCABEZADO_TELEFONO = /^(tel|telefono|telefonos|celular|celulares|cel|movil|whatsapp|whats|wa|numero|numeros|num|phone|mobile|contacto)\b/;
const ENCABEZADO_NOMBRE = /^(nombre|nombres|name|cliente|cliente|persona|nombre completo)\b/;
/** («Cargar base a Chatwoot»): columnas opcionales, solo con encabezado. */
const ENCABEZADO_ETIQUETA = /^(etiqueta|etiquetas|label|labels|tag|tags|grupo|segmento)\b/;
const ENCABEZADO_NOTA = /^(nota|notas|observacion|observaciones|comentario|comentarios)\b/;

/** Minúsculas y sin tildes, para reconocer encabezados. */
function sinTildes(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/** Parte una línea con comillas de Excel: `"a;b"` es una celda y `""` dentro de comillas es una comilla. */
export function celdas(linea: string, separador: string): string[] {
  const salida: string[] = [];
  let actual = '';
  let entreComillas = false;
  for (let i = 0; i < linea.length; i += 1) {
    const c = linea[i]!;
    if (entreComillas) {
      if (c === '"' && linea[i + 1] === '"') {
        actual += '"';
        i += 1;
      } else if (c === '"') entreComillas = false;
      else actual += c;
    } else if (c === '"' && actual.trim() === '') {
      entreComillas = true;
      actual = '';
    } else if (c === separador) {
      salida.push(actual);
      actual = '';
    } else actual += c;
  }
  salida.push(actual);
  return salida.map(x => x.trim());
}

/** El separador del archivo: el que más aparece en la primera línea con datos (fuera de comillas). Sin ninguno, una sola columna. */
export function separadorDe(linea: string): ';' | ',' | '\t' | null {
  const sinComillas = linea.replace(/"[^"]*"/g, '');
  const cuenta = (s: string) => sinComillas.split(s).length - 1;
  const opciones: [';' | ',' | '\t', number][] = [
    [';', cuenta(';')],
    ['\t', cuenta('\t')],
    [',', cuenta(',')],
  ];
  const [mejor, veces] = opciones.sort((a, b) => b[1] - a[1])[0]!;
  return veces > 0 ? mejor : null;
}

/** Lo que Excel le hace a un número: apóstrofo delante, `.0` detrás. */
function limpiarCeldaTelefono(valor: string): string {
  return valor.replace(/^'+/, '').replace(/\.0+$/, '').trim();
}

/** ¿Tiene forma de teléfono (aunque luego no sea un celular colombiano)? */
function pareceTelefono(valor: string): boolean {
  const limpio = limpiarCeldaTelefono(valor);
  return /^\+?[\d\s().-]{7,}$/.test(limpio) && limpio.replace(/\D/g, '').length >= 7;
}

/** El celular colombiano en E.164 (`+573…`), o el motivo por el que no vale. */
export function celularColombiano(valor: string): { e164: string } | { motivo: MotivoFilaInvalida } {
  const limpio = limpiarCeldaTelefono(valor);
  if (!limpio) return { motivo: 'sin_telefono' };
  const normalizado = normalizarTelefono(limpio);
  if (!normalizado || !/^\+573\d{9}$/.test(normalizado)) return { motivo: 'no_es_celular_colombiano' };
  return { e164: normalizado };
}

/** Un nombre utilizable: sin caracteres de control, espacios simples, hasta 160. Vacío si no hay. */
function limpiarNombre(valor: string | undefined): string {
  return (valor ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

export interface FilaLista {
  /** Línea del archivo (1 = la primera). */
  linea: number;
  telefono: string;
  nombre: string;
  /** columna «etiqueta» (con `extras` y encabezado), tal como viene; vacía si no hay. */
  etiqueta?: string;
  /** columna «nota» (con `extras` y encabezado), tal como viene; vacía si no hay. */
  nota?: string;
}

/**
 * la misma lectura para «Cargar base a Chatwoot», con otro tope (10.000 filas) y las columnas opcionales
 * «etiqueta» y «nota» (solo con encabezado: sin él no se sabe qué columna es cuál). Sin opciones, todo como en.
 */
export interface OpcionesLeerLista {
  maximoFilas?: number;
  maximoCaracteres?: number;
  extras?: boolean;
}

export interface ListaLeida {
  filas: number;
  conEncabezado: boolean;
  separador: ResumenListaCampana['separador'];
  validas: FilaLista[];
  invalidas: { linea: number; motivo: MotivoFilaInvalida }[];
  duplicadas: number[];
}

/**
 * Lee el archivo. Pura: no consulta nada. Lanza `ErrorValidacion` si no hay
 * contenido, si pasa de `MAXIMO_CARACTERES_LISTA` o de `MAXIMO_FILAS_LISTA`
 * filas, o si con encabezado no hay columna de teléfono.
 */
export function leerLista(contenido: unknown, opciones: OpcionesLeerLista = {}): ListaLeida {
  const maximoFilas = opciones.maximoFilas ?? MAXIMO_FILAS_LISTA;
  const maximoCaracteres = opciones.maximoCaracteres ?? MAXIMO_CARACTERES_LISTA;
  if (typeof contenido !== 'string' || contenido.trim() === '') {
    throw new ErrorValidacion('Sube un archivo con al menos un número.', [{ campo: 'contenido', mensaje: 'El archivo está vacío.' }]);
  }
  if (contenido.length > maximoCaracteres) {
    throw new ErrorValidacion('El archivo es demasiado grande.', [
      { campo: 'contenido', mensaje: `Hasta ${maximoCaracteres.toLocaleString('es-CO')} caracteres (unas ${maximoFilas.toLocaleString('es-CO')} filas): pártelo en varias listas.` },
    ]);
  }
  const lineas = contenido.replace(/^﻿/, '').split(/\r\n|\n|\r/);
  const conDatos = lineas.map((texto, i) => ({ texto, linea: i + 1 })).filter(l => l.texto.replace(/[;,\t"\s]/g, '') !== '');
  if (conDatos.length === 0) {
    throw new ErrorValidacion('Sube un archivo con al menos un número.', [{ campo: 'contenido', mensaje: 'El archivo está vacío.' }]);
  }
  // El separador que más aparece en las primeras líneas (una primera fila con un solo dato no decide por todas).
  const candidatos = conDatos.slice(0, 20).map(l => separadorDe(l.texto)).filter((x): x is ';' | ',' | '	' => x !== null);
  const separador = candidatos.length ? (['	', ';', ','] as const).reduce((a, b) => (candidatos.filter(x => x === b).length > candidatos.filter(x => x === a).length ? b : a)) : null;
  const partir = (texto: string) => (separador ? celdas(texto, separador) : [celdas(texto, '\u0000')[0] ?? '']);

  // Encabezado: la primera fila no tiene ningún teléfono y alguna celda se llama como una columna conocida.
  const primera = partir(conDatos[0]!.texto).map(sinTildes);
  const conEncabezado = !primera.some(pareceTelefono) && primera.some(c => ENCABEZADO_TELEFONO.test(c) || ENCABEZADO_NOMBRE.test(c));
  let columnaTelefono: number;
  let columnaNombre: number | null;
  let columnaEtiqueta: number | null = null;
  let columnaNota: number | null = null;
  const datos = conEncabezado ? conDatos.slice(1) : conDatos;
  if (conEncabezado) {
    columnaTelefono = primera.findIndex(c => ENCABEZADO_TELEFONO.test(c));
    if (columnaTelefono < 0) {
      throw new ErrorValidacion('No encontramos la columna del teléfono.', [
        { campo: 'contenido', mensaje: 'Llama «teléfono» o «celular» a la columna de los números, o quita el encabezado.' },
      ]);
    }
    const nombre = primera.findIndex((c, i) => i !== columnaTelefono && ENCABEZADO_NOMBRE.test(c));
    columnaNombre = nombre >= 0 ? nombre : null;
    if (opciones.extras) {
      const libre = (i: number) => i !== columnaTelefono && i !== columnaNombre;
      const etiqueta = primera.findIndex((c, i) => libre(i) && ENCABEZADO_ETIQUETA.test(c));
      columnaEtiqueta = etiqueta >= 0 ? etiqueta : null;
      const nota = primera.findIndex((c, i) => libre(i) && i !== columnaEtiqueta && ENCABEZADO_NOTA.test(c));
      columnaNota = nota >= 0 ? nota : null;
    }
  } else {
    // Sin encabezado: la columna con más celdas con forma de teléfono (en las primeras 50 filas); el nombre, la primera otra con letras.
    const muestra = datos.slice(0, 50).map(l => partir(l.texto));
    const ancho = Math.max(...muestra.map(f => f.length));
    const votos = Array.from({ length: ancho }, (_, i) => muestra.filter(f => pareceTelefono(f[i] ?? '')).length);
    columnaTelefono = votos.indexOf(Math.max(...votos));
    const conLetras = Array.from({ length: ancho }, (_, i) => i).find(i => i !== columnaTelefono && muestra.some(f => /\p{L}/u.test(f[i] ?? '')));
    columnaNombre = conLetras ?? null;
  }

  if (datos.length > maximoFilas) {
    throw new ErrorValidacion('La lista tiene demasiadas filas.', [
      { campo: 'contenido', mensaje: `Hasta ${maximoFilas.toLocaleString('es-CO')} filas por lista (esta tiene ${datos.length.toLocaleString('es-CO')}): pártela en varias.` },
    ]);
  }

  const validas: FilaLista[] = [];
  const invalidas: ListaLeida['invalidas'] = [];
  const duplicadas: number[] = [];
  const vistos = new Set<string>();
  for (const { texto, linea } of datos) {
    const fila = partir(texto);
    // Sin encabezado, una fila corta o corrida («3001234567» sola) tiene el teléfono en otra columna: se toma la que lo parece.
    let columna = columnaTelefono;
    if (!conEncabezado && !pareceTelefono(fila[columna] ?? '')) {
      const otra = fila.findIndex(pareceTelefono);
      if (otra >= 0) columna = otra;
    }
    const resultado = celularColombiano(fila[columna] ?? '');
    if ('motivo' in resultado) {
      invalidas.push({ linea, motivo: resultado.motivo });
      continue;
    }
    if (vistos.has(resultado.e164)) {
      duplicadas.push(linea);
      continue;
    }
    vistos.add(resultado.e164);
    const nombre = columnaNombre === null || columnaNombre === columna ? undefined : fila[columnaNombre];
    const valida: FilaLista = { linea, telefono: resultado.e164, nombre: limpiarNombre(nombre && !pareceTelefono(nombre) ? nombre : undefined) };
    if (columnaEtiqueta !== null) valida.etiqueta = limpiarNombre(fila[columnaEtiqueta]).slice(0, 60);
    if (columnaNota !== null) valida.nota = limpiarNombre(fila[columnaNota]);
    validas.push(valida);
  }
  return {
    filas: datos.length,
    conEncabezado,
    separador: separador === '\t' ? 'tabulador' : separador,
    validas,
    invalidas,
    duplicadas,
  };
}

/** Lo que se necesita para cruzar y crear: la base, el cifrador y el hash de búsqueda del CRM. */
export interface DependenciasLista {
  db: Pick<BaseDatos, 'query'>;
  cifrador: { cifrar(texto: string): string };
  sellador: { hash(valor: string): string };
}

export interface PersonaDeLista {
  tipo: 'lead' | 'cliente';
  id: string;
  linea: number;
  nueva: boolean;
}

/**
 * Cruza la lista con el CRM por `telefono_hash` (cliente primero, luego lead,
 * como el alta desde Chatwoot) y, si `crear`, crea como leads los números que
 * no están: nombre y teléfono cifrados, canal `local`, origen `otro` y campaña
 * de atribución `etiqueta` (inmutable desde la 009: así se sabe para siempre
 * que llegaron por una lista). No entran al pipeline de las asesoras: son un
 * público de campaña, no conversaciones. Una persona de demostración
 * del CRM con ese teléfono no entra.
 */
export async function cruzarLista(
  dep: DependenciasLista,
  cuentaId: string,
  lista: ListaLeida,
  opciones: { crear: boolean; etiqueta: string },
): Promise<{ resumen: ResumenListaCampana; personas: PersonaDeLista[] }> {
  const hashes = lista.validas.map(f => dep.sellador.hash(f.telefono));
  const clientes = new Map<string, { id: string; es_demo: boolean }>();
  const leads = new Map<string, { id: string; es_demo: boolean }>();
  // De a 1000: `ANY($2)` con 5.000 hashes cabe, pero así la consulta no crece sin tope.
  for (let i = 0; i < hashes.length; i += 1000) {
    const tramo = hashes.slice(i, i + 1000);
    const p = await dep.db.query<{ id: string; telefono_hash: string; es_demo: boolean }>(
      `SELECT id, telefono_hash, es_demo FROM clientes WHERE cuenta_id = $1 AND telefono_hash = ANY($2::text[])`,
      [cuentaId, tramo],
    );
    for (const fila of p.rows) if (!clientes.has(fila.telefono_hash)) clientes.set(fila.telefono_hash, fila);
    const l = await dep.db.query<{ id: string; telefono_hash: string; es_demo: boolean }>(
      `SELECT id, telefono_hash, es_demo FROM leads WHERE cuenta_id = $1 AND telefono_hash = ANY($2::text[])`,
      [cuentaId, tramo],
    );
    for (const fila of l.rows) if (!leads.has(fila.telefono_hash)) leads.set(fila.telefono_hash, fila);
  }

  const personas: PersonaDeLista[] = [];
  const invalidas = [...lista.invalidas];
  let existentesClientes = 0;
  let existentesLeads = 0;
  let nuevos = 0;
  let creados = 0;
  let sinNombre = 0;
  for (let i = 0; i < lista.validas.length; i += 1) {
    const fila = lista.validas[i]!;
    const hash = hashes[i]!;
    const cliente = clientes.get(hash);
    const lead = leads.get(hash);
    const existente = cliente ? { tipo: 'cliente' as const, ...cliente } : lead ? { tipo: 'lead' as const, ...lead } : null;
    if (!fila.nombre) sinNombre += 1;
    if (existente) {
      if (existente.es_demo) {
        invalidas.push({ linea: fila.linea, motivo: 'demostracion' });
        continue;
      }
      if (existente.tipo === 'cliente') existentesClientes += 1;
      else existentesLeads += 1;
      personas.push({ tipo: existente.tipo, id: existente.id, linea: fila.linea, nueva: false });
      continue;
    }
    nuevos += 1;
    if (!opciones.crear) continue;
    // `ON CONFLICT`: si otro proceso (el alta desde Chatwoot) lo creó entre la lectura y aquí, se usa el suyo.
    const insertado = await dep.db.query<{ id: string }>(
      `INSERT INTO leads (id, cuenta_id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, utm_origen, utm_campana)
       VALUES ($1, $2, $3, $4, $5, 'local', 'nuevo', 'otro', $6)
       ON CONFLICT (cuenta_id, telefono_hash) DO NOTHING
       RETURNING id`,
      [randomUUID(), cuentaId, dep.cifrador.cifrar(fila.nombre || NOMBRE_SIN_NOMBRE), dep.cifrador.cifrar(fila.telefono), hash, opciones.etiqueta.slice(0, 120)],
    );
    let id = insertado.rows[0]?.id;
    if (id) creados += 1;
    else {
      id = (await dep.db.query<{ id: string }>(`SELECT id FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2`, [cuentaId, hash])).rows[0]?.id;
    }
    if (id) personas.push({ tipo: 'lead', id, linea: fila.linea, nueva: Boolean(insertado.rows[0]) });
  }

  invalidas.sort((a, b) => a.linea - b.linea);
  const porMotivo = new Map<MotivoFilaInvalida, number>();
  for (const x of invalidas) porMotivo.set(x.motivo, (porMotivo.get(x.motivo) ?? 0) + 1);
  const resumen: ResumenListaCampana = {
    filas: lista.filas,
    conEncabezado: lista.conEncabezado,
    separador: lista.separador,
    validas: lista.validas.length - (invalidas.length - lista.invalidas.length),
    invalidas: {
      total: invalidas.length,
      porMotivo: [...porMotivo].map(([motivo, total]) => ({ motivo, texto: TEXTO_FILA_INVALIDA[motivo], total })),
      lineas: invalidas.slice(0, LINEAS_EN_RESUMEN).map(x => x.linea),
    },
    duplicadas: { total: lista.duplicadas.length, lineas: lista.duplicadas.slice(0, LINEAS_EN_RESUMEN) },
    existentes: { total: existentesClientes + existentesLeads, clientes: existentesClientes, leads: existentesLeads },
    nuevos,
    creados,
    sinNombre,
    guardado: opciones.crear,
  };
  return { resumen, personas };
}

/** Las cifras que se guardan con el segmento (sin líneas). */
export function cifrasDe(resumen: ResumenListaCampana): CifrasListaGuardada {
  return {
    filas: resumen.filas,
    validas: resumen.validas,
    invalidas: resumen.invalidas.total,
    duplicadas: resumen.duplicadas.total,
    existentes: resumen.existentes.total,
    nuevos: resumen.nuevos,
    creados: resumen.creados,
  };
}
