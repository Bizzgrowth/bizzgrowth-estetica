import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import type { CodigoPermiso, VistaAvisosPlataforma } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService } from '../../../../core/shared/services/sesion.service';
import { ConectoresService } from '../conectores.service';
import { AvisosPlataformaComponent } from './avisos-plataforma.component';

/**
 * Avisos de la plataforma (162), contra `/api/conexiones/avisos-plataforma`:
 *  · la frase de qué es, los correos como fichas, cuántos, cuándo y quién la cambió;
 *  · agregar con Enter o «Agregar» (en minúsculas), sin repetidos, que tenga forma de correo y como mucho 10;
 *  · quitar, «Cancelar» vuelve a lo guardado, «Guardar» manda la lista entera;
 *  · lista vacía: aviso visible y guardar vacía pide confirmación;
 *  · sin el permiso, no se dibuja; con sesión de solo lectura, se ve sin editar; ruta inexistente, «Sin conectar».
 * Correos de @ejemplo.test.
 */

function vista(extra: Partial<VistaAvisosPlataforma> = {}): VistaAvisosPlataforma {
  return {
    destinatarios: ['guardia@ejemplo.test', 'soporte@ejemplo.test'],
    actualizadoEn: '2026-11-25T15:30:00.000Z',
    actualizadoPor: 'Administración [EJEMPLO]',
    maximo: 10,
    ...extra,
  };
}

describe('AvisosPlataformaComponent (162)', () => {
  let fixture: ComponentFixture<AvisosPlataformaComponent>;
  let servicio: { vistaAvisosPlataforma: jasmine.Spy; guardarAvisosPlataforma: jasmine.Spy };
  let dialogo: { open: jasmine.Spy };
  let notificador: { exito: jasmine.Spy; error: jasmine.Spy; aviso: jasmine.Spy };

  async function montar(
    inicial: VistaAvisosPlataforma | 'no-existe',
    opciones: { permisos?: CodigoPermiso[]; soloLectura?: boolean; confirma?: boolean; grupo?: 'plataforma' | 'marketing' } = {},
  ): Promise<void> {
    const permisos = opciones.permisos ?? ['conexiones:administrar'];
    servicio = {
      vistaAvisosPlataforma: jasmine
        .createSpy('vistaAvisosPlataforma')
        .and.returnValue(inicial === 'no-existe' ? throwError(() => ({ codigo: 'no_encontrado', mensaje: 'No existe.', detalles: [], solicitudId: null, estado: 404 })) : of(inicial)),
      guardarAvisosPlataforma: jasmine
        .createSpy('guardarAvisosPlataforma')
        .and.callFake((c: { destinatarios: string[] }) => of(vista({ destinatarios: c.destinatarios, actualizadoEn: '2026-11-26T14:00:00.000Z' }))),
    };
    dialogo = { open: jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(opciones.confirma ?? true) }) };
    notificador = { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') };
    await TestBed.configureTestingModule({
      imports: [AvisosPlataformaComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: ConectoresService, useValue: servicio },
        { provide: NotificadorService, useValue: notificador },
        { provide: SesionService, useValue: { puede: (p: CodigoPermiso) => permisos.includes(p), soloLectura: () => opciones.soloLectura === true } },
      ],
    }).compileComponents();
    TestBed.overrideProvider(MatDialog, { useValue: dialogo });
    fixture = TestBed.createComponent(AvisosPlataformaComponent);
    if (opciones.grupo) fixture.componentRef.setInput('grupo', opciones.grupo);
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const una = (p: string) => raiz().querySelector<HTMLElement>(`[data-prueba="${p}"]`);
  const todas = (p: string) => Array.from(raiz().querySelectorAll<HTMLElement>(`[data-prueba="${p}"]`));
  const texto = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const campo = () => raiz().querySelector<HTMLInputElement>('[data-campo="nuevo"]')!;
  const fichas = () => todas('ap-ficha').map(f => texto(f));
  function escribir(valor: string): void {
    campo().value = valor;
    campo().dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }
  function enter(): void {
    una('ap-agregar')!.dispatchEvent(new Event('submit'));
    fixture.detectChanges();
  }
  function clic(p: string): void {
    una(p)!.click();
    fixture.detectChanges();
  }

  it('sin el permiso de «Conexiones» no se dibuja ni llama a la API', async () => {
    await montar(vista(), { permisos: [] });
    expect(una('fc')).toBeNull();
    expect(servicio.vistaAvisosPlataforma).not.toHaveBeenCalled();
  });

  it('dice qué es, enseña los correos como fichas y el estado: cuántos, cuándo y quién', async () => {
    await montar(vista());
    expect(texto(una('fc-titulo'))).toBe('Avisos de la plataforma');
    expect(texto(una('fc-que-es'))).toBe(
      'Correos que reciben los avisos cuando algo de la plataforma falla: respaldos, espacio en disco, el CRM o la IA sin responder.',
    );
    expect(texto(una('fc-uso'))).toBe('2 correos');
    expect(fichas()).toEqual(['guardia@ejemplo.test', 'soporte@ejemplo.test']);
    expect(texto(una('ap-estado'))).toMatch(/^Cambiada el .*2026.* por Administración \[EJEMPLO\]\.$/);
    expect(una('ap-vacia')).toBeNull();
    expect((una('ap-guardar') as HTMLButtonElement).disabled).withContext('sin cambios, nada que guardar').toBeTrue();
    expect(raiz().textContent).not.toMatch(/anexo|art[íi]culo|README|\bD-\d|\bP-\d|agentes/i);
  });

  it('agrega con Enter y con el botón (en minúsculas); rechaza lo que no es correo y los repetidos', async () => {
    await montar(vista());
    escribir('  Nueva@Ejemplo.TEST ');
    enter();
    expect(fichas()).toEqual(['guardia@ejemplo.test', 'soporte@ejemplo.test', 'nueva@ejemplo.test']);
    expect(campo().value).toBe('');

    escribir('otra@ejemplo.test');
    clic('ap-boton-agregar');
    expect(fichas().length).toBe(4);

    escribir('no-es-correo');
    enter();
    expect(texto(una('ap-error'))).toBe('Eso no parece un correo. Debe verse como nombre@dominio.com.');
    expect(fichas().length).toBe(4);

    escribir('GUARDIA@ejemplo.test');
    enter();
    expect(texto(una('ap-error'))).toBe('Ese correo ya está en la lista.');
    expect(fichas().length).toBe(4);
    expect(una('ap-sin-guardar')).not.toBeNull();
  });

  it('como mucho 10: al llenarse, el campo se apaga y lo dice', async () => {
    await montar(vista({ destinatarios: Array.from({ length: 9 }, (_, i) => `p${i}@ejemplo.test`) }));
    escribir('decimo@ejemplo.test');
    enter();
    expect(fichas().length).toBe(10);
    expect(campo().disabled).toBeTrue();
    expect(texto(una('ap-lleno'))).toContain('Caben como mucho 10 correos');
  });

  it('quitar y guardar manda la lista entera; cancelar vuelve a lo guardado', async () => {
    await montar(vista());
    clic('ap-quitar');
    expect(fichas()).toEqual(['soporte@ejemplo.test']);
    clic('ap-cancelar');
    expect(fichas()).toEqual(['guardia@ejemplo.test', 'soporte@ejemplo.test']);
    expect(una('ap-cancelar')).toBeNull();

    clic('ap-quitar');
    escribir('turno@ejemplo.test');
    // Lo escrito sin pulsar «Agregar» también se guarda.
    clic('ap-guardar');
    expect(servicio.guardarAvisosPlataforma).toHaveBeenCalledOnceWith({ destinatarios: ['soporte@ejemplo.test', 'turno@ejemplo.test'] }, 'plataforma');
    expect(notificador.exito).toHaveBeenCalledWith('Lista de correos guardada.');
    expect(fichas()).toEqual(['soporte@ejemplo.test', 'turno@ejemplo.test']);
    expect(una('ap-sin-guardar')).toBeNull();
  });

  it('lista vacía: aviso visible; guardarla vacía pide confirmación (y sin confirmar no se manda)', async () => {
    await montar(vista({ destinatarios: ['solo@ejemplo.test'] }), { confirma: false });
    clic('ap-quitar');
    expect(texto(una('ap-vacia'))).toBe('La lista está vacía: nadie recibirá los avisos cuando algo de la plataforma falle. Agrega al menos un correo.');
    clic('ap-guardar');
    expect(dialogo.open).toHaveBeenCalledTimes(1);
    expect(servicio.guardarAvisosPlataforma).not.toHaveBeenCalled();

    dialogo.open.and.returnValue({ afterClosed: () => of(true) });
    clic('ap-guardar');
    expect(servicio.guardarAvisosPlataforma).toHaveBeenCalledOnceWith({ destinatarios: [] }, 'plataforma');
    expect(texto(una('fc-estado'))).toBe('Falta un dato');
    expect(texto(una('ap-vacia'))).toContain('nadie recibirá los avisos');
  });

  it('nunca guardada: lo dice; sin correos, el aviso está a la vista desde el principio', async () => {
    await montar(vista({ destinatarios: [], actualizadoEn: null, actualizadoPor: null }));
    expect(texto(una('fc-uso'))).toBe('Sin correos');
    expect(texto(una('ap-estado'))).toBe('Sin cambios guardados desde aquí.');
    expect(una('ap-vacia')).not.toBeNull();
  });

  it('sesión de solo lectura: ve los correos, sin quitar, agregar ni guardar', async () => {
    await montar(vista(), { soloLectura: true });
    expect(fichas()).toEqual(['guardia@ejemplo.test', 'soporte@ejemplo.test']);
    expect(una('ap-quitar')).toBeNull();
    expect(una('ap-agregar')).toBeNull();
    expect(una('ap-guardar')).toBeNull();
    expect(texto(una('fc-uso'))).toBe('2 correos');
    expect(texto(una('ap-estado'))).toContain('Cambiada el');
  });

  it('si la ruta no existe en el servidor: «Sin conectar», sin formulario', async () => {
    await montar('no-existe');
    expect(texto(una('fc-estado'))).toBe('Sin conectar');
    expect(una('ap')).toBeNull();
  });

  it('marketing: su propio nombre y su frase, lee y guarda su lista (no la de la plataforma)', async () => {
    await montar(vista({ destinatarios: ['mercadeo@ejemplo.test'] }), { grupo: 'marketing' });
    expect(servicio.vistaAvisosPlataforma).toHaveBeenCalledOnceWith('marketing');
    expect(texto(una('fc-titulo'))).toBe('Avisos de marketing');
    expect(texto(una('fc-que-es'))).toContain('apaga el envío de citas a Meta');
    expect(raiz().querySelector('#ap-nuevo-marketing')).not.toBeNull();
    clic('ap-quitar');
    clic('ap-guardar');
    expect(dialogo.open).toHaveBeenCalledTimes(1);
    expect(servicio.guardarAvisosPlataforma).toHaveBeenCalledOnceWith({ destinatarios: [] }, 'marketing');
    expect(notificador.exito).toHaveBeenCalledWith('Lista guardada vacía: nadie recibirá el aviso cuando se apague el envío a Meta.');
  });

  it('un error al guardar se avisa y la lista editada no se pierde', async () => {
    await montar(vista());
    servicio.guardarAvisosPlataforma.and.returnValue(throwError(() => ({ codigo: 'validacion', mensaje: '«x» está repetido.', detalles: [], solicitudId: null, estado: 422 })));
    clic('ap-quitar');
    clic('ap-guardar');
    expect(notificador.error).toHaveBeenCalled();
    expect(fichas()).toEqual(['soporte@ejemplo.test']);
    expect((una('ap-guardar') as HTMLButtonElement).disabled).toBeFalse();
  });
});
