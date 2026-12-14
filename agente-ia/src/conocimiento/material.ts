import { basename, extname, join } from 'path';
import type { Configuracion } from '../nucleo/configuracion';
import type { Cerebro, Material } from './cerebro';

/**
 * Material que el agente puede enviar después de su respuesta:
 * el PDF de términos y condiciones de la asesoría y el enlace de la política
 * de compra, retracto, cancelación y reprogramación (los que manda el contact
 * center con el paquete informativo, RB-010). Apagado por defecto
 * (`AGENTE_MATERIAL`).
 *
 * Las fotos de antes y después (fichas) NO salen mientras el cerebro no tenga
 * H-036 (autorización de uso de las fotos) en VIGENTE, aunque
 * `AGENTE_MATERIAL_IMAGENES=encendido`: el mecanismo queda listo y apagado.
 *
 * Una pieza se envía una vez por conversación (flag `material:MAT-nnn` del
 * turno) y como mucho `MAX_POR_TURNO` por turno (una sola ficha), en el orden
 * del paquete de las asesoras: la ficha, el PDF y la política.
 */

export const MAX_POR_TURNO = 3;
/** El hecho que autoriza el uso de las fotos de clientes (preguntas-para-el-negocio.md, legal). */
export const HECHO_AUTORIZACION_FOTOS = 'H-036';
/** Prefijo del flag del turno que dice que una pieza ya salió en esta conversación. */
export const PREFIJO_MATERIAL = 'material:';

/** Lo que se envía, ya decidido (serializable: viaja en memoria del turno). */
export type EnvioMaterial =
  | { id: string; tipo: 'texto'; texto: string }
  | { id: string; tipo: 'archivo'; ruta: string; nombre: string; mime: string; texto: string }
  /** un archivo del material del CRM (`material/:id/archivo`), que se lee al enviar. */
  | { id: string; tipo: 'archivo_crm'; materialId: string; nombre: string; mime: string; texto: string }
  /** Un documento de Documentos que la IA puede enviar: al enviar, el CRM arma el mensaje con un enlace que vence. */
  | { id: string; tipo: 'enlace_documento'; documentoId: string };

const esTerminos = (m: Material) => /t[eé]rminos/i.test(m.nombre);
const esRetracto = (m: Material) => /retracto/i.test(`${m.nombre} ${m.texto ?? ''}`);

const MIME: Record<string, string> = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

/**
 * Qué material sale en este turno, de entre el que piden las piezas del
 * cerebro (`ids`), según la configuración y lo ya enviado. Pura: el archivo se
 * lee al enviar.
 */
export function planDeMaterial(
  ids: readonly string[],
  cerebro: Cerebro,
  configuracion: Configuracion['material'],
  yaEnviados: ReadonlySet<string>,
): EnvioMaterial[] {
  const salida: EnvioMaterial[] = [];
  const fotosAutorizadas = cerebro.hechos.get(HECHO_AUTORIZACION_FOTOS)?.estado === 'VIGENTE';
  const orden = (id: string) => ({ imagen_ficha: 0, pdf: 1, enlace: 2 } as Record<string, number>)[cerebro.material.get(id)?.tipo ?? ''] ?? 3;
  for (const id of [...ids].sort((a, b) => orden(a) - orden(b))) {
    if (salida.length >= MAX_POR_TURNO) break;
    const m = cerebro.material.get(id);
    if (!m || m.estado !== 'VIGENTE' || yaEnviados.has(id) || salida.some((s) => s.id === id)) continue;
    if (m.tipo === 'pdf' && esTerminos(m) && configuracion.documentos) {
      if (configuracion.pdfTerminos) {
        salida.push({ id, tipo: 'archivo', ruta: configuracion.pdfTerminos, nombre: 'terminos-y-condiciones-asesoria.pdf', mime: 'application/pdf', texto: 'Te comparto el documento de términos y condiciones de la asesoría.' });
      } else {
        // Sin el PDF en el contenedor, el enlace de los términos en la web (material del cerebro).
        const web = [...cerebro.material.values()].find((x) => x.tipo === 'enlace' && x.estado === 'VIGENTE' && esTerminos(x) && /https?:\/\/\S+/.test(x.texto ?? ''));
        const url = web ? /https?:\/\/\S+/.exec(web.texto ?? '')?.[0] : null;
        if (url) salida.push({ id, tipo: 'texto', texto: `Te comparto los términos y condiciones de la asesoría: ${url}` });
      }
    } else if (m.tipo === 'enlace' && esRetracto(m) && configuracion.documentos && m.texto && /https?:\/\//.test(m.texto)) {
      salida.push({ id, tipo: 'texto', texto: m.texto.replace(/^IMPORTANTE\s+/i, '').trim() });
    } else if (m.tipo === 'imagen_ficha' && configuracion.imagenes && fotosAutorizadas && configuracion.carpetaImagenes && m.archivo && !salida.some((s) => cerebro.material.get(s.id)?.tipo === 'imagen_ficha')) {
      const nombre = basename(m.archivo);
      const mime = MIME[extname(nombre).toLowerCase()];
      if (mime) salida.push({ id, tipo: 'archivo', ruta: join(configuracion.carpetaImagenes, nombre), nombre, mime, texto: (m.texto ?? '').trim() });
    }
  }
  return salida;
}
