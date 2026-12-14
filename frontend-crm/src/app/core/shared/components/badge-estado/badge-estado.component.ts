import { ChangeDetectionStrategy, Component, Input, computed, signal } from '@angular/core';

/** Tono visual del badge. */
export type TonoBadge = 'neutro' | 'exito' | 'aviso' | 'error' | 'info';

/**
 * Cómo se colorea cada estado del dominio. Se decide en un solo sitio para que
 * "confirmada_local" o "escalada" se vean igual en la agenda, en la ficha del
 * cliente y en el dashboard.
 */
const TONOS: Record<string, TonoBadge> = {
  // Citas
  propuesta: 'info',
  confirmada_local: 'exito',
  asistio: 'exito',
  no_asistio: 'error',
  cancelada: 'neutro',
  liberada: 'neutro',
  // Clientes
  activo: 'exito',
  inactivo: 'neutro',
  no_contactar: 'error',
  // Leads
  nuevo: 'info',
  en_atencion: 'aviso',
  convertido: 'exito',
  perdido: 'neutro',
  // Conversaciones
  bot: 'info',
  humano: 'aviso',
  escalada: 'error',
  cerrada: 'neutro',
  // Consentimiento
  pendiente: 'aviso',
  aceptado: 'exito',
  rechazado: 'error',
  // Usuarios y cuentas
  suspendido: 'aviso',
  retirado: 'neutro',
  activa: 'exito',
  archivada: 'neutro',
};

/**
 * Badge de estado: fondo tenue del color y texto del color, nunca un relleno
 * saturado. El texto visible lo decide quien lo usa (viene traducido); aquí
 * solo se resuelve el color a partir del estado del dominio.
 */
@Component({
  selector: 'app-badge-estado',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="crm-badge" [class]="'crm-badge--' + tono()">
      <span class="crm-badge__punto"></span>
      {{ etiqueta }}
    </span>
  `,
})
export class BadgeEstadoComponent {
  private readonly estadoActual = signal<string>('');
  private readonly tonoForzado = signal<TonoBadge | null>(null);

  /** Texto visible, ya traducido. */
  @Input({ required: true }) etiqueta = '';

  /** Estado del dominio con el que se resuelve el color. */
  @Input()
  set estado(valor: string) {
    this.estadoActual.set(valor);
  }

  /** Fuerza un tono cuando el color no depende de un estado del dominio. */
  @Input()
  set tonoBadge(valor: TonoBadge | null) {
    this.tonoForzado.set(valor);
  }

  readonly tono = computed<TonoBadge>(
    () => this.tonoForzado() ?? TONOS[this.estadoActual()] ?? 'neutro',
  );
}
