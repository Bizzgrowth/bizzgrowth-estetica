/**
 * Contraseña temporal de un usuario nuevo: la genera el CRM, no quien crea la
 * cuenta. Aleatoria (`crypto.getRandomValues`), de 16 caracteres, con
 * mayúsculas, minúsculas, números y un símbolo, y sin letras que se confunden
 * al dictarla (0/O, 1/l/I). Supera el mínimo de 12 que exige el contrato.
 */
const MAYUSCULAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const MINUSCULAS = 'abcdefghjkmnpqrstuvwxyz';
const NUMEROS = '23456789';
const SIMBOLOS = '#$%&*+-=?@';
const TODOS = MAYUSCULAS + MINUSCULAS + NUMEROS + SIMBOLOS;

/** Entero uniforme en [0, tope) sin sesgo de módulo. */
function azar(tope: number): number {
  const limite = Math.floor(0x1_0000_0000 / tope) * tope;
  const buffer = new Uint32Array(1);
  do {
    crypto.getRandomValues(buffer);
  } while (buffer[0] >= limite);
  return buffer[0] % tope;
}

function de(alfabeto: string): string {
  return alfabeto[azar(alfabeto.length)];
}

export function generarContrasenaTemporal(largo = 16): string {
  const letras = [de(MAYUSCULAS), de(MINUSCULAS), de(NUMEROS), de(SIMBOLOS)];
  while (letras.length < largo) letras.push(de(TODOS));
  // Baraja (Fisher-Yates) para que las cuatro garantizadas no queden siempre al inicio.
  for (let i = letras.length - 1; i > 0; i--) {
    const j = azar(i + 1);
    [letras[i], letras[j]] = [letras[j], letras[i]];
  }
  return letras.join('');
}
