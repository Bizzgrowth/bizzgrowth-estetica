import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import type { CuentaVista } from '@bizzgrowth-crm/contratos';
import { EditarNegocioComponent } from './editar-negocio.component';


/**
 * Formulario «Nueva / Editar negocio» (rediseño): campos del
 * estándar del CRM con la etiqueta encima, en cuatro grupos. Lo que se valida
 * y lo que se envía no cambia.
 */

const NEGOCIO: CuentaVista = {
  id: 'c-1',
  nombre: 'Sede Norte',
  zonaHoraria: 'America/Bogota',
  estado: 'activa',
  nit: '900123456-7',
  ciudad: 'Cali',
  departamento: 'Valle del Cauca',
  direccion: 'Calle 1 # 2-3',
  telefono: '+57 2 555 0000',
  emailContacto: 'sede@negocio.co',
  codigoRegistro: '760010000001',
  notas: 'Parqueadero en el edificio contiguo.',
};

describe('EditarNegocioComponent', () => {
  let fixture: ComponentFixture<EditarNegocioComponent>;
  let component: EditarNegocioComponent;
  let cerrar: jasmine.Spy;

  async function montar(negocio: CuentaVista | null): Promise<void> {
    cerrar = jasmine.createSpy('close');
    await TestBed.configureTestingModule({
      imports: [EditarNegocioComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: MAT_DIALOG_DATA, useValue: { negocio } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(EditarNegocioComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function raiz(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  it('cada campo lleva su etiqueta visible unida al control', async () => {
    await montar(null);
    const ids = [
      'negocio-nombre',
      'negocio-nit',
      'negocio-registro',
      'negocio-ciudad',
      'negocio-departamento',
      'negocio-correo',
      'negocio-notas',
    ];
    for (const id of ids) {
      expect(raiz().querySelector(`label[for="${id}"]`)).withContext(id).not.toBeNull();
      expect(raiz().querySelector(`#${id}`)).withContext(id).not.toBeNull();
    }
  });

  it('agrupa los campos en identificación, ubicación, contacto y notas', async () => {
    await montar(null);
    const grupos = [...raiz().querySelectorAll('fieldset[data-grupo]')].map(g => g.getAttribute('data-grupo'));
    expect(grupos).toEqual(['identificacion', 'ubicacion', 'contacto', 'notas']);
    const titulos = [...raiz().querySelectorAll('.grupo__titulo')].map(t => t.textContent?.trim());
    expect(titulos).toEqual(['Identificación', 'Ubicación', 'Contacto', 'Notas']);
  });

  it('sin nombre no cierra y marca el error en el campo', async () => {
    await montar(null);
    expect(raiz().querySelectorAll('.campo__error').length).toBe(0);
    component.guardar();
    fixture.detectChanges();
    expect(cerrar).not.toHaveBeenCalled();
    expect(raiz().querySelector('#negocio-nombre-error')).not.toBeNull();
    expect(raiz().querySelector('#negocio-nombre')?.getAttribute('aria-invalid')).toBe('true');
  });

  it('un NIT mal escrito muestra su error en lugar de la pista', async () => {
    await montar(null);
    component.formulario.controls.nit.setValue('abc');
    component.formulario.controls.nit.markAsTouched();
    fixture.detectChanges();
    expect(raiz().querySelector('#negocio-nit-pista')?.classList).toContain('campo__error');
  });

  it('al editar, los campos llegan con los datos del negocio', async () => {
    await montar(NEGOCIO);
    expect(raiz().querySelector<HTMLInputElement>('#negocio-nombre')?.value).toBe('Sede Norte');
    expect(raiz().querySelector<HTMLInputElement>('#negocio-departamento')?.value).toBe('Valle del Cauca');
    expect(raiz().querySelector<HTMLTextAreaElement>('#negocio-notas')?.value).toBe('Parqueadero en el edificio contiguo.');
  });

  it('guarda lo escrito, sin espacios sobrantes, y la región', async () => {
    await montar(null);
    const nombre = raiz().querySelector<HTMLInputElement>('#negocio-nombre');
    if (!nombre) throw new Error('faltan campos');
    nombre.value = '  Sede Sur  ';
    nombre.dispatchEvent(new Event('input'));
    const region = raiz().querySelector<HTMLInputElement>('#negocio-departamento');
    if (!region) throw new Error('faltan campos');
    region.value = ' Antioquia ';
    region.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    raiz().querySelector<HTMLButtonElement>('[data-guardar]')?.click();
    expect(cerrar).toHaveBeenCalledWith(jasmine.objectContaining({ nombre: 'Sede Sur', departamento: 'Antioquia', nit: '' }));
  });
});
