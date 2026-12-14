import { ChangeDetectionStrategy, Component, DestroyRef, Injector, computed, inject, signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatSlideToggleModule, type MatSlideToggleChange } from '@angular/material/slide-toggle';
import {
  AYUDA_RESPUESTAS_RAPIDAS,
  GRUPOS_RESPUESTA_RAPIDA,
  NOMBRE_ESTADO_RESPUESTA_RAPIDA,
  VARIABLE_NOMBRE_CHATWOOT,
  textoConNombres,
  textoFinalRespuesta,
  type DatosRespuestasRapidas,
  type EstadoSincronizacionRespuestas,
  type PlanRespuestasRapidas,
  type RespuestaRapidaVista,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../../core/shared/services/sesion.service';
import { fechaHoraNegocio } from '../../../../core/shared/utilidades/formato';
import { ModoIaComponent, SoloLecturaIaComponent } from '../comun/avisos-ia.component';
import { RouterLink } from '@angular/router';
import { PuedeAbrirPipe } from '../../../../core/shared/pipes/puede-abrir.pipe';
import { IaApi } from '../ia-api';
import { IaEstado } from '../ia-estado.service';
import { PERMISO_IA } from '../vistas-ia';
import { EditorRespuestaRapidaComponent, type DatosEditorRespuesta, type ResultadoEditorRespuesta } from './editor-respuesta-rapida.component';

/** Cuántos códigos se enseñan en la confirmación de encender, por grupo, antes de «y N más». */
const CODIGOS_A_LA_VISTA = 12;

/**
 * «Respuestas rápidas de Chatwoot»: los textos que las asesoras insertan con «/» y un código. Se editan aquí (con los
 * datos del CRM entre llaves) y, con «Mantener Chatwoot al día» encendido, el CRM los publica solo en Chatwoot cada vez
 * que cambian ellos, el precio de la asesoría, un enlace o un servicio. Las hechas a mano en Chatwoot no se tocan.
 */
@Component({
  selector: 'app-respuestas-rapidas-ia',
  standalone: true,
  imports: [MatSlideToggleModule, RouterLink, PuedeAbrirPipe, AyudaComponent, CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, IconoComponent, ModoIaComponent, SoloLecturaIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <app-cabecera-pagina titulo="Respuestas rápidas de Chatwoot" [descripcion]="ayuda.seccion" />
    @if (cargando()) {
      <app-cargando-marca texto="Cargando las respuestas rápidas…" />
    } @else if (errorCarga(); as e) {
      <app-estado-vacio icono="error" variante="error" titulo="No pudimos cargar las respuestas rápidas" [descripcion]="e" textoAccion="Reintentar" (accion)="cargar()" />
    } @else {
      <div class="ia-pagina" data-prueba="respuestas-rapidas">
        <app-modo-ia modo="inmediato" />
        @if (!puedeEditar()) {
          <app-solo-lectura-ia />
        }

        <section class="crm-tarjeta ia-tarjeta" aria-labelledby="rr-sinc-titulo" data-prueba="sincronizacion">
          <div class="ia-tarjeta__cabeza">
            <div class="ia-tarjeta__titulos">
              <h2 id="rr-sinc-titulo" class="ia-tarjeta__titulo">Chatwoot</h2>
              <p class="ia-suave">Ejemplo: si subes el precio de la asesoría a 180.000, en unos segundos /asesoria dice 180.000 en Chatwoot.</p>
            </div>
          </div>
          @if (!sinc().conectado) {
            <p class="ia-banda ia-banda--aviso" data-sin-chatwoot>
              <app-icono nombre="alerta" [tamanoIcono]="16" />
              <span>
                Chatwoot no está conectado al CRM, así que no se puede actualizar.
                @if ('/panel/conexiones' | puedeAbrir) {
                  Revisa su estado en <a class="ia-enlace" routerLink="/panel/conexiones">Conexiones</a>.
                } @else {
                  Pide a quien maneja «Conexiones» que lo revise.
                }
              </span>
            </p>
          }
          <div class="ia-interruptores">
            <div class="ia-interruptores__fila">
              <span class="ia-interruptores__texto">
                <span class="ia-interruptores__etiqueta" id="rr-interruptor">Mantener Chatwoot al día</span>
                <app-ayuda tema="mantener Chatwoot al día" [texto]="ayuda.interruptor" />
              </span>
              <mat-slide-toggle
                [checked]="sinc().activa"
                [disabled]="!puedeEditar() || ocupado() || (!sinc().conectado && !sinc().activa)"
                aria-labelledby="rr-interruptor"
                (change)="alternar($event)"
                data-interruptor
              />
            </div>
          </div>
          <div class="rr-estado" data-estado-sinc>
            @if (!sinc().activa) {
              <!-- Apagado: no se cuenta «por actualizar» ni se ofrece «Actualizar ahora»; se dice qué pasa y cómo encenderlo. -->
              <p class="ia-banda ia-banda--info" data-apagado>
                <app-icono nombre="informacion" [tamanoIcono]="16" />
                <span>Apagado: estos textos se guardan solo aquí y Chatwoot sigue con las respuestas que ya tenía. Enciende «Mantener Chatwoot al día» para publicarlos allí.</span>
              </p>
            } @else if (sinc().estado === 'error') {
              <p class="ia-banda ia-banda--error" role="alert" data-error-sinc>
                <app-icono nombre="error" [tamanoIcono]="16" />
                <span>No pudimos actualizar Chatwoot: {{ sinc().error }} Lo intentamos de nuevo solos cada hora y avisamos a los correos de «Avisos de la plataforma».</span>
              </p>
            } @else if (sinc().enCurso || (sinc().activa && sinc().porSincronizar)) {
              <p class="ia-banda ia-banda--info" data-actualizando><app-icono nombre="reloj" [tamanoIcono]="16" /><span>Actualizando Chatwoot…</span></p>
            }
            @if (sinc().activa) {
              <p class="rr-estado__linea">
                <span>{{ sinc().ultimaEn ? 'Última actualización: ' + fecha(sinc().ultimaEn!) : 'Todavía no se ha actualizado Chatwoot.' }}</span>
                @if (puedeEditar()) {
                  <button type="button" class="ia-boton ia-boton--chico" data-actualizar [disabled]="!sinc().conectado || ocupado()" (click)="actualizarAhora()">
                    <app-icono nombre="refrescar" [tamanoIcono]="14" /> Actualizar ahora
                  </button>
                }
              </p>
              <p class="ia-suave" data-cuentas>{{ cuentas() }}</p>
            }
          </div>
        </section>

        <section class="crm-tarjeta ia-tarjeta" aria-labelledby="rr-lista-titulo" data-prueba="lista-respuestas">
          <div class="ia-tarjeta__cabeza rr-cabeza">
            <div class="ia-tarjeta__titulos">
              <h2 id="rr-lista-titulo" class="ia-tarjeta__titulo">Lo que se publica</h2>
              <p class="ia-suave">{{ ayuda.ajenas }}</p>
            </div>
            @if (puedeEditar()) {
              <button type="button" class="ia-boton ia-boton--primario" data-nueva (click)="abrir(null)"><app-icono nombre="mas" [tamanoIcono]="16" /> Nueva respuesta</button>
            }
          </div>
          <div class="campo rr-buscar">
            <label class="campo__etiqueta" for="rr-buscar">Buscar</label>
            <div class="campo__caja">
              <input id="rr-buscar" class="campo__input" type="search" placeholder="Código o título, por ejemplo labios" [value]="busqueda()" (input)="busqueda.set($any($event.target).value)" />
            </div>
          </div>
          @for (g of grupos(); track g.grupo) {
            <h3 class="ia-subtitulo rr-grupo">{{ g.grupo }} <span class="ia-suave">({{ g.items.length }})</span></h3>
            <ul class="ia-lista">
              @for (r of g.items; track r.id) {
                <li class="ia-fila rr-fila" [class.ia-fila--apagada]="!r.activa" [attr.data-respuesta]="r.codigo">
                  <div class="ia-fila__cuerpo">
                    <span class="ia-fila__titulo rr-fila__titulo">
                      <code class="rr-codigo">/{{ r.codigo }}</code>
                      <span>{{ r.titulo }}</span>
                      @if (sinc().activa || r.estado !== 'por_publicar') {
                        <span class="ia-chip" [class]="claseEstado(r)" [attr.data-estado]="r.estado">{{ nombreEstado[r.estado] }}</span>
                      }
                    </span>
                    @if (r.motivo) {
                      <span class="ia-suave rr-motivo" data-motivo>{{ r.motivo }}</span>
                    }
                    <p class="rr-texto" data-texto-final>{{ textoVisible(r) }}</p>
                    @if (r.estado === 'ajena' && puedeEditar() && sinc().activa) {
                      <div class="ia-acciones ia-acciones--izquierda">
                        <button type="button" class="ia-boton ia-boton--chico" data-reemplazar (click)="reemplazar(r)">Usar la del CRM en Chatwoot</button>
                      </div>
                    }
                  </div>
                  @if (puedeEditar()) {
                    <span class="ia-fila__acciones">
                      <button type="button" class="ia-icono-boton" [attr.aria-label]="'Editar /' + r.codigo" data-editar (click)="abrir(r)">
                        <app-icono nombre="editar" [tamanoIcono]="16" />
                      </button>
                    </span>
                  }
                </li>
              }
            </ul>
          } @empty {
            <p class="ia-suave" data-sin-respuestas>{{ busqueda() ? 'Ninguna respuesta coincide con la búsqueda.' : 'Todavía no hay respuestas rápidas.' }}</p>
          }
        </section>
      </div>
    }
  `,
  styles: [
    `
      .rr-estado {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
      }
      .rr-estado__linea {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--crm-e2);
        margin: 0;
      }
      .rr-cabeza {
        flex-wrap: wrap;
        gap: var(--crm-e2);
      }
      .rr-buscar {
        max-width: 28rem;
      }
      .rr-grupo {
        margin: var(--crm-e3) 0 0;
      }
      .rr-fila__titulo {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
      }
      .rr-codigo {
        font-family: var(--crm-fuente-mono, ui-monospace, monospace);
        font-size: 0.875rem;
        font-weight: 700;
      }
      .rr-motivo {
        display: block;
      }
      .rr-texto {
        margin: 0.25rem 0 0;
        font-size: 0.875rem;
        line-height: 1.45;
        color: var(--crm-texto-suave);
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
      }
    `,
  ],
})
export class RespuestasRapidasIaComponent {
  private api = inject(IaApi);
  private estadoIa = inject(IaEstado);
  private sesion = inject(SesionService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);
  private destruir = inject(DestroyRef);
  /** El de la ruta: el diálogo necesita el `IaApi` de la categoría. */
  private injector = inject(Injector);

  readonly ayuda = AYUDA_RESPUESTAS_RAPIDAS;
  readonly nombreEstado = NOMBRE_ESTADO_RESPUESTA_RAPIDA;
  readonly items = signal<RespuestaRapidaVista[]>([]);
  readonly datos = signal<DatosRespuestasRapidas>({ precioAsesoriaCop: null, politicaDatos: null, enlaces: [], servicios: [] });
  readonly sinc = signal<EstadoSincronizacionRespuestas>({
    activa: false,
    conectado: false,
    estado: 'nunca',
    ultimaEn: null,
    ultimoIntentoEn: null,
    error: null,
    enCurso: false,
    porSincronizar: false,
    resumen: null,
  });
  readonly cargando = signal(true);
  readonly errorCarga = signal<string | null>(null);
  readonly ocupado = signal(false);
  readonly busqueda = signal('');
  private recargas = 0;
  private temporizador: ReturnType<typeof setTimeout> | null = null;

  readonly puedeEditar = computed(() => this.estadoIa.permisos().gestionar && puedeEscribir(this.sesion, PERMISO_IA));

  readonly grupos = computed(() => {
    const q = this.busqueda().trim().toLowerCase().replace(/^\//, '');
    const lista = this.items().filter(r => !q || r.codigo.includes(q) || r.titulo.toLowerCase().includes(q));
    const orden = [...GRUPOS_RESPUESTA_RAPIDA, ...new Set(lista.map(r => r.grupo))].filter((g, i, a) => a.indexOf(g) === i);
    return orden.map(grupo => ({ grupo, items: lista.filter(r => r.grupo === grupo) })).filter(g => g.items.length > 0);
  });

  readonly cuentas = computed(() => {
    const n = (estado: RespuestaRapidaVista['estado']) => this.items().filter(r => r.estado === estado).length;
    const partes = [`${n('en_chatwoot')} en Chatwoot`];
    if (n('pendiente')) partes.push(`${n('pendiente')} con un dato por completar`);
    if (n('ajena')) partes.push(`${n('ajena')} cambiada${n('ajena') === 1 ? '' : 's'} a mano en Chatwoot`);
    if (n('apagada')) partes.push(`${n('apagada')} apagada${n('apagada') === 1 ? '' : 's'}`);
    if (n('por_publicar')) partes.push(`${n('por_publicar')} por actualizar`);
    return `${this.items().length} respuestas: ${partes.join(' · ')}.`;
  });

  constructor() {
    this.cargar();
    this.destruir.onDestroy(() => this.temporizador && clearTimeout(this.temporizador));
  }

  cargar(): void {
    this.api.respuestasRapidas().subscribe({
      next: r => {
        this.items.set(r.items);
        this.datos.set(r.datos);
        this.sinc.set(r.sincronizacion);
        this.cargando.set(false);
        this.errorCarga.set(null);
        this.seguir();
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.errorCarga.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar las respuestas rápidas.');
      },
    });
  }

  /** Mientras Chatwoot se está actualizando, vuelve a mirar unas veces para enseñar cómo quedó. */
  private seguir(): void {
    const pendiente = this.sinc().activa && (this.sinc().enCurso || this.sinc().porSincronizar || this.items().some(r => r.estado === 'por_publicar' && r.activa));
    if (!pendiente || this.recargas >= 6) {
      if (!pendiente) this.recargas = 0;
      return;
    }
    this.recargas++;
    this.temporizador = setTimeout(() => this.cargar(), 3_000);
  }

  fecha(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  claseEstado(r: RespuestaRapidaVista): string {
    return { en_chatwoot: 'ia-chip ia-chip--exito', pendiente: 'ia-chip ia-chip--aviso', ajena: 'ia-chip ia-chip--error', apagada: 'ia-chip', por_publicar: 'ia-chip ia-chip--acento' }[r.estado];
  }

  /** El texto tal como queda en Chatwoot (o, si falta un dato, con el nombre de cada dato entre corchetes). */
  textoVisible(r: RespuestaRapidaVista): string {
    const f = textoFinalRespuesta(r.texto, this.datos(), r.servicioId);
    // El nombre lo pone Chatwoot al insertarla: aquí se lee como dato, no como la variable.
    return f.ok ? f.texto.split(VARIABLE_NOMBRE_CHATWOOT).join('[Nombre del cliente]') : textoConNombres(r.texto, this.datos());
  }

  abrir(r: RespuestaRapidaVista | null): void {
    const grupos = [...new Set([...GRUPOS_RESPUESTA_RAPIDA, ...this.items().map(x => x.grupo)])];
    const datos: DatosEditorRespuesta = { respuesta: r, datos: this.datos(), grupos, sincronizaActiva: this.sinc().activa };
    this.dialogo
      .open<EditorRespuestaRapidaComponent, DatosEditorRespuesta, ResultadoEditorRespuesta>(EditorRespuestaRapidaComponent, { data: datos, width: '44rem', maxWidth: '96vw', autoFocus: 'first-tabbable', injector: this.injector })
      .afterClosed()
      .subscribe(resultado => {
        if (!resultado) return;
        if ('borrada' in resultado) {
          this.items.update(lista => lista.filter(x => x.id !== resultado.borrada));
          this.notificador.exito(this.sinc().activa ? 'Borrada. Se quita de Chatwoot en unos segundos.' : 'Borrada.');
        } else {
          const g = resultado.guardada;
          this.items.update(lista => (lista.some(x => x.id === g.id) ? lista.map(x => (x.id === g.id ? g : x)) : [...lista, g]));
          this.notificador.exito(this.sinc().activa ? 'Guardada. Chatwoot se actualiza en unos segundos.' : 'Guardada.');
        }
        this.recargas = 0;
        this.cargar();
      });
  }

  /** Encender pide confirmar con lo que va a pasar en Chatwoot; apagar también (deja de actualizarse). */
  alternar(evento: MatSlideToggleChange): void {
    // El interruptor enseña lo guardado hasta que el servidor responda.
    evento.source.checked = this.sinc().activa;
    if (!this.puedeEditar() || this.ocupado()) return;
    if (this.sinc().activa) {
      this.confirmar({
        titulo: 'Dejar de mantener Chatwoot al día',
        mensaje: 'Chatwoot se queda con las respuestas que tiene ahora. Lo que cambies aquí, en «Asesoría», en «Material para enviar» o en un servicio ya no llega a Chatwoot hasta que lo vuelvas a encender.',
        textoConfirmar: 'Apagar',
        destructivo: true,
      }).subscribe(si => si && this.cambiarInterruptor(false));
      return;
    }
    this.ocupado.set(true);
    this.api.planRespuestasRapidas().subscribe({
      next: plan => {
        this.ocupado.set(false);
        this.confirmar({
          titulo: 'Mantener Chatwoot al día',
          mensaje: this.resumenPlan(plan),
          avisos: this.detallePlan(plan),
          textoConfirmar: 'Encender y actualizar',
        }).subscribe(si => si && this.cambiarInterruptor(true));
      },
      error: (e: unknown) => {
        this.ocupado.set(false);
        this.notificador.error(e, 'No pudimos leer Chatwoot. Vuelve a intentarlo en unos minutos.');
      },
    });
  }

  resumenPlan(p: PlanRespuestasRapidas): string {
    const partes = [
      p.crear.length ? `crear ${p.crear.length}` : '',
      p.actualizar.length ? `actualizar ${p.actualizar.length}` : '',
      p.quitar.length ? `quitar ${p.quitar.length}` : '',
    ].filter(Boolean);
    const cambios = partes.length ? `Al encender, en Chatwoot se van a ${partes.join(', ').replace(/, ([^,]*)$/, ' y $1')}` : 'Al encender, Chatwoot no cambia';
    return `${cambios}${p.iguales ? `; ${p.iguales} ya están iguales` : ''}. Las respuestas que alguien creó a mano en Chatwoot no se tocan.`;
  }

  detallePlan(p: PlanRespuestasRapidas): string[] {
    const lista = (codigos: string[]) =>
      codigos.slice(0, CODIGOS_A_LA_VISTA).map(c => `/${c}`).join(', ') + (codigos.length > CODIGOS_A_LA_VISTA ? ` y ${codigos.length - CODIGOS_A_LA_VISTA} más` : '');
    const avisos: string[] = [];
    if (p.crear.length) avisos.push(`Crear (${p.crear.length}): ${lista(p.crear)}.`);
    if (p.actualizar.length) avisos.push(`Actualizar (${p.actualizar.length}): ${lista(p.actualizar)}.`);
    if (p.quitar.length) avisos.push(`Quitar (${p.quitar.length}): ${lista(p.quitar)}.`);
    if (p.ajenas.length) avisos.push(`Ya existen en Chatwoot hechas a mano y no se tocan (${p.ajenas.length}): ${lista(p.ajenas)}.`);
    if (p.pendientes.length) avisos.push(`No se publican hasta completar un dato (${p.pendientes.length}): ${lista(p.pendientes.map(x => x.codigo))}.`);
    return avisos;
  }

  actualizarAhora(): void {
    if (this.ocupado()) return;
    this.ocupado.set(true);
    this.api.actualizarRespuestasRapidas().subscribe({
      next: s => {
        this.ocupado.set(false);
        this.sinc.set(s);
        if (s.estado === 'error') this.notificador.error(null, `No pudimos actualizar Chatwoot: ${s.error ?? ''}`);
        else this.notificador.exito('Chatwoot quedó al día.');
        this.cargar();
      },
      error: (e: unknown) => {
        this.ocupado.set(false);
        this.notificador.error(e, 'No pudimos actualizar Chatwoot. Vuelve a intentarlo en unos minutos.');
      },
    });
  }

  reemplazar(r: RespuestaRapidaVista): void {
    this.confirmar({
      titulo: `Usar la del CRM en /${r.codigo}`,
      mensaje: `El texto que tiene hoy /${r.codigo} en Chatwoot se pierde y queda el de esta lista.`,
      detalle: this.textoVisible(r),
      textoConfirmar: 'Reemplazar en Chatwoot',
      destructivo: true,
    }).subscribe(si => {
      if (!si) return;
      this.api.reemplazarRespuestaRapida(r.id).subscribe({
        next: () => {
          this.notificador.exito('Listo. Chatwoot se actualiza en unos segundos.');
          this.recargas = 0;
          this.cargar();
        },
        error: (e: unknown) => this.notificador.error(e, 'No pudimos hacerlo. Vuelve a intentarlo en un momento.'),
      });
    });
  }

  private cambiarInterruptor(activa: boolean): void {
    this.ocupado.set(true);
    this.api.interruptorRespuestasRapidas(activa).subscribe({
      next: s => {
        this.ocupado.set(false);
        this.sinc.set(s);
        if (activa && s.estado === 'error') this.notificador.error(null, `Quedó encendido, pero Chatwoot no respondió: ${s.error ?? ''} Lo intentamos de nuevo solos.`);
        else this.notificador.exito(activa ? 'Encendido: Chatwoot quedó al día y se actualiza solo.' : 'Apagado: Chatwoot se queda con lo que tiene.');
        this.cargar();
      },
      error: (e: unknown) => {
        this.ocupado.set(false);
        this.notificador.error(e, 'No pudimos cambiarlo. Vuelve a intentarlo en un momento.');
      },
    });
  }

  private confirmar(datos: DatosConfirmar) {
    return this.dialogo.open<ConfirmarDialogComponent, DatosConfirmar, boolean>(ConfirmarDialogComponent, { data: datos, width: '32rem', maxWidth: '94vw' }).afterClosed();
  }
}
