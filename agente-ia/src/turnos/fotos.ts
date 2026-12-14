import { IA_POR_DEFECTO, type ContextoAgente } from '../comun/contratos';
import { mensajeFijo, textosDelAgente } from '../nucleo/textos-agente';
import { PREFIJO_MEMORIA } from '../motor/memoria';
import { FLAG_AGENDA_EN_CURSO, FLAG_OFRECIO_AGENDAR, FLAG_PERSONA_OFRECIDA, MOTIVO_PAGO } from '../motor/reglas';
import { CAMPOS_COMPROBANTE, DESCRIPCION_MAX_CARACTERES, leerComprobante, MARCA_ARCHIVO_ILEGIBLE, TIPOS_IMAGEN, type LecturaComprobante, type LecturaImagen, type TipoImagen } from '../vision/lector-imagenes';
import {
  agradecerArchivo,
  MOTIVO_CONTENIDO_SEXUAL,
  MOTIVO_FOTO_A_PERSONA,
  type Decision,
  type EstadoConversacion,
  type OpcionesDecidir,
} from './decidir';
import { sinPromesaInmediata } from './horario';

/*
 * ─── AGN INT-AG: parte 2, la foto leída entra al turno ─────────────────────────────────
 *
 * El equipo: «si manda una foto se debe extraer la… foto… si es necesario se pasa a la asesora según la
 * información recibida». La lee LectorImagenes (vision/lector-imagenes.ts) en el mismo punto donde se
 * transcribe la nota de voz (CasosTurno.leerFoto) y lo leído es el mensaje del turno: «[El cliente envió una foto:
 * …]». Aquí, lo que la decisión del turno hace con ello (puro):
 *  · flags `foto_leida` y `foto_<tipo>`, nunca la descripción (la tabla `turnos` no la ve);
 *  · si la foto necesita a una persona (`requierePersona`: comprobante, documento o criterio profesional),
 * pasa a contact center con el agradecimiento de (TEXTO_GRACIAS_FOTO, compuesto por `agradecerArchivo`: el
 *    saludo por la hora y el aviso si es el primer mensaje, y su memoria) y una nota privada «El cliente envió una
 *    foto (<tipo>): <descripción>; revisarla» que vive solo en memoria (FilaTurno.notaFoto);
 * una foto sensible sola sigue (filtro, sin pasar a nadie), como pidió el negocio;
 *  · si el turno ya pasaba a personas (urgencia, riesgo vital, pide una persona…), manda ese traspaso y la nota de la
 *    foto se suma a la suya.
 * Todo detrás de AGENTE_VISION (apagado por defecto): con él apagado ningún turno trae fotos y nada de esto corre.
 */

/** Lo que el turno sabe de una foto leída (de `LecturaImagen`). Solo en memoria y en el Redis volátil de la ráfaga. */
export interface FotoLeida {
  tipo: TipoImagen;
  requierePersona: boolean;
  /** `null` con `sensible`: esa descripción no sale del servicio. */
  descripcion: string | null;
  /** lo que se lee en un comprobante (para la nota de la persona que lo verifica); si no, ausente o `null`. */
  comprobante?: LecturaComprobante | null;
}

export const FLAG_FOTO_LEIDA = 'foto_leida';
export const PREFIJO_FOTO = 'foto_';

/** El tipo de la foto, legible para la asesora. */
const TIPO_LEGIBLE: Record<TipoImagen, string> = {
  rostro: 'rostro',
  cuerpo: 'cuerpo',
  comprobante_pago: 'comprobante de pago',
  documento: 'documento',
  captura_conversacion: 'captura de una conversación',
  publicidad: 'publicidad',
  lugar: 'lugar o fachada',
  sensible: 'sensible',
  otro: 'otra',
};

/** Lo que el turno guarda de una lectura (`leida`): sin el texto ni el formato, que no hacen falta para decidir. */
export function fotoDeLectura(lectura: Pick<LecturaImagen, 'tipo' | 'requierePersona' | 'descripcion'> & Partial<Pick<LecturaImagen, 'comprobante'>>): FotoLeida {
  return {
    tipo: lectura.tipo,
    requierePersona: lectura.requierePersona,
    descripcion: lectura.descripcion,
    ...(lectura.comprobante ? { comprobante: lectura.comprobante } : {}),
  };
}

/** Una foto guardada en el Redis volátil de la ráfaga, validada; lo que no se entiende es `null` (se ignora). */
export function fotoGuardada(valor: unknown): FotoLeida | null {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return null;
  const v = valor as Record<string, unknown>;
  if (typeof v['tipo'] !== 'string' || !(TIPOS_IMAGEN as readonly string[]).includes(v['tipo'])) return null;
  if (typeof v['requierePersona'] !== 'boolean') return null;
  const descripcion = v['descripcion'];
  if (descripcion !== null && (typeof descripcion !== 'string' || descripcion.length > DESCRIPCION_MAX_CARACTERES)) return null;
  const comprobante = v['tipo'] === 'comprobante_pago' ? leerComprobante(v['comprobante']) : null;
  return { tipo: v['tipo'] as TipoImagen, requierePersona: v['requierePersona'], descripcion, ...(comprobante ? { comprobante } : {}) };
}

/*
 * AGN (punto 9; con la lectura encendida, un comprobante recibía «¡Claro! Ya te comunico…», una
 * respuesta a algo que nadie pidió): como la asesora, se agradece lo que mandó y se dice para qué la pasa.
 */
/**
 * el asistente solo lee imágenes de pagos, nunca fotos de personas. ¿Lo que
 * escribió el cliente (normalizado) habla de un pago? Sirve para el pie de la foto y para la conversación reciente. Pura.
 */
const TEXTO_DE_PAGO =
  /\b(?:pag(?:o|os|ue|ar|ado|ada|amos|aste)|comprobante|soporte de pago|recibo|transferencia|transferi|transfiero|consignacion|consigne|consigno|abono|abone|nequi|daviplata|bancolombia|pse|deposito|deposite)\b/;
export function esTextoDePago(textoNormalizado: string): boolean {
  return TEXTO_DE_PAGO.test(textoNormalizado);
}

/**
 * Lo que escribe con una foto para preguntar si llegó al sitio o cómo llegar («¿es aquí?», «¿esta es el negocio?», «ya
 * llegué», «estoy afuera», «¿dónde queda?»), sobre el texto normalizado (sin tildes, en minúsculas). Con una foto que no se
 * abre, el modelo sabe que es una pregunta de ubicación y no una consulta especializada. Pura.
 */
const PREGUNTA_DE_UBICACION =
  /\b(?:es (?:aqui|aca|ahi|alli|por aqui|por aca|en este|en esta|este edificio|esta casa|este local)|(?:aqui|aca|ahi) es\b|es (?:esta|este) (?:la )?(?:negocio|sede|edificio|local|entrada|puerta)|esta es la (?:negocio|sede|entrada|puerta)|(?:ya )?llegue\b|estoy (?:afuera|aqui afuera|aca afuera|en la puerta|en la entrada|abajo|al frente|enfrente)|(?:donde|como) (?:queda|quedan|es la entrada|llego|entro)|cual es la entrada|por donde (?:entro|es la entrada)|es la direccion)/;
export function preguntaDeUbicacion(textoNormalizado: string): boolean {
  return PREGUNTA_DE_UBICACION.test(textoNormalizado);
}

/**
 * (conversación 5373): el turno del agente con IA habló de un pago (lo que ella escribió o lo que se le respondió:
 * medios de pago, el abono, el comprobante). Deja la conversación en el paso del pago 24 h, como las marcas del motor
 * (`FLAGS_DE_PAGO` en casos-turno.ts), para que el comprobante que mande después, sin pie, sí se lea.
 */
export const FLAG_HABLA_DE_PAGO = 'cerebro:habla_de_pago';

/**
 * por qué no se leyó la imagen o el documento del turno.
 * `no_es_pago`: la regla (solo se leen las imágenes de un pago): el modelo no dice que falló ni pide reenviarla;
 *  · `pago`: en el paso del pago no se pudo leer (algo nuestro, la lectura apagada o el tope, o ilegible por segunda vez):
 *    va el protocolo del comprobante, sin volver a pedirle que la reenvíe.
 */
export type FotoSinLeer = 'no_es_pago' | 'pago';

/** la marca del turno con un comprobante (en el paso del pago) que no se pudo leer. */
export const FLAG_FOTO_SIN_LEER = 'foto_sin_leer';
/**
 * el comprobante que no se pudo leer, para `conFotos`: como uno leído, pasa a una persona (el protocolo del
 * comprobante), con el agradecimiento del comprobante y una nota que dice que hay que mirarlo en la conversación.
 */
export const FOTO_COMPROBANTE_SIN_LEER: FotoLeida = {
  tipo: 'comprobante_pago',
  requierePersona: true,
  descripcion: 'no se pudo abrir; está en la conversación',
};

/**
 * (sin bucles): la decisión del turno con un comprobante del paso del pago que no se pudo leer (`fotoSinLeer`
 * «pago»): el protocolo del comprobante, como con uno leído, sin pedirle otra vez que lo reenvíe. Pura.
 */
export function conComprobanteSinLeer(decision: Decision, turno: TurnoConFotos): { decision: Decision; nota: string | null } {
  const r = conFotos(decision, [FOTO_COMPROBANTE_SIN_LEER], turno);
  const flags = r.decision.flags.filter((f) => f !== FLAG_FOTO_LEIDA);
  return { decision: { ...r.decision, flags: flags.includes(FLAG_FOTO_SIN_LEER) ? flags : [...flags, FLAG_FOTO_SIN_LEER] }, nota: r.nota };
}

/**
 * con una imagen o un documento que parece un comprobante, la IA agradece y dice
 * que lo están revisando, con variaciones para no sonar fija. Nunca lo da por aprobado, no anuncia el traspaso (es interno:
 * nota privada y asignación) ni promete «te escribimos» o «te confirmamos».
 */
export const TEXTOS_GRACIAS_COMPROBANTE: readonly string[] = IA_POR_DEFECTO.mensajesFijos.graciasComprobante;
export const TEXTO_GRACIAS_COMPROBANTE = TEXTOS_GRACIAS_COMPROBANTE[0]!;
/** la variación del agradecimiento, fija para el mismo comprobante (lo que se leyó de él). Pura. */
export function textoGraciasComprobante(fotos: readonly FotoLeida[]): string {
  const base = JSON.stringify(fotos.filter((f) => f.tipo === 'comprobante_pago').map((f) => [f.descripcion, f.comprobante ?? null]));
  let h = 0;
  for (const ch of base) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const variantes = textosDelAgente().mensajes.graciasComprobante;
  return variantes[h % variantes.length]!;
}
export const TEXTO_GRACIAS_DOCUMENTO = IA_POR_DEFECTO.mensajesFijos.graciasDocumento;
/** El agradecimiento según lo que mandó: un comprobante, un documento u otra foto que necesita a una persona. */
export function textoGraciasFotos(fotos: readonly FotoLeida[]): string {
  const aPersona = fotos.filter(fotoAPersona);
  if (aPersona.some((f) => f.tipo === 'comprobante_pago')) return textoGraciasComprobante(aPersona);
  if (aPersona.some((f) => f.tipo === 'documento')) return mensajeFijo('graciasDocumento');
  return mensajeFijo('graciasFoto');
}

/** ¿Pasa esta foto a una persona? Si lo pide la lectura, salvo una sensible (filtro). */
export function fotoAPersona(foto: FotoLeida): boolean {
  return foto.requierePersona && foto.tipo !== 'sensible';
}

/** cómo se nombra cada dato leído de un comprobante en la nota. */
const NOMBRE_DATO_COMPROBANTE: Record<(typeof CAMPOS_COMPROBANTE)[number], string> = {
  monto: 'monto',
  fecha: 'fecha',
  hora: 'hora',
  medio: 'banco o medio',
  destinatario: 'a quién se pagó',
  cuenta: 'cuenta',
  referencia: 'referencia',
};

/**
 * (conversación 3464): lo que se lee en la imagen de un comprobante, dicho como lectura por verificar
 * (la IA nunca da el pago por bueno). `null`: no se leyó nada. Pura.
 */
export function lineaDelComprobante(c: LecturaComprobante | null | undefined): string | null {
  if (!c) return null;
  const partes = CAMPOS_COMPROBANTE.filter((k) => c[k]).map((k) => `${NOMBRE_DATO_COMPROBANTE[k]}: ${c[k]}`);
  return partes.length ? `Lo que se lee en la imagen (por verificar; la IA no lo dio por pagado): ${partes.join('; ')}.` : null;
}

/** La nota privada de las fotos que pasan a una persona, una línea por foto. Solo en memoria (nunca en la base). */
export function notaDeFotos(fotos: readonly FotoLeida[]): string | null {
  const lineas = fotos.filter(fotoAPersona).map((f) => {
    const tipo = TIPO_LEGIBLE[f.tipo];
    const descripcion = f.descripcion?.replace(/[\s.;:,]+$/u, '') ?? '';
    const base = descripcion ? `El cliente envió una foto (${tipo}): ${descripcion}; revisarla.` : `El cliente envió una foto (${tipo}); revisarla.`;
    const leido = f.tipo === 'comprobante_pago' ? lineaDelComprobante(f.comprobante) : null;
    return leido ? `${base} ${leido}` : base;
  });
  return lineas.length ? lineas.join('\n') : null;
}

/**
 * Lo que `conFotos` necesita del turno para componer el agradecimiento como (`agradecerArchivo`): el estado, el
 * contexto del CRM (`null` en una conversación que ya no es del bot: entonces no hay respuesta que cambiar) y las
 * opciones con que se decidió (cerebro, saludo, memoria de la agenda, asesora previa, contacto conocido).
 */
export interface TurnoConFotos {
  actual: EstadoConversacion;
  contexto: ContextoAgente | null;
  opciones: OpcionesDecidir;
  /**
   * A-INTAG H1 (aplicado en): el turno solo trae fotos leídas, ningún texto escrito por la
   * cliente (`soloTextoDeFotos`). Entonces el traspaso que el motor saca del texto leído (un «comprobante» → pago; una
   * captura que cita «quiero hablar con una persona» → pide una persona) no se le contesta como a una petición.
   */
  soloFotos?: boolean;
}

/** El texto de un turno que solo trae lecturas de fotos («[El cliente envió …]», también sus marcas). Pura. */
export function soloTextoDeFotos(texto: string): boolean {
  const partes = texto.split(' ').map((t) => t.trim()).filter(Boolean);
  return partes.length > 0 && partes.every((t) => t.startsWith('[El cliente envió'));
}

/** Flags que dicen algo que se le dijo al cliente: si la respuesta pasa a ser el agradecimiento, no se guardan (como). */
const DICHO_A_LA_CLIENTE: ReadonlySet<string> = new Set([FLAG_AGENDA_EN_CURSO, FLAG_OFRECIO_AGENDAR, FLAG_PERSONA_OFRECIDA]);

/** La marca que el turno dejaba antes del traspaso por la foto, como un «también» de la nota y de las etiquetas. */
const TAMBIEN_DE_MOTIVO: Record<string, string> = {
  especializado: 'tambien_tema_sensible',
  area_negocio: 'tambien_tema_sensible',
  revocacion_datos: 'tambien_datos',
  solicitud_datos: 'tambien_datos',
};

/**
 * La decisión del turno con sus fotos leídas (ver el comentario de arriba) y la nota privada de la foto para el paso a
 * personas (`null`: no hay). Pura.
 */
export function conFotos(decision: Decision, fotos: readonly FotoLeida[], turno: TurnoConFotos): { decision: Decision; nota: string | null } {
  if (!fotos.length) return { decision, nota: null };
  const nuevos = [FLAG_FOTO_LEIDA, ...fotos.map((f) => `${PREFIJO_FOTO}${f.tipo}`)].filter((f, i, todos) => todos.indexOf(f) === i && !decision.flags.includes(f));
  const conFlags: Decision = { ...decision, flags: [...decision.flags, ...nuevos] };
  const nota = notaDeFotos(fotos);
  // A-INTAG H1 (aplicado en AGN, con el punto 9): si el cliente solo mandó fotos, el traspaso que el motor sacó
  // del texto leído (un «comprobante» → el paso del pago; la frase de una captura → pide una persona) no se le contesta
  // como a una petición («¡Claro! Ya te comunico…»): se le agradece lo que mandó. Si además escribió («Hola /
  // [comprobante] / listo»), el traspaso de pago de siempre.
  const peticionDeLaFoto =
    decision.escalar &&
    (turno.soloFotos === true && (decision.motivo === MOTIVO_PAGO || decision.motivo === 'pide_humano'));
  // el contenido sexual nunca pasa a una persona (también si la ráfaga trae además otra foto que lo pediría).
  if (decision.motivo === MOTIVO_CONTENIDO_SEXUAL || (!nota && !peticionDeLaFoto)) return { decision: conFlags, nota: null };
  // Ya pasa a personas por otro motivo (urgencia, riesgo vital, pide una persona, agenda…): manda ese, con la nota.
  if (decision.escalar && !peticionDeLaFoto) return { decision: conFlags, nota };
  // Sin nada que decirle (una conversación de personas, donde la IA ya calla): como hoy.
  if (decision.respuesta === null || !turno.contexto) return { decision: conFlags, nota: null };
  const { actual } = turno;
  // el mismo agradecimiento que una foto sin leer, compuesto igual; su memoria reemplaza a la de la respuesta del
  // motor, que no se envía (si no, la conversación «recordaría» frases que el cliente nunca recibió).
  // AGN (punto 9): el comprobante y el documento, con su propio agradecimiento (y el saludo de una línea si es el
  // primer mensaje: el texto ya dice que la pasa con una asesora).
  const graciasTexto = textoGraciasFotos(fotos);
  // fuera del horario de atención, dice cuándo escribe una persona, nunca «ya te comunico» (horario.ts).
  const gracias = agradecerArchivo(sinPromesaInmediata(graciasTexto, decision.cuandoEscribePersona), actual, turno.contexto, turno.opciones, graciasTexto !== mensajeFijo('graciasFoto'));
  const respuesta = gracias.texto;
  const tambien = [
    ...(decision.motivo && TAMBIEN_DE_MOTIVO[decision.motivo] ? [TAMBIEN_DE_MOTIVO[decision.motivo]!] : []),
  ];
  const flags = [...conFlags.flags.filter((f) => !DICHO_A_LA_CLIENTE.has(f) && !f.startsWith(PREFIJO_MEMORIA)), ...gracias.flags];
  return {
    decision: {
      ...conFlags,
      respuesta,
      escalar: true,
      marca: false,
      motivo: MOTIVO_FOTO_A_PERSONA,
      flags: [...flags, ...tambien.filter((f, i) => tambien.indexOf(f) === i && !flags.includes(f))],
      // Lo que el motor contó por el texto de la foto («$10.000» de un comprobante cuenta como pedir el precio) no se le
      // dijo al cliente: la insistencia en el precio queda como estaba.
      siguiente: { ...decision.siguiente, insistenciasPrecio: actual.insistenciasPrecio, identificada: true, estado: 'escalada' },
    },
    nota,
  };
}

/*
 * ───: el archivo que no se pudo abrir ──────────────────────────────────────────────────────────
 *
 * El equipo: «si no se puede leer, la IA le pide al cliente que lo reenvíe como foto o captura» (antes: «¡Gracias
 * por el archivo!» y pasaba a una persona). Con el cerebro, la marca (MARCA_ARCHIVO_ILEGIBLE) es parte de su mensaje y el
 * modelo se lo pide con sus palabras. En el camino de reglas, esto: el texto fijo de abajo, sin traspaso, salvo que el
 * turno pase a una persona por otro motivo (riesgo vital, urgencia, pide una persona…), que manda. Un «ya pagué» junto al
 * archivo ilegible tampoco pasa: se le pide reenviar el comprobante.
 */
export const TEXTO_REENVIAR_ARCHIVO = IA_POR_DEFECTO.mensajesFijos.reenviarArchivo;
export const FLAG_ARCHIVO_ILEGIBLE = 'archivo_ilegible';

/** ¿Trae el texto del turno la marca de un archivo que no se pudo abrir? Pura. */
export function traeArchivoIlegible(texto: string): boolean {
  return texto.includes(MARCA_ARCHIVO_ILEGIBLE);
}

/** La decisión del turno (camino de reglas) con un archivo que no se pudo abrir: pedir que lo reenvíe. Pura. */
export function conArchivoIlegible(decision: Decision, turno: TurnoConFotos): Decision {
  if (decision.respuesta === null || !turno.contexto) return decision;
  if (decision.escalar && decision.motivo !== MOTIVO_PAGO) return { ...decision, flags: [...decision.flags, FLAG_ARCHIVO_ILEGIBLE] };
  const pedido = agradecerArchivo(mensajeFijo('reenviarArchivo'), turno.actual, turno.contexto, turno.opciones);
  // Lo que el motor sacó de la marca (el respaldo genérico, el paso del pago) no se le dijo: sale; su memoria, la del pedido.
  const flags = [
    ...decision.flags.filter((f) => f !== MOTIVO_PAGO && f !== 'respaldo' && f !== 'saludo' && !DICHO_A_LA_CLIENTE.has(f) && !f.startsWith(PREFIJO_MEMORIA)),
    FLAG_ARCHIVO_ILEGIBLE,
    ...pedido.flags,
  ];
  return {
    ...decision,
    respuesta: pedido.texto,
    escalar: false,
    marca: false,
    motivo: null,
    flags: flags.filter((f, i) => flags.indexOf(f) === i),
    siguiente: { ...decision.siguiente, insistenciasPrecio: turno.actual.insistenciasPrecio, identificada: true, estado: turno.actual.estado },
  };
}
