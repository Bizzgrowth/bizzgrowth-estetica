#!/usr/bin/env node
// cuánto tarda el panel en pintar Leads, Pipeline y Dashboard con mucho volumen, y cuánto
// bloquea el hilo principal. Contra el panel COMPILADO (`ng build --configuration production`) servido con
// `servir-panel.mjs`, que reenvía /api a una API local sembrada con `backend/scripts/rendimiento/sembrar.ts`.
//
// Por pantalla y repetición (REPETICIONES, 5 por defecto; la primera de cada pantalla calienta y no cuenta):
//   listo ms     desde que se pide la ruta hasta que se ve lo que la pantalla promete (la primera tarjeta de
//                lead, la última columna del tablero con tarjetas, la cifra de leads del Dashboard)
//   tareas largas número y suma (ms) de las tareas de más de 50 ms del hilo principal (PerformanceObserver
//                «longtask») en ese tiempo y 1 s más
//   API kB       lo que trajeron las peticiones a /api (sin comprimir: así lo deja el servidor local)
//   nodos        elementos del DOM al terminar
// y, en Leads, «buscar ms»: de escribir un apellido en «Buscar» a ver el resultado.
//
// Uso: node frontend-crm/scripts/rendimiento.mjs  (PANEL=http://127.0.0.1:4420, CORREO, CLAVE; SALIDA_JSON=ruta)
// Solo lee: no pulsa nada que escriba.

import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

function cargarPlaywright() {
  const candidatos = [process.env.PLAYWRIGHT_DIR, process.cwd()];
  try {
    candidatos.push(execSync('npm root -g', { encoding: 'utf8' }).trim());
  } catch {
    /* sin npm global */
  }
  for (const c of candidatos.filter(Boolean)) {
    try {
      return createRequire(join(c, 'package.json'))('playwright');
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
const PANEL = (process.env.PANEL ?? 'http://127.0.0.1:4420').replace(/\/$/, '');
const CORREO = process.env.CORREO ?? 'admin@crm.local';
const CLAVE = process.env.CLAVE ?? 'Cambiar-local-12';
const REPETICIONES = Number(process.env.REPETICIONES ?? 5);

const PANTALLAS = [
  { nombre: 'Leads (lista)', ruta: '/panel/leads', listo: '[data-tarjeta-lead]' },
  { nombre: 'Pipeline (tablero «Contact center»)', ruta: '/panel/pipeline-asesoras', listo: '[data-prueba="columna"]:last-of-type [data-prueba="tarjeta"]' },
  { nombre: 'Dashboard', ruta: '/panel', listo: '[data-cifra="leads"] .cifra__valor' },
];

const mediana = valores => {
  const o = [...valores].sort((a, b) => a - b);
  return o.length ? o[Math.floor((o.length - 1) / 2)] : null;
};

async function main() {
  const navegador = await chromium.launch();
  const contexto = await navegador.newContext({ viewport: { width: 1440, height: 900 } });
  // Tareas largas desde el primer script de cada documento.
  await contexto.addInitScript(() => {
    window.__largas = [];
    try {
      new PerformanceObserver(lista => {
        for (const e of lista.getEntries()) window.__largas.push({ inicio: e.startTime, ms: e.duration });
      }).observe({ type: 'longtask', buffered: true });
    } catch {
      /* sin soporte */
    }
  });
  const pagina = await contexto.newPage();
  let bytesApi = 0;
  // El CRM limita las peticiones por origen y minuto (`backend/src/nucleo/limitador.ts`): con pocas restantes se
  // espera a la ventana siguiente entre cargas, fuera de la medición, para no medir respuestas 429.
  let restantes = 100;
  pagina.on('response', async r => {
    if (!r.url().includes('/api/')) return;
    const quedan = Number(r.headers()['x-ratelimit-restantes']);
    if (Number.isFinite(quedan)) restantes = Math.min(restantes, quedan);
    if (r.status() === 429) console.error(`429 en ${r.url()}: la medición no vale, sube la espera.`);
    try {
      bytesApi += (await r.body()).length;
    } catch {
      /* redirección o sin cuerpo */
    }
  });

  await pagina.goto(`${PANEL}/entrar`, { waitUntil: 'domcontentloaded' });
  await pagina.locator('input[type=email], input[autocomplete=username]').first().fill(CORREO);
  await pagina.locator('input[type=password]').first().fill(CLAVE);
  await pagina.locator('button[type=submit]').first().click();
  await pagina.waitForURL(/\/panel/, { timeout: 30000 });
  await pagina.waitForLoadState('networkidle').catch(() => {});

  const filas = [];
  for (const p of PANTALLAS) {
    const medidas = [];
    for (let i = 0; i <= REPETICIONES; i++) {
      // Navegación completa: así cada vuelta empieza sin caché de datos del panel (vive en memoria).
      if (restantes < 50) await pagina.waitForTimeout(61_000);
      restantes = 100;
      bytesApi = 0;
      const inicio = Date.now();
      await pagina.goto(`${PANEL}${p.ruta}`, { waitUntil: 'commit' });
      await pagina.locator(p.listo).first().waitFor({ state: 'visible', timeout: 60000 });
      const listo = Date.now() - inicio;
      await pagina.waitForTimeout(1000);
      const datos = await pagina.evaluate(() => ({
        largas: window.__largas ?? [],
        nodos: document.getElementsByTagName('*').length,
        heap: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
      }));
      let buscar = null;
      if (p.ruta === '/panel/leads') {
        const campo = pagina.locator('[data-buscar]');
        const antes = await pagina.locator('[data-tarjeta-lead] h2').first().textContent();
        const apellido = (antes ?? '').trim().split(/\s+/)[1] ?? 'Gómez';
        const t0 = Date.now();
        await campo.fill(apellido.slice(0, 4));
        await pagina.waitForFunction(
          aguja => {
            const nombres = [...document.querySelectorAll('[data-tarjeta-lead] h2')].map(h => h.textContent ?? '');
            return nombres.length > 0 && nombres.every(n => n.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().includes(aguja));
          },
          apellido.slice(0, 4).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(),
          { timeout: 30000 },
        );
        buscar = Date.now() - t0;
      }
      if (i === 0) continue; // calentamiento
      medidas.push({
        listo,
        largas: datos.largas.length,
        largasMs: Math.round(datos.largas.reduce((s, e) => s + e.ms, 0)),
        maxLarga: Math.round(Math.max(0, ...datos.largas.map(e => e.ms))),
        apiKB: Math.round(bytesApi / 1024),
        nodos: datos.nodos,
        heap: datos.heap,
        buscar,
      });
    }
    filas.push({
      nombre: p.nombre,
      listo: mediana(medidas.map(m => m.listo)),
      largas: mediana(medidas.map(m => m.largas)),
      largasMs: mediana(medidas.map(m => m.largasMs)),
      maxLarga: mediana(medidas.map(m => m.maxLarga)),
      apiKB: mediana(medidas.map(m => m.apiKB)),
      nodos: mediana(medidas.map(m => m.nodos)),
      heap: mediana(medidas.map(m => m.heap)),
      buscar: p.ruta === '/panel/leads' ? mediana(medidas.map(m => m.buscar)) : null,
    });
  }
  await navegador.close();

  const md = [
    `Medianas de ${REPETICIONES} cargas por pantalla (más 1 de calentamiento), 1440×900, ${new Date().toISOString()}, ${PANEL}`,
    '',
    '| Pantalla | Listo ms | Tareas largas | Suma tareas largas ms | Tarea más larga ms | API kB | Nodos DOM | Heap MB | Buscar ms |',
    '|---|---|---|---|---|---|---|---|---|',
    ...filas.map(f => `| ${f.nombre} | ${f.listo} | ${f.largas} | ${f.largasMs} | ${f.maxLarga} | ${f.apiKB} | ${f.nodos} | ${f.heap ?? '—'} | ${f.buscar ?? '—'} |`),
  ].join('\n');
  console.log(md);
  if (process.env.SALIDA_JSON) writeFileSync(process.env.SALIDA_JSON, JSON.stringify(filas, null, 2));
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
