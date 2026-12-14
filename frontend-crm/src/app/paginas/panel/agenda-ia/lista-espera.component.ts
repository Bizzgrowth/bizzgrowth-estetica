import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import {
  AYUDA_LISTA_ESPERA,
  NOMBRE_ESTADO_LISTA_ESPERA,
  NOMBRE_FRANJA_LISTA_ESPERA,
  type AccionListaEspera,
  type AjustesListaEspera,
  type EntradaListaEspera,
  type VistaListaEspera,
} from '@bizzgrowth-crm/contratos';
import { confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { ApiService, esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { fechaNegocio, fechaHoraNegocio, desfaseNegocio } from '../../../core/shared/utilidades/formato';

/**
 * (B): «Lista de espera» dentro de «Agenda de la IA». Quien confirma citas (`agenda-ia:ver`, sin rol de solo lectura) ve
 * a quién se anotó cuando no había cupo, cuáles ya tienen un cupo liberado y marca que avisó, que agendó o que descarta.
 * Las reglas (encender, «La IA avisa», cuántos días vale) las cambia quien administra la agenda (`agenda-ia:administrar`).
 * Sin nombres ni teléfonos: el número de la conversación para abrirla en Chatwoot.
 */
@Component({
  selector: 'app-lista-espera',
  standalone: true,
  imports: [MatButtonModule, AyudaComponent, BadgeEstadoComponent, CargandoMarcaComponent, EstadoVacioComponent],
  styleUrl: './agenda-ia.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="crm-tarjeta bloque" data-bloque="lista-espera" aria-labelledby="ia-espera-titulo">
      <div class="bloque__barra">
        <div class="flex flex-center">
          <h2 class="bloque__titulo" id="ia-espera-titulo">Lista de espera</h2>
          <app-ayuda tema="la lista de espera" [texto]="ayuda.activa" />
        </div>
        @if (vista(); as v) {
          <span class="secundario" data-estado-lista>{{ v.ajustes.activa ? 'Encendida' : 'Apagada: la IA no ofrece anotar a nadie' }}</span>
        }
      </div>
      <p class="bloque__ayuda">
        Clientes que pidieron un horario sin cupo y aceptaron quedar anotadas. Cuando se libera un cupo que les sirve, aparece marcado. Busca la conversación en Chatwoot por su número.
      </p>
      @if (cargando()) {
        <app-cargando-marca variante="linea" texto="Cargando…" />
      } @else if (fallo(); as mensaje) {
        <app-estado-vacio icono="error" variante="error" titulo="No pudimos leer la lista" [descripcion]="mensaje" textoAccion="Reintentar" (accion)="cargar()" />
      } @else if (vista(); as v) {
        @if (puedeAdministrar) {
          <div class="bloque__barra reglas-lista-espera" data-reglas-lista>
            <label><input type="checkbox" [checked]="v.ajustes.activa" [disabled]="guardando()" (change)="alternarLista($event)" data-lista-activa /> Ofrecer la lista de espera</label>
            <span class="reglas-lista-espera__grupo">
              <label><input type="checkbox" [checked]="v.ajustes.iaAvisa" [disabled]="guardando()" (change)="cambiar({ iaAvisa: !v.ajustes.iaAvisa })" data-lista-ia-avisa /> La IA avisa cuando se libera un cupo</label>
              <app-ayuda tema="que la IA avise" [texto]="ayuda.iaAvisa" />
            </span>
            <span class="reglas-lista-espera__grupo">
              <label>
                Vale
                <input type="number" min="1" max="120" [value]="v.ajustes.vigenciaDias" [disabled]="guardando()" (change)="cambiar({ vigenciaDias: +$any($event.target).value })" /> días
              </label>
              <app-ayuda tema="cuántos días vale" [texto]="ayuda.vigencia" />
            </span>
          </div>
        }
        @if (v.entradas.length === 0) {
          <app-estado-vacio icono="agenda" titulo="Nadie en la lista" descripcion="Cuando no haya cupo y el cliente acepte, queda anotada aquí." />
        } @else {
          <div class="tabla-desplazable">
            <table class="tabla">
              <thead>
                <tr>
                  <th scope="col">Conversación</th>
                  <th scope="col">Servicio</th>
                  <th scope="col">Profesional</th>
                  <th scope="col">Pidió</th>
                  <th scope="col">Estado</th>
                  <th scope="col" class="tabla__acciones-columna"><span class="visualmente-oculto">Acciones</span></th>
                </tr>
              </thead>
              <tbody>
                @for (e of v.entradas; track e.id) {
                  <tr [attr.data-espera]="e.id">
                    <th scope="row" class="tabla__nombre crm-cifra">#{{ e.conversacionId }}</th>
                    <td>{{ e.servicio ?? '—' }}</td>
                    <td>{{ e.profesional ?? '—' }}</td>
                    <td>{{ e.fecha ? dia(e.fecha) : 'Cualquier día' }} · {{ franja[e.franja] }}</td>
                    <td>
                      <app-badge-estado [tonoBadge]="tono(e)" [etiqueta]="estado[e.estado]" />
                      @if (e.estado === 'cupo_liberado' && e.cupoInicio) {
                        <div class="secundario" data-cupo>Cupo: {{ fechaHora(e.cupoInicio) }}</div>
                        @if (e.avisoIaFallo) {
                          <div class="secundario" data-fallo-ia>La IA no pudo avisarle ({{ motivoFallo(e.avisoIaFallo) }}): avísale tú.</div>
                        }
                      }
                      @if (e.estado === 'avisada') {
                        <div class="secundario">{{ e.avisadaPorIa ? 'Le avisó la IA' : 'Le avisó ' + (e.avisadaPor ?? 'una asesora') }}</div>
                      }
                    </td>
                    <td class="tabla__acciones">
                      @if (puedeMarcar) {
                        @if (e.estado === 'esperando' || e.estado === 'cupo_liberado') {
                          <button mat-stroked-button type="button" [disabled]="guardando()" (click)="accion(e, 'avisada')" data-accion="avisada">Ya le avisé</button>
                        }
                        @if (e.estado === 'avisada' || e.estado === 'cupo_liberado') {
                          <button mat-stroked-button type="button" [disabled]="guardando()" (click)="accion(e, 'agendada')" data-accion="agendada">Quedó agendada</button>
                        }
                        @if (e.estado === 'esperando' || e.estado === 'cupo_liberado' || e.estado === 'avisada') {
                          <button mat-button type="button" [disabled]="guardando()" (click)="accion(e, 'descartada')" data-accion="descartada">Descartar</button>
                        }
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      }
    </section>
  `,
})
export class ListaEsperaComponent implements OnInit {
  private api = inject(ApiService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private dialogo = inject(MatDialog);

  readonly ayuda = AYUDA_LISTA_ESPERA;
  readonly estado = NOMBRE_ESTADO_LISTA_ESPERA;
  readonly franja = NOMBRE_FRANJA_LISTA_ESPERA;
  /** AUDITORÍA la ve, pero no escribe (la API responde 403). */
  readonly puedeMarcar = puedeEscribir(this.sesion, 'agenda-ia:ver');
  readonly puedeAdministrar = puedeEscribir(this.sesion, 'agenda-ia:administrar');
  readonly vista = signal<VistaListaEspera | null>(null);
  readonly cargando = signal(true);
  readonly fallo = signal<string | null>(null);
  readonly guardando = signal(false);

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.api.get<VistaListaEspera>('agenda-ia/lista-espera').subscribe({
      next: v => {
        this.vista.set(v);
        this.cargando.set(false);
        this.fallo.set(null);
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.fallo.set(esErrorApi(e) ? e.mensaje : 'No pudimos leer la lista de espera.');
      },
    });
  }

  cambiar(cambio: Partial<AjustesListaEspera>): void {
    if (!this.puedeAdministrar || this.guardando()) return;
    this.guardando.set(true);
    this.api.patch<VistaListaEspera>('agenda-ia/lista-espera/ajustes', cambio).subscribe({
      next: v => this.listo(v, 'Guardado.'),
      error: (e: unknown) => this.error(e, 'No pudimos guardar el cambio. Vuelve a intentarlo en un momento.'),
    });
  }

  /** Encender va directo; apagar pregunta (sin rojo: se vuelve a encender aquí). Cancelado, la casilla vuelve a su sitio. */
  alternarLista(evento: Event): void {
    const casilla = evento.target as HTMLInputElement;
    const activa = this.vista()?.ajustes.activa ?? false;
    if (!activa) {
      this.cambiar({ activa: true });
      return;
    }
    casilla.checked = true;
    confirmar(this.dialogo, {
      titulo: 'Apagar la lista de espera',
      mensaje:
        'La IA deja de ofrecer anotar a quien no encuentra cupo. Los clientes anotadas se quedan en la lista, pero mientras esté apagada no se marcan los cupos que se liberen ni la IA les avisa. Se vuelve a encender aquí mismo.',
      textoConfirmar: 'Apagar',
    }).subscribe(si => {
      if (si) this.cambiar({ activa: false });
    });
  }

  /** «Ya le avisé» y «Quedó agendada» van directo; «Descartar» la saca de la lista, así que pregunta antes. */
  accion(e: EntradaListaEspera, accion: AccionListaEspera): void {
    if (!this.puedeMarcar || this.guardando()) return;
    if (accion !== 'descartada') {
      this.enviarAccion(e, accion);
      return;
    }
    confirmar(this.dialogo, {
      titulo: 'Descartar de la lista de espera',
      mensaje:
        'Sale de la lista: ya no se le marca cuando se libere un cupo y la IA no le avisa. La conversación en Chatwoot no cambia. Si vuelve a pedir, se anota de nuevo.',
      detalle: `Conversación ${e.conversacionId} · ${e.servicio ?? 'Sin servicio'}`,
      textoConfirmar: 'Descartar',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.enviarAccion(e, accion);
    });
  }

  private enviarAccion(e: EntradaListaEspera, accion: AccionListaEspera): void {
    this.guardando.set(true);
    this.api.post<VistaListaEspera>(`agenda-ia/lista-espera/${encodeURIComponent(e.id)}/accion`, { accion }).subscribe({
      next: v => this.listo(v, 'Listo.'),
      error: (err: unknown) => this.error(err, 'No pudimos guardar el cambio. Vuelve a intentarlo en un momento.'),
    });
  }

  tono(e: EntradaListaEspera): 'exito' | 'aviso' | 'neutro' {
    return e.estado === 'cupo_liberado' ? 'exito' : e.estado === 'esperando' ? 'aviso' : 'neutro';
  }
  dia(fecha: string): string {
    return fechaNegocio(`${fecha}T12:00:00${desfaseNegocio(fecha, '12:00')}`);
  }
  fechaHora(iso: string): string {
    return fechaHoraNegocio(iso);
  }
  motivoFallo(m: string): string {
    return m === 'fuera_de_ventana' ? 'pasaron más de 23 horas desde su último mensaje' : 'la conversación ya no la atiende la IA o no se pudo enviar el mensaje';
  }

  private listo(v: VistaListaEspera, mensaje: string): void {
    this.guardando.set(false);
    this.vista.set(v);
    this.notificador.exito(mensaje);
  }
  private error(e: unknown, mensaje: string): void {
    this.guardando.set(false);
    this.notificador.error(e, mensaje);
  }
}
