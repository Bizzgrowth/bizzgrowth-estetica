import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { NOMBRE_ESTADO_DOCUMENTO, NOMBRE_TIPO_PERSONA, type DocumentoVista, type EnvioChatDocumento } from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi, esNoEncontrado } from '../../../core/shared/services/api.service';
import { DocumentalService } from '../../../core/shared/services/documental.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';
import { EnvioChatFichaComponent } from './envio-chat-ficha.component';
import { TONO_ESTADO_DOCUMENTO, fechaDocumento, lecturaTextoEnFicha } from './estado-documento';

const NOMBRE_ORIGEN: Readonly<Record<DocumentoVista['origen'], string>> = {
  repositorio_propio: 'Repositorio del negocio',
  documenti: 'Documenti',
};

/**
 * La ficha de un documento (`/panel/documentos/:id`): sus datos, su vigencia, las personas y la descarga. A ella llevan
 * las fuentes de «Preguntar a la IA». La API comprueba la categoría (matriz rol ↔ categoría) y deja «ver» en el log; sin
 * acceso, 403 y aquí el aviso.
 */
@Component({
  selector: 'app-ficha-documento',
  standalone: true,
  imports: [
    MatButtonModule,
    RouterLink,
    BadgeEstadoComponent,
    CabeceraPaginaComponent,
    CargandoMarcaComponent,
    EstadoVacioComponent,
    IconoComponent,
    EnvioChatFichaComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './ficha-documento.component.scss',
  template: `
    @if (documento(); as d) {
      <app-cabecera-pagina [titulo]="d.titulo" [descripcion]="d.categoriaNombre">
        <a matButton routerLink="/panel/documentos" data-volver><span class="boton"><app-icono nombre="volver" [tamanoIcono]="18" />Documentos</span></a>
        @if (d.archivo) {
          <button matButton="filled" type="button" data-descargar [disabled]="descargando()" (click)="descargar(d)">
            <span class="boton"><app-icono nombre="descargar" [tamanoIcono]="18" />Descargar</span>
          </button>
        }
      </app-cabecera-pagina>
      <section class="crm-tarjeta ficha" aria-label="Datos del documento" data-ficha-documento>
        <dl class="ficha__datos">
          <div class="ficha__dato">
            <dt>Vigencia</dt>
            <dd><app-badge-estado [tonoBadge]="tonoEstado[d.estado]" [etiqueta]="nombreEstado[d.estado]" /></dd>
          </div>
          <div class="ficha__dato">
            <dt>Vence</dt>
            <dd class="crm-cifra">{{ fecha(d.fechaVencimiento) }}</dd>
          </div>
          <div class="ficha__dato">
            <dt>Expedición</dt>
            <dd class="crm-cifra">{{ fecha(d.fechaExpedicion) }}</dd>
          </div>
          <div class="ficha__dato">
            <dt>Origen</dt>
            <dd>{{ nombreOrigen[d.origen] }}</dd>
          </div>
          @if (d.referenciaExterna) {
            <div class="ficha__dato">
              <dt>Referencia</dt>
              <dd data-referencia>{{ d.referenciaExterna }}{{ d.negocio ? ' (no se guarda el contenido)' : '' }}</dd>
            </div>
          }
          @if (d.archivo) {
            <div class="ficha__dato">
              <dt>Archivo</dt>
              <dd>{{ d.archivo.nombre }} · {{ tamano(d.archivo.tamanoBytes) }}</dd>
            </div>
            @if (lecturaTexto(d); as lectura) {
              <div class="ficha__dato ficha__dato--ancho">
                <dt>Texto del archivo</dt>
                <dd data-lectura-texto [attr.data-estado]="d.lecturaTexto">{{ lectura }}</dd>
              </div>
            }
          }
          <div class="ficha__dato">
            <dt>Personas</dt>
            <dd>{{ personas(d) }}</dd>
          </div>
          <div class="ficha__dato">
            <dt>Cargado</dt>
            <dd>{{ cargado(d) }}</dd>
          </div>
          @if (d.descripcion) {
            <div class="ficha__dato ficha__dato--ancho">
              <dt>Descripción</dt>
              <dd>{{ d.descripcion }}</dd>
            </div>
          }
        </dl>
      </section>
      @if (d.archivo && !d.negocio && !d.anulado) {
        <app-envio-chat-ficha [documento]="d" (cambio)="alCambiarEnvio(d, $event)" />
      }
    } @else if (noDisponible()) {
      <app-cabecera-pagina titulo="Documento" />
      <app-estado-vacio
        icono="buscar"
        titulo="No encontramos este documento"
        descripcion="No está entre los que puedes ver o ya no existe."
        textoAccion="Volver a Documentos"
        (accion)="volver()"
        data-documento-no-disponible
      />
    } @else if (error(); as e) {
      <app-cabecera-pagina titulo="Documento" />
      <app-estado-vacio icono="error" variante="error" titulo="No pudimos abrir el documento" [descripcion]="e" textoAccion="Volver a Documentos" (accion)="volver()" />
    } @else {
      <app-cargando-marca texto="Abriendo el documento…" />
    }
  `,
})
export class FichaDocumentoComponent {
  private servicio = inject(DocumentalService);
  private notificador = inject(NotificadorService);
  private ruta = inject(ActivatedRoute);

  readonly tonoEstado = TONO_ESTADO_DOCUMENTO;
  readonly nombreEstado = NOMBRE_ESTADO_DOCUMENTO;
  readonly nombreOrigen = NOMBRE_ORIGEN;
  readonly documento = signal<DocumentoVista | null>(null);
  readonly error = signal<string | null>(null);
  /** La API dijo 404: el documento no está entre los que esta persona ve, o ya no existe. No es una caída. */
  readonly noDisponible = signal(false);
  readonly descargando = signal(false);

  constructor() {
    this.ruta.paramMap.subscribe(p => this.cargar(p.get('id') ?? ''));
  }

  private cargar(id: string): void {
    this.documento.set(null);
    this.error.set(null);
    this.noDisponible.set(false);
    this.servicio.documento(id).subscribe({
      next: d => this.documento.set(d),
      error: (e: unknown) => {
        if (esNoEncontrado(e)) this.noDisponible.set(true);
        else this.error.set(esErrorApi(e) ? e.mensaje : 'Vuelve a intentarlo en un momento.');
      },
    });
  }

  fecha(dia: string | null): string {
    return fechaDocumento(dia);
  }

  readonly lecturaTexto = lecturaTextoEnFicha;

  tamano(bytes: number): string {
    return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  personas(d: DocumentoVista): string {
    if (d.personas.length === 0) return '—';
    return d.personas.map(p => (p.tipo === 'cliente' ? 'Cliente (ficha del CRM)' : `${p.nombre} (${NOMBRE_TIPO_PERSONA[p.tipo]})`)).join(', ');
  }

  cargado(d: DocumentoVista): string {
    return `${fechaHoraNegocio(d.creadoEn)}${d.creadoPor ? ` · ${d.creadoPor}` : ''}`;
  }

  /** La marca de la IA cambió en «Enviar por chat»: la ficha se queda con lo guardado. */
  alCambiarEnvio(d: DocumentoVista, envioChat: EnvioChatDocumento): void {
    this.documento.set({ ...d, envioChat });
  }

  volver(): void {
    history.back();
  }

  descargar(d: DocumentoVista): void {
    if (!d.archivo || this.descargando()) return;
    this.descargando.set(true);
    this.servicio.descargar(d.id).subscribe({
      next: blob => {
        this.descargando.set(false);
        const enlace = document.createElement('a');
        enlace.href = URL.createObjectURL(blob);
        enlace.download = d.archivo?.nombre ?? 'documento';
        enlace.click();
        setTimeout(() => URL.revokeObjectURL(enlace.href), 10_000);
      },
      error: (e: unknown) => {
        this.descargando.set(false);
        this.notificador.error(e, 'No pudimos descargar el documento.');
      },
    });
  }
}
