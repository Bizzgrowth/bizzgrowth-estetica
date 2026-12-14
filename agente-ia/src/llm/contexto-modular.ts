/**
 * PLAN-CONTEXTO fase 2: el contexto por temas. Con `AGENTE_CONTEXTO=modular`
 * el modelo recibe el núcleo de siempre y solo los módulos que el turno necesita, en vez de los ~17.000 caracteres fijos
 * de cada llamada (medido: lo que escribe el cliente era menos del 1 % de la petición).
 *
 * No hay textos nuevos: el modular **poda** las instrucciones completas (`instrucciones()`) y el bloque de la base
 * (`bloqueBase`), así una regla nunca dice algo distinto en un modo y en el otro; solo se quita lo que no toca. Los temas
 * los decide el código, sobre lo que escribió el cliente (seudonimizado) y el estado de la agenda; nunca el modelo.
 * Pura.
 */
import { normalizar } from '../motor/salida';
import { IA_POR_DEFECTO } from '../comun/contratos';
import { textosDelAgente } from '../nucleo/textos-agente';
import { conHerramienta, NOTA_AGENDAR } from '../cerebro/frases-herramientas';

export type ModoContexto = 'completo' | 'modular';

/** `AGENTE_CONTEXTO`: «completo» (por defecto, como hasta hoy) o «modular». Un valor raro hace fallar el arranque. */
export function configuracionContexto(entorno: Record<string, string | undefined>): ModoContexto {
  const valor = (entorno['AGENTE_CONTEXTO'] ?? '').trim().toLowerCase() || 'completo';
  if (valor !== 'completo' && valor !== 'modular') throw new Error(`AGENTE_CONTEXTO debe ser «completo» o «modular», no «${valor}».`);
  return valor;
}

export interface TemasDelTurno {
  /** Pregunta por precio o costo (de un servicio o de la asesoría). */
  precio: boolean;
  /** «Está caro», «lo voy a pensar», «solo cotizando». */
  objecion: boolean;
  /** Quiere agendar, hay agenda en curso o una oferta de horarios. */
  agenda: boolean;
  /** Dónde quedan o cómo llegar. */
  ubicacion: boolean;
  /** Horario, días u hora (también con la agenda). */
  horario: boolean;
  /** Cuenta una necesidad o pregunta qué le sirve, sin nombrar un servicio («mi piel está flácida»). */
  necesidad: boolean;
  /** Pregunta por el cuerpo («qué tienen para el cuerpo», abdomen, piernas…). */
  cuerpo: boolean;
  /** Pregunta si puede hacérselo en su situación (antes de un viaje, de un evento…): regla 17. */
  situacion: boolean;
}

const PRECIO = /\b(?:precio|precios|cuanto (?:cuesta|vale|sale|es|cobran|me sale)|costo|costos|valor|tarifa|cotiza\w*|cuanto (?:seria|saldria))\b|\$/;
const OBJECION = /\b(?:caro|carisimo|costoso|lo voy a pensar|lo pienso|dejame pensarlo|solo (?:estoy )?cotizando|no tengo (?:plata|dinero)|muy alto)\b/;
const AGENDA = /\b(?:agend\w*|cita|citas|reserv\w*|separ\w+ (?:un|una|el|la) (?:espacio|cupo|cita)|espacio|cupo|cupos|disponib\w*|turno|asesoria para)\b/;
const UBICACION = /\b(?:donde (?:quedan|queda|estan|es)|direccion|ubicacion|ubicados|como llego|como llegar|barrio|sede|parqueadero|parquea\w*)\b/;
const HORARIO = /\b(?:horario|horarios|hora|horas|abren|cierran|atienden|sabado|sabados|domingo|domingos|festivo|festivos|lunes|martes|miercoles|jueves|viernes)\b/;
const CUERPO = /\b(?:cuerpo|corporal\w*|abdomen|barriga|piernas|brazos|gluteos|grasa|bajar de peso|espalda|cintura)\b/;
const SITUACION = /\b(?:viaje|viajo|evento|boda|matrimonio|grado|antes de (?:mi|un|una|el|la)|puedo hacerme|me puedo hacer|sirve para mi)\b/;
const NECESIDAD = /\b(?:quiero mejorar|mejorar|me (?:molesta|preocupa)|tengo (?:mucha|muchas|mucho)|caid\w*|recomienda\w*|que me sirve|que tienen para|que me puedo hacer)\b/;

/** Los temas del turno, por código. `texto`: lo que escribió (seudonimizado). `agenda`: si hay agenda en curso u oferta. */
export function temasDelTurno(texto: string, opciones: { agendaEnCurso?: boolean; pidePrecio?: boolean } = {}): TemasDelTurno {
  const t = normalizar(texto);
  const agenda = opciones.agendaEnCurso === true || AGENDA.test(t);
  return {
    precio: opciones.pidePrecio === true || PRECIO.test(t),
    objecion: OBJECION.test(t),
    agenda,
    ubicacion: UBICACION.test(t),
    horario: agenda || HORARIO.test(t),
    necesidad: NECESIDAD.test(t),
    cuerpo: CUERPO.test(t),
    situacion: SITUACION.test(t),
  };
}

/** La regla 6 corta, cuando el turno no es de agenda: lo justo para que el modelo dispare la agenda del sistema. */
// P1 (C06, conv. 611): además, que no cuente lo que hará el sistema (el modelo lo narraba delante de los cupos).
export const REGLA_6_CORTA = `6. Agendar: ${conHerramienta(IA_POR_DEFECTO.comportamiento.reglaAgendarCorta, NOTA_AGENDAR)}`;
/** La regla 6 corta vigente («Comportamiento» del CRM). */
export function regla6Corta(): string {
  return `6. Agendar: ${conHerramienta(textosDelAgente().reglaAgendar.corta, NOTA_AGENDAR)}`;
}

/**
 * Las instrucciones completas, podadas según los temas. Cada línea que se quita es de un tema que este turno no toca;
 * las guardas (reglas 1 a 5, 8 a 12, A a D, G a J) quedan siempre.
 */
export function podarInstrucciones(completas: string, temas: TemasDelTurno, costoAsesoria: string, opciones: { conMarcas?: boolean } = {}): string {
  const salida: string[] = [];
  const lineas = completas.split('\n');
  for (let i = 0; i < lineas.length; i++) {
    const l = lineas[i]!;
    // La J explica las marcas de datos ([NOMBRE], [DOCUMENTO]…): solo si hay alguna en lo que ve el modelo.
    if (l.startsWith('J. Las marcas entre corchetes') && opciones.conMarcas === false) continue;
    if (l.startsWith('6. Agendar') && !temas.agenda) {
      salida.push(regla6Corta());
      continue;
    }
    if (l.startsWith('17. ') && !temas.situacion) continue;
    if ((l.startsWith('E. ') && !temas.precio) || (l.startsWith('F. ') && !temas.objecion && !temas.precio)) continue;
    if (l.startsWith('- Persona: «Mi piel está flácida»') && !temas.necesidad) continue;
    if ((l.startsWith('- Persona: «¿Cuánto cuesta') || l.startsWith('- Persona: «¿Qué precio tiene?»')) && !temas.precio) continue;
    if (l.startsWith('- Persona: «Antes de agendar quiero saber qué tienen para el cuerpo»') && !temas.cuerpo) continue;
    if (l.startsWith('Dirección: ') && !temas.ubicacion && !temas.horario) {
      // De los datos publicados, solo la asesoría (va en todas las respuestas de precio y en la oferta).
      salida.push(`Asesoría: ${costoAsesoria}.`);
      continue;
    }
    salida.push(l);
  }
  // Sin ningún ejemplo debajo, el encabezado de los ejemplos sobra.
  const k = salida.findIndex((l) => l.startsWith('Ejemplos del tono'));
  if (k >= 0 && !salida[k + 1]?.startsWith('- Persona:')) salida.splice(k, 1);
  return salida.join('\n');
}

/** ¿Va la fecha, la hora y los festivos? Solo si el turno habla de días u horas o agenda. */
export function llevaFecha(temas: TemasDelTurno): boolean {
  return temas.agenda || temas.horario;
}
