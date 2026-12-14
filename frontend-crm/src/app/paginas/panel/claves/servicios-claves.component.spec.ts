import { provideRouter } from '@angular/router';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Subject, of, throwError } from 'rxjs';
import { AtencionPagina } from '../../../core/shared/datos/atencion-pagina.service';
import { INTERVALO_MS } from '../../../core/shared/datos/recurso';
import type { ErrorApi } from '../../../core/shared/services/api.service';
import { SinSesion } from '../../../core/shared/utilidades/paginas-chatwoot';
import { ChatwootClavesComponent } from '../../chatwoot-claves/chatwoot-claves.component';
import { NOMBRE_ESTADO_SOLICITUD, type SolicitudClave, type VistaClaves } from './claves';
import { ClavesComponent } from './claves.component';
import { ClavesApiService } from './claves.service';
import { ServiciosClavesComponent } from './servicios-claves.component';

/**
 * «Servicios y claves», en el panel y en la Dashboard App.
 *
 * Lo que se fija: cada proveedor con su clave actual (4 últimos), su saldo solo
 * cuando la API lo manda (con «Avisarme cuando baje de…»), nunca «Ir a pagar», y «Cambiar
 * clave»; sin llave pública o sin aplicador, la pantalla lo dice y el
 * formulario no se abre; al enviar viajan proveedor, clave y código, el campo
 * se vacía en el acto y la clave no queda en ninguna parte del componente;
 * 403 enseña el mensaje del servidor; sin sesión, «inicia sesión»; y se
 * refresca sola cada 60 s, salvo con el formulario de una clave abierto. Datos
 * inventados.
 */

const CLAVE = 'sk-EJEMPLOclaveDePrueba0123456789';

function solicitud(extra: Partial<SolicitudClave> = {}): SolicitudClave {
  return {
    id: 's-1',
    proveedor: 'deepseek',
    estado: 'pendiente',
    huella: '6789',
    solicitadaPor: 'Administración [EJEMPLO]',
    solicitadaEn: '2026-10-25T15:00:00.000Z',
    procesadaEn: null,
    motivo: null,
    ...extra,
  };
}

function vista(extra: Partial<VistaClaves> = {}): VistaClaves {
  return {
    llavePublica: { estado: 'lista', huella: 'a'.repeat(64), aviso: null },
    aplicador: { instalado: true, ultimaCorrida: '2026-10-25T15:05:00.000Z', version: 'r3-claves-1', resultado: 'ok', retrasado: false, llaveCoincide: true, aviso: null },
    formulario: { habilitado: true, motivo: null },
    proveedores: [
      {
        id: 'deepseek',
        nombre: 'DeepSeek',
        uso: 'Modelo de lenguaje del agente de IA.',
        servicio: 'llm-gateway',
        clavePresente: true,
        huellaActual: 'ZZ12',
        enCurso: null,
      },
      {
        id: 'elevenlabs',
        nombre: 'ElevenLabs',
        uso: 'Notas de voz del agente.',
        servicio: 'agente-ia',
        clavePresente: true,
        huellaActual: 'YY34',
        enCurso: null,
      },
    ],
    historial: [
      solicitud({ id: 'h-1', estado: 'aplicada', huella: 'ZZ12', procesadaEn: '2026-10-24T10:00:00.000Z', motivo: 'Aplicada [EJEMPLO]' }),
      solicitud({ id: 'h-2', proveedor: 'elevenlabs', estado: 'rechazada', huella: 'QQ99', motivo: 'El proveedor rechazó la clave (HTTP 401).' }),
    ],
    fueraDeAlcance: 'El token de Meta (WhatsApp) no se cambia aquí: se cambia en Chatwoot, en la configuración de la bandeja de WhatsApp.',
    ...extra,
  };
}

const prohibido = (mensaje: string): ErrorApi => ({ codigo: 'prohibido', mensaje, detalles: [], solicitudId: null, estado: 403 });

describe('ServiciosClavesComponent', () => {
  let fixture: ComponentFixture<ServiciosClavesComponent>;
  let servicio: { vista: jasmine.Spy; solicitar: jasmine.Spy; probar: jasmine.Spy; guardarUmbral: jasmine.Spy };
  let dialogo: { open: jasmine.Spy };

  async function montar(primera: () => ReturnType<ClavesApiService['vista']>, enChatwoot = false): Promise<void> {
    servicio = {
      vista: jasmine.createSpy('vista').and.callFake(primera),
      solicitar: jasmine.createSpy('solicitar'),
      probar: jasmine.createSpy('probar'),
      guardarUmbral: jasmine.createSpy('guardarUmbral').and.returnValue(of({})),
    };
    dialogo = { open: jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(true) }) };
    await TestBed.configureTestingModule({
      imports: [ServiciosClavesComponent],
      providers: [provideRouter([]), { provide: ClavesApiService, useValue: servicio }],
    })
      .overrideComponent(ServiciosClavesComponent, { add: { providers: [{ provide: MatDialog, useValue: dialogo }] } })
      .compileComponents();
    fixture = TestBed.createComponent(ServiciosClavesComponent);
    fixture.componentInstance.enChatwoot = enChatwoot;
    fixture.detectChanges();
  }

  const el = () => fixture.nativeElement as HTMLElement;
  const uno = (selector: string) => el().querySelector<HTMLElement>(selector);
  const tarjeta = (id: string) => el().querySelector<HTMLElement>(`[data-proveedor="${id}"]`);

  it('cada proveedor: clave actual (4 últimos); sin saldo si la API no lo manda; sin «Ir a pagar»; Meta fuera de alcance, historial', async () => {
    await montar(() => of(vista()));
    const ds = tarjeta('deepseek');
    const el11 = tarjeta('elevenlabs');
    expect(ds?.querySelector('[data-prueba="clave-actual"]')?.textContent).toContain('…ZZ12');
    // Una API sin saldo: ni el dato ni la palabra, en ninguna tarjeta.
    expect(el().querySelector('[data-prueba="saldo"]')).toBeNull();
    expect(el().textContent ?? '').not.toMatch(/saldo|USD|12\.5000/i);
    expect(el().querySelector('[data-prueba="pagar"], [data-prueba="pagar-sin-enlace"], [data-prueba="aviso-pago"]')).toBeNull();
    expect(el().textContent ?? '').not.toMatch(/pagar|pago/i);
    expect(el11?.querySelector('[data-prueba="clave-actual"]')).not.toBeNull();
    expect(uno('[data-prueba="fuera-de-alcance"]')?.textContent).toContain('se cambia en Chatwoot');
    const filas = el().querySelectorAll('[data-prueba="historial"] tbody tr');
    expect(filas.length).toBe(2);
    expect(filas[0]?.textContent).toContain('Aplicada');
    expect(filas[1]?.textContent).toContain('Rechazada');
    expect(filas[1]?.textContent).toContain('…QQ99');
    expect(uno('[data-prueba="formulario-apagado"]')).toBeNull();
  });

  it('2.15 / : un proveedor que el negocio no autorizó no se enseña (no se puede usar ni habilitar desde aquí)', async () => {
    const base = vista();
    const aviso = 'Anthropic (Claude) no está autorizado por el negocio.';
    await montar(() =>
      of(
        vista({
          proveedores: [
            { ...base.proveedores[0]!, permitidoPorLista: true, avisoListaPermitida: null },
            { ...base.proveedores[0]!, id: 'anthropic', nombre: 'Anthropic (Claude)', clavePresente: false, huellaActual: null, permitidoPorLista: false, avisoListaPermitida: aviso },
          ],
        }),
      ),
    );
    expect(tarjeta('deepseek')?.querySelector<HTMLButtonElement>('[data-prueba="cambiar"]')?.disabled).toBeFalse();
    expect(tarjeta('anthropic')).toBeNull();
    expect(el().textContent ?? '').not.toMatch(/por escrito|no está autorizado/);
  });

  it('sin el código de seguridad activo: ve el estado, explica por qué no puede cambiar claves y lleva a activarlo', async () => {
    await montar(() => of(vista({ segundoFactorActivo: false })));
    expect(uno('[data-prueba="sin-codigo"]')?.textContent).toContain('Para probar o cambiar una clave necesitas el código de seguridad');
    expect(uno('[data-prueba="activar-codigo"]')?.getAttribute('href')).toContain('/panel/ajustes');
    expect(tarjeta('deepseek')?.querySelector('[data-prueba="clave-actual"]')).not.toBeNull();
    expect(tarjeta('deepseek')?.querySelector<HTMLButtonElement>('[data-prueba="cambiar"]')?.disabled).toBeTrue();
    // Con el código activo, nada de eso.
    TestBed.resetTestingModule();
    await montar(() => of(vista({ segundoFactorActivo: true })));
    expect(uno('[data-prueba="sin-codigo"]')).toBeNull();
  });

  it('sin llave pública: lo dice, «Cambiar clave» deshabilitado y no se abre el formulario', async () => {
    const motivo = 'El cambio de claves está apagado: falta la llave pública del servidor (CRM_CLAVES_LLAVE_PUBLICA).';
    await montar(() => of(vista({ formulario: { habilitado: false, motivo }, llavePublica: { estado: 'sin_configurar', huella: null, aviso: motivo } })));
    expect(uno('[data-prueba="formulario-apagado"]')?.textContent).toContain(motivo);
    const boton = tarjeta('deepseek')?.querySelector<HTMLButtonElement>('[data-prueba="cambiar"]');
    expect(boton?.disabled).toBeTrue();
    boton?.click();
    fixture.detectChanges();
    expect(uno('[data-prueba="formulario"]')).toBeNull();
  });

  it('sin aplicador: lo dice, y una solicitud en curso se ve con su estado y sus 4 últimos', async () => {
    const aviso = 'El aplicador del servidor no está instalado: las claves pedidas quedan pendientes hasta que el operador lo instale.';
    const base = vista();
    const [ds, el11] = base.proveedores;
    await montar(() =>
      of(
        vista({
          aplicador: { ...base.aplicador, instalado: false, ultimaCorrida: null, resultado: null, aviso },
          proveedores: [{ ...ds, enCurso: solicitud({ motivo: 'Falta la petición de prueba [VERIFICAR].' }) }, el11],
        }),
      ),
    );
    expect(uno('[data-prueba="aviso-aplicador"]')?.textContent).toContain('no está instalado');
    const curso = tarjeta('deepseek')?.querySelector('[data-prueba="en-curso"]');
    expect(curso?.textContent).toContain('Pendiente');
    expect(curso?.textContent).toContain('…6789');
    expect(curso?.textContent).toContain('[VERIFICAR]');
  });

  it('al enviar viajan proveedor, clave y código; el campo se vacía en el acto y la clave no queda en el componente', async () => {
    const respuesta = new Subject<{ solicitud: SolicitudClave }>();
    await montar(() => of(vista()));
    servicio.solicitar.and.returnValue(respuesta.asObservable());
    tarjeta('elevenlabs')?.querySelector<HTMLButtonElement>('[data-prueba="cambiar"]')?.click();
    fixture.detectChanges();
    const formulario = uno('[data-prueba="formulario"]') as HTMLFormElement;
    const clave = formulario.querySelector<HTMLInputElement>('[data-prueba="clave"]')!;
    expect(clave.type).toBe('password');
    expect(clave.getAttribute('autocomplete')).toBe('off');
    clave.value = CLAVE;
    formulario.querySelector<HTMLInputElement>('[data-prueba="codigo"]')!.value = '123456';
    formulario.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    // Ya había una clave: reemplazarla se confirma antes, en rojo, diciendo qué se pierde.
    const confirmar = dialogo.open.calls.mostRecent().args[1].data;
    expect(confirmar.destructivo).toBeTrue();
    expect(confirmar.mensaje).toContain('termina en …YY34');
    expect(JSON.stringify(confirmar)).not.toContain(CLAVE);
    expect(servicio.solicitar).toHaveBeenCalledOnceWith({ proveedor: 'elevenlabs', clave: CLAVE, codigo: '123456' });
    expect(clave.value).toBe('', 'el campo se vacía al enviar');
    const componente = fixture.componentInstance as unknown as Record<string, unknown>;
    const estadoInterno = Object.keys(componente)
      .map(k => {
        const v = componente[k];
        return typeof v === 'function' && 'set' in (v as object) ? JSON.stringify((v as () => unknown)()) : '';
      })
      .join('|');
    expect(estadoInterno).not.toContain(CLAVE);

    respuesta.next({ solicitud: solicitud({ proveedor: 'elevenlabs', huella: '6789' }) });
    respuesta.complete();
    fixture.detectChanges();
    expect(uno('[data-prueba="aviso"]')?.textContent).toContain('terminada en …6789 guardada. Queda puesta sola en unos 5 minutos');
    expect(el().textContent).not.toContain(CLAVE);
    expect(servicio.vista).toHaveBeenCalledTimes(2);
  });

  it('«Probar» la clave puesta: dice en palabras si funciona; y el estado de cada servicio con qué hacer', async () => {
    const base = vista({ minutosAplicar: 5 });
    await montar(() =>
      of({
        ...base,
        proveedores: [
          { ...base.proveedores[0]!, estado: 'sin_credito' as const, esModelo: true, pasos: ['Paso uno [EJEMPLO].', 'Paso dos [EJEMPLO].'], paginaClaves: 'https://platform.deepseek.com/api_keys' },
          { ...base.proveedores[1]!, estado: 'conectado' as const, esModelo: false },
        ],
      }),
    );
    expect(tarjeta('deepseek')?.querySelector('[data-prueba="estado"]')?.textContent).toContain('Sin crédito');
    expect(tarjeta('deepseek')?.querySelector('[data-prueba="que-hacer"]')?.textContent).toContain('Recarga en su página');
    expect(tarjeta('elevenlabs')?.querySelector('[data-prueba="estado"]')?.textContent).toContain('Conectado');
    expect(uno('[data-prueba="como-funciona"]')?.textContent).toContain('unos 5 minutos');
    servicio.probar.and.returnValue(of({ proveedor: 'deepseek', que: 'clave_puesta', resultado: 'sirve', mensaje: 'Funciona: DeepSeek respondió en 1,2 segundos.' }));
    tarjeta('deepseek')?.querySelector<HTMLButtonElement>('[data-prueba="probar-puesta"]')?.click();
    fixture.detectChanges();
    expect(servicio.probar).toHaveBeenCalledOnceWith('deepseek', undefined);
    expect(tarjeta('deepseek')?.querySelector('[data-prueba="resultado-puesta"]')?.textContent).toContain('Funciona');
    // Dónde se consigue la clave: pasos y enlace, al abrir «Cambiar clave».
    tarjeta('deepseek')?.querySelector<HTMLButtonElement>('[data-prueba="cambiar"]')?.click();
    fixture.detectChanges();
    expect(el().querySelectorAll('[data-prueba="pasos"] li').length).toBe(2);
    expect(uno('[data-prueba="pagina-claves"]')?.getAttribute('href')).toBe('https://platform.deepseek.com/api_keys');
    expect(el().textContent ?? '').not.toMatch(/saldo|USD/i);
  });

  it('«Probar esta clave»: la prueba sin guardarla, el campo no se vacía y la clave no queda en el componente', async () => {
    await montar(() => of(vista()));
    servicio.probar.and.returnValue(of({ proveedor: 'deepseek', que: 'clave_nueva', resultado: 'rechazada', mensaje: 'La clave no sirve: DeepSeek no la aceptó.' }));
    tarjeta('deepseek')?.querySelector<HTMLButtonElement>('[data-prueba="cambiar"]')?.click();
    fixture.detectChanges();
    const clave = uno('[data-prueba="clave"]') as HTMLInputElement;
    clave.value = CLAVE;
    uno('[data-prueba="probar-nueva"]')?.click();
    fixture.detectChanges();
    expect(servicio.probar).toHaveBeenCalledOnceWith('deepseek', CLAVE);
    expect(servicio.solicitar).not.toHaveBeenCalled();
    expect(clave.value).toBe(CLAVE, 'para poder guardarla después sin volver a pegarla');
    expect(uno('[data-prueba="resultado-nueva"]')?.textContent).toContain('La clave no sirve');
    const componente = fixture.componentInstance as unknown as Record<string, unknown>;
    const estadoInterno = Object.keys(componente)
      .map(k => {
        const v = componente[k];
        return typeof v === 'function' && 'set' in (v as object) ? JSON.stringify((v as () => unknown)()) : '';
      })
      .join('|');
    expect(estadoInterno).not.toContain(CLAVE);
    // Una clave con un formato imposible ni se envía a probar.
    servicio.probar.calls.reset();
    clave.value = 'corta';
    uno('[data-prueba="probar-nueva"]')?.click();
    fixture.detectChanges();
    expect(servicio.probar).not.toHaveBeenCalled();
    expect(uno('[data-prueba="error-formulario"]')).not.toBeNull();
  });

  it('formato malo o sin código: no envía, lo dice, y el campo también se vacía', async () => {
    await montar(() => of(vista()));
    tarjeta('deepseek')?.querySelector<HTMLButtonElement>('[data-prueba="cambiar"]')?.click();
    fixture.detectChanges();
    const formulario = uno('[data-prueba="formulario"]') as HTMLFormElement;
    const clave = formulario.querySelector<HTMLInputElement>('[data-prueba="clave"]')!;
    clave.value = `${CLAVE} con espacio`;
    formulario.querySelector<HTMLInputElement>('[data-prueba="codigo"]')!.value = '123456';
    formulario.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(servicio.solicitar).not.toHaveBeenCalled();
    expect(clave.value).toBe('');
    expect(uno('[data-prueba="error-formulario"]')?.textContent).toContain('sin espacios ni comillas');
    expect(uno('[data-prueba="error-formulario"]')?.textContent).not.toContain(CLAVE);

    clave.value = CLAVE;
    formulario.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(servicio.solicitar).not.toHaveBeenCalled();
    expect(uno('[data-prueba="error-formulario"]')?.textContent).toContain('6 dígitos');
  });

  it('403 al enviar (código del segundo factor): enseña el mensaje del servidor y deja el formulario vacío', async () => {
    await montar(() => of(vista()));
    servicio.solicitar.and.returnValue(throwError(() => prohibido('El código del segundo factor no es válido. Escribe el de tu aplicación en este momento.')));
    tarjeta('deepseek')?.querySelector<HTMLButtonElement>('[data-prueba="cambiar"]')?.click();
    fixture.detectChanges();
    const formulario = uno('[data-prueba="formulario"]') as HTMLFormElement;
    formulario.querySelector<HTMLInputElement>('[data-prueba="clave"]')!.value = CLAVE;
    formulario.querySelector<HTMLInputElement>('[data-prueba="codigo"]')!.value = '000000';
    formulario.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(uno('[data-prueba="error-formulario"]')?.textContent).toContain('segundo factor no es válido');
    expect(formulario.querySelector<HTMLInputElement>('[data-prueba="clave"]')!.value).toBe('');
  });

  it('403 al cargar (sin permiso): enseña el mensaje del servidor, nada de los servicios', async () => {
    await montar(() => throwError(() => prohibido('Las claves de API exigen el segundo factor activo. Actívalo en Ajustes → Seguridad y vuelve.')), true);
    expect(uno('[data-prueba="prohibido"]')?.textContent).toContain('segundo factor activo');
    expect(tarjeta('deepseek')).toBeNull();
    expect(uno('a[href="/panel/ajustes"]')).not.toBeNull();
  });

  it('un proveedor nuevo (Anthropic) funciona igual: tarjeta, clave que no vuelve y aviso de que no cambia el modelo', async () => {
    const base = vista();
    const anthropic = {
      ...base.proveedores[0],
      id: 'anthropic' as const,
      nombre: 'Anthropic (Claude)',
      uso: 'Modelo alternativo del agente de IA.',
      clavePresente: false,
      huellaActual: null,
    };
    await montar(() =>
      of(vista({ proveedores: [...base.proveedores, anthropic], historial: [solicitud({ id: 'h-3', proveedor: 'anthropic', huella: 'AN01' })] })),
    );
    const tarjetaNueva = tarjeta('anthropic');
    expect(tarjetaNueva?.querySelector('[data-prueba="clave-actual"]')?.textContent).toContain('Sin clave puesta');
    expect(el().querySelector('[data-prueba="historial"] tbody tr')?.textContent).toContain('Anthropic (Claude)');

    const respuesta = new Subject<{ solicitud: SolicitudClave }>();
    servicio.solicitar.and.returnValue(respuesta.asObservable());
    tarjetaNueva?.querySelector<HTMLButtonElement>('[data-prueba="cambiar"]')?.click();
    fixture.detectChanges();
    const formulario = uno('[data-prueba="formulario"]') as HTMLFormElement;
    expect(formulario.textContent).toContain('Modelo y protección');
    const clave = formulario.querySelector<HTMLInputElement>('[data-prueba="clave"]')!;
    expect(clave.type).toBe('password');
    clave.value = CLAVE;
    formulario.querySelector<HTMLInputElement>('[data-prueba="codigo"]')!.value = '123456';
    formulario.dispatchEvent(new Event('submit', { cancelable: true }));
    fixture.detectChanges();
    expect(servicio.solicitar).toHaveBeenCalledOnceWith({ proveedor: 'anthropic', clave: CLAVE, codigo: '123456' });
    expect(clave.value).toBe('');

    respuesta.next({ solicitud: solicitud({ proveedor: 'anthropic', huella: '6789' }) });
    respuesta.complete();
    fixture.detectChanges();
    expect(uno('[data-prueba="aviso"]')?.textContent).toContain('Clave de Anthropic (Claude) terminada en …6789');
    expect(el().textContent).not.toContain(CLAVE);
  });

  it('sin sesión: «inicia sesión» en una pestaña aparte', async () => {
    await montar(() => throwError(() => new SinSesion()), true);
    expect(uno('[data-prueba="sin-sesion"]')).not.toBeNull();
    const abrir = spyOn(window, 'open');
    uno('[data-prueba="entrar"]')?.click();
    expect(abrir).toHaveBeenCalledWith('/entrar', '_blank', 'noopener');
  });

  it('saldo del proveedor (cuando lo da), «Avisarme cuando baje de…» y el aviso si ya está por debajo; la voz no lo repite', async () => {
    const base = vista();
    const conSaldo = vista({
      proveedores: [
        {
          ...base.proveedores[0]!,
          saldo: { disponible: true, valor: 3.5, moneda: 'USD', leidoEn: '2026-11-28T15:00:00.000Z', motivo: null, paginaFacturacion: null },
          umbralAviso: { valor: 5, moneda: 'USD' },
          bajoUmbral: true,
        },
        { ...base.proveedores[1]!, saldo: { disponible: true, valor: 9, moneda: 'USD', leidoEn: null } },
        {
          id: 'anthropic',
          nombre: 'Anthropic',
          uso: 'Modelo de respaldo [EJEMPLO].',
          servicio: 'llm-gateway',
          clavePresente: true,
          huellaActual: 'AA11',
          enCurso: null,
          saldo: { disponible: false, valor: null, moneda: null, leidoEn: null, motivo: null, paginaFacturacion: 'https://platform.claude.com/settings/billing' },
          umbralAviso: null,
        },
      ],
    });
    await montar(() => of(conSaldo));
    const ds = tarjeta('deepseek')!;
    expect(ds.querySelector('[data-prueba="saldo"]')?.textContent).toContain('3,50 USD');
    expect(ds.querySelector('[data-prueba="saldo-bajo"]')?.textContent).toContain('por debajo de tu aviso (5 USD)');
    expect(ds.querySelector<HTMLInputElement>('[data-prueba="umbral"] input')!.value).toBe('5');
    // ElevenLabs: su saldo vive en «Conexiones › Voz».
    expect(tarjeta('elevenlabs')?.querySelector('[data-prueba="saldo"]')).toBeNull();
    // Sin cifra: lo dice y enlaza la página del proveedor; sin aviso que configurar.
    const an = tarjeta('anthropic')!;
    expect(an.querySelector('[data-prueba="saldo"]')?.textContent).toContain('Este proveedor no muestra su saldo aquí; revísalo en su página.');
    expect(an.querySelector('[data-prueba="pagina-facturacion"]')?.getAttribute('href')).toBe('https://platform.claude.com/settings/billing');
    expect(an.querySelector('[data-prueba="umbral"]')).toBeNull();
    // Cambiar el aviso: aparece «Guardar aviso» y manda la cifra; vacío lo quita (null).
    const campo = ds.querySelector<HTMLInputElement>('[data-prueba="umbral"] input')!;
    campo.value = '2,5';
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    ds.querySelector<HTMLButtonElement>('[data-prueba="guardar-umbral"]')!.click();
    fixture.detectChanges();
    expect(servicio.guardarUmbral).toHaveBeenCalledWith('deepseek', 2.5);
    campo.value = '';
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    ds.querySelector<HTMLButtonElement>('[data-prueba="guardar-umbral"]')!.click();
    expect(servicio.guardarUmbral).toHaveBeenCalledWith('deepseek', null);
  });
});

describe('ServiciosClavesComponent · se refresca sola', () => {
  /** La pestaña siempre visible y sin diálogos: el reloj lo maneja `tick`. */
  const atencion = { visible: () => true, dialogoAbierto: () => false, alVolver: new Subject<void>().asObservable() };
  let leer: jasmine.Spy;

  beforeEach(async () => {
    leer = jasmine.createSpy('vista').and.returnValue(of(vista()));
    await TestBed.configureTestingModule({
      imports: [ServiciosClavesComponent],
      providers: [
        { provide: ClavesApiService, useValue: { vista: leer, solicitar: jasmine.createSpy('solicitar') } },
        { provide: AtencionPagina, useValue: atencion },
      ],
    }).compileComponents();
  });

  it('una solicitud pendiente pasa a aplicada sin tocar nada; si el refresco falla, se queda lo que había', fakeAsync(() => {
    leer.and.returnValue(of(vista({ historial: [solicitud()] })));
    const f = TestBed.createComponent(ServiciosClavesComponent);
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    expect(el.textContent).toContain(NOMBRE_ESTADO_SOLICITUD.pendiente);

    leer.and.returnValue(of(vista({ historial: [solicitud({ estado: 'aplicada', procesadaEn: '2026-10-25T15:10:00.000Z' })] })));
    tick(INTERVALO_MS);
    f.detectChanges();
    expect(leer).toHaveBeenCalledTimes(2);
    expect(el.textContent).toContain(NOMBRE_ESTADO_SOLICITUD.aplicada);

    leer.and.returnValue(throwError(() => ({ codigo: 'error_interno', mensaje: 'Caído [EJEMPLO]', detalles: [], solicitudId: null, estado: 502 })));
    tick(INTERVALO_MS);
    f.detectChanges();
    expect(el.querySelector('[data-proveedor="deepseek"]')).not.toBeNull();
    expect(el.querySelector('[data-prueba="error"]')).toBeNull();
    expect(el.querySelector('[data-prueba="sin-actualizar"]')?.textContent).toContain('No pudimos actualizar los servicios');
    f.destroy();
  }));

  it('con el formulario de una clave abierto no refresca', fakeAsync(() => {
    const f = TestBed.createComponent(ServiciosClavesComponent);
    f.detectChanges();
    f.componentInstance.abrirCambio('deepseek');
    f.detectChanges();
    tick(INTERVALO_MS * 3);
    expect(leer).toHaveBeenCalledTimes(1);
    f.componentInstance.abrirCambio('deepseek');
    tick(INTERVALO_MS);
    expect(leer).toHaveBeenCalledTimes(2);
    f.destroy();
  }));
});

describe('páginas de «Servicios y claves»', () => {
  const servicio = { vista: () => of(vista()), solicitar: () => of({ solicitud: solicitud() }) };

  it('/panel/ia/claves («Proveedores y claves»): cabecera con la frase de para qué sirve, y la sección', async () => {
    await TestBed.configureTestingModule({ imports: [ClavesComponent], providers: [{ provide: ClavesApiService, useValue: servicio }] }).compileComponents();
    const f = TestBed.createComponent(ClavesComponent);
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toContain('Proveedores y claves');
    expect(el.querySelector('app-cabecera-pagina')?.textContent).toContain('Los servicios externos que la IA usa');
    expect(el.querySelector('app-servicios-claves')).not.toBeNull();
  });

  it('/chatwoot-claves: la sección en modo Chatwoot', async () => {
    await TestBed.configureTestingModule({ imports: [ChatwootClavesComponent], providers: [{ provide: ClavesApiService, useValue: servicio }] }).compileComponents();
    const f = TestBed.createComponent(ChatwootClavesComponent);
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('[data-prueba="titulo"]')?.textContent).toContain('Servicios y claves');
    expect(el.querySelector('[data-proveedor="deepseek"]')).not.toBeNull();
  });
});
