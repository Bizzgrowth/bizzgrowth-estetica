import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import type { EliminacionPipelineVista, PipelineEliminadoVista, PipelineVista } from '@bizzgrowth-crm/contratos';
import type { ErrorApi } from '../../core/shared/services/api.service';
import { PipelineAsesorasService } from './pipeline-asesoras.service';
import { botonDelSelector, elegirOpcion, opcionesDelSelector } from '../../core/shared/components/selector/selector.testing';
import { EliminarPipelineDialogComponent } from './eliminar-pipeline-dialog.component';

/**
 * «Eliminar pipeline»: lo que dice el backend manda (bloqueo, personas, destinos); con personas pide
 * pipeline y etapa; siempre pide escribir el nombre; el resumen dice qué se elimina y a dónde pasan. Datos de ejemplo.
 */

const PROMO: PipelineVista = {
  id: 'p-promo',
  nombre: 'Promo noviembre',
  descripcion: null,
  equipo: 'contact_center',
  tipoPersona: 'lead',
  activo: true,
  orden: 2,
  etapas: [
    { id: 'e-entrada', nombre: 'Entrada', orden: 0, color: '#64748b', provisional: false, resultado: null },
    { id: 'e-pago', nombre: 'Pago', orden: 1, color: '#64748b', provisional: false, resultado: null },
  ],
};

const CONTACT: PipelineVista = {
  ...PROMO,
  id: 'p-cc',
  nombre: 'Contact center',
  orden: 0,
  etapas: [
    { id: 'e-general', nombre: 'General', orden: 0, color: '#385897', provisional: false, resultado: null },
    { id: 'e-seguimiento', nombre: 'Seguimiento', orden: 1, color: '#d97706', provisional: false, resultado: null },
  ],
};

const OTRO: PipelineVista = {
  ...PROMO,
  id: 'p-otro',
  nombre: 'Reactivación',
  orden: 1,
  etapas: [{ id: 'e-react', nombre: 'Nuevos', orden: 0, color: '#64748b', provisional: false, resultado: null }],
};

function vista(cambios: Partial<EliminacionPipelineVista> = {}): EliminacionPipelineVista {
  return { pipelineId: PROMO.id, nombre: PROMO.nombre, tipoPersona: 'lead', etapas: 2, personas: 3, bloqueo: null, destinos: [CONTACT, OTRO], ...cambios };
}

describe('EliminarPipelineDialogComponent («Eliminar pipeline»)', () => {
  let fixture: ComponentFixture<EliminarPipelineDialogComponent>;
  let eliminacion: jasmine.Spy;
  let eliminarPipeline: jasmine.Spy;
  let cerrar: jasmine.Spy;

  async function montar(respuesta: EliminacionPipelineVista | ErrorApi): Promise<void> {
    eliminacion = jasmine.createSpy('eliminacion').and.returnValue('codigo' in respuesta ? throwError(() => respuesta) : of(respuesta));
    eliminarPipeline = jasmine.createSpy('eliminarPipeline');
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [EliminarPipelineDialogComponent],
      providers: [
        provideNoopAnimations(),
        { provide: PipelineAsesorasService, useValue: { eliminacion, eliminarPipeline } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: MAT_DIALOG_DATA, useValue: { pipeline: PROMO } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(EliminarPipelineDialogComponent);
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement>(prueba: string) => raiz().querySelector<T>(`[data-prueba="${prueba}"]`);
  const texto = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const boton = () => q<HTMLButtonElement>('confirmar-eliminar');
  function elegir(prueba: string, valor: string): void {
    elegirOpcion(raiz(), `app-selector[data-prueba="${prueba}"]`, valor);
    fixture.detectChanges();
  }
  function escribir(valor: string): void {
    const input = q<HTMLInputElement>('confirmacion')!;
    input.value = valor;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('con personas: pide pipeline y etapa y el nombre; el resumen dice qué se elimina y a dónde pasan; manda nombre y etapa', async () => {
    await montar(vista());
    expect(eliminacion).toHaveBeenCalledOnceWith('p-promo');
    expect(texto(q('resumen'))).toBe('Se eliminará el pipeline «Promo noviembre» y sus 2 etapas. Las 3 personas pasan a la etapa que elijas. No se puede deshacer.');
    expect(boton()?.disabled).withContext('sin destino ni nombre').toBeTrue();
    expect(botonDelSelector(q('destino-etapa')!).disabled).withContext('sin pipeline elegido').toBeTrue();

    elegir('destino-pipeline', 'p-cc');
    expect(opcionesDelSelector(q('destino-etapa')!).map(o => o.texto)).toEqual(['Elige una etapa', 'General', 'Seguimiento']);
    elegir('destino-etapa', 'e-seguimiento');
    expect(texto(q('resumen'))).toBe('Se eliminará el pipeline «Promo noviembre» y sus 2 etapas. Las 3 personas pasan a «Contact center › Seguimiento». No se puede deshacer.');
    escribir('Promo');
    expect(boton()?.disabled).withContext('nombre incompleto').toBeTrue();
    escribir('  promo NOVIEMBRE ');
    expect(boton()?.disabled).toBeFalse();

    // Cambiar de pipeline borra la etapa elegida.
    elegir('destino-pipeline', 'p-otro');
    expect(boton()?.disabled).toBeTrue();
    elegir('destino-etapa', 'e-react');

    const hecho: PipelineEliminadoVista = {
      pipelineId: 'p-promo',
      nombre: 'Promo noviembre',
      etapas: 2,
      personasMovidas: 3,
      destino: { pipelineId: 'p-otro', pipelineNombre: 'Reactivación', etapaId: 'e-react', etapaNombre: 'Nuevos' },
    };
    eliminarPipeline.and.returnValue(of(hecho));
    boton()!.click();
    fixture.detectChanges();
    expect(eliminarPipeline).toHaveBeenCalledOnceWith('p-promo', '  promo NOVIEMBRE ', 'e-react');
    expect(cerrar).toHaveBeenCalledOnceWith(hecho);
  });

  it('sin personas: no pide destino; con el nombre, elimina sin etapa destino', async () => {
    await montar(vista({ personas: 0, etapas: 1 }));
    expect(q('destino-pipeline')).toBeNull();
    expect(texto(q('resumen'))).toBe('Se eliminará el pipeline «Promo noviembre» y su etapa. No tiene personas. No se puede deshacer.');
    expect(texto(raiz().querySelector('label[for="ep-confirmacion"]'))).toBe('Escribe «Promo noviembre» para confirmar');
    escribir('Promo noviembre');
    eliminarPipeline.and.returnValue(of({ pipelineId: 'p-promo', nombre: 'Promo noviembre', etapas: 1, personasMovidas: 0, destino: null }));
    boton()!.click();
    expect(eliminarPipeline).toHaveBeenCalledOnceWith('p-promo', 'Promo noviembre', null);
  });

  it('protegido (pipeline automático): explica el motivo y no ofrece eliminar', async () => {
    const mensaje = 'Este pipeline lo usan el pipeline automático y la entrada de las conversaciones nuevas desde Chatwoot: no se puede eliminar.';
    await montar(vista({ bloqueo: { motivo: 'pipeline_automatico', mensaje } }));
    expect(texto(q('bloqueo'))).toBe(mensaje);
    expect(q('bloqueo')?.getAttribute('role')).toBe('alert');
    expect(boton()).toBeNull();
    expect(q('confirmacion')).toBeNull();
    expect(texto(q('cancelar'))).toBe('Cerrar');
  });

  it('sin otro pipeline al que pasar sus personas: lo explica y no ofrece eliminar', async () => {
    const mensaje = 'Este pipeline tiene personas y no hay otro pipeline activo de leads con etapas al que pasarlas. Crea o muestra uno antes de eliminarlo.';
    await montar(vista({ destinos: [], bloqueo: { motivo: 'sin_destino', mensaje } }));
    expect(texto(q('bloqueo'))).toBe(mensaje);
    expect(boton()).toBeNull();
  });

  it('si el backend lo rechaza al eliminar (p. ej. 409), el motivo queda a la vista y el diálogo sigue abierto', async () => {
    await montar(vista({ personas: 0 }));
    escribir('Promo noviembre');
    const conflicto: ErrorApi = {
      codigo: 'conflicto',
      mensaje: 'Este pipeline tiene una acción activa que pone «cita-agendada» y envía la cita a Meta. Desactívala antes de eliminarlo.',
      detalles: [],
      solicitudId: null,
      estado: 409,
    };
    eliminarPipeline.and.returnValue(throwError(() => conflicto));
    boton()!.click();
    fixture.detectChanges();
    expect(texto(q('aviso'))).toBe(conflicto.mensaje);
    expect(cerrar).not.toHaveBeenCalled();
  });

  it('si no se pudo revisar el pipeline, lo dice y solo deja cerrar; cancelar cierra sin nada', async () => {
    await montar({ codigo: 'interno', mensaje: 'Algo falló.', detalles: [], solicitudId: null, estado: 500 } as ErrorApi);
    expect(texto(q('aviso'))).toBe('Algo falló.');
    expect(boton()).toBeNull();
    q<HTMLButtonElement>('cancelar')!.click();
    expect(cerrar).toHaveBeenCalledOnceWith(undefined);
  });
});
