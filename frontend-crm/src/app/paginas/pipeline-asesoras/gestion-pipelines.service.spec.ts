import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { of, throwError } from 'rxjs';
import type { PipelineVista } from '@bizzgrowth-crm/contratos';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import type { ErrorApi } from '../../core/shared/services/api.service';
import { NotificadorService } from '../../core/shared/services/notificador.service';
import { DisparadoresEtapaComponent } from './disparadores-etapa/disparadores-etapa.component';
import { EliminarPipelineDialogComponent } from './eliminar-pipeline-dialog.component';
import { GestionPipelinesService, type ResultadoActivo } from './gestion-pipelines.service';
import { ModalPipelineComponent } from './modal-pipeline/modal-pipeline.component';
import { PipelineAsesorasService } from './pipeline-asesoras.service';

/**
 * Configurar los pipelines desde el tablero (`pipeline:administrar`). Antes era el componente «Pipelines y
 * etapas» de «Configuración del pipeline»; la lógica es la misma: crear y editar (el modal tiene sus propias
 * pruebas), eliminar, ocultar o mostrar con el 409 del pipeline automático y los disparadores de una
 * etapa. Datos de ejemplo.
 */

const PIPELINE: PipelineVista = {
  id: 'p-1',
  nombre: 'Contact center',
  descripcion: null,
  equipo: 'contact_center',
  tipoPersona: 'lead',
  activo: true,
  orden: 0,
  etapas: [
    { id: 'e-val', nombre: 'Asesoría', orden: 0, color: '#385897', provisional: true, resultado: null },
    { id: 'e-pago', nombre: 'Pendiente de pago', orden: 1, color: '#d97706', provisional: true, resultado: null },
  ],
};

const RECEPCION: PipelineVista = {
  id: 'p-2',
  nombre: 'Recepción',
  descripcion: null,
  equipo: 'recepcion',
  tipoPersona: 'cliente',
  activo: false,
  orden: 1,
  etapas: [{ id: 'e-llego', nombre: 'Llegó', orden: 0, color: '#64748b', provisional: false, resultado: null }],
};

describe('GestionPipelinesService (configurar desde el tablero)', () => {
  let gestion: GestionPipelinesService;
  let editarPipeline: jasmine.Spy;
  let notificador: Record<'exito' | 'error', jasmine.Spy>;
  let abrir: jasmine.Spy;
  let alCerrar: unknown;

  beforeEach(() => {
    editarPipeline = jasmine.createSpy('editarPipeline');
    notificador = { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') };
    alCerrar = undefined;
    abrir = jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(alCerrar) }));
    TestBed.configureTestingModule({
      providers: [
        { provide: PipelineAsesorasService, useValue: { editarPipeline } },
        { provide: NotificadorService, useValue: notificador },
        { provide: MatDialog, useValue: { open: abrir } },
      ],
    });
    gestion = TestBed.inject(GestionPipelinesService);
  });

  const datos = () => (abrir.calls.mostRecent().args[1] as { data: unknown; autoFocus: unknown }).data;
  const autoFocus = () => (abrir.calls.mostRecent().args[1] as { autoFocus: unknown }).autoFocus;

  it('crear abre el modal vacío y, al crearse, avisa y emite el creado', () => {
    alCerrar = RECEPCION;
    const emitidos: PipelineVista[] = [];
    gestion.crear().subscribe(p => emitidos.push(p));
    expect(abrir.calls.mostRecent().args[0]).toBe(ModalPipelineComponent);
    expect(datos()).toEqual({ pipeline: null });
    expect(autoFocus()).toBe('#mp-nombre');
    expect(emitidos).toEqual([RECEPCION]);
    expect(String(notificador.exito.calls.mostRecent().args[0])).toContain('«Recepción» creado con 1 etapa');
  });

  it('crear cancelado no emite ni avisa', () => {
    let emitio = false;
    gestion.crear().subscribe(() => (emitio = true));
    expect(emitio).toBeFalse();
    expect(notificador.exito).not.toHaveBeenCalled();
  });

  it('editar abre el modal con el pipeline (y el foco de la columna) y emite al cerrarlo, con «Listo» o con Esc', () => {
    let veces = 0;
    gestion.editar(RECEPCION).subscribe(() => veces++);
    expect(datos()).toEqual({ pipeline: RECEPCION, foco: undefined });
    gestion.editar(PIPELINE, { etapa: 'e-pago', borrar: true }).subscribe(() => veces++);
    expect(datos()).toEqual({ pipeline: PIPELINE, foco: { etapa: 'e-pago', borrar: true } });
    expect(autoFocus()).withContext('el modal lleva el foco a la etapa').toBeFalse();
    expect(veces).toBe(2);
  });

  it('mostrar un pipeline oculto manda `activo: true` sin pedir confirmación', () => {
    editarPipeline.and.returnValue(of({ ...RECEPCION, activo: true }));
    const resultados: ResultadoActivo[] = [];
    gestion.alternarActivo(RECEPCION).subscribe(r => resultados.push(r));
    expect(abrir).not.toHaveBeenCalled();
    expect(editarPipeline).toHaveBeenCalledOnceWith('p-2', { activo: true });
    expect(resultados.map(r => r.cambio)).toEqual([true]);
    expect(notificador.exito).toHaveBeenCalledOnceWith('«Recepción» vuelve a estar visible para el equipo.');
  });

  it('ocultar pide confirmación; cancelado no cambia nada; confirmado, manda `activo: false` (no se borra)', () => {
    editarPipeline.and.returnValue(of({ ...PIPELINE, activo: false }));
    alCerrar = false;
    gestion.alternarActivo(PIPELINE).subscribe();
    expect(abrir.calls.mostRecent().args[0]).toBe(ConfirmarDialogComponent);
    const confirmar = datos() as DatosConfirmar;
    expect([confirmar.titulo, confirmar.textoConfirmar]).toEqual(['Ocultar el pipeline', 'Ocultar']);
    expect(confirmar.mensaje).toContain('No se borra nada');
    expect(editarPipeline).not.toHaveBeenCalled();
    alCerrar = true;
    gestion.alternarActivo(PIPELINE).subscribe();
    expect(editarPipeline).toHaveBeenCalledOnceWith('p-1', { activo: false });
  });

  it('si lo usa el pipeline automático (409), devuelve el motivo para dejarlo a la vista', () => {
    const conflicto: ErrorApi = {
      codigo: 'conflicto',
      mensaje: 'Este pipeline lo usa el pipeline automático; no se puede desactivar.',
      detalles: [],
      solicitudId: null,
      estado: 409,
    };
    editarPipeline.and.returnValue(throwError(() => conflicto));
    alCerrar = true;
    const resultados: ResultadoActivo[] = [];
    gestion.alternarActivo(PIPELINE).subscribe(r => resultados.push(r));
    expect(resultados).toEqual([{ cambio: false, aviso: '«Contact center»: Este pipeline lo usa el pipeline automático; no se puede desactivar.' }]);
    expect(notificador.exito).not.toHaveBeenCalled();
  });

  it('eliminar abre la confirmación de ; eliminado, avisa a dónde pasaron sus personas', () => {
    alCerrar = {
      pipelineId: 'p-1',
      nombre: 'Contact center',
      etapas: 2,
      personasMovidas: 3,
      destino: { pipelineId: 'p-9', pipelineNombre: 'Ventas', etapaId: 'e-9', etapaNombre: 'Nuevos' },
    };
    let emitio = false;
    gestion.eliminar(PIPELINE).subscribe(() => (emitio = true));
    expect(abrir.calls.mostRecent().args[0]).toBe(EliminarPipelineDialogComponent);
    expect(datos()).toEqual({ pipeline: PIPELINE });
    expect(notificador.exito).toHaveBeenCalledOnceWith('Pipeline «Contact center» eliminado. Sus 3 personas pasaron a «Ventas › Nuevos».');
    expect(emitio).toBeTrue();
  });

  it('cancelar la eliminación no avisa ni emite', () => {
    let emitio = false;
    gestion.eliminar(RECEPCION).subscribe(() => (emitio = true));
    expect(abrir).toHaveBeenCalledTimes(1);
    expect(notificador.exito).not.toHaveBeenCalled();
    expect(emitio).toBeFalse();
  });

  it('los disparadores de una etapa abren su diálogo y emiten al cerrarlo (para recontarlos)', () => {
    let veces = 0;
    gestion.disparadores(PIPELINE, PIPELINE.etapas[1]).subscribe(() => veces++);
    expect(abrir.calls.mostRecent().args[0]).toBe(DisparadoresEtapaComponent);
    expect(datos()).toEqual({ pipeline: PIPELINE, etapa: PIPELINE.etapas[1] });
    expect(veces).toBe(1);
  });
});
