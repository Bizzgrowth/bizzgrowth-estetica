import {
  NOMBRE_CATEGORIA_PLANTILLA,
  NOMBRE_ESTADO_PLANTILLA,
  NOMBRE_MODO_SEGMENTO,
  type DefinicionSegmento,
  type OpcionesSegmentacion,
  type UsuarioVista,
} from '@bizzgrowth-crm/contratos';
import { NOMBRE_ORIGEN, NOMBRE_TEMPERATURA } from '../panel/campanas/textos-campanas';

/**
 * Lo que decide la Dashboard App «Campañas» (F-CW-CAMP) sin
 * tocar la pantalla: pestañas, si la sesión del CRM sirve para enseñar algo y
 * cómo se lee un segmento guardado. Las reglas de las campañas (exclusiones,
 * aprobación, envío) no están aquí: son las del CRM y las aplica el servidor.
 */

export type PestanaCampanas = 'campanas' | 'segmentos' | 'plantillas';

export const PESTANAS: readonly { id: PestanaCampanas; nombre: string }[] = [
  { id: 'campanas', nombre: 'Campañas' },
  { id: 'segmentos', nombre: 'Segmentos' },
  { id: 'plantillas', nombre: 'Plantillas' },
];

/** La vista completa en el panel, para abrirla en otra pestaña. */
export const RUTA_CAMPANAS_PANEL = '/panel/campanas';

/** El permiso sin el que no se enseña nada (el mismo que exige la API). */
export const PERMISO_VER_CAMPANAS = 'campana:leer';

/**
 * Con la sesión ya cargada: `lista` si se puede enseñar; `sin_permiso` si el
 * usuario no tiene `campana:leer`; `sin_cuenta` si es de plataforma (sin cuenta
 * propia) y todavía no eligió en el CRM la cuenta con la que trabaja (el
 * servidor la pide en `X-Cuenta-Id`).
 */
export function estadoDeUsuario(usuario: Pick<UsuarioVista, 'permisos' | 'cuentaId'>, cuentaElegida: string | null): 'lista' | 'sin_permiso' | 'sin_cuenta' {
  if (!usuario.permisos.includes(PERMISO_VER_CAMPANAS)) return 'sin_permiso';
  if (usuario.cuentaId === null && !cuentaElegida) return 'sin_cuenta';
  return 'lista';
}

/** Qué quiere decir cada estado de una plantilla, en el orden en que pasa. */
export const LEYENDA_PLANTILLAS: readonly string[] = [
  `${NOMBRE_ESTADO_PLANTILLA.borrador}: guardada en el CRM; aún no se envía a Meta.`,
  `${NOMBRE_ESTADO_PLANTILLA.en_revision}: enviada a Meta, que la está revisando.`,
  `${NOMBRE_ESTADO_PLANTILLA.aprobada}: la única que se puede usar en una campaña.`,
  `${NOMBRE_ESTADO_PLANTILLA.rechazada}, ${NOMBRE_ESTADO_PLANTILLA.pausada.toLowerCase()} o ${NOMBRE_ESTADO_PLANTILLA.deshabilitada.toLowerCase()}: no se puede usar; para corregirla, crea otra.`,
];

/** La categoría la eliges al crearla; Meta puede reclasificarla y la pantalla lo avisa. */
export const NOTA_CATEGORIA = `La categoría (${NOMBRE_CATEGORIA_PLANTILLA.marketing} o ${NOMBRE_CATEGORIA_PLANTILLA.utility}) la eliges al crearla, y se ve en cada plantilla.`;

/** «a, b y c». */
function enumerar(lista: readonly string[]): string {
  if (lista.length <= 1) return lista.join('');
  return `${lista.slice(0, -1).join(', ')} y ${lista[lista.length - 1]}`;
}

/** `AAAA-MM-DD` → `D/M/AAAA`. */
function dia(valor: string): string {
  const [a, m, d] = valor.split('-');
  return a && m && d ? `${Number(d)}/${Number(m)}/${a}` : valor;
}

function rango(nombre: string, desde?: string, hasta?: string): string | null {
  if (desde && hasta) return `${nombre} del ${dia(desde)} al ${dia(hasta)}`;
  if (desde) return `${nombre} desde el ${dia(desde)}`;
  if (hasta) return `${nombre} hasta el ${dia(hasta)}`;
  return null;
}

/**
 * Un segmento guardado en una línea: cómo se arma y con qué. Con las opciones
 * de segmentación se dicen los nombres (pipeline, etapas, servicios); sin
 * ellas, cuántos se eligieron.
 */
export function resumenSegmento(definicion: DefinicionSegmento, opciones: OpcionesSegmentacion | null = null): string {
  const modo = NOMBRE_MODO_SEGMENTO[definicion.modo];
  if (definicion.modo === 'manual') {
    const n = definicion.leadIds.length;
    return `${modo}: ${n} ${n === 1 ? 'lead' : 'leads'}`;
  }
  if (definicion.modo === 'lista') {
    // las personas de un archivo subido por el negocio.
    const n = definicion.lista.validas;
    return `${modo}: ${n} ${n === 1 ? 'número' : 'números'}`;
  }
  if (definicion.modo === 'pipeline') {
    const pipeline = opciones?.pipelines.find(p => p.id === definicion.pipeline.pipelineId) ?? null;
    const etapas = definicion.pipeline.etapaIds ?? [];
    const nombresEtapas = etapas.map(id => pipeline?.etapas.find(e => e.id === id)?.nombre).filter((n): n is string => Boolean(n));
    const cual = pipeline ? `«${pipeline.nombre}»` : 'un pipeline';
    if (etapas.length === 0) return `${modo}: ${cual}, todas las etapas`;
    const cuales = nombresEtapas.length === etapas.length ? enumerar(nombresEtapas) : `${etapas.length} ${etapas.length === 1 ? 'etapa' : 'etapas'}`;
    return `${modo}: ${cual}, ${cuales}`;
  }
  const f = definicion.filtros;
  const partes: string[] = [];
  if (f.temperaturas?.length) partes.push(`temperatura ${enumerar(f.temperaturas.map(t => NOMBRE_TEMPERATURA[t].toLowerCase()))}`);
  if (f.etiquetas?.length) partes.push(`etiqueta ${enumerar(f.etiquetas)}`);
  if (f.categoriasInteres?.length) partes.push(`interés en ${enumerar(f.categoriasInteres)}`);
  if (f.servicioIds?.length) {
    const nombres = f.servicioIds.map(id => opciones?.servicios.find(p => p.id === id)?.nombre).filter((n): n is string => Boolean(n));
    const n = f.servicioIds.length;
    partes.push(nombres.length === n ? `servicio ${enumerar(nombres)}` : `${n} ${n === 1 ? 'servicio' : 'servicios'}`);
  }
  if (f.origenes?.length) partes.push(`origen ${enumerar(f.origenes.map(o => NOMBRE_ORIGEN[o] ?? o))}`);
  const creado = rango('creado', f.creadoDesde, f.creadoHasta);
  if (creado) partes.push(creado);
  const contacto = rango('último contacto', f.ultimoContactoDesde, f.ultimoContactoHasta);
  if (contacto) partes.push(contacto);
  return partes.length > 0 ? `${modo}: ${partes.join(' · ')}` : `${modo}: todos los leads`;
}
