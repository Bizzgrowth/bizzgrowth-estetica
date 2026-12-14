import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import type { CodigoPermiso, RegistroAccesoVista } from '@bizzgrowth-crm/contratos';
import { AjustesService } from '../../../core/shared/services/ajustes.service';
import { ApiService } from '../../../core/shared/services/api.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { AuditoriaComponent } from './auditoria.component';
import { elegirOpcion } from '../../../core/shared/components/selector/selector.testing';

/**
 * TRAZABILIDAD: la pestaña «Accesos» de Auditoría. Solo con `auditoria:accesos`; los filtros
 * van al servidor (`GET /api/accesos`), persona e IP al pulsar Enter; cada fila abre su detalle. Datos inventados.
 */

const ACCESOS: RegistroAccesoVista[] = [
  {
    id: 'a-1',
    tipo: 'accion',
    origen: 'chatwoot',
    evento: 'ia_linea_apagada',
    resultado: null,
    persona: { tipo: 'chatwoot', id: '5', nombre: 'Cuenta de prueba [EJEMPLO]', correo: null },
    equipo: { ip: '203.0.113.30', navegador: 'Chrome 131', sistema: 'Windows 10/11', equipo: 'computador', dispositivo: '3f2b8c1e-0a4d-4b6f-9e21-5c7d8e9f0a1b' },
    detalle: { despues: { bandeja: '4', encendidoAntes: true, encendidoDespues: false } },
    ocurridoEn: '2026-11-18T23:44:00.000Z',
  },
  {
    id: 'a-2',
    tipo: 'acceso',
    origen: 'crm',
    evento: 'inicio_fallido',
    resultado: 'usuario_desconocido',
    persona: { tipo: 'desconocida', id: null, nombre: null, correo: 'nadie@ejemplo.invalid' },
    equipo: { ip: '198.51.100.20', navegador: 'Safari 17', sistema: 'iOS 17', equipo: 'celular', dispositivo: null },
    detalle: null,
    ocurridoEn: '2026-11-18T23:40:00.000Z',
  },
];

describe('Auditoría · pestaña «Accesos»', () => {
  let fixture: ComponentFixture<AuditoriaComponent>;
  let get: jasmine.Spy;

  async function montar(permisos: CodigoPermiso[]): Promise<void> {
    get = jasmine.createSpy('get').and.callFake(() => of({ items: ACCESOS, tope: 300 }));
    await TestBed.configureTestingModule({
      imports: [AuditoriaComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: AjustesService, useValue: { auditoria: () => of({ items: [] }) } },
        { provide: ApiService, useValue: { get } },
        {
          provide: SesionService,
          useValue: {
            puede: (p: CodigoPermiso) => permisos.includes(p),
            usuario: signal({ id: 'u-prueba', permisos }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: jasmine.createSpy('open') } })
      .compileComponents();
    fixture = TestBed.createComponent(AuditoriaComponent);
    await estabilizar();
  }

  async function estabilizar(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const el = <T extends HTMLElement = HTMLElement>(selector: string) => raiz().querySelector<T>(selector);

  it('sin `auditoria:accesos` (Supervisión) no hay pestaña ni se pide nada', async () => {
    await montar(['auditoria:leer']);
    expect(el('[data-vista="accesos"]')).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it('con el permiso: la pestaña pide los accesos y pinta quién (legible), qué, IP y equipo, sin marcas ni identificadores', async () => {
    await montar(['auditoria:leer', 'auditoria:accesos']);
    el('[data-vista="accesos"]')!.click();
    await estabilizar();
    expect(get).toHaveBeenCalledWith('accesos', { desde: null, hasta: null, tipo: null, origen: null, persona: null, ip: null });
    const filas = Array.from(raiz().querySelectorAll<HTMLElement>('[data-acceso]'));
    expect(filas.length).toBe(2);
    expect(filas[0]!.textContent).toContain('Chatwoot: Cuenta de prueba [EJEMPLO]');
    expect(filas[0]!.textContent).not.toContain('#5');
    expect(filas[0]!.textContent).toContain('Apagó la IA de una línea');
    expect(filas[0]!.textContent).toContain('203.0.113.30');
    expect(filas[0]!.textContent).toContain('Chrome 131 · Windows 10/11 · Computador');
    expect(filas[0]!.textContent).withContext('sin la marca del equipo').not.toContain('3f2b8c1e');
    expect(filas[1]!.textContent).toContain('Nadie con «nadie@ejemplo.invalid»');
    expect(filas[1]!.textContent).toContain('Intento fallido · correo que no existe');
    expect(filas[1]!.classList).toContain('accesos-fila--fallida');
    // El detalle de la fila: qué cambió.
    filas[0]!.click();
    await estabilizar();
    expect(el('[data-detalle-acceso]')!.textContent).toContain('despues.encendidoDespues');
    // El aviso de retención y de lo que no se puede saber.
    expect(raiz().textContent).toContain('Se guardan 12 meses');
  });

  it('tipo va al servidor al cambiar; persona e IP, al pulsar Enter', async () => {
    await montar(['auditoria:leer', 'auditoria:accesos']);
    el('[data-vista="accesos"]')!.click();
    await estabilizar();
    elegirOpcion(raiz(), '[data-filtro-tipo]', 'acceso');
    await estabilizar();
    expect(get.calls.mostRecent().args[1]).toEqual(jasmine.objectContaining({ tipo: 'acceso' }));
    const persona = el<HTMLInputElement>('[data-filtro-persona]')!;
    persona.value = 'Asesora';
    persona.dispatchEvent(new Event('input'));
    await estabilizar();
    expect(get.calls.mostRecent().args[1]).toEqual(jasmine.objectContaining({ persona: null }), 'escribir no pide');
    persona.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await estabilizar();
    expect(get.calls.mostRecent().args[1]).toEqual(jasmine.objectContaining({ tipo: 'acceso', persona: 'Asesora' }));
  });
});
