import { SENALES_TRAS_TRASPASO } from '@bizzgrowth-crm/contratos';
import type { AbusoAgente, OperacionAgente, ProveedorLlm, SenalTomaControl } from '../../../core/shared/services/agente.service';

/**
 * «Modelo y protección»: datos fijos y funciones puras de la página. Viven
 * aparte del componente para que las reglas (rangos, respaldo sin el
 * principal) se lean y se prueben sin montar la pantalla.
 */

/** Nombre que ve la persona; el código del proveedor no le dice nada. */
export const NOMBRE_PROVEEDOR: Record<ProveedorLlm, string> = {
  deepseek: 'DeepSeek',
  anthropic: 'Anthropic (Claude)',
  openai: 'OpenAI',
  gemini: 'Google (Gemini)',
};

export type CampoNumeroAbuso = Exclude<keyof AbusoAgente, 'proteccion'>;

export interface DefinicionNumero {
  clave: CampoNumeroAbuso;
  etiqueta: string;
  ayuda: string;
  /** Valor del servidor que se enseña como guía; no se manda nunca por su cuenta. */
  defecto: number;
  /** Rango del CHECK de la base: el backend responde 400 fuera de él. */
  minimo: number;
  maximo: number;
  unidad?: string;
}

/**
 * Los seis límites, en el orden en que se piensan: primero cuánto se habla,
 * luego cuántas veces se consulta al modelo y al final qué pasa cuando se abusa
 * (las ayudas no hablan de saldo ni de gasto). Las ayudas son una
 * lectura del nombre de cada límite; el comportamiento exacto lo fija el
 * agente (`agente-ia`, plan T2).
 */
export const NUMEROS_ABUSO: readonly DefinicionNumero[] = [
  {
    clave: 'mensajesConversacion',
    etiqueta: 'Mensajes por conversación',
    ayuda: 'Cuántos mensajes responde la IA en una misma conversación antes de aplicar la protección.',
    defecto: 30,
    minimo: 1,
    maximo: 500,
  },
  {
    clave: 'mensajesContacto',
    etiqueta: 'Mensajes por contacto',
    ayuda: 'Cuántos mensajes responde la IA a un mismo contacto, sumando todas sus conversaciones, antes de aplicar la protección.',
    defecto: 40,
    minimo: 1,
    maximo: 500,
  },
  {
    clave: 'llamadasConversacionDia',
    etiqueta: 'Llamadas al modelo por conversación al día',
    ayuda: 'Cuántas veces al día se consulta al modelo en una misma conversación antes de aplicar la protección.',
    defecto: 150,
    minimo: 1,
    maximo: 2000,
  },
  {
    clave: 'llamadasContactoDia',
    etiqueta: 'Llamadas al modelo por contacto al día',
    ayuda: 'Cuántas veces al día se consulta al modelo para un mismo contacto, sumando todas sus conversaciones, antes de aplicar la protección.',
    defecto: 200,
    minimo: 1,
    maximo: 2000,
  },
  {
    clave: 'intentos',
    etiqueta: 'Intentos antes de pausar',
    ayuda: 'Cuántas veces se tolera el abuso (fuera de tema, repetición, manipulación) antes de pausar a la IA.',
    defecto: 3,
    minimo: 1,
    maximo: 20,
  },
  {
    clave: 'pausaMin',
    etiqueta: 'Pausa',
    ayuda: 'Cuánto tiempo deja de responder la IA a ese contacto después de pausarse.',
    defecto: 30,
    minimo: 1,
    maximo: 1440,
    unidad: 'min',
  },
];

/**
 * Cuántos proveedores caben en el respaldo. Lo limita la base de datos; con
 * principal son como mucho tres de todos modos, pero con «usar el del
 * servidor» podrían ser los cuatro y el servidor lo rechazaría.
 */
export const MAXIMO_RESPALDO = 3;

/** Una operación sin nada configurado: todo `null`, es decir, lo del servidor. */
export function operacionVacia(): OperacionAgente {
  return {
    llmProveedor: null,
    llmRespaldo: null,
    abuso: {
      proteccion: null,
      mensajesConversacion: null,
      mensajesContacto: null,
      llamadasConversacionDia: null,
      llamadasContactoDia: null,
      intentos: null,
      pausaMin: null,
    },
    cerebro: null,
    revisor: null,
    trasTraspaso: { responde: null, senales: null },
  };
}

/**
 * «Continuidad tras el traspaso»: las tres señales de que una
 * asesora tomó el control, en el orden del contrato y con su nombre en llano.
 */
export const SENALES_TOMA_CONTROL: readonly { clave: SenalTomaControl; etiqueta: string; ayuda: string }[] = [
  { clave: 'escribe', etiqueta: 'Le escribe al cliente', ayuda: 'Una persona del equipo le escribió al cliente después del traspaso.' },
  { clave: 'asigna', etiqueta: 'Se asigna la conversación', ayuda: 'La conversación queda asignada a una persona (no a un equipo ni a un usuario automático).' },
  { clave: 'nota', etiqueta: 'Deja una nota privada', ayuda: 'Una persona del equipo dejó una nota privada después del traspaso.' },
];

/**
 * Las señales marcadas, sin repetidos y en el orden del contrato. Ninguna marcada es `null`: «usar las del servidor»
 * (el backend guarda una lista vacía como `null`).
 */
export function senalesParaGuardar(marcadas: readonly SenalTomaControl[]): SenalTomaControl[] | null {
  const lista = SENALES_TRAS_TRASPASO.filter(s => marcadas.includes(s));
  return lista.length > 0 ? lista : null;
}

/**
 * Lee lo que se escribió en un campo numérico. Vacío es `null` (lo del
 * servidor); lo demás tiene que ser un entero dentro del rango o es un error.
 */
export function leerNumero(texto: string, def: DefinicionNumero): { valor: number | null; error: string | null } {
  const limpio = texto.trim();
  if (limpio === '') return { valor: null, error: null };
  const valor = Number(limpio);
  if (!Number.isInteger(valor) || valor < def.minimo || valor > def.maximo) {
    return { valor: null, error: `Escribe un número entero entre ${def.minimo} y ${def.maximo}, o déjalo vacío.` };
  }
  return { valor, error: null };
}

/**
 * Deja el respaldo como lo exige el contrato: sin repetidos y sin el
 * principal. Si el principal cambia a uno que estaba en el respaldo, sale de
 * ahí en vez de quedar duplicado.
 */
export function limpiarRespaldo(respaldo: readonly ProveedorLlm[], principal: ProveedorLlm | null): ProveedorLlm[] {
  const vistos = new Set<ProveedorLlm>();
  return respaldo.filter(p => {
    if (p === principal || vistos.has(p)) return false;
    vistos.add(p);
    return true;
  });
}

/**
 * los minutos que un proveedor que falla queda sin usarse antes de volver a probarlo. Vacío es `null`
 * (lo del agente: 5); lo demás, un entero de 1 a 120 (el CHECK de la migración 115).
 */
export const PAUSA_MODELO = { defecto: 5, minimo: 1, maximo: 120 } as const;

export function leerPausa(texto: string): { valor: number | null; error: string | null } {
  const limpio = texto.trim();
  if (limpio === '') return { valor: null, error: null };
  const valor = Number(limpio);
  if (!Number.isInteger(valor) || valor < PAUSA_MODELO.minimo || valor > PAUSA_MODELO.maximo) {
    return { valor: null, error: `Escribe un número entero entre ${PAUSA_MODELO.minimo} y ${PAUSA_MODELO.maximo}, o déjalo vacío.` };
  }
  return { valor, error: null };
}

/** Los modos de la lista, en palabras del negocio. */
export const MODOS_LISTA: readonly { valor: 'orden' | 'rotar' | 'porcentaje'; titulo: string; ayuda: string }[] = [
  {
    valor: 'orden',
    titulo: 'Siempre el principal',
    ayuda: 'Responde siempre el principal. Los demás solo entran si el principal falla, se queda sin crédito o tarda.',
  },
  {
    valor: 'rotar',
    titulo: 'Por turnos',
    ayuda: 'Cada respuesta la escribe el siguiente de la lista: uno, otro, uno, otro. Si al que le toca falla, responde el siguiente.',
  },
  {
    valor: 'porcentaje',
    titulo: 'Por porcentaje',
    ayuda: 'Tú decides qué parte de las respuestas escribe cada uno (por ejemplo 70 % y 30 %). Si al que le toca falla, responde el siguiente.',
  },
];

/**
 * Migración 181: cuánto se espera a un proveedor antes de pasar al siguiente de la lista. Vacío es `null` (lo del
 * agente: 12 s); lo demás, un entero de 5 a 18 (la conversación entera tiene 20 segundos).
 */
export const ESPERA_MODELO = { defecto: 12, minimo: 5, maximo: 18 } as const;

export function leerEspera(texto: string): { valor: number | null; error: string | null } {
  const limpio = texto.trim();
  if (limpio === '') return { valor: null, error: null };
  const valor = Number(limpio);
  if (!Number.isInteger(valor) || valor < ESPERA_MODELO.minimo || valor > ESPERA_MODELO.maximo) {
    return { valor: null, error: `Escribe un número entero entre ${ESPERA_MODELO.minimo} y ${ESPERA_MODELO.maximo}, o déjalo vacío.` };
  }
  return { valor, error: null };
}

/**
 * Los porcentajes del modo «Por porcentaje», de los proveedores de la lista. Todos vacíos es `null` (partes iguales).
 * Uno vacío con otros escritos cuenta 0 (queda solo de respaldo). Cada uno, entero de 0 a 100, y al menos uno mayor que 0.
 */
export function leerPesos(
  textos: Partial<Record<ProveedorLlm, string>>,
  lista: readonly ProveedorLlm[],
): { valor: Partial<Record<ProveedorLlm, number>> | null; error: string | null } {
  const escritos = lista.filter(p => (textos[p] ?? '').trim() !== '');
  if (escritos.length === 0) return { valor: null, error: null };
  const valor: Partial<Record<ProveedorLlm, number>> = {};
  for (const p of lista) {
    const limpio = (textos[p] ?? '').trim();
    const n = limpio === '' ? 0 : Number(limpio);
    if (!Number.isInteger(n) || n < 0 || n > 100) return { valor: null, error: 'Cada porcentaje es un número entero de 0 a 100.' };
    valor[p] = n;
  }
  if (Object.values(valor).every(n => n === 0)) return { valor: null, error: 'Al menos uno tiene que llevar más de 0 %.' };
  return { valor, error: null };
}

/** La parte real de cada uno (los porcentajes se reparten en proporción aunque no sumen 100). Pura. */
export function reparto(pesos: Partial<Record<ProveedorLlm, number>> | null, lista: readonly ProveedorLlm[]): { id: ProveedorLlm; pct: number }[] {
  const peso = (p: ProveedorLlm) => (pesos ? (pesos[p] ?? 0) : 1);
  const total = lista.reduce((s, p) => s + peso(p), 0);
  return lista.map(id => ({ id, pct: total > 0 ? Math.round((100 * peso(id)) / total) : 0 }));
}

/**
 * La vista previa en palabras de lo que va a pasar, con la lista y el modo de la pantalla. Pura.
 * Ejemplo: «Cuando DeepSeek falla, se queda sin crédito o tarda más de 12 segundos, la IA sigue con OpenAI…».
 */
export function vistaPrevia(p: {
  lista: readonly ProveedorLlm[];
  modo: 'orden' | 'rotar' | 'porcentaje';
  esperaSeg: number;
  pausaMin: number;
  pesos: Partial<Record<ProveedorLlm, number>> | null;
}): string[] {
  const n = (x: ProveedorLlm) => NOMBRE_PROVEEDOR[x];
  if (p.lista.length === 0) return ['La IA responde con el servicio de siempre.'];
  const [primero, segundo] = p.lista;
  const lineas: string[] = [];
  if (p.modo === 'rotar' && p.lista.length > 1) {
    lineas.push(`Cada respuesta la escribe uno distinto: ${p.lista.map(n).join(', ')}, y vuelve a empezar.`);
  } else if (p.modo === 'porcentaje' && p.lista.length > 1) {
    lineas.push(`De cada 10 respuestas: ${reparto(p.pesos, p.lista).map(r => `${Math.round(r.pct / 10)} a ${n(r.id)}`).join(', ')}.`);
  } else {
    lineas.push(`Responde siempre ${n(primero!)}.`);
  }
  if (segundo) {
    lineas.push(
      `Cuando ${n(primero!)} falla, se queda sin crédito o tarda más de ${p.esperaSeg} segundos, la IA sigue con ${n(segundo)} en esa misma conversación, sin que el cliente lo note, y llega un correo a la lista de «Avisos de la plataforma».`,
    );
    lineas.push(`${n(primero!)} vuelve a probarse a los ${p.pausaMin} minutos; si ya responde, la IA regresa a él sola.`);
  } else {
    lineas.push(`Sin respaldo: si ${n(primero!)} falla, las conversaciones pasan a una persona. Agrega un servicio de respaldo para que la IA siga sola.`);
  }
  return lineas;
}

/** Por qué un proveedor no se puede elegir, en una o dos palabras para la lista; `null` si se puede. */
export function motivoNoDisponible(p: { conClave: boolean; autorizado: boolean; herramientas: boolean }): string | null {
  if (!p.autorizado) return 'sin marcar';
  if (!p.conClave) return 'sin clave';
  if (!p.herramientas) return 'no compatible';
  return null;
}

/** Mueve un elemento una posición arriba (-1) o abajo (+1); fuera de los bordes no hace nada. */
export function mover<T>(lista: readonly T[], indice: number, paso: -1 | 1): T[] {
  const destino = indice + paso;
  if (indice < 0 || indice >= lista.length || destino < 0 || destino >= lista.length) return [...lista];
  const copia = [...lista];
  [copia[indice], copia[destino]] = [copia[destino] as T, copia[indice] as T];
  return copia;
}
