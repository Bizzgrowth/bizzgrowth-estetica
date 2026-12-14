import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import { By } from '@angular/platform-browser';
import { ACCIONES_PROMOCIONES, AYUDA_PROMOCION, MATRIZ_ROLES, ROLES_NEGOCIO, esRolSoloLectura, type CodigoPermiso, type PromocionVista } from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import type { DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import type { ErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { PromocionesComponent } from './promociones.component';
import { PromocionesService } from './promociones.service';
import { elegirOpcion, opcionesDelSelector } from '../../../core/shared/components/selector/selector.testing';

/**
 * «Promociones». Lo que se fija: la administración ve la lista con su estado y si el asistente la conoce
 * hoy, enciende y apaga con el interruptor, y crea con el servicio elegido del catálogo (las fechas y la descripción
 * se validan como en el servidor, y lo que el servidor rechaza se muestra en su campo). Quien solo tiene
 * `promociones:ver` (o es de solo consulta) ve la lista sin botones que cambien algo. Datos [EJEMPLO].
 */

const VIGENTE: PromocionVista = {
  id: '11111111-1111-4111-8111-111111111111',
  alcance: 'servicio',
  publico: 'todos',
  mencion: 'si_pregunta',
  servicioIds: [],
  categorias: [],
  servicios: ['Consultoría estratégica'],
  servicioId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  servicio: 'Consultoría estratégica',
  servicioActivo: true,
  inicio: '2026-11-18',
  fin: '2026-11-30',
  descripcion: 'Asesoría al 50 % para consultoría [EJEMPLO].',
  habilitada: true,
  porConfirmar: false,
  estado: 'vigente',
  laConoceElAsistente: true,
  actualizadoEn: '2026-11-18T15:00:00.000Z',
  conCodigo: false,
  codigo: null,
  codigoEnDescripcion: false,
};
/** una promoción solo para quien tenga un código (la administración lo recibe en claro para editarlo). */
const CON_CODIGO: PromocionVista = {
  ...VIGENTE,
  id: '44444444-4444-4444-8444-444444444444',
  servicio: 'Asesoría',
  descripcion: 'Asesoría gratis con tu código de obsequio OBSEQUIO25 [EJEMPLO].',
  conCodigo: true,
  codigoEnDescripcion: true,
  codigo: 'OBSEQUIO25',
};
const APAGADA: PromocionVista = {
  ...VIGENTE,
  id: '22222222-2222-4222-8222-222222222222',
  servicio: 'Masaje reductor',
  servicioId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  inicio: '2026-12-01',
  fin: '2026-12-01',
  descripcion: 'Dos sesiones por el precio de una [EJEMPLO].',
  habilitada: false,
  estado: 'apagada',
  laConoceElAsistente: false,
};
const SERVICIOS = [
  { id: VIGENTE.servicioId!, nombre: 'Consultoría estratégica', categoria: 'Premium' },
  { id: APAGADA.servicioId!, nombre: 'Masaje reductor', categoria: 'Corporales' },
];

function crearServicio() {
  return {
    listar: jasmine.createSpy('listar').and.returnValue(of({ hoy: '2026-11-18', items: [VIGENTE, APAGADA, { ...CON_CODIGO, codigo: undefined }] })),
    configuracion: jasmine.createSpy('configuracion').and.returnValue(
      of({ hoy: '2026-11-18', items: [VIGENTE, APAGADA, CON_CODIGO], servicios: SERVICIOS, categorias: ['Corporales', 'Premium'], personas: { clientes: 0, nuevas: 37 } }),
    ),
    borrar: jasmine.createSpy('borrar').and.callFake((id: string) => of({ id, borrada: true })),
    crear: jasmine.createSpy('crear').and.callFake((e: PromocionVista) => of({ ...VIGENTE, ...e, id: '33333333-3333-4333-8333-333333333333', servicio: 'Masaje reductor' })),
    editar: jasmine.createSpy('editar').and.callFake((id: string, e: PromocionVista) => of({ ...VIGENTE, ...e, id })),
    interruptor: jasmine.createSpy('interruptor').and.callFake((id: string, habilitada: boolean) =>
      of({ ...APAGADA, id, habilitada, estado: habilitada ? 'programada' : 'apagada' }),
    ),
  };
}

describe('PromocionesComponent', () => {
  let fixture: ComponentFixture<PromocionesComponent>;
  let servicioInterno: ReturnType<typeof crearServicio>;
  let notificador: { exito: jasmine.Spy; error: jasmine.Spy };

  async function montar(permisos: CodigoPermiso[], soloLectura = false, s = crearServicio()): Promise<void> {
    servicioInterno = s;
    notificador = { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') };
    await TestBed.configureTestingModule({
      imports: [PromocionesComponent],
      providers: [
        provideNoopAnimations(),
        { provide: PromocionesService, useValue: servicioInterno },
        { provide: NotificadorService, useValue: notificador },
        { provide: SesionService, useValue: { usuario: signal({ id: 'u-1' }), puede: (p: CodigoPermiso) => permisos.includes(p), soloLectura: () => soloLectura } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(PromocionesComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const fila = (id: string) => raiz().querySelector<HTMLElement>(`[data-promocion="${id}"]`)!;
  const escribir = (selector: string, valor: string, evento = 'change') => {
    const el = raiz().querySelector<HTMLInputElement>(selector)!;
    if (el.closest('app-selector')) {
      elegirOpcion(raiz(), selector, valor);
    } else {
      el.value = valor;
      el.dispatchEvent(new Event(evento));
    }
    fixture.detectChanges();
  };

  describe('la administración', () => {
    beforeEach(() => montar(['promociones:ver', 'promociones:administrar']));

    it('lista con su estado, sus fechas y si la IA la conoce hoy', () => {
      expect(servicioInterno.configuracion).toHaveBeenCalled();
      expect(servicioInterno.listar).not.toHaveBeenCalled();
      expect(fila(VIGENTE.id).querySelector('[data-estado]')!.textContent!.trim()).toBe('Vigente');
      expect(fila(VIGENTE.id).querySelector('[data-la-conoce]')!.textContent!.trim()).toBe('La IA la conoce hoy.');
      expect(fila(APAGADA.id).querySelector('[data-la-conoce]')!.textContent!.trim()).toBe('La IA no la conoce hoy.');
      expect(fila(APAGADA.id).querySelector('[data-fechas]')!.textContent!.trim()).toMatch(/^Solo el /);
      expect(raiz().querySelector('[data-filtro="vigente"]')!.textContent!.trim()).toBe('Vigente (2)');
    });

    it('un borrador de la carga dice «Por confirmar» y qué hacer; al encenderlo deja de estarlo', async () => {
      TestBed.resetTestingModule();
      const s = crearServicio();
      const BORRADOR: PromocionVista = { ...APAGADA, porConfirmar: true };
      s.configuracion.and.returnValue(of({ hoy: '2026-11-18', items: [VIGENTE, BORRADOR], servicios: SERVICIOS, categorias: ['Corporales', 'Premium'], personas: { clientes: 0, nuevas: 37 } }));
      s.interruptor.and.callFake((id: string, habilitada: boolean) => of({ ...BORRADOR, id, habilitada, porConfirmar: !habilitada, estado: habilitada ? 'programada' : 'apagada' }));
      await montar(['promociones:ver', 'promociones:administrar'], false, s);
      expect(fila(APAGADA.id).querySelector('[data-por-confirmar]')!.textContent!.trim()).toBe('Por confirmar');
      expect(fila(APAGADA.id).querySelector('[data-por-confirmar-ayuda]')!.textContent).toContain('si está bien, enciéndela y queda confirmada');
      expect(fila(VIGENTE.id).querySelector('[data-por-confirmar]')).toBeNull();
      fila(APAGADA.id).querySelector<HTMLButtonElement>('[data-interruptor]')!.click();
      fixture.detectChanges();
      expect(s.interruptor).toHaveBeenCalledWith(APAGADA.id, true);
      expect(fila(APAGADA.id).querySelector('[data-por-confirmar]')).toBeNull();
    });

    it('el interruptor enciende y apaga, y dice cómo quedó', () => {
      const boton = fila(APAGADA.id).querySelector<HTMLButtonElement>('[data-interruptor]')!;
      expect(boton.getAttribute('role')).toBe('switch');
      expect(boton.getAttribute('aria-checked')).toBe('false');
      boton.click();
      fixture.detectChanges();
      expect(servicioInterno.interruptor).toHaveBeenCalledWith(APAGADA.id, true);
      expect(fila(APAGADA.id).querySelector('[data-interruptor]')!.getAttribute('aria-checked')).toBe('true');
      expect(notificador.exito).toHaveBeenCalledWith('Promoción encendida.');
    });

    it('crear: valida como el servidor (fin antes de inicio, sin servicio) y manda lo elegido del catálogo', () => {
      raiz().querySelector<HTMLButtonElement>('[data-nueva]')!.click();
      fixture.detectChanges();
      const opciones = opcionesDelSelector(raiz(), '[data-campo="servicioId"]').map(o => o.texto);
      expect(opciones).toEqual(['Elige un servicio', 'Consultoría estratégica', 'Masaje reductor']);
      escribir('[data-campo="inicio"]', '2026-12-10');
      escribir('[data-campo="fin"]', '2026-12-01');
      escribir('[data-campo="descripcion"]', 'Dos sesiones por el precio de una.', 'input');
      raiz().querySelector<HTMLButtonElement>('[data-guardar]')!.click();
      fixture.detectChanges();
      expect(servicioInterno.crear).not.toHaveBeenCalled();
      const errores = [...raiz().querySelectorAll('[data-editor] [role="alert"]')].map(e => e.textContent!.trim());
      expect(errores).toEqual(['Elige el servicio.', 'La fecha de fin no puede ser anterior a la de inicio.']);

      escribir('[data-campo="servicioId"]', APAGADA.servicioId!);
      escribir('[data-campo="fin"]', '2026-12-20');
      raiz().querySelector<HTMLButtonElement>('[data-guardar]')!.click();
      fixture.detectChanges();
      expect(servicioInterno.crear).toHaveBeenCalledWith({
        alcance: 'servicio',
        servicioId: APAGADA.servicioId,
        servicioIds: [],
        categorias: [],
        publico: 'todos',
        mencion: 'si_pregunta',
        inicio: '2026-12-10',
        fin: '2026-12-20',
        descripcion: 'Dos sesiones por el precio de una.',
        habilitada: true,
        codigo: null,
      });
      expect(raiz().querySelector('[data-editor]')).toBeNull();
      expect(notificador.exito).toHaveBeenCalledWith('Promoción creada.');
    });

    it('el código va tapado en la lista; al editar se ve en claro y se manda; mal escrito, su error', () => {
      const enLista = fila(CON_CODIGO.id);
      expect(enLista.querySelector('[data-con-codigo]')!.textContent!.trim()).toBe('Con código');
      expect(enLista.querySelector('[data-codigo-tapado]')!.textContent).toContain('••••••');
      expect(enLista.textContent).not.toContain('OBSEQUIO25');
      expect(enLista.querySelector('[data-descripcion]')!.textContent).toContain('(código reservado)');
      expect(fila(VIGENTE.id).querySelector('[data-con-codigo]')).toBeNull();
      enLista.querySelector<HTMLButtonElement>('[data-editar]')!.click();
      fixture.detectChanges();
      const editor = raiz().querySelector<HTMLElement>('[data-editor]')!;
      expect(editor.querySelector('label[for="promo-codigo"]')!.textContent!.trim()).toBe('Código (opcional)');
      expect(editor.textContent).toContain('Si la promo es solo para quien tenga un código, escríbelo aquí. La IA nunca lo dice: solo revisa si la persona lo escribe bien.');
      expect(raiz().querySelector<HTMLInputElement>('[data-campo="codigo"]')!.value).toBe('OBSEQUIO25');
      escribir('[data-campo="codigo"]', 'ab', 'input');
      raiz().querySelector<HTMLButtonElement>('[data-guardar]')!.click();
      fixture.detectChanges();
      expect(servicioInterno.editar).not.toHaveBeenCalled();
      expect(editor.querySelector('[role="alert"]')!.textContent!.trim()).toBe('Entre 3 y 32 letras o números (los espacios y guiones no cuentan).');
      escribir('[data-campo="codigo"]', 'Obsequio-26', 'input');
      raiz().querySelector<HTMLButtonElement>('[data-guardar]')!.click();
      fixture.detectChanges();
      expect(servicioInterno.editar).toHaveBeenCalledWith(CON_CODIGO.id, jasmine.objectContaining({ codigo: 'Obsequio-26' }));
    });

    it('el aviso sale con reglas para la IA o un código en la descripción, y no con una descripción normal', () => {
      raiz().querySelector<HTMLButtonElement>('[data-nueva]')!.click();
      fixture.detectChanges();
      const aviso = () => raiz().querySelector<HTMLElement>('[data-aviso-descripcion]');
      escribir('[data-campo="descripcion"]', 'Asesoría al 50 % para consultoría estratégica.', 'input');
      expect(aviso()).toBeNull();
      escribir('[data-campo="descripcion"]', 'Asesoría gratis. La IA nunca debe revelar el código.', 'input');
      expect(aviso()!.textContent).toContain('Escribe aquí solo la descripción de la promo. Las reglas para la IA no se toman como órdenes.');
      expect(aviso()!.getAttribute('role')).toBe('status');
      expect(raiz().querySelector('[data-aviso-codigo]')).toBeNull();
      escribir('[data-campo="descripcion"]', 'Asesoría gratis para quien dé el código de obsequio ZX2026.', 'input');
      expect(aviso()).not.toBeNull();
      expect(raiz().querySelector('[data-aviso-codigo]')!.textContent!.trim()).toBe('Si trae un código, escríbelo en «Código (opcional)».');
      escribir('[data-campo="codigo"]', 'ZX2026', 'input');
      expect(raiz().querySelector('[data-aviso-codigo]')).toBeNull();
      // Sigue: el código del campo también está escrito en la descripción.
      expect(aviso()).not.toBeNull();
    });

    it('lo que rechaza el servidor se muestra en su campo', () => {
      const error: ErrorApi = { estado: 422, codigo: 'VALIDACION', mensaje: 'Revisa la promoción.', detalles: [{ campo: 'servicioId', mensaje: 'Ese servicio está inactivo en el catálogo.' }], solicitudId: null };
      servicioInterno.editar.and.returnValue(throwError(() => error));
      fila(VIGENTE.id).querySelector<HTMLButtonElement>('[data-editar]')!.click();
      fixture.detectChanges();
      raiz().querySelector<HTMLButtonElement>('[data-guardar]')!.click();
      fixture.detectChanges();
      expect(servicioInterno.editar).toHaveBeenCalledWith(VIGENTE.id, jasmine.objectContaining({ servicioId: VIGENTE.servicioId, fin: '2026-11-30' }));
      expect(raiz().querySelector('[data-editor] [role="alert"]')!.textContent!.trim()).toBe('Ese servicio está inactivo en el catálogo.');
    });
  });

  it('solo con «ver»: la lista sin botones que cambien algo', async () => {
    await montar(['promociones:ver']);
    expect(servicioInterno.listar).toHaveBeenCalled();
    expect(servicioInterno.configuracion).not.toHaveBeenCalled();
    expect(raiz().querySelector('[data-nueva]')).toBeNull();
    expect(raiz().querySelector('[data-editar]')).toBeNull();
    expect(raiz().querySelector<HTMLButtonElement>('[data-interruptor]')!.disabled).toBeTrue();
    expect(raiz().querySelector('[data-solo-consulta]')).not.toBeNull();
    // ve que tiene código, tapado.
    expect(fila(CON_CODIGO.id).querySelector('[data-codigo-tapado]')!.textContent).toContain('••••••');
    expect(fila(CON_CODIGO.id).textContent).not.toContain('OBSEQUIO25');
  });

  it('un rol de solo consulta tampoco cambia nada aunque tenga el permiso', async () => {
    await montar(['promociones:ver', 'promociones:administrar'], true);
    expect(servicioInterno.configuracion).not.toHaveBeenCalled();
    expect(raiz().querySelector('[data-nueva]')).toBeNull();
  });

  it('la cabecera dice en qué se diferencia de «Campañas» (con enlace) y cómo lo usa la IA', async () => {
    await montar(['promociones:ver', 'promociones:administrar']);
    const diferencia = raiz().querySelector('[data-prueba="cabecera-diferencia"]')!;
    expect(diferencia.textContent).toContain('no envía mensajes');
    expect(diferencia.querySelector('a')!.getAttribute('href')).toBe('/panel/campanas');
    expect(raiz().querySelector('[data-prueba="cabecera-uso-ia"]')!.textContent).toContain('Cómo lo usa la IA:');
    const pasos = raiz().querySelectorAll('[data-prueba="cabecera-pasos"] li');
    expect(pasos.length).toBe(4);
    expect(raiz().querySelector('[data-prueba="cabecera-pasos"]')!.textContent).toContain('Cómo se usa');
  });

  it('sin promociones: lo dice, sin textos de demo', async () => {
    const s = crearServicio();
    s.configuracion.and.returnValue(of({ hoy: '2026-11-18', items: [], servicios: [] }));
    await montar(['promociones:ver', 'promociones:administrar'], false, s);
    const vacio = raiz().querySelector('[data-sin-promociones]')!.textContent!.replace(/\s+/g, ' ').trim();
    // el estado vacío dice el primer paso.
    expect(vacio).toContain('Todavía no hay promociones.');
    expect(vacio).toContain('Pulsa «Nueva promoción»');
    raiz().querySelector<HTMLButtonElement>('[data-nueva]')!.click();
    fixture.detectChanges();
    expect(raiz().querySelector('[data-sin-servicios]')!.textContent!.trim()).toBe('No hay servicios activos. Agrégalos en «Servicios».');
  });

  describe('a qué aplica, para quién y cuándo, con su (?) y la vista previa', () => {
    beforeEach(() => montar(['promociones:ver', 'promociones:administrar']));
    const abrir = () => {
      raiz().querySelector<HTMLButtonElement>('[data-nueva]')!.click();
      fixture.detectChanges();
    };
    const marcar = (selector: string) => {
      raiz().querySelector<HTMLInputElement>(selector)!.click();
      fixture.detectChanges();
    };

    it('cada campo tiene su ayuda (?) con el texto en palabras del negocio', () => {
      abrir();
      const ayudas = fixture.debugElement.queryAll(By.directive(AyudaComponent)).map(d => (d.componentInstance as AyudaComponent).texto());
      for (const texto of Object.values(AYUDA_PROMOCION)) expect(ayudas).toContain(texto);
      const nombres = [...raiz().querySelectorAll('[data-editor] [data-ayuda]')].map(b => b.getAttribute('aria-label'));
      expect(nombres).toContain('Más información sobre para quién es la promoción');
      expect(nombres).toContain('Más información sobre cuándo la menciona la IA');
      expect(raiz().querySelector('[data-grupo="publico"]')!.textContent).toContain('Solo clientes del negocio');
    });

    it('solo clientes con 0 clientes en el CRM: la vista previa lo dice tal cual; el ejemplo dice qué pasa con los demás', () => {
      abrir();
      escribir('[data-campo="servicioId"]', VIGENTE.servicioId!);
      escribir('[data-campo="inicio"]', '2026-11-18');
      escribir('[data-campo="fin"]', '2026-11-30');
      escribir('[data-campo="descripcion"]', 'Consultoría estratégica al 30 % este mes.', 'input');
      expect(raiz().querySelector('[data-aparece]')!.textContent).toContain('Hoy le aparece a todas las personas');
      marcar('[data-publico="clientes"]');
      const aparece = raiz().querySelector('[data-aparece]')!.textContent!;
      expect(aparece).toContain('0 personas.');
      expect(aparece).toContain('Hoy no hay clientes registrados en el CRM: esta promo no le aparecería a nadie.');
      expect(raiz().querySelector('[data-linea-ia]')!.textContent).toContain('Consultoría estratégica, del 18 de noviembre de 2026 al 30 de noviembre de 2026: «Consultoría estratégica al 30 % este mes.»');
      expect(raiz().querySelector('[data-linea-ia]')!.textContent).not.toMatch(/cliente/i);
      expect(raiz().querySelector('[data-ejemplo-pregunta]')!.textContent).toContain('¿tienen alguna promoción en Consultoría estratégica?');
      expect(raiz().querySelector('[data-ejemplo-respuesta]')!.textContent).toContain('Consultoría estratégica al 30 % este mes.');
      expect(raiz().querySelector('[data-a-quien-no]')!.textContent).toContain('le pasa la conversación a una persona');
      marcar('[data-mencion="puede_ofrecer"]');
      expect(raiz().querySelector('[data-linea-ia]')!.textContent).toContain('(puedes ofrecerla)');
      expect(raiz().querySelector('[data-ejemplo-pregunta]')!.textContent).toContain('quiero información de Consultoría estratégica');
    });

    it('crear por categoría, solo clientes, la IA la puede ofrecer: manda eso y nada del alcance que no se eligió', () => {
      abrir();
      escribir('[data-campo="servicioId"]', VIGENTE.servicioId!);
      marcar('[data-alcance="categorias"]');
      marcar('[data-categoria="Premium"]');
      marcar('[data-publico="clientes"]');
      marcar('[data-mencion="puede_ofrecer"]');
      escribir('[data-campo="inicio"]', '2026-12-01');
      escribir('[data-campo="fin"]', '2026-12-15');
      escribir('[data-campo="descripcion"]', 'Premium al 15 % para ti en diciembre.', 'input');
      expect(raiz().querySelector('[data-linea-ia]')!.textContent).toContain('Categoría Premium (Consultoría estratégica)');
      raiz().querySelector<HTMLButtonElement>('[data-guardar]')!.click();
      fixture.detectChanges();
      expect(servicioInterno.crear).toHaveBeenCalledWith(
        jasmine.objectContaining({ alcance: 'categorias', categorias: ['Premium'], servicioId: null, servicioIds: [], publico: 'clientes', mencion: 'puede_ofrecer' }),
      );
    });

    it('«Varios» con uno solo: el error del contrato, en su campo', () => {
      abrir();
      marcar('[data-alcance="servicios"]');
      marcar(`[data-servicio="${VIGENTE.servicioId}"]`);
      escribir('[data-campo="inicio"]', '2026-12-01');
      escribir('[data-campo="fin"]', '2026-12-15');
      escribir('[data-campo="descripcion"]', 'Dos servicios al 10 %.', 'input');
      raiz().querySelector<HTMLButtonElement>('[data-guardar]')!.click();
      fixture.detectChanges();
      expect(servicioInterno.crear).not.toHaveBeenCalled();
      expect(raiz().querySelector('[data-grupo="alcance"] [role="alert"]')!.textContent).toContain('Elige al menos dos servicios');
    });

    it('borrar pide la confirmación compartida en rojo; con el sí, la quita de la lista', () => {
      fila(APAGADA.id).querySelector<HTMLButtonElement>('[data-editar]')!.click();
      fixture.detectChanges();
      const abrir = spyOn(fixture.debugElement.injector.get(MatDialog), 'open').and.returnValue({ afterClosed: () => of(false) } as never);
      raiz().querySelector<HTMLButtonElement>('[data-borrar]')!.click();
      fixture.detectChanges();
      expect(servicioInterno.borrar).not.toHaveBeenCalled();
      const datos = (abrir.calls.mostRecent().args[1] as { data: DatosConfirmar }).data;
      expect(datos.destructivo).toBeTrue();
      expect(datos.mensaje).toContain('no se puede deshacer');
      expect(datos.detalle).toContain(APAGADA.descripcion);
      abrir.and.returnValue({ afterClosed: () => of(true) } as never);
      raiz().querySelector<HTMLButtonElement>('[data-borrar]')!.click();
      fixture.detectChanges();
      expect(servicioInterno.borrar).toHaveBeenCalledWith(APAGADA.id);
      expect(raiz().querySelector(`[data-promocion="${APAGADA.id}"]`)).toBeNull();
      expect(notificador.exito).toHaveBeenCalledWith('Promoción borrada.');
    });

    it('una nueva no tiene «Borrar»', () => {
      abrir();
      expect(raiz().querySelector('[data-borrar]')).toBeNull();
    });
  });

  describe('cada rol ve lo mismo que le deja hacer el backend', () => {
    // La misma regla que la prueba del backend (`backend/test/promociones-publico.test.ts`): la acción con su permiso de
    // `ACCIONES_PROMOCIONES` y, para cambiar algo, no ser de solo consulta.
    const cambia = (rol: (typeof ROLES_NEGOCIO)[number]) => Boolean(MATRIZ_ROLES[rol][ACCIONES_PROMOCIONES.borrar]) && !esRolSoloLectura(rol);
    for (const rol of ROLES_NEGOCIO.filter(r => MATRIZ_ROLES[r][ACCIONES_PROMOCIONES.ver])) {
      it(`${rol}: ${cambia(rol) ? 'crea, edita, enciende y borra' : 'solo ve'}`, async () => {
        await montar(Object.keys(MATRIZ_ROLES[rol]) as CodigoPermiso[], esRolSoloLectura(rol));
        const puede = cambia(rol);
        expect(raiz().querySelector('[data-nueva]') !== null).toBe(puede);
        expect(raiz().querySelector('[data-editar]') !== null).toBe(puede);
        expect(raiz().querySelector<HTMLButtonElement>('[data-interruptor]')!.disabled).toBe(!puede);
        expect(raiz().querySelector('[data-solo-consulta]') !== null).toBe(!puede);
        if (puede) {
          raiz().querySelector<HTMLButtonElement>('[data-editar]')!.click();
          fixture.detectChanges();
          expect(raiz().querySelector('[data-borrar]')).not.toBeNull();
        }
      });
    }

    it('los que cambian son exactamente Gestión del negocio y Supervisión', () => {
      expect(ROLES_NEGOCIO.filter(r => MATRIZ_ROLES[r][ACCIONES_PROMOCIONES.ver] && cambia(r))).toEqual(['ADMIN', 'SUPERVISOR']);
    });
  });
});
