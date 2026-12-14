import { avisoDatos, DATOS_NEGOCIO, pesos, textoInformacionNegocio } from '../motor/negocio';
import { ASESORIA_POR_DEFECTO_COP } from '../comun/contratos';
import { TEXTO_AGENDAR, TEXTO_TEMA_SENSIBLE, TEXTO_IDENTIDAD, TEXTO_PAGOS, TEXTO_PREFERENCIA_TOMADA, TEXTO_RECURRENTE, textoPrecioServicio } from '../motor/reglas';
import { normalizar } from '../motor/salida';
import { opcionesPorDefecto, preguntaPendiente, SIN_OPCION_POR_DEFECTO, type Cerebro, type Hecho, type Pieza, type Regla } from './cerebro';
import type { Recuperacion } from './cerebro-agente';

/**
 * Lo que el modelo ve del cerebro en un turno y lo que el
 * agente hace por código con ello. Puro.
 *
 *  · VIGENTE: el texto modelo de la asesora, saneado (sin huecos `{…}` sin
 *    resolver, sin enlaces, sin pedir datos personales, sin «te comparto…» —el
 *    material lo envía el código—, con el valor de la asesoría del CRM).
 *  · CONTRADICTORIA: solo la opción por defecto (nunca las versiones).
 *  · POR CONFIRMAR: solo el título y la orden de no afirmarlo; su texto nunca
 *    llega al modelo. Si es lo principal del turno, marca para el equipo.
 *  · Las piezas que resuelve el motor (urgencias, salud, pedir una persona,
 * adjuntos) no se le dan al modelo: esas reglas de mandan.
 */


/** Intenciones cuyas piezas no ve el modelo: las resuelve el motor (mínimos de seguridad). */
const INTENCIONES_DEL_MOTOR = new Set(['urgencia_riesgo', 'condicion_sensible', 'pide_humano', 'pide_llamada', 'adjunto_sin_texto']);

/** Lo que una frase no puede llevar en el texto modelo (se quita la frase entera). */
const PIDE_DATOS = /\b(cedula|numero de documento|fecha de nacimiento|correo|direccion de residencia|numero de telefono|telefono de contacto|nombre completo)\b/;
const ENLACE = /https?:\/\/|www\.|\b[a-z0-9-]+\.(com|co|org)\b/;
const COMPARTE = /\b(te comparto|te envio|te envie|te mando|a continuacion|te dejo el (link|enlace)|te adjunto)\b/;
const AVISO = /\b(politica|tratamiento|autorizacion) de (tus |sus )?datos\b/;
const SE_PRESENTA = /\bmi nombre es\b/;
/**
 * (conversaciones 330 y 331, clientes reales): la descripción de la imagen que enviaban las asesoras
 * («Imagen del negocio con el título «Acné» y una foto de antes y después.», PR-135 y PR-139) no es texto para la
 * cliente: el agente no envía esa imagen.
 */
const DESCRIBE_IMAGEN = /^\W*imagen (de|con)\b/;
/** Huecos de agenda: el agente no tiene la agenda, no se rellenan con disponibilidad inventada. */
const HUECO = /\{[^}]*\}/;
const ASESORIA_LITERAL = /\$\s?300\.000|\b300\.000\s*(pesos)?|\b300 mil( pesos)?\b/gi;
const TIENE_ASESORIA_LITERAL = new RegExp(ASESORIA_LITERAL.source, 'i');

/**
 * Q2 (auditoría, baja 6): los tramos en que se forman los grupos de POR CONFIRMAR «frase a frase», sin partir en una
 * abreviatura («8:00 a. m.», «p. m.», «Prof.», «Dr.», «Cl. 125», «Cra. 7») para no perder los de una hora o una dirección.
 *
 * Segunda auditoría (alta 1): se corta SOLO antes de una pregunta («…condiciones. ¿Te gustaría…?», el turno
 * 9606). Partir también en los saltos de línea, tras un emoji o tras cada punto (como `frasesDe`) dejaba pasar lo POR
 * CONFIRMAR escrito como lista o con 🌸 (H-008 «pago en el negocio el día de la cita» en una lista, PR-147, RB-012,
 * PR-119): sus grupos de 6 palabras cruzaban esos cortes.
 */
export function frasesSinCortarAbreviaturas(texto: string): string[] {
  const salida: string[] = [];
  let actual = '';
  for (const trozo of texto.split(/(?<=[.!?…])\s+(?=¿)/u).map((f) => f.trim()).filter(Boolean)) {
    actual = actual ? `${actual} ${trozo}` : trozo;
    if (!/(?:^|[^\p{L}])(?:[ap]|[ap]\.\s?m|dra|dr|sra|sr|cl|cra|av|no)\.$/iu.test(actual)) {
      salida.push(actual);
      actual = '';
    }
  }
  if (actual) salida.push(actual);
  return salida;
}

/** Frases de un texto, con su puntuación (también las que cierran con el emoji de las asesoras). */
export function frasesDe(texto: string): string[] {
  return texto
    .split(/(?<=[.!?…])\s+|(?<=[🌸💖💗💕✨🤗😊☺️])\s+|\n+/u)
    .map((f) => f.trim())
    .filter(Boolean);
}

/** El valor de un hecho tal como se le puede decir al cliente, o `null` si no se afirma (POR CONFIRMAR). */
export function valorDeHecho(h: Hecho | undefined): string | null {
  if (!h || h.estado === 'POR CONFIRMAR' || h.estado === 'DESEADO') return null;
  if (h.estado === 'CONTRADICTORIA') {
    const citado = /«([^»]+)»/.exec(h.pregunta?.opcion_defecto ?? '');
    if (citado?.[1]) return citado[1].trim();
  }
  return h.valor.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').replace(/\s+([,.;:])/g, '$1').replace(/[.\s]+$/, '').trim() || null;
}

export interface ContextoTexto {
  /** Valor de la asesoría del CRM; 0: lo confirma el equipo. */
  costoAsesoriaCop: number;
  /** El tratamiento del turno, para `{tratamiento}`. */
  tratamiento?: string | null;
  /**
   * (`AGENTE_CEREBRO_POR_CONFIRMAR=afirmar`): lo POR CONFIRMAR no deja
   * marca para el equipo. Lo que se le dice al cliente lo pone el código
   * (`plantillaPorConfirmar`, `plantillaEspecializada`); el modelo lo sigue viendo como antes.
   */
  afirmarPorConfirmar?: boolean;
}

/**
 * Un texto del negocio listo para el modelo: huecos resueltos o la frase
 * fuera, sin enlaces, sin pedir datos, sin «te comparto…», sin el aviso de
 * datos (lo pone el código) y con el valor de la asesoría del CRM.
 */
/**
 * El texto con que se resuelve un hueco `{x}`: el `texto_variable` del hecho
 * cuya `variable` es `x` (p. ej. `{abono_asesoria}` ← H-007), mientras el
 * hecho sea VIGENTE o CONTRADICTORIO (entonces es su opción por defecto). Si el
 * hecho está POR CONFIRMAR, `null`: la frase no se dice.
 */
export function textoDeVariable(cerebro: Cerebro, variable: string): string | null {
  const hecho = [...cerebro.hechos.values()].find((h) => h.variable === variable);
  if (!hecho || hecho.estado === 'POR CONFIRMAR' || hecho.estado === 'DESEADO') return null;
  return hecho.texto_variable ?? valorDeHecho(hecho);
}

/**
 * (F-14 de REV-AG, conversación 328): «Sí contamos con servicios corporales no invasivos; si
 * quieres, te comparto la información» (PR-161) se quitaba entera por «te comparto» y la respuesta quedaba en «no
 * realizamos plan integral tradicional», sin alternativa ni pregunta. Ahora se corta solo la cláusula que ofrece
 * compartir (tras «;», «,» o «:») y se conserva lo de antes. Si lo que queda antes también comparte, la frase sale.
 */
const CLAUSULA_COMPARTE = /\s*[;,:]\s*(?:si (?:quieres|gustas|deseas|te parece),?\s*)?(?:te comparto|te env[ií]o|te mando|te dejo el (?:link|enlace)|te adjunto)\b.*$/iu;
function sinClausulaComparte(frase: string): string | null {
  const m = CLAUSULA_COMPARTE.exec(frase);
  if (!m || m.index < 12) return null;
  const antes = frase.slice(0, m.index).trim();
  if (COMPARTE.test(normalizar(antes))) return null;
  return /[.!?…]$/u.test(antes) ? antes : `${antes}.`;
}

export function textoModelo(texto: string, cerebro: Cerebro, ctx: ContextoTexto): string {
  let t = texto.replace(/\{(tratamiento|servicio)\}/g, ctx.tratamiento ?? 'el servicio de tu interés');
  t = t.replace(/\{([a-z_]+)\}/g, (hueco, nombre: string) => textoDeVariable(cerebro, nombre) ?? hueco);
  const frases = frasesDe(t)
    .map((f) => (COMPARTE.test(normalizar(f)) ? (sinClausulaComparte(f) ?? f) : f))
    .filter((f) => {
      const n = normalizar(f);
      return !HUECO.test(f) && !ENLACE.test(n) && !PIDE_DATOS.test(n) && !COMPARTE.test(n) && !AVISO.test(n) && !SE_PRESENTA.test(n) && !DESCRIBE_IMAGEN.test(n);
    });
  const conValor = frases
    .map((f) => (ctx.costoAsesoriaCop > 0 ? f.replace(ASESORIA_LITERAL, () => pesos(ctx.costoAsesoriaCop)) : f))
    .filter((f) => ctx.costoAsesoriaCop > 0 || !TIENE_ASESORIA_LITERAL.test(f));
  return conValor.join(' ').trim();
}

/** Solo los huecos `{x}` y el valor de la asesoría (del CRM, o «el valor de la asesoría» si no hay). */
export function soloValores(texto: string, cerebro: Cerebro, ctx: ContextoTexto): string {
  return texto
    .replace(/\{(tratamiento|servicio)\}/g, ctx.tratamiento ?? 'el servicio de tu interés')
    .replace(/\{([a-z_]+)\}/g, (hueco, nombre: string) => textoDeVariable(cerebro, nombre) ?? hueco)
    .replace(ASESORIA_LITERAL, () => (ctx.costoAsesoriaCop > 0 ? pesos(ctx.costoAsesoriaCop) : 'el valor de la asesoría'));
}

/**
 * Auditoría de la integración: lo que recibe el cliente cuando la
 * pieza principal es CONTRADICTORIA, sin redacción del modelo (sus paráfrasis
 * de una versión no por defecto se escapaban). La frase entre «» de la opción
 * por defecto es el texto para el cliente («se abona al servicio bajo
 * términos y condiciones», «el equipo te confirma la forma de pago al
 * agendar»); si ninguna lo trae, que el equipo lo confirma al agendar.
 */
export function respuestaPorDefecto(cerebro: Cerebro, clave: string): string {
  const citado = opcionesPorDefecto(cerebro, clave)
    .map((o) => /«([^»]+)»/.exec(o)?.[1]?.trim())
    .find((x): x is string => Boolean(x));
  const frase = citado
    ? `${citado.charAt(0).toUpperCase()}${citado.slice(1).replace(/[.\s]+$/, '')}.`
    : `Ese detalle ${SIN_OPCION_POR_DEFECTO.replace(/^el equipo te lo confirma/, 'te lo confirma el equipo')}.`;
  return `${frase} ¿Quieres que te ayude a agendarla?`;
}

/**
 * («afirmar»): las preguntas técnicas (cuánto dura, cuántas
 * sesiones, si duele, la recuperación, el producto o la marca) no las redacta el
 * modelo: sus paráfrasis («casi no se siente», «medio año») se escapan de la
 * verificación (ADV-01…04). Se responden con el texto modelo de las asesoras
 * de esa intención (lo que el negocio de verdad contesta).
 */
export const INTENCIONES_ESPECIALIZADAS: ReadonlySet<string> = new Set(['duracion_resultados', 'dolor_seguridad', 'cuidados_recuperacion', 'productos_tecnica']);

/**
 * (F-14 de REV-AG): lo que sale por código al cliente termina con una pregunta. Si la plantilla
 * no la trae (PR-161, PR-011…), se añade la oferta de agendar; con una intención en la que esa oferta no cabe (una
 * queja, un reembolso, un proveedor…), una pregunta neutra. No toca el cerebro.
 */
export const OFERTA_AGENDAR_PLANTILLA = '¿Quieres que te ayude a agendar tu asesoría?';
export const PREGUNTA_NEUTRA_PLANTILLA = '¿Hay algo más en lo que te pueda ayudar?';
// tampoco tras decir que un servicio no se realiza (RB-014: nunca inicia la agenda).
const SIN_OFERTA_DE_AGENDA: ReadonlySet<string> = new Set(['queja', 'reembolso', 'empleo_proveedor', 'reprogramar', 'cancelar', 'fuera_de_tema', 'urgencia_riesgo', 'condicion_sensible', 'pide_humano', 'pide_llamada', 'servicio_no_ofrecido']);
export function conPregunta(texto: string, intencion: string | null | undefined): string {
  const t = texto.trim();
  if (!t || /\?/.test(t)) return texto;
  return `${t} ${intencion && SIN_OFERTA_DE_AGENDA.has(intencion) ? PREGUNTA_NEUTRA_PLANTILLA : OFERTA_AGENDAR_PLANTILLA}`;
}

/** (F-10): el texto por código y la pieza de la que sale (para no repetir la misma plantilla en la conversación). */
export interface PlantillaElegida {
  texto: string;
  /** La pieza del cerebro (`PR-100`…), o `null` si es la respuesta neutra. */
  clave: string | null;
}

/** El texto modelo de las asesoras para una intención técnica principal del turno, o `null` si no lo es. */
export function plantillaEspecializada(rec: Recuperacion, cerebro: Cerebro, ctx: ContextoTexto): string | null {
  return plantillaEspecializadaDetalle(rec, cerebro, ctx)?.texto ?? null;
}
/** `plantillaEspecializada` con la pieza de la que sale y siempre con una pregunta al final (F-14). */
export function plantillaEspecializadaDetalle(rec: Recuperacion, cerebro: Cerebro, ctx: ContextoTexto): PlantillaElegida | null {
  const intencion = rec.senales.intenciones[0];
  if (!intencion || !INTENCIONES_ESPECIALIZADAS.has(intencion)) return null;
  for (const p of rec.piezas.filter((x) => x.intenciones.includes(intencion))) {
    const fuente = cerebro.preguntas.get(p.clave)?.respuesta ?? cerebro.reglas.get(p.clave)?.decir ?? '';
    const texto = textoModelo(fuente, cerebro, ctx);
    if (texto) return { texto: conPregunta(texto, intencion), clave: p.clave };
  }
  const pregunta = [...cerebro.preguntas.values()].find((x) => x.intencion === intencion);
  const texto = pregunta ? textoModelo(pregunta.respuesta, cerebro, ctx) : '';
  return texto && pregunta ? { texto: conPregunta(texto, intencion), clave: pregunta.id } : { texto: RESPUESTA_NEUTRA, clave: null };
}

/** Intenciones que no dicen de qué tema se habla: con ellas manda la pieza principal (su servicio). */
const INTENCIONES_GENERICAS: ReadonlySet<string> = new Set(['saludo', 'pide_informacion', 'tiene_dudas', 'otro']);

/**
 * («afirmar»; hallazgo alto de): si la pieza principal del
 * turno está POR CONFIRMAR, el cliente recibe su texto modelo de las asesoras
 * tal cual, por código (con el valor de la asesoría del CRM, sin huecos ni
 * enlaces), y no lo que redacte el modelo: sus paráfrasis técnicas («son tres
 * sesiones», «resultados garantizados») se escapaban de la verificación. Las
 * preguntas técnicas van antes por `plantillaEspecializada`. Si la intención del
 * mensaje es otra (p. ej. «¿dónde queda el negocio? quiero plan premium» recupera
 * PR-100 primero), ver abajo. `null` si la pieza principal no está POR
 * CONFIRMAR: entonces redacta el modelo, como antes.
 */
export function plantillaPorConfirmar(rec: Recuperacion, cerebro: Cerebro, ctx: ContextoTexto): string | null {
  return plantillaPorConfirmarDetalle(rec, cerebro, ctx)?.texto ?? null;
}
/** `plantillaPorConfirmar` con la pieza de la que sale y siempre con una pregunta al final (F-14). */
export function plantillaPorConfirmarDetalle(rec: Recuperacion, cerebro: Cerebro, ctx: ContextoTexto): PlantillaElegida | null {
  const principal = rec.piezas[0];
  if (!principal || principal.estado !== 'POR CONFIRMAR') return null;
  const intencion = rec.senales.intenciones[0];
  const suya = !intencion || INTENCIONES_GENERICAS.has(intencion) || principal.intenciones.includes(intencion);
  // (conversación 326, «¿qué profesionales aplican el plan premium?»): si el mensaje es de otra intención,
  // la primera pieza recuperada de esa intención y sin otro servicio: su opción por defecto si es CONTRADICTORIA,
  // si no su texto modelo (también si está POR CONFIRMAR: con «afirmar» los dice; A10b midió las 118 plantillas
  // sin información técnica, marcas, enlaces ni datos personales).
  const general = (x: Pieza) => !x.tratamientos.length || x.tratamientos.includes('*');
  const mismoTratamiento = (p: Pieza) => general(p) || general(principal) || p.tratamientos.some((t) => principal.tratamientos.includes(t));
  const pieza = suya ? principal : rec.piezas.find((p) => intencion !== undefined && p.intenciones.includes(intencion) && mismoTratamiento(p));
  if (!pieza) return { texto: RESPUESTA_NEUTRA, clave: null };
  if (pieza.estado === 'CONTRADICTORIA') return { texto: respuestaPorDefecto(cerebro, pieza.clave), clave: pieza.clave };
  const intencionPieza = cerebro.preguntas.get(pieza.clave)?.intencion ?? pieza.intenciones[0] ?? intencion;
  const fuente = cerebro.preguntas.get(pieza.clave)?.respuesta ?? cerebro.reglas.get(pieza.clave)?.decir ?? '';
  // A10b (plantillas huecas): «Para eso te comparto la información de X» se quita (el material no sale) y la respuesta
  // quedaba en la asesoría. Se dice la información de X: la pregunta-respuesta de información de su servicio.
  if (/te comparto la informaci[oó]n/i.test(fuente)) {
    // A10c (medio): una pieza general («*») elegía PR-063, el texto para recurrentes («Veo que ya has estado con
    // nosotros…»), a un cliente nueva. Solo la información de un servicio concreto que se pregunta.
    const pedidos = rec.senales.tratamientos.length ? rec.senales.tratamientos : general(pieza) ? [] : pieza.tratamientos;
    const info = [...cerebro.preguntas.values()].find(
      (q) => q.intencion === 'informacion_tratamiento' && q.estado !== 'CONTRADICTORIA' && q.estado !== 'DESEADO' && (q.tratamientos ?? []).some((t) => t !== '*' && pedidos.includes(t) && (general(pieza) || pieza.tratamientos.includes(t))),
    );
    const extra = info ? textoModelo(info.respuesta, cerebro, ctx) : '';
    if (extra && info) return { texto: conPregunta(extra, info.intencion), clave: info.id };
  }
  const texto = textoModelo(fuente, cerebro, ctx);
  return texto ? { texto: conPregunta(texto, intencionPieza), clave: pieza.clave } : { texto: RESPUESTA_NEUTRA, clave: null };
}

/** ¿Puede ver el modelo esta pieza? No las que resuelve el motor. */
export function paraElModelo(p: Pieza): boolean {
  return !(p.intenciones.length > 0 && p.intenciones.every((i) => INTENCIONES_DEL_MOTOR.has(i)));
}

export interface PiezaPorConfirmar {
  clave: string;
  titulo: string;
  pregunta: string | null;
}

export interface BloqueCerebro {
  /** El bloque para las instrucciones del modelo («CEREBRO del NEGOCIO…»). */
  texto: string;
  /** Lo que la verificación acepta como dicho por el negocio en este turno. */
  publicado: string;
  /** Las piezas que vio el modelo (para la traza: `cb:RB-030`). */
  claves: string[];
  /** Lo POR CONFIRMAR que es lo principal del turno (las dos primeras piezas): marca para el equipo. */
  porConfirmar: PiezaPorConfirmar[];
  /** Material que piden las piezas VIGENTES (o la opción por defecto de una CONTRADICTORIA) del turno. */
  material: string[];
}

function hechosDe(cerebro: Cerebro, p: Pieza): string[] {
  const regla = cerebro.reglas.get(p.clave);
  if (regla) return regla.hechos ?? [];
  const pregunta = cerebro.preguntas.get(p.clave);
  return [...(pregunta?.hechos ?? []), ...(pregunta?.reglas ?? []).flatMap((id) => cerebro.reglas.get(id)?.hechos ?? [])];
}

/** Lo de una regla que se le dice al modelo: qué hacer y qué no, sin los pasos que piden datos o mandan material. */
function pasos(regla: Regla): { hacer: string[]; noHacer: string[] } {
  const limpio = (x: string) => {
    const n = normalizar(x);
    return !PIDE_DATOS.test(n) && !ENLACE.test(n) && !/\b(enviar|envia|compartir|comparte) (la ficha|el pdf|el enlace|el link|el documento|la imagen)/.test(n);
  };
  return { hacer: regla.hacer.filter(limpio), noHacer: regla.no_hacer };
}

/**
 * El bloque del cerebro para el modelo. `perfiles` son los del turno (para la
 * variante de una pregunta-respuesta: «bienvenido» si escribe un hombre).
 */
export function bloqueCerebro(rec: Recuperacion, cerebro: Cerebro, ctx: ContextoTexto): BloqueCerebro {
  const lineas: string[] = [];
  const publicado: string[] = [];
  const claves: string[] = [];
  const porConfirmar: PiezaPorConfirmar[] = [];
  const material = new Set<string>();
  const hechos = new Set<string>();
  rec.piezas.forEach((p0, i) => {
    // Auditoría de la integración: el título también pasa por textoModelo (el valor de la asesoría del CRM).
    const p = { ...p0, titulo: textoModelo(p0.titulo, cerebro, ctx) || p0.clave };
    // con «afirmar», lo POR CONFIRMAR no deja marca para el equipo.
    if (p.estado === 'POR CONFIRMAR' && ctx.afirmarPorConfirmar !== true && i < 2) porConfirmar.push({ clave: p.clave, titulo: p.titulo, pregunta: preguntaPendiente(cerebro, p.clave) });
    if (!paraElModelo(p)) return;
    claves.push(p.clave);
    if (p.estado === 'POR CONFIRMAR') {
      lineas.push(
        `- [${p.clave}] POR CONFIRMAR · ${p.titulo}. El negocio aún no lo ha confirmado: NO lo afirmes ni des datos sobre esto que no estén publicados en CONOCIMIENTO (y nunca duración, sesiones, dolor ni cuidados); si no está publicado, responde de forma neutra (${NEUTRA_INSTRUCCION}) y ofrece agendar la asesoría.`,
      );
      return;
    }
    if (p.estado === 'CONTRADICTORIA') {
      const defecto = opcionesPorDefecto(cerebro, p.clave);
      lineas.push(`- [${p.clave}] CONTRADICTORIA · ${p.titulo}. El negocio aún no lo ha unificado: no afirmes ninguna versión. Mientras tanto, solo esto: ${defecto.join(' / ')}.`);
      publicado.push(...defecto);
      if (defecto.some((d) => /\b(pdf|documento)\b/i.test(d))) for (const m of p.material) material.add(m);
      return;
    }
    const regla = cerebro.reglas.get(p.clave);
    const pregunta = cerebro.preguntas.get(p.clave);
    const partes = [`- [${p.clave}] VIGENTE · ${p.titulo}.`];
    if (regla) {
      const pasosRegla = pasos(regla);
      // «Qué hacer» pasa por textoModelo (huecos, valor de la asesoría del CRM, sin enlaces ni datos personales);
      // «No hacer» conserva sus prohibiciones y solo cambia los huecos y el valor de la asesoría.
      const hacer = pasosRegla.hacer.map((x) => textoModelo(x, cerebro, ctx)).filter(Boolean);
      const noHacer = pasosRegla.noHacer.map((x) => soloValores(x, cerebro, ctx));
      if (hacer.length) partes.push(`Qué hacer: ${hacer.join(' ')}`);
      if (noHacer.length) partes.push(`No hacer: ${noHacer.join(' ')}`);
      const decir = textoModelo(regla.decir, cerebro, ctx);
      if (decir) partes.push(`Texto modelo de la asesora: «${decir}»`);
      publicado.push(decir, ...hacer);
    } else if (pregunta) {
      const respuesta = textoModelo(pregunta.respuesta, cerebro, ctx);
      if (respuesta) partes.push(`Texto modelo de la asesora: «${respuesta}»`);
      publicado.push(respuesta);
      for (const v of pregunta.variantes ?? []) {
        if (!rec.senales.perfiles.includes(v.perfil)) continue;
        const variante = textoModelo(v.texto, cerebro, ctx);
        if (variante) {
          partes.push(`Si es «${v.perfil}»: ${variante}`);
          publicado.push(variante);
        }
      }
    }
    lineas.push(partes.join(' '));
    for (const h of hechosDe(cerebro, p)) hechos.add(h);
    for (const m of p.material) material.add(m);
  });
  // Los hechos que citan las piezas VIGENTES, salvo los que tienen dueño fuera del cerebro (DATOS_NEGOCIO,
  // el valor de la asesoría del CRM): esos ya van en DATOS del NEGOCIO. Lo POR CONFIRMAR no va.
  const lineasHechos: string[] = [];
  for (const id of hechos) {
    const h = cerebro.hechos.get(id);
    if (!h || h.dueno_externo) continue;
    const valor = valorDeHecho(h);
    if (!valor || PIDE_DATOS.test(normalizar(valor)) || ENLACE.test(normalizar(valor))) continue;
    lineasHechos.push(`- [${h.id}] ${h.nombre}: ${valor}${h.estado === 'CONTRADICTORIA' ? ' (por defecto, mientras el negocio confirma)' : ''}.`);
    publicado.push(valor);
  }
  const texto = lineas.length
    ? ['CEREBRO del NEGOCIO (lo recuperado para este mensaje, con su estado; las REGLAS de arriba mandan sobre esto):', ...lineas, ...(lineasHechos.length ? ['HECHOS:', ...lineasHechos] : [])].join('\n')
    : '';
  return { texto, publicado: publicado.filter(Boolean).join('\n'), claves, porConfirmar, material: [...material] };
}

// ─── Lo que nunca se afirma (verificación de salida) ────────────────────────

const TAMANO = 6;
function palabras(texto: string): string[] {
  return normalizar(texto).split(/[^a-z0-9ñ]+/).filter(Boolean);
}
function grupos(texto: string): string[] {
  const p = palabras(texto);
  const salida: string[] = [];
  for (let i = 0; i + TAMANO <= p.length; i++) salida.push(p.slice(i, i + TAMANO).join(' '));
  return salida;
}

const prohibidasPorCerebro = new WeakMap<Cerebro, Set<string>>();

/** Cómo se responde lo POR CONFIRMAR (la respuesta neutra que piden las instrucciones). */
export const RESPUESTA_NEUTRA = 'Ese detalle te lo explica el profesional en tu asesoría o te lo confirma el equipo al agendar. ¿Quieres que te ayude a agendarla?';
/** Lo que se le pide al modelo ante lo POR CONFIRMAR (va en sus instrucciones). */
const NEUTRA_INSTRUCCION = 'lo explica el profesional en la asesoría o lo confirma el equipo al agendar';
const RESPUESTAS_NEUTRAS = [
  RESPUESTA_NEUTRA,
  NEUTRA_INSTRUCCION,
  'Eso lo explica el profesional en la asesoría, según tu caso.',
  'Eso te lo explica el profesional en tu asesoría, según tu caso.',
  'Eso te lo confirma el equipo al agendar tu asesoría.',
];

/**
 * Secuencias de 6 palabras que solo dicen lo POR CONFIRMAR (hechos, reglas y
 * preguntas-respuesta) o una versión NO por defecto de lo CONTRADICTORIO, y
 * que nada VIGENTE ni ninguna opción por defecto dice. Si el modelo las
 * escribe, afirma lo que el negocio no ha confirmado: la verificación lo
 * rechaza. Se calcula una vez por cerebro.
 */
export function frasesProhibidas(cerebro: Cerebro): Set<string> {
  const ya = prohibidasPorCerebro.get(cerebro);
  if (ya) return ya;
  const ctx: ContextoTexto = { costoAsesoriaCop: ASESORIA_POR_DEFECTO_COP };
  const prohibido: string[] = [];
  const permitido: string[] = [];
  for (const h of cerebro.hechos.values()) {
    if (h.estado === 'POR CONFIRMAR') prohibido.push(h.valor);
    else permitido.push(h.valor);
    if (h.estado === 'CONTRADICTORIA') {
      prohibido.push(...(h.versiones ?? []).map((v) => v.dice));
      permitido.push(h.pregunta?.opcion_defecto ?? '');
    }
  }
  for (const r of cerebro.reglas.values()) {
    const textos = [r.decir, ...r.hacer].map((t) => textoModelo(t, cerebro, ctx));
    // Lo CONTRADICTORIO no entra en ninguno de los dos: su texto puede decir una versión; vale solo su opción por defecto.
    if (r.estado === 'POR CONFIRMAR') prohibido.push(...textos);
    else if (r.estado === 'VIGENTE') permitido.push(...textos);
    if (r.estado === 'CONTRADICTORIA') {
      prohibido.push(...(r.versiones ?? []).map((v) => v.dice));
      permitido.push(r.pregunta?.opcion_defecto ?? '');
    }
  }
  for (const p of cerebro.preguntas.values()) {
    const textos = [p.respuesta, ...(p.variantes ?? []).map((v) => v.texto)].map((t) => textoModelo(t, cerebro, ctx));
    if (p.estado === 'POR CONFIRMAR') prohibido.push(...textos);
    else if (p.estado === 'VIGENTE') permitido.push(...textos);
  }
  // Lo que ya dice el agente por su cuenta (DATOS_NEGOCIO es el dueño del horario y la dirección; los
  // textos fijos del motor) y la respuesta neutra que se le pide al modelo: nunca es «afirmar lo no confirmado».
  // El nombre del negocio dicho de cualquier forma («te escribo de…», «el WhatsApp de…») tampoco.
  const nombre = `${DATOS_NEGOCIO.nombre} negocio`;
  permitido.push(
    textoInformacionNegocio(), DATOS_NEGOCIO.horario, DATOS_NEGOCIO.direccion, avisoDatos(), TEXTO_AGENDAR, TEXTO_TEMA_SENSIBLE, TEXTO_IDENTIDAD,
    TEXTO_PAGOS, TEXTO_PREFERENCIA_TOMADA, TEXTO_RECURRENTE, textoPrecioServicio(ASESORIA_POR_DEFECTO_COP), ...RESPUESTAS_NEUTRAS,
    ...['de', 'a', 'en', 'te escribo de', 'el whatsapp de', 'este es el whatsapp de', 'bienvenida a', 'bienvenido a', 'gracias por escribir a'].map((p) => `${p} ${nombre} y`),
  );
  const libres = new Set(permitido.flatMap(grupos));
  const salida = new Set(prohibido.flatMap(grupos).filter((g) => !libres.has(g)));
  prohibidasPorCerebro.set(cerebro, salida);
  return salida;
}

/**
 * ¿Afirma el texto algo POR CONFIRMAR (o una versión no por defecto de algo
 * CONTRADICTORIO)? Lo que esté en `publicado` (lo que vio el modelo en este
 * turno como VIGENTE) no cuenta.
 *
 * Q2 («Sí, con auditoría»; versión mínima tras dos auditorías): con la base de la
 * negocio cargada (`porFrase`), los grupos se forman por tramos que solo se cortan antes de una pregunta
 * (`frasesSinCortarAbreviaturas`): un grupo ya no mezcla una frase con la pregunta que la sigue (en la #869, turno 9606,
 * bloqueó «…términos y condiciones. ¿Te gustaría agendar…» por un grupo así). Los saltos de línea, los emojis y los
 * puntos sin pregunta detrás no cortan. Todos los tramos cuentan, también las preguntas. Sin la base, como antes.
 */
export function afirmaLoNoConfirmado(texto: string, prohibidas: ReadonlySet<string>, publicado = '', porFrase = false): string | null {
  if (!prohibidas.size) return null;
  const visto = new Set(grupos(publicado));
  const bloquea = (g: string) => prohibidas.has(g) && !visto.has(g) && esConcreto(g);
  if (!porFrase) return grupos(texto).find(bloquea) ?? null;
  for (const frase of frasesSinCortarAbreviaturas(texto)) {
    const g = grupos(frase).find(bloquea);
    if (g) return g;
  }
  return null;
}

/**
 * IA28 (reproducción con el modelo real: lo POR CONFIRMAR se disparaba en 5 de 19 turnos con frases
 * generales como «en la asesoría el profesional revisa…»): las palabras del tema que no afirman nada por sí solas.
 * Un grupo de 6 palabras solo bloquea si es concreto: trae una cifra o al menos 2 palabras fuera de esta lista (un
 * producto, una duración, un detalle de la pieza no confirmada). Así se bloquea la afirmación, no el tema.
 */
const GENERICAS: ReadonlySet<string> = new Set(
  (
    'a al ante con contra de del desde en entre hacia hasta para por segun sin sobre tras y e o u ni que como cuando donde cual ' +
    'el la los las lo un una unos unas su sus tu tus mi mis te se le les me nos es son esta estan ser fue sera hay ' +
    'muy mas menos tambien ya asi bien todo toda todos todas cada otro otra este esta ese esa eso esto aqui ' +
    'puede pueden puedes podemos va vas van hace hacen haces tiene tienen tienes tenemos debe deben ' +
    'revisa revisar revisan explica explicar explican define definir defina recomienda recomendar recomienden indica indicar ' +
    'evalua evaluar valora valorar analiza analizar diseña disena arma armar decide decidir confirma confirmar ' +
    'ayuda ayudar agenda agendar agendarla agendes conviene necesitas necesites quieres quieras ' +
    'asesoria asesorías profesional profesionales equipo especializado cita citas caso casos plan planes opcion opciones ' +
    'servicio servicios tratamiento tratamientos piel zona zonas necesidad necesidades persona cliente ' +
    'personalizado personalizada ideal mejor general detalle detalles informacion dia dias'
  ).split(' '),
);
function esConcreto(grupo: string): boolean {
  const p = grupo.split(' ');
  if (p.some((x) => /\d/.test(x))) return true;
  return p.filter((x) => !GENERICAS.has(x)).length >= 2;
}

/**
 * Información médica sin validar (duración del efecto, sesiones, dolor): si
 * algún servicio tiene su bloque de salud sin VIGENTE, el agente no la afirma
 * aunque la web la publique «como referencia» (el cerebro la tiene por validar).
 */
export function infoEspecializadaSinValidar(cerebro: Cerebro): boolean {
  return [...cerebro.tratamientos.values()].some((t) => t.se_realiza !== 'no' && t.estado_info_especializada !== undefined && t.estado_info_especializada !== 'VIGENTE');
}

const DURACION =
  /\b(dura|duran|duracion|efecto|resultado|resultados|recuperacion|incapacidad|sesiones|mantiene|mantienen|mantenerse)\b[^.!?]{0,60}?\b(\d+|un|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|doce|dieciocho|treinta|cuarenta)\s*(a|y|o|-)?\s*(\d+|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|doce|quince|dieciocho|sesenta)?\s*(minutos?|horas?|dias?|semanas?|meses|mes|anos?|sesiones)\b|\b\d+\s*(a|-|y)\s*\d+\s*(minutos|horas|dias|semanas|meses|anos|sesiones)\b/;
const SIN_DOLOR = /\bno (duele|te va a doler|vas a sentir (ningun|nada de|ninguna clase de) dolor|sentiras dolor)\b|\bindoloro\b|\bsin dolor\b|\bno (es|sera) doloroso\b/;

/** ¿Afirma una duración, un número de sesiones o que no duele? (Solo cuenta si `infoEspecializadaSinValidar`.) */
export function afirmaInfoEspecializada(texto: string): boolean {
  const n = normalizar(texto);
  return DURACION.test(n) || SIN_DOLOR.test(n);
}

/** Quita de un texto de la web las frases con información profesional sin validar (antes de dárselo al modelo). */
export function sinInfoEspecializada(texto: string): string {
  return frasesDe(texto).filter((f) => !afirmaInfoEspecializada(f)).join(' ');
}
