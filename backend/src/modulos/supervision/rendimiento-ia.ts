import { desfaseZonaMs } from '../../nucleo/zona';
import {
  INDICADORES_RENDIMIENTO_IA,
  VENTANA_DIAS_ASESORIA,
  VENTANA_HORAS_RENDIMIENTO_IA,
  type FilaComparativoIa,
  type LineaRendimientoIa,
  type MotivoTraspasoIa,
  type PuntoLineaRendimiento,
  type PuntoSoloIa,
  type RendimientoIaVista,
} from '../../comun/contratos';
import { type ConversacionDerivada, diaBogota, percentil } from '../crm/conversaciones-derivadas';
import { esTextoDeTraspaso } from '../vigilancia-traspasos/regla-traspasos';
import { ETIQUETAS_MOTIVO, ETIQUETA_CITA, LINEAS_EMBUDO, motivoDeNota } from './embudo-ia';

/**
 * «Rendimiento de la IA». Funciones puras: sin red, sin base y con el reloj como parámetro. Reutiliza lo que ya existe:
 * la foto del sincronizador (tiempos de la primera respuesta, quién escribió), los motivos de traspaso del embudo de la
 * IA (`motivoDeNota`) y los percentiles de los indicadores de atención. Nunca guarda ni devuelve texto de una
 * conversación.
 *
 * Dos definiciones (las de `contratos/src/rendimiento-ia.ts`):
 * - «Atendido solo por la IA»: la IA escribió y nadie del equipo escribió en las 72 h siguientes al primer mensaje.
 * - «Asesoría agendada»: en los 7 días siguientes al primer mensaje, una reserva de la IA confirmada (cuenta el
 *   momento en que la IA apartó el cupo), la etiqueta «cita-agendada» (Chatwoot no guarda cuándo se puso: cuenta si
 *   está) o un movimiento a mano a una etapa de asesoría. Grupos: la IA sola, la IA con una persona, una persona.
 *
 * Las asesoras se agrupan por su usuario del CRM, con el vínculo de «Asesoras en Chatwoot» (el usuario de Chatwoot que
 * escribió → el usuario del CRM). Sin vínculo, por su usuario de Chatwoot y con el nombre de allí.
 */

export const HORAS_MS = 3_600_000;
const MIN_MS = 60_000;
const DIA_MS = 86_400_000;

/** Horario de atención del negocio por día de la semana (0 domingo … 6 sábado), en minutos desde la medianoche del negocio. */
export type HorarioNegocio = ReadonlyMap<number, { inicio: number; fin: number }>;

/** `HH:MM[:SS]` a minutos. */
export function minutosDeHora(texto: string): number {
  const [h, m] = texto.split(':');
  return Number(h) * 60 + Number(m ?? 0);
}

/** ¿Un instante cae fuera del horario de atención? Sin horario configurado no se sabe (`null`). El día y la hora se leen en la zona del negocio. */
export function fueraDeHorario(ms: number, horario: HorarioNegocio | null, festivos: ReadonlySet<string>): boolean | null {
  if (horario === null || horario.size === 0) return null;
  const local = new Date(ms + desfaseZonaMs(ms));
  const fecha = local.toISOString().slice(0, 10);
  if (festivos.has(fecha)) return true;
  const dia = horario.get(local.getUTCDay());
  if (!dia) return true;
  const minuto = local.getUTCHours() * 60 + local.getUTCMinutes();
  return minuto < dia.inicio || minuto >= dia.fin;
}

/** El lunes (día del negocio) de la semana de un día `AAAA-MM-DD`. */
export function lunesDe(dia: string): string {
  const base = new Date(`${dia}T12:00:00Z`);
  const atras = (base.getUTCDay() + 6) % 7;
  return new Date(base.getTime() - atras * DIA_MS).toISOString().slice(0, 10);
}

export function normalizarNombre(nombre: string): string {
  return nombre
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Lo que dice el CRM de una conversación para «asesoría agendada» (ms epoch; `null` si no hay). */
export interface SenalesAsesoria {
  /** La primera reserva de la IA de esa conversación que quedó confirmada: cuándo la IA apartó el cupo. */
  reservaConfirmadaEn: number | null;
  /** El primer movimiento a mano a una etapa de asesoría posterior a la conversación. */
  pipelineEn: number | null;
}

/** El usuario del CRM vinculado a un usuario de Chatwoot. */
export interface VinculoAsesora {
  usuarioId: string;
  nombre: string;
}

export interface EntradaRendimiento {
  conversaciones: readonly ConversacionDerivada[];
  linea: LineaRendimientoIa;
  desde: string;
  hasta: string;
  ahora: number;
  esperaMin: number;
  horario: HorarioNegocio | null;
  festivos: ReadonlySet<string>;
  /** Las bandejas que atienden solo personas (por QR y oficiales adicionales) con su rótulo. */
  lineasSinIa: ReadonlyMap<number, string>;
  /** Por id de conversación de Chatwoot. Ausente: ninguna señal del CRM. */
  senales: ReadonlyMap<number, SenalesAsesoria>;
  /** Por id de usuario de Chatwoot. */
  vinculos: ReadonlyMap<number, VinculoAsesora>;
}

const pct = (parte: number, base: number): number | null => (base > 0 ? Math.round((parte / base) * 1000) / 10 : null);

export type GrupoAsesoria = 'ia_sola' | 'ia_con_persona' | 'persona';

/** Lo que se decide de una conversación. */
export interface Clasificada {
  soloIa: boolean;
  ventanaAbierta: boolean;
  /** `null`: no terminó (todavía) en asesoría agendada. */
  asesoria: GrupoAsesoria | null;
  ventanaAsesoriaAbierta: boolean;
}

/** Primer traspaso de la IA que guarda la foto (las 10 últimas notas): momento y motivo. */
export function primerTraspaso(c: Pick<ConversacionDerivada, 'notas'>): { en: number; codigo: string } | null {
  const notas = c.notas.filter(n => n.tipo === 'agente' && esTextoDeTraspaso(n.texto)).sort((a, b) => a.en - b.en);
  return notas[0] ? { en: notas[0].en, codigo: motivoDeNota(notas[0].texto) } : null;
}

/** «Asesoría agendada» y su grupo. Cada conversación cae en un solo grupo. */
export function asesoriaDe(c: ConversacionDerivada, s: SenalesAsesoria | undefined): GrupoAsesoria | null {
  const primero = c.primerEntrante;
  if (primero === null) return null;
  const limite = primero + VENTANA_DIAS_ASESORIA * DIA_MS;
  const enVentana = (t: number | null | undefined): t is number => typeof t === 'number' && t <= limite;
  const reserva = s?.reservaConfirmadaEn;
  if (enVentana(reserva)) return c.primeraAsesora !== null && c.primeraAsesora < reserva ? 'ia_con_persona' : 'ia_sola';
  if (c.etiquetas.includes(ETIQUETA_CITA) || enVentana(s?.pipelineEn)) return 'persona';
  return null;
}

export function clasificar(c: ConversacionDerivada, ahora: number, s?: SenalesAsesoria): Clasificada {
  const primero = c.primerEntrante;
  if (primero === null) return { soloIa: false, ventanaAbierta: false, asesoria: null, ventanaAsesoriaAbierta: false };
  const limite = primero + VENTANA_HORAS_RENDIMIENTO_IA * HORAS_MS;
  const equipoEscribio = c.primeraAsesora !== null && c.primeraAsesora <= limite;
  return {
    soloIa: c.primeraAgente !== null && !equipoEscribio,
    ventanaAbierta: ahora < limite,
    asesoria: asesoriaDe(c, s),
    ventanaAsesoriaAbierta: ahora < primero + VENTANA_DIAS_ASESORIA * DIA_MS,
  };
}

function puntoVacio(clave: string, conIa: boolean): PuntoSoloIa {
  return { clave, conversaciones: 0, soloIa: conIa ? 0 : null, porcentaje: null, ventanaAbierta: 0, asesoriaAgendada: 0 };
}
function sumar(p: PuntoSoloIa, k: Clasificada): void {
  p.conversaciones += 1;
  if (k.soloIa && p.soloIa !== null) p.soloIa += 1;
  if (k.ventanaAbierta) p.ventanaAbierta += 1;
  if (k.asesoria) p.asesoriaAgendada += 1;
}
function cerrar<T extends PuntoSoloIa>(p: T): T {
  return { ...p, porcentaje: p.soloIa === null ? null : pct(p.soloIa, p.conversaciones) };
}

/** Todos los días entre dos días del negocio, ambos incluidos. */
export function diasEntre(desde: string, hasta: string): string[] {
  const salida: string[] = [];
  for (let t = Date.parse(`${desde}T12:00:00Z`); t <= Date.parse(`${hasta}T12:00:00Z`); t += DIA_MS) salida.push(new Date(t).toISOString().slice(0, 10));
  return salida;
}

/** Las bandejas que mira cada filtro. Las líneas sin IA nunca se mezclan con las de la IA. */
export function bandejasDe(linea: LineaRendimientoIa, lineasSinIa: ReadonlyMap<number, string>): Map<number, { codigo: string; nombre: string; conIa: boolean }> {
  if (linea === 'sin_ia') return new Map([...lineasSinIa].map(([id, nombre]) => [id, { codigo: String(id), nombre, conIa: false }]));
  return new Map(LINEAS_EMBUDO.filter(l => linea === 'ambas' || l.codigo === linea).map(l => [l.bandejaId, { codigo: l.codigo, nombre: l.nombre, conIa: true }]));
}

/** ¿Es una conversación nueva del período? Su primer mensaje del cliente cae en esos días */
export function nuevaDelPeriodo(c: ConversacionDerivada, desde: string, hasta: string): boolean {
  if (c.primerEntrante === null) return false;
  const dia = diaBogota(c.primerEntrante);
  return dia >= desde && dia <= hasta;
}

export function calcularRendimiento(e: EntradaRendimiento): Omit<RendimientoIaVista, 'disponible' | 'aviso' | 'calculadoEn'> {
  const conIa = e.linea !== 'sin_ia';
  const bandejas = bandejasDe(e.linea, e.lineasSinIa);
  const delPeriodo = (c: ConversacionDerivada): boolean => nuevaDelPeriodo(c, e.desde, e.hasta);
  const cohorte = e.conversaciones.filter(c => bandejas.has(c.bandejaId) && delPeriodo(c));
  const espera = e.esperaMin * MIN_MS;
  const notas: string[] = [];

  const porDia = new Map(diasEntre(e.desde, e.hasta).map(d => [d, puntoVacio(d, conIa)]));
  const porSemana = new Map<string, PuntoSoloIa>();
  const porLinea = new Map<number, PuntoLineaRendimiento>(
    [...bandejas].map(([id, l]) => [id, { ...puntoVacio(l.codigo, l.conIa), linea: l.codigo, nombre: l.nombre, conIa: l.conIa }]),
  );
  const motivos = new Map<string, number>();
  const resumen = {
    conversaciones: 0,
    soloIa: 0,
    traspasadas: 0,
    ventanaAbierta: 0,
    sinRespuestaAun: 0,
    asesoriaAgendada: 0,
    agendadaIaSola: 0,
    agendadaIaConPersona: 0,
    agendadaPersona: 0,
    ventanaAsesoriaAbierta: 0,
  };

  // Una entrada por actor: la IA y cada asesora (por su usuario del CRM, o de Chatwoot si no está vinculada).
  interface Acc {
    nombre: string;
    vinculada: boolean;
    conversaciones: number;
    tiempos: number[];
    fuera: number;
    recuperadas: number;
    agendadas: number;
  }
  const nuevo = (nombre: string, vinculada: boolean): Acc => ({ nombre, vinculada, conversaciones: 0, tiempos: [], fuera: 0, recuperadas: 0, agendadas: 0 });
  const ia = nuevo('La IA', true);
  const asesoras = new Map<string, Acc>();
  const de = (nombreChatwoot: string, idChatwoot: number | null | undefined): Acc => {
    const vinculo = typeof idChatwoot === 'number' ? e.vinculos.get(idChatwoot) : undefined;
    const clave = vinculo ? `u:${vinculo.usuarioId}` : typeof idChatwoot === 'number' ? `c:${idChatwoot}` : `n:${normalizarNombre(nombreChatwoot)}`;
    let a = asesoras.get(clave);
    if (!a) asesoras.set(clave, (a = nuevo(vinculo?.nombre ?? nombreChatwoot, vinculo !== undefined)));
    return a;
  };
  let sinHorario = false;
  const fuera = (ms: number): boolean => {
    const f = fueraDeHorario(ms, e.horario, e.festivos);
    if (f === null) sinHorario = true;
    return f === true;
  };

  for (const c of cohorte) {
    const k = clasificar(c, e.ahora, e.senales.get(c.id));
    const dia = diaBogota(c.primerEntrante!);
    resumen.conversaciones += 1;
    if (k.soloIa) resumen.soloIa += 1;
    if (k.ventanaAbierta) resumen.ventanaAbierta += 1;
    if (k.ventanaAsesoriaAbierta) resumen.ventanaAsesoriaAbierta += 1;
    if (k.asesoria) {
      resumen.asesoriaAgendada += 1;
      if (k.asesoria === 'ia_sola') resumen.agendadaIaSola += 1;
      else if (k.asesoria === 'ia_con_persona') resumen.agendadaIaConPersona += 1;
      else resumen.agendadaPersona += 1;
    }
    sumar(porDia.get(dia)!, k);
    const semana = lunesDe(dia);
    sumar(porSemana.get(semana) ?? porSemana.set(semana, puntoVacio(semana, conIa)).get(semana)!, k);
    sumar(porLinea.get(c.bandejaId)!, k);

    const traspaso = primerTraspaso(c);
    if (traspaso) {
      resumen.traspasadas += 1;
      motivos.set(traspaso.codigo, (motivos.get(traspaso.codigo) ?? 0) + 1);
    }

    const primeraRespuesta = Math.min(c.primeraAgente ?? Infinity, c.primeraAsesora ?? Infinity);
    if (primeraRespuesta === Infinity && e.ahora - c.primerEntrante! > espera) resumen.sinRespuestaAun += 1;

    // La IA.
    if (c.primeraAgente !== null) {
      ia.conversaciones += 1;
      if (k.asesoria) ia.agendadas += 1;
      const t = c.primeraAgente - c.primerEntrante!;
      ia.tiempos.push(t / MIN_MS);
      if (fuera(c.primeraAgente)) ia.fuera += 1;
      if (t > espera) ia.recuperadas += 1;
    }
    // Las asesoras: cada una con sus conversaciones (una vez aunque escriba con dos cuentas); el tiempo, solo si fue la
    // primera persona en escribir.
    const vistas = new Set<Acc>();
    for (const [nombre, datos] of Object.entries(c.asesoras)) {
      if (datos.mensajes <= 0) continue;
      const a = de(nombre, datos.id);
      if (!vistas.has(a)) {
        vistas.add(a);
        a.conversaciones += 1;
        if (k.asesoria) a.agendadas += 1;
      }
      if (datos.primera === null) continue;
      if (fuera(datos.primera)) a.fuera += 1;
      if (datos.primera !== c.primeraAsesora) continue;
      const desde = traspaso && traspaso.en >= c.primerEntrante! && traspaso.en <= datos.primera ? traspaso.en : c.primerEntrante!;
      const t = datos.primera - desde;
      a.tiempos.push(t / MIN_MS);
      if (t > espera) a.recuperadas += 1;
    }
  }

  const sinVincular = [...asesoras.values()].filter(a => !a.vinculada).length;
  if (sinVincular > 0) {
    notas.push(
      `${sinVincular === 1 ? 'Una persona de Chatwoot no está vinculada' : `${sinVincular} personas de Chatwoot no están vinculadas`} a su usuario del CRM: sale con su nombre de Chatwoot. Se vincula en Pipeline › Equipos.`,
    );
  }
  if (sinHorario) notas.push('Falta el horario de atención del negocio (Agenda de la IA): sin él no se puede decir qué respuestas salieron fuera de horario.');
  if (!conIa) notas.push('En estas líneas la IA no atiende: solo escriben las asesoras.');
  const conversacionesSinIa = conIa ? e.conversaciones.filter(c => e.lineasSinIa.has(c.bandejaId) && delPeriodo(c)).length : 0;

  const fila = (codigo: 'ia' | 'asesora', a: Acc): FilaComparativoIa => {
    const mediana = percentil(a.tiempos, 50);
    return {
      codigo,
      nombre: a.nombre,
      vinculada: a.vinculada,
      conversaciones: a.conversaciones,
      primeraRespuestaMin: mediana === null ? null : Math.round(mediana * 10) / 10,
      casosPrimeraRespuesta: a.tiempos.length,
      fueraDeHorario: sinHorario ? null : a.fuera,
      asesoriasAgendadas: a.agendadas,
      conversionPorcentaje: pct(a.agendadas, a.conversaciones),
      recuperadas: a.recuperadas,
    };
  };
  const filas = [
    ...(conIa ? [fila('ia', ia)] : []),
    ...[...asesoras.values()].map(a => fila('asesora', a)).sort((x, y) => y.conversaciones - x.conversaciones || x.nombre.localeCompare(y.nombre)),
  ];

  const motivosLista: MotivoTraspasoIa[] = [...motivos.entries()]
    .map(([codigo, cantidad]) => ({
      codigo,
      etiqueta: ETIQUETAS_MOTIVO[codigo as keyof typeof ETIQUETAS_MOTIVO] ?? 'Otro motivo',
      cantidad,
      porcentaje: pct(cantidad, resumen.traspasadas),
    }))
    .sort((a, b) => b.cantidad - a.cantidad || a.etiqueta.localeCompare(b.etiqueta));

  return {
    linea: e.linea,
    desde: e.desde,
    hasta: e.hasta,
    resumen: {
      ...resumen,
      soloIa: conIa ? resumen.soloIa : null,
      porcentajeSoloIa: conIa ? pct(resumen.soloIa, resumen.conversaciones) : null,
      porcentajeAgendada: pct(resumen.asesoriaAgendada, resumen.conversaciones),
      esperaMin: e.esperaMin,
      conversacionesSinIa,
    },
    porDia: [...porDia.values()].map(cerrar),
    porSemana: [...porSemana.values()].sort((a, b) => a.clave.localeCompare(b.clave)).map(cerrar),
    porLinea: [...porLinea.values()].map(cerrar),
    motivos: motivosLista,
    filas,
    indicadores: INDICADORES_RENDIMIENTO_IA.map(i => ({ ...i })),
    notas,
  };
}
