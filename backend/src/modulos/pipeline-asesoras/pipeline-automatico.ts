import { sqlLeadSinCerrar } from '../crm/lead-activo';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import { ErrorConflicto } from '../../nucleo/errores-http';
import type { ConversacionDerivada } from '../crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { CasosPipelineAsesoras } from './casos-pipeline-asesoras';
import { estadoInterruptor } from './interruptores-automatizacion';
import {
  corteSeguimiento,
  decidir,
  entraEnSeguimiento,
  esReglaEtapa,
  senalesDe,
  SIN_SENALES_CRM,
  type PosicionVista,
  type ReglaDestino,
  type ReglaEtapa,
  type SenalesConversacion,
  type SenalesCrm,
} from './reglas-pipeline-automatico';

/**
 * El pipeline automático (frente PIPELINE-AUTO; decisiones del equipo del
 * ). Desde nadie podía meter personas en el pipeline (se
 * retiró la pestaña «Pipeline asesoras»): esto las coloca solo.
 *
 * **Una reconciliación, no eventos** (el patrón de `crm/etiquetas-temperatura.ts`).
 * Cada {@link CADA_MS}, sobre la foto en memoria del `SincronizadorChatwoot`
 * (bandejas de `CHATWOOT_BANDEJAS_CRM`, releída cada 15 s) y lo que dice el
 * CRM (bajas, reservas de la IA), calcula la etapa de cada lead con una
 * conversación y mueve SOLO donde hay diferencia, siempre por
 * `CasosPipelineAsesoras.moverAutomatico` → `moverNucleo` (historial,
 * auditoría, una persona en un solo pipeline, choque con otro movimiento).
 * Las reglas, puras, están en `reglas-pipeline-automatico.ts`.
 *
 * - **Idempotente:** una vuelta sin cambios no mueve nada (dos vueltas
 *   seguidas: la segunda, cero).
 * - **Tope:** como mucho {@link TOPE_POR_VUELTA} movimientos por vuelta; el
 *   resto, en la siguiente. El seguimiento diario va aparte ({@link TOPE_SEGUIMIENTO}).
 * - **Seguimiento diario:** una vez al día, en la primera vuelta desde las
 *   07:00 del negocio, con el corte fijo de ese día (un reinicio la repite con
 *   el mismo resultado).
 * - **Lo manual se respeta:** lo que movió una persona (`fijada_a_mano`) solo
 *   se mueve con un avance claro; de ASesoría PROMO, asesorías més y
 *   Ventas Perdidos nunca se saca a nadie.
 * - **Choques:** si alguien la movió entre la foto y la escritura, el núcleo
 *   responde 409 y la vuelta sigue con la siguiente persona; la próxima vuelta
 *   la vuelve a mirar.
 * - **Privacidad:** el historial y la auditoría llevan solo ids y el código de
 *   la regla (`regla.motivo`); el registro, conteos. Nunca texto del cliente.
 *
 * **Quién entra** (decisión 1): la conversación más reciente de un lead sin
 * convertir (ni de demo) cuya identidad no es la de un cliente (la misma regla
 * que `PersonaDeConversacion`: cliente primero). Un lead que está en OTRO
 * pipeline no se toca (v-07: no se le traslada).
 *
 * Interruptor `CRM_PIPELINE_AUTO`: `apagado` (por defecto, vacío también),
 * `ensayo` (calcula y registra cuántas personas irían a cada etapa, sin mover)
 * o `encendido`. Corre en el proceso de la API (donde vive el sincronizador),
 * nunca en el worker.
 */

export const INTERRUPTOR_PIPELINE_AUTO = 'CRM_PIPELINE_AUTO';
export type ModoPipelineAuto = 'apagado' | 'ensayo' | 'encendido';

/** Cada cuánto se reconcilia (como las etiquetas de temperatura). */
export const CADA_MS = 60_000;
/** Movimientos por vuelta, como mucho (sin contar el seguimiento diario). */
export const TOPE_POR_VUELTA = 20;
/** Movimientos del seguimiento diario por vuelta, como mucho; si no cabe, sigue en la vuelta siguiente del mismo día. */
export const TOPE_SEGUIMIENTO = 200;

/**
 * El modo: `ensayo` lo pone solo el servidor; encendido o apagado lo decide el negocio en Pipeline › Automatizaciones,
 * con `CRM_PIPELINE_AUTO=apagado` como freno (180, `interruptores-automatizacion.ts`). Sin decisión del CRM: como siempre.
 */
export function modoPipelineAuto(entorno: NodeJS.ProcessEnv = process.env): ModoPipelineAuto | 'desconocido' {
  const estado = estadoInterruptor('pipeline_auto', entorno);
  if (estado.servidor === 'ensayo') return 'ensayo';
  if (estado.servidor === 'desconocido') return 'desconocido';
  return estado.encendido ? 'encendido' : 'apagado';
}

export interface ResultadoPipelineAuto {
  estado: 'apagado' | 'sin_lectura' | 'sin_cuenta' | 'sin_reglas' | 'hecha' | 'en_curso';
  modo: ModoPipelineAuto;
  /** Movidos de verdad (encendido). */
  movidos: number;
  /** Lo que se movería (ensayo), o lo que quedó por el tope (encendido). */
  previstos: number;
  conflictos: number;
  fallidas: number;
  /** Personas miradas (leads con una conversación en las bandejas leídas). */
  personas: number;
  /** Por qué no se movió a quien no se movió (`igual`, `resuelta`, `fijada`, `sin_salida`, `en_seguimiento`, `sin_etapa`, `otro_pipeline`). */
  sinMover: Record<string, number>;
  /** Los movimientos (hechos o previstos) por `regla.motivo`. */
  porRegla: Record<string, number>;
  /** Dónde queda cada persona tras la vuelta (en ensayo, si se aplicara), por nombre de etapa. Sin posición y resuelta: no cuenta. */
  porEtapa: Record<string, number>;
  seguimiento: { evaluado: boolean; dia: string | null; movidos: number; previstos: number };
}

interface ConfiguracionPipeline {
  pipelineId: string;
  /** Regla de cada etapa con fila en `pipeline_etapa_auto`. */
  reglaDeEtapa: Map<string, ReglaEtapa>;
  /** La etapa de cada regla destino. */
  destinos: Map<ReglaDestino, string>;
  nombres: Map<string, string>;
}

interface Persona {
  leadId: string;
  conversacion: ConversacionDerivada;
  senales: SenalesConversacion;
  crm: SenalesCrm;
  /** `null`: sin posición. `otro`: está en otro pipeline. */
  actual: PosicionVista | 'otro' | null;
}

@Injectable()
export class PipelineAutomatico implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('PipelineAutomatico');
  private readonly avisados = new Set<string>();
  private temporizador: NodeJS.Timeout | null = null;
  private detenido = false;
  private enCurso: Promise<ResultadoPipelineAuto> | null = null;
  /** El día (zona del negocio) cuyo seguimiento ya se evaluó entero. Se pierde al reiniciar: la evaluación se repite con el mismo corte. */
  private seguimientoHecho: string | null = null;
  /** El último resumen del ensayo que se registró (para no repetirlo cada minuto). */
  private ultimoEnsayo = '';

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Configuracion) private readonly configuracion: Configuracion,
    @Inject(SincronizadorChatwoot) private readonly sincronizador: Pick<SincronizadorChatwoot, 'estado' | 'todas'>,
    @Inject(CasosPipelineAsesoras) private readonly casos: Pick<CasosPipelineAsesoras, 'moverAutomatico'>,
  ) {}

  onModuleInit(): void {
    // El sincronizador no corre en el worker: sin él no hay conversaciones.
    if (this.configuracion.modoProceso === 'worker') return;
    const modo = modoPipelineAuto();
    if (modo === 'desconocido') {
      this.log.warn(`${INTERRUPTOR_PIPELINE_AUTO} solo admite «apagado», «ensayo» o «encendido»: queda apagado.`);
      return;
    }
    // Siempre programado: encenderlo o apagarlo desde el CRM lo mira la vuelta siguiente (apagado, la vuelta no hace nada).
    if (modo !== 'apagado') this.log.log(`${INTERRUPTOR_PIPELINE_AUTO}=${modo}: el pipeline automático mira cada ${CADA_MS / 1000} s.`);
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

  /** Una vuelta. Nunca lanza: lo que falle queda en el registro, una vez. Nunca dos a la vez. */
  reconciliar(ahora: number = Date.now()): Promise<ResultadoPipelineAuto> {
    if (this.enCurso) return Promise.resolve(vacio('en_curso', 'apagado'));
    this.enCurso = this.vuelta(ahora)
      .catch(error => {
        this.avisar('inesperado', `La vuelta del pipeline automático falló: ${(error as Error).message}`);
        return { ...vacio('hecha', 'apagado'), fallidas: 1 };
      })
      .finally(() => {
        this.enCurso = null;
      });
    return this.enCurso;
  }

  private async vuelta(ahora: number): Promise<ResultadoPipelineAuto> {
    const modo = modoPipelineAuto();
    if (modo !== 'ensayo' && modo !== 'encendido') return vacio('apagado', 'apagado');
    // Sin una pasada buena del sincronizador no se sabe qué conversación es de quién.
    if (!this.sincronizador.estado().disponible) return vacio('sin_lectura', modo);
    const cuenta = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    const cuentaId = cuenta.rows[0]?.id;
    if (!cuentaId) return vacio('sin_cuenta', modo);
    const config = await this.configuracionPipeline(cuentaId);
    if (!config) return vacio('sin_reglas', modo);

    const personas = await this.personas(cuentaId, config);
    const r: ResultadoPipelineAuto = { ...vacio('hecha', modo), personas: personas.length };
    const contar = (mapa: Record<string, number>, clave: string) => (mapa[clave] = (mapa[clave] ?? 0) + 1);

    // 1. El embudo, cada minuto.
    for (const p of personas) {
      if (p.actual === 'otro') {
        contar(r.sinMover, 'otro_pipeline');
        continue;
      }
      const decision = decidir(p.actual, p.senales, p.crm, config.destinos);
      if (!decision.mover) {
        contar(r.sinMover, decision.razon);
        continue;
      }
      const regla = `${decision.regla}.${decision.motivo}`;
      if (modo === 'ensayo' || r.movidos >= TOPE_POR_VUELTA) {
        r.previstos += 1;
        contar(r.porRegla, regla);
        if (modo === 'ensayo') p.actual = { etapaId: decision.etapaId, regla: decision.regla, fijada: false, movidoEn: ahora };
        continue;
      }
      const hecho = await this.mover(cuentaId, config.pipelineId, p, decision.etapaId, regla, decision.tipo !== 'avance_claro', r);
      if (hecho) {
        r.movidos += 1;
        contar(r.porRegla, regla);
        p.actual = { etapaId: decision.etapaId, regla: decision.regla, fijada: false, movidoEn: ahora };
      }
    }

    // 2. El seguimiento diario, una vez al día desde las 07:00 del negocio (aparte del tope).
    const { dia, corte } = corteSeguimiento(ahora);
    const destinoSeguimiento = config.destinos.get('seguimiento_diario');
    if (ahora >= corte && this.seguimientoHecho !== dia && destinoSeguimiento !== undefined) {
      r.seguimiento = { evaluado: true, dia, movidos: 0, previstos: 0 };
      let completo = true;
      for (const p of personas) {
        if (p.actual === 'otro' || !entraEnSeguimiento(p.actual, p.senales, corte)) continue;
        const regla = 'seguimiento_diario.sin_respuesta_24h';
        if (modo === 'ensayo') {
          r.seguimiento.previstos += 1;
          contar(r.porRegla, regla);
          p.actual = { etapaId: destinoSeguimiento, regla: 'seguimiento_diario', fijada: false, movidoEn: ahora };
          continue;
        }
        if (r.seguimiento.movidos >= TOPE_SEGUIMIENTO) {
          completo = false;
          r.seguimiento.previstos += 1;
          continue;
        }
        const hecho = await this.mover(cuentaId, config.pipelineId, p, destinoSeguimiento, regla, true, r);
        if (hecho) {
          r.seguimiento.movidos += 1;
          contar(r.porRegla, regla);
          p.actual = { etapaId: destinoSeguimiento, regla: 'seguimiento_diario', fijada: false, movidoEn: ahora };
        } else completo = false; // un choque o un fallo: se vuelve a mirar en la vuelta siguiente (solo ese día)
      }
      // En ensayo no se marca: cada vuelta enseña lo que pasaría, también con el seguimiento.
      if (completo && modo === 'encendido') this.seguimientoHecho = dia;
    }

    // 3. Dónde queda cada persona (en ensayo, si se aplicara): conteos por nombre de etapa, sin nadie.
    for (const p of personas) {
      if (p.actual && p.actual !== 'otro') contar(r.porEtapa, config.nombres.get(p.actual.etapaId) ?? 'etapa sin nombre');
    }
    this.registrar(r);
    return r;
  }

  /** Mueve una persona. `true` si se movió; un choque o un fallo se cuentan y la vuelta sigue. */
  private async mover(cuentaId: string, pipelineId: string, p: Persona, etapaId: string, regla: string, soloSiAutomatica: boolean, r: ResultadoPipelineAuto): Promise<boolean> {
    try {
      const resultado = await this.casos.moverAutomatico({
        cuentaId,
        pipelineId,
        etapaId,
        leadId: p.leadId,
        conversacionId: p.conversacion.id,
        regla,
        desdeEtapaId: p.actual && p.actual !== 'otro' ? p.actual.etapaId : null,
        soloSiAutomatica,
      });
      this.resuelto('mover');
      return resultado.cambio;
    } catch (error) {
      if (error instanceof ErrorConflicto) {
        r.conflictos += 1;
        return false;
      }
      r.fallidas += 1;
      // El id de la conversación y la regla; nada del cliente.
      this.avisar('mover', `No se pudo mover la conversación ${p.conversacion.id} (${regla}): ${(error as Error).message}`);
      return false;
    }
  }

  /**
   * El pipeline con reglas automáticas de la cuenta (`pipeline_etapa_auto`):
   * uno solo, activo y de leads. Si hay reglas en más de uno, no se hace nada
   * (se avisa): no se adivina cuál.
   */
  private async configuracionPipeline(cuentaId: string): Promise<ConfiguracionPipeline | null> {
    const filas = await this.db.query<{ etapa_id: string; regla: string; pipeline_id: string }>(
      `SELECT a.etapa_id, a.regla, a.pipeline_id
       FROM pipeline_etapa_auto a JOIN pipelines p ON p.id = a.pipeline_id
       WHERE p.cuenta_id = $1 AND p.activo AND p.tipo_persona = 'lead'`,
      [cuentaId],
    );
    const pipelines = [...new Set(filas.rows.map(f => f.pipeline_id))];
    if (pipelines.length === 0) {
      this.avisar('sin_reglas', 'Ningún pipeline activo de leads tiene reglas automáticas (pipeline_etapa_auto): no se mueve a nadie.');
      return null;
    }
    if (pipelines.length > 1) {
      this.avisar('varios', `${pipelines.length} pipelines tienen reglas automáticas: no se mueve a nadie hasta que quede uno.`);
      return null;
    }
    this.resuelto('sin_reglas');
    this.resuelto('varios');
    const pipelineId = pipelines[0]!;
    const reglaDeEtapa = new Map<string, ReglaEtapa>();
    const destinos = new Map<ReglaDestino, string>();
    for (const f of filas.rows) {
      if (!esReglaEtapa(f.regla)) continue;
      reglaDeEtapa.set(f.etapa_id, f.regla);
      if (f.regla !== 'manual' && f.regla !== 'manual_sin_salida') destinos.set(f.regla, f.etapa_id);
    }
    const etapas = await this.db.query<{ id: string; nombre: string }>(`SELECT id, nombre FROM pipeline_etapas WHERE pipeline_id = $1`, [pipelineId]);
    return { pipelineId, reglaDeEtapa, destinos, nombres: new Map(etapas.rows.map(e => [e.id, e.nombre])) };
  }

  /**
   * Las personas de la vuelta: cada lead sin cerrar (`sqlLeadSinCerrar`: ni convertido
   * ni perdido) con una conversación en
   * las bandejas leídas, con su conversación más reciente, sus señales y su
   * posición. Orden: la actividad más reciente primero (con el tope, lo más
   * vivo va antes).
   */
  private async personas(cuentaId: string, config: ConfiguracionPipeline): Promise<Persona[]> {
    const conversaciones = this.sincronizador.todas();
    const hashes = [...new Set(conversaciones.map(c => c.identidadHash).filter((h): h is string => !!h))];
    const fichas = [...new Set(conversaciones.filter(c => c.ficha?.tipo === 'lead').map(c => c.ficha!.id))];
    if (hashes.length === 0 && fichas.length === 0) return [];

    // Cliente primero (la regla de `PersonaDeConversacion`): esa conversación es de un cliente, no de un lead.
    const deClientes = new Set(
      (await this.db.query<{ telefono_hash: string }>(`SELECT DISTINCT telefono_hash FROM clientes WHERE cuenta_id = $1 AND telefono_hash = ANY($2::text[])`, [cuentaId, hashes])).rows.map(
        f => f.telefono_hash,
      ),
    );
    const leads = await this.db.query<{ id: string; telefono_hash: string | null }>(
      `SELECT l.id, l.telefono_hash FROM leads l
       WHERE l.cuenta_id = $1 AND l.cliente_id IS NULL AND ${sqlLeadSinCerrar('l')} AND NOT l.es_demo
         AND (l.telefono_hash = ANY($2::text[]) OR l.id = ANY($3::uuid[]))
       ORDER BY l.id`,
      [cuentaId, hashes, fichas],
    );
    const porHash = new Map<string, string>();
    const abiertos = new Set<string>();
    for (const l of leads.rows) {
      abiertos.add(l.id);
      if (l.telefono_hash && !porHash.has(l.telefono_hash)) porHash.set(l.telefono_hash, l.id);
    }

    // La conversación más reciente de cada lead (como `ConversacionesDePersonas`).
    const elegida = new Map<string, ConversacionDerivada>();
    for (const c of conversaciones) {
      if (c.identidadHash && deClientes.has(c.identidadHash)) continue;
      // Auditoría PIPELINE-AUTO: con teléfono (identidad), solo el teléfono decide; el atributo `ficha_crm` (que
      // una asesora puede editar) solo cuenta en una conversación sin identidad.
      const leadId = c.identidadHash
        ? porHash.get(c.identidadHash)
        : c.ficha?.tipo === 'lead' && abiertos.has(c.ficha.id)
          ? c.ficha.id
          : undefined;
      if (!leadId) continue;
      const previa = elegida.get(leadId);
      if (!previa || c.ultimaActividad > previa.ultimaActividad || (c.ultimaActividad === previa.ultimaActividad && c.id > previa.id)) elegida.set(leadId, c);
    }
    const ids = [...elegida.keys()];
    if (ids.length === 0) return [];

    const posiciones = await this.db.query<{ lead_id: string; pipeline_id: string; etapa_id: string; fijada_a_mano: boolean; movido_en: Date | string }>(
      `SELECT lead_id, pipeline_id, etapa_id, fijada_a_mano, movido_en FROM pipeline_posiciones WHERE cuenta_id = $1 AND lead_id = ANY($2::uuid[])`,
      [cuentaId, ids],
    );
    const posicionDe = new Map(posiciones.rows.map(f => [f.lead_id, f]));
    const crm = await this.senalesCrm(cuentaId, ids, elegida, leads.rows);

    return ids
      .map((leadId): Persona => {
        const c = elegida.get(leadId)!;
        const pos = posicionDe.get(leadId);
        const actual: Persona['actual'] = !pos
          ? null
          : pos.pipeline_id !== config.pipelineId
            ? 'otro'
            : { etapaId: pos.etapa_id, regla: config.reglaDeEtapa.get(pos.etapa_id) ?? 'manual', fijada: pos.fijada_a_mano, movidoEn: new Date(pos.movido_en).getTime() };
        return { leadId, conversacion: c, senales: senalesDe(c), crm: crm.get(leadId) ?? SIN_SENALES_CRM, actual };
      })
      .sort((a, b) => b.conversacion.ultimaActividad - a.conversacion.ultimaActividad || a.conversacion.id - b.conversacion.id);
  }

  /**
   * Lo que dice el CRM de cada lead: una baja vigente (por teléfono) y su
   * reserva de la IA (por lead o por la conversación): la confirmada que aún no
   * llega o, si no hay, la más reciente, sin contar las caducadas. Citas y
   * pagos van vacíos: en el modelo de hoy son de clientes (`citas.cliente_id`
   * y `pagos.cliente_id`, NOT NULL) y un lead que se convierte sale del
   * pipeline (decisión, `salida-por-conversion.ts`).
   */
  private async senalesCrm(
    cuentaId: string,
    ids: readonly string[],
    elegida: ReadonlyMap<string, ConversacionDerivada>,
    leads: readonly { id: string; telefono_hash: string | null }[],
  ): Promise<Map<string, SenalesCrm>> {
    const hashDe = new Map(leads.map(l => [l.id, l.telefono_hash]));
    const hashes = ids.map(id => hashDe.get(id)).filter((h): h is string => !!h);
    const bajas = new Set(
      (
        await this.db.query<{ telefono_hash: string }>(
          `SELECT DISTINCT telefono_hash FROM bajas_campanas WHERE cuenta_id = $1 AND levantada_en IS NULL AND telefono_hash = ANY($2::text[])`,
          [cuentaId, hashes],
        )
      ).rows.map(f => f.telefono_hash),
    );
    const conversacionDe = new Map(ids.map(id => [id, String(elegida.get(id)!.id)]));
    // Auditoría PIPELINE-AUTO: una reserva que se soltó sola por caducidad (048, `motivo_liberacion = 'caducada'`)
    // no es una asesoría perdida; y una confirmada que aún no llega manda sobre una más nueva de otro estado.
    const reservas = await this.db.query<{ lead_id: string | null; chatwoot_conversacion_id: string; estado: SenalesCrm['reservaIa'] }>(
      `SELECT lead_id, chatwoot_conversacion_id, estado FROM agenda_ia_reservas
       WHERE cuenta_id = $1 AND (lead_id = ANY($2::uuid[]) OR chatwoot_conversacion_id = ANY($3::text[]))
         AND NOT (estado = 'liberada' AND motivo_liberacion IS NOT DISTINCT FROM 'caducada')
       ORDER BY (estado = 'confirmada' AND inicio > now()) DESC, creado_en DESC, id DESC`,
      [cuentaId, ids, [...conversacionDe.values()]],
    );
    const salida = new Map<string, SenalesCrm>();
    for (const id of ids) {
      const hash = hashDe.get(id);
      const conversacion = conversacionDe.get(id);
      const reserva = reservas.rows.find(f => f.lead_id === id || f.chatwoot_conversacion_id === conversacion);
      salida.set(id, { ...SIN_SENALES_CRM, bajaVigente: !!hash && bajas.has(hash), reservaIa: reserva?.estado ?? null });
    }
    return salida;
  }

  /** Conteos, nunca personas. En ensayo, solo cuando el resumen cambia. */
  private registrar(r: ResultadoPipelineAuto): void {
    if (r.modo === 'ensayo') {
      const resumen = JSON.stringify({ previstos: r.previstos, seguimiento: r.seguimiento.previstos, porEtapa: r.porEtapa, porRegla: r.porRegla });
      if (resumen === this.ultimoEnsayo) return;
      this.ultimoEnsayo = resumen;
      this.log.log(`Ensayo (${r.personas} personas, sin mover): ${resumen}`);
      return;
    }
    const total = r.movidos + r.seguimiento.movidos;
    if (total > 0 || r.conflictos > 0 || r.previstos > 0) {
      this.log.log(
        `Movidos ${total} (tope ${TOPE_POR_VUELTA}; pendientes ${r.previstos}; choques ${r.conflictos}; fallos ${r.fallidas}): ${JSON.stringify(r.porRegla)}`,
      );
    }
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

function vacio(estado: ResultadoPipelineAuto['estado'], modo: ModoPipelineAuto): ResultadoPipelineAuto {
  return {
    estado,
    modo,
    movidos: 0,
    previstos: 0,
    conflictos: 0,
    fallidas: 0,
    personas: 0,
    sinMover: {},
    porRegla: {},
    porEtapa: {},
    seguimiento: { evaluado: false, dia: null, movidos: 0, previstos: 0 },
  };
}
