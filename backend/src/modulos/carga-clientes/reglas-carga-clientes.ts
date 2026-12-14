import {
  DocumentoColombia,
  MAXIMO_CARACTERES_CARGA_CLIENTES,
  MAXIMO_FILAS_CARGA_CLIENTES,
  SEXOS,
  TIPOS_DOCUMENTO,
  TelefonoColombia,
  Correo,
  FechaNacimiento,
  type ColumnaCargaClientes,
  type MotivoErrorCargaClientes,
  type SexoGenero,
  type TipoDocumento,
} from '../../comun/contratos';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { celdas, separadorDe } from '../supervision/campanas-lista';

/**
 * Lectura pura del archivo de «Cargar clientes»: un CSV como el que exporta Excel, Google Sheets o
 * otro sistema (el panel convierte un .xlsx en este mismo texto, `leer-xlsx.ts`). Sin red ni base: se prueba sola.
 *
 * **Encabezado obligatorio**: sin él no se sabe qué columna es el nombre y cuál el apellido. Se reconocen los nombres
 * de columna habituales sin tildes ni mayúsculas (ver `ENCABEZADOS`).
 *
 * **Nada se adivina**: el nombre completo en una sola columna no se parte (no se sabe dónde acaba el nombre: «Ana María
 * Pérez» o «Ana Pérez Gómez»); un celular que no es colombiano no se arregla; el documento sin tipo se toma como cédula
 * solo si son cifras (lo dice el resumen). «Apellidos» en una columna sí se parte: el primero es el primer apellido y el
 * resto el segundo (la misma regla que usa la IA al registrar los apellidos, `casos-ficha-ia.ts#escribirEnLead`).
 *
 * **Qué nunca sale**: ningún dato de la persona en errores, avisos ni registros: solo líneas y motivos.
 */

/** Una fila ya normalizada, lista para el CRM. */
export interface FilaCliente {
  linea: number;
  nombres: string;
  primerApellido: string;
  segundoApellido: string | null;
  tipoDocumento: TipoDocumento | null;
  documento: string | null;
  /** E.164 (`+573…`). */
  celular: string;
  email: string | null;
  fechaNacimiento: string | null;
  sexoGenero: SexoGenero | null;
  direccion: string | null;
}

export interface ArchivoClientes {
  filas: number;
  columnas: ColumnaCargaClientes[];
  separador: ';' | ',' | '\t' | null;
  validas: FilaCliente[];
  errores: { linea: number; motivo: MotivoErrorCargaClientes }[];
  sinTipoDocumento: number;
  documentoDescartado: number;
  avisos: string[];
}

/** Minúsculas, sin tildes, sin signos de abreviatura («N°», «No.», «#»), espacios simples. */
export function claveEncabezado(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[._°º#:()/\\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Columnas reconocidas, en orden de preferencia dentro de cada una. */
const ENCABEZADOS: readonly [ColumnaCargaClientes | 'segundoNombre' | 'nombreCompleto', RegExp][] = [
  ['nombreCompleto', /^(nombre completo|nombres y apellidos|nombre y apellidos?|cliente|nombre del cliente completo)$/],
  ['segundoNombre', /^(segundo nombre|nombre 2|nombre2)$/],
  ['nombres', /^(nombres?|primer nombre|nombres del cliente|nombre del cliente|nombre 1|nombre1)$/],
  ['primerApellido', /^(primer apellido|apellido 1|apellido1|apellido paterno|1er apellido)$/],
  ['segundoApellido', /^(segundo apellido|apellido 2|apellido2|apellido materno|2do apellido)$/],
  ['apellidos', /^(apellidos?|apellidos del cliente)$/],
  ['tipoDocumento', /^(tipo( de)? (documento|doc|identificacion|id)|tipo doc|tipodoc|tipo documento identidad|tipo)$/],
  ['documento', /^((n|no|nro|num|numero)( de)? (documento|identificacion|cedula|doc)|documento( de identidad)?|cedula|identificacion|doc|cc|numero documento)$/],
  ['celular', /^(celular|movil|telefono celular|telefono movil|numero de celular|numero celular|cel|whatsapp|telefono|telefonos|telefono de contacto|contacto|numero de telefono)$/],
  ['correo', /^(correo|correo electronico|email|e mail|mail)$/],
  ['fechaNacimiento', /^(fecha( de)? nacimiento|nacimiento|fecha nac|f nacimiento|fec nacimiento)$/],
  ['sexo', /^(sexo|genero|sexo genero)$/],
  ['direccion', /^(direccion|direccion de residencia|domicilio|direccion residencia)$/],
];

const TIPOS_POR_NOMBRE: readonly [RegExp, TipoDocumento][] = [
  [/^(cc|c c|cedula|cedula de ciudadania|cedula ciudadania|ciudadania)$/, 'CC'],
  [/^(ce|c e|cedula de extranjeria|extranjeria)$/, 'CE'],
  [/^(ti|t i|tarjeta de identidad|tarjeta identidad)$/, 'TI'],
  [/^(pa|pas|pasaporte|pp)$/, 'PA'],
];

/** El tipo de documento por como lo escribe un sistema o una persona; `null` si es otro (RC, PPT, PEP…). */
export function tipoDocumentoDe(valor: string): TipoDocumento | null {
  const clave = claveEncabezado(valor);
  if ((TIPOS_DOCUMENTO as readonly string[]).includes(clave.toUpperCase())) return clave.toUpperCase() as TipoDocumento;
  return TIPOS_POR_NOMBRE.find(([re]) => re.test(clave))?.[1] ?? null;
}

/** El primer celular colombiano de la celda (una exportación puede traer «3001234567 / 6011234567»), en E.164; o `null`. */
export function celularDeCelda(valor: string): string | null {
  const partes = valor
    .replace(/^'+/, '')
    .split(/[/;,|]| y | - /)
    .map(p => p.replace(/\.0+$/, '').trim())
    .filter(Boolean);
  for (const parte of partes) {
    const t = TelefonoColombia.parse(parte.replace(/\./g, ''));
    if (t) return t.e164;
  }
  return null;
}

/** Una fecha de nacimiento en AAAA-MM-DD desde AAAA-MM-DD, DD/MM/AAAA, DD-MM-AAAA o el número de serie de Excel. */
export function fechaDe(valor: string): string | null {
  const v = valor.trim();
  if (!v) return null;
  let iso: string | null = null;
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/.exec(v))) iso = `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:\s.*)?$/.exec(v))) iso = `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  else if (/^\d{4,5}(\.\d+)?$/.test(v)) {
    // Excel guarda la fecha como días desde -1899.
    const dias = Math.floor(Number(v));
    if (dias > 0 && dias < 80_000) iso = new Date(Date.UTC(1899, 11, 30) + dias * 86_400_000).toISOString().slice(0, 10);
  }
  return iso ? FechaNacimiento.parse(iso) : null;
}

/** Sexo como lo pide el CRM (`SEXOS`), o `null`. */
export function sexoDe(valor: string): SexoGenero | null {
  const c = claveEncabezado(valor);
  if (/^(f|fem|femenino|mujer)$/.test(c)) return 'femenino';
  if (/^(m|masc|masculino|hombre)$/.test(c)) return 'masculino';
  if ((SEXOS as readonly string[]).includes(c.replace(/ /g, '_'))) return c.replace(/ /g, '_') as SexoGenero;
  return null;
}

const SOLO_LETRAS = /^\p{L}[\p{L}\s'.-]*$/u;

/** Espacios simples; si viene todo en mayúsculas o todo en minúsculas («MARIA JOSE»), con mayúscula inicial. */
export function nombrePropio(valor: string): string {
  const limpio = valor.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (limpio !== limpio.toUpperCase() && limpio !== limpio.toLowerCase()) return limpio;
  return limpio.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_t, antes: string, letra: string) => `${antes}${letra.toUpperCase()}`);
}

/**
 * Lee el archivo. Lanza `ErrorValidacion` si está vacío, si pasa de los topes, si no tiene encabezado o si le faltan
 * las columnas mínimas (nombres, un apellido y el celular).
 */
export function leerArchivoClientes(contenido: unknown): ArchivoClientes {
  if (typeof contenido !== 'string' || contenido.trim() === '') {
    throw new ErrorValidacion('Sube un archivo con clientes.', [{ campo: 'contenido', mensaje: 'El archivo está vacío.' }]);
  }
  if (contenido.length > MAXIMO_CARACTERES_CARGA_CLIENTES) {
    throw new ErrorValidacion('El archivo es demasiado grande.', [
      { campo: 'contenido', mensaje: `Hasta ${MAXIMO_CARACTERES_CARGA_CLIENTES.toLocaleString('es-CO')} caracteres: pártelo en dos archivos.` },
    ]);
  }
  const lineas = contenido.replace(/^﻿/, '').split(/\r\n|\n|\r/);
  const conDatos = lineas.map((texto, i) => ({ texto, linea: i + 1 })).filter(l => l.texto.replace(/[;,\t"\s]/g, '') !== '');
  if (conDatos.length < 2) {
    throw new ErrorValidacion('El archivo no tiene clientes.', [{ campo: 'contenido', mensaje: 'Hace falta la fila de encabezados y al menos un cliente.' }]);
  }
  if (conDatos.length - 1 > MAXIMO_FILAS_CARGA_CLIENTES) {
    throw new ErrorValidacion('El archivo tiene demasiadas filas.', [
      { campo: 'contenido', mensaje: `Hasta ${MAXIMO_FILAS_CARGA_CLIENTES.toLocaleString('es-CO')} clientes por archivo: pártelo en dos.` },
    ]);
  }
  const separador = separadorDe(conDatos[0]!.texto);
  const partir = (texto: string) => (separador ? celdas(texto, separador) : [texto.trim()]);
  const encabezado = partir(conDatos[0]!.texto).map(claveEncabezado);

  const indice = new Map<string, number>();
  encabezado.forEach((c, i) => {
    const columna = ENCABEZADOS.find(([, re]) => re.test(c))?.[0];
    if (columna && !indice.has(columna)) indice.set(columna, i);
  });
  const tiene = (c: string) => indice.has(c);
  if (!tiene('nombres') && !tiene('nombreCompleto')) {
    throw new ErrorValidacion('No encontramos la columna de los nombres.', [
      { campo: 'contenido', mensaje: 'La primera fila tiene que traer los encabezados: «Nombres», «Apellidos» (o «Primer apellido» y «Segundo apellido») y «Celular».' },
    ]);
  }
  if (!tiene('celular')) {
    throw new ErrorValidacion('No encontramos la columna del celular.', [{ campo: 'contenido', mensaje: 'Llama «Celular» (o «Teléfono») a la columna de los números.' }]);
  }
  const avisos: string[] = [];
  const soloNombreCompleto = !tiene('nombres') && tiene('nombreCompleto');
  if (soloNombreCompleto || (!tiene('apellidos') && !tiene('primerApellido'))) {
    avisos.push('El archivo no trae los apellidos en su propia columna. Sepáralos en «Nombres» y «Apellidos» (o «Primer apellido» y «Segundo apellido»): el CRM no adivina dónde acaba el nombre.');
  }
  if (!tiene('documento')) avisos.push('El archivo no trae documento: los clientes se reconocen solo por el celular.');

  const columnas = (
    [
      'nombres',
      'apellidos',
      'primerApellido',
      'segundoApellido',
      'tipoDocumento',
      'documento',
      'celular',
      'correo',
      'fechaNacimiento',
      'sexo',
      'direccion',
    ] as const
  ).filter(c => tiene(c));

  const validas: FilaCliente[] = [];
  const errores: ArchivoClientes['errores'] = [];
  let sinTipoDocumento = 0;
  let documentoDescartado = 0;
  let fechasDescartadas = 0;
  for (const { texto, linea } of conDatos.slice(1)) {
    const fila = partir(texto);
    const celda = (c: string) => {
      const i = indice.get(c);
      return i === undefined ? '' : (fila[i] ?? '').trim();
    };
    const error = (motivo: MotivoErrorCargaClientes) => errores.push({ linea, motivo });

    let nombres = soloNombreCompleto ? '' : nombrePropio([celda('nombres'), celda('segundoNombre')].filter(Boolean).join(' '));
    let primer = nombrePropio(celda('primerApellido'));
    let segundo = nombrePropio(celda('segundoApellido'));
    if (!primer && celda('apellidos')) {
      const [p, ...resto] = nombrePropio(celda('apellidos')).split(' ');
      primer = p ?? '';
      if (!segundo) segundo = resto.join(' ');
    }

    if (!nombres) {
      error('sin_nombres');
      continue;
    }
    if (!primer) {
      error('sin_apellido');
      continue;
    }
    if (![nombres, primer, ...(segundo ? [segundo] : [])].every(v => SOLO_LETRAS.test(v) && v.length >= 2 && v.length <= 80)) {
      error('nombre_invalido');
      continue;
    }
    const celularCrudo = celda('celular');
    if (!celularCrudo) {
      error('sin_celular');
      continue;
    }
    const celular = celularDeCelda(celularCrudo);
    if (!celular) {
      error('celular_invalido');
      continue;
    }

    let tipoDocumento: TipoDocumento | null = null;
    let documento: string | null = null;
    const docCrudo = celda('documento').replace(/^'+/, '').replace(/\.0+$/, '').replace(/[.\s,]/g, '');
    if (docCrudo) {
      const tipoCrudo = celda('tipoDocumento');
      tipoDocumento = tipoCrudo ? tipoDocumentoDe(tipoCrudo) : /^\d+$/.test(docCrudo) ? 'CC' : null;
      if (!tipoCrudo && tipoDocumento) sinTipoDocumento += 1;
      documento = tipoDocumento ? DocumentoColombia.parse(docCrudo, tipoDocumento) : null;
      if (!documento) {
        tipoDocumento = null;
        documentoDescartado += 1;
      }
    }
    const fechaCruda = celda('fechaNacimiento');
    const fechaNacimiento = fechaCruda ? fechaDe(fechaCruda) : null;
    if (fechaCruda && !fechaNacimiento) fechasDescartadas += 1;
    const direccion = celda('direccion').replace(/\s+/g, ' ').trim();
    validas.push({
      linea,
      nombres,
      primerApellido: primer,
      segundoApellido: segundo && segundo.length >= 2 ? segundo : null,
      tipoDocumento,
      documento,
      celular,
      email: celda('correo') ? Correo.parse(celda('correo')) : null,
      fechaNacimiento,
      sexoGenero: celda('sexo') ? sexoDe(celda('sexo')) : null,
      direccion: direccion.length >= 4 && direccion.length <= 300 ? direccion : null,
    });
  }
  if (fechasDescartadas) avisos.push(`${fechasDescartadas.toLocaleString('es-CO')} fechas de nacimiento no se entendieron: esos clientes se cargan sin la fecha.`);
  return { filas: conDatos.length - 1, columnas, separador, validas, errores, sinTipoDocumento, documentoDescartado, avisos };
}
