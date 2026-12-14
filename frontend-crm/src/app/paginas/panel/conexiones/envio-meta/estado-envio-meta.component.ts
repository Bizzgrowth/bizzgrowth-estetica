import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  DETENER_META,
  PASOS_ACTIVAR_META,
  PISTA_GENERAL_META,
  TEXTO_ESTADO_GENERAL_META,
  type EstadoGeneralMeta,
} from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';

/** Una capa del envío a Meta tal como se pinta. */
interface CapaVista {
  clave: 'general' | 'cuenta' | 'linea';
  nombre: string;
  activa: boolean;
  estado: string;
  quien: string;
  nota: string | null;
  enlace: { ruta: string; texto: string } | null;
}

/**
 * «Estado real del envío a Meta». Las tres capas en orden (General → Cuenta → Línea), cada una con
 * su marca, su estado y quién la cambia, y «¿Cómo se activa?» plegado. Rótulos cortos y neutros (orden del
 * responsable): sin historia, sin nombres de empresa, sin fechas. Solo pinta, en «Conexiones › WhatsApp», debajo del
 * interruptor de la cuenta y con los datos que ya leyó esa pantalla.
 */
@Component({
  selector: 'app-estado-envio-meta',
  standalone: true,
  imports: [RouterLink, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './estado-envio-meta.component.html',
  styleUrl: './estado-envio-meta.component.scss',
})
export class EstadoEnvioMetaComponent {
  readonly general = input.required<EstadoGeneralMeta>();
  readonly cuenta = input.required<boolean>();
  /** Cuántas líneas tienen el envío activo; null si no se sabe. */
  readonly lineasActivas = input<number | null>(null);
  /** Dónde se cambia la Cuenta (en «Conexiones»); null donde ya está el interruptor. */
  readonly rutaCuenta = input<string | null>(null);
  /** Dónde se cambian las líneas (en el interruptor de la cuenta); null en «Conexiones». */
  readonly rutaLineas = input<string | null>(null);

  readonly PASOS = PASOS_ACTIVAR_META;
  readonly DETENER = DETENER_META;

  readonly capas = computed<CapaVista[]>(() => {
    const general = this.general();
    const activas = this.lineasActivas();
    const rutaCuenta = this.rutaCuenta();
    const rutaLineas = this.rutaLineas();
    return [
      {
        clave: 'general',
        nombre: 'General',
        activa: general === 'activo',
        estado: TEXTO_ESTADO_GENERAL_META[general],
        // Un freno legal: se activa con la autorización escrita del negocio. Se dice qué hace falta, sin mandar a pedirlo.
        quien: PISTA_GENERAL_META,
        nota: null,
        enlace: null,
      },
      {
        clave: 'cuenta',
        nombre: 'Negocio',
        activa: this.cuenta(),
        estado: this.cuenta() ? 'Activo' : 'Inactivo',
        quien: 'Lo cambia Dirección.',
        nota: null,
        enlace: rutaCuenta ? { ruta: rutaCuenta, texto: 'Cambiar' } : null,
      },
      {
        clave: 'linea',
        nombre: 'Línea',
        activa: (activas ?? 0) > 0,
        estado: activas === null ? 'En cada línea' : activas === 0 ? 'Ninguna activa' : activas === 1 ? '1 línea activa' : `${activas} líneas activas`,
        quien: 'Se cambia en cada línea de WhatsApp.',
        nota: null,
        enlace: rutaLineas ? { ruta: rutaLineas, texto: 'Ver líneas' } : null,
      },
    ];
  });
}
