import {
  DIAS_ESCALAMIENTO_DIARIO,
  HITOS_ALARMA_DIAS,
  HORAS_CHECK_OBLIGATORIO,
  type EstadoVencimiento,
  type TipoAvisoDocumental,
} from '../../comun/contratos';
import { diaBogota, diasEntre } from './reglas-documental';

/**
 * Motor de alarmas de vencimiento, sin base ni reloj: recibe el
 * estado de un vencimiento y el instante, y dice qué avisos tocan. El trabajo
 * programado (`trabajo-alarmas.ts`) los escribe con una unicidad en la base, así
 * que repetir una vuelta el mismo día no duplica nada.
 *
 * Reglas :
 * **Hitos**, D-7 y D-1: aviso a todos los responsables con el
 *   conteo regresivo.
 * **Últimos 15 días** (de al día del vencimiento, D-0 incluido): un aviso
 *   cada día con copia al siguiente nivel. Si el día es hito, el aviso es de
 *   clase `hito`; si no, `diario`. Un aviso por día como mucho.
 * **Alta tardía** (opción por defecto): un vencimiento registrado dentro
 *   de los 60 días sin ningún aviso previo recibe uno el primer día que se
 *   evalúa, para que no espere en silencio al siguiente hito. Igual si un hito
 *   ya pasado quedó sin aviso (servidor caído ese día): se avisa al día
 *   siguiente con la cuenta real.
 * - **Check a 48 h**: un aviso que pide check (`hito`, `diario`, `alta_tardia`)
 *   sin confirmación a las 48 h queda «sin atender» y escala al siguiente nivel
 *   (una vez por aviso).
 * - **Vencido**: pasada la fecha sin «resuelto», un incidente (una vez) con
 *   notificación a dirección.
 * - **Resuelto**: nada.
 *
 * Interpretación a confirmar con el negocio [VERIFICAR]: cada aviso pide su
 * propio check también en «en trámite» (la evidencia diaria de que alguien
 * sigue el trámite en los últimos 15 días).
 */

export const CLASES_CON_CHECK: ReadonlySet<TipoAvisoDocumental> = new Set(['hito', 'diario', 'alta_tardia']);

export interface AvisoPrevio {
  id: string;
  tipo: TipoAvisoDocumental;
  dia: string;
  /** ISO 8601. */
  emitidoEn: string;
  confirmadoEn: string | null;
  sinAtenderEn: string | null;
}

export interface EstadoParaAlarmas {
  fechaLimite: string;
  estado: EstadoVencimiento;
  avisos: AvisoPrevio[];
}

export type AccionAlarma =
  | { tipo: 'aviso'; clase: 'hito' | 'diario' | 'alta_tardia'; dia: string; diasRestantes: number; copiaSiguienteNivel: boolean }
  | { tipo: 'sin_atender'; avisoOrigenId: string; dia: string; diasRestantes: number }
  | { tipo: 'incidente'; dia: string; diasRestantes: number };

export function decidirAlarmas(vencimiento: EstadoParaAlarmas, ahora: Date): AccionAlarma[] {
  if (vencimiento.estado === 'resuelto') return [];
  const hoy = diaBogota(ahora);
  const diasRestantes = diasEntre(hoy, vencimiento.fechaLimite);
  const acciones: AccionAlarma[] = [];

  // Check a 48 h: cada aviso con check, sin confirmar y sin escalar.
  const limite = ahora.getTime() - HORAS_CHECK_OBLIGATORIO * 60 * 60 * 1000;
  for (const aviso of vencimiento.avisos) {
    if (!CLASES_CON_CHECK.has(aviso.tipo) || aviso.confirmadoEn !== null || aviso.sinAtenderEn !== null) continue;
    if (Date.parse(aviso.emitidoEn) <= limite) {
      acciones.push({ tipo: 'sin_atender', avisoOrigenId: aviso.id, dia: hoy, diasRestantes });
    }
  }

  if (diasRestantes < 0) {
    if (!vencimiento.avisos.some(aviso => aviso.tipo === 'incidente')) {
      acciones.push({ tipo: 'incidente', dia: hoy, diasRestantes });
    }
    return acciones;
  }

  const conCheck = vencimiento.avisos.filter(aviso => CLASES_CON_CHECK.has(aviso.tipo));
  if (conCheck.some(aviso => aviso.dia === hoy)) return acciones;

  const esHito = (HITOS_ALARMA_DIAS as readonly number[]).includes(diasRestantes);
  if (diasRestantes <= DIAS_ESCALAMIENTO_DIARIO) {
    acciones.push({ tipo: 'aviso', clase: esHito ? 'hito' : 'diario', dia: hoy, diasRestantes, copiaSiguienteNivel: true });
    return acciones;
  }
  if (esHito) {
    acciones.push({ tipo: 'aviso', clase: 'hito', dia: hoy, diasRestantes, copiaSiguienteNivel: false });
    return acciones;
  }
  // Entre hitos: si el último hito que ya pasó no tuvo aviso (alta tardía, o el
  // servidor estuvo caído ese día), se avisa hoy en vez de esperar al siguiente.
  const ultimoHitoPasado = [...HITOS_ALARMA_DIAS].filter(hito => hito > diasRestantes).sort((a, b) => a - b)[0];
  if (ultimoHitoPasado !== undefined) {
    const cubierto = conCheck.some(aviso => diasEntre(aviso.dia, vencimiento.fechaLimite) <= ultimoHitoPasado);
    if (!cubierto) {
      acciones.push({
        tipo: 'aviso',
        clase: conCheck.length === 0 ? 'alta_tardia' : 'hito',
        dia: hoy,
        diasRestantes,
        copiaSiguienteNivel: false,
      });
    }
  }
  return acciones;
}

/** El texto de un aviso, sin datos de clientes. Si la categoría es sensible o negocio, sin el título. */
export function textoAviso(
  datos: { tipo: TipoAvisoDocumental; diasRestantes: number; titulo: string; categoriaNombre: string; ocultarTitulo: boolean },
): string {
  const que = datos.ocultarTitulo ? `un documento de «${datos.categoriaNombre}»` : `«${datos.titulo}» (${datos.categoriaNombre})`;
  const cuando =
    datos.diasRestantes > 1
      ? `vence en ${datos.diasRestantes} días`
      : datos.diasRestantes === 1
        ? 'vence mañana'
        : datos.diasRestantes === 0
          ? 'vence hoy'
          : `venció hace ${-datos.diasRestantes} ${datos.diasRestantes === -1 ? 'día' : 'días'}`;
  switch (datos.tipo) {
    case 'sin_atender':
      return `[Documentos · sin atender] Nadie confirmó en 48 h el aviso de ${que}: ${cuando}. Confírmelo en el CRM, «Documentos y vencimientos».`;
    case 'incidente':
      return `[Documentos · incidente] ${que[0]!.toUpperCase()}${que.slice(1)} ${cuando} sin quedar resuelto. Revíselo en el CRM, «Documentos y vencimientos».`;
    default:
      return `[Documentos] ${que[0]!.toUpperCase()}${que.slice(1)} ${cuando}. Confirme «en trámite» o «resuelto» en el CRM, «Documentos y vencimientos».`;
  }
}
