import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import type { CodigoPermiso, ServicioVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ServiciosService } from '../../../core/shared/services/servicios.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { ImportarPreciosComponent } from './precios/importar-precios.component';
import { FormularioServicioComponent } from './formulario-servicio.component';
import { ServiciosComponent, coincideBusquedaServicio } from './servicios.component';
import { elegirOpcion, opcionesDelSelector } from '../../../core/shared/components/selector/selector.testing';

/**
 * Rediseño: filtros de la lista de servicios. Todo se
 * filtra en el navegador (la lista llega entera) y las opciones salen de los
 * propios servicios: un filtro que no puede separar nada no se enseña.
 * También: el + del botón «Nuevo servicio» va dentro de `.boton` y el
 * formulario recibe las categorías existentes como sugerencia.
 */

const CATALOGO: ServicioVista[] = [
  {
    id: 'p-1',
    codigo: 'TOX',
    nombre: 'Consultoría estratégica',
    categoria: 'Aplicaciones',
    descripcionPublica: 'Relaja los músculos de la expresión. [EJEMPLO]',
    requiereAsesoria: true,
    activo: true,
  },
  {
    id: 'p-2',
    codigo: 'HIA',
    nombre: 'Plan anual',
    categoria: 'Aplicaciones',
    descripcionPublica: 'Servicio mensual con seguimiento. [EJEMPLO]',
    requiereAsesoria: true,
    activo: true,
  },
  {
    id: 'p-3',
    codigo: 'LIM',
    nombre: 'Servicio básico',
    categoria: 'Premium',
    descripcionPublica: 'Revisión completa de la cuenta. [EJEMPLO]',
    requiereAsesoria: false,
    activo: true,
  },
  {
    id: 'p-4',
    codigo: 'PEE',
    nombre: 'Peeling químico',
    categoria: 'Premium',
    descripcionPublica: 'Renueva la configuración de tu cuenta. [EJEMPLO]',
    requiereAsesoria: false,
    activo: false,
  },
];

describe('ServiciosComponent · filtros y lista (rediseño)', () => {
  let fixture: ComponentFixture<ServiciosComponent>;
  let abrir: jasmine.Spy;

  let listar: jasmine.Spy;
  let catalogo: jasmine.Spy;
  let actualizar: jasmine.Spy;

  /**
   * Un solo módulo: lo que se ve lo da la sesión, no la ruta. `administra`: el módulo y su acción reservada;
   * `consulta`: solo el módulo; `soloLectura`: administra pero su rol solo consulta.
   */
  async function montar(items: ServicioVista[] = CATALOGO, modo: 'administra' | 'consulta' | 'soloLectura' = 'administra'): Promise<void> {
    const permisos: CodigoPermiso[] = modo === 'consulta' ? ['servicio:leer'] : ['servicio:leer', 'servicio:administrar'];
    abrir = jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(undefined) });
    listar = jasmine.createSpy('listar').and.returnValue(of({ items, siguienteCursor: null }));
    catalogo = jasmine.createSpy('catalogo').and.returnValue(of({ items, siguienteCursor: null }));
    actualizar = jasmine.createSpy('actualizar').and.returnValue(of(items[0]));
    await TestBed.configureTestingModule({
      imports: [ServiciosComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: ServiciosService, useValue: { listar, catalogo, actualizar } },
        {
          provide: SesionService,
          useValue: {
            puede: (p: CodigoPermiso) => permisos.includes(p),
            soloLectura: () => modo === 'soloLectura',
            // La caché de lecturas (`AlmacenDatos`) separa por usuario y cuenta.
            usuario: signal({ id: 'u-prueba', permisos }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error']) },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: abrir } })
      .compileComponents();
    fixture = TestBed.createComponent(ServiciosComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const el = (selector: string) => raiz().querySelector<HTMLElement>(selector);
  const filas = () => Array.from(raiz().querySelectorAll<HTMLElement>('[data-servicio]')).map(f => f.dataset.servicio);
  const conteo = () => el('[data-conteo]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  function elegir(selector: string, valor: string): void {
    elegirOpcion(raiz(), selector, valor);
    fixture.detectChanges();
  }

  it('sin filtros enseña todo el catálogo, con categoría, asesoría y estado disponibles', async () => {
    await montar();
    expect(filas()).toEqual(['p-1', 'p-2', 'p-3', 'p-4']);
    expect(el('[data-buscar]')).not.toBeNull();
    expect(el('[data-filtro-categoria]')).not.toBeNull();
    expect(el('[data-filtro-asesoria]')).not.toBeNull();
    expect(el('[data-filtro-estado="inactivos"]')).not.toBeNull();
    expect(el('[data-quitar-filtros]')).toBeNull();
  });

  it('las categorías del filtro salen de los datos, sin repetir y en orden', async () => {
    await montar();
    const opciones = opcionesDelSelector(raiz(), '[data-filtro-categoria]').map(o => o.valor);
    expect(opciones).toEqual(['', 'Aplicaciones', 'Premium']);
  });

  it('la tabla no tiene columna de código: el nombre es la cabecera de la fila', async () => {
    await montar();
    expect(raiz().textContent).not.toContain('SERVICIOS.CODIGO');
    expect(raiz().textContent).not.toContain('TOX');
    const cabeceraFila = el('[data-servicio="p-1"] th[scope="row"]');
    expect(cabeceraFila?.textContent).toContain('Consultoría estratégica');
  });

  it('busca por nombre sin importar tildes ni mayúsculas', async () => {
    await montar();
    fixture.componentInstance.busqueda.set('ANUAL');
    fixture.detectChanges();
    expect(filas()).toEqual(['p-2']);

    fixture.componentInstance.busqueda.set('plan');
    fixture.detectChanges();
    expect(filas()).toEqual(['p-2']);
    expect(conteo()).toBe('1 de 4 servicios');
    expect(el('[data-quitar-filtros]')).not.toBeNull();
  });

  it('filtra por categoría desde el selector', async () => {
    await montar();
    elegir('[data-filtro-categoria]', 'Premium');
    expect(filas()).toEqual(['p-3', 'p-4']);
  });

  it('filtra por asesoría', async () => {
    await montar();
    elegir('[data-filtro-asesoria]', 'no');
    expect(filas()).toEqual(['p-3', 'p-4']);
    elegir('[data-filtro-asesoria]', 'si');
    expect(filas()).toEqual(['p-1', 'p-2']);
  });

  it('los estados cuentan con los demás filtros puestos y filtran la lista', async () => {
    await montar();
    expect(el('[data-filtro-estado="todos"]')?.textContent).toContain('4');
    expect(el('[data-filtro-estado="inactivos"]')?.textContent).toContain('1');

    elegir('[data-filtro-categoria]', 'Aplicaciones');
    expect(el('[data-filtro-estado="inactivos"]')?.textContent).toContain('0');

    elegir('[data-filtro-categoria]', '');
    el('[data-filtro-estado="inactivos"]')?.click();
    fixture.detectChanges();
    expect(filas()).toEqual(['p-4']);
    expect(el('[data-filtro-estado="inactivos"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('sin coincidencias enseña el vacío de filtros y «Quitar filtros» deja todo como al entrar', async () => {
    await montar();
    fixture.componentInstance.busqueda.set('no existe');
    fixture.componentInstance.filtroEstado.set('inactivos');
    fixture.detectChanges();
    expect(filas()).toEqual([]);
    expect(raiz().textContent).toContain('Ningún servicio coincide con los filtros');

    el('[data-quitar-filtros]')?.click();
    fixture.detectChanges();
    expect(filas()).toEqual(['p-1', 'p-2', 'p-3', 'p-4']);
    expect(fixture.componentInstance.filtroEstado()).toBe('todos');
    expect(el('[data-quitar-filtros]')).toBeNull();
  });

  it('un filtro que no separa nada no se enseña (una categoría, todos activos, misma asesoría)', async () => {
    await montar(CATALOGO.slice(0, 2));
    expect(el('[data-buscar]')).not.toBeNull();
    expect(el('[data-filtro-categoria]')).toBeNull();
    expect(el('[data-filtro-asesoria]')).toBeNull();
    expect(el('[data-filtro-estado]')).toBeNull();
  });

  it('con el catálogo vacío no hay filtros, solo el estado vacío', async () => {
    await montar([]);
    expect(el('[data-buscar]')).toBeNull();
    expect(raiz().textContent).toContain('SERVICIOS.VACIO_TITULO');
  });

  it('el + de «Nuevo servicio» va dentro de la envoltura `.boton`, junto al texto', async () => {
    await montar();
    const boton = el('[data-nuevo-servicio]');
    expect(boton?.querySelector('.boton app-icono')).not.toBeNull();
    expect(boton?.querySelector('.boton')?.textContent).toContain('SERVICIOS.NUEVO');
  });

  it('quien solo consulta: sin precios (no pide el catálogo con precios), sin crear ni acciones por fila', async () => {
    await montar(CATALOGO, 'consulta');
    expect(listar).toHaveBeenCalled();
    expect(catalogo).not.toHaveBeenCalled();
    expect(el('[data-nuevo-servicio]')).toBeNull();
    expect(el('[data-editar]')).toBeNull();
    expect(el('[data-eliminar]')).toBeNull();
    expect(el('[data-precios]')).toBeNull();
    expect(el('[data-importar-precios]')).toBeNull();
    expect(raiz().textContent).not.toContain('$');
  });

  it('quien solo consulta: la fila abre la ficha de consulta, sin la sección de precios', async () => {
    await montar(CATALOGO, 'consulta');
    raiz().querySelector<HTMLElement>('[data-servicio="p-2"]')!.click();
    const [componente, opciones] = abrir.calls.mostRecent().args as [unknown, { data: Record<string, unknown> }];
    expect(componente).toBe(FormularioServicioComponent);
    expect(opciones.data['editable']).toBeFalse();
    expect(opciones.data['verPrecios']).toBeFalse();
  });

  // un solo módulo. El título es «Servicios» para todos; quien administra crea, edita, borra y ve precios.
  it('un solo módulo: el título es «Servicios» con o sin administrar, y nunca «Catálogo y precios»', async () => {
    await montar();
    expect(raiz().textContent).toContain('PANEL.SERVICIOS');
    expect(raiz().textContent).not.toContain('Catálogo y precios');
    expect(el('[data-nuevo-servicio]')).not.toBeNull();
    expect(el('[data-servicio="p-1"] [data-editar]')).not.toBeNull();
    // Primero desactivar (se revierte); eliminar del todo, solo uno ya desactivado.
    expect(el('[data-servicio="p-1"] [data-alternar-activo]')).not.toBeNull();
    expect(el('[data-servicio="p-1"] [data-eliminar]')).toBeNull();
    expect(el('[data-servicio="p-4"] [data-eliminar]')).not.toBeNull();
  });

  it('sin precio dice «Sin precio · Ponerlo» (no «$ 0»), se filtran con un clic y «Ponerlo» abre sus precios', async () => {
    const conPrecios: ServicioVista[] = [
      { ...CATALOGO[0]!, precioReferenciaCop: 450000 },
      { ...CATALOGO[1]!, precioReferenciaCop: 0 },
      { ...CATALOGO[2]!, nombre: 'Asesoría', precioReferenciaCop: 300000, esAsesoria: true },
      { ...CATALOGO[3]!, precioReferenciaCop: 0 },
    ];
    await montar(conPrecios);
    expect(raiz().textContent).not.toContain('$ 0');
    expect(el('[data-servicio="p-2"] .celda-precio')?.textContent).toContain('Sin precio');
    expect(el('[data-servicio="p-3"] [data-precio-asesoria]')?.textContent).toContain('El mismo que dice la IA');
    expect(el('[data-filtro-sin-precio]')?.textContent?.replace(/\s+/g, ' ')).toContain('Sin precio 2');
    el('[data-filtro-sin-precio]')!.click();
    fixture.detectChanges();
    expect(filas()).toEqual(['p-2', 'p-4']);
    el('[data-servicio="p-2"] [data-poner-precio]')!.click();
    expect(abrir.calls.mostRecent().args[1].data.pestana).toBe('precios');
  });

  it('«Desactivar» pregunta sin rojo y manda el mismo servicio con activo:false', async () => {
    await montar([{ ...CATALOGO[0]!, precioReferenciaCop: 450000 }]);
    abrir.and.returnValue({ afterClosed: () => of(true) });
    el('[data-servicio="p-1"] [data-alternar-activo]')!.click();
    const datos = abrir.calls.mostRecent().args[1].data as { textoConfirmar: string; destructivo?: boolean; mensaje: string };
    expect(datos.textoConfirmar).toBe('Desactivar');
    expect(datos.destructivo).toBeFalsy();
    expect(datos.mensaje).toContain('Se conservan sus precios, las órdenes y las citas');
    expect(actualizar).toHaveBeenCalledWith('p-1', jasmine.objectContaining({ activo: false, precioReferenciaCop: 450000, nombre: 'Consultoría estratégica' }));
  });

  it('quien administra pide el catálogo con precios y el botón de precios abre la ficha en «Precios y condiciones»', async () => {
    await montar();
    expect(catalogo).toHaveBeenCalled();
    expect(listar).not.toHaveBeenCalled();
    const boton = raiz().querySelector<HTMLElement>('[data-servicio="p-2"] [data-precios]');
    expect(boton).not.toBeNull();
    boton?.click();
    expect(abrir).toHaveBeenCalledTimes(1);
    const [componente, opciones] = abrir.calls.mostRecent().args as [unknown, { data: Record<string, unknown> }];
    expect(componente).toBe(FormularioServicioComponent);
    expect(opciones.data).toEqual({ servicio: CATALOGO[1], editable: true, verPrecios: true, categorias: ['Aplicaciones', 'Premium'], pestana: 'precios' });
  });

  it('un rol de solo lectura con el permiso ve los precios pero no crea, edita ni borra', async () => {
    await montar(CATALOGO, 'soloLectura');
    expect(catalogo).toHaveBeenCalled();
    expect(el('[data-nuevo-servicio]')).toBeNull();
    expect(el('[data-editar]')).toBeNull();
    expect(el('[data-eliminar]')).toBeNull();
    expect(el('[data-importar-precios]')).toBeNull();
    raiz().querySelector<HTMLElement>('[data-servicio="p-1"]')!.click();
    const datos = (abrir.calls.mostRecent().args[1] as { data: Record<string, unknown> }).data;
    expect(datos['editable']).toBeFalse();
    expect(datos['verPrecios']).toBeTrue();
  });

  it('quien administra: «Importar precios» abre la importación', async () => {
    await montar();
    el('[data-importar-precios]')?.click();
    expect(abrir.calls.mostRecent().args[0]).toBe(ImportarPreciosComponent);
  });

  it('el formulario recibe las categorías existentes como sugerencia (y lo demás igual que antes)', async () => {
    await montar();
    fixture.componentInstance.crear();
    const datos = (abrir.calls.mostRecent().args[1] as { data: Record<string, unknown> }).data;
    expect(datos).toEqual({ servicio: null, editable: true, verPrecios: true, categorias: ['Aplicaciones', 'Premium'], pestana: undefined });
  });

  // en 360 px el rótulo fijo de 9,5rem («Requiere asesoría») no dejaba sitio al valor
  // junto a los botones: el «Sí» quedaba cortado y debajo del botón de editar.
  it('en tarjeta angosta la asesoría se lee entera y no pisa los botones', async () => {
    await montar();
    raiz().style.display = 'block';
    raiz().style.width = '300px';
    fixture.detectChanges();
    const celdas = Array.from(raiz().querySelectorAll<HTMLElement>('td.celda-asesoria'));
    expect(celdas.length).toBeGreaterThan(0);
    for (const celda of celdas) {
      expect(celda.scrollWidth).toBeLessThanOrEqual(celda.clientWidth + 1);
      // Las acciones van en su propio renglón, debajo: no se pisan ni le quitan ancho al nombre.
      const acciones = celda.parentElement!.querySelector<HTMLElement>('td.celda-acciones')!.getBoundingClientRect();
      expect(celda.getBoundingClientRect().bottom).toBeLessThanOrEqual(acciones.top + 0.5);
    }
  });
});

describe('coincideBusquedaServicio', () => {
  const p = { codigo: 'PROC-0007', nombre: 'Consultoría estratégica', categoria: 'Aplicaciones' };

  it('encuentra por nombre o categoría', () => {
    expect(coincideBusquedaServicio(p, 'consult')).toBeTrue();
    expect(coincideBusquedaServicio(p, 'estrategica')).toBeTrue();
    expect(coincideBusquedaServicio(p, 'aplica')).toBeTrue();
    expect(coincideBusquedaServicio(p, 'peeling')).toBeFalse();
  });

  it('ya no busca por código (no se ve en el panel)', () => {
    expect(coincideBusquedaServicio(p, 'proc-0007')).toBeFalse();
  });
});

// «Catálogo y precios» ya no existe; sus direcciones viejas llevan a Servicios (enlaces guardados).
describe('Servicios · direcciones viejas', () => {
  it('/panel/catalogo-precios y /panel/precios redirigen a /panel/servicios, sin guarda propia', async () => {
    const { routes } = await import('../../../app.routes');
    const hijos = routes.find(r => r.path === 'panel')?.children ?? [];
    for (const vieja of ['catalogo-precios', 'precios']) {
      const ruta = hijos.find(r => r.path === vieja);
      expect(ruta?.redirectTo).withContext(vieja).toBe('servicios');
      expect(ruta?.pathMatch).withContext(vieja).toBe('full');
      expect(ruta?.canActivate).withContext(vieja).toBeUndefined();
    }
    expect(hijos.find(r => r.path === 'servicios')?.loadComponent).toBeDefined();
  });
});
