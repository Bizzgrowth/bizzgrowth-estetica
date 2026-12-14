import { ZONA_HORARIA } from '../../nucleo/zona';
import { createHash, randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  ESTADOS_DOCUMENTO,
  LARGO_DESCRIPCION_DOCUMENTO,
  LARGO_MOTIVO_ANULAR_DOCUMENTO,
  LARGO_REFERENCIA_EXTERNA,
  LARGO_TITULO_DOCUMENTO,
  TAMANO_MAXIMO_DOCUMENTO,
  TIPOS_ARCHIVO_CON_LECTURA,
  TIPOS_PERSONA_DOCUMENTO,
  type AccesoDocumentalVista,
  type CatalogoDocumental,
  type DetalleCampo,
  type DocumentoVista,
  type EstadoLecturaTexto,
  type ListaDocumentos,
  type MatrizDocumental,
  type ResultadoBorrarDocumento,
  type TipoArchivoDocumento,
  type TipoPersonaDocumento,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
import { ROLES_CONFIGURABLES, categoriasVisibles, exigirPermiso, registrarAcceso } from './acceso-documental';
import { CasosVencimientos, insertarVencimiento, validarVencimiento, type VencimientoValidado } from './casos-vencimientos';
import { ES_UUID, celdaCsv, cifrarArchivo, descifrarArchivo, diaBogota, esFecha, limpiarTextoLeido, tipoArchivoReal } from './reglas-documental';
import { SQL_DOCUMENTO, categorias, vistaPersona, vistasDocumentos, type FilaDocumento } from './vista-documental';

/** Lo que entrega multer (memoria) de un archivo subido, sin depender de `@types/multer`. */
export interface ArchivoSubido {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

const MAXIMO_PERSONAS = 10;
const MAXIMO_ACCESOS = 500;
const MAXIMO_EXPORTACION = 50_000;

function objeto(valor: unknown): Record<string, unknown> {
  if (typeof valor === 'string') {
    try {
      return objeto(JSON.parse(valor));
    } catch {
      return {};
    }
  }
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {};
}

function lista(valor: unknown): unknown[] {
  if (typeof valor === 'string') {
    try {
      return lista(JSON.parse(valor));
    } catch {
      return [];
    }
  }
  return Array.isArray(valor) ? valor : [];
}

function texto(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim() ? valor.trim() : null;
}

/** Nombre de archivo sin rutas ni caracteres de control, para guardar y para la cabecera de descarga. */
export function nombreArchivoSeguro(nombre: string): string {
  const base = nombre.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  const limpio = base.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '').trim().slice(0, 200);
  return limpio || 'documento';
}

type PersonaPedida =
  | { personaId: string }
  | { tipo: 'cliente'; clienteId: string }
  | { tipo: Exclude<TipoPersonaDocumento, 'cliente'>; nombre: string; usuarioId: string | null };

/**
 * Repositorio documental propio (P7): carga manual, listado por categoría,
 * persona o estado, detalle y descarga con permiso por categoría y log de
 * accesos, la matriz rol ↔ categoría y la exportación del log.
 *
 * Categorías negocios: solo referencia y metadatos; la carga de un
 * archivo o de texto se rechaza aquí y, como segunda llave, en la base (043).
 */
@Injectable()
export class CasosDocumental {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(Auditor) private readonly auditor: Auditor,
    @Inject(CasosVencimientos) private readonly vencimientos: CasosVencimientos,
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'cifradoClave'>,
  ) {}

  async catalogo(contexto: Contexto): Promise<CatalogoDocumental> {
    const cuentaId = exigirCuenta(contexto);
    const visibles = await categoriasVisibles(this.db, contexto, cuentaId);
    const personas = await this.db.query<{ id: string; tipo: TipoPersonaDocumento; nombre: string | null; cliente_id: string | null; usuario_id: string | null }>(
      `SELECT id, tipo, nombre, cliente_id, usuario_id FROM documental_personas
        WHERE cuenta_id = $1 AND tipo <> 'cliente' ORDER BY tipo, nombre LIMIT 1000`,
      [cuentaId],
    );
    return {
      categorias: await categorias(this.db),
      permitidas: [...visibles],
      responsables: await this.vencimientos.responsablesPosibles(contexto),
      personas: personas.rows.map(vistaPersona),
    };
  }

  async listar(contexto: Contexto, consulta: Record<string, unknown> = {}): Promise<ListaDocumentos> {
    const cuentaId = exigirCuenta(contexto);
    const hoy = diaBogota(new Date());
    const visibles = [...(await categoriasVisibles(this.db, contexto, cuentaId))];
    const parametros: unknown[] = [cuentaId, visibles];
    let donde = 'WHERE d.cuenta_id = $1 AND d.categoria = ANY($2::text[])';
    const detalles: DetalleCampo[] = [];
    if (typeof consulta.categoria === 'string' && consulta.categoria) {
      parametros.push(consulta.categoria);
      donde += ` AND d.categoria = $${parametros.length}`;
    }
    for (const [campo, columna] of [['personaId', 'dp.persona_id'], ['clienteId', 'p.cliente_id']] as const) {
      const valor = consulta[campo];
      if (typeof valor !== 'string' || !valor) continue;
      if (!ES_UUID.test(valor)) {
        detalles.push({ campo, mensaje: 'Identificador inválido.' });
        continue;
      }
      parametros.push(valor);
      donde += ` AND EXISTS (SELECT 1 FROM documental_documento_personas dp JOIN documental_personas p ON p.id = dp.persona_id
                             WHERE dp.documento_id = d.id AND ${columna} = $${parametros.length})`;
    }
    const estado = typeof consulta.estado === 'string' && consulta.estado ? consulta.estado : null;
    if (estado !== null && !(ESTADOS_DOCUMENTO as readonly string[]).includes(estado)) {
      detalles.push({ campo: 'estado', mensaje: 'vigente, por_vencer, vencido o incompleto.' });
    }
    if (detalles.length > 0) throw new ErrorValidacion('Filtro inválido.', detalles);
    const filas = await this.db.query<FilaDocumento>(`${SQL_DOCUMENTO} ${donde} ORDER BY d.creado_en DESC, d.id LIMIT 500`, parametros);
    const items = (await vistasDocumentos(this.db, filas.rows, hoy)).filter(item => estado === null || item.estado === estado);
    return { items, hoy };
  }

  /** Abrir un documento: con permiso, queda «ver» en el log; sin él, «denegado» y 403. */
  async detalle(contexto: Contexto, id: string, origen: string | null = null): Promise<DocumentoVista> {
    const cuentaId = exigirCuenta(contexto);
    const fila = await this.permitido(contexto, cuentaId, id, origen);
    await registrarAcceso(this.db, contexto, cuentaId, { accion: 'ver', documentoId: id, categoria: fila.categoria, sensible: fila.sensible, origen });
    return (await vistasDocumentos(this.db, [fila], diaBogota(new Date())))[0]!;
  }

  /** Descargar el archivo: mismas reglas que abrir, y «descargar» en el log. */
  async archivo(
    contexto: Contexto,
    id: string,
    origen: string | null = null,
  ): Promise<{ nombre: string; tipoMime: TipoArchivoDocumento; contenido: Buffer }> {
    const cuentaId = exigirCuenta(contexto);
    const fila = await this.permitido(contexto, cuentaId, id, origen);
    const archivo = (await this.db.query<{ nombre_archivo: string; tipo_mime: TipoArchivoDocumento; contenido: Buffer | Uint8Array }>(
      `SELECT nombre_archivo, tipo_mime, contenido FROM documental_archivos WHERE documento_id = $1 AND cuenta_id = $2`,
      [id, cuentaId],
    )).rows[0];
    if (!archivo) throw new ErrorNoEncontrado('Este documento no tiene archivo (es una referencia).');
    const contenido = descifrarArchivo(this.configuracion.cifradoClave, id, Buffer.from(archivo.contenido));
    await registrarAcceso(this.db, contexto, cuentaId, { accion: 'descargar', documentoId: id, categoria: fila.categoria, sensible: fila.sensible, origen });
    // También en Auditoría, con quién lo descargó (el log de accesos es aparte y se consulta en su pestaña).
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'documental_documento_descargado',
      recurso: 'documental_documento',
      recursoId: id,
      despues: { categoria: fila.categoria },
      solicitudId: contexto.solicitudId,
    });
    return { nombre: archivo.nombre_archivo, tipoMime: archivo.tipo_mime, contenido };
  }

  /**
   * Corregir los datos de un documento ya cargado: título, descripción, fechas y referencia. La categoría y el archivo
   * no cambian (otro archivo es otro documento). Con el mismo permiso que cargar y sobre las categorías visibles; un
   * documento anulado no se edita. Queda en Auditoría qué campos cambiaron.
   */
  async editar(contexto: Contexto, id: string, cuerpo: unknown): Promise<DocumentoVista> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:leer');
    const fila = await this.permitido(contexto, cuentaId, id, null);
    if (fila.anulado_en) throw new ErrorConflicto('Este documento está anulado: se conserva tal cual y no se edita.');
    const datos = objeto(cuerpo);
    const detalles: DetalleCampo[] = [];
    const titulo = texto(datos.titulo) ?? '';
    if (titulo.length < 3 || titulo.length > LARGO_TITULO_DOCUMENTO) detalles.push({ campo: 'titulo', mensaje: `Entre 3 y ${LARGO_TITULO_DOCUMENTO} caracteres.` });
    const descripcion = texto(datos.descripcion);
    if (descripcion && descripcion.length > LARGO_DESCRIPCION_DOCUMENTO) detalles.push({ campo: 'descripcion', mensaje: `Como mucho ${LARGO_DESCRIPCION_DOCUMENTO} caracteres.` });
    const fechaExpedicion = texto(datos.fechaExpedicion);
    if (fechaExpedicion !== null && !esFecha(fechaExpedicion)) detalles.push({ campo: 'fechaExpedicion', mensaje: 'Fecha AAAA-MM-DD.' });
    const fechaVencimiento = texto(datos.fechaVencimiento);
    if (fechaVencimiento !== null && !esFecha(fechaVencimiento)) detalles.push({ campo: 'fechaVencimiento', mensaje: 'Fecha AAAA-MM-DD.' });
    if (esFecha(fechaExpedicion) && esFecha(fechaVencimiento) && fechaVencimiento < fechaExpedicion) {
      detalles.push({ campo: 'fechaVencimiento', mensaje: 'No puede ser anterior a la expedición.' });
    }
    const referencia = texto(datos.referenciaExterna);
    if (referencia && referencia.length > LARGO_REFERENCIA_EXTERNA) detalles.push({ campo: 'referenciaExterna', mensaje: `Como mucho ${LARGO_REFERENCIA_EXTERNA} caracteres.` });
    if (fila.negocio && !referencia) detalles.push({ campo: 'referenciaExterna', mensaje: 'Indica el id o la ubicación en Documenti.' });
    if (detalles.length > 0) throw new ErrorValidacion('Revisa el documento.', detalles);

    const antes = { titulo: fila.titulo, descripcion: fila.descripcion, fechaExpedicion: fila.fecha_expedicion, fechaVencimiento: fila.fecha_vencimiento, referenciaExterna: fila.referencia_externa };
    const despues = { titulo, descripcion, fechaExpedicion, fechaVencimiento, referenciaExterna: referencia };
    const cambiados = (Object.keys(despues) as (keyof typeof despues)[]).filter(campo => antes[campo] !== despues[campo]);
    if (cambiados.length > 0) {
      await this.db.query(
        `UPDATE documental_documentos SET titulo = $3, descripcion = $4, fecha_expedicion = $5, fecha_vencimiento = $6, referencia_externa = $7
          WHERE id = $1 AND cuenta_id = $2`,
        [id, cuentaId, titulo, descripcion, fechaExpedicion, fechaVencimiento, referencia],
      );
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: 'documental_documento_editado',
        recurso: 'documental_documento',
        recursoId: id,
        // Solo qué campos cambiaron y las fechas: el título y la descripción pueden llevar nombres de personas.
        antes: { campos: cambiados, fechaExpedicion: antes.fechaExpedicion, fechaVencimiento: antes.fechaVencimiento },
        despues: { campos: cambiados, fechaExpedicion, fechaVencimiento },
        solicitudId: contexto.solicitudId,
      });
    }
    const nueva = (await this.db.query<FilaDocumento>(`${SQL_DOCUMENTO} WHERE d.id = $1`, [id])).rows[0]!;
    return (await vistasDocumentos(this.db, [nueva], diaBogota(new Date())))[0]!;
  }

  /**
   * «Borrar» un documento (solo quien configura Documentos). Si su categoría se conserva por ley (`conservar_motivo`),
   * no se borra: se anula (sigue guardado, fuera de la búsqueda y del asistente, sin editar). Si no, se borran sus
   * datos y su archivo; su vencimiento, si tenía, queda sin documento. Quién lo cargó, abrió, descargó y borró queda
   * en Auditoría y en el log de accesos, que no se borran.
   */
  async borrar(contexto: Contexto, id: string, cuerpo: unknown = {}): Promise<ResultadoBorrarDocumento> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:administrar');
    const fila = await this.permitido(contexto, cuentaId, id, null);
    if (fila.anulado_en) throw new ErrorConflicto('Este documento ya está anulado.');
    const motivo = texto(objeto(cuerpo).motivo);
    if (motivo && motivo.length > LARGO_MOTIVO_ANULAR_DOCUMENTO) {
      throw new ErrorValidacion('Revisa el motivo.', [{ campo: 'motivo', mensaje: `Como mucho ${LARGO_MOTIVO_ANULAR_DOCUMENTO} caracteres.` }]);
    }
    const conservar = fila.conservar_motivo ?? null;
    if (conservar) {
      await this.db.query(
        `UPDATE documental_documentos SET anulado_en = now(), anulado_por = $3, anulado_motivo = $4 WHERE id = $1 AND cuenta_id = $2`,
        [id, cuentaId, contexto.actor.id, motivo],
      );
    } else {
      await this.db.query(`DELETE FROM documental_documentos WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: conservar ? 'documental_documento_anulado' : 'documental_documento_borrado',
      recurso: 'documental_documento',
      recursoId: id,
      // Del borrado queda el título (ya no se puede leer de la tabla) para saber en Auditoría qué se borró.
      antes: { titulo: fila.titulo, categoria: fila.categoria, conArchivo: fila.nombre_archivo !== null },
      despues: conservar ? { motivoConservacion: conservar } : null,
      solicitudId: contexto.solicitudId,
    });
    return { resultado: conservar ? 'anulado' : 'borrado', motivo: conservar };
  }

  /**
   * Carga manual al repositorio propio ( plan B sin
   * Documenti). Con `vencimiento`, registra en la misma transacción la alarma
   * con sus responsables.
   */
  async cargar(contexto: Contexto, cuerpo: unknown, archivo?: ArchivoSubido | null, origen: string | null = null): Promise<DocumentoVista> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:leer');
    const datos = objeto(cuerpo);
    const detalles: DetalleCampo[] = [];

    const categoria = texto(datos.categoria);
    const filaCategoria = categoria
      ? (await this.db.query<{ negocio: boolean; sensible: boolean; asistente_lee: boolean }>(`SELECT negocio, sensible, asistente_lee FROM documental_categorias WHERE codigo = $1`, [categoria])).rows[0]
      : undefined;
    if (!filaCategoria) detalles.push({ campo: 'categoria', mensaje: 'Elige una categoría del catálogo.' });
    const titulo = texto(datos.titulo) ?? '';
    if (titulo.length < 3 || titulo.length > LARGO_TITULO_DOCUMENTO) detalles.push({ campo: 'titulo', mensaje: `Entre 3 y ${LARGO_TITULO_DOCUMENTO} caracteres.` });
    const descripcion = texto(datos.descripcion);
    if (descripcion && descripcion.length > LARGO_DESCRIPCION_DOCUMENTO) detalles.push({ campo: 'descripcion', mensaje: `Como mucho ${LARGO_DESCRIPCION_DOCUMENTO} caracteres.` });
    const fechaExpedicion = texto(datos.fechaExpedicion);
    if (fechaExpedicion !== null && !esFecha(fechaExpedicion)) detalles.push({ campo: 'fechaExpedicion', mensaje: 'Fecha AAAA-MM-DD.' });
    const fechaVencimiento = texto(datos.fechaVencimiento);
    if (fechaVencimiento !== null && !esFecha(fechaVencimiento)) detalles.push({ campo: 'fechaVencimiento', mensaje: 'Fecha AAAA-MM-DD.' });
    if (esFecha(fechaExpedicion) && esFecha(fechaVencimiento) && fechaVencimiento < fechaExpedicion) {
      detalles.push({ campo: 'fechaVencimiento', mensaje: 'No puede ser anterior a la expedición.' });
    }
    const referencia = texto(datos.referenciaExterna);
    if (referencia && referencia.length > LARGO_REFERENCIA_EXTERNA) detalles.push({ campo: 'referenciaExterna', mensaje: `Como mucho ${LARGO_REFERENCIA_EXTERNA} caracteres.` });
    const origenDocumento = referencia && filaCategoria?.negocio ? 'documenti' : 'repositorio_propio';

    // Categoría negocio: solo referencia.
    if (filaCategoria?.negocio) {
      if (archivo) detalles.push({ campo: 'archivo', mensaje: 'Esta categoría es negocio: solo se registra la referencia en Documenti, nunca el archivo.' });
      if (!referencia) detalles.push({ campo: 'referenciaExterna', mensaje: 'Indica el id o la ubicación en Documenti.' });
    } else if (!archivo) {
      detalles.push({ campo: 'archivo', mensaje: 'Adjunta el archivo (PDF, Word .docx, JPG, PNG o TXT).' });
    }

    let tipoReal: TipoArchivoDocumento | null = null;
    if (archivo && !filaCategoria?.negocio) {
      tipoReal = tipoArchivoReal(archivo.buffer);
      if (archivo.size < 1 || archivo.buffer.length < 1 || archivo.buffer.length > TAMANO_MAXIMO_DOCUMENTO) {
        detalles.push({ campo: 'archivo', mensaje: 'El archivo debe pesar entre 1 byte y 10 MB.' });
      } else if (!tipoReal) {
        detalles.push({ campo: 'archivo', mensaje: 'Solo PDF, Word (.docx), JPG, PNG o TXT.' });
      } else if (archivo.mimetype && archivo.mimetype !== 'application/octet-stream' && archivo.mimetype !== tipoReal) {
        detalles.push({ campo: 'archivo', mensaje: 'El contenido del archivo no corresponde a su tipo.' });
      }
    }

    const personas = this.personasPedidas(datos.personas, detalles);
    const pideVencimiento = datos.vencimiento !== undefined && datos.vencimiento !== null && datos.vencimiento !== '';
    if (detalles.length > 0) throw new ErrorValidacion('Revisa el documento.', detalles);

    const visibles = await categoriasVisibles(this.db, contexto, cuentaId);
    if (!visibles.has(categoria!)) {
      await registrarAcceso(this.db, contexto, cuentaId, { accion: 'denegado', categoria, sensible: filaCategoria!.sensible, origen });
      throw new ErrorProhibido('Tu rol no tiene acceso a esa categoría de documentos.');
    }

    const contenido = archivo && tipoReal ? archivo.buffer : null;
    const sha256 = contenido ? createHash('sha256').update(contenido).digest('hex') : null;
    if (sha256) {
      const repetido = (await this.db.query<{ titulo: string; categoria: string }>(
        `SELECT d.titulo, d.categoria FROM documental_archivos a JOIN documental_documentos d ON d.id = a.documento_id
          WHERE a.cuenta_id = $1 AND a.sha256 = $2`,
        [cuentaId, sha256],
      )).rows[0];
      if (repetido) {
        throw new ErrorConflicto(
          visibles.has(repetido.categoria)
            ? `Ese archivo ya está cargado como «${repetido.titulo}».`
            : 'Ese archivo ya está cargado en una categoría a la que tu rol no tiene acceso.',
        );
      }
    }

    let vencimiento: VencimientoValidado | null = null;
    if (pideVencimiento) {
      vencimiento = await validarVencimiento(this.db, cuentaId, datos.vencimiento, {
        titulo,
        categoria: categoria!,
        fechaLimite: fechaVencimiento,
      });
    }
    const clientes = personas.filter((p): p is { tipo: 'cliente'; clienteId: string } => 'clienteId' in p);
    if (clientes.length > 0) {
      const existen = await this.db.query<{ id: string }>(`SELECT id FROM clientes WHERE id = ANY($1::uuid[]) AND cuenta_id = $2`, [
        clientes.map(p => p.clienteId),
        cuentaId,
      ]);
      if (existen.rows.length !== new Set(clientes.map(p => p.clienteId)).size) throw new ErrorNoEncontrado('No encontramos esa ficha de cliente.');
    }

    const documentoId = randomUUID();
    // El texto de un .txt entra al índice al subirlo; el de un PDF o un Word lo lee después el worker (la subida solo
    // lo deja en la cola, `pendiente`). En categorías sensibles (nómina, contratos) solo se buscan los metadatos, para
    // no dejar su contenido en claro junto al archivo cifrado, salvo que Dirección haya encendido que se lean (182).
    const reservado = filaCategoria!.sensible && !filaCategoria!.asistente_lee;
    const textoIndexable =
      contenido && tipoReal === 'text/plain' && !reservado ? limpiarTextoLeido(new TextDecoder('utf-8').decode(contenido)) : null;
    const conTexto = contenido !== null && tipoReal !== null && (tipoReal === 'text/plain' || TIPOS_ARCHIVO_CON_LECTURA.includes(tipoReal));
    const lecturaTexto: EstadoLecturaTexto | null = !conTexto
      ? null
      : reservado ? 'reservado' : tipoReal === 'text/plain' ? 'leido' : 'pendiente';
    await this.db.transaccion(async cliente => {
      await cliente.query(
        `INSERT INTO documental_documentos
           (id, cuenta_id, categoria, titulo, descripcion, fecha_expedicion, fecha_vencimiento, origen, referencia_externa, texto,
            texto_estado, texto_leido_en, creado_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,CASE WHEN $12::boolean THEN now() END,$13)`,
        [
          documentoId, cuentaId, categoria, titulo, descripcion, fechaExpedicion, fechaVencimiento, origenDocumento, referencia, textoIndexable,
          lecturaTexto, lecturaTexto === 'leido' || lecturaTexto === 'reservado', contexto.actor.id,
        ],
      );
      if (contenido && tipoReal) {
        await cliente.query(
          `INSERT INTO documental_archivos (documento_id, cuenta_id, nombre_archivo, tipo_mime, tamano_bytes, sha256, contenido)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [documentoId, cuentaId, nombreArchivoSeguro(archivo!.originalname), tipoReal, contenido.length, sha256, cifrarArchivo(this.configuracion.cifradoClave, documentoId, contenido)],
        );
      }
      for (const persona of personas) {
        const personaId = await this.personaId(cliente, cuentaId, contexto.actor.id, persona);
        await cliente.query(
          `INSERT INTO documental_documento_personas (documento_id, persona_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
          [documentoId, personaId],
        );
      }
      if (vencimiento) await insertarVencimiento(cliente, cuentaId, contexto.actor.id, { ...vencimiento, documentoId });
    });
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'documental_documento_cargado',
      recurso: 'documental_documento',
      recursoId: documentoId,
      despues: {
        categoria,
        negocio: filaCategoria!.negocio,
        tipoArchivo: tipoReal,
        tamanoBytes: contenido?.length ?? null,
        lecturaTexto,
        personas: personas.length,
        conVencimiento: vencimiento !== null,
      },
      solicitudId: contexto.solicitudId,
    });
    const fila = (await this.db.query<FilaDocumento>(`${SQL_DOCUMENTO} WHERE d.id = $1`, [documentoId])).rows[0]!;
    return (await vistasDocumentos(this.db, [fila], diaBogota(new Date())))[0]!;
  }

  async matriz(contexto: Contexto): Promise<MatrizDocumental> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:administrar');
    const roles = await this.db.query<{ codigo: string; nombre: string }>(
      `SELECT codigo, nombre FROM roles WHERE codigo = ANY($1::text[]) ORDER BY nombre`,
      [[...ROLES_CONFIGURABLES]],
    );
    const asignaciones = await this.db.query<{ rol: string; categoria: string }>(
      `SELECT r.codigo AS rol, rc.categoria FROM documental_rol_categorias rc JOIN roles r ON r.id = rc.rol_id
        WHERE rc.cuenta_id = $1 AND r.codigo = ANY($2::text[]) ORDER BY r.codigo, rc.categoria`,
      [cuentaId, [...ROLES_CONFIGURABLES]],
    );
    return { roles: roles.rows, categorias: await categorias(this.db), asignaciones: asignaciones.rows };
  }

  /** Sustituye la matriz rol ↔ categoría de la cuenta. Queda en auditoría con el antes y el después. */
  async fijarMatriz(contexto: Contexto, cuerpo: unknown): Promise<MatrizDocumental> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:administrar');
    const pedidas = lista(objeto(cuerpo).asignaciones);
    const codigosCategoria = new Set((await categorias(this.db)).map(c => c.codigo));
    const pares = new Map<string, { rol: string; categoria: string }>();
    const detalles: DetalleCampo[] = [];
    for (const item of pedidas) {
      const par = objeto(item);
      const rol = typeof par.rol === 'string' ? par.rol : '';
      const categoria = typeof par.categoria === 'string' ? par.categoria : '';
      if (!(ROLES_CONFIGURABLES as readonly string[]).includes(rol)) {
        detalles.push({ campo: 'asignaciones', mensaje: `Rol no configurable: ${rol || '(vacío)'}. ADMIN y AUDITORÍA ven todo por regla.` });
      } else if (!codigosCategoria.has(categoria)) {
        detalles.push({ campo: 'asignaciones', mensaje: `Categoría desconocida: ${categoria || '(vacía)'}.` });
      } else {
        pares.set(`${rol}|${categoria}`, { rol, categoria });
      }
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa la matriz.', detalles.slice(0, 10));
    const antes = await this.matriz(contexto);
    await this.db.transaccion(async cliente => {
      await cliente.query(
        `DELETE FROM documental_rol_categorias rc USING roles r WHERE rc.rol_id = r.id AND rc.cuenta_id = $1 AND r.codigo = ANY($2::text[])`,
        [cuentaId, [...ROLES_CONFIGURABLES]],
      );
      for (const { rol, categoria } of pares.values()) {
        await cliente.query(
          `INSERT INTO documental_rol_categorias (cuenta_id, rol_id, categoria, asignado_por)
           SELECT $1, r.id, $3, $4 FROM roles r WHERE r.codigo = $2`,
          [cuentaId, rol, categoria, contexto.actor.id],
        );
      }
    });
    const despues = await this.matriz(contexto);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'documental_matriz_cambiada',
      recurso: 'documental_matriz',
      recursoId: null,
      antes: { asignaciones: antes.asignaciones },
      despues: { asignaciones: despues.asignaciones },
      solicitudId: contexto.solicitudId,
    });
    return despues;
  }

  /** El log de accesos por rango de fechas del negocio. Por defecto, los últimos 30 días. */
  async accesos(contexto: Contexto, consulta: Record<string, unknown> = {}): Promise<{ items: AccesoDocumentalVista[] }> {
    const cuentaId = exigirCuenta(contexto);
    return { items: await this.filasAccesos(cuentaId, consulta, MAXIMO_ACCESOS) };
  }

  /** Exportación CSV o JSON del log. La exportación también queda en auditoría. */
  async exportarAccesos(contexto: Contexto, consulta: Record<string, unknown> = {}): Promise<{ formato: 'csv' | 'json'; contenido: string }> {
    const cuentaId = exigirCuenta(contexto);
    const formato = consulta.formato === 'json' ? 'json' : consulta.formato === 'csv' || consulta.formato === undefined ? 'csv' : null;
    if (!formato) throw new ErrorValidacion('Formato inválido.', [{ campo: 'formato', mensaje: 'csv o json.' }]);
    const items = await this.filasAccesos(cuentaId, consulta, MAXIMO_EXPORTACION);
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'documental_accesos_exportados',
      recurso: 'documental_accesos',
      recursoId: null,
      despues: { formato, filas: items.length, desde: consulta.desde ?? null, hasta: consulta.hasta ?? null },
      solicitudId: contexto.solicitudId,
    });
    if (formato === 'json') return { formato, contenido: JSON.stringify(items, null, 2) };
    const cabecera = ['ocurrido_en', 'usuario', 'accion', 'documento_id', 'categoria', 'sensible', 'consulta', 'resultados', 'origen'];
    const lineas = items.map(i =>
      [i.ocurridoEn, i.usuarioNombre, i.accion, i.documentoId, i.categoria, i.sensible ? 'si' : 'no', i.consulta, i.resultados, i.origen]
        .map(celdaCsv)
        .join(','),
    );
    return { formato, contenido: `﻿${[cabecera.join(','), ...lineas].join('\r\n')}\r\n` };
  }

  // ------------------------------------------------------------------

  /**
   * El documento, si existe en la cuenta y su categoría es visible (el ámbito «propios» de Documentos). Si no es
   * visible: «denegado» en el log y 404, como si no existiera (no se confirma que existe).
   */
  private async permitido(contexto: Contexto, cuentaId: string, id: string, origen: string | null): Promise<FilaDocumento> {
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado();
    const fila = (await this.db.query<FilaDocumento>(`${SQL_DOCUMENTO} WHERE d.id = $1 AND d.cuenta_id = $2`, [id, cuentaId])).rows[0];
    if (!fila) throw new ErrorNoEncontrado();
    if (!(await categoriasVisibles(this.db, contexto, cuentaId)).has(fila.categoria)) {
      await registrarAcceso(this.db, contexto, cuentaId, { accion: 'denegado', documentoId: id, categoria: fila.categoria, sensible: fila.sensible, origen });
      throw new ErrorNoEncontrado();
    }
    return fila;
  }

  private personasPedidas(valor: unknown, detalles: DetalleCampo[]): PersonaPedida[] {
    const pedidas = lista(valor);
    if (pedidas.length > MAXIMO_PERSONAS) {
      detalles.push({ campo: 'personas', mensaje: `Como mucho ${MAXIMO_PERSONAS} personas por documento.` });
      return [];
    }
    const salida: PersonaPedida[] = [];
    for (const item of pedidas) {
      const p = objeto(item);
      if (typeof p.personaId === 'string') {
        if (ES_UUID.test(p.personaId)) salida.push({ personaId: p.personaId });
        else detalles.push({ campo: 'personas', mensaje: 'Identificador de persona inválido.' });
        continue;
      }
      const tipo = p.tipo;
      if (!(TIPOS_PERSONA_DOCUMENTO as readonly unknown[]).includes(tipo)) {
        detalles.push({ campo: 'personas', mensaje: 'Tipo de persona: empleado, cliente, proveedor o institución.' });
        continue;
      }
      if (tipo === 'cliente') {
        if (typeof p.clienteId === 'string' && ES_UUID.test(p.clienteId)) salida.push({ tipo: 'cliente', clienteId: p.clienteId });
        else detalles.push({ campo: 'personas', mensaje: 'El cliente se asocia por su ficha del CRM (clienteId), nunca por su nombre.' });
        continue;
      }
      const nombre = typeof p.nombre === 'string' ? p.nombre.trim() : '';
      if (nombre.length < 2 || nombre.length > 160) {
        detalles.push({ campo: 'personas', mensaje: 'Nombre de la persona: entre 2 y 160 caracteres.' });
        continue;
      }
      const usuarioId = typeof p.usuarioId === 'string' && ES_UUID.test(p.usuarioId) ? p.usuarioId : null;
      salida.push({ tipo: tipo as Exclude<TipoPersonaDocumento, 'cliente'>, nombre, usuarioId });
    }
    return salida;
  }

  /** La persona existente o una nueva (por ficha de cliente, o por tipo y nombre sin tildes ni mayúsculas). */
  private async personaId(
    cliente: { query: (texto: string, params?: unknown[]) => Promise<{ rows: any[] }> },
    cuentaId: string,
    actorId: string,
    persona: PersonaPedida,
  ): Promise<string> {
    if ('personaId' in persona) {
      const existe = (await cliente.query(`SELECT id FROM documental_personas WHERE id = $1 AND cuenta_id = $2`, [persona.personaId, cuentaId])).rows[0];
      if (!existe) throw new ErrorNoEncontrado('No encontramos esa persona.');
      return persona.personaId;
    }
    if (persona.tipo === 'cliente') {
      await cliente.query(
        `INSERT INTO documental_personas (id, cuenta_id, tipo, cliente_id, creado_por) VALUES ($1,$2,'cliente',$3,$4)
         ON CONFLICT (cuenta_id, cliente_id) WHERE cliente_id IS NOT NULL DO NOTHING`,
        [randomUUID(), cuentaId, persona.clienteId, actorId],
      );
      return (await cliente.query(`SELECT id FROM documental_personas WHERE cuenta_id = $1 AND cliente_id = $2`, [cuentaId, persona.clienteId])).rows[0].id;
    }
    // El usuario ligado, si viene, es del equipo de esta cuenta o de la
    // plataforma (sin cuenta); nunca de otra institución.
    if (persona.usuarioId) {
      const usuario = (
        await cliente.query(`SELECT id FROM usuarios WHERE id = $1 AND (cuenta_id = $2 OR cuenta_id IS NULL)`, [
          persona.usuarioId,
          cuentaId,
        ])
      ).rows[0];
      if (!usuario) throw new ErrorNoEncontrado('No encontramos ese usuario.');
    }
    await cliente.query(
      `INSERT INTO documental_personas (id, cuenta_id, tipo, nombre, usuario_id, creado_por) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (cuenta_id, tipo, documental_normalizar(nombre)) WHERE nombre IS NOT NULL DO NOTHING`,
      [randomUUID(), cuentaId, persona.tipo, persona.nombre, persona.usuarioId, actorId],
    );
    return (await cliente.query(
      `SELECT id FROM documental_personas WHERE cuenta_id = $1 AND tipo = $2 AND documental_normalizar(nombre) = documental_normalizar($3)`,
      [cuentaId, persona.tipo, persona.nombre],
    )).rows[0].id;
  }

  private async filasAccesos(cuentaId: string, consulta: Record<string, unknown>, limite: number): Promise<AccesoDocumentalVista[]> {
    const hoy = diaBogota(new Date());
    const hasta = consulta.hasta === undefined || consulta.hasta === '' ? hoy : consulta.hasta;
    const desde =
      consulta.desde === undefined || consulta.desde === ''
        ? new Date(Date.parse(`${hoy}T00:00:00Z`) - 30 * 86_400_000).toISOString().slice(0, 10)
        : consulta.desde;
    const detalles: DetalleCampo[] = [];
    if (!esFecha(desde)) detalles.push({ campo: 'desde', mensaje: 'Fecha AAAA-MM-DD.' });
    if (!esFecha(hasta)) detalles.push({ campo: 'hasta', mensaje: 'Fecha AAAA-MM-DD.' });
    if (detalles.length === 0 && (desde as string) > (hasta as string)) detalles.push({ campo: 'desde', mensaje: 'No puede ser posterior a «hasta».' });
    if (detalles.length > 0) throw new ErrorValidacion('Rango inválido.', detalles);
    const filas = await this.db.query<{
      id: string; usuario_nombre: string; accion: AccesoDocumentalVista['accion']; documento_id: string | null; categoria: string | null;
      sensible: boolean; consulta: string | null; resultados: number | null; origen: string | null; ocurrido_en: Date | string;
    }>(
      `SELECT id, usuario_nombre, accion, documento_id, categoria, sensible, consulta, resultados, origen, ocurrido_en
         FROM documental_accesos
        WHERE cuenta_id = $1
          AND ocurrido_en >= ($2::date::timestamp AT TIME ZONE '${ZONA_HORARIA}')
          AND ocurrido_en < (($3::date + 1)::timestamp AT TIME ZONE '${ZONA_HORARIA}')
        ORDER BY ocurrido_en DESC, id LIMIT $4`,
      [cuentaId, desde, hasta, limite],
    );
    return filas.rows.map(f => ({
      id: f.id,
      usuarioNombre: f.usuario_nombre,
      accion: f.accion,
      documentoId: f.documento_id,
      categoria: f.categoria,
      sensible: f.sensible,
      consulta: f.consulta,
      resultados: f.resultados === null ? null : Number(f.resultados),
      origen: f.origen,
      ocurridoEn: new Date(f.ocurrido_en).toISOString(),
    }));
  }
}
