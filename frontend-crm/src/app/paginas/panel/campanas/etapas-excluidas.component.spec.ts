import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import type { EtapasExcluidasVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { EtapasExcluidasComponent } from './etapas-excluidas.component';
import { SegmentacionCampanasService } from './segmentacion-campanas.service';

/** en cada campaña se ven y se cambian las etapas excluidas. */
const VISTA: EtapasExcluidasVista = {
  propia: false,
  etapas: [
    { id: 'e-1', nombre: 'Asesoría', pipelineId: 'p-1', pipelineNombre: 'Contact center', provisional: true, porDefecto: true, excluida: true },
    { id: 'e-2', nombre: 'Compra efectiva', pipelineId: 'p-1', pipelineNombre: 'Contact center', provisional: true, porDefecto: true, excluida: true },
    { id: 'e-3', nombre: 'Pendiente de pago', pipelineId: 'p-1', pipelineNombre: 'Contact center', provisional: true, porDefecto: false, excluida: false },
  ],
};

describe('EtapasExcluidasComponent', () => {
  let fixture: ComponentFixture<EtapasExcluidasComponent>;
  // Espías sueltos (regla unbound-method del linter).
  let cambiarEtapasExcluidas: jasmine.Spy;

  async function montar(editable: boolean): Promise<void> {
    cambiarEtapasExcluidas = jasmine.createSpy('cambiarEtapasExcluidas').and.returnValue(of(VISTA));
    const servicio = { etapasExcluidas: () => of(VISTA), cambiarEtapasExcluidas };
    await TestBed.configureTestingModule({
      imports: [EtapasExcluidasComponent],
      providers: [
        provideNoopAnimations(),
        { provide: SegmentacionCampanasService, useValue: servicio },
        { provide: MAT_DIALOG_DATA, useValue: { campanaId: 'c-1', nombre: 'Remarketing', editable } },
        { provide: MatDialogRef, useValue: jasmine.createSpyObj('MatDialogRef', ['close']) },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['error']) },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(EtapasExcluidasComponent);
    fixture.detectChanges();
  }

  const casilla = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(`[data-prueba="etapa-${id}"]`)!;

  it('marca las de por defecto y, al quitar una, guarda las que quedan', async () => {
    await montar(true);
    expect(casilla('e-1').checked).toBeTrue();
    expect(casilla('e-3').checked).toBeFalse();
    casilla('e-2').dispatchEvent(new Event('change'));
    fixture.componentInstance.guardar();
    expect(cambiarEtapasExcluidas).toHaveBeenCalledOnceWith('c-1', { etapaIds: ['e-1'] });
  });

  it('después de aprobar solo se ven', async () => {
    await montar(false);
    expect(casilla('e-1').disabled).toBeTrue();
    expect((fixture.nativeElement as HTMLElement).querySelector('[data-prueba="guardar-etapas"]')).toBeNull();
  });
});
