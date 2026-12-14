import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import type { CitaCalendario, CodigoPermiso, ProfesionalCalendario } from '@bizzgrowth-crm/contratos';
import { AgendaService } from '../../../../core/shared/services/agenda.service';
import { ConfirmacionesService } from '../../../../core/shared/services/confirmaciones.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService } from '../../../../core/shared/services/sesion.service';
import { ESPERA_VALIDACION_MS, PanelCitaComponent, type DatosPanelCita } from './panel-cita.component';

/**
 * Panel lateral de una cita: las acciones dependen del estado y
 * de los permisos. Confirmada → «Llegó» y «No llegó»; en atención → «Cerrar
 * atención»; atendida → solo corregir; sin el permiso de la Agenda, nada.
 * Datos inventados ([EJEMPLO]).
 */

const MINUTO = 60_000;

const PROFESIONAL: ProfesionalCalendario = {
  id: 'e-1',
  nombre: 'Profesional Uno [EJEMPLO]',
  especialidades: [],
  foto: null,
  color: '#2c4b86',
  iniciales: 'DU',
  intervaloMinutos: 30,
  franjas: [],
  bloqueos: [],
  citas: [],
};

function cita(cambios: Partial<CitaCalendario> = {}): CitaCalendario {
  const inicio = new Date(Date.now() + 60 * MINUTO);
  return {
    id: 'c-1',
    profesionalId: 'e-1',
    clienteId: 'p-1',
    clienteNombre: 'Cliente [EJEMPLO]',
    tipo: 'asesoria',
    motivo: 'Asesoría inicial [EJEMPLO]',
    inicio: inicio.toISOString(),
    fin: new Date(inicio.getTime() + 30 * MINUTO).toISOString(),
    estado: 'confirmada_local',
    llegadaEn: null,
    atencionCerradaEn: null,
    confirmadaVia: 'whatsapp',
    confirmoClienteEn: null,
    ...cambios,
  };
}

describe('PanelCitaComponent · acciones según el estado', () => {
  let fixture: ComponentFixture<PanelCitaComponent>;
  let confirmaciones: { registrarLlegada: jasmine.Spy; registrarNoAsistio: jasmine.Spy; confirmar: jasmine.Spy; recordatorios: jasmine.Spy };
  let agenda: { cerrarAtencion: jasmine.Spy; transicionar: jasmine.Spy; validarCita: jasmine.Spy; reprogramarCita: jasmine.Spy };
  let referencia: { close: jasmine.Spy };

  let abrirDialogo: jasmine.Spy;

  async function montar(
    datos: Partial<CitaCalendario> = {},
    permisos: CodigoPermiso[] = ['cita:leer'],
    profesional: ProfesionalCalendario = PROFESIONAL,
  ): Promise<void> {
    confirmaciones = {
      registrarLlegada: jasmine.createSpy('registrarLlegada').and.returnValue(of({ estado: 'asistio' })),
      registrarNoAsistio: jasmine.createSpy('registrarNoAsistio').and.returnValue(of({ estado: 'no_asistio' })),
      confirmar: jasmine.createSpy('confirmar').and.returnValue(of({ confirmada: true })),
      recordatorios: jasmine.createSpy('recordatorios').and.returnValue(
        of({
          apagado: false,
          items: [
            { tipo: 'recordatorio_1', horasAntes: 24, programadoPara: '2026-12-19T15:00:00.000Z', estado: 'programado' },
            { tipo: 'recordatorio_2', horasAntes: 2, programadoPara: '2026-12-20T10:00:00.000Z', estado: 'omitido', motivo: 'madrugada' },
          ],
        }),
      ),
    };
    agenda = {
      cerrarAtencion: jasmine.createSpy('cerrarAtencion').and.returnValue(of({})),
      transicionar: jasmine.createSpy('transicionar').and.returnValue(of({})),
      validarCita: jasmine.createSpy('validarCita').and.returnValue(of({ valida: true, motivo: null, mensaje: null })),
      reprogramarCita: jasmine.createSpy('reprogramarCita').and.returnValue(of({})),
    };
    referencia = { close: jasmine.createSpy('close') };
    const data: DatosPanelCita = { cita: cita(datos), profesional };
    abrirDialogo = jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(true) });
    await TestBed.configureTestingModule({
      imports: [PanelCitaComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: MatDialogRef, useValue: referencia },
        { provide: AgendaService, useValue: agenda },
        { provide: ConfirmacionesService, useValue: confirmaciones },
        { provide: SesionService, useValue: { puede: (p: CodigoPermiso) => permisos.includes(p) } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: abrirDialogo } })
      .compileComponents();
    fixture = TestBed.createComponent(PanelCitaComponent);
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const accion = (nombre: string) => raiz().querySelector<HTMLButtonElement>(`[data-accion="${nombre}"]`);

  it('muestra cliente, profesional, motivo, vía de confirmación y «Confirmo» si el cliente lo pulsó', async () => {
    await montar({ confirmoClienteEn: new Date().toISOString() });
    expect(raiz().querySelector('[data-cliente]')?.textContent).toContain('Cliente [EJEMPLO]');
    expect(raiz().querySelector('[data-profesional]')?.textContent).toContain('Profesional Uno [EJEMPLO]');
    expect(raiz().querySelector('[data-motivo]')?.textContent).toContain('Asesoría inicial');
    expect(raiz().querySelector('[data-via]')?.textContent).toContain('WhatsApp');
    expect(raiz().querySelector('[data-confirmo]')).not.toBeNull();
    expect(raiz().querySelector('[data-estado]')?.getAttribute('data-estado')).toBe('confirmada');
  });

  it('muestra los recordatorios de la cita en palabras del negocio', async () => {
    await montar();
    expect(confirmaciones.recordatorios).toHaveBeenCalled();
    const primero = raiz().querySelector('[data-recordatorio="recordatorio_1"]')?.textContent ?? '';
    expect(primero).toContain('24 h antes');
    expect(primero).toContain('Programado');
    const segundo = raiz().querySelector('[data-recordatorio="recordatorio_2"]')?.textContent ?? '';
    expect(segundo).toContain('No se enviará');
    expect(segundo).toContain('Caería de madrugada');
    expect(raiz().querySelector('[data-recordatorios-apagados]')).toBeNull();
  });

  it('confirmada: «Llegó», «No llegó» y reprogramar; no «Cerrar atención» ni «Confirmar»', async () => {
    await montar();
    expect(accion('llego')).not.toBeNull();
    expect(accion('no-llego')).not.toBeNull();
    expect(accion('reprogramar')).not.toBeNull();
    expect(accion('cerrar-atencion')).toBeNull();
    expect(accion('confirmar')).toBeNull();
  });

  it('por confirmar: además, «Confirmar»', async () => {
    await montar({ estado: 'propuesta' });
    expect(accion('confirmar')).not.toBeNull();
    expect(accion('llego')).not.toBeNull();
  });

  it('«Llegó» registra la llegada y cierra el panel con un cambio', async () => {
    await montar();
    accion('llego')!.click();
    expect(confirmaciones.registrarLlegada).toHaveBeenCalledWith('c-1');
    expect(referencia.close).toHaveBeenCalledWith('cambio');
  });

  it('en atención: solo «Cerrar atención» (y corregir), que llama al backend', async () => {
    await montar({ estado: 'asistio', llegadaEn: new Date().toISOString() });
    expect(raiz().querySelector('[data-estado]')?.getAttribute('data-estado')).toBe('en_atencion');
    expect(accion('llego')).toBeNull();
    expect(accion('reprogramar')).toBeNull();
    accion('cerrar-atencion')!.click();
    expect(agenda.cerrarAtencion).toHaveBeenCalledWith('c-1');
    expect(referencia.close).toHaveBeenCalledWith('cambio');
  });

  it('atendida: sin acciones principales, solo «Corregir»', async () => {
    await montar({ estado: 'asistio', llegadaEn: new Date().toISOString(), atencionCerradaEn: new Date().toISOString() });
    expect(raiz().querySelector('[data-estado]')?.getAttribute('data-estado')).toBe('atendida');
    expect(raiz().querySelector('[data-accion]')).toBeNull();
    expect(raiz().querySelectorAll('[data-correccion]').length).toBeGreaterThan(0);
  });

  it('«Corregir» usa las transiciones de siempre y no repite la llegada', async () => {
    await montar();
    const destinos = Array.from(raiz().querySelectorAll('[data-correccion]')).map(b => b.getAttribute('data-correccion'));
    expect(destinos).toEqual(['cancelada', 'propuesta']);
    raiz().querySelector<HTMLButtonElement>('[data-correccion="propuesta"]')!.click();
    expect(agenda.transicionar).toHaveBeenCalledWith('c-1', 'propuesta');
  });

  it('«Cancelar la cita» dice qué es y su confirmación sale con «Volver» y «Sí, cancelar la cita» (no dos «Cancelar»)', async () => {
    await montar();
    expect(raiz().querySelector('[data-explica="cancelada"]')?.textContent).toContain('El cliente avisó que no viene.');
    raiz().querySelector<HTMLButtonElement>('[data-correccion="cancelada"]')!.click();
    const datos = abrirDialogo.calls.mostRecent().args[1].data as { textoConfirmar: string; textoCancelar: string; destructivo: boolean };
    expect([datos.textoConfirmar, datos.textoCancelar, datos.destructivo]).toEqual(['Sí, cancelar la cita', 'Volver', true]);
    expect(agenda.transicionar).toHaveBeenCalledWith('c-1', 'cancelada');
  });

  it('una cita fuera del horario del profesional lo dice arriba, con el horario de ese día; dentro, nada', async () => {
    const dia = new Date(Date.now() + 60 * MINUTO - 5 * 3_600_000).getUTCDay();
    const otrosDias = [0, 1, 2, 3, 4, 5, 6].filter(d => d !== dia).map(d => ({ diaSemana: d, horaInicio: '08:00', horaFin: '18:00' }));
    await montar({}, ['cita:leer'], { ...PROFESIONAL, franjas: otrosDias });
    expect(raiz().querySelector('[data-fuera-de-horario]')?.textContent).toMatch(/Fuera del horario de Profesional Uno \[EJEMPLO\]: los \S+ no atiende\./);
    TestBed.resetTestingModule();
    await montar({}, ['cita:leer'], { ...PROFESIONAL, franjas: [{ diaSemana: dia, horaInicio: '00:00', horaFin: '23:59' }] });
    expect(raiz().querySelector('[data-fuera-de-horario]')).toBeNull();
  });

  it('con el permiso de la Agenda se ven «Reprogramar» y la llegada (un permiso por módulo)', async () => {
    await montar({}, ['cita:leer']);
    expect(accion('reprogramar')).not.toBeNull();
    expect(accion('llego')).not.toBeNull();
  });

  it('si validar la nueva hora responde 403, se muestra el motivo y «Guardar» queda apagado', async () => {
    await montar();
    agenda.validarCita.and.returnValue(
      throwError(() => ({ codigo: 'prohibido', mensaje: 'No tienes permiso para esta acción.', detalles: [], solicitudId: null, estado: 403 })),
    );
    accion('reprogramar')!.click();
    fixture.detectChanges();
    // La comprobación espera una pausa antes de preguntar: se deja pasar de verdad.
    await new Promise(resolver => setTimeout(resolver, ESPERA_VALIDACION_MS + 50));
    fixture.detectChanges();
    const aviso = raiz().querySelector('[data-comprobacion]');
    expect(aviso?.getAttribute('data-comprobacion')).toBe('error');
    expect(aviso?.textContent).toContain('No tienes permiso');
    expect(raiz().querySelector<HTMLButtonElement>('[data-guardar-reprogramacion]')!.disabled).toBeTrue();
  });

  it('sin el permiso de la Agenda, el panel solo informa', async () => {
    await montar({}, ['perfil:leer']);
    expect(raiz().querySelector('[data-accion]')).toBeNull();
    expect(raiz().querySelector('[data-correccion]')).toBeNull();
  });
});
