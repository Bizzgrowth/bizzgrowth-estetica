import type {
  ArchivoDocumentoVista,
  CategoriaDocumentalVista,
  CriticidadVencimiento,
  DocumentoVista,
  EstadoLecturaTexto,
  OrigenDocumento,
  PersonaDocumentoVista,
  TipoArchivoDocumento,
  TipoPersonaDocumento,
} from '../../comun/contratos';
import type { BaseDatos } from '../../nucleo/base-datos';
import { estadoDocumento } from './reglas-documental';

type Consultable = Pick<BaseDatos, 'query'>;

/**
 * Columnas de un documento con su categoría y su archivo (sin los bytes), con las
 * fechas ya como texto AAAA-MM-DD. Lo usan el listado, el detalle y la búsqueda.
 */
export const SQL_DOCUMENTO = `
  SELECT d.id, d.categoria, c.nombre AS categoria_nombre, c.negocio, c.sensible, c.exige_vencimiento,
         d.titulo, d.descripcion, to_char(d.fecha_expedicion, 'YYYY-MM-DD') AS fecha_expedicion,
         to_char(d.fecha_vencimiento, 'YYYY-MM-DD') AS fecha_vencimiento, d.origen, d.referencia_externa,
         d.texto_estado, d.texto_detalle, a.nombre_archivo, a.tipo_mime, a.tamano_bytes, a.sha256,
         u.nombre_completo AS creado_por, d.creado_en, c.conservar_motivo,
         d.anulado_en, ua.nombre_completo AS anulado_por, d.anulado_motivo, c.se_envia, d.ia_envia, d.ia_cuando
    FROM documental_documentos d
    JOIN documental_categorias c ON c.codigo = d.categoria
    LEFT JOIN documental_archivos a ON a.documento_id = d.id
    LEFT JOIN usuarios u ON u.id = d.creado_por
    LEFT JOIN usuarios ua ON ua.id = d.anulado_por`;

export interface FilaDocumento {
  id: string;
  categoria: string;
  categoria_nombre: string;
  negocio: boolean;
  sensible: boolean;
  exige_vencimiento: boolean;
  titulo: string;
  descripcion: string | null;
  fecha_expedicion: string | null;
  fecha_vencimiento: string | null;
  origen: OrigenDocumento;
  referencia_externa: string | null;
  texto_estado: EstadoLecturaTexto | null;
  texto_detalle: string | null;
  nombre_archivo: string | null;
  tipo_mime: TipoArchivoDocumento | null;
  tamano_bytes: number | null;
  sha256: string | null;
  creado_por: string | null;
  creado_en: Date | string;
  conservar_motivo?: string | null;
  anulado_en?: Date | string | null;
  anulado_por?: string | null;
  anulado_motivo?: string | null;
  se_envia?: boolean;
  ia_envia?: boolean;
  ia_cuando?: string | null;
}

export interface FilaCategoria {
  codigo: string;
  nombre: string;
  negocio: boolean;
  sensible: boolean;
  exige_vencimiento: boolean;
  criticidad_defecto: CriticidadVencimiento | null;
  conservar_motivo?: string | null;
  se_envia?: boolean;
}

export function vistaCategoria(fila: FilaCategoria): CategoriaDocumentalVista {
  return {
    codigo: fila.codigo,
    nombre: fila.nombre,
    negocio: fila.negocio,
    sensible: fila.sensible,
    exigeVencimiento: fila.exige_vencimiento,
    criticidadDefecto: fila.criticidad_defecto,
    conservarMotivo: fila.conservar_motivo ?? null,
    seEnvia: fila.se_envia === true,
  };
}

export async function categorias(db: Consultable): Promise<CategoriaDocumentalVista[]> {
  const filas = await db.query<FilaCategoria>(
    `SELECT codigo, nombre, negocio, sensible, exige_vencimiento, criticidad_defecto, conservar_motivo, se_envia FROM documental_categorias ORDER BY orden, nombre`,
  );
  return filas.rows.map(vistaCategoria);
}

function iso(valor: Date | string): string {
  return new Date(valor).toISOString();
}

export function vistaDocumento(fila: FilaDocumento, personas: PersonaDocumentoVista[], hoy: string): DocumentoVista {
  const archivo: ArchivoDocumentoVista | null =
    fila.nombre_archivo && fila.tipo_mime && fila.sha256
      ? { nombre: fila.nombre_archivo, tipoMime: fila.tipo_mime, tamanoBytes: Number(fila.tamano_bytes), sha256: fila.sha256 }
      : null;
  return {
    id: fila.id,
    titulo: fila.titulo,
    categoria: fila.categoria,
    categoriaNombre: fila.categoria_nombre,
    negocio: fila.negocio,
    sensible: fila.sensible,
    descripcion: fila.descripcion,
    fechaExpedicion: fila.fecha_expedicion,
    fechaVencimiento: fila.fecha_vencimiento,
    estado: estadoDocumento({ fechaVencimiento: fila.fecha_vencimiento, exigeVencimiento: fila.exige_vencimiento }, hoy),
    origen: fila.origen,
    referenciaExterna: fila.referencia_externa,
    archivo,
    lecturaTexto: fila.texto_estado,
    lecturaTextoDetalle: fila.texto_detalle,
    personas,
    creadoPor: fila.creado_por,
    creadoEn: iso(fila.creado_en),
    anulado: fila.anulado_en ? { en: iso(fila.anulado_en), por: fila.anulado_por ?? null, motivo: fila.anulado_motivo ?? null } : null,
    envioChat: {
      permitido: fila.se_envia === true && archivo !== null && !fila.anulado_en,
      ia: fila.ia_envia === true,
      iaCuando: fila.ia_cuando ?? null,
    },
  };
}

interface FilaPersona {
  documento_id?: string;
  id: string;
  tipo: TipoPersonaDocumento;
  nombre: string | null;
  cliente_id: string | null;
  usuario_id: string | null;
}

export function vistaPersona(fila: FilaPersona): PersonaDocumentoVista {
  return { id: fila.id, tipo: fila.tipo, nombre: fila.nombre, clienteId: fila.cliente_id, usuarioId: fila.usuario_id };
}

/** Las personas de varios documentos de una vez (una consulta, no una por documento). */
export async function personasDe(db: Consultable, documentoIds: string[]): Promise<Map<string, PersonaDocumentoVista[]>> {
  const mapa = new Map<string, PersonaDocumentoVista[]>();
  if (documentoIds.length === 0) return mapa;
  const filas = await db.query<FilaPersona>(
    `SELECT dp.documento_id, p.id, p.tipo, p.nombre, p.cliente_id, p.usuario_id
       FROM documental_documento_personas dp JOIN documental_personas p ON p.id = dp.persona_id
      WHERE dp.documento_id = ANY($1::uuid[])
      ORDER BY p.tipo, p.nombre NULLS LAST, p.id`,
    [documentoIds],
  );
  for (const fila of filas.rows) {
    const lista = mapa.get(fila.documento_id!) ?? [];
    lista.push(vistaPersona(fila));
    mapa.set(fila.documento_id!, lista);
  }
  return mapa;
}

export async function vistasDocumentos(db: Consultable, filas: FilaDocumento[], hoy: string): Promise<DocumentoVista[]> {
  const personas = await personasDe(db, filas.map(fila => fila.id));
  return filas.map(fila => vistaDocumento(fila, personas.get(fila.id) ?? [], hoy));
}
