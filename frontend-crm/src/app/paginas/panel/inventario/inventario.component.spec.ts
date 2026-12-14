import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { MatDialog } from '@angular/material/dialog';
import { of, throwError } from 'rxjs';
import type { ArqueoVista, BodegaVista, CodigoPermiso, MovimientoVista, ProductoVista, ResumenInventario } from '@bizzgrowth-crm/contratos';
import type { ErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { routes } from '../../../app.routes';
import { InventarioComponent, PESTANAS_INVENTARIO, alertasDe, cuantas, pluralUnidad, textoRegistrado } from './inventario.component';
import { InventarioService } from './inventario.service';

/**
 * «Inventario»: la pantalla abre en el estado (acciones, lo que requiere atención y existencias) y la configuración va
 * al final; el lector de código de barras (escribe el código y pulsa Enter) encuentra el producto y cada lectura suma
 * su presentación; un código desconocido ofrece crear el producto con ese código; una entrada de producto con lote pide lote
 * y vencimiento antes de enviar; quien no tiene la acción reservada no ve «Ajuste» ni «Aprobar». Datos inventados.
 */

const CONSULTORIA: ProductoVista = {
  id: '00000000-0000-4000-8000-000000000101',
  tipo: 'medicamento',
  nombre: 'Producto de prueba',
  casaComercial: 'Laboratorio Ficticio',
  presentacion: 'Frasco',
  unidad: 'frasco',
  unidadesPorPresentacion: 1,
  codigoBarras: '770000000001',
  registroSanitario: 'INVIMA 0000',
  requiereFrio: true,
  stockMinimo: 10,
  activo: true,
  existencias: 8,
  bajoMinimo: true,
};
const JERINGA: ProductoVista = { ...CONSULTORIA, id: '00000000-0000-4000-8000-000000000102', tipo: 'insumo', nombre: 'Jeringa de prueba', unidad: 'jeringa', unidadesPorPresentacion: 4, codigoBarras: '770000000002', registroSanitario: null, requiereFrio: false, stockMinimo: 0, bajoMinimo: false };
const PRINCIPAL: BodegaVista = { id: '00000000-0000-4000-8000-000000000001', nombre: 'Bodega principal', tipo: 'principal', grupo: 'productos_registrados', activa: true, unidades: 8 };
const INSUMOS: BodegaVista = { id: '00000000-0000-4000-8000-000000000002', nombre: 'Bodega de insumos', tipo: 'principal', grupo: 'insumos', activa: true, unidades: 0 };
const RESUMEN: ResumenInventario = {
  diasAvisoVencimiento: 30,
  bajoMinimo: [{ productoId: CONSULTORIA.id, producto: CONSULTORIA.nombre, unidad: 'frasco', existencias: 8, stockMinimo: 10 }],
  porVencer: [],
};
const ARQUEO: ArqueoVista = {
  id: '00000000-0000-4000-8000-000000000400',
  bodegaId: PRINCIPAL.id,
  bodega: PRINCIPAL.nombre,
  estado: 'abierto',
  creadoPor: 'Persona',
  creadoEn: '2026-11-27T15:00:00.000Z',
  cerradoPor: null,
  cerradoEn: null,
  lineas: [{ productoId: CONSULTORIA.id, producto: CONSULTORIA.nombre, unidad: 'frasco', codigoBarras: CONSULTORIA.codigoBarras, loteId: '00000000-0000-4000-8000-000000000201', lote: 'A1', vence: '2027-03-01', sistema: 8, contado: null, diferencia: null }],
  sinContar: 1,
  conDiferencia: 0,
};

function crearServicio() {
  return {
    resumen: jasmine.createSpy('resumen').and.returnValue(of(RESUMEN)),
    productos: jasmine.createSpy('productos').and.returnValue(of([CONSULTORIA, JERINGA])),
    bodegas: jasmine.createSpy('bodegas').and.returnValue(of([PRINCIPAL, INSUMOS])),
    porCodigo: jasmine.createSpy('porCodigo').and.returnValue(throwError(() => ({ codigo: 'no_encontrado', mensaje: 'No existe', detalles: [], solicitudId: null, estado: 404 }) satisfies ErrorApi)),
    existencias: jasmine.createSpy('existencias').and.returnValue(of([])),
    lotes: jasmine.createSpy('lotes').and.returnValue(of([])),
    registrar: jasmine.createSpy('registrar').and.callFake((e: { cantidad: number }) =>
      of({ id: 'm', tipo: 'entrada', productoId: CONSULTORIA.id, producto: CONSULTORIA.nombre, unidad: 'frasco', lote: 'A1', vence: '2027-03-01', cantidad: e.cantidad, origen: null, destino: PRINCIPAL.nombre } as MovimientoVista),
    ),
    crearProducto: jasmine.createSpy('crearProducto'),
    arqueos: jasmine.createSpy('arqueos').and.returnValue(of([{ ...ARQUEO, lineas: undefined }])),
    arqueo: jasmine.createSpy('arqueo').and.returnValue(of(ARQUEO)),
    descartarArqueo: jasmine.createSpy('descartarArqueo').and.returnValue(of({ ...ARQUEO, estado: 'descartado' })),
    contar: jasmine.createSpy('contar').and.callFake((_id: string, c: { contado: number }) => of({ ...ARQUEO, lineas: [{ ...ARQUEO.lineas[0], contado: c.contado, diferencia: c.contado - 8 }], sinContar: 0 })),
  };
}

describe('InventarioComponent', () => {
  let fixture: ComponentFixture<InventarioComponent>;
  let servicio: ReturnType<typeof crearServicio>;

  let confirma = true;
  let dialogo: { open: jasmine.Spy };

  async function montar(permisos: CodigoPermiso[]): Promise<void> {
    servicio = crearServicio();
    dialogo = { open: jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(confirma) })) };
    await TestBed.configureTestingModule({
      imports: [InventarioComponent],
      providers: [
        provideNoopAnimations(),
        { provide: InventarioService, useValue: servicio },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') } },
        { provide: SesionService, useValue: { usuario: signal({ id: 'u-1' }), puede: (p: CodigoPermiso) => permisos.includes(p), soloLectura: () => false } },
      ],
    })
      .overrideProvider(MatDialog, { useValue: dialogo })
      .compileComponents();
    fixture = TestBed.createComponent(InventarioComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const pestana = (clave: string) => {
    raiz().querySelector<HTMLButtonElement>(`[data-pestana=${clave}]`)!.click();
    fixture.detectChanges();
  };
  const accion = (clave: string) => {
    raiz().querySelector<HTMLButtonElement>(`[data-accion=${clave}]`)!.click();
    fixture.detectChanges();
  };
  const escanear = (selector: string, codigo: string) => {
    const campo = raiz().querySelector<HTMLInputElement>(selector)!;
    campo.value = codigo;
    campo.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
  };

  it('la ruta del panel pide el permiso del módulo', () => {
    const ruta = routes.find(r => r.path === 'panel')?.children?.find(r => r.path === 'inventario');
    expect(ruta?.canActivate?.length).toBe(1);
  });

  it('las pestañas van en el orden de uso: Estado, Arqueo, Historial y la configuración al final', () => {
    expect(PESTANAS_INVENTARIO.map(p => p.clave)).toEqual(['estado', 'arqueo', 'historial', 'configuracion']);
  });

  it('abre en el estado: las cuatro acciones grandes y lo que está bajo el mínimo, con su acción', async () => {
    await montar(['inventario:gestionar']);
    expect(fixture.componentInstance.pestana()).toBe('estado');
    for (const clave of ['entrada', 'salida', 'traslado', 'arqueo']) expect(raiz().querySelector(`[data-accion=${clave}]`)).not.toBeNull();
    expect(raiz().querySelector('[data-accion=arqueo]')!.textContent).toContain('Seguir arqueo', 'hay un arqueo abierto');
    expect(raiz().querySelector('[data-alerta=bajo_minimo]')!.textContent).toContain('Hay 8 frascos; el mínimo es 10.');
    expect(raiz().querySelector('[data-pestana=estado] [data-aviso]')!.textContent.trim()).toBe('1');
    raiz().querySelector<HTMLButtonElement>('[data-atender=bajo_minimo]')!.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.pestana()).toBe('movimiento');
    // El registro de un movimiento vive dentro de «Estado»: esa pestaña sigue encendida.
    expect(raiz().querySelector('[data-pestana=estado]')!.getAttribute('aria-pressed')).toBe('true');
    expect(fixture.componentInstance.mov()).toEqual(jasmine.objectContaining({ tipo: 'entrada', productoId: CONSULTORIA.id }));
  });

  it('las alertas van en orden de urgencia y un vencido se saca con motivo «Vencido»', async () => {
    const r: ResumenInventario = {
      ...RESUMEN,
      porVencer: [
        { productoId: JERINGA.id, producto: JERINGA.nombre, loteId: 'l-2', lote: 'B', vence: '2026-12-20', dias: 20, bodega: INSUMOS.nombre, cantidad: 4, vencido: false },
        { productoId: CONSULTORIA.id, producto: CONSULTORIA.nombre, loteId: 'l-1', lote: 'A', vence: '2026-11-01', dias: -27, bodega: PRINCIPAL.nombre, cantidad: 2, vencido: true },
      ],
    };
    expect(alertasDe(r, d => d).map(a => a.tipo)).toEqual(['vencidos', 'por_vencer', 'bajo_minimo']);
    await montar(['inventario:gestionar']);
    fixture.componentInstance.resumen.set(r);
    fixture.detectChanges();
    raiz().querySelector<HTMLButtonElement>('[data-atender=vencidos]')!.click();
    expect(fixture.componentInstance.mov()).toEqual(jasmine.objectContaining({ tipo: 'salida', productoId: CONSULTORIA.id, bodegaOrigenId: PRINCIPAL.id, loteId: 'l-1', motivo: 'vencido' }));
  });

  it('el lector encuentra el producto y cada lectura suma lo que trae su presentación', async () => {
    await montar(['inventario:gestionar']);
    accion('entrada');
    escanear('[data-escaner]', '770000000002\n');
    escanear('[data-escaner]', '770000000002');
    expect(fixture.componentInstance.mov().productoId).toBe(JERINGA.id);
    expect(fixture.componentInstance.mov().cantidad).toBe(8);
    expect(raiz().querySelector('[data-producto-elegido]')!.textContent).toContain('Jeringa de prueba');
    expect(servicio.porCodigo).not.toHaveBeenCalled();
    expect(fixture.componentInstance.mov().bodegaDestinoId).toBe(INSUMOS.id, 'la única principal que admite insumos');
  });

  it('un código desconocido ofrece crear el producto con ese código', async () => {
    await montar(['inventario:gestionar']);
    accion('entrada');
    escanear('[data-escaner]', '999999');
    expect(servicio.porCodigo).toHaveBeenCalledWith('999999');
    raiz().querySelector<HTMLButtonElement>('[data-crear-desde-codigo]')!.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.pestana()).toBe('configuracion');
    expect(fixture.componentInstance.seccion()).toBe('productos');
    expect(raiz().querySelector<HTMLInputElement>('[data-campo=codigoBarras]')!.value).toBe('999999');
  });

  it('una entrada de producto con lote pide lote y vencimiento; completa, se envía', async () => {
    await montar(['inventario:gestionar']);
    accion('entrada');
    escanear('[data-escaner]', '770000000001');
    fixture.componentInstance.registrar();
    fixture.detectChanges();
    expect(servicio.registrar).not.toHaveBeenCalled();
    expect(fixture.componentInstance.erroresMov().lote).toBeTruthy();
    expect(fixture.componentInstance.erroresMov().vence).toBeTruthy();
    fixture.componentInstance.campoMov({ lote: 'A1', vence: '2099-03-01', bodegaDestinoId: PRINCIPAL.id });
    fixture.componentInstance.registrar();
    expect(servicio.registrar).toHaveBeenCalledWith(jasmine.objectContaining({ tipo: 'entrada', productoId: CONSULTORIA.id, cantidad: 1, lote: 'A1', vence: '2099-03-01', bodegaDestinoId: PRINCIPAL.id }));
  });

  it('sin la acción reservada no hay «Ajuste» ni «Aprobar»; con ella, sí', async () => {
    await montar(['inventario:gestionar']);
    accion('entrada');
    expect(raiz().querySelector('[data-tipo=ajuste]')).toBeNull();
    pestana('estado');
    expect(raiz().querySelector('[data-accion=ajuste]')).toBeNull();
    pestana('arqueo');
    fixture.detectChanges();
    expect(raiz().querySelector('[data-aprobar-arqueo]')).toBeNull();
    expect(raiz().querySelector('[data-sin-aprobar]')).not.toBeNull();
    TestBed.resetTestingModule();
    await montar(['inventario:gestionar', 'inventario:aprobar-ajustes']);
    accion('entrada');
    expect(raiz().querySelector('[data-tipo=ajuste]')).not.toBeNull();
    pestana('arqueo');
    fixture.detectChanges();
    expect(raiz().querySelector<HTMLButtonElement>('[data-aprobar-arqueo]')!.disabled).toBeTrue();
  });

  it('en el arqueo, escanear un producto con un solo lote suma a su conteo', async () => {
    await montar(['inventario:gestionar']);
    pestana('arqueo');
    fixture.detectChanges();
    escanear('[data-escaner-arqueo]', '770000000001');
    expect(servicio.contar).toHaveBeenCalledWith(ARQUEO.id, { loteId: ARQUEO.lineas[0].loteId, contado: 1 });
  });

  it('descartar un arqueo pide confirmación en el diálogo común; sin confirmar, no se descarta', async () => {
    await montar(['inventario:gestionar']);
    pestana('arqueo');
    fixture.detectChanges();
    confirma = false;
    raiz().querySelector<HTMLButtonElement>('[data-descartar-arqueo]')!.click();
    expect(dialogo.open).toHaveBeenCalledTimes(1);
    expect(dialogo.open.calls.mostRecent().args[1].data).toEqual(jasmine.objectContaining({ destructivo: true, textoConfirmar: 'Descartar' }));
    expect(servicio.descartarArqueo).not.toHaveBeenCalled();
    confirma = true;
    raiz().querySelector<HTMLButtonElement>('[data-descartar-arqueo]')!.click();
    expect(servicio.descartarArqueo).toHaveBeenCalledWith(ARQUEO.id);
  });

  it('la unidad va en plural cuando no es una sola; las abreviaturas no cambian', () => {
    expect(cuantas(1, 'jeringa')).toBe('1 jeringa');
    expect(cuantas(0, 'jeringa')).toBe('0 jeringas');
    expect(cuantas(20, 'jeringa')).toBe('20 jeringas');
    expect(cuantas(3, 'unidad')).toBe('3 unidades');
    expect(pluralUnidad('vial')).toBe('viales');
    expect(pluralUnidad('caja x 10')).toBe('cajas x 10');
    expect(pluralUnidad('ml')).toBe('ml');
    expect(pluralUnidad('UI')).toBe('UI');
    expect(pluralUnidad('jabón')).toBe('jabones');
  });

  it('en una salida, si el producto está en una sola bodega y un solo lote, se eligen solos', async () => {
    await montar(['inventario:gestionar']);
    const existencia = { productoId: JERINGA.id, producto: JERINGA.nombre, tipo: 'insumo' as const, unidad: 'jeringa', bodegaId: INSUMOS.id, bodega: INSUMOS.nombre, loteId: 'l-9', lote: 'C', vence: null, estado: 'vigente' as const, cantidad: 17 };
    servicio.existencias.and.returnValue(of([existencia]));
    fixture.componentInstance.abrirMovimiento('salida', { productoId: JERINGA.id });
    fixture.detectChanges();
    expect(fixture.componentInstance.mov()).toEqual(jasmine.objectContaining({ bodegaOrigenId: INSUMOS.id, loteId: 'l-9' }));
    // Con dos lotes, el lote se deja para que la persona lo elija.
    servicio.existencias.and.returnValue(of([existencia, { ...existencia, loteId: 'l-10', lote: 'D' }]));
    fixture.componentInstance.abrirMovimiento('salida', { productoId: JERINGA.id });
    fixture.detectChanges();
    expect(fixture.componentInstance.mov()).toEqual(jasmine.objectContaining({ bodegaOrigenId: INSUMOS.id, loteId: '' }));
  });

  it('una bodega con existencias no deja desactivarse y dice por qué; el tipo dice para qué sirve', async () => {
    await montar(['inventario:gestionar']);
    fixture.componentInstance.irAConfiguracion('bodegas');
    fixture.componentInstance.editarBodega(PRINCIPAL);
    fixture.detectChanges();
    const activa = raiz().querySelector<HTMLInputElement>('[data-campo=activa]')!;
    expect(activa.disabled).toBeTrue();
    expect(raiz().querySelector('[data-aviso-desactivar-bodega]')!.textContent).toContain('Tiene 8 unidades');
    expect(raiz().querySelector('[data-ayuda-tipo-bodega]')!.textContent).toContain('proveedor');
    fixture.componentInstance.editarBodega(INSUMOS);
    fixture.detectChanges();
    expect(raiz().querySelector<HTMLInputElement>('[data-campo=activa]')!.disabled).toBeFalse();
  });

  it('el mensaje al registrar dice qué, cuánto y dónde', () => {
    const base = { producto: 'Consultoría', unidad: 'frasco', cantidad: 2 } as MovimientoVista;
    expect(textoRegistrado({ ...base, tipo: 'traslado', origen: 'Principal', destino: 'Secundaria' })).toBe('Traslado registrado: 2 frascos de Consultoría de Principal a Secundaria.');
    expect(textoRegistrado({ ...base, tipo: 'ajuste', origen: 'Principal', destino: null })).toBe('Ajuste registrado: resta 2 frascos de Consultoría en Principal.');
  });
});
