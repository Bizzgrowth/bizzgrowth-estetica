import { Injectable } from '@nestjs/common';
import {
  estaBajoUmbral,
  leerUmbralAviso,
  type SaldoProveedorVista,
  type SaldoYUmbralVista,
  type UmbralAvisoVista,
  type VistaVozElevenlabs,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { DESCRIPCION_PROVEEDORES, PROVEEDORES_CLAVES, type ProveedorClave } from './claves-api';

/** Los proveedores con saldo o consumo a la vista: los de «Proveedores y claves». */
export type ProveedorConSaldo = ProveedorClave;

/**
 * Qué da cada proveedor por API y dónde está su facturación, de su documentación oficial (consultada):
 *  - DeepSeek: `GET /user/balance` (api-docs.deepseek.com/api/get-user-balance); la página de la plataforma es
 *    platform.deepseek.com (la documentación no publica otra de recarga).
 *  - ElevenLabs: `GET /v1/user` → `subscription.character_count` / `character_limit`
 *    (elevenlabs.io/docs/api-reference/user/get); «Credits were previously referred to as "characters"» y la página
 *    de suscripción elevenlabs.io/app/subscription (elevenlabs.io/docs/overview/administration/billing).
 *  - Anthropic: ninguna petición de saldo con la clave de API (platform.claude.com/docs/en/api/overview); los informes
 *    de costo exigen una clave de administrador (platform.claude.com/docs/en/manage-claude/usage-cost-api). La
 *    facturación, platform.claude.com/settings/billing (support.claude.com/en/articles/8977456).
 *  - OpenAI: ninguna petición de saldo; «add credits in your billing settings»,
 *    platform.openai.com/settings/organization/billing (developers.openai.com/api/docs/guides/error-codes).
 *  - Gemini: el saldo «must be done directly within the Google AI Studio Billing tab», aistudio.google.com/billing
 *    (aistudio.google.com/docs/billing).
 */
/**
 * Por proveedor: si publica su saldo, dónde se ve la facturación, su nombre y la unidad en que se mide el saldo cuando
 * se sabe de antemano (los créditos del plan de la voz; también es la que usaba ya `saldoDesdeFila` sin lectura). La de un modelo de IA es la moneda de su cuenta: llega con la lectura.
 */
export const SALDO_POR_PROVEEDOR: Record<ProveedorConSaldo, { publica: boolean; paginaFacturacion: string; nombre: string; unidad: string | null }> = {
  deepseek: { publica: true, paginaFacturacion: 'https://platform.deepseek.com/', nombre: DESCRIPCION_PROVEEDORES.deepseek.nombre, unidad: null },
  elevenlabs: { publica: true, paginaFacturacion: 'https://elevenlabs.io/app/subscription', nombre: DESCRIPCION_PROVEEDORES.elevenlabs.nombre, unidad: 'créditos' },
  anthropic: { publica: false, paginaFacturacion: 'https://platform.claude.com/settings/billing', nombre: DESCRIPCION_PROVEEDORES.anthropic.nombre, unidad: null },
  openai: { publica: false, paginaFacturacion: 'https://platform.openai.com/settings/organization/billing', nombre: DESCRIPCION_PROVEEDORES.openai.nombre, unidad: null },
  gemini: { publica: false, paginaFacturacion: 'https://aistudio.google.com/billing', nombre: DESCRIPCION_PROVEEDORES.gemini.nombre, unidad: null },
};

/** La moneda o la unidad como la lee el negocio («creditos» del servidor → «créditos»). Pura. */
export function monedaVisible(moneda: string | null): string | null {
  if (!moneda) return null;
  if (/^cr[eé]ditos?$/iu.test(moneda)) return 'créditos';
  return moneda.toUpperCase();
}

/** Lo que el servidor dejó de un proveedor en `claves_api_proveedores`. */
export interface FilaSaldo {
  proveedor: string;
  clave_presente: boolean;
  huella_actual?: string | null;
  saldo_estado: string;
  saldo: string | number | null;
  moneda: string | null;
  leido_en: Date | string | null;
  consumo?: string | number | null;
  limite?: string | number | null;
  renueva_en?: Date | string | null;
}

interface FilaUmbral {
  proveedor: string;
  valor: string | number | null;
  actualizado_en: Date | string;
  actualizado_por: string | null;
}

function iso(v: Date | string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  return (v instanceof Date ? v : new Date(v)).toISOString();
}

function numero(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * El saldo de un proveedor de «Proveedores y claves» a partir de lo que dejó el servidor. Sin la clave ni la petición.
 * Pura.
 */
export function saldoDesdeFila(proveedor: ProveedorClave, fila: FilaSaldo | null): SaldoProveedorVista {
  const info = SALDO_POR_PROVEEDOR[proveedor];
  const base: SaldoProveedorVista = {
    disponible: info.publica,
    valor: null,
    moneda: null,
    leidoEn: null,
    motivo: null,
    consumo: null,
    paginaFacturacion: info.paginaFacturacion,
  };
  if (!info.publica) return base;
  if (!fila) return { ...base, motivo: 'Todavía no se ha leído: aparece cuando la clave esté puesta y el servidor la revise.' };
  const leidoEn = iso(fila.leido_en);
  if (!fila.clave_presente || fila.saldo_estado === 'sin_clave') return { ...base, leidoEn, motivo: 'Falta la clave.' };
  // El servidor no puede leerlo (la petición de saldo no está configurada o la clave no deja leer la cuenta): no es una
  // falla, el saldo se ve en la página del proveedor, como el de los que no lo publican.
  if (fila.saldo_estado === 'sin_api') return { ...base, disponible: false, leidoEn };
  if (fila.saldo_estado === 'error') return { ...base, leidoEn, motivo: 'No se pudo leer el saldo en la última revisión. Se vuelve a intentar en 5 minutos.' };
  if (fila.saldo_estado !== 'ok') return { ...base, leidoEn, motivo: 'Todavía no se ha leído. El servidor lo revisa cada 5 minutos.' };
  const moneda = monedaVisible(fila.moneda);
  const usado = numero(fila.consumo);
  const limite = numero(fila.limite);
  return {
    ...base,
    valor: numero(fila.saldo),
    moneda,
    leidoEn,
    consumo: usado !== null && limite !== null ? { usado, limite, unidad: moneda ?? 'créditos', renuevaEn: iso(fila.renueva_en) } : null,
  };
}

/**
 * Saldo + umbral + si está bajo. `unidad`: la del proveedor cuando todavía no hay lectura (los créditos de la voz);
 * `destinatarios`: cuántos correos reciben el aviso («Avisos de la plataforma»). Pura.
 */
export function conUmbral(saldo: SaldoProveedorVista, umbral: FilaUmbral | null, destinatarios: number | null = null, unidad: string | null = null): SaldoYUmbralVista {
  const valor = numero(umbral?.valor);
  const umbralAviso: UmbralAvisoVista = {
    valor,
    moneda: saldo.moneda ?? unidad,
    actualizadoEn: umbral ? iso(umbral.actualizado_en) : null,
    actualizadoPor: umbral?.actualizado_por ?? null,
    destinatarios,
  };
  return { saldo, umbralAviso, bajoUmbral: estaBajoUmbral(saldo.valor, valor) };
}

/** Lo que el monitoreo del servidor recibe de un proveedor (ruta interna). Sin claves ni datos de clientes. */
export interface SaldoParaElServidor {
  proveedor: ProveedorConSaldo;
  nombre: string;
  /** El umbral del CRM; null = sin aviso en el CRM (el servidor usa el suyo de respaldo, si tiene). */
  umbral: number | null;
  valor: number | null;
  moneda: string | null;
  /** ok: hay saldo leído; sin_dato: el proveedor no lo publica, falta la clave o no se ha leído; error: no se pudo leer. */
  lectura: 'ok' | 'sin_dato' | 'error';
  bajo: boolean;
  leidoEn: string | null;
}

/**
 * El saldo, el consumo y el umbral «Avisarme cuando baje de X» de cada proveedor de pago, en un solo sitio: lo usan
 * «Proveedores y claves» (los modelos), Conexiones (la voz) y la ruta interna del monitoreo.
 */
@Injectable()
export class SaldosProveedores {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
  ) {}

  async umbrales(): Promise<Map<string, FilaUmbral>> {
    const r = await this.db.query<FilaUmbral>(
      `SELECT s.proveedor, s.valor, s.actualizado_en, u.nombre_completo AS actualizado_por
       FROM saldos_umbrales s LEFT JOIN usuarios u ON u.id = s.actualizado_por`,
    );
    return new Map(r.rows.map(f => [f.proveedor, f]));
  }

  /** Cuántos correos tiene «Avisos de la plataforma», la lista que recibe el aviso de saldo (sin la fila, ninguno). */
  async destinatariosAvisos(): Promise<number> {
    const r = await this.db.query<{ total: number | string | null }>(`SELECT coalesce(cardinality(destinatarios), 0) AS total FROM avisos_plataforma WHERE id = 1`);
    return r.rows[0] ? Number(r.rows[0].total ?? 0) : 0;
  }

  async filas(): Promise<Map<string, FilaSaldo>> {
    const r = await this.db.query<FilaSaldo>(
      `SELECT proveedor, clave_presente, huella_actual, saldo_estado, saldo, moneda, leido_en, consumo, limite, renueva_en
       FROM claves_api_proveedores`,
    );
    return new Map(r.rows.map(f => [f.proveedor, f]));
  }

  /** La vista de un proveedor de «Proveedores y claves» (con las filas ya leídas, para no consultar una vez por cada uno). */
  vistaDe(proveedor: ProveedorClave, fila: FilaSaldo | null, umbral: FilaUmbral | null, destinatarios: number | null = null): SaldoYUmbralVista {
    return conUmbral(saldoDesdeFila(proveedor, fila), umbral, destinatarios, SALDO_POR_PROVEEDOR[proveedor].unidad);
  }

  async vista(proveedor: ProveedorConSaldo): Promise<SaldoYUmbralVista> {
    const [umbrales, destinatarios] = await Promise.all([this.umbrales(), this.destinatariosAvisos()]);
    const filas = await this.filas();
    return this.vistaDe(proveedor, filas.get(proveedor) ?? null, umbrales.get(proveedor) ?? null, destinatarios);
  }

  /** La fila «ElevenLabs» de Conexiones › Voz: si tiene clave, lo que queda del plan y el umbral de aviso. */
  async vistaElevenlabs(autorizado: boolean): Promise<VistaVozElevenlabs> {
    const [filas, umbrales, destinatarios] = await Promise.all([this.filas(), this.umbrales(), this.destinatariosAvisos()]);
    const fila = filas.get('elevenlabs') ?? null;
    const v = this.vistaDe('elevenlabs', fila, umbrales.get('elevenlabs') ?? null, destinatarios);
    const c = v.saldo.consumo;
    const cifra = (n: number) => Math.round(n).toLocaleString('es-CO');
    const estado: VistaVozElevenlabs['estado'] = !autorizado
      ? 'no_autorizado'
      : fila === null
        ? 'sin_revisar'
        : !fila.clave_presente
          ? 'falta_clave'
          : v.saldo.valor !== null && v.saldo.valor <= 0
            ? 'sin_credito'
            : 'conectado';
    const resumen =
      estado === 'no_autorizado'
        ? 'El negocio todavía no autorizó este servicio.'
        : estado === 'sin_revisar'
          ? 'El servidor todavía no ha revisado la clave.'
          : estado === 'falta_clave'
            ? 'Falta la clave. Se pone en Inteligencia artificial › Proveedores y claves.'
            : c
              ? `${cifra(c.usado)} de ${cifra(c.limite)} ${c.unidad} usados en este periodo del plan.`
              : !v.saldo.disponible
                ? 'Con clave. Su saldo no se muestra aquí: revísalo en la página de ElevenLabs.'
                : (v.saldo.motivo ?? 'Con clave.');
    return { ...v, estado, resumen, huellaClave: fila?.huella_actual ?? null, rutaClave: '/panel/ia/proveedores-y-claves' };
  }

  /** Guarda «Avisarme cuando baje de X» (null lo quita). Queda en la auditoría con el valor de antes y el de ahora. */
  async guardarUmbral(contexto: Contexto, proveedor: ProveedorConSaldo, cuerpo: unknown): Promise<void> {
    const leido = leerUmbralAviso(cuerpo);
    if (!leido.ok) throw new ErrorValidacion(leido.error, [{ campo: 'valor', mensaje: leido.error }]);
    const antes = (await this.umbrales()).get(proveedor) ?? null;
    await this.db.query(
      `INSERT INTO saldos_umbrales (proveedor, valor, actualizado_por, actualizado_en) VALUES ($1, $2, $3, now())
       ON CONFLICT (proveedor) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por,
         actualizado_en = EXCLUDED.actualizado_en`,
      [proveedor, leido.valor, contexto.actor.id],
    );
    await this.auditor.registrar({
      cuentaId: contexto.cuentaId,
      actorId: contexto.actor.id,
      accion: 'saldo_umbral_cambiado',
      recurso: 'saldos_umbrales',
      recursoId: null,
      antes: { proveedor, valor: numero(antes?.valor) },
      despues: { proveedor, valor: leido.valor },
      solicitudId: contexto.solicitudId,
    });
  }

  /**
   * Para el monitoreo del servidor (ruta interna): cada proveedor autorizado con su saldo, el umbral del CRM y si está
   * bajo. El monitoreo manda un correo al cruzar el umbral y otro, «Se recuperó», al volver por encima.
   */
  async paraElServidor(autorizados: ReadonlySet<string>): Promise<{ proveedores: SaldoParaElServidor[] }> {
    const [filas, umbrales] = await Promise.all([this.filas(), this.umbrales()]);
    const salida: SaldoParaElServidor[] = [];
    for (const p of PROVEEDORES_CLAVES) {
      if (!autorizados.has(p)) continue;
      salida.push(this.paraServidor(p, this.vistaDe(p, filas.get(p) ?? null, umbrales.get(p) ?? null), filas.get(p)?.saldo_estado === 'error'));
    }
    return { proveedores: salida };
  }

  private paraServidor(proveedor: ProveedorConSaldo, v: SaldoYUmbralVista, error: boolean): SaldoParaElServidor {
    return {
      proveedor,
      nombre: SALDO_POR_PROVEEDOR[proveedor].nombre,
      umbral: v.umbralAviso.valor,
      valor: v.saldo.valor,
      moneda: v.saldo.moneda,
      lectura: v.saldo.valor !== null ? 'ok' : error ? 'error' : 'sin_dato',
      bajo: v.bajoUmbral,
      leidoEn: v.saldo.leidoEn,
    };
  }
}
