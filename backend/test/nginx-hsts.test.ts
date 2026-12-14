import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

/**
 * Cabeceras de seguridad del panel (nginx) y del borde (Caddy).
 *  · HSTS la pone solo el borde, que termina el TLS: si la pone también nginx, el navegador la recibe dos veces.
 *  · nginx no hereda un `add_header` del `server` en un `location` que tenga los suyos: cada location que sirve el
 *    documento del panel declara completas la política de contenido, nosniff y Referrer-Policy; quién puede
 *    enmarcarlo va al final de la política (nadie, o solo la bandeja de Chatwoot del dominio en /chatwoot-*).
 */
const conf = readFileSync(join(process.cwd(), '..', 'frontend-crm', 'nginx.conf'), 'utf8');
const sinComentarios = conf
  .split('\n')
  .filter(l => !l.trim().startsWith('#'))
  .join('\n');
/** Cada `location <ruta> {` hasta su `}` en una línea propia (la ruta puede llevar llaves, como `{8}`). */
const bloques = [...sinComentarios.matchAll(/^\s*location (.+) \{\n([\s\S]*?)^\s*\}$/gmu)].map(m => ({ ruta: m[1]!.trim(), cuerpo: m[2]! }));
const politica = /map \$host \$csp_panel \{\s*default "([^"]+)";\s*\}/u.exec(sinComentarios)?.[1] ?? '';
const directivas = new Map(politica.split(';').map(d => d.trim().split(/\s+/u)).map(([n, ...v]) => [n!, v]));

/** Los location que sirven index.html (el documento del panel). */
const documentos = bloques.filter(b => /try_files[^;]*index\.html/u.test(b.cuerpo));
const deChatwoot = (ruta: string) => ruta.includes('chatwoot-');

describe('cabeceras del panel (nginx)', () => {
  it('nginx no pone HSTS (la pone el borde)', () => {
    assert.doesNotMatch(sinComentarios, /Strict-Transport-Security/u);
  });

  it('la política de contenido es estricta: solo código propio, sin scripts en línea ni eval, sin object ni marcos', () => {
    assert.ok(politica, 'falta el map $csp_panel');
    assert.deepEqual(directivas.get('default-src'), ["'self'"]);
    assert.deepEqual(directivas.get('script-src'), ["'self'"]);
    assert.deepEqual(directivas.get('connect-src'), ["'self'"]);
    assert.deepEqual(directivas.get('object-src'), ["'none'"]);
    assert.deepEqual(directivas.get('frame-src'), ["'none'"]);
    assert.deepEqual(directivas.get('base-uri'), ["'self'"]);
    assert.deepEqual(directivas.get('form-action'), ["'self'"]);
    assert.doesNotMatch(politica, /unsafe-eval|\*|frame-ancestors/u);
  });

  it('cada location que sirve el panel declara la política, nosniff y Referrer-Policy', () => {
    assert.ok(documentos.length >= 8, `se esperaban los location del panel, hay ${documentos.length}`);
    for (const { ruta, cuerpo } of documentos) {
      const csp = cuerpo.match(/add_header Content-Security-Policy "([^"]*)" always;/gu) ?? [];
      assert.equal(csp.length, 1, `${ruta}: una sola política`);
      const marcos = deChatwoot(ruta) ? '$origen_chatwoot' : "'none'";
      assert.ok(csp[0]!.includes(`"$csp_panel; frame-ancestors ${marcos}"`), `${ruta}: ${csp[0]}`);
      assert.match(cuerpo, /add_header X-Content-Type-Options "nosniff" always;/u, ruta);
      assert.match(cuerpo, /add_header Referrer-Policy "same-origin" always;/u, ruta);
      if (deChatwoot(ruta)) assert.doesNotMatch(cuerpo, /X-Frame-Options/u, `${ruta}: Chatwoot tiene que poder enmarcarla`);
      else assert.match(cuerpo, /add_header X-Frame-Options "DENY" always;/u, ruta);
    }
  });

  it('location / (la ruta de reserva de Angular) no la enmarca nadie', () => {
    const raiz = documentos.find(b => b.ruta === '/');
    assert.ok(raiz, 'falta location /');
    assert.match(raiz.cuerpo, /frame-ancestors 'none'/u);
  });

  it('los archivos compilados llevan nosniff; /api/ no añade cabeceras (las pone la API)', () => {
    const compilados = bloques.find(b => b.cuerpo.includes('immutable'));
    assert.ok(compilados);
    assert.match(compilados.cuerpo, /X-Content-Type-Options "nosniff"/u);
    const api = bloques.find(b => b.ruta === '/api/');
    assert.ok(api);
    assert.doesNotMatch(api.cuerpo, /add_header/u);
  });

  it('el server no declara add_header (no se heredaría en los location que tienen los suyos)', () => {
    const servidor = sinComentarios.slice(sinComentarios.indexOf('server {'), sinComentarios.indexOf('\n  location '));
    assert.doesNotMatch(servidor, /add_header/u);
  });
});

describe('HSTS del borde (Caddy)', () => {
  it('el borde la pone en el panel y en Chatwoot, sin includeSubDomains ni preload (sin dominios comodín)', () => {
    const caddy = readFileSync(join(process.cwd(), '..', 'ops', 'produccion', 'Caddyfile'), 'utf8');
    const sitios = [...caddy.matchAll(/^(\{\$DOMINIO_(?:PANEL|CHATWOOT)\}) \{/gmu)].map(m => m[1]!);
    assert.ok(sitios.some(x => x.includes('PANEL')) && sitios.some(x => x.includes('CHATWOOT')), 'faltan los sitios del panel y de Chatwoot');
    for (const sitio of sitios) {
      const inicio = caddy.indexOf(`${sitio} {`);
      assert.ok(inicio >= 0, `falta el sitio ${sitio}`);
      const bloque = caddy.slice(inicio, caddy.indexOf('\n}', inicio));
      assert.match(bloque, /header Strict-Transport-Security "max-age=31536000"/u, `${sitio} sin HSTS`);
      assert.doesNotMatch(bloque, /includeSubDomains|preload/u);
    }
  });
});
