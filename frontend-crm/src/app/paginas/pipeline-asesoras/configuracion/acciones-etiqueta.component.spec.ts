import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import type { AccionEtiquetaPendienteVista, EstadoAccionesEtiquetaVista, PipelineVista, ReglaEtiquetaVista } from '@bizzgrowth-crm/contratos';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { elegirOpcion, opcionesDelSelector } from '../../../core/shared/components/selector/selector.testing';
import { AccionesEtiquetaComponent } from './acciones-etiqueta.component';
import { AccionesEtiquetaService } from './acciones-etiqueta.service';

/**
 * Acciones al añadirse una etiqueta en Chatwoot. Datos de
 * ejemplo, sin personas reales.
 *
 * Lo que se fija: la pantalla dice si están apagadas y cuál de los dos
 * interruptores falta, y lo que le falta al receptor (secreto, bandejas); las
 * etapas destino son solo de pipelines activos; crear una regla manda lo que
 * dice el formulario (mover a una etapa o webhook); un rechazo del backend se
 * dice; las reglas se desactivan; el registro enseña estado, cadena e intentos.
 */

const ACTIVO: PipelineVista = {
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

const DESACTIVADO: PipelineVista = {
  id: 'p-2',
  nombre: 'Viejo [EJEMPLO]',
  descripcion: null,
  equipo: 'marketing',
  tipoPersona: 'lead',
  activo: false,
  orden: 1,
  etapas: [{ id: 'e-vieja', nombre: 'Vieja [EJEMPLO]', orden: 0, color: '#64748b', provisional: true, resultado: null }],
};

const APAGADO: EstadoAccionesEtiquetaVista = {
  encendidas: false,
  interruptor: 'CRM_ACCIONES_ETIQUETA',
  ejecutorEncendido: false,
  interruptorEjecutor: 'CRM_PIPELINE_ACCIONES',
  secretoConfigurado: false,
  cuentaChatwoot: null,
  bandejas: [],
  profundidadMax: 3,
  maxIntentos: 5,
  ruta: '/api/webhooks/chatwoot-etiquetas',
  ultimoEvento: null,
};

const REGLA: ReglaEtiquetaVista = {
  id: 'r-1',
  etiqueta: 'agendar-asesoria',
  tipo: 'mover_etapa',
  nombre: 'A asesoría [EJEMPLO]',
  pipelineId: 'p-1',
  pipelineNombre: 'Contact center',
  etapaId: 'e-val',
  etapaNombre: 'Asesoría',
  url: null,
  activa: true,
};

const REGISTRO: AccionEtiquetaPendienteVista[] = [
  {
    id: 'x-1',
    reglaId: 'r-1',
    tipo: 'mover_etapa',
    nombre: 'A asesoría [EJEMPLO]',
    etiqueta: 'agendar-asesoria',
    destino: 'Contact center · Asesoría',
    conversacionId: 501,
    profundidad: 2,
    persona: null,
    estado: 'omitida',
    intentos: 1,
    maxIntentos: 5,
    ultimoError: 'La persona está en un pipeline de otro equipo: la regla no la mueve.',
    creadoEn: '2026-10-23T15:00:00.000Z',
    proximoIntentoEn: null,
    terminadoEn: '2026-10-23T15:00:30.000Z',
  },
];

type Metodo = keyof AccionesEtiquetaService;

/** La caché de datos va por usuario y cuenta: sin sesión no pide el registro. */
const SESION = { provide: SesionService, useValue: { usuario: signal({ id: 'u-1' }), cuentaActiva: signal(null), cuentaId: () => null } };

describe('AccionesEtiquetaComponent (por etiqueta)', () => {
  let fixture: ComponentFixture<AccionesEtiquetaComponent>;
  let servicio: Record<Metodo, jasmine.Spy>;
  let notificador: Record<'exito' | 'error' | 'aviso', jasmine.Spy>;
  /** La confirmación compartida: responde `respuesta`. */
  let respuesta: boolean;
  let confirmaciones: jasmine.Spy;

  async function montar(estado: EstadoAccionesEtiquetaVista = APAGADO): Promise<void> {
    const metodos: Metodo[] = ['estado', 'reglas', 'crearRegla', 'editarRegla', 'borrarRegla', 'registro'];
    servicio = Object.fromEntries(metodos.map(m => [m, jasmine.createSpy(m)])) as Record<Metodo, jasmine.Spy>;
    servicio.estado.and.returnValue(of(estado));
    servicio.reglas.and.returnValue(of([REGLA]));
    servicio.registro.and.returnValue(of(REGISTRO));
    notificador = { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') };
    respuesta = false;
    confirmaciones = jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(respuesta) }));

    await TestBed.configureTestingModule({
      imports: [AccionesEtiquetaComponent],
      providers: [
        provideNoopAnimations(),
        { provide: AccionesEtiquetaService, useValue: servicio },
        { provide: NotificadorService, useValue: notificador },
        SESION,
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: confirmaciones } })
      .compileComponents();
    fixture = TestBed.createComponent(AccionesEtiquetaComponent);
    fixture.componentRef.setInput('pipelines', [ACTIVO, DESACTIVADO]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;

  function enviar(formulario: HTMLFormElement): void {
    formulario.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    fixture.detectChanges();
  }

  it('apagadas por defecto: lo dice sin nombres técnicos y avisa que falta la conexión con Chatwoot', async () => {
    await montar();
    const aviso = raiz().querySelector('[data-prueba="estado-etiquetas"]')!.textContent.replace(/\s+/g, ' ');
    expect(aviso).toContain('apagadas');
    expect(aviso).toContain('no se ejecuta nada');
    expect(aviso).toContain('enciende arriba «Acciones por etiqueta» y «Acciones al llegar a una etapa»');
    expect(aviso).not.toMatch(/escr[ií]benos/i);
    expect(aviso).not.toContain('CRM_');
    const receptor = raiz().querySelector('[data-prueba="receptor"]')!.textContent.replace(/\s+/g, ' ');
    expect(receptor).toContain('Chatwoot todavía no le avisa al CRM cuando se pone una etiqueta.');
    expect(receptor).not.toMatch(/nosotros|av[ií]sanos|escr[ií]benos/i);
    expect(receptor).not.toContain('soporte');
    expect(receptor).not.toContain('/api/');
  });

  it('con el receptor encendido pero el ejecutor apagado, sigue apagada; con la conexión lista no hay aviso de conexión', async () => {
    await montar({ ...APAGADO, encendidas: true, secretoConfigurado: true, bandejas: [4], cuentaChatwoot: 1 });
    const aviso = raiz().querySelector('[data-prueba="estado-etiquetas"]')!.textContent.replace(/\s+/g, ' ');
    expect(aviso).toContain('apagadas');
    expect(aviso).toContain('enciende arriba «Acciones al llegar a una etapa».');
    expect(aviso).not.toContain('CRM_');
    expect(raiz().querySelector('[data-prueba="receptor"]')).toBeNull();
  });

  it('con los dos encendidos lo dice', async () => {
    await montar({ ...APAGADO, encendidas: true, ejecutorEncendido: true, secretoConfigurado: true, bandejas: [4] });
    const aviso = raiz().querySelector('[data-prueba="estado-etiquetas"]')!.textContent;
    expect(aviso).toContain('encendidas');
    expect(aviso).not.toContain('intentos');
  });

  it('las etapas destino son solo de pipelines activos; crear «mover» manda etiqueta, nombre y etapa', async () => {
    await montar();
    const formulario = raiz().querySelector<HTMLFormElement>('[data-prueba="nueva-regla"]')!;
    const opciones = opcionesDelSelector(formulario, 'app-selector[name="valor"]').map(o => o.valor);
    expect(opciones).toEqual(['', 'e-val', 'e-pago']);
    servicio.crearRegla.and.returnValue(of({ ...REGLA, id: 'r-2', nombre: 'A pago' }));
    formulario.querySelector<HTMLInputElement>('input[name="etiqueta"]')!.value = 'pendiente-pago';
    formulario.querySelector<HTMLInputElement>('input[name="nombre"]')!.value = 'A pago';
    elegirOpcion(formulario, 'app-selector[name="valor"]', 'e-pago');
    fixture.detectChanges();
    enviar(formulario);
    expect(servicio.crearRegla).toHaveBeenCalledOnceWith({ etiqueta: 'pendiente-pago', tipo: 'mover_etapa', nombre: 'A pago', etapaId: 'e-pago' });
    expect(raiz().querySelectorAll('[data-prueba="regla"]').length).toBe(2);
  });

  it('crear un webhook manda la URL; si el backend la rechaza (http, IP privada) se dice; sin campos, avisa y no llama', async () => {
    await montar();
    const formulario = raiz().querySelector<HTMLFormElement>('[data-prueba="nueva-regla"]')!;
    enviar(formulario);
    expect(notificador.aviso).toHaveBeenCalled();
    expect(servicio.crearRegla).not.toHaveBeenCalled();
    elegirOpcion(formulario, 'app-selector[name="tipo"]', 'webhook');
    fixture.detectChanges();
    formulario.querySelector<HTMLInputElement>('input[name="etiqueta"]')!.value = 'caliente';
    formulario.querySelector<HTMLInputElement>('input[name="nombre"]')!.value = 'Avisar';
    formulario.querySelector<HTMLInputElement>('input[name="valor"]')!.value = 'http://10.0.0.5/x';
    const rechazo = { codigo: 'validacion', mensaje: 'URL del webhook no permitida.', detalles: [], solicitudId: null, estado: 422 };
    servicio.crearRegla.and.returnValue(throwError(() => rechazo));
    enviar(formulario);
    expect(servicio.crearRegla).toHaveBeenCalledOnceWith({ etiqueta: 'caliente', tipo: 'webhook', nombre: 'Avisar', url: 'http://10.0.0.5/x' });
    expect(notificador.error).toHaveBeenCalledWith(rechazo);
  });

  it('las reglas se ven; desactivar y borrar preguntan antes (cancelado no cambia nada); borrar va en rojo y la quita', async () => {
    await montar();
    const regla = raiz().querySelector<HTMLElement>('[data-prueba="regla"][data-regla="r-1"]')!;
    expect(regla.textContent).toContain('agendar-asesoria');
    expect(regla.textContent).toContain('Contact center · Asesoría');
    servicio.editarRegla.and.returnValue(of({ ...REGLA, activa: false }));
    regla.querySelector<HTMLButtonElement>('button')!.click();
    fixture.detectChanges();
    expect(confirmaciones.calls.mostRecent().args[1].data.mensaje).toContain('La regla se conserva');
    expect(servicio.editarRegla).not.toHaveBeenCalled();
    respuesta = true;
    regla.querySelector<HTMLButtonElement>('button')!.click();
    fixture.detectChanges();
    expect(servicio.editarRegla).toHaveBeenCalledOnceWith('r-1', { activa: false });
    expect(raiz().querySelector('[data-regla="r-1"]')?.classList).toContain('eq-accion--inactiva');

    respuesta = false;
    servicio.borrarRegla.and.returnValue(of({ borrada: true }));
    raiz().querySelector<HTMLButtonElement>('[data-regla="r-1"] .eq-boton--peligro')!.click();
    fixture.detectChanges();
    const datos = confirmaciones.calls.mostRecent().args[1].data;
    expect(datos.destructivo).toBeTrue();
    expect(datos.mensaje).toContain('no se puede recuperar');
    expect(datos.mensaje).toContain('se conservan');
    expect(servicio.borrarRegla).not.toHaveBeenCalled();
    respuesta = true;
    raiz().querySelector<HTMLButtonElement>('[data-regla="r-1"] .eq-boton--peligro')!.click();
    fixture.detectChanges();
    expect(servicio.borrarRegla).toHaveBeenCalledOnceWith('r-1');
    expect(raiz().querySelector('[data-prueba="sin-reglas"]')).not.toBeNull();
  });

  it('el registro enseña el estado, la cadena, los intentos y el último error; filtra por estado', async () => {
    await montar();
    const fila = raiz().querySelector<HTMLElement>('[data-prueba="fila-registro-etiquetas"]')!;
    expect(fila.dataset.estado).toBe('omitida');
    expect(fila.textContent).toContain('Omitida');
    expect(fila.textContent).toContain('1/5');
    expect(fila.textContent).toContain('otro equipo');
    expect(fila.textContent).toContain('501');
    elegirOpcion(raiz(), 'app-selector[data-prueba="filtro-registro-etiquetas"]', 'fallida');
    // El filtro cambia la clave del recurso: se pide al pintar.
    fixture.detectChanges();
    expect(servicio.registro).toHaveBeenCalledWith('fallida');
  });

  it('sin botón «Recargar»: el registro se vuelve a pedir solo al invalidar `equipos`', async () => {
    await montar();
    const botones = Array.from(raiz().querySelectorAll('button')).map(b => b.textContent?.trim());
    expect(botones).not.toContain('Recargar');
    expect(servicio.registro).toHaveBeenCalledTimes(1);
    TestBed.inject(AlmacenDatos).invalidar('equipos');
    expect(servicio.registro).toHaveBeenCalledTimes(2);
  });

  it('si el registro no se puede leer, lo dice con «Reintentar»', async () => {
    await montar();
    servicio.registro.and.returnValue(throwError(() => ({ mensaje: 'Sin conexión con la cola.', estado: 500, codigo: 'error', detalles: [] })));
    elegirOpcion(raiz(), 'app-selector[data-prueba="filtro-registro-etiquetas"]', 'pendiente');
    fixture.detectChanges();
    const aviso = raiz().querySelector('[data-prueba="registro-etiquetas-fallo"]');
    expect(aviso?.textContent).toContain('Reintentar');
    servicio.registro.and.returnValue(of(REGISTRO));
    aviso!.querySelector<HTMLButtonElement>('button')!.click();
    fixture.detectChanges();
    expect(raiz().querySelector('[data-prueba="registro-etiquetas-fallo"]')).toBeNull();
  });

  it('si no se puede cargar, lo dice y deja reintentar', async () => {
    await TestBed.configureTestingModule({
      imports: [AccionesEtiquetaComponent],
      providers: [
        provideNoopAnimations(),
        {
          provide: AccionesEtiquetaService,
          useValue: { estado: () => throwError(() => ({ mensaje: 'Sin permiso.', estado: 403, codigo: 'prohibido', detalles: [] })), reglas: () => of([]), registro: () => of([]) },
        },
        { provide: NotificadorService, useValue: { exito: () => undefined, error: () => undefined, aviso: () => undefined } },
        SESION,
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AccionesEtiquetaComponent);
    fixture.detectChanges();
    expect(raiz().querySelector('[data-prueba="fallo-etiquetas"]')?.textContent).toContain('Reintentar');
  });
});
