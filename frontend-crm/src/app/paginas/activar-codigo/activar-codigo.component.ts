import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterModule } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { LogotipoComponent } from '../../core/shared/components/logotipo/logotipo.component';
import { MfaService, type EstadoMfa } from '../../core/shared/services/mfa.service';
import { SesionService } from '../../core/shared/services/sesion.service';
import { EntradaService } from '../../core/shared/services/entrada.service';
import { esErrorApi } from '../../core/shared/services/api.service';
import { diaLegible } from '../../core/layout/aviso-mfa/aviso-mfa.component';
import { SeguridadMfaComponent } from '../panel/ajustes/seguridad-mfa.component';

/** Lo que dice la cabecera según la situación de la persona. Pura. */
export function textoActivarCodigo(estado: EstadoMfa | null): { titulo: string; texto: string; puedeAplazar: boolean } {
  const titulo = 'Activa tu código de seguridad';
  if (!estado) return { titulo, texto: 'Protege tu cuenta con un código de tu celular, además de la contraseña.', puedeAplazar: true };
  if (estado.estado === 'activo') {
    return { titulo: 'Tu código de seguridad está activo', texto: 'Desde ahora el CRM te pide el código de tu celular al entrar.', puedeAplazar: true };
  }
  if (estado.accesoRestringido) {
    return {
      titulo,
      texto: 'Para seguir usando el CRM, activa el código de tu celular. Se pide además de la contraseña y toma menos de 5 minutos.',
      puedeAplazar: false,
    };
  }
  if (estado.obligatorio && estado.exigidaDesde) {
    const dias = estado.diasParaExigir ?? null;
    const cuando = dias === null ? '' : dias === 1 ? 'Falta 1 día. ' : `Faltan ${dias} días. `;
    return {
      titulo,
      texto: `${cuando}Desde el ${diaLegible(estado.exigidaDesde)} el CRM pedirá un código de tu celular, además de la contraseña. Toma menos de 5 minutos.`,
      puedeAplazar: true,
    };
  }
  return { titulo, texto: 'Protege tu cuenta con un código de tu celular, además de la contraseña.', puedeAplazar: true };
}

/**
 * c): pantalla guiada para activar el código de seguridad (la verificación en dos pasos).
 *
 * Fuera del panel, sin menú: el logo, una frase de por qué y la activación de siempre (`app-seguridad-mfa`, la misma de
 * «Mi cuenta»: pasos para el celular, QR, clave para copiar, primer código y los 10 códigos de recuperación con
 * «Copiar», «Descargar» y «Ya los guardé»). Aquí llega quien ya tiene el código obligatorio y no lo activó (el login la
 * trae directo, `mfaPorActivar`; el panel también, en cuanto la API responde `mfa_requerida`) y quien sigue el enlace
 * del aviso previo. Con «Ya los guardé» aparece «Ir al CRM», que entra como el login (owner y admin, con su negocio).
 * Mientras no le rige, puede dejarlo para después; cuando ya le rige, solo puede activarlo o salir.
 */
@Component({
  selector: 'app-activar-codigo',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterModule, MatButtonModule, LogotipoComponent, SeguridadMfaComponent],
  template: `
    <div class="activar">
      <div class="tarjeta">
        <header class="cabecera">
          <span class="marca"><app-logotipo [tamano]="34" /></span>
          <h1 class="titulo">{{ textos().titulo }}</h1>
          <p class="texto" data-texto-activar>{{ textos().texto }}</p>
        </header>

        <app-seguridad-mfa class="cuerpo" [guiada]="true" (listo)="terminado.set(true)" />

        @if (error()) {
          <p class="error" role="alert" data-error-entrar>{{ error() }}</p>
        }

        <footer class="acciones">
          <button matButton type="button" data-salir (click)="salir()">Salir</button>
          @if (terminado() || activo()) {
            <button matButton="filled" type="button" data-ir-al-crm [disabled]="entrando()" (click)="irAlCrm()">Ir al CRM</button>
          } @else if (textos().puedeAplazar) {
            <a matButton routerLink="/panel" data-despues>Hacerlo después</a>
          }
        </footer>
      </div>
    </div>
  `,
  styles: `
    /* Pantalla propia, como el login: ocupa la ventana y se desplaza por dentro. */
    .activar {
      display: grid;
      place-items: start center;
      min-height: 100dvh;
      height: 100dvh;
      overflow-y: auto;
      padding: var(--crm-e4);
      background-color: var(--crm-fondo);
    }
    .tarjeta {
      display: flex;
      flex-direction: column;
      gap: var(--crm-e5);
      width: 100%;
      max-width: 40rem;
      min-width: 0;
      margin-block: var(--crm-e5);
      padding: var(--crm-e6);
      border-radius: var(--crm-radio-l);
      background: var(--crm-superficie);
      border: 1px solid var(--crm-borde);
      box-shadow: var(--crm-sombra-m);
    }
    .cabecera {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: var(--crm-e2);
      text-align: center;
      min-width: 0;
    }
    .marca { color: var(--crm-acento); margin-bottom: var(--crm-e2); }
    .titulo { margin: 0; font-size: 1.25rem; font-weight: 700; color: var(--crm-texto); }
    .texto { margin: 0; max-width: 32rem; font-size: 0.9375rem; line-height: 1.5; color: var(--crm-texto-suave); overflow-wrap: anywhere; }
    .cuerpo { display: block; min-width: 0; }
    .error { margin: 0; color: var(--crm-error); font-size: 0.875rem; overflow-wrap: anywhere; }
    .acciones {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: var(--crm-e2);
      padding-top: var(--crm-e4);
      border-top: 1px solid var(--crm-borde);
    }
    @media (max-width: 30rem) {
      .activar { padding: var(--crm-e2); }
      .tarjeta { padding: var(--crm-e4); margin-block: var(--crm-e2); }
      .acciones > * { flex: 1 1 100%; }
    }
  `,
})
export class ActivarCodigoComponent {
  private readonly mfa = inject(MfaService);
  private readonly sesion = inject(SesionService);
  private readonly router = inject(Router);
  private readonly entrada = inject(EntradaService);

  private readonly estado = signal<EstadoMfa | null>(null);
  readonly entrando = signal(false);
  readonly error = signal('');
  /** «Ya los guardé» tras activarlo. */
  readonly terminado = signal(false);
  readonly activo = computed(() => this.estado()?.estado === 'activo');
  /** Tras «Ya los guardé» la cabecera ya dice que está activo, sin volver a preguntar a la API. */
  readonly textos = computed(() => {
    const estado = this.estado();
    return textoActivarCodigo(this.terminado() && estado ? { ...estado, estado: 'activo' } : estado);
  });

  constructor() {
    this.mfa.estado().subscribe({ next: e => this.estado.set(e), error: () => this.estado.set(null) });
  }

  /** Con el código ya activo, entra al CRM (owner y admin, con su negocio, como al iniciar sesión). */
  irAlCrm(): void {
    this.entrando.set(true);
    this.error.set('');
    this.entrada.alPanel().subscribe({
      next: () => this.entrando.set(false),
      error: (fallo: unknown) => {
        this.entrando.set(false);
        this.error.set(esErrorApi(fallo) ? fallo.mensaje : fallo instanceof Error ? fallo.message : 'No pudimos entrar. Vuelve a intentarlo.');
      },
    });
  }

  salir(): void {
    const cierre = this.sesion.salir();
    const ir = () => void this.router.navigate(['/entrar']);
    if (cierre) cierre.subscribe({ next: ir, error: ir });
    else ir();
  }
}
