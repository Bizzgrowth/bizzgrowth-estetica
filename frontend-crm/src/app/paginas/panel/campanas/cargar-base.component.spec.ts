import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import type { DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import type { CargaBaseVista, OpcionesCargaBase, ResumenCargaBase } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { CargaBaseService } from './carga-base.service';
import { CargarBaseComponent } from './cargar-base.component';

/**
 * «Cargar base a Chatwoot». La pantalla dice para qué sirve (también la nota de una campaña enviada por
 * fuera del CRM), revisa la lista contra la línea elegida, avisa cuántos chats llegarán a las asesoras con «Abiertas»,
 * pide confirmar y manda lo elegido. Poner en marcha es de `campana:enviar`.
 */

const OPCIONES: OpcionesCargaBase = {
  configurada: true,
  motivo: null,
  lineas: [
    { bandeja: '6', nombre: 'Línea 304', porDefecto: true, equipo: '3' },
    { bandeja: '4', nombre: 'Línea 300', porDefecto: false, equipo: null },
  ],
  maximoFilas: 10_000,
  maximoTextoCampana: 2_000,
  porMinuto: 60,
  conFotoChatwoot: true,
};

const RESUMEN: ResumenCargaBase = {
  lista: {
    filas: 5,
    conEncabezado: true,
    separador: ';',
    validas: 4,
    invalidas: { total: 1, porMotivo: [{ motivo: 'no_es_celular_colombiano', texto: 'No es un celular', total: 1 }], lineas: [6] },
    duplicadas: { total: 0, lineas: [] },
    existentes: { total: 1, clientes: 0, leads: 1 },
    nuevos: 3,
    creados: 0,
    sinNombre: 0,
    guardado: false,
  },
  chatwoot: { conDato: true, conChatAbierto: 1, conAsesora: 1, soloResueltos: 0, sinChat: 3 },
  chatsNuevos: 3,
  etiquetas: ['vip'],
  etiquetasInvalidas: 0,
  conNota: 0,
  bandeja: '6',
};

const CARGA: CargaBaseVista = {
  id: 'c-1',
  nombre: 'Gran Venta',
  etiqueta: 'base-gran-venta',
  bandeja: '6',
  modo: 'abiertas',
  campana: { nombre: 'Gran Venta', fecha: '2026-11-18', texto: 'Hola' },
  estado: 'en_curso',
  espera: null,
  cifras: { total: 4, pendientes: 4, hechas: 0, fallidas: 0, contactosCreados: 0, chatsCreados: 0, chatsExistentes: 0, notas: 0, notasRepetidas: 0, leadsCreados: 3 },
  ritmo: null,
  creadaPor: null,
  creadaEn: '2026-11-19T15:00:00.000Z',
  terminadaEn: null,
};

describe('CargarBaseComponent · cargar la base del negocio a Chatwoot', () => {
  let fixture: ComponentFixture<CargarBaseComponent>;
  let revisar: jasmine.Spy;
  let iniciar: jasmine.Spy;
  let accion: jasmine.Spy;

  async function montar(permisos: string[] = ['campana:leer', 'campana:administrar']) {
    revisar = jasmine.createSpy('revisar').and.returnValue(of(RESUMEN));
    iniciar = jasmine.createSpy('iniciar').and.returnValue(of(CARGA));
    accion = jasmine.createSpy('accion').and.returnValue(of(CARGA));
    const servicio = { opciones: () => of(OPCIONES), listar: () => of({ items: [] }), revisar, iniciar, accion };
    await TestBed.configureTestingModule({
      imports: [CargarBaseComponent],
      providers: [
        provideNoopAnimations(),
        { provide: CargaBaseService, useValue: servicio },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['error']) },
        { provide: SesionService, useValue: { puede: (p: string) => permisos.includes(p) } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CargarBaseComponent);
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const texto = (selector: string) => raiz().querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const subir = async () => {
    const archivo = new File(['telefono;nombre;etiqueta\n3041112233;Ana;VIP\n'], 'Gran Venta.csv', { type: 'text/csv' });
    await fixture.componentInstance.revisarArchivo(archivo);
    fixture.detectChanges();
  };

  afterEach(() => fixture?.destroy());

  it('dice para qué sirve, también para una campaña enviada por fuera del CRM, y viene con la línea de campañas', async () => {
    await montar();
    expect(texto('[data-prueba="nota-externa"]')).toContain('¿Enviaste una campaña por fuera del CRM? Sube la misma lista y el texto: le dejamos la nota en cada conversación');
    expect(fixture.componentInstance.bandeja).toBe('6');
    expect(fixture.componentInstance.modo).toBe('cerradas');
  });

  it('revisa la lista con la línea elegida y enseña válidos, no válidos, con chat y nuevos', async () => {
    await montar();
    await subir();
    expect(revisar).toHaveBeenCalledOnceWith('telefono;nombre;etiqueta\n3041112233;Ana;VIP\n', '6');
    expect(texto('[data-prueba="validas"]')).toBe('4');
    expect(texto('[data-prueba="invalidas"]')).toBe('1');
    expect(texto('[data-prueba="con-chat"]')).toBe('1');
    expect(texto('[data-prueba="chats-nuevos"]')).toBe('3');
    expect(fixture.componentInstance.nombre).toBe('Gran Venta', 'el nombre del archivo, si no se escribió otro');
    expect(raiz().querySelector('[data-prueba="aviso-asesoras"]')).toBeNull();
  });

  it('con «Abiertas» avisa cuántos chats llegarán a las asesoras; confirma y manda lo elegido', async () => {
    await montar();
    await subir();
    fixture.componentInstance.modo = 'abiertas';
    fixture.componentInstance.textoCampana = '  Gran Venta: 50 % en consultoría  ';
    fixture.componentInstance.fechaCampana = '2026-11-18';
    fixture.detectChanges();
    expect(texto('[data-prueba="aviso-asesoras"]')).toContain('3 conversaciones nuevas quedarán abiertas y llegarán a las asesoras de la línea «Línea 304»');
    raiz().querySelector<HTMLButtonElement>('[data-prueba="revisar-confirmar"]')!.click();
    fixture.detectChanges();
    expect(texto('[data-prueba="confirmacion"]')).toContain('No se le envía nada a nadie por WhatsApp');
    raiz().querySelector<HTMLButtonElement>('[data-prueba="confirmar"]')!.click();
    expect(iniciar).toHaveBeenCalledOnceWith({
      nombre: 'Gran Venta',
      contenido: 'telefono;nombre;etiqueta\n3041112233;Ana;VIP\n',
      bandeja: '6',
      modo: 'abiertas',
      campana: { texto: 'Gran Venta: 50 % en consultoría', fecha: '2026-11-18' },
    });
    fixture.detectChanges();
    expect(texto('[data-prueba="estado"]')).toBe('En marcha');
  });

  it('sin campana:administrar (asesor comercial) no ve el formulario: solo las cargas y quién puede cargar', async () => {
    await montar(['campana:leer']);
    expect(raiz().querySelector('[data-prueba="archivo-base"]')).toBeNull();
    expect(raiz().querySelector('[data-prueba="revisar-confirmar"]')).toBeNull();
    expect(texto('[data-prueba="solo-quien-administra"]')).toContain('Gestión del negocio o Supervisión');
    expect(raiz().querySelector('[data-prueba="pausar"]')).toBeNull();
  });

  it('«¿Cómo funciona?» plegado: no se envía nada por WhatsApp y la IA o las asesoras siguen', async () => {
    await montar();
    const ayuda = raiz().querySelector<HTMLDetailsElement>('[data-prueba="como-funciona"]');
    expect(ayuda?.open).toBeFalse();
    expect(ayuda?.textContent).toContain('No se le envía nada a nadie por WhatsApp');
    expect(ayuda?.textContent).toContain('la IA o las asesoras');
  });

  it('«Cancelar lo que falta» pide la confirmación compartida en rojo; «Pausar» va directo', async () => {
    await montar();
    const abrir = spyOn(fixture.debugElement.injector.get(MatDialog), 'open').and.returnValue({ afterClosed: () => of(false) } as never);
    fixture.componentInstance.accion(CARGA, 'pausar');
    expect(abrir).not.toHaveBeenCalled();
    expect(accion).toHaveBeenCalledOnceWith(CARGA.id, 'pausar');

    fixture.componentInstance.accion(CARGA, 'cancelar');
    const datos = (abrir.calls.mostRecent().args[1] as { data: DatosConfirmar }).data;
    expect(datos.destructivo).toBeTrue();
    expect(datos.mensaje).toContain('se quedan');
    expect(accion).toHaveBeenCalledTimes(1);

    abrir.and.returnValue({ afterClosed: () => of(true) } as never);
    fixture.componentInstance.accion(CARGA, 'cancelar');
    expect(accion).toHaveBeenCalledWith(CARGA.id, 'cancelar');
  });
});
