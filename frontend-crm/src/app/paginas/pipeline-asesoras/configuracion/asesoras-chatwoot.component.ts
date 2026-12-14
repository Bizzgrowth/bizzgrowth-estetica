import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import type { AsesorasChatwootVista } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { EquiposPipelineService } from './equipos.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/**
 * «Asesoras en Chatwoot» en la vista «Equipos» del Pipeline (`pipeline:administrar`): qué usuario de
 * Chatwoot es cada persona del CRM. La asignación de cada conversación vive en Chatwoot; con este vínculo el CRM la
 * copia al lead, y de ahí salen «Carga por asesora» y el nombre de la asesora en «Lo más urgente» del Dashboard.
 * Cada cambio se guarda al elegirlo.
 */
@Component({
  selector: 'app-asesoras-chatwoot',
  standalone: true,
  imports: [SELECTOR_CRM, IconoComponent, MatButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="crm-tarjeta ac" data-prueba="asesoras-chatwoot" aria-labelledby="ac-titulo">
      <header class="ac__cabecera">
        <div class="ac__textos">
          <h2 class="ac__titulo" id="ac-titulo">Asesoras en Chatwoot</h2>
          <p class="ac__nota">
            Elige el usuario de Chatwoot de cada persona. Así el lead queda con la asesora que tiene asignada su conversación en Chatwoot, y el
            Dashboard muestra la carga de cada una.
          </p>
        </div>
        @if (sugeridas().length > 1) {
          <button matButton="filled" type="button" data-prueba="vincular-sugeridas" [disabled]="guardando() !== null" (click)="vincularSugeridas()">
            <span class="boton"><app-icono nombre="conexiones" [tamanoIcono]="18" />Vincular las {{ sugeridas().length }} sugeridas</span>
          </button>
        }
      </header>
      @if (fallo(); as texto) {
        <p class="ac__aviso" role="alert" data-prueba="fallo-asesoras">
          <app-icono nombre="alerta" [tamanoIcono]="18" />
          <span>{{ texto }}</span>
        </p>
      } @else if (vista(); as v) {
        @if (v.chatwoot.error; as error) {
          <p class="ac__aviso" role="alert" data-prueba="chatwoot-sin-conexion">
            <app-icono nombre="alerta" [tamanoIcono]="18" />
            <span>No pudimos leer los usuarios de Chatwoot: {{ error }}</span>
          </p>
        }
        @if (v.usuarios.length === 0) {
          <p class="ac__nota">No hay personas usuarias activas en la cuenta.</p>
        } @else {
          <!-- QA #9 y #11: rejilla fluida de fichas (nombre arriba, selector a ancho completo) en lugar de una tabla
               con selectores de ancho fijo y la mitad derecha vacía; en el celular, una columna sin desbordar. -->
          <ul class="ac__rejilla" role="list">
            @for (u of v.usuarios; track u.usuarioId) {
              <li class="ac__ficha" data-prueba="fila-asesora" [attr.data-usuario]="u.usuarioId">
                <span class="ac__nombre" [id]="'ac-nombre-' + u.usuarioId">{{ u.nombre }}</span>
                <div class="campo__caja ac__caja">
                  <app-selector
                    class="campo__control campo__control--select"
                    data-prueba="usuario-chatwoot"
                    [valor]="u.chatwootUserId"
                    [aria-label]="'Usuario de Chatwoot de ' + u.nombre"
                    [disabled]="guardando() === u.usuarioId || (!v.chatwoot.conectado && u.chatwootUserId === null)"
                    (cambio)="elegir(u.usuarioId, $event)"
                  >
                    <app-opcion value="">Sin vincular</app-opcion>
                    @for (a of v.agentes; track a.id) {
                      <app-opcion [value]="a.id" [disabled]="ocupadoPorOtra(a.id, u.usuarioId)">
                        {{ a.nombre }}{{ ocupadoPorOtra(a.id, u.usuarioId) ? ' (ya vinculado)' : '' }}
                      </app-opcion>
                    }
                    @if (u.chatwootUserId !== null && !existeAgente(u.chatwootUserId)) {
                      <app-opcion [value]="u.chatwootUserId">Usuario {{ u.chatwootUserId }} (no está en Chatwoot)</app-opcion>
                    }
                  </app-selector>
                </div>
                @if (sugerido(u); as a) {
                  <button
                    matButton="outlined"
                    type="button"
                    class="ac__sugerido"
                    data-prueba="vincular-sugerido"
                    [disabled]="guardando() !== null"
                    [attr.aria-label]="'Vincular a ' + u.nombre + ' con ' + a.nombre"
                    (click)="vincular(u.usuarioId, a.id)"
                  >
                    <span class="boton">Vincular con {{ a.nombre }}</span>
                  </button>
                }
              </li>
            }
          </ul>
        }
        @if (sinPersona().length) {
          <p class="ac__nota" data-prueba="chatwoot-sin-persona">
            En Chatwoot y sin persona del CRM: {{ sinPersona().join(', ') }}. Si son asesoras, créales su usuario en «Usuarios» y vincúlalas aquí.
          </p>
        }
      } @else {
        <p class="ac__nota" role="status">Cargando…</p>
      }
    </section>
  `,
  styleUrl: './asesoras-chatwoot.component.scss',
})
export class AsesorasChatwootComponent implements OnInit {
  private servicio = inject(EquiposPipelineService);
  private notificador = inject(NotificadorService);

  readonly vista = signal<AsesorasChatwootVista | null>(null);
  readonly fallo = signal<string | null>(null);
  /** El usuario del CRM cuyo vínculo se está guardando. */
  readonly guardando = signal<string | null>(null);

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.servicio.asesorasChatwoot().subscribe({
      next: vista => {
        this.fallo.set(null);
        this.vista.set(vista);
      },
      error: (error: unknown) => this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar las asesoras.'),
    });
  }

  /** El usuario de Chatwoot ya es de otra persona: no se puede elegir dos veces. */
  ocupadoPorOtra(chatwootUserId: number, usuarioId: string): boolean {
    return (this.vista()?.usuarios ?? []).some(u => u.chatwootUserId === chatwootUserId && u.usuarioId !== usuarioId);
  }

  existeAgente(chatwootUserId: number): boolean {
    return (this.vista()?.agentes ?? []).some(a => a.id === chatwootUserId);
  }

  /** F5: las personas sin vincular con un usuario de Chatwoot que parece ser el suyo (mismo correo o nombre). */
  readonly sugeridas = computed(() =>
    (this.vista()?.usuarios ?? []).filter(u => u.chatwootUserId === null && u.sugeridoId != null && this.existeAgente(u.sugeridoId)),
  );

  /** Usuarios de Chatwoot que no son de ninguna persona del CRM (para que se vean los dos lados). */
  readonly sinPersona = computed(() => {
    const v = this.vista();
    if (!v) return [];
    const usados = new Set(v.usuarios.map(u => u.chatwootUserId));
    return v.agentes.filter(a => !usados.has(a.id)).map(a => a.nombre);
  });

  sugerido(u: AsesorasChatwootVista['usuarios'][number]): AsesorasChatwootVista['agentes'][number] | null {
    if (u.chatwootUserId !== null || u.sugeridoId == null || this.ocupadoPorOtra(u.sugeridoId, u.usuarioId)) return null;
    return this.vista()?.agentes.find(a => a.id === u.sugeridoId) ?? null;
  }

  /** Todas las sugeridas, una tras otra (cada una con su guardado y su auditoría). */
  vincularSugeridas(): void {
    const pendientes = this.sugeridas().map(u => ({ usuarioId: u.usuarioId, chatwootUserId: u.sugeridoId as number }));
    const siguiente = (): void => {
      const p = pendientes.shift();
      if (p) this.vincular(p.usuarioId, p.chatwootUserId, siguiente);
    };
    siguiente();
  }

  elegir(usuarioId: string, crudo: string): void {
    this.vincular(usuarioId, crudo === '' ? null : Number(crudo));
  }

  vincular(usuarioId: string, chatwootUserId: number | null, despues?: () => void): void {
    this.guardando.set(usuarioId);
    this.servicio.vincularAsesora(usuarioId, chatwootUserId).subscribe({
      next: r => {
        this.guardando.set(null);
        this.vista.update(v => (v ? { ...v, usuarios: v.usuarios.map(u => (u.usuarioId === r.usuarioId ? { ...u, chatwootUserId: r.chatwootUserId } : u)) } : v));
        const nombre = this.vista()?.usuarios.find(u => u.usuarioId === usuarioId)?.nombre ?? 'La persona';
        this.notificador.exito(r.chatwootUserId === null ? `${nombre} ya no tiene usuario de Chatwoot.` : `Guardado el usuario de Chatwoot de ${nombre}.`);
        despues?.();
      },
      error: (error: unknown) => {
        this.guardando.set(null);
        this.notificador.error(error, 'No pudimos guardar el usuario de Chatwoot.');
        // Vuelve a lo que dice el servidor.
        this.cargar();
      },
    });
  }
}
