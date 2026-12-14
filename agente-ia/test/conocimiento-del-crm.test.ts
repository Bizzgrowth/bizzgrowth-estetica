/**
 * (DUPLICACION-MODULO-IA.md): el agente con IA (`AGENTE_CEREBRO=herramientas`)
 * toma TODO el conocimiento del negocio del CRM, nunca de `agente-ia/conocimiento/*.json`.
 *  1. Con un CRM falso que devuelve un «no se hace», una pregunta frecuente o un hecho DISTINTOS de los del JSON local, el
 *     agente usa los del CRM (y no afirma lo que solo dice el JSON).
 *  2. Sin respuesta del CRM, la última respuesta buena guardada (memoria y base del agente, sql/016), nunca el JSON.
 *  3. Si nunca se leyó: no afirma datos del negocio, ofrece la asesoría y lo deja en /salud y en la traza.
 *  4. Arquitectura: ningún archivo de `src/cerebro/` lee `conocimiento/*.json`, ni directo ni durante un turno.
 * Todo sintético.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { AlmacenConocimientoPg, CacheConocimientoCrm, claveDeConsulta, REINTENTO_CONOCIMIENTO_MS, type AlmacenConocimiento } from '../src/cerebro/cache-conocimiento';
import { ConocimientoDelCrm } from '../src/cerebro/catalogo';
import { bloqueHechos, hechosDelTurno, ID_SIN_CRM } from '../src/cerebro/hechos';
import { ControladorSalud } from '../src/http/controladores';
import { Historial } from '../src/llm/historial';
import { relojAgenda } from '../src/motor/agenda-tiempo';
import type { BaseDatos } from '../src/nucleo/base-datos';
import type { Colas } from '../src/nucleo/colas';
import type { Configuracion } from '../src/nucleo/configuracion';
import { Rafaga } from '../src/turnos/rafaga';
import { basePGlite } from './apoyo';
import { AHORA, conocimientoCaido, conversacion, crmFalso, herramienta, resultadoDe, texto } from './cerebro-herramientas-apoyo';

const relojAntes = relojAgenda.ahora;
before(() => {
  relojAgenda.ahora = () => AHORA;
});
after(() => {
  relojAgenda.ahora = relojAntes;
});

const SIN_PRIMER = { primerMensaje: false } as const;
const prefijo = (vistas: { mensajes: { role: string; content?: string | null }[] }[]) =>
  vistas[0]!.mensajes.filter((m) => m.role === 'system' && String(m.content).startsWith('HECHOS')).map((m) => String(m.content)).join('\n');

/** Un CRM con conocimiento DISTINTO del de los JSON locales (los JSON dicen: PLAN_PLUS → Epsilonex y Deltacel; sí atienden hombres; un proceso suave o tópica; no hacen plan integral). */
function crmDistinto() {
  const llamadas: string[] = [];
  return {
    llamadas,
    agenteCatalogoBuscar: async (q: string) => {
      llamadas.push(`buscar:${q}`);
      return /plan plus/i.test(q)
        ? { resultados: [], siPreguntanPor: [{ pregunta: 'PLAN_PLUS', tipo: 'no_se_hace', respuesta: 'Dato de prueba del CRM: no lo hacemos.', servicio: 'Morpheus 8', porConfirmar: false }] }
        : /servicio/i.test(q)
          ? { resultados: [{ nombre: 'Plan integral de prueba', resumen: 'Qué es: servicio de prueba que el CRM sí tiene.', precioDecible: null }], siPreguntanPor: [] }
          : { resultados: [], siPreguntanPor: [] };
    },
    agenteCatalogoIndice: async () => {
      llamadas.push('indice');
      return { servicios: ['Morpheus 8', 'Plan integral de prueba'], noSeHace: [{ pregunta: 'Plan de cuidado de prueba', servicio: 'Morpheus 8', porConfirmar: false }, { pregunta: 'Algo por confirmar', servicio: null, porConfirmar: true }] };
    },
    agenteNegocio: async (tema: string) => {
      llamadas.push(`negocio:${tema}`);
      return /hombre/i.test(tema) ? { datos: [{ tema: '¿Atienden hombres?', valor: 'Dato de prueba del CRM: por ahora solo atendemos mujeres.' }] } : { datos: [] };
    },
    agenteNegocioCategoria: async (categoria: string) => {
      llamadas.push(`categoria:${categoria}`);
      return categoria === 'reglas_servicios'
        ? { temas: [{ clave: 'regla-dolor', categoria, tema: 'Dolor', valor: 'Dato de prueba del CRM: se usa el proceso con crema durante 40 minutos.', porConfirmar: false }, { clave: 'regla-edad', categoria, tema: 'Edad', valor: 'Por confirmar: desde los 18 años.', porConfirmar: true }] }
        : { temas: [{ clave: 'negocio-parqueadero', categoria, tema: 'Parqueadero', valor: 'Dato de prueba del CRM: parqueadero con convenio en el edificio vecino.', porConfirmar: false }, { clave: 'negocio-devoluciones', categoria, tema: 'Devoluciones', valor: 'Texto largo de devoluciones.', porConfirmar: false }] };
    },
    agenteReglas: async () => ({ reglas: [{ tema: 'precio', texto: 'Regla de prueba del CRM.' }] }),
  };
}

describe('el agente con IA usa lo del CRM aunque el JSON local diga otra cosa', () => {

  it('pregunta frecuente: la respuesta del CRM (datos_negocio), no la del JSON («sí, atendemos hombres»)', async () => {
    const crm = Object.assign(crmFalso(), crmDistinto());
    const c = conversacion({ crm });
    const t = await c.turno('atienden hombres?', [herramienta(['datos_negocio', { tema: 'atienden hombres' }]), texto('Por ahora solo atendemos mujeres 🌸')], SIN_PRIMER);
    const d = JSON.stringify(resultadoDe(t.modelo.vistas, 'datos_negocio'));
    assert.match(d, /solo atendemos mujeres/);
    assert.doesNotMatch(d, /atendemos hombres/i);
    // Y en los HECHOS de la vista previa (con el mensaje): el id de la pregunta frecuente del CRM.
    const h = await hechosDelTurno({ mensajes: ['atienden hombres?'], servicioActual: null, costoAsesoriaCop: 300_000, conocimiento: new ConocimientoDelCrm(crmDistinto()) });
    assert.match(bloqueHechos(h), /\[H-FAQ-ATIENDEN-HOMBRES\] ¿Atienden hombres\? Dato de prueba del CRM: por ahora solo atendemos mujeres/);
  });

  it('hechos fijos del prefijo: dolor y parqueadero del CRM (solo vigentes), lo que no se hace del índice; nada del JSON', async () => {
    const crm = Object.assign(crmFalso(), crmDistinto());
    const c = conversacion({ crm });
    const t = await c.turno('hola', [texto('Hola 🌸 ¿En qué te ayudo?')], SIN_PRIMER);
    const p = prefijo(t.modelo.vistas);
    assert.match(p, /\[H-TEMA-REGLA-DOLOR\] Dolor: Dato de prueba del CRM: se usa el proceso con crema durante 40 minutos/);
    assert.match(p, /\[H-TEMA-NEGOCIO-PARQUEADERO\] Parqueadero: Dato de prueba del CRM: parqueadero con convenio/);
    assert.match(p, /\[H-NO-SE-HACE\] El negocio NO hace: Plan de cuidado de prueba \(en su lugar: Morpheus 8\)\./);
    // Los demás temas vigentes, solo por su nombre; lo «por confirmar», ni eso.
    assert.match(p, /\[H-TEMAS\] Otros temas publicados por el negocio[^\n]*Devoluciones/);
    assert.doesNotMatch(p, /Algo por confirmar|desde los 18 años|Texto largo de devoluciones/);
    // Nada de lo que solo dicen los JSON locales (la base: «un proceso suave o tópica»; el catálogo: «el plan integral»).
    assert.doesNotMatch(p, /tópica|el plan integral|plan a medida/);
    assert.match(p, /\[H-ASESORIA\] La asesoría cuesta \$300\.000/);
  });

  it('la asesoría: las condiciones publicadas en el módulo IA', async () => {
    const h = await hechosDelTurno({ mensajes: [], servicioActual: null, costoAsesoriaCop: 250_000, conocimiento: new ConocimientoDelCrm(crmDistinto()), condicionesAsesoria: 'Se abona si haces el servicio en 30 días.' });
    assert.equal(h.find((x) => x.id === 'H-ASESORIA')!.texto, 'La asesoría cuesta $250.000. Condiciones: Se abona si haces el servicio en 30 días.');
  });
});

/** Un almacén en memoria (como la base del agente): sobrevive a un «reinicio» (otra caché, el mismo almacén). */
function almacenEnMemoria(): AlmacenConocimiento & { filas: Map<string, unknown> } {
  const filas = new Map<string, unknown>();
  return {
    filas,
    async leer(clave) {
      return filas.has(clave) ? JSON.parse(JSON.stringify(filas.get(clave))) : null;
    },
    async guardar(clave, _tipo, cuerpo) {
      filas.set(clave, cuerpo);
    },
  };
}

describe('sin respuesta del CRM: la última respuesta buena, nunca el JSON', () => {

  it('tras un fallo no se le vuelve a preguntar al CRM en cada consulta (cada intento espera el plazo); pasado el tiempo, sí', async () => {
    let ahora = 1_000_000;
    let fallos = 0;
    const cache = new CacheConocimientoCrm(null, undefined, () => ahora);
    const k = new ConocimientoDelCrm({ agenteNegocio: async () => { fallos += 1; throw new Error('crm caído'); } }, cache);
    await k.datosNegocio('parqueadero');
    await k.datosNegocio('horario');
    assert.equal(fallos, 1);
    ahora += REINTENTO_CONOCIMIENTO_MS;
    await k.datosNegocio('horario');
    assert.equal(fallos, 2);
  });

  it('un rechazo del CRM a una consulta (400) no cuenta como CRM caído', async () => {
    const cache = new CacheConocimientoCrm();
    const rechazo = Object.assign(new Error('400'), { estado: 400 });
    let n = 0;
    const k = new ConocimientoDelCrm({ agenteCatalogoBuscar: async (q) => { n += 1; if (q === 'x') throw rechazo; return { resultados: [] }; } }, cache);
    assert.deepEqual(await k.buscarServicio('x'), { fuente: 'crm', valor: [] });
    await k.buscarServicio('plan premium');
    assert.equal(n, 2);
  });

  it('la caché en la base del agente (sql/016, PGlite con el Migrador real)', async () => {
    const { db } = await basePGlite();
    const almacen = new AlmacenConocimientoPg(db as unknown as BaseDatos);
    await almacen.guardar('indice', 'indice', { servicios: ['A'] });
    await almacen.guardar('indice', 'indice', { servicios: ['B'] });
    assert.deepEqual(await almacen.leer('indice'), { servicios: ['B'] });
    assert.equal(await almacen.leer('no-esta'), null);
  });
});

describe('nunca leído y sin CRM: no afirma, ofrece la asesoría, avisa en la traza y en /salud', () => {
  it('el prefijo lleva H-SIN-CRM (y nada de los JSON), las herramientas dicen que no hay datos y la traza lo lista', async () => {
    const c = conversacion({ crm: crmFalso({ caido: true }) });
    const t = await c.turno('qué servicios tienen?', [herramienta(['datos_negocio', { tema: 'servicios' }], ['consultar_reglas', { tema: 'precio' }]), texto('Ahora no tengo ese dato a mano 🌸 Una asesora te lo confirma; ¿quieres que te muestre horarios para la asesoría?')], SIN_PRIMER);
    const p = prefijo(t.modelo.vistas);
    assert.match(p, /\[H-SIN-CRM\][^\n]*ofrécele la asesoría/);
    assert.doesNotMatch(p, /H-CATALOGO|H-NO-SE-HACE|H-TEMA-|tópica|Plan premium/);
    for (const h of ['datos_negocio', 'consultar_reglas']) {
      const r = resultadoDe(t.modelo.vistas, h) as { sinDatos?: boolean; nota?: string };
      assert.equal(r.sinDatos, true, h);
      assert.match(r.nota ?? '', /ofrécele la asesoría/);
    }
    assert.ok(t.r!.flags.includes('conocimiento:sin_crm'));
    assert.ok(t.r!.traza.conocimiento.some((x) => x.clave === ID_SIN_CRM), JSON.stringify(t.r!.traza.conocimiento));
  });

  it('/salud dice de dónde sale el conocimiento y avisa si no hay CRM ni copia', async () => {
    const configuracion = { redisUrl: 'redis://127.0.0.1:1', redisVolatilUrl: null, llm: { proveedor: 'deepseek', respaldo: [], clave: 'x' } } as unknown as Configuracion;
    const rafaga = new Rafaga(configuracion);
    const historial = new Historial(configuracion);
    try {
      const db = { query: async () => ({ rows: [{}], rowCount: 1 }) } as unknown as BaseDatos;
      const colas = { viva: async () => true } as unknown as Colas;
      const cache = new CacheConocimientoCrm();
      await new ConocimientoDelCrm(conocimientoCaido(), cache).datosNegocio('parqueadero');
      const r = (await new ControladorSalud(db, colas, rafaga, historial, undefined, undefined, undefined, undefined, undefined, cache).salud()) as Record<string, unknown>;
      const k = r['conocimientoCrm'] as { origen: string; aviso: string | null; sinDatos: number };
      assert.equal(k.origen, 'sin_crm');
      assert.equal(k.sinDatos, 1);
      assert.match(k.aviso ?? '', /no afirma datos del negocio y ofrece la asesoría/);
    } finally {
      await rafaga.onModuleDestroy();
      await historial.onModuleDestroy();
    }
  });
});

describe('arquitectura: el cerebro no lee los JSON de conocimiento', () => {
  const DIR = join(__dirname, '..', 'src', 'cerebro');
  /**
   * Excepciones justificadas (ninguna hoy). Una entrada: `archivo` → por qué puede tocar `conocimiento/`. Lo que se use en
   * el modo con IA no puede estar aquí.
   */
  const EXCEPCIONES: Readonly<Record<string, string>> = {};

  it('ningún archivo de src/cerebro/ lee archivos ni importa los lectores de conocimiento/ (base(), catalogo(), manual…)', () => {
    const malos: string[] = [];
    for (const f of readdirSync(DIR).filter((x) => x.endsWith('.ts'))) {
      if (EXCEPCIONES[f]) continue;
      const fuente = readFileSync(join(DIR, f), 'utf8');
      // Solo el código (sin comentarios): los comentarios pueden nombrar los JSON para explicar que ya no se leen.
      const codigo = fuente.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      if (/from ['"](?:node:)?fs['"]|require\(['"](?:node:)?fs['"]\)|readFileSync|existsSync|readFile\b/.test(codigo)) malos.push(`${f}: lee archivos (fs)`);
      if (/from ['"]\.\.\/conocimiento\//.test(codigo.replace(/import type [^;]+;/g, ''))) malos.push(`${f}: importa de ../conocimiento/`);
      if (/\bbase\(\)|\bcatalogo\(\)|\.json['"]/.test(codigo)) malos.push(`${f}: base(), catalogo() o un .json`);
      if (/\b(?:noSeRealizaEn|fueraDeCatalogoEn|serviciosEnTexto|queEsSegunElManual|cuidadosPublicados|buscarEnBase|bloqueBase|paraElModelo)\b/.test(codigo)) malos.push(`${f}: usa un lector de la base local`);
    }
    assert.deepEqual(malos, []);
  });

  /**
   * Lecturas de `conocimiento/*.json` permitidas DURANTE un turno con IA, fuera de `src/cerebro/`, con su justificación.
   * Solo una: la seudonimización (`src/llm/seudonimizar.ts`, `esDelCatalogo`) carga una vez los NOMBRES de los servicios
   * para no tapar «es para Plan completo» como si fuera el nombre de una persona. No es conocimiento que el agente afirme ni
   * que llegue al modelo o al cliente: solo decide si una frase se tapa con [NOMBRE]. Pasarla al CRM pide que el índice
   * del catálogo traiga los sinónimos (propuesto en PENDIENTES).
   */
  const LECTURAS_PERMITIDAS: readonly { archivoDeLaPila: string; porque: string }[] = [{ archivoDeLaPila: 'src/llm/seudonimizar.ts', porque: 'nombres de servicios para no seudonimizarlos como nombres de persona' }];

  it('durante un turno con IA (proceso aparte, después de cargar los módulos) no se lee ningún conocimiento/*.json salvo la excepción listada', () => {
    const r = spawnSync(process.execPath, ['--import', 'tsx', join(__dirname, 'apoyo-h09-lecturas.ts')], { cwd: join(__dirname, '..'), encoding: 'utf8', timeout: 120_000 });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const salida = JSON.parse(r.stdout.trim().split('\n').at(-1)!) as { lecturas: { archivo: string; pila: string[] }[]; turnos: number; texto: string };
    assert.equal(salida.turnos, 3, r.stdout);
    const prohibidas = salida.lecturas.filter((l) => !LECTURAS_PERMITIDAS.some((p) => l.pila.some((x) => x.includes(p.archivoDeLaPila))));
    assert.deepEqual(prohibidas, []);
    // Y ninguna lectura, ni la permitida, viene de src/cerebro/ directamente.
    assert.ok(salida.lecturas.every((l) => !/^at .*src\/cerebro\//.test(l.pila[0] ?? '')), JSON.stringify(salida.lecturas));
  });
});
