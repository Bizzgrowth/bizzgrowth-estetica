import { TestBed } from '@angular/core/testing';
import { MatDialog, type MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import type { ErrorApi } from '../../../core/shared/services/api.service';
import { ExportacionService } from '../../../core/shared/services/exportacion.service';
import { MfaService } from '../../../core/shared/services/mfa.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { PerfilService, type Perfil } from '../../../core/shared/services/perfil.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { AjustesComponent } from './ajustes.component';
import { RecortarFotoComponent } from './recortar-foto.component';

/**
 * «Mi cuenta» rediseñada: todo sale de `GET /api/perfil`, la foto
 * se pone y se quita (066) y lo que cambia se refleja en la sesión para que el
 * sidebar lo pinte sin recargar. Datos inventados.
 */
describe('AjustesComponent · Mi cuenta', () => {
  const FOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

  function perfil(parcial: Partial<Perfil> = {}): Perfil {
    return {
      id: 'u-1',
      nombreCompleto: 'Persona Inventada',
      nombreCorto: null,
      email: 'persona@ejemplo.invalid',
      telefono: null,
      cargo: 'Recepción de prueba',
      rol: 'user',
      contrasenaCambiadaEn: null,
      debeCambiarContrasena: false,
      ultimoLogin: '2026-11-14T15:00:00.000Z',
      foto: null,
      ...parcial,
    };
  }

  let servicio: jasmine.SpyObj<PerfilService>;
  let sesion: { puede: jasmine.Spy; actualizarUsuario: jasmine.Spy; salir: jasmine.Spy };
  let notificador: jasmine.SpyObj<NotificadorService>;

  function montar(inicial: Perfil, permisos: string[] = []) {
    servicio = jasmine.createSpyObj<PerfilService>('PerfilService', ['obtener', 'actualizar', 'cambiarFoto', 'quitarFoto', 'cambiarContrasena']);
    servicio.obtener.and.returnValue(of(inicial));
    sesion = {
      puede: jasmine.createSpy('puede').and.callFake((p: string) => permisos.includes(p)),
      actualizarUsuario: jasmine.createSpy('actualizarUsuario'),
      salir: jasmine.createSpy('salir'),
    };
    notificador = jasmine.createSpyObj<NotificadorService>('NotificadorService', ['exito', 'error', 'aviso']);
    TestBed.configureTestingModule({
      imports: [AjustesComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: PerfilService, useValue: servicio },
        { provide: SesionService, useValue: sesion },
        { provide: NotificadorService, useValue: notificador },
        // «Exportar datos» solo se monta con exportar:gestionar; su servicio no hace falta llamarlo aquí.
        { provide: ExportacionService, useValue: {} },
        {
          provide: MfaService,
          useValue: { estado: () => of({ estado: 'inactivo', obligatorio: false, codigosDisponibles: 0, accesoRestringido: false }) },
        },
      ],
    });
    const fixture = TestBed.createComponent(AjustesComponent);
    fixture.detectChanges();
    return fixture;
  }

  const html = (fixture: ReturnType<typeof montar>) => fixture.nativeElement as HTMLElement;

  it('pinta a la persona con lo que da la API: nombre, correo, cargo, rol y foto generada', () => {
    const fixture = montar(perfil());
    const perfilHtml = html(fixture).querySelector('[data-seccion="perfil"]')!;
    expect(perfilHtml.textContent).toContain('Persona Inventada');
    expect(perfilHtml.textContent).toContain('persona@ejemplo.invalid');
    expect(perfilHtml.textContent).toContain('Recepción de prueba');
    expect(perfilHtml.textContent).toContain('Equipo');
    expect(perfilHtml.querySelector('img')).toBeNull();
    expect(perfilHtml.querySelector('[data-cambiar-foto]')?.textContent).toContain('Subir una foto');
    expect(perfilHtml.querySelector('[data-quitar-foto]')).toBeNull();
    expect((html(fixture).querySelector('#cuenta-nombre') as HTMLInputElement).value).toBe('Persona Inventada');
    expect((html(fixture).querySelector('#cuenta-email') as HTMLInputElement).value).toBe('persona@ejemplo.invalid');
  });

  it('con foto: la muestra; «Quitar foto» la quita y la sesión lo refleja al instante', () => {
    const fixture = montar(perfil({ foto: FOTO }));
    expect(html(fixture).querySelector('[data-seccion="perfil"] img.avatar--foto')?.getAttribute('src')).toBe(FOTO);
    servicio.quitarFoto.and.returnValue(of(perfil({ foto: null })));
    let confirma = false;
    const abrir = spyOn(fixture.debugElement.injector.get(MatDialog), 'open').and.callFake(() => ({ afterClosed: () => of(confirma) }) as MatDialogRef<unknown>);

    // Primero pregunta (en rojo): si se cancela, la foto se queda.
    (html(fixture).querySelector('[data-quitar-foto]') as HTMLButtonElement).click();
    expect(abrir).toHaveBeenCalledTimes(1);
    expect((abrir.calls.mostRecent().args[1]?.data as { destructivo: boolean }).destructivo).toBeTrue();
    expect(servicio.quitarFoto).not.toHaveBeenCalled();

    confirma = true;
    (html(fixture).querySelector('[data-quitar-foto]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(servicio.quitarFoto).toHaveBeenCalledTimes(1);
    expect(sesion.actualizarUsuario).toHaveBeenCalledWith({ foto: null });
    expect(notificador.exito).toHaveBeenCalled();
    expect(html(fixture).querySelector('[data-seccion="perfil"] img')).toBeNull();
  });

  it('un archivo que no es JPG, PNG ni WEBP se rechaza en el navegador, con el motivo bajo la foto', async () => {
    const fixture = montar(perfil());
    const entrada = html(fixture).querySelector('[data-selector-foto]') as HTMLInputElement;
    const transferencia = new DataTransfer();
    transferencia.items.add(new File([new Uint8Array(10)], 'animado.gif', { type: 'image/gif' }));
    entrada.files = transferencia.files;

    await fixture.componentInstance.elegirFoto({ target: entrada } as unknown as Event);
    fixture.detectChanges();

    expect(servicio.cambiarFoto).not.toHaveBeenCalled();
    expect(html(fixture).querySelector('[data-error-foto]')?.textContent).toContain('JPG, PNG o WEBP');
  });

  /** Un PNG válido dibujado en el momento, metido en el selector de archivo. */
  async function elegirPng(fixture: ReturnType<typeof montar>): Promise<void> {
    const lienzo = document.createElement('canvas');
    lienzo.width = 320;
    lienzo.height = 180;
    lienzo.getContext('2d')!.fillRect(0, 0, 320, 180);
    const blob = await new Promise<Blob>(resolver => lienzo.toBlob(b => resolver(b!), 'image/png'));
    const entrada = html(fixture).querySelector('[data-selector-foto]') as HTMLInputElement;
    const transferencia = new DataTransfer();
    transferencia.items.add(new File([blob], 'prueba.png', { type: 'image/png' }));
    entrada.files = transferencia.files;
    await fixture.componentInstance.elegirFoto({ target: entrada } as unknown as Event);
    fixture.detectChanges();
  }

  it('una foto válida abre el encuadre y, al guardarlo, se sube el data URL recortado', async () => {
    const fixture = montar(perfil());
    const abrir = spyOn(fixture.debugElement.injector.get(MatDialog), 'open').and.returnValue({ afterClosed: () => of(FOTO) } as MatDialogRef<unknown>);
    servicio.cambiarFoto.and.returnValue(of(perfil({ foto: FOTO })));

    await elegirPng(fixture);

    expect(abrir).toHaveBeenCalledTimes(1);
    expect(abrir.calls.mostRecent().args[0]).toBe(RecortarFotoComponent);
    expect(servicio.cambiarFoto).toHaveBeenCalledOnceWith(FOTO);
    expect(sesion.actualizarUsuario).toHaveBeenCalledWith({ foto: FOTO });
    expect(html(fixture).querySelector('[data-seccion="perfil"] img.avatar--foto')?.getAttribute('src')).toBe(FOTO);
  });

  it('cancelar el encuadre no sube nada', async () => {
    const fixture = montar(perfil());
    spyOn(fixture.debugElement.injector.get(MatDialog), 'open').and.returnValue({ afterClosed: () => of(undefined) } as MatDialogRef<unknown>);

    await elegirPng(fixture);

    expect(servicio.cambiarFoto).not.toHaveBeenCalled();
    expect(fixture.componentInstance.subiendoFoto()).toBeFalse();
  });

  it('el motivo del 422 del servidor en «foto» se enseña bajo la foto', () => {
    const fixture = montar(perfil({ foto: FOTO }));
    const error: ErrorApi = { codigo: 'validacion', mensaje: 'Revisa la foto.', detalles: [{ campo: 'foto', mensaje: 'La foto pesa más de 200 KB.' }], solicitudId: null, estado: 422 };
    servicio.quitarFoto.and.returnValue(throwError(() => error));
    spyOn(fixture.debugElement.injector.get(MatDialog), 'open').and.returnValue({ afterClosed: () => of(true) } as MatDialogRef<unknown>);
    fixture.componentInstance.quitarFoto();
    fixture.detectChanges();
    expect(html(fixture).querySelector('[data-error-foto]')?.textContent).toContain('200 KB');
    expect(sesion.actualizarUsuario).not.toHaveBeenCalled();
  });

  it('guardar los datos actualiza el nombre de la sesión sin recargar', () => {
    const fixture = montar(perfil());
    servicio.actualizar.and.returnValue(of(perfil({ nombreCompleto: 'Persona Renombrada', nombreCorto: 'Perso' })));
    fixture.componentInstance.formulario.patchValue({ nombreCompleto: 'Persona Renombrada', nombreCorto: 'Perso' });
    fixture.componentInstance.guardar();
    expect(servicio.actualizar).toHaveBeenCalledWith(jasmine.objectContaining({ nombreCompleto: 'Persona Renombrada', nombreCorto: 'Perso' }));
    expect(sesion.actualizarUsuario).toHaveBeenCalledWith({ nombreCompleto: 'Persona Renombrada', nombreCorto: 'Perso' });
  });

  it('sin teléfono en «Tus datos»: guardar no lo manda, así el del servidor se conserva', () => {
    const fixture = montar(perfil({ telefono: '+573001234567' }));
    expect(html(fixture).querySelector('#cuenta-telefono')).toBeNull();
    servicio.actualizar.and.returnValue(of(perfil({ telefono: '+573001234567' })));
    fixture.componentInstance.guardar();
    const enviado = servicio.actualizar.calls.mostRecent().args[0];
    expect('telefono' in enviado).toBeFalse();
  });

  it('sin permiso de exportar quedan perfil, tus datos y seguridad, y nunca «Plataforma»', () => {
    const fixture = montar(perfil());
    const secciones = Array.from(html(fixture).querySelectorAll('[data-seccion]')).map(s => s.getAttribute('data-seccion'));
    expect(secciones).toEqual(['perfil', 'datos', 'seguridad']);
  });

  it('«Exportar datos» ya no vive en Mi cuenta: es su propio módulo', () => {
    const fixture = montar(perfil(), ['exportar:gestionar']);
    const secciones = Array.from(html(fixture).querySelectorAll('[data-seccion]')).map(s => s.getAttribute('data-seccion'));
    expect(secciones).toEqual(['perfil', 'datos', 'seguridad']);
  });

  it('un campo obligatorio vacío no es error hasta intentar guardar', () => {
    const fixture = montar(perfil());
    const nombre = fixture.componentInstance.formulario.controls.nombreCompleto;
    nombre.setValue('');
    nombre.markAsTouched();
    fixture.detectChanges();
    expect(fixture.componentInstance.invalido('nombreCompleto')).toBeFalse();

    fixture.componentInstance.guardar();
    fixture.detectChanges();
    expect(servicio.actualizar).not.toHaveBeenCalled();
    expect(fixture.componentInstance.invalido('nombreCompleto')).toBeTrue();
    expect(html(fixture).querySelector('#cuenta-nombre-error')).not.toBeNull();
  });

  it('un valor mal escrito sí es error al salir del campo', () => {
    const fixture = montar(perfil());
    const nombre = fixture.componentInstance.formulario.controls.nombreCompleto;
    nombre.setValue('ab');
    nombre.markAsTouched();
    expect(fixture.componentInstance.invalido('nombreCompleto')).toBeTrue();
  });

  /** Ajustes es solo de la cuenta: nada del asistente, ni con todos los permisos. */
  it('no muestra nada del asistente virtual ni de su corte, ni con todos los permisos', () => {
    const fixture = montar(perfil(), ['perfil:leer', 'ajuste:plataforma', 'ia:gestionar', 'panel:ejecutivo']);
    const raiz = html(fixture);
    expect(raiz.querySelector('[data-seccion="plataforma"], [data-bloque="agente"], [data-puente-ia]')).toBeNull();
    expect(raiz.textContent).not.toMatch(/asistente|agente|plataforma/i);
  });
});
