import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { RouterLink } from '@angular/router';
import { PuedeAbrirPipe } from '../../../../core/shared/pipes/puede-abrir.pipe';
import type { EstadoConector, IntegracionVista, ResumenModeloVista } from '@bizzgrowth-crm/contratos';
import { IconoComponent, type NombreIcono } from '../../../../core/shared/components/icono/icono.component';
import { recurso } from '../../../../core/shared/datos/recurso';
import { SupervisionService } from '../../../../core/shared/services/supervision.service';
import { fechaHoraNegocio } from '../../../../core/shared/utilidades/formato';
import { FilaConectorComponent } from '../fila-conector/fila-conector.component';

/**
 * Los servicios que no tienen una fila propia en «Conexiones» (WhatsApp ya la tiene, con su «Probar»): la
 * bandeja de las asesoras y la IA. En este orden y con este nombre.
 */
export const SERVICIOS: readonly { codigo: string; nombre: string; descripcion: string; icono: NombreIcono }[] = [
  { codigo: 'chatwoot', nombre: 'Chatwoot', descripcion: 'La bandeja donde las asesoras atienden las conversaciones.', icono: 'conversaciones' },
  { codigo: 'agente-ia', nombre: 'IA de WhatsApp', descripcion: 'La IA que responde a los clientes por WhatsApp.', icono: 'bot' },
  { codigo: 'llm-gateway', nombre: 'Servicio de la IA', descripcion: 'El servicio con el que la IA escribe sus respuestas.', icono: 'bot' },
];

/** El estado del servidor en el chip de «Conexiones». */
export const ESTADO_SERVICIO: Readonly<Record<string, EstadoConector>> = {
  ok: 'conectado',
  error: 'falla',
  apagado: 'apagado',
  sin_configurar: 'falta',
  simulado: 'pendiente',
};

/** Un servicio listo para pintar. */
export interface FilaServicio {
  codigo: string;
  nombre: string;
  descripcion: string;
  icono: NombreIcono;
  estado: EstadoConector | null;
  /** Solo «Servicio de la IA»: qué proveedor responde y cuál respondió por última vez. */
  nota?: string | null;
  /** Fallas, clave rechazada o respaldos en las últimas 24 horas; en Chatwoot, una línea que el CRM no lee. */
  aviso?: string | null;
}

/** La línea del servicio de la IA con lo que dice el agente; `null` si el agente no lo informa. */
export function notaModelo(modelo: ResumenModeloVista | null | undefined): string | null {
  if (!modelo) return null;
  const partes = [`En uso: ${modelo.enUso ?? 'ninguno'}`];
  if (modelo.ultimo) partes.push(`último en responder: ${modelo.ultimo}`);
  if (modelo.modo === 'rotar') partes.push('se turnan las conversaciones');
  return partes.join(' · ');
}

/** De la comprobación del servidor a las filas: solo las de `SERVICIOS`, en su orden. Pura. */
export function filasServicio(items: readonly IntegracionVista[]): FilaServicio[] {
  return SERVICIOS.flatMap(s => {
    const item = items.find(i => i.codigo === s.codigo);
    if (!item) return [];
    const fila: FilaServicio = { ...s, estado: ESTADO_SERVICIO[item.estado] ?? null };
    if (item.modelo) return [{ ...fila, nota: notaModelo(item.modelo), aviso: item.modelo.aviso }];
    return [item.aviso ? { ...fila, aviso: item.aviso } : fila];
  });
}

/**
 * «Chatwoot y la IA», en «Conexiones»: si funcionan la bandeja de las asesoras, la IA de WhatsApp y el servicio con
 * el que escribe. Se comprueban solos cada 5 minutos (las sondas son reales); «Comprobar ahora» lo hace en el momento.
 * Usa la misma lectura que el aviso de fallas de «Supervisión».
 */
@Component({
  selector: 'app-estado-servicios',
  standalone: true,
  imports: [MatButtonModule, RouterLink, PuedeAbrirPipe, IconoComponent, FilaConectorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="servicios" data-prueba="servicios">
      @for (f of filas(); track f.codigo) {
        <app-fila-conector
          [clave]="f.codigo"
          [titulo]="f.nombre"
          [descripcion]="f.descripcion"
          [estado]="f.estado"
          [resumen]="resumen(f)"
          [attr.data-servicio]="f.codigo"
        >
          <app-icono logo [nombre]="f.icono" [tamanoIcono]="22" />
          <!-- El saldo y el aviso de los servicios de la IA viven en un solo lugar: «Proveedores y claves». -->
          @if (f.codigo === 'llm-gateway' && (rutaSaldoIa | puedeAbrir)) {
            <a cabecera matButton="outlined" [routerLink]="rutaSaldoIa" data-prueba="servicios-saldo-ia">Saldo y aviso</a>
          }
        </app-fila-conector>
      }
      @if (fallo()) {
        <p class="servicios__fallo" role="status" data-prueba="servicios-fallo">No pudimos comprobar estos servicios. Vuelve a intentarlo con «Comprobar ahora».</p>
      } @else if (filas().length === 0) {
        <p class="servicios__momento">Comprobando…</p>
      }
      <p class="servicios__momento">
        @if (comprobadoEn(); as en) {
          <span data-prueba="servicios-momento">Comprobado el {{ fecha(en) }}</span>
        }
        <button matButton type="button" [disabled]="comprobando()" (click)="comprobar()" data-prueba="servicios-comprobar">
          {{ comprobando() ? 'Comprobando…' : 'Comprobar ahora' }}
        </button>
      </p>
    </div>
  `,
  styles: `
    :host { display: block; min-width: 0; }
    .servicios { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--crm-e3); }
    .servicios__momento { display: flex; flex-wrap: wrap; align-items: center; gap: var(--crm-e2); margin: 0; font-size: 0.8125rem; color: var(--crm-texto-tenue); }
    .servicios__fallo { margin: 0; font-size: 0.8125rem; color: var(--crm-error); }
  `,
})
export class EstadoServiciosComponent {
  private supervision = inject(SupervisionService);

  // La misma clave que el aviso de Supervisión: una sola comprobación. Cada 5 min, no cada 60 s (sondas reales).
  private readonly lectura = recurso('ejecutivo:integraciones', () => this.supervision.integraciones(), { intervaloMs: 5 * 60_000 });

  readonly filas = computed(() => filasServicio(this.lectura.datos()?.items ?? []));
  /** Dónde se ven el saldo y el aviso de los servicios con los que escribe la IA. */
  readonly rutaSaldoIa = '/panel/ia/proveedores-y-claves';
  readonly comprobando = computed(() => this.lectura.primeraCarga() || this.lectura.actualizando());
  readonly fallo = computed(() => this.lectura.error() !== null);
  readonly comprobadoEn = computed<string | null>(() => (this.lectura.datos() as { comprobadoEn?: string } | null)?.comprobadoEn ?? null);

  /** La línea de estado de la fila: qué proveedor responde (si aplica) y el aviso, si lo hay. */
  resumen(f: FilaServicio): string {
    return [f.nota, f.aviso].filter(Boolean).join('. ');
  }

  comprobar(): void {
    this.lectura.recargar();
  }

  fecha(iso: string): string {
    return fechaHoraNegocio(iso);
  }
}
