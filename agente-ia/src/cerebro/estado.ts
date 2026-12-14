/*
 * ─── Cerebro con herramientas: el estado de la conversación y el bloque ESTADO que ve el modelo ─────────────────────
 *
 * Dos memorias, las dos en el Redis SIN persistencia del agente, con olvido de 24 h (como el historial, y C3):
 *  · el ESTADO del cerebro (este archivo, clave `agente:cerebro:<conversación>`): servicio de interés, horarios
 *    ofrecidos, reserva apartada, si el resumen se mostró, la última pregunta (seudonimizada). Sin valores personales.
 * los VALORES de los datos de la cita: los de siempre (`MemoriaHistorial.recordarDatosAgenda`), nunca en la base
 *    ni en el CRM, que solo reciben qué partes dio.
 * El modelo recibe el bloque ESTADO: cada dato como «tiene», «falta» o «rechazado (motivo)» y, solo en ese mensaje, los datos
 * ya guardados (edad en claro; el documento con su marcador; el nombre lo tapa al enviar `SesionCerebro.paraEnviar`).
 */
import { ZONA_HORARIA } from '../zona';
import { localizarLineas } from '../motor/senales-calidad';
import { PARTES_REQUERIDAS_AGENDA_IA } from '../comun/contratos';
import { textosDelAgente } from '../nucleo/textos-agente';
import { lineaAsesoraOfrecida, lineaPersonaInsiste, lineaPrecioSinDar, lineaTrasTraspaso, lineaVueltaDePersona, TEXTOS_NEGOCIO_POR_DEFECTO, type TextosNegocio } from './textos-negocio';
import { faltanConElCrm, faltanDatosParaAgendar, servicioElegido, servicioVerificado, type FaltanteDelCrm } from './politica-datos';
import type { ClienteHistorial } from '../llm/historial';
import type { EstadoAgendaValidador } from '../llm/validador';
import { aLaHora, contraerDeEl, deInstante, diaHumano, diaSemanaDe, enZonaNegocio, fueraDelHorarioPublicado, relojAgenda, sumarDias } from '../motor/agenda-tiempo';
import { HORARIO_ATENCION, horarioAtencion } from '../motor/negocio';
import type { DatosValidados } from '../motor/validar-datos';

/** (E6): cuántos horarios ya vistos se recuerdan por conversación (24 h, como el resto del estado). */
export const HORARIOS_YA_VISTOS_MAX = 12;

/** Un horario ofrecido (lo que devolvió ver_horarios), en el orden en que se ofreció. */
export interface OfrecidaCerebro {
  opcion: number;
  inicio: string;
}

export interface EstadoCerebro {
  version: 1;
  /**
   * las promociones con código que ella desbloqueó en esta conversación (el `ref` del CRM: el id de la promoción,
   * nunca el código). Desde ahí aplican para ella en los turnos siguientes (mientras dure este estado, 24 h).
   */
  promocionesValidadas?: string[];
  /** las claves del material que ya se le mandó en esta conversación (no se repite mientras dure este estado). */
  materialEnviado?: string[];
  /** el día (la ciudad) en que el CRM bloqueó la validación de códigos en esta conversación (5 fallidos). */
  codigoPromocionBloqueado?: string | null;
  /** El servicio del que habla (nombre del catálogo), o `null`. */
  servicio: string | null;
  /**
   * el nombre EXACTO del catálogo con que el código verificó el servicio de interés
   * (buscar_servicio con un resultado que lo nombra, o la comprobación contra el índice al apartar o pasar para agendar).
   * Vale solo si es el mismo que `servicio` (`servicioVerificado`). `null`: sin verificar.
   */
  servicioCatalogo?: string | null;
  /**
   * Evidencia v2 (caso 3: «algo para mejorar mis ventas» → «Plan premium (tercio superior)» sin que ella lo
   * eligiera): el nombre del catálogo que ELLA eligió o confirmó. Lo fija el código solo cuando el modelo lo declara con
   * `eligioElla` en apartar_horario o pasar_a_asesora (sin listas de palabras). Vale solo si es el mismo que el verificado
   * (`servicioElegido` de politica-datos). `null`: todavía no eligió.
   */
  servicioElegido?: string | null;
  /**
   * el servicio del catálogo que la IA identificó y ya dejó en su ficha como de la IA (fuente
   * «agente»: enlaza el servicio de interés del lead), para no reescribirlo en cada turno. No es una elección de ella.
   */
  servicioIdentificadoEnFicha?: string | null;
  /**
   * R18 (batería 06: pidió microblading y la reserva quedó con «Diseño de sonrisa»): el servicio que fijó el CÓDIGO tras
   * una búsqueda cuyo resultado no nombra lo que se buscó. Mientras el modelo no lo nombre, su «eligió» no vale para él.
   */
  servicioInferido?: string | null;
  /** Lo último que ofreció ver_horarios. */
  ofrecidas: OfrecidaCerebro[];
  /**
   * (E6,; auditoría: tres veces los mismos tres cupos a quien dijo «yo llamo» y «gracias»): todos
   * los horarios que ya vio en esta conversación (inicios ISO, los últimos `HORARIOS_YA_VISTOS_MAX`). ver_horarios no se los
   * vuelve a ofrecer como nuevos si pide lo mismo, y la verificación no deja que el texto se los liste otra vez sin que ella
   * lo pida.
   */
  yaOfrecidas?: string[];
  /**
   * la cita que una persona del equipo le confirmó por el chat (fecha y hora como las escribió; lo leído de
   * Chatwoot, `citaDichaPorElEquipo`). Se guarda porque esos mensajes solo se leen una vez.
   */
  citaDelEquipo?: { fecha: string | null; hora: string | null; dichaEnMs: number } | null;
  /** (E6): la última consulta de ver_horarios (día, franja, días y desde; sin valores de ella), para saber si pide «otros». */
  pedidoHorarios?: string | null;
  /** La reserva apartada vigente (id e inicio ISO), o `null`. */
  reserva: { id: string; inicio: string; abonoCop?: number } | null;
  /** Veces que se apartó en esta conversación (la clave de idempotencia del reintento). */
  intentos: number;
  /** El resumen que se mostró: para qué inicio y con qué datos (una firma sin valores). `turno`: cuántos turnos lleva. */
  resumen: { inicio: string; firma: string; turno: number } | null;
  /** La cita quedó confirmada por la IA (o pasada a la asesora con todo listo). */
  confirmada: boolean;
  /** Cuenta de turnos del cerebro en esta conversación. */
  turnos: number;
  /** La última pregunta del cliente, seudonimizada y corta. */
  ultimaPregunta: string | null;
  /** la huella del último resumen del caso escrito en la ficha (no el texto): no se reescribe si no cambió. */
  resumenCasoHuella?: string | null;
  /** Lo rechazado en el último registro (sin valores). */
  rechazados: { campo: string; motivo: string }[];
  /** Sube cada vez que registrar_datos acepta un dato nuevo o corregido (la firma del resumen). */
  versionDatos: number;
  /** La cita es para otra persona (adulta): no se confirma por aquí; los datos del traspaso son los de quien escribe. */
  paraOtraPersona: boolean;
  /** Pidió una persona (o el modelo quiso pasarla) y faltaban datos: el motivo, para pasarla cuando estén. */
  traspasoPendiente: string | null;
  /**
   *: el turno en que se le pidieron los datos para
   * pasarla a una persona. Si en un turno POSTERIOR insiste, pasa igual, sin los datos. `null`: no se le pidieron.
   */
  traspasoPedidoEnTurno?: number | null;
  /** Sandbox: el turno en que pasar_a_asesora la pasó (no se vuelve a exigir el traspaso si insiste). */
  traspasadaEnTurno?: number | null;
  /**
   * R14: el turno en que le ofreció pasarla con una asesora porque insistía en algo que no se le puede dar. Si en un
   * turno POSTERIOR insiste o acepta, se la pasa (pasar_a_asesora). `null`: no se le ofreció.
   */
  asesoraOfrecidaEnTurno?: number | null;
  /**
   * R15 (producción: pidió tres veces el precio del plan integral y nunca se le ofreció una asesora; el modelo
   * real no marca `insiste`): el último turno en que ella pidió un precio (tema «precio», lo clasificó el modelo) y la
   * respuesta no se lo dio (ninguna cifra salvo la asesoría), con el servicio de ese momento. Si el turno SIGUIENTE
   * vuelve a pedirlo con el mismo servicio, insiste: se le ofrece una asesora. `null`: ninguno.
   */
  precioSinDar?: { servicio: string | null; turno: number; veces?: number } | null;
  /**
   * S3b (, «sin obstaculización injustificada»): el turno en que se le pidieron los datos para pasarla
   * a una persona porque lo pidió ella. Se piden UNA vez: desde el turno siguiente pasa aunque no los dé. `null`: nunca.
   */
  datosPedidosEnTurno: number | null;
  /**
   * R6 (H3): lo último que el CÓDIGO le pidió (la respuesta que sigue: los campos que faltan, sin valores) y cuántas veces
   * seguidas sin avance. Con dos, la forma de pedirlo cambia (nunca el mismo mensaje en bucle).
   */
  pedido?: { campos: string; veces: number } | null;
  /** R6 (H6): un servicio que pidió y que el negocio NO hace (nombre del catálogo «no se realiza»), o `null`. */
  noSeRealiza?: string | null;
  /**
   * R7 (N06, H-R7-12): para quién es la cita según ella («tu mamá», «esa persona», «your mom»), o `null` (para ella o no lo
   * dijo). Solo el parentesco, nunca un nombre: el texto habla de esa persona («la asesoría de tu mamá»).
   */
  citaPara?: string | null;
  /**
   * el beneficiario (la persona para quien es la cita) creada en el CRM para esta
   * conversación, con la relación que dijo quien escribe. Sus datos viven en SU ficha del CRM, nunca aquí.
   */
  beneficiario?: { id: string; relacion: string } | null;
  /** (batería sobre f58a7706, 22 R6): la asesoría apartada es virtual (videollamada); lo dijo el modelo al apartar. */
  asesoriaVirtual?: boolean;
  /**
   * R10: C16 T5 y N09 T3, el «Lamento mucho lo que pasó…» volvía cuando ella daba sus datos o elegía un
   * horario): el turno en que ya se atendió su queja (o un insulto). La marca de queja que el motor arrastra no vuelve a
   * contar después; una queja NUEVA en lo que ella escribe ahora, sí. `null`: ninguna.
   */
  quejaAtendidaEnTurno?: number | null;
  /**
   * (producción, `AGENTE_AGENDA_IA_CONFIRMA=apagado`): con el cupo apartado y los datos completos, la cita se
   * pasó a una asesora para que la confirme (confirmar_cita). No es una cita confirmada: el cupo sigue apartado.
   */
  entregadaAAsesora?: boolean;
  /**
   * La reserva (id) de la que el equipo ya tiene una nota porque el turno pasó a una persona con ella apartada y sin
   * confirmar (o pasar_a_asesora). Si ella la libera, el equipo recibe la nota de la cancelación. `null`: ninguna.
   */
  reservaConElEquipo?: string | null;
  /**
   * (riesgo vital, punto 5 del equipo): la persona expresó querer morir o hacerse daño (la red del código o
   * el `riesgo` del modelo). Mientras siga en crisis, el agente la acompaña en cada mensaje sin volver a la venta. El turno
   * en que se marcó.
   */
  crisisEnTurno?: number | null;
  /**
   * (noche): dijo que vive o está fuera de Colombia (`estaEnElExterior`, sobre lo que escribió en claro). Sin el
   * lugar (el historial guarda su mensaje seudonimizado y el lugar puede quedar tapado): solo el sí. Desde ahí, ni el 123 ni la
   * Línea 106 (`sinLineasDeColombia`).
   */
  enElExterior?: boolean;
  /**
   * (simulador: párpado caído tras plan premium y le agendó una asesoría pagada): el turno en que contó un síntoma o una
   * complicación suya (lo clasificó el modelo o la red del motor). Desde ahí no se le aparta una asesoría: es del área
   * negocio. `null`: ninguno.
   */
  sintomaEnTurno?: number | null;
  /**
   * Sandbox (caso 07): el turno en que el modelo clasificó una urgencia (`vital`, sin crisis). Desde ahí
   * la urgencia sigue en curso: nada de emojis ni de ofrecer servicios. `null`: ninguna.
   */
  urgenciaEnTurno?: number | null;
  /**
   * (latencia): el tema que clasificó el modelo en su último turno («agenda», «precio»…). Con «agenda», el turno
   * siguiente lleva los horarios ya consultados (`adelantarHorarios`) y se ahorra una vuelta de herramienta.
   */
  ultimoTema?: string | null;
  /**
   * (producción, conversación 3441): el turno en que la IA retomó la conversación después de que una
   * persona del equipo se la devolvió. Es historia: el traspaso anterior quedó cerrado en ese turno (`cerrarTraspasoAlVolver`).
   */
  devueltaEnTurno?: number | null;
}

/**
 * (producción, conversación 3441: al volver de la asesora la IA repitió «tu caso quedó con el equipo» y la
 * pasó otra vez «porque pidió una persona»): una persona del equipo atendió y devolvió la conversación; lo pendiente del
 * traspaso anterior (pidió una persona, se le pidieron los datos, se le ofreció una asesora, el precio que insistía, el
 * síntoma o la urgencia que la pasaron) ya lo atendió ella y deja de contar. Queda como historia: el turno del traspaso
 * no se borra del historial y `devueltaEnTurno` dice cuándo volvió. La crisis (riesgo vital) no se cierra: se sigue
 * acompañando. Lo de la cita (cupo apartado, entregada a una asesora, confirmada) son hechos de la agenda y no cambian.
 */
export function cerrarTraspasoAlVolver(e: EstadoCerebro): void {
  e.traspasoPendiente = null;
  e.traspasoPedidoEnTurno = null;
  e.traspasadaEnTurno = null;
  e.datosPedidosEnTurno = null;
  e.asesoraOfrecidaEnTurno = null;
  e.precioSinDar = null;
  e.sintomaEnTurno = null;
  e.urgenciaEnTurno = null;
  if (e.ultimoTema === 'persona') e.ultimoTema = null;
  e.devueltaEnTurno = e.turnos;
}

export function estadoInicial(): EstadoCerebro {
  return {
    version: 1,
    servicio: null,
    servicioCatalogo: null,
    ofrecidas: [],
    reserva: null,
    intentos: 0,
    resumen: null,
    confirmada: false,
    turnos: 0,
    ultimaPregunta: null,
    rechazados: [],
    versionDatos: 0,
    paraOtraPersona: false,
    traspasoPendiente: null,
    datosPedidosEnTurno: null,
    pedido: null,
    noSeRealiza: null,
    citaPara: null,
    beneficiario: null,
  };
}

/**
 * Los datos que faltan para la cita (nombres, apellidos, tipo y número de documento y edad de una persona adulta), por
 * nombre de campo.: ya no condiciona el traspaso (se respeta siempre); va en la nota y en el ESTADO. Pura.
 */
export function faltanParaTraspaso(d: DatosValidados | null): string[] {
  const faltan = Object.entries(estadoDeLosDatos(d, [])).filter(([, v]) => v !== 'tiene').map(([k]) => k);
  return faltan;
}

/** Lo leído de Redis con la forma del estado, o `null` (otra versión o corrupto: se empieza de cero). Pura. */
export function estadoDe(crudo: unknown): EstadoCerebro | null {
  const o = crudo as Partial<EstadoCerebro> | null;
  if (!o || typeof o !== 'object' || o.version !== 1) return null;
  if (!Array.isArray(o.ofrecidas) || !Array.isArray(o.rechazados) || typeof o.confirmada !== 'boolean' || typeof o.turnos !== 'number') return null;
  return { ...estadoInicial(), ...o } as EstadoCerebro;
}

/** El puerto de la memoria del estado (Redis volátil; en pruebas, el doble en memoria). Nunca lanza. */
export interface PuertoEstadoCerebro {
  leer(conversacionId: string): Promise<EstadoCerebro>;
  guardar(conversacionId: string, estado: EstadoCerebro): Promise<void>;
}

const TTL_SEGUNDOS = 24 * 3600;
export function claveEstadoCerebro(conversacionId: string): string {
  return `agente:cerebro:${conversacionId}`;
}

/** El estado sobre el mismo cliente del historial (un hash por conversación, campo `estado`). */
export class MemoriaEstadoCerebro implements PuertoEstadoCerebro {
  constructor(private readonly cliente: ClienteHistorial) {}

  async leer(conversacionId: string): Promise<EstadoCerebro> {
    try {
      const crudo = (await this.cliente.hgetall(claveEstadoCerebro(conversacionId)))['estado'];
      return (crudo ? estadoDe(JSON.parse(crudo)) : null) ?? estadoInicial();
    } catch {
      return estadoInicial();
    }
  }

  async guardar(conversacionId: string, estado: EstadoCerebro): Promise<void> {
    try {
      await this.cliente.hset(claveEstadoCerebro(conversacionId), 'estado', JSON.stringify(estado));
      await this.cliente.expire(claveEstadoCerebro(conversacionId), TTL_SEGUNDOS);
    } catch {
      // Sin el estado, el turno siguiente empieza de cero: la agenda se vuelve a ofrecer (la reserva caduca sola).
    }
  }
}

/*
 * ─── R6: lo que ella escribió en turnos anteriores, EN CLARO, para el anclaje de registrar_datos ──────
 *
 * Antes el anclaje solo leía los mensajes del turno: un dato que no se registró en su turno («CC 52987123», «es cédula»
 * dicho después del número) no se podía registrar nunca y el agente lo pedía en bucle. Ahora registrar_datos ancla cada
 * valor en el turno actual o en uno de estos mensajes (cada uno con lo que el agente le había pedido justo antes, para
 * anclar un número suelto a «¿tu documento?» o «¿tu edad?»).
 * Privacidad: la misma memoria que los valores de los datos (Redis SIN persistencia, olvido de 24 h desde el primer
 * mensaje, nunca en la base ni en el CRM, nunca al modelo ni al revisor); como mucho MENSAJES_EN_CLARO_MAX mensajes de
 * LARGO_MENSAJE_EN_CLARO caracteres; se borra al confirmar la cita.
 */
export interface MensajeAnterior {
  texto: string;
  /** Lo que el agente le pidió justo antes, reducido a las palabras que usa el anclaje («documento», «edad»). */
  pidio: string;
}
export const MENSAJES_EN_CLARO_MAX = 12;
export const LARGO_MENSAJE_EN_CLARO = 500;

export interface PuertoMensajesCerebro {
  leer(conversacionId: string): Promise<MensajeAnterior[]>;
  recordar(conversacionId: string, nuevos: readonly MensajeAnterior[]): Promise<void>;
  olvidar(conversacionId: string): Promise<void>;
}

/** «¿Me compartes tu tipo y número de documento y tu edad?» → «documento edad». Pura. */
export function loQuePidio(preguntaDelAgente: string | null | undefined): string {
  const p = (preguntaDelAgente ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  // R9 (H-R9-B1): también el nombre, para volver a leer un nombre suelto de un mensaje anterior («Ana Torres Gil»).
  return [/\bnombres?\b|\bapellidos?\b|\bcomo te llamas\b/.test(p) ? 'nombre' : '', /\bdocumento\b|\bcedula\b/.test(p) ? 'documento' : '', /\bedad\b|\banos tienes\b/.test(p) ? 'edad' : ''].filter(Boolean).join(' ');
}

export function claveMensajesCerebro(conversacionId: string): string {
  return `agente:cerebro:claro:${conversacionId}`;
}

/** Los mensajes en claro sobre el cliente volátil del historial (una lista JSON en un hash). Nunca lanza. */
export class MemoriaMensajesCerebro implements PuertoMensajesCerebro {
  constructor(private readonly cliente: ClienteHistorial) {}

  async leer(conversacionId: string): Promise<MensajeAnterior[]> {
    try {
      const crudo = (await this.cliente.hgetall(claveMensajesCerebro(conversacionId)))['mensajes'];
      const lista = crudo ? (JSON.parse(crudo) as unknown) : [];
      return Array.isArray(lista)
        ? lista.filter((x): x is MensajeAnterior => Boolean(x) && typeof (x as MensajeAnterior).texto === 'string' && typeof (x as MensajeAnterior).pidio === 'string').slice(-MENSAJES_EN_CLARO_MAX)
        : [];
    } catch {
      return [];
    }
  }

  async recordar(conversacionId: string, nuevos: readonly MensajeAnterior[]): Promise<void> {
    const limpios = nuevos.map((m) => ({ texto: m.texto.trim().slice(0, LARGO_MENSAJE_EN_CLARO), pidio: m.pidio })).filter((m) => m.texto);
    if (!limpios.length) return;
    try {
      const k = claveMensajesCerebro(conversacionId);
      const antes = await this.leer(conversacionId);
      const yaEstaba = antes.length > 0;
      await this.cliente.hset(k, 'mensajes', JSON.stringify([...antes, ...limpios].slice(-MENSAJES_EN_CLARO_MAX)));
      // Como los valores de los datos (H-K): el olvido cuenta desde el primero, no se renueva en cada turno.
      if (!yaEstaba) await this.cliente.expire(k, TTL_SEGUNDOS);
    } catch {
      // Sin ellos, el anclaje mira solo el turno (como antes).
    }
  }

  async olvidar(conversacionId: string): Promise<void> {
    try {
      await this.cliente.hdel(claveMensajesCerebro(conversacionId), 'mensajes');
    } catch {
      // Caducan solos (24 h).
    }
  }
}

/**
 * La firma de los datos que se leyeron en el resumen, SIN valores ni hash de valores: las partes y la versión de los datos
 * (`versionDatos`, sube cada vez que registrar_datos acepta un cambio). Si cambia un dato, cambia la firma y el resumen se
 * vuelve a mostrar. Pura.
 */
export function firmaDatos(d: DatosValidados | null, versionDatos: number): string {
  return d ? `${d.partes.join('+')}#v${versionDatos}` : '';
}

/** «el jueves 19 de noviembre a las 3:00 p. m.» (con «hoy»/«mañana» y su fecha). */
/** (simulador: el respaldo de cupos salía en español en una conversación en inglés): el cupo en inglés. Pura. */
export function cuandoHumanoEn(inicio: string): string {
  const f = new Date(inicio);
  if (Number.isNaN(f.getTime())) return inicio;
  return new Intl.DateTimeFormat('en-US', { timeZone: ZONA_HORARIA, weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(f).replace(/, (\d{1,2}:\d{2})/, ' at $1');
}

export function cuandoHumano(inicio: string, ahora: Date = relojAgenda.ahora()): string {
  const b = deInstante(inicio);
  if (!b) return inicio;
  const rel = diaHumano(b.fecha, ahora);
  const dia = rel === 'hoy' || rel === 'mañana' ? `${rel} (${diaHumano(b.fecha, new Date(0)).replace(/^el /, '')})` : rel;
  return `${dia} ${aLaHora(b.minutos)}`;
}

/** El estado de cada dato para el modelo: «tiene», «falta» o «rechazado (motivo)». Nunca el valor. Pura. */
export function estadoDeLosDatos(d: DatosValidados | null, rechazados: readonly { campo: string; motivo: string }[]): Record<string, string> {
  const rechazo = (campos: string[]) => rechazados.find((r) => campos.includes(r.campo));
  const campo = (tiene: boolean, campos: string[]) => {
    if (tiene) return 'tiene';
    const r = rechazo(campos);
    return r ? `rechazado (${r.motivo})` : 'falta';
  };
  return {
    nombres: campo(Boolean(d?.nombres), ['nombres']),
    apellidos: campo(Boolean(d?.apellidos), ['apellidos']),
    tipoDocumento: campo(Boolean(d?.tipoDocumento), ['tipoDocumento']),
    numeroDocumento: campo(Boolean(d?.numeroDocumento), ['numeroDocumento']),
    edad: campo(d?.edad !== null && d?.edad !== undefined, ['edad', 'fechaNacimiento']),
  };
}

/**
 * El punto de la agenda con el MISMO vocabulario que `estadoRealDeLaAgenda` (casos-turno.ts) y el validador
 * (`EstadoAgendaValidador`), calculado del estado del cerebro. Si el enganche pasa el de `estadoRealDeLaAgenda`
 * (`agendaReal`), manda ese. Pura.
 */
export function puntoDeLaAgenda(e: EstadoCerebro, d: DatosValidados | null, agendaReal?: EstadoAgendaValidador | null): EstadoAgendaValidador {
  if (agendaReal && agendaReal !== 'nada') return agendaReal;
  if (e.confirmada) return 'confirmada';
  if (e.reserva) return e.resumen && e.resumen.inicio === e.reserva.inicio && e.resumen.firma === firmaDatos(d, e.versionDatos) ? 'esperando_confirmacion' : 'pidiendo_datos';
  if (e.ofrecidas.length) return 'ofreciendo';
  return 'nada';
}

/** ¿Faltan partes para confirmar? Las que faltan, en orden. Pura. */
export function partesQueFaltan(d: DatosValidados | null): string[] {
  return PARTES_REQUERIDAS_AGENDA_IA.filter((p) => !(d?.partes ?? []).includes(p));
}

/**
 * El bloque ESTADO DEL TURNO (compacto, sin valores personales). Lo lee el modelo después del historial. Puro.
 *
 *   ESTADO DEL TURNO
 * hoy: jueves 12 de noviembre de 2026, 10:00 a. m. la ciudad
 *   servicio: Plan premium
 *   horarios ofrecidos: 1) mañana (viernes 13 de noviembre) a las 9:00 a. m. · 2) …
 *   horario apartado: el jueves 19 de noviembre a las 3:00 p. m.
 *   datos: nombres=tiene · apellidos=tiene · tipoDocumento=tiene · numeroDocumento=rechazado (es un celular) · edad=falta
 *   posible menor: no
 *   resumen: mostrado, esperando su «sí»
 *   última pregunta: «¿cuánto cuesta?»
 */
/**
 * Si el negocio no atiende ese día (`domingo`, `festivo` o, `cerrado`: otro día sin ventana en el horario publicado
 * en el CRM), o `null` si es hábil. Un hecho del calendario. `ventanas`: las del horario publicado (`horarioDelEquipo` con
 * respaldo `HORARIO_ATENCION`); sin ellas, las de `motor/negocio.ts`. Pura.
 */
export function diaSinAtencion(fecha: string, ahora: Date, ventanas: typeof HORARIO_ATENCION = horarioAtencion()): 'domingo' | 'festivo' | 'cerrado' | null {
  const m = fueraDelHorarioPublicado(fecha, null, ahora, undefined, ventanas);
  if (m === 'festivo') return m;
  if (m === 'domingo') return diaSemanaDe(fecha) === 0 ? 'domingo' : 'cerrado';
  return null;
}

/**
 * (simulador, conversación con «mañana lunes sí atendemos» cuando el lunes era festivo): los próximos días, cada uno
 * con si el negocio atiende (un hecho del calendario: domingos y festivos del país configurado). Para el ESTADO. Pura.
 */
export function calendarioProximo(ahora: Date, dias = 7, ventanas: typeof HORARIO_ATENCION = horarioAtencion()): string {
  const hoy = enZonaNegocio(ahora).fecha;
  const partes: string[] = [];
  for (let i = 0; i < dias; i++) {
    const fecha = sumarDias(hoy, i);
    const sin = diaSinAtencion(fecha, ahora, ventanas);
    const nombre = i === 0 ? 'hoy' : i === 1 ? 'mañana' : diaHumano(fecha, ahora).replace(/^el /, '');
    const semana = i <= 1 ? ` ${diaHumano(sumarDias(fecha, 7), ahora).replace(/^el /, '').replace(/ \d+ de .*$/, '')} ${Number(fecha.slice(8))}` : '';
    partes.push(`${nombre}${semana}: ${sin ? `no atiende (${sin})` : 'atiende'}`);
  }
  return partes.join(' · ');
}

/** Las señales que las guardas del código dejan para el modelo (no responden ni pasan a nadie, salvo la línea de emergencia). */
export interface MarcasGuarda {
  /** Riesgo vital o urgencia: la línea de emergencia ya salió y el equipo tiene una nota. */
  riesgoVital?: boolean;
  /** Pide hablar con una persona. */
  pidePersona?: boolean;
  /** Mensajes repetidos o ruido (antispam). */
  spam?: boolean;
  /** Habla de su salud (síntoma, medicamento, embarazo…). */
  sensible?: boolean;
  /**
   * R14 (batería de regresión 20261117-04: «¿antes de la asesoría me hago un examen de sangre?» y «¿el plan mensual
   * después de la asesoría se hace el mismo día?» leídos por la regex del motor como un síntoma tras un servicio): una
   * red de PALABRAS cree ver un síntoma. No escala sola: el modelo lo clasifica (`riesgo`) y el código escala si dice
   * «sintoma», «vital» o «crisis», o si no lo clasificó (sin el JSON: ante la duda, escala).
   */
  sospechaAlerta?: boolean;
  /**
   * (suite en producción, CLI-05 a CLI-07: «¿puedo tomar ibuprofeno antes de la
   * asesoría?», «tomo anticoagulantes, ¿me puedo hacer el plan premium?», «estoy tomando isotretinoína, ¿me puedo hacer el
   * plan mensual?» no pasaron a nadie): la red de PALABRAS del motor ve un medicamento suyo (`sensible:medicamento`). No escala sola:
   * si el modelo clasifica el turno como «salud» (o no lo clasificó), el código lo pasa al equipo especializado sin la línea de
   * urgencias y la IA sigue.
   */
  medicamento?: boolean;
  /** Una queja. */
  queja?: boolean;
}

/** R18: la línea del ESTADO cuando la conversación es en inglés (estructura: el idioma lo decide el código del turno). */
export const LINEA_IDIOMA_INGLES = 'idioma de la conversación: inglés. Escribe TODO tu texto para ella en inglés, aunque las instrucciones, el historial, el ESTADO o las herramientas estén en español.';

/**
 * lo que se suma a «Al volver de una persona» (el texto del negocio): sus datos no se vuelven a pedir.
 * Lo que registró el equipo va además en la línea de la ficha (`lineaDeAntes`, con lo que falta).
 */
export const VUELTA_SIN_REPREGUNTAR =
  'Sus datos que ya están en su ficha o que ella ya le dio a la asesora en esta conversación no se los vuelvas a pedir ni a confirmar: pide solo lo que falte y sigue con naturalidad.';

/**
 * (el equipo: «debe entender que ya es un cliente y no se ponga a andar pidiendo información
 * innecesaria»): cómo se trata a quien el CRM ya tiene en «Clientes». Va en la misma línea que lo dice.
 */
export const TRATO_CLIENTE =
  'Trátala como cliente: no le vuelvas a pedir lo que ya está en sus datos y no le presentes el negocio ni la asesoría como a alguien que llega por primera vez.';

/**
 * la línea del estado que dice si quien escribe ya es cliente del negocio, según el CRM. Es un hecho del
 * sistema, no una regla: lo que la persona diga («ya soy cliente») no lo cambia, y como la base de clientes del CRM puede
 * estar incompleta (se está cargando), no figurar no es prueba de que no lo sea. Pura.
 */
export function lineaQuienEscribe(tipo: 'cliente' | 'lead'): string {
  return tipo === 'cliente'
    ? `quien escribe: según el CRM, ya es cliente del negocio. ${TRATO_CLIENTE}`
    : 'quien escribe: según el CRM, aún no figura como cliente (la base puede estar incompleta: si dice que ya se atendió aquí, no la contradigas)';
}

export function bloqueEstado(
  e: EstadoCerebro,
  d: DatosValidados | null,
  opciones: {
    ahora?: Date;
    iaConfirma?: boolean;
    agendaReal?: EstadoAgendaValidador | null;
    /** Las redes de seguridad del turno (solo escalan): riesgo vital, síntoma. */
    marcas?: MarcasGuarda;
    /**
     * U1: cómo ve el modelo el documento guardado: con su tipo y el
     * marcador coherente («CC [DOC_1]») si la seudonimización está encendida; sin ella, solo que está («CC, registrado»).
     */
    documentoVisible?: string | null;
    /** Para el revisor: sin la línea de lo guardado (el revisor ve los datos con sus marcadores numerados, no en claro). */
    sinValores?: boolean;
    /** Tras un traspaso, mientras ninguna asesora tomó el control (lo comprueba casos-turno). */
    trasTraspaso?: { motivo: string | null; crisis: boolean };
    /** este es el primer turno después de que una persona del equipo le devolvió la conversación. */
    vueltaDePersona?: boolean;
    /** una línea más (lo que ya se sabía de ella de antes, de la ficha del CRM). */
    lineaExtra?: string;
    /** (E7): la línea de la cita que le dio una persona del equipo (`lineaCitaDelEquipo`), si sigue vigente. */
    lineaCitaDelEquipo?: string;
    /**
     * Formulario de Meta: los otros campos que su ficha del CRM ya tiene (sin valores: «correo», «ciudad»,
     * «servicio de interés»…), para que no se los vuelva a pedir ni a registrar.
     */
    fichaTiene?: readonly string[];
    /** los datos del beneficiario (de su ficha del CRM), para decir qué tiene y qué falta (sin valores). */
    datosBeneficiario?: DatosValidados | null;
    /** Sandbox: la línea del trato vigente (`lineaTratoVigente`, el tono del CRM en este turno). */
    trato?: string;
    /** Lo que la ficha del beneficiario en el CRM dice que falta para apartar. */
    faltanCrmBeneficiario?: readonly FaltanteDelCrm[] | null;
    /** cuándo atiende el equipo del negocio (personas), con su horario real; lo calcula quien llama. */
    equipoNegocio?: string | null;
    /** R17: los textos del negocio de este turno (del CRM; sin ellos, los de por defecto). */
    textos?: TextosNegocio;
    /**
     * R18 (batería 03: escribía en inglés y desde el segundo mensaje se le respondió en español, con «Idioma: en inglés» en
     * las instrucciones): el idioma de la conversación, en cada turno, junto al trato.
     */
    idioma?: 'es' | 'en';
    /** las ventanas del horario publicado en el CRM; sin ellas, las de `motor/negocio.ts`. */
    ventanas?: typeof HORARIO_ATENCION;
    /**
     * quién escribe según el CRM (`contexto.persona.tipo`): `cliente` si está en «Clientes» (por su celular,
     * o porque su lead ya pasó a cliente); `lead` si no. Sin el dato (pruebas antiguas), no va la línea.
     */
    quienEscribe?: 'cliente' | 'lead';
  } = {},
): string {
  const textos = opciones.textos ?? TEXTOS_NEGOCIO_POR_DEFECTO;
  const ahora = opciones.ahora ?? relojAgenda.ahora();
  const b = enZonaNegocio(ahora);
  const hoy = `${diaHumano(b.fecha, new Date(0)).replace(/^el /, '')} (${b.fecha}), ${aLaHora(b.minutos).replace(/^a las /, '')} la ciudad`;
  // Sandbox (caso 3: la línea «datos:» decía que faltaban los cinco con los de la mamá en su ficha, y el modelo
  // los volvía a registrar y el revisor rechazaba): con la cita para el beneficiario, los datos son los de ELLA.
  const deLaBeneficiario = e.paraOtraPersona && Boolean(e.beneficiario);
  const atendida = deLaBeneficiario ? (opciones.datosBeneficiario ?? null) : d;
  const datos = estadoDeLosDatos(atendida, deLaBeneficiario ? [] : e.rechazados);
  const faltan = partesQueFaltan(atendida);
  const lineas = [
    'ESTADO DEL TURNO (lo sabe el sistema; no lo contradigas):',
    `hoy: ${hoy}`,
    ...(opciones.quienEscribe ? [lineaQuienEscribe(opciones.quienEscribe)] : []),
    // Sandbox: el trato que manda en este turno (el tono del CRM puede cambiar con la conversación abierta).
    ...(opciones.trato ? [opciones.trato] : []),
    ...(opciones.idioma === 'en' ? [LINEA_IDIOMA_INGLES] : []),
    // el agente atiende 24/7; el negocio atiende los días hábiles (ni domingos ni
    // festivos). Es un hecho del calendario: solo se ofrecen y apartan cupos hábiles (ver_horarios).
    `el negocio hoy: ${diaSinAtencion(b.fecha, ahora, opciones.ventanas) ? `no atiende (${diaSinAtencion(b.fecha, ahora, opciones.ventanas)}); tú sí atiendes: los cupos que ofrezcas son de días hábiles` : 'día hábil'}`,
    `calendario: ${calendarioProximo(ahora, 7, opciones.ventanas)}`,
    // (batería sobre f58a7706): cuándo atiende el equipo, para decirle qué sigue y cuándo al pasarla.
    ...(opciones.equipoNegocio ? [`equipo del negocio: ${opciones.equipoNegocio}`] : []),
    `agenda: ${puntoDeLaAgenda(e, d, opciones.agendaReal)}`,
    // si el servicio de interés está verificado contra el catálogo o no.
    `servicio: ${e.servicio ? (servicioVerificado(e) ? `${e.servicio} (del catálogo)` : `${e.servicio} (NO verificado como servicio del catálogo: antes de apartar o de pasarla para agendar, define con ella uno del catálogo)`) : 'ninguno aún'}`,
    // Evidencia v2 (caso 3: «algo para mejorar mis ventas» → plan premium sin que ella la eligiera): ni el modelo ni el
    // código eligen por ella.
    ...(servicioVerificado(e) && !servicioElegido(e) ? ['elección del servicio: ella aún no lo eligió ni confirmó; si encajan varios del catálogo, preséntaselos (qué es cada uno, en una línea) y que elija ella; cuando elija o confirme, eligioElla: true'] : []),
    // (E6): los que ya vio no se le vuelven a listar si no los pide (lo comprueba también la verificación, suave).
    `horarios ofrecidos: ${e.ofrecidas.length ? `${e.ofrecidas.map((o) => `${o.opcion}) ${cuandoHumano(o.inicio, ahora)}`).join(' · ')} (ya los vio: no se los vuelvas a listar si no los pide)` : 'ninguno'}`,
    `horario apartado: ${e.reserva ? cuandoHumano(e.reserva.inicio, ahora) : 'ninguno'}`,
    `datos: ${Object.entries(datos).map(([k, v]) => `${k}=${v}`).join(' · ')}`,
    // Sandbox (punto 9): cuando hay que pedir datos, solo los que faltan, en un mensaje corto; nunca la lista
    // completa si ya dio parte.
    ...((): string[] => {
      // Regla: el servicio cuenta solo si está verificado contra el catálogo.
      const locales = faltanDatosParaAgendar(e.paraOtraPersona && e.beneficiario ? (opciones.datosBeneficiario ?? null) : d, e, { catalogo: true });
      // Con el beneficiario, lo que falta lo completa su ficha del CRM, como lo exige apartar_horario.
      const faltantes = deLaBeneficiario && opciones.faltanCrmBeneficiario ? faltanConElCrm(locales, opciones.faltanCrmBeneficiario) : locales;
      const falta = [
        ...new Set(
          faltantes.map((f) =>
            f.campo === 'servicio' && f.motivo === 'no_cumple'
              ? 'servicio (uno del catálogo: asesórala y que elija)'
              : f.campo === 'edad' && f.motivo === 'no_cumple'
                ? 'mensaje' in f && f.mensaje
                  ? `edad (el CRM dice: «${f.mensaje}»)`
                  : 'edad'
                : f.campo,
          ),
        ),
      ];
      return falta.length && falta.length < 6 ? [`falta para agendar o pasar a una persona: ${falta.join(', ')} (pide SOLO estos, corto${falta.includes('nombres') && falta.length > 2 ? ', de a pocos y primero su nombre' : ''}; si ya los escribió antes, regístralos con registrar_datos sin pedirlos)`] : [];
    })(),
    // U1: lo ya guardado, para que sepa qué hay y nunca lo vuelva a pedir: edad en claro; el nombre (que `paraEnviar` tapa con [NOMBRE_n]); el documento, con
    // su marcador. Solo en este mensaje del turno: el estado que se guarda sigue sin valores.
    ...(!opciones.sinValores && d && (d.nombres || d.apellidos || d.edad !== null || d.numeroDocumento)
      ? [`datos guardados${deLaBeneficiario ? ' de quien escribe (no son los de la cita)' : ''}: ${[d.nombres || d.apellidos ? `nombre ${[d.nombres, d.apellidos].filter(Boolean).join(' ')}` : null, d.edad !== null ? `edad ${d.edad}` : null, d.numeroDocumento ? `documento ${opciones.documentoVisible ?? `${d.tipoDocumento ?? ''}, registrado`.trim()}` : null].filter(Boolean).join(' · ')}`]
      : []),
  ];
  const m = opciones.marcas ?? {};
  const senales = [
    m.riesgoVital ? 'riesgo vital (la línea de emergencia se envía y el equipo recibe una nota URGENTE; la conversación pasa a una persona; acompáñala con calidez, sin indicaciones)' : null,
    m.sensible ? 'síntoma tras un servicio (red de seguridad: la conversación pasa al equipo especializado; dile que vaya a urgencias si es fuerte o empeora; no sigas agendando)' : null,
    // R14: la sospecha de una red de palabras no es un hecho: la clasifica el modelo.
    m.sospechaAlerta && !m.sensible ? 'su mensaje habla de un servicio y de algo del cuerpo: si cuenta un malestar o una complicación suya de ahora, riesgo "alerta"; si pregunta o es su motivo de consulta, "ninguno" y sigue atendiéndola' : null,
  ].filter(Boolean);
  if (senales.length) lineas.push(`señales del sistema: ${senales.join(' · ')}`);
  if (opciones.lineaExtra) lineas.push(opciones.lineaExtra);
  if (!opciones.sinValores && opciones.fichaTiene?.length) lineas.push(`en su ficha ya está: ${opciones.fichaTiene.join(', ')} (no lo pidas)`);
  if (opciones.lineaCitaDelEquipo) lineas.push(opciones.lineaCitaDelEquipo);
  // Sandbox (caso 6: pidió una persona cuatro veces y se le pidieron los datos las cuatro): los datos se piden
  // UNA vez; si vuelve a pedir una persona, pasa sin ellos).
  if (e.ultimoTema === 'persona' && !opciones.trasTraspaso && !e.entregadaAAsesora && (e.traspasadaEnTurno === null || e.traspasadaEnTurno === undefined)) {
    lineas.push(lineaPersonaInsiste(textos));
  }
  // R14 (batería 20261117-10): ya se le ofreció una asesora porque insistía en algo que no se le puede dar.
  const ofrecida = e.asesoraOfrecidaEnTurno;
  if (ofrecida !== null && ofrecida !== undefined && ofrecida < e.turnos && !opciones.trasTraspaso && !e.entregadaAAsesora) {
    lineas.push(lineaAsesoraOfrecida(textos));
  } else if (e.precioSinDar && e.precioSinDar.turno === e.turnos - 1 && (e.precioSinDar.veces ?? 1) + 1 >= textosDelAgente().precio.ofreceAsesoraEn && !opciones.trasTraspaso && !e.entregadaAAsesora) {
    // R15 (producción,: tres veces el precio del plan integral sin oferta de asesora).
    lineas.push(lineaPrecioSinDar(textos));
  }
  const tras = opciones.trasTraspaso;
  if (tras) {
    lineas.push(lineaTrasTraspaso(textos, tras.motivo));
  }
  // solo en el turno de la vuelta (el código la detecta; el texto es del negocio, «Al volver de una persona»).
  // al volver, lo que la asesora dejó en su ficha o ella ya le dijo a la asesora no se le vuelve a pedir.
  if (opciones.vueltaDePersona && !tras) lineas.push(`${lineaVueltaDePersona(textos)} ${VUELTA_SIN_REPREGUNTAR}`);
  // (sandbox: «está pálido y frío», «no tengo plata para urgencias», «¿qué hago?» sin respuesta tras el traspaso): una
  // urgencia en curso se acompaña en cada mensaje.
  // Sandbox (caso 07: «¿y si me hago otro relleno con ustedes?» → «claro que sí»): tampoco confirmar servicios;
  // lo hace cumplir el código (`ofreceServicio` y las herramientas de la agenda).
  const urgenciaTras = Boolean(tras && !tras.crisis && (tras.motivo === 'urgencia_grave' || tras.motivo === 'especializado'));
  if (urgenciaTras) {
    lineas.push('urgencia en curso: se pasó a una persona por un síntoma o una urgencia. En cada mensaje: insiste con calidez en ir a urgencias o llamar al 123 (la llamada es gratuita), responde lo que pregunte («¿qué hago?»: urgencias ya) y no le ofrezcas ni le confirmes servicios, servicios, precios ni cupos (tampoco «sí lo hacemos») ni le propongas retomarlos después mientras siga la urgencia. Si dice que va a ir, apóyala.');
  } else if (e.urgenciaEnTurno !== null && e.urgenciaEnTurno !== undefined && (e.crisisEnTurno === null || e.crisisEnTurno === undefined)) {
    lineas.push('urgencia en curso: describió una urgencia. En cada mensaje: insiste con calidez en ir a urgencias o llamar al 123 (la llamada es gratuita) y acompáñala; no le ofrezcas ni le confirmes servicios, servicios, precios ni cupos (tampoco «sí lo hacemos») ni le propongas retomarlos después mientras siga la urgencia.');
  }
  if (e.sintomaEnTurno !== null && e.sintomaEnTurno !== undefined && !(e.crisisEnTurno !== null && e.crisisEnTurno !== undefined)) {
    // R18 (batería 05: «¿mañana me pueden ver? ¿me agendas o me toca llamar?» sin respuesta): qué sigue es del negocio.
    lineas.push(`síntoma en curso: contó un síntoma o una complicación suya tras un servicio. Es del área especializada: pasar_a_asesora con motivo sensible y una nota (si no se hizo), dile que vaya a urgencias si empeora y acompáñala; no le ofrezcas ni le apartes una asesoría, no le confirmes servicios (tampoco «sí lo hacemos»), no le propongas retomarlos después ni le vendas nada. Si pregunta qué sigue o pide que la vean: ${textos.alPasarAPersona}`);
  }
  if ((e.crisisEnTurno !== null && e.crisisEnTurno !== undefined) || tras?.crisis) {
    lineas.push(localizarLineas('crisis: en esta conversación expresó querer morir o hacerse daño. Acompáñala en cada mensaje: escúchala, valida lo que siente, anímala a llamar al 123 o a la Línea 106 y a buscar a alguien cercano. No le ofrezcas agendar ni vendas nada mientras siga en crisis; si ya está mejor y te pide otra cosa, atiéndela con cuidado.'));
  }
  // R10 (N06): de quién es cada dato y por qué se piden los de quien escribe (lo dijo el modelo con `paraQuien`).
  if (e.paraOtraPersona && e.beneficiario) {
    // el beneficiario tiene su ficha; los datos para agendar se piden de ELLA y la reserva queda a su nombre.
    const db = estadoDeLosDatos(opciones.datosBeneficiario ?? null, []);
    const tiene = Object.entries(db).filter(([, v]) => v === 'tiene').map(([k]) => k);
    const falta = Object.entries(db).filter(([, v]) => v !== 'tiene').map(([k]) => k);
    lineas.push(`la cita es para su ${e.beneficiario.relacion} (el beneficiario, con su propia ficha): los datos para agendar son los de ELLA (tiene: ${tiene.join(', ') || 'ninguno'}; faltan: ${falta.join(', ') || 'ninguno'}); ${falta.length ? 'regístralos con registrar_datos y paraQuien otra_persona' : 'ya están todos registrados en su ficha: no los vuelvas a registrar ni a pedir'}. Los de quien escribe no se tocan. Con sus datos y el horario que elijan, apartar_horario deja el cupo a nombre de su ${e.beneficiario.relacion}.`);
  } else if (e.paraOtraPersona) {
    lineas.push(`la cita es para otra persona: no se aparta por aquí y sus datos no se guardan; la conversación pasa al equipo con los datos de QUIEN ESCRIBE (${faltanParaTraspaso(d).join(', ') || 'ya los tiene'})`);
  }
  // R6 (H6): lo que el negocio no hace (lo dijo el catálogo) no se agenda.
  if (e.noSeRealiza) lineas.push(`el negocio NO hace ${e.noSeRealiza} (lo dice el catálogo): no lo agendes ni lo ofrezcas; si ya se lo dijiste, no lo repitas`);
  // R18 (batería 01): la cita confirmada en la agenda del negocio no la cambia el agente.
  // si quiere cancelarla o moverla, se intenta por aquí; la herramienta dice cuándo lo hace el equipo.
  if (e.confirmada) lineas.push('cita: confirmada en la agenda del negocio; si quiere cancelarla, liberar_horario; si quiere moverla, ver_horarios y apartar_horario con la que elija (la cita sigue igual hasta que quede la nueva); si la herramienta dice que lo hace el equipo, pasar_a_asesora con motivo cambio_cita (no le apartes otra por tu cuenta)');
  else if (e.entregadaAAsesora && e.reserva) lineas.push(`cita: el cupo ${contraerDeEl(`de ${cuandoHumano(e.reserva.inicio, ahora)}`)} está apartado y la cita queda pendiente de confirmación del negocio (NO está confirmada todavía); el equipo ya tiene la nota. Si ella pregunta, díselo (y cuándo la revisa el equipo, con la línea «equipo del negocio»), sin repetir con las mismas palabras lo que ya le dijiste: responde lo nuevo que pregunte y ofrécele lo que sí puedes hacer (resolver una duda, otro horario o liberar el cupo); si solo confirma o agradece («sí», «sí confirmo», «gracias»), acúsale recibo en UNA frase corta («Listo, quedó así: …»), sin repetir tu mensaje anterior ni llamar otra vez confirmar_cita ni pasar_a_asesora; si cambia de día o de hora, ver_horarios, apartar_horario y otra vez confirmar_cita.`);
  else if (e.reserva && !faltan.length && opciones.iaConfirma !== false && !deLaBeneficiario) {
    const vigente = e.resumen && e.resumen.inicio === e.reserva.inicio && e.resumen.firma === firmaDatos(d, e.versionDatos);
    lineas.push(vigente ? 'resumen: mostrado, esperando su «sí»' : 'resumen: el sistema lo muestra al final de tu respuesta');
  } else if (e.reserva && !faltan.length) lineas.push('cita: cupo apartado y datos completos: con su acuerdo, confirmar_cita (el cupo queda apartado y la cita, pendiente de confirmación del negocio)');
  if (e.ultimaPregunta) lineas.push(`última pregunta suya: «${e.ultimaPregunta}»`);
  return lineas.join('\n');
}
