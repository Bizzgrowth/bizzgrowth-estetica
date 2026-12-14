import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { Subject, of, throwError } from 'rxjs';
import type { EstadoAgenteVista, IntegracionVista, Lista } from '@bizzgrowth-crm/contratos';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { SupervisionService } from '../../../core/shared/services/supervision.service';
import { EjecutivoComponent, serviciosConFalla } from './ejecutivo.component';
import { MetricasDashboardService } from '../inicio/metricas-dashboard.service';
import { cifrasOperacion, diasSemana } from './resumen-operacion.component';
import { RendimientoIaService } from './rendimiento-ia.component';
import { SinAsignarService } from './sin-asignar.component';
import { AgendadasService } from './agendadas.component';
import { EnvioAgendadasService } from './envio-agendadas.component';
import { FrenoEtiquetasService } from './freno-etiquetas.component';
import { IndicadoresGestionService } from './indicadores-gestion.service';

/**
 * «Supervisión»: el tablero de la operación. Avisos que piden acción (un servicio que falla), la línea de la IA con su
 * apagado de emergencia, las cifras grandes del día y la semana, y las tarjetas de abajo. El estado de cada
 * conexión y el envío a Meta ya no están aquí: viven en «Conexiones». Datos inventados.
 */

const SEMAFORO = {
  items: [
    { codigo: 'crm-api', nombre: 'API del CRM', estado: 'ok', detalle: 'Responde.', ms: 10 },
    { codigo: 'postgres', nombre: 'Base de datos', estado: 'ok', detalle: 'PostgreSQL responde.', ms: 5 },
    { codigo: 'chatwoot', nombre: 'Chatwoot (bandeja de las asesoras)', estado: 'ok', detalle: 'Responde y acepta el token del CRM.', ms: 120 },
    { codigo: 'whatsapp', nombre: 'WhatsApp (línea en Chatwoot)', estado: 'ok', detalle: 'La bandeja existe.', ms: 90 },
    { codigo: 'agente-ia', nombre: 'Agente de IA', estado: 'error', detalle: 'El agente no respondió en 4 s.', ms: 4001 },
    { codigo: 'llm-gateway', nombre: 'Pasarela del modelo (LLM)', estado: 'sin_configurar', detalle: 'Sin AGENTE_TOKEN_SERVICIO.', ms: null },
  ],
  comprobadoEn: '2026-11-18T15:00:00.000Z',
  tiempoMaximoMs: 4000,
};

const ENCENDIDO: EstadoAgenteVista = {
  cortesActivos: [],
  ultimoEncendido: { en: '2026-11-17T21:30:00.000Z', por: 'Luis Administración' },
  colasPausadas: {},
  botPausadoGlobal: false,
};

const APAGADO: EstadoAgenteVista = {
  cortesActivos: [
    {
      id: 'c-1',
      alcance: 'cuenta',
      canal: null,
      motivo: 'Respuestas raras en WhatsApp',
      esSimulacro: false,
      activadoEn: '2026-11-18T14:00:00.000Z',
      activadoPor: 'Ana Dirección',
      duracionMs: 80,
    },
  ],
  ultimoEncendido: null,
  colasPausadas: {},
  botPausadoGlobal: false,
};

/** Las cifras del Inicio con 7 días: 4 leads hoy, 20 en la semana y 2 fuera de plazo. */
const METRICAS = {
  periodo: 7,
  desde: '2026-11-22',
  hasta: '2026-11-28',
  generadoEn: '2026-11-28T15:00:00.000Z',
  leads: { serie: [{ fecha: '2026-11-27', leads: 16 }, { fecha: '2026-11-28', leads: 4 }], total: 20, totalAnterior: 18, promedioDiario: 2.9 },
  embudo: null,
  conversion: null,
  porCanal: null,
  sla: { vencidos: 2, porVencer: 1, aTiempo: 5 },
  clientes: null,
  citasHoy: null,
};

const AGENDADAS = {
  totales: { agendadas: 6, porIa: 4, porPersonas: 2, sinDato: 0, conAbono: 1, abonadoCop: 50000, porQuien: [], porLinea: [] },
  filas: [],
  opcionesLinea: [],
  opcionesQuien: [],
  definicion: 'Cuenta como agendada…',
  aviso: null,
  desde: '2026-11-28',
  hasta: '2026-11-28',
  linea: '',
  quien: '',
  valorAsesoriaCop: null,
  calculadoEn: '2026-11-28T15:00:00.000Z',
};

const RENDIMIENTO = {
  disponible: true,
  aviso: null,
  linea: 'ambas',
  desde: '2026-11-15',
  hasta: '2026-11-28',
  resumen: {
    conversaciones: 40, soloIa: 10, porcentajeSoloIa: 25, traspasadas: 30, ventanaAbierta: 0, sinRespuestaAun: 0, esperaMin: 5,
    asesoriaAgendada: 8, porcentajeAgendada: 20, agendadaIaSola: 4, agendadaIaConPersona: 2, agendadaPersona: 2, ventanaAsesoriaAbierta: 0, conversacionesSinIa: 0,
  },
  porDia: [
    { clave: '2026-11-27', conversaciones: 10, soloIa: 2, porcentaje: 20, ventanaAbierta: 0, asesoriaAgendada: 2 },
    { clave: '2026-11-28', conversaciones: 5, soloIa: 1, porcentaje: 20, ventanaAbierta: 0, asesoriaAgendada: 1 },
  ],
  porSemana: [],
  porLinea: [],
  motivos: [],
  filas: [],
  indicadores: [],
  notas: [],
  calculadoEn: '2026-11-28T15:00:00.000Z',
};

interface Opciones {
  agente?: EstadoAgenteVista | 'falla';
  semaforo?: 'falla' | 'pendiente' | 'ok';
  permisos?: string[];
  rendimiento?: typeof RENDIMIENTO;
}

describe('EjecutivoComponent · Supervisión', () => {
  let fixture: ComponentFixture<EjecutivoComponent>;
  let supervision: jasmine.SpyObj<SupervisionService>;
  let dialogo: { open: jasmine.Spy };

  async function montar(opciones: Opciones = {}): Promise<void> {
    supervision = jasmine.createSpyObj<SupervisionService>('SupervisionService', ['integraciones', 'estadoAgente']);
    const agente = opciones.agente ?? ENCENDIDO;
    supervision.estadoAgente.and.returnValue(agente === 'falla' ? throwError(() => new Error('403')) : of(agente));
    if (opciones.semaforo === 'falla') supervision.integraciones.and.returnValue(throwError(() => new Error('caído')));
    else if (opciones.semaforo === 'pendiente') supervision.integraciones.and.returnValue(new Subject<Lista<IntegracionVista>>());
    else if (opciones.semaforo === 'ok') supervision.integraciones.and.returnValue(of({ ...SEMAFORO, items: SEMAFORO.items.map(i => ({ ...i, estado: 'ok' })) } as unknown as Lista<IntegracionVista>));
    else supervision.integraciones.and.returnValue(of(SEMAFORO as unknown as Lista<IntegracionVista>));
    dialogo = { open: jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(false) }) };

    const permisos = opciones.permisos ?? ['ia:gestionar', 'panel:ejecutivo', 'lead:leer'];
    await TestBed.configureTestingModule({
      imports: [EjecutivoComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: SupervisionService, useValue: supervision },
        { provide: MetricasDashboardService, useValue: { metricas: () => of(METRICAS) } },
        {
          provide: SesionService,
          useValue: {
            puede: (permiso: string) => permisos.includes(permiso),
            soloLectura: () => false,
            usuario: signal({ id: 'u-direccion', permisos }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error']) },
        // «Chats sin una persona» (lo prueba su spec).
        // «Rendimiento de la IA» (lo prueba su spec).
        { provide: RendimientoIaService, useValue: { leer: () => of(opciones.rendimiento ?? RENDIMIENTO) } },
        { provide: SinAsignarService, useValue: { leer: () => of({ disponible: true, aviso: null, total: 3, porMotivo: [], conversaciones: [], calculadoEn: '2026-11-23T15:00:00.000Z' }) } },
        { provide: AgendadasService, useValue: { leer: () => of(AGENDADAS) } },
        // «Enviar este reporte por correo» (lo prueba el spec de «Agendadas hoy»).
        { provide: EnvioAgendadasService, useValue: { leer: () => of(null), guardar: () => of(null) } },
        // «Indicadores de gestión» (lo prueba su spec): sin cifras, solo que la sección está.
        { provide: IndicadoresGestionService, useValue: { leer: () => new Subject(), ajustes: () => of(null), guardarAjustes: () => of(null) } },
        // (adenda): el freno de las etiquetas, sin frenar (solo aparece frenado).
        {
          provide: FrenoEtiquetasService,
          useValue: {
            leer: () => of({ encendidas: true, frenado: false, porCambiar: 0, conversaciones: 0, desde: null, limite: { maximo: 200, porcentaje: 30 }, autorizado: null }),
            confirmar: jasmine.createSpy('confirmar'),
          },
        },
      ],
    })
      .overrideProvider(MatDialog, { useValue: dialogo })
      .compileComponents();
    fixture = TestBed.createComponent(EjecutivoComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const texto = (selector: string) => raiz().querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';


  it('el título es el rótulo del menú (PANEL.EJECUTIVO) y la cabecera dice para qué sirve', async () => {
    await montar();
    expect(texto('h1')).toBe('PANEL.EJECUTIVO');
    expect(texto('app-cabecera-pagina')).toContain('EJECUTIVO.DESCRIPCION');
  });

  it('tablero de la operación: cifras, la semana, sin asesora, agendadas y rendimiento; sin conexiones ni envío a Meta', async () => {
    await montar();
    expect(raiz().querySelector('app-resumen-operacion [data-cifras]')).not.toBeNull();
    expect(raiz().querySelector('app-resumen-operacion [data-semana]')).not.toBeNull();
    expect(raiz().querySelector('app-sin-asignar [data-sin-asignar]')).not.toBeNull();
    expect(raiz().querySelector('app-agendadas [data-agendadas]')).not.toBeNull();
    expect(raiz().querySelector('app-rendimiento-ia [data-rendimiento-ia]')).not.toBeNull();
    expect(raiz().querySelector('app-indicadores-gestion [data-indicadores-gestion]')).not.toBeNull();
    // Lo de las conexiones vive en «Conexiones».
    expect(raiz().querySelector('[data-semaforo], [data-integracion], app-interruptor-meta, app-estado-envio-meta')).toBeNull();
    expect(raiz().textContent).not.toContain('Envío a Meta');
    for (const metodo of ['panelEjecutivo', 'consumoVoz', 'historialCortes']) expect(metodo in SupervisionService.prototype).toBeFalse();
  });

  it('cifras grandes: leads de hoy, fuera de plazo (en rojo), agendadas hoy, la IA y sin asesora', async () => {
    await montar();
    const cifra = (clave: string) => texto(`[data-cifra="${clave}"] .cifra__valor`);
    expect(cifra('leads-hoy')).toBe('4');
    expect(texto('[data-cifra="leads-hoy"] .cifra__detalle')).toBe('20 leads en 7 días');
    expect(cifra('fuera-de-plazo')).toBe('2');
    expect(raiz().querySelector('[data-cifra="fuera-de-plazo"]')!.classList).toContain('cifra--alerta');
    expect(cifra('agendadas-hoy')).toBe('6');
    expect(texto('[data-cifra="agendadas-hoy"] .cifra__detalle')).toBe('IA 4 · equipo 2 · sin las canceladas');
    // La cifra en rojo se lee en una frase (QA: «18» frente a «13 a tiempo» no se entendía).
    expect(texto('[data-cifra="fuera-de-plazo"] .cifra__detalle')).toMatch(/^leads? esperan? respuesta y ya pasó el plazo\. Además: \d+ por vencer y \d+ a tiempo\.$/);
    expect(cifra('solo-ia')).toBe('25 %');
    expect(cifra('conversion')).toBe('20 %');
    expect(cifra('sin-asesora')).toBe('3');
    expect(raiz().querySelectorAll('[data-semana] [data-dia]').length).toBe(2);
  });

  it('cifrasOperacion: sin el permiso de leads no salen sus cifras, y sin lectura de Chatwoot no se inventan ceros', () => {
    const cifras = cifrasOperacion({ metricas: { ...METRICAS, leads: null, sla: null } as never, agendadas: null, rendimiento: { ...RENDIMIENTO, disponible: false } as never, sinAsignar: null });
    expect(cifras).toEqual([]);
  });

  it('semana toda en cero: una línea en vez de barras vacías', async () => {
    await montar({ rendimiento: { ...RENDIMIENTO, porDia: RENDIMIENTO.porDia.map(p => ({ ...p, conversaciones: 0, asesoriaAgendada: 0 })) } });
    expect(raiz().querySelector('[data-semana-vacia]')).not.toBeNull();
    expect(raiz().querySelectorAll('[data-semana] [data-dia]').length).toBe(0);
  });

  it('diasSemana: los últimos 7 días, cada barra en proporción a la mayor', () => {
    const dias = diasSemana(Array.from({ length: 9 }, (_, i) => ({ clave: `2026-11-${String(20 + i).padStart(2, '0')}`, conversaciones: i + 1, soloIa: 0, porcentaje: 0, ventanaAbierta: 0, asesoriaAgendada: 1 })));
    expect(dias.length).toBe(7);
    expect(dias[0]!.clave).toBe('2026-11-22');
    expect(dias.at(-1)!.altoConversaciones).toBe(100);
    expect(dias.at(-1)!.altoAgendadas).toBe(11);
  });

  it('encendido: una línea con desde cuándo y quién lo encendió, «Ensayar apagado» y «Apagar asistente»', async () => {
    await montar();
    expect(raiz().querySelector('[data-bloque="asistente"]')!.getAttribute('data-estado')).toBe('encendido');
    expect(texto('#sup-asistente-titulo')).toBe('La IA está encendida');
    expect(texto('[data-asistente-detalle]')).toMatch(/^Desde el .+ · la encendió Luis Administración$/u);
    expect(texto('[data-apagar]')).toBe('EJECUTIVO.CORTAR');
    expect(texto('[data-ensayar]')).toBe('EJECUTIVO.SIMULACRO');
    expect(raiz().querySelector('[data-reanudar]')).toBeNull();
  });

  it('nunca apagado: lo dice en vez de inventar una fecha', async () => {
    await montar({ agente: { ...ENCENDIDO, ultimoEncendido: null } });
    expect(texto('[data-asistente-detalle]')).toBe('Responde a los clientes. Nunca se ha apagado.');
  });

  it('«Apagar asistente» abre el diálogo con confirmación (motivo y segundo factor), no apaga directo', async () => {
    await montar();
    (raiz().querySelector('[data-apagar]') as HTMLButtonElement).click();
    expect(dialogo.open).toHaveBeenCalledTimes(1);
    expect(dialogo.open.calls.mostRecent().args[1].data).toEqual(jasmine.objectContaining({ esSimulacro: false }));
  });

  it('apagado: alerta con desde cuándo, quién y el motivo, y solo «Volver a encender»', async () => {
    await montar({ agente: APAGADO });
    const bloque = raiz().querySelector('[data-bloque="asistente"]')!;
    expect(bloque.getAttribute('data-estado')).toBe('apagado');
    expect(bloque.getAttribute('role')).toBe('alert');
    expect(texto('#sup-asistente-titulo')).toBe('EJECUTIVO.CORTE_ACTIVO');
    expect(texto('[data-asistente-detalle]')).toMatch(/^Desde el .+ · la apagó Ana Dirección · Respuestas raras en WhatsApp$/u);
    expect(raiz().querySelector('[data-apagar]')).toBeNull();
    (raiz().querySelector('[data-reanudar]') as HTMLButtonElement).click();
    expect(dialogo.open.calls.mostRecent().args[1].data).toEqual(jasmine.objectContaining({ reanudar: true }));
  });

  it('si un servicio falla, un aviso arriba con el enlace a Conexiones (solo para quien la abre)', async () => {
    await montar({ permisos: ['ia:gestionar', 'panel:ejecutivo', 'conexiones:administrar'] });
    // Dice qué falla y qué pasa, no solo el nombre.
    expect(texto('[data-alerta-conexiones]')).toContain('IA de WhatsApp: El agente no respondió en 4 s.');
    expect(raiz().querySelector('[data-ir-conexiones]')!.getAttribute('href')).toBe('/panel/conexiones');
    fixture.destroy();
    TestBed.resetTestingModule();
    await montar();
    expect(raiz().querySelector('[data-ir-conexiones]')).toBeNull();
    expect(texto('[data-alerta-conexiones]')).toContain('Avísale a quien administra el negocio.');
  });

  it('sin fallas no hay aviso; tampoco mientras se comprueba o si la comprobación no responde', async () => {
    await montar({ semaforo: 'ok' });
    expect(raiz().querySelector('[data-alerta-conexiones]')).toBeNull();
    fixture.destroy();
    TestBed.resetTestingModule();
    await montar({ semaforo: 'pendiente' });
    expect(raiz().querySelector('[data-alerta-conexiones]')).toBeNull();
    expect(raiz().querySelector('[data-bloque="asistente"]')).not.toBeNull();
    fixture.destroy();
    TestBed.resetTestingModule();
    await montar({ semaforo: 'falla' });
    expect(raiz().querySelector('[data-alerta-conexiones]')).toBeNull();
  });

  it('serviciosConFalla: solo los que fallan, en orden, con nombre corto', () => {
    expect(serviciosConFalla(SEMAFORO.items as IntegracionVista[])).toEqual(['IA de WhatsApp']);
    expect(serviciosConFalla([{ codigo: 'otro', nombre: 'x', estado: 'error', detalle: '' } as IntegracionVista])).toEqual([]);
  });

  // AUDITORÍA ve la página sin el módulo IA.
  it('sin el permiso de IA no se pide ni se pinta el asistente, y el resto sigue', async () => {
    await montar({ permisos: ['panel:ejecutivo'] });
    expect(supervision.estadoAgente).not.toHaveBeenCalled();
    expect(raiz().querySelector('[data-bloque="asistente"]')).toBeNull();
    expect(raiz().querySelector('[data-cifras]')).not.toBeNull();
  });

  it('si el estado del asistente falla, se oculta su línea y el resto sigue', async () => {
    await montar({ agente: 'falla' });
    expect(raiz().querySelector('[data-bloque="asistente"]')).toBeNull();
    expect(raiz().querySelector('[data-cifras]')).not.toBeNull();
  });

  it('al invalidar `ejecutivo` (tras apagar o encender) vuelve a pedir el estado del asistente', async () => {
    await montar();
    expect(supervision.estadoAgente).toHaveBeenCalledTimes(1);
    TestBed.inject(AlmacenDatos).invalidar('ejecutivo');
    expect(supervision.estadoAgente).toHaveBeenCalledTimes(2);
  });
});
