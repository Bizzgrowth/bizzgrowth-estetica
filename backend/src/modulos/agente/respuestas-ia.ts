import { inicioDiaEnZona } from '../../nucleo/zona';
import {
  CATEGORIAS_CORRECCION_IA,
  DIAS_RESPUESTAS_IA_MAXIMOS,
  DIAS_RESPUESTAS_IA_POR_DEFECTO,
  ESTADOS_CORRECCION_IA,
  FILTROS_MARCA_RESPUESTA_IA,
  FILTROS_PERSONA_RESPUESTA_IA,
  LARGO_COMENTARIO_CORRECCION_MAX,
  LARGO_COMENTARIO_CORRECCION_MIN,
  type CategoriaCorreccionIa,
  type EstadoCorreccionIa,
  type FiltroMarcaRespuestaIa,
  type FiltroPersonaRespuestaIa,
} from '../../comun/contratos';
import type { MensajeChatwootLeido } from '../../integraciones/lector-chatwoot';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { autorDe, type ConversacionDerivada, diaBogota } from '../crm/conversaciones-derivadas';

/**
 * Reglas puras de la vista «Respuestas de la IA»: qué
 * es una respuesta del agente, a qué mensaje del cliente responde y qué
 * filtros se aceptan. Sin red, sin base y sin reloj propio.
 *
 * Una **respuesta** es una tanda de mensajes públicos seguidos del agent bot
 * (texto, nota de voz, botones) que termina cuando vuelve a escribir la
 * cliente o escribe alguien más (una persona del equipo, el usuario técnico
 * del CRM o una plantilla). Responde a la **ráfaga** del cliente que la
 * precede: sus mensajes desde la última vez que alguien le contestó. Las notas
 * privadas del agente que caen en ese tramo son el «por qué» que deja para el
 * equipo; nunca cuentan como respuesta. Las actividades de Chatwoot
 * (asignaciones, etiquetas, cambios de estado) no cortan nada.
 */

/** Conversaciones que se leen de Chatwoot por página (1 a 10 llamadas cada una). */
export const CONVERSACIONES_POR_PAGINA = 15;
/** Correcciones por lista de la cola. */
export const CORRECCIONES_POR_LISTA = 200;

export const LARGO_PREGUNTA = 1000;
export const LARGO_RESPUESTA = 2000;
export const LARGO_NOTA = 300;
export const NOTAS_POR_RESPUESTA = 3;

/** Lo que trae Chatwoot de un mensaje, con los adjuntos (notas de voz, imágenes) que el lector no tipa. */
export interface MensajeConAdjuntos extends MensajeChatwootLeido {
  attachments?: unknown[] | null;
}

export interface RespuestaAgente {
  /** Primer mensaje público del agent bot en la respuesta: es la clave de la marca. */
  mensajeId: number;
  mensajeIds: number[];
  /** ms epoch del primer mensaje de la respuesta. */
  respondidaEn: number;
  /** La ráfaga del cliente a la que responde. Vacía si el agente habló primero. */
  pregunta: string;
  respuesta: string;
  adjuntos: number;
  notas: string[];
}

/** Sin usuarios técnicos: aquí solo importa distinguir al agent bot de los demás. */
const SIN_TECNICOS: ReadonlySet<number> = new Set();

function adjuntosDe(m: MensajeConAdjuntos): number {
  return Array.isArray(m.attachments) ? m.attachments.length : 0;
}

/** Recorta por caracteres (no por unidades UTF-16: un emoji no se parte) y lo dice con «…». */
export function recortar(texto: string, largo: number): string {
  const letras = Array.from(texto);
  return letras.length <= largo ? texto : `${letras.slice(0, largo).join('')}…`;
}

/** Las respuestas del agente en una conversación, en orden. */
export function respuestasDelAgente(mensajes: readonly MensajeConAdjuntos[]): RespuestaAgente[] {
  const salida: RespuestaAgente[] = [];
  let rafaga: string[] = [];
  /** Alguien le contestó desde el último mensaje del cliente: el siguiente abre ráfaga nueva. */
  let contestada = false;
  let notasPrevias: string[] = [];
  let abierta: { respuesta: RespuestaAgente; partes: string[] } | null = null;

  const cerrar = () => {
    if (!abierta) return;
    abierta.respuesta.respuesta = recortar(abierta.partes.join('\n'), LARGO_RESPUESTA);
    abierta.respuesta.notas = abierta.respuesta.notas.slice(0, NOTAS_POR_RESPUESTA);
    salida.push(abierta.respuesta);
    abierta = null;
  };

  for (const m of [...mensajes].sort((a, b) => a.id - b.id)) {
    const autor = autorDe(m, SIN_TECNICOS);
    const texto = (m.content ?? '').trim();

    // Nota privada: del agente, se guarda como «por qué»; de cualquier otro, se ignora. Nunca es respuesta.
    if (m.private) {
      if (autor === 'agente' && texto) {
        const nota = recortar(texto, LARGO_NOTA);
        if (abierta) abierta.respuesta.notas.push(nota);
        else notasPrevias.push(nota);
      }
      continue;
    }

    if (autor === 'cliente') {
      cerrar();
      if (contestada) {
        rafaga = [];
        contestada = false;
      }
      notasPrevias = [];
      const parte = texto || (adjuntosDe(m) > 0 ? '[adjunto]' : '');
      if (parte) rafaga.push(parte);
      continue;
    }

    if (autor === 'agente') {
      if (!abierta) {
        abierta = {
          respuesta: {
            mensajeId: m.id,
            mensajeIds: [],
            respondidaEn: m.created_at * 1000,
            // Si alguien ya le contestó (una persona, una plantilla), el agente no responde a esa ráfaga.
            pregunta: contestada ? '' : recortar(rafaga.join('\n'), LARGO_PREGUNTA),
            respuesta: '',
            adjuntos: 0,
            notas: [...notasPrevias],
          },
          partes: [],
        };
        notasPrevias = [];
      }
      abierta.respuesta.mensajeIds.push(m.id);
      if (texto) abierta.partes.push(texto);
      abierta.respuesta.adjuntos += adjuntosDe(m);
      contestada = true;
      continue;
    }

    // Saliente de otro (persona del equipo, usuario técnico) o plantilla: se acaba la respuesta del agente.
    // Las actividades (`message_type` 2: asignaciones, etiquetas, estado) no cuentan.
    if (m.message_type === 1 || m.message_type === 3) {
      cerrar();
      contestada = true;
      notasPrevias = [];
    }
  }
  cerrar();
  return salida;
}

/**
 * ¿La conversación ya la tiene una persona? «Estos ya me los pasó la IA»
 * ([ENT l.705–706]): Chatwoot la tiene abierta o pospuesta (el paso a personas
 * del agente es `pending` → `open`), o una persona del equipo ya escribió en
 * ella (cuenta aunque después se resolviera).
 */
export function conPersona(c: Pick<ConversacionDerivada, 'estado' | 'asesoras'>): boolean {
  if (c.estado === 'open' || c.estado === 'snoozed') return true;
  return Object.values(c.asesoras).some(a => a.mensajes > 0);
}

//****  Filtros  ****//

export interface Cursor {
  clave: number;
  id: number;
}

export interface FiltrosRespuestas {
  desde: string;
  hasta: string;
  /** Inicio del día `desde` en la zona del negocio, ms. */
  inicio: number;
  /** Último ms del día `hasta` en la zona del negocio. */
  fin: number;
  bandeja: number | null;
  conversacion: number | null;
  persona: FiltroPersonaRespuestaIa;
  marca: FiltroMarcaRespuestaIa;
  cursor: Cursor | null;
}

const DIA = /^\d{4}-\d{2}-\d{2}$/;
const CURSOR = /^(\d{1,15})-(\d{1,12})$/;
const HORAS_12 = 12 * 3_600_000;
const UN_DIA = 86_400_000;

function texto(valor: unknown): string {
  return typeof valor === 'string' ? valor.trim() : '';
}

/** 00:00 de ese día en la zona del negocio. */
export function inicioDiaBogota(dia: string): number {
  return inicioDiaEnZona(dia).getTime();
}

function dia(valor: unknown, campo: string, porDefecto: string): string {
  const crudo = texto(valor);
  if (!crudo) return porDefecto;
  // El mediodía del día pedido tiene que caer en ese mismo día: descarta el 30 de febrero.
  if (!DIA.test(crudo) || Number.isNaN(inicioDiaBogota(crudo)) || diaBogota(inicioDiaBogota(crudo) + HORAS_12) !== crudo) {
    throw new ErrorValidacion('Fecha inválida.', [{ campo, mensaje: 'Usa el formato AAAA-MM-DD.' }]);
  }
  return crudo;
}

/** Un id de Chatwoot (`messages.id` o `display_id`): solo dígitos, porque va a una URL. */
export function validarIdChatwoot(valor: unknown, campo: string): number {
  const crudo = typeof valor === 'string' || typeof valor === 'number' ? String(valor).trim() : '';
  if (!/^[1-9]\d{0,11}$/.test(crudo)) {
    throw new ErrorValidacion('Identificador de Chatwoot inválido.', [{ campo, mensaje: 'Debe ser un número.' }]);
  }
  return Number(crudo);
}

function opcional(valor: unknown, campo: string): number | null {
  return texto(typeof valor === 'number' ? String(valor) : valor) ? validarIdChatwoot(valor, campo) : null;
}

function deLista<T extends string>(valor: unknown, lista: readonly T[], porDefecto: T, campo: string): T {
  const crudo = texto(valor) || porDefecto;
  if (!(lista as readonly string[]).includes(crudo)) {
    throw new ErrorValidacion('Filtro inválido.', [{ campo, mensaje: `Uno de: ${lista.join(', ')}.` }]);
  }
  return crudo as T;
}

/** Filtros de la lista. Todo lo que llega del navegador se valida aquí; las fechas son días del negocio. */
export function leerFiltros(consulta: Record<string, unknown>, ahora: number): FiltrosRespuestas {
  const hoy = diaBogota(ahora);
  const hasta = dia(consulta['hasta'], 'hasta', hoy);
  const desde = dia(consulta['desde'], 'desde', diaBogota(inicioDiaBogota(hasta) + HORAS_12 - (DIAS_RESPUESTAS_IA_POR_DEFECTO - 1) * UN_DIA));
  const inicio = inicioDiaBogota(desde);
  const fin = inicioDiaBogota(hasta) + UN_DIA - 1;
  if (inicio > fin) {
    throw new ErrorValidacion('Rango de fechas inválido.', [{ campo: 'desde', mensaje: '«Desde» no puede ser posterior a «hasta».' }]);
  }
  if (Math.round((fin + 1 - inicio) / UN_DIA) > DIAS_RESPUESTAS_IA_MAXIMOS) {
    throw new ErrorValidacion('Rango de fechas demasiado largo.', [{ campo: 'desde', mensaje: `Como mucho ${DIAS_RESPUESTAS_IA_MAXIMOS} días.` }]);
  }

  const cursorCrudo = texto(consulta['cursor']);
  let cursor: Cursor | null = null;
  if (cursorCrudo) {
    const coincide = CURSOR.exec(cursorCrudo);
    if (!coincide) throw new ErrorValidacion('Página inválida.', [{ campo: 'cursor', mensaje: 'Vuelve a cargar la lista.' }]);
    cursor = { clave: Number(coincide[1]), id: Number(coincide[2]) };
  }

  return {
    desde,
    hasta,
    inicio,
    fin,
    bandeja: opcional(consulta['bandeja'], 'bandeja'),
    conversacion: opcional(consulta['conversacion'], 'conversacion'),
    persona: deLista(consulta['persona'], FILTROS_PERSONA_RESPUESTA_IA, 'todas', 'persona'),
    marca: deLista(consulta['marca'], FILTROS_MARCA_RESPUESTA_IA, 'todas', 'marca'),
    cursor,
  };
}

export function leerEstadoCorrecciones(valor: unknown): EstadoCorreccionIa {
  return deLista(valor, ESTADOS_CORRECCION_IA, 'pendientes', 'estado');
}

/** Orden de la lista: la conversación creada más recientemente primero y, a igualdad, el número mayor. */
export function antesQue(a: Cursor, b: Cursor): number {
  return b.clave - a.clave || b.id - a.id;
}

/** ¿Va `c` después del cursor en ese orden? */
export function despuesDe(c: Cursor, cursor: Cursor | null): boolean {
  return cursor === null || antesQue(cursor, c) < 0;
}

export function cursorDe(c: Cursor): string {
  return `${c.clave}-${c.id}`;
}

//****  Marca  ****//

export interface DatosMarca {
  conversacion: number;
  categoria: CategoriaCorreccionIa;
  comentario: string;
}

export function leerMarca(cuerpo: unknown): DatosMarca {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
    throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }]);
  }
  const origen = cuerpo as Record<string, unknown>;
  const detalles: { campo: string; mensaje: string }[] = [];
  let conversacion = 0;
  try {
    conversacion = validarIdChatwoot(origen['conversacion'], 'conversacion');
  } catch {
    detalles.push({ campo: 'conversacion', mensaje: 'El número de la conversación de Chatwoot.' });
  }
  const categoria = origen['categoria'];
  if (typeof categoria !== 'string' || !(CATEGORIAS_CORRECCION_IA as readonly string[]).includes(categoria)) {
    detalles.push({ campo: 'categoria', mensaje: 'Elige una categoría de la lista.' });
  }
  const comentario = texto(origen['comentario']);
  const largo = Array.from(comentario).length;
  if (largo < LARGO_COMENTARIO_CORRECCION_MIN || largo > LARGO_COMENTARIO_CORRECCION_MAX) {
    detalles.push({
      campo: 'comentario',
      mensaje: `Escribe qué debía decir, entre ${LARGO_COMENTARIO_CORRECCION_MIN} y ${LARGO_COMENTARIO_CORRECCION_MAX} caracteres.`,
    });
  }
  if (detalles.length > 0) throw new ErrorValidacion('Revisa la marca.', detalles);
  return { conversacion, categoria: categoria as CategoriaCorreccionIa, comentario };
}
