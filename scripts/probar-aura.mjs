// Prueba la IA publicada desde «Inteligencia artificial › Probar» (sin enviar nada real).
import { readFileSync } from 'node:fs';
const env = {}; for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = /^([A-Z0-9_]+)=(.*)$/.exec(l); if (m) env[m[1]] = m[2]; }
const B = `http://localhost:${env.API_PUERTO}/api`;
const s = await (await fetch(B + '/sesion', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: env.SEED_OWNER_EMAIL, contrasena: env.SEED_OWNER_PASSWORD }) })).json();
const h = { authorization: 'Bearer ' + s.accessToken, 'content-type': 'application/json' };
const cs = await (await fetch(B + '/cuentas', { headers: h })).json(); h['x-cuenta-id'] = (Array.isArray(cs) ? cs : cs.items)[0].id;
let sesionId;
for (const mensaje of process.argv.slice(2)) {
  const r = await fetch(B + '/ia/probar', { method: 'POST', headers: h, body: JSON.stringify({ mensaje, estado: 'publicada', ...(sesionId ? { sesionId } : {}) }) });
  const j = await r.json(); sesionId = j.sesionId ?? sesionId;
  console.log('>', mensaje); console.log(r.status, JSON.stringify(j).slice(0, 1500));
}
