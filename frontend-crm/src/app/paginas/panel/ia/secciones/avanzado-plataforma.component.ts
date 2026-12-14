import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { ComportamientoIa } from '@bizzgrowth-crm/contratos';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { ModeloAgenteComponent } from '../../modelo-agente/modelo-agente.component';
import { ModoIaComponent, PieEdicionIaComponent } from '../comun/avisos-ia.component';
import { CampoTextoIaComponent } from '../comun/campo-texto-ia.component';
import { EditorSeccion } from '../comun/editores';
import { AGENDAR_RESPALDO, type ClaveTexto } from './comportamiento.component';

/**
 * Los textos de «Agendar» cuando la IA trabaja con sus reglas y textos fijos (sin sus herramientas). Son parte de la
 * sección `comportamiento` (mismo borrador); aquí solo se editan esos cuatro, porque ese modo lo elige la plataforma.
 */
@Component({
  selector: 'app-agendar-respaldo-ia',
  standalone: true,
  imports: [CargandoMarcaComponent, EstadoVacioComponent, CampoTextoIaComponent, ModoIaComponent, PieEdicionIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    @if (editor.cargando()) {
      <app-cargando-marca texto="Cargando…" />
    } @else if (editor.errorCarga(); as e) {
      <app-estado-vacio icono="error" variante="error" titulo="No pudimos cargar estos textos" [descripcion]="e" textoAccion="Reintentar" (accion)="editor.cargar()" />
    } @else {
      <section class="crm-tarjeta ia-tarjeta" aria-labelledby="ia-resp-agendar" data-prueba="agendar-respaldo">
        <div class="ia-tarjeta__cabeza">
          <div class="ia-tarjeta__titulos">
            <h2 id="ia-resp-agendar" class="ia-tarjeta__titulo">Agendar con reglas y textos fijos</h2>
          </div>
        </div>
        <p class="ia-suave">Solo se usan con el modo «Reglas y textos fijos» (arriba). Un campo vacío usa el texto de siempre.</p>
        <app-modo-ia modo="borrador" />
        @for (t of textos; track t.clave) {
          <app-campo-texto-ia
            [id]="'ia-comp-' + t.clave"
            [etiqueta]="t.etiqueta"
            [ayuda]="t.ayuda"
            [valor]="editor.valor()[t.clave] ?? null"
            [porDefecto]="defecto(t.clave)"
            [min]="t.limites.min"
            [max]="t.limites.max"
            [filas]="t.filas ?? 6"
            [soloLectura]="!editor.puedeEditar()"
            [error]="editor.errorDe(t.clave)"
            (cambio)="editar(t.clave, $event)"
          />
        }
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
    }
  `,
})
export class AgendarRespaldoIaComponent {
  readonly editor = new EditorSeccion(
    'comportamiento',
    (): ComportamientoIa => ({
      tono: null,
      identidad: null,
      asesorar: null,
      agendar: null,
      nuncaHacer: null,
      presentarOpciones: null,
      precioServicio: null,
      insistePrecio: null,
      motivosTraspaso: null,
      alPasarAPersona: null,
      trasTraspaso: null,
      alVolverDePersona: null,
      promocionNoVigente: null,
      notaPromocionNoAplica: null,
      nombreAsistente: null,
    }),
    Object.fromEntries(AGENDAR_RESPALDO.map(t => [t.clave, t.etiqueta])),
    'Agendar con reglas y textos fijos',
  );

  readonly textos = AGENDAR_RESPALDO;

  editar(clave: ClaveTexto, texto: string): void {
    this.editor.editar({ [clave]: texto });
  }

  defecto(clave: ClaveTexto): string | null {
    return this.editor.porDefecto<ComportamientoIa>()?.[clave] ?? null;
  }
}

/**
 * «Avanzado (plataforma)»: lo técnico de la IA que maneja solo el perfil de la plataforma (Dirección o Administración).
 * El negocio no ve esta sección. Junta la vista de la plataforma de «Modelo y protección» (cómo redacta, el revisor, la
 * continuidad tras el traspaso y los límites de llamadas al modelo) y los textos de «Agendar» del modo de reglas y
 * textos fijos. Cada ajuste vive solo aquí. Los servicios, el reparto entre ellos, la espera, la pausa y el modelo de
 * cada uno son del negocio: están en «Modelo y protección».
 */
@Component({
  selector: 'app-avanzado-plataforma-ia',
  standalone: true,
  imports: [CabeceraPaginaComponent, ModeloAgenteComponent, AgendarRespaldoIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <app-cabecera-pagina
      titulo="Avanzado (plataforma)"
      descripcion="Ajustes técnicos de la IA que maneja el equipo de la plataforma. El negocio no ve esta sección."
    />
    <div class="ia-pagina" data-prueba="avanzado-plataforma">
      <app-modelo-agente vista="plataforma" />
      <app-agendar-respaldo-ia />
    </div>
  `,
})
export class AvanzadoPlataformaIaComponent {}
