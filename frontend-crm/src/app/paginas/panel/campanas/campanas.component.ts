import { Component, DestroyRef, Injector, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { ActivatedRoute } from '@angular/router';
import type { CampanaVista, CampanaVistaAmpliada } from '@bizzgrowth-crm/contratos';
import {
  ESPERA_REVISION_META,
  NOMBRE_CATEGORIA_PLANTILLA,
  NOMBRE_ESTADO_PLANTILLA,
  PARAMETRO_NUEVO_MENSAJE_AUTOMATICO,
  RECETAS_AUTOMATIZACION,
  TEXTO_AVISO_REVISADO,
  estadoMetaDePlantilla,
  estadoMetaEnPalabras,
  type MensajeAutomaticoSugerido,
} from '@bizzgrowth-crm/contratos';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { ConfirmarDialogComponent } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { InterruptoresComponent } from '../../../core/shared/components/interruptores/interruptores.component';
import { PedirTextoDialogComponent } from '../../../core/shared/components/pedir-texto-dialog/pedir-texto-dialog.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { SupervisionService } from '../../../core/shared/services/supervision.service';
import { BajasPresupuestoComponent } from './bajas-presupuesto.component';
import { EnvioCampanasService, type DetalleEnvioCampana, type EstadoEnvioCampanas } from './envio-campanas.service';
import { EtapasExcluidasComponent, type DatosEtapasExcluidas } from './etapas-excluidas.component';
import { FormularioCampanaComponent } from './formulario-campana.component';
import { FormularioMensajeAutomaticoComponent, type DatosMensajeAutomatico } from './formulario-mensaje-automatico.component';
import { PlantillasWhatsappService } from './plantillas-whatsapp.service';
import { ProgramarEnvioComponent, type DatosProgramarEnvio } from './programar-envio.component';
import { PlantillasWhatsappComponent } from './plantillas-whatsapp.component';
import { AYUDA_MOTIVO, ESTADOS_FILTRO_CAMPANAS, ENVIO_APAGADO_PANTALLA, ENVIO_FRENADO_PANTALLA, ENVIO_SIN_CONFIGURAR_PANTALLA, HORARIO_ENVIO, MOTIVO_CORTO, PASOS_CAMPANAS, PASOS_CORTOS_CAMPANAS, esTecnico } from './textos-campanas';
// E-P3X: lista de exclusión «ya gestionado», como pestaña.
import { YaGestionadosComponent } from './ya-gestionados.component';
// «Cargar base a Chatwoot», como pestaña.
import { CargarBaseComponent } from './cargar-base.component';
// E-P5M: métricas por campaña (reactivación, citas reagendadas y ROI), solo lectura.
import { MetricasCampanaComponent } from './metricas-campana.component';
import { MetricasCampanasService, type MetricasCampana, type ReporteMetricasCampanas } from './metricas-campanas.service';
import { ZONA } from '../../../core/shared/utilidades/formato';

/** cada cuánto se vuelve a pedir el avance de una campaña que se envía sola. */
export const CADA_MS_AVANCE = 15_000;

/**
 * La campaña como llega del servidor: los campos de
 * (`CampanaVistaAmpliada`) son opcionales aquí para que el panel no se rompa
 * con un servidor anterior.
 */
export type CampanaPanel = CampanaVista & Partial<Omit<CampanaVistaAmpliada, keyof CampanaVista>>;

/**
 * Campañas de remarketing (P5).
 *
 * Quien escribe no aprueba. El panel lo hace visible en cada tarjeta —quién la
 * escribió y quién la aprobó— porque el control solo sirve si se ve: una doble
 * firma que nadie mira es una firma sola.
 *
 * («Permitir con aviso»): los precios y las ofertas no dan aviso. Lo
 * delicado (una indicación, una promesa de resultado) sale en la
 * tarjeta y en la ventana de aprobar como una línea tranquila, y para aprobar
 * hay que marcar «Lo revisé, apruebo el texto así».
 */
@Component({
  selector: 'app-campanas',
  standalone: true,
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatTooltipModule,
    TranslateModule,
    CabeceraPaginaComponent,
    EstadoVacioComponent,
    IconoComponent,
    PlantillasWhatsappComponent,
    // presupuesto del mes y bajas por WhatsApp.
    BajasPresupuestoComponent,
    // E-P3X: lista «ya gestionado».
    YaGestionadosComponent,
    // «Cargar base a Chatwoot».
    CargarBaseComponent,
    // E-P5M: tarjeta de métricas de cada campaña.
    MetricasCampanaComponent,
    // 195: el envío, las bajas, los mensajes de las citas y la carga de bases se encienden aquí.
    InterruptoresComponent,
  ],
  templateUrl: './campanas.component.html',
  styleUrl: './campanas.component.scss',
})
export class CampanasComponent implements OnInit {
  private traductor = inject(TranslateService);
  private supervision = inject(SupervisionService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private envioCampanas = inject(EnvioCampanasService);
  private metricasCampanas = inject(MetricasCampanasService);
  /** Solo para «Ver si Meta ya respondió»: se pide al usarlo. */
  private inyector = inject(Injector);
  /** Opcional: dentro de Chatwoot esta pantalla va sin router propio. */
  private ruta = inject(ActivatedRoute, { optional: true });
  private destruir = inject(DestroyRef);
  /** mientras una campaña se envía sola, su avance se vuelve a pedir cada `CADA_MS_AVANCE`. */
  private sondeo: ReturnType<typeof setInterval> | null = null;

  readonly items = signal<CampanaPanel[]>([]);
  /** filtro por estado y «Ver archivadas» (las archivadas no salen en la lista de siempre). */
  readonly filtro = signal<string>('');
  readonly verArchivadas = signal(false);
  readonly estadosFiltro = ESTADOS_FILTRO_CAMPANAS;
  readonly visibles = computed(() => (this.filtro() ? this.items().filter(c => this.estadoVisible(c) === this.filtro()) : this.items()));
  readonly conteo = computed(() => {
    const total: Record<string, number> = {};
    for (const c of this.items()) total[this.estadoVisible(c)] = (total[this.estadoVisible(c)] ?? 0) + 1;
    return total;
  });
  /** Campañas, plantillas de WhatsApp o la lista «ya gestionado». */
  readonly vista = signal<'campanas' | 'plantillas' | 'ya-gestionados' | 'cargar-base'>('campanas');
  readonly motivoCorto = MOTIVO_CORTO;
  readonly ayudaMotivo = AYUDA_MOTIVO;
  readonly nombreCategoria = NOMBRE_CATEGORIA_PLANTILLA;
  readonly nombreEstadoPlantilla = NOMBRE_ESTADO_PLANTILLA;
  readonly cargando = signal(true);
  readonly fallo = signal(false);

  /**
   * (111): escribir, preparar, aprobar o devolver (nunca la propia) y pausar es `campana:administrar` (Gestión y
   * Supervisión). Quien solo ve Campañas (Asesor comercial, Auditoría) no tiene ningún botón que cambie algo.
   */
  readonly puedeCrear = puedeEscribir(this.sesion, 'campana:administrar');
  readonly puedeAprobar = this.puedeCrear;
  /** «Enviar campaña» y «Reanudar envío» (`campana:enviar`): Gestión y Supervisión desde la 111. */
  readonly puedeEnviar = puedeEscribir(this.sesion, 'campana:enviar');
  /** «¿Cómo funciona?»: los pasos, en corto. */
  readonly pasos = PASOS_CAMPANAS;
  /** «Cómo se usa», a la vista en la cabecera; el detalle sigue plegado. */
  readonly pasosCortos = PASOS_CORTOS_CAMPANAS;
  /** el módulo con el que se confunde. */
  readonly enlaces = [{ texto: 'Ir a «Promociones»', ruta: '/panel/promociones' }] as const;
  readonly horario = HORARIO_ENVIO;
  /** E-P5M: las métricas son parte de Campañas (el servidor pide su permiso). */
  readonly puedeVerMetricas = this.sesion.puede('campana:leer');
  readonly reporteMetricas = signal<ReporteMetricasCampanas | null>(null);
  readonly falloMetricas = signal(false);

  /** Las que esperan revisión: es lo que alguien tiene que mirar hoy. */
  readonly enRevision = computed(() => this.items().filter(c => c.estado === 'en_revision').length);

  /**
   * el interruptor `CRM_ENVIO_CAMPANAS` tal como lo ve el servidor.
   * `null` mientras carga o si no se pudo leer: entonces tampoco se ofrece
   * «Enviar» (ante la duda, no se envía).
   */
  readonly estadoEnvio = signal<EstadoEnvioCampanas | null>(null);
  private readonly presupuesto = viewChild(BajasPresupuestoComponent);
  readonly falloEstadoEnvio = signal(false);
  /** Cómo va el envío de cada campaña aprobada o enviada. */
  readonly detalles = signal<Record<string, DetalleEnvioCampana>>({});
  /** Mientras se pone en marcha no se pulsa otra vez. */
  readonly enviando = signal<string | null>(null);
  readonly textoApagado = ENVIO_APAGADO_PANTALLA;

  /**
   * lo que dice la franja del envío, para el negocio. El motivo técnico (variables que faltan) va aparte, en
   * «Detalles», solo si lo hay.
   */
  readonly franjaEnvio = computed(() => {
    const envio = this.estadoEnvio();
    if (!envio) return null;
    if (envio.configurado) return { encendido: true, conectando: false, titulo: 'El envío está encendido', texto: '' };
    // la lectura de Chatwoot arranca tras una actualización: en neutro, sin «falta configuración».
    if (envio.conectando) {
      return {
        encendido: false,
        conectando: true,
        titulo: 'Conectando con Chatwoot…',
        texto: 'Tarda unos minutos después de una actualización. Las campañas aprobadas salen solas cuando termine.',
      };
    }
    // Una línea clara de qué pasa y qué hacer; los nombres de los ajustes del servidor no se enseñan.
    if (envio.estado === 'apagado') {
      // Si lo frena el servidor, el negocio no lo puede encender arriba: se dice así.
      const frenado = /desde el servidor/.test(envio.motivo ?? '');
      return { encendido: false, conectando: false, titulo: 'El envío de campañas está apagado', texto: frenado ? ENVIO_FRENADO_PANTALLA : this.textoApagado };
    }
    const motivo = envio.motivo;
    return {
      encendido: false,
      conectando: false,
      titulo: 'El envío no está listo',
      texto: motivo && !esTecnico(motivo) ? motivo : ENVIO_SIN_CONFIGURAR_PANTALLA,
    };
  });

  /** Solo se ofrece «Enviar campaña» con el envío encendido, configurado y con el proveedor real. */
  readonly envioDisponible = computed(() => this.estadoEnvio()?.configurado === true);

  ngOnInit(): void {
    this.cargar();
    this.cargarEstadoEnvio();
    this.destruir.onDestroy(() => this.pararSondeo());
    // `?nuevo=automatico&receta=…`: llega desde una regla del pipeline a crear su mensaje automático (con el texto sugerido).
    const parametros = this.ruta?.snapshot.queryParamMap;
    if (this.puedeCrear && parametros?.get(PARAMETRO_NUEVO_MENSAJE_AUTOMATICO) === 'automatico') {
      this.crearAutomatico(RECETAS_AUTOMATIZACION.find(r => r.id === parametros.get('receta'))?.whatsapp ?? null);
    }
  }

  //****  Mensajes automáticos  ****//

  readonly esperaMeta = ESPERA_REVISION_META;

  esAutomatico(campana: CampanaPanel): boolean {
    return campana.tipo === 'automatico';
  }

  /** «Esperando a Meta», «Aprobada por Meta», «Rechazada por Meta: …». */
  estadoMeta(campana: CampanaPanel): string {
    return estadoMetaEnPalabras(campana.plantilla?.estado ?? null, campana.plantilla?.motivoMeta ?? null);
  }

  /** Cómo va en Meta: `esperando`, `aprobada`, `rechazada` (también pausada o deshabilitada) o `sin_enviar`. */
  claveMeta(campana: CampanaPanel): string {
    return estadoMetaDePlantilla(campana.plantilla?.estado ?? null);
  }

  /** «Nuevo mensaje automático» (con un texto sugerido si llega desde una receta). */
  crearAutomatico(sugerencia: MensajeAutomaticoSugerido | null = null): void {
    this.abrirAutomatico({ sugerencia });
  }

  /** Corregir el texto (también cuando Meta lo rechazó): va a Meta como plantilla nueva y vuelve a revisión. */
  corregirAutomatico(campana: CampanaPanel): void {
    this.abrirAutomatico({
      mensaje: {
        id: campana.id,
        nombre: campana.nombre,
        mensaje: campana.mensaje,
        estado: campana.estado,
        categoria: campana.plantilla?.categoria ?? null,
        exclusionEtapasPropia: campana.exclusionEtapasPropia,
        etapasExcluidas: campana.etapasExcluidas,
      },
    });
  }

  private abrirAutomatico(datos: DatosMensajeAutomatico): void {
    this.dialogo
      .open(FormularioMensajeAutomaticoComponent, { data: datos, width: '36rem', maxWidth: '96vw', autoFocus: 'first-tabbable' })
      .afterClosed()
      .subscribe(hecho => {
        if (hecho) this.cargar();
      });
  }

  /** «Actualizar estado desde Meta»: lee de Meta si ya aprobó (o rechazó) las plantillas enviadas. */
  actualizarMeta(): void {
    this.inyector.get(PlantillasWhatsappService).sincronizar().subscribe({
      next: resultado => {
        this.notificador.exito(resultado.cambiadas > 0 ? 'Estado actualizado desde Meta.' : 'Meta todavía no ha cambiado nada.');
        this.cargar();
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  /** El envío, el tope, el presupuesto o las bajas cambiaron arriba: se releen el estado y el presupuesto. */
  alCambiarEnvio(): void {
    this.cargarEstadoEnvio();
    this.presupuesto()?.cargar();
  }

  cargarEstadoEnvio(): void {
    this.envioCampanas.estado().subscribe({
      next: estado => {
        this.estadoEnvio.set(estado);
        this.falloEstadoEnvio.set(false);
      },
      error: () => {
        this.estadoEnvio.set(null);
        this.falloEstadoEnvio.set(true);
      },
    });
  }

  /** Detalle del envío de las campañas que ya pueden enviar o enviaron. */
  private cargarDetalles(lista: CampanaPanel[]): void {
    for (const campana of lista) {
      if (campana.estado !== 'aprobada' && campana.estado !== 'enviada') continue;
      this.pedirDetalle(campana.id);
    }
  }

  detalleDe(campana: CampanaVista): DetalleEnvioCampana | null {
    return this.detalles()[campana.id] ?? null;
  }

  /** ¿se está enviando sola (en marcha y sin terminar)? */
  enMarcha(campana: CampanaVista): boolean {
    const automatico = this.detalleDe(campana)?.automatico;
    return Boolean(automatico && !automatico.terminadoEn);
  }

  /** lo ya decidido de la campaña (enviados, fallidos y quienes quedaron fuera) sobre el total, de 0 a 100. */
  avance(detalle: DetalleEnvioCampana): number {
    const total = detalle.enviados + detalle.fallidos + detalle.excluidos + detalle.pendientes;
    return total === 0 ? 0 : Math.round(((total - detalle.pendientes) / total) * 100);
  }

  /** el avance de las que se envían solas se vuelve a pedir mientras haya alguna en marcha. */
  private vigilarAvance(): void {
    const activas = this.items().filter(c => this.enMarcha(c));
    if (activas.length === 0) {
      this.pararSondeo();
      return;
    }
    if (this.sondeo) return;
    this.sondeo = setInterval(() => {
      const enMarcha = this.items().filter(c => this.enMarcha(c));
      if (enMarcha.length === 0) {
        this.pararSondeo();
        // Terminó alguna: la lista cambia de estado («Enviada»).
        this.cargar();
        return;
      }
      for (const campana of enMarcha) this.pedirDetalle(campana.id);
    }, CADA_MS_AVANCE);
  }

  private pararSondeo(): void {
    if (this.sondeo) clearInterval(this.sondeo);
    this.sondeo = null;
  }

  private pedirDetalle(campanaId: string): void {
    this.envioCampanas.detalle(campanaId).subscribe({
      next: detalle => {
        this.detalles.update(actual => ({ ...actual, [campanaId]: detalle }));
        this.vigilarAvance();
      },
      error: () => undefined,
    });
  }

  /** E-P5M: el reporte de métricas, una sola petición para todas las campañas. */
  private cargarMetricas(): void {
    if (!this.puedeVerMetricas) return;
    this.metricasCampanas.reporte().subscribe({
      next: reporte => {
        this.reporteMetricas.set(reporte);
        this.falloMetricas.set(false);
      },
      error: () => {
        this.reporteMetricas.set(null);
        this.falloMetricas.set(true);
      },
    });
  }

  /** Las métricas de una campaña, si el servidor la mide (aprobada, enviada o cancelada; nunca la de demostración). */
  metricasDe(campana: CampanaVista): MetricasCampana | null {
    return this.reporteMetricas()?.items.find(m => m.campanaId === campana.id) ?? null;
  }

  /** Kill switch por campaña: lo pendiente no sale hasta reanudar.: es el «Pausar envío». */
  detenerEnvio(campana: CampanaVista): void {
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: 'Pausar el envío',
        mensaje: 'Lo que falta de esta campaña no sale hasta que alguien lo reanude. El mensaje que esté saliendo ahora termina; el siguiente, no.',
        textoConfirmar: 'Pausar envío',
      },
      width: '32rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (!confirmado) return;
      this.envioCampanas.detener(campana.id).subscribe({
        next: detalle => {
          this.detalles.update(actual => ({ ...actual, [campana.id]: detalle }));
          this.notificador.aviso('Envío pausado. Lo que falta no sale hasta que alguien lo reanude.');
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  reanudarEnvio(campana: CampanaVista): void {
    this.envioCampanas.reanudar(campana.id).subscribe({
      next: detalle => {
        this.detalles.update(actual => ({ ...actual, [campana.id]: detalle }));
        this.notificador.exito(
          detalle.automatico && !detalle.automatico.terminadoEn
            ? 'Envío reanudado. Lo que falta sigue saliendo solo.'
            : 'Envío reanudado. Lo que falta sale cuando alguien pulse «Enviar campaña».',
        );
        this.vigilarAvance();
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  cargar(): void {
    this.cargando.set(true);
    this.fallo.set(false);
    (this.verArchivadas() ? this.supervision.campanasArchivadas() : this.supervision.campanas()).subscribe({
      next: lista => {
        this.items.set(lista.items);
        this.cargando.set(false);
        this.cargarDetalles(lista.items);
        this.cargarMetricas();
      },
      error: () => {
        this.cargando.set(false);
        this.fallo.set(true);
      },
    });
  }

  etiquetaEstado(estado: string): string {
    return estado === 'programada' ? 'Programada' : this.txt(`CAMPANAS.ESTADO_${estado.toUpperCase()}`);
  }

  /** El estado de la tarjeta y del filtro: una aprobada que espera su hora se ve «Programada». */
  estadoVisible(campana: CampanaPanel): string {
    return campana.estado === 'aprobada' && campana.programacion?.estado === 'programada' ? 'programada' : campana.estado;
  }

  /** «vie 28 nov, 9:00 a. m.», en hora local. */
  fechaHora(iso: string): string {
    return new Date(iso).toLocaleString('es-CO', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: ZONA,
    });
  }

  /** «Programar envío» (o «Cambiar fecha»): la campaña aprobada sale sola a esa hora. */
  programar(campana: CampanaPanel): void {
    const datos: DatosProgramarEnvio = {
      campanaId: campana.id,
      nombre: campana.nombre,
      personas: this.detalleDe(campana)?.pendientes ?? campana.destinatarios,
      programadaPara: campana.programacion?.estado === 'programada' ? campana.programacion.para : null,
    };
    const referencia = this.dialogo.open(ProgramarEnvioComponent, { data: datos, width: '34rem', maxWidth: '94vw', autoFocus: 'first-tabbable' });
    referencia.afterClosed().subscribe(actualizada => {
      if (!actualizada?.programacion) return;
      this.notificador.exito(`Campaña programada para el ${this.fechaHora(actualizada.programacion.para)}.`);
      this.cargar();
    });
  }

  /** Cancelar la programación antes de su hora: la campaña queda aprobada, sin fecha. */
  cancelarProgramacion(campana: CampanaPanel): void {
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: 'Cancelar la programación',
        mensaje: 'La campaña no saldrá a esa hora. Sigue aprobada: puedes programarla otra vez o enviarla cuando quieras.',
        textoConfirmar: 'Cancelar programación',
      },
      width: '32rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (!confirmado) return;
      this.supervision.cancelarProgramacionCampana(campana.id).subscribe({
        next: () => {
          this.notificador.aviso('Programación cancelada. La campaña sigue aprobada.');
          this.cargar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  etiquetaSegmento(segmento: string): string {
    return this.txt(`CAMPANAS.SEGMENTO_${segmento.toUpperCase()}`);
  }

  /** El público: el segmento guardado o el del ciclo del cliente. */
  publico(campana: CampanaPanel): string {
    return campana.segmentoGuardado ? `Segmento: ${campana.segmentoGuardado.nombre}` : this.etiquetaSegmento(campana.segmento);
  }

  /** Ver o cambiar las etapas excluidas. Se cambian solo antes de aprobar. */
  etapas(campana: CampanaPanel): void {
    const datos: DatosEtapasExcluidas = {
      campanaId: campana.id,
      nombre: campana.nombre,
      editable: this.puedeCrear && (campana.estado === 'borrador' || campana.estado === 'en_revision'),
    };
    const referencia = this.dialogo.open(EtapasExcluidasComponent, { data: datos, width: '36rem', maxWidth: '96vw' });
    referencia.afterClosed().subscribe(cambiadas => {
      if (cambiadas) this.cargar();
    });
  }

  fecha(iso: string | null): string {
    if (!iso) return '—';
    return new Date(iso).toLocaleDateString('es-CO', {
      day: 'numeric',
      month: 'short',
      timeZone: ZONA,
    });
  }

  /** ¿Esta persona puede aprobar esta campaña concreta? */
  puedeAprobarEsta(campana: CampanaVista): boolean {
    if (!this.puedeAprobar || campana.estado !== 'en_revision') return false;
    // El servidor lo rechaza igualmente, pero ofrecer un botón que siempre
    // falla es una trampa para quien lo pulsa.
    return campana.creadaPor !== this.sesion.usuario()?.nombreCompleto;
  }

  crear(): void {
    const referencia = this.dialogo.open(FormularioCampanaComponent, {
      width: '38rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe(hecha => {
      if (hecha) this.cargar();
    });
  }

  /** alternar entre la lista de siempre y las archivadas. */
  alternarArchivadas(): void {
    this.verArchivadas.set(!this.verArchivadas());
    this.filtro.set('');
    this.cargar();
  }

  /** editar solo un borrador (o una devuelta); el resto se duplica. Un mensaje automático se corrige siempre. */
  puedeEditar(campana: CampanaPanel): boolean {
    if (this.esAutomatico(campana)) return this.puedeCrear && !campana.archivada;
    return this.puedeCrear && !campana.archivada && (campana.estado === 'borrador' || campana.estado === 'rechazada');
  }

  /** archivar lo que ya no es borrador y no está saliendo ahora. */
  puedeArchivar(campana: CampanaPanel): boolean {
    return this.puedeCrear && campana.estado !== 'borrador' && !campana.enCurso;
  }

  puedeBorrar(campana: CampanaPanel): boolean {
    return this.puedeCrear && !campana.enCurso;
  }

  editar(campana: CampanaPanel): void {
    if (this.esAutomatico(campana)) return this.corregirAutomatico(campana);
    const referencia = this.dialogo.open(FormularioCampanaComponent, {
      width: '38rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
      data: { campana },
    });
    referencia.afterClosed().subscribe(hecha => {
      if (hecha) this.cargar();
    });
  }

  duplicar(campana: CampanaPanel): void {
    this.supervision.duplicarCampana(campana.id).subscribe({
      next: copia => {
        this.notificador.exito(`Quedó una copia en borrador: «${copia.nombre}».`);
        if (this.verArchivadas()) this.alternarArchivadas();
        else this.cargar();
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  /** Archivar pregunta antes (sin rojo: se deshace con «Quitar de archivadas»); sacarla del archivo es directo. */
  archivar(campana: CampanaPanel, archivar: boolean): void {
    if (!archivar) {
      this.aplicarArchivo(campana, false);
      return;
    }
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: 'Archivar la campaña',
        mensaje:
          'Sale de la lista de campañas. No se borra nada: conserva su texto, a quién iba y lo que se envió, y la ves en «Ver archivadas», desde donde la devuelves con «Quitar de archivadas».',
        detalle: campana.nombre,
        textoConfirmar: 'Archivar',
      },
      width: '32rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (confirmado) this.aplicarArchivo(campana, true);
    });
  }

  private aplicarArchivo(campana: CampanaPanel, archivar: boolean): void {
    this.supervision.archivarCampana(campana.id, archivar).subscribe({
      next: () => {
        this.notificador.exito(archivar ? 'Campaña archivada. La ves en «Ver archivadas».' : 'Campaña de vuelta en la lista.');
        this.cargar();
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  /** borrar con confirmación; la que ya salió o está aprobada dice qué se pierde. Queda en la auditoría. */
  borrar(campana: CampanaPanel): void {
    const salio = campana.estado !== 'borrador' && campana.estado !== 'rechazada' && campana.estado !== 'en_revision';
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: 'Borrar la campaña',
        mensaje: salio
          ? 'Se borra la campaña con su registro de envíos y no se puede deshacer. Si fue una campaña real, mejor archívala.'
          : 'Se borra la campaña. No se puede deshacer.',
        detalle: campana.nombre,
        textoConfirmar: 'Borrar',
        destructivo: true,
      },
      width: '32rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (!confirmado) return;
      this.supervision.eliminarCampana(campana.id, salio).subscribe({
        next: () => {
          this.notificador.exito('Campaña borrada.');
          this.cargar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  /** Calcula a cuántas personas iría y a cuántas se excluye. */
  preparar(campana: CampanaVista): void {
    this.supervision.prepararCampana(campana.id).subscribe({
      next: resultado => {
        this.notificador.exito(
          this.txt('CAMPANAS.PREPARADA', {
            destinatarios: resultado.destinatarios,
            excluidos: resultado.excluidos,
          }),
        );
        this.cargar();
      },
      error: (error: unknown) => this.notificador.error(error),
    });
  }

  /** las líneas de aviso del texto de la campaña (vacío si no hay). */
  avisosDe(campana: CampanaPanel): string[] {
    return (campana.avisos ?? []).map(aviso => aviso.texto);
  }

  aprobar(campana: CampanaPanel): void {
    const avisos = this.avisosDe(campana);
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: this.esAutomatico(campana) ? 'Aprobar el mensaje automático' : this.txt('CAMPANAS.APROBAR_TITULO'),
        mensaje: this.esAutomatico(campana)
          ? 'Desde que lo apruebes (y Meta apruebe el texto), las reglas del pipeline que lo usen se lo mandan a cada persona que cumpla la regla: una sola vez, solo si autorizó mensajes y en el horario de envío.'
          : this.txt('CAMPANAS.APROBAR_MENSAJE', {
              destinatarios: campana.destinatarios,
              // todos los que quedan fuera, no solo los del control pendiente (el detalle por motivo está en la tarjeta).
              excluidos: campana.excluidos ?? campana.excluidosPorControl,
            }),
        detalle: campana.mensaje,
        textoConfirmar: this.txt('CAMPANAS.APROBAR'),
        // con avisos, se enseñan y hay que marcar la casilla para aprobar.
        ...(avisos.length > 0 ? { avisos, casilla: TEXTO_AVISO_REVISADO } : {}),
      },
      width: '34rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (!confirmado) return;
      this.supervision.aprobarCampana(campana.id, true, undefined, avisos.length > 0).subscribe({
        next: () => {
          this.notificador.exito(this.txt('CAMPANAS.APROBADA'));
          this.cargar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  /** Rechazar exige decir qué corregir: «no» a secas no ayuda a nadie. */
  rechazar(campana: CampanaVista): void {
    const referencia = this.dialogo.open(PedirTextoDialogComponent, {
      data: {
        titulo: this.txt('CAMPANAS.RECHAZAR_TITULO'),
        etiqueta: this.txt('CAMPANAS.RECHAZAR_ETIQUETA'),
        ayuda: this.txt('CAMPANAS.RECHAZAR_AYUDA'),
        minimo: 5,
        maximo: 300,
        textoConfirmar: this.txt('CAMPANAS.RECHAZAR'),
      },
      width: '32rem',
      maxWidth: '94vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe((motivo: string | undefined) => {
      if (!motivo) return;
      this.supervision.aprobarCampana(campana.id, false, motivo).subscribe({
        next: () => {
          this.notificador.exito(this.txt('CAMPANAS.RECHAZADA'));
          this.cargar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  /**
   * «Enviar campaña». Pide confirmación con lo que va a pasar y la deja
   * en marcha: sale sola, a un ritmo seguro y con el tope por día; se puede
   * pausar en cualquier momento. Nada sale dentro de esta petición.
   */
  enviar(campana: CampanaPanel): void {
    if (this.enviando()) return;
    const envio = this.estadoEnvio();
    const pendientes = this.detalleDe(campana)?.pendientes ?? campana.destinatarios;
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: 'Enviar la campaña',
        mensaje:
          `Le llegará a ${pendientes} ${pendientes === 1 ? 'persona' : 'personas'}. Sale sola, poco a poco` +
          (envio ? ` (hasta ${envio.porMinuto} por minuto y ${envio.topeDiario} por día; si no alcanza, sigue al día siguiente)` : '') +
          ', y solo en el horario permitido. Antes de cada mensaje se vuelve a revisar que la persona pueda recibirlo. Puedes pausarla cuando quieras.',
        detalle: campana.mensaje,
        textoConfirmar: 'Enviar campaña',
      },
      width: '34rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (!confirmado) return;
      this.enviando.set(campana.id);
      this.supervision.iniciarEnvioCampana(campana.id).subscribe({
        next: inicio => {
          this.enviando.set(null);
          this.notificador.exito(
            inicio.espera
              ? `Campaña en marcha. Empieza sola cuando se abra el horario de envío: ${inicio.espera}`
              : 'Campaña en marcha: los mensajes salen solos, poco a poco. Aquí verás el avance.',
          );
          this.pedirDetalle(campana.id);
        },
        error: (error: unknown) => {
          this.enviando.set(null);
          this.notificador.error(error);
        },
      });
    });
  }

  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
