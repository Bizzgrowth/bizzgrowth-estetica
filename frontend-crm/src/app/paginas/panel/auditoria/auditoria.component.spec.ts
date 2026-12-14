import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of, throwError } from 'rxjs';
import type { CodigoPermiso, EventoAuditoriaVista } from '@bizzgrowth-crm/contratos';
import { AjustesService } from '../../../core/shared/services/ajustes.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { ETIQUETA_ACCION, etiquetaAccion, humanizar } from './acciones-auditoria';
import { AuditoriaComponent } from './auditoria.component';
import { DetalleEventoComponent } from './detalle-evento.component';
import { diaElegido, esDatoInterno, filtrarEventos, nombreArchivoCsv, quienHizo, recursosPresentes, sobreQue } from './filtro-auditoria';
import { elegirOpcion, opcionesDelSelector } from '../../../core/shared/components/selector/selector.testing';

/**
 * Rediseño de «Auditoría»: filtros a lo ancho con el campo
 * compacto, «Desde» y «Hasta» que van al servidor (la clave de la caché lleva
 * el rango, así que cambiar una fecha pide de nuevo), buscar y recurso en
 * pantalla, «Quitar filtros» y «Descargar CSV» con icono de hoja de cálculo
 * que descarga lo filtrado. Cada fila dice quién lo hizo (la persona por su
 * nombre, «La IA» o «El sistema») y la descarga queda registrada en la
 * auditoría antes de armar el archivo.
 */

function evento(
  id: string,
  accion: string,
  recurso: string,
  ocurridoEn: string,
  recursoId: string | null = null,
  quien: Pick<EventoAuditoriaVista, 'actorTipo' | 'actorNombre'> = { actorTipo: 'persona', actorNombre: 'Laura [EJEMPLO]' },
): EventoAuditoriaVista {
  return { id, cuentaId: 'c-1', actorId: quien.actorTipo === 'persona' ? 'u-1' : null, ...quien, accion, recurso, recursoId, antes: null, despues: null, ocurridoEn };
}

const EVENTOS: EventoAuditoriaVista[] = [
  evento('e-1', 'login', 'sesion', '2026-11-12T15:00:00.000Z'),
  evento('e-2', 'cliente_leido', 'cliente', '2026-11-11T14:00:00.000Z', 'p-123'),
  evento('e-3', 'agenda_ia_reserva_confirmada', 'agenda_ia_reserva', '2026-11-10T13:00:00.000Z', 'c-456', { actorTipo: 'ia', actorNombre: null }),
];

describe('AuditoriaComponent · filtros, rango de fechas y exportación (rediseño)', () => {
  let fixture: ComponentFixture<AuditoriaComponent>;
  let pedir: jasmine.Spy;
  let registrar: jasmine.Spy;
  let avisarError: jasmine.Spy;

  async function montar(items: EventoAuditoriaVista[] = EVENTOS, permisos: CodigoPermiso[] = ['auditoria:leer']): Promise<void> {
    pedir = jasmine.createSpy('auditoria').and.callFake(() => of({ items }));
    registrar = jasmine.createSpy('registrarDescargaAuditoria').and.returnValue(of({ registrada: true }));
    avisarError = jasmine.createSpy('error');
    await TestBed.configureTestingModule({
      imports: [AuditoriaComponent, TranslateModule.forRoot()],
      providers: [
        provideNoopAnimations(),
        { provide: AjustesService, useValue: { auditoria: pedir, registrarDescargaAuditoria: registrar } },
        { provide: NotificadorService, useValue: { error: avisarError } },
        {
          provide: SesionService,
          useValue: {
            puede: (p: CodigoPermiso) => permisos.includes(p),
            // La caché de lecturas (`AlmacenDatos`) separa por usuario y cuenta.
            usuario: signal({ id: 'u-prueba', permisos }),
            cuentaActiva: signal(null),
            cuentaId: () => null,
          },
        },
      ],
    })
      .overrideProvider(MatDialog, { useValue: { open: jasmine.createSpy('open') } })
      .compileComponents();
    fixture = TestBed.createComponent(AuditoriaComponent);
    await estabilizar();
  }

  async function estabilizar(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const raiz = () => fixture.nativeElement as HTMLElement;
  const el = (selector: string) => raiz().querySelector<HTMLElement>(selector);
  const filas = () => Array.from(raiz().querySelectorAll<HTMLElement>('tbody tr')).length;
  const comp = () => fixture.componentInstance;

  it('al entrar pide sin rango y enseña los cuatro filtros con el campo compacto', async () => {
    await montar();
    expect(pedir).toHaveBeenCalledWith({ desde: null, hasta: null, tipo: 'cambios' });
    expect(filas()).toBe(3);
    expect(Array.from(raiz().querySelectorAll('[data-quien]')).map(c => c.textContent?.trim())).toEqual(['Laura [EJEMPLO]', 'Laura [EJEMPLO]', 'La IA']);
    for (const selector of ['[data-buscar]', '[data-filtro-recurso]', '[data-filtro-desde]', '[data-filtro-hasta]']) {
      const campo = el(selector);
      expect(campo).withContext(selector).not.toBeNull();
      expect(campo?.closest('.campo__caja')).withContext(selector).not.toBeNull();
    }
    expect(raiz().querySelectorAll('mat-form-field').length).toBe(0);
    expect(el('[data-quitar-filtros]')).toBeNull();
  });

  it('abre en «Cambios»; «Consultas» y «Todo» vuelven a pedir', async () => {
    await montar();
    expect(el('[data-tipo="cambios"]')?.getAttribute('aria-pressed')).toBe('true');
    el('[data-tipo="consultas"]')!.click();
    await estabilizar();
    expect(pedir.calls.mostRecent().args[0]).toEqual({ desde: null, hasta: null, tipo: 'consultas' });
    el('[data-tipo="todos"]')!.click();
    await estabilizar();
    expect(pedir.calls.mostRecent().args[0]).toEqual({ desde: null, hasta: null, tipo: null });
  });

  it('cada acción en palabras: sin códigos, y una cita dice a qué estado pasó', async () => {
    const cancelada = { ...evento('e-9', 'cita_transicion', 'cita', '2026-11-12T16:00:00.000Z', 'c-9'), despues: { estado: 'cancelada' } };
    await montar([
      evento('e-7', 'inventario:producto-creado', 'inventario_producto', '2026-11-12T18:00:00.000Z', 'i-1'),
      evento('e-8', 'disparador_creado', 'disparador', '2026-11-12T17:00:00.000Z', 'd-1'),
      cancelada,
      evento('e-6', 'agenda_calendario_leido', 'agenda', '2026-11-12T15:00:00.000Z'),
      evento('e-5', 'algo_nuevo:sin-texto', 'otra_cosa', '2026-11-12T14:00:00.000Z'),
    ]);
    const acciones = Array.from(raiz().querySelectorAll('[data-accion-evento]')).map(c => c.textContent?.trim());
    expect(acciones).toEqual(['Producto de inventario creado', 'Regla automática creada', 'Cita cancelada', 'Abrió la agenda', 'Algo nuevo: sin texto']);
    const sobre = Array.from(raiz().querySelectorAll('[data-sobre]')).map(c => c.textContent?.trim());
    expect(sobre.slice(0, 2)).toEqual(['Producto de inventario', 'Regla automática']);
    expect(raiz().textContent).not.toMatch(/[a-z]+_[a-z]+|:[a-z]+-/);
  });

  it('elegir «Desde» y «Hasta» vuelve a pedir con los días AAAA-MM-DD', async () => {
    await montar();
    comp().fechaDesde.set(new Date(2026, 10, 10));
    await estabilizar();
    expect(pedir.calls.mostRecent().args[0]).toEqual({ desde: '2026-11-10', hasta: null, tipo: 'cambios' });

    comp().fechaHasta.set(new Date(2026, 10, 11));
    await estabilizar();
    expect(pedir.calls.mostRecent().args[0]).toEqual({ desde: '2026-11-10', hasta: '2026-11-11', tipo: 'cambios' });
    expect(el('[data-quitar-filtros]')).not.toBeNull();
  });

  it('con «Desde» posterior a «Hasta» no pide nada y lo dice en pantalla', async () => {
    await montar();
    const llamadas = pedir.calls.count();
    comp().fechaDesde.set(new Date(2026, 10, 12));
    comp().fechaHasta.set(new Date(2026, 10, 10));
    await estabilizar();
    expect(pedir.calls.count()).toBe(llamadas);
    expect(raiz().textContent).toContain('El rango de fechas está al revés');
    expect(el('[data-filtro-hasta]')?.closest('.campo')?.classList).toContain('campo--error');
    expect(el('[data-filtro-hasta]')?.getAttribute('aria-invalid')).toBe('true');
  });

  it('buscar no distingue tildes y encuentra por el nombre legible de la acción', async () => {
    await montar();
    comp().busqueda.set('sesion');
    await estabilizar();
    expect(filas()).toBe(1);
    expect(el('[data-conteo]')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('1 de 3 eventos');

    comp().busqueda.set('p-123');
    await estabilizar();
    expect(filas()).toBe(1);
  });

  it('filtra por recurso desde el desplegable del panel, con las opciones sacadas de los datos', async () => {
    await montar();
    expect(opcionesDelSelector(raiz(), '[data-filtro-recurso]').map(o => o.valor)).toEqual(['', 'agenda_ia_reserva', 'cliente', 'sesion']);
    elegirOpcion(raiz(), '[data-filtro-recurso]', 'cliente');
    await estabilizar();
    expect(filas()).toBe(1);
    expect(comp().filtroRecurso()).toBe('cliente');
  });

  it('«Quitar filtros» limpia búsqueda, recurso y fechas, y vuelve al registro sin rango', async () => {
    await montar();
    comp().busqueda.set('nada que coincida');
    comp().filtroRecurso.set('cita');
    comp().fechaDesde.set(new Date(2026, 10, 10));
    await estabilizar();
    expect(raiz().textContent).toContain('Ningún evento coincide con los filtros');

    el('[data-quitar-filtros]')?.click();
    await estabilizar();
    expect(comp().busqueda()).toBe('');
    expect(comp().filtroRecurso()).toBe('');
    expect(comp().fechaDesde()).toBeNull();
    expect(comp().fechaHasta()).toBeNull();
    // El registro sin rango ya está en la caché desde la carga inicial: no hace falta volver a pedirlo.
    expect(pedir.calls.allArgs()).toContain([{ desde: null, hasta: null, tipo: 'cambios' }]);
    expect(filas()).toBe(3);
    expect(el('[data-quitar-filtros]')).toBeNull();
  });

  it('un rango sin eventos enseña el vacío de filtros, no el de «todavía no hay eventos»', async () => {
    await montar([]);
    expect(raiz().textContent).toContain('AUDITORIA.VACIO_TITULO');
    comp().fechaDesde.set(new Date(2026, 0, 1));
    await estabilizar();
    expect(raiz().textContent).toContain('Ningún evento en esas fechas');
    expect(el('[data-filtro-desde]')).not.toBeNull();
  });

  it('avisa cuando llegan 200 eventos: puede haber más antiguos', async () => {
    const muchos = Array.from({ length: 200 }, (_, i) => evento(`m-${i}`, 'login', 'sesion', '2026-11-10T15:00:00.000Z'));
    await montar(muchos);
    expect(el('[data-en-el-tope]')).not.toBeNull();
  });

  it('«Descargar CSV» lleva el icono de descargar, queda registrado y descarga solo lo filtrado, con el rango en el nombre', async () => {
    await montar();
    const boton = el('[data-exportar-csv]') as HTMLButtonElement;
    // Trazo del icono «descargar» (flecha hacia abajo sobre una línea).
    expect(boton.querySelector('app-icono svg')?.innerHTML).toContain('m8 10.5 4 4 4-4');
    expect(boton.disabled).toBeFalse();

    let blob: Blob | null = null;
    let nombre = '';
    spyOn(URL, 'createObjectURL').and.callFake((b: Blob | MediaSource) => {
      blob = b as Blob;
      return 'blob:prueba';
    });
    spyOn(URL, 'revokeObjectURL');
    spyOn(HTMLAnchorElement.prototype, 'click').and.callFake(function (this: HTMLAnchorElement) {
      nombre = this.download;
    });

    comp().fechaDesde.set(new Date(2026, 10, 10));
    comp().fechaHasta.set(new Date(2026, 10, 11));
    comp().filtroRecurso.set('cliente');
    await estabilizar();
    boton.click();

    expect(registrar).toHaveBeenCalledWith({ filas: 1, desde: '2026-11-10', hasta: '2026-11-11', recurso: 'cliente', conBusqueda: false });
    expect(nombre).toBe('auditoria-2026-11-10-a-2026-11-11.csv');
    const texto = await (blob as unknown as Blob).text();
    const lineas = texto.replace(/^﻿/, '').split('\n');
    expect(lineas.length).toBe(2);
    expect(lineas[0]).toContain('quien');
    expect(lineas[1]).toContain('"Laura [EJEMPLO]"');
    expect(lineas[1]).toContain('"Ficha consultada"');
  });

  it('si la descarga no se pudo registrar, no sale el archivo', async () => {
    await montar();
    registrar.and.returnValue(throwError(() => new Error('sin red')));
    const click = spyOn(HTMLAnchorElement.prototype, 'click');
    (el('[data-exportar-csv]') as HTMLButtonElement).click();
    await estabilizar();
    expect(registrar).toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
    expect(avisarError).toHaveBeenCalled();
  });

  it('sin filas visibles «Descargar CSV» está deshabilitado; descargar es parte de Auditoría', async () => {
    await montar([]);
    expect((el('[data-exportar-csv]') as HTMLButtonElement).disabled).toBeTrue();
    TestBed.resetTestingModule();
    await montar(EVENTOS, ['auditoria:leer']);
    expect(el('[data-exportar-csv]')).not.toBeNull();
  });

  it('la tabla dice «Sobre qué» en palabras, sin la columna de identificadores', async () => {
    await montar();
    expect(raiz().textContent).not.toContain('p-123');
    expect(Array.from(raiz().querySelectorAll('[data-sobre]')).map(td => td.textContent?.trim())).toContain('Cliente');
  });
});

describe('filtro-auditoria (funciones puras)', () => {
  it('diaElegido lee el día local del calendario, sin pasar por UTC', () => {
    expect(diaElegido(new Date(2026, 10, 10))).toBe('2026-11-10');
    expect(diaElegido(new Date(2026, 0, 1, 23, 59))).toBe('2026-01-01');
    expect(diaElegido(null)).toBeNull();
    expect(diaElegido(new Date('no es fecha'))).toBeNull();
  });

  it('filtrarEventos combina búsqueda y recurso; un filtro vacío no filtra', () => {
    expect(filtrarEventos(EVENTOS, { busqueda: '', recurso: '' }).length).toBe(3);
    expect(filtrarEventos(EVENTOS, { busqueda: 'RESERVA', recurso: '' }).map(e => e.id)).toEqual(['e-3']);
    expect(filtrarEventos(EVENTOS, { busqueda: 'la ia', recurso: '' }).map(e => e.id)).toEqual(['e-3']);
    expect(filtrarEventos(EVENTOS, { busqueda: 'laura', recurso: '' }).map(e => e.id)).toEqual(['e-1', 'e-2']);
    expect(filtrarEventos(EVENTOS, { busqueda: '', recurso: 'sesion' }).map(e => e.id)).toEqual(['e-1']);
    expect(filtrarEventos(EVENTOS, { busqueda: 'reserva', recurso: 'sesion' })).toEqual([]);
  });

  it('quienHizo: siempre una persona legible («Nombre · correo», «Chatwoot: Nombre»), «La IA» o «El sistema»', () => {
    expect(quienHizo({ actorTipo: 'persona', actorNombre: 'Laura [EJEMPLO]' })).toBe('Laura [EJEMPLO]');
    expect(quienHizo({ actorTipo: 'persona', actorNombre: 'Laura [EJEMPLO]', actorCorreo: 'laura@ejemplo.invalid', actorOrigen: 'crm' })).toBe(
      'Laura [EJEMPLO] · laura@ejemplo.invalid',
    );
    expect(quienHizo({ actorTipo: 'persona', actorNombre: 'Asesora [EJEMPLO]', actorOrigen: 'chatwoot' })).toBe('Chatwoot: Asesora [EJEMPLO]');
    expect(quienHizo({ actorTipo: 'persona', actorNombre: null })).toBe('Persona eliminada');
    expect(quienHizo({ actorTipo: 'ia', actorNombre: null })).toBe('La IA');
    expect(quienHizo({ actorTipo: 'sistema', actorNombre: null })).toBe('El sistema');
  });

  it('«Sobre qué» en palabras y sin identificadores; el detalle no enseña huellas, cifrados ni ids', () => {
    expect(sobreQue({ recurso: 'cliente', sobre: 'Cliente [EJEMPLO]' })).toBe('Cliente: Cliente [EJEMPLO]');
    expect(sobreQue({ recurso: 'documental_documento', sobre: null })).toBe('Documento');
    expect(sobreQue({ recurso: 'algo_nuevo' })).toBe('Algo nuevo');
    expect(esDatoInterno('telefonoHash', 'abc')).toBeTrue();
    expect(esDatoInterno('clienteId', 'x')).toBeTrue();
    expect(esDatoInterno('nota', 'v1.AbC_d.EfG.hIj')).toBeTrue();
    expect(esDatoInterno('dispositivo', '3f2b8c1e-0a4d-4b6f-9e21-5c7d8e9f0a1b')).toBeTrue();
    expect(esDatoInterno('estado', 'confirmada_local')).toBeFalse();
  });

  it('recursosPresentes no repite, ordena y conserva el elegido aunque ya no esté', () => {
    expect(recursosPresentes(EVENTOS)).toEqual(['agenda_ia_reserva', 'cliente', 'sesion']);
    expect(recursosPresentes([], 'usuario')).toEqual(['usuario']);
  });

  it('nombreArchivoCsv pone el rango cuando lo hay', () => {
    expect(nombreArchivoCsv(null, null, '2026-11-15')).toBe('auditoria-2026-11-15.csv');
    expect(nombreArchivoCsv('2026-11-01', null, '2026-11-15')).toBe('auditoria-2026-11-01-a-2026-11-15.csv');
    expect(nombreArchivoCsv(null, '2026-11-10', '2026-11-15')).toBe('auditoria-inicio-a-2026-11-10.csv');
  });
});

describe('Auditoría · interruptores del negocio y acciones nuevas', () => {
  const evento = (antes: Record<string, unknown>, despues: Record<string, unknown>): EventoAuditoriaVista => ({
    id: 'ev-1',
    cuentaId: 'c-1',
    actorId: 'u-1',
    actorTipo: 'persona',
    actorNombre: 'Gestión [EJEMPLO]',
    accion: 'interruptor_cambiado',
    recurso: 'interruptor',
    recursoId: null,
    sobre: 'Avisar a supervisión cuando nadie responde',
    antes,
    despues,
    ocurridoEn: '2026-11-28T15:00:00Z',
  });

  it('el cambio de un interruptor dice cuál, si se encendió o apagó, y el antes y después de cada ajuste por su título', () => {
    const apagado = evento({ clave: 'aviso_traspasos', encendido: true }, { clave: 'aviso_traspasos', encendido: false });
    expect(etiquetaAccion(apagado.accion, apagado)).toBe('Interruptor apagado');
    expect(etiquetaAccion('interruptor_cambiado')).toBe('Interruptor cambiado');
    expect(sobreQue(apagado)).toBe('Interruptor: Avisar a supervisión cuando nadie responde');

    const ajuste = evento(
      { clave: 'aviso_traspasos', encendido: true, parametros: { minutos: 15 } },
      { clave: 'aviso_traspasos', encendido: true, parametros: { minutos: 20 } },
    );
    TestBed.configureTestingModule({
      imports: [DetalleEventoComponent, TranslateModule.forRoot()],
      providers: [provideNoopAnimations(), { provide: MAT_DIALOG_DATA, useValue: { evento: ajuste, etiqueta: etiquetaAccion(ajuste.accion, ajuste) } }],
    });
    const detalle = TestBed.createComponent(DetalleEventoComponent).componentInstance;
    expect(detalle.cambios()).toEqual([{ campo: 'Avisar a los', antes: '15', despues: '20', soloDespues: false }]);
  });

  it('las acciones nuevas salen en palabras, no con el código', () => {
    for (const accion of [
      'google_ads_envio', 'material_agente_creado', 'material_agente_borrado', 'lead_asignado_por_regla', 'dato_cambiado_por_regla',
      'csat_atendida', 'cita_en_bloqueo_decidida', 'servicios_categoria_renombrada',
      'acoso_excepcionado', 'autorizacion_comercial_retirada', 'bienvenida_anuncio_borrada', 'plantillas_sincronizar_negado',
      'profesional_respuesta_remitente_invalido',
    ]) {
      expect(ETIQUETA_ACCION[accion]).withContext(accion).toBeTruthy();
      expect(etiquetaAccion(accion)).not.toBe(humanizar(accion));
    }
  });
});
