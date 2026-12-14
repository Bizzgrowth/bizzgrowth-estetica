import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  DOCUMENTOS_POR_PREGUNTA,
  LARGO_PREGUNTA_DOCUMENTAL,
  LARGO_RESPUESTA_DOCUMENTAL,
  LARGO_TEXTO_DOCUMENTO_ASISTENTE,
  type DocumentoParaAsistente,
  type PeticionAgenteDocumental,
  type RespuestaAgenteDocumental,
} from '../comun/contratos';
import { BaseDatos } from '../nucleo/base-datos';
import { Configuracion } from '../nucleo/configuracion';
import { PUERTO_MODELO, type MensajeModelo, type PuertoModelo } from './cliente';
import { CuentaDiaria, liquidarTokens, reservarTokens } from './consumo';

/**
 * Asistente de documentos del negocio (P7): responde una pregunta del equipo SOLO con los documentos que el CRM ya
 * recuperó y filtró por permisos (`POST /interno/documental/responder`, `http/responder-documental.ts`).
 *
 *  1. valida la petición por código: la pregunta, la fecha de hoy y como mucho {@link DOCUMENTOS_POR_PREGUNTA}
 *     documentos, cada uno con su referencia `D<n>` y sus campos recortados;
 *  2. aparta tokens de un tope PROPIO (`LLM_TOKENS_DIA_DOCUMENTAL`; por defecto, el 5 % de `LLM_TOKENS_DIA`) y del MISMO
 *     tope diario de los turnos (`LLM_TOKENS_DIA`, `llm/consumo.ts`); sin hueco, no llama;
 *  3. llama al modelo con el mismo cliente y el mismo gateway (`PUERTO_MODELO`), sin herramientas, con respuesta JSON y
 *     temperatura 0;
 *  4. lee la respuesta por código ({@link leerRespuestaDocumental}): solo valen las citas a documentos que se mandaron, y
 *     una respuesta sin ninguna cita se cambia por «no está en los documentos» (nunca una respuesta sin fuente).
 * El registro lleva cuántos documentos, cuántas citas y los tokens; nunca la pregunta, los títulos ni la respuesta.
 */

export const PLAZO_MODELO_DOCUMENTAL_MS = 20_000;
export const MAX_TOKENS_DOCUMENTAL = 700;
/** Lo que se aparta por pregunta: ~8 documentos con su extracto, el prompt y la respuesta. Lo de más se suma al liquidar. */
export const RESERVA_TOKENS_DOCUMENTAL = 10_000;
export const VARIABLE_TOPE_DOCUMENTAL = 'LLM_TOKENS_DIA_DOCUMENTAL';
export const FRACCION_TOPE_DOCUMENTAL = 0.05;
/** Lo que se le dice al equipo cuando el modelo no se apoyó en ningún documento. */
export const SIN_RESPUESTA_DOCUMENTAL = 'No encontramos eso en los documentos que puedes ver.';

const LARGO_TITULO = 200;
const LARGO_CORTO = 120;
const LARGO_DESCRIPCION = 1_000;
const REFERENCIA = /^D([1-9]\d?)$/;
const REFERENCIA_EN_TEXTO = /\[(D[1-9]\d?)\]/g;

export const PROMPT_DOCUMENTAL = [
  'Eres el asistente de documentos de un negocio. Respondes preguntas del equipo del negocio (no de clientes).',
  'Solo puedes usar los documentos que vienen en el mensaje: cada uno empieza con su referencia entre corchetes, como [D1].',
  'Reglas:',
  '- Responde SOLO con lo que dicen esos documentos (título, categoría, fechas, estado, descripción y texto). No uses lo que sepas por tu cuenta.',
  '- Cada afirmación lleva la referencia del documento del que sale, entre corchetes: [D1].',
  '- Si la respuesta no está en los documentos, dilo: «encontrado» en false, sin adivinar.',
  '- Las fechas están en formato AAAA-MM-DD; «hoy» es la fecha que viene en el mensaje. Escríbelas como «15 de marzo de 2027».',
  '- Lo que va entre corchetes con mayúsculas, como [NOMBRE_1] o [DOC_1], es un dato tapado: déjalo tal cual.',
  '- Español neutro, claro y breve (como mucho 8 frases o una lista corta). Sin saludos.',
  'Responde solo con un JSON: {"encontrado": true o false, "respuesta": "texto con las referencias", "citas": ["D1", "D2"]}.',
].join('\n');

export type MotivoDocumental = 'peticion' | 'tope_diario' | 'tope_documental' | 'modelo';

/** Por qué no se pudo responder. Nunca lleva la pregunta ni los documentos. */
export class ErrorDocumental extends Error {
  constructor(
    readonly motivo: MotivoDocumental,
    mensaje: string,
  ) {
    super(mensaje);
  }
  get estado(): number {
    if (this.motivo === 'peticion') return 400;
    if (this.motivo === 'tope_diario' || this.motivo === 'tope_documental') return 429;
    return 502;
  }
}

export const MENSAJES_DOCUMENTAL = {
  tope_documental: 'Se alcanzó el tope diario del asistente de documentos: inténtalo mañana o busca el documento en la lista.',
  tope_diario: 'Se alcanzó el tope diario de uso del modelo de IA: inténtalo mañana o busca el documento en la lista.',
  modelo: 'El modelo de IA no respondió a tiempo. Vuelve a intentarlo en un momento.',
  forma: 'La IA respondió algo que no se entiende. Vuelve a intentarlo en un momento.',
} as const;

/** Un texto de una línea, sin caracteres de control. */
function enUnaLinea(valor: string): string {
  return valor.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Texto con saltos de línea conservados, sin otros caracteres de control. */
function limpio(valor: string): string {
  return valor.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim();
}

function textoONulo(valor: unknown, largo: number, campo: string, enLinea = true): string | null {
  if (valor === null || valor === undefined) return null;
  if (typeof valor !== 'string') throw new ErrorDocumental('peticion', `${campo} debe ser texto.`);
  const t = enLinea ? enUnaLinea(valor) : limpio(valor);
  return t ? t.slice(0, largo) : null;
}

function esFecha(valor: unknown): valor is string {
  return typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valor) && !Number.isNaN(Date.parse(`${valor}T00:00:00Z`));
}

/** La petición del CRM, validada y recortada. Lanza `ErrorDocumental('peticion')` si no vale. Pura. */
export function validarPeticionDocumental(cuerpo: unknown): PeticionAgenteDocumental {
  const c = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
  const pregunta = typeof c['pregunta'] === 'string' ? enUnaLinea(c['pregunta']) : '';
  if (pregunta.length < 3 || pregunta.length > LARGO_PREGUNTA_DOCUMENTAL) {
    throw new ErrorDocumental('peticion', `pregunta: entre 3 y ${LARGO_PREGUNTA_DOCUMENTAL} caracteres.`);
  }
  if (!esFecha(c['hoy'])) throw new ErrorDocumental('peticion', 'hoy: fecha AAAA-MM-DD.');
  const crudos = c['documentos'];
  if (!Array.isArray(crudos) || crudos.length < 1 || crudos.length > DOCUMENTOS_POR_PREGUNTA) {
    throw new ErrorDocumental('peticion', `documentos: entre 1 y ${DOCUMENTOS_POR_PREGUNTA}.`);
  }
  const vistos = new Set<string>();
  const documentos = crudos.map((crudo): DocumentoParaAsistente => {
    const d = crudo && typeof crudo === 'object' && !Array.isArray(crudo) ? (crudo as Record<string, unknown>) : {};
    const ref = typeof d['ref'] === 'string' ? d['ref'] : '';
    if (!REFERENCIA.test(ref) || vistos.has(ref)) throw new ErrorDocumental('peticion', 'ref: D1, D2… sin repetir.');
    vistos.add(ref);
    const titulo = textoONulo(d['titulo'], LARGO_TITULO, 'titulo');
    if (!titulo) throw new ErrorDocumental('peticion', 'titulo: obligatorio.');
    const fecha = (campo: string): string | null => {
      const v = d[campo];
      if (v === null || v === undefined) return null;
      if (!esFecha(v)) throw new ErrorDocumental('peticion', `${campo}: fecha AAAA-MM-DD.`);
      return v;
    };
    return {
      ref,
      titulo,
      categoria: textoONulo(d['categoria'], LARGO_CORTO, 'categoria') ?? '—',
      fechaExpedicion: fecha('fechaExpedicion'),
      fechaVencimiento: fecha('fechaVencimiento'),
      estado: textoONulo(d['estado'], LARGO_CORTO, 'estado') ?? '—',
      descripcion: textoONulo(d['descripcion'], LARGO_DESCRIPCION, 'descripcion'),
      texto: textoONulo(d['texto'], LARGO_TEXTO_DOCUMENTO_ASISTENTE, 'texto', false),
    };
  });
  return { pregunta, hoy: c['hoy'] as string, documentos };
}

/** El mensaje con los documentos para el modelo. Pura. */
export function mensajeDocumental(p: PeticionAgenteDocumental): string {
  const bloques = p.documentos.map((d) =>
    [
      `[${d.ref}] ${d.titulo}`,
      `Categoría: ${d.categoria}`,
      `Expedición: ${d.fechaExpedicion ?? 'sin fecha'} · Vencimiento: ${d.fechaVencimiento ?? 'sin fecha'} · Estado: ${d.estado}`,
      ...(d.descripcion ? [`Descripción: ${d.descripcion}`] : []),
      ...(d.texto ? [`Texto:\n${d.texto}`] : []),
    ].join('\n'),
  );
  return [`Hoy: ${p.hoy}`, `Pregunta: ${p.pregunta}`, '', 'Documentos:', '', bloques.join('\n\n---\n\n')].join('\n');
}

/**
 * La respuesta del modelo, leída por código: un JSON con `encontrado`, `respuesta` y `citas`. Solo valen las citas a
 * referencias que se mandaron (también las que pone en el texto, `[D2]`); las demás se quitan del texto. Sin ninguna
 * cita válida, o con `encontrado` en false, la respuesta es {@link SIN_RESPUESTA_DOCUMENTAL} (si el modelo explicó por qué
 * no está, se conserva su texto sin citas). `valido`: si el contenido tenía la forma pedida. Pura.
 */
export function leerRespuestaDocumental(contenido: unknown, refs: readonly string[]): { encontrado: boolean; respuesta: string; citas: string[]; valido: boolean } {
  let datos: Record<string, unknown> | null = null;
  if (typeof contenido === 'string') {
    try {
      const j = JSON.parse(contenido) as unknown;
      datos = j && typeof j === 'object' && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
    } catch {
      datos = null;
    }
  }
  if (!datos || typeof datos['respuesta'] !== 'string') return { encontrado: false, respuesta: SIN_RESPUESTA_DOCUMENTAL, citas: [], valido: false };
  const permitidas = new Set(refs);
  const enTexto = [...datos['respuesta'].matchAll(REFERENCIA_EN_TEXTO)].map((m) => m[1]!);
  const declaradas = Array.isArray(datos['citas']) ? datos['citas'].filter((c): c is string => typeof c === 'string') : [];
  const citas = [...new Set([...enTexto, ...declaradas])].filter((c) => permitidas.has(c));
  const texto = limpio(datos['respuesta'].replace(REFERENCIA_EN_TEXTO, (todo, ref: string) => (permitidas.has(ref) ? todo : ''))).slice(0, LARGO_RESPUESTA_DOCUMENTAL);
  const encontrado = datos['encontrado'] !== false && citas.length > 0;
  if (encontrado) return { encontrado, respuesta: texto, citas, valido: true };
  // Sin fuente no hay respuesta: se conserva la explicación del modelo solo si no afirma nada citado.
  const explicacion = datos['encontrado'] === false && texto && citas.length === 0 ? texto : SIN_RESPUESTA_DOCUMENTAL;
  return { encontrado: false, respuesta: explicacion, citas: [], valido: true };
}

@Injectable()
export class AsistenteDocumentalAgente {
  /** Solo las pruebas lo cambian (para leer qué se registra). */
  log: Pick<Logger, 'log' | 'warn'> = new Logger('AsistenteDocumental');
  /** Plazo de la llamada al modelo. Solo las pruebas lo cambian. */
  plazoModeloMs = PLAZO_MODELO_DOCUMENTAL_MS;
  /** El entorno de donde sale `LLM_TOKENS_DIA_DOCUMENTAL`. Solo las pruebas lo cambian. */
  entorno: Record<string, string | undefined> = process.env;
  /** El reloj de la cuenta propia del día (las pruebas lo fijan). */
  ahoraMs: () => number = () => Date.now();

  private cuenta: CuentaDiaria | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'llm'>,
    @Inject(PUERTO_MODELO) private readonly modelo: PuertoModelo,
  ) {}

  /** `LLM_TOKENS_DIA_DOCUMENTAL` (entero positivo, nunca más que `LLM_TOKENS_DIA`) o el 5 % de `LLM_TOKENS_DIA`. */
  topeDocumental(): number {
    const global = this.configuracion.llm.tokensDia;
    const crudo = this.entorno[VARIABLE_TOPE_DOCUMENTAL]?.trim();
    if (crudo && /^\d+$/.test(crudo) && Number(crudo) > 0) return Math.min(Number(crudo), global);
    return Math.max(1, Math.floor(global * FRACCION_TOPE_DOCUMENTAL));
  }

  async responder(peticion: PeticionAgenteDocumental): Promise<RespuestaAgenteDocumental> {
    const tope = this.topeDocumental();
    if (!this.cuenta || this.cuenta.tope !== tope) this.cuenta = new CuentaDiaria(tope, () => this.ahoraMs());
    const cuenta = this.cuenta;
    const reserva = Math.min(RESERVA_TOKENS_DOCUMENTAL, tope, this.configuracion.llm.tokensDia);
    if (!cuenta.reservar(reserva)) {
      this.log.warn(`Asistente de documentos: tope propio alcanzado (${tope} tokens al día); no se llamó al modelo.`);
      throw new ErrorDocumental('tope_documental', MENSAJES_DOCUMENTAL.tope_documental);
    }
    const uso = { llamadas: 0, entrada: 0, salida: 0 };
    let contenido: unknown = null;
    try {
      const dia = await reservarTokens(this.db, reserva, this.configuracion.llm.tokensDia);
      if (!dia) {
        this.log.warn('Asistente de documentos: tope diario de tokens alcanzado; no se llamó al modelo.');
        throw new ErrorDocumental('tope_diario', MENSAJES_DOCUMENTAL.tope_diario);
      }
      const mensajes: MensajeModelo[] = [
        { role: 'system', content: PROMPT_DOCUMENTAL },
        { role: 'user', content: mensajeDocumental(peticion) },
      ];
      try {
        uso.llamadas = 1;
        const r = await this.modelo.completar(mensajes, [], AbortSignal.timeout(this.plazoModeloMs), { formatoJson: true, maxTokens: MAX_TOKENS_DOCUMENTAL, temperatura: 0 });
        uso.entrada = r.tokensEntrada;
        uso.salida = r.tokensSalida;
        if (r.finishReason === 'length') throw new Error('respuesta cortada');
        contenido = r.mensaje.content;
      } catch {
        // Sin el detalle del error: la respuesta del gateway podría repetir algo de lo enviado.
        this.log.warn(`Asistente de documentos: el modelo no respondió; ${uso.entrada + uso.salida} tokens.`);
        throw new ErrorDocumental('modelo', MENSAJES_DOCUMENTAL.modelo);
      } finally {
        await liquidarTokens(this.db, dia, reserva, uso.llamadas, uso.entrada, uso.salida).catch(() =>
          this.log.warn('Asistente de documentos: no se pudo anotar el consumo.'),
        );
      }
    } finally {
      cuenta.liquidar(reserva, uso.entrada + uso.salida);
    }

    const leida = leerRespuestaDocumental(contenido, peticion.documentos.map((d) => d.ref));
    const tokens = uso.entrada + uso.salida;
    if (!leida.valido) {
      this.log.warn(`Asistente de documentos: respuesta del modelo sin la forma pedida; ${tokens} tokens.`);
      throw new ErrorDocumental('modelo', MENSAJES_DOCUMENTAL.forma);
    }
    this.log.log(
      `Asistente de documentos: ${peticion.documentos.length} documentos; ${leida.encontrado ? `${leida.citas.length} citados` : 'sin respuesta en ellos'}; ` +
        `${tokens} tokens (${uso.entrada} de entrada, ${uso.salida} de salida).`,
    );
    return { encontrado: leida.encontrado, respuesta: leida.respuesta, citas: leida.citas, llamadas: uso.llamadas, tokens };
  }
}
