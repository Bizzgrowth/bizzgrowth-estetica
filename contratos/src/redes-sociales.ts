import type { DetalleCampo } from './errores';

/**
 * (lista única de pedidos, fila 68; M3 «Instagram y Facebook»): los mensajes directos de Instagram y
 * de Facebook (Messenger) por la bandeja de Chatwoot, con la misma IA de WhatsApp, y las respuestas a comentarios por
 * palabra clave. El negocio lo decide en el CRM, en «Conexiones»: las tarjetas de Facebook e Instagram y su
 * pantalla de respuestas.
 *
 * Lo comparten la API (`backend/src/modulos/redes-sociales/`), el panel
 * (`frontend-crm/src/app/paginas/panel/conexiones/redes-sociales/`) y el agente (`agente-ia/src/turnos/evento.ts`).
 *
 *  · Los mensajes directos entran por Chatwoot (v4.17.1 trae los canales `Channel::Instagram` y `Channel::FacebookPage`):
 *    el CRM no abre un canal propio. Quien escribe sin celular se identifica por su contacto de Chatwoot
 *    (`chatwoot:<id>`, `identidadDeContacto`) y su lead nace con origen `instagram` o `facebook`. Si después da su
 *    celular, se une al mismo lead (`POST /api/interno/agente/celular`).
 *  · Los comentarios no pasan por Chatwoot: el CRM recibe el aviso de Meta (`POST /api/webhooks/meta`, firmado con
 *    `X-Hub-Signature-256`) y responde SOLO con los textos que el negocio escribió en una regla. Nunca con IA: un
 *    comentario es público.
 */

// El permiso: el del módulo «Conexiones» (`PERMISO_CONEXIONES`, migración 140). Hasta la 140 era el suyo propio,
// `redes:administrar` (125); la pantalla vive ahora en `/panel/conexiones/instagram-facebook`.

export const REDES_SOCIALES = ['instagram', 'facebook'] as const;
export type RedSocial = (typeof REDES_SOCIALES)[number];

export const NOMBRE_RED: Readonly<Record<RedSocial, string>> = { instagram: 'Instagram', facebook: 'Facebook' };

/** El `channel_type` de la bandeja de Chatwoot de cada red (v4.17.1, `Conversations::MessageWindowService`). */
export const CANAL_CHATWOOT_RED: Readonly<Record<RedSocial, string>> = { instagram: 'Channel::Instagram', facebook: 'Channel::FacebookPage' };

/** La red de un `channel_type` de Chatwoot, o `null` si no es Instagram ni Facebook. Pura. */
export function redDeCanalChatwoot(canal: unknown): RedSocial | null {
  if (canal === CANAL_CHATWOOT_RED.instagram) return 'instagram';
  if (canal === CANAL_CHATWOOT_RED.facebook) return 'facebook';
  return null;
}

/** ¿Es una de las dos redes? Pura. */
export function esRedSocial(valor: unknown): valor is RedSocial {
  return valor === 'instagram' || valor === 'facebook';
}

/**
 * La ventana de Meta para escribir por mensaje directo: 24 h desde el último mensaje de la persona. Chatwoot la alarga a
 * 7 días si se enciende la etiqueta «agente humano» (`ENABLE_*_CHANNEL_HUMAN_AGENT`), pero esa etiqueta es para
 * personas, no para un asistente automático: la IA se queda en 24 h siempre.
 */
export const VENTANA_RED_MS = 24 * 3_600_000;

/**
 * Lo que manda el agente para unir el celular que dio una persona que escribe sin él (DM de Instagram o Facebook):
 * `POST /api/interno/agente/celular`. El CRM normaliza el número (`normalizarTelefono`) y lo une al MISMO lead (o
 * cliente) que ya tenía su contacto de Chatwoot; si ese celular ya era de otro lead o cliente, las dos identidades
 * quedan como una sola persona. Nunca crea un lead nuevo por esto.
 */
export interface PeticionUnirCelular {
  chatwootContactoId: string;
  chatwootConversacionId: string;
  /** Tal como lo escribió la persona. */
  celular: string;
  red: RedSocial;
}

export interface RespuestaUnirCelular {
  /** `unido`: el celular quedó en la ficha; `ya_estaba`: ya lo tenía; `con_otro`: era de otra persona y se juntaron; `invalido`: no es un celular. */
  resultado: 'unido' | 'ya_estaba' | 'con_otro' | 'invalido' | 'sin_persona';
  persona: { tipo: 'cliente' | 'lead'; id: string } | null;
}

/**
 * Un celular colombiano dentro de un texto libre («mi número es 300 123 4567», «+57 3001234567», «3001234567»), con
 * espacios, guiones o puntos entre grupos. Solo celulares (empiezan por 3 y tienen 10 cifras): un documento o un precio
 * no lo son. Devuelve las 10 cifras o `null`. Lo usa el agente (no manda al CRM nada que no lo parezca). Pura.
 */
export function celularEnTexto(texto: string): string | null {
  const plano = (texto ?? '').replace(/[  ]/g, ' ');
  const m = /(?:^|[^\d+])(?:\+?57[\s.-]?)?(3\d{2})[\s.-]?(\d{3})[\s.-]?(\d{4})(?!\d)/.exec(plano);
  if (!m) return null;
  return `${m[1]}${m[2]}${m[3]}`;
}

// ───────────────────────────── Reglas de palabras clave (comentarios) ─────────────────────────────

export const NOMBRE_REGLA_MAX = 60;
export const PALABRAS_POR_REGLA_MAX = 10;
export const PALABRA_MIN = 2;
export const PALABRA_MAX = 40;
/** «Corta»: lo que se lee de un vistazo debajo de una publicación. */
export const RESPUESTA_PUBLICA_MAX = 300;
export const MENSAJE_PRIVADO_MAX = 1_000;
export const REGLAS_MAX = 50;

/**
 * las reglas al estilo de las herramientas de mercadeo. La meta es NO responder el 100 % de
 * los comentarios: cuesta y Meta puede bloquear una cuenta que contesta siempre lo mismo y al instante. Por eso cada regla
 * responde solo un porcentaje, rota varias versiones del texto sin repetir la misma dos veces seguidas, tiene un tope por
 * día y espera un rato al azar antes de cada respuesta. Nacen apagadas.
 */
export const VARIANTES_MAX = 5;
export const EXCLUSIONES_MAX = 20;
export const PUBLICACIONES_MAX = 20;
export const CUENTAS_POR_REGLA_MAX = 20;
export const PORCENTAJE_POR_DEFECTO = 30;
export const TOPE_DIARIO_POR_DEFECTO = 20;
export const TOPE_DIARIO_MAX = 500;
/** Una hora: más que eso ya no parece una respuesta al comentario. */
export const ESPERA_MAX_SEGUNDOS = 3_600;
export const ESPERA_POR_DEFECTO = { minima: 60, maxima: 300 } as const;

/** Una regla como la ve y la edita el panel. */
export interface ReglaPalabraClave {
  id: string;
  nombre: string;
  /** En qué redes aplica. */
  redes: RedSocial[];
  /** En qué cuentas (el id de la página o de la cuenta de Instagram en Meta). Vacío: en todas las de sus redes. */
  cuentas: string[];
  /** Si el comentario trae una de estas (sin mayúsculas ni tildes, palabra completa), la regla aplica. */
  palabras: string[];
  /**
   * Solo en estas publicaciones (su id en Meta). Vacío: en todas. Con publicaciones y sin palabras, responde cualquier
   * comentario de esas publicaciones.
   */
  publicaciones: string[];
  /** Si el comentario trae una de estas, la regla no responde (quejas, groserías, «estafa»…). */
  exclusiones: string[];
  /** Versiones de la respuesta pública: se turnan, sin repetir la misma dos veces seguidas. Vacío: no se contesta en público. */
  respuestasPublicas: string[];
  /** Versiones del mensaje privado (respuesta privada de Meta). Vacío: no se le escribe en privado. */
  mensajesPrivados: string[];
  /** Qué parte de los comentarios que cumplen la regla se responde (1 a 100). */
  porcentaje: number;
  /** Como mucho estas respuestas por día (hora de Bogotá). */
  topeDiario: number;
  /** Espera al azar entre `esperaMinima` y `esperaMaxima` segundos antes de cada respuesta (y entre una y otra). */
  esperaMinima: number;
  esperaMaxima: number;
  /** A la misma persona, una respuesta por día como mucho. */
  unaPorPersona: boolean;
  activa: boolean;
  /** Si dos reglas coinciden, gana la de orden menor. */
  orden: number;
  actualizadoEn: string;
  actualizadoPor: string | null;
  /** Respuestas de hoy (hechas o en espera). */
  respondidasHoy: number;
}

export type EntradaReglaPalabraClave = Pick<
  ReglaPalabraClave,
  | 'nombre'
  | 'redes'
  | 'cuentas'
  | 'palabras'
  | 'publicaciones'
  | 'exclusiones'
  | 'respuestasPublicas'
  | 'mensajesPrivados'
  | 'porcentaje'
  | 'topeDiario'
  | 'esperaMinima'
  | 'esperaMaxima'
  | 'unaPorPersona'
  | 'activa'
  | 'orden'
>;

/** Sin mayúsculas, sin tildes, sin signos y con un solo espacio: así se comparan las palabras clave. Pura. */
export function normalizarPalabra(texto: string): string {
  return (texto ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ñ\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Marcadores que una persona podría dejar sin querer («{nombre}», «[NOMBRE]»): el texto se publica tal cual. */
const MARCADOR = /\{[^}]*\}|\[[A-ZÁÉÍÓÚÑ0-9_ ]{2,}\]/;
const ID_PUBLICACION = /^[0-9_]{1,120}$/;
const ID_CUENTA = /^[0-9]{1,40}$/;

function textoLibre(valor: unknown): string | null {
  if (valor === null || valor === undefined) return null;
  if (typeof valor !== 'string') return null;
  const limpio = valor.replace(/\r\n?/g, '\n').trim();
  return limpio || null;
}

/** Palabras (o exclusiones) normalizadas y sin repetir; `null` si alguna no cumple el largo. */
function listaDePalabras(crudas: readonly unknown[]): string[] | null {
  const salida: string[] = [];
  for (const c of crudas) {
    const p = typeof c === 'string' ? normalizarPalabra(c) : '';
    if (p.length < PALABRA_MIN || p.length > PALABRA_MAX) return null;
    if (!salida.includes(p)) salida.push(p);
  }
  return salida;
}

function entero(valor: unknown, porDefecto: number): number | null {
  const v = valor === undefined || valor === null || valor === '' ? porDefecto : typeof valor === 'string' ? Number(valor) : valor;
  return typeof v === 'number' && Number.isInteger(v) ? v : null;
}

/** Las versiones de un texto: limpias, sin repetir, con su tope de largo y sin marcadores. */
function variantes(campo: string, crudo: unknown, maximo: number, nombre: string, detalles: DetalleCampo[]): string[] {
  const lista = Array.isArray(crudo) ? crudo : crudo === undefined || crudo === null ? [] : [crudo];
  const salida: string[] = [];
  for (const v of lista) {
    const t = textoLibre(v);
    if (!t) continue;
    if (t.length > maximo) {
      detalles.push({ campo, mensaje: `${nombre}, como máximo ${maximo} caracteres cada una.` });
      return salida;
    }
    if (MARCADOR.test(t)) {
      detalles.push({ campo, mensaje: 'Quita los marcadores entre llaves o corchetes: el texto sale tal cual.' });
      return salida;
    }
    if (!salida.includes(t)) salida.push(t);
  }
  if (salida.length > VARIANTES_MAX) detalles.push({ campo, mensaje: `Como máximo ${VARIANTES_MAX} versiones.` });
  return salida;
}

/**
 * Valida una regla. Reglas: un nombre; al menos una red; de 0 a {@link PALABRAS_POR_REGLA_MAX} palabras clave de
 * {@link PALABRA_MIN} a {@link PALABRA_MAX} letras, sin repetir (sin palabras solo si se eligen publicaciones); al menos
 * una versión de respuesta (pública o privada), hasta {@link VARIANTES_MAX} de cada una, sin marcadores; porcentaje de 1 a
 * 100; tope diario de 1 a {@link TOPE_DIARIO_MAX}; espera de 0 a {@link ESPERA_MAX_SEGUNDOS} segundos con la mínima no
 * mayor que la máxima. Lo que no viene toma el valor seguro: APAGADA, el 30 %, 20 por día, de 1 a 5 minutos y una por
 * persona. Pura.
 */
export function validarEntradaRegla(cuerpo: unknown): { valor: EntradaReglaPalabraClave | null; detalles: DetalleCampo[] } {
  const detalles: DetalleCampo[] = [];
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };
  const o = cuerpo as Record<string, unknown>;
  const nombre = textoLibre(o['nombre']) ?? '';
  if (!nombre) detalles.push({ campo: 'nombre', mensaje: 'Ponle un nombre a la regla (solo lo ve el equipo).' });
  else if (nombre.length > NOMBRE_REGLA_MAX) detalles.push({ campo: 'nombre', mensaje: `Como máximo ${NOMBRE_REGLA_MAX} caracteres.` });

  const redesCrudas = Array.isArray(o['redes']) ? o['redes'] : [];
  const redes = REDES_SOCIALES.filter(r => redesCrudas.includes(r));
  if (redes.length === 0 || redesCrudas.some(r => !esRedSocial(r))) detalles.push({ campo: 'redes', mensaje: 'Elige Instagram, Facebook o las dos.' });

  const cuentasCrudas = o['cuentas'] === undefined || o['cuentas'] === null ? [] : o['cuentas'];
  const cuentas = Array.isArray(cuentasCrudas) ? [...new Set(cuentasCrudas.map(c => (typeof c === 'string' || typeof c === 'number' ? String(c).trim() : '')))] : null;
  if (!cuentas || cuentas.some(c => !ID_CUENTA.test(c)) || cuentas.length > CUENTAS_POR_REGLA_MAX) detalles.push({ campo: 'cuentas', mensaje: 'Elige las cuentas de la lista.' });

  const pubCrudas = o['publicaciones'] === undefined || o['publicaciones'] === null ? [] : o['publicaciones'];
  const publicaciones = Array.isArray(pubCrudas) ? [...new Set(pubCrudas.map(c => (typeof c === 'string' || typeof c === 'number' ? String(c).trim() : '')))] : null;
  if (!publicaciones || publicaciones.some(p => !ID_PUBLICACION.test(p))) detalles.push({ campo: 'publicaciones', mensaje: 'Elige las publicaciones de la lista.' });
  else if (publicaciones.length > PUBLICACIONES_MAX) detalles.push({ campo: 'publicaciones', mensaje: `Como máximo ${PUBLICACIONES_MAX} publicaciones.` });

  let palabras: string[] = [];
  const crudas = o['palabras'] === undefined || o['palabras'] === null ? [] : o['palabras'];
  if (!Array.isArray(crudas)) detalles.push({ campo: 'palabras', mensaje: 'Escribe una palabra clave por línea.' });
  else if (crudas.length > PALABRAS_POR_REGLA_MAX) detalles.push({ campo: 'palabras', mensaje: `Como máximo ${PALABRAS_POR_REGLA_MAX} palabras clave.` });
  else {
    const lista = listaDePalabras(crudas.filter(c => !(typeof c === 'string' && !c.trim())));
    if (!lista) detalles.push({ campo: 'palabras', mensaje: `Cada palabra clave, de ${PALABRA_MIN} a ${PALABRA_MAX} letras.` });
    else palabras = lista;
    if (lista && lista.length === 0 && (publicaciones?.length ?? 0) === 0) detalles.push({ campo: 'palabras', mensaje: 'Escribe al menos una palabra clave o elige una publicación.' });
  }

  let exclusiones: string[] = [];
  const exCrudas = o['exclusiones'] === undefined || o['exclusiones'] === null ? [] : o['exclusiones'];
  if (!Array.isArray(exCrudas) || exCrudas.length > EXCLUSIONES_MAX) detalles.push({ campo: 'exclusiones', mensaje: `Como máximo ${EXCLUSIONES_MAX} palabras, una por línea.` });
  else {
    const lista = listaDePalabras(exCrudas.filter(c => !(typeof c === 'string' && !c.trim())));
    if (!lista) detalles.push({ campo: 'exclusiones', mensaje: `Cada palabra, de ${PALABRA_MIN} a ${PALABRA_MAX} letras.` });
    else exclusiones = lista;
  }

  const respuestasPublicas = variantes('respuestasPublicas', o['respuestasPublicas'], RESPUESTA_PUBLICA_MAX, 'Las respuestas públicas', detalles);
  const mensajesPrivados = variantes('mensajesPrivados', o['mensajesPrivados'], MENSAJE_PRIVADO_MAX, 'Los mensajes privados', detalles);
  if (respuestasPublicas.length === 0 && mensajesPrivados.length === 0 && !detalles.some(d => d.campo === 'respuestasPublicas' || d.campo === 'mensajesPrivados')) {
    detalles.push({ campo: 'respuestasPublicas', mensaje: 'Escribe al menos una respuesta pública o un mensaje privado.' });
  }

  const porcentaje = entero(o['porcentaje'], PORCENTAJE_POR_DEFECTO);
  if (porcentaje === null || porcentaje < 1 || porcentaje > 100) detalles.push({ campo: 'porcentaje', mensaje: 'Un número de 1 a 100.' });
  const topeDiario = entero(o['topeDiario'], TOPE_DIARIO_POR_DEFECTO);
  if (topeDiario === null || topeDiario < 1 || topeDiario > TOPE_DIARIO_MAX) detalles.push({ campo: 'topeDiario', mensaje: `Un número de 1 a ${TOPE_DIARIO_MAX}.` });
  const esperaMinima = entero(o['esperaMinima'], ESPERA_POR_DEFECTO.minima);
  const esperaMaxima = entero(o['esperaMaxima'], ESPERA_POR_DEFECTO.maxima);
  if (esperaMinima === null || esperaMinima < 0 || esperaMinima > ESPERA_MAX_SEGUNDOS) detalles.push({ campo: 'esperaMinima', mensaje: `De 0 a ${ESPERA_MAX_SEGUNDOS} segundos.` });
  if (esperaMaxima === null || esperaMaxima < 0 || esperaMaxima > ESPERA_MAX_SEGUNDOS) detalles.push({ campo: 'esperaMaxima', mensaje: `De 0 a ${ESPERA_MAX_SEGUNDOS} segundos.` });
  else if (esperaMinima !== null && esperaMinima > esperaMaxima) detalles.push({ campo: 'esperaMaxima', mensaje: 'La espera máxima no puede ser menor que la mínima.' });

  const unaPorPersona = o['unaPorPersona'] === undefined ? true : o['unaPorPersona'];
  if (typeof unaPorPersona !== 'boolean') detalles.push({ campo: 'unaPorPersona', mensaje: 'Debe ser sí o no.' });
  // nace APAGADA; el negocio la enciende cuando la haya probado en el simulador.
  const activa = o['activa'] === undefined ? false : o['activa'];
  if (typeof activa !== 'boolean') detalles.push({ campo: 'activa', mensaje: 'Debe ser sí o no.' });
  const orden = o['orden'] === undefined ? 0 : o['orden'];
  if (typeof orden !== 'number' || !Number.isInteger(orden) || orden < 0 || orden > 999) detalles.push({ campo: 'orden', mensaje: 'Un número de 0 a 999.' });

  if (detalles.length) return { valor: null, detalles };
  return {
    valor: {
      nombre,
      redes: [...redes],
      cuentas: cuentas!,
      palabras,
      publicaciones: publicaciones!,
      exclusiones,
      respuestasPublicas,
      mensajesPrivados,
      porcentaje: porcentaje!,
      topeDiario: topeDiario!,
      esperaMinima: esperaMinima!,
      esperaMaxima: esperaMaxima!,
      unaPorPersona: unaPorPersona as boolean,
      activa: activa as boolean,
      orden: orden as number,
    },
    detalles,
  };
}

/** Dónde se hizo el comentario: la cuenta (id de la página o de Instagram en Meta) y la publicación. */
export interface LugarComentario {
  cuenta?: string | null;
  publicacion?: string | null;
}

/** Por qué una regla aplica o no a un comentario (lo enseña el simulador). */
export type ResultadoRegla = 'aplica' | 'apagada' | 'otra_red' | 'otra_cuenta' | 'otra_publicacion' | 'excluida' | 'sin_palabra';

export const TEXTO_RESULTADO_REGLA: Readonly<Record<ResultadoRegla, string>> = {
  aplica: 'Aplica',
  apagada: 'Está apagada',
  otra_red: 'Es de otra red',
  otra_cuenta: 'Es de otra cuenta',
  otra_publicacion: 'Es de otra publicación',
  excluida: 'El comentario trae una palabra excluida',
  sin_palabra: 'El comentario no trae ninguna de sus palabras',
};

type ReglaComparable = Pick<ReglaPalabraClave, 'redes' | 'palabras' | 'activa' | 'orden'> & Partial<Pick<ReglaPalabraClave, 'cuentas' | 'publicaciones' | 'exclusiones'>>;

/** Lo que pasa con una regla ante un comentario, y la palabra que coincidió. Pura. */
export function resultadoDeRegla(comentario: string, red: RedSocial, regla: ReglaComparable, lugar: LugarComentario = {}): { resultado: ResultadoRegla; palabra: string | null } {
  if (!regla.redes.includes(red)) return { resultado: 'otra_red', palabra: null };
  const cuentas = regla.cuentas ?? [];
  if (cuentas.length && lugar.cuenta !== undefined && !(lugar.cuenta && cuentas.includes(lugar.cuenta))) return { resultado: 'otra_cuenta', palabra: null };
  const publicaciones = regla.publicaciones ?? [];
  if (publicaciones.length && !(lugar.publicacion && publicaciones.includes(lugar.publicacion))) return { resultado: 'otra_publicacion', palabra: null };
  const texto = ` ${normalizarPalabra(comentario)} `;
  const contiene = (p: string) => {
    const n = normalizarPalabra(p);
    return !!n && texto.includes(` ${n} `);
  };
  let palabra: string | null = null;
  if (regla.palabras.length) {
    palabra = regla.palabras.map(normalizarPalabra).find(p => contiene(p)) ?? null;
    if (!palabra) return { resultado: 'sin_palabra', palabra: null };
  } else if (!texto.trim()) return { resultado: 'sin_palabra', palabra: null };
  if ((regla.exclusiones ?? []).some(contiene)) return { resultado: 'excluida', palabra };
  if (!regla.activa) return { resultado: 'apagada', palabra };
  return { resultado: 'aplica', palabra };
}

/**
 * La regla que aplica a un comentario de esa red: la activa de orden menor (y, a igual orden, la primera) que es de esa
 * red, de esa cuenta y de esa publicación (si la regla las limita), sin ninguna de sus palabras excluidas y con una de sus
 * palabras clave como palabra completa (o frase completa), sin mayúsculas ni tildes. `palabra` es null si la regla no
 * tiene palabras (responde cualquier comentario de sus publicaciones). `null` si ninguna. Pura.
 */
export function reglaQueAplica<R extends ReglaComparable>(
  comentario: string,
  red: RedSocial,
  reglas: readonly R[],
  lugar: LugarComentario = {},
): { regla: R; palabra: string | null } | null {
  const candidatas = reglas
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.activa)
    .sort((a, b) => a.r.orden - b.r.orden || a.i - b.i);
  for (const { r } of candidatas) {
    const { resultado, palabra } = resultadoDeRegla(comentario, red, r, lugar);
    if (resultado === 'aplica') return { regla: r, palabra };
  }
  return null;
}

/** Por qué una regla que aplicaba no respondió este comentario. */
export type MotivoOmitido = 'porcentaje' | 'tope' | 'repetido';

export const TEXTO_MOTIVO_OMITIDO: Readonly<Record<MotivoOmitido, string>> = {
  porcentaje: 'No le tocó por el porcentaje',
  tope: 'Ya llegó al tope del día',
  repetido: 'Ya se le respondió hoy a esa persona',
};

/**
 * Si se responde un comentario al que aplica la regla: primero el tope del día, luego «una por persona», y por último el
 * porcentaje (`azar` entre 0 y 1: se responde si `azar × 100 < porcentaje`). Pura.
 */
export function decidirRespuesta(
  regla: Pick<ReglaPalabraClave, 'porcentaje' | 'topeDiario' | 'unaPorPersona'>,
  situacion: { azar: number; respondidasHoy: number; yaSeLeRespondioHoy: boolean },
): { responder: boolean; motivo: MotivoOmitido | null } {
  if (situacion.respondidasHoy >= regla.topeDiario) return { responder: false, motivo: 'tope' };
  if (regla.unaPorPersona && situacion.yaSeLeRespondioHoy) return { responder: false, motivo: 'repetido' };
  if (situacion.azar * 100 >= regla.porcentaje) return { responder: false, motivo: 'porcentaje' };
  return { responder: true, motivo: null };
}

/** La versión que toca después de `ultima` entre `cuantas`: se turnan en orden, nunca la misma dos veces seguidas. Pura. */
export function siguienteVariante(cuantas: number, ultima: number | null): number | null {
  if (cuantas <= 0) return null;
  if (ultima === null || !Number.isInteger(ultima) || ultima < 0) return 0;
  return (ultima + 1) % cuantas;
}

/** Los segundos de espera, al azar entre la mínima y la máxima (`azar` entre 0 y 1). Pura. */
export function esperaAlAzar(minima: number, maxima: number, azar: number): number {
  const a = Math.min(Math.max(azar, 0), 1);
  return Math.round(minima + (Math.max(maxima, minima) - minima) * a);
}

// ───────────────────────────── Estado de la pantalla ─────────────────────────────

/** El tope técnico de los comentarios (`CRM_REDES_COMENTARIOS`): `sombra` registra lo que haría sin publicar nada. */
export type ModoComentarios = 'apagado' | 'sombra' | 'encendido';

/** Una bandeja de Chatwoot de Instagram o de Facebook. */
export interface BandejaRedSocial {
  id: number;
  nombre: string;
  /** El equipo técnico la dejó lista para la IA (está en `CRM_BANDEJAS_IA`). */
  iaPermitida: boolean;
  /** La IA responde aquí (el asistente está conectado a la bandeja). `null`: Chatwoot no contestó. */
  iaEncendida: boolean | null;
}

export interface EstadoRedSocial {
  red: RedSocial;
  /** Mensajes directos: `sin_conectar` hasta que exista la bandeja en Chatwoot. */
  mensajes: {
    estado: 'sin_conectar' | 'conectada';
    bandejas: BandejaRedSocial[];
    /** Sus conversaciones entran al CRM como leads (`CRM_REDES_DM`). */
    entranAlCrm: boolean;
  };
  /** Comentarios por palabra clave. */
  comentarios: {
    /** `sin_conectar`: falta la conexión con Meta (la app, la página o la cuenta); `listos`: se pueden encender. */
    estado: 'sin_conectar' | 'listos';
    /** Lo que falta, en palabras del negocio (vacío si nada). */
    falta: string[];
    /** El interruptor del negocio. */
    activos: boolean;
  };
}

export type AccionComentario =
  /** Se respondió (en público, en privado o los dos, según la regla). */
  | 'respondido'
  /** Modo de prueba: se habría respondido; no se publicó nada. */
  | 'sombra'
  /** Ninguna regla aplicaba. */
  | 'sin_regla'
  /** El comentario es de la propia página o cuenta: nunca se responde. */
  | 'propio'
  /** Los comentarios de esa red están apagados. */
  | 'apagado'
  /** Meta no aceptó la respuesta. */
  | 'fallo'
  /** una regla aplicaba pero no le tocó (porcentaje, tope del día o ya se le respondió hoy a esa persona). */
  | 'omitido'
  /** se va a responder después de la espera al azar de la regla. */
  | 'programado';

/**
 * Una fila del registro de comentarios. No guarda el texto del comentario ni el nombre de quien lo escribió (pueden
 * traer datos de salud): solo la palabra clave que coincidió y lo que se hizo.
 */
export interface RegistroComentario {
  id: string;
  red: RedSocial;
  recibidoEn: string;
  accion: AccionComentario;
  regla: string | null;
  palabra: string | null;
  publica: boolean;
  privada: boolean;
  error: string | null;
  leadId: string | null;
  /** por qué no se respondió (solo en `omitido`). */
  motivo: MotivoOmitido | null;
  /** la cuenta donde se comentó (id de la página o de Instagram en Meta). */
  cuenta: string | null;
  /** cuándo sale la respuesta (solo en `programado`). */
  programadoPara: string | null;
}

/** una cuenta de Facebook o Instagram que puede elegir una regla (sale de las páginas conectadas en «Conexiones»). */
export interface CuentaParaReglas {
  /** El id de la página (Facebook) o de la cuenta profesional (Instagram) en Meta. */
  id: string;
  red: RedSocial;
  nombre: string;
  /** El id de la página dueña (para leer sus publicaciones). */
  paginaId: string;
}

/** una publicación reciente de una cuenta, para limitar una regla (`GET /api/redes-sociales/publicaciones`). */
export interface PublicacionRed {
  id: string;
  red: RedSocial;
  cuenta: string;
  /** El comienzo del texto de la publicación (como mucho 120 caracteres), o null si no tiene. */
  texto: string | null;
  enlace: string | null;
  fecha: string | null;
}

/** `POST /api/redes-sociales/simular`. No envía nada a Meta ni guarda nada. */
export interface EntradaSimulador {
  red: RedSocial;
  /** La cuenta (de `cuentas`); null: cualquiera. */
  cuenta: string | null;
  /** La publicación (su id); null: ninguna en particular. */
  publicacion: string | null;
  texto: string;
}

export function validarEntradaSimulador(cuerpo: unknown): { valor: EntradaSimulador | null; detalles: DetalleCampo[] } {
  const o = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : null;
  if (!o) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };
  const detalles: DetalleCampo[] = [];
  if (!esRedSocial(o['red'])) detalles.push({ campo: 'red', mensaje: 'Instagram o Facebook.' });
  const texto = typeof o['texto'] === 'string' ? o['texto'].trim().slice(0, 2_000) : '';
  if (!texto) detalles.push({ campo: 'texto', mensaje: 'Pega un comentario de ejemplo.' });
  const cuenta = o['cuenta'] === null || o['cuenta'] === undefined || o['cuenta'] === '' ? null : String(o['cuenta']);
  if (cuenta !== null && !/^[0-9]{1,40}$/.test(cuenta)) detalles.push({ campo: 'cuenta', mensaje: 'Elige una cuenta de la lista.' });
  const publicacion = o['publicacion'] === null || o['publicacion'] === undefined || o['publicacion'] === '' ? null : String(o['publicacion']);
  if (publicacion !== null && !/^[0-9_]{1,120}$/.test(publicacion)) detalles.push({ campo: 'publicacion', mensaje: 'Elige una publicación de la lista.' });
  if (detalles.length) return { valor: null, detalles };
  return { valor: { red: o['red'] as RedSocial, cuenta, publicacion, texto }, detalles };
}

/** lo que haría el CRM con un comentario de ejemplo. */
export interface ResultadoSimulador {
  /** La regla que aplicaría (la primera por orden), o null. */
  regla: { id: string; nombre: string } | null;
  palabra: string | null;
  /** Qué pasa con cada regla, en orden. */
  reglas: { id: string; nombre: string; resultado: ResultadoRegla }[];
  /** `si`: siempre (100 %); `a_veces`: según el porcentaje; `no`: no respondería. */
  responderia: 'si' | 'a_veces' | 'no';
  /** Probabilidad de responder este comentario, de 0 a 100. */
  probabilidad: number;
  /** Por qué, en una frase para el negocio. */
  motivo: string;
  respondidasHoy: number | null;
  topeDiario: number | null;
  /** Las versiones que saldrían ahora (las que siguen en el turno). */
  respuestaPublica: string | null;
  mensajePrivado: string | null;
  /** La espera antes de responder, en segundos. */
  espera: { minima: number; maxima: number } | null;
  /** Lo que dice la IA: nunca contesta comentarios; en los mensajes privados de esa cuenta, según su interruptor. */
  ia: { responde: boolean; texto: string };
}

export interface EstadoRedesSociales {
  redes: EstadoRedSocial[];
  /** Los topes que pone el equipo técnico (solo para leer). */
  tope: {
    /** `CRM_REDES_DM`: los mensajes directos entran al CRM. */
    mensajes: boolean;
    comentarios: ModoComentarios;
  };
  reglas: ReglaPalabraClave[];
  /** las cuentas conectadas, para limitar las reglas y elegir en el simulador. */
  cuentas: CuentaParaReglas[];
  /** Los últimos comentarios (como mucho 50), del más nuevo al más viejo. */
  registro: RegistroComentario[];
  /** Si el CRM puede encender o apagar la IA en las bandejas (Chatwoot configurado y el asistente conocido). */
  puedeCambiarIa: boolean;
  actualizado: { por: string | null; en: string } | null;
}

/** `PUT /api/redes-sociales/interruptores`. */
export interface EntradaInterruptorRed {
  red: RedSocial;
  /** `ia`: la IA en los mensajes directos (todas las bandejas de esa red); `comentarios`: las respuestas por palabra clave. */
  que: 'ia' | 'comentarios';
  encendido: boolean;
}

export function validarEntradaInterruptorRed(cuerpo: unknown): { valor: EntradaInterruptorRed | null; detalles: DetalleCampo[] } {
  const o = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : null;
  const detalles: DetalleCampo[] = [];
  if (!o) return { valor: null, detalles: [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }] };
  if (!esRedSocial(o['red'])) detalles.push({ campo: 'red', mensaje: 'Instagram o Facebook.' });
  if (o['que'] !== 'ia' && o['que'] !== 'comentarios') detalles.push({ campo: 'que', mensaje: '«ia» o «comentarios».' });
  if (typeof o['encendido'] !== 'boolean') detalles.push({ campo: 'encendido', mensaje: 'Debe ser sí o no.' });
  if (detalles.length) return { valor: null, detalles };
  return { valor: { red: o['red'] as RedSocial, que: o['que'] as 'ia' | 'comentarios', encendido: o['encendido'] as boolean }, detalles };
}

// ───────────────────────────── Textos de la pantalla ─────────────────────────────

/** Las ayudas (?) de cada campo, en palabras del negocio. */
export const AYUDAS_REDES = {
  estadoMensajes:
    'Los mensajes directos de Instagram y de Facebook llegan a Chatwoot, como los de WhatsApp. «Sin conectar»: esa red no llega a Chatwoot.',
  ia: 'Encendido, la IA responde los mensajes directos de esa red igual que en WhatsApp. Apagado, los atiende solo el equipo.',
  iaNoPermitida: 'La IA no está habilitada para esta red. La habilitamos nosotros en el servidor.',
  ventana: 'Meta solo deja responder un mensaje directo durante las 24 horas siguientes al último mensaje de la persona. Pasado ese tiempo la IA no escribe; si hace falta, que le escriba alguien del equipo.',
  celular: 'Por Instagram y Facebook no sabemos el celular de la persona. Cuando quiera agendar, la IA se lo pide; si ya estaba en el CRM con ese celular, queda como la misma persona.',
  comentarios:
    'Si está encendido, cuando alguien comenta una publicación con una de tus palabras clave, se le responde con el texto que escribiste. No responde la IA: solo tus textos.',
  palabras: 'Escribe una palabra o frase por línea, por ejemplo «precio» o «más información». No importan las mayúsculas ni las tildes.',
  respuestaPublica:
    'Se ve debajo del comentario, a la vista de todos. Que sea corta. No escribas precios ni nada de salud: invita a seguir por mensaje privado. Escribe varias versiones: se turnan para no repetir siempre lo mismo.',
  mensajePrivado:
    'Le llega a la persona por mensaje directo. Meta solo permite uno por comentario, en los 7 días siguientes. Si contesta, la conversación sigue en Chatwoot.',
  orden: 'Si un comentario trae palabras de dos reglas, se usa la de número más bajo.',
  porcentaje: 'Qué parte de los comentarios se responde. Responder todos cuesta y Meta puede bloquear una cuenta que contesta siempre al instante. Empieza con 30 %.',
  topeDiario: 'Como mucho estas respuestas por día. Al llegar, la regla espera hasta mañana.',
  espera: 'Antes de responder, espera un rato al azar entre estos dos tiempos, para que no parezca automático.',
  exclusiones: 'Si el comentario trae una de estas palabras, no se responde (por ejemplo, quejas o groserías). Una por línea.',
  cuentas: 'Si no eliges ninguna, la regla vale en todas las cuentas de las redes marcadas.',
  publicaciones: 'Si eliges publicaciones, la regla solo responde ahí. Sin palabras clave, responde cualquier comentario de esas publicaciones.',
  unaPorPersona: 'Si alguien comenta varias veces el mismo día, se le responde una sola vez.',
  simulador: 'Pega un comentario y mira qué pasaría. No se envía nada.',
  registro: 'Lo que pasó con los últimos comentarios. No guardamos lo que escribió la persona: solo qué palabra coincidió y qué se respondió.',
} as const;
