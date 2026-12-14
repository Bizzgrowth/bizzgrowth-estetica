/**
 * Lo que se filtra de lo que sale por la API hacia el panel: tokens del modelo en las trazas, interruptores de topes de
 * consumo en el prompt visible y campos de consumo de la auditoría. El saldo y el consumo del plan de cada proveedor de
 * pago no pasan por aquí: se muestran en su sitio (`claves-api/saldos.ts`), con su umbral de aviso.
 *
 * Desde el segundo tampoco se muestran las cifras de dinero de Campañas (costo por mensaje, costo estimado,
 * rentabilidad, presupuesto del mes); el freno del presupuesto sigue en el servidor. Fuera de esto, a propósito: el costo
 * de la asesoría (precio al cliente), el ingreso de pagos validados y los saldos de órdenes y pagos.
 *
 * Puro.
 */

/**
 * Textos de consumo del servicio (para quitar reglas e interruptores que los mencionan). Estrecho a propósito: «saldo»
 * a secas no cuenta, porque el saldo de una orden o de un pago del cliente sí se enseña.
 */
export const PATRON_CONSUMO =
  /\btokens\b|\bsaldo (del|de la|de los) (modelo|proveedor|proveedores|voz|servicio)\b|\bconsumo (del|de la|de) (modelo|voz|IA|tokens)\b|\bgast(o|a|ar) (de )?saldo\b|\bUSD\b|\brec[aá]rg/i;

/** Nombres de variables de entorno de consumo (topes de tokens, saldo, caracteres o minutos de voz al día). */
export const VARIABLE_DE_CONSUMO = /(TOKENS|SALDO|CONSUMO|COSTO|GASTO|USD|CARACTERES_DIA|MINUTOS_DIA|CUOTA|PRESUPUESTO)/i;

/** Eventos de auditoría que solo hablan del consumo (contador de voz, sus alertas y su conciliación). */
export const RECURSOS_AUDITORIA_CONSUMO: readonly string[] = ['consumo_voz'];
export const ACCIONES_AUDITORIA_CONSUMO: readonly string[] = ['voz_alerta_consumo', 'voz_conciliado', 'voz_cola_reactivada'];

/** Campos de `antes`/`despues` de la auditoría que son consumo; el resto del evento se ve igual. */
export const CAMPOS_AUDITORIA_CONSUMO: ReadonlySet<string> = new Set([
  'tokens',
  'tokensEntrada',
  'tokensSalida',
  'tokensReservados',
  'tokensDia',
  'tokensHoy',
  'minutosFacturados',
  'minutosConsumidos',
  'minutosProveedor',
  'minutosPropios',
  'minutosCuota',
  'cuota',
  'saldo',
  'saldoUsd',
  'umbralUsd',
  'costoUsd',
  'consumo',
  // (Campañas): lo que cuesta el envío y el presupuesto en dinero (alertas 80/100 del presupuesto de campañas).
  'presupuesto',
  'presupuestoMes',
  'costoMensaje',
  'moneda',
  'roi',
]);

/** Por acción, campos que solo en ella son consumo (en otras significan otra cosa). */
const CAMPOS_POR_ACCION: Readonly<Record<string, readonly string[]>> = {
  // `porcentaje` aquí es el porcentaje de la cuota de minutos.
  voz_llamada_rechazada: ['porcentaje'],
};

type Objeto = Record<string, unknown>;

function esObjeto(v: unknown): v is Objeto {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Copia de `datos` sin los campos de consumo, también dentro de objetos anidados (p. ej. `campos`). */
export function sinCamposDeConsumo(datos: Objeto | null, accion = ''): Objeto | null {
  if (!datos) return datos;
  const extra = new Set(CAMPOS_POR_ACCION[accion] ?? []);
  const limpiar = (o: Objeto): Objeto =>
    Object.fromEntries(
      Object.entries(o)
        .filter(([k]) => !CAMPOS_AUDITORIA_CONSUMO.has(k) && !extra.has(k))
        .map(([k, v]) => [k, esObjeto(v) ? limpiar(v) : v]),
    );
  return limpiar(datos);
}

/** La traza de un turno sin los tokens del modelo: se queda el proveedor y cuántas consultas hizo. */
export function trazaSinConsumo<T>(traza: T): T {
  if (!esObjeto(traza)) return traza;
  const modelo = traza['modelo'];
  if (!esObjeto(modelo)) return traza;
  const { tokensEntrada: _e, tokensSalida: _s, ...resto } = modelo;
  return { ...traza, modelo: resto } as T;
}
