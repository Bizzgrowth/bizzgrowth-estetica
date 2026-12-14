import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  NOMBRE_PASO_RECORRIDO,
  PERIODOS_INDICADORES,
  PERIODO_INDICADORES_POR_DEFECTO,
  definicionIndicador,
  textoPorcentaje,
  type IndicadorGestion,
  type IndicadoresGestionVista,
  type PeriodoIndicadores,
} from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { fechaNegocio, desfaseNegocio } from '../../../core/shared/utilidades/formato';
import { AjustesIndicadoresComponent } from './ajustes-indicadores.component';
import { IndicadoresGestionService } from './indicadores-gestion.service';

/** Una cifra grande de la sección. */
export interface CifraIndicador {
  clave: IndicadorGestion;
  titulo: string;
  valor: string;
  detalle: string;
}

const N = (n: number) => n.toLocaleString('es-CO');

/** Las cinco cifras de arriba, con su detalle «x de y». Pura. */
export function cifrasIndicadores(v: IndicadoresGestionVista): CifraIndicador[] {
  const de = (cumplen: number, base: number, que: string) => (base === 0 ? `Sin ${que} en el periodo` : `${N(cumplen)} de ${N(base)} ${que}`);
  return [
    {
      clave: 'mas_frecuente',
      titulo: 'Servicio más frecuente',
      valor: v.masFrecuente?.nombre ?? '—',
      detalle: v.masFrecuente ? `${N(v.masFrecuente.veces)} ${v.masFrecuente.veces === 1 ? 'vez realizado' : 'veces realizado'}` : 'Ninguno realizado en el periodo',
    },
    {
      clave: 'primera_sesion',
      titulo: 'Aceptación de la primera sesión',
      valor: textoPorcentaje(v.primeraSesion),
      detalle: de(v.primeraSesion.cumplen, v.primeraSesion.base, 'asesorías con asistencia'),
    },
    {
      clave: 'aceptacion_ordenes',
      titulo: 'Aceptación de órdenes',
      valor: textoPorcentaje(v.aceptacionOrdenes),
      detalle: de(v.aceptacionOrdenes.cumplen, v.aceptacionOrdenes.base, 'órdenes emitidas'),
    },
    {
      clave: 'desercion',
      titulo: 'Deserción',
      valor: textoPorcentaje(v.desercion),
      detalle: de(v.desercion.cumplen, v.desercion.base, 'órdenes empezadas'),
    },
    {
      clave: 'items',
      titulo: 'Ítems realizados',
      valor: textoPorcentaje(v.itemsRealizados),
      detalle: de(v.itemsRealizados.cumplen, v.itemsRealizados.base, 'ítems de las órdenes'),
    },
  ];
}

/** Un paso del recorrido: su ancho frente al primero y el % frente al paso anterior. */
export interface PasoVista {
  clave: string;
  nombre: string;
  cantidad: number;
  ancho: number;
  /** «80 % del paso anterior»; vacío en el primero o sin base. */
  frenteAnterior: string;
}

/** El recorrido de la asesoría listo para pintar como embudo. Pura. */
export function pasosRecorrido(v: IndicadoresGestionVista): PasoVista[] {
  const primero = v.recorrido[0]?.cantidad ?? 0;
  return v.recorrido.map((p, i) => {
    const previo = i > 0 ? v.recorrido[i - 1]!.cantidad : 0;
    return {
      clave: p.paso,
      nombre: NOMBRE_PASO_RECORRIDO[p.paso],
      cantidad: p.cantidad,
      ancho: primero > 0 ? Math.round((p.cantidad / primero) * 100) : 0,
      frenteAnterior: i > 0 && previo > 0 ? `${N(Math.round((p.cantidad / previo) * 1000) / 10)} % del anterior` : '',
    };
  });
}

const NOMBRE_PERIODO: Readonly<Record<PeriodoIndicadores, string>> = { 30: 'Últimos 30 días', 90: 'Últimos 90 días', 180: 'Últimos 6 meses', 365: 'Últimos 12 meses' };

/**
 * «Indicadores de gestión», en Supervisión: servicio más frecuente, aceptación de la primera sesión, aceptación
 * de órdenes, deserción e ítems realizados (cifras grandes), el recorrido de la asesoría (embudo) y los servicios
 * con el % de sus ítems realizados (barras). Las definiciones (fórmula, fuente y periodo) van juntas, plegadas. Al pie, plegados, el plazo de
 * deserción y el resumen semanal por correo.
 */
@Component({
  selector: 'app-indicadores-gestion',
  standalone: true,
  imports: [SELECTOR_CRM, FormsModule, IconoComponent, AjustesIndicadoresComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './indicadores-gestion.component.scss',
  template: `
    <section class="crm-tarjeta ic" aria-labelledby="ic-titulo" data-indicadores-gestion>
      <header class="ic__cabecera">
        <div class="ic__textos">
          <h2 class="ic__titulo" id="ic-titulo">Indicadores de gestión</h2>
          <p class="ic__ayuda">Cómo avanzan los clientes de la asesoría al servicio, con las citas, órdenes y pagos del CRM.</p>
        </div>
        <div class="campo ic__periodo">
          <label class="campo__etiqueta" for="ic-periodo">Periodo</label>
          <div class="campo__caja">
            <app-selector id="ic-periodo" class="campo__control campo__control--select" name="periodo" [ngModel]="dias()" (ngModelChange)="elegirPeriodo($event)" data-ic-periodo>
              @for (p of periodos; track p) {
                <app-opcion [value]="p">{{ nombrePeriodo(p) }}</app-opcion>
              }
            </app-selector>
          </div>
        </div>
      </header>

      <div class="ic__cuerpo">
        @if (fallo()) {
          <p class="ic__aviso" role="status" data-ic-fallo>
            <app-icono nombre="error" [tamanoIcono]="16" /><span>No pudimos calcular los indicadores. Vuelve a intentarlo en un momento.</span>
          </p>
        } @else if (vista(); as v) {
          <p class="ic__rango" data-ic-rango>Del {{ fecha(v.desde) }} al {{ fecha(v.hasta) }}</p>
          <ul class="ic__cifras" data-ic-cifras>
            @for (c of cifras(); track c.clave) {
              <li class="ic__cifra" [attr.data-ic-cifra]="c.clave">
                <span class="ic__cifra-titulo">{{ c.titulo }}</span>
                <strong class="ic__cifra-valor crm-cifra" [class.ic__cifra-valor--texto]="c.clave === 'mas_frecuente'">{{ c.valor }}</strong>
                <span class="ic__cifra-detalle">{{ c.detalle }}</span>
              </li>
            }
          </ul>

          <div class="ic__bloques">
            <div class="ic__bloque" data-ic-recorrido>
              <h3 class="ic__subtitulo">Recorrido de la asesoría</h3>
              @if (pasos()[0]?.cantidad) {
                <ol class="ic__embudo">
                  @for (p of pasos(); track p.clave) {
                    <li class="ic__paso" [attr.data-ic-paso]="p.clave">
                      <span class="ic__paso-nombre">{{ p.nombre }}</span>
                      <span class="ic__paso-pista" aria-hidden="true"><span class="ic__paso-relleno" [style.width.%]="p.ancho"></span></span>
                      <strong class="ic__paso-cifra crm-cifra">{{ p.cantidad }}</strong>
                      @if (p.frenteAnterior) { <small class="ic__paso-nota">{{ p.frenteAnterior }}</small> }
                    </li>
                  }
                </ol>
              } @else {
                <p class="ic__vacio">No hay asesorías registradas en el CRM en este periodo.</p>
              }
            </div>

            <div class="ic__bloque" data-ic-servicios>
              <h3 class="ic__subtitulo">Ítems realizados por servicio</h3>
              @if (v.servicios.length > 0) {
                <ul class="ic__procs">
                  @for (p of v.servicios; track p.id) {
                    <li class="ic__proc" [attr.data-ic-proc]="p.nombre">
                      <span class="ic__proc-nombre">{{ p.nombre }}</span>
                      <span class="ic__paso-pista" aria-hidden="true"><span class="ic__paso-relleno ic__paso-relleno--exito" [style.width.%]="p.items.porcentaje ?? 0"></span></span>
                      <strong class="ic__paso-cifra crm-cifra">{{ porcentaje(p.items) }}</strong>
                      <small class="ic__paso-nota">
                        {{ p.items.base ? p.items.cumplen + ' de ' + p.items.base + ' ítems' : 'sin órdenes en el periodo' }} · {{ p.realizadosPeriodo }} realizados en el periodo
                      </small>
                    </li>
                  }
                </ul>
              } @else {
                <p class="ic__vacio">No hay órdenes de servicio en este periodo.</p>
              }
            </div>
          </div>

          <!-- Las definiciones juntas, plegadas: abrirlas no deja huecos entre las cifras. -->
          <details class="ic__definicion" data-ic-definiciones>
            <summary>Cómo se calcula cada indicador</summary>
            <p class="ic__def-periodo">Todas cuentan del {{ fecha(v.desde) }} al {{ fecha(v.hasta) }} y se calculan cada vez que abres la página o cambias el periodo.</p>
            <dl class="ic__definiciones">
              @for (d of definiciones(); track d.clave) {
                <div class="ic__def">
                  <dt>{{ d.titulo }}</dt>
                  <dd [attr.data-ic-definicion]="d.clave">{{ d.texto }}</dd>
                </div>
              }
            </dl>
          </details>
        } @else {
          <p class="ic__vacio">Calculando…</p>
        }
      </div>

      <app-ajustes-indicadores (guardado)="alGuardar()" />
    </section>
  `,
})
export class IndicadoresGestionComponent {
  private api = inject(IndicadoresGestionService);
  private almacen = inject(AlmacenDatos);

  readonly periodos = PERIODOS_INDICADORES;
  readonly dias = signal<PeriodoIndicadores>(PERIODO_INDICADORES_POR_DEFECTO);
  private readonly recurso = recurso(
    () => `ejecutivo:indicadores-gestion:${this.dias()}`,
    () => this.api.leer(this.dias()),
    { intervaloMs: 5 * 60_000 },
  );

  readonly vista = computed(() => this.recurso.datos());
  readonly fallo = computed(() => !this.recurso.datos() && !!this.recurso.error());
  readonly cifras = computed(() => {
    const v = this.vista();
    return v ? cifrasIndicadores(v) : [];
  });
  /** Las seis definiciones, en el orden de la pantalla. */
  readonly definiciones = computed(() => {
    const dias = this.vista()?.diasDesercion;
    return [
      ...this.cifras().map(c => ({ clave: c.clave, titulo: c.titulo, texto: definicionIndicador(c.clave, dias) })),
      { clave: 'recorrido' as const, titulo: 'Recorrido de la asesoría', texto: definicionIndicador('recorrido', dias) },
    ];
  });
  readonly pasos = computed(() => {
    const v = this.vista();
    return v ? pasosRecorrido(v) : [];
  });

  porcentaje(p: IndicadoresGestionVista['itemsRealizados']): string {
    return textoPorcentaje(p);
  }
  elegirPeriodo(valor: unknown): void {
    const n = Number(valor);
    if (this.periodos.includes(n as PeriodoIndicadores)) this.dias.set(n as PeriodoIndicadores);
  }
  nombrePeriodo(p: PeriodoIndicadores): string {
    return NOMBRE_PERIODO[p];
  }
  fecha(dia: string): string {
    return fechaNegocio(`${dia}T12:00:00${desfaseNegocio(dia, '12:00')}`);
  }
  /** Con otro plazo de deserción cambian las cifras: se piden de nuevo. */
  alGuardar(): void {
    this.almacen.invalidar('ejecutivo:indicadores-gestion');
  }
}
