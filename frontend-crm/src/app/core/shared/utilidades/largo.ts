import { Validators, type ValidatorFn } from '@angular/forms';

/**
 * Los validadores de largo de un texto a partir de un tope de los contratos (`LIMITES_CLIENTE`, `LIMITES_LEAD`): el
 * mínimo (si lo hay; un campo vacío no lo incumple) y el máximo. El campo lleva además `maxlength` con el mismo tope.
 */
export function largo(limite: { readonly min: number; readonly max: number }): ValidatorFn[] {
  return [...(limite.min > 0 ? [Validators.minLength(limite.min)] : []), Validators.maxLength(limite.max)];
}
