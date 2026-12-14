/**
 * Lo que impide borrar un registro, dicho en palabras: «2 pagos y 1 orden de servicio». Recibe cada cosa con su
 * cantidad y sus dos formas (una y varias); omite las que están en cero. Devuelve `null` si no hay nada que lo impida.
 */
export function dependenciasEnPalabras(partes: ReadonlyArray<readonly [cantidad: number, una: string, varias: string]>): string | null {
  const nombradas = partes.filter(([cantidad]) => cantidad > 0).map(([cantidad, una, varias]) => `${cantidad} ${cantidad === 1 ? una : varias}`);
  if (nombradas.length === 0) return null;
  if (nombradas.length === 1) return nombradas[0]!;
  return `${nombradas.slice(0, -1).join(', ')} y ${nombradas[nombradas.length - 1]}`;
}
