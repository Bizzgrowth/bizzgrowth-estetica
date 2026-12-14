#!/usr/bin/env node
// Capturas de las pantallas más usadas del panel a varios anchos.
//
// Para comparar «antes» y «después» de un cambio visual: entra con el rol admin, abre cada pantalla, espera a
// que se quede quieta y guarda una captura de la ventana (no de la página entera) por pantalla y ancho.
// Campañas y Promociones van con los datos simulados de MODO=campanas del detector (desbordes-campanas.mjs),
// porque la API local puede no tener esos módulos; el resto, con los datos de la base local. Solo lee.
//
// Uso (panel en local con `ng serve`, Playwright instalado como para el detector):
//   SIN_CORS=1 PANEL=http://127.0.0.1:4200 SALIDA="…/capturas" PREFIJO=antes node frontend-crm/scripts/capturas-paginas.mjs
// Variables: PANEL, CLAVE, CORREO, ANCHOS (390,1440), SALIDA (carpeta; obligatoria), PREFIJO (antes|despues),
// PAGINAS (filtro por nombre, expresión regular), ALTO (900).

import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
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
      return createRequire(join(c, 'package.json'))('playwright');
    } catch {
      try {
        return createRequire(join(c, 'playwright', 'package.json'))('playwright');
      } catch {
        /* siguiente */
      }
    }
  }
  console.error('No encuentro Playwright (npm i -g playwright o PLAYWRIGHT_DIR).');
  process.exit(2);
}
const { chromium } = cargarPlaywright();
const { respuestaCampanas, PERMISOS_CAMPANAS } = await import('./desbordes-campanas.mjs');

const PANEL = (process.env.PANEL ?? 'http://127.0.0.1:4200').replace(/\/$/, '');
const CLAVE = process.env.CLAVE ?? 'Cambiar-local-12';
const CORREO = process.env.CORREO ?? 'admin@crm.local';
const ANCHOS = (process.env.ANCHOS ?? '390,1440').split(',').map(Number);
const ALTO = Number(process.env.ALTO ?? 900);
const PREFIJO = process.env.PREFIJO ?? 'captura';
if (!process.env.SALIDA) {
  console.error('Falta SALIDA (carpeta de las capturas; fuera del repositorio: pueden mostrar datos de personas).');
  process.exit(2);
}
const SALIDA = resolve(process.env.SALIDA);
const FILTRO = process.env.PAGINAS ? new RegExp(process.env.PAGINAS, 'i') : null;

const PAGINAS = [
  { nombre: '1-dashboard', ruta: '/panel' },
  { nombre: '2-leads', ruta: '/panel/leads' },
  { nombre: '3-pipeline', ruta: '/panel/pipeline-asesoras' },
  { nombre: '4-clientes', ruta: '/panel/clientes' },
  { nombre: '5-agenda', ruta: '/panel/agenda' },
  { nombre: '6-campanas', ruta: '/panel/campanas', simulada: true },
  { nombre: '7-promociones', ruta: '/panel/promociones', simulada: true },
  { nombre: '8-inteligencia-artificial', ruta: '/panel/ia' },
].filter(p => !FILTRO || FILTRO.test(p.nombre));

mkdirSync(SALIDA, { recursive: true });
const navegador = await chromium.launch({ headless: true, args: process.env.SIN_CORS === '1' ? ['--disable-web-security'] : [] });
try {
  const ctx = await navegador.newContext({ viewport: { width: 1440, height: ALTO }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  let simular = false;
  await page.route(
    u => /\/api\//.test(u.pathname),
    async r => {
      const url = new URL(r.request().url());
      const metodo = r.request().method();
      const sesion = /\/sesion(\/yo)?$/.test(url.pathname);
      if (!simular || (metodo !== 'GET' && !(sesion && metodo === 'POST'))) return r.continue();
      const fija = metodo === 'GET' ? respuestaCampanas(url.pathname) : undefined;
      if (fija !== undefined) return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fija) });
      if (!sesion) return r.continue();
      const resp = await r.fetch();
      const j = await resp.json();
      const con = u => (u ? { ...u, permisos: [...new Set([...(u.permisos ?? []), ...PERMISOS_CAMPANAS])] } : u);
      return r.fulfill({ response: resp, json: j.usuario ? { ...j, usuario: con(j.usuario) } : con(j) });
    },
  );
  // Se vuelve a entrar si la sesión se pierde a mitad de la corrida (el token de acceso dura 15 min).
  const entrar = async () => {
    await page.goto(`${PANEL}/entrar`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => localStorage.clear()).catch(() => {});
    await page.goto(`${PANEL}/entrar`, { waitUntil: 'domcontentloaded' });
    await page.locator('input[type=email], input[autocomplete=username]').first().fill(CORREO);
    await page.locator('input[type=password]').first().fill(CLAVE);
    await page.locator('button[type=submit]').first().click();
    await page.waitForURL(u => new URL(u).pathname.startsWith('/panel'), { timeout: 30000 });
  };
  await entrar();
  for (const p of PAGINAS) {
    simular = !!p.simulada;
    // Los permisos simulados se leen al cargar la sesión: se recarga la aplicación al entrar o salir de lo simulado.
    await page.goto(`${PANEL}${p.ruta}`, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    if (new URL(page.url()).pathname.startsWith('/entrar')) {
      await entrar();
      await page.goto(`${PANEL}${p.ruta}`, { waitUntil: 'domcontentloaded' });
    }
    for (const ancho of ANCHOS) {
      await page.setViewportSize({ width: ancho, height: ALTO });
      await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
      await page
        .waitForFunction(() => !document.querySelector('app-bienvenida, .marco__carga, app-cargando-marca, mat-spinner, [aria-busy=true]'), null, { timeout: 6000 })
        .catch(() => {});
      await page.waitForTimeout(700);
      const archivo = join(SALIDA, `${PREFIJO}-${p.nombre}-${ancho}.png`);
      await page.screenshot({ path: archivo, fullPage: false });
      console.log(archivo);
    }
  }
  await ctx.close();
} finally {
  await navegador.close();
}
