import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatSlideToggleModule, type MatSlideToggleChange } from '@angular/material/slide-toggle';
import { AVISO_LECTURA_SENSIBLE, type CategoriaLecturaAsistente, type LecturaAsistenteVista } from '@bizzgrowth-crm/contratos';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { DocumentalService } from '../../../core/shared/services/documental.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';

/**
 * «Lo que lee el asistente», en Configuración documental: por cada categoría, si el CRM lee el texto de sus archivos
 * para la búsqueda y el asistente de documentos. Las corrientes siempre; los negocios nunca; las sensibles (contratos,
 * nómina) no, salvo que Dirección lo encienda. Plegado: lee la lista al abrirlo. Encender una categoría sensible pide
 * confirmación en rojo con lo que implica; apagarla también, porque borra el texto leído.
 */
@Component({
  selector: 'app-lectura-asistente',
  standalone: true,
  imports: [MatDialogModule, MatSlideToggleModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      :host { display: block; min-width: 0; }
      .la__resumen { padding: var(--crm-e5); display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--crm-e2) var(--crm-e3); cursor: pointer; }
      .la__cuerpo { padding: 0 var(--crm-e5) var(--crm-e5); }
      .la__titulo { margin: 0; font-size: 1rem; font-weight: 700; color: var(--crm-texto-titulo); }
      .la__ayuda { margin: var(--crm-e2) 0 var(--crm-e4); max-width: 52rem; font-size: 0.8125rem; line-height: 1.5; color: var(--crm-texto-suave); }
      .la__lista { display: grid; gap: var(--crm-e2); margin: 0; padding: 0; list-style: none; }
      .la__fila { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--crm-e2) var(--crm-e4);
        padding: var(--crm-e3) 0; border-top: 0.0625rem solid var(--crm-borde-suave); }
      .la__nombre { flex: 1 1 14rem; min-width: 0; font-size: 0.875rem; font-weight: 600; }
      .la__detalle { display: block; font-weight: 400; font-size: 0.8125rem; color: var(--crm-texto-suave); }
      .la__fija { font-size: 0.8125rem; color: var(--crm-texto-suave); }
      .la__error { margin: 0; font-size: 0.8125rem; color: var(--crm-error); }
    `,
  ],
  template: `
    <details class="crm-tarjeta" data-bloque="lectura-asistente" (toggle)="alAbrir($event)">
      <summary class="la__resumen">
        <h2 class="la__titulo" id="doc-lectura-titulo">Lo que lee el asistente</h2>
        <span class="la__fija">Contratos y nómina: solo sus datos, salvo que Dirección lo cambie.</span>
      </summary>
      <div class="la__cuerpo">
        <p class="la__ayuda">
          De cada categoría, si el CRM lee el contenido de los archivos para encontrarlos buscando por lo que dicen y para que
          el asistente responda con ellos. Las categorías negocios nunca se leen. En contratos y nómina, por defecto, solo se
          buscan el título, las fechas y la categoría.
        </p>
        @if (fallo(); as m) {
          <p class="la__error" role="alert" data-lectura-fallo>{{ m }}</p>
        } @else if (vista(); as v) {
          <ul class="la__lista" aria-labelledby="doc-lectura-titulo">
            @for (c of v.categorias; track c.codigo) {
              <li class="la__fila" [attr.data-lectura-categoria]="c.codigo">
                <span class="la__nombre">
                  {{ c.nombre }}
                  @if (c.fija === null && c.cambiadoEn) {
                    <span class="la__detalle">Último cambio: {{ c.cambiadoPor || 'Sin registro' }}, {{ fechaHora(c.cambiadoEn) }}.</span>
                  }
                </span>
                @if (c.fija === 'si') {
                  <span class="la__fija">Se lee siempre</span>
                } @else if (c.fija === 'no') {
                  <span class="la__fija">Nunca: solo referencia</span>
                } @else {
                  <mat-slide-toggle
                    [checked]="c.lee"
                    [disabled]="!v.puedeCambiar || cambiando() === c.codigo"
                    [attr.data-lectura-interruptor]="c.codigo"
                    (change)="alternar(c, $event)"
                  >{{ c.lee ? 'Lee el contenido' : 'Solo sus datos' }}</mat-slide-toggle>
                }
              </li>
            }
          </ul>
          @if (!v.puedeCambiar) {
            <p class="la__ayuda" data-lectura-solo-direccion>Solo Dirección puede cambiar lo que se lee de contratos y nómina.</p>
          }
        } @else {
          <p class="la__ayuda">Cargando…</p>
        }
      </div>
    </details>
  `,
})
export class LecturaAsistenteComponent {
  private servicio = inject(DocumentalService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private almacen = inject(AlmacenDatos);

  readonly vista = signal<LecturaAsistenteVista | null>(null);
  readonly fallo = signal<string | null>(null);
  readonly cambiando = signal<string | null>(null);
  private leido = false;

  alAbrir(evento: Event): void {
    if (this.leido || !(evento.target as HTMLDetailsElement).open) return;
    this.leido = true;
    this.servicio.lecturaAsistente().subscribe({
      next: v => this.vista.set(v),
      error: (error: unknown) => this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos leer lo que lee el asistente.'),
    });
  }

  /** Las dos direcciones piden confirmación: encender expone el contenido; apagar borra lo leído. */
  alternar(c: CategoriaLecturaAsistente, evento: MatSlideToggleChange): void {
    evento.source.checked = c.lee;
    const lee = !c.lee;
    const datos: DatosConfirmar = lee
      ? {
          titulo: `Leer el contenido de «${c.nombre}»`,
          mensaje: AVISO_LECTURA_SENSIBLE,
          detalle: 'Hazlo solo si el negocio lo decidió así: son datos personales de empleados y proveedores.',
          textoConfirmar: 'Leer el contenido',
          destructivo: true,
        }
      : {
          titulo: `Dejar de leer «${c.nombre}»`,
          mensaje: 'El CRM borrará el texto que ya leyó de estos archivos. Ya no se encontrarán por lo que dicen y el asistente solo verá sus datos (título, fechas y categoría). Los archivos no se borran.',
          textoConfirmar: 'Dejar de leer',
          destructivo: true,
        };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '32rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe((confirmado: unknown) => {
        if (confirmado === true) this.enviar(c, lee);
      });
  }

  fechaHora(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  private enviar(c: CategoriaLecturaAsistente, lee: boolean): void {
    this.cambiando.set(c.codigo);
    this.servicio.cambiarLecturaAsistente(c.codigo, lee).subscribe({
      next: v => {
        this.cambiando.set(null);
        this.vista.set(v);
        this.almacen.invalidar('documentos');
        this.notificador.exito(lee ? `Leyendo el contenido de «${c.nombre}».` : `«${c.nombre}»: solo sus datos.`);
      },
      error: (error: unknown) => {
        this.cambiando.set(null);
        this.notificador.error(error, 'No pudimos guardar el cambio.');
      },
    });
  }
}
