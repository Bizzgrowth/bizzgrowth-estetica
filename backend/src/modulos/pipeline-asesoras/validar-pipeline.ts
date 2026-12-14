import {
  EQUIPOS_PIPELINE,
  LIMITE_TABLERO_MAXIMO,
  LIMITE_TABLERO_POR_DEFECTO,
  NOMBRE_EQUIPO_PIPELINE,
  RESULTADOS_ETAPA,
  TIPOS_PERSONA_PIPELINE,
  areaAdmiteTipo,
  type CrearEtapaEntrada,
  type CrearPipelineEntrada,
  type EditarEtapaEntrada,
  type EditarPipelineEntrada,
  type EquipoPipeline,
  type ResultadoEtapa,
  type TipoPersonaPipeline,
} from '../../comun/contratos';
import { ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';

/**
 * Reglas puras de las entradas del pipeline de las asesoras: texto, listas
 * cerradas y forma. Nada de base de datos aquí; lo que depende de la base
 * (la etapa es del pipeline, la persona es de la cuenta) lo comprueba el caso
 * de uso y, además, la base (029).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLOR = /^#[0-9a-f]{6}$/i;
const COLOR_POR_DEFECTO = '#64748b';

const NOMBRE_PIPELINE_MAX = 80;
const DESCRIPCION_MAX = 300;
const NOMBRE_ETAPA_MAX = 60;
const ETAPAS_MAX = 20;

type Objeto = Record<string, unknown>;

function objeto(cuerpo: unknown): Objeto {
  if (typeof cuerpo !== 'object' || cuerpo === null || Array.isArray(cuerpo)) {
    throw new ErrorValidacion('Cuerpo inválido.', [{ campo: 'cuerpo', mensaje: 'Debe ser un objeto.' }]);
  }
  return cuerpo as Objeto;
}

export function texto(valor: unknown, campo: string, maximo: number, etiqueta: string): string {
  if (typeof valor !== 'string' || valor.trim() === '') {
    throw new ErrorValidacion(`Escribe ${etiqueta}.`, [{ campo, mensaje: 'Obligatorio.' }]);
  }
  const limpio = valor.trim().replace(/\s+/g, ' ');
  if (limpio.length > maximo) {
    throw new ErrorValidacion(`${etiqueta[0]!.toUpperCase()}${etiqueta.slice(1)} es demasiado largo.`, [{ campo, mensaje: `Máximo ${maximo} caracteres.` }]);
  }
  return limpio;
}

function descripcion(valor: unknown): string | null {
  if (valor === null || valor === undefined) return null;
  if (typeof valor !== 'string') throw new ErrorValidacion('Descripción inválida.', [{ campo: 'descripcion', mensaje: 'Debe ser texto.' }]);
  const limpio = valor.trim();
  if (limpio.length > DESCRIPCION_MAX) {
    throw new ErrorValidacion('La descripción es demasiado larga.', [{ campo: 'descripcion', mensaje: `Máximo ${DESCRIPCION_MAX} caracteres.` }]);
  }
  return limpio === '' ? null : limpio;
}

export function equipo(valor: unknown, campo = 'equipo'): EquipoPipeline {
  if (typeof valor !== 'string' || !(EQUIPOS_PIPELINE as readonly string[]).includes(valor)) {
    throw new ErrorValidacion('Elige el equipo.', [{ campo, mensaje: `Uno de: ${EQUIPOS_PIPELINE.join(', ')}.` }]);
  }
  return valor as EquipoPipeline;
}

export function tipoPersona(valor: unknown, campo = 'tipoPersona'): TipoPersonaPipeline {
  if (typeof valor !== 'string' || !(TIPOS_PERSONA_PIPELINE as readonly string[]).includes(valor)) {
    throw new ErrorValidacion('Tipo de persona inválido.', [{ campo, mensaje: 'lead o cliente.' }]);
  }
  return valor as TipoPersonaPipeline;
}

export function booleano(valor: unknown, campo: string): boolean {
  if (typeof valor !== 'boolean') throw new ErrorValidacion('Valor inválido.', [{ campo, mensaje: 'Debe ser verdadero o falso.' }]);
  return valor;
}

function color(valor: unknown): string {
  if (valor === undefined) return COLOR_POR_DEFECTO;
  if (typeof valor !== 'string' || !COLOR.test(valor)) {
    throw new ErrorValidacion('Color inválido.', [{ campo: 'color', mensaje: 'Formato #rrggbb.' }]);
  }
  return valor.toLowerCase();
}

/** Id de una ruta o de un cuerpo. Un id con otra forma no existe (404), como en `casos-crm.ts`. */
export function idValido(valor: unknown): string {
  if (typeof valor !== 'string' || !UUID.test(valor)) throw new ErrorNoEncontrado();
  return valor.toLowerCase();
}

/** Id obligatorio de un cuerpo: si falta o no tiene forma de id, es un error de validación del campo. */
export function idDeCampo(valor: unknown, campo: string, mensaje: string): string {
  if (typeof valor !== 'string' || !UUID.test(valor)) throw new ErrorValidacion(mensaje, [{ campo, mensaje: 'Id inválido.' }]);
  return valor.toLowerCase();
}

/**
 * `desdeEtapaId`: ausente = no se comprueba; `null` = quien mueve veía a la
 * persona fuera de todo pipeline; un id = la etapa que veía, en el pipeline
 * que sea (una persona está en uno solo, v-07).
 */
export function desdeEtapa(cuerpo: Objeto): { comprobar: boolean; etapaId: string | null } {
  if (!('desdeEtapaId' in cuerpo) || cuerpo['desdeEtapaId'] === undefined) return { comprobar: false, etapaId: null };
  if (cuerpo['desdeEtapaId'] === null) return { comprobar: true, etapaId: null };
  return { comprobar: true, etapaId: idDeCampo(cuerpo['desdeEtapaId'], 'desdeEtapaId', 'Etapa de origen inválida.') };
}

export function cuerpoObjeto(cuerpo: unknown): Objeto {
  return objeto(cuerpo);
}

/**
 * Lo que sale de validar la creación de un pipeline. `etapas`: `null` si el
 * cuerpo no las trae (se crea vacío, como siempre); si las trae, ya validadas
 * y en el orden en que llegaron.
 */
export type DatosCrearPipeline = Required<Omit<CrearPipelineEntrada, 'etapas'>> & {
  etapas: Required<CrearEtapaEntrada>[] | null;
};

export function validarCrearPipeline(cuerpo: unknown): DatosCrearPipeline {
  const c = objeto(cuerpo);
  const datos = {
    nombre: texto(c['nombre'], 'nombre', NOMBRE_PIPELINE_MAX, 'el nombre del pipeline'),
    descripcion: descripcion(c['descripcion']),
    equipo: equipo(c['equipo']),
    tipoPersona: tipoPersona(c['tipoPersona']),
  };
  exigirRn303(datos.equipo, datos.tipoPersona);
  return { ...datos, etapas: etapasIniciales(c['etapas']) };
}

/**
 * Las etapas con las que nace un pipeline (crear de una sola vez, desde el
 * modal). Ausentes (`undefined` o `null`): ninguna, como antes. Presentes:
 * entre 1 y `ETAPAS_MAX`, cada una con las reglas de `validarCrearEtapa` y sin
 * nombres repetidos, sin importar mayúsculas (la base lo exige igual:
 * `pipeline_etapas_nombre_unico`, 029). El error dice cuál etapa falla.
 */
function etapasIniciales(valor: unknown): Required<CrearEtapaEntrada>[] | null {
  if (valor === undefined || valor === null) return null;
  if (!Array.isArray(valor) || valor.length === 0 || valor.length > ETAPAS_MAX) {
    throw new ErrorValidacion(`Agrega entre 1 y ${ETAPAS_MAX} etapas.`, [{ campo: 'etapas', mensaje: `Entre 1 y ${ETAPAS_MAX} etapas.` }]);
  }
  const vistas = new Map<string, number>();
  return valor.map((crudo, indice) => {
    const posicion = indice + 1;
    const etapa = etapaEnLista(crudo, indice);
    const clave = etapa.nombre.toLowerCase();
    const primera = vistas.get(clave);
    if (primera !== undefined) {
      throw new ErrorValidacion(`La etapa «${etapa.nombre}» está repetida (etapas ${primera} y ${posicion}).`, [
        { campo: `etapas[${indice}].nombre`, mensaje: 'Repetido.' },
      ]);
    }
    vistas.set(clave, posicion);
    return etapa;
  });
}

/** `validarCrearEtapa` de una etapa de la lista: el error dice su número y su campo (`etapas[i].color`). */
function etapaEnLista(crudo: unknown, indice: number): Required<CrearEtapaEntrada> {
  try {
    return validarCrearEtapa(crudo);
  } catch (error) {
    if (!(error instanceof ErrorValidacion)) throw error;
    throw new ErrorValidacion(
      `Etapa ${indice + 1}: ${error.message}`,
      error.detalles.map(d => ({ campo: `etapas[${indice}].${d.campo}`, mensaje: d.mensaje })),
    );
  }
}

/**
 * (CIERRE): contact center trabaja leads; recepción y
 * aplicaciones, clientes; marketing, los dos. La base lo comprueba igual
 * (`pipelines_equipo_tipo_rn303`, 032).
 */
export function exigirRn303(area: EquipoPipeline, tipo: TipoPersonaPipeline, campo = 'equipo'): void {
  if (areaAdmiteTipo(area, tipo)) return;
  const nombre = NOMBRE_EQUIPO_PIPELINE[area];
  throw new ErrorValidacion(
    `${nombre} trabaja ${tipo === 'lead' ? 'clientes' : 'leads'}: no va con un pipeline de ${tipo === 'lead' ? 'leads' : 'clientes'}.`,
    [{ campo, mensaje: 'El área no admite ese tipo de persona.' }],
  );
}

export function validarEditarPipeline(cuerpo: unknown): EditarPipelineEntrada {
  const c = objeto(cuerpo);
  if ('tipoPersona' in c) {
    throw new ErrorValidacion('El tipo de persona de un pipeline no se cambia: crea otro pipeline.', [
      { campo: 'tipoPersona', mensaje: 'No editable.' },
    ]);
  }
  const salida: EditarPipelineEntrada = {};
  if (c['nombre'] !== undefined) salida.nombre = texto(c['nombre'], 'nombre', NOMBRE_PIPELINE_MAX, 'el nombre del pipeline');
  if (c['descripcion'] !== undefined) salida.descripcion = descripcion(c['descripcion']);
  if (c['equipo'] !== undefined) salida.equipo = equipo(c['equipo']);
  if (c['activo'] !== undefined) salida.activo = booleano(c['activo'], 'activo');
  if (c['orden'] !== undefined) {
    const orden = c['orden'];
    if (!Number.isInteger(orden) || (orden as number) < 0 || (orden as number) > 999) {
      throw new ErrorValidacion('Orden inválido.', [{ campo: 'orden', mensaje: 'Entero entre 0 y 999.' }]);
    }
    salida.orden = orden as number;
  }
  if (Object.keys(salida).length === 0) {
    throw new ErrorValidacion('No hay nada que cambiar.', [{ campo: 'cuerpo', mensaje: 'Sin campos editables.' }]);
  }
  return salida;
}

/** `null` (no cierra el lead), `ganado` o `perdido`. */
function resultado(valor: unknown): ResultadoEtapa | null {
  if (valor === null) return null;
  if (typeof valor === 'string' && (RESULTADOS_ETAPA as readonly string[]).includes(valor)) return valor as ResultadoEtapa;
  throw new ErrorValidacion('Elige si la etapa cierra el lead: lograda, perdida o ninguna.', [
    { campo: 'resultado', mensaje: `Uno de ${RESULTADOS_ETAPA.join(', ')} o null.` },
  ]);
}

export function validarCrearEtapa(cuerpo: unknown): Required<CrearEtapaEntrada> {
  const c = objeto(cuerpo);
  return {
    nombre: texto(c['nombre'], 'nombre', NOMBRE_ETAPA_MAX, 'el nombre de la etapa'),
    color: color(c['color']),
    provisional: c['provisional'] === undefined ? false : booleano(c['provisional'], 'provisional'),
    resultado: c['resultado'] === undefined ? null : resultado(c['resultado']),
  };
}

export function validarEditarEtapa(cuerpo: unknown): EditarEtapaEntrada {
  const c = objeto(cuerpo);
  const salida: EditarEtapaEntrada = {};
  if (c['nombre'] !== undefined) salida.nombre = texto(c['nombre'], 'nombre', NOMBRE_ETAPA_MAX, 'el nombre de la etapa');
  if (c['color'] !== undefined) salida.color = color(c['color']);
  if (c['provisional'] !== undefined) salida.provisional = booleano(c['provisional'], 'provisional');
  if (c['resultado'] !== undefined) salida.resultado = resultado(c['resultado']);
  if (Object.keys(salida).length === 0) {
    throw new ErrorValidacion('No hay nada que cambiar.', [{ campo: 'cuerpo', mensaje: 'Sin campos editables.' }]);
  }
  return salida;
}

/** Lista de ids sin repetir; que sean exactamente las etapas del pipeline lo comprueba el caso. */
export function validarOrdenEtapas(cuerpo: unknown): string[] {
  const lista = objeto(cuerpo)['etapas'];
  if (!Array.isArray(lista) || lista.length === 0 || lista.length > ETAPAS_MAX) {
    throw new ErrorValidacion('Envía el orden de las etapas.', [{ campo: 'etapas', mensaje: `Entre 1 y ${ETAPAS_MAX} ids.` }]);
  }
  const ids = lista.map(valor => idDeCampo(valor, 'etapas', 'Etapa inválida en el orden.'));
  if (new Set(ids).size !== ids.length) {
    throw new ErrorValidacion('Una etapa aparece dos veces en el orden.', [{ campo: 'etapas', mensaje: 'Ids repetidos.' }]);
  }
  return ids;
}

export function limiteTablero(valor: unknown): number {
  if (valor === undefined || valor === '') return LIMITE_TABLERO_POR_DEFECTO;
  const numero = Number(valor);
  if (!Number.isInteger(numero) || numero < 1 || numero > LIMITE_TABLERO_MAXIMO) {
    throw new ErrorValidacion('Límite inválido.', [{ campo: 'limite', mensaje: `Entre 1 y ${LIMITE_TABLERO_MAXIMO}.` }]);
  }
  return numero;
}

export const LIMITES = { ETAPAS_MAX } as const;
