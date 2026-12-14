import { TONOS_AGENTE, type TonoAgente } from '../../comun/contratos';
import { PATRON_CONSUMO, VARIABLE_DE_CONSUMO } from '../../nucleo/sin-consumo';

/**
 * lo que el CRM enseña del prompt del agente (panel y Dashboard
 * App «Prompt de la IA»), solo lectura. Es lo que devuelve el agente en
 * `GET /interno/prompt` (agente-ia/src/http/prompt-interno.ts), revisado aquí
 * campo por campo: el CRM no reenvía nada que no sepa qué es.
 */

export const ESTADOS_CEREBRO = ['VIGENTE', 'POR CONFIRMAR', 'CONTRADICTORIA'] as const;
export type ConteoCerebro = Record<(typeof ESTADOS_CEREBRO)[number], number>;
export const GRUPOS_CEREBRO = ['piezas', 'reglas', 'preguntas', 'hechos'] as const;

export interface PromptAgenteVista {
  /** Cuándo lo pidió el CRM al agente. */
  consultadoEn: string;
  /** Cuándo lo armó el agente. */
  generadoEn: string;
  sha: string | null;
  shaMotivo: string | null;
  modelo: { modo: string; nombre: string; nota: string };
  cerebro: {
    cargado: boolean;
    version: string | null;
    huella: string | null;
    motivo: string | null;
    conteo: Record<(typeof GRUPOS_CEREBRO)[number], ConteoCerebro> | null;
  };
  prompt: {
    texto: string;
    secciones: { titulo: string; texto: string }[];
    ajustes: { tono: TonoAgente; costoAsesoriaCop: number };
    marcadores: { marcador: string; significado: string }[];
    variantes: { condicion: string; anade: string[]; quita: string[] }[];
    despues: string[];
  };
  reglas: { titulo: string; detalle: string; fuente: string; texto: string | null }[];
  cadenaMotor: { codigo: string; descripcion: string }[];
  interruptores: { variable: string; valor: string; porDefecto: boolean; efecto: string }[];
  /** Interruptores descartados por parecer un secreto (en el agente o aquí). Siempre debería ser 0. */
  interruptoresOmitidos: number;
}

/**
 * Segunda defensa del CRM: un interruptor con nombre de secreto no se enseña
 * aunque el agente lo mande (la misma regla que `NOMBRE_DE_SECRETO` del agente).
 * `LLM_TOKENS_DIA` no cae: `_TOKEN` cuenta solo seguido de `_` o al final.
 */
export const NOMBRE_DE_SECRETO = /(KEY|_TOKEN(_|$)|^TOKEN|SECRET|CLAVE|PASS|PWD|_URL$|^URL|DSN|HMAC|JWT|CIFRADO|PRIVAD|PRIVATE|CREDENCIAL|COOKIE|SESSION)/i;

/** La respuesta del agente no tiene la forma esperada. */
export class FormaInesperada extends Error {}

type Objeto = Record<string, unknown>;

function objeto(v: unknown, donde: string): Objeto {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new FormaInesperada(`${donde} no es un objeto`);
  return v as Objeto;
}
function texto(v: unknown, donde: string, max = 2_000): string {
  if (typeof v !== 'string' || v.length > max) throw new FormaInesperada(`${donde} no es un texto (máx. ${max})`);
  return v;
}
function textoONulo(v: unknown, donde: string, max = 2_000): string | null {
  return v === null ? null : texto(v, donde, max);
}
function entero(v: unknown, donde: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new FormaInesperada(`${donde} no es un entero`);
  return v;
}
function lista<T>(v: unknown, donde: string, max: number, cada: (x: unknown, donde: string) => T): T[] {
  if (!Array.isArray(v) || v.length > max) throw new FormaInesperada(`${donde} no es una lista (máx. ${max})`);
  return v.map((x, i) => cada(x, `${donde}[${i}]`));
}

function conteo(v: unknown, donde: string): ConteoCerebro {
  const o = objeto(v, donde);
  return { VIGENTE: entero(o['VIGENTE'], `${donde}.VIGENTE`), 'POR CONFIRMAR': entero(o['POR CONFIRMAR'], `${donde}.POR CONFIRMAR`), CONTRADICTORIA: entero(o['CONTRADICTORIA'], `${donde}.CONTRADICTORIA`) };
}

/**
 * Valida lo que devolvió el agente y lo copia campo a campo (lo que no está
 * aquí no pasa). Lanza `FormaInesperada` si algo no cuadra, también si el
 * prompt no se armó con los ajustes que pidió el CRM.
 */
export function vistaDesdeAgente(crudo: unknown, pedidos: { tono: TonoAgente; costoAsesoriaCop: number }, consultadoEn: Date): PromptAgenteVista {
  const r = objeto(crudo, 'respuesta');
  const modelo = objeto(r['modelo'], 'modelo');
  const cer = objeto(r['cerebro'], 'cerebro');
  const p = objeto(r['prompt'], 'prompt');
  const aj = objeto(p['ajustes'], 'prompt.ajustes');
  const tono = texto(aj['tono'], 'prompt.ajustes.tono', 40);
  if (!(TONOS_AGENTE as readonly string[]).includes(tono)) throw new FormaInesperada('prompt.ajustes.tono desconocido');
  const ajustes = { tono: tono as TonoAgente, costoAsesoriaCop: entero(aj['costoAsesoriaCop'], 'prompt.ajustes.costoAsesoriaCop') };
  if (ajustes.tono !== pedidos.tono || ajustes.costoAsesoriaCop !== pedidos.costoAsesoriaCop) {
    throw new FormaInesperada('el agente armó el prompt con otros ajustes que los de la cuenta');
  }
  const conteoCrudo = cer['conteo'];
  const todos = lista(r['interruptores'], 'interruptores', 100, (x, d) => {
    const o = objeto(x, d);
    if (typeof o['porDefecto'] !== 'boolean') throw new FormaInesperada(`${d}.porDefecto`);
    return { variable: texto(o['variable'], `${d}.variable`, 80), valor: texto(o['valor'], `${d}.valor`, 300), porDefecto: o['porDefecto'], efecto: texto(o['efecto'], `${d}.efecto`, 600) };
  });
  const interruptores = todos.filter((i) => /^[A-Z][A-Z0-9_]*$/.test(i.variable) && !NOMBRE_DE_SECRETO.test(i.variable));
  // los topes de consumo (tokens, saldo, caracteres o minutos de voz al día) no se enseñan. No cuentan como
  // «omitidos»: ese número avisa de algo que parece un secreto, y estos no lo son.
  const visibles = interruptores.filter((i) => !VARIABLE_DE_CONSUMO.test(i.variable) && !PATRON_CONSUMO.test(i.efecto));
  if (typeof cer['cargado'] !== 'boolean') throw new FormaInesperada('cerebro.cargado');
  const modo = texto(modelo['modo'], 'modelo.modo', 20);
  if (!['apagado', 'pruebas', 'produccion'].includes(modo)) throw new FormaInesperada('modelo.modo desconocido');
  const sha = textoONulo(r['sha'], 'sha', 40);
  if (sha !== null && !/^[0-9a-f]{7,40}$/.test(sha)) throw new FormaInesperada('sha no es un sha de git');
  return {
    consultadoEn: consultadoEn.toISOString(),
    generadoEn: texto(r['generadoEn'], 'generadoEn', 40),
    sha,
    shaMotivo: textoONulo(r['shaMotivo'], 'shaMotivo', 300),
    modelo: { modo, nombre: texto(modelo['nombre'], 'modelo.nombre', 120), nota: texto(modelo['nota'], 'modelo.nota', 600) },
    cerebro: {
      cargado: cer['cargado'],
      version: textoONulo(cer['version'], 'cerebro.version', 40),
      huella: textoONulo(cer['huella'], 'cerebro.huella', 64),
      motivo: textoONulo(cer['motivo'], 'cerebro.motivo', 300),
      conteo:
        conteoCrudo === null
          ? null
          : (() => {
              const c = objeto(conteoCrudo, 'cerebro.conteo');
              return { piezas: conteo(c['piezas'], 'piezas'), reglas: conteo(c['reglas'], 'reglas'), preguntas: conteo(c['preguntas'], 'preguntas'), hechos: conteo(c['hechos'], 'hechos') };
            })(),
    },
    prompt: {
      texto: texto(p['texto'], 'prompt.texto', 60_000),
      secciones: lista(p['secciones'], 'prompt.secciones', 30, (x, d) => {
        const o = objeto(x, d);
        return { titulo: texto(o['titulo'], `${d}.titulo`, 120), texto: texto(o['texto'], `${d}.texto`, 60_000) };
      }),
      ajustes,
      marcadores: lista(p['marcadores'], 'prompt.marcadores', 20, (x, d) => {
        const o = objeto(x, d);
        return { marcador: texto(o['marcador'], `${d}.marcador`, 600), significado: texto(o['significado'], `${d}.significado`, 600) };
      }),
      variantes: lista(p['variantes'], 'prompt.variantes', 20, (x, d) => {
        const o = objeto(x, d);
        return {
          condicion: texto(o['condicion'], `${d}.condicion`, 300),
          anade: lista(o['anade'], `${d}.anade`, 50, (y, e) => texto(y, e, 4_000)),
          quita: lista(o['quita'], `${d}.quita`, 50, (y, e) => texto(y, e, 4_000)),
        };
      }),
      despues: lista(p['despues'], 'prompt.despues', 20, (x, d) => texto(x, d, 600)),
    },
    reglas: lista(r['reglas'], 'reglas', 60, (x, d) => {
      const o = objeto(x, d);
      return { titulo: texto(o['titulo'], `${d}.titulo`, 300), detalle: texto(o['detalle'], `${d}.detalle`, 2_000), fuente: texto(o['fuente'], `${d}.fuente`, 300), texto: textoONulo(o['texto'], `${d}.texto`, 2_000) };
    }).filter((regla) => !PATRON_CONSUMO.test(`${regla.titulo} ${regla.detalle} ${regla.texto ?? ''}`)), //
    cadenaMotor: lista(r['cadenaMotor'], 'cadenaMotor', 80, (x, d) => {
      const o = objeto(x, d);
      return { codigo: texto(o['codigo'], `${d}.codigo`, 80), descripcion: texto(o['descripcion'], `${d}.descripcion`, 300) };
    }),
    interruptores: visibles,
    interruptoresOmitidos: entero(r['interruptoresOmitidos'], 'interruptoresOmitidos') + (todos.length - interruptores.length),
  };
}
