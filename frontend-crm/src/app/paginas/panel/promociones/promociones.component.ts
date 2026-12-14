import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import type { Observable } from 'rxjs';
import {
  ACCIONES_PROMOCIONES,
  ALCANCES_PROMOCION,
  AYUDA_PROMOCION,
  TEXTO_PROMOCION_POR_CONFIRMAR,
  CODIGO_PROMOCION_MAX,
  DESCRIPCION_PROMOCION_MAX,
  MENCIONES_PROMOCION,
  NOMBRE_ALCANCE_PROMOCION,
  NOMBRE_MENCION_PROMOCION,
  NOMBRE_PUBLICO_PROMOCION,
  PUBLICOS_PROMOCION,
  alcanceEnPalabras,
  codigosEnDescripcion,
  descripcionPareceReglaOCodigo,
  descripcionSinCodigos,
  ejemploPromocion,
  esFechaValida,
  fechaBogota as hoyDelNegocio,
  textoPromocionParaIA,
  validarEntradaPromocion,
  vistaPreviaPromocion,
  type AccionPromociones,
  type AlcancePromocion,
  type ConfiguracionPromociones,
  type DetalleCampo,
  type EntradaPromocion,
  type EstadoPromocion,
  type ListaPromociones,
  type MencionPromocion,
  type PersonasPromocion,
  type PromocionVista,
  type PublicoPromocion,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { BienvenidaAnuncioComponent } from './bienvenida-anuncio.component';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { fechaNegocio, desfaseNegocio } from '../../../core/shared/utilidades/formato';
import { PromocionesService } from './promociones.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

export const NOMBRE_ESTADO_PROMOCION: Record<EstadoPromocion, string> = {
  vigente: 'Vigente',
  programada: 'Programada',
  terminada: 'Terminada',
  apagada: 'Apagada',
};

const ESTADOS: readonly EstadoPromocion[] = ['vigente', 'programada', 'terminada', 'apagada'];

interface Formulario extends EntradaPromocion {
  id: string | null;
  /** el código (vacío: sin código). */
  codigo: string;
}

type ServicioOpcion = ConfiguracionPromociones['servicios'][number];

/** lo que se muestra en la lista en lugar del código (nunca el código, tampoco a la administración). */
export const CODIGO_TAPADO = '••••••';

/**
 * Lo que el panel deja hacer: cada acción con el permiso de `ACCIONES_PROMOCIONES` (el mismo que pide la guardia del
 * backend) y, para lo que cambia algo, sin ser de solo consulta (`puedeEscribir`). Así el panel esconde justo lo que el
 * backend responde con 403. Pura salvo la sesión.
 */
export function accionesPermitidas(sesion: Parameters<typeof puedeEscribir>[0]): Record<AccionPromociones, boolean> {
  return {
    ver: sesion.puede(ACCIONES_PROMOCIONES.ver),
    crear: puedeEscribir(sesion, ACCIONES_PROMOCIONES.crear),
    editar: puedeEscribir(sesion, ACCIONES_PROMOCIONES.editar),
    encender: puedeEscribir(sesion, ACCIONES_PROMOCIONES.encender),
    borrar: puedeEscribir(sesion, ACCIONES_PROMOCIONES.borrar),
  };
}

/**
 * «Promociones». El negocio crea, edita, enciende, apaga y borra sus promociones, y dice
 * en palabras sencillas a qué aplican, para quién son y cuándo las menciona la IA; cada campo tiene su ayuda (?). Antes de
 * guardar ve «Así la verá la IA», «Así respondería» (un ejemplo armado con los campos, sin llamar a ningún modelo) y a
 * cuántas personas les aparece hoy. Quién puede qué: `accionesPermitidas` (Gestión del negocio y Supervisión cambian;
 * asesoría, recepción y Auditoría solo ven). Estilo de las secciones de «Inteligencia artificial».
 */
/** «Cómo se usa» de Promociones, en cuatro pasos (crear, qué ve la IA, encender, avisar). */
export const PASOS_PROMOCIONES: readonly string[] = [
  'Pulsa «Nueva promoción» y elige a qué aplica, para quién es y sus fechas.',
  'Escribe la descripción: es lo único que la IA dirá de la oferta.',
  'Déjala encendida y guarda. Empieza sola en su fecha de inicio y termina sola al pasar su fecha final.',
  'Para avisar a un grupo de clientes por WhatsApp, crea una campaña en «Campañas».',
];

@Component({
  selector: 'app-promociones',
  standalone: true,
  imports: [SELECTOR_CRM, AyudaComponent, BienvenidaAnuncioComponent, CabeceraPaginaComponent, CargandoMarcaComponent, EstadoVacioComponent, IconoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './promociones.component.scss',
  templateUrl: './promociones.component.html',
})
export class PromocionesComponent {
  private servicioInterno = inject(PromocionesService);
  private sesion = inject(SesionService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);

  readonly estados = ESTADOS;
  readonly nombreEstado = NOMBRE_ESTADO_PROMOCION;
  readonly maximo = DESCRIPCION_PROMOCION_MAX;
  readonly maximoCodigo = CODIGO_PROMOCION_MAX + 8;
  readonly codigoTapado = CODIGO_TAPADO;
  readonly ayuda = AYUDA_PROMOCION;
  /** el módulo con el que se confunde. */
  readonly enlaces = [{ texto: 'Ir a «Campañas»', ruta: '/panel/campanas' }] as const;
  /** «Cómo se usa», a la vista. */
  readonly pasos = PASOS_PROMOCIONES;
  readonly textoPorConfirmar = TEXTO_PROMOCION_POR_CONFIRMAR;
  readonly alcances = ALCANCES_PROMOCION;
  readonly publicos = PUBLICOS_PROMOCION;
  readonly menciones = MENCIONES_PROMOCION;
  readonly nombreAlcance = NOMBRE_ALCANCE_PROMOCION;
  readonly nombrePublico = NOMBRE_PUBLICO_PROMOCION;
  readonly nombreMencion = NOMBRE_MENCION_PROMOCION;
  readonly puede = accionesPermitidas(this.sesion);
  /** Hay algo que esta persona pueda cambiar (si no, el aviso de solo consulta). */
  readonly puedeAdministrar = this.puede.crear || this.puede.editar || this.puede.encender || this.puede.borrar;

  readonly items = signal<PromocionVista[]>([]);
  readonly servicios = signal<ServicioOpcion[]>([]);
  readonly categorias = signal<string[]>([]);
  readonly personas = signal<PersonasPromocion | null>(null);
  readonly hoy = signal(hoyDelNegocio());
  readonly cargando = signal(true);
  readonly errorCarga = signal<string | null>(null);
  readonly filtro = signal<EstadoPromocion | ''>('');
  readonly formulario = signal<Formulario | null>(null);
  readonly errores = signal<Record<string, string>>({});
  readonly guardando = signal(false);
  readonly cambiando = signal<string | null>(null);
  /** El borrado pide confirmar en el mismo editor (un clic de más, sin ventanas). */
  readonly borrando = signal(false);

  /**
   * el aviso del editor: la descripción parece traer reglas para la IA («IA», «debe», «nunca») o un código. Las reglas
   * no se toman como órdenes y el código va en su campo (`descripcionPareceReglaOCodigo`, del contrato).
   */
  readonly avisoDescripcion = computed(() => {
    const f = this.formulario();
    return f ? descripcionPareceReglaOCodigo(f.descripcion, f.codigo) : false;
  });
  /** la descripción trae un código y el campo está vacío: que lo pase al campo. */
  readonly codigoSinCampo = computed(() => {
    const f = this.formulario();
    return f ? !f.codigo.trim() && codigosEnDescripcion(f.descripcion).length > 0 : false;
  });

  /**
   * la vista previa del editor, con las mismas funciones del contrato que usan el CRM y el agente: a quién le
   * aparece hoy (`vistaPreviaPromocion`, que llama a `elegibilidadPromocion`), la línea que recibe la IA
   * (`textoPromocionParaIA`) y un ejemplo de respuesta (`ejemploPromocion`).
   */
  readonly vistaPrevia = computed(() => {
    const f = this.formulario();
    if (!f) return null;
    const catalogo = this.servicios().map(p => ({ id: p.id, nombre: p.nombre, categoria: p.categoria ?? '', activo: true }));
    const tapada = descripcionSinCodigos(f.descripcion, f.codigo);
    const conCodigo = Boolean(f.codigo.trim()) || tapada.codigos.length > 0;
    const fechas = esFechaValida(f.inicio) && esFechaValida(f.fin) && f.fin >= f.inicio;
    const elegible = { alcance: f.alcance, servicioId: f.servicioId, servicioIds: f.servicioIds, categorias: f.categorias, publico: f.publico, mencion: f.mencion, inicio: f.inicio, fin: f.fin, habilitada: f.habilitada };
    const aparece = fechas ? vistaPreviaPromocion(elegible, this.hoy(), catalogo, this.personas() ?? { clientes: 0, nuevas: 0 }, conCodigo) : null;
    const servicios = aparece?.servicios ?? [];
    const unoSolo = f.alcance === 'servicio' ? (this.servicios().find(p => p.id === f.servicioId)?.nombre ?? null) : null;
    const completa = fechas && tapada.descripcion.trim().length > 0 && (f.alcance === 'catalogo' || servicios.length > 0);
    const linea = completa
      ? textoPromocionParaIA({
          servicio: alcanceEnPalabras(f, servicios, unoSolo),
          servicios,
          alcance: f.alcance,
          categorias: f.categorias,
          inicio: f.inicio,
          fin: f.fin,
          descripcion: tapada.descripcion,
          requiereCodigo: conCodigo,
          ofrecer: f.mencion === 'puede_ofrecer',
        })
      : null;
    const ejemplo = ejemploPromocion({ servicios, alcance: f.alcance, inicio: f.inicio, fin: f.fin, descripcion: f.descripcion, codigo: f.codigo, publico: f.publico, mencion: f.mencion });
    return { aparece, linea, ejemplo };
  });

  readonly visibles = computed(() => (this.filtro() ? this.items().filter(p => p.estado === this.filtro()) : this.items()));
  readonly conteo = computed(() => {
    const c: Record<EstadoPromocion, number> = { vigente: 0, programada: 0, terminada: 0, apagada: 0 };
    for (const p of this.items()) c[p.estado] += 1;
    return c;
  });

  constructor() {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    // La configuración (con los servicios, las categorías y cuántas personas hay) la pide el backend con «editar».
    const peticion: Observable<ListaPromociones & Partial<Omit<ConfiguracionPromociones, keyof ListaPromociones>>> = this.puede.editar
      ? this.servicioInterno.configuracion()
      : this.servicioInterno.listar();
    peticion.subscribe({
      next: r => {
        this.items.set(r.items);
        this.servicios.set(r.servicios ?? []);
        this.categorias.set(r.categorias ?? []);
        this.personas.set(r.personas ?? null);
        if (r.hoy) this.hoy.set(r.hoy);
        this.cargando.set(false);
        this.errorCarga.set(null);
      },
      error: (e: unknown) => {
        this.cargando.set(false);
        this.errorCarga.set(esErrorApi(e) ? e.mensaje : 'No pudimos cargar las promociones.');
      },
    });
  }

  /** la descripción en la lista, con el código tapado (también para la administración; en el editor va tal cual). */
  descripcionEnLista(p: PromocionVista): string {
    return p.conCodigo ? descripcionSinCodigos(p.descripcion, p.codigo).descripcion : p.descripcion;
  }

  fecha(dia: string): string {
    return fechaNegocio(`${dia}T12:00:00${desfaseNegocio(dia, '12:00')}`);
  }

  /** Para quién es y cuándo la menciona, en la lista (sin jerga). */
  resumenPublico(p: PromocionVista): string {
    const publico = NOMBRE_PUBLICO_PROMOCION[p.publico ?? 'todos'];
    return `${publico} · ${p.mencion === 'puede_ofrecer' ? 'La IA la puede ofrecer' : 'Solo si preguntan'}`;
  }

  nueva(): void {
    if (!this.puede.crear) return;
    this.errores.set({});
    this.formulario.set({
      id: null,
      alcance: 'servicio',
      servicioId: '',
      servicioIds: [],
      categorias: [],
      publico: 'todos',
      mencion: 'si_pregunta',
      inicio: '',
      fin: '',
      descripcion: '',
      habilitada: true,
      codigo: '',
    });
  }

  editar(p: PromocionVista): void {
    if (!this.puede.editar) return;
    this.errores.set({});
    this.formulario.set({
      id: p.id,
      alcance: p.alcance ?? 'servicio',
      servicioId: p.servicioId ?? '',
      servicioIds: [...(p.servicioIds ?? [])],
      categorias: [...(p.categorias ?? [])],
      publico: p.publico ?? 'todos',
      mencion: p.mencion ?? 'si_pregunta',
      inicio: p.inicio,
      fin: p.fin,
      descripcion: p.descripcion,
      habilitada: p.habilitada,
      codigo: p.codigo ?? '',
    });
  }

  cerrar(): void {
    this.formulario.set(null);
    this.errores.set({});
  }

  campo(cambio: Partial<Formulario>): void {
    const f = this.formulario();
    if (f) this.formulario.set({ ...f, ...cambio });
  }

  elegirAlcance(alcance: AlcancePromocion): void {
    this.campo({ alcance });
  }
  elegirPublico(publico: PublicoPromocion): void {
    this.campo({ publico });
  }
  elegirMencion(mencion: MencionPromocion): void {
    this.campo({ mencion });
  }

  /** Marca o desmarca un servicio («Varios»). */
  alternarServicio(id: string): void {
    const f = this.formulario();
    if (!f) return;
    this.campo({ servicioIds: f.servicioIds.includes(id) ? f.servicioIds.filter(x => x !== id) : [...f.servicioIds, id] });
  }

  /** Marca o desmarca una categoría. */
  alternarCategoria(nombre: string): void {
    const f = this.formulario();
    if (!f) return;
    this.campo({ categorias: f.categorias.includes(nombre) ? f.categorias.filter(x => x !== nombre) : [...f.categorias, nombre] });
  }

  /** Si el servicio de la promoción ya no está activo en el catálogo, sigue en la lista para no perderlo. */
  opciones(): { id: string; nombre: string }[] {
    const f = this.formulario();
    const lista = this.servicios();
    if (!f?.servicioId || lista.some(p => p.id === f.servicioId)) return lista;
    const actual = this.items().find(p => p.servicioId === f.servicioId);
    return actual ? [...lista, { id: f.servicioId, nombre: `${actual.servicio} (inactivo)` }] : lista;
  }

  /** Lo que se manda: solo lo del alcance elegido (los demás campos de alcance van vacíos). */
  private entrada(f: Formulario): Record<string, unknown> {
    return {
      alcance: f.alcance,
      servicioId: f.alcance === 'servicio' ? f.servicioId : null,
      servicioIds: f.alcance === 'servicios' ? f.servicioIds : [],
      categorias: f.alcance === 'categorias' ? f.categorias : [],
      publico: f.publico,
      mencion: f.mencion,
      inicio: f.inicio,
      fin: f.fin,
      descripcion: f.descripcion,
      habilitada: f.habilitada,
      codigo: f.codigo,
    };
  }

  guardar(): void {
    const f = this.formulario();
    if (!f || this.guardando() || !(f.id ? this.puede.editar : this.puede.crear)) return;
    const { valor, detalles } = validarEntradaPromocion(this.entrada(f));
    if (!valor) {
      this.errores.set(porCampo(detalles));
      return;
    }
    this.guardando.set(true);
    const peticion = f.id ? this.servicioInterno.editar(f.id, valor) : this.servicioInterno.crear(valor);
    peticion.subscribe({
      next: guardada => {
        this.guardando.set(false);
        this.items.set(f.id ? this.items().map(p => (p.id === guardada.id ? guardada : p)) : [guardada, ...this.items()]);
        this.cerrar();
        this.notificador.exito(f.id ? 'Promoción guardada.' : 'Promoción creada.');
      },
      error: (e: unknown) => {
        this.guardando.set(false);
        if (esErrorApi(e) && e.detalles.length) this.errores.set(porCampo(e.detalles));
        else this.notificador.error(e, 'No pudimos guardar la promoción.');
      },
    });
  }

  /** Borrar: pide confirmación (no se puede deshacer); apagarla es la alternativa que se ofrece. */
  borrar(): void {
    const f = this.formulario();
    if (!f?.id || !this.puede.borrar || this.borrando()) return;
    const id = f.id;
    confirmar(this.dialogo, {
      titulo: 'Borrar la promoción',
      mensaje: 'La IA deja de conocerla y no se puede deshacer. Si solo quieres pausarla, apágala. Las conversaciones donde ya se mencionó no cambian.',
      detalle: `${f.descripcion.trim() || 'Promoción sin descripción'} · ${this.fecha(f.inicio)} a ${this.fecha(f.fin)}`,
      textoConfirmar: 'Borrar',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.borrarConfirmada(id);
    });
  }

  private borrarConfirmada(id: string): void {
    this.borrando.set(true);
    this.servicioInterno.borrar(id).subscribe({
      next: () => {
        this.borrando.set(false);
        this.items.set(this.items().filter(p => p.id !== id));
        this.cerrar();
        this.notificador.exito('Promoción borrada.');
      },
      error: (e: unknown) => {
        this.borrando.set(false);
            this.notificador.error(e, 'No pudimos borrar la promoción.');
      },
    });
  }

  interruptor(p: PromocionVista): void {
    if (!this.puede.encender || this.cambiando()) return;
    this.cambiando.set(p.id);
    this.servicioInterno.interruptor(p.id, !p.habilitada).subscribe({
      next: nueva => {
        this.cambiando.set(null);
        this.items.set(this.items().map(x => (x.id === nueva.id ? nueva : x)));
        this.notificador.exito(nueva.habilitada ? 'Promoción encendida.' : 'Promoción apagada.');
      },
      error: (e: unknown) => {
        this.cambiando.set(null);
        this.notificador.error(e, 'No pudimos cambiar la promoción.');
      },
    });
  }
}

function porCampo(detalles: readonly DetalleCampo[]): Record<string, string> {
  const salida: Record<string, string> = {};
  for (const d of detalles) if (!salida[d.campo]) salida[d.campo] = d.mensaje;
  return salida;
}
