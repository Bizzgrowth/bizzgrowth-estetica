import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import type {
  CsatPendienteVista,
  EscalarAProtocolo,
  ProtocoloVista,
  TareaProtocoloVista,
} from '@bizzgrowth-crm/contratos';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { confirmar, ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { DeslizableDirective } from '../../../core/shared/components/deslizable/deslizable.directive';
import { InterruptoresComponent } from '../../../core/shared/components/interruptores/interruptores.component';
import { PedirTextoDialogComponent } from '../../../core/shared/components/pedir-texto-dialog/pedir-texto-dialog.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ProtocolosService } from '../../../core/shared/services/protocolos.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { ESCALAR_A_PASO, EditarProtocoloComponent, type DatosEditarProtocolo } from './editar-protocolo.component';
import { ZONA } from '../../../core/shared/utilidades/formato';

/** Agrupación por cercanía, que es como se trabaja el seguimiento. */
interface Grupo {
  clave: 'escaladas' | 'vencidas' | 'hoy' | 'proximas';
  titulo: string;
  tareas: TareaProtocoloVista[];
}

/**
 * Seguimiento del ciclo del cliente (P4): el cuidado después del servicio (el pipeline es la venta hasta la cita).
 * Arriba, las tareas de los días 1 a 3, los controles y los avisos de nueva aplicación; abajo, los protocolos que las
 * arman, uno por servicio, que Gestión del negocio crea, edita, confirma y borra (antes solo editar).
 *
 * Lo escalado va primero y lo vencido después: son las dos cosas que no pueden
 * esperar. Una tarea escalada significa que alguien reportó algo y está
 * esperando respuesta de una persona, así que enterrarla entre los
 * seguimientos de rutina sería justo el fallo que el escalamiento evita.
 *
 * Las lecturas van por la caché común (`recurso()`): al volver se ve al
 * instante y se refresca sola cada 60 s, por eso ya no hay botón para volver a
 * pedirla (decisión del usuario). Completar o escalar invalida
 * `seguimiento`.
 */
@Component({
  selector: 'app-seguimiento',
  standalone: true,
  imports: [
    DeslizableDirective,
    MatButtonModule,
    MatDialogModule,
    MatTooltipModule,
    TranslateModule,
    CabeceraPaginaComponent,
    EstadoVacioComponent,
    IconoComponent,
    CargandoMarcaComponent,
    AparecerDirective,
    InterruptoresComponent,
    RouterLink,
  ],
  templateUrl: './seguimiento.component.html',
  styleUrl: './seguimiento.component.scss',
})
export class SeguimientoComponent {
  private traductor = inject(TranslateService);
  private protocolos = inject(ProtocolosService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private almacen = inject(AlmacenDatos);

  readonly puedeEjecutar = puedeEscribir(this.sesion, 'protocolo:leer');
  /** Editar y confirmar protocolos: acción reservada de Gestión del negocio; la API exige lo mismo. */
  readonly puedeAdministrar = puedeEscribir(this.sesion, 'protocolo:configurar');
  /** Protocolo que se está confirmando, para no mandar dos veces. */
  readonly confirmando = signal<string | null>(null);
  /** Protocolo que se está borrando. */
  readonly borrando = signal<string | null>(null);
  /** El protocolo general (días 1 a 3 de lo que no tiene uno propio): no se borra, se edita. */
  readonly codigoGeneral = 'seguimiento_general';

  readonly puedeVerCsat = this.sesion.puede('protocolo:leer');
  /** «Ver ficha y teléfono» de quien espera una llamada: solo con el módulo Clientes. */
  readonly puedeVerFicha = this.sesion.puede('cliente:leer');
  /** La encuesta que se está marcando como llamada. */
  readonly atendiendo = signal<string | null>(null);

  private ruta = inject(ActivatedRoute, { optional: true });
  private router = inject(Router, { optional: true });
  /** «Para hacer» (el trabajo del día) o «Protocolos» (su configuración). Se recuerda en el enlace (`?ver=protocolos`). */
  readonly vista = signal<'tareas' | 'protocolos'>(this.ruta?.snapshot.queryParamMap.get('ver') === 'protocolos' ? 'protocolos' : 'tareas');

  readonly lecturaAgenda = recurso('seguimiento:agenda', () => this.protocolos.agenda());
  readonly lecturaProtocolos = recurso('seguimiento:protocolos', () => this.protocolos.protocolos());
  // El CSAT solo se pide si el rol puede verlo: pedirlo y descartar la
  // respuesta dejaría el dato viajando sin necesidad.
  readonly lecturaCsat = recurso('seguimiento:csat-pendientes', () => this.protocolos.csatPendientes(), {
    cuando: () => this.puedeVerCsat,
  });

  readonly tareas = computed<TareaProtocoloVista[]>(() => this.lecturaAgenda.datos()?.items ?? []);
  readonly plantillas = computed<ProtocoloVista[]>(() => this.lecturaProtocolos.datos()?.items ?? []);
  /** Catálogo para enlazar un protocolo a un servicio: viene con los protocolos (relación, no otro permiso). */
  readonly servicios = computed(() => this.lecturaProtocolos.datos()?.servicios ?? []);
  readonly csat = computed<CsatPendienteVista[]>(() => this.lecturaCsat.datos()?.items ?? []);

  /** Como antes con `forkJoin`: la página sale cuando están la agenda y los protocolos. */
  readonly cargando = computed(() => this.lecturaAgenda.primeraCarga() || this.lecturaProtocolos.primeraCarga());
  readonly fallo = computed(
    () =>
      (this.lecturaAgenda.error() !== null && !this.lecturaAgenda.tieneDatos()) ||
      (this.lecturaProtocolos.error() !== null && !this.lecturaProtocolos.tieneDatos()),
  );
  /** Falló un refresco con datos a la vista: se quedan y se avisa. */
  readonly sinActualizar = computed(() => !this.fallo() && (this.lecturaAgenda.error() !== null || this.lecturaProtocolos.error() !== null));

  /** Protocolos cuyas cifras el negocio todavía no ha confirmado. */
  readonly sinConfirmar = computed(
    () => this.plantillas().filter(p => !p.confirmadoPorNegocio).length,
  );

  readonly grupos = computed<Grupo[]>(() => {
    const ahora = Date.now();
    const finDeHoy = new Date();
    finDeHoy.setHours(23, 59, 59, 999);

    const todas = this.tareas();
    const escaladas = todas.filter(t => t.escalada);
    const resto = todas.filter(t => !t.escalada);

    const grupos: Grupo[] = [
      {
        clave: 'escaladas',
        titulo: this.txt('SEGUIMIENTO.GRUPO_ESCALADAS'),
        tareas: escaladas,
      },
      {
        clave: 'vencidas',
        titulo: this.txt('SEGUIMIENTO.GRUPO_VENCIDAS'),
        tareas: resto.filter(t => new Date(t.ventanaHasta).getTime() < ahora),
      },
      {
        clave: 'hoy',
        titulo: this.txt('SEGUIMIENTO.GRUPO_HOY'),
        tareas: resto.filter(t => {
          const objetivo = new Date(t.objetivoEn).getTime();
          return objetivo <= finDeHoy.getTime() && new Date(t.ventanaHasta).getTime() >= ahora;
        }),
      },
      {
        clave: 'proximas',
        titulo: this.txt('SEGUIMIENTO.GRUPO_PROXIMAS'),
        tareas: resto.filter(t => new Date(t.objetivoEn).getTime() > finDeHoy.getTime()),
      },
    ];
    // Un grupo vacío no aporta nada: se oculta en vez de mostrar un cero.
    return grupos.filter(grupo => grupo.tareas.length > 0);
  });

  readonly total = computed(() => this.tareas().length);

  /** Protocolos con «qué se le dice en cada paso» abierto. */
  readonly guiaAbierta = signal<ReadonlySet<string>>(new Set());

  /**
   * QA: a quién pasa casi siempre lo que haya que mirar en este protocolo. Se dice una vez, arriba; cada paso
   * solo lo repite si es otra persona. Con empate, el del primer paso.
   */
  escalaComun(protocolo: ProtocoloVista): EscalarAProtocolo | null {
    if (protocolo.hitos.length === 0) return null;
    const cuenta = new Map<EscalarAProtocolo, number>();
    for (const hito of protocolo.hitos) {
      const valor = hito.escalarA ?? 'profesional';
      cuenta.set(valor, (cuenta.get(valor) ?? 0) + 1);
    }
    let mejor = protocolo.hitos[0]!.escalarA ?? 'profesional';
    for (const [valor, veces] of cuenta) if (veces > (cuenta.get(mejor) ?? 0)) mejor = valor;
    return mejor;
  }

  tieneGuia(protocolo: ProtocoloVista): boolean {
    return protocolo.hitos.some(hito => !!hito.guiaMensaje?.trim());
  }

  alternarGuia(id: string): void {
    this.guiaAbierta.update(actual => {
      const siguiente = new Set(actual);
      if (!siguiente.delete(id)) siguiente.add(id);
      return siguiente;
    });
  }

  /** Lo escalado, lo vencido y quien espera una llamada: lo que no puede esperar (el contador de «Para hacer» va en rojo). */
  readonly pendientesUrgentes = computed(
    () => this.grupos().filter(g => g.clave === 'escaladas' || g.clave === 'vencidas').reduce((n, g) => n + g.tareas.length, 0) + this.csat().length,
  );

  /** Cambia de pestaña y lo deja en el enlace, sin recargar. */
  verParte(parte: 'tareas' | 'protocolos'): void {
    this.vista.set(parte);
    this.router
      ?.navigate([], { relativeTo: this.ruta ?? undefined, queryParams: { ver: parte === 'protocolos' ? 'protocolos' : null }, queryParamsHandling: 'merge', replaceUrl: true })
      .catch(() => undefined);
  }

  /** «Revisar protocolos» de la nota de arriba: abre la pestaña «Protocolos». */
  irAProtocolos(): void {
    this.verParte('protocolos');
  }

  /** ¿Ya pasó el plazo para llamarla? */
  vencido(iso: string): boolean {
    return Date.parse(iso) < Date.now();
  }

  /** «Ya la llamé»: pregunta antes (no se deshace) y la saca de «Esperan una llamada». Queda en la auditoría con tu nombre. */
  yaLlame(encuesta: CsatPendienteVista): void {
    if (this.atendiendo()) return;
    confirmar(this.dialogo, {
      titulo: `¿Ya llamaste a ${encuesta.cliente}?`,
      mensaje: 'Sale de «Esperan una llamada». Queda anotado con tu nombre y la hora.',
      textoConfirmar: 'Sí, ya la llamé',
      textoCancelar: 'Todavía no',
    }).subscribe(si => {
      if (!si) return;
      this.atendiendo.set(encuesta.id);
      this.protocolos.marcarCsatAtendida(encuesta.id).subscribe({
        next: () => {
          this.atendiendo.set(null);
          this.notificador.exito('Listo: salió de «Esperan una llamada».');
          this.almacen.invalidar('seguimiento');
        },
        error: (error: unknown) => {
          this.atendiendo.set(null);
          this.notificador.error(error);
        },
      });
    });
  }

  /** «Reintentar» del error: vuelve a pedir lo que falló. */
  reintentar(): void {
    if (this.lecturaAgenda.error() !== null) this.lecturaAgenda.recargar();
    if (this.lecturaProtocolos.error() !== null) this.lecturaProtocolos.recargar();
  }

  etiquetaTipo(tipo: string): string {
    return this.txt(`SEGUIMIENTO.TIPO_${tipo.toUpperCase()}`);
  }

  /** Fecha corta en español latinoamericano. */
  fecha(iso: string): string {
    return new Date(iso).toLocaleDateString('es-CO', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: ZONA,
    });
  }

  /** Fecha y hora cortas en español latinoamericano («23 nov, 10:15 a. m.»). */
  fechaHora(iso: string): string {
    return new Date(iso).toLocaleString('es-CO', {
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: ZONA,
    });
  }

  /** «Día 21», «Mes 4»: así lo dicen en el negocio. Los meses solo cuando el número cae en un mes justo (30 días). */
  cuando(dias: number): string {
    if (dias >= 60 && dias % 30 === 0) return `Mes ${dias / 30}`;
    return `Día ${dias}`;
  }

  /** «El profesional que hizo el servicio (Profesional X)», «Auxiliar»…: a quién le llega la tarea si se escala. */
  aQuien(tarea: TareaProtocoloVista): string {
    return this.etiquetaEscalar(tarea.escalarA ?? 'profesional', tarea.profesional);
  }

  etiquetaEscalar(valor: EscalarAProtocolo, profesional?: string | null): string {
    if (valor === 'profesional' && profesional) return `El profesional que hizo el servicio (${profesional})`;
    return ESCALAR_A_PASO.find(opcion => opcion.valor === valor)?.etiqueta ?? valor;
  }

  /** «Confirmar»: el negocio da por buenos los pasos propuestos, sin cambiar la versión. */
  confirmar(protocolo: ProtocoloVista): void {
    if (this.confirmando()) return;
    this.confirmando.set(protocolo.id);
    this.protocolos.confirmar(protocolo.id).subscribe({
      next: () => {
        this.confirmando.set(null);
        this.notificador.exito(`«${protocolo.nombre}» queda confirmado por el negocio.`);
        this.almacen.invalidar('seguimiento');
      },
      error: (error: unknown) => {
        this.confirmando.set(null);
        this.notificador.error(error);
      },
    });
  }

  /** un protocolo nuevo, con el mismo diálogo que editar. */
  nuevoProtocolo(): void {
    this.abrirDialogo(null);
  }

  /** El negocio edita el protocolo sin código. Al guardar, se vuelve a pedir la lista. */
  editarProtocolo(protocolo: ProtocoloVista): void {
    this.abrirDialogo(protocolo);
  }

  /** borrar pide confirmación; quien ya lo empezó sigue con su calendario. */
  borrarProtocolo(protocolo: ProtocoloVista): void {
    if (this.borrando()) return;
    const datos: DatosConfirmar = {
      titulo: `Borrar «${protocolo.nombre}»`,
      mensaje: 'Deja de abrirse con los servicios nuevos. Los clientes que ya lo empezaron siguen con sus tareas.',
      textoConfirmar: 'Borrar',
      destructivo: true,
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe((confirmado: unknown) => {
        if (confirmado !== true) return;
        this.borrando.set(protocolo.id);
        this.protocolos.borrar(protocolo.id).subscribe({
          next: () => {
            this.borrando.set(null);
            this.notificador.exito(`«${protocolo.nombre}» borrado.`);
            this.almacen.invalidar('seguimiento');
          },
          error: (error: unknown) => {
            this.borrando.set(null);
            this.notificador.error(error);
          },
        });
      });
  }

  private abrirDialogo(protocolo: ProtocoloVista | null): void {
    const datos: DatosEditarProtocolo = { protocolo, servicios: this.servicios() };
    this.dialogo
      .open(EditarProtocoloComponent, { data: datos, width: '46rem', maxWidth: '96vw', autoFocus: 'first-tabbable' })
      .afterClosed()
      .subscribe((guardado: boolean | undefined) => {
        if (guardado) this.almacen.invalidar('seguimiento');
      });
  }

  completar(tarea: TareaProtocoloVista): void {
    this.protocolos.completar(tarea.id).subscribe({
      next: () => {
        this.notificador.exito(this.txt('SEGUIMIENTO.COMPLETADA'));
        this.almacen.invalidar('seguimiento');
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  /**
   * Escala la tarea a una persona. El motivo es obligatorio porque quien la
   * reciba necesita saber qué mirar: «escalada» a secas no sirve de nada.
   */
  escalar(tarea: TareaProtocoloVista): void {
    const referencia = this.dialogo.open(PedirTextoDialogComponent, {
      data: {
        titulo: this.txt('SEGUIMIENTO.ESCALAR_TITULO'),
        etiqueta: this.txt('SEGUIMIENTO.ESCALAR_ETIQUETA'),
        ayuda: this.txt('SEGUIMIENTO.ESCALAR_AYUDA', { cliente: tarea.cliente }),
        minimo: 3,
        maximo: 200,
        textoConfirmar: this.txt('SEGUIMIENTO.ESCALAR_CONFIRMAR'),
      },
      width: '32rem',
      maxWidth: '94vw',
      autoFocus: 'first-tabbable',
    });

    referencia.afterClosed().subscribe((motivo: string | undefined) => {
      if (!motivo) return;
      this.protocolos.escalar(tarea.id, motivo).subscribe({
        next: () => {
          this.notificador.exito(this.txt('SEGUIMIENTO.ESCALADA'));
          this.almacen.invalidar('seguimiento');
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
