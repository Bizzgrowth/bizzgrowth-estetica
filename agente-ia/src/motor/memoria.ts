/**
 * AGN la memoria corta de la conversación para que el agente no se repita (pedido del
 * responsable: «que responda así como responden los humanos»). Pura.
 *
 * Por qué vive en un flag `agenda:nat=…` del turno: es el único camino por el que lo dicho en turnos anteriores
 * llega a `decidir` sin tocar `turnos/casos-turno.ts` (de): `CasosTurno.estadoAgenda` junta los flags
 * `agenda:<campo>=…` de los turnos recientes (el del turno más nuevo manda) y `agendaDeFlags` (reglas.ts) los lee.
 * Por eso se olvida igual que la agenda: a las HORAS_AGENDA_VIGENTE (72 h) o cuando la agenda pasa al equipo.
 *
 * Qué guarda, campo por campo (nada del cliente: ni su texto ni su nombre; solo hechos del propio agente):
 *  · `m` mensajes del agente en esta conversación (camino del bot): para la frecuencia de la oferta y del nombre;
 *  · `o` el número del último mensaje que ofreció agendar (-1: ninguno): «≤1 oferta cada 4 mensajes»;
 *  · `p` ya dijo el valor de la asesoría: una vez por conversación; después, una referencia corta;
 *  · `n` el cliente dijo que no o se despidió: no se le vuelve a ofrecer agendar;
 *  · `q` ya le preguntó su nombre y qué quiere mejorar: se pregunta una vez;
 *  · `u` el último mensaje le ofreció una asesora (respuesta de identidad): un «sí» la pasa;
 *  · `k` el último mensaje que usó su nombre (-1): para no repetirlo en cada mensaje;
 *  · `h` huellas de las frases que ya dijo el agente (las HUELLAS_MAX últimas): para no repetirlas.
 */

/** El flag que guarda la memoria (con el prefijo de la agenda: ver arriba). */
export const PREFIJO_MEMORIA = 'agenda:nat=';
/** Cuántas huellas de frases se guardan (las más recientes). ESTIMACIÓN sin medir: ~10 mensajes de 4 frases. */
export const HUELLAS_MAX = 40;

export interface MemoriaConversacion {
  m: number;
  o: number;
  p: boolean;
  n: boolean;
  q: boolean;
  u: boolean;
  k: number;
  h: string[];
}

/** La memoria de una conversación sin nada dicho todavía. */
export function memoriaVacia(): MemoriaConversacion {
  return { m: 0, o: -1, p: false, n: false, q: false, u: false, k: -1, h: [] };
}

/** La memoria de un flag `agenda:nat=…` (o `null` si no hay ninguno). Lo que no se entiende queda con su valor vacío. Nunca lanza. */
export function memoriaDeFlags(flags: readonly string[]): MemoriaConversacion | null {
  const crudo = flags.find((f) => f.startsWith(PREFIJO_MEMORIA))?.slice(PREFIJO_MEMORIA.length);
  if (crudo === undefined) return null;
  const memoria = memoriaVacia();
  const entero = (valor: string, defecto: number): number => (/^-?\d{1,6}$/.test(valor) ? Number(valor) : defecto);
  for (const parte of crudo.split(';')) {
    const i = parte.indexOf(':');
    if (i < 1) continue;
    const clave = parte.slice(0, i);
    const valor = parte.slice(i + 1);
    if (clave === 'h') memoria.h = valor.split(',').filter((x) => /^[0-9a-z]{1,8}$/.test(x)).slice(-HUELLAS_MAX);
    else if (clave === 'm') memoria.m = Math.max(0, entero(valor, 0));
    else if (clave === 'o') memoria.o = entero(valor, -1);
    else if (clave === 'k') memoria.k = entero(valor, -1);
    else if (clave === 'p') memoria.p = valor === '1';
    else if (clave === 'n') memoria.n = valor === '1';
    else if (clave === 'q') memoria.q = valor === '1';
    else if (clave === 'u') memoria.u = valor === '1';
  }
  return memoria;
}

/** El flag con la memoria (lo contrario de `memoriaDeFlags`). */
export function flagDeMemoria(m: MemoriaConversacion): string {
  const b = (x: boolean) => (x ? '1' : '0');
  return `${PREFIJO_MEMORIA}m:${m.m};o:${m.o};p:${b(m.p)};n:${b(m.n)};q:${b(m.q)};u:${b(m.u)};k:${m.k};h:${m.h.slice(-HUELLAS_MAX).join(',')}`;
}

/** Huella de una frase: FNV-1a de 32 bits sobre la frase normalizada (sin tildes, signos ni emojis), en base 36. Pura. */
export function huella(frase: string): string {
  const t = frase
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ]+/g, ' ')
    .trim();
  let h = 0x811c9dc5;
  for (let i = 0; i < t.length; i++) {
    h ^= t.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}
