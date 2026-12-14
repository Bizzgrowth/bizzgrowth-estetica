/**
 * (fase 2): carga en el CRM el material que sacó `extraer.sh` y los borradores de promoción de
 * `borradores-promociones.json`, por la API interna de carga (la misma credencial que el catálogo,
 * `CRM_TOKEN_CARGA_CATALOGO`). Todo entra POR CONFIRMAR y APAGADO: el negocio lo revisa en «Inteligencia artificial ›
 * Material para enviar» y en «Promociones», y enciende lo que esté bien. Nada se enciende solo.
 *
 *   CRM_URL=http://crm-api:4000 CRM_TOKEN_CARGA_CATALOGO=… MATERIAL_DIR=/m node cargar.ts [--simular] [--imagenes=<huella>,…]
 *
 *  · Idempotente: lo que ya está igual responde «sin_cambios»; lo que el negocio ya encendió o confirmó no se toca.
 *  · `--simular`: dice qué crearía, sin escribir.
 *  · `--imagenes=`: las huellas (de Chatwoot) de las fichas que el negocio autorizó por escrito. Sin eso, ninguna imagen.
 *  · Seguro contra el destino equivocado, como `catalogo-agente/cargar.ts`: un CRM que no es local pide `CARGA_CONFIRMO_DESTINO`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { leerManifiesto, seleccionar } from './seleccion.ts';

const LOCALES = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'crm-api']);

async function principal(): Promise<void> {
  const url = (process.env.CRM_URL ?? '').replace(/\/+$/, '');
  const token = process.env.CRM_TOKEN_CARGA_CATALOGO ?? '';
  const dir = process.env.MATERIAL_DIR ?? '';
  const simular = process.argv.includes('--simular');
  const imagenes = new Set((process.argv.find((a) => a.startsWith('--imagenes='))?.slice('--imagenes='.length) ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  if (!url || !token) throw new Error('Faltan CRM_URL o CRM_TOKEN_CARGA_CATALOGO.');
  const host = new URL(url).hostname;
  if (!LOCALES.has(host) && process.env.CARGA_CONFIRMO_DESTINO !== host) throw new Error(`«${host}» no es un CRM local. Hace falta CARGA_CONFIRMO_DESTINO=${host}.`);

  const llamar = async (ruta: string, cuerpo: unknown): Promise<{ accion: string; id: string | null; cambios: string[] }> => {
    const r = await fetch(`${url}/api/interno/catalogo-agente/carga/${ruta}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
    });
    const texto = await r.text();
    if (!r.ok) throw new Error(`POST ${ruta} → ${r.status}: ${texto.slice(0, 600)}`);
    return JSON.parse(texto) as { accion: string; id: string | null; cambios: string[] };
  };

  console.log(`Destino ${url}${simular ? ' (SIMULACIÓN: no se escribe nada)' : ''}`);
  const cuenta: Record<string, number> = {};
  if (dir) {
    const { cargar, descartados } = seleccionar(leerManifiesto(readFileSync(join(dir, 'manifiesto.tsv'), 'utf8')), imagenes);
    for (const d of descartados) console.log(`  fuera: ${d.que} — ${d.motivo}`);
    for (const s of cargar) {
      const { archivo, ...resto } = s;
      const base64 = archivo ? readFileSync(join(dir, archivo)).toString('base64') : null;
      const r = await llamar('material', { ...resto, ...(base64 ? { base64 } : {}), simular });
      cuenta[r.accion] = (cuenta[r.accion] ?? 0) + 1;
      console.log(`  material ${r.accion}: ${s.titulo} (${s.conversaciones} conversaciones)`);
    }
  } else {
    console.log('  sin MATERIAL_DIR: solo los borradores de promoción');
  }
  const borradores = JSON.parse(readFileSync(process.env.BORRADORES_ARCHIVO ?? fileURLToPath(new URL('./borradores-promociones.json', import.meta.url)), 'utf8')) as { borradores: Record<string, unknown>[] };
  for (const b of borradores.borradores) {
    const r = await llamar('promocion-borrador', { ...b, simular });
    cuenta[`promoción ${r.accion}`] = (cuenta[`promoción ${r.accion}`] ?? 0) + 1;
    console.log(`  promoción ${r.accion}: ${String(b['clave'])}`);
  }
  console.log(`Resumen: ${JSON.stringify(cuenta)}. Todo queda por confirmar y apagado.`);
}

principal().catch((error) => {
  console.error(String(error instanceof Error ? error.message : error));
  process.exit(1);
});
