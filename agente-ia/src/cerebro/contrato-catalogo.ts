/*
 * ─── Cerebro con herramientas (AGENTE_CEREBRO=herramientas): contrato del catálogo y del negocio ────────
 *
 * El backend está creando (otro frente) tres rutas internas con el token de servicio, como las demás de
 * `/api/interno/agente/*` (ADR-018):
 *   GET catalogo/buscar?q=<consulta>   → RespuestaBuscarCatalogo
 *   GET catalogo/indice                → RespuestaIndiceCatalogo
 *   GET negocio?tema=<tema>            → RespuestaNegocio
 *   GET reglas?tema=<tema>             → RespuestaReglas  (propuesta: hoy `reglas_agente` NO llega al agente por ninguna vía)
 *
 * Este archivo es la forma que espera el agente. Hasta que el contrato se mueva a `contratos/src/agente-interno.ts`, vive
 * aquí (no se edita el paquete compartido en paralelo con el otro frente). Las funciones `leer*` validan por código lo que
 * llega (un campo de más se ignora; uno con otra forma, fuera): una respuesta fuera de esta forma cuenta como «sin
 * respuesta» y responde la última respuesta buena del CRM (`cache-conocimiento.ts`; nunca `conocimiento/*.json`). Puras.
 */

import {
  CODIGO_PROMOCION_MAX,
  CODIGO_PROMOCION_MIN,
  DESCRIPCION_PROMOCION_MAX,
  ALCANCES_PROMOCION,
  RUTA_PROMOCIONES_AGENTE,
  RUTA_PROMOCION_NO_APLICA_AGENTE,
  RUTA_PROMOCIONES_PERSONA_AGENTE,
  RUTA_VALIDAR_CODIGO_PROMOCION_AGENTE,
  esFechaValida,
  type AlcancePromocion,
  type HuellaCodigoPromocion,
  type PromocionParaAgente,
  type RespuestaPromocionesAgente,
  type RespuestaPromocionNoAplica,
  type RespuestaValidarCodigoPromocion,
} from '../comun/contratos';

export const RUTAS_CATALOGO_AGENTE = {
  buscar: 'catalogo/buscar',
  indice: 'catalogo/indice',
  negocio: 'negocio',
  reglas: 'reglas',
  /** Promociones: las encendidas y vigentes hoy (`RUTA_PROMOCIONES_AGENTE` del contrato compartido). */
  promociones: RUTA_PROMOCIONES_AGENTE,
  /** las que le aplican hoy a quien escribe (POST con la persona que identificó `contexto`). */
  promocionesPersona: RUTA_PROMOCIONES_PERSONA_AGENTE,
  /** validar el código que escribió ella (POST, con el límite de intentos por conversación). */
  validarCodigoPromocion: RUTA_VALIDAR_CODIGO_PROMOCION_AGENTE,
  /** Para la nota del equipo: cuál promoción nombró y por qué no le aplica (POST; no va al modelo). */
  promocionNoAplica: RUTA_PROMOCION_NO_APLICA_AGENTE,
  /** (134): el material encendido que la IA puede mandar, y su archivo (`material/:id/archivo`). */
  material: 'material',
  /** Documentos marcados «La IA lo puede enviar»: el mensaje con un enlace que vence (`documentos/:id/enlace`, POST). */
  documentos: 'documentos',
} as const;

/** Un servicio encontrado. `precioDecible`: SOLO si el negocio marcó que el agente puede decirlo; si no, `null`. */
export interface ServicioCatalogo {
  nombre: string;
  /** Lo publicable: qué es, para quién, sesiones, duración, recuperación. Sin indicaciones profesionales ni precios. */
  resumen: string;
  precioDecible: string | null;
}
/**
 * (verificación en vivo: «asesoría para plan premium» → «no realizamos Plan premium»): lo que el negocio
 * NO hace llega por un campo ESTRUCTURADO del CRM (`siPreguntanPor` con `tipo: 'no_se_hace'`, que el negocio edita en el
 * panel), nunca leyendo el texto libre de una ficha: los servicios de `resultados` son siempre activos (el CRM solo
 * devuelve `activo AND NOT es_demo`). `alternativa`: el servicio que el negocio ofrece en su lugar, si lo hay.
 */
export interface NoSeHaceCatalogo {
  pregunta: string;
  respuesta: string;
  alternativa: string | null;
  porConfirmar: boolean;
}
export interface RespuestaBuscarCatalogo {
  resultados: ServicioCatalogo[];
  /** Solo las entradas `no_se_hace` de `siPreguntanPor` (opcional: un CRM anterior no las manda). */
  noSeHace?: NoSeHaceCatalogo[];
}
/**
 * Lo que el negocio NO hace, la lista completa (para el prefijo): `noSeHace` de `catalogo/indice`. Opcional: un CRM que
 * todavía no lo manda deja la lista fuera del prefijo (lo nombrado sigue llegando por `catalogo/buscar`).
 */
export interface NoSeHaceIndice {
  pregunta: string;
  alternativa: string | null;
}
export interface RespuestaIndiceCatalogo {
  servicios: string[];
  /** qué es cada servicio (descripción pública del CRM), en el mismo orden; null si no la tiene. */
  descripciones?: (string | null)[];
  noSeHace?: NoSeHaceIndice[];
}
export interface DatoNegocio {
  tema: string;
  valor: string;
}
export interface RespuestaNegocio {
  datos: DatoNegocio[];
}
/** Un tema vigente de `negocio_temas_agente` (activo, visible para el agente y confirmado), con su clave y categoría. */
export interface TemaNegocio {
  clave: string;
  categoria: string;
  tema: string;
  valor: string;
}
export interface ReglaNegocio {
  tema: string;
  texto: string;
}
export interface RespuestaReglas {
  reglas: ReglaNegocio[];
}

const texto = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** La respuesta de `catalogo/buscar` si tiene la forma, o `null`. Pura. */
export function leerBuscarCatalogo(crudo: unknown): RespuestaBuscarCatalogo | null {
  const o = crudo as { resultados?: unknown } | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.resultados)) return null;
  const resultados: ServicioCatalogo[] = [];
  for (const r of o.resultados.slice(0, 5)) {
    const x = r as Record<string, unknown> | null;
    const nombre = texto(x?.['nombre'], 120);
    // 1.200 y no 900 (medido en producción: hasta 19 de 67 fichas pasaban de 900 y perdían
    // sus últimas frases). El CRM pone el mismo tope (`resumenAgente`).
    const resumen = texto(x?.['resumen'], 1_200);
    if (!nombre || !resumen) continue;
    resultados.push({ nombre, resumen, precioDecible: texto(x?.['precioDecible'], 120) });
  }
  const noSeHace: NoSeHaceCatalogo[] = [];
  const siPreguntan = (o as { siPreguntanPor?: unknown }).siPreguntanPor;
  for (const s of Array.isArray(siPreguntan) ? siPreguntan.slice(0, 5) : []) {
    const x = s as Record<string, unknown> | null;
    if (x?.['tipo'] !== 'no_se_hace') continue;
    const pregunta = texto(x['pregunta'], 120);
    const respuesta = texto(x['respuesta'], 400);
    if (!pregunta || !respuesta) continue;
    noSeHace.push({ pregunta, respuesta, alternativa: texto(x['servicio'], 120), porConfirmar: x['porConfirmar'] === true });
  }
  return noSeHace.length ? { resultados, noSeHace } : { resultados };
}

/** La respuesta de `catalogo/indice` (lista de nombres o de objetos con `nombre`), o `null`. Pura. */
export function leerIndiceCatalogo(crudo: unknown): RespuestaIndiceCatalogo | null {
  const o = crudo as { servicios?: unknown } | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.servicios)) return null;
  const pares = o.servicios
    .map((p) => {
      const r = typeof p === 'string' ? null : (p as Record<string, unknown> | null);
      return { nombre: texto(typeof p === 'string' ? p : r?.['nombre'], 120), descripcion: r ? texto(r['descripcion'], 220) : null };
    })
    .filter((p): p is { nombre: string; descripcion: string | null } => p.nombre !== null)
    .slice(0, 120);
  const servicios = pares.map((p) => p.nombre);
  const descripciones = pares.some((p) => p.descripcion) ? pares.map((p) => p.descripcion) : undefined;
  const crudoNo = (o as { noSeHace?: unknown }).noSeHace;
  if (!Array.isArray(crudoNo)) return { servicios, ...(descripciones ? { descripciones } : {}) };
  const noSeHace: NoSeHaceIndice[] = [];
  for (const n of crudoNo.slice(0, 80)) {
    const x = (typeof n === 'string' ? { pregunta: n } : n) as Record<string, unknown> | null;
    // Lo «por confirmar» no se afirma.
    if (!x || x['porConfirmar'] === true) continue;
    const pregunta = texto(x['pregunta'], 120);
    if (pregunta) noSeHace.push({ pregunta, alternativa: texto(x['servicio'] ?? x['alternativa'], 120) });
  }
  return { servicios, noSeHace, ...(descripciones ? { descripciones } : {}) };
}

/**
 * Los temas vigentes de `negocio?categoria=` (o de `negocio` sin tema): del campo `temas` (con clave y categoría), sin los
 * «por confirmar»; un CRM que solo manda `datos` vale con el tema como clave. `null` si no tiene la forma. Pura.
 */
export function leerTemasNegocio(crudo: unknown): TemaNegocio[] | null {
  const o = crudo as { temas?: unknown; datos?: unknown } | null;
  if (!o || typeof o !== 'object') return null;
  if (Array.isArray(o.temas)) {
    const temas: TemaNegocio[] = [];
    for (const t of o.temas.slice(0, 120)) {
      const x = t as Record<string, unknown> | null;
      if (!x || x['porConfirmar'] === true) continue;
      const tema = texto(x['tema'], 200);
      // (E9): 800 y no 600 (tres preguntas frecuentes visibles de 603 a 698 caracteres se cortaban a mitad de palabra).
      const valor = texto(x['valor'], 800);
      if (!tema || !valor) continue;
      temas.push({ clave: texto(x['clave'], 80) ?? tema, categoria: texto(x['categoria'], 40) ?? '', tema, valor });
    }
    return temas;
  }
  const datos = leerNegocio(crudo);
  return datos ? datos.datos.map((d) => ({ clave: d.tema, categoria: '', tema: d.tema, valor: d.valor })) : null;
}

/** La respuesta de `negocio?tema=`, o `null`. Pura. */
export function leerNegocio(crudo: unknown): RespuestaNegocio | null {
  const o = crudo as { datos?: unknown } | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.datos)) return null;
  const datos: DatoNegocio[] = [];
  for (const d of o.datos.slice(0, 8)) {
    const x = d as Record<string, unknown> | null;
    const tema = texto(x?.['tema'], 80);
    const valor = texto(x?.['valor'], 800); //  (E9): como los temas
    if (tema && valor) datos.push({ tema, valor });
  }
  return { datos };
}

/** La respuesta de `reglas?tema=`, o `null`. Pura. */
export function leerReglas(crudo: unknown): RespuestaReglas | null {
  const o = crudo as { reglas?: unknown } | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.reglas)) return null;
  const reglas: ReglaNegocio[] = [];
  for (const r of o.reglas.slice(0, 8)) {
    const x = r as Record<string, unknown> | null;
    const t = texto(x?.['texto'], 600);
    if (t) reglas.push({ tema: texto(x?.['tema'], 80) ?? '', texto: t });
  }
  return { reglas };
}

/**
 * Promociones: la respuesta de `promociones` (`RespuestaPromocionesAgente` del contrato compartido), o
 * `null` si no tiene la forma. Lo que no tiene servicio, fechas válidas (fin >= inicio) o descripción, fuera. Pura.
 */
/**
 * una pieza de material que la IA puede mandar (lo encendido en el CRM). `documento`: un documento de Documentos
 * marcado «La IA lo puede enviar»; no trae archivo ni enlace: al enviarlo, el CRM arma el mensaje con un enlace que vence.
 */
export interface MaterialCatalogo {
  id: string;
  clave: string;
  tipo: 'pdf' | 'imagen' | 'enlace' | 'documento';
  titulo: string;
  cuandoEnviar: string;
  textoAlEnviar: string | null;
  servicio: string | null;
  url: string | null;
  nombreArchivo: string | null;
  tipoMime: string | null;
}

/** `GET material` → la lista, o `null` si no tiene la forma. Un enlace sin https o un archivo sin nombre, fuera. Pura. */
export function leerMaterial(crudo: unknown): MaterialCatalogo[] | null {
  const o = crudo as { material?: unknown } | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.material)) return null;
  const salida: MaterialCatalogo[] = [];
  for (const m of o.material.slice(0, 30)) {
    const x = m as Record<string, unknown> | null;
    if (!x || typeof x !== 'object') continue;
    const tipo = x['tipo'] === 'pdf' || x['tipo'] === 'imagen' || x['tipo'] === 'enlace' || x['tipo'] === 'documento' ? x['tipo'] : null;
    const id = texto(x['id'], 64);
    const clave = texto(x['clave'], 80);
    const titulo = texto(x['titulo'], 160);
    const cuandoEnviar = texto(x['cuandoEnviar'], 500);
    if (!tipo || !id || !clave || !/^[a-z0-9][a-z0-9-]*$/.test(clave) || !titulo || !cuandoEnviar) continue;
    const url = texto(x['url'], 500);
    const nombreArchivo = texto(x['nombreArchivo'], 200);
    const tipoMime = texto(x['tipoMime'], 40);
    if (tipo === 'documento') {
      // El documento se manda con un enlace que arma el CRM al enviarlo: nada de archivo ni de enlace aquí.
      salida.push({ id, clave, tipo, titulo, cuandoEnviar, textoAlEnviar: null, servicio: null, url: null, nombreArchivo: null, tipoMime: null });
      continue;
    }
    if (tipo === 'enlace' ? !url || !/^https:\/\//.test(url) : !nombreArchivo || !tipoMime) continue;
    salida.push({ id, clave, tipo, titulo, cuandoEnviar, textoAlEnviar: texto(x['textoAlEnviar'], 300), servicio: texto(x['servicio'], 120), url: tipo === 'enlace' ? url : null, nombreArchivo, tipoMime });
  }
  return salida;
}

export function leerPromociones(crudo: unknown): RespuestaPromocionesAgente | null {
  const o = crudo as { hoy?: unknown; promociones?: unknown } | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.promociones)) return null;
  const promociones: PromocionParaAgente[] = [];
  for (const p of o.promociones.slice(0, 20)) {
    const x = p as Record<string, unknown> | null;
    if (!x || typeof x !== 'object') continue;
    const servicio = texto(x['servicio'], 120);
    const descripcion = texto(x['descripcion'], DESCRIPCION_PROMOCION_MAX);
    const inicio = typeof x['inicio'] === 'string' && esFechaValida(x['inicio']) ? x['inicio'] : null;
    const fin = typeof x['fin'] === 'string' && esFechaValida(x['fin']) ? x['fin'] : null;
    if (!servicio || !descripcion || !inicio || !fin || fin < inicio) continue;
    // el id (para recordar cuál se validó), si pide código y las huellas del código (nunca el código).
    const ref = texto(x['ref'], 64);
    const huellas = leerHuellas(x['huellasCodigo']);
    // el alcance ya resuelto por el CRM (los servicios activos a los que aplica), si es personal y si se puede
    // ofrecer. Un alcance desconocido o sin sus servicios: fuera (no se sabría a qué aplica).
    const alcance = (ALCANCES_PROMOCION as readonly unknown[]).includes(x['alcance']) ? (x['alcance'] as AlcancePromocion) : null;
    const nombres = (crudo: unknown, max: number) => (Array.isArray(crudo) ? crudo.slice(0, max).map((n) => texto(n, 120)).filter((n): n is string => Boolean(n)) : []);
    const servicios = nombres(x['servicios'], 200);
    const categorias = nombres(x['categorias'], 20);
    if (alcance && alcance !== 'servicio' && !servicios.length) continue;
    promociones.push({
      servicio,
      inicio,
      fin,
      descripcion,
      ...(ref ? { ref } : {}),
      ...(x['requiereCodigo'] === true ? { requiereCodigo: true } : {}),
      ...(huellas.length ? { huellasCodigo: huellas } : {}),
      ...(alcance ? { alcance } : {}),
      ...(servicios.length ? { servicios } : {}),
      ...(categorias.length ? { categorias } : {}),
      ...(x['personal'] === true ? { personal: true } : {}),
      ...(x['ofrecer'] === true ? { ofrecer: true } : {}),
    });
  }
  return { hoy: typeof o.hoy === 'string' && esFechaValida(o.hoy) ? o.hoy : '', promociones };
}

/** las huellas del código de una promoción con su forma (largo entre 3 y 32, HMAC-SHA256 en hex). Pura. */
function leerHuellas(crudo: unknown): HuellaCodigoPromocion[] {
  if (!Array.isArray(crudo)) return [];
  const salida: HuellaCodigoPromocion[] = [];
  for (const h of crudo.slice(0, 5)) {
    const x = h as Record<string, unknown> | null;
    const largo = x?.['largo'];
    const huella = x?.['huella'];
    if (typeof largo === 'number' && Number.isInteger(largo) && largo >= CODIGO_PROMOCION_MIN && largo <= CODIGO_PROMOCION_MAX && typeof huella === 'string' && /^[0-9a-f]{64}$/.test(huella)) {
      salida.push({ largo, huella });
    }
  }
  return salida;
}

/** la respuesta de `promociones/validar-codigo`, o `null` si no tiene la forma. Pura. */
export function leerValidarCodigoPromocion(crudo: unknown): RespuestaValidarCodigoPromocion | null {
  const o = crudo as Record<string, unknown> | null;
  if (!o || typeof o !== 'object') return null;
  if (o['resultado'] === 'bloqueado') return { resultado: 'bloqueado' };
  if (o['resultado'] === 'invalido') {
    const n = o['intentosRestantes'];
    return { resultado: 'invalido', intentosRestantes: typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 0 };
  }
  if (o['resultado'] === 'valido') {
    const promocion = leerPromociones({ promociones: [o['promocion']] })?.promociones[0];
    return promocion ? { resultado: 'valido', promocion } : null;
  }
  return null;
}

const MOTIVOS_NO_APLICA: readonly string[] = ['apagada', 'programada', 'terminada', 'sin_servicios', 'publico'];
/** La respuesta de `promociones/no-aplica`, o `null` si no tiene la forma. Pura. */
export function leerPromocionNoAplica(crudo: unknown): RespuestaPromocionNoAplica | null {
  const o = crudo as Record<string, unknown> | null;
  if (!o || typeof o !== 'object') return null;
  if (o['resultado'] === 'le_aplica' || o['resultado'] === 'ninguna') return { resultado: o['resultado'] };
  if (o['resultado'] !== 'no_aplica') return null;
  const { promocion, motivo, porque } = o;
  if (typeof promocion !== 'string' || !promocion.trim() || typeof porque !== 'string' || !porque.trim() || typeof motivo !== 'string' || !MOTIVOS_NO_APLICA.includes(motivo)) return null;
  return { resultado: 'no_aplica', promocion: promocion.trim().slice(0, 300), motivo: motivo as Extract<RespuestaPromocionNoAplica, { resultado: 'no_aplica' }>['motivo'], porque: porque.trim().slice(0, 300) };
}
