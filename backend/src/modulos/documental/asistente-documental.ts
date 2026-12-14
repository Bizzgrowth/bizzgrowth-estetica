import { Body, Controller, Get, Inject, Injectable, Post, Req } from '@nestjs/common';
import {
  DIAS_POR_VENCER,
  DOCUMENTOS_POR_PREGUNTA,
  IA_POR_DEFECTO,
  LARGO_PREGUNTA_DOCUMENTAL,
  LARGO_RESPUESTA_DOCUMENTAL,
  LARGO_TEXTO_DOCUMENTO_ASISTENTE,
  NOMBRE_ESTADO_DOCUMENTO,
  RUTA_AGENTE_DOCUMENTAL,
  VENCIMIENTOS_PREGUNTA,
  asistenteDocumentosActivo,
  reponerMarcadores,
  seudonimizarDatos,
  type CitaDocumental,
  type DetalleCampo,
  type DocumentoParaAsistente,
  type DocumentoVista,
  type EstadoAsistenteDocumental,
  type PeticionAgenteDocumental,
  type RespuestaAgenteDocumental,
  type RespuestaAsistenteDocumental,
  type VencimientoPregunta,
} from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import type { Contexto } from '../../nucleo/contexto';
import { Permiso, SoloLee } from '../../nucleo/decoradores';
import { ErrorProhibido, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { ErrorDemasiadasPeticiones } from '../../nucleo/limitador';
import { exigirCuenta } from '../exigir';
import { leerDocumento } from '../modulo-ia/repositorio-ia';
import { ErrorAgenteNoDisponible, urlDelAgente } from '../prompt-agente/cliente-agente-prompt';
import { categoriasVisibles, exigirPermiso, origenDe, registrarAcceso } from './acceso-documental';
import { BusquedaDocumental } from './busqueda-documental';
import { PALABRAS_DE_RELLENO, diaBogota, diasEntre, normalizar, terminosDeConsulta } from './reglas-documental';
import { SQL_DOCUMENTO, vistasDocumentos, type FilaDocumento } from './vista-documental';

/**
 * Asistente de documentos (P7, «Preguntar a la IA» en Documentos): una pregunta en lenguaje natural sobre los documentos
 * del negocio, respondida por el modelo SOLO con los documentos recuperados aquí.
 *
 * 1. Puerta: el permiso `documento:leer` y el interruptor «Asistente de documentos» de la versión publicada de
 *    «Inteligencia artificial» (apagado por defecto).
 * 2. Recuperación, solo en las categorías que el rol ve (`categoriasVisibles`):
 *    - texto completo con la búsqueda de siempre (`BusquedaDocumental.buscar`, top-5), con lo que queda de la pregunta
 *      tras quitar sus palabras de relleno;
 *    - y, con un rango de vencimiento (del filtro o de la pregunta: «este mes», «vencidos»…) o solo una categoría, el
 *      listado de esos documentos ordenado por vencimiento. Con las dos, se cruzan (si el cruce queda vacío, el rango).
 * 3. Las categorías negocios nunca van al modelo: salen aparte como referencia (título y enlace). De las sensibles
 *    (nómina, contratos) solo van los metadatos, salvo en las que Dirección encendió «El asistente lee su contenido»
 *    (`documental_categorias.asistente_lee`, 182). El texto de los demás va recortado y con los datos de personas
 *    seudonimizados (`seudonimizarDatos`); el CRM repone los marcadores en la respuesta.
 * 4. El agente (`POST /interno/documental/responder`, red interna y token de servicio, como «Llenar con IA») llama al
 *    modelo por el mismo gateway y devuelve las referencias citadas; aquí se cambian por su documento. Sin cita, la
 *    respuesta es «no está en los documentos».
 * Un saludo o «¿qué puedes hacer?» no llama al modelo: se contesta con lo que sabe hacer y tres preguntas de ejemplo
 * hechas con los documentos que el rol ve. Si no hay nada que leer, no se pide elegir filtros: se dice que no se encontró
 * y se ofrecen hasta tres documentos de título parecido (o, en una pregunta de vencimientos, los próximos que vencen).
 * Nada de esto se registra con la pregunta ni los títulos; el log de accesos guarda, como la búsqueda, las consultas que
 * tocaron documentos sensibles.
 */

export const APAGADO_ASISTENTE_DOCUMENTAL =
  'El asistente de documentos está apagado. Lo enciende quien administra «Inteligencia artificial › Asistente de documentos».';
export const SIN_DOCUMENTOS_PARA_PREGUNTA = 'No encontramos nada sobre eso en los documentos que puedes ver.';
export const PARECIDOS_PARA_PREGUNTA = 'Estos son los de nombre más parecido:';
export const SALUDO_ASISTENTE =
  '¡Hola! Aquí puedes preguntar por los documentos del negocio que tu rol puede ver: cuándo vence algo, qué está vencido o qué dice un documento. Escribe tu pregunta o prueba con una de estas:';
export const DESPEDIDA_ASISTENTE = 'Con gusto. Cuando necesites algo de los documentos, escríbelo aquí.';
/** Preguntas de ejemplo cuando el rol no tiene documentos con qué armarlas. */
export const EJEMPLOS_FIJOS = ['¿Qué documentos vencen este mes?', '¿Qué documentos están vencidos?', '¿Qué vence el próximo mes?'] as const;
/** Documentos de título parecido que se ofrecen cuando no se encontró la respuesta. */
export const PARECIDOS_MAXIMO = 3;
/** Parecido mínimo (pg_trgm) de un título para ofrecerlo cuando no se encontró nada. */
export const PARECIDO_MINIMO_SUGERIDO = 0.2;
/** Lo que se espera al agente: su llamada al modelo (20 s) con margen. */
export const TIEMPO_MAXIMO_ASISTENTE_MS = 25_000;
/** Documentos que salen del listado por vencimiento o categoría antes de elegir los que van al modelo. */
export const LISTADO_MAXIMO_ASISTENTE = 50;

/**
 * Palabras de una pregunta que no dicen qué documento se busca («¿cuál es la vigencia…?», «resume…», «qué documentos
 * vencen este mes»). Ya normalizadas; se suman a las de relleno de la búsqueda.
 */
export const PALABRAS_DE_PREGUNTA: ReadonlySet<string> = new Set([
  'cual', 'cuales', 'cuando', 'cuanto', 'cuantos', 'cuantas', 'como', 'donde', 'quien', 'que', 'es', 'son', 'era', 'fue', 'esta',
  'estan', 'este', 'esto', 'estos', 'estas', 'hay', 'tenemos', 'tiene', 'tienen', 'tengo', 'nuestra', 'nuestro', 'nuestras',
  'nuestros', 'su', 'sus', 'mi', 'mis', 'se', 'lo', 'le', 'les', 'si', 'no', 'ya', 'aun', 'todavia', 'hasta', 'desde', 'sobre',
  'resume', 'resumen', 'resumeme', 'resumir', 'resumelo', 'explica', 'explicame', 'dime', 'digame', 'cuentame', 'saber',
  'vigencia', 'vigente', 'vigentes', 'vence', 'vencen', 'vencio', 'vencieron', 'vencido', 'vencidos', 'vencida', 'vencidas',
  'vencer', 'vencimiento', 'vencimientos', 'caduca', 'caducan', 'expira', 'expiran', 'fecha', 'fechas', 'dia', 'dias', 'mes',
  'meses', 'semana', 'ano', 'proximo', 'proxima', 'proximos', 'proximas', 'siguiente', 'pasado', 'negocio', 'actual',
  'renovar', 'renueva', 'renuevan', 'renovacion', 'renovaciones',
]);

/** Los meses, ya normalizados, en orden. */
export const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'] as const;

/**
 * Palabras de un saludo o de una pregunta sobre el asistente («hola», «¿qué puedes hacer?», «ayuda», «gracias»). Ya
 * normalizadas.
 */
export const PALABRAS_DE_CHARLA: ReadonlySet<string> = new Set([
  'hola', 'ola', 'holi', 'hey', 'buenas', 'buenos', 'buen', 'tardes', 'noches', 'saludos', 'gracias', 'muchas', 'mil',
  'chao', 'adios', 'ok', 'okay', 'vale', 'listo', 'perfecto', 'bien', 'super', 'genial', 'ayuda', 'ayudame', 'ayudar',
  'ayudas', 'ayudarme', 'hacer', 'haces', 'hace', 'sirves', 'sirve', 'funciona', 'funcionas', 'eres', 'usar', 'uso', 'usa',
  'asistente', 'ia', 'opciones', 'preguntar', 'pregunto', 'pregunta', 'preguntas', 'preguntarte', 'algo', 'hablar',
  'empiezo', 'empezar', 'ejemplo', 'ejemplos', 'sabes', 'tal', 'tienes', 'manejas', 'puedo', 'yo', 'tu', 'te', 'contigo',
  'aqui', 'esto', 'eso', 'info', 'informacion', 'menu', 'inicio', 'empecemos', 'hablame',
]);
const PALABRAS_DE_DESPEDIDA: ReadonlySet<string> = new Set(['gracias', 'chao', 'adios', 'ok', 'okay', 'vale', 'listo', 'perfecto', 'genial', 'super']);
const PALABRAS_DE_SALUDO_O_AYUDA: ReadonlySet<string> = new Set([
  'hola', 'ola', 'holi', 'hey', 'buenas', 'buenos', 'buen', 'saludos', 'ayuda', 'ayudame', 'ayudar', 'ayudas', 'ayudarme', 'hacer', 'haces',
  'sirves', 'sirve', 'funciona', 'funcionas', 'eres', 'usar', 'uso', 'usa', 'puedo', 'tienes', 'manejas', 'ejemplo', 'ejemplos', 'menu', 'opciones',
]);

/**
 * Si el texto es charla y no una pregunta sobre documentos: `saludo` («hola», «¿qué puedes hacer?», «ayuda»),
 * `despedida` («gracias», «listo») o `null`. Es charla cuando todas sus palabras son de saludo, de relleno o de pregunta
 * y no pide un vencimiento. Pura.
 */
export function charlaDeLaPregunta(pregunta: string): 'saludo' | 'despedida' | null {
  if (vencimientoDeLaPregunta(pregunta) !== null) return null;
  const palabras = normalizar(pregunta)
    .replace(/[^a-z0-9ñ\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (palabras.length === 0) return 'saludo';
  const todas = palabras.every(p => PALABRAS_DE_CHARLA.has(p) || PALABRAS_DE_RELLENO.has(p) || PALABRAS_DE_PREGUNTA.has(p));
  if (!todas) return null;
  const despide = palabras.some(p => PALABRAS_DE_DESPEDIDA.has(p));
  const saluda = palabras.some(p => PALABRAS_DE_SALUDO_O_AYUDA.has(p));
  return despide && !saluda ? 'despedida' : 'saludo';
}

/** Palabras que se dejan en minúscula en «la póliza…»: masculinas en -a y femeninas que llevan «el» (el acta). */
const MASCULINAS_EN_A: ReadonlySet<string> = new Set([
  'mapa', 'programa', 'sistema', 'esquema', 'tema', 'dia', 'problema', 'diagrama', 'organigrama', 'cronograma', 'panorama',
  'idioma', 'clima', 'plasma', 'acta', 'area', 'aula', 'agua', 'alma', 'arma',
]);
const SINGULARES_EN_S: ReadonlySet<string> = new Set(['analisis', 'tesis', 'sintesis', 'dosis', 'crisis', 'mes', 'pais', 'gas', 'virus']);

/**
 * El título de un documento como se diría en una pregunta: «Póliza de responsabilidad civil» → «la póliza de
 * responsabilidad civil», «Contrato de arrendamiento» → «el contrato de arrendamiento». Si empieza por una sigla o un
 * número, va entre comillas («RUT del negocio» → «“RUT del negocio”»). Pura.
 */
export function nombrarDocumento(titulo: string): string {
  const t = titulo.replace(/\s+/g, ' ').trim();
  const primera = t.split(' ')[0] ?? '';
  const plano = normalizar(primera);
  const esPalabra = /^[a-zñ]{2,}$/.test(plano) && primera.slice(1) === primera.slice(1).toLowerCase();
  if (!esPalabra) return `«${t}»`;
  const enMinuscula = `${t.charAt(0).toLowerCase()}${t.slice(1)}`;
  let articulo: string;
  if (plano.endsWith('s') && !SINGULARES_EN_S.has(plano)) articulo = plano.endsWith('as') ? 'las' : 'los';
  else if (MASCULINAS_EN_A.has(plano)) articulo = 'el';
  else if (/(a|ion|dad|tad|tud|umbre)$/.test(plano)) articulo = 'la';
  else articulo = 'el';
  return `${articulo} ${enMinuscula}`;
}

/**
 * El mes que nombra una pregunta de vencimientos («¿qué vence en diciembre?», «vencimientos de marzo de 2027») como
 * rango de fechas. Sin año: el próximo con ese mes (o este, si es el actual); si la pregunta es en pasado («¿qué venció
 * en octubre?»), el último. `null` si no habla de vencer o no nombra un mes. Pura.
 */
export function mesDeLaPregunta(pregunta: string, hoy: string): { desde: string; hasta: string } | null {
  const t = normalizar(pregunta);
  if (vencimientoDeLaPregunta(pregunta) === null) return null;
  const m = new RegExp(`\\b(${MESES.join('|')})\\b(?:\\s+(?:de|del)?\\s*(\\d{4}))?`).exec(t);
  if (!m) return null;
  const mes = MESES.indexOf(m[1] as (typeof MESES)[number]) + 1;
  const [anioHoy, mesHoy] = hoy.split('-').map(Number) as [number, number];
  let anio: number;
  if (m[2]) anio = Number(m[2]);
  else if (vencimientoDeLaPregunta(pregunta) === 'vencidos') anio = mes <= mesHoy ? anioHoy : anioHoy - 1;
  else anio = mes >= mesHoy ? anioHoy : anioHoy + 1;
  const fin = new Date(Date.UTC(anio, mes, 0)).toISOString().slice(0, 10);
  return { desde: `${anio}-${String(mes).padStart(2, '0')}-01`, hasta: fin };
}

/** Lo que se busca por texto completo de una pregunta: sin relleno de búsqueda ni de pregunta. Vacío si no queda nada. Pura. */
export function terminosDePregunta(pregunta: string): string {
  return terminosDeConsulta(pregunta)
    .split(' ')
    .filter(p => p && !PALABRAS_DE_PREGUNTA.has(p) && !/^\d{1,3}$/.test(p))
    .join(' ');
}

/**
 * El rango de vencimiento que pide la pregunta, si lo pide: «vencidos» / «ya vencieron», «este mes», «el próximo mes»,
 * «próximos 90 días» y, con solo «vence(n)» o «por vencer», los próximos 30 días. `null` si no habla de vencimientos.
 * Pura.
 */
export function vencimientoDeLaPregunta(pregunta: string): VencimientoPregunta | null {
  const t = normalizar(pregunta);
  if (/\b(ya\s+)?(vencidos?|vencidas?|vencieron|vencio|caducaron|expiraron)\b/.test(t) && !/\bpor\s+vencer\b/.test(t)) return 'vencidos';
  const hablaDeVencer = /\b(vence|vencen|vencer|vencimientos?|caduca|caducan|expira|expiran|renovar|renueva|renuevan|renovacion|renovaciones)\b/.test(t);
  if (!hablaDeVencer) return null;
  if (/\b(proximo|siguiente)\s+mes\b|\bmes\s+(que\s+viene|entrante)\b/.test(t)) return 'proximo_mes';
  if (/\beste\s+mes\b|\bmes\s+actual\b|\ben\s+el\s+mes\b/.test(t)) return 'este_mes';
  if (/\b(9\d|[1-9]\d{2})\s+dias\b|\btres\s+meses\b|\btrimestre\b/.test(t)) return 'proximos_90';
  return 'proximos_30';
}

/**
 * El periodo dicho en una frase, para «Ningún documento de los que puedes ver … »: «está vencido», «vence este mes»,
 * «vence en diciembre» (con el año si no es el actual). Pura.
 */
export function frasePeriodo(vencimiento: VencimientoPregunta | null, rango: { desde: string | null; hasta: string }, hoy: string): string {
  switch (vencimiento) {
    case 'vencidos':
      return 'está vencido';
    case 'este_mes':
      return 'vence este mes';
    case 'proximo_mes':
      return 'vence el próximo mes';
    case 'proximos_30':
      return `vence en los próximos ${DIAS_POR_VENCER} días`;
    case 'proximos_90':
      return 'vence en los próximos 90 días';
    default: {
      const [anio, mes] = (rango.desde ?? rango.hasta).split('-').map(Number) as [number, number];
      const nombre = MESES[mes - 1] ?? '';
      return anio === Number(hoy.slice(0, 4)) ? `vence en ${nombre}` : `vence en ${nombre} de ${anio}`;
    }
  }
}

/** Las fechas (AAAA-MM-DD, incluidas) de un rango de vencimiento desde `hoy` (zona del negocio). `vencidos`: hasta ayer. Pura. */
export function rangoDeVencimiento(vencimiento: VencimientoPregunta, hoy: string): { desde: string | null; hasta: string } {
  const dia = (base: string, dias: number) => new Date(Date.parse(`${base}T00:00:00Z`) + dias * 86_400_000).toISOString().slice(0, 10);
  const [anio, mes] = hoy.split('-').map(Number) as [number, number];
  const finDeMes = (a: number, m: number) => new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
  const inicio = (a: number, m: number) => `${a}-${String(m).padStart(2, '0')}-01`;
  switch (vencimiento) {
    case 'vencidos':
      return { desde: null, hasta: dia(hoy, -1) };
    case 'este_mes':
      return { desde: inicio(anio, mes), hasta: finDeMes(anio, mes) };
    case 'proximo_mes': {
      const [a, m] = mes === 12 ? [anio + 1, 1] : [anio, mes + 1];
      return { desde: inicio(a, m), hasta: finDeMes(a, m) };
    }
    case 'proximos_30':
      return { desde: hoy, hasta: dia(hoy, DIAS_POR_VENCER) };
    case 'proximos_90':
      return { desde: hoy, hasta: dia(hoy, 90) };
  }
}

/**
 * El trozo del texto que va al modelo: entero si cabe; si no, la ventana alrededor de la primera palabra buscada que
 * aparece (o el principio). Pura.
 */
export function extractoDelTexto(texto: string, terminos: string, largo = LARGO_TEXTO_DOCUMENTO_ASISTENTE): string {
  if (texto.length <= largo) return texto;
  const plano = normalizar(texto);
  const posiciones = terminos
    .split(' ')
    .filter(p => p.length >= 3)
    .map(p => plano.indexOf(p))
    .filter(i => i >= 0);
  const centro = posiciones.length ? Math.min(...posiciones) : 0;
  const desde = Math.max(0, Math.min(centro - Math.floor(largo / 4), texto.length - largo));
  return `${desde > 0 ? '… ' : ''}${texto.slice(desde, desde + largo)}${desde + largo < texto.length ? ' …' : ''}`;
}

interface PreguntaLeida {
  pregunta: string;
  categoria: string | null;
  vencimiento: VencimientoPregunta | null;
}

function leerPregunta(cuerpo: unknown): PreguntaLeida {
  const c = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
  const detalles: DetalleCampo[] = [];
  const pregunta = typeof c.pregunta === 'string' ? c.pregunta.replace(/\s+/g, ' ').trim() : '';
  if (pregunta.length < 3 || pregunta.length > LARGO_PREGUNTA_DOCUMENTAL) {
    detalles.push({ campo: 'pregunta', mensaje: `Escribe tu pregunta (entre 3 y ${LARGO_PREGUNTA_DOCUMENTAL} caracteres).` });
  }
  const categoria = typeof c.categoria === 'string' && c.categoria.trim() ? c.categoria.trim() : null;
  if (c.categoria !== undefined && c.categoria !== null && typeof c.categoria !== 'string') detalles.push({ campo: 'categoria', mensaje: 'Elige una categoría del catálogo.' });
  let vencimiento: VencimientoPregunta | null = null;
  if (c.vencimiento !== undefined && c.vencimiento !== null && c.vencimiento !== '') {
    if ((VENCIMIENTOS_PREGUNTA as readonly unknown[]).includes(c.vencimiento)) vencimiento = c.vencimiento as VencimientoPregunta;
    else detalles.push({ campo: 'vencimiento', mensaje: 'Elige un vencimiento de la lista.' });
  }
  if (detalles.length > 0) throw new ErrorValidacion('Revisa la pregunta.', detalles);
  return { pregunta, categoria, vencimiento };
}

/** «Por vencer (faltan 12 días)», «Vencido (hace 3 días)» o solo el estado si no tiene fecha. Pura. */
export function estadoParaElModelo(d: Pick<DocumentoVista, 'estado' | 'fechaVencimiento'>, hoy: string): string {
  const nombre = NOMBRE_ESTADO_DOCUMENTO[d.estado];
  if (!d.fechaVencimiento) return nombre;
  const dias = diasEntre(hoy, d.fechaVencimiento);
  if (dias === 0) return `${nombre} (vence hoy)`;
  return dias > 0 ? `${nombre} (faltan ${dias} días)` : `${nombre} (hace ${-dias} días)`;
}

function cita(d: DocumentoVista): CitaDocumental {
  return { id: d.id, titulo: d.titulo, categoriaNombre: d.categoriaNombre, estado: d.estado, fechaVencimiento: d.fechaVencimiento };
}

/** Cómo el CRM le pregunta al agente. Las pruebas usan uno falso: nada sale a la red. */
export const CLIENTE_ASISTENTE_DOCUMENTAL = Symbol('CLIENTE_ASISTENTE_DOCUMENTAL');
export interface ClienteAsistenteDocumental {
  responder(peticion: PeticionAgenteDocumental): Promise<RespuestaAgenteDocumental>;
}

/** La forma de lo que devolvió el agente; lanza si no la tiene. Pura. */
export function leerRespuestaAgente(cuerpo: unknown, refs: readonly string[]): RespuestaAgenteDocumental {
  const c = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : null;
  if (!c || typeof c.respuesta !== 'string' || typeof c.encontrado !== 'boolean' || !Array.isArray(c.citas)) {
    throw new ErrorAgenteNoDisponible('La IA respondió algo que no entendemos. Vuelve a intentarlo en un momento.');
  }
  const permitidas = new Set(refs);
  const numero = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0);
  return {
    encontrado: c.encontrado,
    respuesta: c.respuesta.slice(0, LARGO_RESPUESTA_DOCUMENTAL),
    citas: [...new Set(c.citas.filter((r): r is string => typeof r === 'string' && permitidas.has(r)))],
    llamadas: numero(c.llamadas),
    tokens: numero(c.tokens),
  };
}

/** El cliente de verdad: `POST /interno/documental/responder` del agente, por la red interna y con el token de servicio. */
@Injectable()
export class ClienteAgenteDocumental implements ClienteAsistenteDocumental {
  /** El entorno de donde sale `AGENTE_IA_URL`. Solo las pruebas lo cambian. */
  entorno: Record<string, string | undefined> = process.env;
  /** Solo las pruebas lo cambian. */
  tiempoMaximoMs = TIEMPO_MAXIMO_ASISTENTE_MS;

  constructor(@Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'agenteTokenServicio'>) {}

  async responder(peticion: PeticionAgenteDocumental): Promise<RespuestaAgenteDocumental> {
    const token = this.configuracion.agenteTokenServicio;
    if (!token) throw new ErrorAgenteNoDisponible('La IA no está conectada al CRM.');
    const destino = urlDelAgente(this.entorno);
    if ('error' in destino) throw new ErrorAgenteNoDisponible(destino.error);
    let r: Response;
    let texto = '';
    try {
      const plazo = AbortSignal.timeout(this.tiempoMaximoMs);
      r = await fetch(`${destino.url}/${RUTA_AGENTE_DOCUMENTAL}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(peticion),
        redirect: 'error',
        signal: plazo,
      });
      texto = await r.text();
    } catch (e) {
      const vencido = (e as Error)?.name === 'TimeoutError' || (e as Error)?.name === 'AbortError';
      throw new ErrorAgenteNoDisponible(
        vencido
          ? `La IA tardó más de ${Math.round(this.tiempoMaximoMs / 1000)} s en responder. Vuelve a intentarlo.`
          : 'La IA no responde. Vuelve a intentarlo en un momento.',
      );
    }
    let cuerpo: Record<string, unknown> = {};
    try {
      const j = texto ? (JSON.parse(texto) as unknown) : {};
      cuerpo = j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : {};
    } catch {
      cuerpo = {};
    }
    const mensaje = typeof cuerpo.message === 'string' ? cuerpo.message.slice(0, 300) : null;
    if (r.status === 401) throw new ErrorAgenteNoDisponible('La IA no reconoce la conexión del CRM.');
    if (r.status === 404) throw new ErrorAgenteNoDisponible('La IA instalada en el servidor no trae el asistente de documentos: hay que actualizarla.');
    if (r.status === 429) throw new ErrorDemasiadasPeticiones(mensaje ?? 'Se alcanzó el tope diario del asistente de documentos.');
    if (!r.ok) throw new ErrorAgenteNoDisponible(mensaje ?? 'La IA no pudo responder. Vuelve a intentarlo en un momento.');
    return leerRespuestaAgente(cuerpo, peticion.documentos.map(d => d.ref));
  }
}

@Injectable()
export class AsistenteDocumental {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(BusquedaDocumental) private readonly busqueda: BusquedaDocumental,
    @Inject(CLIENTE_ASISTENTE_DOCUMENTAL) private readonly cliente: ClienteAsistenteDocumental,
  ) {}

  /** ¿Está encendido en la versión publicada de «Inteligencia artificial»? */
  async estado(contexto: Contexto): Promise<EstadoAsistenteDocumental> {
    const cuentaId = exigirCuenta(contexto);
    if (!(await this.encendido(cuentaId))) return { encendido: false, sugerencias: [] };
    const visibles = await categoriasVisibles(this.db, contexto, cuentaId);
    return { encendido: true, sugerencias: await this.sugerencias(cuentaId, [...visibles], diaBogota(new Date())) };
  }

  async preguntar(contexto: Contexto, cuerpo: unknown, origen: string | null = null): Promise<RespuestaAsistenteDocumental> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:leer');
    if (!(await this.encendido(cuentaId))) throw new ErrorReglaNegocio(APAGADO_ASISTENTE_DOCUMENTAL);
    const pedido = leerPregunta(cuerpo);
    const hoy = diaBogota(new Date());

    const visibles = await categoriasVisibles(this.db, contexto, cuentaId);
    if (pedido.categoria !== null && !visibles.has(pedido.categoria)) {
      const sensible = (await this.db.query<{ sensible: boolean }>(`SELECT sensible FROM documental_categorias WHERE codigo = $1`, [pedido.categoria])).rows[0]?.sensible ?? false;
      await registrarAcceso(this.db, contexto, cuentaId, { accion: 'denegado', categoria: pedido.categoria, sensible, consulta: pedido.pregunta, origen });
      throw new ErrorProhibido('Tu rol no tiene acceso a esa categoría de documentos.');
    }
    const categorias = pedido.categoria !== null ? [pedido.categoria] : [...visibles];
    const sinFiltros = { categoria: pedido.categoria, vencimiento: null, desde: null, hasta: null };

    // Un saludo, «¿qué puedes hacer?» o «gracias»: se contesta sin la IA, con preguntas de ejemplo.
    const charla = pedido.vencimiento === null ? charlaDeLaPregunta(pedido.pregunta) : null;
    if (charla) {
      return {
        pregunta: pedido.pregunta,
        tipo: 'saludo',
        encontrado: false,
        respuesta: charla === 'saludo' ? SALUDO_ASISTENTE : DESPEDIDA_ASISTENTE,
        sugerencias: charla === 'saludo' ? await this.sugerencias(cuentaId, categorias, hoy) : [],
        parecidos: [],
        citas: [],
        revisados: 0,
        coinciden: 0,
        referencias: [],
        filtros: sinFiltros,
        hoy,
      };
    }

    // El periodo: el filtro elegido o, si no, el de la pregunta («este mes», «vencidos», «en diciembre»…).
    const mes = pedido.vencimiento === null ? mesDeLaPregunta(pedido.pregunta, hoy) : null;
    const vencimiento = mes ? null : pedido.vencimiento ?? vencimientoDeLaPregunta(pedido.pregunta);
    const rango = mes ?? (vencimiento ? rangoDeVencimiento(vencimiento, hoy) : null);
    const terminos = mes
      ? terminosDePregunta(pedido.pregunta).split(' ').filter(p => p && !(MESES as readonly string[]).includes(p) && !/^\d{4}$/.test(p)).join(' ')
      : terminosDePregunta(pedido.pregunta);

    // Texto completo con la búsqueda de siempre (no incluye categorías negocios: no tienen índice).
    const porTexto = terminos ? (await this.busqueda.buscar(contexto, { q: terminos, categoria: pedido.categoria ?? '' }, origen)).items : [];
    // Rango de vencimiento o solo categoría: el listado de esos documentos (los negocios incluidas, como referencia).
    const porFiltro = rango || pedido.categoria !== null ? await this.listar(cuentaId, categorias, rango, hoy) : [];

    let elegidos: DocumentoVista[];
    let conRango = rango !== null;
    if (rango) {
      const delTexto = new Set(porTexto.map(d => d.id));
      const cruce = porFiltro.filter(d => delTexto.has(d.id));
      if (cruce.length > 0) elegidos = cruce;
      else if (!pedido.vencimiento && porTexto.length > 0) {
        // «¿Cuándo vence el permiso?»: el rango salió de la pregunta y el documento nombrado no cae en él; se
        // responde con ese documento y su fecha.
        elegidos = porTexto;
        conRango = false;
      } else elegidos = porFiltro;
    } else {
      elegidos = porTexto.length > 0 ? porTexto : porFiltro;
    }
    const filtros = {
      categoria: pedido.categoria,
      vencimiento: conRango ? vencimiento : null,
      desde: conRango ? rango?.desde ?? null : null,
      hasta: conRango ? rango?.hasta ?? null : null,
    };
    const referencias = elegidos.filter(d => d.negocio);
    const candidatos = elegidos.filter(d => !d.negocio);
    const paraModelo = candidatos.slice(0, DOCUMENTOS_POR_PREGUNTA);

    // Trazabilidad como la búsqueda: lo sensible que salió del listado (lo del texto ya lo registra `buscar`).
    const delTexto = new Set(porTexto.map(d => d.id));
    const sensiblesDelListado = [...paraModelo, ...referencias].filter(d => d.sensible && !delTexto.has(d.id));
    if (sensiblesDelListado.length > 0) {
      await registrarAcceso(this.db, contexto, cuentaId, {
        accion: 'buscar',
        categoria: pedido.categoria,
        sensible: true,
        consulta: pedido.pregunta,
        resultados: paraModelo.length + referencias.length,
        origen,
      });
    }

    const base = { pregunta: pedido.pregunta, referencias: referencias.map(cita), coinciden: candidatos.length, filtros, sugerencias: [] as string[], hoy };
    if (paraModelo.length === 0) {
      if (referencias.length > 0) {
        const respuesta = 'Lo que coincide es de categorías negocios, que la IA no lee. Ábrelas en las referencias de abajo.';
        return { ...base, tipo: 'sin_resultados', encontrado: false, respuesta, parecidos: [], citas: [], revisados: 0 };
      }
      // Nada que leer: se dice en una línea y se ofrecen los de nombre parecido o, si preguntaba por un periodo, los
      // próximos que vencen. Nunca se pide elegir filtros.
      let respuesta: string;
      let parecidos: DocumentoVista[];
      if (rango) {
        parecidos = await this.proximosAVencer(cuentaId, categorias, rango.hasta, hoy);
        respuesta = `Ningún documento de los que puedes ver ${frasePeriodo(vencimiento, rango, hoy)}.`;
        if (parecidos.length > 0) respuesta += ' Estos son los próximos que vencen:';
      } else {
        parecidos = terminos ? await this.parecidos(cuentaId, categorias, terminos, hoy) : [];
        respuesta = parecidos.length > 0 ? `${SIN_DOCUMENTOS_PARA_PREGUNTA} ${PARECIDOS_PARA_PREGUNTA}` : SIN_DOCUMENTOS_PARA_PREGUNTA;
      }
      if (parecidos.some(d => d.sensible)) {
        await registrarAcceso(this.db, contexto, cuentaId, {
          accion: 'buscar',
          categoria: pedido.categoria,
          sensible: true,
          consulta: pedido.pregunta,
          resultados: parecidos.length,
          origen,
        });
      }
      return { ...base, tipo: 'sin_resultados', encontrado: false, respuesta, parecidos: parecidos.map(cita), citas: [], revisados: 0 };
    }

    const { peticion, mapa } = await this.peticion(cuentaId, pedido.pregunta, terminos, paraModelo, hoy);
    const r = await this.cliente.responder(peticion);
    const porRef = new Map(paraModelo.map((d, i) => [`D${i + 1}`, d]));
    const citados = r.encontrado ? r.citas.map(ref => porRef.get(ref)).filter((d): d is DocumentoVista => !!d) : [];
    // Las referencias del texto pasan a ser el número de la cita ([D3] → [1]); las que no se citan, fuera.
    const numero = new Map(r.citas.map((ref, i) => [ref, i + 1]));
    const respuesta = reponerMarcadores(r.respuesta, mapa)
      .replace(/\[(D[1-9]\d?)\]/g, (_t, ref: string) => (citados.length && numero.has(ref) ? `[${numero.get(ref)}]` : ''))
      .replace(/[ \t]+([.,;:])/g, '$1')
      .trim();
    // Si la IA no se apoyó en ninguno, los que leyó quedan a mano como los más parecidos.
    const parecidos = citados.length > 0 ? [] : paraModelo.slice(0, PARECIDOS_MAXIMO).map(cita);
    return { ...base, tipo: 'respuesta', encontrado: citados.length > 0, respuesta, parecidos, citas: citados.map(cita), revisados: paraModelo.length };
  }

  // ------------------------------------------------------------------

  private async encendido(cuentaId: string): Promise<boolean> {
    return asistenteDocumentosActivo((await leerDocumento(this.db, cuentaId, 'publicada')).contenido);
  }

  /**
   * Tres preguntas de ejemplo con los documentos de esas categorías que no son negocios ni sensibles: cuándo vence el
   * próximo que vence, qué está vencido (o qué vence este mes) y qué dice uno con texto. Completa con preguntas fijas.
   */
  private async sugerencias(cuentaId: string, categorias: string[], hoy: string): Promise<string[]> {
    const filas = (
      await this.db.query<{ titulo: string; fecha_vencimiento: string | null; con_texto: boolean }>(
        `SELECT d.titulo, to_char(d.fecha_vencimiento, 'YYYY-MM-DD') AS fecha_vencimiento, d.texto IS NOT NULL AS con_texto
           FROM documental_documentos d JOIN documental_categorias c ON c.codigo = d.categoria
          WHERE d.cuenta_id = $1 AND d.categoria = ANY($2::text[]) AND NOT c.negocio AND NOT c.sensible
            AND d.anulado_en IS NULL AND char_length(d.titulo) <= 70
          ORDER BY d.fecha_vencimiento IS NULL OR d.fecha_vencimiento < $3::date, d.fecha_vencimiento, d.creado_en DESC, d.id
          LIMIT 30`,
        [cuentaId, categorias, hoy],
      )
    ).rows;
    const proximos = filas.filter(f => f.fecha_vencimiento !== null && f.fecha_vencimiento >= hoy);
    const vencidos = filas.some(f => f.fecha_vencimiento !== null && f.fecha_vencimiento < hoy);
    const conTexto = filas.find(f => f.con_texto && f.titulo !== proximos[0]?.titulo);
    const lista: string[] = [];
    if (proximos[0]) lista.push(`¿Cuándo vence ${nombrarDocumento(proximos[0].titulo)}?`);
    lista.push(vencidos ? '¿Qué documentos están vencidos?' : '¿Qué documentos vencen este mes?');
    if (conTexto) lista.push(`¿Qué dice ${nombrarDocumento(conTexto.titulo)}?`);
    else if (proximos[1]) lista.push(`¿Cuándo vence ${nombrarDocumento(proximos[1].titulo)}?`);
    for (const fija of EJEMPLOS_FIJOS) if (!lista.includes(fija)) lista.push(fija);
    return lista.slice(0, 3);
  }

  /** Hasta tres documentos (no reservados) cuyo título se parece a lo buscado, del más al menos parecido. */
  private async parecidos(cuentaId: string, categorias: string[], terminos: string, hoy: string): Promise<DocumentoVista[]> {
    const filas = await this.db.query<FilaDocumento>(
      `SELECT doc.* FROM (${SQL_DOCUMENTO}) doc
        WHERE doc.id IN (
          SELECT d.id FROM documental_documentos d JOIN documental_categorias c ON c.codigo = d.categoria
           WHERE d.cuenta_id = $1 AND d.categoria = ANY($2::text[]) AND NOT c.negocio AND d.anulado_en IS NULL
             AND greatest(similarity($3, documental_normalizar(d.titulo)), word_similarity($3, documental_normalizar(d.titulo))) >= $4)
        ORDER BY greatest(similarity($3, documental_normalizar(doc.titulo)), word_similarity($3, documental_normalizar(doc.titulo))) DESC, doc.titulo, doc.id
        LIMIT $5`,
      [cuentaId, categorias, terminos, PARECIDO_MINIMO_SUGERIDO, PARECIDOS_MAXIMO],
    );
    return vistasDocumentos(this.db, filas.rows, hoy);
  }

  /** Hasta tres documentos (no reservados) que vencen después de `despuesDe` (y desde hoy), del más cercano al más lejano. */
  private async proximosAVencer(cuentaId: string, categorias: string[], despuesDe: string, hoy: string): Promise<DocumentoVista[]> {
    const filas = await this.db.query<FilaDocumento>(
      `${SQL_DOCUMENTO}
        WHERE d.cuenta_id = $1 AND d.categoria = ANY($2::text[]) AND NOT c.negocio AND d.anulado_en IS NULL
          AND d.fecha_vencimiento > $3::date AND d.fecha_vencimiento >= $4::date
        ORDER BY d.fecha_vencimiento, d.titulo, d.id
        LIMIT $5`,
      [cuentaId, categorias, despuesDe, hoy, PARECIDOS_MAXIMO],
    );
    return vistasDocumentos(this.db, filas.rows, hoy);
  }

  /** Los documentos de esas categorías (y, si hay rango, que vencen en él), del que vence antes al que vence después. */
  private async listar(cuentaId: string, categorias: string[], rango: { desde: string | null; hasta: string } | null, hoy: string): Promise<DocumentoVista[]> {
    const parametros: unknown[] = [cuentaId, categorias];
    let donde = 'WHERE d.cuenta_id = $1 AND d.categoria = ANY($2::text[])';
    if (rango) {
      parametros.push(rango.hasta);
      donde += ` AND d.fecha_vencimiento IS NOT NULL AND d.fecha_vencimiento <= $${parametros.length}::date`;
      if (rango.desde) {
        parametros.push(rango.desde);
        donde += ` AND d.fecha_vencimiento >= $${parametros.length}::date`;
      }
    }
    parametros.push(LISTADO_MAXIMO_ASISTENTE);
    const orden = rango ? 'd.fecha_vencimiento, d.titulo, d.id' : 'd.creado_en DESC, d.id';
    const filas = await this.db.query<FilaDocumento>(`${SQL_DOCUMENTO} ${donde} ORDER BY ${orden} LIMIT $${parametros.length}`, parametros);
    return vistasDocumentos(this.db, filas.rows, hoy);
  }

  /**
   * Lo que va al agente: cada documento con su referencia `D<n>` y sus metadatos; la descripción y un extracto del texto
   * solo si la categoría no es sensible o si Dirección encendió que se lea (182). Los nombres de las personas del documento (empleados y proveedores), y los datos
   * personales que reconoce `seudonimizarDatos`, van como marcadores; el mapa se queda aquí.
   */
  private async peticion(
    cuentaId: string,
    pregunta: string,
    terminos: string,
    documentos: DocumentoVista[],
    hoy: string,
  ): Promise<{ peticion: PeticionAgenteDocumental; mapa: Record<string, string> }> {
    const leidas = new Set(
      (await this.db.query<{ codigo: string }>(`SELECT codigo FROM documental_categorias WHERE asistente_lee AND NOT negocio`)).rows.map(f => f.codigo),
    );
    const reservado = (d: DocumentoVista) => d.sensible && !leidas.has(d.categoria);
    const ids = documentos.filter(d => !reservado(d)).map(d => d.id);
    const textos = new Map<string, string>();
    if (ids.length > 0) {
      const filas = await this.db.query<{ id: string; texto: string }>(
        `SELECT id, texto FROM documental_documentos WHERE cuenta_id = $1 AND id = ANY($2::uuid[]) AND texto IS NOT NULL`,
        [cuentaId, ids],
      );
      for (const f of filas.rows) textos.set(f.id, f.texto);
    }
    const nombresConocidos = documentos.flatMap(d => d.personas.filter(p => p.tipo === 'empleado' || p.tipo === 'proveedor').map(p => p.nombre));
    let mapa: Record<string, string> = {};
    const tapar = (texto: string | null): string | null => {
      if (!texto) return null;
      const r = seudonimizarDatos(texto, { mapa, nombresConocidos, direccionesPublicas: [IA_POR_DEFECTO.negocio.direccion] });
      mapa = r.mapa;
      return r.texto;
    };
    const lista: DocumentoParaAsistente[] = documentos.map((d, i) => {
      const texto = !reservado(d) ? textos.get(d.id) ?? null : null;
      return {
        ref: `D${i + 1}`,
        titulo: tapar(d.titulo) ?? d.titulo,
        categoria: d.categoriaNombre,
        fechaExpedicion: d.fechaExpedicion,
        fechaVencimiento: d.fechaVencimiento,
        estado: estadoParaElModelo(d, hoy),
        descripcion: reservado(d) ? null : tapar(d.descripcion),
        texto: texto ? tapar(extractoDelTexto(texto, terminos)) : null,
      };
    });
    return { peticion: { pregunta: (tapar(pregunta) ?? pregunta).slice(0, LARGO_PREGUNTA_DOCUMENTAL), hoy, documentos: lista }, mapa };
  }
}

interface PeticionHttp {
  contexto: Contexto;
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
}

/**
 * `/api/documentos/asistente` («Preguntar a la IA» en Documentos), con el permiso de leer documentos. Se registra antes
 * que `ControladorDocumental` para que `GET /documentos/:id` no tome «asistente» por un id.
 */
@Controller('documentos/asistente')
export class ControladorAsistenteDocumental {
  constructor(@Inject(AsistenteDocumental) private readonly asistente: AsistenteDocumental) {}

  @Get()
  @Permiso('documento:leer')
  estado(@Req() p: PeticionHttp) {
    return this.asistente.estado(p.contexto);
  }

  /** Una pregunta solo consulta: también la hace un rol de solo lectura (Auditoría). */
  @Post()
  @Permiso('documento:leer')
  @SoloLee()
  preguntar(@Req() p: PeticionHttp, @Body() cuerpo: unknown) {
    return this.asistente.preguntar(p.contexto, cuerpo, origenDe(p));
  }
}
