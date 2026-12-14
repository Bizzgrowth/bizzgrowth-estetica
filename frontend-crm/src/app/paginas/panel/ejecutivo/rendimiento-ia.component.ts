import { ChangeDetectionStrategy, Component, Injectable, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Observable } from 'rxjs';
import { LINEAS_RENDIMIENTO_IA, NOMBRE_LINEA_RENDIMIENTO_IA, type LineaRendimientoIa, type RendimientoIaVista } from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { recurso } from '../../../core/shared/datos/recurso';
import { ApiService } from '../../../core/shared/services/api.service';
import { fechaNegocio, fechaHoraNegocio, hoyNegocio, sumarDias, desfaseNegocio } from '../../../core/shared/utilidades/formato';
import { csvRendimiento, numero } from './rendimiento-ia';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { BarrasComponent, type Barra } from './barras.component';

/** `GET /api/ejecutivo/rendimiento-ia` (`panel:ejecutivo`, como la página). */
@Injectable({ providedIn: 'root' })
export class RendimientoIaService {
  private api = inject(ApiService);

  leer(desde: string, hasta: string, linea: LineaRendimientoIa): Observable<RendimientoIaVista> {
    return this.api.get<RendimientoIaVista>('ejecutivo/rendimiento-ia', { desde, hasta, linea });
  }
}

/**
 * «Rendimiento de la IA y del equipo», en Supervisión. Tres cifras grandes (atendido solo por la IA, con asesoría
 * agendada, pasaron al equipo); en barras, quién agendó (la IA sola, con una persona o una persona), por qué la IA pasa
 * conversaciones al equipo y las asesorías de la IA y de cada asesora. El comparativo completo y las tablas por
 * semana, línea y día van plegados. Las líneas sin IA se eligen aparte. Filtros de fechas y línea y descarga en CSV.
 * Sin texto de conversaciones.
 */
@Component({
  selector: 'app-rendimiento-ia',
  standalone: true,
  imports: [SELECTOR_CRM, FormsModule, AyudaComponent, IconoComponent, BarrasComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './rendimiento-ia.component.scss',
  template: `
    <section class="crm-tarjeta ri" aria-labelledby="ri-titulo" data-rendimiento-ia>
      <header class="ri__cabecera">
        <h2 class="ri__titulo" id="ri-titulo">Rendimiento de la IA y del equipo</h2>
        <button type="button" class="ri__boton" (click)="descargar()" [disabled]="!vista()?.disponible" data-ri-csv>
          <app-icono nombre="descargar" [tamanoIcono]="16" /> Descargar CSV
        </button>
      </header>

      <form class="ri__filtros crm-form-rejilla crm-form-rejilla--filtros" (submit)="$event.preventDefault()">
        <div class="campo">
          <label class="campo__etiqueta" for="ri-desde">Desde</label>
          <div class="campo__caja">
            <input id="ri-desde" class="campo__control" type="date" name="desde" [ngModel]="desde()" (ngModelChange)="desde.set($event)" [max]="hasta()" data-ri-desde />
          </div>
        </div>
        <div class="campo">
          <label class="campo__etiqueta" for="ri-hasta">Hasta</label>
          <div class="campo__caja">
            <input id="ri-hasta" class="campo__control" type="date" name="hasta" [ngModel]="hasta()" (ngModelChange)="hasta.set($event)" [min]="desde()" [max]="hoy" data-ri-hasta />
          </div>
        </div>
        <div class="campo">
          <label class="campo__etiqueta" for="ri-linea">Línea</label>
          <div class="campo__caja">
            <app-selector id="ri-linea" class="campo__control campo__control--select" name="linea" [ngModel]="linea()" (ngModelChange)="linea.set($event)" data-ri-linea>
              @for (l of lineas; track l) {
                <app-opcion [value]="l">{{ nombreLinea(l) }}</app-opcion>
              }
            </app-selector>
          </div>
        </div>
      </form>

      <div class="ri__cuerpo">
        @if (fallo()) {
          <p class="ri__aviso" role="status" data-ri-fallo>
            <app-icono nombre="error" [tamanoIcono]="16" /><span>No pudimos calcular las cifras. Revisa las fechas o vuelve a intentarlo en un momento.</span>
          </p>
        } @else if (vista(); as v) {
          @if (!v.disponible) {
            <p class="ri__aviso" role="status" data-ri-sin-lectura><app-icono nombre="alerta" [tamanoIcono]="16" /><span>{{ v.aviso }}</span></p>
          } @else if (v.resumen.conversaciones === 0) {
            <p class="ri__ayuda" data-ri-vacio>No hay conversaciones nuevas en estas fechas y esta línea.</p>
          } @else {
            <div class="ri__cifras">
              @if (v.resumen.soloIa !== null) {
                <div class="ri__cifra" data-ri-solo-ia>
                  <strong class="crm-cifra">{{ num(v.resumen.porcentajeSoloIa, ' %') }}</strong>
                  <span>atendido solo por la IA <app-ayuda tema="atendido solo por la IA" [texto]="ayuda('solo_ia')" /></span>
                  <small>{{ v.resumen.soloIa }} de {{ v.resumen.conversaciones }} conversaciones</small>
                </div>
              }
              <div class="ri__cifra" data-ri-agendada>
                <strong class="crm-cifra">{{ num(v.resumen.porcentajeAgendada, ' %') }}</strong>
                <span>con asesoría agendada <app-ayuda tema="asesoría agendada" [texto]="ayuda('asesoria_agendada')" /></span>
                <small>{{ v.resumen.asesoriaAgendada }} de {{ v.resumen.conversaciones }} conversaciones</small>
              </div>
              @if (v.resumen.soloIa !== null) {
                <div class="ri__cifra">
                  <strong class="crm-cifra">{{ v.resumen.traspasadas }}</strong>
                  <span>pasaron al equipo</span>
                  <small>{{ v.resumen.sinRespuestaAun }} sin respuesta pasados {{ v.resumen.esperaMin }} min</small>
                </div>
              }
            </div>

            @if (v.resumen.asesoriaAgendada > 0) {
              <div class="ri__bloque">
                <h3 class="ri__subtitulo">Quién agendó las asesorías <app-ayuda tema="los tres grupos" [texto]="ayuda('grupos')" /></h3>
                <span class="ri__partes" aria-hidden="true">
                  <span class="ri__parte ri__parte--ia" [style.flex-grow]="v.resumen.agendadaIaSola"></span>
                  <span class="ri__parte ri__parte--mixta" [style.flex-grow]="v.resumen.agendadaIaConPersona"></span>
                  <span class="ri__parte ri__parte--persona" [style.flex-grow]="v.resumen.agendadaPersona"></span>
                </span>
                <p class="ri__leyenda" data-ri-grupos>
                  <span><span class="ri__muestra ri__parte--ia" aria-hidden="true"></span><strong class="crm-cifra">{{ v.resumen.agendadaIaSola }}</strong> la IA sola</span>
                  <span><span class="ri__muestra ri__parte--mixta" aria-hidden="true"></span><strong class="crm-cifra">{{ v.resumen.agendadaIaConPersona }}</strong> la IA con una persona</span>
                  <span><span class="ri__muestra ri__parte--persona" aria-hidden="true"></span><strong class="crm-cifra">{{ v.resumen.agendadaPersona }}</strong> una persona</span>
                </p>
              </div>
            }

            <!-- En las líneas sin IA no hay traspasos de la IA que contar. -->
            @if (v.resumen.soloIa !== null) {
              <div class="ri__bloque">
                <h3 class="ri__subtitulo">Por qué la IA pasa una conversación al equipo <app-ayuda tema="los motivos del traspaso" [texto]="ayuda('motivos')" /></h3>
                @if (v.motivos.length === 0) {
                  <p class="ri__ayuda">En estas fechas la IA no pasó ninguna conversación al equipo.</p>
                } @else {
                  <app-barras titulo="Motivos del traspaso" [barras]="motivos()" data-ri-motivos />
                }
              </div>
            }

            <div class="ri__bloque">
              <h3 class="ri__subtitulo">Asesorías agendadas por {{ v.resumen.soloIa === null ? 'asesora' : 'la IA y cada asesora' }}</h3>
              <app-barras titulo="Asesorías agendadas por quién atendió" [barras]="porQuien()" data-ri-por-quien />
            </div>

            @if (v.resumen.soloIa !== null && v.resumen.ventanaAbierta > 0) {
              <p class="ri__nota" data-ri-ventana>
                {{ v.resumen.ventanaAbierta }} conversaciones son de las últimas 72 horas: el equipo todavía puede escribirles y la cifra puede bajar.
              </p>
            }
            @if (v.resumen.ventanaAsesoriaAbierta > 0) {
              <p class="ri__nota" data-ri-ventana-asesoria>
                {{ v.resumen.ventanaAsesoriaAbierta }} conversaciones son de los últimos 7 días: todavía pueden terminar en asesoría agendada.
              </p>
            }
            @if (v.resumen.conversacionesSinIa > 0) {
              <p class="ri__nota" data-ri-sin-ia>
                Además hubo {{ v.resumen.conversacionesSinIa }} conversaciones nuevas en líneas sin IA. Para verlas, elige «{{ nombreLinea('sin_ia') }}» en Línea.
              </p>
            }
            @for (n of v.notas; track n) {
              <p class="ri__nota" data-ri-nota><app-icono nombre="informacion" [tamanoIcono]="16" /> {{ n }}</p>
            }

            <details class="ri__detalle" data-ri-tablas>
              <summary>Ver todas las cifras en tablas</summary>
              <div class="ri__tablas">
                <div class="tabla-desplazable">
                  <table class="tabla ri__tabla" data-ri-comparativo>
                    <caption>La IA y las asesoras</caption>
                    <thead>
                      <tr>
                        <th scope="col">Quién</th>
                        <th scope="col">Conversaciones</th>
                        <th scope="col">Primera respuesta (min)</th>
                        <th scope="col">Fuera de horario</th>
                        <th scope="col">Agendadas</th>
                        <th scope="col">Conversión a asesoría</th>
                        <th scope="col">Conversaciones recuperadas</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (f of v.filas; track $index) {
                        <tr [attr.data-fila]="f.codigo">
                          <th scope="row">
                            {{ f.nombre }}
                            @if (!f.vinculada) {<small class="ri__marca" data-ri-sin-vincular>sin vincular</small>}
                          </th>
                          <td class="crm-cifra">{{ f.conversaciones }}</td>
                          <td class="crm-cifra">{{ num(f.primeraRespuestaMin) }}</td>
                          <td class="crm-cifra">{{ num(f.fueraDeHorario) }}</td>
                          <td class="crm-cifra">{{ f.asesoriasAgendadas }}</td>
                          <td class="crm-cifra">{{ num(f.conversionPorcentaje, ' %') }}</td>
                          <td class="crm-cifra">{{ f.recuperadas }}</td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
                <div class="tabla-desplazable">
                  <table class="tabla ri__tabla" data-ri-por-semana>
                    <caption>Por semana</caption>
                    <thead>
                      <tr><th scope="col">Semana del</th><th scope="col">Conversaciones</th><th scope="col">Solo IA</th><th scope="col">%</th><th scope="col">Agendadas</th></tr>
                    </thead>
                    <tbody>
                      @for (p of v.porSemana; track p.clave) {
                        <tr><td>{{ dia(p.clave) }}</td><td class="crm-cifra">{{ p.conversaciones }}</td><td class="crm-cifra">{{ num(p.soloIa) }}</td><td class="crm-cifra">{{ num(p.porcentaje, ' %') }}</td><td class="crm-cifra">{{ p.asesoriaAgendada }}</td></tr>
                      }
                    </tbody>
                  </table>
                </div>
                <div class="tabla-desplazable">
                  <table class="tabla ri__tabla" data-ri-por-linea>
                    <caption>Por línea</caption>
                    <thead>
                      <tr><th scope="col">Línea</th><th scope="col">Conversaciones</th><th scope="col">Solo IA</th><th scope="col">%</th><th scope="col">Agendadas</th></tr>
                    </thead>
                    <tbody>
                      @for (p of v.porLinea; track p.linea) {
                        <tr [attr.data-linea]="p.linea"><td>{{ p.nombre }}@if (!p.conIa) {<small class="ri__marca"> · sin IA</small>}</td><td class="crm-cifra">{{ p.conversaciones }}</td><td class="crm-cifra">{{ num(p.soloIa) }}</td><td class="crm-cifra">{{ num(p.porcentaje, ' %') }}</td><td class="crm-cifra">{{ p.asesoriaAgendada }}</td></tr>
                      }
                    </tbody>
                  </table>
                </div>
                <div class="tabla-desplazable">
                  <table class="tabla ri__tabla" data-ri-por-dia>
                    <caption>Por día</caption>
                    <thead>
                      <tr><th scope="col">Día</th><th scope="col">Conversaciones</th><th scope="col">Solo IA</th><th scope="col">%</th><th scope="col">Agendadas</th></tr>
                    </thead>
                    <tbody>
                      @for (p of v.porDia; track p.clave) {
                        <tr><td>{{ dia(p.clave) }}</td><td class="crm-cifra">{{ p.conversaciones }}</td><td class="crm-cifra">{{ num(p.soloIa) }}</td><td class="crm-cifra">{{ num(p.porcentaje, ' %') }}</td><td class="crm-cifra">{{ p.asesoriaAgendada }}</td></tr>
                      }
                    </tbody>
                  </table>
                </div>
              </div>
            </details>

            <details class="ri__detalle" data-ri-ayuda>
              <summary>¿Qué mide cada indicador?</summary>
              <dl class="ri__glosario">
                @for (i of v.indicadores; track i.codigo) {
                  <dt>{{ i.nombre }}</dt>
                  <dd>{{ i.ayuda }}</dd>
                }
              </dl>
            </details>
            <p class="ri__ayuda">Calculado el {{ fecha(v.calculadoEn) }}</p>
          }
        } @else {
          <p class="ri__ayuda">Cargando…</p>
        }
      </div>
    </section>
  `,
})
export class RendimientoIaComponent {
  private servicio = inject(RendimientoIaService);

  readonly hoy = hoyNegocio();
  readonly lineas = LINEAS_RENDIMIENTO_IA;
  readonly hasta = signal(this.hoy);
  readonly desde = signal(sumarDias(this.hoy, -13));
  readonly linea = signal<LineaRendimientoIa>('ambas');

  private readonly lectura = recurso(
    () => `ejecutivo:rendimiento-ia:${this.desde()}:${this.hasta()}:${this.linea()}`,
    () => this.servicio.leer(this.desde(), this.hasta(), this.linea()),
  );
  readonly vista = computed(() => this.lectura.datos());
  readonly fallo = computed(() => this.lectura.error() !== null && !this.lectura.tieneDatos());

  /** Una barra por motivo del traspaso, con su porcentaje. */
  readonly motivos = computed<Barra[]>(() =>
    (this.vista()?.motivos ?? []).map(m => ({ clave: m.codigo, etiqueta: m.etiqueta, valor: m.cantidad, texto: `${m.cantidad} (${numero(m.porcentaje, ' %')})` })),
  );

  /** Las asesorías agendadas de la IA (en verde) y de cada asesora, de más a menos. */
  readonly porQuien = computed<Barra[]>(() =>
    [...(this.vista()?.filas ?? [])]
      .sort((a, b) => b.asesoriasAgendadas - a.asesoriasAgendadas)
      .map((f, i) => ({ clave: `${f.codigo}-${i}`, etiqueta: f.nombre, valor: f.asesoriasAgendadas, tono: f.codigo === 'ia' ? 'exito' : 'acento' })),
  );

  nombreLinea(l: LineaRendimientoIa): string {
    return NOMBRE_LINEA_RENDIMIENTO_IA[l];
  }
  num(valor: number | null | undefined, sufijo = ''): string {
    return numero(valor, sufijo);
  }
  ayuda(codigo: string): string {
    return this.vista()?.indicadores.find(i => i.codigo === codigo)?.ayuda ?? '';
  }
  fecha(iso: string): string {
    return fechaHoraNegocio(iso);
  }
  /** «» → «» (una semana se nombra por su lunes). */
  dia(clave: string): string {
    return /^\d{4}-\d{2}-\d{2}$/.test(clave) ? fechaNegocio(`${clave}T12:00:00${desfaseNegocio(clave, '12:00')}`) : clave;
  }

  /** Descarga lo que se ve en pantalla (el mismo rango y la misma línea). */
  descargar(): void {
    const v = this.vista();
    if (!v?.disponible) return;
    const enlace = document.createElement('a');
    enlace.href = URL.createObjectURL(new Blob([csvRendimiento(v)], { type: 'text/csv;charset=utf-8' }));
    enlace.download = `rendimiento-ia-${v.desde}-a-${v.hasta}.csv`;
    enlace.click();
    URL.revokeObjectURL(enlace.href);
  }
}
