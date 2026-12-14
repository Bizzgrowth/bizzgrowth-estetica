import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import type { FilaPanelLeads, PanelLeadsVista, UsuarioVista } from '@bizzgrowth-crm/contratos';
import { AlmacenDatos } from '../../../../core/shared/datos/almacen-datos.service';
import { SesionService } from '../../../../core/shared/services/sesion.service';
import { VistaRespuestaComponent, textoAntiguedad, textoUltimoContacto } from './vista-respuesta.component';
import { elegirOpcion, opcionesDelSelector } from '../../../../core/shared/components/selector/selector.testing';

/**
 * Leads · vista «Por tiempo de respuesta» (E-P3L ·; hasta
 * la página «Leads por SLA»). Las peticiones pasan por el
 * servicio real y `HttpTestingController`: ninguna sale a la red. Los nombres
 * son [EJEMPLO]. Los nombres de temperatura son los de la vista por
 * temperatura (claves `PIPELINE.*` de es.json), cargados aquí con los mismos
 * valores; los del tiempo de respuesta salen del mapa único de `formato.ts`.
 */

const TEXTOS = {
  PIPELINE: {
    CALIENTE: 'Caliente',
    TIBIO: 'Tibio',
    FRIO: 'Frío',
  },
};

function fila(leadId: string, extra: Partial<FilaPanelLeads> = {}): FilaPanelLeads {
  return {
    leadId,
    nombre: `Lead [EJEMPLO] ${leadId}`,
    canal: 'whatsapp',
    estado: 'nuevo',
    nivel: 'tibio',
    score: 50,
    sla: 'a_tiempo',
    grupo: 'a_tiempo',
    porcentajeSla: 10,
    slaVenceEn: '2026-10-27T15:30:00.000Z',
    primeraRespuestaEn: null,
    creadoEn: '2026-10-27T14:57:00.000Z',
    minutosDesdeCreacion: 3,
    diasDesdeCreacion: 0,
    ultimoContactoEn: null,
    diasDesdeUltimoContacto: null,
    asesora: null,
    esDemo: false,
    ...extra,
  };
}

function panel(extra: Partial<PanelLeadsVista> = {}): PanelLeadsVista {
  const items = [
    fila('l-1', { nivel: 'caliente', sla: 'critico', grupo: 'vencido', porcentajeSla: 158.3, asesora: { id: 'u-b', nombre: 'Asesora [EJEMPLO] Bea' }, minutosDesdeCreacion: 95 }),
    fila('l-2', { nivel: 'caliente', sla: 'vencido', grupo: 'vencido', porcentajeSla: 116.7, slaVenceEn: new Date(Date.now() - 10 * 60_000).toISOString(), asesora: { id: 'u-a', nombre: 'Asesora [EJEMPLO] Ana' }, minutosDesdeCreacion: 70 }),
    fila('l-3', { nivel: 'tibio', sla: 'por_vencer', grupo: 'por_vencer', porcentajeSla: 58.3, minutosDesdeCreacion: 35 }),
    fila('l-4', {
      nivel: 'frio',
      porcentajeSla: null,
      primeraRespuestaEn: '2026-10-24T15:20:00.000Z',
      diasDesdeCreacion: 3,
      minutosDesdeCreacion: 4320,
      ultimoContactoEn: '2026-10-26T15:00:00.000Z',
      diasDesdeUltimoContacto: 1,
      esDemo: true,
    }),
  ];
  return {
    generadoEn: '2026-10-27T15:00:00.000Z',
    slaMinutos: 60,
    alcance: 'todo',
    filtros: { asesora: null, equipo: null },
    matriz: {
      caliente: { vencido: 2, por_vencer: 0, a_tiempo: 0 },
      tibio: { vencido: 0, por_vencer: 1, a_tiempo: 0 },
      frio: { vencido: 0, por_vencer: 0, a_tiempo: 1 },
    },
    porTemperatura: [
      { nivel: 'caliente', total: 2, diasPromedio: 0, diasMaximo: 0, sinContacto: 2 },
      { nivel: 'tibio', total: 1, diasPromedio: 0, diasMaximo: 0, sinContacto: 1 },
      { nivel: 'frio', total: 1, diasPromedio: 3, diasMaximo: 3, sinContacto: 0 },
    ],
    carga: [
      { asesora: { id: 'u-b', nombre: 'Asesora [EJEMPLO] Bea' }, total: 1, vencidos: 1, porVencer: 0, calientes: 1 },
      { asesora: { id: 'u-a', nombre: 'Asesora [EJEMPLO] Ana' }, total: 1, vencidos: 1, porVencer: 0, calientes: 1 },
      { asesora: null, total: 2, vencidos: 0, porVencer: 1, calientes: 0 },
    ],
    items,
    total: items.length,
    truncado: false,
    opciones: {
      asesoras: [
        { id: 'u-a', nombre: 'Asesora [EJEMPLO] Ana' },
        { id: 'u-b', nombre: 'Asesora [EJEMPLO] Bea' },
      ],
      equipos: [{ id: 'e-1', nombre: 'Contact center [EJEMPLO]' }],
    },
    ...extra,
  };
}

describe('Leads · vista por tiempo de respuesta', () => {
  let fixture: ComponentFixture<VistaRespuestaComponent>;
  let http: HttpTestingController;

  async function montar(respuesta: PanelLeadsVista = panel()): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [VistaRespuestaComponent, TranslateModule.forRoot()],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
    }).compileComponents();
    const traductor = TestBed.inject(TranslateService);
    traductor.setTranslation('es', TEXTOS);
    traductor.use('es');
    // La caché de datos va por usuario: sin sesión no se pide nada.
    TestBed.inject(SesionService).usuario.set({ id: 'u-coordinacion', permisos: ['lead:leer'] } as unknown as UsuarioVista);
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(VistaRespuestaComponent);
    fixture.detectChanges();
    const peticion = http.expectOne(r => r.url.endsWith('/scoring/panel-leads'));
    expect(peticion.request.method).toBe('GET');
    expect(peticion.request.params.keys()).toEqual([]);
    peticion.flush(respuesta);
    await fixture.whenStable();
    fixture.detectChanges();
  }

  afterEach(() => http.verify());

  function raiz(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function texto(selector: string): string {
    return (raiz().querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  function elegir(selector: string, valor: string): void {
    if (!raiz().querySelector(selector)) throw new Error(`no está ${selector}`);
    elegirOpcion(raiz(), selector, valor);
    fixture.detectChanges();
  }

  it('Escenario «vista operativa»: conteos por celda, volumen y antigüedad por temperatura, y carga por asesora', async () => {
    await montar();
    expect(texto('[data-celda="caliente-vencido"]')).toBe('2');
    expect(texto('[data-celda="tibio-por_vencer"]')).toBe('1');
    expect(texto('[data-celda="frio-a_tiempo"]')).toBe('1');
    expect(raiz().querySelector('[data-celda="caliente-vencido"]')?.classList).toContain('numero--alerta');
    expect(raiz().querySelector('[data-celda="tibio-vencido"]')?.classList).not.toContain('numero--alerta');
    expect(texto('[data-total-grupo="vencido"]')).toBe('2');
    expect(texto('[data-total-general]')).toBe('4');
    expect(texto('tr[data-temperatura="frio"] th')).toBe('Frío');
    expect(texto('[data-dias-maximo="frio"]')).toBe('3 días');
    expect(texto('[data-dias-promedio="caliente"]')).toBe('0 días');
    expect(texto('tr[data-carga="u-b"]')).toContain('Asesora [EJEMPLO] Bea');
    expect(texto('tr[data-carga="sin-asignar"] th')).toBe('Sin asignar');
    expect(texto('[data-minutos-respuesta]')).toBe('Plazo de primera respuesta: 60 min');
  });

  it('Escenario «aging»: la sección «Fuera de plazo» va primero, resaltada, con la asesora asignada', async () => {
    await montar();
    const secciones = Array.from(raiz().querySelectorAll<HTMLElement>('[data-seccion]')).map(s => s.getAttribute('data-seccion'));
    expect(secciones).toEqual(['vencido', 'por_vencer', 'a_tiempo']);
    const vencido = raiz().querySelector<HTMLElement>('[data-seccion="vencido"]')!;
    expect(vencido.classList).toContain('seccion--vencido');
    expect(vencido.querySelector('h2')?.textContent).toContain('Fuera de plazo');
    const filas = Array.from(vencido.querySelectorAll<HTMLElement>('tr[data-lead]'));
    expect(filas.map(f => f.getAttribute('data-lead'))).toEqual(['l-1', 'l-2']);
    expect(filas[0]!.classList).toContain('fila--resaltada');
    expect(filas[0]!.querySelector('[data-tiempo-respuesta]')?.textContent?.trim()).toBe('Muy retrasado');
    expect(filas[1]!.querySelector('[data-tiempo-respuesta]')?.textContent?.trim()).toBe('Fuera de plazo');
    expect(filas[1]!.querySelector('[data-asesora]')?.textContent?.trim()).toBe('Asesora [EJEMPLO] Ana');
    // El plazo en palabras, nunca en porcentaje del plazo.
    expect(filas[1]!.querySelector('[data-plazo]')?.textContent?.trim()).toBe('Vencido hace 10 min');
    expect(filas[1]!.textContent).not.toContain('%');
    expect(filas[1]!.querySelector('[data-antiguedad]')?.textContent?.trim()).toBe('hoy, hace 1 h');
    const enlace = filas[0]!.querySelector<HTMLAnchorElement>('a')!;
    // Abre la ficha sin salir de la vista.
    expect(enlace.getAttribute('href')).toBe('/panel/leads?vista=respuesta&ficha=l-1');
  });

  it('«A tiempo» va plegado hasta pedirlo; muestra el último contacto, «Respondido» y la marca de ejemplo', async () => {
    await montar();
    expect(raiz().querySelector('[data-seccion="a_tiempo"] tr[data-lead="l-4"]')).toBeNull();
    raiz().querySelector<HTMLButtonElement>('[data-ver-a-tiempo]')!.click();
    fixture.detectChanges();
    const filaATiempo = raiz().querySelector<HTMLElement>('[data-seccion="a_tiempo"] tr[data-lead="l-4"]')!;
    expect(filaATiempo.querySelector('[data-ultimo-contacto]')?.textContent?.trim()).toBe('ayer');
    expect(filaATiempo.querySelector('[data-antiguedad]')?.textContent?.trim()).toBe('hace 3 días');
    expect(filaATiempo.textContent).toContain('Respondido');
    expect(filaATiempo.querySelector('[data-ejemplo]')?.textContent?.trim()).toBe('De ejemplo');
    expect(filaATiempo.querySelector('[data-asesora]')?.textContent?.trim()).toBe('Sin asignar');
  });

  it('filtrar por asesora, por «sin asignar» o por equipo vuelve a pedir con ese filtro', async () => {
    await montar();
    elegir('[data-filtro-asesora]', 'u-a');
    const porAsesora = http.expectOne(r => r.url.endsWith('/scoring/panel-leads'));
    expect(porAsesora.request.params.get('asesora')).toBe('u-a');
    expect(porAsesora.request.params.has('equipo')).toBeFalse();
    porAsesora.flush(panel());
    elegir('[data-filtro-asesora]', 'sin-asignar');
    const sinAsignar = http.expectOne(r => r.url.endsWith('/scoring/panel-leads'));
    expect(sinAsignar.request.params.get('asesora')).toBe('sin-asignar');
    sinAsignar.flush(panel());
    elegir('[data-filtro-equipo]', 'e-1');
    const porEquipo = http.expectOne(r => r.url.endsWith('/scoring/panel-leads'));
    expect(porEquipo.request.params.get('equipo')).toBe('e-1');
    expect(porEquipo.request.params.get('asesora')).toBe('sin-asignar');
    porEquipo.flush(panel());
  });

  it('con alcance propio el filtro dice «Mis leads y sin asignar» y no ofrece a las demás', async () => {
    await montar(panel({ alcance: 'propio', opciones: { asesoras: [{ id: 'u-a', nombre: 'Asesora [EJEMPLO] Ana' }], equipos: [] } }));
    const opciones = opcionesDelSelector(raiz(), '[data-filtro-asesora]').map(o => o.texto);
    expect(opciones).toEqual(['Mis leads y sin asignar', 'Sin asignar', 'Asesora [EJEMPLO] Ana']);
    expect(raiz().querySelector('[data-filtro-equipo]')).toBeNull();
  });

  it('un 403 de la API se muestra con su mensaje y «Reintentar» vuelve a pedir', async () => {
    await montar();
    elegir('[data-filtro-asesora]', 'u-b');
    http
      .expectOne(r => r.url.endsWith('/scoring/panel-leads'))
      .flush({ codigo: 'prohibido', mensaje: 'Solo la coordinación ve la carga de otra asesora.', detalles: [], solicitudId: null }, { status: 403, statusText: 'Forbidden' });
    fixture.detectChanges();
    expect(raiz().textContent).toContain('Solo la coordinación ve la carga de otra asesora.');
    const reintentar = Array.from(raiz().querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.includes('Reintentar'))!;
    reintentar.click();
    http.expectOne(r => r.url.endsWith('/scoring/panel-leads')).flush(panel());
  });

  it('solo lectura y sin botón «Actualizar»: el refresco llega solo y nunca pide otra cosa que GET', async () => {
    await montar();
    raiz().querySelector<HTMLButtonElement>('[data-ver-a-tiempo]')!.click();
    fixture.detectChanges();
    // Los filtros son desplegables del panel (su campo es un botón): no cuentan como acciones.
    const botones = Array.from(raiz().querySelectorAll<HTMLButtonElement>('button:not(.selector__disparador)')).map(b => b.textContent?.trim());
    expect(botones).toEqual(['Ocultar']);
    // Lo que antes hacía el botón lo hace ahora la caché común al invalidar `scoring`.
    TestBed.inject(AlmacenDatos).invalidar('scoring');
    const recarga = http.expectOne(r => r.url.endsWith('/scoring/panel-leads'));
    expect(recarga.request.method).toBe('GET');
    recarga.flush(panel());
    expect(http.match(r => r.method !== 'GET').length).toBe(0);
  });

  it('si el refresco de fondo falla, deja los datos a la vista y avisa de qué hora son', async () => {
    await montar();
    TestBed.inject(AlmacenDatos).invalidar('scoring');
    http
      .expectOne(r => r.url.endsWith('/scoring/panel-leads'))
      .flush({ codigo: 'error', mensaje: 'Falló el servidor', detalles: [], solicitudId: null }, { status: 500, statusText: 'Error' });
    fixture.detectChanges();
    expect(raiz().querySelector('[data-refresco-fallido]')?.textContent).toContain('No pudimos actualizar el panel');
    expect(texto('[data-celda="caliente-vencido"]')).toBe('2');
  });

  it('en pantalla no aparece la sigla «SLA», ni con «A tiempo» desplegado', async () => {
    await montar();
    raiz().querySelector<HTMLButtonElement>('[data-ver-a-tiempo]')!.click();
    fixture.detectChanges();
    expect(raiz().textContent).not.toMatch(/\bSLA\b/);
    expect(texto('[data-bloque="carga"] thead')).toContain('Fuera de plazo');
  });

  it('al cambiar un filtro sigue viendo lo anterior mientras llega lo nuevo, sin volver al logo de carga', async () => {
    await montar();
    elegir('[data-filtro-asesora]', 'u-a');
    expect(raiz().querySelector('app-cargando-marca')).toBeNull();
    expect(texto('[data-celda="caliente-vencido"]')).toBe('2');
    http.expectOne(r => r.url.endsWith('/scoring/panel-leads')).flush(panel());
  });
});

// Sin componente ni HTTP: van aparte para que el orden aleatorio de Jasmine no les pase el `afterEach` de arriba.
describe('Leads · vista por tiempo de respuesta · textos', () => {
  it('textos de antigüedad: el día lo dice la API (el negocio); aquí solo se escribe', () => {
    expect(textoAntiguedad(0, 0)).toBe('hoy, hace 0 min');
    expect(textoAntiguedad(0, 59)).toBe('hoy, hace 59 min');
    expect(textoAntiguedad(0, 60)).toBe('hoy, hace 1 h');
    // Un lead de las 23:59 a las 00:01: la API dice 1 día aunque pasaron 2 minutos.
    expect(textoAntiguedad(1, 2)).toBe('ayer');
    expect(textoAntiguedad(2, 3000)).toBe('hace 2 días');
    expect(textoUltimoContacto(null)).toBe('Sin contacto');
    expect(textoUltimoContacto(0)).toBe('hoy');
    expect(textoUltimoContacto(4)).toBe('hace 4 días');
  });
});
