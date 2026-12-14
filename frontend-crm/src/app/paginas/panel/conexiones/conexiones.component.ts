import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PERMISO_CONEXIONES, type EstadoConexiones } from '@bizzgrowth-crm/contratos';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { InterruptoresComponent } from '../../../core/shared/components/interruptores/interruptores.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { ConectorMetaComponent } from './conector-meta/conector-meta.component';
import { AvisosPlataformaComponent } from './avisos-plataforma/avisos-plataforma.component';
import { ConectorWhatsappComponent } from './conector-whatsapp/conector-whatsapp.component';
import { ConectorCopiaExternaComponent } from './copia-externa/conector-copia-externa.component';
import { ConectorElevenlabsComponent } from './elevenlabs/conector-elevenlabs.component';
import { ConectorGoogleAdsComponent } from './google-ads/conector-google-ads.component';
import { ConectorMercadoPagoComponent } from './mercadopago/conector-mercadopago.component';
import { ConexionesService } from './conexiones.service';
import { EstadoServiciosComponent } from './servicios/estado-servicios.component';

/**
 * `/panel/conexiones`: el módulo «Conexiones». Cada conector es una FILA a todo lo ancho
 * (`fila-conector`: logo, nombre, estado, resumen y acciones a la derecha; la configuración se despliega en la fila),
 * en grupos:
 *  · WhatsApp: API oficial, QR (y otras líneas, si hay), el envío a Meta y quién puede conectar números;
 *  · Chatwoot y la IA: si funcionan la bandeja de las asesoras, la IA de WhatsApp y su servicio (con `panel:ejecutivo`);
 *  · Redes: la app de Meta (paso 1), Facebook e Instagram (paso 2), con el enlace a «Respuestas y reglas»;
 *  · Anuncios: si se guarda de qué anuncio de Facebook o Instagram llegó cada lead (interruptor del negocio) y Google Ads;
 *  · Voz: ElevenLabs (la voz de la IA: su saldo y su aviso);
 *  · Cobros: Mercado Pago (apagado, los enlaces de pago son de prueba);
 *  · Copias y avisos: Google Cloud y los correos que reciben los avisos de la plataforma (162).
 *
 * Solo con `conexiones:administrar`: la guarda de la ruta y el menú lo exigen, igual que la API. Un rol que solo lee ve
 * los estados sin botones que cambien algo.
 */
@Component({
  selector: 'app-conexiones',
  standalone: true,
  imports: [
    RouterLink,
    CabeceraPaginaComponent,
    CargandoMarcaComponent,
    EstadoVacioComponent,
    ConectorWhatsappComponent,
    ConectorMetaComponent,
    ConectorElevenlabsComponent,
    ConectorMercadoPagoComponent,
    ConectorGoogleAdsComponent,
    ConectorCopiaExternaComponent,
    AvisosPlataformaComponent,
    EstadoServiciosComponent,
    InterruptoresComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './conexiones.component.html',
  styleUrl: './conexiones.component.scss',
})
export class ConexionesComponent {
  private servicio = inject(ConexionesService);
  private sesion = inject(SesionService);

  readonly puedeEditar = puedeEscribir(this.sesion, PERMISO_CONEXIONES);
  /** «Chatwoot y la IA»: su comprobación la da la API con `panel:ejecutivo`. */
  readonly verServicios = this.sesion.puede('panel:ejecutivo');
  /** La ruta de «Respuestas y reglas» de Facebook e Instagram. */
  readonly rutaReglas = '/panel/conexiones/reglas-redes';

  readonly estado = signal<EstadoConexiones | null>(null);
  readonly cargando = signal(true);
  readonly midiendo = signal(false);
  readonly fallo = signal<string | null>(null);

  constructor() {
    this.cargar();
  }

  cargar(fresco = false): void {
    if (fresco) this.midiendo.set(true);
    else if (!this.estado()) this.cargando.set(true);
    this.servicio.leer(fresco).subscribe({
      next: e => {
        this.estado.set(e);
        this.fallo.set(null);
        this.cargando.set(false);
        this.midiendo.set(false);
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.midiendo.set(false);
        if (!this.estado()) this.fallo.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar las conexiones.');
      },
    });
  }

  actualizar(e: EstadoConexiones): void {
    this.estado.set(e);
  }
}
