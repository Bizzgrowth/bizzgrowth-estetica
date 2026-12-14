import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatSlideToggleModule, type MatSlideToggleChange } from '@angular/material/slide-toggle';
import { MatDialog } from '@angular/material/dialog';
import {
  AYUDA_MATERIAL,
  MIME_MATERIAL_AGENTE,
  NOMBRE_TIPO_MATERIAL,
  TAMANO_MAXIMO_MATERIAL,
  esEnlaceDelNegocio,
  type MaterialAgenteVista,
  type MimeMaterialAgente,
  type NuevoMaterialAgente,
} from '@bizzgrowth-crm/contratos';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../../core/shared/services/sesion.service';
import { ModoIaComponent, SoloLecturaIaComponent } from '../comun/avisos-ia.component';
import { IaApi } from '../ia-api';
import { IaEstado } from '../ia-estado.service';
import { PERMISO_IA } from '../vistas-ia';

/** Lo que se escribe en «Agregar material» antes de guardarlo. */
interface FormularioMaterial {
  tipo: 'enlace' | 'archivo';
  titulo: string;
  url: string;
  cuandoEnviar: string;
  archivo: { nombre: string; tipoMime: MimeMaterialAgente; base64: string } | null;
  errorArchivo: string | null;
}

const FORMULARIO_VACIO: FormularioMaterial = { tipo: 'enlace', titulo: '', url: '', cuandoEnviar: '', archivo: null, errorArchivo: null };

/**
 * «Material para enviar»: los documentos, enlaces e imágenes que la IA puede mandar en una conversación, como hacen las
 * asesoras. El negocio agrega material nuevo (un enlace de su web o redes, un PDF o una imagen), lo enciende o lo apaga,
 * corrige cuándo se manda y lo quita. Lo que se trajo de los mensajes de las asesoras entra por confirmar y apagado:
 * encenderlo lo confirma. Aplica al instante.
 */
@Component({
  selector: 'app-material-ia',
  standalone: true,
  imports: [MatSlideToggleModule, IconoComponent, AyudaComponent, CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, ModoIaComponent, SoloLecturaIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  template: `
    <app-cabecera-pagina titulo="Material para enviar" [descripcion]="ayuda.seccion" />
    @if (cargando()) {
      <app-cargando-marca texto="Cargando el material…" />
    } @else if (errorCarga(); as e) {
      <app-estado-vacio icono="error" variante="error" titulo="No pudimos cargar el material" [descripcion]="e" textoAccion="Reintentar" (accion)="cargar()" />
    } @else {
      <div class="ia-pagina" data-prueba="material">
        <app-modo-ia modo="consulta-inmediato" />
        @if (!puedeEditar()) {
          <app-solo-lectura-ia />
        }
        <section class="crm-tarjeta ia-tarjeta" aria-label="Material">
          <!-- La explicación de «por confirmar» va una sola vez aquí arriba (no en cada tarjeta). -->
          <div class="ia-material__cabeza">
            <div class="ia-material__fila-cabeza">
              @if (items().length > 0) {
                <p class="ia-material__resumen" data-resumen-material>{{ resumen() }}</p>
              }
              @if (puedeEditar() && !formulario()) {
                <button type="button" class="ia-boton ia-boton--primario" data-agregar-material (click)="abrirFormulario()">
                  <app-icono nombre="mas" [tamanoIcono]="16" /> Agregar material
                </button>
              }
            </div>
            @if (porConfirmar() > 0) {
              <p class="ia-suave" data-por-confirmar-ayuda>{{ ayuda.porConfirmar }}</p>
            }
          </div>

          @if (formulario(); as f) {
            <form class="ia-material__nuevo" data-formulario-material novalidate (submit)="$event.preventDefault(); guardarNuevo()">
              <h3 class="ia-subtitulo">Material nuevo</h3>
              <fieldset class="campo">
                <legend class="campo__etiqueta">Qué es</legend>
                <div class="ia-segmentos" role="radiogroup" aria-label="Qué es">
                  <label class="ia-segmento"><input type="radio" name="ia-mat-tipo" [checked]="f.tipo === 'enlace'" (change)="editarFormulario({ tipo: 'enlace' })" data-tipo-nuevo="enlace" /><span>Un enlace del negocio</span></label>
                  <label class="ia-segmento"><input type="radio" name="ia-mat-tipo" [checked]="f.tipo === 'archivo'" (change)="editarFormulario({ tipo: 'archivo' })" data-tipo-nuevo="archivo" /><span>Un PDF o una imagen</span></label>
                </div>
              </fieldset>
              <div class="campo">
                <label class="campo__etiqueta" for="ia-mat-titulo">Nombre</label>
                <div class="campo__caja">
                  <input id="ia-mat-titulo" class="campo__input" maxlength="160" placeholder="Por ejemplo: Cuidados después de la consultoría" [value]="f.titulo" (input)="editarFormulario({ titulo: $any($event.target).value })" data-titulo-nuevo />
                </div>
              </div>
              @if (f.tipo === 'enlace') {
                <div class="campo" [class.campo--error]="!!errorUrl()">
                  <label class="campo__etiqueta" for="ia-mat-url">Enlace</label>
                  <div class="campo__caja">
                    <input id="ia-mat-url" class="campo__input" type="url" inputmode="url" placeholder="https://negocioejemplo.com/…" [value]="f.url" (input)="editarFormulario({ url: $any($event.target).value })" data-url-nuevo />
                  </div>
                  @if (errorUrl(); as e) {
                    <p class="campo__error" role="alert">{{ e }}</p>
                  } @else {
                    <p class="campo__pista">Solo enlaces de la web o de las redes del negocio.</p>
                  }
                </div>
              } @else {
                <div class="campo" [class.campo--error]="!!f.errorArchivo">
                  <label class="campo__etiqueta" for="ia-mat-archivo">Archivo</label>
                  <input id="ia-mat-archivo" class="ia-material__archivo" type="file" accept="application/pdf,image/jpeg,image/png" (change)="elegirArchivo($event)" data-archivo-nuevo />
                  @if (f.errorArchivo; as e) {
                    <p class="campo__error" role="alert">{{ e }}</p>
                  } @else {
                    <p class="campo__pista">PDF, JPG o PNG de hasta 5 MB.</p>
                  }
                </div>
              }
              <div class="campo">
                <label class="campo__etiqueta" for="ia-mat-cuando">Cuándo lo manda la IA</label>
                <div class="campo__caja">
                  <textarea id="ia-mat-cuando" class="campo__input" rows="2" maxlength="500" placeholder="Por ejemplo: cuando pregunte qué cuidados tener después del plan anual" [value]="f.cuandoEnviar" (input)="editarFormulario({ cuandoEnviar: $any($event.target).value })" data-cuando-nuevo></textarea>
                </div>
              </div>
              @if (previaNuevo(); as previa) {
                <p class="ia-banda ia-banda--info" data-previa-material><app-icono nombre="informacion" [tamanoIcono]="16" /><span>{{ previa }}</span></p>
              }
              <div class="ia-acciones">
                <button type="button" class="ia-boton" (click)="cerrarFormulario()" [disabled]="guardandoNuevo()">Cancelar</button>
                <button type="submit" class="ia-boton ia-boton--primario" data-guardar-material [disabled]="!nuevoListo() || guardandoNuevo()">
                  {{ guardandoNuevo() ? 'Guardando…' : 'Agregar' }}
                </button>
              </div>
            </form>
          }
          <ol class="ia-lista">
            @for (m of items(); track m.id) {
              <li class="ia-fila" [class.ia-fila--apagada]="!m.activo" [attr.data-material]="m.clave">
                <div class="ia-fila__cuerpo">
                  <span class="ia-fila__titulo">
                    {{ m.titulo }}
                    <span class="ia-chip">{{ nombreTipo[m.tipo] }}</span>
                    @if (m.porConfirmar) {
                      <span class="ia-chip ia-chip--aviso" data-por-confirmar>Por confirmar</span>
                    }
                    @if (m.activo) {
                      <span class="ia-chip ia-chip--exito" data-encendido>La IA lo puede mandar</span>
                    }
                  </span>
                  <!-- Cada dato es una pieza entera que baja de línea completa; el botón, con el estilo de los del panel. -->
                  <div class="ia-material__datos">
                    @if (m.servicio) {
                      <span class="ia-chip ia-chip--acento">{{ m.servicio }}</span>
                    }
                    @if (m.conversaciones > 0) {
                      <span class="ia-material__veces">Lo mandaron en {{ m.conversaciones }} {{ m.conversaciones === 1 ? 'conversación' : 'conversaciones' }}</span>
                    }
                    @if (m.url) {
                      <a class="ia-boton ia-boton--chico" [href]="m.url" target="_blank" rel="noopener noreferrer" data-ver-enlace>Abrir el enlace</a>
                    } @else {
                      <button type="button" class="ia-boton ia-boton--chico" data-ver-archivo (click)="abrir(m)">Ver el archivo</button>
                    }
                    @if (puedeEditar()) {
                      <button type="button" class="ia-boton ia-boton--chico ia-boton--peligro" data-quitar-material [disabled]="cambiando() === m.id" (click)="quitar(m)">Quitar</button>
                    }
                  </div>
                  <div class="campo">
                    <div class="flex flex-center">
                      <label class="campo__etiqueta" [attr.for]="'ia-mat-' + m.id">Cuándo lo manda la IA</label>
                      <app-ayuda tema="cuándo lo manda la IA" [texto]="ayuda.cuandoEnviar" />
                    </div>
                    <div class="campo__caja">
                      <textarea
                        class="campo__input"
                        rows="2"
                        maxlength="500"
                        [id]="'ia-mat-' + m.id"
                        [value]="m.cuandoEnviar"
                        [disabled]="!puedeEditar()"
                        (change)="cuando(m, $any($event.target).value)"
                        data-cuando-enviar
                      ></textarea>
                    </div>
                  </div>
                  <!-- Encenderlo lo confirma (lo revisó quien lo enciende): un interruptor, como en el resto del panel. -->
                  <div class="ia-interruptores">
                    <div class="ia-interruptores__fila">
                      <span class="ia-interruptores__texto">
                        <span class="ia-interruptores__etiqueta" [id]="'ia-mat-activo-' + m.id">La IA lo puede mandar</span>
                        <app-ayuda tema="encender el material" [texto]="ayuda.activo" />
                      </span>
                      <mat-slide-toggle
                        [checked]="m.activo"
                        [disabled]="!puedeEditar() || cambiando() === m.id"
                        [aria-labelledby]="'ia-mat-activo-' + m.id"
                        (change)="interruptor(m, $event)"
                        data-interruptor
                      />
                    </div>
                  </div>
                </div>
              </li>
            } @empty {
              <li><p class="ia-suave" data-sin-material>{{ textoVacio() }}</p></li>
            }
          </ol>
        </section>
      </div>
    }
  `,
})
export class MaterialIaComponent {
  private api = inject(IaApi);
  private estadoIa = inject(IaEstado);
  private sesion = inject(SesionService);
  private notificador = inject(NotificadorService);

  readonly ayuda = AYUDA_MATERIAL;
  readonly nombreTipo = NOMBRE_TIPO_MATERIAL;
  readonly items = signal<MaterialAgenteVista[]>([]);
  readonly cargando = signal(true);
  readonly errorCarga = signal<string | null>(null);
  readonly cambiando = signal<string | null>(null);

  readonly puedeEditar = computed(() => this.estadoIa.permisos().gestionar && puedeEscribir(this.sesion, PERMISO_IA));
  readonly porConfirmar = computed(() => this.items().filter(m => m.porConfirmar).length);
  readonly encendidos = computed(() => this.items().filter(m => m.activo).length);
  readonly resumen = computed(() => {
    const encendidos = `${this.encendidos()} encendido${this.encendidos() === 1 ? '' : 's'} de ${this.items().length}`;
    return this.porConfirmar() > 0 ? `${this.porConfirmar()} por confirmar · ${encendidos}` : encendidos;
  });
  readonly textoVacio = computed(() =>
    this.puedeEditar() ? 'Todavía no hay material. Agrega un enlace, un PDF o una imagen para que la IA lo mande cuando venga al caso.' : 'Todavía no hay material.',
  );

  constructor() {
    this.cargar();
  }

  cargar(): void {
    this.api.material().subscribe({
      next: r => {
        this.items.set(r.items);
        this.cargando.set(false);
        this.errorCarga.set(null);
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.errorCarga.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar el material.');
      },
    });
  }

  /** Encender lo confirma (lo revisó quien lo enciende); apagar no lo vuelve «por confirmar». */
  interruptor(m: MaterialAgenteVista, evento?: MatSlideToggleChange): void {
    // El interruptor muestra lo guardado hasta que el servidor responde (si falla, no queda encendido de mentira).
    if (evento) evento.source.checked = m.activo;
    if (!this.puedeEditar() || this.cambiando()) return;
    this.cambiando.set(m.id);
    this.api.cambiarMaterial(m.id, { activo: !m.activo }).subscribe({
      next: nuevo => {
        this.cambiando.set(null);
        this.reemplazar(nuevo);
        this.notificador.exito(nuevo.activo ? 'Encendido: la IA lo puede mandar desde el siguiente mensaje.' : 'Apagado: la IA ya no lo manda.');
      },
      error: (e: unknown) => {
        this.cambiando.set(null);
        this.notificador.error(e, 'No pudimos cambiarlo. Vuelve a intentarlo en un momento.');
      },
    });
  }

  cuando(m: MaterialAgenteVista, valor: string): void {
    const limpio = valor.trim();
    if (!this.puedeEditar() || limpio === m.cuandoEnviar) return;
    this.api.cambiarMaterial(m.id, { cuandoEnviar: limpio }).subscribe({
      next: nuevo => {
        this.reemplazar(nuevo);
        this.notificador.exito('Guardado.');
      },
      error: (e: unknown) => this.notificador.error(e, 'No pudimos guardarlo. Vuelve a intentarlo en un momento.'),
    });
  }

  /** Abre el archivo (PDF o imagen) en otra pestaña para revisarlo. */
  abrir(m: MaterialAgenteVista): void {
    this.api.archivoMaterial(m.id).subscribe({
      next: a => {
        const bytes = Uint8Array.from(atob(a.base64), c => c.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: a.tipoMime }));
        window.open(url, '_blank', 'noopener');
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      },
      error: (e: unknown) => this.notificador.error(e, 'No pudimos abrir el archivo. Vuelve a intentarlo en un momento.'),
    });
  }

  //****  Agregar y quitar  ****//

  private dialogo = inject(MatDialog);
  readonly formulario = signal<FormularioMaterial | null>(null);
  readonly guardandoNuevo = signal(false);

  readonly errorUrl = computed(() => {
    const f = this.formulario();
    if (!f || f.tipo !== 'enlace' || !f.url.trim()) return null;
    return esEnlaceDelNegocio(f.url.trim()) ? null : 'Ese enlace no es de la web ni de las redes del negocio. Empieza por https://negocioejemplo.com';
  });

  readonly nuevoListo = computed(() => {
    const f = this.formulario();
    if (!f || f.titulo.trim().length < 2 || f.cuandoEnviar.trim().length < 2) return false;
    return f.tipo === 'enlace' ? !!f.url.trim() && !this.errorUrl() : !!f.archivo;
  });

  /** «Cuando…, entonces…»: lo que hará la IA con lo escrito. */
  readonly previaNuevo = computed(() => {
    const f = this.formulario();
    if (!f || f.titulo.trim().length < 2 || f.cuandoEnviar.trim().length < 2) return null;
    const cuando = f.cuandoEnviar.trim().replace(/^cuando\s+/i, '');
    return `Cuando ${cuando}, la IA manda «${f.titulo.trim()}» una sola vez en esa conversación, desde que lo agregues.`;
  });

  abrirFormulario(): void {
    this.formulario.set({ ...FORMULARIO_VACIO });
  }

  cerrarFormulario(): void {
    this.formulario.set(null);
  }

  editarFormulario(parte: Partial<FormularioMaterial>): void {
    this.formulario.update(f => (f ? { ...f, ...parte } : f));
  }

  elegirArchivo(evento: Event): void {
    const archivo = (evento.target as HTMLInputElement).files?.[0];
    if (!archivo) return;
    if (!(MIME_MATERIAL_AGENTE as readonly string[]).includes(archivo.type)) {
      this.editarFormulario({ archivo: null, errorArchivo: 'Solo PDF, JPG o PNG.' });
      return;
    }
    if (archivo.size === 0 || archivo.size > TAMANO_MAXIMO_MATERIAL) {
      this.editarFormulario({ archivo: null, errorArchivo: 'El archivo tiene que pesar menos de 5 MB.' });
      return;
    }
    const lector = new FileReader();
    lector.onload = () => {
      const r = lector.result;
      if (typeof r !== 'string') {
        this.editarFormulario({ archivo: null, errorArchivo: 'No pudimos leer el archivo. Vuelve a elegirlo.' });
        return;
      }
      const titulo = this.formulario()?.titulo.trim() ? {} : { titulo: archivo.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 160) };
      this.editarFormulario({ ...titulo, archivo: { nombre: archivo.name.slice(0, 200), tipoMime: archivo.type as MimeMaterialAgente, base64: r.slice(r.indexOf(',') + 1) }, errorArchivo: null });
    };
    lector.onerror = () => this.editarFormulario({ archivo: null, errorArchivo: 'No pudimos leer el archivo. Vuelve a elegirlo.' });
    lector.readAsDataURL(archivo);
  }

  guardarNuevo(): void {
    const f = this.formulario();
    if (!f || !this.nuevoListo() || this.guardandoNuevo()) return;
    const archivo = f.archivo;
    const nuevo: NuevoMaterialAgente =
      f.tipo === 'enlace' || !archivo
        ? { tipo: 'enlace', titulo: f.titulo.trim(), cuandoEnviar: f.cuandoEnviar.trim(), url: f.url.trim() }
        : {
            tipo: archivo.tipoMime === 'application/pdf' ? 'pdf' : 'imagen',
            titulo: f.titulo.trim(),
            cuandoEnviar: f.cuandoEnviar.trim(),
            nombreArchivo: archivo.nombre,
            tipoMime: archivo.tipoMime,
            base64: archivo.base64,
          };
    this.guardandoNuevo.set(true);
    this.api.crearMaterial(nuevo).subscribe({
      next: m => {
        this.guardandoNuevo.set(false);
        this.formulario.set(null);
        this.items.update(lista => [m, ...lista]);
        this.notificador.exito('Material agregado: la IA lo puede mandar desde el siguiente mensaje.');
      },
      error: (e: unknown) => {
        this.guardandoNuevo.set(false);
        this.notificador.error(e, 'No pudimos agregarlo. Vuelve a intentarlo en un momento.');
      },
    });
  }

  /** Quitar pide confirmación: dice qué deja de pasar y qué no cambia. */
  quitar(m: MaterialAgenteVista): void {
    if (!this.puedeEditar() || this.cambiando()) return;
    const datos: DatosConfirmar = {
      titulo: 'Quitar material',
      mensaje: 'La IA deja de mandarlo desde su siguiente mensaje y sale de esta lista. Lo que ya se mandó en conversaciones anteriores no cambia.',
      detalle: m.titulo,
      textoConfirmar: 'Quitar',
      destructivo: true,
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe(ok => {
        if (!ok) return;
        this.cambiando.set(m.id);
        this.api.borrarMaterial(m.id).subscribe({
          next: () => {
            this.cambiando.set(null);
            this.items.update(lista => lista.filter(x => x.id !== m.id));
            this.notificador.exito('Material quitado.');
          },
          error: (e: unknown) => {
            this.cambiando.set(null);
            this.notificador.error(e, 'No pudimos quitarlo. Vuelve a intentarlo en un momento.');
          },
        });
      });
  }

  private reemplazar(nuevo: MaterialAgenteVista): void {
    this.items.update(lista => lista.map(x => (x.id === nuevo.id ? nuevo : x)));
  }
}
