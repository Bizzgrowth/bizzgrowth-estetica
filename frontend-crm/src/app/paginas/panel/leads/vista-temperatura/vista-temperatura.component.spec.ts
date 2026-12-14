import type { CdkDragDrop } from '@angular/cdk/drag-drop';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { NEVER, of, throwError, type Observable } from 'rxjs';
import type { ColumnaKanban, CuentaVista, KanbanLeads, TarjetaLead, UsuarioVista } from '@bizzgrowth-crm/contratos';
import { AlmacenDatos } from '../../../../core/shared/datos/almacen-datos.service';
import { AtencionPagina } from '../../../../core/shared/datos/atencion-pagina.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { ScoringService } from '../../../../core/shared/services/scoring.service';
import { SesionService } from '../../../../core/shared/services/sesion.service';
import { VistaTemperaturaComponent, type TarjetaPulsada } from './vista-temperatura.component';
import { ConfigurarScoringComponent } from '../reglas-temperatura/configurar-scoring.component';
import { opcionesDelSelector } from '../../../../core/shared/components/selector/selector.testing';

/**
 * Leads · vista «Por temperatura» (hasta, la página
 * «Pipeline»). Crear, la ficha, convertir, eliminar, la búsqueda y el canal
 * son de Leads: esta vista recibe búsqueda y canal como entradas y, al pulsar
 * una tarjeta, avisa a Leads (`abrir`) para que abra la ficha.
 *
 * (antes a): una tarjeta con la temperatura puesta a
 * mano (en Chatwoot o aquí) lleva la insignia «a mano» y se puede volver a
 * arrastrar: la última decisión de una persona manda.
 *
 * Rediseño: total real por columna y «Ver más», perdidos
 * ocultos salvo «Mostrar perdidos», filtros sobre lo cargado, sin
 * «Recalcular» y con «Reglas de prioridad». La lectura va con
 * la caché común (`recurso`): el refresco de fondo conserva lo de «Ver más»
 * sin repetir, no redibuja durante un arrastre y escribir invalida `scoring`,
 * `leads` y `panel`. Datos inventados.
 */

function tarjeta(leadId: string, fijada: TarjetaLead['temperaturaFijada'], extra: Partial<TarjetaLead> = {}): TarjetaLead {
  return {
    leadId,
    nombre: `Lead ${leadId} [EJEMPLO]`,
    telefono: '+573000000000',
    canal: 'whatsapp',
    estado: 'nuevo',
    score: 80,
    nivel: 'caliente',
    detalle: [],
    horasEspera: 1,
    sla: 'a_tiempo',
    primeraRespuestaEn: null,
    creadoEn: '2026-11-04T15:00:00.000Z',
    temperaturaFijada: fijada,
    asignadoA: null,
    ...extra,
  };
}

/** La pestaña siempre visible y sin diálogos: la prueba no depende de `document`. */
const ATENCION = { visible: () => true, dialogoAbierto: () => false, alVolver: NEVER };

describe('Leads · vista por temperatura', () => {
  let fixture: ComponentFixture<VistaTemperaturaComponent>;
  let abrir: jasmine.Spy;
  let reclasificar: jasmine.Spy;
  let kanban: jasmine.Spy;
  let columna: jasmine.Spy;
  let error: jasmine.Spy;
  let invalidar: jasmine.Spy;

  const FIJADA = tarjeta('fijada', { por: 'Asesora [EJEMPLO]', en: '2026-11-04T17:00:00.000Z' });
  const LIBRE = tarjeta('libre', null, { canal: 'instagram', asignadoA: { id: 'a-1', nombre: 'Asesora Uno [EJEMPLO]' } });

  async function montar(
    permisos: boolean | string[] = true,
    datos?: KanbanLeads,
    primeraRespuesta?: Observable<KanbanLeads>,
  ): Promise<void> {
    const respuesta: KanbanLeads = datos ?? { caliente: [FIJADA, LIBRE], tibio: [], frio: [], slaMinutos: 30 };
    abrir = jasmine.createSpy('open');
    reclasificar = jasmine.createSpy('reclasificar').and.returnValue(of(LIBRE));
    kanban = jasmine.createSpy('kanban').and.returnValue(primeraRespuesta ?? of(respuesta));
    columna = jasmine.createSpy('columna');
    error = jasmine.createSpy('error');
    const puede = (permiso: string) => (Array.isArray(permisos) ? permisos.includes(permiso) : permisos);
    // Lo que la caché lee de la sesión (usuario y cuenta) más los permisos.
    const sesion = {
      puede,
      usuario: signal({ id: 'u-1' } as UsuarioVista),
      cuentaActiva: signal({ id: 'cuenta-1' } as CuentaVista),
      cuentaId: () => 'cuenta-1',
    };
    await TestBed.configureTestingModule({
      imports: [VistaTemperaturaComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: ScoringService, useValue: { kanban, columna, reclasificar } },
        { provide: SesionService, useValue: sesion },
        { provide: AtencionPagina, useValue: ATENCION },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error } },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: abrir } })
      .compileComponents();
    invalidar = spyOn(TestBed.inject(AlmacenDatos), 'invalidar').and.callThrough();
    fixture = TestBed.createComponent(VistaTemperaturaComponent);
    await estabilizar();
  }

  async function estabilizar(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function raiz(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function articulo(leadId: string): HTMLElement {
    const nombre = `Lead ${leadId} [EJEMPLO]`;
    const todos = Array.from(raiz().querySelectorAll<HTMLElement>('article.tarjeta'));
    const elegido = todos.find((a) => a.querySelector('.tarjeta__nombre')?.textContent?.trim() === nombre);
    if (!elegido) throw new Error(`no está la tarjeta ${leadId}`);
    return elegido;
  }

  function idsCaliente(): string[] {
    return fixture.componentInstance.columnas()[0]!.visibles.map(t => t.leadId);
  }

  describe(' temperatura a mano', () => {
    it('la puesta a mano lleva la insignia y se puede arrastrar; la otra, como siempre', async () => {
      await montar();
      const fijada = articulo('fijada');
      expect(fijada.querySelector('[data-prueba="fijada"]')).not.toBeNull();
      expect(fijada.hasAttribute('data-fijada')).toBeTrue();
      expect(fijada.classList).not.toContain('cdk-drag-disabled');
      expect(fijada.querySelector('.tarjeta__asa')).toBeNull();

      const libre = articulo('libre');
      expect(libre.querySelector('[data-prueba="fijada"]')).toBeNull();
      expect(libre.hasAttribute('data-fijada')).toBeFalse();
      expect(libre.classList).not.toContain('cdk-drag-disabled');
      expect(libre.querySelector('.tarjeta__asa')).not.toBeNull();
    });

    it('la ayuda de la insignia dice quién la fijó', async () => {
      await montar();
      const ayuda = fixture.componentInstance.ayudaFijada(FIJADA);
      expect(ayuda).toBe('PIPELINE.FIJADA_AYUDA');
      expect(fixture.componentInstance.ayudaFijada(LIBRE)).toBe('');
      expect(articulo('fijada').querySelector('[data-prueba="fijada"]')?.getAttribute('aria-label')).toBe(ayuda);
    });

    it('soltar una puesta a mano en otra columna pide la justificación, como cualquier otra', async () => {
      await montar();
      abrir.and.returnValue({ afterClosed: () => of(undefined) });
      fixture.componentInstance.soltar({ item: { data: FIJADA } } as unknown as CdkDragDrop<TarjetaLead[]>, 'frio');
      expect(abrir).toHaveBeenCalledTimes(1);
      expect(error).not.toHaveBeenCalled();
    });

    it('una libre sí pide la justificación (el camino de siempre)', async () => {
      await montar();
      abrir.and.returnValue({ afterClosed: () => of(undefined) });
      fixture.componentInstance.soltar({ item: { data: LIBRE } } as unknown as CdkDragDrop<TarjetaLead[]>, 'frio');
      expect(abrir).toHaveBeenCalledTimes(1);
    });

    it('sin permiso de reclasificar, ninguna se arrastra (y la fijada sigue diciendo «fijada»)', async () => {
      await montar(false);
      expect(articulo('libre').classList).toContain('cdk-drag-disabled');
      expect(articulo('fijada').querySelector('[data-prueba="fijada"]')).not.toBeNull();
    });
  });

  describe('cabecera de la vista', () => {
    it('sin «Recalcular» ni «Nuevo lead»; el engranaje «Reglas de temperatura» abre las reglas', async () => {
      await montar(true);
      expect(raiz().textContent).not.toContain('PIPELINE.RECALCULAR');
      expect(raiz().querySelector('[data-prueba="nuevo-lead"]')).toBeNull();
      expect(raiz().querySelector('app-cabecera-pagina')).toBeNull();
      const reglas = raiz().querySelector<HTMLButtonElement>('[data-prueba="reglas"]')!;
      expect(reglas.textContent).toContain('Reglas de temperatura');
      reglas.click();
      expect(abrir).toHaveBeenCalledTimes(1);
      expect(abrir.calls.mostRecent().args[0]).toBe(ConfigurarScoringComponent);
    });

    it('sin el permiso de las reglas no sale el engranaje', async () => {
      await montar(['lead:leer']);
      expect(raiz().querySelector('[data-prueba="reglas"]')).toBeNull();
    });

    it('el enlace al Pipeline sale solo con su módulo', async () => {
      await montar(['lead:leer']);
      expect(raiz().querySelector('[data-prueba="enlace-asesoras"]')).toBeNull();
      TestBed.resetTestingModule();
      await montar(true);
      const enlace = raiz().querySelector('[data-prueba="enlace-asesoras"]');
      expect(enlace?.getAttribute('href')).toBe('/panel/pipeline-asesoras');
      expect(enlace?.textContent).toContain('Pipeline');
      expect(enlace?.textContent).not.toContain('asesoras');
    });

    it('sin buscador ni canal propios: son los de Leads', async () => {
      await montar(true);
      expect(raiz().querySelector('input[type="search"]')).toBeNull();
      expect(raiz().querySelector('#pipeline-canal')).toBeNull();
    });
  });

  describe('columnas con total y «Ver más»', () => {
    const MAS = tarjeta('mas', null, { score: 70 });
    const NUEVA = tarjeta('nueva', null, { score: 99 });

    function datosPaginados(caliente: TarjetaLead[] = [LIBRE], cursor: string | null = 'cursor-1'): KanbanLeads {
      return {
        caliente,
        tibio: [],
        frio: [],
        slaMinutos: 30,
        columnas: {
          caliente: { nivel: 'caliente', total: 42, siguienteCursor: cursor },
          tibio: { nivel: 'tibio', total: 0, siguienteCursor: null },
          frio: { nivel: 'frio', total: 0, siguienteCursor: null },
        },
        porColumna: 20,
      };
    }

    async function verMas(): Promise<void> {
      const pagina: ColumnaKanban = { nivel: 'caliente', total: 42, tarjetas: [LIBRE, MAS], siguienteCursor: null };
      columna.and.returnValue(of(pagina));
      raiz().querySelector<HTMLButtonElement>('[data-columna="caliente"] [data-prueba="ver-mas"]')!.click();
      await estabilizar();
    }

    it('la cabecera muestra el total real, no cuántas llegaron', async () => {
      await montar(true, datosPaginados());
      const caliente = raiz().querySelector('[data-columna="caliente"] [data-prueba="total-columna"]');
      expect(caliente?.textContent?.trim()).toBe('42');
    });

    it('«Ver más» trae las siguientes con el cursor, sin repetir las que ya están', async () => {
      await montar(true, datosPaginados());
      await verMas();
      expect(columna).toHaveBeenCalledWith('caliente', 'cursor-1', { incluirPerdidos: false });
      expect(idsCaliente()).toEqual(['libre', 'mas']);
      expect(raiz().querySelector('[data-columna="caliente"] [data-prueba="ver-mas"]')).toBeNull();
    });

    it('el refresco de fondo conserva lo de «Ver más» y no lo repite si ahora llega entre las primeras', async () => {
      await montar(true, datosPaginados());
      await verMas();

      // Entra un lead nuevo arriba: lo extra sigue debajo.
      kanban.and.returnValue(of(datosPaginados([NUEVA, LIBRE], 'cursor-2')));
      fixture.componentInstance.kanban.recargar();
      await estabilizar();
      expect(idsCaliente()).toEqual(['nueva', 'libre', 'mas']);
      // El cursor sigue siendo el de lo ya cargado (no hay más), no el de la primera página.
      expect(raiz().querySelector('[data-columna="caliente"] [data-prueba="ver-mas"]')).toBeNull();

      // «mas» sube a las primeras 20: manda el dato nuevo y no sale dos veces.
      kanban.and.returnValue(of(datosPaginados([NUEVA, MAS, LIBRE], null)));
      fixture.componentInstance.kanban.recargar();
      await estabilizar();
      expect(idsCaliente()).toEqual(['nueva', 'mas', 'libre']);
    });

    it('durante un arrastre el refresco no redibuja el tablero; al soltar, sí', async () => {
      await montar(true, datosPaginados());
      fixture.componentInstance.alEmpezarArrastre();
      kanban.and.returnValue(of(datosPaginados([NUEVA, LIBRE])));
      fixture.componentInstance.kanban.recargar();
      await estabilizar();
      expect(idsCaliente()).toEqual(['libre']);

      fixture.componentInstance.alTerminarArrastre();
      await estabilizar();
      expect(idsCaliente()).toEqual(['nueva', 'libre']);
    });
  });

  describe('filtros', () => {
    it('«Mostrar perdidos» vuelve a pedir el tablero con los perdidos', async () => {
      await montar();
      expect(kanban).toHaveBeenCalledWith({ incluirPerdidos: false });
      const casilla = raiz().querySelector<HTMLInputElement>('[data-prueba="mostrar-perdidos"]')!;
      casilla.checked = true;
      casilla.dispatchEvent(new Event('change'));
      await estabilizar();
      expect(kanban).toHaveBeenCalledWith({ incluirPerdidos: true });
    });

    it('la búsqueda y el canal de Leads, y la asesora, filtran lo cargado sin pedir nada', async () => {
      await montar();
      const componente = fixture.componentInstance;
      expect(idsCaliente()).toEqual(['fijada', 'libre']);

      fixture.componentRef.setInput('canal', 'instagram');
      expect(idsCaliente()).toEqual(['libre']);
      expect(componente.hayFiltros()).toBeTrue();
      expect(componente.hayFiltrosPropios()).toBeFalse();
      fixture.componentRef.setInput('canal', '');

      componente.filtroAsesora.set('sin-asignar');
      expect(idsCaliente()).toEqual(['fijada']);
      componente.filtroAsesora.set('a-1');
      expect(idsCaliente()).toEqual(['libre']);
      componente.filtroAsesora.set('');

      fixture.componentRef.setInput('busqueda', 'fijada');
      expect(idsCaliente()).toEqual(['fijada']);
      // Por celular, con al menos 3 dígitos (la misma regla que la lista).
      fixture.componentRef.setInput('busqueda', '0000');
      expect(idsCaliente()).toEqual(['fijada', 'libre']);
      expect(kanban).toHaveBeenCalledTimes(1);
    });

    it('el tiempo de respuesta filtra con los textos del mapa único, sin la sigla', async () => {
      await montar(true, {
        caliente: [LIBRE, tarjeta('tarde', null, { sla: 'critico' })],
        tibio: [],
        frio: [],
        slaMinutos: 30,
      });
      const opciones = opcionesDelSelector(raiz(), '[data-filtro-plazo]').map(o => o.texto);
      expect(opciones).toEqual(['Cualquiera', 'A tiempo', 'Por vencer', 'Fuera de plazo', 'Muy retrasado']);
      fixture.componentInstance.filtroPlazo.set('critico');
      expect(idsCaliente()).toEqual(['tarde']);
      fixture.detectChanges();
      expect(articulo('tarde').textContent).toContain('Muy retrasado');
      expect(raiz().textContent).not.toMatch(/SLA/);
    });
  });

  describe('carga y escrituras', () => {
    it('la primera carga enseña el logo con el círculo y no el tablero; los filtros ya están', async () => {
      await montar(true, undefined, NEVER);
      expect(raiz().querySelector('app-cargando-marca')).not.toBeNull();
      expect(raiz().querySelector('.tablero')).toBeNull();
      expect(raiz().querySelector('[data-prueba="mostrar-perdidos"]')).not.toBeNull();
    });

    it('cuando llegan los datos, el tablero entra y el logo se va', async () => {
      await montar();
      expect(raiz().querySelector('app-cargando-marca')).toBeNull();
      expect(raiz().querySelector('.contenido .tablero')).not.toBeNull();
    });

    it('sin datos y con error: «Reintentar» vuelve a pedir', async () => {
      const fallo = { codigo: 'ERROR', mensaje: 'Falló el servidor [EJEMPLO]', detalles: [], solicitudId: null, estado: 500 };
      await montar(true, undefined, throwError(() => fallo));
      expect(raiz().textContent).toContain('Falló el servidor [EJEMPLO]');
      kanban.and.returnValue(of({ caliente: [LIBRE], tibio: [], frio: [], slaMinutos: 30 }));
      raiz().querySelector<HTMLButtonElement>('app-estado-vacio button')!.click();
      await estabilizar();
      expect(kanban).toHaveBeenCalledTimes(2);
      expect(idsCaliente()).toEqual(['libre']);
    });

    it('reclasificar arrastrando invalida scoring, leads y panel', async () => {
      await montar();
      abrir.and.returnValue({ afterClosed: () => of('Me pidió cita por teléfono [EJEMPLO]') });
      fixture.componentInstance.soltar({ item: { data: LIBRE } } as unknown as CdkDragDrop<TarjetaLead[]>, 'frio');
      expect(reclasificar).toHaveBeenCalledWith('libre', 'frio', 'Me pidió cita por teléfono [EJEMPLO]');
      expect(invalidar).toHaveBeenCalledWith('scoring', 'leads', 'panel', 'clientes');
    });

    it('pulsar una tarjeta no abre nada aquí: le pide la ficha a Leads con el lead y la tarjeta', async () => {
      await montar();
      const pedidas: TarjetaPulsada[] = [];
      fixture.componentInstance.abrir.subscribe(pulsada => pedidas.push(pulsada));
      articulo('libre').querySelector<HTMLButtonElement>('.tarjeta__abrir')!.click();
      expect(abrir).not.toHaveBeenCalled();
      expect(pedidas.length).toBe(1);
      expect(pedidas[0]!.tarjeta).toBe(LIBRE);
      expect(pedidas[0]!.lead.id).toBe('libre');
      expect(pedidas[0]!.lead.notas).toBeNull();
    });

    it('lo de «Ver más» se descarta cuando Leads avisa de que escribió algo', async () => {
      await montar(true, {
        caliente: [LIBRE],
        tibio: [],
        frio: [],
        slaMinutos: 30,
        columnas: {
          caliente: { nivel: 'caliente', total: 2, siguienteCursor: 'cursor-1' },
          tibio: { nivel: 'tibio', total: 0, siguienteCursor: null },
          frio: { nivel: 'frio', total: 0, siguienteCursor: null },
        },
        porColumna: 20,
      });
      columna.and.returnValue(of({ nivel: 'caliente', total: 2, tarjetas: [FIJADA], siguienteCursor: null }));
      fixture.componentInstance.verMas('caliente');
      expect(idsCaliente()).toEqual(['libre', 'fijada']);
      fixture.componentInstance.descartarExtras();
      expect(idsCaliente()).toEqual(['libre']);
    });
  });
});
