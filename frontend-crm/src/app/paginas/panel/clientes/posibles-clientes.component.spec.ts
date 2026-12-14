import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { NEVER, of } from 'rxjs';
import {
  MATRIZ_ROLES,
  ROLES_NEGOCIO,
  esRolSoloLectura,
  type CodigoPermiso,
  type CuentaVista,
  type ListaPosiblesClientes,
  type UsuarioVista,
} from '@bizzgrowth-crm/contratos';
import { AtencionPagina } from '../../../core/shared/datos/atencion-pagina.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { PosiblesClientesService } from '../../../core/shared/services/posibles-clientes.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { PosiblesClientesComponent, puedeVerPosibles } from './posibles-clientes.component';
import { InterruptoresService } from '../../../core/shared/components/interruptores/interruptores.component';

/**
 * «Posibles clientes» en Clientes. Se ve con Clientes y Leads; «Pasar a cliente» y «Descartar»,
 * además, con un rol que no sea de solo lectura: lo mismo que la API (`backend/test/d320-permisos-front-back.test.ts`).
 * El motivo se muestra sin el mensaje. Datos inventados ([EJEMPLO]).
 */

const LISTA: ListaPosiblesClientes = {
  items: [
    {
      id: 'pp-1',
      leadId: 'l-1',
      nombre: 'Ana [EJEMPLO]',
      motivos: [{ senal: 'asesora_confirmo_cita', en: '2026-11-12T15:00:00Z', conversacion: 77, texto: 'La asesora confirmó su cita el 12 de noviembre de 2026.' }],
      estado: 'propuesto',
      detectadoEn: '2026-11-12T15:00:00Z',
      resueltoEn: null,
      resueltoPor: null,
      clienteId: null,
    },
  ],
  porRevisar: 1,
  busquedaEncendida: true,
  cuentaChatwoot: '1',
};

async function montar(puede: (p: CodigoPermiso) => boolean, soloLectura = false, lista: ListaPosiblesClientes = LISTA) {
  const servicio = {
    listar: jasmine.createSpy('listar').and.returnValue(of(lista)),
    pasar: jasmine.createSpy('pasar'),
    descartar: jasmine.createSpy('descartar').and.returnValue(of({ id: 'pp-1', estado: 'descartado' })),
  };
  const abrir = jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(true) });
  TestBed.resetTestingModule();
  await TestBed.configureTestingModule({
    imports: [PosiblesClientesComponent],
    providers: [
      provideNoopAnimations(),
        { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
      { provide: PosiblesClientesService, useValue: servicio },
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
    .overrideProvider(MatDialog, { useValue: { open: abrir } })
    .compileComponents();
  const fixture = TestBed.createComponent(PosiblesClientesComponent);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { raiz: fixture.nativeElement as HTMLElement, servicio, abrir };
}

describe('PosiblesClientesComponent · ', () => {
  it('muestra el motivo sin el mensaje y pide confirmación antes de descartar', async () => {
    const { raiz, servicio, abrir } = await montar(() => true);
    const fila = raiz.querySelector('[data-prueba="posible"]')!;
    expect(fila.textContent).toContain('La asesora confirmó su cita el 12 de noviembre de 2026.');
    expect(raiz.querySelector('[data-prueba="por-revisar"]')!.textContent).toContain('1 por revisar');
    raiz.querySelector<HTMLButtonElement>('[data-accion="descartar"]')!.click();
    expect(abrir).toHaveBeenCalled();
    expect(servicio.descartar).toHaveBeenCalledOnceWith('pp-1');
  });

  it('«Pasar a cliente» abre el diálogo de siempre, confirmando por la propuesta', async () => {
    const { raiz, abrir } = await montar(() => true);
    raiz.querySelector<HTMLButtonElement>('[data-accion="pasar"]')!.click();
    const datos = abrir.calls.mostRecent().args[1].data;
    expect(datos.lead).toEqual({ id: 'l-1', nombre: 'Ana [EJEMPLO]' });
    expect(datos.sinCompletar).toBeTrue();
    expect(typeof datos.pasar).toBe('function');
  });

  it('con la búsqueda automática apagada y nadie por revisar, la caja no se pinta', async () => {
    const { raiz } = await montar(() => true, false, { ...LISTA, items: [], porRevisar: 0, busquedaEncendida: false });
    expect(raiz.querySelector('[data-prueba="posibles-clientes"]')).toBeNull();
    const encendida = await montar(() => true, false, { ...LISTA, items: [], porRevisar: 0, busquedaEncendida: true });
    expect(encendida.raiz.querySelector('[data-prueba="posibles-vacio"]')?.textContent).toContain('No hay nadie por revisar.');
  });

  for (const rol of ROLES_NEGOCIO) {
    it(`${rol}: la lista y los botones solo si la API los deja pasar`, async () => {
      const permisos = MATRIZ_ROLES[rol];
      const puede = (p: CodigoPermiso) => permisos[p] !== undefined;
      const ve = permisos['cliente:leer'] !== undefined && permisos['lead:leer'] !== undefined;
      expect(puedeVerPosibles({ puede })).withContext(rol).toBe(ve);
      if (!ve) return;
      const { raiz } = await montar(puede, esRolSoloLectura(rol));
      expect(raiz.querySelector('[data-accion="pasar"]') !== null).withContext(rol).toBe(!esRolSoloLectura(rol));
      expect(raiz.querySelector('[data-accion="descartar"]') !== null).withContext(rol).toBe(!esRolSoloLectura(rol));
    });
  }
});
