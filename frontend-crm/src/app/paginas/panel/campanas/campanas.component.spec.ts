import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import type { CampanaVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { SupervisionService, type InicioEnvioCampana } from '../../../core/shared/services/supervision.service';
import { CADA_MS_AVANCE, type CampanaPanel, CampanasComponent } from './campanas.component';
import { FormularioMensajeAutomaticoComponent } from './formulario-mensaje-automatico.component';
import {
  EnvioCampanasService,
  type DetalleEnvioCampana,
  type EstadoEnvioCampanas,
  type PresupuestoCampanas,
  type VistaBajasCampanas,
} from './envio-campanas.service';
// E-P5M: métricas por campaña.
import { MetricasCampanasService, type MetricasCampana, type ReporteMetricasCampanas } from './metricas-campanas.service';
import { InterruptoresService } from '../../../core/shared/components/interruptores/interruptores.component';

/**
 * Lo que el panel dice tras «Enviar» (auditoría de campañas):
 * siempre enviados, excluidos y fallidos, y en verde solo si de verdad salió.
 * Un «enviada a 0 personas» como éxito es la mitad del error que se corrigió
 * en el servidor.
 */

const CAMPANA: CampanaVista = {
  id: 'c-1',
  nombre: 'Reagendar',
  segmento: 'no_asistio',
  mensaje: 'Hola, ¿te ayudamos a reagendar tu asesoría?',
  estado: 'aprobada',
  creadaPor: 'Autora',
  creadaEn: '2026-10-09T15:00:00.000Z',
  aprobadaPor: 'Aprobadora',
  aprobadaEn: '2026-10-09T16:00:00.000Z',
  motivoRechazo: null,
  destinatarios: 3,
  excluidosPorControl: 0,
  enviadaEn: null,
};

/** lo que responde el servidor al poner en marcha el envío. */
function inicio(parcial: Partial<InicioEnvioCampana> = {}): InicioEnvioCampana {
  return { pendientes: 3, porMinuto: 20, topeDiario: 50, espera: null, ...parcial };
}

/** el interruptor como lo devuelve el servidor. */
function estadoEnvio(parcial: Partial<EstadoEnvioCampanas> = {}): EstadoEnvioCampanas {
  return {
    estado: 'apagado',
    encendido: false,
    configurado: false,
    motivo: 'El envío está apagado (CRM_ENVIO_CAMPANAS): nadie ha recibido nada.',
    variable: 'CRM_ENVIO_CAMPANAS',
    bandeja: null,
    topeDiario: 50,
    lote: 10,
    porMinuto: 20,
    ventana: 'lunes a viernes de 7:00 a 19:00',
    avisos: [],
    proveedor: 'chatwoot',
    fueraDeVentana: null,
    ...parcial,
  };
}

function detalleEnvio(parcial: Partial<DetalleEnvioCampana> = {}): DetalleEnvioCampana {
  return {
    campanaId: 'c-1',
    estadoCampana: 'aprobada',
    pendientes: 3,
    enTransito: 0,
    enviados: 0,
    fallidos: 0,
    excluidos: 0,
    hoy: 0,
    topeDiario: 50,
    restantesHoy: 50,
    fallidosPorMotivo: [],
    ultimoEnvioEn: null,
    detenida: null,
    ...parcial,
  };
}

/** Doble del servicio del envío: apagado salvo que la prueba diga otra cosa. */
function envioFalso(estado: EstadoEnvioCampanas = estadoEnvio(), detalle: DetalleEnvioCampana = detalleEnvio()) {
  return {
    estado: () => of(estado),
    detalle: () => of(detalle),
    detener: jasmine.createSpy('detener').and.returnValue(of({ ...detalle, detenida: { en: '2026-10-26T15:00:00.000Z', por: 'Aprobadora', motivo: null } })),
    reanudar: jasmine.createSpy('reanudar').and.returnValue(of(detalle)),
    // presupuesto y bajas (los prueba bajas-presupuesto.component.spec.ts).
    presupuesto: () => of(PRESUPUESTO_SIN_TARIFA),
    bajas: () => of(SIN_BAJAS),
    levantarBaja: jasmine.createSpy('levantarBaja'),
  };
}

/** el límite del mes y las bajas, como los da el servidor por defecto (sin límite, sin bajas).: sin dinero. */
const PRESUPUESTO_SIN_TARIFA: PresupuestoCampanas = {
  activo: false,
  motivo: 'Aún no hay un límite mensual de mensajes de campaña: no hay aviso ni pausa por límite.',
  mes: '2026-10',
  alerta: null,
  agotado: false,
  alertasRegistradas: [],
};
const SIN_BAJAS: VistaBajasCampanas = {
  activas: 0,
  items: [],
  lecturaActiva: true,
  lista: { mensajes: ['baja', 'stop'], reglas: [], frases: [], excepciones: [] },
  avisos: [],
};

/** E-P5M: el reporte de métricas (vacío salvo que la prueba diga otra cosa). */
function reporteMetricas(items: MetricasCampana[] = []): ReporteMetricasCampanas {
  return {
    aviso: 'Son mediciones del desempeño, no garantías de resultados: muestran lo que pasó después de la campaña…',
    regla: 'Cuenta lo que hizo cada persona … en los 30 días siguientes a su último mensaje de campaña (plazo propuesto; el negocio puede cambiarlo) …',
    ventanaDias: 30,
    ventanaPropuesta: true,
    respuestasRegistradas: false,
    avisos: [],
    generadoEn: '2026-12-01T15:00:00.000Z',
    items,
  };
}

function metricasFalsas(reporte: ReporteMetricasCampanas | 'falla' = reporteMetricas()) {
  return { reporte: jasmine.createSpy('reporte').and.returnValue(reporte === 'falla' ? throwError(() => new Error('sin red')) : of(reporte)) };
}

describe('CampanasComponent · «Enviar campaña» en segundo plano', () => {
  let fixture: ComponentFixture<CampanasComponent>;
  let component: CampanasComponent;
  let iniciarEnvioCampana: jasmine.Spy;
  // Espías sueltos y no `SpyObj` (regla unbound-method del linter).
  let exito: jasmine.Spy;
  let error: jasmine.Spy;
  let abrir: jasmine.Spy;

  async function montar(detalle: DetalleEnvioCampana = detalleEnvio(), confirma = true) {
    iniciarEnvioCampana = jasmine.createSpy('iniciarEnvioCampana').and.returnValue(of(inicio()));
    exito = jasmine.createSpy('exito');
    error = jasmine.createSpy('error');
    const notificador = { exito, aviso: jasmine.createSpy('aviso'), error };
    await TestBed.configureTestingModule({
      imports: [CampanasComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
        { provide: SupervisionService, useValue: { campanas: () => of({ items: [CAMPANA] }), iniciarEnvioCampana } },
        { provide: SesionService, useValue: { puede: () => true, usuario: () => ({ nombreCompleto: 'Aprobadora' }) } },
        { provide: NotificadorService, useValue: notificador },
        { provide: EnvioCampanasService, useValue: envioFalso(estadoEnvio({ estado: 'encendido', encendido: true, configurado: true, motivo: null, bandeja: '6' }), detalle) },
        { provide: MetricasCampanasService, useValue: metricasFalsas() },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CampanasComponent);
    component = fixture.componentInstance;
    // La confirmación: el diálogo real no se abre en la prueba.
    abrir = spyOn((component as unknown as { dialogo: { open: () => unknown } }).dialogo, 'open').and.returnValue({ afterClosed: () => of(confirma) });
    fixture.detectChanges();
  }

  afterEach(() => fixture?.destroy());

  it('archivar pide confirmación suave (se deshace) diciendo que no se borra nada; cancelada, no archiva', async () => {
    await montar(detalleEnvio(), false);
    const archivarCampana = jasmine.createSpy('archivarCampana').and.returnValue(of(undefined));
    (TestBed.inject(SupervisionService) as unknown as { archivarCampana: jasmine.Spy }).archivarCampana = archivarCampana;
    const boton = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-prueba="archivar-campana"]')!;
    boton.click();
    const datos = (abrir.calls.mostRecent().args[1] as { data: { titulo: string; mensaje: string; destructivo?: boolean } }).data;
    expect(datos.titulo).toBe('Archivar la campaña');
    expect(datos.mensaje).toContain('No se borra nada');
    expect(datos.destructivo).toBeFalsy();
    expect(archivarCampana).not.toHaveBeenCalled();
    abrir.and.returnValue({ afterClosed: () => of(true) });
    boton.click();
    expect(archivarCampana).toHaveBeenCalledOnceWith(CAMPANA.id, true);
  });

  it('pide confirmación con a cuántas personas, el ritmo y el tope, y solo entonces la pone en marcha', async () => {
    await montar();
    const boton = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-prueba="enviar"]')!;
    expect(boton.textContent?.trim()).toBe('Enviar campaña');
    boton.click();
    const datos = (abrir.calls.mostRecent().args[1] as { data: { mensaje: string } }).data;
    expect(datos.mensaje).toContain('3 personas');
    expect(datos.mensaje).toContain('20 por minuto');
    expect(datos.mensaje).toContain('50 por día');
    expect(datos.mensaje).toContain('pausarla');
    expect(iniciarEnvioCampana).toHaveBeenCalledOnceWith('c-1');
    expect(String(exito.calls.mostRecent().args[0])).toContain('Campaña en marcha');
  });

  it('si se cancela la confirmación, no se pone en marcha', async () => {
    await montar(detalleEnvio(), false);
    component.enviar(CAMPANA);
    expect(iniciarEnvioCampana).not.toHaveBeenCalled();
  });

  it('fuera del horario dice que empieza sola al abrirse; un error del servidor se muestra', async () => {
    await montar();
    iniciarEnvioCampana.and.returnValue(of(inicio({ espera: 'Fuera del horario de envío: los domingos no se envían mensajes comerciales.' })));
    component.enviar(CAMPANA);
    expect(String(exito.calls.mostRecent().args[0])).toContain('Empieza sola cuando se abra el horario');
    iniciarEnvioCampana.and.returnValue(throwError(() => ({ codigo: 'regla', mensaje: 'El envío está apagado' })));
    component.enviar(CAMPANA);
    expect(error).toHaveBeenCalled();
  });

  it('en marcha: barra de avance con enviados, faltan, fuera y fallaron, por qué espera, «Pausar envío» y sin «Enviar campaña»', async () => {
    await montar(
      detalleEnvio({
        enviados: 30,
        pendientes: 60,
        excluidos: 8,
        fallidos: 2,
        hoy: 30,
        automatico: {
          desde: '2026-10-26T15:00:00.000Z',
          por: 'Administradora',
          terminadoEn: null,
          espera: 'Llegó al tope de mensajes de hoy para esta campaña: sigue solo el próximo día de envío.',
          revisadoEn: '2026-10-26T16:00:00.000Z',
        },
      }),
    );
    const raiz = fixture.nativeElement as HTMLElement;
    const avance = raiz.querySelector('[data-prueba="avance"]')!;
    expect(avance.textContent).toContain('Envío en espera');
    expect(avance.textContent).toContain('40 %');
    expect(avance.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('40');
    expect(raiz.querySelector('[data-prueba="avance-enviados"]')?.textContent?.trim()).toBe('30');
    expect(raiz.querySelector('[data-prueba="avance-pendientes"]')?.textContent?.trim()).toBe('60');
    expect(raiz.querySelector('[data-prueba="avance-espera"]')?.textContent).toContain('sigue solo el próximo día');
    expect(raiz.querySelector('[data-prueba="detener-envio"]')?.textContent?.trim()).toBe('Pausar envío');
    expect(raiz.querySelector('[data-prueba="enviar"]')).toBeNull();
  });

  it('mientras se envía sola vuelve a pedir el avance cada 15 s, y para al terminar', async () => {
    jasmine.clock().install();
    try {
      const enMarcha = detalleEnvio({
        automatico: { desde: '2026-10-26T15:00:00.000Z', por: 'A', terminadoEn: null, espera: null, revisadoEn: null },
      });
      await montar(enMarcha);
      const servicio = TestBed.inject(EnvioCampanasService) as unknown as { detalle: () => unknown };
      const detalle = spyOn(servicio, 'detalle').and.returnValue(of({ ...enMarcha, enviados: 3, pendientes: 0, automatico: { ...enMarcha.automatico!, terminadoEn: '2026-10-26T16:00:00.000Z' } }));
      jasmine.clock().tick(CADA_MS_AVANCE + 10);
      expect(detalle).toHaveBeenCalledTimes(1);
      jasmine.clock().tick(CADA_MS_AVANCE * 3);
      expect(detalle).toHaveBeenCalledTimes(1);
    } finally {
      jasmine.clock().uninstall();
    }
  });
});

describe('CampanasComponent · antes de aprobar, por qué queda fuera cada persona', () => {
  it('explica «sin autorización comercial» (primero la plantilla de autorización) y «sin consentimiento»', async () => {
    const enRevision = {
      ...CAMPANA,
      estado: 'en_revision',
      destinatarios: 12,
      excluidos: 790,
      excluidosPorMotivo: [
        { clave: 'sinConsentimiento' as const, motivo: 'Sin consentimiento aceptado en WhatsApp.', total: 600 },
        { clave: 'sinAutorizacionComercial' as const, motivo: 'Sin autorización comercial vigente.', total: 780 },
        { clave: 'cliente' as const, motivo: 'El lead ya es cliente.', total: 1 },
      ],
    };
    await TestBed.configureTestingModule({
      imports: [CampanasComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
        { provide: SupervisionService, useValue: { campanas: () => of({ items: [enRevision] }) } },
        { provide: SesionService, useValue: { puede: () => true, usuario: () => ({ nombreCompleto: 'Otra' }) } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), aviso: jasmine.createSpy('aviso'), error: jasmine.createSpy('error') } },
        { provide: EnvioCampanasService, useValue: envioFalso() },
        { provide: MetricasCampanasService, useValue: metricasFalsas() },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(CampanasComponent);
    fixture.detectChanges();
    const raiz = fixture.nativeElement as HTMLElement;
    expect(raiz.querySelector('[data-prueba="excluidos-por-motivo"]')?.textContent).toContain('790');
    expect(raiz.querySelector('[data-prueba="ayuda-sinAutorizacionComercial"]')?.textContent).toContain('dd_autorizacion_novedades_v1');
    expect(raiz.querySelector('[data-prueba="ayuda-sinConsentimiento"]')?.textContent).toContain('tratamiento de sus datos');
    // Sin ayuda para los motivos que se explican solos.
    expect(raiz.querySelector('[data-prueba="ayuda-cliente"]')).toBeNull();
  });
});

describe('CampanasComponent · el envío apagado', () => {
  async function montar(estado: EstadoEnvioCampanas | 'falla', detalle = detalleEnvio()) {
    const servicio = envioFalso(estado === 'falla' ? estadoEnvio() : estado, detalle);
    if (estado === 'falla') servicio.estado = () => throwError(() => new Error('sin red'));
    await TestBed.configureTestingModule({
      imports: [CampanasComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
        { provide: SupervisionService, useValue: { campanas: () => of({ items: [CAMPANA] }), iniciarEnvioCampana: jasmine.createSpy('iniciarEnvioCampana') } },
        { provide: SesionService, useValue: { puede: () => true, usuario: () => ({ nombreCompleto: 'Aprobadora' }) } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), aviso: jasmine.createSpy('aviso'), error: jasmine.createSpy('error') } },
        { provide: EnvioCampanasService, useValue: servicio },
        { provide: MetricasCampanasService, useValue: metricasFalsas() },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(CampanasComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('encendido: dice cómo sale, en palabras del negocio; el ritmo va en «Detalles», sin costo; deja pausar', async () => {
    const raiz = await montar(estadoEnvio({ estado: 'encendido', encendido: true, configurado: true, motivo: null, bandeja: '6' }));
    const banda = raiz.querySelector('[data-prueba="estado-envio"]')?.textContent ?? '';
    expect(banda).toContain('El envío está encendido');
    expect(banda).toContain('salen solas, poco a poco');
    expect(banda).toContain('nunca domingos ni festivos');
    // sin bandeja de Chatwoot, sin tope de 100000 ni marcadores en la pantalla.
    expect(banda).not.toContain('bandeja');
    expect(banda).not.toContain('[VERIFICAR]');
    expect(banda).not.toContain('por campaña y día');
    expect(raiz.querySelector('[data-prueba="detalles-envio"]')?.textContent).toContain('20 mensajes por minuto');
    expect(raiz.querySelector('[data-prueba="detalles-envio"]')?.textContent ?? '').not.toMatch(/costo|tarifa|por mensaje/i);
    expect(raiz.querySelector<HTMLButtonElement>('[data-prueba="enviar"]')?.disabled).toBeFalse();
    expect(raiz.querySelector('[data-prueba="detener-envio"]')).not.toBeNull();
    expect(raiz.querySelector('[data-prueba="detalle-envio"]')?.textContent).toContain('faltan');
  });

  it('la cabecera tiene «Cómo se usa» a la vista, la diferencia con «Promociones» (con enlace) y cómo lo usa la IA', async () => {
    const raiz = await montar(estadoEnvio());
    const pasos = raiz.querySelectorAll('[data-prueba="cabecera-pasos"] li');
    expect(pasos.length).toBe(4);
    expect(raiz.querySelector('[data-prueba="cabecera-pasos"]')?.textContent).toContain('Aprobar');
    const diferencia = raiz.querySelector('[data-prueba="cabecera-diferencia"]');
    expect(diferencia?.querySelector('a')?.getAttribute('href')).toBe('/panel/promociones');
    expect(raiz.querySelector('[data-prueba="cabecera-uso-ia"]')?.textContent).toContain('no envía campañas');
    expect(raiz.querySelector('[data-prueba="pestana-ya-gestionados"]')?.textContent?.trim()).toBe('Ya atendidos por el equipo');
  });

  it('cada campaña ofrece duplicar, editar el borrador, archivar lo enviado y borrar; las archivadas salen de la lista', async () => {
    const raiz = await montar(estadoEnvio());
    const botones = (accion: string) => raiz.querySelectorAll(`[data-prueba="${accion}-campana"]`).length;
    const tarjetas = raiz.querySelectorAll('li.campana').length;
    expect(tarjetas).toBeGreaterThan(0);
    expect(botones('duplicar')).toBe(tarjetas);
    expect(botones('borrar')).toBe(tarjetas);
    expect(raiz.querySelector('[data-prueba="ver-archivadas"]')).not.toBeNull();
  });

  it('apagado: una línea clara de qué pasa y qué hacer, sin el nombre del ajuste del servidor, y no deja enviar', async () => {
    const raiz = await montar(estadoEnvio());
    expect(raiz.querySelector('[data-prueba="envio-apagado"]')?.textContent).toContain('El envío de campañas está apagado');
    expect(raiz.querySelector('.envio__detalle')?.textContent).toContain('no sale ningún mensaje');
    expect(raiz.querySelector('.envio__detalle')?.textContent).toContain('Lo enciendes arriba, en «Enviar las campañas por WhatsApp».');
    expect(raiz.querySelector('[data-prueba="estado-envio"]')?.textContent).not.toMatch(/CRM_|responsable del CRM|Detalles técnicos|av[ií]sanos|escr[ií]benos/i);
    expect(raiz.querySelector<HTMLButtonElement>('[data-prueba="enviar"]')?.disabled).toBeTrue();
    expect(raiz.querySelector('[data-prueba="detener-envio"]')).toBeNull();
  });

  it('apagado desde el servidor: dice que está frenado por seguridad y no manda a encenderlo arriba', async () => {
    const raiz = await montar(
      estadoEnvio({ motivo: 'El envío de campañas está apagado desde el servidor por seguridad: puedes escribirlas y aprobarlas, pero no sale ningún mensaje.' }),
    );
    const detalle = raiz.querySelector('.envio__detalle')?.textContent ?? '';
    expect(detalle).toContain('Está apagado desde el servidor por seguridad');
    expect(detalle).not.toContain('Lo enciendes arriba');
    expect(detalle).not.toMatch(/av[ií]sanos|escr[ií]benos/i);
  });

  it('mientras la lectura de Chatwoot arranca: «Conectando con Chatwoot…» en neutro, sin «falta configuración», y no deja enviar', async () => {
    const raiz = await montar(
      estadoEnvio({ estado: 'encendido', encendido: true, configurado: false, conectando: true, motivo: 'Conectando con Chatwoot…', bandeja: '4' }),
    );
    expect(raiz.querySelector('[data-prueba="envio-conectando"]')?.textContent).toContain('Conectando con Chatwoot');
    expect(raiz.querySelector('[data-prueba="envio-apagado"]')).toBeNull();
    const texto = raiz.querySelector('[data-prueba="estado-envio"]')?.textContent ?? '';
    expect(texto).toContain('salen solas cuando termine');
    expect(texto).not.toContain('Le falta configuración');
    expect(texto).not.toContain('CRM_LEER_CHATWOOT');
    expect(raiz.querySelector<HTMLButtonElement>('[data-prueba="enviar"]')?.disabled).toBeTrue();
  });

  it('encendido sin bandeja: dice que no puede salir nada y por qué, y no deja enviar', async () => {
    const raiz = await montar(
      estadoEnvio({ estado: 'sin_configurar', encendido: true, motivo: 'falta la bandeja de WhatsApp de la línea (CRM_ENVIO_CAMPANAS_BANDEJA)' }),
    );
    const banda = raiz.querySelector('[data-prueba="estado-envio"]')?.textContent ?? '';
    expect(raiz.querySelector('[data-prueba="envio-apagado"]')?.textContent).toContain('El envío no está listo');
    // Un motivo con nombres de ajustes del servidor no se enseña: se dice qué pasa y qué hacer.
    expect(banda).toContain('Falta terminar la conexión con WhatsApp');
    expect(banda).not.toMatch(/CRM_|Detalles técnicos/);
    expect(raiz.querySelector<HTMLButtonElement>('[data-prueba="enviar"]')?.disabled).toBeTrue();
  });

  it('sin configurar con un motivo en llano: lo enseña tal cual', async () => {
    const raiz = await montar(
      estadoEnvio({ estado: 'sin_configurar', encendido: true, motivo: 'El envío está encendido, pero falta elegir la línea de WhatsApp por la que salen las campañas: no se envía nada.' }),
    );
    expect(raiz.querySelector('.envio__detalle')?.textContent).toContain('falta elegir la línea de WhatsApp');
    expect(raiz.querySelector<HTMLButtonElement>('[data-prueba="enviar"]')?.disabled).toBeTrue();
  });

  it('si no se pudo leer el interruptor, no ofrece enviar', async () => {
    const raiz = await montar('falla');
    expect(raiz.querySelector('[data-prueba="envio-apagado"]')?.textContent).toContain('No pudimos comprobar si el envío está encendido');
    expect(raiz.querySelector<HTMLButtonElement>('[data-prueba="enviar"]')?.disabled).toBeTrue();
  });

  it('una campaña detenida enseña quién la detuvo y ofrece reanudar en vez de enviar', async () => {
    const raiz = await montar(
      estadoEnvio({ estado: 'encendido', encendido: true, configurado: true, motivo: null, bandeja: '4' }),
      detalleEnvio({ detenida: { en: '2026-10-26T15:00:00.000Z', por: 'Aprobadora', motivo: 'Queja de un cliente' } }),
    );
    expect(raiz.querySelector('[data-prueba="envio-detenido"]')?.textContent).toContain('Aprobadora');
    expect(raiz.querySelector('[data-prueba="reanudar-envio"]')).not.toBeNull();
    expect(raiz.querySelector('[data-prueba="enviar"]')).toBeNull();
  });
});

describe('CampanasComponent · botones por rol', () => {
  const ENCENDIDO = estadoEnvio({ estado: 'encendido', encendido: true, configurado: true, motivo: null, bandeja: '4' });
  const DETENIDA = detalleEnvio({ detenida: { en: '2026-10-26T15:00:00.000Z', por: 'Aprobadora', motivo: null } });

  async function montar(permisos: string[], detalle = detalleEnvio(), soloLectura = false, campanas: CampanaVista[] = [CAMPANA]) {
    await TestBed.configureTestingModule({
      imports: [CampanasComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
        { provide: SupervisionService, useValue: { campanas: () => of({ items: campanas }), iniciarEnvioCampana: jasmine.createSpy('iniciarEnvioCampana') } },
        {
          provide: SesionService,
          useValue: { puede: (p: string) => permisos.includes(p), soloLectura: () => soloLectura, usuario: () => ({ nombreCompleto: 'Otra' }) },
        },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), aviso: jasmine.createSpy('aviso'), error: jasmine.createSpy('error') } },
        { provide: EnvioCampanasService, useValue: envioFalso(ENCENDIDO, detalle) },
        { provide: MetricasCampanasService, useValue: metricasFalsas() },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(CampanasComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  /** Asesor comercial: solo ve. */
  const VER = ['campana:leer'];
  /** Gestión del negocio y Supervisión (111): ven, administran y envían. */
  const GESTION_Y_SUPERVISION = [...VER, 'campana:administrar', 'campana:enviar'];
  const EN_REVISION: CampanaVista = { ...CAMPANA, id: 'c-2', estado: 'en_revision', creadaPor: 'Autora', aprobadaPor: null, aprobadaEn: null };

  it('quien administra sin poder enviar (por si se vuelve a «solo Gestión envía»): pausa, pero no ve «Enviar campaña» y lo dice', async () => {
    const raiz = await montar([...VER, 'campana:administrar']);
    expect(raiz.querySelector('[data-prueba="enviar"]')).toBeNull();
    expect(raiz.querySelector('[data-prueba="detener-envio"]')).not.toBeNull();
    expect(raiz.querySelector('[data-prueba="solo-admin-envia"]')?.textContent).toContain('Gestión del negocio o Supervisión');
    TestBed.resetTestingModule();
    const detenida = await montar([...VER, 'campana:administrar'], DETENIDA);
    expect(detenida.querySelector('[data-prueba="reanudar-envio"]')).toBeNull();
  });

  it('Gestión y Supervisión: «Nueva campaña», aprobar la ajena, pausar, «Enviar campaña» y, pausada, «Reanudar envío»', async () => {
    const raiz = await montar(GESTION_Y_SUPERVISION, detalleEnvio(), false, [EN_REVISION, CAMPANA]);
    expect(raiz.querySelector('app-cabecera-pagina button')?.textContent).toContain('CAMPANAS.NUEVA');
    expect(raiz.querySelector('[data-prueba="aprobar"]')).not.toBeNull();
    expect(raiz.querySelector('[data-prueba="detener-envio"]')).not.toBeNull();
    expect(raiz.querySelector<HTMLButtonElement>('[data-prueba="enviar"]')?.disabled).toBeFalse();
    expect(raiz.querySelector('[data-prueba="solo-admin-envia"]')).toBeNull();
    TestBed.resetTestingModule();
    const detenida = await montar(GESTION_Y_SUPERVISION, DETENIDA);
    expect(detenida.querySelector('[data-prueba="reanudar-envio"]')).not.toBeNull();
  });

  it('Asesor comercial (solo campana:leer) y Auditoría (solo lectura): ven las campañas y ningún botón que cambie algo', async () => {
    for (const [permisos, soloLectura] of [
      [VER, false],
      [GESTION_Y_SUPERVISION, true],
    ] as const) {
      const raiz = await montar([...permisos], detalleEnvio(), soloLectura, [EN_REVISION, CAMPANA]);
      expect(raiz.querySelectorAll('li.campana').length).toBe(2);
      expect(raiz.querySelector('app-cabecera-pagina button')).toBeNull();
      for (const boton of ['aprobar', 'detener-envio', 'enviar', 'reanudar-envio', 'solo-admin-envia']) {
        expect(raiz.querySelector(`[data-prueba="${boton}"]`)).withContext(boton).toBeNull();
      }
      expect(raiz.querySelector('[data-prueba="etapas-excluidas"]')?.textContent?.trim()).toBe('Etapas excluidas');
      TestBed.resetTestingModule();
    }
  });

  it('una cancelada sin aprobar no dice «La aprobó: Nadie todavía» y tiene su filtro «Cancelada»', async () => {
    const cancelada = { ...CAMPANA, id: 'c-cancelada', estado: 'cancelada', aprobadaPor: null, aprobadaEn: null } as CampanaVista;
    const raiz = await montar(GESTION_Y_SUPERVISION, detalleEnvio(), false, [CAMPANA, cancelada]);
    const tarjetas = Array.from(raiz.querySelectorAll('li.campana'));
    const deCancelada = tarjetas.find(t => !t.querySelector('[data-prueba="enviar"]') && /Cancelada/i.test(t.textContent ?? ''));
    expect(deCancelada?.textContent).not.toContain('CAMPANAS.SIN_APROBAR');
    expect(raiz.textContent).toContain('Cancelada (1)');
  });

  it('ADMIN (con campana:enviar): ve «Enviar campaña» y, detenida, «Reanudar envío»; sin la nota', async () => {
    const raiz = await montar(GESTION_Y_SUPERVISION);
    expect(raiz.querySelector<HTMLButtonElement>('[data-prueba="enviar"]')?.disabled).toBeFalse();
    expect(raiz.querySelector('[data-prueba="solo-admin-envia"]')).toBeNull();
    TestBed.resetTestingModule();
    const detenida = await montar(GESTION_Y_SUPERVISION, DETENIDA);
    expect(detenida.querySelector('[data-prueba="reanudar-envio"]')).not.toBeNull();
  });

  it('sin el permiso de Campañas (Recepción, Profesional, Auxiliar, IA): ningún botón de envío', async () => {
    const raiz = await montar(['perfil:leer']);
    expect(raiz.querySelector('[data-prueba="enviar"]')).toBeNull();
    expect(raiz.querySelector('[data-prueba="detener-envio"]')).toBeNull();
    expect(raiz.querySelector('[data-prueba="solo-admin-envia"]')).toBeNull();
  });
});

describe('CampanasComponent · público, plantilla y excluidos por motivo', () => {
  it('enseña el segmento guardado, la categoría de la plantilla y cuántos quedan fuera por cada motivo', async () => {
    const ampliada = {
      ...CAMPANA,
      estado: 'en_revision',
      segmento: 'guardado',
      segmentoGuardado: { id: 's-1', nombre: 'Tibios con interés en el plan premium' },
      plantilla: { id: 'p-1', nombre: 'reagendar_asesoria', categoria: 'marketing' as const, categoriaMeta: null, estado: 'aprobada' as const },
      excluidos: 3,
      excluidosPorMotivo: [
        { clave: 'etapa' as const, motivo: 'Está en una etapa excluida del pipeline.', total: 2 },
        { clave: 'cliente' as const, motivo: 'El lead ya es cliente.', total: 1 },
      ],
      exclusionEtapasPropia: false,
    };
    await TestBed.configureTestingModule({
      imports: [CampanasComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
        { provide: SupervisionService, useValue: { campanas: () => of({ items: [ampliada] }) } },
        { provide: SesionService, useValue: { puede: () => true, usuario: () => ({ nombreCompleto: 'Otra' }) } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'aviso', 'error']) },
        { provide: EnvioCampanasService, useValue: envioFalso() },
        { provide: MetricasCampanasService, useValue: metricasFalsas() },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(CampanasComponent);
    fixture.detectChanges();
    const raiz = fixture.nativeElement as HTMLElement;
    expect(raiz.querySelector('[data-prueba="publico"]')?.textContent).toContain('Tibios con interés en el plan premium');
    expect(raiz.querySelector('[data-prueba="plantilla"]')?.textContent).toContain('Marketing');
    const motivos = raiz.querySelector('[data-prueba="excluidos-por-motivo"]')?.textContent ?? '';
    expect(motivos).toContain('Etapa excluida');
    expect(motivos).toContain('Ya es cliente');
    expect(raiz.querySelector('[data-prueba="etapas-excluidas"]')?.textContent?.trim()).toBe('Etapas excluidas');
  });
});

describe('CampanasComponent · métricas por campaña', () => {
  const MEDIDA: MetricasCampana = {
    campanaId: 'c-1',
    nombre: 'Reagendar',
    estado: 'enviada',
    publico: 'Segmento del ciclo del cliente: no_asistio',
    ventana: { primerEnvio: '2026-11-02T15:00:00.000Z', ultimoEnvio: '2026-11-02T15:00:00.000Z', hasta: '2026-12-02T15:00:00.000Z', abierta: false },
    enviados: 3,
    entregados: { valor: null, motivo: 'Sin dato: el CRM sabe que Chatwoot aceptó el mensaje, no que Meta lo entregó.' },
    respuestas: { valor: null, motivo: 'Sin dato: el registro de respuestas está apagado.' },
    agendaron: 1,
    reactivacion: { valor: null, reactivados: null, motivo: 'Sin dato: el registro de respuestas está apagado.', cotaInferior: 33.3, formula: 'Tasa de reactivación = …' },
    citasReagendadas: { valor: 0, formula: 'Citas reagendadas = …' },
    ingreso: { valorCop: 0, pagos: 0, formula: 'Ingreso atribuido = …' },
  };

  async function montar(puedeVer: boolean, metricas: ReturnType<typeof metricasFalsas>) {
    await TestBed.configureTestingModule({
      imports: [CampanasComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
        { provide: SupervisionService, useValue: { campanas: () => of({ items: [CAMPANA, { ...CAMPANA, id: 'c-2', nombre: 'En borrador', estado: 'borrador' }] }) } },
        // Las métricas son parte de Campañas: salen con su permiso (antes pedían el de Dirección).
        { provide: SesionService, useValue: { puede: (permiso: string) => permiso !== 'campana:leer' || puedeVer, usuario: () => ({ nombreCompleto: 'Otra' }) } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), aviso: jasmine.createSpy('aviso'), error: jasmine.createSpy('error') } },
        { provide: EnvioCampanasService, useValue: envioFalso() },
        { provide: MetricasCampanasService, useValue: metricas },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(CampanasComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('con panel:ejecutivo pide el reporte una vez y pone la tarjeta con la fórmula solo en la campaña medida', async () => {
    const metricas = metricasFalsas(reporteMetricas([MEDIDA]));
    const raiz = await montar(true, metricas);
    expect(metricas.reporte).toHaveBeenCalledTimes(1);
    const tarjetas = raiz.querySelectorAll('[data-prueba="metricas-campana"]');
    expect(tarjetas.length).toBe(1);
    expect(tarjetas[0]?.closest('li')?.querySelector('.campana__nombre')?.textContent).toContain('Reagendar');
    expect(tarjetas[0]?.textContent).toContain('Ingreso atribuido = …');
    expect(tarjetas[0]?.textContent ?? '').not.toMatch(/costo|rentabilidad|ROI|tarifa/i);
    expect(raiz.querySelector('[data-prueba="aviso-art-55"]')?.textContent).toContain('no garantías de resultados');
    expect(raiz.querySelector('[data-prueba="metricas-regla"]')?.textContent).toContain('plazo propuesto');
  });

  it('sin el permiso de Campañas no pide las métricas ni enseña la tarjeta', async () => {
    const metricas = metricasFalsas(reporteMetricas([MEDIDA]));
    const raiz = await montar(false, metricas);
    expect(metricas.reporte).not.toHaveBeenCalled();
    expect(raiz.querySelector('[data-prueba="metricas-campana"]')).toBeNull();
    expect(raiz.querySelector('[data-prueba="metricas-regla"]')).toBeNull();
    expect(raiz.querySelectorAll('.campana').length).toBe(2);
  });

  it('si el reporte falla lo dice, y la lista de campañas sigue', async () => {
    const raiz = await montar(true, metricasFalsas('falla'));
    expect(raiz.querySelector('[data-prueba="metricas-fallo"]')?.textContent).toContain('No pudimos cargar el resultado de las campañas');
    expect(raiz.querySelector('[data-prueba="metricas-campana"]')).toBeNull();
    expect(raiz.querySelectorAll('.campana').length).toBe(2);
  });
});

describe('CampanasComponent ·  «Permitir con aviso»: aprobar un texto con aviso', () => {
  const AVISO = 'Este texto menciona «dosis». Revísalo antes de aprobar: los mensajes de campaña no deberían dar indicaciones delicadas.';
  let aprobarCampana: jasmine.Spy;
  let abrir: jasmine.Spy;

  async function montar(campana: CampanaPanel) {
    aprobarCampana = jasmine.createSpy('aprobarCampana').and.returnValue(of(campana));
    await TestBed.configureTestingModule({
      imports: [CampanasComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
        { provide: SupervisionService, useValue: { campanas: () => of({ items: [campana] }), aprobarCampana } },
        { provide: SesionService, useValue: { puede: () => true, usuario: () => ({ nombreCompleto: 'Aprobadora' }) } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), aviso: jasmine.createSpy('aviso'), error: jasmine.createSpy('error') } },
        { provide: EnvioCampanasService, useValue: envioFalso() },
        { provide: MetricasCampanasService, useValue: metricasFalsas() },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(CampanasComponent);
    abrir = spyOn((fixture.componentInstance as unknown as { dialogo: { open: () => unknown } }).dialogo, 'open').and.returnValue({ afterClosed: () => of(true) });
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('con «dosis»: la tarjeta enseña la línea en calma y aprobar pide la casilla «Lo revisé, apruebo el texto así»', async () => {
    const raiz = await montar({
      ...CAMPANA,
      estado: 'en_revision',
      creadaPor: 'Autora',
      mensaje: 'En tu control ajustamos la dosis.',
      avisos: [{ tipo: 'indicacion_dosis' as const, regla: 'dosis', fragmento: 'dosis', texto: AVISO }],
    });
    const linea = raiz.querySelector('[data-prueba="aviso-contenido"]');
    expect(linea?.textContent?.trim()).toBe(AVISO);
    expect(linea?.textContent).not.toMatch(/bloque|peligro/i);
    raiz.querySelector<HTMLButtonElement>('[data-prueba="aprobar"]')!.click();
    const datos = (abrir.calls.mostRecent().args[1] as { data: { avisos?: string[]; casilla?: string } }).data;
    expect(datos.avisos).toEqual([AVISO]);
    expect(datos.casilla).toBe('Lo revisé, apruebo el texto así');
    expect(aprobarCampana).toHaveBeenCalledOnceWith('c-1', true, undefined, true);
  });

  it('con precio y oferta («$1.700.000», «sin costo»): sin aviso, sin casilla, y se aprueba como siempre', async () => {
    const raiz = await montar({
      ...CAMPANA,
      estado: 'en_revision',
      creadaPor: 'Autora',
      mensaje: 'Asesoría sin costo y Plan premium en $1.700.000 (su valor es $2.300.000).',
      avisos: [],
    });
    expect(raiz.querySelector('[data-prueba="aviso-contenido"]')).toBeNull();
    raiz.querySelector<HTMLButtonElement>('[data-prueba="aprobar"]')!.click();
    const datos = (abrir.calls.mostRecent().args[1] as { data: { avisos?: string[]; casilla?: string } }).data;
    expect(datos.avisos).toBeUndefined();
    expect(datos.casilla).toBeUndefined();
    expect(aprobarCampana).toHaveBeenCalledOnceWith('c-1', true, undefined, false);
  });
});

describe('CampanasComponent · envío programado', () => {
  let fixture: ComponentFixture<CampanasComponent>;
  let component: CampanasComponent;
  let cancelarProgramacionCampana: jasmine.Spy;
  let abrir: jasmine.Spy;

  const PROGRAMADA: CampanaPanel = {
    ...CAMPANA,
    programacion: { para: '2026-10-27T14:00:00.000Z', por: 'Aprobadora', estado: 'programada', motivo: null },
  };
  const NO_SALIO: CampanaPanel = {
    ...CAMPANA,
    id: 'c-2',
    nombre: 'Promo noviembre',
    programacion: {
      para: '2026-10-26T16:00:00.000Z',
      por: 'Aprobadora',
      estado: 'no_salio',
      motivo: 'No salió a la hora programada. La plantilla dejó de estar aprobada por Meta.',
    },
  };

  async function montar(items: CampanaPanel[]) {
    cancelarProgramacionCampana = jasmine.createSpy('cancelarProgramacionCampana').and.returnValue(of(CAMPANA));
    await TestBed.configureTestingModule({
      imports: [CampanasComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
        { provide: SupervisionService, useValue: { campanas: () => of({ items }), cancelarProgramacionCampana } },
        { provide: SesionService, useValue: { puede: () => true, usuario: () => ({ nombreCompleto: 'Aprobadora' }) } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), aviso: jasmine.createSpy('aviso'), error: jasmine.createSpy('error') } },
        { provide: EnvioCampanasService, useValue: envioFalso(estadoEnvio({ estado: 'encendido', encendido: true, configurado: true, motivo: null, bandeja: '6' })) },
        { provide: MetricasCampanasService, useValue: metricasFalsas() },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CampanasComponent);
    component = fixture.componentInstance;
    abrir = spyOn((component as unknown as { dialogo: { open: () => unknown } }).dialogo, 'open').and.returnValue({ afterClosed: () => of(true) });
    fixture.detectChanges();
  }

  afterEach(() => fixture?.destroy());

  it('programada: se ve «Programada» con la fecha, se cambia o se cancela; no ofrece «Programar envío»', async () => {
    await montar([PROGRAMADA]);
    const raiz = fixture.nativeElement as HTMLElement;
    expect(raiz.querySelector('.campana__estado')?.textContent?.trim()).toBe('Programada');
    expect(raiz.querySelector('[data-prueba="programada"]')?.textContent).toContain('hora local');
    expect(raiz.querySelector('[data-prueba="programar"]')).toBeNull();
    expect(raiz.querySelector('[data-prueba="detener-envio"]')).toBeNull();
    expect(raiz.querySelector('[data-filtro="programada"]')?.textContent).toContain('Programada (1)');
    raiz.querySelector<HTMLButtonElement>('[data-prueba="cambiar-programacion"]')!.click();
    expect((abrir.calls.mostRecent().args[1] as { data: { programadaPara: string } }).data.programadaPara).toBe(PROGRAMADA.programacion!.para);
    raiz.querySelector<HTMLButtonElement>('[data-prueba="cancelar-programacion"]')!.click();
    expect(cancelarProgramacionCampana).toHaveBeenCalledOnceWith('c-1');
  });

  it('no salió: se ve el motivo y se puede programar de nuevo', async () => {
    await montar([NO_SALIO]);
    const raiz = fixture.nativeElement as HTMLElement;
    expect(raiz.querySelector('.campana__estado')?.textContent?.trim()).toBe('CAMPANAS.ESTADO_APROBADA');
    expect(raiz.querySelector('[data-prueba="programada-no-salio"]')?.textContent).toContain('dejó de estar aprobada por Meta');
    expect(raiz.querySelector('[data-prueba="programar"]')?.textContent?.trim()).toBe('Programar envío');
    expect(raiz.querySelector('[data-prueba="cancelar-programacion"]')).toBeNull();
    component.programar(NO_SALIO);
    expect((abrir.calls.mostRecent().args[1] as { data: { programadaPara: string | null } }).data.programadaPara).toBeNull();
  });
});

describe('CampanasComponent · mensajes automáticos', () => {
  let fixture: ComponentFixture<CampanasComponent>;
  let abrir: jasmine.Spy;

  const AUTOMATICO: CampanaPanel = {
    ...CAMPANA,
    id: 'm-1',
    nombre: 'Confirmar la asesoría',
    tipo: 'automatico',
    destinatarios: 0,
    plantilla: { id: 't-1', nombre: 'confirmar_asesoria_k3x9', categoria: 'utility', categoriaMeta: null, estado: 'rechazada', motivoMeta: 'El texto parece promocional [EJEMPLO]' },
  };

  async function montar(lista: CampanaPanel[]) {
    await TestBed.configureTestingModule({
      imports: [CampanasComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
        { provide: SupervisionService, useValue: { campanas: () => of({ items: lista }) } },
        { provide: SesionService, useValue: { puede: () => true, usuario: () => ({ nombreCompleto: 'Aprobadora' }) } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), aviso: jasmine.createSpy('aviso'), error: jasmine.createSpy('error') } },
        { provide: EnvioCampanasService, useValue: envioFalso(estadoEnvio({ estado: 'encendido', encendido: true, configurado: true, motivo: null, bandeja: '6' }), detalleEnvio({ campanaId: 'm-1', pendientes: 1, enviados: 4 })) },
        { provide: MetricasCampanasService, useValue: metricasFalsas() },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CampanasComponent);
    abrir = spyOn((fixture.componentInstance as unknown as { dialogo: { open: () => unknown } }).dialogo, 'open').and.returnValue({ afterClosed: () => of(undefined) });
    fixture.detectChanges();
  }

  afterEach(() => fixture?.destroy());

  it('sin lista ni «Enviar»: dice a quién le llega, cómo va en Meta y, si Meta lo rechazó, ofrece corregir y reenviar', async () => {
    await montar([AUTOMATICO]);
    const raiz = fixture.nativeElement as HTMLElement;
    const texto = (prueba: string) => (raiz.querySelector(`[data-prueba="${prueba}"]`)?.textContent ?? '').replace(/\s+/g, ' ').trim();
    expect(texto('tipo-automatico')).toBe('Mensaje automático');
    expect(texto('publico')).toContain('regla del pipeline');
    expect(texto('estado-meta')).toContain('Rechazada por Meta: El texto parece promocional [EJEMPLO]');
    expect(texto('conteo-automatico')).toContain('Le llegó a 4 personas');
    for (const boton of ['enviar', 'programar', 'detener-envio']) expect(raiz.querySelector(`[data-prueba="${boton}"]`)).withContext(boton).toBeNull();
    raiz.querySelector<HTMLButtonElement>('[data-prueba="corregir-reenviar"]')!.click();
    const [componente, config] = abrir.calls.mostRecent().args as [unknown, { data: { mensaje: { id: string; categoria: string } } }];
    expect(componente).toBe(FormularioMensajeAutomaticoComponent);
    expect(config.data.mensaje.id).toBe('m-1');
    expect(config.data.mensaje.categoria).toBe('utility');
  });

  it('esperando a Meta: lo dice con cuánto suele tardar; «Nuevo mensaje automático» abre su formulario', async () => {
    await montar([{ ...AUTOMATICO, plantilla: { ...AUTOMATICO.plantilla!, estado: 'en_revision', motivoMeta: null } }]);
    const raiz = fixture.nativeElement as HTMLElement;
    expect(raiz.querySelector('[data-prueba="estado-meta"]')?.textContent).toContain('Esperando a Meta');
    expect(raiz.querySelector('[data-prueba="estado-meta"]')?.textContent).toContain('hasta un día');
    expect(raiz.querySelector('[data-prueba="corregir-reenviar"]')).toBeNull();
    raiz.querySelector<HTMLButtonElement>('[data-prueba="nuevo-automatico"]')!.click();
    expect(abrir.calls.mostRecent().args[0]).toBe(FormularioMensajeAutomaticoComponent);
  });
});
