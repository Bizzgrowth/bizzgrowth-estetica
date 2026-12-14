import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import { MatDialog } from '@angular/material/dialog';
import type { AccionPendienteVista, EntradaLeadsVista, InterruptorAutomatizacionVista, InterruptorVista } from '@bizzgrowth-crm/contratos';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { AccionesEtiquetaService } from './acciones-etiqueta.service';
import { elegirOpcion } from '../../../core/shared/components/selector/selector.testing';
import { AutomatizacionesService } from '../automatizaciones.service';
import { AutomatizacionesComponent } from './automatizaciones.component';
import { DisparadoresService } from './disparadores.service';
import { EquiposPipelineService } from './equipos.service';
import { InterruptoresService } from '../../../core/shared/components/interruptores/interruptores.component';

/**
 * Vista «Automatizaciones» del Pipeline: arriba los interruptores (el CRM enciende; el freno del servidor no se puede
 * cambiar desde aquí), las recetas listas, las reglas, las reglas por etiqueta (en su spec) y el registro de lo que se
 * hizo al llegar a una etapa. Datos de ejemplo.
 */

const INTERRUPTORES: InterruptorAutomatizacionVista[] = [
  { clave: 'disparadores', titulo: 'Reglas automáticas', ayuda: 'Las reglas de abajo.', encendido: false, editable: true, origen: 'crm', motivo: null, cambiadoEn: null, cambiadoPor: null },
  { clave: 'acciones_etapa', titulo: 'Acciones al llegar a una etapa', ayuda: 'Al llegar.', encendido: true, editable: true, origen: 'crm', motivo: null, cambiadoEn: '2026-11-20T15:00:00.000Z', cambiadoPor: 'Gerencia [EJEMPLO]' },
  { clave: 'pipeline_auto', titulo: 'Colocación automática', ayuda: 'Por la conversación.', encendido: false, editable: false, origen: 'freno', motivo: 'Apagado desde el servidor por seguridad: mientras siga así, no se enciende desde aquí.', cambiadoEn: null, cambiadoPor: null },
];

/** Sin pipeline que reciba a los leads nuevos: dos pipelines de leads, uno con la colocación automática a medias. */
const SIN_ENTRADA: EntradaLeadsVista = {
  actual: null,
  problema: 'El pipeline «Contact center» no tiene una etapa de entrada para los leads nuevos.',
  opciones: [
    { id: 'p-cc', nombre: 'Contact center', automatico: true, etapas: [{ id: 'e-val', nombre: 'Asesoría' }] },
    { id: 'p-nuevo', nombre: 'Nuevos leads', automatico: false, etapas: [{ id: 'e-gen', nombre: 'General' }, { id: 'e-pot', nombre: 'Potencial' }] },
  ],
};
const CON_ENTRADA: EntradaLeadsVista = {
  actual: { pipelineId: 'p-nuevo', pipelineNombre: 'Nuevos leads', etapaId: 'e-gen', etapaNombre: 'General' },
  problema: null,
  opciones: [
    { id: 'p-cc', nombre: 'Contact center', automatico: false, etapas: [{ id: 'e-val', nombre: 'Asesoría' }] },
    { id: 'p-nuevo', nombre: 'Nuevos leads', automatico: true, etapas: [{ id: 'e-gen', nombre: 'General' }, { id: 'e-pot', nombre: 'Potencial' }] },
  ],
};

/** Los dos de Chatwoot (interruptores del negocio, pantalla «pipeline»). */
const EN_CHATWOOT: InterruptorVista[] = [
  { clave: 'pipeline_chatwoot', titulo: 'Pipeline dentro de Chatwoot', ayuda: 'El tablero en Chatwoot.', encendido: false, editable: true, origen: 'crm', motivo: null, confirmar: null, conInterruptor: true, parametros: [], cambiadoEn: null, cambiadoPor: null },
  { clave: 'acciones_etiqueta', titulo: 'Acciones por etiqueta', ayuda: 'Al poner una etiqueta.', encendido: false, editable: true, origen: 'crm', motivo: null, confirmar: null, conInterruptor: true, parametros: [], cambiadoEn: null, cambiadoPor: null },
];

const REGISTRO: AccionPendienteVista[] = [
  {
    id: 'r-1',
    pipelineId: 'p-leads',
    pipelineNombre: 'Contact center',
    etapaId: 'e-val',
    etapaNombre: 'Asesoría',
    tipo: 'webhook',
    nombre: 'Avisar',
    destino: 'hooks.ejemplo.com',
    persona: { tipo: 'lead', id: 'l-1' },
    origen: 'panel',
    estado: 'fallida',
    intentos: 5,
    maxIntentos: 5,
    ultimoError: 'El webhook respondió 503.',
    creadoEn: '2026-10-22T15:00:00.000Z',
    proximoIntentoEn: null,
    terminadoEn: '2026-10-22T15:10:00.000Z',
  },
];

const ETIQUETAS_APAGADAS = {
  estado: () =>
    of({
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
    }),
  reglas: () => of([]),
  registro: () => of([]),
};

describe('AutomatizacionesComponent (vista «Automatizaciones» del Pipeline)', () => {
  let fixture: ComponentFixture<AutomatizacionesComponent>;
  let servicio: Record<'registro', jasmine.Spy>;
  let automatizaciones: Record<'interruptores' | 'cambiarInterruptor' | 'entradaLeads' | 'fijarEntradaLeads', jasmine.Spy>;
  let negocio: Record<'dePantalla' | 'cambiar', jasmine.Spy>;

  async function montar(interruptores: InterruptorAutomatizacionVista[] = INTERRUPTORES, entrada: EntradaLeadsVista = CON_ENTRADA): Promise<void> {
    servicio = { registro: jasmine.createSpy('registro') };
    servicio.registro.and.returnValue(of(REGISTRO));
    automatizaciones = {
      interruptores: jasmine.createSpy('interruptores'),
      cambiarInterruptor: jasmine.createSpy('cambiarInterruptor'),
      entradaLeads: jasmine.createSpy('entradaLeads').and.returnValue(of(entrada)),
      fijarEntradaLeads: jasmine.createSpy('fijarEntradaLeads').and.returnValue(of(CON_ENTRADA)),
    };
    automatizaciones.interruptores.and.returnValue(of(interruptores));
    automatizaciones.cambiarInterruptor.and.returnValue(of(INTERRUPTORES.map(i => (i.clave === 'disparadores' ? { ...i, encendido: true } : i))));

    negocio = { dePantalla: jasmine.createSpy('dePantalla').and.returnValue(of(EN_CHATWOOT)), cambiar: jasmine.createSpy('cambiar') };
    negocio.cambiar.and.returnValue(of(EN_CHATWOOT.map(i => (i.clave === 'acciones_etiqueta' ? { ...i, encendido: true } : i))));

    await TestBed.configureTestingModule({
      imports: [AutomatizacionesComponent],
      providers: [
        provideNoopAnimations(),
        { provide: EquiposPipelineService, useValue: servicio },
        { provide: AutomatizacionesService, useValue: automatizaciones },
        { provide: InterruptoresService, useValue: negocio },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') } },
        // la sección de acciones por etiqueta tiene su propio servicio (lo prueba su spec).
        { provide: AccionesEtiquetaService, useValue: ETIQUETAS_APAGADAS },
        // los disparadores por mensaje tienen su propio servicio (los prueba su spec).
        {
          provide: DisparadoresService,
          useValue: {
            estado: () => of({ encendidos: false, interruptor: 'CRM_DISPARADORES', lecturaChatwoot: true, maxIntentos: 3 }),
            listar: () => of([]),
            opciones: () => of({ lineas: [], equipos: [], aviso: null }),
            registro: () => of([]),
          },
        },
        // La caché de datos (registro) va por usuario y cuenta.
        { provide: SesionService, useValue: { usuario: signal({ id: 'u-1' }), cuentaActiva: signal(null), cuentaId: () => null, puede: () => true } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AutomatizacionesComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const irARegistro = (): void => {
    raiz().querySelector<HTMLButtonElement>('[data-prueba="pestana-registro"]')!.click();
    fixture.detectChanges();
  };

  it('dos pestañas: «Reglas» (encender, recetas y reglas) y «Lo que pasó» (lo que hicieron), sin mezclar', async () => {
    await montar();
    expect(raiz().querySelector('[data-prueba="interruptores"]')).not.toBeNull();
    expect(raiz().querySelector('[data-prueba="registro"]')).toBeNull();
    expect(raiz().querySelector('[data-prueba="interruptores"] h2')?.textContent?.trim()).toBe('Qué está encendido');
    irARegistro();
    expect(raiz().querySelector('[data-prueba="interruptores"]')).toBeNull();
    expect(raiz().querySelector('[data-prueba="receta"]')).toBeNull();
    expect(raiz().querySelector('[data-prueba="registro"]')).not.toBeNull();
    expect(raiz().querySelector('[data-prueba="pestana-registro"]')!.getAttribute('aria-selected')).toBe('true');
  });

  it('arriba, los interruptores en palabras del negocio: se encienden desde aquí y el freno del servidor no se cambia', async () => {
    await montar();
    const filas = Array.from(raiz().querySelectorAll<HTMLElement>('[data-prueba="interruptor"]'));
    expect(filas.map(f => f.dataset['clave'])).toEqual(['disparadores', 'acciones_etapa', 'pipeline_auto']);
    expect(raiz().querySelector('[data-prueba="interruptores"]')!.textContent).not.toContain('CRM_');
    expect(filas[1]!.textContent).toContain('Gerencia [EJEMPLO]');
    expect(filas[2]!.querySelector('[data-prueba="motivo"]')?.textContent).toContain('Apagado desde el servidor');
    expect(filas[2]!.querySelector<HTMLInputElement>('button[role="switch"], input')!.disabled).toBeTrue();
    filas[0]!.querySelector<HTMLElement>('button[role="switch"], input')!.click();
    fixture.detectChanges();
    expect(automatizaciones.cambiarInterruptor).toHaveBeenCalledWith('disparadores', true);
  });

  it('colocación automática encendida sin dónde entrar: lo dice en llano y se arregla ahí mismo eligiendo pipeline y etapa', async () => {
    const encendidaSinEntrada = INTERRUPTORES.map(i =>
      i.clave === 'pipeline_auto'
        ? {
            ...i,
            encendido: true,
            editable: true,
            origen: 'crm' as const,
            motivo: null,
            aviso: 'Está encendida, pero no coloca a nadie: el pipeline «Contact center» no tiene una etapa de entrada para los leads nuevos. Elige abajo, en «Dónde entran los leads nuevos», el pipeline y la etapa.',
          }
        : i,
    );
    await montar(encendidaSinEntrada, SIN_ENTRADA);
    const fila = raiz().querySelector<HTMLElement>('[data-prueba="interruptor"][data-clave="pipeline_auto"]')!;
    expect(fila.querySelector('[data-prueba="aviso"]')?.textContent).toContain('no coloca a nadie');
    const bloque = fila.querySelector<HTMLElement>('[data-prueba="entrada-leads"]')!;
    expect(bloque.textContent).toContain('Dónde entran los leads nuevos');
    expect(bloque.querySelector('[data-prueba="entrada-actual"]')?.textContent).toContain('no tiene una etapa de entrada');
    expect(raiz().textContent).not.toContain('pipeline_etapa_auto');

    // Elegir otro pipeline: primera etapa elegida, vista previa en palabras y confirmación de lo que deja de pasar.
    elegirOpcion(raiz(), 'app-selector[data-prueba="entrada-pipeline"]', 'p-nuevo');
    fixture.detectChanges();
    expect(bloque.querySelector('[data-prueba="entrada-previa"]')?.textContent).toContain('Cuando escriba alguien nuevo, entra a «Nuevos leads», etapa «General»');
    expect(bloque.querySelector('[data-prueba="entrada-previa"]')?.textContent).toContain('«Contact center» deja de colocar a nadie solo');
    const dialogo = TestBed.inject(MatDialog);
    const abrir = spyOn(dialogo, 'open').and.returnValue({ afterClosed: () => of(true) } as never);
    bloque.querySelector<HTMLButtonElement>('[data-prueba="entrada-guardar"]')!.click();
    fixture.detectChanges();
    const datos = abrir.calls.mostRecent().args[1]!.data as { mensaje: string; destructivo: boolean };
    expect(datos.destructivo).toBeTrue();
    expect(datos.mensaje).toContain('Deja de pasar: «Contact center»');
    expect(datos.mensaje).toContain('Se conserva: todas las personas siguen en la etapa donde están');
    expect(automatizaciones.fijarEntradaLeads).toHaveBeenCalledWith('p-nuevo', 'e-gen');
    // Recarga el aviso de la colocación automática.
    expect(automatizaciones.interruptores.calls.count()).toBe(2);
  });

  it('con dónde entrar: lo dice, y elegir solo otra etapa del mismo pipeline no pide confirmación', async () => {
    await montar();
    const bloque = raiz().querySelector<HTMLElement>('[data-prueba="entrada-leads"]')!;
    expect(bloque.querySelector('[data-prueba="entrada-actual"]')?.textContent).toContain('Hoy entran a «Nuevos leads», etapa «General»');
    expect(bloque.querySelector<HTMLButtonElement>('[data-prueba="entrada-guardar"]')!.disabled).toBeTrue();
    expect(raiz().querySelector('[data-prueba="aviso"]')).toBeNull();
    elegirOpcion(raiz(), 'app-selector[data-prueba="entrada-etapa"]', 'e-pot');
    fixture.detectChanges();
    const abrir = spyOn(TestBed.inject(MatDialog), 'open');
    bloque.querySelector<HTMLButtonElement>('[data-prueba="entrada-guardar"]')!.click();
    expect(abrir).not.toHaveBeenCalled();
    expect(automatizaciones.fijarEntradaLeads).toHaveBeenCalledWith('p-nuevo', 'e-pot');
  });

  it('debajo, «En Chatwoot»: el tablero dentro de Chatwoot y las acciones por etiqueta se encienden desde aquí', async () => {
    await montar();
    expect(negocio.dePantalla).toHaveBeenCalledWith('pipeline');
    const tarjeta = raiz().querySelector<HTMLElement>('[data-prueba="interruptores"][data-pantalla="pipeline"]')!;
    expect(tarjeta.querySelector('h2')?.textContent?.trim()).toBe('En Chatwoot');
    const filas = Array.from(tarjeta.querySelectorAll<HTMLElement>('[data-prueba="interruptor-panel"]'));
    expect(filas.map(f => f.dataset['clave'])).toEqual(['pipeline_chatwoot', 'acciones_etiqueta']);
    expect(tarjeta.textContent).not.toContain('CRM_');
    filas[1]!.querySelector<HTMLElement>('button[role="switch"], input')!.click();
    fixture.detectChanges();
    expect(negocio.cambiar).toHaveBeenCalledWith('acciones_etiqueta', { encendido: true });
    irARegistro();
    expect(raiz().querySelector('[data-pantalla="pipeline"]')).toBeNull();
  });

  it('las recetas listas, cada una con su explicación y «Usar»', async () => {
    await montar();
    const recetas = Array.from(raiz().querySelectorAll<HTMLElement>('[data-prueba="receta"]'));
    expect(recetas.length).toBeGreaterThanOrEqual(5);
    expect(recetas.map(r => r.dataset['receta'])).toContain('seguimiento-sin-respuesta');
    expect(recetas[0]!.querySelector('[data-prueba="usar"]')?.textContent?.trim()).toBe('Usar');
  });

  it('el registro enseña el estado, los intentos y el último error; filtra por estado', async () => {
    await montar();
    irARegistro();
    const fila = raiz().querySelector<HTMLElement>('[data-prueba="fila-registro"]')!;
    expect(fila.dataset.estado).toBe('fallida');
    expect(fila.textContent).toContain('Fallida');
    expect(fila.textContent).toContain('5/5');
    expect(fila.textContent).toContain('503');
    expect(fila.textContent).toContain('hooks.ejemplo.com');
    elegirOpcion(raiz(), 'app-selector[data-prueba="filtro-registro"]', 'pendiente');
    fixture.detectChanges();
    expect(servicio.registro).toHaveBeenCalledWith('pendiente');
  });

  it('sin botón «Recargar»: el registro se vuelve a pedir solo al invalidar `equipos`', async () => {
    await montar();
    irARegistro();
    const seccion = raiz().querySelector('[data-prueba="registro"]')!;
    expect(Array.from(seccion.querySelectorAll('button')).map(b => b.textContent?.trim())).not.toContain('Recargar');
    expect(servicio.registro).toHaveBeenCalledWith(null);
    const antes = servicio.registro.calls.count();
    TestBed.inject(AlmacenDatos).invalidar('equipos:registro');
    expect(servicio.registro.calls.count()).toBe(antes + 1);
  });

  it('incluye las acciones por etiqueta, apagadas por defecto', async () => {
    await montar();
    expect(raiz().querySelector('app-acciones-etiqueta [data-prueba="estado-etiquetas"]')?.textContent).toContain('apagadas');
  });
});
