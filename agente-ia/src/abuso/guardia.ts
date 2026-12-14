import { Logger } from '@nestjs/common';
import type { Decision } from '../turnos/decidir';
import { configuracionAbuso, type ConfiguracionAbuso } from './configuracion';
import { analizarMensaje, textoProtegido } from './detectores';
import { historiaDeTurnos, MemoriaContactos, type TurnoParaAbuso } from './historia';
import { pideFueraDeTema } from '../revisor/temas';
import { decidirAbuso, decisionProtegida, juntarHistorias, type MotivoAbuso, type VeredictoAbuso } from './veredicto';

/**
 * T2 (fase T): la protección contra el abuso de un turno. La engancha `casos-turno.ts` después de que el
 * motor decide y antes de que el modelo (o el cerebro) redacte; con su veredicto, el turno sigue, responde un texto fijo,
 * responde el motor sin el modelo o calla (`veredicto.ts`). Lo protegido (riesgo vital, urgencia, salud, pedir una
 * persona, una menor, una queja, la agenda) nunca se toca.
 *
 * Registro mínimo, sin datos personales: un contador por motivo en el proceso (`resumen()`), una línea de log por motivo
 * con ese contador (ni el texto, ni el teléfono, ni la conversación) y las marcas `abuso:…` y el motivo `abuso_…` en la
 * fila del turno, para que el equipo cuente el abuso con SQL.
 */
export class GuardiaAbuso {
  readonly config: ConfiguracionAbuso;
  /** El reloj (ms). Solo las pruebas lo cambian. */
  ahora: () => number = () => Date.now();
  private readonly contadores = new Map<string, number>();

  constructor(
    config?: ConfiguracionAbuso,
    private readonly memoria: MemoriaContactos = new MemoriaContactos(),
    private readonly log: Pick<Logger, 'warn' | 'log'> = new Logger('Abuso'),
  ) {
    this.config = config ?? configuracionAbuso(process.env, (aviso) => this.log.warn(aviso));
  }

  /**
   * El veredicto de un turno. `turnos`: los de la conversación en 24 h (sin este). `huellaTexto`: la marca del antispam de
   * este mensaje (`huella:…`), para la repetición exacta en la conversación. Anota el mensaje en la memoria del contacto.
   */
  evaluar(p: {
    texto: string;
    adjunto?: readonly string[] | null;
    contacto: string;
    /** La conversación: la repetición se mira solo dentro de ella (en otra conversación, la misma pregunta es nueva). */
    conversacion?: string;
    decision: Decision;
    turnos: readonly TurnoParaAbuso[];
    huellaTexto?: string | null;
    /**
     * Fase T (operación): la configuración efectiva de este turno (el panel del CRM sobre las `ABUSO_*`). Sin ella, la de
     * la guardia (el entorno).
     */
    config?: ConfiguracionAbuso;
    /** (agente con IA): las señales de lenguaje las clasifica el modelo; aquí solo la medición. */
    porModelo?: boolean;
  }): VeredictoAbuso {
    const cfg = p.config ?? this.config;
    if (!cfg.activo) return { accion: 'seguir', motivo: null, senal: null, texto: null, iniciaPausa: false, avisoExceso: false, marcas: [] };
    const ahora = this.ahora();
    const senales = analizarMensaje(p.texto, p.adjunto, cfg.caracteresMensaje, { porModelo: p.porModelo === true });
    const esqueletoConversacion = senales.esqueleto && p.conversacion ? `${p.conversacion}:${senales.esqueleto}` : senales.esqueleto;
    const historia = juntarHistorias(historiaDeTurnos(p.turnos, cfg, ahora, p.huellaTexto ?? null), this.memoria.historia(p.contacto, cfg, ahora, esqueletoConversacion));
    const protegido = textoProtegido(p.texto) || decisionProtegida(p.decision);
    // R9: la agenda de la IA en curso en el último turno de la conversación (los turnos vienen del más nuevo al más viejo).
    const agendaEnCurso = (p.turnos[0]?.flags ?? []).some((f) => f === 'agenda_ia:agendando' || f === 'agenda_ia:apartada' || f.startsWith('agenda_ia:ofrecida='));
    const pideOtroNegocio = !p.porModelo && /negocio|centro|consultorio|lugar|sitio/.test(pideFueraDeTema(p.texto) ?? '');
    const v = decidirAbuso(senales, historia, cfg, { protegido, ahora, agendaEnCurso, pideOtroNegocio });
    this.memoria.anotarMensaje(p.contacto, ahora, { esqueleto: esqueletoConversacion, senal: v.senal, pausa: v.iniciaPausa, aviso: v.avisoExceso });
    if (v.motivo || v.senal) this.contar(v.motivo ?? v.senal!, v.accion);
    return { ...v, intentosPrevios: historia.intentos };
  }

  /**
   * (agente con IA): el modelo clasificó este mensaje como abuso (`abuso` en su respuesta): cuenta para la pausa del
   * contacto (la de la conversación la cuentan las marcas `abuso:senal:` de sus turnos). Solo cifras y el motivo.
   */
  anotarSenal(contacto: string, senal: MotivoAbuso, config: ConfiguracionAbuso = this.config): void {
    if (!config.activo) return;
    this.memoria.anotarMensaje(contacto, this.ahora(), { esqueleto: null, senal, pausa: false, aviso: false });
    this.contar(senal, 'seguir');
  }

  /** Las llamadas al modelo de un turno ya redactado (para el tope por contacto). */
  anotarLlamadas(contacto: string, llamadas: number, config: ConfiguracionAbuso = this.config): void {
    if (config.activo) this.memoria.anotarLlamadas(contacto, this.ahora(), llamadas);
  }

  /** Cuántas veces actuó por cada motivo en este proceso (`motivo:acción` → veces). */
  resumen(): Record<string, number> {
    return Object.fromEntries(this.contadores);
  }

  private contar(motivo: MotivoAbuso, accion: VeredictoAbuso['accion']): void {
    const clave = `${motivo}:${accion}`;
    const n = (this.contadores.get(clave) ?? 0) + 1;
    this.contadores.set(clave, n);
    // Solo el motivo, la acción y el contador: nada de la persona ni de su mensaje.
    this.log.warn(`Protección contra abuso: ${motivo} → ${accion} (${n} en este proceso).`);
  }
}
