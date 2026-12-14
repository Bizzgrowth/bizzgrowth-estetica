import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router, UrlTree, type ActivatedRouteSnapshot, type RouterStateSnapshot, type Route } from '@angular/router';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import { PERMISO_ETIQUETAS, type CodigoPermiso, type EtiquetaVista, type UsosEtiqueta } from '@bizzgrowth-crm/contratos';
import { routes } from '../../../app.routes';
import { MainLayoutComponent } from '../../../core/layout/main-layout/main-layout.component';
import type { ErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { EtiquetasComponent } from './etiquetas.component';
import { EtiquetasService } from './etiquetas.service';
import { InterruptoresService } from '../../../core/shared/components/interruptores/interruptores.component';

/**
 * «Etiquetas»: «Una cuenta autorizada gestiona etiquetas; una cuenta sin el permiso no
 * accede a esa función».
 *
 * Lo que se fija: sin `etiqueta:administrar` la ruta devuelve a /panel y el menú no la enseña; la página distingue
 * administrar el catálogo de aplicar etiquetas; las del sistema no tienen botón y dicen por qué; crear valida el
 * nombre como el servidor y manda lo normalizado; eliminar primero enseña dónde se usa y solo se habilita al escribir
 * el nombre exacto, que es lo que viaja en `confirmar`. Datos [EJEMPLO].
 */

const SISTEMA: EtiquetaVista = {
  id: 1,
  titulo: 'ia-apagada',
  color: '#6B7280',
  descripcion: 'La IA no responde en este chat.',
  sistema: { motivos: ['Apaga la IA en ese chat.'] },
  significadoPropuesto: 'La IA no responde en esta conversación: la atiende una persona.',
};
const PROPIA: EtiquetaVista = { id: 2, titulo: 'promo-noviembre', color: '#B7791F', descripcion: 'Campaña [EJEMPLO]', sistema: null, significadoPropuesto: null };

const USOS: UsosEtiqueta = {
  etiqueta: PROPIA,
  usos: [
    { lugar: 'accion_etapa', nombre: 'Marcar promo [EJEMPLO]', efecto: 'Al entrar en «Interesada»…', activa: true },
    { lugar: 'macro', nombre: 'Promo: marcar [EJEMPLO]', efecto: 'Macro global: pone la etiqueta.', activa: null },
    { lugar: 'regla_etiqueta', nombre: 'Promo a Interesada [EJEMPLO]', efecto: 'Al añadirse…', activa: false },
  ],
  conversaciones: 12,
  limites: ['Carpetas: solo las de la cuenta técnica.'],
  confirmacion: 'promo-noviembre',
};

function crearServicio(extra: Partial<Record<keyof EtiquetasService, jasmine.Spy>> = {}) {
  return {
    listar: jasmine.createSpy('listar').and.returnValue(of({ items: [SISTEMA, PROPIA] })),
    crear: jasmine.createSpy('crear').and.callFake((e: { titulo: string }) => of({ ...PROPIA, id: 9, titulo: e.titulo })),
    usos: jasmine.createSpy('usos').and.returnValue(of(USOS)),
    actualizar: jasmine.createSpy('actualizar').and.callFake((id: number, e: { color: string; descripcion: string }) => of({ ...SISTEMA, id, ...e })),
    eliminar: jasmine.createSpy('eliminar').and.returnValue(of({ eliminada: true, titulo: 'promo-noviembre', usos: 3 })),
    ...extra,
  };
}

describe('EtiquetasComponent', () => {
  let fixture: ComponentFixture<EtiquetasComponent>;
  let servicio: ReturnType<typeof crearServicio>;
  let notificador: { exito: jasmine.Spy; error: jasmine.Spy };

  async function montar(s = crearServicio()): Promise<void> {
    servicio = s;
    notificador = { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') };
    await TestBed.configureTestingModule({
      imports: [EtiquetasComponent],
      providers: [
        provideNoopAnimations(),
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
        { provide: EtiquetasService, useValue: servicio },
        { provide: NotificadorService, useValue: notificador },
        // La caché de datos va por usuario y cuenta: sin sesión no pide la lista.
        { provide: SesionService, useValue: { usuario: signal({ id: 'u-1' }), cuentaActiva: signal(null), cuentaId: () => null } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(EtiquetasComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const fila = (titulo: string) => raiz().querySelector<HTMLElement>(`[data-prueba="fila"][data-etiqueta="${titulo}"]`)!;
  /** «Eliminar» se revisa en un diálogo: vive en la capa de diálogos del documento, no dentro del componente. */
  const capa = () => (document.querySelector('.cdk-overlay-container') as HTMLElement | null) ?? document.body;
  const escribir = (selector: string, valor: string) => {
    const input = (raiz().querySelector<HTMLInputElement>(selector) ?? capa().querySelector<HTMLInputElement>(selector))!;
    input.value = valor;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };

  it('distingue administrar el catálogo de aplicar etiquetas', async () => {
    await montar();
    const texto = raiz().querySelector('[data-prueba="distincion"]')!.textContent!;
    expect(texto).toContain('Administrar el catálogo');
    expect(texto).toContain('Aplicar etiquetas');
    expect(texto).toContain('se hace en Chatwoot y en la ficha');
  });

  it('una etiqueta del sistema no tiene botón de eliminar y dice por qué; una del negocio sí lo tiene', async () => {
    await montar();
    expect(fila('ia-apagada').querySelector('[data-prueba="eliminar"]')).toBeNull();
    expect(fila('ia-apagada').querySelector('[data-prueba="motivos"]')!.textContent).toContain('Apaga la IA en ese chat');
    expect(fila('promo-noviembre').querySelector('[data-prueba="eliminar"]')).not.toBeNull();
  });

  it('QA #1: el negocio no ve referencias internas ni el párrafo «No se elimina desde aquí»', async () => {
    const conJerga = { ...SISTEMA, descripcion: 'La IA no pudo cerrar la cita: agenda una asesora.' };
    await montar(crearServicio({ listar: jasmine.createSpy('listar').and.returnValue(of({ items: [conJerga, PROPIA] })) }));
    const texto = fila('ia-apagada').textContent!;
    expect(texto).not.toContain('No se elimina desde aquí');
    expect(texto).toContain('agenda una asesora.');
  });

  it('QA #3: busca por nombre o significado y pagina de a 25', async () => {
    const muchas: EtiquetaVista[] = Array.from({ length: 30 }, (_, i) => ({ ...PROPIA, id: 100 + i, titulo: `campana-${i}` }));
    await montar(crearServicio({ listar: jasmine.createSpy('listar').and.returnValue(of({ items: [SISTEMA, ...muchas] })) }));
    expect(raiz().querySelectorAll('[data-prueba="fila"]').length).toBe(25);
    expect(raiz().querySelector('[data-paginacion]')!.textContent).toContain('1–25 de 31');
    const buscar = raiz().querySelector<HTMLInputElement>('[data-buscador]')!;
    buscar.value = 'IA no RESPONDE';
    buscar.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    const filas = raiz().querySelectorAll('[data-prueba="fila"]');
    expect(filas.length).toBe(1);
    expect(filas[0].getAttribute('data-etiqueta')).toBe('ia-apagada');
    expect(raiz().querySelector('[data-paginacion]')).toBeNull();
  });

  it('editar qué significa (también una del sistema) arranca con la propuesta si no tiene, y guarda color y descripción', async () => {
    const sinDescripcion = { ...SISTEMA, descripcion: '' };
    await montar(crearServicio({ listar: jasmine.createSpy('listar').and.returnValue(of({ items: [sinDescripcion, PROPIA] })) }));
    expect(fila('ia-apagada').querySelector('[data-prueba="propuesta"]')!.textContent).toContain('la atiende una persona');
    fila('ia-apagada').querySelector<HTMLButtonElement>('[data-prueba="editar"]')!.click();
    fixture.detectChanges();
    const texto = fila('ia-apagada').querySelector<HTMLInputElement>('[data-prueba="edicion-descripcion"]')!;
    expect(texto.value).toBe('La IA no responde en esta conversación: la atiende una persona.');
    escribir('[data-prueba="edicion-descripcion"]', 'La IA no contesta aquí.');
    fila('ia-apagada').querySelector<HTMLButtonElement>('[data-prueba="edicion-guardar"]')!.click();
    fixture.detectChanges();
    expect(servicio.actualizar).toHaveBeenCalledOnceWith(1, { color: '#6B7280', descripcion: 'La IA no contesta aquí.' });
    expect(notificador.exito).toHaveBeenCalled();
    expect(raiz().querySelector('[data-prueba="edicion"]')).toBeNull();
  });

  it('la pestaña «Bandeja de las asesoras» está en la misma página', async () => {
    await montar();
    const pestana = raiz().querySelector<HTMLButtonElement>('[data-prueba="pestana-bandeja"]')!;
    expect(pestana.getAttribute('aria-selected')).toBe('false');
    expect(raiz().querySelector('app-bandeja-asesoras')).toBeNull();
  });

  it('crear: un nombre con espacios no deja enviar y lo explica; uno válido viaja normalizado', async () => {
    await montar();
    const crear = raiz().querySelector<HTMLButtonElement>('[data-prueba="crear"]')!;
    escribir('[data-prueba="titulo"]', 'cita confirmada');
    expect(crear.disabled).toBeTrue();
    expect(raiz().querySelector('[data-prueba="ayuda-titulo"]')!.textContent).toContain('Sin espacios');

    escribir('[data-prueba="titulo"]', 'Cita-Confirmada');
    escribir('[data-prueba="descripcion"]', ' Para recepción [EJEMPLO] ');
    expect(crear.disabled).toBeFalse();
    crear.click();
    fixture.detectChanges();
    expect(servicio.crear).toHaveBeenCalledOnceWith({ titulo: 'cita-confirmada', color: '#1F93FF', descripcion: 'Para recepción [EJEMPLO]' });
    expect(notificador.exito).toHaveBeenCalled();
    expect(servicio.listar).toHaveBeenCalledTimes(2);
  });

  it('eliminar: primero enseña dónde se usa y cuántas conversaciones la llevan, sin borrar nada', async () => {
    await montar();
    fila('promo-noviembre').querySelector<HTMLButtonElement>('[data-prueba="eliminar"]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(servicio.usos).toHaveBeenCalledOnceWith(2);
    expect(servicio.eliminar).not.toHaveBeenCalled();
    const panel = capa().querySelector('[data-prueba="revision"]')!;
    expect(panel.querySelector('[data-prueba="conversaciones"]')!.textContent).toContain('12');
    const lugares = [...panel.querySelectorAll('[data-prueba="usos"] li')].map(li => li.getAttribute('data-lugar'));
    expect(lugares).toEqual(['accion_etapa', 'macro', 'regla_etiqueta']);
    expect(panel.textContent).toContain('Acción de una etapa del pipeline (CRM)');
    expect(panel.textContent).toContain('Macro de Chatwoot');
    expect(panel.textContent).toContain('inactiva');
  });

  it('eliminar: el botón se habilita solo con el nombre exacto, y ese nombre viaja como confirmación', async () => {
    await montar();
    fila('promo-noviembre').querySelector<HTMLButtonElement>('[data-prueba="eliminar"]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const boton = () => capa().querySelector<HTMLButtonElement>('[data-prueba="confirmar-eliminar"]')!;
    expect(boton().disabled).toBeTrue();
    escribir('[data-prueba="confirmar"]', 'promo');
    expect(boton().disabled).toBeTrue();
    escribir('[data-prueba="confirmar"]', 'promo-noviembre');
    expect(boton().disabled).toBeFalse();
    boton().click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(servicio.eliminar).toHaveBeenCalledOnceWith(2, 'promo-noviembre');
    expect(capa().querySelector('[data-prueba="revision"]')).toBeNull();
    expect(servicio.listar).toHaveBeenCalledTimes(2);
  });

  it('si el servidor no deja revisar (502), lo dice y no ofrece eliminar', async () => {
    const fallo: ErrorApi = { codigo: 'error_interno', mensaje: 'No pudimos revisar dónde se usa la etiqueta en Chatwoot.', detalles: [], solicitudId: null, estado: 502 };
    await montar(crearServicio({ usos: jasmine.createSpy('usos').and.returnValue(throwError(() => fallo)) }));
    fila('promo-noviembre').querySelector<HTMLButtonElement>('[data-prueba="eliminar"]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(capa().querySelector('[data-prueba="fallo-revision"]')!.textContent).toContain('No pudimos revisar');
    expect(capa().querySelector('[data-prueba="confirmar-eliminar"]')).toBeNull();
  });

  it('sin el permiso, la API responde 403 y la página enseña el mensaje del servidor', async () => {
    const prohibido: ErrorApi = { codigo: 'prohibido', mensaje: 'No tienes permiso para esta acción.', detalles: [], solicitudId: null, estado: 403 };
    await montar(crearServicio({ listar: jasmine.createSpy('listar').and.returnValue(throwError(() => prohibido)) }));
    expect(raiz().querySelector('[data-prueba="fallo"]')!.textContent).toContain('No tienes permiso');
    expect(raiz().querySelector('[data-prueba="lista"]')).toBeNull();
  });

  it('si la lista falla, «Reintentar» la vuelve a pedir y la pinta', async () => {
    const caido: ErrorApi = { codigo: 'error', mensaje: 'Chatwoot no respondió.', detalles: [], solicitudId: null, estado: 502 };
    const listar = jasmine.createSpy('listar').and.returnValue(throwError(() => caido));
    await montar(crearServicio({ listar }));
    listar.and.returnValue(of({ items: [SISTEMA, PROPIA] }));
    raiz().querySelector<HTMLButtonElement>('[data-prueba="fallo"] button')!.click();
    fixture.detectChanges();
    expect(listar).toHaveBeenCalledTimes(2);
    expect(raiz().querySelector('[data-prueba="fallo"]')).toBeNull();
    expect(raiz().querySelector('[data-prueba="lista"]')).not.toBeNull();
  });
});

describe('Etiquetas · ruta y menú solo con etiqueta:administrar', () => {
  function configurar(permisos: CodigoPermiso[]): void {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: SesionService, useValue: { puede: (p: CodigoPermiso) => permisos.includes(p), usuario: () => null } },
      ],
    });
  }

  const ruta = (): Route => routes.find(r => r.path === 'panel')!.children!.find(r => r.path === 'etiquetas')!;

  function pasaLaGuarda(): boolean | UrlTree {
    const guarda = ruta().canActivate![0] as (r: ActivatedRouteSnapshot, s: RouterStateSnapshot) => boolean | UrlTree;
    return TestBed.runInInjectionContext(() => guarda({} as ActivatedRouteSnapshot, {} as RouterStateSnapshot));
  }

  function enMenu(): boolean {
    const menu = TestBed.runInInjectionContext(() => new MainLayoutComponent());
    return menu.gruposVisibles().some(g => g.secciones.some(s => s.ruta === '/panel/etiquetas'));
  }

  it('la ruta existe y tiene guarda', () => {
    expect(ruta()).toBeDefined();
    expect(ruta().canActivate?.length).toBe(1);
  });

  it('sin el permiso (p. ej. una asesora): la guarda devuelve a /panel y el menú no la enseña', () => {
    configurar(['lead:leer', 'conversacion:leer']);
    const resultado = pasaLaGuarda();
    expect(resultado instanceof UrlTree).toBeTrue();
    expect(TestBed.inject(Router).serializeUrl(resultado as UrlTree)).toBe('/panel');
    expect(enMenu()).toBeFalse();
  });

  it('con el permiso: la guarda deja pasar y el menú la enseña', () => {
    configurar([PERMISO_ETIQUETAS, 'usuario:leer']);
    expect(pasaLaGuarda()).toBeTrue();
    expect(enMenu()).toBeTrue();
  });
});
