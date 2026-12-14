import { Inject, Injectable } from '@nestjs/common';
import { type CategoriaLecturaAsistente, type LecturaAsistenteVista } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
import { exigirPermiso } from './acceso-documental';

type Consultable = Pick<BaseDatos, 'query'>;

/** Solo Dirección (el dueño de la plataforma) decide si se lee el contenido de una categoría sensible. */
export function esDireccion(contexto: Contexto): boolean {
  return contexto.actor.rol === 'owner';
}

interface FilaCategoria {
  codigo: string;
  nombre: string;
  negocio: boolean;
  sensible: boolean;
  asistente_lee: boolean;
  cambiado_por: string | null;
  asistente_lee_en: Date | string | null;
}

/**
 * «Lo que lee el asistente» en Configuración documental (182): si el CRM lee el texto de los archivos de una categoría
 * sensible (contratos, nómina) para la búsqueda y el asistente de documentos. Por defecto no: solo sus datos (título,
 * fechas, categoría). Lo ve quien configura los documentos; lo cambia solo Dirección.
 *
 * Encender pone en la cola de lectura los archivos de esa categoría que estaban reservados (el worker los lee como los
 * demás). Apagar borra el texto leído de esos archivos y los deja otra vez reservados: su contenido deja de estar en la
 * búsqueda y en lo que recibe el asistente. Cada cambio queda en la auditoría con cuántos documentos tocó.
 */
@Injectable()
export class CasosLecturaAsistente {
  constructor(
    @Inject(BaseDatos) private readonly db: Consultable,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  async vista(contexto: Contexto): Promise<LecturaAsistenteVista> {
    await exigirPermiso(this.db, contexto, 'documento:administrar');
    const filas = await this.db.query<FilaCategoria>(
      `SELECT c.codigo, c.nombre, c.negocio, c.sensible, c.asistente_lee, u.nombre_completo AS cambiado_por, c.asistente_lee_en
         FROM documental_categorias c LEFT JOIN usuarios u ON u.id = c.asistente_lee_por
        ORDER BY c.orden, c.nombre`,
    );
    return { categorias: filas.rows.map(vistaCategoria), puedeCambiar: esDireccion(contexto) };
  }

  async cambiar(contexto: Contexto, codigo: string, cuerpo: unknown): Promise<LecturaAsistenteVista> {
    const cuentaId = exigirCuenta(contexto);
    await exigirPermiso(this.db, contexto, 'documento:administrar');
    // Primero si existe: a una categoría que no existe no le corresponde un «solo Dirección».
    const fila = (await this.db.query<FilaCategoria>(`SELECT codigo, nombre, negocio, sensible, asistente_lee FROM documental_categorias WHERE codigo = $1`, [codigo])).rows[0];
    if (!fila) throw new ErrorNoEncontrado('No existe esa categoría de documentos. Vuelve a cargar la página.');
    if (!esDireccion(contexto)) throw new ErrorProhibido('Solo Dirección puede cambiar lo que lee el asistente en una categoría sensible.');
    const lee = typeof cuerpo === 'object' && cuerpo !== null ? (cuerpo as Record<string, unknown>)['lee'] : undefined;
    if (typeof lee !== 'boolean') throw new ErrorValidacion('Revisa el cambio.', [{ campo: 'lee', mensaje: 'Sí o no.' }]);
    if (fila.negocio || !fila.sensible) {
      throw new ErrorValidacion('Esta categoría no se cambia.', [{ campo: 'lee', mensaje: fila.negocio ? 'Las categorías negocios nunca se leen.' : 'Esta categoría ya se lee.' }]);
    }
    if (fila.asistente_lee === lee) return this.vista(contexto);

    await this.db.query(
      `UPDATE documental_categorias SET asistente_lee = $2, asistente_lee_por = $3, asistente_lee_en = now() WHERE codigo = $1`,
      [codigo, lee, contexto.actor.id],
    );
    // Encender: lo reservado con archivo entra a la cola. Apagar: se borra lo leído (o en cola) y vuelve a reservado.
    const documentos = lee
      ? await this.db.query(
          `UPDATE documental_documentos d
              SET texto_estado = 'pendiente', texto_intentos = 0, texto_detalle = NULL, texto_tomado_en = NULL
             FROM documental_archivos a
            WHERE a.documento_id = d.id AND d.categoria = $1 AND d.texto_estado = 'reservado'`,
          [codigo],
        )
      : await this.db.query(
          `UPDATE documental_documentos
              SET texto = NULL, texto_estado = 'reservado', texto_paginas = NULL, texto_detalle = NULL, texto_tomado_en = NULL,
                  texto_leido_en = now()
            WHERE categoria = $1 AND texto_estado IS NOT NULL AND texto_estado <> 'reservado'`,
          [codigo],
        );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'documental_lectura_asistente_cambiada',
      recurso: 'documental_categoria',
      recursoId: null,
      antes: { categoria: codigo, lee: fila.asistente_lee },
      despues: { categoria: codigo, lee, documentos: documentos.rowCount ?? 0 },
      solicitudId: contexto.solicitudId,
    });
    return this.vista(contexto);
  }
}

function vistaCategoria(f: FilaCategoria): CategoriaLecturaAsistente {
  const fija = f.negocio ? 'no' : f.sensible ? null : 'si';
  return {
    codigo: f.codigo,
    nombre: f.nombre,
    fija,
    lee: fija === 'si' || (fija === null && f.asistente_lee === true),
    cambiadoPor: fija === null ? f.cambiado_por ?? null : null,
    cambiadoEn: fija === null && f.asistente_lee_en ? new Date(f.asistente_lee_en).toISOString() : null,
  };
}
