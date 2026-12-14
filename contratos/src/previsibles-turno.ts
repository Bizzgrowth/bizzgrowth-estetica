/**
 * tres funciones que el negocio previsiblemente va a pedir, TODAS APAGADAS por defecto y
 * configurables en el CRM: alertas al turno, lista de espera de cupos y bienvenida por anuncio. Migración 145.
 */

// ─── A · Alertas al turno ─────────────────────────────────────────────────────────────────────────────────────────

/** Qué motivos del traspaso pueden alertar, con su nombre para el negocio. */
export const MOTIVOS_ALERTA_TURNO = ['urgencia', 'especializado', 'queja', 'pide_persona', 'pagos', 'otro'] as const;
export type MotivoAlertaTurno = (typeof MOTIVOS_ALERTA_TURNO)[number];
export const MOTIVOS_ALERTA_POR_DEFECTO: readonly MotivoAlertaTurno[] = ['urgencia', 'especializado', 'queja'];

export const NOMBRE_MOTIVO_ALERTA_TURNO: Readonly<Record<MotivoAlertaTurno, string>> = {
  urgencia: 'Urgencia o riesgo para su salud',
  especializado: 'Caso especializado (problemas tras un servicio)',
  queja: 'Queja o cliente molesta',
  pide_persona: 'Pide hablar con una persona',
  pagos: 'Pagos, saldos o devoluciones',
  otro: 'Cualquier otro traspaso',
};

const DE_AGENTE: Readonly<Record<string, MotivoAlertaTurno>> = {
  riesgo_vital: 'urgencia',
  urgencia_grave: 'urgencia',
  especializado: 'especializado',
  incidencia_tras_servicio: 'especializado',
  area_negocio: 'especializado',
  salud: 'especializado',
  queja: 'queja',
  pide_humano: 'pide_persona',
  pide_persona: 'pide_persona',
  insiste: 'pide_persona',
  pagos: 'pagos',
};

/** El motivo de alerta que corresponde al motivo con que el agente pasó o marcó la conversación. Pura. */
export function motivoAlertaDeAgente(motivo: string | null | undefined): MotivoAlertaTurno {
  const m = (motivo ?? '').trim().toLowerCase();
  return DE_AGENTE[m] ?? 'otro';
}

export const RUTA_ALERTA_TURNO_AGENTE = 'alerta-turno';
export interface PeticionAlertaTurno {
  conversacionId: string;
  /** El motivo tal como lo tiene el agente (no lleva texto del cliente). */
  motivo: string | null;
  bandejaId?: string | null;
}
export type EstadoRespuestaAlertaTurno = 'apagada' | 'no_aplica' | 'repetida' | 'sin_turno' | 'enviada' | 'parcial' | 'fallida';
export interface RespuestaAlertaTurno {
  estado: EstadoRespuestaAlertaTurno;
}

export interface FranjaAlertaTurno {
  id: string;
  usuarioId: string;
  usuarioNombre: string | null;
  /** 0 = domingo … 6 = sábado. */
  dias: number[];
  desde: string;
  hasta: string;
  whatsappNumero: string | null;
}
export interface AjustesAlertaTurno {
  activo: boolean;
  motivos: MotivoAlertaTurno[];
  mencionar: boolean;
  asignar: boolean;
  respaldoUsuarioId: string | null;
  minutosSinRepetir: number;
  whatsappActivo: boolean;
  whatsappPlantilla: string | null;
}
export interface EnvioAlertaTurno {
  id: string;
  conversacionId: string;
  motivo: string;
  usuarioNombre: string | null;
  canales: string[];
  estado: string;
  detalle: string | null;
  creadoEn: string;
}
export interface VistaAlertasTurno {
  ajustes: AjustesAlertaTurno;
  franjas: FranjaAlertaTurno[];
  /** Personas del CRM que se pueden poner de turno y si ya tienen su usuario de Chatwoot vinculado. */
  personas: { id: string; nombre: string; chatwootVinculado: boolean }[];
  ultimas: EnvioAlertaTurno[];
}

export const AJUSTES_ALERTA_TURNO_INICIALES: AjustesAlertaTurno = {
  activo: false,
  motivos: [...MOTIVOS_ALERTA_POR_DEFECTO],
  mencionar: true,
  asignar: false,
  respaldoUsuarioId: null,
  minutosSinRepetir: 30,
  whatsappActivo: false,
  whatsappPlantilla: null,
};

export const AYUDA_ALERTA_TURNO = {
  activo: 'Encendido, cuando la IA deja un caso para el equipo por alguno de los motivos de abajo, el CRM avisa a la persona que está de turno en ese momento, además de la nota interna. Apagado, no se avisa a nadie.',
  motivos: 'Elige en qué casos se avisa. El aviso nunca lleva lo que escribió el cliente: solo el motivo, la línea y el enlace a la conversación.',
  franjas: 'Quién está de turno y en qué días y horas (hora de Colombia). Si la hora final es menor que la inicial, el turno sigue después de medianoche. Puedes poner varias personas.',
  mencionar: 'Deja en la conversación una nota interna que nombra a la persona de turno. Chatwoot le avisa, y le llega también por correo si tiene activados los avisos por correo en su perfil de Chatwoot.',
  asignar: 'Además asigna la conversación a la persona de turno. Ojo: con una persona asignada, la IA deja de contestar esa conversación.',
  respaldo: 'A quién se avisa si a esa hora nadie está de turno.',
  repetir: 'Para la misma conversación y el mismo motivo, no se vuelve a avisar antes de estos minutos.',
  whatsapp: 'Envía el aviso por la línea de WhatsApp del negocio a un número interno. Solo funciona con una plantilla aprobada por Meta con tres datos: motivo, línea y enlace. Si no la tienes, déjalo apagado.',
} as const;

export const LIMITES_ALERTA_TURNO = { franjas: 30, minutosSinRepetir: { min: 1, max: 1440 }, plantilla: 100 } as const;

const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Detalle = { campo: string; mensaje: string };
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Errores de un cambio de ajustes (todos los campos son opcionales). Pura. */
export function erroresCambioAjustesAlertaTurno(cuerpo: unknown): Detalle[] {
  const o = obj(cuerpo);
  const e: Detalle[] = [];
  const conocidas = ['activo', 'motivos', 'mencionar', 'asignar', 'respaldoUsuarioId', 'minutosSinRepetir', 'whatsappActivo', 'whatsappPlantilla'];
  for (const k of Object.keys(o)) if (!conocidas.includes(k)) e.push({ campo: k, mensaje: 'Campo desconocido.' });
  for (const k of ['activo', 'mencionar', 'asignar', 'whatsappActivo']) if (o[k] !== undefined && typeof o[k] !== 'boolean') e.push({ campo: k, mensaje: 'true o false.' });
  if (o.motivos !== undefined && (!Array.isArray(o.motivos) || o.motivos.some(m => !(MOTIVOS_ALERTA_TURNO as readonly unknown[]).includes(m)))) e.push({ campo: 'motivos', mensaje: 'Elige motivos de la lista.' });
  if (o.respaldoUsuarioId !== undefined && o.respaldoUsuarioId !== null && !(typeof o.respaldoUsuarioId === 'string' && UUID.test(o.respaldoUsuarioId))) e.push({ campo: 'respaldoUsuarioId', mensaje: 'Elige una persona de la lista.' });
  const m = LIMITES_ALERTA_TURNO.minutosSinRepetir;
  if (o.minutosSinRepetir !== undefined && !(Number.isInteger(o.minutosSinRepetir) && (o.minutosSinRepetir as number) >= m.min && (o.minutosSinRepetir as number) <= m.max)) e.push({ campo: 'minutosSinRepetir', mensaje: `Entre ${m.min} y ${m.max} minutos.` });
  if (o.whatsappPlantilla !== undefined && o.whatsappPlantilla !== null && !(typeof o.whatsappPlantilla === 'string' && /^[a-z0-9_]{1,100}$/.test(o.whatsappPlantilla.trim()))) e.push({ campo: 'whatsappPlantilla', mensaje: 'El nombre de la plantilla aprobada (minúsculas, números y guion bajo).' });
  if (Object.keys(o).length === 0) e.push({ campo: 'ajustes', mensaje: 'No hay nada que cambiar.' });
  return e;
}

/** Errores de una franja de turno. Pura. */
export function erroresFranjaAlertaTurno(cuerpo: unknown): Detalle[] {
  const o = obj(cuerpo);
  const e: Detalle[] = [];
  if (!(typeof o.usuarioId === 'string' && UUID.test(o.usuarioId))) e.push({ campo: 'usuarioId', mensaje: 'Elige la persona de turno.' });
  if (!Array.isArray(o.dias) || o.dias.length < 1 || o.dias.length > 7 || o.dias.some(d => !Number.isInteger(d) || (d as number) < 0 || (d as number) > 6) || new Set(o.dias).size !== o.dias.length) e.push({ campo: 'dias', mensaje: 'Marca al menos un día.' });
  if (!(typeof o.desde === 'string' && HORA.test(o.desde))) e.push({ campo: 'desde', mensaje: 'Hora inicial, como 18:00.' });
  if (!(typeof o.hasta === 'string' && HORA.test(o.hasta))) e.push({ campo: 'hasta', mensaje: 'Hora final, como 06:00.' });
  if (typeof o.desde === 'string' && o.desde === o.hasta) e.push({ campo: 'hasta', mensaje: 'La hora final no puede ser igual a la inicial.' });
  if (o.whatsappNumero !== undefined && o.whatsappNumero !== null && o.whatsappNumero !== '' && !(typeof o.whatsappNumero === 'string' && /^\+[0-9]{8,15}$/.test(o.whatsappNumero))) e.push({ campo: 'whatsappNumero', mensaje: 'Con el indicativo, como +573001112233.' });
  return e;
}

/**
 * ¿Está de turno la franja en este momento? `dia` 0 = domingo; `minutos` desde la medianoche, ambos en hora de Bogotá.
 * Una franja que cruza la medianoche (hasta < desde) cuenta desde el día en que empieza. Pura.
 */
export function franjaDeTurno(f: { dias: readonly number[]; desde: string; hasta: string }, dia: number, minutos: number): boolean {
  const mm = (h: string) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3, 5));
  const d = mm(f.desde);
  const h = mm(f.hasta);
  if (d < h) return f.dias.includes(dia) && minutos >= d && minutos < h;
  return (f.dias.includes(dia) && minutos >= d) || (f.dias.includes((dia + 6) % 7) && minutos < h);
}

/** El texto del aviso: motivo, línea y enlace. Nunca texto sensible. Pura. */
export function textoAlertaTurno(motivo: MotivoAlertaTurno, linea: string, enlace: string, mencion: string | null): string {
  return `${mencion ? `${mencion} ` : ''}Alerta de turno: ${NOMBRE_MOTIVO_ALERTA_TURNO[motivo]}. Línea: ${linea}. Conversación: ${enlace}`;
}

// ─── B · Lista de espera de cupos ─────────────────────────────────────────────────────────────────────────────────

export const ESTADOS_LISTA_ESPERA = ['esperando', 'cupo_liberado', 'avisada', 'agendada', 'descartada', 'vencida'] as const;
export type EstadoListaEspera = (typeof ESTADOS_LISTA_ESPERA)[number];
export const NOMBRE_ESTADO_LISTA_ESPERA: Readonly<Record<EstadoListaEspera, string>> = {
  esperando: 'Esperando cupo',
  cupo_liberado: 'Se liberó un cupo',
  avisada: 'Ya se le avisó',
  agendada: 'Agendada',
  descartada: 'Descartada',
  vencida: 'Venció',
};
export const FRANJAS_LISTA_ESPERA = ['manana', 'tarde', 'cualquiera'] as const;
export type FranjaListaEspera = (typeof FRANJAS_LISTA_ESPERA)[number];
export const NOMBRE_FRANJA_LISTA_ESPERA: Readonly<Record<FranjaListaEspera, string>> = { manana: 'Mañana', tarde: 'Tarde', cualquiera: 'Cualquier hora' };

export const RUTAS_LISTA_ESPERA_AGENTE = { estado: 'lista-espera/estado', anotar: 'lista-espera/anotar', porAvisar: 'lista-espera/por-avisar', avisada: 'lista-espera/avisada' } as const;

export interface PeticionAnotarListaEspera {
  conversacionId: string;
  servicio?: string | null;
  profesional?: string | null;
  /** AAAA-MM-DD, el día que pidió. */
  dia?: string | null;
  franja?: FranjaListaEspera | null;
  leadId?: string | null;
  clienteId?: string | null;
}
export interface RespuestaAnotarListaEspera {
  estado: 'anotada' | 'ya_estaba' | 'apagada';
}
export interface AjustesListaEspera {
  activa: boolean;
  iaAvisa: boolean;
  vigenciaDias: number;
}
export const AJUSTES_LISTA_ESPERA_INICIALES: AjustesListaEspera = { activa: false, iaAvisa: false, vigenciaDias: 30 };
export const LIMITES_LISTA_ESPERA = { vigenciaDias: { min: 1, max: 120 }, servicio: 120, profesional: 120, nota: 300 } as const;

export interface EntradaListaEspera {
  id: string;
  conversacionId: string;
  servicio: string | null;
  profesional: string | null;
  fecha: string | null;
  franja: FranjaListaEspera;
  estado: EstadoListaEspera;
  origen: 'ia' | 'persona';
  nota: string | null;
  cupoInicio: string | null;
  cupoMarcadoEn: string | null;
  avisadaEn: string | null;
  avisadaPor: string | null;
  avisadaPorIa: boolean;
  avisoIaFallo: string | null;
  venceEn: string;
  creadoEn: string;
}
export interface VistaListaEspera {
  ajustes: AjustesListaEspera;
  entradas: EntradaListaEspera[];
}
/** Qué puede hacer una persona con una anotación. */
export const ACCIONES_LISTA_ESPERA = ['avisada', 'agendada', 'descartada', 'esperando'] as const;
export type AccionListaEspera = (typeof ACCIONES_LISTA_ESPERA)[number];

export const AYUDA_LISTA_ESPERA = {
  activa: 'Encendida: si no hay cupo en lo que pide el cliente, la IA le ofrece anotarla en la lista de espera. Cuando se libera un cupo (por una cancelación o una reserva que caducó), lo marcamos aquí. Apagada: la IA no ofrece la lista.',
  iaAvisa: 'Encendido: la IA le escribe al cliente cuando se libera su cupo, solo si ella escribió hace menos de 24 horas (regla de WhatsApp). Si no, lo marcamos aquí para que una asesora le avise. Apagado: siempre avisa una asesora.',
  vigencia: 'Cuántos días dura una anotación. Si en ese tiempo no aparece cupo, queda vencida.',
} as const;

export function erroresCambioAjustesListaEspera(cuerpo: unknown): Detalle[] {
  const o = obj(cuerpo);
  const e: Detalle[] = [];
  for (const k of Object.keys(o)) if (!['activa', 'iaAvisa', 'vigenciaDias'].includes(k)) e.push({ campo: k, mensaje: 'Campo desconocido.' });
  for (const k of ['activa', 'iaAvisa']) if (o[k] !== undefined && typeof o[k] !== 'boolean') e.push({ campo: k, mensaje: 'true o false.' });
  const v = LIMITES_LISTA_ESPERA.vigenciaDias;
  if (o.vigenciaDias !== undefined && !(Number.isInteger(o.vigenciaDias) && (o.vigenciaDias as number) >= v.min && (o.vigenciaDias as number) <= v.max)) e.push({ campo: 'vigenciaDias', mensaje: `Entre ${v.min} y ${v.max} días.` });
  if (Object.keys(o).length === 0) e.push({ campo: 'ajustes', mensaje: 'No hay nada que cambiar.' });
  return e;
}

/** ¿La franja del cupo encaja con la que pidió? Mañana: antes de las 12:00 (hora de Bogotá). Pura. */
export function franjaEncajaListaEspera(pedida: FranjaListaEspera, horaCupo: number): boolean {
  return pedida === 'cualquiera' || (pedida === 'manana' ? horaCupo < 12 : horaCupo >= 12);
}

// ─── C · Bienvenida por anuncio ───────────────────────────────────────────────────────────────────────────────────

export const TIPOS_BIENVENIDA_ANUNCIO = ['anuncio', 'campana'] as const;
export type TipoBienvenidaAnuncio = (typeof TIPOS_BIENVENIDA_ANUNCIO)[number];
export const NOMBRE_TIPO_BIENVENIDA_ANUNCIO: Readonly<Record<TipoBienvenidaAnuncio, string>> = { anuncio: 'Un anuncio concreto', campana: 'Una campaña (por una palabra del titular)' };
export const LIMITES_BIENVENIDA_ANUNCIO = { referencia: 80, nombre: 80, enfoque: { min: 10, max: 500 }, tope: 100 } as const;

export const RUTA_BIENVENIDA_ANUNCIO_AGENTE = 'bienvenida-anuncio';
export interface PeticionBienvenidaAnuncio {
  anuncioId: string | null;
  titular: string | null;
}
export interface RespuestaBienvenidaAnuncio {
  enfoque: string | null;
  /** La promoción de «Promociones» ligada, solo si está vigente hoy; el agente la cuenta por la ruta de promociones. */
  promocionId: string | null;
}

export interface EntradaBienvenidaAnuncio {
  tipo: TipoBienvenidaAnuncio;
  referencia: string;
  nombre: string;
  enfoque: string;
  promocionId: string | null;
  habilitada: boolean;
}
export interface BienvenidaAnuncio extends EntradaBienvenidaAnuncio {
  id: string;
  promocionDescripcion: string | null;
  actualizadoEn: string;
}

export const AYUDA_BIENVENIDA_ANUNCIO = {
  tipo: '«Un anuncio concreto» se reconoce por el número del anuncio, que ves en la ficha de la conversación. «Una campaña» se reconoce porque el titular del anuncio trae la palabra o frase que escribas.',
  referencia: 'El número del anuncio o la palabra de la campaña, tal como aparece en el titular.',
  enfoque: 'Qué quieres que la IA destaque en el saludo de quien llega por este anuncio, por ejemplo: «Cuéntale primero cómo funciona la asesoría de este mes». Es un enfoque, no una orden: las reglas de la IA siguen mandando y no inventa precios ni promesas.',
  promocion: 'Si hay una promoción en «Promociones» para este anuncio, elígela: la IA la menciona solo si está vigente y le aplica a quien escribe. Si no, el saludo no habla de promociones.',
  habilitada: 'Apagada, la IA saluda como siempre a quien llega por este anuncio.',
} as const;

/** Errores de una bienvenida. Pura. */
export function erroresBienvenidaAnuncio(cuerpo: unknown): Detalle[] {
  const o = obj(cuerpo);
  const e: Detalle[] = [];
  const L = LIMITES_BIENVENIDA_ANUNCIO;
  if (!(TIPOS_BIENVENIDA_ANUNCIO as readonly unknown[]).includes(o.tipo)) e.push({ campo: 'tipo', mensaje: 'Elige anuncio o campaña.' });
  const largo = (k: string, max: number, min = 2) => typeof o[k] === 'string' && (o[k] as string).trim().length >= min && (o[k] as string).trim().length <= max;
  if (!largo('referencia', L.referencia)) e.push({ campo: 'referencia', mensaje: 'Escribe el número del anuncio o la palabra de la campaña.' });
  else if (o.tipo === 'anuncio' && !/^[A-Za-z0-9_-]{2,64}$/.test((o.referencia as string).trim())) e.push({ campo: 'referencia', mensaje: 'El número del anuncio lleva solo letras, números y guiones.' });
  if (!largo('nombre', L.nombre)) e.push({ campo: 'nombre', mensaje: 'Ponle un nombre corto para reconocerla.' });
  if (!largo('enfoque', L.enfoque.max, L.enfoque.min)) e.push({ campo: 'enfoque', mensaje: `Entre ${L.enfoque.min} y ${L.enfoque.max} caracteres.` });
  if (o.promocionId !== undefined && o.promocionId !== null && !(typeof o.promocionId === 'string' && UUID.test(o.promocionId))) e.push({ campo: 'promocionId', mensaje: 'Elige una promoción de la lista.' });
  if (typeof o.habilitada !== 'boolean') e.push({ campo: 'habilitada', mensaje: 'true o false.' });
  return e;
}

/** ¿Esta bienvenida corresponde a este anuncio? Por id exacto o por la palabra en el titular (sin tildes ni mayúsculas). Pura. */
export function bienvenidaCorresponde(b: Pick<EntradaBienvenidaAnuncio, 'tipo' | 'referencia'>, anuncio: { id: string | null; titular: string | null }): boolean {
  const sin = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  if (b.tipo === 'anuncio') return anuncio.id !== null && sin(anuncio.id) === sin(b.referencia);
  return anuncio.titular !== null && sin(anuncio.titular).includes(sin(b.referencia));
}
