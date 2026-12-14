import { NOMBRE_ORIGEN } from '../campanas/textos-campanas';

/**
 * Orígenes (`utmOrigen`) que la lista de campañas todavía no rotula. El resto
 * sale de `NOMBRE_ORIGEN` (campañas), para que un mismo origen se lea igual en
 * Leads y en Campañas. Cuando `NOMBRE_ORIGEN` los incluya, se borran de aquí.
 */
const ORIGEN_SIN_ROTULO: Readonly<Record<string, string>> = {
  facebook_ads: 'Anuncios de Facebook',
  presencial: 'En el local',
};

/** `meta_ads` → «Anuncios de Meta». Un origen que no se conoce se muestra tal cual: no se inventa un nombre. */
export function nombreOrigen(valor: string | null | undefined): string {
  if (!valor) return '—';
  return NOMBRE_ORIGEN[valor] ?? ORIGEN_SIN_ROTULO[valor] ?? valor;
}

/**
 * `promo-septiembre` → «Promo septiembre». Solo cambia guiones por espacios
 * y pone mayúscula inicial: el nombre de la campaña es el que escribió quien
 * la creó, no se traduce.
 */
export function nombreCampana(valor: string | null | undefined): string {
  if (!valor) return '';
  const texto = valor.replace(/[-_]+/g, ' ').trim();
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}
