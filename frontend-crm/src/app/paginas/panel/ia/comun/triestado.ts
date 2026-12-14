/**
 * Sí, no o «por defecto». Un interruptor de dos
 * posiciones no deja volver al valor por defecto; por eso estos campos van
 * como una lista de tres opciones.
 */
export type Triestado = '' | 'si' | 'no';

export function aTri(valor: boolean | null | undefined): Triestado {
  return valor === true ? 'si' : valor === false ? 'no' : '';
}

export function deTri(valor: string): boolean | null {
  return valor === 'si' ? true : valor === 'no' ? false : null;
}

export function siNo(valor: boolean | null | undefined): string {
  return valor === true ? 'Sí' : valor === false ? 'No' : '—';
}
