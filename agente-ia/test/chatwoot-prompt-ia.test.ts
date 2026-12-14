import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';

/**
 * Lo que despliega la Dashboard App «Instrucciones de la IA» (las instrucciones
 * con que responde la IA, solo lectura; antes se llamaba «Prompt de la IA»), con dobles y sin tocar ningún Chatwoot
 * de verdad:
 *  · el script de registro contra un Chatwoot HTTP
 *    falso (perfil y Dashboard Apps) y un `docker` falso que corre aquí el
 *    `node` del CRM: interruptor apagado por defecto, --simular no escribe,
 *    idempotente, --retirar solo quita la suya, no toca otras Dashboard Apps
 *    (tampoco «Respuestas de la IA»), puertas del token y de la cabecera CSP, y
 *    el token no sale;
 *  · frontend-crm/nginx.conf: /chatwoot-prompt-ia solo se deja enmarcar por la
 *    bandeja de Chatwoot del mismo dominio (nunca por cualquiera).
 * Es la prueba de la prueba de «Respuestas de la IA»
 * con otro título y otra ruta. Todos los datos son inventados (.invalid).
 */

const NGINX = join(__dirname, '..', '..', 'frontend-crm', 'nginx.conf');
const conf = () => readFileSync(NGINX, 'utf8');

/** El cuerpo de `location <cabecera> { … }` (sin bloques anidados, como todos los del panel). */
function bloque(texto: string, cabecera: string): string | null {
  const inicio = texto.indexOf(`location ${cabecera} {`);
  if (inicio < 0) return null;
  const fin = texto.indexOf('}', inicio);
  return fin < 0 ? null : texto.slice(inicio, fin + 1);
}

/** Lo que vale `$origen_chatwoot` para un host, aplicando el `map` del archivo como lo haría nginx. */
function origenPara(texto: string, host: string): string | null {
  const map = /map \$host \$origen_chatwoot \{([\s\S]*?)\}/.exec(texto)?.[1];
  if (!map) return null;
  let porDefecto: string | null = null;
  for (const linea of map.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))) {
    const [patron, valor] = linea.replace(/;$/, '').split(/\s+/, 2) as [string, string | undefined];
    if (valor === undefined) continue;
    if (patron === 'default') { porDefecto = valor; continue; }
    if (!patron.startsWith('~')) continue;
    const coincide = new RegExp(patron.slice(1)).exec(host);
    if (coincide) return valor.replace(/\$([a-z_]+)/g, (_, nombre: string) => coincide.groups?.[nombre] ?? '');
  }
  return porDefecto;
}

describe('nginx del panel: /chatwoot-prompt-ia', () => {
  it('tiene su bloque, con la cabecera frame-ancestors de la bandeja de Chatwoot y nada más que la enmarque', () => {
    const b = bloque(conf(), '~ ^/chatwoot-prompt-ia/?$');
    assert.ok(b, 'falta el bloque location ~ ^/chatwoot-prompt-ia/?$');
    const csp = b.match(/add_header\s+Content-Security-Policy\s+"[^"]*"\s+always;/g) ?? [];
    assert.deepEqual(csp, ['add_header Content-Security-Policy "$csp_panel; frame-ancestors $origen_chatwoot" always;']);
    assert.match(b, /add_header Referrer-Policy "same-origin" always;/);
    assert.match(b, /try_files \/index\.html =404;/);
    assert.doesNotMatch(b, /X-Frame-Options|frame-ancestors\s+\*|frame-ancestors[^"]*https?:\/\/(?!chat)/i);
  });

  it('el bloque sirve la ruta con y sin barra final, y nada más', () => {
    const patron = new RegExp('^/chatwoot-prompt-ia/?$');
    assert.ok(patron.test('/chatwoot-prompt-ia'));
    assert.ok(patron.test('/chatwoot-prompt-ia/'));
    assert.ok(!patron.test('/chatwoot-prompt-ia/otra'));
    assert.ok(!patron.test('/panel/prompt-ia'));
    assert.ok(!patron.test('/chatwoot-respuestas-ia'));
  });

  it('en todo el archivo, frame-ancestors solo es $origen_chatwoot o «none»; y ese origen es chat.<dominio> o nadie', () => {
    const texto = conf();
    const todas = texto.match(/frame-ancestors[^"\n]*/g) ?? [];
    assert.ok(todas.length >= 4, 'chatwoot-app, chatwoot-pipeline, chatwoot-respuestas-ia y chatwoot-prompt-ia');
    for (const f of todas) assert.ok(['frame-ancestors $origen_chatwoot', "frame-ancestors 'none'"].includes(f.trim()), f);
    assert.equal(origenPara(texto, 'crm.ejemplo.invalid'), 'https://chat.ejemplo.invalid');
    assert.equal(origenPara(texto, 'crm.ejemplo.invalid'), 'https://chat.ejemplo.invalid');
    for (const host of ['127.0.0.1', 'localhost', 'chat.ejemplo.invalid', 'otro.ejemplo.invalid', 'xcrm.ejemplo.invalid']) {
      assert.equal(origenPara(texto, host), "\"'none'\"", `con el host ${host} no la enmarca nadie`);
    }
  });
});

// ---------------------------------------------------------------------------------------------
