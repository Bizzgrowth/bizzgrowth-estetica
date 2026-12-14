import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { of, throwError } from 'rxjs';
import type { ExportacionYaGestionado, MarcaYaGestionado, VistaYaGestionado } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { YaGestionadosComponent } from './ya-gestionados.component';
import { YaGestionadosService } from './ya-gestionados.service';
import { elegirOpcion } from '../../../core/shared/components/selector/selector.testing';

/**
 * E-P3X: la pestaña «Ya gestionados» de Campañas. La
 * lista con filtro, «Revertir» con justificación, «Marcar a mano» buscando
 * por teléfono y «Descargar la lista», que guarda el archivo tal cual y enseña
 * su SHA-256. Datos sintéticos.
 */

const SHA = 'a'.repeat(64);

function marca(parcial: Partial<MarcaYaGestionado> = {}): MarcaYaGestionado {
  return {
    id: 'm-1',
    tipo: 'lead',
    personaId: 'l-1',
    nombre: 'Rosa',
    origen: 'automatico',
    evento: 'primera_respuesta',
    eventoEn: '2026-10-26T15:04:05.000Z',
    estado: 'vigente',
    justificacion: null,
    marcadaPor: null,
    marcadaEn: '2026-10-26T15:05:00.000Z',
    revertida: null,
    ...parcial,
  };
}

function vista(parcial: Partial<VistaYaGestionado> = {}): VistaYaGestionado {
  return {
    interruptor: 'apagado',
    variable: 'CRM_EXCLUSION_YA_GESTIONADO',
    vigentes: 1,
    revertidas: 0,
    items: [marca()],
    siguienteCursor: null,
    exportaciones: [],
    ...parcial,
  };
}

const ARCHIVO: ExportacionYaGestionado = {
  exportacionId: 'x-1',
  lista: 'ya_gestionado',
  nombre: 'exclusion-ya-gestionado-2026-10-27T15-00-00Z.csv',
  tipoContenido: 'text/csv; charset=utf-8',
  contenido: `telefono_sha256,correo_sha256\r\n${'b'.repeat(64)},\r\n`,
  sha256: SHA,
  bytes: 97,
  filas: 1,
  omitidas: 0,
  avisos: ['El marcado automático está apagado: la lista no recoge sola a los contactos que atiende el equipo.'],
  esquema: [],
  generadoEn: '2026-10-27T15:00:00.000Z',
};

describe('YaGestionadosComponent', () => {
  let servicio: {
    listar: jasmine.Spy;
    candidatos: jasmine.Spy;
    marcar: jasmine.Spy;
    revertir: jasmine.Spy;
    exportar: jasmine.Spy;
  };
  let abrir: jasmine.Spy;
  let notificador: { exito: jasmine.Spy; error: jasmine.Spy; aviso: jasmine.Spy };

  async function montar(opciones: { v?: VistaYaGestionado | 'falla'; puede?: boolean; texto?: string } = {}) {
    servicio = {
      listar: jasmine.createSpy('listar').and.returnValue(opciones.v === 'falla' ? throwError(() => new Error('sin red')) : of(opciones.v ?? vista())),
      candidatos: jasmine.createSpy('candidatos').and.returnValue(
        of({
          items: [
            { tipo: 'lead', id: 'l-9', nombre: 'Paula', vigente: false },
            { tipo: 'cliente', id: 'p-9', nombre: 'Paula', vigente: true },
          ],
        }),
      ),
      marcar: jasmine.createSpy('marcar').and.returnValue(of(marca({ id: 'm-9', origen: 'manual' }))),
      revertir: jasmine.createSpy('revertir').and.returnValue(of(marca({ estado: 'revertida' }))),
      exportar: jasmine.createSpy('exportar').and.returnValue(of(ARCHIVO)),
    };
    abrir = jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(opciones.texto) });
    notificador = { exito: jasmine.createSpy('exito'), error: jasmine.createSpy('error'), aviso: jasmine.createSpy('aviso') };
    TestBed.configureTestingModule({
      imports: [YaGestionadosComponent],
      providers: [
        provideNoopAnimations(),
        { provide: YaGestionadosService, useValue: servicio },
        { provide: SesionService, useValue: { puede: (permiso: string) => (permiso === 'campana:administrar' ? (opciones.puede ?? true) : true) } },
        { provide: NotificadorService, useValue: notificador },
      ],
    });
    TestBed.overrideProvider(MatDialog, { useValue: { open: abrir } });
    await TestBed.compileComponents();
    const fixture = TestBed.createComponent(YaGestionadosComponent);
    spyOn(fixture.componentInstance, 'guardarArchivo');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  const raizDe = (fixture: { nativeElement: unknown }) => fixture.nativeElement as HTMLElement;

  it('carga las vigentes y dice que el marcado automático está apagado y que lo manual funciona igual', async () => {
    const fixture = await montar();
    const raiz = raizDe(fixture);
    expect(servicio.listar).toHaveBeenCalledWith({ estado: 'vigente', origen: '', tipo: '' });
    expect(raiz.querySelector('[data-prueba="interruptor-apagado"]')).not.toBeNull();
    expect(raiz.textContent).toContain('Marcar a mano, quitar y descargar la lista funcionan igual.');
    // Qué hacer, en una línea a la vista; el nombre del ajuste del servidor no sale en la pantalla.
    expect(raiz.querySelector('[data-prueba="detalle-apagado"]')?.textContent).toContain('el marcado automático está apagado en el servidor.');
    expect(raiz.querySelector('[data-prueba="detalle-apagado"]')?.textContent).not.toMatch(/av[ií]sanos|escr[ií]benos/i);
    expect(raiz.querySelector('[data-prueba="detalles-interruptor"]')).toBeNull();
    expect(raiz.textContent).not.toContain('CRM_EXCLUSION_YA_GESTIONADO');
    expect(raiz.querySelector('[data-prueba="vigentes"]')?.textContent?.trim()).toBe('1');
    // antes del interruptor, qué es la lista y para qué sirve.
    expect(raiz.querySelector('[data-prueba="intro-ya-atendidos"]')?.textContent).toContain('ya les respondió');
    const lista = raiz.querySelector('[data-prueba="lista"]')?.textContent ?? '';
    expect(lista).toContain('Rosa (lead)');
    expect(lista).toContain('primera respuesta de una asesora');
  });

  it('encendido lo dice; y un fallo de lectura se ve con «Reintentar»', async () => {
    let fixture = await montar({ v: vista({ interruptor: 'encendido' }) });
    expect(raizDe(fixture).querySelector('[data-prueba="interruptor-encendido"]')).not.toBeNull();
    TestBed.resetTestingModule();
    fixture = await montar({ v: 'falla' });
    expect(raizDe(fixture).querySelector('[data-prueba="fallo"]')).not.toBeNull();
  });

  it('el filtro vuelve a pedir la lista con estado, origen y tipo', async () => {
    const fixture = await montar();
    const raiz = raizDe(fixture);
    const cambiar = (prueba: string, valor: string) => {
      elegirOpcion(raiz, `[data-prueba="${prueba}"]`, valor);
      fixture.detectChanges();
    };
    cambiar('filtro-estado', 'revertida');
    expect(servicio.listar).toHaveBeenCalledWith({ estado: 'revertida', origen: '', tipo: '' });
    cambiar('filtro-origen', 'manual');
    cambiar('filtro-tipo', 'cliente');
    expect(servicio.listar).toHaveBeenCalledWith({ estado: 'revertida', origen: 'manual', tipo: 'cliente' });
  });

  it('«Revertir» pide la justificación y la manda; sin justificación no hace nada', async () => {
    let fixture = await montar({ texto: 'Se marcó por error a otra persona' });
    raizDe(fixture).querySelector<HTMLButtonElement>('[data-prueba="revertir"]')!.click();
    expect(abrir).toHaveBeenCalled();
    expect(abrir.calls.mostRecent().args[1].data.minimo).toBe(5);
    expect(abrir.calls.mostRecent().args[1].data.maximo).toBe(300);
    expect(servicio.revertir).toHaveBeenCalledWith('m-1', 'Se marcó por error a otra persona');
    expect(notificador.exito).toHaveBeenCalled();
    TestBed.resetTestingModule();
    fixture = await montar({ texto: undefined });
    raizDe(fixture).querySelector<HTMLButtonElement>('[data-prueba="revertir"]')!.click();
    expect(servicio.revertir).not.toHaveBeenCalled();
  });

  it('«Marcar a mano»: busca por teléfono, ofrece «Marcar» solo a quien no está, y marca con justificación', async () => {
    const fixture = await montar({ texto: 'La atendí por teléfono hoy' });
    const raiz = raizDe(fixture);
    const entrada = raiz.querySelector<HTMLInputElement>('[data-prueba="telefono"]')!;
    entrada.value = '300 555 6677';
    entrada.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    raiz.querySelector<HTMLButtonElement>('[data-prueba="buscar"]')!.click();
    fixture.detectChanges();
    expect(servicio.candidatos).toHaveBeenCalledWith('300 555 6677');
    const candidatos = raiz.querySelector('[data-prueba="candidatos"]')?.textContent ?? '';
    expect(candidatos).toContain('Paula (lead)');
    expect(candidatos).toContain('Ya está en la lista');
    const botones = raiz.querySelectorAll<HTMLButtonElement>('[data-prueba="marcar"]');
    expect(botones.length).toBe(1);
    botones[0]!.click();
    expect(servicio.marcar).toHaveBeenCalledWith({ tipo: 'lead', id: 'l-9', justificacion: 'La atendí por teléfono hoy' });
    expect(notificador.exito).toHaveBeenCalled();
  });

  it('«Descargar la lista» guarda el archivo tal cual; la huella SHA-256 va plegada en «Detalles»', async () => {
    const fixture = await montar();
    const raiz = raizDe(fixture);
    raiz.querySelector<HTMLButtonElement>('[data-prueba="exportar"]')!.click();
    fixture.detectChanges();
    expect(servicio.exportar).toHaveBeenCalled();
    expect(fixture.componentInstance.guardarArchivo).toHaveBeenCalledOnceWith(ARCHIVO);
    expect(raiz.querySelector('[data-prueba="sha256"]')?.textContent?.trim()).toBe(SHA);
    expect(raiz.querySelector('[data-prueba="sha256"]')!.closest('details')).not.toBeNull();
    expect(raiz.querySelector('[data-prueba="resultado-exportacion"]')?.textContent).toContain('marcado automático está apagado');
    // A la vista, sin palabras técnicas: ni «hash» ni «SHA-256» fuera de «Detalles».
    const aLaVista = Array.from(raiz.querySelectorAll('[data-prueba="ya-gestionados"] > *'))
      .filter(nodo => nodo.tagName !== 'DETAILS')
      .map(nodo => {
        const copia = nodo.cloneNode(true) as HTMLElement;
        copia.querySelectorAll('details').forEach(d => d.remove());
        return copia.textContent ?? '';
      })
      .join(' ');
    expect(aLaVista).not.toMatch(/hash|SHA-256/i);
    expect(raiz.querySelector('[data-prueba="exportar"]')?.textContent).toContain('Descargar la lista');
  });

  it('el archivo se guarda con los mismos bytes que llegaron (sin recalcular nada)', async () => {
    const fixture = await montar();
    const creado = spyOn(URL, 'createObjectURL').and.returnValue('blob:prueba');
    spyOn(URL, 'revokeObjectURL');
    const clic = spyOn(HTMLAnchorElement.prototype, 'click');
    const componente = fixture.componentInstance;
    (componente.guardarArchivo as jasmine.Spy).and.callThrough();
    componente.guardarArchivo(ARCHIVO);
    const blob = creado.calls.mostRecent().args[0] as Blob;
    expect(await blob.text()).toBe(ARCHIVO.contenido);
    expect(clic).toHaveBeenCalled();
  });

  it('sin campana:administrar (asesor comercial) ve la lista pero no revierte, ni busca, ni exporta', async () => {
    const fixture = await montar({ puede: false });
    const raiz = raizDe(fixture);
    expect(raiz.querySelector('[data-prueba="lista"]')).not.toBeNull();
    expect(raiz.querySelector('[data-prueba="revertir"]')).toBeNull();
    expect(raiz.querySelector('[data-prueba="buscar"]')).toBeNull();
    expect(raiz.querySelector('[data-prueba="exportar"]')).toBeNull();
  });

  it('las revertidas no ofrecen «Revertir» y muestran quién y por qué; con más páginas se ofrece «Ver más»', async () => {
    const revertida = marca({
      id: 'm-2',
      estado: 'revertida',
      origen: 'manual',
      marcadaPor: 'Supervisora',
      justificacion: 'Atendida por teléfono',
      revertida: { en: '2026-10-27T10:00:00.000Z', por: 'Administradora', justificacion: 'Era otra persona' },
    });
    const fixture = await montar({ v: vista({ items: [revertida], siguienteCursor: 'c-2' }) });
    const raiz = raizDe(fixture);
    expect(raiz.querySelector('[data-prueba="revertir"]')).toBeNull();
    expect(raiz.querySelector('[data-prueba="lista"]')?.textContent).toContain('quitada por Administradora');
    expect(raiz.querySelector('[data-prueba="lista"]')?.textContent).toContain('«Era otra persona»');
    raiz.querySelector<HTMLButtonElement>('[data-prueba="cargar-mas"]')!.click();
    expect(servicio.listar).toHaveBeenCalledWith({ estado: 'vigente', origen: '', tipo: '', cursor: 'c-2' });
  });
});
