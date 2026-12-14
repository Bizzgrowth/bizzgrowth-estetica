import { ChangeDetectionStrategy, Component, computed, effect, signal, untracked } from '@angular/core';
import {
  CAMPOS_EXIGIDOS_IA,
  ETIQUETAS_EXIGIDOS_IA,
  LIMITES_IA,
  MARCADORES_MENSAJE_FIJO,
  type CampoExigidoIa,
  type MensajesFijosIa,
  type PedirDatoIa,
  type TextoMensajeFijo,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { ModoIaComponent, PieEdicionIaComponent, SoloLecturaIaComponent } from '../comun/avisos-ia.component';
import { EditorSeccion } from '../comun/editores';
import { MaestroDetalleIaComponent } from '../comun/maestro-detalle-ia.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';

interface CampoMensaje {
  clave: TextoMensajeFijo;
  titulo: string;
  ayuda: string;
}

interface GrupoMensajes {
  id: string;
  titulo: string;
  campos: readonly CampoMensaje[];
}

/** Los mensajes, por cuándo salen. Las ayudas, en palabras del negocio. */
export const GRUPOS_MENSAJES_FIJOS: readonly GrupoMensajes[] = [
  {
    id: 'equipo',
    titulo: 'Cuando el caso queda con el equipo',
    campos: [
      {
        clave: 'acuseTraspaso',
        titulo: 'Si escribe mientras espera al equipo',
        ayuda: 'Lo recibe una vez si escribe mientras su caso espera a una persona del equipo. No puede decir que la pasan con alguien ni cuándo la llaman.',
      },
      {
        clave: 'sinElAnuncio',
        titulo: 'Cuando se deja una nota al equipo',
        ayuda: 'Lo que dice la IA cuando su respuesta solo avisaba que pasaba el caso a alguien: el paso al equipo es interno y no se le anuncia.',
      },
      {
        clave: 'sinElAnuncioSinNota',
        titulo: 'Para seguir la conversación',
        ayuda: 'Lo mismo, cuando no quedó ninguna nota: no le dice que algo quedó anotado.',
      },
    ],
  },
  {
    id: 'archivos',
    titulo: 'Fotos y archivos',
    campos: [
      { clave: 'graciasFoto', titulo: 'Gracias por una foto', ayuda: 'Cuando envía una foto que revisa una persona del equipo.' },
      { clave: 'graciasDocumento', titulo: 'Gracias por un documento', ayuda: 'Cuando envía un documento que revisa una persona del equipo.' },
      { clave: 'reenviarArchivo', titulo: 'Archivo que no se pudo abrir', ayuda: 'Le pide que lo envíe otra vez como foto o captura.' },
    ],
  },
  {
    id: 'agenda',
    titulo: 'Agenda',
    campos: [
      {
        clave: 'cupoApartado',
        titulo: 'Cupo apartado',
        ayuda: 'Lo que la IA le dice al apartarle un cupo. {cuando} es el día y la hora. Nunca lo da por confirmado: lo confirma el negocio.',
      },
      {
        clave: 'cupoApartadoBeneficiario',
        titulo: 'Cupo apartado para otra persona',
        ayuda: 'Cuando la cita es para otra persona. {cuando} es el día y la hora; {relacion}, para quién es (por ejemplo «hija»).',
      },
      {
        clave: 'cupoYaApartado',
        titulo: 'Si vuelve a confirmar un cupo ya apartado',
        ayuda: 'Un acuse corto. {cuando} es el día y la hora; {para} agrega «para tu hija» cuando la cita es para otra persona.',
      },
      {
        clave: 'pedirAbono',
        titulo: 'Pedir el abono',
        ayuda: 'Cuando la regla del abono está encendida (Agenda › Lo que agenda la IA) y la cita es lejana. {monto} es el valor del abono; {cuando}, el día y la hora.',
      },
      { clave: 'datosRecibidos', titulo: 'Datos recibidos', ayuda: 'Cuando ya dio sus datos para agendar.' },
      { clave: 'citaYaConfirmada', titulo: 'Cita ya agendada', ayuda: 'Si su asesoría ya quedó agendada y no hay otra respuesta.' },
      { clave: 'queTratamiento', titulo: 'Preguntar qué le interesa', ayuda: 'Cuando no se sabe qué servicio le interesa.' },
    ],
  },
];

/** Las cuatro frases de cada dato. */
export const FRASES_PEDIR_DATO: readonly { clave: keyof PedirDatoIa; titulo: string; ayuda: string }[] = [
  { clave: 'tu', titulo: 'Tono cálido (tú)', ayuda: 'Cómo se lo pide con el tono cálido, por ejemplo «tu nombre».' },
  { clave: 'usted', titulo: 'Tono formal (usted)', ayuda: 'Cómo se lo pide con el tono formal, por ejemplo «su nombre».' },
  { clave: 'neutro', titulo: 'Tono personalizado', ayuda: 'Sin tú ni usted, por ejemplo «el nombre».' },
  { clave: 'modelo', titulo: 'Explicación para la IA', ayuda: 'Cómo se le explica a la IA lo que falta; el cliente no lo ve.' },
];

const vacio = (): MensajesFijosIa => ({
  acuseTraspaso: null,
  graciasFoto: null,
  graciasDocumento: null,
  graciasComprobante: null,
  reenviarArchivo: null,
  sinElAnuncio: null,
  sinElAnuncioSinNota: null,
  datosRecibidos: null,
  citaYaConfirmada: null,
  queTratamiento: null,
  cupoApartado: null,
  cupoApartadoBeneficiario: null,
  cupoYaApartado: null,
  pedirAbono: null,
  pedirDatos: null,
});

/** Una línea por mensaje, sin las vacías. */
const lineas = (texto: string): string[] => texto.split('\n').map(l => l.trim()).filter(Boolean);

/**
 * «Mensajes fijos» (sección `mensajesFijos`): lo que la IA escribe tal cual, sin redactarlo (un acuse, un agradecimiento, el
 * cierre del cupo apartado) y cómo pide cada dato para agendar. Con borrador: aplica al publicar. Cada campo trae escrito lo
 * que dice hoy la IA y se edita encima; igual al de siempre o vacío, se guarda vacío (sigue el de siempre). Cuándo sale cada
 * uno lo decide la IA; que ninguno anuncie el paso al equipo, también.
 */
@Component({
  selector: 'app-mensajes-fijos-ia',
  standalone: true,
  imports: [MaestroDetalleIaComponent, IconoComponent, AyudaComponent, CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, ModoIaComponent, PieEdicionIaComponent, SoloLecturaIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <app-cabecera-pagina titulo="Mensajes fijos" descripcion="Lo que la IA escribe siempre igual y cómo pide cada dato para agendar." />
    @if (editor.cargando()) {
      <app-cargando-marca texto="Cargando los mensajes fijos…" />
    } @else if (editor.errorCarga(); as e) {
      <app-estado-vacio icono="error" variante="error" titulo="No pudimos cargar los mensajes fijos" [descripcion]="e" textoAccion="Reintentar" (accion)="editor.cargar()" />
    } @else {
      <div class="ia-pagina" data-prueba="mensajes-fijos">
        @if (!editor.puedeEditar()) {
          <app-solo-lectura-ia />
        }
        <app-modo-ia modo="borrador" />
        <!-- Maestro-detalle: los grupos de mensajes a la izquierda y los mensajes del grupo elegido a la derecha. Un solo
             borrador para todos: el «Guardar» guarda lo que se cambió en cualquier grupo. -->
        <app-maestro-detalle-ia [abierto]="!!elegido()" textoVacio="Elige un grupo para ver y cambiar sus mensajes." (cerrar)="elegido.set(null)">
          <section class="crm-tarjeta ia-tarjeta ia-maestra" aria-labelledby="ia-mf-grupos">
            <h2 id="ia-mf-grupos" class="ia-tarjeta__titulo">Grupos de mensajes</h2>
            <div class="ia-maestra__desplazable">
              <ul class="ia-lista">
                @for (g of indice; track g.id) {
                  <li class="ia-fila" [class.ia-fila--activa]="elegido() === g.id">
                    <button type="button" class="ia-boton-fila" [attr.data-elegir-grupo]="g.id" (click)="elegido.set(g.id)">
                      <span class="ia-fila__cuerpo">
                        <span class="ia-fila__titulo">{{ g.titulo }}</span>
                        <span class="ia-fila__resumen">{{ g.resumen }}</span>
                      </span>
                    </button>
                  </li>
                }
              </ul>
            </div>
          </section>

          <ng-template #detalleIa>
        <section class="crm-tarjeta ia-tarjeta ia-editor" aria-labelledby="ia-mf-detalle" data-editor>
          <div class="ia-editor__cabeza">
            <h2 id="ia-mf-detalle" class="ia-tarjeta__titulo">{{ tituloElegido() }}</h2>
            <button type="button" class="ia-icono-boton" aria-label="Cerrar" data-cerrar-detalle (click)="elegido.set(null)"><app-icono nombre="cerrar" [tamanoIcono]="16" /></button>
          </div>
          @for (g of grupos; track g.id) {
            @if (elegido() === g.id) {
            <div class="ia-grupo ia-grupo--primero" [attr.data-grupo-mensajes]="g.id">
              <div class="ia-rejilla crm-form-rejilla">
                @for (c of g.campos; track c.clave) {
                  <div class="campo campo--ancho" [attr.data-mensaje-fijo]="c.clave">
                    <div class="ia-etiqueta">
                      <label class="campo__etiqueta" [for]="'ia-mf-' + c.clave">{{ c.titulo }}</label>
                      <app-ayuda [tema]="c.titulo" [texto]="c.ayuda" />
                    </div>
                    <div class="campo__caja campo__caja--area">
                      <textarea
                        [id]="'ia-mf-' + c.clave"
                        class="campo__input"
                        rows="2"
                        [attr.maxlength]="maxMensaje"
                        [value]="texto(c.clave)"
                        [readOnly]="!editor.puedeEditar()"
                        (input)="escribir(c.clave, $event)"
                      ></textarea>
                    </div>
                    @if (editor.errorDe(c.clave); as m) {
                      <p class="campo__error" role="alert">{{ m }}</p>
                    } @else if (marcadores(c.clave); as mk) {
                      <p class="campo__pista">Tiene que llevar {{ mk }}.</p>
                    }
                  </div>
                }
                @if (g.id === 'archivos') {
                  <div class="campo campo--ancho" data-mensaje-fijo="graciasComprobante">
                    <div class="ia-etiqueta">
                      <label class="campo__etiqueta" for="ia-mf-graciasComprobante">Gracias por un comprobante de pago</label>
                      <app-ayuda tema="Gracias por un comprobante de pago" texto="Uno por línea, hasta cinco: la IA los alterna para no sonar igual. Nunca da el pago por aprobado." />
                    </div>
                    <div class="campo__caja campo__caja--area">
                      <textarea
                        id="ia-mf-graciasComprobante"
                        class="campo__input"
                        rows="3"
                        [value]="comprobantes()"
                        [readOnly]="!editor.puedeEditar()"
                        (input)="escribirComprobantes($event)"
                      ></textarea>
                    </div>
                    @if (editor.errorDe('graciasComprobante'); as m) {
                      <p class="campo__error" role="alert">{{ m }}</p>
                    } @else {
                      <p class="campo__pista">Uno por línea, hasta {{ maxComprobantes }}.</p>
                    }
                  </div>
                }
              </div>
            </div>
            }
          }

          @if (elegido() === 'datos') {
          <div class="ia-grupo ia-grupo--primero" data-grupo-mensajes="datos">
            <p class="campo__pista">Las palabras con que la IA le pide cada dato que falta. Qué datos se piden se ve en «Datos para agendar».</p>
            @for (d of datos; track d) {
              <fieldset class="campo campo--ancho" [attr.data-pedir-dato]="d" [disabled]="!editor.puedeEditar()">
                <legend class="campo__etiqueta">{{ etiquetaDato(d) }}</legend>
                <div class="ia-rejilla crm-form-rejilla">
                  @for (f of frases; track f.clave) {
                    <div class="campo">
                      <div class="ia-etiqueta">
                        <label class="campo__etiqueta" [for]="'ia-mf-' + d + '-' + f.clave">{{ f.titulo }}</label>
                        <app-ayuda [tema]="f.titulo" [texto]="f.ayuda" />
                      </div>
                      <div class="campo__caja">
                        <input
                          [id]="'ia-mf-' + d + '-' + f.clave"
                          class="campo__input"
                          type="text"
                          [attr.maxlength]="maxDato"
                          [value]="frase(d, f.clave)"
                          [readOnly]="!editor.puedeEditar()"
                          (input)="escribirFrase(d, f.clave, $event)"
                        />
                      </div>
                    </div>
                  }
                </div>
                @if (editor.errorDe('pedirDatos.' + d); as m) {
                  <p class="campo__error" role="alert">{{ m }}</p>
                }
              </fieldset>
            }
          </div>
          }

          <app-pie-edicion-ia
            [sucio]="editor.sucio()"
            [guardando]="editor.guardando()"
            [puedeEditar]="editor.puedeEditar()"
            [conflicto]="editor.conflicto()"
            [errores]="editor.mensajesError()"
            (guardar)="editor.guardar()"
            (deshacer)="deshacer()"
          />
        </section>
          </ng-template>
        </app-maestro-detalle-ia>
      </div>
    }
  `,
})
export class MensajesFijosIaComponent {
  readonly grupos = GRUPOS_MENSAJES_FIJOS;
  /** La lista de la izquierda: los grupos de mensajes y, al final, cómo pide cada dato. */
  readonly indice: readonly { id: string; titulo: string; resumen: string }[] = [
    ...GRUPOS_MENSAJES_FIJOS.map(g => {
      const n = g.campos.length + (g.id === 'archivos' ? 1 : 0);
      return { id: g.id, titulo: g.titulo, resumen: `${n} mensajes` };
    }),
    { id: 'datos', titulo: 'Cómo pide cada dato para agendar', resumen: `${CAMPOS_EXIGIDOS_IA.length} datos` },
  ];
  /** El grupo abierto a la derecha (o encima, en el celular). */
  readonly elegido = signal<string | null>(null);
  readonly tituloElegido = computed(() => this.indice.find(g => g.id === this.elegido())?.titulo ?? '');
  readonly frases = FRASES_PEDIR_DATO;
  readonly datos: readonly CampoExigidoIa[] = CAMPOS_EXIGIDOS_IA;
  readonly maxMensaje = LIMITES_IA.mensajeFijo.max;
  readonly maxDato = LIMITES_IA.pedirDato.max;
  readonly maxComprobantes = LIMITES_IA.graciasComprobante.max;

  readonly editor = new EditorSeccion(
    'mensajesFijos',
    vacio,
    {
      ...Object.fromEntries(GRUPOS_MENSAJES_FIJOS.flatMap(g => g.campos.map(c => [c.clave, c.titulo]))),
      graciasComprobante: 'Gracias por un comprobante de pago',
      pedirDatos: 'Cómo pide cada dato',
    },
    'Mensajes fijos',
  );

  /** Lo que la persona escribió desde que se cargó (también vacío), por campo. */
  private readonly escrito = signal<Record<string, string>>({});

  constructor() {
    // Al cargar, guardar o deshacer, cada campo vuelve a enseñar lo que dice hoy la IA.
    effect(() => {
      this.editor.vista();
      untracked(() => this.escrito.set({}));
    });
  }

  private porDefecto(): (Omit<MensajesFijosIa, 'pedirDatos'> & { pedirDatos: Record<CampoExigidoIa, PedirDatoIa> }) | null {
    return this.editor.porDefecto<Omit<MensajesFijosIa, 'pedirDatos'> & { pedirDatos: Record<CampoExigidoIa, PedirDatoIa> }>();
  }

  etiquetaDato(d: CampoExigidoIa): string {
    return ETIQUETAS_EXIGIDOS_IA[d];
  }

  /** Los marcadores obligatorios de una plantilla («{cuando} y {relacion}»), o null. */
  marcadores(clave: TextoMensajeFijo): string | null {
    const m = MARCADORES_MENSAJE_FIJO[clave];
    return m ? m.obligatorios.map(x => `{${x}}`).join(' y ') : null;
  }

  /** Lo que se ve: lo escrito, o lo que dice hoy la IA (lo guardado o, sin guardar, el de siempre). */
  texto(clave: TextoMensajeFijo): string {
    return this.escrito()[clave] ?? this.editor.valor()[clave] ?? this.porDefecto()?.[clave] ?? '';
  }

  /** Vacío o igual al de siempre = el de siempre (`null`). */
  escribir(clave: TextoMensajeFijo, evento: Event): void {
    const valor = (evento.target as HTMLTextAreaElement).value;
    this.escrito.update(e => ({ ...e, [clave]: valor }));
    const limpio = valor.trim();
    this.editor.editar({ [clave]: !limpio || limpio === this.porDefecto()?.[clave] ? null : valor } as Partial<MensajesFijosIa>);
  }

  comprobantes(): string {
    return this.escrito()['graciasComprobante'] ?? (this.editor.valor().graciasComprobante ?? this.porDefecto()?.graciasComprobante ?? []).join('\n');
  }

  escribirComprobantes(evento: Event): void {
    const valor = (evento.target as HTMLTextAreaElement).value;
    this.escrito.update(e => ({ ...e, graciasComprobante: valor }));
    const lista = lineas(valor);
    const deSiempre = this.porDefecto()?.graciasComprobante ?? [];
    const igual = lista.length === deSiempre.length && lista.every((l, i) => l === deSiempre[i]);
    this.editor.editar({ graciasComprobante: !lista.length || igual ? null : lista });
  }

  frase(d: CampoExigidoIa, k: keyof PedirDatoIa): string {
    return this.escrito()[`${d}.${k}`] ?? this.editor.valor().pedirDatos?.[d]?.[k] ?? this.porDefecto()?.pedirDatos[d][k] ?? '';
  }

  /** Cada frase por separado: igual a la de siempre o vacía, no se guarda; sin ninguna, `null`. */
  escribirFrase(d: CampoExigidoIa, k: keyof PedirDatoIa, evento: Event): void {
    const valor = (evento.target as HTMLInputElement).value;
    this.escrito.update(e => ({ ...e, [`${d}.${k}`]: valor }));
    const limpio = valor.trim();
    const todos: Partial<Record<CampoExigidoIa, Partial<PedirDatoIa>>> = { ...(this.editor.valor().pedirDatos ?? {}) };
    const dato: Partial<PedirDatoIa> = { ...(todos[d] ?? {}) };
    if (!limpio || limpio === this.porDefecto()?.pedirDatos[d][k]) delete dato[k];
    else dato[k] = valor;
    if (Object.keys(dato).length) todos[d] = dato;
    else delete todos[d];
    this.editor.editar({ pedirDatos: Object.keys(todos).length ? todos : null });
  }

  deshacer(): void {
    this.escrito.set({});
    this.editor.deshacer();
  }
}
