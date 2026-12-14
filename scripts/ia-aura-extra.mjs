// Ajustes finos de la IA de Aura: aviso de datos y publicación.
import { readFileSync } from 'node:fs';
const env = {}; for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = /^([A-Z0-9_]+)=(.*)$/.exec(l); if (m) env[m[1]] = m[2]; }
const B = `http://localhost:${env.API_PUERTO}/api`;
const s = await (await fetch(B + '/sesion', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: env.SEED_OWNER_EMAIL, contrasena: env.SEED_OWNER_PASSWORD }) })).json();
let h = { authorization: 'Bearer ' + s.accessToken, 'content-type': 'application/json' };
const cs = await (await fetch(B + '/cuentas', { headers: h })).json(); h['x-cuenta-id'] = (Array.isArray(cs) ? cs : cs.items)[0].id;
const api = async (m, r, c) => { const x = await fetch(B + r, { method: m, headers: h, body: c ? JSON.stringify(c) : undefined }); const t = await x.text(); if (!x.ok) console.log(m, r, x.status, t.slice(0, 400)); try { return JSON.parse(t); } catch { return t; } };
const rev = async () => (await api('GET', '/ia')).revision;
const sec = await api('GET', '/ia/secciones/datosPersonales?estado=borrador');
await api('PATCH', '/ia/secciones/datosPersonales', { valor: { ...(sec?.valor ?? {}), avisoDatos: 'Al escribir por este chat aceptas la política de datos de {{nombreNegocio}}:', enlacePolitica: 'https://auraclinica.test/privacidad', contactoPrivacidad: 'privacidad@auraclinica.test' }, revision: sec?.revision ?? await rev() });
let pub = await api('POST', '/ia/publicar', { revision: await rev(), nota: 'Aviso de datos de Aura' });
const m = /es (\d+)/.exec(pub?.detalles?.[0]?.mensaje ?? ''); if (m) pub = await api('POST', '/ia/publicar', { revision: Number(m[1]), nota: 'Aviso de datos de Aura' });
console.log('publicado', JSON.stringify(pub).slice(0, 200));
