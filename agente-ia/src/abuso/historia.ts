import { createHash } from 'node:crypto';
import type { ConfiguracionAbuso } from './configuracion';
import { FLAG_AVISO_EXCESO, FLAG_PAUSA, HISTORIA_VACIA, PREFIJO_SENAL, type HistoriaAbuso, type MotivoAbuso } from './veredicto';

/**
 * T2 (fase T): de dónde sale la historia de la protección contra el abuso.
 *  · la CONVERSACIÓN, de la tabla `turnos` (persistente y la misma para todos los procesos): mensajes en la ventana,
 *    llamadas al modelo en 24 h (`llamadas_modelo`), intentos y pausa por las marcas `abuso:…` de sus turnos, y la
 *    repetición exacta por la huella del antispam (`huella:…`);
 *  · el CONTACTO (todas sus conversaciones), de la memoria del proceso, con la clave seudónima del contacto (un hash: ni
 *    el teléfono ni el id de Chatwoot). Se pierde al reiniciar; la de la conversación, no.
 */

/** Un turno de la conversación, como lo lee `casos-turno.ts` (minutos desde que llegó, sus llamadas y sus marcas). */
export interface TurnoParaAbuso {
  haceMin: number;
  llamadas: number;
  flags: readonly string[];
}

/** La historia de la conversación desde sus turnos de las últimas 24 h. `huellaTexto`: la marca del antispam del mensaje. Pura. */
export function historiaDeTurnos(turnos: readonly TurnoParaAbuso[], cfg: ConfiguracionAbuso, ahora: number, huellaTexto: string | null = null): HistoriaAbuso {
  const enVentana = turnos.filter((t) => t.haceMin <= cfg.ventanaMin);
  const pausa = turnos.filter((t) => t.flags.includes(FLAG_PAUSA) && t.haceMin < cfg.pausaMin).sort((a, b) => a.haceMin - b.haceMin)[0];
  return {
    ...HISTORIA_VACIA,
    mensajesConversacion: enVentana.length,
    llamadasConversacionDia: turnos.filter((t) => t.haceMin <= 24 * 60).reduce((suma, t) => suma + (Number.isFinite(t.llamadas) ? t.llamadas : 0), 0),
    intentos: turnos.filter((t) => t.haceMin <= cfg.ventanaIntentosMin && t.flags.some((f) => f.startsWith(PREFIJO_SENAL))).length,
    repeticiones: huellaTexto ? enVentana.filter((t) => t.flags.includes(huellaTexto)).length : 0,
    pausaHasta: pausa ? ahora + (cfg.pausaMin - pausa.haceMin) * 60_000 : null,
    avisoExceso: enVentana.some((t) => t.flags.includes(FLAG_AVISO_EXCESO)),
  };
}

/** La clave seudónima del contacto: el id de Chatwoot, el teléfono o, sin ellos, la conversación; siempre un hash. Pura. */
export function claveContacto(p: { contactoId?: string | null; telefono?: string | null; conversacionId: string }): string {
  const telefono = (p.telefono ?? '').replace(/\D+/g, '');
  const base = p.contactoId ? `c:${p.contactoId}` : telefono ? `t:${telefono}` : `v:${p.conversacionId}`;
  return createHash('sha256').update(`abuso|${base}`).digest('hex').slice(0, 16);
}

/** Lo que se recuerda de un mensaje del contacto (sin texto). */
interface Evento {
  t: number;
  /** Un mensaje (0: solo llamadas al modelo). */
  mensaje: boolean;
  esqueleto?: string | null;
  senal?: MotivoAbuso | null;
  pausa?: boolean;
  aviso?: boolean;
  llamadas?: number;
}

const DIA_MS = 24 * 60 * 60_000;

/**
 * La memoria por contacto: eventos de las últimas 24 h, como mucho `maxEventos` por contacto y `maxContactos` contactos
 * (se olvida el que lleva más tiempo sin escribir). Solo claves seudónimas, motivos y huellas cortas.
 */
export class MemoriaContactos {
  private readonly porClave = new Map<string, Evento[]>();

  constructor(
    private readonly maxContactos = 20_000,
    private readonly maxEventos = 1_000,
  ) {}

  private eventos(clave: string, ahora: number): Evento[] {
    const lista = (this.porClave.get(clave) ?? []).filter((e) => ahora - e.t < DIA_MS);
    if (lista.length) this.porClave.set(clave, lista);
    else this.porClave.delete(clave);
    return lista;
  }

  private guardar(clave: string, evento: Evento, ahora: number): void {
    const lista = [...this.eventos(clave, ahora), evento].slice(-this.maxEventos);
    // Al final del orden de inserción: el primero del mapa es el que lleva más tiempo sin escribir.
    this.porClave.delete(clave);
    this.porClave.set(clave, lista);
    while (this.porClave.size > this.maxContactos) {
      const primera = this.porClave.keys().next().value;
      if (primera === undefined) break;
      this.porClave.delete(primera);
    }
  }

  /** La historia del contacto, sin el mensaje actual. */
  historia(clave: string, cfg: ConfiguracionAbuso, ahora: number, esqueleto: string | null): HistoriaAbuso {
    const lista = this.eventos(clave, ahora);
    const hace = (e: Evento) => (ahora - e.t) / 60_000;
    const enVentana = lista.filter((e) => e.mensaje && hace(e) <= cfg.ventanaMin);
    const pausa = lista.filter((e) => e.pausa && hace(e) < cfg.pausaMin).sort((a, b) => b.t - a.t)[0];
    return {
      ...HISTORIA_VACIA,
      mensajesContacto: enVentana.length,
      llamadasContactoDia: lista.reduce((suma, e) => suma + (e.llamadas ?? 0), 0),
      intentos: lista.filter((e) => e.senal && hace(e) <= cfg.ventanaIntentosMin).length,
      repeticiones: esqueleto ? enVentana.filter((e) => e.esqueleto === esqueleto).length : 0,
      pausaHasta: pausa ? pausa.t + cfg.pausaMin * 60_000 : null,
      avisoExceso: enVentana.some((e) => e.aviso),
    };
  }

  /** Anota un mensaje del contacto con lo que se decidió. */
  anotarMensaje(clave: string, ahora: number, datos: { esqueleto: string | null; senal: MotivoAbuso | null; pausa: boolean; aviso: boolean }): void {
    this.guardar(clave, { t: ahora, mensaje: true, ...datos }, ahora);
  }

  /** Anota las llamadas al modelo de un turno del contacto. */
  anotarLlamadas(clave: string, ahora: number, llamadas: number): void {
    if (!(llamadas > 0)) return;
    this.guardar(clave, { t: ahora, mensaje: false, llamadas }, ahora);
  }

  /** Cuántos contactos recuerda (para pruebas y diagnóstico). */
  get tamano(): number {
    return this.porClave.size;
  }
}
