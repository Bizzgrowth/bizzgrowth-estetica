import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import { RECETAS_AUTOMATIZACION, armarReceta, type CampanasParaReglasVista, type DisparadorVista, type EntradaDisparador, type PipelineVista } from '@bizzgrowth-crm/contratos';
import { ConfirmarDialogComponent } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { elegirOpcion, opcionesDelSelector } from '../../../core/shared/components/selector/selector.testing';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { AutomatizacionesService } from '../automatizaciones.service';
import { DisparadoresService } from '../configuracion/disparadores.service';
import { PipelineAsesorasService } from '../pipeline-asesoras.service';
import { FormularioMensajeAutomaticoComponent } from '../../panel/campanas/formulario-mensaje-automatico.component';
import { EditorReglaComponent, type DatosEditorRegla } from './editor-regla.component';

/**
 * El editor de reglas en lenguaje natural. Datos de ejemplo, sin personas reales.
 *
 * Lo que se fija: una receta llega ya llena y la frase de vista previa la dice entera; cambiar el «cuándo» cambia la
 * frase y lo que se manda (un plazo en días va en horas; «en una etapa» no lleva líneas); con las palabras de un mensaje
 * no se ofrece avisar a otro sistema y los equipos que asignan solos no se ofrecen; lo que falta se dice antes de
 * guardar; cambiar una regla usa `reemplazar`; «Probar con una persona» manda la regla sin guardarla y enseña el resumen.
 * Las reglas de fecha u hora piden «a quién», enseñan a cuántas personas tocaría hoy y piden confirmación al encender;
 * asignar, crear una tarea y cambiar un dato se dicen en la frase y van a la API con lo suyo.
 */

const PIPELINE: PipelineVista = {
  id: 'p-1',
  nombre: 'Asesorías [EJEMPLO]',
  descripcion: null,
  equipo: 'contact_center',
  tipoPersona: 'lead',
  activo: true,
  orden: 0,
  etapas: [
    { id: '11111111-1111-4111-8111-111111111111', nombre: 'Agendada', orden: 0, color: '#385897', provisional: false, resultado: null },
    { id: '22222222-2222-4222-8222-222222222222', nombre: 'Seguimiento', orden: 1, color: '#d97706', provisional: false, resultado: null },
  ],
};
const [AGENDADA, SEGUIMIENTO] = PIPELINE.etapas;

describe('EditorReglaComponent (editor de reglas)', () => {
  let fixture: ComponentFixture<EditorReglaComponent>;
  let disparadores: Record<'crear' | 'reemplazar' | 'opciones', jasmine.Spy>;
  let automatizaciones: Record<'simular' | 'campanas' | 'alcance', jasmine.Spy>;
  let cerrar: jasmine.Spy;
  let abrir: jasmine.Spy;
  let confirma: boolean;

  const CAMPANAS: CampanasParaReglasVista = {
    envioActivo: true,
    motivo: null,
    puedeEnviar: true,
    puedeCrear: true,
    campanas: [
      {
        id: '33333333-3333-4333-8333-333333333333',
        nombre: 'Recordatorio de asesoría [EJEMPLO]',
        plantilla: 'recordatorio_asesoria',
        cuerpo: 'Hola {{1}}, te esperamos.',
        disponible: true,
        estadoMeta: 'Aprobada por Meta',
        falta: null,
      },
      {
        id: '44444444-4444-4444-8444-444444444444',
        nombre: 'Invitación a volver [EJEMPLO]',
        plantilla: 'invitacion_volver',
        cuerpo: 'Hola {{1}}, vuelve pronto.',
        disponible: false,
        estadoMeta: 'Esperando a Meta',
        falta: 'Esperando a Meta.',
      },
    ],
  };

  async function montar(datos: Partial<DatosEditorRegla> = {}, campanas: CampanasParaReglasVista = CAMPANAS): Promise<void> {
    disparadores = { crear: jasmine.createSpy('crear'), reemplazar: jasmine.createSpy('reemplazar'), opciones: jasmine.createSpy('opciones') };
    disparadores.crear.and.callFake((e: EntradaDisparador) => of({ id: 'd-1', nombre: e.nombre, activo: true } as DisparadorVista));
    disparadores.reemplazar.and.callFake((_id: string, e: EntradaDisparador) => of({ id: 'd-1', nombre: e.nombre, activo: true } as DisparadorVista));
    automatizaciones = {
      simular: jasmine.createSpy('simular'),
      campanas: jasmine.createSpy('campanas').and.returnValue(of(campanas)),
      alcance: jasmine
        .createSpy('alcance')
        .and.returnValue(of({ cumplen: 62, leads: 60, clientes: 2, tope: 50, tocaria: 50, proxima: '2026-11-30T13:00:00.000Z', proximaTexto: 'lunes 30 de noviembre de 2026 a las 8:00', aviso: null })),
    };
    confirma = true;
    abrir = jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(confirma) }));
    automatizaciones.simular.and.returnValue(
      of({ persona: { nombre: 'Ana [EJEMPLO]', donde: 'Asesorías › Agendada' }, pasos: [{ estado: 'si', texto: 'Cuándo: Lleva 4 días en «Agendada».' }], resumen: 'Con Ana [EJEMPLO], la regla mueve a «Seguimiento».' }),
    );
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [EditorReglaComponent],
      providers: [
        provideNoopAnimations(),
        { provide: DisparadoresService, useValue: disparadores },
        { provide: AutomatizacionesService, useValue: automatizaciones },
        {
          provide: PipelineAsesorasService,
          useValue: {
            columna: () =>
              of({ etapaId: AGENDADA!.id, total: 1, desde: 0, personas: [{ tipo: 'lead', id: 'l-1', nombre: 'Ana [EJEMPLO]', temperatura: null, desde: '', diasEnEtapa: 4, rutaCrm: '' }] }),
          },
        },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            pipelines: [PIPELINE],
            lineas: [{ id: 4, nombre: 'Línea 304 [EJEMPLO]' }, { id: 7, nombre: 'QR [EJEMPLO]' }],
            equipos: [
              { id: 3, nombre: 'Asesoras [EJEMPLO]', asignaSolo: false },
              { id: 5, nombre: 'Rueda [EJEMPLO]', asignaSolo: true },
            ],
            personas: [
              { id: '66666666-6666-4666-8666-666666666666', nombre: 'Laura [EJEMPLO]', enChatwoot: true },
              { id: '77777777-7777-4777-8777-777777777777', nombre: 'Marta [EJEMPLO]', enChatwoot: false },
            ],
            equiposCrm: [{ id: '88888888-8888-4888-8888-888888888888', nombre: 'Contact center [EJEMPLO]', personas: 4 }],
            ...datos,
          } satisfies DatosEditorRegla,
        },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: abrir } })
      .compileComponents();
    fixture = TestBed.createComponent(EditorReglaComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const texto = (prueba: string) => (raiz().querySelector(`[data-prueba="${prueba}"]`)?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const pulsar = (prueba: string) => {
    raiz().querySelector<HTMLButtonElement>(`[data-prueba="${prueba}"]`)!.click();
    fixture.detectChanges();
  };
  const elegir = (prueba: string, valor: string) => {
    elegirOpcion(raiz(), `app-selector[data-prueba="${prueba}"]`, valor);
    fixture.detectChanges();
  };
  const escribir = (prueba: string, valor: string) => {
    const campo = raiz().querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-prueba="${prueba}"]`)!;
    campo.value = valor;
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };

  it('una receta llega llena: la frase la dice entera y guardar manda la regla tal cual', async () => {
    const receta = RECETAS_AUTOMATIZACION.find(r => r.id === 'seguimiento-sin-respuesta')!;
    const armada = armarReceta(receta, { destino: SEGUIMIENTO!.id })!;
    await montar({ borrador: armada.tipo === 'disparador' ? armada.entrada : null });
    expect(texto('frase')).toContain('Si el cliente lleva 3 días sin responder, entonces mueve a «Seguimiento», pone la etiqueta «seguimiento» y deja una nota interna.');
    expect(texto('frase')).toContain('no le escribe al cliente');
    pulsar('guardar');
    const enviada = disparadores.crear.calls.mostRecent().args[0] as EntradaDisparador;
    expect(enviada.condicion).toBe('sin_respuesta');
    expect(enviada.horas).toBe(72);
    expect(enviada.acciones?.map(a => a.tipo)).toEqual(['mover_etapa', 'etiqueta', 'nota']);
    expect(cerrar).toHaveBeenCalled();
  });

  it('«lleva un tiempo en una etapa»: el plazo en días va en horas, sin líneas; lo que falta se dice antes de guardar', async () => {
    await montar();
    escribir('nombre', 'Dos días en Agendada [EJEMPLO]');
    elegir('cuando', 'en_etapa');
    pulsar('guardar');
    expect(texto('error')).toBe('Elige la etapa en «Cuándo».');
    expect(disparadores.crear).not.toHaveBeenCalled();
    elegir('etapa-cuando', AGENDADA!.id);
    escribir('plazo', '2');
    elegir('etapa-destino', SEGUIMIENTO!.id);
    expect(texto('frase')).toContain('Si lleva 2 días en Agendada, entonces mueve a «Seguimiento».');
    pulsar('guardar');
    const enviada = disparadores.crear.calls.mostRecent().args[0] as EntradaDisparador;
    expect(enviada).toEqual(jasmine.objectContaining({ condicion: 'en_etapa', etapaCondicionId: AGENDADA!.id, horas: 48, lineas: [] }));
  });

  it('con las palabras de un mensaje no se ofrece avisar a otro sistema; los equipos que asignan solos no se ofrecen', async () => {
    await montar();
    elegir('cuando', 'mensaje');
    const tipos = opcionesDelSelector(raiz(), 'app-selector[data-prueba="tipo-accion"]').map(o => o.valor);
    expect(tipos).not.toContain('webhook');
    elegir('tipo-accion', 'equipo');
    const equipos = Array.from(raiz().querySelectorAll('app-opcion')).map(o => o.textContent?.trim());
    expect(equipos).toContain('Asesoras [EJEMPLO]');
    expect(equipos).not.toContain('Rueda [EJEMPLO]');
  });

  it('cambiar una regla usa «reemplazar» con su id', async () => {
    const regla = {
      id: 'd-9', nombre: 'Precio [EJEMPLO]', activo: true, condicion: 'mensaje', palabras: ['precio'], modoPalabras: 'alguna', lineas: [], horas: null, temperatura: null, origen: null,
      etapaCondicionId: null, etapaCondicionNombre: null, pipelineCondicionNombre: null, salvoEtiqueta: null, unaVez: true, accion: 'etiqueta', etapaId: null, etapaNombre: null,
      pipelineNombre: null, etiqueta: 'pregunto-precio', equipoId: null, equipoNombre: null, nota: null, condiciones: [], combinar: 'y',
      acciones: [{ tipo: 'etiqueta', etapaId: null, etapaNombre: null, pipelineNombre: null, etiqueta: 'pregunto-precio', equipoId: null, equipoNombre: null, nota: null, url: null, campos: [], tieneSecreto: false }],
      accionesSiNo: [], programada: null, ultimaCorrida: null, proximaCorrida: null, activoDesde: '', creadoEn: '',
    } satisfies DisparadorVista;
    await montar({ regla });
    expect(texto('frase')).toContain('Si llega un mensaje con «precio», entonces pone la etiqueta «pregunto-precio».');
    pulsar('guardar');
    expect(disparadores.reemplazar).toHaveBeenCalledOnceWith('d-9', jasmine.objectContaining({ condicion: 'mensaje', palabras: ['precio'] }));
    expect(disparadores.crear).not.toHaveBeenCalled();
  });

  it('«Probar con una persona» manda la regla sin guardarla y enseña lo que haría', async () => {
    const receta = RECETAS_AUTOMATIZACION.find(r => r.id === 'reactivar')!;
    const armada = armarReceta(receta, { etapa: AGENDADA!.id, destino: SEGUIMIENTO!.id })!;
    await montar({ borrador: armada.tipo === 'disparador' ? armada.entrada : null, etapaSugerida: AGENDADA!.id });
    pulsar('probar');
    expect(automatizaciones.simular).toHaveBeenCalledOnceWith(jasmine.objectContaining({ condicion: 'en_etapa', horas: 720 }), { tipo: 'lead', id: 'l-1' });
    expect(texto('resultado-prueba')).toContain('Con Ana [EJEMPLO], la regla mueve a «Seguimiento».');
    expect(disparadores.crear).not.toHaveBeenCalled();
  });

  it('el WhatsApp viene apagado; al agregarlo dice a quién y cuándo llega, y guardarlo pide confirmación en rojo', async () => {
    const receta = RECETAS_AUTOMATIZACION.find(r => r.id === 'seguimiento-sin-respuesta')!;
    const armada = armarReceta(receta, { destino: SEGUIMIENTO!.id })!;
    await montar({ borrador: armada.tipo === 'disparador' ? armada.entrada : null });
    expect(raiz().querySelector('[data-prueba="campana"]')).withContext('apagado por defecto').toBeNull();
    pulsar('agregar-whatsapp');
    expect(texto('aviso-whatsapp')).toContain('solo si autorizó recibir mensajes y dentro del horario de envío');
    pulsar('guardar');
    expect(texto('error')).toBe('Elige el mensaje automático que le llega.');
    // Solo se eligen los mensajes automáticos listos; el que espera a Meta se enseña con lo que le falta.
    expect(opcionesDelSelector(raiz(), 'app-selector[data-prueba="campana"]').map(o => o.valor)).toEqual(['', CAMPANAS.campanas[0]!.id]);
    expect(texto('mensajes-en-espera')).toContain('Invitación a volver [EJEMPLO]: Esperando a Meta.');
    elegir('campana', CAMPANAS.campanas[0]!.id);
    expect(texto('cuerpo-campana')).toContain('te esperamos');
    expect(texto('frase')).toContain('le manda el WhatsApp «Recordatorio de asesoría [EJEMPLO]»');
    confirma = false;
    pulsar('guardar');
    const [componente, config] = abrir.calls.mostRecent().args as [unknown, { data: { destructivo: boolean; mensaje: string; avisos: string[] } }];
    expect(componente).toBe(ConfirmarDialogComponent);
    expect(config.data.destructivo).toBeTrue();
    expect(config.data.avisos.join(' ')).toContain('no se puede retirar');
    expect(disparadores.crear).withContext('cancelado: no se guarda').not.toHaveBeenCalled();
    confirma = true;
    pulsar('guardar');
    expect((disparadores.crear.calls.mostRecent().args[0] as EntradaDisparador).acciones?.at(-1)).toEqual({ tipo: 'plantilla', campanaId: CAMPANAS.campanas[0]!.id });
  });

  it('una receta de recordatorio con WhatsApp y sin mensaje listo: ofrece crearlo con el texto sugerido, encima del editor', async () => {
    const receta = RECETAS_AUTOMATIZACION.find(r => r.id === 'confirmar-asesoria')!;
    const armada = armarReceta(receta, { etapa: AGENDADA!.id }, { campanaId: '' })!;
    await montar(
      { borrador: armada.tipo === 'disparador' ? armada.entrada : null, whatsappSugerido: receta.whatsapp },
      { ...CAMPANAS, campanas: [CAMPANAS.campanas[1]!] },
    );
    expect(texto('sin-mensajes-listos')).toBe('Todavía no hay un mensaje automático listo para elegir.');
    pulsar('guardar');
    expect(texto('error')).toContain('guarda la regla sin el WhatsApp');
    confirma = false;
    pulsar('crear-mensaje-automatico');
    const [componente, config] = abrir.calls.mostRecent().args as [unknown, { data: { sugerencia: unknown } }];
    expect(componente).toBe(FormularioMensajeAutomaticoComponent);
    expect(config.data.sugerencia).toEqual(receta.whatsapp);
  });

  it('una receta con WhatsApp propone el mensaje automático que se llama como el sugerido', async () => {
    const receta = RECETAS_AUTOMATIZACION.find(r => r.id === 'reactivar')!;
    const armada = armarReceta(receta, { etapa: AGENDADA!.id, destino: SEGUIMIENTO!.id }, { campanaId: '' })!;
    const listo = { ...CAMPANAS.campanas[0]!, id: '55555555-5555-4555-8555-555555555555', nombre: receta.whatsapp!.nombre };
    await montar({ borrador: armada.tipo === 'disparador' ? armada.entrada : null, whatsappSugerido: receta.whatsapp }, { ...CAMPANAS, campanas: [listo] });
    pulsar('guardar');
    expect((disparadores.crear.calls.mostRecent().args[0] as EntradaDisparador).acciones?.at(-1)).toEqual({ tipo: 'plantilla', campanaId: listo.id });
  });

  it('«cada lunes a las 8»: pide a quién, enseña a cuántas tocaría hoy y confirma al encender con ese número', async () => {
    await montar();
    escribir('nombre', 'Llamar los lunes [EJEMPLO]');
    elegir('cuando', 'recurrente');
    expect(raiz().querySelector('[data-prueba="acciones-siNo"]')).withContext('sin «si no se cumple»').toBeNull();
    expect(texto('bloque-ademas')).toContain('A quién');
    expect(texto('alcance')).toBe('Elige la etapa en «A quién».');
    elegir('condicion-etapa', SEGUIMIENTO!.id);
    elegir('tipo-accion', 'tarea');
    escribir('titulo-tarea', 'Llamar para retomar');
    escribir('dias-tarea', '2');
    expect(texto('frase')).toContain(
      'Cada lunes a las 8:00, a quien está en «Seguimiento» (como mucho 50 personas cada vez), entonces crea la tarea «Llamar para retomar» para dentro de 2 días, de su asesora.',
    );
    expect(texto('frase')).toContain('la tarea aparece en «Para hoy» y en su ficha');
    await new Promise(r => setTimeout(r, 700));
    fixture.detectChanges();
    expect(texto('alcance')).toContain('Hoy serían 62 personas (60 leads y 2 clientes); como mucho 50 cada vez, el resto en la siguiente.');
    expect(texto('alcance')).toContain('La próxima vez: lunes 30 de noviembre de 2026 a las 8:00.');
    confirma = false;
    pulsar('guardar');
    const [, config] = abrir.calls.mostRecent().args as [unknown, { data: { titulo: string; avisos: string[]; destructivo: boolean } }];
    expect(config.data.titulo).toBe('Encender la regla');
    expect(config.data.avisos[0]).toContain('hoy tocaría a 50 personas de 62 que cumplen');
    expect(config.data.destructivo).toBeFalse();
    expect(disparadores.crear).not.toHaveBeenCalled();
    confirma = true;
    pulsar('guardar');
    const enviada = disparadores.crear.calls.mostRecent().args[0] as EntradaDisparador;
    expect(enviada).toEqual(
      jasmine.objectContaining({
        condicion: 'recurrente',
        lineas: [],
        programada: { frecuencia: 'semana', hora: '08:00', tope: 50, diaSemana: 1 },
        condiciones: [{ tipo: 'etapa', etapaId: SEGUIMIENTO!.id }],
        acciones: [{ tipo: 'tarea', titulo: 'Llamar para retomar', dias: 2, responsable: 'asesora' }],
      }),
    );
    expect(enviada.accionesSiNo).toBeUndefined();
  });

  it('asignar y cambiar un dato: la frase los dice, avisa si la persona no tiene Chatwoot y encender pide confirmación en rojo', async () => {
    await montar();
    escribir('nombre', 'Calientes [EJEMPLO]');
    elegir('cuando', 'temperatura');
    elegir('tipo-accion', 'asignar');
    elegir('persona-asignar', '77777777-7777-4777-8777-777777777777');
    expect(raiz().textContent).toContain('No tiene su usuario de Chatwoot vinculado');
    elegir('modo-asignar', 'equipo');
    elegir('equipo-asignar', '88888888-8888-4888-8888-888888888888');
    pulsar('agregar-accion-si');
    const tipos = raiz().querySelectorAll('app-selector[data-prueba="tipo-accion"]');
    expect(tipos.length).toBe(2);
    elegirOpcion(tipos[1] as HTMLElement, undefined, 'cambiar_dato');
    fixture.detectChanges();
    elegir('valor-dato', 'tibio');
    expect(texto('frase')).toContain(
      'Si el lead está caliente, entonces se la asigna a quien menos leads tenga del equipo «Contact center [EJEMPLO]» y cambia la temperatura a tibio.',
    );
    confirma = false;
    pulsar('guardar');
    const [, config] = abrir.calls.mostRecent().args as [unknown, { data: { avisos: string[]; destructivo: boolean } }];
    expect(config.data.destructivo).toBeTrue();
    expect(config.data.avisos.join(' ')).toContain('Cambia la asesora');
    expect(config.data.avisos.join(' ')).toContain('queda en la auditoría');
    expect(automatizaciones.alcance).not.toHaveBeenCalled();
    confirma = true;
    pulsar('guardar');
    expect((disparadores.crear.calls.mostRecent().args[0] as EntradaDisparador).acciones).toEqual([
      { tipo: 'asignar', equipoCrmId: '88888888-8888-4888-8888-888888888888' },
      { tipo: 'cambiar_dato', campo: 'temperatura', valor: 'tibio' },
    ]);
  });

  it('con el envío apagado en el servidor, el WhatsApp lo dice y no se puede guardar', async () => {
    await montar({}, { envioActivo: false, motivo: 'El envío de campañas está apagado.', puedeEnviar: true, campanas: [] });
    pulsar('agregar-whatsapp');
    expect(texto('whatsapp-no-disponible')).toBe('El envío de campañas está apagado.');
    expect(raiz().querySelector('[data-prueba="campana"]')).toBeNull();
    escribir('nombre', 'x');
    elegir('etapa-cuando', AGENDADA!.id);
    elegir('etapa-destino', SEGUIMIENTO!.id);
    pulsar('guardar');
    expect(texto('error')).toBe('El envío de campañas está apagado.');
    expect(disparadores.crear).not.toHaveBeenCalled();
  });
});
