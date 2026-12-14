import { TestBed, fakeAsync, flush, tick } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { Observable, Subject } from 'rxjs';
import { environment } from '../../../../environments/environment';
import type { RespuestaAvisoInactividad } from '../components/aviso-inactividad/aviso-inactividad.component';
import {
  AVISO_PREVIO_MS,
  CREAR_CANAL_PESTANAS,
  InactivityService,
  PAUSA_ACTIVIDAD_MS,
  type CanalPestanas,
  type MensajeInactividad,
} from './inactivity.service';
import { SesionService } from './sesion.service';

/**
 * Cierre por inactividad: 15 min sin actividad, aviso al minuto 14, actividad
 * con pausa de 5 s y varias pestañas por un canal falso (los mensajes de un
 * `BroadcastChannel` real no se pueden avanzar con `tick()`).
 */
describe('InactivityService · cierre por inactividad', () => {
  const TOTAL = environment.minutosInactividad * 60_000;
  const INICIO_AVISO = TOTAL - AVISO_PREVIO_MS;

  interface AvisoFalso {
    datos: { cierraEn: number };
    config: Record<string, unknown>;
    close: jasmine.Spy;
  }

  let sesion: { salir: jasmine.Spy; limpiar: jasmine.Spy; marcarSalida: jasmine.Spy; token: jasmine.Spy };
  let revocaciones: number;
  let router: { navigate: jasmine.Spy };
  let dialogos: { open: jasmine.Spy; closeAll: jasmine.Spy };
  let avisos: AvisoFalso[];
  let enviados: MensajeInactividad[];
  let recibir: (mensaje: MensajeInactividad) => void;
  let canalCerrado: boolean;

  beforeEach(() => {
    revocaciones = 0;
    avisos = [];
    enviados = [];
    canalCerrado = false;
    recibir = () => undefined;

    // `salir()` real devuelve la petición que revoca: solo sale si alguien se suscribe.
    const revocar = new Observable<unknown>(suscriptor => {
      revocaciones += 1;
      suscriptor.complete();
    });
    sesion = {
      salir: jasmine.createSpy('salir').and.returnValue(revocar),
      limpiar: jasmine.createSpy('limpiar'),
      marcarSalida: jasmine.createSpy('marcarSalida'),
      token: jasmine.createSpy('token').and.returnValue(null),
    };
    router = { navigate: jasmine.createSpy('navigate').and.resolveTo(true) };
    dialogos = {
      open: jasmine.createSpy('open').and.callFake((_componente: unknown, config: Record<string, unknown>) => {
        const cerrado = new Subject<RespuestaAvisoInactividad | undefined>();
        const aviso: AvisoFalso = {
          datos: config['data'] as { cierraEn: number },
          config,
          close: jasmine.createSpy('close').and.callFake((respuesta?: RespuestaAvisoInactividad) => {
            cerrado.next(respuesta);
            cerrado.complete();
          }),
        };
        avisos.push(aviso);
        return { afterClosed: () => cerrado.asObservable(), close: aviso.close };
      }),
      closeAll: jasmine.createSpy('closeAll'),
    };
    const canal: CanalPestanas = {
      enviar: mensaje => enviados.push(mensaje),
      alRecibir: oyente => (recibir = oyente),
      cerrar: () => (canalCerrado = true),
    };

    TestBed.configureTestingModule({
      providers: [
        { provide: SesionService, useValue: sesion },
        { provide: Router, useValue: router },
        { provide: MatDialog, useValue: dialogos },
        { provide: CREAR_CANAL_PESTANAS, useValue: () => canal },
      ],
    });
  });

  /**
   * Cada prueba corre en `fakeAsync` y termina con `detener()`: si el
   * temporizador quedara pendiente, `fakeAsync` fallaría al acabar.
   */
  function prueba(cuerpo: (servicio: InactivityService) => void): () => void {
    return fakeAsync(() => {
      const servicio = TestBed.inject(InactivityService);
      try {
        cuerpo(servicio);
      } finally {
        servicio.detener();
        flush();
      }
    });
  }

  const actividades = () => enviados.filter(mensaje => mensaje.tipo === 'actividad').length;
  const mover = () => window.dispatchEvent(new MouseEvent('mousemove'));

  it(
    'a los 15 min sin actividad revoca la sesión en el servidor, avisa a las otras pestañas y lleva al login con el motivo',
    prueba(servicio => {
      servicio.iniciar();
      tick(TOTAL - 1);
      expect(router.navigate).not.toHaveBeenCalled();

      tick(1);
      expect(sesion.salir).toHaveBeenCalledTimes(1);
      expect(revocaciones).toBe(1);
      expect(sesion.marcarSalida).not.toHaveBeenCalled(); // sin despedida animada
      expect(enviados.at(-1)?.tipo).toBe('cierre');
      expect(dialogos.closeAll).toHaveBeenCalled();
      expect(router.navigate).toHaveBeenCalledOnceWith(['/entrar'], { queryParams: { motivo: 'inactividad' } });
    }),
  );

  it(
    'el aviso «¿Sigues ahí?» aparece al minuto 14, como alertdialog que no se cierra con Escape',
    prueba(servicio => {
      servicio.iniciar();
      const inicio = Date.now();
      tick(INICIO_AVISO - 1);
      expect(dialogos.open).not.toHaveBeenCalled();

      tick(1);
      expect(dialogos.open).toHaveBeenCalledTimes(1);
      expect(avisos[0]?.datos.cierraEn).toBe(inicio + TOTAL);
      expect(avisos[0]?.config['role']).toBe('alertdialog');
      expect(avisos[0]?.config['disableClose']).toBeTrue();
    }),
  );

  it(
    '«Seguir trabajando» reinicia los 15 min y lo cuenta como actividad en las demás pestañas',
    prueba(servicio => {
      servicio.iniciar();
      tick(INICIO_AVISO);
      const antes = actividades();

      avisos[0]?.close('seguir');
      expect(actividades()).toBe(antes + 1);

      tick(TOTAL - 1);
      expect(router.navigate).not.toHaveBeenCalled();
      tick(1);
      expect(router.navigate).toHaveBeenCalledOnceWith(['/entrar'], { queryParams: { motivo: 'inactividad' } });
    }),
  );

  it(
    'con el aviso abierto, mover el ratón no lo cierra ni salva la sesión: hay que pulsar el botón',
    prueba(servicio => {
      servicio.iniciar();
      tick(INICIO_AVISO);
      mover();
      tick(PAUSA_ACTIVIDAD_MS);
      mover();

      expect(avisos[0]?.close).not.toHaveBeenCalled();
      tick(AVISO_PREVIO_MS - PAUSA_ACTIVIDAD_MS);
      expect(router.navigate).toHaveBeenCalledOnceWith(['/entrar'], { queryParams: { motivo: 'inactividad' } });
    }),
  );

  it(
    '«Cerrar sesión» en el aviso es el cierre a mano: revoca y deja la despedida al panel',
    prueba(servicio => {
      servicio.iniciar();
      tick(INICIO_AVISO);
      avisos[0]?.close('salir');

      expect(revocaciones).toBe(1);
      expect(sesion.marcarSalida).toHaveBeenCalled();
      expect(router.navigate).not.toHaveBeenCalled();
      tick(TOTAL);
      expect(router.navigate).not.toHaveBeenCalled();
    }),
  );

  it(
    'cuentan como actividad el ratón, el teclado, un toque, la rueda, el scroll de un contenedor y volver a la pestaña',
    prueba(servicio => {
      spyOnProperty(document, 'visibilityState', 'get').and.returnValue('visible');
      const contenedor = document.createElement('div');
      document.body.appendChild(contenedor);
      const eventos: Array<() => void> = [
        () => window.dispatchEvent(new MouseEvent('mousemove')),
        () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })),
        () => window.dispatchEvent(new Event('touchstart')),
        () => window.dispatchEvent(new WheelEvent('wheel')),
        // `scroll` no burbujea: solo se oye si se escucha en captura.
        () => contenedor.dispatchEvent(new Event('scroll')),
        () => document.dispatchEvent(new Event('visibilitychange')),
        () => window.dispatchEvent(new FocusEvent('focus')),
      ];

      try {
        servicio.iniciar();
        for (const disparar of eventos) {
          tick(INICIO_AVISO - 1_000);
          disparar();
        }
        // Siete reinicios seguidos justo antes del aviso: nunca llegó a salir.
        expect(dialogos.open).not.toHaveBeenCalled();
        expect(actividades()).toBe(1 + eventos.length);

        tick(INICIO_AVISO);
        expect(dialogos.open).toHaveBeenCalledTimes(1);
      } finally {
        contenedor.remove();
      }
    }),
  );

  it(
    'pausa de 5 s: una ráfaga de movimientos reinicia una sola vez',
    prueba(servicio => {
      servicio.iniciar();
      expect(actividades()).toBe(1); // abrir el panel ya es actividad

      tick(PAUSA_ACTIVIDAD_MS);
      for (let i = 0; i < 50; i++) mover();
      expect(actividades()).toBe(2);

      tick(PAUSA_ACTIVIDAD_MS - 1);
      mover();
      expect(actividades()).toBe(2);

      tick(1);
      mover();
      expect(actividades()).toBe(3);
    }),
  );

  it(
    'la actividad en otra pestaña reinicia esta sin reenviarla, y retira su aviso si estaba abierto',
    prueba(servicio => {
      servicio.iniciar();
      tick(INICIO_AVISO);
      expect(dialogos.open).toHaveBeenCalledTimes(1);
      const antes = enviados.length;

      recibir({ tipo: 'actividad', en: Date.now() });
      expect(avisos[0]?.close).toHaveBeenCalled();
      expect(enviados.length).toBe(antes);

      tick(INICIO_AVISO - 1);
      expect(dialogos.open).toHaveBeenCalledTimes(1);
      tick(1);
      expect(dialogos.open).toHaveBeenCalledTimes(2);
    }),
  );

  it(
    'el cierre por inactividad en otra pestaña cierra esta con el mismo motivo, sin volver a revocar',
    prueba(servicio => {
      servicio.iniciar();
      recibir({ tipo: 'cierre', en: Date.now() });

      expect(sesion.limpiar).toHaveBeenCalled();
      expect(sesion.salir).not.toHaveBeenCalled();
      expect(router.navigate).toHaveBeenCalledOnceWith(['/entrar'], { queryParams: { motivo: 'inactividad' } });
    }),
  );

  it(
    'si en otra pestaña se cierra sesión a mano (el token desaparece), esta vuelve al login',
    prueba(servicio => {
      servicio.iniciar();
      // Renovar el token cambia el valor: no es un cierre.
      window.dispatchEvent(new StorageEvent('storage', { key: 'crm.accessToken', oldValue: 'a', newValue: 'b' }));
      tick(1_000);
      expect(router.navigate).not.toHaveBeenCalled();

      window.dispatchEvent(new StorageEvent('storage', { key: 'crm.accessToken', oldValue: 'b', newValue: null }));
      tick(1_000);
      expect(sesion.limpiar).toHaveBeenCalled();
      expect(router.navigate).toHaveBeenCalledOnceWith(['/entrar'], undefined);
    }),
  );

  it(
    'el tiempo vencido con el equipo suspendido cierra al volver, en vez de contar como actividad',
    prueba(servicio => {
      servicio.iniciar();
      const inicio = Date.now();
      // El temporizador no llegó a sonar (pestaña congelada), pero el reloj sí avanzó.
      spyOn(Date, 'now').and.returnValue(inicio + TOTAL + 60_000);
      window.dispatchEvent(new MouseEvent('mousedown'));

      expect(revocaciones).toBe(1);
      expect(router.navigate).toHaveBeenCalledOnceWith(['/entrar'], { queryParams: { motivo: 'inactividad' } });
    }),
  );

  it(
    'detener() suelta escuchas, temporizador, canal y aviso',
    prueba(servicio => {
      servicio.iniciar();
      tick(INICIO_AVISO);
      servicio.detener();

      expect(avisos[0]?.close).toHaveBeenCalled();
      expect(canalCerrado).toBeTrue();
      const antes = enviados.length;

      tick(PAUSA_ACTIVIDAD_MS);
      mover();
      recibir({ tipo: 'cierre', en: Date.now() });
      window.dispatchEvent(new StorageEvent('storage', { key: 'crm.accessToken', oldValue: 'a', newValue: null }));
      tick(TOTAL * 2);

      expect(enviados.length).toBe(antes);
      expect(dialogos.open).toHaveBeenCalledTimes(1);
      expect(router.navigate).not.toHaveBeenCalled();
      expect(sesion.salir).not.toHaveBeenCalled();
    }),
  );
});
