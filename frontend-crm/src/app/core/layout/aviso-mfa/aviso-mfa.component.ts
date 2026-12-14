import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterModule } from '@angular/router';
import { filter } from 'rxjs';
import { IconoComponent } from '../../shared/components/icono/icono.component';
import { MfaService, type EstadoMfa } from '../../shared/services/mfa.service';
import { RUTA_ENROLAR_MFA, llevarAEnrolarMfa } from '../../guards/mfa-obligatoria';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** `` → «24 de noviembre». Lo que no tenga esa forma, tal cual. */
export function diaLegible(dia: string): string {
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dia);
  if (!partes) return dia;
  const mes = MESES[Number(partes[2]) - 1];
  return mes ? `${Number(partes[3])} de ${mes}` : dia;
}

/**
 * ¿Se avisa? Solo si se le va a exigir (la política encendida con su día y su rol marcado; la API no manda día si está
 * apagada), no lo tiene activo y el día todavía no llegó.
 */
export function debeAvisar(estado: EstadoMfa | null): boolean {
  return !!estado && estado.obligatorio && estado.estado !== 'activo' && !estado.accesoRestringido && !!estado.exigidaDesde;
}

/**
 * El aviso previo: qué cambia y cuándo, en una frase («Faltan 7 días: desde el 1 de diciembre el CRM te pedirá un
 * código de tu celular al entrar.»). Los días los cuenta la API (`diasParaExigir`); sin ellos, solo el día. Pura.
 */
export function textoAvisoMfa(estado: EstadoMfa | null): string {
  const dia = estado?.exigidaDesde;
  if (!dia) return '';
  const dias = estado?.diasParaExigir;
  const cuando =
    dias === 1
      ? `Desde mañana, ${diaLegible(dia)},`
      : typeof dias === 'number' && dias > 1
        ? `Faltan ${dias} días: desde el ${diaLegible(dia)}`
        : `Desde el ${diaLegible(dia)}`;
  return `${cuando} el CRM te pedirá un código de tu celular al entrar.`;
}

/** ya le rige y no lo tiene activo: solo la activación hasta tenerlo. */
export function estaRestringido(estado: EstadoMfa | null): boolean {
  return !!estado && estado.accesoRestringido && estado.estado !== 'activo';
}

/**
 * aviso del panel, desde ya, a quien tendrá el código de
 * seguridad (la verificación en dos pasos) obligatorio y todavía no lo activó.
 * El día lo da la API (`GET /mfa`.exigidaDesde: la política que el negocio
 * pone en «Usuarios» o `CRM_MFA_OBLIGATORIA_DESDE`): el panel no lo sabe por su
 * cuenta.
 *
 * Llegado el día, la API restringe (`mfa_requerida`) y el aviso cambia: dice
 * que hay que activarlo para seguir y, al cambiar de pantalla, lleva a «Mi
 * cuenta» (el panel hace lo mismo que la API, sin esperar a que una pantalla
 * pida datos). Mientras se ve, se vuelve a preguntar al cambiar de pantalla: al
 * activarlo en «Mi cuenta» desaparece sin recargar.
 */
@Component({
  selector: 'app-aviso-mfa',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterModule, IconoComponent],
  template: `
    @if (restringido()) {
      <p class="aviso-mfa" role="alert" data-aviso-mfa data-restringido>
        <app-icono nombre="alerta" [tamanoIcono]="18" />
        <span>
          Para seguir usando el CRM, activa tu código de seguridad.
          <a [routerLink]="ruta">Activarlo ahora</a>. Toma menos de 5 minutos.
        </span>
      </p>
    } @else if (visible()) {
      <p class="aviso-mfa aviso-mfa--previo" role="status" data-aviso-mfa>
        <app-icono nombre="informacion" [tamanoIcono]="18" />
        <span>
          {{ texto() }}
          <a [routerLink]="ruta" data-activar-ahora>Actívalo ahora</a>, toma 5 minutos.
        </span>
      </p>
    }
  `,
  styles: `
    :host { display: block; }
    .aviso-mfa {
      display: flex;
      align-items: flex-start;
      gap: var(--crm-e2);
      margin: var(--crm-e2) var(--crm-e4) 0;
      padding: var(--crm-e2) var(--crm-e3);
      color: var(--crm-aviso);
      background-color: var(--crm-aviso-fondo);
      border: 1px solid var(--crm-aviso);
      border-radius: var(--crm-radio-m);
      font-size: 0.875rem;
      line-height: 1.4;
    }
    /* el aviso previo es una invitación, no una alerta: color de información. */
    .aviso-mfa--previo {
      color: var(--crm-info);
      background-color: var(--crm-info-fondo);
      border-color: var(--crm-info);
    }
    .aviso-mfa span { min-width: 0; overflow-wrap: anywhere; }
    .aviso-mfa a { color: inherit; font-weight: 600; text-decoration: underline; }
  `,
})
export class AvisoMfaComponent {
  private readonly mfa = inject(MfaService);
  readonly ruta = RUTA_ENROLAR_MFA;
  private readonly estado = signal<EstadoMfa | null>(null);
  private readonly router = inject(Router);
  readonly visible = computed(() => debeAvisar(this.estado()));
  readonly restringido = computed(() => estaRestringido(this.estado()));
  readonly texto = computed(() => textoAvisoMfa(this.estado()));

  constructor() {
    this.consultar();
    this.router.events
      .pipe(
        filter((evento) => evento instanceof NavigationEnd),
        takeUntilDestroyed(inject(DestroyRef)),
      )
      .subscribe(() => {
        if (this.visible() || this.restringido()) this.consultar();
      });
  }

  private consultar(): void {
    // Sin respuesta (API antigua, error de red) no se avisa: el aviso es una ayuda; la puerta es la API.
    this.mfa.estado().subscribe({
      next: (e) => {
        this.estado.set(e);
        if (estaRestringido(e)) llevarAEnrolarMfa(this.router);
      },
      error: () => this.estado.set(null),
    });
  }
}
