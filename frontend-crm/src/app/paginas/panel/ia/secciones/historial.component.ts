import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { CLAVES_SECCION_IA, TIPOS_ELEMENTO_IA, type VersionIaResumen } from '@bizzgrowth-crm/contratos';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import {
  ConfirmarDialogComponent,
  type DatosConfirmar,
} from '../../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { MaestroDetalleIaComponent } from '../comun/maestro-detalle-ia.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { fechaHoraNegocio } from '../../../../core/shared/utilidades/formato';
import { IaApi } from '../ia-api';
import { tituloCampo, tituloSeccion } from '../ia-secciones';
import { IaEstado } from '../ia-estado.service';
import type { EventoHistorialIa, VersionIaDetalle } from '../vistas-ia';
import { cambiosHistorialIa, notaVersionIa, tramosPorActor } from './historial-texto';

/**
 * Historial de versiones: cada publicación, con su nota, quién y
 * cuándo, y si fue una restauración, de qué versión vino. Se puede ver qué
 * decía cada una y copiarla al borrador para volver a publicarla. Debajo, los
 * cambios recientes del borrador.
 */
@Component({
  selector: 'app-historial-ia',
  standalone: true,
  imports: [MaestroDetalleIaComponent, CabeceraPaginaComponent, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <app-cabecera-pagina titulo="Historial de versiones" descripcion="Cada vez que se publica queda una versión. Puedes ver qué decía y volver a cualquiera: se copia al borrador y aplica cuando la publiques." />
    <div class="ia-pagina" data-prueba="historial">
      @if (error(); as e) {
        <p class="ia-banda ia-banda--error" role="alert"><app-icono nombre="error" [tamanoIcono]="16" /><span>{{ e }}</span></p>
      }
      <app-maestro-detalle-ia [abierto]="!!detalle()" textoVacio="Elige una versión para ver qué decía." (cerrar)="detalle.set(null)">
        <section class="crm-tarjeta ia-tarjeta ia-maestra" aria-labelledby="ia-hist-versiones">
          <h2 id="ia-hist-versiones" class="ia-tarjeta__titulo">Versiones publicadas</h2>
          <div class="ia-maestra__desplazable">
          <!-- QA (3): las versiones seguidas de quien las publicó, bajo un solo rótulo; la nota, una sola vez (aquí). -->
          @for (tramo of tramos(); track $index) {
            @if (tramo.actor) {
              <p class="ia-tramo" data-tramo>{{ tramo.actor }} · {{ rotuloTramo(tramo.versiones) }}</p>
            }
            <ul class="ia-lista">
              @for (v of tramo.versiones; track v.version) {
                <li class="ia-fila" [class.ia-fila--activa]="detalle()?.version === v.version" [attr.data-version]="v.version">
                  <button type="button" class="ia-boton-fila" (click)="ver(v)">
                    <span class="ia-fila__cuerpo">
                      <span class="ia-fila__titulo">
                        Versión {{ v.version }}
                        @if (v.version === publicada()) { <span class="ia-chip ia-chip--exito">En uso</span> }
                        @if (v.origen === 'restauracion') { <span class="ia-chip" data-restaurada>Restaurada de la versión {{ v.restauradaDe }}</span> }
                      </span>
                      <span class="ia-fila__resumen">{{ fecha(v.publicadaEn) }}</span>
                      @if (nota(v.nota); as n) { <span class="ia-fila__resumen" data-nota>Nota: {{ n }}</span> }
                    </span>
                  </button>
                </li>
              }
            </ul>
          } @empty {
            <p class="ia-suave">{{ cargando() ? 'Cargando…' : 'Todavía no se ha publicado ninguna versión.' }}</p>
          }
          </div>
        </section>

        <ng-template #detalleIa>
        @if (detalle(); as d) {
          <section class="crm-tarjeta ia-tarjeta ia-editor" aria-labelledby="ia-hist-detalle" data-detalle-version>
            <div class="ia-editor__cabeza">
              <h2 id="ia-hist-detalle" class="ia-tarjeta__titulo">Qué decía la versión {{ d.version }}</h2>
              <button type="button" class="ia-icono-boton" aria-label="Cerrar" data-cerrar-detalle (click)="detalle.set(null)"><app-icono nombre="cerrar" [tamanoIcono]="16" /></button>
            </div>
            <ul class="ia-detalles">
              @for (s of resumenDetalle(); track $index) {
                <li><strong>{{ s.titulo }}:</strong> {{ s.texto }}</li>
              }
            </ul>
            @if (estado.permisos().gestionar) {
              <div class="ia-acciones">
                <button type="button" class="ia-boton ia-boton--primario" data-restaurar [disabled]="restaurando()" (click)="restaurar(d.version)">Volver a esta versión</button>
              </div>
            }
          </section>
        }
        </ng-template>
      </app-maestro-detalle-ia>

      <section class="crm-tarjeta ia-tarjeta" aria-labelledby="ia-hist-cambios" data-cambios-recientes>
        <h2 id="ia-hist-cambios" class="ia-tarjeta__titulo">Cambios recientes</h2>
        <p class="ia-suave">Lo que se cambió en la configuración de la IA. Las consultas y las pruebas no salen aquí.</p>
        <ul class="ia-lista">
          @for (c of cambios(); track $index) {
            <li class="ia-fila" data-cambio>
              <span class="ia-fila__cuerpo">
                <span class="ia-fila__titulo">
                  {{ c.texto }}
                  @if (c.veces > 1) { <span class="ia-chip" data-veces>{{ c.veces }} veces</span> }
                </span>
                <span class="ia-fila__resumen ia-fila__resumen--libre">{{ fecha(c.ocurridoEn) }}{{ c.actor ? ' · ' + c.actor : '' }}</span>
                @if (c.detalle) { <span class="ia-fila__resumen ia-fila__resumen--libre" data-detalle-cambio>{{ c.detalle }}</span> }
              </span>
            </li>
          } @empty {
            <li><p class="ia-suave">Sin cambios registrados.</p></li>
          }
        </ul>
      </section>
    </div>
  `,
})
export class HistorialIaComponent {
  private api = inject(IaApi);
  readonly estado = inject(IaEstado);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);

  readonly fecha = fechaHoraNegocio;
  readonly versiones = signal<VersionIaResumen[]>([]);
  /** Las versiones, juntas por quien las publicó seguidas. */
  readonly tramos = computed(() => tramosPorActor(this.versiones()));
  readonly eventos = signal<EventoHistorialIa[]>([]);
  /** Los cambios en frases, sin consultas ni pruebas y con los iguales seguidos juntos. */
  readonly cambios = computed(() => cambiosHistorialIa(this.eventos()));
  readonly detalle = signal<VersionIaDetalle | null>(null);
  readonly cargando = signal(true);
  readonly error = signal<string | null>(null);
  readonly restaurando = signal(false);
  readonly publicada = computed(() => this.estado.resumen()?.publicada.version ?? 0);

  readonly resumenDetalle = computed(() => {
    const d = this.detalle();
    if (!d) return [];
    const salida: { titulo: string; texto: string }[] = [];
    for (const clave of CLAVES_SECCION_IA) {
      const v = d.contenido.documento[clave];
      const propios = v ? Object.entries(v).filter(([, x]) => x !== null).map(([k]) => tituloCampo(k)) : [];
      salida.push({ titulo: tituloSeccion(clave), texto: propios.length ? `propio en ${propios.join(', ')}` : 'todo por defecto' });
    }
    for (const tipo of TIPOS_ELEMENTO_IA) {
      const filas = d.contenido.elementos.filter(e => e.tipo === tipo);
      const apagados = filas.filter(f => !f.activo).length;
      salida.push({ titulo: tituloSeccion(tipo), texto: filas.length ? `${filas.length} cambiados o agregados${apagados ? `, ${apagados} desactivados` : ''}` : 'todo por defecto' });
    }
    return salida;
  });

  constructor() {
    this.cargar();
  }

  cargar(): void {
    this.api.versiones().subscribe({
      next: r => {
        this.versiones.set(r.items);
        this.cargando.set(false);
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.error.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar las versiones. Vuelve a intentarlo en un momento.');
      },
    });
    this.api.historial().subscribe({ next: r => this.eventos.set(r.items), error: () => undefined });
  }

  ver(v: VersionIaResumen): void {
    this.api.version(v.version).subscribe({
      next: d => this.detalle.set(d),
      error: (e: unknown) => this.notificador.error(e, 'No pudimos abrir esa versión. Vuelve a intentarlo en un momento.'),
    });
  }

  /** La nota de una versión, sin las referencias de trabajo («», «[VERIFICAR]», «(migración 071)»). */
  nota(texto: string | null): string {
    return notaVersionIa(texto);
  }

  /** «versión 6» o «versiones 4 a 6» (llegan de la más nueva a la más vieja). */
  rotuloTramo(versiones: readonly VersionIaResumen[]): string {
    if (versiones.length === 1) return `versión ${versiones[0]!.version}`;
    const numeros = versiones.map(v => v.version);
    return `versiones ${Math.min(...numeros)} a ${Math.max(...numeros)}`;
  }

  restaurar(version: number): void {
    const datos: DatosConfirmar = {
      titulo: `Volver a la versión ${version}`,
      mensaje: 'Se copia al borrador y reemplaza lo que haya sin publicar. La IA no cambia hasta que la publiques.',
      // Con cambios sin publicar, se pierden: confirmación en rojo y dicho en palabras.
      ...(this.estado.hayCambios()
        ? { detalle: 'Se pierden los cambios del borrador que no se han publicado. Las versiones publicadas siguen en el historial.', destructivo: true }
        : {}),
      textoConfirmar: 'Copiar al borrador',
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe(confirmado => {
        if (!confirmado) return;
        this.restaurando.set(true);
        this.api.restaurar(version, this.estado.revision()).subscribe({
          next: () => {
            this.restaurando.set(false);
            this.estado.borradorReemplazado();
            this.api.historial().subscribe({ next: r => this.eventos.set(r.items), error: () => undefined });
            this.notificador.exito(`La versión ${version} quedó en el borrador. Publícala para que la IA la use.`);
          },
          error: (e: unknown) => {
            this.restaurando.set(false);
            if (esErrorApi(e) && e.estado === 409) {
              this.estado.cargar();
              this.notificador.aviso('Otra persona cambió el borrador. Inténtalo de nuevo.');
            } else this.notificador.error(e, 'No pudimos volver a esa versión. Vuelve a intentarlo en un momento.');
          },
        });
      });
  }
}
