import { ESTADOS_CITA_QUE_NO_OCUPAN, type EstadoCita } from '../comun/contratos';

/**
 * `ESTADOS_CITA_QUE_NO_OCUPAN` como lista SQL, para `estado NOT IN …` en las
 * consultas que miran la agenda ocupada. Sale de la constante, no de la
 * petición.
 */
export const SQL_ESTADOS_CITA_QUE_NO_OCUPAN = `(${ESTADOS_CITA_QUE_NO_OCUPAN.map(estado => `'${estado}'`).join(', ')})`;

/**
 * Máquina de estados de una cita.
 *
 * Hay dos clases de transición y conviene no confundirlas:
 *
 *  · **Avance**: la cita progresa como se esperaba (se confirma, el cliente
 *    asiste). Lo hace quien atiende, en el momento.
 *
 *  · **Corrección**: alguien se equivocó al marcar. Recepción marca «asistió»
 *    en la fila de al lado, o cancela la cita que no era. Esto pasa a diario y
 *    hasta ahora no tenía arreglo: `asistio`, `cancelada` y `liberada` eran
 *    callejones sin salida, así que un clic equivocado quedaba fijado para
 *    siempre en el historial del cliente y en los indicadores de dirección.
 *
 * Las correcciones se permiten, pero no se esconden: `casos-agenda` las
 * registra en auditoría como `cita_correccion` con el estado anterior y el
 * nuevo, de modo que un cambio hecho para tapar algo se ve igual que cualquier
 * otro. Un sistema que no deja corregir no evita el error: solo consigue que
 * el dato quede mal para siempre.
 */
export abstract class EstadoDeCita {
  abstract readonly nombre: EstadoCita;
  abstract puedeIrA(destino: EstadoCita): boolean;

  /**
   * Si llegar a `destino` desde aquí es deshacer una marca previa.
   *
   * Solo cambia cómo se audita y qué se le advierte a quien lo hace; el
   * permiso necesario es el mismo.
   */
  esCorreccion(_destino: EstadoCita): boolean {
    return false;
  }
}

class Propuesta extends EstadoDeCita {
  readonly nombre = 'propuesta' as const;
  puedeIrA(destino: EstadoCita): boolean {
    return destino === 'confirmada_local' || destino === 'cancelada' || destino === 'liberada';
  }
}

class ConfirmadaLocal extends EstadoDeCita {
  readonly nombre = 'confirmada_local' as const;
  puedeIrA(destino: EstadoCita): boolean {
    return (
      destino === 'asistio' ||
      destino === 'no_asistio' ||
      destino === 'cancelada' ||
      // Deshacer la confirmación: se confirmó la cita equivocada.
      destino === 'propuesta'
    );
  }
  override esCorreccion(destino: EstadoCita): boolean {
    return destino === 'propuesta';
  }
}

class Asistio extends EstadoDeCita {
  readonly nombre = 'asistio' as const;
  puedeIrA(destino: EstadoCita): boolean {
    // Marcar la asistencia en la fila equivocada es el error más común del
    // mostrador. Se vuelve a «confirmada» —el estado desde el que se llegó— o
    // se corrige directamente a «no asistió», que es el otro desenlace real.
    return destino === 'confirmada_local' || destino === 'no_asistio';
  }
  override esCorreccion(): boolean {
    return true;
  }
}

class NoAsistio extends EstadoDeCita {
  readonly nombre = 'no_asistio' as const;
  puedeIrA(destino: EstadoCita): boolean {
    // `propuesta` es reagendar, que ya existía. Las otras dos son corrección:
    // el cliente sí vino y se marcó mal.
    return destino === 'propuesta' || destino === 'confirmada_local' || destino === 'asistio';
  }
  override esCorreccion(destino: EstadoCita): boolean {
    return destino !== 'propuesta';
  }
}

class Cancelada extends EstadoDeCita {
  readonly nombre = 'cancelada' as const;
  puedeIrA(destino: EstadoCita): boolean {
    // Se cancela la cita que no era y hay que reponerla. Vuelve a «propuesta»,
    // nunca directamente a confirmada: si el hueco ya se dio a otro cliente,
    // reponerla como confirmada crearía un cruce silencioso. Desde
    // «propuesta», confirmar exige pasar por la comprobación de solapamiento.
    return destino === 'propuesta';
  }
  override esCorreccion(): boolean {
    return true;
  }
}

class Liberada extends EstadoDeCita {
  readonly nombre = 'liberada' as const;
  puedeIrA(destino: EstadoCita): boolean {
    // Mismo criterio que cancelada: el hueco se soltó y puede estar tomado.
    return destino === 'propuesta';
  }
  override esCorreccion(): boolean {
    return true;
  }
}

export class MaquinaCitas {
  private readonly estados: EstadoDeCita[] = [
    new Propuesta(),
    new ConfirmadaLocal(),
    new Asistio(),
    new NoAsistio(),
    new Cancelada(),
    new Liberada(),
  ];

  permite(actual: EstadoCita, destino: EstadoCita): boolean {
    // Quedarse en el mismo estado no es una transición: sin esto, un doble
    // clic en «asistió» pasaría el filtro y dejaría dos apuntes idénticos en
    // la auditoría.
    if (actual === destino) return false;
    return this.estado(actual)?.puedeIrA(destino) ?? false;
  }

  /** Si la transición deshace una marca anterior en vez de avanzar. */
  esCorreccion(actual: EstadoCita, destino: EstadoCita): boolean {
    return this.estado(actual)?.esCorreccion(destino) ?? false;
  }

  private estado(nombre: EstadoCita): EstadoDeCita | undefined {
    return this.estados.find((estado) => estado.nombre === nombre);
  }
}
