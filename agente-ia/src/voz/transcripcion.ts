/**
 * (notas de voz): el proveedor de la TRANSCRIPCIÓN (voz a texto), configurable, con la de hoy como respaldo. La voz del
 * agente (texto a voz) sigue con ElevenLabs.
 *
 * Qué hacía hasta ahora (`Voz.transcribir`, src/voz/elevenlabs.ts): ElevenLabs Scribe (`ELEVENLABS_MODELO_STT`), solo con
 * `AGENTE_VOZ=produccion` y `AGENTE_VOZ_TRANSCRIPCION=encendido`, con un tope diario de minutos
 * (`ELEVENLABS_STT_MINUTOS_DIA`). Si falla (sin respuesta, rechazo, tope, audio muy largo), el turno sigue como un adjunto
 * sin texto.
 *
 * Proveedores (`AGENTE_STT_PROVEEDOR`; el panel del CRM, `voz.proveedorTranscripcion`, manda si lo trae):
 *  · `elevenlabs` (por defecto: como hoy);
 *  · `local`: un servicio PROPIO de Whisper (faster-whisper) en el servidor, con la API compatible con OpenAI
 *    (`POST /v1/audio/transcriptions`, multipart: `file`, `model`, `language`), p. ej. el contenedor de speaches
 *    (faster-whisper-server). `AGENTE_STT_URL` (por defecto `http://whisper:8000`) y `AGENTE_STT_MODELO` (por defecto
 *    `Systran/faster-whisper-small`). El audio no sale del servidor y no tiene costo por minuto;
 *  · `gemini`: Gemini por el gateway (chat completions con el audio como archivo y la orden de transcribir), alias
 *    `agente-gemini`. `[VERIFICAR]` en vivo el formato de audio que pasa LiteLLM v1.104.2 a Gemini, y que Gemini esté
 *    autorizado como subencargado antes de mandarle audios de clientes.
 * El respaldo es siempre ElevenLabs (la de hoy) si el principal no da texto.
 *
 * Puro salvo las peticiones de red.
 */
import { Logger } from '@nestjs/common';

export type NombreProveedorStt = 'elevenlabs' | 'local' | 'gemini';
export const PROVEEDORES_STT: readonly NombreProveedorStt[] = ['elevenlabs', 'local', 'gemini'];
/** Lo que entra al turno, como mucho (el mismo tope de la de ElevenLabs). */
export const STT_MAX_CARACTERES_TEXTO = 2_000;

export interface ConfiguracionStt {
  proveedor: NombreProveedorStt;
  local: { url: string; modelo: string };
  plazoMs: number;
}

/** `AGENTE_STT_*`. Un proveedor desconocido deja el de por defecto (ElevenLabs) con un aviso. Pura salvo `avisar`. */
export function configuracionStt(entorno: Readonly<Record<string, string | undefined>>, avisar: (t: string) => void = () => undefined): ConfiguracionStt {
  const crudo = (entorno['AGENTE_STT_PROVEEDOR'] ?? '').trim().toLowerCase();
  let proveedor: NombreProveedorStt = 'elevenlabs';
  if ((PROVEEDORES_STT as readonly string[]).includes(crudo)) proveedor = crudo as NombreProveedorStt;
  else if (crudo) avisar(`AGENTE_STT_PROVEEDOR no es ${PROVEEDORES_STT.join(', ')}: se usa elevenlabs.`);
  const url = ((entorno['AGENTE_STT_URL'] ?? '').trim() || 'http://whisper:8000').replace(/\/+$/, '');
  return { proveedor, local: { url, modelo: (entorno['AGENTE_STT_MODELO'] ?? '').trim() || 'Systran/faster-whisper-small' }, plazoMs: 15_000 };
}

/** Un proveedor de transcripción. `null` si no pudo (nunca lanza). */
export interface ProveedorTranscripcion {
  readonly nombre: NombreProveedorStt;
  transcribir(audio: Uint8Array, tipo: string | null): Promise<string | null>;
}

const extension = (tipo: string) => (/ogg|opus/.test(tipo) ? 'ogg' : /mpeg|mp3/.test(tipo) ? 'mp3' : /mp4|m4a|aac/.test(tipo) ? 'm4a' : /wav/.test(tipo) ? 'wav' : 'ogg');
const limpiar = (t: unknown) => (typeof t === 'string' ? t.replace(/\s+/g, ' ').trim().slice(0, STT_MAX_CARACTERES_TEXTO) : '');

/** Whisper propio (faster-whisper) con la API compatible con OpenAI. */
export class TranscripcionLocal implements ProveedorTranscripcion {
  readonly nombre = 'local' as const;
  pedir: typeof fetch = (url, init) => fetch(url, init);

  constructor(
    private readonly config: ConfiguracionStt,
    private readonly log: Pick<Logger, 'warn' | 'log'> = new Logger('TranscripcionLocal'),
  ) {}

  async transcribir(audio: Uint8Array, tipo: string | null): Promise<string | null> {
    const inicio = Date.now();
    try {
      const t = (tipo ?? '').split(';')[0]?.trim() || 'audio/ogg';
      const formulario = new FormData();
      formulario.append('file', new Blob([new Uint8Array(audio)], { type: t }), `nota.${extension(t)}`);
      formulario.append('model', this.config.local.modelo);
      formulario.append('language', 'es');
      formulario.append('response_format', 'json');
      const r = await this.pedir(`${this.config.local.url}/v1/audio/transcriptions`, { method: 'POST', body: formulario, signal: AbortSignal.timeout(this.config.plazoMs) });
      if (!r.ok) {
        this.log.warn(`STT local respondió ${r.status}: se prueba el respaldo.`);
        return null;
      }
      const texto = limpiar(((await r.json().catch(() => ({}))) as { text?: unknown }).text);
      this.log.log(`STT local: ${texto.length} caracteres, ${Date.now() - inicio} ms.`);
      return texto || null;
    } catch (error) {
      this.log.warn(`STT local sin respuesta en ${Date.now() - inicio} ms (${String((error as Error)?.name ?? error).slice(0, 40)}): se prueba el respaldo.`);
      return null;
    }
  }
}

/** Gemini por el gateway: el audio como archivo en una petición de chat, con la orden de transcribir literal. */
export class TranscripcionGemini implements ProveedorTranscripcion {
  readonly nombre = 'gemini' as const;
  pedir: typeof fetch = (url, init) => fetch(url, init);

  constructor(
    private readonly gateway: { url: string | null; clave: string | null; alias?: string },
    private readonly config: ConfiguracionStt,
    private readonly log: Pick<Logger, 'warn' | 'log'> = new Logger('TranscripcionGemini'),
  ) {}

  async transcribir(audio: Uint8Array, tipo: string | null): Promise<string | null> {
    if (!this.gateway.url || !this.gateway.clave) return null;
    const t = (tipo ?? '').split(';')[0]?.trim() || 'audio/ogg';
    try {
      const r = await this.pedir(`${this.gateway.url}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.gateway.clave}` },
        body: JSON.stringify({
          model: this.gateway.alias ?? 'agente-gemini',
          max_tokens: 800,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Transcribe literalmente esta nota de voz en español de Colombia. Responde SOLO con la transcripción, sin comentarios. Si no se entiende, responde vacío.' },
                { type: 'file', file: { file_data: `data:${t};base64,${Buffer.from(audio).toString('base64')}` } },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(this.config.plazoMs),
      });
      if (!r.ok) {
        this.log.warn(`STT por Gemini respondió ${r.status}: se prueba el respaldo.`);
        return null;
      }
      const cuerpo = (await r.json().catch(() => ({}))) as { choices?: { message?: { content?: unknown } }[] };
      return limpiar(cuerpo.choices?.[0]?.message?.content) || null;
    } catch (error) {
      this.log.warn(`STT por Gemini sin respuesta (${String((error as Error)?.name ?? error).slice(0, 40)}): se prueba el respaldo.`);
      return null;
    }
  }
}

/** El principal y, si no da texto, los de respaldo, en orden. Devuelve el texto y quién lo dio. Nunca lanza. */
export async function transcribirConRespaldo(cadena: readonly ProveedorTranscripcion[], audio: Uint8Array, tipo: string | null): Promise<{ texto: string | null; proveedor: NombreProveedorStt | null }> {
  for (const p of cadena) {
    const texto = await p.transcribir(audio, tipo).catch(() => null);
    if (texto) return { texto, proveedor: p.nombre };
  }
  return { texto: null, proveedor: null };
}

/** La cadena: el principal pedido y ElevenLabs (la de hoy) al final como respaldo. Pura. */
export function cadenaStt(principal: NombreProveedorStt, proveedores: Readonly<Partial<Record<NombreProveedorStt, ProveedorTranscripcion>>>): ProveedorTranscripcion[] {
  const orden = [principal, 'elevenlabs'] as NombreProveedorStt[];
  return [...new Set(orden)].map((n) => proveedores[n]).filter((p): p is ProveedorTranscripcion => Boolean(p));
}
