import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import type { IntegracionVista, Lista } from '@bizzgrowth-crm/contratos';
import { SesionService } from '../../../../core/shared/services/sesion.service';
import { SupervisionService } from '../../../../core/shared/services/supervision.service';
import { EstadoServiciosComponent, filasServicio } from './estado-servicios.component';

/**
 * «Chatwoot y la IA», en «Conexiones»: los servicios que no tienen fila propia (WhatsApp ya la tiene), con
 * el chip de estado de las demás conexiones, sin jerga y con «Comprobar ahora». Datos inventados.
 */

const SEMAFORO = {
  items: [
    { codigo: 'crm-api', nombre: 'API del CRM', estado: 'ok', detalle: 'Responde.', ms: 10 },
    { codigo: 'chatwoot', nombre: 'Chatwoot (bandeja de las asesoras)', estado: 'ok', detalle: 'Responde y acepta el token del CRM.', ms: 120 },
    { codigo: 'whatsapp', nombre: 'WhatsApp (línea en Chatwoot)', estado: 'ok', detalle: 'La bandeja existe.', ms: 90 },
    { codigo: 'agente-ia', nombre: 'Agente de IA', estado: 'error', detalle: 'El agente no respondió en 4 s.', ms: 4001 },
    {
      codigo: 'llm-gateway',
      nombre: 'Pasarela del modelo (LLM)',
      estado: 'ok',
      detalle: 'Responde.',
      ms: 30,
      modelo: {
        enUso: 'Anthropic (Claude)',
        ultimo: 'Anthropic (Claude)',
        ultimoEn: '2026-11-18T14:59:00.000Z',
        modo: 'orden',
        respaldos24h: 2,
        fallaron: ['DeepSeek'],
        claveRechazada: [],
        enPausa: ['DeepSeek'],
        aviso: 'DeepSeek dejó de responder en las últimas 24 horas. Ya se avisó para revisarlo.',
      },
    },
  ],
  comprobadoEn: '2026-11-18T15:00:00.000Z',
};

describe('EstadoServiciosComponent · Chatwoot y la IA', () => {
  let fixture: ComponentFixture<EstadoServiciosComponent>;
  let integraciones: jasmine.Spy;

  async function montar(falla = false): Promise<void> {
    integraciones = jasmine
      .createSpy('integraciones')
      .and.returnValue(falla ? throwError(() => new Error('caído')) : of(SEMAFORO as unknown as Lista<IntegracionVista>));
    await TestBed.configureTestingModule({
      imports: [EstadoServiciosComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: SupervisionService, useValue: { integraciones } },
        { provide: SesionService, useValue: { puede: () => true, usuario: signal({ id: 'u-1' }), cuentaActiva: signal(null), cuentaId: () => null } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(EstadoServiciosComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const texto = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  it('solo Chatwoot, la IA de WhatsApp y su servicio, cada uno con su chip y sin jerga', async () => {
    await montar();
    const filas = Array.from(raiz().querySelectorAll('[data-conector]')).map(f => f.getAttribute('data-conector'));
    expect(filas).toEqual(['chatwoot', 'agente-ia', 'llm-gateway']);
    expect(raiz().querySelector('[data-conector="agente-ia"]')!.getAttribute('data-estado')).toBe('falla');
    expect(raiz().querySelector('[data-conector="chatwoot"]')!.getAttribute('data-estado')).toBe('conectado');
    const todo = texto(raiz());
    for (const jerga of ['CRM_', 'token', 'LLM', 'Pasarela', ' ms']) expect(todo).not.toContain(jerga);
    expect(texto(raiz().querySelector('[data-prueba="servicios-momento"]'))).toContain('Comprobado el');
  });

  it('el servicio de la IA dice qué proveedor responde y avisa de las fallas; su saldo, en un solo lugar, a un clic', async () => {
    await montar();
    const fila = raiz().querySelector('[data-conector="llm-gateway"]')!;
    expect(texto(fila)).toContain('DeepSeek dejó de responder');
    expect(texto(fila.querySelector('[data-prueba="fc-resumen"]'))).toContain('En uso: Anthropic (Claude) · último en responder: Anthropic (Claude). DeepSeek dejó de responder');
    // Las cifras del saldo no se repiten aquí: «Saldo y aviso» lleva a «Proveedores y claves», como la voz.
    const enlace = fila.querySelector('[data-prueba="servicios-saldo-ia"]')!;
    expect(enlace.getAttribute('href')).toBe('/panel/ia/proveedores-y-claves');
    expect(raiz().querySelectorAll('[data-prueba="servicios-saldo-ia"]').length).toBe(1);
    expect(texto(raiz())).not.toMatch(/recarg|tokens|consumo|gast[oa]|USD/i);
  });

  it('si la comprobación falla lo dice, y «Comprobar ahora» la vuelve a pedir', async () => {
    await montar(true);
    expect(texto(raiz().querySelector('[data-prueba="servicios-fallo"]'))).toContain('No pudimos comprobar');
    integraciones.and.returnValue(of(SEMAFORO as unknown as Lista<IntegracionVista>));
    (raiz().querySelector('[data-prueba="servicios-comprobar"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(integraciones).toHaveBeenCalledTimes(2);
    expect(raiz().querySelector('[data-prueba="servicios-fallo"]')).toBeNull();
  });

  it('filasServicio: deja fuera lo que no se muestra, respeta el orden, no dice topes y lleva el aviso de Chatwoot', () => {
    expect(filasServicio(SEMAFORO.items as IntegracionVista[]).map(f => f.codigo)).toEqual(['chatwoot', 'agente-ia', 'llm-gateway']);
    const modelo = { enUso: 'DeepSeek', ultimo: null, ultimoEn: null, modo: 'rotar', respaldos24h: 0, fallaron: [], claveRechazada: [], enPausa: [], aviso: null, topes: { tokensDia: 20_000_000 } };
    const ia = filasServicio([{ codigo: 'llm-gateway', nombre: 'x', estado: 'ok', detalle: '', modelo } as unknown as IntegracionVista])[0]!;
    expect(ia.nota).toBe('En uso: DeepSeek · se turnan las conversaciones');
    expect(ia.aviso).toBeNull();
    expect(JSON.stringify(ia)).not.toMatch(/tope|token|20000000/u);
    const aviso = 'El CRM no lee la línea 8 «UVA [EJEMPLO]»: sus conversaciones no entran al CRM ni al pipeline. Pídelo a soporte.';
    const chatwoot = filasServicio([{ codigo: 'chatwoot', nombre: 'x', estado: 'ok', detalle: '', aviso } as IntegracionVista])[0]!;
    expect(chatwoot.estado).toBe('conectado');
    expect(chatwoot.aviso).toBe(aviso);
    expect(filasServicio([{ codigo: 'chatwoot', nombre: 'x', estado: 'raro', detalle: '' } as IntegracionVista])[0]!.estado).toBeNull();
  });
});
