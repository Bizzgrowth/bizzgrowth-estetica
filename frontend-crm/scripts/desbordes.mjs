#!/usr/bin/env node
// Detector de desbordes del panel del CRM.
//
// Recorre con Playwright todas las rutas del menú de cada rol (las saca del propio menú, no de una lista
// a mano), sus pestañas y las secciones de «Inteligencia artificial», a varios anchos, y mide en la página:
//
//   scroll-pagina      la página entera se desplaza de lado (y qué elemento la empuja)
//   texto-recortado    un texto no cabe en su caja y la caja lo corta sin «…»
//   texto-fuera        un texto se sale de la caja (tarjeta, botón, chip) que lo contiene
//   fuera-de-tarjeta   un botón, icono, imagen o campo se sale de la tarjeta que lo contiene
//   solapamiento       dos textos o controles se pisan
//   tarjeta-estirada   una tarjeta mide lo mismo que su vecina con mucho espacio vacío dentro
//   tocable-chico      en móvil (≤ 480 px), un botón, pestaña o campo de menos de 44 px
//   boton-desalineado  el texto de un botón no está en su centro vertical, o su icono no está a la altura del
// texto
// boton-grande un botón de una línea de más de 2,75rem de alto en escritorio (3rem en el celular)
// alturas-desiguales en una fila, botones, campos y selectores de alturas distintas
//   espacio-sin-usar   desde 1440 px, un bloque con tarjetas, campos o tablas que usa menos del 60 % del ancho
// disponible y deja el resto vacío
//   scroll-interno     (aviso) una tabla o lista se desplaza de lado dentro de su marco
//
// Solo lee y navega: no pulsa nada que cambie datos (solo pestañas, que no escriben). Con MODO=largo o
// MODO=vacio cambia en el navegador las respuestas GET de la API (nombres y montos muy largos, o listas
// vacías) sin escribir nada en la base.
//
// Uso, con el panel en local (`ng serve` de frontend-crm contra la API de Docker en el 4000) y Playwright
// instalado (`npm i -g playwright`; el script lo busca también en frontend-crm y en PLAYWRIGHT_DIR):
//   SIN_CORS=1 node frontend-crm/scripts/desbordes.mjs                 # el menú del rol admin, 9 anchos
//   SIN_CORS=1 MODO=largo node frontend-crm/scripts/desbordes.mjs      # nombres y montos muy largos
//   SIN_CORS=1 MODO=vacio node frontend-crm/scripts/desbordes.mjs      # listas vacías
// SIN_CORS=1 MODO=conversaciones node frontend-crm/scripts/desbordes.mjs # Leads como en producción
//   SIN_CORS=1 MODO=campanas RUTAS='campanas|promociones' node frontend-crm/scripts/desbordes.mjs
//                                                                     # Campañas, Cargar base, Plantillas, Bajas y
// # Promociones como en producción (
// # TEXTOS=antes: los textos)
//   PANEL=http://localhost:3000 node frontend-crm/scripts/desbordes.mjs # el panel compilado de Docker (sin CORS)
// En Git Bash, MSYS_NO_PATHCONV=1 para que RUTAS=/panel/... no se convierta en una ruta de Windows.
// Variables:
//   PANEL      URL del panel (por defecto http://127.0.0.1:4200, el `ng serve`)
//   ROLES      cuentas a recorrer: «nombre:correo,nombre:correo» (por defecto admin:admin@crm.local)
//   CLAVE      contraseña de esas cuentas (por defecto la de la semilla local: backend/src/nucleo/configuracion.ts)
// ANCHOS por defecto 320,360,390,768,1024,1280,1440,1920,2560 (1920: la captura de producción de, 4 columnas
// de Leads; 320 y 2560)
// MODO normal | largo | vacio | conversaciones (por defecto normal). `conversaciones`: en local no hay
//              Chatwoot y ninguna tarjeta de Leads trae conversación, así que la variante de producción (cuatro
//              datos, «Escribió: …», asesora a cargo, lead sin celular) no se medía; este modo se la pone, con
//              nombres largos de asesora, a la lista de Leads.
//   RUTAS      filtro (expresión regular) sobre las rutas, p. ej. «pagos|agenda»
//   SALIDA     carpeta del informe (JSON y Markdown) y de las capturas (por defecto <temporal>/desbordes-crm, fuera del repo)
//   CAPTURAS   no | fallos | todas (por defecto fallos: una captura por ruta y ancho con hallazgos, marcados en rojo)
//   SIN_CORS   1 para abrir Chromium sin CORS (el `ng serve` llama a la API de otro origen)
//   PESTANAS   0 para no abrir las pestañas de cada pantalla
//   APERTURAS  0 para no abrir las fichas (lead, cliente) ni los formularios de «Nuevo …» / «Agendar …»
// Termina con código 1 si hay algún fallo (los avisos no cuentan) y 0 si no hay ninguno.
// Lo intencional se declara en desbordes-ignorar.json, con su motivo.

import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = dirname(fileURLToPath(import.meta.url));

function cargarPlaywright() {
  const candidatos = [process.env.PLAYWRIGHT_DIR, join(AQUI, '..'), process.cwd()];
  try {
    candidatos.push(execSync('npm root -g', { encoding: 'utf8' }).trim());
  } catch {
    /* sin npm global */
  }
  for (const c of candidatos.filter(Boolean)) {
    try {
      const req = createRequire(join(c, 'package.json'));
      return req('playwright');
    } catch {
      try {
        return createRequire(join(c, 'playwright', 'package.json'))('playwright');
      } catch {
        /* siguiente */
      }
    }
  }
  console.error('No encuentro Playwright: instálalo (npm i -g playwright) o pon PLAYWRIGHT_DIR.');
  process.exit(2);
}

const { chromium } = cargarPlaywright();
const { respuestaCampanas, PERMISOS_CAMPANAS } = await import('./desbordes-campanas.mjs');

const PANEL = (process.env.PANEL ?? 'http://127.0.0.1:4200').replace(/\/$/, '');
const CLAVE = process.env.CLAVE ?? 'Cambiar-local-12';
const ROLES = (process.env.ROLES ?? 'admin:admin@crm.local')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean)
  .map(s => {
    const [nombre, correo] = s.includes(':') ? s.split(':') : [s.split('@')[0], s];
    return { nombre, correo };
  });
const ANCHOS = (process.env.ANCHOS ?? '320,360,390,768,1024,1280,1440,1920,2560').split(',').map(Number);
const MODO = process.env.MODO ?? 'normal';
const FILTRO = process.env.RUTAS ? new RegExp(process.env.RUTAS) : null;
// Por defecto fuera del repositorio: las capturas pueden mostrar datos de personas.
const SALIDA = resolve(process.env.SALIDA ?? join(tmpdir(), 'desbordes-crm'));
const CAPTURAS = process.env.CAPTURAS ?? 'fallos';
const PESTANAS = process.env.PESTANAS !== '0';
const ALTO = 900;

// «Equipos» es una redirección al Pipeline. El Pipeline entra (antes lo reescribía otro frente).
const EXCLUIDAS = [/^\/panel\/equipos/];
// Vistas que no salen como entrada del menú pero se abren desde él.
const EXTRA = ['/panel/leads?vista=temperatura', '/panel/leads?vista=respuesta', '/panel/ajustes'];
// Lo que se abre encima de una pantalla sin cambiar nada: la ficha (lead, cliente) y el formulario de
// «Nuevo …» / «Agendar …» de la cabecera, que no guarda hasta que se envía. Se mide y se cierra con Escape.
const APERTURAS = [
  { ruta: /^\/panel\/leads$/, selector: '[data-accion="ver-ficha"]', nombre: 'ficha' },
  { ruta: /^\/panel\/clientes$/, selector: '[data-fila-cliente]', nombre: 'ficha' },
  { ruta: /./, selector: 'app-cabecera-pagina button, main > * > header button', texto: /^\W*(nuev[oa]|agendar|crear)\b/i, nombre: 'formulario' },
];
const APERTURAS_ACTIVAS = process.env.APERTURAS !== '0';

const IGNORAR = (() => {
  const f = join(AQUI, 'desbordes-ignorar.json');
  if (!existsSync(f)) return [];
  return JSON.parse(readFileSync(f, 'utf8')).map(r => ({
    ...r,
    rutaRe: r.ruta ? new RegExp(r.ruta) : null,
    selectorRe: r.selector ? new RegExp(r.selector) : null,
  }));
})();
const ignorado = h =>
  IGNORAR.some(
    r =>
      (!r.tipo || r.tipo === h.tipo) &&
      (!r.rutaRe || r.rutaRe.test(h.ruta)) &&
      (!r.selectorRe || r.selectorRe.test(h.selector)) &&
      (!r.anchoMax || h.ancho <= r.anchoMax),
  );

mkdirSync(SALIDA, { recursive: true });

// ─────────────────────────────────────────────────────────────────────────────
// Medición dentro de la página. Va como función serializada: no usa nada de fuera.
// ─────────────────────────────────────────────────────────────────────────────
function medirEnPagina({ ancho, movil, capas }) {
  const vw = document.documentElement.clientWidth;
  const hallazgos = [];
  const TOL = 1.5;

  const estilo = new Map();
  const cs = el => {
    let s = estilo.get(el);
    if (!s) {
      s = getComputedStyle(el);
      estilo.set(el, s);
    }
    return s;
  };

  const nombre = el => {
    if (!el || el.nodeType !== 1) return '';
    const clases = [...el.classList].filter(c => !/^(ng-|cdk-|mat-mdc-|mdc-|_ngcontent|ng-star)/.test(c)).slice(0, 2);
    return el.tagName.toLowerCase() + (clases.length ? '.' + clases.join('.') : '');
  };
  const anfitrion = el => {
    for (let a = el; a; a = a.parentElement) {
      const t = a.tagName?.toLowerCase() ?? '';
      if (t.startsWith('app-')) return t;
    }
    return '';
  };
  const selector = el => {
    const partes = [];
    for (let a = el, i = 0; a && i < 3 && a !== document.body; a = a.parentElement, i++) {
      partes.unshift(nombre(a));
      if (a.tagName.toLowerCase().startsWith('app-')) break;
    }
    const h = anfitrion(el);
    const cadena = partes.join(' › ');
    return h && !cadena.startsWith(h) ? `${h} … ${cadena}` : cadena;
  };
  const texto = el => (el.innerText || el.value || el.getAttribute?.('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 60);

  // Elementos que el detector no mira: el menú cerrado (fuera de la pantalla), capas emergentes,
  // lo oculto para lectores de pantalla y lo marcado a propósito.
  const ignorable = el => {
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) {
      if (a.hasAttribute?.('data-desbordes-ignorar')) return true;
      if (!capas && a.classList?.contains('cdk-overlay-container')) return true;
      if (a.matches?.('app-bienvenida, app-cargando-marca, .marco__carga, app-toast, .velo')) return true;
      // Las pestañas de Material que no están abiertas siguen en el DOM, vacías.
      if (a.matches?.('.mat-mdc-tab-body:not(.mat-mdc-tab-body-active)')) return true;
      // Lo de dentro de un «details» cerrado no se ve (el detector los abre antes de medir).
      if (a.tagName === 'DETAILS' && !a.open && a !== el && !el.closest('summary')) return true;
      const s = cs(a);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return true;
      if (s.clipPath && s.clipPath !== 'none' && /inset\(50%/.test(s.clipPath)) return true;
      if (s.clip && s.clip !== 'auto') return true;
    }
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return true;
    if (r.right <= 0 || r.left >= vw) return true; // fuera de la pantalla (menú plegado como cajón)
    return false;
  };

  // Con una capa abierta (diálogo o ficha) se mide solo la capa: lo de detrás está tapado.
  const paneles = [...document.querySelectorAll('.cdk-overlay-pane')].filter(p => p.getBoundingClientRect().width > 1);
  const raiz = capas
    ? paneles
    : [document.querySelector('.columna'), document.querySelector('nav.barra')].filter(
        el => el && el.getBoundingClientRect().left >= -1 && el.getBoundingClientRect().width > 1,
      );

  const transparente = c => !c || c === 'transparent' || /rgba\(.*,\s*0\)$/.test(c);
  const esCaja = el => {
    const s = cs(el);
    if (s.display === 'inline' || s.display === 'contents') return false;
    // Un solo lado con borde es un separador (la raya sobre el pie de una tarjeta), no una caja.
    const borde =
      ['Top', 'Right', 'Bottom', 'Left'].filter(
        l => parseFloat(s[`border${l}Width`]) > 0 && !transparente(s[`border${l}Color`]) && s[`border${l}Style`] !== 'none',
      ).length >= 2;
    return borde || !transparente(s.backgroundColor) || (s.boxShadow && s.boxShadow !== 'none') || s.overflowX !== 'visible' || s.overflowY !== 'visible';
  };
  const recorta = s => ['hidden', 'clip'].includes(s.overflowX) || ['hidden', 'clip'].includes(s.overflowY);
  // La tira de pestañas de Material se desplaza con sus flechas aunque declare `overflow: hidden`.
  const TIRAS = '.mat-mdc-tab-label-container, .mat-mdc-tab-header, .mat-mdc-tab-list';
  const desplaza = (s, el) =>
    ['auto', 'scroll'].includes(s.overflowX) || ['auto', 'scroll'].includes(s.overflowY) || !!el?.matches?.(TIRAS);
  const flotante = s => s.position === 'absolute' || s.position === 'fixed' || s.position === 'sticky';

  // La caja que contiene al elemento: el primer ancestro con borde, fondo, sombra u overflow.
  // Si en el camino hay algo absoluto o fijo, se corta (lo flotante puede salir a propósito).
  const cajaDe = el => {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      if (flotante(cs(a)) && !esCaja(a)) return null;
      if (esCaja(a)) return a;
    }
    return null;
  };
  const rectInterior = el => {
    const r = el.getBoundingClientRect();
    const s = cs(el);
    const bl = parseFloat(s.borderLeftWidth) || 0;
    const br = parseFloat(s.borderRightWidth) || 0;
    const bt = parseFloat(s.borderTopWidth) || 0;
    const bb = parseFloat(s.borderBottomWidth) || 0;
    return { left: r.left + bl, right: r.right - br, top: r.top + bt, bottom: r.bottom - bb };
  };
  // ¿Alguno de los ancestros hasta `hasta` (excluido) desplaza o recorta? Entonces lo de dentro no se sale a la vista.
  const encerradoAntes = (el, hasta) => {
    for (let a = el.parentElement; a && a !== hasta; a = a.parentElement) if (desplaza(cs(a), a)) return true;
    return false;
  };

  const agregar = (tipo, el, detalle) => {
    if (tipo !== 'scroll-interno') el.setAttribute('data-desbordes-hallazgo', '');
    hallazgos.push({ tipo, selector: selector(el), texto: texto(el), detalle, ancho });
  };
  // Lo que se ve de un rectángulo: recortado por los ancestros que desplazan o recortan (un menú con scroll
  // esconde lo que queda por debajo; eso no se «solapa» con nada).
  const visibleDe = (el, r, desdeElMismo = false) => {
    let { left, right, top, bottom } = r;
    for (let a = desdeElMismo ? el : el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const s = cs(a);
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
      const ra = a.getBoundingClientRect();
      left = Math.max(left, ra.left);
      right = Math.min(right, ra.right);
      top = Math.max(top, ra.top);
      bottom = Math.min(bottom, ra.bottom);
      if (right - left <= 0 || bottom - top <= 0) return null;
    }
    return { left, right, top, bottom, width: right - left, height: bottom - top };
  };

  // 0) Una capa (diálogo) que no cabe en la pantalla.
  if (capas)
    // Solo los diálogos: una capa pegada a un campo (la lista de un autocompletado) se recoloca sola al cambiar el ancho.
    for (const p of paneles.filter(x => x.matches('.mat-mdc-dialog-panel, .cdk-global-overlay-wrapper > .cdk-overlay-pane'))) {
      const r = p.getBoundingClientRect();
      if (r.left < -1 || r.right > vw + 1) agregar('scroll-pagina', p, `la capa mide ${Math.round(r.width)} px en ${vw}`);
    }

  // 1) Scroll lateral de la página (el documento o el `main` del panel) y quién empuja.
  const main = document.querySelector('main.contenido');
  const desbordaPagina = !capas && document.documentElement.scrollWidth > vw + 1 || (main && main.scrollWidth > main.clientWidth + 1);
  if (desbordaPagina) {
    const culpables = [];
    for (const r of raiz)
      for (const el of r.querySelectorAll('*')) {
        if (ignorable(el)) continue;
        const b = el.getBoundingClientRect();
        if (b.right <= vw + 1) continue;
        if (encerradoAntes(el, main?.contains(el) ? main : document.body)) continue;
        const p = el.parentElement?.getBoundingClientRect();
        if (p && p.right > vw + 1 && !encerradoAntes(el.parentElement, main)) continue; // solo el origen
        culpables.push({ el, sobra: Math.round(b.right - vw) });
      }
    culpables.sort((a, b) => b.sobra - a.sobra);
    if (culpables.length)
      for (const c of culpables.slice(0, 3)) agregar('scroll-pagina', c.el, `sobra ${c.sobra} px a la derecha`);
    else if (main) agregar('scroll-pagina', main, `scrollWidth ${main.scrollWidth} > ${main.clientWidth}`);
  }

  // 2) Textos: recortados sin «…» o fuera de su caja.
  const vistos = new Set();
  const atomos = [];
  for (const r of raiz) {
    const tw = document.createTreeWalker(r, NodeFilter.SHOW_TEXT, {
      acceptNode: n => (n.nodeValue.trim().length > 1 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      const el = n.parentElement;
      if (!el || ['SCRIPT', 'STYLE', 'TITLE', 'OPTION', 'TEXTAREA'].includes(el.tagName)) continue;
      if (ignorable(el)) continue;
      const rango = document.createRange();
      rango.selectNodeContents(n);
      const rt = rango.getBoundingClientRect();
      if (rt.width < 1 || rt.height < 1) continue;
      if (!vistos.has(el)) {
        const v = visibleDe(el, rt, true); // un texto con «…» se mide hasta donde lo corta su propio elemento
        if (v) atomos.push({ el, r: v, texto: true });
      }
      vistos.add(el);
      const s = cs(el);
      // Texto recortado por su propio elemento.
      if (recorta(s) && !desplaza(s, el) && el.scrollWidth > el.clientWidth + 1 && s.textOverflow !== 'ellipsis' && !s.webkitLineClamp?.match(/\d/)) {
        agregar('texto-recortado', el, `necesita ${el.scrollWidth} px y tiene ${el.clientWidth}`);
        continue;
      }
      // Fuera de su caja (o cortado por la caja).
      const caja = cajaDe(el);
      if (!caja || desplaza(cs(caja), caja)) continue;
      if (encerradoAntes(el, caja)) continue;
      const ri = rectInterior(caja);
      const sale = Math.max(ri.left - rt.left, rt.right - ri.right, ri.top - rt.top, rt.bottom - ri.bottom);
      if (sale <= TOL) continue;
      // ¿Hay «…» en algún punto entre el texto y la caja? Entonces el corte es intencional.
      let conElipsis = false;
      for (let a = el; a && a !== caja.parentElement; a = a.parentElement) {
        const sa = cs(a);
        if (sa.textOverflow === 'ellipsis' || /\d/.test(sa.webkitLineClamp || '')) conElipsis = true;
      }
      if (conElipsis) continue;
      if (recorta(cs(caja))) agregar('texto-recortado', el, `la caja ${nombre(caja)} lo corta ${Math.round(sale)} px`);
      else agregar('texto-fuera', el, `sale ${Math.round(sale)} px de ${nombre(caja)}`);
    }
  }

  // 3) Controles, iconos e imágenes que se salen de su tarjeta.
  const CONTROLES =
    'button, a[role=button], [role=tab], select, input:not([type=hidden]):not([type=checkbox]):not([type=radio]), img, svg, app-icono, app-avatar, mat-icon, mat-chip, .mat-mdc-chip, [class*=chip], [class*=pastilla], [class*=insignia], [class*=badge]';
  const controles = [];
  for (const r of raiz)
    for (const el of r.querySelectorAll(CONTROLES)) {
      if (ignorable(el)) continue;
      if (el.closest('svg') && el.tagName.toLowerCase() !== 'svg') continue;
      if (el.tagName.toLowerCase() === 'svg' && el.parentElement?.closest('app-icono, mat-icon, app-logo-canal, app-logotipo, app-avatar')) continue;
      if (el.parentElement?.closest(CONTROLES.replace(/, img, svg.*$/, ''))) continue; // un icono dentro de un botón: se mide el botón
      controles.push(el);
      const s = cs(el);
      if (flotante(s)) continue;
      const caja = cajaDe(el);
      if (!caja || desplaza(cs(caja), caja) || encerradoAntes(el, caja)) continue;
      const rr = el.getBoundingClientRect();
      const ri = rectInterior(caja);
      const sale = Math.max(ri.left - rr.left, rr.right - ri.right, ri.top - rr.top, rr.bottom - ri.bottom);
      if (sale > TOL + 1) agregar(recorta(cs(caja)) ? 'texto-recortado' : 'fuera-de-tarjeta', el, `sale ${Math.round(sale)} px de ${nombre(caja)}`);
    }

  // 4) Solapamientos entre textos y controles que no son uno parte del otro.
  for (const el of controles)
    if (!vistos.has(el)) {
      const v = visibleDe(el, el.getBoundingClientRect());
      if (v) atomos.push({ el, r: v, texto: false });
    }
  const campo = el => ['INPUT', 'SELECT', 'TEXTAREA', 'MAT-SELECT'].includes(el.tagName);
  const decorado = el => !campo(el) && !el.closest('button, a, [role=button], [role=tab]') && !(el.innerText || '').trim();
  const enCapa = el => {
    for (let a = el; a && a !== document.body; a = a.parentElement) if (flotante(cs(a))) return a;
    return null;
  };
  const lista = atomos.filter(a => a.r.width > 2 && a.r.height > 2).slice(0, 2500);
  const celda = 64;
  const rejilla = new Map();
  lista.forEach((a, i) => {
    for (let x = Math.floor(a.r.left / celda); x <= Math.floor(a.r.right / celda); x++)
      for (let y = Math.floor(a.r.top / celda); y <= Math.floor(a.r.bottom / celda); y++) {
        const k = x + ':' + y;
        if (!rejilla.has(k)) rejilla.set(k, []);
        rejilla.get(k).push(i);
      }
  });
  const pares = new Set();
  for (const ids of rejilla.values())
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const [a, b] = [lista[ids[i]], lista[ids[j]]];
        const k = ids[i] < ids[j] ? ids[i] + '-' + ids[j] : ids[j] + '-' + ids[i];
        if (pares.has(k)) continue;
        pares.add(k);
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        // El icono dentro de un campo (la lupa del buscador) es diseño.
        if ((campo(a.el) && decorado(b.el)) || (campo(b.el) && decorado(a.el))) continue;
        const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (ix <= 3 || iy <= 3) continue;
        // Lo que flota a propósito (un globo sobre un icono, la pastilla de un contador) no cuenta.
        const ca = enCapa(a.el);
        const cb = enCapa(b.el);
        if ((ca || cb) && ca !== cb) continue;
        // Una etiqueta flotante de Material sobre su campo es diseño, no choque.
        if (a.el.closest('.mat-mdc-form-field') && a.el.closest('.mat-mdc-form-field') === b.el.closest('.mat-mdc-form-field')) continue;
        agregar('solapamiento', a.el, `pisa a ${selector(b.el)} «${texto(b.el).slice(0, 30)}» (${Math.round(ix)}×${Math.round(iy)} px)`);
      }

  // 5) Tarjetas vecinas estiradas a la misma altura con una casi vacía.
  for (const r of raiz)
    for (const cont of r.querySelectorAll('*')) {
      const s = cs(cont);
      const fila = (s.display.includes('flex') && !s.flexDirection.startsWith('column')) || s.display.includes('grid');
      if (!fila || ignorable(cont)) continue;
      const hijos = [...cont.children].filter(h => !ignorable(h) && esCaja(h) && !desplaza(cs(h), h));
      if (hijos.length < 2) continue;
      const rects = hijos.map(h => h.getBoundingClientRect());
      for (let i = 0; i < hijos.length; i++) {
        const h = hijos[i];
        const rh = rects[i];
        if (rh.height < 120) continue;
        const vecinas = hijos.filter((_, j) => j !== i && Math.abs(rects[j].top - rh.top) < 2 && Math.abs(rects[j].height - rh.height) < 2);
        if (!vecinas.length) continue;
        const sh = cs(h);
        let fondo = rh.top + (parseFloat(sh.paddingTop) || 0);
        for (const d of h.querySelectorAll('*')) {
          if (ignorable(d)) continue;
          const sd = cs(d);
          if (flotante(sd)) continue;
          const rd = d.getBoundingClientRect();
          if (rd.height > 0 && rd.bottom > fondo && rd.bottom <= rh.bottom + 1 && rd.height < rh.height - 4) fondo = rd.bottom;
        }
        const vacio = rh.bottom - (parseFloat(sh.paddingBottom) || 0) - fondo;
        const lleno = fondo - rh.top - (parseFloat(sh.paddingTop) || 0);
        if (lleno > 8 && vacio > Math.max(64, rh.height * 0.35)) agregar('tarjeta-estirada', h, `${Math.round(vacio)} px vacíos de ${Math.round(rh.height)} (iguala a su vecina)`);
      }
    }

  // 6) Tocables de menos de 44 px en móvil.
  if (movil) {
    const TOCABLES =
      'button, a[role=button], [role=tab], select, input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=range]), mat-select, [class*=boton]:is(a)';
    for (const r of raiz)
      for (const el of r.querySelectorAll(TOCABLES)) {
        if (ignorable(el)) continue;
        if (el.closest('.mat-mdc-form-field') && el.tagName === 'INPUT') continue; // lo mide el campo de Material
        const b = el.getBoundingClientRect();
        // El área real puede ser la del campo (un input dentro de su caja) o crecer con `::before`; se mide la caja visible.
        const alto = Math.max(b.height, el.closest('.mat-mdc-form-field, .campo__caja')?.getBoundingClientRect().height ?? 0);
        if (alto < 43.5 || (b.width < 43.5 && !['INPUT', 'SELECT'].includes(el.tagName)))
          agregar('tocable-chico', el, `${Math.round(b.width)}×${Math.round(alto)} px`);
      }
  }

  // 8) Botones: el rótulo y el icono centrados en el botón, botones de un tamaño razonable y, en una fila
  // de herramientas, botones, campos y selectores de la misma altura.
  const BOTONES = 'button, a[role=button], a[class*=boton], a.mat-mdc-button-base';
  const centroTexto = b => {
    // La caja de los textos del botón (sin lo oculto): si ocupa más de una línea, no hay un centro que medir.
    let top = Infinity;
    let bottom = -Infinity;
    const lineas = new Set();
    const tw = document.createTreeWalker(b, NodeFilter.SHOW_TEXT, {
      acceptNode: n => (n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      if (ignorable(n.parentElement)) continue;
      // Lo que flota a propósito dentro del botón (el globo con un contador en una esquina) no es su rótulo.
      let suelto = false;
      for (let a = n.parentElement; a && a !== b; a = a.parentElement) if (flotante(cs(a))) suelto = true;
      if (suelto) continue;
      const rg = document.createRange();
      rg.selectNodeContents(n);
      for (const rc of rg.getClientRects()) {
        if (rc.width < 1 || rc.height < 1) continue;
        lineas.add(Math.round(rc.top / 4));
        top = Math.min(top, rc.top);
        bottom = Math.max(bottom, rc.bottom);
      }
    }
    if (!Number.isFinite(top)) return null;
    return { centro: (top + bottom) / 2, lineas: lineas.size, alto: bottom - top };
  };
  for (const r of raiz)
    for (const b of r.querySelectorAll(BOTONES)) {
      if (ignorable(b) || b.closest('.mat-mdc-form-field, [role=tablist], mat-button-toggle-group, .mat-mdc-paginator')) continue;
      const rb = b.getBoundingClientRect();
      if (rb.height < 16 || rb.width < 16) continue;
      // Un botón con forma de tarjeta o de columna (más de 5rem de alto, «Agregar etapa» del tablero) no es un botón
      // de una fila: su texto puede ir arriba a propósito.
      const remB = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      if (rb.height > 5 * remB) continue;
      const t = centroTexto(b);
      if (!t) continue;
      const centro = rb.top + rb.height / 2;
      // Una sola línea de texto: su centro tiene que caer en el del botón (± 2 px).
      if (t.lineas === 1 && Math.abs(t.centro - centro) > 2)
        agregar('boton-desalineado', b, `el texto está ${Math.round(t.centro - centro)} px ${t.centro > centro ? 'abajo' : 'arriba'} del centro`);
      else if (t.lineas === 1) {
        // El icono de al lado, a la altura del texto.
        const icono = [...b.querySelectorAll('app-icono, mat-icon, svg')].find(i => !i.parentElement?.closest('svg') && !ignorable(i));
        if (icono) {
          const ri = icono.getBoundingClientRect();
          if (ri.height > 4 && Math.abs(ri.top + ri.height / 2 - t.centro) > 2)
            agregar('boton-desalineado', b, `el icono está ${Math.round(ri.top + ri.height / 2 - t.centro)} px fuera de la línea del texto`);
        }
      }
      // Un botón de una línea que mide más de 2,75rem en escritorio (en el celular el mínimo es ese).
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      if (t.lineas === 1 && rb.height > (movil ? 3 : 2.75) * rem + 1)
        agregar('boton-grande', b, `${Math.round(rb.height)} px de alto con una línea de texto`);
    }

  // 9) Filas de herramientas: botones, campos y selectores que van en la misma fila miden lo mismo (± 3 px).
  const CONTROL_FILA = `${BOTONES}, select, input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=range]), .mat-mdc-text-field-wrapper, mat-button-toggle-group, .mat-button-toggle-group`;
  const altoControl = el => {
    if (el.matches('.mat-mdc-form-field')) el = el.querySelector('.mat-mdc-text-field-wrapper') ?? el;
    return el.getBoundingClientRect();
  };
  for (const r of raiz)
    for (const fila of r.querySelectorAll('*')) {
      const s = cs(fila);
      if (!(s.display.includes('flex') && !s.flexDirection.startsWith('column'))) continue;
      if (ignorable(fila) || fila.closest('[role=tablist], .mat-mdc-form-field, .mat-mdc-paginator, .mat-mdc-dialog-actions')) continue;
      // La caja de un campo con su botón dentro (el calendario de una fecha, «mostrar» de una clave) es un solo control.
      if (esCaja(fila) && fila.querySelector(':scope > input, :scope > select, :scope > textarea')) continue;
      // Cada hijo cuenta si es un control o si envuelve exactamente uno (el `mat-form-field`, una «caja» con su input).
      const ctrls = [];
      for (const h of fila.children) {
        if (ignorable(h)) continue;
        let c = null;
        if (h.matches(CONTROL_FILA) || h.matches('.mat-mdc-form-field')) c = h;
        else {
          const dentro = h.querySelectorAll(CONTROL_FILA);
          if (dentro.length === 1 && !(h.innerText || '').replace((dentro[0].innerText || ''), '').trim()) c = dentro[0];
        }
        if (!c || ignorable(c)) continue;
        if (c.closest('.mat-mdc-form-field') && c.tagName === 'INPUT') c = c.closest('.mat-mdc-form-field');
        const rc = altoControl(c);
        if (rc.height < 16) continue;
        ctrls.push({ c, rc });
      }
      if (ctrls.length < 2) continue;
      // Solo los que están en la misma línea visual (centros a ± 6 px).
      const base = ctrls[0].rc.top + ctrls[0].rc.height / 2;
      const misma = ctrls.filter(x => Math.abs(x.rc.top + x.rc.height / 2 - base) <= 6 || Math.abs(x.rc.top - ctrls[0].rc.top) <= 2);
      if (misma.length < 2) continue;
      const altos = misma.map(x => x.rc.height);
      const min = Math.min(...altos);
      const max = Math.max(...altos);
      if (max - min > 3) {
        const bajo = misma.find(x => x.rc.height === min);
        const alto = misma.find(x => x.rc.height === max);
        agregar('alturas-desiguales', bajo.c, `${Math.round(min)} px junto a ${selector(alto.c)} de ${Math.round(max)} px en la misma fila`);
      }
    }

  // 10) Espacio sin usar: en pantallas de 1440 px o más, un bloque con tarjetas, campos o tablas que ocupa menos
  // del 60 % del ancho disponible y deja el resto vacío (un `max-width` o un ancho fijo «con miedo»). Los párrafos de
  // texto corrido (≈ 70 caracteres por línea) no cuentan: se leen mejor así.
  if (!capas && ancho >= 1440 && main) {
    const sm = cs(main);
    const disponible = main.clientWidth - (parseFloat(sm.paddingLeft) || 0) - (parseFloat(sm.paddingRight) || 0);
    const conContenido = el =>
      esCaja(el) || !!el.querySelector('button, input, select, textarea, table, .mat-mdc-form-field, canvas, [class*=tarjeta], [class*=card]');
    const marcados = [];
    for (const el of main.querySelectorAll('*')) {
      if (marcados.some(m => m.contains(el))) continue;
      if (ignorable(el) || flotante(cs(el))) continue;
      const s = cs(el);
      if (!/^(block|flex|grid|flow-root)$/.test(s.display)) continue;
      if (['P', 'H1', 'H2', 'H3', 'H4', 'LABEL', 'LI', 'SUMMARY', 'FORM'].includes(el.tagName) && !esCaja(el)) continue;
      const re = el.getBoundingClientRect();
      if (re.width >= disponible * 0.6 || re.width < 160 || re.height < 48) continue;
      const padre = el.parentElement;
      if (!padre) continue;
      const rp = rectInterior(padre);
      if (rp.right - rp.left < disponible * 0.9) continue; // el padre ya es angosto: se mide el padre
      const sp = cs(padre);
      // Una celda de una rejilla de varias columnas con más celdas (la última fila de un formulario en rejilla puede
      // quedar con un solo campo) no es un bloque estrecho: la rejilla ya reparte el ancho. Una rejilla de varias
      // columnas con una sola celda (la lista de Promociones sin editor, a 22rem) sí deja el resto vacío.
      const celdas = [...padre.children].filter(h => !ignorable(h));
      if (sp.display.includes('grid') && sp.gridTemplateColumns.split(' ').length > 1 && celdas.length > 1) continue;
      // Lo que va en una fila flexible comparte el ancho con sus hermanos.
      if (sp.display.includes('flex') && !sp.flexDirection.startsWith('column')) {
        const hermanos = [...padre.children].filter(h => h !== el && !ignorable(h));
        const alLado = hermanos.some(h => {
          const rh = h.getBoundingClientRect();
          return rh.width > 1 && Math.min(rh.bottom, re.bottom) - Math.max(rh.top, re.top) > 8;
        });
        if (alLado) continue;
      }
      if (!conContenido(el)) continue;
      // Un aviso o un estado vacío centrado no es un módulo.
      if (/vac[ií]|aviso|alerta|banner|carga|error/i.test(el.className?.baseVal ?? el.className ?? '')) continue;
      marcados.push(el);
      agregar('espacio-sin-usar', el, `usa ${Math.round(re.width)} de ${Math.round(disponible)} px (${Math.round((re.width / disponible) * 100)} %)`);
    }
  }

  // 7) Aviso: tablas o listas que se desplazan de lado dentro de su marco.
  for (const r of raiz)
    for (const el of r.querySelectorAll('*')) {
      if (el === main) continue;
      const s = cs(el);
      if (!['auto', 'scroll'].includes(s.overflowX)) continue;
      if (ignorable(el)) continue;
      if (el.scrollWidth > el.clientWidth + 4) agregar('scroll-interno', el, `contenido ${el.scrollWidth} px en ${el.clientWidth}`);
    }

  return hallazgos;
}

// ─────────────────────────────────────────────────────────────────────────────

const SIN_TOCAR = /\/(sesion|perfil|yo|permisos|cuentas|usuarios\/yo|notificaciones|estado|salud|configuracion-publica)(\/|\?|$)/;
// Largo pero real: apellidos compuestos, ninguna palabra imposible (un «supercalifragilístico» de 32 letras
// no cabe en 360 px en ningún diseño y solo daría ruido). Lo que no tiene espacios de verdad (correos,
// códigos) se prueba aparte con el correo.
const LARGO = ' María de los Ángeles Fernández-Valderrama Montenegro Villavicencio';
const CLAVES_TEXTO = /^(nombre|nombres|nombreCompleto|nombreCorto|primerApellido|segundoApellido|apellidos|titulo|concepto|descripcion|asunto|cliente|nombreCliente|clienteNombre|servicio|nombreServicio|servicio|profesional|asesora|nombreAsesora|responsable|motivo|notas|resumen|mensaje|etiqueta|razon)$/i;
// Solo dinero: un conteo de mil millones no es un caso real; un monto de mil millones de pesos, sí.
const CLAVES_MONTO = /(monto|valor|precio|saldo|cop)/i;
// MODO=conversaciones: la lista de Leads como en producción, con Chatwoot. Cada lead recibe, por turnos, un
// resumen de conversación (quién responde y quién del equipo escribió, con nombres largos), sin celular
// (`chatwoot:<id>`), sin asesora a cargo o con una de nombre largo, y una etapa del pipeline.
const ASESORAS_LARGAS = ['Lina', 'Lina María Restrepo Villavicencio', 'Paula Andrea Montenegro', 'Daniela'];
function comoProduccion(j) {
  if (!j || !Array.isArray(j.items)) return j;
  return {
    ...j,
    sincronizacion: { ...(j.sincronizacion ?? {}), configurado: true, disponible: true, error: null },
    items: j.items.map((l, i) => ({
      ...l,
      telefono: i % 5 === 1 ? `chatwoot:${3775 + i}` : l.telefono,
      asignadoA: i % 4 === 0 ? null : { id: `asesora-${i % 3}`, nombre: ASESORAS_LARGAS[i % ASESORAS_LARGAS.length] },
      conversacion:
        i % 3 === 2
          ? l.conversacion
          : {
              conversaciones: 1,
              abiertas: 1,
              ultimaActividad: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(),
              etapa: 'informacion',
              tratamiento: i % 2 ? 'consultoria-estrategica' : 'acido-anual',
              responde: ['ambos', 'agente', 'asesora', 'nadie'][i % 4],
              asesoras: i % 4 === 0 || i % 4 === 2 ? ASESORAS_LARGAS.slice(0, 1 + (i % 3)) : [],
              etiquetas: [],
            },
      pipeline: l.pipeline ?? (i % 6 === 2 ? { pipelineId: 'p', pipelineNombre: 'Ventas', etapaId: 'e', etapaNombre: 'Clientes', color: '#2e7d32' } : null),
    })),
  };
}

function transformar(o, modo, clave = '') {
  if (Array.isArray(o)) return modo === 'vacio' && /^(items|datos|filas|resultados|lista)$/.test(clave) ? [] : o.map(x => transformar(x, modo, ''));
  if (o && typeof o === 'object') {
    const r = {};
    for (const [k, v] of Object.entries(o)) {
      // Un código (`sin_servicio`) no es texto: alargarlo rompería su traducción.
      if (modo === 'largo' && typeof v === 'string' && CLAVES_TEXTO.test(k) && v.length < 200 && !/^[a-z0-9_.:-]+$/.test(v)) r[k] = v + LARGO;
      else if (modo === 'largo' && typeof v === 'string' && /email|correo/i.test(k) && v.includes('@')) r[k] = 'una.direccion.de.correo.muy.larga.para.probar.' + v;
      else if (modo === 'largo' && typeof v === 'number' && CLAVES_MONTO.test(k) && !/(id|cantidad|porcentaje)/i.test(k)) r[k] = v * 1000 + 987654321;
      else r[k] = transformar(v, modo, k);
    }
    return r;
  }
  return o;
}

async function esperarQuieta(page) {
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  await page
    .waitForFunction(() => !document.querySelector('app-bienvenida, .marco__carga, app-cargando-marca, mat-spinner, mat-progress-spinner, .cargando, [aria-busy=true]'), null, { timeout: 6000 })
    .catch(() => {});
  await page.waitForTimeout(500);
}

async function desmarcar(page) {
  await page.evaluate(() =>
    document.querySelectorAll('[data-desbordes-marca]').forEach(e => {
      e.style.outline = e.dataset.desbordesMarca === 'x' ? '' : e.dataset.desbordesMarca;
      e.style.outlineOffset = '';
      delete e.dataset.desbordesMarca;
    }),
  );
}

const navegador = await chromium.launch({
  headless: true,
  args: process.env.SIN_CORS === '1' ? ['--disable-web-security'] : [],
});
const todos = [];
const capturas = [];

try {
  for (const rol of ROLES) {
    const ctx = await navegador.newContext({ viewport: { width: 1440, height: ALTO }, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    // MODO=campanas: las pantallas de campañas con datos como los de producción, servidos en el navegador.
    if (MODO === 'campanas')
      await page.route(
        u => /\/api\//.test(u.pathname),
        async ruta => {
          const url = new URL(ruta.request().url());
          const metodo = ruta.request().method();
          const sesion = /\/sesion(\/yo)?$/.test(url.pathname);
          if (metodo !== 'GET' && !(sesion && metodo === 'POST')) return ruta.continue();
          const fija = metodo === 'GET' ? respuestaCampanas(url.pathname, process.env.TEXTOS) : undefined;
          if (fija !== undefined) return ruta.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fija) });
          if (!sesion) return ruta.continue();
          try {
            const r = await ruta.fetch();
            const j = await r.json();
            const conPermisos = u => (u ? { ...u, permisos: [...new Set([...(u.permisos ?? []), ...PERMISOS_CAMPANAS])] } : u);
            return ruta.fulfill({ response: r, json: j.usuario ? { ...j, usuario: conPermisos(j.usuario) } : conPermisos(j) });
          } catch {
            return ruta.continue().catch(() => {});
          }
        },
      );
    else if (MODO !== 'normal')
      await page.route(
        u => /\/api\//.test(u.pathname) && !SIN_TOCAR.test(u.pathname),
        async ruta => {
          if (ruta.request().method() !== 'GET') return ruta.continue();
          try {
            const r = await ruta.fetch();
            const tipo = r.headers()['content-type'] ?? '';
            if (!tipo.includes('json')) return ruta.fulfill({ response: r });
            const j = await r.json();
            if (MODO === 'conversaciones')
              return ruta.fulfill({ response: r, json: /\/conversaciones\/leads$/.test(new URL(ruta.request().url()).pathname) ? comoProduccion(j) : j });
            return ruta.fulfill({ response: r, json: transformar(j, MODO) });
          } catch {
            return ruta.continue().catch(() => {});
          }
        },
      );

    // Entrar (la sesión vive en localStorage). Se vuelve a entrar si la sesión se pierde a mitad de la corrida (
    // el token de acceso dura 15 min y una corrida de 9 anchos dura más; si el refresco falla, el panel lleva a
    // «Entrar» y las rutas siguientes se omitían en silencio).
    const entrar = async (intento = 1) => {
      await page.goto(`${PANEL}/entrar`, { waitUntil: 'domcontentloaded' });
      // Lo que quede de una sesión perdida (tokens viejos) no debe decidir a dónde lleva «Entrar».
      await page.evaluate(() => localStorage.clear()).catch(() => {});
      await page.goto(`${PANEL}/entrar`, { waitUntil: 'domcontentloaded' });
      await page.locator('input[type=email], input[autocomplete=username]').first().fill(rol.correo);
      await page.locator('input[type=password]').first().fill(CLAVE);
      await page.locator('button[type=submit]').first().click();
      const dentro = await page
        .waitForURL(u => new URL(u).pathname.startsWith('/panel'), { timeout: 30000 })
        .then(() => true)
        .catch(() => false);
      if (!dentro && intento < 3) return entrar(intento + 1);
      if (!dentro) throw new Error(`No pude entrar como ${rol.nombre} (${rol.correo}): ¿segundo factor o clave distinta?`);
      await page.waitForSelector('nav.barra a[href^="/panel/"]', { state: 'attached', timeout: 20000 }).catch(() => {});
      await esperarQuieta(page);
    };
    await entrar();

    // Las rutas del menú de este rol (aunque el grupo esté plegado, el enlace está en el DOM).
    const delMenu = await page.$$eval('nav.barra a[href^="/panel"]', as =>
      [...new Set(as.map(a => a.getAttribute('href')))],
    );
    let rutas = [...new Set([...delMenu, ...EXTRA])];
    // MODO=campanas: siempre sus pantallas, aunque el rol no las tenga en el menú.
    if (MODO === 'campanas') rutas.push('/panel/campanas', '/panel/promociones');
    // Las secciones de «Inteligencia artificial».
    if (rutas.includes('/panel/ia')) {
      await page.goto(`${PANEL}/panel/ia`, { waitUntil: 'domcontentloaded' });
      await esperarQuieta(page);
      const ia = await page.$$eval('main a[href^="/panel/ia/"]', as => [...new Set(as.map(a => a.getAttribute('href').split('#')[0]))]);
      rutas.push(...ia);
    }
    rutas = [...new Set(rutas)].filter(r => !EXCLUIDAS.some(e => e.test(r))).filter(r => !FILTRO || FILTRO.test(r));
    console.log(`[${rol.nombre}] ${rutas.length} rutas × ${ANCHOS.length} anchos (modo ${MODO})`);

    const medirRuta = async (ruta, sufijo = '', capas = false) => {
      // Los «¿Cómo funciona?» y «Detalles» plegados se abren para medir también su contenido (abrirlos no escribe nada).
      await page.evaluate(() => document.querySelectorAll('main details, .cdk-overlay-pane details').forEach(d => (d.open = true)));
      for (const ancho of [...ANCHOS].sort((a, b) => b - a)) {
        await page.setViewportSize({ width: ancho, height: ALTO });
        await page.waitForTimeout(350);
        await page.evaluate(() => document.querySelectorAll('[data-desbordes-hallazgo]').forEach(e => e.removeAttribute('data-desbordes-hallazgo')));
        const hs = await page.evaluate(medirEnPagina, { ancho, movil: ancho <= 480, capas });
        const vista = ruta + sufijo;
        const nuevos = hs.map(h => ({ ...h, rol: rol.nombre, ruta: vista, modo: MODO })).filter(h => !ignorado(h));
        todos.push(...nuevos);
        const fallos = nuevos.filter(h => h.tipo !== 'scroll-interno');
        if (CAPTURAS === 'todas' || (CAPTURAS === 'fallos' && fallos.length)) {
          const archivo = `${rol.nombre}-${MODO}-${vista.replace(/^\/panel\/?/, '').replace(/[^a-z0-9]+/gi, '_') || 'inicio'}-${ancho}.png`;
          await page.evaluate(() =>
            document.querySelectorAll('[data-desbordes-hallazgo]').forEach(e => {
              e.dataset.desbordesMarca = e.style.outline || 'x';
              e.style.outline = '2px solid #e11d48';
              e.style.outlineOffset = '-1px';
            }),
          );
          await page.screenshot({ path: join(SALIDA, archivo), fullPage: false });
          await desmarcar(page);
          capturas.push(archivo);
        }
        const n = fallos.length;
        if (n) console.log(`  ${vista} @${ancho}: ${n} hallazgo(s)`);
      }
      await page.setViewportSize({ width: 1440, height: ALTO });
    };

    for (const ruta of rutas) {
      try {
        await page.goto(`${PANEL}${ruta}`, { waitUntil: 'domcontentloaded' });
        await esperarQuieta(page);
        if (new URL(page.url()).pathname.startsWith('/entrar')) {
          console.log(`  ${ruta}: la sesión se perdió; se vuelve a entrar`);
          await entrar();
          await page.goto(`${PANEL}${ruta}`, { waitUntil: 'domcontentloaded' });
          await esperarQuieta(page);
        }
        const final = new URL(page.url()).pathname + new URL(page.url()).search;
        if (!final.startsWith(ruta.split('?')[0])) {
          console.log(`  ${ruta}: redirige a ${final}, se omite`);
          continue;
        }
        await medirRuta(ruta);
        if (APERTURAS_ACTIVAS)
          for (const a of APERTURAS.filter(x => x.ruta.test(ruta))) {
            let boton = page.locator(a.selector);
            if (a.texto) boton = boton.filter({ hasText: a.texto });
            boton = boton.first();
            if (!(await boton.count()) || !(await boton.isVisible().catch(() => false))) continue;
            await boton.click({ timeout: 3000 }).catch(() => {});
            await esperarQuieta(page);
            const ahora = new URL(page.url()).pathname + new URL(page.url()).search;
            if (await page.locator('.cdk-overlay-pane').count()) await medirRuta(ruta, ` {${a.nombre}}`, true);
            else if (ahora !== ruta) await medirRuta(ahora, ` {${a.nombre}}`);
            await page.keyboard.press('Escape');
            await page.goto(`${PANEL}${ruta}`, { waitUntil: 'domcontentloaded' });
            await esperarQuieta(page);
          }
        if (!PESTANAS) continue;
        const pestanas = await page.$$eval('main [role=tab]:not([aria-selected=true]):not([aria-disabled=true])', ts =>
          ts.map(t => (t.innerText || t.getAttribute('aria-label') || '').trim()).filter(Boolean),
        );
        for (const nombre of pestanas.slice(0, 10)) {
          const t = page.locator('main [role=tab]', { hasText: nombre }).first();
          if (!(await t.count())) continue;
          await t.click({ timeout: 3000 }).catch(() => {});
          await esperarQuieta(page);
          await medirRuta(ruta, ` [${nombre.replace(/\s+/g, ' ').slice(0, 30)}]`);
        }
      } catch (e) {
        console.log(`  ${ruta}: error ${String(e.message).split('\n')[0]}`);
      }
    }
    await ctx.close();
  }
} finally {
  await navegador.close();
}

// Informe: se agrupa por rol, vista, tipo y selector (un mismo fallo en muchas filas de una tabla cuenta una vez).
const grupos = new Map();
for (const h of todos) {
  const k = [h.rol, h.ruta, h.tipo, h.selector].join('|');
  const g = grupos.get(k) ?? { ...h, anchos: new Set(), veces: 0, ejemplos: new Set() };
  g.anchos.add(h.ancho);
  g.veces++;
  if (g.ejemplos.size < 2) g.ejemplos.add(`${h.texto ? `«${h.texto.slice(0, 40)}» ` : ''}${h.detalle}`);
  grupos.set(k, g);
}
const filas = [...grupos.values()]
  .map(g => ({ rol: g.rol, ruta: g.ruta, tipo: g.tipo, selector: g.selector, anchos: [...g.anchos].sort((a, b) => a - b), veces: g.veces, ejemplos: [...g.ejemplos] }))
  .sort((a, b) => a.ruta.localeCompare(b.ruta) || a.tipo.localeCompare(b.tipo));
const fallos = filas.filter(f => f.tipo !== 'scroll-interno');
const sello = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
writeFileSync(join(SALIDA, `desbordes-${MODO}-${sello}.json`), JSON.stringify({ panel: PANEL, modo: MODO, anchos: ANCHOS, roles: ROLES.map(r => r.nombre), filas, capturas }, null, 2));
const md = [
  `# Desbordes del panel (${MODO}) — ${sello}`,
  '',
  `Panel ${PANEL} · roles ${ROLES.map(r => r.nombre).join(', ')} · anchos ${ANCHOS.join(', ')} · ${fallos.length} fallos y ${filas.length - fallos.length} avisos.`,
  '',
  '| Rol | Vista | Anchos | Tipo | Elemento | Ejemplo |',
  '|---|---|---|---|---|---|',
  ...filas.map(f => `| ${f.rol} | ${f.ruta} | ${f.anchos.join(', ')} | ${f.tipo} | \`${f.selector.replace(/\|/g, '/')}\` | ${f.ejemplos.join(' · ').replace(/\|/g, '/')} |`),
];
writeFileSync(join(SALIDA, `desbordes-${MODO}-${sello}.md`), md.join('\n') + '\n');
console.log(`\n${fallos.length} fallos, ${filas.length - fallos.length} avisos. Informe: ${join(SALIDA, `desbordes-${MODO}-${sello}.md`)}`);
process.exit(fallos.length ? 1 : 0);
