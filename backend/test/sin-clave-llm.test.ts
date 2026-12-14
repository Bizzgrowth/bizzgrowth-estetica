import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import ts from 'typescript';
import { PERMISOS } from '../../contratos/src/permisos';
import { AppModule } from '../src/app.module';
import { CasosAgente } from '../src/modulos/agente/casos-agente';
import { Configuracion } from '../src/nucleo/configuracion';
import { PERMISO } from '../src/nucleo/decoradores';
import { migracionesDelMigrador } from './apoyo-pglite';

/**
 * El CRM no guarda, no recibe y no lee la clave del modelo de lenguaje.
 *
 * La clave del proveedor vive solo en `llm-gateway` (ADR-005). Hasta el
 * el CRM tenía además una copia por cuenta, cifrada, con rutas
 * `PUT/DELETE /api/agente-ia/clave-llm`, una pestaña en el panel y
 * `LLM_API_KEY` de respaldo, aunque ya no llamaba a ningún modelo: un secreto
 * más que custodiar sin que sirviera para nada. Estas pruebas fallan si alguno
 * de esos caminos vuelve a abrirse.
 *
 * Lo que la 023 hace con el esquema se prueba sobre PostgreSQL en
 * `migraciones-d89.test.ts`; aquí, las rutas, el catálogo de permisos, el
 * texto de las migraciones posteriores y el código.
 */

const MINIMAS: Record<string, string> = {
  DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/d',
  JWT_SECRETO: 'secreto-de-prueba-largo',
  CIFRADO_CLAVE: 'a'.repeat(64),
  HMAC_CLAVE: 'b'.repeat(64),
};

/** Lo que delataría una ruta, un permiso o un campo de la clave del modelo. */
const SOSPECHOSO = /llm|credencial|api[-_ ]?key/i;

/** Nombre de variable de entorno de un modelo de lenguaje (`LLM_API_KEY`, `OPENAI_API_KEY`…). */
const VARIABLE_LLM = /^(LLM_[A-Z0-9_]*|PROVEEDOR_LLM[A-Z0-9_]*|DEEPSEEK(_[A-Z0-9_]*)?|OPENAI(_[A-Z0-9_]*)?)$/;

/**
 * Las rutas del agente, una por una. Añadir una exige cambiar esta lista, y
 * ese cambio pasa por revisión: es la forma de que una ruta de proveedor o de
 * clave no entre sin que nadie la mire.
 */
const RUTAS_DEL_AGENTE = [
  'DELETE /api/agente-ia/reglas/:id',
  'GET /api/agente-ia',
  'GET /api/agente-ia/historial',
  'GET /api/agente-ia/reglas',
  'PATCH /api/agente-ia',
  'PATCH /api/agente-ia/reglas/:id',
  'PATCH /api/agente-ia/reglas/guardas/:id',
  'POST /api/agente-ia/reglas',
  'POST /api/agente-ia/reglas/probar',
];

let previo: NodeJS.ProcessEnv;
beforeEach(() => {
  previo = { ...process.env };
  delete process.env.MODO_PROCESO;
  Object.assign(process.env, MINIMAS);
});
afterEach(() => {
  process.env = previo;
});

interface Ruta {
  controlador: string;
  metodo: string;
  ruta: string;
  permiso: string | undefined;
}

/** Controladores que sirve la API: los de `AppModule` y los de sus módulos importados. */
function controladoresRegistrados(modulo: object = AppModule, vistos = new Set<object>()): Function[] {
  if (vistos.has(modulo)) return [];
  vistos.add(modulo);
  const propios = (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, modulo) ?? []) as Function[];
  const importados = (Reflect.getMetadata(MODULE_METADATA.IMPORTS, modulo) ?? []) as object[];
  return [...propios, ...importados.flatMap(importado => controladoresRegistrados(importado, vistos))];
}

function comoLista(valor: unknown): string[] {
  if (valor === undefined) return [];
  return Array.isArray(valor) ? valor.map(String) : [String(valor)];
}

/** Todas las rutas HTTP del CRM, leídas de los decoradores de Nest (prefijo global `api`). */
function rutasDelCrm(): Ruta[] {
  const rutas: Ruta[] = [];
  for (const controlador of controladoresRegistrados()) {
    const bases = comoLista(Reflect.getMetadata(PATH_METADATA, controlador));
    const prototipo = controlador.prototype as Record<string, unknown>;
    for (const propiedad of Object.getOwnPropertyNames(prototipo)) {
      if (propiedad === 'constructor') continue;
      const manejador = prototipo[propiedad];
      if (typeof manejador !== 'function') continue;
      const caminos = comoLista(Reflect.getMetadata(PATH_METADATA, manejador));
      if (caminos.length === 0) continue;
      const metodo = Reflect.getMetadata(METHOD_METADATA, manejador) as RequestMethod;
      for (const base of bases) {
        for (const camino of caminos) {
          rutas.push({
            controlador: controlador.name,
            metodo: RequestMethod[metodo] ?? String(metodo),
            ruta: `/api/${base}/${camino}`.replace(/\/+/g, '/').replace(/\/$/, ''),
            permiso: Reflect.getMetadata(PERMISO, manejador) as string | undefined,
          });
        }
      }
    }
  }
  return rutas;
}

/** Quita los comentarios `--` y `/* … *\/` de un SQL: lo que cuenta es lo que se ejecuta. */
function sinComentariosSql(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
}

function archivosTs(directorio: string): string[] {
  return readdirSync(directorio).flatMap(nombre => {
    const ruta = join(directorio, nombre);
    if (statSync(ruta).isDirectory()) return archivosTs(ruta);
    return nombre.endsWith('.ts') ? [ruta] : [];
  });
}

describe('sin clave del modelo en el CRM', () => {
  it('las rutas del CRM se pueden leer (si no, las comprobaciones de abajo no prueban nada)', () => {
    const rutas = rutasDelCrm();
    assert.ok(rutas.length > 50, `solo se encontraron ${rutas.length} rutas`);
    assert.ok(
      rutas.some(r => r.ruta === '/api/agente-ia' && r.metodo === 'PATCH'),
      'falta PATCH /api/agente-ia: la lectura de metadatos dejó de funcionar',
    );
  });

  it('las rutas bajo /api/agente-ia son exactamente las de la lista', () => {
    const delAgente = rutasDelCrm()
      .filter(r => r.ruta === '/api/agente-ia' || r.ruta.startsWith('/api/agente-ia/'))
      .map(r => `${r.metodo} ${r.ruta}`)
      .sort();
    assert.deepEqual(delAgente, RUTAS_DEL_AGENTE, 'ruta nueva o retirada en /api/agente-ia: revisar contra ');
  });

  it('ninguna ruta del CRM es de clave, credencial o modelo de lenguaje', () => {
    const delatoras = rutasDelCrm().filter(r => SOSPECHOSO.test(r.ruta));
    assert.deepEqual(
      delatoras.map(r => `${r.metodo} ${r.ruta}`),
      [],
      'la clave del proveedor vive solo en llm-gateway',
    );
  });

  it('ninguna ruta exige el permiso de credenciales del modelo', () => {
    const conPermiso = rutasDelCrm().filter(r => r.permiso !== undefined && SOSPECHOSO.test(r.permiso));
    assert.deepEqual(conPermiso.map(r => `${r.metodo} ${r.ruta} → ${r.permiso}`), []);
  });

  it('el catálogo de permisos de contratos no tiene agente:credenciales', () => {
    const catalogo: readonly string[] = PERMISOS;
    assert.ok(catalogo.length > 20, 'el catálogo de permisos no se pudo leer');
    assert.equal(catalogo.includes('agente:credenciales'), false);
    assert.deepEqual(catalogo.filter(permiso => SOSPECHOSO.test(permiso)), []);
  });

  it('ninguna migración posterior a la 023 menciona agente:credenciales', async () => {
    // Las de la lista del migrador, que son las que se ejecutan…
    const delMigrador = (await migracionesDelMigrador())
      .filter(m => m.version > '023')
      .map(m => ({ nombre: m.version, sql: m.sql }));
    // …y las de la carpeta, por si una está escrita y aún sin registrar.
    const dir = join(process.cwd(), 'sql');
    const deCarpeta = readdirSync(dir)
      .filter(nombre => /^\d{3}_.*\.sql$/.test(nombre) && nombre.slice(0, 3) > '023')
      .map(nombre => ({ nombre, sql: readFileSync(join(dir, nombre), 'utf8') }));

    const mencionan = [...delMigrador, ...deCarpeta]
      .filter(m => /agente:credenciales/i.test(sinComentariosSql(m.sql)))
      .map(m => m.nombre);
    assert.deepEqual(mencionan, []);
  });

  it('la vista del agente no trae campos del modelo ni consulta columnas llm_', async () => {
    const consultas: string[] = [];
    const db = {
      query: async (sql: string) => {
        consultas.push(sql);
        return { rowCount: 0, rows: [] };
      },
    };
    const casos = new CasosAgente(db as never, {} as never);
    const contexto = { cuentaId: 'cuenta-1', solicitudId: 's-1', actor: { id: 'u-1' }, rol: {} };
    const vista = await casos.obtener(contexto as never);

    assert.deepEqual(Object.keys(vista.configuracion).filter(campo => /llm|clave|pista/i.test(campo)), []);
    // `llm_proveedor` y `llm_respaldo` (065) son nombres de proveedor, no claves:
    // el CRM sigue sin leer ni guardar nada que sea una clave del modelo.
    // La 115 añade otros cuatro nombres, tampoco claves: autorizados, modo, pausa y modelo elegido.
    // La 181 añade dos números: el porcentaje de cada proveedor y los segundos de espera a cada uno.
    assert.deepEqual(consultas.filter(sql => /llm_(?!proveedor\b|respaldo\b|autorizados\b|modo\b|pausa_min\b|modelos\b|pesos\b|espera_seg\b)/i.test(sql)), []);
  });

  it('la configuración del CRM no lee LLM_API_KEY aunque esté en el entorno', () => {
    // Mientras `/opt/crm-negocio/.env` la conserve (punto 3), que esté
    // ahí no debe bastar para que el proceso la cargue en memoria.
    const clave = `sk-${'f'.repeat(32)}`;
    process.env.LLM_API_KEY = clave;
    process.env.PROVEEDOR_LLM = 'deepseek';
    process.env.LLM_MODELO = 'deepseek-flash';
    const configuracion = new Configuracion();

    assert.ok(!JSON.stringify(configuracion).includes(clave), 'la clave aparece en la configuración');
    assert.deepEqual(Object.keys(configuracion).filter(campo => SOSPECHOSO.test(campo)), []);
  });

  it('ningún archivo de backend/src lee una variable de entorno de modelo de lenguaje', () => {
    const raiz = join(process.cwd(), 'src');
    const archivos = archivosTs(raiz);
    assert.ok(archivos.length > 30, `solo ${archivos.length} archivos en src: el recorrido falló`);

    const hallazgos: string[] = [];
    for (const archivo of archivos) {
      const texto = readFileSync(archivo, 'utf8');
      const donde = relative(process.cwd(), archivo);

      // Lo literal: `process.env.LLM_API_KEY` o `process.env['LLM_API_KEY']`.
      for (const coincidencia of texto.matchAll(
        /process\.env(?:\.|\[\s*['"`])(LLM_|PROVEEDOR_LLM|DEEPSEEK|OPENAI)\w*/g,
      )) {
        hallazgos.push(`${donde}: ${coincidencia[0]}`);
      }

      // Lo que la expresión de arriba no ve: `exigir('LLM_API_KEY')`,
      // `const { OPENAI_API_KEY } = process.env`… Se recorre el árbol de
      // TypeScript, así que los comentarios que nombran estas variables (por
      // ejemplo, para decir que ya no se usan) no cuentan.
      const fuente = ts.createSourceFile(archivo, texto, ts.ScriptTarget.ES2022, true);
      const visitar = (nodo: ts.Node): void => {
        if (
          (ts.isIdentifier(nodo) || ts.isStringLiteralLike(nodo) || ts.isPrivateIdentifier(nodo)) &&
          VARIABLE_LLM.test(nodo.text)
        ) {
          const { line } = fuente.getLineAndCharacterOfPosition(nodo.getStart());
          hallazgos.push(`${donde}:${line + 1}: ${nodo.text}`);
        }
        ts.forEachChild(nodo, visitar);
      };
      visitar(fuente);
    }
    assert.deepEqual(hallazgos, [], 'la clave del proveedor vive solo en llm-gateway');
  });
});
