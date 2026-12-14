import { ChangeDetectionStrategy, Component, OnInit, inject, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import {
  LARGO_CUANDO_IA_MAXIMO,
  NOMBRE_ESTADO_ENLACE,
  type DocumentoVista,
  type EnvioChatDocumento,
  type EnvioDocumentoVista,
  type EstadoEnlaceDocumento,
} from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { DocumentalService } from '../../../core/shared/services/documental.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';
import { EnviarDocumentoComponent } from './enviar-documento.component';

const TONO_ENLACE: Readonly<Record<EstadoEnlaceDocumento, 'exito' | 'neutro' | 'aviso' | 'error'>> = {
  vigente: 'exito',
  vencido: 'neutro',
  usado: 'neutro',
  anulado: 'aviso',
  no_salio: 'error',
};

/**
 * La parte «Enviar por chat» de la ficha de un documento: el botón para enviarlo, si la IA lo puede enviar (y cuándo)
 * y los enlaces enviados con su estado, con «Anular» para el que todavía sirve.
 */
@Component({
  selector: 'app-envio-chat-ficha',
  standalone: true,
  imports: [MatButtonModule, BadgeEstadoComponent, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="crm-tarjeta envio" aria-labelledby="envio-chat-titulo" data-envio-chat-ficha>
      <div class="envio__cabecera">
        <div>
          <h2 class="envio__titulo" id="envio-chat-titulo">Enviar por chat</h2>
          <p class="envio__ayuda">
            @if (documento().envioChat?.permitido) {
              Le llega al cliente en su conversación como un enlace que vence.
            } @else {
              Los documentos de «{{ documento().categoriaNombre }}» no se envían a clientes. Gestión del negocio lo cambia en Documentos › Configuración › Envío por chat.
            }
          </p>
        </div>
        @if (puedeEnviar && documento().envioChat?.permitido) {
          <button matButton="filled" type="button" data-ficha-enviar (click)="enviar()">
            <span class="boton"><app-icono nombre="conversaciones" [tamanoIcono]="18" />Enviar por chat</span>
          </button>
        }
      </div>

      @if (documento().envioChat?.permitido || documento().envioChat?.ia) {
        <div class="ia" data-ficha-ia>
          @if (puedeConfigurar) {
            <label class="ia__interruptor">
              <input type="checkbox" [checked]="ia()" (change)="alternarIa($any($event.target).checked)" data-ficha-ia-casilla />
              <span>La IA lo puede enviar</span>
            </label>
            @if (ia()) {
              <label class="campo">
                <span class="campo__etiqueta">Cuándo lo envía la IA</span>
                <textarea
                  class="campo__control"
                  rows="3"
                  [attr.maxlength]="largoCuando"
                  placeholder="Por ejemplo: cuando pregunte qué cuidados tener después del servicio"
                  [value]="cuando()"
                  (input)="cuando.set($any($event.target).value)"
                  data-ficha-ia-cuando
                ></textarea>
              </label>
              <p class="envio__ayuda">Cuando un cliente pregunte eso, la IA le envía este documento con un enlace que vence, una vez por conversación.</p>
            }
            @if (cambioIaPendiente()) {
              <div class="ia__acciones">
                <button matButton type="button" (click)="descartarIa()">Descartar</button>
                <button matButton="filled" type="button" [disabled]="guardandoIa()" (click)="guardarIa()" data-ficha-ia-guardar>Guardar</button>
              </div>
            }
            @if (falloIa(); as f) {
              <p class="fallo" role="alert">{{ f }}</p>
            }
          } @else {
            <p class="envio__ayuda">{{ documento().envioChat?.ia ? 'La IA lo puede enviar: ' + (documento().envioChat?.iaCuando ?? '') : 'La IA no lo envía.' }}</p>
          }
        </div>
      }

      <h3 class="envio__subtitulo">Enlaces enviados</h3>
      @if (cargando()) {
        <p class="envio__ayuda">Cargando…</p>
      } @else if (envios().length === 0) {
        <p class="envio__ayuda" data-ficha-sin-envios>Todavía no se ha enviado.</p>
      } @else {
        <ul class="enlaces" data-ficha-envios>
          @for (e of envios(); track e.id) {
            <li class="enlace" [attr.data-envio]="e.id">
              <div class="enlace__texto">
                <span class="enlace__quien">{{ e.origen === 'ia' ? 'La IA' : (e.enviadoPor ?? 'Alguien que ya no está') }} · conversación {{ e.conversacionId }}</span>
                <span class="enlace__dato crm-cifra">Enviado el {{ fecha(e.enviadoEn) }} · sirve hasta el {{ fecha(e.venceEn) }} · abierto {{ e.aperturas }} de {{ e.aperturasMaximas }}</span>
              </div>
              <app-badge-estado [tonoBadge]="tono[e.estado]" [etiqueta]="nombreEstado[e.estado]" />
              @if (e.estado === 'vigente' && puedeEnviar) {
                <button matButton type="button" class="enlace__anular" (click)="anular(e)" [disabled]="anulando() === e.id" data-ficha-anular>Anular</button>
              }
            </li>
          }
        </ul>
      }
    </section>
  `,
  styles: [
    `
      :host { display: block; }
      .envio { display: grid; gap: var(--crm-e3); padding: var(--crm-e5); }
      .envio__cabecera { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: var(--crm-e3); }
      .envio__cabecera > div { flex: 1 1 18rem; min-width: 0; }
      .envio__titulo { margin: 0 0 var(--crm-e1); font-size: 1rem; font-weight: 700; color: var(--crm-texto-titulo); }
      .envio__subtitulo { margin: var(--crm-e2) 0 0; font-size: 0.875rem; font-weight: 700; color: var(--crm-texto-titulo); }
      .envio__ayuda { margin: 0; font-size: 0.875rem; line-height: 1.5; color: var(--crm-texto-suave); overflow-wrap: anywhere; }
      .ia { display: grid; gap: var(--crm-e2); padding: var(--crm-e3); border: 0.0625rem solid var(--crm-borde); border-radius: var(--crm-radio-m); }
      .ia__interruptor { display: flex; align-items: center; gap: var(--crm-e2); font-weight: 600; color: var(--crm-texto); }
      .ia__acciones { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--crm-e2); }
      .campo { display: grid; gap: var(--crm-e1); min-width: 0; }
      .campo__etiqueta { font-size: 0.8125rem; font-weight: 600; color: var(--crm-texto-suave); }
      .campo__control {
        width: 100%; box-sizing: border-box; padding: var(--crm-e2) var(--crm-e3); font: inherit; line-height: 1.5; resize: vertical;
        color: var(--crm-texto); background-color: var(--crm-superficie); border: 0.0625rem solid var(--crm-borde); border-radius: var(--crm-radio-m);
      }
      .campo__control:focus-visible { outline: 0.125rem solid var(--crm-acento); outline-offset: 0.0625rem; }
      .fallo { margin: 0; font-size: 0.8125rem; color: var(--crm-error); }
      .enlaces { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--crm-e2); }
      .enlace {
        display: flex; flex-wrap: wrap; align-items: center; gap: var(--crm-e2) var(--crm-e3); padding: var(--crm-e2) var(--crm-e3);
        border: 0.0625rem solid var(--crm-borde); border-radius: var(--crm-radio-m);
      }
      .enlace__texto { display: grid; gap: 0.125rem; flex: 1 1 16rem; min-width: 0; }
      .enlace__quien { font-weight: 600; color: var(--crm-texto); overflow-wrap: anywhere; }
      .enlace__dato { font-size: 0.8125rem; color: var(--crm-texto-suave); overflow-wrap: anywhere; }
      .boton { display: inline-flex; align-items: center; gap: var(--crm-e2); white-space: nowrap; }
    `,
  ],
})
export class EnvioChatFichaComponent implements OnInit {
  private readonly servicio = inject(DocumentalService);
  private readonly dialogo = inject(MatDialog);
  private readonly notificador = inject(NotificadorService);
  private readonly sesion = inject(SesionService);

  readonly documento = input.required<DocumentoVista>();
  /** Avisa a la ficha que cambió lo del envío (la marca de la IA). */
  readonly cambio = output<EnvioChatDocumento>();

  readonly puedeEnviar = puedeEscribir(this.sesion, 'documento:leer');
  readonly puedeConfigurar = puedeEscribir(this.sesion, 'documento:administrar');
  readonly largoCuando = LARGO_CUANDO_IA_MAXIMO;
  readonly tono = TONO_ENLACE;
  readonly nombreEstado = NOMBRE_ESTADO_ENLACE;

  readonly envios = signal<EnvioDocumentoVista[]>([]);
  readonly cargando = signal(true);
  readonly anulando = signal<string | null>(null);
  readonly ia = signal(false);
  readonly cuando = signal('');
  readonly guardandoIa = signal(false);
  readonly falloIa = signal<string | null>(null);

  ngOnInit(): void {
    this.descartarIa();
    this.cargar();
  }

  fecha(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  cambioIaPendiente(): boolean {
    const actual = this.documento().envioChat;
    return this.ia() !== (actual?.ia ?? false) || (this.ia() && this.cuando().trim() !== (actual?.iaCuando ?? ''));
  }

  alternarIa(valor: boolean): void {
    this.ia.set(valor);
    this.falloIa.set(null);
  }

  descartarIa(): void {
    this.ia.set(this.documento().envioChat?.ia ?? false);
    this.cuando.set(this.documento().envioChat?.iaCuando ?? '');
    this.falloIa.set(null);
  }

  guardarIa(): void {
    if (this.guardandoIa()) return;
    this.guardandoIa.set(true);
    this.falloIa.set(null);
    this.servicio.cambiarIa(this.documento().id, this.ia(), this.ia() ? this.cuando().trim() || null : null).subscribe({
      next: r => {
        this.guardandoIa.set(false);
        this.cambio.emit(r);
        this.notificador.exito(r.ia ? 'Listo: la IA lo puede enviar.' : 'Listo: la IA ya no lo envía.');
      },
      error: (e: unknown) => {
        this.guardandoIa.set(false);
        this.falloIa.set(esErrorApi(e) ? (e.detalles?.[0]?.mensaje ?? e.mensaje) : 'No pudimos guardar el cambio.');
      },
    });
  }

  enviar(): void {
    this.dialogo
      .open(EnviarDocumentoComponent, { data: this.documento(), width: 'min(36rem, 94vw)', autoFocus: 'first-tabbable' })
      .afterClosed()
      .subscribe(envio => {
        if (!envio) return;
        this.notificador.exito('Enviado.');
        this.cargar();
      });
  }

  anular(e: EnvioDocumentoVista): void {
    const datos: DatosConfirmar = {
      titulo: 'Anular el enlace',
      mensaje: 'El enlace deja de abrirse en este momento: si el cliente lo abre, verá que ya no está disponible. No se puede deshacer.',
      detalle: `${e.titulo} · conversación ${e.conversacionId}`,
      avisos: ['Se conserva: el mensaje en la conversación, el documento y el registro de este envío en Auditoría.', 'Si lo necesita, envíale uno nuevo.'],
      textoConfirmar: 'Anular enlace',
      destructivo: true,
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos })
      .afterClosed()
      .subscribe(si => {
        if (!si) return;
        this.anulando.set(e.id);
        this.servicio.anularEnlace(e.id).subscribe({
          next: nuevo => {
            this.anulando.set(null);
            this.envios.update(lista => lista.map(x => (x.id === nuevo.id ? nuevo : x)));
            this.notificador.exito('Enlace anulado.');
          },
          error: (error: unknown) => {
            this.anulando.set(null);
            this.notificador.error(error, 'No pudimos anular el enlace.');
          },
        });
      });
  }

  private cargar(): void {
    this.servicio.envios(this.documento().id).subscribe({
      next: l => {
        this.envios.set(l.items);
        this.cargando.set(false);
      },
      error: () => this.cargando.set(false),
    });
  }
}
