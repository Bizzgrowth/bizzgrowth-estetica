/*
 * ─── Respuestas rápidas de Chatwoot desde el CRM (migración 184) ─────────────────────────────────────────────────────
 *
 * Los textos que las asesoras insertan en Chatwoot escribiendo «/» y un código (las «respuestas predefinidas» de
 * Chatwoot). Se editan en el CRM («Inteligencia artificial › Respuestas rápidas de Chatwoot») y el CRM las mantiene al
 * día en Chatwoot: crea las que faltan, corrige las que cambiaron y quita las que se borran o se apagan. Las que alguien
 * creó a mano en Chatwoot no se tocan.
 *
 * El texto lleva marcadores entre llaves que el CRM rellena con el dato vigente (el precio de la asesoría, un enlace de
 * «Material para enviar», el enlace de la política de datos, el nombre del servicio). Este archivo tiene la lista de
 * marcadores y la función que los rellena: la usan el CRM al publicar y el panel en la vista previa, para que lo que se
 * ve en pantalla sea exactamente lo que queda en Chatwoot.
 */
import type { DetalleCampo } from './errores';

/** El código: minúsculas, números y guiones, de 2 a 40 (lo que se escribe después de «/»). */
export const FORMA_CODIGO_RESPUESTA_RAPIDA = /^[a-z0-9][a-z0-9-]{1,39}$/;
export const LIMITES_RESPUESTA_RAPIDA = { titulo: { min: 2, max: 160 }, grupo: { min: 2, max: 80 }, texto: { min: 2, max: 4000 } } as const;

/** Los grupos con los que nace la lista; el negocio puede escribir otro. */
export const GRUPOS_RESPUESTA_RAPIDA = ['Secuencia del chat', 'Precios y pagos', 'Agenda y citas', 'Seguimiento', 'Asesoría virtual'] as const;

/** Variable de Chatwoot que pone el primer nombre del contacto al insertar la respuesta. */
export const VARIABLE_NOMBRE_CHATWOOT = '{{contact.first_name}}';

/** Los marcadores fijos, con su nombre para el botón «Insertar dato» y qué pone. */
export const MARCADORES_RESPUESTA_RAPIDA = [
  { marcador: '{nombre_cliente}', nombre: 'Nombre del cliente', ayuda: 'Chatwoot pone el primer nombre del contacto al insertar la respuesta.' },
  { marcador: '{precio_asesoria}', nombre: 'Precio de la asesoría', ayuda: 'El valor de «Asesoría», con puntos de miles (por ejemplo 150.000).' },
  { marcador: '{servicio}', nombre: 'Nombre del servicio', ayuda: 'El nombre del servicio elegido para esta respuesta.' },
  { marcador: '{politica_datos}', nombre: 'Enlace de la política de datos', ayuda: 'El enlace publicado en «Solicitudes de datos».' },
] as const;

/** Un enlace de «Material para enviar» como dato de las respuestas: `{enlace:clave}` y `{texto_enlace:clave}`. */
export interface EnlaceRespuestaRapida {
  clave: string;
  titulo: string;
  url: string;
  texto: string | null;
  /** Encendido en «Material para enviar». Apagado no se usa. */
  encendido: boolean;
}

/** Los datos del CRM con los que se rellenan los marcadores. */
export interface DatosRespuestasRapidas {
  /** `null`: sin configurar en «Asesoría». */
  precioAsesoriaCop: number | null;
  politicaDatos: string | null;
  enlaces: EnlaceRespuestaRapida[];
  servicios: { id: string; nombre: string; activo: boolean }[];
}

export type ResultadoTextoRespuesta = { ok: true; texto: string } | { ok: false; motivo: string };

/** Un marcador `{nombre}` o `{nombre:clave}` que no forma parte de una variable de Chatwoot (`{{…}}`). */
const MARCADOR = /(?<!\{)\{([a-z_]+)(?::([a-z0-9][a-z0-9-]{0,79}))?\}(?!\})/g;

/** `150000` → `150.000`. Pura. */
export function milesCop(n: number): string {
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** Los marcadores que no existen o les falta la clave. Pura. */
export function marcadoresDesconocidos(texto: string): string[] {
  const malos: string[] = [];
  for (const m of texto.matchAll(MARCADOR)) {
    const [entero, nombre, clave] = m;
    const conClave = nombre === 'enlace' || nombre === 'texto_enlace';
    const fijo = MARCADORES_RESPUESTA_RAPIDA.some(x => x.marcador === `{${nombre}}`);
    if (conClave ? !clave : !fijo || clave) malos.push(entero!);
  }
  return malos;
}

/**
 * El texto tal como queda en Chatwoot, o por qué todavía no se puede publicar (falta el dato en el CRM). Pura: la usan
 * el CRM al publicar y el panel en la vista previa.
 */
export function textoFinalRespuesta(texto: string, datos: DatosRespuestasRapidas, servicioId: string | null): ResultadoTextoRespuesta {
  const servicio = servicioId ? datos.servicios.find(p => p.id === servicioId) ?? null : null;
  if (servicioId && servicio && !servicio.activo) {
    return { ok: false, motivo: `El servicio «${servicio.nombre}» está inactivo en el catálogo.` };
  }
  let motivo: string | null = null;
  const salida = texto.replace(MARCADOR, (entero, nombre: string, clave: string | undefined) => {
    if (motivo) return entero;
    switch (nombre) {
      case 'nombre_cliente':
        return VARIABLE_NOMBRE_CHATWOOT;
      case 'precio_asesoria':
        if (!datos.precioAsesoriaCop || datos.precioAsesoriaCop <= 0) motivo = 'Falta el precio en «Asesoría».';
        return datos.precioAsesoriaCop ? milesCop(datos.precioAsesoriaCop) : entero;
      case 'servicio':
        if (!servicio) motivo = 'Elige el servicio de esta respuesta.';
        return servicio?.nombre ?? entero;
      case 'politica_datos':
        if (!datos.politicaDatos) motivo = 'Falta el enlace de la política de datos.';
        return datos.politicaDatos ?? entero;
      case 'enlace':
      case 'texto_enlace': {
        const e = datos.enlaces.find(x => x.clave === clave);
        if (!e) {
          motivo = `No existe el enlace «${clave}» en «Material para enviar».`;
          return entero;
        }
        if (!e.encendido) {
          motivo = `El enlace «${e.titulo}» está apagado en «Material para enviar».`;
          return entero;
        }
        if (nombre === 'enlace') return e.url;
        if (!e.texto?.trim()) motivo = `El enlace «${e.titulo}» no tiene «texto al enviar».`;
        return e.texto?.trim() ?? entero;
      }
      default:
        motivo = `El dato ${entero} no existe.`;
        return entero;
    }
  });
  return motivo ? { ok: false, motivo } : { ok: true, texto: salida };
}

/**
 * El texto con cada dato entre llaves cambiado por su nombre entre corchetes («[Precio de la asesoría]», «[Enlace:
 * Términos y condiciones]»): lo que se enseña cuando todavía no se puede rellenar. Pura.
 */
export function textoConNombres(texto: string, datos: Pick<DatosRespuestasRapidas, 'enlaces'>): string {
  return texto.replace(MARCADOR, (entero, nombre: string, clave: string | undefined) => {
    if (nombre === 'enlace' || nombre === 'texto_enlace') {
      const titulo = datos.enlaces.find(e => e.clave === clave)?.titulo ?? clave ?? '';
      return `[${nombre === 'enlace' ? 'Enlace' : 'Texto de'}: ${titulo}]`;
    }
    const fijo = MARCADORES_RESPUESTA_RAPIDA.find(m => m.marcador === `{${nombre}}`);
    return fijo ? `[${fijo.nombre}]` : entero;
  });
}

/** En qué quedó cada respuesta en Chatwoot. */
export const ESTADOS_RESPUESTA_RAPIDA = ['en_chatwoot', 'por_publicar', 'pendiente', 'ajena', 'apagada'] as const;
export type EstadoRespuestaRapida = (typeof ESTADOS_RESPUESTA_RAPIDA)[number];

export const NOMBRE_ESTADO_RESPUESTA_RAPIDA: Readonly<Record<EstadoRespuestaRapida, string>> = {
  en_chatwoot: 'En Chatwoot',
  por_publicar: 'Por actualizar',
  pendiente: 'Falta un dato',
  ajena: 'Cambiada en Chatwoot',
  apagada: 'Apagada',
};

export interface RespuestaRapidaVista {
  id: string;
  codigo: string;
  titulo: string;
  grupo: string;
  /** El texto con los marcadores, como se edita. */
  texto: string;
  activa: boolean;
  servicioId: string | null;
  orden: number;
  estado: EstadoRespuestaRapida;
  /** Por qué no está en Chatwoot o qué pasó (falta un dato, alguien la cambió en Chatwoot). */
  motivo: string | null;
  /** Lo que hay publicado en Chatwoot ahora (null: nada nuestro). */
  publicadaEn: string | null;
  version: number;
  actualizadoEn: string;
  actualizadoPor: string | null;
}

export interface ResumenSincronizacionRespuestas {
  creadas: number;
  actualizadas: number;
  iguales: number;
  quitadas: number;
  ajenas: number;
  pendientes: number;
}

export interface EstadoSincronizacionRespuestas {
  /** El interruptor «Mantener Chatwoot al día». */
  activa: boolean;
  /** Chatwoot está conectado al CRM. */
  conectado: boolean;
  estado: 'nunca' | 'ok' | 'error';
  ultimaEn: string | null;
  ultimoIntentoEn: string | null;
  error: string | null;
  enCurso: boolean;
  /** Hay un cambio guardado que todavía no llegó a Chatwoot. */
  porSincronizar: boolean;
  resumen: ResumenSincronizacionRespuestas | null;
}

export interface ListaRespuestasRapidas {
  sincronizacion: EstadoSincronizacionRespuestas;
  datos: DatosRespuestasRapidas;
  items: RespuestaRapidaVista[];
}

/** `GET /api/ia/respuestas-rapidas/plan`: lo que haría la sincronización ahora, sin escribir en Chatwoot. Códigos. */
export interface PlanRespuestasRapidas {
  conectado: boolean;
  crear: string[];
  actualizar: string[];
  iguales: number;
  quitar: string[];
  ajenas: string[];
  pendientes: { codigo: string; motivo: string }[];
}

/** `POST` y `PATCH /api/ia/respuestas-rapidas`. */
export interface EntradaRespuestaRapida {
  codigo: string;
  titulo: string;
  grupo: string;
  texto: string;
  activa?: boolean;
  servicioId?: string | null;
  /** Al editar: la versión que se tenía en pantalla. */
  version?: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Valida una respuesta (crear o editar). Con `datos`, también que los enlaces y el servicio existan. Pura. */
export function validarEntradaRespuestaRapida(
  cuerpo: unknown,
  datos?: DatosRespuestasRapidas,
): { detalles: DetalleCampo[]; valor: Required<Omit<EntradaRespuestaRapida, 'version'>> & { version: number | null } | null } {
  const o = (cuerpo && typeof cuerpo === 'object' ? cuerpo : {}) as Record<string, unknown>;
  const detalles: DetalleCampo[] = [];
  const texto = (campo: 'titulo' | 'grupo' | 'texto') => {
    const v = o[campo];
    const l = LIMITES_RESPUESTA_RAPIDA[campo];
    if (typeof v !== 'string' || v.trim().length < l.min || v.trim().length > l.max) {
      detalles.push({ campo, mensaje: `Entre ${l.min} y ${l.max} caracteres.` });
      return '';
    }
    return campo === 'texto' ? v.replace(/\r\n/g, '\n').trim() : v.trim().replace(/\s+/g, ' ');
  };
  const codigo = typeof o['codigo'] === 'string' ? o['codigo'].trim().replace(/^\//, '').toLowerCase() : '';
  if (!FORMA_CODIGO_RESPUESTA_RAPIDA.test(codigo)) detalles.push({ campo: 'codigo', mensaje: 'De 2 a 40 letras minúsculas, números o guiones, sin espacios ni tildes (por ejemplo labios o cierre-spa).' });
  const titulo = texto('titulo');
  const grupo = texto('grupo');
  const cuerpoTexto = texto('texto');
  const activa = o['activa'] === undefined ? true : o['activa'];
  if (typeof activa !== 'boolean') detalles.push({ campo: 'activa', mensaje: 'Sí o no.' });
  const servicioId = o['servicioId'] === undefined || o['servicioId'] === null || o['servicioId'] === '' ? null : o['servicioId'];
  if (servicioId !== null && (typeof servicioId !== 'string' || !UUID.test(servicioId))) detalles.push({ campo: 'servicioId', mensaje: 'Elige un servicio de la lista.' });
  const version = o['version'] === undefined ? null : o['version'];
  if (version !== null && !(typeof version === 'number' && Number.isInteger(version) && version >= 1)) detalles.push({ campo: 'version', mensaje: 'Versión inválida.' });
  if (cuerpoTexto) {
    const malos = marcadoresDesconocidos(cuerpoTexto);
    if (malos.length) detalles.push({ campo: 'texto', mensaje: `Estos datos no existen: ${malos.join(', ')}. Usa el botón «Insertar dato».` });
    if (cuerpoTexto.includes('{servicio}') && servicioId === null) detalles.push({ campo: 'servicioId', mensaje: 'El texto usa el nombre del servicio: elige cuál.' });
    if (datos) {
      for (const m of cuerpoTexto.matchAll(MARCADOR)) {
        if ((m[1] === 'enlace' || m[1] === 'texto_enlace') && m[2] && !datos.enlaces.some(e => e.clave === m[2])) {
          detalles.push({ campo: 'texto', mensaje: `No existe el enlace «${m[2]}» en «Material para enviar».` });
        }
      }
      if (typeof servicioId === 'string' && !datos.servicios.some(p => p.id === servicioId)) detalles.push({ campo: 'servicioId', mensaje: 'Ese servicio no está en el catálogo.' });
    }
  }
  if (detalles.length) return { detalles, valor: null };
  return { detalles, valor: { codigo, titulo, grupo, texto: cuerpoTexto, activa: activa as boolean, servicioId: servicioId as string | null, version: version as number | null } };
}

/** Las ayudas de la sección, en palabras del negocio. */
export const AYUDA_RESPUESTAS_RAPIDAS = {
  seccion:
    'Los textos que las asesoras insertan en Chatwoot escribiendo «/» y el código. Se editan aquí y Chatwoot se actualiza solo: también cuando cambias el precio de la asesoría, un enlace de «Material para enviar» o un servicio.',
  interruptor:
    'Encendido: cada cambio que guardes aquí, en «Asesoría», en «Material para enviar» o en un servicio llega a Chatwoot en unos segundos. Apagado: Chatwoot se queda con lo que tiene.',
  ajenas:
    'Las respuestas que alguien creó a mano en Chatwoot no se tocan. Si una tiene el mismo código que una de esta lista, la de Chatwoot se respeta y la de aquí queda «Cambiada en Chatwoot» hasta que decidas.',
  codigo: 'Lo que la asesora escribe después de «/». Corto y sin espacios: por ejemplo labios, terminos o cierre-spa.',
  datos: 'Los datos entre llaves se rellenan solos con lo que está en el CRM. Si falta un dato, la respuesta no se publica hasta que lo completes.',
} as const;
