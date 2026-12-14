import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import type { ResultadoImportacionPrecios } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { ImportarPreciosComponent } from './importar-precios.component';
import { PreciosService } from '../../../../core/shared/services/precios.service';

/** primero se valida (simular); «Importar» solo con ESE texto validado sin errores. */
describe('ImportarPreciosComponent · validar antes de importar', () => {
  let fixture: ComponentFixture<ImportarPreciosComponent>;
  let importar: jasmine.Spy;
  let cerrar: jasmine.Spy;
  let respuestas: ResultadoImportacionPrecios[];

  beforeEach(async () => {
    respuestas = [];
    importar = jasmine.createSpy('importar').and.callFake(() => of(respuestas.shift()));
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [ImportarPreciosComponent],
      providers: [
        provideNoopAnimations(),
        { provide: PreciosService, useValue: { importar } },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'aviso', 'error']) },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ImportarPreciosComponent);
    fixture.detectChanges();
  });

  const el = (selector: string) => (fixture.nativeElement as HTMLElement).querySelector(selector);
  function pegar(texto: string): void {
    const area = el('[data-prueba="texto-csv"]') as HTMLTextAreaElement;
    area.value = texto;
    area.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('muestra la cabecera exacta y los errores por línea; con errores no deja importar', () => {
    expect(el('[data-prueba="cabecera"]')?.textContent).toContain('codigo_servicio,tipo,cantidad_desde');
    pegar('csv con errores');
    respuestas.push({ simulado: true, filas: 2, creadas: 0, errores: [{ linea: 3, campo: 'valor_cop', mensaje: 'Solo dígitos' }] });
    fixture.componentInstance.validar();
    fixture.detectChanges();
    expect(importar).toHaveBeenCalledWith('csv con errores', true);
    expect(el('[data-prueba="error-fila"]')?.textContent).toContain('valor_cop');
    expect((el('[data-prueba="importar-ya"]') as HTMLButtonElement).disabled).toBeTrue();
    fixture.componentInstance.importar();
    expect(importar).toHaveBeenCalledTimes(1);
  });

  it('sin errores habilita importar; si cambia el texto, hay que validar otra vez', () => {
    pegar('csv bueno');
    respuestas.push({ simulado: true, filas: 2, creadas: 0, errores: [] });
    fixture.componentInstance.validar();
    fixture.detectChanges();
    expect(el('[data-prueba="listo"]')).not.toBeNull();
    expect((el('[data-prueba="importar-ya"]') as HTMLButtonElement).disabled).toBeFalse();

    // Cualquier cambio del texto, también uno que no pase por el área de texto, deja de valer.
    fixture.componentInstance.csv.set('csv bueno con otra fila');
    fixture.detectChanges();
    expect(fixture.componentInstance.puedeImportar()).toBeFalse();
    expect((el('[data-prueba="importar-ya"]') as HTMLButtonElement).disabled).toBeTrue();

    pegar('csv bueno cambiado');
    expect((el('[data-prueba="importar-ya"]') as HTMLButtonElement).disabled).toBeTrue();

    respuestas.push({ simulado: true, filas: 2, creadas: 0, errores: [] }, { simulado: false, filas: 2, creadas: 2, errores: [] });
    fixture.componentInstance.validar();
    fixture.componentInstance.importar();
    expect(importar.calls.mostRecent().args).toEqual(['csv bueno cambiado', false]);
    expect(cerrar).toHaveBeenCalledWith(2);
  });
});
