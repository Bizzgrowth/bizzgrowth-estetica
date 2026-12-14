import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import {
  AYUDA_VISTA_MAX,
  MINUTOS_SIN_RESPONDER_MAX,
  MINUTOS_SIN_RESPONDER_MIN,
  NOMBRE_VISTA_MAX,
  ORDENES_BANDEJA,
  PREFIJO_VISTA_PROPIA,
  VISTAS_PROPIAS_MAX,
  validarEntradaBandeja,
  type EntradaBandeja,
  type EstadoBandeja,
  type OrdenBandeja,
  type VistaBandeja,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { BandejaService } from './bandeja.service';
import { SELECTOR_CRM } from '../../../../core/shared/components/selector';

/**
 * Cómo se ve cada tipo de lista, dicho para el negocio.: en Chatwoot se pueden marcar varias a la vez
 * y todas filtran la pestaña en la que está la asesora (ya no se abren como carpeta).
 */
const COMO_FUNCIONA: Record<VistaBandeja['tipo'], string> = {
  etiqueta: 'Al tocarla, la asesora ve solo esas dentro de la pestaña en la que está (Mías, La lleva la IA, Todos). Puede marcar varias: ve las que tengan cualquiera.',
  carpeta: 'Junta varias condiciones. Al tocarla, la asesora ve solo esas dentro de la pestaña en la que está; el número también es de esa pestaña.',
  espera: 'Cuenta las que esperan más de esos minutos. Al tocarla, la asesora ve solo esas, primero la que más espera.',
};

/**
 * «Bandeja de las asesoras» (reuniones del 18 y): lo que ven las asesoras en Chatwoot
 * debajo de los filtros, elegido por el negocio. Va dentro de «Etiquetas de Chatwoot», con su mismo permiso
 * (`etiqueta:administrar`, igual que la API).
 *
 * Se edita sobre una copia y nada cambia en Chatwoot hasta «Guardar». La validación es la misma del servidor
 * (`validarEntradaBandeja` de los contratos); lo que el servidor rechace vuelve por campo.
 */
@Component({
  selector: 'app-bandeja-asesoras',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, AyudaComponent, CargandoMarcaComponent, EstadoVacioComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './bandeja.component.html',
  styleUrl: './bandeja.component.scss',
})
export class BandejaAsesorasComponent {
  private servicio = inject(BandejaService);
  private notificador = inject(NotificadorService);

  /** Los títulos de las etiquetas del catálogo de Chatwoot (los da la página), para añadir una lista propia. */
  readonly etiquetas = input<string[]>([]);

  readonly NOMBRE_MAX = NOMBRE_VISTA_MAX;
  readonly AYUDA_MAX = AYUDA_VISTA_MAX;
  readonly MIN = MINUTOS_SIN_RESPONDER_MIN;
  readonly MAX = MINUTOS_SIN_RESPONDER_MAX;
  readonly ORDENES = ORDENES_BANDEJA;
  readonly COMO = COMO_FUNCIONA;

  readonly estado = signal<EstadoBandeja | null>(null);
  readonly vistas = signal<VistaBandeja[]>([]);
  readonly orden = signal<OrdenBandeja>('last_activity_at_desc');
  readonly fichaAbierta = signal(true);
  readonly cargando = signal(true);
  readonly fallo = signal<string | null>(null);
  readonly guardando = signal(false);
  readonly errores = signal<Record<string, string>>({});
  readonly nuevaEtiqueta = signal('');

  /** Hay algo sin guardar. */
  readonly cambiado = computed(() => {
    const e = this.estado();
    if (!e) return false;
    return JSON.stringify(this.entrada()) !== JSON.stringify(entradaDe(e.vistas, e.orden, e.fichaAbierta));
  });

  readonly propias = computed(() => this.vistas().filter(v => v.clave.startsWith(PREFIJO_VISTA_PROPIA)).length);

  /** Las etiquetas que se pueden añadir: las del catálogo que no tienen ya una lista. */
  readonly etiquetasLibres = computed(() => {
    const usadas = new Set(this.vistas().map(v => v.etiqueta).filter(Boolean));
    return this.etiquetas().filter(t => !usadas.has(t));
  });

  constructor() {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.fallo.set(null);
    this.servicio.leer().subscribe({
      next: e => {
        this.poner(e);
        this.cargando.set(false);
      },
      error: (error: unknown) => {
        this.cargando.set(false);
        this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar las listas. Vuelve a intentarlo en un momento.');
      },
    });
  }

  private poner(e: EstadoBandeja): void {
    this.estado.set(e);
    this.vistas.set(e.vistas.map(v => ({ ...v })));
    this.orden.set(e.orden);
    this.fichaAbierta.set(e.fichaAbierta);
    this.errores.set({});
  }

  private entrada(): EntradaBandeja {
    return entradaDe(this.vistas(), this.orden(), this.fichaAbierta());
  }

  /** Por qué una lista marcada no se verá en Chatwoot (o null). */
  noSeVe(v: VistaBandeja): string | null {
    const e = this.estado();
    if (!e || !v.visible) return null;
    if (v.requiereTemperatura && !e.temperatura) return 'No se verá mientras la temperatura de los leads esté apagada.';
    return null;
  }

  error(i: number, campo: string): string | null {
    return this.errores()[`vistas.${i}.${campo}`] ?? null;
  }

  private cambiar(i: number, cambio: Partial<VistaBandeja>): void {
    this.vistas.update(lista => lista.map((v, k) => (k === i ? { ...v, ...cambio } : v)));
    const resto = { ...this.errores() };
    for (const k of Object.keys(resto)) if (k.startsWith(`vistas.${i}.`) || k === 'vistas') delete resto[k];
    this.errores.set(resto);
  }

  alternar(i: number, evento: Event): void {
    this.cambiar(i, { visible: (evento.target as HTMLInputElement).checked });
  }

  escribirNombre(i: number, evento: Event): void {
    this.cambiar(i, { nombre: (evento.target as HTMLInputElement).value });
  }

  escribirAyuda(i: number, evento: Event): void {
    this.cambiar(i, { ayuda: (evento.target as HTMLTextAreaElement).value });
  }

  escribirMinutos(i: number, evento: Event): void {
    const n = Number((evento.target as HTMLInputElement).value);
    this.cambiar(i, { minutos: Number.isFinite(n) ? Math.round(n) : null });
  }

  propuesto(i: number): void {
    const p = this.vistas()[i]?.propuesta;
    if (p) this.cambiar(i, { nombre: p.nombre, ayuda: p.ayuda, minutos: p.minutos });
  }

  mover(i: number, paso: -1 | 1): void {
    const j = i + paso;
    const lista = [...this.vistas()];
    if (j < 0 || j >= lista.length) return;
    [lista[i], lista[j]] = [lista[j]!, lista[i]!];
    this.vistas.set(lista);
    this.errores.set({});
  }

  elegirEtiqueta(elegido: string): void {
    this.nuevaEtiqueta.set(elegido);
  }

  anadir(): void {
    const t = this.nuevaEtiqueta();
    if (!t || this.propias() >= VISTAS_PROPIAS_MAX) return;
    this.vistas.update(lista => [
      ...lista,
      {
        clave: PREFIJO_VISTA_PROPIA + t,
        tipo: 'etiqueta',
        nombre: t.slice(0, NOMBRE_VISTA_MAX),
        ayuda: '',
        visible: true,
        minutos: null,
        etiqueta: t,
        queFiltra: `Etiqueta «${t}», abiertas o con la IA (lista añadida por el negocio).`,
        propuesta: null,
        requiereTemperatura: false,
      },
    ]);
    this.nuevaEtiqueta.set('');
  }

  quitar(i: number): void {
    this.vistas.update(lista => lista.filter((_, k) => k !== i));
    this.errores.set({});
  }

  elegirOrden(elegido: string): void {
    this.orden.set(elegido as OrdenBandeja);
  }

  alternarFicha(evento: Event): void {
    this.fichaAbierta.set((evento.target as HTMLInputElement).checked);
  }

  descartar(): void {
    const e = this.estado();
    if (e) this.poner(e);
  }

  guardar(): void {
    const entrada = this.entrada();
    const { valor, detalles } = validarEntradaBandeja(entrada);
    if (!valor) {
      this.errores.set(Object.fromEntries(detalles.map(d => [d.campo, d.mensaje])));
      this.notificador.error('Revisa los campos marcados.');
      return;
    }
    this.guardando.set(true);
    this.servicio.guardar(valor).subscribe({
      next: e => {
        this.guardando.set(false);
        this.poner(e);
        this.notificador.exito('Listas guardadas. Las asesoras las verán al recargar Chatwoot.');
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        if (esErrorApi(error) && error.detalles.length > 0) {
          this.errores.set(Object.fromEntries(error.detalles.map(d => [d.campo, d.mensaje])));
        }
        this.notificador.error(error);
      },
    });
  }
}

function entradaDe(vistas: VistaBandeja[], orden: OrdenBandeja, fichaAbierta: boolean): EntradaBandeja {
  return {
    vistas: vistas.map(v => ({ clave: v.clave, nombre: v.nombre, ayuda: v.ayuda, visible: v.visible, minutos: v.tipo === 'espera' ? v.minutos : null })),
    orden,
    fichaAbierta,
  };
}
