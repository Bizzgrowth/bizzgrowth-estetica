import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { NEVER, of, type Observable } from 'rxjs';
import {
  PERIODO_DASHBOARD_POR_DEFECTO,
  type CitaVista,
  type CodigoPermiso,
  type MetricasDashboard,
  type PeriodoDashboard,
  type PuntoSerieLeadsDashboard,
} from '@bizzgrowth-crm/contratos';
import { AgendaService } from '../../../core/shared/services/agenda.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { TareasContactoService } from '../../../core/shared/services/tareas-contacto.service';
import { ScoringService } from '../../../core/shared/services/scoring.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { FabricaGraficas } from './fabrica-graficas';
import { GraficaAreaComponent } from './grafica-area.component';
import { GraficaDonaComponent } from './grafica-dona.component';
import { GraficaEmbudoComponent } from './grafica-embudo.component';
import { GraficaSlaComponent } from './grafica-sla.component';
import { InicioComponent } from './inicio.component';
import { MetricasDashboardService } from './metricas-dashboard.service';

/**
 * Dashboard con Chart.js. Las pruebas no pintan en un canvas:
 * la fábrica de gráficas se sustituye por una que guarda la configuración que
 * recibe, y se comprueba que lleva los datos de la API.
 */

/** Lo que las pruebas miran de la configuración que se pasa a Chart.js. */
interface ConfiguracionVista {
  type: string;
  data: { labels?: unknown[]; datasets: { data: unknown[]; label?: string }[] };
}

class FabricaFalsa {
  readonly creadas: ConfiguracionVista[] = [];
  readonly actualizaciones: ('none' | undefined)[] = [];
  readonly destruidas: string[] = [];

  crear(_lienzo: HTMLCanvasElement, configuracion: ConfiguracionVista): unknown {
    this.creadas.push(configuracion);
    return {
      data: configuracion.data,
      update: () => undefined,
      destroy: () => this.destruidas.push(configuracion.type),
    };
  }

  actualizar(_grafica: unknown, modo?: 'none'): void {
    this.actualizaciones.push(modo);
  }

  movimientoReducido(): boolean {
    return true;
  }
}

const TODOS: CodigoPermiso[] = ['lead:leer', 'cliente:leer', 'cita:leer'];

function serie(periodo: number): PuntoSerieLeadsDashboard[] {
  return Array.from({ length: periodo }, (_, indice) => ({
    fecha: `2026-10-${String(indice + 1).padStart(2, '0')}`,
    leads: indice % 3,
  }));
}

function metricas(periodo: PeriodoDashboard, cambios: Partial<MetricasDashboard> = {}): MetricasDashboard {
  return {
    periodo,
    desde: '2026-10-01',
    hasta: '2026-10-30',
    generadoEn: '2026-11-16T15:00:00Z',
    leads: { serie: serie(periodo), total: 12, totalAnterior: 8, promedioDiario: 0.9 },
    embudo: [
      { etapa: 'nuevos', cantidad: 12 },
      { etapa: 'contactados', cantidad: 9 },
      { etapa: 'asesoria_agendada', cantidad: 5 },
      { etapa: 'asistieron', cantidad: 4 },
      { etapa: 'clientes', cantidad: 3 },
    ],
    conversion: { leads: 12, clientes: 3, porcentaje: 25 },
    porCanal: [
      { canal: 'local', cantidad: 1 },
      { canal: 'whatsapp', cantidad: 4 },
      { canal: 'instagram', cantidad: 2 },
      { canal: 'facebook', cantidad: 0 },
      { canal: 'referido', cantidad: 1 },
    ],
    sla: { vencidos: 1, porVencer: 2, aTiempo: 3 },
    clientes: { total: 40 },
    citasHoy: { total: 5, confirmadas: 3, porConfirmar: 1 },
    ...cambios,
  };
}

/** Panel de leads de `GET /api/scoring/panel-leads`: temperatura, lo más urgente y carga. */
const PANEL_LEADS = {
  alcance: 'todo',
  matriz: {
    caliente: { vencido: 2, por_vencer: 1, a_tiempo: 0 },
    tibio: { vencido: 0, por_vencer: 0, a_tiempo: 1 },
    frio: { vencido: 0, por_vencer: 0, a_tiempo: 2 },
  },
  porTemperatura: [],
  items: [
    { leadId: 'l1', nombre: 'Lead 1', canal: 'instagram', nivel: 'caliente', grupo: 'vencido', porcentajeSla: 140, diasDesdeCreacion: 0, asesora: null },
    { leadId: 'l2', nombre: 'Lead 2', canal: 'instagram', nivel: 'caliente', grupo: 'vencido', porcentajeSla: 120, diasDesdeCreacion: 0, asesora: null },
    { leadId: 'l3', nombre: 'Lead 3', canal: 'whatsapp', nivel: 'caliente', grupo: 'por_vencer', porcentajeSla: 60, diasDesdeCreacion: 0, asesora: null },
  ],
  carga: [],
  total: 3,
  truncado: false,
};

describe('InicioComponent · Dashboard con métricas por periodo', () => {
  let fixture: ComponentFixture<InicioComponent>;
  let pedir: jasmine.Spy;
  let pedirPanelLeads: jasmine.Spy;
  let fabrica: FabricaFalsa;

  async function montar(
    opciones: {
      permisos?: CodigoPermiso[];
      respuesta?: (dias: PeriodoDashboard) => Observable<MetricasDashboard>;
      citas?: CitaVista[];
    } = {},
  ): Promise<void> {
    const permisos = opciones.permisos ?? TODOS;
    const respuesta = opciones.respuesta ?? ((dias: PeriodoDashboard) => of(metricas(dias)));
    pedir = jasmine.createSpy('metricas').and.callFake(respuesta);
    pedirPanelLeads = jasmine.createSpy('panelLeads').and.returnValue(of(PANEL_LEADS));
    fabrica = new FabricaFalsa();
    await TestBed.configureTestingModule({
      imports: [InicioComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: FabricaGraficas, useValue: fabrica },
        { provide: MetricasDashboardService, useValue: { metricas: pedir } },
        { provide: ScoringService, useValue: { panelLeads: pedirPanelLeads } },
        { provide: AgendaService, useValue: { citas: () => of({ items: opciones.citas ?? [], siguienteCursor: null }) } },
        {
          provide: TareasContactoService,
          useValue: { paraHoy: (alcance: 'mias' | 'todas') => of({ hoy: '2026-11-28', vencidas: [], deHoy: [], alcance, puedeVerTodas: false }) },
        },
        { provide: NotificadorService, useValue: { exito: () => undefined, error: () => undefined } },
        {
          provide: SesionService,
          useValue: {
            puede: (permiso: CodigoPermiso) => permisos.includes(permiso),
            // La caché de lecturas (`AlmacenDatos`) separa por usuario y cuenta.
            usuario: signal({ id: 'u-prueba', permisos, nombreCompleto: 'Ana Prueba', nombreCorto: null }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(InicioComponent);
    await estabilizar();
  }

  async function estabilizar(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const el = (selector: string) => raiz().querySelector<HTMLElement>(selector);
  const texto = (selector: string) => el(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const marcaCifra = (cifra: string) => texto(`[data-cifra="${cifra}"] [data-marca]`);
  const marcaBloque = (bloque: string) => texto(`[data-bloque="${bloque}"] [data-marca]`);

  async function elegirPeriodo(dias: PeriodoDashboard): Promise<void> {
    const radio = el(`[data-periodo="${dias}"]`) as HTMLInputElement;
    radio.checked = true;
    radio.dispatchEvent(new Event('change'));
    await estabilizar();
  }

  it('pide el periodo por defecto del contrato y lo marca en el filtro', async () => {
    await montar();
    expect(pedir).toHaveBeenCalledOnceWith(PERIODO_DASHBOARD_POR_DEFECTO);
    expect((el(`[data-periodo="${PERIODO_DASHBOARD_POR_DEFECTO}"]`) as HTMLInputElement).checked).toBeTrue();
    expect(texto('[data-cifra="leads"]')).toContain('12');
  });

  it('al cambiar el periodo vuelve a pedir con esos días y cambia solo lo que depende de él', async () => {
    await montar();
    await elegirPeriodo(7);
    expect(pedir).toHaveBeenCalledWith(7);
    expect(marcaCifra('leads')).toBe('Últimos 7 días');
    expect(marcaCifra('conversion')).toBe('Últimos 7 días');
    expect(marcaBloque('embudo')).toBe('Últimos 7 días');
    expect(marcaCifra('clientes')).toBe('Ahora');
  });

  it('cada tarjeta dice si es de los últimos N días o de ahora', async () => {
    await montar();
    const periodo = `Últimos ${PERIODO_DASHBOARD_POR_DEFECTO} días`;
    expect(marcaCifra('leads')).toBe(periodo);
    expect(marcaCifra('conversion')).toBe(periodo);
    expect(marcaBloque('leads-periodo')).toBe(periodo);
    expect(marcaBloque('embudo')).toBe(periodo);
    expect(marcaCifra('clientes')).toBe('Ahora');
    expect(marcaBloque('canal')).toBe('Ahora');
    expect(marcaBloque('sla')).toBe('Ahora');
    expect(marcaBloque('agenda')).toBe('Ahora');
  });

  it('lo de «Ahora» no se vacía mientras llega el periodo nuevo; lo del periodo enseña su esqueleto', async () => {
    await montar({ respuesta: dias => (dias === 30 ? NEVER : of(metricas(dias))) });
    await elegirPeriodo(30);
    expect(el('[data-cifra="leads"] [data-esqueleto]')).not.toBeNull();
    expect(el('[data-bloque="leads-periodo"] [data-esqueleto]')).not.toBeNull();
    expect(texto('[data-cifra="clientes"]')).toContain('40');
    expect(el('[data-cifra="clientes"] [data-esqueleto]')).toBeNull();
  });

  it('mientras carga la primera vez, esqueletos en lugar de cifras y gráficas', async () => {
    await montar({ respuesta: () => NEVER });
    expect(el('[data-cifra="leads"] [data-esqueleto]')).not.toBeNull();
    expect(el('[data-cifra="clientes"] [data-esqueleto]')).not.toBeNull();
    expect(el('[data-bloque="canal"] [data-esqueleto]')).not.toBeNull();
    expect(fabrica.creadas.length).toBe(0);
  });

  it('las secciones que la API manda en null no se pintan', async () => {
    await montar({
      respuesta: dias => of(metricas(dias, { porCanal: null, sla: null, clientes: null, citasHoy: null })),
    });
    expect(el('[data-cifra="clientes"]')).toBeNull();
    expect(el('[data-cifra="citas"]')).toBeNull();
    expect(el('[data-bloque="canal"]')).toBeNull();
    expect(el('[data-bloque="sla"]')).toBeNull();
    expect(el('[data-cifra="leads"]')).not.toBeNull();
  });

  it('clientes viene en las métricas: no se recalcula con otras APIs; las citas de hoy no se repiten como cifra', async () => {
    await montar();
    expect(texto('[data-cifra="clientes"]')).toContain('40');
    expect(el('[data-cifra="citas"]')).toBeNull();
  });

  it('«Tu día» va primero, con tareas, citas de hoy y lo más urgente; debajo, «Cómo va el negocio»', async () => {
    await montar();
    const tuDia = el('[data-tu-dia]')!;
    expect(tuDia).not.toBeNull();
    expect(tuDia.querySelector('[data-bloque="tareas"]')).not.toBeNull();
    expect(tuDia.querySelector('[data-bloque="agenda"]')).not.toBeNull();
    expect(tuDia.querySelector('[data-bloque="urgentes"]')).not.toBeNull();
    const como = el('[data-como-va]')!;
    expect(tuDia.compareDocumentPosition(como) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(como.querySelector('[data-periodo]')).withContext('el periodo va con las cifras').not.toBeNull();
  });

  it('una sola fuente: sin lead:leer también pide las métricas y oculta lo que la API manda en null', async () => {
    await montar({
      permisos: ['cliente:leer', 'cita:leer'],
      respuesta: dias => of(metricas(dias, { leads: null, embudo: null, conversion: null, porCanal: null, sla: null })),
    });
    expect(pedir).toHaveBeenCalledOnceWith(PERIODO_DASHBOARD_POR_DEFECTO);
    expect(pedirPanelLeads).not.toHaveBeenCalled();
    expect(texto('[data-cifra="clientes"] .cifra__valor')).toBe('40');
    expect(el('[data-cifra="leads"]')).toBeNull();
    expect(el('[data-bloque="embudo"]')).toBeNull();
    expect(el('[data-bloque="canal"]')).toBeNull();
    expect(el('[data-bloque="sla"]')).toBeNull();
    expect(el('[data-bloque="temperatura"]')).toBeNull();
    expect(el('[data-periodo]')).toBeNull();
  });

  it('«Por temperatura» lleva a esa vista; «Ver tiempos de respuesta» sale una sola vez; el embudo no lleva a Indicadores', async () => {
    await montar();
    const enlace = (bloque: string) => el(`[data-bloque="${bloque}"] .bloque__enlace`);
    expect(enlace('temperatura')?.textContent?.trim()).toBe('Ver por temperatura');
    expect(enlace('temperatura')?.getAttribute('href')).toBe('/panel/leads?vista=temperatura');
    expect(enlace('sla')?.getAttribute('href')).toBe('/panel/leads?vista=respuesta');
    const tiempos = Array.from(raiz().querySelectorAll('.bloque__enlace')).filter(a => a.textContent?.trim() === 'Ver tiempos de respuesta');
    expect(tiempos.length).toBe(1);
    expect(enlace('embudo')).toBeNull();
    expect(raiz().textContent).not.toContain('Ver Dirección');
  });

  it('sin leads en el periodo, un mensaje en vez de una gráfica vacía', async () => {
    await montar({
      respuesta: dias =>
        of(
          metricas(dias, {
            leads: { serie: serie(dias), total: 0, totalAnterior: 0, promedioDiario: 0 },
            embudo: [{ etapa: 'nuevos', cantidad: 0 }],
          }),
        ),
    });
    expect(el('[data-bloque="leads-periodo"] app-estado-vacio')).not.toBeNull();
    expect(el('[data-bloque="leads-periodo"] app-grafica-area')).toBeNull();
    expect(el('[data-bloque="embudo"] app-estado-vacio')).not.toBeNull();
  });

  it('si suben los leads, la diferencia lleva «+» y el sentido, no solo el color', async () => {
    await montar();
    expect(el('[data-diferencia]')?.dataset.sentido).toBe('sube');
    expect(texto('[data-diferencia]')).toContain('+4');
  });

  it('si bajan los leads, la diferencia lleva «−» y el sentido, no solo el color', async () => {
    await montar({
      respuesta: dias => of(metricas(dias, { leads: { serie: serie(dias), total: 5, totalAnterior: 8, promedioDiario: 0.4 } })),
    });
    expect(el('[data-diferencia]')?.dataset.sentido).toBe('baja');
    expect(texto('[data-diferencia]')).toContain('−3');
  });

  it('las gráficas reciben los datos de la API', async () => {
    await montar();
    const tipos = fabrica.creadas.map(configuracion => configuracion.type);
    expect(tipos).toContain('doughnut');
    const dona = fabrica.creadas.find(configuracion => configuracion.type === 'doughnut');
    expect(dona?.data.labels).toEqual(['WhatsApp', 'Instagram', 'Panel', 'Referido', 'Facebook']);
    expect(dona?.data.datasets[0]?.data).toEqual([4, 2, 1, 1, 0]);
  });
});

describe('Dashboard · gráficas', () => {
  let fabrica: FabricaFalsa;

  beforeEach(() => {
    fabrica = new FabricaFalsa();
    TestBed.configureTestingModule({ providers: [{ provide: FabricaGraficas, useValue: fabrica }] });
  });

  it('el área pone fechas cortas en el eje y actualiza sin recrear la gráfica', async () => {
    const fixture = TestBed.createComponent(GraficaAreaComponent);
    fixture.componentRef.setInput('serie', [
      { fecha: '2026-11-12', leads: 1 },
      { fecha: '2026-11-13', leads: 0 },
      { fecha: '2026-11-14', leads: 2 },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fabrica.creadas.length).toBe(1);
    expect(fabrica.creadas[0]?.type).toBe('line');
    expect(fabrica.creadas[0]?.data.labels).toEqual(['12 nov', '13 nov', '14 nov']);
    expect(fabrica.creadas[0]?.data.datasets[0]?.data).toEqual([1, 0, 2]);
    // La serie también va en una tabla para el lector de pantalla.
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('tbody tr').length).toBe(3);

    fixture.componentRef.setInput('serie', [{ fecha: '2026-11-15', leads: 4 }]);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fabrica.creadas.length).toBe(1);
    expect(fabrica.actualizaciones.length).toBeGreaterThan(0);
    expect(fabrica.creadas[0]?.data.datasets[0]?.data).toEqual([4]);

    fixture.destroy();
    expect(fabrica.destruidas).toEqual(['line']);
  });

  it('la dona resalta el canal al pasar por su fila o al llegar con el teclado', async () => {
    const fixture = TestBed.createComponent(GraficaDonaComponent);
    fixture.componentRef.setInput('canales', [
      { canal: 'whatsapp', cantidad: 6 },
      { canal: 'instagram', cantidad: 3 },
      { canal: 'local', cantidad: 1 },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();
    const raiz = fixture.nativeElement as HTMLElement;
    // Cifra y rótulo del centro, separados por un espacio.
    const centro = () =>
      Array.from(raiz.querySelectorAll('[data-centro] span'))
        .map(parte => parte.textContent?.trim())
        .join(' ');
    const fila = (canal: string) => raiz.querySelector<HTMLElement>(`[data-canal="${canal}"]`)!;

    expect(centro()).toBe('10 leads activos');
    expect(fila('instagram').textContent).toContain('30 %');

    fila('instagram').dispatchEvent(new Event('mouseenter'));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(centro()).toBe('3 Instagram');
    expect(fila('whatsapp').classList.contains('dona__fila--atenuada')).toBeTrue();
    expect(fabrica.actualizaciones).toContain('none');

    fila('instagram').dispatchEvent(new Event('mouseleave'));
    fila('local').dispatchEvent(new Event('focus'));
    fixture.detectChanges();
    expect(centro()).toBe('1 Panel');

    fila('local').dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(centro()).toBe('10 leads activos');
  });

  it('el embudo pasa las etapas del contrato en orden con sus nombres', async () => {
    const fixture = TestBed.createComponent(GraficaEmbudoComponent);
    fixture.componentRef.setInput('etapas', [
      { etapa: 'nuevos', cantidad: 10 },
      { etapa: 'contactados', cantidad: 8 },
      { etapa: 'asesoria_agendada', cantidad: 4 },
      { etapa: 'asistieron', cantidad: 3 },
      { etapa: 'clientes', cantidad: 2 },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fabrica.creadas[0]?.type).toBe('bar');
    expect(fabrica.creadas[0]?.data.labels).toEqual(['Leads nuevos', 'Contactados', ['Asesoría', 'agendada'], 'Asistieron', 'Clientes']);
    expect(fabrica.creadas[0]?.data.datasets[0]?.data).toEqual([10, 8, 4, 3, 2]);
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Pasaron 8 de 10 (80 %)');
  });

  // una tabla no encoge a 1 px con `.visualmente-oculto`; en 360 px la del área y la del
  // embudo ensanchaban el contenido del panel a 460 px. Van dentro de un div oculto, que sí mide 1 px.
  it('las tablas para el lector de pantalla no ensanchan el panel', async () => {
    const dias = Array.from({ length: 14 }, (_, i) => ({ fecha: `2026-11-${String(i + 1).padStart(2, '0')}`, leads: i }));
    const area = TestBed.createComponent(GraficaAreaComponent);
    area.componentRef.setInput('serie', dias);
    const embudo = TestBed.createComponent(GraficaEmbudoComponent);
    embudo.componentRef.setInput('etapas', [
      { etapa: 'nuevos', cantidad: 1198 },
      { etapa: 'contactados', cantidad: 800 },
      { etapa: 'asesoria_agendada', cantidad: 40 },
      { etapa: 'asistieron', cantidad: 30 },
      { etapa: 'clientes', cantidad: 20 },
    ]);
    for (const fixture of [area, embudo]) {
      const host = fixture.nativeElement as HTMLElement;
      Object.assign(host.style, { display: 'block', position: 'relative', overflow: 'auto', width: '200px' });
      fixture.detectChanges();
      await fixture.whenStable();
      expect(host.querySelector('table')?.closest('.visualmente-oculto')).not.toBeNull();
      // Sin la gráfica (el lienzo de prueba mide 300 px), lo único que podría ensanchar es la tabla.
      host.querySelector<HTMLElement>('.lienzo')!.style.display = 'none';
      expect(host.scrollWidth).toBeLessThanOrEqual(201);
    }
  });

  it('el SLA parte la barra en vencidos, por vencer y a tiempo, y cada estado lleva ícono y número', async () => {
    const fixture = TestBed.createComponent(GraficaSlaComponent);
    fixture.componentRef.setInput('sla', { vencidos: 1, porVencer: 1, aTiempo: 2 });
    fixture.detectChanges();
    await fixture.whenStable();
    const conjuntos = fabrica.creadas[0]?.data.datasets ?? [];
    expect(conjuntos.map(conjunto => conjunto.label)).toEqual(['Fuera de plazo', 'Por vencer', 'A tiempo']);
    expect(conjuntos.map(conjunto => conjunto.data)).toEqual([[25], [25], [50]]);
    const raiz = fixture.nativeElement as HTMLElement;
    for (const clave of ['vencidos', 'porVencer', 'aTiempo']) {
      expect(raiz.querySelector(`[data-sla="${clave}"] app-icono`)).not.toBeNull();
    }
    expect(raiz.querySelector('[data-sla="aTiempo"]')?.textContent).toContain('2');
    expect(raiz.textContent).toContain('2 leads piden respuesta ya');
  });
});
