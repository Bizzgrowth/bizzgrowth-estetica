import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import type { AsesoriaIa } from '@bizzgrowth-crm/contratos';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { pesos } from '../../../../core/shared/utilidades/formato';
import { ModoIaComponent, PieEdicionIaComponent, SoloLecturaIaComponent } from '../comun/avisos-ia.component';
import { CampoTextoIaComponent } from '../comun/campo-texto-ia.component';
import { normalizar } from '../comun/editores';
import { IaApi } from '../ia-api';
import { IaEstado } from '../ia-estado.service';
import { fuenteEnFormulario } from '../comun/textos-conocimiento';

interface Formulario {
  precio: string;
  condiciones: string;
  mediosPago: string;
  estado: AsesoriaIa['estado'];
  fuente: string;
}

const desde = (v: AsesoriaIa): Formulario => ({
  precio: v.precioCop === null ? '' : String(v.precioCop),
  condiciones: v.condiciones ?? '',
  mediosPago: v.mediosPago ?? '',
  estado: v.estado,
  fuente: fuenteEnFormulario(v.fuente),
});

/**
 * Asesoría: el precio (los «300 mil»), sus condiciones (abono) y los
 * medios de pago. El precio vive en los ajustes de la cuenta y los textos en
 * dos temas del conocimiento; aquí se editan juntos y aplican al instante.
 */
@Component({
  selector: 'app-asesoria-ia',
  standalone: true,
  imports: [CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, CampoTextoIaComponent, ModoIaComponent, PieEdicionIaComponent, SoloLecturaIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <app-cabecera-pagina titulo="Asesoría" descripcion="El precio de la asesoría, cómo se abona y los medios de pago. Es el único precio que la IA dice por su cuenta." />
    @if (cargando()) {
      <app-cargando-marca texto="Cargando la asesoría…" />
    } @else if (errorCarga(); as e) {
      <app-estado-vacio icono="error" variante="error" titulo="No pudimos cargar la asesoría" [descripcion]="e" textoAccion="Reintentar" (accion)="cargar()" />
    } @else if (formulario(); as f) {
      <div class="ia-pagina" data-prueba="asesoria">
        <app-modo-ia modo="inmediato" />
        @if (!puedeEditar()) {
          <app-solo-lectura-ia />
        }
        <section class="crm-tarjeta ia-tarjeta" aria-label="Precio y condiciones">
          <div class="campo campo--corto">
            <label class="campo__etiqueta" for="ia-val-precio">Precio de la asesoría</label>
            <div class="campo__caja">
              <span class="campo__unidad">$</span>
              <input id="ia-val-precio" class="campo__input" type="number" min="0" step="1000" inputmode="numeric" [value]="f.precio" [readOnly]="!puedeEditar()"
                (input)="campo({ precio: $any($event.target).value })" data-precio />
              <span class="campo__unidad">pesos</span>
            </div>
            <p class="campo__pista" data-precio-legible>{{ precioLegible() }}</p>
            @if (errorPrecio(); as m) { <p class="campo__error" role="alert">{{ m }}</p> }
          </div>

          <app-campo-texto-ia id="ia-val-condiciones" etiqueta="Condiciones (abono)" ayuda="Por ejemplo: se abona al agendar y se descuenta del servicio."
            [valor]="f.condiciones" [max]="4000" [filas]="3" [soloLectura]="!puedeEditar()" (cambio)="campo({ condiciones: $event })" />
          <app-campo-texto-ia id="ia-val-medios" etiqueta="Medios de pago" [valor]="f.mediosPago" [max]="4000" [filas]="2" [soloLectura]="!puedeEditar()" (cambio)="campo({ mediosPago: $event })" />

          <fieldset class="campo" [disabled]="!puedeEditar()">
            <legend class="campo__etiqueta">Estado</legend>
            <div class="ia-segmentos">
              <label class="ia-segmento"><input type="radio" name="ia-val-estado" [checked]="f.estado === 'vigente'" (change)="campo({ estado: 'vigente' })" data-estado="vigente" /><span>Vigente</span></label>
              <label class="ia-segmento"><input type="radio" name="ia-val-estado" [checked]="f.estado === 'por_confirmar'" (change)="campo({ estado: 'por_confirmar' })" data-estado="por_confirmar" /><span>Por confirmar</span></label>
            </div>
            <p class="campo__pista">{{ f.estado === 'vigente' ? 'La IA lo puede decir.' : 'La IA no lo dice hasta que se confirme.' }}</p>
          </fieldset>
          <app-campo-texto-ia id="ia-val-fuente" etiqueta="Fuente" [multilinea]="false" placeholder="Quién lo confirmó y cuándo" [valor]="f.fuente" [max]="300" [soloLectura]="!puedeEditar()" (cambio)="campo({ fuente: $event })" />

          <app-pie-edicion-ia
            [sucio]="sucio()"
            [guardando]="guardando()"
            [puedeEditar]="puedeEditar()"
            [errores]="errores()"
            [alInstante]="true"
            (guardar)="guardar()"
            (deshacer)="deshacer()"
          />
        </section>
      </div>
    }
  `,
})
export class AsesoriaIaComponent {
  private api = inject(IaApi);
  private estadoIa = inject(IaEstado);
  private notificador = inject(NotificadorService);

  readonly cargando = signal(true);
  readonly errorCarga = signal<string | null>(null);
  readonly formulario = signal<Formulario | null>(null);
  private readonly base = signal('');
  readonly guardando = signal(false);
  readonly errores = signal<string[]>([]);

  readonly puedeEditar = computed(() => this.estadoIa.permisos().gestionar);
  readonly sucio = computed(() => JSON.stringify(normalizar(this.formulario())) !== this.base());
  readonly precio = computed(() => {
    const t = this.formulario()?.precio.trim() ?? '';
    return t === '' ? null : Number(t);
  });
  readonly errorPrecio = computed(() => {
    const p = this.precio();
    return p !== null && (!Number.isInteger(p) || p < 0) ? 'Escribe un número entero en pesos, sin puntos ni comas.' : null;
  });
  readonly precioLegible = computed(() => {
    const p = this.precio();
    return p === null ? 'Sin precio: la IA no dice ningún valor.' : Number.isInteger(p) && p >= 0 ? `La IA dice: ${pesos(p)}.` : '';
  });

  constructor() {
    this.cargar();
  }

  cargar(): void {
    this.api.asesoria().subscribe({
      next: v => this.aplicar(v),
      error: (e: unknown) => {
        this.cargando.set(false);
        this.errorCarga.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar la asesoría.');
      },
    });
  }

  /** La fuente tal como está guardada: si no se toca, se guarda la misma (en pantalla va en palabras). */
  private fuenteGuardada: string | null = null;

  private aplicar(v: AsesoriaIa): void {
    this.fuenteGuardada = v.fuente;
    const f = desde(v);
    this.formulario.set(f);
    this.base.set(JSON.stringify(normalizar(f)));
    this.cargando.set(false);
    this.errorCarga.set(null);
  }

  campo(parte: Partial<Formulario>): void {
    this.formulario.update(f => (f ? { ...f, ...parte } : f));
    this.errores.set([]);
  }

  deshacer(): void {
    this.cargar();
  }

  guardar(): void {
    const f = this.formulario();
    if (!f || this.guardando() || !this.puedeEditar() || this.errorPrecio()) return;
    this.guardando.set(true);
    const cuerpo: AsesoriaIa = {
      precioCop: this.precio(),
      condiciones: f.condiciones.trim() || null,
      mediosPago: f.mediosPago.trim() || null,
      estado: f.estado,
      fuente: f.fuente.trim() === fuenteEnFormulario(this.fuenteGuardada) ? this.fuenteGuardada : f.fuente.trim() || null,
    };
    this.api.guardarAsesoria(cuerpo).subscribe({
      next: v => {
        this.guardando.set(false);
        this.aplicar(v);
        this.notificador.exito('Asesoría guardada. La IA la usa desde su siguiente respuesta.');
      },
      error: (e: unknown) => {
        this.guardando.set(false);
        if (esErrorApi(e) && e.detalles.length) this.errores.set(e.detalles.map(d => d.mensaje));
        else this.notificador.error(e, 'No pudimos guardar la asesoría. Vuelve a intentarlo en un momento.');
      },
    });
  }
}
