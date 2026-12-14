import { Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import type { Observable } from 'rxjs';
import type { LeadVista, PasoAClienteVista, ResultadoPasoACliente } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { LeadsService } from '../../../core/shared/services/leads.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { faltaAsignarme } from './asignarme-lead';
import { ETIQUETA_TIPO_DOCUMENTO } from '../../../core/shared/utilidades/formato';

export interface DatosPasarCliente {
  lead: Pick<LeadVista, 'id' | 'nombre'>;
  /**
   * quien confirma, si no es la ficha del lead («Posibles clientes» marca además la propuesta). Es la misma
   * lógica única del CRM; sin esto, `POST /leads/:id/pasar-a-cliente`.
   */
  pasar?: () => Observable<ResultadoPasoACliente>;
  /** sin «Completar y convertir» (desde Clientes no está a mano la ficha del lead); dice dónde completarlos. */
  sinCompletar?: boolean;
}

/**
 * Lo que devuelve el diálogo: el resultado del paso, `'convertir'` si faltan datos y se prefiere completar la ficha a
 * mano (el diálogo de «Convertir» de siempre), o nada si se canceló.
 */
export type ResultadoPasarCliente = ResultadoPasoACliente | 'convertir' | undefined;

/**
 * «Pasar a cliente» con los datos que ya tiene el lead, sin formulario.
 *
 * Primero pregunta qué pasaría (se crea, se une al cliente que ya existe por celular o documento, ya es cliente, o qué
 * falta) y lo muestra con los datos que se usarían (el documento, solo sus 4 últimas cifras) y el pipeline del que sale.
 * Confirmar lo hace. Si faltan datos, lo dice y ofrece el camino de siempre: «Completar y convertir».
 */
@Component({
  selector: 'app-pasar-cliente',
  standalone: true,
  imports: [MatDialogModule, MatButtonModule, MatProgressSpinnerModule, IconoComponent],
  template: `
    <h2 mat-dialog-title>Pasar a cliente</h2>

    <mat-dialog-content>
      <p class="persona"><strong>{{ datos.lead.nombre }}</strong></p>

      @if (cargando()) {
        <p class="estado" role="status"><mat-spinner diameter="20" /> <span>Revisando sus datos…</span></p>
      } @else if (errorCarga()) {
        <p class="aviso aviso--error" role="alert" data-prueba="error-plan">
          <app-icono nombre="alerta" [tamanoIcono]="18" />
          <span>{{ errorCarga() }}</span>
        </p>
      } @else if (faltaAsignar()) {
        <!-- El lead no está a cargo de quien lo pasa: se lo asigna aquí mismo, sin salir del diálogo. -->
        <p class="aviso aviso--error" role="alert" data-prueba="falta-asignar">
          <app-icono nombre="alerta" [tamanoIcono]="18" />
          <span>Este lead no está a tu cargo. Con «Asignármelo y pasar» quedas a cargo y pasa a cliente de una vez.</span>
        </p>
      } @else if (plan(); as p) {
        <p class="aviso" [class.aviso--error]="p.accion === 'faltan_datos'" data-prueba="mensaje-plan">
          <app-icono [nombre]="p.accion === 'faltan_datos' ? 'alerta' : 'clientes'" [tamanoIcono]="18" />
          <span>{{ p.mensaje }}</span>
        </p>

        @if (p.accion === 'crear' || p.accion === 'enlazar') {
          <dl class="datos" data-prueba="datos-plan">
            <div><dt>Nombres</dt><dd>{{ p.datos.nombres || '—' }}</dd></div>
            <div><dt>Apellidos</dt><dd>{{ apellidos(p) || '—' }}</dd></div>
            <div><dt>Documento</dt><dd>{{ documento(p) }}</dd></div>
          </dl>
          @if (p.accion === 'enlazar') {
            <p class="nota">Los datos del cliente no cambian: solo se completa lo que le falte.</p>
          }
          @if (p.saleDe) {
            <p class="nota" data-prueba="sale-de">
              Sale del Pipeline «{{ p.saleDe.pipeline }}» (etapa «{{ p.saleDe.etapa }}») y pasa a «Clientes».
            </p>
          }
        }
      }
    </mat-dialog-content>

    <mat-dialog-actions align="end">
      <button matButton type="button" (click)="cerrar()">Cancelar</button>
      @if (faltaAsignar()) {
        <button matButton="filled" type="button" data-accion="asignarme-pasar" [disabled]="pasando()" (click)="asignarmeYPasar()">
          @if (pasando()) {
            <mat-spinner diameter="18" />
          }
          <span>Asignármelo y pasar</span>
        </button>
      } @else if (plan()?.accion === 'faltan_datos' && datos.sinCompletar) {
        <span class="nota" data-prueba="donde-completar">Complétalos en su ficha de Leads o con «Llenar con IA» en Chatwoot.</span>
      } @else if (plan()?.accion === 'faltan_datos') {
        <button matButton="filled" type="button" data-accion="completar" (click)="completar()">Completar y convertir</button>
      } @else if (plan()?.accion === 'crear' || plan()?.accion === 'enlazar') {
        <button matButton="filled" type="button" data-accion="confirmar" [disabled]="pasando()" (click)="confirmar()">
          @if (pasando()) {
            <mat-spinner diameter="18" />
          }
          <span>Pasar a cliente</span>
        </button>
      }
    </mat-dialog-actions>
  `,
  styles: [
    `
      .persona {
        margin: 0 0 var(--crm-e3);
      }
      .estado,
      .aviso {
        display: flex;
        align-items: center;
        gap: var(--crm-e2);
        margin: 0 0 var(--crm-e3);
      }
      .aviso {
        padding: var(--crm-e3);
        background-color: var(--crm-acento-tenue);
        border: 1px solid var(--crm-acento-suave);
        border-radius: var(--crm-radio-m);
      }
      .aviso--error {
        background-color: var(--crm-aviso-error-fondo);
        border-color: var(--crm-aviso-error-borde);
      }
      .datos {
        display: grid;
        gap: var(--crm-e2);
        margin: 0 0 var(--crm-e3);
      }
      .datos div {
        display: grid;
        grid-template-columns: 9rem 1fr;
        gap: var(--crm-e2);
      }
      .datos dt {
        color: var(--crm-texto-suave);
      }
      .datos dd {
        margin: 0;
      }
      .nota {
        margin: 0 0 var(--crm-e2);
        font-size: 0.875rem;
        color: var(--crm-texto-suave);
      }
    `,
  ],
})
export class PasarClienteComponent {
  private leads = inject(LeadsService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<PasarClienteComponent, ResultadoPasarCliente>);
  readonly datos = inject<DatosPasarCliente>(MAT_DIALOG_DATA);

  readonly cargando = signal(true);
  readonly pasando = signal(false);
  readonly plan = signal<PasoAClienteVista | null>(null);
  readonly errorCarga = signal('');
  /** La API dijo que el lead no está a cargo de quien lo pasa: se ofrece «Asignármelo y pasar». */
  readonly faltaAsignar = signal(false);
  private sesion = inject(SesionService);

  constructor() {
    this.leads.pasoACliente(this.datos.lead.id).subscribe({
      next: plan => {
        this.plan.set(plan);
        this.cargando.set(false);
      },
      error: (error: unknown) => {
        // El error ya traducido por ApiService (`estado`, `mensaje`): el 403 trae el texto del servidor.
        const e = error as { estado?: number; mensaje?: string } | null;
        this.errorCarga.set(e?.estado === 403 ? (e.mensaje ?? 'Necesitas acceso a Clientes. Pídelo a administración.') : 'No pudimos revisar sus datos. Vuelve a intentarlo.');
        this.cargando.set(false);
      },
    });
  }

  apellidos(p: PasoAClienteVista): string {
    return [p.datos.primerApellido, p.datos.segundoApellido].filter(Boolean).join(' ');
  }

  documento(p: PasoAClienteVista): string {
    if (!p.datos.documento) return 'Sin documento';
    const tipo = p.datos.tipoDocumento ? (ETIQUETA_TIPO_DOCUMENTO[p.datos.tipoDocumento] ?? p.datos.tipoDocumento) : '';
    return [tipo, p.datos.documento].filter(Boolean).join(' ');
  }

  confirmar(): void {
    if (this.pasando()) return;
    this.pasando.set(true);
    (this.datos.pasar ? this.datos.pasar() : this.leads.pasarACliente(this.datos.lead.id)).subscribe({
      next: resultado => {
        this.pasando.set(false);
        this.notificador.exito(
          resultado.resultado === 'creado'
            ? 'Listo: ya está en Clientes.'
            : resultado.resultado === 'enlazado'
              ? 'Listo: quedó unida a su ficha de cliente.'
              : 'Ya era cliente.',
        );
        this.referencia.close(resultado);
      },
      error: (error: unknown) => {
        this.pasando.set(false);
        if (faltaAsignarme(error)) this.faltaAsignar.set(true);
        else this.notificador.error(error);
      },
    });
  }

  /** Toma el lead (queda a su cargo, también en Chatwoot si tiene conversación) y lo pasa a cliente. */
  asignarmeYPasar(): void {
    const yo = this.sesion.usuario()?.id;
    if (!yo || this.pasando()) return;
    this.pasando.set(true);
    this.leads.asignar(this.datos.lead.id, yo).subscribe({
      next: () => {
        this.pasando.set(false);
        this.faltaAsignar.set(false);
        this.confirmar();
      },
      error: (error: unknown) => {
        this.pasando.set(false);
        this.notificador.error(error);
      },
    });
  }

  completar(): void {
    this.referencia.close('convertir');
  }

  cerrar(): void {
    this.referencia.close(undefined);
  }
}
