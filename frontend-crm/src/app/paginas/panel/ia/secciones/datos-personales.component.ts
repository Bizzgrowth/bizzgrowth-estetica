import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import {
  ESTADOS_SOLICITUD_DATOS,
  ETIQUETAS_TIPO_SOLICITUD_DATOS,
  LIMITES_IA,
  TIPOS_SOLICITUD_DATOS,
  TRANSICIONES_SOLICITUD_DATOS,
  textoAvisoDatosIa,
  type DatosPersonalesIa,
  type EstadoSolicitudDatos,
  type SolicitudDatosVista,
  type TipoSolicitudDatos,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { fechaNegocio, fechaHoraNegocio } from '../../../../core/shared/utilidades/formato';
import { ModoIaComponent, PieEdicionIaComponent } from '../comun/avisos-ia.component';
import { CampoTextoIaComponent } from '../comun/campo-texto-ia.component';
import { MaestroDetalleIaComponent } from '../comun/maestro-detalle-ia.component';
import { EditorSeccion } from '../comun/editores';
import { IaApi } from '../ia-api';
import { IaEstado } from '../ia-estado.service';
import { SELECTOR_CRM } from '../../../../core/shared/components/selector';

export const NOMBRE_ESTADO_SOLICITUD: Record<EstadoSolicitudDatos, string> = {
  recibida: 'Recibida',
  en_tramite: 'En trámite',
  respondida: 'Respondida',
};

/**
 * Datos personales: el plazo de respuesta que fija la
 * negocio (con borrador) y la bandeja de solicitudes de
 * datos personales, que se ve y se atiende aquí. Todo con el permiso del
 * módulo, `ia:gestionar` (sin permisos por sección).
 */
@Component({
  selector: 'app-datos-personales-ia',
  standalone: true,
  imports: [MaestroDetalleIaComponent, SELECTOR_CRM, AyudaComponent, CabeceraPaginaComponent, IconoComponent, ModoIaComponent, PieEdicionIaComponent, CampoTextoIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  templateUrl: './datos-personales.component.html',
})
export class DatosPersonalesIaComponent {
  private api = inject(IaApi);
  private notificador = inject(NotificadorService);
  readonly permisos = inject(IaEstado).permisos;

  /** El plazo de respuesta y el aviso de tratamiento de datos con el enlace de la política, con borrador. */
  readonly plazo = new EditorSeccion(
    'datosPersonales',
    (): DatosPersonalesIa => ({ plazoRespuestaDiasHabiles: null, avisoDatos: null, enlacePolitica: null, contactoPrivacidad: null }),
    { plazoRespuestaDiasHabiles: 'Plazo de respuesta', avisoDatos: 'Aviso de tratamiento de datos', enlacePolitica: 'Enlace de la política de datos', contactoPrivacidad: 'Contacto de privacidad' },
    'Plazo de respuesta y aviso de datos',
  );

  readonly limitesPlazo = LIMITES_IA.plazoRespuestaDiasHabiles;
  readonly limitesAviso = LIMITES_IA.avisoDatos;
  readonly limitesEnlace = LIMITES_IA.enlacePolitica;
  readonly limitesContacto = LIMITES_IA.contactoPrivacidad;
  /** el aviso tal como lo manda el asistente (lo escrito o, vacío, lo de siempre). */
  readonly vistaAviso = computed(() => textoAvisoDatosIa(this.plazo.valor()));
  readonly limitesNota = LIMITES_IA.notaCierreSolicitud;
  readonly estados = ESTADOS_SOLICITUD_DATOS;
  readonly tipos = TIPOS_SOLICITUD_DATOS;
  readonly nombreTipo = ETIQUETAS_TIPO_SOLICITUD_DATOS;
  readonly nombreEstado = NOMBRE_ESTADO_SOLICITUD;
  readonly fecha = fechaNegocio;
  readonly fechaHora = fechaHoraNegocio;

  readonly filtroEstado = signal<EstadoSolicitudDatos | ''>('');
  readonly filtroTipo = signal<TipoSolicitudDatos | ''>('');
  readonly soloVencidas = signal(false);
  readonly solicitudes = signal<SolicitudDatosVista[]>([]);
  readonly conteo = signal({ recibida: 0, en_tramite: 0, respondida: 0, vencidas: 0 });
  readonly siguiente = signal<string | null>(null);
  readonly cargando = signal(true);
  readonly errorBandeja = signal<string | null>(null);
  readonly elegida = signal<SolicitudDatosVista | null>(null);
  readonly nota = signal('');
  readonly cambiando = signal(false);
  readonly errorCambio = signal<string | null>(null);

  readonly siguientes = computed(() => {
    const s = this.elegida();
    return s ? TRANSICIONES_SOLICITUD_DATOS[s.estado] : [];
  });

  constructor() {
    this.cargar();
  }

  cargar(cursor: string | null = null): void {
    this.api.solicitudes({ estado: this.filtroEstado(), tipo: this.filtroTipo(), vencidas: this.soloVencidas(), cursor }).subscribe({
      next: r => {
        this.solicitudes.update(actual => (cursor ? [...actual, ...r.items] : r.items));
        this.conteo.set(r.conteo);
        this.siguiente.set(r.siguiente);
        this.cargando.set(false);
        this.errorBandeja.set(null);
        const e = this.elegida();
        if (e) this.elegida.set(r.items.find(i => i.id === e.id) ?? (cursor ? e : null));
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.errorBandeja.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar las solicitudes. Vuelve a intentarlo en un momento.');
      },
    });
  }

  filtrarEstado(estado: EstadoSolicitudDatos | ''): void {
    this.filtroEstado.set(estado);
    this.soloVencidas.set(false);
    this.cargar();
  }

  filtrarVencidas(): void {
    // «Vencidas» es una pestaña más: no se combina con la de estado.
    this.filtroEstado.set('');
    this.soloVencidas.set(!this.soloVencidas());
    this.cargar();
  }

  filtrarTipo(elegido: string): void {
    this.filtroTipo.set(elegido as TipoSolicitudDatos | '');
    this.cargar();
  }

  elegir(s: SolicitudDatosVista): void {
    this.elegida.set(s);
    this.nota.set(s.notaCierre ?? '');
    this.errorCambio.set(null);
  }

  vencida(s: SolicitudDatosVista): boolean {
    return s.estado !== 'respondida' && s.venceEn !== null && Date.parse(s.venceEn) < Date.now();
  }

  textoVence(s: SolicitudDatosVista): string {
    if (s.estado === 'respondida') return s.respondidaEn ? `Respondida el ${fechaNegocio(s.respondidaEn)}` : 'Respondida';
    if (!s.venceEn) return 'Plazo sin configurar';
    return `${this.vencida(s) ? 'Venció' : 'Vence'} el ${fechaNegocio(s.venceEn)}`;
  }

  textoAccion(estado: EstadoSolicitudDatos): string {
    return estado === 'en_tramite' ? 'Pasar a «en trámite»' : 'Marcar como respondida';
  }

  cambiar(estado: EstadoSolicitudDatos): void {
    const s = this.elegida();
    if (!s || this.cambiando()) return;
    const nota = this.nota().trim();
    if (estado === 'respondida' && (nota.length < this.limitesNota.min || nota.length > this.limitesNota.max)) {
      this.errorCambio.set(`Para marcarla como respondida, escribe la nota de cierre (de ${this.limitesNota.min} a ${this.limitesNota.max} caracteres): qué se respondió y por qué medio.`);
      return;
    }
    this.cambiando.set(true);
    this.errorCambio.set(null);
    this.api.cambiarSolicitud(s.id, estado, nota || null).subscribe({
      next: () => {
        this.cambiando.set(false);
        this.notificador.exito(`Solicitud ${NOMBRE_ESTADO_SOLICITUD[estado].toLowerCase()}.`);
        this.cargar();
      },
      error: (e: unknown) => {
        this.cambiando.set(false);
        this.errorCambio.set(esErrorApi(e) ? e.mensaje : 'No pudimos cambiar el estado. Vuelve a intentarlo en un momento.');
      },
    });
  }

  plazoTexto(): string {
    const v = this.plazo?.valor().plazoRespuestaDiasHabiles;
    return v === null || v === undefined ? '' : String(v);
  }

  /** lo de siempre, para la pista del campo vacío. */
  defectoAviso(): string | null {
    return this.plazo.porDefecto<DatosPersonalesIa>()?.avisoDatos ?? null;
  }

  defectoEnlace(): string | null {
    return this.plazo.porDefecto<DatosPersonalesIa>()?.enlacePolitica ?? null;
  }

  /** vacío = el de siempre (`null`). */
  escribirAviso(campo: 'avisoDatos' | 'enlacePolitica' | 'contactoPrivacidad', evento: Event): void {
    const valor = (evento.target as HTMLInputElement | HTMLTextAreaElement).value;
    this.plazo.editar({ [campo]: valor.trim() ? valor.trim() : null });
  }

  escribirPlazo(evento: Event): void {
    const t = (evento.target as HTMLInputElement).value.trim();
    this.plazo?.editar({ plazoRespuestaDiasHabiles: t === '' ? null : Number(t) });
  }
}
