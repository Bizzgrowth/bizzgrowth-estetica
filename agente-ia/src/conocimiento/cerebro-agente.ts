import { Injectable, Logger, OnApplicationBootstrap, Optional } from '@nestjs/common';
import { BaseDatos } from '../nucleo/base-datos';
import { Configuracion } from '../nucleo/configuracion';
import { CARPETA_CEREBRO, cargarCerebro, type Cerebro, type Pieza } from './cerebro';
import { recuperarPiezas, type Consultable, type EntradaRecuperacion, type Senales } from './recuperar';

export interface Recuperacion {
  piezas: Pieza[];
  senales: Senales;
}

/** Lo mínimo de la base para indexar: consulta y transacción. */
export interface BaseIndexable {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  transaccion<T>(trabajo: (c: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) => Promise<T>): Promise<T>;
}

/**
 * Carga las piezas del cerebro en `cerebro_pieza` si su huella no es la
 * última cargada o si la tabla no tiene sus piezas (como el conocimiento de la
 * web). Idempotente: con la misma huella y la tabla completa no hace nada;
 * si no, reemplaza todo en una transacción.
 */
export async function indexarCerebro(db: BaseIndexable, cerebro: Cerebro): Promise<boolean> {
  const ultima = await db.query<{ hash: string }>('SELECT hash FROM cerebro_version ORDER BY cargado_en DESC LIMIT 1');
  // Misma huella Y las piezas en la tabla: si un cerebro inválido la vació entre medias (o alguien la tocó), se reindexa.
  const filas = await db.query<{ n: string }>('SELECT count(*)::text AS n FROM cerebro_pieza');
  if (ultima.rows[0]?.hash === cerebro.hash && Number(filas.rows[0]?.n ?? -1) === cerebro.piezas.size) return false;
  await db.transaccion(async (c) => {
    await c.query('DELETE FROM cerebro_pieza');
    for (const p of cerebro.piezas.values()) {
      await c.query('INSERT INTO cerebro_pieza (clave, tipo, estado, titulo, nombres, texto) VALUES ($1,$2,$3,$4,$5,$6)', [
        p.clave,
        p.tipo,
        p.estado,
        p.titulo,
        p.nombres,
        p.texto,
      ]);
    }
    await c.query(
      `INSERT INTO cerebro_version (hash, version, piezas) VALUES ($1,$2,$3)
       ON CONFLICT (hash) DO UPDATE SET cargado_en = now(), version = EXCLUDED.version, piezas = EXCLUDED.piezas`,
      [cerebro.hash, cerebro.version, cerebro.piezas.size],
    );
  });
  return true;
}

/**
 * El cerebro en el agente. Al arrancar (después de las
 * migraciones) lo lee de `conocimiento/cerebro/`, lo valida y lo indexa. Si no
 * valida, o si `AGENTE_CEREBRO=apagado`, el agente arranca sin cerebro y
 * responde como antes (`disponible() === null`); lo dice en el log y en
 * `/salud`. Nunca tumba el arranque.
 */
@Injectable()
export class CerebroAgente implements OnApplicationBootstrap {
  private readonly log = new Logger('Cerebro');
  private cargado: Cerebro | null = null;
  /** Lo que se sabe de la carga, para `/salud` (sin textos). */
  estado: { cargado: boolean; version: string | null; hash: string | null; motivo: string | null } = {
    cargado: false,
    version: null,
    hash: null,
    motivo: 'sin cargar',
  };

  /** De dónde se lee. Solo las pruebas la cambian. */
  carpeta = CARPETA_CEREBRO;

  constructor(
    private readonly db: BaseDatos,
    @Optional() private readonly configuracion?: Configuracion,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.cargar(this.carpeta);
  }

  /** Carga (o descarta) el cerebro de `carpeta`. Nunca lanza. */
  async cargar(carpeta: string = this.carpeta): Promise<void> {
    if (this.configuracion?.cerebro === 'apagado') {
      this.cargado = null;
      this.estado = { cargado: false, version: null, hash: null, motivo: 'AGENTE_CEREBRO=apagado' };
      this.log.warn('Cerebro apagado (AGENTE_CEREBRO=apagado): el agente responde como antes.');
      return;
    }
    const carga = cargarCerebro(carpeta);
    if (!carga.ok) {
      this.cargado = null;
      this.estado = { cargado: false, version: null, hash: null, motivo: 'no valida' };
      this.log.error(`El cerebro NO valida y el agente arranca SIN cerebro (comportamiento de antes). Errores: ${carga.errores.join(' | ').slice(0, 1500)}`);
      await this.db.query('DELETE FROM cerebro_pieza').catch((error) => this.log.warn(`No se pudo vaciar cerebro_pieza: ${String(error).slice(0, 160)}`));
      return;
    }
    try {
      const nuevo = await indexarCerebro(this.db as unknown as BaseIndexable, carga.cerebro);
      this.cargado = carga.cerebro;
      this.estado = { cargado: true, version: carga.cerebro.version, hash: carga.cerebro.hash.slice(0, 12), motivo: null };
      const porEstado = [...carga.cerebro.piezas.values()].reduce<Record<string, number>>((a, p) => ({ ...a, [p.estado]: (a[p.estado] ?? 0) + 1 }), {});
      this.log.log(
        `Cerebro ${carga.cerebro.version} (${carga.cerebro.hash.slice(0, 12)}) ${nuevo ? 'cargado' : 'ya estaba cargado'}: ${carga.cerebro.piezas.size} piezas ${JSON.stringify(porEstado)}.`,
      );
    } catch (error) {
      this.cargado = null;
      this.estado = { cargado: false, version: carga.cerebro.version, hash: carga.cerebro.hash.slice(0, 12), motivo: 'no se pudo indexar' };
      this.log.error(`El cerebro valida pero no se pudo indexar: el agente arranca SIN cerebro. ${String(error).slice(0, 300)}`);
    }
  }

  /** El cerebro cargado, o `null` (apagado, inválido o sin indexar). */
  disponible(): Cerebro | null {
    return this.cargado;
  }

  /** Las piezas para este turno. Lanza si la base falla; `null` sin cerebro. */
  async recuperar(entrada: EntradaRecuperacion): Promise<Recuperacion | null> {
    const cerebro = this.cargado;
    if (!cerebro) return null;
    return recuperarPiezas(this.db as unknown as Consultable, cerebro, entrada);
  }
}
