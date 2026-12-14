/**
 * Base de conocimiento del negocio («carga la base en el agente»).
 *
 * UNA sola fuente para lo que el modelo sabe del negocio: `conocimiento/base-conocimiento.json`, revisada con las
 * asesoras (documento «Pendientes para confirmar con las asesoras» y «Preguntas para las asesoras»). Sustituye,
 * en lo que ve el modelo, a la información de la web, al manual 2.0 y al texto del cerebro: varias fuentes con datos
 * distintos para lo mismo hacían que el modelo eligiera al azar (banco, caso 541).
 *
 * En cada turno van siempre los datos del negocio, las reglas comunes a todos los servicios, «si preguntan por X,
 * ofrecer Y» y lo que no se hace, y las fichas de los servicios que se nombran en la conversación (hasta 3). Sin
 * embeddings: palabras normalizadas. Pura salvo la carga del archivo.
 *
 * Lo que el modelo NO ve (auditoría, antes de desplegar), por código:
 *  · un dato marcado `informacion_general_sin_confirmar` (lo completó Claude, no el negocio);
 *  · un dato que la verificación de su salida rechazaría como indicación profesional (cuidados, contraindicaciones: regla 3
 *    del prompt; si lo repitiera, la respuesta saldría como TEXTO_TEMA_SENSIBLE y pasaría a una persona);
 *  · las frases que la verificación de la salida rechazaría: promesas y promociones («gratis», «50 %»), enlaces (regla 9)
 *    y cifras de dinero que no son la de la asesoría (precios, el umbral del abono). El verificador no cambia;
 *  · lo que es instrucción para la asesora y choca con las reglas del prompt (pago con abonos parciales y enlace, costos
 *    por audio, la fecha de vencimiento de la promoción de spa, los enlaces);
 *  · las recomendaciones del profesional: son criterio profesional (regla 3).
 */
import { ASESORIA_POR_DEFECTO_COP } from '../comun/contratos';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizar } from '../motor/salida';
import { indicacionNegocio } from '../llm/indicacion-negocio';
import { GARANTIA, PROMESA } from '../llm/verificar-salida';
import { serviciosEnTexto } from './nombres-servicios';

interface Dato { valor: string; fuente?: string; informacion_general_sin_confirmar?: boolean }
interface Ficha { nombre: string; [campo: string]: Dato | string }
export interface Base {
  version: string;
  datos_negocio: { tema: string; valor: string }[];
  reglas_generales_servicios: { tema: string; valor: string; general?: boolean }[];
  servicios: Ficha[];
  otros_servicios: { nombre: string; datos: Record<string, string> }[];
  si_preguntan_por_ofrecer: { pregunta: string; ofrecer: string }[];
  no_se_hace: { que: string }[];
  recomendaciones_profesional: string[];
}

// (el negocio): «La IA es un asesor, no un profesional de salud. No puede decir si un cliente
// es apto o no». Por eso `quien_no` (contraindicaciones) ya no va al modelo: con él, la IA terminaba juzgando la aptitud.
const CAMPOS: [string, string][] = [
  ['que_es', 'Qué es'], ['para_quien', 'Para quién'], ['sesiones', 'Sesiones'],
  ['duracion', 'Duración del servicio'], ['recuperacion', 'Recuperación y cuidados'], ['resultados', 'Cuándo se ven los resultados'],
  ['dura', 'Cuánto dura el resultado'], ['extra', 'Además'],
];


/** Valor de la asesoría que publica la base (también lo trae el CRM): la única cifra de dinero que ve el modelo. */
/**
 * La única cifra de dinero que la base puede dejarle al modelo: el costo de la asesoría.: ya no es un número
 * escrito en el código (300.000): es el de los ajustes del CRM (`costoAsesoriaCop`), que agente-llm.ts pasa en cada turno
 * a `bloqueBase` y a `buscarEnBase`. Este valor solo se usa si nadie lo pasa (pruebas y el anuncio, que no lleva cifras).
 */
// el respaldo es el del contrato (la misma cifra con que el CRM siembra la cuenta), no uno escrito aquí.
const ASESORIA_POR_DEFECTO = ASESORIA_POR_DEFECTO_COP;
let asesoriaVigente = ASESORIA_POR_DEFECTO;
/** Fija la cifra de la asesoría que se deja pasar (la de los ajustes del CRM). Un valor inválido se ignora. */
function conAsesoria(cop: number | null | undefined): void {
  asesoriaVigente = typeof cop === 'number' && Number.isFinite(cop) && cop > 0 ? cop : ASESORIA_POR_DEFECTO;
}

/** Datos del negocio que son instrucción para la asesora y chocan con las reglas del prompt (ver la cabecera). */
// «Confirmación de citas» («el equipo le confirma la cita») choca con la Agenda de la IA; quién confirma lo
// dice la regla 6 según el modo vigente.
const SOLO_PARA_EL_EQUIPO: ReadonlySet<string> = new Set(['Confirmación de citas', 'Pago de la asesoría', 'Costos', 'Enlaces', 'Clientes antiguas', 'Seguimiento', 'Quejas']);
/** Reglas comunes que son criterio profesional (regla 3 del prompt) aunque la verificación no las reconozca como tal. */
const REGLAS_FUERA: ReadonlySet<string> = new Set(['Anticoagulantes']);
/**
 * Datos sueltos de «otros servicios» que no van al modelo: un precio, el nombre de otro profesional (regla 4) y lo
 * que el negocio dice que hace la sueroterapia (promesas de resultado).
 */
const CLAVES_FUERA: ReadonlySet<string> = new Set(['precio', 'profesional', 'indicaciones']);

const ENLACE = /https?:\/\/|www\.|bit\.ly/i;
/** Cifras de dinero (100.000, 1.500.000, 150 mil): fuera de la frase si no son de la asesoría. */
const CIFRA_DINERO = /\b(\d{1,3}(?:\.\d{3})+|\d+ mil)\b/g;
const valorDeCifra = (c: string): number => (/ mil$/.test(c) ? Number(c.replace(/ mil$/, '')) * 1000 : Number(c.replace(/\./g, '')));

/**
 * Un dato tal como lo ve el modelo, o `null` si no va. Lo que la verificación de la salida (verificar-salida.ts, sin
 * cambios) rechazaría, el modelo no lo ve: nada si es una indicación profesional, y fuera las frases con una promesa o una
 * promoción («gratis», «50 %», «descuento»), con un enlace o con una cifra de dinero que no es la de la asesoría.
 * Segunda auditoría: abrir el verificador a las promociones de la base dejaba huecos en los dos sentidos.
 */
export function paraElModelo(valor: string): string | null {
  if (indicacionNegocio(valor)) return null;
  // sin partir en abreviaturas. «El profesional atiende…» se partía en «La Prof.» (fuera) y «Elena
  // atiende lunes, miércoles y viernes» (dentro): el modelo recibía justo lo que la regla 4 quiere ocultar.
  const frases = valor.split(/(?<!\b(?:Dra|Dr|Sra|Sr|Cl|No|Núm|aprox|p\. ej|etc)\.)(?<=[.!?])\s+/).filter((f) => {
    const n = normalizar(f);
    // Tampoco con quién es la asesoría (regla 4: no prometer que sea con el profesional ni nombrar a otros profesionales).
    if (ENLACE.test(f) || /\b(?:dra|profesional|dr|profesional)\b/.test(n) || PROMESA.test(n) || GARANTIA.test(n)) return false;
    return [...f.matchAll(CIFRA_DINERO)].every((m) => {
      const v = valorDeCifra(m[1] ?? '');
      return v < 10_000 || v === asesoriaVigente;
    });
  });
  const texto = frases.join(' ').trim();
  return texto ? texto : null;
}

let cache: Base | null | undefined;
export function base(): Base | null {
  if (cache !== undefined) return cache;
  const candidatas = [join(process.cwd(), 'conocimiento', 'base-conocimiento.json'), join(__dirname, '..', '..', 'conocimiento', 'base-conocimiento.json')];
  const ruta = candidatas.find((r) => existsSync(r));
  try {
    cache = ruta ? (JSON.parse(readFileSync(ruta, 'utf8')) as Base) : null;
  } catch {
    cache = null;
  }
  return cache;
}

/** Solo para las pruebas del camino sin base (el archivo va siempre en la imagen): `null` sin base, `undefined` la vuelve a leer. */
export function fijarBase(b: Base | null | undefined): void {
  cache = b;
}

/**
 * Los servicios nombrados, en el orden en que aparecen: primero los del mensaje del turno, luego los de la
 * conversación. Hasta `max`. El reconocimiento (tildes, guiones, plurales, errores de una letra) y los sinónimos (datos en
 * `conocimiento/sinonimos-servicios.json`) están en nombres-servicios.ts.
 */
export function serviciosNombrados(actual: string, conversacion: readonly string[], max = 3): string[] {
  const ahora = serviciosEnTexto(actual);
  const antes = serviciosEnTexto(conversacion.join(' \n '));
  return [...new Set([...ahora, ...antes])].slice(0, max);
}

/** Una ficha con información técnica del negocio delante (para `conManual`): sesiones, duración, recuperación, resultados. */
const CAMPO_TECNICO = /\n {2}- (?:Sesiones|Duración del servicio|Recuperación y cuidados|Cuándo se ven los resultados|Cuánto dura el resultado):/;
// Un servicio cuyo nombre la verificación toma por indicación profesional («Masajes relajantes», «Drenaje linfático»:
// patrón masaje_drenaje) no va: si el modelo lo nombrara, la respuesta saldría como TEXTO_TEMA_SENSIBLE.
const ficha = (f: Ficha): string => {
  if (indicacionNegocio(f.nombre)) return '';
  const lineas = CAMPOS.flatMap(([k, etq]) => {
    const d = f[k];
    const valor = d && typeof d === 'object' && d.valor && !d.informacion_general_sin_confirmar ? paraElModelo(d.valor) : null;
    return valor ? [`  - ${etq}: ${valor}`] : [];
  });
  return lineas.length ? `- ${f.nombre}:\n${lineas.join('\n')}` : '';
};
const otro = (o: { nombre: string; datos: Record<string, string> }): string => {
  if (indicacionNegocio(o.nombre)) return '';
  const lineas = Object.entries(o.datos).flatMap(([k, v]) => {
    // «no en: Embarazo» es una indicación profesional aunque «Embarazo» solo no lo sea.
    const valor = CLAVES_FUERA.has(k) || indicacionNegocio(`${k.replace(/_/g, ' ')}: ${v}`) ? null : paraElModelo(v);
    return valor ? [`  - ${k.replace(/_/g, ' ')}: ${valor}`] : [];
  });
  return lineas.length ? `- ${o.nombre}:\n${lineas.join('\n')}` : '';
};
const datosDelNegocio = (b: Base): string[] =>
  b.datos_negocio.flatMap((d) => {
    const valor = SOLO_PARA_EL_EQUIPO.has(d.tema) ? null : paraElModelo(d.valor);
    return valor ? [`- ${d.tema}: ${valor}`] : [];
  });

/** Los nombres de todo lo que hace el negocio (fichas y otros), sin los que la verificación tomaría por sensibles. Pura. */
export function indiceDeServicios(b: Base): string[] {
  return [...b.servicios.map((p) => p.nombre), ...b.otros_servicios.map((o) => o.nombre)].filter((n) => !indicacionNegocio(n));
}

/**
 * El bloque BASE del NEGOCIO del turno. `actual` = lo que escribió el cliente en este turno; `conversacion` = lo
 * anterior (para «¿y cuánto dura?» tras nombrar un servicio); `anuncio` = titular y texto del anuncio de origen
 * (anuncio.ts). `null` si la base no está.
 */
export function bloqueBase(
  actual: string,
  conversacion: readonly string[] = [],
  anuncio: readonly string[] = [],
  asesoriaCop?: number | null,
  /** PLAN-CONTEXTO fase 2: con `modular`, solo lo que el turno necesita. Sin él, todo, como siempre. */
  opciones: { modular?: { necesidad: boolean; cuerpo: boolean } } = {},
): { texto: string; claves: string[]; servicios: string[] } | null {
  const b = base();
  if (!b) return null;
  conAsesoria(asesoriaCop);
  // ANUNCIO: los servicios que nombra el anuncio de origen (titular y texto) van detrás de los que se
  // nombran en la conversación, hasta 3 en total. Sin anuncio, los de siempre.
  const nombres = anuncio.length
    ? [...new Set([...serviciosNombrados(actual, conversacion), ...serviciosNombrados(anuncio.join('\n'), [])])].slice(0, 3)
    : serviciosNombrados(actual, conversacion);
  const conFicha = nombres.flatMap((n) => {
    const p = b.servicios.find((x) => x.nombre === n);
    const texto = p ? ficha(p) : '';
    return texto ? [{ nombre: n, texto }] : [];
  });
  const fichas = conFicha.map((x) => x.texto);
  const otros = nombres.map((n) => b.otros_servicios.find((p) => p.nombre === n)).filter((p): p is Base['otros_servicios'][number] => !!p).map(otro).filter(Boolean);
  const reglas = b.reglas_generales_servicios.filter((r) => !r.general).flatMap((r) => {
    const valor = REGLAS_FUERA.has(r.tema) ? null : paraElModelo(r.valor);
    return valor ? [`- ${r.tema}: ${valor}`] : [];
  });
  const lineas = (xs: string[]) => xs.flatMap((x) => paraElModelo(x) ?? []);
  if (opciones.modular) {
    // lo de la base que el turno no toca no va. Los datos del negocio, solo los que casan con lo que escribió (más
    // «Qué hace el negocio» y la asesoría, siempre); las reglas comunes, el índice y las listas de «si preguntan por» y
    // «no se hace», solo si hacen falta. Mismo texto que el completo, filtrado.
    const t = normalizar([actual, ...conversacion.slice(-2)].join(' '));
    const hayFichas = fichas.length > 0 || otros.length > 0;
    const datos = b.datos_negocio.flatMap((d) => {
      if (SOLO_PARA_EL_EQUIPO.has(d.tema)) return [];
      const siempre = d.tema === 'Qué hace el negocio' || d.tema === 'Asesoría';
      const pista = PISTAS_DE_DATO[d.tema];
      if (!siempre && !(pista && pista.test(t))) return [];
      const valor = paraElModelo(d.valor);
      return valor ? [`- ${d.tema}: ${valor}`] : [];
    });
    const conReglas = hayFichas || opciones.modular.necesidad || PISTAS_REGLAS.test(t);
    const conIndice = !hayFichas && (opciones.modular.necesidad || opciones.modular.cuerpo || PISTAS_INDICE.test(t));
    const siPreguntan = lineas(b.si_preguntan_por_ofrecer.filter((e) => contienePalabraDe(t, e.pregunta)).map((e) => `${e.pregunta}: ${e.ofrecer}`)).map((l) => `- ${l}`);
    const noSeHace = lineas(b.no_se_hace.filter((n) => contienePalabraDe(t, n.que)).map((n) => n.que)).map((l) => `- ${l}`);
    const podadas = [
      'Datos del negocio:',
      ...datos,
      '',
      ...(conReglas ? ['Reglas para todos los servicios:', ...reglas, ''] : []),
      ...(hayFichas ? ['Servicios de los que se habla:', ...fichas, ...otros, ''] : []),
      ...(conIndice
        ? ['Servicios que hace el negocio (si hablan de uno que no tiene su ficha arriba, pídela con buscar_conocimiento usando este nombre):', `- ${indiceDeServicios(b).join(' · ')}`, '']
        : ['Si hablan de un servicio que no tiene su ficha arriba, pídela con buscar_conocimiento.', '']),
      ...(siPreguntan.length ? ['Si preguntan por algo que el negocio no hace, ofrecer:', ...siPreguntan, ''] : []),
      ...(noSeHace.length ? ['No se hace en el negocio:', ...noSeHace] : []),
    ];
    return { texto: podadas.join('\n').trim(), claves: [`base:${b.version}`, ...nombres.map((n) => `base:${normalizar(n).replace(/[^a-z0-9]+/g, '-')}`)], servicios: conFicha.filter((x) => CAMPO_TECNICO.test(x.texto)).map((x) => x.nombre) };
  }
  const partes = [
    'Datos del negocio:',
    ...datosDelNegocio(b),
    '',
    'Reglas para todos los servicios:',
    ...reglas,
    '',
    ...(fichas.length || otros.length ? ['Servicios de los que se habla:', ...fichas, ...otros, ''] : []),
    // el índice de TODO lo que hace el negocio (solo los nombres), para que el modelo entienda lo que pide la
    // cliente con sus palabras («no me convence», «quiero algo distinto», «no sé cuál elegir») y pida la ficha correcta con
    // buscar_conocimiento, aunque el nombre no aparezca escrito.
    'Servicios que hace el negocio (si hablan de uno que no tiene su ficha arriba, pídela con buscar_conocimiento usando este nombre):',
    `- ${indiceDeServicios(b).join(' · ')}`,
    '',
    'Si preguntan por algo que el negocio no hace, ofrecer:',
    ...lineas(b.si_preguntan_por_ofrecer.map((e) => `${e.pregunta}: ${e.ofrecer}`)).map((l) => `- ${l}`),
    '',
    'No se hace en el negocio:',
    ...lineas(b.no_se_hace.map((n) => n.que)).map((l) => `- ${l}`),
  ];
  // `servicios`: los que tienen delante una ficha con datos del negocio (para `conManual`, agente-llm.ts): sin
  // ella, la información técnica de ese servicio sigue sin validar (segunda auditoría).
  return { texto: partes.join('\n').trim(), claves: [`base:${b.version}`, ...nombres.map((n) => `base:${normalizar(n).replace(/[^a-z0-9]+/g, '-')}`)], servicios: conFicha.filter((x) => CAMPO_TECNICO.test(x.texto)).map((x) => x.nombre) };
}

/** cuándo un dato del negocio toca este turno (sobre el texto normalizado). Sin pista, solo por buscar_conocimiento. */
const PISTAS_DE_DATO: Readonly<Record<string, RegExp>> = {
  Horario: /\b(?:horario|hora|horas|abren|cierran|atienden|sabado|domingo|festivo|lunes|martes|miercoles|jueves|viernes|agend\w*|cita)\b/,
  Agenda: /\b(?:agend\w*|cita|citas|mismo dia|disponib\w*|cupo|espacio)\b/,
  Parqueadero: /\b(?:parque\w*|carro|moto|estacion\w*)\b/,
  'Asesoría virtual': /\b(?:virtual|videollamada|en linea|online|otra ciudad|fuera de la ciudad|no vivo|vivo en)\b/,
  'Citas de dermatología': /\bdermatolog\w*/,
  Financiación: /\b(?:financ\w*|cuotas|credito|tarjeta|addi|sistecredito|prestamo)\b/,
  Devoluciones: /\b(?:devoluc\w*|devolver|reembols\w*|garantia)\b/,
  Profesionales: /\b(?:profesional|profesionales|medico|medicos|profesional\w*|quien (?:me )?atiende|certificad\w*|habilitad\w*)\b/,
  Productos: /\b(?:producto|productos|marca|marcas|acido|alfavit|betacal|gammaplus|plan premium|plan premium)\b/,
  'Prueba de alergia': /\balergi\w*/,
};
const PISTAS_REGLAS = /\b(?:duele|dolor|molestia|incapacidad|recuperacion|ambulatori\w*|edad|anos|inyectable\w*)\b/;
const PISTAS_INDICE = /\b(?:tratamiento|tratamientos|servicio|servicios|servicio|servicios|que hacen|que tienen|que ofrecen|opciones)\b/;
const PALABRAS_COMUNES = new Set(['para', 'como', 'esta', 'este', 'piel', 'cara', 'plan', 'mensual', 'otros', 'mismo', 'otro', 'equipo', 'similar']);
/** ¿Nombra el texto alguna palabra clave de la entrada («PLAN_PLUS», «Morpheus», «tatuajes», «arañitas»…)? */
function contienePalabraDe(textoNormalizado: string, entrada: string): boolean {
  return normalizar(entrada)
    .replace(/\(.*?\)/g, ' ')
    .split(/[^a-z0-9ñ-]+/)
    .filter((w) => w.length >= 4 && !PALABRAS_COMUNES.has(w))
    .some((w) => new RegExp(String.raw`\b${w.replace(/-/g, '[- ]?')}`).test(textoNormalizado));
}

/** Para la herramienta `buscar_conocimiento`: las fichas que casan con la consulta, o el bloque general. */
export function buscarEnBase(consulta: string, asesoriaCop?: number | null): string {
  const b = base();
  if (!b) return '';
  conAsesoria(asesoriaCop);
  const nombres = serviciosNombrados(consulta, []);
  const fichas = nombres.map((n) => b.servicios.find((p) => p.nombre === n)).filter((p): p is Ficha => !!p).map(ficha).filter(Boolean);
  const otros = nombres.map((n) => b.otros_servicios.find((p) => p.nombre === n)).filter((p): p is Base['otros_servicios'][number] => !!p).map(otro).filter(Boolean);
  const q = normalizar(consulta);
  const datos = datosDelNegocio(b).filter((l) => normalizar(l).split(/[^a-z0-9]+/).some((w) => w.length > 4 && q.includes(w)));
  return [...fichas, ...otros, ...datos].join('\n');
}
