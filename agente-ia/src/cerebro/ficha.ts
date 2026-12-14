/*
 * ─── la ficha del cliente en el CRM ─────────────────────────────────────
 *
 * Lo que ella dice (nombres, apellidos, tipo y número de documento, edad, servicio, día y hora) ya no vive solo 24 h
 * en Redis: se guarda en el CRM con `PATCH /api/interno/agente/ficha`, campo por campo (origen: el turno y el mensaje), y
 * al empezar cada turno se lee con `GET /api/interno/agente/ficha` («lo que ya sé de ella» y lo que falta para apartar o
 * para pasar a una persona). El modelo recibe esa ficha en el ESTADO; el código:
 *  · une lo que ya traía la ficha (de otra conversación, del lead o del cliente del CRM) con lo de esta conversación,
 *    sin pisar lo que ella dijo aquí; lo que viene de antes se le muestra para CONFIRMAR, con el documento a medias
 *    («terminado en 4567»), y no se le vuelve a pedir desde cero;
 *  · escribe cada dato aceptado (también las correcciones, que reemplazan al anterior) y, si el CRM rechaza un campo
 *    (una edad que su servicio no permite, un documento imposible), le pasa al modelo el mensaje del CRM para explicárselo y lo quita de los datos;
 *  · usa el `faltan` del CRM (los «Datos para agendar» configurables) antes de apartar y de pasar a una persona.
 * Los datos de otra persona no pisan los de quien escribe (la ficha
 * del beneficiario queda pendiente del contrato). Sin el CRM, todo sigue como antes con Redis.
 *
 * Puro salvo las llamadas al CRM.
 */
import type { DatosValidados } from '../motor/validar-datos';
import type { EstadoCerebro } from './estado';

export interface PersonaFicha {
  tipo: 'lead' | 'cliente';
  id: string;
}
/** De quién es una ficha: quien escribe, o el beneficiario (la persona para quien es la cita). */
export type PersonaDeFicha = PersonaFicha | { tipo: 'beneficiario'; id: string };

/** `POST /api/interno/agente/beneficiarios`. */
export interface PeticionBeneficiario {
  solicitante: PersonaFicha;
  relacion: string;
  chatwootConversacionId: string;
}

/** Lo que el agente necesita del CRM para la ficha (las funciones de `CrmInterno`). */
export interface FuenteFichaCrm {
  fichaIa?(persona: PersonaDeFicha): Promise<unknown>;
  actualizarFichaIa?(peticion: unknown): Promise<unknown>;
  crearBeneficiario?(peticion: PeticionBeneficiario): Promise<unknown>;
}

/** El id del beneficiario que devolvió el CRM, o `null`. Pura. */
export function idDeBeneficiario(crudo: unknown): string | null {
  const id = (crudo as { id?: unknown } | null)?.id;
  return typeof id === 'string' && /^[0-9a-f-]{8,64}$/i.test(id) ? id : null;
}

/** La relación para el CRM: la que dijo el modelo o «otra persona». Pura. */
export function relacionParaElCrm(relacion: string | null | undefined): string {
  const r = (relacion ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return r.length >= 2 ? r : 'otra persona';
}

export interface CampoFicha {
  valor: string;
  fuente: string;
}
export interface FaltanteFichaCrm {
  campo: string;
  motivo: 'falta' | 'no_cumple';
  mensaje: string | null;
}
export interface FichaLeida {
  campos: Record<string, CampoFicha>;
  faltan: { apartar: FaltanteFichaCrm[]; traspaso: FaltanteFichaCrm[] } | null;
  rechazados: { campo: string; mensaje: string }[];
  /**
   * R14: las reservas vivas de quien escribe, de cualquier conversación (`FichaIa.reservas`), por inicio. `undefined`:
   * el CRM no las manda (anterior a R14) y nada cambia.
   */
  reservas?: ReservaVivaLeida[];
}

export interface ReservaVivaLeida {
  id: string;
  inicio: string;
  estado: 'apartada' | 'confirmada';
  servicio: string | null;
}

/** Las reservas vivas que mandó el CRM, validadas (lo que no tiene la forma se descarta). Pura. */
function leerReservas(v: unknown): ReservaVivaLeida[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v
    .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
    .filter((x) => typeof x['id'] === 'string' && /^[0-9a-f-]{8,64}$/i.test(x['id']) && typeof x['inicio'] === 'string' && !Number.isNaN(Date.parse(x['inicio'])) && (x['estado'] === 'apartada' || x['estado'] === 'confirmada'))
    .map((x) => ({ id: String(x['id']), inicio: String(x['inicio']), estado: x['estado'] as 'apartada' | 'confirmada', servicio: typeof x['servicio'] === 'string' && x['servicio'].trim() ? x['servicio'].trim().slice(0, 120) : null }));
}

/**
 * R14 (batería de regresión, caso «memoria»): la reserva del ESTADO sale del CRM, que la guarda por persona, no de
 * lo que recuerda esta conversación. Antes, si ella volvía por otra conversación (mismo teléfono), el ESTADO no tenía cupo
 * y el agente le decía «no aparece ningún cupo apartado a tu nombre» y le ofrecía apartar otro (duplicado). Ahora:
 *  · la reserva que recuerda la conversación y sigue viva en el CRM se queda (si ya está confirmada, la cita también);
 *  · la que recuerda y ya no está viva (liberada, caducada, rechazada, pasada o cambiada desde otra conversación) se quita;
 *  · sin reserva en la conversación, se toma la primera viva de ella en el CRM, con su servicio (el del catálogo con
 *    que se apartó, que ella eligió). Así, apartar otro horario libera ese (apartar_horario ya lo hace) y nunca duplica.
 * No se toca con una cita para otra persona (sus reservas son del beneficiario) ni si el CRM no mandó la lista. Muta el
 * estado; devuelve si cambió. Pura salvo eso.
 */
export function reservaDelCrm(estado: EstadoCerebro, ficha: FichaLeida | null): boolean {
  const vivas = ficha?.reservas;
  if (!vivas || estado.paraOtraPersona) return false;
  const actual = estado.reserva;
  if (actual) {
    const sigue = vivas.find((r) => r.id === actual.id);
    if (sigue) {
      if (sigue.estado === 'confirmada' && !estado.confirmada) {
        estado.confirmada = true;
        return true;
      }
      return false;
    }
    estado.reserva = null;
    estado.resumen = null;
    estado.confirmada = false;
    estado.entregadaAAsesora = false;
  }
  const otra = vivas[0];
  if (otra) {
    estado.reserva = { id: otra.id, inicio: otra.inicio };
    estado.confirmada = otra.estado === 'confirmada';
    if (otra.servicio && !estado.servicio) {
      estado.servicio = otra.servicio;
      estado.servicioCatalogo = otra.servicio;
      estado.servicioElegido = otra.servicio;
    }
  }
  return true;
}

const faltantes = (v: unknown): FaltanteFichaCrm[] =>
  Array.isArray(v)
    ? v
        .filter((x): x is Record<string, unknown> => Boolean(x) && typeof (x as { campo?: unknown }).campo === 'string')
        .map((x) => ({ campo: String(x['campo']).slice(0, 60), motivo: x['motivo'] === 'no_cumple' ? 'no_cumple' : 'falta', mensaje: typeof x['mensaje'] === 'string' ? x['mensaje'].slice(0, 300) : null }))
    : [];

/** La ficha que devolvió el CRM (GET o PATCH), validada; `null` si no tiene la forma. Pura. */
export function leerFicha(crudo: unknown): FichaLeida | null {
  const o = crudo as { campos?: unknown; faltan?: unknown; rechazados?: unknown } | null;
  if (!o || typeof o !== 'object' || !o.campos || typeof o.campos !== 'object' || Array.isArray(o.campos)) return null;
  const campos: Record<string, CampoFicha> = {};
  for (const [k, v] of Object.entries(o.campos as Record<string, unknown>)) {
    const c = v as { valor?: unknown; fuente?: unknown } | null;
    if (c && typeof c.valor === 'string' && c.valor.trim()) campos[k.slice(0, 60)] = { valor: c.valor.trim().slice(0, 200), fuente: typeof c.fuente === 'string' ? c.fuente : 'crm' };
  }
  const f = o.faltan as { apartar?: unknown; traspaso?: unknown } | null | undefined;
  const rechazados = Array.isArray(o.rechazados)
    ? o.rechazados.filter((x): x is { campo: string; mensaje: string } => Boolean(x) && typeof (x as { campo?: unknown }).campo === 'string' && typeof (x as { mensaje?: unknown }).mensaje === 'string').map((x) => ({ campo: x.campo.slice(0, 60), mensaje: x.mensaje.slice(0, 300) }))
    : [];
  const reservas = leerReservas((o as { reservas?: unknown }).reservas);
  return { campos, faltan: f && typeof f === 'object' ? { apartar: faltantes(f.apartar), traspaso: faltantes(f.traspaso) } : null, rechazados, ...(reservas ? { reservas } : {}) };
}

/** «terminado en 4567» (nunca el número completo). Pura. */
export function documentoAMedias(numero: string): string {
  const cifras = numero.replace(/[^A-Za-z0-9]/g, '');
  return cifras.length >= 4 ? `terminado en ${cifras.slice(-4)}` : 'registrado';
}

/** Los campos de la ficha que ella ya dio antes y que esta conversación no tiene: nombre, apellido, documento y edad. */
export interface DeAntes {
  nombres?: string;
  apellidos?: string;
  tipoDocumento?: string;
  documento?: string;
  edad?: number;
  /**
   * los de arriba que registró el equipo (fuente `crm` o `equipo`: una asesora los llenó en la ficha
   * del panel de Chatwoot o en el CRM, o vienen de su ficha de cliente). No se le piden ni se le hacen confirmar.
   */
  delEquipo?: CampoDeAntes[];
  /** el servicio de interés que registró el equipo (el nombre del catálogo), si esta conversación no tiene uno. */
  servicio?: string;
  /** lo que el CRM dice que aún falta para apartar (sus claves), para decirle al modelo que pida solo eso. */
  faltan?: string[];
}
export type CampoDeAntes = 'nombres' | 'apellidos' | 'tipoDocumento' | 'documento' | 'edad' | 'servicio';

/**
 * las fuentes de la ficha que son del equipo del negocio, no de lo que ella le dijo al agente. En el CRM, `crm` es lo
 * que sale de las columnas del lead o del cliente cuando la ficha del agente no lo tiene (lo escribió una asesora, «Llenar
 * con IA», una carga o su ficha de cliente; lo que ella le dice al agente se guarda con fuente `cliente`), y `equipo`, lo
 * que escribió el equipo en la ficha del agente.
 */
export const FUENTES_DEL_EQUIPO: ReadonlySet<string> = new Set(['crm', 'equipo']);
export const esDelEquipo = (c: CampoFicha | undefined): boolean => Boolean(c && FUENTES_DEL_EQUIPO.has(c.fuente));

/**
 * el servicio de interés que registró el equipo en su ficha (el nombre exacto del catálogo que manda el CRM), o
 * `null`. Solo el del equipo: el que ella dijo en otra conversación lo vuelve a elegir con el catálogo. Pura.
 */
export function servicioDelEquipo(ficha: FichaLeida | null): string | null {
  const c = ficha?.campos['servicioInteres'];
  return c && esDelEquipo(c) && c.valor.trim() ? c.valor.trim().slice(0, 120) : null;
}

/** Cómo se nombra al modelo cada campo que el CRM dice que falta (sin valores). */
const NOMBRE_FALTANTE: Readonly<Record<string, string>> = {
  nombres: 'nombre',
  apellidos: 'apellidos',
  tipoDocumento: 'tipo de documento',
  numeroDocumento: 'número de documento',
  edad: 'edad',
  servicioInteres: 'servicio de interés',
};

/**
 * Une la ficha del CRM con los datos de esta conversación: solo llena lo que falta (lo que ella dijo aquí manda) y devuelve
 * lo que vino de antes, para confirmarlo. Pura.
 */
export function unirFicha(datos: DatosValidados | null, ficha: FichaLeida | null): { datos: DatosValidados | null; deAntes: DeAntes } {
  if (!ficha) return { datos, deAntes: {} };
  const c = ficha.campos;
  const deAntes: DeAntes = {};
  const base: DatosValidados = datos ?? { nombres: null, apellidos: null, tipoDocumento: null, numeroDocumento: null, edad: null, fechaNacimiento: null, datosDe: 'ella', eleccion: null, servicio: null, correccion: false, ambiguo: false, partes: [], rechazados: [] };
  const unidos: DatosValidados = { ...base };
  // qué de lo que se trae de la ficha registró el equipo (no se le pide ni se le hace confirmar).
  const delEquipo: CampoDeAntes[] = [];
  const delEq = (campo: string, como: CampoDeAntes) => {
    if (esDelEquipo(c[campo])) delEquipo.push(como);
  };
  if (!unidos.nombres && c['nombres']) {
    unidos.nombres = deAntes.nombres = c['nombres'].valor;
    delEq('nombres', 'nombres');
  }
  if (!unidos.apellidos && c['apellidos']) {
    unidos.apellidos = deAntes.apellidos = c['apellidos'].valor;
    delEq('apellidos', 'apellidos');
  }
  const tipos = ['CC', 'CE', 'PA', 'PPT', 'TI', 'RC'];
  if (!unidos.tipoDocumento && c['tipoDocumento'] && tipos.includes(c['tipoDocumento'].valor.toUpperCase())) {
    unidos.tipoDocumento = (deAntes.tipoDocumento = c['tipoDocumento'].valor.toUpperCase()) as DatosValidados['tipoDocumento'];
    delEq('tipoDocumento', 'tipoDocumento');
  }
  if (!unidos.numeroDocumento && c['numeroDocumento']) {
    unidos.numeroDocumento = deAntes.documento = c['numeroDocumento'].valor;
    delEq('numeroDocumento', 'documento');
  }
  const edad = c['edad'] ? Number(c['edad'].valor) : NaN;
  if (unidos.edad === null && Number.isInteger(edad) && edad > 0 && edad < 120) {
    unidos.edad = deAntes.edad = edad;
    delEq('edad', 'edad');
  }
  const servicio = servicioDelEquipo(ficha);
  if (servicio) {
    deAntes.servicio = servicio;
    delEquipo.push('servicio');
  }
  if (delEquipo.length) {
    deAntes.delEquipo = delEquipo;
    deAntes.faltan = (ficha.faltan?.apartar ?? []).map((f) => f.campo).filter((campo) => campo in NOMBRE_FALTANTE);
  }
  if (!Object.keys(deAntes).length) return { datos, deAntes };
  if (Object.keys(deAntes).every((k) => k === 'servicio' || k === 'delEquipo' || k === 'faltan')) return { datos, deAntes };
  const partes = new Set(unidos.partes);
  if (unidos.nombres && unidos.apellidos) partes.add('nombre');
  if (unidos.tipoDocumento && unidos.numeroDocumento) partes.add('documento');
  unidos.partes = [...partes];
  return { datos: unidos, deAntes };
}

/**
 * La línea del ESTADO con lo que ya se sabía de antes (sin el documento completo). Pura.
 *
 * («que la IA sepa qué datos ya tiene y no los vuelva a pedir»): lo que registró el equipo (una asesora en
 * la ficha del panel de Chatwoot o en el CRM) va en su propia línea: ya está en su ficha, no se le pide ni se le hace
 * confirmar, y se pide solo lo que falta. Lo que ella dio en otra conversación sigue igual: se le confirma.
 */
export function lineaDeAntes(d: DeAntes): string | null {
  const equipo = new Set(d.delEquipo ?? []);
  const nombre = (deEquipo: boolean) => {
    const n = [equipo.has('nombres') === deEquipo ? d.nombres : undefined, equipo.has('apellidos') === deEquipo ? d.apellidos : undefined].filter(Boolean);
    return n.length ? `nombre ${n.join(' ')}` : null;
  };
  const partes = (deEquipo: boolean) =>
    [
      nombre(deEquipo),
      d.documento && equipo.has('documento') === deEquipo ? `documento ${d.tipoDocumento ?? ''} ${documentoAMedias(d.documento)}`.replace(/\s+/g, ' ') : null,
      d.edad !== undefined && equipo.has('edad') === deEquipo ? `edad ${d.edad}` : null,
      deEquipo && d.servicio ? `servicio de interés ${d.servicio}` : null,
    ].filter(Boolean);
  const lineas: string[] = [];
  const delEquipo = partes(true);
  if (delEquipo.length) {
    const faltan = [...new Set((d.faltan ?? []).map((c) => NOMBRE_FALTANTE[c]).filter(Boolean))];
    const pide = faltan.length ? `pide solo lo que falta: ${faltan.join(', ')}` : 'pide solo lo que falte';
    lineas.push(`ya están en su ficha (los registró el equipo del negocio): ${delEquipo.join(' · ')}. No se los vuelvas a pedir ni le pidas confirmarlos; ${pide}. Si ella dice algo distinto, actualízalo`);
  }
  const deAntes = partes(false);
  if (deAntes.length) lineas.push(`ya la conocemos (de antes, confírmaselo sin repetir el documento completo y actualiza lo que haya cambiado): ${deAntes.join(' · ')}`);
  return lineas.length ? lineas.join('\n') : null;
}

/** Los campos de la ficha (nombres del contrato) que corresponden a los datos aceptados en este turno. Pura. */
export function camposDeLaFicha(datos: DatosValidados, aceptados: readonly string[]): { campo: string; valor: string }[] {
  const salida: { campo: string; valor: string }[] = [];
  for (const k of aceptados) {
    const v = (datos as unknown as Record<string, unknown>)[k];
    if (v === null || v === undefined || v === '') continue;
    // también la fecha de nacimiento (antes se validaba y no llegaba a la ficha ni al lead).
    if (['nombres', 'apellidos', 'tipoDocumento', 'numeroDocumento', 'edad', 'fechaNacimiento'].includes(k)) salida.push({ campo: k, valor: String(v) });
  }
  return salida;
}
