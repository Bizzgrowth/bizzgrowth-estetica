import { ChangeDetectionStrategy, Component, Injector, afterNextRender, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { forkJoin } from 'rxjs';
import {
  ACCIONES_POR_ETAPA_MAX,
  AYUDA_ACCION_MARCAR_CLIENTE,
  AYUDA_ACCION_META_PAGINA,
  NOMBRE_TIPO_ACCION,
  TIPOS_ACCION_ETAPA,
  type AccionEtapaVista,
  type CrearAccionEtapaEntrada,
  type EtapaPipelineVista,
  type EstadoAccionesPipelineVista,
  type PipelineVista,
  type TipoAccionEtapa,
} from '@bizzgrowth-crm/contratos';
import { confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { EquiposPipelineService } from '../configuracion/equipos.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/** Lo que recibe el diálogo: el pipeline y la etapa (de la columna del tablero). */
export interface DatosDisparadoresEtapa {
  pipeline: PipelineVista;
  etapa: EtapaPipelineVista;
}

/** Texto de un campo de un formulario enviado; vacío si no está. */
function campo(datos: FormData, nombre: string): string {
  const valor = datos.get(nombre);
  return typeof valor === 'string' ? valor.trim() : '';
}

/**
 * «Disparadores» de una etapa: lo que pasa
 * cuando alguien ENTRA en la etapa. Se abre desde el menú de su columna en el
 * tablero (antes era la sección «Acciones al entrar en una etapa» de la página
 * aparte «Configuración del pipeline»; la lógica es la misma y se movió aquí).
 *
 * Los tipos son los que ya existen (`TIPOS_ACCION_ETAPA`): poner una etiqueta
 * en la conversación de Chatwoot, llamar a un webhook https público o «Enviar
 * a Meta (agendó asesoría)», que no lleva etiqueta ni URL. Cada una se crea,
 * se renombra (lo que hace no se cambia: se borra y se crea otra; el backend
 * solo edita nombre y activa), se activa o desactiva y se borra. Desactivar y
 * borrar se confirman en la confirmación compartida (encima de este diálogo).
 * Si el interruptor está apagado, lo dice: se configuran, pero mover no encola nada.
 *
 * Con `pipeline:administrar`, como su API. Al cerrarse (con «Listo», Esc o
 * fuera), el tablero recuenta los disparadores de cada columna.
 */
@Component({
  selector: 'app-disparadores-etapa',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, MatDialogModule, MatTooltipModule, IconoComponent],
  templateUrl: './disparadores-etapa.component.html',
  // Las tarjetas de acción, avisos y formularios son los de la configuración del pipeline (sin copiarlos).
  styleUrls: ['../configuracion/configuracion.scss', './disparadores-etapa.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DisparadoresEtapaComponent {
  private servicio = inject(EquiposPipelineService);
  private notificador = inject(NotificadorService);
  private referencia = inject<MatDialogRef<DisparadoresEtapaComponent>>(MatDialogRef);
  private injector = inject(Injector);
  private dialogo = inject(MatDialog);
  readonly datos = inject<DatosDisparadoresEtapa>(MAT_DIALOG_DATA);

  readonly tiposAccion = TIPOS_ACCION_ETAPA;
  readonly nombreTipoAccion = NOMBRE_TIPO_ACCION;
  readonly ayudaMetaPagina = AYUDA_ACCION_META_PAGINA;
  /** «Marcar como cliente», sin etiqueta ni URL. */
  readonly ayudaMarcarCliente = AYUDA_ACCION_MARCAR_CLIENTE;

  /** Los tipos que solo llevan nombre (ni etiqueta ni URL). */
  soloNombre(tipo: TipoAccionEtapa): boolean {
    return tipo === 'meta_pagina' || tipo === 'marcar_cliente';
  }
  readonly maximo = ACCIONES_POR_ETAPA_MAX;

  readonly cargando = signal(true);
  readonly fallo = signal<string | null>(null);
  readonly estado = signal<EstadoAccionesPipelineVista | null>(null);
  readonly acciones = signal<AccionEtapaVista[]>([]);
  /** Tipo elegido en el formulario de una acción nueva (cambia el campo que se pide). */
  readonly tipoNuevo = signal<TipoAccionEtapa>('etiqueta_chatwoot');
  readonly guardando = signal(false);
  /** La acción cuyo nombre se está editando. */
  readonly renombrando = signal<string | null>(null);

  readonly activas = computed(() => this.acciones().filter(a => a.activa).length);

  constructor() {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.fallo.set(null);
    forkJoin({ estado: this.servicio.estadoAcciones(), acciones: this.servicio.acciones(this.datos.pipeline.id) }).subscribe({
      next: ({ estado, acciones }) => {
        this.estado.set(estado);
        this.acciones.set(acciones.filter(a => a.etapaId === this.datos.etapa.id));
        this.cargando.set(false);
      },
      error: (error: unknown) => {
        this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar lo que pasa al llegar a esta etapa.');
        this.cargando.set(false);
      },
    });
  }

  elegirTipo(elegido: string): void {
    this.tipoNuevo.set(elegido as TipoAccionEtapa);
  }

  crear(evento: SubmitEvent): void {
    evento.preventDefault();
    if (this.guardando()) return;
    const formulario = evento.target as HTMLFormElement;
    const datos = new FormData(formulario);
    const tipo = this.tipoNuevo();
    const nombre = campo(datos, 'nombre');
    const valor = campo(datos, 'valor');
    // «Enviar a Meta» no lleva etiqueta ni URL; solo el nombre.: «Marcar como cliente», igual.
    if (this.soloNombre(tipo) && !nombre) return this.notificador.aviso('Escribe el nombre.');
    if (!this.soloNombre(tipo) && (!nombre || !valor)) {
      return this.notificador.aviso(tipo === 'webhook' ? 'Escribe el nombre y la dirección web.' : 'Escribe el nombre y la etiqueta.');
    }
    const entrada: CrearAccionEtapaEntrada =
      this.soloNombre(tipo) ? { tipo, nombre } : tipo === 'webhook' ? { tipo, nombre, url: valor } : { tipo, nombre, etiqueta: valor };
    this.guardando.set(true);
    this.servicio.crearAccion(this.datos.etapa.id, entrada).subscribe({
      next: creada => {
        this.guardando.set(false);
        formulario.reset();
        this.tipoNuevo.set('etiqueta_chatwoot');
        this.acciones.update(lista => [...lista, creada]);
        this.notificador.exito(`Acción «${creada.nombre}» añadida.`);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error);
      },
    });
  }

  /** Activar va directo; desactivar se confirma (suave: se vuelve a activar con un clic). */
  alternar(accion: AccionEtapaVista): void {
    if (!accion.activa) return this.cambiarActiva(accion);
    confirmar(this.dialogo, {
      titulo: 'Desactivar la acción',
      mensaje: 'Mientras esté desactivada, al llegar alguien a esta etapa no se hace. La acción se conserva y la vuelves a activar cuando quieras.',
      detalle: accion.nombre,
      textoConfirmar: 'Desactivar',
    }).subscribe(si => {
      if (si) this.cambiarActiva(accion);
    });
  }

  private cambiarActiva(accion: AccionEtapaVista): void {
    this.servicio.editarAccion(accion.id, { activa: !accion.activa }).subscribe({
      next: vista => {
        this.poner(vista);
        this.notificador.exito(vista.activa ? 'Acción activada.' : 'Acción pausada.');
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  //**** Renombrar (en su fila) ****//

  empezarRenombrar(accion: AccionEtapaVista): void {
    this.renombrando.set(accion.id);
    this.enfocar(`de-nombre-${accion.id}`);
  }

  cancelarRenombrar(accion: AccionEtapaVista): void {
    this.renombrando.set(null);
    this.enfocar(`de-renombrar-${accion.id}`);
  }

  /** Cambiar el nombre de una acción (lo que hace no se cambia: se borra y se crea otra). */
  renombrar(accion: AccionEtapaVista, evento: SubmitEvent): void {
    evento.preventDefault();
    const nombre = campo(new FormData(evento.target as HTMLFormElement), 'nombre');
    if (!nombre) return this.notificador.aviso('Escribe el nombre.');
    if (nombre === accion.nombre) return this.cancelarRenombrar(accion);
    this.servicio.editarAccion(accion.id, { nombre }).subscribe({
      next: vista => {
        this.poner(vista);
        this.renombrando.set(null);
        this.notificador.exito(`Acción renombrada a «${vista.nombre}».`);
        this.enfocar(`de-renombrar-${vista.id}`);
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  //**** Borrar (con la confirmación compartida) ****//

  pedirBorrar(accion: AccionEtapaVista): void {
    this.renombrando.set(null);
    confirmar(this.dialogo, {
      titulo: 'Borrar la acción',
      mensaje:
        'Al llegar alguien a esta etapa, esta acción deja de hacerse y no se puede recuperar. Lo que ya hizo (etiquetas puestas, avisos enviados) se queda como está. Si solo quieres pausarla, desactívala.',
      detalle: accion.nombre,
      textoConfirmar: 'Borrar',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.borrar(accion);
      else this.enfocar(`de-borrar-${accion.id}`);
    });
  }

  private borrar(accion: AccionEtapaVista): void {
    this.servicio.borrarAccion(accion.id).subscribe({
      next: () => {
        this.acciones.update(lista => lista.filter(a => a.id !== accion.id));
        this.notificador.exito(`Acción «${accion.nombre}» borrada.`);
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  cerrar(): void {
    this.referencia.close();
  }

  private poner(vista: AccionEtapaVista): void {
    this.acciones.update(lista => lista.map(a => (a.id === vista.id ? vista : a)));
  }

  private enfocar(id: string): void {
    afterNextRender(() => document.getElementById(id)?.focus(), { injector: this.injector });
  }
}
