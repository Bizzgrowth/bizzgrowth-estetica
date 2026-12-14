import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ESTADOS_CONOCIMIENTO_IA, type EstadoConocimientoIa, type TemaConocimientoIa } from '@bizzgrowth-crm/contratos';
import { CabeceraPaginaComponent } from '../../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { fechaNegocio } from '../../../../core/shared/utilidades/formato';
import { ModoIaComponent, PieEdicionIaComponent, SoloLecturaIaComponent } from '../comun/avisos-ia.component';
import { CampoTextoIaComponent } from '../comun/campo-texto-ia.component';
import { MaestroDetalleIaComponent } from '../comun/maestro-detalle-ia.component';
import { normalizar } from '../comun/editores';
import { IaApi } from '../ia-api';
import { IaEstado } from '../ia-estado.service';
import { claveDesde } from '../vistas-ia';
import { SELECTOR_CRM } from '../../../../core/shared/components/selector';
import {
  categoriaDesdeNombre,
  fuenteEnFormulario,
  limpiarTextoConocimiento,
  nombreCategoriaConocimiento,
} from '../comun/textos-conocimiento';
import { agruparConocimiento, type FilaConocimiento, type GrupoConocimiento } from './conocimiento-grupos';

export const NOMBRE_ESTADO_CONOCIMIENTO: Record<EstadoConocimientoIa, string> = {
  vigente: 'Vigente',
  por_confirmar: 'Por confirmar',
  retirado: 'Retirado',
};

const QUE_HACE: Record<EstadoConocimientoIa, string> = {
  vigente: 'La IA lo puede afirmar.',
  por_confirmar: 'La IA lo conoce, pero no lo afirma.',
  retirado: 'La IA no lo usa.',
};

interface FormularioTema {
  id: string | null;
  version: number;
  categoria: string;
  tema: string;
  valor: string;
  fuente: string;
  estado: EstadoConocimientoIa;
}

const LIMITES = { tema: { min: 2, max: 200 }, valor: { min: 2, max: 4000 }, fuente: 300 } as const;

/**
 * Conocimiento del negocio: la tabla de siempre
 * (`negocio_temas_agente`), filtrable por estado y por tema. Cada dato se
 * edita con su fuente. No pasa por el borrador: cambiar el estado o el texto
 * aplica al instante y el agente lo usa desde la siguiente consulta.
 */
@Component({
  selector: 'app-conocimiento-ia',
  standalone: true,
  imports: [SELECTOR_CRM, MaestroDetalleIaComponent, CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, IconoComponent, CampoTextoIaComponent, ModoIaComponent, PieEdicionIaComponent, SoloLecturaIaComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './seccion-ia.scss',
  templateUrl: './conocimiento.component.html',
})
export class ConocimientoIaComponent {
  private api = inject(IaApi);
  private estadoIa = inject(IaEstado);
  private notificador = inject(NotificadorService);

  readonly estados = ESTADOS_CONOCIMIENTO_IA;
  readonly nombreEstado = NOMBRE_ESTADO_CONOCIMIENTO;
  readonly queHace = QUE_HACE;
  readonly limites = LIMITES;
  readonly fecha = fechaNegocio;

  readonly filtroEstado = signal<EstadoConocimientoIa | ''>('');
  readonly filtroCategoria = signal('');
  readonly busqueda = signal('');

  readonly items = signal<TemaConocimientoIa[]>([]);
  readonly conteo = signal<Record<EstadoConocimientoIa, number>>({ vigente: 0, por_confirmar: 0, retirado: 0 });
  readonly categorias = signal<string[]>([]);
  readonly cargando = signal(true);
  readonly errorCarga = signal<string | null>(null);

  readonly formulario = signal<FormularioTema | null>(null);
  private readonly base = signal('');
  readonly guardando = signal(false);
  readonly conflicto = signal<string | null>(null);
  readonly errores = signal<string[]>([]);

  readonly nombreCategoria = nombreCategoriaConocimiento;
  /** El título de un dato, sin las marcas de los documentos de trabajo. */
  titulo(tema: string): string {
    return limpiarTextoConocimiento(tema) || tema;
  }
  /** Filas con el texto entero abierto («Ver más»). */
  readonly abiertos = signal<ReadonlySet<string>>(new Set());

  /** Filas con los datos repetidos a la vista (los de «Aparece N veces»). */
  readonly desplegados = signal<ReadonlySet<string>>(new Set());

  /**
   * Los datos agrupados por tipo, en el orden en que llegan; el texto, sin las marcas de los documentos de trabajo; los
   * de igual texto, juntos; la fuente y el estado de la mayoría, una vez en el título del grupo.
   */
  readonly grupos = computed<GrupoConocimiento[]>(() => agruparConocimiento(this.items()));

  /** «Vigentes: 40», «Por confirmar: 3». */
  readonly plural: Record<EstadoConocimientoIa, string> = { vigente: 'Vigentes', por_confirmar: 'Por confirmar', retirado: 'Retirados' };

  /** La fila contiene el dato que se está editando. */
  filaActiva(fila: FilaConocimiento): boolean {
    const id = this.formulario()?.id;
    return !!id && fila.entradas.some(e => e.tema.id === id);
  }

  readonly puedeEditar = computed(() => this.estadoIa.permisos().gestionar);
  readonly total = computed(() => this.conteo().vigente + this.conteo().por_confirmar + this.conteo().retirado);
  readonly sucio = computed(() => {
    const f = this.formulario();
    return f !== null && JSON.stringify(normalizar(f)) !== this.base();
  });

  constructor() {
    this.cargar();
  }

  cargar(): void {
    this.api.conocimiento({ estado: this.filtroEstado(), categoria: this.filtroCategoria(), q: this.busqueda() }).subscribe({
      next: r => {
        this.items.set(r.items);
        this.conteo.set(r.conteo);
        // Los temas para el filtro salen de lo visto; sin filtro de tema, de la lista entera.
        if (!this.filtroCategoria()) this.categorias.set([...new Set([...this.categorias(), ...r.items.map(i => i.categoria)])].sort());
        this.cargando.set(false);
        this.errorCarga.set(null);
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.errorCarga.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar el conocimiento.');
      },
    });
  }

  filtrarEstado(estado: EstadoConocimientoIa | ''): void {
    this.filtroEstado.set(estado);
    this.cargar();
  }

  filtrarCategoria(elegido: string): void {
    this.filtroCategoria.set(elegido);
    this.cargar();
  }

  buscar(evento: Event): void {
    this.busqueda.set((evento.target as HTMLInputElement).value);
    this.cargar();
  }

  alternar(id: string): void {
    this.abiertos.update(actual => conmutar(actual, id));
  }

  desplegar(clave: string): void {
    this.desplegados.update(actual => conmutar(actual, clave));
  }

  /** «Tema de la lista» se escribe con el nombre («Criterio del negocio»); se guarda el tipo que le corresponde. */
  campoCategoria(nombre: string): void {
    this.campo({ categoria: categoriaDesdeNombre(nombre, this.categorias()) });
  }

  editar(tema: TemaConocimientoIa): void {
    const f: FormularioTema = { id: tema.id, version: tema.version, categoria: tema.categoria, tema: tema.tema, valor: tema.valor, fuente: fuenteEnFormulario(tema.fuente), estado: tema.estado };
    this.formulario.set(f);
    this.base.set(JSON.stringify(normalizar(f)));
    this.errores.set([]);
    this.conflicto.set(null);
  }

  nuevo(): void {
    const f: FormularioTema = { id: null, version: 0, categoria: this.filtroCategoria() || this.categorias()[0] || 'datos_negocio', tema: '', valor: '', fuente: '', estado: 'por_confirmar' };
    this.formulario.set(f);
    this.base.set(JSON.stringify(normalizar(f)));
    this.errores.set([]);
    this.conflicto.set(null);
  }

  cerrar(): void {
    this.formulario.set(null);
  }

  campo(parte: Partial<FormularioTema>): void {
    this.formulario.update(f => (f ? { ...f, ...parte } : f));
    this.errores.set([]);
  }

  deshacer(): void {
    const f = this.formulario();
    if (!f) return;
    const original = this.items().find(i => i.id === f.id);
    if (original) this.editar(original);
    else this.nuevo();
  }

  /** Cambia solo el estado desde la lista: aplica al instante. */
  cambiarEstado(tema: TemaConocimientoIa, estado: EstadoConocimientoIa): void {
    if (!this.puedeEditar() || tema.estado === estado) return;
    this.api.editarTema(tema.id, { estado, version: tema.version }).subscribe({
      next: actualizado => {
        this.reemplazar(actualizado);
        this.notificador.exito(`«${tema.tema}» quedó ${NOMBRE_ESTADO_CONOCIMIENTO[estado].toLowerCase()}. ${QUE_HACE[estado]}`);
        this.cargar();
      },
      error: (e: unknown) => {
        if (esErrorApi(e) && e.estado === 409) {
          this.notificador.aviso('Otra persona cambió ese dato. Recargamos la lista: inténtalo de nuevo.');
          this.cargar();
        } else this.notificador.error(e, 'No pudimos cambiar el estado. Vuelve a intentarlo en un momento.');
      },
    });
  }

  guardar(): void {
    const f = this.formulario();
    if (!f || this.guardando() || !this.puedeEditar()) return;
    const errores: string[] = [];
    const tema = f.tema.trim();
    const valor = f.valor.trim();
    if (tema.length < LIMITES.tema.min || tema.length > LIMITES.tema.max) errores.push(`Título: entre ${LIMITES.tema.min} y ${LIMITES.tema.max} caracteres.`);
    if (valor.length < LIMITES.valor.min || valor.length > LIMITES.valor.max) errores.push(`Dato: entre ${LIMITES.valor.min} y ${LIMITES.valor.max} caracteres.`);
    if (f.fuente.trim().length > LIMITES.fuente) errores.push(`Fuente: hasta ${LIMITES.fuente} caracteres.`);
    if (!f.categoria.trim()) errores.push('Tema de la lista: elige o escribe uno.');
    if (errores.length) {
      this.errores.set(errores);
      return;
    }
    // La fuente de la carga inicial se muestra en palabras; si no se tocó, se guarda la de siempre.
    const original = f.id ? this.itemDe(f.id) : null;
    const fuente = original && f.fuente.trim() === fuenteEnFormulario(original.fuente) ? original.fuente : f.fuente.trim() || null;
    const cuerpo = { categoria: f.categoria.trim(), tema, valor, fuente, estado: f.estado };
    this.guardando.set(true);
    const peticion = f.id
      ? this.api.editarTema(f.id, { ...cuerpo, version: f.version })
      : this.api.crearTema({ ...cuerpo, clave: claveDesde(`${cuerpo.categoria}-${tema}`) });
    peticion.subscribe({
      next: guardado => {
        this.guardando.set(false);
        this.conflicto.set(null);
        this.editar(guardado);
        this.notificador.exito('Guardado. La IA lo usa desde su siguiente respuesta.');
        this.cargar();
      },
      error: (e: unknown) => {
        this.guardando.set(false);
        if (esErrorApi(e) && e.estado === 409) {
          this.conflicto.set('Otra persona cambió este dato mientras lo editabas. Recargamos su versión y conservamos lo que escribiste: revísalo y vuelve a guardar.');
          this.api.conocimiento({}).subscribe(r => {
            const actual = r.items.find(i => i.id === f.id);
            if (actual) {
              this.formulario.update(x => (x ? { ...x, version: actual.version } : x));
              this.base.set(JSON.stringify(normalizar({ ...f, version: actual.version, categoria: actual.categoria, tema: actual.tema, valor: actual.valor, fuente: fuenteEnFormulario(actual.fuente), estado: actual.estado })));
            }
          });
        } else if (esErrorApi(e) && e.detalles.length) {
          this.errores.set(e.detalles.map(d => `${d.campo}: ${d.mensaje}`));
        } else {
          this.notificador.error(e, 'No pudimos guardar el dato. Vuelve a intentarlo en un momento.');
        }
      },
    });
  }

  itemDe(id: string): TemaConocimientoIa | null {
    return this.items().find(i => i.id === id) ?? null;
  }

  private reemplazar(tema: TemaConocimientoIa): void {
    this.items.update(lista => lista.map(i => (i.id === tema.id ? tema : i)));
    const f = this.formulario();
    if (f?.id === tema.id && !this.sucio()) this.editar(tema);
  }
}

function conmutar(actual: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const siguiente = new Set(actual);
  if (!siguiente.delete(id)) siguiente.add(id);
  return siguiente;
}
