/**
 * Carga `propuesta-carga.json` en un CRM por su API de carga (`/api/interno/catalogo-agente/carga/*`), que usa los
 * mismos casos de uso y validaciones que el panel y deja auditoría con origen «carga».
 *
 *   CRM_URL=http://127.0.0.1:3000 CRM_TOKEN_CARGA_CATALOGO=… npx tsx scripts/catalogo-agente/cargar.ts [--simular]
 *
 *  · Idempotente: lo que ya está igual responde «sin_cambios» y no se escribe ni se audita. Correrlo dos veces no duplica.
 *  · `--simular`: dice qué crearía o cambiaría, sin escribir nada.
 *  · `--solo-temas` (MODULO-IA, ): carga solo el conocimiento de la
 *    negocio (los temas), la primera carga de la sección «Conocimiento» del módulo «Inteligencia artificial». Después,
 *    el negocio lo edita desde el panel. Correrlo otra vez no pisa lo que no cambió en la propuesta (idempotente).
 *  · El CRM debe tener `CRM_TOKEN_CARGA_CATALOGO` (la misma credencial); sin ella responde 401. Es otra credencial que
 *    la del agente. `/api/interno/` no se publica fuera del servidor: se corre desde dentro de la red del CRM.
 *  · Seguro contra el destino equivocado: si `CRM_URL` no es local (localhost, 127.0.0.1, crm-api), exige además
 *    `CARGA_CONFIRMO_DESTINO=<host>` con el mismo host. Producción solo con orden expresa del equipo.
 *  · Orden: servicios (con su ficha), luego «si preguntan por» (que apuntan a servicios) y luego los temas.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Resultado { accion: 'creado' | 'actualizado' | 'sin_cambios'; id: string | null; cambios: string[]; simulado: boolean }
interface Propuesta {
  servicios: { servicio: { codigo: string; nombre: string }; ficha: unknown }[];
  siPreguntan: { entrada: { clave: string } }[];
  temas: { tema: { clave: string } }[];
}

const LOCALES = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'crm-api']);

async function principal(): Promise<void> {
  const url = (process.env.CRM_URL ?? '').replace(/\/+$/, '');
  const token = process.env.CRM_TOKEN_CARGA_CATALOGO ?? '';
  const simular = process.argv.includes('--simular');
  const soloTemas = process.argv.includes('--solo-temas');
  const archivo = process.env.CARGA_ARCHIVO ?? join(__dirname, 'propuesta-carga.json');
  if (!url || !token) throw new Error('Faltan CRM_URL o CRM_TOKEN_CARGA_CATALOGO.');
  const host = new URL(url).hostname;
  if (!LOCALES.has(host) && process.env.CARGA_CONFIRMO_DESTINO !== host) {
    throw new Error(`«${host}» no es un CRM local. Para cargar ahí hace falta CARGA_CONFIRMO_DESTINO=${host} (solo con orden expresa del equipo).`);
  }
  const propuesta = JSON.parse(readFileSync(archivo, 'utf8')) as Propuesta;

  const llamar = async <T>(metodo: 'GET' | 'POST', ruta: string, cuerpo?: unknown): Promise<T> => {
    const r = await fetch(`${url}/api/interno/catalogo-agente/carga/${ruta}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    const texto = await r.text();
    if (!r.ok) throw new Error(`${metodo} ${ruta} → ${r.status}: ${texto.slice(0, 800)}`);
    return JSON.parse(texto) as T;
  };

  const antes = await llamar<{ servicios: { codigo: string; nombre: string; activo: boolean }[] } & Record<string, unknown>>('GET', 'resumen');
  console.log(`Destino ${url}${simular ? ' (SIMULACIÓN: no se escribe nada)' : ''}${soloTemas ? ' · solo el conocimiento (temas)' : ''}`);

  const cuenta = { creado: 0, actualizado: 0, sin_cambios: 0 };
  const cambios: string[] = [];
  const anotar = (tipo: string, nombre: string, r: Resultado) => {
    cuenta[r.accion]++;
    if (r.accion !== 'sin_cambios') cambios.push(`${r.accion.padEnd(11)} ${tipo} «${nombre}»${r.cambios.length ? `: ${r.cambios.join(', ')}` : ''}`);
  };
  for (const p of soloTemas ? [] : propuesta.servicios) {
    anotar('servicio', p.servicio.nombre, await llamar<Resultado>('POST', 'servicio', { ...p, simular }));
  }
  for (const s of soloTemas ? [] : propuesta.siPreguntan) {
    anotar('si-preguntan', s.entrada.clave, await llamar<Resultado>('POST', 'si-preguntan', { entrada: s.entrada, simular }));
  }
  for (const t of propuesta.temas) {
    anotar('tema', t.tema.clave, await llamar<Resultado>('POST', 'tema', { tema: t.tema, simular }));
  }

  const despues = await llamar<Record<string, unknown> & { servicios: { codigo: string; nombre: string; activo: boolean; conFicha: boolean }[] }>('GET', 'resumen');
  const deLaPropuesta = new Set(propuesta.servicios.map(p => p.servicio.nombre.toLowerCase()));
  const ajenos = soloTemas ? [] : despues.servicios.filter(p => p.activo && !p.conFicha && !deLaPropuesta.has(p.nombre.toLowerCase()));
  for (const linea of cambios) console.log(linea);
  console.log(
    JSON.stringify(
      {
        servicios: soloTemas ? 0 : propuesta.servicios.length,
        siPreguntan: soloTemas ? 0 : propuesta.siPreguntan.length,
        temas: propuesta.temas.length,
        acciones: cuenta,
        crmAntes: { ...antes, servicios: antes.servicios.length },
        crmDespues: { ...despues, servicios: despues.servicios.length },
        // Servicios activos que ya estaban en el CRM y no vienen en la propuesta: decidir si se desactivan o se fusionan.
        activosFueraDeLaPropuesta: ajenos.map(p => `${p.codigo} ${p.nombre}`),
      },
      null,
      2,
    ),
  );
}

principal().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
