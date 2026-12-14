import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';
import type {
  CandidatoYaGestionado,
  EstadoYaGestionado,
  ExportacionYaGestionado,
  MarcaYaGestionado,
  MarcarYaGestionadoEntrada,
  OrigenYaGestionado,
  TipoPersonaYaGestionado,
  VistaYaGestionado,
} from '@bizzgrowth-crm/contratos';
import { ApiService } from '../../../core/shared/services/api.service';

/** Filtros de la lista; vacío = todos. */
export interface FiltrosYaGestionado {
  estado?: EstadoYaGestionado | '';
  origen?: OrigenYaGestionado | '';
  tipo?: TipoPersonaYaGestionado | '';
  cursor?: string | null;
}

/** Cuántas por página: el máximo que admite el servidor (`limiteDe`). */
export const POR_PAGINA = 50;

/** `/api/exclusiones/ya-gestionado`. */
@Injectable({ providedIn: 'root' })
export class YaGestionadosService {
  private api = inject(ApiService);

  listar(filtros: FiltrosYaGestionado = {}): Observable<VistaYaGestionado> {
    return this.api.get<VistaYaGestionado>('exclusiones/ya-gestionado', {
      estado: filtros.estado,
      origen: filtros.origen,
      tipo: filtros.tipo,
      cursor: filtros.cursor,
      limite: POR_PAGINA,
    });
  }

  candidatos(telefono: string): Observable<{ items: CandidatoYaGestionado[] }> {
    return this.api.get<{ items: CandidatoYaGestionado[] }>('exclusiones/ya-gestionado/candidatos', { telefono });
  }

  marcar(entrada: MarcarYaGestionadoEntrada): Observable<MarcaYaGestionado> {
    return this.api.post<MarcaYaGestionado>('exclusiones/ya-gestionado/marcar', entrada);
  }

  revertir(id: string, justificacion: string): Observable<MarcaYaGestionado> {
    return this.api.post<MarcaYaGestionado>(`exclusiones/ya-gestionado/${encodeURIComponent(id)}/revertir`, { justificacion });
  }

  exportar(): Observable<ExportacionYaGestionado> {
    return this.api.post<ExportacionYaGestionado>('exclusiones/ya-gestionado/exportar');
  }
}
