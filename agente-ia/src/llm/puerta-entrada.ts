import { normalizar } from '../motor/salida';
import { enRafaga, enRafagaSinArrastre, hablaDeTemaSensible, preguntaPorPrecio, revocaConsentimiento, riesgoVital } from '../motor/senales';

/**
 * ¿Se llama al modelo con este mensaje? Si devuelve un motivo, no se llama:
 * el turno lo responde el motor, con el mismo texto que daría sin modelo.
 * Salud, revocación y precio se miran en el texto original
 * (no sale de aquí; seudonimizado, «soy alérgica» podría haber quedado como
 * «soy [NOMBRE]»); los datos personales, en lo ya seudonimizado.
 *
 *  · `salud`: habla de su salud, de un síntoma, de una condición o de un
 *    servicio propio («me duele», «tomo warfarina», «me pusieron los
 *    una lesión hace 3 días»). Es un dato sensible (protección de datos) y no es
 *    información general.
 *  · `revocacion`: retira la autorización de datos (protección de datos).
 *  · `datos_personales`: el mensaje sigue pareciendo una respuesta con datos
 * personales (fila 3): la persona los manda para agendar
 *    (el motor ya no los pide, G1, pero ella puede mandarlos igual) y no es
 *    información general: lo que la seudonimización no reconozca (un barrio,
 *    un nombre en minúsculas) saldría tal cual.
 *  · `precio`: pregunta el precio («¿en cuánto me sale?»). El precio es del
 * motor siempre.
 *
 * Salud, revocación y precio usan el mismo detector que el
 * motor (src/motor/senales.ts): ReglaNegocio,
 * ReglaRevocaConsentimiento y ReglaPrecio ya los resuelven antes de que el
 * turno llegue aquí; esta comprobación es la segunda defensa si el orden de
 * las reglas cambiara. salud y revocación se miran
 * también en la ráfaga (`previos`, los entrantes recientes de la misma
 * conversación), como en el motor.
 */
export function motivoParaNoLlamar(
  original: string,
  seudonimizado: string,
  previos: readonly string[] = [],
): 'riesgo_vital' | 'sensible' | 'revocacion' | 'datos_personales' | 'precio' | null {
  // b: quitarse la vida o hacerse daño nunca sale hacia el modelo (el motor ya lo pasó a personas).
  if (enRafaga(riesgoVital, original, previos)) return 'riesgo_vital';
  if (enRafagaSinArrastre(hablaDeTemaSensible, original, previos)) return 'sensible';
  if (enRafaga(revocaConsentimiento, original, previos)) return 'revocacion';
  if (pareceDatosPersonales(seudonimizado)) return 'datos_personales';
  if (preguntaPorPrecio(original)) return 'precio';
  return null;
}

// Solo aparecen cuando la persona da datos para agendar o identificarse.
const MARCADORES_DE_DATOS = /\[(FECHA|DIRECCION|DOCUMENTO)\]/;
const MARCADORES = /\[(NOMBRE|TELEFONO|CORREO|FECHA|DIRECCION|DOCUMENTO)\]/g;
const DATOS_DICHOS = /\bnaci\b|\bnacid[oa]\b|fecha de nacimiento|\bmi (direccion|cedula|documento)\b/;
const NO_SON_NOMBRE = new Set(['hola', 'buenas', 'buenos', 'dias', 'tardes', 'noches', 'gracias', 'muchas', 'ok', 'listo', 'perfecto', 'claro', 'si', 'no', 'vale']);
const PARTICULAS = new Set(['de', 'del', 'la', 'las', 'los', 'y']);

export function pareceDatosPersonales(seudonimizado: string): boolean {
  if (MARCADORES_DE_DATOS.test(seudonimizado)) return true;
  if (DATOS_DICHOS.test(normalizar(seudonimizado))) return true;
  // Tres datos o más de cualquier tipo: es el formato de datos, no una pregunta.
  const distintos = new Set(seudonimizado.match(MARCADORES) ?? []);
  if (distintos.size >= 3) return true;
  // Un nombre suelto en una línea («María Fernanda López»): de 2 a 5 palabras
  // con mayúscula inicial y nada más. Un tratamiento escrito así («Plan premium
  // Botulínica») también cae aquí: lo responde el motor, que es lo seguro.
  return seudonimizado.split('\n').some((linea) => {
    const palabras = linea.replace(MARCADORES, ' ').replace(/[^\p{L}\p{M}\s'-]/gu, ' ').trim().split(/\s+/).filter(Boolean);
    const propias = palabras.filter((p) => !PARTICULAS.has(normalizar(p)));
    return (
      propias.length >= 2 &&
      propias.length <= 5 &&
      propias.every((p) => /^\p{Lu}/u.test(p) && !NO_SON_NOMBRE.has(normalizar(p)))
    );
  });
}

// Los mismos detectores del motor, para quien mire la puerta.
export { hablaDeTemaSensible, preguntaPorPrecio, revocaConsentimiento };
