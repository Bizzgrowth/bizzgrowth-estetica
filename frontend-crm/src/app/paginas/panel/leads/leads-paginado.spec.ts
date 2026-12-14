import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { Subject, of } from 'rxjs';
import { CANALES, type CodigoPermiso, type ConsultaLeads, type LeadConConversacion } from '@bizzgrowth-crm/contratos';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { LeadsService } from '../../../core/shared/services/leads.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { coincideBusqueda } from './busqueda-lead';
import { paginaLeadsSimulada } from './api-leads-simulada';
import { ESPERA_BUSQUEDA_MS, LEADS_POR_PAGINA, LeadsComponent, diasDesdeLlegada, llegoEn } from './leads.component';
import { nombreCampana, nombreOrigen } from './origen-lead';
import { elegirOpcion, opcionesDelSelector } from '../../../core/shared/components/selector/selector.testing';

/**
 * Tarjetas paginadas (rediseño; la página la corta
 * el servidor: aquí la API la simula `paginaLeadsSimulada`, con la misma función
 * que usa el backend) en páginas de `LEADS_POR_PAGINA`. Lo que se
 * comprueba: cuántas tarjetas hay en cada página, el «X–Y de Z», los controles
 * de anterior/siguiente y de número, que cambiar un filtro vuelve a la página 1
 * y que cada tarjeta lleva el logo del canal por el que llegó. Sin conversación
 * (en local no hay Chatwoot), la tarjeta enseña lo que el CRM ya sabe: notas,
 * origen con campaña y cuándo llegó.
 *
 * «Etapa» es la del pipeline: llega en la lista con `lead:leer`,
 * la tarjeta la muestra con su color y el filtro ofrece las etapas que tienen
 * los leads de la lista, sin pedir nada más. El embudo de la conversación
 * (Saludo…Cita) ya no sale en Leads.
 */

/** El pipeline de un lead: los múltiplos de 3 en «Potencial», el resto en «General». */
function pipelineDe(n: number): LeadConConversacion['pipeline'] {
  const potencial = n % 3 === 0;
  return {
    pipelineId: 'p-cc',
    pipelineNombre: 'Contact center [EJEMPLO]',
    etapaId: potencial ? 'e-potencial' : 'e-general',
    etapaNombre: potencial ? 'Potencial' : 'General',
    color: potencial ? '#16a34a' : '#64748b',
  };
}

const TOTAL = 30;

/** Orígenes de la semilla de demostración y uno que el panel no conoce (debe salir tal cual). */
const ORIGENES = ['meta_ads', 'instagram_bio', 'facebook_ads', 'organico', 'referido', 'presencial', 'origen_nuevo'];

const NOTA_LARGA =
  'Hola, quiero agendar asesoría para consultoría estratégica antes de diciembre; viajo el otro mes y necesito saber precios, horarios y si puedo ir con mi hermana.';

/**
 * 30 leads de ejemplo, repartidos entre los canales del contrato; los pares con
 * conversación. Los impares llevan notas (salvo el 27) y un origen de `ORIGENES`;
 * los de Meta, campaña. En la página 1: el 29 es Meta con campaña y nota larga,
 * el 27 es «presencial» sin notas y el 21 tiene un origen desconocido.
 */
function leadsDeEjemplo(): LeadConConversacion[] {
  return Array.from({ length: TOTAL }, (_, i): LeadConConversacion => {
    const n = i + 1;
    return {
      id: `l-${n}`,
      nombre: `Lead ${String(n).padStart(2, '0')} [EJEMPLO]`,
      telefono: `+57300000${String(n).padStart(4, '0')}`,
      canal: CANALES[i % CANALES.length],
      estado: n <= 5 ? 'nuevo' : 'en_atencion',
      clienteId: null,
      notas: n % 2 === 1 && n !== 27 ? (n === 29 ? NOTA_LARGA : `Pregunta del lead ${n}`) : null,
      utmOrigen: ORIGENES[i % ORIGENES.length] ?? 'organico',
      utmCampana: ORIGENES[i % ORIGENES.length] === 'meta_ads' ? 'promo-septiembre' : null,
      asignadoA: null,
      servicioInteresId: null,
      // Más reciente cuanto mayor el número: la lista se ordena de lo nuevo a lo viejo.
      creadoEn: new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString(),
      conversacion:
        n % 2 === 0
          ? {
              conversaciones: 1,
              abiertas: 1,
              ultimaActividad: null,
              etapa: 'informacion',
              tratamiento: 'consultoria-estrategica',
              responde: 'agente',
              asesoras: [],
              etiquetas: [],
            }
          : null,
      pipeline: pipelineDe(n),
    };
  });
}

describe('LeadsComponent · tarjetas paginadas', () => {
  let fixture: ComponentFixture<LeadsComponent>;
  /** Lo que devuelve la API la próxima vez que se pida la lista. */
  let respuesta: LeadConConversacion[];
  let configurado: boolean;
  let pedirLeads: jasmine.Spy;
  /** Avisos de «Chatwoot trajo algo nuevo». */
  let cambios: Subject<number>;

  async function montar(
    items = leadsDeEjemplo(),
    opciones: { configurado?: boolean; permisos?: CodigoPermiso[] } = {},
  ): Promise<void> {
    respuesta = items;
    configurado = opciones.configurado ?? true;
    cambios = new Subject<number>();
    pedirLeads = jasmine.createSpy('paginaLeads').and.callFake((consulta: ConsultaLeads) => of(paginaLeadsSimulada(respuesta, consulta, configurado)));
    const permisos: CodigoPermiso[] = opciones.permisos ?? ['lead:leer', 'lead:eliminar'];
    await TestBed.configureTestingModule({
      imports: [LeadsComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: WhatsappService, useValue: { paginaLeads: pedirLeads, cambios: () => cambios.asObservable() } },
        { provide: LeadsService, useValue: { eliminar: jasmine.createSpy('eliminar') } },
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
    fixture = TestBed.createComponent(LeadsComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const tarjetas = () => Array.from(raiz().querySelectorAll<HTMLElement>('[data-tarjeta-lead]'));
  const rango = () => raiz().querySelector('[data-rango]')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const boton = (selector: string) => raiz().querySelector<HTMLButtonElement>(selector)!;
  const pulsar = (selector: string) => {
    boton(selector).click();
    fixture.detectChanges();
  };

  it('muestra una página de tarjetas, no la lista entera', async () => {
    await montar();
    expect(LEADS_POR_PAGINA).toBe(12);
    expect(tarjetas().length).toBe(LEADS_POR_PAGINA);
    expect(rango()).toContain(`1–12 de ${TOTAL}`);
    // La más reciente primero.
    expect(tarjetas()[0]?.textContent).toContain('Lead 30');
    // No hay tabla: el marcado es de tarjetas.
    expect(raiz().querySelector('table')).toBeNull();
  });

  it('pasa de página con siguiente, anterior y el número', async () => {
    await montar();
    expect(boton('[data-pagina-anterior]').getAttribute('aria-disabled')).toBe('true');
    expect(boton('[data-pagina="1"]').getAttribute('aria-current')).toBe('page');

    pulsar('[data-pagina-siguiente]');
    expect(rango()).toContain(`13–24 de ${TOTAL}`);
    expect(tarjetas().length).toBe(LEADS_POR_PAGINA);
    expect(boton('[data-pagina="2"]').getAttribute('aria-current')).toBe('page');
    expect(boton('[data-pagina="1"]').getAttribute('aria-current')).toBeNull();

    pulsar('[data-pagina="3"]');
    expect(rango()).toContain(`25–30 de ${TOTAL}`);
    expect(tarjetas().length).toBe(TOTAL - 2 * LEADS_POR_PAGINA);
    expect(boton('[data-pagina-siguiente]').getAttribute('aria-disabled')).toBe('true');

    // En la última, «Siguiente» no hace nada (y no pierde el foco: no está disabled).
    expect(boton('[data-pagina-siguiente]').disabled).toBeFalse();
    pulsar('[data-pagina-siguiente]');
    expect(rango()).toContain(`25–30 de ${TOTAL}`);

    pulsar('[data-pagina-anterior]');
    expect(rango()).toContain(`13–24 de ${TOTAL}`);
  });

  it('los controles de página son botones nativos: se usan con el teclado', async () => {
    await montar();
    const controles = raiz().querySelectorAll('nav.paginado button');
    expect(controles.length).toBeGreaterThan(0);
    controles.forEach(control => expect(control.getAttribute('type')).toBe('button'));
    expect(raiz().querySelector('nav.paginado')?.getAttribute('aria-label')).toBeTruthy();
    expect(raiz().querySelector('[data-rango]')?.getAttribute('aria-live')).toBe('polite');
  });

  it('al cambiar un filtro vuelve a la página 1', async () => {
    await montar();
    pulsar('[data-pagina="3"]');
    expect(fixture.componentInstance.paginaActual()).toBe(3);

    // Pestaña de estado.
    pulsar('[data-filtro-estado="en_atencion"]');
    expect(fixture.componentInstance.paginaActual()).toBe(1);
    expect(rango()).toContain(`1–12 de ${TOTAL - 5}`);

    // Búsqueda.
    pulsar('[data-pagina="2"]');
    expect(fixture.componentInstance.paginaActual()).toBe(2);
    await escribir('lead');
    expect(fixture.componentInstance.paginaActual()).toBe(1);

    // Llegada (con «Todos» los estados para tener varias páginas).
    pulsar('[data-filtro-estado="todos"]');
    pulsar('[data-pagina="2"]');
    fixture.componentInstance.filtroLlegada.set('30');
    fixture.detectChanges();
    expect(fixture.componentInstance.paginaActual()).toBe(1);

    // Canal (antes se quitan los filtros: con «Últimos 30 días» puede no haber página 2).
    fixture.componentInstance.limpiarFiltros();
    fixture.detectChanges();
    pulsar('[data-pagina="2"]');
    fixture.componentInstance.filtroCanal.set(CANALES[0]);
    fixture.detectChanges();
    expect(fixture.componentInstance.paginaActual()).toBe(1);
  });

  it('si la lista se acorta (p. ej. tras eliminar), la página no queda fuera de rango', async () => {
    await montar();
    pulsar('[data-pagina="3"]');
    // Lo que hacen eliminar o el aviso de Chatwoot: invalidar `leads`, que vuelve a pedir la lista.
    respuesta = leadsDeEjemplo().slice(0, 5);
    TestBed.inject(AlmacenDatos).invalidar('leads');
    fixture.detectChanges();
    expect(fixture.componentInstance.paginaActual()).toBe(1);
    expect(tarjetas().length).toBe(5);
    // Con una sola página no se pintan los botones de página.
    expect(raiz().querySelector('[data-pagina-siguiente]')).toBeNull();
    expect(rango()).toContain('1–5 de 5');
  });

  it('con muchas páginas resume con «…» y siempre deja la primera y la última', async () => {
    const muchos = Array.from({ length: 10 }, () => leadsDeEjemplo())
      .flat()
      .map((lead, i) => ({ ...lead, id: `m-${i}` }));
    await montar(muchos);
    const total = Math.ceil(muchos.length / LEADS_POR_PAGINA);
    expect(fixture.componentInstance.totalPaginas()).toBe(total);
    expect(fixture.componentInstance.paginasVisibles()).toEqual([1, 2, 3, 4, 5, null, total]);
    fixture.componentInstance.irAPagina(12);
    fixture.detectChanges();
    expect(fixture.componentInstance.paginasVisibles()).toEqual([1, null, 11, 12, 13, null, total]);
  });

  it('cada tarjeta lleva el logo del canal por el que llegó, con nombre accesible', async () => {
    await montar();
    for (const tarjeta of tarjetas()) {
      const logo = tarjeta.querySelector('app-logo-canal [role="img"]');
      expect(logo).not.toBeNull();
      expect(CANALES as readonly string[]).toContain(logo!.getAttribute('data-canal')!);
      expect(logo!.getAttribute('aria-label')).toMatch(/^Canal: /);
    }
    const canalesVistos = new Set(tarjetas().map(t => t.querySelector('app-logo-canal [role="img"]')!.getAttribute('data-canal')));
    expect(canalesVistos.size).toBe(CANALES.length);
  });

  const tarjetaDe = (n: number) => tarjetas().find(t => t.textContent?.includes(`Lead ${String(n).padStart(2, '0')} `))!;
  const texto = (tarjeta: HTMLElement, selector: string) => tarjeta.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;

  it('con conversación muestra la etapa del pipeline, tratamiento y quién responde', async () => {
    await montar();
    const conConversacion = tarjetaDe(30);
    expect(texto(conConversacion, '[data-etapa]')).toBe('Potencial');
    expect(texto(conConversacion, '[data-responde] .responde')).toBe('La IA');
    expect(conConversacion.querySelector('[data-sin-conversacion]')).toBeNull();
  });

  it('sin conversación muestra notas, origen con campaña y cuándo llegó; la falta de conversación queda como nota', async () => {
    await montar();
    const sinConversacion = tarjetaDe(29);
    // La etapa del pipeline no depende de Chatwoot: también sale sin conversación.
    expect(texto(sinConversacion, '[data-etapa]')).toBe('General');
    // Notas: el texto entero está (el recorte a 2 líneas es de CSS) y en el title para leerlo completo.
    const notas = sinConversacion.querySelector<HTMLElement>('[data-notas]')!;
    expect(notas.textContent?.trim()).toBe(NOTA_LARGA);
    expect(notas.getAttribute('title')).toBe(NOTA_LARGA);
    expect(getComputedStyle(notas).overflow).toBe('hidden');
    // Origen con rótulo legible y campaña, después del canal («WhatsApp · Anuncios de Meta»).
    expect(texto(sinConversacion, '[data-origen]')).toContain(nombreOrigen('meta_ads'));
    expect(texto(sinConversacion, '[data-origen]')).not.toBe('meta_ads');
    expect(texto(sinConversacion, '[data-campana]')).toBe('Campaña: Promo septiembre');
    expect(sinConversacion.querySelector('[data-llego] time')?.getAttribute('datetime')).toBeTruthy();
    // «Sin conversación» sigue, pero como dato secundario.
    expect(sinConversacion.querySelector('[data-sin-conversacion]')).not.toBeNull();
  });

  it('sin notas lo dice; sin campaña no pinta la línea; un origen desconocido sale tal cual', async () => {
    await montar();
    const presencial = tarjetaDe(27);
    expect(texto(presencial, '[data-notas]')).toBe('LEADS.SIN_NOTAS');
    expect(texto(presencial, '[data-origen]')).toContain('En el local');
    expect(presencial.querySelector('[data-campana]')).toBeNull();

    expect(texto(tarjetaDe(21), '[data-origen]')).toContain('origen_nuevo');
  });

  // ── Filtros (pedido) ─────────────────────────────────────

  const componente = () => fixture.componentInstance;
  const total = () => componente().rango().total;
  const elegir = (selector: string, valor: string) => {
    if (!raiz().querySelector(selector)) throw new Error(`no está ${selector}`);
    elegirOpcion(raiz(), selector, valor);
    fixture.detectChanges();
  };
  /** la búsqueda va al servidor cuando se deja de teclear (`ESPERA_BUSQUEDA_MS`). */
  async function escribir(valor: string): Promise<void> {
    const caja = raiz().querySelector<HTMLInputElement>('[data-buscar]')!;
    caja.value = valor;
    caja.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    await new Promise(fin => setTimeout(fin, ESPERA_BUSQUEDA_MS + 20));
    fixture.detectChanges();
  }

  it('ya no existe «Solo con WhatsApp»', async () => {
    await montar();
    expect(raiz().querySelector('[data-solo-whatsapp]')).toBeNull();
    expect(raiz().textContent).not.toContain('Solo con WhatsApp');
  });

  it('la búsqueda encuentra también lo que el lead escribió en sus notas', async () => {
    await montar();
    pulsar('[data-filtro-estado="todos"]');
    await escribir('hermana');
    expect(total()).toBe(1);
    expect(tarjetas()[0]?.textContent).toContain('Lead 29');
    // Sin tildes ni mayúsculas, y por celular con al menos 3 dígitos.
    await escribir('CONSULTORIA ESTRATEGICA');
    expect(total()).toBe(1);
    await escribir('0029');
    expect(total()).toBe(1);
  });

  it('canal: un botón con el logo por cada canal de la lista; pulsarlo filtra y pulsarlo otra vez lo quita', async () => {
    await montar();
    pulsar('[data-filtro-estado="todos"]');
    const botones = Array.from(raiz().querySelectorAll<HTMLButtonElement>('[data-filtro-canal]'));
    expect(botones.map(b => b.getAttribute('data-filtro-canal'))).toEqual([...CANALES]);
    botones.forEach(b => expect(b.querySelector('app-logo-canal')).not.toBeNull());
    const canal = CANALES[1];
    pulsar(`[data-filtro-canal="${canal}"]`);
    expect(boton(`[data-filtro-canal="${canal}"]`).getAttribute('aria-pressed')).toBe('true');
    expect(total()).toBe(TOTAL / CANALES.length);
    tarjetas().forEach(t => expect(t.querySelector('app-logo-canal [role="img"]')?.getAttribute('data-canal')).toBe(canal));
    pulsar(`[data-filtro-canal="${canal}"]`);
    expect(total()).toBe(TOTAL);
  });

  it('con un solo canal en la lista no se ofrece el filtro de canal', async () => {
    await montar(leadsDeEjemplo().map(lead => ({ ...lead, canal: 'whatsapp' })));
    expect(raiz().querySelector('[data-filtro-canal]')).toBeNull();
  });

  it('el canal va en la fila de los estados, después de ellos', async () => {
    await montar();
    const fila = raiz().querySelector('.filtros__fila')!;
    const estados = fila.querySelector('.estados');
    const canales = fila.querySelector('.canales');
    expect(estados).not.toBeNull();
    expect(canales).not.toBeNull();
    expect(estados!.compareDocumentPosition(canales!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('sin filtro de origen: lo cubre el canal', async () => {
    await montar();
    expect(raiz().querySelector('[data-filtro-origen]')).toBeNull();
  });

  it('campaña: las opciones salen de la lista, con su rótulo, y filtran', async () => {
    await montar();
    pulsar('[data-filtro-estado="todos"]');
    const campanas = opcionesDelSelector(raiz(), '[data-filtro-campana]').map(o => o.valor);
    expect(campanas).toEqual(['', 'promo-septiembre']);
    elegir('[data-filtro-campana]', 'promo-septiembre');
    expect(total()).toBe(leadsDeEjemplo().filter(l => l.utmCampana === 'promo-septiembre').length);
  });

  it('sin leads con campaña no se enseña el filtro de campaña', async () => {
    await montar(leadsDeEjemplo().map(lead => ({ ...lead, utmCampana: null })));
    expect(raiz().querySelector('[data-filtro-campana]')).toBeNull();
  });

  it('«Llegó»: hoy, últimos 7 días, últimos 30 días y todos', async () => {
    const ahora = Date.now();
    const dia = 86_400_000;
    // 2 de hoy, 3 de hace 3 días, 4 de hace 20 días y el resto de hace 60.
    const atras = (i: number): number => (i < 2 ? 0 : i < 5 ? 3 : i < 9 ? 20 : 60);
    await montar(leadsDeEjemplo().map((lead, i) => ({ ...lead, creadoEn: new Date(ahora - atras(i) * dia).toISOString() })));
    pulsar('[data-filtro-estado="todos"]');
    const opciones = opcionesDelSelector(raiz(), '[data-filtro-llegada]').map(o => o.texto);
    expect(opciones).toEqual(['Hoy', 'Últimos 7 días', 'Últimos 30 días', 'Todos']);
    elegir('[data-filtro-llegada]', 'hoy');
    expect(total()).toBe(2);
    elegir('[data-filtro-llegada]', '7');
    expect(total()).toBe(5);
    elegir('[data-filtro-llegada]', '30');
    expect(total()).toBe(9);
    elegir('[data-filtro-llegada]', 'todos');
    expect(total()).toBe(TOTAL);
  });

  it('tratamiento y quién responde solo aparecen con conversaciones sincronizadas; la etapa, siempre que algún lead tenga pipeline', async () => {
    await montar();
    expect(raiz().querySelector('[data-filtro-etapa]')).not.toBeNull();
    expect(raiz().querySelector('[data-filtro-tratamiento]')).not.toBeNull();
    expect(raiz().querySelector('[data-filtro-responde]')).not.toBeNull();
    TestBed.resetTestingModule();

    // Sin ningún lead con conversación (en local no hay Chatwoot).
    await montar(leadsDeEjemplo().map(lead => ({ ...lead, conversacion: null })));
    expect(raiz().querySelector('[data-filtro-etapa]')).not.toBeNull();
    expect(raiz().querySelector('[data-filtro-tratamiento]')).toBeNull();
    expect(raiz().querySelector('[data-filtro-responde]')).toBeNull();
    TestBed.resetTestingModule();

    // Con la sincronización apagada tampoco, aunque quede alguna conversación vieja.
    await montar(leadsDeEjemplo(), { configurado: false });
    expect(raiz().querySelector('[data-filtro-tratamiento]')).toBeNull();
  });

  // ── Línea de WhatsApp ──────────────────────────────────────

  it('cada tarjeta dice por qué línea escribió y «Línea» filtra en el servidor (también a quien escribió por varias)', async () => {
    const lineas: Record<number, { id: number; nombre: string }[]> = {
      30: [{ id: 10, nombre: 'PXNDX' }, { id: 6, nombre: 'Línea 304' }],
      28: [{ id: 6, nombre: 'Línea 304' }],
      26: [{ id: 8, nombre: 'UVA' }, { id: 10, nombre: 'PXNDX' }, { id: 6, nombre: 'Línea 304' }],
    };
    await montar(
      leadsDeEjemplo().map((lead, i) => {
        const n = i + 1;
        return lead.conversacion ? { ...lead, conversacion: { ...lead.conversacion, lineas: lineas[n] ?? [{ id: 6, nombre: 'Línea 304' }] } } : lead;
      }),
    );
    const chips = (n: number) => [...tarjetaDe(n).querySelectorAll('[data-linea]')].map(e => e.textContent?.trim());
    expect(chips(30)).toEqual(['PXNDX', 'Línea 304']);
    // Más de dos: las dos primeras y «+1», con el resto en el título.
    expect(chips(26)).toEqual(['UVA', 'PXNDX']);
    expect(tarjetaDe(26).querySelector('[data-linea-mas]')?.textContent?.trim()).toBe('+1');
    expect(tarjetaDe(29).querySelector('[data-linea]')).toBeNull();

    expect(opcionesDelSelector(raiz(), '[data-filtro-linea]').map(o => o.texto)).toEqual(['Todas', 'Línea 304', 'PXNDX', 'UVA']);
    elegir('[data-filtro-linea]', '10');
    await fixture.whenStable();
    fixture.detectChanges();
    expect(pedirLeads.calls.mostRecent().args[0].linea).toBe('10');
    expect(total()).toBe(2);
    componente().limpiarFiltros();
    fixture.detectChanges();
    expect(componente().filtroLinea()).toBe('');
  });

  // ── Etapa del pipeline ─────────────────────────────────────

  it('el filtro «Etapa» lista las etapas que tienen los leads, y filtrar por «Potencial» deja esos leads', async () => {
    await montar();
    pulsar('[data-filtro-estado="todos"]');
    const opciones = opcionesDelSelector(raiz(), '[data-filtro-etapa]').map(o => [o.valor, o.texto]);
    expect(opciones).toEqual([
      ['', 'Todas'],
      ['e-general', 'General'],
      ['e-potencial', 'Potencial'],
    ]);
    elegir('[data-filtro-etapa]', 'e-potencial');
    expect(total()).toBe(leadsDeEjemplo().filter(l => l.pipeline?.etapaId === 'e-potencial').length);
    tarjetas().forEach(t => expect(texto(t, '[data-etapa]')).toBe('Potencial'));
    expect(componente().hayFiltros()).toBeTrue();
    pulsar('[data-quitar-filtros]');
    expect(componente().filtroEtapa()).toBe('');
    expect(total()).toBe(TOTAL);
  });

  it('la etapa lleva el color de su etapa en un punto y, en el título, el pipeline', async () => {
    await montar();
    const dato = tarjetaDe(30).querySelector<HTMLElement>('[data-etapa]')!;
    expect(dato.getAttribute('title')).toBe('Contact center [EJEMPLO] · Potencial');
    const etapa = dato.querySelector<HTMLElement>('.etapa')!;
    expect(etapa.style.getPropertyValue('--color-etapa')).toBe('#16a34a');
    expect(etapa.querySelector('.etapa__punto')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('dice que es la etapa del pipeline y, con un cupo apartado por la IA, que falta confirmarlo', async () => {
    await montar(leadsDeEjemplo().map(lead => (lead.id === 'l-30' ? { ...lead, cupoApartado: true } : lead)));
    const conCupo = tarjetaDe(30).querySelector<HTMLElement>('[data-etapa] [data-cupo-apartado]');
    expect(conCupo?.textContent?.trim()).toBe('Cupo apartado por la IA, falta confirmar');
    expect(raiz().querySelectorAll('[data-cupo-apartado]').length).toBe(1);
    expect(tarjetaDe(30).querySelector('[data-etapa]')!.closest('.dato')!.querySelector('dt')!.textContent!.trim()).toBe('Etapa del pipeline');
  });

  it('un lead sin pipeline no pinta «Etapa» (un «—» en todas las tarjetas no decía nada)', async () => {
    await montar(leadsDeEjemplo().map(lead => ({ ...lead, pipeline: null })));
    expect(tarjetaDe(30).querySelector('[data-etapa]')).toBeNull();
    expect(tarjetaDe(30).textContent).not.toContain('Etapa');
  });

  it('en Leads ya no aparece el embudo de la conversación (Saludo, Información, Agendar, Pago, Cita)', async () => {
    await montar();
    pulsar('[data-filtro-estado="todos"]');
    const pantalla = raiz().textContent ?? '';
    for (const paso of ['Saludo', 'Información', 'Agendar', 'Pago', 'Cita']) {
      expect(pantalla).withContext(paso).not.toMatch(new RegExp(`\\b${paso}\\b`));
    }
  });

  it('con solo lead:leer se ven la etapa, su filtro y las tres vistas: un permiso por módulo', async () => {
    await montar(leadsDeEjemplo(), { permisos: ['lead:leer'] });
    expect(raiz().querySelector('[data-filtro-etapa]')).not.toBeNull();
    expect(texto(tarjetaDe(30), '[data-etapa]')).toBe('Potencial');
    expect(raiz().querySelectorAll('[data-vistas] [data-vista]').length).toBe(3);
    expect(componente().vista()).toBe('lista');
  });

  it('sin ningún lead en un pipeline no se ofrece el filtro «Etapa»', async () => {
    await montar(leadsDeEjemplo().map(lead => ({ ...lead, pipeline: null })));
    expect(raiz().querySelector('[data-filtro-etapa]')).toBeNull();
  });

  it('«Quitar filtros» limpia todos los filtros', async () => {
    await montar();
    await escribir('lead');
    pulsar(`[data-filtro-canal="${CANALES[0]}"]`);
    elegir('[data-filtro-llegada]', '30');
    expect(componente().hayFiltros()).toBeTrue();
    pulsar('[data-quitar-filtros]');
    expect(componente().hayFiltros()).toBeFalse();
    expect(componente().busqueda()).toBe('');
    expect(componente().filtroCanal()).toBe('');
    expect(componente().filtroLlegada()).toBe('todos');
  });

  it('sin botón «Actualizar»: cuando Chatwoot trae algo nuevo, la lista se vuelve a pedir sola', async () => {
    await montar();
    expect(pedirLeads).toHaveBeenCalledTimes(1);
    expect(raiz().textContent).not.toContain('Actualizar');
    cambios.next(2);
    expect(pedirLeads).toHaveBeenCalledTimes(2);
  });
});

describe('leads · funciones de filtro', () => {
  it('«Llegó» usa el día del negocio, no el del navegador', () => {
    // 04:30 UTC son las 23:30 en hora del negocio.
    expect(diasDesdeLlegada('2026-11-14T04:30:00.000Z', '2026-11-13')).toBe(0);
    expect(diasDesdeLlegada('2026-11-14T04:30:00.000Z', '2026-11-14')).toBe(1);
    expect(llegoEn('2026-11-14T04:30:00.000Z', 'hoy', '2026-11-14')).toBeFalse();
    expect(llegoEn('2026-11-08T15:00:00.000Z', '7', '2026-11-14')).toBeTrue();
    expect(llegoEn('2026-11-07T15:00:00.000Z', '7', '2026-11-14')).toBeFalse();
    expect(llegoEn('2026-10-16T15:00:00.000Z', '30', '2026-11-14')).toBeTrue();
    expect(llegoEn('2026-10-15T15:00:00.000Z', '30', '2026-11-14')).toBeFalse();
    expect(llegoEn('2020-01-01T00:00:00.000Z', 'todos', '2026-11-14')).toBeTrue();
  });

  it('la búsqueda mira nombre, notas y celular (este con 3 dígitos o más)', () => {
    const lead = { nombre: 'María [EJEMPLO]', telefono: '+573001234567', notas: 'Quiero asesoría' };
    expect(coincideBusqueda(lead, 'maria', '')).toBeTrue();
    expect(coincideBusqueda(lead, 'asesoria', '')).toBeTrue();
    expect(coincideBusqueda(lead, '4567', '4567')).toBeTrue();
    expect(coincideBusqueda(lead, '45', '45')).toBeFalse();
    expect(coincideBusqueda({ ...lead, notas: null }, 'asesoria', '')).toBeFalse();
  });
});

describe('origen-lead · rótulos de origen y campaña', () => {
  it('usa los rótulos del panel y los que faltaban, y no inventa nombres', () => {
    expect(nombreOrigen('organico')).toBe('Orgánico');
    expect(nombreOrigen('referido')).toBe('Referido');
    expect(nombreOrigen('facebook_ads')).toBe('Anuncios de Facebook');
    expect(nombreOrigen('presencial')).toBe('En el local');
    expect(nombreOrigen('meta_ads')).not.toBe('meta_ads');
    expect(nombreOrigen('instagram_bio')).not.toBe('instagram_bio');
    expect(nombreOrigen('tiktok_ads')).toBe('tiktok_ads');
    expect(nombreOrigen('')).toBe('—');
  });

  it('la campaña solo se formatea: guiones a espacios y mayúscula inicial', () => {
    expect(nombreCampana('promo-septiembre')).toBe('Promo septiembre');
    expect(nombreCampana(null)).toBe('');
  });
});
