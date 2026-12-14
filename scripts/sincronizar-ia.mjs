// Abre «Qué ve la IA» por la API (GET /api/prompt-agente): el agente relee la configuración publicada del CRM.
import { readFileSync } from 'node:fs';
const env = {}; for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = /^([A-Z0-9_]+)=(.*)$/.exec(l); if (m) env[m[1]] = m[2]; }
const B = `http://localhost:${env.API_PUERTO}/api`;
const s = await (await fetch(B + '/sesion', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: env.SEED_OWNER_EMAIL, contrasena: env.SEED_OWNER_PASSWORD }) })).json();
const h = { authorization: 'Bearer ' + s.accessToken };
const cs = await (await fetch(B + '/cuentas', { headers: h })).json(); h['x-cuenta-id'] = (Array.isArray(cs) ? cs : cs.items)[0].id;
const r = await fetch(B + '/prompt-agente', { headers: h });
const t = await r.text();
console.log(r.status, /Aura Clínica Estética/.test(t) ? 'el agente ve Aura' : 'sin Aura', /Negocio Ejemplo/.test(t) ? '(todavía menciona Negocio Ejemplo)' : '');
