import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import { estadoDelInterruptor, interruptorDelPanelEncendido, modoDelInterruptor } from '../interruptores/estado';
import type { AnuncioDerivado } from './anuncio-derivado';
import type { ConversacionDerivada } from './conversaciones-derivadas';
import { SincronizadorChatwoot } from './sincronizador-chatwoot';

/**
 * APAGADO por defecto (auditoría independiente de CRM-ANUNCIO, A-1). Solo `encendido` escribe el anuncio en los leads;
 * sin definir, `apagado` o cualquier otro valor, no (un valor raro deja un aviso en el registro de arranque).
 */
export const INTERRUPTOR_ATRIBUCION_ANUNCIOS = 'CRM_ATRIBUCION_ANUNCIOS';
/** Intentos por conversación sin lead (o con fallo) antes de dejarla: nunca se reintenta para siempre. */
export const INTENTOS_MAXIMOS = 10;
export const ACCION_AUDITORIA = 'lead_origen_anuncio';

export type ResultadoAtribucion = 'atribuido' | 'ya_tenia' | 'sin_lead';

export interface ResumenAtribucion {
  atribuidos: number;
  yaTenian: number;
  sinLead: number;
  fallos: number;
}

type ConAnuncio = Pick<ConversacionDerivada, 'id' | 'identidadHash'> & { anuncio: AnuncioDerivado };

/**
 * Primer toque entre conversaciones: la del anuncio más antiguo primero (y, a igualdad, la de número menor), para que,
 * si una persona llegó por dos anuncios en dos conversaciones, su lead se quede con el primero aunque la pasada las
 * haya leído en otro orden (el sincronizador lee 4 a la vez). Pura.
 */
export function enOrdenDePrimerToque<T extends ConAnuncio>(conversaciones: readonly T[]): T[] {
  return [...conversaciones].sort((a, b) => a.anuncio.en - b.anuncio.en || a.id - b.id);
}

/**
 * Escribe en el lead el anuncio por el que llegó (CRM-ANUNCIO,; migración 058). Solo si el lead de ese
 * teléfono todavía no tiene anuncio (primer toque: `anuncio_id IS NULL`, y el trigger de la 058 lo rechaza si alguien
 * lo intenta reescribir), en una transacción con su auditoría. Idempotente: la segunda vez devuelve `ya_tenia` y no
 * escribe ni audita. La auditoría lleva el id del anuncio, el medio, la fecha y los números de conversación y mensaje
 * de Chatwoot; nunca el teléfono, el nombre ni el `ctwa_clid` (que ni siquiera llega aquí).
 */
export async function atribuirAnuncio(
  db: Pick<BaseDatos, 'query' | 'transaccion'>,
  entrada: { cuentaId: string; identidadHash: string; conversacionId: number; anuncio: AnuncioDerivado },
): Promise<{ resultado: ResultadoAtribucion; leadId: string | null }> {
  const { cuentaId, identidadHash, conversacionId, anuncio } = entrada;
  const escrito = await db.transaccion(async cliente => {
    const fila = await cliente.query<{ id: string }>(
      `UPDATE leads SET anuncio_id = $3, anuncio_titular = $4, anuncio_url = $5, anuncio_tipo_medio = $6, anuncio_en = $7
       WHERE cuenta_id = $1 AND telefono_hash = $2 AND anuncio_id IS NULL
       RETURNING id`,
      [cuentaId, identidadHash, anuncio.id, anuncio.titular, anuncio.url, anuncio.tipoMedio, new Date(anuncio.en).toISOString()],
    );
    const leadId = fila.rows[0]?.id ?? null;
    if (!leadId) return null;
    await new Auditor({ query: (texto: string, params?: unknown[]) => cliente.query(texto, params) } as unknown as BaseDatos).registrar({
      cuentaId,
      actorId: null,
      accion: ACCION_AUDITORIA,
      recurso: 'lead',
      recursoId: leadId,
      solicitudId: randomUUID(),
      despues: {
        anuncioId: anuncio.id,
        tipoMedio: anuncio.tipoMedio,
        anuncioEn: new Date(anuncio.en).toISOString(),
        chatwootConversacionId: conversacionId,
        chatwootMensajeId: anuncio.mensajeId,
      },
    });
    return leadId;
  });
  if (escrito) return { resultado: 'atribuido', leadId: escrito };
  const existe = await db.query<{ id: string }>(`SELECT id FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2 LIMIT 1`, [cuentaId, identidadHash]);
  const leadId = existe.rows[0]?.id ?? null;
  return { resultado: leadId ? 'ya_tenia' : 'sin_lead', leadId };
}

/**
 * Escucha al sincronizador de Chatwoot y deja en el lead el anuncio de clic a WhatsApp por el que llegó.
 *
 * - **Cuándo:** con cada pasada que trae cambios (`alCambiar`), solo para los teléfonos que cambiaron. La primera pasada
 *   al arrancar lee todas las conversaciones, así que las que ya existían se rellenan solas ese momento (y en cada
 *   arranque, sin efecto en las ya escritas).
 * - **Sin lead todavía** (el agente lo abre al contestar, unos segundos después del primer mensaje): se vuelve a mirar
 *   cuando esa conversación cambie otra vez, hasta {@link INTENTOS_MAXIMOS}; si nunca aparece (p. ej. es un cliente
 *   sin lead), se deja. La ficha de Chatwoot enseña igual el anuncio de la conversación (lo tiene el sincronizador).
 * - **Una sola candidata por teléfono** (auditoría A-2): la del anuncio más antiguo, elegida ANTES de descartar las ya
 *   resueltas. Si esa agotó sus intentos, no se prueba con una más nueva del mismo teléfono (sería pisar el primer
 *   toque): el lead se queda sin anuncio hasta el siguiente arranque, cuya primera vuelta vuelve a probar la antigua.
 * - **Fallos:** nunca lanza; se anota sin datos de la persona y cuenta como un intento.
 * - **Un solo proceso:** el sincronizador no corre en el worker; esto tampoco.
 */
@Injectable()
export class AtribucionAnuncios implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('AtribucionAnuncios');
  /** Conversaciones resueltas (su lead quedó con un anuncio, o se agotaron los intentos): no se vuelven a mirar. */
  private readonly hechas = new Set<number>();
  private readonly intentos = new Map<number, number>();
  private readonly pendientes = new Set<string>();
  /** Las vueltas van en fila: nunca dos a la vez sobre los mismos leads. */
  private cola: Promise<unknown> = Promise.resolve();
  private detenido = false;
  private cuenta: { id: string | null; hasta: number } | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query' | 'transaccion'>,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'modoProceso'>,
    @Inject(SincronizadorChatwoot) private readonly sincronizador: Pick<SincronizadorChatwoot, 'alCambiar' | 'todas'>,
  ) {}

  onModuleInit(): void {
    if (this.configuracion.modoProceso === 'worker') return;
    // Escucha siempre salvo con el freno del servidor: el negocio la enciende en Conexiones › Anuncios y cada aviso lo mira.
    if (modoDelInterruptor('atribucion_anuncios') === 'desconocido') {
      this.log.warn(`${INTERRUPTOR_ATRIBUCION_ANUNCIOS} solo admite «encendido», «apagado» o «panel»: queda apagado.`);
    }
    if (estadoDelInterruptor('atribucion_anuncios').origen === 'freno') return;
    this.sincronizador.alCambiar(hashes => {
      if (interruptorDelPanelEncendido('atribucion_anuncios')) void this.avisar(hashes);
    });
  }

  onModuleDestroy(): void {
    this.detenido = true;
  }

  /** Lo que llega del sincronizador: se apunta y se pone a la fila una vuelta, cuyo resumen devuelve. Nunca rechaza. */
  avisar(hashes: ReadonlySet<string>): Promise<ResumenAtribucion> {
    if (this.detenido) return Promise.resolve(resumenVacio());
    for (const hash of hashes) this.pendientes.add(hash);
    return this.atribuirPendientes();
  }

  /**
   * Pone a la fila una vuelta con lo que esté pendiente cuando le toque (las vueltas nunca van dos a la vez) y devuelve
   * su resumen. Esperarla es esperar también a todas las anteriores. Nunca rechaza.
   */
  atribuirPendientes(): Promise<ResumenAtribucion> {
    const vuelta = this.cola
      .then(() => this.vuelta())
      .catch((error: unknown) => {
        this.log.warn(`No se pudo escribir el anuncio de origen: ${mensajeDe(error)}`);
        return { ...resumenVacio(), fallos: 1 };
      });
    this.cola = vuelta;
    return vuelta;
  }

  private async vuelta(): Promise<ResumenAtribucion> {
    const resumen = resumenVacio();
    if (this.detenido || this.pendientes.size === 0) return resumen;
    const hashes = new Set(this.pendientes);
    this.pendientes.clear();
    // A-2: la más antigua de cada teléfono, y solo después se descartan las ya resueltas (o que agotaron sus intentos).
    const candidatas = enOrdenDePrimerToque(
      this.sincronizador.todas().filter((c): c is ConversacionDerivada & ConAnuncio => !!c.anuncio && !!c.identidadHash && hashes.has(c.identidadHash)),
    ).filter((c, i, todas) => todas.findIndex(o => o.identidadHash === c.identidadHash) === i && !this.hechas.has(c.id));
    if (candidatas.length === 0) return resumen;
    const cuentaId = await this.cuentaDelCrm();
    if (!cuentaId) return resumen;
    for (const c of candidatas) {
      try {
        const { resultado } = await atribuirAnuncio(this.db, { cuentaId, identidadHash: c.identidadHash!, conversacionId: c.id, anuncio: c.anuncio });
        if (resultado === 'atribuido') resumen.atribuidos += 1;
        else if (resultado === 'ya_tenia') resumen.yaTenian += 1;
        else resumen.sinLead += 1;
        if (resultado === 'sin_lead') this.contarIntento(c.id);
        else this.hechas.add(c.id);
      } catch (error) {
        resumen.fallos += 1;
        this.contarIntento(c.id);
        // Solo el mensaje del error: la consulta lleva el hash del teléfono como parámetro, nunca en el texto.
        this.log.warn(`No se pudo escribir el anuncio de origen de la conversación ${c.id}: ${mensajeDe(error)}`);
      }
    }
    if (resumen.atribuidos || resumen.fallos) {
      this.log.log(
        `Anuncio de origen: ${resumen.atribuidos} leads con su anuncio, ${resumen.yaTenian} ya lo tenían, ${resumen.sinLead} sin lead todavía, ${resumen.fallos} fallos.`,
      );
    }
    return resumen;
  }

  private contarIntento(conversacionId: number): void {
    const n = (this.intentos.get(conversacionId) ?? 0) + 1;
    this.intentos.set(conversacionId, n);
    if (n >= INTENTOS_MAXIMOS) {
      this.hechas.add(conversacionId);
      this.intentos.delete(conversacionId);
      this.log.warn(`La conversación ${conversacionId} sigue sin lead al que dar su anuncio tras ${n} intentos: se deja (la ficha lo enseña igual).`);
    }
  }

  /** La cuenta activa más antigua del CRM (la del negocio), un minuto en memoria (la regla del scoring y de la ficha). */
  private async cuentaDelCrm(): Promise<string | null> {
    const ahora = Date.now();
    if (!this.cuenta || this.cuenta.hasta <= ahora) {
      const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`);
      this.cuenta = { id: fila.rows[0]?.id ?? null, hasta: ahora + 60_000 };
    }
    return this.cuenta.id;
  }
}

function resumenVacio(): ResumenAtribucion {
  return { atribuidos: 0, yaTenian: 0, sinLead: 0, fallos: 0 };
}

function mensajeDe(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}
