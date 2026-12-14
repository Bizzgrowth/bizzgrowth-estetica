import { sqlLeadActivo } from './lead-activo';
import { randomUUID } from 'crypto';
import { Body, Controller, Get, Header, Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit, Optional, Post, Req } from '@nestjs/common';
import type { FrenoEtiquetasVista } from '../../comun/contratos';
import { Permiso } from '../../nucleo/decoradores';
import { AdministracionChatwoot } from '../../integraciones/chatwoot';
import { estadoDelInterruptor, interruptorDelPanelEncendido, modoDelInterruptor, parametroNegocio } from '../interruptores/estado';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorValidacion } from '../../nucleo/errores-http';
import { conversacionPorLead, indiceConversacionesLead } from './conversaciones-del-lead';
import { SincronizadorChatwoot } from './sincronizador-chatwoot';

/**
 * La temperatura del lead como etiqueta de la conversación de Chatwoot (
 * opción por defecto 2 de): la asesora ve en la bandeja si
 * el lead está frío, tibio o caliente sin abrir el CRM.
 *
 * **Por qué una reconciliación y no un evento.** Nada avisa cuando cambia
 * `lead_scores.nivel`: lo escriben el recálculo automático, el botón de
 * recalcular, la reclasificación a mano y el cambio de umbrales
 * (`scoring/casos-scoring.ts`), cada uno por su lado. Cada
 * {@link CADA_MS} se compara el nivel de cada lead con las etiquetas de su
 * conversación que ya trae el sincronizador en memoria, y solo se llama a
 * Chatwoot donde no coinciden. Una vuelta sin cambios no hace ninguna llamada.
 *
 * **Qué conversación.** La más reciente del lead (por última actividad) entre
 * las que lee el sincronizador (`CHATWOOT_BANDEJAS_CRM`), cruzada por el
 * atributo `ficha_crm` o por el teléfono (la misma regla que
 * `casos-conversaciones.ts`). Las anteriores no se reescriben: son historia.
 *
 * **Cómo (A14).** Con `AdministracionChatwoot.cambiarEtiquetas`: quitar
 * las otras dos temperaturas y poner la del nivel, dentro del candado por
 * conversación que comparte toda la plataforma. Así una etiqueta que otro
 * escritor ponga a la vez (`agendar-asesoria` del agente, una regla del
 * pipeline) no se borra. La vuelta siguiente lo ve en la foto del
 * sincronizador. Mientras no lo vea, no se
 * reenvía durante {@link REENVIO_MS}; pasado ese tiempo se reenvía una vez
 * por vuelta y se avisa una vez. Nunca en bucle.
 *
 * Corre donde corre el sincronizador (la API; no el worker). La enciende la
 * negocio en Leads › Reglas de temperatura (interruptor `etiquetas_temperatura`,
 * 195); `CRM_ETIQUETAS_TEMPERATURA=apagado` en el servidor la frena siempre.
 *
 * **Al instante, un lead.** Tras mover la temperatura
 * desde la Ficha CRM de Chatwoot, {@link EtiquetasTemperatura.reconciliarLead}
 * hace la misma vuelta acotada a ese lead, sin esperar {@link CADA_MS}: mismo
 * interruptor, misma regla de conversación y mismo registro de deltas
 * enviados, así que la vuelta periódica siguiente no lo reenvía. No pisa una
 * vuelta en curso ni olvida los deltas de los demás leads.
 *
 * **Sin vaivén.** la apagó porque llenaba
 * las conversaciones de «agregó tibio / eliminó a caliente…». Medido en la
 * copia de esos 473 mensajes: las conversaciones cambiaban TODAS en el mismo
 * minuto (14:10, 16:27, 17:47 UTC, horas de despliegue de la api) y
 * volvían 5 min después (el intervalo del recálculo automático). Tras un
 * reinicio, la primera pasada del sincronizador lee los mensajes a medias
 * (`mensajesCompletos = false`), el recálculo puntúa con menos señales y la
 * pasada siguiente lo devuelve. Además, si dos leads caían en la misma
 * conversación, ganaba el primero que devolvía la base, sin orden fijo. Ahora:
 *  - la vuelta periódica solo escribe un nivel que lleva {@link ESTABLE_MS}
 *    sin cambiar para esa conversación (lo cuenta en memoria: tras un
 *    reinicio, nada se escribe hasta que pasa ese tiempo);
 *  - no escribe en una conversación cuyos mensajes no se han leído completos;
 *  - si dos leads caen en la misma conversación, gana el que la tiene por la
 *    ficha del CRM (`ficha_crm`) frente al que llega por teléfono, y entre
 *    iguales el de id menor: siempre el mismo;
 *  - como mucho {@link MAX_ESCRITURAS_POR_VUELTA} escrituras por vuelta (al
 *    encenderla hay unos 3.000 leads activos): el resto, en las siguientes.
 * La de un lead (la ficha) no espera: la puso una persona a propósito.
 *
 * **A mano, sin esperar.** Una temperatura puesta a mano (la ficha o la etiqueta de Chatwoot, o el
 * tablero del CRM: `lead_scores.nivel_fijado`) tampoco espera {@link ESTABLE_MS} en la vuelta periódica: no viene del
 * recálculo, así que no tiene vaivén. Si una asesora pone `caliente` en una conversación que tenía `tibio`, el CRM la
 * fija (`TemperaturaDesdeEtiquetas`) y la vuelta siguiente quita `tibio`. {@link esPropio} le dice al receptor del
 * webhook qué etiquetas acaba de poner el propio CRM, para no tomarlas por una decisión de una persona.
 *
 * **Freno (adenda).** El a las 04:55 un recálculo con la foto de Chatwoot a medio leer dejó
 * fríos 4.282 de 4.283 leads; con esta vuelta encendida, eso habría re-etiquetado miles de conversaciones en una hora.
 * Ahora, si en una vuelta habría que cambiar la etiqueta de más de {@link FRENO_MAXIMO_POR_DEFECTO} conversaciones, o de
 * más del {@link FRENO_PORCENTAJE_POR_DEFECTO} % de las que tienen lead (desde {@link FRENO_MINIMO_PARA_PORCENTAJE}
 * cambios), NO se aplica ninguna de las que vienen del recálculo: se avisa una vez en el registro y en la auditoría, y
 * Supervisión lo muestra hasta que alguien con el permiso de Supervisión lo confirma ({@link EtiquetasTemperatura.confirmarFreno}).
 * Confirmado, se aplica al ritmo de siempre (como mucho {@link MAX_ESCRITURAS_POR_VUELTA} por vuelta). La confirmación
 * vale para esa ola (lo que se vio más {@link FRENO_MARGEN}) y como mucho {@link FRENO_CONFIRMACION_MS}; si crece, frena
 * otra vez. Lo puesto a mano y la ficha de un lead no frenan. Los límites los ajusta el negocio junto al interruptor
 * (sin valor guardado, `CRM_ETIQUETAS_TEMPERATURA_FRENO_MAXIMO` y `…_FRENO_PORCENTAJE`; 0 = sin ese límite). La
 * confirmación vive en memoria: tras un reinicio, el freno vuelve a mirar (lo seguro).
 */

export const INTERRUPTOR_ETIQUETAS_TEMPERATURA = 'CRM_ETIQUETAS_TEMPERATURA';

/**
 * Etiqueta de Chatwoot de cada nivel. Son los mismos códigos de
 * `lead_scores.nivel`; las crea con su color
 * `configurar-chatwoot.sh` (frente E23).
 */
export const ETIQUETA_DE_NIVEL = { frio: 'frio', tibio: 'tibio', caliente: 'caliente' } as const;
export type NivelTemperatura = keyof typeof ETIQUETA_DE_NIVEL;
const TEMPERATURAS: ReadonlySet<string> = new Set(Object.values(ETIQUETA_DE_NIVEL));

/** Cada cuánto se reconcilia. Un nivel cambia como mucho cada 5 min (recálculo automático). */
export const CADA_MS = 60_000;

/** Sin ver aplicado un delta enviado, cuánto se espera antes de reenviarlo (el trabajo de Chatwoot es asíncrono). */
export const REENVIO_MS = 5 * 60_000;

/**
 * cuánto tiene que durar el mismo nivel de una conversación antes de escribirlo. Tres veces el intervalo del
 * recálculo automático (5 min): un vaivén de un recálculo con datos a medias nunca llega a Chatwoot.
 */
export const ESTABLE_MS = 15 * 60_000;

/** tope de escrituras por vuelta (una por minuto): 60 por minuto, así ~3.000 leads se ponen al día en una hora. */
export const MAX_ESCRITURAS_POR_VUELTA = 60;

/** El delta de un nivel: quitar las otras dos temperaturas y poner la suya. Las demás etiquetas no se nombran. */
export function deltaDe(nivel: NivelTemperatura): { quitar: string[]; poner: string[] } {
  const poner = ETIQUETA_DE_NIVEL[nivel];
  return { quitar: [...TEMPERATURAS].filter(e => e !== poner), poner: [poner] };
}

/** ¿Ya tiene la de su nivel y ninguna otra de temperatura? */
export function yaTiene(actuales: readonly string[], nivel: NivelTemperatura): boolean {
  const deTemperatura = actuales.filter(e => TEMPERATURAS.has(e));
  return deTemperatura.length === 1 && deTemperatura[0] === ETIQUETA_DE_NIVEL[nivel];
}

export function esNivel(valor: unknown): valor is NivelTemperatura {
  return typeof valor === 'string' && Object.prototype.hasOwnProperty.call(ETIQUETA_DE_NIVEL, valor);
}

/** (adenda): los límites del freno, en el servidor. */
export const VARIABLE_FRENO_MAXIMO = 'CRM_ETIQUETAS_TEMPERATURA_FRENO_MAXIMO';
export const VARIABLE_FRENO_PORCENTAJE = 'CRM_ETIQUETAS_TEMPERATURA_FRENO_PORCENTAJE';
export const FRENO_MAXIMO_POR_DEFECTO = 200;
export const FRENO_PORCENTAJE_POR_DEFECTO = 30;
/** El porcentaje cuenta desde estos cambios: en una cuenta pequeña, 5 de 10 no es una ola. */
export const FRENO_MINIMO_PARA_PORCENTAJE = 20;
/** Lo que puede crecer una ola ya confirmada (lo que entra normal mientras se aplica) sin volver a frenar. */
export const FRENO_MARGEN = 20;
/** Cuánto vale una confirmación como mucho. */
export const FRENO_CONFIRMACION_MS = 24 * 60 * 60_000;

export interface LimitesFreno {
  maximo: number;
  porcentaje: number;
}

/** Los límites del freno: un entero ≥ 0 (0 = sin ese límite); vacío o mal escrito, el de por defecto. Pura. */
export function limitesFreno(entorno: NodeJS.ProcessEnv = process.env): LimitesFreno {
  return {
    maximo: parametroNegocio('etiquetas_temperatura', 'freno_maximo', entorno).valor,
    porcentaje: parametroNegocio('etiquetas_temperatura', 'freno_porcentaje', entorno).valor,
  };
}

/** ¿Una vuelta que cambiaría `porCambiar` etiquetas de `total` conversaciones con lead pasa de los límites? Pura. */
export function excedeFreno(porCambiar: number, total: number, limites: LimitesFreno): boolean {
  if (limites.maximo > 0 && porCambiar > limites.maximo) return true;
  return limites.porcentaje > 0 && total > 0 && porCambiar >= FRENO_MINIMO_PARA_PORCENTAJE && porCambiar * 100 > limites.porcentaje * total;
}

export interface ResultadoEtiquetas {
  estado: 'apagado' | 'sin_chatwoot' | 'sin_lectura' | 'sin_cuenta' | 'hecha' | 'en_curso';
  escrituras: number;
  sinCambio: number;
  sinConversacion: number;
  /** Delta enviado en una vuelta anterior que Chatwoot aún no muestra aplicado: no se reenvía todavía. */
  pendientes: number;
  fallidas: number;
  /** el nivel aún no lleva ESTABLE_MS sin cambiar, o los mensajes de la conversación no se han leído completos. */
  esperando: number;
  /** pasaron el tope de la vuelta; van en la siguiente. */
  aplazadas: number;
  /** (adenda): no se escribieron porque la vuelta está frenada (esperan a que alguien confirme en Supervisión). */
  frenadas: number;
}

function resultadoVacio(estado: ResultadoEtiquetas['estado']): ResultadoEtiquetas {
  return { estado, escrituras: 0, sinCambio: 0, sinConversacion: 0, pendientes: 0, fallidas: 0, esperando: 0, aplazadas: 0, frenadas: 0 };
}

/** (adenda): el freno tal como lo ve Supervisión (`GET /api/ejecutivo/etiquetas-temperatura`). */
export type EstadoFreno = FrenoEtiquetasVista;

@Injectable()
export class EtiquetasTemperatura implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('EtiquetasTemperatura');
  private readonly avisados = new Set<string>();
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResultadoEtiquetas> | null = null;
  /** Deltas enviados y aún no vistos aplicados, por conversación. Se olvidan al verse o si la conversación sale de la vuelta. */
  private readonly enviados = new Map<number, { nivel: NivelTemperatura; en: number }>();
  /** el nivel que se vio para cada conversación y desde cuándo (vuelta periódica). Se olvida si sale de la vuelta. */
  private readonly observados = new Map<number, { nivel: NivelTemperatura; desde: number }>();
  /** {@link ESTABLE_MS}; las pruebas de la regla de siempre lo ponen en 0. */
  estableMs = ESTABLE_MS;
  /** {@link MAX_ESCRITURAS_POR_VUELTA}. */
  maxEscrituras = MAX_ESCRITURAS_POR_VUELTA;
  /** (adenda): la vuelta está frenada desde `desde` (ms); `null` = no. */
  private freno: { desde: number } | null = null;
  /** (adenda): lo que vio la última vuelta completa (conversaciones con lead y etiquetas que cambiarían). */
  private ultimaVuelta = { porCambiar: 0, conversaciones: 0 };
  /** (adenda): alguien confirmó en Supervisión; vale para `porCambiar` + {@link FRENO_MARGEN}. */
  private autorizacion: { en: number; por: string | null; porCambiar: number } | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Configuracion) private readonly configuracion: Configuracion,
    @Inject(SincronizadorChatwoot) private readonly sincronizador: SincronizadorChatwoot,
    @Inject(AdministracionChatwoot) private readonly chatwoot: AdministracionChatwoot,
    @Optional() @Inject(Auditor) private readonly auditor?: Pick<Auditor, 'registrar'> | null,
  ) {}

  /** (adenda): el freno para Supervisión. Solo conteos: ningún dato de un cliente. */
  estadoFreno(): EstadoFreno {
    return {
      encendidas: this.configuracion.modoProceso !== 'worker' && interruptorDelPanelEncendido('etiquetas_temperatura'),
      frenado: this.freno !== null,
      porCambiar: this.ultimaVuelta.porCambiar,
      conversaciones: this.ultimaVuelta.conversaciones,
      desde: this.freno ? new Date(this.freno.desde).toISOString() : null,
      limite: limitesFreno(process.env),
      autorizado: this.autorizacion
        ? { en: new Date(this.autorizacion.en).toISOString(), por: this.autorizacion.por, porCambiar: this.autorizacion.porCambiar }
        : null,
    };
  }

  /**
   * (adenda): alguien con el permiso de Supervisión confirma que la ola de cambios es la esperada. `vistos` es el
   * número que tenía en pantalla: si la ola creció más de {@link FRENO_MARGEN} desde entonces, 409 (que vuelva a mirar).
   * Queda en la auditoría con quién y cuántas. Sin freno, no hace nada.
   */
  async confirmarFreno(contexto: Contexto, cuerpo: unknown, ahora: number = Date.now()): Promise<EstadoFreno> {
    const crudo = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>).porCambiar : undefined;
    const vistos = Number(crudo);
    if (!Number.isInteger(vistos) || vistos < 0) {
      throw new ErrorValidacion('Falta cuántas etiquetas viste.', [{ campo: 'porCambiar', mensaje: 'Un número entero.' }]);
    }
    if (!this.freno) return this.estadoFreno();
    if (this.ultimaVuelta.porCambiar > vistos + FRENO_MARGEN) {
      throw new ErrorConflicto('El número de etiquetas que cambiarían subió. Vuelve a mirarlo antes de confirmar.');
    }
    const actor = await this.db.query<{ nombre_completo: string | null }>(`SELECT nombre_completo FROM usuarios WHERE id = $1`, [contexto.actor.id]);
    const por = (actor.rows[0]?.nombre_completo ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || null;
    this.autorizacion = { en: ahora, por, porCambiar: Math.max(vistos, this.ultimaVuelta.porCambiar) };
    this.freno = null;
    this.log.log(`Etiquetas de temperatura: confirmado aplicar ${this.autorizacion.porCambiar} cambio(s) desde Supervisión.`);
    await this.auditor
      ?.registrar({
        cuentaId: contexto.cuentaId,
        actorId: contexto.actor.id,
        accion: 'etiquetas_temperatura_confirmadas',
        recurso: 'etiquetas_temperatura',
        recursoId: null,
        solicitudId: contexto.solicitudId,
        antes: { frenado: true },
        despues: { porCambiar: this.autorizacion.porCambiar, conversaciones: this.ultimaVuelta.conversaciones },
      })
      .catch(() => undefined);
    return this.estadoFreno();
  }

  /**
   * (adenda): ¿esta vuelta frena? Pasa de los límites y no hay una confirmación vigente que la cubra. Al frenar por
   * primera vez avisa una vez (registro y auditoría). Al volver por debajo de los límites, olvida freno y confirmación.
   */
  private frenar(porCambiar: number, conversaciones: number, ahora: number, cuentaId: string): boolean {
    this.ultimaVuelta = { porCambiar, conversaciones };
    const limites = limitesFreno(process.env);
    if (!excedeFreno(porCambiar, conversaciones, limites)) {
      this.freno = null;
      this.autorizacion = null;
      return false;
    }
    const a = this.autorizacion;
    if (a && ahora - a.en < FRENO_CONFIRMACION_MS && porCambiar <= a.porCambiar + FRENO_MARGEN) return false;
    this.autorizacion = null;
    if (!this.freno) {
      this.freno = { desde: ahora };
      // Solo conteos: ningún dato de lead ni de conversación.
      this.log.warn(
        `Etiquetas de temperatura en pausa: esta vuelta cambiaría ${porCambiar} de ${conversaciones} conversaciones ` +
          `(límite ${limites.maximo || 'sin tope'} o ${limites.porcentaje || 'sin tope de'} %). No se aplica hasta que alguien lo confirme en Supervisión.`,
      );
      void this.auditor
        ?.registrar({
          cuentaId,
          actorId: null,
          accion: 'etiquetas_temperatura_frenadas',
          recurso: 'etiquetas_temperatura',
          recursoId: null,
          solicitudId: randomUUID(),
          antes: null,
          despues: { porCambiar, conversaciones, limite: limites },
        })
        .catch(() => undefined);
    }
    return true;
  }

  onModuleInit(): void {
    // El sincronizador no corre en el worker (sincronizador-chatwoot.ts:71-72): sin él no hay conversaciones.
    if (this.configuracion.modoProceso === 'worker') return;
    // Sin freno del servidor se programa siempre: el negocio la enciende y la apaga en Leads › Reglas de temperatura y
    // cada vuelta lo mira.
    if (modoDelInterruptor('etiquetas_temperatura') === 'desconocido') {
      this.log.warn(`${INTERRUPTOR_ETIQUETAS_TEMPERATURA} solo admite «encendido», «apagado» o «panel»: queda apagado.`);
    }
    if (estadoDelInterruptor('etiquetas_temperatura').origen === 'freno') return;
    this.programar();
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  private programar(): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      void this.reconciliar().finally(() => this.programar());
    }, CADA_MS);
    this.temporizador.unref?.();
  }

  /** Una vuelta. Nunca lanza: lo que falle queda en el registro, una vez. */
  reconciliar(ahora: number = Date.now()): Promise<ResultadoEtiquetas> {
    return this.correr(ahora, null);
  }

  /**
   * La vuelta de UN lead, ya (reclasificado a mano desde la Ficha CRM).
   * Nunca lanza. En el worker no hay sincronizador ni etiquetas
   * (`sincronizador-chatwoot.ts:71-72`): no hace nada. Si hay una vuelta en
   * curso no se pisa (`en_curso`): la periódica siguiente lo pone.
   */
  reconciliarLead(leadId: string, ahora: number = Date.now()): Promise<ResultadoEtiquetas> {
    if (this.configuracion.modoProceso === 'worker') {
      return Promise.resolve(resultadoVacio('sin_lectura'));
    }
    return this.correr(ahora, leadId);
  }

  /** Una vuelta cada vez, la periódica o la de un lead: nunca dos a la vez. */
  private correr(ahora: number, soloLead: string | null): Promise<ResultadoEtiquetas> {
    if (this.enCurso) return Promise.resolve(resultadoVacio('en_curso'));
    this.enCurso = this.hacer(ahora, soloLead)
      .catch(error => {
        this.avisar('inesperado', `La vuelta de etiquetas de temperatura falló: ${(error as Error).message}`);
        return { ...resultadoVacio('hecha'), fallidas: 1 };
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  private async hacer(ahora: number, soloLead: string | null): Promise<ResultadoEtiquetas> {
    const nada = resultadoVacio;
    if (!interruptorDelPanelEncendido('etiquetas_temperatura')) return nada('apagado');
    if (!this.chatwoot.configurada()) {
      this.avisar('sin_chatwoot', 'Chatwoot no está configurado: no se ponen etiquetas de temperatura.');
      return nada('sin_chatwoot');
    }
    // Sin una pasada buena del sincronizador no se sabe qué conversación es de quién.
    if (!this.sincronizador.estado().disponible) return nada('sin_lectura');

    const cuenta = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    const cuentaId = cuenta.rows[0]?.id;
    if (!cuentaId) return nada('sin_cuenta');

    const leads = await this.db.query<{ id: string; telefono_hash: string; nivel: string; fijada: boolean }>(
      `SELECT l.id, l.telefono_hash, s.nivel, s.nivel_fijado IS NOT NULL AS fijada
       FROM lead_scores s JOIN leads l ON l.id = s.lead_id
       WHERE l.cuenta_id = $1 AND ${sqlLeadActivo('l')} AND NOT l.es_demo${soloLead === null ? '' : ' AND l.id = $2'}
       ORDER BY l.id`,
      soloLead === null ? [cuentaId] : [cuentaId, soloLead],
    );

    const resultado = resultadoVacio('hecha');
    // primero la conversación de cada lead; después, un solo lead por conversación y siempre el mismo
    // (por la ficha del CRM antes que por teléfono; entre iguales, el id menor: la consulta va ORDER BY l.id).
    // La regla vive en `conversaciones-del-lead.ts`: la misma que usan el puntaje y su simulación.
    const conNivel = leads.rows.flatMap(l => (esNivel(l.nivel) ? [{ id: l.id, telefono_hash: l.telefono_hash, nivel: l.nivel, fijada: l.fijada === true }] : []));
    const { ganador, sinConversacion } = conversacionPorLead(conNivel, indiceConversacionesLead(this.sincronizador.todas()));
    resultado.sinConversacion = sinConversacion;

    // (adenda): el freno mira la vuelta completa (la de un lead no frena: la pidió una persona).
    let frenado = false;
    if (soloLead === null) {
      let porCambiar = 0;
      for (const g of ganador.values()) if (!g.fijada && !yaTiene(g.conversacion.etiquetas, g.nivel)) porCambiar += 1;
      frenado = this.frenar(porCambiar, ganador.size, ahora, cuentaId);
    }

    const vistas = new Set<number>();
    for (const { conversacion, nivel, fijada } of ganador.values()) {
      vistas.add(conversacion.id);
      if (yaTiene(conversacion.etiquetas, nivel)) {
        resultado.sinCambio += 1;
        this.enviados.delete(conversacion.id);
        this.observados.set(conversacion.id, { nivel, desde: this.observados.get(conversacion.id)?.desde ?? ahora });
        this.resuelto(`sin_aplicar:${conversacion.id}`);
        continue;
      }
      if (soloLead === null && !fijada) {
        // la vuelta periódica solo escribe un nivel estable y con los mensajes leídos completos.
        // lo puesto a mano no espera (no viene del recálculo).
        const visto = this.observados.get(conversacion.id);
        if (!visto || visto.nivel !== nivel) this.observados.set(conversacion.id, { nivel, desde: ahora });
        const desde = this.observados.get(conversacion.id)!.desde;
        if (!conversacion.mensajesCompletos || ahora - desde < this.estableMs) {
          resultado.esperando += 1;
          continue;
        }
        // (adenda): frenada, lo del recálculo espera a que alguien confirme (lo puesto a mano, no).
        if (frenado) {
          resultado.frenadas += 1;
          continue;
        }
      }
      const enviado = this.enviados.get(conversacion.id);
      if (enviado && enviado.nivel === nivel) {
        if (ahora - enviado.en < REENVIO_MS) {
          resultado.pendientes += 1;
          continue;
        }
        this.avisar(`sin_aplicar:${conversacion.id}`, `Chatwoot no aplicó en ${REENVIO_MS / 60_000} min la temperatura de la conversación ${conversacion.id}: se reenvía.`);
      }
      if (resultado.escrituras + resultado.fallidas >= this.maxEscrituras) {
        resultado.aplazadas += 1;
        continue;
      }
      try {
        const { quitar, poner } = deltaDe(nivel);
        await this.chatwoot.cambiarEtiquetas(conversacion.id, quitar, poner);
        this.enviados.set(conversacion.id, { nivel, en: ahora });
        resultado.escrituras += 1;
        // El id de la conversación y el nivel; nada del cliente.
        this.log.log(`conversación=${conversacion.id} temperatura=${nivel} (delta enviado)`);
        this.resuelto('chatwoot');
      } catch (error) {
        resultado.fallidas += 1;
        this.avisar('chatwoot', `No se pudo poner la temperatura en Chatwoot: ${(error as Error).message}`);
      }
    }
    // Regla de olvido: lo que ya no está en la vuelta (lead convertido, conversación borrada) no se recuerda.
    // Solo en la vuelta completa: la de un lead no ve a los demás y no puede olvidarlos.
    if (soloLead === null) {
      for (const id of [...this.enviados.keys()]) if (!vistas.has(id)) this.enviados.delete(id);
      for (const id of [...this.observados.keys()]) if (!vistas.has(id)) this.observados.delete(id);
    }
    if (resultado.aplazadas > 0) this.log.log(`temperatura: ${resultado.escrituras} escritas y ${resultado.aplazadas} para la vuelta siguiente (tope ${this.maxEscrituras})`);
    return resultado;
  }

  /**
   * ¿esta etiqueta de temperatura la acaba de poner el propio CRM en esa conversación (un delta enviado hace
   * menos de {@link REENVIO_MS})? El webhook de Chatwoot no dice quién cambió las etiquetas.
   */
  esPropio(conversacionId: number, nivel: string, ahora: number = Date.now()): boolean {
    const enviado = this.enviados.get(conversacionId);
    return !!enviado && enviado.nivel === nivel && ahora - enviado.en < REENVIO_MS;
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

type PeticionFreno = { contexto: Contexto };

/**
 * (adenda): el freno de las etiquetas en Supervisión. Lo ve y lo confirma quien ve Supervisión
 * (`panel:ejecutivo`, el mismo permiso de la página; confirmar escribe, así que un rol de solo lectura recibe 403).
 */
@Controller('ejecutivo/etiquetas-temperatura')
export class ControladorFrenoEtiquetas {
  constructor(@Inject(EtiquetasTemperatura) private readonly etiquetas: EtiquetasTemperatura) {}

  @Get()
  @Permiso('panel:ejecutivo')
  @Header('Cache-Control', 'no-store')
  estado(): FrenoEtiquetasVista {
    return this.etiquetas.estadoFreno();
  }

  @Post('confirmar')
  @Permiso('panel:ejecutivo')
  confirmar(@Req() p: PeticionFreno, @Body() cuerpo: unknown): Promise<FrenoEtiquetasVista> {
    return this.etiquetas.confirmarFreno(p.contexto, cuerpo);
  }
}
