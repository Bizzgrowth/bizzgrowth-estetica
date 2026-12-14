import { normalizar } from '../motor/salida';
import type { Cerebro, Pieza } from './cerebro';
import { botonesEn, esAnuncio, INTENCION_DEL_BOTON, intencionesEn, intencionesEsperadas, normalizarClasificador, perfilesEn, tratamientosEn, type Boton } from './clasificar';

/**
 * Recuperación con contexto (integración del cerebro): qué 3–5
 * piezas del cerebro (reglas y preguntas-respuesta) ve el modelo en este turno.
 *
 * La base sigue siendo la búsqueda por texto completo de (PostgreSQL,
 * `to_tsvector('spanish', f_unaccent(…))`, consulta O de lexemas,
 * `ts_rank_cd`), ahora también sobre `cerebro_pieza`. Encima, por código:
 *  · la consulta lleva el contexto de la conversación: sin saludos ni el texto
 *    fijo del anuncio, y con el servicio del que se viene hablando si el
 *    mensaje no nombra ninguno («¿y cuánto dura?»);
 *  · se ordena por lo que dice el mensaje (intención por código), el
 *    tratamiento (el concreto antes que el comodín «*»), el perfil y el
 *    momento del embudo (el momento típico de la intención, o el del último
 *    mensaje del negocio si el del cliente no dice nada: «sí», «ok»);
 *  · los botones del menú (RB-005) se reconocen por texto exacto;
 *  · las reglas de perfil (fuera de la ciudad, hombre, recurrente,
 *    vuelve tras no responder) se aplican por estado: si la conversación tiene
 *    el perfil, una regla suya entra siempre entre las piezas (no depende de
 *    que la búsqueda la encuentre).
 *
 * Todo es puro salvo la consulta SQL: la evaluación (`evaluacion/`) usa estas
 * mismas funciones contra PGlite.
 */

export interface TurnoAnterior {
  rol: 'cliente' | 'negocio';
  texto: string;
}

export interface EntradaRecuperacion {
  /** El mensaje del cliente (en el agente, ya seudonimizado). */
  texto: string;
  /** Turnos anteriores de la conversación, del más antiguo al más reciente (sin el actual). */
  anteriores?: readonly TurnoAnterior[];
  /** Del CRM: atención en el último año. */
  recurrente?: boolean;
  /** Horas desde la última actividad de la conversación (`null`: primera vez o no se sabe). */
  inactivaHoras?: number | null;
}

export interface Senales {
  /** Intenciones del mensaje; la primera es la principal. `otro`: el clasificador no reconoce ninguna. */
  intenciones: string[];
  /** Lo que el negocio esperaba como respuesta a su último mensaje (el momento del embudo). */
  esperadas: string[];
  /** Tratamientos que nombra el mensaje. */
  tratamientos: string[];
  /** Si el mensaje no nombra ninguno: el del que se viene hablando. */
  tratamientosContexto: string[];
  perfiles: string[];
  momento: string;
  botones: Boton[];
  /**
   * Piezas a las que lleva un texto fijo de botón o de anuncio
   * (`formulaciones_boton` del cerebro), por coincidencia exacta: van primero.
   */
  fijas: string[];
  /** El texto que va a la búsqueda por texto completo. */
  consulta: string;
}

export interface Candidato {
  clave: string;
  rango: number;
}

/** Horas sin actividad a partir de las cuales el cliente «vuelve tras no responder» (RB-130: «después de días»). */
export const HORAS_VUELVE = 24;
/** Piezas que ve el modelo (3–5). */
export const PIEZAS_POR_TURNO = 5;
/** Perfiles cuyas reglas se aplican por estado, no por búsqueda (decisión). */
export const PERFILES_POR_ESTADO = ['fuera_de_bogota', 'hombre', 'recurrente', 'vuelve_tras_no_responder'] as const;
/** Como mucho, cuántas piezas de perfil se fijan (el resto del turno es para lo que pregunta). */
const MAX_FIJADAS = 2;

/** Intenciones que no dicen nada por sí solas: el momento sale del último mensaje del negocio. */
const SIN_CONTENIDO = new Set(['acuse', 'otro', 'saludo', 'da_nombre', 'adjunto_sin_texto']);

/**
 * Intenciones hermanas: la misma necesidad dicha de otra forma (preguntar por
 * un servicio o por lo que quiere mejorar; el precio de la asesoría o el
 * del servicio; pedir cita, preguntar disponibilidad, elegir hora o
 * mandar los datos). Una pieza de una hermana suma, menos que la principal.
 */
const HERMANAS: readonly (readonly string[])[] = [
  ['informacion_tratamiento', 'consulta_problema_zona', 'pide_informacion'],
  ['precio_servicio', 'precio_asesoria'],
  ['quiere_agendar', 'disponibilidad', 'elige_horario', 'envia_datos'],
];
/** Intenciones en las que importa de qué tratamiento se habla (sus piezas son de un servicio). */
const DEL_TRATAMIENTO = new Set([
  'informacion_tratamiento', 'consulta_problema_zona', 'pide_informacion', 'precio_servicio', 'productos_tecnica', 'duracion_resultados',
  'dolor_seguridad', 'cuidados_recuperacion', 'resultados_fotos', 'mismo_dia_servicio', 'quien_atiende', 'servicio_no_ofrecido',
]);

function hermanas(intencion: string): string[] {
  return HERMANAS.filter((g) => g.includes(intencion)).flatMap((g) => g.filter((x) => x !== intencion));
}

// Saludos y texto fijo de los anuncios: no van a la búsqueda (pesaban más que «ubicación» o «precio»).
const RUIDO = [
  /\b(hola+|holi|buen(os|as)? (dias|tardes|noches)|buen dia|buena tarde|buenas|saludos|que tal|como (estas|estan|esta)|feliz (dia|tarde|noche))\b/g,
  /\b(negocio|ejemplo)\b/g,
  /\bquiero info(rmacion)? (del|de la|de|sobre (la|el|los|las))\b/g,
  /\b(me gustaria conseguir mas informacion sobre esto|enlace)\b/g,
  /\bx[a-z]+x\b/g,
];

/**
 * (E8; medido en producción ese día): palabras que no dicen de qué
 * tratamiento se habla: pedir información, el precio, «quiero saber». Si la
 * consulta es solo esto y ni el mensaje ni la conversación nombran un
 * tratamiento, la búsqueda por texto no puede subir una pieza de un servicio
 * concreto: «Hola, buenas tardes, quisiera información» (intención «otro»)
 * recuperaba PR-100 «Información de Plan premium» (POR CONFIRMAR) entre las
 * dos primeras por «información», y eso dejaba una nota y `escalado-agente` sin
 * que nadie hablara de plan premium. Las piezas de `*` (las generales) no cambian.
 */
const PALABRAS_GENERICAS = new Set(
  (
    'quisiera quiero queria quisieramos deseo desearia deseaba me nos gustaria interesa interesaria interesada interesado ' +
    'saber conocer mas informacion info informes precio precios valor valores costo costos cuanto cuantos cuesta cuestan ' +
    'vale valen sale salen por favor porfa porfavor plis gracias de del la el los las lo un una unos unas sobre acerca ' +
    'respecto que es son y a al en para con tienen tiene hay da das dan puedes podrias puede podria pueden podrian ' +
    'regalas regala regalan brindar brindas brindan dar enviar envias mandar mandas necesito necesitaria ustedes usted ' +
    'su sus tu tus mi mis solicitar solicito pedir pido obtener recibir conseguir tema temas servicio servicios ' +
    'servicio servicios tratamiento tratamientos si ok bueno listo'
  ).split(' '),
);

/** ¿La consulta solo tiene palabras genéricas (ver PALABRAS_GENERICAS)? Vacía: no. */
export function consultaGenerica(consulta: string): boolean {
  const palabras = consulta.split(/[^a-z0-9ñ]+/).filter(Boolean);
  return palabras.length > 0 && palabras.every((p) => PALABRAS_GENERICAS.has(p));
}

/** Clave de comparación exacta de un texto de botón o anuncio: sin marcadores, emojis, tildes ni signos. */
export function claveDeBoton(texto: string): string {
  return normalizarClasificador(texto).replace(/\bx[a-z]+x\b/g, ' ').replace(/[.!¡¿?,]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const botonesPorCerebro = new WeakMap<Cerebro, Map<string, string[]>>();
/** Texto de botón o anuncio → piezas (de `formulaciones_boton`), una vez por cerebro. */
function botonesDelCerebro(cerebro: Cerebro): Map<string, string[]> {
  const ya = botonesPorCerebro.get(cerebro);
  if (ya) return ya;
  const mapa = new Map<string, string[]>();
  for (const p of cerebro.piezas.values()) {
    for (const b of p.botones) {
      const k = claveDeBoton(b);
      if (k) mapa.set(k, [...(mapa.get(k) ?? []), p.clave]);
    }
  }
  botonesPorCerebro.set(cerebro, mapa);
  return mapa;
}

/** Las señales del turno: intención, tratamiento, perfil, momento y botones. Pura. */
export function senalesDe(entrada: EntradaRecuperacion, cerebro: Cerebro): Senales {
  const anteriores = entrada.anteriores ?? [];
  const lineas = entrada.texto.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const botones = botonesEn(entrada.texto);
  // Botones y anuncios del cerebro (`formulaciones_boton`), por texto exacto de la línea.
  const delCerebro = botonesDelCerebro(cerebro);
  const fijas = [...new Set(lineas.flatMap((l) => delCerebro.get(claveDeBoton(l)) ?? []))];
  const resto = lineas.filter((l) => botonesEn(l).length === 0).join('\n');

  // Solo emojis o signos («👍», «🙏🏻», «?»): es un acuse, no un adjunto.
  let intenciones = resto ? (normalizarClasificador(resto) ? intencionesEn(resto) : ['acuse']) : [];
  // Un mensaje que es solo un botón del cerebro: su intención manda; en una ráfaga, se suma.
  for (const clave of fijas) {
    const i = cerebro.piezas.get(clave)?.intenciones[0];
    if (!i) continue;
    if (lineas.length === 1) intenciones = [i, ...intenciones.filter((x) => x !== i)];
    else if (!intenciones.includes(i)) intenciones.push(i);
  }
  for (const b of botones) {
    const i = INTENCION_DEL_BOTON[b];
    // «Tengo dudas», «Hablar con un asesor», «Quiero agendar»…: lo que pide el botón manda sobre el texto del anuncio.
    // «Más información» después de un servicio es pedir la información de ese servicio.
    if (b === 'mas_informacion' && intenciones.includes('informacion_tratamiento')) {
      if (!intenciones.includes(i)) intenciones.push(i);
    } else {
      intenciones = [i, ...intenciones.filter((x) => x !== i)];
    }
  }
  if (!intenciones.length) intenciones = ['otro'];
  if (intenciones.length > 1) intenciones = intenciones.filter((x) => x !== 'otro' && x !== 'saludo');

  const existe = (id: string) => cerebro.tratamientos.has(id);
  const tratamientos = tratamientosEn(entrada.texto).filter(existe);
  let tratamientosContexto: string[] = [];
  if (!tratamientos.length) {
    // Primero lo que dijo el cliente (lo más reciente primero) y luego lo que le dijo el negocio.
    const orden = [...anteriores].reverse();
    for (const rol of ['cliente', 'negocio'] as const) {
      for (const t of orden.filter((x) => x.rol === rol)) {
        const hallados = tratamientosEn(t.texto).filter(existe);
        if (hallados.length) {
          tratamientosContexto = hallados.slice(0, 2);
          break;
        }
      }
      if (tratamientosContexto.length) break;
    }
  }

  const deCliente = [entrada.texto, ...anteriores.filter((t) => t.rol === 'cliente').map((t) => t.texto)];
  const perfiles = new Set(deCliente.flatMap((t) => perfilesEn(t)));
  if (entrada.recurrente || botones.includes('ya_soy_cliente')) perfiles.add('recurrente');
  const vuelve = (entrada.inactivaHoras ?? 0) >= HORAS_VUELVE && anteriores.length > 0;
  if (vuelve) perfiles.add('vuelve_tras_no_responder');

  const principal = intenciones[0] ?? 'otro';
  const ultimoNegocio = [...anteriores].reverse().find((t) => t.rol === 'negocio');
  const esperadas = intencionesEsperadas(ultimoNegocio?.texto).filter((i) => cerebro.intenciones.has(i));
  let momento = cerebro.intenciones.get(principal) ?? '*';
  if (SIN_CONTENIDO.has(principal) || momento === '*') {
    const delNegocio = esperadas[0] ?? (ultimoNegocio ? intencionesEn(ultimoNegocio.texto)[0] : null);
    const m = delNegocio ? cerebro.intenciones.get(delNegocio) : undefined;
    momento = m && m !== '*' ? m : anteriores.length === 0 ? 'saludo' : momento === '*' ? 'informacion' : momento;
  }
  if (vuelve && (SIN_CONTENIDO.has(principal) || principal === 'pide_informacion' || principal === 'informacion_tratamiento')) momento = 'reactivacion';

  let consulta = normalizarClasificador(resto);
  for (const r of RUIDO) consulta = consulta.replace(r, ' ');
  consulta = consulta.replace(/\s+/g, ' ').trim();
  if (!tratamientos.length && tratamientosContexto.length) {
    const t = cerebro.tratamientos.get(tratamientosContexto[0] ?? '');
    if (t) consulta = `${consulta} ${t.nombre}`.trim();
  }
  return {
    intenciones,
    esperadas,
    tratamientos,
    tratamientosContexto,
    perfiles: [...perfiles].filter((p) => cerebro.perfiles.has(p)),
    momento,
    botones,
    fijas,
    consulta,
  };
}

/** La raíz de la familia de un servicio (como en la evaluación del cerebro: `plan premium` → `plan-premium-estandar`). */
export function raizDeFamilia(cerebro: Cerebro, id: string): string | null {
  const familia = cerebro.tratamientos.get(id)?.familia;
  if (!familia) return null;
  if (cerebro.tratamientos.has(familia)) return familia;
  return familia === 'plan premium' && cerebro.tratamientos.has('plan-premium-estandar') ? 'plan-premium-estandar' : null;
}

/** Puntaje de una pieza para las señales del turno (mayor es mejor). Pura. */
export function puntaje(p: Pieza, s: Senales, cerebro: Cerebro, rangoNormal: number): number {
  const principal = s.intenciones[0] ?? 'otro';
  // «otro» del clasificador es «no la reconozco», no la intención «otro» de la taxonomía: manda la búsqueda por texto.
  const desconocida = principal === 'otro';
  const generica = desconocida || SIN_CONTENIDO.has(principal);
  let total = rangoNormal * (desconocida ? 2 : 1);
  if (!desconocida && p.intenciones.includes(principal)) total += 2;
  else if (s.intenciones.slice(1).some((i) => i !== 'otro' && p.intenciones.includes(i))) total += 1;
  else if (!desconocida && hermanas(principal).some((i) => p.intenciones.includes(i))) total += 0.7;
  if (generica && s.esperadas.some((i) => p.intenciones.includes(i))) total += desconocida ? 1.5 : 1;
  const tratamientos = s.tratamientos.length ? s.tratamientos : s.tratamientosContexto;
  // El tratamiento del que se venía hablando pesa en lo que es del servicio («¿y cuánto dura?»), no en
  // «sí, el jueves» o «gracias»: ahí manda lo que dice el mensaje.
  const delContexto = !s.tratamientos.length;
  const pesa = !delContexto || (!desconocida && DEL_TRATAMIENTO.has(principal));
  if (tratamientos.length) {
    const buscados = new Set(tratamientos.flatMap((t) => [t, raizDeFamilia(cerebro, t)]).filter((t): t is string => Boolean(t)));
    if (p.tratamientos.some((t) => buscados.has(t))) total += pesa ? (desconocida ? 0.4 : 1.2) : 0.2;
    else if (p.tratamientos.includes('*')) total += 0.2;
    else total -= pesa ? (desconocida ? 0.3 : 1) : 0.3;
  } else if (!p.tratamientos.includes('*')) {
    total -= 0.3;
  }
  if (s.perfiles.some((perfil) => p.perfiles.includes(perfil))) total += 0.8;
  if (p.momentos.includes(s.momento)) total += 0.4;
  else if (p.momentos.includes('*')) total += 0.1;
  if (p.estado === 'VIGENTE') total += 0.05;
  return total;
}

/**
 * Las piezas del turno, en orden. `candidatos` es lo que devolvió la búsqueda
 * por texto (con su rango); el resto de piezas entra con rango 0 y compite
 * por intención, tratamiento, perfil y momento. Luego se fijan las reglas de
 * perfil por estado. Pura y determinista (empates: por clave).
 */
export function ordenarPiezas(candidatos: readonly Candidato[], s: Senales, cerebro: Cerebro, k = PIEZAS_POR_TURNO): Pieza[] {
  const maximo = Math.max(0, ...candidatos.map((c) => c.rango));
  const rangos = new Map(candidatos.map((c) => [c.clave, maximo > 0 ? c.rango / maximo : 0]));
  // (E8): sin tratamiento en el mensaje ni en la conversación y con una consulta de palabras genéricas,
  // la búsqueda por texto no cuenta para las piezas de un servicio concreto (PALABRAS_GENERICAS).
  const sinTratamiento = !s.tratamientos.length && !s.tratamientosContexto.length && consultaGenerica(s.consulta);
  const rango = (p: Pieza) => (sinTratamiento && !p.tratamientos.includes('*') ? 0 : (rangos.get(p.clave) ?? 0));
  const puntuadas = [...cerebro.piezas.values()]
    .map((p) => ({ p, v: puntaje(p, s, cerebro, rango(p)) }))
    .sort((a, b) => b.v - a.v || a.p.clave.localeCompare(b.p.clave));
  // Lo que pidió un botón o un anuncio del flujo va primero (coincidencia exacta, por código).
  const fijas = s.fijas.map((c) => cerebro.piezas.get(c)).filter((p): p is Pieza => Boolean(p));
  const elegidas = [...fijas, ...puntuadas.map((x) => x.p).filter((p) => !s.fijas.includes(p.clave))].slice(0, k);

  // Reglas de perfil por estado: la mejor regla de cada perfil que aplique en este momento entra siempre.
  let fijadas = 0;
  for (const perfil of PERFILES_POR_ESTADO) {
    if (!s.perfiles.includes(perfil) || fijadas >= MAX_FIJADAS) continue;
    const suyas = new Set(cerebro.perfiles.get(perfil)?.reglas ?? []);
    if (elegidas.some((p) => suyas.has(p.clave))) {
      fijadas += 1;
      continue;
    }
    const mejor = puntuadas.find(({ p }) => suyas.has(p.clave) && (p.momentos.includes(s.momento) || p.momentos.includes('*')))
      ?? puntuadas.find(({ p }) => suyas.has(p.clave));
    if (!mejor) continue;
    elegidas.splice(Math.max(0, k - 1 - fijadas), elegidas.length >= k ? 1 : 0, mejor.p);
    fijadas += 1;
  }
  return elegidas.slice(0, k);
}

/**
 * La búsqueda por texto completo sobre las piezas del cerebro: la misma
 * configuración (`spanish` sobre `f_unaccent`) con la que se genera
 * `cerebro_pieza.tsv` en sql/007, y la misma forma que `CONSULTA_BUSQUEDA`
 * (términos unidos con O).
 */
export const CONSULTA_CEREBRO = `WITH q AS (
         SELECT to_tsquery('simple', string_agg(quote_literal(lexeme), ' | ')) AS q
         FROM unnest(to_tsvector('spanish', f_unaccent($1)))
       )
       SELECT p.clave, ts_rank_cd(p.tsv, q.q) AS rango
       FROM cerebro_pieza p, q
       WHERE q.q IS NOT NULL AND p.tsv @@ q.q
       ORDER BY rango DESC, p.clave
       LIMIT $2`;

/** Cuántos candidatos trae la búsqueda por texto antes de ordenar. */
export const CANDIDATOS_BUSQUEDA = 40;

/** Lo que necesita la recuperación de la base: una consulta con parámetros. */
export interface Consultable {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

/** Busca por texto y ordena con las señales. Lanza si la base falla (quien llama decide). */
export async function recuperarPiezas(db: Consultable, cerebro: Cerebro, entrada: EntradaRecuperacion, k = PIEZAS_POR_TURNO): Promise<{ piezas: Pieza[]; senales: Senales }> {
  const senales = senalesDe(entrada, cerebro);
  const candidatos = senales.consulta
    ? (await db.query<{ clave: string; rango: number | string }>(CONSULTA_CEREBRO, [senales.consulta, CANDIDATOS_BUSQUEDA])).rows.map((r) => ({ clave: r.clave, rango: Number(r.rango) }))
    : [];
  return { piezas: ordenarPiezas(candidatos, senales, cerebro, k), senales };
}

/** ¿Es un anuncio el mensaje? (re-exportado para quien arma la entrada). */
export { esAnuncio };
