import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import {
  ESTADOS_CORRECCION_IA,
  NOMBRE_CATEGORIA_CORRECCION_IA,
  type CorreccionIaVista,
  type EstadoCorreccionIa,
  type RespuestaIaVista,
} from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { PERMISO_IA } from '../ia/vistas-ia';
import { horaNegocio } from './hora-negocio';
import { RespuestasIaService } from './respuestas-ia.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

const NOMBRE_ESTADO: Readonly<Record<EstadoCorreccionIa, string>> = {
  pendientes: 'Pendientes',
  atendidas: 'Atendidas',
  todas: 'Todas',
};

/** Lo que se ve al abrir una corrección: la respuesta leída de Chatwoot, o por qué no se puede. */
type Detalle = { estado: 'cargando' } | { estado: 'listo'; respuesta: RespuestaIaVista } | { estado: 'sin-respuesta'; mensaje: string };

/**
 * Cola «Correcciones pendientes»: las respuestas marcadas para
 * corregir, para quien responde por el cerebro. Las ve quien tiene
 * `ia:gestionar`, como darlas por atendidas.
 *
 * [PENDIENTE CLIENTE] quién revisa las correcciones (VAL). Mientras la
 * negocio no lo diga, atiende la supervisión (ADMIN y SUPERVISOR, migración
 * 034).
 *
 * Dar por atendida NO cambia el agente: incorporar la corrección al cerebro es
 * un paso humano aparte, y la pantalla lo dice.
 *
 * La cola va por la caché común (`recurso()`, el estado en la clave): se
 * refresca sola cada 60 s, así una marca nueva aparece sin tocar nada. Marcar
 * en «Respuestas» o atender aquí invalida `respuestas-ia:correcciones`.
 */
@Component({
  selector: 'app-correcciones-ia',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, BadgeEstadoComponent, EstadoVacioComponent, CargandoMarcaComponent, AparecerDirective],
  templateUrl: './correcciones-ia.component.html',
  styleUrl: './respuestas-ia.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CorreccionesIaComponent {
  private servicio = inject(RespuestasIaService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private almacen = inject(AlmacenDatos);

  readonly puedeAtender = puedeEscribir(this.sesion, PERMISO_IA);
  readonly estados = ESTADOS_CORRECCION_IA;
  readonly nombreEstado = NOMBRE_ESTADO;
  readonly nombreCategoria = NOMBRE_CATEGORIA_CORRECCION_IA;
  readonly hora = horaNegocio;

  readonly estado = signal<EstadoCorreccionIa>('pendientes');
  readonly cola = recurso(
    () => `respuestas-ia:correcciones:${this.estado()}`,
    () => this.servicio.correcciones(this.estado()),
  );
  /**
   * Las atendidas aquí que aún no han vuelto en la cola: se enseñan ya como
   * atendidas (o fuera de «Pendientes») mientras la caché la vuelve a pedir.
   */
  private readonly atendidas = signal<ReadonlyMap<string, { correccion: CorreccionIaVista; en: number }>>(new Map());
  private readonly recientes = computed(() => {
    const llegada = this.cola.actualizadoEn()?.getTime() ?? 0;
    const vigentes = [...this.atendidas()].filter(([, a]) => a.en > llegada);
    return new Map<string, CorreccionIaVista>(vigentes.map(([id, a]): [string, CorreccionIaVista] => [id, a.correccion]));
  });
  readonly items = computed<CorreccionIaVista[]>(() => {
    const recientes = this.recientes();
    const lista = this.cola.datos()?.items ?? [];
    return this.estado() === 'pendientes'
      ? lista.filter(i => !recientes.has(i.id))
      : lista.map(i => recientes.get(i.id) ?? i);
  });
  readonly pendientes = computed(() => {
    const lista = this.cola.datos();
    if (!lista) return 0;
    const yaAtendidas = lista.items.filter(i => i.atendidaEn === null && this.recientes().has(i.id)).length;
    return Math.max(0, lista.pendientes - yaAtendidas);
  });
  readonly cuentaChatwoot = computed(() => this.cola.datos()?.cuentaChatwoot ?? null);
  readonly cargando = computed(() => this.cola.primeraCarga());
  /** El error de la primera carga (con la cola a la vista, el aviso va aparte). */
  readonly fallo = computed(() => (this.cola.tieneDatos() ? null : this.cola.error()));
  readonly atendiendo = signal<string | null>(null);
  /** Corrección abierta y lo que se ve de su respuesta. */
  readonly abierta = signal<string | null>(null);
  readonly detalle = signal<Detalle | null>(null);

  /** Cambia la clave: la cola de ese estado sale de la caché o se pide. */
  elegirEstado(elegido: string): void {
    this.estado.set(elegido as EstadoCorreccionIa);
    this.abierta.set(null);
    this.detalle.set(null);
  }

  /** Hora de la cola a la vista, para el aviso de refresco fallido. */
  horaCola(): string {
    return this.hora(this.cola.actualizadoEn()?.toISOString() ?? null);
  }

  enlace(c: CorreccionIaVista): string | null {
    return this.servicio.enlace(this.cuentaChatwoot(), c.conversacion);
  }

  /** Abre (o cierra) la corrección y lee de Chatwoot la respuesta marcada. */
  verRespuesta(c: CorreccionIaVista): void {
    if (this.abierta() === c.id) {
      this.abierta.set(null);
      this.detalle.set(null);
      return;
    }
    this.abierta.set(c.id);
    this.detalle.set({ estado: 'cargando' });
    this.servicio.conversacion(c.conversacion).subscribe({
      next: respuestas => {
        if (this.abierta() !== c.id) return;
        const respuesta = respuestas.items.find(r => r.mensajeId === c.mensajeId);
        this.detalle.set(
          respuesta
            ? { estado: 'listo', respuesta }
            : { estado: 'sin-respuesta', mensaje: 'Esa respuesta ya no está en la conversación de Chatwoot.' },
        );
      },
      error: (error: unknown) => {
        if (this.abierta() !== c.id) return;
        this.detalle.set({ estado: 'sin-respuesta', mensaje: esErrorApi(error) ? error.mensaje : 'No pudimos leer la conversación. Vuelve a intentarlo.' });
      },
    });
  }

  atender(c: CorreccionIaVista): void {
    if (!this.puedeAtender || this.atendiendo()) return;
    this.atendiendo.set(c.id);
    this.servicio.atender(c.id).subscribe({
      next: atendida => {
        const siguiente = new Map(this.atendidas());
        siguiente.set(c.id, { correccion: atendida, en: Date.now() });
        this.atendidas.set(siguiente);
        if (this.abierta() === c.id && this.estado() === 'pendientes') this.abierta.set(null);
        this.atendiendo.set(null);
        // La cola (en cualquier estado) se vuelve a pedir.
        this.almacen.invalidar('respuestas-ia:correcciones');
        this.notificador.exito('Corrección atendida. La IA cambia solo cuando se incorpora al cerebro.');
      },
      error: (error: unknown) => {
        this.notificador.error(error, 'No pudimos dar la corrección por atendida. Vuelve a intentarlo.');
        this.atendiendo.set(null);
      },
    });
  }
}
