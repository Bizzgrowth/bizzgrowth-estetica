import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import type { SinAsignarVista } from '@bizzgrowth-crm/contratos';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { SinAsignarComponent, SinAsignarService } from './sin-asignar.component';

/**
 * (lista única fila 30): «Chats sin una persona» en Supervisión. Lo que se fija: dice cuántos hay por
 * motivo en palabras simples, enseña los que más esperan con su número y su línea (sin nombres ni mensajes), dice
 * cuando no hay ninguno, cuando el CRM no lee Chatwoot y cuando falla. Datos inventados.
 */

const VISTA: SinAsignarVista = {
  disponible: true,
  aviso: null,
  total: 3,
  porMotivo: [
    { motivo: 'con_ia', texto: 'La atiende la IA. Pasa a una persona cuando la IA la traspasa o alguien la toma.', cantidad: 2 },
    { motivo: 'linea_sin_personas', texto: 'Nadie del equipo está en esta línea de Chatwoot, así que no se le puede asignar a nadie.', cantidad: 1 },
  ],
  conversaciones: [
    { conversacionId: 3460, lineaId: 8, linea: 'Línea UVA [EJEMPLO]', motivo: 'linea_sin_personas', ultimoMensajeCliente: '2026-11-23T14:00:00.000Z' },
    { conversacionId: 3461, lineaId: 6, linea: 'WhatsApp 304 [EJEMPLO]', motivo: 'con_ia', ultimoMensajeCliente: null },
  ],
  calculadoEn: '2026-11-23T15:00:00.000Z',
};

describe('SinAsignarComponent (por qué un chat no tiene a una persona)', () => {
  let fixture: ComponentFixture<SinAsignarComponent>;

  async function montar(respuesta: () => ReturnType<SinAsignarService['leer']>): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [SinAsignarComponent],
      providers: [
        { provide: SinAsignarService, useValue: { leer: respuesta } },
        { provide: SesionService, useValue: { usuario: signal({ id: 'u-1' }), cuentaActiva: signal(null), cuentaId: () => null } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(SinAsignarComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const texto = () => (raiz().textContent ?? '').replace(/\s+/g, ' ');

  it('por motivo, en palabras simples, y los chats con su número y su línea', async () => {
    await montar(() => of(VISTA));
    const motivos = Array.from(raiz().querySelectorAll('[data-sa-motivos] [data-barra]'));
    expect(motivos.map(m => m.getAttribute('data-barra'))).toEqual(['con_ia', 'linea_sin_personas']);
    expect(motivos[1]!.textContent).toContain('Línea sin personas');
    const filas = raiz().querySelectorAll('[data-sa-fila]');
    expect(filas.length).toBe(2);
    expect(filas[0]!.textContent).toContain('3460');
    expect(filas[0]!.textContent).toContain('Línea UVA [EJEMPLO]');
    expect(filas[0]!.textContent).toContain('Línea sin personas');
    expect(filas[1]!.textContent).toContain('—');
    expect(texto()).not.toMatch(/CRM_|inbox|assignee/);
  });

  it('sin ninguno, lo dice; si el CRM no lee Chatwoot o falla, también', async () => {
    await montar(() => of({ ...VISTA, total: 0, porMotivo: [], conversaciones: [] }));
    expect(raiz().querySelector('[data-sa-vacio]')).not.toBeNull();
    TestBed.resetTestingModule();
    await montar(() => of({ ...VISTA, disponible: false, aviso: 'El CRM no está leyendo Chatwoot en este momento.', total: 0, porMotivo: [], conversaciones: [] }));
    expect(raiz().querySelector('[data-sa-sin-lectura]')!.textContent).toContain('no está leyendo Chatwoot');
    // mientras la lectura arranca, en neutro y sin la alarma.
    TestBed.resetTestingModule();
    await montar(() => of({ ...VISTA, disponible: false, conectando: true, aviso: 'Conectando con Chatwoot… tarda unos minutos.', total: 0, porMotivo: [], conversaciones: [] }));
    expect(raiz().querySelector('[data-sa-conectando]')!.textContent).toContain('Conectando con Chatwoot');
    expect(raiz().querySelector('[data-sa-sin-lectura]')).toBeNull();
    TestBed.resetTestingModule();
    await montar(() => throwError(() => new Error('caído')));
    expect(raiz().querySelector('[data-sa-fallo]')).not.toBeNull();
  });
});
