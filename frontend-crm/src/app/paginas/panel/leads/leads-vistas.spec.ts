import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { Router, provideRouter, type Route } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { TranslateModule } from '@ngx-translate/core';
import { NEVER, of } from 'rxjs';
import type { CodigoPermiso, ConsultaLeads, LeadConConversacion, TarjetaLead } from '@bizzgrowth-crm/contratos';
import { routes } from '../../../app.routes';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { LeadsService } from '../../../core/shared/services/leads.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ScoringService } from '../../../core/shared/services/scoring.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { paginaLeadsSimulada } from './api-leads-simulada';
import { AsignarLeadComponent } from './asignar-lead.component';
import { FichaLeadComponent, type DatosFichaLead } from './ficha-lead.component';
import { ConvertirLeadComponent } from './convertir-lead.component';
import { PasarClienteComponent } from './pasar-cliente.component';
import { LeadsComponent } from './leads.component';

/**
 * Leads con tres vistas: «Lista», «Por temperatura» y «Por
 * tiempo de respuesta», elegidas con `?vista=`. Las páginas sueltas de antes
 * («Pipeline» y «Leads por SLA») son redirecciones a su vista: se prueban con
 * las rutas reales de `app.routes.ts`. Las tres se abren con `lead:leer`, el
 * permiso del módulo y de su API. Datos inventados.
 */

const LEAD: LeadConConversacion = {
  id: 'l-1',
  nombre: 'Lead [EJEMPLO]',
  telefono: '+573000000001',
  canal: 'whatsapp',
  estado: 'nuevo',
  clienteId: null,
  notas: null,
  utmOrigen: 'organico',
  utmCampana: null,
  asignadoA: null,
  servicioInteresId: null,
  creadoEn: '2026-11-16T12:00:00.000Z',
  conversacion: null,
  pipeline: null,
};

const TARJETA: TarjetaLead = {
  leadId: 'l-1',
  nombre: 'Lead [EJEMPLO]',
  telefono: '+573000000001',
  canal: 'whatsapp',
  estado: 'nuevo',
  score: 80,
  nivel: 'caliente',
  detalle: [],
  horasEspera: 1,
  sla: 'a_tiempo',
  primeraRespuestaEn: null,
  creadoEn: '2026-11-16T12:00:00.000Z',
  temperaturaFijada: null,
  asignadoA: null,
};

const hijosPanel = (): Route[] => routes.find(r => r.path === 'panel')!.children!;

describe('Leads · rutas viejas de «Pipeline» y «Leads por SLA»', () => {
  it('ya no cargan su pantalla: redirigen a la vista de Leads', () => {
    const porRuta = new Map(hijosPanel().map(r => [r.path, r]));
    expect(porRuta.get('leads-sla')?.redirectTo).toBe('/panel/leads?vista=respuesta');
    expect(porRuta.get('pipeline')?.redirectTo).toBe('/panel/leads?vista=temperatura');
    expect(porRuta.get('leads-sla')?.loadComponent).toBeUndefined();
    expect(porRuta.get('pipeline')?.loadComponent).toBeUndefined();
    // «Pipeline» (antes «Pipeline asesoras») sigue en su ruta: la usan Chatwoot y su menú nativo.
    expect(porRuta.get('pipeline-asesoras')?.loadComponent).toBeDefined();
  });
});

describe('Leads · selector de vista', () => {
  let abrir: jasmine.Spy;
  let notificador: jasmine.SpyObj<NotificadorService>;

  /** Navega con las redirecciones reales y `leads` montado como en el panel. */
  async function navegar(url: string, permisos: CodigoPermiso[] = ['lead:leer']): Promise<RouterTestingHarness> {
    const redirecciones = hijosPanel().filter(r => r.path === 'leads-sla' || r.path === 'pipeline');
    abrir = jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(undefined) });
    notificador = jasmine.createSpyObj<NotificadorService>('NotificadorService', ['exito', 'error', 'aviso']);
    TestBed.configureTestingModule({
      imports: [TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([{ path: 'panel', children: [{ path: 'leads', component: LeadsComponent }, ...redirecciones] }]),
        {
          provide: WhatsappService,
          useValue: {
            // la página la corta el servidor; aquí, la misma función que usa el backend.
            paginaLeads: (consulta: ConsultaLeads) => of(paginaLeadsSimulada([LEAD], consulta, false)),
            cambios: () => NEVER,
          },
        },
        { provide: LeadsService, useValue: { eliminar: jasmine.createSpy('eliminar') } },
        // Las vistas se montan, pero sus datos no llegan: aquí se prueba qué vista sale.
        { provide: ScoringService, useValue: { kanban: () => NEVER, panelLeads: () => NEVER, columna: () => NEVER } },
        {
          provide: SesionService,
          useValue: {
            puede: (p: CodigoPermiso) => permisos.includes(p),
            usuario: signal({ id: 'u-1', permisos }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
        { provide: NotificadorService, useValue: notificador },
      ],
    });
    TestBed.overrideProvider(MatDialog, { useValue: { open: abrir } });
    // LeadsComponent importa MatDialogModule y crea su propio MatDialog: el falso va en sus proveedores.
    TestBed.overrideComponent(LeadsComponent, { add: { providers: [{ provide: MatDialog, useValue: { open: abrir } }] } });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    await pintar(harness);
    return harness;
  }

  async function pintar(harness: RouterTestingHarness): Promise<HTMLElement> {
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    return harness.fixture.nativeElement as HTMLElement;
  }

  const url = () => TestBed.inject(Router).url;
  const leads = (harness: RouterTestingHarness) => harness.routeDebugElement!.componentInstance as LeadsComponent;
  const raiz = (harness: RouterTestingHarness) => harness.fixture.nativeElement as HTMLElement;

  it('sin ?vista= es la lista; el selector ofrece las tres vistas como enlaces, con la activa marcada', async () => {
    const harness = await navegar('/panel/leads');
    const enlaces = Array.from(raiz(harness).querySelectorAll<HTMLAnchorElement>('nav[data-vistas] a'));
    expect(raiz(harness).querySelector('nav[data-vistas]')?.getAttribute('aria-label')).toBeTruthy();
    expect(enlaces.map(a => a.textContent?.trim())).toEqual(['Lista', 'Por temperatura', 'Por tiempo de respuesta']);
    expect(enlaces.map(a => a.getAttribute('href'))).toEqual([
      '/panel/leads',
      '/panel/leads?vista=temperatura',
      '/panel/leads?vista=respuesta',
    ]);
    expect(enlaces.map(a => a.getAttribute('aria-current'))).toEqual(['page', null, null]);
    expect(raiz(harness).querySelector('[data-tarjeta-lead]')).not.toBeNull();
    expect(raiz(harness).querySelector('app-vista-temperatura')).toBeNull();
  });

  it('pulsar «Por temperatura» cambia la URL y la vista, sin salir de Leads', async () => {
    const harness = await navegar('/panel/leads');
    raiz(harness).querySelector<HTMLAnchorElement>('[data-vista="temperatura"]')!.click();
    const pantalla = await pintar(harness);
    expect(url()).toBe('/panel/leads?vista=temperatura');
    expect(leads(harness).vista()).toBe('temperatura');
    expect(pantalla.querySelector('app-vista-temperatura')).not.toBeNull();
    expect(pantalla.querySelector('[data-vista="temperatura"]')?.getAttribute('aria-current')).toBe('page');
    // La búsqueda y el canal son de Leads y siguen arriba; los estados y la lista, no.
    expect(pantalla.querySelector('[data-buscar]')).not.toBeNull();
    expect(pantalla.querySelector('.estados')).toBeNull();
    expect(pantalla.querySelector('[data-tarjeta-lead]')).toBeNull();
  });

  it('/panel/pipeline lleva a la vista «Por temperatura»', async () => {
    const harness = await navegar('/panel/pipeline');
    expect(url()).toBe('/panel/leads?vista=temperatura');
    expect(raiz(harness).querySelector('app-vista-temperatura')).not.toBeNull();
  });

  it('/panel/leads-sla lleva a la vista «Por tiempo de respuesta», sin los filtros de la lista', async () => {
    const harness = await navegar('/panel/leads-sla');
    expect(url()).toBe('/panel/leads?vista=respuesta');
    expect(raiz(harness).querySelector('app-vista-respuesta')).not.toBeNull();
    expect(raiz(harness).querySelector('[data-buscar]')).toBeNull();
  });

  it('con solo lead:leer se ofrecen las tres vistas: un permiso por módulo', async () => {
    const harness = await navegar('/panel/leads?vista=temperatura', ['lead:leer']);
    const opciones = Array.from(raiz(harness).querySelectorAll('nav[data-vistas] a, nav[data-vistas] button')).map(e => e.textContent?.trim());
    expect(opciones).toEqual(['Lista', 'Por temperatura', 'Por tiempo de respuesta']);
    expect(leads(harness).vista()).toBe('temperatura');
    expect(raiz(harness).querySelector('app-vista-temperatura')).not.toBeNull();
  });

  it('cada tarjeta dice su asesora y, con permiso, abre «Asignar»; con el lead y si tiene conversación', async () => {
    const harness = await navegar('/panel/leads');
    const boton = raiz(harness).querySelector<HTMLButtonElement>('[data-tarjeta-lead] [data-accion="asignar"]');
    expect(boton?.textContent).toContain('Sin asesora');
    boton!.click();
    expect(abrir).toHaveBeenCalledTimes(1);
    expect(abrir.calls.mostRecent().args[0]).toBe(AsignarLeadComponent);
    expect(abrir.calls.mostRecent().args[1].data).toEqual({ lead: { id: 'l-1', nombre: 'Lead [EJEMPLO]', asignadoA: null }, conConversacion: false });
  });

  it('sin permiso de escribir en Leads no sale «Asignar»', async () => {
    const harness = await navegar('/panel/leads', []);
    expect(raiz(harness).querySelector('[data-accion="asignar"]')).toBeNull();
  });

  it('una ?vista= desconocida enseña la lista', async () => {
    const harness = await navegar('/panel/leads?vista=otra');
    expect(leads(harness).vista()).toBe('lista');
  });

  it('una tarjeta de «Por temperatura» abre la ficha de Leads en modo pipeline; lo que cambie en ella refresca todo', async () => {
    const harness = await navegar('/panel/leads?vista=temperatura');
    const invalidar = spyOn(TestBed.inject(AlmacenDatos), 'invalidar').and.callThrough();
    abrir.and.returnValue({ afterClosed: () => of('actualizado') });
    leads(harness).abrirTarjeta({ lead: LEAD, tarjeta: TARJETA });
    expect(abrir).toHaveBeenCalledTimes(1);
    expect(abrir.calls.mostRecent().args[0]).toBe(FichaLeadComponent);
    const datos = abrir.calls.mostRecent().args[1].data as DatosFichaLead;
    expect(datos.pipeline?.tarjeta).toBe(TARJETA);
    expect(datos.lead.id).toBe('l-1');
    expect(invalidar).toHaveBeenCalledWith('leads', 'scoring', 'panel', 'clientes');
  });

  it('«Pasar a cliente» desde la ficha abre su diálogo; hecho, refresca Clientes; si faltan datos, va a «Convertir»', async () => {
    const harness = await navegar('/panel/leads');
    const invalidar = spyOn(TestBed.inject(AlmacenDatos), 'invalidar').and.callThrough();
    const respuestas = [of('pasar_cliente'), of({ leadId: 'l-1', clienteId: 'p-1', resultado: 'creado', enlazaPor: null, salioDelPipeline: true })];
    abrir.and.callFake(() => ({ afterClosed: () => respuestas.shift() ?? of(undefined) }));
    leads(harness).abrirFicha(LEAD);
    expect(abrir.calls.argsFor(1)[0]).toBe(PasarClienteComponent);
    expect(abrir.calls.argsFor(1)[1].data.lead.id).toBe('l-1');
    expect(invalidar).toHaveBeenCalledWith('leads', 'scoring', 'panel', 'clientes');

    abrir.calls.reset();
    const otra = [of('convertir'), of(undefined)];
    abrir.and.callFake(() => ({ afterClosed: () => otra.shift() ?? of(undefined) }));
    leads(harness).pasarCliente(LEAD);
    expect(abrir.calls.argsFor(0)[0]).toBe(PasarClienteComponent);
    expect(abrir.calls.argsFor(1)[0]).toBe(ConvertirLeadComponent);
  });

  it('?ficha= abre la ficha sin salir de la vista y se quita de la URL', async () => {
    const harness = await navegar('/panel/leads?vista=respuesta&ficha=l-1');
    await pintar(harness);
    expect(abrir).toHaveBeenCalledTimes(1);
    expect((abrir.calls.mostRecent().args[1].data as DatosFichaLead).lead.id).toBe('l-1');
    expect(url()).toBe('/panel/leads?vista=respuesta');
    expect(raiz(harness).querySelector('app-vista-respuesta')).not.toBeNull();
  });

  it('?ficha= de un lead que no llega (ajeno o borrado) lo dice, en vez de quedarse callado', async () => {
    const harness = await navegar('/panel/leads?ficha=l-ajeno');
    await pintar(harness);
    expect(abrir).not.toHaveBeenCalled();
    expect(notificador.aviso).toHaveBeenCalledOnceWith('APP.FICHA_NO_DISPONIBLE.LEAD');
    expect(notificador.error).not.toHaveBeenCalled();
    expect(url()).toBe('/panel/leads');
  });
});
