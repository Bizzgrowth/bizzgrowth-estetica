import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { leerUmbralAviso, type SaldoYUmbralVista } from '@bizzgrowth-crm/contratos';
import { fechaNegocio, fechaHoraNegocio } from '../../../../core/shared/utilidades/formato';

/** Un número como lo lee el negocio (12.000 · 4,5). */
export function cifraSaldo(n: number): string {
  return n.toLocaleString('es-CO', { maximumFractionDigits: 2 });
}

/**
 * El saldo de un proveedor de pago dentro de su fila de Conexiones (la voz, las llamadas): lo que queda, cuánto se ha usado
 * del plan con una barra, cuándo se leyó, y «Avisarme cuando baje de X», con lo que va a pasar en palabras antes de
 * guardar. No llama a nadie: avisa con `guardar` (null quita el aviso).
 */
@Component({
  selector: 'app-saldo-proveedor',
  standalone: true,
  imports: [MatButtonModule],
  templateUrl: './saldo-proveedor.component.html',
  styleUrl: './saldo-proveedor.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SaldoProveedorComponent {
  readonly vista = input.required<SaldoYUmbralVista>();
  readonly editable = input(false);
  readonly guardando = input(false);
  /** Para el `id` del campo y las pruebas. */
  readonly clave = input.required<string>();
  readonly guardar = output<number | null>();

  readonly texto = signal('');

  constructor() {
    effect(() => {
      const v = this.vista().umbralAviso.valor;
      this.texto.set(v === null ? '' : String(v).replace('.', ','));
    });
  }

  readonly saldo = computed(() => this.vista().saldo);
  /** En qué se mide el saldo (créditos, USD…). Vacío si el proveedor todavía no lo dijo. */
  readonly unidad = computed(() => this.saldo().moneda ?? this.vista().umbralAviso.moneda ?? '');
  /** La lista de «Avisos de la plataforma» está vacía: el correo del aviso no le llegaría a nadie. */
  readonly sinDestinatarios = computed(() => this.vista().umbralAviso.destinatarios === 0);
  /** «Guardado el … por …»: lo guardado sigue a la vista, no solo en un aviso que se va. */
  readonly guardadoEl = computed(() => {
    const u = this.vista().umbralAviso;
    if (u.valor === null || !u.actualizadoEn) return null;
    return `Aviso guardado el ${fechaHoraNegocio(u.actualizadoEn)}${u.actualizadoPor ? ` por ${u.actualizadoPor}` : ''}.`;
  });
  readonly leido = computed(() => {
    const en = this.saldo().leidoEn;
    return en ? fechaHoraNegocio(en) : null;
  });
  readonly renueva = computed(() => {
    const en = this.saldo().consumo?.renuevaEn;
    return en ? fechaNegocio(en) : null;
  });
  /** Porcentaje usado del plan (0–100), para la barra. */
  readonly usadoPct = computed(() => {
    const c = this.saldo().consumo;
    if (!c || c.limite <= 0) return null;
    return Math.min(100, Math.max(0, Math.round((c.usado / c.limite) * 100)));
  });

  readonly leidoUmbral = computed(() => leerUmbralAviso({ valor: this.texto().trim().replace(/\./g, '').replace(',', '.') }));
  readonly cambia = computed(() => {
    const l = this.leidoUmbral();
    return l.ok && l.valor !== this.vista().umbralAviso.valor;
  });
  /** «Cuando…, entonces…»: lo que hará el aviso con lo escrito. */
  readonly previa = computed(() => {
    const l = this.leidoUmbral();
    if (!l.ok) return null;
    if (l.valor === null) return 'Sin aviso: no llegará ningún correo por el saldo de este servicio.';
    const unidad = this.unidad() || 'en la moneda de la cuenta';
    return `Cuando queden menos de ${cifraSaldo(l.valor)} ${unidad}, llega un correo a la lista de «Avisos de la plataforma»; y otro cuando se recargue.`;
  });

  readonly cifra = cifraSaldo;

  enviar(): void {
    const l = this.leidoUmbral();
    if (!l.ok || !this.cambia() || this.guardando()) return;
    this.guardar.emit(l.valor);
  }
}
