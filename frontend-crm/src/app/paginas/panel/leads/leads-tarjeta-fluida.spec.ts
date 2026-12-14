import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { NEVER, of } from 'rxjs';
import type { CodigoPermiso, ConsultaLeads, LeadConConversacion, ListaLeadsConSincronizacion, TotalesLeads } from '@bizzgrowth-crm/contratos';
import { LeadsService } from '../../../core/shared/services/leads.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { esCelular, telefonoLegible } from '../../../core/shared/utilidades/formato';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { paginaLeadsSimulada } from './api-leads-simulada';
import { coincideBusqueda } from './busqueda-lead';
import { telefonoLocal } from './editar-lead.component';
import { ESPERA_BUSQUEDA_MS, LeadsComponent } from './leads.component';

/**
 * captura de producción de «Leads y ventas › Leads» a ~1900 px con 4 columnas.
 * - El pie de la tarjeta no cabía: «Convertir» se salía hacia la tarjeta vecina y la papelera pisaba «Ver ficha».
 * - «Todos 1000» y «Nuevos 1000» con 2.844 leads: los contadores salían del largo de la lista, que llega con tope.
 * - Un lead sin celular enseñaba «chatwoot:3775» (la identidad interna de Chatwoot).
 * - «Responde: La IA y una asesora · Lina» junto a «Sin asesora» en el pie, sin decir que son dos cosas distintas.
 * Los datos son inventados.
 */

const BASE: LeadConConversacion = {
  id: 'l-1',
  nombre: 'Cliente [EJEMPLO]',
  telefono: '+573000000000',
  canal: 'whatsapp',
  estado: 'nuevo',
  clienteId: null,
  notas: null,
  utmOrigen: 'organico',
  utmCampana: null,
  asignadoA: null,
  servicioInteresId: null,
  creadoEn: '2026-11-07T12:00:00.000Z',
  conversacion: null,
  pipeline: null,
};

/** Como la tarjeta de la captura: sin celular, con conversación en la que escribió Lina y sin asesora a cargo. */
const COMO_PRODUCCION: LeadConConversacion = {
  ...BASE,
  id: 'l-2',
  nombre: 'María de los Ángeles Fernández-Valderrama [EJEMPLO]',
  telefono: 'chatwoot:3775',
  canal: 'instagram',
  creadoEn: '2026-11-08T12:00:00.000Z',
  conversacion: {
    conversaciones: 1,
    abiertas: 1,
    ultimaActividad: '2026-11-18T12:00:00.000Z',
    etapa: 'informacion',
    tratamiento: 'consultoria-estrategica',
    responde: 'ambos',
    asesoras: ['Lina'],
    etiquetas: [],
  },
  pipeline: { pipelineId: 'p-1', pipelineNombre: 'Ventas', etapaId: 'e-1', etapaNombre: 'Clientes', color: '#2e7d32' },
};

/** Con asesora a cargo y un nombre largo: es el texto que cede con «…». */
const CON_ASESORA: LeadConConversacion = {
  ...BASE,
  id: 'l-3',
  telefono: '+573001112233',
  creadoEn: '2026-11-09T12:00:00.000Z',
  asignadoA: { id: 'u-9', nombre: 'Lina María Restrepo Villavicencio Montenegro' },
};

const SINCRONIZACION = {
  configurado: true,
  disponible: true,
  ultimaSincronizacion: null,
  version: 0,
  conversaciones: 1,
  bandejas: [],
  error: null,
  cuentaChatwoot: null,
};

/** Sin filtros el servidor cuenta toda la cuenta (los totales de la base); con alguno, lo que lo pasa. */
function conteosDe(totales: TotalesLeads, filtrados: TotalesLeads, consulta: ConsultaLeads): TotalesLeads {
  const conFiltros = Boolean(consulta.q || consulta.canal || consulta.campana || (consulta.llegada && consulta.llegada !== 'todos') || consulta.etapa);
  return conFiltros ? filtrados : totales;
}

describe('LeadsComponent · tarjeta que se acomoda a su ancho y datos de la tarjeta', () => {
  let fixture: ComponentFixture<LeadsComponent>;

  async function montar(respuesta: ListaLeadsConSincronizacion, permisos: CodigoPermiso[] = ['lead:leer', 'lead:eliminar']): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [LeadsComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        // la página la corta el servidor; aquí, la misma función que usa el backend. `totales`, si la prueba los da.
        {
          provide: WhatsappService,
          useValue: {
            paginaLeads: (consulta: ConsultaLeads) => {
              const pagina = paginaLeadsSimulada(respuesta.items, consulta, respuesta.sincronizacion.configurado);
              return of(respuesta.totales ? { ...pagina, totales: respuesta.totales, conteos: conteosDe(respuesta.totales, pagina.conteos, consulta) } : pagina);
            },
            cambios: () => NEVER,
          },
        },
        { provide: LeadsService, useValue: { eliminar: jasmine.createSpy('eliminar') } },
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
  const tarjeta = (id: string) =>
    Array.from(raiz().querySelectorAll<HTMLElement>('[data-tarjeta-lead]')).find(t => t.getAttribute('aria-labelledby') === `lead-${id}`)!;
  const lista = (items: LeadConConversacion[], totales?: ListaLeadsConSincronizacion['totales']): ListaLeadsConSincronizacion =>
    totales ? { items, sincronizacion: SINCRONIZACION, totales } : { items, sincronizacion: SINCRONIZACION };

  function anchoDeLaLista(px: number): void {
    raiz().style.display = 'block';
    raiz().style.width = `${px}px`;
    fixture.detectChanges();
  }

  /** Las cajas de los controles del pie, dentro de la tarjeta y sin pisarse. */
  function revisarPie(t: HTMLElement, contexto: string): DOMRect[] {
    const caja = t.getBoundingClientRect();
    const controles = Array.from(t.querySelectorAll<HTMLElement>('footer > button, footer > [data-asesora]'));
    const cajas = controles.map(c => c.getBoundingClientRect());
    controles.forEach((c, i) => {
      const r = cajas[i];
      const quien = `${contexto} · ${c.dataset.accion ?? 'asesora'}`;
      expect(r.left).withContext(quien).toBeGreaterThanOrEqual(caja.left - 0.5);
      expect(r.right).withContext(quien).toBeLessThanOrEqual(caja.right + 0.5);
      // Una sola línea: un botón que parte su texto letra a letra crece hacia abajo.
      expect(r.height).withContext(`${quien} (alto)`).toBeLessThan(56);
      for (let j = i + 1; j < cajas.length; j++) {
        const o = cajas[j];
        const pisa = r.left < o.right - 0.5 && o.left < r.right - 0.5 && r.top < o.bottom - 0.5 && o.top < r.bottom - 0.5;
        expect(pisa).withContext(`${quien} pisa a ${controles[j].dataset.accion ?? 'asesora'}`).toBeFalse();
      }
    });
    return cajas;
  }

  it('el pie cabe en la tarjeta, sin solaparse, de 288 a 1200 px de lista y de 1 a 4 columnas', async () => {
    await montar(lista([BASE, COMO_PRODUCCION, CON_ASESORA]));
    // 288: celular de 320 px; 360/390: celulares; 700: dos columnas; 1000: tres; 1500: cuatro (la captura).
    for (const ancho of [288, 360, 390, 520, 700, 1000, 1500]) {
      anchoDeLaLista(ancho);
      for (const lead of [BASE, COMO_PRODUCCION, CON_ASESORA]) {
        const t = tarjeta(lead.id);
        expect(t.querySelectorAll('footer button').length).withContext(`${ancho}`).toBe(4);
        revisarPie(t, `${ancho} px · ${lead.id}`);
      }
    }
  });

  // QA #14: «Ver ficha» y la asesora quedaban desalineadas, y «Convertir» con la papelera en una fila aparte.
  it('en una tarjeta angosta: la asesora arriba, alineada con «Ver ficha»; «Ver ficha», «Convertir» y la papelera en una fila; en una ancha, todo en una', async () => {
    await montar(lista([CON_ASESORA]));
    anchoDeLaLista(320); // una columna de 20rem: angosta
    let [ver, asesora, convertir, eliminar] = revisarPie(tarjeta('l-3'), '320');
    expect(asesora.bottom).toBeLessThanOrEqual(ver.top + 1);
    expect(Math.abs(asesora.left - ver.left)).withContext('mismo borde izquierdo').toBeLessThan(2);
    for (const otra of [convertir, eliminar]) expect(Math.abs(otra.top + otra.height / 2 - (ver.top + ver.height / 2))).toBeLessThan(8);
    expect(convertir.left).toBeGreaterThan(ver.right - 1);

    anchoDeLaLista(288); // celular de 320 px: «Convertir» a lo ancho con la papelera, debajo de «Ver ficha»
    [ver, asesora, convertir, eliminar] = revisarPie(tarjeta('l-3'), '288');
    expect(convertir.top).toBeGreaterThan(ver.bottom - 1);
    expect(Math.abs(convertir.top - eliminar.top)).toBeLessThan(8);
    expect(convertir.width).toBeGreaterThan(tarjeta('l-3').getBoundingClientRect().width / 2);

    anchoDeLaLista(560); // una columna de 35rem: ancha
    [ver, asesora, convertir, eliminar] = revisarPie(tarjeta('l-3'), '560');
    for (const otra of [asesora, convertir, eliminar]) expect(Math.abs(otra.top + otra.height / 2 - (ver.top + ver.height / 2))).toBeLessThan(8);
  });

  it('el nombre largo de la asesora a cargo cede con «…» y se lee entero en el tooltip, no letra a letra', async () => {
    await montar(lista([CON_ASESORA]));
    anchoDeLaLista(288);
    const texto = tarjeta('l-3').querySelector<HTMLElement>('[data-accion="asignar"] .tarjeta__asesora-texto')!;
    expect(texto.textContent?.trim()).toBe('A cargo: Lina María Restrepo Villavicencio Montenegro');
    const estilo = getComputedStyle(texto);
    expect(estilo.textOverflow).toBe('ellipsis');
    expect(estilo.whiteSpace).toBe('nowrap');
  });

  it('sin «Convertir» (lead convertido) el pie va en una fila, sin huecos', async () => {
    await montar(lista([{ ...CON_ASESORA, estado: 'convertido' }]));
    anchoDeLaLista(320);
    const t = tarjeta('l-3');
    expect(t.querySelector('[data-accion="convertir"]')).toBeNull();
    const cajas = revisarPie(t, 'convertido');
    expect(cajas.length).toBe(3); // «Ver ficha», la asesora (solo el nombre: ya no se reasigna) y la papelera
    // QA #14: la asesora puede ir arriba; los botones («Ver ficha» y la papelera) van en una fila.
    const [ver, , eliminar] = cajas;
    const centro = (r: DOMRect) => r.top + r.height / 2;
    expect(Math.abs(centro(eliminar) - centro(ver))).toBeLessThan(8);
  });

  // los contadores son los que manda el servidor, que cuenta todos los leads de la cuenta; ya no hay «lista
  // cortada» (ni su aviso): buscar y filtrar miran todos los leads, no los 5.000 más recientes.
  it('los contadores de estado son los del servidor (toda la cuenta) y no hay aviso de lista cortada', async () => {
    await montar(lista([BASE, COMO_PRODUCCION, CON_ASESORA], { todos: 2844, porEstado: { nuevo: 2840, en_atencion: 1, convertido: 2, perdido: 1 } }));
    const c = fixture.componentInstance;
    expect(c.contar('todos')).toBe(2844);
    expect(c.contar('nuevo')).toBe(2840);
    expect(c.contar('convertido')).toBe(2);
    const chip = raiz().querySelector('[data-filtro-estado="todos"] .estado__conteo');
    expect(chip?.textContent?.trim()).toBe('2844');
    expect(raiz().querySelector('[data-lista-cortada]')).toBeNull();

    // Con un filtro, lo que lo pasa (lo cuenta el servidor cuando se deja de teclear).
    c.buscar('maría de los');
    await new Promise(fin => setTimeout(fin, ESPERA_BUSQUEDA_MS + 20));
    fixture.detectChanges();
    expect(c.contar('todos')).toBe(1);
  });

  it('un lead sin celular dice «Sin celular» y nunca la identidad interna chatwoot:<id>', async () => {
    await montar(lista([COMO_PRODUCCION]));
    const t = tarjeta('l-2');
    const linea = t.querySelector<HTMLElement>('[data-telefono]')!;
    expect(linea.textContent).toContain('Sin celular');
    expect(linea.classList).toContain('tarjeta__telefono--sin');
    expect(t.textContent).not.toContain('chatwoot');
    expect(t.textContent).not.toContain('3775');
  });

  it('«Escribió: Lina» (quién escribió en WhatsApp) y «Sin asesora a cargo» (asignadoA del CRM) se leen como dos cosas', async () => {
    await montar(lista([COMO_PRODUCCION, CON_ASESORA]));
    const produccion = tarjeta('l-2');
    expect(produccion.querySelector('[data-responde]')?.textContent).toContain('La IA y una asesora');
    expect(produccion.querySelector('[data-escribio]')?.textContent?.trim()).toBe('Escribió: Lina');
    expect(produccion.querySelector('[data-accion="asignar"] .tarjeta__asesora-texto')?.textContent?.trim()).toBe('Sin asesora a cargo');
    expect(tarjeta('l-3').querySelector('[data-accion="asignar"] .tarjeta__asesora-texto')?.textContent?.trim()).toBe(
      'A cargo: Lina María Restrepo Villavicencio Montenegro',
    );
  });

  it('sin permiso de asignar, la asesora a cargo se lee igual («A cargo: …»)', async () => {
    await montar(lista([CON_ASESORA]), []);
    expect(tarjeta('l-3').querySelector('[data-asesora]')?.textContent?.trim()).toBe('A cargo: Lina María Restrepo Villavicencio Montenegro');
  });
});

describe('celular: la identidad interna no es un número', () => {
  it('telefonoLegible y esCelular', () => {
    expect(telefonoLegible('+573001234567')).toBe('300 123 4567');
    expect(telefonoLegible('chatwoot:3775')).toBe('Sin celular');
    expect(telefonoLegible('')).toBe('Sin celular');
    expect(esCelular('chatwoot:3775')).toBeFalse();
    expect(esCelular('+57 (300) 123-4567')).toBeTrue();
  });

  it('buscar «377» no encuentra a quien no tiene celular, y editar no rellena el campo con esas cifras', () => {
    expect(coincideBusqueda({ nombre: 'Ana', notas: null, telefono: 'chatwoot:3775' }, '377', '377')).toBeFalse();
    expect(coincideBusqueda({ nombre: 'Ana', notas: null, telefono: '+573775000000' }, '377', '377')).toBeTrue();
    expect(telefonoLocal('chatwoot:3775')).toBe('');
    expect(telefonoLocal('+573001234567')).toBe('3001234567');
  });
});
