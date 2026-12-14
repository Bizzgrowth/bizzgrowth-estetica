import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { LIMITES_IA, type DestinosChatwootIa, type ResponsableEfectivoIa, type ResponsableIa } from '@bizzgrowth-crm/contratos';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { PieEdicionIaComponent, SoloLecturaIaComponent } from '../comun/avisos-ia.component';
import { CampoTextoIaComponent } from '../comun/campo-texto-ia.component';
import { MaestroDetalleIaComponent } from '../comun/maestro-detalle-ia.component';
import { EditorLista } from '../comun/editores';
import { IaApi } from '../ia-api';
import { claveDesde } from '../vistas-ia';
import { SELECTOR_CRM } from '../../../../core/shared/components/selector';

const VACIO = (): ResponsableIa => ({ nombre: null, tipo: null, chatwootEquipoId: null, chatwootUsuarioId: null, horario: null, notaHorario: null });

/** A quién llega en Chatwoot: «Pagos y Asesora A», con los nombres de Chatwoot, o solo la nota. */
export function resumenDestino(r: Pick<ResponsableEfectivoIa, 'chatwootEquipoId' | 'chatwootUsuarioId'>, destinos: DestinosChatwootIa | null = null): string {
  const nombre = (lista: { id: number; nombre: string }[] | undefined, id: number, que: string) => lista?.find(o => o.id === id)?.nombre ?? `${que} ${id}`;
  const partes = [
    r.chatwootEquipoId ? nombre(destinos?.equipos, r.chatwootEquipoId, 'Equipo') : '',
    r.chatwootUsuarioId ? nombre(destinos?.personas, r.chatwootUsuarioId, 'Persona') : '',
  ].filter(Boolean);
  return partes.length ? `En Chatwoot: ${partes.join(' y ')}` : 'Solo deja la nota en la conversación';
}

/**
 * Responsables: la persona o el
 * equipo de Chatwoot a quien el agente avisa en cada tema. Van con borrador y
 * llegan al agente dentro de cada servicio.
 *
 * sin «Cuándo atiende» ni «Nota del horario»: el agente no los usaba y repetían el horario del equipo, que vive
 * en el horario del negocio, en «Agenda» (y el turno de cada persona, en «Alertas al turno»).
 */
@Component({
  selector: 'app-responsables-ia',
  standalone: true,
  imports: [MaestroDetalleIaComponent, SELECTOR_CRM, CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, IconoComponent, CampoTextoIaComponent, PieEdicionIaComponent, SoloLecturaIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <app-cabecera-pagina
      titulo="Responsables"
      descripcion="A quién avisa la IA en cada tema: pagos, datos personales, reservado, quejas y agenda."
    />
    @if (editor.cargando()) {
      <app-cargando-marca texto="Cargando los responsables…" />
    } @else if (editor.errorCarga(); as e) {
      <app-estado-vacio icono="error" variante="error" titulo="No pudimos cargar los responsables" [descripcion]="e" textoAccion="Reintentar" (accion)="editor.cargar()" />
    } @else {
      <div class="ia-pagina" data-prueba="responsables">
        @if (!editor.puedeEditar()) {
          <app-solo-lectura-ia />
        }
        <app-maestro-detalle-ia [abierto]="!!editor.edicion()" textoVacio="Elige un responsable para ver o cambiar a quién avisa la IA." (cerrar)="editor.cerrar()">
          <section class="crm-tarjeta ia-tarjeta ia-maestra" aria-labelledby="ia-resp-lista">
            <div class="ia-editor__cabeza">
              <h2 id="ia-resp-lista" class="ia-tarjeta__titulo">Responsables ({{ editor.items().length }})</h2>
              @if (editor.puedeEditar()) {
                <button type="button" class="ia-boton ia-boton--suave ia-boton--chico" data-agregar [disabled]="lleno()" (click)="editor.nuevo({ tipo: 'equipo' })">
                  <app-icono nombre="mas" [tamanoIcono]="14" /> Agregar responsable
                </button>
              }
            </div>
            <div class="ia-maestra__desplazable">
            <ul class="ia-lista">
              @for (item of editor.items(); track item.clave) {
                <li class="ia-fila" [class.ia-fila--activa]="editor.edicion()?.clave === item.clave" [attr.data-responsable]="item.clave">
                  <button type="button" class="ia-boton-fila" (click)="editor.elegir(item.clave)">
                    <span class="ia-fila__cuerpo">
                      <span class="ia-fila__titulo">
                        {{ item.efectivo.nombre }}
                        <span class="ia-chip">{{ item.efectivo.tipo === 'persona' ? 'Persona' : 'Equipo' }}</span>
                        @if (item.origen !== 'por_defecto') {
                          <span class="ia-chip ia-chip--acento">{{ item.origen === 'editado' ? 'Editado' : 'Del negocio' }}</span>
                        }
                      </span>
                      <span class="ia-fila__resumen">{{ destino(item.efectivo, destinos()) }}</span>
                    </span>
                  </button>
                </li>
              }
            </ul>
            </div>
          </section>

          <ng-template #detalleIa>
          @if (editor.edicion(); as e) {
            <section class="crm-tarjeta ia-tarjeta ia-editor" aria-labelledby="ia-resp-editor" data-editor>
              <div class="ia-editor__cabeza">
                <h2 id="ia-resp-editor" class="ia-tarjeta__titulo">{{ e.nuevo ? 'Nuevo responsable' : (editor.elegido()?.efectivo?.nombre ?? e.clave) }}</h2>
                <button type="button" class="ia-icono-boton" aria-label="Cerrar" data-cerrar-detalle (click)="editor.cerrar()"><app-icono nombre="cerrar" [tamanoIcono]="16" /></button>
              </div>

              <app-campo-texto-ia id="ia-resp-nombre" etiqueta="Nombre, como lo ve el negocio" [multilinea]="false" [valor]="e.datos.nombre" [porDefecto]="porDefecto()?.nombre ?? null"
                [min]="limites.responsableNombre.min" [max]="limites.responsableNombre.max" [soloLectura]="!editor.puedeEditar()" [error]="editor.errorDe('nombre')" (cambio)="nombre($event)" />

              <fieldset class="campo" [disabled]="!editor.puedeEditar()">
                <legend class="campo__etiqueta">Es</legend>
                <div class="ia-segmentos">
                  @if (porDefecto()) {
                    <label class="ia-segmento"><input type="radio" name="ia-resp-tipo" [checked]="e.datos.tipo === null" (change)="editor.editar({ tipo: null })" /><span>El de siempre ({{ porDefecto()!.tipo === 'persona' ? 'persona' : 'equipo' }})</span></label>
                  }
                  <label class="ia-segmento"><input type="radio" name="ia-resp-tipo" [checked]="e.datos.tipo === 'persona'" (change)="editor.editar({ tipo: 'persona' })" /><span>Una persona</span></label>
                  <label class="ia-segmento"><input type="radio" name="ia-resp-tipo" [checked]="e.datos.tipo === 'equipo'" (change)="editor.editar({ tipo: 'equipo' })" /><span>Un equipo</span></label>
                </div>
                @if (editor.errorDe('tipo'); as m) { <p class="campo__error" role="alert">{{ m }}</p> }
              </fieldset>

              <!-- el equipo y la persona se eligen de la lista de Chatwoot (antes se escribía su número). -->
              <div class="ia-rejilla crm-form-rejilla">
                <div class="campo">
                  <label class="campo__etiqueta" for="ia-resp-equipo">Equipo en Chatwoot</label>
                  <div class="campo__caja">
                    <app-selector [valor]="e.datos.chatwootEquipoId" id="ia-resp-equipo" class="campo__input" [disabled]="!editor.puedeEditar()" (cambio)="elegir('chatwootEquipoId', $event)" data-elegir-equipo>
                      <app-opcion value="">Ninguno</app-opcion>
                      @for (o of opciones('equipos', e.datos.chatwootEquipoId); track o.id) {
                        <app-opcion [value]="o.id">{{ o.nombre }}</app-opcion>
                      }
                    </app-selector>
                  </div>
                  @if (editor.errorDe('chatwootEquipoId'); as m) { <p class="campo__error" role="alert">{{ m }}</p> }
                </div>
                <div class="campo">
                  <label class="campo__etiqueta" for="ia-resp-usuario">Persona en Chatwoot</label>
                  <div class="campo__caja">
                    <app-selector [valor]="e.datos.chatwootUsuarioId" id="ia-resp-usuario" class="campo__input" [disabled]="!editor.puedeEditar()" (cambio)="elegir('chatwootUsuarioId', $event)" data-elegir-persona>
                      <app-opcion value="">Ninguna</app-opcion>
                      @for (o of opciones('personas', e.datos.chatwootUsuarioId); track o.id) {
                        <app-opcion [value]="o.id">{{ o.nombre }}</app-opcion>
                      }
                    </app-selector>
                  </div>
                  @if (editor.errorDe('chatwootUsuarioId'); as m) { <p class="campo__error" role="alert">{{ m }}</p> }
                </div>
              </div>
              @if (destinos()?.conectado === false) {
                <p class="campo__error" role="alert" data-sin-chatwoot>No pudimos cargar los equipos y las personas de Chatwoot. Revisa la conexión en «Conexiones».</p>
              } @else {
                <p class="campo__pista">Vacío: la IA solo deja la nota en la conversación.</p>
              }

              <app-pie-edicion-ia
                [sucio]="editor.sucio()"
                [guardando]="editor.guardando()"
                [puedeEditar]="editor.puedeEditar()"
                [conflicto]="editor.conflicto()"
                [errores]="editor.mensajesError()"
                [textoSecundario]="e.nuevo ? '' : editor.elegido()?.origen === 'negocio' ? 'Eliminar' : editor.elegido()?.origen === 'editado' ? 'Volver al valor por defecto' : ''"
                (secundario)="editor.borrar(e.clave)"
                (guardar)="editor.guardar()"
                (deshacer)="editor.deshacer()"
              />
            </section>
          }
          </ng-template>
        </app-maestro-detalle-ia>
      </div>
    }
  `,
})
export class ResponsablesIaComponent {
  readonly editor = new EditorLista('responsable', VACIO, { nombre: 'Nombre', tipo: 'Es', chatwootEquipoId: 'Equipo en Chatwoot', chatwootUsuarioId: 'Persona en Chatwoot', horario: 'Horario', notaHorario: 'Nota del horario', clave: 'Clave' }, 'Responsables');
  readonly limites = LIMITES_IA;
  readonly destino = resumenDestino;

  readonly porDefecto = computed<ResponsableEfectivoIa | null>(() => this.editor.elegido()?.porDefecto ?? null);
  readonly lleno = computed(() => this.editor.items().length >= LIMITES_IA.responsables.max);

  nombre(valor: string): void {
    this.editor.editar({ nombre: valor });
    if (this.editor.edicion()?.nuevo) this.editor.fijarClave(claveDesde(valor));
  }

  /** los equipos y las personas de Chatwoot (el backend los lee de Chatwoot). */
  readonly destinos = signal<DestinosChatwootIa | null>(null);

  constructor() {
    inject(IaApi).destinosChatwoot().subscribe({
      next: d => this.destinos.set(d),
      error: () => this.destinos.set({ conectado: false, equipos: [], personas: [] }),
    });
  }

  /** Las opciones de la lista; uno guardado que ya no está en Chatwoot sale aparte, para no perderlo en silencio. */
  opciones(lista: 'equipos' | 'personas', actual: number | null): { id: number; nombre: string }[] {
    const opciones = this.destinos()?.[lista] ?? [];
    if (actual === null || opciones.some(o => o.id === actual)) return opciones;
    return [...opciones, { id: actual, nombre: `Ya no existe en Chatwoot (n.º ${actual})` }];
  }

  elegir(campo: 'chatwootEquipoId' | 'chatwootUsuarioId', valor: string): void {
    this.editor.editar({ [campo]: valor === '' ? null : Number(valor) });
  }
}
