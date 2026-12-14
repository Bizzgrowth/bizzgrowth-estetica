import { DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import {
  validarElementoIa,
  validarSeccionIa,
  type ClaveSeccionIa,
  type DatosElementoIa,
  type DetalleCampo,
  type ElementoEfectivoIa,
  type SeccionesIa,
  type TipoElementoIa,
  type VistaListaIa,
  type VistaSeccionIa,
} from '@bizzgrowth-crm/contratos';
import { confirmar } from '../../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { esErrorApi } from '../../../../core/shared/services/api.service';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { IaApi } from '../ia-api';
import { IaEstado } from '../ia-estado.service';

export const AVISO_CONFLICTO =
  'Otra persona guardó cambios en el borrador mientras editabas. Cargamos su versión y conservamos lo que escribiste: revísalo y vuelve a guardar.';

/** Recorta los textos y deja `null` los vacíos, en todo el objeto: así «hay cambios» compara contenido. */
export function normalizar<T>(valor: T): T {
  if (typeof valor === 'string') {
    const t = valor.trim();
    return (t === '' ? null : t) as T;
  }
  if (Array.isArray(valor)) return (valor as unknown[]).map(v => normalizar(v)) as T;
  if (valor && typeof valor === 'object') {
    const salida: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(valor)) salida[k] = normalizar(v);
    return salida as T;
  }
  return valor;
}

const huella = (valor: unknown): string => JSON.stringify(normalizar(valor));

/** Mensajes de un 400 del servidor, o del validador del contrato, listos para enseñar. */
function mensajes(detalles: DetalleCampo[], nombres: Record<string, string>): string[] {
  return detalles.map(d => `${nombres[d.campo.split(/[.[]/)[0]] ?? d.campo}: ${d.mensaje}`);
}

/**
 * Edición de una sección del documento corto con borrador: lee, deja
 * editar en local, valida con `validarSeccionIa` del contrato antes de mandar
 * y guarda con la revisión vigente. Con 409, avisa, recarga lo del servidor y
 * conserva lo escrito. Se crea dentro del componente
 * (contexto de inyección).
 */
export class EditorSeccion<K extends ClaveSeccionIa> {
  private api = inject(IaApi);
  private estado = inject(IaEstado);
  private notificador = inject(NotificadorService);

  readonly vista = signal<VistaSeccionIa<K> | null>(null);
  // Se rellenan en el constructor con `vacio()`, que llega como parámetro.
  readonly valor = signal<NonNullable<SeccionesIa[K]>>({} as NonNullable<SeccionesIa[K]>);
  private readonly base = signal('');
  readonly cargando = signal(true);
  readonly errorCarga = signal<string | null>(null);
  readonly guardando = signal(false);
  readonly conflicto = signal<string | null>(null);
  readonly errores = signal<DetalleCampo[]>([]);

  readonly sucio = computed(() => huella(this.valor()) !== this.base());
  readonly puedeEditar = computed(() => this.estado.permisos().gestionar);
  readonly mensajesError = computed(() => mensajes(this.errores(), this.nombres));

  constructor(
    readonly clave: K,
    private readonly vacio: () => NonNullable<SeccionesIa[K]>,
    private readonly nombres: Record<string, string>,
    titulo: string,
  ) {
    this.valor.set(this.vacio());
    this.base.set(huella(this.vacio()));
    const estado = this.estado;
    effect(() => {
      const sucio = this.sucio();
      untracked(() => estado.seccionSinGuardar.update(actual => (sucio ? titulo : actual === titulo ? null : actual)));
    });
    inject(DestroyRef).onDestroy(() => estado.seccionSinGuardar.update(actual => (actual === titulo ? null : actual)));
    // Descartar o restaurar cambian el borrador entero: se vuelve a leer.
    effect(() => {
      if (estado.recarga() > 0) untracked(() => this.cargar());
    });
    this.cargar();
  }

  /** El valor por defecto de la sección, tal como lo dio el servidor. */
  porDefecto<T = Record<string, unknown>>(): T | null {
    return (this.vista()?.porDefecto ?? null) as T | null;
  }

  errorDe(campo: string): string | null {
    return this.errores().find(d => d.campo === campo || d.campo.startsWith(campo + '.') || d.campo.startsWith(campo + '['))?.mensaje ?? null;
  }

  cargar(conservarLocal = false): void {
    this.api.seccion(this.clave).subscribe({
      next: vista => {
        this.vista.set(vista);
        this.estado.fijarRevision(vista.revision);
        const servidor = { ...this.vacio(), ...(vista.valor ?? {}) } as NonNullable<SeccionesIa[K]>;
        this.base.set(huella(servidor));
        if (!conservarLocal) this.valor.set(servidor);
        this.cargando.set(false);
        this.errorCarga.set(null);
      },
      error: (error: unknown) => {
        this.cargando.set(false);
        this.errorCarga.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar esta sección.');
      },
    });
  }

  editar(cambio: Partial<NonNullable<SeccionesIa[K]>>): void {
    this.valor.update(v => ({ ...v, ...cambio }));
    this.errores.set([]);
  }

  deshacer(): void {
    const vista = this.vista();
    this.valor.set({ ...this.vacio(), ...(vista?.valor ?? {}) });
    this.errores.set([]);
    this.conflicto.set(null);
  }

  /** Deja toda la sección en blanco: al guardar, el agente vuelve a sus valores por defecto. */
  todoPorDefecto(): void {
    this.valor.set(this.vacio());
    this.errores.set([]);
  }

  guardar(): void {
    if (this.guardando() || !this.puedeEditar()) return;
    const valor = normalizar(this.valor());
    const { detalles } = validarSeccionIa(this.clave, valor);
    if (detalles.length) {
      this.errores.set(detalles);
      return;
    }
    this.guardando.set(true);
    this.api.guardarSeccion(this.clave, valor, this.estado.revision()).subscribe({
      next: vista => {
        this.guardando.set(false);
        this.conflicto.set(null);
        this.vista.set(vista);
        const servidor = { ...this.vacio(), ...(vista.valor ?? {}) } as NonNullable<SeccionesIa[K]>;
        this.valor.set(servidor);
        this.base.set(huella(servidor));
        this.estado.alGuardar(vista.revision);
        this.notificador.exito('Guardado en el borrador. Publícalo para que la IA lo use.');
      },
      error: (error: unknown) => {
        this.guardando.set(false);
        if (esErrorApi(error) && error.estado === 409) {
          this.conflicto.set(AVISO_CONFLICTO);
          this.estado.cargar();
          this.cargar(true);
        } else if (esErrorApi(error) && (error.estado === 400 || error.estado === 422) && error.detalles.length) {
          // El servidor antepone la sección al campo («negocio.telefono»): sin ella, el error sale bajo su campo.
          const prefijo = `${this.clave}.`;
          this.errores.set(error.detalles.map(d => (d.campo.startsWith(prefijo) ? { ...d, campo: d.campo.slice(prefijo.length) } : d)));
        } else {
          this.notificador.error(error, 'No pudimos guardar. Revisa tu conexión y vuelve a intentarlo.');
        }
      },
    });
  }
}

/** Un elemento en edición: su clave, si es nuevo, y los datos de su fila (con `null` = valor por defecto). */
export interface EdicionElemento<T extends TipoElementoIa> {
  clave: string;
  nuevo: boolean;
  datos: DatosElementoIa[T];
  activo: boolean;
}

/**
 * Edición de una lista con borrador: servicios, responsables o
 * datos para agendar. Lista a la izquierda, un elemento en edición a la
 * derecha. Guarda con `PUT`, vuelve al valor por defecto o elimina con
 * `DELETE`, reordena con `PUT …/orden`, siempre con la revisión vigente y el
 * mismo trato del 409 que las secciones.
 */
export class EditorLista<T extends TipoElementoIa> {
  private api = inject(IaApi);
  private estado = inject(IaEstado);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);

  readonly vista = signal<VistaListaIa<T> | null>(null);
  readonly items = computed(() => this.vista()?.items ?? []);
  readonly cargando = signal(true);
  readonly errorCarga = signal<string | null>(null);
  readonly edicion = signal<EdicionElemento<T> | null>(null);
  private readonly base = signal('');
  readonly guardando = signal(false);
  readonly conflicto = signal<string | null>(null);
  readonly errores = signal<DetalleCampo[]>([]);

  readonly puedeEditar = computed(() => this.estado.permisos().gestionar);
  readonly sucio = computed(() => {
    const e = this.edicion();
    return e !== null && huella({ datos: e.datos, activo: e.activo }) !== this.base();
  });
  readonly mensajesError = computed(() => mensajes(this.errores(), this.nombres));
  readonly elegido = computed(() => {
    const e = this.edicion();
    return e ? (this.items().find(i => i.clave === e.clave) ?? null) : null;
  });

  constructor(
    readonly tipo: T,
    private readonly vacio: () => DatosElementoIa[T],
    private readonly nombres: Record<string, string>,
    titulo: string,
  ) {
    const estado = this.estado;
    effect(() => {
      const sucio = this.sucio();
      untracked(() => estado.seccionSinGuardar.update(actual => (sucio ? titulo : actual === titulo ? null : actual)));
    });
    inject(DestroyRef).onDestroy(() => estado.seccionSinGuardar.update(actual => (actual === titulo ? null : actual)));
    // Descartar o restaurar cambian el borrador entero: se vuelve a leer.
    effect(() => {
      if (estado.recarga() > 0) untracked(() => this.cargar());
    });
    this.cargar();
  }

  errorDe(campo: string): string | null {
    return this.errores().find(d => d.campo === campo || d.campo.startsWith(campo + '.') || d.campo.startsWith(campo + '['))?.mensaje ?? null;
  }

  /** La lista que respondió el servidor (lectura o escritura): la vista y, en responsables, las claves para validar. */
  private aplicarVista(vista: VistaListaIa<T>): void {
    this.vista.set(vista);
    if (this.tipo === 'responsable') this.estado.responsables.set(vista.items.map(i => i.clave));
  }

  cargar(conservarLocal = false, despues?: () => void): void {
    this.api.lista(this.tipo).subscribe({
      next: vista => {
        this.aplicarVista(vista);
        this.estado.fijarRevision(vista.revision);
        this.cargando.set(false);
        this.errorCarga.set(null);
        const e = this.edicion();
        if (e && !e.nuevo) {
          const item = vista.items.find(i => i.clave === e.clave);
          if (item) {
            const servidor = this.desdeItem(item);
            this.base.set(huella({ datos: servidor.datos, activo: servidor.activo }));
            if (!conservarLocal) this.edicion.set(servidor);
          }
        }
        despues?.();
      },
      error: (error: unknown) => {
        this.cargando.set(false);
        this.errorCarga.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar esta lista.');
      },
    });
  }

  private desdeItem(item: ElementoEfectivoIa<T>): EdicionElemento<T> {
    return { clave: item.clave, nuevo: false, datos: { ...this.vacio(), ...(item.valor ?? {}) }, activo: item.activo };
  }

  elegir(clave: string): void {
    const item = this.items().find(i => i.clave === clave);
    if (!item) return;
    const e = this.desdeItem(item);
    this.edicion.set(e);
    this.base.set(huella({ datos: e.datos, activo: e.activo }));
    this.errores.set([]);
    this.conflicto.set(null);
  }

  nuevo(datos: Partial<DatosElementoIa[T]> = {}): void {
    const e: EdicionElemento<T> = { clave: '', nuevo: true, datos: { ...this.vacio(), ...datos }, activo: true };
    this.edicion.set(e);
    this.base.set(huella({ datos: this.vacio(), activo: true }));
    this.errores.set([]);
    this.conflicto.set(null);
  }

  cerrar(): void {
    this.edicion.set(null);
    this.errores.set([]);
    this.conflicto.set(null);
  }

  editar(cambio: Partial<DatosElementoIa[T]>): void {
    this.edicion.update(e => (e ? { ...e, datos: { ...e.datos, ...cambio } } : e));
    this.errores.set([]);
  }

  fijarClave(clave: string): void {
    this.edicion.update(e => (e?.nuevo ? { ...e, clave } : e));
  }

  fijarActivo(activo: boolean): void {
    this.edicion.update(e => (e ? { ...e, activo } : e));
  }

  deshacer(): void {
    const e = this.edicion();
    if (!e) return;
    if (e.nuevo) this.nuevo();
    else this.elegir(e.clave);
  }

  guardar(): void {
    const e = this.edicion();
    if (!e || this.guardando() || !this.puedeEditar()) return;
    const datos = normalizar(e.datos);
    const orden = e.nuevo ? this.items().length : (this.elegido()?.orden ?? 0);
    const cuerpo = { valor: datos, activo: e.activo, orden, revision: this.estado.revision() };
    const responsables = new Set(this.estado.responsables());
    const { detalles } = validarElementoIa(this.tipo, e.clave, cuerpo, responsables.size ? responsables : undefined);
    if (e.nuevo && this.items().some(i => i.clave === e.clave)) detalles.push({ campo: 'clave', mensaje: 'Ya hay uno con ese nombre. Usa otro.' });
    if (detalles.length) {
      this.errores.set(detalles);
      return;
    }
    this.guardando.set(true);
    this.api.guardarElemento(this.tipo, e.clave, cuerpo).subscribe({
      next: vista => {
        this.guardando.set(false);
        this.conflicto.set(null);
        this.aplicarVista(vista);
        const item = vista.items.find(i => i.clave === e.clave);
        if (item) {
          const elegido = this.desdeItem(item);
          this.edicion.set(elegido);
          this.base.set(huella({ datos: elegido.datos, activo: elegido.activo }));
        }
        this.estado.alGuardar(vista.revision);
        this.notificador.exito('Guardado en el borrador. Publícalo para que la IA lo use.');
      },
      error: (error: unknown) => this.alFallar(error),
    });
  }

  /** Activa o desactiva un elemento directamente desde la lista. */
  alternarActivo(item: ElementoEfectivoIa<T>): void {
    if (!this.puedeEditar() || this.guardando()) return;
    this.guardando.set(true);
    const cuerpo = { valor: (item.valor ?? this.vacio()), activo: !item.activo, orden: item.orden, revision: this.estado.revision() };
    this.api.guardarElemento(this.tipo, item.clave, cuerpo).subscribe({
      next: vista => {
        this.guardando.set(false);
        this.aplicarVista(vista);
        this.estado.alGuardar(vista.revision);
        if (this.edicion()?.clave === item.clave) this.edicion.update(e => (e ? { ...e, activo: !item.activo } : e));
        if (this.edicion()?.clave === item.clave) this.base.set(huella({ datos: this.edicion()!.datos, activo: !item.activo }));
        this.notificador.exito(item.activo ? 'Desactivado en el borrador.' : 'Activado en el borrador.');
      },
      error: (error: unknown) => this.alFallar(error),
    });
  }

  /**
   * Borra la fila del borrador, después de confirmar: uno del negocio desaparece (en rojo); uno por defecto vuelve a
   * su valor por defecto (más suave). Mientras no se publique, la IA sigue con lo publicado y «Descartar» lo devuelve.
   */
  borrar(clave: string): void {
    if (!this.puedeEditar() || this.guardando()) return;
    const item = this.items().find(i => i.clave === clave);
    const nombre = nombreElemento(item) ?? clave;
    const delNegocio = item?.origen === 'negocio';
    confirmar(
      this.dialogo,
      delNegocio
        ? {
            titulo: `Quitar «${nombre}»`,
            mensaje:
              'Sale de la lista y se pierde lo que tenía escrito. La IA lo sigue usando hasta que publiques; antes de publicar, «Descartar» lo devuelve.',
            detalle: nombre,
            textoConfirmar: 'Quitar',
            destructivo: true,
          }
        : {
            titulo: `Volver «${nombre}» al valor por defecto`,
            mensaje:
              'Se pierden los cambios que el negocio le hizo y vuelve a como viene por defecto. Sigue en la lista. La IA lo usa así cuando publiques.',
            detalle: nombre,
            textoConfirmar: 'Volver al valor por defecto',
          },
    ).subscribe(si => {
      if (si) this.borrarConfirmado(clave, item);
    });
  }

  private borrarConfirmado(clave: string, item: ElementoEfectivoIa<T> | undefined): void {
    if (this.guardando()) return;
    this.guardando.set(true);
    this.api.borrarElemento(this.tipo, clave, this.estado.revision()).subscribe({
      next: vista => {
        this.guardando.set(false);
        this.aplicarVista(vista);
        this.estado.alGuardar(vista.revision);
        const estabaAbierto = this.edicion()?.clave === clave;
        if (estabaAbierto) this.cerrar();
        // Uno por defecto sigue en la lista (con su valor por defecto): se vuelve a abrir para verlo.
        if (estabaAbierto && item?.origen !== 'negocio') this.elegir(clave);
        this.notificador.exito(item?.origen === 'negocio' ? 'Eliminado del borrador.' : 'Volvió al valor por defecto en el borrador.');
      },
      error: (error: unknown) => this.alFallar(error),
    });
  }

  mover(clave: string, paso: -1 | 1): void {
    if (!this.puedeEditar() || this.guardando()) return;
    const claves = this.items().map(i => i.clave);
    const desde = claves.indexOf(clave);
    const hasta = desde + paso;
    if (desde < 0 || hasta < 0 || hasta >= claves.length) return;
    [claves[desde], claves[hasta]] = [claves[hasta], claves[desde]];
    this.guardando.set(true);
    this.api.ordenarLista(this.tipo, claves, this.estado.revision()).subscribe({
      next: vista => {
        this.guardando.set(false);
        this.aplicarVista(vista);
        this.estado.alGuardar(vista.revision);
      },
      error: (error: unknown) => this.alFallar(error),
    });
  }

  private alFallar(error: unknown): void {
    this.guardando.set(false);
    if (esErrorApi(error) && error.estado === 409) {
      this.conflicto.set(AVISO_CONFLICTO);
      this.estado.cargar();
      this.cargar(true);
    } else if (esErrorApi(error) && (error.estado === 400 || error.estado === 422) && error.detalles.length) {
      this.errores.set(error.detalles);
    } else {
      this.notificador.error(error, 'No pudimos guardar. Revisa tu conexión y vuelve a intentarlo.');
    }
  }
}

/** El nombre con que el negocio reconoce un elemento de la lista (dato, responsable o protocolo). */
function nombreElemento(item: { efectivo: unknown } | undefined): string | null {
  const efectivo = (item?.efectivo ?? {}) as { etiqueta?: unknown; nombre?: unknown };
  const nombre = typeof efectivo.etiqueta === 'string' ? efectivo.etiqueta : typeof efectivo.nombre === 'string' ? efectivo.nombre : '';
  return nombre.trim() || null;
}
