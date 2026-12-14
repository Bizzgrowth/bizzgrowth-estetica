import { ChangeDetectionStrategy, Component, Injectable, computed, inject } from '@angular/core';
import type { Observable } from 'rxjs';
import { ETIQUETA_MOTIVO_SIN_ASIGNAR, SIN_ASIGNAR_MAX, type MotivoSinAsignar, type SinAsignarVista } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { recurso } from '../../../core/shared/datos/recurso';
import { ApiService } from '../../../core/shared/services/api.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';
import { BarrasComponent, type Barra } from './barras.component';

/** `GET /api/ejecutivo/sin-asignar` (`panel:ejecutivo`, como la página). */
@Injectable({ providedIn: 'root' })
export class SinAsignarService {
  private api = inject(ApiService);

  leer(): Observable<SinAsignarVista> {
    return this.api.get<SinAsignarVista>('ejecutivo/sin-asignar');
  }
}

/**
 * «Conversaciones sin asesora», en Supervisión: cuántas conversaciones abiertas no tienen a alguien del equipo, en
 * barras por motivo (la IA la atiende, la línea no tiene personas, no reparte sola, nadie está conectado o debería
 * repartirse), y las que más esperan con su número de conversación y su línea. Sin nombres ni mensajes. Se refresca
 * sola cada minuto (`recurso`).
 */
@Component({
  selector: 'app-sin-asignar',
  standalone: true,
  imports: [IconoComponent, BarrasComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './sin-asignar.component.scss',
  template: `
    <section class="crm-tarjeta sa" aria-labelledby="sa-titulo" data-sin-asignar>
      <header class="sa__cabecera">
        <h2 class="sa__titulo" id="sa-titulo">Conversaciones sin asesora</h2>
        <p class="sa__ayuda">Por qué cada una espera.</p>
      </header>
      <div class="sa__cuerpo">
        @if (fallo()) {
          <p class="sa__aviso" role="status" data-sa-fallo>
            <app-icono nombre="error" [tamanoIcono]="16" /><span>No pudimos cargar las conversaciones. Vuelve a intentarlo en un momento.</span>
          </p>
        } @else if (vista(); as v) {
          @if (!v.disponible && v.conectando) {
            <!-- la primera lectura de Chatwoot tras una actualización, en neutro. -->
            <p class="sa__ayuda" role="status" data-sa-conectando>
              <app-icono nombre="informacion" [tamanoIcono]="16" /><span>{{ v.aviso }}</span>
            </p>
          } @else if (!v.disponible) {
            <p class="sa__aviso" role="status" data-sa-sin-lectura>
              <app-icono nombre="alerta" [tamanoIcono]="16" /><span>{{ v.aviso }}</span>
            </p>
          } @else if (v.total === 0) {
            <p class="sa__ayuda" data-sa-vacio>Todas las conversaciones abiertas tienen asesora.</p>
          } @else {
            @if (v.aviso) {
              <p class="sa__aviso" role="status" data-sa-aviso><app-icono nombre="alerta" [tamanoIcono]="16" /><span>{{ v.aviso }}</span></p>
            }
            <app-barras titulo="Por qué no tiene asesora" [barras]="barras()" data-sa-motivos />
            <details class="sa__detalle">
              <summary>Ver las conversaciones ({{ v.conversaciones.length }} que más esperan{{ v.total > maximo ? ', de ' + v.total : '' }})</summary>
              <div class="tabla-desplazable">
                <table class="tabla sa__tabla">
                  <thead>
                    <tr>
                      <th scope="col">Conversación</th>
                      <th scope="col">Línea</th>
                      <th scope="col">Por qué</th>
                      <th scope="col">Último mensaje del cliente</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (c of v.conversaciones; track c.conversacionId) {
                      <tr data-sa-fila [attr.data-motivo]="c.motivo">
                        <td class="crm-cifra">{{ c.conversacionId }}</td>
                        <td>{{ c.linea }}</td>
                        <td>{{ etiqueta(c.motivo) }}</td>
                        <td class="crm-cifra">{{ c.ultimoMensajeCliente ? fecha(c.ultimoMensajeCliente) : '—' }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            </details>
          }
        } @else {
          <p class="sa__ayuda">Cargando…</p>
        }
      </div>
    </section>
  `,
})
export class SinAsignarComponent {
  private servicio = inject(SinAsignarService);
  private readonly lectura = recurso('ejecutivo:sin-asignar', () => this.servicio.leer());

  readonly maximo = SIN_ASIGNAR_MAX;
  readonly vista = computed(() => this.lectura.datos());
  readonly fallo = computed(() => this.lectura.error() !== null && !this.lectura.tieneDatos());
  /** Una barra por motivo: las que atiende la IA en azul; las demás, en ámbar, piden que alguien haga algo. */
  readonly barras = computed<Barra[]>(() =>
    (this.vista()?.porMotivo ?? []).map(m => ({ clave: m.motivo, etiqueta: ETIQUETA_MOTIVO_SIN_ASIGNAR[m.motivo], valor: m.cantidad, tono: m.motivo === 'con_ia' ? 'acento' : 'aviso' })),
  );

  etiqueta(m: MotivoSinAsignar): string {
    return ETIQUETA_MOTIVO_SIN_ASIGNAR[m];
  }

  fecha(iso: string): string {
    return fechaHoraNegocio(iso);
  }
}
