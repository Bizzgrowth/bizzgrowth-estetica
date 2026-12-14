import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import {
  ROLES_POLITICA_MFA_POR_DEFECTO,
  validarPoliticaMfa,
  type CodigoRolPolitica,
  type PoliticaMfa,
  type ResumenPoliticaMfa,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { diaLegible } from '../../../core/layout/aviso-mfa/aviso-mfa.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { MfaService } from '../../../core/shared/services/mfa.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';

/** El día siguiente a `dia` (AAAA-MM-DD), para el mínimo del calendario. */
export function diaSiguiente(dia: string): string {
  const fecha = new Date(`${dia}T12:00:00Z`);
  fecha.setUTCDate(fecha.getUTCDate() + 1);
  return fecha.toISOString().slice(0, 10);
}

/**
 * «Código de seguridad obligatorio», en Usuarios. Solo quien nombra administradores
 * (`usuario:otorgar-admin`, Dirección) lo ve; la API exige lo mismo (`GET/PUT /mfa/politica`).
 *
 * El negocio elige qué roles deben tener activo el código de seguridad y desde qué día. Antes del día, esas personas
 * ven un aviso al entrar; desde ese día, quien no lo tenga solo puede usar «Mi cuenta» hasta activarlo. Al lado de cada
 * rol se ve cuántas personas ya lo activaron, y abajo, quién falta. Valida con la misma regla que la API
 * (`validarPoliticaMfa`): encenderlo pide un día a partir de mañana.
 */
@Component({
  selector: 'app-politica-mfa',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatSlideToggleModule, AyudaComponent, IconoComponent],
  template: `
    <section class="politica" aria-labelledby="politica-mfa-titulo" data-politica-mfa>
      <header class="politica__cabecera">
        <div class="politica__titulo-fila">
          <h2 id="politica-mfa-titulo" class="politica__titulo">Código de seguridad obligatorio</h2>
          <app-ayuda
            tema="el código de seguridad"
            texto="Un número de 6 dígitos que da una app del celular. Se pide al entrar, además de la contraseña: sin el celular, nadie entra aunque sepa la contraseña. Cada persona lo activa en «Mi cuenta»."
          />
        </div>
        @if (resumen(); as r) {
          <span class="crm-badge" [class]="claseEstado()" data-estado-politica>
            <span class="crm-badge__punto"></span>{{ textoEstado() }}
          </span>
        }
      </header>

      @if (cargando()) {
        <span class="crm-skeleton politica__esqueleto"></span>
      } @else if (resumen(); as r) {
        <div class="politica__campo">
          <mat-slide-toggle data-encendida [checked]="encendida()" (change)="cambiarEncendida($event.checked)">
            Exigir el código de seguridad
          </mat-slide-toggle>
          <app-ayuda
            tema="exigir el código"
            texto="Apagado, es opcional: cada persona decide si lo activa en «Mi cuenta». Encendido, los roles que marques deben tenerlo desde el día que elijas."
          />
        </div>

        <div class="politica__campo politica__campo--fecha">
          <label class="politica__etiqueta" for="politica-mfa-dia">Desde el día</label>
          <app-ayuda
            tema="el día"
            texto="Hasta ese día ven un aviso al entrar. Desde ese día, quien no lo tenga solo puede entrar a «Mi cuenta» para activarlo. Elige un día a partir de mañana."
          />
          <input
            id="politica-mfa-dia"
            class="politica__fecha"
            type="date"
            data-dia
            [min]="minimo()"
            [value]="dia()"
            [disabled]="!encendida()"
            (change)="cambiarDia($event)"
          />
        </div>

        <fieldset class="politica__roles">
          <legend class="politica__etiqueta">
            Quiénes deben tenerlo
            <app-ayuda
              tema="los roles"
              texto="Recomendado para los roles que ven o cambian datos de todo el negocio. Al lado, cuántas personas de cada rol ya lo activaron."
            />
          </legend>
          <ul class="politica__lista">
            @for (p of r.personas; track p.rol) {
              <li>
                <label class="politica__casilla">
                  <input type="checkbox" [attr.data-rol]="p.rol" [checked]="marcado(p.rol)" (change)="cambiarRol(p.rol, $event)" />
                  <span>{{ p.nombre }}</span>
                </label>
                <span class="politica__cuenta crm-cifra">
                  @if (p.total === 0) {
                    nadie con este rol
                  } @else {
                    {{ p.conCodigo }} de {{ p.total }} ya lo tienen
                  }
                </span>
              </li>
            }
          </ul>
        </fieldset>

        @if (vistaPrevia(); as texto) {
          <p class="politica__nota" data-vista-previa>
            <app-icono nombre="informacion" [tamanoIcono]="18" />
            <span>{{ texto }}</span>
          </p>
        }

        @if (unaSolaDireccion()) {
          <p class="politica__nota politica__nota--aviso" data-una-direccion>
            <app-icono nombre="alerta" [tamanoIcono]="18" />
            <span>
              Solo una persona tiene el rol Dirección. Si pierde el celular y sus códigos de respaldo, solo otra persona de
              Dirección puede restablecerle el código: te recomendamos tener dos.
            </span>
          </p>
        }

        @if (avisoSumarRoles()) {
          <p class="politica__nota politica__nota--aviso" data-aviso-sumar>
            <app-icono nombre="alerta" [tamanoIcono]="18" />
            <span>
              Ya está en vigor: las personas de los roles que agregues y no lo tengan activo quedarán solo con «Mi cuenta»
              en cuanto guardes, hasta activarlo.
            </span>
          </p>
        }

        @if (error()) {
          <p class="politica__nota politica__nota--error" role="alert" data-error>
            <app-icono nombre="alerta" [tamanoIcono]="18" />
            <span>{{ error() }}</span>
          </p>
        }

        <div class="politica__acciones">
          <button matButton="filled" type="button" data-guardar [disabled]="ocupado() || !cambios()" (click)="guardar()">
            <span class="boton">Guardar</span>
          </button>
          @if (cambios()) {
            <button matButton type="button" data-descartar [disabled]="ocupado()" (click)="descartar()">
              <span class="boton">Descartar cambios</span>
            </button>
          }
        </div>

        @if (r.encendida && r.pendientes.length > 0) {
          <div class="politica__pendientes" data-pendientes>
            <p class="politica__etiqueta">Aún no lo activan ({{ r.pendientes.length }})</p>
            <ul>
              @for (p of r.pendientes; track $index) {
                <li>{{ p.nombre }} · {{ p.rol }}</li>
              }
            </ul>
            <p class="politica__ayuda-texto">Recuérdales entrar a «Mi cuenta» › «Código de seguridad». Toma menos de 5 minutos.</p>
          </div>
        } @else if (r.encendida) {
          <p class="politica__ayuda-texto" data-todos-listos>Todas las personas de esos roles ya lo tienen activo.</p>
        }
      } @else {
        <p class="politica__nota politica__nota--error" role="alert">No pudimos cargar esta sección. Vuelve a intentarlo en un momento.</p>
      }
    </section>
  `,
  styles: `
    :host { display: block; margin-top: var(--crm-e5); }
    .politica {
      display: grid;
      gap: var(--crm-e3);
      padding: var(--crm-e4);
      background-color: var(--crm-superficie);
      border: 1px solid var(--crm-borde);
      border-radius: var(--crm-radio-l);
    }
    .politica__cabecera { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--crm-e2); }
    .politica__titulo-fila { display: flex; align-items: center; gap: var(--crm-e1); }
    .politica__titulo { margin: 0; font-size: 1.0625rem; color: var(--crm-texto-titulo, var(--crm-texto)); }
    .politica__esqueleto { display: block; height: 8rem; }
    .politica__campo { display: flex; flex-wrap: wrap; align-items: center; gap: var(--crm-e2); }
    .politica__etiqueta { display: inline-flex; align-items: center; gap: var(--crm-e1); margin: 0; font-weight: 600; font-size: 0.9375rem; }
    .politica__casilla { display: inline-flex; align-items: center; gap: var(--crm-e2); cursor: pointer; min-height: var(--crm-control-alto-tactil, 2.75rem); }
    .politica__casilla input { width: 1.125rem; height: 1.125rem; accent-color: var(--crm-acento); }
    .politica__fecha {
      min-height: var(--crm-control-alto, 2.5rem);
      padding: 0 var(--crm-e2);
      color: var(--crm-texto);
      background-color: var(--crm-fondo);
      border: 1px solid var(--crm-borde-fuerte);
      border-radius: var(--crm-radio-m);
      font: inherit;
    }
    .politica__fecha:disabled { opacity: 0.55; }
    .politica__roles { margin: 0; padding: 0; border: 0; min-width: 0; }
    .politica__lista { display: grid; gap: 0 var(--crm-e4); grid-template-columns: repeat(auto-fill, minmax(16rem, 1fr)); margin: var(--crm-e2) 0 0; padding: 0; list-style: none; }
    .politica__lista li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0 var(--crm-e2); }
    .politica__cuenta { color: var(--crm-texto-tenue); font-size: 0.8125rem; }
    .politica__nota {
      display: flex;
      align-items: flex-start;
      gap: var(--crm-e2);
      margin: 0;
      padding: var(--crm-e2) var(--crm-e3);
      color: var(--crm-info);
      background-color: var(--crm-info-fondo);
      border-radius: var(--crm-radio-m);
      font-size: 0.875rem;
      line-height: 1.4;
    }
    .politica__nota--aviso { color: var(--crm-aviso); background-color: var(--crm-aviso-fondo); }
    .politica__nota--error { color: var(--crm-error); background-color: var(--crm-error-fondo); }
    .politica__acciones { display: flex; flex-wrap: wrap; gap: var(--crm-e2); }
    .politica__pendientes ul { margin: var(--crm-e1) 0; padding-left: var(--crm-e4); }
    .politica__ayuda-texto { margin: 0; color: var(--crm-texto-suave); font-size: 0.875rem; }
  `,
})
export class PoliticaMfaComponent implements OnInit {
  private readonly mfa = inject(MfaService);
  private readonly notificador = inject(NotificadorService);

  readonly cargando = signal(true);
  readonly ocupado = signal(false);
  readonly error = signal('');
  readonly resumen = signal<ResumenPoliticaMfa | null>(null);

  /** Lo que se está editando (empieza igual a lo guardado). */
  readonly encendida = signal(false);
  readonly dia = signal('');
  readonly roles = signal<CodigoRolPolitica[]>([...ROLES_POLITICA_MFA_POR_DEFECTO]);

  readonly minimo = computed(() => {
    const hoy = this.resumen()?.hoy;
    return hoy ? diaSiguiente(hoy) : '';
  });

  readonly borrador = computed<PoliticaMfa>(() => ({
    encendida: this.encendida(),
    exigidaDesde: this.dia() || null,
    roles: this.roles(),
  }));

  readonly cambios = computed(() => {
    const r = this.resumen();
    if (!r) return false;
    const b = this.borrador();
    return b.encendida !== r.encendida || (b.exigidaDesde ?? null) !== (r.exigidaDesde ?? null) || !mismosRoles(b.roles, r.roles);
  });

  /** Con la política ya en vigor, sumar un rol bloquea a quien no lo tenga en cuanto se guarde: se dice antes. */
  readonly avisoSumarRoles = computed(() => {
    const r = this.resumen();
    return !!r && r.vigente && this.encendida() && this.roles().some(rol => !r.roles.includes(rol));
  });

  /** «Cuando…, entonces…» de lo que se va a guardar, en palabras. Sin cambios por guardar o sin día elegido, nada. */
  readonly vistaPrevia = computed(() => {
    const r = this.resumen();
    const dia = this.dia();
    if (!r || !this.cambios() || !this.encendida() || !dia || this.roles().length === 0) return '';
    if (r.vigente && r.exigidaDesde === dia) return '';
    return `Hasta el ${diaLegible(dia)}, quienes tengan un rol marcado y no tengan el código verán un aviso al entrar. Desde ese día, al entrar, el CRM les pedirá activarlo (toma 5 minutos) y luego siguen trabajando.`;
  });

  /** Dirección está entre los roles exigidos y hay una sola persona con ese rol: nadie del negocio podría restablecerle el código. */
  readonly unaSolaDireccion = computed(() => {
    const r = this.resumen();
    return !!r && this.encendida() && this.roles().includes('owner') && r.personas.find(p => p.rol === 'owner')?.total === 1;
  });

  readonly textoEstado = computed(() => {
    const r = this.resumen();
    if (!r || !r.encendida || !r.exigidaDesde) return 'Apagado';
    return r.vigente ? `Exigido desde el ${diaLegible(r.exigidaDesde)}` : `Se exigirá desde el ${diaLegible(r.exigidaDesde)}`;
  });

  readonly claseEstado = computed(() => {
    const r = this.resumen();
    if (!r || !r.encendida) return 'crm-badge--neutro';
    return r.vigente ? 'crm-badge--exito' : 'crm-badge--aviso';
  });

  ngOnInit(): void {
    this.mfa.politica().subscribe({
      next: r => {
        this.aplicar(r);
        this.cargando.set(false);
      },
      error: () => this.cargando.set(false),
    });
  }

  marcado(rol: CodigoRolPolitica): boolean {
    return this.roles().includes(rol);
  }

  cambiarEncendida(encendida: boolean): void {
    this.encendida.set(encendida);
    this.error.set('');
  }

  cambiarDia(evento: Event): void {
    this.dia.set((evento.target as HTMLInputElement).value);
    this.error.set('');
  }

  cambiarRol(rol: CodigoRolPolitica, evento: Event): void {
    const marcar = (evento.target as HTMLInputElement).checked;
    this.roles.update(lista => (marcar ? [...lista.filter(r => r !== rol), rol] : lista.filter(r => r !== rol)));
    this.error.set('');
  }

  descartar(): void {
    const r = this.resumen();
    if (r) this.aplicar(r);
  }

  guardar(): void {
    const r = this.resumen();
    if (!r || this.ocupado()) return;
    const validada = validarPoliticaMfa(this.borrador(), r, r.hoy);
    if (!validada.ok) {
      this.error.set(validada.errores[0]?.mensaje ?? 'Revisa los datos.');
      return;
    }
    this.ocupado.set(true);
    this.mfa.guardarPolitica(validada.valor).subscribe({
      next: nuevo => {
        this.ocupado.set(false);
        this.aplicar(nuevo);
        this.notificador.exito('Guardado.');
      },
      error: (fallo: unknown) => {
        this.ocupado.set(false);
        this.error.set(esErrorApi(fallo) ? fallo.mensaje : 'No pudimos guardar. Vuelve a intentarlo.');
      },
    });
  }

  private aplicar(r: ResumenPoliticaMfa): void {
    this.resumen.set(r);
    this.encendida.set(r.encendida);
    this.dia.set(r.exigidaDesde ?? '');
    this.roles.set([...r.roles]);
    this.error.set('');
  }
}

function mismosRoles(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every(rol => b.includes(rol));
}
