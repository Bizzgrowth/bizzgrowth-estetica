import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatNativeDateModule } from '@angular/material/core';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule } from '@ngx-translate/core';
import type { EventoAuditoriaVista, TipoEventoAuditoria } from '@bizzgrowth-crm/contratos';
import { etiquetaAccion as etiquetaDeAccion } from './acciones-auditoria';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { recurso } from '../../../core/shared/datos/recurso';
import { AjustesService } from '../../../core/shared/services/ajustes.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { fechaHoraNegocio, hoyNegocio } from '../../../core/shared/utilidades/formato';
import { AccesosComponent } from './accesos.component';
import { DetalleEventoComponent } from './detalle-evento.component';
import { diaElegido, etiquetaRecurso, filtrarEventos, nombreArchivoCsv, quienHizo, recursosPresentes, sobreQue } from './filtro-auditoria';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/** Lo que devuelve el servidor como mucho; por encima hay que acotar las fechas. */
export const TOPE_AUDITORIA = 200;


/**
 * Auditoría: el registro de quién hizo qué y cuándo.
 *
 * Es solo lectura por diseño: la tabla tiene triggers que impiden UPDATE y
 * DELETE (append-only), de modo que el histórico no se puede alterar ni desde
 * la aplicación ni desde la base de datos.
 *
 * El registro va por el mecanismo común (`core/shared/datos/recurso.ts`): se
 * refresca solo cada 60 s con la pestaña visible, sin botón «Actualizar».
 *
 * Filtros (rediseño, mismo campo compacto que Leads,
 * Servicios y Equipo): «Desde» y «Hasta» van al servidor, que devuelve
 * los 200 más recientes del rango; la clave del recurso lleva el rango para
 * que cambiar una fecha pida de nuevo. Buscar y recurso filtran en pantalla.
 */
@Component({
  selector: 'app-auditoria',
  standalone: true,
  imports: [SELECTOR_CRM,
    FormsModule,
    MatButtonModule,
    MatDatepickerModule,
    MatNativeDateModule,
    MatDialogModule,
    MatTooltipModule,
    TranslateModule,
    CabeceraPaginaComponent,
    EstadoVacioComponent,
    IconoComponent,
    CargandoMarcaComponent,
    AparecerDirective,
    AccesosComponent,
  ],
  templateUrl: './auditoria.component.html',
  styleUrl: './auditoria.component.scss',
})
export class AuditoriaComponent {
  private ajustes = inject(AjustesService);
  private dialogo = inject(MatDialog);
  private sesion = inject(SesionService);
  private notificador = inject(NotificadorService);

  /** Mientras se registra la descarga: no se pide dos veces. */
  readonly descargando = signal(false);

  // ── Filtros ───────────────────────────────────────────────────────────────

  readonly busqueda = signal('');
  /**
   * «Cambios» al entrar: las consultas (abrir la agenda, leer una ficha) son decenas y tapaban lo que de verdad pasó.
   * Va al servidor, así el tope de 200 cuenta solo lo que se pidió ver.
   */
  readonly tipo = signal<TipoEventoAuditoria>('cambios');
  readonly tipos: readonly { valor: TipoEventoAuditoria; texto: string }[] = [
    { valor: 'cambios', texto: 'Cambios' },
    { valor: 'consultas', texto: 'Consultas' },
    { valor: 'todos', texto: 'Todo' },
  ];
  /** Vacío = todos los recursos. */
  readonly filtroRecurso = signal('');
  /** Días elegidos en el calendario (medianoche local); `null` = sin límite. */
  readonly fechaDesde = signal<Date | null>(null);
  readonly fechaHasta = signal<Date | null>(null);
  /** Tope de los calendarios: no hay eventos en el futuro. */
  readonly hoy = new Date();

  /** Los mismos días como AAAA-MM-DD, que es lo que viaja al servidor. */
  readonly desde = computed(() => diaElegido(this.fechaDesde()));
  readonly hasta = computed(() => diaElegido(this.fechaHasta()));

  /**
   * «Desde» después de «Hasta». El calendario ya no deja elegirlo, pero sí se
   * puede escribir: en ese caso no se pide nada y se avisa en el campo.
   */
  readonly rangoAlReves = computed(() => {
    const desde = this.desde();
    const hasta = this.hasta();
    return desde !== null && hasta !== null && desde > hasta;
  });

  // ── Datos ─────────────────────────────────────────────────────────────────

  /** La clave lleva el rango: cambiar una fecha es otra lectura (y otra caché). */
  readonly registro = recurso(
    () => `auditoria:eventos:${this.tipo()}:${this.desde() ?? ''}:${this.hasta() ?? ''}`,
    () => {
      const tipo = this.tipo();
      return this.ajustes.auditoria({ desde: this.desde(), hasta: this.hasta(), tipo: tipo === 'todos' ? null : tipo });
    },
    { cuando: () => !this.rangoAlReves() },
  );
  readonly items = computed<EventoAuditoriaVista[]>(() => this.registro.datos()?.items ?? []);
  readonly cargando = computed(() => this.registro.primeraCarga());
  readonly fallo = computed(() => this.registro.error() !== null && !this.registro.tieneDatos());

  readonly puedeExportar = this.sesion.puede('auditoria:leer');

  /** la pestaña «Accesos» (inicios de sesión y acciones delicadas con IP y equipo). */
  readonly puedeVerAccesos = this.sesion.puede('auditoria:accesos');
  readonly vista = signal<'eventos' | 'accesos'>('eventos');

  /** Recursos presentes en lo cargado, para el desplegable de filtro. */
  readonly recursos = computed(() => recursosPresentes(this.items(), this.filtroRecurso()));

  readonly visibles = computed(() =>
    filtrarEventos(
      this.items(),
      { busqueda: this.busqueda(), recurso: this.filtroRecurso() },
      accion => this.etiquetaAccion(accion),
    ),
  );

  readonly hayFiltros = computed(() =>
    Boolean(this.busqueda().trim() || this.filtroRecurso() || this.fechaDesde() || this.fechaHasta()),
  );

  readonly hayRango = computed(() => Boolean(this.desde() || this.hasta()));

  /** Llegó el tope: puede haber eventos más antiguos que no se ven. */
  readonly enElTope = computed(() => this.items().length >= TOPE_AUDITORIA);

  /** «Quitar filtros»: deja el registro como al entrar, fechas incluidas. */
  limpiarFiltros(): void {
    this.busqueda.set('');
    this.filtroRecurso.set('');
    this.fechaDesde.set(null);
    this.fechaHasta.set(null);
  }

  /** La acción en palabras; con el evento, el cambio de estado de una cita dice a cuál («Cita cancelada»). */
  etiquetaAccion(accion: string, evento?: EventoAuditoriaVista): string {
    return etiquetaDeAccion(accion, evento);
  }

  quien(evento: EventoAuditoriaVista): string {
    return quienHizo(evento);
  }

  readonly sobreQue = sobreQue;
  readonly etiquetaRecurso = etiquetaRecurso;

  fechaHora(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  /**
   * Todas las filas abren detalle.
   *
   * Antes solo se abrían las que traían antes/después, así que un inicio de
   * sesión o una consulta de cliente —auditoría igual de legítima— no
   * respondían al clic y parecían filas rotas. El detalle ya explica el caso
   * sin cambios de datos.
   */
  tieneDetalle(): boolean {
    return true;
  }

  verDetalle(evento: EventoAuditoriaVista): void {
    this.dialogo.open(DetalleEventoComponent, {
      data: { evento, etiqueta: this.etiquetaAccion(evento.accion, evento) },
      width: '40rem',
      maxWidth: '96vw',
    });
  }

  /**
   * «Descargar CSV» de lo que está en pantalla, con todos los filtros (rango de fechas del servidor, recurso y
   * búsqueda). Primero se registra la descarga en la auditoría; el archivo se arma solo si eso respondió bien.
   */
  exportarCsv(): void {
    const filas = this.visibles();
    if (filas.length === 0 || this.descargando()) return;
    this.descargando.set(true);
    this.ajustes
      .registrarDescargaAuditoria({
        filas: filas.length,
        desde: this.desde(),
        hasta: this.hasta(),
        recurso: this.filtroRecurso() || null,
        conBusqueda: this.busqueda().trim() !== '',
      })
      .subscribe({
        next: () => {
          this.descargando.set(false);
          this.armarCsv(filas);
          // La descarga ya es un evento más del registro.
          this.registro.recargar();
        },
        error: (error: unknown) => {
          this.descargando.set(false);
          this.notificador.error(error);
        },
      });
  }

  /** El archivo: una fila por evento, con quién lo hizo por su nombre (o «La IA», «El sistema»). */
  private armarCsv(filas: readonly EventoAuditoriaVista[]): void {
    const cabecera = ['fecha', 'quien', 'accion', 'sobre_que', 'recurso', 'recurso_id', 'actor_id'];
    const cuerpo = filas.map(evento =>
      [
        evento.ocurridoEn,
        quienHizo(evento),
        this.etiquetaAccion(evento.accion, evento),
        sobreQue(evento),
        evento.recurso,
        evento.recursoId ?? '',
        evento.actorId ?? '',
      ]
        // Entre comillas y sin que una hoja de cálculo tome un nombre por fórmula.
        .map(valor => `"${String(valor).replace(/^([=+\-@\t\r])/, "'$1").replace(/"/g, '""')}"`)
        .join(','),
    );
    const contenido = [cabecera.join(','), ...cuerpo].join('\n');
    // BOM al inicio: sin él, Excel abre el CSV sin reconocer UTF-8 y rompe las
    // tildes. Se escribe escapado para no dejar un carácter invisible aquí.
    const bom = String.fromCharCode(0xfeff);
    const blob = new Blob([bom + contenido], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = nombreArchivoCsv(this.desde(), this.hasta(), hoyNegocio());
    enlace.click();
    URL.revokeObjectURL(url);
  }
}
