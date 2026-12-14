import { ZONA_HORARIA } from '../zona';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { BaseDatos } from '../nucleo/base-datos';
import { Colas } from '../nucleo/colas';
import { CasosTurno, VENTANA_WHATSAPP_MS } from './casos-turno';
import { ETIQUETA_IA_APAGADA } from './decidir';
import { trabajoDeRetoma } from './evento';
import { leerMensajesChatwoot, type MensajeHistorial } from './historial-chatwoot';
import { PUERTO_CHATWOOT, type PuertoChatwoot } from './puertos';
import { conPuntoFinal } from '../motor/agenda-tiempo';
import { Configuracion } from '../nucleo/configuracion';
import { bandejaPermitida, contarDescarte } from './bandejas-agente';
import { NOMBRE_RED, redDeCanalChatwoot, type RedSocial } from '../comun/contratos';

/**
 * «La IA continúa» («agreguen ese mismo botón aquí», el «Que siga la IA» de una instalación real).
 *
 * Una persona del equipo pulsa el botón en la caja de respuesta de Chatwoot (`frontend-crm/public/chatwoot/botones-ia.js`);
 * el CRM comprueba su sesión de Chatwoot y que puede ver esa conversación, y llama aquí con el token de servicio
 * (`POST /interno/ia-continua`, `http/ia-continua.ts`). Aquí, con el token del bot:
 *
 *  1. quita la etiqueta `ia-apagada` si la tiene (antes de cambiar el estado: así el aviso `conversation_status_changed`
 *     de «Que siga la IA» llega ya sin ella);
 *  2. si no está en `pending`, la pasa a `pending` (vuelve al bot) y lo relee; si no quedó así, se detiene sin encolar;
 *     la asignación NO se toca (como una instalación real): la persona que la tenía la recibe otra vez si la IA la vuelve a pasar;
 *  3. la base del agente la da por devuelta al bot (`devolverAlBot`, sin mover la hora de la ráfaga);
 *  4. mira el último mensaje visible (sin notas privadas, actividad ni salientes que WhatsApp rechazó): si es de la
 *     cliente, con texto, dentro de la ventana de 24 h y nadie lo está respondiendo ya, encola EL MISMO turno que
 *     «Que siga la IA» (`trabajoDeRetoma`, llave `turno--<id>`): pasa por todas las reglas de un turno (menores, salud,
 *     embarazo, horario de la IA, corte, consentimiento, verificador, relectura antes de enviar). Si no, solo la
 *     reactiva;
 *  5. deja una nota privada con quién lo pulsó, cuándo y qué pasó (la traza en Chatwoot; el CRM deja además la suya
 *     en la auditoría).
 *
 * Idempotencia: el navegador desactiva el botón mientras trabaja; aquí, un candado por conversación de
 * CANDADO_IA_CONTINUA_MS (un segundo clic, aunque sea de otra persona, no escribe otra nota ni encola nada); y la llave
 * del turno, que es la del mensaje: el mismo mensaje nunca se retoma dos veces (ni por el botón ni por la vuelta al bot).
 */

/** lo que se le dice a quien pulsa «La IA continúa» en una conversación de una bandeja que la IA no atiende. */
export const MENSAJE_BANDEJA_SIN_IA = 'Esta línea la atienden solo personas: la IA no la retoma.';

/** Lo que pasó al pulsar. */
export type ResultadoIaContinua =
  /** La IA atiende ya el último mensaje del cliente (se encoló el turno). */
  | 'respondera'
  /** Lo último visible no es del cliente (o no hay nada): solo se reactiva. */
  | 'sin_pendientes'
  /** Lo último del cliente es un adjunto sin texto: la IA no lo retoma (como «Que siga la IA»). */
  | 'sin_texto'
  /** Más de 24 h desde su último mensaje: WhatsApp no deja escribirle sin plantilla. */
  | 'ventana_cerrada'
  /** Ese mensaje ya tiene su turno en curso o respondido: no se pide otro. */
  | 'en_curso'
  /** Ese mensaje ya se retomó antes: no se repite (nunca dos respuestas al mismo mensaje). */
  | 'ya_retomado'
  /** Se pulsó hace un momento (candado): no se hizo nada. */
  | 'repetido';

export interface RespuestaIaContinua {
  conversacion: string;
  resultado: ResultadoIaContinua;
  /** Lo que se le dice a quien pulsó (y lo que queda en la nota). */
  mensaje: string;
}

/** Quién pulsó, según Chatwoot (lo comprueba el CRM contra `/api/v1/profile`, nunca del navegador). */
export interface QuienPulsa {
  chatwootUsuarioId: number;
  nombre: string;
}

/** Un segundo clic dentro de este tiempo no hace nada (ESTIMACIÓN: lo que tarda el botón en volver a leer el estado). */
export const CANDADO_IA_CONTINUA_MS = 20_000;
/** Mensajes que se leen hacia atrás para hallar el último visible. */
const TOPE_MENSAJES = 40;
const PLAZO_LECTURA_MS = 4_000;
/** Estados del turno del mensaje que dicen que ya lo está respondiendo (o lo respondió) la IA: no se pide otro. */
export const ESTADOS_EN_CURSO: ReadonlySet<string> = new Set(['esperando', 'decidido', 'redactando', 'enviando', 'enviado', 'incierto']);
/** U-2: un turno de retoma que aún trabaja (no uno ya enviado o incierto, que es «ya retomado»). */
const RETOMA_TRABAJANDO: ReadonlySet<string> = new Set(['esperando', 'decidido', 'redactando', 'enviando']);

export const TEXTOS_IA_CONTINUA: Readonly<Record<ResultadoIaContinua, string>> = {
  respondera: 'La IA atiende ya el último mensaje del cliente, con sus reglas de siempre (si le toca a una persona, la pasa).',
  sin_pendientes: 'No hay mensajes del cliente sin responder: la IA queda encendida y contestará cuando escriba.',
  sin_texto: 'Lo último del cliente es un adjunto sin texto (foto, audio o documento): la IA no lo responde; queda encendida para lo que escriba.',
  ventana_cerrada: 'Pasaron más de 24 h desde el último mensaje del cliente (ventana de WhatsApp cerrada): la IA no le escribe. Para retomarla, una plantilla aprobada.',
  en_curso: 'La IA ya está respondiendo (o respondió) ese mensaje: no se pide otra respuesta.',
  ya_retomado: 'La IA ya retomó ese mensaje antes; no se repite para no responder dos veces. Respóndelo tú; la IA queda encendida para lo que escriba.',
  repetido: 'Ya se pidió hace un momento: no se hace nada más.',
};

/** Lo que dice el último mensaje visible de la conversación. Pura. */
export interface DecisionIaContinua {
  resultado: Exclude<ResultadoIaContinua, 'repetido'>;
  /** El mensaje del cliente que se retoma (solo con `respondera`). */
  mensaje: MensajeHistorial | null;
}

/** El último mensaje visible para el cliente: entrante, saliente o plantilla, sin notas privadas ni salientes rechazados. */
export function ultimoVisible(mensajes: readonly MensajeHistorial[]): MensajeHistorial | null {
  let ultimo: MensajeHistorial | null = null;
  for (const m of mensajes) {
    if (m.privado || m.estado === 'failed' || (m.tipo !== 0 && m.tipo !== 1 && m.tipo !== 3)) continue;
    if (!ultimo || m.creadoEnMs > ultimo.creadoEnMs || (m.creadoEnMs === ultimo.creadoEnMs && m.id > ultimo.id)) ultimo = m;
  }
  return ultimo;
}

/**
 * ¿Qué hace el botón con lo último de la conversación? `turnos`: el estado del turno del mensaje (`propio`, llave
 * `<id>`) y del que lo retoma (`retoma`, llave `-<id>`), si existen. Pura.
 */
export function decidirIaContinua(
  mensajes: readonly MensajeHistorial[],
  turnos: { propio: string | null; retoma: string | null },
  ahoraMs: number,
): DecisionIaContinua {
  const ultimo = ultimoVisible(mensajes);
  if (!ultimo || ultimo.tipo !== 0) return { resultado: 'sin_pendientes', mensaje: null };
  if (!ultimo.texto.trim()) return { resultado: 'sin_texto', mensaje: null };
  if (ahoraMs - ultimo.creadoEnMs > VENTANA_WHATSAPP_MS) return { resultado: 'ventana_cerrada', mensaje: null };
  // U-2: un turno que lo retoma y sigue en curso (p. ej., el webhook «Que siga la IA») no es «ya retomado»: la IA está respondiendo.
  if (turnos.retoma !== null) return { resultado: RETOMA_TRABAJANDO.has(turnos.retoma) ? 'en_curso' : 'ya_retomado', mensaje: null };
  if (turnos.propio !== null && ESTADOS_EN_CURSO.has(turnos.propio)) return { resultado: 'en_curso', mensaje: null };
  return { resultado: 'respondera', mensaje: ultimo };
}

/**
 * Lo que se le dice a quien pulsó.: en Instagram y Facebook no hay plantillas; con la ventana cerrada, que le
 * responda una persona. En WhatsApp (sin red), el texto de siempre. Pura.
 */
export function textoIaContinua(resultado: ResultadoIaContinua, red: RedSocial | null = null): string {
  if (resultado === 'ventana_cerrada' && red) {
    return `Pasaron más de 24 horas desde el último mensaje de la persona por ${NOMBRE_RED[red]}: Meta no deja que la IA le escriba. Si hace falta, que le responda una persona del equipo.`;
  }
  return TEXTOS_IA_CONTINUA[resultado];
}

/** La nota privada: quién, cuándo (hora del negocio) y qué pasó. Sin datos del cliente. */
export function notaIaContinua(quien: QuienPulsa, ahora: Date, resultado: ResultadoIaContinua, red: RedSocial | null = null): string {
  const cuando = new Intl.DateTimeFormat('es-CO', { timeZone: ZONA_HORARIA, dateStyle: 'medium', timeStyle: 'short' }).format(ahora);
  return `La IA continúa (botón «La IA continúa»): lo pulsó ${quien.nombre} (usuario ${quien.chatwootUsuarioId} de Chatwoot) el ${conPuntoFinal(cuando)} ${textoIaContinua(resultado, red)}`;
}

type Objeto = Record<string, unknown>;
const objeto = (v: unknown): Objeto | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Objeto) : null);

/** Lo que se usa de `conversations#show`. Lanza si no trae el estado (no se puede decidir con ella). */
export function leerConversacionParaContinuar(cuerpo: unknown) {
  const c = objeto(cuerpo);
  const estado = typeof c?.['status'] === 'string' ? (c['status'] as string) : null;
  if (!c || !estado) throw new Error('Chatwoot no devolvió el estado de la conversación.');
  const etiquetas = Array.isArray(c['labels']) ? c['labels'].filter((e): e is string => typeof e === 'string') : [];
  const meta = (objeto(c['meta']) ?? {}) as Parameters<typeof trabajoDeRetoma>[0]['meta'];
  // Sin token de lectura: lo poco que trae `show` (el último mensaje y el último que no es actividad).
  const recientes = leerMensajesChatwoot({ payload: [...(Array.isArray(c['messages']) ? c['messages'] : []), c['last_non_activity_message']].filter(Boolean) });
  // el `channel_type` de la bandeja (en la raíz o en `meta.channel`, según la vista de Chatwoot), si viene.
  const canal = c['channel'] ?? objeto(c['meta'])?.['channel'] ?? null;
  return { estado, etiquetas, inboxId: c['inbox_id'], meta, recientes, canal };
}

/** Solo lo que se usa de la base del agente: la devolución al bot. */
export type DevolverAlBot = Pick<CasosTurno, 'devolverAlBot'> & Partial<Pick<CasosTurno, 'esperaDeRetomaMs'>>;

@Injectable()
export class IaContinua {
  private readonly log = new Logger('IaContinua');
  private readonly candados = new Map<string, number>();

  constructor(
    @Inject(PUERTO_CHATWOOT) private readonly chatwoot: PuertoChatwoot,
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Colas) private readonly colas: Pick<Colas, 'encolar'>,
    @Inject(CasosTurno) private readonly turnos: DevolverAlBot,
    /** las bandejas del agente (`AGENTE_BANDEJAS`). Opcional para las pruebas: sin ella, todas. */
    @Optional() @Inject(Configuracion) private readonly configuracion?: Pick<Configuracion, 'bandejas'> | null,
  ) {}

  /** El reloj (las pruebas lo fijan). */
  ahoraMs: () => number = () => Date.now();

  async continuar(conversacion: string, quien: QuienPulsa): Promise<RespuestaIaContinua> {
    const { conversacionCruda, pasarAPendiente, quitarEtiqueta } = this.chatwoot;
    if (!conversacionCruda || !pasarAPendiente || !quitarEtiqueta) throw new Error('Este agente no tiene lo necesario para «La IA continúa».');
    const ahora = this.ahoraMs();
    for (const [clave, hasta] of this.candados) if (hasta <= ahora) this.candados.delete(clave);
    if ((this.candados.get(conversacion) ?? 0) > ahora) return { conversacion, resultado: 'repetido', mensaje: TEXTOS_IA_CONTINUA.repetido };
    this.candados.set(conversacion, ahora + CANDADO_IA_CONTINUA_MS);
    try {
      return await this.hacer(conversacion, quien);
    } catch (error) {
      // Si falló, se puede volver a pulsar enseguida.
      this.candados.delete(conversacion);
      throw error;
    }
  }

  private async hacer(conversacion: string, quien: QuienPulsa): Promise<RespuestaIaContinua> {
    const cw = this.chatwoot as Required<PuertoChatwoot>;
    const antes = leerConversacionParaContinuar(await cw.conversacionCruda(conversacion));
    // fuera de AGENTE_BANDEJAS (p. ej. una línea por QR) no se toca nada: ni etiqueta, ni estado, ni nota.
    const bandeja = Number(antes.inboxId);
    if (!bandejaPermitida(this.configuracion?.bandejas, Number.isSafeInteger(bandeja) && bandeja > 0 ? bandeja : null)) {
      this.log.warn(contarDescarte(Number.isSafeInteger(bandeja) && bandeja > 0 ? bandeja : null, 'ia_continua', conversacion));
      throw new Error(MENSAJE_BANDEJA_SIN_IA);
    }
    // 1. Primero la etiqueta: el aviso del cambio de estado (y su «Que siga la IA») llega ya sin ella.
    if (antes.etiquetas.some((e) => e.trim().toLowerCase() === ETIQUETA_IA_APAGADA)) await cw.quitarEtiqueta(conversacion, ETIQUETA_IA_APAGADA);
    // 2. Vuelve al bot, medido.
    let datos = antes;
    if (antes.estado !== 'pending') {
      await cw.pasarAPendiente(conversacion);
      datos = leerConversacionParaContinuar(await cw.conversacionCruda(conversacion));
      if (datos.estado !== 'pending') throw new Error(`Chatwoot dejó la conversación en «${datos.estado}», no en «pending»: la IA no la retoma.`);
    }
    // 3. La base del agente: del bot otra vez (sin mover la hora de la ráfaga).
    await this.turnos.devolverAlBot(conversacion, false);
    // 4. Lo último visible. Sin token de lectura (o si falla), lo que trae `show`.
    const ahora = this.ahoraMs();
    let mensajes: MensajeHistorial[] | null = null;
    try {
      mensajes = await cw.leerMensajes(conversacion, { ultimoConocido: null, desdeMs: ahora - VENTANA_WHATSAPP_MS * 7, tope: TOPE_MENSAJES, plazoMs: PLAZO_LECTURA_MS });
    } catch (error) {
      this.log.warn(`«La IA continúa» en ${conversacion}: sin la lista de mensajes (${String(error).slice(0, 160)}); se usa lo de la conversación.`);
    }
    const lista = mensajes ?? datos.recientes;
    const candidato = ultimoVisible(lista);
    const turnos = candidato && candidato.tipo === 0 ? await this.turnosDe(candidato.id) : { propio: null, retoma: null };
    const decision = decidirIaContinua(lista, turnos, ahora);
    if (decision.resultado === 'respondera' && decision.mensaje) {
      const trabajo = trabajoDeRetoma({
        conversacionId: conversacion,
        mensaje: { id: decision.mensaje.id, texto: decision.mensaje.texto.trim(), creadoEn: new Date(decision.mensaje.creadoEnMs).toISOString() },
        inboxId: datos.inboxId,
        meta: datos.meta,
        iaApagada: false,
        ...(datos.canal ? { canal: datos.canal } : {}),
      });
      // con la espera de la ráfaga de un turno normal (lo que se escriba justo en el cambio entra junto).
      const espera = this.turnos.esperaDeRetomaMs?.() ?? 0;
      await (espera > 0
        ? this.colas.encolar('turno', trabajo as unknown as Record<string, unknown>, `turno-${trabajo.mensajeId}`, espera)
        : this.colas.encolar('turno', trabajo as unknown as Record<string, unknown>, `turno-${trabajo.mensajeId}`));
    }
    // 5. La traza en Chatwoot. Si la nota falla, lo hecho se queda (el CRM también lo audita).
    const red = redDeCanalChatwoot(datos.canal);
    await cw.nota(conversacion, notaIaContinua(quien, new Date(ahora), decision.resultado, red)).catch((error: unknown) => {
      this.log.warn(`«La IA continúa» en ${conversacion}: no se pudo dejar la nota (${String(error).slice(0, 160)}).`);
    });
    this.log.log(`«La IA continúa» en ${conversacion} por el usuario ${quien.chatwootUsuarioId} de Chatwoot: ${decision.resultado}${antes.estado !== 'pending' ? ` (estaba en ${antes.estado})` : ''}.`);
    return { conversacion, resultado: decision.resultado, mensaje: textoIaContinua(decision.resultado, red) };
  }

  /** El estado del turno del mensaje (`<id>`) y del que lo retoma (`-<id>`), si existen. */
  private async turnosDe(id: number): Promise<{ propio: string | null; retoma: string | null }> {
    const filas = await this.db.query<{ chatwoot_mensaje_id: string | number; estado: string }>(
      `SELECT chatwoot_mensaje_id, estado FROM turnos WHERE chatwoot_mensaje_id IN ($1::bigint, $2::bigint)`,
      [String(id), String(-id)],
    );
    const de = (llave: number) => filas.rows.find((f) => Number(f.chatwoot_mensaje_id) === llave)?.estado ?? null;
    return { propio: de(id), retoma: de(-id) };
  }
}
