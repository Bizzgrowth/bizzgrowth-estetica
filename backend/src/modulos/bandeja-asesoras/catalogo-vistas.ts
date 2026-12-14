import {
  ETIQUETAS_AGENDA_IA,
  IA_POR_DEFECTO,
  NOMBRE_VISTA_MAX,
  ORDEN_BANDEJA_POR_DEFECTO,
  etiquetaDeVistaPropia,
  type EntradaBandeja,
  type ModoCarpetasBandeja,
  type OrdenBandeja,
  type TipoVistaBandeja,
  type VistaBandeja,
} from '../../comun/contratos';
import { ETIQUETA_DE_NIVEL } from '../crm/etiquetas-temperatura';
import { interruptorDelPanelEncendido, modoDelInterruptor, parametroNegocio } from '../interruptores/estado';
import { ETIQUETA_CITA_AGENDADA } from '../meta-capi/reglas-meta-capi';
import { accionesEncendidas } from '../pipeline-asesoras/acciones-etapa';
import { ETIQUETAS_TRASPASO, ETIQUETA_SIN_RESPUESTA } from '../vigilancia-traspasos/regla-traspasos';

/**
 * (lista única filas 23, 24 y 27): el catálogo de las listas de la bandeja de las asesoras. Aquí se
 * define QUÉ filtra cada una (las condiciones de Chatwoot); el negocio, en el CRM, elige cuáles se ven, su nombre, su
 * explicación, su orden y los minutos de «Sin responder» (`casos-bandeja.ts`). Reemplaza la lista fija de
 * (`chatwoot-botones/atajos-bandeja.ts`, que ahora la lee de aquí) y es la fuente de las carpetas que el script de
 * Chatwoot crea para cada persona con su propia sesión (`frontend-crm/public/chatwoot/botones-ia.js`, sección 10).
 *
 * Las condiciones van con el formato que guarda el panel de Chatwoot v4.17.1 en una carpeta (`custom_filters.query`,
 * el mismo de `ops/compose/prod/chatwoot/vistas-guardadas.json`): la última sin `query_operator`
 * (`filter_service.rb`, validate_query_operator). Etiquetas con `equal_to` / `not_equal_to` = EXISTS / NOT EXISTS en
 * taggings (`tag_filter_query`, leído en el contenedor de producción); sin asignar =
 * `assignee_id is_not_present`. No hay condición por «minutos esperando» (no existe `waiting_since` en
 * `lib/filters/filter_keys.yml`): «Sin responder» no es carpeta, la cuenta el script con la lista ordenada por
 * `waiting_since_asc` (ConversationFinder::SORT_OPTIONS).
 */

/** Una condición de una carpeta de Chatwoot (`query.payload[]`). */
export interface CondicionChatwoot {
  attribute_key: string;
  filter_operator: string;
  values: string[];
  query_operator?: 'and';
}

interface DefinicionVista {
  clave: string;
  tipo: TipoVistaBandeja;
  nombre: string;
  ayuda: string;
  queFiltra: string;
  visible: boolean;
  etiqueta?: string;
  minutos?: number;
  /** Las condiciones de la carpeta (tipo `carpeta`; las de `etiqueta` las arma `condicionesDeEtiqueta`). */
  condiciones?: () => CondicionChatwoot[];
  /** Etiquetas que tienen que existir en la cuenta para que la lista tenga sentido. */
  requiere?: string[];
  temperatura?: boolean;
  /** Lista de una etapa del pipeline: solo se enseña con las acciones de etapa encendidas (`CRM_PIPELINE_ACCIONES`). */
  etapa?: boolean;
}

/** Abiertas (las llevan personas) y pendientes (las lleva la IA): lo que sigue vivo. */
const VIVAS = ['open', 'pending'];

/** Las condiciones de una lista de una etiqueta (la carpeta): esa etiqueta, abiertas o con la IA. */
export function condicionesDeEtiqueta(etiqueta: string): CondicionChatwoot[] {
  return [
    { attribute_key: 'labels', filter_operator: 'equal_to', values: [etiqueta], query_operator: 'and' },
    { attribute_key: 'status', filter_operator: 'equal_to', values: VIVAS },
  ];
}

export const MINUTOS_SIN_RESPONDER_POR_DEFECTO = 10;
const PIDE_PERSONA = 'pide-humano';
/**
 * La etiqueta que pone la IA al pasar un comprobante de pago a una persona: la del servicio «Comprobante de pago»
 * del módulo de IA por defecto. Si el negocio la cambia allí, esta lista hay que cambiarla también.
 */
export const ETIQUETA_PAGO_POR_VALIDAR = IA_POR_DEFECTO.elementos.servicio.find((p) => p.clave === 'comprobante-pago')?.datos.etiqueta ?? '';
if (!ETIQUETA_PAGO_POR_VALIDAR) throw new Error('catalogo-vistas: el servicio «Comprobante de pago» ya no tiene etiqueta');
// Si la IA deja de poner `pide-humano` al pasar a una persona, la lista se quedaría vacía: que lo diga la prueba.
if (!ETIQUETAS_TRASPASO.has(PIDE_PERSONA)) throw new Error(`catalogo-vistas: «${PIDE_PERSONA}» ya no es una etiqueta de traspaso`);

/** Las del CRM, en el orden propuesto (lo más urgente primero). */
const BASE: readonly DefinicionVista[] = [
  {
    clave: 'sin-responder',
    tipo: 'espera',
    nombre: 'Sin responder',
    ayuda: 'El cliente escribió y nadie le ha contestado hace más de los minutos elegidos. Al tocarlo se ven solo esas, primero la que más espera.',
    queFiltra: 'Conversaciones abiertas (las atienden personas) cuyo último mensaje es del cliente y lleva más de esos minutos sin respuesta.',
    visible: true,
    minutos: MINUTOS_SIN_RESPONDER_POR_DEFECTO,
  },
  {
    clave: 'pendientes-gestion',
    tipo: 'carpeta',
    nombre: 'Pendientes de gestión',
    ayuda: 'Abiertas que ninguna asesora ha tomado todavía.',
    queFiltra: 'Conversaciones abiertas sin asesora asignada.',
    visible: true,
    condiciones: () => [
      { attribute_key: 'status', filter_operator: 'equal_to', values: ['open'], query_operator: 'and' },
      { attribute_key: 'assignee_id', filter_operator: 'is_not_present', values: [] },
    ],
  },
  {
    clave: 'pagos-por-validar',
    tipo: 'etiqueta',
    nombre: 'Pagos por validar',
    ayuda: 'El cliente mandó un comprobante de pago y falta que una persona lo revise. Al validarlo, quita la etiqueta.',
    queFiltra: `Etiqueta «${ETIQUETA_PAGO_POR_VALIDAR}», que pone la IA al pasar un comprobante a una persona, abiertas o con la IA.`,
    visible: true,
    etiqueta: ETIQUETA_PAGO_POR_VALIDAR,
  },
  {
    clave: 'agendo-ia',
    tipo: 'etiqueta',
    nombre: 'Agendó con la IA',
    ayuda: 'La IA confirmó la asesoría y tiene los datos: la asesora debe darle seguimiento. Sale aunque la conversación siga con la IA.',
    queFiltra: 'Etiqueta «agendar-asesoria», que pone la IA con la cita confirmada.',
    visible: true,
    etiqueta: ETIQUETAS_AGENDA_IA.agendada,
  },
  {
    clave: 'agendo-asesora',
    tipo: 'etiqueta',
    nombre: 'Agendó una asesora',
    ayuda: 'Una asesora dejó la cita agendada. Sale aunque la conversación siga con la IA.',
    queFiltra: 'Etiqueta «cita-agendada», que pone la asesora al agendar.',
    visible: true,
    etiqueta: ETIQUETA_CITA_AGENDADA,
  },
  {
    clave: 'calientes-sin-agendar',
    tipo: 'carpeta',
    nombre: 'Calientes sin agendar',
    ayuda: 'Las más cerca de agendar que todavía no tienen cita. Son las primeras a las que conviene escribir.',
    queFiltra: 'Etiqueta «caliente», sin «agendar-asesoria» ni «cita-agendada», abiertas o con la IA.',
    visible: true,
    temperatura: true,
    requiere: [ETIQUETA_DE_NIVEL.caliente],
    condiciones: () => [
      { attribute_key: 'labels', filter_operator: 'equal_to', values: [ETIQUETA_DE_NIVEL.caliente], query_operator: 'and' },
      { attribute_key: 'labels', filter_operator: 'not_equal_to', values: [ETIQUETAS_AGENDA_IA.agendada, ETIQUETA_CITA_AGENDADA], query_operator: 'and' },
      { attribute_key: 'status', filter_operator: 'equal_to', values: VIVAS },
    ],
  },
  {
    clave: 'caliente',
    tipo: 'etiqueta',
    nombre: 'Calientes',
    ayuda: 'Las más cerca de agendar, según la temperatura del CRM.',
    queFiltra: 'Etiqueta «caliente» (temperatura del CRM o puesta a mano).',
    visible: true,
    etiqueta: ETIQUETA_DE_NIVEL.caliente,
    temperatura: true,
  },
  {
    clave: 'agenda-asesora',
    tipo: 'etiqueta',
    nombre: 'Agenda una asesora',
    ayuda: 'La IA no pudo cerrar la cita: la tiene que agendar una asesora.',
    queFiltra: 'Etiqueta «agenda-asesora», que pone la IA cuando no pudo cerrar la cita.',
    visible: true,
    etiqueta: ETIQUETAS_AGENDA_IA.asesora,
  },
  {
    clave: 'pide-persona',
    tipo: 'etiqueta',
    nombre: 'Pide una persona',
    ayuda: 'El cliente pidió hablar con una persona.',
    queFiltra: 'Etiqueta «pide-humano», que pone la IA al pasar la conversación.',
    visible: true,
    etiqueta: PIDE_PERSONA,
  },
  {
    clave: 'ia-agendando',
    tipo: 'etiqueta',
    nombre: 'La IA está agendando',
    ayuda: 'La IA está buscando fecha con el cliente: están cerca de agendar. No hace falta tomarlas.',
    queFiltra: 'Etiqueta «ia-agendando», que pone la IA mientras agenda.',
    visible: false,
    etiqueta: ETIQUETAS_AGENDA_IA.agendando,
  },
  {
    clave: 'aviso-sin-respuesta',
    tipo: 'etiqueta',
    nombre: 'Aviso a supervisión',
    ayuda: 'La IA pasó la conversación a una persona y nadie le respondió a tiempo.',
    queFiltra: 'Etiqueta «sin-respuesta», que pone y quita el CRM cuando vence el plazo tras un traspaso de la IA.',
    visible: false,
    etiqueta: ETIQUETA_SIN_RESPUESTA,
  },
  {
    clave: 'abiertas',
    tipo: 'carpeta',
    nombre: 'Abiertas',
    ayuda: 'Solo las abiertas. Úsalo en «Todos» o junto con una etapa.',
    queFiltra: 'Conversaciones abiertas (las atienden personas).',
    visible: true,
    condiciones: () => [{ attribute_key: 'status', filter_operator: 'equal_to', values: ['open'] }],
  },
  {
    clave: 'resueltas',
    tipo: 'carpeta',
    nombre: 'Resueltas',
    ayuda: 'Solo las resueltas. Úsalo en «Todos» o junto con una etapa.',
    queFiltra: 'Conversaciones resueltas.',
    visible: true,
    condiciones: () => [{ attribute_key: 'status', filter_operator: 'equal_to', values: ['resolved'] }],
  },
  {
    clave: 'tibio',
    tipo: 'etiqueta',
    nombre: 'Tibios',
    ayuda: 'Interesadas que todavía no están listas para agendar.',
    queFiltra: 'Etiqueta «tibio» (temperatura del CRM o puesta a mano).',
    visible: true,
    etiqueta: ETIQUETA_DE_NIVEL.tibio,
    temperatura: true,
  },
  {
    clave: 'frio',
    tipo: 'etiqueta',
    nombre: 'Fríos',
    ayuda: 'Poco interés por ahora.',
    queFiltra: 'Etiqueta «frio» (temperatura del CRM o puesta a mano).',
    visible: true,
    etiqueta: ETIQUETA_DE_NIVEL.frio,
    temperatura: true,
  },
];

const POR_CLAVE: ReadonlyMap<string, DefinicionVista> = new Map(BASE.map((d) => [d.clave, d]));
export const CLAVES_BASE: readonly string[] = BASE.map((d) => d.clave);

/**
 * Una etapa del pipeline con la acción «Poner etiqueta en la conversación de Chatwoot» activa: de ella sale una lista
 * «Etapa: …». La etiqueta se queda en la conversación cuando la tarjeta pasa a otra etapa, así que la lista excluye las
 * etiquetas de las etapas que van DESPUÉS en el mismo pipeline (`otras`): se ve en la última etapa con etiqueta a la que
 * llegó. Si la tarjeta vuelve atrás, sigue saliendo en la más avanzada (hasta que alguien quite esa etiqueta).
 */
export interface EtapaConEtiqueta {
  etapaId: string;
  etapa: string;
  pipeline: string;
  etiqueta: string;
  otras: string[];
}

/** La clave de la lista de una etapa (cabe en el formato de las claves del CRM). Pura. */
export function claveDeEtapa(etapaId: string): string {
  return `etapa-${etapaId.toLowerCase().replace(/[^a-f0-9]/g, '').slice(0, 32)}`;
}

/**
 * Las acciones de etiqueta de cada etapa (filas de la base, en el orden de las etapas de cada pipeline) → una lista por
 * etapa, con la primera etiqueta de la etapa. Pura.
 */
export function etapasConEtiqueta(filas: readonly { pipeline_id: string; pipeline: string; etapa_id: string; etapa: string; etiqueta: string }[]): EtapaConEtiqueta[] {
  const porEtapa = new Map<string, EtapaConEtiqueta & { pipelineId: string }>();
  for (const f of filas) {
    if (!f.etiqueta || porEtapa.has(f.etapa_id)) continue;
    porEtapa.set(f.etapa_id, { etapaId: f.etapa_id, etapa: f.etapa, pipeline: f.pipeline, etiqueta: f.etiqueta, otras: [], pipelineId: f.pipeline_id });
  }
  const etapas = [...porEtapa.values()];
  return etapas.map(({ pipelineId, ...e }, i) => ({
    ...e,
    otras: [...new Set(etapas.slice(i + 1).filter((x) => x.pipelineId === pipelineId && x.etiqueta !== e.etiqueta).map((x) => x.etiqueta))],
  }));
}

function definicionDeEtapa(e: EtapaConEtiqueta): DefinicionVista {
  return {
    clave: claveDeEtapa(e.etapaId),
    tipo: 'carpeta',
    nombre: `Etapa: ${e.etapa}`.slice(0, NOMBRE_VISTA_MAX),
    ayuda: `Las que están en la etapa «${e.etapa}» del pipeline «${e.pipeline}». Puedes sumarle «Abiertas» o «Resueltas».`.slice(0, 200),
    queFiltra: `Etiqueta «${e.etiqueta}», que pone el CRM al entrar a la etapa «${e.etapa}» del pipeline «${e.pipeline}»${
      e.otras.length ? `, sin las de las etapas siguientes de ese pipeline (${e.otras.map((o) => `«${o}»`).join(', ')})` : ''
    }. En cualquier estado.`,
    visible: false,
    condiciones: () => [
      { attribute_key: 'labels', filter_operator: 'equal_to', values: [e.etiqueta], ...(e.otras.length ? { query_operator: 'and' as const } : {}) },
      ...(e.otras.length ? [{ attribute_key: 'labels', filter_operator: 'not_equal_to', values: [...e.otras] }] : []),
    ],
    requiere: [e.etiqueta],
    etapa: true,
  };
}

/** El catálogo con las listas de las etapas: las del CRM y, detrás, una por etapa con etiqueta. */
function catalogo(etapas: readonly EtapaConEtiqueta[]): { base: readonly DefinicionVista[]; porClave: ReadonlyMap<string, DefinicionVista> } {
  if (!etapas.length) return { base: BASE, porClave: POR_CLAVE };
  const base = [...BASE, ...etapas.map(definicionDeEtapa).filter((d) => !POR_CLAVE.has(d.clave))];
  return { base, porClave: new Map(base.map((d) => [d.clave, d])) };
}

/** Lo que guarda la tabla `bandeja_asesoras` (123), versionado. */
export interface AjustesGuardados {
  version: 1;
  vistas: { clave: string; nombre: string; ayuda: string; visible: boolean; minutos?: number | null }[];
  orden: OrdenBandeja;
  fichaAbierta: boolean;
}

export interface AjustesBandeja {
  vistas: VistaBandeja[];
  orden: OrdenBandeja;
  fichaAbierta: boolean;
}

function vistaBase(d: DefinicionVista): VistaBandeja {
  return {
    clave: d.clave,
    tipo: d.tipo,
    nombre: d.nombre,
    ayuda: d.ayuda,
    visible: d.visible,
    minutos: d.tipo === 'espera' ? (d.minutos ?? MINUTOS_SIN_RESPONDER_POR_DEFECTO) : null,
    etiqueta: d.etiqueta ?? null,
    queFiltra: d.queFiltra,
    propuesta: { nombre: d.nombre, ayuda: d.ayuda, minutos: d.tipo === 'espera' ? (d.minutos ?? MINUTOS_SIN_RESPONDER_POR_DEFECTO) : null },
    requiereTemperatura: d.temperatura === true,
  };
}

function vistaPropia(clave: string, etiqueta: string, nombre: string, ayuda: string, visible: boolean): VistaBandeja {
  return {
    clave,
    tipo: 'etiqueta',
    nombre,
    ayuda,
    visible,
    minutos: null,
    etiqueta,
    queFiltra: `Etiqueta «${etiqueta}», abiertas o con la IA (lista añadida por el negocio).`,
    propuesta: null,
    requiereTemperatura: false,
  };
}

/** Lo propuesto por el CRM (sin nada guardado). */
export function ajustesPorDefecto(etapas: readonly EtapaConEtiqueta[] = []): AjustesBandeja {
  return { vistas: catalogo(etapas).base.map(vistaBase), orden: ORDEN_BANDEJA_POR_DEFECTO, fichaAbierta: true };
}

/**
 * Lo guardado sobre el catálogo de hoy: en el orden guardado; una del CRM que se retiró del código se cae; una nueva
 * del CRM que no estaba al guardar va al final con lo propuesto (así una lista nueva aparece sin que nadie la active a
 * mano solo si su propuesta es visible).
 */
export function resolverAjustes(guardado: unknown, etapas: readonly EtapaConEtiqueta[] = []): AjustesBandeja {
  const base = ajustesPorDefecto(etapas);
  const porClave = catalogo(etapas).porClave;
  if (!guardado || typeof guardado !== 'object') return base;
  const g = guardado as Partial<AjustesGuardados>;
  const vistas: VistaBandeja[] = [];
  const vistos = new Set<string>();
  for (const v of Array.isArray(g.vistas) ? g.vistas : []) {
    if (!v || typeof v.clave !== 'string' || vistos.has(v.clave)) continue;
    const nombre = typeof v.nombre === 'string' && v.nombre.trim() ? v.nombre.trim() : null;
    const ayuda = typeof v.ayuda === 'string' ? v.ayuda : null;
    const d = porClave.get(v.clave);
    if (d) {
      const b = vistaBase(d);
      vistas.push({
        ...b,
        nombre: nombre ?? b.nombre,
        ayuda: ayuda ?? b.ayuda,
        visible: typeof v.visible === 'boolean' ? v.visible : b.visible,
        minutos: b.tipo === 'espera' && Number.isInteger(v.minutos) ? (v.minutos as number) : b.minutos,
      });
      vistos.add(v.clave);
      continue;
    }
    const etiqueta = etiquetaDeVistaPropia(v.clave);
    if (!etiqueta || !nombre) continue;
    vistas.push(vistaPropia(v.clave, etiqueta, nombre, ayuda ?? '', v.visible === true));
    vistos.add(v.clave);
  }
  for (const b of base.vistas) if (!vistos.has(b.clave)) vistas.push(b);
  const orden = typeof g.orden === 'string' && ['last_activity_at_desc', 'created_at_asc', 'created_at_desc', 'waiting_since_asc'].includes(g.orden) ? g.orden : base.orden;
  return { vistas, orden, fichaAbierta: typeof g.fichaAbierta === 'boolean' ? g.fichaAbierta : base.fichaAbierta };
}

/**
 * Lo que llega del panel (ya validado por `validarEntradaBandeja`) contra el catálogo: claves que el CRM no conoce,
 * minutos en una lista que no es «Sin responder» o dos listas visibles con la misma etiqueta dan error por campo.
 * Las del CRM que no vengan se añaden con lo propuesto (nunca se pierden).
 */
export function aplicarEntrada(entrada: EntradaBandeja, etapas: readonly EtapaConEtiqueta[] = []): { guardar: AjustesGuardados | null; detalles: { campo: string; mensaje: string }[] } {
  const { base, porClave } = catalogo(etapas);
  const detalles: { campo: string; mensaje: string }[] = [];
  const etiquetasVisibles = new Map<string, number>();
  const vistas: AjustesGuardados['vistas'] = [];
  entrada.vistas.forEach((v, i) => {
    const d = porClave.get(v.clave);
    const etiqueta = d ? (d.etiqueta ?? null) : etiquetaDeVistaPropia(v.clave);
    if (!d && !etiqueta) {
      detalles.push({ campo: `vistas.${i}.clave`, mensaje: 'Lista desconocida.' });
      return;
    }
    if (v.minutos !== null && v.minutos !== undefined && d?.tipo !== 'espera') {
      detalles.push({ campo: `vistas.${i}.minutos`, mensaje: 'Solo «Sin responder» lleva minutos.' });
      return;
    }
    if (v.visible && etiqueta) {
      if (etiquetasVisibles.has(etiqueta)) detalles.push({ campo: `vistas.${i}.clave`, mensaje: `Ya hay otra lista visible con la etiqueta «${etiqueta}».` });
      else etiquetasVisibles.set(etiqueta, i);
    }
    vistas.push({ clave: v.clave, nombre: v.nombre, ayuda: v.ayuda, visible: v.visible, ...(d?.tipo === 'espera' ? { minutos: v.minutos ?? d.minutos ?? MINUTOS_SIN_RESPONDER_POR_DEFECTO } : {}) });
  });
  if (detalles.length) return { guardar: null, detalles };
  for (const d of base) {
    if (!vistas.some((v) => v.clave === d.clave)) {
      vistas.push({ clave: d.clave, nombre: d.nombre, ayuda: d.ayuda, visible: d.visible, ...(d.tipo === 'espera' ? { minutos: d.minutos } : {}) });
    }
  }
  return { guardar: { version: 1, vistas, orden: entrada.orden, fichaAbierta: entrada.fichaAbierta }, detalles: [] };
}

/** Una lista como la recibe el script de Chatwoot (`atajos` de `GET /api/chatwoot-botones/interruptores`). */
export interface AtajoBandeja {
  clave: string;
  tipo: TipoVistaBandeja;
  /** Solo en las de una etiqueta: la etiqueta (minúsculas, como la guarda Chatwoot). */
  etiqueta?: string;
  /** Lo que lee la asesora. */
  nombre: string;
  /** El `title` (la ayuda que escribió el negocio). */
  titulo: string;
  /** Etiquetas que tienen que existir en la cuenta para enseñarla. */
  requiere: string[];
  /** Las condiciones de su carpeta (etiqueta y carpeta), con la marca de la lista. */
  consulta?: { payload: CondicionChatwoot[] };
  /** Solo en «Sin responder». */
  minutos?: number;
}

export function temperaturaEncendida(entorno: NodeJS.ProcessEnv = process.env): boolean {
  return interruptorDelPanelEncendido('etiquetas_temperatura', entorno);
}

/** Los minutos del aviso a supervisión, o null con la vigilancia apagada. */
export function minutosDelAviso(entorno: NodeJS.ProcessEnv = process.env): number | null {
  return interruptorDelPanelEncendido('aviso_traspasos', entorno) ? parametroNegocio('aviso_traspasos', 'minutos', entorno).valor : null;
}

/**
 * Lo visible, en su orden, para el script de Chatwoot. Las de temperatura, solo con la temperatura encendida; las de una
 * etapa, solo con las acciones de etapa encendidas (sin ellas nadie pone la etiqueta).
 */
export function atajosParaChatwoot(ajustes: AjustesBandeja, entorno: NodeJS.ProcessEnv = process.env, etapas: readonly EtapaConEtiqueta[] = []): AtajoBandeja[] {
  const conTemperatura = temperaturaEncendida(entorno);
  const conAcciones = accionesEncendidas(entorno);
  const porClave = catalogo(etapas).porClave;
  const salida: AtajoBandeja[] = [];
  for (const v of ajustes.vistas) {
    if (!v.visible || (v.requiereTemperatura && !conTemperatura)) continue;
    const d = porClave.get(v.clave);
    if (d?.etapa && !conAcciones) continue;
    const titulo = v.tipo === 'espera' ? `${v.ayuda} (Más de ${v.minutos} min.)`.trim() : v.ayuda;
    if (v.tipo === 'espera') {
      salida.push({ clave: v.clave, tipo: 'espera', nombre: v.nombre, titulo, requiere: [], minutos: v.minutos ?? MINUTOS_SIN_RESPONDER_POR_DEFECTO });
    } else if (v.tipo === 'carpeta' && d?.condiciones) {
      salida.push({ clave: v.clave, tipo: 'carpeta', nombre: v.nombre, titulo, requiere: [...(d.requiere ?? [])], consulta: { payload: d.condiciones() } });
    } else if (v.etiqueta) {
      salida.push({ clave: v.clave, tipo: 'etiqueta', etiqueta: v.etiqueta, nombre: v.nombre, titulo, requiere: [v.etiqueta], consulta: { payload: condicionesDeEtiqueta(v.etiqueta) } });
    }
  }
  return salida;
}

/**
 * Las carpetas de la bandeja: si el script de Chatwoot crea a cada persona, con su propia sesión, las carpetas de
 * las listas visibles. Las enciende el negocio en Etiquetas › Listas de las asesoras (interruptor `carpetas_bandeja`,
 * 195); `CRM_BANDEJA_CARPETAS=apagado` las frena y `simular` las deja en prueba. Apagadas: no escribe nada en Chatwoot.: con o sin carpetas, en
 * Chatwoot las listas filtran la pestaña en la que se está (las carpetas quedan para el menú «Carpetas»). `simular`: calcula qué haría y lo dice en la consola del navegador, sin escribir.
 * `encendido`: crea, actualiza y quita solo SUS carpetas (las que llevan la marca `negocio_vista`).
 */
export const VARIABLE_CARPETAS = 'CRM_BANDEJA_CARPETAS';
export function modoCarpetas(entorno: NodeJS.ProcessEnv = process.env): ModoCarpetasBandeja {
  const modo = modoDelInterruptor('carpetas_bandeja', entorno);
  return modo === 'encendido' ? 'encendido' : modo === 'simular' ? 'simular' : 'apagado';
}
