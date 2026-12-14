import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import {
  AYUDA_RESPUESTAS_RAPIDAS,
  FORMA_CODIGO_RESPUESTA_RAPIDA,
  GRUPOS_RESPUESTA_RAPIDA,
  LIMITES_RESPUESTA_RAPIDA,
  MARCADORES_RESPUESTA_RAPIDA,
  VARIABLE_NOMBRE_CHATWOOT,
  textoFinalRespuesta,
  type DatosRespuestasRapidas,
  type EntradaRespuestaRapida,
  type RespuestaRapidaVista,
} from '@bizzgrowth-crm/contratos';
import { Observable } from 'rxjs';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { IaApi } from '../ia-api';

export interface DatosEditorRespuesta {
  /** null: una nueva. */
  respuesta: RespuestaRapidaVista | null;
  datos: DatosRespuestasRapidas;
  grupos: string[];
  /** «Mantener Chatwoot al día» encendido. */
  sincronizaActiva: boolean;
}

/** Lo que devuelve al cerrar: la respuesta guardada, `borrada` o nada (cancelar). */
export type ResultadoEditorRespuesta = { guardada: RespuestaRapidaVista } | { borrada: string } | undefined;

/** Un botón de «Insertar dato»: lo que inserta y cómo se llama. */
interface DatoInsertable {
  marcador: string;
  nombre: string;
}

/**
 * Crear o editar una respuesta rápida. Un diálogo encima de la sección (MatDialog): el texto con sus datos entre llaves,
 * los botones para insertar cada dato del CRM y, debajo, el texto tal como quedará en Chatwoot. Cambiar el código o
 * apagar una que ya está en Chatwoot, y borrarla, piden confirmación en otro diálogo encima de este.
 */
@Component({
  selector: 'app-editor-respuesta-rapida',
  standalone: true,
  imports: [MatDialogModule, AyudaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <h2 mat-dialog-title class="rr-editor__titulo">{{ respuesta ? 'Editar /' + respuesta.codigo : 'Nueva respuesta rápida' }}</h2>
    <mat-dialog-content class="rr-editor" data-prueba="editor-respuesta">
      <div class="rr-editor__rejilla">
        <div class="campo" [class.campo--error]="error('codigo')">
          <div class="flex flex-center">
            <label class="campo__etiqueta" for="rr-codigo">Código</label>
            <app-ayuda tema="el código" [texto]="ayuda.codigo" />
          </div>
          <div class="campo__caja rr-editor__codigo">
            <span aria-hidden="true">/</span>
            <input id="rr-codigo" class="campo__input" maxlength="41" autocomplete="off" [value]="codigo()" (input)="codigo.set(valor($event))" data-campo="codigo" />
          </div>
          @if (error('codigo'); as e) {
            <p class="campo__error">{{ e }}</p>
          } @else if (codigo() && !codigoValido()) {
            <p class="campo__error">Solo minúsculas, números y guiones, sin espacios (por ejemplo cierre-spa).</p>
          }
        </div>
        <div class="campo" [class.campo--error]="error('titulo')">
          <label class="campo__etiqueta" for="rr-titulo">Título</label>
          <div class="campo__caja">
            <input id="rr-titulo" class="campo__input" [attr.maxlength]="limites.titulo.max" [value]="titulo()" (input)="titulo.set(valor($event))" placeholder="Por ejemplo: Plan anual" data-campo="titulo" />
          </div>
          @if (error('titulo'); as e) {
            <p class="campo__error">{{ e }}</p>
          }
        </div>
        <div class="campo" [class.campo--error]="error('grupo')">
          <label class="campo__etiqueta" for="rr-grupo">Grupo</label>
          <div class="campo__caja">
            <input id="rr-grupo" class="campo__input" list="rr-grupos" [attr.maxlength]="limites.grupo.max" [value]="grupo()" (input)="grupo.set(valor($event))" data-campo="grupo" />
            <datalist id="rr-grupos">
              @for (g of datos.grupos; track g) {
                <option [value]="g"></option>
              }
            </datalist>
          </div>
        </div>
        <div class="campo" [class.campo--error]="error('servicioId')">
          <div class="flex flex-center">
            <label class="campo__etiqueta" for="rr-servicio">Servicio</label>
            <app-ayuda tema="el servicio" texto="Si eliges uno, la respuesta sale de Chatwoot mientras el servicio esté inactivo en el catálogo, y vuelve sola al activarlo." />
          </div>
          <div class="campo__caja">
            <select id="rr-servicio" class="campo__input" [value]="servicioId() ?? ''" (change)="servicioId.set(valor($event) || null)" data-campo="servicio">
              <option value="">Ninguno</option>
              @for (p of datos.datos.servicios; track p.id) {
                <option [value]="p.id" [selected]="p.id === servicioId()">{{ p.nombre }}{{ p.activo ? '' : ' (inactivo)' }}</option>
              }
            </select>
          </div>
          @if (error('servicioId'); as e) {
            <p class="campo__error">{{ e }}</p>
          }
        </div>
      </div>

      <div class="campo" [class.campo--error]="error('texto')">
        <div class="flex flex-center">
          <label class="campo__etiqueta" for="rr-texto">Texto</label>
          <app-ayuda tema="los datos entre llaves" [texto]="ayuda.datos" />
        </div>
        <div class="campo__caja campo__caja--area">
          <textarea
            #caja
            id="rr-texto"
            class="campo__input"
            rows="6"
            [attr.maxlength]="limites.texto.max"
            [value]="texto()"
            (input)="texto.set(valor($event))"
            data-campo="texto"
          ></textarea>
        </div>
        <div class="rr-editor__insertar" role="group" aria-label="Insertar dato">
          <span class="ia-suave">Insertar dato:</span>
          @for (d of insertables(); track d.marcador) {
            <button type="button" class="ia-boton ia-boton--chico" [attr.data-insertar]="d.marcador" (click)="insertar(d.marcador)">{{ d.nombre }}</button>
          }
        </div>
        @if (error('texto'); as e) {
          <p class="campo__error">{{ e }}</p>
        }
      </div>

      <label class="rr-editor__activa">
        <input type="checkbox" [checked]="activa()" (change)="activa.set($any($event.target).checked)" data-campo="activa" />
        Disponible en Chatwoot
      </label>

      <section class="rr-editor__vista" aria-label="Así queda en Chatwoot" data-prueba="vista-previa">
        <h3 class="ia-subtitulo">Así queda en Chatwoot</h3>
        @if (final(); as f) {
          @if (f.ok) {
            <p class="rr-editor__final" data-final>{{ conNombre(f.texto) }}</p>
          } @else {
            <p class="ia-banda ia-banda--aviso" data-falta>{{ f.motivo }} Mientras falte, no se publica.</p>
          }
        }
        <p class="ia-suave" data-cuando>{{ cuando() }}</p>
      </section>

      @if (errorGeneral(); as e) {
        <p class="ia-banda ia-banda--error" role="alert">{{ e }}</p>
      }
    </mat-dialog-content>
    <mat-dialog-actions class="rr-editor__acciones">
      @if (respuesta) {
        <button type="button" class="ia-boton ia-boton--peligro" data-borrar [disabled]="ocupado()" (click)="borrar()">Borrar</button>
      }
      <span class="rr-editor__espacio"></span>
      <button type="button" class="ia-boton" mat-dialog-close>Cancelar</button>
      <button type="button" class="ia-boton ia-boton--primario" data-guardar [disabled]="ocupado() || !completo()" (click)="guardar()">Guardar</button>
    </mat-dialog-actions>
  `,
  styles: [
    `
      .rr-editor__titulo {
        margin: 0;
        font-size: 1.0625rem;
        font-weight: 700;
      }
      .rr-editor {
        display: flex;
        flex-direction: column;
        gap: var(--crm-e3);
      }
      .rr-editor__rejilla {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
        gap: var(--crm-e3);
      }
      .rr-editor__codigo {
        display: flex;
        align-items: center;
        gap: 0.25rem;
        span {
          padding-left: 0.5rem;
          font-weight: 700;
          color: var(--crm-texto-suave);
        }
      }
      .rr-editor__insertar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.375rem;
        margin-top: 0.375rem;
      }
      .rr-editor__activa {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        font-size: 0.875rem;
      }
      .rr-editor__vista {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        padding: var(--crm-e3);
        border: 1px solid var(--crm-borde);
        border-radius: var(--crm-radio-m);
        background: var(--crm-superficie-suave, transparent);
      }
      .rr-editor__final {
        margin: 0;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font-size: 0.875rem;
        line-height: 1.5;
      }
      .rr-editor__acciones {
        display: flex;
        flex-wrap: wrap;
        gap: var(--crm-e2);
      }
      .rr-editor__espacio {
        flex: 1 1 auto;
      }
    `,
  ],
})
export class EditorRespuestaRapidaComponent {
  private api = inject(IaApi);
  private dialogo = inject(MatDialog);
  private ref = inject<MatDialogRef<EditorRespuestaRapidaComponent, ResultadoEditorRespuesta>>(MatDialogRef);
  readonly datos = inject<DatosEditorRespuesta>(MAT_DIALOG_DATA);
  readonly respuesta = this.datos.respuesta;
  private readonly caja = viewChild<ElementRef<HTMLTextAreaElement>>('caja');

  readonly ayuda = AYUDA_RESPUESTAS_RAPIDAS;
  readonly limites = LIMITES_RESPUESTA_RAPIDA;
  readonly codigo = signal(this.respuesta?.codigo ?? '');
  readonly titulo = signal(this.respuesta?.titulo ?? '');
  readonly grupo = signal(this.respuesta?.grupo ?? GRUPOS_RESPUESTA_RAPIDA[0]);
  readonly texto = signal(this.respuesta?.texto ?? '');
  readonly servicioId = signal<string | null>(this.respuesta?.servicioId ?? null);
  readonly activa = signal(this.respuesta?.activa ?? true);
  readonly ocupado = signal(false);
  readonly errores = signal<Record<string, string>>({});
  readonly errorGeneral = signal<string | null>(null);

  readonly codigoLimpio = computed(() => this.codigo().trim().replace(/^\//, '').toLowerCase());
  readonly codigoValido = computed(() => FORMA_CODIGO_RESPUESTA_RAPIDA.test(this.codigoLimpio()));
  readonly completo = computed(() => this.codigoValido() && this.titulo().trim().length >= 2 && this.grupo().trim().length >= 2 && this.texto().trim().length >= 2);

  /** Los datos fijos y, por cada enlace de «Material para enviar», su dirección y su texto. */
  readonly insertables = computed<DatoInsertable[]>(() => [
    ...MARCADORES_RESPUESTA_RAPIDA.filter(m => m.marcador !== '{servicio}' || this.servicioId()).map(m => ({ marcador: m.marcador, nombre: m.nombre })),
    ...this.datos.datos.enlaces.flatMap(e => [
      { marcador: `{enlace:${e.clave}}`, nombre: `Enlace: ${e.titulo}` },
      ...(e.texto ? [{ marcador: `{texto_enlace:${e.clave}}`, nombre: `Texto de: ${e.titulo}` }] : []),
    ]),
  ]);

  readonly final = computed(() => (this.texto().trim() ? textoFinalRespuesta(this.texto().trim(), this.datos.datos, this.servicioId()) : null));

  /** «Cuando guardes…»: qué va a pasar en Chatwoot. */
  readonly cuando = computed(() => {
    const codigo = this.codigoValido() ? `/${this.codigoLimpio()}` : 'su código';
    if (!this.datos.sincronizaActiva) return 'Cuando guardes, queda aquí. Chatwoot no cambia mientras «Mantener Chatwoot al día» esté apagado.';
    if (!this.activa()) return `Cuando guardes, ${codigo} no estará en Chatwoot${this.respuesta?.estado === 'en_chatwoot' ? ' (se quita en unos segundos)' : ''}.`;
    if (this.final() && !this.final()!.ok) return 'Cuando guardes, queda aquí; llega a Chatwoot en cuanto el dato que falta esté en el CRM.';
    return `Cuando guardes, en unos segundos las asesoras la insertan en Chatwoot escribiendo ${codigo}.`;
  });

  /** El nombre lo pone Chatwoot al insertarla: en la vista previa se lee como dato. */
  conNombre(texto: string): string {
    return texto.split(VARIABLE_NOMBRE_CHATWOOT).join('[Nombre del cliente]');
  }

  valor(evento: Event): string {
    return (evento.target as HTMLInputElement).value;
  }

  error(campo: string): string | null {
    return this.errores()[campo] ?? null;
  }

  /** Pone el dato donde está el cursor (o al final). */
  insertar(marcador: string): void {
    const caja = this.caja()?.nativeElement;
    const actual = this.texto();
    const desde = caja?.selectionStart ?? actual.length;
    const hasta = caja?.selectionEnd ?? actual.length;
    this.texto.set(actual.slice(0, desde) + marcador + actual.slice(hasta));
    if (caja) {
      queueMicrotask(() => {
        caja.focus();
        caja.setSelectionRange(desde + marcador.length, desde + marcador.length);
      });
    }
  }

  guardar(): void {
    if (!this.completo() || this.ocupado()) return;
    const entrada: EntradaRespuestaRapida = {
      codigo: this.codigoLimpio(),
      titulo: this.titulo().trim(),
      grupo: this.grupo().trim(),
      texto: this.texto().trim(),
      activa: this.activa(),
      servicioId: this.servicioId(),
      ...(this.respuesta ? { version: this.respuesta.version } : {}),
    };
    const r = this.respuesta;
    const publicada = !!r && r.estado === 'en_chatwoot' && this.datos.sincronizaActiva;
    if (r && publicada && entrada.codigo !== r.codigo) {
      this.confirmar({
        titulo: `Cambiar /${r.codigo} por /${entrada.codigo}`,
        mensaje: `En Chatwoot, /${r.codigo} deja de existir y las asesoras la encuentran como /${entrada.codigo}. El texto se conserva.`,
        textoConfirmar: 'Cambiar el código',
        destructivo: true,
      }).subscribe(si => si && this.enviar(entrada));
      return;
    }
    if (r && publicada && r.activa && !entrada.activa) {
      this.confirmar({
        titulo: `Quitar /${r.codigo} de Chatwoot`,
        mensaje: 'Las asesoras ya no la encuentran al escribir «/». Queda guardada aquí: vuelve a Chatwoot cuando la marques de nuevo como disponible.',
        textoConfirmar: 'Quitar de Chatwoot',
        destructivo: true,
      }).subscribe(si => si && this.enviar(entrada));
      return;
    }
    this.enviar(entrada);
  }

  borrar(): void {
    const r = this.respuesta;
    if (!r || this.ocupado()) return;
    this.confirmar({
      titulo: `Borrar /${r.codigo}`,
      mensaje: 'Se borra de esta lista y, si está en Chatwoot, también de allí: las asesoras ya no la encuentran. Los mensajes que ya se enviaron con ella no cambian.',
      detalle: r.titulo,
      textoConfirmar: 'Borrar',
      destructivo: true,
    }).subscribe(si => {
      if (!si) return;
      this.ocupado.set(true);
      this.api.eliminarRespuestaRapida(r.id).subscribe({
        next: () => this.ref.close({ borrada: r.id }),
        error: (e: unknown) => this.fallo(e),
      });
    });
  }

  private enviar(entrada: EntradaRespuestaRapida): void {
    this.ocupado.set(true);
    this.errores.set({});
    this.errorGeneral.set(null);
    const peticion = this.respuesta ? this.api.editarRespuestaRapida(this.respuesta.id, entrada) : this.api.crearRespuestaRapida(entrada);
    peticion.subscribe({
      next: guardada => this.ref.close({ guardada }),
      error: (e: unknown) => this.fallo(e),
    });
  }

  private fallo(e: unknown): void {
    this.ocupado.set(false);
    if (esErrorApi(e)) {
      const porCampo: Record<string, string> = {};
      for (const d of e.detalles ?? []) porCampo[d.campo] ??= d.mensaje;
      this.errores.set(porCampo);
      this.errorGeneral.set(e.mensaje);
    } else this.errorGeneral.set('No pudimos guardarla. Vuelve a intentarlo en un momento.');
  }

  /** La confirmación va en otro diálogo encima de este, con el foco. */
  private confirmar(datos: DatosConfirmar): Observable<boolean | undefined> {
    return this.dialogo.open<ConfirmarDialogComponent, DatosConfirmar, boolean>(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' }).afterClosed();
  }
}
