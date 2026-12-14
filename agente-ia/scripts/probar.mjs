#!/usr/bin/env node
/**
 * Runner de `npm test`. Corre cada archivo `test/**\/*.test.ts` en su propio proceso
 * (`node --import tsx`, reporter TAP), con concurrencia limitada, y después `test/adversarias-cerebro.test.ts` con
 * `AGENTE_CEREBRO_POR_CONFIRMAR=afirmar` (como el script anterior).
 *
 * `--no-wasm-code-gc`. Node 24 (V8 13.6, hasta 24.22.3 al menos) tiene una carrera en la recolección
 * del código wasm: un envoltorio de importación que otro hilo ya está liberando se libera dos veces y el proceso aborta
 * con «Check failed: jit_page_->allocations_.erase(addr) == 1» (ThreadIsolation::UnregisterWasmAllocation). PGlite es
 * wasm, así que un archivo al azar moría, más con la máquina cargada y en paralelo. Arreglado en V8 9b8ca54d5a, que
 * Node 24 aún no trae (nodejs/node#66366, backport en #66376). La opción apaga solo la recolección del código wasm
 * en cada proceso de pruebas; producción no la recibe. Con ella ya no hay reintento: un archivo que muere por señal
 * (o con un código ≥ 128, o con «Fatal error» de V8) FALLA `npm test` como cualquier otro, para que no se esconda.
 * Quitarla cuando el `node` de la laptop y de la imagen traiga el arreglo. Detalle en
 * ``.
 *
 * Archivos que requieren Linux. Las pruebas de los scripts de operación (ops/compose/prod/**,
 * despliegue/*.sh) miden permisos POSIX (600, 700, el bit de ejecución) y corren bash como en el servidor; un archivo
 * así lleva en su cabecera la línea `// requiere-linux: <motivo>`. En Linux corren aquí como las demás. Fuera de Linux
 * (la laptop Windows) NO se saltan: después de la suite local se corren en un contenedor Linux
 * (`scripts/probar-linux.mjs`, docker) y cuentan igual para el resultado; si docker no está, `npm test` falla y lo dice.
 *
 * Variables: PRUEBAS_CONCURRENCIA (por defecto, núcleos − 1, como `node --test`); PRUEBAS_SOLO (una expresión regular:
 * solo los archivos cuyo camino la cumple, sin las adversarias; para probar a mano); PRUEBAS_ARCHIVOS (lista de rutas
 * separadas por comas, p. ej. `test/despliegue.test.ts`, sin las adversarias; la usa el contenedor Linux);
 * PRUEBAS_LINUX=dentro (la pone el contenedor: corre aquí también los marcados).
 */
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { correrEnLinux, marcadosLinux } from './probar-linux.mjs';

// `.pathname` en Windows da «/C:/…%20…» y el runner no encontraba test/.
const RAIZ = fileURLToPath(new URL('..', import.meta.url));
const CONCURRENCIA = Math.max(1, Number(process.env.PRUEBAS_CONCURRENCIA) || availableParallelism() - 1);
const ADVERSARIAS = 'test/adversarias-cerebro.test.ts';
const DELEGAR_A_LINUX = process.platform !== 'linux' && process.env.PRUEBAS_LINUX !== 'dentro';

function archivos(dir) {
  return readdirSync(join(RAIZ, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? archivos(join(dir, e.name)) : e.name.endsWith('.test.ts') ? [join(dir, e.name)] : []))
    .sort();
}

/** Corre un archivo; devuelve su salida, cómo terminó y los totales del TAP. */
function correr(archivo, env) {
  return new Promise((resolver) => {
    const hijo = spawn(process.execPath, ['--no-wasm-code-gc', '--import', 'tsx', '--test-reporter=tap', archivo], {
      cwd: RAIZ,
      env: { ...process.env, ZONA_HORARIA: 'America/Bogota', PAIS_FESTIVOS: 'CO', ...env },
    });
    let salida = '';
    hijo.stdout.on('data', (d) => (salida += d));
    hijo.stderr.on('data', (d) => (salida += d));
    hijo.on('close', (codigo, senal) => {
      const total = (clave) => Number(new RegExp(`^# ${clave} (\\d+)$`, 'm').exec(salida)?.[1] ?? 0);
      resolver({
        archivo,
        salida,
        codigo,
        senal,
        // Muerto por señal: la señal misma, el código de una shell (128 + n), uno de Windows (0xC0000005…) o el aborto
        // de V8 («# Fatal error»), aunque las pruebas hubieran pasado antes.
        porSenal: senal !== null || (codigo ?? 0) >= 128 || /^# Fatal error/m.test(salida),
        tests: total('tests'),
        pass: total('pass'),
        fail: total('fail'),
        skipped: total('skipped'),
        todo: total('todo'),
      });
    });
  });
}

/** Corre una lista con la concurrencia dada. Nada se reintenta: un archivo muerto por señal falla. */
async function tanda(nombre, lista, env = {}) {
  const resultados = [];
  let siguiente = 0;
  async function trabajador() {
    while (siguiente < lista.length) {
      const archivo = lista[siguiente++];
      const r = await correr(archivo, env);
      if (r.porSenal) process.stdout.write(`✖ ${archivo}: murió por señal (${r.senal ?? `código ${r.codigo}`}); no se reintenta\n`);
      const ok = r.codigo === 0 && !r.porSenal && r.fail === 0;
      process.stdout.write(`${ok ? '✔' : '✖'} ${archivo} ${r.pass}/${r.tests}${r.skipped ? ` (${r.skipped} omitidas)` : ''}\n`);
      resultados.push({ ...r, ok });
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCIA, lista.length) }, trabajador));
  const suma = (k) => resultados.reduce((s, r) => s + r[k], 0);
  const malos = resultados.filter((r) => !r.ok);
  for (const r of malos) {
    process.stdout.write(`\n──── ${r.archivo} (código ${r.codigo}${r.senal ? `, señal ${r.senal}` : ''}) ────\n${r.salida}\n`);
  }
  process.stdout.write(
    `\nℹ ${nombre}: archivos ${resultados.length} · tests ${suma('tests')} · pass ${suma('pass')} · fail ${suma('fail')} · skipped ${suma('skipped')} · archivos con fallo ${malos.length}\n`,
  );
  const muertos = resultados.filter((r) => r.porSenal);
  process.stdout.write(
    muertos.length
      ? `ℹ ${nombre}: murieron por señal (sin reintento): ${muertos.length}: ${muertos.map((r) => r.archivo).join(', ')}\n`
      : `ℹ ${nombre}: ningún archivo murió por señal\n`,
  );
  return malos.length === 0;
}

/** Rutas (relativas a agente-ia/, con «/») de todos los archivos de prueba. */
function todosLosArchivos() {
  return archivos('test').map((a) => relative(RAIZ, join(RAIZ, a)).replaceAll('\\', '/'));
}

/** Corre en el contenedor Linux los archivos marcados; devuelve si pasaron y sus totales. */
async function tandaLinux(lista) {
  process.stdout.write(
    `\nℹ ${lista.length} archivos requieren Linux (permisos POSIX, bash del servidor): se corren en un contenedor (scripts/probar-linux.mjs)\n`,
  );
  try {
    const r = await correrEnLinux({ archivos: lista });
    const resumen = /^ℹ pruebas: archivos (\d+) · tests (\d+) · pass (\d+) · fail (\d+).*· archivos con fallo (\d+)$/m.exec(r.salida);
    const corridos = resumen ? Number(resumen[1]) : 0;
    if (resumen && corridos !== lista.length) process.stdout.write(`✖ linux: se pidieron ${lista.length} archivos y el contenedor corrió ${corridos}\n`);
    return {
      ok: r.codigo === 0 && !!resumen && corridos === lista.length && resumen[5] === '0',
      resumen: resumen ? `archivos ${resumen[1]} · tests ${resumen[2]} · pass ${resumen[3]} · fail ${resumen[4]}` : `sin resumen, código ${r.codigo}`,
    };
  } catch (e) {
    process.stdout.write(`✖ linux: ${lista.length} archivos NO se corrieron: ${e.esDelRunner ? e.message : e.stack}\n`);
    for (const a of lista) process.stdout.write(`   ✖ ${a}\n`);
    return { ok: false, resumen: 'NO se corrieron' };
  }
}

async function principal() {
  const solo = process.env.PRUEBAS_SOLO ? new RegExp(process.env.PRUEBAS_SOLO) : null;
  const pedidos = process.env.PRUEBAS_ARCHIVOS ? process.env.PRUEBAS_ARCHIVOS.split(',').filter(Boolean) : null;
  const existentes = todosLosArchivos();
  const faltan = (pedidos ?? []).filter((a) => !existentes.includes(a));
  if (faltan.length) {
    process.stdout.write(`✖ PRUEBAS_ARCHIVOS: no existen ${faltan.join(', ')}\n`);
    process.exit(1);
  }
  const todos = existentes.filter((a) => (!solo || solo.test(a)) && (!pedidos || pedidos.includes(a)));
  const marcados = DELEGAR_A_LINUX ? new Set(marcadosLinux()) : new Set();
  const locales = todos.filter((a) => !marcados.has(a));
  const enLinux = todos.filter((a) => marcados.has(a));
  const reparto = enLinux.length ? ` (${locales.length} aquí, ${enLinux.length} en el contenedor Linux)` : '';
  process.stdout.write(`ℹ ${todos.length} archivos de prueba${reparto}, concurrencia ${CONCURRENCIA}\n`);
  const aqui = await tanda('pruebas', locales);
  const conAdversarias = !solo && !pedidos;
  const adversarias = conAdversarias
    ? await tanda('adversarias (AGENTE_CEREBRO_POR_CONFIRMAR=afirmar)', [ADVERSARIAS], { AGENTE_CEREBRO_POR_CONFIRMAR: 'afirmar' })
    : true;
  let linux = true;
  if (enLinux.length) {
    const r = await tandaLinux(enLinux);
    linux = r.ok;
    process.stdout.write(
      `\nℹ total: ${aqui && adversarias ? '✔' : '✖'} aquí (${locales.length} archivos${conAdversarias ? ' + adversarias' : ''})` +
        ` · ${linux ? '✔' : '✖'} contenedor Linux (${r.resumen})\n`,
    );
  }
  process.exit(aqui && adversarias && linux ? 0 : 1);
}

await principal();
