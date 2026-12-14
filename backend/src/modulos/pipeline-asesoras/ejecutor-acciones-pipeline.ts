import { lookup as dnsLookup, type LookupAddress } from 'dns';
import { request } from 'https';
import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  INTERRUPTOR_ACCIONES_PIPELINE,
  type TipoAccionEtapa,
  type TipoAccionEtiqueta,
  type TipoPersonaPipeline,
} from '../../comun/contratos';
import { AdministracionChatwoot } from '../../integraciones/chatwoot';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { VerificadorFirma } from '../../nucleo/firma-webhook';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { encolarCitaPipeline, modoMetaCapi, panelMetaCapiEncendido } from '../meta-capi/reglas-meta-capi';
import {
  ESPERA_BASE_MS,
  ESPERA_MAX_MS,
  accionesEncendidas,
  motivoDireccionesNoPermitidas,
  motivoHostNoPermitido,
} from './acciones-etapa';
import { arregloUuid, registrarMarca } from './acciones-etiqueta';
import { CasosPipelineAsesoras } from './casos-pipeline-asesoras';
import { CasosCrm } from '../crm/casos-crm';
import { PersonaDeConversacion, conversacionMasReciente } from './persona-de-conversacion';

/** Cada cuánto se mira la cola. */
export const CADA_MS = 30_000;
/** cada cuánto se reintentan los pasos a cliente pendientes por falta de datos, y cuántos por vuelta. */
export const CADA_MS_REINTENTO_PASO = 5 * 60_000;
export const TOPE_REINTENTO_PASO = 50;
/** Acciones por vuelta, como máximo. */
export const LOTE = 20;
/** Tiempo máximo de una llamada a un webhook. */
export const TIEMPO_WEBHOOK_MS = 10_000;
/**
 * Política de olvido: las terminadas (hecha, fallida u omitida) se borran a
 * los 90 días. Las pendientes no se borran nunca: terminan por su tope.
 */
export const RETENCION_DIAS = 90;
/** Secreto opcional con el que se firman los webhooks (`X-CRM-Firma`). */
export const SECRETO_WEBHOOK = 'CRM_PIPELINE_WEBHOOK_SECRETO';

const ERROR_MAX = 300;

/** Lo que el ejecutor necesita de la salida a un webhook. Las pruebas usan un doble: ninguna sale a la red. */
export interface PuertoWebhook {
  enviar(url: string, datos: { cabeceras: Record<string, string>; cuerpo: string; tiempoMs: number }): Promise<{ estado: number }>;
}

/** Lo que el ejecutor necesita de Chatwoot: poner una etiqueta como delta (`AdministracionChatwoot`). */
export type PuertoEtiquetas = Pick<AdministracionChatwoot, 'configurada' | 'cambiarEtiquetas'>;
/** Las conversaciones que ya lee el sincronizador (en la API, no en el worker). */
export type PuertoConversaciones = Pick<SincronizadorChatwoot, 'estado' | 'todas'>;
/** La persona de una conversación de Chatwoot (la misma regla que la Dashboard App). */
export type PuertoPersonas = Pick<PersonaDeConversacion, 'resolver'>;
/** Mover por una regla de etiqueta. */
export type PuertoMover = Pick<CasosPipelineAsesoras, 'moverPorRegla'>;
/** «Marcar como cliente» (el mismo paso a cliente del panel). */
export type PuertoPasoCliente = Pick<CasosCrm, 'pasarAClienteDe'>;

type Resolutor = (host: string, opciones: { all: true }, listo: (error: NodeJS.ErrnoException | null, direcciones: LookupAddress[]) => void) => void;

/**
 * `lookup` para `https.request` que solo deja conectar a direcciones IP públicas. Va en
 * la MISMA resolución que usa la conexión: un dominio que hoy resuelve a una
 * IP pública y mañana a una privada (rebinding) se corta aquí, no antes.
 */
export function crearLookupSeguro(resolver: Resolutor = dnsLookup as unknown as Resolutor) {
  return (host: string, opciones: { all?: boolean } | number | undefined, listo: (...args: unknown[]) => void): void => {
    const todas = typeof opciones === 'object' && opciones !== null && opciones.all === true;
    resolver(host, { all: true }, (error, direcciones) => {
      if (error) return listo(error);
      const motivo = motivoDireccionesNoPermitidas((direcciones ?? []).map(d => d.address));
      if (motivo) return listo(new Error(motivo));
      if (todas) return listo(null, direcciones);
      const primera = direcciones[0]!;
      return listo(null, primera.address, primera.family);
    });
  };
}

/**
 * La salida real a un webhook: `POST` https, sin seguir redirecciones, con
 * tiempo máximo y con el `lookup` seguro. Solo la usa el ejecutor, y solo con
 * `CRM_PIPELINE_ACCIONES=encendido`.
 */
@Injectable()
export class SalidaWebhookPipeline implements PuertoWebhook {
  enviar(url: string, datos: { cabeceras: Record<string, string>; cuerpo: string; tiempoMs: number }): Promise<{ estado: number }> {
    return new Promise((resolver, rechazar) => {
      const peticion = request(
        url,
        {
          method: 'POST',
          headers: { ...datos.cabeceras, 'Content-Length': Buffer.byteLength(datos.cuerpo).toString() },
          lookup: crearLookupSeguro() as never,
        },
        respuesta => {
          // El cuerpo no se lee: solo cuenta el código.
          respuesta.resume();
          resolver({ estado: respuesta.statusCode ?? 0 });
        },
      );
      peticion.setTimeout(datos.tiempoMs, () => peticion.destroy(new Error(`el webhook no respondió en ${datos.tiempoMs / 1000} s`)));
      peticion.on('error', rechazar);
      peticion.end(datos.cuerpo);
    });
  }
}

interface FilaPendiente {
  id: string;
  cuenta_id: string;
  accion_id: string | null;
  movimiento_id: string;
  pipeline_id: string;
  pipeline_nombre: string;
  etapa_id: string;
  etapa_nombre: string;
  tipo: TipoAccionEtapa;
  etiqueta: string | null;
  url: string | null;
  tipo_persona: TipoPersonaPipeline;
  lead_id: string | null;
  cliente_id: string | null;
  chatwoot_conversacion_id: number | null;
  origen: 'panel' | 'chatwoot' | 'automatico';
  intentos: number;
  max_intentos: number;
  creado_en: Date | string;
  /** Las reglas de etiqueta que llevaron al movimiento (035). */
  cadena_reglas: string[] | string | null;
}

/** Una acción encolada por una etiqueta añadida (035). */
interface FilaEtiqueta {
  id: string;
  cuenta_id: string;
  evento_id: string;
  regla_id: string | null;
  tipo: TipoAccionEtiqueta;
  nombre: string;
  etiqueta: string;
  pipeline_id: string | null;
  etapa_id: string | null;
  url: string | null;
  chatwoot_conversacion_id: number;
  cadena_reglas: string[] | string;
  profundidad: number;
  intentos: number;
  max_intentos: number;
  creado_en: Date | string;
}

/** Las dos colas que atiende el ejecutor, con las mismas columnas de estado (032 y 035). */
type TablaCola = 'pipeline_acciones_pendientes' | 'etiqueta_acciones_pendientes';
const COLAS: readonly TablaCola[] = ['pipeline_acciones_pendientes', 'etiqueta_acciones_pendientes'];

export interface ResumenEjecucion {
  estado: 'apagado' | 'hecha' | 'en_curso';
  hechas: number;
  /** Fallaron y se reintentarán. */
  reintentos: number;
  /** Fallaron en su último intento (o se quedaron sin intentos). */
  fallidas: number;
  omitidas: number;
}

/** Una acción que no se hace, sin error (la persona no tiene conversación, la acción se borró…). */
class Omitir extends Error {}

/** Lo que mover por regla no puede hacer (y no se arregla reintentando): «omitida» con su motivo. */
const NO_SE_PUEDE = (error: unknown) => error instanceof ErrorValidacion || error instanceof ErrorNoEncontrado || error instanceof ErrorProhibido;

/**
 * Ejecuta las acciones que encolaron los movimientos (
 * CIERRE, migración 032) y las que encolaron las etiquetas añadidas en
 * Chatwoot: dos colas con las mismas columnas de
 * estado, la misma consulta de reclamo, los mismos reintentos, el mismo tope,
 * la misma política de olvido y la misma salida segura a webhooks.
 *
 * - **Apagado por defecto.** Con `CRM_PIPELINE_ACCIONES` distinto de
 *   `encendido` no llama a nadie: lo que hubiera pendiente queda «omitida»
 *   (como un corte de emergencia: al volver a encender no sale lo viejo).
 * - **Reintentos acotados.** Cada vuelta reclama un lote (sube `intentos` y
 *   programa el siguiente con espera creciente: 30 s, 1, 2, 4 min…) ANTES de
 *   ejecutar, así que un proceso que muere a mitad no repite en bucle. En el
 *   intento `max_intentos` (5) que falla, queda «fallida» y no se vuelve a
 *   intentar.
 * - **Etiqueta**: se suma en Chatwoot sin tocar las demás (`AdministracionChatwoot.cambiarEtiquetas`,
 *   el mismo de la temperatura), en la conversación del movimiento si vino de
 *   Chatwoot o, si no, en la más reciente de la persona que trae el
 *   sincronizador. Sin conversación, «omitida».
 * **Enviar a Meta** (`meta_pagina`): encola el «Agendó asesoría» en
 *   la cola de Meta (`meta_capi_envios`) con la marca de la etiqueta
 *   `cita-agendada`; lo envía el ejecutor de Meta.
 * **Marcar como cliente** (`marcar_cliente`): pasa el lead a cliente con los datos
 *   que ya tiene (`CasosCrm.pasarAClienteDe`); si le faltan, «omitida» con lo que falta.
 * - **Webhook**: `POST` https con ids (pipeline, etapa, persona, movimiento),
 *   nunca nombres ni teléfonos; sin seguir redirecciones; la IP resuelta tiene
 *   que ser pública; firma HMAC opcional (`CRM_PIPELINE_WEBHOOK_SECRETO`) y
 *   `X-CRM-Idempotencia` para que quien recibe descarte un repetido.
 *
 * - **Mover por etiqueta** (035): la persona de la conversación (la regla de
 *   la Dashboard App) va a la etapa de la regla con `moverPorRegla` (una
 *   persona en un solo pipeline y visibilidad por equipo). Sin ficha, o si no
 *   se puede (pipeline de otro equipo, desactivado…), «omitida».
 * - **Bucles** (035): al poner una etiqueta de una acción de etapa que vino de
 *   una cadena de reglas, se anota antes la marca con esa cadena
 *   (`registrarMarca`), para que el webhook que devuelve Chatwoot no dispare
 *   otra vez la misma regla.
 *
 * Corre en la API, como `EtiquetasTemperatura`: el sincronizador no corre en
 * el worker.
 */
@Injectable()
export class EjecutorAccionesPipeline implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('AccionesPipeline');
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResumenEjecucion> | null = null;
  /** cuándo se reintentaron por última vez los pasos a cliente pendientes (ms epoch). */
  private ultimoReintentoPaso = 0;

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Configuracion) private readonly configuracion: Configuracion,
    @Inject(SincronizadorChatwoot) private readonly conversaciones: PuertoConversaciones,
    @Inject(AdministracionChatwoot) private readonly chatwoot: PuertoEtiquetas,
    @Inject(SalidaWebhookPipeline) private readonly webhook: PuertoWebhook,
    // solo para las acciones por etiqueta.
    @Inject(PersonaDeConversacion) private readonly personas?: PuertoPersonas,
    @Inject(CasosPipelineAsesoras) private readonly mover?: PuertoMover,
    // solo para «Marcar como cliente». Sin él (pruebas antiguas), esa acción falla y se reintenta.
    @Optional() @Inject(CasosCrm) private readonly clientes?: PuertoPasoCliente | null,
  ) {}

  onModuleInit(): void {
    if (this.configuracion.modoProceso === 'worker') return;
    // Siempre programada: si se encienden o se apagan desde el CRM, la vuelta siguiente lo mira (apagadas, lo pendiente
    // queda «omitida» y no sale nada).
    if (accionesEncendidas()) this.log.log(`${INTERRUPTOR_ACCIONES_PIPELINE}=encendido: se ejecutan las acciones del pipeline cada ${CADA_MS / 1000} s.`);
    this.programar();
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  private programar(): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      void this.ejecutar()
        .catch(error => this.log.warn(`La vuelta de acciones del pipeline falló: ${(error as Error).message}`))
        .finally(() => this.programar());
    }, CADA_MS);
    this.temporizador.unref?.();
  }

  /** Una vuelta. Nunca dos a la vez. `ahora` y `entorno`, para las pruebas. */
  ejecutar(ahora: Date = new Date(), entorno: NodeJS.ProcessEnv = process.env): Promise<ResumenEjecucion> {
    if (this.enCurso) return Promise.resolve({ estado: 'en_curso', hechas: 0, reintentos: 0, fallidas: 0, omitidas: 0 });
    this.enCurso = this.vuelta(ahora, entorno).finally(() => {
      this.enCurso = null;
    });
    return this.enCurso;
  }

  private async vuelta(ahora: Date, entorno: NodeJS.ProcessEnv): Promise<ResumenEjecucion> {
    const resumen: ResumenEjecucion = { estado: 'hecha', hechas: 0, reintentos: 0, fallidas: 0, omitidas: 0 };
    if (!accionesEncendidas(entorno)) {
      // Las dos colas: tampoco sale nada de lo que encolaron las etiquetas.
      for (const tabla of COLAS) {
        const omitidas = await this.db.query(
          `UPDATE ${tabla}
           SET estado = 'omitida', terminado_en = $1, actualizado_en = $1,
               ultimo_error = 'Las acciones automáticas del pipeline están apagadas: no se ejecutó.'
           WHERE estado = 'pendiente'`,
          [ahora.toISOString()],
        );
        resumen.omitidas += omitidas.rowCount ?? 0;
      }
      return { ...resumen, estado: 'apagado' };
    }

    await this.procesar<FilaPendiente>('pipeline_acciones_pendientes', ahora, resumen, fila => this.hacer(fila, ahora, entorno));
    await this.procesar<FilaEtiqueta>('etiqueta_acciones_pendientes', ahora, resumen, fila => this.hacerEtiqueta(fila, ahora, entorno));
    // los pasos a cliente que quedaron pendientes por falta de datos.
    if (ahora.getTime() - this.ultimoReintentoPaso >= CADA_MS_REINTENTO_PASO) {
      await this.reintentarPasosPendientes(ahora).catch(error => this.log.warn(`No se pudieron reintentar los pasos a cliente pendientes: ${(error as Error).message}`));
    }

    // Política de olvido (RETENCION_DIAS): las terminadas de las dos colas, los
    // eventos que ya no tienen nada pendiente y las marcas caducadas.
    for (const tabla of COLAS) {
      await this.db.query(
        `DELETE FROM ${tabla} WHERE estado <> 'pendiente' AND terminado_en < $1::timestamptz - make_interval(days => $2::int)`,
        [ahora.toISOString(), RETENCION_DIAS],
      );
    }
    await this.db.query(
      `DELETE FROM chatwoot_eventos_etiqueta ev
       WHERE ev.recibido_en < $1::timestamptz - make_interval(days => $2::int)
         AND NOT EXISTS (SELECT 1 FROM etiqueta_acciones_pendientes p WHERE p.evento_id = ev.id AND p.estado = 'pendiente')`,
      [ahora.toISOString(), RETENCION_DIAS],
    );
    await this.db.query(`DELETE FROM etiqueta_marcas_crm WHERE expira_en <= $1`, [ahora.toISOString()]);
    return resumen;
  }

  /**
   * Una cola: el tope (las que se quedaron sin intentos), el reclamo de un
   * lote ANTES de ejecutar y el resultado de cada una. La misma regla para las
   * dos colas.
   */
  private async procesar<F extends { id: string; tipo: string; intentos: number; max_intentos: number }>(
    tabla: TablaCola,
    ahora: Date,
    resumen: ResumenEjecucion,
    hacer: (fila: F) => Promise<void>,
  ): Promise<void> {
    // Tope: una que se quedó sin intentos (el proceso murió en el último) no vuelve a intentarse.
    const sinIntentos = await this.db.query(
      `UPDATE ${tabla}
       SET estado = 'fallida', terminado_en = $1, actualizado_en = $1,
           ultimo_error = coalesce(ultimo_error, 'Sin respuesta en el último intento.')
       WHERE estado = 'pendiente' AND intentos >= max_intentos AND proximo_intento_en <= $1`,
      [ahora.toISOString()],
    );
    resumen.fallidas += sinIntentos.rowCount ?? 0;

    // Reclamar: sube el intento y programa el siguiente ANTES de ejecutar.
    const lote = await this.db.query<F>(
      `UPDATE ${tabla} p
       SET intentos = p.intentos + 1,
           proximo_intento_en = $1::timestamptz + least($3::double precision, $2::double precision * power(2, p.intentos)) * interval '1 millisecond',
           actualizado_en = $1
       WHERE p.id IN (
         SELECT id FROM ${tabla}
         WHERE estado = 'pendiente' AND proximo_intento_en <= $1 AND intentos < max_intentos
         ORDER BY proximo_intento_en, creado_en, id
         LIMIT $4
         FOR UPDATE SKIP LOCKED)
       RETURNING p.*`,
      [ahora.toISOString(), ESPERA_BASE_MS, ESPERA_MAX_MS, LOTE],
    );

    const reclamadoEn = Date.now();
    for (const fila of lote.rows) {
      // El reclamo vale ESPERA_BASE_MS como mínimo: pasado ese margen, otro proceso podría reclamar la misma fila. Lo que quede, a la vuelta siguiente (A-EQ).
      if (Date.now() - reclamadoEn > ESPERA_BASE_MS - TIEMPO_WEBHOOK_MS - 5_000) break;
      try {
        await hacer(fila);
        await this.terminar(tabla, fila.id, 'hecha', null, ahora);
        resumen.hechas += 1;
      } catch (error) {
        const mensaje = recortar((error as Error).message || 'Error desconocido.');
        if (error instanceof Omitir) {
          await this.terminar(tabla, fila.id, 'omitida', mensaje, ahora);
          resumen.omitidas += 1;
        } else if (Number(fila.intentos) >= Number(fila.max_intentos)) {
          await this.terminar(tabla, fila.id, 'fallida', mensaje, ahora);
          resumen.fallidas += 1;
          // Solo ids y el motivo: nada de la persona.
          this.log.warn(`Acción ${fila.id} (${fila.tipo}) fallida tras ${fila.intentos} intentos: ${mensaje}`);
        } else {
          await this.db.query(`UPDATE ${tabla} SET ultimo_error = $2, actualizado_en = $3 WHERE id = $1`, [fila.id, mensaje, ahora.toISOString()]);
          resumen.reintentos += 1;
        }
      }
    }
  }

  private async terminar(tabla: TablaCola, id: string, estado: 'hecha' | 'fallida' | 'omitida', error: string | null, ahora: Date): Promise<void> {
    await this.db.query(
      `UPDATE ${tabla} SET estado = $2, ultimo_error = $3, terminado_en = $4, actualizado_en = $4 WHERE id = $1 AND estado = 'pendiente'`,
      [id, estado, error, ahora.toISOString()],
    );
  }

  private async hacer(fila: FilaPendiente, ahora: Date, entorno: NodeJS.ProcessEnv): Promise<void> {
    // Desactivada o borrada después de encolarla: no se hace.
    const accion = fila.accion_id
      ? await this.db.query<{ activa: boolean }>(`SELECT activa FROM pipeline_etapa_acciones WHERE id = $1`, [fila.accion_id])
      : null;
    if (!accion || accion.rows[0]?.activa !== true) throw new Omitir('La acción se desactivó o se borró antes de ejecutarse.');

    if (fila.tipo === 'etiqueta_chatwoot') return this.ponerEtiqueta(fila, ahora);
    if (fila.tipo === 'meta_pagina') return this.encolarMeta(fila, ahora, entorno);
    if (fila.tipo === 'marcar_cliente') return this.marcarCliente(fila);
    return this.llamarWebhook(fila, ahora, entorno);
  }

  /**
   * «Marcar como cliente». El lead que entró a la etapa pasa a cliente por el mismo camino que el botón
   * del panel (`CasosCrm.pasarAClienteDe`, origen `etapa`): crea o une sin duplicar y sale del pipeline de leads. Lo
   * que no se arregla reintentando (le faltan datos, su documento es de otra persona, ya no existe) queda «omitida» con
   * el motivo, que el negocio ve en el historial de acciones; una persona que ya es cliente, «omitida» también.
   */
  private async marcarCliente(fila: FilaPendiente): Promise<void> {
    if (!this.clientes) throw new Error('El ejecutor no tiene cómo pasar a cliente (falta CasosCrm).');
    if (fila.tipo_persona !== 'lead' || !fila.lead_id) throw new Omitir('Ya es cliente.');
    try {
      const r = await this.clientes.pasarAClienteDe(
        { cuentaId: fila.cuenta_id, actorId: null, solicitudId: randomUUID(), origen: 'etapa', detalle: { accionId: fila.accion_id, movimientoId: fila.movimiento_id } },
        fila.lead_id,
      );
      if (r.resultado === 'ya_era_cliente') throw new Omitir('Ya es cliente.');
    } catch (error) {
      if (error instanceof Omitir) throw error;
      // le faltan datos (nombres, primer apellido o celular). No se pierde: queda pendiente en el lead, con el
      // motivo que ve la asesora, y el CRM lo vuelve a intentar mientras siga en esta etapa (`reintentarPasosPendientes`).
      if (error instanceof ErrorValidacion && fila.accion_id) {
        await this.dejarPendiente(fila.cuenta_id, fila.lead_id, fila.accion_id, error.message);
        throw new Omitir(`${error.message} Queda pendiente: el CRM lo pasa a cliente en cuanto tenga esos datos.`);
      }
      if (NO_SE_PUEDE(error) || error instanceof ErrorConflicto) throw new Omitir((error as Error).message);
      throw error;
    }
  }

  /** el paso a cliente pendiente, con su motivo (sin datos de la persona). Si ya estaba pendiente, conserva desde cuándo. */
  private async dejarPendiente(cuentaId: string, leadId: string, accionId: string, motivo: string): Promise<void> {
    await this.db.query(
      `UPDATE leads SET paso_cliente_pendiente_motivo = $3, paso_cliente_pendiente_accion = $4,
         paso_cliente_pendiente_desde = coalesce(paso_cliente_pendiente_desde, now())
       WHERE id = $1 AND cuenta_id = $2 AND cliente_id IS NULL`,
      [leadId, cuentaId, motivo.slice(0, 300), accionId],
    );
  }

  /**
   * los pasos a cliente pendientes (`leads.paso_cliente_pendiente_*`), otra vez, por el mismo
   * `CasosCrm.pasarAClienteDe` (origen `etapa`). Solo mientras la persona siga en la etapa de la acción y la acción siga
   * activa; si no, deja de estar pendiente. Con los datos completos (los dio a la IA, a una asesora en el panel de
   * Chatwoot o en el CRM) pasa a cliente y sale del tablero de leads. Como mucho {@link TOPE_REINTENTO_PASO} por vuelta,
   * cada {@link CADA_MS_REINTENTO_PASO}.
   */
  async reintentarPasosPendientes(ahora: Date = new Date()): Promise<{ pasados: number; siguen: number; soltados: number }> {
    const resultado = { pasados: 0, siguen: 0, soltados: 0 };
    if (!this.clientes) return resultado;
    const filas = await this.db.query<{ id: string; cuenta_id: string; accion_id: string; motivo: string; sigue: boolean }>(
      `SELECT l.id, l.cuenta_id, l.paso_cliente_pendiente_accion AS accion_id, l.paso_cliente_pendiente_motivo AS motivo,
              EXISTS (
                SELECT 1 FROM pipeline_posiciones pos JOIN pipeline_etapa_acciones a ON a.etapa_id = pos.etapa_id
                 WHERE pos.lead_id = l.id AND pos.cuenta_id = l.cuenta_id AND a.id = l.paso_cliente_pendiente_accion
                   AND a.activa AND a.tipo = 'marcar_cliente'
              ) AS sigue
         FROM leads l
        WHERE l.paso_cliente_pendiente_desde IS NOT NULL
        ORDER BY l.paso_cliente_pendiente_desde, l.id
        LIMIT $1`,
      [TOPE_REINTENTO_PASO],
    );
    for (const f of filas.rows) {
      if (!f.sigue) {
        await this.soltarPendiente(f.cuenta_id, f.id);
        resultado.soltados += 1;
        continue;
      }
      try {
        await this.clientes.pasarAClienteDe(
          { cuentaId: f.cuenta_id, actorId: null, solicitudId: randomUUID(), origen: 'etapa', detalle: { accionId: f.accion_id, reintento: 'pendiente' } },
          f.id,
        );
        // pasarAClienteDe ya limpia lo pendiente al convertir.
        resultado.pasados += 1;
      } catch (error) {
        if (error instanceof ErrorValidacion || error instanceof ErrorConflicto) {
          // Sigue faltando algo (o su documento es de otra persona): queda pendiente con el motivo de ahora.
          if (error.message !== f.motivo) await this.dejarPendiente(f.cuenta_id, f.id, f.accion_id, error.message);
          resultado.siguen += 1;
        } else if (error instanceof ErrorNoEncontrado) {
          await this.soltarPendiente(f.cuenta_id, f.id);
          resultado.soltados += 1;
        } else {
          this.log.warn(`No se pudo reintentar el paso a cliente pendiente de un lead: ${(error as Error).message}`);
          resultado.siguen += 1;
        }
      }
    }
    this.ultimoReintentoPaso = ahora.getTime();
    if (resultado.pasados + resultado.soltados > 0) {
      this.log.log(`pasos a cliente pendientes: ${resultado.pasados} pasados, ${resultado.siguen} siguen, ${resultado.soltados} ya no aplican`);
    }
    return resultado;
  }

  private async soltarPendiente(cuentaId: string, leadId: string): Promise<void> {
    await this.db.query(
      `UPDATE leads SET paso_cliente_pendiente_motivo = NULL, paso_cliente_pendiente_desde = NULL, paso_cliente_pendiente_accion = NULL
       WHERE id = $1 AND cuenta_id = $2`,
      [leadId, cuentaId],
    );
  }

  private async ponerEtiqueta(fila: FilaPendiente, ahora: Date): Promise<void> {
    if (!this.chatwoot.configurada()) throw new Error('Chatwoot no está conectado al CRM.');
    const conversacion = Number(fila.chatwoot_conversacion_id ?? (await this.conversacionDe(fila)));
    // Dentro de una cadena de reglas de etiqueta: la marca ANTES de pedirla, para
    // que el webhook que devuelve Chatwoot (puede llegar enseguida) la encuentre.
    await registrarMarca(this.db, { cuentaId: fila.cuenta_id, conversacionId: conversacion, etiqueta: fila.etiqueta!, cadena: arregloUuid(fila.cadena_reglas), ahora });
    await this.chatwoot.cambiarEtiquetas(conversacion, [], [fila.etiqueta!]);
  }

  /**
   * «Enviar a Meta (agendó asesoría)». Encola el aviso a la página del negocio en `meta_capi_envios` (la
   * cola del ejecutor de Meta), sin pasar por la etiqueta: con la conversación más reciente de la persona, la misma
   * marca que la etiqueta `cita-agendada` (si las dos coinciden el mismo día, sale una vez); sin conversación, la de su
   * ficha del CRM. Con el tope `CRM_META_CAPI` o el interruptor del panel apagados, «omitida» con el motivo.
   */
  private async encolarMeta(fila: FilaPendiente, ahora: Date, entorno: NodeJS.ProcessEnv): Promise<void> {
    const modo = modoMetaCapi(entorno);
    if (modo === 'apagado') throw new Omitir('El envío a Meta está apagado en el servidor: no se mandó.');
    if (!(await panelMetaCapiEncendido(this.db, fila.cuenta_id))) throw new Omitir('El envío a Meta está apagado en «Conexiones»: no se mandó.');
    const cuentaChatwoot = Number(this.configuracion.chatwoot?.cuentaId ?? NaN);
    let conversacion: number | null = fila.chatwoot_conversacion_id === null ? null : Number(fila.chatwoot_conversacion_id);
    if (conversacion === null && this.chatwoot.configurada()) conversacion = await this.conversacionDe(fila, false);
    const persona = { tipo: fila.tipo_persona, id: (fila.lead_id ?? fila.cliente_id)! };
    const encoladas = await encolarCitaPipeline(this.db, {
      cuentaId: fila.cuenta_id,
      cuentaChatwoot: Number.isSafeInteger(cuentaChatwoot) && cuentaChatwoot > 0 ? cuentaChatwoot : null,
      conversacionId: conversacion,
      persona,
      ahora,
      modo,
      origen: 'etapa',
    });
    if (encoladas === 0) throw new Omitir('Ya estaba en la cola de Meta hoy (la etiqueta o otra etapa): no se repite.');
  }

  /**
   * La conversación más reciente de la persona, por la ficha o por el teléfono (la regla de `etiquetas-temperatura.ts`).
   * Sin conversación: «omitida» o, con `obligatoria` en `false`, `null`.
   */
  private async conversacionDe(fila: FilaPendiente, obligatoria: false): Promise<number | null>;
  private async conversacionDe(fila: FilaPendiente, obligatoria?: true): Promise<number>;
  private async conversacionDe(fila: FilaPendiente, obligatoria = true): Promise<number | null> {
    if (!this.conversaciones.estado().disponible) throw new Error('El CRM no ha podido leer Chatwoot: se reintenta solo.');
    const personaId = (fila.lead_id ?? fila.cliente_id)!;
    const tabla = fila.tipo_persona === 'lead' ? 'leads' : 'clientes';
    const persona = await this.db.query<{ telefono_hash: string | null }>(`SELECT telefono_hash FROM ${tabla} WHERE id = $1`, [personaId]);
    const hash = persona.rows[0]?.telefono_hash ?? null;
    const conversacion = conversacionMasReciente(this.conversaciones.todas(), { tipo: fila.tipo_persona, id: personaId }, hash);
    if (!conversacion) {
      if (!obligatoria) return null;
      throw new Omitir('La persona no tiene conversación en Chatwoot.');
    }
    return conversacion.id;
  }

  //**** Acciones por etiqueta ****//

  private async hacerEtiqueta(fila: FilaEtiqueta, ahora: Date, entorno: NodeJS.ProcessEnv): Promise<void> {
    // Desactivada o borrada después de encolarla: no se hace.
    const regla = fila.regla_id
      ? await this.db.query<{ activa: boolean }>(`SELECT activa FROM etiqueta_reglas WHERE id = $1`, [fila.regla_id])
      : null;
    if (!regla || regla.rows[0]?.activa !== true) throw new Omitir('La regla se desactivó o se borró antes de ejecutarse.');
    const cadena = arregloUuid(fila.cadena_reglas);
    if (fila.tipo === 'mover_etapa') return this.moverPorEtiqueta(fila, cadena);
    return this.enviarWebhook(
      fila.url!,
      'chatwoot.etiqueta',
      fila.id,
      {
        evento: 'chatwoot.etiqueta',
        id: fila.id,
        eventoId: fila.evento_id,
        ocurridoEn: new Date(fila.creado_en).toISOString(),
        etiqueta: fila.etiqueta,
        regla: { id: fila.regla_id, nombre: fila.nombre },
        conversacion: { id: Number(fila.chatwoot_conversacion_id) },
        profundidad: Number(fila.profundidad),
      },
      ahora,
      entorno,
    );
  }

  private async moverPorEtiqueta(fila: FilaEtiqueta, cadena: string[]): Promise<void> {
    if (!this.personas || !this.mover) throw new Error('El ejecutor no tiene cómo mover por etiqueta (falta PersonaDeConversacion o CasosPipelineAsesoras).');
    const conversacion = Number(fila.chatwoot_conversacion_id);
    // La persona la resuelve el servidor (la regla de la Dashboard App). Si
    // Chatwoot no responde, lanza y se reintenta.
    const { persona } = await this.personas.resolver(fila.cuenta_id, conversacion);
    if (!persona) throw new Omitir('El contacto de la conversación no tiene ficha en el CRM.');
    await this.db.query(
      `UPDATE etiqueta_acciones_pendientes SET tipo_persona = $2, lead_id = $3, cliente_id = $4 WHERE id = $1`,
      [fila.id, persona.tipo, persona.tipo === 'lead' ? persona.id : null, persona.tipo === 'cliente' ? persona.id : null],
    );
    try {
      await this.mover.moverPorRegla({
        cuentaId: fila.cuenta_id,
        pipelineId: fila.pipeline_id!,
        etapaId: fila.etapa_id!,
        persona,
        conversacionId: conversacion,
        reglaId: fila.regla_id!,
        etiqueta: fila.etiqueta,
        cadena,
      });
    } catch (error) {
      // Lo que no se puede (otro equipo, desactivado, otro tipo de persona…) no se reintenta.
      if (NO_SE_PUEDE(error)) throw new Omitir((error as Error).message);
      throw error;
    }
  }

  //****  Salida a un webhook (las dos colas)  ****//

  private async llamarWebhook(fila: FilaPendiente, ahora: Date, entorno: NodeJS.ProcessEnv): Promise<void> {
    return this.enviarWebhook(fila.url!, 'pipeline.etapa', fila.id, {
      evento: 'pipeline.etapa',
      id: fila.id,
      movimientoId: fila.movimiento_id,
      ocurridoEn: new Date(fila.creado_en).toISOString(),
      pipeline: { id: fila.pipeline_id, nombre: fila.pipeline_nombre },
      etapa: { id: fila.etapa_id, nombre: fila.etapa_nombre },
      persona: { tipo: fila.tipo_persona, id: fila.lead_id ?? fila.cliente_id },
      origen: fila.origen,
    }, ahora, entorno);
  }

  /**
   * `POST` https con ids, nunca nombres ni teléfonos; sin seguir redirecciones;
   * la URL se vuelve a comprobar aquí y la IP resuelta tiene que ser pública
   * (`SalidaWebhookPipeline`); firma HMAC opcional y `X-CRM-Idempotencia`.
   */
  private async enviarWebhook(
    urlTexto: string,
    evento: string,
    idempotencia: string,
    datos: Record<string, unknown>,
    ahora: Date,
    entorno: NodeJS.ProcessEnv,
  ): Promise<void> {
    await enviarWebhookSeguro(this.webhook, {
      url: urlTexto,
      evento,
      idempotencia,
      datos,
      ahora,
      secreto: entorno[SECRETO_WEBHOOK] ?? null,
      agente: 'CRM-Negocio/acciones-pipeline',
    });
  }
}

/**
 * La salida a un webhook que comparten las acciones de etapa y los disparadores: `POST` https con un cuerpo JSON; la URL
 * se vuelve a comprobar aquí (nunca a la red interna) y la IP resuelta tiene que ser pública (`SalidaWebhookPipeline`);
 * sin seguir redirecciones; `X-CRM-Evento`, `X-CRM-Idempotencia` y, con clave, `X-CRM-Marca-Tiempo` y
 * `X-CRM-Firma: sha256=<HMAC-SHA256 de «marca.cuerpo»>` (`VerificadorFirma`). Lanza si no responde 2xx. Devuelve el código.
 */
export async function enviarWebhookSeguro(
  webhook: PuertoWebhook,
  d: { url: string; evento: string; idempotencia: string; datos: Record<string, unknown>; ahora: Date; secreto: string | null; agente: string },
): Promise<number> {
  const url = new URL(d.url);
  const motivo = url.protocol !== 'https:' ? 'Solo https://.' : motivoHostNoPermitido(url.hostname);
  if (motivo) throw new Error(`URL del webhook no permitida: ${motivo}`);
  const cuerpo = JSON.stringify(d.datos);
  const cabeceras: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': d.agente,
    'X-CRM-Evento': d.evento,
    'X-CRM-Idempotencia': d.idempotencia,
  };
  const secreto = (d.secreto ?? '').trim();
  if (secreto) {
    const marca = String(Math.floor(d.ahora.getTime() / 1000));
    cabeceras['X-CRM-Marca-Tiempo'] = marca;
    cabeceras['X-CRM-Firma'] = `sha256=${new VerificadorFirma(secreto).calcular(cuerpo, marca)}`;
  }
  const { estado } = await webhook.enviar(url.toString(), { cabeceras, cuerpo, tiempoMs: TIEMPO_WEBHOOK_MS });
  if (estado >= 300 && estado < 400) throw new Error(`El webhook respondió ${estado}: no se siguen redirecciones.`);
  if (estado < 200 || estado >= 300) throw new Error(`El webhook respondió ${estado}.`);
  return estado;
}

function recortar(texto: string): string {
  return texto.length > ERROR_MAX ? `${texto.slice(0, ERROR_MAX - 1)}…` : texto;
}
