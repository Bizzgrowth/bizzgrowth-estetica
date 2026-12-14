import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import {
  type CodigoPermiso,
  type CorreccionIaVista,
  type InformeCorreccionesIa,
  type ListaCorreccionesIa,
  type MarcaRespuestaIaVista,
  type PaginaRespuestasIa,
  type RespuestaIaVista,
} from '@bizzgrowth-crm/contratos';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { CorreccionesIaComponent } from './correcciones-ia.component';
import { horaNegocio } from './hora-negocio';
import { duracion, nombreMes } from './informe-ia.component';
import { elegirOpcion, opcionesDelSelector } from '../../../core/shared/components/selector/selector.testing';
import { RespuestasIaComponent } from './respuestas-ia.component';
import { RespuestasIaService } from './respuestas-ia.service';

/**
 * «Respuestas de la IA»: lista agrupada por conversación con la
 * pregunta y la respuesta, filtros, marcar solo con `ia:gestionar`, y
 * la cola de correcciones con «Dar por atendida» solo con
 * `ia:gestionar` (el único permiso del módulo). Textos de ejemplo, sin personas reales.
 */

/** El único permiso del módulo «Inteligencia artificial» (migración 074). */
const GESTIONAR = 'ia:gestionar' as CodigoPermiso;

const RESPUESTA_1: RespuestaIaVista = {
  conversacion: 101,
  bandejaId: 4,
  bandeja: 'WhatsApp [EJEMPLO]',
  mensajeId: 5001,
  respondidaEn: '2026-10-20T15:01:00.000Z',
  pregunta: '¿Tienen el evento [EJEMPLO]?',
  respuesta: 'No tengo información de ese evento.',
  adjuntos: 0,
  notas: ['Marca para el equipo'],
  conPersona: false,
  marca: null,
};
const RESPUESTA_2: RespuestaIaVista = {
  ...RESPUESTA_1,
  mensajeId: 5003,
  respondidaEn: '2026-10-20T15:05:00.000Z',
  pregunta: '',
  respuesta: '¿Te ayudo con otra cosa?',
  notas: [],
};
const RESPUESTA_3: RespuestaIaVista = {
  ...RESPUESTA_1,
  conversacion: 102,
  mensajeId: 6001,
  conPersona: true,
  pregunta: 'Quiero agendar',
  respuesta: 'Te paso con una asesora.',
  notas: [],
};

const PAGINA: PaginaRespuestasIa = {
  items: [RESPUESTA_1, RESPUESTA_2, RESPUESTA_3],
  desde: '2026-10-16',
  hasta: '2026-10-22',
  siguiente: null,
  conversacionesEnRango: 2,
  conversacionesLeidas: 2,
  conversacionesConError: 0,
  sincronizacion: {
    configurado: true,
    disponible: true,
    ultimaSincronizacion: '2026-10-22T15:00:00.000Z',
    version: 1,
    conversaciones: 2,
    bandejas: [
      { id: 4, nombre: 'WhatsApp [EJEMPLO]' },
      { id: 7, nombre: 'Web [EJEMPLO]' },
    ],
    error: null,
    cuentaChatwoot: '1',
  },
};

const MARCA: MarcaRespuestaIaVista = {
  id: 'm-1',
  categoria: 'falta_informacion',
  comentario: 'Debía decir que el evento existe',
  marcadaPor: 'Asesora [EJEMPLO]',
  marcadaEn: '2026-10-22T15:10:00.000Z',
  atendidaPor: null,
  atendidaEn: null,
};

const CORRECCION: CorreccionIaVista = {
  ...MARCA,
  conversacion: 101,
  mensajeId: 5001,
  bandejaId: 4,
  bandeja: 'WhatsApp [EJEMPLO]',
  respondidaEn: '2026-10-20T15:01:00.000Z',
};
const COLA: ListaCorreccionesIa = { items: [CORRECCION], pendientes: 1, cuentaChatwoot: '1' };

/** 31B: un informe de dos meses, con totales ya calculados por el backend. */
const CERO = { marcadas: 0, atendidas: 0, pendientes: 0, minutosHastaAtenderMediana: null, minutosHastaAtenderPromedio: null };
const INFORME: InformeCorreccionesIa = {
  desde: '2026-09',
  hasta: '2026-10',
  meses: ['2026-09', '2026-10'],
  bandeja: null,
  filas: [
    {
      mes: '2026-10',
      bandejaId: 4,
      bandeja: 'WhatsApp [EJEMPLO]',
      categoria: 'alucinacion',
      marcadas: 2,
      atendidas: 1,
      pendientes: 1,
      minutosHastaAtenderMediana: 135,
      minutosHastaAtenderPromedio: 135,
    },
  ],
  porMes: [
    { mes: '2026-09', ...CERO },
    { mes: '2026-10', marcadas: 2, atendidas: 1, pendientes: 1, minutosHastaAtenderMediana: 135, minutosHastaAtenderPromedio: 135 },
  ],
  porCategoria: [
    { categoria: 'falta_informacion', ...CERO },
    { categoria: 'alucinacion', marcadas: 2, atendidas: 1, pendientes: 1, minutosHastaAtenderMediana: 135, minutosHastaAtenderPromedio: 135 },
    { categoria: 'precio_revelado', ...CERO },
    { categoria: 'tono', ...CERO },
    { categoria: 'especializado_sin_escalar', ...CERO },
    { categoria: 'otro', ...CERO },
  ],
  total: { marcadas: 2, atendidas: 1, pendientes: 1, minutosHastaAtenderMediana: 135, minutosHastaAtenderPromedio: 135 },
};

/** Sesión de prueba: la caché de lecturas (`AlmacenDatos`) separa por usuario y cuenta. */
function sesionFalsa(puede: (permiso: CodigoPermiso) => boolean) {
  return { puede, usuario: signal({ id: 'u-prueba' }), cuentaActiva: signal(null), cuentaId: () => null };
}

describe('RespuestasIaComponent', () => {
  let fixture: ComponentFixture<RespuestasIaComponent>;
  let servicio: Record<
    'listar' | 'buscar' | 'conversacion' | 'marcar' | 'correcciones' | 'atender' | 'enlace' | 'informe' | 'informeCsv' | 'descargarCsv',
    jasmine.Spy
  >;
  let notificador: Record<'exito' | 'error' | 'aviso', jasmine.Spy>;

  async function montar(permisos: CodigoPermiso[], pagina: PaginaRespuestasIa = PAGINA): Promise<void> {
    servicio = {
      listar: jasmine.createSpy('listar').and.returnValue(of(pagina)),
      buscar: jasmine
        .createSpy('buscar')
        .and.returnValue(of({ ...pagina, items: [RESPUESTA_3], busqueda: { tipo: 'telefono', conversaciones: 1, truncada: false } })),
      informe: jasmine.createSpy('informe').and.returnValue(of(INFORME)),
      informeCsv: jasmine.createSpy('informeCsv').and.returnValue(of({ nombre: 'correcciones-ia-2026-09-a-2026-10.csv', csv: '\uFEFF"mes"' })),
      descargarCsv: jasmine.createSpy('descargarCsv'),
      conversacion: jasmine.createSpy('conversacion').and.returnValue(of({ conversacion: 101, items: [RESPUESTA_1, RESPUESTA_2], cuentaChatwoot: '1' })),
      marcar: jasmine.createSpy('marcar').and.returnValue(of(MARCA)),
      correcciones: jasmine.createSpy('correcciones').and.returnValue(of(COLA)),
      atender: jasmine.createSpy('atender').and.returnValue(of({ ...CORRECCION, atendidaPor: 'Supervisión [EJEMPLO]', atendidaEn: '2026-10-22T16:00:00.000Z' })),
      enlace: jasmine.createSpy('enlace').and.callFake((cuenta: string | null, conversacion: number) => `https://chat.ejemplo.invalid/app/accounts/${cuenta}/conversations/${conversacion}`),
    };
    notificador = { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') };

    await TestBed.configureTestingModule({
      imports: [RespuestasIaComponent],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: RespuestasIaService, useValue: servicio },
        { provide: NotificadorService, useValue: notificador },
        { provide: SesionService, useValue: sesionFalsa(permiso => permisos.includes(permiso)) },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(RespuestasIaComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const todos = (selector: string, desde: ParentNode = raiz()) => Array.from(desde.querySelectorAll<HTMLElement>(selector));
  const uno = <T extends HTMLElement = HTMLElement>(selector: string, desde: ParentNode = raiz()) => desde.querySelector<T>(selector)!;

  function enviar(formulario: HTMLFormElement): void {
    formulario.dispatchEvent(new SubmitEvent('submit', { cancelable: true }));
    fixture.detectChanges();
  }

  it('agrupa por conversación: cada respuesta con la pregunta a la que responde, y si ya la tiene una persona', async () => {
    await montar([]);
    expect(servicio.listar).toHaveBeenCalledOnceWith({});
    const conversaciones = todos('[data-prueba="conversacion"]');
    expect(conversaciones.map(c => c.getAttribute('data-conversacion'))).toEqual(['101', '102']);
    const respuestas = todos('[data-prueba="respuesta"]', conversaciones[0]);
    expect(respuestas.length).toBe(2);
    expect(uno('[data-prueba="pregunta"]', respuestas[0]).textContent).toContain('¿Tienen el evento [EJEMPLO]?');
    expect(uno('[data-prueba="texto-respuesta"]', respuestas[0]).textContent).toContain('No tengo información de ese evento.');
    expect(uno('[data-prueba="pregunta"]', respuestas[1]).textContent).toContain('sin una pregunta nueva');
    expect(conversaciones[0].textContent).toContain('Solo la IA');
    expect(conversaciones[1].textContent).toContain('La tomó una asesora');
    expect(conversaciones[0].querySelector('a')?.getAttribute('href')).toBe('https://chat.ejemplo.invalid/app/accounts/1/conversations/101');
    expect(uno('[data-prueba="resumen"]').textContent).toContain('2026-10-16');
    expect(uno<HTMLInputElement>('[data-prueba="desde"]').value).toBe('2026-10-16', 'las fechas que aplicó el backend quedan en el formulario');
  });

  // un select mide lo que su opción más larga; con el nombre largo de una bandeja, en 360 px el
  // filtro «Bandeja» empujaba la página 332 px a la derecha.
  it('el filtro de bandeja no se sale del ancho con un nombre de bandeja largo', async () => {
    const larga = { id: 9, nombre: 'WhatsApp de la línea principal para asesorías y servicios adicionales [EJEMPLO]' };
    await montar([], { ...PAGINA, sincronizacion: { ...PAGINA.sincronizacion, bandejas: [...PAGINA.sincronizacion.bandejas, larga] } });
    raiz().style.display = 'block';
    raiz().style.width = '300px';
    fixture.detectChanges();
    const select = uno('[data-prueba="bandeja"]').getBoundingClientRect();
    expect(select.right).toBeLessThanOrEqual(raiz().getBoundingClientRect().right + 0.5);
  });

  it('la hora se enseña en hora del negocio', () => {
    // 04:31 UTC = 23:31 en hora del negocio.
    expect(horaNegocio('2026-10-21T04:31:00.000Z')).toContain('20');
    expect(horaNegocio('2026-10-21T04:31:00.000Z')).toContain('23:31');
    expect(horaNegocio(null)).toBe('');
  });

  it('filtrar manda fecha, bandeja, conversación, persona y marca', async () => {
    await montar([]);
    uno<HTMLInputElement>('[data-prueba="desde"]').value = '2026-10-20';
    uno<HTMLInputElement>('[data-prueba="hasta"]').value = '2026-10-21';
    elegirOpcion(raiz(), '[data-prueba="bandeja"]', '7');
    uno<HTMLInputElement>('[data-prueba="filtro-conversacion"]').value = '101';
    elegirOpcion(raiz(), '[data-prueba="persona"]', 'con_persona');
    elegirOpcion(raiz(), '[data-prueba="marca"]', 'pendientes');
    fixture.detectChanges(); // el valor elegido pasa al campo oculto que lee el FormData
    enviar(uno<HTMLFormElement>('[data-prueba="filtros"]'));
    expect(servicio.listar).toHaveBeenCalledTimes(2);
    expect(servicio.listar.calls.mostRecent().args[0]).toEqual({
      desde: '2026-10-20',
      hasta: '2026-10-21',
      bandeja: 7,
      conversacion: 101,
      persona: 'con_persona',
      marca: 'pendientes',
    });
  });

  it('una conversación que no es un número no se manda', async () => {
    await montar([]);
    uno<HTMLInputElement>('[data-prueba="filtro-conversacion"]').value = 'abc';
    enviar(uno<HTMLFormElement>('[data-prueba="filtros"]'));
    expect(servicio.listar).toHaveBeenCalledTimes(1);
    expect(notificador.aviso).toHaveBeenCalled();
  });

  it('sin el permiso del módulo no se puede marcar', async () => {
    await montar([]);
    expect(todos('[data-prueba="abrir-marca"]').length).toBe(0);
  });

  it('marcar: categoría y qué debía decir; la marca se ve en la respuesta sin recargar', async () => {
    await montar([GESTIONAR]);
    const respuesta = todos('[data-prueba="respuesta"]')[0];
    uno<HTMLButtonElement>('[data-prueba="abrir-marca"]', respuesta).click();
    fixture.detectChanges();
    const formulario = uno<HTMLFormElement>('[data-prueba="formulario-marca"]', respuesta);
    const opciones = opcionesDelSelector(formulario, '[data-prueba="categoria"]').map(o => o.valor);
    expect(opciones).toEqual(['', 'falta_informacion', 'alucinacion', 'precio_revelado', 'tono', 'especializado_sin_escalar', 'otro']);

    // Sin categoría no se manda.
    uno<HTMLTextAreaElement>('[data-prueba="comentario"]', formulario).value = 'Debía decir que el evento existe';
    enviar(formulario);
    expect(servicio.marcar).not.toHaveBeenCalled();

    elegirOpcion(formulario, '[data-prueba="categoria"]', 'falta_informacion');
    fixture.detectChanges();
    enviar(formulario);
    expect(servicio.marcar).toHaveBeenCalledOnceWith(5001, {
      conversacion: 101,
      categoria: 'falta_informacion',
      comentario: 'Debía decir que el evento existe',
    });
    expect(notificador.exito).toHaveBeenCalled();
    const marcada = todos('[data-prueba="respuesta"]')[0];
    expect(uno('[data-prueba="marca"]', marcada).textContent).toContain('Le faltó información');
    expect(uno('[data-prueba="marca"]', marcada).textContent).toContain('Para corregir');
    expect(uno('[data-prueba="abrir-marca"]', marcada).textContent).toContain('Cambiar la marca');
    expect(marcada.querySelector('[data-prueba="formulario-marca"]')).toBeNull();
  });

  it('un comentario demasiado corto no se manda', async () => {
    await montar([GESTIONAR]);
    uno<HTMLButtonElement>('[data-prueba="abrir-marca"]').click();
    fixture.detectChanges();
    const formulario = uno<HTMLFormElement>('[data-prueba="formulario-marca"]');
    elegirOpcion(formulario, '[data-prueba="categoria"]', 'tono');
    fixture.detectChanges();
    uno<HTMLTextAreaElement>('[data-prueba="comentario"]', formulario).value = 'no';
    enviar(formulario);
    expect(servicio.marcar).not.toHaveBeenCalled();
    expect(notificador.aviso).toHaveBeenCalled();
  });

  it('sin Chatwoot conectado lo dice, en vez de una lista vacía', async () => {
    await montar([], { ...PAGINA, items: [], sincronizacion: { ...PAGINA.sincronizacion, configurado: false } });
    expect(raiz().textContent).toContain('Chatwoot no está conectado al CRM');
  });

  it('si el CRM aún no ha leído Chatwoot lo dice (con el error), en vez de «no hay respuestas»', async () => {
    await montar([], {
      ...PAGINA,
      items: [],
      sincronizacion: { ...PAGINA.sincronizacion, disponible: false, conversaciones: 0, ultimaSincronizacion: null, error: 'Chatwoot respondió 401 a GET /conversations' },
    });
    expect(uno('[data-prueba="sin-lectura"]').textContent).toContain('Chatwoot respondió 401');
  });

  it('«Cargar más» pide la página siguiente con el cursor y suma las respuestas', async () => {
    await montar([], { ...PAGINA, items: [RESPUESTA_1], siguiente: '123-101' });
    servicio.listar.and.returnValue(of({ ...PAGINA, items: [RESPUESTA_3], siguiente: null }));
    uno<HTMLButtonElement>('[data-prueba="cargar-mas"]').click();
    fixture.detectChanges();
    expect(servicio.listar.calls.mostRecent().args[1]).toBe('123-101');
    expect(todos('[data-prueba="respuesta"]').length).toBe(2);
    expect(raiz().querySelector('[data-prueba="cargar-mas"]')).toBeNull();
  });

  describe('búsqueda por cliente', () => {
    it('con «Cliente» pide la búsqueda (el término en el cuerpo, no en la URL) y dice qué se buscó', async () => {
      await montar([]);
      uno<HTMLInputElement>('[data-prueba="filtro-cliente"]').value = '  +57 300 111 0201  ';
      enviar(uno<HTMLFormElement>('[data-prueba="filtros"]'));
      expect(servicio.buscar).toHaveBeenCalledTimes(1);
      expect(servicio.buscar.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({ cliente: '+57 300 111 0201' }));
      expect(servicio.listar).toHaveBeenCalledTimes(1);
      for (const llamada of servicio.listar.calls.allArgs()) expect(JSON.stringify(llamada)).not.toContain('300');
      expect(todos('[data-prueba="conversacion"]').map(c => c.getAttribute('data-conversacion'))).toEqual(['102']);
      expect(uno('[data-prueba="busqueda"]').textContent).toContain('teléfono (exacto)');
      expect(uno('[data-prueba="busqueda"]').textContent).toContain('1 conversación');
    });

    it('sin «Cliente» vuelve a la lista de siempre, y «Cargar más» de una búsqueda sigue buscando', async () => {
      await montar([]);
      servicio.buscar.and.returnValue(of({ ...PAGINA, items: [RESPUESTA_1], siguiente: '9-101', busqueda: { tipo: 'nombre', conversaciones: 3, truncada: true } }));
      uno<HTMLInputElement>('[data-prueba="filtro-cliente"]').value = 'maría';
      enviar(uno<HTMLFormElement>('[data-prueba="filtros"]'));
      expect(uno('[data-prueba="busqueda-truncada"]').textContent).toContain('5000');
      uno<HTMLButtonElement>('[data-prueba="cargar-mas"]').click();
      fixture.detectChanges();
      expect(servicio.buscar.calls.mostRecent().args).toEqual([jasmine.objectContaining({ cliente: 'maría' }), '9-101']);

      uno<HTMLInputElement>('[data-prueba="filtro-cliente"]').value = '';
      enviar(uno<HTMLFormElement>('[data-prueba="filtros"]'));
      expect(servicio.listar).toHaveBeenCalledTimes(2);
      expect(servicio.listar.calls.mostRecent().args[0].cliente).toBeUndefined();
      expect(raiz().querySelector('[data-prueba="busqueda"]')).toBeNull();
    });

    it('un nombre de menos de 3 letras no se manda (la misma regla que el backend)', async () => {
      await montar([]);
      uno<HTMLInputElement>('[data-prueba="filtro-cliente"]').value = 'Ai';
      enviar(uno<HTMLFormElement>('[data-prueba="filtros"]'));
      expect(servicio.buscar).not.toHaveBeenCalled();
      expect(servicio.listar).toHaveBeenCalledTimes(1);
      expect(notificador.aviso).toHaveBeenCalled();
    });

    it('si esa persona no tiene conversaciones, lo dice en vez de «no hay respuestas»', async () => {
      await montar([]);
      servicio.buscar.and.returnValue(of({ ...PAGINA, items: [], busqueda: { tipo: 'nombre', conversaciones: 0, truncada: false } }));
      uno<HTMLInputElement>('[data-prueba="filtro-cliente"]').value = 'Rodríguez';
      enviar(uno<HTMLFormElement>('[data-prueba="filtros"]'));
      expect(uno('[data-prueba="sin-cliente"]').textContent).toContain('No encontramos conversaciones de esa persona');
    });
  });

  describe('informe mensual', () => {
    async function abrirInforme(): Promise<void> {
      await montar([]);
      uno<HTMLButtonElement>('[data-prueba="pestana-informe"]').click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    }

    it('pinta los totales por mes y por categoría que manda el backend, con el tiempo hasta atender', async () => {
      await abrirInforme();
      expect(servicio.informe).toHaveBeenCalledOnceWith({});
      const meses = todos('[data-prueba="fila-mes"]');
      expect(meses.map(m => m.getAttribute('data-mes'))).toEqual(['2026-09', '2026-10']);
      expect(meses[1].textContent).toContain('2 h 15 min');
      expect(todos('[data-prueba="fila-categoria"]').length).toBe(6);
      expect(todos('[data-prueba="fila-detalle"]')[0].textContent).toContain('WhatsApp [EJEMPLO]');
      expect(uno<HTMLInputElement>('[data-prueba="informe-desde"]').value).toBe('2026-09', 'los meses que aplicó el backend quedan en el formulario');
    });

    it('«Ver» manda los meses y la bandeja; «Descargar CSV» pide el CSV con el separador y lo descarga', async () => {
      await abrirInforme();
      uno<HTMLInputElement>('[data-prueba="informe-desde"]').value = '2026-08';
      uno<HTMLInputElement>('[data-prueba="informe-hasta"]').value = '2026-10';
      elegirOpcion(raiz(), '[data-prueba="informe-bandeja"]', '4');
      fixture.detectChanges();
      enviar(uno<HTMLFormElement>('[data-prueba="filtros-informe"]'));
      expect(servicio.informe.calls.mostRecent().args[0]).toEqual({ desde: '2026-08', hasta: '2026-10', bandeja: 4 });

      elegirOpcion(raiz(), '[data-prueba="separador"]', ';');
      uno<HTMLButtonElement>('[data-prueba="descargar-csv"]').click();
      fixture.detectChanges();
      expect(servicio.informeCsv).toHaveBeenCalledOnceWith(jasmine.objectContaining({ bandeja: 4 }), ';');
      expect(servicio.descargarCsv).toHaveBeenCalledOnceWith('correcciones-ia-2026-09-a-2026-10.csv', '\uFEFF"mes"');
    });

    it('sin marcas en el rango lo dice', async () => {
      await montar([]);
      servicio.informe.and.returnValue(of({ ...INFORME, filas: [], total: CERO }));
      uno<HTMLButtonElement>('[data-prueba="pestana-informe"]').click();
      fixture.detectChanges();
      fixture.detectChanges();
      expect(uno('[data-prueba="informe-vacio"]').textContent).toContain('No hay correcciones marcadas');
    });

    it('meses y duraciones en palabras', () => {
      expect(nombreMes('2026-10')).toContain('octubre');
      expect(nombreMes('2026-10')).toContain('2026');
      expect(duracion(null)).toBe('—');
      expect(duracion(45)).toBe('45 min');
      expect(duracion(120)).toBe('2 h');
      expect(duracion(24 * 60 + 4 * 60)).toBe('1 d 4 h');
    });
  });

  describe('cola de correcciones', () => {
    async function abrirCola(permisos: CodigoPermiso[]): Promise<void> {
      await montar(permisos);
      uno<HTMLButtonElement>('[data-prueba="pestana-correcciones"]').click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    }

    it('dice que atender no cambia al agente, y sin el permiso del módulo no deja atender', async () => {
      await abrirCola([]);
      expect(servicio.correcciones).toHaveBeenCalledOnceWith('pendientes');
      expect(uno('[data-prueba="aviso-cerebro"]').textContent).toContain('no cambia la IA');
      const correccion = uno('[data-prueba="correccion"]');
      expect(uno('[data-prueba="comentario"]', correccion).textContent).toContain('Debía decir que el evento existe');
      expect(correccion.querySelector('[data-prueba="atender"]')).toBeNull();
    });

    it('«Ver la respuesta» la lee de Chatwoot y enseña la pregunta y la respuesta marcadas', async () => {
      await abrirCola([]);
      uno<HTMLButtonElement>('[data-prueba="ver-respuesta"]').click();
      fixture.detectChanges();
      expect(servicio.conversacion).toHaveBeenCalledOnceWith(101);
      const detalle = uno('[data-prueba="detalle"]');
      expect(detalle.textContent).toContain('¿Tienen el evento [EJEMPLO]?');
      expect(detalle.textContent).toContain('No tengo información de ese evento.');
    });

    it('con el permiso del módulo, «Dar por atendida» la quita de la cola', async () => {
      await abrirCola([GESTIONAR]);
      // Atender invalida la cola: el servidor ya la devuelve sin esa corrección.
      servicio.correcciones.and.returnValue(of({ ...COLA, items: [], pendientes: 0 }));
      uno<HTMLButtonElement>('[data-prueba="atender"]').click();
      fixture.detectChanges();
      expect(servicio.atender).toHaveBeenCalledOnceWith('m-1');
      expect(servicio.correcciones).toHaveBeenCalledTimes(2);
      expect(todos('[data-prueba="correccion"]').length).toBe(0);
      expect(uno('[data-prueba="pendientes"]').textContent).toContain('0 sin atender');
      expect(notificador.exito).toHaveBeenCalled();
    });

    it('sin botón «Actualizar»: marcar en «Respuestas» vuelve a pedir la cola, y si falla la deja a la vista', async () => {
      await abrirCola([]);
      expect(raiz().textContent).not.toContain('Actualizar');
      servicio.correcciones.and.returnValue(throwError(() => ({ codigo: 'caido', mensaje: 'Caído', detalles: [], solicitudId: null, estado: 503 })));
      TestBed.inject(AlmacenDatos).invalidar('respuestas-ia:correcciones');
      fixture.detectChanges();
      expect(servicio.correcciones).toHaveBeenCalledTimes(2);
      expect(todos('[data-prueba="correccion"]').length).toBe(1);
      expect(uno('[data-prueba="sin-actualizar"]').textContent).toContain('No pudimos actualizar la cola');
    });
  });
});

describe('CorreccionesIaComponent por separado', () => {
  it('se puede montar sola y pide las pendientes', async () => {
    const correcciones = jasmine.createSpy('correcciones').and.returnValue(of(COLA));
    await TestBed.configureTestingModule({
      imports: [CorreccionesIaComponent],
      providers: [
        provideNoopAnimations(),
        { provide: RespuestasIaService, useValue: { correcciones, enlace: () => null } },
        { provide: NotificadorService, useValue: { exito: jasmine.createSpy(), error: jasmine.createSpy(), aviso: jasmine.createSpy() } },
        { provide: SesionService, useValue: sesionFalsa(() => false) },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(CorreccionesIaComponent);
    fixture.detectChanges();
    fixture.detectChanges();
    expect(correcciones).toHaveBeenCalledOnceWith('pendientes');
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('[data-prueba="correccion"]').length).toBe(1);
  });
});
