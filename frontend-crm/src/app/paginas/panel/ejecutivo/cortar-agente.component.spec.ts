import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import { MfaService } from '../../../core/shared/services/mfa.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { SupervisionService } from '../../../core/shared/services/supervision.service';
import { CortarAgenteComponent } from './cortar-agente.component';

/**
 * 2.3 /: el diálogo del corte pide el código del segundo factor, salvo cuando la API dice que esta
 * persona puede hacerlo sin él (`corteSinCodigo`: administradora sin MFA activa y la MFA aún no obligatoria). Entonces
 * no hay campo, lo dice en llano y envía sin código. Datos inventados.
 */
describe('CortarAgenteComponent', () => {
  let fixture: ComponentFixture<CortarAgenteComponent>;
  let cortar: jasmine.Spy;

  async function montar(estadoMfa: () => ReturnType<MfaService['estado']>): Promise<void> {
    cortar = jasmine.createSpy('cortar').and.returnValue(of({ dentroDelObjetivo: true, duracionMs: 120, trabajosDescartados: 0 }));
    await TestBed.configureTestingModule({
      imports: [CortarAgenteComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: MAT_DIALOG_DATA, useValue: { cortesActivos: [] } },
        { provide: MatDialogRef, useValue: { close: jasmine.createSpy('close') } },
        { provide: SupervisionService, useValue: { cortar, reanudar: jasmine.createSpy('reanudar') } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
        { provide: SesionService, useValue: { puede: () => true } },
        { provide: MfaService, useValue: { estado: estadoMfa } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CortarAgenteComponent);
    fixture.detectChanges();
  }

  const el = () => fixture.nativeElement as HTMLElement;
  const escribirMotivo = () => {
    fixture.componentInstance.formulario.controls.motivo.setValue('Prueba del corte desde el panel');
  };

  it('sin MFA y con permiso transitorio: no pide código, lo dice y envía sin él', async () => {
    await montar(() => of({ estado: 'inactivo', obligatorio: true, codigosDisponibles: 0, accesoRestringido: false, exigidaDesde: null, corteSinCodigo: true }));
    expect(el().querySelector('[data-prueba="corte-sin-codigo"]')).not.toBeNull();
    expect(el().querySelector('input[formcontrolname="codigo"]')).toBeNull();
    escribirMotivo();
    fixture.componentInstance.enviar();
    expect(cortar).toHaveBeenCalledTimes(1);
    expect(cortar.calls.mostRecent().args[0].codigo).toBe('');
  });

  it('con MFA activa (o una API anterior): pide los seis dígitos y no envía sin ellos', async () => {
    await montar(() => of({ estado: 'activo', obligatorio: true, codigosDisponibles: 8, accesoRestringido: false }));
    expect(el().querySelector('[data-prueba="corte-sin-codigo"]')).toBeNull();
    expect(el().querySelector('input[formcontrolname="codigo"]')).not.toBeNull();
    escribirMotivo();
    fixture.componentInstance.enviar();
    expect(cortar).not.toHaveBeenCalled();
    fixture.componentInstance.formulario.controls.codigo.setValue('123456');
    fixture.componentInstance.enviar();
    expect(cortar.calls.mostRecent().args[0].codigo).toBe('123456');
  });

  it('si no se puede leer el estado de la MFA, se pide el código como siempre', async () => {
    await montar(() => throwError(() => new Error('sin red')));
    expect(el().querySelector('input[formcontrolname="codigo"]')).not.toBeNull();
  });
});
