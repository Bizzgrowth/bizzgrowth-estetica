import { Component, OnInit, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule } from '@angular/material/dialog';
import type { HistorialPrecioVista, PrecioServicioVista } from '@bizzgrowth-crm/contratos';
import { describirLimites } from '@bizzgrowth-crm/contratos';
import { fechaNegocio, horaNegocio, pesos } from '../../../../core/shared/utilidades/formato';
import { PreciosService } from '../../../../core/shared/services/precios.service';

const NOMBRE_CAMPO: Record<string, string> = {
  tipo: 'Tipo',
  cantidadDesde: 'Desde',
  cantidadHasta: 'Hasta',
  zona: 'Zona',
  unidad: 'Unidad',
  valorCop: 'Valor',
  formaValor: 'Forma del valor',
  vigenteDesde: 'Vigente desde',
  vigenteHasta: 'Vigente hasta',
  nota: 'Nota',
};

const ORIGEN: Record<string, string> = { panel: 'panel', csv: 'archivo importado', sql: 'carga inicial' };

/** Lo que cambió entre dos versiones, campo por campo, con el valor en pesos. */
export function cambios(antes: Record<string, unknown> | null, despues: Record<string, unknown>): string[] {
  if (!antes) return [];
  const mostrar = (campo: string, valor: unknown): string => {
    if (valor === null || valor === undefined || valor === '') return '—';
    if (campo === 'valorCop' && typeof valor === 'number') return pesos(valor);
    return typeof valor === 'string' || typeof valor === 'number' ? String(valor) : JSON.stringify(valor);
  };
  return Object.keys(NOMBRE_CAMPO)
    .filter(campo => JSON.stringify(antes[campo] ?? null) !== JSON.stringify(despues[campo] ?? null))
    .map(campo => `${NOMBRE_CAMPO[campo]}: ${mostrar(campo, antes[campo])} → ${mostrar(campo, despues[campo])}`);
}

/** Historial de un precio por cantidad o zona: cada versión con quién, cuándo, por dónde y por qué. */
@Component({
  selector: 'app-historial-precio',
  standalone: true,
  imports: [MatButtonModule, MatDialogModule],
  template: `
    <h2 mat-dialog-title class="titulo">Historial del precio</h2>
    <mat-dialog-content>
      <p class="contexto">{{ precio.servicioNombre }} · {{ limites }}</p>
      @if (cargando()) {
        <p class="nota">Cargando…</p>
      } @else if (fallo()) {
        <p class="error">No pudimos cargar el historial.</p>
      } @else {
        <ol class="versiones">
          @for (h of items(); track h.version) {
            <li class="version" [attr.data-prueba]="'version-' + h.version">
              <p class="version__cabecera">
                <strong>Versión {{ h.version }}</strong> · {{ h.operacion === 'creado' ? 'Creado' : 'Editado' }} por {{ h.hechoPor ?? 'el sistema' }} ·
                {{ cuando(h.hechoEn) }} · desde {{ origen(h.origen) }}
              </p>
              @if (h.motivo) {
                <p class="nota">Motivo: {{ h.motivo }}</p>
              }
              @if (h.operacion === 'creado') {
                <p class="nota crm-cifra">Valor: {{ valorInicial(h) }}</p>
              }
              @for (c of diferencias(h); track c) {
                <p class="cambio crm-cifra" data-prueba="cambio">{{ c }}</p>
              }
            </li>
          }
        </ol>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button matButton type="button" mat-dialog-close>Cerrar</button>
    </mat-dialog-actions>
  `,
  styles: `
    .titulo { margin: 0; font-size: 1.125rem; font-weight: 700; color: var(--crm-texto); }
    .contexto { margin: 0 0 var(--crm-e3); font-weight: 600; color: var(--crm-texto); }
    .versiones { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--crm-e3); }
    .version { padding: var(--crm-e3); border: 1px solid var(--crm-borde-suave); border-radius: var(--crm-radio-m); }
    .version__cabecera { margin: 0 0 var(--crm-e1); font-size: 0.8125rem; color: var(--crm-texto); }
    .nota, .cambio { margin: 0; font-size: 0.8125rem; color: var(--crm-texto-suave); }
    .error { color: var(--crm-error); }
  `,
})
export class HistorialPrecioComponent implements OnInit {
  private servicio = inject(PreciosService);
  readonly precio = inject<PrecioServicioVista>(MAT_DIALOG_DATA);
  readonly limites = describirLimites(this.precio);
  readonly items = signal<HistorialPrecioVista[]>([]);
  readonly cargando = signal(true);
  readonly fallo = signal(false);

  ngOnInit(): void {
    this.servicio.historial(this.precio.id).subscribe({
      next: respuesta => {
        this.items.set(respuesta.items);
        this.cargando.set(false);
      },
      error: () => {
        this.cargando.set(false);
        this.fallo.set(true);
      },
    });
  }

  diferencias(h: HistorialPrecioVista): string[] {
    return cambios(h.antes, h.despues);
  }

  valorInicial(h: HistorialPrecioVista): string {
    return typeof h.despues.valorCop === 'number' ? pesos(h.despues.valorCop) : '—';
  }

  cuando(iso: string): string {
    return `${fechaNegocio(iso)} ${horaNegocio(iso)}`;
  }

  origen(origen: string): string {
    return ORIGEN[origen] ?? origen;
  }
}
