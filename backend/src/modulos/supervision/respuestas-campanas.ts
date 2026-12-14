import { Inject, Injectable, Logger, type OnModuleInit, Optional, type Provider } from '@nestjs/common';
import { BaseDatos } from '../../nucleo/base-datos';
import { type MensajesEntrantes, SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { CasosMetricasCampanas } from './casos-campanas-metricas';
import { OPCIONES_METRICAS_CAMPANAS, type OpcionesMetricasCampanas, opcionesMetricasDesdeEntorno, ventanaMs } from './campanas-metricas';

/**
 * Registro de la primera respuesta por WhatsApp a cada mensaje de campaña
 * («tasa de reactivación»; E-P5M). Escribe en
 * `respuestas_envio_campana` (049).
 *
 * **Detrás de un interruptor apagado** (`CRM_METRICAS_CAMPANAS_RESPUESTAS`):
 * apagado no se suscribe a nada ni escribe nada, y la métrica dice «sin dato».
 * No escribe a nadie ni cambia nada para los clientes: solo anota en el CRM
 * cuándo respondió la persona.
 *
 * **Cómo.** Mismo camino que la baja por palabra clave (`campanas-baja.ts`):
 * el sincronizador de Chatwoot avisa de los mensajes entrantes, públicos y con
 * texto (`alMensajesEntrantes`); si la conversación es de un teléfono, se
 * buscan los mensajes de campaña **enviados** a clientes o leads con ese
 * teléfono (el mismo hash con el que el CRM busca personas) y, para cada uno,
 * se anota el primer mensaje de la persona posterior al envío y dentro de la
 * ventana. No se guarda el texto ni el teléfono.
 *
 * **Idempotente:** una fila por envío; releer la conversación (al arrancar se
 * relee todo) no duplica, y si aparece un mensaje anterior se queda el
 * anterior. Al encenderlo, la primera lectura recoge también las respuestas
 * que ya estaban en Chatwoot.
 */
@Injectable()
export class RegistroRespuestasCampanas implements OnModuleInit {
  private readonly log = new Logger('RespuestasCampanas');
  private readonly opciones: OpcionesMetricasCampanas;
  /** Los registros van en fila: el oyente del sincronizador no espera. */
  private cola: Promise<unknown> = Promise.resolve();
  private cuentaCache: { id: string | null; expira: number } | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?: SincronizadorChatwoot | null,
    @Optional() @Inject(OPCIONES_METRICAS_CAMPANAS) opciones?: OpcionesMetricasCampanas | null,
  ) {
    this.opciones = opciones ?? opcionesMetricasDesdeEntorno();
  }

  onModuleInit(): void {
    // Escucha siempre (es barato): `registrar` mira el interruptor con cada lectura, y el negocio lo cambia sin reiniciar.
    this.sincronizador?.alMensajesEntrantes(lectura => {
      this.cola = this.cola
        .then(() => this.registrar(lectura))
        .catch(error => this.log.warn(`No se pudo registrar una respuesta a una campaña: ${error instanceof Error ? error.message : String(error)}`));
    });
  }

  /** Espera a que se registre lo que ya llegó (pruebas y cierre ordenado). */
  async alDia(): Promise<void> {
    await this.cola;
  }

  /**
   * Anota la primera respuesta posterior a cada envío de esa persona. Devuelve
   * cuántos envíos tienen ahora una respuesta nueva o más temprana. Con el
   * interruptor apagado, o si la conversación no es de un teléfono, nada.
   */
  async registrar(lectura: MensajesEntrantes, cuentaIdDada?: string): Promise<number> {
    if (!this.opciones.respuestas || !lectura.porTelefono || !lectura.identidadHash || lectura.mensajes.length === 0) return 0;
    const cuentaId = cuentaIdDada ?? (await this.cuentaDeChatwoot());
    if (!cuentaId) return 0;
    const ventana = ventanaMs(this.opciones.ventanaDias);
    const mensajes = [...lectura.mensajes].sort((a, b) => a.en - b.en || a.id - b.id);
    const primero = mensajes[0]!.en;
    const ultimo = mensajes[mensajes.length - 1]!.en;
    const envios = await this.db.query<{ id: string; enviado_en: Date | string }>(
      `SELECT e.id, e.enviado_en
       FROM envios_campana e
       LEFT JOIN clientes p ON p.id = e.cliente_id
       LEFT JOIN leads l ON l.id = e.lead_id
       WHERE e.cuenta_id = $1 AND e.estado = 'enviado' AND e.enviado_en IS NOT NULL AND NOT e.es_demo
         AND (p.telefono_hash = $2 OR l.telefono_hash = $2)
         AND e.enviado_en < $3 AND e.enviado_en >= $4`,
      [cuentaId, lectura.identidadHash, new Date(ultimo), new Date(primero - ventana)],
    );
    let anotadas = 0;
    for (const envio of envios.rows) {
      const enviado = new Date(envio.enviado_en).getTime();
      const respuesta = mensajes.find(m => m.en > enviado && m.en - enviado <= ventana);
      if (!respuesta) continue;
      const fila = await this.db.query<{ envio_id: string }>(
        `INSERT INTO respuestas_envio_campana (envio_id, cuenta_id, respondida_en, conversacion_externa, mensaje_externo)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (envio_id) DO UPDATE
           SET respondida_en = EXCLUDED.respondida_en, conversacion_externa = EXCLUDED.conversacion_externa,
               mensaje_externo = EXCLUDED.mensaje_externo, registrada_en = now()
           WHERE EXCLUDED.respondida_en < respuestas_envio_campana.respondida_en
         RETURNING envio_id`,
        [envio.id, cuentaId, new Date(respuesta.en), String(lectura.conversacionId), String(respuesta.id)],
      );
      anotadas += fila.rows.length;
    }
    return anotadas;
  }

  /** La cuenta de Chatwoot es la cuenta activa del CRM (misma regla que `campanas-baja.ts`), con caché de 60 s. */
  private async cuentaDeChatwoot(): Promise<string | null> {
    const ahora = Date.now();
    if (!this.cuentaCache || ahora >= this.cuentaCache.expira) {
      const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
      this.cuentaCache = { id: fila.rows[0]?.id ?? null, expira: ahora + 60_000 };
    }
    return this.cuentaCache.id;
  }
}

/**
 * Lo que `app.module.ts` registra de la medición por campaña: las opciones
 * leídas del entorno (ventana e interruptor), los casos de uso (solo leen) y
 * el registro de respuestas (apagado por defecto).
 */
export function proveedoresMetricasCampanas(entorno: NodeJS.ProcessEnv = process.env): Provider[] {
  const opciones = opcionesMetricasDesdeEntorno(entorno);
  if (opciones.avisos.length > 0) new Logger('MetricasCampanas').warn(opciones.avisos.join(' '));
  return [{ provide: OPCIONES_METRICAS_CAMPANAS, useValue: opciones }, CasosMetricasCampanas, RegistroRespuestasCampanas];
}
