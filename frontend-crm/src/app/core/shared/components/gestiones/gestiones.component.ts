import { Component, Input, OnInit, computed, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  NOTA_INTERACCION_MAX,
  RESULTADOS_INTERACCION,
  TIPOS_INTERACCION,
  type CitaVista,
  type InteraccionVista,
  type ResultadoInteraccion,
  type TipoInteraccion,
} from '@bizzgrowth-crm/contratos';
import { InteraccionesService, type SujetoGestion } from '../../services/interacciones.service';
import { NotificadorService } from '../../services/notificador.service';
import { SesionService } from '../../services/sesion.service';
import { ETIQUETA_TIPO_CITA, fechaHoraNegocio, hoyNegocio, sumarDias } from '../../utilidades/formato';
import { BadgeEstadoComponent, type TonoBadge } from '../badge-estado/badge-estado.component';
import { EstadoVacioComponent } from '../estado-vacio/estado-vacio.component';
import { IconoComponent } from '../icono/icono.component';
import { SELECTOR_CRM } from '../selector';

const TONO_RESULTADO: Record<ResultadoInteraccion, TonoBadge> = {
  contesto: 'info',
  no_contesto: 'aviso',
  volver_a_llamar: 'aviso',
  agendo: 'exito',
  no_interesa: 'neutro',
};

/**
 * Gestiones manuales del contact center en la ficha de una persona.
 *
 * Reemplaza el Docs «seguimiento» de: cada llamada saliente o entrante
 * con su resultado (contestó, no contestó, volver a llamar, agendó, no le
 * interesa) y una nota corta. Quién y cuándo los pone el servidor. Las
 * gestiones no se editan ni se borran. Con «volver a llamar» se elige el día y
 * queda la tarea de llamar (avisa con `registrada` para que la ficha la vea).
 * Arriba del historial, la cuenta de llamadas por resultado.
 *
 * Si la llamada es sobre una cita, se puede ligar a ella: la cita muestra sus
 * llamadas sin respuesta. Eso no libera el cupo (ajuste).
 */
@Component({
  selector: 'app-gestiones',
  standalone: true,
  imports: [SELECTOR_CRM,
    FormsModule,
    MatButtonModule,
    MatFormFieldModule,
    MatInputModule,
    TranslateModule,
    BadgeEstadoComponent,
    EstadoVacioComponent,
    IconoComponent,
  ],
  templateUrl: './gestiones.component.html',
  styleUrl: './gestiones.component.scss',
})
export class GestionesComponent implements OnInit {
  private interacciones = inject(InteraccionesService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private traductor = inject(TranslateService);

  /** `clientes` o `leads`: la ruta del backend dice de quién es la gestión. */
  @Input({ required: true }) sujeto!: SujetoGestion;
  @Input({ required: true }) personaId!: string;
  /** Citas a las que se puede ligar la llamada; vacío = sin selector. */
  @Input() citas: CitaVista[] = [];

  readonly tipos = TIPOS_INTERACCION;
  readonly resultados = RESULTADOS_INTERACCION;
  readonly notaMaxima = NOTA_INTERACCION_MAX;

  readonly items = signal<InteraccionVista[]>([]);
  readonly cargando = signal(true);
  readonly fallo = signal(false);
  readonly guardando = signal(false);

  readonly tipo = signal<TipoInteraccion | null>(null);
  readonly resultado = signal<ResultadoInteraccion | null>(null);
  nota = '';
  /** Cita elegida, o '' para ninguna. */
  citaId = '';
  /** Con «volver a llamar»: el día de la tarea de llamar (por defecto, mañana). */
  volverEl = '';
  readonly hoy = hoyNegocio();

  /** La llamada quedó registrada (y, si era «volver a llamar», su tarea). */
  readonly registrada = output<InteraccionVista>();

  /** «5 llamadas · 2 contestó · 3 no contestó»: cuántas hay de cada resultado, en el orden de los botones. */
  readonly conteo = computed(() => {
    const lista = this.items();
    if (lista.length === 0) return '';
    const partes = this.resultados
      .map(r => ({ r, n: lista.filter(g => g.resultado === r).length }))
      .filter(x => x.n > 0)
      .map(x => `${x.n} ${this.etiquetaResultado(x.r).toLowerCase()}`);
    return [lista.length === 1 ? '1 llamada' : `${lista.length} llamadas`, ...partes].join(' · ');
  });

  /** Las llamadas son parte de la ficha: van con el permiso del módulo de la persona (Leads o Clientes). */
  get puedeLeer(): boolean {
    return this.sesion.puede(this.sujeto === 'leads' ? 'lead:leer' : 'cliente:leer');
  }
  get puedeRegistrar(): boolean {
    return this.puedeLeer;
  }

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    if (!this.puedeLeer) {
      this.cargando.set(false);
      return;
    }
    this.cargando.set(true);
    this.fallo.set(false);
    this.interacciones.listar(this.sujeto, this.personaId).subscribe({
      next: lista => {
        this.items.set(lista.items);
        this.cargando.set(false);
      },
      error: () => {
        this.cargando.set(false);
        this.fallo.set(true);
      },
    });
  }

  /** Sin tipo y resultado no hay gestión que guardar; la nota es opcional. «Volver a llamar» pide el día. */
  listo(): boolean {
    const dia = this.resultado() !== 'volver_a_llamar' || (!!this.volverEl && this.volverEl >= this.hoy);
    return this.tipo() !== null && this.resultado() !== null && dia && this.nota.trim().length <= this.notaMaxima && !this.guardando();
  }

  elegirResultado(opcion: ResultadoInteraccion): void {
    this.resultado.set(opcion);
    if (opcion === 'volver_a_llamar' && !this.volverEl) this.volverEl = sumarDias(this.hoy, 1);
  }

  registrar(): void {
    const tipo = this.tipo();
    const resultado = this.resultado();
    if (!tipo || !resultado || !this.listo()) return;
    this.guardando.set(true);
    const nota = this.nota.trim();
    this.interacciones
      .registrar(this.sujeto, this.personaId, {
        tipo,
        resultado,
        nota: nota ? nota : null,
        citaId: this.citaId ? this.citaId : null,
        ...(resultado === 'volver_a_llamar' ? { volverEl: this.volverEl } : {}),
      })
      .subscribe({
        next: creada => {
          this.items.set([creada, ...this.items()]);
          this.tipo.set(null);
          this.resultado.set(null);
          this.nota = '';
          this.citaId = '';
          const conTarea = resultado === 'volver_a_llamar';
          this.volverEl = '';
          this.guardando.set(false);
          this.notificador.exito(this.txt(conTarea ? 'GESTIONES.REGISTRADA_CON_TAREA' : 'GESTIONES.REGISTRADA'));
          this.registrada.emit(creada);
        },
        error: (error: unknown) => {
          this.guardando.set(false);
          this.notificador.error(error);
        },
      });
  }

  etiquetaTipo(tipo: TipoInteraccion): string {
    return this.txt(`GESTIONES.TIPO.${tipo.toUpperCase()}`);
  }

  etiquetaResultado(resultado: ResultadoInteraccion): string {
    return this.txt(`GESTIONES.RESULTADO.${resultado.toUpperCase()}`);
  }

  tono(resultado: ResultadoInteraccion): TonoBadge {
    return TONO_RESULTADO[resultado];
  }

  cuando(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  etiquetaCita(cita: CitaVista): string {
    return `${ETIQUETA_TIPO_CITA[cita.tipo] ?? cita.tipo} · ${fechaHoraNegocio(cita.inicio)}`;
  }

  /** La cita ligada, si está entre las que conoce la ficha. */
  citaDe(gestion: InteraccionVista): CitaVista | undefined {
    return gestion.citaId ? this.citas.find(cita => cita.id === gestion.citaId) : undefined;
  }

  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
