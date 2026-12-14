import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PERMISO_CONEXIONES, type EstadoConector, type VistaVozElevenlabs } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../../core/shared/services/sesion.service';
import { ConectoresService } from '../conectores.service';
import { FilaConectorComponent } from '../fila-conector/fila-conector.component';
import { SaldoProveedorComponent } from '../saldo-proveedor/saldo-proveedor.component';
import { mensajeDe } from '../utilidades';

/** El chip de la fila según el estado de la voz. */
const ESTADO_FILA: Readonly<Record<VistaVozElevenlabs['estado'], EstadoConector>> = {
  conectado: 'conectado',
  sin_credito: 'falla',
  falta_clave: 'falta',
  sin_revisar: 'pendiente',
  no_autorizado: 'pendiente',
};

/**
 * La voz de la IA (ElevenLabs) en Conexiones › Voz: lo usado y el límite del plan, y «Avisarme cuando baje de X»
 * créditos. La clave no se cambia aquí: vive en «Inteligencia artificial › Proveedores y claves», y la fila lleva allí.
 *
 * Permiso: el del módulo «Conexiones» (`conexiones:administrar`), como su API; sin él, la fila no se dibuja.
 */
@Component({
  selector: 'app-conector-elevenlabs',
  standalone: true,
  imports: [RouterLink, IconoComponent, FilaConectorComponent, SaldoProveedorComponent],
  templateUrl: './conector-elevenlabs.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [':host { display: block; } .el-clave { margin: 0; color: var(--crm-texto-tenue); }'],
})
export class ConectorElevenlabsComponent implements OnInit {
  private servicio = inject(ConectoresService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);

  readonly visible = this.sesion.puede(PERMISO_CONEXIONES);
  readonly editable = puedeEscribir(this.sesion, PERMISO_CONEXIONES);

  readonly vista = signal<VistaVozElevenlabs | null>(null);
  readonly error = signal<string | null>(null);
  readonly abierta = signal(false);
  readonly guardando = signal(false);
  readonly estadoFila = computed(() => {
    const v = this.vista();
    return v ? ESTADO_FILA[v.estado] : null;
  });

  ngOnInit(): void {
    if (!this.visible) return;
    this.servicio.vistaElevenlabs().subscribe({
      next: v => this.vista.set(v),
      error: (e: unknown) => this.error.set(mensajeDe(e, 'No pudimos leer el saldo de la voz.')),
    });
  }

  guardarUmbral(valor: number | null): void {
    this.guardando.set(true);
    this.servicio.guardarUmbral<VistaVozElevenlabs>('elevenlabs', valor).subscribe({
      next: v => {
        this.vista.set(v);
        this.guardando.set(false);
        this.notificador.exito(valor === null ? 'Aviso de saldo quitado.' : 'Aviso de saldo guardado.');
      },
      error: (e: unknown) => {
        this.guardando.set(false);
        this.notificador.error(e, 'No pudimos guardar el aviso.');
      },
    });
  }
}
