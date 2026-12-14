/*
 * ─── El conocimiento del negocio viene del CRM; si no responde, la última respuesta buena del CRM ────────
 *
 * (de DUPLICACION-MODULO-IA.md): el agente con IA (`AGENTE_CEREBRO=herramientas`) toma TODO el
 * conocimiento del negocio del CRM, nunca de `agente-ia/conocimiento/*.json`. El respaldo cuando el CRM no responde es,
 * como con la configuración del módulo IA (`nucleo/config-ia.ts`, `sql/015`):
 *  · la ÚLTIMA respuesta buena del CRM para esa misma consulta, guardada en memoria y en la base del agente
 *    (`conocimiento_crm_cache`, `sql/016`), para que sobreviva a un reinicio;
 *  · si esa consulta nunca se leyó, nada (`sin_crm`): el cerebro no afirma datos del negocio, ofrece la asesoría y lo
 *    deja en `/salud` y en la traza.
 * La clave guardada es un hash de la consulta (lo que escribió el modelo nunca queda en claro en la base); el cuerpo es lo
 * que respondió el CRM (datos publicados del negocio, sin datos de clientes). Nunca lanza.
 */
import { createHash } from 'node:crypto';
import { normalizar } from '../motor/salida';

/** De dónde salió un dato: el CRM ahora, la última respuesta buena del CRM, o nada. */
export type OrigenConocimiento = 'crm' | 'cache' | 'sin_crm';

/** Dónde se guarda la última respuesta buena (en producción, la base del agente). */
export interface AlmacenConocimiento {
  leer(clave: string): Promise<unknown | null>;
  guardar(clave: string, tipo: string, cuerpo: unknown): Promise<void>;
}

/** Lo que el almacén necesita de la base (`BaseDatos`). */
export interface BaseConocimiento {
  query(sql: string, valores?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

/** Tope del cuerpo guardado (como el CHECK de la tabla). */
const MAX_BYTES = 131_072;
/** Cada cuántas escrituras se borran las respuestas que nadie volvió a leer del CRM en 90 días. */
const PODA_CADA = 200;

/** La caché en la base del agente (`conocimiento_crm_cache`). Nunca lanza: sin base, la caché queda en memoria. */
export class AlmacenConocimientoPg implements AlmacenConocimiento {
  private escrituras = 0;
  constructor(private readonly db: BaseConocimiento) {}

  async leer(clave: string): Promise<unknown | null> {
    try {
      const r = await this.db.query('SELECT cuerpo FROM conocimiento_crm_cache WHERE clave = $1', [clave]);
      return r.rows[0]?.['cuerpo'] ?? null;
    } catch {
      return null;
    }
  }

  async guardar(clave: string, tipo: string, cuerpo: unknown): Promise<void> {
    const texto = JSON.stringify(cuerpo ?? null);
    if (Buffer.byteLength(texto, 'utf8') > MAX_BYTES) return;
    try {
      await this.db.query(
        'INSERT INTO conocimiento_crm_cache (clave, tipo, cuerpo, guardada_en) VALUES ($1, $2, $3, now()) ON CONFLICT (clave) DO UPDATE SET tipo = EXCLUDED.tipo, cuerpo = EXCLUDED.cuerpo, guardada_en = now()',
        [clave, tipo.slice(0, 20), texto],
      );
      this.escrituras += 1;
      if (this.escrituras % PODA_CADA === 0) await this.db.query("DELETE FROM conocimiento_crm_cache WHERE guardada_en < now() - interval '90 days'");
    } catch {
      // Sin la base, la caché queda solo en memoria.
    }
  }
}

/** Tras un fallo del CRM (sin respuesta, 5xx, 404 o fuera del contrato), cuánto se va directo a la caché sin preguntarle. */
export const REINTENTO_CONOCIMIENTO_MS = 30_000;
/** Cuántas consultas distintas se guardan en memoria (la base guarda todas). */
const MAX_EN_MEMORIA = 500;

/** El estado para `/salud`. */
export interface EstadoConocimientoCrm {
  /** Lo último que pasó: `crm` (respondió), `cache` (no respondió; se usó la última buena) o `sin_crm` (ni eso). */
  origen: OrigenConocimiento | 'sin_consultas';
  ultimaLecturaBuena: string | null;
  ultimoFallo: string | null;
  /** Consultas sin CRM ni caché desde el arranque (el agente no tuvo el dato y ofreció la asesoría). */
  sinDatos: number;
  aviso: string | null;
}

/** La clave de una consulta: el tipo y la consulta normalizada, con hash (nunca en claro en la base). Pura. */
export function claveDeConsulta(tipo: string, consulta: string): string {
  const n = normalizar(consulta).replace(/\s+/g, ' ').trim();
  return `${tipo}:${createHash('sha256').update(n).digest('hex').slice(0, 40)}`;
}

/** ¿Este error es un rechazo de la consulta (el CRM respondió, 4xx salvo 404)? Entonces no es un CRM caído. */
function esRechazo(error: unknown): boolean {
  const estado = (error as { estado?: unknown } | null)?.estado;
  return typeof estado === 'number' && estado >= 400 && estado < 500 && estado !== 404 && estado !== 408 && estado !== 429;
}

/** La caché del conocimiento del CRM, compartida por todos los turnos del proceso. Nunca lanza. */
export class CacheConocimientoCrm {
  private readonly memoria = new Map<string, { cuerpo: unknown; leidoEn: number }>();
  private ultimoFallo = 0;
  private ultimaBuena = 0;
  private ultimoOrigen: OrigenConocimiento | null = null;
  private sinDatos = 0;
  private readonly avisos = new Set<string>();

  constructor(
    private readonly almacen: AlmacenConocimiento | null = null,
    private readonly log: { warn(m: string): void } = { warn: () => undefined },
    private readonly reloj: () => number = () => Date.now(),
  ) {}

  /**
   * Pregunta al CRM y, si responde con la forma del contrato, guarda la respuesta. Si no responde (o no tiene la ruta), la
   * última respuesta buena para esa clave; si nunca se leyó, `sin_crm`. `vigenciaMs`: lo leído del CRM hace menos que eso
   * vale sin volver a preguntar (lo fijo del prefijo: el índice y los temas del negocio).
   */
  async consultar<T>(clave: string, llamar: (() => Promise<unknown>) | null, leer: (crudo: unknown) => T | null, opciones: { vigenciaMs?: number } = {}): Promise<{ fuente: OrigenConocimiento; valor: T | null }> {
    const ahora = this.reloj();
    const enMemoria = this.memoria.get(clave);
    if (opciones.vigenciaMs && enMemoria && ahora - enMemoria.leidoEn < opciones.vigenciaMs) {
      const v = leer(enMemoria.cuerpo);
      if (v !== null) return this.con('crm', v);
    }
    if (llamar && ahora - this.ultimoFallo >= REINTENTO_CONOCIMIENTO_MS) {
      let motivo = 'respuesta fuera del contrato';
      try {
        const crudo = await llamar();
        const v = leer(crudo);
        if (v !== null) {
          this.recordar(clave, crudo, this.reloj());
          this.ultimaBuena = this.reloj();
          await this.almacen?.guardar(clave, clave.split(':')[0] ?? '', crudo);
          return this.con('crm', v);
        }
      } catch (error) {
        // Un rechazo de ESTA consulta (p. ej. 400 por un texto inválido): el CRM respondió que no hay nada que dar. No es un
        // CRM caído: no se deja de preguntar ni se usa la caché.
        if (esRechazo(error)) return this.con('crm', null);
        motivo = String((error as Error)?.message ?? error).slice(0, 120);
      }
      this.ultimoFallo = this.reloj();
      this.avisar(`El CRM no respondió el conocimiento del negocio; se usa la última respuesta buena (${motivo}).`);
    }
    return this.desdeCache(clave, enMemoria, leer);
  }

  /** Para `/salud`. */
  get estado(): EstadoConocimientoCrm {
    const origen = this.ultimoOrigen ?? 'sin_consultas';
    return {
      origen,
      ultimaLecturaBuena: this.ultimaBuena ? new Date(this.ultimaBuena).toISOString() : null,
      ultimoFallo: this.ultimoFallo ? new Date(this.ultimoFallo).toISOString() : null,
      sinDatos: this.sinDatos,
      aviso:
        origen === 'cache'
          ? 'El CRM no respondió: el agente usa la última respuesta buena del CRM para el conocimiento del negocio.'
          : origen === 'sin_crm'
            ? 'El CRM no respondió y no hay una respuesta anterior guardada: el agente no afirma datos del negocio y ofrece la asesoría.'
            : null,
    };
  }

  private async desdeCache<T>(clave: string, enMemoria: { cuerpo: unknown } | undefined, leer: (crudo: unknown) => T | null): Promise<{ fuente: OrigenConocimiento; valor: T | null }> {
    const guardado = enMemoria?.cuerpo ?? (await this.almacen?.leer(clave)) ?? null;
    const v = guardado !== null ? leer(guardado) : null;
    if (v !== null) {
      // En memoria, como leída hace mucho: no cuenta como vigente para no volver a preguntar.
      if (!enMemoria) this.recordar(clave, guardado, 0);
      return this.con('cache', v);
    }
    this.sinDatos += 1;
    return this.con('sin_crm', null);
  }

  private con<T>(fuente: OrigenConocimiento, valor: T | null): { fuente: OrigenConocimiento; valor: T | null } {
    this.ultimoOrigen = fuente;
    return { fuente, valor };
  }

  private recordar(clave: string, cuerpo: unknown, leidoEn: number): void {
    this.memoria.delete(clave);
    this.memoria.set(clave, { cuerpo, leidoEn });
    if (this.memoria.size > MAX_EN_MEMORIA) this.memoria.delete(this.memoria.keys().next().value!);
  }

  private avisar(texto: string): void {
    const corto = texto.slice(0, 160);
    if (this.avisos.has(corto) || this.avisos.size > 100) return;
    this.avisos.add(corto);
    this.log.warn(`Conocimiento del CRM: ${corto}`);
  }
}
