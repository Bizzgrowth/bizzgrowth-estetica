import { huella } from '../motor/memoria';
import { TEXTO_CIERRE_DESPEDIDA, TEXTO_CIERRE_GRACIAS, TEXTO_SALUDO_CORTO } from '../motor/reglas';
import { CIERRES_CORTOS } from './naturalidad';

/*
 * (producción, conversación 3655): el cliente dio las gracias dos veces seguidas y la IA le respondió dos
 * veces exactamente lo mismo («Con gusto 😊 Que estés muy bien.»). El texto lo escribió el modelo en los dos turnos: el
 * cierre corto del motor (`naturalizar`, que sí evita repetir) no se aplica a lo que redacta el modelo. Aquí, justo antes de
 * guardar la respuesta: un cierre o un saludo idéntico al último mensaje que el agente envió en la conversación no se
 * repite. Se usa otra de las frases que el agente ya tiene para eso (las del motor, no un texto nuevo) y, si todas se
 * dijeron hace poco, no se envía nada (la conversación ya quedó cerrada con lo anterior). Solo cierres y saludos: lo demás
 * sigue como hoy.
 */

/** El turno se respondió con otra frase porque la del modelo repetía el último mensaje. */
export const FLAG_CIERRE_NO_REPETIDO = 'cierre_no_repetido';
/** El turno no envió nada: el cierre o el saludo repetía el último mensaje y no quedaba otra frase sin decir. */
export const FLAG_CIERRE_YA_DICHO = 'cierre_ya_dicho';

/** Los mensajes del agente que se miran para no repetir una variante (los últimos). */
const RECIENTES = 4;

const VARIANTES_CIERRE: readonly string[] = [...CIERRES_CORTOS, TEXTO_CIERRE_GRACIAS, TEXTO_CIERRE_DESPEDIDA];
const VARIANTES_SALUDO: readonly string[] = [TEXTO_SALUDO_CORTO];

/** ¿Es un turno de cierre o de saludo? Por los flags de la decisión del motor. Pura. */
export function tipoCierreOSaludo(flags: readonly string[]): 'cierre' | 'saludo' | null {
  if (flags.includes('despedida')) return 'cierre';
  if (flags.includes('saludo') || flags.includes('saludo_repetido') || flags.includes('respuesta_saludo')) return 'saludo';
  return null;
}

/**
 * Si la respuesta de un cierre o un saludo es idéntica (sin tildes, signos ni emojis) al último mensaje que envió el agente,
 * la respuesta que la sustituye (otra variante, o `null`: nada que enviar) y su flag; si no, `null` (se envía tal cual).
 * `enviados`: lo que el agente envió en la conversación, del más viejo al más nuevo (su historial). Pura.
 */
export function cierreSinRepetir(respuesta: string | null, flags: readonly string[], enviados: readonly string[]): { respuesta: string | null; flag: string } | null {
  const tipo = tipoCierreOSaludo(flags);
  const ultimo = enviados.at(-1);
  if (!respuesta || !tipo || !ultimo || huella(ultimo) !== huella(respuesta)) return null;
  const recientes = new Set(enviados.slice(-RECIENTES).map(huella));
  const otra = (tipo === 'cierre' ? VARIANTES_CIERRE : VARIANTES_SALUDO).find((v) => !recientes.has(huella(v)));
  return otra ? { respuesta: otra, flag: FLAG_CIERRE_NO_REPETIDO } : { respuesta: null, flag: FLAG_CIERRE_YA_DICHO };
}
