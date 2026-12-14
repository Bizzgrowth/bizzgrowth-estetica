import { ChangeDetectionStrategy, Component, Injectable, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { ConfigurarScoringComponent } from '../leads/reglas-temperatura/configurar-scoring.component';
import type { Observable } from 'rxjs';
import type { FrenoEtiquetasVista } from '@bizzgrowth-crm/contratos';
import { confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { recurso } from '../../../core/shared/datos/recurso';
import { ApiService } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';

/** `GET` y `POST …/confirmar` de `/api/ejecutivo/etiquetas-temperatura` (`panel:ejecutivo`, como la página). */
@Injectable({ providedIn: 'root' })
export class FrenoEtiquetasService {
  private api = inject(ApiService);

  leer(): Observable<FrenoEtiquetasVista> {
    return this.api.get<FrenoEtiquetasVista>('ejecutivo/etiquetas-temperatura');
  }

  confirmar(porCambiar: number): Observable<FrenoEtiquetasVista> {
    return this.api.post<FrenoEtiquetasVista>('ejecutivo/etiquetas-temperatura/confirmar', { porCambiar });
  }
}

/** La frase del freno, en palabras del negocio. Pura. */
export function textoFreno(v: FrenoEtiquetasVista): string {
  const n = (x: number) => x.toLocaleString('es-CO');
  const limite =
    v.limite.maximo > 0 && v.limite.porcentaje > 0
      ? `más de ${n(v.limite.maximo)} o más del ${v.limite.porcentaje} %`
      : v.limite.maximo > 0
        ? `más de ${n(v.limite.maximo)}`
        : `más del ${v.limite.porcentaje} %`;
  return (
    `El último cálculo cambiaría la temperatura de ${n(v.porCambiar)} de ${n(v.conversaciones)} conversaciones en Chatwoot ` +
    `(${limite}). Por si es un error, no se aplica hasta que alguien lo confirme.`
  );
}

/**
 * (adenda): «Etiquetas de temperatura en pausa», en Supervisión. Solo aparece si un cálculo fuera a cambiar
 * demasiadas etiquetas de Chatwoot a la vez (o mientras se aplica lo que alguien confirmó). Con el permiso de la página
 * y sin ser de solo lectura se puede aplicar; con el de las reglas de temperatura se pueden abrir para revisarlas.
 */
@Component({
  selector: 'app-freno-etiquetas',
  standalone: true,
  imports: [IconoComponent, MatButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './freno-etiquetas.component.scss',
  template: `
    @if (vista(); as v) {
      @if (v.frenado) {
        <section class="crm-tarjeta fe" role="alert" aria-labelledby="fe-titulo" data-freno-etiquetas>
          <header class="fe__cabecera">
            <h2 class="fe__titulo" id="fe-titulo">
              <app-icono nombre="alerta" [tamanoIcono]="18" />
              Etiquetas de temperatura en pausa
            </h2>
            <p class="fe__ayuda">Desde el {{ fecha(v.desde) }}</p>
          </header>
          <div class="fe__cuerpo">
            <p class="fe__texto" data-fe-texto>{{ texto() }}</p>
            <div class="fe__acciones">
              @if (verReglas) {
                <button matButton type="button" (click)="revisarReglas()" data-fe-reglas>Revisar las reglas</button>
              }
              @if (puedeAplicar) {
                <button matButton="filled" type="button" (click)="aplicar(v.porCambiar)" [disabled]="enviando()" data-fe-aplicar>
                  {{ enviando() ? 'Aplicando…' : 'Aplicar los cambios' }}
                </button>
              } @else {
                <p class="fe__ayuda" data-fe-sin-permiso>Pídele a quien administra el negocio que lo revise.</p>
              }
            </div>
          </div>
        </section>
      } @else if (v.autorizado && v.porCambiar > 0) {
        <p class="fe__linea" role="status" data-fe-aplicando>
          <app-icono nombre="informacion" [tamanoIcono]="16" />
          Aplicando las etiquetas de temperatura que confirmó {{ v.autorizado.por ?? 'una persona' }} el {{ fecha(v.autorizado.en) }}:
          faltan {{ v.porCambiar.toLocaleString('es-CO') }}.
        </p>
      }
    }
  `,
})
export class FrenoEtiquetasComponent {
  private servicio = inject(FrenoEtiquetasService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private dialogo = inject(MatDialog);
  private readonly lectura = recurso('ejecutivo:freno-etiquetas', () => this.servicio.leer());

  readonly puedeAplicar = puedeEscribir(this.sesion, 'panel:ejecutivo');
  readonly verReglas = this.sesion.puede('routing:leer');
  readonly vista = computed(() => this.lectura.datos());
  readonly texto = computed(() => {
    const v = this.vista();
    return v ? textoFreno(v) : '';
  });
  readonly enviando = signal(false);

  /** Abre las reglas de temperatura aquí mismo, encima de la página. */
  revisarReglas(): void {
    this.dialogo.open(ConfigurarScoringComponent, { width: '46rem', maxWidth: '96vw', autoFocus: 'first-tabbable' });
  }

  /** Pide confirmación: el cambio en Chatwoot es en masa y no se deshace desde el CRM. */
  aplicar(porCambiar: number): void {
    if (this.enviando()) return;
    confirmar(this.dialogo, {
      titulo: 'Aplicar las etiquetas de temperatura',
      mensaje:
        'Chatwoot cambia las etiquetas de temperatura de estas conversaciones, unas 60 por minuto. No se puede deshacer desde el CRM. Las conversaciones, sus mensajes y las demás etiquetas no cambian.',
      detalle: `${porCambiar.toLocaleString('es-CO')} etiquetas por cambiar`,
      textoConfirmar: 'Aplicar',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.aplicarConfirmado(porCambiar);
    });
  }

  private aplicarConfirmado(porCambiar: number): void {
    this.enviando.set(true);
    this.servicio.confirmar(porCambiar).subscribe({
      next: () => {
        this.enviando.set(false);
        this.notificador.exito('Listo: las etiquetas se van poniendo en Chatwoot en los próximos minutos.');
        this.lectura.recargar();
      },
      error: (error: unknown) => {
        this.enviando.set(false);
        this.notificador.error(error);
        this.lectura.recargar();
      },
    });
  }

  fecha(iso: string | null): string {
    return iso ? fechaHoraNegocio(iso) : '';
  }
}
