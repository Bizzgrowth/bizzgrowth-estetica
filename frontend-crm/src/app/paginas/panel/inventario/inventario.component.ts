import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import type { Observable } from 'rxjs';
import {
  GRUPOS_INVENTARIO,
  MOTIVOS_SALIDA,
  NOMBRE_ESTADO_ARQUEO,
  NOMBRE_ESTADO_LOTE,
  NOMBRE_GRUPO_INVENTARIO,
  NOMBRE_MOTIVO_SALIDA,
  AYUDA_TIPO_BODEGA,
  NOMBRE_TIPO_BODEGA,
  NOMBRE_TIPO_MOVIMIENTO,
  NOMBRE_TIPO_PRODUCTO,
  PERMISO_INVENTARIO,
  PERMISO_INVENTARIO_APROBAR,
  TIPOS_BODEGA,
  TIPOS_MOVIMIENTO,
  TIPOS_PRODUCTO,
  bodegaAdmite,
  exigeLote,
  limpiarCodigoBarras,
  validarBodega,
  validarMovimiento,
  validarProducto,
  type ArqueoResumen,
  type ArqueoVista,
  type BodegaVista,
  type DetalleCampo,
  type EntradaBodega,
  type EntradaProducto,
  type ExistenciaVista,
  type GrupoInventario,
  type LineaArqueo,
  type MotivoSalida,
  type MovimientoVista,
  type ProductoVista,
  type ResumenInventario,
  type TipoBodega,
  type TipoMovimiento,
} from '@bizzgrowth-crm/contratos';
import { confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { PestanasModuloComponent, type PestanaModulo } from '../../../core/shared/components/pestanas-modulo/pestanas-modulo.component';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { fechaNegocio, fechaHoraNegocio, desfaseNegocio, hoyNegocio } from '../../../core/shared/utilidades/formato';
import { InventarioService, type LoteProducto } from './inventario.service';

/**
 * Las vistas del módulo. «estado» es la principal (alertas, acciones y existencias); «movimiento» se abre desde sus
 * acciones (entrada, salida, traslado, ajuste) y vuelve a ella; la configuración (productos, bodegas, avisos) va al final.
 */
export type PestanaInventario = 'estado' | 'movimiento' | 'arqueo' | 'historial' | 'configuracion';
export type SeccionConfiguracion = 'productos' | 'bodegas' | 'avisos';
export type FiltroAlerta = 'todas' | 'vencidos' | 'por_vencer' | 'bajo_minimo';

/** Las secciones del inventario, lo de todos los días primero y la configuración al final. */
export const PESTANAS_INVENTARIO: readonly { clave: PestanaInventario; texto: string }[] = [
  { clave: 'estado', texto: 'Estado' },
  { clave: 'arqueo', texto: 'Arqueo' },
  { clave: 'historial', texto: 'Historial' },
  { clave: 'configuracion', texto: 'Configuración' },
];

export const SECCIONES_CONFIGURACION: readonly { clave: SeccionConfiguracion; texto: string }[] = [
  { clave: 'productos', texto: 'Productos' },
  { clave: 'bodegas', texto: 'Bodegas y sedes' },
  { clave: 'avisos', texto: 'Aviso de vencimiento' },
];

/** «Cómo se usa», en pocos pasos. */
export const PASOS_INVENTARIO: readonly string[] = [
  'En «Configuración», crea las bodegas y las sedes, y di qué guarda cada una.',
  'Con «Registrar entrada», escanea el código del producto con el lector. Si no existe, créalo ahí mismo.',
  'Registra cada salida o traslado igual. Las existencias se calculan solas.',
  'Arriba ves lo vencido, lo que está por vencer y lo que está bajo el mínimo, con su acción al lado.',
];

/** Una fila de «Requiere atención»: lo vencido, lo que está por vencer y lo que está bajo el mínimo. */
export interface AlertaInventario {
  clave: string;
  tipo: Exclude<FiltroAlerta, 'todas'>;
  productoId: string;
  producto: string;
  detalle: string;
  chip: string;
  /** Para «Dar salida» de un lote vencido. */
  loteId?: string;
  bodega?: string;
}

/** Las alertas en el orden en que se atienden: vencido, por vencer (lo más próximo primero), bajo el mínimo. Pura. */
export function alertasDe(r: ResumenInventario, fecha: (dia: string) => string): AlertaInventario[] {
  const vencen = [...r.porVencer].sort((a, b) => Number(b.vencido) - Number(a.vencido) || a.dias - b.dias);
  return [
    ...vencen.map(a => ({
      clave: `v-${a.loteId}-${a.bodega}`,
      tipo: a.vencido ? ('vencidos' as const) : ('por_vencer' as const),
      productoId: a.productoId,
      producto: a.producto,
      detalle: `${a.lote ? 'Lote ' + a.lote : 'Sin lote'} · ${fecha(a.vence)} · ${a.cantidad} en ${a.bodega}`,
      chip: a.vencido ? 'Vencido' : a.dias === 0 ? 'Vence hoy' : `Vence en ${a.dias} ${a.dias === 1 ? 'día' : 'días'}`,
      loteId: a.loteId,
      bodega: a.bodega,
    })),
    ...r.bajoMinimo.map(a => ({
      clave: `m-${a.productoId}`,
      tipo: 'bajo_minimo' as const,
      productoId: a.productoId,
      producto: a.producto,
      detalle: `Hay ${cuantas(a.existencias, a.unidad)}; el mínimo es ${a.stockMinimo}.`,
      chip: 'Bajo el mínimo',
    })),
  ];
}

/** Un movimiento por registrar, como lo llena el formulario. */
export interface FormularioMovimiento {
  tipo: TipoMovimiento;
  productoId: string;
  cantidad: number | null;
  bodegaOrigenId: string;
  bodegaDestinoId: string;
  loteId: string;
  lote: string;
  vence: string;
  motivo: MotivoSalida | '';
  referencia: string;
  proveedor: string;
  sinCosto: boolean;
  nota: string;
  /** Ajuste: suma (+) o resta (−). */
  sentido: 'sumar' | 'restar';
}

const MOVIMIENTO_VACIO: FormularioMovimiento = {
  tipo: 'entrada',
  productoId: '',
  cantidad: null,
  bodegaOrigenId: '',
  bodegaDestinoId: '',
  loteId: '',
  lote: '',
  vence: '',
  motivo: '',
  referencia: '',
  proveedor: '',
  sinCosto: false,
  nota: '',
  sentido: 'restar',
};

type FormularioProducto = EntradaProducto & { id: string | null };
type FormularioBodega = EntradaBodega & { id: string | null };

const PRODUCTO_VACIO: FormularioProducto = {
  id: null,
  tipo: 'producto_registrado',
  nombre: '',
  casaComercial: '',
  presentacion: '',
  unidad: 'unidad',
  unidadesPorPresentacion: 1,
  codigoBarras: null,
  registroSanitario: null,
  requiereFrio: false,
  stockMinimo: 0,
  activo: true,
};

/**
 * La unidad en plural: «jeringa» → «jeringas», «unidad» → «unidades», «vial» → «viales», «caja x 10» → «cajas x 10».
 * Las abreviaturas (ml, mg, cc, UI) y lo que ya termina en s o x no cambian. Pura.
 */
export function pluralUnidad(unidad: string): string {
  const texto = unidad.trim();
  const [primera = '', ...resto] = texto.split(/\s+/);
  const vocal = /[aeiouáéó]$/i;
  let plural: string;
  if (!primera || /[sx\d.]$/i.test(primera) || primera === primera.toUpperCase() || (primera.length <= 3 && !vocal.test(primera))) {
    return texto;
  } else if (vocal.test(primera)) {
    plural = `${primera}s`;
  } else if (/z$/i.test(primera)) {
    plural = `${primera.slice(0, -1)}ces`;
  } else if (/ón$/i.test(primera)) {
    plural = `${primera.slice(0, -2)}ones`;
  } else {
    plural = `${primera}es`;
  }
  return [plural, ...resto].join(' ');
}

/** «1 jeringa», «0 jeringas», «20 jeringas»: la cantidad con su unidad en singular o en plural. Pura. */
export function cuantas(n: number, unidad: string): string {
  return `${n} ${Math.abs(n) === 1 ? unidad.trim() : pluralUnidad(unidad)}`;
}

const BODEGA_VACIA: FormularioBodega = { id: null, nombre: '', tipo: 'principal', grupo: null, activa: true };

const aMapa = (detalles: readonly DetalleCampo[]) => Object.fromEntries(detalles.map(d => [d.campo, d.mensaje]));

/** Lo que se dice al registrar un movimiento. Pura. */
export function textoRegistrado(m: MovimientoVista): string {
  const cuanto = `${cuantas(m.cantidad, m.unidad)} de ${m.producto}`;
  if (m.tipo === 'entrada') return `Entrada registrada: ${cuanto} en ${m.destino}.`;
  if (m.tipo === 'salida') return `Salida registrada: ${cuanto} de ${m.origen}.`;
  if (m.tipo === 'traslado') return `Traslado registrado: ${cuanto} de ${m.origen} a ${m.destino}.`;
  return `Ajuste registrado: ${m.destino ? 'suma' : 'resta'} ${cuanto} en ${m.destino ?? m.origen}.`;
}

/**
 * «Inventario»: productos e insumos por bodega y lote. Las existencias salen de los movimientos;
 * el lector de código de barras funciona como un teclado (escribe el código y pulsa Enter) en los campos «Escanea».
 * Quien tiene el módulo lo usa entero; ajustar a mano y aprobar un arqueo es de quien tiene la acción reservada.
 */
@Component({
  selector: 'app-inventario',
  standalone: true,
  imports: [SELECTOR_CRM, CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, IconoComponent, PestanasModuloComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './inventario.component.scss',
  templateUrl: './inventario.component.html',
})
export class InventarioComponent {
  private servicio = inject(InventarioService);
  private sesion = inject(SesionService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);

  readonly secciones = SECCIONES_CONFIGURACION;
  readonly pasos = PASOS_INVENTARIO;
  readonly tiposProducto = TIPOS_PRODUCTO;
  readonly tiposBodega = TIPOS_BODEGA;
  readonly grupos = GRUPOS_INVENTARIO;
  readonly motivos = MOTIVOS_SALIDA;
  readonly tiposRegistro: readonly TipoMovimiento[] = ['entrada', 'salida', 'traslado'];
  readonly tiposMovimiento = TIPOS_MOVIMIENTO;
  readonly nombreTipoProducto = NOMBRE_TIPO_PRODUCTO;
  readonly nombreTipoBodega = NOMBRE_TIPO_BODEGA;
  readonly ayudaTipoBodega = AYUDA_TIPO_BODEGA;
  readonly cuantas = cuantas;
  readonly pluralUnidad = pluralUnidad;
  readonly nombreGrupo = NOMBRE_GRUPO_INVENTARIO;
  readonly nombreMotivo = NOMBRE_MOTIVO_SALIDA;
  readonly nombreMovimiento = NOMBRE_TIPO_MOVIMIENTO;
  /** Primer vencimiento que se recibe en una entrada: lo vencido no entra. */
  readonly venceMinimo = hoyNegocio();
  readonly nombreEstadoLote = NOMBRE_ESTADO_LOTE;
  readonly nombreEstadoArqueo = NOMBRE_ESTADO_ARQUEO;
  readonly puedeEscribir = puedeEscribir(this.sesion, PERMISO_INVENTARIO);
  readonly puedeAprobar = puedeEscribir(this.sesion, PERMISO_INVENTARIO_APROBAR);

  readonly pestana = signal<PestanaInventario>('estado');
  readonly seccion = signal<SeccionConfiguracion>('productos');
  readonly cargando = signal(true);
  readonly errorCarga = signal<string | null>(null);
  readonly guardando = signal(false);

  readonly resumen = signal<ResumenInventario | null>(null);
  readonly productos = signal<ProductoVista[]>([]);
  readonly bodegas = signal<BodegaVista[]>([]);
  readonly bodegasActivas = computed(() => this.bodegas().filter(b => b.activa));
  readonly productosActivos = computed(() => this.productos().filter(p => p.activo));

  //****  Registrar  ****//
  readonly mov = signal<FormularioMovimiento>({ ...MOVIMIENTO_VACIO });
  readonly erroresMov = signal<Record<string, string>>({});
  readonly productoMov = computed(() => this.productos().find(p => p.id === this.mov().productoId) ?? null);
  /** Existencias del producto elegido (salida, traslado y ajuste). */
  readonly existenciasProducto = signal<ExistenciaVista[]>([]);
  /** Todos los lotes del producto elegido (ajuste). */
  readonly lotesProducto = signal<LoteProducto[]>([]);
  /** El último código que no encontró producto. */
  readonly codigoDesconocido = signal<string | null>(null);
  readonly ultimo = signal<MovimientoVista | null>(null);

  //****  Estado: alertas y existencias  ****//
  readonly filtroAlerta = signal<FiltroAlerta>('todas');
  /** Las pestañas con lo que pide atención en «Estado» (vencidos, por vencer, bajo el mínimo). */
  readonly pestanas = computed<PestanaModulo[]>(() =>
    PESTANAS_INVENTARIO.map(p => (p.clave === 'estado' ? { ...p, aviso: this.alertas().length } : p)),
  );
  /** El registro de un movimiento vive dentro de «Estado». */
  readonly pestanaVisible = computed(() => (this.pestana() === 'movimiento' ? 'estado' : this.pestana()));

  readonly alertas = computed(() => {
    const r = this.resumen();
    return r ? alertasDe(r, dia => this.fecha(dia)) : [];
  });
  readonly cuentaAlertas = computed(() => {
    const a = this.alertas();
    return {
      vencidos: a.filter(x => x.tipo === 'vencidos').length,
      por_vencer: a.filter(x => x.tipo === 'por_vencer').length,
      bajo_minimo: a.filter(x => x.tipo === 'bajo_minimo').length,
    };
  });
  readonly alertasVisibles = computed(() => {
    const f = this.filtroAlerta();
    return this.alertas().filter(a => f === 'todas' || a.tipo === f);
  });
  /** Todas las existencias, filtradas aquí por texto (nombre o código) y bodega. */
  readonly todasExistencias = signal<ExistenciaVista[]>([]);
  readonly buscarExistencia = signal('');
  readonly bodegaExistencia = signal('');
  readonly existenciasVisibles = computed(() => {
    const q = this.buscarExistencia().trim().toLowerCase();
    const bodega = this.bodegaExistencia();
    const porCodigo = new Map(this.productos().map(p => [p.id, p.codigoBarras ?? '']));
    return this.todasExistencias().filter(
      e => (!bodega || e.bodegaId === bodega) && (!q || e.producto.toLowerCase().includes(q) || porCodigo.get(e.productoId) === q || e.lote.toLowerCase() === q),
    );
  });
  /** El arqueo abierto, si lo hay: la acción dice «Seguir arqueo». */
  readonly arqueoAbierto = computed(() => this.arqueos().find(a => a.estado === 'abierto') ?? null);

  //****  Historial  ****//
  readonly filtroBodega = signal('');
  readonly filtroProducto = signal('');
  readonly filtroTipo = signal('');
  readonly movimientos = signal<MovimientoVista[]>([]);

  //****  Catálogo  ****//
  readonly buscar = signal('');
  readonly verInactivos = signal(false);
  readonly productosVisibles = computed(() => {
    const q = this.buscar().trim().toLowerCase();
    return this.productos().filter(
      p => (this.verInactivos() || p.activo) && (!q || p.nombre.toLowerCase().includes(q) || p.casaComercial.toLowerCase().includes(q) || p.codigoBarras === q),
    );
  });
  readonly producto = signal<FormularioProducto | null>(null);
  readonly erroresProducto = signal<Record<string, string>>({});
  /** Al crear un producto desde «Registrar», volver allí con él elegido. */
  private volverARegistrar = false;
  readonly bodega = signal<FormularioBodega | null>(null);
  readonly erroresBodega = signal<Record<string, string>>({});
  readonly diasAviso = signal<number | null>(null);

  //****  Arqueo  ****//
  readonly arqueos = signal<ArqueoResumen[]>([]);
  readonly arqueo = signal<ArqueoVista | null>(null);
  readonly bodegaArqueo = signal('');
  readonly avisoArqueo = signal<string | null>(null);
  /** Lotes para agregar al arqueo un producto escaneado que no figuraba en la bodega. */
  readonly lotesParaAgregar = signal<{ producto: ProductoVista; lotes: LoteProducto[] } | null>(null);

  constructor() {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.errorCarga.set(null);
    let pendientes = 3;
    const listo = () => {
      pendientes -= 1;
      if (pendientes === 0) this.cargando.set(false);
    };
    const fallo = (e: unknown) => {
      this.errorCarga.set(esErrorApi(e) ? e.mensaje : 'Inténtalo de nuevo en un momento.');
      this.cargando.set(false);
    };
    this.servicio.resumen().subscribe({ next: r => (this.resumen.set(r), this.diasAviso.set(r.diasAvisoVencimiento), listo()), error: fallo });
    this.servicio.productos({ inactivos: true }).subscribe({ next: p => (this.productos.set(p), listo()), error: fallo });
    this.servicio.bodegas().subscribe({ next: b => (this.bodegas.set(b), listo()), error: fallo });
    this.cargarTodasExistencias();
    this.servicio.arqueos().subscribe({ next: a => this.arqueos.set(a), error: () => undefined });
  }

  /** Las existencias de todas las bodegas, para la tabla del estado. */
  cargarTodasExistencias(): void {
    this.servicio.existencias({}).subscribe({ next: e => this.todasExistencias.set(e), error: () => undefined });
  }

  private recargarResumen(): void {
    this.servicio.resumen().subscribe({ next: r => this.resumen.set(r), error: () => undefined });
  }

  private recargarCatalogo(): void {
    this.servicio.productos({ inactivos: true }).subscribe({ next: p => this.productos.set(p), error: () => undefined });
    this.servicio.bodegas().subscribe({ next: b => this.bodegas.set(b), error: () => undefined });
  }

  /** Abre una pestaña (la clave llega del botón de la fila de pestañas). */
  irA(clave: string): void {
    const p = PESTANAS_INVENTARIO.find(x => x.clave === clave)?.clave;
    if (!p) return;
    this.pestana.set(p);
    if (p === 'historial') this.cargarHistorial();
    if (p === 'arqueo') this.cargarArqueos();
  }

  /** Configuración en una sección (productos, bodegas o avisos). */
  irAConfiguracion(seccion: SeccionConfiguracion): void {
    this.seccion.set(seccion);
    this.pestana.set('configuracion');
  }

  /**
   * Abre el registro de un movimiento con el tipo elegido (y, si viene, el producto, la bodega, el lote y el motivo ya
   * puestos) y deja el cursor en «Escanea el código» para usar el lector de una vez.
   */
  abrirMovimiento(tipo: TipoMovimiento, desde: Partial<FormularioMovimiento> = {}): void {
    this.mov.set({ ...MOVIMIENTO_VACIO, tipo });
    this.erroresMov.set({});
    this.ultimo.set(null);
    this.pestana.set('movimiento');
    if (desde.productoId) {
      this.elegirProducto(desde.productoId, desde.cantidad ?? null);
      this.campoMov({ ...desde, productoId: desde.productoId });
    }
    setTimeout(() => document.getElementById(desde.productoId ? 'inv-cantidad' : 'inv-escaner')?.focus());
  }

  /** La acción de cada alerta: un vencido se saca con motivo «Vencido»; lo bajo el mínimo pide una entrada. */
  atenderAlerta(a: AlertaInventario): void {
    if (a.tipo === 'bajo_minimo') {
      this.abrirMovimiento('entrada', { productoId: a.productoId });
      return;
    }
    if (a.tipo === 'vencidos') {
      const bodega = this.bodegas().find(b => b.nombre === a.bodega);
      this.abrirMovimiento('salida', { productoId: a.productoId, bodegaOrigenId: bodega?.id ?? '', loteId: a.loteId ?? '', motivo: 'vencido' });
      return;
    }
    // Por vencer: se ve dónde está en las existencias.
    this.buscarExistencia.set(a.producto.toLowerCase());
    this.bodegaExistencia.set('');
    setTimeout(() => document.getElementById('inv-existencias')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }

  /** Lo último que se registró, en una frase, para seguir escaneando sin dudar. */
  textoUltimo(m: MovimientoVista): string {
    return textoRegistrado(m);
  }

  textoAccionAlerta(a: AlertaInventario): string {
    return a.tipo === 'bajo_minimo' ? 'Registrar entrada' : a.tipo === 'vencidos' ? 'Dar salida' : 'Ver dónde está';
  }

  /** «Hacer arqueo» (o «Seguir arqueo» si hay uno abierto). */
  irAArqueo(): void {
    this.irA('arqueo');
  }

  /** El lector en el buscador del estado: un código conocido filtra por ese producto. */
  escanearBusqueda(e: Event): void {
    e.preventDefault();
    const codigo = limpiarCodigoBarras(this.valor(e));
    const producto = this.productos().find(p => p.codigoBarras === codigo);
    if (producto) this.buscarExistencia.set(producto.nombre.toLowerCase());
  }

  fecha(dia: string | null): string {
    return dia ? fechaNegocio(`${dia}T12:00:00${desfaseNegocio(dia, '12:00')}`) : 'Sin fecha';
  }

  fechaHora(iso: string): string {
    return fechaHoraNegocio(iso);
  }

  valor(e: Event): string {
    return (e.target as HTMLInputElement).value;
  }

  numero(e: Event): number | null {
    const t = (e.target as HTMLInputElement).value.trim();
    if (t === '') return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
  }

  private errorDe(e: unknown, respaldo: string): Record<string, string> {
    this.notificador.error(e, respaldo);
    return esErrorApi(e) ? aMapa(e.detalles) : {};
  }

  //*********************************************************//
  //****  Alertas                                          ****//
  //*********************************************************//

  guardarDias(): void {
    const dias = this.diasAviso();
    if (dias === null || !Number.isInteger(dias) || dias < 1 || dias > 365) {
      this.notificador.aviso('Escribe un número de días entre 1 y 365.');
      return;
    }
    this.servicio.guardarDiasAviso(dias).subscribe({
      next: () => (this.notificador.exito('Guardado.'), this.recargarResumen()),
      error: e => this.notificador.error(e, 'No pudimos guardar los días de aviso.'),
    });
  }

  //*********************************************************//
  //****  Lector de código de barras                       ****//
  //*********************************************************//

  /**
   * El lector USB escribe el código y pulsa Enter en el campo: aquí llega el texto. Busca el producto; si no existe,
   * ofrece crearlo con ese código. Pura salvo la API.
   */
  private buscarCodigo(texto: string, encontrado: (p: ProductoVista) => void): void {
    const codigo = limpiarCodigoBarras(texto);
    if (!codigo) return;
    const conocido = this.productos().find(p => p.codigoBarras === codigo);
    if (conocido) {
      this.codigoDesconocido.set(null);
      encontrado(conocido);
      return;
    }
    this.servicio.porCodigo(codigo).subscribe({
      next: p => {
        this.codigoDesconocido.set(null);
        this.productos.update(lista => (lista.some(x => x.id === p.id) ? lista : [...lista, p]));
        encontrado(p);
      },
      error: e => {
        if (esErrorApi(e) && e.estado === 404) this.codigoDesconocido.set(codigo);
        else this.notificador.error(e, 'No pudimos buscar el código.');
      },
    });
  }

  escanearRegistro(e: Event): void {
    e.preventDefault();
    const campo = e.target as HTMLInputElement;
    const texto = campo.value;
    campo.value = '';
    this.buscarCodigo(texto, p => {
      const f = this.mov();
      // Cada escaneo del mismo producto suma lo que trae la presentación.
      const cantidad = f.productoId === p.id ? (f.cantidad ?? 0) + p.unidadesPorPresentacion : p.unidadesPorPresentacion;
      this.elegirProducto(p.id, cantidad);
    });
  }

  crearDesdeCodigo(): void {
    const codigo = this.codigoDesconocido();
    this.volverARegistrar = this.pestana() === 'movimiento';
    this.producto.set({ ...PRODUCTO_VACIO, codigoBarras: codigo });
    this.erroresProducto.set({});
    this.codigoDesconocido.set(null);
    this.irAConfiguracion('productos');
  }

  //*********************************************************//
  //****  Registrar                                        ****//
  //*********************************************************//

  campoMov(cambio: Partial<FormularioMovimiento>): void {
    this.mov.update(f => ({ ...f, ...cambio }));
    const quitar = Object.keys(cambio);
    this.erroresMov.update(e => Object.fromEntries(Object.entries(e).filter(([k]) => !quitar.includes(k))));
  }

  elegirTipo(tipo: TipoMovimiento): void {
    const f = this.mov();
    this.mov.set({ ...MOVIMIENTO_VACIO, tipo, productoId: f.productoId, cantidad: f.cantidad });
    this.erroresMov.set({});
    if (f.productoId) this.cargarDelProducto(f.productoId);
  }

  elegirProducto(id: string, cantidad: number | null = null): void {
    const f = this.mov();
    const mismo = f.productoId === id;
    this.campoMov({
      productoId: id,
      cantidad: cantidad ?? f.cantidad,
      ...(mismo ? {} : { loteId: '', lote: '', vence: '', bodegaOrigenId: '' }),
    });
    if (!mismo) this.cargarDelProducto(id);
    const p = this.productos().find(x => x.id === id);
    // La bodega que recibe por defecto: la principal que admite el producto, si hay una sola.
    if (p && f.tipo === 'entrada' && !this.destinosMov().some(b => b.id === this.mov().bodegaDestinoId)) {
      const principales = this.destinosMov().filter(b => b.tipo === 'principal');
      this.campoMov({ bodegaDestinoId: principales.length === 1 ? principales[0].id : '' });
    }
  }

  private cargarDelProducto(id: string): void {
    this.existenciasProducto.set([]);
    this.lotesProducto.set([]);
    const tipo = this.mov().tipo;
    if (tipo === 'salida' || tipo === 'traslado') {
      this.servicio.existencias({ productoId: id }).subscribe({
        next: e => {
          this.existenciasProducto.set(e.filter(x => x.cantidad > 0));
          this.elegirUnicos();
        },
        error: () => undefined,
      });
    }
    if (tipo === 'ajuste') {
      this.servicio.lotes(id).subscribe({
        next: l => {
          this.lotesProducto.set(l);
          this.elegirUnicos();
        },
        error: () => undefined,
      });
    }
  }

  /** Cambia la bodega de origen: el lote se vuelve a elegir (solo si hay uno, se elige solo). */
  elegirOrigen(bodegaId: string): void {
    this.campoMov({ bodegaOrigenId: bodegaId, loteId: '' });
    this.elegirUnicos();
  }

  /**
   * Cuando solo hay una opción, se elige sola: la única bodega de donde puede salir (o la única activa, en un ajuste) y
   * el único lote. Nunca cambia lo que ya está elegido.
   */
  private elegirUnicos(): void {
    const f = this.mov();
    if (f.tipo === 'entrada') return;
    if (!f.bodegaOrigenId) {
      const opciones = f.tipo === 'ajuste' ? this.bodegasActivas() : this.origenesMov();
      if (opciones.length === 1) this.campoMov({ bodegaOrigenId: opciones[0]!.id });
    }
    if (!this.mov().loteId) {
      const lotes = f.tipo === 'ajuste' ? this.lotesProducto().map(l => l.id) : this.lotesOrigen().map(l => l.loteId);
      if (lotes.length === 1) this.campoMov({ loteId: lotes[0]! });
    }
  }

  /** Unidades que tiene la bodega del formulario (0 si es nueva). */
  unidadesBodega(id: string | null): number {
    return id ? (this.bodegas().find(b => b.id === id)?.unidades ?? 0) : 0;
  }

  /** Existencias del producto del formulario (0 si es nuevo). */
  existenciasProductoForm(id: string | null | undefined): number {
    return id ? (this.productos().find(p => p.id === id)?.existencias ?? 0) : 0;
  }

  /** Bodegas activas que admiten el producto elegido (o todas si aún no hay producto). */
  readonly destinosMov = computed(() => {
    const p = this.productoMov();
    return this.bodegasActivas().filter(b => !p || bodegaAdmite(b.grupo, p.tipo));
  });

  /** De dónde puede salir: las bodegas donde hay unidades del producto. */
  readonly origenesMov = computed(() => {
    const ids = new Set(this.existenciasProducto().map(e => e.bodegaId));
    return this.bodegas().filter(b => ids.has(b.id));
  });

  /** Los lotes del producto en la bodega de origen. */
  readonly lotesOrigen = computed(() => this.existenciasProducto().filter(e => e.bodegaId === this.mov().bodegaOrigenId));

  readonly pideLote = computed(() => {
    const p = this.productoMov();
    return !!p && exigeLote(p.tipo);
  });

  etiquetaLote(l: { lote: string; vence: string | null; cantidad: number }, unidad: string): string {
    return `${l.lote ? `Lote ${l.lote}` : 'Sin lote'} · ${l.vence ? `vence ${this.fecha(l.vence)}` : 'sin fecha'} · ${cuantas(l.cantidad, unidad)}`;
  }

  registrar(): void {
    const f = this.mov();
    if (f.tipo === 'ajuste') return this.ajustar();
    const cuerpo = {
      tipo: f.tipo,
      productoId: f.productoId,
      cantidad: f.cantidad,
      bodegaDestinoId: f.bodegaDestinoId || null,
      bodegaOrigenId: f.bodegaOrigenId || null,
      lote: f.lote || null,
      vence: f.vence || null,
      loteId: f.loteId || null,
      motivo: f.motivo || null,
      referencia: f.referencia || null,
      proveedor: f.proveedor || null,
      sinCosto: f.sinCosto,
      nota: f.nota || null,
    };
    const v = validarMovimiento(cuerpo);
    const errores = { ...aMapa(v.detalles) };
    if (v.valor && f.tipo === 'entrada' && this.pideLote()) {
      if (!f.lote) errores.lote = 'Escribe el lote.';
      if (!f.vence) errores.vence = 'Escribe la fecha de vencimiento.';
    }
    if (!v.valor || Object.keys(errores).length) {
      this.erroresMov.set(errores);
      return;
    }
    this.enviar(this.servicio.registrar(v.valor));
  }

  private ajustar(): void {
    const f = this.mov();
    const errores: Record<string, string> = {};
    if (!f.productoId) errores.productoId = 'Elige o escanea el producto.';
    if (!f.bodegaOrigenId) errores.bodegaOrigenId = 'Elige la bodega.';
    if (!f.loteId) errores.loteId = 'Elige el lote.';
    if (!f.cantidad || !Number.isInteger(f.cantidad) || f.cantidad < 1) errores.cantidad = 'La cantidad es un número entero mayor que 0.';
    if (!f.nota.trim()) errores.nota = 'Explica por qué se ajusta.';
    if (Object.keys(errores).length) {
      this.erroresMov.set(errores);
      return;
    }
    const diferencia = f.sentido === 'sumar' ? f.cantidad! : -f.cantidad!;
    this.enviar(this.servicio.ajustar({ productoId: f.productoId, bodegaId: f.bodegaOrigenId, loteId: f.loteId, diferencia, nota: f.nota.trim() }));
  }

  private enviar(peticion: Observable<MovimientoVista>): void {
    this.guardando.set(true);
    peticion.subscribe({
      next: m => {
        this.guardando.set(false);
        this.ultimo.set(m);
        this.notificador.exito(textoRegistrado(m));
        // Se queda el tipo y las bodegas para seguir escaneando; se limpia lo demás.
        const f = this.mov();
        this.mov.set({ ...MOVIMIENTO_VACIO, tipo: f.tipo, bodegaDestinoId: f.bodegaDestinoId, bodegaOrigenId: f.tipo === 'entrada' ? '' : f.bodegaOrigenId, motivo: f.motivo });
        this.existenciasProducto.set([]);
        this.lotesProducto.set([]);
        this.recargarResumen();
        this.recargarCatalogo();
        this.cargarTodasExistencias();
        setTimeout(() => document.getElementById('inv-escaner')?.focus());
      },
      error: e => {
        this.guardando.set(false);
        this.erroresMov.set(this.errorDe(e, 'No pudimos registrar el movimiento.'));
      },
    });
  }

  //*********************************************************//
  //****  Existencias e historial                          ****//
  //*********************************************************//

  cargarHistorial(): void {
    this.servicio.movimientos({ bodegaId: this.filtroBodega(), productoId: this.filtroProducto(), tipo: this.filtroTipo() }).subscribe({
      next: m => this.movimientos.set(m),
      error: e => this.notificador.error(e, 'No pudimos cargar el historial.'),
    });
  }

  filtrar(cambio: { bodega?: string; producto?: string; tipo?: string }): void {
    if (cambio.bodega !== undefined) this.filtroBodega.set(cambio.bodega);
    if (cambio.producto !== undefined) this.filtroProducto.set(cambio.producto);
    if (cambio.tipo !== undefined) this.filtroTipo.set(cambio.tipo);
    this.cargarHistorial();
  }

  /** De dónde a dónde, en palabras. */
  trayecto(m: MovimientoVista): string {
    if (m.origen && m.destino) return `${m.origen} → ${m.destino}`;
    return m.destino ?? m.origen ?? '';
  }

  //*********************************************************//
  //****  Productos                                        ****//
  //*********************************************************//

  nuevoProducto(): void {
    this.volverARegistrar = false;
    this.producto.set({ ...PRODUCTO_VACIO });
    this.erroresProducto.set({});
  }

  editarProducto(p: ProductoVista): void {
    this.volverARegistrar = false;
    const { existencias: _e, bajoMinimo: _b, ...resto } = p;
    void _e;
    void _b;
    this.producto.set({ ...resto });
    this.erroresProducto.set({});
  }

  campoProducto(cambio: Partial<FormularioProducto>): void {
    this.producto.update(f => (f ? { ...f, ...cambio } : f));
    const quitar = Object.keys(cambio);
    this.erroresProducto.update(e => Object.fromEntries(Object.entries(e).filter(([k]) => !quitar.includes(k))));
  }

  /** El código escaneado dentro de la ficha del producto (el lector pulsa Enter: no se envía el formulario). */
  codigoEnFicha(e: Event): void {
    e.preventDefault();
    this.campoProducto({ codigoBarras: limpiarCodigoBarras(this.valor(e)) });
  }

  guardarProducto(): void {
    const f = this.producto();
    if (!f) return;
    const { id, ...entrada } = f;
    const v = validarProducto(entrada);
    if (!v.valor) {
      this.erroresProducto.set(aMapa(v.detalles));
      return;
    }
    this.guardando.set(true);
    const peticion = id ? this.servicio.editarProducto(id, v.valor) : this.servicio.crearProducto(v.valor);
    peticion.subscribe({
      next: p => {
        this.guardando.set(false);
        this.productos.update(lista => [...lista.filter(x => x.id !== p.id), p].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')));
        this.producto.set(null);
        this.notificador.exito(id ? 'Producto guardado.' : 'Producto creado.');
        this.recargarResumen();
        if (this.volverARegistrar) {
          this.volverARegistrar = false;
          this.pestana.set('movimiento');
          this.elegirProducto(p.id, p.unidadesPorPresentacion);
        }
      },
      error: e => {
        this.guardando.set(false);
        this.erroresProducto.set(this.errorDe(e, 'No pudimos guardar el producto.'));
      },
    });
  }

  cerrarProducto(): void {
    this.producto.set(null);
    if (this.volverARegistrar) {
      this.volverARegistrar = false;
      this.pestana.set('movimiento');
    }
  }

  //*********************************************************//
  //****  Bodegas                                          ****//
  //*********************************************************//

  nuevaBodega(): void {
    this.bodega.set({ ...BODEGA_VACIA });
    this.erroresBodega.set({});
  }

  editarBodega(b: BodegaVista): void {
    this.bodega.set({ id: b.id, nombre: b.nombre, tipo: b.tipo, grupo: b.grupo, activa: b.activa });
    this.erroresBodega.set({});
  }

  campoBodega(cambio: Partial<FormularioBodega>): void {
    this.bodega.update(f => (f ? { ...f, ...cambio } : f));
  }

  elegirGrupo(valor: string): void {
    this.campoBodega({ grupo: valor ? (valor as GrupoInventario) : null });
  }

  guardarBodega(): void {
    const f = this.bodega();
    if (!f) return;
    const { id, ...entrada } = f;
    const v = validarBodega(entrada);
    if (!v.valor) {
      this.erroresBodega.set(aMapa(v.detalles));
      return;
    }
    this.guardando.set(true);
    (id ? this.servicio.editarBodega(id, v.valor) : this.servicio.crearBodega(v.valor)).subscribe({
      next: () => {
        this.guardando.set(false);
        this.bodega.set(null);
        this.notificador.exito(id ? 'Bodega guardada.' : 'Bodega creada.');
        this.recargarCatalogo();
      },
      error: e => {
        this.guardando.set(false);
        this.erroresBodega.set(this.errorDe(e, 'No pudimos guardar la bodega.'));
      },
    });
  }

  //*********************************************************//
  //****  Arqueo                                           ****//
  //*********************************************************//

  cargarArqueos(): void {
    this.servicio.arqueos().subscribe({
      next: a => {
        this.arqueos.set(a);
        const abierto = a.find(x => x.estado === 'abierto');
        if (abierto && !this.arqueo()) this.abrirVista(abierto.id);
      },
      error: e => this.notificador.error(e, 'No pudimos cargar los arqueos.'),
    });
  }

  abrirVista(id: string): void {
    this.lotesParaAgregar.set(null);
    this.avisoArqueo.set(null);
    this.servicio.arqueo(id).subscribe({ next: a => this.arqueo.set(a), error: e => this.notificador.error(e, 'No pudimos abrir el arqueo.') });
  }

  empezarArqueo(): void {
    const bodegaId = this.bodegaArqueo();
    if (!bodegaId) {
      this.notificador.aviso('Elige la bodega que vas a contar.');
      return;
    }
    this.servicio.abrirArqueo(bodegaId).subscribe({
      next: a => (this.arqueo.set(a), this.cargarArqueos()),
      error: e => this.notificador.error(e, 'No pudimos empezar el arqueo.'),
    });
  }

  contarLinea(l: LineaArqueo, contado: number | null): void {
    const a = this.arqueo();
    if (!a || contado === null || !Number.isInteger(contado) || contado < 0) return;
    this.servicio.contar(a.id, { loteId: l.loteId, contado }).subscribe({ next: v => this.arqueo.set(v), error: e => this.notificador.error(e, 'No pudimos guardar el conteo.') });
  }

  /** Escanear en el arqueo: cada lectura suma lo que trae la presentación al lote del producto en esta bodega. */
  escanearArqueo(e: Event): void {
    e.preventDefault();
    const campo = e.target as HTMLInputElement;
    const texto = campo.value;
    campo.value = '';
    const a = this.arqueo();
    if (!a) return;
    this.avisoArqueo.set(null);
    this.lotesParaAgregar.set(null);
    this.buscarCodigo(texto, p => {
      const lineas = a.lineas.filter(l => l.productoId === p.id);
      if (lineas.length === 1) {
        this.contarLinea(lineas[0], (lineas[0].contado ?? 0) + p.unidadesPorPresentacion);
        return;
      }
      if (lineas.length > 1) {
        this.avisoArqueo.set(`«${p.nombre}» tiene varios lotes en esta bodega: escribe lo contado en la línea de cada lote.`);
        return;
      }
      this.servicio.lotes(p.id).subscribe({
        next: lotes => {
          if (!lotes.length) this.avisoArqueo.set(`«${p.nombre}» nunca ha tenido una entrada. Regístrala en «Registrar» antes de contarlo.`);
          else this.lotesParaAgregar.set({ producto: p, lotes });
        },
        error: () => undefined,
      });
    });
  }

  agregarLote(p: ProductoVista, lote: LoteProducto): void {
    const a = this.arqueo();
    if (!a) return;
    this.lotesParaAgregar.set(null);
    this.servicio.contar(a.id, { loteId: lote.id, contado: p.unidadesPorPresentacion }).subscribe({ next: v => this.arqueo.set(v), error: e => this.notificador.error(e, 'No pudimos guardar el conteo.') });
  }

  /** Aprobar cambia las existencias de cada lote con diferencia: pregunta antes, en rojo si algo se ajusta. */
  aprobarArqueo(): void {
    const a = this.arqueo();
    if (!a) return;
    const lotes = `${a.conDiferencia} ${a.conDiferencia === 1 ? 'lote' : 'lotes'}`;
    confirmar(this.dialogo, {
      titulo: 'Aprobar y ajustar el arqueo',
      mensaje: a.conDiferencia
        ? `Las existencias de ${lotes} pasan a lo que se contó, con un movimiento de ajuste por cada uno. Los lotes que cuadran no cambian. No se puede deshacer: para corregir, se hace otro ajuste.`
        : 'Todo cuadra: no se ajusta ningún lote. El arqueo queda aprobado y ya no se puede editar.',
      detalle: `${a.bodega} · ${a.lineas.length} ${a.lineas.length === 1 ? 'línea contada' : 'líneas contadas'}`,
      textoConfirmar: 'Aprobar y ajustar',
      destructivo: a.conDiferencia > 0,
    }).subscribe(si => {
      if (si) this.enviarAprobacion(a);
    });
  }

  private enviarAprobacion(a: ArqueoVista): void {
    this.servicio.aprobarArqueo(a.id).subscribe({
      next: v => {
        this.arqueo.set(v);
        this.notificador.exito(v.conDiferencia ? `Arqueo aprobado. Se ajustaron ${v.conDiferencia} ${v.conDiferencia === 1 ? 'lote' : 'lotes'}.` : 'Arqueo aprobado. Todo cuadra.');
        this.cargarArqueos();
        this.recargarResumen();
        this.recargarCatalogo();
        this.cargarTodasExistencias();
      },
      error: e => this.notificador.error(e, 'No pudimos aprobar el arqueo.'),
    });
  }

  /** Descartar cierra el conteo sin tocar las existencias: se pierde lo contado. Pide confirmación. */
  descartarArqueo(): void {
    const a = this.arqueo();
    if (!a) return;
    const contadas = a.lineas.length - a.sinContar;
    const datos: DatosConfirmar = {
      titulo: 'Descartar el arqueo',
      mensaje: 'Se pierde lo contado en este arqueo. Las existencias no cambian y el arqueo queda en el historial como descartado.',
      detalle: `${a.bodega} · ${contadas} de ${a.lineas.length} ${a.lineas.length === 1 ? 'línea contada' : 'líneas contadas'}`,
      textoConfirmar: 'Descartar',
      destructivo: true,
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '28rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe(confirmado => {
        if (!confirmado) return;
        this.servicio.descartarArqueo(a.id).subscribe({
          next: v => (this.arqueo.set(v), this.cargarArqueos()),
          error: e => this.notificador.error(e, 'No pudimos descartar el arqueo.'),
        });
      });
  }

  cerrarArqueo(): void {
    this.arqueo.set(null);
    this.lotesParaAgregar.set(null);
    this.avisoArqueo.set(null);
  }

  tipoBodega(t: string): TipoBodega {
    return t as TipoBodega;
  }
}
