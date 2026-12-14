/**
 * (de;«Escalamiento inteligente» yES-02): el resumen de TODA la
 * conversación que lee la asesora en la nota del traspaso, sin nombre ni datos del cliente: sus
 * intereses, las preguntas que ya se le respondieron, sus objeciones, cuántas veces preguntó el precio, el idioma y la
 * fecha y la hora que pidió. El motivo exacto ya va en la nota («Por qué: …»).
 *
 * Sale de los flags de los turnos de la conversación (que nunca llevan el nombre ni el texto del cliente). Puro: la
 * lectura de la base la hace CasosTurno. Antes, «Lo que ya dio» solo miraba los flags del turno del traspaso (A-AND,
 * sonda de la captura 1).
 */
import { PREFIJO_AGENDA } from '../motor/reglas';
import { PREFIJO_MEMORIA } from '../motor/memoria';

const PREFIJO_INTERES = 'interes:';
const PREFIJO_PLANTILLA = 'plantilla:';
/**
 * (caso 3 del sandbox, #1008): el turno que redactó el cerebro con herramientas. En él, los flags de
 * conversación del motor de reglas NO dicen lo que pasó: el motor clasifica el texto del cliente con palabras clave
 * («algo para mejorar mis ventas» → `interes:total-face`; «cuáles horarios hay» → `informacion_negocio`), pero la respuesta
 * que salió la escribió el modelo (le ofreció cupos; nunca le habló de plan total ni le dio la dirección). La nota
 * decía «intereses: plan total. preguntas ya respondidas: la dirección y el horario», que ella nunca preguntó. De esos
 * turnos el resumen toma solo HECHOS registrados: lo que dejaron las herramientas (la reserva) y el estado de la conversación (idioma).
 */
const DEL_CEREBRO = 'cerebro:herramientas';

/** Lo que la asesora lee de cada flag del motor que respondió algo. */
const PREGUNTAS_POR_FLAG: Readonly<Record<string, string>> = {
  precio_asesoria: 'el valor de la asesoría',
  informacion_negocio: 'la dirección y el horario',
  datos_negocio_por_codigo: 'la dirección y el horario',
  pagos_medios: 'los medios de pago',
  pagos_promociones: 'las promociones (se le dijo que el equipo se las confirma al agendar)',
  servicio: 'la información del servicio',
  mas_informacion_con_interes: 'el siguiente paso (la asesoría)',
  criterio_profesional: 'si se puede hacer en su situación (lo define el profesional)',
  identidad_ia: 'si habla con un asistente virtual (se le dijo que sí)',
  institucional: 'quién es el profesional o el negocio',
  regla5_d129: 'una pregunta que el agente no pudo responder con la información cargada (le dijo que el profesional o el equipo se lo confirma)',
};
const OBJECIONES: Readonly<Record<string, string>> = {
  objecion_precio: 'le parece caro',
  objecion_pensarlo: 'lo va a pensar',
  objecion_tiempo: 'no tiene tiempo ahora',
  cierre_rechazo: 'dijo que no le interesa',
};

export interface OpcionesResumen {
  /** El título de una pieza del cerebro (`PR-011` → «¿Cuánto dura el efecto? ¿Cuántas sesiones?»), si se conoce. */
  titulo?: (clave: string) => string | null;
}

/**
 * El resumen de la conversación para la nota del traspaso, o `null` si no hay nada que decir. `filas`: los flags de sus
 * turnos, del más viejo al más nuevo. Nunca lleva el nombre: los flags no lo llevan.
 */
export function resumenDeConversacion(filas: readonly { flags: readonly string[] | null }[], opciones: OpcionesResumen = {}): string | null {
  const intereses: string[] = [];
  const preguntas: string[] = [];
  const objeciones: string[] = [];
  let preciosPreguntados = 0;
  let ingles = false;
  let dia: string | null = null;
  let hora: string | null = null;
  let reserva: string | null = null;
  const anadir = (lista: string[], valor: string) => {
    if (valor && !lista.includes(valor)) lista.push(valor);
  };
  for (const fila of filas) {
    const flags = fila.flags ?? [];
    if (flags.includes(DEL_CEREBRO)) {
      // Solo hechos (ver DEL_CEREBRO): ni intereses, ni preguntas, ni objeciones, ni el día y la hora que leyó el motor.
      for (const f of flags) {
        if (f === 'idioma:en') ingles = true;
        else if (f.startsWith('agenda_ia:reserva=')) reserva = f.slice('agenda_ia:reserva='.length);
      }
      continue;
    }
    for (const f of flags) {
      if (f.startsWith(PREFIJO_INTERES)) anadir(intereses, f.slice(PREFIJO_INTERES.length).replace(/-/g, ' '));
      // EVAL-REV A3 (B cambio 5): las fichas de la base que vio el modelo (`base:<ficha>`) NO son intereses. Con el
      // modelo real (caso-fecha--nota-872, 2 de 2) daban uno falso: «plan mensual capilar» trae también la
      // ficha «Tratamientos corporales» (su alias «plan mensual») y lo dicho antes en la conversación. Lo que el modelo
      // resumió va en la misma nota («Resumen del agente»).
      // B cambio 5 (con el cambio 3): la regla 5 que no salió no es «una pregunta que el agente no pudo responder».
      else if (f === 'regla5_d129' && flags.includes('regla5_no_salio')) continue;
      else if (f.startsWith(PREFIJO_PLANTILLA)) {
        const clave = f.slice(PREFIJO_PLANTILLA.length);
        const titulo = opciones.titulo?.(clave) ?? null;
        anadir(preguntas, titulo ? `«${titulo}» (${clave})` : clave);
      } else if (f === 'pagos') {
        // Turnos de antes de EVAL-REV A3 (sin `pagos_medios` ni `pagos_promociones`): no se sabe cuál de las dos.
        if (!flags.includes('pagos_medios') && !flags.includes('pagos_promociones')) anadir(preguntas, 'los medios de pago o las promociones');
      } else if (f in PREGUNTAS_POR_FLAG) anadir(preguntas, PREGUNTAS_POR_FLAG[f]!);
      else if (f in OBJECIONES) anadir(objeciones, OBJECIONES[f]!);
      else if (f.startsWith('no_se_realiza:')) anadir(preguntas, `un servicio que el negocio no realiza (${f.slice('no_se_realiza:'.length).replace(/-/g, ' ')}): se le dijo que no`);
      else if (f.startsWith('fuera_de_catalogo:')) anadir(preguntas, `un servicio fuera del catálogo (${f.slice('fuera_de_catalogo:'.length).replace(/-/g, ' ')}): se le dijo que no lo tenemos`);
      else if (f === 'idioma:en') ingles = true;
      else if (f.startsWith(`${PREFIJO_AGENDA}dia=`) && !f.startsWith(PREFIJO_MEMORIA)) dia = f.slice(`${PREFIJO_AGENDA}dia=`.length);
      else if (f.startsWith(`${PREFIJO_AGENDA}hora=`)) hora = f.slice(`${PREFIJO_AGENDA}hora=`.length);
      else if (f.startsWith('agenda_ia:reserva=')) reserva = f.slice('agenda_ia:reserva='.length);
    }
    if (flags.includes('precio_bloqueado') && !flags.includes('precio_asesoria')) {
      preciosPreguntados += 1;
      anadir(preguntas, 'el precio del servicio (se le explicó que depende de la asesoría)');
    }
  }
  const partes = [
    ...(intereses.length ? [`intereses: ${intereses.join(', ')}`] : []),
    ...(preguntas.length ? [`preguntas ya respondidas: ${preguntas.join('; ')}`] : []),
    ...(objeciones.length ? [`objeciones: ${objeciones.join(', ')}`] : []),
    ...(preciosPreguntados ? [`preguntó el precio ${preciosPreguntados === 1 ? 'una vez' : `${preciosPreguntados} veces`}`] : []),
    `idioma: ${ingles ? 'inglés (escríbele en inglés)' : 'español'}`,
    ...(dia || hora ? [`fecha y hora pedidas: ${[dia, hora].filter(Boolean).join(', ')}`] : []),
    ...(reserva ? [`reserva de la agenda de la IA: ${reserva}`] : []),
  ];
  // Solo el idioma no es un resumen.
  if (partes.length === 1 && !ingles) return null;
  return `Resumen de la conversación (sin datos personales): ${partes.join('. ')}.`;
}
