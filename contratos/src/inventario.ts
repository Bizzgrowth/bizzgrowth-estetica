import type { DetalleCampo } from './errores';
import type { CodigoPermiso } from './permisos';
import { esFechaValida, fechaBogota } from './promociones';

/**
 * Módulo «Inventario» (migración 166): productos de uso controlado, productos con registro e insumos del negocio, por bodega y por lote.
 *
 * Lo comparten la API (`backend/src/modulos/inventario/`), que valida y guarda, y el panel
 * (`frontend-crm/src/app/paginas/panel/inventario/`), que valida lo mismo antes de enviar.
 *
 * Reglas (levantamiento con el negocio en las bodegas, audios 13 y 14):
 * - Dos grupos que no se mezclan en una misma bodega: productos con registro y de uso controlado, e insumos (los desechables).
 *   Una bodega admite uno de los dos grupos o, si no se le fija, los dos (un consultorio).
 * - La ficha del producto lleva nombre, casa comercial, registro sanitario y cuántas unidades trae la
 *   presentación. Los productos con registro y los de uso controlado entran con lote y fecha de vencimiento.
 * - Las existencias salen solo de los movimientos (entrada, salida, traslado y ajuste): nada se escribe a mano.
 * - Cada movimiento queda con la persona que lo hizo. Los ajustes (a mano o del arqueo) los aprueba quien tenga
 *   `PERMISO_INVENTARIO_APROBAR`.
 */

/** El único permiso del módulo «Inventario»: quien lo tiene lo ve y lo usa entero. */
export const PERMISO_INVENTARIO = 'inventario:gestionar' as const satisfies CodigoPermiso;
/** Acción reservada del módulo: aprobar ajustes (a mano o los del arqueo). */
export const PERMISO_INVENTARIO_APROBAR = 'inventario:aprobar-ajustes' as const satisfies CodigoPermiso;

export const TIPOS_PRODUCTO = ['producto_registrado', 'medicamento', 'insumo'] as const;
export type TipoProducto = (typeof TIPOS_PRODUCTO)[number];
export const NOMBRE_TIPO_PRODUCTO: Record<TipoProducto, string> = {
  producto_registrado: 'Producto con registro',
  medicamento: 'Producto de uso controlado',
  insumo: 'Insumo',
};

/** Los dos grupos que no se mezclan en una bodega. */
export const GRUPOS_INVENTARIO = ['productos_registrados', 'insumos'] as const;
export type GrupoInventario = (typeof GRUPOS_INVENTARIO)[number];
export const NOMBRE_GRUPO_INVENTARIO: Record<GrupoInventario, string> = {
  productos_registrados: 'Productos con registro y de uso controlado',
  insumos: 'Insumos',
};

/** El grupo de un tipo de producto. Pura. */
export function grupoDeTipo(tipo: TipoProducto): GrupoInventario {
  return tipo === 'insumo' ? 'insumos' : 'productos_registrados';
}

/** ¿Una bodega de ese grupo (null: los dos) admite ese tipo de producto? Pura. */
export function bodegaAdmite(grupoBodega: GrupoInventario | null, tipo: TipoProducto): boolean {
  return grupoBodega === null || grupoBodega === grupoDeTipo(tipo);
}

/** ¿Este tipo exige lote y fecha de vencimiento al entrar? Pura. */
export function exigeLote(tipo: TipoProducto): boolean {
  return tipo !== 'insumo';
}

export const TIPOS_BODEGA = ['principal', 'secundaria', 'consultorio'] as const;
export type TipoBodega = (typeof TIPOS_BODEGA)[number];
export const NOMBRE_TIPO_BODEGA: Record<TipoBodega, string> = {
  principal: 'Principal',
  secundaria: 'Secundaria',
  consultorio: 'Consultorio',
};
/** Para qué sirve cada tipo de bodega, en una frase (la ayuda debajo del campo «Tipo»). */
export const AYUDA_TIPO_BODEGA: Record<TipoBodega, string> = {
  principal: 'Recibe lo que llega del proveedor y surte a las demás.',
  secundaria: 'Recibe de la principal y entrega a la atención.',
  consultorio: 'Lo que se tiene a mano en un consultorio.',
};

export const TIPOS_MOVIMIENTO = ['entrada', 'salida', 'traslado', 'ajuste'] as const;
export type TipoMovimiento = (typeof TIPOS_MOVIMIENTO)[number];
export const NOMBRE_TIPO_MOVIMIENTO: Record<TipoMovimiento, string> = {
  entrada: 'Entrada',
  salida: 'Salida',
  traslado: 'Traslado',
  ajuste: 'Ajuste',
};

export const MOTIVOS_SALIDA = ['cliente', 'vencido', 'danado', 'devolucion', 'otro'] as const;
export type MotivoSalida = (typeof MOTIVOS_SALIDA)[number];
export const NOMBRE_MOTIVO_SALIDA: Record<MotivoSalida, string> = {
  cliente: 'Uso en cliente o servicio',
  vencido: 'Vencido',
  danado: 'Dañado',
  devolucion: 'Devolución o cambio al proveedor',
  otro: 'Otro',
};

/** Días antes del vencimiento en que un lote aparece en las alertas, si el negocio no lo cambia. */
export const DIAS_AVISO_VENCIMIENTO_POR_DEFECTO = 30;
export const DIAS_AVISO_VENCIMIENTO_MAX = 365;

export const NOMBRE_PRODUCTO_MAX = 120;
export const TEXTO_CORTO_MAX = 80;
export const REFERENCIA_MAX = 120;
export const NOTA_MAX = 300;
export const CANTIDAD_MAX = 100000;

//*********************************************************//
//****  Lo que se manda                                  ****//
//*********************************************************//

export interface EntradaProducto {
  tipo: TipoProducto;
  nombre: string;
  casaComercial: string;
  /** Cómo viene: «Caja x 4 jeringas». */
  presentacion: string;
  /** Lo que se cuenta: unidad, jeringa, frasco… */
  unidad: string;
  /** Cuántas unidades suma cada escaneo del código (las que trae la presentación). */
  unidadesPorPresentacion: number;
  codigoBarras: string | null;
  registroSanitario: string | null;
  requiereFrio: boolean;
  stockMinimo: number;
  activo: boolean;
}

export interface EntradaBodega {
  nombre: string;
  tipo: TipoBodega;
  /** El grupo que admite; null: los dos. */
  grupo: GrupoInventario | null;
  activa: boolean;
}

/** Una entrada, una salida o un traslado. Los ajustes van aparte (`EntradaAjuste`). */
export interface EntradaMovimiento {
  tipo: Exclude<TipoMovimiento, 'ajuste'>;
  productoId: string;
  cantidad: number;
  /** Entrada: la bodega que recibe. Traslado: la que recibe. */
  bodegaDestinoId: string | null;
  /** Salida y traslado: de dónde sale. */
  bodegaOrigenId: string | null;
  /** Entrada: el lote nuevo o uno que ya existe (mismo código). */
  lote: string | null;
  vence: string | null;
  /** Salida y traslado: el lote del que sale. */
  loteId: string | null;
  motivo: MotivoSalida | null;
  /** Salida: cliente o servicio, solo como referencia interna. */
  referencia: string | null;
  /** Entrada: proveedor o casa que entrega. */
  proveedor: string | null;
  /** Entrada sin costo (regalo o bonificación del laboratorio). */
  sinCosto: boolean;
  nota: string | null;
}

/** Ajuste a mano: suma o resta unidades de un lote en una bodega. Pide `PERMISO_INVENTARIO_APROBAR`. */
export interface EntradaAjuste {
  productoId: string;
  bodegaId: string;
  loteId: string;
  /** Positiva suma, negativa resta. */
  diferencia: number;
  nota: string;
}

export interface EntradaConteo {
  loteId: string;
  /** Unidades contadas (0 si no hay ninguna). */
  contado: number;
}

//*********************************************************//
//****  Lo que se ve                                     ****//
//*********************************************************//

export interface ProductoVista extends EntradaProducto {
  id: string;
  /** Unidades en todas las bodegas. */
  existencias: number;
  bajoMinimo: boolean;
}

export interface BodegaVista extends EntradaBodega {
  id: string;
  /** Unidades de todos los productos. */
  unidades: number;
}

export type EstadoLote = 'vencido' | 'por_vencer' | 'vigente' | 'sin_fecha';

export interface ExistenciaVista {
  productoId: string;
  producto: string;
  tipo: TipoProducto;
  unidad: string;
  bodegaId: string;
  bodega: string;
  loteId: string;
  lote: string;
  vence: string | null;
  estado: EstadoLote;
  cantidad: number;
}

export interface MovimientoVista {
  id: string;
  tipo: TipoMovimiento;
  productoId: string;
  producto: string;
  unidad: string;
  lote: string;
  vence: string | null;
  cantidad: number;
  origen: string | null;
  destino: string | null;
  motivo: MotivoSalida | null;
  referencia: string | null;
  proveedor: string | null;
  sinCosto: boolean;
  nota: string | null;
  /** Quién lo hizo (null si la persona ya no existe). */
  persona: string | null;
  /** Quién aprobó el ajuste. */
  aprobadoPor: string | null;
  arqueoId: string | null;
  creadoEn: string;
}

export interface AlertaBajoMinimo {
  productoId: string;
  producto: string;
  unidad: string;
  existencias: number;
  stockMinimo: number;
}

export interface AlertaVencimiento {
  productoId: string;
  producto: string;
  loteId: string;
  lote: string;
  vence: string;
  dias: number;
  bodega: string;
  cantidad: number;
  vencido: boolean;
}

export interface ResumenInventario {
  diasAvisoVencimiento: number;
  bajoMinimo: AlertaBajoMinimo[];
  porVencer: AlertaVencimiento[];
}

export type EstadoArqueo = 'abierto' | 'aprobado' | 'descartado';
export const NOMBRE_ESTADO_ARQUEO: Record<EstadoArqueo, string> = {
  abierto: 'En conteo',
  aprobado: 'Aprobado',
  descartado: 'Descartado',
};

export interface LineaArqueo {
  productoId: string;
  producto: string;
  unidad: string;
  codigoBarras: string | null;
  loteId: string;
  lote: string;
  vence: string | null;
  /** Lo que dice el sistema hoy. */
  sistema: number;
  /** null: sin contar. */
  contado: number | null;
  /** contado − sistema; null sin contar. */
  diferencia: number | null;
}

export interface ArqueoVista {
  id: string;
  bodegaId: string;
  bodega: string;
  estado: EstadoArqueo;
  creadoPor: string | null;
  creadoEn: string;
  cerradoPor: string | null;
  cerradoEn: string | null;
  lineas: LineaArqueo[];
  sinContar: number;
  conDiferencia: number;
}

export type ArqueoResumen = Omit<ArqueoVista, 'lineas'>;

//*********************************************************//
//****  Validación (la misma en el panel y en la API)    ****//
//*********************************************************//

export interface Validado<T> {
  valor: T | null;
  detalles: DetalleCampo[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const esUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

const texto = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const opcional = (v: unknown): string | null => texto(v) || null;
const entero = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);

/**
 * El código que manda el lector: sin espacios ni saltos de línea (el lector termina con Enter) y sin caracteres de
 * control. Vacío: null. Pura.
 */
export function limpiarCodigoBarras(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const limpio = v.replace(/[\u0000-\u001f\u007f\s]/g, '');
  return limpio || null;
}

const PATRON_CODIGO = /^[\x21-\x7e]{3,64}$/;

export function validarProducto(cuerpo: unknown): Validado<EntradaProducto> {
  const c = (cuerpo && typeof cuerpo === 'object' ? cuerpo : null) as Record<string, unknown> | null;
  if (!c) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'Faltan los datos del producto.' }] };
  const detalles: DetalleCampo[] = [];
  const tipo = c['tipo'] as TipoProducto;
  if (!(TIPOS_PRODUCTO as readonly string[]).includes(tipo)) detalles.push({ campo: 'tipo', mensaje: 'Elige si es producto con registro, de uso controlado o insumo.' });
  const nombre = texto(c['nombre']);
  if (!nombre) detalles.push({ campo: 'nombre', mensaje: 'Escribe el nombre.' });
  else if (nombre.length > NOMBRE_PRODUCTO_MAX) detalles.push({ campo: 'nombre', mensaje: `Máximo ${NOMBRE_PRODUCTO_MAX} caracteres.` });
  const casaComercial = texto(c['casaComercial']);
  if (casaComercial.length > TEXTO_CORTO_MAX) detalles.push({ campo: 'casaComercial', mensaje: `Máximo ${TEXTO_CORTO_MAX} caracteres.` });
  const presentacion = texto(c['presentacion']);
  if (presentacion.length > TEXTO_CORTO_MAX) detalles.push({ campo: 'presentacion', mensaje: `Máximo ${TEXTO_CORTO_MAX} caracteres.` });
  const unidad = texto(c['unidad']) || 'unidad';
  if (unidad.length > 30) detalles.push({ campo: 'unidad', mensaje: 'Máximo 30 caracteres.' });
  const unidadesPorPresentacion = entero(c['unidadesPorPresentacion'] ?? 1);
  if (unidadesPorPresentacion === null || unidadesPorPresentacion < 1 || unidadesPorPresentacion > 10000) {
    detalles.push({ campo: 'unidadesPorPresentacion', mensaje: 'Un número entero entre 1 y 10.000.' });
  }
  const codigoBarras = limpiarCodigoBarras(c['codigoBarras']);
  if (codigoBarras && !PATRON_CODIGO.test(codigoBarras)) detalles.push({ campo: 'codigoBarras', mensaje: 'El código debe tener entre 3 y 64 letras o números.' });
  const registroSanitario = opcional(c['registroSanitario']);
  if (registroSanitario && registroSanitario.length > 60) detalles.push({ campo: 'registroSanitario', mensaje: 'Máximo 60 caracteres.' });
  if (tipo && tipo !== 'insumo' && (TIPOS_PRODUCTO as readonly string[]).includes(tipo) && !registroSanitario) {
    detalles.push({ campo: 'registroSanitario', mensaje: 'Los productos con registro y los de uso controlado llevan su registro sanitario.' });
  }
  const stockMinimo = entero(c['stockMinimo'] ?? 0);
  if (stockMinimo === null || stockMinimo < 0 || stockMinimo > CANTIDAD_MAX) detalles.push({ campo: 'stockMinimo', mensaje: 'Un número entero desde 0.' });
  const requiereFrio = c['requiereFrio'] ?? false;
  if (typeof requiereFrio !== 'boolean') detalles.push({ campo: 'requiereFrio', mensaje: 'Sí o no.' });
  const activo = c['activo'] ?? true;
  if (typeof activo !== 'boolean') detalles.push({ campo: 'activo', mensaje: 'Sí o no.' });
  if (detalles.length) return { valor: null, detalles };
  return {
    valor: {
      tipo,
      nombre,
      casaComercial,
      presentacion,
      unidad,
      unidadesPorPresentacion: unidadesPorPresentacion!,
      codigoBarras,
      registroSanitario,
      requiereFrio: requiereFrio as boolean,
      stockMinimo: stockMinimo!,
      activo: activo as boolean,
    },
    detalles,
  };
}

export function validarBodega(cuerpo: unknown): Validado<EntradaBodega> {
  const c = (cuerpo && typeof cuerpo === 'object' ? cuerpo : null) as Record<string, unknown> | null;
  if (!c) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'Faltan los datos de la bodega.' }] };
  const detalles: DetalleCampo[] = [];
  const nombre = texto(c['nombre']);
  if (!nombre) detalles.push({ campo: 'nombre', mensaje: 'Escribe el nombre.' });
  else if (nombre.length > TEXTO_CORTO_MAX) detalles.push({ campo: 'nombre', mensaje: `Máximo ${TEXTO_CORTO_MAX} caracteres.` });
  const tipo = c['tipo'] as TipoBodega;
  if (!(TIPOS_BODEGA as readonly string[]).includes(tipo)) detalles.push({ campo: 'tipo', mensaje: 'Elige el tipo de bodega.' });
  const grupo = (c['grupo'] ?? null) as GrupoInventario | null;
  if (grupo !== null && !(GRUPOS_INVENTARIO as readonly string[]).includes(grupo)) detalles.push({ campo: 'grupo', mensaje: 'Elige qué guarda.' });
  const activa = c['activa'] ?? true;
  if (typeof activa !== 'boolean') detalles.push({ campo: 'activa', mensaje: 'Sí o no.' });
  if (detalles.length) return { valor: null, detalles };
  return { valor: { nombre, tipo, grupo, activa: activa as boolean }, detalles };
}

/**
 * Valida la forma de una entrada, salida o traslado (lo que no depende de la base). Lo que sí depende (que el
 * producto exista, que la bodega admita su grupo, que alcancen las existencias) lo comprueba la API.
 *
 * Una entrada con fecha de vencimiento anterior a `hoy` (día de Bogotá) no se recibe: un lote se puede usar hasta el
 * día de su fecha, inclusive ({@link estadoVencimiento}), así que lo que ya venció no entra a existencias. Lo vencido
 * que aparezca en un lote ya registrado se corrige con un ajuste o en el arqueo, que no pasan por aquí.
 */
export function validarMovimiento(cuerpo: unknown, hoy: string = fechaBogota()): Validado<EntradaMovimiento> {
  const c = (cuerpo && typeof cuerpo === 'object' ? cuerpo : null) as Record<string, unknown> | null;
  if (!c) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'Faltan los datos del movimiento.' }] };
  const detalles: DetalleCampo[] = [];
  const tipo = c['tipo'] as EntradaMovimiento['tipo'];
  if (!['entrada', 'salida', 'traslado'].includes(tipo)) detalles.push({ campo: 'tipo', mensaje: 'Elige entrada, salida o traslado.' });
  const productoId = c['productoId'];
  if (!esUuid(productoId)) detalles.push({ campo: 'productoId', mensaje: 'Elige o escanea el producto.' });
  const cantidad = entero(c['cantidad']);
  if (cantidad === null || cantidad < 1 || cantidad > CANTIDAD_MAX) detalles.push({ campo: 'cantidad', mensaje: 'La cantidad es un número entero mayor que 0.' });
  const destino = c['bodegaDestinoId'] ?? null;
  const origen = c['bodegaOrigenId'] ?? null;
  const loteId = c['loteId'] ?? null;
  const lote = opcional(c['lote']);
  const vence = opcional(c['vence']);
  const motivo = (c['motivo'] ?? null) as MotivoSalida | null;
  const referencia = opcional(c['referencia']);
  const proveedor = opcional(c['proveedor']);
  const nota = opcional(c['nota']);
  const sinCosto = c['sinCosto'] ?? false;
  if (typeof sinCosto !== 'boolean') detalles.push({ campo: 'sinCosto', mensaje: 'Sí o no.' });
  if (tipo === 'entrada' || tipo === 'traslado') {
    if (!esUuid(destino)) detalles.push({ campo: 'bodegaDestinoId', mensaje: tipo === 'entrada' ? 'Elige la bodega que recibe.' : 'Elige a qué bodega va.' });
  }
  if (tipo === 'salida' || tipo === 'traslado') {
    if (!esUuid(origen)) detalles.push({ campo: 'bodegaOrigenId', mensaje: 'Elige de qué bodega sale.' });
    if (!esUuid(loteId)) detalles.push({ campo: 'loteId', mensaje: 'Elige el lote.' });
  }
  if (tipo === 'traslado' && esUuid(origen) && origen === destino) detalles.push({ campo: 'bodegaDestinoId', mensaje: 'La bodega de destino debe ser otra.' });
  if (tipo === 'entrada') {
    if (lote && lote.length > 40) detalles.push({ campo: 'lote', mensaje: 'Máximo 40 caracteres.' });
    if (vence && !esFechaValida(vence)) detalles.push({ campo: 'vence', mensaje: 'Revisa la fecha de vencimiento.' });
    else if (vence && vence < hoy) detalles.push({ campo: 'vence', mensaje: 'Ese lote ya está vencido: no se recibe.' });
    if (proveedor && proveedor.length > TEXTO_CORTO_MAX) detalles.push({ campo: 'proveedor', mensaje: `Máximo ${TEXTO_CORTO_MAX} caracteres.` });
  }
  if (tipo === 'salida') {
    if (!motivo || !(MOTIVOS_SALIDA as readonly string[]).includes(motivo)) detalles.push({ campo: 'motivo', mensaje: 'Elige el motivo de la salida.' });
    if (motivo === 'otro' && !nota) detalles.push({ campo: 'nota', mensaje: 'Cuenta en pocas palabras por qué sale.' });
    if (referencia && referencia.length > REFERENCIA_MAX) detalles.push({ campo: 'referencia', mensaje: `Máximo ${REFERENCIA_MAX} caracteres.` });
  }
  if (nota && nota.length > NOTA_MAX) detalles.push({ campo: 'nota', mensaje: `Máximo ${NOTA_MAX} caracteres.` });
  if (detalles.length) return { valor: null, detalles };
  return {
    valor: {
      tipo,
      productoId: productoId as string,
      cantidad: cantidad!,
      bodegaDestinoId: tipo === 'salida' ? null : (destino as string),
      bodegaOrigenId: tipo === 'entrada' ? null : (origen as string),
      lote: tipo === 'entrada' ? lote : null,
      vence: tipo === 'entrada' ? vence : null,
      loteId: tipo === 'entrada' ? null : (loteId as string),
      motivo: tipo === 'salida' ? motivo : null,
      referencia: tipo === 'salida' ? referencia : null,
      proveedor: tipo === 'entrada' ? proveedor : null,
      sinCosto: tipo === 'entrada' ? (sinCosto as boolean) : false,
      nota,
    },
    detalles,
  };
}

export function validarAjuste(cuerpo: unknown): Validado<EntradaAjuste> {
  const c = (cuerpo && typeof cuerpo === 'object' ? cuerpo : null) as Record<string, unknown> | null;
  if (!c) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'Faltan los datos del ajuste.' }] };
  const detalles: DetalleCampo[] = [];
  if (!esUuid(c['productoId'])) detalles.push({ campo: 'productoId', mensaje: 'Elige el producto.' });
  if (!esUuid(c['bodegaId'])) detalles.push({ campo: 'bodegaId', mensaje: 'Elige la bodega.' });
  if (!esUuid(c['loteId'])) detalles.push({ campo: 'loteId', mensaje: 'Elige el lote.' });
  const diferencia = entero(c['diferencia']);
  if (diferencia === null || diferencia === 0 || Math.abs(diferencia) > CANTIDAD_MAX) detalles.push({ campo: 'diferencia', mensaje: 'Escribe cuántas unidades suma (+) o resta (−); no puede ser 0.' });
  const nota = texto(c['nota']);
  if (!nota) detalles.push({ campo: 'nota', mensaje: 'Explica por qué se ajusta.' });
  else if (nota.length > NOTA_MAX) detalles.push({ campo: 'nota', mensaje: `Máximo ${NOTA_MAX} caracteres.` });
  if (detalles.length) return { valor: null, detalles };
  return { valor: { productoId: c['productoId'] as string, bodegaId: c['bodegaId'] as string, loteId: c['loteId'] as string, diferencia: diferencia!, nota }, detalles };
}

export function validarConteo(cuerpo: unknown): Validado<EntradaConteo> {
  const c = (cuerpo && typeof cuerpo === 'object' ? cuerpo : null) as Record<string, unknown> | null;
  if (!c) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'Falta el conteo.' }] };
  const detalles: DetalleCampo[] = [];
  if (!esUuid(c['loteId'])) detalles.push({ campo: 'loteId', mensaje: 'Elige el lote.' });
  const contado = entero(c['contado']);
  if (contado === null || contado < 0 || contado > CANTIDAD_MAX) detalles.push({ campo: 'contado', mensaje: 'Un número entero desde 0.' });
  if (detalles.length) return { valor: null, detalles };
  return { valor: { loteId: c['loteId'] as string, contado: contado! }, detalles };
}

export function validarDiasAviso(cuerpo: unknown): Validado<{ diasAvisoVencimiento: number }> {
  const dias = entero((cuerpo as Record<string, unknown> | null)?.['diasAvisoVencimiento']);
  if (dias === null || dias < 1 || dias > DIAS_AVISO_VENCIMIENTO_MAX) {
    return { valor: null, detalles: [{ campo: 'diasAvisoVencimiento', mensaje: `Entre 1 y ${DIAS_AVISO_VENCIMIENTO_MAX} días.` }] };
  }
  return { valor: { diasAvisoVencimiento: dias }, detalles: [] };
}

//*********************************************************//
//****  Vencimientos y existencias                       ****//
//*********************************************************//

/** Días de `hoy` a `vence` (negativo si ya pasó). Fechas `AAAA-MM-DD`. Pura. */
export function diasParaVencer(vence: string, hoy: string): number {
  return Math.round((Date.parse(`${vence}T00:00:00Z`) - Date.parse(`${hoy}T00:00:00Z`)) / 86400000);
}

/** El estado de un lote. Se puede usar hasta el día de su fecha, inclusive; desde el día siguiente está vencido. Pura. */
export function estadoVencimiento(vence: string | null, hoy: string, diasAviso: number): EstadoLote {
  if (!vence) return 'sin_fecha';
  const dias = diasParaVencer(vence, hoy);
  if (dias < 0) return 'vencido';
  if (dias <= diasAviso) return 'por_vencer';
  return 'vigente';
}

export const NOMBRE_ESTADO_LOTE: Record<EstadoLote, string> = {
  vencido: 'Vencido',
  por_vencer: 'Por vencer',
  vigente: 'Vigente',
  sin_fecha: 'Sin fecha',
};

/** Un movimiento como lo necesita el cálculo de existencias. */
export interface MovimientoExistencias {
  tipo: TipoMovimiento;
  loteId: string;
  bodegaOrigenId: string | null;
  bodegaDestinoId: string | null;
  cantidad: number;
}

/**
 * Existencias por bodega y lote desde los movimientos: lo que entra a una bodega suma y lo que sale de ella resta.
 * Una entrada solo tiene destino, una salida solo origen, un traslado los dos y un ajuste uno de los dos. Clave
 * `bodega|lote`. Es la misma regla que la consulta de la API. Pura.
 */
export function existenciasDesde(movimientos: readonly MovimientoExistencias[]): Map<string, number> {
  const salida = new Map<string, number>();
  const sumar = (bodega: string, lote: string, n: number) => {
    const clave = `${bodega}|${lote}`;
    salida.set(clave, (salida.get(clave) ?? 0) + n);
  };
  for (const m of movimientos) {
    if (m.bodegaDestinoId) sumar(m.bodegaDestinoId, m.loteId, m.cantidad);
    if (m.bodegaOrigenId) sumar(m.bodegaOrigenId, m.loteId, -m.cantidad);
  }
  return salida;
}
