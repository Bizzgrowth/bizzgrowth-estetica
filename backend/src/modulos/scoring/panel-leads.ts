import {
  NIVELES_PANEL,
  type AsesoraPanel,
  type CargaAsesoraPanel,
  type FilaPanelLeads,
  type GrupoSlaPanel,
  type ResumenTemperaturaPanel,
} from '../../comun/contratos';
import { diaBogota } from '../crm/conversaciones-derivadas';
import { porcentajeSla, slaDeLead, venceSlaEn, type EstadoSla, type NivelLead } from './motor-scoring';

/**
 * E-P3L ·: el panel de leads por temperatura, antigüedad
 * y estado de SLA, como funciones puras (sin base, sin red, con el reloj
 * como parámetro) para probar los bordes sin levantar nada.
 *
 * No calcula temperatura ni SLA: los toma del scoring. La temperatura es
 * `lead_scores.nivel` y el estado del SLA sale de
 * `slaDeLead()` / `estadoSla()` de `motor-scoring.ts` (50, 100 y
 * 150 % del tiempo de primera respuesta de la cuenta). Aquí solo se agrupa,
 * se cuenta y se ordena.
 */

/** Lo que el caso de uso lee de cada lead activo. */
export interface LeadParaPanel {
  id: string;
  nombre: string;
  canal: string;
  estado: string;
  /** `null` = todavía sin puntuar: entra como frío, como en el pipeline (nunca se esconde). */
  nivel: NivelLead | null;
  score: number | null;
  creadoEn: Date;
  primeraRespuestaEn: Date | null;
  /** La gestión registrada más reciente (llamada entrante o saliente). */
  ultimaGestionEn: Date | null;
  /** Última actividad de sus conversaciones de WhatsApp, en ms; `null` si no tiene. */
  ultimaActividadWhatsappMs: number | null;
  asesora: AsesoraPanel | null;
  esDemo: boolean;
}

/** «SLA vencido» junta lo vencido (≥ 100 %) y lo crítico (≥ 150 %): los dos ya incumplieron. */
export function grupoDe(sla: EstadoSla): GrupoSlaPanel {
  if (sla === 'vencido' || sla === 'critico') return 'vencido';
  return sla;
}

/**
 * Días de calendario del negocio entre dos instantes (0 = el mismo día).
 *
 * Por calendario y no por horas: un lead que entró a las 23:59 ya es «de
 * ayer» a las 00:01, y uno de las 00:00 sigue siendo «de hoy» a las 23:59.
 * zona del negocio no tiene horario de verano, así que contar días entre fechas es
 * exacto. Nunca negativo: un reloj adelantado no da días negativos.
 */
export function diasBogota(desdeMs: number, ahoraMs: number): number {
  const hasta = Date.parse(`${diaBogota(ahoraMs)}T00:00:00Z`);
  const desde = Date.parse(`${diaBogota(desdeMs)}T00:00:00Z`);
  return Math.max(0, Math.round((hasta - desde) / 86_400_000));
}

/** Lo más reciente de primera respuesta, última gestión y última actividad de WhatsApp; `null` si nada. */
export function ultimoContactoMs(lead: Pick<LeadParaPanel, 'primeraRespuestaEn' | 'ultimaGestionEn' | 'ultimaActividadWhatsappMs'>): number | null {
  const marcas = [
    lead.primeraRespuestaEn?.getTime() ?? null,
    lead.ultimaGestionEn?.getTime() ?? null,
    lead.ultimaActividadWhatsappMs,
  ].filter((valor): valor is number => typeof valor === 'number' && Number.isFinite(valor));
  return marcas.length === 0 ? null : Math.max(...marcas);
}

const redondear1 = (valor: number): number => Math.round(valor * 10) / 10;

/** Una fila del panel. `ahora` en ms; `slaMinutos` de `umbrales_scoring`. */
export function filaDe(lead: LeadParaPanel, slaMinutos: number, ahora: number): FilaPanelLeads {
  const sla = slaDeLead(lead.creadoEn, lead.primeraRespuestaEn, slaMinutos, ahora);
  const minutos = Math.max(0, (ahora - lead.creadoEn.getTime()) / 60_000);
  const porcentaje = porcentajeSla(lead.creadoEn, lead.primeraRespuestaEn, slaMinutos, ahora);
  const vence = venceSlaEn(lead.creadoEn, lead.primeraRespuestaEn, slaMinutos);
  const contacto = ultimoContactoMs(lead);
  return {
    leadId: lead.id,
    nombre: lead.nombre,
    canal: lead.canal,
    estado: lead.estado,
    nivel: lead.nivel ?? 'frio',
    score: lead.score ?? 0,
    sla,
    grupo: grupoDe(sla),
    porcentajeSla: porcentaje === null ? null : redondear1(porcentaje),
    slaVenceEn: vence === null ? null : vence.toISOString(),
    primeraRespuestaEn: lead.primeraRespuestaEn ? lead.primeraRespuestaEn.toISOString() : null,
    creadoEn: lead.creadoEn.toISOString(),
    minutosDesdeCreacion: Math.round(minutos),
    diasDesdeCreacion: diasBogota(lead.creadoEn.getTime(), ahora),
    ultimoContactoEn: contacto === null ? null : new Date(contacto).toISOString(),
    diasDesdeUltimoContacto: contacto === null ? null : diasBogota(contacto, ahora),
    asesora: lead.asesora,
    esDemo: lead.esDemo,
  };
}

const ORDEN_GRUPO: Record<GrupoSlaPanel, number> = { vencido: 0, por_vencer: 1, a_tiempo: 2 };
const ORDEN_NIVEL: Record<NivelLead, number> = { caliente: 0, tibio: 1, frio: 2 };

/**
 * Lo vencido primero; dentro de cada sección, caliente antes que tibio y
 * tibio antes que frío (trabajar primero lo más listo para
 * convertir); a igualdad, el que más SLA lleva consumido y luego el más
 * antiguo. El id desempata para que el orden no cambie entre recargas.
 */
export function compararFilas(a: FilaPanelLeads, b: FilaPanelLeads): number {
  return (
    ORDEN_GRUPO[a.grupo] - ORDEN_GRUPO[b.grupo] ||
    ORDEN_NIVEL[a.nivel] - ORDEN_NIVEL[b.nivel] ||
    (b.porcentajeSla ?? -1) - (a.porcentajeSla ?? -1) ||
    a.creadoEn.localeCompare(b.creadoEn) ||
    a.leadId.localeCompare(b.leadId)
  );
}

export interface PanelCalculado {
  items: FilaPanelLeads[];
  matriz: Record<NivelLead, Record<GrupoSlaPanel, number>>;
  porTemperatura: ResumenTemperaturaPanel[];
  carga: CargaAsesoraPanel[];
}

function matrizVacia(): Record<NivelLead, Record<GrupoSlaPanel, number>> {
  const celdas = (): Record<GrupoSlaPanel, number> => ({ vencido: 0, por_vencer: 0, a_tiempo: 0 });
  return { caliente: celdas(), tibio: celdas(), frio: celdas() };
}

/** Filas, conteos por celda, volumen y antigüedad por temperatura, y carga por asesora. */
export function armarPanel(leads: readonly LeadParaPanel[], slaMinutos: number, ahora: number): PanelCalculado {
  const items = leads.map(lead => filaDe(lead, slaMinutos, ahora)).sort(compararFilas);

  const matriz = matrizVacia();
  for (const fila of items) matriz[fila.nivel][fila.grupo] += 1;

  const porTemperatura: ResumenTemperaturaPanel[] = NIVELES_PANEL.map(nivel => {
    const delNivel = items.filter(fila => fila.nivel === nivel);
    const dias = delNivel.map(fila => fila.diasDesdeCreacion);
    return {
      nivel,
      total: delNivel.length,
      diasPromedio: dias.length === 0 ? null : redondear1(dias.reduce((suma, d) => suma + d, 0) / dias.length),
      diasMaximo: dias.length === 0 ? null : Math.max(...dias),
      sinContacto: delNivel.filter(fila => fila.ultimoContactoEn === null).length,
    };
  });

  const porAsesora = new Map<string, CargaAsesoraPanel>();
  for (const fila of items) {
    const clave = fila.asesora?.id ?? '';
    const carga = porAsesora.get(clave) ?? { asesora: fila.asesora, total: 0, vencidos: 0, porVencer: 0, calientes: 0 };
    carga.total += 1;
    if (fila.grupo === 'vencido') carga.vencidos += 1;
    if (fila.grupo === 'por_vencer') carga.porVencer += 1;
    if (fila.nivel === 'caliente') carga.calientes += 1;
    porAsesora.set(clave, carga);
  }
  // Primero quien más vencidos tiene: es a quien hay que quitarle carga.
  const carga = [...porAsesora.values()].sort(
    (a, b) =>
      b.vencidos - a.vencidos ||
      b.total - a.total ||
      (a.asesora?.nombre ?? '').localeCompare(b.asesora?.nombre ?? '', 'es'),
  );

  return { items, matriz, porTemperatura, carga };
}
