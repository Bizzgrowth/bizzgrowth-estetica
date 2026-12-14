import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { NEVER, of } from 'rxjs';
import type { ConfiguracionScoringVista, CriterioScoring, CuentaVista, UsuarioVista } from '@bizzgrowth-crm/contratos';
import { AlmacenDatos } from '../../../../core/shared/datos/almacen-datos.service';
import { AtencionPagina } from '../../../../core/shared/datos/atencion-pagina.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { ScoringService } from '../../../../core/shared/services/scoring.service';
import { SesionService } from '../../../../core/shared/services/sesion.service';
import { ConfigurarScoringComponent } from './configurar-scoring.component';
import { InterruptoresService } from '../../../../core/shared/components/interruptores/interruptores.component';

/**
 * «Reglas de prioridad» · palabras que suben la prioridad: la
 * negocio agrega y quita sus propias señales sin código. Se guardan en el
 * momento y su peso aparece junto a los demás criterios sin pisar lo que se
 * está editando. Datos inventados ([EJEMPLO]).
 */

const BASE: CriterioScoring[] = [
  { codigo: 'intencion', nombre: 'Señales de intención', tipo: 'intencion', peso: 20, activo: true, terminos: [] },
  { codigo: 'urgencia', nombre: 'Urgencia comercial', tipo: 'urgencia_comercial', peso: 15, activo: true, terminos: [] },
];
const SENAL: CriterioScoring = { codigo: 'senal_ab12cd34', nombre: 'Fecha especial', tipo: 'palabras_clave', peso: 10, activo: true, terminos: ['boda', 'grado'] };

function configuracion(items: CriterioScoring[]): ConfiguracionScoringVista {
  return { items, umbrales: { umbralTibio: 40, umbralCaliente: 70, slaMinutos: 30 }, actualizacion: null };
}

describe('Reglas de prioridad · señales del negocio', () => {
  let fixture: ComponentFixture<ConfigurarScoringComponent>;
  let scoring: { criterios: jasmine.Spy; configurar: jasmine.Spy; crearSenal: jasmine.Spy; eliminarSenal: jasmine.Spy };

  /** Los criterios que devuelve el servidor al abrir: se fijan antes de montar el diálogo. */
  let alAbrir: CriterioScoring[] = BASE;
  let invalidar: jasmine.Spy;
  /** Lo que contesta la confirmación de «Quitar». */
  let respuesta = true;
  const dialogo = { open: jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(respuesta) })) };

  async function montar(items: CriterioScoring[]): Promise<void> {
    alAbrir = items;
    fixture = TestBed.createComponent(ConfigurarScoringComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    respuesta = true;
    dialogo.open.calls.reset();
    scoring = {
      criterios: jasmine.createSpy('criterios').and.callFake(() => of(configuracion(alAbrir))),
      configurar: jasmine.createSpy('configurar').and.returnValue(of(configuracion(BASE))),
      crearSenal: jasmine.createSpy('crearSenal').and.returnValue(of(configuracion([...BASE, SENAL]))),
      eliminarSenal: jasmine.createSpy('eliminarSenal').and.returnValue(of(configuracion(BASE))),
    };
    await TestBed.configureTestingModule({
      imports: [ConfigurarScoringComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
        { provide: ScoringService, useValue: scoring },
        {
          provide: SesionService,
          useValue: { puede: () => true, usuario: signal({ id: 'u-1' } as UsuarioVista), cuentaActiva: signal({ id: 'cuenta-1' } as CuentaVista), cuentaId: () => 'cuenta-1' },
        },
        { provide: AtencionPagina, useValue: { visible: () => true, dialogoAbierto: () => false, alVolver: NEVER } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error']) },
        { provide: MatDialogRef, useValue: { close: jasmine.createSpy('close') } },
      ],
    })
      // El componente trae su propio MatDialog (MatDialogModule): se reemplaza ahí.
      .overrideProvider(MatDialog, { useValue: dialogo })
      .compileComponents();
    invalidar = spyOn(TestBed.inject(AlmacenDatos), 'invalidar').and.callThrough();
  });

  const raiz = () => fixture.nativeElement as HTMLElement;

  function escribir(id: string, valor: string): void {
    const campo = raiz().querySelector<HTMLInputElement>(`#${id}`)!;
    campo.value = valor;
    campo.dispatchEvent(new Event('input'));
  }

  it('agrega la señal con sus palabras separadas por comas y la muestra con su peso, sin pisar lo editado', async () => {
    await montar(BASE);
    // Un peso editado y sin guardar no se pierde al agregar la señal.
    fixture.componentInstance.formulario.controls.pesos.controls.intencion.setValue(35);
    escribir('senal-nombre', 'Fecha especial');
    escribir('senal-terminos', ' boda,  grado , ');
    escribir('senal-peso', '10');
    raiz().querySelector<HTMLButtonElement>('[data-prueba="agregar-senal"]')!.click();
    fixture.detectChanges();

    expect(scoring.crearSenal).toHaveBeenCalledOnceWith({ nombre: 'Fecha especial', terminos: ['boda', 'grado'], peso: 10 });
    const tarjeta = raiz().querySelector('[data-criterio="senal_ab12cd34"]');
    expect(tarjeta?.textContent).toContain('Fecha especial');
    expect(tarjeta?.textContent).toContain('Suma si el lead escribe: boda, grado.');
    expect(fixture.componentInstance.peso('senal_ab12cd34')).toBe(10);
    expect(fixture.componentInstance.peso('intencion')).toBe(35);
    expect(invalidar).toHaveBeenCalledWith('scoring');
  });

  it('sin palabras no la envía y dice qué falta', async () => {
    await montar(BASE);
    escribir('senal-nombre', 'Fecha especial');
    raiz().querySelector<HTMLButtonElement>('[data-prueba="agregar-senal"]')!.click();
    fixture.detectChanges();
    expect(scoring.crearSenal).not.toHaveBeenCalled();
    expect(raiz().textContent).toContain('Escribe al menos una palabra');
  });

  it('solo las señales del negocio se pueden quitar; al quitarla sale de la lista', async () => {
    await montar([...BASE, SENAL]);

    const botones = raiz().querySelectorAll<HTMLButtonElement>('[data-prueba="quitar-senal"]');
    expect(botones.length).toBe(1);
    // Primero pregunta: cancelar no quita nada.
    respuesta = false;
    botones[0].click();
    fixture.detectChanges();
    expect(dialogo.open).toHaveBeenCalledTimes(1);
    const datos = dialogo.open.calls.mostRecent().args[1].data;
    expect(datos.destructivo).toBeTrue();
    expect(datos.detalle).toContain('«Fecha especial»');
    expect(scoring.eliminarSenal).not.toHaveBeenCalled();

    respuesta = true;
    botones[0].click();
    fixture.detectChanges();
    expect(scoring.eliminarSenal).toHaveBeenCalledOnceWith('senal_ab12cd34');
    expect(raiz().querySelector('[data-criterio="senal_ab12cd34"]')).toBeNull();
  });
});
