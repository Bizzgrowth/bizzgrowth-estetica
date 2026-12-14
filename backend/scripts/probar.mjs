#!/usr/bin/env node
/**
 * Runner de `npm test` del backend: `node --import tsx --test` sobre test/**\/*.test.ts, como el script anterior
 * (`tsx --test test/**\/*.test.ts`), más los archivos que requieren Linux.
 *
 * Archivos que requieren Linux. Las pruebas de los scripts de operación (ops/compose/prod/**) miden
 * permisos POSIX (600, 700, el bit de ejecución) y corren bash como en el servidor; un archivo así lleva en su cabecera
 * la línea `// requiere-linux: <motivo>`. En Linux corren aquí con las demás. Fuera de Linux (la laptop Windows) NO se
 * saltan: después de la suite local se corren en un contenedor Linux (`scripts/probar-linux.mjs`, docker) y cuentan
 * igual para el resultado; si docker no está, `npm test` falla y lo dice. Mismo diseño que `agente-ia/scripts/probar.mjs`.
 *
 * Variables: PRUEBAS_SOLO (una expresión regular: solo los archivos cuyo camino la cumple, para probar a mano);
 * PRUEBAS_LINUX=dentro (la pone el contenedor: corre aquí también los marcados).
 *
 * `--no-wasm-code-gc`. Node 24 (V8 13.6, hasta 24.22.3 al menos) tiene una carrera en la recolección
 * del código wasm: un envoltorio de importación que otro hilo ya está liberando se libera dos veces y el proceso aborta
 * con «Check failed: jit_page_->allocations_.erase(addr) == 1» (ThreadIsolation::UnregisterWasmAllocation). PGlite es
 * wasm, así que un archivo de pruebas al azar moría al cerrar, más con la máquina cargada y en paralelo. Arreglado en
 * V8 9b8ca54d5a, que Node 24 aún no trae (nodejs/node#66366, backport en #66376). La opción apaga solo la recolección
 * del código wasm (el código compilado vive hasta que el proceso de pruebas termina); `node --test` la pasa a cada
 * proceso hijo. Va solo en las pruebas: el CRM en producción no la necesita ni la recibe. Quitarla cuando el `node`
 * de la laptop y de la imagen traiga el arreglo. Detalle en ``.
 */
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { correrEnLinux, marcadosLinux } from './probar-linux.mjs';
import { entornoConRuby } from '../../scripts/pruebas/ruby-en-docker.mjs';

const BACKEND = fileURLToPath(new URL('..', import.meta.url));
const DELEGAR_A_LINUX = process.platform !== 'linux' && process.env.PRUEBAS_LINUX !== 'dentro';

/** Los test/**\/*.test.ts, con «/» y relativos a backend/. */
function archivos(dir) {
  return readdirSync(join(BACKEND, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? archivos(`${dir}/${e.name}`) : e.name.endsWith('.test.ts') ? [`${dir}/${e.name}`] : []))
    .sort();
}

function correrLocal(lista) {
  return new Promise((resolver) => {
    // Los scripts de Chatwoot se prueban con ruby: sin ruby local, el de docker (scripts/pruebas/ruby-en-docker.mjs).
    const hijo = spawn(process.execPath, ['--no-wasm-code-gc', '--import', 'tsx', '--test', ...lista], { cwd: BACKEND, stdio: 'inherit', env: { ...entornoConRuby(), ZONA_HORARIA: 'America/Bogota', PAIS_FESTIVOS: 'CO' } });
    hijo.on('error', (e) => {
      process.stderr.write(`✖ no se pudo lanzar node --test: ${e.message}\n`);
      resolver(1);
    });
    hijo.on('close', (codigo, senal) => resolver(codigo ?? (senal ? 128 : 1)));
  });
}

const solo = process.env.PRUEBAS_SOLO ? new RegExp(process.env.PRUEBAS_SOLO) : null;
const todos = archivos('test').filter((a) => !solo || solo.test(a));
const linux = DELEGAR_A_LINUX ? new Set(marcadosLinux().filter((a) => !solo || solo.test(a))) : new Set();
const locales = todos.filter((a) => !linux.has(a));

let codigo = 0;
if (locales.length > 0) codigo = await correrLocal(locales);
if (linux.size > 0) {
  process.stdout.write(`\nℹ linux: ${linux.size} archivo(s) marcados requiere-linux van a un contenedor: ${[...linux].join(', ')}\n`);
  try {
    const r = await correrEnLinux({ archivos: [...linux] });
    if (r.codigo !== 0) codigo = codigo || r.codigo;
  } catch (e) {
    process.stderr.write(`✖ linux: ${e.esDelRunner ? e.message : e.stack}\n`);
    codigo = codigo || 2;
  }
}
if (linux.size > 0) {
  process.stdout.write(
    codigo === 0
      ? `\n✔ npm test: la suite local y los ${linux.size} archivo(s) de Linux pasaron.\n`
      : `\n✖ npm test: falló la suite local o la de Linux (ver arriba).\n`,
  );
}
process.exit(codigo);
