/**
 * La categoría «Inteligencia artificial» en el celular (la
 * negocio entra desde el teléfono a cambiar textos, publicar y revisar qué
 * hizo el agente). Lo que no se resuelve solo con CSS:
 *
 * - las tablas pasan a tarjetas: cada celda lleva el nombre de su columna
 *   (`data-etiqueta`, copiado de la cabecera), que el CSS del celular enseña
 *   delante del valor (`styles/settings/_ia-celular.scss`). Así ninguna tabla
 *   necesita desplazarse de lado, y una tabla nueva queda bien sin tocar nada;
 * - las áreas de texto crecen con lo que llevan, para leer un texto largo
 *   entero sin desplazarse dentro de una caja pequeña.
 *
 * Solo pone atributos y altos: no cambia el contenido ni lo que hace Angular.
 */

/** La sección de `/panel/ia/<sección>?…`, o '' en `/panel/ia`. */
export function seccionDeUrl(url: string): string {
  const m = /^\/panel\/ia\/([^/?#;]+)/.exec(url);
  return m ? m[1] : '';
}

export function esCampoDeTexto(objetivo: EventTarget | null): boolean {
  if (objetivo instanceof HTMLTextAreaElement) return true;
  if (!(objetivo instanceof HTMLInputElement)) return false;
  return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(objetivo.type);
}

/** El alto justo para que se vea todo el texto (como mínimo, el de sus filas). */
export function ajustarAlto(area: HTMLTextAreaElement): void {
  if (!area.isConnected || area.offsetParent === null) return;
  area.style.height = 'auto';
  area.style.height = `${area.scrollHeight + 2}px`;
}

/** Copia el nombre de cada columna a sus celdas (`data-etiqueta`), para pintarlas como tarjetas en el celular. */
export function etiquetarTablas(raiz: ParentNode): void {
  for (const tabla of Array.from(raiz.querySelectorAll('table'))) {
    const cabeceras = Array.from(tabla.querySelectorAll('thead tr:last-child th')).map(th => (th.textContent ?? '').replace(/\s+/g, ' ').trim());
    if (cabeceras.length === 0) continue;
    for (const fila of Array.from(tabla.querySelectorAll('tbody tr'))) {
      let columna = 0;
      for (const celda of Array.from(fila.children) as HTMLTableCellElement[]) {
        const etiqueta = celda.colSpan > 1 ? '' : (cabeceras[columna] ?? '');
        if (celda.getAttribute('data-etiqueta') !== etiqueta) {
          if (etiqueta) celda.setAttribute('data-etiqueta', etiqueta);
          else celda.removeAttribute('data-etiqueta');
        }
        columna += Math.max(1, celda.colSpan);
      }
    }
  }
}

/** Lo que hace falta después de cada pintado de la categoría. */
export function prepararParaCelular(raiz: HTMLElement): void {
  etiquetarTablas(raiz);
  for (const area of Array.from(raiz.querySelectorAll('textarea'))) {
    // Solo las que no se han ajustado con este texto: así no se mide en cada pintado.
    const marca = `${area.value.length}:${area.clientWidth}`;
    if (area.dataset.altoPara === marca) continue;
    area.dataset.altoPara = marca;
    ajustarAlto(area);
  }
}
