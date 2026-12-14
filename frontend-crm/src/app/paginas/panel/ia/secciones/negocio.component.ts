import { ChangeDetectionStrategy, Component, effect, signal, untracked } from '@angular/core';
import { LIMITES_IA, type DatosNegocioIa } from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { PieEdicionIaComponent, SoloLecturaIaComponent } from '../comun/avisos-ia.component';
import { EditorSeccion } from '../comun/editores';

type Campo = keyof DatosNegocioIa;

interface FilaCampo {
  campo: Campo;
  titulo: string;
  tema: string;
  ayuda: string;
  max: number;
  /** Texto largo (varias líneas). */
  largo?: true;
}

/** los textos de ayuda (?) en palabras del negocio. */
export const CAMPOS_NEGOCIO_IA: readonly FilaCampo[] = [
  {
    campo: 'nombre',
    titulo: 'Nombre del negocio',
    tema: 'el nombre del negocio',
    ayuda: 'Con este nombre se presenta la IA en la conversación.',
    max: LIMITES_IA.negocioNombre.max,
  },
  {
    campo: 'direccion',
    titulo: 'Dirección',
    tema: 'la dirección',
    ayuda: 'La que da cuando preguntan dónde queda. Con barrio y ciudad.',
    max: LIMITES_IA.negocioDireccion.max,
  },
  {
    campo: 'comoLlegar',
    titulo: 'Cómo llegar',
    tema: 'cómo llegar',
    ayuda: 'Indicaciones cortas o el enlace del mapa (https://). Vacío: no lo dice.',
    max: LIMITES_IA.negocioComoLlegar.max,
    largo: true,
  },
  {
    campo: 'telefono',
    titulo: 'Teléfono para llamar',
    tema: 'el teléfono',
    ayuda: 'Solo lo da si la persona lo pide o necesita llamar. Vacío: no da ninguno.',
    max: LIMITES_IA.negocioTelefono.max,
  },
];

/**
 * «Datos del negocio»: el nombre con que se presenta el asistente, la dirección, cómo llegar y el
 * teléfono. Con borrador: aplica al publicar. Vacío = el de siempre.
 *
 * («no deja editar»): el valor de siempre salía como texto de ejemplo dentro del campo, gris y vacío por
 * dentro: no se podía corregir una letra, había que escribirlo todo. Ahora cada campo trae escrito lo que dice hoy el
 * asistente y se edita encima; si queda igual al de siempre, se guarda vacío (sigue los cambios de por defecto).
 */
@Component({
  selector: 'app-negocio-ia',
  standalone: true,
  imports: [AyudaComponent, CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, PieEdicionIaComponent, SoloLecturaIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <app-cabecera-pagina titulo="Datos del negocio" descripcion="El nombre, la dirección, cómo llegar y el teléfono que da la IA." />
    @if (editor.cargando()) {
      <app-cargando-marca texto="Cargando los datos del negocio…" />
    } @else if (editor.errorCarga(); as e) {
      <app-estado-vacio icono="error" variante="error" titulo="No pudimos cargar los datos del negocio" [descripcion]="e" textoAccion="Reintentar" (accion)="editor.cargar()" />
    } @else {
      <div class="ia-pagina" data-prueba="negocio">
        @if (!editor.puedeEditar()) {
          <app-solo-lectura-ia />
        }
        <section class="crm-tarjeta ia-tarjeta" aria-label="Datos del negocio">
          <div class="ia-rejilla ia-rejilla--dos crm-form-rejilla">
            @for (c of campos; track c.campo) {
              <div class="campo" [class.campo--ancho]="c.largo" [attr.data-campo-negocio]="c.campo">
                <div class="ia-etiqueta">
                  <label class="campo__etiqueta" [for]="'ia-negocio-' + c.campo">{{ c.titulo }}</label>
                  <app-ayuda [tema]="c.tema" [texto]="c.ayuda" />
                </div>
                <div class="campo__caja" [class.campo__caja--area]="c.largo">
                  @if (c.largo) {
                    <textarea
                      [id]="'ia-negocio-' + c.campo"
                      class="campo__input"
                      rows="3"
                      [attr.maxlength]="c.max"
                      [value]="texto(c.campo)"
                      [readOnly]="!editor.puedeEditar()"
                      (input)="escribir(c.campo, $event)"
                    ></textarea>
                  } @else {
                    <input
                      [id]="'ia-negocio-' + c.campo"
                      class="campo__input"
                      type="text"
                      [attr.maxlength]="c.max"
                      [value]="texto(c.campo)"
                      [readOnly]="!editor.puedeEditar()"
                      (input)="escribir(c.campo, $event)"
                    />
                  }
                </div>
                @if (editor.errorDe(c.campo); as m) {
                  <p class="campo__error" role="alert">{{ m }}</p>
                } @else if (porDefecto(c.campo) && !texto(c.campo).trim()) {
                  <p class="campo__pista">Vacío: dice «{{ porDefecto(c.campo) }}».</p>
                }
              </div>
            }
          </div>
          <app-pie-edicion-ia
            [sucio]="editor.sucio()"
            [guardando]="editor.guardando()"
            [puedeEditar]="editor.puedeEditar()"
            [conflicto]="editor.conflicto()"
            [errores]="editor.mensajesError()"
            (guardar)="editor.guardar()"
            (deshacer)="deshacer()"
          />
        </section>
      </div>
    }
  `,
})
export class NegocioIaComponent {
  readonly editor = new EditorSeccion(
    'negocio',
    (): DatosNegocioIa => ({ nombre: null, direccion: null, comoLlegar: null, telefono: null }),
    Object.fromEntries(CAMPOS_NEGOCIO_IA.map(c => [c.campo, c.titulo])),
    'Datos del negocio',
  );
  readonly campos = CAMPOS_NEGOCIO_IA;

  /** Lo que la persona escribió en cada campo desde que se cargó (también vacío). */
  private readonly escrito = signal<Partial<Record<Campo, string>>>({});

  constructor() {
    // Al cargar, guardar o deshacer, cada campo vuelve a enseñar lo que dice hoy el asistente.
    effect(() => {
      this.editor.vista();
      untracked(() => this.escrito.set({}));
    });
  }

  /** El valor de por defecto (el de siempre). */
  porDefecto(campo: Campo): string | null {
    return this.editor.porDefecto<DatosNegocioIa>()?.[campo] ?? null;
  }

  /** Lo que se ve en el campo: lo escrito, o lo que dice hoy el asistente (lo guardado o, sin guardar, el de siempre). */
  texto(campo: Campo): string {
    return this.escrito()[campo] ?? this.editor.valor()[campo] ?? this.porDefecto(campo) ?? '';
  }

  /** Vacío o igual al de siempre = el de por defecto (`null`). */
  escribir(campo: Campo, evento: Event): void {
    const valor = (evento.target as HTMLInputElement | HTMLTextAreaElement).value;
    this.escrito.update(e => ({ ...e, [campo]: valor }));
    const limpio = valor.trim();
    this.editor.editar({ [campo]: !limpio || limpio === this.porDefecto(campo) ? null : valor });
  }

  deshacer(): void {
    this.escrito.set({});
    this.editor.deshacer();
  }
}
