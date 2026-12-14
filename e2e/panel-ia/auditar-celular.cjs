// Revisa la categoría «Inteligencia artificial» en 360x740, 390x844, 768x1024 y 1280x800 (compilación demo-ia):
// sin desplazamiento horizontal, botones enteros y pulsables (44 px en el celular), y guardar y publicar de verdad.
// Con CAPTURAS=<carpeta>, guarda una captura a 390 px de cada sección.
// Uso: node auditar-celular.cjs <dist/demo-ia/browser> [salida.json]
process.env.CAPTURAS_SILENCIO = '1';
const path = require('node:path');
const fs = require('node:fs');
const c = require('./capturas-menu-ia.cjs');

const [, , DIST, SALIDA_JSON] = process.argv;
const CAPTURAS = process.env.CAPTURAS || null;
c.configurar(DIST, CAPTURAS || path.join(__dirname, 'capturas-celular'));

const TAMANOS = [
  { width: 360, height: 740 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1280, height: 800 },
];

const SECCIONES = [
  ['comportamiento'],
  ['protocolos-del-agente'],
  ['responsables'],
  ['datos-para-agendar'],
  ['conocimiento-del-negocio'],
  ['asesoria'],
  ['preguntas-sin-respuesta'],
  ['horarios'],
  ['voz'],
  ['solicitudes-de-datos'],
  ['modelo-y-proteccion'],
  ['proveedores-y-claves'],
  ['que-ve-el-agente', async (p) => { await p.click('[data-generar]'); await p.waitForSelector('[data-bloque-instrucciones]'); }],
  ['que-ve-el-agente?vista=prompt', async (p) => { await p.waitForSelector('[data-prueba="version"]'); }],
  ['que-hizo-el-agente', async (p) => { await p.fill('[data-conversacion]', '1024'); await p.click('[data-ver]'); await p.waitForSelector('[data-traza]'); }],
  ['que-hizo-el-agente?vista=respuestas', async (p) => { await p.waitForSelector('[data-prueba="respuesta"]'); }],
  ['probar'],
  ['historial-de-versiones'],
];

/** Medidas de la pantalla: desplazamiento horizontal, lo que se sale y los botones. */
async function medir(pagina, celular) {
  return pagina.evaluate((celular) => {
    const ancho = window.innerWidth;
    const desc = (el) => {
      const cl = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean).slice(0, 2).join('.') : '';
      const d = Object.keys(el.dataset || {})[0];
      return `${el.tagName.toLowerCase()}${cl ? '.' + cl : ''}${d ? `[data-${d.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())}]` : ''}`;
    };
    // Lo que desplaza de lado: la página o cualquier contenedor del panel con overflow-x que no sea a propósito.
    const desplazables = [];
    for (const el of document.querySelectorAll('body *')) {
      const s = getComputedStyle(el);
      if (el.scrollWidth > el.clientWidth + 1 && /(auto|scroll)/.test(s.overflowX) && el.clientWidth > 0) {
        if (el.closest('[data-desplaza-a-proposito]')) continue;
        desplazables.push(`${desc(el)} ${el.scrollWidth}>${el.clientWidth}`);
      }
    }
    const fuera = [];
    for (const el of document.querySelectorAll('.ia-marco *')) {
      const r = el.getBoundingClientRect();
      if (r.width && r.right > ancho + 1 && !el.closest('[data-desplaza-a-proposito]') && getComputedStyle(el).position !== 'fixed') fuera.push(`${desc(el)} right=${Math.round(r.right)}`);
    }
    const botones = [];
    const visibleYEntero = (el) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      return { ok: r.left >= -1 && r.right <= ancho + 1, alto: Math.round(r.height), r };
    };
    for (const el of document.querySelectorAll('.ia-marco button, .ia-marco a.ia-boton, .ia-marco select, .ia-marco [role="tab"]')) {
      if (el.closest('[data-desplaza-a-proposito]') || el.closest('.ia-menu')) continue;
      const v = visibleYEntero(el);
      if (!v) continue;
      const bajo = celular && v.alto < 44 && !el.classList.contains('ia-enlace') && !el.classList.contains('ayuda__boton');
      if (!v.ok || bajo) botones.push(`${desc(el)} «${(el.textContent || '').trim().slice(0, 28)}» alto=${v.alto}${v.ok ? '' : ' (cortado)'}`);
    }
    // La barra del borrador: estado, Historial, Descartar y Publicar, a la vista.
    const barra = {};
    for (const [n, sel] of [['historial', '[data-ir-historial]'], ['descartar', '[data-descartar]'], ['publicar', '[data-publicar]']]) {
      const el = document.querySelector(sel);
      if (!el) { barra[n] = 'no está'; continue; }
      const r = el.getBoundingClientRect();
      barra[n] = r.width && r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= ancho ? `ok ${Math.round(r.height)}px` : `fuera de la vista (${Math.round(r.top)},${Math.round(r.left)})`;
    }
    const menu = document.querySelector('[data-menu-ia]');
    const selector = document.querySelector('[data-selector-seccion]');
    const rm = menu ? menu.getBoundingClientRect() : null;
    return {
      ancho,
      paginaScrollWidth: document.documentElement.scrollWidth,
      sinDesplazamiento: document.documentElement.scrollWidth <= ancho,
      desplazables: desplazables.slice(0, 6),
      fuera: fuera.slice(0, 6),
      botones: botones.slice(0, 8),
      barra,
      menuVisible: !!(rm && rm.width && rm.height),
      menuAlto: rm ? Math.round(rm.height) : 0,
      selector: selector ? { visible: !!selector.getBoundingClientRect().width, valor: selector.value } : null,
    };
  }, celular);
}

/** Guardar y publicar de verdad (backend falso de la compilación demo-ia). */
async function guardarYPublicar(pagina) {
  await pagina.goto(`${c.BASE}/panel/ia/comportamiento`);
  await pagina.waitForSelector('textarea');
  const campo = pagina.locator('textarea').first();
  await campo.fill('Eres el asistente del negocio [EJEMPLO], escrito desde el celular.');
  await pagina.locator('[data-guardar]').first().click();
  await pagina.waitForSelector('[data-estado-borrador="cambios"]', { timeout: 8000 });
  await pagina.locator('[data-publicar]').click();
  await pagina.waitForSelector('[data-lista-cambios]', { timeout: 8000 });
  await pagina.locator('#ia-nota').fill('Desde el celular');
  await pagina.locator('[data-confirmar-publicar]').click();
  await pagina.waitForSelector('[data-estado-borrador="al-dia"]', { timeout: 8000 });
  return 'ok';
}

(async () => {
  await new Promise((ok) => c.servidor.listen(4311, '127.0.0.1', ok));
  const navegador = await c.chromium.launch();
  const resultado = [];
  try {
    for (const tam of TAMANOS.filter((t) => !process.env.SOLO_ANCHO || t.width === Number(process.env.SOLO_ANCHO))) {
      const celular = tam.width < 768;
      const ctx = await c.abrir(navegador, c.PERMISOS, 'admin', tam);
      const pagina = await ctx.newPage();
      pagina.on('pageerror', (e) => console.log('error de página:', e.message.slice(0, 200)));
      for (const [ruta, preparar] of SECCIONES) {
        await pagina.goto(`${c.BASE}/panel/ia/${ruta}`);
        await pagina.waitForSelector('.ia-contenido > *:not(router-outlet)', { timeout: 15000 });
        await pagina.waitForTimeout(600);
        if (preparar) await preparar(pagina);
        await pagina.waitForTimeout(300);
        const m = await medir(pagina, celular);
        resultado.push({ tam: `${tam.width}x${tam.height}`, ruta, ...m });
        const problemas = !m.sinDesplazamiento || m.desplazables.length || m.fuera.length || m.botones.length || Object.values(m.barra).some((v) => !String(v).startsWith('ok'));
        console.log(`${problemas ? 'MAL' : 'ok '} ${tam.width}x${tam.height} ${ruta}${problemas ? ' ' + JSON.stringify({ sw: m.paginaScrollWidth, d: m.desplazables, f: m.fuera, b: m.botones, barra: m.barra }) : ''}`);
        if (CAPTURAS && tam.width === 390) {
          const nombre = `${String(SECCIONES.findIndex((s) => s[0] === ruta) + 1).padStart(2, '0')}-${ruta.replace(/\?vista=/, '-')}.png`;
          await c.captura(pagina, nombre, { ancho: tam.width, alto: tam.height });
        }
      }
      try {
        const r = await guardarYPublicar(pagina);
        resultado.push({ tam: `${tam.width}x${tam.height}`, ruta: 'guardar-y-publicar', resultado: r });
        console.log(`ok  ${tam.width}x${tam.height} guardar y publicar`);
      } catch (e) {
        resultado.push({ tam: `${tam.width}x${tam.height}`, ruta: 'guardar-y-publicar', resultado: e.message.slice(0, 200) });
        console.log(`MAL ${tam.width}x${tam.height} guardar y publicar: ${e.message.slice(0, 200)}`);
        if (CAPTURAS) await pagina.screenshot({ path: path.join(CAPTURAS, `_fallo-publicar-${tam.width}.png`) });
      }
      await ctx.close();
    }
  } finally {
    await navegador.close();
    c.servidor.close();
  }
  if (SALIDA_JSON) fs.writeFileSync(SALIDA_JSON, JSON.stringify(resultado, null, 2));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
