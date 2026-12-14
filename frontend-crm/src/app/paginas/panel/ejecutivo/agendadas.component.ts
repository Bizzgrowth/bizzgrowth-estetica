import { ChangeDetectionStrategy, Component, Injectable, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import type { Observable } from 'rxjs';
import { NOMBRE_FUENTE_AGENDADA, QUIEN_IA, type AbonoCita, type AgendadaFila, type AgendadasVista } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { recurso } from '../../../core/shared/datos/recurso';
import { ApiService } from '../../../core/shared/services/api.service';
import { fechaNegocio, fechaHoraNegocio, horaNegocio, hoyNegocio, pesos, desfaseNegocio } from '../../../core/shared/utilidades/formato';
import { csvAgendadas } from './agendadas';
import { BarrasComponent, type Barra } from './barras.component';
import { EnvioAgendadasComponent } from './envio-agendadas.component';

/** `GET /api/ejecutivo/agendadas` (`panel:ejecutivo`, como la página). */
@Injectable({ providedIn: 'root' })
export class AgendadasService {
  private api = inject(ApiService);

  leer(desde: string, hasta: string, linea: string, quien: string): Observable<AgendadasVista> {
    return this.api.get<AgendadasVista>('ejecutivo/agendadas', { desde, hasta, linea, quien });
  }
}

/**
 * «Agendadas hoy», en Supervisión: las asesorías agendadas del día (o del rango), con quién las agendó, la cita, el
 * profesional, el abono y la hora en que se agendaron; totales, filtros por línea y por quién agendó, y CSV. Se
 * actualiza sola cada minuto.
 */
@Component({
  selector: 'app-agendadas',
  standalone: true,
  imports: [SELECTOR_CRM, FormsModule, IconoComponent, TranslateModule, EnvioAgendadasComponent, BarrasComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './agendadas.component.scss',
  template: `
    <section class="crm-tarjeta ag" aria-labelledby="ag-titulo" data-agendadas>
      <header class="ag__cabecera">
        <div class="ag__textos">
          <h2 class="ag__titulo" id="ag-titulo">{{ titulo() }}</h2>
          @if (vista()?.definicion; as definicion) {
            <details class="ag__definicion">
              <summary>¿Qué cuenta como agendada?</summary>
              <p class="ag__ayuda" data-ag-definicion>{{ definicion }}</p>
            </details>
          }
        </div>
        <button type="button" class="ag__boton" (click)="descargar()" [disabled]="!vista()" data-ag-csv>
          <app-icono nombre="descargar" [tamanoIcono]="16" /> Descargar CSV
        </button>
      </header>

      <form class="ag__filtros crm-form-rejilla crm-form-rejilla--filtros" (submit)="$event.preventDefault()">
        <div class="campo">
          <label class="campo__etiqueta" for="ag-desde">Desde</label>
          <div class="campo__caja">
            <input id="ag-desde" class="campo__control" type="date" name="desde" [ngModel]="desde()" (ngModelChange)="cambiarDesde($event)" [max]="hoy" data-ag-desde />
          </div>
        </div>
        <div class="campo">
          <label class="campo__etiqueta" for="ag-hasta">Hasta</label>
          <div class="campo__caja">
            <input id="ag-hasta" class="campo__control" type="date" name="hasta" [ngModel]="hasta()" (ngModelChange)="cambiarHasta($event)" [min]="desde()" [max]="hoy" data-ag-hasta />
          </div>
        </div>
        <div class="campo">
          <label class="campo__etiqueta" for="ag-linea">Línea</label>
          <div class="campo__caja">
            <app-selector id="ag-linea" class="campo__control campo__control--select" name="linea" [ngModel]="linea()" (ngModelChange)="linea.set($event)" data-ag-linea>
              <app-opcion value="">Todas</app-opcion>
              @for (o of vista()?.opcionesLinea ?? []; track o.valor) {
                <app-opcion [value]="o.valor">{{ o.nombre }}</app-opcion>
              }
            </app-selector>
          </div>
        </div>
        <div class="campo">
          <label class="campo__etiqueta" for="ag-quien">Quién agendó</label>
          <div class="campo__caja">
            <app-selector id="ag-quien" class="campo__control campo__control--select" name="quien" [ngModel]="quien()" (ngModelChange)="quien.set($event)" data-ag-quien>
              <app-opcion value="">Todos</app-opcion>
              @for (o of vista()?.opcionesQuien ?? []; track o.valor) {
                <app-opcion [value]="o.valor">{{ o.nombre }}</app-opcion>
              }
            </app-selector>
          </div>
        </div>
      </form>

      <div class="ag__cuerpo">
        @if (fallo()) {
          <p class="ag__aviso" role="status" data-ag-fallo>
            <app-icono nombre="error" [tamanoIcono]="16" /><span>No pudimos traer la lista. Revisa las fechas o vuelve a intentarlo en un momento.</span>
          </p>
        } @else if (vista(); as v) {
          @if (v.aviso) {
            <p class="ag__aviso" role="status" data-ag-aviso><app-icono nombre="alerta" [tamanoIcono]="16" /><span>{{ v.aviso }}</span></p>
          }
          <dl class="ag__cifras" data-ag-totales>
            <div class="ag__cifra" data-ag-total><dt>Agendadas</dt><dd class="crm-cifra">{{ v.totales.agendadas }}</dd></div>
            <div class="ag__cifra" data-ag-ia><dt>Por la IA</dt><dd class="crm-cifra">{{ v.totales.porIa }}</dd></div>
            <div class="ag__cifra" data-ag-equipo><dt>Por el equipo</dt><dd class="crm-cifra">{{ v.totales.porPersonas }}</dd></div>
            <div class="ag__cifra" data-ag-abono>
              <dt>Con abono</dt>
              <dd class="crm-cifra">{{ v.totales.conAbono }}</dd>
              @if (v.totales.abonadoCop > 0) {
                <dd class="ag__nota">{{ dinero(v.totales.abonadoCop) }}</dd>
              }
            </div>
          </dl>
          @if (v.totales.porQuien.length > 0) {
            <app-barras class="ag__reparto" titulo="Por quién agendó" [barras]="porQuien()" data-ag-por-quien />
          }

          @if (v.filas.length === 0) {
            <p class="ag__ayuda" data-ag-vacio>No hay asesorías agendadas con estos filtros.</p>
          } @else {
            <table class="ag__tabla" data-ag-tabla>
              <thead>
                <tr>
                  <th scope="col">Agendada</th>
                  <th scope="col">Cliente</th>
                  <th scope="col">Quién agendó</th>
                  <th scope="col">Cita</th>
                  <th scope="col">Profesional</th>
                  <th scope="col">Abono</th>
                  <th scope="col">Línea</th>
                </tr>
              </thead>
              <tbody>
                @for (f of v.filas; track f.clave) {
                  <tr data-ag-fila [attr.data-quien]="f.quienId ?? 'sin-dato'">
                    <td data-etiqueta="Agendada" class="ag__corta"><span>{{ momento(f.agendadaEn) }}</span></td>
                    <td data-etiqueta="Cliente">
                      <span>
                        <span class="ag__cliente">{{ f.cliente ?? 'Sin ficha' }}</span>
                        <small class="ag__nota">{{ fuentes(f) }}</small>
                      </span>
                    </td>
                    <td data-etiqueta="Quién agendó">
                      <span>
                        {{ f.quien }}
                        @if (f.confirmoNombre) {
                          <small class="ag__nota">Confirmó {{ f.confirmoNombre }}</small>
                        }
                      </span>
                    </td>
                    <td data-etiqueta="Cita"><span>{{ f.citaInicio ? fechaHora(f.citaInicio) : '—' }}</span></td>
                    <td data-etiqueta="Profesional"><span>{{ f.profesional ?? '—' }}</span></td>
                    <td data-etiqueta="Abono" [attr.data-abono]="f.abono ?? 'sin-dato'">
                      <span>
                        @if (f.abono) {
                          {{ 'AGENDADAS.ABONO.' + f.abono.toUpperCase() | translate }}
                          @if (f.abonadoCop > 0) {
                            <small class="ag__nota">{{ dinero(f.abonadoCop) }}</small>
                          }
                        } @else {
                          —
                        }
                      </span>
                    </td>
                    <td data-etiqueta="Línea" class="ag__corta"><span>{{ f.lineaNombre ?? '—' }}</span></td>
                  </tr>
                }
              </tbody>
            </table>
          }
          <p class="ag__ayuda">
            @if (v.valorAsesoriaCop) {
              Valor de la asesoría: {{ dinero(v.valorAsesoriaCop) }}.
            }
            Se actualiza sola cada minuto · última lectura: {{ fechaHora(v.calculadoEn) }}
          </p>
        } @else {
          <p class="ag__ayuda">Cargando…</p>
        }
      </div>
      <app-envio-agendadas />
    </section>
  `,
})
export class AgendadasComponent {
  private servicio = inject(AgendadasService);
  private traductor = inject(TranslateService);

  readonly hoy = hoyNegocio();
  readonly desde = signal(this.hoy);
  readonly hasta = signal(this.hoy);
  readonly linea = signal('');
  readonly quien = signal('');

  private readonly lectura = recurso(
    () => `ejecutivo:agendadas:${this.desde()}:${this.hasta()}:${this.linea()}:${this.quien()}`,
    () => this.servicio.leer(this.desde(), this.hasta(), this.linea(), this.quien()),
  );
  readonly vista = computed(() => this.lectura.datos());
  readonly fallo = computed(() => this.lectura.error() !== null && !this.lectura.tieneDatos());
  /** Una barra por quien agendó: la IA en verde, cada persona en azul. */
  readonly porQuien = computed<Barra[]>(() =>
    (this.vista()?.totales.porQuien ?? []).map(c => ({ clave: c.valor, etiqueta: c.nombre, valor: c.total, tono: c.valor === QUIEN_IA ? 'exito' : 'acento' })),
  );
  readonly unDia = computed(() => this.desde() === this.hasta());
  readonly titulo = computed(() => {
    if (this.unDia()) return this.desde() === this.hoy ? 'Agendadas hoy' : `Agendadas el ${this.dia(this.desde())}`;
    return `Agendadas del ${this.dia(this.desde())} al ${this.dia(this.hasta())}`;
  });

  cambiarDesde(valor: string): void {
    if (!valor) return;
    this.desde.set(valor);
    if (this.hasta() < valor) this.hasta.set(valor);
  }
  cambiarHasta(valor: string): void {
    if (!valor) return;
    this.hasta.set(valor);
    if (this.desde() > valor) this.desde.set(valor);
  }

  /** La hora si se mira un solo día; con un rango, también la fecha. */
  momento(iso: string): string {
    return this.unDia() ? horaNegocio(iso) : fechaHoraNegocio(iso);
  }
  fechaHora(iso: string): string {
    return fechaHoraNegocio(iso);
  }
  dinero(valor: number): string {
    return pesos(valor);
  }
  fuentes(f: AgendadaFila): string {
    return f.fuentes.map(x => NOMBRE_FUENTE_AGENDADA[x]).join(' · ');
  }
  private dia(clave: string): string {
    return fechaNegocio(`${clave}T12:00:00${desfaseNegocio(clave, '12:00')}`);
  }
  private nombreAbono(abono: AbonoCita): string {
    return this.traductor.instant(`AGENDADAS.ABONO.${abono.toUpperCase()}`) as string;
  }

  /** Descarga lo que se ve en pantalla (el mismo rango y los mismos filtros). */
  descargar(): void {
    const v = this.vista();
    if (!v) return;
    const nombreFiltro = (valor: string, opciones: readonly { valor: string; nombre: string }[], todos: string) =>
      valor === '' ? todos : (opciones.find(o => o.valor === valor)?.nombre ?? valor);
    const csv = csvAgendadas(v, a => this.nombreAbono(a), {
      linea: nombreFiltro(v.linea, v.opcionesLinea, 'Todas'),
      quien: nombreFiltro(v.quien, v.opcionesQuien, 'Todos'),
    });
    const enlace = document.createElement('a');
    enlace.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    enlace.download = v.desde === v.hasta ? `agendadas-${v.desde}.csv` : `agendadas-${v.desde}-a-${v.hasta}.csv`;
    enlace.click();
    URL.revokeObjectURL(enlace.href);
  }
}
