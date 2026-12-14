import { ZONA_HORARIA } from '../zona';
import { spawn } from 'node:child_process';
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { Historial } from '../llm/historial';
import { BaseDatos } from '../nucleo/base-datos';
import { Configuracion, VOZ_CADA_POR_DEFECTO } from '../nucleo/configuracion';
import { BibliotecaAudios } from './biblioteca';
import { cadenaStt, configuracionStt, PROVEEDORES_STT, TranscripcionGemini, TranscripcionLocal, transcribirConRespaldo, type ConfiguracionStt, type NombreProveedorStt, type ProveedorTranscripcion } from './transcripcion';
import {
  audioPermitido,
  esOggOpusMono,
  FLAG_NOTA_DE_VOZ,
  FLAG_VOZ_AZAR,
  flagDeExplicacion,
  huellasDeFlags,
  PREFIJO_EXPLICA,
  repiteExplicacion,
  repiteTexto,
  segundosEstimados,
  STT_MAX_SEGUNDOS,
  temaDeBiblioteca,
  VOZ_MAX_BYTES,
  VOZ_MAX_CARACTERES,
  type TemaBiblioteca,
} from './voz';

/** el turno llevó el audio aprobado de este tema (`audio_biblioteca:<tema>`): no se repite en la conversación. */
export const PREFIJO_AUDIO_BIBLIOTECA = 'audio_biblioteca:';
/**
 * (rama `no-repetir-verde`): los audios que `notaDelTurno` devolvió de la biblioteca (por identidad del
 * Buffer). El aprobado explica el tema, no dice la respuesta: `CasosTurno.ejecutar` envía la respuesta entera por escrito y
 * el audio detrás («el audio aprobado sale tras el texto que explica su tema»). Antes el texto salía solo por accidente:
 * `textoParaVoz` se comía la 1.ª frase y la comparación con la voz sintética (que no se enviaba) la daba por no dicha.
 */
const AUDIOS_DE_BIBLIOTECA = new WeakSet<Buffer>();
/** ¿Este audio del turno es el aprobado de la biblioteca (y no la voz sintética de la respuesta)? */
export function esAudioDeBiblioteca(audio: Uint8Array | null | undefined): boolean {
  return Boolean(audio) && AUDIOS_DE_BIBLIOTECA.has(audio as Buffer);
}
/** sin audio porque la respuesta repite un texto ya enviado (solo traza). */
export const FLAG_VOZ_REPITE = 'voz_omitida:repite';
/** sin voz sintética porque una respuesta reciente ya llevó audio (solo traza). */
export const FLAG_VOZ_TOPE = 'voz_omitida:tope';
/** El paso que anota `CasosTurno` cuando la nota de voz salió (`PASO_VOZ_ENVIADA` de casos-turno.ts; aquí sin importarlo, por el ciclo). */
export const PASO_VOZ_ENVIADA_TURNO = 'voz_enviada';

/** lo que `notaDelTurno` necesita del turno que se va a enviar. */
export interface DatosNotaDelTurno {
  conversacionId: string;
  turnoId: string;
  /** La respuesta del turno, tal como la leerá el cliente. */
  respuesta: string;
  /** El texto para la voz sintética si el turno la lleva (`razonDeVoz` + `textoParaVoz`), o `null`. */
  voz: string | null;
  motivo: string | null;
  flags: readonly string[];
  /** (C-07): el cliente pidió un audio: la voz sintética sale aunque una respuesta reciente ya llevara audio. */
  forzar?: boolean;
}

/**
 * el punto de llamada de `CasosTurno.ejecutar`. Con una `Voz` de verdad, `notaDelTurno`; con un
 * doble de pruebas que solo sabe `sintetizar` (los escenarios t21/t26), la voz sintética como antes.
 */
export function notaDeVozDelTurno(voz: Pick<Voz, 'sintetizar'> & Partial<Pick<Voz, 'notaDelTurno'>>, d: DatosNotaDelTurno): Promise<Buffer | null> {
  if (typeof voz.notaDelTurno === 'function') return voz.notaDelTurno(d);
  return d.voz ? voz.sintetizar(d.voz) : Promise.resolve(null);
}

/** Plazos cortos (fallo abierto): pasado el plazo, solo texto o el audio como hoy. */
export const PLAZO_TTS_MS = 8_000;
export const PLAZO_STT_MS = 15_000;
/** plazo de la lectura del historial antes de decidir el audio (las huellas de la base no dependen de él). */
export const PLAZO_HISTORIAL_VOZ_MS = 500;
/** Cuánto se recuerda la transcripción de un mensaje (reintentos y esperas del turno), solo en memoria. */
const RECUERDO_MS = 10 * 60_000;
const RECUERDO_MAX = 200;
const HOY = `(now() AT TIME ZONE '${ZONA_HORARIA}')::date`;
/** El texto de la transcripción que entra al turno, como mucho (un mensaje de WhatsApp largo). */
const STT_MAX_CARACTERES = 2_000;

/**
 * Modelos de TTS que aceptan `language_code` (docs de ElevenLabs consultadas
 * «This parameter is not supported for multilingual_v2
 * models»). A `eleven_multilingual_v2` no se le manda.
 */
export function aceptaIdioma(modelo: string): boolean {
  return !/multilingual_v2/.test(modelo);
}

/**
 * ElevenLabs: texto a voz para las notas de voz del agente y voz
 * a texto para las del cliente. Nunca lanza: si algo falla, tarda o pasa
 * del tope diario, devuelve `null` y el turno sigue solo con texto (o con el
 * audio como hoy). El consumo se anota por día en `consumo_voz` (solo cifras)
 * y en el log, sin texto ni audio. (E26): la voz a texto tiene su
 * propio interruptor (`AGENTE_VOZ_TRANSCRIPCION`, apagado por defecto, `escucha`).
 */
@Injectable()
export class Voz implements OnModuleInit {
  private readonly log = new Logger('Voz');
  plazoTtsMs = PLAZO_TTS_MS;
  plazoSttMs = PLAZO_STT_MS;
  /** cuánto se espera al historial del modelo (Redis volátil) antes de decidir el audio. */
  plazoHistorialMs = PLAZO_HISTORIAL_VOZ_MS;
  /** Binario de ffmpeg (solo las pruebas lo cambian). */
  ffmpeg = 'ffmpeg';
  /**
   * Transcripciones recientes por id de mensaje, SOLO en la memoria del
   * proceso y 10 minutos: un turno que espera al anterior o se reintenta no
   * vuelve a pagar la transcripción. `null`: falló (tampoco se repite).
   */
  private readonly recordadas = new Map<string, { texto: string | null; vence: number }>();
  /**
   * el proveedor de la transcripción (`AGENTE_STT_PROVEEDOR`: elevenlabs por defecto, local o gemini) y, si el panel
   * del CRM lo fija (`voz.proveedorTranscripcion`), el suyo. ElevenLabs queda siempre como respaldo.
   */
  readonly stt: ConfiguracionStt = configuracionStt(process.env, (aviso) => this.log.warn(aviso));
  proveedorSttDelPanel: () => string | null = () => null;
  /**
   * los interruptores del negocio en el CRM («Voz y fotos»: «Escuchar notas de voz» y «Responder con
   * notas de voz»). `CasosTurno` los enlaza a la configuración publicada; sin enlazar (las pruebas), prendidos. Solo apagan:
   * lo que el entorno no enciende, el panel no lo prende.
   */
  interruptoresDelPanel: () => { transcribir: boolean; responderConVoz: boolean } = () => ({ transcribir: true, responderConVoz: true });
  transcriptores: Partial<Record<NombreProveedorStt, ProveedorTranscripcion>> = {};

  constructor(
    private readonly db: BaseDatos,
    private readonly configuracion: Configuracion,
    /** lo que el agente ya envió en la conversación (para no repetirlo en audio). Sin él, no se mira. */
    @Optional() private readonly historial?: Historial,
    /** los audios aprobados de las asesoras. Sin ella, o apagada, solo la voz sintética. */
    @Optional() private readonly biblioteca?: BibliotecaAudios,
  ) {}

  /** Al arrancar, el log dice si la voz está encendida y, si se pidió y no se pudo, por qué (sin valores). */
  onModuleInit(): void {
    const v = this.configuracion.voz;
    if (!v) return;
    // (E26): el log dice si la transcripción está encendida (AGENTE_VOZ_TRANSCRIPCION) o no.
    const stt = this.escucha ? `STT ${v.modeloStt}` : 'STT apagada (AGENTE_VOZ_TRANSCRIPCION)';
    if (v.modo === 'produccion') this.log.log(`Notas de voz encendidas (una de cada ${v.cadaRespuestas} respuestas; TTS ${v.modeloTts}, ${stt}, topes ${v.caracteresDia} caracteres y ${v.minutosDia} min al día).`);
    else if (v.motivoApagado !== 'AGENTE_VOZ=apagado') this.log.warn(`AGENTE_VOZ=produccion pero ${v.motivoApagado}: notas de voz apagadas, solo texto.`);
    if (v.modo !== 'produccion' && v.transcripcion) this.log.warn('AGENTE_VOZ_TRANSCRIPCION=encendido, pero la voz está apagada: STT apagada.');
    // la regla de los 280 caracteres ya no existe; la variable se ignora (se puede quitar del.env).
    if (v.umbralObsoleto) this.log.warn('AGENTE_VOZ_UMBRAL_CARACTERES ya no se usa: la voz va en una de cada AGENTE_VOZ_CADA respuestas.');
  }

  /** Encendida: `AGENTE_VOZ=produccion` con clave y voz. */
  get activa(): boolean {
    return this.configuracion.voz?.modo === 'produccion';
  }

  /**
   * (E26, responsable del CRM: «Apagar la transcripción»): transcribe las notas de voz de la
   * cliente solo con la voz encendida Y `AGENTE_VOZ_TRANSCRIPCION=encendido`. Por defecto no: el audio
   * del cliente no va a ElevenLabs hasta la fila de la lista y el aviso.
   */
  get escucha(): boolean {
    // y el interruptor «Escuchar notas de voz» del CRM prendido.
    return this.activa && this.configuracion.voz?.transcripcion === true && this.interruptoresDelPanel().transcribir;
  }

  /**
   * ¿responde con notas de voz? La voz encendida en el entorno (`activa`) Y el interruptor «Responder con notas de
   * voz» del CRM prendido. Apagado, ninguna voz generada ni audio de la biblioteca: solo texto.
   */
  get habla(): boolean {
    return this.activa && this.interruptoresDelPanel().responderConVoz;
  }

  /** una nota de voz cada `cada` respuestas del agente en la conversación (`AGENTE_VOZ_CADA`). */
  get cada(): number {
    return this.configuracion.voz?.cadaRespuestas ?? VOZ_CADA_POR_DEFECTO;
  }

  /**
   * el audio que acompaña a la respuesta de este turno, o `null` (solo texto). Lo
   * llama `CasosTurno.ejecutar` (por `notaDeVozDelTurno`) antes de enviar, en lugar de `sintetizar`:
   * 0. anota en el turno la huella de lo que explica la respuesta (`explica:…`), lleve audio o no:
   *     las respuestas del MOTOR no entran en el historial del modelo y, sin esto, no se veían repetidas.
   *  1. Si la respuesta repite lo que ya se explicó en la conversación (huellas `explica:` de los turnos enviados,
   *     `repiteExplicacion`) o un texto del historial del modelo (`repiteTexto`: los últimos turnos que recuerda,
   *     24 h, leído con plazo), ningún audio.
   *  2. Biblioteca encendida: si la respuesta explica un tema con audio aprobado (`temaDeBiblioteca`), sale ESE
   *     audio, como mucho una vez por tema y conversación (flag `audio_biblioteca:<tema>` en el turno, puesto
   *     antes de enviar y bajo un candado por conversación: dos turnos a la vez no lo mandan dos veces). Nunca
   *     con lo que no lleva voz (`audioPermitido`), con la autorización de datos rechazada ni a una menor.
   *     Ese turno no lleva además la voz sintética: un audio por turno.
   *  3. Si no, la voz sintética de `voz` (lo que decidió `razonDeVoz`), salvo que una de las `cada − 1`
   *     respuestas anteriores ya llevara audio (la cuenta de AGENTE_VOZ_CADA es el tope, también tras uno de
   *     la biblioteca).
   * Voz y biblioteca apagadas: `null` sin tocar nada (como hoy). Nunca lanza.
   */
  async notaDelTurno(d: DatosNotaDelTurno): Promise<Buffer | null> {
    // con «Responder con notas de voz» apagado en el CRM, tampoco los audios de la biblioteca.
    const biblioteca = this.biblioteca?.encendida && this.interruptoresDelPanel().responderConVoz ? this.biblioteca : null;
    if (!d.respuesta || (!this.habla && !biblioteca)) return null;
    try {
      await this.anotarExplicacion(d.turnoId, d.respuesta);
      if (!d.voz && !biblioteca) return null;
      const vistas = await this.explicacionesEnviadas(d.conversacionId, d.turnoId);
      const anteriores = await this.textosDelHistorial(d.conversacionId);
      if (repiteExplicacion(d.respuesta, vistas) || repiteTexto(d.respuesta, anteriores)) {
        this.log.log(`Sin audio en la conversación ${d.conversacionId}: la respuesta repite un texto ya enviado.`);
        await this.anotar(d.turnoId, FLAG_VOZ_REPITE);
        return null;
      }
      // D-A1 (EVAL-REV): la biblioteca tampoco manda audio si el cliente escribió (solo si mandó una nota
      // de voz o pidió un audio), como la voz sintética (razonDeVoz).
      const tema = biblioteca && audioPermitido(d) && (d.forzar === true || d.flags.includes(FLAG_NOTA_DE_VOZ) || d.flags.includes(FLAG_VOZ_AZAR)) ? temaDeBiblioteca(d.respuesta) : null;
      if (biblioteca && tema && biblioteca.tiene(tema)) {
        const audio = await this.audioDeBiblioteca(biblioteca, d, tema);
        if (audio) {
          AUDIOS_DE_BIBLIOTECA.add(audio);
          return audio;
        }
      }
      if (!d.voz) return null;
      if (!d.forzar && (await this.audioReciente(d.conversacionId, d.turnoId))) {
        this.log.log(`Sin voz sintética en la conversación ${d.conversacionId}: una de las ${this.cada - 1} respuestas anteriores ya llevó audio (AGENTE_VOZ_CADA=${this.cada}).`);
        await this.anotar(d.turnoId, FLAG_VOZ_TOPE);
        return null;
      }
    } catch (error) {
      // Fallo abierto como el resto de la voz: si la base falla, ningún audio de la biblioteca; la voz sintética, como hoy.
      this.log.warn(`No se pudo decidir el audio del turno ${d.turnoId}: ${String((error as Error)?.message ?? error).slice(0, 160)}`);
      if (!d.voz) return null;
    }
    return d.voz ? this.sintetizar(d.voz) : null;
  }

  /** la huella de lo que explica la respuesta, en el turno (una vez: un reintento no la duplica). */
  private async anotarExplicacion(turnoId: string, respuesta: string): Promise<void> {
    const flag = flagDeExplicacion(respuesta);
    if (!flag) return;
    await this.db
      .query(`UPDATE turnos SET flags = flags || $2::jsonb WHERE id = $1 AND NOT flags ? $3`, [turnoId, JSON.stringify([flag]), flag])
      .catch((error) => this.log.warn(`No se pudo anotar la huella de la respuesta en el turno ${turnoId}: ${String(error).slice(0, 160)}`));
  }

  /** las huellas `explica:` de los turnos de la conversación cuya respuesta salió. */
  private async explicacionesEnviadas(conversacionId: string, turnoId: string): Promise<Set<string>> {
    const filas = await this.db.query<{ flags: string[] | null }>(
      `SELECT flags FROM turnos
        WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND estado IN ('enviado', 'escalado') AND respuesta_chatwoot_id IS NOT NULL
          AND flags::text LIKE $3`,
      [conversacionId, turnoId, `%${PREFIJO_EXPLICA}%`],
    );
    return huellasDeFlags(filas.rows.flatMap((f) => f.flags ?? []));
  }

  /** Lo que el agente (o una asesora) escribió en el historial del modelo; con plazo: si Redis tarda, nada. */
  private async textosDelHistorial(conversacionId: string): Promise<string[]> {
    if (!this.historial) return [];
    let reloj: ReturnType<typeof setTimeout> | undefined;
    const vencido = new Promise<null>((ok) => {
      reloj = setTimeout(() => ok(null), this.plazoHistorialMs);
    });
    try {
      const entradas = await Promise.race([this.historial.leer(conversacionId), vencido]);
      return entradas?.filter((e) => e.rol === 'assistant').map((e) => e.texto) ?? [];
    } finally {
      clearTimeout(reloj);
    }
  }

  /** el audio aprobado de `tema` si esta conversación aún no lo recibió y se puede reservar. */
  private async audioDeBiblioteca(biblioteca: BibliotecaAudios, d: DatosNotaDelTurno, tema: TemaBiblioteca): Promise<Buffer | null> {
    const flag = `${PREFIJO_AUDIO_BIBLIOTECA}${tema}`;
    const estado = (
      await this.db.query<{ consentimiento: string; enviado: boolean }>(
        `SELECT c.consentimiento,
                EXISTS (SELECT 1 FROM turnos t WHERE t.chatwoot_conversacion_id = c.chatwoot_conversacion_id AND t.flags ? $2) AS enviado
           FROM conversaciones c WHERE c.chatwoot_conversacion_id = $1`,
        [d.conversacionId, flag],
      )
    ).rows[0];
    if (!estado || estado.enviado || estado.consentimiento === 'rechazado') return null;
    const audio = await biblioteca.audio(tema);
    if (!audio) return null;
    // Reserva: candado por conversación, se vuelve a mirar y se marca el turno en la misma transacción.
    const reservado = await this.db.transaccion(async (cliente) => {
      await cliente.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`${PREFIJO_AUDIO_BIBLIOTECA}${d.conversacionId}`]);
      const r = await cliente.query(
        `UPDATE turnos SET flags = flags || $2::jsonb WHERE id = $1
           AND NOT EXISTS (SELECT 1 FROM turnos o WHERE o.chatwoot_conversacion_id = $3 AND o.flags ? $4)`,
        [d.turnoId, JSON.stringify([flag]), d.conversacionId, flag],
      );
      return (r.rowCount ?? 0) === 1;
    });
    if (!reservado) return null;
    this.log.log(`Audio aprobado de la biblioteca («${tema}», ${audio.length} bytes) para la conversación ${d.conversacionId}, en lugar de la voz sintética.`);
    return audio;
  }

  /** ¿llevó audio alguna de las `cada − 1` respuestas anteriores de la conversación? */
  private async audioReciente(conversacionId: string, turnoId: string): Promise<boolean> {
    const atras = this.cada - 1;
    if (atras < 1) return false;
    const filas = await this.db.query<{ flags: string[] | null }>(
      `SELECT flags FROM turnos
        WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND estado IN ('enviado', 'escalado') AND respuesta_chatwoot_id IS NOT NULL
        ORDER BY recibido_en DESC, chatwoot_mensaje_id DESC LIMIT $3`,
      [conversacionId, turnoId, atras],
    );
    return filas.rows.some((f) => (f.flags ?? []).includes(PASO_VOZ_ENVIADA_TURNO));
  }

  /** Un flag más en el turno, para la traza. Nunca lanza. */
  private async anotar(turnoId: string, flag: string): Promise<void> {
    await this.db
      .query(`UPDATE turnos SET flags = flags || $2::jsonb WHERE id = $1`, [turnoId, JSON.stringify([flag])])
      .catch((error) => this.log.warn(`No se pudo anotar ${flag} en el turno ${turnoId}: ${String(error).slice(0, 160)}`));
  }

  /**
   * Nota de voz OGG/Opus mono con `texto` (ya sin datos personales:
   * `textoParaVoz`). `null` si está apagada, si el texto es demasiado largo,
   * si se pasa del tope diario, si ElevenLabs falla o tarda, o si el audio no
   * es (ni se puede convertir en) OGG/Opus mono.
   */
  async sintetizar(texto: string): Promise<Buffer | null> {
    const v = this.configuracion.voz;
    // `habla` (y no solo `activa`): con el interruptor del CRM apagado, nada sale hacia la voz generada.
    if (!this.habla || !v?.clave || !v.vozId) return null;
    const limpio = texto.trim();
    if (!limpio) return null;
    if (limpio.length > VOZ_MAX_CARACTERES || limpio.length > v.caracteresDia) {
      this.log.warn(`TTS omitido: respuesta de ${limpio.length} caracteres (máximo ${Math.min(VOZ_MAX_CARACTERES, v.caracteresDia)}).`);
      return null;
    }
    const dia = await this.reservar('tts', limpio.length, v.caracteresDia);
    if (!dia) {
      this.log.warn(`TTS omitido: tope diario de ${v.caracteresDia} caracteres alcanzado.`);
      return null;
    }
    const inicio = Date.now();
    try {
      const respuesta = await fetch(`${v.url}/v1/text-to-speech/${encodeURIComponent(v.vozId)}?output_format=opus_48000_64`, {
        method: 'POST',
        headers: { 'xi-api-key': v.clave, 'Content-Type': 'application/json', Accept: 'audio/ogg, audio/opus, */*' },
        body: JSON.stringify({
          text: limpio,
          model_id: v.modeloTts,
          ...(aceptaIdioma(v.modeloTts) ? { language_code: 'es' } : {}),
          voice_settings: { stability: 0.5, similarity_boost: 0.75 },
        }),
        signal: AbortSignal.timeout(this.plazoTtsMs),
      });
      if (!respuesta.ok) {
        await this.devolver('tts', dia, limpio.length);
        this.log.warn(`TTS rechazado por ElevenLabs (HTTP ${respuesta.status}): solo texto.`);
        return null;
      }
      const audio = Buffer.from(await respuesta.arrayBuffer());
      if (audio.length === 0 || audio.length > VOZ_MAX_BYTES) {
        this.log.warn(`TTS con ${audio.length} bytes: solo texto.`);
        return null;
      }
      const final = esOggOpusMono(audio) ? audio : await this.convertir(audio, Math.max(1_000, this.plazoTtsMs - (Date.now() - inicio)));
      if (!final) return null;
      this.log.log(`TTS: ${limpio.length} caracteres, ${final.length} bytes, ${Date.now() - inicio} ms.`);
      return final;
    } catch (error) {
      this.log.warn(`TTS sin respuesta de ElevenLabs en ${Date.now() - inicio} ms (${String((error as Error)?.name ?? error).slice(0, 40)}): solo texto.`);
      return null;
    }
  }

  /**
   * La transcripción de la nota de voz del mensaje `mensajeId`, con el audio
   * que da `obtener` (de Chatwoot). Recordada 10 minutos en memoria (también
   * el fallo). `null` si está apagada, si el audio no se pudo bajar, si es muy
   * largo, si se pasa del tope diario, o si ElevenLabs falla o tarda.
   * (E26): sin `escucha` (STT apagada), `null` ANTES de `obtener`: ni se baja el audio.
   */
  async transcripcionDe(mensajeId: string, obtener: () => Promise<{ datos: Uint8Array; tipo: string | null } | null>): Promise<string | null> {
    if (!this.escucha) return null;
    const ahora = Date.now();
    for (const [id, r] of this.recordadas) if (r.vence <= ahora) this.recordadas.delete(id);
    const recordada = this.recordadas.get(mensajeId);
    if (recordada) return recordada.texto;
    let texto: string | null = null;
    try {
      const audio = await obtener();
      if (audio) {
        const delPanel = this.proveedorSttDelPanel();
        const principal = ((PROVEEDORES_STT as readonly string[]).includes(delPanel ?? '') ? delPanel : this.stt.proveedor) as NombreProveedorStt;
        const r = await transcribirConRespaldo(cadenaStt(principal, { ...this.transcriptoresPorDefecto(), ...this.transcriptores }), audio.datos, audio.tipo);
        texto = r.texto;
        if (r.texto && r.proveedor !== principal) this.log.warn(`STT con el respaldo (${r.proveedor}): ${principal} no dio texto.`);
      }
    } catch (error) {
      this.log.warn(`No se pudo bajar la nota de voz del mensaje ${mensajeId}: ${String(error).slice(0, 160)}`);
    }
    if (this.recordadas.size >= RECUERDO_MAX) this.recordadas.delete(this.recordadas.keys().next().value as string);
    this.recordadas.set(mensajeId, { texto, vence: ahora + RECUERDO_MS });
    return texto;
  }

  /** los proveedores de transcripción de este proceso (ElevenLabs = el de siempre, `transcribir`). */
  private transcriptoresPorDefecto(): Partial<Record<NombreProveedorStt, ProveedorTranscripcion>> {
    const llm = this.configuracion.llm;
    return {
      elevenlabs: { nombre: 'elevenlabs', transcribir: (a, t) => this.transcribir(a, t) },
      local: new TranscripcionLocal(this.stt),
      gemini: new TranscripcionGemini({ url: llm?.url ?? null, clave: llm?.clave ?? null }, this.stt),
    };
  }

  /** Voz a texto (ElevenLabs STT). Nunca lanza. (E26): sin `escucha`, `null` sin llamar a nadie. */
  async transcribir(audio: Uint8Array, tipo: string | null): Promise<string | null> {
    const v = this.configuracion.voz;
    if (!this.escucha || !v?.clave) return null;
    const segundos = segundosEstimados(audio);
    if (segundos > STT_MAX_SEGUNDOS || audio.byteLength > VOZ_MAX_BYTES) {
      this.log.warn(`STT omitido: nota de voz de ~${segundos} s y ${audio.byteLength} bytes (máximo ${STT_MAX_SEGUNDOS} s).`);
      return null;
    }
    const dia = await this.reservar('stt', segundos, v.minutosDia * 60);
    if (!dia) {
      this.log.warn(`STT omitido: tope diario de ${v.minutosDia} minutos alcanzado.`);
      return null;
    }
    const inicio = Date.now();
    try {
      const tipoAudio = (tipo ?? '').split(';')[0]?.trim() || 'audio/ogg';
      const formulario = new FormData();
      formulario.append('file', new Blob([new Uint8Array(audio)], { type: tipoAudio }), `nota.${extension(tipoAudio)}`);
      formulario.append('model_id', v.modeloStt);
      formulario.append('language_code', 'es');
      formulario.append('tag_audio_events', 'false');
      const respuesta = await fetch(`${v.url}/v1/speech-to-text`, {
        method: 'POST',
        headers: { 'xi-api-key': v.clave, Accept: 'application/json' },
        body: formulario,
        signal: AbortSignal.timeout(this.plazoSttMs),
      });
      if (!respuesta.ok) {
        await this.devolver('stt', dia, segundos);
        this.log.warn(`STT rechazado por ElevenLabs (HTTP ${respuesta.status}): el audio se trata como hoy.`);
        return null;
      }
      const cuerpo = (await respuesta.json().catch(() => ({}))) as { text?: unknown; audio_duration_secs?: unknown };
      const texto = typeof cuerpo.text === 'string' ? cuerpo.text.replace(/\s+/g, ' ').trim().slice(0, STT_MAX_CARACTERES) : '';
      const real = typeof cuerpo.audio_duration_secs === 'number' && Number.isFinite(cuerpo.audio_duration_secs) ? Math.max(1, Math.ceil(cuerpo.audio_duration_secs)) : null;
      if (real !== null && real !== segundos) await this.ajustar(dia, real - segundos);
      this.log.log(`STT: ${real ?? segundos} s de audio, ${texto.length} caracteres, ${Date.now() - inicio} ms.`);
      return texto || null;
    } catch (error) {
      this.log.warn(`STT sin respuesta de ElevenLabs en ${Date.now() - inicio} ms (${String((error as Error)?.name ?? error).slice(0, 40)}): el audio se trata como hoy.`);
      return null;
    }
  }

  /**
   * Aparta del tope diario, o nada si no cabe: comprobar y apartar en una sola
   * sentencia (dos turnos a la vez no pasan juntos por el último hueco).
   * Devuelve el día apartado o `null`. Si la base falla, `null` (solo texto).
   */
  private async reservar(recurso: 'tts' | 'stt', cantidad: number, tope: number): Promise<string | null> {
    const [peticiones, total] = recurso === 'tts' ? ['tts_peticiones', 'tts_caracteres'] : ['stt_peticiones', 'stt_segundos'];
    try {
      const fila = await this.db.query<{ dia: string }>(
        `INSERT INTO consumo_voz (dia, ${peticiones}, ${total}) SELECT ${HOY}, 1, $1::integer WHERE $1::integer <= $2::integer
         ON CONFLICT (dia) DO UPDATE SET ${peticiones} = consumo_voz.${peticiones} + 1, ${total} = consumo_voz.${total} + $1::integer
           WHERE consumo_voz.${total} + $1::integer <= $2::integer
         RETURNING dia::text AS dia`,
        [cantidad, tope],
      );
      return fila.rows[0]?.dia ?? null;
    } catch (error) {
      this.log.warn(`No se pudo anotar el consumo de voz (${recurso}): ${String(error).slice(0, 160)}`);
      return null;
    }
  }

  /** ElevenLabs rechazó la petición (no la cobra): se devuelve lo apartado. */
  private async devolver(recurso: 'tts' | 'stt', dia: string, cantidad: number): Promise<void> {
    const total = recurso === 'tts' ? 'tts_caracteres' : 'stt_segundos';
    await this.db
      .query(`UPDATE consumo_voz SET ${total} = greatest(${total} - $2::integer, 0) WHERE dia = $1::date`, [dia, cantidad])
      .catch((error) => this.log.warn(`No se pudo devolver el consumo de voz: ${String(error).slice(0, 160)}`));
  }

  /** STT: la duración que midió ElevenLabs sustituye a la estimada. */
  private async ajustar(dia: string, diferencia: number): Promise<void> {
    await this.db
      .query(`UPDATE consumo_voz SET stt_segundos = greatest(stt_segundos + $2::integer, 0) WHERE dia = $1::date`, [dia, diferencia])
      .catch((error) => this.log.warn(`No se pudo ajustar el consumo de voz: ${String(error).slice(0, 160)}`));
  }

  /** El audio no llegó como OGG/Opus mono: se convierte con ffmpeg (mono, 48 kHz). Si no se puede, `null`. */
  private async convertir(audio: Buffer, plazoMs: number): Promise<Buffer | null> {
    const convertido = await aOggOpusMono(audio, plazoMs, this.ffmpeg).catch((error: unknown) => {
      this.log.warn(`No se pudo convertir el audio de ElevenLabs a OGG/Opus: ${String(error).slice(0, 160)}`);
      return null;
    });
    if (convertido && esOggOpusMono(convertido)) return convertido;
    if (convertido) this.log.warn('ffmpeg no devolvió un OGG/Opus mono: solo texto.');
    return null;
  }
}

/** OGG/Opus mono 48 kHz con ffmpeg, por tuberías (sin archivos). Lanza si ffmpeg falta, falla o tarda. */
export function aOggOpusMono(audio: Uint8Array, plazoMs: number, binario = 'ffmpeg'): Promise<Buffer> {
  return new Promise((resolver, rechazar) => {
    const proceso = spawn(binario, ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vn', '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '64k', '-f', 'ogg', 'pipe:1'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const partes: Buffer[] = [];
    let total = 0;
    const reloj = setTimeout(() => {
      proceso.kill('SIGKILL');
      rechazar(new Error(`ffmpeg pasó de ${plazoMs} ms`));
    }, plazoMs);
    proceso.stdout.on('data', (d: Buffer) => {
      total += d.length;
      if (total > VOZ_MAX_BYTES) proceso.kill('SIGKILL');
      else partes.push(d);
    });
    proceso.stderr.resume();
    proceso.on('error', (error) => {
      clearTimeout(reloj);
      rechazar(error);
    });
    proceso.on('close', (codigo) => {
      clearTimeout(reloj);
      if (codigo === 0 && total <= VOZ_MAX_BYTES) resolver(Buffer.concat(partes));
      else rechazar(new Error(`ffmpeg terminó con ${codigo ?? 'señal'}`));
    });
    proceso.stdin.on('error', () => undefined);
    proceso.stdin.end(Buffer.from(audio));
  });
}

function extension(tipo: string): string {
  if (/ogg|opus/.test(tipo)) return 'ogg';
  if (/mpeg|mp3/.test(tipo)) return 'mp3';
  if (/mp4|m4a|aac/.test(tipo)) return 'm4a';
  if (/wav/.test(tipo)) return 'wav';
  if (/amr/.test(tipo)) return 'amr';
  return 'ogg';
}
