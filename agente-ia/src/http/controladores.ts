import { ZONA_HORARIA } from '../zona';
import { MonitorSaldo, topeVisible } from '../llm/saldo';
import { EstadoProveedores, type ModoLista } from '../llm/selector-proveedor';
import type { Proveedor } from '../llm/proveedores';
import { ConfiguracionIaEnCaliente } from '../nucleo/config-ia';
import { CacheConocimientoCrm } from '../cerebro/cache-conocimiento';
import { Body, Controller, Get, HttpCode, Inject, Logger, Optional, Post, Req, ServiceUnavailableException } from '@nestjs/common';
import { CerebroAgente } from '../conocimiento/cerebro-agente';
import { BaseDatos } from '../nucleo/base-datos';
import { Colas } from '../nucleo/colas';
import { Configuracion } from '../nucleo/configuracion';
import { VerificadorFirma } from '../nucleo/firma';
import { CasosTurno } from '../turnos/casos-turno';
import { clasificar } from '../turnos/evento';
import { Historial } from '../llm/historial';
import { instanteMs, Rafaga } from '../turnos/rafaga';
import { PUERTO_CRM } from '../turnos/puertos';
import { estadoOperacion, type OperacionCrm } from '../nucleo/operacion';
import { bandejaDelEvento, bandejaPermitida, contarDescarte, estadoBandejas } from '../turnos/bandejas-agente';

type Peticion = { rawBody?: Buffer; headers?: Record<string, string | string[] | undefined> };

/**
 * Entrada del agent bot de Chatwoot.
 *
 * Lo autentica la firma HMAC de Chatwoot con el secreto del bot, verificada
 * sobre los bytes exactos del cuerpo antes de mirar nada. Llega por Caddy
 * (sitio `agente.`), que solo deja pasar esta ruta: Chatwoot bloquea las
 * redes privadas en sus llamadas salientes y no se le abre esa puerta.
 *
 * Responde 200 en cuanto encola. Un 401 solo por firma inválida. Si la cola
 * no está (Redis caído) responde 503: Chatwoot reintenta un 5xx del bot y, si
 * sigue fallando, pasa la conversación a personas él mismo.
 */
@Controller('webhooks/chatwoot')
export class ControladorWebhook {
  private readonly log = new Logger('Webhook');

  constructor(
    private readonly configuracion: Configuracion,
    private readonly colas: Colas,
    private readonly turnos: CasosTurno,
    private readonly rafaga: Rafaga,
  ) {}

  @Post()
  @HttpCode(200)
  async recibir(@Req() peticion: Peticion, @Body() cuerpo: unknown) {
    const crudo = peticion.rawBody?.toString('utf8') ?? '';
    const firma = cabecera(peticion, 'x-chatwoot-signature') ?? '';
    try {
      new VerificadorFirma(this.configuracion.chatwoot.secretoBot).verificar({
        cuerpoCrudo: crudo,
        firma: firma.replace(/^sha256=/, ''),
        marcaTiempo: cabecera(peticion, 'x-chatwoot-timestamp') ?? '',
      });
    } catch (error) {
      // Un rechazo tiene que verse: Chatwoot trata el 401 como fallo del bot
      // y pasa la conversación a personas. Se registra el motivo y la forma
      // de la petición, nunca la firma ni el secreto.
      this.log.warn(
        `Webhook rechazado: ${(error as Error).message} · bytes=${peticion.rawBody?.length ?? 'sin cuerpo crudo'} · ` +
          `content-type=${cabecera(peticion, 'content-type') ?? '-'} · evento=${(cuerpo as { event?: string })?.event ?? '-'}`,
      );
      throw error;
    }

    // el candado de bandejas (AGENTE_BANDEJAS), antes de todo lo demás: un evento de una bandeja que no es del
    // agente (p. ej. la de un número por QR con el bot pegado a mano) no encola nada, ni la vuelta al bot. Una línea de
    // registro sin datos de la persona, y se cuenta. 200: para Chatwoot no es un fallo del bot.
    const bandeja = bandejaDelEvento(cuerpo);
    if (!bandejaPermitida(this.configuracion.bandejas, bandeja)) {
      const evento = cuerpo as { event?: unknown; id?: unknown; conversation?: { id?: unknown } } | null;
      const conversacion = evento?.conversation?.id ?? (typeof evento?.event === 'string' && evento.event.startsWith('conversation_') ? evento.id : null);
      this.log.warn(contarDescarte(bandeja, typeof evento?.event === 'string' ? evento.event : 'sin_tipo', conversacion));
      return { procesado: false, motivo: 'bandeja fuera de AGENTE_BANDEJAS' };
    }

    // H4: los salientes de los usuarios técnicos (CRM, lectura del agente) no son respuestas humanas.
    const clasificacion = clasificar(cuerpo, { tecnicos: this.configuracion.chatwoot.usuariosTecnicos ?? [] });
    if (clasificacion.tipo === 'ignorar') return { procesado: false, motivo: clasificacion.motivo };
    if (clasificacion.tipo === 'reabierta') {
      const accion = await this.turnos.reabiertaPorElCliente(clasificacion);
      return { procesado: true, motivo: `conversación resuelta reabierta por el cliente (${accion})` };
    }
    if (clasificacion.tipo === 'devolver_al_bot') {
      await this.turnos.devolverAlBot(clasificacion.conversacionId, clasificacion.resuelta);
      // «Que siga la IA» : con AGENTE_QUE_SIGA_LA_IA, el turno que responde lo último del cliente. Su llave
      // es la del mensaje que retoma: la misma vuelta al bot repetida no se encola dos veces.
      if (clasificacion.retomar && this.configuracion.queSigaLaIa) {
        try {
          // con la espera de la ráfaga de un turno normal (lo que se escriba justo en el cambio entra junto).
          const espera = this.turnos.esperaDeRetomaMs?.() ?? 0;
          const llave = `turno-${clasificacion.retomar.mensajeId}`;
          await (espera > 0 ? this.colas.encolar('turno', clasificacion.retomar as unknown as Record<string, unknown>, llave, espera) : this.colas.encolar('turno', clasificacion.retomar as unknown as Record<string, unknown>, llave));
        } catch {
          throw new ServiceUnavailableException('La cola del agente no está disponible.');
        }
        return { procesado: true, motivo: 'conversación devuelta al bot; el agente responde lo que el cliente esperaba' };
      }
      return { procesado: true, motivo: 'conversación devuelta al bot' };
    }
    // b: el entrante se apunta en la ráfaga (Redis del agente, 5 minutos) antes de
    // encolarlo, para que los turnos de sus mensajes siguientes lo vean. Nunca lanza.
    // H13: un adjunto sin texto no se apunta (no hay texto que mirar).
    if (clasificacion.tipo === 'turno' && clasificacion.trabajo.texto) {
      const t = clasificacion.trabajo;
      await this.rafaga.anotar(t.conversacionId, t.mensajeId, t.texto, instanteMs(t.creadoEn) ?? Date.now());
    }
    // H5: `envio-rechazado` con su propia llave (el id del mensaje rechazado): un aviso repetido no se encola dos veces.
    const tipo = clasificacion.tipo === 'turno' ? 'turno' : clasificacion.tipo === 'envio_rechazado' ? 'envio-rechazado' : 'respuesta-humana';
    try {
      await this.colas.encolar(tipo, clasificacion.trabajo as unknown as Record<string, unknown>, `${tipo}-${clasificacion.trabajo.mensajeId}`);
    } catch {
      throw new ServiceUnavailableException('La cola del agente no está disponible.');
    }
    return { procesado: true, motivo: 'encolado' };
  }
}

@Controller('salud')
export class ControladorSalud {
  constructor(
    private readonly db: BaseDatos,
    private readonly colas: Colas,
    private readonly rafaga: Rafaga,
    private readonly historial: Historial,
    /** si el cerebro está cargado (versión y huella) o por qué no. No cambia «ok». */
    @Optional() private readonly cerebro?: CerebroAgente,
    /**
     * Fase T (operación): para mostrar la configuración efectiva (proveedor, respaldo, abuso, cerebro, revisor; sin claves)
     * con el último bloque `operacion` del CRM que llegó. Opcionales: las pruebas montan la salud sin ellos.
     */
    @Optional() @Inject(Configuracion) private readonly configuracion?: Configuracion,
    @Optional() @Inject(PUERTO_CRM) private readonly crm?: { ultimaOperacion?: { operacion: OperacionCrm | null; vistoEn: string } | null },
    /** el saldo del proveedor del modelo y si está bajo el umbral (solo avisa; no cambia «ok»). */
    @Optional() @Inject(MonitorSaldo) private readonly saldo?: MonitorSaldo,
    /** de dónde sale la configuración del módulo IA (CRM, la última guardada o por defecto, con su aviso). */
    @Optional() @Inject(ConfiguracionIaEnCaliente) private readonly configIa?: ConfiguracionIaEnCaliente,
    /** de dónde sale el conocimiento del negocio del modo con IA (CRM, su última respuesta buena o nada, con aviso). */
    @Optional() @Inject(CacheConocimientoCrm) private readonly conocimientoCrm?: CacheConocimientoCrm,
    /** el proveedor en uso, el último que respondió, las pausas y lo de las últimas 24 h (Conexiones del CRM). */
    @Optional() @Inject(EstadoProveedores) private readonly proveedores?: EstadoProveedores,
  ) {}

  /**
   * Sano = base y Redis responden. Es lo que mira el healthcheck del contenedor.
   * dice también si la ráfaga y el historial están activos (solo con
   * un Redis sin persistencia comprobado); si no lo están, el agente sigue
   * atendiendo con el mensaje suelto, así que no lo marca como caído.
   */
  /**
   * (monitoreo externo): lo mínimo para un vigilante de fuera (UptimeRobot, Healthchecks): base y cola, sin la
   * configuración que sí da `/salud` (proveedor, tokens, saldo, bandejas). Es lo único de `/salud*` que Caddy publica
   * (`ops/compose/prod/borde/Caddyfile`, sitio `agente.`): 200 `{"estado":"ok"}` o 503 `{"estado":"degradado"}`.
   */
  @Get('publica')
  async publica() {
    const base = await this.db.query('SELECT 1').then(() => true).catch(() => false);
    const cola = await this.colas.viva().catch(() => false);
    if (!base || !cola) throw new ServiceUnavailableException({ estado: 'degradado', servicio: 'agente-ia' });
    return { estado: 'ok', servicio: 'agente-ia' };
  }

  @Get()
  async salud() {
    const base = await this.db.query('SELECT 1').then(() => true).catch(() => false);
    const cola = await this.colas.viva();
    const memoriaVolatil = { rafaga: this.rafaga.comprobador.estado, historial: this.historial.comprobador.estado };
    if (!base || !cola) throw new ServiceUnavailableException({ estado: 'degradado', base, cola, memoriaVolatil });
    // Fase T (operación): lo que vale ahora (el entorno con el último bloque del panel del CRM). No cambia «ok».
    const operacion = this.configuracion ? estadoOperacion(process.env, this.configuracion.llm, this.crm?.ultimaOperacion ?? null) : null;
    const vigente = operacion ? { lista: operacion['cadena'] as Proveedor[], modo: operacion['llmModo'] as ModoLista, pesos: (operacion['llmPesos'] as Partial<Record<Proveedor, number>> | null) ?? null } : null;
    const modelo = this.proveedores ? this.proveedores.vista(vigente) : null;
    // 2.14 /: los topes diarios y lo gastado hoy (solo cifras). Sin base, no se dice nada (no cambia «ok»).
    const topes = this.configuracion ? await topesDeHoy(this.db, this.configuracion.llm.tokensDia, this.configuracion.voz.caracteresDia).catch(() => null) : null;
    return { estado: 'ok', servicio: 'agente-ia', memoriaVolatil, ...(modelo ? { modelo } : {}), ...(topes ? { topes } : {}), ...(this.cerebro ? { cerebro: this.cerebro.estado } : {}), ...(operacion ? { operacion } : {}), ...(this.saldo ? { saldo: this.saldo.estado } : {}), ...(this.configuracion ? { tokensDia: topeVisible(this.configuracion.llm.tokensDia), bandejas: estadoBandejas(this.configuracion.bandejas) } : {}), ...(this.configIa ? { configuracionIa: this.configIa.estado } : {}), ...(this.conocimientoCrm ? { conocimientoCrm: this.conocimientoCrm.estado } : {}) };
  }
}

/** 2.14 /: lo que `/salud` dice de los topes diarios (hora del negocio). `null` en el tope = sin tope. */
export interface TopesDeHoy {
  tokensDia: number | null;
  tokensHoy: number;
  /** Porcentaje del tope gastado hoy (entero), o null sin tope. */
  tokensPct: number | null;
  /** 80 % o más: el monitoreo avisa antes de que el modelo se corte. */
  tokensCerca: boolean;
  tokensAlcanzado: boolean;
  vozCaracteresDia: number;
  vozCaracteresHoy: number;
  vozPct: number;
  vozCerca: boolean;
  vozAlcanzado: boolean;
}

export const PCT_CERCA_DEL_TOPE = 80;

/** Lee lo gastado hoy de `consumo_llm` y `consumo_voz` y lo compara con los topes. */
export async function topesDeHoy(db: { query: BaseDatos['query'] }, tokensDia: number, vozCaracteresDia: number): Promise<TopesDeHoy> {
  const r = await db.query<{ tokens: string | null; voz: string | null }>(
    `SELECT (SELECT tokens_entrada + tokens_salida FROM consumo_llm WHERE dia = (now() AT TIME ZONE '${ZONA_HORARIA}')::date)::text AS tokens,
            (SELECT tts_caracteres FROM consumo_voz WHERE dia = (now() AT TIME ZONE '${ZONA_HORARIA}')::date)::text AS voz`,
  );
  const tokensHoy = Number(r.rows[0]?.tokens ?? 0) || 0;
  const vozHoy = Number(r.rows[0]?.voz ?? 0) || 0;
  const conTope = Number.isFinite(tokensDia);
  const tokensPct = conTope ? Math.floor((100 * tokensHoy) / tokensDia) : null;
  const vozPct = vozCaracteresDia > 0 ? Math.floor((100 * vozHoy) / vozCaracteresDia) : 0;
  return {
    tokensDia: conTope ? tokensDia : null,
    tokensHoy,
    tokensPct,
    tokensCerca: tokensPct !== null && tokensPct >= PCT_CERCA_DEL_TOPE,
    tokensAlcanzado: conTope && tokensHoy >= tokensDia,
    vozCaracteresDia,
    vozCaracteresHoy: vozHoy,
    vozPct,
    vozCerca: vozPct >= PCT_CERCA_DEL_TOPE,
    vozAlcanzado: vozHoy >= vozCaracteresDia,
  };
}

function cabecera(peticion: Peticion, nombre: string): string | undefined {
  const valor = peticion.headers?.[nombre];
  return Array.isArray(valor) ? valor[0] : valor;
}
