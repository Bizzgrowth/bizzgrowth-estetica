import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import type { AccionEtapaVista, EstadoAccionesPipelineVista, PipelineVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { EquiposPipelineService } from '../configuracion/equipos.service';
import { elegirOpcion } from '../../../core/shared/components/selector/selector.testing';
import { DisparadoresEtapaComponent } from './disparadores-etapa.component';

/**
 * «Disparadores» de una etapa, desde el menú de su
 * columna. Era «Acciones al entrar en una etapa» de la página aparte; las
 * mismas reglas: crear de los tipos que existen (etiqueta de Chatwoot,
 * webhook https, «Enviar a Meta»), renombrar, activar o desactivar y borrar
 * (ahora con confirmación). Datos de ejemplo.
 */

const PIPELINE: PipelineVista = {
  id: 'p-leads',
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

const ACCION: AccionEtapaVista = {
  id: 'a-1',
  pipelineId: 'p-leads',
  etapaId: 'e-val',
  tipo: 'etiqueta_chatwoot',
  nombre: 'Etiquetar asesoría',
  etiqueta: 'asesoria',
  url: null,
  activa: true,
};
/** De otra etapa: no se ve en esta. */
const OTRA: AccionEtapaVista = { ...ACCION, id: 'a-2', etapaId: 'e-pago', nombre: 'Otra etapa' };

type Metodo = 'estadoAcciones' | 'acciones' | 'crearAccion' | 'editarAccion' | 'borrarAccion';

describe('DisparadoresEtapaComponent («Disparadores» de una etapa)', () => {
  let fixture: ComponentFixture<DisparadoresEtapaComponent>;
  let servicio: Record<Metodo, jasmine.Spy>;
  let notificador: Record<'exito' | 'error' | 'aviso', jasmine.Spy>;
  let cerrar: jasmine.Spy;
  /** La confirmación compartida: responde lo que diga `respuesta` y guarda lo que se le pidió. */
  let respuesta: boolean;
  let confirmaciones: jasmine.Spy;

  async function montar(estado: EstadoAccionesPipelineVista = { encendidas: false, interruptor: 'CRM_PIPELINE_ACCIONES', maxIntentos: 5 }): Promise<void> {
    const metodos: Metodo[] = ['estadoAcciones', 'acciones', 'crearAccion', 'editarAccion', 'borrarAccion'];
    servicio = Object.fromEntries(metodos.map(m => [m, jasmine.createSpy(m)])) as Record<Metodo, jasmine.Spy>;
    servicio.estadoAcciones.and.returnValue(of(estado));
    servicio.acciones.and.returnValue(of([ACCION, OTRA]));
    notificador = { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') };
    cerrar = jasmine.createSpy('close');
    respuesta = false;
    confirmaciones = jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(respuesta) }));

    await TestBed.configureTestingModule({
      imports: [DisparadoresEtapaComponent],
      providers: [
        provideNoopAnimations(),
        { provide: EquiposPipelineService, useValue: servicio },
        { provide: NotificadorService, useValue: notificador },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: MAT_DIALOG_DATA, useValue: { pipeline: PIPELINE, etapa: PIPELINE.etapas[0] } },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: confirmaciones } })
      .compileComponents();
    fixture = TestBed.createComponent(DisparadoresEtapaComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const el = <T extends HTMLElement = HTMLElement>(selector: string) => raiz().querySelector<T>(selector)!;

  function enviar(formulario: HTMLFormElement): void {
    formulario.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    fixture.detectChanges();
  }

  function pulsar(boton: HTMLElement): void {
    boton.click();
    fixture.detectChanges();
  }

  function elegirTipo(tipo: string): HTMLFormElement {
    const formulario = el<HTMLFormElement>('[data-prueba="nueva-accion"]');
    elegirOpcion(formulario, 'app-selector[name="tipo"]', tipo);
    fixture.detectChanges();
    return formulario;
  }

  it('dice de qué pipeline y etapa son, y solo enseña los de esa etapa', async () => {
    await montar();
    expect(el('[data-prueba="etapa"]').textContent).toContain('Contact center › Asesoría');
    expect(servicio.acciones).toHaveBeenCalledOnceWith('p-leads');
    const acciones = Array.from(raiz().querySelectorAll<HTMLElement>('[data-prueba="accion"]'));
    expect(acciones.map(a => a.dataset.accion)).toEqual(['a-1']);
    expect(acciones[0].textContent).toContain('Etiquetar asesoría');
    expect(acciones[0].querySelector('code')?.textContent).toBe('asesoria');
  });

  it('dice si están apagados (se configuran pero no se ejecutan), sin nombres técnicos; y encendidos', async () => {
    await montar();
    expect(el('[data-prueba="estado-acciones"]').textContent).toContain('apagadas');
    expect(el('[data-prueba="estado-acciones"]').textContent).not.toContain('CRM_');
    TestBed.resetTestingModule();
    await montar({ encendidas: true, interruptor: 'CRM_PIPELINE_ACCIONES', maxIntentos: 5 });
    expect(el('[data-prueba="estado-acciones"]').textContent).toContain('encendidas');
  });

  it('añadir un webhook manda tipo, nombre y URL a la etapa; si el backend lo rechaza (http, IP privada) se dice', async () => {
    await montar();
    const formulario = elegirTipo('webhook');
    formulario.querySelector<HTMLInputElement>('input[name="nombre"]')!.value = 'Avisar';
    const valor = formulario.querySelector<HTMLInputElement>('input[name="valor"]')!;
    expect(valor.type).toBe('url');
    valor.value = 'http://10.0.0.5/x';
    const rechazo = { codigo: 'validacion', mensaje: 'URL del webhook no permitida.', detalles: [], solicitudId: null, estado: 422 };
    servicio.crearAccion.and.returnValue(throwError(() => rechazo));
    enviar(formulario);
    expect(servicio.crearAccion).toHaveBeenCalledOnceWith('e-val', { tipo: 'webhook', nombre: 'Avisar', url: 'http://10.0.0.5/x' });
    expect(notificador.error).toHaveBeenCalledWith(rechazo);
  });

  it('añadir una etiqueta de Chatwoot manda tipo, nombre y etiqueta, y aparece en la lista', async () => {
    await montar();
    const formulario = el<HTMLFormElement>('[data-prueba="nueva-accion"]');
    formulario.querySelector<HTMLInputElement>('input[name="nombre"]')!.value = 'Marcar pago';
    formulario.querySelector<HTMLInputElement>('input[name="valor"]')!.value = 'pendiente-pago';
    servicio.crearAccion.and.returnValue(of({ ...ACCION, id: 'a-3', nombre: 'Marcar pago', etiqueta: 'pendiente-pago' }));
    enviar(formulario);
    expect(servicio.crearAccion).toHaveBeenCalledOnceWith('e-val', { tipo: 'etiqueta_chatwoot', nombre: 'Marcar pago', etiqueta: 'pendiente-pago' });
    expect(raiz().querySelector('[data-accion="a-3"]')?.textContent).toContain('Marcar pago');
  });

  it('«Enviar a Meta (agendó asesoría)» no pide etiqueta ni URL, explica qué hace y manda solo tipo y nombre', async () => {
    await montar();
    const formulario = elegirTipo('meta_pagina');
    expect(formulario.querySelector('input[name="valor"]')).toBeNull();
    expect(formulario.querySelector('[data-prueba="ayuda-meta-pagina"]')?.textContent).toContain('agendó asesoría');
    formulario.querySelector<HTMLInputElement>('input[name="nombre"]')!.value = 'Avisar a Meta';
    servicio.crearAccion.and.returnValue(of({ ...ACCION, id: 'a-meta', tipo: 'meta_pagina', nombre: 'Avisar a Meta', etiqueta: null, url: null }));
    enviar(formulario);
    expect(servicio.crearAccion).toHaveBeenCalledOnceWith('e-val', { tipo: 'meta_pagina', nombre: 'Avisar a Meta' });
    const fila = el('[data-accion="a-meta"]');
    expect(fila.textContent).toContain('Enviar a Meta (agendó asesoría)');
    expect(fila.querySelector('code')).toBeNull();
  });

  it('«Marcar como cliente» no pide etiqueta ni URL, avisa que sale del pipeline y manda solo tipo y nombre', async () => {
    await montar();
    const formulario = elegirTipo('marcar_cliente');
    expect(formulario.querySelector('input[name="valor"]')).toBeNull();
    const ayuda = formulario.querySelector('[data-prueba="ayuda-marcar-cliente"]')?.textContent ?? '';
    expect(ayuda).toContain('Clientes');
    expect(ayuda).toContain('sale de este pipeline');
    formulario.querySelector<HTMLInputElement>('input[name="nombre"]')!.value = 'Ya vino a asesoría';
    servicio.crearAccion.and.returnValue(of({ ...ACCION, id: 'a-pac', tipo: 'marcar_cliente', nombre: 'Ya vino a asesoría', etiqueta: null, url: null }));
    enviar(formulario);
    expect(servicio.crearAccion).toHaveBeenCalledOnceWith('e-val', { tipo: 'marcar_cliente', nombre: 'Ya vino a asesoría' });
    const fila = el('[data-accion="a-pac"]');
    expect(fila.textContent).toContain('Marcar como cliente');
    expect(fila.querySelector('code')).toBeNull();
  });

  it('sin nombre no manda nada y lo pide', async () => {
    await montar();
    enviar(el<HTMLFormElement>('[data-prueba="nueva-accion"]'));
    expect(servicio.crearAccion).not.toHaveBeenCalled();
    expect(notificador.aviso).toHaveBeenCalledWith('Escribe el nombre y la etiqueta.');
  });

  it('el nombre se edita en su fila (sin ventanas del navegador)', async () => {
    await montar();
    const prompt = spyOn(window, 'prompt');
    pulsar(el('[data-accion="a-1"] [data-prueba="renombrar-accion"]'));
    const form = el<HTMLFormElement>('[data-accion="a-1"] [data-prueba="form-renombrar"]');
    form.querySelector<HTMLInputElement>('input[name="nombre"]')!.value = '  Etiquetar a valorar  ';
    servicio.editarAccion.and.returnValue(of({ ...ACCION, nombre: 'Etiquetar a valorar' }));
    enviar(form);
    expect(prompt).not.toHaveBeenCalled();
    expect(servicio.editarAccion).toHaveBeenCalledOnceWith('a-1', { nombre: 'Etiquetar a valorar' });
    expect(raiz().querySelector('[data-accion="a-1"] [data-prueba="form-renombrar"]')).toBeNull();
    expect(el('[data-accion="a-1"]').textContent).toContain('Etiquetar a valorar');
  });

  it('desactivar pregunta antes (cancelado no cambia nada); activar va directo', async () => {
    await montar();
    pulsar(el('[data-accion="a-1"] [data-prueba="alternar-accion"]'));
    expect(confirmaciones).toHaveBeenCalledTimes(1);
    expect(confirmaciones.calls.mostRecent().args[1].data.mensaje).toContain('La acción se conserva');
    expect(confirmaciones.calls.mostRecent().args[1].data.destructivo).toBeFalsy();
    expect(servicio.editarAccion).not.toHaveBeenCalled();

    respuesta = true;
    servicio.editarAccion.and.returnValue(of({ ...ACCION, activa: false }));
    pulsar(el('[data-accion="a-1"] [data-prueba="alternar-accion"]'));
    expect(servicio.editarAccion).toHaveBeenCalledOnceWith('a-1', { activa: false });
    expect(el('[data-accion="a-1"]').classList).toContain('eq-accion--inactiva');
    expect(el('[data-accion="a-1"] [data-prueba="alternar-accion"]').textContent?.trim()).toBe('Activar');
  });

  it('borrar pide la confirmación compartida en rojo, con qué se pierde y qué se conserva; cancelado no borra; confirmado, lo quita', async () => {
    await montar();
    pulsar(el('[data-accion="a-1"] [data-prueba="borrar-accion"]'));
    const datos = confirmaciones.calls.mostRecent().args[1].data;
    expect(datos.destructivo).toBeTrue();
    expect(datos.detalle).toBe(ACCION.nombre);
    expect(datos.mensaje).toContain('no se puede recuperar');
    expect(datos.mensaje).toContain('se queda como está');
    expect(datos.mensaje).toContain('desactívala');
    expect(servicio.borrarAccion).not.toHaveBeenCalled();
    expect(raiz().querySelector('[data-accion="a-1"]')).not.toBeNull();

    respuesta = true;
    servicio.borrarAccion.and.returnValue(of({ borrada: true }));
    pulsar(el('[data-accion="a-1"] [data-prueba="borrar-accion"]'));
    expect(servicio.borrarAccion).toHaveBeenCalledOnceWith('a-1');
    expect(raiz().querySelector('[data-accion="a-1"]')).toBeNull();
    expect(el('[data-prueba="sin-acciones"]').textContent).toContain('no pasa nada. Agrega una acción abajo.');
  });

  it('si no se pueden leer, lo dice y deja reintentar', async () => {
    await montar();
    servicio.acciones.and.returnValue(throwError(() => ({ codigo: 'error', mensaje: 'Falló la red.', detalles: [], solicitudId: null, estado: 500 })));
    fixture.componentInstance.cargar();
    fixture.detectChanges();
    expect(el('[data-prueba="fallo"]').textContent).toContain('Falló la red.');
  });

  it('«Listo» cierra el diálogo', async () => {
    await montar();
    pulsar(el('[data-prueba="listo"]'));
    expect(cerrar).toHaveBeenCalled();
  });

  // Error visto en producción: «Enviar a Meta (agendó asesoría)» quedaba partido letra por
  // letra en una columna y la tarjeta medía ~1000 px de alto, porque los botones le quitaban todo el ancho.
  for (const ancho of [360, 390, 768, 1280, 1440]) {
    it(`a ${ancho} px un disparador de nombre largo se lee en una o dos líneas y los botones no le quitan el ancho`, async () => {
      await montar();
      servicio.crearAccion.and.returnValue(of({ ...ACCION, id: 'a-meta', tipo: 'meta_pagina', nombre: 'Enviar a Meta (agendó asesoría)', etiqueta: null, url: null }));
      const formulario = elegirTipo('meta_pagina');
      formulario.querySelector<HTMLInputElement>('input[name="nombre"]')!.value = 'x';
      enviar(formulario);
      // El diálogo mide 40rem como mucho y 96vw en el celular: el ancho útil, sin el relleno de Material.
      raiz().style.display = 'block';
      raiz().style.width = `${Math.min(ancho * 0.96, 640) - 48}px`;
      fixture.detectChanges();
      const fila = el('[data-accion="a-meta"]');
      const nombre = fila.querySelector<HTMLElement>('.eq-accion__nombre')!;
      const lineas = nombre.getBoundingClientRect().height / parseFloat(getComputedStyle(nombre).lineHeight || '20');
      expect(nombre.getBoundingClientRect().width).withContext('ancho del nombre').toBeGreaterThan(150);
      expect(lineas).withContext('líneas del nombre').toBeLessThanOrEqual(2.2);
      expect(fila.getBoundingClientRect().height).withContext('alto de la tarjeta').toBeLessThan(140);
      for (const boton of Array.from(fila.querySelectorAll<HTMLElement>('button'))) {
        expect(boton.getBoundingClientRect().right).toBeLessThanOrEqual(fila.getBoundingClientRect().right + 0.5);
      }
    });
  }

  it('a 360 px nada se sale del diálogo: ni la URL larga ni los botones', async () => {
    await montar();
    servicio.crearAccion.and.returnValue(
      of({ ...ACCION, id: 'a-url', tipo: 'webhook', etiqueta: null, nombre: 'Un nombre de disparador bastante largo para probar el corte', url: 'https://hooks.ejemplo.invalid/una/ruta/muy/larga/que/no/cabe/en/el/celular' }),
    );
    const formulario = elegirTipo('webhook');
    formulario.querySelector<HTMLInputElement>('input[name="nombre"]')!.value = 'x';
    formulario.querySelector<HTMLInputElement>('input[name="valor"]')!.value = 'https://x.invalid';
    enviar(formulario);
    raiz().style.display = 'block';
    raiz().style.width = '360px';
    fixture.detectChanges();
    const lista = el('[data-prueba="acciones"]');
    expect(lista.scrollWidth).toBeLessThanOrEqual(lista.clientWidth);
    for (const fila of Array.from(lista.querySelectorAll<HTMLElement>('[data-prueba="accion"]'))) {
      expect(fila.scrollWidth).withContext(fila.dataset.accion ?? '').toBeLessThanOrEqual(fila.clientWidth);
    }
  });
});
