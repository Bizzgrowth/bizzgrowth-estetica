import type { Contexto } from '../nucleo/contexto';
import { ErrorValidacion } from '../nucleo/errores-http';

export function exigirCuenta(contexto: Contexto): string {
  if (!contexto.cuentaId) {
    throw new ErrorValidacion('Elige un negocio.', [{ campo: 'cuenta', mensaje: 'Elige un negocio.' }]);
  }
  return contexto.cuentaId;
}

export function limiteDe(valor: unknown): number {
  if (valor === undefined || valor === '') return 20;
  const numero = Number(valor);
  if (!Number.isInteger(numero) || numero < 1 || numero > 50) {
    throw new ErrorValidacion('Límite inválido.', [{ campo: 'limite', mensaje: 'Entre 1 y 50.' }]);
  }
  return numero;
}
