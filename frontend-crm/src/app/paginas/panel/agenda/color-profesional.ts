/**
 * La paleta de profesionales del contrato (la que valida el backend) es la del
 * producto base. Se guarda igual, pero en pantalla cada código se pinta con un
 * tono de la paleta del panel (azul, teal, morado, ámbar, verde, rosa), en su
 * versión honda para que se lea también como texto sobre blanco.
 */
const VISIBLE: Record<string, string> = {
  '#2C4B86': '#2F6FD6',
  '#3B82C4': '#2A8C99',
  '#5D7597': '#7A4FD0',
  '#B7791F': '#B97A1E',
  '#1E40AF': '#2F8F5E',
  '#9A5B13': '#C2541F',
  '#475569': '#5B5F6E',
  '#6B7F99': '#D04A6B',
};

export function colorVisibleProfesional<T extends string | null | undefined>(color: T): T {
  if (!color) return color;
  return (VISIBLE[color.toUpperCase()] ?? color) as T;
}
