// Overlays apilados en el panel real: Agenda → clic en una cita (panel lateral) → «Cancelar cita» (confirmación
// abierta desde el panel). Comprueba con `elementFromPoint` que la confirmación queda encima del panel y tiene el
// foco, y que el aviso emergente que sale al confirmar se ve encima de lo que quede abierto. Guarda capturas del
// caso apilado a cada ancho.
//
// Sirve el panel COMPILADO (`ng build`) y responde a la API con datos inventados ([EJEMPLO]): no toca ningún
// backend ni escribe nada. Pinta la franja «DATOS DE EJEMPLO».
//
// Uso: node e2e/capas-overlays/apilado.cjs <carpeta de salida> [anchos=1440,375] [navegador=chromium|firefox|webkit]
// Playwright: PLAYWRIGHT_DIR (carpeta con node_modules/playwright) o el global (`npm root -g`); NAVEGADOR_RUTA, opcional.
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { createRequire } = require('node:module');
const { execSync } = require('node:child_process');

const raiz = process.env.PLAYWRIGHT_DIR ?? execSync('npm root -g').toString().trim();
const playwright = createRequire(path.join(raiz, 'noop.js'))('playwright');

const [, , SALIDA = '.', ANCHOS_TXT = '1440,375', NAVEGADOR = 'chromium'] = process.argv;
const ANCHOS = ANCHOS_TXT.split(',').map(Number);
const DIST = path.resolve(__dirname, '../../frontend-crm/dist/crm-negocio/browser');
fs.mkdirSync(SALIDA, { recursive: true });

const PERMISOS = ['cita:leer', 'cita:eliminar', 'cliente:leer', 'lead:leer'];
const MINUTO = 60_000;

/** Hoy en Bogotá a las 10:00, más unos minutos: dentro del horario visible del calendario a cualquier hora. */
function cita(id, profesionalId, estado, minutosDesdeLasDiez) {
  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
  const inicio = new Date(new Date(`${hoy}T10:00:00-05:00`).getTime() + minutosDesdeLasDiez * MINUTO);
  return {
    id,
    profesionalId,
    clienteId: `p-${id}`,
    clienteNombre: `Cliente ${id} [EJEMPLO]`,
    tipo: 'asesoria',
    motivo: 'Asesoría [EJEMPLO]',
    inicio: inicio.toISOString(),
    fin: new Date(inicio.getTime() + 30 * MINUTO).toISOString(),
    estado,
    llegadaEn: null,
    atencionCerradaEn: null,
    confirmadaVia: null,
    confirmoClienteEn: null,
  };
}

function profesional(id, nombre, citas) {
  return {
    id,
    nombre,
    especialidades: [],
    foto: null,
    color: '#0072A4',
    iniciales: nombre.slice(0, 2).toUpperCase(),
    intervaloMinutos: 30,
    franjas: [0, 1, 2, 3, 4, 5, 6].map(diaSemana => ({ diaSemana, horaInicio: '06:00', horaFin: '22:00' })),
    bloqueos: [],
    citas,
  };
}

function calendario(desde, hasta) {
  return {
    desde,
    hasta,
    horario: { inicio: '06:00', fin: '22:00' },
    profesionales: [
      profesional('e-1', 'Profesional Uno [EJEMPLO]', [cita('c-1', 'e-1', 'propuesta', 60)]),
      profesional('e-2', 'Profesional Dos [EJEMPLO]', [cita('c-2', 'e-2', 'confirmada_local', 120)]),
    ],
    bloqueosNegocio: [],
    reservasIa: [],
  };
}

function jwt() {
  const b = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'none' })}.${b({ sub: 'u-demo', exp: Math.floor(Date.now() / 1000) + 3600 })}.firma`;
}

/** El panel compilado, con la ruta de Angular de reserva (index.html). */
function servir() {
  const tipos = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webp': 'image/webp' };
  const servidor = http.createServer((req, res) => {
    const ruta = decodeURIComponent(new URL(req.url, 'http://local').pathname);
    let archivo = path.join(DIST, path.normalize(ruta));
    if (!archivo.startsWith(DIST) || !fs.existsSync(archivo) || fs.statSync(archivo).isDirectory()) archivo = path.join(DIST, 'index.html');
    res.writeHead(200, { 'content-type': tipos[path.extname(archivo)] ?? 'application/octet-stream' });
    fs.createReadStream(archivo).pipe(res);
  });
  return new Promise(resolver => servidor.listen(0, '127.0.0.1', () => resolver(servidor)));
}

const desconocidas = new Set();

async function contexto(navegador, ancho) {
  const ctx = await navegador.newContext({ viewport: { width: ancho, height: ancho < 800 ? 812 : 900 }, locale: 'es-CO', timezoneId: 'America/Bogota', hasTouch: ancho < 800, reducedMotion: 'reduce' });
  await ctx.addInitScript(token => {
    localStorage.setItem('crm.accessToken', token);
    localStorage.setItem('crm.refreshToken', 'refresco-demo');
    localStorage.setItem('crm.cuentaId', 'cuenta-demo');
    localStorage.setItem('crm.agenda.vista', 'dia');
    document.addEventListener('DOMContentLoaded', () => {
      const d = document.createElement('div');
      d.textContent = 'DATOS DE EJEMPLO';
      d.style.cssText = 'position:fixed;left:0;right:0;top:0;height:16px;z-index:1;background:#9a3412;color:#fff;font:700 11px/16px system-ui,sans-serif;letter-spacing:.06em;text-align:center;pointer-events:none;opacity:.85';
      document.body.appendChild(d);
    });
  }, jwt());
  await ctx.route('**/api/**', async ruta => {
    const url = new URL(ruta.request().url());
    const p = url.pathname.replace(/^.*\/api\//, '');
    const metodo = ruta.request().method();
    const json = (cuerpo, estado = 200) => ruta.fulfill({ status: estado, contentType: 'application/json', body: JSON.stringify(cuerpo) });
    if (p === 'sesion/yo') {
      return json({
        usuario: { id: 'u-demo', nombreCompleto: 'Persona de Prueba', nombreCorto: 'Persona', email: 'demo@ejemplo.invalid', rol: 'recepcion', cuentaId: 'cuenta-demo', estado: 'activo', permisos: PERMISOS, foto: null, soloLectura: false },
        cuentaActiva: { id: 'cuenta-demo', nombre: 'Negocio [EJEMPLO]', zonaHoraria: 'America/Bogota', estado: 'activa' },
        soloLectura: false,
      });
    }
    if (p === 'mfa') return json({ estado: 'activo', obligatorio: false, codigosDisponibles: 8, accesoRestringido: false });
    if (p === 'agenda/calendario') return json(calendario(url.searchParams.get('desde'), url.searchParams.get('hasta')));
    if (p === 'agenda/resumen') return json({ desde: url.searchParams.get('desde'), hasta: url.searchParams.get('hasta'), dias: [] });
    if (/^agenda\/citas\/[^/]+\/transicion$/.test(p) && metodo === 'POST') return json({ ...cita('c-1', 'e-1', 'cancelada', 60) });
    desconocidas.add(`${metodo} ${p}`);
    if (metodo === 'GET') return json({ items: [] });
    return json({ codigo: 'no_encontrado', mensaje: 'Sin datos de ejemplo.', detalles: [], solicitudId: null }, 404);
  });
  return ctx;
}

/** Qué hay encima en el centro de un elemento, y si el foco está dentro de un contenedor. */
async function medir(pagina, selectorObjetivo, selectorContenedor) {
  return pagina.evaluate(
    ([objetivo, contenedor]) => {
      const el = document.querySelector(objetivo);
      if (!el) return { existe: false };
      const r = el.getBoundingClientRect();
      const arriba = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const caja = el.closest(contenedor);
      return {
        existe: true,
        encima: !!arriba && el.contains(arriba),
        queHayEncima: arriba ? `${arriba.tagName.toLowerCase()}.${[...arriba.classList].join('.')}` : null,
        foco: !!caja && caja.contains(document.activeElement),
      };
    },
    [selectorObjetivo, selectorContenedor],
  );
}

(async () => {
  const servidor = await servir();
  const base = `http://127.0.0.1:${servidor.address().port}`;
  // NAVEGADOR_RUTA: el ejecutable, si el de esta versión de Playwright no está descargado.
  const navegador = await playwright[NAVEGADOR].launch(process.env.NAVEGADOR_RUTA ? { executablePath: process.env.NAVEGADOR_RUTA } : {});
  const fallos = [];
  const comprobar = (condicion, texto) => {
    console.log(`${condicion ? 'ok   ' : 'FALLO'} ${texto}`);
    if (!condicion) fallos.push(texto);
  };
  try {
    for (const ancho of ANCHOS) {
      const ctx = await contexto(navegador, ancho);
      const pagina = await ctx.newPage();
      await pagina.goto(`${base}/panel/agenda`, { waitUntil: 'networkidle' });
      await pagina.waitForFunction(() => !document.querySelector('app-bienvenida'), null, { timeout: 15000 }).catch(() => {});

      // 1. Panel lateral: el detalle de la cita.
      await pagina.locator('[data-cita-id="c-1"], [data-cita="c-1"]').first().click({ timeout: 10000 }).catch(async () => {
        await pagina.getByText('Cliente c-1 [EJEMPLO]').first().click();
      });
      await pagina.waitForSelector('.crm-panel-lateral app-panel-cita', { timeout: 10000 });
      await pagina.waitForTimeout(400);
      const panel = await medir(pagina, '.crm-panel-lateral [data-correccion="cancelada"]', '.crm-panel-lateral');
      comprobar(panel.existe && panel.encima, `${ancho}: el panel lateral se ve encima de la agenda (${panel.queHayEncima})`);
      await pagina.screenshot({ path: path.join(SALIDA, `${NAVEGADOR}-${ancho}-1-panel-lateral.png`) });

      // 2. Confirmación abierta desde el panel lateral.
      await pagina.locator('.crm-panel-lateral [data-correccion="cancelada"]').click();
      await pagina.waitForSelector('app-confirmar-dialog [data-prueba="aceptar-confirmar"]', { timeout: 10000 });
      await pagina.waitForTimeout(400);
      const confirmar = await medir(pagina, 'app-confirmar-dialog [data-prueba="aceptar-confirmar"]', 'mat-dialog-container:has(app-confirmar-dialog)');
      comprobar(confirmar.encima, `${ancho}: la confirmación queda encima del panel lateral (${confirmar.queHayEncima})`);
      comprobar(confirmar.foco, `${ancho}: la confirmación tiene el foco`);
      const tapado = await medir(pagina, '.crm-panel-lateral [data-correccion="liberada"]', '.crm-panel-lateral');
      comprobar(!tapado.encima, `${ancho}: el panel lateral ya no recibe clics mientras se confirma (${tapado.queHayEncima})`);
      await pagina.screenshot({ path: path.join(SALIDA, `${NAVEGADOR}-${ancho}-2-confirmacion-sobre-panel.png`) });

      // 3. Confirmar: el aviso emergente se ve encima de lo que quede abierto.
      await pagina.locator('app-confirmar-dialog [data-prueba="aceptar-confirmar"]').click();
      await pagina.waitForSelector('app-toast .toast-container', { timeout: 10000 });
      await pagina.waitForTimeout(300);
      const aviso = await medir(pagina, 'app-toast .toast-container', 'app-toast');
      comprobar(aviso.encima, `${ancho}: el aviso emergente se ve encima (${aviso.queHayEncima})`);
      await pagina.screenshot({ path: path.join(SALIDA, `${NAVEGADOR}-${ancho}-3-aviso.png`) });
      await ctx.close();
    }
  } finally {
    await navegador.close();
    servidor.close();
  }
  if (desconocidas.size) console.log(`API sin datos de ejemplo (respondidas vacías): ${[...desconocidas].sort().join(', ')}`);
  if (fallos.length) {
    console.log(`${fallos.length} fallo(s).`);
    process.exit(1);
  }
  console.log('Todo en orden.');
})();
