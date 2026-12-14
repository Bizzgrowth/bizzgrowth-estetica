import type { AbstractControl, ValidationErrors, ValidatorFn } from '@angular/forms';
import { DocumentoColombia, type TipoDocumento } from '@bizzgrowth-crm/contratos';

/**
 * El número de documento según el tipo elegido en el control hermano, con la MISMA regla del CRM
 * (`contratos/src/validar.ts`, `DocumentoColombia`): CC, CE y TI llevan de 6 a 10 dígitos; el pasaporte (PA, decisión del
 * responsable, «Sí, aceptar letras en PA») lleva letras y números, de 5 a 20. Vacío es válido (el
 * documento puede completarse después). El error lleva el mensaje del CRM: `{ documento: '…' }`.
 *
 * Quien lo use debe revalidar el número cuando cambia el tipo (`revalidarConElTipo`).
 */
export function validadorDocumento(campoTipo = 'tipoDocumento'): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const valor = String(control.value ?? '').trim();
    if (!valor) return null;
    const tipo = (control.parent?.get(campoTipo)?.value ?? null) as TipoDocumento | null;
    return DocumentoColombia.parse(valor, tipo) === null ? { documento: DocumentoColombia.mensaje(tipo) } : null;
  };
}

/** El mensaje del validador, o '' si el número es válido. */
export function mensajeDocumento(control: AbstractControl): string {
  const error = control.errors?.['documento'];
  return typeof error === 'string' ? error : '';
}
