import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import type { CodigoPermiso, VistaCopiaExterna } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService } from '../../../../core/shared/services/sesion.service';
import { ConectoresService } from '../conectores.service';
import { ConectorCopiaExternaComponent } from './conector-copia-externa.component';

/**
 * Copia externa en Google Cloud (en fila), contra `/api/conexiones/copia-externa`:
 *  · del archivo JSON (botón con el estilo del panel) salen el correo y el proyecto antes de guardar; el bucket se acepta
 *    como `gs://…`; cambiar la cuenta o el bucket pide el código y después prueba;
 *  · la hora y la retención (7/4/6 por defecto, con sus topes) se guardan sin código;
 *  · el interruptor de la cabecera solo enciende con cuenta, bucket y una prueba buena, y dice por qué no;
 *  · la última copia (fecha, estado, tamaño y mensaje), «Desconectar» con confirmación y, si la ruta no existe, «Sin
 *    conectar».
 * Datos inventados (la llave es un texto falso: el componente solo mira la forma).
 */

const CUENTA = JSON.stringify({
  type: 'service_account',
  project_id: 'proyecto-ejemplo',
  private_key_id: 'id-ejemplo-abcd',
  private_key: '-----BEGIN EJEMPLO-----\nFALSA\n-----END EJEMPLO-----\n',
  client_email: 'respaldo@proyecto-ejemplo.iam.gserviceaccount.com',
});

function vista(extra: Partial<VistaCopiaExterna> = {}): VistaCopiaExterna {
  return {
    activa: false,
    bucket: null,
    cuentaServicio: { guardada: false, correo: null },
    hora: '04:00',
    retencion: { diarias: 7, semanales: 4, mensuales: 6 },
    ultima: null,
    ...extra,
  };
}

const COMPLETA = (extra: Partial<VistaCopiaExterna> = {}) =>
  vista({ bucket: 'respaldos-ejemplo', cuentaServicio: { guardada: true, correo: 'respaldo@proyecto-ejemplo.iam.gserviceaccount.com' }, ...extra });

describe('ConectorCopiaExternaComponent', () => {
  let fixture: ComponentFixture<ConectorCopiaExternaComponent>;
  let servicio: { vistaCopiaExterna: jasmine.Spy; guardarCopiaExterna: jasmine.Spy; probarCopiaExterna: jasmine.Spy };
  let dialogo: { open: jasmine.Spy };

  async function montar(inicial: VistaCopiaExterna | 'no-existe', permisos: CodigoPermiso[] = ['conexiones:administrar']): Promise<void> {
    servicio = {
      vistaCopiaExterna: jasmine
        .createSpy('vistaCopiaExterna')
        .and.returnValue(inicial === 'no-existe' ? throwError(() => ({ codigo: 'no_encontrado', mensaje: 'No existe.', detalles: [], solicitudId: null, estado: 404 })) : of(inicial)),
      guardarCopiaExterna: jasmine.createSpy('guardarCopiaExterna'),
      probarCopiaExterna: jasmine.createSpy('probarCopiaExterna').and.returnValue(of({ ok: true, mensaje: 'Funciona: subió y borró el archivo de prueba.' })),
    };
    dialogo = { open: jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(true) }) };
    await TestBed.configureTestingModule({
      imports: [ConectorCopiaExternaComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: ConectoresService, useValue: servicio },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error', 'aviso']) },
        { provide: SesionService, useValue: { puede: (p: CodigoPermiso) => permisos.includes(p) } },
      ],
    }).compileComponents();
    TestBed.overrideProvider(MatDialog, { useValue: dialogo });
    fixture = TestBed.createComponent(ConectorCopiaExternaComponent);
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const una = (p: string) => raiz().querySelector<HTMLElement>(`[data-prueba="${p}"]`);
  const campo = (nombre: string) => raiz().querySelector<HTMLInputElement>(`[data-campo="${nombre}"]`);
  function escribir(nombre: string, valor: string): void {
    const c = campo(nombre)!;
    c.value = valor;
    c.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }
  async function elegirArchivo(texto: string): Promise<void> {
    const archivo = new File([texto], 'cuenta.json', { type: 'application/json' });
    await fixture.componentInstance.elegirArchivo({ target: { files: [archivo], value: 'C:\\falso\\cuenta.json' } } as unknown as Event);
    fixture.detectChanges();
  }

  it('sin el permiso de «Conexiones» no se dibuja ni llama a la API', async () => {
    await montar(vista(), ['ia:gestionar']);
    expect(raiz().querySelector('[data-conector]')).toBeNull();
    expect(servicio.vistaCopiaExterna).not.toHaveBeenCalled();
  });

  it('si la ruta no existe en el servidor: «Sin conectar», sin configurar; la línea de abajo no lo repite', async () => {
    await montar('no-existe');
    expect(una('fc-estado')?.textContent).toContain('Sin conectar');
    expect(una('fc-resumen')?.textContent).not.toContain('Sin conectar');
    expect(una('fc-error')).toBeNull();
    expect(una('fc-abrir')).toBeNull();
  });

  it('el archivo va por un botón con estilo (no el nativo); de él salen el correo y el proyecto; uno que no es se explica', async () => {
    await montar(vista());
    const boton = una('ce-archivo')!;
    expect(boton.tagName).toBe('LABEL');
    expect(boton.textContent).toContain('Elegir archivo');
    await elegirArchivo(CUENTA);
    expect(raiz().querySelector('[data-cuenta-leida]')?.textContent).toContain('respaldo@proyecto-ejemplo.iam.gserviceaccount.com');
    expect(una('ce-archivo')?.textContent).toContain('cuenta.json');
    await elegirArchivo('{"type":"authorized_user"}');
    expect(raiz().querySelector('[data-cuenta-error]')?.textContent).toContain('cuenta de servicio');
  });

  it('guardar cuenta y bucket (desde gs://) pide el código; el archivo no se queda; después prueba', async () => {
    await montar(vista());
    await elegirArchivo(CUENTA);
    escribir('bucket', 'gs://respaldos-ejemplo/diario/');
    expect(raiz().querySelector('[data-bucket-normalizado]')?.textContent).toContain('respaldos-ejemplo');
    const boton = raiz().querySelector<HTMLButtonElement>('[data-guardar]')!;
    expect(boton.disabled).toBeTrue();
    escribir('codigo-seguridad', '654321');
    servicio.guardarCopiaExterna.and.returnValue(of(COMPLETA()));
    boton.click();
    fixture.detectChanges();
    expect(servicio.guardarCopiaExterna).toHaveBeenCalledWith({ cuentaServicioJson: CUENTA, bucket: 'respaldos-ejemplo', codigoSegundoFactor: '654321' });
    expect(fixture.componentInstance.archivo()).toBe('');
    expect(servicio.probarCopiaExterna).toHaveBeenCalled();
    expect(una('ce-cuenta-guardada')?.textContent).toContain('respaldo@proyecto-ejemplo.iam.gserviceaccount.com');
  });

  it('la hora y la retención se cambian sin código; la retención trae los topes', async () => {
    await montar(COMPLETA());
    expect(campo('hora')!.value).toBe('04:00');
    expect(campo('retencion-diarias')!.max).toBe('31');
    expect(campo('retencion-semanales')!.max).toBe('12');
    expect(campo('retencion-mensuales')!.max).toBe('24');
    escribir('hora', '03:30');
    escribir('retencion-diarias', '10');
    expect(campo('codigo-seguridad')).toBeNull();
    servicio.guardarCopiaExterna.and.returnValue(of(COMPLETA({ hora: '03:30', retencion: { diarias: 10, semanales: 4, mensuales: 6 } })));
    raiz().querySelector<HTMLButtonElement>('[data-guardar]')!.click();
    fixture.detectChanges();
    expect(servicio.guardarCopiaExterna).toHaveBeenCalledWith({ hora: '03:30', retencion: { diarias: 10, semanales: 4, mensuales: 6 } });
    escribir('retencion-diarias', '40');
    expect(raiz().querySelector<HTMLButtonElement>('[data-guardar]')!.disabled).toBeTrue();
  });

  it('el interruptor: sin cuenta y bucket, deshabilitado con la razón; con ellos, espera una prueba buena; luego guarda solo «activa»', async () => {
    await montar(vista());
    expect((una('interruptor') as HTMLButtonElement).disabled).toBeTrue();
    expect(una('interruptor-razon')?.textContent).toContain('Primero guarda la cuenta y el bucket.');
    TestBed.resetTestingModule();
    await montar(COMPLETA());
    expect((una('interruptor') as HTMLButtonElement).disabled).toBeTrue();
    expect(una('interruptor-razon')?.textContent).toContain('prueba buena');
    una('fc-probar')!.click();
    fixture.detectChanges();
    expect(una('fc-resultado')?.textContent).toContain('Funciona');
    const interruptor = una('interruptor') as HTMLButtonElement;
    expect(interruptor.disabled).toBeFalse();
    servicio.guardarCopiaExterna.and.returnValue(of(COMPLETA({ activa: true })));
    interruptor.click();
    fixture.detectChanges();
    expect(servicio.guardarCopiaExterna).toHaveBeenCalledWith({ activa: true });
    expect(una('interruptor')?.getAttribute('aria-checked')).toBe('true');
    expect(una('fc-estado')?.textContent).toContain('Conectado');
  });

  it('la última copia: fecha, estado, tamaño y mensaje; «Desconectar» pide confirmar y borra la cuenta', async () => {
    await montar(COMPLETA({ activa: true, ultima: { fecha: '2026-11-24T09:02:00.000Z', estado: 'ok', tamanoBytes: 1_258_291, mensaje: 'Copia subida.' } }));
    const ultima = una('ce-ultima')!;
    expect(ultima.textContent).toContain('Subió bien');
    expect(ultima.textContent).toContain('1,2 MB');
    expect(ultima.textContent).toContain('Copia subida.');
    servicio.guardarCopiaExterna.and.returnValue(of(vista()));
    una('ce-desconectar')!.click();
    fixture.detectChanges();
    expect(dialogo.open).toHaveBeenCalled();
    expect(servicio.guardarCopiaExterna).toHaveBeenCalledWith({ cuentaServicioJson: null });
  });
});
