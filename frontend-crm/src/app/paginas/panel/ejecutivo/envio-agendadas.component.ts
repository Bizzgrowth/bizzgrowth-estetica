import { ChangeDetectionStrategy, Component, Injectable, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import type { Observable } from 'rxjs';
import {
  ENVIO_AGENDADAS_POR_DEFECTO,
  correoAvisoDesde,
  horaEnPalabras,
  resumenEnvioAgendadas,
  type EnvioAgendadas,
  type EnvioAgendadasVista,
  type FrecuenciaEnvioAgendadas,
} from '@bizzgrowth-crm/contratos';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { ApiService } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';

/** `GET|PUT /api/ejecutivo/agendadas/envio` (`panel:ejecutivo`, como la página). */
@Injectable({ providedIn: 'root' })
export class EnvioAgendadasService {
  private api = inject(ApiService);

  leer(): Observable<EnvioAgendadasVista> {
    return this.api.get<EnvioAgendadasVista>('ejecutivo/agendadas/envio');
  }

  guardar(cambio: EnvioAgendadas): Observable<EnvioAgendadasVista> {
    return this.api.put<EnvioAgendadasVista>('ejecutivo/agendadas/envio', cambio);
  }
}

/** Los correos escritos en el cuadro (uno por línea, o separados por comas o espacios), y los que no parecen correos. */
export function leerCorreos(texto: string): { correos: string[]; malos: string[] } {
  const partes = texto.split(/[\s,;]+/u).map(p => p.trim()).filter(Boolean);
  const correos: string[] = [];
  const malos: string[] = [];
  for (const p of partes) {
    const c = correoAvisoDesde(p);
    if (!c) malos.push(p);
    else if (!correos.includes(c)) correos.push(c);
  }
  return { correos, malos };
}

const HORAS = Array.from({ length: 24 }, (_, h) => h);

/**
 * «Enviar este reporte por correo», al pie de «Agendadas hoy»: plegado; al abrirlo lee la configuración. Encendido,
 * cada hora (entre dos horas) o cada día (a una hora), el CRM manda el reporte del día a los correos de la lista, sin
 * nombres de clientes. Lo cambian quienes tienen Supervisión; con una sesión de solo lectura, se ve quieto. Quitar
 * correos o apagarlo pide confirmación: esas personas dejan de recibirlo.
 */
@Component({
  selector: 'app-envio-agendadas',
  standalone: true,
  imports: [SELECTOR_CRM, FormsModule, MatButtonModule, MatDialogModule, MatSlideToggleModule, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [
    `
      :host { display: block; min-width: 0; }
      .env { border-top: 0.0625rem solid var(--crm-borde-suave); }
      .env__resumen {
        display: flex; flex-wrap: wrap; align-items: center; gap: var(--crm-e2) var(--crm-e3);
        padding: var(--crm-e3) var(--crm-e5); cursor: pointer; font-size: 0.875rem; font-weight: 600; color: var(--crm-texto-titulo);
      }
      .env__estado { font-weight: 400; color: var(--crm-texto-tenue); }
      .env__cuerpo { display: grid; gap: var(--crm-e4); padding: 0 var(--crm-e5) var(--crm-e4); }
      .env__ayuda { margin: 0; font-size: 0.8125rem; line-height: 1.5; color: var(--crm-texto-tenue); }
      .env__fila { display: flex; flex-wrap: wrap; align-items: center; gap: var(--crm-e3); }
      .env__rejilla { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: var(--crm-e3) var(--crm-e4); }
      .env__opciones { display: flex; flex-wrap: wrap; gap: var(--crm-e2) var(--crm-e4); margin: 0; padding: 0; border: 0; min-width: 0; }
      .env__opciones legend { width: 100%; padding: 0; margin-bottom: var(--crm-e1); font-size: 0.8125rem; font-weight: 600; }
      .env__opcion { display: inline-flex; align-items: center; gap: var(--crm-e2); font-size: 0.875rem; }
      .env__correos { width: 100%; min-height: 5rem; box-sizing: border-box; padding: var(--crm-e2) var(--crm-e3); font: inherit; font-size: 0.875rem;
        border: 0.0625rem solid var(--crm-borde-suave); border-radius: 0.5rem; resize: vertical; background: var(--crm-superficie); color: inherit; }
      .env__previa { margin: 0; padding: var(--crm-e3); border-radius: 0.5rem; background: var(--crm-superficie-tenue); font-size: 0.875rem; line-height: 1.5; }
      .env__error { margin: 0; font-size: 0.8125rem; color: var(--crm-error); }
      .env__acciones { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--crm-e2); }
      .campo { display: grid; gap: var(--crm-e1); min-width: 0; }
      .campo__etiqueta { font-size: 0.8125rem; font-weight: 600; }
    `,
  ],
  template: `
    <details class="env" data-envio-agendadas (toggle)="alAbrir($event)">
      <summary class="env__resumen">
        <app-icono nombre="correo" [tamanoIcono]="16" />
        <span>Enviar este reporte por correo</span>
        @if (guardado(); as g) {
          <span class="env__estado" data-envio-estado>{{ g.activo ? resumen(g) : 'Apagado' }}</span>
        }
      </summary>
      <div class="env__cuerpo">
        <p class="env__ayuda">
          El CRM manda el reporte del día a los correos que pongas aquí, sin nombres de clientes: cuántas asesorías,
          quién las agendó, la fecha de la cita, el profesional, la línea y si abonaron. Sirve, por ejemplo, para que la
          gerencia reciba el corte de las 7:00 p. m. sin entrar al CRM.
        </p>
        @if (fallo(); as m) {
          <p class="env__error" role="alert" data-envio-fallo>{{ m }}</p>
        } @else if (borrador(); as b) {
          <div class="env__fila">
            <mat-slide-toggle [checked]="b.activo" [disabled]="!editable" (change)="cambiar({ activo: $event.checked })" data-envio-activo>
              {{ b.activo ? 'Encendido' : 'Apagado' }}
            </mat-slide-toggle>
          </div>
          <div class="env__rejilla">
            <fieldset class="env__opciones" [disabled]="!editable">
              <legend>Cada cuánto</legend>
              <label class="env__opcion"><input type="radio" name="env-frecuencia" value="hora" [checked]="b.frecuencia === 'hora'" (change)="frecuencia('hora')" data-envio-frecuencia="hora" /> Cada hora</label>
              <label class="env__opcion"><input type="radio" name="env-frecuencia" value="dia" [checked]="b.frecuencia === 'dia'" (change)="frecuencia('dia')" data-envio-frecuencia="dia" /> Una vez al día</label>
            </fieldset>
            <div class="campo">
              <label class="campo__etiqueta" for="env-desde">{{ b.frecuencia === 'dia' ? 'A las' : 'Desde las' }}</label>
              <app-selector id="env-desde" name="env-desde" [ngModel]="b.horaDesde" (ngModelChange)="cambiar({ horaDesde: +$event })" [disabled]="!editable" data-envio-desde>
                @for (h of horas; track h) { <app-opcion [value]="h">{{ hora(h) }}</app-opcion> }
              </app-selector>
            </div>
            @if (b.frecuencia === 'hora') {
              <div class="campo">
                <label class="campo__etiqueta" for="env-hasta">Hasta las</label>
                <app-selector id="env-hasta" name="env-hasta" [ngModel]="b.horaHasta" (ngModelChange)="cambiar({ horaHasta: +$event })" [disabled]="!editable" data-envio-hasta>
                  @for (h of horas; track h) { <app-opcion [value]="h">{{ hora(h) }}</app-opcion> }
                </app-selector>
              </div>
            }
          </div>
          <div class="campo">
            <label class="campo__etiqueta" for="env-correos">A quién (un correo por línea, hasta {{ maximo() }})</label>
            <textarea id="env-correos" class="env__correos" [ngModel]="texto()" (ngModelChange)="texto.set($event)" [readOnly]="!editable"
              placeholder="gerencia@negocio.com" data-envio-correos></textarea>
            @if (error(); as m) { <p class="env__error" role="alert" data-envio-error>{{ m }}</p> }
          </div>
          <p class="env__previa" data-envio-previa>{{ resumen(conCorreos()) }}</p>
          @if (guardado()?.actualizadoEn; as en) {
            <p class="env__ayuda">Último cambio: {{ guardado()?.actualizadoPor || 'Sin registro' }}, {{ fechaHora(en) }}.@if (guardado()?.ultimoEnvio; as u) { Último envío: {{ fechaHora(u) }}.}</p>
          }
          @if (editable) {
            <div class="env__acciones">
              <button matButton type="button" [disabled]="!hayCambios() || guardando()" (click)="descartar()" data-envio-descartar>Descartar</button>
              <button matButton="filled" type="button" [disabled]="!hayCambios() || guardando() || !!error()" (click)="guardar()" data-envio-guardar>Guardar</button>
            </div>
          }
        } @else {
          <p class="env__ayuda">Cargando…</p>
        }
      </div>
    </details>
  `,
})
export class EnvioAgendadasComponent {
  private servicio = inject(EnvioAgendadasService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);

  readonly editable = puedeEscribir(this.sesion, 'panel:ejecutivo');
  readonly horas = HORAS;
  readonly guardado = signal<EnvioAgendadasVista | null>(null);
  readonly borrador = signal<EnvioAgendadas | null>(null);
  readonly texto = signal('');
  readonly fallo = signal<string | null>(null);
  readonly guardando = signal(false);
  private leido = false;

  readonly maximo = computed(() => this.guardado()?.maximo ?? 10);
  readonly lectura = computed(() => leerCorreos(this.texto()));
  readonly conCorreos = computed<EnvioAgendadas>(() => ({ ...(this.borrador() ?? ENVIO_AGENDADAS_POR_DEFECTO), destinatarios: this.lectura().correos }));
  readonly error = computed(() => {
    const { correos, malos } = this.lectura();
    const b = this.conCorreos();
    if (malos.length) return `«${malos[0]!.slice(0, 60)}» no parece un correo. Debe verse como nombre@dominio.com.`;
    if (correos.length > this.maximo()) return `Caben como mucho ${this.maximo()} correos.`;
    if (b.activo && correos.length === 0) return 'Agrega al menos un correo para encenderlo.';
    if (b.frecuencia === 'hora' && b.horaHasta < b.horaDesde) return 'La última hora no puede ir antes de la primera.';
    return null;
  });
  readonly hayCambios = computed(() => {
    const g = this.guardado();
    const b = this.conCorreos();
    if (!g) return false;
    return (
      g.activo !== b.activo || g.frecuencia !== b.frecuencia || g.horaDesde !== b.horaDesde ||
      (b.frecuencia === 'hora' && g.horaHasta !== b.horaHasta) || g.destinatarios.join(',') !== b.destinatarios.join(',')
    );
  });

  /** Lee la configuración la primera vez que se abre. */
  alAbrir(evento: Event): void {
    if (this.leido || !(evento.target as HTMLDetailsElement).open) return;
    this.leido = true;
    this.servicio.leer().subscribe({
      next: v => this.aplicar(v),
      error: () => this.fallo.set('No pudimos leer el envío por correo. Vuelve a intentarlo en un momento.'),
    });
  }

  cambiar(parte: Partial<EnvioAgendadas>): void {
    const b = this.borrador();
    if (b) this.borrador.set({ ...b, ...parte });
  }

  frecuencia(f: FrecuenciaEnvioAgendadas): void {
    const b = this.borrador();
    if (!b) return;
    this.borrador.set({ ...b, frecuencia: f, horaHasta: f === 'dia' ? b.horaDesde : Math.max(b.horaHasta, b.horaDesde) });
  }

  descartar(): void {
    const g = this.guardado();
    if (g) this.aplicar(g);
  }

  /** Apagarlo o quitar correos pide confirmación: esas personas dejan de recibir el reporte. */
  guardar(): void {
    const g = this.guardado();
    const nuevo = this.conCorreos();
    if (!g || this.error() || !this.hayCambios() || this.guardando()) return;
    const quitados = g.activo ? g.destinatarios.filter(c => !nuevo.destinatarios.includes(c)) : [];
    const apaga = g.activo && !nuevo.activo;
    if (!apaga && quitados.length === 0) {
      this.enviar(nuevo);
      return;
    }
    const quienes = apaga ? g.destinatarios : quitados;
    const datos: DatosConfirmar = {
      titulo: apaga ? 'Apagar el envío por correo' : 'Quitar correos del reporte',
      mensaje: apaga
        ? 'Nadie volverá a recibir el reporte de agendadas por correo hasta que lo enciendas otra vez.'
        : `${quienes.length === 1 ? 'Este correo dejará' : 'Estos correos dejarán'} de recibir el reporte de agendadas.`,
      detalle: quienes.join(', '),
      textoConfirmar: apaga ? 'Apagar' : 'Quitar y guardar',
      destructivo: true,
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe((confirmado: unknown) => {
        if (confirmado === true) this.enviar(nuevo);
      });
  }

  resumen(e: EnvioAgendadas): string {
    return resumenEnvioAgendadas(e);
  }
  hora(h: number): string {
    return horaEnPalabras(h);
  }
  fechaHora(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  private enviar(cambio: EnvioAgendadas): void {
    this.guardando.set(true);
    this.servicio.guardar({ ...cambio, horaHasta: cambio.frecuencia === 'dia' ? cambio.horaDesde : cambio.horaHasta }).subscribe({
      next: v => {
        this.guardando.set(false);
        this.aplicar(v);
        this.notificador.exito(v.activo ? 'Envío por correo guardado.' : 'Envío por correo apagado.');
      },
      error: (e: unknown) => {
        this.guardando.set(false);
        this.notificador.error(e, 'No pudimos guardar el envío por correo. Vuelve a intentarlo en un momento.');
      },
    });
  }

  private aplicar(v: EnvioAgendadasVista): void {
    this.guardado.set(v);
    this.fallo.set(null);
    this.borrador.set({ activo: v.activo, frecuencia: v.frecuencia, horaDesde: v.horaDesde, horaHasta: v.horaHasta, destinatarios: v.destinatarios });
    this.texto.set(v.destinatarios.join('\n'));
  }
}
