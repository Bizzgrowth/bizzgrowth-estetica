import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { NEVER, of } from 'rxjs';
import {
  MATRIZ_ROLES,
  ROLES_NEGOCIO,
  esRolSoloLectura,
  type CodigoPermiso,
  type CodigoRolNegocio,
  type CsatPendienteVista,
  type CuentaVista,
  type ProtocolosVista,
  type TareaProtocoloVista,
  type UsuarioVista,
} from '@bizzgrowth-crm/contratos';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { AtencionPagina } from '../../../core/shared/datos/atencion-pagina.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ProtocolosService } from '../../../core/shared/services/protocolos.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { SeguimientoComponent } from './seguimiento.component';
import { InterruptoresService } from '../../../core/shared/components/interruptores/interruptores.component';

/**
 * · ciclo del cliente en Seguimiento: «Sin confirmar», y «Nuevo protocolo», «Confirmar», «Editar» y
 * «Borrar» solo para quien administra el módulo (la misma regla que la API: `backend/test/d310-ciclo-cliente.test.ts` y
 * `backend/test/d351-agenda-y-seguimiento.test.ts`), a quién se escala cada tarea y la marca de ejemplo.
 */

const PROTOCOLOS: ProtocolosVista = {
  items: [
    {
      id: 'p-consultoria',
      codigo: 'consultoria',
      nombre: 'Consultoría estratégica',
      descripcion: '',
      version: 2,
      confirmadoPorNegocio: false,
      fuente: '',
      servicioId: 'proc-consultoria',
      servicioNombre: 'Consultoría estratégica',
      hitos: [
        { id: 'h1', orden: 1, nombre: 'Seguimiento día 1', tipo: 'seguimiento', diasDesdeServicio: 1, ventanaDias: 0, pideFoto: true, escalarA: 'profesional', guiaMensaje: 'Preguntar cómo sigue.' },
        { id: 'h1b', orden: 2, nombre: 'Seguimiento día 2', tipo: 'seguimiento', diasDesdeServicio: 2, ventanaDias: 0, pideFoto: true, escalarA: 'profesional' },
        { id: 'h2', orden: 2, nombre: 'Aviso de nueva aplicación (mes 8)', tipo: 'reactivacion', diasDesdeServicio: 240, ventanaDias: 15, pideFoto: false, escalarA: 'asesor' },
      ],
    },
  ],
  servicios: [],
};

const TAREA: TareaProtocoloVista = {
  id: 't-1',
  instanciaId: 'i-1',
  cliente: 'Cliente [EJEMPLO] (demo)',
  protocolo: 'Consultoría estratégica',
  nombre: 'Seguimiento día 2',
  tipo: 'seguimiento',
  objetivoEn: new Date(Date.now() - 3_600_000).toISOString(),
  ventanaHasta: new Date(Date.now() + 3_600_000).toISOString(),
  pideFoto: true,
  estado: 'pendiente',
  escalada: true,
  motivoEscalada: 'Mandó una foto con un morado',
  escalarA: 'profesional',
  profesional: 'Profesional [EJEMPLO]',
  esDemo: true,
};

async function montar(
  puede: (permiso: CodigoPermiso) => boolean,
  soloLectura = false,
  respuestaDialogo: unknown = false,
  csat: CsatPendienteVista[] = [],
) {
  const marcarCsatAtendida = jasmine.createSpy('marcarCsatAtendida').and.returnValue(of({ atendida: true }));
  const confirmar = jasmine.createSpy('confirmar').and.returnValue(of({ ...PROTOCOLOS.items[0]!, confirmadoPorNegocio: true }));
  const borrar = jasmine.createSpy('borrar').and.returnValue(of({ borrado: true }));
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [SeguimientoComponent, TranslateModule.forRoot()],
    providers: [
      provideNoopAnimations(),
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
      provideRouter([]),
      {
        provide: ProtocolosService,
        useValue: {
          agenda: () => of({ items: [TAREA], siguienteCursor: null }),
          protocolos: () => of(PROTOCOLOS),
          csatPendientes: () => of({ items: csat, siguienteCursor: null }),
          marcarCsatAtendida,
          confirmar,
          borrar,
        },
      },
      {
        provide: SesionService,
        useValue: {
          puede,
          soloLectura: () => soloLectura,
          usuario: signal({ id: 'u-1' } as UsuarioVista),
          cuentaActiva: signal({ id: 'cuenta-1' } as CuentaVista),
          cuentaId: () => 'cuenta-1',
        },
      },
      { provide: AtencionPagina, useValue: { visible: () => true, dialogoAbierto: () => false, alVolver: NEVER } },
      { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error']) },
    ],
  })
    .overrideProvider(MatDialog, { useValue: { open: jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(respuestaDialogo) }) } })
    .compileComponents();
  const fixture: ComponentFixture<SeguimientoComponent> = TestBed.createComponent(SeguimientoComponent);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, raiz: fixture.nativeElement as HTMLElement, confirmar, borrar, marcarCsatAtendida, dialogo: TestBed.inject(MatDialog) };
}

/** La configuración de los protocolos va en su pestaña: «Protocolos». */
function verProtocolos(fixture: ComponentFixture<SeguimientoComponent>): void {
  (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-pestana="protocolos"]')!.click();
  fixture.detectChanges();
}

describe('Seguimiento · ciclo del cliente', () => {
  it('dice en qué se diferencia del pipeline, y el protocolo sin confirmar dice «Sin confirmar» y cada paso a quién pasa', async () => {
    const { raiz, fixture } = await montar(() => true);
    expect(raiz.querySelector('[data-prueba="cabecera-diferencia"]')!.textContent).toContain('El pipeline sigue la venta hasta la cita. Seguimiento cuida al cliente después del servicio.');
    // Lo del día y la configuración no van mezclados: los protocolos están en su pestaña.
    expect(raiz.querySelector('[data-protocolo="consultoria"]')).toBeNull();
    verProtocolos(fixture);
    const consultoría = raiz.querySelector('[data-protocolo="consultoria"]')!;
    expect(consultoría.querySelector('[data-prueba="por-confirmar"]')!.textContent).toContain('Sin confirmar');
    expect(consultoría.textContent).toContain('pasa a: El profesional que hizo el servicio');
    expect(consultoría.textContent).toContain('pasa a: Asesora comercial');
    expect(consultoría.textContent).toContain('Mes 8');
  });

  it('QA: a quién pasa se dice una vez por protocolo y en el paso solo si es otra persona; la guía se abre aparte', async () => {
    const { raiz, fixture } = await montar(() => true);
    verProtocolos(fixture);
    const consultoría = raiz.querySelector('[data-protocolo="consultoria"]')!;
    expect(consultoría.querySelector('[data-prueba="escala-comun"]')!.textContent).toContain('El profesional que hizo el servicio');
    expect(consultoría.querySelectorAll('.protocolo__escala').length).toBe(1);
    expect(consultoría.querySelector('[data-prueba="guia-paso"]')).toBeNull();
    consultoría.querySelector<HTMLButtonElement>('[data-prueba="ver-guia"]')!.click();
    fixture.detectChanges();
    const guia = consultoría.querySelector('[data-prueba="guia-paso"]')!.textContent!;
    expect(guia).toContain('Preguntar cómo sigue');
    expect(guia).not.toContain;
  });

  it('los protocolos por confirmar van en una nota con su acción, no en un aviso amarillo', async () => {
    const { raiz } = await montar(() => true);
    expect(raiz.querySelector('[data-prueba="nota-sin-confirmar"]')).not.toBeNull();
    expect(raiz.querySelector('[data-prueba="ir-a-protocolos"]')).not.toBeNull();
    expect(raiz.querySelector('.aviso-protocolos:not([data-sin-actualizar])')).toBeNull();
  });

  it('«Revisar protocolos» de la nota abre la pestaña «Protocolos»', async () => {
    const { raiz, fixture } = await montar(() => true);
    raiz.querySelector<HTMLButtonElement>('[data-prueba="ir-a-protocolos"]')!.click();
    fixture.detectChanges();
    expect(raiz.querySelector('[data-pestana="protocolos"]')!.getAttribute('aria-selected')).toBe('true');
    expect(raiz.querySelector('[data-protocolo="consultoria"]')).not.toBeNull();
  });

  it('«Esperan una llamada» tiene sus acciones: ver la ficha (con el teléfono) y «Ya la llamé», que pregunta y la saca', async () => {
    const csat: CsatPendienteVista = {
      id: 'cs-1', clienteId: 'pac-1', cliente: 'Cliente [EJEMPLO]', puntaje: 2, comentario: 'Esperé mucho.',
      creadoEn: new Date().toISOString(), contactoHumanoAntesDe: new Date(Date.now() + 3_600_000).toISOString(),
    };
    const { raiz, dialogo, marcarCsatAtendida } = await montar(() => true, false, true, [csat]);
    const ficha = raiz.querySelector<HTMLAnchorElement>('[data-prueba="csat-ficha"]')!;
    expect(ficha.getAttribute('href')).toBe('/panel/clientes?ficha=pac-1');
    expect(raiz.textContent).toContain('Llamar antes de:');
    raiz.querySelector<HTMLButtonElement>('[data-prueba="csat-llamada"]')!.click();
    const datos = (dialogo.open as jasmine.Spy).calls.mostRecent().args[1].data as { textoConfirmar: string; destructivo?: boolean };
    expect([datos.textoConfirmar, datos.destructivo]).toEqual(['Sí, ya la llamé', undefined]);
    expect(marcarCsatAtendida).toHaveBeenCalledOnceWith('cs-1');
  });

  it('«Confirmar» llama a la API y vuelve a pedir el seguimiento', async () => {
    const { raiz, confirmar, fixture } = await montar(() => true);
    verProtocolos(fixture);
    const invalidar = spyOn(TestBed.inject(AlmacenDatos), 'invalidar').and.callThrough();
    raiz.querySelector<HTMLButtonElement>('[data-prueba="confirmar-protocolo"]')!.click();
    expect(confirmar).toHaveBeenCalledOnceWith('p-consultoria');
    expect(invalidar).toHaveBeenCalledWith('seguimiento');
  });

  it('la tarea escalada dice a quién le llega y la de la demostración va marcada', async () => {
    const { raiz } = await montar(() => true);
    expect(raiz.querySelector('[data-prueba="escalada-a"]')!.textContent).toContain('El profesional que hizo el servicio (Profesional [EJEMPLO])');
    expect(raiz.querySelector('[data-prueba="tarea-demo"]')!.textContent).toContain('Demostración');
  });

  for (const rol of ROLES_NEGOCIO) {
    it(`${rol}: «Confirmar» y «Editar» solo si la API los deja pasar`, async () => {
      const permisos = MATRIZ_ROLES[rol as CodigoRolNegocio];
      if (permisos['protocolo:leer'] === undefined) {
        // Sin el módulo, la ruta del panel no se abre (y la API responde 403 a todo Seguimiento).
        expect(permisos['protocolo:configurar']).withContext(rol).toBeUndefined();
        return;
      }
      const { raiz, fixture } = await montar(p => permisos[p] !== undefined, esRolSoloLectura(rol));
      const administra = permisos['protocolo:configurar'] !== undefined && !esRolSoloLectura(rol);
      // Completar y escalar tareas siguen con el módulo (no AUDITORÍA, que solo consulta).
      expect(raiz.querySelector('.tarea__acciones') !== null).withContext(rol).toBe(!esRolSoloLectura(rol));
      verProtocolos(fixture);
      expect(raiz.querySelector('[data-prueba="confirmar-protocolo"]') !== null).withContext(rol).toBe(administra);
      expect(raiz.querySelector('[data-prueba="editar-protocolo"]') !== null).withContext(rol).toBe(administra);
      expect(raiz.querySelector('[data-prueba="nuevo-protocolo"]') !== null).withContext(rol).toBe(administra);
      expect(raiz.querySelector('[data-prueba="borrar-protocolo"]') !== null).withContext(rol).toBe(administra);
    });
  }
});

describe('Seguimiento · crear y borrar protocolos', () => {
  it('«Nuevo protocolo» abre el mismo diálogo, vacío (sin protocolo) y con el catálogo', async () => {
    const { raiz, dialogo, fixture } = await montar(() => true);
    verProtocolos(fixture);
    raiz.querySelector<HTMLButtonElement>('[data-prueba="nuevo-protocolo"]')!.click();
    const llamada = (dialogo.open as jasmine.Spy).calls.mostRecent();
    expect((llamada.args[1] as { data: { protocolo: unknown } }).data.protocolo).toBeNull();
  });

  it('«Borrar» pide confirmación y, confirmado, llama a la API y vuelve a pedir el seguimiento', async () => {
    const { raiz, borrar, fixture } = await montar(() => true, false, true);
    verProtocolos(fixture);
    const invalidar = spyOn(TestBed.inject(AlmacenDatos), 'invalidar').and.callThrough();
    raiz.querySelector<HTMLButtonElement>('[data-prueba="borrar-protocolo"]')!.click();
    expect(borrar).toHaveBeenCalledOnceWith('p-consultoria');
    expect(invalidar).toHaveBeenCalledWith('seguimiento');
  });

  it('cancelar la confirmación no borra nada', async () => {
    const { raiz, borrar, fixture } = await montar(() => true);
    verProtocolos(fixture);
    raiz.querySelector<HTMLButtonElement>('[data-prueba="borrar-protocolo"]')!.click();
    expect(borrar).not.toHaveBeenCalled();
  });
});
