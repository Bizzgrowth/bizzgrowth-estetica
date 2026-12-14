import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  INTERRUPTOR_DISPARADORES,
  claveCorrida,
  corridaVencida,
  esProgramada,
  instanteEnPalabras,
  type AccionDisparador,
  type CombinarCondiciones,
  type CondicionDisparador,
  type CondicionExtraValidada,
  type HechosCondicion,
  type ModoPalabras,
  type NivelLead,
  type OrigenDisparador,
  type PasoEjecucionVista,
  type RamaDisparador,
} from '../../comun/contratos';
import { AdministracionChatwoot } from '../../integraciones/chatwoot';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import { Configuracion } from '../../nucleo/configuracion';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import type { ConversacionDerivada } from '../crm/conversaciones-derivadas';
import { SincronizadorChatwoot, type MensajesEntrantes } from '../crm/sincronizador-chatwoot';
import { CasosAsesoraLead } from '../crm/asesora-del-lead';
import { CasosTareasContacto } from '../crm/casos-tareas-contacto';
import { CasosCampanas } from '../supervision/casos-campanas';
import { NotasPrivadasChatwoot } from '../vigilancia-traspasos/notas-privadas';
import { arregloDe } from './casos-disparadores';
import { CasosPipelineAsesoras } from './casos-pipeline-asesoras';
import {
  ESPERA_BASE_DISPARADOR_MS,
  ESPERA_MAX_DISPARADOR_MS,
  GRACIA_CORRIDA_MS,
  MAX_INTENTOS_DISPARADOR,
  TOPE_CONDICIONES_POR_VUELTA,
  accionesGuardadas,
  condicionesGuardadas,
  cuerpoAvisoDisparador,
  cumpleCondicion,
  disparadoresEncendidos,
  disparosPorMensajes,
  motivoParaNoEjecutar,
  ordenCorrida,
  pasosGuardados,
  programacionDeFila,
  ramaQueToca,
  type AccionGuardada,
  type ColumnasAccionSuelta,
  type ColumnasProgramada,
  type ConversacionCondicion,
  type DisparadorMotor,
  type Disparo,
} from './disparadores';
import { DatosPorRegla, asesoraDe, candidatasDeEquipo } from './datos-por-regla';
import { SalidaWebhookPipeline, enviarWebhookSeguro, type PuertoWebhook } from './ejecutor-acciones-pipeline';
import { PersonaDeConversacion, conversacionMasReciente, type PersonaPipeline } from './persona-de-conversacion';
import { miraEtiquetas, poblacionDeRegla } from './poblacion-reglas';

/** Cada cuánto se miran las condiciones y la cola. */
export const CADA_MS_DISPARADORES = 60_000;
/** Ejecuciones por vuelta, como mucho. */
export const LOTE_DISPARADORES = 20;
/** Política de olvido: lo terminado se borra a los 90 días. */
export const RETENCION_DISPARADORES_DIAS = 90;

/** Lo que el motor usa del sincronizador: las conversaciones, si hay lectura y los mensajes nuevos del cliente. */
export type PuertoLectura = Pick<SincronizadorChatwoot, 'estado' | 'todas' | 'conversacion' | 'alMensajesEntrantes'>;
/** Lo que usa de Chatwoot: etiquetas, equipos. */
export type PuertoChatwootDisparador = Pick<AdministracionChatwoot, 'configurada' | 'cambiarEtiquetas' | 'equipos' | 'asignarEquipo'>;
export type PuertoNotas = Pick<NotasPrivadasChatwoot, 'notaPrivada'>;
export type PuertoPersonasDisparador = Pick<PersonaDeConversacion, 'resolver'>;
export type PuertoMoverDisparador = Pick<CasosPipelineAsesoras, 'moverPorDisparador'>;
/** La nota de una ejecución que se hizo mientras alguien cambiaba la regla. */
export const HECHA_CON_LA_VERSION_ANTERIOR = 'La regla cambió mientras se hacía: se hizo con la versión anterior.';

/** «Mandarle un WhatsApp»: sumarla a un mensaje automático aprobado (el envío de campañas de siempre). */
export type PuertoCampanasDisparador = Pick<CasosCampanas, 'encolarDesdeRegla'>;
/** «Asignar a una persona», «Crear una tarea» y «Cambiar un dato». */
export type PuertoAsignarDisparador = Pick<CasosAsesoraLead, 'asignarPorRegla'>;
export type PuertoTareasDisparador = Pick<CasosTareasContacto, 'crearPorRegla'>;
export type PuertoDatosDisparador = Pick<DatosPorRegla, 'aplicar'>;

/** Una regla de fecha u hora, como la lee el motor para ver si le llegó la hora. */
interface FilaProgramada extends ColumnasProgramada {
  id: string;
  nombre: string;
  ultima_corrida: Date | string | null;
  activo_desde: Date | string;
  condiciones: unknown;
  combinar: CombinarCondiciones;
}

interface FilaMotor {
  id: string;
  cuenta_id: string;
  nombre: string;
  condicion: CondicionDisparador;
  palabras: string[] | string;
  modo_palabras: ModoPalabras;
  lineas: number[] | string;
  horas: number | null;
  temperatura: NivelLead | null;
  origen: OrigenDisparador | null;
  etapa_condicion_id: string | null;
  salvo_etiqueta: string | null;
  una_vez: boolean;
  accion: AccionDisparador;
  activo_desde: Date | string;
}

interface FilaEjecucion {
  id: string;
  cuenta_id: string;
  disparador_id: string | null;
  condicion: CondicionDisparador;
  /** `null` en «en una etapa» y en las de fecha u hora hasta que se ejecuta. */
  chatwoot_conversacion_id: number | null;
  lead_id: string | null;
  cliente_id: string | null;
  etapa_desde: Date | string | null;
  intentos: number;
  max_intentos: number;
  rama: RamaDisparador | null;
  pasos: unknown;
  creado_en: Date | string;
}

/** El disparador al ejecutar: las columnas de siempre (la primera acción) y las listas de la 174. */
interface FilaAccion extends ColumnasAccionSuelta {
  activo: boolean;
  nombre: string;
  /** Quien activó la regla por última vez (o quien la creó): para «Mandarle un WhatsApp» tiene que poder enviar campañas. */
  creado_por: string | null;
  activado_por: string | null;
  etapa_condicion_id: string | null;
  salvo_etiqueta: string | null;
  condiciones: unknown;
  combinar: CombinarCondiciones;
  acciones: unknown;
  acciones_si_no: unknown;
}

/** Sobre quién actúa una ejecución: su conversación (si tiene) y su persona (`undefined`: aún no se buscó). */
interface Sujeto {
  conversacionId: number | null;
  lineaId: number | null;
  etiquetas: readonly string[];
  persona: PersonaPipeline | null | undefined;
}

export interface ResumenDisparadores {
  estado: 'apagado' | 'hecha' | 'en_curso';
  encoladas: number;
  hechas: number;
  reintentos: number;
  fallidas: number;
  omitidas: number;
}

/** Algo que no se hace, sin error (sin ficha, disparador apagado, equipo que asigna solo…): «omitida» con su motivo. */
class Omitir extends Error {}

const NO_SE_PUEDE = (error: unknown) => error instanceof ErrorValidacion || error instanceof ErrorNoEncontrado || error instanceof ErrorProhibido;
const ERROR_MAX = 300;
/** El detalle de cada acción en el registro, como mucho. */
const PASO_MAX = 200;

/**
 * El motor de los disparadores por mensaje o por condición (migración 129). Corre en la API, como el
 * sincronizador de Chatwoot del que lee (no corre en el worker).
 *
 * - **Apagado por defecto** (`CRM_DISPARADORES`): no mira mensajes ni condiciones y no ejecuta; lo que hubiera
 *   pendiente queda «omitida» (al volver a encender no sale lo viejo).
 * - **Mensajes**: escucha los mensajes nuevos del cliente que ya lee el sincronizador (`alMensajesEntrantes`:
 *   públicos, entrantes, con texto). No hace falta otro webhook de Chatwoot. El texto se mira
 *   en memoria y no se guarda: el registro solo lleva la palabra del disparador.
 * - **Condiciones**: cada {@link CADA_MS_DISPARADORES}, sobre las conversaciones en memoria (sin respuesta en N
 *   horas, temperatura del lead, origen), como mucho {@link TOPE_CONDICIONES_POR_VUELTA} nuevas por vuelta.
 * - **En una etapa**: las programa el trabajo periódico de la cola (`vencimientos-disparadores.ts`) con la fecha en que
 *   vencen; aquí se ejecutan al llegar esa fecha, después de volver a mirar que la persona sigue en la misma estancia y
 *   que su conversación no tiene la etiqueta de excepción (si no, «omitida» con el motivo).
 * - **Una vez**: la clave de cada ejecución (`disparador_ejecuciones_una`) hace que el mismo disparo no salga dos
 *   veces, aunque el CRM relea todo al arrancar.
 * - **Solo le escribe por las campañas** (`plantilla`: la suma a un mensaje automático aprobado, que sale con las reglas de las campañas). Lo demás:
 *   mover de etapa, poner una etiqueta (no las reservadas), pasar a un equipo sin
 *   asignación automática (y solo si nadie la tiene), dejar una nota PRIVADA, que la IA ignora y Chatwoot no cuenta
 *   como respuesta (`vigilancia-traspasos/notas-privadas.ts`), o avisar a otro sistema con solo identificadores.
 * - **Condiciones y acciones en orden**: las condiciones de «y además» se miran justo antes de actuar y fijan la rama
 *   («entonces» o «si no se cumple»); las acciones de la rama se hacen en orden y cada una deja su resultado en `pasos`.
 *   Lo invoca solo este motor (ni la IA ni ninguna ruta pública ejecutan un disparador).
 * - **Reintentos acotados**: {@link MAX_INTENTOS_DISPARADOR} con espera creciente; se reclama antes de ejecutar.
 */
@Injectable()
export class MotorDisparadores implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Disparadores');
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResumenDisparadores> | null = null;
  private colaMensajes: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'modoProceso'>,
    @Inject(SincronizadorChatwoot) private readonly lectura: PuertoLectura,
    @Inject(AdministracionChatwoot) private readonly chatwoot: PuertoChatwootDisparador,
    @Inject(NotasPrivadasChatwoot) private readonly notas: PuertoNotas,
    @Inject(PersonaDeConversacion) private readonly personas: PuertoPersonasDisparador,
    @Inject(CasosPipelineAsesoras) private readonly mover: PuertoMoverDisparador,
    /** La salida a otros sistemas (la de las acciones de etapa) y quien abre la clave de cada aviso. */
    @Optional() @Inject(SalidaWebhookPipeline) private readonly webhook?: PuertoWebhook | null,
    @Optional() @Inject(Cifrador) private readonly cifrador?: Pick<Cifrador, 'descifrar'> | null,
    @Optional() @Inject(CasosCampanas) private readonly campanas?: PuertoCampanasDisparador | null,
    @Optional() @Inject(CasosAsesoraLead) private readonly asesoras?: PuertoAsignarDisparador | null,
    @Optional() @Inject(CasosTareasContacto) private readonly tareas?: PuertoTareasDisparador | null,
    @Optional() @Inject(DatosPorRegla) private readonly datos?: PuertoDatosDisparador | null,
  ) {}

  /** El entorno que se mira (las pruebas lo cambian). */
  entorno: NodeJS.ProcessEnv = process.env;

  onModuleInit(): void {
    if (this.configuracion.modoProceso === 'worker') return;
    this.lectura.alMensajesEntrantes(lectura => {
      if (!disparadoresEncendidos(this.entorno)) return;
      this.colaMensajes = this.colaMensajes
        .then(() => this.alLlegarMensajes(lectura))
        .catch(error => this.log.warn(`No se pudieron mirar los disparadores de unos mensajes: ${(error as Error).message}`));
    });
    if (disparadoresEncendidos(this.entorno)) this.log.log(`${INTERRUPTOR_DISPARADORES}=encendido: se miran mensajes y condiciones cada ${CADA_MS_DISPARADORES / 1000} s.`);
    this.programar();
  }

  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizador) clearTimeout(this.temporizador);
  }

  /** Espera a que se mire lo que ya llegó (pruebas y cierre ordenado). */
  async alDia(): Promise<void> {
    await this.colaMensajes;
  }

  private programar(): void {
    if (this.detenido) return;
    this.temporizador = setTimeout(() => {
      void this.ejecutar()
        .catch(error => this.log.warn(`La vuelta de disparadores falló: ${(error as Error).message}`))
        .finally(() => this.programar());
    }, CADA_MS_DISPARADORES);
    this.temporizador.unref?.();
  }

  //****  Mensajes  ****//

  /** Encola lo que disparan unos mensajes nuevos del cliente. Devuelve cuántas ejecuciones nuevas. */
  async alLlegarMensajes(lectura: Pick<MensajesEntrantes, 'conversacionId' | 'bandejaId' | 'mensajes'>, ahora: Date = new Date()): Promise<number> {
    if (!disparadoresEncendidos(this.entorno)) return 0;
    const cuentaId = await this.cuentaNegocio();
    if (!cuentaId) return 0;
    const disparadores = await this.activos(cuentaId, 'mensaje');
    if (disparadores.length === 0) return 0;
    return this.encolar(disparosPorMensajes(disparadores, lectura, ahora.getTime()), ahora);
  }

  //****  Vuelta: condiciones, cola y olvido  ****//

  ejecutar(ahora: Date = new Date()): Promise<ResumenDisparadores> {
    if (this.enCurso) return Promise.resolve({ estado: 'en_curso', encoladas: 0, hechas: 0, reintentos: 0, fallidas: 0, omitidas: 0 });
    this.enCurso = this.vuelta(ahora).finally(() => {
      this.enCurso = null;
    });
    return this.enCurso;
  }

  private async vuelta(ahora: Date): Promise<ResumenDisparadores> {
    const resumen: ResumenDisparadores = { estado: 'hecha', encoladas: 0, hechas: 0, reintentos: 0, fallidas: 0, omitidas: 0 };
    if (!disparadoresEncendidos(this.entorno)) {
      const omitidas = await this.db.query(
        `UPDATE disparador_ejecuciones SET estado = 'omitida', terminado_en = $1, actualizado_en = $1,
           ultimo_error = 'Los disparadores automáticos están apagados: no se ejecutó.'
         WHERE estado = 'pendiente'`,
        [ahora.toISOString()],
      );
      return { ...resumen, estado: 'apagado', omitidas: omitidas.rowCount ?? 0 };
    }
    resumen.encoladas = await this.evaluarCondiciones(ahora);
    resumen.encoladas += await this.evaluarProgramadas(ahora);
    await this.procesar(ahora, resumen);
    await this.db.query(
      `DELETE FROM disparador_ejecuciones WHERE estado <> 'pendiente' AND terminado_en < $1::timestamptz - make_interval(days => $2::int)`,
      [ahora.toISOString(), RETENCION_DISPARADORES_DIAS],
    );
    return resumen;
  }

  /** Las conversaciones en memoria que cumplen un disparador por condición, encoladas una vez. */
  async evaluarCondiciones(ahora: Date = new Date()): Promise<number> {
    if (!this.lectura.estado().disponible) return 0;
    const cuentaId = await this.cuentaNegocio();
    if (!cuentaId) return 0;
    const disparadores = (await this.activos(cuentaId)).filter(d => d.condicion !== 'mensaje' && d.condicion !== 'en_etapa');
    if (disparadores.length === 0) return 0;
    const conversaciones = this.lectura.todas().filter(c => (c.estado === 'open' || c.estado === 'pending'));
    const leads = disparadores.some(d => d.condicion === 'temperatura' || d.condicion === 'origen') ? await this.leadsDe(cuentaId, conversaciones) : new Map();
    const disparos: Disparo[] = [];
    for (const c of conversaciones) {
      const condicion = aCondicion(c, leads);
      for (const d of disparadores) {
        const cumple = cumpleCondicion(d, condicion, ahora.getTime());
        if (cumple) disparos.push({ disparador: d, conversacionId: c.id, ...cumple });
      }
    }
    return this.encolar(disparos, ahora, TOPE_CONDICIONES_POR_VUELTA);
  }

  /**
   * Las reglas de fecha u hora a las que les llegó la hora: cada corrida se reclama una sola vez (`ultima_corrida`, aunque
   * haya dos procesos) y encola a quien cumple sus condiciones, como mucho su tope, una vez por persona y corrida
   * (`claveCorrida`). Primero quien la regla nunca tocó o tocó hace más tiempo (`ordenCorrida`): el tope no deja siempre
   * por fuera a las mismas. No actúa sobre una hora anterior a activarla. Si la corrida se pasó por más de
   * {@link GRACIA_CORRIDA_MS} (el CRM estaba apagado), no se hace: queda la siguiente. Si las condiciones miran etiquetas
   * y el CRM no lee Chatwoot, espera (sin reclamar) a que vuelva la lectura.
   */
  async evaluarProgramadas(ahora: Date = new Date()): Promise<number> {
    const cuentaId = await this.cuentaNegocio();
    if (!cuentaId) return 0;
    const reglas = await this.db.query<FilaProgramada>(
      `SELECT id, nombre, condicion, programada_para, frecuencia, dia_semana, dia_mes, hora_programada, tope_corrida, ultima_corrida, activo_desde,
         condiciones, combinar
       FROM disparadores WHERE cuenta_id = $1 AND activo AND condicion IN ('fecha_hora', 'recurrente') ORDER BY creado_en, id`,
      [cuentaId],
    );
    let nuevas = 0;
    for (const f of reglas.rows) {
      const programacion = programacionDeFila(f);
      if (!programacion) continue;
      const corrida = corridaVencida(programacion, ahora.getTime());
      if (corrida === null || corrida < new Date(f.activo_desde).getTime()) continue;
      if (f.ultima_corrida && corrida <= new Date(f.ultima_corrida).getTime()) continue;
      const condiciones = condicionesGuardadas(f.condiciones);
      const tarde = ahora.getTime() - corrida > GRACIA_CORRIDA_MS;
      const conversaciones = miraEtiquetas(condiciones) ? (this.lectura.estado().disponible ? this.lectura.todas() : null) : [];
      if (!tarde && conversaciones === null) continue;
      const reclamada = await this.db.query(
        `UPDATE disparadores SET ultima_corrida = $2, ultima_corrida_cumplian = NULL, ultima_corrida_tocadas = $3
         WHERE id = $1 AND activo AND (ultima_corrida IS NULL OR ultima_corrida < $2)`,
        [f.id, new Date(corrida).toISOString(), tarde ? 0 : null],
      );
      if ((reclamada.rowCount ?? 0) === 0) continue;
      if (tarde) {
        this.log.warn(`Regla ${f.id}: la corrida del ${new Date(corrida).toISOString()} se pasó (el CRM no estaba): queda la siguiente.`);
        continue;
      }
      const { personas } = await poblacionDeRegla(this.db, conversaciones, cuentaId, condiciones, f.combinar ?? 'y');
      const ultimas = await this.db.query<{ lead_id: string | null; cliente_id: string | null; ultima: Date | string }>(
        `SELECT lead_id, cliente_id, max(corrida_en) AS ultima FROM disparador_ejecuciones
         WHERE disparador_id = $1 AND corrida_en IS NOT NULL GROUP BY lead_id, cliente_id`,
        [f.id],
      );
      const ultimaDe = new Map(ultimas.rows.map(u => [String(u.lead_id ?? u.cliente_id).toLowerCase(), new Date(u.ultima).getTime()]));
      const elegidas = ordenCorrida(personas.map(p => ({ ...p, ultimaVez: ultimaDe.get(p.id) ?? null }))).slice(0, programacion.tope);
      const detalle = `Corrida del ${instanteEnPalabras(corrida)}`.slice(0, 120);
      let tocadas = 0;
      for (const p of elegidas) {
        const r = await this.db.query(
          `INSERT INTO disparador_ejecuciones (id, cuenta_id, disparador_id, nombre, condicion, accion, detalle, chatwoot_conversacion_id, clave,
             lead_id, cliente_id, corrida_en, max_intentos, proximo_intento_en, creado_en, actualizado_en)
           SELECT $1, d.cuenta_id, d.id, d.nombre, d.condicion, d.accion, $3, NULL, $4, $5, $6, $7, $8, $9, $9, $9
           FROM disparadores d WHERE d.id = $2 AND d.activo
           ON CONFLICT (disparador_id, clave) WHERE condicion IN ('fecha_hora', 'recurrente') DO NOTHING`,
          [
            randomUUID(),
            f.id,
            detalle,
            claveCorrida(corrida, p).slice(0, 80),
            p.tipo === 'lead' ? p.id : null,
            p.tipo === 'cliente' ? p.id : null,
            new Date(corrida).toISOString(),
            MAX_INTENTOS_DISPARADOR,
            ahora.toISOString(),
          ],
        );
        tocadas += r.rowCount ?? 0;
      }
      await this.db.query(`UPDATE disparadores SET ultima_corrida_cumplian = $2, ultima_corrida_tocadas = $3 WHERE id = $1`, [f.id, personas.length, tocadas]);
      this.log.log(`regla ${f.id}: corrida con ${tocadas} de ${personas.length} personas`);
      nuevas += tocadas;
    }
    return nuevas;
  }

  /** Encola los disparos (ON CONFLICT: lo ya disparado no se repite). Devuelve cuántos nuevos. */
  private async encolar(disparos: readonly Disparo[], ahora: Date, tope = Number.POSITIVE_INFINITY): Promise<number> {
    let nuevas = 0;
    for (const disparo of disparos) {
      if (nuevas >= tope) break;
      const d = disparo.disparador;
      const r = await this.db.query(
        `INSERT INTO disparador_ejecuciones (id, cuenta_id, disparador_id, nombre, condicion, accion, detalle, chatwoot_conversacion_id, clave,
           max_intentos, proximo_intento_en, creado_en, actualizado_en)
         SELECT $1, d.cuenta_id, d.id, d.nombre, d.condicion, d.accion, $3, $4, $5, $6, $7, $7, $7
         FROM disparadores d WHERE d.id = $2 AND d.activo
         ON CONFLICT (disparador_id, chatwoot_conversacion_id, clave) DO NOTHING`,
        [randomUUID(), d.id, disparo.detalle.slice(0, 120), disparo.conversacionId, disparo.clave.slice(0, 80), MAX_INTENTOS_DISPARADOR, ahora.toISOString()],
      );
      nuevas += r.rowCount ?? 0;
    }
    if (nuevas > 0) this.log.log(`disparadores: ${nuevas} nuevas en la cola`);
    return nuevas;
  }

  private async procesar(ahora: Date, resumen: ResumenDisparadores): Promise<void> {
    // Tope: una que se quedó sin intentos (el proceso murió en el último) no vuelve a intentarse.
    const sinIntentos = await this.db.query(
      `UPDATE disparador_ejecuciones SET estado = 'fallida', terminado_en = $1, actualizado_en = $1,
         ultimo_error = coalesce(ultimo_error, 'Sin respuesta en el último intento.')
       WHERE estado = 'pendiente' AND intentos >= max_intentos AND proximo_intento_en <= $1`,
      [ahora.toISOString()],
    );
    resumen.fallidas += sinIntentos.rowCount ?? 0;
    // Reclamar: sube el intento y programa el siguiente ANTES de ejecutar.
    const lote = await this.db.query<FilaEjecucion>(
      `UPDATE disparador_ejecuciones e
       SET intentos = e.intentos + 1,
           proximo_intento_en = $1::timestamptz + least($3::double precision, $2::double precision * power(2, e.intentos)) * interval '1 millisecond',
           actualizado_en = $1
       WHERE e.id IN (
         SELECT id FROM disparador_ejecuciones
         WHERE estado = 'pendiente' AND proximo_intento_en <= $1 AND intentos < max_intentos
         ORDER BY proximo_intento_en, creado_en, id
         LIMIT $4
         FOR UPDATE SKIP LOCKED)
       RETURNING e.id, e.cuenta_id, e.disparador_id, e.condicion, e.chatwoot_conversacion_id, e.lead_id, e.cliente_id,
         date_trunc('milliseconds', e.etapa_desde) AS etapa_desde, e.intentos, e.max_intentos, e.rama, e.pasos, e.creado_en`,
      [ahora.toISOString(), ESPERA_BASE_DISPARADOR_MS, ESPERA_MAX_DISPARADOR_MS, LOTE_DISPARADORES],
    );
    for (const fila of lote.rows) {
      try {
        await this.hacer(fila, ahora);
        await this.terminar(fila.id, 'hecha', null, ahora);
        resumen.hechas += 1;
      } catch (error) {
        const mensaje = recortar((error as Error).message || 'Error desconocido.');
        if (error instanceof Omitir) {
          await this.terminar(fila.id, 'omitida', mensaje, ahora);
          resumen.omitidas += 1;
        } else if (Number(fila.intentos) >= Number(fila.max_intentos)) {
          await this.terminar(fila.id, 'fallida', mensaje, ahora);
          resumen.fallidas += 1;
          this.log.warn(`Disparo ${fila.id} fallido tras ${fila.intentos} intentos: ${mensaje}`);
        } else {
          await this.db.query(`UPDATE disparador_ejecuciones SET ultimo_error = $2, actualizado_en = $3 WHERE id = $1`, [fila.id, mensaje, ahora.toISOString()]);
          resumen.reintentos += 1;
        }
      }
    }
  }

  /**
   * Cierra una ejecución que este motor reclamó. Si mientras se hacía alguien cambió, pausó o borró la regla, la
   * ejecución ya quedó «omitida» («La regla cambió antes de ejecutarse»); pero si se hizo, el registro dice «hecha» (con
   * la nota de que fue con la versión anterior), porque lo hecho no se deshace. Un fallo o una omisión no pisan la
   * cancelación.
   */
  private async terminar(id: string, estado: 'hecha' | 'fallida' | 'omitida', error: string | null, ahora: Date): Promise<void> {
    if (estado === 'hecha') {
      await this.db.query(
        `UPDATE disparador_ejecuciones
         SET estado = 'hecha', ultimo_error = CASE WHEN estado = 'omitida' THEN $3 ELSE NULL END, terminado_en = $2, actualizado_en = $2
         WHERE id = $1 AND estado IN ('pendiente', 'omitida')`,
        [id, ahora.toISOString(), HECHA_CON_LA_VERSION_ANTERIOR],
      );
      return;
    }
    await this.db.query(
      `UPDATE disparador_ejecuciones SET estado = $2, ultimo_error = $3, terminado_en = $4, actualizado_en = $4 WHERE id = $1 AND estado = 'pendiente'`,
      [id, estado, error, ahora.toISOString()],
    );
  }

  /**
   * Lo que hace el disparador, tal como está AHORA (si se apagó o se borró, no se hace):
   * 1. «En una etapa»: vuelve a mirar que siga en la misma estancia (si no, «omitida»).
   * 2. La rama: si no tiene condiciones de «y además» o se cumplen, `si`; si no, `si_no` cuando hay algo que hacer en ese
   *    caso (si no, «omitida»). Se fija la primera vez: un reintento no cambia de rama.
   * 3. Las acciones de la rama, en orden. Una que no se puede hacer queda «omitida» con su motivo y se sigue con la
   *    siguiente; una que falla se reintenta (la ejecución entera, sin repetir lo ya hecho: `pasos`). Si ninguna se hizo,
   *    la ejecución queda «omitida» con los motivos.
   */
  private async hacer(fila: FilaEjecucion, ahora: Date): Promise<void> {
    const r = fila.disparador_id
      ? await this.db.query<FilaAccion>(
          `SELECT activo, nombre, creado_por, activado_por, accion, pipeline_id, etapa_id, etiqueta, equipo_chatwoot_id, equipo_nombre, nota, etapa_condicion_id,
             salvo_etiqueta, condiciones, combinar, acciones, acciones_si_no
           FROM disparadores WHERE id = $1 AND cuenta_id = $2`,
          [fila.disparador_id, fila.cuenta_id],
        )
      : null;
    const d = r?.rows[0];
    if (!d || !d.activo) throw new Omitir('El disparador se apagó o se borró antes de ejecutarse.');
    const acciones = accionesGuardadas(d.acciones, d);
    const accionesSiNo = accionesGuardadas(d.acciones_si_no);
    const condiciones = condicionesGuardadas(d.condiciones);
    const sujeto =
      fila.condicion === 'en_etapa'
        ? await this.sujetoEnEtapa(fila, d, [...acciones, ...accionesSiNo], condiciones)
        : esProgramada(fila.condicion)
          ? await this.sujetoDeCorrida(fila, [...acciones, ...accionesSiNo], condiciones)
          : this.sujetoDeConversacion(Number(fila.chatwoot_conversacion_id));

    let rama = fila.rama;
    if (!rama) {
      const hechos = condiciones.length > 0 ? await this.hechos(fila.cuenta_id, sujeto, condiciones) : null;
      rama = ramaQueToca(null, condiciones, d.combinar ?? 'y', hechos, accionesSiNo.length > 0);
      if (!rama) throw new Omitir(esProgramada(fila.condicion) ? 'Al llegar su turno ya no cumplía las condiciones: no se hizo nada.' : 'No se cumplen las condiciones: no se hizo nada.');
      await this.db.query(`UPDATE disparador_ejecuciones SET rama = $2 WHERE id = $1`, [fila.id, rama]);
    }

    const lista = rama === 'si' ? acciones : accionesSiNo;
    const pasos = [...pasosGuardados(fila.pasos)];
    let hechas = 0;
    for (let i = 0; i < lista.length; i++) {
      const a = lista[i]!;
      const previo = pasos[i];
      if (previo && previo.tipo === a.tipo && previo.estado !== 'error') {
        if (previo.estado === 'hecha') hechas += 1;
        continue;
      }
      try {
        const detalle = await this.paso(a, i + 1, rama, fila, d, sujeto, ahora);
        pasos[i] = { orden: i + 1, tipo: a.tipo, estado: 'hecha', detalle };
        hechas += 1;
      } catch (error) {
        pasos[i] = { orden: i + 1, tipo: a.tipo, estado: error instanceof Omitir ? 'omitida' : 'error', detalle: recortar((error as Error).message || 'Error desconocido.', PASO_MAX) };
        await this.guardarPasos(fila.id, pasos, ahora);
        if (!(error instanceof Omitir)) throw error;
        continue;
      }
      await this.guardarPasos(fila.id, pasos, ahora);
    }
    if (hechas === 0) throw new Omitir([...new Set(pasos.map(p => p.detalle))].join(' · ') || 'No había nada que hacer.');
  }

  private async guardarPasos(id: string, pasos: readonly PasoEjecucionVista[], ahora: Date): Promise<void> {
    await this.db.query(`UPDATE disparador_ejecuciones SET pasos = $2::jsonb, actualizado_en = $3 WHERE id = $1`, [id, JSON.stringify(pasos), ahora.toISOString()]);
  }

  /** Mensaje o condición: la conversación es la del disparo; la persona se busca solo si hace falta. */
  private sujetoDeConversacion(conversacionId: number): Sujeto {
    const c = this.lectura.conversacion(conversacionId);
    return { conversacionId, lineaId: c?.bandejaId ?? null, etiquetas: c?.etiquetas ?? [], persona: undefined };
  }

  /**
   * «En una etapa», al vencer el plazo: vuelve a mirar dónde está la persona (y, si hace falta, su conversación) y solo
   * entonces actúa. Si salió de la etapa, volvió a entrar después o su conversación tiene la etiqueta de excepción,
   * «omitida» con el motivo. Mover no necesita conversación; etiqueta, equipo y nota van a la más reciente.
   */
  private async sujetoEnEtapa(fila: FilaEjecucion, d: FilaAccion, acciones: readonly AccionGuardada[], condiciones: readonly CondicionExtraValidada[]): Promise<Sujeto> {
    const persona: PersonaPipeline = fila.lead_id ? { tipo: 'lead', id: fila.lead_id } : { tipo: 'cliente', id: fila.cliente_id! };
    const etapaId = d.etapa_condicion_id!;
    const posicion = await this.db.query<{ movido_en: Date | string }>(
      `SELECT date_trunc('milliseconds', movido_en) AS movido_en FROM pipeline_posiciones
       WHERE cuenta_id = $1 AND ${persona.tipo === 'lead' ? 'lead_id' : 'cliente_id'} = $2 AND etapa_id = $3
       ORDER BY movido_en DESC LIMIT 1`,
      [fila.cuenta_id, persona.id, etapaId],
    );
    const actual = posicion.rows[0] ? { etapaId, movidoEn: new Date(posicion.rows[0].movido_en).getTime() } : null;
    const necesitaConversacion =
      d.salvo_etiqueta !== null ||
      condiciones.some(c => c.tipo === 'tiene_etiqueta' || c.tipo === 'no_tiene_etiqueta') ||
      acciones.some(a => a.tipo === 'etiqueta' || a.tipo === 'equipo' || a.tipo === 'nota' || (a.tipo === 'webhook' && (a.campos ?? []).some(c => c === 'conversacion' || c === 'linea')));
    let conversacion: ConversacionDerivada | null = null;
    if (necesitaConversacion && actual) {
      if (!this.lectura.estado().disponible) throw new Error('El CRM no ha podido leer Chatwoot: se reintenta solo.');
      conversacion = conversacionMasReciente(this.lectura.todas(), persona, await this.telefonoHash(persona));
    }
    const motivo = motivoParaNoEjecutar(
      { etapaId, etapaDesde: new Date(fila.etapa_desde!).getTime(), salvoEtiqueta: d.salvo_etiqueta },
      actual,
      necesitaConversacion ? (conversacion?.etiquetas ?? []) : null,
    );
    if (motivo) throw new Omitir(motivo);
    if (conversacion) {
      await this.db.query(`UPDATE disparador_ejecuciones SET chatwoot_conversacion_id = $2 WHERE id = $1`, [fila.id, conversacion.id]);
    }
    return { conversacionId: conversacion?.id ?? null, lineaId: conversacion?.bandejaId ?? null, etiquetas: conversacion?.etiquetas ?? [], persona };
  }

  /**
   * Una regla de fecha u hora: la persona de la corrida. Su conversación (la más reciente) se busca solo si una condición
   * mira etiquetas o una acción la necesita (etiqueta, equipo, nota, quitar una etiqueta, o un aviso con la conversación
   * o la línea); sin lectura de Chatwoot, se reintenta.
   */
  private async sujetoDeCorrida(fila: FilaEjecucion, acciones: readonly AccionGuardada[], condiciones: readonly CondicionExtraValidada[]): Promise<Sujeto> {
    const persona: PersonaPipeline = fila.lead_id ? { tipo: 'lead', id: fila.lead_id } : { tipo: 'cliente', id: fila.cliente_id! };
    const necesitaConversacion =
      miraEtiquetas(condiciones) ||
      acciones.some(
        a =>
          a.tipo === 'etiqueta' ||
          a.tipo === 'equipo' ||
          a.tipo === 'nota' ||
          (a.tipo === 'cambiar_dato' && a.campo === 'quitar_etiqueta') ||
          (a.tipo === 'webhook' && (a.campos ?? []).some(c => c === 'conversacion' || c === 'linea')),
      );
    let conversacion: ConversacionDerivada | null = null;
    if (necesitaConversacion) {
      if (!this.lectura.estado().disponible) throw new Error('El CRM no ha podido leer Chatwoot: se reintenta solo.');
      conversacion = conversacionMasReciente(this.lectura.todas(), persona, await this.telefonoHash(persona));
      if (conversacion) await this.db.query(`UPDATE disparador_ejecuciones SET chatwoot_conversacion_id = $2 WHERE id = $1`, [fila.id, conversacion.id]);
    }
    return { conversacionId: conversacion?.id ?? null, lineaId: conversacion?.bandejaId ?? null, etiquetas: conversacion?.etiquetas ?? [], persona };
  }

  /** La persona del sujeto; la de una conversación se busca la primera vez que hace falta. */
  private async personaDe(cuentaId: string, s: Sujeto): Promise<PersonaPipeline | null> {
    if (s.persona === undefined) {
      s.persona = s.conversacionId === null ? null : ((await this.personas.resolver(cuentaId, s.conversacionId)).persona ?? null);
    }
    return s.persona;
  }

  /** Dónde está la persona (una persona está en un solo pipeline de la cuenta). */
  private async posicionDe(cuentaId: string, persona: PersonaPipeline): Promise<{ pipelineId: string; etapaId: string } | null> {
    const r = await this.db.query<{ pipeline_id: string; etapa_id: string }>(
      `SELECT pipeline_id, etapa_id FROM pipeline_posiciones WHERE cuenta_id = $1 AND ${persona.tipo === 'lead' ? 'lead_id' : 'cliente_id'} = $2 LIMIT 1`,
      [cuentaId, persona.id],
    );
    const f = r.rows[0];
    return f ? { pipelineId: f.pipeline_id, etapaId: f.etapa_id } : null;
  }

  private async temperaturaDe(persona: PersonaPipeline | null): Promise<NivelLead | null> {
    if (!persona || persona.tipo !== 'lead') return null;
    const r = await this.db.query<{ nivel: NivelLead | null }>(`SELECT nivel FROM lead_scores WHERE lead_id = $1`, [persona.id]);
    return r.rows[0]?.nivel ?? null;
  }

  /** Lo que miran las condiciones de «y además»: solo lo que piden (sin persona, ni etapa ni temperatura). */
  private async hechos(cuentaId: string, s: Sujeto, condiciones: readonly CondicionExtraValidada[]): Promise<HechosCondicion> {
    const pide = (t: CondicionExtraValidada['tipo']) => condiciones.some(c => c.tipo === t);
    const persona = pide('etapa') || pide('temperatura') ? await this.personaDe(cuentaId, s) : null;
    return {
      etapaId: pide('etapa') && persona ? ((await this.posicionDe(cuentaId, persona))?.etapaId ?? null) : null,
      etiquetas: s.etiquetas,
      temperatura: pide('temperatura') ? await this.temperaturaDe(persona) : null,
    };
  }

  /** Una acción. Devuelve el detalle para el registro; `Omitir` si no se puede hacer, cualquier otro error se reintenta. */
  private async paso(a: AccionGuardada, orden: number, rama: RamaDisparador, fila: FilaEjecucion, d: FilaAccion, s: Sujeto, ahora: Date): Promise<string> {
    switch (a.tipo) {
      case 'mover_etapa': {
        const persona = await this.personaDe(fila.cuenta_id, s);
        if (!persona) throw new Omitir('El contacto de la conversación no tiene ficha en el CRM.');
        await this.moverDeEtapa(fila, a, persona, s.conversacionId, d.nombre);
        return 'Se movió de etapa.';
      }
      case 'etiqueta':
        if (s.conversacionId === null) throw new Omitir('La persona no tiene conversación en Chatwoot.');
        if (!this.chatwoot.configurada()) throw new Error('Chatwoot no está conectado al CRM.');
        await this.chatwoot.cambiarEtiquetas(s.conversacionId, [], [a.etiqueta!]);
        return `Se puso la etiqueta «${a.etiqueta}».`;
      case 'equipo':
        if (s.conversacionId === null) throw new Omitir('La persona no tiene conversación en Chatwoot.');
        await this.pasarAEquipo(a, s.conversacionId);
        return 'Se pasó al equipo.';
      case 'nota':
        if (s.conversacionId === null) throw new Omitir('La persona no tiene conversación en Chatwoot.');
        await this.notas.notaPrivada(s.conversacionId, `Disparador «${d.nombre}»: ${a.nota}`);
        return 'Se dejó la nota interna.';
      case 'webhook':
        return this.avisar(a, orden, rama, fila, d, s, ahora);
      case 'plantilla': {
        // Por el envío de campañas de siempre: aquí solo se suma la persona; las reglas de envío las aplica la campaña.
        const persona = await this.personaDe(fila.cuenta_id, s);
        if (!persona) throw new Omitir('El contacto de la conversación no tiene ficha en el CRM.');
        if (!this.campanas) throw new Omitir('El envío de WhatsApp no está disponible en este servidor.');
        const r = await this.campanas.encolarDesdeRegla({
          cuentaId: fila.cuenta_id,
          campanaId: a.campanaId!,
          persona,
          disparadorId: fila.disparador_id!,
          porUsuarioId: d.activado_por ?? d.creado_por,
        });
        if (r.resultado === 'ya_estaba') throw new Omitir(`Ya tenía el WhatsApp de «${a.campanaNombre ?? 'el mensaje'}» (enviado o pendiente): no se repite.`);
        if (r.resultado === 'no') throw new Omitir(r.motivo);
        return `Quedó para recibir el WhatsApp de «${a.campanaNombre ?? 'el mensaje'}»: sale en el horario de envío, solo si autorizó mensajes.`;
      }
      case 'asignar':
        return this.asignar(a, fila, d, s);
      case 'tarea':
        return this.crearTarea(a, orden, fila, d, s, ahora);
      case 'cambiar_dato':
        return this.cambiarDato(a, fila, d, s);
    }
  }

  /**
   * «Asignar a una persona»: a la elegida, o a quien menos leads abiertos tenga hoy del equipo (y solo si no tiene
   * asesora). Solo leads. Con conversación, también en Chatwoot, sin quitársela nunca a otra persona que ya la tiene.
   */
  private async asignar(a: AccionGuardada, fila: FilaEjecucion, d: FilaAccion, s: Sujeto): Promise<string> {
    const persona = await this.personaDe(fila.cuenta_id, s);
    if (!persona) throw new Omitir('El contacto de la conversación no tiene ficha en el CRM.');
    if (persona.tipo !== 'lead') throw new Omitir('Es cliente: la regla asigna asesora solo a leads.');
    if (!this.asesoras) throw new Omitir('Asignar no está disponible en este servidor.');
    const candidatas = a.usuarioId ? [a.usuarioId] : a.equipoCrmId ? await candidatasDeEquipo(this.db, fila.cuenta_id, a.equipoCrmId) : [];
    try {
      const r = await this.asesoras.asignarPorRegla(fila.cuenta_id, persona.id, candidatas, { id: fila.disparador_id!, nombre: d.nombre, soloSinAsesora: !a.usuarioId });
      if (r.resultado === 'no') throw new Omitir(r.motivo);
      return `Se asignó a ${r.asesora.nombre}${r.enChatwoot ? ' (también su conversación en Chatwoot)' : ''}.`;
    } catch (error) {
      if (NO_SE_PUEDE(error)) throw new Omitir((error as Error).message);
      throw error;
    }
  }

  /** «Crear una tarea»: dentro de N días, de su asesora, del equipo o de una persona. Una por ejecución y paso. */
  private async crearTarea(a: AccionGuardada, orden: number, fila: FilaEjecucion, d: FilaAccion, s: Sujeto, ahora: Date): Promise<string> {
    const persona = await this.personaDe(fila.cuenta_id, s);
    if (!persona) throw new Omitir('El contacto de la conversación no tiene ficha en el CRM.');
    if (!this.tareas) throw new Omitir('Las tareas no están disponibles en este servidor.');
    const responsable =
      a.responsable === 'persona' ? (a.usuarioId ? { id: a.usuarioId, nombre: a.usuarioNombre ?? 'la persona elegida' } : null) : a.responsable === 'equipo' ? null : await asesoraDe(this.db, fila.cuenta_id, persona);
    try {
      const r = await this.tareas.crearPorRegla(
        fila.cuenta_id,
        persona.tipo,
        persona.id,
        { titulo: a.titulo ?? 'Tarea', dias: Number(a.dias ?? 0), responsableId: responsable?.id ?? null, reglaNombre: d.nombre, ejecucionId: fila.id, paso: orden },
        ahora,
      );
      const de = r.responsableId && responsable ? `, de ${responsable.nombre}` : ', para cualquiera del equipo';
      return r.nueva ? `Se creó la tarea para el ${r.fecha.split('-').reverse().join('/')}${de}.` : 'La tarea ya estaba creada.';
    } catch (error) {
      if (NO_SE_PUEDE(error)) throw new Omitir((error as Error).message);
      throw error;
    }
  }

  /** «Cambiar un dato» de la lista blanca; quitar una etiqueta va por Chatwoot, en su conversación. */
  private async cambiarDato(a: AccionGuardada, fila: FilaEjecucion, d: FilaAccion, s: Sujeto): Promise<string> {
    if (a.campo === 'quitar_etiqueta') {
      if (s.conversacionId === null) throw new Omitir('La persona no tiene conversación en Chatwoot.');
      if (!s.etiquetas.includes(a.valor ?? '')) throw new Omitir(`No tenía la etiqueta «${a.valor}».`);
      if (!this.chatwoot.configurada()) throw new Error('Chatwoot no está conectado al CRM.');
      await this.chatwoot.cambiarEtiquetas(s.conversacionId, [a.valor!], []);
      return `Se quitó la etiqueta «${a.valor}».`;
    }
    const persona = await this.personaDe(fila.cuenta_id, s);
    if (!persona) throw new Omitir('El contacto de la conversación no tiene ficha en el CRM.');
    if (!this.datos || !a.campo || !a.valor) throw new Omitir('Cambiar datos no está disponible en este servidor.');
    const r = await this.datos.aplicar(fila.cuenta_id, persona, a.campo, a.valor, { id: fila.disparador_id!, nombre: d.nombre });
    if (r.resultado === 'no') throw new Omitir(r.motivo);
    return r.detalle;
  }

  /**
   * Avisar a otro sistema: `POST` https firmado con la clave del disparador (HMAC-SHA256, `X-CRM-Firma`), con
   * `X-CRM-Idempotencia` = ejecución y paso (un reintento lleva la misma), y un cuerpo con solo identificadores: el
   * disparador, la ejecución y lo que el negocio eligió (`cuerpoAvisoDisparador`). La salida es la de las acciones de
   * etapa (`enviarWebhookSeguro`): nunca a la red interna y sin seguir redirecciones.
   */
  private async avisar(a: AccionGuardada, orden: number, rama: RamaDisparador, fila: FilaEjecucion, d: FilaAccion, s: Sujeto, ahora: Date): Promise<string> {
    if (!this.webhook || !this.cifrador) throw new Omitir('El aviso a otros sistemas no está disponible en este servidor.');
    if (!a.url || !a.secretoCifrado) throw new Omitir('Al aviso le falta la dirección o la clave: bórralo y créalo de nuevo.');
    let secreto: string;
    try {
      secreto = this.cifrador.descifrar(a.secretoCifrado);
    } catch {
      throw new Omitir('No se pudo leer la clave del aviso: bórralo y créalo de nuevo.');
    }
    const campos = a.campos ?? [];
    const persona = campos.some(c => c === 'persona' || c === 'etapa' || c === 'temperatura') ? await this.personaDe(fila.cuenta_id, s) : null;
    const datos = cuerpoAvisoDisparador(campos, {
      ejecucionId: fila.id,
      disparadorId: fila.disparador_id!,
      disparadorNombre: d.nombre,
      rama,
      paso: orden,
      ocurridoEn: new Date(fila.creado_en).toISOString(),
      conversacionId: s.conversacionId,
      persona,
      etapa: campos.includes('etapa') && persona ? await this.posicionDe(fila.cuenta_id, persona) : null,
      lineaId: s.lineaId,
      temperatura: campos.includes('temperatura') ? await this.temperaturaDe(persona) : null,
    });
    const estado = await enviarWebhookSeguro(this.webhook, {
      url: a.url,
      evento: 'disparador',
      idempotencia: `${fila.id}:${orden}`,
      datos,
      ahora,
      secreto,
      agente: 'CRM-Negocio/disparadores',
    });
    return `Respondió ${estado}.`;
  }

  private async moverDeEtapa(fila: FilaEjecucion, a: AccionGuardada, persona: PersonaPipeline, conversacion: number | null, nombre: string): Promise<void> {
    try {
      await this.mover.moverPorDisparador({
        cuentaId: fila.cuenta_id,
        pipelineId: a.pipelineId!,
        etapaId: a.etapaId!,
        persona,
        conversacionId: conversacion,
        disparadorId: fila.disparador_id!,
        disparadorNombre: nombre,
      });
    } catch (error) {
      if (NO_SE_PUEDE(error)) throw new Omitir((error as Error).message);
      throw error;
    }
  }

  /**
   * Pasar a un equipo de Chatwoot sin cambiar cómo atiende la IA: si el equipo asigna solo a una persona, Chatwoot la
   * pondría (`assignment_handler.rb`, v4.17.1) y la IA dejaría de confirmar citas en esa conversación; y si ya la tiene
   * una persona que no es del equipo, Chatwoot se la quitaría. En los dos casos, «omitida» con el motivo.
   */
  private async pasarAEquipo(a: AccionGuardada, conversacion: number): Promise<void> {
    if (!this.chatwoot.configurada()) throw new Error('Chatwoot no está conectado al CRM.');
    const equipo = (await this.chatwoot.equipos()).find(e => e.id === Number(a.equipoId));
    if (!equipo) throw new Omitir('El equipo ya no existe en Chatwoot.');
    if (equipo.asignaSolo) throw new Omitir(`El equipo «${equipo.nombre}» ahora asigna solo a una persona: no se pasa, para no cambiar cómo atiende la IA.`);
    if (this.lectura.conversacion(conversacion)?.asignadaA) throw new Omitir('La conversación ya la tiene una persona: no se cambia de equipo.');
    await this.chatwoot.asignarEquipo(conversacion, equipo.id);
  }

  //****  Apoyo  ****//

  /** El HMAC del teléfono de la persona, para encontrar su conversación si no tiene la ficha enlazada. */
  private async telefonoHash(persona: PersonaPipeline): Promise<string | null> {
    const r = await this.db.query<{ telefono_hash: string | null }>(
      `SELECT telefono_hash FROM ${persona.tipo === 'lead' ? 'leads' : 'clientes'} WHERE id = $1`,
      [persona.id],
    );
    return r.rows[0]?.telefono_hash ?? null;
  }

  /** La cuenta del negocio: la activa más antigua (la regla del receptor de Chatwoot). */
  private async cuentaNegocio(): Promise<string | null> {
    const r = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`);
    return r.rows[0]?.id ?? null;
  }

  private async activos(cuentaId: string, condicion?: CondicionDisparador): Promise<DisparadorMotor[]> {
    const r = await this.db.query<FilaMotor>(
      `SELECT id, cuenta_id, nombre, condicion, palabras, modo_palabras, lineas, horas, temperatura, origen, etapa_condicion_id, salvo_etiqueta,
         una_vez, accion, activo_desde
       FROM disparadores WHERE cuenta_id = $1 AND activo ${condicion ? 'AND condicion = $2' : ''} ORDER BY creado_en, id`,
      condicion ? [cuentaId, condicion] : [cuentaId],
    );
    return r.rows.map(f => ({
      id: f.id,
      cuentaId: f.cuenta_id,
      nombre: f.nombre,
      condicion: f.condicion,
      palabras: arregloDe(f.palabras),
      modoPalabras: f.modo_palabras,
      lineas: arregloDe(f.lineas).map(Number),
      horas: f.horas === null ? null : Number(f.horas),
      temperatura: f.temperatura,
      origen: f.origen,
      etapaCondicionId: f.etapa_condicion_id,
      salvoEtiqueta: f.salvo_etiqueta,
      unaVez: f.una_vez,
      accion: f.accion,
      activoDesde: new Date(f.activo_desde).getTime(),
    }));
  }

  /** El lead de cada conversación (por su ficha o por su teléfono), con su temperatura y su canal. Sin demos ni convertidos. */
  private async leadsDe(cuentaId: string, conversaciones: readonly ConversacionDerivada[]): Promise<Map<number, { nivel: NivelLead | null; canal: string | null }>> {
    const ids = [...new Set(conversaciones.filter(c => c.ficha?.tipo === 'lead').map(c => c.ficha!.id))];
    const hashes = [...new Set(conversaciones.map(c => c.identidadHash).filter((h): h is string => Boolean(h)))];
    const salida = new Map<number, { nivel: NivelLead | null; canal: string | null }>();
    if (ids.length === 0 && hashes.length === 0) return salida;
    const r = await this.db.query<{ id: string; telefono_hash: string | null; canal: string | null; nivel: NivelLead | null }>(
      `SELECT l.id, l.telefono_hash, l.canal, s.nivel
       FROM leads l LEFT JOIN lead_scores s ON s.lead_id = l.id
       WHERE l.cuenta_id = $1 AND l.cliente_id IS NULL AND NOT l.es_demo
         AND (l.id::text = ANY($2::text[]) OR l.telefono_hash = ANY($3::text[]))`,
      [cuentaId, ids, hashes],
    );
    const porId = new Map(r.rows.map(f => [String(f.id).toLowerCase(), f]));
    const porHash = new Map(r.rows.filter(f => f.telefono_hash).map(f => [f.telefono_hash!, f]));
    for (const c of conversaciones) {
      const f = (c.ficha?.tipo === 'lead' ? porId.get(c.ficha.id.toLowerCase()) : undefined) ?? (c.identidadHash ? porHash.get(c.identidadHash) : undefined);
      if (f) salida.set(c.id, { nivel: f.nivel ?? null, canal: f.canal ?? null });
    }
    return salida;
  }
}

function aCondicion(c: ConversacionDerivada, leads: ReadonlyMap<number, { nivel: NivelLead | null; canal: string | null }>): ConversacionCondicion {
  return {
    id: c.id,
    bandejaId: c.bandejaId,
    estado: c.estado,
    creadaEn: c.creadaEn,
    ultimaActividad: c.ultimaActividad,
    ultimoEntrante: c.ultimoEntrante,
    ultimoNegocio: c.ultimoNegocio,
    anuncio: Boolean(c.anuncio),
    lead: leads.get(c.id) ?? null,
  };
}

function recortar(texto: string, maximo = ERROR_MAX): string {
  return texto.length > maximo ? `${texto.slice(0, maximo - 1)}…` : texto;
}
