#!/usr/bin/env node
/**
 * Corre pruebas de agente-ia en un contenedor Linux (node:24-bookworm-slim, la base del agente), como en el servidor.
 *
 * Para qué: las pruebas que ejercitan los scripts de operación (ops/compose/prod/**, agente-ia/despliegue/*.sh) miden
 * cosas que solo existen en Linux (permisos 600/700, el bit de ejecución, bash de verdad sin la conversión de rutas de
 * Git Bash). Esos archivos llevan la marca `// requiere-linux: <motivo>` y `scripts/probar.mjs`, fuera de Linux, los
 * manda aquí en lugar de correrlos en el host.
 *
 * Uso (desde agente-ia/):
 *   node scripts/probar-linux.mjs                 los archivos marcados `requiere-linux`
 *   node scripts/probar-linux.mjs --todas         la suite entera (con las adversarias)
 *   node scripts/probar-linux.mjs test/x.test.ts  esos archivos
 * Respeta PRUEBAS_SOLO y PRUEBAS_CONCURRENCIA. Necesita docker y git en el host.
 *
 * El repo se monta de SOLO LECTURA; dentro se copia con los permisos que cada archivo tiene en git
 * (scripts/probar-linux-interno.sh) y las dependencias se instalan con `npm ci` en el volumen
 * `agente-ia-pruebas-linux` (una vez por package-lock.json). La imagen se construye la primera vez desde
 * scripts/pruebas-linux.Dockerfile y su etiqueta lleva la huella de ese archivo.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const AGENTE = fileURLToPath(new URL('..', import.meta.url));
const DOCKERFILE = join(AGENTE, 'scripts', 'pruebas-linux.Dockerfile');
const VOLUMEN = 'agente-ia-pruebas-linux';
const MARCA = /^\/\/ requiere-linux: \S/m;

/** Los archivos de test/ con la marca `// requiere-linux: <motivo>` (rutas relativas a agente-ia/, con «/»). */
export function marcadosLinux() {
  const recorrer = (dir) =>
    readdirSync(join(AGENTE, dir), { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? recorrer(`${dir}/${e.name}`) : e.name.endsWith('.test.ts') ? [`${dir}/${e.name}`] : [],
    );
  return recorrer('test')
    .sort()
    .filter((a) => MARCA.test(readFileSync(join(AGENTE, a), 'utf8')));
}

function fallar(mensaje) {
  const e = new Error(mensaje);
  e.esDelRunner = true;
  throw e;
}

/** Raíz del repo (el contenedor necesita ops/, frontend-crm/nginx.conf, contratos/…, no solo agente-ia/). */
function raizDelRepo() {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: AGENTE, encoding: 'utf8' });
  if (r.status !== 0) fallar(`git rev-parse falló en ${AGENTE}: ${r.stderr || r.error?.message}`);
  return r.stdout.trim();
}

/** Registros «<modo> <ruta>\0»: los versionados con su modo en git; los nuevos sin ignorar, 100644. */
function manifiesto(raiz) {
  const versionados = spawnSync('git', ['ls-files', '-s', '-z'], { cwd: raiz, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const nuevos = spawnSync('git', ['ls-files', '-o', '--exclude-standard', '-z'], { cwd: raiz, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (versionados.status !== 0 || nuevos.status !== 0) fallar(`git ls-files falló: ${versionados.stderr}${nuevos.stderr}`);
  const registros = [];
  for (const r of versionados.stdout.split('\0').filter(Boolean)) {
    const m = /^(\d{6}) [0-9a-f]+ \d\t(.+)$/s.exec(r);
    if (!m) fallar(`línea de git ls-files -s inesperada: ${JSON.stringify(r)}`);
    if (m[1] === '160000') continue; // submódulo: no hay archivo que copiar
    registros.push(`${m[1]} ${m[2]}`);
  }
  const sinModo = [];
  for (const ruta of nuevos.stdout.split('\0').filter(Boolean)) {
    registros.push(`100644 ${ruta}`);
    if (ruta.endsWith('.sh')) sinModo.push(ruta);
  }
  return { datos: registros.map((r) => `${r}\0`).join(''), sinModo };
}

/** Construye la imagen si no está (la etiqueta lleva la huella del Dockerfile: si cambia, se reconstruye). */
function imagen() {
  const texto = readFileSync(DOCKERFILE);
  const etiqueta = `agente-ia-pruebas-linux:${createHash('sha256').update(texto).digest('hex').slice(0, 12)}`;
  const hay = spawnSync('docker', ['image', 'inspect', etiqueta], { stdio: 'ignore' });
  if (hay.error) fallar(`no se encontró docker (${hay.error.message}): las pruebas marcadas requiere-linux corren en un contenedor`);
  if (hay.status !== 0) {
    process.stdout.write(`ℹ linux: construyendo la imagen ${etiqueta} (una vez)\n`);
    const b = spawnSync('docker', ['build', '-q', '-t', etiqueta, '-'], { input: texto, stdio: ['pipe', 'ignore', 'inherit'] });
    if (b.status !== 0) fallar(`docker build falló (código ${b.status})`);
  }
  return etiqueta;
}

/**
 * Corre en el contenedor `node scripts/probar.mjs` con esos archivos (rutas relativas a agente-ia/, p. ej.
 * test/despliegue.test.ts) o, con `todas`, la suite entera. La salida va a stdout y se devuelve.
 * @returns {Promise<{ codigo: number, salida: string }>}
 */
export async function correrEnLinux({ archivos = [], todas = false, escribir = (t) => process.stdout.write(t) } = {}) {
  const raiz = raizDelRepo();
  const etiqueta = imagen();
  const { datos, sinModo } = manifiesto(raiz);
  for (const ruta of sinModo) {
    escribir(`⚠ linux: ${ruta} no está en git: se copia en 644 (en git: git add --chmod=+x si es ejecutable)\n`);
  }
  const entorno = { PRUEBAS_LINUX: 'dentro' };
  if (!todas) entorno.PRUEBAS_ARCHIVOS = archivos.map((a) => a.replaceAll('\\', '/')).join(',');
  for (const k of ['PRUEBAS_SOLO', 'PRUEBAS_CONCURRENCIA']) if (process.env[k]) entorno[k] = process.env[k];
  const args = [
    'run', '--rm', '-i', '--init',
    '--name', `agente-ia-pruebas-linux-${process.pid}-${Date.now()}`,
    '--mount', `type=bind,source=${raiz},target=/host,readonly`,
    '--mount', `type=volume,source=${VOLUMEN},target=/cache`,
    ...Object.keys(entorno).flatMap((k) => ['-e', k]),
    etiqueta,
    'bash', '/host/agente-ia/scripts/probar-linux-interno.sh',
  ];
  return new Promise((resolver) => {
    // Las variables van por el entorno de `docker` («-e NOMBRE» sin valor), no por la línea de comandos.
    const hijo = spawn('docker', args, { env: { ...process.env, ...entorno, MSYS_NO_PATHCONV: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let salida = '';
    const recibir = (d) => {
      const t = d.toString();
      salida += t;
      escribir(t);
    };
    hijo.stdout.on('data', recibir);
    hijo.stderr.on('data', recibir);
    hijo.on('error', (e) => {
      recibir(`✖ linux: no se pudo lanzar docker: ${e.message}\n`);
    });
    hijo.on('close', (codigo, senal) => resolver({ codigo: codigo ?? (senal ? 128 : 1), salida }));
    hijo.stdin.end(datos);
  });
}

// Uso directo (`node scripts/probar-linux.mjs …`); importado desde probar.mjs no hace nada. Se comparan las rutas reales:
// con un nombre corto de Windows (JONATH~1) o un enlace, argv[1] y la URL del módulo no se escriben igual.
const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
if (process.argv[1] && real(fileURLToPath(import.meta.url)) === real(process.argv[1])) {
  const args = process.argv.slice(2);
  const todas = args.includes('--todas');
  let archivos = args.filter((a) => a !== '--todas');
  try {
    if (!todas && archivos.length === 0) archivos = marcadosLinux();
    if (!todas && archivos.length === 0) fallar('no hay archivos marcados `// requiere-linux:` en test/');
    const r = await correrEnLinux({ archivos, todas });
    process.exit(r.codigo);
  } catch (e) {
    process.stderr.write(`✖ ${e.esDelRunner ? e.message : e.stack}\n`);
    process.exit(2);
  }
}
