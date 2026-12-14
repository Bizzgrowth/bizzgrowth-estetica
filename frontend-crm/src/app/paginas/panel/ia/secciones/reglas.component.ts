import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import {
  ConfirmarDialogComponent,
  type DatosConfirmar,
} from '../../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { ModoIaComponent } from '../comun/avisos-ia.component';
import { CampoTextoIaComponent } from '../comun/campo-texto-ia.component';
import { IaApi } from '../ia-api';
import { IaEstado } from '../ia-estado.service';
import type { ReglaIa } from '../vistas-ia';

const LIMITE_REGLA = { min: 10, max: 600 } as const;

/**
 * Reglas de negocio: la tabla de siempre (`reglas_agente`), que
 * el agente consulta en vivo y que aplica al instante, sin borrador. Las
 * cuatro obligatorias por contrato se editan pero no se apagan ni se borran.
 */
@Component({
  selector: 'app-reglas-ia',
  standalone: true,
  imports: [IconoComponent, ModoIaComponent, CampoTextoIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <section class="crm-tarjeta ia-tarjeta" aria-labelledby="ia-reglas-titulo" data-prueba="reglas">
      <div class="ia-tarjeta__cabeza">
        <div class="ia-tarjeta__titulos">
          <h2 id="ia-reglas-titulo" class="ia-tarjeta__titulo">Reglas de negocio</h2>
          <p class="ia-suave">Reglas cortas que la IA siempre respeta. Las obligatorias no se apagan.</p>
        </div>
      </div>
      <app-modo-ia modo="consulta-inmediato" />

      @if (error(); as e) {
        <p class="ia-banda ia-banda--error" role="alert"><app-icono nombre="error" [tamanoIcono]="16" /><span>{{ e }}</span></p>
      }

      <ul class="ia-lista">
        @for (r of reglas(); track r.id) {
          <li class="ia-fila" [class.ia-fila--apagada]="!r.activa" [attr.data-regla]="r.id">
            @if (editando() === r.id) {
              <div class="ia-fila__cuerpo">
                <app-campo-texto-ia
                  [id]="'ia-regla-' + r.id"
                  etiqueta="Texto de la regla"
                  [valor]="texto()"
                  [min]="limite.min"
                  [max]="limite.max"
                  [filas]="3"
                  (cambio)="texto.set($event)"
                />
                <div class="ia-acciones">
                  <button type="button" class="ia-boton ia-boton--chico" (click)="editando.set(null)">Cancelar</button>
                  <button type="button" class="ia-boton ia-boton--chico ia-boton--primario" data-guardar-regla [disabled]="!textoValido() || ocupado()" (click)="guardarTexto(r)">Guardar</button>
                </div>
              </div>
            } @else {
              <div class="ia-fila__cuerpo">
                <span class="ia-fila__titulo">
                  {{ r.texto }}
                </span>
                <span class="ia-acciones ia-acciones--izquierda">
                  @if (r.bloqueada) {
                    <span class="ia-chip ia-chip--acento" data-obligatoria>
                      <app-icono nombre="candado" [tamanoIcono]="12" /> Obligatoria
                    </span>
                  }
                  @if (!r.activa) {
                    <span class="ia-chip">Apagada</span>
                  }
                </span>
              </div>
              @if (puedeEditar()) {
                <span class="ia-fila__acciones">
                  <button type="button" class="ia-icono-boton" [attr.aria-label]="'Editar la regla'" data-editar-regla (click)="editar(r)">
                    <app-icono nombre="editar" [tamanoIcono]="16" />
                  </button>
                  @if (!r.bloqueada) {
                    <button type="button" class="ia-boton ia-boton--chico" [attr.data-alternar-regla]="r.id" [disabled]="ocupado()" (click)="alternar(r)">
                      {{ r.activa ? 'Apagar' : 'Encender' }}
                    </button>
                    <button type="button" class="ia-icono-boton" [attr.aria-label]="'Eliminar la regla'" [attr.data-borrar-regla]="r.id" [disabled]="ocupado()" (click)="borrar(r)">
                      <app-icono nombre="eliminar" [tamanoIcono]="16" />
                    </button>
                  }
                </span>
              }
            }
          </li>
        } @empty {
          <li class="ia-suave">{{ cargando() ? 'Cargando las reglas…' : 'No hay reglas.' }}</li>
        }
      </ul>

      @if (puedeEditar()) {
        <div class="ia-nueva" data-nueva-regla>
          <app-campo-texto-ia
            id="ia-regla-nueva"
            etiqueta="Agregar una regla"
            placeholder="Por ejemplo: «No se agendan servicios los domingos.»"
            [valor]="nueva()"
            [min]="limite.min"
            [max]="limite.max"
            [filas]="2"
            (cambio)="nueva.set($event)"
          />
          <div class="ia-acciones">
            <button type="button" class="ia-boton ia-boton--primario" data-agregar-regla [disabled]="!nuevaValida() || ocupado()" (click)="agregar()">Agregar regla</button>
          </div>
        </div>
      }
    </section>
  `,
})
export class ReglasIaComponent {
  private api = inject(IaApi);
  private estado = inject(IaEstado);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);

  readonly limite = LIMITE_REGLA;
  readonly reglas = signal<ReglaIa[]>([]);
  readonly cargando = signal(true);
  readonly error = signal<string | null>(null);
  readonly ocupado = signal(false);
  readonly editando = signal<string | null>(null);
  readonly texto = signal('');
  readonly nueva = signal('');

  readonly puedeEditar = computed(() => this.estado.permisos().gestionar);
  readonly textoValido = computed(() => this.valida(this.texto()));
  readonly nuevaValida = computed(() => this.valida(this.nueva()));

  constructor() {
    this.cargar();
  }

  private valida(texto: string): boolean {
    const largo = texto.trim().length;
    return largo >= LIMITE_REGLA.min && largo <= LIMITE_REGLA.max;
  }

  cargar(): void {
    this.api.reglas().subscribe({
      next: r => {
        this.reglas.set(r.reglas);
        this.cargando.set(false);
        this.error.set(null);
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.error.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar las reglas.');
      },
    });
  }

  editar(r: ReglaIa): void {
    this.editando.set(r.id);
    this.texto.set(r.texto);
  }

  guardarTexto(r: ReglaIa): void {
    this.cambiar(r, { texto: this.texto().trim() }, 'Regla actualizada. La IA la usa desde su siguiente respuesta.', () => this.editando.set(null));
  }

  /** Encender es directo; apagar pregunta antes (se deshace con «Encender», así que sin rojo). */
  alternar(r: ReglaIa): void {
    if (!r.activa) {
      this.cambiar(r, { activa: true }, 'Regla encendida.');
      return;
    }
    const datos: DatosConfirmar = {
      titulo: 'Apagar la regla',
      mensaje: 'La IA deja de seguirla desde su siguiente respuesta. La regla queda guardada en la lista y la vuelves a encender cuando quieras.',
      detalle: r.texto,
      textoConfirmar: 'Apagar',
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe(confirmado => {
        if (confirmado) this.cambiar(r, { activa: false }, 'Regla apagada.');
      });
  }

  private cambiar(r: ReglaIa, cambios: Partial<Pick<ReglaIa, 'texto' | 'activa'>>, exito: string, despues?: () => void): void {
    this.ocupado.set(true);
    this.api.editarRegla(r.id, cambios).subscribe({
      next: nueva => {
        this.ocupado.set(false);
        this.reglas.update(lista => lista.map(x => (x.id === r.id ? nueva : x)));
        this.notificador.exito(exito);
        despues?.();
      },
      error: (e: unknown) => {
        this.ocupado.set(false);
        this.notificador.error(e, 'No pudimos cambiar la regla. Vuelve a intentarlo en un momento.');
      },
    });
  }

  agregar(): void {
    this.ocupado.set(true);
    this.api.crearRegla(this.nueva().trim()).subscribe({
      next: regla => {
        this.ocupado.set(false);
        this.reglas.update(lista => [...lista, regla]);
        this.nueva.set('');
        this.notificador.exito('Regla agregada. La IA la usa desde su siguiente respuesta.');
      },
      error: (e: unknown) => {
        this.ocupado.set(false);
        this.notificador.error(e, 'No pudimos agregar la regla. Vuelve a intentarlo en un momento.');
      },
    });
  }

  borrar(r: ReglaIa): void {
    const datos: DatosConfirmar = {
      titulo: 'Eliminar la regla',
      mensaje: 'La IA deja de usarla desde su siguiente respuesta y la regla se borra de la lista. Si solo quieres pausarla, usa «Apagar».',
      detalle: r.texto,
      textoConfirmar: 'Eliminar',
      destructivo: true,
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe(confirmado => {
        if (!confirmado) return;
        this.ocupado.set(true);
        this.api.borrarRegla(r.id).subscribe({
          next: () => {
            this.ocupado.set(false);
            this.reglas.update(lista => lista.filter(x => x.id !== r.id));
            this.notificador.exito('Regla eliminada.');
          },
          error: (e: unknown) => {
            this.ocupado.set(false);
            this.notificador.error(e, 'No pudimos eliminar la regla. Vuelve a intentarlo en un momento.');
          },
        });
      });
  }
}
