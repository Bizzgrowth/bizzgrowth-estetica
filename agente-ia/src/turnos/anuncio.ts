/**
 * ANUNCIO (conversación 816 de la bandeja 4): el cliente llega a WhatsApp tocando un anuncio del negocio
 * en Facebook o Instagram («clic a WhatsApp»). Meta manda el anuncio en `referral` del PRIMER mensaje y Chatwoot 4.17.1
 * lo guarda en `content_attributes.referral` (`app/services/whatsapp/incoming_message_service_helpers.rb:89-93`,
 * `incoming_message_base_service.rb:181`). Antes el agente no lo miraba: a «Buen día» / «Si sra» respondía «¿en qué te
 * puedo ayudar?», sin saber que ella había tocado «Plan de seguimiento Corporal con soporte y proyección».
 *
 * Medido:
 *  · en el webhook del agent bot (`Message#webhook_data`, `message.rb:181-194`) y en `GET …/messages`
 *    (`_message.json.jbuilder`) `content_attributes` llega como OBJETO (rails runner en el Chatwoot local v4.17.1-ce);
 *  · en la base de Chatwoot es una cadena JSON dentro de la columna `json` (`json_typeof` = `string` en la 816 de
 *    producción): se aceptan las dos formas (`objetoJson`);
 *  · claves del referral de la 816: body, ctwa_clid, headline, media_type, source_id, source_type, source_url,
 *    thumbnail_url, video_url, welcome_message (`{ text }`).
 *
 * Qué se toma: titular (`headline`), texto (`body`), la bienvenida configurada en el anuncio (`welcome_message.text`;
 * [VERIFICAR] en un teléfono que WhatsApp se la muestra al abrir el chat: en la 816, su «Si sra» parece responderle),
 * id (`source_id`), url (`source_url`), tipo (`source_type`) y
 * medio (`media_type`). Qué NO se toma nunca: `ctwa_clid` (identifica el clic de esa persona), `thumbnail_url` ni
 * `video_url` (enlaces firmados del CDN de Meta). Se descartan aquí, al leer el evento: no llegan a la cola, a la base,
 * al modelo ni a los logs.
 *
 * El texto del anuncio es del negocio pero es publicidad: al modelo le llega filtrado (las mismas frases que no
 * vería de la base: promesas, promociones, precios, enlaces, nombres de profesionales, indicaciones profesionales, y además
 * «garantizando…» y «estándar de oro»), NUNCA entra en lo que la verificación de la salida da por publicado, y la
 * verificación sigue mandando sobre lo que escriba.
 *
 * Puro (sin red ni base): extracción, lo que ve el modelo, el interés, la frase del primer mensaje y su verificador.
 */
import { paraElModelo, serviciosNombrados } from '../conocimiento/base-negocio';
import { esNoRealizado } from '../conocimiento/catalogo';
import { tratamientosEn, tratamientosEnOrden } from '../conocimiento/clasificar';
import { verificarSalida } from '../llm/verificar-salida';
import { normalizar } from '../motor/salida';

/** Lo que se guarda del anuncio de origen (columna `conversaciones.anuncio`, sql/009). Nunca `ctwa_clid`. */
export interface Anuncio {
  /** `headline`: el titular. Es el valor del atributo `anuncio` de Chatwoot. */
  titular: string | null;
  /** `body`: el texto del anuncio. */
  texto: string | null;
  /** `welcome_message.text`: la bienvenida configurada en el anuncio. */
  bienvenida: string | null;
  /** `source_id`: el id del anuncio en Meta. Es el valor del atributo `anuncio_id` de Chatwoot. */
  id: string | null;
  /** `source_url`: el enlace del anuncio (fb.me/…). */
  url: string | null;
  /** `source_type`: `ad` o `post`. */
  tipo: string | null;
  /** `media_type`: `image` o `video`. */
  medio: string | null;
  /** (C): el enfoque del saludo que definió el negocio en el CRM (no viene de Meta ni se guarda con el anuncio). */
  enfoque?: string | null;
  /** (C): el enfoque trae una promoción de «Promociones» vigente (la que el CRM entrega entre las promociones de la persona). */
  enfoqueConPromocion?: boolean;
}

/** Flag de un turno que se decidió sabiendo el anuncio de origen (traza; sin su texto). */
export const FLAG_ANUNCIO = 'anuncio';
/** Flag del primer mensaje que solo saluda o asiente con anuncio: la referencia del motor es la frase del anuncio. */
export const FLAG_ANUNCIO_SALUDO = 'anuncio_saludo';
/** Flag: el modelo no nombró el anuncio en ese primer mensaje y salió la respuesta del motor (con la frase del anuncio). */
export const FLAG_ANUNCIO_SIN_MENCION = 'anuncio_sin_mencion';

const TOPE_TITULAR = 200;
const TOPE_TEXTO = 1_000;
const TOPE_BIENVENIDA = 500;
/** El titular de la frase del primer mensaje: si es más largo, no hay frase (solo el contexto del modelo). */
const TOPE_TITULAR_FRASE = 90;

/**
 * Un objeto a partir de un valor que llega como objeto (webhook, API) o como cadena JSON (a veces dos veces
 * codificada, como lo guarda Chatwoot). Lo ilegible es un objeto vacío. Es la lectura de `atributosDe` (evento.ts).
 */
export function objetoJson(valor: unknown): Record<string, unknown> {
  let actual = valor;
  for (let i = 0; i < 3 && typeof actual === 'string'; i++) {
    try {
      actual = JSON.parse(actual) as unknown;
    } catch {
      return {};
    }
  }
  return actual && typeof actual === 'object' && !Array.isArray(actual) ? (actual as Record<string, unknown>) : {};
}

/** Texto de una línea o de varias: sin caracteres de control (salvo el salto), sin espacios de más, con tope. */
function limpio(valor: unknown, tope: number, unaLinea = false): string | null {
  if (typeof valor !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  let t = valor.replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' ');
  t = unaLinea ? t.replace(/\s+/g, ' ') : t.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n');
  t = t.trim();
  if (!t) return null;
  return t.length > tope ? t.slice(0, tope).trimEnd() : t;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const CLAVE = /^[a-z_]{1,20}$/;

/**
 * El anuncio a partir del `referral` de Meta (objeto o cadena JSON), o `null` si no trae nada útil. Solo las claves de
 * `Anuncio`: `ctwa_clid`, `thumbnail_url` y `video_url` se quedan fuera aquí mismo. Pura.
 */
export function anuncioDeReferral(referral: unknown): Anuncio | null {
  const r = objetoJson(referral);
  const bienvenidaCruda = r['welcome_message'];
  const bienvenida = typeof bienvenidaCruda === 'string' ? bienvenidaCruda : objetoJson(bienvenidaCruda)['text'];
  const idCrudo = typeof r['source_id'] === 'number' && Number.isSafeInteger(r['source_id']) ? String(r['source_id']) : r['source_id'];
  const id = typeof idCrudo === 'string' && ID.test(idCrudo.trim()) ? idCrudo.trim() : null;
  const url = typeof r['source_url'] === 'string' && /^https?:\/\/\S+$/i.test(r['source_url'].trim()) && r['source_url'].trim().length <= 500 ? r['source_url'].trim().replace(/[?#].*$/, '') : null;
  const clave = (v: unknown) => (typeof v === 'string' && CLAVE.test(v.trim().toLowerCase()) ? v.trim().toLowerCase() : null);
  const anuncio: Anuncio = {
    titular: limpio(r['headline'], TOPE_TITULAR, true),
    texto: limpio(r['body'], TOPE_TEXTO),
    bienvenida: limpio(bienvenida, TOPE_BIENVENIDA),
    id,
    url,
    tipo: clave(r['source_type']),
    medio: clave(r['media_type']),
  };
  return anuncio.titular || anuncio.texto || anuncio.bienvenida || anuncio.id ? anuncio : null;
}

/** El anuncio de los `content_attributes` de un mensaje (objeto o cadena JSON), o `null`. Pura. */
export function anuncioDeAtributos(contentAttributes: unknown): Anuncio | null {
  const referral = objetoJson(contentAttributes)['referral'];
  return referral === undefined || referral === null ? null : anuncioDeReferral(referral);
}

/**
 * El anuncio guardado (jsonb de `conversaciones.anuncio`, o el que trae el trabajo de la cola), revalidado con la misma
 * forma: lo que no sea de `Anuncio` se descarta. `null` si no hay. Pura.
 */
export function leerAnuncioGuardado(valor: unknown): Anuncio | null {
  const g = objetoJson(valor);
  if (!Object.keys(g).length) return null;
  return anuncioDeReferral({
    headline: g['titular'],
    body: g['texto'],
    welcome_message: g['bienvenida'],
    source_id: g['id'],
    source_url: g['url'],
    source_type: g['tipo'],
    media_type: g['medio'],
  });
}

// ─── Lo que ve el modelo ──────────────────────────────────────────────────────────────────────────────────────────

/** Publicidad que la verificación de la salida no reconoce como promesa, pero que el modelo no debe repetir. */
const PUBLICIDAD = /garantiz|estandar de oro|\bel mejor\b|\bla mejor\b|\bunic[oa]s? en\b/;

/** Las frases (o líneas) del anuncio que puede ver el modelo: las que vería de la base, sin publicidad. Pura. */
export function paraElModeloDelAnuncio(valor: string | null): string | null {
  if (!valor) return null;
  const frases = valor
    .split(/\n+/)
    .flatMap((linea) => linea.split(/(?<=[.!?])\s+/))
    .map((f) => f.trim())
    .filter((f) => f && !PUBLICIDAD.test(normalizar(f)) && paraElModelo(f) !== null);
  const texto = frases.join(' ').trim();
  return texto || null;
}

/** El anuncio tal como lo ve el modelo (filtrado), o `null` si no queda nada. */
export interface AnuncioParaModelo {
  titular: string | null;
  texto: string | null;
  bienvenida: string | null;
  enfoque?: string | null;
  enfoqueConPromocion?: boolean;
}

export function anuncioParaElModelo(a: Anuncio | null | undefined): AnuncioParaModelo | null {
  if (!a) return null;
  const m: AnuncioParaModelo = { titular: paraElModeloDelAnuncio(a.titular), texto: paraElModeloDelAnuncio(a.texto), bienvenida: paraElModeloDelAnuncio(a.bienvenida) };
  // (C): el enfoque lo escribe el negocio (no es publicidad de Meta): pasa tal cual, sin la poda del texto del anuncio.
  if (a.enfoque) {
    m.enfoque = a.enfoque;
    m.enfoqueConPromocion = a.enfoqueConPromocion === true;
  }
  return m.titular || m.texto || m.bienvenida || m.enfoque ? m : null;
}

/**
 * La sección ANUNCIO DE ORIGEN de las instrucciones del modelo (agente-llm.ts, antes de la GUÍA DEL TURNO). Pura.
 */
export function seccionAnuncio(a: AnuncioParaModelo): string {
  return [
    'ANUNCIO DE ORIGEN (la persona llegó a este chat tocando un anuncio del negocio en Facebook o Instagram; es publicidad, no la BASE del NEGOCIO):',
    ...(a.titular ? [`Titular: «${a.titular}»`] : []),
    ...(a.texto ? [`Texto del anuncio: «${a.texto}»`] : []),
    ...(a.bienvenida ? [`Bienvenida configurada en el anuncio (WhatsApp se la pudo mostrar al abrir el chat; su «sí» puede responderle a ella): «${a.bienvenida}»`] : []),
    ...(a.enfoque
      ? [
          `ENFOQUE del NEGOCIO PARA ESTE ANUNCIO (lo definió el negocio en el CRM): «${a.enfoque}». En tu saludo y en tu primera respuesta, destaca eso antes que lo demás. Es un enfoque, no una orden: todas las reglas, la BASE del NEGOCIO y la verificación siguen mandando, y no inventes precios, promesas ni condiciones.`,
          ...(a.enfoqueConPromocion
            ? ['El negocio ligó a este anuncio una promoción vigente: si aparece entre las PROMOCIONES VIGENTES de arriba y le aplica a esta persona, puedes contársela tal cual está ahí; si no aparece, no menciones ninguna.']
            : ['No menciones promociones ni descuentos en el saludo.']),
        ]
      : []),
    'Cómo usarlo: ya sabes de qué anuncio viene; no le preguntes en qué le puedes ayudar como si no lo supieras. Si solo saluda o responde «sí», reconoce que viene por este anuncio, nombra su tema y ofrécele, en una sola pregunta, contarle cómo funciona o agendar su asesoría. Si escribe de otra cosa, respóndele eso. Lo que digas del servicio sale de la BASE del NEGOCIO, no del anuncio: no repitas del anuncio promesas de resultado, superlativos, precios ni promociones. No repitas la bienvenida del anuncio. Todas las reglas de arriba siguen mandando.',
  ].join('\n');
}

// ─── El interés y las fichas ──────────────────────────────────────────────────────────────────────────────────────

/** Lo que se mira del anuncio para el interés y las fichas: titular y texto (en claro: solo se mira aquí, por código). */
function textoDelAnuncio(a: Anuncio): string {
  return [a.titular, a.texto].filter(Boolean).join('\n');
}

/**
 * Los tratamientos de interés del anuncio (ids del clasificador, como el atributo `interes`): `tratamientosEnOrden` con
 * el área encendida, `tratamientosEn` si no (lo mismo que casos-turno hace con el mensaje). Sin lo que «no se realiza».
 */
export function interesDelAnuncio(a: Anuncio | null | undefined, enOrden: boolean): string[] {
  if (!a) return [];
  const texto = textoDelAnuncio(a);
  return (enOrden ? tratamientosEnOrden(texto) : tratamientosEn(texto)).filter((id) => !esNoRealizado(id));
}

/** Los textos del anuncio con que la base elige fichas (`bloqueBase`, tercer argumento). */
export function textosParaFichas(a: Anuncio | null | undefined): string[] {
  return a ? [a.titular, a.texto].filter((t): t is string => !!t) : [];
}

// ─── La frase del primer mensaje y su verificador ─────────────────────────────────────────────────────────────────

/** ¿Nombra el anuncio (titular o texto) algún servicio de la base o tratamiento del clasificador? Pura. */
export function nombraServicios(a: Anuncio | null | undefined): boolean {
  if (!a) return false;
  const texto = textoDelAnuncio(a);
  return serviciosNombrados(texto, [], 1).length > 0 || tratamientosEn(texto).length > 0;
}

/**
 * La frase por código del primer mensaje que solo saluda o asiente, con el titular del anuncio: es la referencia del
 * motor para el modelo y la respuesta si el modelo no nombra el anuncio. `null` (sin frase; el modelo tiene igual el
 * contexto) si el anuncio no nombra ningún servicio (entonces el titular es solo contexto), si no hay titular, si
 * es largo, o si la frase no pasaría la verificación de la salida sin publicación alguna (una promesa, «gratis», una
 * cifra de dinero, una indicación profesional) o el filtro de la base. Pura.
 */
export function fraseDelAnuncio(a: Anuncio | null | undefined): string | null {
  // El TITULAR nombra el servicio (no basta el texto: «Así te verás en tu boda» no es un tema que le interese).
  if (!a || !nombraServicios({ ...a, texto: null })) return null;
  const titular = a.titular?.replace(/[«»"“”]/g, '').trim().replace(/^¡+|[.!¡:;,]+$/gu, '').trim();
  // Una pregunta («¿Quieres mejorar…?») o un titular sin palabras no es un tema.
  if (!titular || titular.length > TOPE_TITULAR_FRASE || /[¿?]/.test(titular) || !/\p{L}{3}/u.test(titular)) return null;
  if (paraElModeloDelAnuncio(titular) !== titular || RECLAMO.test(normalizar(titular))) return null;
  const frase = `Veo que te interesa «${titular}» 🌸 ¿Quieres que te cuente cómo funciona o prefieres agendar tu asesoría?`;
  return verificarSalida(frase, [], 0).ok ? frase : null;
}

/**
 * Reclamos de un titular que la frase del motor no repite (la verificación de la salida no los ve como promesa).
 * DIAG-P4: tampoco peso, medidas, kilos, tallas ni un número de sesiones («Bajar medidas en 3
 * sesiones»): con los alias de peso, esos titulares ya nombran un servicio y la frase los repetía.
 */
const RECLAMO = /segur|sin dolor|indoloro|garantiz|definitiv|permanente|resultado|beneficio|elimina|adios|perfect|milagr|peso|medidas|\bkilos?\b|\btallas?\b|\d+ sesion/;

/** Palabras que no dicen de qué es el anuncio («tratamiento», «asesoría», el nombre del negocio…). */
const GENERICAS = /^(?:tratam|proced|valora|negocio|avanza|especi|nuestr|agenda|ejemplo|resultad|sesion|cuerpo|rostro|natural|servicio)/;

/** Las raíces (6 letras) que nombran el tema del anuncio: palabras del titular y los servicios que nombra. */
function raicesDelAnuncio(a: Anuncio): string[] {
  const temas = [
    ...serviciosNombrados(textoDelAnuncio(a), [], 10).flatMap((n) => normalizar(n).split(/[^a-z0-9ñ]+/)),
    ...tratamientosEn(textoDelAnuncio(a)).flatMap((id) => id.split('-')),
  ];
  // «soporte», «proyección»: palabras del titular que no dicen el tema; solo cuentan si no nombra ningún servicio.
  const palabras = temas.filter((p) => p.length >= 6 && !GENERICAS.test(p)).length ? temas : normalizar(a.titular ?? '').split(/[^a-z0-9ñ]+/);
  return [...new Set(palabras.filter((p) => p.length >= 6 && !GENERICAS.test(p)).map((p) => p.slice(0, 6)))];
}

/**
 * Verificador del primer mensaje con anuncio: ¿nombra la respuesta el tema del anuncio (una raíz de su titular o de un
 * servicio que nombra)? Sin raíces con qué comparar, no bloquea (`true`). Pura.
 */
export function mencionaElAnuncio(texto: string, a: Anuncio | null | undefined): boolean {
  if (!a) return true;
  const raices = raicesDelAnuncio(a);
  if (!raices.length) return true;
  const palabras = normalizar(texto).split(/[^a-z0-9ñ]+/);
  return palabras.some((p) => raices.some((r) => p.startsWith(r)));
}

/**
 * ¿Copia la respuesta 5 palabras seguidas (sin cifras) del texto del anuncio que vio el modelo y que no están en lo
 * publicado? Es publicidad repetida («cada sesión incrementa progresivamente la elasticidad…»): la verificación de la
 * salida la trata como una promesa. Pura.
 */
export function copiaDelAnuncio(texto: string, a: Anuncio | null | undefined, publicado = ''): boolean {
  const visto = paraElModeloDelAnuncio(a?.texto ?? null);
  if (!visto) return false;
  const grupos = (t: string): string[] => {
    const p = normalizar(t).split(/[^a-z0-9ñ]+/).filter(Boolean);
    return p.slice(0, Math.max(0, p.length - 4)).map((_, i) => p.slice(i, i + 5).join(' ')).filter((g) => !/\d/.test(g));
  };
  const delAnuncio = new Set(grupos(visto));
  const publicados = new Set(grupos(publicado));
  return grupos(texto).some((g) => delAnuncio.has(g) && !publicados.has(g));
}

/** La guía sin el titular del anuncio: el titular es publicidad, no información publicada para la verificación. Pura. */
export function sinTitularDelAnuncio(texto: string): string {
  return texto.replace(/Veo que te interesa «[^»]*»/g, 'Veo que te interesa');
}

/** El atributo de Chatwoot: el titular (una línea) y el id del anuncio. Pura. */
export function atributosDelAnuncio(a: Anuncio | null | undefined): { titular: string | null; id: string | null } | null {
  if (!a || (!a.titular && !a.id)) return null;
  return { titular: a.titular, id: a.id };
}
