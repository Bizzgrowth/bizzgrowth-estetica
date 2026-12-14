import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatSlideToggleModule, type MatSlideToggleChange } from '@angular/material/slide-toggle';
import {
  AYUDA_ALERTA_TURNO,
  MOTIVOS_ALERTA_TURNO,
  NOMBRE_MOTIVO_ALERTA_TURNO,
  type AjustesAlertaTurno,
  type MotivoAlertaTurno,
  type VistaAlertasTurno,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { confirmar } from '../../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { ApiService, esErrorApi } from '../../../../core/shared/services/api.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../../core/shared/services/sesion.service';
import { fechaHoraNegocio } from '../../../../core/shared/utilidades/formato';
import { SoloLecturaIaComponent } from '../comun/avisos-ia.component';
import { IaEstado } from '../ia-estado.service';
import { PERMISO_IA } from '../vistas-ia';
import { SELECTOR_CRM } from '../../../../core/shared/components/selector';

const DIAS = [
  { n: 1, corto: 'Lun' },
  { n: 2, corto: 'Mar' },
  { n: 3, corto: 'Mié' },
  { n: 4, corto: 'Jue' },
  { n: 5, corto: 'Vie' },
  { n: 6, corto: 'Sáb' },
  { n: 0, corto: 'Dom' },
] as const;
const NOMBRE_CANAL: Readonly<Record<string, string>> = { mencion: 'mención', asignacion: 'asignación', whatsapp: 'WhatsApp' };
const NOMBRE_ESTADO: Readonly<Record<string, string>> = { enviada: 'Avisada', parcial: 'Avisada en parte', sin_turno: 'Nadie de turno', fallida: 'No se pudo avisar' };

/**
 * (A): «Alertas al turno». Cuando la IA deja un caso para el equipo por urgencia, caso delicado o queja, el CRM avisa a
 * quien está de turno. Apagado por defecto. Aplica al instante (no pasa por el borrador). El aviso lleva motivo, línea y enlace.
 */
@Component({
  selector: 'app-alertas-turno-ia',
  standalone: true,
  imports: [SELECTOR_CRM, MatSlideToggleModule, AyudaComponent, CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, SoloLecturaIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <app-cabecera-pagina titulo="Alertas al turno" descripcion="Avisa a quien está de turno cuando la IA pasa una urgencia, un caso delicado o una queja." />
    @if (cargando()) {
      <app-cargando-marca texto="Cargando las alertas…" />
    } @else if (errorCarga(); as e) {
      <app-estado-vacio icono="error" variante="error" titulo="No pudimos cargar las alertas" [descripcion]="e" textoAccion="Reintentar" (accion)="cargar()" />
    } @else if (vista(); as v) {
      <div class="ia-pagina" data-prueba="alertas-turno">
        @if (!puedeEditar()) {
          <app-solo-lectura-ia />
        }
        <!-- el interruptor en la cabecera de la tarjeta; casillas y campos en rejilla alineada. -->
        <section class="crm-tarjeta ia-tarjeta" aria-labelledby="turno-titulo">
          <div class="ia-tarjeta__cabeza">
            <div class="ia-etiqueta">
              <h2 id="turno-titulo" class="ia-tarjeta__titulo">Avisar al turno</h2>
              <app-ayuda tema="las alertas al turno" [texto]="ayuda.activo" />
            </div>
            <span class="ia-tarjeta__interruptor">
              <span aria-hidden="true">{{ v.ajustes.activo ? 'Encendidas' : 'Apagadas' }}</span>
              <mat-slide-toggle [checked]="v.ajustes.activo" aria-labelledby="turno-titulo" [disabled]="!puedeEditar() || guardando()" (change)="encender($event)" data-interruptor-alertas />
            </span>
          </div>
          <fieldset class="campo" [disabled]="!puedeEditar() || guardando()">
            <legend class="campo__etiqueta ia-etiqueta">En qué casos se avisa <app-ayuda tema="los motivos" [texto]="ayuda.motivos" /></legend>
            <div class="ia-casillas">
              @for (m of motivos; track m) {
                <label class="ia-casilla"><input type="checkbox" [checked]="v.ajustes.motivos.includes(m)" (change)="alternarMotivo(m)" [attr.data-motivo]="m" /> {{ nombreMotivo[m] }}</label>
              }
            </div>
          </fieldset>
          <fieldset class="campo" [disabled]="!puedeEditar() || guardando()">
            <legend class="campo__etiqueta">Cómo se avisa</legend>
            <div class="ia-casillas">
              <label class="ia-casilla"><input type="checkbox" [checked]="v.ajustes.mencionar" (change)="cambiar({ mencionar: !v.ajustes.mencionar })" data-mencionar /> Nota que nombra a la persona <app-ayuda tema="la mención" [texto]="ayuda.mencionar" /></label>
              <label class="ia-casilla"><input type="checkbox" [checked]="v.ajustes.asignar" (change)="cambiar({ asignar: !v.ajustes.asignar })" data-asignar /> Asignarle la conversación <app-ayuda tema="asignar" [texto]="ayuda.asignar" /></label>
              <label class="ia-casilla"><input type="checkbox" [checked]="v.ajustes.whatsappActivo" (change)="cambiar({ whatsappActivo: !v.ajustes.whatsappActivo })" data-whatsapp /> También por WhatsApp <app-ayuda tema="WhatsApp" [texto]="ayuda.whatsapp" /></label>
            </div>
          </fieldset>
          <div class="ia-rejilla crm-form-rejilla">
            <div class="campo">
              <div class="ia-etiqueta"><label class="campo__etiqueta" for="turno-respaldo">Si nadie está de turno</label><app-ayuda tema="el respaldo" [texto]="ayuda.respaldo" /></div>
              <div class="campo__caja">
                <app-selector class="campo__input" id="turno-respaldo" [disabled]="!puedeEditar() || guardando()" [valor]="v.ajustes.respaldoUsuarioId ?? ''" (cambio)="cambiar({ respaldoUsuarioId: $event || null })">
                  <app-opcion value="">No avisar a nadie</app-opcion>
                  @for (p of v.personas; track p.id) {
                    <app-opcion [value]="p.id">{{ p.nombre }}</app-opcion>
                  }
                </app-selector>
              </div>
            </div>
            <div class="campo">
              <div class="ia-etiqueta"><label class="campo__etiqueta" for="turno-repetir">No repetir antes de</label><app-ayuda tema="no repetir" [texto]="ayuda.repetir" /></div>
              <div class="campo__caja">
                <input class="campo__input" id="turno-repetir" type="number" min="1" max="1440" [disabled]="!puedeEditar() || guardando()" [value]="v.ajustes.minutosSinRepetir" (change)="cambiar({ minutosSinRepetir: +$any($event.target).value })" />
                <span class="campo__unidad">minutos</span>
              </div>
            </div>
            @if (v.ajustes.whatsappActivo) {
              <div class="campo">
                <label class="campo__etiqueta" for="turno-plantilla">Plantilla de WhatsApp aprobada</label>
                <div class="campo__caja"><input class="campo__input" id="turno-plantilla" type="text" maxlength="100" [disabled]="!puedeEditar() || guardando()" [value]="v.ajustes.whatsappPlantilla ?? ''" (change)="cambiar({ whatsappPlantilla: $any($event.target).value.trim() || null })" /></div>
              </div>
            }
          </div>
        </section>

        <section class="crm-tarjeta ia-tarjeta" aria-labelledby="turno-quien">
          <div class="ia-etiqueta"><h2 id="turno-quien" class="ia-tarjeta__titulo">Quién está de turno</h2><app-ayuda tema="los turnos" [texto]="ayuda.franjas" /></div>
          <ul class="ia-filas-datos">
            @for (f of v.franjas; track f.id) {
              <li class="ia-fila-dato" [attr.data-franja]="f.id">
                <span class="ia-fila__cuerpo">
                  <span class="ia-fila-dato__nombre">{{ f.usuarioNombre }}</span>
                  <span class="ia-fila__resumen">{{ diasTexto(f.dias) }} · de {{ f.desde }} a {{ f.hasta }}{{ f.hasta <= f.desde ? ' (sigue al día siguiente)' : '' }}{{ f.whatsappNumero ? ' · WhatsApp ' + f.whatsappNumero : '' }}</span>
                </span>
                @if (puedeEditar()) {
                  <button type="button" class="ia-boton ia-boton--chico" [disabled]="guardando()" (click)="quitar(f)" data-quitar-franja>Quitar</button>
                }
              </li>
            } @empty {
              <li class="ia-fila-dato"><span class="ia-suave" data-sin-franjas>Todavía no hay turnos: no se avisa a nadie.</span></li>
            }
          </ul>
          @if (puedeEditar()) {
            <!-- QA: una sola rejilla sin zigzag. Persona (ancha) | Desde | Hasta en una fila, Días debajo a lo ancho y
                 el botón al final a la derecha; en el celular, Persona arriba y las dos horas lado a lado. -->
            <div class="ia-nueva ia-nueva--turno">
              <h3 class="ia-subtitulo">Agregar turno</h3>
              <div class="ia-rejilla crm-form-rejilla ia-turno" [class.ia-turno--wa]="v.ajustes.whatsappActivo">
                <div class="campo ia-turno__persona">
                  <label class="campo__etiqueta" for="turno-persona">Persona</label>
                  <div class="campo__caja">
                    <app-selector class="campo__input" id="turno-persona" [valor]="nueva().usuarioId" (cambio)="poner('usuarioId', $event)">
                      <app-opcion value="">Elige una persona</app-opcion>
                      @for (p of v.personas; track p.id) {
                        <app-opcion [value]="p.id">{{ p.nombre }}{{ p.chatwootVinculado ? '' : ' (sin usuario de Chatwoot)' }}</app-opcion>
                      }
                    </app-selector>
                  </div>
                </div>
                <div class="campo">
                  <label class="campo__etiqueta" for="turno-desde">Desde</label>
                  <div class="campo__caja"><input class="campo__input" id="turno-desde" type="time" [value]="nueva().desde" (change)="poner('desde', $any($event.target).value)" /></div>
                </div>
                <div class="campo">
                  <label class="campo__etiqueta" for="turno-hasta">Hasta</label>
                  <div class="campo__caja"><input class="campo__input" id="turno-hasta" type="time" [value]="nueva().hasta" (change)="poner('hasta', $any($event.target).value)" /></div>
                </div>
                @if (v.ajustes.whatsappActivo) {
                  <div class="campo ia-turno__wa">
                    <label class="campo__etiqueta" for="turno-wa">WhatsApp interno (con indicativo)</label>
                    <div class="campo__caja"><input class="campo__input" id="turno-wa" type="text" placeholder="+573001112233" [value]="nueva().whatsappNumero" (change)="poner('whatsappNumero', $any($event.target).value)" /></div>
                  </div>
                }
                <div class="campo ia-turno__dias" role="group" aria-labelledby="turno-dias">
                  <span class="campo__etiqueta" id="turno-dias">Días</span>
                  <div class="ia-casillas">
                    @for (d of dias; track d.n) {
                      <label class="ia-casilla"><input type="checkbox" [checked]="nueva().dias.includes(d.n)" (change)="alternarDia(d.n)" [attr.data-dia]="d.n" /> {{ d.corto }}</label>
                    }
                  </div>
                </div>
              </div>
              <div class="ia-acciones">
                <button type="button" class="ia-boton ia-boton--primario" [disabled]="guardando() || !franjaCompleta()" (click)="agregar()" data-agregar-franja>Agregar turno</button>
              </div>
            </div>
          }
        </section>

        <section class="crm-tarjeta ia-tarjeta" aria-label="Últimos avisos">
          <h2 class="ia-subtitulo">Últimos avisos</h2>
          <ol class="ia-lista">
            @for (e of v.ultimas; track e.id) {
              <li class="ia-fila" data-envio>
                <div class="ia-fila__cuerpo">
                  <span class="ia-fila__titulo">Conversación #{{ e.conversacionId }} · {{ nombreMotivoDe(e.motivo) }}</span>
                  <span class="ia-fila__resumen">{{ fechaHora(e.creadoEn) }} · {{ nombreEstado[e.estado] ?? e.estado }}{{ e.usuarioNombre ? ' · ' + e.usuarioNombre : '' }}{{ e.canales.length ? ' · ' + canales(e.canales) : '' }}{{ e.detalle ? ' · ' + e.detalle : '' }}</span>
                </div>
              </li>
            } @empty {
              <li><p class="ia-suave">Todavía no se ha avisado a nadie.</p></li>
            }
          </ol>
        </section>
      </div>
    }
  `,
})
export class AlertasTurnoIaComponent {
  private api = inject(ApiService);
  private estadoIa = inject(IaEstado);
  private sesion = inject(SesionService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);

  readonly ayuda = AYUDA_ALERTA_TURNO;
  readonly motivos = MOTIVOS_ALERTA_TURNO;
  readonly nombreMotivo = NOMBRE_MOTIVO_ALERTA_TURNO;
  readonly nombreEstado = NOMBRE_ESTADO;
  readonly dias = DIAS;
  readonly vista = signal<VistaAlertasTurno | null>(null);
  readonly cargando = signal(true);
  readonly errorCarga = signal<string | null>(null);
  readonly guardando = signal(false);
  readonly nueva = signal({ usuarioId: '', dias: [] as number[], desde: '08:00', hasta: '18:00', whatsappNumero: '' });
  readonly puedeEditar = computed(() => this.estadoIa.permisos().gestionar && puedeEscribir(this.sesion, PERMISO_IA));
  readonly franjaCompleta = computed(() => this.nueva().usuarioId !== '' && this.nueva().dias.length > 0 && this.nueva().desde !== this.nueva().hasta);

  constructor() {
    this.cargar();
  }

  cargar(): void {
    this.api.get<VistaAlertasTurno>('ia/alertas-turno').subscribe({
      next: v => {
        this.vista.set(v);
        this.cargando.set(false);
        this.errorCarga.set(null);
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.errorCarga.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar las alertas.');
      },
    });
  }

  cambiar(cambio: Partial<AjustesAlertaTurno>): void {
    if (!this.puedeEditar() || this.guardando()) return;
    this.guardando.set(true);
    this.api.patch<VistaAlertasTurno>('ia/alertas-turno', cambio).subscribe({
      next: v => this.listo(v, 'Guardado.'),
      error: (e: unknown) => this.fallo(e, 'No pudimos guardarlo. Vuelve a intentarlo en un momento.'),
    });
  }

  /** El interruptor muestra lo guardado hasta que el servidor responde (si falla, no queda encendido de mentira). */
  encender(evento: MatSlideToggleChange): void {
    evento.source.checked = !evento.checked;
    this.cambiar({ activo: evento.checked });
  }

  alternarMotivo(m: MotivoAlertaTurno): void {
    const actuales = this.vista()?.ajustes.motivos ?? [];
    this.cambiar({ motivos: actuales.includes(m) ? actuales.filter(x => x !== m) : [...actuales, m] });
  }

  poner(campo: 'usuarioId' | 'desde' | 'hasta' | 'whatsappNumero', valor: string): void {
    this.nueva.update(n => ({ ...n, [campo]: valor }));
  }

  alternarDia(d: number): void {
    this.nueva.update(n => ({ ...n, dias: n.dias.includes(d) ? n.dias.filter(x => x !== d) : [...n.dias, d] }));
  }

  agregar(): void {
    if (!this.puedeEditar() || this.guardando() || !this.franjaCompleta()) return;
    const n = this.nueva();
    this.guardando.set(true);
    this.api.post<VistaAlertasTurno>('ia/alertas-turno/franjas', { usuarioId: n.usuarioId, dias: n.dias, desde: n.desde, hasta: n.hasta, whatsappNumero: n.whatsappNumero.trim() || null }).subscribe({
      next: v => {
        this.nueva.set({ usuarioId: '', dias: [], desde: '08:00', hasta: '18:00', whatsappNumero: '' });
        this.listo(v, 'Turno agregado.');
      },
      error: (e: unknown) => this.fallo(e, 'No pudimos agregar el turno. Vuelve a intentarlo en un momento.'),
    });
  }

  /** Pide confirmación: en esas horas esa persona deja de recibir los avisos. */
  quitar(franja: VistaAlertasTurno['franjas'][number]): void {
    if (!this.puedeEditar() || this.guardando()) return;
    confirmar(this.dialogo, {
      titulo: 'Quitar el turno',
      mensaje: 'En esos días y horas esta persona deja de recibir los avisos de la IA. Los avisos ya enviados y los demás turnos no cambian. Para volver a avisarle, agrega el turno otra vez.',
      detalle: `${franja.usuarioNombre} · ${this.diasTexto(franja.dias)} · de ${franja.desde} a ${franja.hasta}`,
      textoConfirmar: 'Quitar',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.quitarConfirmado(franja.id);
    });
  }

  private quitarConfirmado(id: string): void {
    this.guardando.set(true);
    this.api.delete<VistaAlertasTurno>(`ia/alertas-turno/franjas/${encodeURIComponent(id)}`).subscribe({
      next: v => this.listo(v, 'Turno quitado.'),
      error: (e: unknown) => this.fallo(e, 'No pudimos quitar el turno. Vuelve a intentarlo en un momento.'),
    });
  }

  diasTexto(dias: number[]): string {
    return DIAS.filter(d => dias.includes(d.n)).map(d => d.corto).join(', ');
  }
  nombreMotivoDe(m: string): string {
    return (NOMBRE_MOTIVO_ALERTA_TURNO as Record<string, string>)[m] ?? m;
  }
  canales(c: string[]): string {
    return c.map(x => NOMBRE_CANAL[x] ?? x).join(', ');
  }
  fechaHora(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  private listo(v: VistaAlertasTurno, mensaje: string): void {
    this.guardando.set(false);
    this.vista.set(v);
    this.notificador.exito(mensaje);
  }
  private fallo(e: unknown, mensaje: string): void {
    this.guardando.set(false);
    this.notificador.error(e, mensaje);
  }
}
