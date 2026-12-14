#!/usr/bin/env node
// Corre TODAS las pruebas y exige el número esperado (test/esperadas.json):
// una prueba que no llega a ejecutarse no puede dar verde.
//
// Sin --test-force-exit: el proceso tiene que terminar solo (todo cerrado);
// con él, en macOS la salida de un archivo podía cortarse y el recuento bajaba
// con código 0.
//
// Códigos: 0 todo bien · 1 alguna prueba falla · 3 el recuento no cuadra ·
// 124 se pasó del tope (TOPE_PRUEBAS_MS, 15 min por defecto) y se mató.
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { entornoConRuby } from '../../scripts/pruebas/ruby-en-docker.mjs';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const esperadas = JSON.parse(readFileSync(join(raiz, 'test', 'esperadas.json'), 'utf8')).pruebas;
const tope = Number(process.env.TOPE_PRUEBAS_MS ?? 15 * 60_000);
const archivos = readdirSync(join(raiz, 'test')).filter((f) => f.endsWith('.test.ts')).sort().map((f) => join('test', f));

// Las protecciones Ruby del despliegue corren con ruby: sin ruby local, el de docker (scripts/pruebas/ruby-en-docker.mjs).
// tsconfig.tsx.json: el código del CRM que cargan algunas pruebas se transforma con los decoradores de Nest.
const hijo = spawn('npx', ['tsx', '--tsconfig', join(raiz, 'tsconfig.tsx.json'), '--test', '--test-timeout=300000', ...archivos], { cwd: raiz, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: entornoConRuby() });
let salida = '';
hijo.stdout.on('data', (d) => { process.stdout.write(d); salida += d; });
hijo.stderr.on('data', (d) => { process.stderr.write(d); salida += d; });

const reloj = setTimeout(() => {
  console.error(`\n[correr] COLGÓ: más de ${tope / 1000} s sin terminar; se mata.`);
  try { process.kill(-hijo.pid, 'SIGKILL'); } catch { /* ya no está */ }
  process.exit(124);
}, tope);

hijo.on('close', (codigo) => {
  clearTimeout(reloj);
  const valor = (k) => Number((salida.match(new RegExp(`^ℹ ${k} (\\d+)$`, 'm')) ?? [])[1] ?? NaN);
  const [tests, pass, fail, cancelled, skipped] = ['tests', 'pass', 'fail', 'cancelled', 'skipped'].map(valor);
  if (codigo !== 0 || fail > 0 || cancelled > 0) {
    console.error(`[correr] FALLAN pruebas (código ${codigo}, fail ${fail}, cancelled ${cancelled}).`);
    process.exit(1);
  }
  if (tests !== esperadas || pass !== esperadas || skipped !== 0) {
    console.error(`[correr] RECUENTO: pasaron ${pass} de ${tests} (saltadas ${skipped}); se esperaban ${esperadas} (test/esperadas.json).`);
    process.exit(3);
  }
  console.log(`[correr] ${pass}/${esperadas} pruebas: número esperado comprobado.`);
});
