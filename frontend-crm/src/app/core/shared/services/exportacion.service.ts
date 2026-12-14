import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiService } from './api.service';

/**
 * Exportar información: `GET /api/exportar/:entidad`, que devuelve
 * el CSV y deja la exportación en la auditoría. Las formas son las de
 * `backend/src/modulos/ajustes/casos-exportacion.ts`.
 */

export const ENTIDADES_EXPORTABLES = ['clientes', 'leads', 'citas'] as const;
export type EntidadExportable = (typeof ENTIDADES_EXPORTABLES)[number];

export interface ArchivoExportado {
  entidad: EntidadExportable;
  nombre: string;
  /** El CSV tal cual (UTF-8 con BOM). */
  contenido: string;
  filas: number;
  avisos: string[];
}

export interface FiltrosExportacion {
  /** AAAA-MM-DD; sin fecha, sin límite. */
  desde?: string;
  hasta?: string;
}

@Injectable({ providedIn: 'root' })
export class ExportacionService {
  private api = inject(ApiService);

  exportar(entidad: EntidadExportable, filtros: FiltrosExportacion): Observable<ArchivoExportado> {
    return this.api.get<ArchivoExportado>(`exportar/${entidad}`, { ...filtros });
  }
}
