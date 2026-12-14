import { signal, type Type } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import type { CodigoPermiso } from '@bizzgrowth-crm/contratos';
import { elegirOpcion } from '../../../core/shared/components/selector/selector.testing';
import { InterruptoresService } from '../../../core/shared/components/interruptores/interruptores.component';
import { MfaService, type EstadoMfa } from '../../../core/shared/services/mfa.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { IaApi } from './ia-api';
import { IaEstado } from './ia-estado.service';
import { IaFalso } from './ia-falso';

/**
 * Ayudas de prueba de la categoría IA (sin pruebas propias: lo importan los .spec;
 * lleva el sufijo .spec para que el chequeo de la aplicación no lo compile).
 * Monta una sección contra el backend falso (`IaFalso`) con los permisos de un
 * rol, como los da el backend: así cada prueba fija la paridad de
 * permisos con lo que exigen las rutas.
 */

/**
 * Roles de las pruebas (permisos tal como los calcula el backend). Desde el
 * el módulo tiene un solo permiso, `ia:gestionar` (migración 074:
 * ADMIN, IA y SUPERVISOR; plataforma admin/owner). Lo demás son permisos de
 * otros módulos que la categoría usa para enlazar o para los datos de una
 * persona.
 */
export const ROLES = {
  /** Plataforma admin/owner o rol de negocio ADMIN: el módulo y los de al lado. */
  admin: ['ia:gestionar', 'lead:leer', 'cliente:leer', 'agenda-ia:administrar', 'servicio:administrar', 'routing:leer'],
  /** Rol de negocio SUPERVISOR: el módulo y las personas. */
  supervisor: ['ia:gestionar', 'lead:leer', 'cliente:leer'],
  /** Rol de negocio IA (absorbe al de datos personales): solo el módulo. */
  ia: ['ia:gestionar'],
  /** Una persona sin el módulo (asesoría, recepción, auditoría). */
  ninguno: ['lead:leer', 'cliente:leer'],
} satisfies Record<string, readonly string[]>;

export type Rol = keyof typeof ROLES;

export function sesionFalsa(permisos: readonly string[], rol: 'owner' | 'admin' | 'user' = 'user'): Partial<SesionService> {
  return {
    puede: (p: CodigoPermiso) => permisos.includes(p),
    usuario: signal({ id: 'u-prueba', rol } as never),
    cuentaActiva: signal(null),
    cuentaId: () => 'cuenta-prueba',
  };
}

/** `GET /mfa` falso: solo el estado del segundo factor de la persona. */
export function mfaFalso(estado: EstadoMfa['estado']): Partial<MfaService> {
  return { estado: () => of({ estado, obligatorio: true, codigosDisponibles: 8, accesoRestringido: false }) };
}

export interface Montaje<T> {
  fixture: ComponentFixture<T>;
  componente: T;
  falso: IaFalso;
  estado: IaEstado;
  notificador: jasmine.SpyObj<NotificadorService>;
  /** Espías del notificador sueltos (así `expect(m.exito)` no separa un método de su objeto). */
  exito: jasmine.Spy;
  aviso: jasmine.Spy;
  error: jasmine.Spy;
  dialogo: { open: jasmine.Spy; respuesta: boolean };
  el: () => HTMLElement;
  /** Vuelve a pintar y espera lo pendiente. */
  pintar: () => Promise<void>;
  q: <E extends Element = HTMLElement>(selector: string) => E | null;
  qs: <E extends Element = HTMLElement>(selector: string) => E[];
  /** Escribe en un input o textarea y dispara `input` y `change`. */
  escribir: (selector: string, valor: string) => Promise<void>;
  clic: (selector: string) => Promise<void>;
  elegir: (selector: string, valor: string) => Promise<void>;
}

export async function montar<T>(
  componente: Type<T>,
  opciones: {
    rol?: Rol;
    permisos?: readonly string[];
    falso?: IaFalso;
    providers?: unknown[];
    antes?: (falso: IaFalso) => void;
    /** Estado del segundo factor que devuelve `GET /mfa` (por defecto, activo). */
    segundoFactor?: EstadoMfa['estado'];
    /**
     * `false` para pantallas que se refrescan solas (el prompt base, cada 60 s):
     * su temporizador no deja que la zona quede estable, así que se pinta y se
     * espera una vuelta de la cola en vez de `whenStable()`.
     */
    esperarEstable?: boolean;
  } = {},
): Promise<Montaje<T>> {
  const permisos = opciones.permisos ?? ROLES[opciones.rol ?? 'admin'];
  const falso = opciones.falso ?? new IaFalso();
  opciones.antes?.(falso);
  const exito = jasmine.createSpy('exito');
  const aviso = jasmine.createSpy('aviso');
  const error = jasmine.createSpy('error');
  const notificador = { exito, aviso, error } as unknown as jasmine.SpyObj<NotificadorService>;
  const dialogo = {
    respuesta: true,
    open: jasmine.createSpy('open'),
  };
  dialogo.open.and.callFake(() => ({ afterClosed: () => of(dialogo.respuesta) }));
  await TestBed.configureTestingModule({
    imports: [componente],
    providers: [
      provideRouter([]),
      { provide: IaApi, useValue: falso },
      IaEstado,
      { provide: SesionService, useValue: sesionFalsa(permisos) },
      { provide: NotificadorService, useValue: notificador },
      { provide: MatDialog, useValue: dialogo },
      { provide: MfaService, useValue: mfaFalso(opciones.segundoFactor ?? 'activo') },
      // Los interruptores del negocio de «Comportamiento» (su propia prueba en el componente compartido): ninguno.
      { provide: InterruptoresService, useValue: { dePantalla: () => of([]), cambiar: () => of([]) } },
      ...((opciones.providers ?? []) as never[]),
    ],
  })
    .overrideComponent(componente, { add: { providers: [{ provide: MatDialog, useValue: dialogo }] } })
    .compileComponents();
  const estado = TestBed.inject(IaEstado);
  estado.cargar();
  const fixture = TestBed.createComponent(componente);
  const el = () => fixture.nativeElement as HTMLElement;
  const pintar = async () => {
    fixture.detectChanges();
    if (opciones.esperarEstable === false) {
      for (let i = 0; i < 3; i++) await new Promise(r => setTimeout(r, 0));
    } else {
      await fixture.whenStable();
    }
    fixture.detectChanges();
  };
  await pintar();
  const q = <E extends Element = HTMLElement>(s: string): E | null => el().querySelector<E>(s);
  const qs = <E extends Element = HTMLElement>(s: string): E[] => Array.from(el().querySelectorAll<E>(s));
  const escribir = async (selector: string, valor: string) => {
    const campo = q<HTMLInputElement | HTMLTextAreaElement>(selector);
    if (!campo) throw new Error(`No existe ${selector}`);
    campo.value = valor;
    campo.dispatchEvent(new Event('input'));
    campo.dispatchEvent(new Event('change'));
    await pintar();
  };
  const clic = async (selector: string) => {
    const boton = q<HTMLElement>(selector);
    if (!boton) throw new Error(`No existe ${selector}`);
    boton.click();
    await pintar();
  };
  /** Elige una opción de un desplegable del panel (`app-selector`), como lo haría la persona: abre y hace clic. */
  const elegir = async (selector: string, valor: string) => {
    if (!q(selector)) throw new Error(`No existe ${selector}`);
    elegirOpcion(el(), selector, valor);
    await pintar();
  };
  return { fixture, componente: fixture.componentInstance, falso, estado, notificador, exito, aviso, error, dialogo, el, pintar, q, qs, escribir, clic, elegir };
}

/** Texto visible del elemento, con los espacios juntados. */
export function texto(el: Element | null): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}
