// Llamada suelta a la API del panel como la dueña: node scripts/api-aura.mjs MÉTODO /ruta ['{json}']
// Guarda la sesión unos minutos en el temporal del sistema para no chocar con el límite de inicios de sesión.
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const env = {}; for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = /^([A-Z0-9_]+)=(.*)$/.exec(l); if (m) env[m[1]] = m[2]; }
const B = `http://127.0.0.1:${env.API_PUERTO}/api`;
const cache = path.join(tmpdir(), 'aura-crm-sesion.json');
let h;
try { if (Date.now() - statSync(cache).mtimeMs < 5 * 60_000) h = JSON.parse(readFileSync(cache, 'utf8')); } catch {}
if (!h) {
  let s;
  for (let i = 0; i < 10; i++) {
    const r = await fetch(B + '/sesion', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: env.SEED_OWNER_EMAIL, contrasena: env.SEED_OWNER_PASSWORD }) });
    if (r.status === 429) { await new Promise((ok) => setTimeout(ok, 4000)); continue; }
    s = await r.json(); break;
  }
  h = { authorization: 'Bearer ' + s.accessToken, 'content-type': 'application/json' };
  const cs = await (await fetch(B + '/cuentas', { headers: h })).json(); h['x-cuenta-id'] = (Array.isArray(cs) ? cs : cs.items)[0].id;
  writeFileSync(cache, JSON.stringify(h));
}
const [m, r, c] = process.argv.slice(2);
const x = await fetch(B + r, { method: m, headers: h, body: c });
console.log(x.status, (await x.text()).slice(0, Number(process.env.LARGO ?? 1200)));
