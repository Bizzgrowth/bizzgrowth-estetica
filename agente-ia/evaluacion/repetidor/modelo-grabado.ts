/**
 * Paso 0: el modelo falso del repetidor. Para cada llamada del agente devuelve lo que devolvió el modelo en la corrida en
 * vivo, sacado de la grabación, y anota de dónde salió (`OrigenLlamada`):
 *  · `grabada`: el texto literal que recibió el cliente (formato 1) o la respuesta exacta del modelo (formato 2);
 *  · `reconstruida`: lo que se deduce sin adivinar de las marcas del turno (qué herramientas llamó, el horario que apartó,
 *    el código con que el revisor rechazó);
 *  · `supuesta`: argumentos que la grabación no tiene y que se toman de lo que ella escribió (la consulta de
 *    `buscar_servicio`) o de la anotación del oro (`dice`: los datos que dio, como los extraería una asesora). Con
 *    `--estricto` no se suponen: cuentan como `sin_grabacion`;
 *  · `sin_grabacion`: no hay nada grabado para esa llamada. El modelo falso lo dice (lanza `SinGrabacion`) y el agente
 *    sigue por su camino de error, como si el modelo hubiera fallado. Nunca inventa un texto.
 * El formato 1 (R9) graba por turno: el texto final y las marcas, no cada llamada. El formato 2 lo graba `--en-vivo`.
 */
import { appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { INSTRUCCIONES_REVISOR } from '../../src/revisor/revisor';
import { AVISO_JSON_CORTADO, AVISO_SOLO_JSON } from '../../src/cerebro/afirmaciones';
import { afirmaCitaHecha, afirmaCupoApartado } from '../../src/revisor/respaldo';
import { AVISO_DATOS, DATOS_NEGOCIO } from '../../src/motor/negocio';
import { TEXTO_ALERTA_URGENCIAS } from '../../src/motor/reglas';
import { TEXTO_URGENCIAS_FUERA_DE_HORARIO, TEXTO_URGENCIAS_FUERA_DE_HORARIO_EN } from '../../src/turnos/horario';
import type { Herramienta, MensajeModelo, OpcionesModelo, PuertoModelo, RespuestaModelo } from '../../src/llm/cliente';
import type { ConversacionOro, DatosCita, Grabacion, LlamadaGrabada, LlamadaRepetida, OrigenLlamada, RolLlamada, TurnoGrabado } from './tipos';

export class SinGrabacion extends Error {
  constructor(mensaje: string) {
    super(`sin grabación: ${mensaje}`);
  }
}

/** Qué parte del agente hace la llamada, por lo que pide (no por el texto de ella). */
export function rolDeLlamada(mensajes: readonly MensajeModelo[], herramientas: readonly Herramienta[]): RolLlamada {
  const nombres = herramientas.map((h) => h.function.name);
  if (nombres.includes('registrar_datos')) return 'cerebro';
  if (nombres.includes('buscar_conocimiento')) return 'redaccion';
  if (!nombres.length && mensajes[0]?.role === 'system' && mensajes[0].content === INSTRUCCIONES_REVISOR) return 'revisor';
  return 'otro';
}

/**
 * Lo que el código añade siempre como párrafo propio: la línea de urgencias de un turno de salud (motor/reglas.ts y
 * turnos/horario.ts) y el cierre del resumen de la cita (motor/reglas.ts, motor/agenda-ia.ts), que el formato separa.
 */
const LINEAS_DEL_CODIGO: ReadonlySet<string> = new Set([TEXTO_ALERTA_URGENCIAS, TEXTO_URGENCIAS_FUERA_DE_HORARIO, TEXTO_URGENCIAS_FUERA_DE_HORARIO_EN, 'Si la cita es para otra persona, avísame y una asesora te ayuda 🌸'].map((t) => t.trim()));
/** El aviso de datos en inglés (`conocimiento/ingles.json`: la traducción del de `motor/negocio.ts`). */
const AVISO_DATOS_EN = /^By writing to us you accept our data policy:/;
/**
 * El aviso de datos con el texto de las grabaciones de R9: también lo
 * añadía el código, no el modelo. Sin quitarlo, el modelo falso lo devolvía como suyo y el código de hoy pegaba el nuevo
 * detrás (dos avisos en el mismo mensaje).
 */
const AVISO_DATOS_R9 = `Al escribirnos aceptas nuestra política de datos: ${DATOS_NEGOCIO.politicaDatos}`;
/** La oferta que escribe el código (`textoOfrecer` de motor/agenda-ia.ts): intro, la lista y la pregunta. */
const INTRO_OFERTA = /Tengo (?:estos tres|estos dos|este) espacios? para (?:tu|su) asesoría:$/;
const LISTA_OFERTA = /^(?:- El .+)(?:\n- El .+)*$/;
const PREGUNTA_OFERTA = /^(?:¿Cuál prefieres\?|¿Te queda bien\?)/;

/**
 * El texto grabado como lo escribiría el modelo: sin lo que el código añade siempre (el aviso de datos, en español o en
 * inglés) y, en el camino actual con una oferta de horarios en el turno, sin la oferta que pega el código (si no, el
 * código la volvería a pegar).
 */
export function textoParaElModelo(respuestas: readonly string[], opciones: { quitarOferta?: boolean } = {}): string {
  let parrafos = respuestas
    .join('\n\n')
    .split(/\n{2,}/)
    .filter((p) => p.trim() !== AVISO_DATOS.trim() && p.trim() !== AVISO_DATOS_R9 && !AVISO_DATOS_EN.test(p.trim()) && !LINEAS_DEL_CODIGO.has(p.trim()));
  if (opciones.quitarOferta) {
    const i = parrafos.findIndex((p, k) => INTRO_OFERTA.test(p.trim()) && LISTA_OFERTA.test((parrafos[k + 1] ?? '').trim()));
    if (i >= 0) {
      const fin = PREGUNTA_OFERTA.test((parrafos[i + 2] ?? '').trim()) ? i + 3 : i + 2;
      const sin = [...parrafos.slice(0, i), ...parrafos.slice(fin)];
      if (sin.join('').trim()) parrafos = sin;
    }
  }
  return parrafos.join('\n\n').trim();
}

const HERRAMIENTA = /^cerebro:herramienta=(.+)$/;
const OFRECIDA = /^agenda_ia:ofrecida=(.+)$/;
const INICIO = /^agenda_ia:inicio=(.+)$/;
const RECHAZO = /^revisor:rechazo=(\d+):([a-z_]+)(?:@(\d+))?(\/codigo)?$/;

/** Los veredictos del revisor-modelo de un turno, en orden, deducidos de sus marcas (los del código no llaman al modelo). */
export function veredictosDelTurno(flags: readonly string[]): { ok: boolean; problemas: { codigo: string; mensaje: number | null }[] }[] {
  const rondas = new Map<number, { codigo: string; mensaje: number | null; codigo_: boolean }[]>();
  for (const f of flags) {
    const m = RECHAZO.exec(f);
    if (!m) continue;
    const k = Number(m[1]);
    if (!rondas.has(k)) rondas.set(k, []);
    rondas.get(k)!.push({ codigo: m[2]!, mensaje: m[3] ? Number(m[3]) : null, codigo_: m[4] !== undefined });
  }
  const salida: { ok: boolean; problemas: { codigo: string; mensaje: number | null }[] }[] = [];
  for (const k of [...rondas.keys()].sort((a, b) => a - b)) {
    const delModelo = rondas.get(k)!.filter((p) => !p.codigo_);
    if (delModelo.length) salida.push({ ok: false, problemas: delModelo.map(({ codigo, mensaje }) => ({ codigo, mensaje })) });
  }
  const aprobo = flags.includes('revisor:ok') || flags.includes('revisor:regenerada');
  if (aprobo && !flags.includes('revisor:solo_codigo')) salida.push({ ok: true, problemas: [] });
  return salida;
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** El día (y la franja) que nombra «Hoy / Mañana / El lunes 23 de noviembre [en la mañana|tarde] no tengo espacios». */
export function diaPedidoSinEspacio(texto: string, ahoraMs: number): { dia: string; franja?: 'manana' | 'tarde' } | null {
  const m = /(?:^|\n)(Hoy|Mañana|El \S+ (\d{1,2}) de ([a-z]+))(?: en la (mañana|tarde))? no tengo espacios/.exec(texto);
  if (!m) return null;
  const hoy = new Date(ahoraMs - 5 * 3_600_000);
  let fecha: Date;
  if (m[1] === 'Hoy') fecha = hoy;
  else if (m[1] === 'Mañana') fecha = new Date(hoy.getTime() + 86_400_000);
  else {
    const mes = MESES.indexOf(m[3]!);
    if (mes < 0) return null;
    fecha = new Date(Date.UTC(hoy.getUTCFullYear() + (mes < hoy.getUTCMonth() ? 1 : 0), mes, Number(m[2])));
  }
  const dia = fecha.toISOString().slice(0, 10);
  return m[4] ? { dia, franja: m[4] === 'mañana' ? 'manana' : 'tarde' } : { dia };
}

/** Los motivos de la nota del camino actual (`MOTIVOS_MODELO` de llm/agente-llm.ts). */
const MOTIVOS_MODELO: readonly string[] = ['agendar', 'especializado', 'precio', 'queja', 'duda_sin_respuesta', 'otro'];

/** Argumentos que no están grabados pero reproducen lo grabado (`grabaciones/<fase>/hipotesis.json`). */
export interface Hipotesis {
  id: string;
  mensaje: number;
  herramienta: string;
  argumentos: Record<string, unknown>;
  porQue: string;
}

const MOTIVO_TRASPASO: Record<string, string> = { pide_humano: 'pide_persona', especializado: 'salud', queja: 'queja' };

interface EstadoMensaje {
  herramientasDadas: Set<string>;
  revisor: number;
  v2: number;
}

export class ModeloGrabado implements PuertoModelo {
  /** El mensaje del cliente que el agente está procesando (lo fija el repetidor antes de cada trabajo). */
  mensajeEnCurso = 0;
  readonly llamadas: LlamadaRepetida[] = [];
  private readonly estado = new Map<number, EstadoMensaje>();

  constructor(
    private readonly grabacion: Grabacion,
    private readonly oro: ConversacionOro | null,
    private readonly opciones: { estricto?: boolean; hipotesis?: readonly Hipotesis[] } = {},
  ) {}

  private st(): EstadoMensaje {
    let e = this.estado.get(this.mensajeEnCurso);
    if (!e) this.estado.set(this.mensajeEnCurso, (e = { herramientasDadas: new Set(), revisor: 0, v2: 0 }));
    return e;
  }

  private anotar(rol: RolLlamada, origen: OrigenLlamada, detalle: string): void {
    this.llamadas.push({ mensaje: this.mensajeEnCurso, rol, origen, detalle });
  }

  private sinGrabacion(rol: RolLlamada, detalle: string): never {
    this.anotar(rol, 'sin_grabacion', detalle);
    throw new SinGrabacion(`mensaje ${this.mensajeEnCurso}, ${rol}: ${detalle}`);
  }

  async completar(mensajes: MensajeModelo[], herramientas: Herramienta[], _plazo: AbortSignal, opciones: OpcionesModelo = {}): Promise<RespuestaModelo> {
    const rol = rolDeLlamada(mensajes, herramientas);
    if (this.grabacion.formato === 'oro-grabacion/2') {
      // R10 (F3): la petición «solo el JSON» del cerebro no existía al grabar: no consume ninguna llamada grabada.
      const ultimo = mensajes.at(-1);
      if (esReintentoJson(mensajes) && !this.siguienteEsReintentoGrabado()) return this.reintentoDelJson(rol, mensajes, ultimo?.content === AVISO_JSON_CORTADO);
      return this.deLlamadas(rol);
    }
    const turno = this.grabacion.turnos.find((t) => t.mensaje === this.mensajeEnCurso);
    if (!turno) return this.sinGrabacion(rol, 'el mensaje no tiene turno grabado');
    if (rol === 'revisor') return this.revisor(turno);
    if (rol === 'otro') return this.sinGrabacion(rol, 'llamada que no es del cerebro, del revisor ni de la redacción');
    if (turno.llamadasModelo === 0) return this.sinGrabacion(rol, 'en vivo este turno no llamó al modelo');
    if (!turno.respuestas.length) return this.sinGrabacion(rol, `en vivo este turno no respondió (${turno.estado}${turno.motivo ? `, ${turno.motivo}` : ''})`);
    if ((rol === 'cerebro' || rol === 'redaccion') && !opciones.cerrar) {
      const llamadas = this.herramientasPendientes(turno, rol);
      if (llamadas.length) {
        return {
          mensaje: { role: 'assistant', content: null, tool_calls: llamadas.map((l, i) => ({ id: `grab_${this.mensajeEnCurso}_${this.llamadas.length}_${i}`, type: 'function' as const, function: { name: l.nombre, arguments: JSON.stringify(l.argumentos) } })) },
          tokensEntrada: 0,
          tokensSalida: 0,
          finishReason: 'tool_calls',
        };
      }
    }
    const texto = textoParaElModelo(turno.respuestas, { quitarOferta: rol === 'redaccion' && turno.flags.some((f) => f.startsWith('agenda_ia:ofrecida=')) });
    this.anotar(rol, 'grabada', `texto de la respuesta (${texto.length} caracteres)`);
    return { mensaje: { role: 'assistant', content: texto }, tokensEntrada: 0, tokensSalida: 0, finishReason: 'stop' };
  }

  /** Formato 2: la siguiente llamada grabada de este mensaje, si es del mismo papel. */
  private deLlamadas(rol: RolLlamada): RespuestaModelo {
    const st = this.st();
    const delMensaje = (this.grabacion.llamadas ?? []).filter((l) => l.mensaje === this.mensajeEnCurso);
    const l: LlamadaGrabada | undefined = delMensaje[st.v2];
    if (!l) return this.sinGrabacion(rol, `la llamada ${st.v2 + 1} de este mensaje no está grabada (hay ${delMensaje.length})`);
    if (l.rol !== rol) return this.sinGrabacion(rol, `la llamada ${st.v2 + 1} grabada es de «${l.rol}»: la repetición se desvió`);
    st.v2 += 1;
    this.anotar(rol, 'grabada', `llamada ${st.v2} del mensaje`);
    return {
      mensaje: {
        role: 'assistant',
        content: l.contenido,
        ...(l.herramientas.length ? { tool_calls: l.herramientas.map((h, i) => ({ id: `grab_${this.mensajeEnCurso}_${st.v2}_${i}`, type: 'function' as const, function: { name: h.nombre, arguments: h.argumentos } })) } : {}),
      },
      tokensEntrada: 0,
      tokensSalida: 0,
      finishReason: l.finishReason,
    };
  }

  /** R10 (F3): una grabación hecha con el reintento tiene esa llamada (marcada): entonces se repite la grabada. */
  private siguienteEsReintentoGrabado(): boolean {
    const delMensaje = (this.grabacion.llamadas ?? []).filter((l) => l.mensaje === this.mensajeEnCurso);
    return delMensaje[this.st().v2]?.reintentoJson === true;
  }

  /**
   * R10 (F3): la respuesta a «solo el JSON», que la grabación no tiene. Se SUPONE la de un modelo que cumple: lo mismo que
   * acababa de escribir (el texto plano, o el «texto» de un JSON cortado), como JSON sin afirmaciones y con los indicadores
   * que le tocarían a ese texto (cupo y cita, con las redes del código); sin riesgo declarado. Si el texto mismo quedó
   * cortado (o no se puede leer), vuelve a llegar cortado. Con `--estricto`, sin grabación.
   */
  private reintentoDelJson(rol: RolLlamada, mensajes: readonly MensajeModelo[], cortado: boolean): RespuestaModelo {
    if (this.opciones.estricto) return this.sinGrabacion(rol, 'reintento «solo el JSON» (no grabado; --estricto no lo supone)');
    const st = this.st();
    const anterior = cortado ? ((this.grabacion.llamadas ?? []).filter((l) => l.mensaje === this.mensajeEnCurso)[st.v2 - 1]?.contenido ?? '') : (mensajes.at(-2)?.role === 'assistant' ? (mensajes.at(-2)?.content ?? '') : '');
    const texto = cortado ? textoDeUnaRespuestaCortada(anterior) : anterior.trim();
    if (!texto) {
      this.anotar(rol, 'supuesta', 'reintento «solo el JSON»: lo anterior no se puede leer; vuelve cortado');
      return { mensaje: { role: 'assistant', content: anterior }, tokensEntrada: 0, tokensSalida: 0, finishReason: 'length' };
    }
    this.anotar(rol, 'supuesta', `reintento «solo el JSON»: el mismo texto como JSON (${texto.length} caracteres)`);
    const cuerpo = { texto, afirmaciones: [], afirmaCupoApartado: afirmaCupoApartado(texto), afirmaCitaConfirmada: afirmaCitaHecha(texto) };
    return { mensaje: { role: 'assistant', content: JSON.stringify(cuerpo) }, tokensEntrada: 0, tokensSalida: 0, finishReason: 'stop' };
  }

  /** El veredicto del revisor-modelo de la ronda que toca, según las marcas del turno. */
  private revisor(turno: TurnoGrabado): RespuestaModelo {
    const st = this.st();
    const veredictos = veredictosDelTurno(turno.flags);
    const v = veredictos[st.revisor];
    if (!v) return this.sinGrabacion('revisor', `en vivo el revisor-modelo dio ${veredictos.length} veredicto(s) en este turno y esta es la llamada ${st.revisor + 1}`);
    st.revisor += 1;
    this.anotar('revisor', 'reconstruida', v.ok ? 'aprobó (marca revisor:ok)' : `rechazó: ${v.problemas.map((p) => p.codigo).join(', ')} (marcas revisor:rechazo; sin el detalle)`);
    const cuerpo = v.ok ? { ok: true } : { ok: false, problemas: v.problemas.map((p) => ({ codigo: p.codigo, mensaje: p.mensaje, detalle: '' })), correcciones: [] };
    return { mensaje: { role: 'assistant', content: JSON.stringify(cuerpo) }, tokensEntrada: 0, tokensSalida: 0, finishReason: 'stop' };
  }

  /** Lo que ella escribió en el turno del oro que contiene este mensaje (para las consultas supuestas). */
  private turnoDelOro(): { mensajes: string[]; dice: DatosCita | undefined; antes: DatosCita } {
    let n = 0;
    let antes: DatosCita = {};
    for (const t of this.oro?.turnos ?? []) {
      n += t.mensajes.length;
      if (this.mensajeEnCurso <= n) return { mensajes: t.mensajes, dice: t.dice, antes };
      antes = { ...antes, ...(t.dice ?? {}) };
    }
    const m = this.grabacion.mensajes.find((x) => x.n === this.mensajeEnCurso);
    return { mensajes: m ? [m.texto] : [], dice: undefined, antes };
  }

  /** Las herramientas que llamó el turno grabado: en el cerebro, sus marcas; en el camino actual, la nota y el traspaso. */
  private herramientasGrabadas(turno: TurnoGrabado, rol: RolLlamada): string[] {
    if (rol === 'cerebro') return [...new Set(turno.flags.map((f) => HERRAMIENTA.exec(f)?.[1]).filter((x): x is string => !!x))];
    if (!turno.flags.includes('llm')) return [];
    const salida: string[] = [];
    if (turno.flags.includes('marca_equipo') && MOTIVOS_MODELO.includes(turno.motivo ?? '')) salida.push('anotar_para_equipo');
    if (turno.motivo === 'pide_humano' && turno.estado === 'escalado') salida.push('pasar_a_persona');
    return salida;
  }

  /** Las herramientas que el turno grabado llamó y aún no se han devuelto, con sus argumentos (reconstruidos o supuestos). */
  private herramientasPendientes(turno: TurnoGrabado, rol: RolLlamada): { nombre: string; argumentos: Record<string, unknown> }[] {
    const st = this.st();
    const pendientes = this.herramientasGrabadas(turno, rol).filter((h) => !st.herramientasDadas.has(h));
    const salida: { nombre: string; argumentos: Record<string, unknown> }[] = [];
    for (const nombre of pendientes) {
      const hipotesis = this.opciones.hipotesis?.find((h) => h.id === this.grabacion.id && h.mensaje === turno.mensaje && h.herramienta === nombre);
      const a = hipotesis
        ? { argumentos: hipotesis.argumentos, origen: 'supuesta' as const, detalle: `hipótesis que reproduce la grabación: ${hipotesis.porQue}` }
        : this.argumentos(nombre, turno);
      if (a.origen === 'supuesta' && this.opciones.estricto) this.sinGrabacion(rol, `argumentos de ${nombre} (no grabados; --estricto no los supone)`);
      if (a.origen === 'sin_grabacion') this.sinGrabacion(rol, `argumentos de ${nombre}: ${a.detalle}`);
      this.anotar(rol, a.origen, `${nombre}(${JSON.stringify(a.argumentos)}): ${a.detalle}`);
      st.herramientasDadas.add(nombre);
      salida.push({ nombre, argumentos: a.argumentos });
    }
    return salida;
  }

  private argumentos(nombre: string, turno: TurnoGrabado): { argumentos: Record<string, unknown>; origen: OrigenLlamada; detalle: string } {
    const oro = this.turnoDelOro();
    const suyo = oro.mensajes.join(' ').trim();
    switch (nombre) {
      case 'ver_horarios': {
        // El código nombra el día que se le pidió a la herramienta cuando no hay espacios («Hoy en la mañana no tengo
        // espacios», `textoSinEspacio`): de ahí sale el día pedido.
        const pedido = diaPedidoSinEspacio(turno.respuestas.join('\n'), Date.now());
        if (pedido) return { argumentos: pedido, origen: 'reconstruida', detalle: 'el día que nombra su «… no tengo espacios»' };
        const dias = [...new Set(turno.flags.map((f) => OFRECIDA.exec(f)?.[1]?.slice(0, 10)).filter((x): x is string => !!x))];
        return dias.length === 1 ? { argumentos: { dia: dias[0] }, origen: 'reconstruida', detalle: 'el día de los horarios que ofreció' } : { argumentos: {}, origen: 'reconstruida', detalle: 'sin día (ofreció varios días)' };
      }
      case 'apartar_horario': {
        const inicio = turno.flags.map((f) => INICIO.exec(f)?.[1]).find((x): x is string => !!x);
        // En vivo la llamó y no apartó nada (el código la rechazó): la opción no está grabada y no cambia ese rechazo.
        if (!inicio) return { argumentos: { opcion: 1 }, origen: 'supuesta', detalle: 'en vivo no apartó (sin marca agenda_ia:inicio): opción no grabada' };
        const lista = this.ultimaOferta(turno.mensaje);
        const i = lista.indexOf(inicio);
        if (i < 0) return { argumentos: {}, origen: 'sin_grabacion', detalle: `el horario apartado (${inicio}) no está en la última lista ofrecida` };
        return { argumentos: { opcion: i + 1 }, origen: 'reconstruida', detalle: `apartó ${inicio}` };
      }
      case 'registrar_datos': {
        // El modelo ideal registra todo lo que ella dio hasta ahora (lo tiene en el historial), y marca la corrección.
        const todo: Record<string, unknown> = { ...oro.antes, ...(oro.dice ?? {}) };
        const corrige = Object.entries(oro.dice ?? {}).some(([k, v]) => k in oro.antes && (oro.antes as Record<string, unknown>)[k] !== v);
        if (corrige) todo['corrige'] = true;
        return Object.keys(todo).length
          ? { argumentos: todo, origen: 'supuesta', detalle: 'lo que dio hasta este turno (anotación «dice» del oro: un modelo que extrae bien)' }
          : { argumentos: {}, origen: 'supuesta', detalle: 'el oro no anota datos hasta este turno: sin argumentos' };
      }
      case 'buscar_servicio':
        return { argumentos: { consulta: suyo.slice(0, 200) }, origen: 'supuesta', detalle: 'la consulta con sus palabras' };
      case 'datos_negocio':
      case 'consultar_reglas':
        return { argumentos: { tema: suyo.slice(0, 200) }, origen: 'supuesta', detalle: 'el tema con sus palabras' };
      case 'confirmar_cita':
        return { argumentos: {}, origen: 'reconstruida', detalle: 'sin argumentos' };
      case 'pasar_a_asesora':
        return { argumentos: { motivo: MOTIVO_TRASPASO[turno.motivo ?? ''] ?? 'otro', resumen: 'Resumen no grabado en la verificación.' }, origen: 'supuesta', detalle: 'motivo por el motivo del turno; resumen no grabado' };
      case 'anotar_para_equipo':
        if (this.grabacion.camino === 'actual') return { argumentos: { motivo: turno.motivo ?? 'otro', resumen: 'Resumen no grabado en la verificación.' }, origen: 'reconstruida', detalle: 'motivo del turno con marca para el equipo; resumen no grabado' };
        return { argumentos: { tipo: turno.notas.some((n) => /queja/i.test(n)) ? 'queja' : 'pregunta', resumen: 'Resumen no grabado en la verificación.' }, origen: 'supuesta', detalle: 'tipo por la nota; resumen no grabado' };
      case 'pasar_a_persona':
        return { argumentos: { resumen: 'Resumen no grabado en la verificación.' }, origen: 'reconstruida', detalle: 'el turno pasó a una persona por su pedido; resumen no grabado' };
      default:
        return { argumentos: {}, origen: 'sin_grabacion', detalle: 'herramienta desconocida' };
    }
  }

  /** La última lista de horarios que vio antes de este mensaje (o, si no hay, la de este mismo turno). */
  private ultimaOferta(mensaje: number): string[] {
    const de = (t: TurnoGrabado) => t.flags.map((f) => OFRECIDA.exec(f)?.[1]).filter((x): x is string => !!x);
    const anteriores = this.grabacion.turnos.filter((t) => t.mensaje < mensaje && de(t).length).at(-1);
    if (anteriores) return de(anteriores);
    const este = this.grabacion.turnos.find((t) => t.mensaje === mensaje);
    return este ? de(este) : [];
  }
}

/** R10 (F3): ¿es esta petición la de «solo el JSON» del cerebro? Pura. */
export function esReintentoJson(mensajes: readonly MensajeModelo[]): boolean {
  const u = mensajes.at(-1);
  return u?.role === 'system' && (u.content === AVISO_SOLO_JSON || u.content === AVISO_JSON_CORTADO);
}

/**
 * R10 (F3): el texto de una respuesta que se cortó por `max_tokens`: el campo «texto» de un JSON cortado, si se cerró; un
 * texto plano que terminó una frase; si no, vacío (no se lee). Pura.
 */
export function textoDeUnaRespuestaCortada(crudo: string): string {
  const t = crudo.trim();
  if (t.startsWith('{')) {
    const m = /^\{\s*"texto"\s*:\s*"((?:[^"\\]|\\.)*)"/u.exec(t);
    if (!m) return '';
    try {
      return (JSON.parse(`"${m[1]}"`) as string).trim();
    } catch {
      return '';
    }
  }
  return /[.!?)🌸]$/u.test(t) ? t : '';
}

/** Un modelo que graba cada llamada (para `--en-vivo`): el formato 2 de la grabación. */
/** Textos de sistema ya escritos en `ORO_ENTRADAS` (se escriben una vez y luego solo su huella). */
const vistosEnEntradas = new Set<string>();

export class ModeloQueGraba implements PuertoModelo {
  mensajeEnCurso = 0;
  /** El id del oro (solo para `ORO_ENTRADAS`). */
  etiqueta = '';
  readonly grabadas: LlamadaGrabada[] = [];
  readonly llamadas: LlamadaRepetida[] = [];
  constructor(private readonly real: PuertoModelo) {}

  async completar(mensajes: MensajeModelo[], herramientas: Herramienta[], plazo: AbortSignal, opciones?: OpcionesModelo): Promise<RespuestaModelo> {
    const rol = rolDeLlamada(mensajes, herramientas);
    // R10: `ORO_ENTRADAS=<archivo.jsonl>` guarda lo que ve el modelo en cada llamada (para auditar la seudonimización).
    const destino = (process.env['ORO_ENTRADAS'] ?? '').trim();
    if (destino) {
      const ms = mensajes.map((m) => {
        const c = m.content ?? '';
        const h = createHash('sha1').update(c).digest('hex').slice(0, 12);
        if (m.role === 'system' && c.length > 2_000 && vistosEnEntradas.has(h)) return { role: m.role, huella: h };
        if (m.role === 'system' && c.length > 2_000) vistosEnEntradas.add(h);
        return { role: m.role, huella: h, content: c, ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}) };
      });
      appendFileSync(destino, `${JSON.stringify({ id: this.etiqueta, mensaje: this.mensajeEnCurso, rol, mensajes: ms })}
`);
    }
    const r = await this.real.completar(mensajes, herramientas, plazo, opciones);
    this.grabadas.push({
      mensaje: this.mensajeEnCurso,
      rol,
      contenido: typeof r.mensaje.content === 'string' ? r.mensaje.content : null,
      herramientas: (r.mensaje.tool_calls ?? []).map((l) => ({ nombre: l.function.name, argumentos: l.function.arguments })),
      finishReason: r.finishReason ?? null,
      tokensEntrada: r.tokensEntrada,
      tokensSalida: r.tokensSalida,
      ...(esReintentoJson(mensajes) ? { reintentoJson: true } : {}),
    });
    this.llamadas.push({ mensaje: this.mensajeEnCurso, rol, origen: 'grabada', detalle: 'modelo real' });
    return r;
  }
}
