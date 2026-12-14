import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import { LIMITES_CLIENTE } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { FormularioClienteComponent } from './formulario-cliente.component';

/**
 * Auditoría F2-3 (ficha v): el número de documento sigue la regla del CRM según el tipo
 * (`DocumentoColombia`): CC/CE/TI, de 6 a 10 dígitos; PA (pasaporte), letras y números de 5 a 20. Antes el formulario
 * exigía 6 a 10 dígitos para todos y rechazaba un pasaporte que el CRM ya acepta.
 */
describe('FormularioClienteComponent · documento según el tipo (F2-3)', () => {
  let fixture: ComponentFixture<FormularioClienteComponent>;
  let clientes: { crear: jasmine.Spy; actualizar: jasmine.Spy };

  beforeEach(async () => {
    clientes = { crear: jasmine.createSpy('crear').and.returnValue(of({})), actualizar: jasmine.createSpy('actualizar').and.returnValue(of({})) };
    await TestBed.configureTestingModule({
      imports: [FormularioClienteComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: ClientesService, useValue: clientes },
        { provide: MAT_DIALOG_DATA, useValue: null },
        { provide: MatDialogRef, useValue: { close: jasmine.createSpy('close') } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'aviso', 'error']) },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(FormularioClienteComponent);
    fixture.detectChanges();
  });

  const control = () => fixture.componentInstance.formulario.controls;
  const entrada = () => (fixture.nativeElement as HTMLElement).querySelector('[data-prueba="documento"]') as HTMLInputElement;

  it('CC: solo dígitos, de 6 a 10; un pasaporte con letras no pasa y dice por qué', () => {
    control().tipoDocumento.setValue('CC');
    control().documento.setValue('1000000001');
    expect(control().documento.valid).toBeTrue();
    control().documento.setValue('AB123456');
    expect(control().documento.valid).toBeFalse();
    expect(fixture.componentInstance.errorDocumento()).toContain('Solo dígitos');
  });

  it('PA: letras y números, de 5 a 20; al cambiar el tipo se revalida el número', () => {
    control().tipoDocumento.setValue('CC');
    control().documento.setValue('AB123456');
    expect(control().documento.valid).toBeFalse();
    control().tipoDocumento.setValue('PA');
    expect(control().documento.valid).withContext('se revalida con el tipo nuevo').toBeTrue();
    control().documento.setValue('AB 12');
    expect(control().documento.valid).toBeFalse();
    expect(fixture.componentInstance.errorDocumento()).toContain('Pasaporte');
  });

  it('el campo deja escribir letras con PA (sin teclado numérico, hasta 20) y vuelve a dígitos con CC', () => {
    control().tipoDocumento.setValue('PA');
    fixture.detectChanges();
    expect(entrada().hasAttribute('inputmode')).toBeFalse();
    expect(entrada().getAttribute('maxlength')).toBe('20');
    control().tipoDocumento.setValue('CC');
    fixture.detectChanges();
    expect(entrada().getAttribute('inputmode')).toBe('numeric');
    expect(entrada().getAttribute('maxlength')).toBe('10');
  });

  it('cada texto lleva el tope de la API (LIMITES_CLIENTE) como maxlength y no pasa si se excede', () => {
    const raiz = fixture.nativeElement as HTMLElement;
    for (const campo of ['nombres', 'primerApellido', 'segundoApellido', 'direccion', 'notasComerciales'] as const) {
      const elemento = raiz.querySelector(`[formControlName="${campo}"]`) as HTMLInputElement;
      expect(elemento.getAttribute('maxlength')).withContext(campo).toBe(String(LIMITES_CLIENTE[campo].max));
      control()[campo].setValue('a'.repeat(LIMITES_CLIENTE[campo].max));
      expect(control()[campo].hasError('maxlength')).withContext(`${campo} en el tope`).toBeFalse();
      control()[campo].setValue('a'.repeat(LIMITES_CLIENTE[campo].max + 1));
      expect(control()[campo].hasError('maxlength')).withContext(`${campo} uno de más`).toBeTrue();
    }
  });

  it('guardar con un pasaporte válido llama al CRM con el tipo y el número', () => {
    fixture.componentInstance.formulario.patchValue({ nombres: 'Laura', primerApellido: 'Ejemplo', telefono: '3000000101', tipoDocumento: 'PA', documento: 'AB123456' });
    fixture.componentInstance.guardar();
    expect(clientes.crear).toHaveBeenCalledTimes(1);
    const cuerpo = clientes.crear.calls.mostRecent().args[0] as { tipoDocumento: string; documento: string };
    expect(cuerpo.tipoDocumento).toBe('PA');
    expect(cuerpo.documento).toBe('AB123456');
  });
});

/**
 * Rediseño: campos del CRM con la etiqueta visible arriba, en
 * grupos, y errores según REGLAS.md (un campo vacío no es error hasta intentar
 * guardar). Lo que se envía no cambia.
 */
describe('FormularioClienteComponent · campos y errores (rediseño)', () => {
  let fixture: ComponentFixture<FormularioClienteComponent>;
  let clientes: { crear: jasmine.Spy; actualizar: jasmine.Spy };

  async function montar(datos: unknown = null): Promise<void> {
    clientes = { crear: jasmine.createSpy('crear').and.returnValue(of({})), actualizar: jasmine.createSpy('actualizar').and.returnValue(of({})) };
    await TestBed.configureTestingModule({
      imports: [FormularioClienteComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: ClientesService, useValue: clientes },
        { provide: MAT_DIALOG_DATA, useValue: datos },
        { provide: MatDialogRef, useValue: { close: jasmine.createSpy('close') } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'aviso', 'error']) },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(FormularioClienteComponent);
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const errores = () => raiz().querySelectorAll('.campo__error').length;

  it('cada control tiene su etiqueta visible y van en tres grupos', async () => {
    await montar();
    // Los desplegables son `app-selector`: su control es el botón (lleva el id); su buscador interno no cuenta.
    const controles = Array.from(
      raiz().querySelectorAll<HTMLElement>(
        'form input:not([type="hidden"]):not(.selector__buscar-campo), form .selector__disparador, form textarea',
      ),
    );
    expect(controles.length).toBe(14);
    for (const control of controles) {
      expect(raiz().querySelector(`label[for="${control.id}"]`)).withContext(`sin etiqueta: ${control.id}`).not.toBeNull();
    }
    expect(raiz().querySelectorAll('fieldset.grupo legend').length).toBe(3);
    // Ningún mat-form-field: todos los campos miden lo mismo que en «Nuevo lead».
    expect(raiz().querySelector('mat-form-field')).toBeNull();
  });

  it('los campos vacíos no se marcan hasta intentar guardar; después sí, y no se envía nada', async () => {
    await montar();
    expect(errores()).toBe(0);
    fixture.componentInstance.formulario.controls.nombres.markAsTouched();
    fixture.detectChanges();
    expect(errores()).withContext('vacío y solo recorrido: aún no es error').toBe(0);

    fixture.componentInstance.guardar();
    fixture.detectChanges();
    expect(errores()).toBeGreaterThanOrEqual(3); // nombres, primer apellido y celular
    expect(clientes.crear).not.toHaveBeenCalled();
  });

  it('un celular mal escrito se marca al salir del campo, sin esperar a guardar', async () => {
    await montar();
    const celular = fixture.componentInstance.formulario.controls.telefono;
    celular.setValue('12345');
    celular.markAsTouched();
    fixture.detectChanges();
    expect(fixture.componentInstance.invalido('telefono')).toBeTrue();
    expect(raiz().querySelector('#cliente-telefono-error')).not.toBeNull();
  });

  it('con un celular fijado (al convertir) el campo se ve deshabilitado y se envía igual', async () => {
    await montar({ telefonoFijo: '+57 300 000 0101' });
    const entrada = raiz().querySelector('[data-prueba="telefono"]') as HTMLInputElement;
    expect(entrada.disabled).toBeTrue();
    expect(entrada.value).toBe('3000000101');
    fixture.componentInstance.formulario.patchValue({ nombres: 'Laura', primerApellido: 'Ejemplo' });
    fixture.componentInstance.guardar();
    expect(clientes.crear).toHaveBeenCalledTimes(1);
    expect((clientes.crear.calls.mostRecent().args[0] as { telefono: string }).telefono).toBe('3000000101');
  });
});
