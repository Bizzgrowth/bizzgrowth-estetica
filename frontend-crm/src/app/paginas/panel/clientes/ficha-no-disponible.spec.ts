import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { BehaviorSubject, of, throwError } from 'rxjs';
import type { CodigoPermiso } from '@bizzgrowth-crm/contratos';
import type { ErrorApi } from '../../../core/shared/services/api.service';
import { DocumentalService } from '../../../core/shared/services/documental.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { FichaDocumentoComponent } from '../documentos/ficha-documento.component';
import { FichaClienteComponent } from './ficha-cliente.component';

/**
 * abrir por enlace la ficha de algo que no está entre lo que la persona ve (la API responde 404) muestra
 * «no encontrado», sin «Reintentar» ni aviso de caída. Una caída de verdad (500) sí ofrece «Reintentar».
 */
const fallo = (estado: number, mensaje: string): ErrorApi => ({ codigo: estado === 404 ? 'no_encontrado' : 'error_interno', mensaje, detalles: [], solicitudId: null, estado });

describe('� ficha del cliente abierta por enlace', () => {
  async function montar(error: ErrorApi): Promise<{ raiz: HTMLElement; notificador: jasmine.SpyObj<NotificadorService>; cerrar: jasmine.Spy }> {
    TestBed.resetTestingModule();
    const notificador = jasmine.createSpyObj<NotificadorService>('NotificadorService', ['exito', 'error', 'aviso']);
    const cerrar = jasmine.createSpy('close');
    const permisos: CodigoPermiso[] = ['cliente:leer'];
    await TestBed.configureTestingModule({
      imports: [FichaClienteComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: ClientesService, useValue: { obtener: () => throwError(() => error), citas: () => of({ items: [], siguienteCursor: null }) } },
        {
          provide: SesionService,
          useValue: {
            puede: (p: CodigoPermiso) => permisos.includes(p),
            soloLectura: () => false,
            usuario: signal({ id: 'u-1', permisos }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
        { provide: NotificadorService, useValue: notificador },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: MAT_DIALOG_DATA, useValue: { clienteId: `p-${error.estado}` } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(FichaClienteComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { raiz: fixture.nativeElement as HTMLElement, notificador, cerrar };
  }

  it('con un 404 dice que no está entre las que puede ver, ofrece «Cerrar» y no «Reintentar» ni un aviso de error', async () => {
    const { raiz, notificador, cerrar } = await montar(fallo(404, 'No encontramos ese cliente.'));
    const estado = raiz.querySelector('[data-ficha-no-disponible]');
    expect(estado).not.toBeNull();
    expect(estado!.textContent).toContain('APP.FICHA_NO_DISPONIBLE.TITULO');
    expect(raiz.textContent).not.toContain('APP.REINTENTAR');
    expect(raiz.textContent).not.toContain('APP.AVISO_TECNICO.TITULO');
    expect(notificador.error).not.toHaveBeenCalled();
    (estado!.querySelector('button') as HTMLButtonElement).click();
    expect(cerrar).toHaveBeenCalled();
  });

  it('con una caída (500) sigue ofreciendo «Reintentar»', async () => {
    const { raiz, notificador } = await montar(fallo(500, 'No pudimos completar la solicitud.'));
    expect(raiz.querySelector('[data-ficha-no-disponible]')).toBeNull();
    expect(raiz.textContent).toContain('APP.REINTENTAR');
    expect(notificador.error).toHaveBeenCalled();
  });
});

describe('� ficha de un documento abierta por enlace', () => {
  async function montar(error: ErrorApi): Promise<HTMLElement> {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [FichaDocumentoComponent],
      providers: [
        provideRouter([]),
        { provide: DocumentalService, useValue: { documento: () => throwError(() => error) } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj<NotificadorService>('NotificadorService', ['exito', 'error', 'aviso']) },
        { provide: ActivatedRoute, useValue: { paramMap: new BehaviorSubject(convertToParamMap({ id: 'd-1' })) } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(FichaDocumentoComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('con un 404 dice «No encontramos este documento», sin presentarlo como un error', async () => {
    const raiz = await montar(fallo(404, 'No encontramos ese documento.'));
    expect(raiz.querySelector('[data-documento-no-disponible]')).not.toBeNull();
    expect(raiz.textContent).toContain('No encontramos este documento');
    expect(raiz.textContent).not.toContain('No pudimos abrir el documento');
  });

  it('con otro error sigue diciendo que no se pudo abrir', async () => {
    const raiz = await montar(fallo(500, 'No pudimos completar la solicitud.'));
    expect(raiz.querySelector('[data-documento-no-disponible]')).toBeNull();
    expect(raiz.textContent).toContain('No pudimos abrir el documento');
  });
});
