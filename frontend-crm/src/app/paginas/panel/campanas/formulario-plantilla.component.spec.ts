import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import type { PlantillaWhatsappVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { FormularioPlantillaComponent } from './formulario-plantilla.component';
import { PlantillasWhatsappService } from './plantillas-whatsapp.service';

/** sin categoría no se guarda; cada variable {{n}} pide su ejemplo. */
describe('FormularioPlantillaComponent · categoría obligatoria', () => {
  let fixture: ComponentFixture<FormularioPlantillaComponent>;
  // Espías sueltos (regla unbound-method del linter).
  let crear: jasmine.Spy;
  let cerrar: jasmine.Spy;

  beforeEach(async () => {
    crear = jasmine.createSpy('crear').and.returnValue(of({ id: 'p-1' } as unknown as PlantillaWhatsappVista));
    cerrar = jasmine.createSpy('close');
    const servicio = { crear };
    const referencia = { close: cerrar };
    await TestBed.configureTestingModule({
      imports: [FormularioPlantillaComponent],
      providers: [
        provideNoopAnimations(),
        { provide: PlantillasWhatsappService, useValue: servicio },
        { provide: MatDialogRef, useValue: referencia },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error']) },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(FormularioPlantillaComponent);
    fixture.detectChanges();
  });

  const escribir = (selector: string, valor: string) => {
    const campo = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(selector)!;
    campo.value = valor;
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };

  it('sin categoría no llama al servidor y dice por qué', () => {
    escribir('[data-prueba="nombre"]', 'recordatorio_asesoria');
    escribir('[data-prueba="cuerpo"]', 'Hola, te recordamos tu asesoría.');
    fixture.componentInstance.guardar();
    fixture.detectChanges();
    expect(crear).not.toHaveBeenCalled();
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-prueba="falta-categoria"]')).not.toBeNull();
  });

  it('con categoría y un ejemplo por variable, guarda el borrador con la categoría', () => {
    escribir('[data-prueba="nombre"]', 'recordatorio_asesoria');
    escribir('[data-prueba="cuerpo"]', 'Hola {{1}}, te recordamos tu asesoría.');
    (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('[data-prueba="categoria-utility"]')!.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    fixture.componentInstance.guardar();
    expect(crear).not.toHaveBeenCalled();
    escribir('[data-prueba="ejemplo-0"]', 'Nombre');
    fixture.componentInstance.guardar();
    expect(crear).toHaveBeenCalledOnceWith({
      nombre: 'recordatorio_asesoria',
      categoria: 'utility',
      idioma: 'es',
      cuerpo: 'Hola {{1}}, te recordamos tu asesoría.',
      ejemplos: ['Nombre'],
      descripcion: null,
    });
    expect(cerrar).toHaveBeenCalled();
  });
});
