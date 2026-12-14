import { ZONA_HORARIA } from '../../nucleo/zona';
import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { EventoGoogleAds } from '../../comun/contratos';
import type { ConversacionChatwootLeida } from '../../integraciones/lector-chatwoot';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from '../../nucleo/cifrador';
import { Configuracion } from '../../nucleo/configuracion';
import { ErrorNoEncontrado } from '../../nucleo/errores-http';
import { ConsultaChatwoot } from '../chatwoot-app/consulta-chatwoot';
import { personaPorHash } from '../chatwoot-app/persona-de-conversacion';
import { AlmacenConectores } from '../conectores-servicios/almacen-conectores';
import { identidadDe, type ConversacionDerivada } from '../crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { LectorMensajesChatwoot } from '../meta-capi/mensajes-chatwoot';
import { ESPERA_BASE_MS, ESPERA_MAX_MS } from '../pipeline-asesoras/acciones-etapa';
import { conversacionMasReciente } from '../pipeline-asesoras/persona-de-conversacion';
import { ClienteGoogleAds } from './cliente-google-ads';
import { cuentaDeServicio } from './conector-google-ads';
import {
  DIAS_VENTANA,
  MAX_INTENTOS,
  MOTIVO_APAGADO,
  MOTIVO_LINEA_APAGADA,
  MOTIVO_NO_CONTACTAR,
  MOTIVO_SIN_ACCION,
  MOTIVO_SIN_AUTORIZACION,
  MOTIVO_SIN_FICHA,
  MOTIVO_SIN_IDENTIFICADOR,
  MOTIVO_SIN_LINEA,
  accionesGuardadas,
  armarEvento,
  clicDeGoogle,
  cuerpoIngesta,
  desdeGuardado,
  estadoGoogleAds,
  idClienteGuardado,
  sinDatos,
} from './reglas-google-ads';

/** Cada cuánto se mira la cola. */
export const CADA_MS = 60_000;
/** Envíos por vuelta, como máximo. */
export const LOTE = 20;
/** Las terminadas se borran a los 90 días (como la cola de Meta). */
export const RETENCION_DIAS = 90;

const DIA_MS = 24 * 60 * 60_000;
/** Las acciones de la auditoría del consentimiento de datos por WhatsApp (las mismas que usan las campañas). */
const CONSENTIMIENTO_ACEPTADO = 'consentimiento_datos_aceptado';
const CONSENTIMIENTO_RECHAZADO = 'consentimiento_datos_rechazado';

/** Lo que el ejecutor lee de Chatwoot. Las pruebas usan dobles. */
export type PuertoChatwoot = Pick<ConsultaChatwoot, 'conversacion' | 'contacto'>;
export type PuertoMensajes = Pick<LectorMensajesChatwoot, 'primerosMensajes'>;
export type PuertoConversaciones = { estado(): { disponible: boolean }; todas(): ConversacionDerivada[] };

interface FilaEnvio {
  id: string;
  cuenta_id: string;
  evento: EventoGoogleAds;
  referencia: string;
  lead_id: string | null;
  cliente_id: string | null;
  chatwoot_conversacion_id: number | null;
  valor_cop: number | null;
  ocurrido_en: Date | string;
  intentos: number;
  max_intentos: number;
}

export interface ResumenGoogleAds {
  estado: 'apagado' | 'sin_conectar' | 'hecha' | 'en_curso';
  detectados: number;
  enviados: number;
  omitidos: number;
  fallidos: number;
  reintentos: number;
}

/** No se envía, a propósito (sin error). */
class Omitir extends Error {}
/** Falla que se arregla sola (Chatwoot o Google no respondieron): vuelve a la cola. */
class Reintentar extends Error {}

interface Persona {
  leadId: string | null;
  clienteId: string | null;
}

/**
 * Detecta los eventos y los envía a Google Ads (Data Manager API). El mismo diseño que el envío a Meta: cola en la base,
 * reclamo antes de enviar, reintentos acotados, política de olvido.
 *
 * - **Apagado por defecto.** Sin la fila de «Conexiones» encendida, completa y probada no detecta ni envía nada; lo
 *   pendiente queda «omitido» (al volver a encender no sale lo viejo).
 * - **Qué detecta** (solo lo que pasó desde que se encendió, y como mucho los últimos {@link DIAS_VENTANA} días; solo
 *   los eventos que tienen acción de conversión):
 *   · lead calificado: el lead pasó a «caliente» (`lead_scores`), una vez por lead;
 *   · asesoría agendada: la etiqueta `cita-agendada` en Chatwoot, la reserva que confirma la IA o una cita de
 *     asesoría nueva; una por conversación (o cliente) y día;
 *   · asesoría asistida: la cita de asesoría marcada «asistió»;
 *   · compra: los pagos revisados por una persona de una orden de servicio cubren su total; con el valor de la orden.
 * - **A quién no** (se queda «omitido» con el motivo): sin conversación de WhatsApp; línea con «Enviar a Google Ads»
 *   apagado; sin ficha en el CRM; sin autorización de datos aceptada; con baja, «no contactar» o la autorización
 *   comercial rechazada.
 * - **Qué se envía:** el identificador del clic si la persona llegó por un anuncio de Google; si no, el correo y el
 *   celular con hash SHA-256. Nunca el servicio ni nada de salud.
 * - Cada resultado queda en la auditoría (`google_ads_envio`), solo con ids.
 */
@Injectable()
export class EjecutorGoogleAds implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('GoogleAds');
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResumenGoogleAds> | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(AlmacenConectores) private readonly almacen: Pick<AlmacenConectores, 'leer' | 'secreto' | 'anotarUso'>,
    @Inject(ClienteGoogleAds) private readonly cliente: Pick<ClienteGoogleAds, 'ingerir'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(ConsultaChatwoot) private readonly chatwoot: PuertoChatwoot,
    @Inject(LectorMensajesChatwoot) private readonly mensajes: PuertoMensajes,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'abrir'>,
    @Inject(SelladorBusqueda) private readonly sellador: Pick<SelladorBusqueda, 'hash'>,
    @Optional() @Inject(SincronizadorChatwoot) private readonly conversaciones?: PuertoConversaciones | null,
    @Optional() @Inject(Configuracion) private readonly configuracion?: Pick<Configuracion, 'modoProceso'> | null,
  ) {}

  onModuleInit(): void {
    if (this.configuracion?.modoProceso === 'worker') return;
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
        .catch(error => this.log.warn(`La vuelta de envíos a Google Ads falló: ${sinDatos((error as Error).message)}`))
        .finally(() => this.programar());
    }, CADA_MS);
    this.temporizador.unref?.();
  }

  /** Una vuelta. Nunca dos a la vez. */
  ejecutar(ahora: Date = new Date()): Promise<ResumenGoogleAds> {
    if (this.enCurso) return Promise.resolve({ estado: 'en_curso', detectados: 0, enviados: 0, omitidos: 0, fallidos: 0, reintentos: 0 });
    this.enCurso = this.vuelta(ahora).finally(() => {
      this.enCurso = null;
    });
    return this.enCurso;
  }

  private async vuelta(ahora: Date): Promise<ResumenGoogleAds> {
    const resumen: ResumenGoogleAds = { estado: 'hecha', detectados: 0, enviados: 0, omitidos: 0, fallidos: 0, reintentos: 0 };
    await this.db.query(`DELETE FROM google_ads_envios WHERE estado <> 'pendiente' AND terminado_en < $1`, [new Date(ahora.getTime() - RETENCION_DIAS * DIA_MS).toISOString()]);
    const fila = await this.almacen.leer('google_ads');
    if (!fila?.encendido) {
      resumen.omitidos += await this.omitirPendientes(MOTIVO_APAGADO, ahora);
      return { ...resumen, estado: 'apagado' };
    }
    const cuenta = cuentaDeServicio(this.almacen, fila);
    const idCliente = idClienteGuardado(fila);
    if (estadoGoogleAds(fila).estado !== 'conectado' || !cuenta || !idCliente) return { ...resumen, estado: 'sin_conectar' };
    const acciones = accionesGuardadas(fila);
    const desde = desdeGuardado(fila) ?? ahora;
    resumen.detectados = await this.detectar(new Date(Math.max(desde.getTime(), ahora.getTime() - DIAS_VENTANA * DIA_MS)), ahora, Object.keys(acciones) as EventoGoogleAds[]);

    const sinIntentos = await this.db.query(
      `UPDATE google_ads_envios SET estado = 'fallido', terminado_en = $1, actualizado_en = $1,
         ultimo_error = coalesce(ultimo_error, 'Sin respuesta en el último intento.')
       WHERE estado = 'pendiente' AND intentos >= max_intentos AND proximo_intento_en <= $1`,
      [ahora.toISOString()],
    );
    resumen.fallidos += sinIntentos.rowCount ?? 0;

    const lote = await this.db.query<FilaEnvio>(
      `UPDATE google_ads_envios p
       SET intentos = p.intentos + 1,
           proximo_intento_en = $1::timestamptz + least($3::double precision, $2::double precision * power(2, p.intentos)) * interval '1 millisecond',
           actualizado_en = $1
       WHERE p.id IN (
         SELECT id FROM google_ads_envios
         WHERE estado = 'pendiente' AND proximo_intento_en <= $1 AND intentos < max_intentos
         ORDER BY proximo_intento_en, creado_en, id
         LIMIT $4
         FOR UPDATE SKIP LOCKED)
       RETURNING p.id, p.cuenta_id, p.evento, p.referencia, p.lead_id, p.cliente_id, p.chatwoot_conversacion_id, p.valor_cop,
                 p.ocurrido_en, p.intentos, p.max_intentos`,
      [ahora.toISOString(), ESPERA_BASE_MS, ESPERA_MAX_MS, LOTE],
    );
    for (const envio of lote.rows) {
      const idAccion = acciones[envio.evento];
      try {
        if (!idAccion) throw new Omitir(MOTIVO_SIN_ACCION);
        const r = await this.enviarUno(envio, { cuenta, idCliente, idAccion }, ahora);
        if (r === 'enviado') resumen.enviados++;
        else resumen.fallidos++;
      } catch (error) {
        if (error instanceof Omitir) {
          await this.terminar(envio, 'omitido', { mensaje: error.message }, ahora);
          resumen.omitidos++;
        } else if (envio.intentos < envio.max_intentos) {
          await this.db.query(`UPDATE google_ads_envios SET ultimo_error = $2, actualizado_en = $3 WHERE id = $1`, [envio.id, sinDatos((error as Error).message), ahora.toISOString()]);
          resumen.reintentos++;
        } else {
          await this.terminar(envio, 'fallido', { mensaje: sinDatos((error as Error).message) }, ahora);
          resumen.fallidos++;
        }
      }
    }
    return resumen;
  }

  /** Lo pendiente, omitido (al apagar). */
  private async omitirPendientes(motivo: string, ahora: Date): Promise<number> {
    const r = await this.db.query(
      `UPDATE google_ads_envios SET estado = 'omitido', ultimo_error = $2, terminado_en = $1, actualizado_en = $1 WHERE estado = 'pendiente'`,
      [ahora.toISOString(), motivo],
    );
    return r.rowCount ?? 0;
  }

  /**
   * Encola lo que pasó entre `desde` y `ahora` para los eventos con acción. Idempotente: la marca de cada evento es
   * única (`google_ads_envios_unico`), así que mirar la misma ventana otra vez no duplica nada. Devuelve cuántas filas
   * nuevas encoló.
   */
  async detectar(desde: Date, ahora: Date, eventos: readonly EventoGoogleAds[]): Promise<number> {
    const p = [desde.toISOString(), ahora.toISOString(), MAX_INTENTOS];
    const dia = (columna: string) => `to_char(${columna} AT TIME ZONE '${ZONA_HORARIA}', 'YYYYMMDD')`;
    const columnas = `(id, cuenta_id, evento, referencia, lead_id, cliente_id, chatwoot_conversacion_id, bandeja_id, valor_cop, ocurrido_en, max_intentos, proximo_intento_en)`;
    let total = 0;
    const correr = async (sql: string) => {
      total += (await this.db.query(`${sql} ON CONFLICT (cuenta_id, evento, referencia) DO NOTHING`, p)).rowCount ?? 0;
    };
    if (eventos.includes('lead_calificado')) {
      await correr(
        `INSERT INTO google_ads_envios ${columnas}
         SELECT gen_random_uuid(), s.cuenta_id, 'lead_calificado', 'lead-' || s.lead_id, s.lead_id, l.cliente_id, NULL, NULL, NULL, s.calculado_en, $3, $2
         FROM lead_scores s JOIN leads l ON l.id = s.lead_id
         WHERE s.nivel = 'caliente' AND s.calculado_en >= $1 AND s.calculado_en <= $2`,
      );
    }
    if (eventos.includes('asesoria_agendada')) {
      const valor = `(SELECT nullif(a.costo_asesoria_cop, 0) FROM ajustes_cuenta a WHERE a.cuenta_id = x.cuenta_id)`;
      await correr(
        `INSERT INTO google_ads_envios ${columnas}
         SELECT gen_random_uuid(), x.cuenta_id, 'asesoria_agendada', 'c' || x.chatwoot_conversacion_id || '-' || ${dia('x.recibido_en')}, NULL, NULL,
                x.chatwoot_conversacion_id, x.bandeja_id, ${valor}, x.recibido_en, $3, $2
         FROM chatwoot_eventos_etiqueta x
         WHERE 'cita-agendada' = ANY(x.etiquetas_anadidas) AND x.recibido_en >= $1 AND x.recibido_en <= $2`,
      );
      await correr(
        `INSERT INTO google_ads_envios ${columnas}
         SELECT gen_random_uuid(), x.cuenta_id, 'asesoria_agendada', 'c' || x.chatwoot_conversacion_id || '-' || ${dia('coalesce(x.decidida_en, x.actualizado_en)')},
                x.lead_id, x.cliente_id, x.chatwoot_conversacion_id::integer, NULL, ${valor},
                coalesce(x.decidida_en, x.actualizado_en), $3, $2
         FROM agenda_ia_reservas x
         WHERE x.estado = 'confirmada' AND coalesce(x.decidida_en, x.actualizado_en) >= $1 AND coalesce(x.decidida_en, x.actualizado_en) <= $2
           AND length(x.chatwoot_conversacion_id) <= 9`,
      );
      await correr(
        `INSERT INTO google_ads_envios ${columnas}
         SELECT gen_random_uuid(), x.cuenta_id, 'asesoria_agendada', 'p' || x.cliente_id || '-' || ${dia('x.creado_en')}, NULL, x.cliente_id,
                NULL, NULL, ${valor}, x.creado_en, $3, $2
         FROM citas x
         WHERE x.tipo = 'asesoria' AND x.estado NOT IN ('cancelada', 'liberada') AND x.creado_en >= $1 AND x.creado_en <= $2
           AND NOT EXISTS (
             SELECT 1 FROM google_ads_envios g WHERE g.cuenta_id = x.cuenta_id AND g.evento = 'asesoria_agendada' AND g.cliente_id = x.cliente_id
               AND ${dia('g.ocurrido_en')} = ${dia('x.creado_en')})`,
      );
    }
    if (eventos.includes('asesoria_asistida')) {
      await correr(
        `INSERT INTO google_ads_envios ${columnas}
         SELECT gen_random_uuid(), x.cuenta_id, 'asesoria_asistida', 'cita-' || x.id, NULL, x.cliente_id, NULL, NULL,
                (SELECT nullif(a.costo_asesoria_cop, 0) FROM ajustes_cuenta a WHERE a.cuenta_id = x.cuenta_id), x.actualizado_en, $3, $2
         FROM citas x
         WHERE x.tipo = 'asesoria' AND x.estado = 'asistio' AND x.actualizado_en >= $1 AND x.actualizado_en <= $2`,
      );
    }
    if (eventos.includes('compra')) {
      await correr(
        `INSERT INTO google_ads_envios ${columnas}
         SELECT gen_random_uuid(), o.cuenta_id, 'compra', 'orden-' || o.id, NULL, o.cliente_id, NULL, NULL, t.total, pg.pagado_en, $3, $2
         FROM ordenes_servicio o
         JOIN LATERAL (SELECT sum(i.cantidad * coalesce(i.precio_unitario_cop, 0))::integer AS total FROM items_orden i WHERE i.orden_id = o.id) t ON true
         JOIN LATERAL (SELECT sum(pa.monto_cop) AS pagado, max(pa.validado_en) AS pagado_en FROM pagos pa
                       WHERE pa.orden_id = o.id AND pa.estado = 'validado_humano') pg ON true
         WHERE o.estado IN ('emitida', 'ejecutada') AND t.total > 0 AND pg.pagado >= t.total AND pg.pagado_en >= $1 AND pg.pagado_en <= $2`,
      );
    }
    return total;
  }

  private async enviarUno(
    envio: FilaEnvio,
    destino: { cuenta: { client_email: string; private_key: string }; idCliente: string; idAccion: string },
    ahora: Date,
  ): Promise<'enviado' | 'fallido'> {
    const persona: Persona = { leadId: envio.lead_id, clienteId: envio.cliente_id };
    // 1. La conversación de WhatsApp (de ella salen la línea y el clic).
    let conversacionId = envio.chatwoot_conversacion_id;
    if (!conversacionId) conversacionId = await this.conversacionDe(envio.cuenta_id, persona);
    if (!conversacionId) throw new Omitir(MOTIVO_SIN_LINEA);
    let conversacion: ConversacionChatwootLeida;
    try {
      conversacion = await this.chatwoot.conversacion(conversacionId);
    } catch (error) {
      if (error instanceof ErrorNoEncontrado) throw new Omitir('La conversación ya no existe en Chatwoot: no se envió.');
      throw new Reintentar('Chatwoot no respondió al leer la conversación: se reintenta.');
    }
    // 2. La línea.
    const linea = await this.db.query<{ activo: boolean }>(`SELECT activo FROM google_ads_lineas WHERE cuenta_id = $1 AND bandeja_id = $2`, [envio.cuenta_id, conversacion.inbox_id]);
    if (linea.rows[0] && linea.rows[0].activo !== true) throw new Omitir(MOTIVO_LINEA_APAGADA);
    // 3. La persona y su autorización.
    if (!persona.leadId && !persona.clienteId) {
      const identidad = identidadDe(conversacion);
      const hallada = identidad ? await personaPorHash(this.db as never, envio.cuenta_id, this.sellador.hash(identidad)) : null;
      if (!hallada) throw new Omitir(MOTIVO_SIN_FICHA);
      persona.leadId = hallada.leadId;
      persona.clienteId = hallada.tipo === 'cliente' ? hallada.id : null;
      await this.db.query(`UPDATE google_ads_envios SET lead_id = $2, cliente_id = $3 WHERE id = $1`, [envio.id, persona.leadId, persona.clienteId]);
    }
    const motivo = await motivoPrivacidad(this.db, envio.cuenta_id, persona, ahora);
    if (motivo) throw new Omitir(motivo);
    // 4. Con qué se identifica: el clic de Google o, si no hay, el correo y el celular con hash.
    const contactoId = conversacion.meta?.sender?.id;
    const contacto = typeof contactoId === 'number' ? await this.chatwoot.contacto(contactoId).catch(() => null) : null;
    let mensajes: unknown[] = [];
    try {
      mensajes = await this.mensajes.primerosMensajes(conversacionId);
    } catch {
      throw new Reintentar('Chatwoot no respondió al leer los mensajes: se reintenta.');
    }
    const extra = (contacto ?? {}) as { additional_attributes?: unknown; custom_attributes?: unknown };
    const clic = clicDeGoogle({ atributos: [conversacion.custom_attributes, conversacion.additional_attributes, extra.additional_attributes, extra.custom_attributes], mensajes });
    const ficha = clic ? null : await this.contactoDeFicha(envio.cuenta_id, persona);
    const armado = armarEvento({
      evento: envio.evento,
      referencia: envio.referencia,
      ocurridoEn: new Date(envio.ocurrido_en),
      valorCop: envio.valor_cop === null ? null : Number(envio.valor_cop),
      clic,
      correo: ficha?.correo ?? contacto?.email,
      telefonos: [contacto?.phone_number, conversacion.meta?.sender?.phone_number, ...(ficha?.telefonos ?? [])],
    });
    if (!armado) throw new Omitir(MOTIVO_SIN_IDENTIFICADOR);
    await this.db.query(`UPDATE google_ads_envios SET identificador = $2, bandeja_id = $3, chatwoot_conversacion_id = $4 WHERE id = $1`, [
      envio.id,
      armado.identificador,
      conversacion.inbox_id,
      conversacionId,
    ]);

    // 5. A Google.
    const r = await this.cliente.ingerir(destino.cuenta, cuerpoIngesta({ idCliente: destino.idCliente, idAccion: destino.idAccion, eventos: [armado.evento], validateOnly: false }), ahora.getTime());
    if (r.tipo === 'ok' || r.tipo === 'duplicado') {
      const nota = r.tipo === 'ok' ? r.aviso : r.mensaje;
      await this.terminar(envio, 'enviado', { mensaje: nota, http: r.http, solicitud: r.tipo === 'ok' ? r.solicitud : null, identificador: armado.identificador }, ahora);
      await this.almacen.anotarUso('google_ads', true, 'Último envío aceptado por Google.');
      return 'enviado';
    }
    if (r.tipo === 'credenciales') {
      await this.almacen.anotarUso('google_ads', false, r.mensaje);
      await this.terminar(envio, 'fallido', { mensaje: r.mensaje, http: r.http, identificador: armado.identificador }, ahora);
      return 'fallido';
    }
    if (!r.definitivo && envio.intentos < envio.max_intentos) throw new Reintentar(r.mensaje);
    await this.almacen.anotarUso('google_ads', false, r.mensaje);
    await this.terminar(envio, 'fallido', { mensaje: r.mensaje, http: r.http, identificador: armado.identificador }, ahora);
    return 'fallido';
  }

  /** La conversación más reciente de la persona, entre las que lee el CRM. Sin la lectura de Chatwoot lista, se reintenta. */
  private async conversacionDe(cuentaId: string, persona: Persona): Promise<number | null> {
    if (!this.conversaciones || !this.conversaciones.estado().disponible) throw new Reintentar('El CRM aún no ha leído las conversaciones de Chatwoot: se reintenta.');
    const todas = this.conversaciones.todas();
    for (const [tipo, id] of [['cliente', persona.clienteId], ['lead', persona.leadId]] as const) {
      if (!id) continue;
      const tabla = tipo === 'cliente' ? 'clientes' : 'leads';
      const fila = await this.db.query<{ telefono_hash: string | null }>(`SELECT telefono_hash FROM ${tabla} WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
      const c = conversacionMasReciente(todas, { tipo, id }, fila.rows[0]?.telefono_hash ?? null);
      if (c) return c.id;
    }
    return null;
  }

  /** El correo y los celulares de la ficha del CRM (para cuando no hay clic). Nada se guarda. */
  private async contactoDeFicha(cuentaId: string, persona: Persona): Promise<{ correo: string | null; telefonos: string[] }> {
    const salida: { correo: string | null; telefonos: string[] } = { correo: null, telefonos: [] };
    for (const [tabla, id] of [['clientes', persona.clienteId], ['leads', persona.leadId]] as const) {
      if (!id) continue;
      const f = (
        await this.db.query<{ email_cifrado: string | null; celular_contacto_cifrado: string | null; telefono_cifrado: string | null }>(
          `SELECT email_cifrado, celular_contacto_cifrado, telefono_cifrado FROM ${tabla} WHERE id = $1 AND cuenta_id = $2`,
          [id, cuentaId],
        )
      ).rows[0];
      if (!f) continue;
      const abrir = (v: string | null) => {
        try {
          return this.cifrador.abrir(v);
        } catch {
          return null;
        }
      };
      salida.correo ??= abrir(f.email_cifrado);
      for (const t of [abrir(f.celular_contacto_cifrado), abrir(f.telefono_cifrado)]) if (t) salida.telefonos.push(t);
    }
    return salida;
  }

  private async terminar(
    envio: FilaEnvio,
    estado: 'enviado' | 'omitido' | 'fallido',
    datos: { mensaje: string | null; http?: number; solicitud?: string | null; identificador?: string },
    ahora: Date,
  ): Promise<void> {
    await this.db.query(
      `UPDATE google_ads_envios SET estado = $2, ultimo_error = $3, codigo_http = $4, solicitud_google = $5, identificador = coalesce($6, identificador),
         terminado_en = $7, actualizado_en = $7 WHERE id = $1`,
      [envio.id, estado, datos.mensaje ? sinDatos(datos.mensaje) : null, datos.http ?? null, datos.solicitud ?? null, datos.identificador ?? null, ahora.toISOString()],
    );
    // Solo ids y el resultado: nada de la persona.
    await this.auditor.registrar({
      cuentaId: envio.cuenta_id,
      actorId: null,
      accion: 'google_ads_envio',
      recurso: 'google_ads_envio',
      recursoId: envio.id,
      solicitudId: randomUUID(),
      despues: {
        evento: envio.evento,
        estado,
        identificador: datos.identificador ?? null,
        http: datos.http ?? null,
        solicitudGoogle: datos.solicitud ?? null,
        motivo: datos.mensaje ? sinDatos(datos.mensaje) : null,
      },
    });
  }
}

/**
 * Por qué NO se puede enviar a esta persona, o null si se puede. Mira a la persona y a su otra ficha (el lead y el
 * cliente en que se convirtió):
 *  - con baja por WhatsApp, «no contactar», «no escribir» o la autorización comercial rechazada o retirada;
 *  - sin la autorización del tratamiento de datos aceptada (el último registro, como en las campañas).
 */
export async function motivoPrivacidad(db: Pick<BaseDatos, 'query'>, cuentaId: string, persona: Persona, ahora: Date): Promise<string | null> {
  const leads = new Set<string>(persona.leadId ? [persona.leadId] : []);
  const clientes = new Set<string>(persona.clienteId ? [persona.clienteId] : []);
  if (persona.leadId) {
    const r = await db.query<{ cliente_id: string | null }>(`SELECT cliente_id FROM leads WHERE id = $1 AND cuenta_id = $2`, [persona.leadId, cuentaId]);
    if (r.rows[0]?.cliente_id) clientes.add(r.rows[0].cliente_id);
  }
  if (clientes.size) {
    const r = await db.query<{ id: string }>(`SELECT id FROM leads WHERE cuenta_id = $1 AND cliente_id = ANY($2::uuid[])`, [cuentaId, [...clientes]]);
    for (const f of r.rows) leads.add(f.id);
  }
  const l = [...leads];
  const p = [...clientes];
  const noContactar = await db.query(
    `SELECT 1 FROM clientes WHERE cuenta_id = $1 AND id = ANY($3::uuid[]) AND (estado = 'no_contactar' OR modo_comunicacion = 'no_escribir')
     UNION ALL
     SELECT 1 FROM (SELECT telefono_hash FROM leads WHERE cuenta_id = $1 AND id = ANY($2::uuid[])
                    UNION SELECT telefono_hash FROM clientes WHERE cuenta_id = $1 AND id = ANY($3::uuid[])) t
     WHERE EXISTS (SELECT 1 FROM bajas_campanas b WHERE b.cuenta_id = $1 AND b.telefono_hash = t.telefono_hash AND b.levantada_en IS NULL)
        OR (SELECT a.decision FROM autorizaciones_comerciales a WHERE a.cuenta_id = $1 AND a.telefono_hash = t.telefono_hash
            ORDER BY a.respondida_en DESC, a.registrada_en DESC, a.id DESC LIMIT 1) IN ('rechazada', 'retirada')
     LIMIT 1`,
    [cuentaId, l, p],
  );
  if ((noContactar.rowCount ?? noContactar.rows.length) > 0) return MOTIVO_NO_CONTACTAR;
  const consentimiento = await db.query<{ accion: string }>(
    `SELECT a.accion FROM auditoria a
     WHERE a.cuenta_id = $1 AND a.accion IN ($4, $5) AND a.despues->>'canal' = 'whatsapp'
       AND ((a.recurso = 'lead' AND a.recurso_id = ANY($2::uuid[])) OR (a.recurso = 'cliente' AND a.recurso_id = ANY($3::uuid[])))
     ORDER BY a.ocurrido_en DESC, a.id DESC LIMIT 1`,
    [cuentaId, l, p, CONSENTIMIENTO_ACEPTADO, CONSENTIMIENTO_RECHAZADO],
  );
  return consentimiento.rows[0]?.accion === CONSENTIMIENTO_ACEPTADO ? null : MOTIVO_SIN_AUTORIZACION;
}
