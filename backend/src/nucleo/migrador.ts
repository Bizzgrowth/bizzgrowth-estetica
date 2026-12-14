import { readFileSync } from 'fs';
import { join } from 'path';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { sembrarReglasAgente } from '../chatbot/sembrar-reglas';
import { BaseDatos } from './base-datos';
import { Configuracion } from './configuracion';
import { Semilla } from './semilla';

/**
 * El error de PostgreSQL de una tabla que todavía no existe (`42P01 undefined_table`): quien lee al
 * arrancar lo trata como «sin configurar», no como un fallo. Pura.
 */
export function tablaAusente(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { code?: unknown }).code === '42P01';
}

/** Tope por consulta durante las migraciones y la siembra: en frío (CPU al límite) el esquema tarda mucho más que los 10 s del pool. */
export const TOPE_MIGRACION_MS = 180_000;

/**
 * ¿El fallo es de los que pasan solos mientras PostgreSQL arranca o está saturado (conexión rechazada o cortada,
 * «starting up», tiempo de espera de consulta o de conexión agotado)? Esos se reintentan; un error de SQL, no. Pura.
 */
export function errorTransitorio(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  const codigo = typeof code === 'string' ? code : '';
  if (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE'].includes(codigo)) return true;
  // 57P03 cannot_connect_now (arrancando), 57P01 admin_shutdown, 57014 query_canceled (statement_timeout), 08xxx conexión.
  if (codigo === '57P03' || codigo === '57P01' || codigo === '57014' || codigo.startsWith('08')) return true;
  const texto = typeof message === 'string' ? message : '';
  return /query read timeout|timeout exceeded when trying to connect|connection terminated|connection timeout|starting up|the database system is/i.test(texto);
}

/** Pausas (ms) entre intentos: 1, 2, 4, 8 y 15 s, y 15 s después; suma ~3 min antes de rendirse. */
export function pausaReintento(intento: number): number {
  return Math.min(15_000, 1000 * 2 ** Math.max(0, intento - 1));
}

/**
 * Aplica las migraciones en orden y siembra los datos de arranque.
 *
 * **Un archivo en `sql/` no se ejecuta por estar ahí: tiene que figurar en la
 * lista `versiones` de abajo.** Añadir el `.sql` y olvidar la línea no da
 * ningún error al arrancar; simplemente la tabla no existe, y el fallo
 * aparece mucho después, cuando alguien usa la pantalla que la necesita y
 * recibe un 500 con «relation ... does not exist».
 */
@Injectable()
export class Migrador implements OnModuleInit {
  /** Público para que una prueba lo sustituya y lea los avisos. */
  registro: Pick<Logger, 'warn'> = new Logger('Migrador');

  constructor(
    private readonly db: BaseDatos,
    private readonly semilla: Semilla,
    private readonly configuracion: Configuracion,
  ) {}

  /** Resuelve {@link listo}. Va antes que `listo`: los campos se inician en orden. */
  private avisarListo: () => void = () => undefined;

  /**
   * se cumple cuando termina el migrador (bien o mal; en el worker, en el acto). Nest arranca
   * a la vez todos los `onModuleInit` de un módulo (`Promise.all` en `@nestjs/core` 10.4, `on-module-init.hook.js`): quien
   * lea una tabla al arrancar la espera aquí. Sin esto, la aplicación de Meta leía `conexiones_meta_app` antes de
   * que el esquema la creara y avisaba «no se pudo descifrar (relation … does not exist)».
   */
  readonly listo: Promise<void> = new Promise<void>(resolver => {
    this.avisarListo = resolver;
  });

  /** Número máximo de intentos de migrar mientras la base no responda; público para que una prueba lo acorte. */
  intentosMaximos = 14;
  /** Espera entre intentos; público para que una prueba no espere de verdad. */
  esperar: (ms: number) => Promise<void> = ms => new Promise(resolver => setTimeout(resolver, ms));

  async onModuleInit(): Promise<void> {
    try {
      await this.migrarConReintentos();
    } finally {
      this.avisarListo();
    }
  }

  /**
   * Con la carga alta o PostgreSQL todavía arrancando, la primera consulta falla («Query read timeout», conexión
   * rechazada). Todo lo que hace {@link migrar} es idempotente, así que se repite con pausa creciente mientras el
   * fallo sea transitorio; cualquier otro error (SQL mal escrito) sale de inmediato.
   */
  private async migrarConReintentos(): Promise<void> {
    for (let intento = 1; ; intento++) {
      try {
        await this.migrar();
        return;
      } catch (error) {
        if (!errorTransitorio(error) || intento >= this.intentosMaximos) throw error;
        const pausa = pausaReintento(intento);
        this.registro.warn(`La base no está lista (${(error as Error).message}); reintento ${intento}/${this.intentosMaximos - 1} en ${Math.round(pausa / 1000)} s.`);
        await this.esperar(pausa);
      }
    }
  }

  private async migrar(): Promise<void> {
    // Las migraciones no llevan bloqueo: si la API y el worker arrancaran a la
    // vez, los dos aplicarían la misma. Migra la API; el worker arranca
    // después de que ella esté sana (depends_on en ops/compose/prod).
    if (this.configuracion.modoProceso === 'worker') return;
    await this.db.query(`
      CREATE TABLE IF NOT EXISTS schema_migraciones (
        version varchar(20) PRIMARY KEY,
        aplicada_en timestamptz NOT NULL DEFAULT now()
      )
    `);
    const versiones = [['001', '001_esquema_inicial.sql']] as const;
    for (const [version, archivo] of versiones) {
      const ya = await this.db.query(`SELECT version FROM schema_migraciones WHERE version = $1`, [version]);
      if ((ya.rowCount ?? 0) > 0) continue;
      const sql = readFileSync(join(process.cwd(), 'sql', archivo), 'utf8');
      // En el primer arranque en frío (imágenes compilándose, CPU al límite) el esquema tarda más que el tope de 10 s
      // del pool: esta migración corre con su propio tope de 3 min, igual que la siembra del módulo IA.
      await this.db.transaccion(async (cliente) => {
        await cliente.query(`SET LOCAL statement_timeout = '${TOPE_MIGRACION_MS / 1000}s'`);
        await cliente.query({ text: sql, query_timeout: TOPE_MIGRACION_MS } as never);
        await cliente.query(`INSERT INTO schema_migraciones (version) VALUES ($1)`, [version]);
      });
    }
    await this.semilla.aplicar();
    await this.reglasDeCuentasExistentes();
    await this.moduloIaDeCuentasExistentes();
  }

  /**
   * Siembra la versión 1 del módulo IA en las cuentas que nunca lo publicaron.
   *
   * En una base nueva la cuenta la crea la semilla, después de las migraciones:
   * sin esto, esa cuenta arrancaría con el panel vacío. `sembrar_modulo_ia` no hace nada
   * si la cuenta ya publicó alguna versión, así que puede correr en cada
   * arranque sin pisar lo que el negocio haya cambiado.
   */
  private async moduloIaDeCuentasExistentes(): Promise<void> {
    // Corre con su propio tope (3 min) y, si falla, avisa y el CRM arranca igual; la siembra es idempotente y se
    // reintenta en el siguiente arranque.
    try {
      await this.db.transaccion(async (cliente) => {
        await cliente.query(`SET LOCAL statement_timeout = '180s'`);
        await cliente.query({ text: `SELECT sembrar_modulo_ia(id) FROM cuentas`, query_timeout: 180_000 } as never);
      });
    } catch (error) {
      this.registro.warn(`La siembra del módulo IA no terminó (${(error as Error).message}); el CRM arranca igual y se reintenta en el siguiente arranque.`);
    }
  }

  /**
   * Siembra las reglas del agente en las cuentas que ya existían.
   *
   * La semilla solo actúa cuando crea la cuenta, así que una base que ya
   * estaba montada se quedaba con las tablas creadas y vacías: el agente sin
   * ninguna regla configurada, que es justo lo que no puede pasar.
   *
   * `sembrarReglasAgente` es idempotente, así que esto puede correr en cada
   * arranque sin pisar lo que el negocio haya cambiado.
   */
  private async reglasDeCuentasExistentes(): Promise<void> {
    const cuentas = await this.db.query<{ id: string }>(`SELECT id FROM cuentas`);
    for (const cuenta of cuentas.rows) {
      await sembrarReglasAgente(this.db, cuenta.id);
    }
  }
}
