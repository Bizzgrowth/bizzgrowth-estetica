import { ChangeDetectionStrategy, Component, computed } from '@angular/core';
import {
  esDatoAgendarFijo,
  LIMITES_IA,
  TIPOS_VALIDACION_DATO,
  type DatoAgendarEfectivoIa,
  type DatoAgendarIa,
  type TipoValidacionDato,
  type ValidacionDatoIa,
} from '@bizzgrowth-crm/contratos';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { MaestroDetalleIaComponent } from '../comun/maestro-detalle-ia.component';
import { ModoIaComponent, PieEdicionIaComponent, SoloLecturaIaComponent } from '../comun/avisos-ia.component';
import { CampoTextoIaComponent } from '../comun/campo-texto-ia.component';
import { EditorLista } from '../comun/editores';
import { claveDesde } from '../vistas-ia';

const VACIO = (): DatoAgendarIa => ({ etiqueta: null, descripcion: null, validacion: null, exigidoPara: null });
const VALIDACION_NUEVA: ValidacionDatoIa = { tipo: 'texto', min: null, max: null, opciones: null, mensaje: null };

export const NOMBRE_VALIDACION: Record<TipoValidacionDato, string> = {
  texto: 'Texto libre',
  entero: 'Número entero',
  opcion: 'Una opción de una lista',
  documento: 'Número de documento de identidad',
  fecha: 'Fecha (de hoy en adelante)',
  hora: 'Hora',
};


/** Qué se exige, en palabras: «Para apartar y para pasar a una persona». */
export function exigidoTexto(e: { apartar: boolean; traspaso: boolean }): string {
  if (e.apartar && e.traspaso) return 'Para apartar y para pasar a una persona';
  if (e.apartar) return 'Solo para apartar un cupo';
  if (e.traspaso) return 'Solo para pasar a una persona';
  return 'No se exige';
}

/**
 * Datos para agendar: lo que la IA pide antes de apartar un cupo o de pasar la conversación a una persona. Es la única
 * lista: el CRM la usa para saber qué falta en la ficha y el agente la recibe al publicar. Los fijos (los que se
 * necesitan para crear al cliente, la edad y el servicio) se redactan pero no se quitan ni dejan de exigirse; la
 * negocio suma los suyos, los ordena y elige para qué se exige cada uno. El día y la hora no van: los trae el cupo.
 * Lista y detalle lado a lado (`app-maestro-detalle-ia`).
 */
@Component({
  selector: 'app-datos-agendar-ia',
  standalone: true,
  imports: [
    MaestroDetalleIaComponent,
    CabeceraPaginaComponent,
    CargandoMarcaComponent,
    EstadoVacioComponent,
    IconoComponent,
    CampoTextoIaComponent,
    ModoIaComponent,
    PieEdicionIaComponent,
    SoloLecturaIaComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  templateUrl: './datos-agendar.component.html',
})
export class DatosAgendarIaComponent {
  readonly editor = new EditorLista(
    'dato_agendar',
    VACIO,
    { etiqueta: 'Nombre del dato', descripcion: 'Descripción para la IA', validacion: 'Validación', exigidoPara: 'Para qué se exige', clave: 'Clave', activo: 'Se pide' },
    'Datos para agendar',
  );

  readonly limites = LIMITES_IA;
  readonly tipos = TIPOS_VALIDACION_DATO;
  readonly nombreValidacion = NOMBRE_VALIDACION;
  readonly exigidoTexto = exigidoTexto;
  readonly esFijo = esDatoAgendarFijo;

  readonly porDefecto = computed<DatoAgendarEfectivoIa | null>(() => this.editor.elegido()?.porDefecto ?? null);
  readonly lleno = computed(() => this.editor.items().length >= LIMITES_IA.datosAgendar.max);
  /** El dato abierto es fijo: no se quita ni deja de exigirse. */
  readonly fijoAbierto = computed(() => {
    const e = this.editor.edicion();
    return !!e && !e.nuevo && esDatoAgendarFijo(e.clave);
  });

  /** La validación que se ve: la propia de la fila o, si está en blanco, la por defecto. */
  readonly validacion = computed<ValidacionDatoIa>(() => this.editor.edicion()?.datos.validacion ?? this.porDefecto()?.validacion ?? VALIDACION_NUEVA);
  readonly exigido = computed(() =>
    this.fijoAbierto()
      ? { apartar: true, traspaso: true }
      : (this.editor.edicion()?.datos.exigidoPara ?? this.porDefecto()?.exigidoPara ?? { apartar: true, traspaso: true }),
  );
  readonly validacionPropia = computed(() => this.editor.edicion()?.datos.validacion != null);

  etiqueta(valor: string): void {
    this.editor.editar({ etiqueta: valor });
    if (this.editor.edicion()?.nuevo) this.editor.fijarClave(claveDesde(valor, true));
  }

  agregar(): void {
    this.editor.nuevo({ validacion: { ...VALIDACION_NUEVA }, exigidoPara: { apartar: true, traspaso: true } });
  }

  cambiarValidacion(cambio: Partial<ValidacionDatoIa>): void {
    this.editor.editar({ validacion: { ...this.validacion(), ...cambio } });
  }

  tipoValidacion(evento: Event): void {
    const tipo = (evento.target as HTMLSelectElement).value as TipoValidacionDato;
    this.cambiarValidacion({ tipo, opciones: tipo === 'opcion' ? (this.validacion().opciones ?? []) : null, min: null, max: null });
  }

  numeroValidacion(campo: 'min' | 'max', evento: Event): void {
    const texto = (evento.target as HTMLInputElement).value.trim();
    this.cambiarValidacion({ [campo]: texto === '' ? null : Number(texto) });
  }

  opciones(evento: Event): void {
    const lista = (evento.target as HTMLInputElement).value
      .split(',')
      .map(o => o.trim())
      .filter(Boolean);
    this.cambiarValidacion({ opciones: lista.length ? lista : null });
  }

  exigir(campo: 'apartar' | 'traspaso', evento: Event): void {
    this.editor.editar({ exigidoPara: { ...this.exigido(), [campo]: (evento.target as HTMLInputElement).checked } });
  }

  rotuloMin(): string {
    return this.validacion().tipo === 'entero' ? 'Valor mínimo' : 'Largo mínimo (caracteres)';
  }

  rotuloMax(): string {
    return this.validacion().tipo === 'entero' ? 'Valor máximo' : 'Largo máximo (caracteres)';
  }

  conRango(): boolean {
    return this.validacion().tipo === 'entero' || this.validacion().tipo === 'texto';
  }
}
