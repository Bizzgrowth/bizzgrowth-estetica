import { Component, OnInit, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import type { AsesoraLeadVista } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { LeadsService } from '../../../core/shared/services/leads.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

export interface DatosAsignarLead {
  lead: { id: string; nombre: string; asignadoA: { id: string; nombre: string } | null };
  /** El lead tiene conversación de WhatsApp: la asesora se asigna en Chatwoot. */
  conConversacion: boolean;
}

/** Lo que devuelve al cerrarse: la asesora nueva (o `null`), o `undefined` si no cambió nada. */
export type ResultadoAsignarLead = { asignadoA: { id: string; nombre: string } | null } | undefined;

/**
 * Asignar o reasignar la asesora de un lead (punto 7), desde la ficha y desde la lista. Una sola fuente: si el
 * lead tiene conversación, la asignación se hace en Chatwoot (y para eso la persona necesita su usuario de Chatwoot
 * vinculado); si no, queda en el CRM. La regla la aplica el servidor; aquí solo se avisa.
 */
@Component({
  selector: 'app-asignar-lead',
  standalone: true,
  imports: [SELECTOR_CRM, MatDialogModule, MatButtonModule, IconoComponent],
  template: `
    <h2 mat-dialog-title>Asesora de {{ datos.lead.nombre }}</h2>
    <mat-dialog-content>
      @if (datos.conConversacion) {
        <p class="nota" data-prueba="nota-chatwoot">Tiene conversación de WhatsApp: se le asigna también en Chatwoot.</p>
      }
      @if (fallo(); as texto) {
        <p class="aviso" role="alert" data-prueba="fallo-asignar">
          <app-icono nombre="alerta" [tamanoIcono]="18" />
          <span>{{ texto }}</span>
        </p>
      }
      <div class="campo">
        <label class="campo__etiqueta" for="asignar-asesora">Asesora</label>
        <div class="campo__caja">
          <app-selector [valor]="elegida()" id="asignar-asesora" class="campo__control campo__control--select" data-prueba="asesora" (cambio)="elegida.set($event)">
            <app-opcion value="">Sin asignar</app-opcion>
            @for (a of asesoras(); track a.usuarioId) {
              <app-opcion [value]="a.usuarioId" [disabled]="datos.conConversacion && !a.enChatwoot">
                {{ a.nombre }}{{ datos.conConversacion && !a.enChatwoot ? ' (sin usuario de Chatwoot)' : '' }}
              </app-opcion>
            }
          </app-selector>
        </div>
        @if (datos.conConversacion && hayDeshabilitadas()) {
          <p class="campo__pista">Para elegir a alguien sin usuario de Chatwoot, vincúlalo en «Pipeline» → «Equipos».</p>
        }
      </div>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button matButton type="button" (click)="cerrar()">Cancelar</button>
      <button matButton="filled" type="button" data-accion="guardar-asesora" [disabled]="guardando()" (click)="guardar()">
        {{ guardando() ? 'Guardando…' : 'Guardar' }}
      </button>
    </mat-dialog-actions>
  `,
  styleUrl: './asignar-lead.component.scss',
})
export class AsignarLeadComponent implements OnInit {
  private leads = inject(LeadsService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<AsignarLeadComponent, ResultadoAsignarLead>);
  readonly datos = inject<DatosAsignarLead>(MAT_DIALOG_DATA);

  readonly asesoras = signal<AsesoraLeadVista[]>([]);
  readonly elegida = signal<string>(this.datos.lead.asignadoA?.id ?? '');
  readonly guardando = signal(false);
  readonly fallo = signal<string | null>(null);

  ngOnInit(): void {
    this.leads.asesoras().subscribe({
      next: lista => this.asesoras.set(lista),
      error: (error: unknown) => this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar las asesoras. Cierra y vuelve a abrir.'),
    });
  }

  hayDeshabilitadas(): boolean {
    return this.asesoras().some(a => !a.enChatwoot);
  }

  guardar(): void {
    const usuarioId = this.elegida() || null;
    if (usuarioId === (this.datos.lead.asignadoA?.id ?? null)) {
      this.referencia.close();
      return;
    }
    this.guardando.set(true);
    this.fallo.set(null);
    this.leads.asignar(this.datos.lead.id, usuarioId).subscribe({
      next: r => {
        this.guardando.set(false);
        this.notificador.exito(r.asignadoA ? `${this.datos.lead.nombre} quedó con ${r.asignadoA.nombre}.` : `${this.datos.lead.nombre} quedó sin asesora.`);
        this.referencia.close({ asignadoA: r.asignadoA });
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos asignar la asesora. Vuelve a intentarlo.');
      },
    });
  }

  cerrar(): void {
    this.referencia.close();
  }
}
