import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import type { EstadoBandeja, VistaBandeja } from '@bizzgrowth-crm/contratos';
import type { ErrorApi } from '../../../../core/shared/services/api.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { BandejaAsesorasComponent } from './bandeja.component';
import { BandejaService } from './bandeja.service';
import { elegirOpcion, opcionesDelSelector } from '../../../../core/shared/components/selector/selector.testing';

/**
 * «Bandeja de las asesoras»: el negocio elige qué listas ven las asesoras en Chatwoot, su nombre, qué
 * significan, su orden y los minutos de «Sin responder», el orden de la lista al entrar y si la ficha se abre sola.
 * Lo que se fija: carga lo del servidor; nada se guarda hasta «Guardar» (y entonces va todo, en su orden); la validación
 * es la del servidor (un nombre repetido no sale); lo que el servidor rechaza vuelve marcado en su campo; las listas que
 * dependen de algo técnico lo dicen. Datos [EJEMPLO].
 */

function vista(clave: string, extra: Partial<VistaBandeja> = {}): VistaBandeja {
  return {
    clave,
    tipo: 'etiqueta',
    nombre: `Lista ${clave}`,
    ayuda: `Qué significa ${clave}.`,
    visible: true,
    minutos: null,
    etiqueta: clave,
    queFiltra: `Etiqueta «${clave}».`,
    propuesta: { nombre: `Lista ${clave}`, ayuda: `Qué significa ${clave}.`, minutos: null },
    requiereTemperatura: false,
    ...extra,
  };
}

const ESTADO: EstadoBandeja = {
  vistas: [
    vista('sin-responder', { tipo: 'espera', nombre: 'Sin responder', minutos: 10, etiqueta: null, propuesta: { nombre: 'Sin responder', ayuda: 'Qué significa sin-responder.', minutos: 10 } }),
    vista('pendientes-gestion', { tipo: 'carpeta', nombre: 'Pendientes de gestión', etiqueta: null }),
    vista('caliente', { nombre: 'Calientes', requiereTemperatura: true }),
  ],
  orden: 'last_activity_at_desc',
  fichaAbierta: true,
  temperatura: false,
  carpetas: 'apagado',
  avisoMinutos: 5,
  actualizado: null,
};

describe('BandejaAsesorasComponent', () => {
  let fixture: ComponentFixture<BandejaAsesorasComponent>;
  let servicio: { leer: jasmine.Spy; guardar: jasmine.Spy };
  let notificador: { exito: jasmine.Spy; error: jasmine.Spy };

  async function montar(guardar?: jasmine.Spy): Promise<void> {
    servicio = {
      leer: jasmine.createSpy('leer').and.returnValue(of(structuredClone(ESTADO))),
      guardar: guardar ?? jasmine.createSpy('guardar').and.callFake((e: { orden: string }) => of({ ...structuredClone(ESTADO), orden: e.orden, actualizado: { por: 'Gestión [EJEMPLO]', en: '2026-11-22T15:00:00.000Z' } })),
    };
    notificador = { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') };
    await TestBed.configureTestingModule({
      imports: [BandejaAsesorasComponent],
      providers: [provideNoopAnimations(), { provide: BandejaService, useValue: servicio }, { provide: NotificadorService, useValue: notificador }],
    }).compileComponents();
    fixture = TestBed.createComponent(BandejaAsesorasComponent);
    fixture.componentRef.setInput('etiquetas', ['caliente', 'promo-noviembre']);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const todas = (p: string) => Array.from(raiz().querySelectorAll<HTMLElement>(`[data-prueba="${p}"]`));
  const una = (p: string) => raiz().querySelector<HTMLElement>(`[data-prueba="${p}"]`)!;
  const escribir = (el: HTMLElement, valor: string) => {
    (el as HTMLInputElement).value = valor;
    el.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };

  it('carga las listas con su nombre, lo que cuentan y los avisos de lo que depende del equipo técnico', async () => {
    await montar();
    expect(todas('bnd-nombre').map((i) => (i as HTMLInputElement).value)).toEqual(['Sin responder', 'Pendientes de gestión', 'Calientes']);
    expect((una('bnd-minutos') as HTMLInputElement).value).toBe('10');
    expect(todas('bnd-que')[0]!.textContent).toContain('primero la que más espera');
    expect(una('bnd-no-se-ve').textContent).toContain('temperatura');
    // las de varias condiciones filtran la pestaña en Chatwoot, con o sin carpetas: ya no hay aviso de carpetas.
    expect(todas('bnd-aviso-carpeta').length).toBe(0);
    expect(todas('bnd-que')[1]!.textContent).toContain('dentro de la pestaña');
    expect(una('bnd-aviso-minutos').textContent).toContain('5 minutos');
    expect(una('bnd-actualizado').textContent).toContain('configuración sugerida');
    // Cada campo lleva su (?).
    expect(raiz().querySelectorAll('app-ayuda').length).toBeGreaterThanOrEqual(8);
    expect((una('bnd-guardar') as HTMLButtonElement).disabled).withContext('sin cambios no se guarda').toBeTrue();
  });

  it('nada se guarda hasta «Guardar»; entonces va todo, en su orden, con lo cambiado', async () => {
    await montar();
    escribir(todas('bnd-nombre')[0]!, 'Esperando respuesta');
    escribir(una('bnd-minutos'), '20');
    (todas('bnd-visible')[2] as HTMLInputElement).click();
    todas('bnd-bajar')[0]!.click();
    fixture.detectChanges();
    elegirOpcion(una('bnd-orden'), undefined, 'created_at_asc');
    (una('bnd-ficha').querySelector('input') as HTMLInputElement).click();
    fixture.detectChanges();
    expect(servicio.guardar).not.toHaveBeenCalled();
    una('bnd-guardar').click();
    fixture.detectChanges();
    expect(servicio.guardar).toHaveBeenCalledOnceWith({
      vistas: [
        { clave: 'pendientes-gestion', nombre: 'Pendientes de gestión', ayuda: 'Qué significa pendientes-gestion.', visible: true, minutos: null },
        { clave: 'sin-responder', nombre: 'Esperando respuesta', ayuda: 'Qué significa sin-responder.', visible: true, minutos: 20 },
        { clave: 'caliente', nombre: 'Calientes', ayuda: 'Qué significa caliente.', visible: false, minutos: null },
      ],
      orden: 'created_at_asc',
      fichaAbierta: false,
    });
    expect(notificador.exito).toHaveBeenCalled();
    expect(una('bnd-actualizado').textContent).toContain('Gestión [EJEMPLO]');
  });

  it('valida como el servidor: dos listas visibles con el mismo nombre no se guardan y se marca el campo', async () => {
    await montar();
    escribir(todas('bnd-nombre')[1]!, 'sin responder');
    una('bnd-guardar').click();
    fixture.detectChanges();
    expect(servicio.guardar).not.toHaveBeenCalled();
    expect(raiz().querySelector('.campo__error')!.textContent).toContain('Ya hay otra lista visible con ese nombre');
  });

  it('lo que el servidor rechaza vuelve marcado en su campo', async () => {
    const error: ErrorApi = { estado: 422, codigo: 'validacion', mensaje: 'Revisa las listas de la bandeja.', solicitudId: null, detalles: [{ campo: 'vistas.2.clave', mensaje: 'Ya hay otra lista visible con la etiqueta «caliente».' }] };
    await montar(jasmine.createSpy('guardar').and.returnValue(throwError(() => error)));
    escribir(todas('bnd-nombre')[2]!, 'Muy calientes');
    una('bnd-guardar').click();
    fixture.detectChanges();
    expect(raiz().textContent).toContain('Ya hay otra lista visible con la etiqueta «caliente».');
    expect(notificador.error).toHaveBeenCalled();
  });

  it('añadir una lista por una etiqueta del catálogo (solo las que no tienen lista) y quitarla; «Volver a lo sugerido»', async () => {
    await montar();
    const opciones = () => opcionesDelSelector(una('bnd-nueva')).map((o) => o.valor);
    expect(opciones()).toEqual(['', 'promo-noviembre']);
    elegirOpcion(una('bnd-nueva'), undefined, 'promo-noviembre');
    fixture.detectChanges();
    una('bnd-anadir').click();
    fixture.detectChanges();
    expect(todas('bnd-nombre').length).toBe(4);
    expect(opciones()).toEqual(['']);
    una('bnd-quitar').click();
    fixture.detectChanges();
    expect(todas('bnd-nombre').length).toBe(3);
    escribir(todas('bnd-nombre')[0]!, 'Otro nombre');
    todas('bnd-propuesto')[0]!.click();
    fixture.detectChanges();
    expect((todas('bnd-nombre')[0] as HTMLInputElement).value).toBe('Sin responder');
    expect((una('bnd-guardar') as HTMLButtonElement).disabled).withContext('volvió a lo de antes').toBeTrue();
  });
});
