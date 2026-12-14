import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { forkJoin } from 'rxjs';
import {
  ESTADOS_ACCION_PENDIENTE,
  NOMBRE_TIPO_ACCION_ETIQUETA,
  TEXTO_INTERRUPTOR_AUTOMATIZACION,
  TIPOS_ACCION_ETIQUETA,
  definicionInterruptor,
  type AccionEtiquetaPendienteVista,
  type EstadoAccionPendiente,
  type EstadoAccionesEtiquetaVista,
  type PipelineVista,
  type ReglaEtiquetaVista,
  type TipoAccionEtiqueta,
} from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent, type TonoBadge } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { recurso } from '../../../core/shared/datos/recurso';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';
import { AccionesEtiquetaService } from './acciones-etiqueta.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

const ETIQUETA_ESTADO: Record<EstadoAccionPendiente, string> = {
  pendiente: 'Pendiente',
  hecha: 'Hecha',
  fallida: 'Fallida',
  omitida: 'Omitida',
};
const TONO_ESTADO: Record<EstadoAccionPendiente, TonoBadge> = {
  pendiente: 'aviso',
  hecha: 'exito',
  fallida: 'error',
  omitida: 'info',
};

/** Texto de un campo de un formulario enviado; vacío si no está. */
function campo(datos: FormData, nombre: string): string {
  const valor = datos.get(nombre);
  return typeof valor === 'string' ? valor.trim() : '';
}

/** Una etapa destino posible: de un pipeline ACTIVO (el backend lo exige igual). */
interface DestinoEtapa {
  etapaId: string;
  texto: string;
}

/**
 * Acciones al AÑADIRSE una etiqueta en Chatwoot, en la vista
 * «Automatizaciones» del Pipeline. Solo para quien tiene `pipeline:administrar`.
 *
 * - **Estado**: si están apagadas (el interruptor «Acciones por etiqueta» de «En Chatwoot» o «Acciones al llegar a una
 *   etapa» de «Qué está encendido», los dos en esta misma vista), la pantalla lo dice y nombra cuál encender: se
 *   configuran, pero el receptor contesta sin encolar nada. También dice lo que le falta al receptor (secreto,
 *   bandejas) y lo último que llegó.
 * - **Reglas**: «al añadirse la etiqueta X» → mover a la persona a una etapa
 *   de un pipeline (una persona en un solo pipeline; no saca a nadie de un
 *   pipeline de otro equipo) o llamar a un webhook https público.
 * - **Registro**: lo encolado, con su estado, intentos, profundidad de la
 *   cadena y el último error. Lo mueve la cola, así que va por el mecanismo
 *   común (`core/shared/datos/recurso.ts`) y se refresca cada 60 s: sin
 *   botón «Recargar».
 *
 * Textos literales y no en `es.json`, como el resto de la página.
 */
@Component({
  selector: 'app-acciones-etiqueta',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, MatTooltipModule, BadgeEstadoComponent, CargandoMarcaComponent, EstadoVacioComponent, IconoComponent],
  templateUrl: './acciones-etiqueta.component.html',
  styleUrl: './configuracion.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AccionesEtiquetaComponent implements OnInit {
  private servicio = inject(AccionesEtiquetaService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);

  /** Los pipelines de la página (con `pipeline:administrar` llegan todos, también los desactivados). */
  readonly pipelines = input<PipelineVista[]>([]);
  /**
   * Qué parte se enseña: las reglas (con su prueba) o lo que hicieron. La vista Automatizaciones los separa en dos
   * pestañas («Reglas» y «Lo que pasó»); `todo`, las dos juntas.
   */
  readonly parte = input<'todo' | 'reglas' | 'registro'>('todo');

  readonly tipos = TIPOS_ACCION_ETIQUETA;
  readonly nombreTipo = NOMBRE_TIPO_ACCION_ETIQUETA;
  readonly estadosRegistro = ESTADOS_ACCION_PENDIENTE;

  readonly cargando = signal(true);
  readonly fallo = signal<string | null>(null);
  readonly estado = signal<EstadoAccionesEtiquetaVista | null>(null);
  readonly reglas = signal<ReglaEtiquetaVista[]>([]);
  readonly filtroRegistro = signal<EstadoAccionPendiente | null>(null);
  /** Una entrada de la caché por filtro de estado. */
  private readonly recursoRegistro = recurso(
    () => `equipos:registro-etiquetas:${this.filtroRegistro() ?? 'todos'}`,
    () => this.servicio.registro(this.filtroRegistro()),
  );
  readonly registro = computed<AccionEtiquetaPendienteVista[]>(() => this.recursoRegistro.datos() ?? []);
  readonly falloRegistro = computed(() => this.recursoRegistro.error());
  readonly tipoNueva = signal<TipoAccionEtiqueta>('mover_etapa');

  /** Encendidas de verdad: el receptor y el ejecutor. */
  readonly encendidas = computed(() => {
    const e = this.estado();
    return e !== null && e.encendidas && e.ejecutorEncendido;
  });

  /** Los interruptores que faltan por encender, con su nombre en pantalla: «Acciones por etiqueta» y/o «Acciones al llegar a una etapa». */
  readonly apagados = computed(() => {
    const e = this.estado();
    if (!e) return '';
    const faltan = [
      e.encendidas ? null : `«${definicionInterruptor('acciones_etiqueta')?.titulo ?? 'Acciones por etiqueta'}»`,
      e.ejecutorEncendido ? null : `«${TEXTO_INTERRUPTOR_AUTOMATIZACION.acciones_etapa.titulo}»`,
    ].filter((x): x is string => x !== null);
    return faltan.join(' y ');
  });

  readonly destinos = computed<DestinoEtapa[]>(() =>
    this.pipelines()
      .filter(p => p.activo)
      .flatMap(p => p.etapas.map(e => ({ etapaId: e.id, texto: `${p.nombre} · ${e.nombre}` }))),
  );

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.fallo.set(null);
    forkJoin({
      estado: this.servicio.estado(),
      reglas: this.servicio.reglas(),
    }).subscribe({
      next: datos => {
        this.estado.set(datos.estado);
        this.reglas.set(datos.reglas);
        this.cargando.set(false);
      },
      error: (error: unknown) => {
        this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar las acciones por etiqueta.');
        this.cargando.set(false);
      },
    });
  }

  //**** Reglas ****//

  elegirTipo(elegido: string): void {
    this.tipoNueva.set(elegido as TipoAccionEtiqueta);
  }

  crearRegla(evento: SubmitEvent): void {
    evento.preventDefault();
    const formulario = evento.target as HTMLFormElement;
    const datos = new FormData(formulario);
    const tipo = this.tipoNueva();
    const etiqueta = campo(datos, 'etiqueta');
    const nombre = campo(datos, 'nombre');
    const valor = campo(datos, 'valor');
    if (!etiqueta || !nombre || !valor) {
      return this.notificador.aviso(tipo === 'webhook' ? 'Escribe la etiqueta, el nombre y la dirección web.' : 'Escribe la etiqueta y el nombre, y elige la etapa.');
    }
    const entrada = tipo === 'webhook' ? { etiqueta, tipo, nombre, url: valor } : { etiqueta, tipo, nombre, etapaId: valor };
    this.servicio.crearRegla(entrada).subscribe({
      next: creada => {
        formulario.reset();
        this.tipoNueva.set('mover_etapa');
        this.reglas.update(lista => [...lista, creada]);
        this.notificador.exito(`Regla «${creada.nombre}» añadida para la etiqueta «${creada.etiqueta}».`);
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  /** Activar va directo; desactivar se confirma (suave: se vuelve a activar con un clic). */
  alternarRegla(regla: ReglaEtiquetaVista): void {
    if (!regla.activa) return this.cambiarActiva(regla);
    confirmar(this.dialogo, {
      titulo: 'Desactivar la regla',
      mensaje: `Mientras esté desactivada, poner la etiqueta «${regla.etiqueta}» en Chatwoot no hace nada. La regla se conserva y la vuelves a activar cuando quieras.`,
      detalle: regla.nombre,
      textoConfirmar: 'Desactivar',
    }).subscribe(si => {
      if (si) this.cambiarActiva(regla);
    });
  }

  private cambiarActiva(regla: ReglaEtiquetaVista): void {
    this.servicio.editarRegla(regla.id, { activa: !regla.activa }).subscribe({
      next: vista => {
        this.reglas.update(lista => lista.map(r => (r.id === vista.id ? vista : r)));
        this.notificador.exito(vista.activa ? 'Regla activada.' : 'Regla desactivada.');
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  borrarRegla(regla: ReglaEtiquetaVista): void {
    confirmar(this.dialogo, {
      titulo: 'Borrar la regla',
      mensaje: `Poner la etiqueta «${regla.etiqueta}» en Chatwoot deja de hacer esto y la regla no se puede recuperar. Lo que ya hizo (personas movidas de etapa, avisos enviados) y su registro se conservan. Si solo quieres pausarla, desactívala.`,
      detalle: regla.nombre,
      textoConfirmar: 'Borrar',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.quitarRegla(regla);
    });
  }

  private quitarRegla(regla: ReglaEtiquetaVista): void {
    this.servicio.borrarRegla(regla.id).subscribe({
      next: () => {
        this.reglas.update(lista => lista.filter(r => r.id !== regla.id));
        this.notificador.exito(`Regla «${regla.nombre}» borrada.`);
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  queHace(regla: ReglaEtiquetaVista): string {
    return regla.tipo === 'webhook' ? (regla.url ?? '') : `${regla.pipelineNombre ?? '—'} · ${regla.etapaNombre ?? '—'}`;
  }

  //**** Registro ****//

  /** Cambiar el filtro cambia la clave del recurso, que pide lo que no tenga fresco. */
  filtrarRegistro(valor: string): void {
    this.filtroRegistro.set(valor ? (valor as EstadoAccionPendiente) : null);
  }

  /** «Reintentar» del registro. */
  reintentarRegistro(): void {
    this.recursoRegistro.recargar();
  }

  etiquetaEstado(estado: EstadoAccionPendiente): string {
    return ETIQUETA_ESTADO[estado];
  }

  tonoEstado(estado: EstadoAccionPendiente): TonoBadge {
    return TONO_ESTADO[estado];
  }

  fecha(iso: string | null): string {
    return iso ? fechaHoraNegocio(iso) : '—';
  }
}
