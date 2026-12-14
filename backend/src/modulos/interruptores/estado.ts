import {
  CATALOGO_INTERRUPTORES,
  definicionInterruptor,
  leerServidorInterruptor,
  listaParametroValida,
  parametroValido,
  textoParametroValido,
  resolverElInterruptor,
  type ClaveInterruptor,
  type DefinicionInterruptor,
  type EstadoDelInterruptor,
} from '../../comun/contratos';

/**
 * Lo que decidió el negocio en el CRM (`interruptores`, migración 195), en memoria: los motores lo miran en
 * cada vuelta sin ir a la base. Lo llena {@link Interruptores} al arrancar, cada 30 s (así el worker se entera de
 * un cambio hecho en la API) y al instante en el proceso que lo cambia. Vale para la cuenta del negocio (la activa más
 * antigua), la misma que miran los motores.
 */

interface Decision {
  encendido: boolean | null;
  parametros: Record<string, unknown>;
}

const decisiones = new Map<string, Decision>();

/** Lo que decidió el negocio, o `null` si nunca tocó el interruptor. */
export function decisionDelPanel(clave: ClaveInterruptor): boolean | null {
  return decisiones.get(clave)?.encendido ?? null;
}

/** Fija (o borra, con `null`) la decisión. La usan el servicio y las pruebas. */
export function fijarDecisionDelPanel(clave: ClaveInterruptor, encendido: boolean | null, parametros: Record<string, unknown> = {}): void {
  if (encendido === null && Object.keys(parametros).length === 0) decisiones.delete(clave);
  else decisiones.set(clave, { encendido, parametros });
}

/**
 * Lo que le falta a una función para servir aunque esté encendida (una clave, una conexión), dicho en palabras de la
 * negocio, o `null` si no le falta nada. Lo registra el módulo dueño de la función; la pantalla lo muestra.
 */
export type RequisitoInterruptor = () => string | null;
const requisitos = new Map<string, RequisitoInterruptor>();

export function registrarRequisitoInterruptor(clave: ClaveInterruptor, requisito: RequisitoInterruptor): void {
  requisitos.set(clave, requisito);
}

export function faltaParaInterruptor(clave: ClaveInterruptor): string | null {
  try {
    return requisitos.get(clave)?.() ?? null;
  } catch {
    return null;
  }
}

/** Borra todas las decisiones (pruebas). */
export function olvidarDecisionesNegocio(): void {
  decisiones.clear();
  servidorAgente.clear();
}

function definicion(clave: ClaveInterruptor): DefinicionInterruptor {
  const d = definicionInterruptor(clave);
  if (!d) throw new Error(`Interruptor desconocido: ${clave}`);
  return d;
}

/**
 * Las variables del servidor del agente de IA (las de los interruptores `delAgente`), tal como el agente las cuenta al
 * pedir su configuración. Sin noticia del agente, cuentan como vacías (manda el CRM): el agente aplica su freno igual.
 */
const servidorAgente = new Map<string, string>();

export function fijarServidorAgente(valores: Readonly<Record<string, string>>): void {
  for (const d of CATALOGO_INTERRUPTORES as readonly DefinicionInterruptor[]) {
    if (!d.delAgente) continue;
    const v = valores[d.variable];
    if (typeof v === 'string') servidorAgente.set(d.variable, v.slice(0, 20));
  }
}

/** La cabecera `x-agente-servidor` («VARIABLE=valor;VARIABLE=valor»), sin confiar en nada más que en esas variables. */
export function leerCabeceraServidorAgente(cabecera: string | string[] | undefined): Record<string, string> {
  const texto = Array.isArray(cabecera) ? cabecera[0] : cabecera;
  const salida: Record<string, string> = {};
  for (const parte of (texto ?? '').split(';').slice(0, 20)) {
    const m = /^\s*([A-Z_]{3,40})=([a-z]{0,20})\s*$/.exec(parte);
    if (m) salida[m[1]!] = m[2]!;
  }
  return salida;
}

function valorServidor(d: DefinicionInterruptor, entorno: NodeJS.ProcessEnv): string | undefined {
  return d.delAgente ? (servidorAgente.get(d.variable) ?? entorno[d.variable]) : entorno[d.variable];
}

/** El estado de un interruptor: la variable del servidor (freno) y lo que decidió el negocio. */
export function estadoDelInterruptor(clave: ClaveInterruptor, entorno: NodeJS.ProcessEnv = process.env): EstadoDelInterruptor {
  const d = definicion(clave);
  return resolverElInterruptor(leerServidorInterruptor(valorServidor(d, entorno), d.modos), decisionDelPanel(clave));
}

export function interruptorDelPanelEncendido(clave: ClaveInterruptor, entorno: NodeJS.ProcessEnv = process.env): boolean {
  return estadoDelInterruptor(clave, entorno).encendido;
}

/**
 * El modo de siempre de las funciones que leían `interruptor()` de `integraciones/chatwoot.ts`: `encendido` si está
 * encendido; el modo del servidor (`simular`, `sombra`…) si lo hay; `desconocido` si la variable no se entiende (quien
 * lo lee lo avisa); si no, `apagado`.
 */
export function modoDelInterruptor(clave: ClaveInterruptor, entorno: NodeJS.ProcessEnv = process.env): string {
  const d = definicion(clave);
  const servidor = leerServidorInterruptor(valorServidor(d, entorno), d.modos);
  if (servidor.tipo === 'desconocido') return 'desconocido';
  const estado = resolverElInterruptor(servidor, decisionDelPanel(clave));
  if (estado.encendido) return 'encendido';
  return estado.modo ?? 'apagado';
}

/** Si el negocio lo apagó a propósito (decisión guardada `false` y el servidor no frena). */
export function apagadoPorElNegocio(clave: ClaveInterruptor, entorno: NodeJS.ProcessEnv = process.env): boolean {
  const estado = estadoDelInterruptor(clave, entorno);
  return estado.origen === 'crm' && decisionDelPanel(clave) === false;
}

/**
 * Un parámetro: el que guardó el negocio; si no, el de la variable del servidor; si no, el de siempre. Un valor fuera de
 * sus límites no cuenta. `valido: false` si la variable del servidor estaba escrita y no se entiende.
 */
export function parametroNegocio(clave: ClaveInterruptor, parametro: string, entorno: NodeJS.ProcessEnv = process.env): { valor: number; origen: 'crm' | 'servidor' | 'defecto'; valido: boolean } {
  const p = definicion(clave).parametros?.find(x => x.clave === parametro);
  if (!p) throw new Error(`Parámetro desconocido: ${clave}.${parametro}`);
  const guardado = parametroValido(p, decisiones.get(clave)?.parametros[parametro]);
  if (guardado !== null) return { valor: guardado, origen: 'crm', valido: true };
  const crudo = (entorno[p.variable] ?? '').trim();
  const servidor = parametroValido(p, crudo);
  if (servidor !== null) return { valor: servidor, origen: 'servidor', valido: true };
  return { valor: p.porDefecto, origen: 'defecto', valido: crudo === '' };
}

/** Un texto: el que guardó el negocio; si no, el de la variable del servidor si tiene la forma; si no, `null`. */
export function textoNegocio(clave: ClaveInterruptor, parametro: string, entorno: NodeJS.ProcessEnv = process.env): string | null {
  const p = definicion(clave).parametros?.find(x => x.clave === parametro);
  if (!p) throw new Error(`Parámetro desconocido: ${clave}.${parametro}`);
  return textoParametroValido(p, decisiones.get(clave)?.parametros[parametro]) ?? textoParametroValido(p, entorno[p.variable] ?? '');
}

/** Una lista que guardó el negocio, o `null` si no la guardó (entonces vale la de la variable del servidor). */
export function listaNegocio(clave: ClaveInterruptor, parametro: string): string[] | null {
  const p = definicion(clave).parametros?.find(x => x.clave === parametro);
  if (!p) throw new Error(`Parámetro desconocido: ${clave}.${parametro}`);
  return listaParametroValida(p, decisiones.get(clave)?.parametros[parametro]);
}
