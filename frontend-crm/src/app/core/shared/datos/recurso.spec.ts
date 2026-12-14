import {
  EnvironmentInjector,
  createEnvironmentInjector,
  runInInjectionContext,
  signal,
  type WritableSignal,
} from '@angular/core';
import { TestBed, fakeAsync, flush, tick } from '@angular/core/testing';
import { Subject, type Observable } from 'rxjs';
import type { CuentaVista, UsuarioVista } from '@bizzgrowth-crm/contratos';
import { SesionService } from '../services/sesion.service';
import { AlmacenDatos } from './almacen-datos.service';
import { AtencionPagina } from './atencion-pagina.service';
import { FRESCURA_MS, INTERVALO_MS, recurso, type OpcionesRecurso, type Recurso } from './recurso';

const USUARIO = { id: 'u-1' } as UsuarioVista;
const CUENTA_A = { id: 'cuenta-a' } as CuentaVista;
const CUENTA_B = { id: 'cuenta-b' } as CuentaVista;

/** La pestaña y los diálogos, manejados desde la prueba en vez de desde `document`. */
class AtencionFalsa {
  visibleAhora = true;
  dialogo = false;
  private readonly volver = new Subject<void>();
  readonly alVolver = this.volver.asObservable();

  visible(): boolean {
    return this.visibleAhora;
  }

  dialogoAbierto(): boolean {
    return this.dialogo;
  }

  ocultar(): void {
    this.visibleAhora = false;
  }

  mostrar(): void {
    this.visibleAhora = true;
    this.volver.next();
  }
}

/** Un cargador que responde cuando la prueba lo dice. Cada llamada es una petición nueva. */
function cargadorControlado<T>() {
  const llamadas: Subject<T>[] = [];
  const espia = jasmine.createSpy('cargador').and.callFake(() => {
    const respuesta = new Subject<T>();
    llamadas.push(respuesta);
    return respuesta.asObservable();
  });
  const ultima = (): Subject<T> => {
    const respuesta = llamadas[llamadas.length - 1];
    if (!respuesta) throw new Error('El cargador no se ha llamado');
    return respuesta;
  };
  return {
    espia,
    fn: espia as unknown as () => Observable<T>,
    responder(valor: T): void {
      ultima().next(valor);
      ultima().complete();
    },
    fallar(mensaje = 'Falló el servidor'): void {
      ultima().error({ codigo: 'ERROR', mensaje, detalles: [], solicitudId: null, estado: 500 });
    },
  };
}

describe('recurso() · datos con caché y refresco automático', () => {
  let atencion: AtencionFalsa;
  let sesion: {
    usuario: WritableSignal<UsuarioVista | null>;
    cuentaActiva: WritableSignal<CuentaVista | null>;
    cuentaId: () => string | null;
  };
  let vivos: { inyector: EnvironmentInjector; vivo: boolean }[];

  beforeEach(() => {
    atencion = new AtencionFalsa();
    const cuentaActiva = signal<CuentaVista | null>(CUENTA_A);
    sesion = {
      usuario: signal<UsuarioVista | null>(USUARIO),
      cuentaActiva,
      cuentaId: () => cuentaActiva()?.id ?? null,
    };
    vivos = [];
    TestBed.configureTestingModule({
      providers: [
        { provide: AtencionPagina, useValue: atencion },
        { provide: SesionService, useValue: sesion },
      ],
    });
  });

  /** Crea el recurso como lo haría una pantalla; `destruir()` es cerrar la pantalla. */
  function abrir<T>(
    clave: string | (() => string),
    cargador: () => Observable<T>,
    opciones?: OpcionesRecurso,
  ): { r: Recurso<T>; destruir: () => void } {
    const registro = { inyector: createEnvironmentInjector([], TestBed.inject(EnvironmentInjector)), vivo: true };
    vivos.push(registro);
    const r = runInInjectionContext(registro.inyector, () => recurso(clave, cargador, opciones));
    TestBed.tick();
    return {
      r,
      destruir: () => {
        if (!registro.vivo) return;
        registro.vivo = false;
        registro.inyector.destroy();
      },
    };
  }

  /** fakeAsync que al terminar cierra lo que quedó abierto, para no dejar temporizadores. */
  function prueba(cuerpo: () => void): () => void {
    return fakeAsync(() => {
      try {
        cuerpo();
      } finally {
        vivos.filter(v => v.vivo).forEach(v => {
          v.vivo = false;
          v.inyector.destroy();
        });
        flush();
      }
    });
  }

  it(
    'la primera vez enseña la carga; al volver a la pantalla, no',
    prueba(() => {
      const c = cargadorControlado<number>();
      const primera = abrir('leads:lista', c.fn);
      expect(primera.r.primeraCarga()).toBeTrue();
      expect(primera.r.datos()).toBeNull();
      c.responder(7);
      expect(primera.r.primeraCarga()).toBeFalse();
      expect(primera.r.datos()).toBe(7);
      primera.destruir();

      const segunda = abrir('leads:lista', c.fn);
      expect(segunda.r.primeraCarga()).toBeFalse();
      expect(segunda.r.datos()).toBe(7);
      // Recién pedida: volver en segundos no repite la petición.
      expect(c.espia).toHaveBeenCalledTimes(1);
    }),
  );

  it(
    'devuelve lo de la caché al instante y lo refresca por detrás',
    prueba(() => {
      const c = cargadorControlado<number>();
      const primera = abrir('leads:lista', c.fn);
      c.responder(7);
      primera.destruir();
      tick(FRESCURA_MS);

      const segunda = abrir('leads:lista', c.fn);
      expect(segunda.r.datos()).toBe(7);
      expect(segunda.r.primeraCarga()).toBeFalse();
      expect(segunda.r.actualizando()).toBeTrue();
      expect(c.espia).toHaveBeenCalledTimes(2);
      c.responder(8);
      expect(segunda.r.datos()).toBe(8);
      expect(segunda.r.actualizando()).toBeFalse();
    }),
  );

  it(
    'refresca solo cada 60 s con la pestaña visible',
    prueba(() => {
      const c = cargadorControlado<number>();
      const { r } = abrir('leads:lista', c.fn);
      c.responder(1);
      tick(INTERVALO_MS - 1);
      expect(c.espia).toHaveBeenCalledTimes(1);
      tick(1);
      expect(c.espia).toHaveBeenCalledTimes(2);
      expect(r.actualizando()).toBeTrue();
      expect(r.primeraCarga()).toBeFalse();
    }),
  );

  it(
    'dos pantallas que piden la misma clave a la vez hacen una sola petición',
    prueba(() => {
      const c = cargadorControlado<string>();
      const a = abrir('agenda:citas-hoy', c.fn);
      const b = abrir('agenda:citas-hoy', c.fn);
      expect(c.espia).toHaveBeenCalledTimes(1);
      c.responder('hoy');
      expect(a.r.datos()).toBe('hoy');
      expect(b.r.datos()).toBe('hoy');
    }),
  );

  it(
    'no lanza un refresco encima de otro que sigue en curso',
    prueba(() => {
      const c = cargadorControlado<number>();
      const { r } = abrir('leads:lista', c.fn);
      r.recargar();
      r.recargar();
      // Ni el temporizador: solo se programa cuando la petición termina.
      tick(INTERVALO_MS * 3);
      expect(c.espia).toHaveBeenCalledTimes(1);
      c.responder(1);
      expect(r.datos()).toBe(1);
    }),
  );

  it(
    'con la pestaña oculta no sondea y al volver refresca',
    prueba(() => {
      const c = cargadorControlado<number>();
      abrir('leads:lista', c.fn);
      c.responder(1);
      atencion.ocultar();
      tick(INTERVALO_MS * 5);
      expect(c.espia).toHaveBeenCalledTimes(1);

      atencion.mostrar();
      tick(0);
      expect(c.espia).toHaveBeenCalledTimes(2);
    }),
  );

  it(
    'con un diálogo abierto espera y pide cuando se cierra',
    prueba(() => {
      const c = cargadorControlado<number>();
      abrir('leads:lista', c.fn);
      c.responder(1);
      atencion.dialogo = true;
      tick(INTERVALO_MS);
      expect(c.espia).toHaveBeenCalledTimes(1);
      atencion.dialogo = false;
      tick(INTERVALO_MS);
      expect(c.espia).toHaveBeenCalledTimes(2);
    }),
  );

  it(
    'tras un error espacia los intentos (backoff) y vuelve al ritmo normal al recuperarse',
    prueba(() => {
      const c = cargadorControlado<number>();
      const { r } = abrir('leads:lista', c.fn);
      c.fallar('No hay servicio');
      expect(r.error()).toBe('No hay servicio');
      expect(r.primeraCarga()).toBeFalse();

      // Primer error: 2 minutos, no 1.
      tick(INTERVALO_MS);
      expect(c.espia).toHaveBeenCalledTimes(1);
      tick(INTERVALO_MS);
      expect(c.espia).toHaveBeenCalledTimes(2);

      // Segundo error seguido: 4 minutos.
      c.fallar();
      tick(INTERVALO_MS * 3);
      expect(c.espia).toHaveBeenCalledTimes(2);
      tick(INTERVALO_MS);
      expect(c.espia).toHaveBeenCalledTimes(3);

      // Se recupera: vuelve a 60 s y el error se limpia.
      c.responder(5);
      expect(r.error()).toBeNull();
      expect(r.datos()).toBe(5);
      tick(INTERVALO_MS);
      expect(c.espia).toHaveBeenCalledTimes(4);
    }),
  );

  it(
    'si falla un refresco con datos a la vista, los conserva y avisa del error',
    prueba(() => {
      const c = cargadorControlado<number>();
      const { r } = abrir('leads:lista', c.fn);
      c.responder(3);
      const hora = r.actualizadoEn();
      tick(INTERVALO_MS);
      c.fallar('Se cayó');
      expect(r.datos()).toBe(3);
      expect(r.error()).toBe('Se cayó');
      expect(r.actualizadoEn()).toEqual(hora);
    }),
  );

  it(
    'la pantalla destruida deja de sondear',
    prueba(() => {
      const c = cargadorControlado<number>();
      const pantalla = abrir('leads:lista', c.fn);
      c.responder(1);
      pantalla.destruir();
      tick(INTERVALO_MS * 5);
      expect(c.espia).toHaveBeenCalledTimes(1);
    }),
  );

  it(
    'sin permiso (`cuando` falso) no pide nada ni enseña carga',
    prueba(() => {
      const c = cargadorControlado<number>();
      const { r } = abrir('ejecutivo:resumen', c.fn, { cuando: () => false });
      expect(r.primeraCarga()).toBeFalse();
      tick(INTERVALO_MS * 2);
      expect(c.espia).not.toHaveBeenCalled();
    }),
  );

  it(
    'al cerrar sesión se vacía la caché y no se pide nada',
    prueba(() => {
      const almacen = TestBed.inject(AlmacenDatos);
      const c = cargadorControlado<number>();
      const { r } = abrir('leads:lista', c.fn);
      c.responder(1);
      expect(almacen.tamano).toBe(1);

      sesion.usuario.set(null);
      TestBed.tick();
      expect(almacen.tamano).toBe(0);
      expect(r.datos()).toBeNull();
      expect(r.primeraCarga()).toBeFalse();
      tick(INTERVALO_MS * 2);
      expect(c.espia).toHaveBeenCalledTimes(1);

      // Al entrar de nuevo no queda nada de antes: vuelve la primera carga.
      sesion.usuario.set(USUARIO);
      TestBed.tick();
      expect(r.primeraCarga()).toBeTrue();
      expect(c.espia).toHaveBeenCalledTimes(2);
    }),
  );

  it(
    'al cambiar de cuenta no enseña los datos de la anterior',
    prueba(() => {
      const c = cargadorControlado<string>();
      const { r } = abrir('clientes:lista', c.fn);
      c.responder('de la cuenta A');

      sesion.cuentaActiva.set(CUENTA_B);
      TestBed.tick();
      expect(r.datos()).toBeNull();
      expect(r.primeraCarga()).toBeTrue();
      expect(c.espia).toHaveBeenCalledTimes(2);
      c.responder('de la cuenta B');
      expect(r.datos()).toBe('de la cuenta B');
    }),
  );

  it(
    'invalidar refresca ya lo que se ve y marca como viejo lo que no',
    prueba(() => {
      const almacen = TestBed.inject(AlmacenDatos);
      const lista = cargadorControlado<number>();
      const detalle = cargadorControlado<number>();
      const sla = cargadorControlado<number>();
      const citas = cargadorControlado<number>();

      const pantallaLista = abrir('leads:lista', lista.fn);
      lista.responder(1);
      abrir('leads:detalle:42', detalle.fn);
      detalle.responder(1);
      abrir('leads-sla', sla.fn);
      sla.responder(1);
      const pantallaCitas = abrir('agenda:citas-hoy', citas.fn);
      citas.responder(1);
      pantallaCitas.destruir();

      almacen.invalidar('leads');
      // Las de «leads» se piden ya, sin quitar lo que se ve.
      expect(lista.espia).toHaveBeenCalledTimes(2);
      expect(detalle.espia).toHaveBeenCalledTimes(2);
      expect(pantallaLista.r.datos()).toBe(1);
      expect(pantallaLista.r.actualizando()).toBeTrue();
      // «leads-sla» no es «leads» ni «leads:…».
      expect(sla.espia).toHaveBeenCalledTimes(1);

      // Una pantalla cerrada no se pide al invalidar, pero al reabrirla sí,
      // aunque sea reciente; mientras tanto enseña lo que había.
      almacen.invalidar('agenda');
      expect(citas.espia).toHaveBeenCalledTimes(1);
      const reabierta = abrir('agenda:citas-hoy', citas.fn);
      expect(reabierta.r.datos()).toBe(1);
      expect(citas.espia).toHaveBeenCalledTimes(2);
    }),
  );

  it(
    'una clave que depende de un signal cambia de entrada y reutiliza lo ya visto',
    prueba(() => {
      const pagina = signal(1);
      const c = cargadorControlado<string>();
      const { r } = abrir(() => `clientes:lista:${pagina()}`, c.fn);
      c.responder('página 1');

      pagina.set(2);
      TestBed.tick();
      expect(r.primeraCarga()).toBeTrue();
      c.responder('página 2');

      pagina.set(1);
      TestBed.tick();
      expect(r.datos()).toBe('página 1');
      expect(r.primeraCarga()).toBeFalse();
    }),
  );
});
