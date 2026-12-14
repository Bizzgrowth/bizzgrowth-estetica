import { ChangeDetectionStrategy, Component } from '@angular/core';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import type { AsistenteDocumentosIa } from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { PieEdicionIaComponent, SoloLecturaIaComponent } from '../comun/avisos-ia.component';
import { EditorSeccion } from '../comun/editores';

export const AYUDA_ASISTENTE_DOCUMENTOS =
  'Encendido: en «Documentos» aparece «Preguntar a la IA». Cada persona pregunta sobre los documentos que su rol puede ver; ' +
  'la IA responde solo con esos documentos y dice de cuál sale cada dato. Los documentos reservados nunca se le envían. ' +
  'Apagado: la pestaña dice que está apagado y no se envía nada.';

/**
 * «Asistente de documentos»: el interruptor de «Preguntar a la IA» en Documentos. Apagado por
 * defecto. Va con borrador: aplica al publicar.
 */
@Component({
  selector: 'app-asistente-documentos-ia',
  standalone: true,
  imports: [MatSlideToggleModule, AyudaComponent, CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, PieEdicionIaComponent, SoloLecturaIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <app-cabecera-pagina titulo="Asistente de documentos" descripcion="Preguntas en lenguaje natural sobre los documentos del negocio, en «Documentos»." />
    @if (editor.cargando()) {
      <app-cargando-marca texto="Cargando el asistente de documentos…" />
    } @else if (editor.errorCarga(); as e) {
      <app-estado-vacio icono="error" variante="error" titulo="No pudimos cargar el asistente de documentos" [descripcion]="e" textoAccion="Reintentar" (accion)="editor.cargar()" />
    } @else {
      <div class="ia-pagina" data-prueba="asistente-documentos">
        @if (!editor.puedeEditar()) {
          <app-solo-lectura-ia />
        }
        <section class="crm-tarjeta ia-tarjeta" aria-label="Asistente de documentos">
          <ul class="ia-interruptores" role="list">
            <li class="ia-interruptores__fila">
              <span class="ia-interruptores__texto">
                <span class="ia-interruptores__etiqueta" id="ia-asistente-documentos">Preguntar a la IA en «Documentos»</span>
                <app-ayuda tema="el asistente de documentos" [texto]="ayuda" />
              </span>
              <mat-slide-toggle
                [checked]="encendido()"
                [disabled]="!editor.puedeEditar()"
                aria-labelledby="ia-asistente-documentos"
                (change)="poner($event.checked)"
                data-interruptor-asistente
              />
            </li>
          </ul>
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
export class AsistenteDocumentosIaComponent {
  readonly editor = new EditorSeccion('asistenteDocumentos', (): AsistenteDocumentosIa => ({ activo: null }), { activo: 'Preguntar a la IA en «Documentos»' }, 'Asistente de documentos');
  readonly ayuda = AYUDA_ASISTENTE_DOCUMENTOS;

  /** Lo guardado o, sin valor, el de por defecto (apagado). */
  encendido(): boolean {
    return this.editor.valor().activo ?? this.editor.porDefecto<AsistenteDocumentosIa>()?.activo ?? false;
  }

  poner(prendido: boolean): void {
    this.editor.editar({ activo: prendido });
  }
}
