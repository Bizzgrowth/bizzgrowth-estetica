#!/usr/bin/env node
// Escribe como clienta en el simulador de Meta (nunca sale a WhatsApp) y muestra lo que responde la IA.
// Uso (desde la carpeta del .env):
//   node scripts/simular-aura.mjs <teléfono del simulador> "mensaje"     p. ej. 573909990101 "¿cuánto sale el láser de axilas?"
//   node scripts/simular-aura.mjs <teléfono> --ver                       solo muestra la conversación
// Los teléfonos válidos del simulador: 573909990101 a 573909990106 y 573909990199.
import { readFileSync } from 'node:fs';

const env = {};
for (const l of readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = /^([A-Z0-9_]+)=(.*)$/.exec(l); if (m) env[m[1]] = m[2]; }
const base = `http://127.0.0.1:${env.SIMULADOR_PUERTO ?? 4301}`;
const auth = 'Basic ' + Buffer.from(`simulador:${env.SIMULADOR_CLAVE}`).toString('base64');
const [telefono, texto] = process.argv.slice(2);
const h = { authorization: auth, 'content-type': 'application/json', origin: base };

async function mensajes() {
  const r = await fetch(`${base}/api/clientes/${telefono}/mensajes`, { headers: h });
  const j = await r.json();
  return Array.isArray(j) ? j : (j.mensajes ?? j.items ?? []);
}
const antes = (await mensajes()).length;
if (texto && texto !== '--ver') {
  const r = await fetch(`${base}/simular/entrante`, { method: 'POST', headers: h, body: JSON.stringify({ telefono, tipo: 'texto', texto }) });
  if (!r.ok) { console.error('simulador:', r.status, await r.text()); process.exit(1); }
  console.log(`> ${texto}`);
  // Espera la respuesta de la IA (ráfaga + modelo): hasta 90 s.
  const fin = Date.now() + 120_000;
  let vistos = antes + 1;
  while (Date.now() < fin) {
    await new Promise((res) => setTimeout(res, 3000));
    const ms = await mensajes();
    const nuevos = ms.slice(vistos).filter((m) => (m.direccion ?? m.sentido ?? m.de) !== 'entrante');
    if (nuevos.length) {
      for (const m of nuevos) console.log(`< ${m.texto ?? m.cuerpo ?? JSON.stringify(m)}`);
      vistos = ms.length;
      await new Promise((res) => setTimeout(res, 6000));
      const mas = (await mensajes()).slice(vistos);
      for (const m of mas) console.log(`< ${m.texto ?? m.cuerpo ?? JSON.stringify(m)}`);
      process.exit(0);
    }
  }
  console.log('(sin respuesta en 90 s)');
} else {
  for (const m of await mensajes()) console.log(JSON.stringify(m).slice(0, 400));
}
