import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import type { AgendadasVista, MetricasDashboard, PuntoSoloIa, RendimientoIaVista, SinAsignarVista } from '@bizzgrowth-crm/contratos';
import { recurso } from '../../../core/shared/datos/recurso';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { hoyNegocio, sumarDias } from '../../../core/shared/utilidades/formato';
import { MetricasDashboardService } from '../inicio/metricas-dashboard.service';
import { AgendadasService } from './agendadas.component';
import { RendimientoIaService } from './rendimiento-ia.component';
import { SinAsignarService } from './sin-asignar.component';
import { numero } from './rendimiento-ia';

/** Días que mira «Rendimiento de la IA» al abrir la página (los mismos que su filtro por defecto). */
export const DIAS_RENDIMIENTO = 14;

/** Una cifra grande de arriba. */
export interface CifraOperacion {
  clave: string;
  titulo: string;
  valor: string;
  detalle: string;
  /** `alerta` en rojo y `aviso` en ámbar: piden hacer algo. */
  tono: 'normal' | 'aviso' | 'alerta';
  /** Solo «Fuera de plazo»: la barra partida vencidos / por vencer / a tiempo. */
  partes?: { clave: string; valor: number; tono: 'error' | 'aviso' | 'exito'; texto: string }[];
}

/** Lo que llega para las cifras; `null` si el rol no lo ve o aún no llegó. */
export interface DatosOperacion {
  metricas: MetricasDashboard | null;
  agendadas: AgendadasVista | null;
  rendimiento: RendimientoIaVista | null;
  sinAsignar: SinAsignarVista | null;
}

const veces = (n: number, uno: string, varios: string) => `${n.toLocaleString('es-CO')} ${n === 1 ? uno : varios}`;

/** Las cifras de arriba, en el orden del día: qué llega, qué espera, qué se agenda y cómo va la IA. Pura. */
export function cifrasOperacion(d: DatosOperacion): CifraOperacion[] {
  const cifras: CifraOperacion[] = [];
  const leads = d.metricas?.leads;
  if (leads) {
    const hoy = leads.serie.at(-1)?.leads ?? 0;
    cifras.push({ clave: 'leads-hoy', titulo: 'Leads hoy', valor: hoy.toLocaleString('es-CO'), detalle: `${veces(leads.total, 'lead', 'leads')} en 7 días`, tono: 'normal' });
  }
  const sla = d.metricas?.sla;
  if (sla) {
    // Una frase que dice qué es la cifra grande; los demás estados, después (QA: «18» frente a «13 a tiempo» no se entendía).
    const esperan = sla.vencidos === 1 ? 'lead espera respuesta y ya pasó el plazo' : 'leads esperan respuesta y ya pasó el plazo';
    cifras.push({
      clave: 'fuera-de-plazo',
      titulo: 'Fuera de plazo',
      valor: sla.vencidos.toLocaleString('es-CO'),
      detalle: `${esperan}. Además: ${sla.porVencer.toLocaleString('es-CO')} por vencer y ${sla.aTiempo.toLocaleString('es-CO')} a tiempo.`,
      tono: sla.vencidos > 0 ? 'alerta' : 'normal',
      partes: [
        { clave: 'vencidos', valor: sla.vencidos, tono: 'error', texto: 'fuera de plazo' },
        { clave: 'por-vencer', valor: sla.porVencer, tono: 'aviso', texto: 'por vencer' },
        { clave: 'a-tiempo', valor: sla.aTiempo, tono: 'exito', texto: 'a tiempo' },
      ],
    });
  }
  if (d.agendadas) {
    const t = d.agendadas.totales;
    // El mismo criterio que el bloque «Agendadas hoy» de abajo (DEFINICION_AGENDADAS): creadas hoy, sin las canceladas.
    cifras.push({
      clave: 'agendadas-hoy',
      titulo: 'Agendadas hoy',
      valor: t.agendadas.toLocaleString('es-CO'),
      detalle: `IA ${t.porIa} · equipo ${t.porPersonas} · sin las canceladas`,
      tono: 'normal',
    });
  }
  const r = d.rendimiento;
  if (r?.disponible && r.resumen.conversaciones > 0) {
    if (r.resumen.porcentajeSoloIa !== null) {
      cifras.push({ clave: 'solo-ia', titulo: 'Atendido solo por la IA', valor: numero(r.resumen.porcentajeSoloIa, ' %'), detalle: `últimos ${DIAS_RENDIMIENTO} días`, tono: 'normal' });
    }
    cifras.push({ clave: 'conversion', titulo: 'Terminan en asesoría', valor: numero(r.resumen.porcentajeAgendada, ' %'), detalle: `últimos ${DIAS_RENDIMIENTO} días`, tono: 'normal' });
  }
  const sa = d.sinAsignar;
  if (sa?.disponible) {
    cifras.push({ clave: 'sin-asesora', titulo: 'Conversaciones sin asesora', valor: sa.total.toLocaleString('es-CO'), detalle: 'ahora mismo', tono: sa.total > 0 ? 'aviso' : 'normal' });
  }
  return cifras;
}

/** Una columna de «Los últimos 7 días»: el día y sus dos barras, en % de la mayor. */
export interface DiaSemana {
  clave: string;
  dia: string;
  conversaciones: number;
  agendadas: number;
  altoConversaciones: number;
  altoAgendadas: number;
}

/** Los últimos 7 días de `porDia` (conversaciones nuevas y las que ya tienen asesoría agendada). Pura. */
export function diasSemana(porDia: readonly PuntoSoloIa[]): DiaSemana[] {
  const ultimos = porDia.slice(-7);
  const mayor = Math.max(0, ...ultimos.map(p => p.conversaciones));
  const alto = (n: number) => (mayor > 0 ? Math.round((n / mayor) * 100) : 0);
  return ultimos.map(p => ({
    clave: p.clave,
    dia: new Date(`${p.clave}T12:00:00Z`).toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', timeZone: 'UTC' }),
    conversaciones: p.conversaciones,
    agendadas: p.asesoriaAgendada,
    altoConversaciones: alto(p.conversaciones),
    altoAgendadas: alto(p.asesoriaAgendada),
  }));
}

/**
 * Arriba de Supervisión: las cifras grandes del día (leads, plazo de respuesta, agendadas, IA, sin asesora) y las
 * barras de los últimos 7 días. No pide nada propio: usa las mismas lecturas (y la misma caché) que el Inicio y que
 * las tarjetas de abajo con sus filtros por defecto.
 */
@Component({
  selector: 'app-resumen-operacion',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './resumen-operacion.component.scss',
  template: `
    @if (cifras().length > 0) {
      <ul class="cifras" aria-label="Cómo va hoy" data-cifras>
        @for (c of cifras(); track c.clave) {
          <li [class]="'crm-tarjeta cifra cifra--' + c.tono" [attr.data-cifra]="c.clave">
            <span class="cifra__titulo">{{ c.titulo }}</span>
            <strong class="cifra__valor crm-cifra">{{ c.valor }}</strong>
            @if (c.partes) {
              <span class="cifra__partes" aria-hidden="true">
                @for (p of c.partes; track p.clave) {
                  <span [class]="'cifra__parte cifra__parte--' + p.tono" [style.flex-grow]="p.valor"></span>
                }
              </span>
            }
            <span class="cifra__detalle">{{ c.detalle }}</span>
          </li>
        }
      </ul>
    }

    @if (semana().length > 0) {
      <section class="crm-tarjeta semana" aria-labelledby="semana-titulo" data-semana>
        <header class="semana__cabecera">
          <h2 class="semana__titulo" id="semana-titulo">Los últimos 7 días</h2>
          @if (semanaVacia()) {
            <!-- Todo en cero: una línea en vez de siete barras vacías. -->
            <p class="semana__vacia" data-semana-vacia>Sin conversaciones nuevas en estos 7 días.</p>
          } @else {
          <p class="semana__leyenda">
            <span class="semana__clave"><span class="semana__muestra semana__muestra--conversaciones" aria-hidden="true"></span>Conversaciones nuevas</span>
            <span class="semana__clave"><span class="semana__muestra semana__muestra--agendadas" aria-hidden="true"></span>Con asesoría agendada</span>
          </p>
          }
        </header>
        @if (!semanaVacia()) {
        <ol class="semana__dias">
          @for (d of semana(); track d.clave) {
            <li class="semana__dia" [attr.data-dia]="d.clave" [attr.aria-label]="d.dia + ': ' + d.conversaciones + ' conversaciones, ' + d.agendadas + ' con asesoría agendada'">
              <span class="semana__barras" aria-hidden="true">
                <span class="semana__barra semana__barra--conversaciones" [style.height.%]="d.altoConversaciones">
                  <span class="semana__cifra crm-cifra">{{ d.conversaciones }}</span>
                </span>
                <span class="semana__barra semana__barra--agendadas" [style.height.%]="d.altoAgendadas">
                  <span class="semana__cifra crm-cifra">{{ d.agendadas }}</span>
                </span>
              </span>
              <span class="semana__nombre" aria-hidden="true">{{ d.dia }}</span>
            </li>
          }
        </ol>
        }
      </section>
    }
  `,
})
export class ResumenOperacionComponent {
  private sesion = inject(SesionService);
  private metricasApi = inject(MetricasDashboardService);
  private agendadasApi = inject(AgendadasService);
  private rendimientoApi = inject(RendimientoIaService);
  private sinAsignarApi = inject(SinAsignarService);

  private readonly hoy = hoyNegocio();
  private readonly desde = sumarDias(this.hoy, -(DIAS_RENDIMIENTO - 1));

  // Las mismas claves que el Inicio (7 días) y que las tarjetas de abajo con sus filtros por defecto: una sola petición.
  private readonly metricas = recurso('panel:metricas:7', () => this.metricasApi.metricas(7), { cuando: () => this.sesion.puede('lead:leer') });
  private readonly agendadas = recurso(`ejecutivo:agendadas:${this.hoy}:${this.hoy}::`, () => this.agendadasApi.leer(this.hoy, this.hoy, '', ''));
  private readonly rendimiento = recurso(`ejecutivo:rendimiento-ia:${this.desde}:${this.hoy}:ambas`, () =>
    this.rendimientoApi.leer(this.desde, this.hoy, 'ambas'),
  );
  private readonly sinAsignar = recurso('ejecutivo:sin-asignar', () => this.sinAsignarApi.leer());

  readonly cifras = computed(() =>
    cifrasOperacion({
      metricas: this.metricas.datos(),
      agendadas: this.agendadas.datos(),
      rendimiento: this.rendimiento.datos(),
      sinAsignar: this.sinAsignar.datos(),
    }),
  );

  readonly semana = computed(() => {
    const r = this.rendimiento.datos();
    return r?.disponible ? diasSemana(r.porDia) : [];
  });
  /** Ninguna conversación ni agendada en los 7 días: no se dibujan barras vacías. */
  readonly semanaVacia = computed(() => this.semana().every(d => d.conversaciones === 0 && d.agendadas === 0));
}
