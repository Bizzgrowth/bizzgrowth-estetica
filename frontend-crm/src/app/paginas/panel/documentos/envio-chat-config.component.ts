import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import {
  APERTURAS_ENLACE_MAXIMO,
  HORAS_ENLACE_MAXIMO,
  LARGO_TEXTO_ENVIO_MAXIMO,
  TEXTO_ENVIO_DEFECTO,
  textoDelEnvio,
  venceEnPalabras,
  type AjustesEnvioDocumento,
  type DetalleCampo,
} from '@bizzgrowth-crm/contratos';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { DocumentalService } from '../../../core/shared/services/documental.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';

/**
 * «Envío por chat», en Configuración documental: qué categorías se envían a clientes, cuántas horas sirve el enlace,
 * cuántas veces se abre y el texto del mensaje, con su vista previa. Plegado: lee la configuración al abrirlo.
 */
@Component({
  selector: 'app-envio-chat-config',
  standalone: true,
  imports: [MatButtonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      :host { display: block; min-width: 0; }
      .ec__resumen { padding: var(--crm-e5); display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--crm-e2) var(--crm-e3); cursor: pointer; }
      .ec__cuerpo { padding: 0 var(--crm-e5) var(--crm-e5); display: grid; gap: var(--crm-e4); }
      .ec__titulo { margin: 0; font-size: 1rem; font-weight: 700; color: var(--crm-texto-titulo); }
      .ec__ayuda { margin: 0; max-width: 52rem; font-size: 0.8125rem; line-height: 1.5; color: var(--crm-texto-suave); }
      .ec__numeros { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: var(--crm-e3); max-width: 32rem; }
      .campo { display: grid; gap: var(--crm-e1); min-width: 0; }
      .campo__etiqueta { font-size: 0.8125rem; font-weight: 600; color: var(--crm-texto-suave); padding: 0; }
      .campo__control {
        width: 100%; min-height: 2.75rem; box-sizing: border-box; padding: var(--crm-e2) var(--crm-e3); font: inherit; line-height: 1.5;
        color: var(--crm-texto); background-color: var(--crm-superficie); border: 0.0625rem solid var(--crm-borde); border-radius: var(--crm-radio-m);
      }
      textarea.campo__control { resize: vertical; max-width: 52rem; }
      .campo__control:focus-visible { outline: 0.125rem solid var(--crm-acento); outline-offset: 0.0625rem; }
      .campo__error { margin: 0; font-size: 0.8125rem; color: var(--crm-error); }
      .categorias { margin: 0; padding: 0; border: 0; display: flex; flex-wrap: wrap; gap: var(--crm-e2) var(--crm-e4); min-width: 0; }
      .categorias legend { margin-bottom: var(--crm-e2); }
      .categoria { display: inline-flex; align-items: center; gap: var(--crm-e2); font-size: 0.875rem; }
      .vista-previa { display: grid; gap: var(--crm-e1); max-width: 52rem; padding: var(--crm-e3); border-radius: var(--crm-radio-m); border: 0.0625rem solid var(--crm-borde); }
      .vista-previa__mensaje { margin: 0; white-space: pre-line; overflow-wrap: anywhere; font-size: 0.875rem; line-height: 1.5; color: var(--crm-texto); }
      .acciones { display: flex; flex-wrap: wrap; align-items: center; gap: var(--crm-e2) var(--crm-e3); }
    `,
  ],
  template: `
    <details class="crm-tarjeta" data-bloque="envio-chat" (toggle)="alAbrir($event)">
      <summary class="ec__resumen">
        <h2 class="ec__titulo" id="doc-envio-titulo">Envío por chat</h2>
        <span class="ec__ayuda">Qué documentos se envían a clientes y cuánto sirve el enlace.</span>
      </summary>
      <div class="ec__cuerpo">
        @if (fallo(); as f) {
          <p class="campo__error" role="alert" data-envio-config-fallo>{{ f }}</p>
        }
        @if (ajustes(); as a) {
          <fieldset class="categorias" data-envio-categorias>
            <legend class="campo__etiqueta">Se envían a clientes</legend>
            @for (c of a.categoriasPosibles; track c.codigo) {
              <label class="categoria">
                <input type="checkbox" [checked]="categorias().includes(c.codigo)" (change)="alternar(c.codigo, $any($event.target).checked)" [attr.data-envio-categoria]="c.codigo" />
                {{ c.nombre }}
              </label>
            }
          </fieldset>
          <p class="ec__ayuda">Las referencias negocios, los contratos y la nómina nunca se envían.</p>

          <div class="ec__numeros">
            <label class="campo">
              <span class="campo__etiqueta">El enlace sirve (horas)</span>
              <input class="campo__control crm-cifra" type="number" min="1" [max]="horasMaximo" [value]="horas()" (input)="horas.set(+$any($event.target).value)" data-envio-horas />
              @if (error('horasVigencia'); as e) { <span class="campo__error" role="alert">{{ e }}</span> }
            </label>
            <label class="campo">
              <span class="campo__etiqueta">Se puede abrir (veces)</span>
              <input class="campo__control crm-cifra" type="number" min="1" [max]="aperturasMaximo" [value]="aperturas()" (input)="aperturas.set(+$any($event.target).value)" data-envio-aperturas />
              @if (error('aperturas'); as e) { <span class="campo__error" role="alert">{{ e }}</span> }
            </label>
          </div>

          <label class="campo">
            <span class="campo__etiqueta">Texto del mensaje</span>
            <textarea class="campo__control" rows="4" [attr.maxlength]="largoTexto" [value]="texto()" (input)="texto.set($any($event.target).value)" data-envio-texto-config></textarea>
            <span class="ec__ayuda">{{ '{' }}documento{{ '}' }} es el título, {{ '{' }}enlace{{ '}' }} el enlace y {{ '{' }}vence{{ '}' }} hasta cuándo sirve. Quien envía puede cambiarlo en cada envío.</span>
            @if (error('texto'); as e) { <span class="campo__error" role="alert">{{ e }}</span> }
          </label>

          <section class="vista-previa" aria-label="Vista previa" data-envio-config-vista-previa>
            <span class="campo__etiqueta">Cuando alguien envía «Cuidados después del servicio», el cliente recibe:</span>
            <p class="vista-previa__mensaje">{{ vistaPrevia() }}</p>
            <span class="ec__ayuda">Pasado ese tiempo, o abierto esas veces, el enlace dice «Este enlace venció: pide uno nuevo al negocio».</span>
          </section>

          <div class="acciones">
            <button matButton="filled" type="button" [disabled]="!cambiado() || guardando()" (click)="guardar()" data-envio-guardar>Guardar</button>
            <button matButton type="button" [disabled]="texto() === textoDefecto" (click)="texto.set(textoDefecto)">Volver al texto de siempre</button>
            @if (a.actualizadoEn) {
              <span class="ec__ayuda">Último cambio: {{ a.actualizadoPor || 'Sin registro' }}, {{ fechaHora(a.actualizadoEn) }}</span>
            }
          </div>
        } @else if (!fallo()) {
          <p class="ec__ayuda">Cargando…</p>
        }
      </div>
    </details>
  `,
})
export class EnvioChatConfigComponent {
  private readonly servicio = inject(DocumentalService);
  private readonly notificador = inject(NotificadorService);

  readonly horasMaximo = HORAS_ENLACE_MAXIMO;
  readonly aperturasMaximo = APERTURAS_ENLACE_MAXIMO;
  readonly largoTexto = LARGO_TEXTO_ENVIO_MAXIMO;
  readonly textoDefecto = TEXTO_ENVIO_DEFECTO;

  readonly ajustes = signal<AjustesEnvioDocumento | null>(null);
  readonly categorias = signal<string[]>([]);
  readonly horas = signal(24);
  readonly aperturas = signal(3);
  readonly texto = signal('');
  readonly guardando = signal(false);
  readonly fallo = signal<string | null>(null);
  private readonly detalles = signal<DetalleCampo[]>([]);
  private leido = false;

  readonly vistaPrevia = computed(() =>
    textoDelEnvio(this.texto(), {
      documento: 'Cuidados después del servicio',
      enlace: 'https://…/api/d/…',
      vence: venceEnPalabras(new Date(Date.now() + Math.max(1, this.horas() || 1) * 3_600_000)),
    }),
  );

  readonly cambiado = computed(() => {
    const a = this.ajustes();
    if (!a) return false;
    return (
      a.horasVigencia !== this.horas() ||
      a.aperturas !== this.aperturas() ||
      a.texto !== this.texto() ||
      [...a.categorias].sort().join() !== [...this.categorias()].sort().join()
    );
  });

  alAbrir(evento: Event): void {
    if ((evento.target as HTMLDetailsElement).open && !this.leido) this.cargar();
  }

  fechaHora(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  error(campo: string): string | null {
    return this.detalles().find(d => d.campo === campo)?.mensaje ?? null;
  }

  alternar(codigo: string, marcada: boolean): void {
    this.categorias.update(lista => (marcada ? [...new Set([...lista, codigo])] : lista.filter(c => c !== codigo)));
  }

  guardar(): void {
    if (this.guardando()) return;
    this.guardando.set(true);
    this.detalles.set([]);
    this.fallo.set(null);
    this.servicio
      .cambiarAjustesEnvio({ horasVigencia: this.horas(), aperturas: this.aperturas(), texto: this.texto(), categorias: this.categorias() })
      .subscribe({
        next: a => {
          this.guardando.set(false);
          this.poner(a);
          this.notificador.exito('Envío por chat guardado.');
        },
        error: (e: unknown) => {
          this.guardando.set(false);
          if (esErrorApi(e) && e.detalles?.length) this.detalles.set(e.detalles);
          else this.fallo.set(esErrorApi(e) ? e.mensaje : 'No pudimos guardar. Inténtalo de nuevo.');
        },
      });
  }

  private cargar(): void {
    this.leido = true;
    this.servicio.ajustesEnvio().subscribe({
      next: a => this.poner(a),
      error: (e: unknown) => {
        this.leido = false;
        this.fallo.set(esErrorApi(e) ? e.mensaje : 'No pudimos leer la configuración del envío por chat.');
      },
    });
  }

  private poner(a: AjustesEnvioDocumento): void {
    this.ajustes.set(a);
    this.categorias.set([...a.categorias]);
    this.horas.set(a.horasVigencia);
    this.aperturas.set(a.aperturas);
    this.texto.set(a.texto);
  }
}
