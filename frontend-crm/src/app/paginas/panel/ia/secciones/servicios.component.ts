import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PuedeAbrirPipe } from '../../../../core/shared/pipes/puede-abrir.pipe';
import {
  LIMITES_IA,
  SERVICIOS_OBLIGATORIOS_IA,
  type ElementoEfectivoIa,
  type ServicioEfectivoIa,
  type ServicioIa,
} from '@bizzgrowth-crm/contratos';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { ModoIaComponent, PieEdicionIaComponent, SoloLecturaIaComponent } from '../comun/avisos-ia.component';
import { CampoTextoIaComponent } from '../comun/campo-texto-ia.component';
import { MaestroDetalleIaComponent } from '../comun/maestro-detalle-ia.component';
import { EditorLista } from '../comun/editores';
import { aTri, deTri, siNo } from '../comun/triestado';
import { IaApi } from '../ia-api';
import { IaEstado } from '../ia-estado.service';
import { claveDesde } from '../vistas-ia';
import { SELECTOR_CRM } from '../../../../core/shared/components/selector';

const VACIO = (): ServicioIa => ({
  nombre: null,
  cuandoAplica: null,
  queHace: null,
  responsable: null,
  etiqueta: null,
  mensajeCliente: null,
  sigueAtendiendo: null,
  pasaAPersona: null,
  urgente: null,
  registra: null,
  pideDatos: null,
  palabrasClave: null,
});

const NOMBRES: Record<string, string> = {
  clave: 'Clave',
  nombre: 'Nombre',
  cuandoAplica: 'Cuándo aplica',
  queHace: 'Qué hace la IA',
  responsable: 'A quién avisa',
  etiqueta: 'Etiqueta',
  mensajeCliente: 'Qué le dice al cliente',
  palabrasClave: 'Palabras clave',
  activo: 'Activo',
};

/**
 * Protocolos de la IA, sus «skills»: comprobante de pago, solicitud de datos, crisis, síntoma,
 * pide persona, queja y los que agregue el negocio. De cada uno: cuándo aplica,
 * qué hace el agente, a quién avisa, qué etiqueta pone y qué le dice a la
 * cliente. El agente los consulta en vivo; aplican al publicar.
 */
@Component({
  selector: 'app-servicios-ia',
  standalone: true,
  imports: [MaestroDetalleIaComponent, SELECTOR_CRM,
    RouterLink,
    PuedeAbrirPipe,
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
  templateUrl: './servicios.component.html',
})
export class ServiciosIaComponent {
  private api = inject(IaApi);
  private estado = inject(IaEstado);

  readonly editor = new EditorLista('servicio', VACIO, NOMBRES, 'Protocolos de la IA');
  readonly limites = LIMITES_IA;
  readonly aTri = aTri;
  readonly siNo = siNo;

  /** Responsables del borrador, para «a quién avisa». */
  readonly responsables = signal<{ clave: string; nombre: string }[]>([]);

  readonly porDefecto = computed<ServicioEfectivoIa | null>(() => this.editor.elegido()?.porDefecto ?? null);
  readonly obligatorio = computed(() => SERVICIOS_OBLIGATORIOS_IA.includes(this.editor.edicion()?.clave ?? ''));
  readonly lleno = computed(() => this.editor.items().length >= LIMITES_IA.servicios.max);

  constructor() {
    this.api.lista('responsable').subscribe({
      next: lista => {
        this.responsables.set(lista.items.map(i => ({ clave: i.clave, nombre: i.efectivo.nombre })));
        this.estado.responsables.set(lista.items.map(i => i.clave));
      },
      error: () => undefined,
    });
  }

  esObligatorio(clave: string): boolean {
    return SERVICIOS_OBLIGATORIOS_IA.includes(clave);
  }

  nombreResponsable(clave: string | null): string {
    if (!clave) return 'nadie';
    return this.responsables().find(r => r.clave === clave)?.nombre ?? clave;
  }

  origen(item: ElementoEfectivoIa<'servicio'>): string {
    return item.origen === 'por_defecto' ? 'Por defecto' : item.origen === 'editado' ? 'Editado' : 'Del negocio';
  }

  texto(campo: 'nombre' | 'cuandoAplica' | 'queHace' | 'mensajeCliente' | 'etiqueta', valor: string): void {
    this.editor.editar({ [campo]: valor });
    const e = this.editor.edicion();
    if (campo === 'nombre' && e?.nuevo) this.editor.fijarClave(claveDesde(valor));
  }

  defecto(campo: keyof ServicioEfectivoIa): string | null {
    const v = this.porDefecto()?.[campo];
    return typeof v === 'string' ? v : null;
  }

  elegirResponsable(valor: string): void {
    this.editor.editar({ responsable: valor || null });
  }

  tri(campo: 'sigueAtendiendo' | 'pasaAPersona' | 'urgente' | 'pideDatos', elegido: string): void {
    this.editor.editar({ [campo]: deTri(elegido) });
  }

  elegirRegistra(elegido: string): void {
    this.editor.editar({ registra: elegido === 'solicitud_datos' ? 'solicitud_datos' : null });
  }

  palabras(evento: Event): void {
    const lista = (evento.target as HTMLInputElement).value
      .split(',')
      .map(p => p.trim())
      .filter(Boolean);
    this.editor.editar({ palabrasClave: lista.length ? lista : null });
  }

  palabrasTexto(): string {
    return (this.editor.edicion()?.datos.palabrasClave ?? []).join(', ');
  }

  activo(evento: Event): void {
    this.editor.fijarActivo((evento.target as HTMLInputElement).checked);
  }

  agregar(): void {
    this.editor.nuevo();
  }
}
