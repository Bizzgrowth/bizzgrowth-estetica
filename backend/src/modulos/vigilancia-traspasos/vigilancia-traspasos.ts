import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { AdministracionChatwoot, idsTecnicosChatwoot } from '../../integraciones/chatwoot';
import { estadoDelInterruptor, interruptorDelPanelEncendido, modoDelInterruptor } from '../interruptores/estado';
import { LectorChatwoot } from '../../integraciones/lector-chatwoot';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { NotasPrivadasChatwoot } from './notas-privadas';
import {
  ETIQUETA_SIN_RESPUESTA,
  INTERRUPTOR_VIGILANCIA_TRASPASOS,
  VARIABLE_MINUTOS,
  acumularMensajes,
  decidir,
  hayQueVigilar,
  minutosDe,
  type Seguimiento,
  seguimientoNuevo,
  textoAviso,
} from './regla-traspasos';

/** Cada cuánto se mira (el encargo: cada minuto). */
export const CADA_MS = 60_000;
/** Avisos por vuelta, como máximo: al encender, los traspasos viejos sin respuesta salen en tandas y no de golpe. */
export const AVISOS_POR_VUELTA = 20;
/** Intentos de cada escritura que falla (nota, etiqueta) antes de rendirse con un aviso en el registro. Nunca en bucle. */
export const INTENTOS_MAXIMOS = 5;
/** Quitar la etiqueta es asíncrono en Chatwoot: no se reenvía antes de este tiempo. */
export const REENVIO_MS = 5 * 60_000;
/** Cada cuánto se rehace la lista de usuarios técnicos. */
export const TECNICOS_CADA_MS = 10 * 60_000;

/** Lo que se usa del sincronizador: la foto de las conversaciones de `CHATWOOT_BANDEJAS_CRM`. */
export type PuertoConversaciones = Pick<SincronizadorChatwoot, 'estado' | 'todas'>;
/** Lo que se usa del lector: los mensajes posteriores a un id y el dueño de un token. */
export type PuertoMensajes = Pick<LectorChatwoot, 'mensajesDespuesDe' | 'idDelToken'>;
/** Lo que se usa de la administración: poner y quitar etiquetas sin tocar las demás, la prioridad y la marca de cuentas técnicas. */
export type PuertoEtiquetas = Pick<AdministracionChatwoot, 'configurada' | 'cambiarEtiquetas' | 'cambiarPrioridad' | 'agentes'>;
export type PuertoNotas = Pick<NotasPrivadasChatwoot, 'notaPrivada'>;
export type PuertoAuditoria = Pick<Auditor, 'registrar'>;

export interface ResultadoVigilancia {
  estado: 'apagado' | 'sin_chatwoot' | 'sin_lectura' | 'hecha' | 'en_curso';
  vigiladas: number;
  avisos: number;
  quitadas: number;
  fallidas: number;
}

interface Escritura {
  traspasoId: number;
  intentos: number;
  en: number;
}

/**
 * Vigilancia de traspasos (; F-07 de REV-AG: en #336 y #327 la IA
 * pasó a personas y nadie respondió nunca; del
 * «Avisar a supervisión»).
 *
 * Cada {@link CADA_MS}, en la API (donde corre el sincronizador, como
 * `EtiquetasTemperatura` y `EjecutorAccionesPipeline`), mira las
 * conversaciones de las bandejas que lee el CRM y, a cada traspaso de la IA
 * que lleva más de `CRM_VIGILANCIA_TRASPASOS_MINUTOS` (15) sin una respuesta
 * de una persona, le deja UNA vez: una nota privada, la etiqueta
 * `sin-respuesta` (solo la añade) y una entrada de auditoría. Cuando una
 * persona responde, quita la etiqueta. El cliente no recibe nada: no hay
 * ningún camino a un mensaje público (`NotasPrivadasChatwoot`).
 *
 * Prioridad (R-15 y plan 5.1 del informe del negocio, «alerta prioritaria»;
 * ): cuando se pone `sin-respuesta`, se pone también la prioridad
 * `urgent` de Chatwoot, y cuando se quita porque respondió una persona, se
 * quita (`null`), una vez por traspaso en este proceso. Va atada a la etiqueta,
 * que es la que dice cuándo quitarla: si pedir la etiqueta falla, tampoco se pide la
 * prioridad (va con el reintento de la etiqueta). Es de mejor esfuerzo: si
 * falla, queda en el registro, no impide la nota, la etiqueta ni la auditoría,
 * y no se reintenta. El sincronizador no trae la prioridad de cada conversación
 * (`proyectar` de `lector-chatwoot.ts` no copia `priority`): al quitarla no se
 * sabe si una asesora la cambió a mano mientras tanto, y se pisa.
 *
 * La regla está en `regla-traspasos.ts`. Lo que se recuerda en memoria
 * (seguimientos y escrituras) se olvida en cuanto la conversación deja de
 * vigilarse; tras un reinicio se relee de Chatwoot, donde la nota del aviso es
 * la marca de que ya se avisó.
 *
 * La enciende el negocio en Etiquetas › Listas de las asesoras (interruptor
 * `aviso_traspasos`, 195; `CRM_VIGILANCIA_TRASPASOS=apagado` la frena).
 * Apagada (por defecto), no lee ni escribe nada.
 */
@Injectable()
export class VigilanciaTraspasos implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('VigilanciaTraspasos');
  private readonly avisados = new Set<string>();
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResultadoVigilancia> | null = null;
  private readonly seguimientos = new Map<number, Seguimiento>();
  /** Notas que fallaron (para no reintentar para siempre) y las que ya se escribieron en este proceso (antes de verlas al releer). */
  private readonly notas = new Map<number, Escritura & { hecha: boolean; avisoId: number | null }>();
  /** Etiqueta `sin-respuesta` puesta (o que falló al ponerse) por traspaso. */
  private readonly puestas = new Map<number, Escritura & { hecha: boolean }>();
  /** Quitar la etiqueta: cuándo se pidió, cuántas veces y si ya quedó en la auditoría. */
  private readonly quitadas = new Map<number, Escritura & { auditada: boolean }>();
  private tecnicos: { ids: Set<number>; en: number } | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Configuracion) private readonly configuracion: Configuracion,
    @Inject(SincronizadorChatwoot) private readonly conversaciones: PuertoConversaciones,
    @Inject(LectorChatwoot) private readonly lector: PuertoMensajes,
    @Inject(AdministracionChatwoot) private readonly chatwoot: PuertoEtiquetas,
    @Inject(NotasPrivadasChatwoot) private readonly salida: PuertoNotas,
    @Inject(Auditor) private readonly auditor: PuertoAuditoria,
  ) {}

  onModuleInit(): void {
    // El sincronizador no corre en el worker (sincronizador-chatwoot.ts): sin él no hay conversaciones.
    if (this.configuracion.modoProceso === 'worker') return;
    // Sin freno del servidor se programa siempre: el negocio la enciende y la apaga en el CRM y cada vuelta lo mira.
    const modo = modoDelInterruptor('aviso_traspasos');
    if (modo === 'desconocido') this.log.warn(`${INTERRUPTOR_VIGILANCIA_TRASPASOS} solo admite «encendido», «apagado» o «panel»: queda apagado.`);
    if (estadoDelInterruptor('aviso_traspasos').origen === 'freno') return;
    const { minutos, valido } = minutosDe();
    if (!valido) this.log.warn(`${VARIABLE_MINUTOS} no es un entero de 1 a 1440: se usan ${minutos} min.`);
    this.programar();
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  private programar(): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      void this.vigilar().finally(() => this.programar());
    }, CADA_MS);
    this.temporizador.unref?.();
  }

  /** Una vuelta. Nunca dos a la vez y nunca lanza. `ahora` y `entorno`, para las pruebas. */
  vigilar(ahora: number = Date.now(), entorno: NodeJS.ProcessEnv = process.env): Promise<ResultadoVigilancia> {
    if (this.enCurso) return Promise.resolve(nada('en_curso'));
    this.enCurso = this.vuelta(ahora, entorno)
      .catch(error => {
        this.avisar('inesperado', `La vuelta de vigilancia de traspasos falló: ${(error as Error).message}`);
        return { ...nada('hecha'), fallidas: 1 };
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  private async vuelta(ahora: number, entorno: NodeJS.ProcessEnv): Promise<ResultadoVigilancia> {
    if (!interruptorDelPanelEncendido('aviso_traspasos', entorno)) return nada('apagado');
    if (!this.chatwoot.configurada()) {
      this.avisar('sin_chatwoot', 'Chatwoot no está configurado: no se vigilan los traspasos.');
      return nada('sin_chatwoot');
    }
    // Sin una pasada buena del sincronizador no se sabe qué está abierto.
    if (!this.conversaciones.estado().disponible) return nada('sin_lectura');
    this.resuelto('sin_chatwoot');

    const { minutos } = minutosDe(entorno);
    const tecnicos = await this.usuariosTecnicos(ahora, entorno);
    const resultado: ResultadoVigilancia = { ...nada('hecha') };
    const vigiladas = new Set<number>();
    let cuenta: { id: string | null } | null = null;

    for (const c of this.conversaciones.todas()) {
      if (!hayQueVigilar(c)) continue;
      vigiladas.add(c.id);
      resultado.vigiladas += 1;
      try {
        let s = this.seguimientos.get(c.id) ?? seguimientoNuevo();
        // Solo se lee si el sincronizador vio mensajes nuevos (o la lectura anterior quedó a medias).
        if (c.ultimoMensajeId > s.cursor || !s.completo) {
          const { mensajes, completo } = await this.lector.mensajesDespuesDe(c.id, s.cursor);
          s = acumularMensajes(s, mensajes, tecnicos, completo);
          this.seguimientos.set(c.id, s);
          this.resuelto(`conversacion:${c.id}`);
        }
        // La nota que se escribió en este proceso cuenta aunque la lectura aún no la traiga.
        const nota = this.notas.get(c.id);
        const escritaAqui = nota?.hecha === true && nota.traspasoId === s.traspasoId;
        const avisada = s.avisoId !== null || escritaAqui;
        const decision = decidir(c, avisada ? { ...s, avisoId: s.avisoId ?? nota!.avisoId ?? -1 } : s, ahora, minutos);

        if (decision.tipo === 'avisar') {
          if (resultado.avisos + resultado.fallidas >= AVISOS_POR_VUELTA) continue;
          if (nota && nota.traspasoId === s.traspasoId && nota.intentos >= INTENTOS_MAXIMOS) continue;
          cuenta ??= { id: await this.cuentaActiva() };
          if (await this.escribirAviso(c.id, c.bandejaId, s, decision.minutos, ahora, cuenta.id)) resultado.avisos += 1;
          else resultado.fallidas += 1;
        } else if (decision.tipo === 'quitar') {
          cuenta ??= { id: await this.cuentaActiva() };
          const r = await this.quitarEtiqueta(c.id, s, ahora, cuenta.id);
          if (r === 'hecha') resultado.quitadas += 1;
          else if (r === 'fallida') resultado.fallidas += 1;
        }
        // Avisada, sin respuesta y sin la etiqueta: si la etiqueta falló en este proceso, se reintenta (acotado).
        if (avisada && s.respondidaEn === null && !c.etiquetas.includes(ETIQUETA_SIN_RESPUESTA)) {
          const puesta = this.puestas.get(c.id);
          if (!puesta || puesta.traspasoId !== s.traspasoId || (!puesta.hecha && puesta.intentos < INTENTOS_MAXIMOS)) {
            if (!(await this.ponerEtiqueta(c.id, s.traspasoId!, ahora))) resultado.fallidas += 1;
          }
        }
      } catch (error) {
        resultado.fallidas += 1;
        this.avisar(`conversacion:${c.id}`, `No se pudo vigilar la conversación ${c.id}: ${(error as Error).message}`);
      }
    }

    // Regla de olvido: lo que ya no se vigila (resuelta sin la etiqueta, borrada, otra bandeja) no se recuerda.
    for (const mapa of [this.seguimientos, this.notas, this.puestas, this.quitadas] as Map<number, unknown>[]) {
      for (const id of [...mapa.keys()]) if (!vigiladas.has(id)) mapa.delete(id);
    }
    return resultado;
  }

  /** Nota (la marca), etiqueta y auditoría. Devuelve si la nota quedó escrita. */
  private async escribirAviso(conversacionId: number, bandejaId: number, s: Seguimiento, minutos: number, ahora: number, cuentaId: string | null): Promise<boolean> {
    const traspasoId = s.traspasoId!;
    const previa = this.notas.get(conversacionId);
    const intentos = previa && previa.traspasoId === traspasoId ? previa.intentos + 1 : 1;
    let avisoId: number | null;
    try {
      avisoId = await this.salida.notaPrivada(conversacionId, textoAviso(minutos));
    } catch (error) {
      this.notas.set(conversacionId, { traspasoId, intentos, en: ahora, hecha: false, avisoId: null });
      const final = intentos >= INTENTOS_MAXIMOS ? ` Tras ${intentos} intentos no se reintenta más.` : '';
      this.log.warn(`No se pudo dejar el aviso en la conversación ${conversacionId}: ${(error as Error).message}.${final}`);
      return false;
    }
    this.notas.set(conversacionId, { traspasoId, intentos, en: ahora, hecha: true, avisoId });
    await this.ponerEtiqueta(conversacionId, traspasoId, ahora);
    // El id de la conversación, del traspaso y los minutos; nada del cliente.
    this.log.log(`conversación=${conversacionId} traspaso=${traspasoId} sin respuesta desde hace ${minutos} min: aviso a supervisión.`);
    await this.auditar(cuentaId, 'traspaso_sin_respuesta', {
      chatwootConversacionId: conversacionId,
      bandejaId,
      traspasoMensajeId: traspasoId,
      avisoMensajeId: avisoId,
      minutos,
    });
    return true;
  }

  /** Solo añade `sin-respuesta`: las demás etiquetas no se tocan. Si se pudo pedir, también `urgent`. */
  private async ponerEtiqueta(conversacionId: number, traspasoId: number, ahora: number): Promise<boolean> {
    const previa = this.puestas.get(conversacionId);
    const intentos = previa && previa.traspasoId === traspasoId ? previa.intentos + 1 : 1;
    try {
      await this.chatwoot.cambiarEtiquetas(conversacionId, [], [ETIQUETA_SIN_RESPUESTA]);
      this.puestas.set(conversacionId, { traspasoId, intentos, en: ahora, hecha: true });
    } catch (error) {
      this.puestas.set(conversacionId, { traspasoId, intentos, en: ahora, hecha: false });
      this.log.warn(`No se pudo poner «${ETIQUETA_SIN_RESPUESTA}» en la conversación ${conversacionId} (intento ${intentos} de ${INTENTOS_MAXIMOS}): ${(error as Error).message}`);
      return false;
    }
    // Con la etiqueta pedida, la alerta prioritaria (mejor esfuerzo: no cambia lo que devuelve).
    await this.cambiarPrioridad(conversacionId, 'urgent');
    return true;
  }

  /** Prioridad de Chatwoot, de mejor esfuerzo: un fallo queda en el registro y no se reintenta. Nunca lanza. */
  private async cambiarPrioridad(conversacionId: number, prioridad: 'urgent' | null): Promise<void> {
    try {
      await this.chatwoot.cambiarPrioridad(conversacionId, prioridad);
    } catch (error) {
      const que = prioridad === null ? 'quitar la prioridad de' : `poner la prioridad «${prioridad}» en`;
      this.log.warn(`No se pudo ${que} la conversación ${conversacionId} (no se reintenta; la etiqueta y la nota siguen): ${(error as Error).message}`);
    }
  }

  /** Una persona respondió: se quita `sin-respuesta` (sin tocar las demás). No se reenvía antes de {@link REENVIO_MS}. */
  private async quitarEtiqueta(conversacionId: number, s: Seguimiento, ahora: number, cuentaId: string | null): Promise<'hecha' | 'pendiente' | 'fallida'> {
    const traspasoId = s.traspasoId!;
    const previa = this.quitadas.get(conversacionId);
    const mismo = previa && previa.traspasoId === traspasoId;
    if (mismo && (ahora - previa.en < REENVIO_MS || previa.intentos >= INTENTOS_MAXIMOS)) return 'pendiente';
    const intentos = mismo ? previa.intentos + 1 : 1;
    const auditada = mismo ? previa.auditada : false;
    this.quitadas.set(conversacionId, { traspasoId, intentos, en: ahora, auditada });
    try {
      await this.chatwoot.cambiarEtiquetas(conversacionId, [ETIQUETA_SIN_RESPUESTA], []);
    } catch (error) {
      const final = intentos >= INTENTOS_MAXIMOS ? ` Tras ${intentos} intentos no se reintenta más.` : '';
      this.log.warn(`No se pudo quitar «${ETIQUETA_SIN_RESPUESTA}» de la conversación ${conversacionId}: ${(error as Error).message}.${final}`);
      return 'fallida';
    }
    // La primera vez que se quita la etiqueta de este traspaso: la prioridad y la auditoría. Un reenvío no las repite
    // (no pisa una prioridad que una asesora ponga después de responder).
    if (!auditada) {
      this.quitadas.set(conversacionId, { traspasoId, intentos, en: ahora, auditada: true });
      await this.cambiarPrioridad(conversacionId, null);
      this.log.log(`conversación=${conversacionId} traspaso=${traspasoId} respondida por una persona: se quita «${ETIQUETA_SIN_RESPUESTA}».`);
      await this.auditar(cuentaId, 'traspaso_sin_respuesta_atendido', {
        chatwootConversacionId: conversacionId,
        traspasoMensajeId: traspasoId,
        respondidaTrasMinutos: s.traspasoEn !== null && s.respondidaEn !== null ? Math.max(0, Math.floor((s.respondidaEn - s.traspasoEn) / 60_000)) : null,
      });
    }
    return 'hecha';
  }

  private async auditar(cuentaId: string | null, accion: string, despues: Record<string, unknown>): Promise<void> {
    try {
      await this.auditor.registrar({ cuentaId, actorId: null, accion, recurso: 'conversacion_chatwoot', recursoId: null, despues, solicitudId: randomUUID() });
    } catch (error) {
      // La nota ya está en Chatwoot: no se repite por un fallo de la auditoría.
      this.log.warn(`No se pudo registrar ${accion} en la auditoría: ${(error as Error).message}`);
    }
  }

  private async cuentaActiva(): Promise<string | null> {
    const cuenta = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    return cuenta.rows[0]?.id ?? null;
  }

  /**
   * Usuarios de Chatwoot que no son personas: `CHATWOOT_USUARIOS_TECNICOS`, el
   * dueño de `CHATWOOT_TOKEN_ENVIO` (la misma regla del sincronizador) y las
   * cuentas técnicas que marca `AdministracionChatwoot.agentes()` (correo
   * `.invalid`). Si Chatwoot no responde, se sigue con lo que haya.
   */
  private async usuariosTecnicos(ahora: number, entorno: NodeJS.ProcessEnv): Promise<ReadonlySet<number>> {
    if (this.tecnicos && ahora - this.tecnicos.en < TECNICOS_CADA_MS) return this.tecnicos.ids;
    const ids = idsTecnicosChatwoot(entorno);
    for (const id of this.tecnicos?.ids ?? []) ids.add(id);
    const tokenEnvio = (entorno.CHATWOOT_TOKEN_ENVIO ?? '').trim();
    if (tokenEnvio) {
      const id = await this.lector.idDelToken(tokenEnvio).catch(() => null);
      if (id !== null) ids.add(id);
    }
    try {
      for (const a of await this.chatwoot.agentes()) if (a.tecnico) ids.add(a.id);
      this.resuelto('agentes');
    } catch (error) {
      this.avisar('agentes', `No se pudo leer la lista de agentes de Chatwoot (se sigue con CHATWOOT_USUARIOS_TECNICOS): ${(error as Error).message}`);
    }
    this.tecnicos = { ids, en: ahora };
    return ids;
  }

  private avisar(clave: string, mensaje: string): void {
    if (this.avisados.has(clave)) return;
    this.avisados.add(clave);
    this.log.warn(mensaje);
  }

  private resuelto(clave: string): void {
    this.avisados.delete(clave);
  }
}

function nada(estado: ResultadoVigilancia['estado']): ResultadoVigilancia {
  return { estado, vigiladas: 0, avisos: 0, quitadas: 0, fallidas: 0 };
}
