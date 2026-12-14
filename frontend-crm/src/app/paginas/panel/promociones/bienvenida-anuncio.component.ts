import { ChangeDetectionStrategy, Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import {
  AYUDA_BIENVENIDA_ANUNCIO,
  LIMITES_BIENVENIDA_ANUNCIO,
  NOMBRE_TIPO_BIENVENIDA_ANUNCIO,
  TIPOS_BIENVENIDA_ANUNCIO,
  erroresBienvenidaAnuncio,
  type BienvenidaAnuncio,
  type EntradaBienvenidaAnuncio,
  type PromocionVista,
  type TipoBienvenidaAnuncio,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { ApiService, esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

interface Borrador {
  id: string | null;
  tipo: TipoBienvenidaAnuncio;
  referencia: string;
  nombre: string;
  enfoque: string;
  promocionId: string;
  habilitada: boolean;
}
const VACIO: Borrador = { id: null, tipo: 'anuncio', referencia: '', nombre: '', enfoque: '', promocionId: '', habilitada: false };

/**
 * (C): «Bienvenida por anuncio» dentro de «Promociones». Por anuncio (su número) o por campaña (una palabra del
 * titular), el negocio escribe qué destacar en el saludo de la IA y, si quiere, elige la promoción de esta misma pantalla que
 * va con él. Ver es del módulo; crear, editar y borrar, de quien administra promociones (la API responde 403 a los demás).
 */
@Component({
  selector: 'app-bienvenida-anuncio',
  standalone: true,
  imports: [SELECTOR_CRM, AyudaComponent, CargandoMarcaComponent, EstadoVacioComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './promociones.component.scss',
  template: `
    <section class="crm-tarjeta ia-tarjeta" data-bloque="bienvenida-anuncio" aria-labelledby="bienvenida-titulo">
      <!-- QA (#22): el formulario va plegado tras «Nueva bienvenida»; antes ocupaba más que la lista. -->
      <div class="bienvenida__cabecera">
        <div class="flex flex-center">
          <h2 class="ia-subtitulo" id="bienvenida-titulo">Bienvenida por anuncio</h2>
          <app-ayuda tema="la bienvenida por anuncio" [texto]="ayuda.enfoque" />
        </div>
        @if (puedeAdministrar && !abierto() && !cargando() && !errorCarga()) {
          <button type="button" class="ia-boton" (click)="nueva()" data-nueva-bienvenida>Nueva bienvenida</button>
        }
      </div>
      <p class="ia-suave">Cuando alguien llega por un anuncio, la IA puede saludarla con el enfoque que escribas aquí. Apagado, saluda como siempre.</p>
      @if (cargando()) {
        <app-cargando-marca variante="linea" texto="Cargando…" />
      } @else if (errorCarga(); as e) {
        <app-estado-vacio icono="error" variante="error" titulo="No pudimos leer las bienvenidas" [descripcion]="e" textoAccion="Reintentar" (accion)="cargar()" />
      } @else {
        <ol class="ia-lista">
          @for (b of items(); track b.id) {
            <li class="ia-fila" [class.ia-fila--apagada]="!b.habilitada" [attr.data-bienvenida]="b.id">
              <div class="ia-fila__cuerpo">
                <span class="ia-fila__titulo">
                  {{ b.nombre }}
                  <span class="ia-chip">{{ nombreTipo[b.tipo] }}: {{ b.referencia }}</span>
                  <span class="ia-chip" [class.ia-chip--exito]="b.habilitada">{{ b.habilitada ? 'Encendida' : 'Apagada' }}</span>
                </span>
                <span class="ia-fila__resumen">{{ b.enfoque }}</span>
                @if (b.promocionDescripcion) {
                  <span class="ia-fila__resumen">Con la promoción: {{ b.promocionDescripcion }}</span>
                }
                @if (puedeAdministrar) {
                  <div class="flex flex-center">
                    <button type="button" class="ia-boton ia-boton--chico" (click)="editar(b)" data-editar-bienvenida>Editar</button>
                    <button type="button" class="ia-boton ia-boton--chico ia-boton--peligro" [disabled]="guardando()" (click)="borrar(b)" data-borrar-bienvenida>
                      Borrar
                    </button>
                  </div>
                }
              </div>
            </li>
          } @empty {
            <li><p class="ia-suave" data-sin-bienvenidas>Todavía no hay bienvenidas por anuncio.</p></li>
          }
        </ol>
        @if (puedeAdministrar && abierto()) {
          @if (borrador(); as f) {
            <div class="bienvenida__formulario" data-formulario-bienvenida>
            <!-- F7: el interruptor de encender va en la cabecera del formulario. -->
            <div class="bienvenida__cabecera">
              <h3 class="ia-subtitulo">{{ f.id ? 'Editar bienvenida' : 'Nueva bienvenida' }}</h3>
              <span class="flex flex-center">
                <button
                  type="button"
                  role="switch"
                  class="promo__interruptor"
                  [attr.aria-checked]="f.habilitada"
                  aria-label="Encendida"
                  (click)="poner('habilitada', !f.habilitada)"
                  data-bienvenida-habilitada
                >
                  <span class="promo__perilla"></span>
                  <span class="promo__texto">{{ f.habilitada ? 'Encendida' : 'Apagada' }}</span>
                </button>
                <app-ayuda tema="encenderla" [texto]="ayuda.habilitada" />
              </span>
            </div>
            <!-- F7: los campos en la rejilla compartida (cajas alineadas); el texto largo a todo el ancho. -->
            <div class="crm-form-rejilla">
              <div class="campo">
                <div class="flex flex-center"><label class="campo__etiqueta" for="bv-tipo">Se reconoce por</label><app-ayuda tema="cómo se reconoce" [texto]="ayuda.tipo" /></div>
                <div class="campo__caja">
                  <app-selector class="campo__input" id="bv-tipo" [valor]="f.tipo" (cambio)="poner('tipo', $event)">
                    @for (t of tipos; track t) {
                      <app-opcion [value]="t">{{ nombreTipo[t] }}</app-opcion>
                    }
                  </app-selector>
                </div>
              </div>
              <div class="campo">
                <div class="flex flex-center"><label class="campo__etiqueta" for="bv-ref">{{ f.tipo === 'anuncio' ? 'Número del anuncio' : 'Palabra de la campaña' }}</label><app-ayuda tema="la referencia" [texto]="ayuda.referencia" /></div>
                <div class="campo__caja"><input class="campo__input" id="bv-ref" type="text" [maxLength]="limites.referencia" [value]="f.referencia" (input)="poner('referencia', $any($event.target).value)" /></div>
                @if (errores()['referencia']; as m) {
                  <p class="campo__error">{{ m }}</p>
                } @else if (f.tipo === 'anuncio') {
                  <p class="campo__pista" data-pista-anuncio>
                    Es el identificador del anuncio (solo números). Lo ves en la ficha de una conversación que llegó por ese anuncio, o en el Administrador de anuncios de Meta.
                  </p>
                } @else {
                  <p class="campo__pista" data-pista-campana>Una palabra o frase que esté en el titular de los anuncios de la campaña, por ejemplo «labios».</p>
                }
              </div>
              <div class="campo">
                <label class="campo__etiqueta" for="bv-nombre">Nombre para reconocerla</label>
                <div class="campo__caja"><input class="campo__input" id="bv-nombre" type="text" [maxLength]="limites.nombre" [value]="f.nombre" (input)="poner('nombre', $any($event.target).value)" /></div>
                @if (errores()['nombre']; as m) {
                  <p class="campo__error">{{ m }}</p>
                }
              </div>
              <div class="campo">
                <div class="flex flex-center"><label class="campo__etiqueta" for="bv-promo">Promoción que va con él (opcional)</label><app-ayuda tema="la promoción" [texto]="ayuda.promocion" /></div>
                <div class="campo__caja">
                  <app-selector class="campo__input" id="bv-promo" [valor]="f.promocionId" (cambio)="poner('promocionId', $event)">
                    <app-opcion value="">Ninguna</app-opcion>
                    @for (p of promociones(); track p.id) {
                      <app-opcion [value]="p.id">{{ p.descripcion.slice(0, 70) }}</app-opcion>
                    }
                  </app-selector>
                </div>
              </div>
              <div class="campo crm-form-rejilla__completo">
                <div class="flex flex-center"><label class="campo__etiqueta" for="bv-enfoque">Qué destacar en el saludo</label><app-ayuda tema="el enfoque" [texto]="ayuda.enfoque" /></div>
                <div class="campo__caja"><textarea class="campo__input" id="bv-enfoque" rows="3" [maxLength]="limites.enfoque.max" [value]="f.enfoque" (input)="poner('enfoque', $any($event.target).value)"></textarea></div>
                @if (errores()['enfoque']; as m) {
                  <p class="campo__error">{{ m }}</p>
                }
              </div>
            </div>
            <!-- Botones juntos al final, el principal a la derecha. -->
            <div class="crm-form-acciones">
              <button type="button" class="ia-boton" (click)="cancelar()">Cancelar</button>
              <button type="button" class="ia-boton ia-boton--primario" [disabled]="guardando()" (click)="guardar()" data-guardar-bienvenida>{{ f.id ? 'Guardar cambios' : 'Agregar bienvenida' }}</button>
            </div>
            </div>
          }
        }
      }
    </section>
  `,
})
export class BienvenidaAnuncioComponent implements OnInit {
  private api = inject(ApiService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);
  readonly promociones = input<readonly PromocionVista[]>([]);

  readonly ayuda = AYUDA_BIENVENIDA_ANUNCIO;
  readonly limites = LIMITES_BIENVENIDA_ANUNCIO;
  readonly tipos = TIPOS_BIENVENIDA_ANUNCIO;
  readonly nombreTipo = NOMBRE_TIPO_BIENVENIDA_ANUNCIO;
  readonly puedeAdministrar = puedeEscribir(inject(SesionService), 'promociones:administrar');
  readonly items = signal<BienvenidaAnuncio[]>([]);
  readonly cargando = signal(true);
  readonly errorCarga = signal<string | null>(null);
  readonly guardando = signal(false);
  readonly borrador = signal<Borrador>({ ...VACIO });
  /** QA (#22): el formulario se abre con «Nueva bienvenida» o «Editar»; sin bienvenidas, abierto de entrada. */
  readonly abierto = signal(false);
  readonly errores = signal<Record<string, string>>({});
  readonly hayItems = computed(() => this.items().length > 0);

  vacio(): Borrador {
    return { ...VACIO };
  }

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.api.get<BienvenidaAnuncio[]>('promociones/bienvenidas').subscribe({
      next: lista => {
        this.items.set(lista);
        this.cargando.set(false);
        this.errorCarga.set(null);
        if (lista.length === 0) this.abierto.set(true);
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.errorCarga.set(esErrorApi(e) ? e.mensaje : 'No pudimos leer las bienvenidas.');
      },
    });
  }

  poner<K extends keyof Borrador>(campo: K, valor: Borrador[K]): void {
    this.borrador.update(b => ({ ...b, [campo]: valor }));
  }

  nueva(): void {
    this.errores.set({});
    this.borrador.set({ ...VACIO });
    this.abierto.set(true);
  }

  cancelar(): void {
    this.errores.set({});
    this.borrador.set({ ...VACIO });
    this.abierto.set(this.items().length === 0);
  }

  editar(b: BienvenidaAnuncio): void {
    this.errores.set({});
    this.abierto.set(true);
    this.borrador.set({ id: b.id, tipo: b.tipo, referencia: b.referencia, nombre: b.nombre, enfoque: b.enfoque, promocionId: b.promocionId ?? '', habilitada: b.habilitada });
  }

  private entrada(): EntradaBienvenidaAnuncio {
    const f = this.borrador();
    return { tipo: f.tipo, referencia: f.referencia.trim(), nombre: f.nombre.trim(), enfoque: f.enfoque.trim(), promocionId: f.promocionId || null, habilitada: f.habilitada };
  }

  guardar(): void {
    if (!this.puedeAdministrar || this.guardando()) return;
    const entrada = this.entrada();
    const errores = erroresBienvenidaAnuncio(entrada);
    this.errores.set(Object.fromEntries(errores.map(e => [e.campo, e.mensaje])));
    if (errores.length) return;
    const id = this.borrador().id;
    this.guardando.set(true);
    const llamada = id ? this.api.put<BienvenidaAnuncio[]>(`promociones/bienvenidas/${encodeURIComponent(id)}`, entrada) : this.api.post<BienvenidaAnuncio[]>('promociones/bienvenidas', entrada);
    llamada.subscribe({
      next: lista => {
        this.guardando.set(false);
        this.items.set(lista);
        this.borrador.set({ ...VACIO });
        this.abierto.set(false);
        this.notificador.exito('Guardado.');
      },
      error: (e: unknown) => {
        this.guardando.set(false);
        this.notificador.error(e, 'No pudimos guardar la bienvenida.');
      },
    });
  }

  /** Borrar pide confirmación: no se puede deshacer. */
  borrar(b: BienvenidaAnuncio): void {
    if (!this.puedeAdministrar || this.guardando()) return;
    confirmar(this.dialogo, {
      titulo: 'Borrar la bienvenida',
      mensaje:
        'La IA deja de usar este saludo con quien llega por ese anuncio o campaña, y no se puede deshacer. Si solo quieres pausarla, apágala. La promoción y las conversaciones no cambian.',
      detalle: `${b.nombre} · ${this.nombreTipo[b.tipo]}: ${b.referencia}`,
      textoConfirmar: 'Borrar',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.borrarConfirmada(b);
    });
  }

  private borrarConfirmada(b: BienvenidaAnuncio): void {
    this.guardando.set(true);
    this.api.delete<BienvenidaAnuncio[]>(`promociones/bienvenidas/${encodeURIComponent(b.id)}`).subscribe({
      next: lista => {
        this.guardando.set(false);
        this.items.set(lista);
        this.notificador.exito('Bienvenida borrada.');
      },
      error: (e: unknown) => {
        this.guardando.set(false);
        this.notificador.error(e, 'No pudimos borrarla.');
      },
    });
  }
}
