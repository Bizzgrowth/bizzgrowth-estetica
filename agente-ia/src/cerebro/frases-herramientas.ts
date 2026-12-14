/*
 * ─── Lo que el negocio escribe con sus palabras y la herramienta que lo hace ──────────────────────────────────────────
 *
 * Los textos de «Inteligencia artificial › Comportamiento» los lee y los edita el negocio: dicen «búscalo en el catálogo»,
 * «deja otra nota para el equipo» o «deja la nota de agendar», nunca el nombre de una herramienta. El modelo sí necesita
 * saber cuál usar: este archivo es el único mapeo entre esas frases y las herramientas, y el agente lo añade al poner cada
 * texto en el prompt. Si el texto ya nombra la herramienta (uno escrito así antes, o que el negocio escribió así), no se
 * repite. Puro.
 */

/** Una frase del negocio y lo que el código le añade para el modelo. */
export interface ComplementoHerramienta {
  /** Lo que se añade al final del texto del negocio. */
  readonly texto: string;
  /** Si el texto del negocio ya nombra alguna, no se añade nada. */
  readonly herramientas: readonly string[];
}

/** «Búscalo en el catálogo». */
export const CATALOGO: ComplementoHerramienta = {
  texto: 'Usa buscar_servicio.',
  herramientas: ['buscar_servicio'],
};

/** «El precio que el catálogo marque como decible». */
export const PRECIO_DECIBLE: ComplementoHerramienta = {
  texto: 'Precio decible: el precioDecible de buscar_servicio.',
  herramientas: ['precioDecible', 'buscar_servicio'],
};

/** «Deja otra nota para el equipo» (pasándola o sin pasarla). */
export const NOTA_EQUIPO: ComplementoHerramienta = {
  texto: 'Nota: pasar_a_asesora (la pasa) o anotar_para_equipo.',
  herramientas: ['pasar_a_asesora', 'anotar_para_equipo'],
};

/** «Deja la nota de agendar» (modo de respaldo: el sistema sigue con la agenda). */
export const NOTA_AGENDAR: ComplementoHerramienta = {
  texto: 'Nota de agendar: usa anotar_para_equipo con motivo «agendar» (en el resumen, lo que te dijo).',
  herramientas: ['anotar_para_equipo'],
};

/** El texto del negocio con la herramienta que lo hace, si no la nombra ya. Pura. */
export function conHerramienta(texto: string, complemento: ComplementoHerramienta): string {
  if (complemento.herramientas.some((h) => texto.includes(h))) return texto;
  const limpio = texto.trimEnd();
  return `${limpio}${/[.!?…]$/u.test(limpio) ? '' : '.'} ${complemento.texto}`;
}
