import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import type { AjustesEnvioDocumento, CodigoPermiso, ConversacionVista, DocumentoVista, EnvioDocumentoVista } from '@bizzgrowth-crm/contratos';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { EnviarDocumentoComponent, unirDestinatarios } from './enviar-documento.component';
import { EnvioChatConfigComponent } from './envio-chat-config.component';

/**
 * Documentos › «Enviar por chat»: elegir a la persona y su conversación, ver el mensaje antes de enviarlo y enviarlo; y la
 * configuración (categorías, horas, aperturas y texto). Datos inventados.
 */

const DOCUMENTO = {
  id: 'doc-1',
  titulo: 'Cuidados después del servicio [EJEMPLO]',
  categoria: 'para_clientes',
  categoriaNombre: 'Para clientes (indicaciones y políticas)',
  envioChat: { permitido: true, ia: false, iaCuando: null },
} as unknown as DocumentoVista;

const AJUSTES: AjustesEnvioDocumento = {
  horasVigencia: 24,
  aperturas: 3,
  texto: 'Hola, te compartimos «{documento}». Ábrelo aquí: {enlace}',
  categorias: ['para_clientes'],
  categoriasPosibles: [
    { codigo: 'para_clientes', nombre: 'Para clientes (indicaciones y políticas)' },
    { codigo: 'otro', nombre: 'Otro' },
  ],
  direccionPublica: true,
  chatwootConectado: true,
  actualizadoPor: null,
  actualizadoEn: null,
};

function conversacion(id: number, ultimaActividad: string, bandeja = 'Línea 304'): ConversacionVista {
  return { id, bandeja, ultimaActividad } as ConversacionVista;
}

describe('Documentos · Enviar por chat', () => {
  let http: HttpTestingController;
  let cerrar: jasmine.Spy;

  function montar(permisos: CodigoPermiso[] = ['documento:leer', 'lead:leer', 'cliente:leer']) {
    cerrar = jasmine.createSpy('close');
    TestBed.configureTestingModule({
      imports: [EnviarDocumentoComponent],
      providers: [
        provideNoopAnimations(),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: MAT_DIALOG_DATA, useValue: DOCUMENTO },
        { provide: MatDialogRef, useValue: { close: cerrar } },
        { provide: SesionService, useValue: { puede: (p: CodigoPermiso) => permisos.includes(p), soloLectura: () => false } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(EnviarDocumentoComponent);
    fixture.detectChanges();
    return fixture;
  }

  afterEach(() => http?.verify());

  it('busca leads y clientes, elige la conversación más reciente, muestra el mensaje y lo envía', fakeAsync(() => {
    const fixture = montar();
    const raiz = fixture.nativeElement as HTMLElement;
    http.expectOne(r => r.url.endsWith('/documentos/envio/ajustes')).flush(AJUSTES);
    fixture.detectChanges();
    expect(raiz.querySelector('[data-envio-vista-previa]')?.textContent).toContain('Hola, te compartimos «Cuidados después del servicio [EJEMPLO]»');
    expect(raiz.querySelector<HTMLButtonElement>('[data-envio-enviar]')!.disabled).toBeTrue();

    const buscar = raiz.querySelector<HTMLInputElement>('[data-envio-buscar]')!;
    buscar.value = 'laura';
    buscar.dispatchEvent(new Event('input'));
    tick(300);
    http.expectOne(r => r.url.includes('/clientes') && r.params.get('q') === 'laura').flush({ items: [] });
    http
      .expectOne(r => r.url.endsWith('/conversaciones/leads') && r.params.get('q') === 'laura')
      .flush({ items: [{ id: 'lead-1', nombre: 'Laura Ejemplo', telefono: '+570000000001', clienteId: null }] });
    fixture.detectChanges();
    raiz.querySelector<HTMLButtonElement>('[data-envio-persona="lead-1"]')!.click();
    http
      .expectOne(r => r.url.endsWith('/conversaciones/leads/lead-1'))
      .flush({ conversaciones: [conversacion(10, '2026-11-20T15:00:00Z'), conversacion(12, '2026-11-27T15:00:00Z', 'UVA')] });
    fixture.detectChanges();
    expect(raiz.querySelector<HTMLInputElement>('[data-envio-conversacion="12"]')!.checked).toBeTrue();

    const enviar = raiz.querySelector<HTMLButtonElement>('[data-envio-enviar]')!;
    expect(enviar.disabled).toBeFalse();
    enviar.click();
    const post = http.expectOne(r => r.url.endsWith('/documentos/doc-1/enviar') && r.method === 'POST');
    expect(post.request.body).toEqual({ persona: { tipo: 'lead', id: 'lead-1' }, conversacionId: 12 });
    post.flush({ id: 'envio-1' } as EnvioDocumentoVista);
    expect(cerrar).toHaveBeenCalledWith({ id: 'envio-1' });
  }));

  it('sin la dirección pública del CRM lo dice y no deja enviar', () => {
    const fixture = montar();
    http.expectOne(r => r.url.endsWith('/documentos/envio/ajustes')).flush({ ...AJUSTES, direccionPublica: false });
    fixture.detectChanges();
    const raiz = fixture.nativeElement as HTMLElement;
    expect(raiz.querySelector('[data-envio-falta]')?.textContent).toContain('dirección pública');
    expect(raiz.querySelector<HTMLButtonElement>('[data-envio-enviar]')!.disabled).toBeTrue();
  });

  it('un lead que ya es cliente sale una sola vez, como cliente', () => {
    const lista = unirDestinatarios(
      [{ tipo: 'cliente', id: 'p-1', nombre: 'Ana', telefono: '+570000000002' }],
      [
        { tipo: 'lead', id: 'l-1', nombre: 'Ana', telefono: '+570000000002', clienteId: 'p-1' },
        { tipo: 'lead', id: 'l-2', nombre: 'Bea', telefono: '+570000000003', clienteId: null },
      ],
    );
    expect(lista.map(p => p.id)).toEqual(['p-1', 'l-2']);
  });
});

describe('Documentos › Configuración · Envío por chat', () => {
  it('al abrirlo lee la configuración; cambiar categorías, horas y aperturas y guardar manda todo', () => {
    const exito = jasmine.createSpy('exito');
    TestBed.configureTestingModule({
      imports: [EnvioChatConfigComponent],
      providers: [
        provideNoopAnimations(),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: NotificadorService, useValue: { exito, error: jasmine.createSpy('error') } },
      ],
    });
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(EnvioChatConfigComponent);
    fixture.detectChanges();
    const raiz = fixture.nativeElement as HTMLElement;
    const detalles = raiz.querySelector<HTMLDetailsElement>('details')!;
    detalles.open = true;
    detalles.dispatchEvent(new Event('toggle'));
    http.expectOne(r => r.url.endsWith('/documentos/envio/ajustes') && r.method === 'GET').flush(AJUSTES);
    fixture.detectChanges();

    const guardar = raiz.querySelector<HTMLButtonElement>('[data-envio-guardar]')!;
    expect(guardar.disabled).toBeTrue();
    const otro = raiz.querySelector<HTMLInputElement>('[data-envio-categoria="otro"]')!;
    otro.checked = true;
    otro.dispatchEvent(new Event('change'));
    const horas = raiz.querySelector<HTMLInputElement>('[data-envio-horas]')!;
    horas.value = '48';
    horas.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(raiz.querySelector('[data-envio-config-vista-previa]')?.textContent).toContain('Cuidados después del servicio');
    expect(guardar.disabled).toBeFalse();
    guardar.click();
    const put = http.expectOne(r => r.url.endsWith('/documentos/envio/ajustes') && r.method === 'PUT');
    expect(put.request.body).toEqual({ horasVigencia: 48, aperturas: 3, texto: AJUSTES.texto, categorias: ['para_clientes', 'otro'] });
    put.flush({ ...AJUSTES, horasVigencia: 48, categorias: ['para_clientes', 'otro'] });
    expect(exito).toHaveBeenCalled();
    http.verify();
  });
});
