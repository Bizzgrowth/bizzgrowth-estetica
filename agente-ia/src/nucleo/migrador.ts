import { readFileSync } from 'fs';
import { join } from 'path';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { BaseDatos } from './base-datos';

/**
 * Migraciones de la base `agente`, en orden y una sola vez cada una.
 *
 * Un archivo en `sql/` no se ejecuta por estar ahí: tiene que figurar en
 * `VERSIONES`. Cada migración y su registro van en la misma transacción, y un
 * candado de sesión impide que dos arranques simultáneos migren a la vez.
 */
export const VERSIONES: ReadonlyArray<readonly [string, string]> = [
  ['001', '001_inicial.sql'],
  ['002', '002_conocimiento_llm.sql'],
  ['003', '003_turno_esperando.sql'],
  ['004', '004_devuelta_al_bot.sql'],
  ['005', '005_rechazos_sin_turno.sql'],
  ['006', '006_consumo_voz.sql'],
  ['007', '007_cerebro.sql'],
  ['008', '008_rafaga_en_espera.sql'], // AGN la ráfaga que espera respuesta (sin texto del cliente)
  ['009', '009_anuncio.sql'], // ANUNCIO: el anuncio de Meta por el que llegó la conversación (sin ctwa_clid)
  ['010', '010_seguimiento.sql'], // : seguimiento único si el cliente no responde (sombra/enviado/omitido)
  ['011', '011_seguimiento_agenda.sql'], // seguimiento de la agenda (oferta, datos, resumen) una vez por espera
  ['012', '012_agenda_ajustes.sql'], // fecha del primer arranque con la visibilidad de la agenda
  ['013', '013_conversaciones_bandeja.sql'], // la bandeja de la conversación, para filtrar el seguimiento en el SQL
  ['014', '014_trazas_turno.sql'], // la traza seudonimizada de cada turno (retención AGENTE_TRAZAS_DIAS, 30 días como máximo)
  ['015', '015_config_ia_cache.sql'], // la última configuración del módulo IA leída del CRM (respaldo si no responde)
  ['016', '016_conocimiento_crm_cache.sql'], // : la última respuesta buena del conocimiento del CRM (respaldo del modo con IA)
  ['017', '017_eventos_modelo.sql'], // : fallos, respaldos y último proveedor del modelo de las últimas 24 h (Conexiones)
];

/** Número arbitrario y fijo para `pg_advisory_lock`: «agente» en ASCII. */
const CANDADO = 97103101110116;

@Injectable()
export class Migrador implements OnModuleInit {
  private readonly log = new Logger('Migrador');

  constructor(private readonly db: BaseDatos) {}

  async onModuleInit(): Promise<void> {
    const cliente = await this.db.pool.connect();
    try {
      await cliente.query('SELECT pg_advisory_lock($1)', [CANDADO]);
      await cliente.query(`CREATE TABLE IF NOT EXISTS schema_migraciones (version varchar(20) PRIMARY KEY, aplicada_en timestamptz NOT NULL DEFAULT now())`);
      for (const [version, archivo] of VERSIONES) {
        const ya = await cliente.query('SELECT 1 FROM schema_migraciones WHERE version = $1', [version]);
        if ((ya.rowCount ?? 0) > 0) continue;
        await cliente.query('BEGIN');
        try {
          await cliente.query(readFileSync(join(process.cwd(), 'sql', archivo), 'utf8'));
          await cliente.query('INSERT INTO schema_migraciones (version) VALUES ($1)', [version]);
          await cliente.query('COMMIT');
          this.log.log(`Migración ${version} aplicada`);
        } catch (error) {
          await cliente.query('ROLLBACK');
          throw error;
        }
      }
    } finally {
      await cliente.query('SELECT pg_advisory_unlock($1)', [CANDADO]).catch(() => undefined);
      cliente.release();
    }
  }
}
