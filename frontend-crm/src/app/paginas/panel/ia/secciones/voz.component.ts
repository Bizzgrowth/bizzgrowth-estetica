import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import {
  PROVEEDORES_TRANSCRIPCION_IA,
  type ProveedorTranscripcionIa,
  type VozIa,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { PieEdicionIaComponent, SoloLecturaIaComponent } from '../comun/avisos-ia.component';
import { EditorSeccion } from '../comun/editores';
import { SELECTOR_CRM } from '../../../../core/shared/components/selector';

const NOMBRE_PROVEEDOR: Record<ProveedorTranscripcionIa, string> = { elevenlabs: 'ElevenLabs', gemini: 'Gemini', local: 'Whisper, en nuestro servidor' };

/** los tres interruptores del negocio, en el orden en que se muestran. */
type Interruptor = 'leerFotos' | 'transcripcion' | 'responderConVoz';
interface FilaInterruptor {
  campo: Interruptor;
  titulo: string;
  tema: string;
  ayuda: string;
}

/** Textos para el negocio: qué hace prendido y qué pasa si se apaga. Sin tecnicismos ni promesas a la persona. */
const INTERRUPTORES: readonly FilaInterruptor[] = [
  {
    campo: 'leerFotos',
    titulo: 'Leer las fotos que envían',
    tema: 'leer fotos',
    ayuda:
      'Prendido: la IA mira las fotos y los comprobantes de pago que le envían. ' +
      'Apagado: no las envía a ningún servicio externo; agradece y pasa la conversación a una asesora con una nota interna.',
  },
  {
    campo: 'transcripcion',
    titulo: 'Escuchar notas de voz',
    tema: 'escuchar notas de voz',
    ayuda:
      'Prendido: la IA pasa a texto las notas de voz y las responde. ' +
      'Apagado: no envía los audios a ningún servicio externo; agradece y pasa la conversación a una asesora con una nota interna.',
  },
  {
    campo: 'responderConVoz',
    titulo: 'Responder con notas de voz',
    tema: 'responder con notas de voz',
    ayuda: 'Prendido: a veces responde también con una nota de voz. Apagado: responde solo por escrito.',
  },
];

/**
 * «Voz y fotos»: los tres interruptores del negocio (leer fotos, escuchar notas de voz y responder con
 * voz) y con qué servicios. Va con borrador: aplica al publicar. Con la variable del servidor del agente en `panel`, lo
 * publicado aquí enciende y apaga (sin valor publicado, apagado); en `encendido`/`produccion`, solo apaga (sin valor
 * publicado, prendido); en `apagado`, nada lo prende.
 */
@Component({
  selector: 'app-voz-ia',
  standalone: true,
  imports: [SELECTOR_CRM, MatSlideToggleModule, AyudaComponent, CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, PieEdicionIaComponent, SoloLecturaIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <app-cabecera-pagina titulo="Voz y fotos" descripcion="Si la IA lee fotos, escucha notas de voz y responde con voz." />
    @if (editor.cargando()) {
      <app-cargando-marca texto="Cargando voz y fotos…" />
    } @else if (editor.errorCarga(); as e) {
      <app-estado-vacio icono="error" variante="error" titulo="No pudimos cargar voz y fotos" [descripcion]="e" textoAccion="Reintentar" (accion)="editor.cargar()" />
    } @else {
      <div class="ia-pagina" data-prueba="voz">
        @if (!editor.puedeEditar()) {
          <app-solo-lectura-ia />
        }
        <section class="crm-tarjeta ia-tarjeta" aria-label="Qué hace la IA">
          <!-- Un interruptor por fila: la etiqueta (y su ayuda) a la izquierda y el interruptor a la derecha, alineados. -->
          <ul class="ia-interruptores" role="list">
            @for (i of interruptores; track i.campo) {
              <li class="ia-interruptores__fila" [attr.data-interruptor-voz]="i.campo">
                <span class="ia-interruptores__texto">
                  <span class="ia-interruptores__etiqueta" [id]="'ia-voz-interruptor-' + i.campo">{{ i.titulo }}</span>
                  <app-ayuda [tema]="i.tema" [texto]="i.ayuda" />
                </span>
                <mat-slide-toggle
                  [checked]="prendido(i.campo)"
                  [disabled]="!editor.puedeEditar()"
                  [aria-labelledby]="'ia-voz-interruptor-' + i.campo"
                  (change)="poner(i.campo, $event.checked)"
                  data-interruptor
                />
              </li>
            }
          </ul>
          <div class="ia-rejilla crm-form-rejilla">
            <div class="campo">
              <label class="campo__etiqueta" for="ia-voz-transcripcion">Servicio para entender la voz</label>
              <div class="campo__caja">
                <app-selector [valor]="editor.valor().proveedorTranscripcion" id="ia-voz-transcripcion" class="campo__input" [disabled]="!editor.puedeEditar()" (cambio)="proveedor('proveedorTranscripcion', $event)">
                  <app-opcion value="">Por defecto ({{ nombre(defecto()?.proveedorTranscripcion) }})</app-opcion>
                  @for (p of proveedoresTranscripcion; track p) {
                    <app-opcion
                      [value]="p"
                      [disabled]="noAutorizado(p) && editor.valor().proveedorTranscripcion !== p"
                      [attr.data-proveedor-transcripcion]="p"
                    >
                      {{ nombre(p) }}{{ noAutorizado(p) ? ' (no autorizado)' : '' }}
                    </app-opcion>
                  }
                </app-selector>
              </div>
              <p class="campo__pista">Con Whisper el audio no sale de nuestro servidor.</p>
            </div>
          </div>
          <app-pie-edicion-ia
            [sucio]="editor.sucio()"
            [guardando]="editor.guardando()"
            [puedeEditar]="editor.puedeEditar()"
            [conflicto]="editor.conflicto()"
            [errores]="editor.mensajesError()"
            (guardar)="editor.guardar()"
            (deshacer)="editor.deshacer()"
          />
        </section>
      </div>
    }
  `,
})
export class VozIaComponent {
  readonly editor = new EditorSeccion(
    'voz',
    (): VozIa => ({ leerFotos: null, transcripcion: null, responderConVoz: null, proveedorTranscripcion: null, proveedorVoz: null }),
    {
      leerFotos: 'Leer las fotos que envían',
      transcripcion: 'Escuchar notas de voz',
      responderConVoz: 'Responder con notas de voz',
      proveedorTranscripcion: 'Servicio para entender la voz',
      proveedorVoz: 'Voz con la que responde',
    },
    'Voz y fotos',
  );
  readonly interruptores = INTERRUPTORES;
  readonly proveedoresTranscripcion = PROVEEDORES_TRANSCRIPCION_IA;

  defecto(): VozIa | null {
    return this.editor.porDefecto<VozIa>();
  }

  /** Lo guardado o, sin valor, el de por defecto (prendido). */
  prendido(campo: Interruptor): boolean {
    return this.editor.valor()[campo] ?? this.defecto()?.[campo] ?? true;
  }

  poner(campo: Interruptor, prendido: boolean): void {
    this.editor.editar({ [campo]: prendido });
  }

  nombre(p: ProveedorTranscripcionIa | null | undefined): string {
    return p ? NOMBRE_PROVEEDOR[p] : '—';
  }

  /** no está la configuración (lo dice el servidor). */
  noAutorizado(p: string): boolean {
    return (this.editor.vista()?.noAutorizados ?? []).some(n => n.proveedor === p);
  }

  proveedor(campo: 'proveedorTranscripcion', v: string): void {
    this.editor.editar({ [campo]: (PROVEEDORES_TRANSCRIPCION_IA as readonly string[]).includes(v) ? (v as ProveedorTranscripcionIa) : null });
  }
}
