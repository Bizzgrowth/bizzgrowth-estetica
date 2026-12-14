/*
 * (auditoría de conversaciones reales): lo que el cerebro comprueba o le avisa al
 * modelo para las fallas medidas que no son de seguridad. Todo puro.
 *
 *  · `horariosListados` y `pideLosMismosDatos`: dos comprobaciones SUAVES de la salida (una corrección por turno; si el
 *    modelo insiste, la respuesta sale igual): no volver a listar los horarios que ya vio y no repetir la misma lista de datos.
 *  · `avisoDelTurno`: un mensaje del sistema, después del ESTADO, SOLO en los turnos en que lo que ella escribió toca una de
 *    las fallas (fuera de la ciudad o videollamada, medios de pago, bolsas u audios, «la otra semana», «yo llamo»). En
 *    los demás turnos no existe: el prefijo en caché no cambia y el turno normal no paga nada.
 */
import { deInstante } from '../motor/agenda-tiempo';
import { normalizar } from '../motor/salida';
import { hablaDeAudios, hablaDeUnPagoHecho, loDejaParaDespues, lunesDeLaOtraSemana, pideLaOtraSemana, pideVirtualOEstaFuera, preguntaMediosDePago } from '../motor/senales-calidad';
import { lineasComoAsesoras } from './como-asesoras';
import { loQuePidio } from './estado';

/**
 * E6: cuántos de esos horarios (inicios ISO) nombra el texto con su día del mes y su hora («martes 17 … 8:00 a. m.»). Un
 * horario cuenta si el texto tiene su hora («8:00») y el número de su día («17»). Pura.
 */
export function horariosListados(texto: string, inicios: readonly string[]): number {
  const t = normalizar(texto);
  let n = 0;
  for (const inicio of new Set(inicios)) {
    const b = deInstante(inicio);
    if (!b) continue;
    const h = Math.floor(b.minutos / 60);
    const h12 = h % 12 === 0 ? 12 : h % 12;
    const hora = `${h12}:${String(b.minutos % 60).padStart(2, '0')}`;
    const dia = String(Number(b.fecha.slice(8)));
    if (new RegExp(`(?<![\\d:])${hora}(?!\\d)`).test(t) && new RegExp(`(?<![\\d:/])${dia}(?![\\d:])`).test(t)) n += 1;
  }
  return n;
}

/** Un texto que le PIDE algo (no uno que solo cuenta lo que ya tiene). */
const PIDE = /\?|\bnecesito\b|\bme (?:compartes|regalas|das|indicas|confirmas|escribes|dices|pasas|envias)\b|\bcomparteme\b|\bregalame\b|\bindicame\b|\bescribeme\b|\bdime\b|\bpasame\b|\bpor favor\b/;

/**
 * E6 (auditoría: «nombres y apellidos completos, tipo y número de documento, y tu edad» cuatro veces seguidas, a cada «Ok»):
 * ¿la candidata le vuelve a pedir la MISMA lista de datos (dos o más: nombre, documento, edad) que el mensaje anterior del
 * agente, cuando ella solo contestó algo corto sin preguntar nada («Ok», «sí», «listo») y no dio ningún dato en este turno?
 * Si ella preguntó otra cosa («¿y cuánto cuesta?»), responderla y recordarle lo que falta está bien. Pura.
 */
export function pideLosMismosDatos(anterior: string | null, candidata: string, registroEsteTurno: boolean, turno: string): boolean {
  if (!anterior || registroEsteTurno) return false;
  const deElla = normalizar(turno).trim();
  if (deElla.includes('?') || deElla.split(/\s+/).filter(Boolean).length > 4) return false;
  const antes = loQuePidio(anterior).split(' ').filter(Boolean);
  const ahora = loQuePidio(candidata).split(' ').filter(Boolean);
  if (antes.length < 2 || ahora.length < 2) return false;
  if (!PIDE.test(normalizar(candidata)) || !PIDE.test(normalizar(anterior))) return false;
  return antes.every((c) => ahora.includes(c));
}

/**
 * Rev. (revisión de conversaciones reales: «lo estoy revisando», «en un momento te confirmo», «una persona de la
 * negocio te escribe por aquí», «lo dejo anotado para el equipo», y nadie la seguía): ¿la respuesta le promete que alguien le
 * confirma, revisa o escribe después? Una pregunta («¿quieres que lo revise el equipo?») o una oferta condicional no. Lee la
 * SALIDA del agente (no lo que ella escribió) para que la promesa se cumpla: si no había traspaso, el código la pasa. Pura.
 */
const PROMETE_SEGUIMIENTO = new RegExp(
  [
    String.raw`\b(?:en un momento|ahorita|ya mismo|enseguida|en breve|mas tarde|pronto) te (?:confirmo|cuento|aviso|escribo|respondo|digo)\b`,
    String.raw`\bte (?:confirmo|cuento|aviso|escribo|respondo) (?:en un momento|ahorita|enseguida|en breve|mas tarde|pronto)\b`,
    String.raw`\b(?:lo|la|los|las|te lo|te la) (?:estoy|estamos) (?:revisando|consultando|verificando)\b`,
    String.raw`\b(?:dejame|permiteme|voy a) (?:revisar|consultar|verificar|confirmar)\w*[^.?!]{0,40}\by te (?:cuento|confirmo|aviso|digo|escribo)\b`,
    String.raw`\buna persona (?:del negocio |del equipo )?(?:te |le )?(?:escribe|escribira|contacta|contactara|llama|llamara|responde|respondera)\b`,
    String.raw`\b(?:te|le) (?:escribimos|contactamos|llamamos|escribiremos|contactaremos|llamaremos|confirmamos|confirmaremos)\b`,
    String.raw`\b(?:lo|la) (?:dejo|deje) (?:anotad[oa]|registrad[oa]|en revision) para (?:el equipo|que (?:lo |la )?revisen)\b`,
    String.raw`\b(?:dejo|deje) (?:anotada |registrada )?(?:tu|su) (?:pregunta|solicitud|consulta) (?:anotada |registrada )?para el equipo\b`,
    String.raw`\banot\w* (?:tu|su) (?:pregunta|solicitud|consulta|caso)[^.?!]{0,30}\bpara que (?:se |lo |la )?revis\w*`,
  ].join('|'),
);
const CONDICIONAL_O_PREGUNTA = /^(?:si |cuando |en cuanto |apenas )|\?\s*$|^¿/;
export function prometeSeguimiento(texto: string): boolean {
  return normalizar(texto)
    .split(/(?<=[.!?])\s+|\n+/)
    .some((f) => PROMETE_SEGUIMIENTO.test(f) && !CONDICIONAL_O_PREGUNTA.test(f.trim()));
}

export const ENCABEZADO_AVISOS = '[Avisos del sistema para este turno, no son del cliente]';

export interface EntradaAvisos {
  /** Los mensajes de ella de este turno, en claro. */
  mensajes: readonly string[];
  /** Lo que ella escribió en los turnos anteriores (para leer un «Hinchazón» suelto). */
  anteriores?: readonly string[];
  ahora: Date;
  /** Hay una crisis, una urgencia, un síntoma en curso o la red sospecha un síntoma tras un servicio: ningún aviso. */
  urgencia?: boolean;
  /** Ya vio horarios o tiene un cupo apartado. */
  conHorarios?: boolean;
  /** E2: los ids de los HECHOS de este turno que publican la asesoría virtual (vacío: el negocio no la tiene publicada). */
  hechosVirtual?: readonly string[];
  /** E4: el id del hecho con los medios de pago publicados, o `null`. */
  hechoMediosDePago?: string | null;
  /** E5: el mensaje de este turno llegó como nota de voz (ya transcrita). */
  notaDeVoz?: boolean;
  /** la red del motor ve un medicamento suyo (`MarcasGuarda.medicamento`). */
  medicamento?: boolean;
  /** (B2): es la primera respuesta del agente en la conversación. */
  primerTurno?: boolean;
  /** (B10): los ids de los HECHOS de este turno que publican cómo prepararse para la asesoría. */
  hechosPreparacion?: readonly string[];
  /**
   * Rev.: pregunta por una promoción, un descuento, una campaña o un código y no hay ninguna publicada en Promociones
   * (`H-PROMO-…`). El turno ya pasa al equipo (lo hace el código: `SesionCerebro.ponerAvisosDelTurno`).
   */
  promocionSinPublicar?: boolean;
}

/**
 * si pregunta por su caso con un medicamento que toma o debe tomar, el turno pasa al equipo especializado (si el modelo no lo
 * hace, lo hace el código: `CerebroHerramientas.cerrar`). Sin urgencias: no es un síntoma.
 */
export const LINEA_SUSTANCIA =
  'Pregunta por su caso con un medicamento que toma o que debe tomar: no le digas si puede tomarlo, suspenderlo o hacerse el servicio. En este turno pasar_a_asesora con motivo sensible (sin pedirle datos); el traspaso es interno: no se lo anuncies ni le preguntes si quiere que lo anotes. Dile con naturalidad que eso lo revisa el profesional y sigue atendiendo lo demás que necesite.';

/**
 * Revisión (conversaciones reales: muchas personas preguntaron por una campaña y la IA les
 * dijo «hoy no hay ninguna promoción vigente» o «no tengo información»): las campañas del negocio las maneja su equipo de
 * mercadeo por fuera del CRM, así que no estar publicada no quiere decir que no exista. Nunca se niega ni se inventa; el
 * turno ya pasa al equipo (nota interna, sin pedirle datos) y el código asegura la frase de las condiciones al cerrar.
 */
export const LINEA_PROMOCION_SIN_PUBLICAR =
  'Pregunta por una promoción, un descuento, una campaña o un código y no hay ninguna publicada en el módulo Promociones: el negocio hace campañas por su cuenta, así que no le digas que no existe, que no está vigente, que no hay promociones ni que no tienes información, y tampoco la confirmes ni repitas porcentajes o condiciones. Este turno ya quedó para el equipo (nota interna, no se lo anuncies): dile en una frase que las condiciones vigentes de la promoción se las confirma el equipo del negocio. En este mensaje no le pidas el nombre ni otros datos, no le repitas el valor de la asesoría y no le ofrezcas horarios; si preguntó algo más, respóndelo.';

/** Las líneas de aviso del turno (vacío: no hay mensaje). Pura. */
export function lineasDeAviso(p: EntradaAvisos): string[] {
  if (p.urgencia) return [];
  const t = normalizar(p.mensajes.join('\n'));
  if (!t.trim() && !p.notaDeVoz) return [];
  const lineas: string[] = [];
  // un medicamento suyo va al equipo especializado.
  if (p.medicamento) lineas.push(LINEA_SUSTANCIA);
  if (p.promocionSinPublicar) lineas.push(LINEA_PROMOCION_SIN_PUBLICAR);
  // E5 (auditoría: «no me llegan los audios», «no puedo enviarte ni recibir audios», con la transcripción encendida).
  if (p.notaDeVoz) lineas.push('Su mensaje de este turno llegó como nota de voz y ya está transcrito: respóndele con normalidad. Las notas de voz sí te llegan: nunca digas que no las recibes o que no puedes escucharlas.');
  else if (hablaDeAudios(t)) lineas.push('Habla de audios o notas de voz: las notas de voz que ella mande sí te llegan (transcritas), así que puede enviarlas; nunca digas que no te llegan o que no puedes recibirlas. Si mandó una y no la tienes, dile que esa no te llegó y que te la reenvíe o te la escriba.');
  // E2: la asesoría virtual, solo si el negocio la tiene publicada; si no, una persona lo confirma (nunca se inventa).
  if (pideVirtualOEstaFuera(t)) {
    const ids = p.hechosVirtual ?? [];
    lineas.push(
      ids.length
        ? `Vive o está fuera de la ciudad, o pide videollamada: ofrécele la asesoría virtual tal como está publicada (${ids.map((i) => `[${i}]`).join(', ')}), sin añadir plataforma, horario, valor ni condiciones que no estén ahí, y sigue con ella para agendarla (apartar_horario con virtual: true). Nunca le digas que no se puede atender por videollamada.`
        : 'Vive o está fuera de la ciudad, o pide videollamada: la asesoría virtual no está en lo publicado por el negocio. No la ofrezcas ni la niegues: dile que lo consulta con el equipo si se puede y pasar_a_asesora con motivo duda_sin_respuesta.',
    );
  }
  // E4: preguntar cómo se paga se responde; un pago hecho, un comprobante, un saldo o una devolución siguen yendo a una persona.
  if (p.hechoMediosDePago && preguntaMediosDePago(t) && !hablaDeUnPagoHecho(t)) {
    lineas.push(`Pregunta por los medios de pago: respóndele con lo publicado ([${p.hechoMediosDePago}]) y sigue atendiéndola; no la pases a una persona por esto (pasar_a_asesora con motivo pagos es para un pago que ya hizo, un comprobante, un saldo, una devolución o un cobro).`);
  }
  // E6: «la otra semana» se busca en la otra semana; «yo llamo» se reconoce y no se insiste.
  if (loDejaParaDespues(t)) {
    lineas.push(`Dice que lo deja para después o que ella llama o escribe: reconóceselo con calidez en una frase (aquí la esperas cuando quiera)${p.conHorarios ? ', sin repetirle los horarios' : ''} y sin insistir ni volver a pedirle datos. No prometas que alguien la contactará.`);
  } else if (pideLaOtraSemana(t)) {
    lineas.push(`Pide la otra semana: ${p.conHorarios ? 'no le repitas los horarios que ya vio; ' : ''}ver_horarios con desde "${lunesDeLaOtraSemana(p.ahora)}" (el lunes de la otra semana) y muéstrale lo que devuelva.`);
  }
  // lo que hacen las asesoras del negocio (bienvenida corta con el nombre, precio aproximado, «está caro», el cierre
  // tras un «gracias» y cómo prepararse para la asesoría). Con un medicamento, nada de esto: ese turno es del equipo especializado.
  // Rev.: con una promoción sin publicar, tampoco (la bienvenida pedía el nombre y el precio aproximado, el valor de la asesoría).
  if (!p.medicamento && !p.promocionSinPublicar) lineas.push(...lineasComoAsesoras({ turno: t, ahora: p.ahora, primerTurno: p.primerTurno, conHorarios: p.conHorarios, hechosPreparacion: p.hechosPreparacion }));
  return lineas;
}

/** El mensaje del sistema con los avisos del turno, o `null` si no hay ninguno. Pura. */
export function avisoDelTurno(p: EntradaAvisos): string | null {
  const lineas = lineasDeAviso(p);
  return lineas.length ? [ENCABEZADO_AVISOS, ...lineas.map((l) => `· ${l}`)].join('\n') : null;
}

/** E7: una cita que una persona del equipo le dio por el chat (fecha AAAA-MM-DD y hora como la escribió), o `null`. */
export interface CitaDelEquipo {
  fecha: string | null;
  hora: string | null;
  /** Cuándo la escribió la persona del equipo (ms). */
  dichaEnMs: number;
}

const CITA_AGENDADA = /\b(?:cita|asesoria)\b(?: \w+){0,3} (?:agendada|confirmada|programada|asignada|reservada)\b|\bte (?:agende|agendamos|programe|programamos|reserve|reservamos) (?:la |tu )?(?:cita|asesoria)\b/;
const FECHA_DICHA = /\bfecha\W{0,4}(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/;
const HORA_DICHA = /\bhora\W{0,4}(\d{1,2}(?::\d{2})?\s*(?:a\.?\s?m\.?|p\.?\s?m\.?)?)/;

/**
 * E7 (auditoría: «ya voy en camino» de quien tenía cita recibió «¿qué te gustaría mejorar?»): la cita
 * que una persona del equipo le confirmó por el chat («¡Tu cita ya está agendada! … FECHA: 24/11/2026 … HORA: 3:30 PM»), de
 * lo que el agente leyó de Chatwoot. La más reciente; la fecha y la hora, si las escribió (en ese mensaje o en uno suyo de
 * los 30 minutos alrededor). Solo mensajes de una persona del equipo, nunca lo que diga ella. Pura.
 */
export function citaDichaPorElEquipo(mensajes: readonly { autor: string; texto: string; creadoEnMs: number }[]): CitaDelEquipo | null {
  const delEquipo = mensajes.filter((m) => m.autor === 'asesora').sort((a, b) => a.creadoEnMs - b.creadoEnMs);
  for (let i = delEquipo.length - 1; i >= 0; i--) {
    const m = delEquipo[i]!;
    if (!CITA_AGENDADA.test(normalizar(m.texto))) continue;
    const cerca = delEquipo.filter((x) => Math.abs(x.creadoEnMs - m.creadoEnMs) <= 30 * 60_000).map((x) => normalizar(x.texto).replace(/\s+/g, ' '));
    const conFecha = [normalizar(m.texto), ...cerca].map((t) => FECHA_DICHA.exec(t)).find(Boolean);
    const conHora = [normalizar(m.texto), ...cerca].map((t) => HORA_DICHA.exec(t)).find(Boolean);
    let fecha: string | null = null;
    if (conFecha) {
      const [, d, mes, a] = conFecha;
      const anio = a!.length === 2 ? `20${a}` : a!;
      const f = `${anio}-${mes!.padStart(2, '0')}-${d!.padStart(2, '0')}`;
      if (!Number.isNaN(Date.parse(`${f}T12:00:00Z`))) fecha = f;
    }
    return { fecha, hora: conHora ? conHora[1]!.trim() : null, dichaEnMs: m.creadoEnMs };
  }
  return null;
}

/**
 * E7: la línea del ESTADO con la cita que le dio el equipo (vigente). `cuando`: la fecha en palabras («el martes 24 de
 * noviembre»). Pura.
 */
export function lineaCitaDelEquipo(c: CitaDelEquipo, cuando: string | null): string {
  const dia = cuando ? ` para ${cuando}${c.hora ? ` a las ${c.hora}` : ''}` : '';
  return `cita con el equipo: según la conversación, una persona del equipo ya le agendó una cita${dia} (no está en tu agenda). Si escribe por esa cita (va en camino, cómo llegar, confirmar, cambiarla o cancelarla), atiéndela sobre esa cita desde tu primer mensaje: no la trates como nueva ni le ofrezcas otra asesoría salvo que la pida; para cambiarla o cancelarla, pasar_a_asesora con motivo cambio_cita.`;
}

/** E7: ¿sigue vigente? Con fecha, si es hoy o después (la ciudad); sin fecha, si se dijo hace menos de 7 días. Pura. */
export function citaDelEquipoVigente(c: CitaDelEquipo | null | undefined, hoy: string, ahoraMs: number): boolean {
  if (!c) return false;
  return c.fecha ? c.fecha >= hoy : ahoraMs - c.dichaEnMs < 7 * 86_400_000;
}

/**
 * Rev. (revisión de conversaciones reales: «Listo, tu pedido quedó registrado. Para completarlo, ¿me compartes tu
 * nombre y apellidos, tipo y número de documento, y tu edad?» tras pasarla por el precio o porque pidió una persona): el texto
 * sin las frases que le PIDEN sus datos personales. Solo para un traspaso que no es para dejarle una cita. Si no queda nada,
 * `siQuedaVacio`. Pura.
 */
const PIDE_SUS_DATOS = /\b(?:nombres?(?: y apellidos?)?(?: completos?)?|apellidos?|documento|cedula|tu edad|su edad|cuantos anos tienes)\b/;
const ES_PETICION = /\?|\bnecesito\b|\bme (?:compartes|comparte|regalas|regala|das|da|indicas|indica|confirmas|confirma|escribes|escribe|pasas|envias)\b|\bcomparteme\b|\bregalame\b|\bindicame\b|\bescribeme\b|\bdime\b|\bpasame\b|\bpara (?:completar|dejar|pasarte|que te atiendan)\b/;
export function sinPedirDatos(texto: string, siQuedaVacio: string): string {
  const parrafos = texto
    .split(/\n{2,}/)
    .map((p) =>
      p
        .split(/(?<=[.!?…]|\p{Extended_Pictographic})\s+/u)
        .filter((f) => {
          const n = normalizar(f);
          return !(PIDE_SUS_DATOS.test(n) && ES_PETICION.test(n));
        })
        .join(' ')
        .trim(),
    )
    .filter(Boolean);
  const unido = parrafos.join('\n\n');
  const palabras = unido.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  return palabras.length > 2 ? unido : siQuedaVacio;
}
