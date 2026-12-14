import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { categoriaVisible, claveTexto, type ServicioVista } from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { ConfirmarDialogComponent, confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ServiciosService } from '../../../core/shared/services/servicios.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { horaNegocio, pesos } from '../../../core/shared/utilidades/formato';
import { FormularioServicioComponent, type DatosServicio, type PestanaServicio } from './formulario-servicio.component';
import { ImportarPreciosComponent } from './precios/importar-precios.component';
import { PedirTextoDialogComponent } from '../../../core/shared/components/pedir-texto-dialog/pedir-texto-dialog.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/** Estado del servicio en el catálogo, para los botones de alternar. */
export type FiltroEstadoServicio = 'todos' | 'activos' | 'inactivos';

/** Si pide asesoría previa; vacío es «cualquiera». */
export type FiltroAsesoria = '' | 'si' | 'no';

/**
 * Un solo módulo, «Servicios» ( * «no tiene sentido verlos en uno y crearlos en uno, y verlos en otro sin poder
 * modificar o crear o borrar»). Antes eran dos: «Servicios» (consulta) y
 * «Catálogo y precios» (editar, con precios). `/panel/catalogo-precios` y
 * `/panel/precios` redirigen aquí.
 *
 * - Con `servicio:leer` (el módulo): el catálogo y la ficha de cada uno
 *   (datos, lo que sabe el agente y quién lo atiende), de consulta y sin
 * precios (recepción no los ve).
 * - Con `servicio:administrar` (la acción reservada del módulo): además
 *   crear, editar y borrar, la columna de precio, «Importar precios» y la
 *   sección «Precios y condiciones» de la ficha (precio de referencia, si el
 *   agente puede decirlo y los precios por cantidad, rango o zona con su
 *   vigencia e historial). El botón de precios de la fila abre esa sección.
 *
 * Lo decide la sesión; el servidor exige el mismo permiso en cada ruta.
 *
 * La descripción pública no puede llevar precios embebidos: el backend lo
 * valida, porque ese texto es el que el agente usa para responder por chat
 * .
 *
 * La lista va por la caché común (`recurso()`): al volver se ve al instante y
 * se refresca sola cada 60 s. Crear, editar o eliminar invalida `servicios`.
 *
 * Rediseño (mismo patrón que Leads):
 * - filtros en el navegador, porque la lista llega entera y filtrar no debe
 *   volver a pedir nada. Las opciones salen de los propios servicios
 *   (categorías que existen, si hay de los dos valores de asesoría o de
 *   estado), no de una lista fija: un filtro que no puede separar nada no se
 *   enseña (REGLAS.md, «Nada que no se use»);
 * - la tabla pasa a tarjetas en anchos estrechos (container query en el SCSS),
 *   para que a 390 px no haya que desplazar de lado.
 *
 * sin código en la tabla, la búsqueda ni el formulario; lo genera
 * el backend y lo sigue usando la agenda de la IA.
 */
@Component({
  selector: 'app-servicios',
  standalone: true,
  imports: [SELECTOR_CRM,
    FormsModule,
    MatButtonModule,
    MatDialogModule,
    MatTooltipModule,
    TranslateModule,
    BadgeEstadoComponent,
    CabeceraPaginaComponent,
    EstadoVacioComponent,
    IconoComponent,
    CargandoMarcaComponent,
    AparecerDirective,
  ],
  templateUrl: './servicios.component.html',
  styleUrl: './servicios.component.scss',
})
export class ServiciosComponent {
  private traductor = inject(TranslateService);
  private servicios = inject(ServiciosService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private almacen = inject(AlmacenDatos);
  private sesion = inject(SesionService);

  /** Crear, editar y borrar (la acción reservada del módulo; un rol de solo lectura no escribe). */
  readonly puedeAdministrar = puedeEscribir(this.sesion, 'servicio:administrar');
  /** Los precios van con el mismo permiso: quien solo consulta no los ve. */
  readonly puedeVerPrecio = this.sesion.puede('servicio:administrar');

  readonly lista = this.puedeVerPrecio
    ? recurso('servicios:catalogo', () => this.servicios.catalogo())
    : recurso('servicios:lista', () => this.servicios.listar());
  readonly items = computed<ServicioVista[]>(() => this.lista.datos()?.items ?? []);

  // ── Filtros ───────────────────────────────────────────────────────────────

  readonly busqueda = signal('');
  readonly filtroCategoria = signal('');
  readonly filtroAsesoria = signal<FiltroAsesoria>('');
  readonly filtroEstado = signal<FiltroEstadoServicio>('todos');
  /** «Sin precio»: los que faltan por completar (precio 0). La asesoría no cuenta: su precio es el de la IA. */
  readonly soloSinPrecio = signal(false);

  /** Botones de estado: «Todos» y los dos estados que guarda el servicio (`activo`). */
  readonly estados: { valor: FiltroEstadoServicio; rotulo: string }[] = [
    { valor: 'todos', rotulo: 'Todos' },
    { valor: 'activos', rotulo: 'Activos' },
    { valor: 'inactivos', rotulo: 'Inactivos' },
  ];

  /** Categorías que existen en el catálogo, sin repetir (sin importar mayúsculas ni tildes) y en orden alfabético. */
  readonly categorias = computed(() => {
    const porClave = new Map<string, string>();
    for (const p of this.items()) {
      const visible = categoriaVisible(p.categoria);
      if (visible && !porClave.has(claveTexto(visible))) porClave.set(claveTexto(visible), visible);
    }
    return [...porClave.values()].sort((a, b) => a.localeCompare(b, 'es'));
  });

  /** Cuántos servicios no tienen precio todavía (solo quien ve precios). */
  readonly sinPrecio = computed(() => (this.puedeVerPrecio ? this.items().filter(p => sinPrecioCargado(p)).length : 0));

  /**
   * El filtro de asesoría solo separa algo si hay servicios de los dos
   * tipos. Si alguien lo dejó puesto y la lista cambió, se sigue viendo para
   * poder quitarlo.
   */
  readonly hayDosAsesorias = computed(() => {
    const valores = new Set(this.items().map(p => p.requiereAsesoria));
    return valores.size > 1;
  });

  /** Igual con el estado: sin inactivos, «Activos» e «Inactivos» no separan nada. */
  readonly hayDosEstados = computed(() => {
    const valores = new Set(this.items().map(p => p.activo));
    return valores.size > 1;
  });

  /** Lo que pasa la búsqueda, la categoría y la asesoría (sin el estado, que lleva contadores). */
  private readonly filtrados = computed(() => {
    const aguja = plano(this.busqueda());
    const categoria = this.filtroCategoria();
    const asesoria = this.filtroAsesoria();
    return this.items().filter(p => {
      if (aguja && !coincideBusquedaServicio(p, aguja)) return false;
      if (categoria && claveTexto(p.categoria) !== claveTexto(categoria)) return false;
      if (this.soloSinPrecio() && !sinPrecioCargado(p)) return false;
      if (asesoria === 'si' && !p.requiereAsesoria) return false;
      if (asesoria === 'no' && p.requiereAsesoria) return false;
      return true;
    });
  });

  /** Cuántos hay en cada estado con los demás filtros puestos. */
  readonly conteos = computed(() => {
    const todos = this.filtrados();
    const activos = todos.filter(p => p.activo).length;
    return { todos: todos.length, activos, inactivos: todos.length - activos } satisfies Record<
      FiltroEstadoServicio,
      number
    >;
  });

  /** Lo que se ve, en el orden en que lo manda la API. */
  readonly visibles = computed(() => {
    const estado = this.filtroEstado();
    const todos = this.filtrados();
    if (estado === 'activos') return todos.filter(p => p.activo);
    if (estado === 'inactivos') return todos.filter(p => !p.activo);
    return todos;
  });

  readonly hayFiltros = computed(() =>
    Boolean(this.busqueda() || this.filtroCategoria() || this.filtroAsesoria() || this.filtroEstado() !== 'todos' || this.soloSinPrecio()),
  );

  /** «Quitar filtros»: deja la lista completa, también el estado. */
  limpiarFiltros(): void {
    this.soloSinPrecio.set(false);
    this.busqueda.set('');
    this.filtroCategoria.set('');
    this.filtroAsesoria.set('');
    this.filtroEstado.set('todos');
  }

  /** Hora de la lista a la vista, para el aviso de refresco fallido. */
  horaLista(): string {
    const fecha = this.lista.actualizadoEn();
    return fecha ? horaNegocio(fecha.toISOString()) : '';
  }

  /** Tras crear, editar o eliminar. */
  private invalidar(): void {
    this.almacen.invalidar('servicios');
  }

  /** Con alguna acción en la fila (editar, eliminar o ver sus precios), hay columna de acciones. */
  get hayAcciones(): boolean {
    return this.puedeAdministrar || this.puedeVerPrecio;
  }

  /** La ficha abierta en «Precios y condiciones». */
  precios(servicio: ServicioVista, evento?: Event): void {
    evento?.stopPropagation();
    this.abrirFormulario(servicio, 'precios');
  }

  importarPrecios(): void {
    const referencia = this.dialogo.open(ImportarPreciosComponent, { width: '52rem', maxWidth: '96vw', autoFocus: 'first-tabbable' });
    referencia.afterClosed().subscribe(creadas => {
      if (typeof creadas === 'number' && creadas > 0) this.notificador.exito(`Se importaron ${creadas} precios.`);
    });
  }

  /** «$ 150.000», o «Sin precio» si aún no tiene (0 no es «gratis»: es que falta cargarlo). */
  precio(valor?: number): string {
    if (valor === undefined) return '—';
    return valor > 0 ? pesos(valor) : 'Sin precio';
  }

  sinPrecioCargado(servicio: ServicioVista): boolean {
    return sinPrecioCargado(servicio);
  }

  /**
   * Renombrar la categoría elegida en el filtro, o unirla con otra escribiendo su nombre (p. ej. «premium» en
   * «Servicios especiales»). Pasa a todos sus servicios.
   */
  renombrarCategoria(): void {
    const actual = this.filtroCategoria();
    if (!actual || !this.puedeAdministrar) return;
    const cuantos = this.items().filter(p => claveTexto(p.categoria) === claveTexto(actual)).length;
    this.dialogo
      .open(PedirTextoDialogComponent, {
        data: {
          titulo: `Renombrar «${actual}»`,
          mensaje: `Cambia el nombre en ${cuantos === 1 ? 'su servicio' : `sus ${cuantos} servicios`}. Si escribes el de otra categoría que ya existe, se unen en una sola.`,
          etiqueta: 'Nuevo nombre',
          valorInicial: actual,
          minimo: 2,
          maximo: 50,
          textoConfirmar: 'Renombrar',
        },
        width: '30rem',
        maxWidth: '94vw',
      })
      .afterClosed()
      .subscribe((nuevo: unknown) => {
        if (typeof nuevo !== 'string' || !nuevo.trim() || claveTexto(nuevo) === claveTexto(actual) && nuevo.trim() === actual) return;
        this.servicios.renombrarCategoria(actual, nuevo).subscribe({
          next: r => {
            this.notificador.exito(`Listo: ${r.cambiados === 1 ? 'un servicio quedó' : `${r.cambiados} servicios quedaron`} en «${r.categoria}».`);
            this.filtroCategoria.set(r.categoria);
            this.invalidar();
          },
          error: (error: unknown) => this.notificador.error(error),
        });
      });
  }

  crear(): void {
    this.abrirFormulario(null);
  }

  editar(servicio: ServicioVista, evento?: Event): void {
    // Las acciones de la fila no deben disparar además la acción
    // de la fila entera.
    evento?.stopPropagation();
    this.abrirFormulario(servicio);
  }

  private abrirFormulario(servicio: ServicioVista | null, pestana?: PestanaServicio): void {
    const referencia = this.dialogo.open(FormularioServicioComponent, {
      // `categorias` solo alimenta las sugerencias del campo Categoría: así se
      // escribe «Aplicaciones» igual que las demás y el filtro no se parte en dos.
      data: {
        servicio,
        editable: this.puedeAdministrar,
        verPrecios: this.puedeVerPrecio,
        categorias: this.categorias(),
        pestana,
      } satisfies DatosServicio,
      width: '52rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe(resultado => {
      if (resultado) this.invalidar();
    });
  }

  /**
   * Lo primero es desactivar (se revierte y no se pierde nada): deja de ofrecerse y la IA no lo menciona. Desactivar o
   * reactivar no es destructivo: botón normal, sin rojo.
   */
  alternarActivo(servicio: ServicioVista, evento?: Event): void {
    evento?.stopPropagation();
    const activar = !servicio.activo;
    confirmar(this.dialogo, {
      titulo: activar ? `Reactivar «${servicio.nombre}»` : `Desactivar «${servicio.nombre}»`,
      mensaje: activar
        ? 'Vuelve a ofrecerse y la IA puede hablar de él.'
        : 'Deja de ofrecerse y la IA no lo menciona. Se conservan sus precios, las órdenes y las citas que lo usan. Se reactiva cuando quieras.',
      textoConfirmar: activar ? 'Reactivar' : 'Desactivar',
    }).subscribe(si => {
      if (!si) return;
      this.servicios
        .actualizar(servicio.id, {
          nombre: servicio.nombre,
          categoria: servicio.categoria,
          descripcionPublica: servicio.descripcionPublica,
          precioReferenciaCop: servicio.precioReferenciaCop ?? 0,
          requiereAsesoria: servicio.requiereAsesoria,
          activo: activar,
        })
        .subscribe({
          next: () => {
            this.notificador.exito(activar ? `«${servicio.nombre}» activo otra vez.` : `«${servicio.nombre}» desactivado: ya no se ofrece.`);
            this.invalidar();
          },
          error: (error: unknown) => this.notificador.error(error),
        });
    });
  }

  /** Eliminar del todo: solo un servicio ya desactivado, y dice qué se pierde y qué se conserva. */
  eliminar(servicio: ServicioVista, evento?: Event): void {
    // Las acciones de la fila no deben disparar además la acción
    // de la fila entera.
    evento?.stopPropagation();
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: this.txt('SERVICIOS.ELIMINAR_TITULO'),
        mensaje:
          'Sale del catálogo para siempre y se borran sus precios. Si está en una orden o es el interés de un lead, no se puede borrar: déjalo desactivado. Las citas que ya tiene se conservan.',
        detalle: servicio.nombre,
        textoConfirmar: 'Eliminar del todo',
        textoCancelar: 'Volver',
        destructivo: true,
      },
      width: '28rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (!confirmado) return;
      this.servicios.eliminar(servicio.id).subscribe({
        next: () => {
          this.notificador.exito(this.txt('SERVICIOS.ELIMINADO'));
          this.invalidar();
        },
        error: (error: unknown) => this.notificador.error(error),
      });
    });
  }

  /** Texto traducido, para los mensajes que no salen de una plantilla. */
  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}

/** Sin precio cargado: 0 (la asesoría siempre trae el de la IA; si ese también es 0, falta allá). */
function sinPrecioCargado(servicio: ServicioVista): boolean {
  return servicio.precioReferenciaCop !== undefined && servicio.precioReferenciaCop <= 0;
}

/** Minúsculas y sin tildes, para buscar «consultoría» y encontrar «Consultoría» o «TOX». */
function plano(texto: string): string {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

/**
 * Busca en el nombre y la categoría. El código no entra desde
 * (ya no se ve en el panel). La descripción tampoco: casi todas nombran zonas o
 * efectos comunes y la búsqueda devolvería medio catálogo.
 * `aguja` ya llega en minúsculas y sin tildes (`plano`).
 */
export function coincideBusquedaServicio(
  servicio: Pick<ServicioVista, 'nombre' | 'categoria'>,
  aguja: string,
): boolean {
  return [servicio.nombre, servicio.categoria].some(texto => plano(texto).includes(aguja));
}
