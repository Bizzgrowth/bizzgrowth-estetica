/**
 * Ayudas de prueba para `app-selector`. Las pruebas que antes ponían `select.value` y disparaban `change` eligen
 * ahora como una persona: abren el campo y hacen clic en la opción. Todo se busca en el DOM, sin tocar el
 * componente por dentro.
 *
 * `css` puede apuntar al `<app-selector>` (por clase o `data-*`) o al botón (por su `id`, que pasa al botón).
 */

type Raiz = HTMLElement | Document | { nativeElement: HTMLElement };

function elementoRaiz(raiz: Raiz): HTMLElement | Document {
  return 'nativeElement' in raiz ? raiz.nativeElement : raiz;
}

/** El `<app-selector>` que corresponde a `css` (o el propio elemento si ya es uno). */
export function selectorEn(raiz: Raiz, css: string): HTMLElement {
  const encontrado = elementoRaiz(raiz).querySelector<HTMLElement>(css);
  const host = encontrado?.closest<HTMLElement>('app-selector');
  if (!host) {
    throw new Error(`No hay un app-selector para «${css}»`);
  }
  return host;
}

function host(raiz: Raiz, css?: string): HTMLElement {
  if (css !== undefined) {
    return selectorEn(raiz, css);
  }
  const elemento = elementoRaiz(raiz);
  if (elemento instanceof HTMLElement && elemento.tagName === 'APP-SELECTOR') {
    return elemento;
  }
  throw new Error('Falta el selector CSS del app-selector');
}

export interface OpcionVista {
  valor: string;
  texto: string;
  deshabilitada: boolean;
}

/** Las opciones del selector, en orden, como se verían en la lista. */
export function opcionesDelSelector(raiz: Raiz, css?: string): OpcionVista[] {
  return Array.from(host(raiz, css).querySelectorAll<HTMLElement>('app-opcion')).map((opcion) => ({
    valor: opcion.getAttribute('data-valor') ?? '',
    texto: (opcion.textContent ?? '').replace(/\s+/g, ' ').trim(),
    deshabilitada: opcion.getAttribute('aria-disabled') === 'true',
  }));
}

/** El valor elegido, en texto (como `select.value`); vacío si no hay ninguna opción marcada. */
export function valorDelSelector(raiz: Raiz, css?: string): string {
  return host(raiz, css).querySelector('app-opcion[aria-selected="true"]')?.getAttribute('data-valor') ?? '';
}

/** Lo que se lee en el campo cerrado. */
export function textoDelSelector(raiz: Raiz, css?: string): string {
  return (host(raiz, css).querySelector('.selector__valor')?.textContent ?? '').trim();
}

/** El botón del campo (para comprobar `disabled`, `aria-*`, etc.). */
export function botonDelSelector(raiz: Raiz, css?: string): HTMLButtonElement {
  const boton = host(raiz, css).querySelector<HTMLButtonElement>('.selector__disparador');
  if (!boton) {
    throw new Error('El app-selector no tiene botón');
  }
  return boton;
}

/**
 * Abre el selector y hace clic en la opción con ese valor (el `data-valor`, que es el `option.value` de antes).
 * Después, la prueba llama a `fixture.detectChanges()` como hacía tras el `change`.
 */
export function elegirOpcion(raiz: Raiz, css: string | undefined, valor: string): void {
  const elemento = host(raiz, css);
  const opcion = Array.from(elemento.querySelectorAll<HTMLElement>('app-opcion')).find(
    (candidata) => candidata.getAttribute('data-valor') === valor,
  );
  if (!opcion) {
    throw new Error(`El selector no tiene la opción «${valor}»`);
  }
  botonDelSelector(elemento).click();
  opcion.click();
}
