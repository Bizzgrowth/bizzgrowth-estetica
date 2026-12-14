import { Component, Injector, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatTabsModule } from '@angular/material/tabs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { Router } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { tap } from 'rxjs';
import { UMBRAL_REINCIDENCIA_NO_ASISTIO, type CitaVista, type OrdenConSaldo, type ResultadoAnonimizar } from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { GestionesComponent } from '../../../core/shared/components/gestiones/gestiones.component';
import { TareasContactoComponent } from '../../../core/shared/components/tareas-contacto/tareas-contacto.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { esNoEncontrado } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import {
  ETIQUETA_CANAL,
  ETIQUETA_ESTADO_CITA,
  ETIQUETA_ESTADO_CLIENTE,
  ETIQUETA_MODO_COMUNICACION,
  ETIQUETA_TIPO_CITA,
  ETIQUETA_TIPO_DOCUMENTO,
  fechaNegocio,
  fechaHoraNegocio,
  iniciales,
  nombreCompleto,
  pesos,
  telefonoLegible,
} from '../../../core/shared/utilidades/formato';
import { PagosService } from '../../../core/shared/services/pagos.service';
import { AnonimizarClienteDialogComponent, type DatosAnonimizarCliente } from './anonimizar-cliente-dialog.component';
import { FormularioClienteComponent } from './formulario-cliente.component';
import { ConversacionesPersonaComponent } from '../whatsapp/conversaciones-persona.component';
import { HistorialAutomatizacionesComponent } from '../../pipeline-asesoras/historial-automatizaciones/historial-automatizaciones.component';

/**
 * Ficha 360: todo lo que se sabe del cliente sin salir de donde se estaba.
 *
 * La ficha del cliente NO se muestra aquí ni se replica: no se guarda en el CRM
 *. Esta ficha reúne lo comercial y lo operativo — datos de contacto,
 * citas y las gestiones manuales del contact center (llamadas).
 *
 * Las lecturas van por la caché común (`recurso()`): reabrir la ficha de un
 * cliente ya visto es instantáneo. Al editar se invalida `clientes`, que
 * vuelve a pedir esta ficha y la lista de detrás.
 */
@Component({
  selector: 'app-ficha-cliente',
  standalone: true,
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatTabsModule,
    MatTooltipModule,
    TranslateModule,
    BadgeEstadoComponent,
    ConversacionesPersonaComponent,
    EstadoVacioComponent,
    GestionesComponent,
    TareasContactoComponent,
    IconoComponent,
    CargandoMarcaComponent,
    AparecerDirective,
    HistorialAutomatizacionesComponent,
  ],
  templateUrl: './ficha-cliente.component.html',
  styleUrl: './ficha-cliente.component.scss',
})
export class FichaClienteComponent {
  private traductor = inject(TranslateService);
  private clientes = inject(ClientesService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private router = inject(Router);
  private referencia = inject(MatDialogRef<FichaClienteComponent>);
  private datos = inject<{ clienteId: string }>(MAT_DIALOG_DATA);
  private almacen = inject(AlmacenDatos);
  private injector = inject(Injector);

  readonly lecturaCliente = recurso(`clientes:ficha:${this.datos.clienteId}`, () =>
    this.clientes.obtener(this.datos.clienteId).pipe(
      tap({
        // Solo la primera vez: un refresco que falla con la ficha a la vista no avisa. Un 404 lo explica la ficha misma.
        error: (error: unknown) => {
          if (!this.lecturaCliente.tieneDatos() && !esNoEncontrado(error)) this.notificador.error(error, this.txt('CLIENTES.FICHA.ERROR_ABRIR'));
        },
      }),
    ),
  );
  /**
   * Las citas son complementarias: si fallan, la ficha sigue siendo útil, así
   * que no tumban la pantalla entera. Las conversaciones ya no viven aquí:
   * están en Chatwoot.
   */
  readonly lecturaCitas = recurso(`clientes:citas:${this.datos.clienteId}`, () => this.clientes.citas(this.datos.clienteId));

  /** Sus órdenes emitidas con lo pagado y el saldo (la misma lectura de «Pagos»): solo con el módulo Pagos. */
  readonly verSaldo = this.sesion.puede('pago:leer');
  readonly lecturaOrdenes = recurso(
    `clientes:saldo:${this.datos.clienteId}`,
    // Solo se pide con el módulo Pagos: el servicio se toma al cargar, no al abrir la ficha.
    () => this.injector.get(PagosService).ordenesDeCliente(this.datos.clienteId),
    { cuando: () => this.verSaldo },
  );
  readonly ordenes = computed<OrdenConSaldo[]>(() => this.lecturaOrdenes.datos() ?? []);
  readonly saldoTotal = computed(() => this.ordenes().reduce((suma, orden) => suma + Math.max(0, orden.saldoCop), 0));

  readonly cliente = this.lecturaCliente.datos;
  readonly citas = computed<CitaVista[]>(() =>
    [...(this.lecturaCitas.datos()?.items ?? [])].sort((a, b) => b.inicio.localeCompare(a.inicio)),
  );
  private cambiado = false;

  readonly puedeEditar = puedeEscribir(this.sesion, 'cliente:leer');
  /** «Anonimizar»: acción reservada de Gestión del negocio y Dirección. */
  readonly puedeAnonimizar = puedeEscribir(this.sesion, 'cliente:anonimizar');
  /** Anonimizada: la ficha no se edita ni se agenda; dice qué se conservó y qué falta en Chatwoot. */
  readonly anonimizacion = computed(() => this.cliente()?.anonimizacion ?? null);
  readonly reintentando = signal(false);
  /** Llamadas del contact center: parte de la ficha. */
  readonly verGestiones = this.sesion.puede('cliente:leer');

  /** Conversaciones de WhatsApp leídas de Chatwoot (frente A, demo). */
  readonly verConversaciones = this.sesion.puede('cliente:leer');
  /** «Por qué está aquí»: con el módulo Pipeline, como su etapa. */
  readonly verPipeline = this.sesion.puede('pipeline:leer');
  /** Quien agenda varias veces sin ir: se marca en la cabecera de la ficha. */
  readonly umbralReincidencia = UMBRAL_REINCIDENCIA_NO_ASISTIO;
  readonly citasSinAsistir = computed(() => this.citas().filter(cita => cita.estado === 'no_asistio').length);

  /** Citas vivas a las que se puede ligar una llamada (confirmar, recordar). */
  readonly citasAbiertas = computed(() =>
    this.citas().filter(cita => cita.estado === 'propuesta' || cita.estado === 'confirmada_local'),
  );

  /** La ficha no se pudo leer y no hay nada que enseñar. */
  readonly fallo = computed(() => this.lecturaCliente.error() !== null && !this.lecturaCliente.tieneDatos());
  /** La API dijo 404: el cliente no está entre las que esta persona ve, o ya no existe. No es una caída. */
  readonly noDisponible = computed(() => this.fallo() && this.lecturaCliente.noEncontrado());

  nombre(): string {
    const persona = this.cliente();
    return persona ? nombreCompleto(persona) : '';
  }

  avatar(): string {
    return iniciales(this.nombre());
  }

  telefono(valor: string): string {
    return telefonoLegible(valor);
  }

  documentoCompleto(): string {
    const persona = this.cliente();
    if (!persona?.documento) return 'Sin documento';
    const tipo = persona.tipoDocumento ? (ETIQUETA_TIPO_DOCUMENTO[persona.tipoDocumento] ?? '') : '';
    return `${tipo} ${persona.documento}`.trim();
  }

  etiquetaEstado(estado: string): string {
    return ETIQUETA_ESTADO_CLIENTE[estado] ?? estado;
  }
  etiquetaCanal(canal: string): string {
    return ETIQUETA_CANAL[canal] ?? canal;
  }
  etiquetaModo(modo: string): string {
    return ETIQUETA_MODO_COMUNICACION[modo] ?? modo;
  }
  etiquetaEstadoCita(estado: string): string {
    return ETIQUETA_ESTADO_CITA[estado] ?? estado;
  }
  etiquetaTipoCita(tipo: string): string {
    return ETIQUETA_TIPO_CITA[tipo] ?? tipo;
  }

  fecha(iso: string): string {
    return fechaNegocio(iso);
  }
  fechaHora(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  /** ¿Puede agendarse? Sin documento no hay cita. */
  get puedeAgendar(): boolean {
    return !!this.cliente()?.documento;
  }

  editar(): void {
    const persona = this.cliente();
    if (!persona) return;
    const referencia = this.dialogo.open(FormularioClienteComponent, {
      data: { cliente: persona },
      width: '42rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe(resultado => {
      if (!resultado) return;
      this.cambiado = true;
      // Vuelve a pedir esta ficha, la lista de detrás y el conteo del Dashboard.
      this.almacen.invalidar('clientes', 'panel');
    });
  }

  /** Abre la confirmación de «Anonimizar». Al terminar, la ficha y la lista se vuelven a pedir. */
  anonimizar(): void {
    const persona = this.cliente();
    if (!persona) return;
    const datos: DatosAnonimizarCliente = { clienteId: persona.id, nombre: this.nombre() };
    const referencia = this.dialogo.open<AnonimizarClienteDialogComponent, DatosAnonimizarCliente, ResultadoAnonimizar>(AnonimizarClienteDialogComponent, {
      data: datos,
      width: '46rem',
      maxWidth: '96vw',
      autoFocus: 'dialog',
    });
    referencia.afterClosed().subscribe(resultado => {
      if (!resultado) return;
      this.cambiado = true;
      this.notificador.exito(
        resultado.chatwoot.pendientes.length
          ? 'Datos anonimizados. Falta borrar algo en Chatwoot: lo ves en la ficha.'
          : 'Datos anonimizados.',
      );
      this.almacen.invalidar('clientes', 'panel');
    });
  }

  /** Vuelve a intentar borrar en Chatwoot lo que quedó pendiente. */
  reintentarChatwoot(): void {
    const persona = this.cliente();
    if (!persona || this.reintentando()) return;
    this.reintentando.set(true);
    this.clientes.reintentarChatwoot(persona.id).subscribe({
      next: resultado => {
        this.reintentando.set(false);
        if (resultado.chatwoot.pendientes.length) this.notificador.aviso('Chatwoot no dejó borrarlo esta vez. Pulsa «Reintentar» más tarde o bórralo en Chatwoot.');
        else this.notificador.exito('Listo: ya no queda nada suyo en Chatwoot.');
        this.almacen.invalidar('clientes');
      },
      error: (error: unknown) => {
        this.reintentando.set(false);
        this.notificador.error(error);
      },
    });
  }

  pesos(valor: number): string {
    return pesos(valor);
  }

  /** Cobrar o abonar se hace en «Pagos»: cierra la ficha y abre la pantalla. */
  irAPagos(): void {
    this.referencia.close(this.cambiado ? 'cambiado' : undefined);
    void this.router.navigate(['/panel/pagos']);
  }

  irAAgenda(): void {
    this.referencia.close(this.cambiado ? 'cambiado' : undefined);
    void this.router.navigate(['/panel/agenda'], {
      queryParams: { cliente: this.datos.clienteId },
    });
  }

  cerrar(): void {
    this.referencia.close(this.cambiado ? 'cambiado' : undefined);
  }

  /** Texto traducido, para los mensajes que no salen de una plantilla. */
  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
