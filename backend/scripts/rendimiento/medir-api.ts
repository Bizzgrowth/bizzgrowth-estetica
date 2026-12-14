/**
 * latencia (p50/p95) y peso de las lecturas pesadas del CRM, contra una API local sembrada con
 * `sembrar.ts` y el Chatwoot falso. Entra como admin, calienta cada ruta 3 veces y la pide REPETICIONES veces seguidas
 * (una a la vez: es lo que espera una persona del panel), con `Accept-Encoding: gzip, br` como el navegador.
 *
 * Columnas: p50 y p95 en ms (hasta el último byte), «kB»: lo que viajó (comprimido si el servidor comprime), «kB sin
 * comprimir»: el JSON, «kB con gzip»: ese JSON con gzip nivel 5 (lo que hace el `encode gzip` del Caddy de producción,
 * `ops/compose/prod/borde/Caddyfile`; la API local no comprime) y «comprime»: la `Content-Encoding` que devolvió.
 * Las filas de Leads llevan `pagina`: la API de antes de no lo miraba y devolvía la lista entera (hasta 5.000
 * leads), que es lo que pedía el panel entonces; la de después devuelve esa página.
 *
 * Uso: `API=http://127.0.0.1:4410/api npx tsx scripts/rendimiento/medir-api.ts > salida.md` (SALIDA_JSON=ruta para
 * guardar además los números en JSON; SOLO=<expresión> para medir solo las filas cuyo nombre la cumple). Solo lee:
 * ninguna ruta de la lista escribe.
 */
import { writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';

const API = (process.env.API ?? 'http://127.0.0.1:4410/api').replace(/\/$/, '');
const CORREO = process.env.CORREO ?? 'admin@crm.local';
const CLAVE = process.env.CLAVE ?? 'Cambiar-local-12';
const REPETICIONES = Number(process.env.REPETICIONES ?? 20);

interface Respuesta { estado: number; ms: number; bytes: number; plano: number; codificacion: string; cuerpo: string; restantes: number }

function pedir(metodo: string, ruta: string, cabeceras: Record<string, string>, cuerpo?: string): Promise<Respuesta> {
  return new Promise((resolver, rechazar) => {
    const inicio = process.hrtime.bigint();
    const url = new URL(`${API}/${ruta}`);
    const req = request(url, { method: metodo, headers: { 'accept-encoding': 'gzip, br', ...cabeceras } }, res => {
      const trozos: Buffer[] = [];
      res.on('data', (t: Buffer) => trozos.push(t));
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - inicio) / 1e6;
        const crudo = Buffer.concat(trozos);
        const codificacion = String(res.headers['content-encoding'] ?? '');
        const plano = codificacion === 'gzip' ? gunzipSync(crudo) : codificacion === 'br' ? brotliDecompressSync(crudo) : crudo;
        const restantes = Number(res.headers['x-ratelimit-restantes'] ?? 100);
        resolver({ estado: res.statusCode ?? 0, ms, bytes: crudo.length, plano: plano.length, codificacion: codificacion || 'no', cuerpo: plano.toString('utf8'), restantes });
      });
    });
    req.on('error', rechazar);
    if (cuerpo) req.end(cuerpo);
    else req.end();
  });
}

/**
 * El CRM limita las peticiones por origen y minuto (`nucleo/limitador.ts`): con pocas restantes se espera a la ventana
 * siguiente, fuera de la medición, para no medir respuestas 429.
 */
async function pedirMedida(ruta: string, cabeceras: Record<string, string>): Promise<Respuesta> {
  const r = await pedir('GET', ruta, cabeceras);
  if (r.restantes <= 3) await new Promise(fin => setTimeout(fin, 61_000));
  return r;
}

function percentil(valores: number[], p: number): number {
  const orden = [...valores].sort((a, b) => a - b);
  return orden[Math.min(orden.length - 1, Math.ceil((p / 100) * orden.length) - 1)]!;
}

async function main(): Promise<void> {
  const sesion = await pedir('POST', 'sesion', { 'content-type': 'application/json' }, JSON.stringify({ email: CORREO, contrasena: CLAVE }));
  if (sesion.estado !== 200 && sesion.estado !== 201) throw new Error(`No se pudo entrar (${sesion.estado}).`);
  const datos = JSON.parse(sesion.cuerpo) as { accessToken: string; cuentaActiva: { id: string } | null };
  const cuentas = JSON.parse((await pedir('GET', 'cuentas', { authorization: `Bearer ${datos.accessToken}` })).cuerpo) as { items: { id: string }[] };
  const cuentaId = datos.cuentaActiva?.id ?? cuentas.items[0]!.id;
  const cab = { authorization: `Bearer ${datos.accessToken}`, 'x-cuenta-id': cuentaId };
  const pipelines = JSON.parse((await pedir('GET', 'pipeline-asesoras/pipelines', cab)).cuerpo) as { id: string; nombre: string }[];
  const contact = pipelines.find(p => p.nombre === 'Contact center') ?? pipelines[0];
  // Un apellido de la siembra (`sembrar.ts`), en minúsculas y sin tilde, como lo escribe una asesora.
  const apellido = process.env.BUSCAR ?? 'osorio';

  const rutas: [string, string][] = [
    // Antes de la API no miraba los parámetros y devolvía la lista entera (hasta 5.000): lo que pedía el panel.
    ['Leads: lista, página 1', 'conversaciones/leads?pagina=1&porPagina=12'],
    [`Leads: búsqueda «${apellido}»`, `conversaciones/leads?pagina=1&porPagina=12&q=${encodeURIComponent(apellido)}`],
    ['Leads: estado «nuevo» y canal WhatsApp, página 3', 'conversaciones/leads?pagina=3&porPagina=12&estado=nuevo&canal=whatsapp'],
    ['Leads: por temperatura (`scoring/kanban`)', 'scoring/kanban'],
    ['Pipeline: lista de pipelines', 'pipeline-asesoras/pipelines'],
    ['Pipeline: tablero «Contact center»', `pipeline-asesoras/pipelines/${contact?.id}/tablero`],
    ['Dashboard (`panel/metricas?dias=30`)', 'panel/metricas?dias=30'],
    // El bloque de leads urgentes del Dashboard: antes de la API no miraba `limite` y mandaba las 2.000 filas.
    ['Dashboard: leads urgentes (`scoring/panel-leads`)', 'scoring/panel-leads?limite=5'],
    ['WhatsApp: tablero 30 días', 'conversaciones/tablero?dias=30'],
    ['Clientes: primera página', 'clientes'],
    [`Clientes: búsqueda «${apellido}»`, `clientes?q=${encodeURIComponent(apellido)}`],
    ['Clientes: resúmenes de WhatsApp', 'conversaciones/clientes'],
    ['Promociones', 'promociones'],
    ['Campañas: lista', 'campanas'],
    ['Campañas: estado del envío', 'envio-campanas/estado'],
    ['Campañas: métricas', 'metricas-campanas'],
    ['Supervisión: resumen ejecutivo', 'ejecutivo/resumen'],
  ];

  const filas: { nombre: string; ruta: string; estado: number; p50: number; p95: number; kB: number; kBPlano: number; kBGzip: number; codificacion: string }[] = [];
  const solo = process.env.SOLO ? new RegExp(process.env.SOLO) : null;
  for (const [nombre, ruta] of rutas.filter(([n]) => !solo || solo.test(n))) {
    for (let i = 0; i < 3; i++) await pedirMedida(ruta, cab);
    const tiempos: number[] = [];
    let ultima: Respuesta | null = null;
    for (let i = 0; i < REPETICIONES; i++) {
      ultima = await pedirMedida(ruta, cab);
      tiempos.push(ultima.ms);
    }
    filas.push({
      nombre,
      ruta,
      estado: ultima!.estado,
      p50: Math.round(percentil(tiempos, 50)),
      p95: Math.round(percentil(tiempos, 95)),
      kB: Math.round(ultima!.bytes / 102.4) / 10,
      kBPlano: Math.round(ultima!.plano / 102.4) / 10,
      kBGzip: Math.round(gzipSync(Buffer.from(ultima!.cuerpo, 'utf8'), { level: 5 }).length / 102.4) / 10,
      codificacion: ultima!.codificacion,
    });
  }
  const md = [
    `| Lectura | Estado | p50 ms | p95 ms | kB | kB sin comprimir | kB con gzip (como Caddy) | Comprime |`,
    `|---|---|---|---|---|---|---|---|`,
    ...filas.map(f => `| ${f.nombre} | ${f.estado} | ${f.p50} | ${f.p95} | ${f.kB} | ${f.kBPlano} | ${f.kBGzip} | ${f.codificacion} |`),
  ].join('\n');
  console.log(`${REPETICIONES} repeticiones por ruta tras 3 de calentamiento; ${new Date().toISOString()}; ${API}\n\n${md}`);
  if (process.env.SALIDA_JSON) writeFileSync(process.env.SALIDA_JSON, JSON.stringify(filas, null, 2));
}

void main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
