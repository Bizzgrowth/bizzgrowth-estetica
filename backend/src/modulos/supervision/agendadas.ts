import { inicioDiaEnZona } from '../../nucleo/zona';
import { Controller, Get, Header, Inject, Injectable, Query, Req } from '@nestjs/common';
import {
  DEFINICION_AGENDADAS,
  DIAS_MAXIMOS_AGENDADAS,
  FILAS_MAXIMAS_AGENDADAS,
  FUENTES_AGENDADA,
  LINEA_SIN_DATO,
  QUIEN_IA,
  abonoSegunPagos,
  type AbonoCita,
  type AgendadaFila,
  type AgendadasVista,
  type ConteoAgendadas,
  type FuenteAgendada,
} from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso } from '../../nucleo/decoradores';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { type ConversacionDerivada, diaBogota } from '../crm/conversaciones-derivadas';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { exigirCuenta } from '../exigir';
import { ORIGENES_A_MANO, esEtapaDeCita } from './embudo-ia';

/**
 * «Agendadas hoy» en Supervisión: las asesorías agendadas en un rango de días, con quién las agendó, la fecha de la
 * cita, el profesional, el abono y la hora en que se agendaron. Lee cuatro señales del CRM (citas de asesoría,
 * reservas de la IA confirmadas, pasos a mano a una etapa de asesoría y el paso automático que provoca la etiqueta
 * «cita-agendada») y la línea, de la foto en memoria de Chatwoot. Solo lectura.
 */

/** El paso que el pipeline automático hace a «Asesoría» cuando aparece la etiqueta `cita-agendada` (`regla.motivo`). */
export const REGLA_ETIQUETA_CITA = 'asesoria.etiqueta_cita_agendada';
const ESTADOS_CITA_NO_VIGENTE = ['cancelada', 'liberada'];
const DIA = /^\d{4}-\d{2}-\d{2}$/;
const DIA_MS = 86_400_000;
const vacio = (v: unknown) => v === undefined || v === null || v === '';
const diaValido = (v: string) => DIA.test(v) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;

export const AVISO_SIN_LINEAS = 'El CRM no está leyendo Chatwoot en este momento: la línea sale sin dato.';
export const AVISO_RECORTADA = `Hay más de ${FILAS_MAXIMAS_AGENDADAS} agendamientos en estas fechas: acorta el rango para verlos todos.`;

//*********************************//
//****  Rango y filtros          ****//
//*********************************//

/** Valida el rango y los filtros. Sin fechas: hoy (zona del negocio). Puro. */
export function validarFiltrosAgendadas(
  desde: unknown,
  hasta: unknown,
  linea: unknown,
  quien: unknown,
  ahora: number,
): { desde: string; hasta: string; linea: string; quien: string } {
  const h = vacio(hasta) ? diaBogota(ahora) : String(hasta);
  if (!diaValido(h)) throw new ErrorValidacion('Fecha inválida.', [{ campo: 'hasta', mensaje: 'Usa el formato AAAA-MM-DD.' }]);
  const d = vacio(desde) ? h : String(desde);
  if (!diaValido(d)) throw new ErrorValidacion('Fecha inválida.', [{ campo: 'desde', mensaje: 'Usa el formato AAAA-MM-DD.' }]);
  if (d > h) throw new ErrorValidacion('El rango está al revés.', [{ campo: 'desde', mensaje: 'La fecha de inicio no puede ser posterior a la final.' }]);
  const dias = Math.round((Date.parse(`${h}T12:00:00Z`) - Date.parse(`${d}T12:00:00Z`)) / DIA_MS) + 1;
  if (dias > DIAS_MAXIMOS_AGENDADAS) {
    throw new ErrorValidacion('El rango es muy largo.', [{ campo: 'desde', mensaje: `Como máximo ${DIAS_MAXIMOS_AGENDADAS} días.` }]);
  }
  const l = vacio(linea) ? '' : String(linea);
  if (l !== '' && l !== LINEA_SIN_DATO && !/^\d{1,9}$/.test(l)) {
    throw new ErrorValidacion('Línea inválida.', [{ campo: 'linea', mensaje: 'Elige una línea de la lista.' }]);
  }
  const q = vacio(quien) ? '' : String(quien);
  if (q !== '' && q !== QUIEN_IA && !/^[0-9a-f-]{36}$/i.test(q)) {
    throw new ErrorValidacion('Persona inválida.', [{ campo: 'quien', mensaje: 'Elige una persona de la lista.' }]);
  }
  return { desde: d, hasta: h, linea: l, quien: q };
}

//*********************************//
//****  Armado (puro)            ****//
//*********************************//

/** Una señal de agendamiento, ya leída de la base. */
export interface EventoAgendada {
  fuente: FuenteAgendada;
  /** ms epoch: cuándo se agendó (creación de la cita, confirmación de la reserva o paso del pipeline). */
  momento: number;
  /** `p:<cliente>`, `l:<lead>` o `c:<conversación>`: la misma persona da la misma clave. */
  persona: string;
  /** `ia`, el id de la persona del equipo o `null` si no se sabe. */
  quienId: string | null;
  quienNombre: string | null;
  confirmoNombre?: string | null;
  citaInicio?: number | null;
  profesional?: string | null;
  /** Solo la cita del CRM: sus pagos. */
  abono?: { estado: AbonoCita; abonadoCop: number } | null;
  /** Solo la reserva de la IA: su conversación de Chatwoot. */
  conversacionId?: number | null;
}

/** Lo que se sabe de cada persona. */
export interface PersonaAgendada {
  nombre: string | null;
  clienteId: string | null;
  identidadHash: string | null;
}

/** Un pago de la ficha que no está atado a ninguna cita (el abono de quien agendó por la IA o por el pipeline). */
export interface PagoSuelto {
  clienteId: string;
  creadoEn: number;
  estado: string;
  montoCop: number;
}

/** Dónde está cada conversación (bandeja) y cuál es la más reciente de cada identidad. Puro. */
export function mapaDeLineas(conversaciones: readonly Pick<ConversacionDerivada, 'id' | 'bandejaId' | 'identidadHash' | 'ultimaActividad'>[]): {
  porConversacion: Map<number, number>;
  porIdentidad: Map<string, number>;
} {
  const porConversacion = new Map<number, number>();
  const recientes = new Map<string, { bandeja: number; actividad: number }>();
  for (const c of conversaciones) {
    porConversacion.set(c.id, c.bandejaId);
    if (!c.identidadHash) continue;
    const previa = recientes.get(c.identidadHash);
    if (!previa || c.ultimaActividad > previa.actividad) recientes.set(c.identidadHash, { bandeja: c.bandejaId, actividad: c.ultimaActividad });
  }
  return { porConversacion, porIdentidad: new Map([...recientes].map(([k, v]) => [k, v.bandeja])) };
}

/** Inicio del día del negocio (en su zona horaria) que contiene `ms`. */
function inicioDiaBogota(ms: number): number {
  return inicioDiaEnZona(diaBogota(ms)).getTime();
}

/**
 * Junta las señales en filas: una por persona y día del negocio. Quien agendó es el de la primera señal con persona
 * conocida; la hora, la de la primera señal; la cita, el profesional y el abono, los de la cita del CRM (si no, los de
 * la reserva de la IA y los pagos sueltos de la ficha desde ese día). La más reciente primero. Puro.
 */
export function armarFilas(
  eventos: readonly EventoAgendada[],
  personas: ReadonlyMap<string, PersonaAgendada>,
  lineas: { porConversacion: ReadonlyMap<number, number>; porIdentidad: ReadonlyMap<string, number> } | null,
  nombreLinea: (bandejaId: number) => string,
  pagosSueltos: readonly PagoSuelto[],
): AgendadaFila[] {
  const grupos = new Map<string, EventoAgendada[]>();
  for (const e of [...eventos].sort((a, b) => a.momento - b.momento)) {
    const clave = `${e.persona}|${diaBogota(e.momento)}`;
    const grupo = grupos.get(clave);
    if (grupo) grupo.push(e);
    else grupos.set(clave, [e]);
  }
  const filas: AgendadaFila[] = [];
  for (const [clave, grupo] of grupos) {
    const primero = grupo[0]!;
    const persona = personas.get(primero.persona) ?? { nombre: null, clienteId: null, identidadHash: null };
    const conQuien = grupo.find(e => e.quienId !== null);
    const cita = grupo.find(e => e.fuente === 'cita');
    const reserva = grupo.find(e => e.fuente === 'agenda_ia');
    const conCita = cita ?? reserva;

    let abono: AgendadaFila['abono'] = null;
    let abonadoCop = 0;
    if (cita?.abono) {
      abono = cita.abono.estado;
      abonadoCop = cita.abono.abonadoCop;
    } else if (persona.clienteId) {
      const desde = inicioDiaBogota(primero.momento);
      const pagos = pagosSueltos.filter(p => p.clienteId === persona.clienteId && p.creadoEn >= desde);
      abono = abonoSegunPagos({
        hayValidado: pagos.some(p => p.estado === 'validado_humano'),
        hayPorValidar: pagos.some(p => p.estado === 'pago_pendiente_validacion'),
        hayIniciado: pagos.some(p => p.estado === 'iniciado'),
      });
      abonadoCop = pagos.filter(p => p.estado === 'validado_humano').reduce((s, p) => s + p.montoCop, 0);
    }

    let lineaId: number | null = null;
    if (lineas) {
      const conversacion = grupo.find(e => e.conversacionId != null)?.conversacionId;
      lineaId = (conversacion != null ? lineas.porConversacion.get(conversacion) : undefined) ?? (persona.identidadHash ? lineas.porIdentidad.get(persona.identidadHash) : undefined) ?? null;
    }

    const fuentes = FUENTES_AGENDADA.filter(f => grupo.some(e => e.fuente === f));
    filas.push({
      clave,
      cliente: persona.nombre,
      quienId: conQuien?.quienId ?? null,
      quien: conQuien ? (conQuien.quienId === QUIEN_IA ? 'La IA' : (conQuien.quienNombre ?? 'Sin dato')) : 'Sin dato',
      confirmoNombre: reserva?.confirmoNombre ?? null,
      agendadaEn: new Date(primero.momento).toISOString(),
      citaInicio: conCita?.citaInicio != null ? new Date(conCita.citaInicio).toISOString() : null,
      profesional: cita?.profesional ?? reserva?.profesional ?? null,
      abono,
      abonadoCop,
      lineaId,
      lineaNombre: lineaId !== null ? nombreLinea(lineaId) : null,
      fuentes,
    });
  }
  return filas.sort((a, b) => b.agendadaEn.localeCompare(a.agendadaEn));
}

function contar(filas: readonly AgendadaFila[], valor: (f: AgendadaFila) => string, nombre: (f: AgendadaFila) => string): ConteoAgendadas[] {
  const mapa = new Map<string, ConteoAgendadas>();
  for (const f of filas) {
    const v = valor(f);
    const actual = mapa.get(v);
    if (actual) actual.total += 1;
    else mapa.set(v, { valor: v, nombre: nombre(f), total: 1 });
  }
  return [...mapa.values()].sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre, 'es'));
}

const valorLinea = (f: AgendadaFila) => (f.lineaId === null ? LINEA_SIN_DATO : String(f.lineaId));
const nombreLineaFila = (f: AgendadaFila) => f.lineaNombre ?? 'Sin línea';

/** Aplica los filtros y cuenta. Las opciones de los filtros salen de todas las filas del rango. Puro. */
export function filtrarYContar(
  filas: readonly AgendadaFila[],
  linea: string,
  quien: string,
): Pick<AgendadasVista, 'filas' | 'totales' | 'opcionesLinea' | 'opcionesQuien'> {
  const opcionesLinea = contar(filas, valorLinea, nombreLineaFila).map(({ valor, nombre }) => ({ valor, nombre }));
  const opcionesQuien = contar(
    filas.filter(f => f.quienId !== null),
    f => f.quienId!,
    f => f.quien,
  )
    .map(({ valor, nombre }) => ({ valor, nombre }))
    .sort((a, b) => (a.valor === QUIEN_IA ? -1 : b.valor === QUIEN_IA ? 1 : a.nombre.localeCompare(b.nombre, 'es')));
  const visibles = filas.filter(f => (linea === '' || valorLinea(f) === linea) && (quien === '' || f.quienId === quien));
  return {
    filas: visibles,
    opcionesLinea,
    opcionesQuien,
    totales: {
      agendadas: visibles.length,
      porIa: visibles.filter(f => f.quienId === QUIEN_IA).length,
      porPersonas: visibles.filter(f => f.quienId !== null && f.quienId !== QUIEN_IA).length,
      sinDato: visibles.filter(f => f.quienId === null).length,
      conAbono: visibles.filter(f => f.abono === 'validado').length,
      abonadoCop: visibles.reduce((s, f) => s + f.abonadoCop, 0),
      porQuien: contar(visibles, f => f.quienId ?? '', f => f.quien),
      porLinea: contar(visibles, valorLinea, nombreLineaFila),
    },
  };
}

//*********************************//
//****  Casos de uso             ****//
//*********************************//

export type PuertoLecturaAgendadas = Pick<SincronizadorChatwoot, 'estado' | 'todas' | 'nombreBandeja'>;

type FilaCita = {
  cliente_id: string;
  inicio: Date | string;
  creado_en: Date | string;
  canal_creacion: string | null;
  creada_por: string | null;
  creada_por_nombre: string | null;
  profesional: string | null;
  abonado: string;
  hay_validado: boolean;
  hay_por_validar: boolean;
  hay_iniciado: boolean;
};
type FilaReserva = {
  conversacion: string;
  inicio: Date | string;
  momento: Date | string;
  por_ia: boolean;
  decidida_por_nombre: string | null;
  lead_id: string | null;
  cliente_id: string | null;
  profesional: string | null;
};
type FilaMovimiento = {
  lead_id: string | null;
  cliente_id: string | null;
  movido_en: Date | string;
  origen: string;
  regla_auto: string | null;
  movido_por: string | null;
  movido_por_nombre: string | null;
  etapa_destino_nombre: string;
  etapa_actual: string | null;
};

const ms = (v: Date | string) => new Date(v).getTime();
const clavePersona = (clienteId: string | null, leadId: string | null, conversacion?: string | null): string | null =>
  clienteId ? `p:${clienteId}` : leadId ? `l:${leadId}` : conversacion ? `c:${conversacion}` : null;

@Injectable()
export class CasosAgendadas {
  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'abrir'>,
    @Inject(SincronizadorChatwoot) private readonly lectura: PuertoLecturaAgendadas,
  ) {}

  async vista(contexto: Contexto, desdeCrudo?: unknown, hastaCrudo?: unknown, lineaCruda?: unknown, quienCrudo?: unknown, ahora: number = Date.now()): Promise<AgendadasVista> {
    const cuentaId = exigirCuenta(contexto);
    const { desde, hasta, linea, quien } = validarFiltrosAgendadas(desdeCrudo, hastaCrudo, lineaCruda, quienCrudo, ahora);
    const inicio = inicioDiaEnZona(desde).toISOString();
    const fin = new Date(inicioDiaEnZona(hasta).getTime() + DIA_MS).toISOString();

    const [citas, reservas, movimientos, costo] = await Promise.all([
      this.citas(cuentaId, inicio, fin),
      this.reservas(cuentaId, inicio, fin),
      this.movimientos(cuentaId, inicio, fin),
      this.db.query<{ costo_asesoria_cop: number | null }>(`SELECT costo_asesoria_cop FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId]),
    ]);
    const recortada = [citas, reservas, movimientos].some(f => f.length >= FILAS_MAXIMAS_AGENDADAS);

    // La persona de un lead convertido es su cliente: la cita (del cliente) y el pipeline (del lead) son una sola.
    const leadsACliente = await this.clientesDeLeads(cuentaId, [...new Set([...reservas, ...movimientos].map(f => f.lead_id).filter((v): v is string => !!v))]);
    const eventos: EventoAgendada[] = [];
    for (const c of citas) {
      const ia = c.canal_creacion === 'agente_ia';
      eventos.push({
        fuente: 'cita',
        momento: ms(c.creado_en),
        persona: `p:${c.cliente_id}`,
        quienId: ia ? QUIEN_IA : c.creada_por,
        quienNombre: ia ? null : c.creada_por_nombre,
        citaInicio: ms(c.inicio),
        profesional: c.profesional,
        abono: { estado: abonoSegunPagos({ hayValidado: c.hay_validado, hayPorValidar: c.hay_por_validar, hayIniciado: c.hay_iniciado }), abonadoCop: Number(c.abonado) },
      });
    }
    for (const r of reservas) {
      const persona = clavePersona(r.cliente_id ?? (r.lead_id ? (leadsACliente.get(r.lead_id) ?? null) : null), r.lead_id, r.conversacion);
      eventos.push({
        fuente: 'agenda_ia',
        momento: ms(r.momento),
        persona: persona!,
        quienId: QUIEN_IA,
        quienNombre: null,
        confirmoNombre: r.por_ia ? null : r.decidida_por_nombre,
        citaInicio: ms(r.inicio),
        profesional: r.profesional,
        conversacionId: Number(r.conversacion),
      });
    }
    for (const m of movimientos) {
      const etiqueta = m.origen === 'automatico';
      if (!etiqueta && !esEtapaDeCita(m.etapa_destino_nombre) && !esEtapaDeCita(m.etapa_actual)) continue;
      const persona = clavePersona(m.cliente_id ?? (m.lead_id ? (leadsACliente.get(m.lead_id) ?? null) : null), m.lead_id);
      if (!persona) continue;
      eventos.push({
        fuente: etiqueta ? 'etiqueta' : 'pipeline',
        momento: ms(m.movido_en),
        persona,
        quienId: etiqueta ? null : m.movido_por,
        quienNombre: etiqueta ? null : m.movido_por_nombre,
      });
    }

    const personas = await this.personas(cuentaId, eventos.map(e => e.persona));
    const clientes = [...new Set([...personas.values()].map(p => p.clienteId).filter((v): v is string => !!v))];
    const pagos = await this.pagosSueltos(cuentaId, clientes, inicio);

    const estado = this.lectura.estado();
    const lineas = estado.disponible ? mapaDeLineas(this.lectura.todas()) : null;
    const filas = armarFilas(eventos, personas, lineas, id => this.lectura.nombreBandeja(id), pagos);
    const partes = filtrarYContar(filas, linea, quien);
    return {
      desde,
      hasta,
      linea,
      quien,
      definicion: DEFINICION_AGENDADAS,
      lineasDisponibles: lineas !== null,
      aviso: recortada ? AVISO_RECORTADA : lineas === null ? AVISO_SIN_LINEAS : null,
      recortada,
      valorAsesoriaCop: costo.rows[0]?.costo_asesoria_cop || null,
      ...partes,
      calculadoEn: new Date(ahora).toISOString(),
    };
  }

  /** Citas de asesoría creadas en el rango, vigentes y reales, con quién las creó, el profesional y sus pagos. */
  private async citas(cuentaId: string, inicio: string, fin: string): Promise<FilaCita[]> {
    const r = await this.db.query<FilaCita>(
      `SELECT c.cliente_id, c.inicio, c.creado_en, c.canal_creacion, c.creada_por, uc.nombre_completo AS creada_por_nombre,
              e.nombre_visible AS profesional,
              coalesce(pg.validado, 0)::text AS abonado,
              coalesce(pg.hay_validado, false) AS hay_validado,
              coalesce(pg.hay_por_validar, false) AS hay_por_validar,
              coalesce(pg.hay_iniciado, false) AS hay_iniciado
         FROM citas c
         LEFT JOIN usuarios uc ON uc.id = c.creada_por
         LEFT JOIN profesionales e ON e.id = c.profesional_id
         LEFT JOIN LATERAL (
           SELECT sum(monto_cop) FILTER (WHERE estado = 'validado_humano') AS validado,
                  bool_or(estado = 'validado_humano') AS hay_validado,
                  bool_or(estado = 'pago_pendiente_validacion') AS hay_por_validar,
                  bool_or(estado = 'iniciado') AS hay_iniciado
             FROM pagos WHERE pagos.cita_id = c.id AND pagos.cuenta_id = c.cuenta_id
         ) pg ON true
        WHERE c.cuenta_id = $1 AND c.creado_en >= $2 AND c.creado_en < $3 AND c.tipo = 'asesoria' AND NOT c.es_demo
          AND c.estado <> ALL($4::text[])
        ORDER BY c.creado_en
        LIMIT ${FILAS_MAXIMAS_AGENDADAS}`,
      [cuentaId, inicio, fin, ESTADOS_CITA_NO_VIGENTE],
    );
    return r.rows;
  }

  /** Reservas de la IA confirmadas en el rango (por la IA o por una persona), sin las de una ficha de demostración. */
  private async reservas(cuentaId: string, inicio: string, fin: string): Promise<FilaReserva[]> {
    const r = await this.db.query<FilaReserva>(
      `SELECT r.chatwoot_conversacion_id AS conversacion, r.inicio, coalesce(r.decidida_en, r.creado_en) AS momento,
              r.decidida_por_ia AS por_ia, ud.nombre_completo AS decidida_por_nombre, r.lead_id, r.cliente_id,
              e.nombre_visible AS profesional
         FROM agenda_ia_reservas r
         LEFT JOIN usuarios ud ON ud.id = r.decidida_por
         LEFT JOIN profesionales e ON e.id = r.profesional_id
         LEFT JOIN leads l ON l.id = r.lead_id
         LEFT JOIN clientes p ON p.id = r.cliente_id
        WHERE r.cuenta_id = $1 AND r.estado = 'confirmada'
          AND coalesce(r.decidida_en, r.creado_en) >= $2 AND coalesce(r.decidida_en, r.creado_en) < $3
          AND NOT coalesce(l.es_demo, false) AND NOT coalesce(p.es_demo, false)
        ORDER BY 3
        LIMIT ${FILAS_MAXIMAS_AGENDADAS}`,
      [cuentaId, inicio, fin],
    );
    return r.rows;
  }

  /**
   * Pasos a una etapa del pipeline en el rango: los hechos a mano (panel o Chatwoot) y el automático que provoca la
   * etiqueta `cita-agendada`. Si la etapa se renombró, cuenta el nombre de entonces o el de hoy.
   */
  private async movimientos(cuentaId: string, inicio: string, fin: string): Promise<FilaMovimiento[]> {
    const r = await this.db.query<FilaMovimiento>(
      `SELECT m.lead_id, m.cliente_id, m.movido_en, m.origen, m.regla_auto, m.movido_por, u.nombre_completo AS movido_por_nombre,
              m.etapa_destino_nombre, pe.nombre AS etapa_actual
         FROM pipeline_movimientos m
         JOIN pipelines pl ON pl.id = m.pipeline_id
         LEFT JOIN pipeline_etapas pe ON pe.id = m.etapa_destino_id
         LEFT JOIN usuarios u ON u.id = m.movido_por
         LEFT JOIN leads l ON l.id = m.lead_id
         LEFT JOIN clientes p ON p.id = m.cliente_id
        WHERE m.cuenta_id = $1 AND m.movido_en >= $2 AND m.movido_en < $3 AND NOT pl.es_demo
          AND NOT coalesce(l.es_demo, false) AND NOT coalesce(p.es_demo, false)
          AND (m.origen = ANY($4::text[]) OR (m.origen = 'automatico' AND m.regla_auto = $5))
        ORDER BY m.movido_en
        LIMIT ${FILAS_MAXIMAS_AGENDADAS}`,
      [cuentaId, inicio, fin, [...ORIGENES_A_MANO], REGLA_ETIQUETA_CITA],
    );
    return r.rows;
  }

  private async clientesDeLeads(cuentaId: string, leads: string[]): Promise<Map<string, string>> {
    if (leads.length === 0) return new Map();
    const r = await this.db.query<{ id: string; cliente_id: string | null }>(
      `SELECT id, cliente_id FROM leads WHERE cuenta_id = $1 AND id = ANY($2::uuid[]) AND cliente_id IS NOT NULL`,
      [cuentaId, leads],
    );
    return new Map(r.rows.map(f => [f.id, f.cliente_id!]));
  }

  /** Nombre (descifrado) y teléfono cifrado en hash (para hallar la línea) de cada persona. Nada más de la ficha. */
  private async personas(cuentaId: string, claves: string[]): Promise<Map<string, PersonaAgendada>> {
    const unicas = [...new Set(claves)];
    const clientes = unicas.filter(c => c.startsWith('p:')).map(c => c.slice(2));
    const leads = unicas.filter(c => c.startsWith('l:')).map(c => c.slice(2));
    const mapa = new Map<string, PersonaAgendada>();
    if (clientes.length > 0) {
      const r = await this.db.query<{ id: string; nombres_cifrado: string | null; primer_apellido_cifrado: string | null; segundo_apellido_cifrado: string | null; telefono_hash: string | null }>(
        `SELECT id, nombres_cifrado, primer_apellido_cifrado, segundo_apellido_cifrado, telefono_hash FROM clientes WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`,
        [cuentaId, clientes],
      );
      for (const f of r.rows) {
        const nombre = [f.nombres_cifrado, f.primer_apellido_cifrado, f.segundo_apellido_cifrado].map(v => this.cifrador.abrir(v)).filter(Boolean).join(' ');
        mapa.set(`p:${f.id}`, { nombre: nombre || null, clienteId: f.id, identidadHash: f.telefono_hash });
      }
    }
    if (leads.length > 0) {
      const r = await this.db.query<{ id: string; nombre_cifrado: string | null; telefono_hash: string | null }>(
        `SELECT id, nombre_cifrado, telefono_hash FROM leads WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`,
        [cuentaId, leads],
      );
      for (const f of r.rows) mapa.set(`l:${f.id}`, { nombre: this.cifrador.abrir(f.nombre_cifrado) || null, clienteId: null, identidadHash: f.telefono_hash });
    }
    return mapa;
  }

  /** Pagos de esas fichas sin cita, desde el inicio del rango (el abono de quien agendó sin una cita del CRM). */
  private async pagosSueltos(cuentaId: string, clientes: string[], inicio: string): Promise<PagoSuelto[]> {
    if (clientes.length === 0) return [];
    const r = await this.db.query<{ cliente_id: string; creado_en: Date | string; estado: string; monto_cop: number }>(
      `SELECT cliente_id, creado_en, estado, monto_cop FROM pagos
        WHERE cuenta_id = $1 AND cliente_id = ANY($2::uuid[]) AND cita_id IS NULL AND NOT es_demo AND creado_en >= $3`,
      [cuentaId, clientes, inicio],
    );
    return r.rows.map(f => ({ clienteId: f.cliente_id, creadoEn: ms(f.creado_en), estado: f.estado, montoCop: Number(f.monto_cop) }));
  }
}

type Peticion = { contexto: Contexto };

/**
 * `GET /api/ejecutivo/agendadas?desde=AAAA-MM-DD&hasta=AAAA-MM-DD&linea=<bandeja>|sin-linea&quien=ia|<usuario>`. Solo
 * lectura, con el permiso de Supervisión (`panel:ejecutivo`), el mismo que el resto de la página.
 */
@Controller('ejecutivo/agendadas')
export class ControladorAgendadas {
  constructor(@Inject(CasosAgendadas) private readonly casos: CasosAgendadas) {}

  @Get()
  @Permiso('panel:ejecutivo')
  @Header('Cache-Control', 'no-store')
  vista(@Req() p: Peticion, @Query('desde') desde?: string, @Query('hasta') hasta?: string, @Query('linea') linea?: string, @Query('quien') quien?: string) {
    return this.casos.vista(p.contexto, desde, hasta, linea, quien);
  }
}
