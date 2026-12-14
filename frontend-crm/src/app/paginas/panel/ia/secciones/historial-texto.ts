import { limpiarTextoConocimiento } from '../comun/textos-conocimiento';
import { tituloCampo, tituloSeccion } from '../ia-secciones';
import type { EventoHistorialIa } from '../vistas-ia';

/**
 * QA 24-nov: «Cambios recientes» del historial en frases, no en identificadores
 * («ia_pregunta_sin_respuesta_registrada · preguntasSinRespuesta»). Lo que solo
 * se consultó o se probó (trazas, pruebas, vistas previas) y lo que anota la IA
 * sola (preguntas que no supo responder, que tienen su propia pantalla) no es un
 * cambio de la configuración: no sale aquí. Los iguales seguidos se juntan
 * («· 11 veces»).
 */

/** Consultas, pruebas y anotaciones automáticas: no cambian lo que el agente sabe ni cómo se comporta. */
const SIN_CAMBIO = new Set(['ia_trazas_consultadas', 'ia_prueba', 'ia_vista_previa_real', 'ia_pregunta_sin_respuesta_registrada']);

export interface CambioHistorialIa {
  texto: string;
  detalle: string;
  /** Fecha del más reciente del grupo. */
  ocurridoEn: string;
  actor: string | null;
  veces: number;
}

/** Nombre de una sección solo si es una de las que ve el negocio; un identificador no se muestra. */
function seccionLegible(seccion: string | null): string | null {
  if (!seccion) return null;
  const titulo = tituloSeccion(seccion);
  return titulo === seccion ? null : titulo;
}

function campo(ev: EventoHistorialIa, nombre: string): unknown {
  return ev.campos.find(c => c.campo === nombre)?.despues ?? null;
}

/** La frase de un cambio, en pasado y sin códigos. */
export function fraseEventoIa(ev: EventoHistorialIa): string {
  const seccion = seccionLegible(ev.seccion);
  const en = seccion ? ` en «${seccion}»` : '';
  switch (ev.accion) {
    case 'ia_seccion_editada':
      return `Cambió el borrador${en}`;
    case 'ia_elemento_guardado':
      return `Guardó un cambio${en} en el borrador`;
    case 'ia_elemento_borrado':
      return `Quitó un elemento${en} del borrador`;
    case 'ia_lista_reordenada':
      return `Cambió el orden${en}`;
    case 'ia_publicada': {
      const version = campo(ev, 'version');
      return typeof version === 'number' ? `Publicó la versión ${version}` : 'Publicó una versión';
    }
    case 'ia_borrador_descartado':
      return 'Descartó los cambios sin publicar';
    case 'ia_version_restaurada': {
      const version = campo(ev, 'version');
      return typeof version === 'number' ? `Copió la versión ${version} al borrador` : 'Copió una versión anterior al borrador';
    }
    case 'ia_asesoria_editada':
      return 'Cambió los datos de la asesoría';
    case 'ia_pregunta_sin_respuesta_actualizada':
      return 'Revisó una pregunta que la IA no supo responder';
    default:
      return `Hizo un cambio${en}`;
  }
}

/**
 * QA 24-nov (3): la nota de una versión, sin lo que solo le sirve al equipo: marcadores entre corchetes
 * («Revisar los [VERIFICAR] y [PENDIENTE CLIENTE]»: la frase entera se va), «(migración 071)», identificadores
 * («agente f42509ab»), quién lo pidió («pedido de Jonathan, 16-nov») y los títulos internos usados como rótulo
 * (««Si insiste en un precio»: …»). «Siembra» se dice «carga inicial»; la nota de la carga inicial, «Configuración inicial».
 */
export function notaVersionIa(texto: string | null | undefined): string {
  if (!texto) return '';
  // La nota de la carga inicial cuenta de dónde salió cada texto (trabajo interno): para el negocio es la configuración inicial.
  if (/^\s*(?:siembra|carga) inicial\b/i.test(texto)) return 'Configuración inicial.';
  const frases = texto
    .split(/(?<=[.!?])\s+/)
    .filter(f => !/\[[A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ ]{2,}\]/.test(f))
    .join(' ');
  const limpia = frases
    .replace(/\s*\([^()]*\b(?:migraci[oó]n\s+\d+|pedido de\s+[A-ZÁÉÍÓÚÑ]|agente\s+[0-9a-f]{6,})[^()]*\)/g, '')
    .replace(/,?\s*\bmigraci[oó]n\s+\d+/gi, '')
    .replace(/,?\s*\bpedido de\s+[A-ZÁÉÍÓÚÑ][\wáéíóúñ]*(?:\s+[A-ZÁÉÍÓÚÑ][\wáéíóúñ]*)?(?:,\s*\d{1,2}-[a-zé]{3,4})?/g, '')
    .replace(/\s*\(?\bagente\s+[0-9a-f]{6,}\b\)?/gi, '')
    .replace(/\s*\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}\b/g, '')
    .replace(/«[^»]{1,80}»(?:\s*(?:,|\by\b)\s*«[^»]{1,80}»)*\s*:\s*/g, '')
    .replace(/\bSiembra inicial\b/g, 'Carga inicial')
    .replace(/\bsiembra inicial\b/g, 'carga inicial')
    .replace(/\b([Ll])a siembra\b/g, '$1a carga inicial')
    .replace(/\bsiembra\b/g, 'carga inicial');
  return limpiarTextoConocimiento(limpia)
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:])/g, '$1')
    .trim();
}

/** Qué campos tocó, por su nombre en la pantalla; los que no tienen nombre para el negocio no se listan. */
function detalleEventoIa(ev: EventoHistorialIa): string {
  // La nota de cada publicación ya se lee en «Versiones publicadas»: aquí no se repite.
  if (ev.accion === 'ia_publicada') return '';
  const nombres = [...new Set(ev.campos.map(c => (tituloCampo(c.campo) === c.campo ? null : tituloCampo(c.campo))).filter((n): n is string => !!n))];
  return nombres.join(', ');
}

/** «siembra inicial» es la carga con que nació la configuración. */
export function actorLegible(actor: string | null): string | null {
  if (!actor) return null;
  return /^siembra inicial$/i.test(actor.trim()) ? 'Carga inicial' : actor;
}

/** Los cambios para la lista: sin consultas ni pruebas, en frases, y los iguales seguidos juntos. */
export function cambiosHistorialIa(eventos: readonly EventoHistorialIa[]): CambioHistorialIa[] {
  const salida: (CambioHistorialIa & { versiones: number[] })[] = [];
  for (const ev of eventos) {
    if (SIN_CAMBIO.has(ev.accion)) continue;
    const texto = fraseEventoIa(ev);
    const detalle = detalleEventoIa(ev);
    const actor = actorLegible(ev.actor);
    const version = ev.accion === 'ia_publicada' ? campo(ev, 'version') : null;
    const previo = salida[salida.length - 1];
    // QA 24-nov (3): publicaciones seguidas de la misma persona, una sola fila («Publicó las versiones 7 a 16»).
    if (typeof version === 'number' && previo?.versiones.length && previo.actor === actor) {
      previo.versiones.push(version);
      previo.veces += 1;
      continue;
    }
    if (previo && !previo.versiones.length && previo.texto === texto && previo.detalle === detalle && previo.actor === actor) {
      previo.veces += 1;
      continue;
    }
    salida.push({ texto, detalle, ocurridoEn: ev.ocurridoEn, actor, veces: 1, versiones: typeof version === 'number' ? [version] : [] });
  }
  return salida.map(({ versiones, ...c }) => {
    if (versiones.length < 2) return c;
    const menor = Math.min(...versiones);
    const mayor = Math.max(...versiones);
    const seguidas = mayor - menor + 1 === versiones.length;
    const lista = seguidas ? `${menor} a ${mayor}` : [...versiones].sort((a, b) => a - b).join(', ');
    // El número de veces ya está en la frase.
    return { ...c, texto: `Publicó las versiones ${lista}`, veces: 1 };
  });
}

export interface TramoVersiones<T> {
  /** Quién las publicó, en palabras; null si no se sabe. */
  actor: string | null;
  versiones: T[];
}

/**
 * QA 24-nov (3): las versiones seguidas de una misma persona (o de la carga inicial) van juntas bajo un solo rótulo,
 * en vez de repetir «Carga inicial» en cada una.
 */
export function tramosPorActor<T extends { publicadaPor: string | null }>(versiones: readonly T[]): TramoVersiones<T>[] {
  const tramos: TramoVersiones<T>[] = [];
  for (const v of versiones) {
    const actor = actorLegible(v.publicadaPor);
    const ultimo = tramos[tramos.length - 1];
    if (ultimo && ultimo.actor === actor) ultimo.versiones.push(v);
    else tramos.push({ actor, versiones: [v] });
  }
  return tramos;
}
