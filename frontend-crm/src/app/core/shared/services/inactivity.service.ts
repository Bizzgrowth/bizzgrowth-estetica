import { DOCUMENT, Injectable, InjectionToken, NgZone, inject } from '@angular/core';
import { MatDialog, type MatDialogRef } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { environment } from '../../../../environments/environment';
import {
  AvisoInactividadComponent,
  type DatosAvisoInactividad,
  type RespuestaAvisoInactividad,
} from '../components/aviso-inactividad/aviso-inactividad.component';
import { SesionService } from './sesion.service';

/** El aviso «¿Sigues ahí?» sale este tiempo antes del cierre. */
export const AVISO_PREVIO_MS = 60_000;

/**
 * Como mucho un reinicio por actividad cada 5 s. `mousemove` y `scroll` se
 * disparan decenas de veces por segundo: reiniciar el temporizador y avisar a
 * las otras pestañas en cada uno sería trabajo y mensajes de sobra para una
 * cuenta que se mide en minutos.
 */
export const PAUSA_ACTIVIDAD_MS = 5_000;

/**
 * Tras ver desaparecer el token en otra pestaña se espera esto antes de cerrar
 * aquí: si fue un cierre por inactividad, su mensaje por el canal puede llegar
 * un poco después que el evento `storage`, y así se cierra con el motivo bueno.
 */
const ESPERA_CIERRE_AJENO_MS = 300;

/** Clave del token de acceso; la misma que usa `SesionService`. */
const CLAVE_ACCESO = 'crm.accessToken';

/** Nombre del canal entre pestañas y clave de respaldo en `localStorage`. */
const NOMBRE_CANAL = 'crm.inactividad';

/**
 * Lo único que viaja entre pestañas: qué pasó y cuándo. Nada del usuario ni
 * de clientes, porque el canal y el respaldo en `localStorage` los puede leer
 * cualquier script del mismo origen.
 */
export interface MensajeInactividad {
  tipo: 'actividad' | 'cierre';
  /** Marca de tiempo (ms) de la última actividad o del cierre. */
  en: number;
}

/** Canal entre las pestañas del panel abiertas en el mismo navegador. */
export interface CanalPestanas {
  enviar(mensaje: MensajeInactividad): void;
  /** Lo recibido de las otras pestañas (nunca lo que envía esta). */
  alRecibir(oyente: (mensaje: MensajeInactividad) => void): void;
  cerrar(): void;
}

/**
 * Fábrica del canal. Va en un token para que las pruebas pongan uno falso:
 * los mensajes de un `BroadcastChannel` real llegan por el bucle de eventos
 * del navegador y no se pueden avanzar con `tick()`.
 */
export const CREAR_CANAL_PESTANAS = new InjectionToken<() => CanalPestanas>('CREAR_CANAL_PESTANAS', {
  providedIn: 'root',
  factory: () => crearCanalPestanas,
});

function esMensaje(valor: unknown): valor is MensajeInactividad {
  if (typeof valor !== 'object' || valor === null) return false;
  const { tipo, en } = valor as Partial<MensajeInactividad>;
  return (tipo === 'actividad' || tipo === 'cierre') && typeof en === 'number';
}

/**
 * `BroadcastChannel` si el navegador lo tiene; si no, el evento `storage`,
 * que también avisa a las demás pestañas del mismo origen cuando cambia una
 * clave (cada mensaje lleva su marca de tiempo, así que el valor siempre
 * cambia).
 */
export function crearCanalPestanas(): CanalPestanas {
  if (typeof BroadcastChannel !== 'undefined') {
    const canal = new BroadcastChannel(NOMBRE_CANAL);
    return {
      enviar: mensaje => canal.postMessage(mensaje),
      alRecibir: oyente => {
        canal.onmessage = (evento: MessageEvent<unknown>) => {
          if (esMensaje(evento.data)) oyente(evento.data);
        };
      },
      cerrar: () => canal.close(),
    };
  }

  let alCambiar: ((evento: StorageEvent) => void) | null = null;
  return {
    enviar: mensaje => {
      try {
        localStorage.setItem(NOMBRE_CANAL, JSON.stringify(mensaje));
      } catch {
        // Sin almacenamiento cada pestaña cuenta su tiempo por su lado.
      }
    },
    alRecibir: oyente => {
      alCambiar = evento => {
        if (evento.key !== NOMBRE_CANAL || !evento.newValue) return;
        try {
          const valor: unknown = JSON.parse(evento.newValue);
          if (esMensaje(valor)) oyente(valor);
        } catch {
          // Un valor ajeno o corrupto en la clave no es un mensaje.
        }
      };
      globalThis.addEventListener('storage', alCambiar);
    },
    cerrar: () => {
      if (alCambiar) globalThis.removeEventListener('storage', alCambiar);
      alCambiar = null;
    },
  };
}

/**
 * Cierra la sesión tras un periodo sin actividad (24 h; 15 min hasta). En el negocio las
 * pantallas quedan abiertas en recepción y oficina, con datos de
 * clientes a la vista, así que el cierre es automático.
 *
 * - **Solo en el panel.** Lo arranca y lo detiene `MainLayoutComponent`; ni el
 *   login ni las pantallas `/chatwoot-*`, que van fuera del layout, lo usan.
 * - **Qué es actividad.** Lo que hace la persona: ratón, teclado, toques,
 *   rueda, desplazamiento y volver a la pestaña. Los refrescos automáticos
 *   de las pantallas (cada 60 s, `recurso.ts`) no cuentan: si contaran, una
 *   pantalla abierta nunca se cerraría.
 * - **Reloj de pared.** Se compara la hora de la última actividad con la
 *   actual en vez de fiarse solo del `setTimeout`: el navegador frena los
 *   temporizadores de las pestañas ocultas y un portátil suspendido los
 *   retrasa horas. Al volver, el tiempo ya vencido cierra la sesión en lugar
 *   de contar como actividad nueva.
 * - **Aviso previo.** Un minuto antes, «¿Sigues ahí?». Mientras está abierto,
 *   mover el ratón no lo cierra: hay que pulsar «Seguir trabajando», para que
 *   un roce de la mesa no mantenga abierta una sesión desatendida.
 * - **Varias pestañas.** La actividad en una cuenta para todas y el cierre por
 *   inactividad en una cierra todas (ver {@link CanalPestanas}). Si en otra
 *   pestaña se cierra sesión a mano, esta lo nota porque el token desaparece
 *   de `localStorage` y vuelve al login.
 *
 * Las escuchas y el temporizador van fuera de la zona de Angular: un
 * `mousemove` no debe disparar la detección de cambios de todo el panel. Solo
 * se vuelve a la zona para abrir el aviso o salir.
 */
@Injectable({ providedIn: 'root' })
export class InactivityService {
  private readonly zona = inject(NgZone);
  private readonly sesion = inject(SesionService);
  private readonly router = inject(Router);
  private readonly dialogos = inject(MatDialog);
  private readonly documento = inject(DOCUMENT);
  private readonly crearCanal = inject(CREAR_CANAL_PESTANAS);

  /** Tiempo sin actividad hasta el cierre. */
  private readonly totalMs = environment.minutosInactividad * 60_000;

  /** Desde cuándo se enseña el aviso (minuto 14 con 15 de total). */
  private readonly inicioAvisoMs = Math.max(0, this.totalMs - AVISO_PREVIO_MS);

  private activo = false;
  private ultimaActividad = 0;
  private ultimoReinicio = 0;
  private temporizador: ReturnType<typeof setTimeout> | null = null;
  private esperaCierreAjeno: ReturnType<typeof setTimeout> | null = null;
  private canal: CanalPestanas | null = null;
  private aviso: MatDialogRef<AvisoInactividadComponent, RespuestaAvisoInactividad> | null = null;

  private readonly alHaberActividad = (): void => this.actividadLocal();

  private readonly alCambiarVisibilidad = (): void => {
    if (this.documento.visibilityState === 'visible') this.actividadLocal();
  };

  private readonly alCambiarAlmacen = (evento: StorageEvent): void => {
    // Otra pestaña cerró sesión (a mano, por inactividad o porque falló el
    // refresco): el token desaparece. Renovarlo cambia el valor, no lo borra.
    if (evento.key === CLAVE_ACCESO && evento.oldValue && !evento.newValue) this.programarCierreAjeno();
  };

  /** Arranca la cuenta. Llamarlo con la cuenta ya en marcha no hace nada. */
  iniciar(): void {
    if (this.activo) return;
    this.activo = true;
    this.zona.runOutsideAngular(() => {
      const ventana = this.documento.defaultView;
      if (ventana) {
        const pasiva = { passive: true };
        ventana.addEventListener('mousemove', this.alHaberActividad, pasiva);
        ventana.addEventListener('mousedown', this.alHaberActividad, pasiva);
        ventana.addEventListener('keydown', this.alHaberActividad, pasiva);
        ventana.addEventListener('click', this.alHaberActividad, pasiva);
        ventana.addEventListener('touchstart', this.alHaberActividad, pasiva);
        ventana.addEventListener('wheel', this.alHaberActividad, pasiva);
        ventana.addEventListener('focus', this.alHaberActividad);
        ventana.addEventListener('storage', this.alCambiarAlmacen);
      }
      // El desplazamiento ocurre en `.contenido`, no en la ventana, y `scroll`
      // no burbujea: solo se oye en el documento en fase de captura.
      this.documento.addEventListener('scroll', this.alHaberActividad, { capture: true, passive: true });
      this.documento.addEventListener('visibilitychange', this.alCambiarVisibilidad);

      this.canal = this.crearCanal();
      this.canal.alRecibir(mensaje => this.mensajeAjeno(mensaje));
    });
    // Abrir o recargar el panel es actividad: así otra pestaña que estaba por
    // cerrar no se lleva por delante a esta, que se acaba de abrir.
    this.registrar(Date.now(), true);
  }

  /** Para la cuenta y suelta todo: escuchas, temporizadores, canal y aviso. */
  detener(): void {
    this.activo = false;
    this.limpiarTemporizador();
    if (this.esperaCierreAjeno) clearTimeout(this.esperaCierreAjeno);
    this.esperaCierreAjeno = null;

    const ventana = this.documento.defaultView;
    if (ventana) {
      ventana.removeEventListener('mousemove', this.alHaberActividad);
      ventana.removeEventListener('mousedown', this.alHaberActividad);
      ventana.removeEventListener('keydown', this.alHaberActividad);
      ventana.removeEventListener('click', this.alHaberActividad);
      ventana.removeEventListener('touchstart', this.alHaberActividad);
      ventana.removeEventListener('wheel', this.alHaberActividad);
      ventana.removeEventListener('focus', this.alHaberActividad);
      ventana.removeEventListener('storage', this.alCambiarAlmacen);
    }
    this.documento.removeEventListener('scroll', this.alHaberActividad, { capture: true });
    this.documento.removeEventListener('visibilitychange', this.alCambiarVisibilidad);

    this.canal?.cerrar();
    this.canal = null;
    this.cerrarAviso();
  }

  //**** Actividad ****//

  private actividadLocal(): void {
    if (!this.activo) return;
    // Con el aviso a la vista solo vale el botón (ver la cabecera de la clase).
    if (this.aviso) return;

    const ahora = Date.now();
    const transcurrido = ahora - this.ultimaActividad;
    // El temporizador llegó tarde (pestaña oculta, equipo suspendido): lo
    // vencido manda y la actividad de ahora no lo revive.
    if (transcurrido >= this.totalMs) {
      this.zona.run(() => this.cerrarPorInactividad());
      return;
    }
    if (transcurrido >= this.inicioAvisoMs) {
      this.zona.run(() => this.mostrarAviso());
      return;
    }
    if (ahora - this.ultimoReinicio < PAUSA_ACTIVIDAD_MS) return;
    this.registrar(ahora, true);
  }

  private mensajeAjeno(mensaje: MensajeInactividad): void {
    if (!this.activo) return;
    if (mensaje.tipo === 'cierre') {
      this.zona.run(() => this.cerrarPorPestanaAjena());
      return;
    }
    // Lo que manda otra pestaña es actividad aceptada allí (su propio aviso
    // no deja pasar movimientos sueltos), así que aquí también reinicia y
    // retira el aviso si estaba abierto.
    if (mensaje.en <= this.ultimaActividad) return;
    this.cerrarAviso();
    this.registrar(mensaje.en, false);
  }

  private registrar(momento: number, difundir: boolean): void {
    this.ultimaActividad = momento;
    this.ultimoReinicio = Date.now();
    this.programar();
    if (difundir) this.canal?.enviar({ tipo: 'actividad', en: momento });
  }

  //**** Temporizador ****//

  /** Un solo temporizador, al siguiente hito: el aviso o el cierre. */
  private programar(): void {
    this.limpiarTemporizador();
    if (!this.activo) return;
    const transcurrido = Date.now() - this.ultimaActividad;
    const espera = transcurrido < this.inicioAvisoMs ? this.inicioAvisoMs - transcurrido : this.totalMs - transcurrido;
    this.zona.runOutsideAngular(() => {
      this.temporizador = setTimeout(() => this.revisar(), Math.max(0, espera));
    });
  }

  private revisar(): void {
    this.temporizador = null;
    if (!this.activo) return;
    const transcurrido = Date.now() - this.ultimaActividad;
    if (transcurrido >= this.totalMs) {
      this.zona.run(() => this.cerrarPorInactividad());
      return;
    }
    if (transcurrido >= this.inicioAvisoMs) this.zona.run(() => this.mostrarAviso());
    this.programar();
  }

  private limpiarTemporizador(): void {
    if (this.temporizador) clearTimeout(this.temporizador);
    this.temporizador = null;
  }

  //**** Aviso ****//

  private mostrarAviso(): void {
    if (this.aviso || !this.activo) return;
    const datos: DatosAvisoInactividad = { cierraEn: this.ultimaActividad + this.totalMs };
    const aviso = this.dialogos.open<AvisoInactividadComponent, DatosAvisoInactividad, RespuestaAvisoInactividad>(
      AvisoInactividadComponent,
      {
        data: datos,
        // Ni Escape ni un clic fuera lo cierran: sería seguir sin decidirlo.
        disableClose: true,
        role: 'alertdialog',
        // La capa más alta de la escala (`_crm.scss`): encima de avisos y diálogos.
        panelClass: 'crm-capa-bloqueo',
        ariaDescribedBy: 'aviso-inactividad-texto',
        width: '28rem',
        maxWidth: 'calc(100vw - 2rem)',
      },
    );
    this.aviso = aviso;
    aviso.afterClosed().subscribe(respuesta => {
      if (this.aviso === aviso) this.aviso = null;
      if (respuesta === 'seguir') this.seguir();
      else if (respuesta === 'salir') this.salirAMano();
    });
  }

  private cerrarAviso(): void {
    const aviso = this.aviso;
    this.aviso = null;
    aviso?.close();
  }

  private seguir(): void {
    if (!this.activo) return;
    // Si el navegador congeló el temporizador (pestaña oculta, equipo
    // suspendido) y el plazo ya venció, «Seguir trabajando» no puede reabrir
    // una sesión que debía estar cerrada: se cierra igual.
    if (Date.now() - this.ultimaActividad >= this.totalMs) {
      this.cerrarPorInactividad();
      return;
    }
    this.registrar(Date.now(), true);
  }

  /**
   * «Cerrar sesión» desde el aviso es un cierre a mano, el mismo del menú de
   * la persona: revoca en el servidor y enseña la despedida, que al terminar
   * lleva a `/entrar`. Las otras pestañas lo notan porque el token desaparece.
   */
  private salirAMano(): void {
    this.detener();
    this.sesion.salir()?.subscribe({ error: () => undefined });
    this.sesion.marcarSalida();
  }

  //**** Cierre ****//

  /**
   * Cierre por inactividad en esta pestaña.
   *
   * - Avisa primero a las otras pestañas, para que cierren con el mismo motivo.
   * - `salir()` limpia el navegador y devuelve la petición que revoca la
   *   sesión en el servidor; hay que suscribirse o la petición no sale. Si
   *   falla (sin red), lo local ya está limpio y el refresh caduca solo.
   * - Al quedar `usuario()` en `null`, `AlmacenDatos` vacía su caché.
   * - Sin despedida animada (`marcarSalida()`): nadie la está mirando, y la
   *   despedida navega a `/entrar` sin el motivo, que es lo que el login
   *   necesita para explicar por qué se cerró.
   */
  private cerrarPorInactividad(): void {
    if (!this.activo) return;
    this.canal?.enviar({ tipo: 'cierre', en: Date.now() });
    this.sesion.salir()?.subscribe({ error: () => undefined });
    this.terminar('inactividad');
  }

  /** Otra pestaña cerró por inactividad: aquí basta con limpiar lo local. */
  private cerrarPorPestanaAjena(): void {
    if (!this.activo) return;
    this.sesion.limpiar();
    this.terminar('inactividad');
  }

  private programarCierreAjeno(): void {
    if (!this.activo || this.esperaCierreAjeno) return;
    this.esperaCierreAjeno = setTimeout(() => {
      this.esperaCierreAjeno = null;
      if (!this.activo || this.sesion.token()) return;
      this.zona.run(() => {
        this.sesion.limpiar();
        this.terminar(null);
      });
    }, ESPERA_CIERRE_AJENO_MS);
  }

  private terminar(motivo: 'inactividad' | null): void {
    this.detener();
    // Un formulario abierto en un diálogo (la ficha de un cliente) quedaría
    // encima del login: navegar no cierra los diálogos de Material.
    this.dialogos.closeAll();
    void this.router.navigate(['/entrar'], motivo ? { queryParams: { motivo } } : undefined);
  }
}
