/**
 * textos-chatwoot.js: los textos de Chatwoot que el negocio ve en una conversación, en
 * español llano y sin referencias internas. El DOM imita el de Chatwoot v4.17.1 medido en producción ese día (solo
 * lectura): la burbuja de actividad (`data-bubble-name="activity"`), la etiqueta de la lista (`data-label` con su
 * `title`), el cuadro de respuesta (ProseMirror con `data-placeholder`) y el aviso rojo (`.banner-message` con su enlace).
 */
interface Global {
  __negocioTextosChatwoot?: { detener(): void; actividad(t: string): string };
}
const g = window as unknown as Global;
const esperar = (ms = 60) => new Promise<void>((r) => setTimeout(r, ms));

describe('textos-chatwoot.js (los textos de Chatwoot en llano)', () => {
  let codigo = '';
  let contenedor: HTMLElement;

  beforeAll(async () => {
    const r = await fetch('/chatwoot/textos-chatwoot.js');
    expect(r.ok).withContext('el script se sirve desde public/').toBeTrue();
    codigo = await r.text();
  });

  beforeEach(() => {
    contenedor = document.createElement('div');
    document.body.appendChild(contenedor);
  });

  afterEach(() => {
    g.__negocioTextosChatwoot?.detener();
    delete g.__negocioTextosChatwoot;
    contenedor.remove();
  });

  function cargar(): void {
    const s = document.createElement('script');
    s.textContent = codigo;
    document.head.appendChild(s);
    s.remove();
  }

  const actividad = (texto: string) =>
    `<div class="flex justify-center"><div data-bubble-name="activity" content="${texto}"><span title="${texto}">${texto}</span></div></div>`;

  it('#32: las notas de actividad sin «», con «el reparto automático», la prioridad en español y sin «(no borrar)»', async () => {
    contenedor.innerHTML =
      actividad('Asignado a Janet por Automation System via Reparto contact center') +
      actividad('Sistema · CRM administración (no borrar) estableció la prioridad a urgent') +
      actividad('Asignado a Ana por Automation System via Otra regla [EJEMPLO]') +
      actividad('La conversación fue reabierta por Agente IA CRM Negocio');
    cargar();
    await esperar();
    const textos = Array.from(contenedor.querySelectorAll('[data-bubble-name="activity"] span')).map((s) => s.textContent);
    expect(textos).toEqual([
      'Asignado a Janet por el reparto automático',
      'Sistema · CRM administración estableció la prioridad a urgente',
      'Asignado a Ana por la regla «Otra regla [EJEMPLO]»',
      'La conversación fue reabierta por Agente IA CRM Negocio',
    ]);
    const burbuja = contenedor.querySelector('[data-bubble-name="activity"]')!;
    expect(burbuja.getAttribute('content')).toBe('Asignado a Janet por el reparto automático');
    expect(burbuja.querySelector('span')!.getAttribute('title')).toBe('Asignado a Janet por el reparto automático');
  });

  it('el texto se cambia en su sitio (el nodo de Vue sigue siendo el mismo) y lo que llega después también se corrige', async () => {
    contenedor.innerHTML = actividad('Asignado a Janet por Automation System via Reparto contact center');
    const nodo = contenedor.querySelector('span')!.firstChild;
    cargar();
    await esperar();
    expect(contenedor.querySelector('span')!.firstChild).toBe(nodo);
    contenedor.insertAdjacentHTML('beforeend', actividad('Sistema estableció la prioridad a high'));
    await esperar();
    expect(contenedor.querySelectorAll('span')[1].textContent).toBe('Sistema estableció la prioridad a alta');
  });

  it('#32: las ayudas (`title`) sin referencias internas, p. ej. la descripción de una etiqueta', async () => {
    contenedor.innerHTML = '<div data-label="" title="Temperatura del lead: tibio. La escribe el CRM.">tibio</div><div title="Sin nada que cambiar">x</div>';
    cargar();
    await esperar();
    expect(contenedor.querySelector('[data-label]')!.getAttribute('title')).toBe('Temperatura del lead: tibio. La escribe el CRM.');
    expect(contenedor.querySelectorAll('div')[1].getAttribute('title')).toBe('Sin nada que cambiar');
  });

  it('#34: el cuadro de respuesta y el aviso rojo fuera de las 24 horas, en una frase en español y sin la «a» suelta ni el enlace en inglés', async () => {
    contenedor.innerHTML =
      '<div class="banner"><span class="banner-message">Sólo puede responder a esta conversación usando una plantilla de mensaje debido a ' +
      '<a href="https://business.whatsapp.com/policy">Restricción de la ventana de mensajes de 24 horas</a></span></div>' +
      '<div class="ProseMirror"><p data-placeholder="You can only reply using a template message due to 24-hour message window restriction" class="empty-node"><br></p></div>';
    cargar();
    await esperar();
    const frase = 'Pasaron más de 24 horas desde su último mensaje: solo puedes responder con una plantilla.';
    const aviso = contenedor.querySelector<HTMLElement>('.banner-message')!;
    expect(aviso.firstChild!.nodeValue).toBe(frase);
    expect(aviso.querySelector<HTMLElement>('a')!.style.display).withContext('el enlace se esconde, no se quita (es de Vue)').toBe('none');
    expect(contenedor.querySelector('[data-placeholder]')!.getAttribute('data-placeholder')).toBe(frase);
    // ProseMirror vuelve a poner su texto: se corrige otra vez.
    contenedor.querySelector('[data-placeholder]')!.setAttribute('data-placeholder', 'You can only reply using a template message due to 24-hour message window restriction');
    await esperar();
    expect(contenedor.querySelector('[data-placeholder]')!.getAttribute('data-placeholder')).toBe(frase);
  });

  it('«Macros» se llama «Acciones rápidas» (sección del panel, menú, título de su página y buscador «#»), solo como título', async () => {
    contenedor.innerHTML =
      '<div data-seccion><button class="drag-handle"><div><h5>Macros</h5></div></button></div>' +
      '<ul><li name="Settings Macros"><a href="/app/accounts/1/settings/macros">Macros</a></li></ul>' +
      '<h1>Macros</h1>' +
      '<div data-popover-content><input placeholder="Search macros"></div>' +
      '<input data-pagina placeholder="Search macros...">' +
      '<p data-mensaje>Macros</p><h5 data-otra>Macros de la semana</h5><input data-otro placeholder="Buscar conversaciones">';
    cargar();
    await esperar();
    expect(contenedor.querySelector('h5')!.textContent).toBe('Acciones rápidas');
    expect(contenedor.querySelector('li[name="Settings Macros"] a')!.textContent).toBe('Acciones rápidas');
    expect(contenedor.querySelector('h1')!.textContent).toBe('Acciones rápidas');
    expect(contenedor.querySelector('[data-popover-content] input')!.getAttribute('placeholder')).toBe('Buscar acciones rápidas');
    expect(contenedor.querySelector('[data-pagina]')!.getAttribute('placeholder')).toBe('Buscar acciones rápidas');
    expect(contenedor.querySelector('[data-mensaje]')!.textContent).withContext('un mensaje no es un título').toBe('Macros');
    expect(contenedor.querySelector('[data-otra]')!.textContent).toBe('Macros de la semana');
    expect(contenedor.querySelector('[data-otro]')!.getAttribute('placeholder')).toBe('Buscar conversaciones');
    // Chatwoot vuelve a pintar el buscador: se corrige otra vez.
    contenedor.querySelector('[data-popover-content] input')!.setAttribute('placeholder', 'Search macros');
    await esperar();
    expect(contenedor.querySelector('[data-popover-content] input')!.getAttribute('placeholder')).toBe('Buscar acciones rápidas');
  });

  it('lo que no reconoce se queda como está', async () => {
    contenedor.innerHTML = '<span class="banner-message">Otro aviso de Chatwoot</span><p data-placeholder="Escribe tu mensaje"></p>';
    cargar();
    await esperar();
    expect(contenedor.querySelector('.banner-message')!.textContent).toBe('Otro aviso de Chatwoot');
    expect(contenedor.querySelector('p')!.getAttribute('data-placeholder')).toBe('Escribe tu mensaje');
  });
});
