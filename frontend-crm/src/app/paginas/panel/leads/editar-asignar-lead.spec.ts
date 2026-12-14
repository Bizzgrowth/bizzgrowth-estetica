import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { LIMITES_LEAD } from '@bizzgrowth-crm/contratos';
import { of, throwError } from 'rxjs';
import type { LeadVista, UbicacionPersonaPipelineVista } from '@bizzgrowth-crm/contratos';
import { LeadsService } from '../../../core/shared/services/leads.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ServiciosService } from '../../../core/shared/services/servicios.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { PipelineAsesorasService } from '../../pipeline-asesoras/pipeline-asesoras.service';
import { AsignarLeadComponent } from './asignar-lead.component';
import { EditarLeadComponent, telefonoLocal } from './editar-lead.component';
import { PipelineLeadComponent } from './pipeline-lead.component';
import { elegirOpcion, opcionesDelSelector } from '../../../core/shared/components/selector/selector.testing';

/**
 * puntos 5 a 7 en el panel: editar el lead, asignar su asesora (con la regla de Chatwoot a la vista) y ponerlo
 * o moverlo en el pipeline desde su ficha. Datos inventados ([EJEMPLO], .invalid).
 */
const LEAD: LeadVista = {
  id: 'l-1',
  nombre: 'Lead [EJEMPLO]',
  telefono: '+573001112233',
  canal: 'whatsapp',
  estado: 'nuevo',
  clienteId: null,
  notas: 'Pregunta por consultoría.',
  utmOrigen: 'whatsapp',
  utmCampana: null,
  asignadoA: null,
  servicioInteresId: null,
};

const notificador = () => jasmine.createSpyObj('NotificadorService', ['exito', 'aviso', 'error']);

describe('EditarLeadComponent', () => {
  let fixture: ComponentFixture<EditarLeadComponent>;
  let leads: { datosEdicion: jasmine.Spy; editar: jasmine.Spy };
  let cerrar: jasmine.Spy;

  async function montar(): Promise<void> {
    leads = {
      datosEdicion: jasmine.createSpy('datosEdicion').and.returnValue(of({ correo: 'lead@ejemplo.invalid' })),
      editar: jasmine.createSpy('editar'),
    };
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [EditarLeadComponent],
      providers: [
        provideNoopAnimations(),
        { provide: LeadsService, useValue: leads },
        { provide: ServiciosService, useValue: { listar: () => of({ items: [{ id: 'p-1', nombre: 'Consultoría [EJEMPLO]', activo: true }], siguienteCursor: null }) } },
        { provide: SesionService, useValue: { puede: () => true } },
        { provide: MAT_DIALOG_DATA, useValue: { lead: LEAD } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: NotificadorService, useValue: notificador() },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(EditarLeadComponent);
    fixture.detectChanges();
  }

  it('precarga el lead y el correo; el canal no se edita', async () => {
    await montar();
    const valores = fixture.componentInstance.formulario.getRawValue();
    expect(valores).toEqual({ nombre: 'Lead [EJEMPLO]', telefono: '3001112233', correo: 'lead@ejemplo.invalid', servicioInteresId: '', notas: 'Pregunta por consultoría.' });
    expect((fixture.nativeElement as HTMLElement).querySelector('#editar-servicio')).not.toBeNull();
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Instagram');
    expect(telefonoLocal('+573001112233')).toBe('3001112233');
  });

  it('manda solo lo que cambió y cierra con el lead editado', async () => {
    await montar();
    const editado = { ...LEAD, nombre: 'Otro [EJEMPLO]', servicioInteresId: 'p-1' };
    leads.editar.and.returnValue(of(editado));
    const f = fixture.componentInstance.formulario;
    f.controls.nombre.setValue('Otro [EJEMPLO]');
    f.controls.servicioInteresId.setValue('p-1');
    f.controls.correo.setValue('');
    fixture.componentInstance.guardar();
    expect(leads.editar).toHaveBeenCalledOnceWith('l-1', { nombre: 'Otro [EJEMPLO]', correo: null, servicioInteresId: 'p-1' });
    expect(cerrar).toHaveBeenCalledWith(editado);
  });

  it('nombre y notas llevan el tope de la API (LIMITES_LEAD) como maxlength; uno de más no se manda', async () => {
    await montar();
    const raiz = fixture.nativeElement as HTMLElement;
    expect(raiz.querySelector('#editar-nombre')?.getAttribute('maxlength')).toBe(String(LIMITES_LEAD.nombre.max));
    expect(raiz.querySelector('#editar-notas')?.getAttribute('maxlength')).toBe(String(LIMITES_LEAD.notas.max));
    const f = fixture.componentInstance.formulario;
    f.controls.notas.setValue('a'.repeat(LIMITES_LEAD.notas.max + 1));
    expect(f.controls.notas.hasError('maxlength')).toBeTrue();
    fixture.componentInstance.guardar();
    expect(leads.editar).not.toHaveBeenCalled();
  });

  it('sin cambios no llama a la API; un 409 del teléfono queda junto al campo', async () => {
    await montar();
    fixture.componentInstance.guardar();
    expect(leads.editar).not.toHaveBeenCalled();
    leads.editar.and.returnValue(
      throwError(() => ({ codigo: 'conflicto', mensaje: 'Ya existe un lead con ese teléfono.', detalles: [{ campo: 'telefono', mensaje: 'Teléfono ya registrado.' }], estado: 409 })),
    );
    fixture.componentInstance.formulario.controls.telefono.setValue('3009998877');
    fixture.componentInstance.guardar();
    fixture.detectChanges();
    expect(fixture.componentInstance.mensajeServidor('telefono')).toBe('Teléfono ya registrado.');
    expect(fixture.componentInstance.errorGeneral()).toBe('Ya existe un lead con ese teléfono.');
  });
});

describe('AsignarLeadComponent', () => {
  let fixture: ComponentFixture<AsignarLeadComponent>;
  let leads: { asesoras: jasmine.Spy; asignar: jasmine.Spy };
  let cerrar: jasmine.Spy;

  async function montar(conConversacion: boolean): Promise<void> {
    leads = {
      asesoras: jasmine.createSpy('asesoras').and.returnValue(
        of([
          { usuarioId: 'u-ana', nombre: 'Ana [EJEMPLO]', enChatwoot: true },
          { usuarioId: 'u-bea', nombre: 'Bea [EJEMPLO]', enChatwoot: false },
        ]),
      ),
      asignar: jasmine.createSpy('asignar'),
    };
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [AsignarLeadComponent],
      providers: [
        provideNoopAnimations(),
        { provide: LeadsService, useValue: leads },
        { provide: MAT_DIALOG_DATA, useValue: { lead: { id: 'l-1', nombre: 'Lead [EJEMPLO]', asignadoA: null }, conConversacion } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: NotificadorService, useValue: notificador() },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AsignarLeadComponent);
    fixture.detectChanges();
  }

  const opciones = () => opcionesDelSelector(fixture.nativeElement as HTMLElement, '[data-prueba="asesora"]');

  it('con conversación avisa que se asigna en Chatwoot y no deja elegir a quien no tiene usuario de Chatwoot', async () => {
    await montar(true);
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-prueba="nota-chatwoot"]')).not.toBeNull();
    const bea = opciones().find(o => o.valor === 'u-bea')!;
    expect(bea.deshabilitada).toBeTrue();
    expect(bea.texto).toContain('sin usuario de Chatwoot');
  });

  it('sin conversación se puede elegir a cualquiera; guarda y cierra con la asesora', async () => {
    await montar(false);
    expect(opciones().every(o => !o.deshabilitada)).toBeTrue();
    leads.asignar.and.returnValue(of({ leadId: 'l-1', asignadoA: { id: 'u-bea', nombre: 'Bea [EJEMPLO]' }, enChatwoot: false }));
    fixture.componentInstance.elegida.set('u-bea');
    fixture.componentInstance.guardar();
    expect(leads.asignar).toHaveBeenCalledOnceWith('l-1', 'u-bea');
    expect(cerrar).toHaveBeenCalledWith({ asignadoA: { id: 'u-bea', nombre: 'Bea [EJEMPLO]' } });
  });

  it('el motivo del servidor se ve si no se pudo', async () => {
    await montar(true);
    leads.asignar.and.returnValue(throwError(() => ({ codigo: 'conflicto', mensaje: 'Ana no tiene su usuario de Chatwoot vinculado.', detalles: [] })));
    fixture.componentInstance.elegida.set('u-ana');
    fixture.componentInstance.guardar();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-prueba="fallo-asignar"]')?.textContent).toContain('vinculado');
    expect(cerrar).not.toHaveBeenCalled();
  });
});

describe('PipelineLeadComponent', () => {
  let fixture: ComponentFixture<PipelineLeadComponent>;
  let servicio: { ubicacion: jasmine.Spy; mover: jasmine.Spy };
  const PIPELINE = {
    id: 'p-cc',
    nombre: 'Contact center',
    descripcion: null,
    equipo: 'contact_center' as const,
    tipoPersona: 'lead' as const,
    activo: true,
    orden: 0,
    etapas: [
      { id: 'e-gen', nombre: 'General', orden: 0, color: '#64748b', provisional: false, resultado: null },
      { id: 'e-val', nombre: 'Asesoría', orden: 1, color: '#385897', provisional: false, resultado: null },
    ],
  };

  async function montar(ubicacion: UbicacionPersonaPipelineVista): Promise<void> {
    servicio = { ubicacion: jasmine.createSpy('ubicacion').and.returnValue(of(ubicacion)), mover: jasmine.createSpy('mover').and.returnValue(of({})) };
    await TestBed.configureTestingModule({
      imports: [PipelineLeadComponent],
      providers: [
        { provide: PipelineAsesorasService, useValue: servicio },
        { provide: NotificadorService, useValue: notificador() },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(PipelineLeadComponent);
    fixture.componentRef.setInput('leadId', 'l-1');
    fixture.componentRef.setInput('puedeMover', true);
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;

  it('sin pipeline: lo dice y lo pone en la etapa elegida', async () => {
    await montar({ actual: null, pipelines: [PIPELINE], pipelineDeOtroEquipo: false });
    expect(raiz().querySelector('[data-prueba="ubicacion"]')?.textContent).toContain('Sin pipeline');
    const boton = raiz().querySelector<HTMLButtonElement>('[data-accion="mover-lead"]')!;
    expect(boton.textContent).toContain('Poner en el pipeline');
    boton.click();
    expect(servicio.mover).toHaveBeenCalledOnceWith('p-cc', { persona: { tipo: 'lead', id: 'l-1' }, etapaId: 'e-gen', desdeEtapaId: null });
  });

  it('en una etapa: la muestra y cambia de etapa con la que se veía como origen', async () => {
    await montar({ actual: { pipeline: PIPELINE, etapaId: 'e-gen', desde: '2026-11-17T12:00:00.000Z' }, pipelines: [PIPELINE], pipelineDeOtroEquipo: false });
    expect(raiz().querySelector('[data-prueba="ubicacion"]')?.textContent).toContain('Contact center › General');
    // QA #15: sin cambio no hay botón (antes, deshabilitado y con un hueco grande).
    expect(raiz().querySelector('[data-accion="mover-lead"]')).withContext('sin cambio no se mueve').toBeNull();
    elegirOpcion(raiz(), '[data-prueba="etapa-destino"]', 'e-val');
    fixture.detectChanges();
    raiz().querySelector<HTMLButtonElement>('[data-accion="mover-lead"]')!.click();
    expect(servicio.mover).toHaveBeenCalledOnceWith('p-cc', { persona: { tipo: 'lead', id: 'l-1' }, etapaId: 'e-val', desdeEtapaId: 'e-gen' });
  });

  it('de otro equipo: no dice cuál ni deja moverlo', async () => {
    await montar({ actual: null, pipelines: [PIPELINE], pipelineDeOtroEquipo: true });
    expect(raiz().querySelector('[data-prueba="ubicacion"]')?.textContent).toContain('otro equipo');
    expect(raiz().querySelector('[data-accion="mover-lead"]')).toBeNull();
  });
});
