/**
 * (fase 2): qué del manifiesto de `extraer.sh` se carga en el CRM como material de la IA, y con qué textos. Pura
 * (sin red ni disco): la prueba `backend/test/d325-material-agente.test.ts` la corre con un manifiesto inventado.
 *
 * Reglas (ante la duda, fuera):
 *  · PDF: solo los documentos del negocio que las asesoras mandaron a 20 conversaciones o más y cuyo nombre dice
 *    términos, condiciones, política o TYC. Dos versiones distintas del mismo documento entran las dos, con su número de
 *    conversaciones en el título: el negocio deja encendida la vigente.
 *  · Imágenes: NINGUNA por defecto. Las fichas de los servicios llevan fotos de antes y después de clientes, y la
 *    autorización de uso no consta (`hecho-h-036`, por confirmar). Solo entran las huellas que el negocio autorice por
 *    escrito (`--imagenes=<huella>,…`), y aun así mandadas a 5 conversaciones o más.
 *  · Enlaces: solo https de la web o las redes del negocio, mandados a 3 conversaciones o más. Nunca los de pago
 *    (portal del banco, Mercado Pago) ni el «checkout» de la asesoría: son de la agenda y los pagos.
 *
 * Todo entra por confirmar y apagado (lo decide el CRM, no este archivo).
 */

export interface FilaManifiesto {
  tipo: 'archivo' | 'enlace';
  huella: string;
  clave: string;
  nombre: string;
  mime: string;
  bytes: number;
  conversaciones: number;
  veces: number;
  ultima: string;
  url: string;
}

export interface Seleccionado {
  clave: string;
  tipo: 'pdf' | 'imagen' | 'enlace';
  titulo: string;
  cuandoEnviar: string;
  textoAlEnviar: string | null;
  servicioCodigo: string | null;
  url: string | null;
  nombreArchivo: string | null;
  tipoMime: string | null;
  /** El archivo en la carpeta de la extracción (`archivos/<huella segura>`). */
  archivo: string | null;
  vecesEnviado: number;
  conversaciones: number;
  fuente: string;
}

export interface Descartado {
  que: string;
  motivo: string;
}

const FUENTE = 'Mensajes de las asesoras en la línea B (extracción de solo lectura de Chatwoot)';
const DOMINIOS = new Set(['negocioejemplo.com', 'www.negocioejemplo.com', 'negocioejemplo.co', 'www.negocioejemplo.co']);
const REDES = [/^https:\/\/(www\.)?instagram\.com\/negocioejemplo\/?$/i, /^https:\/\/(www\.)?facebook\.com\/negocioejemplo\/?$/i];

/** Lee el TSV de `extraer.sh` (con cabecera). Las filas que no tienen la forma, fuera. Pura. */
export function leerManifiesto(tsv: string): FilaManifiesto[] {
  const filas: FilaManifiesto[] = [];
  for (const linea of tsv.split(/\r?\n/).slice(1)) {
    const c = linea.split('\t');
    if (c.length < 10 || (c[0] !== 'archivo' && c[0] !== 'enlace')) continue;
    filas.push({
      tipo: c[0],
      huella: c[1] ?? '',
      clave: c[2] ?? '',
      nombre: c[3] ?? '',
      mime: c[4] ?? '',
      bytes: Number(c[5]) || 0,
      conversaciones: Number(c[6]) || 0,
      veces: Number(c[7]) || 0,
      ultima: c[8] ?? '',
      url: (c[9] ?? '').trim(),
    });
  }
  return filas;
}

/** El nombre del archivo en la carpeta: la huella de Chatwoot sin «/», «+» ni «=». Pura. */
export function huellaSegura(huella: string): string {
  return huella.replace(/\//g, '_').replace(/\+/g, '-').replace(/=/g, '');
}

/** La dirección sin la puntuación que se pegó al escribirla («…/checkout-asesoria,»). Pura. */
export function limpiarUrl(url: string): string {
  return url.replace(/[.,;:!?)\]]+$/, '').trim();
}

/** ¿Es un enlace https del negocio (web o redes)? La misma regla que el CRM (`esEnlaceDelNegocio`). Pura. */
export function esDelNegocio(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  return DOMINIOS.has(u.hostname.toLowerCase()) || REDES.some((r) => r.test(url));
}

/** Qué es un enlace del negocio y cuándo lo manda la IA (por su dirección). `null`: no es material (agenda, pagos). Pura. */
function enlace(url: string): Pick<Seleccionado, 'clave' | 'titulo' | 'cuandoEnviar' | 'textoAlEnviar'> | null {
  const u = new URL(url);
  const camino = u.pathname.replace(/\/+$/, '').toLowerCase();
  const red = u.hostname.toLowerCase().replace(/^www\./, '');
  if (/checkout|pago|pagar|carrito/.test(camino)) return null;
  if (/politicaretracto|retracto/.test(camino)) {
    return {
      clave: 'enlace-politica-compra',
      titulo: 'Política de compra, retracto, cancelación y reprogramación',
      cuandoEnviar: 'Cuando pregunte por cancelar o reprogramar, por devoluciones o por las condiciones de compra; y al hablar del valor de la asesoría, como hacen las asesoras.',
      textoAlEnviar: 'Te comparto nuestra política de compra, retracto, cancelación y reprogramación',
    };
  }
  if (/terminos/.test(camino)) {
    return {
      clave: 'enlace-terminos-web',
      titulo: 'Términos y condiciones (página web)',
      cuandoEnviar: 'Cuando pregunte por los términos y condiciones del negocio y no haya PDF encendido.',
      textoAlEnviar: 'Te comparto nuestros términos y condiciones',
    };
  }
  if (red === 'instagram.com') {
    return { clave: 'enlace-instagram', titulo: 'Instagram del negocio', cuandoEnviar: 'Cuando quiera ver resultados o conocer más del negocio y sus servicios.', textoAlEnviar: 'Conoce algunos de nuestros servicios en Instagram' };
  }
  if (red === 'facebook.com') {
    return { clave: 'enlace-facebook', titulo: 'Facebook del negocio', cuandoEnviar: 'Cuando pida las redes del negocio.', textoAlEnviar: 'Este es nuestro Facebook' };
  }
  if (!camino) {
    return { clave: `enlace-web-${red.replace(/[^a-z0-9]+/g, '-')}`, titulo: `Página web del negocio (${red})`, cuandoEnviar: 'Cuando pida la página web o quiera conocer más de los tratamientos.', textoAlEnviar: 'Conoce más de nuestros tratamientos en la página web' };
  }
  return null;
}

/** Lo que se carga y lo que se deja fuera, con su motivo. `imagenesAutorizadas`: huellas de Chatwoot. Pura. */
export function seleccionar(filas: readonly FilaManifiesto[], imagenesAutorizadas: ReadonlySet<string> = new Set()): { cargar: Seleccionado[]; descartados: Descartado[] } {
  const cargar: Seleccionado[] = [];
  const descartados: Descartado[] = [];
  const pdfs = filas.filter((f) => f.tipo === 'archivo' && f.mime === 'application/pdf');
  const pdfsValidos = pdfs.filter((f) => f.conversaciones >= 20 && /t[eé]rminos|condiciones|pol[ií]tica|\btyc\b/i.test(f.nombre));
  for (const f of pdfs) if (!pdfsValidos.includes(f)) descartados.push({ que: `PDF «${f.nombre}» (${f.conversaciones} conversaciones)`, motivo: 'no es un documento de condiciones del negocio o se mandó a menos de 20 conversaciones' });
  pdfsValidos
    .sort((a, b) => b.conversaciones - a.conversaciones)
    .forEach((f, i) => {
      const varias = pdfsValidos.length > 1;
      cargar.push({
        clave: varias ? `pdf-terminos-asesoria-${i + 1}` : 'pdf-terminos-asesoria',
        tipo: 'pdf',
        titulo: varias ? `Términos y condiciones de la asesoría (versión ${i + 1}, mandada en ${f.conversaciones} conversaciones)` : 'Términos y condiciones de la asesoría',
        cuandoEnviar: 'Cuando pregunte en qué casos el valor de la asesoría se abona al servicio, o por las condiciones de la asesoría.',
        textoAlEnviar: 'Te comparto el documento de términos y condiciones, para que tengas presente en qué caso aplica el costo de tu asesoría al servicio.',
        servicioCodigo: 'VAL',
        url: null,
        nombreArchivo: 'terminos-y-condiciones-asesoria.pdf',
        tipoMime: 'application/pdf',
        archivo: `archivos/${huellaSegura(f.huella)}`,
        vecesEnviado: f.veces,
        conversaciones: f.conversaciones,
        fuente: `${FUENTE}; nombre original «${f.nombre.slice(0, 120)}»`,
      });
    });
  for (const f of filas.filter((x) => x.tipo === 'archivo' && x.mime !== 'application/pdf')) {
    if (!imagenesAutorizadas.has(f.huella)) {
      descartados.push({ que: `imagen «${f.nombre}» (${f.conversaciones} conversaciones)`, motivo: 'imagen sin autorización de uso: puede llevar fotos de clientes (hecho-h-036)' });
      continue;
    }
    if (f.conversaciones < 5) {
      descartados.push({ que: `imagen «${f.nombre}»`, motivo: 'se mandó a menos de 5 conversaciones' });
      continue;
    }
    const base = f.nombre.replace(/\.[a-z0-9]+$/i, '').replace(/\s*-\s*copia$/i, '').trim();
    cargar.push({
      clave: `imagen-${base.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || huellaSegura(f.huella).toLowerCase().slice(0, 20)}`,
      tipo: 'imagen',
      titulo: `Ficha «${base.slice(0, 120)}»`,
      cuandoEnviar: 'Cuando hable de este servicio, después de explicarle qué es.',
      textoAlEnviar: null,
      servicioCodigo: null,
      url: null,
      nombreArchivo: f.nombre.slice(0, 200),
      tipoMime: f.mime,
      archivo: `archivos/${huellaSegura(f.huella)}`,
      vecesEnviado: f.veces,
      conversaciones: f.conversaciones,
      fuente: FUENTE,
    });
  }
  const vistos = new Map<string, Seleccionado>();
  for (const f of filas.filter((x) => x.tipo === 'enlace')) {
    const url = limpiarUrl(f.url);
    if (!esDelNegocio(url)) {
      descartados.push({ que: `enlace de ${(() => { try { return new URL(url).hostname; } catch { return 'dirección rara'; } })()}`, motivo: 'no es de la web ni de las redes del negocio (los de pago nunca)' });
      continue;
    }
    const e = enlace(url);
    if (!e) {
      descartados.push({ que: `enlace ${new URL(url).pathname}`, motivo: 'es de la agenda o de los pagos (otra rama), no material' });
      continue;
    }
    const previo = vistos.get(e.clave);
    if (previo) {
      previo.conversaciones += f.conversaciones;
      previo.vecesEnviado += f.veces;
      continue;
    }
    const s: Seleccionado = { ...e, tipo: 'enlace', servicioCodigo: null, url, nombreArchivo: null, tipoMime: null, archivo: null, vecesEnviado: f.veces, conversaciones: f.conversaciones, fuente: FUENTE };
    vistos.set(e.clave, s);
    cargar.push(s);
  }
  return { cargar, descartados };
}
