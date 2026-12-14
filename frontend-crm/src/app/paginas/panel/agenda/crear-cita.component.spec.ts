import { ComponentFixture, TestBed, discardPeriodicTasks, fakeAsync, flush, tick } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import type { ProfesionalCalendario, ClienteVista, ResultadoValidacionCita } from '@bizzgrowth-crm/contratos';
import { AgendaService } from '../../../core/shared/services/agenda.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { botonDelSelector } from '../../../core/shared/components/selector/selector.testing';
import { CrearCitaComponent, ESPERA_COMPROBACION_MS, sumarAHora, type DatosCrearCita } from './crear-cita.component';

/**
 * «Agendar cita»: cada campo con su etiqueta, y la duración
 * con hora de inicio y hora de finalización en pasos del intervalo del
 * profesional. La finalización arranca en inicio + intervalo, se corre con el
 * inicio conservando la duración, y la disponibilidad la decide el backend
 * (`validarCita`). Datos inventados ([EJEMPLO]).
 */

/** Miércoles 3 de marzo de 2027, 09:00 en hora del negocio. */
const INICIO = '2027-03-03T14:00:00.000Z';

function profesional(id: string, intervaloMinutos: number): ProfesionalCalendario {
  return {
    id,
    nombre: `Profesional ${id} [EJEMPLO]`,
    especialidades: [],
    foto: null,
    color: '#2c4b86',
    iniciales: 'EE',
    intervaloMinutos,
    franjas: [],
    bloqueos: [],
    citas: [],
  };
}

const CLIENTE = {
  id: 'p-1',
  nombres: 'Laura',
  primerApellido: 'Ejemplo',
  telefono: '+570000000101',
  documento: '1000000001',
} as unknown as ClienteVista;

const NO_CABE: ResultadoValidacionCita = { valida: false, motivo: 'cruce_cita', mensaje: 'El profesional ya está ocupado en ese horario.' };
const CABE: ResultadoValidacionCita = { valida: true, motivo: null, mensaje: null };

describe('CrearCitaComponent · hora de inicio y de finalización', () => {
  let fixture: ComponentFixture<CrearCitaComponent>;
  let agenda: { validarCita: jasmine.Spy; crearCita: jasmine.Spy };
  /**
   * Lo que recibe el diálogo y lo que responde el backend en cada prueba. Se
   * leen al crear el componente (fábrica), así la configuración va en un
   * `beforeEach` asíncrono y cada prueba corre entera en `fakeAsync`.
   */
  let datos: DatosCrearCita;
  let respuesta: ResultadoValidacionCita;

  function configurar(nuevosDatos: DatosCrearCita, nuevaRespuesta: ResultadoValidacionCita): void {
    datos = nuevosDatos;
    respuesta = nuevaRespuesta;
  }

  beforeEach(async () => {
    agenda = {
      validarCita: jasmine.createSpy('validarCita').and.callFake(() => of(respuesta)),
      crearCita: jasmine.createSpy('crearCita').and.returnValue(of({ id: 'c-1' })),
    };
    await TestBed.configureTestingModule({
      imports: [CrearCitaComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: AgendaService, useValue: agenda },
        { provide: ClientesService, useValue: { listar: jasmine.createSpy('listar').and.returnValue(of({ items: [], siguienteCursor: null })) } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'aviso', 'error']) },
        { provide: MAT_DIALOG_DATA, useFactory: () => datos },
        { provide: MatDialogRef, useValue: { close: jasmine.createSpy('close') } },
      ],
    }).compileComponents();
  });

  const raiz = () => fixture.nativeElement as HTMLElement;
  const agendar = () => raiz().querySelector<HTMLButtonElement>('[data-agendar]')!;
  const estado = () => raiz().querySelector('[data-comprobacion]')?.getAttribute('data-comprobacion');
  const controles = () => fixture.componentInstance.formulario.controls;

  function montar(): void {
    fixture = TestBed.createComponent(CrearCitaComponent);
    fixture.detectChanges();
    tick(ESPERA_COMPROBACION_MS);
    fixture.detectChanges();
  }

  function esperar(): void {
    tick(ESPERA_COMPROBACION_MS);
    fixture.detectChanges();
  }

  function terminar(): void {
    flush();
    discardPeriodicTasks();
  }

  const desdeRejilla = (intervalo = 30): DatosCrearCita => ({
    profesionales: [profesional('e-1', intervalo), profesional('e-2', 20)],
    profesionalId: 'e-1',
    inicio: INICIO,
    cliente: CLIENTE,
  });

  it('cada campo lleva su etiqueta visible: ninguno depende del texto de ejemplo', fakeAsync(() => {
    configurar(desdeRejilla(), CABE);
    montar();
    const etiquetas = Array.from(raiz().querySelectorAll('label.campo__etiqueta')).map(l => l.textContent?.trim());
    expect(etiquetas).toEqual(jasmine.arrayContaining(['Profesional', 'Fecha', 'Hora de inicio', 'Hora de finalización']));
    // En un desplegable del panel (`app-selector`) el id lo lleva su botón, que es a lo que apunta la etiqueta.
    raiz().querySelectorAll<HTMLElement>('.campo__control').forEach(control => {
      const id = control.tagName === 'APP-SELECTOR' ? botonDelSelector(control).id : control.id;
      expect(raiz().querySelector(`label[for="${id}"]`)).withContext(id).not.toBeNull();
    });
    expect(raiz().querySelector('[data-atajo]')).toBeNull();
    terminar();
  }));

  it('desde la rejilla: profesional, fecha e inicio puestos; la finalización es inicio + intervalo', fakeAsync(() => {
    configurar(desdeRejilla(30), CABE);
    montar();
    const valores = fixture.componentInstance.formulario.getRawValue();
    expect(valores.profesionalId).toBe('e-1');
    expect(valores.fecha).toBe('2027-03-03');
    expect(valores.horaInicio).toBe('09:00');
    expect(valores.horaFin).toBe('09:30');
    expect(raiz().querySelector('[data-duracion]')?.textContent).toContain('30 min');
    terminar();
  }));

  it('con un intervalo de 20 minutos la finalización arranca 20 después', fakeAsync(() => {
    configurar(desdeRejilla(20), CABE);
    montar();
    expect(controles().horaFin.value).toBe('09:20');
    terminar();
  }));

  it('cambiar el inicio corre la finalización y conserva la duración elegida', fakeAsync(() => {
    configurar(desdeRejilla(), CABE);
    montar();
    controles().horaFin.setValue('10:30'); // 90 min
    esperar();
    controles().horaInicio.setValue('11:00');
    esperar();
    expect(controles().horaFin.value).toBe('12:30');
    expect(raiz().querySelector('[data-duracion]')?.textContent).toContain('1 h 30 min');
    terminar();
  }));

  it('una finalización anterior o igual al inicio da error y apaga «Agendar»', fakeAsync(() => {
    configurar(desdeRejilla(), CABE);
    montar();
    agenda.validarCita.calls.reset();
    controles().horaFin.setValue('09:00');
    esperar();
    expect(estado()).toBe('invalida');
    expect(raiz().querySelector('[data-comprobacion]')?.textContent).toContain('posterior a la de inicio');
    expect(agendar().disabled).toBeTrue();
    controles().horaFin.setValue('08:30');
    esperar();
    expect(estado()).toBe('invalida');
    expect(agenda.validarCita).not.toHaveBeenCalled();
    terminar();
  }));

  // Una duración que no es múltiplo del intervalo deja agendar: a mano solo se impide agendar a un profesional ocupado.
  it('una duración que no es múltiplo del intervalo se pregunta al backend y deja agendar', fakeAsync(() => {
    configurar(desdeRejilla(30), CABE);
    montar();
    controles().horaFin.setValue('09:45');
    esperar();
    expect(agenda.validarCita).toHaveBeenCalledWith({ profesionalId: 'e-1', inicio: INICIO, fin: '2027-03-03T14:45:00.000Z' });
    expect(estado()).toBe('cabe');
    expect(raiz().querySelector('[data-comprobacion]')?.textContent).not.toContain('bloques');
    terminar();
  }));

  it('lo que se manda a validarCita sale de los dos campos', fakeAsync(() => {
    configurar(desdeRejilla(), CABE);
    montar();
    controles().horaFin.setValue('10:00');
    esperar();
    expect(agenda.validarCita).toHaveBeenCalledWith({
      profesionalId: 'e-1',
      inicio: INICIO,
      fin: '2027-03-03T15:00:00.000Z',
    });
    expect(estado()).toBe('cabe');
    terminar();
  }));

  it('si validarCita responde valida:false, «Agendar» queda apagado y se ve el motivo del backend', fakeAsync(() => {
    configurar(desdeRejilla(), NO_CABE);
    montar();
    expect(estado()).toBe('no-cabe');
    expect(agendar().disabled).toBeTrue();
    expect(raiz().querySelector('[data-comprobacion]')?.textContent).toContain('ya está ocupado en ese horario');
    terminar();
  }));

  it('desde el botón llega sin horas: no pregunta al backend y no deja agendar', fakeAsync(() => {
    configurar({ profesionales: [profesional('e-1', 30), profesional('e-2', 30)], fecha: '2027-03-03', cliente: CLIENTE }, CABE);
    montar();
    const valores = fixture.componentInstance.formulario.getRawValue();
    expect(valores.fecha).toBe('2027-03-03');
    expect(valores.horaInicio).toBe('');
    expect(valores.horaFin).toBe('');
    expect(estado()).toBe('incompleta');
    expect(agenda.validarCita).not.toHaveBeenCalled();
    expect(agendar().disabled).toBeTrue();
    // Al elegir profesional e inicio, la finalización se propone sola.
    controles().profesionalId.setValue('e-1');
    controles().horaInicio.setValue('15:00');
    esperar();
    expect(controles().horaFin.value).toBe('15:30');
    terminar();
  }));

  it('al agendar manda el inicio y el fin de los dos campos', fakeAsync(() => {
    configurar(desdeRejilla(), CABE);
    montar();
    controles().horaFin.setValue('10:00');
    controles().motivo.setValue('Asesoría [EJEMPLO]');
    esperar();
    agendar().click();
    expect(agenda.crearCita).toHaveBeenCalledTimes(1);
    const [cuerpo] = agenda.crearCita.calls.mostRecent().args as [{ profesionalId: string; inicio: string; fin: string }];
    expect(cuerpo).toEqual(jasmine.objectContaining({ profesionalId: 'e-1', inicio: INICIO, fin: '2027-03-03T15:00:00.000Z' }));
    terminar();
  }));

  it('sumarAHora no pasa de la medianoche', () => {
    expect(sumarAHora('09:00', 45)).toBe('09:45');
    expect(sumarAHora('23:30', 60)).toBe('23:59');
    expect(sumarAHora('', 30)).toBe('');
  });
});
