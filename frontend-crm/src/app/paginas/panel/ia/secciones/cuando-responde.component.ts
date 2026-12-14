import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { IA_POR_DEFECTO, LIMITES_IA, type AtencionAgenteIa, type HorariosIa, type SeguimientoIa } from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { ModoIaComponent, PieEdicionIaComponent } from '../comun/avisos-ia.component';
import { EditorSeccion } from '../comun/editores';
import { FranjasIaComponent, problemaFranja } from '../comun/franjas-ia.component';
import { IaApi } from '../ia-api';
import { IaEstado } from '../ia-estado.service';
import type { HorariosNegocioIa } from '../vistas-ia';

/**
 * «Cuándo responde la IA», una tarjeta de «Comportamiento»: lo que es solo del agente de la sección
 * `horarios` (con borrador): a qué horas responde, cuánto espera a que la persona termine de escribir y el seguimiento
 * cuando deja de responder. Antes era la pantalla «Horarios», que repetía el horario del negocio: el horario de la
 * negocio, sus festivos y cuándo atiende el equipo el chat viven solo en «Agenda › Lo que agenda la IA», y el agente lee
 * de allí cuándo atiende el equipo. El horario aparte de las personas (`atencionPersonas`) ya no se edita: se
 * conserva tal cual en el borrador (no se borra nada) y el agente ya no lo usa.
 */
@Component({
  selector: 'app-cuando-responde-ia',
  standalone: true,
  imports: [RouterLink, AyudaComponent, CargandoMarcaComponent, EstadoVacioComponent, ModoIaComponent, PieEdicionIaComponent, FranjasIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <section class="crm-tarjeta ia-tarjeta" aria-labelledby="ia-resp-titulo" data-prueba="cuando-responde">
      <div class="ia-tarjeta__cabeza">
        <div class="ia-tarjeta__titulos">
          <h2 id="ia-resp-titulo" class="ia-tarjeta__titulo">Cuándo responde la IA</h2>
        </div>
      </div>
      @if (editor.cargando()) {
        <app-cargando-marca texto="Cargando…" />
      } @else if (editor.errorCarga(); as e) {
        <app-estado-vacio icono="error" variante="error" titulo="No pudimos cargar cuándo responde" [descripcion]="e" textoAccion="Reintentar" (accion)="editor.cargar()" />
      } @else {
        <app-modo-ia modo="borrador" />

        <fieldset class="campo" [disabled]="!editor.puedeEditar()">
          <legend class="campo__etiqueta">
            A qué horas responde
            <app-ayuda tema="a qué horas responde la IA" texto="Fuera de estas horas la IA pasa la conversación a una asesora con una nota. Las urgencias se atienden siempre." />
          </legend>
          <div class="ia-segmentos">
            <label class="ia-segmento"><input type="radio" name="ia-resp-modo" [checked]="modo() === ''" (change)="atencion(null)" data-modo="defecto" /><span>Por defecto ({{ defecto()?.atencionAgente?.modo === 'franjas' ? 'por franjas' : 'las 24 horas' }})</span></label>
            <label class="ia-segmento"><input type="radio" name="ia-resp-modo" [checked]="modo() === '24x7'" (change)="atencion({ modo: '24x7' })" data-modo="24x7" /><span>Las 24 horas, todos los días</span></label>
            <label class="ia-segmento"><input type="radio" name="ia-resp-modo" [checked]="modo() === 'franjas'" (change)="porFranjas()" data-modo="franjas" /><span>Solo en ciertas franjas</span></label>
          </div>
        </fieldset>
        @if (franjas(); as lista) {
          <app-franjas-ia id="ia-resp-franjas" etiqueta="Franjas en que responde (hora del negocio)" [franjas]="lista" [soloLectura]="!editor.puedeEditar()" (cambio)="atencion({ modo: 'franjas', franjas: $event })" />
          @if (editor.errorDe('atencionAgente'); as m) { <p class="campo__error" role="alert">{{ m }}</p> }
        }

        <!-- Los tres números en columnas iguales (etiquetas, cajas y pistas a la misma altura); en angosto, uno debajo del otro. -->
        <div class="crm-form-rejilla" data-seguimiento>
          <div class="campo">
            <span class="campo__etiqueta ia-etiqueta">
              <label for="ia-resp-rafaga">Espera antes de responder</label>
              <app-ayuda tema="la espera antes de responder" texto="Si la persona manda varios mensajes seguidos, la IA espera estos segundos y responde a todos juntos." />
            </span>
            <div class="campo__caja">
              <input id="ia-resp-rafaga" class="campo__input" type="number" inputmode="numeric" [min]="limites.min" [max]="limites.max" step="1" [value]="rafagaTexto()"
                [placeholder]="'' + (defecto()?.rafagaEsperaS ?? 8)" [readOnly]="!editor.puedeEditar()" (input)="rafaga($event)" data-rafaga />
              <span class="campo__unidad">segundos</span>
            </div>
            <p class="campo__pista">De {{ limites.min }} a {{ limites.max }}.</p>
            @if (editor.errorDe('rafagaEsperaS'); as m) { <p class="campo__error" role="alert">{{ m }}</p> }
          </div>
          <div class="campo">
            <span class="campo__etiqueta ia-etiqueta">
              <label for="ia-resp-seg-espera">Si la persona no contesta, escribirle a los</label>
              <app-ayuda tema="el seguimiento" texto="Un solo mensaje por conversación, en el horario del equipo. Nunca después de una urgencia, una queja, un pago o un «no»." />
            </span>
            <div class="campo__caja">
              <input id="ia-resp-seg-espera" class="campo__input" type="number" inputmode="numeric" [min]="limitesSeguimiento.espera.min" [max]="limitesSeguimiento.espera.max" step="1"
                [placeholder]="'' + defectoSeguimiento.esperaMin" [value]="seguimiento()?.esperaMin ?? ''" [readOnly]="!editor.puedeEditar()" (input)="escribirSeguimiento('esperaMin', $event)" data-seg-espera />
              <span class="campo__unidad">minutos</span>
            </div>
            <p class="campo__pista">De {{ limitesSeguimiento.espera.min }} a {{ limitesSeguimiento.espera.max }}.</p>
            @if (editor.errorDe('seguimiento.esperaMin'); as m) { <p class="campo__error" role="alert">{{ m }}</p> }
          </div>
          <div class="campo">
            <label class="campo__etiqueta" for="ia-resp-seg-hasta">Ya no escribirle después de</label>
            <div class="campo__caja">
              <input id="ia-resp-seg-hasta" class="campo__input" type="number" inputmode="numeric" [min]="limitesSeguimiento.hasta.min" [max]="limitesSeguimiento.hasta.max" step="1"
                [placeholder]="'' + defectoSeguimiento.hastaHoras" [value]="seguimiento()?.hastaHoras ?? ''" [readOnly]="!editor.puedeEditar()" (input)="escribirSeguimiento('hastaHoras', $event)" data-seg-hasta />
              <span class="campo__unidad">horas</span>
            </div>
            <p class="campo__pista">Menos de 24: después de un día, WhatsApp no deja escribirle.</p>
            @if (editor.errorDe('seguimiento.hastaHoras'); as m) { <p class="campo__error" role="alert">{{ m }}</p> }
          </div>
        </div>

        <div class="campo">
          <label class="campo__etiqueta" for="ia-resp-seg-texto">Mensaje si la persona no contesta</label>
          <div class="campo__caja campo__caja--area">
            <textarea id="ia-resp-seg-texto" class="campo__input ia-area-corta" rows="2" [attr.maxlength]="limitesSeguimiento.texto.max" [placeholder]="defectoSeguimiento.texto"
              [value]="seguimiento()?.texto ?? ''" [readOnly]="!editor.puedeEditar()" (input)="escribirSeguimiento('texto', $event)" data-seg-texto></textarea>
          </div>
          <p class="campo__pista">Si hablaron de un servicio, la IA lo nombra. Vacío: usa el de siempre.</p>
          @if (editor.errorDe('seguimiento.texto'); as m) { <p class="campo__error" role="alert">{{ m }}</p> }
        </div>

        <p class="campo__pista" data-horario-negocio>
          El horario del negocio, los festivos y el horario del equipo se cambian en
          @if (permisos().agendaAdministrar) {
            <a class="ia-enlace" routerLink="/panel/agenda/ia" [queryParams]="{ ver: 'reglas' }" data-enlace-editar>Agenda › Lo que agenda la IA</a>.
          } @else {
            «Agenda › Lo que agenda la IA».
          }
        </p>

        <app-pie-edicion-ia
          [sucio]="editor.sucio()"
          [guardando]="editor.guardando()"
          [puedeEditar]="editor.puedeEditar() && !franjasMal()"
          [conflicto]="editor.conflicto()"
          [errores]="editor.mensajesError()"
          (guardar)="editor.guardar()"
          (deshacer)="editor.deshacer()"
        />
      }
    </section>
  `,
})
export class CuandoRespondeIaComponent {
  private api = inject(IaApi);
  readonly permisos = inject(IaEstado).permisos;

  readonly editor = new EditorSeccion(
    'horarios',
    (): HorariosIa => ({ rafagaEsperaS: null, atencionAgente: null, atencionPersonas: null, seguimiento: null }),
    {
      rafagaEsperaS: 'Espera antes de responder',
      atencionAgente: 'A qué horas responde la IA',
      'seguimiento.texto': 'Mensaje si la persona no contesta',
      'seguimiento.esperaMin': 'Si la persona no contesta, escribirle a los',
      'seguimiento.hastaHoras': 'Ya no escribirle después de',
    },
    'Cuándo responde la IA',
  );
  /** lo de siempre (los valores que tenía el agente en el código). */
  readonly defectoSeguimiento = IA_POR_DEFECTO.horarios.seguimiento;
  readonly limitesSeguimiento = { texto: LIMITES_IA.textoSeguimiento, espera: LIMITES_IA.seguimientoEsperaMin, hasta: LIMITES_IA.seguimientoHastaHoras };
  readonly limites = LIMITES_IA.rafagaEsperaS;
  readonly seguimiento = computed<SeguimientoIa | null>(() => this.editor.valor().seguimiento ?? null);

  /** El horario del negocio, solo para empezar las franjas desde él. */
  private readonly negocio = signal<HorariosNegocioIa | null>(null);

  readonly modo = computed(() => this.editor.valor().atencionAgente?.modo ?? '');
  readonly franjas = computed(() => {
    const a = this.editor.valor().atencionAgente;
    return a?.modo === 'franjas' ? a.franjas : null;
  });
  readonly franjasMal = computed(() => (this.franjas() ?? []).some(f => problemaFranja(f) !== null));
  readonly rafagaTexto = computed(() => this.editor.valor().rafagaEsperaS ?? '');

  constructor() {
    // Si no se puede leer, «Solo en ciertas franjas» empieza con una franja de lunes.
    this.api.horarios().subscribe({ next: h => this.negocio.set(h), error: () => undefined });
  }

  defecto(): HorariosIa | null {
    return this.editor.porDefecto<HorariosIa>();
  }

  rafaga(evento: Event): void {
    const t = (evento.target as HTMLInputElement).value.trim();
    this.editor.editar({ rafagaEsperaS: t === '' ? null : Number(t) });
  }

  atencion(valor: AtencionAgenteIa | null): void {
    this.editor.editar({ atencionAgente: valor });
  }

  /** un campo del seguimiento; todo vacío = el de siempre (`null`). */
  escribirSeguimiento(campo: keyof SeguimientoIa, evento: Event): void {
    const t = (evento.target as HTMLInputElement | HTMLTextAreaElement).value.trim();
    const valor = t === '' ? null : campo === 'texto' ? t : Number(t);
    const actual: SeguimientoIa = this.seguimiento() ?? { texto: null, esperaMin: null, hastaHoras: null };
    const nuevo: SeguimientoIa = { ...actual, [campo]: valor };
    this.editor.editar({ seguimiento: Object.values(nuevo).some(v => v !== null) ? nuevo : null });
  }

  /** «Solo en ciertas franjas» empieza con el horario del negocio. */
  porFranjas(): void {
    const laboral = (this.negocio()?.laboral ?? []).filter(d => d.activo).map(d => ({ dia: d.dia, desde: d.desde, hasta: d.hasta }));
    this.atencion({ modo: 'franjas', franjas: laboral.length ? laboral : [{ dia: 1, desde: '08:00', hasta: '18:00' }] });
  }
}
