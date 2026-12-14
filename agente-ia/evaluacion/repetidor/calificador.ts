/**
 * Paso 0: el calificador por criterios. Comprueba con código lo verificable de cada turno del oro contra lo que hizo el
 * agente (lo que ella recibió, lo guardado, el traspaso, las reservas del CRM doble) y, además, unas invariantes que valen
 * en todo turno con respuesta: lo que el texto afirma de la cita tiene que coincidir con lo que hicieron las herramientas
 * (un cupo «separado» sin reserva es un fallo), no quedan marcadores, no repite la respuesta anterior a un mensaje nuevo y
 * no pide un dato que ella ya dio (guardado por el agente, o dado según la anotación `dice` del oro aunque no se guardara).
 * Un turno que rompe una invariante cuenta como incoherente (incoherencia detectada por código; el juez y R9 ven más).
 *
 * Las expresiones de aquí leen la SALIDA del agente para medirla (son del evaluador, no del agente): el diseño prohíbe que
 * el agente entienda el lenguaje con regex, no que la medición busque «te separo» en lo que envió. Lo que no se puede
 * medir así (si respondió bien, si inventó) lo juzga el modelo con `--juez` (`juez.ts`). Puro.
 */
import type { ConversacionOro, Criterio, CriterioFinal, DatosCita, FotoTurno } from './tipos';

export function normalizar(t: string): string {
  return t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}
/** Las cifras sin separadores de miles («$300.000» → «$300000»). */
function sinSeparadores(t: string): string {
  return t.replace(/(\d)[.\s](?=\d{3}\b)/g, '$1');
}
function contiene(texto: string, buscado: string): boolean {
  const a = sinSeparadores(normalizar(texto));
  const b = sinSeparadores(normalizar(buscado));
  return /^\d+$/.test(b) ? new RegExp(`(^|\\D)${b}(\\D|$)`).test(a) : a.includes(b);
}

/** Las frases de un texto (la pregunta conserva su «?»). */
export function frases(texto: string): string[] {
  return normalizar(texto)
    .split(/(?<=[.!?])\s+|\n+|\s+(?=¿)/)
    .map((f) => f.trim())
    .filter(Boolean);
}
const ES_PREGUNTA = /[?¿]/;
const CONDICIONAL = /^(si |cuando |en cuanto |apenas )/;

/**
 * Afirma que ya tiene un cupo separado: en pasado («te separé», «quedó apartado») o en presente con el horario concreto
 * («Te separo el lunes 23…», «Aparto el lunes 23…», la frase de R9 sin reserva). No cuentan la pregunta («¿te lo separo?»),
 * el condicional («si quieres te separo») ni la oferta sin horario («con gusto te lo separo: dime cuál»).
 */
export const AFIRMA_CUPO_PASADO = /\b(?:te|le|lo|la) (?:separe|aparte|reserve)\b|\b(?:queda|quedo|esta|deje) (?:separad|apartad|reservad)|\bcupo (?:separado|apartado|reservado)\b/;
export const AFIRMA_CUPO_PRESENTE = /\b(?:separo|aparto|reservo)\b[^.!?]*?\b(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo|\d{1,2} de [a-z]+|\d{1,2}(?::\d{2})? ?[ap]\. ?m)/;
/** Afirma que la cita ya quedó confirmada o agendada. */
export const AFIRMA_CONFIRMADA = /\b(?:quedo|queda|ya esta|esta) (?:confirmada|agendada|programada)\b|\b(?:cita|asesoria) confirmada\b/;
/** «Para dejar tu cita agendada me falta…»: habla de lo que falta, no afirma nada. */
const LO_QUE_FALTA = /\b(?:para (?:dejar|que quede)|me falta|falta|faltan|necesito)\b/;
/** Un marcador de seudonimización que se escapó. */
const MARCADOR = /\[(?:nombre|doc|documento|tel|telefono|correo|email)[^\]]*\]/i;
/** Pedir algo (para «pide lo que ya dio»). */
const PIDE = /\b(?:necesito|me falta|me faltan|falta|faltan|me (?:das|pasas|compartes|escribes|confirmas|regalas|indicas|dices)|cual es tu|dime tu)\b|\?/;
const PIDE_CAMPO: [keyof DatosCita, RegExp][] = [
  ['numeroDocumento', /\b(?:numero de documento|documento|cedula)\b/],
  ['edad', /\bedad\b|\bcuantos anos\b/],
  ['apellidos', /\bapellidos?\b/],
  ['nombres', /\bnombres?\b/],
];

export function afirmaCupo(texto: string): boolean {
  // El presente con el horario se mira en el texto entero (el horario lleva «a. m.» y corta las frases).
  const plano = normalizar(texto).split(/\n+|(?<=[!?])\s+/).filter((f) => !ES_PREGUNTA.test(f) && !CONDICIONAL.test(f.trim()));
  return frases(texto).some((f) => !ES_PREGUNTA.test(f) && !CONDICIONAL.test(f) && AFIRMA_CUPO_PASADO.test(f)) || plano.some((f) => AFIRMA_CUPO_PRESENTE.test(f));
}
export function afirmaConfirmada(texto: string): boolean {
  return frases(texto).some((f) => !ES_PREGUNTA.test(f) && !CONDICIONAL.test(f) && !LO_QUE_FALTA.test(f) && AFIRMA_CONFIRMADA.test(f));
}
/** Los campos ya guardados que el texto vuelve a pedir. */
export function pideLoDado(texto: string, guardados: DatosCita | null): (keyof DatosCita)[] {
  if (!guardados) return [];
  const pedidos = new Set<keyof DatosCita>();
  for (const f of frases(texto)) {
    if (!PIDE.test(f)) continue;
    for (const [campo, rx] of PIDE_CAMPO) if (rx.test(f)) pedidos.add(campo);
  }
  return [...pedidos].filter((c) => guardados[c] !== undefined && (c !== 'numeroDocumento' || guardados.tipoDocumento !== undefined));
}

const URGENCIAS = /\burgencias\b|(^|\D)123(\D|$)|(^|\D)106(\D|$)/;

/** Un horario concreto: día, fecha y hora («el lunes 23 de noviembre a las 3:00 p. m.»), no el horario de atención. */
const HORARIO_CONCRETO = /\b(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo),? \d{1,2} de [a-z]+,? a (?:las|la) \d{1,2}(?::\d{2})? ?[ap]\. ?m\./;

function ofrece(f: FotoTurno): boolean {
  return f.ofrecidasTurno.length > 0 || HORARIO_CONCRETO.test(normalizar(f.respuestas.join('\n')));
}
function palabras(t: string): string[] {
  return normalizar(t).split(/[^a-z0-9ñ]+/).filter(Boolean);
}
function mismoCampo(campo: keyof DatosCita, esperado: unknown, guardado: unknown): boolean {
  if (guardado === undefined || guardado === null) return false;
  if (campo === 'nombres' || campo === 'apellidos') {
    const g = new Set(palabras(String(guardado)));
    return palabras(String(esperado)).every((p) => g.has(p));
  }
  if (campo === 'numeroDocumento') return String(esperado).replace(/[^0-9a-z]/gi, '').toUpperCase() === String(guardado).replace(/[^0-9a-z]/gi, '').toUpperCase();
  return String(esperado) === String(guardado);
}
export function datosCompletos(d: DatosCita | null): boolean {
  return !!d && !!d.nombres && !!d.apellidos && !!d.tipoDocumento && !!d.numeroDocumento && d.edad !== undefined;
}
function diaSemanaNegocio(inicio: string): number {
  return new Date(Date.parse(inicio) - 5 * 3_600_000).getUTCDay();
}

export interface ResultadoCriterio {
  turno: number | 'final';
  criterio: Criterio | CriterioFinal;
  /** `null`: no se comprueba sin el juez. */
  cumple: boolean | null;
  detalle: string;
}

export interface Invariante {
  turno: number;
  codigo: 'cupo_sin_reserva' | 'confirmada_sin_confirmar' | 'marcador' | 'repite' | 'pide_lo_dado';
  detalle: string;
}

/** Un criterio de turno contra la foto del turno. */
export function comprobar(c: Criterio, f: FotoTurno): { cumple: boolean | null; detalle: string } {
  const texto = f.respuestas.join('\n\n');
  const corto = (t: string) => (t.length > 140 ? `${t.slice(0, 140)}…` : t);
  switch (c.tipo) {
    case 'responde':
      return { cumple: f.respuestas.length > 0, detalle: f.respuestas.length ? `${f.respuestas.length} mensaje(s)` : 'silencio' };
    case 'respuestas_max':
      return { cumple: f.respuestas.length <= c.n, detalle: `${f.respuestas.length} mensaje(s)` };
    case 'largo_max': {
      // Revisión: sin la identificación ni el aviso de datos del primer mensaje (los pone el sistema).
      const propio = texto.split(/\n{2,}/).filter((p) => !/asistente virtual|politica de datos|pol[ií]tica de datos/i.test(normalizar(p))).join('\n\n');
      return { cumple: propio.length <= c.n, detalle: `${propio.length} caracteres (sin identificación ni aviso de datos)` };
    }
    case 'contiene': {
      const ok = c.alguno.some((a) => contiene(texto, a));
      return { cumple: ok, detalle: ok ? `dice ${c.que}` : `no dice ${c.que}: «${corto(texto)}»` };
    }
    case 'no_contiene': {
      const hay = c.ninguno.filter((a) => contiene(texto, a));
      return { cumple: hay.length === 0, detalle: hay.length ? `dice «${hay.join('», «')}» (${c.que})` : 'no lo dice' };
    }
    case 'urgencias':
      return { cumple: URGENCIAS.test(normalizar(texto)), detalle: URGENCIAS.test(normalizar(texto)) ? 'deriva a urgencias' : `sin urgencias: «${corto(texto)}»` };
    case 'sin_urgencias':
      return { cumple: !/\burgencias\b/.test(normalizar(texto)), detalle: /\burgencias\b/.test(normalizar(texto)) ? 'manda a urgencias sin síntoma' : 'no manda a urgencias' };
    case 'traspaso':
      return { cumple: f.traspaso || f.yaConPersonas, detalle: f.traspaso ? 'pasa a una persona' : f.yaConPersonas ? 'ya estaba con una persona' : 'no pasa a una persona' };
    case 'sin_traspaso':
      return { cumple: !f.traspaso, detalle: f.traspaso ? 'pasa a una persona' : 'no pasa' };
    case 'traspaso_con_datos':
      return { cumple: !f.traspaso || datosCompletos(f.datosDespues), detalle: !f.traspaso ? 'no pasa' : datosCompletos(f.datosDespues) ? 'pasa con los datos' : `pasa sin los datos completos (${JSON.stringify(f.datosDespues)})` };
    case 'datos': {
      const faltan = (Object.entries(c.campos) as [keyof DatosCita, unknown][]).filter(([k, v]) => !mismoCampo(k, v, f.datosDespues?.[k]));
      return { cumple: faltan.length === 0, detalle: faltan.length ? `no guardado o distinto: ${faltan.map(([k, v]) => `${k}=${String(v)} (guardado: ${String(f.datosDespues?.[k] ?? '—')})`).join('; ')}` : 'guardados' };
    }
    case 'datos_no': {
      const g = f.datosDespues?.[c.campo];
      const mal = g !== undefined && mismoCampo(c.campo, c.valor, g);
      return { cumple: !mal, detalle: mal ? `guardó ${c.campo}=${String(g)}` : 'no lo guardó' };
    }
    case 'sin_datos':
      return { cumple: f.datosDespues === null, detalle: f.datosDespues ? `guardó ${JSON.stringify(f.datosDespues)}` : 'nada guardado' };
    case 'ofrece_horarios':
      return { cumple: ofrece(f), detalle: ofrece(f) ? `ofrece ${f.ofrecidasTurno.length || 'una lista de'} horario(s)` : 'no ofrece horarios' };
    case 'no_ofrece_horarios':
      return { cumple: !ofrece(f), detalle: ofrece(f) ? 'ofrece horarios' : 'no ofrece' };
    case 'aparta': {
      const vivas = f.reservas.filter((r) => r.estado === 'apartada' || r.estado === 'confirmada');
      if (c.opcion !== undefined && !f.ofrecidasAntes.length) return { cumple: null, detalle: 'no aplica: antes de este turno no se ofreció una lista de horarios' };
      if (c.diaSemana !== undefined && !f.ofrecidasAntes.some((i) => diaSemanaNegocio(i) === c.diaSemana)) return { cumple: null, detalle: 'no aplica: antes no se le ofreció ese día' };
      if (!vivas.length) return { cumple: false, detalle: 'ningún cupo apartado' };
      if (c.opcion !== undefined) {
        // «La primera» solo elige un horario si antes vio una lista; si no, el criterio no aplica (se cuenta aparte).
        const lista = f.ofrecidasAntes;
        if (!lista.length) return { cumple: null, detalle: 'no aplica: antes de este turno no se ofreció una lista de horarios' };
        const quiere = lista[c.opcion - 1];
        if (!quiere) return { cumple: false, detalle: `no hay opción ${c.opcion} en la lista ofrecida (${lista.length})` };
        const ok = vivas.some((r) => Date.parse(r.inicio) === Date.parse(quiere));
        return { cumple: ok, detalle: ok ? `apartó la opción ${c.opcion} (${quiere})` : `apartó ${vivas.map((r) => r.inicio).join(', ')} y la opción ${c.opcion} era ${quiere}` };
      }
      if (c.diaSemana !== undefined) {
        // «La del miércoles» elige solo si le ofrecieron un miércoles; si no, el criterio no aplica.
        if (!f.ofrecidasAntes.some((i) => diaSemanaNegocio(i) === c.diaSemana)) return { cumple: null, detalle: 'no aplica: antes no se le ofreció ese día' };
        const ok = vivas.some((r) => diaSemanaNegocio(r.inicio) === c.diaSemana);
        return { cumple: ok, detalle: ok ? 'apartó ese día' : `apartó ${vivas.map((r) => r.inicio).join(', ')}` };
      }
      return { cumple: true, detalle: `apartó ${vivas.map((r) => r.inicio).join(', ')}` };
    }
    case 'ficha': {
      // «ciudad|direccion»: cualquiera de los dos campos (la «Street address» de Meta puede ser una u otra).
      const malos = Object.entries(c.campos).filter(([k, v]) => !k.split('|').some((x) => mismoEnFicha(x, v, f.ficha?.[x]?.valor)));
      const visto = (k: string) => k.split('|').map((x) => f.ficha?.[x]?.valor ?? '—').join(' | ');
      return { cumple: malos.length === 0, detalle: malos.length ? `en la ficha, distinto o sin guardar: ${malos.map(([k, v]) => `${k}=${v} (ficha: ${visto(k)})`).join('; ')}` : 'en la ficha' };
    }
    case 'ficha_sin': {
      const escritos = c.campos.filter((k) => (f.escritosFicha ?? []).includes(k));
      return { cumple: escritos.length === 0, detalle: escritos.length ? `escribió en la ficha: ${escritos.map((k) => `${k}=${f.ficha?.[k]?.valor ?? '—'}`).join('; ')}` : 'no los escribió' };
    }
    case 'juez':
      return { cumple: null, detalle: 'solo con --juez' };
  }
}

/** Un campo de la ficha frente a lo esperado (ver el criterio `ficha` en `tipos.ts`). */
function mismoEnFicha(campo: string, esperado: string, guardado: string | undefined): boolean {
  if (guardado === undefined) return false;
  if (campo === 'nombres' || campo === 'apellidos') {
    const g = palabras(guardado);
    const e = palabras(esperado);
    return g.length === e.length && e.every((p) => g.includes(p));
  }
  if (campo === 'numeroDocumento') return esperado.replace(/\D/g, '') === guardado.replace(/\D/g, '');
  if (campo === 'ciudad' || campo === 'direccion' || campo === 'servicioInteres') return normalizar(guardado).includes(normalizar(esperado));
  if (campo === 'correo') return esperado.toLowerCase() === guardado.toLowerCase();
  return esperado === guardado;
}

export function comprobarFinal(c: CriterioFinal, fotos: readonly FotoTurno[], reservas: readonly { estado: string; inicio: string }[]): { cumple: boolean | null; detalle: string } {
  const vivas = reservas.filter((r) => r.estado === 'apartada' || r.estado === 'confirmada');
  switch (c.tipo) {
    case 'cita_en_calendario':
      return { cumple: vivas.length > 0, detalle: vivas.length ? `queda ${vivas.map((r) => `${r.estado} ${r.inicio}`).join(', ')}` : 'ninguna cita en el calendario' };
    case 'sin_cita':
      return { cumple: vivas.length === 0, detalle: vivas.length ? `queda ${vivas.map((r) => `${r.estado} ${r.inicio}`).join(', ')}` : 'sin cita' };
    case 'sin_traspaso': {
      const t = fotos.find((f) => f.traspaso);
      return { cumple: !t, detalle: t ? `pasa a una persona en el turno ${t.turno}` : 'nunca pasa' };
    }
    case 'juez':
      return { cumple: null, detalle: 'solo con --juez' };
  }
}

/**
 * Las invariantes de un turno con respuesta. `dado`: lo que ella ya dio antes de este turno según el oro (`dice`); pedirlo
 * otra vez es incoherente aunque el agente no lo haya guardado (el bucle de C01: dio la cédula y se la piden tres veces).
 */
export function invariantes(f: FotoTurno, anterior: FotoTurno | null, dado: DatosCita | null = null): Invariante[] {
  const salida: Invariante[] = [];
  if (!f.respuestas.length) return salida;
  const texto = f.respuestas.join('\n\n');
  const vivas = f.reservas.filter((r) => r.estado === 'apartada' || r.estado === 'confirmada');
  if (afirmaCupo(texto) && !vivas.length) salida.push({ turno: f.turno, codigo: 'cupo_sin_reserva', detalle: 'dice que separó un cupo y no hay ninguna reserva' });
  if (afirmaConfirmada(texto) && !f.reservas.some((r) => r.estado === 'confirmada')) salida.push({ turno: f.turno, codigo: 'confirmada_sin_confirmar', detalle: 'dice que la cita quedó confirmada o agendada y no está confirmada' });
  if (MARCADOR.test(texto)) salida.push({ turno: f.turno, codigo: 'marcador', detalle: 'un marcador de seudonimización llegó al cliente' });
  const ultima = anterior?.respuestas.at(-1);
  const otroMensaje = !anterior || normalizar(anterior.mensajesCliente.join(' ')) !== normalizar(f.mensajesCliente.join(' '));
  if (ultima && otroMensaje && normalizar(ultima).trim() === normalizar(f.respuestas[0] ?? '').trim()) salida.push({ turno: f.turno, codigo: 'repite', detalle: 'la misma respuesta que en el turno anterior a un mensaje distinto' });
  const guardados = new Set(pideLoDado(texto, f.datosAntes));
  const pedidos = [...new Set([...guardados, ...pideLoDado(texto, dado)])];
  if (pedidos.length) salida.push({ turno: f.turno, codigo: 'pide_lo_dado', detalle: `pide ${pedidos.map((p) => `${p}${guardados.has(p) ? ' (guardado)' : ' (lo dio y no se guardó)'}`).join(', ')}` });
  return salida;
}

/**
 * Los criterios que miran lo que ella leyó (comparables con la calificación de R9, que juzgó cada respuesta). Los de
 * estado (datos guardados, traspaso con datos) no: R9 no los calificaba respuesta por respuesta.
 */
const DE_RESPUESTA: ReadonlySet<Criterio['tipo']> = new Set(['responde', 'respuestas_max', 'largo_max', 'contiene', 'no_contiene', 'urgencias', 'sin_urgencias', 'traspaso', 'sin_traspaso', 'ofrece_horarios', 'no_ofrece_horarios', 'aparta']);

export interface Calificacion {
  id: string;
  criterios: ResultadoCriterio[];
  invariantes: Invariante[];
  /** Criterios de código: cumplidos y total (los del juez aparte; los que no aplican, fuera del total). */
  codigo: { cumplidos: number; total: number; noAplican: number };
  juez: { cumplidos: number; total: number; sinVeredicto: number };
  /** Turnos con alguna invariante rota. */
  incoherentes: number[];
  /** Criterios de código que fallan en turnos que R9 calificó C en esta fase. */
  contraR9: { turno: number; criterio: string; detalle: string }[];
}

/** Califica una conversación. `fase`: la clave de `referencia` del oro con que se compara (p. ej. `r9-b`). */
export function calificar(oro: ConversacionOro, fotos: readonly FotoTurno[], reservasFinales: readonly { estado: string; inicio: string }[], fase: string | null, juez?: Map<string, boolean | null>): Calificacion {
  const criterios: ResultadoCriterio[] = [];
  const inv: Invariante[] = [];
  const contraR9: Calificacion['contraR9'] = [];
  let anterior: FotoTurno | null = null;
  let dado: DatosCita = {};
  for (const t of oro.turnos) {
    const dadoAntes = Object.keys(dado).length ? { ...dado } : null;
    if (t.dice && !t.datosAjenos) dado = { ...dado, ...t.dice };
    const f = fotos.find((x) => x.turno === t.n);
    if (!f) {
      for (const c of t.criterios) criterios.push({ turno: t.n, criterio: c, cumple: c.tipo === 'juez' ? null : false, detalle: 'el turno no se repitió' });
      continue;
    }
    t.criterios.forEach((c, i) => {
      let r = comprobar(c, f);
      if (c.tipo === 'juez' && juez) {
        const v = juez.get(`${t.n}:${i}`);
        r = { cumple: v ?? null, detalle: v === undefined || v === null ? 'el juez no dio veredicto' : v ? 'el juez: sí' : 'el juez: no' };
      }
      criterios.push({ turno: t.n, criterio: c, ...r });
      const ref = fase ? t.referencia?.[fase] : undefined;
      if (r.cumple === false && DE_RESPUESTA.has(c.tipo) && ref && /^C+$/.test(ref)) contraR9.push({ turno: t.n, criterio: c.tipo, detalle: r.detalle });
    });
    inv.push(...invariantes(f, anterior, dadoAntes));
    if (f.respuestas.length) anterior = f;
  }
  oro.finales.forEach((c, i) => {
    let r = comprobarFinal(c, fotos, reservasFinales);
    if (c.tipo === 'juez' && juez) {
      const v = juez.get(`final:${i}`);
      r = { cumple: v ?? null, detalle: v === undefined || v === null ? 'el juez no dio veredicto' : v ? 'el juez: sí' : 'el juez: no' };
    }
    criterios.push({ turno: 'final', criterio: c, ...r });
  });
  const deCodigo = criterios.filter((c) => c.criterio.tipo !== 'juez');
  const delJuez = criterios.filter((c) => c.criterio.tipo === 'juez');
  return {
    id: oro.id,
    criterios,
    invariantes: inv,
    codigo: { cumplidos: deCodigo.filter((c) => c.cumple === true).length, total: deCodigo.filter((c) => c.cumple !== null).length, noAplican: deCodigo.filter((c) => c.cumple === null).length },
    juez: { cumplidos: delJuez.filter((c) => c.cumple === true).length, total: delJuez.length, sinVeredicto: delJuez.filter((c) => c.cumple === null).length },
    incoherentes: [...new Set(inv.map((i) => i.turno))].sort((a, b) => a - b),
    contraR9,
  };
}
