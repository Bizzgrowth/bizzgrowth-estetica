import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { of, throwError } from 'rxjs';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import {
  AgenteService,
  type OperacionAgente,
  type ProveedorLlm,
  type VistaAgente,
} from '../../../core/shared/services/agente.service';
import type { ErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { ModeloAgenteComponent } from './modelo-agente.component';
import { botonDelSelector, elegirOpcion, valorDelSelector } from '../../../core/shared/components/selector/selector.testing';
import { leerNumero, limpiarRespaldo, mover, NUMEROS_ABUSO, operacionVacia, senalesParaGuardar } from './modelo-agente';

/**
 * «Modelo y protección» contra el contrato 3.2 de `/api/agente-ia`.
 *
 * Lo que se fija: la página carga lo del servidor; un proveedor sin clave no
 * se puede elegir; el respaldo nunca lleva al principal y se reordena; los
 * interruptores solo los ve owner/admin; un número fuera de rango no sale;
 * «Restablecer» manda todo `null`; el PATCH lleva el bloque `operacion` justo,
 * y un rol de negocio solo manda `abuso`; 400 y 403 se explican; la lectura
 * va por la caché común y un refresco nunca pisa lo que no se ha guardado.
 * Datos inventados.
 */

const OPERACION: OperacionAgente = {
  llmProveedor: 'deepseek',
  llmRespaldo: ['openai', 'gemini'],
  abuso: {
    proteccion: true,
    mensajesConversacion: 25,
    mensajesContacto: null,
    llamadasConversacionDia: null,
    llamadasContactoDia: null,
    intentos: null,
    pausaMin: null,
  },
  cerebro: null,
  revisor: null,
  trasTraspaso: { responde: true, senales: ['escribe', 'nota'] },
};

/** `null` imita un backend anterior al contrato 3.2: sin `operacion` ni `proveedoresConClave`. */
function vista(operacion: OperacionAgente | null = OPERACION, conClave: ProveedorLlm[] = ['deepseek', 'openai', 'gemini']): VistaAgente {
  return {
    configuracion: {
      nombreAgente: 'Asistente virtual [EJEMPLO]',
      textoIdentificacion: 'Soy el asistente virtual del negocio [EJEMPLO].',
      tono: 'calido',
      instruccionesPropias: '',
      frasesPreferidas: '',
      frasesProhibidas: '',
      respuestaNoSe: 'No tengo esa información todavía.',
      insistenciasAntesDeEscalar: 2,
      respondeFueraDeHorario: true,
      textoFueraDeHorario: 'Te respondemos en el siguiente horario.',
      actualizadoEn: null,
      actualizadoPor: null,
    },
    guardasFijas: '',
    ...(operacion ? { operacion, proveedoresConClave: conClave } : {}),
  };
}

const error = (estado: number, mensaje: string, detalles: ErrorApi['detalles'] = []): ErrorApi => ({
  // Como lo arma el backend: 403 es `ErrorProhibido`; 422, `ErrorValidacion`.
  codigo: estado === 403 ? 'prohibido' : 'validacion',
  mensaje,
  detalles,
  solicitudId: null,
  estado,
});

describe('ModeloAgenteComponent («Modelo y protección»)', () => {
  let fixture: ComponentFixture<ModeloAgenteComponent>;
  let componente: ModeloAgenteComponent;
  let agente: jasmine.SpyObj<AgenteService>;
  let dialogo: { open: jasmine.Spy };

  async function montar(opciones: {
    rol?: 'owner' | 'admin' | 'user';
    permisos?: string[];
    respuesta?: () => ReturnType<AgenteService['obtener']>;
    /** `plataforma`: la vista de «Avanzado (plataforma)»; sin decir, la del negocio («Modelo y protección»). */
    vista?: 'negocio' | 'plataforma';
  } = {}): Promise<void> {
    const permisos = opciones.permisos ?? ['ia:gestionar'];
    agente = jasmine.createSpyObj<AgenteService>('AgenteService', ['obtener', 'guardar']);
    agente.obtener.and.callFake(opciones.respuesta ?? (() => of(vista())));
    agente.guardar.and.callFake(() => of(vista()));
    dialogo = { open: jasmine.createSpy('open').and.returnValue({ afterClosed: () => of(true) }) };
    await TestBed.configureTestingModule({
      imports: [ModeloAgenteComponent],
      providers: [
        { provide: AgenteService, useValue: agente },
        { provide: NotificadorService, useValue: jasmine.createSpyObj('NotificadorService', ['exito', 'error', 'aviso']) },
        {
          provide: SesionService,
          useValue: {
            puede: (permiso: string) => permisos.includes(permiso),
            usuario: signal({ id: 'u-prueba', rol: opciones.rol ?? 'admin' }),
            // La caché de lecturas (`AlmacenDatos`) separa por usuario y cuenta.
            cuentaActiva: signal(null),
            cuentaId: () => 'cuenta-prueba',
          },
        },
      ],
    })
      .overrideComponent(ModeloAgenteComponent, { add: { providers: [{ provide: MatDialog, useValue: dialogo }] } })
      .compileComponents();
    fixture = TestBed.createComponent(ModeloAgenteComponent);
    componente = fixture.componentInstance;
    if (opciones.vista) fixture.componentRef.setInput('vista', opciones.vista);
    fixture.detectChanges();
    // La lectura va por la caché común: lo que llega se pone en el formulario en la siguiente vuelta.
    await fixture.whenStable();
    fixture.detectChanges();
  }

  const el = () => fixture.nativeElement as HTMLElement;
  const uno = <T extends HTMLElement = HTMLElement>(selector: string) => el().querySelector<T>(selector);
  const respaldoEnPantalla = () =>
    Array.from(el().querySelectorAll('[data-respaldo]'), li => li.getAttribute('data-respaldo'));
  const numero = (clave: string) => uno<HTMLInputElement>(`[data-numero="${clave}"]`)!;

  function escribir(clave: string, valor: string): void {
    const campo = numero(clave);
    campo.value = valor;
    campo.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  function elegirProveedor(valor: string): void {
    elegirOpcion(el(), '[data-prueba="proveedor"]', valor);
    fixture.detectChanges();
  }

  /** Una opción del desplegable de proveedor (`app-opcion`), con `disabled` como en el `<option>` de antes. */
  const opcionProveedor = (valor: string) => {
    const opcion = uno(`[data-prueba="proveedor"] app-opcion[data-valor="${valor}"]`)!;
    return { disabled: opcion.getAttribute('aria-disabled') === 'true', textContent: opcion.textContent };
  };

  it('carga lo del servidor: proveedor, respaldo en orden y números (vacío = lo del servidor)', async () => {
    await montar();
    expect(agente.obtener).toHaveBeenCalledTimes(1);
    expect(el().querySelector('h1')?.textContent).toContain('Modelo y protección');
    expect(valorDelSelector(el(), '[data-prueba="proveedor"]')).toBe('deepseek');
    expect(respaldoEnPantalla()).toEqual(['openai', 'gemini']);
    expect(numero('mensajesConversacion').value).toBe('25');
    expect(numero('mensajesContacto').value).toBe('');
    expect(numero('mensajesContacto').placeholder).toBe('De siempre: 40');
    expect(uno<HTMLInputElement>('[data-proteccion="si"]')!.checked).toBeTrue();
    // Nada tocado: no hay nada que guardar.
    expect(uno<HTMLButtonElement>('[data-prueba="guardar"]')!.disabled).toBeTrue();
    expect(uno('[data-prueba="sin-soporte"]')).toBeNull();
  });

  it('un backend sin `operacion` todavía: todo vacío, DeepSeek disponible y lo dice', async () => {
    await montar({ respuesta: () => of(vista(null)) });
    expect(uno('[data-prueba="sin-soporte"]')).not.toBeNull();
    expect(valorDelSelector(el(), '[data-prueba="proveedor"]')).toBe('');
    expect(opcionProveedor('deepseek').disabled).toBeFalse();
    expect(opcionProveedor('openai').disabled).toBeTrue();
  });

  it('un proveedor sin clave aparece deshabilitado, con «sin clave», y no se puede agregar al respaldo', async () => {
    await montar();
    const anthropic = opcionProveedor('anthropic');
    expect(anthropic.disabled).toBeTrue();
    expect(anthropic.textContent).toContain('sin clave');
    expect(opcionProveedor('openai').disabled).toBeFalse();
    expect(opcionProveedor('').textContent).toContain('El de siempre');
    const agregar = uno<HTMLButtonElement>('[data-agregar="anthropic"]')!;
    expect(agregar.disabled).toBeTrue();
    expect(agregar.textContent).toContain('sin clave');
    componente.agregarRespaldo('anthropic');
    expect(componente.respaldo()).toEqual(['openai', 'gemini']);
  });

  it('el respaldo nunca lleva al principal y se reordena con subir/bajar', async () => {
    await montar();
    expect(respaldoEnPantalla()).not.toContain('deepseek');
    expect(uno('[data-agregar="deepseek"]')).toBeNull();
    // El primero no sube y el último no baja.
    expect(uno<HTMLButtonElement>('[data-mover="subir-openai"]')!.disabled).toBeTrue();
    expect(uno<HTMLButtonElement>('[data-mover="bajar-gemini"]')!.disabled).toBeTrue();

    uno<HTMLButtonElement>('[data-mover="bajar-openai"]')!.click();
    fixture.detectChanges();
    expect(respaldoEnPantalla()).toEqual(['gemini', 'openai']);
    expect(uno('[data-prueba="anuncio"]')?.textContent).toContain('OpenAI pasa al puesto 2');

    // Si el principal pasa a ser uno del respaldo, sale del respaldo.
    elegirProveedor('gemini');
    expect(respaldoEnPantalla()).toEqual(['openai']);
    expect(uno('[data-agregar="gemini"]')).toBeNull();
    expect(uno('[data-agregar="deepseek"]')).not.toBeNull();

    uno<HTMLButtonElement>('[data-agregar="deepseek"]')!.click();
    fixture.detectChanges();
    expect(respaldoEnPantalla()).toEqual(['openai', 'deepseek']);
    uno<HTMLButtonElement>('[data-quitar="openai"]')!.click();
    fixture.detectChanges();
    expect(respaldoEnPantalla()).toEqual(['deepseek']);
  });

  it('un rol de negocio no ve los interruptores de redacción, pero sí elige el servicio principal y el respaldo', async () => {
    await montar({ rol: 'user' });
    expect(uno('[data-prueba="interruptores"]')).toBeNull();
    expect(uno('[data-cerebro]')).toBeNull();
    expect(uno('[data-revisor]')).toBeNull();
    expect(botonDelSelector(el(), '[data-prueba="proveedor"]').disabled).toBeFalse();
    expect(uno('[data-mover="bajar-openai"]')).not.toBeNull();
    expect(uno('[data-prueba="explicacion-respaldo"]')?.textContent).toContain('la IA sigue sola con el siguiente de la lista');
    // Los límites de abuso sí: los cubre ia:gestionar.
    expect(numero('intentos').disabled).toBeFalse();
  });

  for (const rol of ['admin', 'owner'] as const) {
    it(`${rol} ve los interruptores de tres estados en «Avanzado (plataforma)», y no en «Modelo y protección»`, async () => {
      await montar({ rol, vista: 'plataforma' });
      expect(uno('[data-prueba="interruptores"]')).not.toBeNull();
      expect(uno<HTMLInputElement>('[data-cerebro=""]')!.checked).toBeTrue();
      expect(uno('[data-cerebro="herramientas"]')).not.toBeNull();
      expect(uno('[data-revisor="encendido"]')).not.toBeNull();
      // Cada ajuste vive en una sola vista: el servicio principal y la protección son del negocio.
      expect(uno('[data-prueba="proveedor"]')).toBeNull();
      expect(uno('[data-proteccion="si"]')).toBeNull();
      expect(el().querySelector('h1')).toBeNull();
      TestBed.resetTestingModule();
      await montar({ rol });
      expect(uno('[data-prueba="interruptores"]')).toBeNull();
      expect(uno('[data-prueba="tras-traspaso"]')).toBeNull();
      expect(botonDelSelector(el(), '[data-prueba="proveedor"]').disabled).toBeFalse();
    });
  }

  it('los límites técnicos (llamadas al modelo) van en la vista de la plataforma; los de mensajes, en la del negocio', async () => {
    await montar();
    expect(uno('[data-numero="llamadasConversacionDia"]')).toBeNull();
    expect(uno('[data-numero="mensajesConversacion"]')).not.toBeNull();
    expect(el().textContent ?? '').not.toMatch(/servidor/i);
    TestBed.resetTestingModule();
    await montar({ vista: 'plataforma' });
    expect(uno('[data-numero="llamadasConversacionDia"]')).not.toBeNull();
    expect(uno('[data-numero="mensajesConversacion"]')).toBeNull();
  });

  it('sin ia:gestionar todo es de solo lectura y no hay botones de guardar', async () => {
    await montar({ rol: 'user', permisos: [] });
    expect(uno('[data-prueba="solo-lectura"]')).not.toBeNull();
    expect(numero('intentos').disabled).toBeTrue();
    // Lo deshabilita su fieldset: la propiedad del input no cambia, el estado efectivo sí.
    expect(uno('[data-proteccion="si"]')!.matches(':disabled')).toBeTrue();
    expect(uno('[data-prueba="guardar"]')).toBeNull();
    expect(uno('[data-prueba="restablecer"]')).toBeNull();
    componente.guardar();
    expect(agente.guardar).not.toHaveBeenCalled();
  });

  it('un número fuera de rango o no entero no se envía y se dice por qué', async () => {
    await montar();
    escribir('mensajesConversacion', '501');
    expect(uno('[data-error="mensajesConversacion"]')?.textContent).toContain('entre 1 y 500');
    expect(numero('mensajesConversacion').getAttribute('aria-invalid')).toBe('true');
    escribir('pausaMin', '2.5');
    expect(uno('[data-error="pausaMin"]')?.textContent).toContain('entre 1 y 1440');
    escribir('intentos', '0');
    expect(uno('[data-error="intentos"]')).not.toBeNull();

    uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
    fixture.detectChanges();
    expect(agente.guardar).not.toHaveBeenCalled();
    expect(uno('[data-prueba="error-guardar"]')?.textContent).toContain('Revisa los campos marcados');
  });

  it('el PATCH lleva el bloque `operacion` completo (owner/admin), con vacío = null: lo del negocio…', async () => {
    await montar({ rol: 'admin' });
    elegirProveedor('openai');
    uno<HTMLButtonElement>('[data-agregar="deepseek"]')!.click();
    fixture.detectChanges();
    uno<HTMLButtonElement>('[data-mover="subir-deepseek"]')!.click();
    fixture.detectChanges();
    uno<HTMLInputElement>('[data-proteccion=""]')!.click();
    escribir('mensajesConversacion', '');
    escribir('pausaMin', '1440');
    uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
    fixture.detectChanges();

    expect(agente.guardar).toHaveBeenCalledOnceWith({
      operacion: {
        llmProveedor: 'openai',
        llmRespaldo: ['deepseek', 'gemini'],
        abuso: {
          proteccion: null,
          mensajesConversacion: null,
          mensajesContacto: null,
          llamadasConversacionDia: null,
          llamadasContactoDia: null,
          intentos: null,
          pausaMin: 1440,
        },
        cerebro: null,
        revisor: null,
        trasTraspaso: { responde: true, senales: ['escribe', 'nota'] },
      },
    });
  });

  it('…y lo de la plataforma, en «Avanzado (plataforma)»', async () => {
    await montar({ rol: 'admin', vista: 'plataforma' });
    uno<HTMLInputElement>('[data-cerebro="herramientas"]')!.click();
    uno<HTMLInputElement>('[data-revisor="encendido"]')!.click();
    escribir('llamadasContactoDia', '180');
    uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
    fixture.detectChanges();

    expect(agente.guardar).toHaveBeenCalledOnceWith({
      operacion: {
        llmProveedor: 'deepseek',
        llmRespaldo: ['openai', 'gemini'],
        abuso: { ...OPERACION.abuso, llamadasContactoDia: 180 },
        cerebro: 'herramientas',
        revisor: 'encendido',
        trasTraspaso: { responde: true, senales: ['escribe', 'nota'] },
      },
    });
  });

  it('un respaldo vacío viaja como null, no como lista vacía', async () => {
    await montar();
    uno<HTMLButtonElement>('[data-quitar="openai"]')!.click();
    fixture.detectChanges();
    uno<HTMLButtonElement>('[data-quitar="gemini"]')!.click();
    fixture.detectChanges();
    expect(uno('[data-prueba="respaldo-vacio"]')).not.toBeNull();
    uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
    expect(agente.guardar.calls.mostRecent().args[0].operacion?.llmRespaldo).toBeNull();
  });

  it('un rol de negocio no manda los interruptores de redacción (el servidor los rechazaría): sí el servicio y el respaldo', async () => {
    await montar({ rol: 'user' });
    escribir('intentos', '5');
    uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
    expect(agente.guardar).toHaveBeenCalledOnceWith({
      operacion: {
        llmProveedor: OPERACION.llmProveedor,
        llmRespaldo: OPERACION.llmRespaldo,
        abuso: {
          proteccion: true,
          mensajesConversacion: 25,
          mensajesContacto: null,
          llamadasConversacionDia: null,
          llamadasContactoDia: null,
          intentos: 5,
          pausaMin: null,
        },
      },
    });
  });

  it('«Volver a lo de siempre» pide confirmación y deja en null lo del negocio (no lo de la plataforma)', async () => {
    await montar({ rol: 'owner' });
    dialogo.open.and.returnValue({ afterClosed: () => of(false) });
    uno<HTMLButtonElement>('[data-prueba="restablecer"]')!.click();
    expect(dialogo.open).toHaveBeenCalledTimes(1);
    expect(agente.guardar).not.toHaveBeenCalled();

    dialogo.open.and.returnValue({ afterClosed: () => of(true) });
    uno<HTMLButtonElement>('[data-prueba="restablecer"]')!.click();
    // El bloque completo con cada campo en null: `operacion: null` el backend lo rechaza (422).
    expect(agente.guardar).toHaveBeenCalledOnceWith({
      operacion: {
        llmProveedor: null,
        llmRespaldo: null,
        abuso: {
          proteccion: null,
          mensajesConversacion: null,
          mensajesContacto: null,
          llamadasConversacionDia: null,
          llamadasContactoDia: null,
          intentos: null,
          pausaMin: null,
        },
        cerebro: null,
        revisor: null,
        trasTraspaso: { responde: true, senales: ['escribe', 'nota'] },
      },
    });
  });

  it('en «Avanzado (plataforma)», «Volver a lo de siempre» deja en null solo lo de la plataforma', async () => {
    await montar({ rol: 'owner', vista: 'plataforma', respuesta: () => of(vista({ ...OPERACION, cerebro: 'herramientas', revisor: 'encendido' })) });
    uno<HTMLButtonElement>('[data-prueba="restablecer"]')!.click();
    expect(agente.guardar).toHaveBeenCalledOnceWith({
      operacion: {
        llmProveedor: 'deepseek',
        llmRespaldo: ['openai', 'gemini'],
        abuso: OPERACION.abuso,
        cerebro: null,
        revisor: null,
        trasTraspaso: { responde: null, senales: null },
      },
    });
  });

  it('un rol de negocio restablece el servicio, el respaldo y los límites, sin los interruptores de redacción', async () => {
    await montar({ rol: 'user' });
    uno<HTMLButtonElement>('[data-prueba="restablecer"]')!.click();
    expect(dialogo.open.calls.mostRecent().args[1].data.destructivo).toBeTrue();
    expect(agente.guardar).toHaveBeenCalledOnceWith({ operacion: { llmProveedor: null, llmRespaldo: null, abuso: operacionVacia().abuso } });
  });

  it('cambiar el servicio principal pide confirmación en rojo diciendo qué cambia; si se cancela, no se guarda', async () => {
    await montar({ rol: 'user' });
    dialogo.open.and.returnValue({ afterClosed: () => of(false) });
    componente.elegirProveedor('openai');
    fixture.detectChanges();
    uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
    const datos = dialogo.open.calls.mostRecent().args[1].data;
    expect(datos.destructivo).toBeTrue();
    expect(datos.mensaje).toContain('la IA escribe con OpenAI');
    expect(agente.guardar).not.toHaveBeenCalled();
    dialogo.open.and.returnValue({ afterClosed: () => of(true) });
    uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
    expect(agente.guardar.calls.mostRecent().args[0].operacion?.llmProveedor).toBe('openai');
  });

  it('422 del servidor (validación): enseña su mensaje y cada campo señalado con su nombre legible', async () => {
    await montar();
    agente.guardar.and.returnValue(
      throwError(() =>
        error(422, 'Revisa la configuración.', [
          { campo: 'operacion.llmRespaldo', mensaje: 'No puede incluir al proveedor principal.' },
          { campo: 'operacion.abuso.intentos', mensaje: 'Entre 1 y 20.' },
        ]),
      ),
    );
    escribir('intentos', '4');
    uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
    fixture.detectChanges();
    const banda = uno('[data-prueba="error-guardar"]')!;
    expect(banda.getAttribute('role')).toBe('alert');
    expect(banda.textContent).toContain('No se guardó: revisa estos valores');
    expect(banda.textContent).toContain('Revisa la configuración.');
    expect(banda.textContent).toContain('Respaldo: No puede incluir al proveedor principal.');
    expect(banda.textContent).toContain('Intentos antes de pausar: Entre 1 y 20.');
    expect(uno<HTMLButtonElement>('[data-prueba="guardar"]')!.disabled).toBeFalse();
  });

  it('400 (por compatibilidad) se explica igual que 422', async () => {
    await montar();
    agente.guardar.and.returnValue(
      throwError(() => error(400, 'Cuerpo inválido.', [{ campo: 'operacion.abuso.pausaMin', mensaje: 'Entre 1 y 1440.' }])),
    );
    escribir('pausaMin', '60');
    uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
    fixture.detectChanges();
    const banda = uno('[data-prueba="error-guardar"]')!;
    expect(banda.textContent).toContain('No se guardó: revisa estos valores');
    expect(banda.textContent).toContain('Pausa: Entre 1 y 1440.');
  });

  it('el respaldo admite como mucho 3: con el principal en «servidor» no deja poner el cuarto', async () => {
    const todos: ProveedorLlm[] = ['deepseek', 'anthropic', 'openai', 'gemini'];
    await montar({ respuesta: () => of(vista({ ...OPERACION, llmProveedor: null, llmRespaldo: ['deepseek', 'openai', 'gemini'] }, todos)) });
    expect(respaldoEnPantalla()).toEqual(['deepseek', 'openai', 'gemini']);
    expect(uno('[data-agregar="anthropic"]')).toBeNull();
    expect(uno('[data-prueba="respaldo-lleno"]')?.textContent).toContain('Caben 3');
    componente.agregarRespaldo('anthropic');
    expect(componente.respaldo().length).toBe(3);

    uno<HTMLButtonElement>('[data-quitar="openai"]')!.click();
    fixture.detectChanges();
    expect(uno('[data-prueba="respaldo-lleno"]')).toBeNull();
    expect(uno<HTMLButtonElement>('[data-agregar="anthropic"]')!.disabled).toBeFalse();
  });

  it('si el PATCH devuelve el respaldo en null, la lista queda vacía y sin cambios pendientes', async () => {
    await montar();
    agente.guardar.and.returnValue(of(vista({ ...OPERACION, llmRespaldo: null })));
    // Tras guardar se vuelve a leer: el servidor ya devuelve lo guardado.
    agente.obtener.and.returnValue(of(vista({ ...OPERACION, llmRespaldo: null })));
    uno<HTMLButtonElement>('[data-quitar="openai"]')!.click();
    fixture.detectChanges();
    uno<HTMLButtonElement>('[data-quitar="gemini"]')!.click();
    fixture.detectChanges();
    uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
    fixture.detectChanges();
    expect(uno('[data-prueba="respaldo-vacio"]')).not.toBeNull();
    expect(uno<HTMLButtonElement>('[data-prueba="guardar"]')!.disabled).toBeTrue();
  });

  it('403 del servidor al guardar: dice que no hay permiso, con el mensaje del servidor', async () => {
    await montar();
    agente.guardar.and.returnValue(throwError(() => error(403, 'Solo la administración de la plataforma cambia el proveedor.')));
    elegirProveedor('gemini');
    uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
    fixture.detectChanges();
    const banda = uno('[data-prueba="error-guardar"]')!;
    expect(banda.textContent).toContain('No tienes permiso para este cambio');
    expect(banda.textContent).toContain('Solo la administración de la plataforma cambia el proveedor.');
  });

  it('403 al cargar: no enseña el formulario', async () => {
    await montar({ respuesta: () => throwError(() => error(403, 'No tienes permiso para ver el agente.')) });
    expect(uno('[data-prueba="pagina"]')).toBeNull();
    expect(el().textContent).toContain('No puedes ver esta sección');
    expect(el().textContent).toContain('No tienes permiso para ver el agente.');
  });

  it('tras guardar, lo que devuelve el servidor queda como punto de partida', async () => {
    await montar();
    const guardada: OperacionAgente = { ...OPERACION, abuso: { ...OPERACION.abuso, intentos: 7 } };
    agente.guardar.and.returnValue(of(vista(guardada)));
    agente.obtener.and.returnValue(of(vista(guardada)));
    escribir('intentos', '7');
    uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
    fixture.detectChanges();
    expect(numero('intentos').value).toBe('7');
    expect(uno<HTMLButtonElement>('[data-prueba="guardar"]')!.disabled).toBeTrue();
    // Guardar invalida la caché: se vuelve a leer, aquí y en las demás pantallas del agente.
    expect(agente.obtener).toHaveBeenCalledTimes(2);
  });

  it('un refresco no pisa lo escrito sin guardar; sin cambios, sí trae lo nuevo del servidor', async () => {
    await montar();
    escribir('intentos', '9');
    agente.obtener.and.returnValue(of(vista({ ...OPERACION, abuso: { ...OPERACION.abuso, intentos: 4 } })));
    TestBed.inject(AlmacenDatos).invalidar('agente');
    fixture.detectChanges();
    expect(numero('intentos').value).toBe('9');
    // Sin nada escrito, el siguiente refresco se ve.
    escribir('intentos', '');
    agente.obtener.and.returnValue(of(vista({ ...OPERACION, abuso: { ...OPERACION.abuso, intentos: 5 } })));
    TestBed.inject(AlmacenDatos).invalidar('agente');
    fixture.detectChanges();
    expect(numero('intentos').value).toBe('5');
    expect(el().textContent).not.toContain('Actualizar');
  });

  it('si un refresco falla, deja el formulario y dice de cuándo es', async () => {
    await montar();
    agente.obtener.and.returnValue(throwError(() => error(503, 'Caído [EJEMPLO]')));
    TestBed.inject(AlmacenDatos).invalidar('agente');
    fixture.detectChanges();
    expect(uno('[data-prueba="pagina"]')).not.toBeNull();
    expect(uno('[data-prueba="sin-actualizar"]')?.textContent).toContain('No pudimos actualizar la configuración');
  });
  describe('Continuidad tras el traspaso', () => {
    const senal = (clave: string) => uno<HTMLInputElement>(`[data-senal="${clave}"]`)!;
    const responde = (v: '' | 'si' | 'no') => uno<HTMLInputElement>(`[data-tras-responde="${v}"]`)!;
    const guardarYLeer = () => {
      // El servidor devuelve lo que se guardó (y lo mismo al volver a leer, tras invalidar la caché): lo que sigue parte de ahí.
      agente.guardar.and.callFake(d => {
        const guardada = vista({ ...OPERACION, trasTraspaso: d.operacion!.trasTraspaso! });
        agente.obtener.and.returnValue(of(guardada));
        return of(guardada);
      });
      uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
      fixture.detectChanges();
      return agente.guardar.calls.mostRecent().args[0].operacion?.trasTraspaso;
    };

    it('carga lo del servidor: «Sí» y las señales marcadas', async () => {
      await montar({ rol: 'admin', vista: 'plataforma' });
      expect(uno('[data-prueba="tras-traspaso"]')).not.toBeNull();
      expect(responde('si').checked).toBeTrue();
      expect(senal('escribe').checked).toBeTrue();
      expect(senal('asigna').checked).toBeFalse();
      expect(senal('nota').checked).toBeTrue();
      expect(uno('[data-prueba="senales-servidor"]')).toBeNull();
    });

    it('«Lo de siempre» manda null; «No» manda false', async () => {
      await montar({ rol: 'admin', vista: 'plataforma' });
      responde('').click();
      fixture.detectChanges();
      expect(guardarYLeer()).toEqual({ responde: null, senales: ['escribe', 'nota'] });
      responde('no').click();
      fixture.detectChanges();
      expect(guardarYLeer()).toEqual({ responde: false, senales: ['escribe', 'nota'] });
    });

    it('las señales viajan sin repetidos y en el orden del contrato; ninguna marcada es null («las del servidor»)', async () => {
      await montar({ rol: 'owner', vista: 'plataforma' });
      senal('asigna').click();
      fixture.detectChanges();
      expect(guardarYLeer()).toEqual({ responde: true, senales: ['escribe', 'asigna', 'nota'] });
      senal('escribe').click();
      senal('asigna').click();
      senal('nota').click();
      fixture.detectChanges();
      expect(uno('[data-prueba="senales-servidor"]')?.textContent).toContain('usa las de siempre');
      expect(guardarYLeer()).toEqual({ responde: true, senales: null });
    });

    it('un backend sin `trasTraspaso` (anterior a la 069): todo en lo del servidor', async () => {
      const sinTras = { ...OPERACION } as Partial<OperacionAgente>;
      delete sinTras.trasTraspaso;
      await montar({ rol: 'admin', vista: 'plataforma', respuesta: () => of(vista(sinTras as OperacionAgente)) });
      expect(responde('').checked).toBeTrue();
      expect(['escribe', 'asigna', 'nota'].some(c => senal(c).checked)).toBeFalse();
      expect(componente.hayCambios()).toBeFalse();
    });

    it('un rol de negocio no la ve ni la manda', async () => {
      await montar({ rol: 'user' });
      expect(uno('[data-prueba="tras-traspaso"]')).toBeNull();
      expect(uno('[data-senal="escribe"]')).toBeNull();
      escribir('intentos', '5');
      uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
      expect(agente.guardar.calls.mostRecent().args[0].operacion?.trasTraspaso).toBeUndefined();
    });

    it('owner/admin sin ia:gestionar la ven de solo lectura', async () => {
      await montar({ rol: 'admin', permisos: [], vista: 'plataforma' });
      expect(uno('[data-prueba="tras-traspaso"]')).not.toBeNull();
      expect(responde('no').matches(':disabled')).toBeTrue();
      expect(senal('asigna').matches(':disabled')).toBeTrue();
    });

    it('un 422 sobre las señales se nombra en llano', async () => {
      await montar({ rol: 'admin', vista: 'plataforma' });
      agente.guardar.and.returnValue(
        throwError(() => error(422, 'Revisa la operación del agente.', [{ campo: 'operacion.trasTraspaso.senales', mensaje: 'Hay señales repetidas.' }])),
      );
      senal('asigna').click();
      fixture.detectChanges();
      uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
      fixture.detectChanges();
      expect(uno('[data-prueba="error-guardar"]')?.textContent).toContain('Qué cuenta como que una asesora tomó el control: Hay señales repetidas.');
    });

    it('senalesParaGuardar: orden del contrato, sin repetidos, vacío = null', () => {
      expect(senalesParaGuardar(['nota', 'escribe', 'nota'])).toEqual(['escribe', 'nota']);
      expect(senalesParaGuardar([])).toBeNull();
    });
  });
  // autorización de la configuración, «en orden» o «rotar», pausa y modelo de cada proveedor.
  describe('la lista del modelo: autorizados, modo, pausa y modelo', () => {
    const MODELOS: NonNullable<VistaAgente['proveedoresModelo']> = [
      { id: 'deepseek', conClave: true, autorizado: true, herramientas: true, disponible: true, modelos: [{ id: 'deepseek-flash', nombre: 'DeepSeek Flash' }] },
      { id: 'anthropic', conClave: true, autorizado: false, herramientas: true, disponible: false, modelos: [{ id: 'claude-haiku-5-5', nombre: 'Claude Haiku 5.5' }] },
      { id: 'openai', conClave: true, autorizado: true, herramientas: true, disponible: true, modelos: [{ id: 'gpt-6-luna', nombre: 'GPT-6 Luna' }] },
      { id: 'gemini', conClave: false, autorizado: true, herramientas: true, disponible: false, modelos: [{ id: 'gemini-3.6-flash', nombre: 'Gemini 3.6 Flash' }] },
    ];
    const conLista = (extra: Partial<OperacionAgente> = {}): VistaAgente => ({
      ...vista({ ...OPERACION, llmRespaldo: ['openai'], llmModo: null, llmPausaMin: null, llmModelos: null, llmAutorizados: ['deepseek', 'openai', 'gemini'], ...extra }),
      proveedoresModelo: MODELOS,
    });
    const opcion = (p: string) => opcionProveedor(p);
    const marcar = (selector: string) => {
      uno<HTMLInputElement>(selector)!.click();
      fixture.detectChanges();
    };
    const guardar = () => {
      uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
      fixture.detectChanges();
      return agente.guardar.calls.mostRecent().args[0].operacion!;
    };

    it('solo se elige un proveedor con clave Y autorizado: el resto dice por qué', async () => {
      await montar({ respuesta: () => of(conLista()) });
      expect(opcion('openai').disabled).toBeFalse();
      expect(opcion('anthropic').disabled).toBeTrue();
      expect(opcion('anthropic').textContent).toContain('sin marcar');
      expect(opcion('gemini').disabled).toBeTrue();
      expect(opcion('gemini').textContent).toContain('sin clave');
      expect(uno<HTMLButtonElement>('[data-agregar="anthropic"]')!.disabled).toBeTrue();
      // Al autorizarlo, se puede.
      marcar('[data-autorizado="anthropic"]');
      expect(opcion('anthropic').disabled).toBeFalse();
      expect(uno<HTMLButtonElement>('[data-agregar="anthropic"]')!.disabled).toBeFalse();
    });

    it('2.15 / : un servicio que el negocio no autorizó no se enseña (ni en la lista, ni en el principal, ni en el respaldo)', async () => {
      const aviso = 'Anthropic (Claude) no está autorizado por el negocio.';
      await montar({
        respuesta: () =>
          of({
            ...conLista(),
            proveedoresModelo: MODELOS.map(m => (m.id === 'anthropic' ? { ...m, listaPermitida: false, avisoListaPermitida: aviso } : { ...m, listaPermitida: true, avisoListaPermitida: null })),
          }),
      });
      expect(uno('[data-autorizado="anthropic"]')).toBeNull();
      expect(uno('[data-agregar="anthropic"]')).toBeNull();
      expect(uno<HTMLInputElement>('[data-autorizado="openai"]')!.disabled).toBeFalse();
      expect(uno('[data-prueba="autorizados"]')!.textContent).not.toMatch(/anexo|contrato|por escrito|no autorizado/i);
    });

    it('el PATCH lleva autorizados, modo, pausa y el modelo de los que están en la lista', async () => {
      await montar({ respuesta: () => of(conLista()) });
      marcar('[data-modo="rotar"]');
      const pausa = uno<HTMLInputElement>('[data-prueba="pausa-modelo"]')!;
      pausa.value = '10';
      pausa.dispatchEvent(new Event('input'));
      elegirOpcion(el(), '[data-modelo="openai"]', 'gpt-6-luna');
      fixture.detectChanges();
      expect(uno('[data-prueba="modo-ayuda"]')!.textContent).toContain('Cada respuesta la escribe el siguiente');
      const enviado = guardar();
      expect(enviado.llmModo).toBe('rotar');
      expect(enviado.llmPausaMin).toBe(10);
      expect(enviado.llmModelos).toEqual({ openai: 'gpt-6-luna' });
      expect(enviado.llmAutorizados).toEqual(['deepseek', 'openai', 'gemini']);
      expect(enviado.llmProveedor).toBe('deepseek');
      expect(enviado.llmRespaldo).toEqual(['openai']);
    });

    it('desmarcar la autorización lo saca de la lista (y del principal, subiendo el siguiente)', async () => {
      await montar({ respuesta: () => of(conLista({ llmProveedor: 'openai', llmRespaldo: ['deepseek'] })) });
      marcar('[data-autorizado="openai"]');
      expect(componente.proveedor()).toBe('deepseek');
      expect(respaldoEnPantalla()).toEqual([]);
      const enviado = guardar();
      expect(enviado.llmAutorizados).toEqual(['deepseek', 'gemini']);
      expect(enviado.llmProveedor).toBe('deepseek');
      expect(enviado.llmRespaldo).toBeNull();
    });

    it('«El de siempre» sin DeepSeek autorizado avisa que las conversaciones pasarán a una persona', async () => {
      await montar({ respuesta: () => of(conLista({ llmProveedor: null, llmRespaldo: null })) });
      expect(uno('[data-prueba="servidor-sin-autorizar"]')).toBeNull();
      marcar('[data-autorizado="deepseek"]');
      expect(uno('[data-prueba="servidor-sin-autorizar"]')?.textContent).toContain('pasarán a una persona');
    });

    it('una pausa fuera de 1 a 120 minutos se señala y no se manda', async () => {
      await montar({ respuesta: () => of(conLista()) });
      const pausa = uno<HTMLInputElement>('[data-prueba="pausa-modelo"]')!;
      pausa.value = '500';
      pausa.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      expect(uno('[data-prueba="error-pausa"]')?.textContent).toContain('entre 1 y 120');
      uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
      expect(agente.guardar).not.toHaveBeenCalled();
    });

    it('un rol del negocio con el permiso del módulo maneja la autorización y el reparto, sin los interruptores de redacción', async () => {
      await montar({ rol: 'user', respuesta: () => of(conLista()) });
      expect(uno<HTMLFieldSetElement>('[data-prueba="autorizados"]')!.disabled).toBeFalse();
      expect(uno<HTMLFieldSetElement>('[data-prueba="modo-lista"]')!.disabled).toBeFalse();
      expect(uno<HTMLInputElement>('[data-prueba="espera-modelo"]')!.disabled).toBeFalse();
      expect(uno<HTMLInputElement>('[data-prueba="pausa-modelo"]')!.disabled).toBeFalse();
      expect(uno('[data-modelo="openai"]')).not.toBeNull();
      expect(uno('[data-prueba="vista-previa"]')).not.toBeNull();
      marcar('[data-modo="rotar"]');
      const enviado = guardar();
      expect(['cerebro', 'revisor', 'trasTraspaso'].some(k => k in enviado)).toBeFalse();
      expect(enviado.llmModo).toBe('rotar');
    });

    it('cambiar el reparto o sacar un servicio de la lista pide confirmación en rojo con cada cambio en palabras', async () => {
      await montar({ rol: 'user', respuesta: () => of(conLista()) });
      dialogo.open.and.returnValue({ afterClosed: () => of(false) });
      marcar('[data-modo="rotar"]');
      uno<HTMLButtonElement>('[data-quitar="openai"]')!.click();
      fixture.detectChanges();
      uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
      const datos = dialogo.open.calls.mostRecent().args[1].data;
      expect(datos.destructivo).toBeTrue();
      expect(datos.avisos).toEqual(['Reparto: «Siempre el principal» → «Por turnos».', 'OpenAI sale de la lista: ya no escribe respuestas.']);
      expect(agente.guardar).not.toHaveBeenCalled();
      dialogo.open.and.returnValue({ afterClosed: () => of(true) });
      uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
      expect(agente.guardar).toHaveBeenCalledTimes(1);
    });

    it('cambiar solo la espera o la pausa se guarda sin confirmación', async () => {
      await montar({ rol: 'user', respuesta: () => of(conLista()) });
      const espera = uno<HTMLInputElement>('[data-prueba="espera-modelo"]')!;
      espera.value = '9';
      espera.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      expect(guardar().llmEsperaSeg).toBe(9);
      expect(dialogo.open).not.toHaveBeenCalled();
    });

    it('«Avanzado (plataforma)» no enseña el reparto, la espera, la pausa ni el modelo de cada servicio', async () => {
      await montar({ rol: 'owner', vista: 'plataforma', respuesta: () => of(conLista()) });
      for (const selector of ['[data-prueba="reparto"]', '[data-prueba="modo-lista"]', '[data-prueba="espera-modelo"]', '[data-prueba="pausa-modelo"]', '[data-modelo]', '[data-prueba="autorizados"]']) {
        expect(uno(selector)).withContext(selector).toBeNull();
      }
      expect(uno('[data-prueba="interruptores"]')).not.toBeNull();
    });

    it('«Por porcentaje»: un campo por servicio de la lista, la parte real de cada uno y la vista previa en palabras', async () => {
      await montar({ rol: 'user', respuesta: () => of(conLista()) });
      marcar('[data-modo="porcentaje"]');
      const peso = (p: string, v: string) => {
        const campo = uno<HTMLInputElement>(`[data-peso="${p}"]`)!;
        campo.value = v;
        campo.dispatchEvent(new Event('input'));
        fixture.detectChanges();
      };
      // Todos en 0: se señala y no se manda.
      peso('deepseek', '0');
      peso('openai', '0');
      expect(uno('[data-prueba="error-pesos"]')).not.toBeNull();
      uno<HTMLButtonElement>('[data-prueba="guardar"]')!.click();
      expect(agente.guardar).not.toHaveBeenCalled();
      peso('deepseek', '70');
      peso('openai', '30');
      expect(uno('[data-prueba="error-pesos"]')).toBeNull();
      expect(uno('[data-prueba="pesos"]')!.textContent).toContain('Recibe el 70 %');
      const previa = uno('[data-prueba="vista-previa"]')!.textContent ?? '';
      expect(previa).toContain('De cada 10 respuestas: 7 a DeepSeek, 3 a OpenAI.');
      expect(previa).toContain('Cuando DeepSeek falla, se queda sin crédito o tarda más de 12 segundos, la IA sigue con OpenAI');
      const espera = uno<HTMLInputElement>('[data-prueba="espera-modelo"]')!;
      espera.value = '8';
      espera.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      expect(uno('[data-prueba="vista-previa"]')!.textContent).toContain('tarda más de 8 segundos');
      const enviado = guardar();
      expect(enviado.llmModo).toBe('porcentaje');
      expect(enviado.llmPesos).toEqual({ deepseek: 70, openai: 30 });
      expect(enviado.llmEsperaSeg).toBe(8);
    });

    it('«Volver a lo de siempre» (negocio) deja modo, pausa y modelos en null y no toca los autorizados', async () => {
      await montar({ respuesta: () => of(conLista({ llmModo: 'rotar', llmPausaMin: 9, llmModelos: { openai: 'gpt-6-luna' } })) });
      uno<HTMLButtonElement>('[data-prueba="restablecer"]')!.click();
      const enviado = agente.guardar.calls.mostRecent().args[0].operacion!;
      expect(enviado.llmModo).toBeNull();
      expect(enviado.llmPausaMin).toBeNull();
      expect(enviado.llmModelos).toBeNull();
      expect('llmAutorizados' in enviado).toBeFalse();
    });

    it('«Volver a lo de siempre» en «Avanzado (plataforma)» no toca el reparto del negocio', async () => {
      await montar({ rol: 'owner', vista: 'plataforma', respuesta: () => of(conLista({ llmModo: 'rotar', llmPausaMin: 9, llmModelos: { openai: 'gpt-6-luna' } })) });
      uno<HTMLButtonElement>('[data-prueba="restablecer"]')!.click();
      const enviado = agente.guardar.calls.mostRecent().args[0].operacion!;
      expect(enviado.llmModo).toBe('rotar');
      expect(enviado.llmPausaMin).toBe(9);
      expect(enviado.llmModelos).toEqual({ openai: 'gpt-6-luna' });
      expect(enviado.cerebro).toBeNull();
    });

    it('con un servidor anterior (sin la lista) no aparece nada nuevo ni se manda', async () => {
      await montar();
      expect(uno('[data-prueba="autorizados"]')).toBeNull();
      expect(uno('[data-prueba="modo-lista"]')).toBeNull();
      escribir('intentos', '4');
      const enviado = guardar();
      expect('llmModo' in enviado).toBeFalse();
    });
  });
});


describe('modelo-agente: reglas puras', () => {
  it('leerNumero: vacío es null; fuera de rango o decimal es error; el borde vale', () => {
    const intentos = NUMEROS_ABUSO.find(d => d.clave === 'intentos')!;
    expect(leerNumero('', intentos)).toEqual({ valor: null, error: null });
    expect(leerNumero('  ', intentos).valor).toBeNull();
    expect(leerNumero('20', intentos)).toEqual({ valor: 20, error: null });
    expect(leerNumero('1', intentos).valor).toBe(1);
    expect(leerNumero('21', intentos).error).not.toBeNull();
    expect(leerNumero('0', intentos).error).not.toBeNull();
    expect(leerNumero('2.5', intentos).error).not.toBeNull();
  });

  it('los seis límites tienen el defecto y el rango del contrato 3.1', () => {
    expect(NUMEROS_ABUSO.map(d => [d.clave, d.defecto, d.minimo, d.maximo])).toEqual([
      ['mensajesConversacion', 30, 1, 500],
      ['mensajesContacto', 40, 1, 500],
      ['llamadasConversacionDia', 150, 1, 2000],
      ['llamadasContactoDia', 200, 1, 2000],
      ['intentos', 3, 1, 20],
      ['pausaMin', 30, 1, 1440],
    ]);
  });

  it('limpiarRespaldo quita al principal y los repetidos; mover respeta los bordes', () => {
    expect(limpiarRespaldo(['openai', 'deepseek', 'openai', 'gemini'], 'deepseek')).toEqual(['openai', 'gemini']);
    expect(mover(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(mover(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
    expect(mover(['a', 'b', 'c'], 2, 1)).toEqual(['a', 'b', 'c']);
  });

});
