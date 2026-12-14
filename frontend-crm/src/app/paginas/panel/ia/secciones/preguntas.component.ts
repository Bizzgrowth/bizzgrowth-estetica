import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  CATEGORIAS_TEMA_NEGOCIO,
  ESTADOS_PREGUNTA_SIN_RESPUESTA,
  type EstadoPreguntaSinRespuesta,
  type PreguntaSinRespuestaVista,
} from '@bizzgrowth-crm/contratos';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { fechaNegocio } from '../../../../core/shared/utilidades/formato';
import { ModoIaComponent, SoloLecturaIaComponent } from '../comun/avisos-ia.component';
import { CampoTextoIaComponent } from '../comun/campo-texto-ia.component';
import { MaestroDetalleIaComponent } from '../comun/maestro-detalle-ia.component';
import { IaApi } from '../ia-api';
import { IaEstado } from '../ia-estado.service';
import { claveDesde } from '../vistas-ia';
import { SELECTOR_CRM } from '../../../../core/shared/components/selector';

export const NOMBRE_ESTADO_PREGUNTA: Record<EstadoPreguntaSinRespuesta, string> = {
  pendiente: 'Pendientes',
  resuelta: 'Resueltas',
  descartada: 'Descartadas',
};

/** Los temas de la lista de conocimiento (`negocio_temas_agente.categoria`, 064), en llano. */
export const NOMBRE_CATEGORIA: Record<(typeof CATEGORIAS_TEMA_NEGOCIO)[number], string> = {
  datos_negocio: 'Datos del negocio',
  reglas_servicios: 'Reglas de los servicios',
  pregunta_frecuente: 'Pregunta frecuente',
  criterio_negocio: 'Criterio del negocio',
  contradiccion: 'Datos a aclarar',
};

const LIMITES = { tema: { min: 2, max: 200 }, valor: { min: 2, max: 4000 } } as const;

interface FormularioRespuesta {
  preguntaId: string;
  categoria: string;
  tema: string;
  valor: string;
}

/**
 * «Preguntas que el agente no supo responder». El agente registra la pregunta resumida y sin datos
 * personales; aquí se ven por frecuencia y, con «Crear dato de conocimiento a partir de esta pregunta», la respuesta va
 * al conocimiento (al instante: el agente la sabe desde la siguiente consulta) y la pregunta queda resuelta.
 */
@Component({
  selector: 'app-preguntas-ia',
  standalone: true,
  imports: [MaestroDetalleIaComponent, SELECTOR_CRM, CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, IconoComponent, CampoTextoIaComponent, ModoIaComponent, SoloLecturaIaComponent, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <app-cabecera-pagina
      titulo="Preguntas que la IA no supo responder"
      descripcion="Lo que preguntaron y no estaba en el conocimiento, resumido y sin datos personales. Las más repetidas van primero. Escribe la respuesta y la IA la usa desde su siguiente respuesta."
    />
    @if (cargando()) {
      <app-cargando-marca texto="Cargando las preguntas…" />
    } @else if (errorCarga(); as e) {
      <app-estado-vacio icono="error" variante="error" titulo="No pudimos cargar las preguntas" [descripcion]="e" textoAccion="Reintentar" (accion)="cargar()" />
    } @else {
      <div class="ia-pagina" data-prueba="preguntas">
        <app-modo-ia modo="consulta-inmediato" />
        @if (!puedeEditar()) {
          <app-solo-lectura-ia />
        }
        <app-maestro-detalle-ia [abierto]="!!formulario()" textoVacio="Pulsa «Responder esta pregunta» para escribir su respuesta. Aplica al instante." (cerrar)="cerrar()">
          <section class="crm-tarjeta ia-tarjeta ia-maestra" aria-label="Preguntas">
          <div class="ia-pestanas" role="group" aria-label="Estado">
            @for (est of estados; track est) {
              <button type="button" class="ia-pestana" [attr.aria-pressed]="filtro() === est" (click)="filtrar(est)" [attr.data-filtro-pregunta]="est">
                {{ nombreEstado[est] }} ({{ conteo()[est] }})
              </button>
            }
            <button type="button" class="ia-pestana" [attr.aria-pressed]="filtro() === ''" (click)="filtrar('')" data-filtro-pregunta="">Todas ({{ total() }})</button>
          </div>
            <div class="ia-maestra__desplazable">
            <ol class="ia-lista">
              @for (p of items(); track p.id) {
                <li class="ia-fila" [class.ia-fila--activa]="formulario()?.preguntaId === p.id" [class.ia-fila--apagada]="p.estado === 'descartada'" [attr.data-pregunta]="p.clave">
                  <div class="ia-fila__cuerpo">
                    <span class="ia-fila__titulo">
                      <span class="ia-chip ia-chip--acento" [attr.data-veces]="p.veces">{{ p.veces === 1 ? '1 vez' : p.veces + ' veces' }}</span>
                      {{ p.pregunta }}
                    </span>
                    <span class="ia-fila__resumen">{{ p.tema }} · Primera vez: {{ fecha(p.primeraEn) }} · Última: {{ fecha(p.ultimaEn) }}</span>
                    @if (p.estado !== 'pendiente') {
                      <span class="ia-fila__resumen" [attr.data-estado-pregunta]="p.estado">
                        <span class="ia-chip" [class.ia-chip--exito]="p.estado === 'resuelta'">{{ p.estado === 'resuelta' ? 'Resuelta' : 'Descartada' }}</span>
                        {{ p.resueltaPor ? 'por ' + p.resueltaPor : '' }}{{ p.resueltaEn ? ' el ' + fecha(p.resueltaEn) : '' }}
                        @if (p.estado === 'resuelta' && p.temaConocimientoId) {
                          · <a routerLink="../conocimiento-del-negocio" data-ver-conocimiento>Ver en «Conocimiento»</a>
                        }
                      </span>
                    }
                    @if (puedeEditar()) {
                      <span class="ia-acciones ia-acciones--izquierda">
                        @if (p.estado !== 'resuelta') {
                          <button type="button" class="ia-boton ia-boton--chico ia-boton--primario" data-crear-conocimiento (click)="abrir(p)">
                            <app-icono nombre="mas" [tamanoIcono]="14" /> Responder esta pregunta
                          </button>
                        }
                        @if (p.estado === 'pendiente') {
                          <button type="button" class="ia-boton ia-boton--chico" data-descartar (click)="cambiar(p, 'descartada')">Descartar</button>
                        } @else {
                          <button type="button" class="ia-boton ia-boton--chico" data-reabrir (click)="cambiar(p, 'pendiente')">Volver a pendiente</button>
                        }
                      </span>
                    }
                  </div>
                </li>
              } @empty {
                <li><p class="ia-suave" data-sin-preguntas>{{ filtro() === 'pendiente' ? 'No hay preguntas pendientes.' : 'No hay preguntas con este filtro.' }}</p></li>
              }
            </ol>
            </div>
          </section>

          <ng-template #detalleIa>
          @if (formulario(); as f) {
            <section class="crm-tarjeta ia-tarjeta ia-editor" aria-labelledby="ia-preg-editor" data-editor-respuesta>
              <div class="ia-editor__cabeza">
                <h2 id="ia-preg-editor" class="ia-tarjeta__titulo">Nuevo dato de conocimiento</h2>
                <button type="button" class="ia-icono-boton" aria-label="Cerrar" data-cerrar-detalle (click)="cerrar()"><app-icono nombre="cerrar" [tamanoIcono]="16" /></button>
              </div>
              <p class="ia-suave">Pregunta: «{{ preguntaDe(f.preguntaId)?.pregunta }}»</p>
              <div class="campo">
                <label class="campo__etiqueta" for="ia-preg-cat">Tema de la lista</label>
                <div class="campo__caja">
                  <app-selector [valor]="f.categoria" id="ia-preg-cat" class="campo__input" (cambio)="campo({ categoria: $event })" data-categoria>
                    @for (c of categorias; track c) {
                      <app-opcion [value]="c">{{ nombreCategoria[c] }}</app-opcion>
                    }
                  </app-selector>
                </div>
              </div>
              <app-campo-texto-ia id="ia-preg-tema" etiqueta="Título" [multilinea]="false" [valor]="f.tema" [min]="limites.tema.min" [max]="limites.tema.max" (cambio)="campo({ tema: $event })" />
              <app-campo-texto-ia
                id="ia-preg-valor"
                etiqueta="Respuesta"
                ayuda="Lo que la IA puede decir, en palabras claras. Queda vigente desde su siguiente respuesta."
                [valor]="f.valor"
                [min]="limites.valor.min"
                [max]="limites.valor.max"
                [filas]="5"
                (cambio)="campo({ valor: $event })"
              />
              @if (errores().length) {
                <div class="ia-banda ia-banda--error" role="alert" data-errores-respuesta>
                  <app-icono nombre="error" [tamanoIcono]="16" />
                  <div class="ia-banda__cuerpo">
                    <p><strong>No se guardó: revisa estos campos.</strong></p>
                    <ul class="ia-detalles">
                      @for (e of errores(); track $index) {
                        <li>{{ e }}</li>
                      }
                    </ul>
                  </div>
                </div>
              }
              <div class="ia-acciones">
                <button type="button" class="ia-boton" (click)="cerrar()">Cancelar</button>
                <button type="button" class="ia-boton ia-boton--primario" data-guardar-respuesta [disabled]="guardando()" (click)="guardar()">
                  {{ guardando() ? 'Guardando…' : 'Crear el dato y resolver la pregunta' }}
                </button>
              </div>
            </section>
          }
          </ng-template>
        </app-maestro-detalle-ia>
      </div>
    }
  `,
})
export class PreguntasIaComponent {
  private api = inject(IaApi);
  private estadoIa = inject(IaEstado);
  private notificador = inject(NotificadorService);

  readonly estados = ESTADOS_PREGUNTA_SIN_RESPUESTA;
  readonly nombreEstado = NOMBRE_ESTADO_PREGUNTA;
  readonly categorias = CATEGORIAS_TEMA_NEGOCIO;
  readonly nombreCategoria = NOMBRE_CATEGORIA;
  readonly limites = LIMITES;
  readonly fecha = fechaNegocio;

  readonly filtro = signal<EstadoPreguntaSinRespuesta | ''>('pendiente');
  readonly items = signal<PreguntaSinRespuestaVista[]>([]);
  readonly conteo = signal<Record<EstadoPreguntaSinRespuesta, number>>({ pendiente: 0, resuelta: 0, descartada: 0 });
  readonly cargando = signal(true);
  readonly errorCarga = signal<string | null>(null);
  readonly formulario = signal<FormularioRespuesta | null>(null);
  readonly guardando = signal(false);
  readonly errores = signal<string[]>([]);

  readonly puedeEditar = computed(() => this.estadoIa.permisos().gestionar);
  readonly total = computed(() => this.conteo().pendiente + this.conteo().resuelta + this.conteo().descartada);

  constructor() {
    this.cargar();
  }

  cargar(): void {
    this.api.preguntasSinRespuesta(this.filtro()).subscribe({
      next: r => {
        this.items.set(r.items);
        this.conteo.set(r.conteo);
        this.cargando.set(false);
        this.errorCarga.set(null);
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.errorCarga.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar las preguntas.');
      },
    });
  }

  filtrar(estado: EstadoPreguntaSinRespuesta | ''): void {
    this.filtro.set(estado);
    this.cargar();
  }

  preguntaDe(id: string): PreguntaSinRespuestaVista | undefined {
    return this.items().find(p => p.id === id);
  }

  /** Abre el formulario con el tema y la pregunta ya puestos: solo falta la respuesta. */
  abrir(p: PreguntaSinRespuestaVista): void {
    if (!this.puedeEditar()) return;
    this.formulario.set({ preguntaId: p.id, categoria: 'pregunta_frecuente', tema: p.pregunta.slice(0, LIMITES.tema.max), valor: '' });
    this.errores.set([]);
  }

  cerrar(): void {
    this.formulario.set(null);
    this.errores.set([]);
  }

  campo(parte: Partial<FormularioRespuesta>): void {
    this.formulario.update(f => (f ? { ...f, ...parte } : f));
    this.errores.set([]);
  }

  /** Crea el dato de conocimiento (vigente, al instante) y, con su id, resuelve la pregunta. */
  guardar(): void {
    const f = this.formulario();
    if (!f || this.guardando() || !this.puedeEditar()) return;
    const tema = f.tema.trim();
    const valor = f.valor.trim();
    const errores: string[] = [];
    if (tema.length < LIMITES.tema.min || tema.length > LIMITES.tema.max) errores.push(`Título: entre ${LIMITES.tema.min} y ${LIMITES.tema.max} caracteres.`);
    if (valor.length < LIMITES.valor.min || valor.length > LIMITES.valor.max) errores.push(`Respuesta: entre ${LIMITES.valor.min} y ${LIMITES.valor.max} caracteres.`);
    if (errores.length) {
      this.errores.set(errores);
      return;
    }
    const origen = this.preguntaDe(f.preguntaId);
    this.guardando.set(true);
    this.api
      .crearTema({
        clave: claveDesde(`${f.categoria}-${origen?.clave ?? tema}`),
        categoria: f.categoria,
        tema,
        valor,
        estado: 'vigente',
        fuente: '«Preguntas sin respuesta»',
      })
      .subscribe({
        next: creado => {
          this.api.cambiarPregunta(f.preguntaId, { estado: 'resuelta', temaConocimientoId: creado.id }).subscribe({
            next: () => {
              this.guardando.set(false);
              this.formulario.set(null);
              this.notificador.exito('Pregunta resuelta. La IA usa la respuesta desde su siguiente mensaje.');
              this.cargar();
            },
            error: () => {
              this.guardando.set(false);
              this.formulario.set(null);
              // El dato ya quedó en el conocimiento (el agente ya lo sabe); solo falta marcar la pregunta.
              this.notificador.aviso('La respuesta quedó en «Conocimiento», pero no pudimos marcar la pregunta como resuelta. Vuelve a intentarlo.');
              this.cargar();
            },
          });
        },
        error: (e: unknown) => {
          this.guardando.set(false);
          this.errores.set(esErrorApi(e) ? [e.mensaje, ...e.detalles.map(d => d.mensaje)] : ['No pudimos guardar la respuesta. Revisa tu conexión y vuelve a intentarlo.']);
        },
      });
  }

  cambiar(p: PreguntaSinRespuestaVista, estado: EstadoPreguntaSinRespuesta): void {
    if (!this.puedeEditar()) return;
    this.api.cambiarPregunta(p.id, { estado }).subscribe({
      next: () => {
        this.notificador.exito(estado === 'descartada' ? 'Pregunta descartada.' : 'La pregunta vuelve a pendiente.');
        if (this.formulario()?.preguntaId === p.id) this.cerrar();
        this.cargar();
      },
      error: (e: unknown) => this.notificador.error(e, 'No pudimos cambiar la pregunta. Vuelve a intentarlo en un momento.'),
    });
  }
}
