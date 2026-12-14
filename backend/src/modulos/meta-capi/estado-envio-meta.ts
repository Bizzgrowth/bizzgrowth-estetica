import { PATRON_CODIGO_PRUEBA_META, capasQueFaltan, estadoGeneralMeta, type EnvioMetaGeneral, type EnvioMetaLinea } from '../../comun/contratos';
import {
  VARIABLE_CODIGO_PRUEBA,
  configuracionMetaCapi,
  contactosPruebaMetaCapi,
  modoMetaCapi,
  type LectorPanel,
  type ModoMetaCapi,
} from './reglas-meta-capi';

/**
 * el estado de las tres capas del envío a Meta, leído de su única fuente cada vez (sin caché):
 *  · General: `CRM_META_CAPI` del servidor (y si la página del negocio y el contacto de prueba están configurados);
 * Cuenta: `ajustes_cuenta.meta_capi_activo`;
 *  · Línea: `meta_capi_lineas` (161; sin fila, activo).
 * Y cuántos correos reciben el aviso a marketing al apagar (`avisos_marketing`, 168).
 * Lo usan «Conexiones» (cada línea con su «Envío real») y el interruptor de la cuenta (el resumen de las líneas): una
 * sola regla para las dos pantallas y para el ejecutor (`capasQueFaltan`, la misma del panel).
 */

export interface EstadoEnvioMeta extends EnvioMetaGeneral {
  /** El tope tal cual (`apagado`, `prueba`, `encendido`). */
  tope: ModoMetaCapi;
  /** El interruptor de cada línea que alguien tocó (por id de bandeja). Las demás, apagadas. */
  lineas: ReadonlyMap<number, { activo: boolean; cambiadoEn: string | null; cambiadoPor: string | null }>;
}

/** El código de prueba del servidor (`CRM_META_CAPI_TEST_CODE`), si tiene la forma de uno de Meta. */
export function codigoPruebaServidor(entorno: NodeJS.ProcessEnv): string | null {
  const c = (entorno[VARIABLE_CODIGO_PRUEBA] ?? '').trim();
  return PATRON_CODIGO_PRUEBA_META.test(c) ? c : null;
}

/** Sin base (pruebas antiguas de «Conexiones»): el tope del servidor, y la cuenta y toda línea apagadas. */
export function estadoSinBase(entorno: NodeJS.ProcessEnv): EstadoEnvioMeta {
  const tope = modoMetaCapi(entorno);
  return {
    tope,
    general: { estado: estadoGeneralMeta(tope), paginaConfigurada: configuracionMetaCapi(entorno).config !== null, contactoPrueba: contactosPruebaMetaCapi(entorno).length > 0 },
    cuenta: { activo: false, cambiadoEn: null, cambiadoPor: null },
    codigoPrueba: codigoPruebaServidor(entorno),
    avisosMarketing: 0,
    lineas: new Map(),
  };
}

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);

export async function leerEstadoEnvioMeta(db: LectorPanel, cuentaId: string, entorno: NodeJS.ProcessEnv = process.env): Promise<EstadoEnvioMeta> {
  const tope = modoMetaCapi(entorno);
  // Una tras otra: puede ser el cliente de una transacción.
  const cuenta = await db.query(
    `SELECT a.meta_capi_activo, a.meta_capi_cambiado_en, a.meta_capi_codigo_prueba, u.nombre_completo AS nombre
     FROM ajustes_cuenta a LEFT JOIN usuarios u ON u.id = a.meta_capi_cambiado_por WHERE a.cuenta_id = $1`,
    [cuentaId],
  );
  const lineas = await db.query(
    `SELECT l.bandeja_id, l.activo, l.cambiado_en, u.nombre_completo AS nombre
     FROM meta_capi_lineas l LEFT JOIN usuarios u ON u.id = l.cambiado_por WHERE l.cuenta_id = $1`,
    [cuentaId],
  );
  const marketing = await db.query(`SELECT cardinality(destinatarios) AS n FROM avisos_marketing WHERE id = $1`, [1]);
  const c = cuenta.rows[0] ?? {};
  const guardado = typeof c['meta_capi_codigo_prueba'] === 'string' ? (c['meta_capi_codigo_prueba'] as string) : null;
  const base = estadoSinBase(entorno);
  return {
    tope,
    general: base.general,
    cuenta: { activo: c['meta_capi_activo'] === true, cambiadoEn: iso(c['meta_capi_cambiado_en']), cambiadoPor: (c['nombre'] as string | null) ?? null },
    codigoPrueba: guardado ?? base.codigoPrueba,
    avisosMarketing: Number(marketing.rows[0]?.['n'] ?? 0),
    lineas: new Map(
      lineas.rows.map(f => [
        Number(f['bandeja_id']),
        { activo: f['activo'] === true, cambiadoEn: iso(f['cambiado_en']), cambiadoPor: (f['nombre'] as string | null) ?? null },
      ]),
    ),
  };
}

/** El envío de una línea: su interruptor y si de verdad se envía (las tres capas). */
export function envioDeLinea(estado: EstadoEnvioMeta, bandejaId: number): EnvioMetaLinea {
  // Sin fila, activa: solo se apaga desde Conexiones.
  const linea = estado.lineas.get(bandejaId) ?? { activo: true, cambiadoEn: null, cambiadoPor: null };
  const falta = capasQueFaltan(estado.general.estado, estado.cuenta.activo, linea.activo);
  return { ...linea, envioReal: falta.length === 0, falta };
}

/** Lo que va a la pantalla de las capas de arriba (sin el tope crudo ni el mapa de líneas). */
export function vistaGeneral(estado: EstadoEnvioMeta): EnvioMetaGeneral {
  return { general: estado.general, cuenta: estado.cuenta, codigoPrueba: estado.codigoPrueba, avisosMarketing: estado.avisosMarketing };
}
