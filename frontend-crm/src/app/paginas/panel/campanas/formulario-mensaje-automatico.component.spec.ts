import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import { RECETAS_AUTOMATIZACION, type PlantillaWhatsappVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SupervisionService } from '../../../core/shared/services/supervision.service';
import { FormularioMensajeAutomaticoComponent, nombrePlantillaDe, type DatosMensajeAutomatico } from './formulario-mensaje-automatico.component';
import { PlantillasWhatsappService } from './plantillas-whatsapp.service';
import { SegmentacionCampanasService } from './segmentacion-campanas.service';

/**
 * «Nuevo mensaje automático»: con el texto sugerido de una receta, un solo «Guardar y mandar a Meta» crea la plantilla,
 * la manda a Meta, crea el mensaje automático y lo deja para que otra persona lo apruebe. Corregir uno que ya estaba
 * aprobado pide confirmación. Datos de ejemplo.
 */
describe('FormularioMensajeAutomaticoComponent', () => {
  let fixture: ComponentFixture<FormularioMensajeAutomaticoComponent>;
  let plantillas: Record<'listar' | 'crear' | 'enviarAMeta', jasmine.Spy>;
  let crearCampana: jasmine.Spy;
  let editarCampana: jasmine.Spy;
  let prepararCampana: jasmine.Spy;
  let cerrar: jasmine.Spy;
  let abrir: jasmine.Spy;

  const PLANTILLA = { id: 't-1', nombre: 'confirmar_asesoria_x', estado: 'borrador', cuerpo: '', avisos: [] } as unknown as PlantillaWhatsappVista;

  async function montar(datos: DatosMensajeAutomatico, confirma = true) {
    plantillas = {
      listar: jasmine.createSpy('listar').and.returnValue(of({ items: [] })),
      crear: jasmine.createSpy('crear').and.callFake((e: { cuerpo: string }) => of({ ...PLANTILLA, cuerpo: e.cuerpo })),
      enviarAMeta: jasmine.createSpy('enviarAMeta').and.returnValue(of({ ...PLANTILLA, estado: 'en_revision' })),
    };
    crearCampana = jasmine.createSpy('crearCampana').and.returnValue(of({ id: 'm-1', nombre: 'Confirmar la asesoría' }));
    editarCampana = jasmine.createSpy('editarCampana').and.returnValue(of({ id: 'm-1', nombre: 'Confirmar la asesoría' }));
    prepararCampana = jasmine.createSpy('prepararCampana').and.returnValue(of({ destinatarios: 0, excluidosPorControl: 0, excluidos: 0, estado: 'en_revision' }));
    cerrar = jasmine.createSpy('close');
    abrir = jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(confirma) });
    await TestBed.configureTestingModule({
      imports: [FormularioMensajeAutomaticoComponent],
      providers: [
        provideNoopAnimations(),
        { provide: PlantillasWhatsappService, useValue: plantillas },
        { provide: SegmentacionCampanasService, useValue: { crearCampana } },
        { provide: SupervisionService, useValue: { editarCampana, prepararCampana } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: MAT_DIALOG_DATA, useValue: datos },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: abrir } })
      .compileComponents();
    fixture = TestBed.createComponent(FormularioMensajeAutomaticoComponent);
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const pulsar = (prueba: string) => {
    raiz().querySelector<HTMLButtonElement>(`[data-prueba="${prueba}"]`)!.click();
    fixture.detectChanges();
  };

  it('con el texto sugerido: crea la plantilla, la manda a Meta y deja el mensaje para que otra persona lo apruebe', async () => {
    const sugerencia = RECETAS_AUTOMATIZACION.find(r => r.id === 'confirmar-asesoria')!.whatsapp!;
    await montar({ sugerencia });
    expect(raiz().querySelector<HTMLTextAreaElement>('[data-prueba="cuerpo-mensaje"]')!.value).toBe(sugerencia.cuerpo);
    expect(raiz().querySelector('[data-prueba="vista-previa"]')?.textContent).toContain('Hola Laura,');
    expect(raiz().querySelector('[data-prueba="espera-meta"]')?.textContent).toContain('hasta un día');
    pulsar('guardar-mensaje');
    const entrada = plantillas.crear.calls.mostRecent().args[0] as { nombre: string; categoria: string; cuerpo: string; ejemplos: string[] };
    expect(entrada.nombre).toMatch(/^confirmar_la_asesoria_[a-z0-9]+$/);
    expect([entrada.categoria, entrada.cuerpo, entrada.ejemplos]).toEqual([sugerencia.categoria, sugerencia.cuerpo, ['Laura']]);
    expect(plantillas.enviarAMeta).toHaveBeenCalledOnceWith('t-1', false);
    expect(crearCampana).toHaveBeenCalledOnceWith({ tipo: 'automatico', nombre: sugerencia.nombre, mensaje: sugerencia.cuerpo, plantillaId: 't-1' });
    expect(prepararCampana).toHaveBeenCalledOnceWith('m-1');
    expect(cerrar).toHaveBeenCalled();
  });

  it('solo {{1}} entre llaves; corregir uno aprobado pide confirmación y, cancelada, no cambia nada', async () => {
    await montar({ mensaje: { id: 'm-1', nombre: 'Confirmar la asesoría', mensaje: 'Hola {{1}}, tu cita es el {{2}}.', estado: 'aprobada', categoria: 'utility' } }, false);
    pulsar('guardar-mensaje');
    expect(raiz().querySelector('[data-prueba="falta-mensaje"]')?.textContent).toContain('solo va {{1}}');
    const campo = raiz().querySelector<HTMLTextAreaElement>('[data-prueba="cuerpo-mensaje"]')!;
    campo.value = 'Hola {{1}}, te esperamos en el negocio.';
    campo.dispatchEvent(new Event('input'));
    pulsar('guardar-mensaje');
    expect((abrir.calls.mostRecent().args[1] as { data: { destructivo: boolean } }).data.destructivo).toBeTrue();
    expect(plantillas.crear).not.toHaveBeenCalled();
    expect(editarCampana).not.toHaveBeenCalled();
  });

  it('el nombre de la plantilla sale del nombre del mensaje, como lo pide Meta', () => {
    expect(nombrePlantillaDe('Recordatorio: ¡Asesoría!', 'ab12')).toBe('recordatorio_asesoria_ab12');
    expect(nombrePlantillaDe('***', 'ab12')).toBe('mensaje_automatico_ab12');
  });
});
