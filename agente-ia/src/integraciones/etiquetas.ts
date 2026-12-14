/**
 * H7 · Etiquetas sin pisarse (plan de Chatwoot, 16-plan-chatwoot.md).
 *
 * `POST /conversations/:id/labels` REEMPLAZA el conjunto entero de etiquetas
 * (Chatwoot v4.17.1, `app/controllers/concerns/label_concern.rb:2-5` →
 * `app/models/concerns/labelable.rb:8-10`, `update!(label_list: labels)`).
 * Leer, sumar y escribir no basta cuando dos escritores
 * tocan la misma conversación a la vez: el agente (motivo del paso a
 * personas) y el CRM (`recordatorio-cita`, `campana`). El que escribe segundo
 * con una lectura vieja borra lo del primero.
 *
 * Dos defensas:
 *  1. Un candado por conversación que comparten el agente y el CRM (API y
 *     worker), en el mismo Redis (`candado-etiquetas.ts` y
 *     `contratos/src/etiquetas-chatwoot.ts`): mientras uno lee y escribe, los
 *     demás esperan.
 *  2. Lo que no pasa por el candado (una persona que etiqueta desde Chatwoot):
 *     después de escribir se vuelve a leer y, si falta alguna etiqueta pedida,
 *     se repite UNA vez (leer, sumar, escribir, releer). Si sigue faltando,
 *     error: quien llama decide (con riesgo vital, el turno se reintenta;
 *).
 *
 * Si la lectura falla, no se escribe nada: escribir sin saber qué hay
 * borraría las etiquetas que puso otro.
 */

/** Promesas encadenadas por clave: cada trabajo empieza cuando termina el anterior de la misma clave. */
export class ColaPorClave {
  private readonly colas = new Map<string, Promise<unknown>>();

  en<T>(clave: string, trabajo: () => Promise<T>): Promise<T> {
    const anterior = this.colas.get(clave) ?? Promise.resolve();
    // El fallo de un trabajo no para a los siguientes de la misma clave.
    const actual = anterior.catch(() => undefined).then(trabajo);
    const cola = actual.catch(() => undefined);
    this.colas.set(clave, cola);
    // Sin trabajos pendientes, la clave se borra: el mapa no crece con las conversaciones.
    void cola.then(() => {
      if (this.colas.get(clave) === cola) this.colas.delete(clave);
    });
    return actual;
  }

  /** Claves con trabajos en curso (para las pruebas). */
  get pendientes(): number {
    return this.colas.size;
  }
}

/**
 * Suma `pedidas` a las etiquetas de una conversación sin quitar ninguna:
 * leer → sumar → escribir → releer, y un reintento si falta alguna pedida.
 * `leer` que lanza corta todo antes de escribir.
 */
export async function sumarConRelectura(
  leer: () => Promise<string[]>,
  escribir: (etiquetas: string[]) => Promise<void>,
  pedidas: readonly string[],
): Promise<void> {
  const unicas = [...new Set(pedidas)];
  if (unicas.length === 0) return;
  for (let intento = 0; intento < 2; intento++) {
    const actuales = await leer();
    const faltan = unicas.filter((e) => !actuales.includes(e));
    if (faltan.length === 0) return;
    await escribir([...actuales, ...faltan]);
    const despues = await leer();
    if (unicas.every((e) => despues.includes(e))) return;
  }
  throw new Error(`Chatwoot no conservó las etiquetas pedidas (${unicas.join(', ')}) tras releer y reintentar una vez.`);
}
