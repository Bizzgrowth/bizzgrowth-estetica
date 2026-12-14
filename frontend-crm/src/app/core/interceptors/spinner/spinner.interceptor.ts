import { HttpEvent, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, finalize } from 'rxjs';
import { AlmacenDatos } from '../../shared/datos/almacen-datos.service';
import { SpinnerService } from '../../shared/services/spinner.service';
import { SKIP_SPINNER } from './spinner-context.token';

/**
 * Muestra el indicador de carga mientras haya peticiones en vuelo.
 *
 * Cada `show()` lleva **su** `hide()`. El servicio ya cuenta las peticiones
 * activas, así que llevar aquí un segundo contador y apagar solo cuando llega
 * a cero desbalanceaba las cuentas: con dos peticiones en paralelo se llamaba
 * dos veces a `show()` y una sola a `hide()`, el contador del servicio se
 * quedaba en 1 y el spinner giraba para siempre sobre una pantalla en blanco.
 *
 * Es justo lo que pasaba al entrar al panel, donde el inicio pide el resumen y
 * la agenda del día a la vez.
 *
 * No se muestra para lo que ya tiene su propia carga:
 * - las lecturas del mecanismo de datos (`core/shared/datos`), que enseñan el
 *   logo en la primera carga y refrescan por detrás cada 60 s; con el velo,
 *   toda la app parpadeaba en cada refresco;
 * - las peticiones marcadas con `SKIP_SPINNER`, que existía pero no se miraba.
 * `cargandoPorSuCuenta` sirve porque la suscripción a HttpClient recorre los
 * interceptores de forma síncrona dentro del `subscribe` del mecanismo.
 */
@Injectable()
export class SpinnerInterceptor implements HttpInterceptor {
  private spinner = inject(SpinnerService);
  private datos = inject(AlmacenDatos);

  intercept(peticion: HttpRequest<unknown>, siguiente: HttpHandler): Observable<HttpEvent<unknown>> {
    if (peticion.context.get(SKIP_SPINNER) || this.datos.cargandoPorSuCuenta) {
      return siguiente.handle(peticion);
    }
    this.spinner.show();
    // `finalize` corre también si la petición falla o se cancela: si solo se
    // apagara en el camino feliz, un error de red dejaría el spinner colgado.
    return siguiente.handle(peticion).pipe(finalize(() => this.spinner.hide()));
  }
}
