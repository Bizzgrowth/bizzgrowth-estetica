import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { LineaConversacion } from '@bizzgrowth-crm/contratos';

/**
 * Por qué línea de WhatsApp escribió la persona: una etiqueta pequeña por
 * línea con su nombre corto («Línea 304», «UVA», «PXNDX»), la de su última conversación primero. Si escribió por más de
 * {@link max}, las demás se resumen en «+N» (el nombre completo va en el título). Lo usan la tarjeta y la ficha de
 * Leads y la tarjeta del tablero del Pipeline. Sin líneas no pinta nada.
 */
@Component({
  selector: 'app-lineas-whatsapp',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visibles().length > 0) {
      <ul class="lineas" [attr.aria-label]="'Escribió por: ' + todas()">
        @for (l of visibles(); track l.id) {
          <li class="linea" data-linea [attr.title]="'Escribió por la línea ' + l.nombre">{{ l.nombre }}</li>
        }
        @if (resto().length > 0) {
          <li class="linea linea--mas" data-linea-mas [attr.title]="'También por: ' + resto()">+{{ (lineas() ?? []).length - visibles().length }}</li>
        }
      </ul>
    }
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .lineas {
      display: flex;
      flex-wrap: wrap;
      gap: var(--crm-e1);
      margin: 0;
      padding: 0;
      list-style: none;
      min-width: 0;
    }
    .linea {
      display: inline-flex;
      align-items: center;
      max-width: 100%;
      min-width: 0;
      padding: 0.0625rem var(--crm-e2);
      border: 1px solid var(--crm-borde);
      border-radius: var(--crm-radio-pildora);
      background-color: var(--crm-info-fondo);
      color: var(--crm-info);
      font-size: 0.75rem;
      font-weight: 600;
      line-height: 1.5;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .linea--mas {
      background-color: var(--crm-superficie);
      color: var(--crm-texto-suave);
    }
  `,
})
export class LineasWhatsappComponent {
  readonly lineas = input<readonly LineaConversacion[] | null | undefined>([]);
  /** Cuántas se nombran; el resto, «+N». */
  readonly max = input(2);

  readonly visibles = computed(() => (this.lineas() ?? []).slice(0, Math.max(1, this.max())));
  readonly resto = computed(() =>
    (this.lineas() ?? [])
      .slice(Math.max(1, this.max()))
      .map(l => l.nombre)
      .join(', '),
  );
  readonly todas = computed(() => (this.lineas() ?? []).map(l => l.nombre).join(', '));
}
