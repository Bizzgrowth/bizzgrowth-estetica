import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { Subject, of } from 'rxjs';
import type { CodigoPermiso, ClienteVista, ResumenConversacionesVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { ClientesComponent, filtrarClientes } from './clientes.component';
import { elegirOpcion, opcionesDelSelector, valorDelSelector } from '../../../core/shared/components/selector/selector.testing';

/**
 * Filtros de Clientes (rediseño). Lo que se comprueba:
 * - solo aparecen los filtros que tienen algo que separar en la lista;
 * - estado, canal de origen, documento y etapa en WhatsApp acotan la tabla y
 *   el conteo dice «X de Y»;
 * - sin coincidencias hay un estado vacío propio con «Quitar filtros», que
 *   devuelve la lista entera;
 * - si la API dice que hay más clientes, el pie invita a buscar.
 */

function cliente(n: number, cambios: Partial<ClienteVista> = {}): ClienteVista {
  return {
    id: `p-${n}`,
    nombres: `Cliente ${n}`,
    primerApellido: 'Ejemplo',
    segundoApellido: null,
    tipoDocumento: 'CC',
    documento: `10000000${n}`,
    telefono: `+57300000000${n}`,
    email: null,
    fechaNacimiento: null,
    sexoGenero: null,
    direccion: null,
    canalOrigen: 'whatsapp',
    notasComerciales: null,
    modoComunicacion: 'formal',
    estado: 'activo',
    profesionalPreferidoId: null,
    ...cambios,
  };
}

function conversacion(etapa: ResumenConversacionesVista['etapa']): ResumenConversacionesVista {
  return {
    conversaciones: 1,
    abiertas: 1,
    ultimaActividad: null,
    etapa,
    tratamiento: null,
    responde: 'agente',
    asesoras: [],
    etiquetas: [],
  };
}

/** Cinco clientes con de todo: dos estados, dos canales, uno sin documento y dos con conversación. */
function variados(): ClienteVista[] {
  return [
    cliente(1),
    cliente(2, { estado: 'inactivo' }),
    cliente(3, { canalOrigen: 'instagram' }),
    cliente(4, { documento: null, tipoDocumento: null }),
    cliente(5, { estado: 'inactivo', canalOrigen: 'instagram' }),
  ];
}

const CONVERSACIONES_VARIADAS = [
  { id: 'p-1', conversacion: conversacion('agendar') },
  { id: 'p-3', conversacion: conversacion('informacion') },
];

describe('ClientesComponent · filtros', () => {
  let fixture: ComponentFixture<ClientesComponent>;

  async function montar(
    items: ClienteVista[],
    opciones: { conversaciones?: { id: string; conversacion: ResumenConversacionesVista }[]; siguienteCursor?: string | null; permisos?: CodigoPermiso[] } = {},
  ): Promise<void> {
    const permisos: CodigoPermiso[] = opciones.permisos ?? ['cliente:leer', 'cliente:eliminar'];
    const sincronizacion = { configurado: true, disponible: true, ultimaSincronizacion: null, version: 1, conversaciones: 0, bandejas: [], error: null, cuentaChatwoot: null };
    await TestBed.configureTestingModule({
      imports: [ClientesComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        {
          provide: ClientesService,
          useValue: {
            listar: jasmine.createSpy('listar').and.returnValue(of({ items, siguienteCursor: opciones.siguienteCursor ?? null })),
            eliminar: jasmine.createSpy('eliminar'),
          },
        },
        {
          provide: WhatsappService,
          useValue: {
            resumenesClientes: () => of({ items: opciones.conversaciones ?? [], sincronizacion }),
            cambios: () => new Subject<number>().asObservable(),
          },
        },
        // `usuario`, `cuentaActiva` y `cuentaId` los lee la caché de datos (va por usuario y cuenta).
        {
          provide: SesionService,
          useValue: {
            puede: (p: CodigoPermiso) => permisos.includes(p),
            usuario: signal({ id: 'u-1', permisos }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error') } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(ClientesComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const filas = () => Array.from(raiz().querySelectorAll<HTMLElement>('[data-fila-cliente]'));
  const nombres = () => filas().map(f => f.querySelector('th')?.textContent?.trim() ?? '');
  const conteo = () => raiz().querySelector('[data-conteo]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  /** Elige una opción de un selector como lo haría la persona (abre la lista y hace clic). */
  function elegir(selector: string, valor: string): void {
    expect(raiz().querySelector(selector)).withContext(`falta el filtro ${selector}`).not.toBeNull();
    elegirOpcion(raiz(), selector, valor);
    fixture.detectChanges();
  }

  it('muestra solo los filtros que tienen algo que separar en la lista', async () => {
    await montar(variados(), { conversaciones: CONVERSACIONES_VARIADAS });
    expect(raiz().querySelector('[data-buscar]')).not.toBeNull();
    expect(raiz().querySelector('[data-filtro-estado]')).not.toBeNull();
    expect(raiz().querySelector('[data-filtro-canal]')).not.toBeNull();
    expect(raiz().querySelector('[data-filtro-documento]')).not.toBeNull();
    expect(raiz().querySelector('[data-filtro-etapa]')).not.toBeNull();
    // Las opciones salen de la lista: solo los dos canales que hay, más «Todos».
    const canales = opcionesDelSelector(raiz(), '[data-filtro-canal]').map(o => o.valor);
    expect(canales).toEqual(['', 'whatsapp', 'instagram']);
  });

  it('con una lista pareja no enseña selectores vacíos, solo el buscador', async () => {
    await montar([cliente(1), cliente(2)]);
    expect(raiz().querySelector('[data-buscar]')).not.toBeNull();
    expect(raiz().querySelector('[data-filtro-estado]')).toBeNull();
    expect(raiz().querySelector('[data-filtro-canal]')).toBeNull();
    expect(raiz().querySelector('[data-filtro-documento]')).toBeNull();
    expect(raiz().querySelector('[data-filtro-etapa]')).toBeNull();
    expect(raiz().querySelector('[data-quitar-filtros]')).toBeNull();
  });

  it('el estado acota la tabla y el conteo dice cuántos de cuántos', async () => {
    await montar(variados());
    expect(filas().length).toBe(5);
    elegir('[data-filtro-estado]', 'inactivo');
    expect(nombres()).toEqual(['Cliente 2 Ejemplo', 'Cliente 5 Ejemplo']);
    expect(conteo()).toBe('2 de 5 clientes');
    expect(raiz().querySelector('[data-quitar-filtros]')).not.toBeNull();
  });

  it('canal de origen y documento se combinan; sin documento se dice en la celda', async () => {
    await montar(variados());
    elegir('[data-filtro-documento]', 'sin');
    expect(nombres()).toEqual(['Cliente 4 Ejemplo']);
    expect(filas()[0].textContent).toContain('Sin documento');
    elegir('[data-filtro-documento]', 'con');
    elegir('[data-filtro-canal]', 'instagram');
    expect(nombres()).toEqual(['Cliente 3 Ejemplo', 'Cliente 5 Ejemplo']);
  });

  it('la etapa en WhatsApp filtra por la conversación de cada cliente', async () => {
    await montar(variados(), { conversaciones: CONVERSACIONES_VARIADAS });
    const etapas = opcionesDelSelector(raiz(), '[data-filtro-etapa]').map(o => o.valor);
    expect(etapas).withContext('en el orden del embudo y solo las que hay').toEqual(['', 'informacion', 'agendar']);
    elegir('[data-filtro-etapa]', 'agendar');
    expect(nombres()).toEqual(['Cliente 1 Ejemplo']);
  });

  it('sin coincidencias enseña su propio vacío y «Quitar filtros» devuelve la lista entera', async () => {
    await montar(variados());
    elegir('[data-filtro-estado]', 'inactivo');
    elegir('[data-filtro-documento]', 'sin');
    expect(filas().length).toBe(0);
    expect(raiz().querySelector('[data-sin-coincidencias]')).not.toBeNull();

    (raiz().querySelector('[data-quitar-filtros]') as HTMLButtonElement).click();
    fixture.detectChanges();
    // ngModel escribe el valor en el selector un instante después.
    await fixture.whenStable();
    fixture.detectChanges();
    expect(filas().length).toBe(5);
    expect(raiz().querySelector('[data-quitar-filtros]')).toBeNull();
    expect(valorDelSelector(raiz(), '[data-filtro-estado]')).toBe('');
  });

  // QA #25: la lista se pagina en el servidor de 25 en 25, por cursor.
  it('si la API tiene más clientes, «Siguiente» pide la página 2 con su cursor y «Anterior» vuelve sin él', async () => {
    await montar(variados(), { siguienteCursor: 'c-1' });
    const listar = TestBed.inject(ClientesService).listar as jasmine.Spy;
    expect(listar).toHaveBeenCalledWith(undefined, 25, undefined);
    expect(raiz().querySelector('[data-hay-mas] [data-paginacion]')?.textContent).toContain('Página 1');
    raiz().querySelector<HTMLButtonElement>('[data-pagina-siguiente]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(listar).toHaveBeenCalledWith(undefined, 25, 'c-1');
    expect(raiz().querySelector('[data-paginacion]')?.textContent).toContain('Página 2');
    raiz().querySelector<HTMLButtonElement>('[data-pagina-anterior]')!.click();
    fixture.detectChanges();
    expect(raiz().querySelector('[data-paginacion]')?.textContent).toContain('Página 1');
  });

  it('«Cargar clientes» solo con el nivel de administración de Clientes', async () => {
    await montar(variados());
    expect(raiz().querySelector('[data-accion="cargar-clientes"]')?.textContent).toContain('Cargar clientes');
    TestBed.resetTestingModule();
    await montar(variados(), { permisos: ['cliente:leer'] });
    expect(raiz().querySelector('[data-accion="cargar-clientes"]')).toBeNull();
  });

  it('sin más clientes no hay aviso en el pie', async () => {
    await montar(variados());
    expect(raiz().querySelector('[data-hay-mas]')).toBeNull();
  });
});

describe('filtrarClientes', () => {
  const lista = variados();
  const conversaciones = new Map(CONVERSACIONES_VARIADAS.map(c => [c.id, c.conversacion]));
  const de = (id: string) => conversaciones.get(id);
  const ids = (r: ClienteVista[]) => r.map(p => p.id);

  it('sin filtros devuelve todo, en el mismo orden', () => {
    expect(ids(filtrarClientes(lista, { estado: '', canal: '', documento: '', etapa: '' }, de))).toEqual(['p-1', 'p-2', 'p-3', 'p-4', 'p-5']);
  });

  it('un cliente sin conversación no coincide con ninguna etapa', () => {
    expect(ids(filtrarClientes(lista, { estado: '', canal: '', documento: '', etapa: 'informacion' }, de))).toEqual(['p-3']);
  });

  it('combina estado, canal y documento', () => {
    expect(ids(filtrarClientes(lista, { estado: 'inactivo', canal: 'instagram', documento: 'con', etapa: '' }, de))).toEqual(['p-5']);
  });
});
