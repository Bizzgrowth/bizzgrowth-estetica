// Revisa «Inteligencia artificial → Probar» (compilación demo-ia, IaFalso) a 390 y 1280 px: sin desplazamiento horizontal,
// letra de las burbujas igual a la del panel, sin bordes pesados, caja sin altura fija que corte. Deja una captura por ancho.
// Uso: node probar-estilos.cjs <dist/demo-ia/browser> <carpeta de capturas> <sufijo: antes|despues>
process.env.CAPTURAS_SILENCIO = '1';
const c = require('./capturas-menu-ia.cjs');
const [, , DIST, SALIDA, SUFIJO = 'despues'] = process.argv;
c.configurar(require('node:path').resolve(DIST), require('node:path').resolve(SALIDA));

const MENSAJES = [
  'hola, me interesa la corte de cabello',
  'cuánto cuesta',
  'quiero hablar con una persona',
  'me llamo Ana Maria Fernanda de los Angeles Rodriguez Gutierrez 1234567890',
  'precio corte AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
];

(async () => {
  await new Promise((ok) => c.servidor.listen(4311, '127.0.0.1', ok));
  const nav = await c.chromium.launch();
  let fallos = 0;
  for (const [nombre, w, h] of [['celular', 390, 844], ['escritorio', 1280, 800]]) {
    const ctx = await c.abrir(nav, c.PERMISOS, 'admin', { width: w, height: h });
    const p = await ctx.newPage();
    await p.goto(`${c.BASE}/panel/ia/probar`);
    p.on('pageerror', (e) => console.log('error de página:', e.message.slice(0, 300)));
    await p.waitForSelector('[data-mensaje]', { timeout: 15000 }).catch(async (e) => { console.log(p.url(), (await p.innerText('body')).slice(0, 300)); throw e; });
    for (const m of MENSAJES) {
      await p.fill('[data-mensaje]', m);
      await p.click('[data-enviar]');
      await p.waitForFunction((n) => document.querySelectorAll('[data-mensaje-cliente]').length >= n && !document.querySelector('[data-escribiendo]'), MENSAJES.indexOf(m) + 1, { timeout: 15000 });
    }
    await p.waitForTimeout(400);
    const r = await p.evaluate(() => {
      const ancho = window.innerWidth;
      const cuerpoPx = parseFloat(getComputedStyle(document.querySelector('.ia-suave, .campo__pista') || document.body).fontSize);
      const burb = [...document.querySelectorAll('.chat__burbuja')];
      const chat = document.querySelector('[data-chat]');
      const cr = chat.getBoundingClientRect();
      const fuera = [];
      for (const el of document.querySelectorAll('body *')) {
        const b = el.getBoundingClientRect();
        if (b.width && (b.right > ancho + 1 || b.left < -1) && !el.closest('#franja-ejemplo,#franja-ejemplo-abajo')) fuera.push(el.tagName + '.' + el.className);
      }
      // Burbujas que se montan una sobre otra.
      let montadas = 0;
      for (let i = 1; i < burb.length; i++) { const a = burb[i - 1].getBoundingClientRect(), b = burb[i].getBoundingClientRect(); if (b.top < a.bottom - 1) montadas++; }
      const desborda = burb.filter((b) => b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().right > cr.right + 1).length;
      // Alguno de los dos extremos: el que más se desplaza de lado en el documento o en cualquier contenedor.
      let lateral = document.documentElement.scrollWidth > ancho + 1;
      for (const el of document.querySelectorAll('body *')) { const s = getComputedStyle(el); if (/(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 1 && el.clientWidth) lateral = true; }
      return {
        ancho, lateral, fuera: fuera.slice(0, 5), montadas, desborda,
        fuentePanelPx: cuerpoPx,
        fuentesBurbujasPx: [...new Set(burb.map((b) => parseFloat(getComputedStyle(b).fontSize)))],
        bordesBurbujasPx: [...new Set(burb.map((b) => getComputedStyle(b).borderTopWidth + ' ' + getComputedStyle(b).borderTopColor))],
        alineaciones: [...new Set(burb.map((b) => getComputedStyle(b).alignSelf + '/' + getComputedStyle(b).textAlign))],
        chatAlto: Math.round(cr.height), chatScrollAlto: chat.scrollHeight, chatOverflowY: getComputedStyle(chat).overflowY, chatMaxAlto: getComputedStyle(chat).maxHeight,
        burbujas: burb.length,
      };
    });
    console.log(nombre, JSON.stringify(r));
    const bien = !r.lateral && !r.fuera.length && !r.montadas && !r.desborda && r.fuentesBurbujasPx.every((f) => Math.abs(f - r.fuentePanelPx) <= 2.5);
    if (!bien) { fallos++; console.log('  -> REVISAR', nombre); }
    await c.captura(p, `probar-${nombre}-${SUFIJO}.png`, { ancho: w, alto: h });
    await ctx.close();
  }
  await nav.close();
  c.servidor.close();
  process.exit(fallos ? 1 : 0);
})();
