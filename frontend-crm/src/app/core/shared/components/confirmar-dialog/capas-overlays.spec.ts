import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatSelectModule } from '@angular/material/select';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { ToastService } from '../../services/toast.service';
import { AvisoInactividadComponent } from '../aviso-inactividad/aviso-inactividad.component';
import { ConfirmarDialogComponent, type DatosConfirmar } from './confirmar-dialog.component';

/** Un panel lateral como los de Leads, Clientes y Agenda: un MatDialog pegado a la derecha. */
@Component({
  standalone: true,
  imports: [MatDialogModule, MatSelectModule],
  template: `
    <div class="prueba-panel" style="block-size: 100dvh; padding: 1rem">
      <p>Ficha de prueba</p>
      <mat-select class="prueba-select" aria-label="Etapa">
        <mat-option value="a">Nuevo</mat-option>
        <mat-option value="b">Asesoría agendada</mat-option>
      </mat-select>
      <button type="button" class="prueba-borrar">Borrar</button>
    </div>
  `,
})
class PanelPruebaComponent {
  readonly ref = inject(MatDialogRef<PanelPruebaComponent>);
}

const DATOS: DatosConfirmar = {
  titulo: 'Borrar este lead',
  mensaje: 'Se borran sus datos de contacto. La conversación en Chatwoot se conserva.',
  destructivo: true,
};

/** El elemento que se ve (y recibe el clic) en el centro de `el`. */
function encima(el: Element): Element | null {
  const r = el.getBoundingClientRect();
  return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
}

function esperar(ms = 0): Promise<void> {
  return new Promise(resolver => setTimeout(resolver, ms));
}

/**
 * Overlays apilados: lo último que se abre queda encima, se puede tocar y tiene el foco, venga de un panel lateral,
 * de otro diálogo o de un panel propio de una pantalla; el aviso emergente se ve sobre los diálogos y «¿Sigues ahí?»
 * sobre todo. Se prueba con la capa superior del navegador (popover, lo normal) y sin ella (navegador antiguo), donde
 * manda la escala de capas de `_crm.scss`.
 */
for (const sinPopover of [false, true]) {
  describe(`Capas de overlays (${sinPopover ? 'navegador sin popover: escala de capas' : 'capa superior del navegador'})`, () => {
    let dialogo: MatDialog;
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover');

    beforeAll(() => {
      if (sinPopover) delete (HTMLElement.prototype as Partial<HTMLElement>).showPopover;
    });

    afterAll(() => {
      if (sinPopover && original) Object.defineProperty(HTMLElement.prototype, 'showPopover', original);
    });

    beforeEach(() => {
      TestBed.configureTestingModule({
        imports: [TranslateModule.forRoot()],
        providers: [provideNoopAnimations()],
      });
      dialogo = TestBed.inject(MatDialog);
    });

    afterEach(async () => {
      dialogo.closeAll();
      document.querySelectorAll('app-toast, .prueba-casero').forEach(n => n.remove());
      await esperar();
    });

    async function abrirPanel(): Promise<HTMLElement> {
      dialogo.open(PanelPruebaComponent, {
        panelClass: 'crm-panel-lateral',
        position: { right: '0', top: '0' },
        width: 'min(100vw, 40rem)',
        maxWidth: '100vw',
        height: '100dvh',
      });
      await esperar(50);
      return document.querySelector('.prueba-panel') as HTMLElement;
    }

    async function abrirConfirmar(): Promise<HTMLElement> {
      dialogo.open(ConfirmarDialogComponent, { data: DATOS, width: 'min(92vw, 28rem)' });
      await esperar(50);
      const todos = document.querySelectorAll<HTMLElement>('app-confirmar-dialog');
      return todos[todos.length - 1];
    }

    it('panel lateral → confirmación → otra confirmación: cada una queda encima y con el foco', async () => {
      const panel = await abrirPanel();
      expect(!!panel.closest('.cdk-overlay-popover')).withContext('modo de la prueba').toBe(!sinPopover);
      expect(panel.contains(encima(panel.querySelector('.prueba-borrar')!))).withContext('el panel se ve').toBeTrue();

      const primera = await abrirConfirmar();
      const aceptar1 = primera.querySelector('[data-prueba="aceptar-confirmar"]')!;
      expect(primera.contains(encima(aceptar1))).withContext('la confirmación tapa al panel').toBeTrue();
      expect(primera.closest('mat-dialog-container')!.contains(document.activeElement)).withContext('foco en la confirmación').toBeTrue();
      // El centro del panel ya no recibe el clic: lo tapa el velo de la confirmación.
      expect(panel.contains(encima(panel.querySelector('.prueba-borrar')!))).toBeFalse();

      const segunda = await abrirConfirmar();
      expect(segunda).not.toBe(primera);
      const aceptar2 = segunda.querySelector('[data-prueba="aceptar-confirmar"]')!;
      expect(segunda.contains(encima(aceptar2))).withContext('la segunda tapa a la primera').toBeTrue();
      expect(segunda.closest('mat-dialog-container')!.contains(document.activeElement)).withContext('foco en la segunda').toBeTrue();
    });

    it('la lista de un select dentro del panel lateral se ve encima del panel', async () => {
      const panel = await abrirPanel();
      (panel.querySelector('.prueba-select .mat-mdc-select-trigger') as HTMLElement).click();
      await esperar(50);
      const opcion = document.querySelector('mat-option') as HTMLElement;
      expect(opcion).withContext('la lista se abrió').not.toBeNull();
      expect(opcion.contains(encima(opcion))).withContext('la opción recibe el clic').toBeTrue();
    });

    it('un panel propio de una pantalla (capa de panel lateral) queda debajo de la confirmación que abre', async () => {
      const casero = document.createElement('div');
      casero.className = 'prueba-casero';
      casero.style.cssText = 'position: fixed; inset: 0 0 0 auto; inline-size: 30rem; z-index: var(--crm-capa-panel-lateral); background: white';
      casero.innerHTML = '<button type="button">Quitar</button>';
      document.body.appendChild(casero);

      const confirmar = await abrirConfirmar();
      const aceptar = confirmar.querySelector('[data-prueba="aceptar-confirmar"]')!;
      expect(confirmar.contains(encima(aceptar))).toBeTrue();
      expect(confirmar.closest('mat-dialog-container')!.contains(document.activeElement)).toBeTrue();
    });

    it('el aviso emergente se ve encima de un diálogo abierto, y el de inactividad encima de todo', async () => {
      await abrirPanel();
      await abrirConfirmar();
      TestBed.inject(ToastService).show('Guardado', 'success', 0);
      await esperar(20);
      const toast = document.querySelector('app-toast .toast-container') as HTMLElement;
      expect(toast.matches('[popover]')).withContext('modo de la prueba').toBe(!sinPopover);
      expect(toast.contains(encima(toast))).withContext('el aviso no queda tapado por el velo').toBeTrue();

      dialogo.open(AvisoInactividadComponent, {
        data: { cierraEn: Date.now() + 60_000 },
        disableClose: true,
        role: 'alertdialog',
        panelClass: 'crm-capa-bloqueo',
      });
      await esperar(50);
      const seguir = document.querySelector('[data-seguir]') as HTMLElement;
      expect(seguir.contains(encima(seguir))).withContext('el aviso de inactividad queda encima').toBeTrue();
      // Ni el aviso emergente se puede tocar mientras pregunta «¿Sigues ahí?».
      expect(toast.contains(encima(toast))).withContext('el aviso emergente queda debajo del bloqueo').toBeFalse();
      expect(document.activeElement?.closest('app-aviso-inactividad')).not.toBeNull();
    });
  });
}
