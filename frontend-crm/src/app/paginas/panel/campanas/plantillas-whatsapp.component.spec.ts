import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import type { ListaPlantillasWhatsapp, PlantillaWhatsappVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { PlantillasWhatsappComponent } from './plantillas-whatsapp.component';
import { PlantillasWhatsappService } from './plantillas-whatsapp.service';

/**
 * la categoría se ve en cada plantilla; con `MEJORAS_PLANTILLAS_META`
 * apagado, «Enviar a Meta para revisión» y «Sincronizar» se ven
 * deshabilitados con el motivo, y pulsarlos no llama al servidor.
 */

const BORRADOR: PlantillaWhatsappVista = {
  id: 'p-1',
  nombre: 'reagendar_asesoria',
  categoria: 'marketing',
  categoriaMeta: null,
  idioma: 'es',
  cuerpo: 'Hola {{1}}, ¿reagendamos tu asesoría?',
  ejemplos: ['Nombre'],
  descripcion: null,
  estado: 'borrador',
  estadoMeta: null,
  motivoMeta: null,
  metaId: null,
  enviadaEn: null,
  sincronizadaEn: null,
  creadaPor: 'Autora',
  creadaEn: '2026-10-22T15:00:00.000Z',
  esEjemplo: false,
};

const APAGADO = 'El envío a Meta está apagado (MEJORAS_PLANTILLAS_META vacío o 0).';

function lista(items: PlantillaWhatsappVista[], motivo: string | null): ListaPlantillasWhatsapp {
  return { items, meta: { encendido: motivo === null, configurado: motivo === null, motivo, variable: 'MEJORAS_PLANTILLAS_META' } };
}

describe('PlantillasWhatsappComponent · categoría visible y Meta apagada', () => {
  let fixture: ComponentFixture<PlantillasWhatsappComponent>;
  // Espías sueltos (regla unbound-method del linter).
  let enviarAMeta: jasmine.Spy;
  let sincronizar: jasmine.Spy;

  async function montar(respuesta: ListaPlantillasWhatsapp): Promise<void> {
    enviarAMeta = jasmine.createSpy('enviarAMeta').and.returnValue(of(BORRADOR));
    sincronizar = jasmine.createSpy('sincronizar');
    const servicio = { listar: () => of(respuesta), enviarAMeta, sincronizar, crear: jasmine.createSpy('crear') };
    await TestBed.configureTestingModule({
      imports: [PlantillasWhatsappComponent],
      providers: [
        provideNoopAnimations(),
        { provide: PlantillasWhatsappService, useValue: servicio },
        { provide: SesionService, useValue: { puede: () => true } },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'aviso', 'error']) },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(PlantillasWhatsappComponent);
    fixture.detectChanges();
  }

  const el = (selector: string) => (fixture.nativeElement as HTMLElement).querySelector(selector);

  it('muestra la categoría y el estado, sin costo por mensaje (sin marcadores)', async () => {
    await montar(lista([BORRADOR], APAGADO));
    expect(el('[data-prueba="categoria"]')?.textContent?.trim()).toBe('Marketing');
    expect(el('[data-prueba="costo"]')).toBeNull();
    expect((fixture.nativeElement as HTMLElement).textContent ?? '').not.toMatch(/costo|tarifa|cuesta/i);
  });

  it('apagado: el botón se ve deshabilitado con el motivo y no llama al servidor', async () => {
    await montar(lista([BORRADOR], APAGADO));
    const boton = el('[data-prueba="enviar-a-meta"]') as HTMLButtonElement;
    expect(boton.disabled).toBeTrue();
    expect(el('[data-prueba="motivo-no-enviar"]')?.textContent).toContain('MEJORAS_PLANTILLAS_META');
    expect(el('[data-prueba="meta-apagado"]')?.textContent).toContain('apagado');
    expect((el('[data-prueba="sincronizar"]') as HTMLButtonElement).disabled).toBeTrue();

    fixture.componentInstance.enviar(BORRADOR);
    fixture.componentInstance.sincronizar();
    expect(enviarAMeta).not.toHaveBeenCalled();
    expect(sincronizar).not.toHaveBeenCalled();
  });

  it('encendido: el borrador se puede enviar; una de ejemplo, nunca', async () => {
    const ejemplo = { ...BORRADOR, id: 'p-2', nombre: 'ejemplo_recordatorio_asesoria', esEjemplo: true };
    await montar(lista([BORRADOR, ejemplo], null));
    const botones = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('[data-prueba="enviar-a-meta"]');
    expect(botones[0]?.disabled).toBeFalse();
    expect(botones[1]?.disabled).toBeTrue();
    // la marca de ejemplo en palabras llanas, sin «[EJEMPLO]».
    const marcas = (fixture.nativeElement as HTMLElement).querySelectorAll('[data-prueba="ejemplo"]');
    expect(marcas.length).toBe(1);
    expect(marcas[0]?.textContent?.trim()).toBe('De ejemplo');
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('[EJEMPLO]');
    fixture.componentInstance.enviar(BORRADOR);
    expect(enviarAMeta).toHaveBeenCalledOnceWith('p-1', false);
  });

  it('con «dosis», la tarjeta enseña la línea y «Enviar a Meta» pide la casilla; un precio no da aviso', async () => {
    const aviso = 'Este texto menciona «dosis». Revísalo antes de aprobar: los mensajes de campaña no deberían dar indicaciones delicadas.';
    const conDosis = { ...BORRADOR, cuerpo: 'Hola {{1}}, ajustamos la dosis en tu control.', avisos: [{ tipo: 'indicacion_dosis' as const, regla: 'dosis', fragmento: 'dosis', texto: aviso }] };
    const conPrecio = { ...BORRADOR, id: 'p-3', nombre: 'plan_premium', cuerpo: 'Plan premium en $1.700.000, asesoría sin costo', avisos: [] };
    await montar(lista([conDosis, conPrecio], null));
    const lineas = (fixture.nativeElement as HTMLElement).querySelectorAll('[data-prueba="aviso-contenido"]');
    expect(lineas.length).toBe(1);
    expect(lineas[0]?.textContent?.trim()).toBe(aviso);
    const abrir = spyOn((fixture.componentInstance as unknown as { dialogo: { open: (...a: unknown[]) => unknown } }).dialogo, 'open').and.returnValue({ afterClosed: () => of(true) });
    fixture.componentInstance.enviar(conDosis);
    const datos = (abrir.calls.mostRecent().args[1] as { data: { avisos: string[]; casilla: string } }).data;
    expect(datos.avisos).toEqual([aviso]);
    expect(datos.casilla).toBe('Lo revisé, apruebo el texto así');
    expect(enviarAMeta).toHaveBeenCalledOnceWith('p-1', true);
    enviarAMeta.calls.reset();
    abrir.calls.reset();
    fixture.componentInstance.enviar(conPrecio);
    expect(abrir).not.toHaveBeenCalled();
    expect(enviarAMeta).toHaveBeenCalledOnceWith('p-3', false);
  });

  it('si Meta la clasificó distinto, se ve al lado de la pedida', async () => {
    await montar(lista([{ ...BORRADOR, categoria: 'utility', categoriaMeta: 'marketing', estado: 'aprobada' }], null));
    expect(el('[data-prueba="categoria"]')?.textContent?.trim()).toBe('Utilidad');
    expect(el('[data-prueba="categoria-meta"]')?.textContent).toContain('Marketing');
  });

  it('dice qué es una plantilla y una ya enviada a Meta no muestra el botón deshabilitado', async () => {
    await montar(lista([{ ...BORRADOR, estado: 'aprobada' }], null));
    expect(el('[data-prueba="intro-plantillas"]')?.textContent).toContain('no le envía nada a nadie');
    expect(el('[data-prueba="enviar-a-meta"]')).toBeNull();
  });

  // QA: la misma plantilla en dos líneas se veía dos veces y con «Línea (bandeja 4)».
  it('una fila por plantilla con el nombre de sus líneas, sin «bandeja»; busca y pagina', async () => {
    const enLa300 = { ...BORRADOR, id: 'a-4', nombre: 'dd_autorizacion_novedades_v1', estado: 'aprobada' as const, origen: 'meta' as const, metaId: '1', bandejaOrigen: '4', lineaNombre: 'WhatsApp 300' };
    const enLa304 = { ...enLa300, id: 'a-6', bandejaOrigen: '6', lineaNombre: 'WhatsApp 304' };
    const muchas = Array.from({ length: 12 }, (_, i) => ({ ...BORRADOR, id: `b-${i}`, nombre: `borrador_${i}` }));
    await montar(lista([enLa300, enLa304, ...muchas], null));
    const raiz = fixture.nativeElement as HTMLElement;
    expect(raiz.querySelectorAll('[data-prueba="plantilla-dd_autorizacion_novedades_v1"]').length).toBe(1);
    const lineas = [...raiz.querySelectorAll('[data-prueba="plantilla-dd_autorizacion_novedades_v1"] [data-prueba="linea"]')].map(n => n.textContent?.trim());
    expect(lineas).toEqual(['WhatsApp 300', 'WhatsApp 304']);
    expect(raiz.textContent ?? '').not.toMatch(/bandeja \d/i);
    // 13 filas: 10 en la primera página y la paginación.
    expect(raiz.querySelectorAll('li.plantilla').length).toBe(10);
    expect(raiz.querySelector('[data-paginacion]')).not.toBeNull();
    fixture.componentInstance.lista.busqueda.set('autorizacion');
    fixture.detectChanges();
    expect(raiz.querySelectorAll('li.plantilla').length).toBe(1);
  });

  it('solo un borrador del CRM se edita; las de Meta, no', async () => {
    await montar(lista([BORRADOR], null));
    const c = fixture.componentInstance;
    expect(c.sePuedeEditar(BORRADOR)).toBeTrue();
    expect(c.sePuedeEditar({ ...BORRADOR, estado: 'aprobada' })).toBeFalse();
    expect(c.sePuedeEditar({ ...BORRADOR, origen: 'meta' })).toBeFalse();
    expect(c.sePuedeEditar({ ...BORRADOR, esEjemplo: true })).toBeFalse();
  });
});
