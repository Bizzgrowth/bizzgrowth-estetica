import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import {
  RECETAS_AUTOMATIZACION,
  armarReceta,
  etapaSugerida,
  type DisparadorVista,
  type MensajeAutomaticoSugerido,
  type OpcionesDisparadoresVista,
  type PipelineVista,
  type RecetaAutomatizacion,
} from '@bizzgrowth-crm/contratos';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { abrirEditorRegla } from '../editor-regla/editor-regla.component';
import { AccionesEtiquetaService } from './acciones-etiqueta.service';
import { DisparadoresService } from './disparadores.service';

/**
 * Recetas listas para las automatizaciones que más pide el negocio (seguimiento, recordatorios, reactivación, pago,
 * aviso al equipo). «Usar» abre el editor de reglas ya lleno, con la etapa que más se parece por nombre: el negocio lee
 * la frase, la cambia si quiere y guarda. La receta por etiqueta se guarda aquí mismo, eligiendo la etapa.
 */
@Component({
  selector: 'app-recetas-automatizacion',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule],
  template: `
    <section class="crm-tarjeta eq-seccion" aria-labelledby="rc-titulo" data-prueba="recetas">
      <header class="eq-seccion__cabecera">
        <div class="eq-seccion__texto">
          <h2 class="eq-seccion__titulo" id="rc-titulo">Recetas listas</h2>
          <p class="eq-seccion__ayuda">Lo más común en un negocio. «Usar» la abre lista para revisar: ves la regla en una frase, la cambias si quieres y la guardas.</p>
        </div>
      </header>
      <ul class="rc-lista">
        @for (r of recetas; track r.id) {
          <li class="rc-fila" data-prueba="receta" [attr.data-receta]="r.id">
            <div class="rc-fila__texto">
              <span class="rc-fila__titulo">{{ r.titulo }}</span>
              <span class="rc-fila__descripcion">{{ r.descripcion }}</span>
              @if (r.aclaracion) {
                <span class="rc-fila__aclaracion">{{ r.aclaracion }}</span>
              }
              @if (r.whatsapp) {
                <!-- Apagado por defecto: el WhatsApp al cliente se agrega a propósito. En el editor se elige (o se crea con el texto sugerido) el mensaje automático. -->
                <label class="rc-fila__whatsapp">
                  <input type="checkbox" data-prueba="receta-whatsapp" [checked]="conWhatsapp().has(r.id)" (change)="marcarWhatsapp(r.id, $event)" />
                  Que además le llegue un WhatsApp
                </label>
              }
            </div>
            <button matButton="outlined" type="button" class="rc-fila__usar" data-prueba="usar" (click)="usar(r)">Usar</button>
            @if (abierta() === r.id) {
              <form class="rc-etiqueta" data-prueba="form-receta-etiqueta" (submit)="guardarEtiqueta(r, $event)">
                <div class="campo">
                  <label class="campo__etiqueta" [for]="'rc-etapa-' + r.id">{{ r.etapas[0]?.pregunta }}</label>
                  <div class="campo__caja">
                    <app-selector [valor]="etapaElegida()" [id]="'rc-etapa-' + r.id" class="campo__control campo__control--select" (cambio)="etapaElegida.set($event)">
                      <app-opcion value="">Elige la etapa</app-opcion>
                      @for (e of etapas(); track e.id) {
                        <app-opcion [value]="e.id">{{ e.texto }}</app-opcion>
                      }
                    </app-selector>
                  </div>
                </div>
                <p class="rc-etiqueta__frase" role="status">
                  Cuando el equipo pone la etiqueta «abono-pagado» en Chatwoot, pasa a «{{ nombreEtapa(etapaElegida()) ?? '…' }}».
                </p>
                <div class="rc-etiqueta__botones">
                  <button matButton type="button" (click)="abierta.set(null)">Cancelar</button>
                  <button matButton="filled" type="submit" [disabled]="guardando() || !etapaElegida()">Guardar</button>
                </div>
              </form>
            }
          </li>
        }
      </ul>
    </section>
  `,
  styles: `
    .rc-lista {
      display: flex;
      flex-direction: column;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .rc-fila {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: var(--crm-e2) var(--crm-e4);
      padding: var(--crm-e3) 0;
      border-top: 1px solid var(--crm-borde-suave);
    }
    .rc-fila:first-child {
      border-top: 0;
    }
    .rc-fila__texto {
      display: flex;
      flex: 1 1 18rem;
      flex-direction: column;
      gap: var(--crm-e1);
      min-width: 0;
    }
    .rc-fila__titulo {
      font-weight: 700;
      color: var(--crm-texto-titulo);
    }
    .rc-fila__descripcion {
      font-size: 0.875rem;
      color: var(--crm-texto);
    }
    .rc-fila__aclaracion {
      font-size: 0.8125rem;
      color: var(--crm-texto-suave);
    }
    .rc-fila__usar {
      flex: none;
    }
    .rc-fila__whatsapp {
      display: inline-flex;
      align-items: center;
      gap: var(--crm-e2);
      font-size: 0.875rem;
      font-weight: 600;
      color: var(--crm-texto-titulo);
    }
    .rc-etiqueta {
      display: flex;
      flex: 1 1 100%;
      flex-direction: column;
      gap: var(--crm-e2);
      padding: var(--crm-e3);
      border-radius: var(--crm-radio-s);
      background-color: var(--crm-superficie-tenue);
    }
    .rc-etiqueta__frase {
      margin: 0;
      font-size: 0.9375rem;
      color: var(--crm-texto-titulo);
    }
    .rc-etiqueta__botones {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: var(--crm-e2);
    }
  `,
  // Las secciones y los campos son los de la configuración del pipeline (sin copiarlos).
  styleUrl: './configuracion.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RecetasAutomatizacionComponent {
  private dialogo = inject(MatDialog);
  private etiquetas = inject(AccionesEtiquetaService);
  private disparadores = inject(DisparadoresService);
  private notificador = inject(NotificadorService);

  readonly pipelines = input<PipelineVista[]>([]);
  /** Se guardó una regla con una receta (para recargar la lista de reglas). */
  readonly guardada = output<DisparadorVista | null>();

  readonly recetas = RECETAS_AUTOMATIZACION;
  readonly abierta = signal<string | null>(null);
  /** Las recetas de recordatorio en las que se marcó «Que además le llegue un WhatsApp». */
  readonly conWhatsapp = signal<ReadonlySet<string>>(new Set());
  readonly etapaElegida = signal('');
  readonly guardando = signal(false);

  readonly etapas = computed(() => {
    const activos = this.pipelines().filter(p => p.activo);
    return activos.flatMap(p => p.etapas.map(e => ({ id: e.id, nombre: e.nombre, texto: activos.length > 1 ? `${p.nombre} · ${e.nombre}` : e.nombre })));
  });

  nombreEtapa(id: string): string | null {
    return this.etapas().find(e => e.id === id)?.nombre ?? null;
  }

  /** Las etapas que más se parecen a lo que pide la receta. */
  private sugeridas(r: RecetaAutomatizacion): Record<string, string | null> {
    return Object.fromEntries(r.etapas.map(h => [h.clave, etapaSugerida(h, this.etapas())]));
  }

  marcarWhatsapp(id: string, evento: Event): void {
    const si = (evento.target as HTMLInputElement).checked;
    this.conWhatsapp.update(actual => {
      const nuevo = new Set(actual);
      if (si) nuevo.add(id);
      else nuevo.delete(id);
      return nuevo;
    });
  }

  usar(r: RecetaAutomatizacion): void {
    const whatsapp = r.whatsapp && this.conWhatsapp().has(r.id) ? r.whatsapp : null;
    const armada = armarReceta(r, this.sugeridas(r), whatsapp ? { campanaId: '' } : null);
    if (!armada) return;
    if (armada.tipo === 'etiqueta') {
      this.etapaElegida.set(armada.entrada.etapaId);
      this.abierta.set(r.id);
      return;
    }
    this.disparadores.opciones().subscribe({
      next: opciones => this.abrir(armada.entrada, opciones, whatsapp),
      error: () => this.abrir(armada.entrada, { lineas: [], equipos: [], aviso: null }, whatsapp),
    });
  }

  private abrir(
    borrador: Parameters<typeof abrirEditorRegla>[1]['borrador'],
    opciones: OpcionesDisparadoresVista,
    whatsappSugerido: MensajeAutomaticoSugerido | null,
  ): void {
    abrirEditorRegla(this.dialogo, {
      pipelines: this.pipelines(),
      lineas: opciones.lineas,
      equipos: opciones.equipos,
      personas: opciones.personas,
      equiposCrm: opciones.equiposCrm,
      regla: null,
      borrador,
      whatsappSugerido,
    }).subscribe(guardada => {
      if (guardada) this.guardada.emit(guardada);
    });
  }

  guardarEtiqueta(r: RecetaAutomatizacion, evento: Event): void {
    evento.preventDefault();
    const armada = armarReceta(r, { destino: this.etapaElegida() });
    if (!armada || armada.tipo !== 'etiqueta' || !armada.entrada.etapaId) return;
    this.guardando.set(true);
    this.etiquetas.crearRegla(armada.entrada).subscribe({
      next: () => {
        this.guardando.set(false);
        this.abierta.set(null);
        this.notificador.exito(`Listo: quien reciba la etiqueta «abono-pagado» pasa a «${this.nombreEtapa(armada.entrada.etapaId)}».`);
        this.guardada.emit(null);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error, 'No pudimos guardar la receta.');
      },
    });
  }
}
