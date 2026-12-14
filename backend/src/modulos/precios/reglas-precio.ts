import { diaEnZona } from '../../nucleo/zona';
import {
  CABECERA_CSV_PRECIOS,
  CANTIDAD_MAXIMA,
  CARACTERES_MAXIMOS_CSV,
  FILAS_MAXIMAS_CSV,
  FORMAS_VALOR,
  LARGO_NOTA_PRECIO,
  LARGO_UNIDAD,
  LARGO_ZONA,
  MARCA_EJEMPLO_PRECIOS,
  TIPOS_PRECIO,
  VALOR_MAXIMO_COP,
  describirLimites,
  type DetalleCampo,
  type ErrorFilaCsv,
  type EstadoVigencia,
  type FormaValor,
  type TipoPrecio,
} from '../../comun/contratos';

/**
 * Reglas de precio: validación, solapes, elección de la regla que
 * aplica y lectura del CSV. Todo puro, sin base de datos, para que se pruebe
 * solo y lo usen igual el panel y la importación.
 *
 * Lo que dice cada tipo está en el esquema (`precios_servicio`).
 */

/** Una regla con lo que hace falta para decidir si aplica. */
export interface Regla {
  id: string;
  tipo: TipoPrecio;
  cantidadDesde: number | null;
  cantidadHasta: number | null;
  zona: string | null;
  unidad: string;
  valorCop: number;
  formaValor: FormaValor;
  vigenteDesde: string;
  vigenteHasta: string | null;
  version: number;
}

/** Datos de una regla ya validados, listos para guardar. */
export interface DatosRegla {
  tipo: TipoPrecio;
  cantidadDesde: number | null;
  cantidadHasta: number | null;
  zona: string | null;
  unidad: string;
  valorCop: number;
  formaValor: FormaValor;
  vigenteDesde: string;
  vigenteHasta: string | null;
  nota: string | null;
}

const FECHA = /^(\d{4})-(\d{2})-(\d{2})$/;
export const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Hoy en la zona del negocio. */
export function hoyBogota(ahora: Date = new Date()): string {
  return diaEnZona(ahora);
}

/** AAAA-MM-DD de un día que existe, entre 2000 y 2100. */
export function esFecha(texto: unknown): texto is string {
  if (typeof texto !== 'string') return false;
  const partes = FECHA.exec(texto);
  if (!partes) return false;
  const [anio, mes, dia] = [Number(partes[1]), Number(partes[2]), Number(partes[3])];
  if (anio < 2000 || anio > 2100) return false;
  const fecha = new Date(Date.UTC(anio, mes - 1, dia));
  return fecha.getUTCFullYear() === anio && fecha.getUTCMonth() === mes - 1 && fecha.getUTCDate() === dia;
}

/** El día anterior a una fecha AAAA-MM-DD. */
export function diaAnterior(fecha: string): string {
  const [anio, mes, dia] = fecha.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(anio, mes - 1, dia - 1)).toISOString().slice(0, 10);
}

export function estadoVigencia(regla: { vigenteDesde: string; vigenteHasta: string | null }, hoy: string): EstadoVigencia {
  if (regla.vigenteDesde > hoy) return 'programada';
  if (regla.vigenteHasta !== null && regla.vigenteHasta < hoy) return 'vencida';
  return 'vigente';
}

export function vigenteEn(regla: { vigenteDesde: string; vigenteHasta: string | null }, fecha: string): boolean {
  return estadoVigencia(regla, fecha) === 'vigente';
}

/** «  Rostro   completo » → «Rostro completo». La comparación entre zonas no distingue mayúsculas. */
export function normalizarZona(zona: string): string {
  return zona.trim().replace(/\s+/g, ' ');
}

function claveZona(zona: string | null): string {
  return normalizarZona(zona ?? '').toLowerCase();
}

/** ¿Dos reglas del MISMO servicio chocan? (Misma lógica que el disparador de la 040.) */
export function seSolapan(
  a: Pick<Regla, 'tipo' | 'cantidadDesde' | 'cantidadHasta' | 'zona' | 'vigenteDesde' | 'vigenteHasta'>,
  b: Pick<Regla, 'tipo' | 'cantidadDesde' | 'cantidadHasta' | 'zona' | 'vigenteDesde' | 'vigenteHasta'>,
): boolean {
  const fechas = a.vigenteDesde <= (b.vigenteHasta ?? '9999-12-31') && b.vigenteDesde <= (a.vigenteHasta ?? '9999-12-31');
  if (!fechas) return false;
  const zonaA = a.tipo === 'por_zona';
  const zonaB = b.tipo === 'por_zona';
  if (zonaA !== zonaB) return false;
  if (zonaA) return claveZona(a.zona) === claveZona(b.zona);
  const desdeA = a.cantidadDesde ?? 1;
  const desdeB = b.cantidadDesde ?? 1;
  return desdeA <= (b.cantidadHasta ?? Number.MAX_SAFE_INTEGER) && desdeB <= (a.cantidadHasta ?? Number.MAX_SAFE_INTEGER);
}

export function describirVigencia(regla: { vigenteDesde: string; vigenteHasta: string | null }): string {
  return regla.vigenteHasta ? `del ${regla.vigenteDesde} al ${regla.vigenteHasta}` : `desde el ${regla.vigenteDesde}, sin fin`;
}

/** Valor de una línea con una regla: total, o valor × cantidad. */
export function subtotal(regla: Pick<Regla, 'valorCop' | 'formaValor'>, cantidad: number): number {
  return regla.formaValor === 'total' ? regla.valorCop : regla.valorCop * cantidad;
}

export type Eleccion = { regla: Regla; motivo: null } | { regla: null; motivo: string };

/**
 * La regla que aplica a una línea en una fecha. Con zona, la regla de esa
 * zona; sin zona, la de cantidad o rango que contiene la cantidad. Nunca se
 * extrapola: si no hay regla, no hay valor, y se dice por qué.
 */
export function elegirRegla(reglas: readonly Regla[], fecha: string, cantidad: number, zona: string | null, unidad = 'unidad'): Eleccion {
  const vigentes = reglas.filter(regla => vigenteEn(regla, fecha));
  if (vigentes.length === 0) return { regla: null, motivo: `No hay precios vigentes el ${fecha} para este servicio.` };
  if (zona) {
    const clave = claveZona(zona);
    const regla = vigentes.find(r => r.tipo === 'por_zona' && claveZona(r.zona) === clave);
    return regla ? { regla, motivo: null } : { regla: null, motivo: `No hay un precio vigente para la zona «${normalizarZona(zona)}».` };
  }
  const porCantidad = vigentes.filter(r => r.tipo !== 'por_zona');
  if (porCantidad.length === 0) return { regla: null, motivo: 'Este servicio se cotiza por zona: elige la zona.' };
  const regla = porCantidad.find(r => (r.cantidadDesde ?? 1) <= cantidad && cantidad <= (r.cantidadHasta ?? Number.MAX_SAFE_INTEGER));
  if (regla) return { regla, motivo: null };
  const disponibles = porCantidad.map(r => describirLimites(r)).join('; ');
  return { regla: null, motivo: `No hay un precio vigente para ${cantidad} ${cantidad === 1 ? unidad : 'unidades'}. Hay: ${disponibles}.` };
}

//*************************************************//
//****  Validación de una regla (panel o CSV)  ****//
//*************************************************//

/** Lo que llega de una regla sin validar: números ya leídos o texto del CSV. */
export interface ReglaCruda {
  tipo: unknown;
  cantidadDesde: unknown;
  cantidadHasta: unknown;
  zona: unknown;
  unidad: unknown;
  valorCop: unknown;
  formaValor: unknown;
  vigenteDesde: unknown;
  vigenteHasta: unknown;
  nota: unknown;
}

const vacio = (valor: unknown) => valor === undefined || valor === null || (typeof valor === 'string' && valor.trim() === '');

function entero(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isInteger(valor) ? valor : null;
}

/**
 * Valida una regla. Devuelve los datos limpios o la lista de problemas, campo
 * por campo. Los números tienen que ser enteros de verdad (`1500000`); un
 * texto, un decimal o un número con puntos no pasa.
 */
export function validarRegla(cruda: ReglaCruda): { datos: DatosRegla; detalles: [] } | { datos: null; detalles: DetalleCampo[] } {
  const detalles: DetalleCampo[] = [];
  const tipo = typeof cruda.tipo === 'string' ? cruda.tipo.trim() : '';
  if (!(TIPOS_PRECIO as readonly string[]).includes(tipo)) {
    detalles.push({ campo: 'tipo', mensaje: 'Elige el tipo: por_cantidad, por_rango o por_zona.' });
  }

  let cantidadDesde: number | null = null;
  let cantidadHasta: number | null = null;
  let zona: string | null = null;
  const desde = entero(cruda.cantidadDesde);
  const hasta = entero(cruda.cantidadHasta);
  const enRango = (n: number | null) => n !== null && n >= 1 && n <= CANTIDAD_MAXIMA;
  if (tipo === 'por_cantidad' || tipo === 'por_rango') {
    if (!enRango(desde)) {
      detalles.push({ campo: 'cantidadDesde', mensaje: `Un número entero de 1 a ${CANTIDAD_MAXIMA}.` });
    } else {
      cantidadDesde = desde;
    }
    if (tipo === 'por_cantidad') {
      if (!vacio(cruda.cantidadHasta) && hasta !== desde) {
        detalles.push({ campo: 'cantidadHasta', mensaje: 'En «por cantidad exacta» va vacía o igual a la cantidad.' });
      }
      cantidadHasta = cantidadDesde;
    } else if (!vacio(cruda.cantidadHasta)) {
      if (!enRango(hasta) || (desde !== null && hasta! < desde)) {
        detalles.push({ campo: 'cantidadHasta', mensaje: `Vacía (sin tope) o un entero entre la cantidad inicial y ${CANTIDAD_MAXIMA}.` });
      } else {
        cantidadHasta = hasta;
      }
    }
    if (!vacio(cruda.zona)) detalles.push({ campo: 'zona', mensaje: 'Solo las reglas por zona llevan zona.' });
  } else if (tipo === 'por_zona') {
    if (!vacio(cruda.cantidadDesde) || !vacio(cruda.cantidadHasta)) {
      detalles.push({ campo: 'cantidadDesde', mensaje: 'Las reglas por zona no llevan cantidades.' });
    }
    const texto = typeof cruda.zona === 'string' ? normalizarZona(cruda.zona) : '';
    if (!texto || texto.length > LARGO_ZONA || CONTROL.test(texto)) {
      detalles.push({ campo: 'zona', mensaje: `La zona o el tamaño, de 1 a ${LARGO_ZONA} caracteres.` });
    } else if (texto.includes(MARCA_EJEMPLO_PRECIOS)) {
      detalles.push({ campo: 'zona', mensaje: `«${MARCA_EJEMPLO_PRECIOS}» está reservado para los datos de ejemplo.` });
    } else {
      zona = texto;
    }
  }

  const unidadTexto = vacio(cruda.unidad) ? 'unidad' : typeof cruda.unidad === 'string' ? cruda.unidad.trim().replace(/\s+/g, ' ') : '';
  if (!unidadTexto || unidadTexto.length > LARGO_UNIDAD || CONTROL.test(unidadTexto) || /\d/.test(unidadTexto)) {
    detalles.push({ campo: 'unidad', mensaje: `Cómo se cuenta («unidad», «sesión», «ml»), sin números, hasta ${LARGO_UNIDAD} caracteres.` });
  }

  const valor = entero(cruda.valorCop);
  if (valor === null || valor < 1 || valor > VALOR_MAXIMO_COP) {
    detalles.push({
      campo: 'valorCop',
      mensaje: `El valor en pesos, entero, sin puntos, comas ni decimales (p. ej. 1500000), de 1 a ${VALOR_MAXIMO_COP}.`,
    });
  }

  const forma = typeof cruda.formaValor === 'string' ? cruda.formaValor.trim() : '';
  if (!(FORMAS_VALOR as readonly string[]).includes(forma)) {
    detalles.push({ campo: 'formaValor', mensaje: 'Di si el valor es el total de la línea (total) o se multiplica por la cantidad (por_unidad).' });
  }

  const vigenteDesde = typeof cruda.vigenteDesde === 'string' ? cruda.vigenteDesde.trim() : '';
  if (!esFecha(vigenteDesde)) detalles.push({ campo: 'vigenteDesde', mensaje: 'La fecha de inicio, AAAA-MM-DD.' });
  let vigenteHasta: string | null = null;
  if (!vacio(cruda.vigenteHasta)) {
    const texto = typeof cruda.vigenteHasta === 'string' ? cruda.vigenteHasta.trim() : '';
    if (!esFecha(texto) || (esFecha(vigenteDesde) && texto < vigenteDesde)) {
      detalles.push({ campo: 'vigenteHasta', mensaje: 'Vacía (sin fin) o una fecha AAAA-MM-DD igual o posterior al inicio.' });
    } else {
      vigenteHasta = texto;
    }
  }

  let nota: string | null = null;
  if (!vacio(cruda.nota)) {
    const texto = typeof cruda.nota === 'string' ? cruda.nota.trim() : '';
    if (!texto || texto.length > LARGO_NOTA_PRECIO) {
      detalles.push({ campo: 'nota', mensaje: `Hasta ${LARGO_NOTA_PRECIO} caracteres.` });
    } else if (texto.includes(MARCA_EJEMPLO_PRECIOS)) {
      detalles.push({ campo: 'nota', mensaje: `«${MARCA_EJEMPLO_PRECIOS}» está reservado para los datos de ejemplo.` });
    } else {
      nota = texto;
    }
  }

  if (detalles.length > 0) return { datos: null, detalles };
  return {
    datos: {
      tipo: tipo as TipoPrecio,
      cantidadDesde,
      cantidadHasta,
      zona,
      unidad: unidadTexto,
      valorCop: valor!,
      formaValor: forma as FormaValor,
      vigenteDesde,
      vigenteHasta,
      nota,
    },
    detalles: [],
  };
}

//*************************************//
//****  CSV de importación          ****//
//*************************************//

export interface FilaCsvPrecio {
  linea: number;
  codigo: string;
  datos: DatosRegla;
}

/** Un campo del CSV que tiene que ser un entero escrito solo con dígitos. */
function enteroCsv(texto: string): number | string | null {
  if (texto === '') return null;
  if (!/^[1-9]\d*$/.test(texto)) return texto;
  const numero = Number(texto);
  return Number.isSafeInteger(numero) ? numero : texto;
}

/**
 * Parte el CSV en filas. Separador `,` o `;` (Excel en español usa `;`), el
 * que tenga la cabecera. Comillas dobles para un campo con separador; un
 * salto de línea dentro de un campo no se admite (así cada fila es una línea
 * y los errores se citan por número de línea).
 */
export function partirCsv(texto: string): { filas: string[][]; error: string | null } {
  const limpio = texto.replace(/^﻿/, '');
  const lineas = limpio.split(/\r\n|\n|\r/);
  while (lineas.length > 0 && lineas[lineas.length - 1]!.trim() === '') lineas.pop();
  if (lineas.length === 0) return { filas: [], error: 'El archivo está vacío.' };
  const separador = lineas[0]!.includes(';') ? ';' : ',';
  const filas: string[][] = [];
  for (const [indice, linea] of lineas.entries()) {
    const campos: string[] = [];
    let actual = '';
    let entreComillas = false;
    let i = 0;
    while (i < linea.length) {
      const c = linea[i]!;
      if (entreComillas) {
        if (c === '"' && linea[i + 1] === '"') {
          actual += '"';
          i += 2;
          continue;
        }
        if (c === '"') {
          entreComillas = false;
          i += 1;
          continue;
        }
        actual += c;
        i += 1;
        continue;
      }
      if (c === '"' && actual.trim() === '') {
        entreComillas = true;
        actual = '';
        i += 1;
        continue;
      }
      if (c === separador) {
        campos.push(actual.trim());
        actual = '';
        i += 1;
        continue;
      }
      actual += c;
      i += 1;
    }
    if (entreComillas) return { filas: [], error: `Línea ${indice + 1}: comillas sin cerrar (un campo no puede ocupar varias líneas).` };
    campos.push(actual.trim());
    filas.push(campos);
  }
  return { filas, error: null };
}

/**
 * Lee y valida el CSV entero. Validación estricta: cabecera exacta, número de
 * columnas exacto en cada fila, enteros solo con dígitos, fechas AAAA-MM-DD,
 * ningún carácter que delate una codificación que no es UTF-8. Devuelve TODAS
 * las filas válidas y TODOS los errores; quien importa no escribe nada si hay
 * uno solo.
 */
export function leerCsvPrecios(texto: unknown): { filas: FilaCsvPrecio[]; errores: ErrorFilaCsv[]; leidas: number } {
  const errores: ErrorFilaCsv[] = [];
  if (typeof texto !== 'string' || texto.trim() === '') {
    return { filas: [], errores: [{ linea: 0, campo: 'archivo', mensaje: 'Falta el contenido del CSV.' }], leidas: 0 };
  }
  if (texto.length > CARACTERES_MAXIMOS_CSV) {
    return {
      filas: [],
      errores: [{ linea: 0, campo: 'archivo', mensaje: `El archivo pasa de ${CARACTERES_MAXIMOS_CSV} caracteres: divídelo en varios.` }],
      leidas: 0,
    };
  }
  if (texto.includes('�')) {
    return {
      filas: [],
      errores: [{ linea: 0, campo: 'archivo', mensaje: 'El archivo no está en UTF-8 (hay caracteres ilegibles). Guárdalo como «CSV UTF-8».' }],
      leidas: 0,
    };
  }
  const { filas: crudas, error } = partirCsv(texto);
  if (error) return { filas: [], errores: [{ linea: 0, campo: 'archivo', mensaje: error }], leidas: 0 };
  const cabecera = crudas[0] ?? [];
  const esperada = CABECERA_CSV_PRECIOS.join(',');
  if (cabecera.map(c => c.toLowerCase()).join(',') !== esperada) {
    return {
      filas: [],
      errores: [{ linea: 1, campo: 'cabecera', mensaje: `La primera línea tiene que ser exactamente: ${esperada}` }],
      leidas: 0,
    };
  }
  const datos = crudas.slice(1);
  if (datos.length === 0) return { filas: [], errores: [{ linea: 2, campo: 'archivo', mensaje: 'No hay filas después de la cabecera.' }], leidas: 0 };
  if (datos.length > FILAS_MAXIMAS_CSV) {
    return {
      filas: [],
      errores: [{ linea: 0, campo: 'archivo', mensaje: `Hay ${datos.length} filas; el máximo es ${FILAS_MAXIMAS_CSV}. Divide el archivo.` }],
      leidas: datos.length,
    };
  }

  const filas: FilaCsvPrecio[] = [];
  for (const [indice, campos] of datos.entries()) {
    const linea = indice + 2;
    if (campos.length !== CABECERA_CSV_PRECIOS.length) {
      errores.push({ linea, campo: 'fila', mensaje: `Tiene ${campos.length} columnas; deben ser ${CABECERA_CSV_PRECIOS.length}.` });
      continue;
    }
    const [codigo, tipo, cantidadDesde, cantidadHasta, zona, unidad, valorCop, formaValor, vigenteDesde, vigenteHasta, nota] = campos as [
      string, string, string, string, string, string, string, string, string, string, string,
    ];
    const propios: ErrorFilaCsv[] = [];
    if (!codigo || codigo.length > 30) propios.push({ linea, campo: 'codigo_servicio', mensaje: 'El código del servicio, como está en el catálogo.' });
    const resultado = validarRegla({
      tipo,
      cantidadDesde: enteroCsv(cantidadDesde),
      cantidadHasta: enteroCsv(cantidadHasta),
      zona,
      unidad,
      valorCop: enteroCsv(valorCop),
      formaValor,
      vigenteDesde,
      vigenteHasta,
      nota,
    });
    for (const detalle of resultado.detalles) propios.push({ linea, campo: COLUMNA_CSV[detalle.campo] ?? detalle.campo, mensaje: detalle.mensaje });
    if (propios.length > 0 || !resultado.datos) {
      errores.push(...propios);
      continue;
    }
    filas.push({ linea, codigo, datos: resultado.datos });
  }
  return { filas, errores, leidas: datos.length };
}

/** Nombre de la columna del CSV para cada campo del modelo (los errores citan la columna). */
const COLUMNA_CSV: Record<string, string> = {
  tipo: 'tipo',
  cantidadDesde: 'cantidad_desde',
  cantidadHasta: 'cantidad_hasta',
  zona: 'zona',
  unidad: 'unidad',
  valorCop: 'valor_cop',
  formaValor: 'forma_valor',
  vigenteDesde: 'vigente_desde',
  vigenteHasta: 'vigente_hasta',
  nota: 'nota',
};
