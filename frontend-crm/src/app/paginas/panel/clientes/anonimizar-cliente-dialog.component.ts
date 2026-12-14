import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import {
  MOTIVO_ANONIMIZAR_MAX,
  MOTIVO_ANONIMIZAR_MIN,
  PALABRA_ANONIMIZAR,
  confirmaAnonimizar,
  type ResultadoAnonimizar,
  type VistaPreviaAnonimizar,
} from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';

export interface DatosAnonimizarCliente {
  clienteId: string;
  nombre: string;
}

/** «1 pago» / «3 pagos». */
function cuantos(n: number, una: string, varias: string): string {
  return `${n} ${n === 1 ? una : varias}`;
}

/**
 * «Anonimizar» desde la ficha del cliente (`cliente:anonimizar`: Gestión del negocio y Dirección). Pide al backend
 * lo que pasaría (`GET clientes/:id/anonimizacion`): si tiene citas por venir lo dice y no deja seguir. Si no, enseña
 * qué se borra y qué se conserva, pide el motivo (queda en la auditoría) y que se escriba la palabra. Es irreversible.
 * Se cierra con el resultado, o con `undefined` si se canceló.
 */
@Component({
  selector: 'app-anonimizar-cliente-dialog',
  standalone: true,
  imports: [MatDialogModule, MatButtonModule, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './anonimizar-cliente-dialog.component.html',
  styleUrl: './anonimizar-cliente-dialog.component.scss',
})
export class AnonimizarClienteDialogComponent implements OnInit {
  private clientes = inject(ClientesService);
  private ref = inject<MatDialogRef<AnonimizarClienteDialogComponent, ResultadoAnonimizar>>(MatDialogRef);
  readonly datos = inject<DatosAnonimizarCliente>(MAT_DIALOG_DATA);

  readonly palabra = PALABRA_ANONIMIZAR;
  readonly motivoMax = MOTIVO_ANONIMIZAR_MAX;
  readonly estado = signal<'cargando' | 'fallo' | 'listo'>('cargando');
  readonly vista = signal<VistaPreviaAnonimizar | null>(null);
  readonly motivo = signal('');
  readonly confirmacion = signal('');
  readonly error = signal<string | null>(null);
  readonly guardando = signal(false);

  readonly puedeAnonimizar = computed(() => this.estado() === 'listo' && !!this.vista() && !this.vista()!.bloqueo && !this.vista()!.anonimizacion);
  readonly motivoValido = computed(() => this.motivo().trim().length >= MOTIVO_ANONIMIZAR_MIN);
  readonly listo = computed(() => this.puedeAnonimizar() && !this.guardando() && this.motivoValido() && confirmaAnonimizar(this.confirmacion()));

  /** Lo que se borra, en palabras. */
  readonly seBorra = computed<string[]>(() => {
    const v = this.vista();
    if (!v) return [];
    const lineas = ['Su nombre, documento, celulares, correo, dirección, fecha de nacimiento, y notas. En el CRM quedará como «Cliente anonimizada».'];
    if (v.borra.leads > 0) lineas.push(`${cuantos(v.borra.leads, 'lead', 'leads')} con sus datos.`);
    const comercial = v.borra.seguimientos + v.borra.cotizaciones;
    if (comercial > 0) lineas.push(`${cuantos(comercial, 'registro', 'registros')} de tareas, llamadas, encuestas, seguimientos y cotizaciones.`);
    if (v.borra.documentos > 0) lineas.push(`${cuantos(v.borra.documentos, 'documento que era', 'documentos que eran')} solo de ella, con su archivo.`);
    lineas.push(
      v.chatwootConectado
        ? 'Sus conversaciones y fotos de Chatwoot.'
        : 'Chatwoot no está conectado al CRM: antes de confirmar, búscala en Chatwoot por su nombre o celular y borra el contacto.',
    );
    return lineas;
  });

  /** Lo que se conserva, sin sus datos. */
  readonly seConserva = computed<string[]>(() => {
    const v = this.vista();
    if (!v) return [];
    const lineas: string[] = [];
    if (v.conserva.pagos > 0) lineas.push(`${cuantos(v.conserva.pagos, 'pago', 'pagos')} con su monto, su fecha y su comprobante.`);
    if (v.conserva.ordenes > 0) lineas.push(`${cuantos(v.conserva.ordenes, 'orden de servicio', 'órdenes de servicio')} con sus servicios.`);
    if (v.conserva.citas > 0) lineas.push(`${cuantos(v.conserva.citas, 'cita', 'citas')} con su fecha y su estado.`);
    if (v.conserva.documentosReservados > 0) {
      lineas.push(`${cuantos(v.conserva.documentosReservados, 'documento reservado', 'documentos reservados')}: son la referencia a su ficha del cliente.`);
    }
    return lineas;
  });

  ngOnInit(): void {
    this.clientes.anonimizacion(this.datos.clienteId).subscribe({
      next: vista => {
        this.vista.set(vista);
        this.estado.set('listo');
      },
      error: (error: unknown) => {
        this.error.set(esErrorApi(error) ? error.mensaje : 'No pudimos revisar la ficha. Vuelve a intentarlo.');
        this.estado.set('fallo');
      },
    });
  }

  escribirMotivo(evento: Event): void {
    this.motivo.set((evento.target as HTMLTextAreaElement).value);
  }

  escribirConfirmacion(evento: Event): void {
    this.confirmacion.set((evento.target as HTMLInputElement).value);
  }

  anonimizar(evento: Event): void {
    evento.preventDefault();
    if (!this.listo()) return;
    this.guardando.set(true);
    this.error.set(null);
    this.clientes.anonimizar(this.datos.clienteId, this.motivo().trim(), this.confirmacion()).subscribe({
      next: resultado => {
        this.guardando.set(false);
        this.ref.close(resultado);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.error.set(esErrorApi(error) ? error.mensaje : 'No pudimos anonimizarla. No se cambió nada; vuelve a intentarlo.');
      },
    });
  }

  cerrar(): void {
    this.ref.close(undefined);
  }
}
