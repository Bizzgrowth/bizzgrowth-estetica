/**
 * prueba de punta a punta del prompt armado con lo publicado en el CRM, contra el CRM LOCAL.
 *
 * Lee la configuración publicada del CRM (`GET /api/interno/agente/ia`, con ETag, y `ia/servicios`) con el mismo código
 * del agente (`ConfiguracionIaEnCaliente`), corre un turno del cerebro con un modelo de prueba que solo guarda el prompt que
 * recibe (sin el modelo real ni efectos: las herramientas van contra un CRM falso) y dice de dónde sale cada sección. Luego
 * espera a que la versión publicada cambie (alguien publica en el panel «Inteligencia artificial») y corre otro turno en el
 * MISMO proceso: el prompt nuevo debe traer lo publicado, sin reiniciar nada.
 *
 * Uso (desde agente-ia/):
 *   CRM_URL=http://127.0.0.1:4000/api/interno/agente AGENTE_TOKEN_SERVICIO=… npx tsx scripts/e2e-prompt-crm.ts [--esperar 600]
 * No imprime el token ni escribe en el CRM.
 */
import { createHash } from 'node:crypto';
import { armarPrompt } from '../src/cerebro/instrucciones';
import { ConfiguracionIaEnCaliente, type ConfiguracionIaEfectiva, type FuenteConfiguracionIa } from '../src/nucleo/config-ia';
import { conversacion, texto } from '../test/cerebro-herramientas-apoyo';

const url = (process.env['CRM_URL'] ?? 'http://127.0.0.1:4000/api/interno/agente').replace(/\/$/, '');
const token = process.env['AGENTE_TOKEN_SERVICIO'] ?? '';
if (!token) {
  console.error('Falta AGENTE_TOKEN_SERVICIO (el token de servicio del CRM local).');
  process.exit(2);
}
const espera = Number(process.argv[process.argv.indexOf('--esperar') + 1] ?? 0) || 0;
const cabeceras = { Authorization: `Bearer ${token}`, Accept: 'application/json' };

const fuente: FuenteConfiguracionIa = {
  async configuracionIa(estado, etag) {
    const r = await fetch(`${url}/ia${estado === 'borrador' ? '?estado=borrador' : ''}`, { headers: { ...cabeceras, ...(etag ? { 'If-None-Match': etag } : {}) } });
    if (r.status === 304) return { estado: 304 };
    if (!r.ok) throw new Error(`GET /ia respondió ${r.status}`);
    return { estado: 200, cuerpo: await r.json(), etag: r.headers.get('etag') };
  },
  async iaServicios() {
    const r = await fetch(`${url}/ia/servicios`, { headers: cabeceras });
    if (!r.ok) throw new Error(`GET /ia/servicios respondió ${r.status}`);
    return r.json();
  },
};

async function versionPublicada(): Promise<number> {
  const r = await fetch(`${url}/ia`, { headers: cabeceras });
  const c = (await r.json()) as { version?: number };
  return typeof c.version === 'number' ? c.version : 0;
}

const caliente = new ConfiguracionIaEnCaliente(fuente, { warn: (m) => console.log(`  aviso: ${m}`) });
const conv = conversacion();

async function turno(etiqueta: string, version: number): Promise<{ prompt: string; config: ConfiguracionIaEfectiva }> {
  const config = await caliente.paraLaVersion(version);
  let prompt = '';
  await conv.turno('hola, ¿qué hacen ustedes?', [
    (m) => {
      prompt = String(m[0]?.content ?? '');
      return texto(JSON.stringify({ texto: 'Hola 🌸', afirmaciones: [], afirmaCupoApartado: false, afirmaCitaConfirmada: false, riesgo: 'ninguno', tema: 'informacion', abuso: 'ninguno' }));
    },
  ], { configuracionIa: config });
  const armado = armarPrompt({ config, costoAsesoriaCop: 300_000, iaConfirma: false });
  console.log(`\n${etiqueta}: versión ${config.version} (${config.origen}), prompt de ${prompt.length} caracteres, huella ${createHash('sha256').update(prompt).digest('hex').slice(0, 12)}`);
  for (const s of armado.secciones) console.log(`  · ${s.titulo}: ${s.origen}`);
  return { prompt, config };
}

async function main(): Promise<void> {
const v1 = await versionPublicada();
const primero = await turno('Turno 1', v1);
if (!espera) {
  console.log('\nSin --esperar: solo el turno 1. Para probar un cambio en caliente, corre con --esperar <segundos> y publica en el panel.');
  process.exit(0);
}
console.log(`\nEsperando hasta ${espera} s a que se publique una versión nueva en el panel (hoy: ${v1})…`);
const hasta = Date.now() + espera * 1000;
let v2 = v1;
while (v2 === v1 && Date.now() < hasta) {
  await new Promise((r) => setTimeout(r, 5_000));
  // El CRM puede reiniciarse mientras tanto (una migración): se sigue esperando.
  v2 = await versionPublicada().catch(() => v1);
}
if (v2 === v1) {
  console.log('No se publicó ninguna versión nueva en ese tiempo.');
  process.exit(1);
}
const segundo = await turno('Turno 2 (mismo proceso, sin reiniciar)', v2);
const cambio = segundo.prompt !== primero.prompt;
const antes = primero.prompt.split('\n');
const despues = segundo.prompt.split('\n');
const quitadas = antes.filter((l) => !despues.includes(l)).slice(0, 8);
const nuevas = despues.filter((l) => !antes.includes(l)).slice(0, 8);
console.log(`\n¿El turno 2 usa lo publicado? ${cambio ? 'sí' : 'NO'}. Líneas del prompt que cambiaron:`);
console.log(quitadas.map((l) => `  - ${l.slice(-200)}`).join('\n') || '  (ninguna quitada)');
console.log(nuevas.map((l) => `  + ${l.slice(-200)}`).join('\n') || '  (ninguna nueva)');
process.exit(cambio ? 0 : 1);
}

void main();
