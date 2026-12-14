import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter, type Route } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { of } from 'rxjs';
import type {
  CatalogoDocumental,
  CodigoPermiso,
  DocumentoVista,
  ResultadoBusquedaDocumental,
  VencimientoVista,
} from '@bizzgrowth-crm/contratos';
import { ESTADOS_DOCUMENTO } from '@bizzgrowth-crm/contratos';
import { routes } from '../../../app.routes';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { elegirOpcion, opcionesDelSelector } from '../../../core/shared/components/selector/selector.testing';
import { CargarDocumentoComponent } from './cargar-documento.component';
import { DocumentosComponent } from './documentos.component';
import { ResponsablesVencimientoComponent } from './responsables-vencimiento.component';

/**
 * «Documentos y vencimientos» (P7; frente E-P7): semáforo y check de los
 * vencimientos, búsqueda, listado, carga y acceso por rol. Las peticiones pasan
 * por el servicio real y `HttpTestingController`: ninguna sale a la red. Los
 * nombres son [EJEMPLO].
 */

const CATALOGO: CatalogoDocumental = {
  categorias: [
    { codigo: 'camara_comercio', nombre: 'Cámara de comercio', negocio: false, sensible: false, exigeVencimiento: true, criticidadDefecto: 'alto' },
    {
      codigo: 'historia_negocio',
      nombre: 'Ficha del cliente (referencia)',
      negocio: true,
      sensible: true,
      exigeVencimiento: false,
      criticidadDefecto: null,
      conservarMotivo: 'La referencia a la ficha del cliente se conserva.',
    },
    { codigo: 'nomina', nombre: 'Nómina', negocio: false, sensible: true, exigeVencimiento: false, criticidadDefecto: null },
  ],
  permitidas: ['camara_comercio', 'historia_negocio'],
  responsables: [
    { id: 'u-1', nombre: 'Responsable [EJEMPLO] uno' },
    { id: 'u-2', nombre: 'Responsable [EJEMPLO] dos' },
  ],
  personas: [],
};

function vencimiento(id: string, extra: Partial<VencimientoVista> = {}): VencimientoVista {
  return {
    id,
    titulo: `Renovación [EJEMPLO] ${id}`,
    categoria: 'camara_comercio',
    categoriaNombre: 'Cámara de comercio',
    documentoId: null,
    fechaLimite: '2027-03-31',
    diasRestantes: 12,
    criticidad: 'alto',
    estado: 'pendiente',
    semaforo: 'rojo',
    sinAtender: false,
    avisosPorConfirmar: 1,
    incidente: false,
    responsables: [
      { usuarioId: 'u-1', nombre: 'Responsable [EJEMPLO] uno' },
      { usuarioId: 'u-2', nombre: 'Responsable [EJEMPLO] dos' },
    ],
    faltanResponsables: false,
    escalamiento: null,
    puedeConfirmar: true,
    ...extra,
  };
}

function documento(id: string, extra: Partial<DocumentoVista> = {}): DocumentoVista {
  return {
    id,
    titulo: `Certificado [EJEMPLO] ${id}`,
    categoria: 'camara_comercio',
    categoriaNombre: 'Cámara de comercio',
    negocio: false,
    sensible: false,
    descripcion: null,
    fechaExpedicion: '2026-03-01',
    fechaVencimiento: '2027-03-31',
    estado: 'vigente',
    origen: 'repositorio_propio',
    referenciaExterna: null,
    archivo: { nombre: 'camara.pdf', tipoMime: 'application/pdf', tamanoBytes: 1200, sha256: 'a'.repeat(64) },
    lecturaTexto: 'leido',
    lecturaTextoDetalle: null,
    personas: [],
    creadoPor: 'Admin [EJEMPLO]',
    creadoEn: '2026-10-27T13:00:00.000Z',
    ...extra,
  };
}

describe('DocumentosComponent (E-P7)', () => {
  let fixture: ComponentFixture<DocumentosComponent>;
  let component: DocumentosComponent;
  let http: HttpTestingController;
  let dialogo: { open: jasmine.Spy };
  let respuestaDialogo: unknown;
  let exito: jasmine.Spy;
  let error: jasmine.Spy;

  async function montar(
    permisos: CodigoPermiso[],
    vencimientos: VencimientoVista[] = [vencimiento('v-1')],
    documentos: DocumentoVista[] = [documento('d-1')],
    catalogo: CatalogoDocumental = CATALOGO,
  ): Promise<void> {
    respuestaDialogo = undefined;
    dialogo = { open: jasmine.createSpy('open').and.callFake(() => ({ afterClosed: () => of(respuestaDialogo) })) };
    exito = jasmine.createSpy('exito');
    error = jasmine.createSpy('error');
    await TestBed.configureTestingModule({
      imports: [DocumentosComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: NotificadorService, useValue: { exito, error, aviso: jasmine.createSpy('aviso') } },
        // `usuario`, `cuentaActiva` y `cuentaId` los lee la caché de datos (va por usuario y cuenta).
        {
          provide: SesionService,
          useValue: {
            puede: (permiso: CodigoPermiso) => permisos.includes(permiso),
            usuario: signal({ id: 'u-1', permisos }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
      ],
    })
      .overrideComponent(DocumentosComponent, { add: { providers: [{ provide: MatDialog, useValue: dialogo }] } })
      .compileComponents();
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(DocumentosComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    http.expectOne(r => r.url.endsWith('/documentos/catalogo')).flush(catalogo);
    http.expectOne(r => r.url.endsWith('/documentos/vencimientos')).flush({ items: vencimientos, hoy: '2026-10-27' });
    http.expectOne(r => r.url.endsWith('/documentos') && r.method === 'GET').flush({ items: documentos, hoy: '2026-10-27' });
    await fixture.whenStable();
    fixture.detectChanges();
  }

  afterEach(() => http.verify());

  function raiz(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function cambiar(selector: string, valor: string): void {
    const caja = raiz().querySelector<HTMLElement>(selector);
    if (!caja) throw new Error(`no está ${selector}`);
    if (caja.closest('app-selector')) {
      elegirOpcion(raiz(), selector, valor);
    } else {
      (caja as HTMLInputElement).value = valor;
      caja.dispatchEvent(new Event('input'));
    }
    fixture.detectChanges();
  }

  describe('vencimientos', () => {
    it('pinta el semáforo con texto, la cuenta regresiva y los avisos sin check', async () => {
      await montar(['documento:leer'], [vencimiento('v-1'), vencimiento('v-2', { semaforo: 'verde', diasRestantes: 90, avisosPorConfirmar: 0 })]);
      const fila = raiz().querySelector('tr[data-vencimiento="v-1"]')!;
      expect(fila.getAttribute('data-semaforo')).toBe('rojo');
      expect(fila.textContent).toContain('Rojo');
      expect(fila.querySelector('[data-cuenta]')?.textContent).toContain('faltan 12 días');
      expect(fila.querySelector('[data-por-confirmar]')?.textContent).toContain('1 aviso');
      expect(raiz().querySelector('tr[data-vencimiento="v-2"]')?.textContent).toContain('Verde');
    });

    it('filtrar por responsable y por categoría vuelve a pedir con esos filtros', async () => {
      await montar(['documento:leer']);
      cambiar('[data-filtro-responsable]', 'u-2');
      const peticion = http.expectOne(r => r.url.endsWith('/documentos/vencimientos'));
      expect(peticion.request.params.get('responsableId')).toBe('u-2');
      expect(peticion.request.params.get('estado')).toBe('abiertos');
      peticion.flush({ items: [], hoy: '2026-10-27' });
      cambiar('[data-filtro-categoria]', 'camara_comercio');
      const otra = http.expectOne(r => r.url.endsWith('/documentos/vencimientos'));
      expect(otra.request.params.get('categoria')).toBe('camara_comercio');
      otra.flush({ items: [], hoy: '2026-10-27' });
    });

    it('sin botón «Actualizar»; si la lectura falla sin nada a la vista, «Reintentar» vuelve a pedir', async () => {
      await montar(['documento:leer']);
      expect(raiz().querySelector('[data-actualizar]')).toBeNull();
      // Un filtro nuevo es una entrada sin datos: su fallo se ve con «Reintentar».
      cambiar('[data-filtro-responsable]', 'u-1');
      http
        .expectOne(r => r.url.endsWith('/documentos/vencimientos'))
        .flush({ codigo: 'error', mensaje: 'Falló el servidor', detalles: [], solicitudId: null }, { status: 500, statusText: 'Error' });
      fixture.detectChanges();
      const bloque = raiz().querySelector<HTMLElement>('[data-bloque="vencimientos"]')!;
      expect(bloque.textContent).toContain('No pudimos leer los vencimientos');
      const reintentar = Array.from(bloque.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.includes('Reintentar'))!;
      reintentar.click();
      const otra = http.expectOne(r => r.url.endsWith('/documentos/vencimientos'));
      expect(otra.request.params.get('responsableId')).toBe('u-1');
      otra.flush({ items: [vencimiento('v-1')], hoy: '2026-10-27' });
    });

    it('«En trámite» confirma sin preguntar; «Resuelto» pregunta y solo confirma si se acepta', async () => {
      await montar(['documento:leer']);
      raiz().querySelector<HTMLButtonElement>('tr[data-vencimiento="v-1"] [data-en-tramite]')!.click();
      const tramite = http.expectOne(r => r.url.endsWith('/documentos/vencimientos/v-1/confirmar'));
      expect(tramite.request.body).toEqual({ estado: 'en_tramite' });
      tramite.flush({});
      http.expectOne(r => r.url.endsWith('/documentos/vencimientos')).flush({ items: [vencimiento('v-1')], hoy: '2026-10-27' });
      expect(exito).toHaveBeenCalled();
      fixture.detectChanges();

      respuestaDialogo = false;
      raiz().querySelector<HTMLButtonElement>('tr[data-vencimiento="v-1"] [data-resuelto]')!.click();
      expect(dialogo.open).toHaveBeenCalledTimes(1);
      http.expectNone(r => r.url.includes('/confirmar'));

      respuestaDialogo = true;
      raiz().querySelector<HTMLButtonElement>('tr[data-vencimiento="v-1"] [data-resuelto]')!.click();
      const resuelto = http.expectOne(r => r.url.endsWith('/documentos/vencimientos/v-1/confirmar'));
      expect(resuelto.request.body).toEqual({ estado: 'resuelto' });
      resuelto.flush({});
      http.expectOne(r => r.url.endsWith('/documentos/vencimientos')).flush({ items: [], hoy: '2026-10-27' });
    });

    it('«Faltan responsables» se arregla aquí: quien confirma abre el panel de responsables; quien no, lee quién los asigna', async () => {
      await montar(['documento:leer'], [vencimiento('v-1', { faltanResponsables: true, responsables: [] })]);
      const aviso = raiz().querySelector<HTMLButtonElement>('tr[data-vencimiento="v-1"] [data-faltan-responsables]')!;
      expect(aviso.tagName).toBe('BUTTON');
      expect(aviso.textContent).not.toContain('mínimo');
      respuestaDialogo = vencimiento('v-1');
      aviso.click();
      expect(dialogo.open.calls.mostRecent().args[0]).toBe(ResponsablesVencimientoComponent);
      expect(dialogo.open.calls.mostRecent().args[1].data.id).toBe('v-1');
      http.expectOne(r => r.url.endsWith('/documentos/vencimientos')).flush({ items: [vencimiento('v-1')], hoy: '2026-10-27' });
      expect(exito).toHaveBeenCalledWith('Responsables guardados.');
      TestBed.resetTestingModule();
      await montar(['documento:leer'], [vencimiento('v-1', { faltanResponsables: true, responsables: [], puedeConfirmar: false })]);
      const texto = raiz().querySelector('tr[data-vencimiento="v-1"] [data-faltan-responsables]')!;
      expect(texto.tagName).toBe('SPAN');
      expect(texto.textContent).toContain('los asigna la dirección');
    });

    it('quien no es responsable no ve el check; alarmas y acceso por rol no están aquí (son «Configuración documental»)', async () => {
      await montar(['documento:leer'], [vencimiento('v-1', { puedeConfirmar: false })]);
      expect(raiz().querySelector('[data-en-tramite]')).toBeNull();
      expect(raiz().querySelector('[data-correr-alarmas]')).toBeNull();
      expect(raiz().querySelector('[data-bloque="matriz"]')).toBeNull();
      http.expectNone(r => r.url.includes('/documentos/matriz') || r.url.includes('/alarmas/ejecutar'));
    });
  });

  describe('todos los documentos', () => {
    it('un documento que además está en «Vencimientos» lleva una marca que lleva a su fila de arriba; los demás no', async () => {
      await montar(
        ['documento:leer'],
        [vencimiento('v-1', { documentoId: 'd-1' })],
        [documento('d-1', { estado: 'por_vencer' }), documento('d-2')],
      );
      const lista = raiz().querySelector<HTMLElement>('[data-bloque="documentos"]')!;
      expect(lista.querySelector('h2')?.textContent).toContain('Todos los documentos');
      // El archivo completo: los dos documentos, sin filtro de vigencia.
      expect(lista.querySelectorAll('tr[data-documento]').length).toBe(2);
      const marca = lista.querySelector<HTMLButtonElement>('tr[data-documento="d-1"] [data-en-vencimientos]');
      expect(marca?.textContent).toContain('Ver en Vencimientos');
      expect(lista.querySelector('tr[data-documento="d-2"] [data-en-vencimientos]')).toBeNull();

      marca!.click();
      fixture.detectChanges();
      const fila = raiz().querySelector<HTMLElement>('tr[data-vencimiento="v-1"]')!;
      expect(fila.classList).toContain('fila--resaltada');
      expect(document.activeElement).toBe(fila);
    });
  });

  describe('búsqueda', () => {
    it('busca en lenguaje natural, lista el top-5 y descarga con la sesión', async () => {
      await montar(['documento:leer']);
      cambiar('[data-consulta]', 'búsqueme la cámara de comercio');
      raiz().querySelector<HTMLButtonElement>('[data-buscar]')!.click();
      const busqueda = http.expectOne(r => r.url.endsWith('/documentos/buscar'));
      expect(busqueda.request.params.get('q')).toBe('búsqueme la cámara de comercio');
      const resultado: ResultadoBusquedaDocumental = {
        consulta: 'búsqueme la cámara de comercio',
        terminos: 'camara comercio',
        modo: 'natural',
        items: [{ ...documento('d-9'), puntaje: 2.1 }],
        sugerencias: [],
        hoy: '2026-10-27',
      };
      busqueda.flush(resultado);
      fixture.detectChanges();
      const item = raiz().querySelector('[data-resultado="d-9"]');
      expect(item?.textContent).toContain('Certificado [EJEMPLO] d-9');
      spyOn(URL, 'createObjectURL').and.returnValue('blob:x');
      item!.querySelector<HTMLButtonElement>('[data-descargar]')!.click();
      const descarga = http.expectOne(r => r.url.endsWith('/documentos/d-9/archivo'));
      expect(descarga.request.responseType).toBe('blob');
      descarga.flush(new Blob(['%PDF-']));
    });

    it('sin resultados lo dice y sugiere categorías', async () => {
      await montar(['documento:leer']);
      cambiar('[data-consulta]', 'xilófono');
      component.buscar();
      http.expectOne(r => r.url.endsWith('/documentos/buscar')).flush({
        consulta: 'xilófono', terminos: 'xilofono', modo: 'natural', items: [], sugerencias: ['Cámara de comercio'], hoy: '2026-10-27',
      });
      fixture.detectChanges();
      expect(raiz().querySelector('[data-sin-resultados]')?.textContent).toContain('Prueba con: Cámara de comercio');
    });
  });

  describe('carga', () => {
    it('editar y borrar: editar con el permiso de cargar; borrar solo con la configuración, con un overlay que dice qué se pierde', async () => {
      await montar(['documento:leer']);
      expect(raiz().querySelector('tr[data-documento="d-1"] [data-editar]')).not.toBeNull();
      expect(raiz().querySelector('tr[data-documento="d-1"] [data-borrar]')).withContext('sin la configuración no borra').toBeNull();
      TestBed.resetTestingModule();
      await montar(['documento:leer', 'documento:administrar']);
      raiz().querySelector<HTMLButtonElement>('tr[data-documento="d-1"] [data-borrar]')!.click();
      const datos = dialogo.open.calls.mostRecent().args[1].data;
      expect(datos.destructivo).toBeTrue();
      expect(datos.textoConfirmar).toBe('Borrar');
      expect(datos.avisos.join(' ')).toContain('Se conserva en Auditoría');
      // Cancelar no borra nada.
      http.expectNone(r => r.method === 'DELETE');
    });

    it('una categoría que se conserva por ley se anula: el overlay lo explica y el anulado no se edita ni se borra', async () => {
      const deSalud = documento('d-9', { categoria: 'historia_negocio', categoriaNombre: 'Ficha del cliente (referencia)', negocio: true, archivo: null, referenciaExterna: 'MK-1' });
      const anulado = documento('d-8', { anulado: { en: '2026-10-20T15:00:00.000Z', por: 'Gerencia [EJEMPLO]', motivo: null } });
      await montar(['documento:leer', 'documento:administrar'], [vencimiento('v-1')], [deSalud, anulado]);
      respuestaDialogo = true;
      raiz().querySelector<HTMLButtonElement>('tr[data-documento="d-9"] [data-borrar]')!.click();
      const datos = dialogo.open.calls.mostRecent().args[1].data;
      expect(datos.textoConfirmar).toBe('Anular');
      expect(datos.mensaje).toContain('se conserva');
      http.expectOne(r => r.method === 'DELETE' && r.url.endsWith('/documentos/d-9')).flush({ resultado: 'anulado', motivo: 'La referencia a la ficha del cliente se conserva.' });
      expect(exito).toHaveBeenCalledWith('Documento anulado.');
      // La lista se vuelve a pedir.
      http.match(r => r.method === 'GET').forEach(r => r.flush(r.request.url.endsWith('/documentos') ? { items: [deSalud, anulado], hoy: '2026-10-27' } : { items: [], hoy: '2026-10-27' }));
      const fila = raiz().querySelector('tr[data-documento="d-8"]')!;
      expect(fila.querySelector('[data-anulado]')).not.toBeNull();
      expect(fila.querySelector('[data-editar]')).toBeNull();
      expect(fila.querySelector('[data-borrar]')).toBeNull();
    });

    it('«Cargar documento» abre el formulario en un panel encima (no al final de la página); al cargar, la lista se pide otra vez', async () => {
      await montar(['documento:leer']);
      expect(raiz().querySelector('[data-bloque="cargar"]')).toBeNull();
      respuestaDialogo = documento('d-2');
      raiz().querySelector<HTMLButtonElement>('[data-abrir-carga]')!.click();
      expect(dialogo.open.calls.mostRecent().args[0]).toBe(CargarDocumentoComponent);
      http.match(r => r.method === 'GET').forEach(r => r.flush({ items: [], hoy: '2026-10-27' }));
      expect(exito).toHaveBeenCalledWith('Documento cargado: Certificado [EJEMPLO] d-2.');
    });

    it('sin categorías para su rol: no ofrece cargar ni buscar y dice quién las asigna; quien configura tiene el atajo', async () => {
      await montar(['documento:leer'], [], [], { ...CATALOGO, permitidas: [] });
      expect(raiz().querySelector('[data-abrir-carga]')).toBeNull();
      expect(raiz().querySelector('[data-bloque="buscar"]')).toBeNull();
      expect(raiz().querySelector('[data-bloque="documentos"]')).toBeNull();
      expect(raiz().querySelector('[data-sin-categorias]')?.textContent).toContain('Quien administra Documentos');
      expect(raiz().querySelector('[data-ir-configuracion]')).toBeNull();
      TestBed.resetTestingModule();
      await montar(['documento:leer', 'documento:administrar'], [], [], { ...CATALOGO, permitidas: [] });
      expect(raiz().querySelector('[data-ir-configuracion]')).not.toBeNull();
    });

    it('las opciones de vigencia salen del contrato, no del código; la etiqueta de «incompleto» cabe en su columna', async () => {
      await montar(['documento:leer'], [vencimiento('v-1')], [documento('d-1', { estado: 'incompleto', fechaVencimiento: null })]);
      const vigencias = opcionesDelSelector(raiz(), '[data-filtro-vigencia]').map(o => o.valor);
      expect(vigencias).toEqual(['', ...ESTADOS_DOCUMENTO]);
      expect(raiz().querySelector('tr[data-documento="d-1"] .celda-vigencia')?.textContent?.trim()).toBe('Falta la fecha');
    });

    it('bajo el título dice si el texto se está leyendo, si el PDF no tiene texto legible o si no se pudo leer', async () => {
      await montar(['documento:leer'], [], [
        documento('d-1'),
        documento('d-2', { lecturaTexto: 'sin_texto', lecturaTextoDetalle: 'Sin texto legible (escaneado o imagen): solo se busca por sus datos.' }),
        documento('d-3', { lecturaTexto: 'pendiente' }),
        documento('d-4', { lecturaTexto: 'error', lecturaTextoDetalle: 'El PDF tiene clave: no se puede leer su texto.' }),
        documento('d-5', { lecturaTexto: null }),
      ]);
      const aviso = (id: string) => raiz().querySelector(`tr[data-documento="${id}"] [data-lectura-texto]`)?.textContent?.trim() ?? null;
      expect(aviso('d-1')).toBeNull();
      expect(aviso('d-2')).toBe('Sin texto legible (escaneado): solo se busca por sus datos.');
      expect(aviso('d-3')).toBe('Leyendo el texto del archivo…');
      expect(aviso('d-4')).toBe('El PDF tiene clave: no se puede leer su texto.');
      expect(aviso('d-5')).toBe('Su texto aún no se ha leído.');
    });
  });
});

describe('ruta «Documentos y vencimientos» (E-P7)', () => {
  it('lleva su guarda de permiso', () => {
    const buscar = (lista: Route[]): Route | undefined =>
      lista.reduce<Route | undefined>((hallada, r) => hallada ?? (r.path === 'documentos' ? r : buscar(r.children ?? [])), undefined);
    expect(buscar(routes)?.canActivate?.length).toBe(1);
  });
});
