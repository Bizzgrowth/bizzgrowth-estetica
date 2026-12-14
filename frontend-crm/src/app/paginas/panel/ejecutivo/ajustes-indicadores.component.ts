import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import {
  DIAS_DESERCION_MAX,
  DIAS_DESERCION_MIN,
  DIAS_DESERCION_POR_DEFECTO,
  DIAS_INDICADORES_CORREO,
  DIAS_SEMANA,
  NOMBRE_DIA_SEMANA,
  REPORTE_SEMANAL_POR_DEFECTO,
  horaEnPalabras,
  resumenReporteSemanal,
  type AjustesIndicadores,
  type AjustesIndicadoresVista,
  type DiaSemana,
  type ReporteSemanal,
} from '@bizzgrowth-crm/contratos';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';
import { leerCorreos } from './envio-agendadas.component';
import { IndicadoresGestionService } from './indicadores-gestion.service';

const HORAS = Array.from({ length: 24 }, (_, h) => h);

/** Qué confirmación pide pasar de `antes` a `despues` (null: ninguna). Pura. */
export function confirmacionAjustes(antes: ReporteSemanal, despues: ReporteSemanal): DatosConfirmar | null {
  if (!antes.activo && despues.activo) {
    return {
      titulo: 'Encender el resumen semanal',
      mensaje: `${resumenReporteSemanal(despues, horaEnPalabras)} Lleva cifras, sin nombres de clientes.`,
      detalle: despues.destinatarios.join(', '),
      textoConfirmar: 'Encender',
    };
  }
  if (antes.activo && !despues.activo) {
    return {
      titulo: 'Apagar el resumen semanal',
      mensaje: 'Nadie volverá a recibir el resumen semanal por correo hasta que lo enciendas otra vez. Los ajustes y la lista de correos se conservan.',
      detalle: antes.destinatarios.join(', '),
      textoConfirmar: 'Apagar',
      destructivo: true,
    };
  }
  const quitados = antes.activo ? antes.destinatarios.filter(c => !despues.destinatarios.includes(c)) : [];
  if (quitados.length > 0) {
    return {
      titulo: 'Quitar correos del resumen semanal',
      mensaje: `${quitados.length === 1 ? 'Este correo dejará' : 'Estos correos dejarán'} de recibir el resumen semanal. Los demás lo siguen recibiendo.`,
      detalle: quitados.join(', '),
      textoConfirmar: 'Quitar y guardar',
      destructivo: true,
    };
  }
  return null;
}

/**
 * Al pie de «Indicadores de gestión», plegado: el plazo de deserción y el resumen semanal por correo (día, hora y a
 * quién; apagado por defecto). Encenderlo, apagarlo o quitar correos pide confirmación. Con una sesión de solo
 * lectura se ve quieto.
 */
@Component({
  selector: 'app-ajustes-indicadores',
  standalone: true,
  imports: [SELECTOR_CRM, FormsModule, MatButtonModule, MatDialogModule, MatSlideToggleModule, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './ajustes-indicadores.component.scss',
  template: `
    <details class="aj" data-ajustes-indicadores (toggle)="alAbrir($event)">
      <summary class="aj__resumen">
        <app-icono nombre="correo" [tamanoIcono]="16" />
        <span>Resumen semanal por correo y plazo de deserción</span>
        @if (guardado(); as g) {
          <span class="aj__estado" data-aj-estado>{{ g.reporte.activo ? 'Cada ' + dia(g.reporte.dia) + ', ' + hora(g.reporte.hora) : 'Resumen apagado' }}</span>
        }
      </summary>
      <div class="aj__cuerpo">
        @if (fallo(); as m) {
          <p class="aj__error" role="alert" data-aj-fallo>{{ m }}</p>
        } @else if (reporte(); as r) {
          <section class="aj__grupo" aria-labelledby="aj-envio">
            <h3 class="aj__subtitulo" id="aj-envio">Resumen semanal por correo</h3>
            <p class="aj__ayuda">
              Leads y asesorías agendadas de la semana frente a la anterior, y estos indicadores de los últimos {{ diasCorreo }} días,
              sin nombres de clientes. Por ejemplo, para que la gerencia lo lea cada lunes antes de la reunión.
            </p>
            <mat-slide-toggle [checked]="r.activo" [disabled]="!editable" (change)="cambiar({ activo: $event.checked })" data-aj-activo>
              {{ r.activo ? 'Encendido' : 'Apagado' }}
            </mat-slide-toggle>
            <div class="aj__rejilla">
              <div class="campo">
                <label class="campo__etiqueta" for="aj-dia">Día</label>
                <app-selector id="aj-dia" name="aj-dia" [ngModel]="r.dia" (ngModelChange)="elegirDia($event)" [disabled]="!editable" data-aj-dia>
                  @for (d of dias; track d) { <app-opcion [value]="d">{{ diaMayuscula(d) }}</app-opcion> }
                </app-selector>
              </div>
              <div class="campo">
                <label class="campo__etiqueta" for="aj-hora">Hora</label>
                <app-selector id="aj-hora" name="aj-hora" [ngModel]="r.hora" (ngModelChange)="cambiar({ hora: +$event })" [disabled]="!editable" data-aj-hora>
                  @for (h of horas; track h) { <app-opcion [value]="h">{{ hora(h) }}</app-opcion> }
                </app-selector>
              </div>
            </div>
            <div class="campo">
              <label class="campo__etiqueta" for="aj-correos">A quién (un correo por línea, hasta {{ maximo() }})</label>
              <textarea id="aj-correos" class="aj__correos" [ngModel]="texto()" (ngModelChange)="texto.set($event)" [readOnly]="!editable"
                placeholder="gerencia@negocio.com" data-aj-correos></textarea>
            </div>
            <p class="aj__previa" data-aj-previa>{{ previa() }}</p>
          </section>

          <section class="aj__grupo" aria-labelledby="aj-desercion">
            <h3 class="aj__subtitulo" id="aj-desercion">Plazo de deserción</h3>
            <label class="aj__frase" for="aj-dias">
              Una orden empezada cuenta como abandonada tras
              <input id="aj-dias" class="aj__numero" type="number" [min]="minimo" [max]="maximoDias" step="1" [ngModel]="diasDesercion()"
                (ngModelChange)="diasDesercion.set(+$event)" [readOnly]="!editable" data-aj-dias />
              días sin nada realizado.
            </label>
            <p class="aj__ayuda">Por ejemplo, 60 días: quien hizo la primera sesión de un tratamiento y no vuelve en dos meses.</p>
          </section>

          @if (error(); as m) { <p class="aj__error" role="alert" data-aj-error>{{ m }}</p> }
          @if (guardado()?.reporte?.actualizadoEn; as en) {
            <p class="aj__ayuda">Último cambio: {{ guardado()?.reporte?.actualizadoPor || 'Sin registro' }}, {{ fechaHora(en) }}@if (guardado()?.reporte?.ultimoEnvio; as u) { · Último envío: {{ fechaHora(u) }}}</p>
          }
          @if (editable) {
            <div class="aj__acciones">
              <button matButton type="button" [disabled]="!hayCambios() || guardando()" (click)="descartar()" data-aj-descartar>Descartar</button>
              <button matButton="filled" type="button" [disabled]="!hayCambios() || guardando() || !!error()" (click)="guardar()" data-aj-guardar>Guardar</button>
            </div>
          }
        } @else {
          <p class="aj__ayuda">Cargando…</p>
        }
      </div>
    </details>
  `,
})
export class AjustesIndicadoresComponent {
  private servicio = inject(IndicadoresGestionService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);

  /** Avisa cuando se guardó: el plazo de deserción cambia las cifras. */
  readonly guardado$ = output<void>({ alias: 'guardado' });

  readonly editable = puedeEscribir(this.sesion, 'panel:ejecutivo');
  readonly horas = HORAS;
  readonly dias = DIAS_SEMANA;
  readonly diasCorreo = DIAS_INDICADORES_CORREO;
  readonly minimo = DIAS_DESERCION_MIN;
  readonly maximoDias = DIAS_DESERCION_MAX;

  readonly guardado = signal<AjustesIndicadoresVista | null>(null);
  readonly reporte = signal<ReporteSemanal | null>(null);
  readonly texto = signal('');
  readonly diasDesercion = signal(DIAS_DESERCION_POR_DEFECTO);
  readonly fallo = signal<string | null>(null);
  readonly guardando = signal(false);
  private leido = false;

  readonly maximo = computed(() => this.guardado()?.reporte.maximo ?? 10);
  readonly lectura = computed(() => leerCorreos(this.texto()));
  readonly nuevo = computed<AjustesIndicadores>(() => ({
    diasDesercion: this.diasDesercion(),
    reporte: { ...(this.reporte() ?? REPORTE_SEMANAL_POR_DEFECTO), destinatarios: this.lectura().correos },
  }));
  readonly previa = computed(() => resumenReporteSemanal(this.nuevo().reporte, horaEnPalabras));
  readonly error = computed(() => {
    const { correos, malos } = this.lectura();
    const n = this.nuevo();
    if (malos.length) return `«${malos[0]!.slice(0, 60)}» no parece un correo. Debe verse como nombre@dominio.com.`;
    if (correos.length > this.maximo()) return `Caben como mucho ${this.maximo()} correos.`;
    if (n.reporte.activo && correos.length === 0) return 'Agrega al menos un correo para encenderlo.';
    if (!Number.isInteger(n.diasDesercion) || n.diasDesercion < DIAS_DESERCION_MIN || n.diasDesercion > DIAS_DESERCION_MAX) {
      return `El plazo de deserción va de ${DIAS_DESERCION_MIN} a ${DIAS_DESERCION_MAX} días.`;
    }
    return null;
  });
  readonly hayCambios = computed(() => {
    const g = this.guardado();
    if (!g) return false;
    const n = this.nuevo();
    return (
      g.diasDesercion !== n.diasDesercion ||
      g.reporte.activo !== n.reporte.activo ||
      g.reporte.dia !== n.reporte.dia ||
      g.reporte.hora !== n.reporte.hora ||
      g.reporte.destinatarios.join(',') !== n.reporte.destinatarios.join(',')
    );
  });

  /** Lee los ajustes la primera vez que se abre. */
  alAbrir(evento: Event): void {
    if (this.leido || !(evento.target as HTMLDetailsElement).open) return;
    this.leido = true;
    this.servicio.ajustes().subscribe({
      next: v => this.aplicar(v),
      error: () => this.fallo.set('No pudimos leer los ajustes. Vuelve a intentarlo en un momento.'),
    });
  }

  cambiar(parte: Partial<ReporteSemanal>): void {
    const r = this.reporte();
    if (r) this.reporte.set({ ...r, ...parte });
  }

  elegirDia(valor: unknown): void {
    const n = Number(valor);
    if (this.dias.includes(n as DiaSemana)) this.cambiar({ dia: n as DiaSemana });
  }

  descartar(): void {
    const g = this.guardado();
    if (g) this.aplicar(g);
  }

  /** Encender, apagar o quitar correos pide confirmación. */
  guardar(): void {
    const g = this.guardado();
    const n = this.nuevo();
    if (!g || this.error() || !this.hayCambios() || this.guardando()) return;
    const datos = confirmacionAjustes(g.reporte, n.reporte);
    if (!datos) {
      this.enviar(n);
      return;
    }
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe((confirmado: unknown) => {
        if (confirmado === true) this.enviar(n);
      });
  }

  dia(d: DiaSemana): string {
    return NOMBRE_DIA_SEMANA[d];
  }
  diaMayuscula(d: DiaSemana): string {
    const n = NOMBRE_DIA_SEMANA[d];
    return n.charAt(0).toUpperCase() + n.slice(1);
  }
  hora(h: number): string {
    return horaEnPalabras(h);
  }
  fechaHora(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  private enviar(cambio: AjustesIndicadores): void {
    this.guardando.set(true);
    this.servicio.guardarAjustes(cambio).subscribe({
      next: v => {
        this.guardando.set(false);
        this.aplicar(v);
        this.notificador.exito('Ajustes guardados.');
        this.guardado$.emit();
      },
      error: (e: unknown) => {
        this.guardando.set(false);
        this.notificador.error(e, 'No pudimos guardar los ajustes. Vuelve a intentarlo en un momento.');
      },
    });
  }

  private aplicar(v: AjustesIndicadoresVista): void {
    this.guardado.set(v);
    this.fallo.set(null);
    this.reporte.set({ activo: v.reporte.activo, dia: v.reporte.dia, hora: v.reporte.hora, destinatarios: v.reporte.destinatarios });
    this.texto.set(v.reporte.destinatarios.join('\n'));
    this.diasDesercion.set(v.diasDesercion);
  }
}
