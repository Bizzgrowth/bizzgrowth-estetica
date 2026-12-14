import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { TrazaTurno } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { horaNegocio } from '../../../../core/shared/utilidades/formato';

const NOMBRE_ETAPA: Record<TrazaTurno['etapas'][number]['nombre'], string> = {
  contexto_crm: 'Leer el CRM',
  guardas: 'Revisar seguridad',
  conocimiento: 'Buscar en el conocimiento',
  modelo: 'Pensar la respuesta',
  herramientas: 'Usar herramientas',
  revisor: 'Revisión antes de enviar',
  envio: 'Enviar',
  otra: 'Otras tareas',
};

const NOMBRE_DECISION: Record<TrazaTurno['decision']['tipo'], string> = {
  respondio: 'Respondió',
  aparto_cupo: 'Apartó un cupo',
  paso_a_persona: 'Pasó la conversación a una asesora',
  nota_al_equipo: 'Dejó una nota al equipo',
  silencio: 'No respondió',
  pausado: 'Estaba pausado',
};

const NOMBRE_VEREDICTO: Record<NonNullable<TrazaTurno['revisor']>['veredicto'], string> = {
  aprobado: 'Aprobó la respuesta',
  corregido: 'Corrigió la respuesta',
  bloqueado: 'Bloqueó la respuesta',
};

/** Nombres llanos de las herramientas que se conocen; las demás se muestran tal cual. */
const NOMBRE_HERRAMIENTA: Record<string, string> = {
  buscar_catalogo: 'Buscó en el catálogo',
  indice_catalogo: 'Miró la lista de servicios',
  buscar_conocimiento: 'Consultó el conocimiento del negocio',
  consultar_servicio: 'Leyó un protocolo',
  consultar_reglas: 'Consultó las reglas',
  ver_disponibilidad: 'Buscó cupos en la agenda',
  apartar_cupo: 'Apartó un cupo',
  pasar_a_persona: 'Pasó a una asesora',
  anotar_para_equipo: 'Dejó una nota al equipo',
  etiquetar: 'Puso una etiqueta',
  registrar_solicitud_datos: 'Registró una solicitud de datos',
  escribir_ficha: 'Guardó datos en la ficha',
};

export function nombreHerramienta(nombre: string): string {
  return NOMBRE_HERRAMIENTA[nombre] ?? nombre.replace(/_/g, ' ');
}

export function segundos(ms: number): string {
  return `${(ms / 1000).toLocaleString('es-CO', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;
}

/**
 * Un turno del agente, contado para alguien que no es técnico (pedido del
 * responsable, «Qué hizo la IA»): qué recibió, qué consultó, qué decidió y
 * por qué, si pasó a una persona y cuánto tardó en cada etapa. Todo viene
 * seudonimizado del agente (`[NOMBRE]`, `[TELEFONO]`…).
 *
 * El tiempo por etapa es una sola serie de magnitudes: barras horizontales de
 * un solo color, con la cifra escrita al lado (la lista es también su tabla).
 */
@Component({
  selector: 'app-traza-ia',
  standalone: true,
  imports: [IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './transparencia-ia.scss',
  template: `
    @let t = traza();
    <article class="traza" [class.traza--persona]="t.decision.tipo === 'paso_a_persona'" [attr.data-traza]="t.turnoId">
      <header class="traza__cabeza">
        <span class="traza__hora">{{ hora(t.inicio) }}</span>
        <span class="ia-chip">{{ segundos(t.duracionMs) }}</span>
        <span class="ia-chip" [class.ia-chip--aviso]="t.configuracion.estado === 'borrador'">
          {{ t.configuracion.estado === 'borrador' ? 'Con el borrador' : 'Versión ' + t.configuracion.version }}
        </span>
        @if (t.prueba) { <span class="ia-chip ia-chip--acento">Prueba</span> }
        @if (t.error) { <span class="ia-chip ia-chip--error">Con error</span> }
      </header>

      <section class="traza__bloque">
        <h4 class="traza__titulo">Qué recibió</h4>
        <p class="traza__mensaje traza__mensaje--cliente">{{ t.recibido.texto || '(sin texto)' }}</p>
        @if (t.recibido.adjuntos.length || t.recibido.rafaga > 1) {
          <p class="ia-suave">
            @if (t.recibido.adjuntos.length) { Con {{ adjuntos(t.recibido.adjuntos) }}. }
            @if (t.recibido.rafaga > 1) { Juntó {{ t.recibido.rafaga }} mensajes seguidos en uno. }
          </p>
        }
      </section>

      @if (t.herramientas.length || t.conocimiento.length || t.servicio) {
        <section class="traza__bloque">
          <h4 class="traza__titulo">Qué consultó y qué hizo</h4>
          <ul class="traza__pasos">
            @if (t.servicio) {
              <li data-servicio-aplicado><app-icono nombre="servicios" [tamanoIcono]="14" /> Aplicó el protocolo «{{ t.servicio }}».</li>
            }
            @for (h of t.herramientas; track $index) {
              <li [attr.data-herramienta]="h.nombre">
                <app-icono [nombre]="h.ok ? 'exito' : 'error'" [tamanoIcono]="14" />
                <span>
                  <strong>{{ nombreHerramienta(h.nombre) }}</strong>
                  @if (argumentos(h.argumentos); as a) { <span class="ia-suave"> ({{ a }})</span> }
                  @if (h.simulado) { <span class="ia-chip ia-chip--aviso" data-simulado>Simulado: en la prueba no se hace de verdad</span> }
                  @if (!h.ok) { <span class="ia-chip ia-chip--error">Falló</span> }
                  <br /><span class="ia-suave">{{ h.resultado }}</span>
                </span>
              </li>
            }
            @if (t.conocimiento.length) {
              <li><app-icono nombre="documento" [tamanoIcono]="14" /> Usó del conocimiento: {{ conocimiento(t) }}.</li>
            }
          </ul>
        </section>
      }

      @if (t.ficha; as f) {
        <section class="traza__bloque" data-ficha-turno>
          <h4 class="traza__titulo">Datos del cliente</h4>
          @if (f.escritos.length) { <p>Guardó: {{ campos(f.escritos) }}.</p> }
          @if (f.faltan.length) { <p class="ia-suave">Aún le faltan: {{ campos(f.faltan) }}.</p> }
        </section>
      }

      <section class="traza__bloque">
        <h4 class="traza__titulo">Qué decidió y por qué</h4>
        <p class="traza__decision" [attr.data-decision]="t.decision.tipo">
          <strong>{{ decision(t) }}.</strong> {{ t.decision.motivo }}
        </p>
        @if (t.revisor; as r) {
          <p class="ia-suave" data-revisor>Revisión: {{ veredicto(r.veredicto) }}{{ r.observaciones ? ' — ' + r.observaciones : '' }}</p>
        }
        @if (t.error) { <p class="campo__error">{{ t.error }}</p> }
      </section>

      @if (t.respuesta) {
        <section class="traza__bloque">
          <h4 class="traza__titulo">Qué respondió</h4>
          <p class="traza__mensaje traza__mensaje--agente">{{ t.respuesta }}</p>
        </section>
      }

      @if (t.etapas.length) {
        <section class="traza__bloque">
          <h4 class="traza__titulo">Cuánto tardó en cada etapa</h4>
          <ul class="traza__etapas" aria-label="Tiempo por etapa">
            @for (e of t.etapas; track $index) {
              <li class="traza__etapa" [attr.title]="nombreEtapa(e.nombre) + ': ' + e.ms + ' ms'">
                <span class="traza__etapa-nombre">{{ nombreEtapa(e.nombre) }}</span>
                <span class="traza__barra" aria-hidden="true"><span [style.width.%]="ancho(e.ms)"></span></span>
                <span class="traza__etapa-valor">{{ segundos(e.ms) }}</span>
              </li>
            }
          </ul>
          @if (t.modelo; as m) {
            <p class="ia-suave">Modelo: {{ m.proveedor }}, {{ m.llamadas }} {{ m.llamadas === 1 ? 'consulta' : 'consultas' }}.</p>
          }
        </section>
      }
    </article>
  `,
})
export class TrazaIaComponent {
  readonly traza = input.required<TrazaTurno>();
  /** Nombres legibles de los campos de la ficha (`edad` → «Edad»). */
  readonly nombresCampos = input<Record<string, string>>({});

  readonly segundos = segundos;
  readonly nombreHerramienta = nombreHerramienta;
  readonly hora = horaNegocio;
  private readonly maximo = computed(() => Math.max(1, ...this.traza().etapas.map(e => e.ms)));

  ancho(ms: number): number {
    return Math.max(2, Math.round((ms / this.maximo()) * 100));
  }

  nombreEtapa(nombre: TrazaTurno['etapas'][number]['nombre']): string {
    return NOMBRE_ETAPA[nombre] ?? nombre;
  }

  decision(t: TrazaTurno): string {
    return NOMBRE_DECISION[t.decision.tipo] ?? t.decision.tipo;
  }

  veredicto(v: NonNullable<TrazaTurno['revisor']>['veredicto']): string {
    return NOMBRE_VEREDICTO[v] ?? v;
  }

  adjuntos(lista: string[]): string {
    return lista.map(a => (a === 'audio' ? 'una nota de voz' : a === 'imagen' ? 'una imagen' : a === 'documento' ? 'un documento' : a)).join(', ');
  }

  argumentos(args: Record<string, unknown>): string {
    return Object.values(args)
      .filter(v => typeof v === 'string' || typeof v === 'number')
      .map(String)
      .join(', ');
  }

  conocimiento(t: TrazaTurno): string {
    return t.conocimiento.map(c => `${c.clave}${c.estado === 'por_confirmar' ? ' (por confirmar, no lo afirmó)' : ''}`).join(', ');
  }

  campos(lista: string[]): string {
    return lista.map(c => this.nombresCampos()[c] ?? c).join(', ');
  }
}
