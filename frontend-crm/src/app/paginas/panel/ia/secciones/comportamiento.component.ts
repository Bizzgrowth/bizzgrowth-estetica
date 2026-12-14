import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PuedeAbrirPipe } from '../../../../core/shared/pipes/puede-abrir.pipe';
import { LIMITES_IA, TONOS_AGENTE, notaPromocionNoAplicaValida, type ComportamientoIa, type NumeroComportamientoAgente, type TonoAgente } from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { ModoIaComponent, PieEdicionIaComponent, SoloLecturaIaComponent } from '../comun/avisos-ia.component';
import { CampoTextoIaComponent } from '../comun/campo-texto-ia.component';
import { EditorSeccion } from '../comun/editores';
import { InterruptoresComponent } from '../../../../core/shared/components/interruptores/interruptores.component';
import { CuandoRespondeIaComponent } from './cuando-responde.component';
import { ReglasIaComponent } from './reglas.component';

/** Una situación por línea, sin las vacías. */
const lineas = (texto: string): string[] => texto.split('\n').map(l => l.trim()).filter(Boolean);

export const NOMBRE_TONO: Record<TonoAgente, string> = { formal: 'Formal', calido: 'Cálido', personalizado: 'Personalizado' };

export type ClaveTexto =
  | 'nombreAsistente'
  | 'identidad'
  | 'asesorar'
  | 'presentarOpciones'
  | 'eligeServicio'
  | 'agendar'
  | 'nuncaHacer'
  | 'precioServicio'
  | 'insistePrecio'
  | 'alPasarAPersona'
  | 'trasTraspaso'
  | 'alVolverDePersona'
  | 'promocionNoVigente'
  | 'notaPromocionNoAplica'
  | 'reglaAgendarConAgenda'
  | 'reglaAgendarConAsesora'
  | 'reglaAgendarSinAgenda'
  | 'reglaAgendarCorta';
export interface CampoTexto {
  clave: ClaveTexto;
  etiqueta: string;
  ayuda: string;
  limites: { min: number; max: number };
  filas?: number;
}

const LARGO = LIMITES_IA.textoComportamiento;
const CORTO = LIMITES_IA.textoSituacion;

const TEXTOS: CampoTexto[] = [
  // el nombre propio de la asistente («Clara»).
  {
    clave: 'nombreAsistente',
    etiqueta: 'Nombre de la IA',
    ayuda: 'Con este nombre se presenta, por ejemplo «Clara». Siempre aclara que es una asistente virtual del negocio. Vacío: sin nombre.',
    limites: LIMITES_IA.nombreAsistente,
    filas: 1,
  },
  { clave: 'identidad', etiqueta: 'Identidad y tono', ayuda: 'Quién es y cómo escribe. Por ejemplo: «Tutea, frases cortas, un emoji como mucho».', limites: LARGO },
  { clave: 'asesorar', etiqueta: 'Cómo asesorar', ayuda: 'Cómo ayuda a decidir. Por ejemplo: «Primero pregunta qué zona quiere mejorar y desde cuándo le molesta».', limites: LARGO },
  {
    clave: 'presentarOpciones',
    etiqueta: 'Cómo presenta las opciones',
    ayuda: 'Cómo presenta las opciones del catálogo cuando la persona cuenta lo que quiere mejorar, y quién decide.',
    limites: CORTO,
    filas: 4,
  },
  {
    clave: 'eligeServicio',
    etiqueta: 'Si encajan varios servicios',
    ayuda: 'Qué hace cuando varios servicios sirven para lo que quiere y ella todavía no eligió uno. La IA nunca elige por ella.',
    limites: CORTO,
    filas: 4,
  },
  { clave: 'agendar', etiqueta: 'Cómo llevar a agendar', ayuda: 'Cuándo ofrece la asesoría y cómo pide los datos. Por ejemplo: «Ofrece la asesoría cuando ya sabe qué quiere tratar».', limites: LARGO },
  { clave: 'nuncaHacer', etiqueta: 'Qué nunca hacer', ayuda: 'Lo que la IA no hace nunca. Por ejemplo: «No promete resultados ni compara con otros negocios».', limites: LARGO },
];

/** Precios y paso a una persona (R17): lo que antes estaba escrito en el agente. Cuándo aplica cada uno lo decide el agente. */
const PRECIOS_Y_PERSONA: CampoTexto[] = [
  { clave: 'precioServicio', etiqueta: 'Precio de un servicio', ayuda: 'Qué dice cuando le preguntan cuánto cuesta un servicio.', limites: CORTO, filas: 3 },
  {
    clave: 'insistePrecio',
    etiqueta: 'Si insiste en un precio',
    ayuda: 'Qué hace si vuelve a pedir un precio que no se le dio. En qué vez le ofrece una asesora y en cuál la pasa se elige abajo.',
    limites: CORTO,
    filas: 3,
  },
  { clave: 'alPasarAPersona', etiqueta: 'Qué le dice al pasarla', ayuda: 'Lo que le dice cuando pasa la conversación a una asesora (una queja, un síntoma, un pago): qué sigue, sin prometer una llamada.', limites: CORTO, filas: 3 },
  {
    clave: 'trasTraspaso',
    etiqueta: 'Mientras nadie del equipo la atiende',
    ayuda: 'Qué hace hasta que una asesora toma la conversación.',
    limites: CORTO,
    filas: 3,
  },
  {
    clave: 'alVolverDePersona',
    etiqueta: 'Al retomar la conversación',
    ayuda: 'Cómo retoma la conversación cuando una asesora se la devuelve («La IA continúa» o «Marcar como pendiente»).',
    limites: CORTO,
    filas: 4,
  },
  {
    // el asistente solo usa las promociones vigentes hoy del módulo «Promociones»; que no confirme ni repita la cifra
    // de otra lo hace cumplir el código.
    clave: 'promocionNoVigente',
    etiqueta: 'Si pide una promoción que no está vigente',
    ayuda: 'Qué le dice cuando nombra una promoción, un descuento o un código que no está vigente en «Promociones». La IA nunca la confirma ni repite su cifra.',
    limites: CORTO,
    filas: 3,
  },
  {
    // Nota interna (el cliente no la ve) cuando pide una promoción vigente que no le aplica; el contrato exige los dos marcadores.
    clave: 'notaPromocionNoAplica',
    etiqueta: 'Nota si pide una promoción que no le aplica',
    ayuda:
      'Nota para el equipo, que el cliente no ve. Tiene que llevar {promocion} (el nombre de la promoción) y {porque} (por qué no le aplica), por ejemplo «es solo para clientes nuevas».',
    limites: CORTO,
    filas: 3,
  },
];

/**
 * La regla «Agendar» cuando la IA trabaja con sus reglas y textos fijos (sin sus herramientas), según cómo se agenda. Ese
 * modo lo elige solo la plataforma: estos textos se editan en «Avanzado (plataforma)» y el negocio no los ve.
 */
export const AGENDAR_RESPALDO: CampoTexto[] = [
  {
    clave: 'reglaAgendarConAgenda',
    etiqueta: 'Con la agenda de la IA',
    ayuda: 'Cuando la IA aparta cupos en su agenda: qué hace cuando quiere agendar.',
    limites: LIMITES_IA.reglaAgendar,
    filas: 5,
  },
  {
    clave: 'reglaAgendarConAsesora',
    etiqueta: 'Con una asesora que confirma la hora',
    ayuda: 'Cuando la IA pide el día y la franja y una asesora confirma la hora.',
    limites: LIMITES_IA.reglaAgendar,
    filas: 5,
  },
  { clave: 'reglaAgendarSinAgenda', etiqueta: 'Sin agenda', ayuda: 'Cuando la IA no ofrece días ni horas.', limites: LIMITES_IA.reglaAgendar, filas: 4 },
  {
    clave: 'reglaAgendarCorta',
    etiqueta: 'Versión corta',
    ayuda: 'La que usa en los mensajes que no son de agenda, para no alargar las instrucciones.',
    limites: LIMITES_IA.reglaAgendar,
    filas: 3,
  },
];

interface CampoNumero {
  clave: NumeroComportamientoAgente;
  etiqueta: string;
  ayuda: string;
  limites: { min: number; max: number };
}

/** Cuándo pasa a una asesora si insiste en un precio que no se le da. */
const NUMEROS_PRECIO: CampoNumero[] = [
  { clave: 'precioOfreceAsesoraEn', etiqueta: 'Le ofrece una asesora en la vez', ayuda: 'Contando la primera vez que lo pide. Por ejemplo, 2: la segunda vez.', limites: LIMITES_IA.precioInsistencia },
  { clave: 'precioPasaEn', etiqueta: 'La pasa a una asesora en la vez', ayuda: 'Tiene que ser después de ofrecérsela.', limites: LIMITES_IA.precioInsistencia },
];

/** Naturalidad: cada cuánto ofrece agendar y el largo de los mensajes. */
const NUMEROS_NATURALIDAD: CampoNumero[] = [
  { clave: 'ofertaCadaMensajes', etiqueta: 'Ofrece agendar como mucho una vez cada', ayuda: 'Número de mensajes. Nunca lo ofrece si ya está agendando o dijo que no.', limites: LIMITES_IA.ofertaCadaMensajes },
  { clave: 'largoPrimerMensaje', etiqueta: 'Largo del primer mensaje', ayuda: 'Máximo de letras del saludo con la primera respuesta.', limites: LIMITES_IA.largoMensaje },
  { clave: 'largoMensaje', etiqueta: 'Largo de los demás mensajes', ayuda: 'Máximo de letras. Si se pasa, la IA quita las frases que sobran.', limites: LIMITES_IA.largoMensaje },
  { clave: 'largoInformacion', etiqueta: 'Largo al explicar un servicio', ayuda: 'Máximo de letras cuando le piden la información de un servicio.', limites: LIMITES_IA.largoMensaje },
];

/**
 * Comportamiento: tono e instrucciones base, que van en la configuración corta con borrador, en dos
 * columnas que fluyen (cómo se presenta y asesora; precios, paso a una asesora y largo de los mensajes); debajo, lo que
 * la IA hace sola cuando el cliente deja de responder (interruptores del negocio, `pantalla="ia"`: al instante, sin
 * publicar), «Cuándo responde la IA» (la sección `horarios`, con su propio borrador) y las reglas de negocio, que el
 * agente consulta en vivo y aplican al instante.
 */
@Component({
  selector: 'app-comportamiento-ia',
  standalone: true,
  imports: [NgTemplateOutlet, AyudaComponent, CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, CampoTextoIaComponent, ModoIaComponent, PieEdicionIaComponent, SoloLecturaIaComponent, ReglasIaComponent, CuandoRespondeIaComponent, InterruptoresComponent, RouterLink, PuedeAbrirPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <app-cabecera-pagina
      titulo="Comportamiento"
      descripcion="Cómo se presenta, asesora y lleva a agendar la IA. Un campo vacío usa el texto de siempre."
    />
    @if (editor.cargando()) {
      <app-cargando-marca texto="Cargando el comportamiento…" />
    } @else if (editor.errorCarga(); as e) {
      <app-estado-vacio icono="error" variante="error" titulo="No pudimos cargar el comportamiento" [descripcion]="e" textoAccion="Reintentar" (accion)="editor.cargar()" />
    } @else {
      <div class="ia-pagina" data-prueba="comportamiento">
        @if (!editor.puedeEditar()) {
          <app-solo-lectura-ia />
        }
        <section class="crm-tarjeta ia-tarjeta" aria-labelledby="ia-comp-titulo">
          <div class="ia-tarjeta__cabeza">
            <div class="ia-tarjeta__titulos">
              <h2 id="ia-comp-titulo" class="ia-tarjeta__titulo">Cómo habla y asesora</h2>
            </div>
          </div>
          <app-modo-ia modo="borrador" />

          <!-- Dos columnas que fluyen por su cuenta (sin filas compartidas que dejen huecos); en angosto, una sola. Los textos
               largos tienen un alto máximo y se leen dentro de su caja: así las dos columnas quedan parejas. -->
          <div class="ia-columnas ia-columnas--textos">
            <div class="ia-columna" data-prueba="presentacion">
              <fieldset class="campo" [disabled]="!editor.puedeEditar()">
                <legend class="campo__etiqueta">Tono</legend>
                <div class="ia-segmentos" role="radiogroup" aria-label="Tono">
                  <label class="ia-segmento">
                    <input type="radio" name="ia-tono" value="" [checked]="editor.valor().tono === null" (change)="editor.editar({ tono: null })" />
                    <span>De siempre ({{ nombreTono(tonoDefecto()) }})</span>
                  </label>
                  @for (t of tonos; track t) {
                    <label class="ia-segmento">
                      <input type="radio" name="ia-tono" [value]="t" [checked]="editor.valor().tono === t" (change)="editor.editar({ tono: t })" [attr.data-tono]="t" />
                      <span>{{ nombreTono(t) }}</span>
                    </label>
                  }
                </div>
              </fieldset>

              @for (t of textos; track t.clave) {
                <app-campo-texto-ia
                  [id]="'ia-comp-' + t.clave"
                  [etiqueta]="t.etiqueta"
                  [ayuda]="t.ayuda"
                  [valor]="editor.valor()[t.clave] ?? null"
                  [porDefecto]="defecto(t.clave)"
                  [min]="t.limites.min"
                  [max]="t.limites.max"
                  [filas]="t.filas ?? 4"
                  [multilinea]="t.filas !== 1"
                  [soloLectura]="!editor.puedeEditar()"
                  [error]="editor.errorDe(t.clave)"
                  (cambio)="editar(t.clave, $event)"
                />
              }
            </div>

            <div class="ia-columna">
              <div class="ia-grupo ia-grupo--primero" data-prueba="precios-y-persona">
                <h3 class="ia-subtitulo">Precios y paso a una asesora</h3>
                <p class="campo__pista">
                  El valor de la asesoría se cambia en <a class="ia-enlace" routerLink="../asesoria">Asesoría</a> y el de cada servicio, en
                  @if ('/panel/servicios' | puedeAbrir) {
                    <a class="ia-enlace" routerLink="/panel/servicios">Servicios</a>.
                  } @else {
                    «Servicios».
                  }
                </p>
                @for (t of preciosYPersona; track t.clave) {
                  <app-campo-texto-ia
                    [id]="'ia-comp-' + t.clave"
                    [etiqueta]="t.etiqueta"
                    [ayuda]="t.ayuda"
                    [valor]="editor.valor()[t.clave] ?? null"
                    [porDefecto]="defecto(t.clave)"
                    [min]="t.limites.min"
                    [max]="t.limites.max"
                    [filas]="t.filas ?? 6"
                    [soloLectura]="!editor.puedeEditar()"
                    [error]="editor.errorDe(t.clave)"
                    (cambio)="editar(t.clave, $event)"
                  />
                }
                <!-- Vista previa de la nota con un ejemplo, para ver que los dos marcadores quedan bien puestos. -->
                <p class="campo__pista" data-vista-nota-promocion>
                  @if (vistaNotaPromocion(); as v) {
                    Así la lee el equipo: «{{ v }}»
                  } @else {
                    La nota tiene que llevar {{ '{promocion}' }} y {{ '{porque}' }}.
                  }
                </p>
                <div class="ia-numeros" data-prueba="precio-insistente">
                  @for (n of numerosPrecio; track n.clave) {
                    <ng-container [ngTemplateOutlet]="numeroTpl" [ngTemplateOutletContext]="{ $implicit: n }" />
                  }
                </div>
                <app-campo-texto-ia
                  id="ia-comp-motivosTraspaso"
                  etiqueta="Cuándo pasa a una asesora"
                  ayuda="Las situaciones en que la IA pasa la conversación a una asesora. Por ejemplo: «pide hablar con una persona» o «tiene una queja»."
                  pista="Una situación por línea, hasta 10. Una urgencia pasa siempre."
                  [valor]="motivosTexto()"
                  [porDefecto]="motivosDefecto()"
                  [filas]="4"
                  [soloLectura]="!editor.puedeEditar()"
                  [error]="editor.errorDe('motivosTraspaso')"
                  (cambio)="editarMotivos($event)"
                />
              </div>
              <div class="ia-grupo" data-prueba="naturalidad">
                <h3 class="ia-subtitulo">Largo y ritmo de los mensajes</h3>
                <div class="ia-numeros">
                  @for (n of numerosNaturalidad; track n.clave) {
                    <ng-container [ngTemplateOutlet]="numeroTpl" [ngTemplateOutletContext]="{ $implicit: n }" />
                  }
                </div>
              </div>

            </div>
          </div>

          <ng-template #numeroTpl let-n>
            <div class="campo" [attr.data-numero]="n.clave">
              <div class="ia-etiqueta">
                <label class="campo__etiqueta" [for]="'ia-comp-' + n.clave">{{ n.etiqueta }}</label>
                <app-ayuda [tema]="n.etiqueta" [texto]="n.ayuda" />
              </div>
              <div class="campo__caja">
                <input
                  [id]="'ia-comp-' + n.clave"
                  class="campo__input"
                  type="number"
                  inputmode="numeric"
                  [min]="n.limites.min"
                  [max]="n.limites.max"
                  step="1"
                  [value]="numero(n.clave)"
                  [readOnly]="!editor.puedeEditar()"
                  (input)="editarNumero(n.clave, $event)"
                />
              </div>
              @if (editor.errorDe(n.clave); as m) {
                <p class="campo__error" role="alert">{{ m }}</p>
              } @else {
                <p class="campo__pista">De {{ n.limites.min }} a {{ n.limites.max }}.</p>
              }
            </div>
          </ng-template>

          <app-pie-edicion-ia
            [sucio]="editor.sucio()"
            [guardando]="editor.guardando()"
            [puedeEditar]="editor.puedeEditar()"
            [conflicto]="editor.conflicto()"
            [errores]="editor.mensajesError()"
            (guardar)="editor.guardar()"
            (deshacer)="editor.deshacer()"
          />
        </section>

        <!-- Cuándo responde y las reglas: dos tarjetas independientes, cada una en su columna. -->
        <div class="ia-columnas ia-columnas--tarjetas">
          <div class="ia-columna">
            <app-interruptores pantalla="ia" titulo="Cuando el cliente deja de responder" ayuda="Se guarda al instante, sin publicar." />
            <app-cuando-responde-ia />
          </div>
          <div class="ia-columna">
            <app-reglas-ia />
          </div>
        </div>
      </div>
    }
  `,
})
export class ComportamientoIaComponent {
  readonly editor = new EditorSeccion(
    'comportamiento',
    (): ComportamientoIa => ({
      tono: null,
      identidad: null,
      asesorar: null,
      agendar: null,
      nuncaHacer: null,
      presentarOpciones: null,
      precioServicio: null,
      insistePrecio: null,
      motivosTraspaso: null,
      alPasarAPersona: null,
      trasTraspaso: null,
      alVolverDePersona: null,
      promocionNoVigente: null,
      notaPromocionNoAplica: null,
      nombreAsistente: null,
    }),
    {
      tono: 'Tono',
      ...Object.fromEntries([...TEXTOS, ...PRECIOS_Y_PERSONA, ...AGENDAR_RESPALDO].map(t => [t.clave, t.etiqueta])),
      ...Object.fromEntries([...NUMEROS_PRECIO, ...NUMEROS_NATURALIDAD].map(n => [n.clave, n.etiqueta])),
      motivosTraspaso: 'Cuándo pasa a una asesora',
    },
    'Comportamiento',
  );

  /**
   * La nota de «promoción que no le aplica» con un ejemplo («2x1 en labios», «es solo para clientes nuevas»): la escrita
   * o, vacía, la de siempre. `null` si le falta un marcador (el aviso lo da el campo al guardar).
   */
  vistaNotaPromocion(): string | null {
    const nota = (this.editor.valor().notaPromocionNoAplica ?? '').trim() || this.defecto('notaPromocionNoAplica') || '';
    if (!nota || !notaPromocionNoAplicaValida(nota)) return null;
    return nota.split('{promocion}').join('2x1 en labios').split('{porque}').join('es solo para clientes nuevas');
  }

  readonly tonos = TONOS_AGENTE;
  readonly textos = TEXTOS;
  readonly preciosYPersona = PRECIOS_Y_PERSONA;
  readonly numerosPrecio = NUMEROS_PRECIO;
  readonly numerosNaturalidad = NUMEROS_NATURALIDAD;

  nombreTono(t: TonoAgente | null): string {
    return t ? NOMBRE_TONO[t] : '—';
  }

  tonoDefecto(): TonoAgente | null {
    return this.editor.porDefecto<ComportamientoIa>()?.tono ?? null;
  }

  defecto(clave: ClaveTexto): string | null {
    return this.editor.porDefecto<ComportamientoIa>()?.[clave] ?? null;
  }

  /** El número que se ve: el guardado o, sin guardar, el de siempre. */
  numero(clave: NumeroComportamientoAgente): number | null {
    return this.editor.valor()[clave] ?? this.editor.porDefecto<ComportamientoIa>()?.[clave] ?? null;
  }

  /** Vacío o igual al de siempre = el de siempre (`null`); lo demás se guarda tal cual (el servidor valida el rango). */
  editarNumero(clave: NumeroComportamientoAgente, evento: Event): void {
    const crudo = (evento.target as HTMLInputElement).value.trim();
    const n = crudo === '' ? null : Number(crudo);
    const deSiempre = this.editor.porDefecto<ComportamientoIa>()?.[clave] ?? null;
    this.editor.editar({ [clave]: n === null || Number.isNaN(n) || n === deSiempre ? null : n });
  }

  editar(clave: ClaveTexto, texto: string): void {
    this.editor.editar({ [clave]: texto });
  }

  /** Lo que se escribe en «Cuándo pasa a una persona» tal cual (con la línea vacía en la que se está escribiendo). */
  private readonly motivosCrudo = signal<string | null>(null);

  /** La lista de «Cuándo pasa a una persona», una por línea; lo escrito, mientras diga la misma lista. */
  motivosTexto(): string | null {
    const lista = this.editor.valor().motivosTraspaso ?? [];
    const crudo = this.motivosCrudo();
    if (crudo !== null && JSON.stringify(lineas(crudo)) === JSON.stringify(lista)) return crudo;
    return lista.length ? lista.join('\n') : null;
  }

  motivosDefecto(): string | null {
    return this.editor.porDefecto<ComportamientoIa>()?.motivosTraspaso?.join('\n') ?? null;
  }

  editarMotivos(texto: string): void {
    this.motivosCrudo.set(texto);
    const lista = lineas(texto);
    this.editor.editar({ motivosTraspaso: lista.length ? lista : null });
  }
}
