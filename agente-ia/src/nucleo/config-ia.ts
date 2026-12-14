/**
 *: la configuración del agente, publicada en el CRM.
 *
 * el prompt del agente se ARMA con lo publicado en el CRM (identidad y tono, cómo
 * asesorar, cómo llevar a agendar, qué nunca hacer, datos para agendar, asesoría, horario, servicios…). En el código
 * quedan solo la estructura y las salvaguardas legales o de riesgo vital (`cerebro/instrucciones.ts`).
 *
 *  · `POST /contexto` trae `ia: { version, actualizadoEn }` (la publicada). Si `version` cambió, o si el agente no tiene
 *    caché, pide `GET /api/interno/agente/ia` (con `If-None-Match`: el CRM responde 304 si nada cambió) ANTES de responder,
 *    y con ella el índice de los servicios del agente (`ia/servicios`).
 *  · Un campo `null`, ausente o inválido deja el valor por defecto del agente (`IA_POR_DEFECTO` del contrato) y escribe un
 *    aviso. Nunca falla el turno.
 *  · Respaldo si el CRM no responde: la última versión leída del CRM, guardada en caché (en memoria y en la base del agente,
 *    `config_ia_cache`, para que sobreviva a un reinicio). Los valores por defecto del código solo se usan si NUNCA se leyó;
 *    entonces `/salud` lo avisa (`origen: por_defecto`).
 *  · `?estado=borrador` solo para «Qué ve el agente» y «Probar» (sin tocar la caché de la publicada).
 *
 * Puro salvo `ConfiguracionIaEnCaliente` (red, base y reloj).
 */
import { IA_POR_DEFECTO, LIMITES_IA, NUMEROS_COMPORTAMIENTO_AGENTE, TEXTOS_COMPORTAMIENTO_AGENTE, type AtencionAgenteIa, type AtencionPersonasIa, type ConfiguracionIaParaAgente, type EstadoConfiguracionIa, type MensajesFijosIa, type NumeroComportamientoAgente } from '../comun/contratos';
import { aplicarOperacionNegocio } from './operacion-negocio';
import { aplicarDecisionesDelCrm, type DecisionesDelCrm } from './interruptores-crm';
import { aplicarTextosDelAgente } from './textos-agente';

export type TonoIa = 'formal' | 'calido' | 'personalizado';

/** Un dato para agendar publicado (los «Datos para agendar» del panel). */
export interface DatoParaAgendarIa {
  clave: string;
  etiqueta: string;
  apartar: boolean;
  traspaso: boolean;
  /** El mensaje de la validación (p. ej. el de la edad mínima), o `null`. */
  mensaje: string | null;
}

/** Lo que el agente usa de la configuración. Cada campo `null` (o lista vacía) = el valor por defecto del agente. */
export interface ConfiguracionIaEfectiva {
  version: number;
  estado: EstadoConfiguracionIa;
  actualizadoEn?: string | null;
  comportamiento: {
    tono?: TonoIa | null;
    identidad: string | null;
    asesorar: string | null;
    agendar: string | null;
    nuncaHacer: string | null;
    /** R17 (081): lo de negocio que estaba en el código (`cerebro/textos-negocio.ts`). Sin valor, el de `IA_POR_DEFECTO`. */
    presentarOpciones?: string | null;
    precioServicio?: string | null;
    insistePrecio?: string | null;
    motivosTraspaso?: string[] | null;
    alPasarAPersona?: string | null;
    trasTraspaso?: string | null;
    /** «Al volver de una persona». */
    alVolverDePersona?: string | null;
    /** «Si pide una promoción que no está vigente». */
    promocionNoVigente?: string | null;
    /** La nota interna si pide una promoción que no le aplica (`{promocion}` y `{porque}`; `nucleo/textos-agente.ts`). */
    notaPromocionNoAplica?: string | null;
    /** el nombre propio de la asistente («Clara»); sin él, sin nombre propio. */
    nombreAsistente?: string | null;
    /** La nota de cuando ella no eligió el servicio y la regla 6 del modo de respaldo (`nucleo/textos-agente.ts`). */
    eligeServicio?: string | null;
    reglaAgendarConAgenda?: string | null;
    reglaAgendarConAsesora?: string | null;
    reglaAgendarSinAgenda?: string | null;
    reglaAgendarCorta?: string | null;
  } & { [K in NumeroComportamientoAgente]?: number | null };
  /** «Mensajes fijos» publicados (cada campo `null`: el de siempre; `nucleo/textos-agente.ts`). */
  mensajesFijos?: Partial<MensajesFijosIa> | null;
  /** `null`: la del entorno (`AGENTE_RAFAGA_ESPERA_S`). */
  rafagaEsperaS: number | null;
  /** `leerFotos`, `transcripcion` y `responderConVoz` son los interruptores del negocio (`null`: prendido, IA_POR_DEFECTO). */
  voz: { leerFotos?: boolean | null; transcripcion: boolean | null; responderConVoz?: boolean | null; proveedorTranscripcion: string | null; proveedorVoz: string | null };
  plazoRespuestaDiasHabiles: number | null;
  sinDatosEnRiesgoVital: boolean;
  sinDatosEnUrgenciaGrave: boolean;
  /** Los servicios del agente (skills) que puede consultar con su herramienta (con «cuándo aplica», si llegó). */
  servicios: { clave: string; nombre: string; cuandoAplica?: string | null }[];
  /**
   * las claves de los protocolos que pasan la conversación a una persona y dejan a la IA sin responder en ella
   * (`detieneIa` del CRM: «Después, sigue atendiendo» en No, lo decide el negocio en cada protocolo). `undefined`: el CRM
   * no lo dice (anterior a): manda IA_POR_DEFECTO (desde, ninguno detiene).
   */
  protocolosQueDetienen?: string[];
  /** La asesoría publicada en el módulo IA (`null` cada campo sin valor). */
  asesoria?: { precioCop: number | null; condiciones: string | null; mediosPago: string | null; porConfirmar: boolean };
  /** El horario laboral publicado (0 domingo … 6 sábado); vacío si no está cargado. */
  horarioLaboral?: { dia: number; activo: boolean; desde: string; hasta: string }[];
  /** Los datos para agendar publicados; vacío: los de por defecto. */
  datosParaAgendar?: DatoParaAgendarIa[];
  /** Los temas de las reglas activas del negocio (`reglas`), para el índice del prompt. */
  temasReglas?: string[];
  /** «Datos del negocio» publicados (cada campo `null`: el de por defecto, `datosDelNegocio`). */
  negocio?: { nombre: string | null; direccion: string | null; comoLlegar: string | null; telefono: string | null };
  /** el aviso de tratamiento de datos (sin el enlace) y el enlace de la política publicados (`null`: los de siempre). */
  avisoDatos?: { texto: string | null; enlace: string | null; contacto?: string | null };
  /** el horario de las personas del equipo publicado (`null`: el de siempre). */
  atencionPersonas?: AtencionPersonasIa | null;
  /** cuándo responde la IA, publicado (`null`: el de siempre, 24/7). */
  atencionAgente?: AtencionAgenteIa | null;
  /** los festivos que publica el CRM (nacionales y del negocio, AAAA-MM-DD). */
  festivos?: string[];
  /** el seguimiento publicado (cada campo `null`: el de siempre). */
  seguimiento?: { texto: string | null; esperaMin: number | null; hastaHoras: number | null } | null;
  /**
   * el margen y la caducidad de «Reglas de la agenda de la IA» (`null`: los iniciales). `iaConfirma` (182): si la IA
   * confirma las citas que agenda; `null` si el CRM no lo mandó (manda `AGENTE_AGENDA_IA_CONFIRMA`, de respaldo).
   */
  agenda?: { margenMin: number | null; caducidadHoras: number | null; iaConfirma?: boolean | null } | null;
  /** 195: lo que decidió el negocio para el seguimiento y «que siga la IA» (`interruptores-crm.ts`). Ausente: nada decidido. */
  interruptores?: DecisionesDelCrm;
  /**
   * De dónde salió: `crm` (leída del CRM en este proceso), `cache` (la última leída, guardada en la base del agente) o
   * `por_defecto` (nunca se leyó: el agente usa sus valores por defecto y `/salud` lo avisa).
   */
  origen?: 'crm' | 'cache' | 'por_defecto';
}

export const CONFIGURACION_IA_POR_DEFECTO: Readonly<ConfiguracionIaEfectiva> = Object.freeze({
  version: 0,
  estado: 'publicada',
  comportamiento: { identidad: null, asesorar: null, agendar: null, nuncaHacer: null },
  rafagaEsperaS: null,
  voz: { leerFotos: null, transcripcion: null, responderConVoz: null, proveedorTranscripcion: null, proveedorVoz: null },
  plazoRespuestaDiasHabiles: null,
  sinDatosEnRiesgoVital: true,
  sinDatosEnUrgenciaGrave: true,
  servicios: [],
}) as ConfiguracionIaEfectiva;

const LARGO_TEXTO_MAX = 4_000;
/** R17: los textos cortos de una situación (el CRM ya los valida con este tope). */
const LARGO_SITUACION_MAX = LIMITES_IA.textoSituacion.max;
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Lee y valida la respuesta del CRM, con tolerancia: lo que no vale queda por defecto y deja un aviso. Pura salvo `avisar`. */
export function leerConfiguracionIa(crudo: unknown, avisar: (t: string) => void = () => undefined): ConfiguracionIaEfectiva {
  const o = (crudo && typeof crudo === 'object' ? crudo : {}) as Partial<ConfiguracionIaParaAgente>;
  const texto = (v: unknown, campo: string, largo = LARGO_TEXTO_MAX): string | null => {
    if (v === null || v === undefined) return null;
    if (typeof v !== 'string') {
      avisar(`ia.${campo} no es un texto: se usa el del agente.`);
      return null;
    }
    const t = v.trim();
    return t ? t.slice(0, largo) : null;
  };
  const motivos = (v: unknown): string[] | null => {
    if (v === null || v === undefined) return null;
    if (!Array.isArray(v)) {
      avisar('ia.comportamiento.motivosTraspaso no es una lista: se usa la del agente.');
      return null;
    }
    const lista = v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim().slice(0, LIMITES_IA.motivosTraspaso.largo)).slice(0, LIMITES_IA.motivosTraspaso.max);
    return lista.length ? lista : null;
  };
  const c = (o.comportamiento ?? {}) as Partial<ConfiguracionIaParaAgente['comportamiento']>;
  const h = (o.horarios ?? {}) as Partial<ConfiguracionIaParaAgente['horarios']>;
  const v = (o.voz ?? {}) as Partial<ConfiguracionIaParaAgente['voz']>;
  const d = (o.datosParaAgendar ?? {}) as Partial<ConfiguracionIaParaAgente['datosParaAgendar']>;
  const val = (o.asesoria ?? {}) as Partial<ConfiguracionIaParaAgente['asesoria']>;
  const cl = (o.negocio ?? {}) as Partial<NonNullable<ConfiguracionIaParaAgente['negocio']>>;
  let rafaga: number | null = null;
  if (typeof h.rafagaEsperaS === 'number' && Number.isInteger(h.rafagaEsperaS) && h.rafagaEsperaS >= 0 && h.rafagaEsperaS <= 120) rafaga = h.rafagaEsperaS;
  else if (h.rafagaEsperaS !== null && h.rafagaEsperaS !== undefined) avisar('ia.horarios.rafagaEsperaS no es un entero de 0 a 120: se usa el del entorno.');
  const plazo = o.datosPersonales?.plazoRespuestaDiasHabiles;
  const servicios = Array.isArray(o.herramientas?.servicios)
    ? o.herramientas!.servicios.filter((p) => p && typeof p.clave === 'string' && typeof p.nombre === 'string').map((p) => ({ clave: p.clave.slice(0, 60), nombre: p.nombre.slice(0, 80) }))
    : [];
  // los protocolos que detienen a la IA; solo si el CRM manda el campo en alguno (uno anterior no lo conoce).
  const conDetiene = Array.isArray(o.herramientas?.servicios) && o.herramientas!.servicios.some((p) => p && typeof p.detieneIa === 'boolean');
  const protocolosQueDetienen = conDetiene ? o.herramientas!.servicios.filter((p) => p && p.detieneIa === true && typeof p.clave === 'string').map((p) => p.clave.slice(0, 60)) : undefined;
  const tono = c.tono === 'formal' || c.tono === 'calido' || c.tono === 'personalizado' ? c.tono : null;
  if (c.tono !== null && c.tono !== undefined && tono === null) avisar('ia.comportamiento.tono no es formal, calido ni personalizado: se usa el del agente.');
  const precio = typeof val.precioCop === 'number' && Number.isInteger(val.precioCop) && val.precioCop > 0 && val.precioCop <= 100_000_000 ? val.precioCop : null;
  if (val.precioCop !== null && val.precioCop !== undefined && precio === null) avisar('ia.asesoria.precioCop no es un entero en pesos: se usa el del agente.');
  const laboral = Array.isArray(h.laboral)
    ? h.laboral.filter((f) => f && Number.isInteger(f.dia) && f.dia >= 0 && f.dia <= 6 && typeof f.activo === 'boolean' && HORA.test(String(f.desde)) && HORA.test(String(f.hasta))).map((f) => ({ dia: f.dia, activo: f.activo, desde: f.desde, hasta: f.hasta }))
    : [];
  const campos = Array.isArray(d.campos)
    ? d.campos
        .filter((x) => x && typeof x.clave === 'string' && typeof x.etiqueta === 'string')
        .map((x) => ({
          clave: x.clave.slice(0, 40),
          etiqueta: x.etiqueta.slice(0, 80),
          apartar: x.exigidoPara?.apartar !== false,
          traspaso: x.exigidoPara?.traspaso !== false,
          mensaje: typeof x.validacion?.mensaje === 'string' && x.validacion.mensaje.trim() ? x.validacion.mensaje.trim().slice(0, 300) : null,
        }))
    : [];
  const dp = (o.datosPersonales ?? {}) as Partial<ConfiguracionIaParaAgente['datosPersonales']>;
  const enlace = texto(dp.enlacePolitica, 'datosPersonales.enlacePolitica', LIMITES_IA.enlacePolitica.max);
  const enlaceValido = enlace && /^https:\/\/[^\s<>"]+$/.test(enlace) ? enlace : null;
  if (enlace && !enlaceValido) avisar('ia.datosPersonales.enlacePolitica no es un enlace https: se usa el de siempre.');
  const seg = (h.seguimiento ?? null) as Partial<NonNullable<ConfiguracionIaParaAgente['horarios']['seguimiento']>> | null;
  const entero = (v: unknown, min: number, max: number): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null);
  const ag = (o.agenda ?? null) as Partial<NonNullable<ConfiguracionIaParaAgente['agenda']>> | null;
  return {
    version: typeof o.version === 'number' && Number.isInteger(o.version) && o.version >= 0 ? o.version : 0,
    estado: o.estado === 'borrador' ? 'borrador' : 'publicada',
    actualizadoEn: typeof o.actualizadoEn === 'string' ? o.actualizadoEn : null,
    comportamiento: {
      tono,
      identidad: texto(c.identidad, 'comportamiento.identidad'),
      asesorar: texto(c.asesorar, 'comportamiento.asesorar'),
      agendar: texto(c.agendar, 'comportamiento.agendar'),
      nuncaHacer: texto(c.nuncaHacer, 'comportamiento.nuncaHacer'),
      // R17 (081): textos cortos de una situación y la lista de «Cuándo pasa a una persona».
      presentarOpciones: texto(c.presentarOpciones, 'comportamiento.presentarOpciones', LARGO_SITUACION_MAX),
      precioServicio: texto(c.precioServicio, 'comportamiento.precioServicio', LARGO_SITUACION_MAX),
      insistePrecio: texto(c.insistePrecio, 'comportamiento.insistePrecio', LARGO_SITUACION_MAX),
      motivosTraspaso: motivos(c.motivosTraspaso),
      alPasarAPersona: texto(c.alPasarAPersona, 'comportamiento.alPasarAPersona', LARGO_SITUACION_MAX),
      trasTraspaso: texto(c.trasTraspaso, 'comportamiento.trasTraspaso', LARGO_SITUACION_MAX),
      alVolverDePersona: texto(c.alVolverDePersona, 'comportamiento.alVolverDePersona', LARGO_SITUACION_MAX),
      // «Si pide una promoción que no está vigente».
      promocionNoVigente: texto(c.promocionNoVigente, 'comportamiento.promocionNoVigente', LARGO_SITUACION_MAX),
      // Aquí la forma; que lleve sus dos marcadores, `textosDelAgenteDe`.
      notaPromocionNoAplica: texto(c.notaPromocionNoAplica, 'comportamiento.notaPromocionNoAplica', LARGO_SITUACION_MAX),
      // el CRM ya lo valida (letras, 2 a 30); aquí, solo la forma y el tope.
      nombreAsistente: nombreValido(texto(c.nombreAsistente, 'comportamiento.nombreAsistente', LIMITES_IA.nombreAsistente.max), avisar),
      // La nota de cuando ella no eligió el servicio, la regla 6 del modo de respaldo, la naturalidad y el precio
      // insistente: aquí la forma; los límites y lo que no vale, `textosDelAgenteDe`.
      // Solo los que traen valor (sin él, el de siempre).
      ...Object.fromEntries(TEXTOS_COMPORTAMIENTO_AGENTE.map((k) => [k, texto(c[k], `comportamiento.${k}`)]).filter(([, v]) => v !== null)),
      ...Object.fromEntries(NUMEROS_COMPORTAMIENTO_AGENTE.map((k) => [k, c[k]]).filter(([, v]) => typeof v === 'number' && Number.isInteger(v))),
    },
    ...(o.mensajesFijos && typeof o.mensajesFijos === 'object' ? { mensajesFijos: o.mensajesFijos as Partial<MensajesFijosIa> } : {}),
    rafagaEsperaS: rafaga,
    voz: {
      leerFotos: typeof v.leerFotos === 'boolean' ? v.leerFotos : null,
      transcripcion: typeof v.transcripcion === 'boolean' ? v.transcripcion : null,
      responderConVoz: typeof v.responderConVoz === 'boolean' ? v.responderConVoz : null,
      proveedorTranscripcion: typeof v.proveedorTranscripcion === 'string' ? v.proveedorTranscripcion : null,
      proveedorVoz: typeof v.proveedorVoz === 'string' ? v.proveedorVoz : null,
    },
    plazoRespuestaDiasHabiles: typeof plazo === 'number' && Number.isInteger(plazo) && plazo >= 1 && plazo <= 30 ? plazo : null,
    sinDatosEnRiesgoVital: d.sinDatosEnRiesgoVital !== false,
    sinDatosEnUrgenciaGrave: d.sinDatosEnUrgenciaGrave !== false,
    servicios,
    ...(protocolosQueDetienen ? { protocolosQueDetienen } : {}),
    asesoria: { precioCop: precio, condiciones: texto(val.condiciones, 'asesoria.condiciones'), mediosPago: texto(val.mediosPago, 'asesoria.mediosPago'), porConfirmar: val.estado === 'por_confirmar' },
    horarioLaboral: laboral,
    datosParaAgendar: campos,
    negocio: {
      nombre: texto(cl.nombre, 'negocio.nombre', LIMITES_IA.negocioNombre.max),
      direccion: texto(cl.direccion, 'negocio.direccion', LIMITES_IA.negocioDireccion.max),
      comoLlegar: texto(cl.comoLlegar, 'negocio.comoLlegar', LIMITES_IA.negocioComoLlegar.max),
      telefono: texto(cl.telefono, 'negocio.telefono', LIMITES_IA.negocioTelefono.max),
    },
    // lo de la operación que antes estaba fijo en el código o en variables del servidor.
    avisoDatos: { texto: texto(dp.avisoDatos, 'datosPersonales.avisoDatos', LIMITES_IA.avisoDatos.max), enlace: enlaceValido, contacto: texto(dp.contactoPrivacidad, 'datosPersonales.contactoPrivacidad', LIMITES_IA.contactoPrivacidad.max) },
    atencionPersonas: leerAtencionPersonas(h.atencionPersonas, avisar),
    atencionAgente: leerAtencionAgente(h.atencionAgente, avisar),
    festivos: Array.isArray(h.festivos) ? h.festivos.filter((f): f is string => typeof f === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(f)) : [],
    seguimiento: seg
      ? {
          texto: texto(seg.texto, 'horarios.seguimiento.texto', LIMITES_IA.textoSeguimiento.max),
          esperaMin: entero(seg.esperaMin, LIMITES_IA.seguimientoEsperaMin.min, LIMITES_IA.seguimientoEsperaMin.max),
          hastaHoras: entero(seg.hastaHoras, LIMITES_IA.seguimientoHastaHoras.min, LIMITES_IA.seguimientoHastaHoras.max),
        }
      : null,
    agenda: ag
      ? { margenMin: entero(ag.margenMin, 0, 1440), caducidadHoras: entero(ag.caducidadHoras, 1, 168), iaConfirma: typeof ag.iaConfirma === 'boolean' ? ag.iaConfirma : null }
      : null,
    ...(o.interruptores && typeof o.interruptores === 'object'
      ? {
          interruptores: {
            seguimiento: typeof o.interruptores.seguimiento === 'boolean' ? o.interruptores.seguimiento : null,
            seguimientoAgenda: typeof o.interruptores.seguimientoAgenda === 'boolean' ? o.interruptores.seguimientoAgenda : null,
            queSigaLaIa: typeof o.interruptores.queSigaLaIa === 'boolean' ? o.interruptores.queSigaLaIa : null,
          },
        }
      : {}),
  };
}

/** el horario de las personas publicado: los siete días válidos; si no, `null` (el de siempre) y un aviso. Pura salvo `avisar`. */
function leerAtencionPersonas(v: unknown, avisar: (t: string) => void): AtencionPersonasIa | null {
  if (v === null || v === undefined) return null;
  const o = v as Partial<AtencionPersonasIa>;
  const dias = Array.isArray(o.dias)
    ? o.dias.filter((f) => f && Number.isInteger(f.dia) && f.dia >= 0 && f.dia <= 6 && typeof f.activo === 'boolean' && HORA.test(String(f.desde)) && HORA.test(String(f.hasta))).map((f) => ({ dia: f.dia, activo: f.activo, desde: f.desde, hasta: f.hasta }))
    : [];
  if (dias.length !== 7 || typeof o.atiendeFestivos !== 'boolean') {
    avisar('ia.horarios.atencionPersonas no trae los siete días: se usa el horario de siempre.');
    return null;
  }
  return { dias, atiendeFestivos: o.atiendeFestivos };
}

/** cuándo responde la IA, publicado (`24x7` o franjas válidas); si no, `null` (el de siempre) y un aviso. Pura salvo `avisar`. */
function leerAtencionAgente(v: unknown, avisar: (t: string) => void): AtencionAgenteIa | null {
  if (v === null || v === undefined) return null;
  const o = v as { modo?: unknown; franjas?: unknown };
  if (o.modo === '24x7') return { modo: '24x7' };
  const franjas = o.modo === 'franjas' && Array.isArray(o.franjas)
    ? (o.franjas as { dia?: unknown; desde?: unknown; hasta?: unknown }[])
        .filter((f) => f && Number.isInteger(f.dia) && (f.dia as number) >= 0 && (f.dia as number) <= 6 && HORA.test(String(f.desde)) && HORA.test(String(f.hasta)) && String(f.desde) < String(f.hasta))
        .map((f) => ({ dia: f.dia as number, desde: String(f.desde), hasta: String(f.hasta) }))
    : [];
  if (franjas.length) return { modo: 'franjas', franjas };
  avisar('ia.horarios.atencionAgente no es 24x7 ni franjas válidas: la IA responde a cualquier hora.');
  return null;
}

/**
 * los datos del negocio que dice el agente: los publicados en «Datos del negocio» del CRM o, sin valor, los de
 * siempre (`IA_POR_DEFECTO.negocio`, los que estaban en `motor/negocio.ts`). Pura.
 */
export function datosDelNegocio(config: Pick<ConfiguracionIaEfectiva, 'negocio'> | null | undefined): { nombre: string; direccion: string; comoLlegar: string | null; telefono: string | null } {
  const c = config?.negocio;
  const d = IA_POR_DEFECTO.negocio;
  return {
    nombre: c?.nombre ?? d.nombre,
    direccion: c?.direccion ?? d.direccion,
    comoLlegar: c?.comoLlegar ?? d.comoLlegar,
    telefono: c?.telefono ?? d.telefono,
  };
}

/**
 * los interruptores del negocio (módulo IA del CRM, «Voz y fotos»), con su valor por defecto
 * (IA_POR_DEFECTO: los tres prendidos). Solo pueden APAGAR lo que el servidor tiene encendido (`AGENTE_VISION`,
 * `AGENTE_VOZ`, `AGENTE_VOZ_TRANSCRIPCION`); nunca lo prenden. Pura.
 */
export function interruptoresDeVoz(
  config: Pick<ConfiguracionIaEfectiva, 'voz'>,
  soloPanel: { fotos?: boolean; transcribir?: boolean; voz?: boolean } = {},
): { leerFotos: boolean; transcribir: boolean; responderConVoz: boolean } {
  const v = config.voz;
  // 195: con la variable del servidor en «panel», el conmutador publicado ENCIENDE: sin valor publicado, apagado.
  const valor = (publicado: boolean | null | undefined, porDefecto: boolean, estricto?: boolean) => publicado ?? (estricto ? false : porDefecto);
  return {
    leerFotos: valor(v.leerFotos, IA_POR_DEFECTO.voz.leerFotos, soloPanel.fotos),
    transcribir: valor(v.transcripcion, IA_POR_DEFECTO.voz.transcripcion, soloPanel.transcribir),
    responderConVoz: valor(v.responderConVoz, IA_POR_DEFECTO.voz.responderConVoz, soloPanel.voz),
  };
}

/** un nombre que no es solo letras y espacios no se usa (el CRM ya lo valida; esto es por si acaso). Pura. */
function nombreValido(nombre: string | null, avisar: (t: string) => void): string | null {
  if (nombre === null) return null;
  if (/^\p{L}[\p{L} '-]*$/u.test(nombre)) return nombre;
  avisar('ia.comportamiento.nombreAsistente no es un nombre: la asistente va sin nombre propio.');
  return null;
}

/**
 * ¿el protocolo `clave` pasa la conversación a una persona y deja a la IA sin responder en ella? Lo dice el CRM
 * (`detieneIa`, de la versión publicada: cambia al publicar, sin código); si el CRM no lo dice, IA_POR_DEFECTO
 * (`pasaAPersona` y no `sigueAtendiendo`; desde el cambio de decisión, ningún protocolo por defecto). Pura.
 */
export function protocoloDetieneIa(config: Pick<ConfiguracionIaEfectiva, 'protocolosQueDetienen'> | null | undefined, clave: string): boolean {
  if (config?.protocolosQueDetienen) return config.protocolosQueDetienen.includes(clave);
  const p = IA_POR_DEFECTO.elementos.servicio.find((x) => x.clave === clave);
  return Boolean(p && p.activo && p.datos.pasaAPersona && !p.datos.sigueAtendiendo);
}

/**
 * El «cuándo aplica» de cada servicio (`ia/servicios`) y los temas de las reglas (`reglas`), del índice que se
 * guardó con la configuración (`{ servicios, reglas }`). Pura.
 */
export function conCuandoAplica(configBase: ConfiguracionIaEfectiva, indice: unknown): ConfiguracionIaEfectiva {
  const reglas = (indice as { reglas?: unknown } | null)?.reglas;
  const temas = Array.isArray(reglas) ? [...new Set(reglas.map((r) => (r as { tema?: unknown })?.tema).filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map((t) => t.trim().slice(0, 60)))].slice(0, 40) : [];
  const config = temas.length ? { ...configBase, temasReglas: temas } : configBase;
  const lista = (indice as { servicios?: unknown } | null)?.servicios;
  if (!Array.isArray(lista)) return config;
  const leidos = lista
    .filter((p): p is { clave: string; nombre: string; cuandoAplica?: unknown } => Boolean(p) && typeof (p as { clave?: unknown }).clave === 'string' && typeof (p as { nombre?: unknown }).nombre === 'string')
    .map((p) => ({ clave: p.clave.slice(0, 60), nombre: p.nombre.slice(0, 80), cuandoAplica: typeof p.cuandoAplica === 'string' ? p.cuandoAplica.slice(0, 300) : null }));
  return leidos.length ? { ...config, servicios: leidos } : config;
}

/** @deprecated el comportamiento ya no se agrega al final; arma el prompt `armarPrompt` (cerebro/instrucciones.ts). */
export function indicacionesDelNegocio(c: ConfiguracionIaEfectiva['comportamiento']): string | null {
  const partes = [
    c.identidad ? `Identidad y tono: ${c.identidad}` : null,
    c.asesorar ? `Cómo asesorar: ${c.asesorar}` : null,
    c.agendar ? `Cómo llevar a agendar: ${c.agendar}` : null,
    c.nuncaHacer ? `Nunca hagas: ${c.nuncaHacer}` : null,
  ].filter((x): x is string => x !== null);
  return partes.length ? ['Indicaciones del negocio:', ...partes.map((p) => `- ${p}`)].join('\n') : null;
}

/** Lo que el agente necesita del CRM para leerla (`CrmInterno.configuracionIa` e `iaServicios`). */
export interface FuenteConfiguracionIa {
  configuracionIa(estado: EstadoConfiguracionIa, etag: string | null): Promise<{ estado: 304 } | { estado: 200; cuerpo: unknown; etag: string | null }>;
  iaServicios?(filtro: { estado?: EstadoConfiguracionIa }): Promise<unknown>;
  /** Las reglas activas (`reglas`), para los temas del índice. */
  agenteReglas?(tema: string): Promise<unknown>;
}

/** El índice que acompaña a la configuración: los servicios (con «cuándo aplica») y las reglas. Nunca lanza. */
async function leerIndice(fuente: FuenteConfiguracionIa, estado: EstadoConfiguracionIa): Promise<{ servicios: unknown; reglas: unknown }> {
  const [p, r] = await Promise.all([
    fuente.iaServicios ? fuente.iaServicios({ estado }).catch(() => null) : Promise.resolve(null),
    fuente.agenteReglas ? fuente.agenteReglas('').catch(() => null) : Promise.resolve(null),
  ]);
  return { servicios: (p as { servicios?: unknown } | null)?.servicios ?? null, reglas: (r as { reglas?: unknown } | null)?.reglas ?? null };
}

/** Dónde se guarda la última publicada leída (para un reinicio sin CRM). En producción, la base del agente. */
export interface AlmacenConfiguracionIa {
  leer(): Promise<{ cuerpo: unknown; indice: unknown; etag: string | null } | null>;
  guardar(valor: { cuerpo: unknown; indice: unknown; etag: string | null }): Promise<void>;
}

/** La caché en la base del agente (`config_ia_cache`, una sola fila). Nunca lanza. */
export class AlmacenConfiguracionIaPg implements AlmacenConfiguracionIa {
  constructor(private readonly db: { pool: { query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> } }) {}

  async leer(): Promise<{ cuerpo: unknown; indice: unknown; etag: string | null } | null> {
    try {
      const r = await this.db.pool.query('SELECT cuerpo, indice, etag FROM config_ia_cache WHERE id = 1');
      const f = r.rows[0];
      return f ? { cuerpo: f['cuerpo'], indice: f['indice'] ?? null, etag: typeof f['etag'] === 'string' ? f['etag'] : null } : null;
    } catch {
      return null;
    }
  }

  async guardar(valor: { cuerpo: unknown; indice: unknown; etag: string | null }): Promise<void> {
    try {
      await this.db.pool.query(
        'INSERT INTO config_ia_cache (id, cuerpo, indice, etag, guardada_en) VALUES (1, $1, $2, $3, now()) ON CONFLICT (id) DO UPDATE SET cuerpo = EXCLUDED.cuerpo, indice = EXCLUDED.indice, etag = EXCLUDED.etag, guardada_en = now()',
        [JSON.stringify(valor.cuerpo), JSON.stringify(valor.indice ?? null), valor.etag],
      );
    } catch {
      // Sin la base, la caché queda solo en memoria.
    }
  }
}

/** Cada cuánto se reintenta leer cuando `/contexto` no trae la marca `ia` y no hay caché. */
const REINTENTO_SIN_MARCA_MS = 60_000;
/** Tras un fallo del CRM, cuánto se sigue con la caché antes de volver a intentar. */
const REINTENTO_TRAS_FALLO_MS = 30_000;

/** La caché de la configuración publicada, renovada cuando cambia la versión que trae `/contexto`. Nunca lanza. */
export class ConfiguracionIaEnCaliente {
  private _publicada: { config: ConfiguracionIaEfectiva; etag: string | null } | null = null;
  /** la huella de la marca de `/contexto` con que se leyó la última vez (`undefined`: un CRM que no la manda). */
  private huellaLeida: string | undefined = undefined;

  /** La última publicada; al cambiar, renueva lo de la operación que se usa fuera del turno (`operacionNegocio`). */
  private get publicada(): { config: ConfiguracionIaEfectiva; etag: string | null } | null {
    return this._publicada;
  }

  private set publicada(valor: { config: ConfiguracionIaEfectiva; etag: string | null } | null) {
    this._publicada = valor;
    aplicarOperacionNegocio(valor?.config ?? null);
    // 195: el seguimiento y «que siga la IA», como los decidió el negocio (también desde la caché).
    aplicarDecisionesDelCrm(valor?.config?.interruptores ?? null);
    aplicarTextosDelAgente(valor?.config ?? null, (a) => this.avisar(a));
  }
  private avisos = new Set<string>();
  private almacenLeido = false;
  private ultimoIntentoSinMarca = 0;
  /** Tras un fallo del CRM, no se reintenta en cada turno (cada intento espera el plazo). */
  private ultimoFallo = 0;

  constructor(
    private readonly fuente: FuenteConfiguracionIa | null,
    private readonly log: { warn(m: string): void } = { warn: () => undefined },
    private readonly almacen: AlmacenConfiguracionIa | null = null,
  ) {}

  /** La última publicada válida (o la de por defecto), sin pedir nada. */
  get actual(): ConfiguracionIaEfectiva {
    return this.publicada?.config ?? { ...CONFIGURACION_IA_POR_DEFECTO, origen: 'por_defecto' };
  }

  /** Para `/salud`: de dónde sale la configuración y, si es la de por defecto, el aviso. */
  get estado(): { origen: 'crm' | 'cache' | 'por_defecto'; version: number; aviso: string | null } {
    const c = this.actual;
    const origen = c.origen ?? 'por_defecto';
    return {
      origen,
      version: c.version,
      aviso: origen === 'por_defecto' ? 'El agente nunca leyó la configuración publicada en el CRM: usa sus textos por defecto.' : origen === 'cache' ? 'El CRM no respondió: el agente usa la última configuración que leyó.' : null,
    };
  }

  /**
   * Con la versión que trajo `/contexto` (o `null` si no la trajo): la renueva si cambió o si no hay caché.: también si
   * cambió la huella (`huella`, lo de la agenda que el agente lee por su cuenta: margen, caducidad, horario, festivos).
   */
  async paraLaVersion(version: number | null, huella?: string | null): Promise<ConfiguracionIaEfectiva> {
    await this.cargarDelAlmacen();
    if (!this.fuente) return this.actual;
    if (Date.now() - this.ultimoFallo < REINTENTO_TRAS_FALLO_MS) return this.actual;
    const mismaHuella = !huella || huella === this.huellaLeida;
    if (version !== null && mismaHuella && this.publicada?.config.origen === 'crm' && this.publicada.config.version === version) return this.publicada.config;
    if (huella) this.huellaLeida = huella;
    if (version === null) {
      // Un CRM sin la marca: se lee si nunca se leyó en este proceso, como mucho una vez por minuto.
      if (this.publicada?.config.origen === 'crm' || Date.now() - this.ultimoIntentoSinMarca < REINTENTO_SIN_MARCA_MS) return this.actual;
      this.ultimoIntentoSinMarca = Date.now();
    }
    return this.renovar(this.fuente);
  }

  /**
   * La publicada vigente, preguntando SIEMPRE al CRM con el ETag (304 si nada cambió): para «Prompt de la IA», que no tiene
   * un `/contexto` con la versión. Si el CRM no responde, la última.
   */
  async vigente(): Promise<ConfiguracionIaEfectiva> {
    await this.cargarDelAlmacen();
    if (!this.fuente) return this.actual;
    return this.renovar(this.fuente);
  }

  /**
   * la publicada al día ANTES de mandar una foto o una nota de voz a un proveedor (eso corre antes de `/contexto`):
   * pregunta al CRM con el ETag (304 si nada cambió), así un interruptor apagado y publicado vale desde el siguiente
   * mensaje. Tras un fallo del CRM no espera el plazo en cada mensaje: sigue con la última leída.
   */
  async alDia(): Promise<ConfiguracionIaEfectiva> {
    await this.cargarDelAlmacen();
    if (!this.fuente || Date.now() - this.ultimoFallo < REINTENTO_TRAS_FALLO_MS) return this.actual;
    return this.renovar(this.fuente);
  }

  /** Pide la publicada con el ETag y la guarda; si el CRM falla, sigue la última (origen `cache`). Nunca lanza. */
  private async renovar(fuente: FuenteConfiguracionIa): Promise<ConfiguracionIaEfectiva> {
    try {
      const r = await fuente.configuracionIa('publicada', this.publicada?.etag ?? null);
      if (r.estado === 304) {
        if (this.publicada) this.publicada = { ...this.publicada, config: { ...this.publicada.config, origen: 'crm' } };
        return this.actual;
      }
      const indice = await leerIndice(fuente, 'publicada');
      this.publicada = { config: { ...conCuandoAplica(leerConfiguracionIa(r.cuerpo, (a) => this.avisar(a)), indice), origen: 'crm' }, etag: r.etag };
      await this.almacen?.guardar({ cuerpo: r.cuerpo, indice, etag: r.etag });
    } catch (error) {
      this.ultimoFallo = Date.now();
      if (this.publicada) this.publicada = { ...this.publicada, config: { ...this.publicada.config, origen: 'cache' } };
      this.avisar(`No se pudo leer la configuración del módulo IA del CRM; sigue la última: ${String((error as Error)?.message ?? error).slice(0, 80)}`);
    }
    return this.actual;
  }

  /** El borrador o la publicada, sin caché (para «Qué ve el agente» y «Probar»). */
  async leer(estado: EstadoConfiguracionIa): Promise<ConfiguracionIaEfectiva> {
    if (!this.fuente) return { ...this.actual, estado };
    try {
      const r = await this.fuente.configuracionIa(estado, null);
      if (r.estado !== 200) return this.actual;
      const indice = await leerIndice(this.fuente, estado);
      return { ...conCuandoAplica(leerConfiguracionIa(r.cuerpo, (a) => this.avisar(a)), indice), origen: 'crm' };
    } catch {
      return { ...this.actual, estado };
    }
  }

  /** La última leída, guardada en la base (una vez por proceso): el respaldo tras un reinicio sin CRM. */
  private async cargarDelAlmacen(): Promise<void> {
    if (this.almacenLeido || !this.almacen) return;
    this.almacenLeido = true;
    if (this.publicada) return;
    const g = await this.almacen.leer();
    if (g) this.publicada = { config: { ...conCuandoAplica(leerConfiguracionIa(g.cuerpo, (a) => this.avisar(a)), g.indice), origen: 'cache' }, etag: g.etag };
  }

  private avisar(texto: string): void {
    if (this.avisos.has(texto) || this.avisos.size > 100) return;
    this.avisos.add(texto);
    this.log.warn(`Configuración del módulo IA: ${texto}`);
  }
}

/** la huella de la marca `ia` de `/contexto`, o `null` si no vino (un CRM anterior). Pura. */
export function huellaIaDelContexto(contexto: unknown): string | null {
  const h = (contexto as { ia?: { huella?: unknown } } | null)?.ia?.huella;
  return typeof h === 'string' && h.length > 0 && h.length <= 64 ? h : null;
}

/** La marca `ia` de la respuesta de `/contexto` (`version`), o `null` si no vino (un CRM anterior). Pura. */
export function versionIaDelContexto(contexto: unknown): number | null {
  const v = (contexto as { ia?: { version?: unknown } } | null)?.ia?.version;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
}
