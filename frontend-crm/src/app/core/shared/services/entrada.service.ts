import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Observable, map, of } from 'rxjs';
import { CuentasService } from './cuentas.service';
import { SesionService } from './sesion.service';

/** Owner/admin sin ninguna negocio activa: no hay con qué trabajar. */
export const SIN_NEGOCIO_ACTIVA = 'No hay ninguna negocio activa para administrar.';

/**
 * El último paso de entrar: ir al panel con un negocio.
 *
 * Un `user` ya trae su negocio en la sesión. Owner y admin no: entran con la última negocio que usaron en este
 * navegador si sigue activa y, si no, con la primera activa, sin pantalla para elegir (con varias activas, la cabecera
 * dice con cuál se trabaja y se cambia desde «Negocios»). Lo usan el login y la pantalla de activar el código de
 * seguridad, que es el paso previo de quien todavía no lo tenía.
 */
@Injectable({ providedIn: 'root' })
export class EntradaService {
  private readonly sesion = inject(SesionService);
  private readonly cuentas = inject(CuentasService);
  private readonly router = inject(Router);

  /** Lleva al panel: directo si la sesión ya tiene negocio; si no, {@link conNegocio}. */
  alPanel(): Observable<void> {
    if (this.sesion.cuentaActiva()) {
      this.irAlPanel();
      return of(undefined);
    }
    return this.conNegocio();
  }

  /** Owner/admin: elige el negocio y lleva al panel. Falla con el error de la API o con {@link SIN_NEGOCIO_ACTIVA}. */
  conNegocio(): Observable<void> {
    return this.cuentas.listar().pipe(
      map(respuesta => {
        const activas = respuesta.items.filter(item => item.estado === 'activa');
        const ultima = this.sesion.ultimaCuentaId();
        const cuenta = activas.find(item => item.id === ultima) ?? activas[0];
        if (!cuenta) throw new Error(SIN_NEGOCIO_ACTIVA);
        this.sesion.fijarCuenta(cuenta);
        this.irAlPanel();
      }),
    );
  }

  irAlPanel(): void {
    this.sesion.marcarEntrada();
    void this.router.navigate(['/panel']);
  }
}
