// requiere-linux: comprueba el bit de ejecución de despliegue/*.sh en el disco (NTFS no lo tiene). Fuera de Linux, scripts/probar.mjs lo corre en un contenedor (scripts/probar-linux.mjs).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

/**
 * despliegue/preparar-entorno.sh con archivos falsos: las claves
 * se comparan sin imprimirse, la de DeepSeek no se copia del CRM (está
 * expuesta) y, si es esa, el script falla. Un `docker` falso responde por
 * Chatwoot (un agent bot y su token).
 */

const SCRIPT = join(__dirname, '..', 'despliegue', 'preparar-entorno.sh');
const MAESTRA = 'sk-maestra-AAAA1111';
const OTRA_MAESTRA = 'sk-maestra-distinta-BBBB2222';
const EXPUESTA = 'sk-deepseek-expuesta-CCCC3333';
const NUEVA = 'sk-deepseek-nueva-DDDD4444';
const TOKEN_SERVICIO = 'x'.repeat(40);

function correr(archivos: { agente?: string; crm: string; llm?: string }, entorno: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'preparar-entorno-'));
  const rutas = { ENV_AGENTE: join(dir, 'agente', '.env'), ENV_CRM: join(dir, 'crm.env'), ENV_LLM: join(dir, 'llm', '.env') };
  writeFileSync(rutas.ENV_CRM, archivos.crm);
  if (archivos.agente !== undefined) {
    spawnSync('mkdir', ['-p', join(dir, 'agente')]);
    writeFileSync(rutas.ENV_AGENTE, archivos.agente);
  }
  if (archivos.llm !== undefined) {
    spawnSync('mkdir', ['-p', join(dir, 'llm')]);
    writeFileSync(rutas.ENV_LLM, archivos.llm);
  }
  const docker = join(dir, 'docker');
  writeFileSync(docker, '#!/bin/sh\ncase "$*" in *"count(*)"*) echo 1 ;; *) echo token-del-bot ;; esac\n');
  chmodSync(docker, 0o755);
  const r = spawnSync('bash', [SCRIPT], { env: { ...process.env, ...entorno, ...rutas, PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' });
  const leer = (ruta: string) => {
    try {
      return readFileSync(ruta, 'utf8');
    } catch {
      return '';
    }
  };
  return { codigo: r.status, salida: `${r.stdout}${r.stderr}`, llm: leer(rutas.ENV_LLM), agente: leer(rutas.ENV_AGENTE) };
}

// El secreto del bot ya está: así no se llama a rotar-secreto-bot.sh (que habla con Chatwoot).
const AGENTE_BASE = `CHATWOOT_BOT_SECRETO=secreto-del-bot\nLLM_CLAVE=${MAESTRA}\n`;
const CRM_BASE = `AGENTE_TOKEN_SERVICIO=${TOKEN_SERVICIO}\nCHATWOOT_CUENTA_ID=1\nLLM_API_KEY=${EXPUESTA}\n`;
const sinSecretos = (salida: string) => {
  for (const secreto of [MAESTRA, OTRA_MAESTRA, EXPUESTA, NUEVA, TOKEN_SERVICIO, 'secreto-del-bot', 'token-del-bot']) {
    assert.ok(!salida.includes(secreto), `la salida imprime un secreto: ${secreto.slice(0, 12)}…`);
  }
};

describe('preparar-entorno.sh: claves del modelo', () => {
  it('sin DEEPSEEK_API_KEY no la copia del CRM: avisa que se escriba a mano una NUEVA', () => {
    const r = correr({ agente: AGENTE_BASE, crm: CRM_BASE, llm: `LITELLM_MASTER_KEY=${MAESTRA}\nDEEPSEEK_API_KEY=\n` });
    assert.equal(r.codigo, 0, r.salida);
    assert.match(r.salida, /falta DEEPSEEK_API_KEY .* clave NUEVA de DeepSeek/);
    assert.ok(!r.llm.includes(EXPUESTA), 'la clave expuesta del CRM no se copia al gateway');
    sinSecretos(r.salida);
  });

  it('si la clave maestra del gateway y la del agente difieren, termina con error', () => {
    const r = correr({ agente: AGENTE_BASE, crm: CRM_BASE, llm: `LITELLM_MASTER_KEY=${OTRA_MAESTRA}\nDEEPSEEK_API_KEY=${NUEVA}\n` });
    assert.notEqual(r.codigo, 0);
    assert.match(r.salida, /LITELLM_MASTER_KEY .* LLM_CLAVE .* no coinciden/);
    sinSecretos(r.salida);
  });

  it('con una clave nueva y las maestras iguales, termina bien y no imprime nada secreto', () => {
    const r = correr({ agente: AGENTE_BASE, crm: CRM_BASE, llm: `LITELLM_MASTER_KEY=${MAESTRA}\nDEEPSEEK_API_KEY=${NUEVA}\n` });
    assert.equal(r.codigo, 0, r.salida);
    assert.doesNotMatch(r.agente, /^AGENTE_LLM=/m); // IA28: un solo modo
    sinSecretos(r.salida);
  });

  it('la del CRM entre comillas también se reconoce como la expuesta', () => {
    for (const [crm, llm] of [
      [`LLM_API_KEY="${EXPUESTA}"`, `DEEPSEEK_API_KEY=${EXPUESTA}`],
      [`LLM_API_KEY=${EXPUESTA}`, `DEEPSEEK_API_KEY='${EXPUESTA}'`],
    ]) {
      const r = correr({ agente: AGENTE_BASE, crm: `AGENTE_TOKEN_SERVICIO=${TOKEN_SERVICIO}\nCHATWOOT_CUENTA_ID=1\n${crm}\n`, llm: `LITELLM_MASTER_KEY=${MAESTRA}\n${llm}\n` });
      assert.notEqual(r.codigo, 0, `${crm} / ${llm}`);
      assert.match(r.salida, /es la expuesta del CRM/);
      sinSecretos(r.salida);
    }
  });

  it('retirada LLM_API_KEY del CRM, la expuesta se sigue reconociendo por su huella sha256', () => {
    const crmSinClave = `AGENTE_TOKEN_SERVICIO=${TOKEN_SERVICIO}\nCHATWOOT_CUENTA_ID=1\n`;
    const huella = createHash('sha256').update(EXPUESTA).digest('hex');
    const r = correr({ agente: AGENTE_BASE, crm: crmSinClave, llm: `LITELLM_MASTER_KEY=${MAESTRA}\nDEEPSEEK_API_KEY=${EXPUESTA}\n` }, { CLAVES_EXPUESTAS_SHA256_EXTRA: huella });
    assert.notEqual(r.codigo, 0);
    assert.match(r.salida, /es la expuesta del CRM/);
    sinSecretos(r.salida);
    const nueva = correr({ agente: AGENTE_BASE, crm: crmSinClave, llm: `LITELLM_MASTER_KEY=${MAESTRA}\nDEEPSEEK_API_KEY=${NUEVA}\n` }, { CLAVES_EXPUESTAS_SHA256_EXTRA: huella });
    assert.equal(nueva.codigo, 0, nueva.salida);
  });

  it('el script guarda la huella de la clave expuesta de  (prefijo medido 92c7122c9c0c40fc), no la clave', () => {
    const texto = readFileSync(SCRIPT, 'utf8');
    assert.match(texto, /EXPUESTAS_SHA256="92c7122c9c0c40fc[0-9a-f]{48} /);
    assert.doesNotMatch(texto, /sk-[0-9a-f]{32}/, 'ninguna clave de DeepSeek en claro');
  });

  it('genera una vez la clave de la cola (64 hexadecimales), no la imprime y no la cambia en la segunda corrida', () => {
    const r = correr({ agente: AGENTE_BASE, crm: CRM_BASE, llm: `LITELLM_MASTER_KEY=${MAESTRA}\nDEEPSEEK_API_KEY=${NUEVA}\n` });
    const clave = /^AGENTE_CLAVE_COLA=([0-9a-f]+)$/m.exec(r.agente)?.[1];
    assert.ok(clave && clave.length === 64, 'AGENTE_CLAVE_COLA de 32 bytes');
    assert.ok(!r.salida.includes(clave));
    const otra = correr({ agente: `${AGENTE_BASE}AGENTE_CLAVE_COLA=${'a'.repeat(64)}\n`, crm: CRM_BASE, llm: `LITELLM_MASTER_KEY=${MAESTRA}\nDEEPSEEK_API_KEY=${NUEVA}\n` });
    assert.equal(/^AGENTE_CLAVE_COLA=(.+)$/m.exec(otra.agente)?.[1], 'a'.repeat(64), 'la que ya está no se reescribe');
  });

  it('la primera vez (sin .env del agente ni del gateway) genera una sola clave maestra para los dos', () => {
    const r = correr({ crm: CRM_BASE });
    // Sin secreto del bot llamaría a rotar-secreto-bot.sh: aquí basta con que las maestras coincidan antes.
    const maestraLlm = /^LITELLM_MASTER_KEY=(.+)$/m.exec(r.llm)?.[1];
    const maestraAgente = /^LLM_CLAVE=(.+)$/m.exec(r.agente)?.[1];
    assert.ok(maestraLlm && maestraLlm.startsWith('sk-'));
    assert.equal(maestraLlm, maestraAgente);
    assert.ok(!r.salida.includes(maestraLlm));
  });
});

/**
 * preparar-entorno.sh perdió el bit de ejecución (100755 →
 * 100644) y nadie lo notó, porque las pruebas lo corren con `bash script`.
 * En el servidor se ejecuta directamente.
 */
describe('despliegue: los scripts se pueden ejecutar', () => {
  const dir = join(__dirname, '..', 'despliegue');
  const scripts = readdirSync(dir).filter((f) => f.endsWith('.sh'));

  it('cada script de despliegue/ tiene el bit de ejecución en el disco', () => {
    assert.ok(scripts.includes('preparar-entorno.sh'));
    for (const script of scripts) {
      assert.ok((statSync(join(dir, script)).mode & 0o111) !== 0, `${script} no es ejecutable`);
    }
  });

  it('y en git (100755), si hay un repositorio', () => {
    const r = spawnSync('git', ['ls-files', '-s', '--', '.'], { cwd: dir, encoding: 'utf8' });
    if (r.status !== 0 || !r.stdout.trim()) return; // sin git (p. ej. dentro de la imagen): basta el disco
    for (const linea of r.stdout.trim().split('\n')) {
      if (linea.endsWith('.sh')) assert.match(linea, /^100755 /, linea);
    }
  });
});
