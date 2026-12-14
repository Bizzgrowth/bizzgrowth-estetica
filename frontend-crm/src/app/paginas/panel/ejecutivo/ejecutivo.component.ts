import { Component, computed, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { RouterLink } from '@angular/router';
import { PERMISO_CONEXIONES, type EstadoAgenteVista, type IntegracionVista } from '@bizzgrowth-crm/contratos';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { SupervisionService } from '../../../core/shared/services/supervision.service';
import { CortarAgenteComponent } from './cortar-agente.component';
import { FrenoEtiquetasComponent } from './freno-etiquetas.component';
import { IndicadoresGestionComponent } from './indicadores-gestion.component';
import { AgendadasComponent } from './agendadas.component';
import { RendimientoIaComponent } from './rendimiento-ia.component';
import { ResumenOperacionComponent } from './resumen-operacion.component';
import { SinAsignarComponent } from './sin-asignar.component';
import { ZONA } from '../../../core/shared/utilidades/formato';

/** Los servicios cuya falla se avisa arriba de Supervisión (su estado y su detalle viven en «Conexiones»). */
export const SERVICIOS_AVISADOS: readonly { codigo: string; nombre: string }[] = [
  { codigo: 'whatsapp', nombre: 'WhatsApp' },
  { codigo: 'chatwoot', nombre: 'Chatwoot' },
  { codigo: 'agente-ia', nombre: 'IA de WhatsApp' },
  { codigo: 'llm-gateway', nombre: 'Servicio de la IA' },
];

/** Los nombres de los servicios que fallan, en el orden de `SERVICIOS_AVISADOS`. Pura. */
export function serviciosConFalla(items: readonly IntegracionVista[]): string[] {
  return fallasDe(items).map(f => f.nombre);
}

/** Cada servicio que falla con lo que pasa, en palabras (el detalle de la comprobación), en el orden de `SERVICIOS_AVISADOS`. Pura. */
export function fallasDe(items: readonly IntegracionVista[]): { nombre: string; detalle: string }[] {
  return SERVICIOS_AVISADOS.flatMap(s => {
    const item = items.find(i => i.codigo === s.codigo && i.estado === 'error');
    return item ? [{ nombre: s.nombre, detalle: item.detalle.trim() }] : [];
  });
}

/**
 * «Supervisión» (`/panel/ejecutivo`): el tablero de la operación para la gerencia. Arriba, solo cuando hace falta, los
 * avisos que piden hacer algo (etiquetas en pausa, un servicio que falla) y la línea de la IA con su apagado de
 * emergencia; después las cifras del día y de la semana (`app-resumen-operacion`), las conversaciones sin asesora,
 * las agendadas de hoy, el rendimiento de la IA y del equipo y los indicadores de gestión con su resumen semanal.
 * El estado de cada conexión y el envío a Meta viven en «Conexiones».
 */
@Component({
  selector: 'app-ejecutivo',
  standalone: true,
  imports: [
    MatButtonModule,
    MatDialogModule,
    TranslateModule,
    CabeceraPaginaComponent,
    RouterLink,
    IconoComponent,
    AparecerDirective,
    FrenoEtiquetasComponent,
    ResumenOperacionComponent,
    SinAsignarComponent,
    AgendadasComponent,
    RendimientoIaComponent,
    IndicadoresGestionComponent,
  ],
  templateUrl: './ejecutivo.component.html',
  styleUrl: './ejecutivo.component.scss',
})
export class EjecutivoComponent {
  private traductor = inject(TranslateService);
  private supervision = inject(SupervisionService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private almacen = inject(AlmacenDatos);
  private sesion = inject(SesionService);

  // El apagado de emergencia es del módulo IA (migración 074): su estado y sus botones salen solo con su permiso.
  // Sin él, la línea del asistente no se pinta ni se pide.
  readonly puedeCortar = puedeEscribir(this.sesion, 'ia:gestionar');
  /** El enlace al detalle de una falla, solo para quien abre «Conexiones». */
  readonly verConexiones = this.sesion.puede(PERMISO_CONEXIONES);

  // Lecturas por el mecanismo común (core/shared/datos/recurso.ts): se refrescan solas con la pestaña visible.
  private readonly recursoAgente = recurso('ejecutivo:agente', () => this.supervision.estadoAgente(), { cuando: () => this.puedeCortar });
  // Cada lectura lanza sondas reales a los servicios externos: cada 5 min, no cada 60 s. Misma clave que «Conexiones».
  private readonly recursoIntegraciones = recurso('ejecutivo:integraciones', () => this.supervision.integraciones(), {
    intervaloMs: 5 * 60_000,
  });

  readonly agente = computed<EstadoAgenteVista | null>(() => this.recursoAgente.datos());
  /** La línea del asistente: con el permiso de IA y sus datos a mano. Si falla, no se pinta y la página sigue. */
  readonly verAgente = computed(() => this.puedeCortar && this.agente() !== null);
  /** El apagado vigente más reciente, si lo hay. */
  readonly corte = computed(() => this.agente()?.cortesActivos[0] ?? null);
  readonly cortado = computed(() => this.corte() !== null);

  /** «Desde el 18 nov, 9:00 · lo apagó Ana · Motivo» o «Desde … · lo encendió Luis»; sin historia, que nunca se apagó. */
  readonly detalleAgente = computed(() => {
    const corte = this.corte();
    if (corte) {
      const partes = [`Desde el ${this.fecha(corte.activadoEn)}`];
      if (corte.activadoPor) partes.push(`la apagó ${corte.activadoPor}`);
      partes.push(corte.motivo);
      return partes.join(' · ');
    }
    const encendido = this.agente()?.ultimoEncendido;
    if (!encendido) return 'Responde a los clientes. Nunca se ha apagado.';
    const partes = [`Desde el ${this.fecha(encendido.en)}`];
    if (encendido.por) partes.push(`la encendió ${encendido.por}`);
    return partes.join(' · ');
  });

  /** Los servicios que fallan ahora, con qué pasa: un aviso arriba que lleva a «Conexiones». */
  readonly fallas = computed(() => fallasDe(this.recursoIntegraciones.datos()?.items ?? []));

  fecha(iso: string): string {
    return new Date(iso).toLocaleString('es-CO', {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: ZONA,
    });
  }

  /** Abre el diálogo de apagado: pide motivo, confirmación y segundo factor. */
  cortar(esSimulacro: boolean): void {
    this.abrir({ esSimulacro, cortesActivos: this.agente()?.cortesActivos ?? [] }, false);
  }

  reanudar(): void {
    this.abrir({ reanudar: true, cortesActivos: this.agente()?.cortesActivos ?? [] }, true);
  }

  private abrir(data: object, esReanudar: boolean): void {
    const referencia = this.dialogo.open(CortarAgenteComponent, {
      data,
      width: '34rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe(hecho => {
      if (!hecho) return;
      if (esReanudar) this.notificador.exito(String(this.traductor.instant('EJECUTIVO.REANUDADO')));
      // Tras apagar o encender cambia el estado de la IA: se refresca todo `ejecutivo`.
      this.almacen.invalidar('ejecutivo');
    });
  }
}
