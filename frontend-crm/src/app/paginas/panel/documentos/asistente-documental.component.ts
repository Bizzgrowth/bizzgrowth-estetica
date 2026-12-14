import { ChangeDetectionStrategy, Component, ElementRef, Input, computed, inject, signal, viewChild } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import {
  LARGO_PREGUNTA_DOCUMENTAL,
  NOMBRE_ESTADO_DOCUMENTO,
  NOMBRE_VENCIMIENTO_PREGUNTA,
  VENCIMIENTOS_PREGUNTA,
  type CategoriaDocumentalVista,
  type RespuestaAsistenteDocumental,
  type VencimientoPregunta,
} from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { DocumentalService } from '../../../core/shared/services/documental.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { TONO_ESTADO_DOCUMENTO, fechaDocumento } from './estado-documento';

/** Preguntas de ejemplo si el servidor no trae las suyas (hechas con los documentos del rol). Un clic las pregunta. */
export const EJEMPLOS_PREGUNTA = [
  '¿Qué documentos vencen este mes?',
  '¿Qué documentos están vencidos?',
  '¿Qué vence el próximo mes?',
] as const;

/** Preguntas que se guardan en pantalla; las más viejas se van. */
export const TURNOS_MAXIMOS = 10;

/** Una pregunta y lo que pasó con ella: esperando, con respuesta o con un error. */
export interface TurnoAsistente {
  id: number;
  pregunta: string;
  respuesta: RespuestaAsistenteDocumental | null;
  fallo: string | null;
}

/**
 * «Preguntar a la IA» (pestaña de la búsqueda en Documentos): se escribe y se pregunta con Enter o con el botón, sin
 * elegir nada. Las respuestas quedan una debajo de otra (la última arriba) con sus fuentes, que enlazan a la ficha del
 * documento; si no encontró nada, los documentos de nombre parecido. Categoría y vencimiento quedan plegados en «Afinar
 * la búsqueda (opcional)». Si el asistente está apagado, lo dice y, a quien administra «Inteligencia artificial», le
 * deja el enlace para encenderlo.
 */
@Component({
  selector: 'app-asistente-documental',
  standalone: true,
  imports: [MatButtonModule, RouterLink, BadgeEstadoComponent, CargandoMarcaComponent, IconoComponent, SELECTOR_CRM],
  templateUrl: './asistente-documental.component.html',
  styleUrl: './asistente-documental.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AsistenteDocumentalComponent {
  private servicio = inject(DocumentalService);
  private sesion = inject(SesionService);
  private siguienteId = 1;
  private caja = viewChild<ElementRef<HTMLTextAreaElement>>('caja');

  /** Las categorías que el rol puede ver (las del catálogo de la página). */
  @Input() categorias: CategoriaDocumentalVista[] = [];

  readonly largoPregunta = LARGO_PREGUNTA_DOCUMENTAL;
  readonly vencimientos = VENCIMIENTOS_PREGUNTA;
  readonly nombreVencimiento = NOMBRE_VENCIMIENTO_PREGUNTA;
  readonly nombreEstado = NOMBRE_ESTADO_DOCUMENTO;
  readonly tonoEstado = TONO_ESTADO_DOCUMENTO;
  readonly puedeEncender = this.sesion.puede('ia:gestionar');

  /** `null` mientras se consulta si está encendido. */
  readonly encendido = signal<boolean | null>(null);
  readonly falloEstado = signal<string | null>(null);
  /** Preguntas de ejemplo del inicio (las del servidor o, si no trae, las de siempre). */
  readonly ejemplos = signal<readonly string[]>(EJEMPLOS_PREGUNTA);
  readonly pregunta = signal('');
  readonly categoria = signal('');
  readonly vencimiento = signal<'' | VencimientoPregunta>('');
  readonly preguntando = signal(false);
  /** Lo conversado, la última pregunta primero. */
  readonly turnos = signal<TurnoAsistente[]>([]);
  /** Cuántos filtros opcionales hay puestos. */
  readonly filtrosPuestos = computed(() => (this.categoria() ? 1 : 0) + (this.vencimiento() ? 1 : 0));

  constructor() {
    this.consultarEstado();
  }

  consultarEstado(): void {
    this.falloEstado.set(null);
    this.servicio.estadoAsistente().subscribe({
      next: e => {
        this.encendido.set(e.encendido);
        if (e.sugerencias?.length) this.ejemplos.set(e.sugerencias);
      },
      error: (error: unknown) => {
        this.encendido.set(false);
        this.falloEstado.set(esErrorApi(error) ? error.mensaje : 'No pudimos saber si el asistente está encendido.');
      },
    });
  }

  fecha(dia: string | null): string {
    return fechaDocumento(dia);
  }

  /** «vence el 1 mar 2027» o «sin fecha de vencimiento». */
  vence(dia: string | null): string {
    return dia ? `vence ${fechaDocumento(dia)}` : 'sin fecha de vencimiento';
  }

  /** Cuántos documentos leyó la IA (y de cuántos que coincidían), el periodo aplicado y el recordatorio de confirmar. */
  pie(r: RespuestaAsistenteDocumental): string {
    if (r.revisados === 0) return '';
    const partes: string[] = [];
    const leidos = `La IA leyó ${r.revisados} ${r.revisados === 1 ? 'documento' : 'documentos'}`;
    partes.push(r.coinciden > r.revisados ? `${leidos} de ${r.coinciden} que coinciden: haz la pregunta más precisa para ver los demás.` : `${leidos}.`);
    if (r.filtros.vencimiento) partes.push(`Periodo: ${NOMBRE_VENCIMIENTO_PREGUNTA[r.filtros.vencimiento].toLowerCase()}.`);
    else if (r.filtros.desde && r.filtros.hasta) partes.push(`Periodo: vencen del ${fechaDocumento(r.filtros.desde)} al ${fechaDocumento(r.filtros.hasta)}.`);
    partes.push('Respuesta hecha con IA: confirma el dato en la ficha del documento.');
    return partes.join(' ');
  }

  escribir(evento: Event): void {
    this.pregunta.set((evento.target as HTMLTextAreaElement).value);
  }

  /** Un ejemplo o una sugerencia: se pregunta de una vez. */
  usarEjemplo(texto: string): void {
    this.pregunta.set(texto);
    this.preguntar();
  }

  elegirCategoria(valor: string): void {
    this.categoria.set(valor);
  }

  elegirVencimiento(valor: string): void {
    this.vencimiento.set((VENCIMIENTOS_PREGUNTA as readonly string[]).includes(valor) ? (valor as VencimientoPregunta) : '');
  }

  quitarFiltros(): void {
    this.categoria.set('');
    this.vencimiento.set('');
  }

  /** Enter envía; Mayúsculas + Enter hace un salto de línea. */
  teclaEnPregunta(evento: KeyboardEvent): void {
    if (evento.key === 'Enter' && !evento.shiftKey && !evento.isComposing) {
      evento.preventDefault();
      this.preguntar();
    }
  }

  preguntar(evento?: Event): void {
    evento?.preventDefault();
    const pregunta = this.pregunta().trim();
    if (pregunta.length < 3 || this.preguntando() || this.encendido() !== true) return;
    const id = this.siguienteId++;
    this.preguntando.set(true);
    this.pregunta.set('');
    // La caja se vacía también en pantalla aunque no haya habido un ciclo de cambios desde el último texto.
    const caja = this.caja()?.nativeElement;
    if (caja) caja.value = '';
    this.turnos.update(t => [{ id, pregunta, respuesta: null, fallo: null }, ...t].slice(0, TURNOS_MAXIMOS));
    const cambiar = (cambio: Partial<TurnoAsistente>) => this.turnos.update(t => t.map(x => (x.id === id ? { ...x, ...cambio } : x)));
    this.servicio.preguntar({ pregunta, categoria: this.categoria() || null, vencimiento: this.vencimiento() || null }).subscribe({
      next: r => {
        cambiar({ respuesta: r });
        this.preguntando.set(false);
      },
      error: (error: unknown) => {
        cambiar({ fallo: esErrorApi(error) ? error.mensaje : 'No pudimos preguntarle a la IA. Vuelve a intentarlo.' });
        this.preguntando.set(false);
      },
    });
  }
}
