/**
 * el candado de bandejas del agente.
 *
 * El agente atiende cualquier bandeja que le mande eventos: basta con que alguien le pegue el agent bot. Las bandejas de
 * los números conectados por QR (Evolution API) las atienden SOLO personas; si alguien les pegara el bot a mano,
 * la IA respondería por un WhatsApp no oficial. Con `AGENTE_BANDEJAS` («4,5,6») el agente solo trabaja en esas: un
 * evento de otra bandeja no encola nada (ni turno, ni herramientas, ni notas, ni escrituras al CRM, ni la vuelta al
 * bot), deja UNA línea de registro sin datos de la persona (la bandeja, el tipo de evento y el número de la
 * conversación) y se cuenta (`/salud`, `bandejas`).
 *
 * Sin la variable (o vacía): todas, como antes, con un aviso al arrancar (`Configuracion`). Así un despliegue que aún
 * no la tiene no deja de atender; producción la define en su `.env` (`ops/compose/prod/README.md`). Un valor que no es
 * una lista de ids hace fallar el arranque, como `AGENTE_SEGUIMIENTO_BANDEJAS`: leerla como vacía abriría todas por una
 * errata.
 *
 * Con la lista puesta, un evento que no dice de qué bandeja es tampoco pasa (se cierra, no se abre).
 */

export const VARIABLE_BANDEJAS_AGENTE = 'AGENTE_BANDEJAS';

/** `AGENTE_BANDEJAS` («4» o «4,5,6»). `null`: sin definir o vacía (todas). Lanza si no es una lista de ids. */
export function bandejasDelAgente(entorno: Record<string, string | undefined>): ReadonlySet<number> | null {
  const crudo = (entorno[VARIABLE_BANDEJAS_AGENTE] ?? '').trim();
  if (!crudo) return null;
  const partes = crudo.split(',').map((p) => p.trim());
  if (partes.some((p) => !/^\d{1,6}$/.test(p) || Number(p) === 0)) {
    throw new Error(`${VARIABLE_BANDEJAS_AGENTE} debe ser una lista de ids de bandeja separados por comas («4» o «4,5,6»), no «${crudo.slice(0, 40)}».`);
  }
  return new Set(partes.map(Number));
}

/** El aviso del arranque sin la variable. */
export const AVISO_SIN_BANDEJAS =
  `${VARIABLE_BANDEJAS_AGENTE} sin definir: el agente atiende todas las bandejas que le manden eventos (también una de un número por QR si alguien le pega el bot). ` +
  `Defínela en el .env (p. ej. ${VARIABLE_BANDEJAS_AGENTE}=4,5,6).`;

const id = (x: unknown): number | null => {
  const n = typeof x === 'number' ? x : typeof x === 'string' && /^\d{1,12}$/.test(x.trim()) ? Number(x.trim()) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const objeto = (x: unknown): Record<string, unknown> => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {});

/**
 * La bandeja de un evento del agent bot (Chatwoot v4.17.1): `inbox.id` en los de mensaje (`Message#webhook_data`),
 * `inbox_id` en los de conversación (el cuerpo ES la conversación) y, de respaldo, `conversation.inbox_id`.
 * `null` si no trae ninguna.
 */
export function bandejaDelEvento(cuerpo: unknown): number | null {
  const e = objeto(cuerpo);
  return id(objeto(e['inbox'])['id']) ?? id(e['inbox_id']) ?? id(objeto(e['conversation'])['inbox_id']);
}

/** ¿Puede trabajar el agente en esta bandeja? Sin lista, siempre; con lista, solo si la bandeja se sabe y está. */
export function bandejaPermitida(permitidas: ReadonlySet<number> | null | undefined, bandeja: number | null): boolean {
  if (!permitidas) return true;
  return bandeja !== null && permitidas.has(bandeja);
}

/** Lo descartado por el candado desde el arranque: el total y por bandeja («sin_bandeja» si el evento no decía cuál). */
const descartes = new Map<string, number>();

/** Cuenta un descarte y devuelve la línea de registro: sin nombre, teléfono ni texto de nadie. */
export function contarDescarte(bandeja: number | null, que: string, conversacion: unknown): string {
  const clave = bandeja === null ? 'sin_bandeja' : String(bandeja);
  descartes.set(clave, (descartes.get(clave) ?? 0) + 1);
  const conv = id(conversacion);
  const evento = /^[a-z_]{1,40}$/.test(que) ? que : 'otro';
  return `Evento fuera de ${VARIABLE_BANDEJAS_AGENTE}: bandeja ${bandeja ?? 'desconocida'}, ${evento}${conv ? `, conversación ${conv}` : ''}; no se hace nada.`;
}

/** Lo que enseña `/salud`: qué bandejas atiende y cuánto se ha descartado. */
export function estadoBandejas(permitidas: ReadonlySet<number> | null | undefined): { permitidas: number[] | 'todas'; descartados: number; porBandeja: Record<string, number> } {
  const porBandeja = Object.fromEntries([...descartes.entries()].sort(([a], [b]) => a.localeCompare(b)));
  return {
    permitidas: permitidas ? [...permitidas].sort((a, b) => a - b) : 'todas',
    descartados: [...descartes.values()].reduce((s, n) => s + n, 0),
    porBandeja,
  };
}

/** Solo para las pruebas: vuelve a cero. */
export function reiniciarDescartes(): void {
  descartes.clear();
}
