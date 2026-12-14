/**
 * Aura: la paleta de profesionales del contrato (la que valida el backend) es la
 * del producto base, en azules. Se guarda igual, pero en pantalla cada código se
 * pinta con su par de la paleta de la clínica: malva, champaña, ciruela y oro.
 */
const VISIBLE: Record<string, string> = {
  '#2C4B86': '#B0577A',
  '#3B82C4': '#C9A46A',
  '#5D7597': '#7A3E58',
  '#B7791F': '#A8854C',
  '#1E40AF': '#93405F',
  '#9A5B13': '#8C6A32',
  '#475569': '#3B1F2B',
  '#6B7F99': '#D08BA5',
};

export function colorVisibleProfesional<T extends string | null | undefined>(color: T): T {
  if (!color) return color;
  return (VISIBLE[color.toUpperCase()] ?? color) as T;
}
