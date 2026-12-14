import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import {
  ACCIONES_AUDITORIA_AGENDA_IA,
  AJUSTES_INICIALES_AGENDA_IA,
  abonoParaCitaAgendaIa,
  TIPOS_ABONO_AGENDA_IA,
  type TipoAbonoAgendaIa,
  ESTADOS_RESERVA_AGENDA_IA,
  NOMBRE_ESTADO_RESERVA_AGENDA_IA,
  FORMATO_ENTRADA_INSTANTE_AGENDA_IA,
  LIMITES_AGENDA_IA,
  MOTIVO_ESCALAR_AGENDA_IA,
  PARTES_PERFIL_AGENDA_IA,
  TIPOS_BLOQUEO_AGENDA_IA,
  ZONA_AGENDA_IA,
  erroresPeticionConfirmarAgendaIa,
  partesFaltantesAgendaIa,
  type AccionAuditoriaAgendaIa,
  type AjustesAgendaIa,
  type BloqueoAgendaIa,
  type BloqueoResumenAgendaIa,
  type CalendarioAgendaIa,
  type CambioHistorialAgendaIa,
  type DetalleCampo,
  type DiaCalendarioAgendaIa,
  type EstadoReservaAgendaIa,
  type FranjaAgendaIa,
  type HorarioDiaAgendaIa,
  type MotivoAgendaIa,
  type MotivoLiberacionAgendaIa,
  type MotivoNoConfirmadaAgendaIa,
  type ParteDelPerfilAgendaIa,
  type ReservaAgendaIa,
  type RespuestaApartarAgendaIa,
  type RespuestaConfirmarAgendaIa,
  type RespuestaFranjasAgendaIa,
  type RespuestaLiberarAgendaIa,
  type RespuestaValidarAgendaIa,
  type TipoBloqueoAgendaIa,
  type VistaAjustesAgendaIa,
  type AvisoProfesionalesSinHorarioAgendaIa,
  MAXIMO_CITAS_VIGENTES_AGENDA_IA,
  type CitaVigenteAgendaIa,
  type MotivoNoCambiadaAgendaIa,
  type RespuestaCancelarAgendaIa,
  type RespuestaCitasAgendaIa,
  type RespuestaReagendarAgendaIa,
  resumenReglaServicioAgendaIa,
} from '../../comun/contratos';
import { SQL_ESTADOS_CITA_QUE_NO_OCUPAN } from '../../agenda/maquina-citas';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { exigirCuenta } from '../exigir';
import { FESTIVOS_NACIONALES } from '../protocolos/motor-protocolos';
import {
  MotorAgendaIa,
  diasEntre,
  esFecha,
  esHora,
  profesionalesSinHorario,
  fechaBogota,
  instanteBogota,
  isoBogota,
  minutosDe,
  sumarDias,
  ultimoFestivoConocido,
  type AjustesMotor,
  type BloqueoMotor,
  type FranjaValida,
  type HorarioMotor,
  type Intervalo,
} from './motor-agenda-ia';
import { avisoProfesionalesSinHorario, cargarReglaMotor } from './reglas-servicio-agenda-ia';

/** El reloj de la agenda. Se inyecta para que las pruebas fijen «ahora». */
export const RELOJ_AGENDA_IA = Symbol('RELOJ_AGENDA_IA');
export type RelojAgendaIa = () => Date;

/** La vista de `query` en Nest (pg) y en las pruebas (PGlite), también dentro de una transacción. */
interface Consultable {
  query<T extends QueryResultRow = any>(texto: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number | null }>;
}

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ES_IDEMPOTENCIA = /^[A-Za-z0-9:_.-]+$/;
const ES_CONVERSACION = /^[0-9]{1,20}$/;
/** Caracteres de control: un texto libre de una línea no los lleva. */
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * Columnas de una reserva para la vista del panel y para repetir un apartado.
 * con el motivo de liberación, cuándo cambió por última vez
 * y la caducidad de su cuenta (para «caduca en …»).
 */
const SQL_RESERVA = `
  SELECT r.id, r.inicio, r.fin, r.estado, r.escalada, r.chatwoot_conversacion_id, r.servicio, r.lead_id, r.cliente_id, r.beneficiario_id,
         r.idempotencia, r.nota, r.creado_en, u.nombre_completo AS decidida_por, r.decidida_en,
         r.motivo_liberacion, r.actualizado_en, aj.caducidad_horas, r.decidida_por_ia,
         r.reagenda_de, r.abono_cop, r.abono_estado
    FROM agenda_ia_reservas r
    LEFT JOIN usuarios u ON u.id = r.decidida_por
    LEFT JOIN agenda_ia_ajustes aj ON aj.cuenta_id = r.cuenta_id`;

/** quien escribe: la conversación y, si se conocen, su lead o su cliente (los del contexto del agente). */
interface Duena {
  conversacionId: string;
  leadId: string | null;
  clienteId: string | null;
}

/** lo que se lee de una reserva para ver, cancelar o mover una cita. */
interface FilaVigente {
  id: string;
  inicio: Date | string;
  fin: Date | string;
  estado: EstadoReservaAgendaIa;
  escalada: boolean;
  chatwoot_conversacion_id: string;
  lead_id: string | null;
  cliente_id: string | null;
  servicio: string | null;
  motivo_liberacion: string | null;
  perfil_dado: string[] | null;
  reagenda_de: string | null;
}

const SQL_VIGENTE = `SELECT r.id, r.inicio, r.fin, r.estado, r.escalada, r.chatwoot_conversacion_id, r.lead_id, r.cliente_id, r.servicio,
       r.motivo_liberacion, r.perfil_dado, r.reagenda_de
  FROM agenda_ia_reservas r`;

/** la reserva es de quien escribe (misma conversación, o su lead o su cliente). Con los números de los parámetros. */
function sqlDeLaDuena(conversacion: number, lead: number, cliente: number): string {
  return `(r.chatwoot_conversacion_id = $${conversacion} OR ($${lead}::uuid IS NOT NULL AND r.lead_id = $${lead}::uuid) OR ($${cliente}::uuid IS NOT NULL AND r.cliente_id = $${cliente}::uuid))`;
}

function esDeLaDuena(fila: Pick<FilaVigente, 'chatwoot_conversacion_id' | 'lead_id' | 'cliente_id'>, d: Duena): boolean {
  return fila.chatwoot_conversacion_id === d.conversacionId || (d.leadId !== null && fila.lead_id === d.leadId) || (d.clienteId !== null && fila.cliente_id === d.clienteId);
}

/** Reservas que caduca una vuelta, como mucho: el resto, en la siguiente. */
export const LIMITE_CADUCIDAD_POR_VUELTA = 200;

/** Lo que hizo una vuelta de caducidad. */
export interface ResultadoCaducidadAgendaIa {
  /** Apartadas vencidas que se leyeron. */
  revisadas: number;
  /** Las que pasaron a `liberada` con motivo `caducada` (y quedaron auditadas). */
  liberadas: number;
  /** Las que fallaron al liberarse: siguen apartadas y se reintentan en la siguiente vuelta. */
  fallidas: number;
}

interface FilaReserva {
  id: string;
  inicio: Date | string;
  fin: Date | string;
  estado: EstadoReservaAgendaIa;
  escalada: boolean;
  chatwoot_conversacion_id: string;
  servicio: string | null;
  lead_id: string | null;
  cliente_id: string | null;
  beneficiario_id: string | null;
  idempotencia: string;
  nota: string | null;
  creado_en: Date | string;
  decidida_por: string | null;
  decidida_en: Date | string | null;
  motivo_liberacion: MotivoLiberacionAgendaIa | null;
  actualizado_en: Date | string;
  caducidad_horas: number | null;
  /** 192: el abono que se pidió al apartar y si ya se validó su pago. */
  abono_cop?: number | null;
  abono_estado?: 'pendiente' | 'recibido' | null;
  /** (062): la confirmó el agente de IA, no una persona. */
  decidida_por_ia: boolean;
  /** (105). */
  reagenda_de?: string | null;
}

interface FilaAjustes {
  activo: boolean;
  capacidad_franja: number;
  franja_min: number;
  margen_min: number;
  horizonte_dias: number;
  caducidad_horas: number;
  profesional_sin_horario_disponible: boolean;
  horas_liberar_citas: number;
  ia_confirma: boolean;
  abono_activo: boolean;
  abono_dias: number;
  abono_tipo: TipoAbonoAgendaIa;
  abono_valor: number;
  actualizado_por: string | null;
  actualizado_en: Date | string;
}

/**
 * Los ajustes guardados de una cuenta: los del motor, la caducidad de las apartadas (048), que el motor no usa, y (
 * 148) si un profesional sin horario cargado cuenta como disponible, que va a la regla del servicio.
 */
type AjustesCuenta = AjustesMotor & {
  caducidadHoras: number;
  profesionalSinHorarioDisponible: boolean;
  horasLiberarCitas: number;
  iaConfirma: boolean;
  abonoActivo: boolean;
  abonoDias: number;
  abonoTipo: TipoAbonoAgendaIa;
  abonoValor: number;
};

/** 192: las columnas de la regla del abono a sus campos (sin fila: apagada). */
function abonoDeFila(fila: Pick<FilaAjustes, 'abono_activo' | 'abono_dias' | 'abono_tipo' | 'abono_valor'>) {
  return {
    abonoActivo: fila.abono_activo === true,
    abonoDias: Number(fila.abono_dias ?? AJUSTES_INICIALES_AGENDA_IA.abonoDias),
    abonoTipo: (fila.abono_tipo ?? 'monto') as TipoAbonoAgendaIa,
    abonoValor: Number(fila.abono_valor ?? 0),
  };
}

function iso(valor: Date | string): string {
  return new Date(valor).toISOString();
}

function objeto(cuerpo: unknown): Record<string, unknown> {
  return typeof cuerpo === 'object' && cuerpo !== null && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
}

function codigoPg(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

/** `09:00:00` (time de PostgreSQL) → `09:00`. */
function hhmm(valor: string | null): string | null {
  return valor === null ? null : valor.slice(0, 5);
}

/** Un instante de la petición: ISO con zona explícita. Sin zona sería la del servidor, y eso no se adivina. */
function leerInstante(valor: unknown, campo: string): Date {
  if (typeof valor !== 'string' || !FORMATO_ENTRADA_INSTANTE_AGENDA_IA.test(valor) || Number.isNaN(Date.parse(valor))) {
    throw new ErrorValidacion('Revisa la hora.', [
      { campo, mensaje: 'Usa ISO 8601 con zona, p. ej. 2026-11-03T09:00:00-05:00.' },
    ]);
  }
  return new Date(valor);
}

/** Texto libre de una línea, recortado; `null` si viene vacío. */
function textoOpcional(valor: unknown, campo: string, largo: number, detalles: DetalleCampo[]): string | null {
  if (valor === undefined || valor === null) return null;
  if (typeof valor !== 'string' || CONTROL.test(valor) || valor.trim().length > largo) {
    detalles.push({ campo, mensaje: `Texto de una línea, hasta ${largo} caracteres.` });
    return null;
  }
  return valor.trim() || null;
}

/**
 * Para comparar un nombre de servicio con el del catálogo: minúsculas, sin tildes, sin signos ni espacios de más.
 * (despliegue de 98759a11): el camino de reglas del agente manda la clave de su base
 * («servicio-de-ejemplo-tercio-superior-»), no el nombre del catálogo («Servicio de ejemplo (tercio superior)»). Guiones,
 * paréntesis y demás signos cuentan como espacio, así las dos formas comparan igual. Exportada para su prueba.
 */
export function nombreComparable(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * «Asesoría» sola no es un servicio. La asesoría es la cita que se aparta; el
 * servicio de interés es para qué es. Aunque el catálogo tenga una fila con ese nombre (la semilla base crea `VAL`,
 * «Asesoría», categoría `consulta`: el requisito previo de todo servicio), no cuenta como servicio de interés.
 * Si el negocio quiere ofrecer una asesoría general como servicio, la crea en su catálogo con su propio nombre. Pura.
 */
export function esAsesoriaSola(nombre: string): boolean {
  return nombreComparable(nombre).replace(/[^a-z]/g, '') === 'asesoria';
}

/** El campo de los 422 por el servicio (el mismo nombre que en la ficha: «Datos para agendar»). */
const CAMPO_SERVICIO = 'servicioInteres';

function entero(valor: unknown, campo: string, min: number, max: number, detalles: DetalleCampo[], paso = 1): number | undefined {
  if (valor === undefined) return undefined;
  if (typeof valor !== 'number' || !Number.isInteger(valor) || valor < min || valor > max || valor % paso !== 0) {
    detalles.push({ campo, mensaje: paso > 1 ? `Entero entre ${min} y ${max}, múltiplo de ${paso}.` : `Entero entre ${min} y ${max}.` });
    return undefined;
  }
  return valor;
}

function franjaAgente(v: FranjaValida): FranjaAgendaIa {
  return { inicio: isoBogota(v.franja.inicio), fin: isoBogota(v.franja.fin), cupoLibre: v.cupoLibre };
}

function resumenBloqueo(b: BloqueoMotor | null): BloqueoResumenAgendaIa | null {
  return b ? { id: b.id, tipo: b.tipo, motivo: b.motivo } : null;
}

/** Las partes del perfil en el orden del contrato: así se guardan en `perfil_dado` y en la auditoría. */
const PARTES_EN_ORDEN: readonly ParteDelPerfilAgendaIa[] = PARTES_PERFIL_AGENDA_IA;

/** Un `Auditor` que escribe con el cliente de una transacción: la traza entra o sale con el cambio. */
function auditorEn(clienteBd: Consultable): Auditor {
  return new Auditor({ query: (texto: string, params?: unknown[]) => clienteBd.query(texto, params) } as unknown as BaseDatos);
}

/** Transiciones que decide una persona desde el panel. */
const TRANSICIONES: Readonly<Record<'confirmar' | 'rechazar' | 'liberar', { desde: readonly EstadoReservaAgendaIa[]; hacia: EstadoReservaAgendaIa }>> = {
  confirmar: { desde: ['apartada', 'escalada'], hacia: 'confirmada' },
  rechazar: { desde: ['apartada', 'escalada'], hacia: 'rechazada' },
  liberar: { desde: ['apartada', 'confirmada'], hacia: 'liberada' },
};
export type DecisionReserva = keyof typeof TRANSICIONES;

// también la regla de cada servicio (144).
const RECURSOS_REGLAS = ['agenda_ia_ajustes', 'agenda_ia_horario', 'agenda_ia_bloqueo', 'agenda_ia_regla_servicio'] as const;

/** `origen` en la auditoría de una reserva que liberó la caducidad: no la decidió una persona ni el agente. */
export const ORIGEN_CADUCIDAD = 'sistema';
/** Cómo se nombra en el historial del panel a quien liberó una reserva caducada. */
export const ACTOR_CADUCIDAD = 'Caducidad automática';

/** cómo se nombra en el panel (reservas e historial) lo que hizo el agente, p. ej. quien confirmó una reserva. */
export const ACTOR_AGENTE = 'Agente de IA';

/**
 * lo que el CRM hace después de que la IA confirma una
 * reserva: `cita-agendada` en la conversación (el hash a Meta, como) y
 * el llenado de los datos de la persona (`efectos-confirmacion-agenda-ia.ts`).
 * Es un símbolo y no la clase para que este archivo no importe la ficha de
 * Chatwoot (que importa de aquí la caducidad). Nunca debe lanzar.
 */
export const EFECTOS_CONFIRMAR_AGENDA_IA = Symbol('EFECTOS_CONFIRMAR_AGENDA_IA');
export interface EfectosConfirmarAgendaIa {
  /** Los interruptores de los efectos en este momento: se guardan en la auditoría de la confirmación. */
  interruptores(): { citaAgendada: boolean; llenarFicha: boolean };
  alConfirmar(datos: { cuentaId: string; reservaId: string; conversacionId: string }): Promise<unknown>;
}

/**
 * Calendario propio de la IA: reglas, ocupación, la API del
 * agente y la del panel.
 *
 * **Sin sobrecupo** (Andrés  y prueba 13): apartar corre en una
 * transacción que primero toma un candado de la cuenta y el **día** del negocio
 * (`pg_advisory_xact_lock`), y solo después cuenta y aparta. Es por día y no
 * por franja a propósito: si cambia la duración de la franja, o una cita del
 * CRM cruza dos franjas, un candado por inicio dejaría pasar a dos peticiones
 * que se pisan; con los pocos apartados por minuto de un negocio, esperar al
 * del mismo día no se nota.
 *
 * **La asesora confirma.** Confirmar deja la reserva `confirmada` y NO crea
 * una `cita` del CRM: `citas` exige `cliente_id` y `profesional_id` (NOT
 * NULL, 001) y una reserva de la IA nace de un lead de WhatsApp, que pasar a
 * cliente es otro flujo con datos personales (`lead:convertir`); la agenda
 * del CRM la crea la asesora; la reserva confirmada sigue ocupando su
 * cupo en la agenda de la IA hasta que se libere.
 */
@Injectable()
export class CasosAgendaIa {
  private readonly log = new Logger('AgendaIa');

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
    @Inject(RELOJ_AGENDA_IA) private readonly reloj: RelojAgendaIa,
    // `cita-agendada` y el llenado de la ficha al confirmar. Sin ellos (pruebas antiguas), confirmar no dispara nada.
    @Optional() @Inject(EFECTOS_CONFIRMAR_AGENDA_IA) private readonly efectos?: EfectosConfirmarAgendaIa | null,
  ) {}

  //************************************************//
  //****  Agente (token de servicio)             ****//
  //************************************************//

  async franjas(consulta: Record<string, unknown>): Promise<RespuestaFranjasAgendaIa> {
    const detalles: DetalleCampo[] = [];
    const desdePedido = consulta.desde === undefined || consulta.desde === '' ? null : consulta.desde;
    if (desdePedido !== null && !esFecha(desdePedido)) detalles.push({ campo: 'desde', mensaje: 'Usa AAAA-MM-DD.' });
    const { min, max, defecto } = LIMITES_AGENDA_IA.diasConsulta;
    const diasTexto = consulta.dias === undefined || consulta.dias === '' ? String(defecto) : String(consulta.dias);
    const dias = /^\d{1,3}$/.test(diasTexto) ? Number(diasTexto) : NaN;
    if (!Number.isInteger(dias) || dias < min || dias > max) detalles.push({ campo: 'dias', mensaje: `Entre ${min} y ${max}.` });
    const servicio = textoOpcional(consulta.servicio, 'servicio', LIMITES_AGENDA_IA.largoServicio, detalles);
    if (detalles.length > 0) throw new ErrorValidacion('Revisa la consulta.', detalles);

    const apagada: RespuestaFranjasAgendaIa = { activa: false, zona: ZONA_AGENDA_IA, motivo: 'agenda_apagada', franjas: [] };
    const cuentaId = await this.cuentaActiva();
    if (!cuentaId) return apagada;
    // con el servicio, sus reglas (días, horas, duración y profesionales), si tiene.
    const motor = await this.motor(this.db, cuentaId, undefined, undefined, servicio, true);
    if (!motor.ajustes.activo) return apagada;

    const hoy = motor.hoy;
    const desde = desdePedido !== null && (desdePedido as string) > hoy ? (desdePedido as string) : hoy;
    // Nunca más allá del horizonte: lo que no se puede ofrecer no se lista.
    const cuantos = Math.min(dias, motor.ajustes.horizonteDias - diasEntre(hoy, desde));
    const franjas = cuantos > 0 ? motor.franjasValidas(desde, cuantos).map(franjaAgente) : [];
    // la regla en una frase, solo si el servicio tiene una (sin ella, la respuesta de siempre).
    const resumen = this.resumenRegla(motor);
    // sin ningún cupo porque ninguno de sus profesionales tiene horario cargado (y el negocio no los cuenta).
    const sinHorario = franjas.length === 0 && servicio ? profesionalesSinHorario(motor.regla) : null;
    return {
      activa: true,
      zona: ZONA_AGENDA_IA,
      motivo: null,
      franjas,
      ...(resumen ? { reglaServicio: { resumen } } : {}),
      ...(sinHorario ? { sinHorarioProfesionales: { servicio: servicio as string, profesionales: sinHorario } } : {}),
    };
  }

  async validar(cuerpo: unknown): Promise<RespuestaValidarAgendaIa> {
    const inicio = leerInstante(objeto(cuerpo).inicio, 'inicio');
    const detalles: DetalleCampo[] = [];
    const servicio = textoOpcional(objeto(cuerpo).servicio, 'servicio', LIMITES_AGENDA_IA.largoServicio, detalles);
    if (detalles.length > 0) throw new ErrorValidacion('Revisa la consulta.', detalles);
    const cuentaId = await this.cuentaActiva();
    if (!cuentaId) return { valida: false, motivo: 'agenda_apagada', alternativas: [], escalarAPersona: false };
    const motor = await this.motor(this.db, cuentaId, undefined, undefined, servicio, true);
    const { motivo } = motor.evaluar(inicio);
    if (motivo === null) return { valida: true, motivo: null, alternativas: [], escalarAPersona: false };
    return {
      valida: false,
      motivo,
      alternativas: motor.alternativas(inicio).map(franjaAgente),
      escalarAPersona: motivo === MOTIVO_ESCALAR_AGENDA_IA,
    };
  }

  /**
   * Revalida el cupo y aparta (Andrés  «revalidar cupo → reservar»). Con
   * `menos_de_margen` no aparta: deja una reserva `escalada` para que la vea la
   * asesora (Andrés  «no se rechaza: se remite a un humano»).
   */
  async apartar(cuerpo: unknown): Promise<RespuestaApartarAgendaIa> {
    const peticion = await this.validarApartar(cuerpo);
    const cuentaId = await this.cuentaActiva();
    if (!cuentaId) return { ok: false, motivo: 'agenda_apagada', alternativas: [], escalarAPersona: false, reservaId: null };

    type Resultado =
      | { tipo: 'repetida'; fila: FilaReserva }
      | { tipo: 'apartada'; id: string; inicio: Date; fin: Date; abono: { montoCop: number; dias: number } | null }
      | { tipo: 'escalada'; id: string; inicio: Date; fin: Date }
      | { tipo: 'rechazada'; motivo: MotivoAgendaIa };

    let resultado: Resultado;
    try {
      resultado = await this.db.transaccion<Resultado>(async clienteBd => {
        await this.candado(clienteBd, cuentaId, fechaBogota(peticion.inicio));
        const previa = await this.porIdempotencia(clienteBd, cuentaId, peticion.idempotencia);
        if (previa) return { tipo: 'repetida', fila: previa };
        // Todo se lee dentro del candado: el cupo que se cuenta es el que hay.: con las reglas del servicio.
        const motor = await this.motor(clienteBd, cuentaId, undefined, undefined, peticion.servicio, true);
        const { motivo, franja } = motor.evaluar(peticion.inicio);
        if (motivo !== null && motivo !== MOTIVO_ESCALAR_AGENDA_IA) return { tipo: 'rechazada', motivo };
        const id = randomUUID();
        const escalada = motivo === MOTIVO_ESCALAR_AGENDA_IA;
        // Escalada: la hora que pidió el cliente, con la duración de una cita (la del servicio, si tiene).
        const inicio = escalada ? peticion.inicio : (franja?.inicio ?? peticion.inicio);
        const fin = escalada || !franja ? new Date(inicio.getTime() + motor.duracionCita * 60_000) : franja.fin;
        // `creado_en` con el reloj de la agenda, el mismo con el que la caducidad decide si ya
        // pasaron las N horas (en producción, el del servidor; en las pruebas, el que fija la prueba).
        const apartadaEn = this.reloj().toISOString();
        // 192: «pedir abono si la cita es a más de N días». Solo al apartar (una escalada la decide una persona).
        const abono = escalada ? null : await this.abonoPara(clienteBd, cuentaId, inicio);
        await clienteBd.query(
          `INSERT INTO agenda_ia_reservas (id, cuenta_id, inicio, fin, estado, escalada, chatwoot_conversacion_id, servicio, lead_id, cliente_id, idempotencia, creado_en, actualizado_en, beneficiario_id,
                                           abono_cop, abono_estado)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13,$14,$15)`,
          [
            id,
            cuentaId,
            inicio.toISOString(),
            fin.toISOString(),
            escalada ? 'escalada' : 'apartada',
            escalada,
            peticion.conversacionId,
            peticion.servicio,
            peticion.leadId,
            peticion.clienteId,
            peticion.idempotencia,
            apartadaEn,
            peticion.beneficiarioId,
            abono?.montoCop ?? null,
            abono ? 'pendiente' : null,
          ],
        );
        return escalada ? { tipo: 'escalada', id, inicio, fin } : { tipo: 'apartada', id, inicio, fin, abono };
      });
    } catch (error) {
      // La misma clave entró a la vez por otra hora (otro candado): la base la
      // detiene con su índice único y se responde lo que quedó guardado.
      if (codigoPg(error) !== '23505') throw error;
      const previa = await this.porIdempotencia(this.db, cuentaId, peticion.idempotencia);
      if (!previa) throw error;
      resultado = { tipo: 'repetida', fila: previa };
    }

    if (resultado.tipo === 'repetida') return this.repetir(cuentaId, resultado.fila, peticion);
    if (resultado.tipo === 'apartada' || resultado.tipo === 'escalada') {
      await this.auditar(cuentaId, null, resultado.tipo === 'apartada' ? 'agenda_ia_reserva_apartada' : 'agenda_ia_reserva_escalada', 'agenda_ia_reserva', resultado.id, null, {
        origen: 'agente',
        inicio: resultado.inicio.toISOString(),
        fin: resultado.fin.toISOString(),
        chatwootConversacionId: peticion.conversacionId,
        servicio: peticion.servicio,
        ...(resultado.tipo === 'apartada' && resultado.abono ? { abonoCop: resultado.abono.montoCop } : {}),
      });
    }
    if (resultado.tipo === 'apartada') {
      return {
        ok: true,
        reservaId: resultado.id,
        inicio: isoBogota(resultado.inicio),
        fin: isoBogota(resultado.fin),
        estado: 'apartada',
        ...(resultado.abono ? { abono: resultado.abono } : {}),
      };
    }
    const motivo = resultado.tipo === 'escalada' ? MOTIVO_ESCALAR_AGENDA_IA : resultado.motivo;
    const alternativas = (await this.motor(this.db, cuentaId, undefined, undefined, peticion.servicio, true)).alternativas(peticion.inicio).map(franjaAgente);
    return {
      ok: false,
      motivo,
      alternativas,
      escalarAPersona: motivo === MOTIVO_ESCALAR_AGENDA_IA,
      reservaId: resultado.tipo === 'escalada' ? resultado.id : null,
    };
  }

  /** El agente suelta lo que apartó. Una reserva confirmada, rechazada o escalada no la toca: eso es de la asesora. */
  async liberarDesdeAgente(cuerpo: unknown): Promise<RespuestaLiberarAgendaIa> {
    const reservaId = objeto(cuerpo).reservaId;
    if (typeof reservaId !== 'string' || !ES_UUID.test(reservaId)) {
      throw new ErrorValidacion('Revisa la reserva.', [{ campo: 'reservaId', mensaje: 'Identificador inválido.' }]);
    }
    const cuentaId = await this.cuentaActiva();
    if (!cuentaId) throw new ErrorNoEncontrado();
    const liberada = await this.db.query<{ id: string }>(
      `UPDATE agenda_ia_reservas SET estado = 'liberada', motivo_liberacion = 'agente', actualizado_en = now()
        WHERE id = $1 AND cuenta_id = $2 AND estado = 'apartada' RETURNING id`,
      [reservaId, cuentaId],
    );
    if ((liberada.rowCount ?? 0) > 0) {
      await this.auditar(cuentaId, null, 'agenda_ia_reserva_liberada', 'agenda_ia_reserva', reservaId, { estado: 'apartada' }, { estado: 'liberada', origen: 'agente' });
      return { ok: true, estado: 'liberada' };
    }
    const actual = await this.db.query<{ estado: EstadoReservaAgendaIa }>(
      `SELECT estado FROM agenda_ia_reservas WHERE id = $1 AND cuenta_id = $2`,
      [reservaId, cuentaId],
    );
    const estado = actual.rows[0]?.estado;
    if (!estado) throw new ErrorNoEncontrado('No encontramos esa reserva.');
    return { ok: estado === 'liberada', estado };
  }

  /**
   * «IA deja la cita agendada». El agente confirma la
   * reserva que apartó cuando el cliente dio los datos de (las PARTES,
   * nunca sus valores). Bajo el MISMO candado del día que apartar, decidir y
   * la caducidad, con la reserva leída `FOR UPDATE`:
   * - `no_encontrada` (otra cuenta o id inexistente) y `otra_conversacion`
   *   (no se informa del estado de una reserva ajena);
   * - ya `confirmada` para esa conversación: `ok: true` otra vez, sin auditar
   *   ni disparar nada (idempotente por `reservaId`), aunque la agenda se haya
   *   apagado después;
   * - `agenda_apagada`, `no_apartada` (caducada, liberada, rechazada o
   *   escalada; o apartada en una hora que el panel bloqueó, cerró o sacó del
   *   horario después; con alternativas, la misma hora primero si sigue libre),
   *   `pasado` (con alternativas) y `datos_incompletos` (con lo que `faltan`);
   * - si todo vale: `confirmada`, `decidida_por_ia`, las partes en
   *   `perfil_dado` y la auditoría `agenda_ia_reserva_confirmada` con
   *   `origen: 'agente'` en la misma transacción (no hay confirmación sin
   *   traza).
   * Después, fuera de la transacción y sin esperarlos, los efectos
   * (`cita-agendada` y la ficha), cada uno con su interruptor; si fallan, la
   * confirmación sigue en pie.
   * 200 en todo resultado de negocio; 422 con un cuerpo que no cumple el contrato.
   */
  async confirmar(cuerpo: unknown): Promise<RespuestaConfirmarAgendaIa> {
    const peticion = this.validarConfirmar(cuerpo);
    const no = (motivo: MotivoNoConfirmadaAgendaIa, estado: EstadoReservaAgendaIa | null, extra: { alternativas?: FranjaAgendaIa[]; faltan?: ParteDelPerfilAgendaIa[] } = {}): RespuestaConfirmarAgendaIa => ({
      ok: false,
      motivo,
      estado,
      alternativas: extra.alternativas ?? [],
      faltan: extra.faltan ?? [],
    });
    const cuentaId = await this.cuentaActiva();
    if (!cuentaId) return no('agenda_apagada', null);
    // El día del candado: `inicio` no cambia nunca después de apartar, así que leerlo antes del candado es seguro.
    const previa = await this.db.query<{ inicio: Date | string }>(`SELECT inicio FROM agenda_ia_reservas WHERE id = $1 AND cuenta_id = $2`, [peticion.reservaId, cuentaId]);
    const inicioPrevio = previa.rows[0]?.inicio;
    if (inicioPrevio === undefined) return no('no_encontrada', null);
    const efectos = this.interruptoresEfectos();

    type Resultado =
      | { tipo: 'confirmada' | 'repetida'; inicio: Date; fin: Date }
      | { tipo: 'no'; motivo: MotivoNoConfirmadaAgendaIa; estado: EstadoReservaAgendaIa | null; inicio: Date; faltan: ParteDelPerfilAgendaIa[] };

    // el servicio de la reserva, para que las alternativas salgan de las agendas habilitadas para él.
    let servicioReserva: string | null = null;
    const resultado = await this.db.transaccion<Resultado>(async clienteBd => {
      await this.candado(clienteBd, cuentaId, fechaBogota(new Date(inicioPrevio)));
      const leida = await clienteBd.query<{
        estado: EstadoReservaAgendaIa; escalada: boolean; inicio: Date | string; fin: Date | string; chatwoot_conversacion_id: string;
        servicio: string | null;
        lead_id: string | null; cliente_id: string | null; beneficiario_id: string | null;
        abono_estado: 'pendiente' | 'recibido' | null;
      }>(
        `SELECT estado, escalada, inicio, fin, chatwoot_conversacion_id, servicio,
                lead_id, cliente_id, beneficiario_id, abono_estado
           FROM agenda_ia_reservas WHERE id = $1 AND cuenta_id = $2 FOR UPDATE`,
        [peticion.reservaId, cuentaId],
      );
      const fila = leida.rows[0];
      servicioReserva = fila?.servicio ?? null;
      const inicio = new Date(fila?.inicio ?? inicioPrevio);
      if (!fila) return { tipo: 'no', motivo: 'no_encontrada', estado: null, inicio, faltan: [] };
      if (fila.chatwoot_conversacion_id !== peticion.conversacionId) return { tipo: 'no', motivo: 'otra_conversacion', estado: null, inicio, faltan: [] };
      const fin = new Date(fila.fin);
      // Idempotente: la misma confirmación otra vez es la misma respuesta. Una escalada la decide una persona, no la IA.
      if (fila.estado === 'confirmada' && !fila.escalada) return { tipo: 'repetida', inicio, fin };
      const ajustes = await this.cargarAjustes(clienteBd, cuentaId);
      if (!ajustes?.activo) return { tipo: 'no', motivo: 'agenda_apagada', estado: fila.estado, inicio, faltan: [] };
      if (fila.estado !== 'apartada' || fila.escalada) return { tipo: 'no', motivo: 'no_apartada', estado: fila.estado, inicio, faltan: [] };
      const ahora = this.reloj();
      if (inicio.getTime() <= ahora.getTime()) return { tipo: 'no', motivo: 'pasado', estado: fila.estado, inicio, faltan: [] };
      // O2: un bloqueo, cierre, festivo o cambio de horario hecho en el panel DESPUÉS de apartar. Bajo el
      // mismo candado: la regla que se lee es la vigente. Sin contar el cupo (lo ocupa la propia reserva).
      const reglas = await this.motor(clienteBd, cuentaId, fechaBogota(inicio), 1);
      const motivoReglas = reglas.motivoParaConfirmar(inicio, fin);
      if (motivoReglas !== null) return { tipo: 'no', motivo: 'no_apartada', estado: fila.estado, inicio, faltan: [] };
      // la cita se confirma solo con un servicio activo del catálogo (una reserva
      // apartada antes de la regla, sin él o con «Asesoría» sola, no se confirma por el agente: 422 y la reserva no cambia).
      await this.servicioDelCatalogo(clienteBd, cuentaId, fila.servicio);
      // 192: la cita pide un abono: la confirma el pago validado en Pagos, no la IA. La reserva no se toca.
      if (fila.abono_estado === 'pendiente') return { tipo: 'no', motivo: 'abono_pendiente', estado: fila.estado, inicio, faltan: [] };
      const faltan = partesFaltantesAgendaIa(peticion.perfil);
      if (faltan.length > 0) return { tipo: 'no', motivo: 'datos_incompletos', estado: fila.estado, inicio, faltan };
      const perfil = PARTES_EN_ORDEN.filter(p => peticion.perfil.includes(p));
      const cambiada = await clienteBd.query(
        `UPDATE agenda_ia_reservas SET estado = 'confirmada', decidida_por_ia = true, perfil_dado = $3::text[], decidida_por = NULL,
                decidida_en = $4, actualizado_en = $4
          WHERE id = $1 AND cuenta_id = $2 AND estado = 'apartada'`,
        [peticion.reservaId, cuentaId, perfil, ahora.toISOString()],
      );
      if ((cambiada.rowCount ?? 0) === 0) return { tipo: 'no', motivo: 'no_apartada', estado: fila.estado, inicio, faltan: [] };
      // En la misma transacción: si la auditoría falla, la reserva sigue apartada. Solo ids, horas y nombres de partes.
      await auditorEn(clienteBd).registrar({
        cuentaId,
        actorId: null,
        accion: 'agenda_ia_reserva_confirmada',
        recurso: 'agenda_ia_reserva',
        recursoId: peticion.reservaId,
        antes: { estado: 'apartada' },
        despues: {
          estado: 'confirmada',
          origen: 'agente',
          perfil,
          inicio: inicio.toISOString(),
          fin: fin.toISOString(),
          chatwootConversacionId: peticion.conversacionId,
          citaAgendada: efectos.citaAgendada,
          llenarFicha: efectos.llenarFicha,
        },
        solicitudId: randomUUID(),
      });
      return { tipo: 'confirmada', inicio, fin };
    });

    if (resultado.tipo === 'no') {
      if (resultado.motivo !== 'no_apartada' && resultado.motivo !== 'pasado') return no(resultado.motivo, resultado.estado, { faltan: resultado.faltan });
      return no(resultado.motivo, resultado.estado, { alternativas: await this.alternativasDeConfirmar(cuentaId, resultado.inicio, resultado.motivo, servicioReserva) });
    }
    if (resultado.tipo === 'confirmada') this.dispararEfectos(cuentaId, peticion.reservaId, peticion.conversacionId);
    return {
      ok: true,
      reservaId: peticion.reservaId,
      inicio: isoBogota(resultado.inicio),
      fin: isoBogota(resultado.fin),
      estado: 'confirmada',
    };
  }

  //************************************************//
  //****: citas existentes ****//
  //************************************************//

  /**
   *: las citas vigentes de quien escribe (`RespuestaCitasAgendaIa`). Sus reservas confirmadas y
   * futuras de la Agenda de la IA.
   */
  async citas(cuerpo: unknown): Promise<RespuestaCitasAgendaIa> {
    const duena = this.validarDuena(objeto(cuerpo));
    const cuentaId = await this.cuentaActiva();
    const apagada: RespuestaCitasAgendaIa = { activa: false, citas: [] };
    if (!cuentaId) return apagada;
    const ajustes = await this.cargarAjustes(this.db, cuentaId);
    if (!ajustes?.activo) return apagada;
    const ahora = this.reloj();
    const filas = await this.db.query<FilaVigente>(
      `${SQL_VIGENTE}
        WHERE r.cuenta_id = $1 AND r.estado = 'confirmada' AND r.inicio > $2 AND ${sqlDeLaDuena(3, 4, 5)}
        ORDER BY r.inicio LIMIT ${MAXIMO_CITAS_VIGENTES_AGENDA_IA}`,
      [cuentaId, ahora.toISOString(), duena.conversacionId, duena.leadId, duena.clienteId],
    );
    const citas: CitaVigenteAgendaIa[] = filas.rows.map(f => {
      const motivo = this.motivoNoGestionable(f, ahora, ajustes.margenMin);
      return {
        id: `reserva:${f.id}`,
        reservaId: f.id,
        inicio: isoBogota(new Date(f.inicio)),
        fin: isoBogota(new Date(f.fin)),
        servicio: f.servicio,
        profesional: null,
        gestionable: motivo === null,
        // Confirmadas y futuras: solo puede salir un motivo de `MOTIVOS_CITA_NO_GESTIONABLE_AGENDA_IA`.
        motivoNoGestionable: motivo === null ? null : 'dentro_del_margen',
      };
    });
    citas.sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio));
    return { activa: true, citas: citas.slice(0, MAXIMO_CITAS_VIGENTES_AGENDA_IA) };
  }

  /**
   * el cliente cancela por el chat una cita CONFIRMADA (`RespuestaCancelarAgendaIa`): se libera la reserva
   * (motivo `cancelada`).
   */
  async cancelar(cuerpo: unknown): Promise<RespuestaCancelarAgendaIa> {
    const origen = objeto(cuerpo);
    const reservaId = this.uuidDe(origen.reservaId, 'reservaId');
    const duena = this.validarDuena(origen);
    const no = (motivo: MotivoNoCambiadaAgendaIa, estado: EstadoReservaAgendaIa | null = null): RespuestaCancelarAgendaIa => ({ ok: false, motivo, estado });
    const cuentaId = await this.cuentaActiva();
    if (!cuentaId) return no('agenda_apagada');
    const fila = await this.filaVigente(this.db, cuentaId, reservaId);
    if (!fila) return no('no_encontrada');
    if (!esDeLaDuena(fila, duena)) return no('otra_persona');
    if (fila.estado === 'liberada' && fila.motivo_liberacion === 'cancelada') {
      return { ok: true, reservaId, estado: 'liberada' };
    }
    const ajustes = await this.cargarAjustes(this.db, cuentaId);
    if (!ajustes?.activo) return no('agenda_apagada', fila.estado);
    const motivo = this.motivoNoGestionable(fila, this.reloj(), ajustes.margenMin);
    if (motivo) return no(motivo, fila.estado);
    await this.liberarCancelada(cuentaId, fila);
    return { ok: true, reservaId, estado: 'liberada' };
  }

  /**
   * el cliente mueve por el chat una cita CONFIRMADA a la hora que la IA ya le apartó
   * (`PeticionReagendarAgendaIa`). La cita anterior solo se suelta cuando la nueva quedó.
   */
  async reagendar(cuerpo: unknown): Promise<RespuestaReagendarAgendaIa> {
    const origen = objeto(cuerpo);
    const reservaId = this.uuidDe(origen.reservaId, 'reservaId');
    const nuevaId = this.uuidDe(origen.nuevaReservaId, 'nuevaReservaId');
    const duena = this.validarDuena(origen);
    const no = (motivo: MotivoNoCambiadaAgendaIa, alternativas: FranjaAgendaIa[] = []): RespuestaReagendarAgendaIa => ({ ok: false, motivo, alternativas });
    const cuentaId = await this.cuentaActiva();
    if (!cuentaId) return no('agenda_apagada');
    const anterior = await this.filaVigente(this.db, cuentaId, reservaId);
    if (!anterior) return no('no_encontrada');
    if (!esDeLaDuena(anterior, duena)) return no('otra_persona');
    const nueva = await this.filaVigente(this.db, cuentaId, nuevaId);
    if (!nueva || nueva.chatwoot_conversacion_id !== duena.conversacionId) return no('nueva_no_apartada');
    const listo = (): RespuestaReagendarAgendaIa => ({
      ok: true,
      reservaId: nueva.id,
      inicio: isoBogota(new Date(nueva.inicio)),
      fin: isoBogota(new Date(nueva.fin)),
      estado: 'confirmada',
      anteriorId: anterior.id,
    });
    // Idempotente: el mismo cambio otra vez es la misma respuesta.
    if (nueva.estado === 'confirmada' && nueva.reagenda_de === anterior.id) return listo();
    const ajustes = await this.cargarAjustes(this.db, cuentaId);
    if (!ajustes?.activo) return no('agenda_apagada');
    const ahora = this.reloj();
    const motivo = this.motivoNoGestionable(anterior, ahora, ajustes.margenMin);
    if (motivo) return no(motivo);
    if (nueva.estado !== 'apartada' || nueva.escalada) return no('nueva_no_apartada');
    const inicio = new Date(nueva.inicio);
    const fin = new Date(nueva.fin);
    if (inicio.getTime() <= ahora.getTime()) return no('pasado');
    const reglas = await this.motor(this.db, cuentaId, fechaBogota(inicio), 1);
    if (reglas.motivoParaConfirmar(inicio, fin) !== null) return no('nueva_no_apartada');

    const hecho = await this.db.transaccion<boolean>(async clienteBd => {
      // Los dos días, siempre en el mismo orden: dos cambios cruzados no se esperan el uno al otro para siempre.
      for (const dia of [...new Set([fechaBogota(new Date(anterior.inicio)), fechaBogota(inicio)])].sort()) await this.candado(clienteBd, cuentaId, dia);
      const momento = this.reloj().toISOString();
      const confirmada = await clienteBd.query(
        `UPDATE agenda_ia_reservas
            SET estado = 'confirmada', decidida_por_ia = true, decidida_por = NULL, decidida_en = $3, actualizado_en = $3, perfil_dado = $4::text[], reagenda_de = $5
          WHERE id = $1 AND cuenta_id = $2 AND estado = 'apartada'`,
        [nueva.id, cuentaId, momento, anterior.perfil_dado ?? [], anterior.id],
      );
      if ((confirmada.rowCount ?? 0) === 0) return false;
      const liberada = await clienteBd.query(
        `UPDATE agenda_ia_reservas
            SET estado = 'liberada', motivo_liberacion = 'reagendada', actualizado_en = $3
          WHERE id = $1 AND cuenta_id = $2 AND estado = 'confirmada'`,
        [anterior.id, cuentaId, momento],
      );
      if ((liberada.rowCount ?? 0) === 0) throw new ErrorConflicto('La cita anterior cambió mientras se movía.');
      const auditor = auditorEn(clienteBd);
      await auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'agenda_ia_reserva_reagendada',
        recurso: 'agenda_ia_reserva',
        recursoId: anterior.id,
        antes: { estado: 'confirmada', inicio: new Date(anterior.inicio).toISOString() },
        despues: { estado: 'liberada', motivo: 'reagendada', origen: 'agente', nuevaReservaId: nueva.id, chatwootConversacionId: duena.conversacionId },
        solicitudId: randomUUID(),
      });
      await auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'agenda_ia_reserva_confirmada',
        recurso: 'agenda_ia_reserva',
        recursoId: nueva.id,
        antes: { estado: 'apartada' },
        despues: {
          estado: 'confirmada',
          origen: 'agente',
          reagendaDe: anterior.id,
          perfil: anterior.perfil_dado ?? [],
          inicio: inicio.toISOString(),
          fin: fin.toISOString(),
          chatwootConversacionId: duena.conversacionId,
        },
        solicitudId: randomUUID(),
      });
      return true;
    }).catch(async error => {
      if (!(error instanceof ErrorConflicto)) throw error;
      return false;
    });
    if (!hecho) {
      // La nueva ya no estaba apartada (caducó o una persona la tomó).
      return no('nueva_no_apartada');
    }
    this.dispararEfectos(cuentaId, nueva.id, duena.conversacionId);
    return listo();
  }

  /** libera una reserva confirmada que el cliente canceló (motivo `cancelada`), con su auditoría. */
  private async liberarCancelada(cuentaId: string, fila: FilaVigente): Promise<void> {
    await this.db.transaccion(async clienteBd => {
      await this.candado(clienteBd, cuentaId, fechaBogota(new Date(fila.inicio)));
      const momento = this.reloj().toISOString();
      const r = await clienteBd.query(
        `UPDATE agenda_ia_reservas
            SET estado = 'liberada', motivo_liberacion = 'cancelada', actualizado_en = $3
          WHERE id = $1 AND cuenta_id = $2 AND estado = 'confirmada'`,
        [fila.id, cuentaId, momento],
      );
      // Una persona la cambió mientras tanto: no hay nada más que hacer.
      if ((r.rowCount ?? 0) === 0) return;
      await auditorEn(clienteBd).registrar({
        cuentaId,
        actorId: null,
        accion: 'agenda_ia_reserva_cancelada',
        recurso: 'agenda_ia_reserva',
        recursoId: fila.id,
        antes: { estado: 'confirmada' },
        despues: { estado: 'liberada', motivo: 'cancelada', origen: 'agente', inicio: new Date(fila.inicio).toISOString(), chatwootConversacionId: fila.chatwoot_conversacion_id },
        solicitudId: randomUUID(),
      });
    });
  }

  /**
   * por qué la IA no puede cancelar ni mover esta reserva confirmada (`MOTIVOS_CITA_NO_GESTIONABLE_AGENDA_IA`;
   * `pasado` si ya empezó), o `null` si puede.
   */
  private motivoNoGestionable(fila: FilaVigente, ahora: Date, margenMin: number): MotivoNoCambiadaAgendaIa | null {
    if (fila.estado !== 'confirmada') return 'no_confirmada';
    const inicio = new Date(fila.inicio).getTime();
    if (inicio <= ahora.getTime()) return 'pasado';
    if (inicio < ahora.getTime() + margenMin * 60_000) return 'dentro_del_margen';
    return null;
  }

  private async filaVigente(q: Consultable, cuentaId: string, id: string): Promise<FilaVigente | null> {
    const r = await q.query<FilaVigente>(`${SQL_VIGENTE} WHERE r.id = $1 AND r.cuenta_id = $2`, [id, cuentaId]);
    return r.rows[0] ?? null;
  }

  /** un uuid del cuerpo; 422 si no lo es. */
  private uuidDe(valor: unknown, campo: string): string {
    if (typeof valor !== 'string' || !ES_UUID.test(valor)) throw new ErrorValidacion('Revisa la reserva.', [{ campo, mensaje: 'Identificador inválido.' }]);
    return valor;
  }

  /** la conversación (y, si se conocen, el lead o el cliente) de quien escribe. 422 si no cumple. */
  private validarDuena(origen: Record<string, unknown>): Duena {
    const detalles: DetalleCampo[] = [];
    const conversacionId = typeof origen.conversacionId === 'number' ? String(origen.conversacionId) : origen.conversacionId;
    if (typeof conversacionId !== 'string' || !ES_CONVERSACION.test(conversacionId)) detalles.push({ campo: 'conversacionId', mensaje: 'El id de la conversación de Chatwoot, solo dígitos.' });
    const ids: { leadId: string | null; clienteId: string | null } = { leadId: null, clienteId: null };
    for (const campo of ['leadId', 'clienteId'] as const) {
      const valor = origen[campo];
      if (valor === undefined || valor === null) continue;
      if (typeof valor !== 'string' || !ES_UUID.test(valor)) detalles.push({ campo, mensaje: 'Identificador inválido.' });
      else ids[campo] = valor;
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa la petición.', detalles);
    return { conversacionId: conversacionId as string, ...ids };
  }

  /** Los efectos de sin esperarlos. Nunca lanza. */
  private dispararEfectos(cuentaId: string, reservaId: string, conversacionId: string): void {
    if (!this.efectos) return;
    // Sin esperarlos: el agente espera la respuesta 4 s (PLAZO_AGENDA_IA_MS) y Chatwoot puede tardar hasta 10 s. Los
    // efectos tienen su propia recuperación (la cola) y no deshacen la confirmación: un fallo queda en el registro.
    const avisar = (error: unknown) =>
      this.log.warn(`Reserva ${reservaId} confirmada por la IA; los efectos fallaron: ${(error as Error)?.message?.slice(0, 160) ?? String(error)}`);
    try {
      void this.efectos.alConfirmar({ cuentaId, reservaId, conversacionId }).catch(avisar);
    } catch (error) {
      avisar(error);
    }
  }

  /**
   * hasta 3 franjas para ofrecer en lugar de `inicio`las siguientes; si no hay, las primeras, de la Agenda de
   * la IA. `sinLaHora`: nunca la misma hora.
   */
  private async alternativasPara(cuentaId: string, servicio: string | null, inicio: Date, sinLaHora: boolean): Promise<FranjaAgendaIa[]> {
    const lista = await this.franjasParaOfrecer(cuentaId, servicio);
    const validas = lista.filter(v => !sinLaHora || v.franja.inicio.getTime() !== inicio.getTime());
    const despues = validas.filter(v => v.franja.inicio.getTime() > inicio.getTime());
    return (despues.length > 0 ? despues : validas).slice(0, LIMITES_AGENDA_IA.alternativas).map(franjaAgente);
  }

  /** Las franjas que la IA ofrecería ahora, de hoy en adelante. */
  private async franjasParaOfrecer(cuentaId: string, servicio: string | null): Promise<FranjaValida[]> {
    const motor = await this.motor(this.db, cuentaId, undefined, undefined, servicio, true);
    if (!motor.ajustes.activo) return [];
    return motor.franjasValidas(motor.hoy, motor.ajustes.horizonteDias);
  }

  /** el id del servicio ACTIVO del catálogo con ese nombre (como `servicioDelCatalogo`), o `null`. No lanza. */
  private async idDelServicio(q: Consultable, cuentaId: string, nombre: string | null): Promise<string | null> {
    if (!nombre || esAsesoriaSola(nombre)) return null;
    const filas = await q.query<{ id: string; nombre: string }>(`SELECT id, nombre FROM servicios WHERE cuenta_id = $1 AND activo AND NOT es_demo`, [cuentaId]);
    const buscado = nombreComparable(nombre);
    return filas.rows.find(f => nombreComparable(f.nombre) === buscado)?.id ?? null;
  }

  /** Los interruptores de los efectos, para la auditoría; sin efectos registrados, apagados. */
  private interruptoresEfectos(): { citaAgendada: boolean; llenarFicha: boolean } {
    try {
      return this.efectos?.interruptores() ?? { citaAgendada: false, llenarFicha: false };
    } catch {
      return { citaAgendada: false, llenarFicha: false };
    }
  }

  /**
   * Alternativas de una confirmación que no se pudo hacer: con
   * `no_apartada`, la misma hora primero si sigue libre (se aparta con una
   * clave nueva y se confirma en el mismo turno); después, las siguientes. Con
   * `pasado`, solo las siguientes. Hasta 3, sin repetir.
   */
  private async alternativasDeConfirmar(cuentaId: string, inicio: Date, motivo: 'no_apartada' | 'pasado', servicio: string | null = null): Promise<FranjaAgendaIa[]> {
    const lista = await this.franjasParaOfrecer(cuentaId, servicio);
    const salida: FranjaAgendaIa[] = [];
    if (motivo === 'no_apartada') {
      const misma = lista.find(v => v.franja.inicio.getTime() === inicio.getTime());
      if (misma) salida.push(franjaAgente(misma));
    }
    const despues = lista.filter(v => v.franja.inicio.getTime() > inicio.getTime());
    for (const franja of (despues.length > 0 ? despues : lista).slice(0, LIMITES_AGENDA_IA.alternativas + 1).map(franjaAgente)) {
      if (salida.length >= LIMITES_AGENDA_IA.alternativas) break;
      if (!salida.some(f => f.inicio === franja.inicio)) salida.push(franja);
    }
    return salida;
  }

  /** El cuerpo de `confirmar`, con `erroresPeticionConfirmarAgendaIa` del contrato (la misma regla que puede usar el agente). 422 si no cumple. */
  private validarConfirmar(cuerpo: unknown): {
    reservaId: string;
    conversacionId: string;
    perfil: ParteDelPerfilAgendaIa[];
  } {
    const origen = objeto(cuerpo);
    // Como en apartar: el id de la conversación también puede llegar como número.
    const normal = typeof origen.conversacionId === 'number' ? { ...origen, conversacionId: String(origen.conversacionId) } : origen;
    const errores = erroresPeticionConfirmarAgendaIa(normal);
    if (errores.length > 0) {
      // Los mensajes del contrato nombran el campo (`perfil`), nunca el valor.
      throw new ErrorValidacion(
        'Revisa la confirmación.',
        errores.map(error => ({ campo: error.split(/[:[\s]/)[0] || 'cuerpo', mensaje: error })),
      );
    }
    const { reservaId, conversacionId, perfil } = normal as unknown as { reservaId: string; conversacionId: string; perfil: ParteDelPerfilAgendaIa[] };
    return { reservaId, conversacionId, perfil };
  }

  //************************************************//
  //**** Caducidad ****//
  //************************************************//

  /**
   * Una vuelta del trabajo de caducidad: cada reserva `apartada` que lleva
   * `caducidadHoras` (las de su cuenta) sin que nadie la confirme pasa a
   * `liberada` con motivo `caducada`, auditada, y su cupo vuelve a ofrecerse.
   *
   * - Solo reservas de la agenda de la IA (`agenda_ia_reservas`) de cuentas
   *   activas, cada una con su N; nunca las citas del CRM.
   * - Solo `apartada`: una confirmada, escalada, rechazada o ya liberada no se
   *   toca.
   * - Revalida antes de liberar: dentro de una transacción con el MISMO candado
   *   del día que apartar y decidir, vuelve a leer la reserva (`FOR UPDATE`) y
   *   la caducidad de su cuenta. Si entre medio la asesora la confirmó o
   *   alguien subió N, no la libera.
   * - Idempotente: el `UPDATE … WHERE estado = 'apartada'` solo gana una vez;
   *   la segunda vuelta (o una que corre a la vez) no encuentra nada que hacer
   *   y no audita de más.
   * - La auditoría va en la misma transacción: no hay liberación sin traza.
   * - Un fallo en una reserva no para la vuelta: queda apartada y se reintenta
   *   en la siguiente.
   *
   * No mira el interruptor de la agenda: una `apartada` solo existe si alguien
   * encendió la agenda (apartar exige `activo`), y apagarla después no la
   * congela. Con la agenda apagada y sin reservas (producción hoy), no escribe nada.
   */
  async caducarApartadas(limite: number = LIMITE_CADUCIDAD_POR_VUELTA): Promise<ResultadoCaducidadAgendaIa> {
    const ahora = this.reloj();
    const candidatas = await this.db.query<{ id: string; cuenta_id: string; inicio: Date | string }>(
      `SELECT r.id, r.cuenta_id, r.inicio
         FROM agenda_ia_reservas r
         JOIN cuentas c ON c.id = r.cuenta_id AND c.estado = 'activa'
         LEFT JOIN agenda_ia_ajustes a ON a.cuenta_id = r.cuenta_id
        WHERE r.estado = 'apartada'
          AND r.creado_en + coalesce(a.caducidad_horas, $2::int) * interval '1 hour' <= $1::timestamptz
        ORDER BY r.creado_en, r.id
        LIMIT $3`,
      [ahora.toISOString(), AJUSTES_INICIALES_AGENDA_IA.caducidadHoras, limite],
    );
    const resultado: ResultadoCaducidadAgendaIa = { revisadas: candidatas.rows.length, liberadas: 0, fallidas: 0 };
    // Un identificador por vuelta: todas las liberaciones de la misma vuelta quedan correlacionadas en la auditoría.
    const solicitudId = randomUUID();
    for (const fila of candidatas.rows) {
      try {
        if (await this.caducarUna(fila.id, fila.cuenta_id, new Date(fila.inicio), ahora, solicitudId)) resultado.liberadas += 1;
      } catch {
        resultado.fallidas += 1;
      }
    }
    return resultado;
  }

  /** Revalida y libera una reserva caducada. `true` si la liberó esta llamada. */
  private async caducarUna(id: string, cuentaId: string, inicio: Date, ahora: Date, solicitudId: string): Promise<boolean> {
    return this.db.transaccion<boolean>(async clienteBd => {
      await this.candado(clienteBd, cuentaId, fechaBogota(inicio));
      const actual = await clienteBd.query<{
        estado: EstadoReservaAgendaIa; creado_en: Date | string; inicio: Date | string; fin: Date | string; cuenta_activa: boolean; caducidad_horas: number | null;
      }>(
        `SELECT r.estado, r.creado_en, r.inicio, r.fin, (c.estado = 'activa') AS cuenta_activa, a.caducidad_horas
           FROM agenda_ia_reservas r
           JOIN cuentas c ON c.id = r.cuenta_id
           LEFT JOIN agenda_ia_ajustes a ON a.cuenta_id = r.cuenta_id
          WHERE r.id = $1 AND r.cuenta_id = $2
          FOR UPDATE OF r`,
        [id, cuentaId],
      );
      const fila = actual.rows[0];
      if (!fila || fila.estado !== 'apartada' || !fila.cuenta_activa) return false;
      const horas = horasDeCaducidad(fila.caducidad_horas);
      const caducaEn = caducaEnDe(fila.creado_en, horas);
      if (caducaEn.getTime() > ahora.getTime()) return false;
      const liberada = await clienteBd.query(
        `UPDATE agenda_ia_reservas SET estado = 'liberada', motivo_liberacion = 'caducada', actualizado_en = $3
          WHERE id = $1 AND cuenta_id = $2 AND estado = 'apartada'`,
        [id, cuentaId, ahora.toISOString()],
      );
      if ((liberada.rowCount ?? 0) === 0) return false;
      // En la misma transacción que la liberación: si la auditoría falla, la reserva sigue apartada.
      await auditorEn(clienteBd).registrar({
        cuentaId,
        actorId: null,
        accion: 'agenda_ia_reserva_liberada',
        recurso: 'agenda_ia_reserva',
        recursoId: id,
        antes: { estado: 'apartada' },
        despues: {
          estado: 'liberada',
          motivo: 'caducada',
          origen: ORIGEN_CADUCIDAD,
          caducidadHoras: horas,
          apartadaEn: iso(fila.creado_en),
          caducaEn: caducaEn.toISOString(),
          inicio: iso(fila.inicio),
          fin: iso(fila.fin),
        },
        solicitudId,
      });
      return true;
    });
  }

  //************************************************//
  //****  Panel: reglas                          ****//
  //************************************************//

  async leerAjustes(contexto: Contexto): Promise<VistaAjustesAgendaIa> {
    const cuentaId = exigirCuenta(contexto);
    const ajustes = await this.db.query<FilaAjustes & { actualizado_por_nombre: string | null }>(
      `SELECT a.activo, a.capacidad_franja, a.franja_min, a.margen_min, a.horizonte_dias, a.caducidad_horas, a.profesional_sin_horario_disponible,
              a.horas_liberar_citas, a.ia_confirma, a.abono_activo, a.abono_dias, a.abono_tipo, a.abono_valor,
              a.actualizado_por, a.actualizado_en, u.nombre_completo AS actualizado_por_nombre
         FROM agenda_ia_ajustes a LEFT JOIN usuarios u ON u.id = a.actualizado_por WHERE a.cuenta_id = $1`,
      [cuentaId],
    );
    const fila = ajustes.rows[0];
    const horario = await this.db.query<{
      dia_semana: number; activo: boolean; hora_inicio: string; hora_fin: string; actualizado_por_nombre: string | null; actualizado_en: Date | string;
    }>(
      `SELECT h.dia_semana, h.activo, h.hora_inicio::text, h.hora_fin::text, u.nombre_completo AS actualizado_por_nombre, h.actualizado_en
         FROM agenda_ia_horario h LEFT JOIN usuarios u ON u.id = h.actualizado_por WHERE h.cuenta_id = $1`,
      [cuentaId],
    );
    const dias: HorarioDiaAgendaIa[] = [0, 1, 2, 3, 4, 5, 6].map(dia => {
      const h = horario.rows.find(r => Number(r.dia_semana) === dia);
      return h
        ? { diaSemana: dia, activo: h.activo, inicio: h.hora_inicio.slice(0, 5), fin: h.hora_fin.slice(0, 5), actualizadoPor: h.actualizado_por_nombre, actualizadoEn: iso(h.actualizado_en) }
        : // Día sin fila: no se atiende. Las horas solo son el punto de partida del formulario, no el horario del negocio.
          { diaSemana: dia, activo: false, inicio: '08:00', fin: '17:00', actualizadoPor: null, actualizadoEn: null };
    });
    const vista: AjustesAgendaIa = fila
      ? {
          activo: fila.activo,
          capacidadFranja: Number(fila.capacidad_franja),
          franjaMin: Number(fila.franja_min),
          margenMin: Number(fila.margen_min),
          horizonteDias: Number(fila.horizonte_dias),
          caducidadHoras: Number(fila.caducidad_horas),
          profesionalSinHorarioDisponible: fila.profesional_sin_horario_disponible !== false,
          horasLiberarCitas: Number(fila.horas_liberar_citas ?? AJUSTES_INICIALES_AGENDA_IA.horasLiberarCitas),
          iaConfirma: fila.ia_confirma === true,
          ...abonoDeFila(fila),
          actualizadoPor: fila.actualizado_por_nombre,
          actualizadoEn: iso(fila.actualizado_en),
        }
      : { ...AJUSTES_INICIALES_AGENDA_IA, actualizadoPor: null, actualizadoEn: null };
    const hoy = fechaBogota(this.reloj());
    return {
      zona: ZONA_AGENDA_IA,
      ajustes: vista,
      horario: dias,
      // La lista nacional del CRM (FESTIVOS_NACIONALES), de hoy en adelante: el panel la muestra sin poder quitarla.
      festivosNacionales: [...FESTIVOS_NACIONALES].filter(f => f >= hoy).sort(),
      festivosConocidosHasta: ultimoFestivoConocido(FESTIVOS_NACIONALES),
      precioAsesoriaCop: await this.precioAsesoria(this.db, cuentaId),
    };
  }

  /** 192: el precio de la asesoría de «Inteligencia artificial › Asesoría»; `null` si no está cargado. */
  private async precioAsesoria(q: Consultable, cuentaId: string): Promise<number | null> {
    const fila = (await q.query<{ costo_asesoria_cop: number | null }>(`SELECT costo_asesoria_cop FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId])).rows[0];
    const precio = Number(fila?.costo_asesoria_cop ?? 0);
    return precio > 0 ? precio : null;
  }

  /**
   * 192: el abono que se pide por una cita que empieza en `inicio`, o `null` (regla apagada, cita cercana o, con
   * porcentaje, sin precio de la asesoría). Los días se cuentan en el calendario del negocio.
   */
  private async abonoPara(q: Consultable, cuentaId: string, inicio: Date): Promise<{ montoCop: number; dias: number } | null> {
    const ajustes = await this.cargarAjustes(q, cuentaId);
    if (!ajustes?.abonoActivo) return null;
    const dias = diasEntre(fechaBogota(this.reloj()), fechaBogota(inicio));
    const precio = ajustes.abonoTipo === 'porcentaje' ? await this.precioAsesoria(q, cuentaId) : null;
    const montoCop = abonoParaCitaAgendaIa(ajustes, dias, precio);
    return montoCop ? { montoCop, dias: ajustes.abonoDias } : null;
  }

  /**
   * el aviso de «contar como disponible a un profesional sin horario cargado»: quiénes no tienen horario en
   * «Agenda» y qué servicios se quedarían sin cupos si la opción está en No. Solo lectura.
   */
  async avisoSinHorario(contexto: Contexto): Promise<AvisoProfesionalesSinHorarioAgendaIa> {
    const cuentaId = exigirCuenta(contexto);
    const ajustes = (await this.cargarAjustes(this.db, cuentaId)) ?? { ...AJUSTES_INICIALES_AGENDA_IA };
    return { profesionalSinHorarioDisponible: ajustes.profesionalSinHorarioDisponible, ...(await avisoProfesionalesSinHorario(this.db, cuentaId)) };
  }

  async cambiarAjustes(contexto: Contexto, cuerpo: unknown): Promise<VistaAjustesAgendaIa> {
    const cuentaId = exigirCuenta(contexto);
    const origen = objeto(cuerpo);
    const detalles: DetalleCampo[] = [];
    const L = LIMITES_AGENDA_IA;
    const cambio: Partial<AjustesCuenta> = {};
    if (origen.activo !== undefined) {
      if (typeof origen.activo !== 'boolean') detalles.push({ campo: 'activo', mensaje: 'true o false.' });
      else cambio.activo = origen.activo;
    }
    cambio.capacidadFranja = entero(origen.capacidadFranja, 'capacidadFranja', L.capacidad.min, L.capacidad.max, detalles);
    cambio.franjaMin = entero(origen.franjaMin, 'franjaMin', L.franjaMin.min, L.franjaMin.max, detalles, L.franjaMin.paso);
    cambio.margenMin = entero(origen.margenMin, 'margenMin', L.margenMin.min, L.margenMin.max, detalles);
    cambio.horizonteDias = entero(origen.horizonteDias, 'horizonteDias', L.horizonteDias.min, L.horizonteDias.max, detalles);
    // horas que una apartada espera a que la confirmen (24 propuestas [PENDIENTE CLIENTE]).
    cambio.caducidadHoras = entero(origen.caducidadHoras, 'caducidadHoras', L.caducidadHoras.min, L.caducidadHoras.max, detalles);
    // (148): si un profesional sin horario cargado cuenta como disponible.
    if (origen.profesionalSinHorarioDisponible !== undefined) {
      if (typeof origen.profesionalSinHorarioDisponible !== 'boolean') detalles.push({ campo: 'profesionalSinHorarioDisponible', mensaje: 'Sí o no.' });
      else cambio.profesionalSinHorarioDisponible = origen.profesionalSinHorarioDisponible;
    }
    // 182: horas para liberar una cita del CRM sin confirmar y si la IA confirma las citas que agenda.
    cambio.horasLiberarCitas = entero(origen.horasLiberarCitas, 'horasLiberarCitas', L.horasLiberarCitas.min, L.horasLiberarCitas.max, detalles);
    if (origen.iaConfirma !== undefined) {
      if (typeof origen.iaConfirma !== 'boolean') detalles.push({ campo: 'iaConfirma', mensaje: 'Sí o no.' });
      else cambio.iaConfirma = origen.iaConfirma;
    }
    // 192: la regla del abono. El valor se comprueba con el tipo que quede (el nuevo o el guardado), dentro de la transacción.
    if (origen.abonoActivo !== undefined) {
      if (typeof origen.abonoActivo !== 'boolean') detalles.push({ campo: 'abonoActivo', mensaje: 'Sí o no.' });
      else cambio.abonoActivo = origen.abonoActivo;
    }
    cambio.abonoDias = entero(origen.abonoDias, 'abonoDias', L.abonoDias.min, L.abonoDias.max, detalles);
    if (origen.abonoTipo !== undefined) {
      if (typeof origen.abonoTipo !== 'string' || !(TIPOS_ABONO_AGENDA_IA as readonly string[]).includes(origen.abonoTipo)) {
        detalles.push({ campo: 'abonoTipo', mensaje: 'Monto en pesos o porcentaje.' });
      } else cambio.abonoTipo = origen.abonoTipo as TipoAbonoAgendaIa;
    }
    cambio.abonoValor = entero(origen.abonoValor, 'abonoValor', 0, L.abonoMonto.max, detalles);
    const conocidas = ['activo', 'capacidadFranja', 'franjaMin', 'margenMin', 'horizonteDias', 'caducidadHoras', 'profesionalSinHorarioDisponible', 'horasLiberarCitas', 'iaConfirma',
      'abonoActivo', 'abonoDias', 'abonoTipo', 'abonoValor'];
    for (const clave of Object.keys(origen)) if (!conocidas.includes(clave)) detalles.push({ campo: clave, mensaje: 'Campo desconocido.' });
    const campos = (Object.keys(cambio) as (keyof AjustesCuenta)[]).filter(k => cambio[k] !== undefined);
    if (detalles.length === 0 && campos.length === 0) detalles.push({ campo: 'ajustes', mensaje: 'No hay nada que cambiar.' });
    if (detalles.length > 0) throw new ErrorValidacion('Revisa los ajustes.', detalles);

    const { antes, despues } = await this.db.transaccion(async clienteBd => {
      const actual = (await this.cargarAjustes(clienteBd, cuentaId, true)) ?? { ...AJUSTES_INICIALES_AGENDA_IA };
      const nuevo: AjustesCuenta = { ...actual, ...Object.fromEntries(campos.map(k => [k, cambio[k]])) };
      const errorAbono = errorReglaAbono(nuevo);
      if (errorAbono) throw new ErrorValidacion('Revisa el abono.', [errorAbono]);
      await clienteBd.query(
        `INSERT INTO agenda_ia_ajustes (cuenta_id, activo, capacidad_franja, franja_min, margen_min, horizonte_dias, caducidad_horas, profesional_sin_horario_disponible,
           horas_liberar_citas, ia_confirma, actualizado_por, actualizado_en, abono_activo, abono_dias, abono_tipo, abono_valor)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now(), $12, $13, $14, $15)
         ON CONFLICT (cuenta_id) DO UPDATE SET activo = EXCLUDED.activo, capacidad_franja = EXCLUDED.capacidad_franja,
           franja_min = EXCLUDED.franja_min, margen_min = EXCLUDED.margen_min, horizonte_dias = EXCLUDED.horizonte_dias,
           caducidad_horas = EXCLUDED.caducidad_horas, profesional_sin_horario_disponible = EXCLUDED.profesional_sin_horario_disponible,
           horas_liberar_citas = EXCLUDED.horas_liberar_citas, ia_confirma = EXCLUDED.ia_confirma,
           abono_activo = EXCLUDED.abono_activo, abono_dias = EXCLUDED.abono_dias, abono_tipo = EXCLUDED.abono_tipo, abono_valor = EXCLUDED.abono_valor,
           actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
        [cuentaId, nuevo.activo, nuevo.capacidadFranja, nuevo.franjaMin, nuevo.margenMin, nuevo.horizonteDias, nuevo.caducidadHoras, nuevo.profesionalSinHorarioDisponible,
          nuevo.horasLiberarCitas, nuevo.iaConfirma, contexto.actor.id, nuevo.abonoActivo, nuevo.abonoDias, nuevo.abonoTipo, nuevo.abonoValor],
      );
      return {
        antes: Object.fromEntries(campos.map(k => [k, actual[k]])),
        despues: Object.fromEntries(campos.map(k => [k, nuevo[k]])),
      };
    });
    await this.auditar(cuentaId, contexto.actor.id, 'agenda_ia_ajustes_cambiados', 'agenda_ia_ajustes', null, antes, { ...despues, origen: 'panel' }, contexto.solicitudId);
    return this.leerAjustes(contexto);
  }

  async cambiarHorario(contexto: Contexto, diaTexto: string, cuerpo: unknown): Promise<HorarioDiaAgendaIa> {
    const cuentaId = exigirCuenta(contexto);
    const dia = /^[0-6]$/.test(diaTexto) ? Number(diaTexto) : NaN;
    const origen = objeto(cuerpo);
    const detalles: DetalleCampo[] = [];
    if (Number.isNaN(dia)) detalles.push({ campo: 'diaSemana', mensaje: '0 es domingo y 6 es sábado.' });
    if (typeof origen.activo !== 'boolean') detalles.push({ campo: 'activo', mensaje: 'true o false.' });
    if (!esHora(origen.inicio)) detalles.push({ campo: 'inicio', mensaje: 'Usa HH:MM.' });
    if (!esHora(origen.fin)) detalles.push({ campo: 'fin', mensaje: 'Usa HH:MM.' });
    if (esHora(origen.inicio) && esHora(origen.fin) && minutosDe(origen.fin) <= minutosDe(origen.inicio)) {
      detalles.push({ campo: 'fin', mensaje: 'La hora de fin va después de la de inicio.' });
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa el horario.', detalles);
    const nuevo = { activo: origen.activo as boolean, inicio: origen.inicio as string, fin: origen.fin as string };

    const antes = await this.db.transaccion(async clienteBd => {
      const previo = await clienteBd.query<{ activo: boolean; hora_inicio: string; hora_fin: string }>(
        `SELECT activo, hora_inicio::text, hora_fin::text FROM agenda_ia_horario WHERE cuenta_id = $1 AND dia_semana = $2 FOR UPDATE`,
        [cuentaId, dia],
      );
      await clienteBd.query(
        `INSERT INTO agenda_ia_horario (cuenta_id, dia_semana, activo, hora_inicio, hora_fin, actualizado_por, actualizado_en)
         VALUES ($1,$2,$3,$4,$5,$6, now())
         ON CONFLICT (cuenta_id, dia_semana) DO UPDATE SET activo = EXCLUDED.activo, hora_inicio = EXCLUDED.hora_inicio,
           hora_fin = EXCLUDED.hora_fin, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
        [cuentaId, dia, nuevo.activo, nuevo.inicio, nuevo.fin, contexto.actor.id],
      );
      const p = previo.rows[0];
      return p ? { activo: p.activo, inicio: p.hora_inicio.slice(0, 5), fin: p.hora_fin.slice(0, 5) } : null;
    });
    await this.auditar(cuentaId, contexto.actor.id, 'agenda_ia_horario_cambiado', 'agenda_ia_horario', null, antes ? { diaSemana: dia, ...antes } : null, {
      diaSemana: dia,
      ...nuevo,
      origen: 'panel',
    }, contexto.solicitudId);
    const vista = await this.leerAjustes(contexto);
    return vista.horario[dia] as HorarioDiaAgendaIa;
  }

  async listarBloqueos(contexto: Contexto, desde: unknown, hasta: unknown): Promise<BloqueoAgendaIa[]> {
    const cuentaId = exigirCuenta(contexto);
    const detalles: DetalleCampo[] = [];
    if (desde !== undefined && desde !== '' && !esFecha(desde)) detalles.push({ campo: 'desde', mensaje: 'Usa AAAA-MM-DD.' });
    if (hasta !== undefined && hasta !== '' && !esFecha(hasta)) detalles.push({ campo: 'hasta', mensaje: 'Usa AAAA-MM-DD.' });
    if (detalles.length > 0) throw new ErrorValidacion('Revisa el rango.', detalles);
    // Por defecto, de hoy en adelante: lo que todavía cambia lo que ofrece la IA.
    const inicio = esFecha(desde) ? desde : fechaBogota(this.reloj());
    const filas = await this.db.query<{
      id: string; fecha: string; desde: string | null; hasta: string | null; tipo: TipoBloqueoAgendaIa; motivo: string | null;
      creado_por: string | null; creado_en: Date | string;
    }>(
      `SELECT b.id, to_char(b.fecha, 'YYYY-MM-DD') AS fecha, b.desde::text, b.hasta::text, b.tipo, b.motivo,
              u.nombre_completo AS creado_por, b.creado_en
         FROM agenda_ia_bloqueos b LEFT JOIN usuarios u ON u.id = b.creado_por
        WHERE b.cuenta_id = $1 AND b.fecha >= $2::date AND ($3::date IS NULL OR b.fecha <= $3::date)
        ORDER BY b.fecha, b.desde NULLS FIRST LIMIT 500`,
      [cuentaId, inicio, esFecha(hasta) ? hasta : null],
    );
    return filas.rows.map(f => ({
      id: f.id,
      fecha: f.fecha,
      desde: hhmm(f.desde),
      hasta: hhmm(f.hasta),
      tipo: f.tipo,
      motivo: f.motivo,
      creadoPor: f.creado_por,
      creadoEn: iso(f.creado_en),
    }));
  }

  /** Bloquear un día completo o una franja con un clic (Andrés ; prueba 7). */
  async crearBloqueo(contexto: Contexto, cuerpo: unknown): Promise<BloqueoAgendaIa> {
    const cuentaId = exigirCuenta(contexto);
    const origen = objeto(cuerpo);
    const detalles: DetalleCampo[] = [];
    if (!esFecha(origen.fecha)) detalles.push({ campo: 'fecha', mensaje: 'Usa AAAA-MM-DD.' });
    const desde = origen.desde === undefined || origen.desde === null ? null : origen.desde;
    const hasta = origen.hasta === undefined || origen.hasta === null ? null : origen.hasta;
    if ((desde === null) !== (hasta === null)) detalles.push({ campo: 'hasta', mensaje: 'Desde y hasta van juntos (o ninguno para el día completo).' });
    if (desde !== null && !esHora(desde)) detalles.push({ campo: 'desde', mensaje: 'Usa HH:MM.' });
    if (hasta !== null && !esHora(hasta)) detalles.push({ campo: 'hasta', mensaje: 'Usa HH:MM.' });
    if (esHora(desde) && esHora(hasta) && minutosDe(hasta) <= minutosDe(desde)) detalles.push({ campo: 'hasta', mensaje: 'La hora de fin va después de la de inicio.' });
    const tipo = origen.tipo === undefined ? 'bloqueo' : origen.tipo;
    if (typeof tipo !== 'string' || !(TIPOS_BLOQUEO_AGENDA_IA as readonly string[]).includes(tipo)) {
      detalles.push({ campo: 'tipo', mensaje: TIPOS_BLOQUEO_AGENDA_IA.join(', ') + '.' });
    }
    const motivo = textoOpcional(origen.motivo, 'motivo', LIMITES_AGENDA_IA.largoMotivoBloqueo, detalles);
    if (detalles.length > 0) throw new ErrorValidacion('Revisa el bloqueo.', detalles);

    const id = randomUUID();
    try {
      await this.db.query(
        `INSERT INTO agenda_ia_bloqueos (id, cuenta_id, fecha, desde, hasta, tipo, motivo, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, cuentaId, origen.fecha, desde, hasta, tipo, motivo, contexto.actor.id],
      );
    } catch (error) {
      if (codigoPg(error) === '23505') {
        throw new ErrorConflicto(desde === null ? 'Ese día ya está bloqueado.' : 'Esa franja ya está bloqueada.');
      }
      throw error;
    }
    await this.auditar(cuentaId, contexto.actor.id, 'agenda_ia_bloqueo_creado', 'agenda_ia_bloqueo', id, null, {
      fecha: origen.fecha,
      desde,
      hasta,
      tipo,
      motivo,
      origen: 'panel',
    }, contexto.solicitudId);
    const creado = (await this.listarBloqueos(contexto, origen.fecha, origen.fecha)).find(b => b.id === id);
    if (!creado) throw new ErrorNoEncontrado();
    return creado;
  }

  async eliminarBloqueo(contexto: Contexto, id: string): Promise<{ eliminado: true }> {
    const cuentaId = exigirCuenta(contexto);
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado();
    const borrado = await this.db.query<{ fecha: string; desde: string | null; hasta: string | null; tipo: string; motivo: string | null }>(
      `DELETE FROM agenda_ia_bloqueos WHERE id = $1 AND cuenta_id = $2
       RETURNING to_char(fecha, 'YYYY-MM-DD') AS fecha, desde::text, hasta::text, tipo, motivo`,
      [id, cuentaId],
    );
    const fila = borrado.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese bloqueo.');
    await this.auditar(cuentaId, contexto.actor.id, 'agenda_ia_bloqueo_eliminado', 'agenda_ia_bloqueo', id, {
      fecha: fila.fecha,
      desde: hhmm(fila.desde),
      hasta: hhmm(fila.hasta),
      tipo: fila.tipo,
      motivo: fila.motivo,
    }, { origen: 'panel' }, contexto.solicitudId);
    return { eliminado: true };
  }

  //************************************************//
  //****  Panel: calendario, reservas, historial ****//
  //************************************************//

  /** Vista semanal o mensual: cada franja con su ocupación, su bloqueo y si la IA la ofrecería. */
  async calendario(contexto: Contexto, desde: unknown, dias: unknown): Promise<CalendarioAgendaIa> {
    const cuentaId = exigirCuenta(contexto);
    const { min, max, defecto } = LIMITES_AGENDA_IA.diasCalendario;
    const cuantos = dias === undefined || dias === '' ? defecto : /^\d{1,3}$/.test(String(dias)) ? Number(dias) : NaN;
    const detalles: DetalleCampo[] = [];
    if (desde !== undefined && desde !== '' && !esFecha(desde)) detalles.push({ campo: 'desde', mensaje: 'Usa AAAA-MM-DD.' });
    if (!Number.isInteger(cuantos) || cuantos < min || cuantos > max) detalles.push({ campo: 'dias', mensaje: `Entre ${min} y ${max}.` });
    if (detalles.length > 0) throw new ErrorValidacion('Revisa el rango.', detalles);
    const primero = esFecha(desde) ? desde : fechaBogota(this.reloj());
    const motor = await this.motor(this.db, cuentaId, primero, cuantos);
    const salida: DiaCalendarioAgendaIa[] = [];
    for (let i = 0; i < cuantos; i++) {
      const fecha = sumarDias(primero, i);
      const bloqueoDia = motor.bloqueoDelDia(fecha);
      salida.push({
        fecha,
        diaSemana: new Date(`${fecha}T12:00:00Z`).getUTCDay(),
        motivoDia: motor.motivoDelDia(fecha),
        festivoNacional: motor.esFestivoNacional(fecha),
        bloqueoDia: resumenBloqueo(bloqueoDia),
        franjas: motor.franjasDelDia(fecha).map(franja => ({
          inicio: isoBogota(franja.inicio),
          fin: isoBogota(franja.fin),
          desde: franja.desde,
          hasta: franja.hasta,
          ocupacion: motor.ocupacion(franja.inicio, franja.fin),
          capacidad: motor.ajustes.capacidadFranja,
          motivo: motor.evaluar(franja.inicio, { ignorarApagado: true }).motivo,
          bloqueo: resumenBloqueo(motor.bloqueoDeFranja(fecha, minutosDe(franja.desde), minutosDe(franja.hasta))),
        })),
      });
    }
    return {
      zona: ZONA_AGENDA_IA,
      activa: motor.ajustes.activo,
      hoy: motor.hoy,
      capacidad: motor.ajustes.capacidadFranja,
      franjaMin: motor.ajustes.franjaMin,
      festivosConocidosHasta: motor.festivosConocidosHasta,
      dias: salida,
    };
  }

  /** Registro de lo que creó la IA: apartadas, escaladas y lo que decidieron las personas. Pendientes primero; en una misma franja, por orden de llegada. */
  async listarReservas(contexto: Contexto, estado: unknown): Promise<ReservaAgendaIa[]> {
    const cuentaId = exigirCuenta(contexto);
    if (estado !== undefined && estado !== '' && !(typeof estado === 'string' && (ESTADOS_RESERVA_AGENDA_IA as readonly string[]).includes(estado))) {
      throw new ErrorValidacion('Filtro inválido.', [{ campo: 'estado', mensaje: ESTADOS_RESERVA_AGENDA_IA.join(', ') + '.' }]);
    }
    const filas = await this.db.query<FilaReserva>(
      `${SQL_RESERVA}
        WHERE r.cuenta_id = $1 AND ($2::text IS NULL OR r.estado = $2)
        ORDER BY CASE WHEN r.estado IN ('apartada', 'escalada') THEN 0 ELSE 1 END, r.inicio DESC, r.creado_en, r.id LIMIT 200`,
      [cuentaId, typeof estado === 'string' && estado !== '' ? estado : null],
    );
    return filas.rows.map(vistaReserva);
  }

  /**
   * Confirmar, rechazar o liberar una reserva (la asesora confirma).
   * La ruta exige `agenda-ia:ver`, el del módulo; aquí se vuelve a mirar.
   * Confirmar una escalada revalida el cupo bajo el mismo candado que apartar:
   * tampoco una persona deja la agenda de la IA en sobrecupo.
   */
  async decidir(contexto: Contexto, id: string, decision: DecisionReserva, cuerpo: unknown): Promise<ReservaAgendaIa> {
    const cuentaId = exigirCuenta(contexto);
    if (!(await puedeEfectivo(this.db, contexto, 'agenda-ia:ver'))) throw new ErrorProhibido();
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado();
    const detalles: DetalleCampo[] = [];
    const nota = textoOpcional(objeto(cuerpo).nota, 'nota', LIMITES_AGENDA_IA.largoNota, detalles);
    if (detalles.length > 0) throw new ErrorValidacion('Revisa la nota.', detalles);
    const regla = TRANSICIONES[decision];

    const fecha = await this.db.query<{ inicio: Date | string }>(`SELECT inicio FROM agenda_ia_reservas WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    const inicioPrevio = fecha.rows[0]?.inicio;
    if (inicioPrevio === undefined) throw new ErrorNoEncontrado('No encontramos esa reserva.');

    const antes = await this.db.transaccion(async clienteBd => {
      await this.candado(clienteBd, cuentaId, fechaBogota(new Date(inicioPrevio)));
      const actual = await clienteBd.query<{
        estado: EstadoReservaAgendaIa; inicio: Date | string; fin: Date | string;
        lead_id: string | null; cliente_id: string | null; beneficiario_id: string | null;
        abono_estado: 'pendiente' | 'recibido' | null;
      }>(
        `SELECT estado, inicio, fin, lead_id, cliente_id, beneficiario_id, abono_estado FROM agenda_ia_reservas WHERE id = $1 AND cuenta_id = $2 FOR UPDATE`,
        [id, cuentaId],
      );
      const fila = actual.rows[0];
      if (!fila) throw new ErrorNoEncontrado('No encontramos esa reserva.');
      if (!regla.desde.includes(fila.estado)) {
        throw new ErrorConflicto(`La reserva está «${NOMBRE_ESTADO_RESERVA_AGENDA_IA[fila.estado] ?? fila.estado}»: no se puede ${decision}.`);
      }
      if (decision === 'confirmar' && fila.estado === 'escalada') {
        const inicio = new Date(fila.inicio);
        const fin = new Date(fila.fin);
        const ajustes = (await this.cargarAjustes(clienteBd, cuentaId)) ?? { ...AJUSTES_INICIALES_AGENDA_IA };
        const ocupados = await this.cargarOcupados(clienteBd, cuentaId, inicio, fin);
        if (ocupados.length >= ajustes.capacidadFranja) {
          throw new ErrorConflicto('Esa hora ya no tiene cupo en la agenda de la IA: libera otra reserva o agéndala por fuera.');
        }
      }
      await clienteBd.query(
        `UPDATE agenda_ia_reservas SET estado = $3, nota = coalesce($4, nota), decidida_por = $5, decidida_en = now(), actualizado_en = now(),
                motivo_liberacion = $6
          WHERE id = $1 AND cuenta_id = $2`,
        [id, cuentaId, regla.hacia, nota, contexto.actor.id, regla.hacia === 'liberada' ? 'panel' : null],
      );
      return { estado: fila.estado, sinAbono: decision === 'confirmar' && fila.abono_estado === 'pendiente' };
    });
    const accion: AccionAuditoriaAgendaIa =
      decision === 'confirmar' ? 'agenda_ia_reserva_confirmada' : decision === 'rechazar' ? 'agenda_ia_reserva_rechazada' : 'agenda_ia_reserva_liberada';
    // 192: confirmada a mano sin que nadie validara el abono que pedía: queda dicho en la auditoría.
    await this.auditar(cuentaId, contexto.actor.id, accion, 'agenda_ia_reserva', id, { estado: antes.estado }, { estado: regla.hacia, nota, origen: 'panel', ...(antes.sinAbono ? { sinAbono: true } : {}) }, contexto.solicitudId);
    const vista = await this.db.query<FilaReserva>(`${SQL_RESERVA} WHERE r.id = $1 AND r.cuenta_id = $2`, [id, cuentaId]);
    return vistaReserva(vista.rows[0] as FilaReserva);
  }

  /** Quién cambió una regla y cuándo (Andrés ). Con `alcance=todo`, también las reservas. */
  async historial(contexto: Contexto, alcance: unknown): Promise<CambioHistorialAgendaIa[]> {
    const cuentaId = exigirCuenta(contexto);
    if (alcance !== undefined && alcance !== '' && alcance !== 'reglas' && alcance !== 'todo') {
      throw new ErrorValidacion('Filtro inválido.', [{ campo: 'alcance', mensaje: 'reglas o todo.' }]);
    }
    const recursos = alcance === 'todo' ? [...RECURSOS_REGLAS, 'agenda_ia_reserva'] : [...RECURSOS_REGLAS];
    const filas = await this.db.query<{
      id: string; accion: string; recurso: string; recurso_id: string | null; actor_id: string | null; actor: string | null;
      ocurrido_en: Date | string; antes: unknown; despues: unknown;
    }>(
      `SELECT a.id, a.accion, a.recurso, a.recurso_id, a.actor_id, u.nombre_completo AS actor, a.ocurrido_en, a.antes, a.despues
         FROM auditoria a LEFT JOIN usuarios u ON u.id = a.actor_id
        WHERE a.cuenta_id = $1 AND a.recurso = ANY($2::text[]) AND a.accion = ANY($3::text[])
        ORDER BY a.ocurrido_en DESC LIMIT 200`,
      [cuentaId, recursos, [...ACCIONES_AUDITORIA_AGENDA_IA]],
    );
    const json = (valor: unknown) => (typeof valor === 'string' ? (JSON.parse(valor) as Record<string, unknown>) : (valor as Record<string, unknown> | null));
    return filas.rows.map(f => {
      const despues = json(f.despues);
      const origen = despues?.origen;
      return {
        id: f.id,
        accion: f.accion as AccionAuditoriaAgendaIa,
        recurso: f.recurso,
        recursoId: f.recurso_id,
        actor: f.actor ?? (origen === 'agente' ? ACTOR_AGENTE : origen === ORIGEN_CADUCIDAD ? ACTOR_CADUCIDAD : 'Sin registro'),
        ocurridoEn: iso(f.ocurrido_en),
        antes: json(f.antes),
        despues,
      };
    });
  }

  //************************************************//
  //****  Apoyo                                  ****//
  //************************************************//

  /**
   * Lo que el motor necesita, leído con `q` (dentro o fuera de una transacción). Por defecto, de hoy al horizonte.
   * con `servicio` (el nombre del catálogo), la regla de ese servicio si tiene (sin él o sin regla, el
   * motor de siempre). El calendario del panel y las confirmaciones no la pasan.
   */
  private async motor(q: Consultable, cuentaId: string, desde?: string, dias?: number, servicio?: string | null, paraOfrecer = false): Promise<MotorAgendaIa> {
    const ahora = this.reloj();
    const ajustes = (await this.cargarAjustes(q, cuentaId)) ?? { ...AJUSTES_INICIALES_AGENDA_IA };
    const primero = desde ?? fechaBogota(ahora);
    const ultimo = sumarDias(primero, dias ?? ajustes.horizonteDias);
    const horario = await this.cargarHorario(q, cuentaId);
    const bloqueos = await this.cargarBloqueos(q, cuentaId, primero, ultimo);
    const ocupados = await this.cargarOcupados(q, cuentaId, instanteBogota(primero, 0), instanteBogota(ultimo, 0));
    const servicioId = servicio ? await this.idDelServicio(q, cuentaId, servicio) : null;
    // Lo que la IA ofrece y aparta (`paraOfrecer`) mira siempre que atienda algún profesional, tenga o no regla el
    // servicio; el calendario del panel y las confirmaciones, como siempre.
    const regla =
      servicioId || paraOfrecer
        ? await cargarReglaMotor(q, cuentaId, servicioId, instanteBogota(primero, 0), instanteBogota(ultimo, 0), ajustes.profesionalSinHorarioDisponible, paraOfrecer)
        : null;
    return new MotorAgendaIa({ ajustes, horario, bloqueos, ocupados, ahora, festivos: FESTIVOS_NACIONALES, regla });
  }

  /** la regla del motor en una frase llana (lo que lee el agente), o `null` si no tiene. */
  private resumenRegla(motor: MotorAgendaIa): string | null {
    const r = motor.regla;
    if (!r || r.delNegocio === null) return null;
    return resumenReglaServicioAgendaIa({
      dias: r.dias ? [...r.dias] : null,
      desde: r.desde,
      hasta: r.hasta,
      duracionMin: r.duracionMin,
      segunProfesionales: r.delNegocio ? r.delNegocio.segunProfesionales && r.profesionales !== null : r.profesionales !== null,
    });
  }

  private async cargarAjustes(q: Consultable, cuentaId: string, paraActualizar = false): Promise<AjustesCuenta | null> {
    const fila = (
      await q.query<FilaAjustes>(
        `SELECT activo, capacidad_franja, franja_min, margen_min, horizonte_dias, caducidad_horas, profesional_sin_horario_disponible, horas_liberar_citas, ia_confirma,
                abono_activo, abono_dias, abono_tipo, abono_valor
           FROM agenda_ia_ajustes WHERE cuenta_id = $1${paraActualizar ? ' FOR UPDATE' : ''}`,
        [cuentaId],
      )
    ).rows[0];
    if (!fila) return null;
    return {
      activo: fila.activo,
      capacidadFranja: Number(fila.capacidad_franja),
      franjaMin: Number(fila.franja_min),
      margenMin: Number(fila.margen_min),
      horizonteDias: Number(fila.horizonte_dias),
      caducidadHoras: Number(fila.caducidad_horas),
      profesionalSinHorarioDisponible: fila.profesional_sin_horario_disponible !== false,
      horasLiberarCitas: Number(fila.horas_liberar_citas ?? AJUSTES_INICIALES_AGENDA_IA.horasLiberarCitas),
      iaConfirma: fila.ia_confirma === true,
      ...abonoDeFila(fila),
    };
  }

  private async cargarHorario(q: Consultable, cuentaId: string): Promise<HorarioMotor[]> {
    const filas = await q.query<{ dia_semana: number; activo: boolean; hora_inicio: string; hora_fin: string }>(
      `SELECT dia_semana, activo, hora_inicio::text, hora_fin::text FROM agenda_ia_horario WHERE cuenta_id = $1`,
      [cuentaId],
    );
    return filas.rows.map(f => ({ diaSemana: Number(f.dia_semana), activo: f.activo, inicio: f.hora_inicio.slice(0, 5), fin: f.hora_fin.slice(0, 5) }));
  }

  private async cargarBloqueos(q: Consultable, cuentaId: string, desde: string, hasta: string): Promise<BloqueoMotor[]> {
    const filas = await q.query<{ id: string; fecha: string; desde: string | null; hasta: string | null; tipo: TipoBloqueoAgendaIa; motivo: string | null }>(
      `SELECT id, to_char(fecha, 'YYYY-MM-DD') AS fecha, desde::text, hasta::text, tipo, motivo
         FROM agenda_ia_bloqueos WHERE cuenta_id = $1 AND fecha >= $2::date AND fecha <= $3::date`,
      [cuentaId, desde, hasta],
    );
    return filas.rows.map(f => ({ id: f.id, fecha: f.fecha, desde: hhmm(f.desde), hasta: hhmm(f.hasta), tipo: f.tipo, motivo: f.motivo }));
  }

  /**
   * Lo que ocupa cupo en `[desde, hasta)`: reservas apartadas o confirmadas y
   * citas del CRM vivas (ni canceladas ni liberadas). Las citas de la
   * demostración (`es_demo`) no ocupan: un ejemplo no cambia lo que se ofrece
   * a personas reales.
   */
  private async cargarOcupados(q: Consultable, cuentaId: string, desde: Date, hasta: Date): Promise<Intervalo[]> {
    const filas = await q.query<{ inicio: Date | string; fin: Date | string }>(
      `SELECT inicio, fin FROM agenda_ia_reservas
        WHERE cuenta_id = $1 AND estado IN ('apartada', 'confirmada') AND inicio < $3 AND fin > $2
       UNION ALL
       SELECT inicio, fin FROM citas
        WHERE cuenta_id = $1 AND estado NOT IN ${SQL_ESTADOS_CITA_QUE_NO_OCUPAN} AND NOT es_demo AND inicio < $3 AND fin > $2`,
      [cuentaId, desde.toISOString(), hasta.toISOString()],
    );
    return filas.rows.map(f => ({ inicio: new Date(f.inicio), fin: new Date(f.fin) }));
  }

  /** El candado de la cuenta y el día del negocio: se suelta solo al terminar la transacción. */
  private async candado(clienteBd: Consultable, cuentaId: string, fecha: string): Promise<void> {
    await clienteBd.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`agenda-ia:${cuentaId}:${fecha}`]);
  }

  private async porIdempotencia(q: Consultable, cuentaId: string, clave: string): Promise<FilaReserva | null> {
    const fila = await q.query<FilaReserva>(`${SQL_RESERVA} WHERE r.cuenta_id = $1 AND r.idempotencia = $2`, [cuentaId, clave]);
    return fila.rows[0] ?? null;
  }

  /** La misma petición otra vez: la misma respuesta. Otra hora u otra conversación con la misma clave es un error del agente. */
  private async repetir(cuentaId: string, fila: FilaReserva, peticion: PeticionApartar): Promise<RespuestaApartarAgendaIa> {
    if (new Date(fila.inicio).getTime() !== peticion.inicio.getTime() || fila.chatwoot_conversacion_id !== peticion.conversacionId) {
      throw new ErrorConflicto('Esa clave de idempotencia ya se usó con otra hora u otra conversación.', [
        { campo: 'idempotencia', mensaje: 'Usa una clave nueva para cada apartado distinto.' },
      ]);
    }
    if (fila.escalada) {
      const motor = await this.motor(this.db, cuentaId, undefined, undefined, peticion.servicio, true);
      return {
        ok: false,
        motivo: MOTIVO_ESCALAR_AGENDA_IA,
        alternativas: motor.alternativas(peticion.inicio).map(franjaAgente),
        escalarAPersona: true,
        reservaId: fila.id,
      };
    }
    const abono = fila.abono_cop ? { montoCop: Number(fila.abono_cop), dias: (await this.cargarAjustes(this.db, cuentaId))?.abonoDias ?? AJUSTES_INICIALES_AGENDA_IA.abonoDias } : null;
    return { ok: true, reservaId: fila.id, inicio: isoBogota(new Date(fila.inicio)), fin: isoBogota(new Date(fila.fin)), estado: fila.estado, ...(abono ? { abono } : {}) };
  }

  private async validarApartar(cuerpo: unknown): Promise<PeticionApartar> {
    const origen = objeto(cuerpo);
    const inicio = leerInstante(origen.inicio, 'inicio');
    const detalles: DetalleCampo[] = [];
    const conversacionId = typeof origen.conversacionId === 'number' ? String(origen.conversacionId) : origen.conversacionId;
    if (typeof conversacionId !== 'string' || !ES_CONVERSACION.test(conversacionId)) {
      detalles.push({ campo: 'conversacionId', mensaje: 'El id de la conversación de Chatwoot, solo dígitos.' });
    }
    const { min, max } = LIMITES_AGENDA_IA.idempotencia;
    const idempotencia = origen.idempotencia;
    if (typeof idempotencia !== 'string' || idempotencia.length < min || idempotencia.length > max || !ES_IDEMPOTENCIA.test(idempotencia)) {
      detalles.push({ campo: 'idempotencia', mensaje: `Entre ${min} y ${max} caracteres de A-Z, a-z, 0-9, «:», «_», «.» o «-».` });
    }
    // sin el servicio de interés no se aparta. Llega como `servicio` (el
    // contrato de siempre) o como `servicioInteres` (el nombre del campo en la ficha); los errores, con este último.
    const pedido = origen.servicioInteres !== undefined && origen.servicioInteres !== null ? origen.servicioInteres : origen.servicio;
    let servicio = textoOpcional(pedido, CAMPO_SERVICIO, LIMITES_AGENDA_IA.largoServicio, detalles);
    if (servicio === null && !detalles.some(d => d.campo === CAMPO_SERVICIO)) {
      detalles.unshift({ campo: CAMPO_SERVICIO, mensaje: 'Falta el servicio de interés: uno del catálogo del negocio. Sin él no se aparta un cupo.' });
    }
    const ids: { leadId: string | null; clienteId: string | null; beneficiarioId: string | null } = {
      leadId: null,
      clienteId: null,
      beneficiarioId: null,
    };
    for (const campo of ['leadId', 'clienteId', 'beneficiarioId'] as const) {
      const valor = origen[campo];
      if (valor === undefined || valor === null) continue;
      if (typeof valor !== 'string' || !ES_UUID.test(valor)) detalles.push({ campo, mensaje: 'Identificador inválido.' });
      else ids[campo] = valor;
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa la reserva.', detalles);
    const cuentaId = await this.cuentaActiva();
    if (cuentaId) {
      // el servicio es uno ACTIVO del catálogo de la cuenta (lo que devuelve
      // `catalogo/buscar`), y la reserva guarda su nombre del catálogo.
      servicio = await this.servicioDelCatalogo(this.db, cuentaId, servicio as string);
      if (ids.leadId && (await this.db.query(`SELECT 1 FROM leads WHERE id = $1 AND cuenta_id = $2`, [ids.leadId, cuentaId])).rowCount === 0) {
        throw new ErrorValidacion('Revisa la reserva.', [{ campo: 'leadId', mensaje: 'No encontramos ese lead.' }]);
      }
      if (ids.clienteId && (await this.db.query(`SELECT 1 FROM clientes WHERE id = $1 AND cuenta_id = $2`, [ids.clienteId, cuentaId])).rowCount === 0) {
        throw new ErrorValidacion('Revisa la reserva.', [{ campo: 'clienteId', mensaje: 'No encontramos ese cliente.' }]);
      }
      // MODULO-IA : el beneficiario es de esta cuenta y de esta misma conversación.
      if (
        ids.beneficiarioId &&
        (await this.db.query(`SELECT 1 FROM ia_beneficiarios WHERE id = $1 AND cuenta_id = $2 AND chatwoot_conversacion_id = $3`, [ids.beneficiarioId, cuentaId, conversacionId])).rowCount === 0
      ) {
        throw new ErrorValidacion('Revisa la reserva.', [{ campo: 'beneficiarioId', mensaje: 'No es un beneficiario de esta conversación.' }]);
      }
    }
    return { inicio, conversacionId: conversacionId as string, idempotencia: idempotencia as string, servicio, ...ids };
  }

  /**
   * el nombre del servicio ACTIVO del catálogo de la cuenta (sin los de
   * demostración: lo mismo que lee el agente en `catalogo/buscar` e `indice`) que corresponde a `nombre`, comparado sin
   * tildes, mayúsculas ni espacios de más. «Asesoría» sola no cuenta (`esAsesoriaSola`). Si no hay, 422 con
   * `servicioInteres`: el CRM no interpreta ni adivina; el agente asesora y elige uno del catálogo con el cliente.
   */
  private async servicioDelCatalogo(q: Consultable, cuentaId: string, nombre: string | null): Promise<string> {
    const rechazo = (mensaje: string): never => {
      throw new ErrorValidacion('Revisa la reserva.', [{ campo: CAMPO_SERVICIO, mensaje }]);
    };
    if (!nombre) return rechazo('Falta el servicio de interés: uno del catálogo del negocio. Sin él no se aparta un cupo.');
    if (esAsesoriaSola(nombre)) {
      return rechazo('«Asesoría» sola no es un servicio: la asesoría es la cita. Falta para qué servicio del catálogo es.');
    }
    const filas = await q.query<{ nombre: string }>(`SELECT nombre FROM servicios WHERE cuenta_id = $1 AND activo AND NOT es_demo`, [cuentaId]);
    const buscado = nombreComparable(nombre);
    const fila = filas.rows.find(f => nombreComparable(f.nombre) === buscado && !esAsesoriaSola(f.nombre));
    return fila ? fila.nombre : rechazo('No es un servicio activo del catálogo del negocio. Usa el nombre exacto de uno del catálogo (catalogo/buscar).');
  }

  /**
   * La cuenta del agente: hoy un solo negocio, la única cuenta activa, como en
   * `CasosAgenteInterno.cuentaActiva`. Sin cuenta activa, la agenda está apagada.
   */
  private async cuentaActiva(): Promise<string | null> {
    const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
    return fila.rows[0]?.id ?? null;
  }

  private async auditar(
    cuentaId: string,
    actorId: string | null,
    accion: AccionAuditoriaAgendaIa,
    recurso: string,
    recursoId: string | null,
    antes: Record<string, unknown> | null,
    despues: Record<string, unknown> | null,
    solicitudId: string = randomUUID(),
  ): Promise<void> {
    await this.auditor.registrar({ cuentaId, actorId, accion, recurso, recursoId, antes, despues, solicitudId });
  }
}

interface PeticionApartar {
  inicio: Date;
  conversacionId: string;
  idempotencia: string;
  servicio: string | null;
  leadId: string | null;
  clienteId: string | null;
  beneficiarioId: string | null;
}

function vistaReserva(f: FilaReserva): ReservaAgendaIa {
  return {
    id: f.id,
    inicio: isoBogota(new Date(f.inicio)),
    fin: isoBogota(new Date(f.fin)),
    estado: f.estado,
    escalada: f.escalada,
    conversacionId: f.chatwoot_conversacion_id,
    servicio: f.servicio,
    leadId: f.lead_id,
    clienteId: f.cliente_id,
    beneficiarioId: f.beneficiario_id ?? null,
    nota: f.nota,
    creadaEn: iso(f.creado_en),
    // la confirmó la IA (062): no hay persona, se nombra al agente.
    decididaPor: f.decidida_por ?? (f.decidida_por_ia ? ACTOR_AGENTE : null),
    decididaEn: f.decidida_en ? iso(f.decidida_en) : null,
    // cuándo caduca una apartada con la caducidad de hoy de su cuenta, y cómo se soltó una liberada.
    caducaEn: f.estado === 'apartada' ? caducaEnDe(f.creado_en, horasDeCaducidad(f.caducidad_horas)).toISOString() : null,
    motivoLiberacion: f.estado === 'liberada' ? f.motivo_liberacion : null,
    liberadaEn: f.estado === 'liberada' ? iso(f.actualizado_en) : null,
    // al reagendar, a qué cita reemplazó.
    reagendaDe: f.reagenda_de ?? null,
    // 192: el abono pedido y si ya se validó.
    abonoCop: f.abono_cop === null || f.abono_cop === undefined ? null : Number(f.abono_cop),
    abonoEstado: f.abono_estado ?? null,
  };
}

/** 192: con la regla encendida, el valor tiene que tener sentido para su tipo. `null` si está bien. Pura. */
export function errorReglaAbono(r: { abonoActivo: boolean; abonoTipo: TipoAbonoAgendaIa; abonoValor: number }): DetalleCampo | null {
  const L = LIMITES_AGENDA_IA;
  if (r.abonoTipo === 'porcentaje' && r.abonoValor > L.abonoPorcentaje.max) return { campo: 'abonoValor', mensaje: 'El porcentaje va de 1 a 100.' };
  if (!r.abonoActivo) return null;
  if (r.abonoTipo === 'porcentaje' && r.abonoValor < L.abonoPorcentaje.min) return { campo: 'abonoValor', mensaje: 'Pon el porcentaje del abono (de 1 a 100).' };
  if (r.abonoTipo === 'monto' && r.abonoValor < L.abonoMonto.min) return { campo: 'abonoValor', mensaje: `Pon el monto del abono (desde ${L.abonoMonto.min.toLocaleString('es-CO')} pesos).` };
  return null;
}

/** La N de una cuenta; sin fila de ajustes, la de fábrica (24 h). También la usa la ficha del panel «Contacto» de Chatwoot. */
export function horasDeCaducidad(caducidadHoras: number | null): number {
  return caducidadHoras === null ? AJUSTES_INICIALES_AGENDA_IA.caducidadHoras : Number(caducidadHoras);
}

/** `apartada en` + N horas. */
export function caducaEnDe(apartadaEn: Date | string, horas: number): Date {
  return new Date(new Date(apartadaEn).getTime() + horas * 3_600_000);
}
