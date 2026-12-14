import type { CdkDragDrop } from '@angular/cdk/drag-drop';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import type { AccionEtapaVista, EquipoVista, PipelineVista, TableroPipeline } from '@bizzgrowth-crm/contratos';
import type { ErrorApi } from '../../../core/shared/services/api.service';
import { EquiposPipelineService } from '../configuracion/equipos.service';
import { PipelineAsesorasService } from '../pipeline-asesoras.service';
import { elegirOpcion, opcionesDelSelector } from '../../../core/shared/components/selector/selector.testing';
import { DisparadoresService } from '../configuracion/disparadores.service';
import { ModalPipelineComponent, type FocoModalPipeline } from './modal-pipeline.component';

/**
 * Modal «Nuevo / Editar pipeline»: al crear, todo va
 * en una sola llamada con las etapas en el orden de la lista; al editar, cada
 * cambio se guarda al momento con su endpoint y el tipo de persona no se
 * edita. Borrar una etapa dice cuántos disparadores se borran
 * y muestra junto a la etapa el 409 del pipeline automático; renombrarla avisa
 * de lo que la busca por su nombre (plan: T3 y decisión 7).
 * Desde también elige quién lo ve y se abre desde una
 * columna del tablero en su etapa, en su borrado o en una etapa nueva.
 * Datos de ejemplo, sin personas reales.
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
    { id: 'e-ya', nombre: 'Ya compró', orden: 2, color: '#0f766e', provisional: false, resultado: null },
  ],
};

const TABLERO: TableroPipeline = {
  pipeline: PIPELINE,
  limitePorColumna: 1,
  columnas: [
    { etapa: PIPELINE.etapas[0], total: 2, personas: [] },
    { etapa: PIPELINE.etapas[1], total: 0, personas: [] },
    { etapa: PIPELINE.etapas[2], total: 0, personas: [] },
  ],
};

const EQUIPO: EquipoVista = { id: 'eq-1', nombre: 'Asesoras de la mañana', area: 'contact_center', activo: true, miembros: [] };
const MARKETING: EquipoVista = { id: 'eq-2', nombre: 'Marketing [EJEMPLO] con un nombre largo que no cabe en una línea', area: 'marketing', activo: true, miembros: [] };
const RECEPCION: EquipoVista = { id: 'eq-3', nombre: 'Recepción [EJEMPLO]', area: 'recepcion', activo: true, miembros: [] };

function accion(id: string, etapaId: string): AccionEtapaVista {
  return { id, pipelineId: 'p-1', etapaId, tipo: 'etiqueta_chatwoot', nombre: `Acción ${id}`, etiqueta: 'seguimiento', url: null, activa: true };
}

function errorApi(mensaje: string, campo: string, estado = 422): ErrorApi {
  return { codigo: 'validacion', mensaje, detalles: [{ campo, mensaje: 'Inválido.' }], solicitudId: null, estado };
}

describe('ModalPipelineComponent (crear y editar pipeline)', () => {
  let fixture: ComponentFixture<ModalPipelineComponent>;
  let servicio: Record<'crearPipeline' | 'editarPipeline' | 'crearEtapa' | 'editarEtapa' | 'ordenarEtapas' | 'borrarEtapa' | 'tablero', jasmine.Spy>;
  let equipos: Record<'acceso' | 'equipos' | 'acciones' | 'fijarAcceso', jasmine.Spy>;
  let cerrar: jasmine.Spy;

  async function montar(pipeline: PipelineVista | null, foco?: FocoModalPipeline): Promise<void> {
    servicio = {
      crearPipeline: jasmine.createSpy('crearPipeline'),
      editarPipeline: jasmine.createSpy('editarPipeline'),
      crearEtapa: jasmine.createSpy('crearEtapa'),
      editarEtapa: jasmine.createSpy('editarEtapa'),
      ordenarEtapas: jasmine.createSpy('ordenarEtapas'),
      borrarEtapa: jasmine.createSpy('borrarEtapa'),
      tablero: jasmine.createSpy('tablero').and.returnValue(of(TABLERO)),
    };
    equipos = {
      acceso: jasmine.createSpy('acceso').and.returnValue(of([{ pipelineId: 'p-1', equipos: ['eq-1'] }])),
      equipos: jasmine.createSpy('equipos').and.returnValue(of([EQUIPO, MARKETING, RECEPCION])),
      acciones: jasmine.createSpy('acciones').and.returnValue(of([])),
      fijarAcceso: jasmine.createSpy('fijarAcceso'),
    };
    cerrar = jasmine.createSpy('close');

    await TestBed.configureTestingModule({
      imports: [ModalPipelineComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: PipelineAsesorasService, useValue: servicio },
        { provide: EquiposPipelineService, useValue: equipos },
        { provide: DisparadoresService, useValue: { listar: () => of([]) } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: MAT_DIALOG_DATA, useValue: { pipeline, foco } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ModalPipelineComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const el = <T extends HTMLElement = HTMLElement>(selector: string, dentro: ParentNode = raiz()) => dentro.querySelector<T>(selector)!;
  const etapas = () => Array.from(raiz().querySelectorAll<HTMLElement>('[data-prueba="etapa"]'));
  const nombresEtapas = () => etapas().map(e => el<HTMLInputElement>('[data-prueba="nombre-etapa"]', e).value);
  const crear = () => el<HTMLButtonElement>('[data-prueba="crear"]');

  function escribir(input: HTMLInputElement, valor: string, confirmar = false): void {
    input.value = valor;
    input.dispatchEvent(new Event('input'));
    if (confirmar) input.dispatchEvent(new Event('change'));
    fixture.detectChanges();
  }

  function elegir(selector: HTMLElement, valor: string): void {
    elegirOpcion(selector, undefined, valor);
    fixture.detectChanges();
  }

  function pulsar(boton: HTMLElement): void {
    boton.click();
    fixture.detectChanges();
  }

  function enviar(formulario: HTMLFormElement): void {
    formulario.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    fixture.detectChanges();
  }

  function soltar(previousIndex: number, currentIndex: number): void {
    fixture.componentInstance.soltar({ previousIndex, currentIndex } as CdkDragDrop<unknown>);
    fixture.detectChanges();
  }

  /** Nombre del pipeline y una etapa por nombre (la primera fila ya está). */
  function llenar(nombre: string, nombresDeEtapas: string[]): void {
    escribir(el<HTMLInputElement>('[data-prueba="nombre"]'), nombre);
    nombresDeEtapas.forEach((etapa, i) => {
      if (i > 0) pulsar(el('[data-prueba="agregar-etapa"]'));
      escribir(el<HTMLInputElement>('[data-prueba="nombre-etapa"]', etapas()[i]), etapa);
    });
  }

  //**** Crear ****//

  describe('crear', () => {
    it('«Crear» está deshabilitado sin nombre o sin al menos una etapa con nombre', async () => {
      await montar(null);
      expect(raiz().querySelector('[mat-dialog-title]')?.textContent).toContain('Nuevo pipeline');
      expect(etapas().length).withContext('nace con una etapa vacía').toBe(1);
      expect(crear().disabled).withContext('sin nombre').toBeTrue();

      escribir(el<HTMLInputElement>('[data-prueba="nombre"]'), 'Contact center');
      expect(crear().disabled).withContext('la etapa sin nombre').toBeTrue();

      escribir(el<HTMLInputElement>('[data-prueba="nombre-etapa"]'), 'Nuevo');
      expect(crear().disabled).toBeFalse();

      pulsar(el('[data-prueba="quitar-etapa"]'));
      expect(etapas().length).toBe(0);
      expect(crear().disabled).withContext('sin etapas').toBeTrue();
      expect(el('[data-prueba="motivo"]').textContent).toContain('Agrega al menos una etapa');

      escribir(el<HTMLInputElement>('[data-prueba="nombre"]'), '   ');
      pulsar(el('[data-prueba="agregar-etapa"]'));
      escribir(el<HTMLInputElement>('[data-prueba="nombre-etapa"]'), 'Nuevo');
      expect(crear().disabled).withContext('nombre en blanco').toBeTrue();
    });

    it('crea con una sola llamada, con las etapas en el orden de la lista (flechas y arrastre)', async () => {
      await montar(null);
      llenar('Contact center', ['Nuevo', 'Asesoría', 'Pago']);
      escribir(el<HTMLInputElement>('[data-prueba="descripcion"]'), 'Etapas por confirmar');
      expect(nombresEtapas()).toEqual(['Nuevo', 'Asesoría', 'Pago']);

      // Alternativa de teclado: «Pago» sube un puesto.
      pulsar(el('[data-prueba="subir"]', etapas()[2]));
      expect(nombresEtapas()).toEqual(['Nuevo', 'Pago', 'Asesoría']);
      // Arrastre: «Nuevo» al final.
      soltar(0, 2);
      expect(nombresEtapas()).toEqual(['Pago', 'Asesoría', 'Nuevo']);

      el<HTMLInputElement>('[data-prueba="provisional"]', etapas()[0]).click();
      // «Nuevo» (ahora la tercera) cierra el lead como venta perdida.
      elegir(el('app-selector[data-prueba="resultado-etapa"]', etapas()[2]), 'perdido');
      fixture.detectChanges();

      const creado: PipelineVista = { ...PIPELINE, id: 'p-nuevo' };
      servicio.crearPipeline.and.returnValue(of(creado));
      pulsar(crear());

      expect(servicio.crearPipeline).toHaveBeenCalledTimes(1);
      const entrada = servicio.crearPipeline.calls.mostRecent().args[0] as Record<string, unknown> & { etapas: { nombre: string; provisional: boolean }[] };
      expect(entrada).toEqual(
        jasmine.objectContaining({ nombre: 'Contact center', descripcion: 'Etapas por confirmar', equipo: 'contact_center', tipoPersona: 'lead' }),
      );
      expect(entrada.etapas.map(e => e.nombre)).toEqual(['Pago', 'Asesoría', 'Nuevo']);
      expect(entrada.etapas.map(e => e.provisional)).toEqual([true, false, false]);
      expect(entrada.etapas.map(e => (e as { resultado?: unknown }).resultado)).toEqual([null, null, 'perdido']);
      expect(servicio.editarPipeline).not.toHaveBeenCalled();
      expect(servicio.crearEtapa).not.toHaveBeenCalled();
      expect(cerrar).toHaveBeenCalledOnceWith(creado);
    });

    it('un 422 de una etapa se muestra junto a esa etapa y no cierra el modal', async () => {
      await montar(null);
      llenar('Contact center', ['Nuevo', 'nuevo']);
      servicio.crearPipeline.and.returnValue(
        throwError(() => errorApi('La etapa «nuevo» está repetida (etapas 1 y 2).', 'etapas[1].nombre')),
      );
      pulsar(crear());

      expect(cerrar).not.toHaveBeenCalled();
      expect(etapas()[0].querySelector('[data-prueba="error-etapa"]')).toBeNull();
      expect(el('[data-prueba="error-etapa"]', etapas()[1]).textContent).toContain('está repetida (etapas 1 y 2)');
      expect(raiz().querySelector('[data-prueba="error-general"]')).toBeNull();

      // Al corregirla, su error se va.
      escribir(el<HTMLInputElement>('[data-prueba="nombre-etapa"]', etapas()[1]), 'Asesoría');
      expect(raiz().querySelector('[data-prueba="error-etapa"]')).toBeNull();
    });

    it('un error que no es de una etapa va arriba del formulario; el nombre repetido (409), bajo el nombre', async () => {
      await montar(null);
      llenar('Contact center', ['Nuevo']);
      servicio.crearPipeline.and.returnValue(throwError(() => errorApi('Elige el equipo.', 'equipo')));
      pulsar(crear());
      expect(el('[data-prueba="error-general"]').textContent).toContain('Elige el equipo.');

      servicio.crearPipeline.and.returnValue(throwError(() => errorApi('Ya hay un pipeline con ese nombre.', 'nombre', 409)));
      pulsar(crear());
      expect(el('[data-prueba="error-nombre"]').textContent).toContain('Ya hay un pipeline con ese nombre.');
    });

    it('contact center con clientes avisa y no deja crear; marketing admite los dos', async () => {
      await montar(null);
      llenar('Contact center', ['Nuevo']);
      expect(raiz().querySelector('[data-prueba="aviso-rn303"]')).toBeNull();

      elegir(el('app-selector[data-prueba="tipo"]'), 'cliente');
      const aviso = el('[data-prueba="aviso-rn303"]').textContent ?? '';
      expect(aviso).toContain('Contact center trabaja leads: no va con un pipeline de clientes.');
      expect(aviso).withContext('sin códigos internos en pantalla').not.toMatch(/\b(RN|P|D)-\d+|CRM_/);
      expect(crear().disabled).toBeTrue();

      elegir(el('app-selector[data-prueba="equipo"]'), 'marketing');
      expect(raiz().querySelector('[data-prueba="aviso-rn303"]')).toBeNull();
      expect(crear().disabled).toBeFalse();
    });

    it('dice que, al crearlo, lo ve todo el que lee el pipeline y que los equipos se eligen al editarlo', async () => {
      await montar(null);
      expect(el('[data-prueba="lo-ven"]').textContent).toContain('lo ve todo el que puede leer el pipeline');
      expect(el('[data-prueba="lo-ven"]').textContent).toContain('«Editar pipeline»');
      expect(raiz().querySelector('[data-prueba="equipo-acceso"]')).toBeNull();
      expect(equipos.acceso).not.toHaveBeenCalled();
      expect(equipos.acciones).not.toHaveBeenCalled();
    });
  });

  //**** Editar ****//

  describe('editar', () => {
    it('el tipo de persona se ve pero no se edita; los equipos que no lo trabajan no se pueden elegir', async () => {
      await montar(PIPELINE);
      expect(raiz().querySelector('[mat-dialog-title]')?.textContent).toContain('Editar pipeline');
      const tipo = el<HTMLInputElement>('#mp-tipo');
      expect(tipo.tagName).toBe('INPUT');
      expect(tipo.readOnly).toBeTrue();
      expect(tipo.value).toBe('Leads');
      expect(raiz().querySelector('app-selector[data-prueba="tipo"]')).toBeNull();

      const opciones = opcionesDelSelector(el('app-selector[data-prueba="equipo"]'));
      expect(opciones.filter(o => o.deshabilitada).map(o => o.valor)).toEqual(['recepcion', 'aplicaciones']);
      expect(raiz().querySelector('[data-prueba="crear"]')).toBeNull();
    });

    it('quién lo ve: solo ofrece los equipos que trabajan leads, marca los que lo ven y enlaza a la vista «Equipos»', async () => {
      await montar(PIPELINE);
      const casillas = Array.from(raiz().querySelectorAll<HTMLInputElement>('[data-prueba="equipo-acceso"]'));
      expect(casillas.map(c => c.value)).withContext('recepción trabaja clientes').toEqual(['eq-1', 'eq-2']);
      expect(casillas.map(c => c.checked)).toEqual([true, false]);
      expect(el('[data-prueba="lo-ven-resumen"]').textContent).toContain('Lo ven solo las personas de los equipos marcados');
      expect(el('[data-prueba="enlace-equipos"]').getAttribute('href')).toBe('/panel/pipeline-asesoras?vista=equipos');
    });

    it('«Guardar quién lo ve» manda la lista completa; sin ninguno, lo ve todo el que lee el pipeline', async () => {
      await montar(PIPELINE);
      equipos.fijarAcceso.and.returnValue(of({ pipelineId: 'p-1', equipos: [] }));
      el<HTMLInputElement>('[data-prueba="equipo-acceso"][value="eq-1"]').checked = false;
      enviar(el<HTMLFormElement>('form[data-prueba="lo-ven"]'));
      expect(equipos.fijarAcceso).toHaveBeenCalledOnceWith('p-1', []);
      expect(el('[data-prueba="lo-ven-resumen"]').textContent).toContain('Sin equipos marcados, lo ve todo el que puede leer el pipeline.');
      expect(el('[data-prueba="estado"]').textContent).toContain('Lo ve todo el que puede leer el pipeline.');
    });

    it('si no se puede guardar quién lo ve, lo dice junto a los equipos', async () => {
      await montar(PIPELINE);
      equipos.fijarAcceso.and.returnValue(throwError(() => errorApi('Ese equipo no trabaja leads.', 'equipos')));
      enviar(el<HTMLFormElement>('form[data-prueba="lo-ven"]'));
      expect(el('[data-prueba="error-acceso"]').textContent).toContain('Ese equipo no trabaja leads.');
    });

    it('desde la columna de una etapa del tablero: abre con esa etapa resaltada y su nombre enfocado', async () => {
      await montar(PIPELINE, { etapa: 'e-pago' });
      await fixture.whenStable();
      expect(etapas().map(e => e.classList.contains('mp-etapa--resaltada'))).toEqual([false, true, false]);
      expect(document.activeElement?.id).toBe('mp-etapa-e-pago');
    });

    it('desde «Borrar etapa» del tablero: abre con la confirmación de esa etapa (y su destino si tiene personas)', async () => {
      await montar(PIPELINE, { etapa: 'e-val', borrar: true });
      expect(raiz().querySelectorAll('[data-prueba="confirmar-borrar"]').length).toBe(1);
      expect(el('[data-prueba="confirmar-borrar"]', etapas()[0])).not.toBeNull();
      expect(el('[data-prueba="destino"]', etapas()[0])).not.toBeNull();
      expect(equipos.acciones).toHaveBeenCalledWith('p-1');
    });

    it('desde «Agregar etapa» del tablero: abre con la fila de la etapa nueva', async () => {
      await montar(PIPELINE, 'agregar');
      expect(raiz().querySelector('[data-prueba="nueva-etapa"]')).not.toBeNull();
    });

    it('a 360 px, los equipos de «Quién lo ve» con nombre largo no se salen del modal', async () => {
      await montar(PIPELINE);
      raiz().style.display = 'block';
      raiz().style.width = '360px';
      fixture.detectChanges();
      const caja = el('form[data-prueba="lo-ven"]');
      expect(caja.scrollWidth).toBeLessThanOrEqual(caja.clientWidth);
      for (const casilla of Array.from(caja.querySelectorAll<HTMLElement>('.mp-ven__casilla'))) {
        expect(casilla.getBoundingClientRect().right).toBeLessThanOrEqual(caja.getBoundingClientRect().right + 0.5);
      }
    });

    it('cada cambio se guarda al momento: nombre del pipeline, nombre, color y «provisional» de una etapa', async () => {
      await montar(PIPELINE);
      servicio.editarPipeline.and.returnValue(of({ ...PIPELINE, nombre: 'Contact center 2' }));
      servicio.editarEtapa.and.returnValue(of(PIPELINE));

      escribir(el<HTMLInputElement>('[data-prueba="nombre"]'), 'Contact center 2', true);
      expect(servicio.editarPipeline).toHaveBeenCalledOnceWith('p-1', { nombre: 'Contact center 2' });

      const primera = etapas()[0];
      escribir(el<HTMLInputElement>('[data-prueba="nombre-etapa"]', primera), 'Asesoría inicial', true);
      expect(servicio.editarEtapa).toHaveBeenCalledWith('e-val', { nombre: 'Asesoría inicial' });

      const color = el<HTMLInputElement>('[data-prueba="color-etapa"]', primera);
      color.value = '#123456';
      color.dispatchEvent(new Event('change'));
      expect(servicio.editarEtapa).toHaveBeenCalledWith('e-val', { color: '#123456' });

      el<HTMLInputElement>('[data-prueba="provisional"]', primera).click();
      expect(servicio.editarEtapa).toHaveBeenCalledWith('e-val', { provisional: false });

      // si la etapa cierra el lead; «Sigue en curso» lo vuelve a null.
      const resultado = el('app-selector[data-prueba="resultado-etapa"]', etapas()[2]);
      expect(opcionesDelSelector(resultado).map(o => o.texto)).toEqual(['Sigue en curso', 'Cierra: venta lograda', 'Cierra: venta perdida']);
      elegir(resultado, 'ganado');
      expect(servicio.editarEtapa).toHaveBeenCalledWith('e-ya', { resultado: 'ganado' });
      fixture.detectChanges();
      expect(el('[data-prueba="estado"]').textContent).toContain('Cambios guardados.');
    });

    it('un error al renombrar una etapa se muestra junto a esa etapa', async () => {
      await montar(PIPELINE);
      servicio.editarEtapa.and.returnValue(throwError(() => errorApi('Ya hay una etapa con ese nombre en este pipeline.', 'nombre', 409)));
      escribir(el<HTMLInputElement>('[data-prueba="nombre-etapa"]', etapas()[2]), 'Asesoría', true);
      expect(el('[data-prueba="error-etapa"]', etapas()[2]).textContent).toContain('Ya hay una etapa con ese nombre');
    });

    it('reordenar (arrastre o flechas) llama a orden-etapas con todos los ids', async () => {
      await montar(PIPELINE);
      const [val, pago, ya] = PIPELINE.etapas;
      servicio.ordenarEtapas.and.callFake((_id: string, ids: string[]) =>
        of({ ...PIPELINE, etapas: ids.map(id => PIPELINE.etapas.find(e => e.id === id)!) }),
      );

      soltar(0, 2);
      expect(servicio.ordenarEtapas).toHaveBeenCalledOnceWith('p-1', [pago.id, ya.id, val.id]);
      expect(etapas().map(e => e.dataset.etapa)).toEqual(['e-pago', 'e-ya', 'e-val']);

      pulsar(el('[data-prueba="bajar"]', etapas()[0]));
      expect(servicio.ordenarEtapas.calls.mostRecent().args).toEqual(['p-1', ['e-ya', 'e-pago', 'e-val']]);
    });

    it('si el backend rechaza el orden, vuelve el de antes y se dice', async () => {
      await montar(PIPELINE);
      servicio.ordenarEtapas.and.returnValue(throwError(() => errorApi('Envía el orden de las etapas.', 'etapas')));
      soltar(0, 1);
      expect(etapas().map(e => e.dataset.etapa)).toEqual(['e-val', 'e-pago', 'e-ya']);
      expect(el('[data-prueba="error-general"]').textContent).toContain('Envía el orden de las etapas.');
    });

    it('borrar una etapa con personas exige elegir a dónde pasan; con destino, lo manda', async () => {
      await montar(PIPELINE);
      expect(servicio.tablero).toHaveBeenCalledWith('p-1', 1);
      servicio.borrarEtapa.and.returnValue(of({ ...PIPELINE, etapas: PIPELINE.etapas.slice(1) }));

      pulsar(el('[data-prueba="quitar-etapa"]', etapas()[0]));
      const formulario = el<HTMLFormElement>('[data-prueba="confirmar-borrar"]');
      expect(formulario.textContent).toContain('tiene 2 personas');
      const destino = el('app-selector[data-prueba="destino"]', formulario);
      expect(opcionesDelSelector(destino).map(o => o.valor)).toEqual(['', 'e-pago', 'e-ya']);

      enviar(formulario);
      expect(servicio.borrarEtapa).not.toHaveBeenCalled();
      expect(el('[data-prueba="error-etapa"]', etapas()[0]).textContent).toContain('elige a qué etapa pasan');

      elegirOpcion(destino, undefined, 'e-ya');
      fixture.detectChanges();
      enviar(formulario);
      expect(servicio.borrarEtapa).toHaveBeenCalledOnceWith('e-val', 'e-ya');
      expect(etapas().length).toBe(2);
    });

    it('una etapa sin personas se borra sin pedir destino', async () => {
      await montar(PIPELINE);
      servicio.borrarEtapa.and.returnValue(of({ ...PIPELINE, etapas: PIPELINE.etapas.slice(0, 2) }));
      pulsar(el('[data-prueba="quitar-etapa"]', etapas()[2]));
      const formulario = el<HTMLFormElement>('[data-prueba="confirmar-borrar"]');
      expect(formulario.querySelector('[data-prueba="destino"]')).toBeNull();
      enviar(formulario);
      expect(servicio.borrarEtapa).toHaveBeenCalledOnceWith('e-ya', null);
    });

    it('al confirmar el borrado dice cuántos disparadores se borran con ella', async () => {
      await montar(PIPELINE);
      expect(equipos.acciones).withContext('solo se piden al ir a borrar').not.toHaveBeenCalled();
      equipos.acciones.and.returnValue(of([accion('a-1', 'e-val'), accion('a-2', 'e-val'), accion('a-3', 'e-pago')]));

      pulsar(el('[data-prueba="quitar-etapa"]', etapas()[0]));
      expect(equipos.acciones).toHaveBeenCalledOnceWith('p-1');
      expect(el('[data-prueba="aviso-acciones"]', etapas()[0]).textContent).toContain('Con ella se borran sus 2 acciones al llegar.');
      pulsar(el('button[type="button"]', el('[data-prueba="confirmar-borrar"]')));

      pulsar(el('[data-prueba="quitar-etapa"]', etapas()[1]));
      expect(el('[data-prueba="aviso-acciones"]', etapas()[1]).textContent).toContain('Con ella se borra su acción al llegar.');
      pulsar(el('button[type="button"]', el('[data-prueba="confirmar-borrar"]')));

      pulsar(el('[data-prueba="quitar-etapa"]', etapas()[2]));
      expect(etapas()[2].querySelector('[data-prueba="aviso-acciones"]')).withContext('sin acciones, no se dice nada').toBeNull();
    });

    it('si no se pueden ver las acciones, la confirmación avisa de que se borrarían igual', async () => {
      await montar(PIPELINE);
      equipos.acciones.and.returnValue(throwError(() => errorApi('No tienes permiso para esta acción.', 'permiso', 403)));
      pulsar(el('[data-prueba="quitar-etapa"]', etapas()[2]));
      expect(el('[data-prueba="aviso-acciones"]').textContent).toContain('si tiene, se borran con ella');
    });

    it('una etapa que usa el pipeline automático (409): cierra la confirmación y deja el motivo junto a la etapa', async () => {
      await montar(PIPELINE);
      const mensaje = 'Esta etapa la usa el pipeline automático. Puedes cambiarle el nombre, pero no borrarla.';
      servicio.borrarEtapa.and.returnValue(throwError(() => errorApi(mensaje, 'etapa', 409)));

      pulsar(el('[data-prueba="quitar-etapa"]', etapas()[1]));
      enviar(el<HTMLFormElement>('[data-prueba="confirmar-borrar"]'));

      expect(servicio.borrarEtapa).toHaveBeenCalledOnceWith('e-pago', null);
      expect(raiz().querySelector('[data-prueba="confirmar-borrar"]')).toBeNull();
      expect(el('[data-prueba="error-etapa"]', etapas()[1]).textContent).toContain(mensaje);
      expect(etapas().length).withContext('la etapa sigue').toBe(3);
      expect(raiz().querySelector('[data-prueba="error-general"]')).toBeNull();
    });

    it('renombrar una etapa se guarda y avisa de lo que la busca por su nombre; cambiarle el color, no', async () => {
      await montar(PIPELINE);
      servicio.editarEtapa.and.returnValue(of(PIPELINE));

      const color = el<HTMLInputElement>('[data-prueba="color-etapa"]', etapas()[0]);
      color.value = '#123456';
      color.dispatchEvent(new Event('change'));
      fixture.detectChanges();
      expect(raiz().querySelector('[data-prueba="aviso-renombrar"]')).toBeNull();

      escribir(el<HTMLInputElement>('[data-prueba="nombre-etapa"]', etapas()[0]), 'Asesoría inicial', true);
      expect(servicio.editarEtapa).toHaveBeenCalledWith('e-val', { nombre: 'Asesoría inicial' });
      const aviso = el('[data-prueba="aviso-renombrar"]', etapas()[0]).textContent ?? '';
      expect(aviso).toContain('Nombre guardado.');
      expect(aviso).toContain('campañas');
      expect(aviso).toContain('Embudo de la IA de WhatsApp');
      expect(aviso).withContext('sin códigos internos en pantalla').not.toMatch(/\b(RN|P|D|T)-\d+|CRM_|demo/i);
      expect(etapas()[1].querySelector('[data-prueba="aviso-renombrar"]')).toBeNull();
    });

    it('«Agrega una etapa» la crea al final con su endpoint', async () => {
      await montar(PIPELINE);
      servicio.crearEtapa.and.returnValue(
        of({ ...PIPELINE, etapas: [...PIPELINE.etapas, { id: 'e-nueva', nombre: 'Perdido', orden: 3, color: '#64748b', provisional: false, resultado: null }] }),
      );
      pulsar(el('[data-prueba="agregar-etapa"]'));
      const formulario = el<HTMLFormElement>('[data-prueba="nueva-etapa"]');
      el<HTMLInputElement>('input[name="nombre"]', formulario).value = 'Perdido';
      el<HTMLInputElement>('input[name="color"]', formulario).value = '#64748b';
      elegirOpcion(formulario, 'app-selector[name="resultado"]', 'perdido');
      fixture.detectChanges();
      enviar(formulario);

      expect(servicio.crearEtapa).toHaveBeenCalledOnceWith('p-1', { nombre: 'Perdido', color: '#64748b', provisional: false, resultado: 'perdido' });
      expect(etapas().length).toBe(4);
      expect(raiz().querySelector('[data-prueba="nueva-etapa"]')).toBeNull();
    });

    it('«Listo» cierra con el pipeline como quedó', async () => {
      await montar(PIPELINE);
      pulsar(el('[data-prueba="listo"]'));
      expect(cerrar).toHaveBeenCalledOnceWith(PIPELINE);
    });
  });
});
