import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import {
  LARGO_TEXTO_ENVIO_MAXIMO,
  textoDelEnvio,
  venceEnPalabras,
  type AjustesEnvioDocumento,
  type ConversacionVista,
  type DocumentoVista,
  type EnvioDocumentoVista,
} from '@bizzgrowth-crm/contratos';
import { Subject, catchError, debounceTime, distinctUntilChanged, forkJoin, map, of, switchMap } from 'rxjs';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { DocumentalService } from '../../../core/shared/services/documental.service';
import { SesionService } from '../../../core/shared/services/sesion.service';
import { fechaHoraNegocio, nombreCompleto, telefonoLegible } from '../../../core/shared/utilidades/formato';

/** Una persona a la que se le puede enviar: un lead o un cliente, con su nombre y su teléfono. */
export interface DestinatarioDocumento {
  tipo: 'lead' | 'cliente';
  id: string;
  nombre: string;
  telefono: string;
}

/** Leads y clientes de la búsqueda en una lista, sin repetir a la persona (un lead ya cliente sale como cliente). Pura. */
export function unirDestinatarios(clientes: readonly DestinatarioDocumento[], leads: readonly (DestinatarioDocumento & { clienteId: string | null })[]): DestinatarioDocumento[] {
  const clientesIds = new Set(clientes.map(p => p.id));
  const deLeads = leads.filter(l => !l.clienteId || !clientesIds.has(l.clienteId)).map(({ tipo, id, nombre, telefono }) => ({ tipo, id, nombre, telefono }));
  return [...clientes, ...deLeads];
}

/** Lo que muestra el diálogo de una conversación: la línea, cuándo fue lo último y su número en Chatwoot. Pura. */
export function nombreConversacion(c: Pick<ConversacionVista, 'id' | 'bandeja' | 'ultimaActividad'>): string {
  return `${c.bandeja} · último movimiento el ${fechaHoraNegocio(c.ultimaActividad)} · conversación ${c.id}`;
}

/**
 * «Enviar por chat»: el documento le llega a un cliente en su conversación de Chatwoot como un enlace que vence.
 * Se busca a la persona (lead o cliente) por nombre o teléfono, se elige su conversación (la más reciente, de entrada),
 * se revisa el texto con su vista previa y se envía. Cierra con el envío hecho.
 */
@Component({
  selector: 'app-enviar-documento',
  standalone: true,
  imports: [MatDialogModule, MatButtonModule, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2 mat-dialog-title class="titulo">Enviar por chat</h2>
    <mat-dialog-content class="contenido">
      <p class="ayuda">
        <strong>{{ documento.titulo }}</strong> le llega al cliente en su conversación como un enlace que vence.
      </p>

      @if (faltante(); as f) {
        <p class="aviso" role="alert" data-envio-falta>
          <app-icono nombre="alerta" [tamanoIcono]="18" />
          <span>{{ f }}</span>
        </p>
      }

      <div class="campo">
        <label class="campo__etiqueta" for="envio-buscar">¿A quién?</label>
        <input
          id="envio-buscar"
          class="campo__control"
          type="search"
          autocomplete="off"
          placeholder="Nombre o celular"
          data-envio-buscar
          [value]="busqueda()"
          (input)="buscar($any($event.target).value)"
        />
        @if (!puedeBuscar) {
          <span class="campo__nota">Tu rol no ve leads ni clientes: pide a Gestión del negocio que lo envíe.</span>
        }
      </div>

      @if (elegido(); as p) {
        <div class="elegido" data-envio-elegido>
          <app-icono nombre="persona" [tamanoIcono]="18" />
          <span class="elegido__nombre">{{ p.nombre }}</span>
          <span class="elegido__dato crm-cifra">{{ telefono(p.telefono) }}</span>
          <button matButton type="button" (click)="cambiarPersona()">Cambiar</button>
        </div>
      } @else if (resultados().length > 0) {
        <ul class="resultados" role="listbox" aria-label="Personas encontradas" data-envio-resultados>
          @for (p of resultados(); track p.tipo + p.id) {
            <li>
              <button type="button" class="resultado" role="option" [attr.data-envio-persona]="p.id" (click)="elegir(p)">
                <span class="resultado__nombre">{{ p.nombre }}</span>
                <span class="resultado__dato crm-cifra">{{ telefono(p.telefono) }} · {{ p.tipo === 'cliente' ? 'Cliente' : 'Lead' }}</span>
              </button>
            </li>
          }
        </ul>
      } @else if (buscando()) {
        <p class="campo__nota">Buscando…</p>
      } @else if (busqueda().trim().length >= 2) {
        <p class="campo__nota" data-envio-sin-resultados>No encontramos a nadie con «{{ busqueda().trim() }}».</p>
      }

      @if (elegido()) {
        <fieldset class="conversaciones">
          <legend class="campo__etiqueta">¿En qué conversación?</legend>
          @if (cargandoConversaciones()) {
            <p class="campo__nota">Buscando sus conversaciones…</p>
          } @else if (conversaciones().length === 0) {
            <p class="campo__nota" data-envio-sin-conversacion>No tiene conversaciones en Chatwoot: no hay a dónde enviarlo.</p>
          } @else {
            @for (c of conversaciones(); track c.id) {
              <label class="opcion">
                <input type="radio" name="envio-conversacion" [checked]="conversacion() === c.id" (change)="conversacion.set(c.id)" [attr.data-envio-conversacion]="c.id" />
                <span>{{ nombreConversacion(c) }}</span>
              </label>
            }
          }
        </fieldset>
      }

      <div class="campo">
        <label class="campo__etiqueta" for="envio-texto">Mensaje</label>
        <textarea
          id="envio-texto"
          class="campo__control"
          rows="4"
          data-envio-texto
          [attr.maxlength]="largoTexto"
          [value]="texto()"
          (input)="texto.set($any($event.target).value)"
        ></textarea>
        <span class="campo__nota">{{ '{' }}documento{{ '}' }} es el título, {{ '{' }}enlace{{ '}' }} el enlace y {{ '{' }}vence{{ '}' }} hasta cuándo sirve. Sin {{ '{' }}enlace{{ '}' }}, el enlace va al final.</span>
      </div>

      @if (ajustes(); as a) {
        <section class="vista-previa" aria-label="Vista previa" data-envio-vista-previa>
          <p class="vista-previa__titulo">Cuando pulses «Enviar», le llega esto:</p>
          <p class="vista-previa__mensaje">{{ vistaPrevia() }}</p>
          <p class="campo__nota">El enlace sirve {{ a.horasVigencia }} {{ a.horasVigencia === 1 ? 'hora' : 'horas' }} y se abre hasta {{ a.aperturas }} {{ a.aperturas === 1 ? 'vez' : 'veces' }}. Después dice «Este enlace venció: pide uno nuevo al negocio».</p>
        </section>
      }

      @if (fallo(); as f) {
        <p class="fallo" role="alert" data-envio-fallo>{{ f }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end" class="acciones">
      <button matButton type="button" mat-dialog-close>Cancelar</button>
      <button matButton="filled" type="button" data-envio-enviar [disabled]="!listo() || enviando()" (click)="enviar()">
        <span class="boton"><app-icono nombre="conversaciones" [tamanoIcono]="18" />Enviar</span>
      </button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .titulo { margin: 0; font-size: 1.0625rem; font-weight: 700; color: var(--crm-texto); }
      .contenido { display: grid; gap: var(--crm-e3); }
      .ayuda { margin: 0; font-size: 0.875rem; line-height: 1.5; color: var(--crm-texto-suave); overflow-wrap: anywhere; }
      .ayuda strong { color: var(--crm-texto); }
      .campo { display: grid; gap: var(--crm-e1); min-width: 0; }
      .campo__etiqueta { font-size: 0.8125rem; font-weight: 600; color: var(--crm-texto-suave); padding: 0; }
      .campo__control {
        width: 100%; min-height: 2.75rem; box-sizing: border-box; padding: var(--crm-e2) var(--crm-e3); font: inherit;
        color: var(--crm-texto); background-color: var(--crm-superficie); border: 0.0625rem solid var(--crm-borde); border-radius: var(--crm-radio-m);
      }
      textarea.campo__control { resize: vertical; line-height: 1.5; }
      .campo__control:focus-visible { outline: 0.125rem solid var(--crm-acento); outline-offset: 0.0625rem; }
      .campo__nota { margin: 0; font-size: 0.8125rem; line-height: 1.45; color: var(--crm-texto-suave); }
      .resultados { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--crm-e1); }
      .resultado {
        width: 100%; display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--crm-e1) var(--crm-e3); text-align: start;
        padding: var(--crm-e2) var(--crm-e3); font: inherit; color: var(--crm-texto); background: var(--crm-superficie);
        border: 0.0625rem solid var(--crm-borde); border-radius: var(--crm-radio-m); cursor: pointer;
      }
      .resultado:hover, .resultado:focus-visible { border-color: var(--crm-acento); outline: none; }
      .resultado__nombre { font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
      .resultado__dato, .elegido__dato { color: var(--crm-texto-suave); font-size: 0.8125rem; }
      .elegido {
        display: flex; flex-wrap: wrap; align-items: center; gap: var(--crm-e2); padding: var(--crm-e2) var(--crm-e3);
        border: 0.0625rem solid var(--crm-borde); border-radius: var(--crm-radio-m); background: var(--crm-superficie-2, var(--crm-superficie));
      }
      .elegido__nombre { font-weight: 600; flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
      .conversaciones { margin: 0; padding: 0; border: 0; display: grid; gap: var(--crm-e2); min-width: 0; }
      .opcion { display: flex; align-items: flex-start; gap: var(--crm-e2); font-size: 0.875rem; line-height: 1.45; overflow-wrap: anywhere; }
      .opcion input { margin-top: 0.2rem; flex: none; }
      .vista-previa {
        display: grid; gap: var(--crm-e1); padding: var(--crm-e3); border-radius: var(--crm-radio-m);
        background: var(--crm-superficie-2, var(--crm-superficie)); border: 0.0625rem solid var(--crm-borde);
      }
      .vista-previa__titulo { margin: 0; font-size: 0.8125rem; font-weight: 600; color: var(--crm-texto-suave); }
      .vista-previa__mensaje { margin: 0; white-space: pre-line; overflow-wrap: anywhere; font-size: 0.875rem; line-height: 1.5; color: var(--crm-texto); }
      .aviso, .fallo { margin: 0; display: flex; gap: var(--crm-e2); align-items: flex-start; font-size: 0.8125rem; line-height: 1.45; color: var(--crm-error); }
      .acciones { gap: var(--crm-e2); }
      .boton { display: inline-flex; align-items: center; gap: var(--crm-e1); }
    `,
  ],
})
export class EnviarDocumentoComponent {
  private readonly servicio = inject(DocumentalService);
  private readonly sesion = inject(SesionService);
  private readonly referencia = inject(MatDialogRef<EnviarDocumentoComponent, EnvioDocumentoVista>);
  private readonly destruir = inject(DestroyRef);
  readonly documento = inject<DocumentoVista>(MAT_DIALOG_DATA);

  readonly largoTexto = LARGO_TEXTO_ENVIO_MAXIMO;
  readonly nombreConversacion = nombreConversacion;
  private readonly veLeads = this.sesion.puede('lead:leer');
  private readonly veClientes = this.sesion.puede('cliente:leer');
  readonly puedeBuscar = this.veLeads || this.veClientes;

  readonly ajustes = signal<AjustesEnvioDocumento | null>(null);
  readonly busqueda = signal('');
  readonly buscando = signal(false);
  readonly resultados = signal<DestinatarioDocumento[]>([]);
  readonly elegido = signal<DestinatarioDocumento | null>(null);
  readonly cargandoConversaciones = signal(false);
  readonly conversaciones = signal<ConversacionVista[]>([]);
  readonly conversacion = signal<number | null>(null);
  readonly texto = signal('');
  readonly enviando = signal(false);
  readonly fallo = signal<string | null>(null);
  private readonly consultas = new Subject<string>();

  /** Lo que falta en la plataforma para poder enviar (la pantalla lo dice en vez de fallar al final). */
  readonly faltante = computed(() => {
    const a = this.ajustes();
    if (!a) return null;
    if (!a.direccionPublica) return 'Falta la dirección pública del CRM para armar el enlace.';
    if (!a.chatwootConectado) return 'Chatwoot no está conectado al CRM: no hay por dónde enviar.';
    return null;
  });

  readonly vistaPrevia = computed(() => {
    const a = this.ajustes();
    if (!a) return '';
    const vence = venceEnPalabras(new Date(Date.now() + a.horasVigencia * 3_600_000));
    return textoDelEnvio(this.texto(), { documento: this.documento.titulo, enlace: 'https://…/api/d/…', vence });
  });

  readonly listo = computed(() => this.ajustes() !== null && this.faltante() === null && this.conversacion() !== null && this.texto().trim().length >= 5);

  constructor() {
    this.servicio.ajustesEnvio().subscribe({
      next: a => {
        this.ajustes.set(a);
        if (!this.texto()) this.texto.set(a.texto);
      },
      error: (e: unknown) => this.fallo.set(esErrorApi(e) ? e.mensaje : 'No pudimos leer la configuración del envío.'),
    });
    this.consultas
      .pipe(
        map(q => q.trim()),
        debounceTime(300),
        distinctUntilChanged(),
        switchMap(q => {
          if (q.length < 2) return of([] as DestinatarioDocumento[]);
          this.buscando.set(true);
          const clientes = this.veClientes
            ? this.servicio.buscarClientes(q).pipe(
                map(l => l.items.map(p => ({ tipo: 'cliente' as const, id: p.id, nombre: nombreCompleto(p), telefono: p.telefono }))),
                catchError(() => of([] as DestinatarioDocumento[])),
              )
            : of([] as DestinatarioDocumento[]);
          const leads = this.veLeads
            ? this.servicio.buscarLeads(q).pipe(
                map(p => p.items.map(l => ({ tipo: 'lead' as const, id: l.id, nombre: l.nombre, telefono: l.telefono, clienteId: l.clienteId }))),
                catchError(() => of([] as (DestinatarioDocumento & { clienteId: string | null })[])),
              )
            : of([] as (DestinatarioDocumento & { clienteId: string | null })[]);
          return forkJoin([clientes, leads]).pipe(map(([p, l]) => unirDestinatarios(p, l)));
        }),
        takeUntilDestroyed(this.destruir),
      )
      .subscribe(lista => {
        this.buscando.set(false);
        this.resultados.set(lista);
      });
  }

  telefono(valor: string): string {
    return valor ? telefonoLegible(valor) : '';
  }

  buscar(valor: string): void {
    this.busqueda.set(valor);
    this.consultas.next(valor);
  }

  elegir(p: DestinatarioDocumento): void {
    this.elegido.set(p);
    this.conversaciones.set([]);
    this.conversacion.set(null);
    this.cargandoConversaciones.set(true);
    this.servicio.conversacionesDe(p.tipo, p.id).subscribe({
      next: v => {
        const lista = [...v.conversaciones].sort((a, b) => b.ultimaActividad.localeCompare(a.ultimaActividad));
        this.conversaciones.set(lista);
        this.conversacion.set(lista[0]?.id ?? null);
        this.cargandoConversaciones.set(false);
      },
      error: (e: unknown) => {
        this.cargandoConversaciones.set(false);
        this.fallo.set(esErrorApi(e) ? e.mensaje : 'No pudimos leer sus conversaciones.');
      },
    });
  }

  cambiarPersona(): void {
    this.elegido.set(null);
    this.conversaciones.set([]);
    this.conversacion.set(null);
  }

  enviar(): void {
    const conversacion = this.conversacion();
    const persona = this.elegido();
    if (!this.listo() || conversacion === null || !persona || this.enviando()) return;
    this.enviando.set(true);
    this.fallo.set(null);
    const texto = this.texto().trim();
    this.servicio.enviarPorChat(this.documento.id, persona, conversacion, texto === this.ajustes()?.texto ? null : texto).subscribe({
      next: envio => {
        this.enviando.set(false);
        this.referencia.close(envio);
      },
      error: (e: unknown) => {
        this.enviando.set(false);
        this.fallo.set(esErrorApi(e) ? e.mensaje : 'No pudimos enviarlo. Inténtalo de nuevo.');
      },
    });
  }
}
