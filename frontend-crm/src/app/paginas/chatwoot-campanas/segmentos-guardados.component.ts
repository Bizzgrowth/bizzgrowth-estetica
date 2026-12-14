import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { catchError, throwError, type Observable } from 'rxjs';
import type { SegmentoCampanaVista, VistaPreviaSegmento } from '@bizzgrowth-crm/contratos';
import { AparecerDirective } from '../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../core/shared/components/cargando-marca/cargando-marca.component';
import { IconoComponent } from '../../core/shared/components/icono/icono.component';
import { AlmacenDatos } from '../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../core/shared/datos/recurso';
import { esErrorApi, type ErrorApi } from '../../core/shared/services/api.service';
import { SesionService, puedeEscribir } from '../../core/shared/services/sesion.service';
import { SinSesion } from '../../core/shared/utilidades/paginas-chatwoot';
import { horaNegocio } from '../panel/respuestas-ia/hora-negocio';
import { SegmentoCampanaComponent } from '../panel/campanas/segmento-campana.component';
import { MOTIVO_CORTO } from '../panel/campanas/textos-campanas';
import { resumenSegmento } from './campanas-chatwoot';
import { ChatwootCampanasService } from './chatwoot-campanas.service';

/**
 * Segmentos guardados en la Dashboard App «Campañas» (R3 F-CW-CAMP,
 * ): cómo se arma cada uno, cuántas campañas lo usan y, a quien tiene
 * Campañas, su alcance de hoy con las exclusiones de
 * siempre y «Nuevo segmento», que abre el mismo formulario del panel
 * (`SegmentoCampanaComponent`). Todo con las rutas de
 * `/api/segmentacion-campanas`: las reglas las aplica el servidor.
 *
 * Las lecturas van por la caché común (`recurso()`): esta pestaña solo se
 * pinta cuando la página ya cargó el usuario del CRM, así que la caché tiene
 * con qué separar por usuario y cuenta. Se refresca sola cada 60 s.
 */
@Component({
  selector: 'app-segmentos-guardados',
  standalone: true,
  imports: [MatDialogModule, IconoComponent, CargandoMarcaComponent, AparecerDirective],
  templateUrl: './segmentos-guardados.component.html',
  styleUrl: './segmentos-guardados.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SegmentosGuardadosComponent {
  private servicio = inject(ChatwootCampanasService);
  private sesion = inject(SesionService);
  private dialogo = inject(MatDialog);
  private almacen = inject(AlmacenDatos);

  readonly segmentos = recurso('campanas:segmentos', () =>
    this.conMensaje(this.servicio.segmentos(), 'No pudimos cargar los segmentos. Vuelve a intentarlo.'),
  );
  /** Los nombres de pipelines, etapas y servicios: sin ellos el resumen dice cuántos. */
  readonly opcionesSegmentacion = recurso('campanas:opciones-segmentacion', () => this.servicio.opciones());

  readonly items = computed<SegmentoCampanaVista[]>(() => this.segmentos.datos()?.items ?? []);
  /** Alcance calculado de cada segmento, por id. */
  readonly alcances = signal<Record<string, VistaPreviaSegmento>>({});
  readonly calculando = signal<string | null>(null);
  readonly errorAlcance = signal<{ id: string; mensaje: string } | null>(null);

  readonly puedeCrear = puedeEscribir(this.sesion, 'campana:administrar');
  readonly motivoCorto = MOTIVO_CORTO;
  readonly hora = horaNegocio;

  resumen(segmento: SegmentoCampanaVista): string {
    return resumenSegmento(segmento.definicion, this.opcionesSegmentacion.datos());
  }

  /** Hora de la lista a la vista, para el aviso de refresco fallido. */
  horaLista(): string {
    return this.hora(this.segmentos.actualizadoEn()?.toISOString() ?? null);
  }

  alcanceDe(segmento: SegmentoCampanaVista): VistaPreviaSegmento | null {
    return this.alcances()[segmento.id] ?? null;
  }

  /** Cuántas personas entran hoy y cuántas quedan fuera, por motivo (no guarda nada). */
  verAlcance(segmento: SegmentoCampanaVista): void {
    if (this.calculando()) return;
    this.calculando.set(segmento.id);
    this.errorAlcance.set(null);
    this.servicio.alcance(segmento.id).subscribe({
      next: vista => {
        this.calculando.set(null);
        this.alcances.update(actual => ({ ...actual, [segmento.id]: vista }));
      },
      error: (error: unknown) => {
        this.calculando.set(null);
        this.errorAlcance.set({ id: segmento.id, mensaje: this.textoError(error, 'No pudimos calcular el alcance. Vuelve a intentarlo.') });
      },
    });
  }

  /** El mismo formulario del panel: por filtros, por pipeline o a mano, con su vista previa. */
  nuevo(): void {
    const referencia = this.dialogo.open(SegmentoCampanaComponent, { width: '48rem', maxWidth: '96vw', autoFocus: 'first-tabbable' });
    referencia.afterClosed().subscribe((segmento: SegmentoCampanaVista | undefined) => {
      // La lista (aquí y en el panel) se vuelve a pedir: el segmento nuevo sale de la API, no se inventa aquí.
      if (segmento) this.almacen.invalidar('campanas');
    });
  }

  /**
   * La caché solo guarda el mensaje del error: se le da ya el de esta pestaña
   * (sin sesión, sin permiso) en vez del genérico de conexión.
   */
  private conMensaje<T>(peticion: Observable<T>, respaldo: string): Observable<T> {
    return peticion.pipe(
      catchError((error: unknown) => {
        const traducido: ErrorApi = {
          codigo: esErrorApi(error) ? error.codigo : 'sin_conexion',
          mensaje: this.textoError(error, respaldo),
          detalles: esErrorApi(error) ? error.detalles : [],
          solicitudId: esErrorApi(error) ? error.solicitudId : null,
          estado: esErrorApi(error) ? error.estado : 0,
        };
        return throwError(() => traducido);
      }),
    );
  }

  private textoError(error: unknown, respaldo: string): string {
    if (error instanceof SinSesion) return 'Tu sesión del CRM terminó. Vuelve a iniciar sesión.';
    if (!esErrorApi(error)) return respaldo;
    if (error.estado === 403) return 'Tu usuario del CRM no tiene permiso para esto. Pídelo a administración.';
    return error.mensaje;
  }
}
