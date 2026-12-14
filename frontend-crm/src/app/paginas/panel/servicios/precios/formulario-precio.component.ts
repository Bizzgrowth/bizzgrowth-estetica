import { Component, computed, inject, signal, type WritableSignal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import type { Observable } from 'rxjs';
import type { FormaValor, PrecioServicioVista, ServicioVista, TipoPrecio } from '@bizzgrowth-crm/contratos';
import { CANTIDAD_MAXIMA, FORMAS_VALOR, NOMBRE_FORMA_VALOR, NOMBRE_TIPO_PRECIO, TIPOS_PRECIO, VALOR_MAXIMO_COP, describirLimites } from '@bizzgrowth-crm/contratos';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { hoyNegocio, pesos } from '../../../../core/shared/utilidades/formato';
import { PreciosService } from '../../../../core/shared/services/precios.service';
import { SELECTOR_CRM } from '../../../../core/shared/components/selector';

export interface DatosFormularioPrecio {
  modo: 'crear' | 'editar' | 'nuevo-valor';
  precio?: PrecioServicioVista;
  /** Al crear: el servicio de la regla. Con uno solo (desde su fila en Servicios) no se elige. */
  servicios: Pick<ServicioVista, 'id' | 'codigo' | 'nombre' | 'activo'>[];
}

const SOLO_DIGITOS = /^[1-9]\d*$/;

/** Un entero escrito solo con dígitos, o `null`. «1.500.000», «1500000,5» o «1e6» no son un valor. */
export function leerEntero(texto: string): number | null {
  const limpio = texto.trim();
  if (!SOLO_DIGITOS.test(limpio)) return null;
  const numero = Number(limpio);
  return Number.isSafeInteger(numero) ? numero : null;
}

/**
 * Crear, editar o cambiar desde una fecha el valor de un precio por cantidad
 * o zona de un servicio. Se abre desde «Precios» en Servicios. El
 * valor va en pesos enteros, sin puntos ni decimales: el campo muestra cómo se
 * lee. Editar y «Cambiar valor» piden el motivo, que queda en el historial.
 * La validación que manda es la del servidor.
 */
@Component({
  selector: 'app-formulario-precio',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, MatDialogModule, IconoComponent],
  templateUrl: './formulario-precio.component.html',
  styleUrl: './formulario-precio.component.scss',
})
export class FormularioPrecioComponent {
  private servicio = inject(PreciosService);
  private notificador = inject(NotificadorService);
  private referencia = inject(MatDialogRef<FormularioPrecioComponent, boolean>);
  readonly datos = inject<DatosFormularioPrecio>(MAT_DIALOG_DATA);

  readonly tipos = TIPOS_PRECIO;
  readonly formas = FORMAS_VALOR;
  readonly nombreTipo = NOMBRE_TIPO_PRECIO;
  readonly nombreForma = NOMBRE_FORMA_VALOR;
  readonly maximaCantidad = CANTIDAD_MAXIMA;

  private readonly p = this.datos.precio;
  /** Con un solo servicio posible, ya va elegido y no se pregunta. */
  readonly servicioFijo = this.datos.modo === 'crear' && this.datos.servicios.length === 1 ? this.datos.servicios[0]! : null;
  readonly servicioId = signal(this.p?.servicioId ?? this.servicioFijo?.id ?? '');
  readonly tipo = signal<TipoPrecio>(this.p?.tipo ?? 'por_cantidad');
  readonly cantidadDesde = signal(this.p?.cantidadDesde?.toString() ?? '1');
  readonly cantidadHasta = signal(this.p?.cantidadHasta?.toString() ?? '');
  readonly zona = signal(this.p?.zona ?? '');
  readonly unidad = signal(this.p?.unidad ?? 'unidad');
  readonly valorTexto = signal(this.p && this.datos.modo === 'editar' ? String(this.p.valorCop) : '');
  readonly forma = signal<FormaValor>(this.p?.formaValor ?? 'total');
  readonly vigenteDesde = signal(this.p?.vigenteDesde ?? hoyNegocio());
  readonly vigenteHasta = signal(this.p?.vigenteHasta ?? '');
  readonly nota = signal(this.p?.nota ?? '');
  readonly motivo = signal('');
  readonly desde = signal('');
  readonly guardando = signal(false);
  readonly intento = signal(false);
  private formaTocada = !!this.p;

  readonly titulo =
    this.datos.modo === 'crear' ? 'Agregar precio' : this.datos.modo === 'editar' ? 'Editar precio' : 'Cambiar valor desde una fecha';
  readonly describir = this.p ? `${this.p.servicioNombre} · ${describirLimites(this.p)}` : (this.servicioFijo?.nombre ?? '');

  readonly valor = computed(() => leerEntero(this.valorTexto()));
  readonly valorValido = computed(() => {
    const v = this.valor();
    return v !== null && v >= 1 && v <= VALOR_MAXIMO_COP;
  });
  readonly valorLegible = computed(() => (this.valorValido() ? pesos(this.valor()!) : ''));
  readonly motivoValido = computed(() => this.motivo().trim().length >= 3);

  texto(senal: WritableSignal<string>, evento: Event | string): void {
    senal.set((typeof evento === 'string' ? evento : (evento.target as HTMLInputElement).value));
  }

  elegirTipo(tipo: TipoPrecio): void {
    this.tipo.set(tipo);
    // Por cantidad exacta suele ser el valor total; rango y zona, por unidad.
    if (!this.formaTocada) this.forma.set(tipo === 'por_cantidad' ? 'total' : 'por_unidad');
  }

  elegirForma(forma: FormaValor): void {
    this.formaTocada = true;
    this.forma.set(forma);
  }

  guardar(): void {
    this.intento.set(true);
    if (!this.valorValido()) return;
    if (this.datos.modo !== 'crear' && !this.motivoValido()) return;
    const id = this.p?.id ?? '';
    const valorCop = this.valor()!;
    let peticion: Observable<unknown>;
    if (this.datos.modo === 'nuevo-valor') {
      if (!this.desde()) return;
      peticion = this.servicio.nuevoValor(id, { valorCop, desde: this.desde(), motivo: this.motivo().trim() });
    } else {
      const tipo = this.tipo();
      const regla = {
        tipo,
        cantidadDesde: tipo === 'por_zona' ? null : leerEntero(this.cantidadDesde()),
        cantidadHasta: tipo === 'por_rango' && this.cantidadHasta().trim() ? leerEntero(this.cantidadHasta()) : null,
        zona: tipo === 'por_zona' ? this.zona().trim() : null,
        unidad: this.unidad().trim(),
        valorCop,
        formaValor: this.forma(),
        vigenteDesde: this.vigenteDesde(),
        vigenteHasta: this.vigenteHasta() || null,
        nota: this.nota().trim() || null,
      };
      if (this.datos.modo === 'crear') {
        if (!this.servicioId()) return;
        peticion = this.servicio.crear({ servicioId: this.servicioId(), ...regla });
      } else {
        peticion = this.servicio.editar(id, { ...regla, motivo: this.motivo().trim() });
      }
    }
    this.guardando.set(true);
    peticion.subscribe({
      next: () => {
        this.guardando.set(false);
        this.notificador.exito('Precio guardado.');
        this.referencia.close(true);
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        this.notificador.error(error);
      },
    });
  }

  cancelar(): void {
    this.referencia.close(false);
  }
}
