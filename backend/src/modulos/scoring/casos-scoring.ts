import { randomUUID } from 'crypto';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type {
  ActualizacionScoring,
  ColumnaKanban,
  KanbanLeads,
  SimulacionTemperaturaVista,
  TarjetaLead as TarjetaLeadVista,
  VistaTemperaturaManual,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { ambitoDeRuta, exigirVisible, filtroPropios } from '../../nucleo/ambito-propios';
import { exigirCuenta } from '../exigir';
import type { ConversacionDerivada } from '../crm/conversaciones-derivadas';
import {
  conversacionesDelLead,
  conversacionPorLead,
  type IndiceConversacionesLead,
  indiceConversacionesLead,
  type LeadConNivel,
} from '../crm/conversaciones-del-lead';
import { yaTiene } from '../crm/etiquetas-temperatura';
import { interruptorDelPanelEncendido } from '../interruptores/estado';
import { servicioDelTratamiento, senalesWhatsappDeLead } from '../crm/senales-whatsapp-scoring';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { CasosRouting } from './casos-routing';
import { sqlLeadActivo } from '../crm/lead-activo';
import {
  calcular,
  hayIntencionEnTexto,
  nivelDe,
  SLA_MINUTOS_POR_DEFECTO,
  slaDeLead,
  type Criterio,
  type EstadoSla,
  type NivelLead,
  type Umbrales,
} from './motor-scoring';
import { detenerRelojSla } from './reloj-sla';
import {
  type MotivoTemperatura,
  puntajeEnSuTramo,
  REGLAS_TEMPERATURA_POR_DEFECTO,
  type ReglasTemperatura,
  temperaturaPorSenales,
  TEXTO_MOTIVO_TEMPERATURA,
} from './temperatura-senales';

/**
 * Intervalo mínimo entre corridas automáticas del recálculo (minutos),
 * configurable con `RECALCULO_AUTOMATICO_INTERVALO_MIN`. Agrupa los cambios
 * que lleguen durante la espera en una sola corrida y evita martillar la
 * base con cada sondeo del sincronizador (ESTIMACIÓN, corrección de la
 * auditoría independiente de P2: sin casos reales con los que calibrarlo).
 */
const INTERVALO_RECALCULO_AUTOMATICO_MIN_POR_DEFECTO = 5;

/**
 * quién pone a mano la temperatura y dónde. La última decisión de una persona manda, la tome donde
 * la tome (la ficha o la etiqueta de Chatwoot, o el tablero del CRM); el recálculo no la cambia hasta que una persona la
 * cambie, la devuelva a automática (botón o quitando la etiqueta) o mueva la tarjeta a otra etapa
 * (`soltarPorCambioDeEtapa`). Antes reclasificar en el CRM respondía 409 con una fijada en Chatwoot y, sin
 * fijada, el recálculo la pisaba a los 5 minutos.
 */
export interface QuienFijaTemperatura {
  /** Por defecto `ficha_chatwoot` (el único sitio antes de la 120). */
  vista?: VistaTemperaturaManual;
  /** El usuario de Chatwoot (la ficha). La etiqueta no dice quién la puso: `null`. */
  chatwootUsuarioId?: number | null;
  /** El usuario del CRM (el tablero). */
  usuarioId?: string | null;
  /** Su nombre visible, para enseñarlo sin volver a preguntar. Es de una persona del equipo, no de un cliente. */
  nombre?: string | null;
  conversacionId?: number | null;
}

/** Una señal del negocio para la auditoría: su `nombre` va como `senal` (el auditor quita `nombre` del primer nivel). */
function sinNombre(datos: Record<string, unknown>): Record<string, unknown> {
  const { nombre, ...resto } = datos;
  return { senal: nombre, ...resto };
}

function intervaloRecalculoAutomaticoMs(): number {
  const minutos = Number(process.env.RECALCULO_AUTOMATICO_INTERVALO_MIN ?? INTERVALO_RECALCULO_AUTOMATICO_MIN_POR_DEFECTO);
  return Math.max(1, Number.isFinite(minutos) ? minutos : INTERVALO_RECALCULO_AUTOMATICO_MIN_POR_DEFECTO) * 60_000;
}

/**
 * La forma de la respuesta vive en `contratos/` para que el panel y la API no
 * puedan discrepar: si cambia allí, el panel deja de compilar.
 */
export type Kanban = KanbanLeads;
export type TarjetaLead = TarjetaLeadVista;

interface FilaLead {
  id: string;
  nombre_cifrado: string;
  telefono_cifrado: string;
  telefono_hash?: string;
  canal: string;
  estado: string;
  notas: string | null;
  primera_respuesta_en: Date | null;
  creado_en: Date;
  es_demo: boolean;
  /** el servicio de interés que dejó una asesora en el CRM o en Chatwoot (o el que infirió el clasificador). */
  servicio_interes_id?: string | null;
}

/**
 * Tarjetas por columna en la primera carga y en cada «Ver más». Antes el
 * tablero traía hasta 300 leads de golpe y la columna crecía sin fin; con 20
 * la pantalla carga rápido y el total real va en la cabecera de la columna.
 */
export const TARJETAS_POR_COLUMNA = 20;
const TARJETAS_POR_COLUMNA_MAXIMO = 100;

/**
 * Leads por lote del recálculo. Antes era un `LIMIT 500` sin `ORDER BY`: con
 * más de 500 leads abiertos, unos cuantos (cualesquiera, según el plan de la
 * base) se quedaban sin puntuar. Ahora se recorren todos, en lotes ordenados
 * por id, para que dos corridas recorran lo mismo en el mismo orden.
 */
const LOTE_RECALCULO = 500;

/** Umbrales del puntaje, plazo del primer aviso y reglas de la temperatura por señales, tal como las guarda `umbrales_scoring`. */
/** Lo que devuelve un recálculo: cuántos leads abiertos se puntuaron y cómo quedaron por temperatura (idempotente: repetirlo da lo mismo). */
export interface ResultadoRecalculoLeads {
  recalculados: number;
  distribucion: Record<NivelLead, number>;
}

export type UmbralesCuenta = Umbrales & { slaMinutos: number; temperatura: ReglasTemperatura };

/** Un servicio del catálogo, como lo usa el recálculo. */
type ServicioRecalculo = { id: string; nombre: string; precio_referencia_cop: number; alto_valor: boolean };

/** Lo que el recálculo y la simulación leen una vez por corrida (`entradaRecalculo`). */
interface EntradaRecalculo {
  criterios: Criterio[];
  umbrales: UmbralesCuenta;
  servicios: ServicioRecalculo[];
  precioMaximo: number;
  indice: IndiceConversacionesLead;
  /** Un solo «ahora» por corrida: todos los leads se miden con el mismo reloj. */
  ahora: number;
}

/** (adenda): por qué queda un lead en su columna. Con la temperatura por puntaje, o puesta a mano, no hay señal. */
export type MotivoSimulacion = MotivoTemperatura | 'por_puntaje' | 'puesta_a_mano';

export const TEXTO_MOTIVO_SIMULACION: Record<MotivoSimulacion, string> = {
  ...TEXTO_MOTIVO_TEMPERATURA,
  por_puntaje: 'Por los puntos de las reglas',
  puesta_a_mano: 'Puesta a mano por una persona',
};

/** Lo que el recálculo guardaría de un lead (`evaluarLead`). */
interface EvaluacionLead {
  nivel: NivelLead;
  puntaje: number;
  motivo: MotivoSimulacion;
  resultado: ReturnType<typeof calcular>;
  tieneConversacion: boolean;
  servicioId: string | null;
}

/** La fila de la simulación: la del recálculo más lo que tiene guardado y si su etiqueta se copia a Chatwoot. */
interface FilaLeadSimulacion extends FilaLead {
  nivel_actual: NivelLead | null;
  nivel_fijado: NivelLead | null;
  con_etiqueta: boolean;
}

const NIVELES: readonly NivelLead[] = ['caliente', 'tibio', 'frio'];

/** Lo que el tablero lee de cada lead. `creado_en_exacto` (texto, con microsegundos) es para el cursor: un `Date` de JS los pierde y la tarjeta del corte se repetiría. */
interface FilaTarjeta {
  id: string;
  nombre_cifrado: string;
  telefono_cifrado: string;
  canal: string;
  estado: string;
  primera_respuesta_en: Date | null;
  creado_en: Date;
  creado_en_exacto: string;
  asignado_a: string | null;
  asignado_nombre: string | null;
  utm_origen: string | null;
  utm_campana: string | null;
  score: number | null;
  nivel: NivelLead | null;
  detalle: unknown;
  nivel_fijado: NivelLead | null;
  fijado_por_nombre: string | null;
  fijado_en: Date | string | null;
  fijado_vista: VistaTemperaturaManual | null;
  paso_cliente_pendiente_motivo: string | null;
  paso_cliente_pendiente_desde: Date | string | null;
  paso_cliente_pendiente_etapa: string | null;
}

/** Columnas comunes del tablero, de «Ver más» y de la tarjeta suelta: una sola forma de leer un lead. */
const SELECT_TARJETA = `l.id, l.nombre_cifrado, l.telefono_cifrado, l.canal, l.estado,
       l.primera_respuesta_en, l.creado_en, l.creado_en::text AS creado_en_exacto,
       l.asignado_a, u.nombre_completo AS asignado_nombre, l.utm_origen, l.utm_campana,
       s.score, s.nivel, s.detalle, s.nivel_fijado, s.fijado_por_nombre, s.fijado_en, s.fijado_vista,
       l.paso_cliente_pendiente_motivo, l.paso_cliente_pendiente_desde,
       (SELECT e.nombre FROM pipeline_etapa_acciones a JOIN pipeline_etapas e ON e.id = a.etapa_id
         WHERE a.id = l.paso_cliente_pendiente_accion) AS paso_cliente_pendiente_etapa`;
const DESDE_TARJETA = `FROM leads l
       LEFT JOIN lead_scores s ON s.lead_id = l.id
       LEFT JOIN usuarios u ON u.id = l.asignado_a`;

/** Posición de una tarjeta en el orden de la columna: puntaje (desc), antigüedad e id. */
interface CursorKanban {
  score: number;
  creadoEn: string;
  id: string;
}

const PATRON_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Texto de un timestamptz de PostgreSQL o ISO.
const PATRON_INSTANTE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;

function codificarCursorKanban(cursor: CursorKanban): string {
  return Buffer.from(JSON.stringify([cursor.score, cursor.creadoEn, cursor.id]), 'utf8').toString('base64url');
}

/** El cursor es opaco para quien consume la API; aquí se valida antes de que llegue al SQL. */
function decodificarCursorKanban(valor: unknown): CursorKanban | null {
  if (valor === undefined || valor === null || valor === '') return null;
  const invalido = () => new ErrorValidacion('Cursor inválido.', [{ campo: 'cursor', mensaje: 'Cursor inválido.' }]);
  if (typeof valor !== 'string') throw invalido();
  let crudo: unknown;
  try {
    crudo = JSON.parse(Buffer.from(valor, 'base64url').toString('utf8'));
  } catch {
    throw invalido();
  }
  if (!Array.isArray(crudo) || crudo.length !== 3) throw invalido();
  const [score, creadoEn, id] = crudo as unknown[];
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 100) throw invalido();
  if (typeof creadoEn !== 'string' || !PATRON_INSTANTE.test(creadoEn)) throw invalido();
  if (typeof id !== 'string' || !PATRON_UUID.test(id)) throw invalido();
  return { score, creadoEn, id };
}

function nivelDeConsulta(valor: unknown): NivelLead {
  if (valor === 'caliente' || valor === 'tibio' || valor === 'frio') return valor;
  throw new ErrorValidacion('Columna inválida.', [{ campo: 'nivel', mensaje: 'Usa caliente, tibio o frio.' }]);
}

function limiteDeConsulta(valor: unknown): number {
  if (valor === undefined || valor === null || valor === '') return TARJETAS_POR_COLUMNA;
  const numero = Number(valor);
  if (!Number.isInteger(numero) || numero < 1 || numero > TARJETAS_POR_COLUMNA_MAXIMO) {
    throw new ErrorValidacion('Límite inválido.', [{ campo: 'limite', mensaje: `Entre 1 y ${TARJETAS_POR_COLUMNA_MAXIMO}.` }]);
  }
  return numero;
}

/** `?incluirPerdidos=true`. Cualquier otro valor (o ninguno) los deja fuera. */
function incluirPerdidosDeConsulta(valor: unknown): boolean {
  return valor === true || valor === 'true' || valor === '1';
}

/**
 * Scoring y pipeline de leads (P3).
 *
 * El score ordena la atención y nunca descarta. Por eso este
 * módulo no expone ninguna operación de «descartar». Las tres columnas cuentan
 * todo lo abierto; la única excepción la pidió el equipo:
 * los leads en estado `perdido` no salen en el tablero salvo con
 * `?incluirPerdidos=true` («Mostrar perdidos»). Se ocultan, no se borran.
 */
@Injectable()
export class CasosScoring implements OnModuleInit {
  private readonly log = new Logger('CasosScoring');
  private temporizadorRecalculoAutomatico: NodeJS.Timeout | null = null;
  private cuentaChatwootCache: { id: string | null; expira: number } | null = null;
  /** `identidadHash` acumulados desde la última corrida automática: se agrupan hasta que se cumple el intervalo mínimo. */
  private hashesPendientes = new Set<string>();
  private ultimaCorridaAutomaticaEn: number | null = null;

  constructor(
    private readonly db: BaseDatos,
    private readonly cifrador: Cifrador,
    private readonly auditor: Auditor,
    private readonly sincronizador: SincronizadorChatwoot,
    private readonly routing: CasosRouting,
  ) {}

  /**
   * Recalcula sola cuando el sincronizador de Chatwoot ve cambios (
   * P2), acotado a los leads de los teléfonos que cambiaron (corrección de
   * la auditoría independiente de P2: antes recorría y reenrutaba TODOS los
   * leads abiertos en cada cambio). Con un intervalo mínimo entre corridas
   * (ver `intervaloRecalculoAutomaticoMs`) que agrupa los cambios que
   * lleguen mientras tanto, para no martillar la base. Nunca lanza: un
   * fallo aquí no debe tirar el proceso que sirve HTTP. El botón manual y
   * `recalcular(contexto)` siguen recalculando y reenrutando TODO.
   */
  onModuleInit(): void {
    this.sincronizador.alCambiar(hashes => this.registrarCambioWhatsapp(hashes));
  }

  private detenido = false;

  /** Al cerrar el módulo no queda vivo el temporizador del recálculo automático ni se programa otro. */
  onModuleDestroy(): void {
    this.detenido = true;
    if (this.temporizadorRecalculoAutomatico) clearTimeout(this.temporizadorRecalculoAutomatico);
    this.temporizadorRecalculoAutomatico = null;
    this.hashesPendientes.clear();
  }

  private registrarCambioWhatsapp(hashes: ReadonlySet<string>): void {
    if (this.detenido) return;
    for (const hash of hashes) this.hashesPendientes.add(hash);
    this.programarRecalculoAutomatico();
  }

  private programarRecalculoAutomatico(): void {
    if (this.temporizadorRecalculoAutomatico) return; // ya hay una corrida programada: los cambios nuevos se agrupan en ella.
    const intervalo = intervaloRecalculoAutomaticoMs();
    const transcurrido = this.ultimaCorridaAutomaticaEn === null ? Infinity : Date.now() - this.ultimaCorridaAutomaticaEn;
    const espera = Math.max(0, intervalo - transcurrido);
    this.temporizadorRecalculoAutomatico = setTimeout(() => {
      this.temporizadorRecalculoAutomatico = null;
      this.ultimaCorridaAutomaticaEn = Date.now();
      const hashes = [...this.hashesPendientes];
      this.hashesPendientes.clear();
      this.recalcularPorCambioWhatsapp(hashes).catch(error => {
        this.log.warn(`No se pudo recalcular tras un cambio de Chatwoot: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, espera);
    this.temporizadorRecalculoAutomatico.unref?.();
  }

  private async recalcularPorCambioWhatsapp(telefonosHash: readonly string[]): Promise<void> {
    if (telefonosHash.length === 0) return;
    const cuentaId = await this.cuentaDeChatwoot();
    if (!cuentaId) return;
    await this.recalcularCuenta(cuentaId, telefonosHash);
    // El servicio derivado del tratamiento solo sirve si la Asignación
    // lo usa de inmediato (punto 3 del encargo): reenrutar después de cada
    // recálculo. La corrida automática reenruta SOLO los leads que cambiaron
    // (misma acotación que el recálculo); el botón manual sigue reenrutando
    // toda la cuenta.
    await this.routing.reenrutarCuenta(cuentaId, telefonosHash);
  }

  /**
   * Criterios configurados por el negocio, **también los
   * apagados** con su `activo`: antes solo salían los activos y un criterio
   * puesto en 0 desaparecía de la pantalla, sin forma de volver a encenderlo.
   * Con quién y cuándo se cambiaron por última vez las reglas.
   */
  async criterios(contexto: Contexto): Promise<{
    items: (Criterio & { activo: boolean; terminos: string[] })[];
    umbrales: UmbralesCuenta;
    actualizacion: ActualizacionScoring | null;
  }> {
    const cuentaId = exigirCuenta(contexto);
    const [criterios, umbrales, actualizacion] = await Promise.all([
      this.todosLosCriteriosDe(cuentaId),
      this.umbralesDe(cuentaId),
      this.ultimaActualizacionDe(cuentaId),
    ]);
    return { items: criterios, umbrales, actualizacion };
  }

  /** Cambia pesos y umbrales sin tocar código. Un peso mayor que 0 vuelve a encender un criterio apagado. */
  async configurar(contexto: Contexto, cuerpo: unknown): ReturnType<CasosScoring['criterios']> {
    const cuentaId = exigirCuenta(contexto);
    const datos = this.leerConfiguracion(cuerpo);
    // «el cambio queda en el log de auditoría con usuario, fecha y
    // valor anterior y nuevo». Se lee antes de escribir.
    const [criteriosAntes, umbralesAntes] = await Promise.all([this.todosLosCriteriosDe(cuentaId), this.umbralesDe(cuentaId)]);

    await this.db.transaccion(async cliente => {
      for (const peso of datos.pesos) {
        // Un peso en 0 apaga el criterio (como antes); `activo: false` lo apaga
        // sin perder el peso. Cualquier peso > 0 sin `activo: false` lo enciende.
        await cliente.query(
          `UPDATE criterios_scoring SET peso = $3, activo = $4 WHERE cuenta_id = $1 AND codigo = $2`,
          [cuentaId, peso.codigo, peso.peso, peso.peso > 0 && peso.activo],
        );
      }
      if (datos.umbrales) {
        await cliente.query(
          `UPDATE umbrales_scoring
           SET umbral_tibio = $2, umbral_caliente = $3, sla_primera_respuesta_min = $4,
               temperatura_por_senales = $6, dias_enfriar_caliente = $7, dias_enfriar_tibio = $8, min_mensajes_tibio = $9,
               actualizado_en = now(), actualizado_por = $5
           WHERE cuenta_id = $1`,
          [
            cuentaId,
            datos.umbrales.umbralTibio,
            datos.umbrales.umbralCaliente,
            datos.umbrales.slaMinutos,
            contexto.actor.id,
            datos.umbrales.temperatura.porSenales,
            datos.umbrales.temperatura.diasEnfriarCaliente,
            datos.umbrales.temperatura.diasEnfriarTibio,
            datos.umbrales.temperatura.minMensajesTibio,
          ],
        );
      } else {
        // Solo pesos: igual queda quién y cuándo cambió las reglas. Vive en
        // `umbrales_scoring` porque es la única tabla de la configuración que
        // guarda quién (sin migración nueva).
        await cliente.query(
          `UPDATE umbrales_scoring SET actualizado_en = now(), actualizado_por = $2 WHERE cuenta_id = $1`,
          [cuentaId, contexto.actor.id],
        );
      }
    });

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'scoring_configurado',
      recurso: 'scoring',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: {
        // Solo los criterios que esta petición tocó, con lo que tenían.
        pesos: criteriosAntes
          .filter(criterio => datos.pesos.some(peso => peso.codigo === criterio.codigo))
          .map(criterio => ({ codigo: criterio.codigo, peso: criterio.peso, activo: criterio.activo })),
        umbrales: datos.umbrales ? umbralesAntes : null,
      },
      despues: { pesos: datos.pesos, umbrales: datos.umbrales },
    });

    // Reclasificar de inmediato: si no, la configuración nueva no se ve hasta
    // que alguien toque cada lead.
    await this.recalcular(contexto);
    return this.criterios(contexto);
  }

  /**
   * Señal propia del negocio: unas palabras que, si el lead
   * las escribe, suben su prioridad con el peso que el negocio elija. Entra al
   * cálculo sin cambios de código y se recalcula de inmediato. Las señales que
   * el negocio no define no alteran el puntaje: el vocabulario de los demás
   * criterios no cambia.
   */
  async crearSenal(contexto: Contexto, cuerpo: unknown): ReturnType<CasosScoring['criterios']> {
    const cuentaId = exigirCuenta(contexto);
    const datos = this.leerSenal(cuerpo);
    const codigo = `senal_${randomUUID().slice(0, 8)}`;
    await this.db.query(
      `INSERT INTO criterios_scoring (id, cuenta_id, codigo, nombre, descripcion, tipo, peso, activo, terminos)
       VALUES ($1,$2,$3,$4,$5,'palabras_clave',$6,$7,$8::text[])`,
      [
        randomUUID(),
        cuentaId,
        codigo,
        datos.nombre,
        'Señal del negocio: suma si el lead escribe alguna de estas palabras.',
        datos.peso,
        datos.peso > 0,
        datos.terminos,
      ],
    );
    await this.registrarCambioDeReglas(contexto, cuentaId, 'scoring_senal_creada', codigo, null, datos);
    await this.recalcular(contexto);
    return this.criterios(contexto);
  }

  /** Cambia nombre, palabras o peso de una señal del negocio. Las de fábrica no se editan aquí (sus pesos, en `configurar`). */
  async editarSenal(contexto: Contexto, codigo: string, cuerpo: unknown): ReturnType<CasosScoring['criterios']> {
    const cuentaId = exigirCuenta(contexto);
    const datos = this.leerSenal(cuerpo);
    const antes = await this.senalDe(cuentaId, codigo);
    await this.db.query(
      `UPDATE criterios_scoring SET nombre = $3, peso = $4, activo = $5, terminos = $6::text[]
       WHERE cuenta_id = $1 AND codigo = $2 AND tipo = 'palabras_clave'`,
      [cuentaId, codigo, datos.nombre, datos.peso, datos.peso > 0, datos.terminos],
    );
    await this.registrarCambioDeReglas(contexto, cuentaId, 'scoring_senal_editada', codigo, antes, datos);
    await this.recalcular(contexto);
    return this.criterios(contexto);
  }

  /** Quita una señal del negocio. Solo las suyas: los criterios de fábrica se apagan con peso 0. */
  async eliminarSenal(contexto: Contexto, codigo: string): ReturnType<CasosScoring['criterios']> {
    const cuentaId = exigirCuenta(contexto);
    const antes = await this.senalDe(cuentaId, codigo);
    await this.db.query(`DELETE FROM criterios_scoring WHERE cuenta_id = $1 AND codigo = $2 AND tipo = 'palabras_clave'`, [
      cuentaId,
      codigo,
    ]);
    await this.registrarCambioDeReglas(contexto, cuentaId, 'scoring_senal_eliminada', codigo, antes, null);
    await this.recalcular(contexto);
    return this.criterios(contexto);
  }

  private async senalDe(cuentaId: string, codigo: string): Promise<{ nombre: string; terminos: string[]; peso: number }> {
    const fila = await this.db.query<{ nombre: string; terminos: string[] | null; peso: number }>(
      `SELECT nombre, terminos, peso FROM criterios_scoring WHERE cuenta_id = $1 AND codigo = $2 AND tipo = 'palabras_clave'`,
      [cuentaId, codigo],
    );
    const senal = fila.rows[0];
    if (!senal) throw new ErrorNoEncontrado('No encontramos esa señal.');
    return { nombre: senal.nombre, terminos: senal.terminos ?? [], peso: senal.peso };
  }

  /** Quién y cuándo cambió las reglas (`umbrales_scoring.actualizado_*`) y la auditoría con lo de antes y lo de después. */
  private async registrarCambioDeReglas(
    contexto: Contexto,
    cuentaId: string,
    accion: string,
    codigo: string,
    antes: Record<string, unknown> | null,
    despues: Record<string, unknown> | null,
  ): Promise<void> {
    await this.db.query(`UPDATE umbrales_scoring SET actualizado_en = now(), actualizado_por = $2 WHERE cuenta_id = $1`, [
      cuentaId,
      contexto.actor.id,
    ]);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion,
      recurso: 'scoring',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      // `nombre` lo quita el auditor en el primer nivel (datos personales): el de la señal va como `senal`.
      antes: antes ? { codigo, ...sinNombre(antes) } : null,
      despues: despues ? { codigo, ...sinNombre(despues) } : null,
    });
  }

  /**
   * Pipeline por temperatura.
   *
   * Por columna: el total real y las primeras `limite` tarjetas (20 por
   * defecto), con el cursor para «Ver más» ({@link columnaKanban}). Dentro de
   * cada una se ordena por score descendente, a igualdad por antigüedad y,
   * al final, por id (para que el corte del cursor sea exacto). Una sola
   * consulta por ventana, como `armarTablero` del pipeline de las asesoras.
   *
   * `consulta` es lo que llega por la URL: `incluirPerdidos` y `limite`. Sin
   * argumento se comporta como antes para quien ya lo llamaba (`kanban(ctx)`),
   * salvo que ya no trae más de `limite` por columna ni los `perdido`.
   */
  async kanban(contexto: Contexto, consulta: Record<string, unknown> = {}): Promise<Kanban> {
    const cuentaId = exigirCuenta(contexto);
    const limite = limiteDeConsulta(consulta['limite']);
    const incluirPerdidos = incluirPerdidosDeConsulta(consulta['incluirPerdidos']);
    const umbrales = await this.umbralesDe(cuentaId);
    // Ámbito «propios» de Leads (`ambito-propios.ts`): sus leads y los sin asesora, también en los totales.
    const ambito = await ambitoDeRuta(this.db, contexto, ['lead:leer']);

    const filas = await this.db.query<FilaTarjeta & { columna: NivelLead; total: string | number; n: string | number }>(
      `SELECT * FROM (
         SELECT ${SELECT_TARJETA},
                coalesce(s.nivel, 'frio') AS columna,
                count(*) OVER (PARTITION BY coalesce(s.nivel, 'frio')) AS total,
                row_number() OVER (
                  PARTITION BY coalesce(s.nivel, 'frio')
                  ORDER BY coalesce(s.score, 0) DESC, l.creado_en, l.id
                ) AS n
         ${DESDE_TARJETA}
         WHERE l.cuenta_id = $1 AND ${sqlLeadActivo('l', '$2::boolean')}${filtroPropios('lead', ambito, 'l', '$1', '$4::uuid')}
       ) t
       WHERE t.n <= $3
       ORDER BY t.columna, t.n`,
      [cuentaId, incluirPerdidos, limite, contexto.actor.id],
    );

    const kanban: Kanban = {
      caliente: [],
      tibio: [],
      frio: [],
      slaMinutos: umbrales.slaMinutos,
      columnas: {
        caliente: { nivel: 'caliente', total: 0, siguienteCursor: null },
        tibio: { nivel: 'tibio', total: 0, siguienteCursor: null },
        frio: { nivel: 'frio', total: 0, siguienteCursor: null },
      },
      porColumna: limite,
    };
    const ahora = Date.now();
    const ultimas: Partial<Record<NivelLead, FilaTarjeta>> = {};
    for (const fila of filas.rows) {
      const nivel = fila.columna;
      kanban[nivel].push(this.aTarjeta(fila, umbrales.slaMinutos, ahora));
      kanban.columnas![nivel].total = Number(fila.total);
      ultimas[nivel] = fila;
    }
    for (const nivel of NIVELES) {
      const resumen = kanban.columnas![nivel];
      const ultima = ultimas[nivel];
      if (ultima && resumen.total > kanban[nivel].length) resumen.siguienteCursor = this.cursorDe(ultima);
    }
    return kanban;
  }

  /**
   * «Ver más» de una columna (`GET scoring/kanban?nivel=…&cursor=…`): las
   * siguientes `limite` tarjetas después del cursor, con el total real.
   * Mismo orden, mismo filtro de perdidos y mismo permiso que el tablero.
   * Cursor y no `offset`: entre una página y otra entran leads nuevos y el
   * recálculo mueve puntajes; con offset se repetirían o saltarían tarjetas.
   */
  async columnaKanban(contexto: Contexto, consulta: Record<string, unknown>): Promise<ColumnaKanban> {
    const cuentaId = exigirCuenta(contexto);
    const nivel = nivelDeConsulta(consulta['nivel']);
    const cursor = decodificarCursorKanban(consulta['cursor']);
    const limite = limiteDeConsulta(consulta['limite']);
    const incluirPerdidos = incluirPerdidosDeConsulta(consulta['incluirPerdidos']);
    const umbrales = await this.umbralesDe(cuentaId);
    const ambito = await ambitoDeRuta(this.db, contexto, ['lead:leer']);

    const filtro = `l.cuenta_id = $1 AND ${sqlLeadActivo('l', '$2::boolean')}
         AND coalesce(s.nivel, 'frio') = $3${filtroPropios('lead', ambito, 'l', '$1', '$4::uuid')}`;
    const [pagina, conteo] = await Promise.all([
      this.db.query<FilaTarjeta>(
        `SELECT ${SELECT_TARJETA}
         ${DESDE_TARJETA}
         WHERE ${filtro}
           AND ($5::int IS NULL
                OR coalesce(s.score, 0) < $5::int
                OR (coalesce(s.score, 0) = $5::int AND (l.creado_en, l.id) > ($6::timestamptz, $7::uuid)))
         ORDER BY coalesce(s.score, 0) DESC, l.creado_en, l.id
         LIMIT $8`,
        // Se pide una de más para saber si queda algo sin contar de nuevo.
        [cuentaId, incluirPerdidos, nivel, contexto.actor.id, cursor?.score ?? null, cursor?.creadoEn ?? null, cursor?.id ?? null, limite + 1],
      ),
      this.db.query<{ total: string | number }>(
        `SELECT count(*) AS total
         FROM leads l LEFT JOIN lead_scores s ON s.lead_id = l.id
         WHERE ${filtro}`,
        [cuentaId, incluirPerdidos, nivel, contexto.actor.id],
      ),
    ]);

    const hayMas = pagina.rows.length > limite;
    const filas = hayMas ? pagina.rows.slice(0, limite) : pagina.rows;
    const ahora = Date.now();
    const ultima = filas[filas.length - 1];
    return {
      nivel,
      total: Number(conteo.rows[0]?.total ?? 0),
      tarjetas: filas.map(fila => this.aTarjeta(fila, umbrales.slaMinutos, ahora)),
      siguienteCursor: hayMas && ultima ? this.cursorDe(ultima) : null,
    };
  }

  /**
   * La tarjeta de un lead suelto (lo que devuelve `reclasificar`). Antes se
   * armaba el tablero entero y se buscaba en él; con el tablero paginado, un
   * lead más allá de las primeras 20 de su columna daba 404 después de
   * haberse reclasificado bien.
   */
  private async tarjetaDe(contexto: Contexto, cuentaId: string, leadId: string): Promise<TarjetaLead> {
    const umbrales = await this.umbralesDe(cuentaId);
    const consulta = await this.db.query<FilaTarjeta>(
      `SELECT ${SELECT_TARJETA}
       ${DESDE_TARJETA}
       WHERE l.id = $1 AND l.cuenta_id = $2 AND l.estado <> 'convertido'`,
      [leadId, cuentaId],
    );
    const fila = consulta.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese lead.');
    return this.aTarjeta(fila, umbrales.slaMinutos, Date.now());
  }

  private cursorDe(fila: FilaTarjeta): string {
    return codificarCursorKanban({ score: fila.score ?? 0, creadoEn: fila.creado_en_exacto, id: fila.id });
  }

  private aTarjeta(fila: FilaTarjeta, slaMinutos: number, ahora: number): TarjetaLead {
    const minutos = (ahora - fila.creado_en.getTime()) / 60_000;
    const tarjeta: TarjetaLead = {
      leadId: fila.id,
      nombre: this.cifrador.descifrar(fila.nombre_cifrado),
      telefono: this.cifrador.descifrar(fila.telefono_cifrado),
      canal: fila.canal,
      estado: fila.estado,
      score: fila.score ?? 0,
      // Un lead sin puntuar todavía entra como frío, nunca se esconde.
      nivel: fila.nivel ?? 'frio',
      detalle: Array.isArray(fila.detalle)
        ? (fila.detalle as { codigo: string; nombre: string; aporte: number }[])
        : [],
      horasEspera: Math.round((minutos / 60) * 10) / 10,
      // El reloj del SLA se detiene con la primera respuesta (misma regla que el panel de leads).
      sla: slaDeLead(fila.creado_en, fila.primera_respuesta_en, slaMinutos, ahora),
      primeraRespuestaEn: fila.primera_respuesta_en
        ? fila.primera_respuesta_en.toISOString()
        : null,
      creadoEn: fila.creado_en.toISOString(),
      // 059: puesta a mano (dónde, quién y cuándo); `null`, automática. Se puede volver a reclasificar.
      temperaturaFijada:
        fila.nivel_fijado && fila.fijado_en
          ? { por: fila.fijado_por_nombre, en: new Date(fila.fijado_en).toISOString(), vista: fila.fijado_vista ?? 'ficha_chatwoot' }
          : null,
      // «Marcar como cliente» la dejó pendiente por falta de datos.
      pasoClientePendiente:
        fila.paso_cliente_pendiente_motivo && fila.paso_cliente_pendiente_desde
          ? { motivo: fila.paso_cliente_pendiente_motivo, desde: new Date(fila.paso_cliente_pendiente_desde).toISOString(), etapa: fila.paso_cliente_pendiente_etapa }
          : null,
      // Para filtrar por asesora en el tablero: nombre de una persona del equipo, no dato del cliente.
      asignadoA: fila.asignado_a ? { id: fila.asignado_a, nombre: fila.asignado_nombre ?? '' } : null,
      utmOrigen: fila.utm_origen,
      utmCampana: fila.utm_campana,
    };
    // El valor estimado no viaja: Leads no muestra pesos (los precios
    // viven en «Servicios», solo para quien los administra). Se sigue calculando y guardando en `lead_scores`.
    return tarjeta;
  }

  /**
   * Recalcula el score de todos los leads abiertos de la cuenta, con las
   * señales de WhatsApp, y reenruta de inmediato con el
   * servicio que se haya derivado.
   *
   * Desde recorre TODOS los abiertos en lotes ordenados (ya
   * no se corta en 500). Nombre y firma se mantienen: lo llaman el PATCH de
   * criterios, `POST scoring/recalcular` y el recálculo periódico con un
   * contexto de sistema. No toma candado (lo pone quien lo necesite) y no
   * escribe `contexto.actor.id` en ninguna tabla: el actor de sistema no es
   * un usuario.
   */
  async recalcular(contexto: Contexto): Promise<ResultadoRecalculoLeads> {
    const cuentaId = exigirCuenta(contexto);
    const resultado = await this.recalcularCuenta(cuentaId);
    if (await puedeEfectivo(this.db, contexto, 'routing:leer')) await this.routing.reenrutarCuenta(cuentaId);
    return resultado;
  }

  /**
   * El cuerpo de `recalcular`, sin exigir un `Contexto`: lo usa el
   * recálculo manual (sin `telefonosHash`: toda la cuenta) y el automático
   * por cambios del sincronizador (acotado a esos teléfonos, corrección de
   * la auditoría independiente de P2).
   */
  private async recalcularCuenta(cuentaId: string, telefonosHash?: readonly string[]): Promise<ResultadoRecalculoLeads> {
    const entrada = await this.entradaRecalculo(cuentaId);
    const acotar = telefonosHash !== undefined;
    let recalculados = 0;
    const distribucion: Record<NivelLead, number> = { frio: 0, tibio: 0, caliente: 0 };
    let despuesDe: string | null = null;
    // Todos los abiertos, en lotes ordenados por id (ver LOTE_RECALCULO): cada
    // lote empieza donde terminó el anterior, así ninguno se queda fuera ni se
    // puntúa dos veces aunque entren leads nuevos durante la corrida.
    for (;;) {
      const lote: { rows: FilaLead[] } = await this.db.query<FilaLead>(
        `SELECT id, nombre_cifrado, telefono_cifrado, telefono_hash, canal, estado, notas, primera_respuesta_en, creado_en, es_demo,
                servicio_interes_id
         FROM leads
         WHERE cuenta_id = $1 AND estado <> 'convertido'
           AND ($2::text[] IS NULL OR telefono_hash = ANY($2::text[]))
           AND ($3::uuid IS NULL OR id > $3::uuid)
         ORDER BY id
         LIMIT $4`,
        [cuentaId, acotar ? telefonosHash : null, despuesDe, LOTE_RECALCULO],
      );
      const parcial = await this.puntuarLote(cuentaId, lote.rows, entrada);
      recalculados += lote.rows.length;
      for (const n of NIVELES) distribucion[n] += parcial[n];
      const ultimo = lote.rows[lote.rows.length - 1];
      if (lote.rows.length < LOTE_RECALCULO || !ultimo) break;
      despuesDe = ultimo.id;
    }
    return { recalculados, distribucion };
  }

  /**
   * Lo que necesita el recálculo (y la simulación) de una cuenta: criterios activos, umbrales, catálogo sin demostración
   * y las conversaciones de Chatwoot por lead. `cambios` = las reglas que se quieren probar sin guardarlas (la
   * simulación): sustituyen pesos y umbrales; sin `cambios`, las guardadas.
   */
  private async entradaRecalculo(
    cuentaId: string,
    cambios?: { pesos: { codigo: string; peso: number; activo: boolean }[]; umbrales: UmbralesCuenta | null },
  ): Promise<EntradaRecalculo> {
    const [criterios, umbrales, servicios, indice] = await Promise.all([
      cambios && cambios.pesos.length > 0 ? this.criteriosConCambios(cuentaId, cambios.pesos) : this.criteriosDe(cuentaId),
      cambios?.umbrales ? Promise.resolve(cambios.umbrales) : this.umbralesDe(cuentaId),
      this.db.query<ServicioRecalculo>(
        // Sin el catálogo de demostración: sus precios inventados moverían el
        // ticket máximo y con él el puntaje de los leads reales.
        `SELECT id, nombre, precio_referencia_cop, alto_valor FROM servicios WHERE cuenta_id = $1 AND activo AND NOT es_demo`,
        [cuentaId],
      ),
      this.indiceDeConversaciones(cuentaId),
    ]);
    const precioMaximo = servicios.rows.reduce((maximo, fila) => Math.max(maximo, fila.precio_referencia_cop), 0);
    return { criterios, umbrales, servicios: servicios.rows, precioMaximo, indice, ahora: Date.now() };
  }

  /** Los criterios activos como quedarían con los pesos propuestos (la simulación). Mismo orden que {@link criteriosDe}. */
  private async criteriosConCambios(cuentaId: string, pesos: { codigo: string; peso: number; activo: boolean }[]): Promise<Criterio[]> {
    const todos = await this.todosLosCriteriosDe(cuentaId);
    return todos
      .map(c => {
        const cambio = pesos.find(p => p.codigo === c.codigo);
        return cambio ? { ...c, peso: cambio.peso, activo: cambio.peso > 0 && cambio.activo } : c;
      })
      .filter(c => c.activo)
      .sort((a, b) => b.peso - a.peso)
      .map(({ activo: _activo, ...c }) => c);
  }

  /**
   * Temperatura, puntaje y motivo de UN lead, sin guardar nada: lo comparten el recálculo y la simulación (
   * adenda), así la simulación da exactamente lo que daría el recálculo.
   *
   * Las señales salen de lo que dijo el cliente: las conversaciones del lead que el sincronizador ya leyó de Chatwoot
   * mensaje a mensaje y clasificó con el clasificador del CRM (por el teléfono o por la ficha del CRM,
   * `crm/conversaciones-del-lead.ts`), más lo que hay en el lead (nombre, notas y servicio de interés).
   */
  private evaluarLead(lead: FilaLead, entrada: EntradaRecalculo): EvaluacionLead {
    const { criterios, umbrales, servicios, precioMaximo, ahora } = entrada;
    const texto = `${this.cifrador.descifrar(lead.nombre_cifrado)} ${lead.notas ?? ''}`;
    // lo que la asesora dejó en la ficha también cuenta para la temperatura. Con un servicio de
    // interés en el lead (el CRM, el panel de Chatwoot o el clasificador), su precio manda; sin él, el que se lea en el texto.
    const delLead = lead.servicio_interes_id ? servicios.find(p => p.id === lead.servicio_interes_id) : undefined;
    const identificado = delLead ?? this.servicioDe(texto, servicios);
    const precio = identificado ? identificado.precio_referencia_cop : null;
    // Las conversaciones de WhatsApp de este lead, si tiene (frente A). Un
    // lead sin ninguna no cambia: `senalesWhatsappDeLead` devuelve `null`,
    // el motor recibe `whatsapp: null` y los 5 criterios de WhatsApp NO
    // APLICAN (salen de su denominador; ver `NO_APLICA` en `motor-scoring.ts`).
    const whatsapp = senalesWhatsappDeLead(conversacionesDelLead(entrada.indice, { id: lead.id, telefono_hash: lead.telefono_hash ?? null }));
    const resultado = calcular(criterios, umbrales, {
      texto,
      precioServicioCop: precio,
      precioMaximoCop: precioMaximo,
      // el criterio «ticket» usa la marca «Servicio de alto valor», no el precio.
      altoValor: identificado ? identificado.alto_valor === true : null,
      canal: lead.canal,
      horasDesdeIngreso: (ahora - lead.creado_en.getTime()) / 3_600_000,
      whatsapp: whatsapp
        ? {
            mensajesCliente: whatsapp.mensajesCliente,
            etapa: whatsapp.etapa,
            horasDesdeUltimaActividad: (ahora - whatsapp.ultimaActividad) / 3_600_000,
            pidioAgendarOPrecio: whatsapp.pidioAgendarOPrecio,
            tomadaPorAsesora: whatsapp.tomadaPorAsesora,
          }
        : null,
    });

    // la temperatura sale de señales concretas (cita, datos, pago, servicio con intención) y se enfría si deja de
    // responder; el puntaje solo ordena dentro de la columna y se deja dentro del tramo de su temperatura.
    let nivel = resultado.nivel;
    let puntaje = resultado.score;
    let motivo: MotivoSimulacion = 'por_puntaje';
    if (umbrales.temperatura.porSenales) {
      const porSenales = temperaturaPorSenales(
        {
          servicioConcreto: identificado !== null || !!whatsapp?.tratamientoId,
          intencionEnTexto: hayIntencionEnTexto(texto),
          whatsapp,
        },
        ahora,
        umbrales.temperatura,
      );
      nivel = porSenales.nivel;
      motivo = porSenales.motivo;
      puntaje = puntajeEnSuTramo(resultado.score, nivel, umbrales);
    }
    return {
      nivel,
      puntaje,
      motivo,
      resultado,
      tieneConversacion: whatsapp !== null,
      servicioId: servicioDelTratamiento(whatsapp?.tratamientoId ?? null, servicios),
    };
  }

  /** Puntúa y guarda un lote de leads (el cuerpo de siempre del recálculo, sin cambios de regla). */
  private async puntuarLote(cuentaId: string, leads: FilaLead[], entrada: EntradaRecalculo): Promise<Record<NivelLead, number>> {
    const cuenta: Record<NivelLead, number> = { frio: 0, tibio: 0, caliente: 0 };
    // Un identificador por lote: los cambios de temperatura de una misma corrida quedan unidos en la auditoría.
    const solicitudId = randomUUID();
    for (const lead of leads) {
      const { nivel, puntaje, resultado, servicioId } = this.evaluarLead(lead, entrada);

      // El puntaje de un lead de demostración es de demostración: hereda la
      // marca del lead. Sin esto, el recálculo dejaba puntajes sin `es_demo`
      // colgando de leads de demo (medido en producción).
      // 059 (ficha de Chatwoot): una temperatura fijada a mano por
      // una asesora NO se pisa: `nivel` se queda en `nivel_fijado` hasta
      // «Volver a automático»; `score` y `detalle` sí se recalculan.
      // «cambio de temperatura visible»: el nivel anterior sale de
      // la misma sentencia (el CTE ve la fila de antes del UPSERT) para dejar
      // en la bitácora del lead cada cambio que haga el recálculo.
      const guardado = await this.db.query<{ nivel: NivelLead; score: number; nivel_anterior: NivelLead | null; score_anterior: number | null }>(
        `WITH previo AS (SELECT nivel, score FROM lead_scores WHERE lead_id = $1)
         INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel, detalle, valor_estimado_cop, calculado_en, es_demo)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6, now(), $7)
         ON CONFLICT (lead_id) DO UPDATE
         SET score = EXCLUDED.score, nivel = coalesce(lead_scores.nivel_fijado, EXCLUDED.nivel), detalle = EXCLUDED.detalle,
             valor_estimado_cop = EXCLUDED.valor_estimado_cop, calculado_en = now(), es_demo = EXCLUDED.es_demo
         RETURNING lead_scores.nivel, lead_scores.score,
                   (SELECT nivel FROM previo) AS nivel_anterior, (SELECT score FROM previo) AS score_anterior`,
        [
          lead.id,
          cuentaId,
          puntaje,
          nivel,
          JSON.stringify(resultado.detalle),
          resultado.valorEstimadoCop,
          lead.es_demo,
        ],
      );
      const fila = guardado.rows[0];
      cuenta[fila?.nivel ?? nivel] += 1;
      if (fila?.nivel_anterior && fila.nivel_anterior !== fila.nivel) {
        await this.auditor.registrar({
          cuentaId,
          actorId: null,
          accion: 'lead_temperatura_recalculada',
          recurso: 'lead',
          recursoId: lead.id,
          solicitudId,
          antes: { nivel: fila.nivel_anterior, puntaje: fila.score_anterior },
          // Qué la movió: los aportes de cada criterio, sin el valor estimado.
          despues: { nivel: fila.nivel, puntaje: fila.score, aportes: resultado.detalle },
        });
      }

      // Guarda el servicio derivado del tratamiento que detectó el
      // clasificador (punto 3 del encargo), nunca el texto del cliente
      // Solo si el lead todavía no tiene uno: una preferencia fijada
      // a mano (`fijarPreferencia`) o una reclasificación manual no se pisan
      // con lo que infiera el clasificador.
      if (servicioId) {
        // Solo si no tiene: con uno ya puesto, el UPDATE no cambiaba nada pero
        // movía `actualizado_en` (`leads_touch`) en cada recálculo.
        await this.db.query(
          `UPDATE leads SET servicio_interes_id = $3
           WHERE id = $1 AND cuenta_id = $2 AND servicio_interes_id IS NULL`,
          [lead.id, cuentaId, servicioId],
        );
      }
    }
    return cuenta;
  }

  /**
   * cómo quedarían los leads abiertos con las reglas guardadas o con las que se quieren
   * probar (`cuerpo`, la misma forma que `PATCH scoring/criterios`; vacío = las guardadas), SIN escribir nada: ni
   * puntajes, ni auditoría, ni servicios, ni etiquetas de Chatwoot. Usa la misma evaluación que el recálculo
   * ({@link evaluarLead}), así que da lo mismo que daría guardar. Respeta la temperatura puesta a mano.
   *
   * Las etiquetas que cambiarían se cuentan con la regla de `etiquetas-temperatura.ts` (su conversación más reciente,
   * un lead por conversación, solo leads activos y reales), contra las etiquetas que la conversación tiene ahora.
   */
  async simular(contexto: Contexto, cuerpo: unknown): Promise<SimulacionTemperaturaVista> {
    const cuentaId = exigirCuenta(contexto);
    const vacio =
      cuerpo === undefined || cuerpo === null || (typeof cuerpo === 'object' && !Array.isArray(cuerpo) && Object.keys(cuerpo).length === 0);
    const cambios = vacio ? undefined : this.leerConfiguracion(cuerpo);
    const entrada = await this.entradaRecalculo(cuentaId, cambios);

    const actual: Record<NivelLead, number> = { frio: 0, tibio: 0, caliente: 0 };
    const distribucion: Record<NivelLead, number> = { frio: 0, tibio: 0, caliente: 0 };
    const motivos: Record<NivelLead, Map<MotivoSimulacion, number>> = { frio: new Map(), tibio: new Map(), caliente: new Map() };
    const paraEtiquetas: LeadConNivel<NivelLead>[] = [];
    let leads = 0;
    let cambian = 0;
    let conConversacion = 0;
    let despuesDe: string | null = null;
    for (;;) {
      const lote: { rows: FilaLeadSimulacion[] } = await this.db.query<FilaLeadSimulacion>(
        `SELECT l.id, l.nombre_cifrado, l.telefono_cifrado, l.telefono_hash, l.canal, l.estado, l.notas, l.primera_respuesta_en,
                l.creado_en, l.es_demo, l.servicio_interes_id, s.nivel AS nivel_actual, s.nivel_fijado,
                (${sqlLeadActivo('l')} AND NOT l.es_demo) AS con_etiqueta
         FROM leads l LEFT JOIN lead_scores s ON s.lead_id = l.id
         WHERE l.cuenta_id = $1 AND l.estado <> 'convertido' AND ($2::uuid IS NULL OR l.id > $2::uuid)
         ORDER BY l.id
         LIMIT $3`,
        [cuentaId, despuesDe, LOTE_RECALCULO],
      );
      for (const lead of lote.rows) {
        const evaluacion = this.evaluarLead(lead, entrada);
        const nivel = lead.nivel_fijado ?? evaluacion.nivel;
        const motivo: MotivoSimulacion = lead.nivel_fijado ? 'puesta_a_mano' : evaluacion.motivo;
        leads += 1;
        if (lead.nivel_actual) actual[lead.nivel_actual] += 1;
        distribucion[nivel] += 1;
        motivos[nivel].set(motivo, (motivos[nivel].get(motivo) ?? 0) + 1);
        if (lead.nivel_actual !== nivel) cambian += 1;
        if (evaluacion.tieneConversacion) conConversacion += 1;
        if (lead.con_etiqueta) paraEtiquetas.push({ id: lead.id, telefono_hash: lead.telefono_hash ?? null, nivel, fijada: lead.nivel_fijado !== null });
      }
      const ultimo = lote.rows[lote.rows.length - 1];
      if (lote.rows.length < LOTE_RECALCULO || !ultimo) break;
      despuesDe = ultimo.id;
    }

    const { ganador } = conversacionPorLead(paraEtiquetas, entrada.indice);
    let etiquetasQueCambian = 0;
    for (const { conversacion, nivel } of ganador.values()) if (!yaTiene(conversacion.etiquetas, nivel)) etiquetasQueCambian += 1;

    const lista = (nivel: NivelLead) =>
      [...motivos[nivel].entries()]
        .map(([motivo, cantidad]) => ({ motivo, texto: TEXTO_MOTIVO_SIMULACION[motivo], cantidad }))
        .sort((a, b) => b.cantidad - a.cantidad || a.motivo.localeCompare(b.motivo));
    // Solo conteos en el registro: ningún dato de lead.
    this.log.log(
      `Simulación de temperatura: ${leads} leads → caliente ${distribucion.caliente}, tibio ${distribucion.tibio}, frío ${distribucion.frio}; ` +
        `${cambian} cambian; ${etiquetasQueCambian} etiquetas cambiarían; ${conConversacion} con conversación leída.`,
    );
    return {
      leads,
      porSenales: entrada.umbrales.temperatura.porSenales,
      actual,
      distribucion,
      cambianDeTemperatura: cambian,
      motivos: { caliente: lista('caliente'), tibio: lista('tibio'), frio: lista('frio') },
      etiquetas: {
        encendidas: interruptorDelPanelEncendido('etiquetas_temperatura'),
        cambian: etiquetasQueCambian,
        conversaciones: ganador.size,
      },
      foto: { conversaciones: this.sincronizador.todas().length, leadsConConversacion: conConversacion },
    };
  }

  /**
   * Conversaciones de WhatsApp de la cuenta, indexadas por el hash del
   * teléfono (el mismo que usa `leads.telefono_hash`). Vacío si la cuenta no
   * es la que tiene Chatwoot conectado (hoy un solo negocio), igual que
   * `CasosConversaciones.preparar()`. Público para el panel de leads
   * que lee de aquí la última actividad.
   */
  async indicePorHashDeLaCuenta(cuentaId: string): Promise<Map<string, ConversacionDerivada[]>> {
    return (await this.indiceDeConversaciones(cuentaId)).porHash;
  }

  /**
   * (adenda): las conversaciones de la cuenta por teléfono y por ficha del CRM (`crm/conversaciones-del-lead.ts`,
   * la misma regla que las etiquetas). Vacío si la cuenta no es la que tiene Chatwoot conectado.
   */
  private async indiceDeConversaciones(cuentaId: string): Promise<IndiceConversacionesLead> {
    if ((await this.cuentaDeChatwoot()) !== cuentaId) return indiceConversacionesLead([]);
    return indiceConversacionesLead(this.sincronizador.todas());
  }

  /**
   * La cuenta de Chatwoot es la cuenta activa del CRM (misma regla que
   * `CasosConversaciones.esCuentaDeChatwoot`). Se duplica aquí, en vez de
   * importarla de `CasosConversaciones`, para no acoplar el scoring a esa
   * clase por una consulta de una fila; con caché de 60 s por lo mismo que
   * allá: no es un dato que cambie seguido.
   */
  private async cuentaDeChatwoot(): Promise<string | null> {
    const ahora = Date.now();
    if (!this.cuentaChatwootCache || ahora >= this.cuentaChatwootCache.expira) {
      const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
      this.cuentaChatwootCache = { id: fila.rows[0]?.id ?? null, expira: ahora + 60_000 };
    }
    return this.cuentaChatwootCache.id;
  }

  /**
   * Reclasificación manual con justificación.
   *
   * La asesora sabe cosas que el motor no: se le permite mover la tarjeta,
   * pero queda registrado quién y por qué.
   */
  async reclasificar(contexto: Contexto, leadId: string, cuerpo: unknown): Promise<TarjetaLead> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'lead', leadId);
    const datos = this.leerReclasificacion(cuerpo);

    // La pertenencia del lead se comprueba ANTES de escribir nada. Comprobarla
    // después dejaba que una cuenta reclasificara un lead de otra: la API
    // devolvía 404 al no encontrar la tarjeta, pero las filas ya estaban
    // insertadas y el nivel del lead ajeno había cambiado.
    const propio = await this.db.query<{ nivel: NivelLead | null; score: number | null; es_demo: boolean }>(
      `SELECT s.nivel, s.score, l.es_demo FROM leads l
       LEFT JOIN lead_scores s ON s.lead_id = l.id
       WHERE l.id = $1 AND l.cuenta_id = $2`,
      [leadId, cuentaId],
    );
    if ((propio.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese lead.');
    const anterior = propio.rows[0]?.nivel ?? 'frio';
    const scoreActual = propio.rows[0]?.score ?? 0;
    // Reclasificar un lead de demostración deja filas de demostración.
    const esDemo = propio.rows[0]?.es_demo === true;

    // reclasificar en el tablero es una decisión de una persona, como fijarla en Chatwoot: queda a
    // mano (`panel_crm`, con quién y cuándo) y el recálculo no la pisa. Antes respondía 409 si estaba fijada en
    // Chatwoot y, si no, el recálculo la devolvía a la del motor a los 5 minutos.
    // [: la última decisión de una persona manda, la tome en Chatwoot o en el CRM (reemplaza la opción por
    // defecto de a). Opción por defecto; decide el equipo.]
    const actor = await this.db.query<{ nombre_completo: string | null }>(`SELECT nombre_completo FROM usuarios WHERE id = $1`, [contexto.actor.id]);
    const nombre = (actor.rows[0]?.nombre_completo ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || null;
    await this.db.transaccion(async cliente => {
      await cliente.query(
        `INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel, detalle, es_demo, nivel_fijado, fijado_por_nombre, fijado_por_usuario_id, fijado_vista, fijado_en)
         VALUES ($1,$2,$3,$4,'[]'::jsonb,$5,$4,$6,$7,'panel_crm', now())
         ON CONFLICT (lead_id) DO UPDATE SET nivel = EXCLUDED.nivel, calculado_en = now(), es_demo = EXCLUDED.es_demo,
           nivel_fijado = EXCLUDED.nivel, fijado_por_nombre = EXCLUDED.fijado_por_nombre, fijado_por_usuario_id = EXCLUDED.fijado_por_usuario_id,
           fijado_por_chatwoot_id = NULL, fijado_vista = 'panel_crm', fijado_en = now()`,
        [leadId, cuentaId, scoreActual, datos.nivel, esDemo, nombre, contexto.actor.id],
      );
      await cliente.query(
        `INSERT INTO reclasificaciones_lead (id, lead_id, cuenta_id, nivel_anterior, nivel_nuevo, justificacion, actor_id, es_demo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [randomUUID(), leadId, cuentaId, anterior, datos.nivel, datos.justificacion, contexto.actor.id, esDemo],
      );
    });

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'lead_reclasificado',
      recurso: 'lead',
      recursoId: leadId,
      solicitudId: contexto.solicitudId,
      antes: { nivel: anterior },
      despues: { nivel: datos.nivel, justificacion: datos.justificacion, fijada: true, vista: 'panel_crm' },
    });

    return this.tarjetaDe(contexto, cuentaId, leadId);
  }

  /**
   * «Volver a automática» desde el CRM (`POST /api/scoring/leads/:id/temperatura-automatica`), el mismo
   * `soltarNivel` del botón de la ficha de Chatwoot. Sin nada a mano, no cambia nada. Devuelve la tarjeta.
   */
  async volverAAutomatica(contexto: Contexto, leadId: string): Promise<TarjetaLead> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'lead', leadId);
    await this.soltarNivel(cuentaId, leadId, { vista: 'panel_crm', usuarioId: contexto.actor.id });
    return this.tarjetaDe(contexto, cuentaId, leadId);
  }

  /**
   * Ficha de Chatwoot (059;, decisión 2
   * «Etapa y temperatura»): una asesora FIJA la temperatura de un lead. Queda
   * `nivel` = `nivel_fijado`, con quién (usuario de Chatwoot) y cuándo, y el
   * recálculo no la pisa hasta {@link soltarNivel}. Lo que leen las etiquetas
   * de Chatwoot (CRM_ETIQUETAS_TEMPERATURA) y los segmentos de campañas es
   * `nivel`: cambian con ella. Sin puntaje todavía, primero se calcula (así
   * `score` y `detalle` explican qué diría la regla). Solo leads sin convertir
   * y de la cuenta (404 si no). La auditoría lleva el id de Chatwoot, nunca el
   * nombre. El permiso (sesión de Chatwoot que ve esa conversación y teléfono
   * verificado) lo comprueba quien llama (`CasosFichaContacto`).
   */
  async fijarNivel(
    cuentaId: string,
    leadId: string,
    nivel: NivelLead,
    quien: QuienFijaTemperatura,
  ): Promise<{ cambio: boolean }> {
    const vista = quien.vista ?? 'ficha_chatwoot';
    const chatwootId = quien.chatwootUsuarioId ?? null;
    const usuarioId = quien.usuarioId ?? null;
    const lead = await this.leadAbierto(cuentaId, leadId);
    const leer = () =>
      this.db.query<{ nivel: NivelLead; nivel_fijado: NivelLead | null }>(
        `SELECT nivel, nivel_fijado FROM lead_scores WHERE lead_id = $1 AND cuenta_id = $2`,
        [leadId, cuentaId],
      );
    let actual = (await leer()).rows[0];
    if (!actual && lead.telefono_hash) {
      await this.recalcularCuenta(cuentaId, [lead.telefono_hash]);
      actual = (await leer()).rows[0];
    }
    if (!actual) {
      // Sin teléfono que recalcular: una fila mínima (sin criterios) para poder fijarla.
      await this.db.query(
        `INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel, detalle, es_demo) VALUES ($1,$2,0,$3,'[]'::jsonb,$4)
         ON CONFLICT (lead_id) DO NOTHING`,
        [leadId, cuentaId, nivel, lead.es_demo],
      );
      actual = (await leer()).rows[0];
    }
    const limpio = (quien.nombre ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const nombre = limpio || (chatwootId !== null ? `Usuario ${chatwootId} de Chatwoot` : null);
    const hecho = await this.db.query(
      `UPDATE lead_scores
       SET nivel = $3, nivel_fijado = $3, fijado_por_chatwoot_id = $4, fijado_por_nombre = $5, fijado_en = now(),
           fijado_vista = $6, fijado_por_usuario_id = $7
       WHERE lead_id = $1 AND cuenta_id = $2
         AND (nivel_fijado IS DISTINCT FROM $3 OR fijado_por_chatwoot_id IS DISTINCT FROM $4
              OR fijado_vista IS DISTINCT FROM $6 OR fijado_por_usuario_id IS DISTINCT FROM $7::uuid)`,
      [leadId, cuentaId, nivel, chatwootId, nombre, vista, usuarioId],
    );
    if ((hecho.rowCount ?? 0) === 0) return { cambio: false };
    await this.auditor.registrar({
      cuentaId,
      actorId: usuarioId,
      accion: 'lead_temperatura_fijada',
      recurso: 'lead',
      recursoId: leadId,
      solicitudId: randomUUID(),
      antes: { nivel: actual?.nivel ?? null, fijada: actual?.nivel_fijado !== null && actual?.nivel_fijado !== undefined },
      despues: { nivel, fijada: true, vista, chatwootUsuarioId: chatwootId, chatwootConversacionId: quien.conversacionId ?? null },
    });
    return { cambio: true };
  }

  /**
   * «Volver a automático» (059): quita la temperatura fijada y deja la del
   * motor ya (con el puntaje guardado y los umbrales de la cuenta), y luego
   * recalcula ese lead. Sin nada fijado, no hace nada ni audita.
   *
   * Atómico (auditoría independiente, corrección 7): el UPDATE
   * solo suelta lo fijado TAL COMO SE LEYÓ (`nivel_fijado` y `fijado_en`, este
   * en texto para no perder los microsegundos). Si otra asesora lo fijó otra
   * vez entre la lectura y el UPDATE, 409 y su temperatura se queda; si ya lo
   * soltó otra, no hace nada ni audita.
   */
  async soltarNivel(
    cuentaId: string,
    leadId: string,
    quien: { vista?: VistaTemperaturaManual | 'cambio_de_etapa'; chatwootUsuarioId?: number | null; usuarioId?: string | null; conversacionId?: number | null },
  ): Promise<{ cambio: boolean }> {
    const lead = await this.leadAbierto(cuentaId, leadId);
    const umbrales = await this.umbralesDe(cuentaId);
    const antes = await this.db.query<{ nivel: NivelLead; score: number; nivel_fijado: NivelLead; fijado_en: string }>(
      `SELECT nivel, score, nivel_fijado, fijado_en::text AS fijado_en
       FROM lead_scores WHERE lead_id = $1 AND cuenta_id = $2 AND nivel_fijado IS NOT NULL`,
      [leadId, cuentaId],
    );
    const fila = antes.rows[0];
    if (!fila) return { cambio: false };
    const automatico = nivelDe(fila.score, umbrales);
    const hecho = await this.db.query(
      `UPDATE lead_scores SET nivel = $3, nivel_fijado = NULL, fijado_por_chatwoot_id = NULL, fijado_por_nombre = NULL, fijado_en = NULL,
         fijado_vista = NULL, fijado_por_usuario_id = NULL
       WHERE lead_id = $1 AND cuenta_id = $2 AND nivel_fijado = $4 AND fijado_en = $5::timestamptz`,
      [leadId, cuentaId, automatico, fila.nivel_fijado, fila.fijado_en],
    );
    if ((hecho.rowCount ?? 0) === 0) {
      const sigue = await this.db.query(`SELECT 1 FROM lead_scores WHERE lead_id = $1 AND cuenta_id = $2 AND nivel_fijado IS NOT NULL`, [leadId, cuentaId]);
      if ((sigue.rowCount ?? 0) > 0) throw new ErrorConflicto('Otra persona cambió la temperatura mientras tanto. Recarga para verla.');
      return { cambio: false };
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: quien.usuarioId ?? null,
      accion: 'lead_temperatura_automatica',
      recurso: 'lead',
      recursoId: leadId,
      solicitudId: randomUUID(),
      antes: { nivel: fila.nivel, fijada: true },
      despues: { nivel: automatico, fijada: false, vista: quien.vista ?? 'ficha_chatwoot', chatwootUsuarioId: quien.chatwootUsuarioId ?? null, chatwootConversacionId: quien.conversacionId ?? null },
    });
    // Con las señales de ahora (el puntaje guardado puede ser de hace un rato).
    if (lead.telefono_hash) await this.recalcularCuenta(cuentaId, [lead.telefono_hash]);
    return { cambio: true };
  }

  /** Un lead sin convertir de la cuenta (404 si no). */
  private async leadAbierto(cuentaId: string, leadId: string): Promise<{ telefono_hash: string | null; es_demo: boolean }> {
    const fila = await this.db.query<{ telefono_hash: string | null; es_demo: boolean }>(
      `SELECT telefono_hash, es_demo FROM leads WHERE id = $1 AND cuenta_id = $2 AND estado <> 'convertido' AND cliente_id IS NULL`,
      [leadId, cuentaId],
    );
    const lead = fila.rows[0];
    if (!lead) throw new ErrorNoEncontrado('No encontramos ese lead (o ya se convirtió en cliente).');
    return lead;
  }

  /** Marca que alguien respondió: detiene el reloj del SLA. */
  async marcarPrimeraRespuesta(contexto: Contexto, leadId: string): Promise<{ registrada: true }> {
    const cuentaId = exigirCuenta(contexto);
    await exigirVisible(this.db, contexto, cuentaId, 'lead', leadId);
    const detenido = await detenerRelojSla(this.db, leadId, cuentaId, { asignarA: contexto.actor.id });
    if (!detenido) {
      // Ya estaba respondido o no existe: no es un error que deba frenar a la
      // asesora, pero tampoco se inventa un registro.
      const existe = await this.db.query(`SELECT id FROM leads WHERE id = $1 AND cuenta_id = $2`, [
        leadId,
        cuentaId,
      ]);
      if ((existe.rowCount ?? 0) === 0) throw new ErrorNoEncontrado('No encontramos ese lead.');
    }
    return { registrada: true };
  }

  private async criteriosDe(cuentaId: string): Promise<Criterio[]> {
    const consulta = await this.db.query<{
      codigo: string; nombre: string; tipo: Criterio['tipo']; peso: number; terminos: string[] | null;
    }>(
      `SELECT codigo, nombre, tipo, peso, terminos FROM criterios_scoring
       WHERE cuenta_id = $1 AND activo ORDER BY peso DESC`,
      [cuentaId],
    );
    return consulta.rows.map(fila => ({ ...fila, terminos: fila.terminos ?? [] }));
  }

  /**
   * Todos los criterios, encendidos y apagados, para la pantalla de reglas.
   * El motor sigue leyendo solo los activos ({@link criteriosDe}). Orden fijo
   * (activos primero, luego por peso y código) para que no salten de sitio.
   */
  private async todosLosCriteriosDe(cuentaId: string): Promise<(Criterio & { activo: boolean; terminos: string[] })[]> {
    const consulta = await this.db.query<{
      codigo: string; nombre: string; tipo: Criterio['tipo']; peso: number; activo: boolean; terminos: string[] | null;
    }>(
      `SELECT codigo, nombre, tipo, peso, activo, terminos FROM criterios_scoring
       WHERE cuenta_id = $1 ORDER BY activo DESC, peso DESC, codigo`,
      [cuentaId],
    );
    return consulta.rows.map(fila => ({ ...fila, terminos: fila.terminos ?? [] }));
  }

  /** Quién y cuándo cambió por última vez las reglas (`umbrales_scoring.actualizado_*`). `por` es `null` en la configuración inicial. */
  private async ultimaActualizacionDe(cuentaId: string): Promise<ActualizacionScoring | null> {
    const consulta = await this.db.query<{ actualizado_en: Date | string; por: string | null }>(
      `SELECT us.actualizado_en, u.nombre_completo AS por
       FROM umbrales_scoring us
       LEFT JOIN usuarios u ON u.id = us.actualizado_por
       WHERE us.cuenta_id = $1`,
      [cuentaId],
    );
    const fila = consulta.rows[0];
    if (!fila) return null;
    return { en: new Date(fila.actualizado_en).toISOString(), por: fila.por };
  }

  /** Umbrales y minutos del SLA de la cuenta, con sus valores por defecto. Público para el panel de leads. */
  async umbralesDe(cuentaId: string): Promise<UmbralesCuenta> {
    const consulta = await this.db.query<{
      umbral_tibio: number; umbral_caliente: number; sla_primera_respuesta_min: number;
      temperatura_por_senales: boolean; dias_enfriar_caliente: number; dias_enfriar_tibio: number; min_mensajes_tibio: number;
    }>(
      `SELECT umbral_tibio, umbral_caliente, sla_primera_respuesta_min,
              temperatura_por_senales, dias_enfriar_caliente, dias_enfriar_tibio, min_mensajes_tibio
       FROM umbrales_scoring WHERE cuenta_id = $1`,
      [cuentaId],
    );
    const fila = consulta.rows[0];
    return {
      umbralTibio: fila?.umbral_tibio ?? 40,
      umbralCaliente: fila?.umbral_caliente ?? 70,
      slaMinutos: fila?.sla_primera_respuesta_min ?? SLA_MINUTOS_POR_DEFECTO,
      temperatura: fila
        ? {
            porSenales: fila.temperatura_por_senales,
            diasEnfriarCaliente: fila.dias_enfriar_caliente,
            diasEnfriarTibio: fila.dias_enfriar_tibio,
            minMensajesTibio: fila.min_mensajes_tibio,
          }
        : REGLAS_TEMPERATURA_POR_DEFECTO,
    };
  }

  /** Busca en el texto del lead un servicio del catálogo. */
  private servicioDe<T extends { nombre: string }>(texto: string, servicios: T[]): T | null {
    const plano = texto
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase();
    for (const servicio of servicios) {
      const nombre = servicio.nombre
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .toLowerCase();
      if (nombre.length > 3 && plano.includes(nombre)) return servicio;
    }
    return null;
  }

  private leerConfiguracion(cuerpo: unknown): {
    pesos: { codigo: string; peso: number; activo: boolean }[];
    umbrales: (UmbralesCuenta) | null;
  } {
    const origen = this.objeto(cuerpo);
    const detalles: { campo: string; mensaje: string }[] = [];

    const pesos: { codigo: string; peso: number; activo: boolean }[] = [];
    for (const crudo of Array.isArray(origen.pesos) ? origen.pesos : []) {
      const item = (crudo ?? {}) as Record<string, unknown>;
      const codigo = typeof item.codigo === 'string' ? item.codigo : '';
      const peso = Number(item.peso);
      if (!codigo || !Number.isInteger(peso) || peso < 0 || peso > 100) {
        detalles.push({ campo: 'pesos', mensaje: 'Cada peso va entre 0 y 100.' });
        break;
      }
      // `activo` es opcional: sin él manda el peso (> 0 encendido), como antes.
      if (item.activo !== undefined && typeof item.activo !== 'boolean') {
        detalles.push({ campo: 'pesos', mensaje: '«activo» va como verdadero o falso.' });
        break;
      }
      pesos.push({ codigo, peso, activo: item.activo !== false });
    }

    let umbrales: (UmbralesCuenta) | null = null;
    if (origen.umbrales) {
      const crudo = origen.umbrales as Record<string, unknown>;
      const tibio = Number(crudo.umbralTibio);
      const caliente = Number(crudo.umbralCaliente);
      const sla = Number(crudo.slaMinutos);
      const t = (crudo.temperatura ?? {}) as Record<string, unknown>;
      const temperatura: ReglasTemperatura = {
        porSenales: t.porSenales === undefined ? REGLAS_TEMPERATURA_POR_DEFECTO.porSenales : t.porSenales === true,
        diasEnfriarCaliente: t.diasEnfriarCaliente === undefined ? REGLAS_TEMPERATURA_POR_DEFECTO.diasEnfriarCaliente : Number(t.diasEnfriarCaliente),
        diasEnfriarTibio: t.diasEnfriarTibio === undefined ? REGLAS_TEMPERATURA_POR_DEFECTO.diasEnfriarTibio : Number(t.diasEnfriarTibio),
        minMensajesTibio: t.minMensajesTibio === undefined ? REGLAS_TEMPERATURA_POR_DEFECTO.minMensajesTibio : Number(t.minMensajesTibio),
      };
      if (t.porSenales !== undefined && typeof t.porSenales !== 'boolean') {
        detalles.push({ campo: 'porSenales', mensaje: 'Verdadero o falso.' });
      }
      if (!Number.isInteger(temperatura.diasEnfriarCaliente) || temperatura.diasEnfriarCaliente < 1 || temperatura.diasEnfriarCaliente > 365) {
        detalles.push({ campo: 'diasEnfriarCaliente', mensaje: 'Entre 1 y 365 días.' });
      }
      if (!Number.isInteger(temperatura.diasEnfriarTibio) || temperatura.diasEnfriarTibio < 1 || temperatura.diasEnfriarTibio > 365) {
        detalles.push({ campo: 'diasEnfriarTibio', mensaje: 'Entre 1 y 365 días.' });
      }
      if (!Number.isInteger(temperatura.minMensajesTibio) || temperatura.minMensajesTibio < 1 || temperatura.minMensajesTibio > 20) {
        detalles.push({ campo: 'minMensajesTibio', mensaje: 'Entre 1 y 20 mensajes.' });
      }
      if (!Number.isInteger(tibio) || tibio < 1 || tibio > 99) {
        detalles.push({ campo: 'umbralTibio', mensaje: 'Entre 1 y 99.' });
      }
      if (!Number.isInteger(caliente) || caliente <= tibio || caliente > 100) {
        detalles.push({ campo: 'umbralCaliente', mensaje: 'Mayor que el de tibio y hasta 100.' });
      }
      if (!Number.isInteger(sla) || sla < 1) {
        detalles.push({ campo: 'slaMinutos', mensaje: 'Minutos mayores que cero.' });
      }
      if (detalles.length === 0) {
        umbrales = { umbralTibio: tibio, umbralCaliente: caliente, slaMinutos: sla, temperatura };
      }
    }

    if (detalles.length > 0) throw new ErrorValidacion('Revisa la configuración.', detalles);
    return { pesos, umbrales };
  }

  /**
   * Una señal del negocio: nombre (3-120), entre 1 y 30 palabras o frases
   * (2-60 caracteres, sin repetir) y peso 0-100. Llegan como lista o como
   * texto separado por comas, que es como las escribe una persona.
   */
  private leerSenal(cuerpo: unknown): { nombre: string; terminos: string[]; peso: number } {
    const origen = this.objeto(cuerpo);
    const nombre = typeof origen.nombre === 'string' ? origen.nombre.replace(/\s+/g, ' ').trim() : '';
    const crudos = Array.isArray(origen.terminos)
      ? origen.terminos
      : typeof origen.terminos === 'string'
        ? origen.terminos.split(',')
        : [];
    const terminos: string[] = [];
    for (const crudo of crudos) {
      const termino = typeof crudo === 'string' ? crudo.replace(/\s+/g, ' ').trim().toLowerCase() : '';
      if (termino && !terminos.includes(termino)) terminos.push(termino);
    }
    const peso = Number(origen.peso);
    const detalles: { campo: string; mensaje: string }[] = [];
    if (nombre.length < 3 || nombre.length > 120) detalles.push({ campo: 'nombre', mensaje: 'Entre 3 y 120 caracteres.' });
    if (terminos.length === 0 || terminos.length > 30) {
      detalles.push({ campo: 'terminos', mensaje: 'Escribe entre 1 y 30 palabras, separadas por comas.' });
    } else if (terminos.some(termino => termino.length < 2 || termino.length > 60)) {
      detalles.push({ campo: 'terminos', mensaje: 'Cada palabra o frase va de 2 a 60 caracteres.' });
    }
    if (!Number.isInteger(peso) || peso < 0 || peso > 100) detalles.push({ campo: 'peso', mensaje: 'Entre 0 y 100.' });
    if (detalles.length > 0) throw new ErrorValidacion('Revisa la señal.', detalles);
    return { nombre, terminos, peso };
  }

  private leerReclasificacion(cuerpo: unknown): { nivel: NivelLead; justificacion: string } {
    const origen = this.objeto(cuerpo);
    const nivel = origen.nivel;
    const justificacion = typeof origen.justificacion === 'string' ? origen.justificacion.trim() : '';
    const detalles: { campo: string; mensaje: string }[] = [];
    if (nivel !== 'frio' && nivel !== 'tibio' && nivel !== 'caliente') {
      detalles.push({ campo: 'nivel', mensaje: 'Usa frio, tibio o caliente.' });
    }
    // Se exige justificación porque mover una tarjeta a mano contradice al
    // motor: quien lo haga debe poder explicarlo después.
    if (justificacion.length < 3 || justificacion.length > 300) {
      detalles.push({ campo: 'justificacion', mensaje: 'Entre 3 y 300 caracteres.' });
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa la reclasificación.', detalles);
    return { nivel: nivel as NivelLead, justificacion };
  }

  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
      throw new ErrorValidacion('El cuerpo debe ser un objeto.', [
        { campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' },
      ]);
    }
    return cuerpo as Record<string, unknown>;
  }
}
