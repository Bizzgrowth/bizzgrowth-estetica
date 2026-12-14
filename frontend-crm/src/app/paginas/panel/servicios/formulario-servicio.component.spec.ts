import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { CAMPOS_FICHA_AGENTE, type CodigoPermiso, type ServicioVista } from '@bizzgrowth-crm/contratos';
import type { ErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { PreciosService } from '../../../core/shared/services/precios.service';
import { ServiciosService } from '../../../core/shared/services/servicios.service';
import { AgendaService } from '../../../core/shared/services/agenda.service';
import { RoutingService } from '../../../core/shared/services/routing.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { FormularioServicioComponent, type DatosServicio } from './formulario-servicio.component';

/**
 * Rediseño del formulario de servicio: campos con el
 * estándar del CRM y su etiqueta visible, agrupados en tres secciones. Lo que
 * se comprueba además es que lo que se envía no cambió (mismo cuerpo del
 * servicio, salvo el código, que desde no se envía, y
 * misma ficha del agente) y que el precio sigue igual: sin el
 * permiso, ni el campo ni la casilla «puede decir el precio».
 */

const CREADO: ServicioVista = {
  id: 'p-9',
  codigo: 'TOX',
  nombre: 'Consultoría estratégica',
  categoria: 'Aplicaciones',
  descripcionPublica: 'Relaja los músculos de la expresión.',
  requiereAsesoria: true,
  activo: true,
};

const fichaVacia = {
  sinonimos: [],
  paraQuien: null,
  sesiones: null,
  duracionServicio: null,
  recuperacionCuidados: null,
  resultados: null,
  duracionEfecto: null,
  contraindicaciones: null,
  ademas: null,
  precioDecible: false,
  codigosCatalogo: [],
  porConfirmar: [],
  pendientesNegocio: [],
  fuentes: {},
  servicioId: 'p-9',
  version: 1,
  origen: 'panel' as const,
  actualizadoPor: null,
  actualizadoEn: null,
};

describe('FormularioServicioComponent · rediseño', () => {
  let fixture: ComponentFixture<FormularioServicioComponent>;
  let crear: jasmine.Spy;
  let guardarFicha: jasmine.Spy;
  let cerrar: jasmine.Spy;
  let profesionales: jasmine.Spy;
  let listarPrecios: jasmine.Spy;
  let asignar: jasmine.Spy;

  async function montar(datos: Partial<DatosServicio> = {}, permisos: CodigoPermiso[] = []): Promise<void> {
    crear = jasmine.createSpy('crear').and.returnValue(of(CREADO));
    profesionales = jasmine.createSpy('profesionales').and.returnValue(
      of({ servicioId: 'p-9', servicio: 'Consultoría estratégica', profesionales: [{ profesionalId: 'e-1', nombre: 'Profesional Inventada', prioridad: 1 }] }),
    );
    asignar = jasmine.createSpy('asignar').and.callFake((servicioId: string, ids: string[]) =>
      of({ items: [{ servicioId, servicio: 'Consultoría estratégica', profesionales: ids.map((id, i) => ({ profesionalId: id, nombre: id === 'e-1' ? 'Profesional Inventada' : 'Dr. Ejemplo', prioridad: i + 1 })) }] }),
    );
    listarPrecios = jasmine.createSpy('listar').and.returnValue(of({ items: [], hoy: '2026-11-21' }));
    guardarFicha = jasmine.createSpy('guardarFicha').and.returnValue(of({}));
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [FormularioServicioComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: MAT_DIALOG_DATA, useValue: { servicio: null, editable: true, verPrecios: true, ...datos } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        {
          provide: ServiciosService,
          useValue: {
            crear,
            guardarFicha,
            profesionales,
            actualizar: jasmine.createSpy('actualizar'),
            verFicha: jasmine.createSpy('verFicha').and.returnValue(of(fichaVacia)),
          },
        },
        { provide: PreciosService, useValue: { listar: listarPrecios } },
        { provide: AgendaService, useValue: { profesionales: () => of({ items: [{ id: 'e-1', nombreVisible: 'Profesional Inventada' }, { id: 'e-2', nombreVisible: 'Dr. Ejemplo' }] }) } },
        { provide: RoutingService, useValue: { asignar } },
        { provide: SesionService, useValue: { puede: (p: CodigoPermiso) => permisos.includes(p), usuario: signal({ id: 'u-1' }), cuentaActiva: signal(null), cuentaId: () => null } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error']) },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(FormularioServicioComponent);
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const el = (selector: string) => raiz().querySelector<HTMLElement>(selector);

  it('organiza el formulario en tres secciones: datos básicos, descripción y agente', async () => {
    await montar();
    expect(el('[data-grupo="basicos"] legend')?.textContent).toContain('Datos básicos');
    expect(el('[data-grupo="descripcion"] legend')?.textContent).toContain('Descripción para clientes');
    expect(el('[data-grupo="agente"]')).not.toBeNull();
    expect(raiz().querySelectorAll('[data-campo-agente]').length).toBe(CAMPOS_FICHA_AGENTE.length);
  });

  it('cada caja de texto tiene su etiqueta visible enlazada', async () => {
    await montar();
    const controles = Array.from(raiz().querySelectorAll<HTMLElement>('input.campo__control, textarea.campo__control'));
    expect(controles.length).toBeGreaterThan(0);
    for (const control of controles) {
      expect(control.id).withContext('control sin id').not.toBe('');
      const etiqueta = raiz().querySelector(`label[for="${control.id}"]`);
      expect(etiqueta?.textContent?.trim()).withContext(`sin etiqueta: ${control.id}`).toBeTruthy();
    }
  });

  it('las categorías existentes salen como sugerencia del campo Categoría', async () => {
    await montar({ categorias: ['Aplicaciones', 'Premium'] });
    const opciones = Array.from(raiz().querySelectorAll<HTMLOptionElement>('#servicio-categorias option')).map(o => o.value);
    expect(opciones).toEqual(['Aplicaciones', 'Premium']);
  });

  it('un campo vacío no se marca al salir de él; sí al intentar guardar', async () => {
    await montar();
    const nombre = fixture.componentInstance.formulario.controls.nombre;
    nombre.markAsTouched();
    fixture.detectChanges();
    expect(fixture.componentInstance.invalido('nombre')).toBeFalse();

    fixture.componentInstance.guardar();
    fixture.detectChanges();
    expect(fixture.componentInstance.invalido('nombre')).toBeTrue();
    expect(el('#servicio-nombre-error')).not.toBeNull();
    expect(crear).not.toHaveBeenCalled();
  });

  it('un valor mal escrito sí se marca al salir del campo', async () => {
    await montar();
    const nombre = fixture.componentInstance.formulario.controls.nombre;
    nombre.setValue('T');
    nombre.markAsTouched();
    fixture.detectChanges();
    expect(fixture.componentInstance.invalido('nombre')).toBeTrue();
  });

  it('no pide el código: lo genera el backend', async () => {
    await montar();
    expect(el('#servicio-codigo')).toBeNull();
    expect('codigo' in fixture.componentInstance.formulario.controls).toBeFalse();
  });

  it('envía el cuerpo sin código y la misma ficha que antes del rediseño', async () => {
    await montar();
    const c = fixture.componentInstance;
    c.formulario.patchValue({
      nombre: ' Consultoría estratégica ',
      categoria: 'Aplicaciones',
      descripcionPublica: 'Relaja los músculos de la expresión.',
      precioReferenciaCop: 900000,
    });
    c.agente.patchValue({ sinonimos: 'consultoría, asesoría', codigosCatalogo: 'B1, VB', pendientesNegocio: 'Uno\nDos' });
    c.marcarPorConfirmar('sesiones', true);
    c.guardar();

    expect(crear).toHaveBeenCalledOnceWith({
      nombre: 'Consultoría estratégica',
      categoria: 'Aplicaciones',
      descripcionPublica: 'Relaja los músculos de la expresión.',
      precioReferenciaCop: 900000,
      requiereAsesoria: true,
      activo: true,
    });
    const [id, ficha] = guardarFicha.calls.mostRecent().args as [string, Record<string, unknown>];
    expect(id).toBe('p-9');
    expect(ficha['sinonimos']).toEqual(['consultoría', 'asesoría']);
    expect(ficha['codigosCatalogo']).toEqual(['B1', 'VB']);
    expect(ficha['pendientesNegocio']).toEqual(['Uno', 'Dos']);
    expect(ficha['porConfirmar']).toEqual(['sesiones']);
    expect(cerrar).toHaveBeenCalledWith(CREADO);
  });

  it('quien solo consulta: ficha de consulta, sin la sección de precios, sin guardar y sin tocar nada', async () => {
    await montar({ editable: false, verPrecios: false, servicio: CREADO });
    expect(el('[data-pestana="precios"]')).toBeNull();
    expect(el('#servicio-precio')).toBeNull();
    expect(raiz().textContent).not.toContain('SERVICIOS.AGENTE.PRECIO_DECIBLE');
    expect(el('[data-guardar]')).toBeNull();
    expect(fixture.componentInstance.formulario.disabled).toBeTrue();
    expect(fixture.componentInstance.agente.disabled).toBeTrue();
    // Lo demás sí lo ve: los datos, lo que sabe el agente y quién lo atiende.
    const pestanas = Array.from(raiz().querySelectorAll<HTMLElement>('[data-pestana]')).map(b => b.dataset['pestana']);
    expect(pestanas).toEqual(['datos', 'agente', 'profesionales']);
  });

  // un solo módulo; la ficha va por secciones.
  it('secciones al crear: Datos, lo que sabe el agente y Precios y condiciones (sin profesionales: aún no existe)', async () => {
    await montar();
    const pestanas = Array.from(raiz().querySelectorAll<HTMLElement>('[data-pestana]'));
    expect(pestanas.map(b => b.textContent?.trim())).toEqual(['Datos', 'Lo que sabe la IA', 'Precios y condiciones']);
    expect(pestanas[0]!.getAttribute('aria-selected')).toBe('true');
    expect(el('#panel-precios')?.hidden).toBeTrue();
    pestanas[2]!.click();
    fixture.detectChanges();
    expect(el('#panel-precios')?.hidden).toBeFalse();
    expect(el('#servicio-precio')).not.toBeNull();
    expect(el('[data-precios-despues]')).not.toBeNull();
    expect(el('[data-precios-servicio]')).toBeNull();
  });

  it('al editar, «Precios y condiciones» trae los precios por cantidad, rango o zona de ese servicio, editables', async () => {
    await montar({ servicio: CREADO, pestana: 'precios' });
    expect(fixture.componentInstance.pestana()).toBe('precios');
    expect(el('[data-precios-servicio]')).not.toBeNull();
    expect(listarPrecios).toHaveBeenCalledOnceWith({ servicioId: 'p-9' });
    expect(el('[data-prueba="agregar-precio"]')).not.toBeNull();
  });

  it('«Profesionales»: quién lo atiende, en orden, y con el permiso se agrega, se ordena y se quita aquí mismo', async () => {
    await montar({ servicio: CREADO, pestana: 'profesionales' }, ['routing:leer']);
    expect(profesionales).toHaveBeenCalledOnceWith('p-9');
    expect(el('[data-profesional="e-1"]')?.textContent).toContain('Profesional Inventada');
    expect(el('[data-prueba="ir-asignacion"]')).toBeNull();
    // «Agregar» ofrece solo a quien no lo atiende todavía.
    const componente = fixture.debugElement.query(d => d.name === 'app-profesionales-servicio').componentInstance as {
      disponibles: () => { id: string }[];
      agregar: (id: string) => void;
    };
    expect(componente.disponibles().map(e => e.id)).toEqual(['e-2']);
    componente.agregar('e-2');
    fixture.detectChanges();
    expect(asignar).toHaveBeenCalledWith('p-9', ['e-1', 'e-2']);
    expect(Array.from(raiz().querySelectorAll('[data-profesional]')).map(f => f.getAttribute('data-profesional'))).toEqual(['e-1', 'e-2']);
    // Subir a la segunda la pone primera.
    (raiz().querySelectorAll<HTMLButtonElement>('[data-prueba="subir"]')[1]!).click();
    fixture.detectChanges();
    expect(asignar).toHaveBeenCalledWith('p-9', ['e-2', 'e-1']);
    // Quitar deja solo a la otra.
    (raiz().querySelector<HTMLButtonElement>('[data-profesional="e-1"] [data-prueba="quitar"]')!).click();
    fixture.detectChanges();
    expect(asignar).toHaveBeenCalledWith('p-9', ['e-2']);
  });

  it('«Profesionales» sin el permiso: se ve, sin botones; sin nadie, dice que usa la agenda de asesorías de la IA', async () => {
    await montar({ servicio: CREADO, pestana: 'profesionales' });
    expect(el('[data-profesional="e-1"]')).not.toBeNull();
    expect(el('[data-prueba="quitar"]')).toBeNull();
    expect(el('[data-prueba="agregar"]')).toBeNull();
    profesionales.and.returnValue(of({ servicioId: 'p-9', servicio: 'Consultoría estratégica', profesionales: [] }));
    const componente = fixture.debugElement.query(d => d.name === 'app-profesionales-servicio').componentInstance as { cargar: () => void };
    componente.cargar();
    fixture.detectChanges();
    expect(el('[data-prueba="vacio"]')?.textContent).toContain('Usa la agenda de asesorías de la IA');
  });

  it('al guardar con un error en otra sección, abre la sección del error', async () => {
    await montar();
    fixture.componentInstance.pestana.set('precios');
    fixture.componentInstance.guardar();
    fixture.detectChanges();
    expect(fixture.componentInstance.pestana()).toBe('datos');
    expect(el('#servicio-nombre-error')).not.toBeNull();
  });

  it('un error del servidor en el precio abre «Precios y condiciones»', async () => {
    await montar();
    const c = fixture.componentInstance;
    crear.and.returnValue(throwError((): ErrorApi => ({ codigo: 'VALIDACION', mensaje: 'Revisa el servicio.', detalles: [{ campo: 'precioReferenciaCop', mensaje: 'Muy alto.' }], solicitudId: null, estado: 400 })));
    c.formulario.patchValue({ nombre: 'Consultoría', categoria: 'Aplicaciones', descripcionPublica: 'Relaja los músculos de la expresión.' });
    c.guardar();
    fixture.detectChanges();
    expect(c.pestana()).toBe('precios');
  });

  it('si la descripción lleva el precio, avisa y no deja guardar', async () => {
    await montar();
    fixture.componentInstance.formulario.patchValue({
      precioReferenciaCop: 900000,
      descripcionPublica: 'Cuesta $900.000 la sesión completa.',
    });
    fixture.detectChanges();
    expect(el('[data-aviso-precio]')).not.toBeNull();
    expect((el('[data-guardar]') as HTMLButtonElement).disabled).toBeTrue();
  });
});
