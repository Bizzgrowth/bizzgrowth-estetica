import { normalizar } from '../motor/salida';
import { documentoEscrito, edadEscrita, nombreEscrito } from '../cerebro/anclaje';
import { Marcadores, MARCADOR_NUMERADO } from './marcadores';
import { tramosDeLaConversacion } from './tramos';
import type { DatosCita, EntradaRevisor, EstadoRevisor, RequisitoConfirmar } from './tipos';

/*
 * S2b: lo que VE el modelo revisor (`VistaRevisor`), armado desde la entrada en claro. Todo lo personal pasa por
 * `Marcadores` (ver marcadores.ts). Esto es exactamente lo que sale hacia LiteLLM en el mensaje `user` (JSON).
 */

/** Cuántos tramos anteriores ve (los más recientes) y los largos máximos: la llamada tiene que ser rápida y barata. */
// R7 (H-R7-6, coste: el revisor era ≈ 35 % de los tokens, ≈ 2.600 por llamada): 5 tramos recientes (antes 8) y 1.200
// caracteres por herramienta (antes 2.000). Lo que ella escribió antes sigue contando para los datos (`prepararVista`).
// R9 (coste: ≈ 55 % de los tokens): 3 tramos (antes 5), 500 caracteres por respuesta del agente (antes 700) y 900 por
// herramienta (antes 1.200). Las comprobaciones de código siguen viendo TODA la conversación (`fuentesPrevias`).
export const TRAMOS_ANTERIORES_MAX = 3;
export const LARGO_PERSONA = 600;
export const LARGO_AGENTE = 500;
export const LARGO_ACTUAL = 900;
export const MENSAJES_ACTUALES_MAX = 15;
export const HERRAMIENTAS_MAX = 6;
/** (simulador: con 900 no veía la ficha completa ni los cupos de ver_horarios y los daba por inventados). */
export const LARGO_HERRAMIENTA = 4_000;
export const LARGO_CANDIDATA = 2_500;

export interface VistaRevisor {
  tramosAnteriores: { persona: string[]; agente: string }[];
  /** TODOS los mensajes de la persona desde la última respuesta del agente, numerados desde 1. */
  tramoActual: { n: number; texto: string }[];
  candidata: string;
  candidataPasaAPersona: boolean;
  datosDelTurno: Record<string, string | null>;
  datosAntes: Record<string, string | null>;
  estado: {
    cita: EstadoRevisor['cita'];
    tiene: readonly RequisitoConfirmar[];
    faltan: readonly RequisitoConfirmar[];
    /** Lo que falta COMPROBADO por el código contra lo que ella escribió (manda sobre `faltan`). */
    faltanSegunElTexto: RequisitoConfirmar[];
    horariosOfrecidos: readonly string[];
    quienConfirma: 'ia' | 'asesora';
    pasaAPersona: boolean;
    paraQuien: 'ella' | 'otra_persona' | 'no_se_sabe';
    /** R6 (H1): si el servicio es requisito para confirmar (con el cerebro con herramientas, no). */
    servicioRequerido?: boolean;
    /** si el horario elegido cuenta en `faltanSegunElTexto` (con el cerebro, no). */
    horarioRequerido?: boolean;
    /** el código marcó una queja (solo cuando es verdad). */
    queja?: boolean;
  };
  herramientas: { nombre: string; resultado: string }[];
  informacionNegocio: string[];
  /** El estado tal como lo vio el agente principal (bloque ESTADO del cerebro), si lo hay. */
  estadoDelAgente?: string;
  /** Qué es cada marcador personal y lo que se sabe de él, sin el valor. */
  marcadores: Record<string, string>;
  /** Avisos del código (intento de cambiar las reglas, `faltan` del sistema que no cuadra con el texto…). */
  alertas: string[];
  /** los hechos del sistema (fecha y hora del negocio, calendario, horarios verificados, política de datos). */
  hechosDelSistema?: import('./tipos').HechosDelSistema;
}

export interface VistaPreparada {
  vista: VistaRevisor;
  marcadores: Marcadores;
  /** Los marcadores numerados que aparecen en lo que escribió la persona (todos los tramos). */
  enPersona: Set<string>;
  /** Hay en lo de la persona un dato tapado sin número (de un mensaje antiguo ya seudonimizado), por clase. */
  genericosEnPersona: Set<string>;
  /** Los mensajes traen los datos tal como los escribió (si no, no se compara valor contra texto). */
  textoConDatos: boolean;
  /** corren las comprobaciones de la conversación libre (solo el cerebro con herramientas las pide). */
  conversacionLibre: boolean;
  /**
   * R9: todo lo que el agente y la persona dijeron antes (tapado, sin recortar ni limitar a los tramos recientes): fuente de
   * lo ya dicho para las comprobaciones de código (`afirmacionesSinRespaldo`). No va al modelo revisor.
   */
  fuentesPrevias: string[];
  /** R9: todo lo que ella escribió antes (tapado): cuenta para las cifras que se le repiten, nunca como fuente del negocio. */
  deEllaPrevias: string[];
  /** R10: con el nombre y la edad en claro, todo lo que ella escribió (para comparar los datos por su valor). */
  textosDeElla?: string[];
}

const recortar = (t: string, max: number) => {
  if (t.length <= max) return t;
  // Sin dejar un marcador partido.
  return `${t.slice(0, max).replace(/\[[A-Z_0-9]*$/, '')}…`;
};

/** ¿Le acaba de pedir el nombre el agente? (para leer «laura gomez» suelto como su nombre). */
const PIDE_NOMBRE = /\b(?:tu|su) nombre\b|\bnombre completo\b|\bnombres? y apellidos?\b|\bc[oó]mo te llamas\b|\bapellidos?\b/i;

export function prepararVista(e: EntradaRevisor): VistaPreparada {
  // R10: con el cerebro, lo personal ya viene tapado con sus marcadores y el nombre y la edad en claro.
  const m = new Marcadores({ soloIdentificadores: e.datosEnClaro === true });
  // 0. Lo que ya viene tapado con marcadores numerados (el cerebro) se respeta y no se reutilizan sus números.
  const d = (x: EntradaRevisor['datosAntes']) => [x?.nombre, x?.apellido, x?.numeroDocumento, typeof x?.edad === 'string' ? x.edad : null];
  m.reservar([...e.conversacion.map((c) => c.texto), e.candidata, ...d(e.datosAntes), ...d(e.datosDelTurno)]);
  // 1. Los datos primero: así el mismo valor en el texto recibe el mismo marcador.
  const datosAntes = m.datos(e.datosAntes);
  const datosDelTurno = m.datos(e.datosDelTurno);
  for (const n of e.nombresConocidos ?? []) if (n && n.trim()) m.nombre(n);

  // 2. Lo de la persona, tramo a tramo (el anterior dice si se le acababa de pedir el nombre).
  const { anteriores, actual } = tramosDeLaConversacion(e.conversacion);
  const recientes = anteriores.slice(-TRAMOS_ANTERIORES_MAX);
  // R7 (H-R7-6): el modelo revisor ve solo los tramos recientes, pero lo que ella escribió en TODOS cuenta para saber qué
  // datos ya dio (una conversación de 15 turnos dio el nombre al principio: no «falta»).
  let agenteAntes = '';
  const todasTapadas: string[][] = [];
  for (const t of anteriores) {
    todasTapadas.push(t.persona.map((p) => m.taparPersona(p, { pidioNombre: PIDE_NOMBRE.test(agenteAntes) })));
    agenteAntes = t.agente ?? '';
  }
  const personaTapada = todasTapadas.slice(todasTapadas.length - recientes.length);
  const actualTapado = actual.slice(-MENSAJES_ACTUALES_MAX).map((p) => m.taparPersona(p, { pidioNombre: PIDE_NOMBRE.test(agenteAntes) }));

  // 3. Lo del negocio, con los valores de la persona ya conocidos.
  const tramosAnteriores = recientes.map((t, i) => ({
    persona: (personaTapada[i] ?? []).map((p) => recortar(p, LARGO_PERSONA)),
    agente: recortar(m.taparNegocio(t.agente ?? ''), LARGO_AGENTE),
  }));
  const tramoActual = actualTapado.map((texto, i) => ({ n: i + 1, texto: recortar(texto, LARGO_ACTUAL) }));
  const candidata = recortar(m.taparNegocio(e.candidata), LARGO_CANDIDATA);
  const herramientas = (e.herramientas ?? []).slice(-HERRAMIENTAS_MAX).map((h) => ({
    nombre: h.nombre.slice(0, 60),
    resultado: recortar(m.taparNegocio(typeof h.resultado === 'string' ? h.resultado : JSON.stringify(h.resultado) ?? '', { red: false }), LARGO_HERRAMIENTA),
  }));
  // la ficha fija va completa en cada turno (más el catálogo y lo que no se hace): el revisor la ve toda.
  const informacionNegocio = (e.informacionNegocio ?? []).slice(0, 20).map((t) => recortar(m.taparNegocio(t, { red: false }), 600));

  const enPersona = new Set<string>();
  const genericosEnPersona = new Set<string>();
  for (const texto of [...todasTapadas.flat(), ...actualTapado]) {
    for (const x of texto.match(MARCADOR_NUMERADO) ?? []) enPersona.add(x);
    for (const g of texto.match(/\[(NOMBRE|DOCUMENTO|TELEFONO|EDAD)\]/g) ?? []) genericosEnPersona.add(g);
  }

  const estado = e.estado;
  const vista: VistaRevisor = {
    tramosAnteriores,
    tramoActual,
    candidata,
    candidataPasaAPersona: e.candidataPasaAPersona === true,
    datosDelTurno,
    datosAntes,
    estado: {
      cita: estado.cita,
      tiene: estado.tiene ?? [],
      faltan: estado.faltan ?? [],
      faltanSegunElTexto: [],
      horariosOfrecidos: (estado.horariosOfrecidos ?? []).slice(0, 10),
      quienConfirma: estado.quienConfirma ?? 'ia',
      pasaAPersona: estado.pasaAPersona === true,
      paraQuien: estado.paraQuien ?? 'no_se_sabe',
      servicioRequerido: estado.servicioRequerido !== false,
      ...(estado.horarioRequerido === false ? { horarioRequerido: false } : {}),
      ...(estado.queja ? { queja: true } : {}),
    },
    herramientas,
    informacionNegocio,
    ...(e.estadoTexto ? { estadoDelAgente: recortar(m.taparNegocio(e.estadoTexto, { red: false }), 1_500) } : {}),
    marcadores: {},
    alertas: [],
    ...(e.hechosDelSistema ? { hechosDelSistema: { ...e.hechosDelSistema, horariosVerificados: e.hechosDelSistema.horariosVerificados.slice(0, 12) } } : {}),
  };
  const textoConDatos = e.textoConDatos !== false;
  const textosDeElla = [...todasTapadas.flat(), ...actualTapado];
  vista.estado.faltanSegunElTexto = faltanSegunElTexto(vista, enPersona, genericosEnPersona, e, textoConDatos, (x) => m.esPrevio(x), m.datosEnClaro ? textosDeElla : undefined);
  vista.marcadores = m.descripcion();
  if (!textoConDatos) {
    vista.alertas.push('Los mensajes de la persona llegan sin sus datos personales (el sistema los quitó antes): no juzgues si los datos están escritos o coinciden; sí si falta alguno.');
  }
  const fuentesPrevias = anteriores.map((t) => m.taparNegocio(t.agente ?? ''));
  return { vista, marcadores: m, enPersona, genericosEnPersona, textoConDatos, conversacionLibre: e.conversacionLibre === true, fuentesPrevias, deEllaPrevias: todasTapadas.flat(), ...(m.datosEnClaro ? { textosDeElla } : {}) };
}

/** Las clases de marcador de cada dato personal. */
const CLASES_DEL_CAMPO: Record<'nombre' | 'apellido' | 'numeroDocumento' | 'edad', { numerado: RegExp; generico: string }> = {
  nombre: { numerado: /^\[(?:NOMBRE|APELLIDO)_\d+\]$/, generico: '[NOMBRE]' },
  apellido: { numerado: /^\[(?:NOMBRE|APELLIDO)_\d+\]$/, generico: '[NOMBRE]' },
  numeroDocumento: { numerado: /^\[(?:DOC|TEL)_\d+\]$/, generico: '[DOCUMENTO]' },
  edad: { numerado: /^\[EDAD_\d+\]$/, generico: '[EDAD]' },
};

/**
 * ¿Está este dato escrito por la persona? El del turno: cada uno de sus marcadores aparece en lo que ella escribió. El de
 * antes: igual, o (si el mensaje antiguo ya llegó seudonimizado sin número) hay un dato tapado de la misma clase. Pura.
 */
export function datoEscrito(
  campo: 'nombre' | 'apellido' | 'numeroDocumento' | 'edad',
  valor: string | null | undefined,
  deAntes: boolean,
  enPersona: ReadonlySet<string>,
  genericosEnPersona: ReadonlySet<string>,
  /** Marcadores que ya traía la entrada (el cerebro solo tapa así lo registrado; lo demás llega genérico). */
  esPrevio: (marcador: string) => boolean = () => false,
  /**
   * R10: con el nombre y la edad en claro, lo que ella escribió: el dato está escrito si su valor aparece (las mismas
   * reglas del anclaje de registrar_datos: cada palabra del nombre con una letra de tolerancia, la edad como número).
   */
  textosDeElla?: readonly string[],
): boolean {
  if (!valor) return false;
  const marcas = valor.match(MARCADOR_NUMERADO) ?? [];
  if (!marcas.length && textosDeElla) {
    const enClaro = campo === 'edad' ? /^\d{1,3}$/.test(valor.trim()) && edadEscrita(Number(valor.trim()), textosDeElla) : campo === 'numeroDocumento' ? documentoEscrito(valor, textosDeElla) : nombreEscrito(valor, textosDeElla);
    // Un mensaje antiguo que llegó tapado sin número ([NOMBRE], [EDAD]) puede ser el que lo dio.
    return enClaro || (deAntes && genericosEnPersona.has(CLASES_DEL_CAMPO[campo].generico));
  }
  if (!marcas.length) return false;
  if (marcas.every((x) => enPersona.has(x))) return true;
  return (deAntes || marcas.every(esPrevio)) && genericosEnPersona.has(CLASES_DEL_CAMPO[campo].generico);
}

/**
 * Coordinador (captura): al validador le llegó `faltan: []` cuando faltaban el apellido y la edad. El
 * revisor lo COMPRUEBA: cada uno de los datos para confirmar tiene que tener valor y, si es personal, estar escrito por
 * ella. El horario vale si hay uno elegido o la cita ya está apartada; el servicio, si hay uno. Pura.
 */
export function faltanSegunElTexto(
  vista: Pick<VistaRevisor, 'datosDelTurno' | 'datosAntes' | 'estado'>,
  enPersona: ReadonlySet<string>,
  genericosEnPersona: ReadonlySet<string>,
  entrada: Pick<EntradaRevisor, 'datosDelTurno' | 'datosAntes' | 'deLaFicha'>,
  textoConDatos = true,
  esPrevio: (marcador: string) => boolean = () => false,
  /** R10: con el nombre y la edad en claro, lo que ella escribió (ver `datoEscrito`). */
  textosDeElla?: readonly string[],
): RequisitoConfirmar[] {
  // Sin los datos en el texto, basta con que estén registrados (con un valor que sea un nombre: un insulto no cuenta).
  const registrado = (v: string | null | undefined) => Boolean(v && (MARCADOR_NUMERADO_UNO.test(v) || (textosDeElla && v.trim())));
  const escrito = (campo: 'nombre' | 'apellido' | 'numeroDocumento' | 'edad') =>
    textoConDatos
      ? datoEscrito(campo, vista.datosDelTurno[campo], false, enPersona, genericosEnPersona, esPrevio, textosDeElla) || datoEscrito(campo, vista.datosAntes[campo], true, enPersona, genericosEnPersona, esPrevio, textosDeElla)
      : registrado(vista.datosDelTurno[campo]) || registrado(vista.datosAntes[campo]);
  // R16 (caso fijo 7): lo que ya estaba en su ficha del CRM (de otra conversación) está dado, aunque no lo escriba otra vez aquí.
  const deLaFicha = (campo: 'nombre' | 'apellido' | 'numeroDocumento' | 'edad') => Boolean(entrada.deLaFicha?.includes(campo)) && registrado(vista.datosAntes[campo]);
  const dado = (campo: 'nombre' | 'apellido' | 'numeroDocumento' | 'edad') => escrito(campo) || deLaFicha(campo);
  const valor = (campo: keyof DatosCita) => {
    const v = entrada.datosDelTurno?.[campo] ?? entrada.datosAntes?.[campo];
    return v !== null && v !== undefined && String(v).trim() !== '';
  };
  const faltan: RequisitoConfirmar[] = [];
  if (!dado('nombre')) faltan.push('nombre');
  if (!dado('apellido')) faltan.push('apellido');
  if (!valor('tipoDocumento') || !dado('numeroDocumento')) faltan.push('documento');
  if (!dado('edad')) faltan.push('edad');
  if (vista.estado.horarioRequerido !== false && !valor('horario') && !['apartada', 'esperando_confirmacion', 'confirmada', 'apartada_para_asesora'].includes(vista.estado.cita)) faltan.push('horario');
  // R6 (H1): el servicio solo cuenta donde es requisito para confirmar (el cerebro confirma la asesoría sin él).
  if (vista.estado.servicioRequerido !== false && !valor('servicio')) faltan.push('servicio');
  return faltan;
}

const MARCADOR_NUMERADO_UNO = /\[(?:NOMBRE|APELLIDO|DOC|TEL|EDAD)_\d+\]/;

/** Sin tildes ni mayúsculas, con espacios simples. */
export const plano = (t: string) => normalizar(t).replace(/\s+/g, ' ').trim();
