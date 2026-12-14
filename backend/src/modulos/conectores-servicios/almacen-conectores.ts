import { Inject, Injectable } from '@nestjs/common';
import type { ServicioConector } from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';

/**
 * Las filas de `conectores_servicio` (migración 141). Lo único que toca la tabla: leer, guardar y anotar el
 * último «Probar conexión» o el último uso. El secreto se guarda cifrado con la llave del CRM (`Cifrador`,
 * AES-256-GCM) y solo se descifra aquí, para usarlo; ninguna vista lo devuelve.
 */

/** Los servicios con fila propia en `conectores_servicio`. */
export type ServicioGuardado = ServicioConector;

export interface FilaConector {
  servicio: ServicioGuardado;
  encendido: boolean;
  datos: Record<string, unknown>;
  secretoCifrado: string | null;
  huella: string | null;
  pruebaOk: boolean | null;
  pruebaEn: Date | null;
  pruebaDetalle: string | null;
  usoOk: boolean | null;
  usoEn: Date | null;
  usoDetalle: string | null;
  actualizadoPor: string | null;
  actualizadoEn: Date | null;
}

export interface CambioFila {
  encendido?: boolean;
  /** Se mezcla con lo que había (una clave con `null` se borra). */
  datos?: Record<string, unknown>;
  /** `undefined`: no cambia; `null`: se borra; texto: se cifra y se guarda. */
  secreto?: string | null;
  /** Los 4 últimos caracteres que se enseñan del secreto (se borra con él). */
  huella?: string | null;
  /** Al cambiar lo que se usa para conectar, la última prueba deja de valer. */
  olvidarPrueba?: boolean;
}

const COLUMNAS = `c.servicio, c.encendido, c.datos, c.secreto_cifrado, c.huella, c.prueba_ok, c.prueba_en, c.prueba_detalle,
  c.uso_ok, c.uso_en, c.uso_detalle, u.nombre_completo AS actualizado_por, c.actualizado_en`;

@Injectable()
export class AlmacenConectores {
  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'cifrar' | 'descifrar'>,
  ) {}

  async leer(servicio: ServicioGuardado): Promise<FilaConector | null> {
    const r = await this.db.query<Record<string, unknown>>(
      `SELECT ${COLUMNAS} FROM conectores_servicio c LEFT JOIN usuarios u ON u.id = c.actualizado_por WHERE c.servicio = $1`,
      [servicio],
    );
    const f = r.rows[0];
    if (!f) return null;
    const fecha = (v: unknown) => (v === null || v === undefined ? null : v instanceof Date ? v : new Date(String(v)));
    const datos = typeof f['datos'] === 'string' ? (JSON.parse(f['datos']) as Record<string, unknown>) : ((f['datos'] as Record<string, unknown>) ?? {});
    return {
      servicio,
      encendido: f['encendido'] === true,
      datos,
      secretoCifrado: (f['secreto_cifrado'] as string | null) ?? null,
      huella: (f['huella'] as string | null) ?? null,
      pruebaOk: (f['prueba_ok'] as boolean | null) ?? null,
      pruebaEn: fecha(f['prueba_en']),
      pruebaDetalle: (f['prueba_detalle'] as string | null) ?? null,
      usoOk: (f['uso_ok'] as boolean | null) ?? null,
      usoEn: fecha(f['uso_en']),
      usoDetalle: (f['uso_detalle'] as string | null) ?? null,
      actualizadoPor: (f['actualizado_por'] as string | null) ?? null,
      actualizadoEn: fecha(f['actualizado_en']),
    };
  }

  /** El secreto en claro, para usarlo en el momento. null si no hay o no se puede descifrar. */
  secreto(fila: FilaConector | null): string | null {
    if (!fila?.secretoCifrado) return null;
    try {
      return this.cifrador.descifrar(fila.secretoCifrado);
    } catch {
      return null;
    }
  }

  /** cifra un secreto que no va en `secreto_cifrado` (el token de Twilio, dentro de `datos.twilio`). */
  cifrarAparte(texto: string): string {
    return this.cifrador.cifrar(texto);
  }

  /** el secreto de `cifrarAparte`, en claro, para usarlo en el momento. null si no se puede descifrar. */
  descifrarAparte(cifrado: string | null | undefined): string | null {
    if (!cifrado) return null;
    try {
      return this.cifrador.descifrar(cifrado);
    } catch {
      return null;
    }
  }

  async guardar(servicio: ServicioGuardado, cambio: CambioFila, actorId: string | null): Promise<void> {
    const actual = await this.leer(servicio);
    const datos: Record<string, unknown> = { ...(actual?.datos ?? {}) };
    for (const [clave, valor] of Object.entries(cambio.datos ?? {})) {
      if (valor === null || valor === undefined) delete datos[clave];
      else datos[clave] = valor;
    }
    const secreto = cambio.secreto === undefined ? (actual?.secretoCifrado ?? null) : cambio.secreto === null ? null : this.cifrador.cifrar(cambio.secreto);
    const huella = cambio.secreto === null ? null : cambio.huella !== undefined ? cambio.huella : (actual?.huella ?? null);
    const olvidar = cambio.olvidarPrueba === true;
    await this.db.query(
      `INSERT INTO conectores_servicio (servicio, encendido, datos, secreto_cifrado, huella, actualizado_por, actualizado_en)
       VALUES ($1, $2, $3::jsonb, $4, $5, $6, now())
       ON CONFLICT (servicio) DO UPDATE SET
         encendido = EXCLUDED.encendido, datos = EXCLUDED.datos, secreto_cifrado = EXCLUDED.secreto_cifrado,
         huella = EXCLUDED.huella, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now(),
         prueba_ok = CASE WHEN $7 THEN NULL ELSE conectores_servicio.prueba_ok END,
         prueba_en = CASE WHEN $7 THEN NULL ELSE conectores_servicio.prueba_en END,
         prueba_detalle = CASE WHEN $7 THEN NULL ELSE conectores_servicio.prueba_detalle END`,
      [servicio, cambio.encendido ?? actual?.encendido ?? false, JSON.stringify(datos), secreto, huella, actorId, olvidar],
    );
  }

  async anotarPrueba(servicio: ServicioGuardado, ok: boolean, detalle: string): Promise<void> {
    await this.db.query(
      `INSERT INTO conectores_servicio (servicio, prueba_ok, prueba_en, prueba_detalle) VALUES ($1, $2, now(), $3)
       ON CONFLICT (servicio) DO UPDATE SET prueba_ok = $2, prueba_en = now(), prueba_detalle = $3`,
      [servicio, ok, detalle.slice(0, 300)],
    );
  }

  async anotarUso(servicio: ServicioGuardado, ok: boolean, detalle: string): Promise<void> {
    await this.db.query(
      `INSERT INTO conectores_servicio (servicio, uso_ok, uso_en, uso_detalle) VALUES ($1, $2, now(), $3)
       ON CONFLICT (servicio) DO UPDATE SET uso_ok = $2, uso_en = now(), uso_detalle = $3`,
      [servicio, ok, detalle.slice(0, 300)],
    );
  }

  /**
   * Mezcla `parche` en `datos` de una fila que ya existe, sin tocar quién la cambió por última vez ni la prueba.
   * Para lo que informa un proceso del servidor (el resultado de la copia de la noche). `null` borra la clave.
   */
  async mezclarDatos(servicio: ServicioGuardado, parche: Record<string, unknown>): Promise<void> {
    await this.db.query(`UPDATE conectores_servicio SET datos = datos || $2::jsonb WHERE servicio = $1`, [servicio, JSON.stringify(parche)]);
  }
}
