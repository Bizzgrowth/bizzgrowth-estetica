import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import type { AccionDisparadorVista, DisparadorVista, EjecucionDisparadorVista, EstadoDisparadoresVista, PipelineVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { elegirOpcion } from '../../../core/shared/components/selector/selector.testing';
import { MatDialog } from '@angular/material/dialog';
import { ConfirmarDialogComponent } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EditorReglaComponent } from '../editor-regla/editor-regla.component';
import { AutomatizacionesService } from '../automatizaciones.service';
import { DisparadoresComponent } from './disparadores.component';
import { DisparadoresService } from './disparadores.service';

/**
 * La lista de reglas «Cuando… entonces…». Datos de ejemplo, sin personas reales.
 *
 * Lo que se fija: sin `pipeline:administrar` (o de solo lectura) no se ve ni se pide nada; cada regla se lee en una
 * frase; «Nueva regla» y «Cambiar o probar» abren el editor (lo prueba su spec) y lo guardado entra en la lista; borrar
 * se confirma; «Probar con un texto» enseña lo que se cumpliría; el registro enseña la palabra, no el mensaje. Una regla
 * de fecha u hora dice cuándo es la próxima vez y qué hizo la última; activarla se confirma con a cuántas tocaría hoy.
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
    { id: 'e-int', nombre: 'Interesada', orden: 0, color: '#385897', provisional: true, resultado: null },
    { id: 'e-seg', nombre: 'Pendiente seguimiento diario', orden: 1, color: '#385897', provisional: true, resultado: null },
  ],
};

const APAGADO: EstadoDisparadoresVista = { encendidos: false, interruptor: 'CRM_DISPARADORES', lecturaChatwoot: true, maxIntentos: 3 };

function accionVista(o: Partial<AccionDisparadorVista>): AccionDisparadorVista {
  return { tipo: 'etiqueta', etapaId: null, etapaNombre: null, pipelineNombre: null, etiqueta: null, equipoId: null, equipoNombre: null, nota: null, url: null, campos: [], tieneSecreto: false, ...o };
}

const DISPARADOR: DisparadorVista = {
  id: 'd-1',
  nombre: 'Pregunta precio [EJEMPLO]',
  activo: true,
  condicion: 'mensaje',
  palabras: ['precio'],
  modoPalabras: 'alguna',
  lineas: [4],
  horas: null,
  temperatura: null,
  origen: null,
  etapaCondicionId: null,
  etapaCondicionNombre: null,
  pipelineCondicionNombre: null,
  salvoEtiqueta: null,
  unaVez: true,
  accion: 'etiqueta',
  etapaId: null,
  etapaNombre: null,
  pipelineNombre: null,
  etiqueta: 'pregunto-precio',
  equipoId: null,
  equipoNombre: null,
  nota: null,
  condiciones: [],
  combinar: 'y',
  acciones: [accionVista({ etiqueta: 'pregunto-precio' })],
  accionesSiNo: [],
  programada: null,
  ultimaCorrida: null,
  proximaCorrida: null,
  activoDesde: '2026-11-23T15:00:00.000Z',
  creadoEn: '2026-11-23T15:00:00.000Z',
};

/** «Cada lunes a las 8:00, a quien está en Pendiente seguimiento diario», pausada, con una corrida que dejó gente por fuera. */
const LUNES: DisparadorVista = {
  ...DISPARADOR,
  id: 'd-lunes',
  nombre: 'Llamar los lunes [EJEMPLO]',
  activo: false,
  condicion: 'recurrente',
  palabras: [],
  lineas: [],
  accion: 'tarea',
  etiqueta: null,
  condiciones: [{ tipo: 'etapa', etapaId: 'e-seg', etiqueta: null, temperatura: null, etapaNombre: 'Pendiente seguimiento diario', pipelineNombre: 'Contact center' }],
  acciones: [accionVista({ tipo: 'tarea', titulo: 'Llamar', dias: 0, responsable: 'asesora' })],
  programada: { fecha: null, hora: '08:00', frecuencia: 'semana', diaSemana: 1, diaMes: null, tope: 50 },
  ultimaCorrida: { en: '2026-11-23T13:00:00.000Z', cumplian: 62, tocadas: 50 },
  proximaCorrida: '2026-11-30T13:00:00.000Z',
};

const REGISTRO: EjecucionDisparadorVista[] = [
  {
    id: 'x-1',
    disparadorId: 'd-1',
    nombre: 'Pregunta precio [EJEMPLO]',
    condicion: 'mensaje',
    accion: 'etiqueta',
    detalle: 'palabra: precio',
    conversacionId: 501,
    estado: 'hecha',
    programadaPara: null,
    intentos: 1,
    maxIntentos: 3,
    ultimoError: null,
    rama: 'si',
    pasos: [{ orden: 1, tipo: 'etiqueta', estado: 'hecha', detalle: 'Se puso la etiqueta «pregunto-precio».' }],
    creadoEn: '2026-11-23T15:01:00.000Z',
    terminadoEn: '2026-11-23T15:01:30.000Z',
  },
];

type Metodo = keyof DisparadoresService;

describe('DisparadoresComponent (disparadores por mensaje o por condición)', () => {
  let fixture: ComponentFixture<DisparadoresComponent>;
  let servicio: Record<Metodo, jasmine.Spy>;
  let notificador: Record<'exito' | 'error' | 'aviso', jasmine.Spy>;
  let alcance: jasmine.Spy;

  async function montar(o: { puede?: boolean; soloLectura?: boolean; estado?: EstadoDisparadoresVista; lista?: DisparadorVista[] } = {}): Promise<void> {
    const metodos: Metodo[] = ['estado', 'opciones', 'listar', 'crear', 'editar', 'reemplazar', 'borrar', 'probar', 'registro'];
    servicio = Object.fromEntries(metodos.map(m => [m, jasmine.createSpy(m)])) as Record<Metodo, jasmine.Spy>;
    servicio.estado.and.returnValue(of(o.estado ?? APAGADO));
    servicio.listar.and.returnValue(of(o.lista ?? [DISPARADOR]));
    alcance = jasmine
      .createSpy('alcance')
      .and.returnValue(of({ cumplen: 62, leads: 62, clientes: 0, tope: 50, tocaria: 50, proxima: '2026-11-30T13:00:00.000Z', proximaTexto: 'lunes 30 de noviembre de 2026 a las 8:00', aviso: null }));
    servicio.opciones.and.returnValue(
      of({
        lineas: [
          { id: 4, nombre: 'Línea 304 [EJEMPLO]' },
          { id: 7, nombre: 'QR [EJEMPLO]' },
        ],
        equipos: [
          { id: 3, nombre: 'Asesoras [EJEMPLO]', asignaSolo: false },
          { id: 5, nombre: 'Rueda [EJEMPLO]', asignaSolo: true },
        ],
        aviso: null,
      }),
    );
    servicio.registro.and.returnValue(of(REGISTRO));
    notificador = { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') };
    alCerrar = undefined;
    abrir = jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(alCerrar) }));
    await TestBed.configureTestingModule({
      imports: [DisparadoresComponent],
      providers: [
        provideNoopAnimations(),
        { provide: DisparadoresService, useValue: servicio },
        { provide: NotificadorService, useValue: notificador },
        { provide: AutomatizacionesService, useValue: { alcance } },
        {
          provide: SesionService,
          useValue: {
            usuario: signal({ id: 'u-1' }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
            puede: (p: string) => (o.puede ?? true) && p === 'pipeline:administrar',
            soloLectura: () => o.soloLectura ?? false,
          },
        },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: abrir } })
      .compileComponents();
    fixture = TestBed.createComponent(DisparadoresComponent);
    fixture.componentRef.setInput('pipelines', [PIPELINE]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const texto = (selector: string) => (raiz().querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
  let abrir: jasmine.Spy;
  let alCerrar: unknown;
  const boton = (prueba: string) => raiz().querySelector<HTMLButtonElement>(`[data-prueba="${prueba}"]`)!;
  const pulsar = (prueba: string) => {
    boton(prueba).click();
    fixture.detectChanges();
  };

  it('sin pipeline:administrar, o de solo lectura, no se ve ni se pide nada (como en la API)', async () => {
    await montar({ puede: false });
    expect(raiz().querySelector('[data-prueba="disparadores"]')).toBeNull();
    expect(servicio.listar).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    await montar({ soloLectura: true });
    expect(raiz().querySelector('[data-prueba="disparadores"]')).toBeNull();
    expect(servicio.crear).not.toHaveBeenCalled();
  });

  it('cada regla se lee en una frase, sin nombres técnicos', async () => {
    await montar();
    expect(texto('[data-prueba="frase-regla"]')).toBe('Si llega un mensaje con «precio», entonces pone la etiqueta «pregunto-precio». Una vez por conversación.');
    expect(texto('[data-prueba="disparadores"]')).not.toContain('CRM_');
    expect(texto('[data-prueba="disparadores"]')).not.toContain('isparador');
  });

  it('«Nueva regla» abre el editor con las etapas, las líneas y los equipos; la regla guardada entra en la lista', async () => {
    await montar();
    alCerrar = { ...DISPARADOR, id: 'd-2', nombre: 'Nueva [EJEMPLO]' };
    pulsar('nueva-regla');
    const [componente, config] = abrir.calls.mostRecent().args as [unknown, { data: { pipelines: PipelineVista[]; lineas: unknown[]; equipos: unknown[]; regla: unknown } }];
    expect(componente).toBe(EditorReglaComponent);
    expect(config.data.pipelines).toEqual([PIPELINE]);
    expect(config.data.lineas.length).toBe(2);
    expect(config.data.equipos.length).toBe(2);
    expect(config.data.regla).toBeNull();
    expect(raiz().querySelectorAll('[data-prueba="disparador"]').length).toBe(2);
  });

  it('«Cambiar o probar» abre el editor con la regla; al guardar se cambia en la lista', async () => {
    await montar();
    alCerrar = { ...DISPARADOR, nombre: 'Cambiada [EJEMPLO]' };
    pulsar('editar');
    expect((abrir.calls.mostRecent().args[1] as { data: { regla: DisparadorVista } }).data.regla).toEqual(DISPARADOR);
    expect(raiz().querySelectorAll('[data-prueba="disparador"]').length).toBe(1);
    expect(texto('[data-prueba="disparador"]')).toContain('Cambiada [EJEMPLO]');
  });

  it('pausar pregunta antes (sin rojo; cancelado no pausa); confirmado, pausa', async () => {
    await montar();
    servicio.editar.and.returnValue(of({ ...DISPARADOR, activo: false }));
    alCerrar = false;
    pulsar('alternar');
    expect(abrir.calls.mostRecent().args[0]).toBe(ConfirmarDialogComponent);
    const datos = abrir.calls.mostRecent().args[1].data;
    expect(datos.destructivo).toBeFalsy();
    expect(datos.mensaje).toContain('se conservan');
    expect(servicio.editar).not.toHaveBeenCalled();
    alCerrar = true;
    pulsar('alternar');
    expect(servicio.editar).toHaveBeenCalledOnceWith('d-1', { activo: false });
  });

  it('una regla de fecha u hora: dice cuándo es la próxima vez y qué hizo la última; activarla se confirma con a cuántas tocaría hoy', async () => {
    await montar({ lista: [LUNES] });
    expect(texto('[data-prueba="frase-regla"]')).toBe(
      'Cada lunes a las 8:00, a quien está en «Pendiente seguimiento diario» (como mucho 50 personas cada vez), entonces crea la tarea «Llamar» para hoy, de su asesora. Una vez por persona cada vez que llega la hora.',
    );
    expect(texto('[data-prueba="corridas-regla"]')).toContain('el tope dejó 12 para la siguiente');
    servicio.editar.and.returnValue(of({ ...LUNES, activo: true }));
    alCerrar = false;
    pulsar('alternar');
    expect(alcance).toHaveBeenCalledOnceWith(jasmine.objectContaining({ condicion: 'recurrente', programada: LUNES.programada }));
    const datos = abrir.calls.mostRecent().args[1].data;
    expect(datos.titulo).toBe('Activar la regla');
    expect(datos.avisos[0]).toBe('Cada lunes a las 8:00 (la próxima: lunes 30 de noviembre de 2026 a las 8:00): hoy tocaría a 50 personas de 62 que cumplen.');
    expect(servicio.editar).not.toHaveBeenCalled();
    alCerrar = true;
    pulsar('alternar');
    expect(servicio.editar).toHaveBeenCalledOnceWith('d-lunes', { activo: true });
  });

  it('borrar pide confirmación; pausar no borra', async () => {
    await montar();
    servicio.borrar.and.returnValue(of({ borrado: true }));
    alCerrar = false;
    pulsar('borrar');
    expect(abrir.calls.mostRecent().args[0]).toBe(ConfirmarDialogComponent);
    expect(servicio.borrar).not.toHaveBeenCalled();
    alCerrar = true;
    pulsar('borrar');
    expect(servicio.borrar).toHaveBeenCalledOnceWith('d-1');
    expect(notificador.exito).toHaveBeenCalledWith('Regla «Pregunta precio [EJEMPLO]» borrada.');
  });

  it('probar con un texto: enseña lo que se cumpliría', async () => {
    await montar();
    servicio.probar.and.returnValue(of({ coinciden: [{ disparadorId: 'd-1', nombre: 'Pregunta precio [EJEMPLO]', activo: true, palabras: ['precio'], accion: 'etiqueta' }], probados: 1 }));
    const f = raiz().querySelector<HTMLFormElement>('[data-prueba="probar"]')!;
    f.querySelector<HTMLTextAreaElement>('textarea[name="texto"]')!.value = '¿Qué precio tiene?';
    elegirOpcion(f, 'app-selector[name="lineaId"]', '4');
    fixture.detectChanges();
    f.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(servicio.probar).toHaveBeenCalledOnceWith({ texto: '¿Qué precio tiene?', lineaId: 4 });
    expect(texto('[data-prueba="resultado-prueba"]')).toContain('Pregunta precio [EJEMPLO]');
  });

  it('el registro enseña la palabra que coincidió y el estado', async () => {
    await montar();
    const fila = texto('[data-prueba="fila-registro-disparadores"]');
    expect(fila).toContain('palabra: precio');
    expect(fila).toContain('Hecha');
    expect(fila).toContain('501');
  });
});
