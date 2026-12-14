/**
 * Fase T (operación): la configuración del agente que el panel del CRM puede cambiar sin desplegar.
 *
 * El CRM agrega a la respuesta de `POST /api/interno/agente/contexto` el bloque `operacion` y `actualizadoEn`. Cualquier campo puede venir en `null` («usar el valor
 * del servidor») y el bloque entero puede faltar (un CRM anterior a este contrato).
 *
 * Prioridad de cada valor: el del CRM (no nulo y válido) > la variable de entorno > el valor por defecto. Las variables
 * siguen siendo el respaldo: `LLM_PROVEEDOR`, `LLM_RESPALDO`, `ABUSO_*`, `AGENTE_CEREBRO` y `AGENTE_REVISOR`.
 *
 * Alcance: la configuración efectiva vale para UN turno. No se muta ningún global compartido:
 *  · `CasosTurno` la calcula con el contexto de ese turno y la pasa explícitamente a la protección contra el abuso y al
 *    cerebro con herramientas (cerebro y revisor);
 *  · el proveedor del modelo lo lee `ModeloLiteLlm` del almacén asíncrono del turno (`conOperacion`), que solo ve el
 *    código que corre dentro de ese turno; los turnos concurrentes tienen cada uno el suyo.
 * Orden contexto/decisión: el contexto del CRM se pide ANTES de todo lo que este bloque gobierna (la protección contra
 * el abuso, la elección del cerebro, el extractor de la agenda y la redacción), así que se aplica en el turno en curso.
 * Lo único que corre antes del contexto y llama al modelo es la lectura de una foto (`LectorImagenes`): esa sigue con el
 * proveedor del entorno.
 *
 * Puro salvo el almacén asíncrono.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ContextoAgente } from '../comun/contratos';
import { configuracionAbuso, VARIABLE_PROTECCION, VARIABLES_ABUSO, type ConfiguracionAbuso } from '../abuso/configuracion';
import { PROVEEDOR_POR_DEFECTO, PROVEEDORES, type Proveedor } from '../llm/proveedores';
import { ESPERA_SEG_POR_DEFECTO, ESPERA_SEG_RANGO, MODOS_LISTA, PAUSA_MIN_POR_DEFECTO, PAUSA_MIN_RANGO, type ModoLista } from '../llm/selector-proveedor';

/** Los campos de abuso que el panel puede cambiar, con su rango. */
export const RANGOS_ABUSO_CRM = Object.freeze({
  mensajesConversacion: [1, 500],
  mensajesContacto: [1, 500],
  llamadasConversacionDia: [1, 2000],
  llamadasContactoDia: [1, 2000],
  intentos: [1, 20],
  pausaMin: [1, 1440],
} as const);
export type CampoAbusoCrm = keyof typeof RANGOS_ABUSO_CRM;

export type ModoCerebroCrm = 'apagado' | 'herramientas';

/*
 * Auditoría de diseño (filas 1-2, silencio tras el traspaso): tras un traspaso,
 * el agente sigue respondiendo lo informativo hasta que una asesora TOMA EL CONTROL; entonces deja de hablar. Configurable:
 * `trasTraspaso.responde` (sí o no) y `trasTraspaso.senales`, las señales de que una asesora tomó el control:
 *  · `escribe`: una persona del equipo escribió al cliente (mensaje público) desde el traspaso;
 *  · `asigna`: la conversación está asignada a una persona (no a un equipo ni a un bot);
 *  · `nota`: una persona del equipo dejó una nota privada desde el traspaso.
 * Panel (bloque `operacion.trasTraspaso`) > entorno (`AGENTE_INFO_TRAS_TRASPASO`, `AGENTE_INFO_TRAS_TRASPASO_SENALES`) >
 * por defecto (no responde; señales `escribe` y `asigna`). Lo usa `turnos/info-tras-traspaso.ts`.
 */
export const SENALES_TOMA_CONTROL = ['escribe', 'asigna', 'nota'] as const;
export type SenalTomaControl = (typeof SENALES_TOMA_CONTROL)[number];
export const SENALES_TOMA_CONTROL_POR_DEFECTO: readonly SenalTomaControl[] = Object.freeze(['escribe', 'asigna']);
export interface TrasTraspaso {
  responde: boolean;
  senales: SenalTomaControl[];
}
/** Las señales de una lista («escribe, asigna»), sin repetidas, y las que no se conocen. Pura. */
export function senalesDeTexto(texto: string): { senales: SenalTomaControl[]; desconocidas: string[] } {
  const partes = texto.split(/[\s,;]+/).map((p) => p.trim().toLowerCase()).filter(Boolean);
  const conocida = (p: string): p is SenalTomaControl => (SENALES_TOMA_CONTROL as readonly string[]).includes(p);
  return { senales: [...new Set(partes.filter(conocida))], desconocidas: partes.filter((p) => !conocida(p)) };
}
/** Lo que dice el entorno, con tolerancia (lo estricto, al arrancar: `configuracionInfoTrasTraspaso`). Pura. */
export function trasTraspasoDelEntorno(entorno: Readonly<Record<string, string | undefined>>): TrasTraspaso {
  const responde = (entorno['AGENTE_INFO_TRAS_TRASPASO'] ?? '').trim().toLowerCase() === 'encendido';
  const { senales } = senalesDeTexto(entorno['AGENTE_INFO_TRAS_TRASPASO_SENALES'] ?? '');
  return { responde, senales: senales.length ? senales : [...SENALES_TOMA_CONTROL_POR_DEFECTO] };
}
export type ModoRevisorOperacion = 'apagado' | 'encendido';

/** El bloque `operacion` del CRM ya validado: lo que no valía queda en `null`. */
export interface OperacionCrm {
  llmProveedor: Proveedor | null;
  /** Sin repetidos ni desconocidos; vacío → `null`. Puede traer al principal: se quita al calcular la efectiva. */
  llmRespaldo: Proveedor[] | null;
  abuso: { proteccion: boolean | null } & Record<CampoAbusoCrm, number | null>;
  cerebro: ModoCerebroCrm | null;
  revisor: ModoRevisorOperacion | null;
  /** Auditoría (filas 1-2): responder lo informativo tras el traspaso y las señales de que una asesora tomó el control. */
  trasTraspaso?: { responde: boolean | null; senales: SenalTomaControl[] | null };
  /**
   * cómo se usa la lista (`orden` o `rotar`), los minutos de pausa del proveedor que falla, el
   * modelo elegido de cada proveedor (sin él, el del alias de la pasarela) y los proveedores marcados «Autorizado por la
   * institución». Opcionales: un CRM anterior no los manda (y entonces todo sigue como antes).
   */
  llmModo?: ModoLista | null;
  llmPausaMin?: number | null;
  llmModelos?: Partial<Record<Proveedor, string>> | null;
  llmAutorizados?: Proveedor[] | null;
  /**
   * Migración 181 del CRM: el porcentaje de cada proveedor en el modo `porcentaje` y los segundos que se espera a uno antes
   * de pasar al siguiente. Opcionales: un CRM anterior no los manda.
   */
  llmPesos?: Partial<Record<Proveedor, number>> | null;
  llmEsperaSeg?: number | null;
  actualizadoEn: string | null;
}

/** Un identificador de modelo de la pasarela (sin el prefijo del proveedor): letras, cifras, punto, guion y guion bajo. */
export const MODELO_VALIDO = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** El contexto del CRM con el bloque ya leído por `CrmInterno.contexto` (ausente en los dobles de las pruebas). */
export type ContextoConOperacion = ContextoAgente & { operacion?: OperacionCrm | null };

export const OPERACION_CRM_VACIA: Readonly<OperacionCrm> = Object.freeze({
  llmProveedor: null,
  llmRespaldo: null,
  abuso: Object.freeze({ proteccion: null, mensajesConversacion: null, mensajesContacto: null, llamadasConversacionDia: null, llamadasContactoDia: null, intentos: null, pausaMin: null }),
  cerebro: null,
  revisor: null,
  trasTraspaso: Object.freeze({ responde: null, senales: null }),
  llmModo: null,
  llmPausaMin: null,
  llmModelos: null,
  llmAutorizados: null,
  llmPesos: null,
  llmEsperaSeg: null,
  actualizadoEn: null,
}) as OperacionCrm;

/** Una fecha ISO 8601 con hora (como la serializa el CRM): `Date.parse` sola acepta textos raros. */
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})$/;

function esObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function esProveedor(v: unknown): v is Proveedor {
  return typeof v === 'string' && (PROVEEDORES as readonly string[]).includes(v);
}

/**
 * Lee y valida el bloque `operacion` (y `actualizadoEn`) de la respuesta de `contexto`, con tolerancia: un valor inválido o
 * desconocido se ignora (queda `null`: manda el entorno) y `avisar` recibe un texto por cada uno. Los avisos nombran el
 * campo y qué se esperaba, nunca el valor recibido. `null` si el bloque falta o es `null` (un CRM anterior: sin aviso).
 * Pura salvo `avisar`.
 */
export function leerOperacionCrm(respuesta: unknown, avisar: (texto: string) => void = () => undefined): OperacionCrm | null {
  if (!esObjeto(respuesta)) return null;
  const bloque = respuesta['operacion'];
  if (bloque === undefined || bloque === null) return null;
  if (!esObjeto(bloque)) {
    avisar('operacion del CRM no es un objeto: se usa la configuración del entorno.');
    return null;
  }
  const nulo = (v: unknown) => v === undefined || v === null;

  let llmProveedor: Proveedor | null = null;
  if (esProveedor(bloque['llmProveedor'])) llmProveedor = bloque['llmProveedor'];
  else if (!nulo(bloque['llmProveedor'])) avisar(`operacion.llmProveedor desconocido (se espera ${PROVEEDORES.join(', ')} o null): se usa el del entorno.`);

  let llmRespaldo: Proveedor[] | null = null;
  const respaldo = bloque['llmRespaldo'];
  if (Array.isArray(respaldo)) {
    const lista: Proveedor[] = [];
    let desconocidos = 0;
    for (const p of respaldo) {
      if (!esProveedor(p)) desconocidos += 1;
      else if (!lista.includes(p)) lista.push(p);
    }
    if (desconocidos) avisar(`operacion.llmRespaldo trae ${desconocidos} proveedor(es) desconocido(s): se ignoran.`);
    llmRespaldo = lista.length ? lista : null;
  } else if (!nulo(respaldo)) avisar('operacion.llmRespaldo no es una lista: se usa el del entorno.');

  const abuso: OperacionCrm['abuso'] = { ...OPERACION_CRM_VACIA.abuso };
  const crudoAbuso = bloque['abuso'];
  if (esObjeto(crudoAbuso)) {
    if (typeof crudoAbuso['proteccion'] === 'boolean') abuso.proteccion = crudoAbuso['proteccion'];
    else if (!nulo(crudoAbuso['proteccion'])) avisar('operacion.abuso.proteccion no es true, false ni null: se usa el del entorno.');
    for (const [campo, [min, max]] of Object.entries(RANGOS_ABUSO_CRM) as [CampoAbusoCrm, readonly [number, number]][]) {
      const v = crudoAbuso[campo];
      if (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max) abuso[campo] = v;
      else if (!nulo(v)) avisar(`operacion.abuso.${campo} no es un entero de ${min} a ${max}: se usa el del entorno.`);
    }
  } else if (!nulo(crudoAbuso)) avisar('operacion.abuso no es un objeto: se usan los del entorno.');

  let cerebro: ModoCerebroCrm | null = null;
  if (bloque['cerebro'] === 'apagado' || bloque['cerebro'] === 'herramientas') cerebro = bloque['cerebro'];
  else if (!nulo(bloque['cerebro'])) avisar('operacion.cerebro desconocido (se espera apagado, herramientas o null): se usa el del entorno.');

  let revisor: ModoRevisorOperacion | null = null;
  if (bloque['revisor'] === 'apagado' || bloque['revisor'] === 'encendido') revisor = bloque['revisor'];
  else if (!nulo(bloque['revisor'])) avisar('operacion.revisor desconocido (se espera apagado, encendido o null): se usa el del entorno.');

  const trasTraspaso: NonNullable<OperacionCrm['trasTraspaso']> = { responde: null, senales: null };
  const crudoTras = bloque['trasTraspaso'];
  if (esObjeto(crudoTras)) {
    if (typeof crudoTras['responde'] === 'boolean') trasTraspaso.responde = crudoTras['responde'];
    else if (!nulo(crudoTras['responde'])) avisar('operacion.trasTraspaso.responde no es true, false ni null: se usa el del entorno.');
    const senales = crudoTras['senales'];
    if (Array.isArray(senales) && senales.every((x) => typeof x === 'string')) {
      const leidas = senalesDeTexto(senales.join(','));
      if (leidas.desconocidas.length) avisar(`operacion.trasTraspaso.senales trae ${leidas.desconocidas.length} señal(es) desconocida(s) (se esperan ${SENALES_TOMA_CONTROL.join(', ')}): se ignoran.`);
      trasTraspaso.senales = leidas.senales.length ? leidas.senales : null;
    } else if (!nulo(senales)) avisar('operacion.trasTraspaso.senales no es una lista: se usan las del entorno.');
  } else if (!nulo(crudoTras)) avisar('operacion.trasTraspaso no es un objeto: se usa el del entorno.');

  // modo de la lista, pausa del circuito, modelo de cada proveedor y autorizados.
  let llmModo: ModoLista | null = null;
  if ((MODOS_LISTA as readonly unknown[]).includes(bloque['llmModo'])) llmModo = bloque['llmModo'] as ModoLista;
  else if (!nulo(bloque['llmModo'])) avisar(`operacion.llmModo desconocido (se espera ${MODOS_LISTA.join(', ')} o null): se usa «orden».`);

  let llmPausaMin: number | null = null;
  const pausa = bloque['llmPausaMin'];
  if (typeof pausa === 'number' && Number.isInteger(pausa) && pausa >= PAUSA_MIN_RANGO[0] && pausa <= PAUSA_MIN_RANGO[1]) llmPausaMin = pausa;
  else if (!nulo(pausa)) avisar(`operacion.llmPausaMin no es un entero de ${PAUSA_MIN_RANGO[0]} a ${PAUSA_MIN_RANGO[1]}: se usan ${PAUSA_MIN_POR_DEFECTO}.`);

  let llmModelos: Partial<Record<Proveedor, string>> | null = null;
  const modelos = bloque['llmModelos'];
  if (esObjeto(modelos)) {
    const leidos: Partial<Record<Proveedor, string>> = {};
    let malos = 0;
    for (const [p, m] of Object.entries(modelos)) {
      if (nulo(m)) continue;
      if (esProveedor(p) && typeof m === 'string' && MODELO_VALIDO.test(m)) leidos[p] = m;
      else malos += 1;
    }
    if (malos) avisar(`operacion.llmModelos trae ${malos} modelo(s) que no valen: se usa el de la pasarela.`);
    llmModelos = Object.keys(leidos).length ? leidos : null;
  } else if (!nulo(modelos)) avisar('operacion.llmModelos no es un objeto: se usa el modelo de la pasarela.');

  let llmAutorizados: Proveedor[] | null = null;
  const autorizados = bloque['llmAutorizados'];
  if (Array.isArray(autorizados)) {
    const desconocidos = autorizados.filter((p) => !esProveedor(p)).length;
    if (desconocidos) avisar(`operacion.llmAutorizados trae ${desconocidos} proveedor(es) desconocido(s): se ignoran.`);
    llmAutorizados = [...new Set(autorizados.filter(esProveedor))];
  } else if (!nulo(autorizados)) avisar('operacion.llmAutorizados no es una lista: no se filtra por autorización.');

  // Migración 181: porcentajes y espera.
  const numeros = (campo: string, min: number, max: number): Partial<Record<Proveedor, number>> | null => {
    const crudo = bloque[campo];
    if (!esObjeto(crudo)) {
      if (!nulo(crudo)) avisar(`operacion.${campo} no es un objeto: se ignora.`);
      return null;
    }
    const leidos: Partial<Record<Proveedor, number>> = {};
    let malos = 0;
    for (const [p, n] of Object.entries(crudo)) {
      if (nulo(n)) continue;
      if (esProveedor(p) && typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max) leidos[p] = n;
      else malos += 1;
    }
    if (malos) avisar(`operacion.${campo} trae ${malos} valor(es) que no valen (se espera ${min} a ${max}): se ignoran.`);
    return Object.keys(leidos).length ? leidos : null;
  };
  const llmPesos = numeros('llmPesos', 0, 100);
  let llmEsperaSeg: number | null = null;
  const espera = bloque['llmEsperaSeg'];
  if (typeof espera === 'number' && Number.isInteger(espera) && espera >= ESPERA_SEG_RANGO[0] && espera <= ESPERA_SEG_RANGO[1]) llmEsperaSeg = espera;
  else if (!nulo(espera)) avisar(`operacion.llmEsperaSeg no es un entero de ${ESPERA_SEG_RANGO[0]} a ${ESPERA_SEG_RANGO[1]}: se usan ${ESPERA_SEG_POR_DEFECTO}.`);

  // `actualizadoEn` va al lado del bloque; se acepta también dentro.
  const fecha = respuesta['actualizadoEn'] ?? bloque['actualizadoEn'];
  let actualizadoEn: string | null = null;
  if (typeof fecha === 'string' && ISO.test(fecha) && Number.isFinite(Date.parse(fecha))) actualizadoEn = fecha;
  else if (!nulo(fecha)) avisar('actualizadoEn del CRM no es una fecha ISO: se ignora.');

  return { llmProveedor, llmRespaldo, abuso, cerebro, revisor, trasTraspaso, llmModo, llmPausaMin, llmModelos, llmAutorizados, ...(bloque['llmPesos'] !== undefined ? { llmPesos } : {}), ...(bloque['llmEsperaSeg'] !== undefined ? { llmEsperaSeg } : {}), actualizadoEn };
}

//*****************************************************************//
//****  La configuración efectiva de un turno                    ****//
//*****************************************************************//

export type Origen = 'crm' | 'entorno' | 'defecto';

/** Lo que vale sin el CRM (el entorno, o lo que el montaje de las pruebas inyecta), con su origen. */
export interface BaseOperacion {
  proveedor: Proveedor;
  respaldo: Proveedor[];
  abuso: ConfiguracionAbuso;
  /** `herramientas`: el cerebro con herramientas; `actual`: el camino actual. */
  cerebro: 'actual' | 'herramientas';
  revisor: ModoRevisorOperacion;
  /** Auditoría (filas 1-2). Sin decir: el del entorno. */
  trasTraspaso?: TrasTraspaso;
  origen: { proveedor: Origen; respaldo: Origen; abuso: Origen; cerebro: Origen; revisor: Origen };
  /** El origen de `trasTraspaso` (aparte, para no cambiar el de los demás). */
  origenTrasTraspaso?: Origen;
}

export interface OperacionEfectiva extends Omit<BaseOperacion, 'origen'> {
  /**
   * El orden en que se prueba el modelo: el principal, el respaldo y, si el CRM eligió el principal o el respaldo, DeepSeek
   * al final (si no está ya): un proveedor elegido en el panel sin clave en el gateway hace fallar el pedido a LiteLLM, y
   * el turno nunca se queda sin el modelo por eso. Sin nada del CRM, la cadena de siempre (sin DeepSeek añadido).
   */
  cadena: Proveedor[];
  /** Los campos de abuso que vinieron del CRM. */
  abusoDelCrm: (CampoAbusoCrm | 'proteccion')[];
  origen: BaseOperacion['origen'];
  trasTraspaso: TrasTraspaso;
  origenTrasTraspaso: Origen;
  /** `actualizadoEn` del CRM (cuándo se cambió en el panel), o `null`. */
  actualizadoEn: string | null;
  /** `orden` (por defecto) o `rotar`; minutos de pausa del circuito; modelo elegido de cada proveedor. */
  modo: ModoLista;
  pausaMin: number;
  modelos: Partial<Record<Proveedor, string>>;
  /** Los autorizados por la institución según el CRM, o `null` si el CRM no lo dice (no se filtra). */
  autorizados: Proveedor[] | null;
  /** Migración 181: porcentajes del modo `porcentaje` (null = partes iguales) y segundos de espera a cada proveedor. */
  pesos: Partial<Record<Proveedor, number>> | null;
  esperaSeg: number;
}

const escrita = (entorno: Readonly<Record<string, string | undefined>>, variable: string) => (entorno[variable] ?? '').trim() !== '';

/**
 * `AGENTE_REVISOR` con tolerancia (aquí solo se muestra y se usa de base; `configuracionRevisor` de llm/validador.ts es la
 * que hace fallar el arranque con un valor raro).
 */
export function revisorDelEntorno(entorno: Readonly<Record<string, string | undefined>>): ModoRevisorOperacion {
  return (entorno['AGENTE_REVISOR'] ?? '').trim().toLowerCase() === 'encendido' ? 'encendido' : 'apagado';
}

/**
 * La base desde el entorno. `valores` manda sobre lo leído (la configuración ya validada al arrancar, o lo que inyectan
 * las pruebas). Los orígenes salen de si la variable está escrita. Pura.
 */
export function baseOperacion(
  entorno: Readonly<Record<string, string | undefined>>,
  valores: Partial<Pick<BaseOperacion, 'proveedor' | 'respaldo' | 'abuso' | 'cerebro' | 'revisor' | 'trasTraspaso'>> = {},
): BaseOperacion {
  const abusoEscrito = escrita(entorno, VARIABLE_PROTECCION) || Object.values(VARIABLES_ABUSO).some((v) => escrita(entorno, v));
  return {
    proveedor: valores.proveedor ?? PROVEEDOR_POR_DEFECTO,
    respaldo: [...(valores.respaldo ?? [])],
    abuso: valores.abuso ?? configuracionAbuso({ ...entorno }),
    cerebro: valores.cerebro ?? ((entorno['AGENTE_CEREBRO'] ?? '').trim().toLowerCase() === 'herramientas' ? 'herramientas' : 'actual'),
    revisor: valores.revisor ?? revisorDelEntorno(entorno),
    trasTraspaso: valores.trasTraspaso ? { responde: valores.trasTraspaso.responde, senales: [...valores.trasTraspaso.senales] } : trasTraspasoDelEntorno(entorno),
    origenTrasTraspaso: escrita(entorno, 'AGENTE_INFO_TRAS_TRASPASO') || escrita(entorno, 'AGENTE_INFO_TRAS_TRASPASO_SENALES') ? 'entorno' : 'defecto',
    origen: {
      proveedor: escrita(entorno, 'LLM_PROVEEDOR') ? 'entorno' : 'defecto',
      respaldo: escrita(entorno, 'LLM_RESPALDO') ? 'entorno' : 'defecto',
      abuso: abusoEscrito ? 'entorno' : 'defecto',
      cerebro: escrita(entorno, 'AGENTE_CEREBRO') ? 'entorno' : 'defecto',
      revisor: escrita(entorno, 'AGENTE_REVISOR') ? 'entorno' : 'defecto',
    },
  };
}

/**
 * La configuración efectiva: cada valor del CRM no nulo manda sobre la base. El respaldo nunca incluye al principal
 * (si lo trae, se quita), venga del CRM o del entorno. Pura.
 */
export function operacionEfectiva(crm: OperacionCrm | null | undefined, base: BaseOperacion): OperacionEfectiva {
  const c = crm ?? OPERACION_CRM_VACIA;
  const origen = { ...base.origen };
  const proveedor = c.llmProveedor ?? base.proveedor;
  if (c.llmProveedor) origen.proveedor = 'crm';
  const respaldoCrudo = c.llmRespaldo ?? base.respaldo;
  if (c.llmRespaldo) origen.respaldo = 'crm';
  const respaldo = [...new Set(respaldoCrudo)].filter((p) => p !== proveedor);

  const abuso: ConfiguracionAbuso = { ...base.abuso };
  const abusoDelCrm: OperacionEfectiva['abusoDelCrm'] = [];
  if (c.abuso.proteccion !== null) {
    abuso.activo = c.abuso.proteccion;
    abusoDelCrm.push('proteccion');
  }
  for (const campo of Object.keys(RANGOS_ABUSO_CRM) as CampoAbusoCrm[]) {
    const v = c.abuso[campo];
    if (v !== null) {
      abuso[campo] = v;
      abusoDelCrm.push(campo);
    }
  }
  if (abusoDelCrm.length) origen.abuso = 'crm';

  const cerebro = c.cerebro === null ? base.cerebro : c.cerebro === 'herramientas' ? 'herramientas' : 'actual';
  if (c.cerebro !== null) origen.cerebro = 'crm';
  const revisor = c.revisor ?? base.revisor;
  if (c.revisor !== null) origen.revisor = 'crm';

  const baseTras = base.trasTraspaso ?? trasTraspasoDelEntorno({});
  const crmTras = c.trasTraspaso ?? { responde: null, senales: null };
  const trasTraspaso: TrasTraspaso = { responde: crmTras.responde ?? baseTras.responde, senales: [...(crmTras.senales ?? baseTras.senales)] };
  const origenTrasTraspaso: Origen = crmTras.responde !== null || crmTras.senales !== null ? 'crm' : (base.origenTrasTraspaso ?? 'defecto');

  // con la lista del CRM nueva (trae `llmModo`), la decisión y el orden son SOLO los del CRM: no se añade
  // DeepSeek al final. Un CRM anterior (sin `llmModo`) conserva lo de la fase T: DeepSeek al final si el CRM eligió.
  // Nunca entra en la cadena un proveedor que el CRM no marca como autorizado, venga del CRM o del entorno.
  const autorizados = c.llmAutorizados ?? null;
  let cadena: Proveedor[] = [proveedor, ...respaldo];
  const listaNueva = c.llmModo !== null && c.llmModo !== undefined;
  if (!listaNueva && (origen.proveedor === 'crm' || origen.respaldo === 'crm') && !cadena.includes('deepseek')) cadena.push('deepseek');
  if (autorizados) cadena = cadena.filter((p) => autorizados.includes(p));
  return {
    proveedor,
    respaldo,
    abuso,
    cerebro,
    revisor,
    cadena,
    abusoDelCrm,
    origen,
    trasTraspaso,
    origenTrasTraspaso,
    actualizadoEn: c.actualizadoEn,
    modo: c.llmModo ?? 'orden',
    pausaMin: c.llmPausaMin ?? PAUSA_MIN_POR_DEFECTO,
    modelos: { ...(c.llmModelos ?? {}) },
    autorizados,
    pesos: c.llmPesos ? { ...c.llmPesos } : null,
    esperaSeg: c.llmEsperaSeg ?? ESPERA_SEG_POR_DEFECTO,
  };
}

/** Lo que se muestra en `/salud` y en `/interno/prompt` (sin claves: solo nombres de proveedor, modos y números). Pura. */
export function vistaOperacion(efectiva: OperacionEfectiva, ultimaDelCrm: { vistoEn: string; bloque: boolean } | null): Record<string, unknown> {
  const a = efectiva.abuso;
  return {
    llmProveedor: efectiva.proveedor,
    llmRespaldo: efectiva.respaldo,
    cadena: efectiva.cadena,
    llmModo: efectiva.modo,
    llmPausaMin: efectiva.pausaMin,
    llmModelos: efectiva.modelos,
    llmAutorizados: efectiva.autorizados,
    llmPesos: efectiva.pesos,
    llmEsperaSeg: efectiva.esperaSeg,
    abuso: {
      proteccion: a.activo ? 'encendido' : 'apagado',
      ventanaMin: a.ventanaMin,
      mensajesConversacion: a.mensajesConversacion,
      mensajesContacto: a.mensajesContacto,
      llamadasConversacionDia: a.llamadasConversacionDia,
      llamadasContactoDia: a.llamadasContactoDia,
      intentos: a.intentos,
      ventanaIntentosMin: a.ventanaIntentosMin,
      pausaMin: a.pausaMin,
      repeticiones: a.repeticiones,
      caracteresMensaje: a.caracteresMensaje,
    },
    cerebro: efectiva.cerebro,
    revisor: efectiva.revisor,
    trasTraspaso: { responde: efectiva.trasTraspaso.responde ? 'encendido' : 'apagado', senales: efectiva.trasTraspaso.senales, origen: efectiva.origenTrasTraspaso },
    origen: efectiva.origen,
    abusoDelCrm: efectiva.abusoDelCrm,
    actualizadoEn: efectiva.actualizadoEn,
    // Cuándo llegó el último contexto del CRM a este proceso y si traía el bloque (un CRM anterior no lo trae).
    crm: ultimaDelCrm,
  };
}

/**
 * El estado de la operación para mostrar fuera de un turno (`/salud`, `/interno/prompt`): el entorno con el último bloque
 * del CRM que llegó a este proceso (`CrmInterno.ultimaOperacion`). Cada turno usa el de su propio contexto. Pura.
 */
export function estadoOperacion(
  entorno: Readonly<Record<string, string | undefined>>,
  llm: { proveedor?: Proveedor; respaldo?: Proveedor[] } | null | undefined,
  ultima: { operacion: OperacionCrm | null; vistoEn: string } | null | undefined,
): Record<string, unknown> {
  const base = baseOperacion(entorno, { ...(llm?.proveedor ? { proveedor: llm.proveedor } : {}), respaldo: llm?.respaldo ?? [] });
  return vistaOperacion(operacionEfectiva(ultima?.operacion ?? null, base), ultima ? { vistoEn: ultima.vistoEn, bloque: ultima.operacion !== null } : null);
}

//*****************************************************************//
//****  El turno en curso (almacén asíncrono, no un global)      ****//
//*****************************************************************//

const almacen = new AsyncLocalStorage<OperacionEfectiva>();

/** Corre `fn` con la configuración efectiva de un turno: todo lo que llame (y espere) dentro la ve con `operacionDelTurno`. */
export function conOperacion<T>(operacion: OperacionEfectiva | null | undefined, fn: () => T): T {
  return operacion ? almacen.run(operacion, fn) : fn();
}

/** La configuración efectiva del turno que está corriendo, o `null` fuera de un turno (o antes del contexto del CRM). */
export function operacionDelTurno(): OperacionEfectiva | null {
  return almacen.getStore() ?? null;
}
