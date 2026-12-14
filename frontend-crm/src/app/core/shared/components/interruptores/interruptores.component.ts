import { ChangeDetectionStrategy, Component, Injectable, OnInit, inject, input, output, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import type { CambiarInterruptorDelPanelEntrada, InterruptorVista, PantallaInterruptor } from '@bizzgrowth-crm/contratos';
import { Observable } from 'rxjs';
import { ApiService, esErrorApi } from '../../services/api.service';
import { NotificadorService } from '../../services/notificador.service';
import { fechaHoraNegocio } from '../../utilidades/formato';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../icono/icono.component';

/** Los interruptores del negocio (migración 195): ver los de una pantalla y cambiarlos. El permiso lo exige el backend. */
@Injectable({ providedIn: 'root' })
export class InterruptoresService {
  private api = inject(ApiService);

  dePantalla(pantalla: PantallaInterruptor): Observable<InterruptorVista[]> {
    return this.api.get<InterruptorVista[]>(`interruptores/${encodeURIComponent(pantalla)}`);
  }

  cambiar(clave: string, cambio: CambiarInterruptorDelPanelEntrada): Observable<InterruptorVista[]> {
    return this.api.put<InterruptorVista[]>(`interruptores/${encodeURIComponent(clave)}`, cambio);
  }
}

const APAGAR_GENERAL = 'Deja de hacerlo solo desde ahora. Lo que ya hizo se conserva y puedes volver a encenderlo cuando quieras.';

/**
 * Las funciones de un módulo que el negocio enciende y apaga sola, con una frase de qué hace cada una, quién la cambió y
 * cuándo, y los números que se ajustan (minutos, topes). Si el servidor tiene puesto el freno de emergencia, se ve
 * apagada, sin poder cambiarla, y dice por qué. Lo que toca a clientes se confirma al encender y al apagar; lo demás, al
 * apagar. Sin permiso del módulo, no se pinta nada.
 */
@Component({
  selector: 'app-interruptores',
  standalone: true,
  imports: [MatButtonModule, MatSlideToggleModule, IconoComponent],
  template: `
    @if (fallo(); as mensaje) {
      <section class="crm-tarjeta ic" [attr.aria-label]="titulo()" data-prueba="interruptores">
        <p class="ic-fallo" role="alert" data-prueba="fallo-interruptores">
          <app-icono nombre="alerta" [tamanoIcono]="18" />
          <span>{{ mensaje }}</span>
          <button matButton type="button" (click)="cargar()">Reintentar</button>
        </p>
      </section>
    } @else if (interruptores().length > 0) {
      <section class="crm-tarjeta ic" [attr.aria-labelledby]="'ic-titulo-' + pantalla()" data-prueba="interruptores" [attr.data-pantalla]="pantalla()">
        <header class="ic-cabecera">
          <h2 class="ic-titulo" [id]="'ic-titulo-' + pantalla()">{{ titulo() }}</h2>
          @if (ayuda()) {
            <p class="ic-ayuda">{{ ayuda() }}</p>
          }
        </header>
        <ul class="ic-lista">
          @for (i of interruptores(); track i.clave) {
            <li class="ic-fila" data-prueba="interruptor-panel" [attr.data-clave]="i.clave">
              <div class="ic-fila__principal">
                <div class="ic-fila__texto">
                  <span class="ic-fila__titulo" [id]="'ic-' + i.clave">{{ i.titulo }}</span>
                  <span class="ic-fila__ayuda">{{ i.ayuda }}</span>
                  @if (i.motivo) {
                    <span class="ic-fila__motivo" data-prueba="motivo">{{ i.motivo }}</span>
                  }
                  @if (i.cambiadoPor || i.cambiadoEn) {
                    <span class="ic-fila__quien">{{ ultimoCambio(i) }}</span>
                  }
                </div>
                @if (i.conInterruptor) {
                  <mat-slide-toggle
                    class="ic-fila__control"
                    data-prueba="conmutador"
                    [checked]="i.encendido"
                    [disabled]="!i.editable || guardando() === i.clave"
                    [attr.aria-labelledby]="'ic-' + i.clave"
                    (change)="cambiar(i, $event.checked, $event.source)"
                  >
                    {{ i.encendido ? 'Encendido' : 'Apagado' }}
                  </mat-slide-toggle>
                }
              </div>
              @if (i.parametros.length > 0) {
                <!-- Lo que solo se ajusta (listas largas) va plegado para no tapar la pantalla; lo demás, a la vista. -->
                <details class="ic-detalles" [class.ic-detalles--fijo]="i.conInterruptor" [open]="i.conInterruptor">
                <summary class="ic-detalles__resumen" data-prueba="ver-ajustes">Ver y cambiar</summary>
                <div class="ic-parametros">
                  @for (p of i.parametros; track p.clave) {
                    <div class="ic-parametro" [class.ic-parametro--ancho]="p.tipo !== 'numero'">
                      <label class="ic-parametro__etiqueta" [for]="'ic-' + i.clave + '-' + p.clave">{{ p.titulo }}</label>
                      @if (p.tipo === 'lista') {
                        <textarea
                          class="ic-parametro__control ic-parametro__control--lista"
                          rows="3"
                          data-prueba="parametro"
                          [attr.data-parametro]="p.clave"
                          [id]="'ic-' + i.clave + '-' + p.clave"
                          [disabled]="!i.editable"
                          [value]="borrador()[i.clave + '.' + p.clave] ?? texto(p.valor)"
                          [attr.aria-describedby]="'ic-' + i.clave + '-' + p.clave + '-ayuda'"
                          (input)="escribir(i.clave, p.clave, $event)"
                        ></textarea>
                      } @else if (p.tipo === 'texto') {
                        <input
                          class="ic-parametro__control ic-parametro__control--texto"
                          type="text"
                          autocomplete="off"
                          data-prueba="parametro"
                          [attr.data-parametro]="p.clave"
                          [id]="'ic-' + i.clave + '-' + p.clave"
                          [disabled]="!i.editable"
                          [maxLength]="p.max"
                          [value]="borrador()[i.clave + '.' + p.clave] ?? texto(p.valor)"
                          [attr.aria-describedby]="'ic-' + i.clave + '-' + p.clave + '-ayuda'"
                          (input)="escribir(i.clave, p.clave, $event)"
                        />
                      } @else {
                        <span class="ic-parametro__caja">
                          <input
                            class="ic-parametro__control crm-tabular"
                            type="number"
                            inputmode="numeric"
                            step="1"
                            data-prueba="parametro"
                            [attr.data-parametro]="p.clave"
                            [id]="'ic-' + i.clave + '-' + p.clave"
                            [disabled]="!i.editable"
                            [min]="p.min"
                            [max]="p.max"
                            [value]="borrador()[i.clave + '.' + p.clave] ?? p.valor"
                            [attr.aria-describedby]="'ic-' + i.clave + '-' + p.clave + '-ayuda'"
                            (input)="escribir(i.clave, p.clave, $event)"
                          />
                          <span class="ic-parametro__unidad">{{ p.unidad }}</span>
                        </span>
                      }
                      <span class="ic-parametro__ayuda" [id]="'ic-' + i.clave + '-' + p.clave + '-ayuda'">{{ p.ayuda }}</span>
                    </div>
                  }
                  @if (pendientes(i).length > 0) {
                    <button matButton="filled" type="button" class="ic-parametros__guardar" data-prueba="guardar-parametros" [disabled]="guardando() === i.clave" (click)="guardarParametros(i)">
                      Guardar
                    </button>
                  }
                </div>
                </details>
              }
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .ic {
      container: interruptores / inline-size;
      display: flex;
      flex-direction: column;
      gap: var(--crm-e3);
      padding: var(--crm-e5);
    }
    @container interruptores (max-width: 30rem) {
      .ic-fila__principal {
        align-items: flex-start;
      }
    }
    @media (max-width: 40rem) {
      .ic {
        padding: var(--crm-e4);
      }
    }
    .ic-cabecera {
      display: flex;
      flex-direction: column;
      gap: var(--crm-e1);
    }
    .ic-titulo {
      margin: 0;
      font-size: 1.0625rem;
      font-weight: 700;
      color: var(--crm-texto-titulo);
    }
    .ic-ayuda {
      margin: 0;
      font-size: 0.875rem;
      color: var(--crm-texto-suave);
    }
    .ic-lista {
      display: flex;
      flex-direction: column;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .ic-fila {
      display: flex;
      flex-direction: column;
      gap: var(--crm-e2);
      padding: var(--crm-e3) 0;
      border-top: 0.0625rem solid var(--crm-borde-suave);
    }
    .ic-fila:first-child {
      border-top: 0;
      padding-top: 0;
    }
    .ic-fila__principal {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: var(--crm-e2) var(--crm-e4);
    }
    .ic-fila__texto {
      display: flex;
      flex: 1 1 16rem;
      flex-direction: column;
      gap: var(--crm-e1);
      min-width: 0;
    }
    .ic-fila__titulo {
      font-weight: 700;
      color: var(--crm-texto-titulo);
    }
    .ic-fila__ayuda,
    .ic-fila__quien {
      font-size: 0.875rem;
      color: var(--crm-texto-suave);
    }
    .ic-fila__motivo {
      font-size: 0.875rem;
      color: var(--crm-aviso);
    }
    .ic-fila__control {
      flex: none;
      min-height: var(--crm-control-alto-tactil);
    }
    .ic-parametros {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      gap: var(--crm-e3) var(--crm-e4);
    }
    .ic-parametro {
      display: flex;
      flex: 1 1 14rem;
      flex-direction: column;
      gap: var(--crm-e1);
      min-width: 0;
    }
    .ic-parametro__etiqueta {
      font-size: 0.875rem;
      font-weight: 600;
      color: var(--crm-texto-titulo);
    }
    .ic-parametro__caja {
      display: flex;
      align-items: center;
      gap: var(--crm-e2);
    }
    .ic-parametro__control {
      box-sizing: border-box;
      width: 7rem;
      max-width: 100%;
      min-height: var(--crm-control-alto-tactil);
      padding: 0 var(--crm-e2);
      border: 0.0625rem solid var(--crm-borde);
      border-radius: var(--crm-radio-s);
      background: var(--crm-superficie);
      color: var(--crm-texto);
      font: inherit;
    }
    .ic-detalles--fijo > .ic-detalles__resumen {
      display: none;
    }
    .ic-detalles__resumen {
      cursor: pointer;
      font-weight: 600;
      color: var(--crm-acento-fuerte);
    }
    .ic-detalles:not(.ic-detalles--fijo)[open] > .ic-detalles__resumen {
      margin-bottom: var(--crm-e3);
    }
    .ic-parametro--ancho {
      flex-basis: 100%;
    }
    .ic-parametro__control--texto,
    .ic-parametro__control--lista {
      width: 100%;
      max-width: 40rem;
    }
    .ic-parametro__control--lista {
      min-height: 6rem;
      padding: var(--crm-e2);
      resize: vertical;
    }
    .ic-parametro__unidad,
    .ic-parametro__ayuda {
      font-size: 0.8125rem;
      color: var(--crm-texto-suave);
    }
    .ic-parametros__guardar {
      flex: none;
    }
    .ic-fallo {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--crm-e2);
      margin: 0;
      color: var(--crm-error);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InterruptoresComponent implements OnInit {
  private servicio = inject(InterruptoresService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);

  readonly pantalla = input.required<PantallaInterruptor>();
  readonly titulo = input('Encendido');
  readonly ayuda = input<string | null>('Apagado, no hace nada solo. El cambio se nota en menos de un minuto.');
  /** Tras guardar un cambio: la pantalla que lo contiene puede releer lo suyo. */
  readonly cambio = output<InterruptorVista[]>();

  readonly interruptores = signal<InterruptorVista[]>([]);
  readonly fallo = signal<string | null>(null);
  readonly guardando = signal<string | null>(null);
  /** Lo escrito en los números y aún sin guardar, por `clave.parametro`. */
  readonly borrador = signal<Record<string, string>>({});

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.fallo.set(null);
    this.servicio.dePantalla(this.pantalla()).subscribe({
      next: lista => this.interruptores.set(lista),
      error: (error: unknown) => this.fallo.set(esErrorApi(error) ? error.mensaje : 'No pudimos leer qué está encendido.'),
    });
  }

  cambiar(i: InterruptorVista, encendido: boolean, conmutador?: { checked: boolean }): void {
    const texto = encendido ? i.confirmar?.encender : (i.confirmar?.apagar ?? APAGAR_GENERAL);
    if (!texto) return this.guardar(i, { encendido });
    const datos: DatosConfirmar = {
      titulo: `${encendido ? 'Encender' : 'Apagar'} «${i.titulo}»`,
      mensaje: texto,
      textoConfirmar: encendido ? 'Encender' : 'Apagar',
      destructivo: !encendido,
    };
    this.dialogo
      .open<ConfirmarDialogComponent, DatosConfirmar, boolean>(ConfirmarDialogComponent, { data: datos, width: '28rem', maxWidth: 'calc(100vw - 2rem)' })
      .afterClosed()
      .subscribe(si => {
        if (si) this.guardar(i, { encendido });
        // Cancelado: el conmutador vuelve a su estado real.
        else if (conmutador) conmutador.checked = !encendido;
      });
  }

  escribir(clave: string, parametro: string, evento: Event): void {
    const valor = (evento.target as HTMLInputElement).value;
    this.borrador.update(b => ({ ...b, [`${clave}.${parametro}`]: valor }));
  }

  /** Una lista se edita una frase por línea. */
  texto(valor: number | string | string[]): string {
    return Array.isArray(valor) ? valor.join('\n') : String(valor);
  }

  /** Lo escrito que difiere de lo guardado. */
  pendientes(i: InterruptorVista): { clave: string; tipo: string; valor: string }[] {
    const b = this.borrador();
    return i.parametros
      .filter(p => b[`${i.clave}.${p.clave}`] !== undefined && b[`${i.clave}.${p.clave}`] !== this.texto(p.valor))
      .map(p => ({ clave: p.clave, tipo: p.tipo, valor: b[`${i.clave}.${p.clave}`]! }));
  }

  guardarParametros(i: InterruptorVista): void {
    const parametros = Object.fromEntries(
      this.pendientes(i).map(p => [
        p.clave,
        p.tipo === 'lista'
          ? p.valor.split('\n').map(x => x.trim()).filter(Boolean)
          : p.tipo === 'texto'
            ? p.valor.trim()
            : Number(p.valor.trim() === '' ? NaN : p.valor),
      ]),
    );
    this.guardar(i, { parametros });
  }

  private guardar(i: InterruptorVista, cambio: CambiarInterruptorDelPanelEntrada): void {
    this.guardando.set(i.clave);
    this.servicio.cambiar(i.clave, cambio).subscribe({
      next: lista => {
        this.guardando.set(null);
        this.interruptores.set(lista);
        if (cambio.parametros) {
          this.borrador.update(b => Object.fromEntries(Object.entries(b).filter(([k]) => !k.startsWith(`${i.clave}.`))));
        }
        const ahora = lista.find(x => x.clave === i.clave);
        this.notificador.exito(
          cambio.encendido === undefined ? `${i.titulo}: guardado.` : `${i.titulo}: ${ahora?.encendido ? 'encendido' : 'apagado'}.`,
        );
        this.cambio.emit(lista);
      },
      error: (error: unknown) => {
        this.guardando.set(null);
        this.notificador.error(error, 'No pudimos guardar el cambio.');
        // Vuelve a pintar el estado real (el conmutador se movió en pantalla).
        this.interruptores.update(l => [...l]);
        this.cargar();
      },
    });
  }

  /** «Último cambio: Gerencia, 27 de nov de 2026, 09:00 a. m.» (sin doble punto al final). */
  ultimoCambio(i: InterruptorVista): string {
    const texto = `Último cambio: ${i.cambiadoPor ?? 'alguien del equipo'}${i.cambiadoEn ? `, ${fechaHoraNegocio(i.cambiadoEn)}` : ''}`;
    return texto.endsWith('.') ? texto : `${texto}.`;
  }
}
