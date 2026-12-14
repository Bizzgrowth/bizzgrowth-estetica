import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import type { EstadoSla, LeadVista, LineaConversacion, NivelLead, ResumenConversacionesVista, TarjetaLead } from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { GestionesComponent } from '../../../core/shared/components/gestiones/gestiones.component';
import { TareasContactoComponent } from '../../../core/shared/components/tareas-contacto/tareas-contacto.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { LineasWhatsappComponent } from '../../../core/shared/components/lineas-whatsapp/lineas-whatsapp.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ScoringService } from '../../../core/shared/services/scoring.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { ConversacionesPersonaComponent } from '../whatsapp/conversaciones-persona.component';
import {
  ETIQUETA_CANAL,
  ETIQUETA_ESTADO_LEAD,
  ETIQUETA_TIEMPO_RESPUESTA,
  telefonoLegible,
} from '../../../core/shared/utilidades/formato';
import { nombreCampana, nombreOrigen } from './origen-lead';
import { AsignarLeadComponent, type DatosAsignarLead, type ResultadoAsignarLead } from './asignar-lead.component';
import { EditarLeadComponent, type DatosEditarLead } from './editar-lead.component';
import { PipelineLeadComponent } from './pipeline-lead.component';
import { ZONA } from '../../../core/shared/utilidades/formato';

export interface DatosFichaLead {
  lead: LeadVista;
  puedeConvertir: boolean;
  /**
   * Modo pipeline: la ficha se abre desde una tarjeta de la vista «Por
   * temperatura» de Leads y suma el detalle del puntaje y las acciones del
   * tablero. Sin esto, la ficha es la de siempre (vista «Lista»).
   */
  pipeline?: { tarjeta: TarjetaLead };
}

/**
 * Lo que la ficha le pide a quien la abrió al cerrarse. `actualizado`: algo
 * cambió (temperatura, primera respuesta) y hay que recargar la lista.
 */
export type AccionFichaLead = 'convertir' | 'pasar_cliente' | 'eliminar' | 'actualizado' | undefined;

const NIVELES: { valor: NivelLead; texto: string }[] = [
  { valor: 'caliente', texto: 'Caliente' },
  { valor: 'tibio', texto: 'Tibio' },
  { valor: 'frio', texto: 'Frío' },
];

/**
 * Ficha del lead en panel lateral.
 *
 * Antes las filas de leads no llevaban a ningún sitio: se veía el nombre y el
 * teléfono, y para saber algo más había que adivinarlo. Aquí se reúne lo que
 * hay de esa persona —cómo llegó, qué escribió, en qué estado está— y los dos
 * caminos que tiene: convertirla en cliente o mirarla en la vista «Por
 * temperatura» de Leads.
 *
 * Desde esa vista (modo `pipeline`) es el CRUD de la tarjeta:
 * por qué está en ese orden, cambiar la temperatura con motivo (la
 * alternativa al arrastre, que no se puede hacer con teclado ni en el
 * celular), «Ya le respondí», convertir y eliminar. Cada acción con su
 * permiso de siempre; convertir y eliminar los resuelve quien abrió la ficha,
 * con los mismos diálogos que en Leads.
 */
@Component({
  selector: 'app-ficha-lead',
  standalone: true,
  imports: [
    FormsModule,
    MatButtonModule,
    MatDialogModule,
    TranslateModule,
    BadgeEstadoComponent,
    ConversacionesPersonaComponent,
    GestionesComponent,
    TareasContactoComponent,
    IconoComponent,
    LineasWhatsappComponent,
    PipelineLeadComponent,
  ],
  templateUrl: './ficha-lead.component.html',
  styleUrl: './ficha-lead.component.scss',
})
export class FichaLeadComponent {
  private referencia = inject(MatDialogRef<FichaLeadComponent, AccionFichaLead>);
  private router = inject(Router);
  private traductor = inject(TranslateService);
  private sesion = inject(SesionService);
  private scoring = inject(ScoringService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);
  readonly datos = inject<DatosFichaLead>(MAT_DIALOG_DATA);

  // editar, asignar y mover desde la ficha. Leads es un módulo (un permiso); AUDITORÍA solo mira.
  readonly puedeEditar = puedeEscribir(this.sesion, 'lead:leer');
  /** «Pipeline» de la ficha: con el módulo Pipeline se ve; mover, si además no es de solo lectura. */
  readonly verPipeline = this.sesion.puede('pipeline:leer');
  readonly puedeMoverPipeline = puedeEscribir(this.sesion, 'pipeline:leer');
  /** Lo que se cambió desde la ficha (edición o asesora); se ve al instante y la lista se recarga al cerrar. */
  readonly leadActual = signal<LeadVista>(this.datos.lead);
  private huboCambios = false;

  /** Llamadas del contact center a este lead. */
  readonly verGestiones = this.sesion.puede('lead:leer');

  /** Conversaciones de WhatsApp leídas de Chatwoot (frente A, demo). */
  readonly verConversaciones = this.sesion.puede('lead:leer');

  // Modo pipeline: todo con el permiso de Leads; borrar es solo de la administración.
  readonly puedeReclasificar = puedeEscribir(this.sesion, 'lead:leer');
  readonly puedeResponder = puedeEscribir(this.sesion, 'lead:leer');
  readonly puedeEliminar = puedeEscribir(this.sesion, 'lead:eliminar');
  /** «Pasar a cliente» crea clientes: además de Leads, hace falta el módulo Clientes. */
  readonly puedePasarCliente = puedeEscribir(this.sesion, 'cliente:leer');

  readonly niveles = NIVELES;
  readonly nivelNuevo = signal<NivelLead | null>(null);
  readonly motivo = signal('');
  readonly intentoCambiar = signal(false);
  readonly ocupado = signal(false);

  /** El motivo va entre 3 y 300 caracteres, como exige la API. */
  readonly errorMotivo = computed(() => {
    const largo = this.motivo().trim().length;
    if (largo > 300) return 'Máximo 300 caracteres.';
    if (this.intentoCambiar() && largo < 3) return 'Cuenta en pocas palabras por qué (mínimo 3 caracteres).';
    return '';
  });

  get lead(): LeadVista {
    return this.leadActual();
  }

  /** El lead tiene conversación de WhatsApp (la lista la trae): su asesora se asigna en Chatwoot. */
  conConversacion(): boolean {
    const conversacion = (this.datos.lead as LeadVista & { conversacion?: unknown }).conversacion;
    return conversacion !== undefined && conversacion !== null;
  }

  /** las líneas de WhatsApp por las que escribió (las trae la lista con su conversación). */
  readonly lineas: LineaConversacion[] =
    (this.datos.lead as LeadVista & { conversacion?: ResumenConversacionesVista | null }).conversacion?.lineas ?? [];

  /** La asesora que se ve: la de la tarjeta del tablero o la del lead. */
  asesora(): string {
    return this.lead.asignadoA?.nombre ?? this.tarjeta?.asignadoA?.nombre ?? 'Sin asignar';
  }

  editar(): void {
    this.dialogo
      .open<EditarLeadComponent, DatosEditarLead, LeadVista>(EditarLeadComponent, { data: { lead: this.lead }, width: '40rem', maxWidth: '96vw' })
      .afterClosed()
      .subscribe(editado => {
        if (!editado) return;
        this.leadActual.set({ ...this.lead, ...editado });
        this.huboCambios = true;
      });
  }

  asignar(): void {
    const lead = this.lead;
    this.dialogo
      .open<AsignarLeadComponent, DatosAsignarLead, ResultadoAsignarLead>(AsignarLeadComponent, {
        data: { lead: { id: lead.id, nombre: lead.nombre, asignadoA: lead.asignadoA ?? this.tarjeta?.asignadoA ?? null }, conConversacion: this.conConversacion() },
        width: '28rem',
        maxWidth: '94vw',
      })
      .afterClosed()
      .subscribe(resultado => {
        if (!resultado) return;
        this.leadActual.set({ ...this.lead, asignadoA: resultado.asignadoA });
        this.huboCambios = true;
      });
  }

  /** Se movió de etapa desde la ficha. */
  movidoEnPipeline(): void {
    this.huboCambios = true;
  }

  get tarjeta(): TarjetaLead | null {
    return this.datos.pipeline?.tarjeta ?? null;
  }

  telefono(valor: string): string {
    return telefonoLegible(valor);
  }

  etiquetaEstado(estado: string): string {
    return ETIQUETA_ESTADO_LEAD[estado] ?? estado;
  }

  etiquetaCanal(canal: string): string {
    return ETIQUETA_CANAL[canal] ?? canal;
  }

  /** Texto del tiempo de respuesta (mapa único de `formato.ts`). */
  etiquetaPlazo(sla: EstadoSla): string {
    return ETIQUETA_TIEMPO_RESPUESTA[sla] ?? sla;
  }

  etiquetaNivel(nivel: NivelLead): string {
    return NIVELES.find(n => n.valor === nivel)?.texto ?? nivel;
  }

  /**
   * puesta a mano (quién, dónde y cuándo). se puede volver a cambiar aquí: la última decisión de una
   * persona manda, la tome en Chatwoot o en el CRM.
   */
  ayudaFijada(tarjeta: TarjetaLead): string {
    const fijada = tarjeta.temperaturaFijada;
    if (!fijada) return '';
    const fecha = new Date(fijada.en);
    const donde = `PIPELINE.FIJADA_DONDE_${String(fijada.vista ?? 'ficha_chatwoot').toUpperCase()}`;
    return String(
      this.traductor.instant('PIPELINE.FIJADA_AYUDA', {
        por: fijada.por || String(this.traductor.instant('PIPELINE.FIJADA_ALGUIEN')),
        fecha: Number.isNaN(fecha.getTime())
          ? ''
          : fecha.toLocaleDateString('es-CO', { timeZone: ZONA, day: 'numeric', month: 'short' }),
        donde: String(this.traductor.instant(donde)),
      }),
    );
  }

  /** «Marcar como cliente» la dejó pendiente porque le faltan datos. */
  ayudaPasoPendiente(tarjeta: TarjetaLead): string {
    const p = tarjeta.pasoClientePendiente;
    if (!p) return '';
    return String(this.traductor.instant('PIPELINE.PASO_PENDIENTE', { etapa: p.etapa ? ` (etapa «${p.etapa}»)` : '', motivo: p.motivo }));
  }

  /** la temperatura puesta a mano vuelve a ser automática. */
  volverAAutomatica(): void {
    const tarjeta = this.tarjeta;
    if (!tarjeta || !tarjeta.temperaturaFijada || this.ocupado()) return;
    this.ocupado.set(true);
    this.scoring.volverAAutomatica(tarjeta.leadId).subscribe({
      next: () => {
        this.ocupado.set(false);
        this.notificador.exito(`La temperatura de ${tarjeta.nombre} vuelve a ser automática.`);
        this.referencia.close('actualizado');
      },
      error: (error: unknown) => {
        this.ocupado.set(false);
        this.notificador.error(error);
      },
    });
  }

  /**
   * El origen se escribe en el primer contacto y ya no cambia.
   * Con los mismos rótulos que la tarjeta de la lista (`origen-lead.ts`): antes
   * aquí salía el código crudo («meta_ads · promo-septiembre»).
   */
  origen(): string {
    const lead = this.lead;
    if (lead.utmOrigen === 'organico') return String(this.traductor.instant('LEADS.ORIGEN_ORGANICO'));
    const origen = nombreOrigen(lead.utmOrigen);
    return lead.utmCampana ? `${origen} · ${nombreCampana(lead.utmCampana)}` : origen;
  }

  /** Cambiar la temperatura a mano, con motivo: queda registrado quién y por qué. */
  cambiarTemperatura(): void {
    const tarjeta = this.tarjeta;
    const nivel = this.nivelNuevo();
    this.intentoCambiar.set(true);
    if (!tarjeta || !nivel || nivel === tarjeta.nivel || this.errorMotivo() || this.ocupado()) return;
    this.ocupado.set(true);
    this.scoring.reclasificar(tarjeta.leadId, nivel, this.motivo().trim()).subscribe({
      next: () => {
        this.ocupado.set(false);
        this.notificador.exito(`${tarjeta.nombre} pasó a ${this.etiquetaNivel(nivel)}.`);
        this.referencia.close('actualizado');
      },
      error: (error: unknown) => {
        this.ocupado.set(false);
        this.notificador.error(error);
      },
    });
  }

  /** Detiene el reloj del plazo de primera respuesta. */
  marcarRespondido(): void {
    const tarjeta = this.tarjeta;
    if (!tarjeta || this.ocupado()) return;
    this.ocupado.set(true);
    this.scoring.marcarRespondido(tarjeta.leadId).subscribe({
      next: () => {
        this.ocupado.set(false);
        this.notificador.exito('Listo: quedó registrada la primera respuesta.');
        this.referencia.close('actualizado');
      },
      error: (error: unknown) => {
        this.ocupado.set(false);
        this.notificador.error(error);
      },
    });
  }

  /** A la vista «Por temperatura» de Leads (antes la página «Pipeline»). */
  irAPorTemperatura(): void {
    this.referencia.close();
    void this.router.navigate(['/panel/leads'], { queryParams: { vista: 'temperatura' } });
  }

  convertir(): void {
    this.referencia.close('convertir');
  }

  /** con los datos que ya tiene, sin formulario (lo resuelve Leads, como convertir). */
  pasarCliente(): void {
    this.referencia.close('pasar_cliente');
  }

  eliminar(): void {
    this.referencia.close('eliminar');
  }

  cerrar(): void {
    this.referencia.close(this.huboCambios ? 'actualizado' : undefined);
  }
}
