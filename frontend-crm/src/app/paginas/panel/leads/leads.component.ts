import {
  Component,
  DestroyRef,
  ElementRef,
  OnInit,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  ESTADOS_LEAD,
  LEADS_POR_PAGINA,
  LLEGADAS_LEAD,
  QUIENES_RESPONDEN,
  claveConsultaLeads,
  diasDesdeLlegada,
  llegoEn,
  type ConsultaLeads,
  type EstadoLead,
  type EstadoSincronizacionVista,
  type LeadConConversacion,
  type LeadVista,
  type LlegadaLead,
  type PaginaLeads,
  type QuienResponde,
  type TarjetaLead,
  type TotalesLeads,
} from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { ConfirmarDialogComponent } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent, type NombreIcono } from '../../../core/shared/components/icono/icono.component';
import { LogoCanalComponent } from '../../../core/shared/components/logo-canal/logo-canal.component';
import { LineasWhatsappComponent } from '../../../core/shared/components/lineas-whatsapp/lineas-whatsapp.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { LeadsService } from '../../../core/shared/services/leads.service';
import { ETIQUETA_RESPONDE, haceCuanto, nombreTratamiento } from '../whatsapp/etiquetas-whatsapp';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { esNoEncontrado } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { ETIQUETA_CANAL, ETIQUETA_ESTADO_LEAD, esCelular, telefonoLegible } from '../../../core/shared/utilidades/formato';
import { ConvertirLeadComponent } from './convertir-lead.component';
import { PasarClienteComponent, type DatosPasarCliente, type ResultadoPasarCliente } from './pasar-cliente.component';
import { FichaLeadComponent, type AccionFichaLead, type DatosFichaLead } from './ficha-lead.component';
import { FormularioLeadComponent } from './formulario-lead.component';
import { AsignarLeadComponent, type DatosAsignarLead, type ResultadoAsignarLead } from './asignar-lead.component';
import { nombreCampana, nombreOrigen } from './origen-lead';
import { VistaRespuestaComponent } from './vista-respuesta/vista-respuesta.component';
import { VistaTemperaturaComponent, type TarjetaPulsada } from './vista-temperatura/vista-temperatura.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/**
 * Las tres vistas de Leads, por `?vista=`. «Por temperatura» y
 * «Por tiempo de respuesta» eran las páginas sueltas «Pipeline» y «Leads por
 * SLA»; sus rutas viejas llevan aquí (`app.routes.ts`). Sin `?vista=`, la lista.
 */
export const VISTAS_LEADS = [
  { valor: 'lista', texto: 'Lista', icono: 'leads' },
  { valor: 'temperatura', texto: 'Por temperatura', icono: 'temperatura' },
  { valor: 'respuesta', texto: 'Por tiempo de respuesta', icono: 'reloj' },
] as const satisfies readonly { valor: string; texto: string; icono: NombreIcono }[];
export type VistaLeads = (typeof VISTAS_LEADS)[number]['valor'];

/**
 * Cuántas tarjetas por página (`LEADS_POR_PAGINA` de los contratos, 12): se
 * reparte sin huecos en 1, 2, 3 y 4 columnas. la página la corta el
 * servidor. Las funciones de «Llegó» también viven allí.
 */
export { LEADS_POR_PAGINA, diasDesdeLlegada, llegoEn };

/**
 * cuánto se espera tras la última tecla de «Buscar» antes de pedir la
 * búsqueda al servidor (una petición por palabra, no por letra).
 */
export const ESPERA_BUSQUEDA_MS = 250;

/** Rótulo de cada pestaña de estado; el Record obliga a cubrir todos los de `ESTADOS_LEAD`. */
const CLAVE_FILTRO_ESTADO: Record<EstadoLead, string> = {
  nuevo: 'LEADS.FILTRO_NUEVOS',
  en_atencion: 'LEADS.FILTRO_EN_ATENCION',
  convertido: 'LEADS.FILTRO_CONVERTIDOS',
  perdido: 'LEADS.FILTRO_PERDIDOS',
};

/** Filtro «Llegó» (los valores, `LLEGADAS_LEAD` de los contratos). `todos` no filtra. */
const ROTULO_LLEGADA: Record<LlegadaLead, string> = { hoy: 'Hoy', '7': 'Últimos 7 días', '30': 'Últimos 30 días', todos: 'Todos' };
export const LLEGADAS = LLEGADAS_LEAD.map(valor => ({ valor, rotulo: ROTULO_LLEGADA[valor] }));
export type Llegada = LlegadaLead;

/**
 * Leads: la puerta de entrada comercial.
 *
 * Tres vistas (`?vista=`): «Lista» (esta, por defecto), «Por
 * temperatura» (`VistaTemperaturaComponent`, el tablero caliente/tibio/frío) y
 * «Por tiempo de respuesta» (`VistaRespuestaComponent`). Las tres se abren con
 * el permiso del módulo (`lead:leer`), igual que su API. Crear, la ficha,
 * convertir, eliminar, la búsqueda y el canal son de aquí y los usa también la
 * vista por temperatura.
 *
 * Se agrupan por estado para que se vea de un vistazo qué falta atender; aquí
 * está el ciclo que el backend ya soporta: crear, convertir, eliminar.
 *
 * «Etapa» es la etapa del pipeline en el que está el lead (antes
 * era el embudo de la conversación de Chatwoot, que sigue en los indicadores):
 * llega en la lista con `lead:leer` y su filtro ofrece las etapas que tienen
 * los leads de la lista, agrupadas por pipeline.
 *
 * Rediseño: la tabla pasa a tarjetas paginadas. En la tabla,
 * «Sin conversación de WhatsApp» ocupaba cuatro columnas y dejaba cabeceras
 * sin dato, y a 1366×768 cabían cinco filas (DIAGNOSTICO-UX). La tarjeta
 * muestra lo mismo —nombre, canal, estado, etapa, tratamiento, quién responde,
 * última actividad y celular— sin depender del ancho de una columna.
 *
 * Filtros (pedido del usuario,: «esos filtros no funcionan»): los
 * de siempre salen de lo que el CRM guarda de cada lead —texto, canal,
 * campaña, cuándo llegó y la etapa del pipeline— y por eso filtran también
 * sin Chatwoot. El de origen se quitó: repetía lo que ya da el
 * canal. Tratamiento y quién responde salen de la conversación: solo se
 * enseñan si la sincronización está activa y algún lead la tiene. Sin «Solo
 * con WhatsApp».
 *
 * La lista va por el mecanismo común (`core/shared/datos/recurso.ts`): la
 * primera vez sale el logo; al volver, lo que había, y se refresca sola.
 *
 * buscar, filtrar, contar, ordenar y paginar lo
 * hace el servidor con las mismas reglas de antes (`filtrarLeads` de los
 * contratos); aquí llegan las 12 tarjetas de la página y los números. Con
 * 20.000 leads la lista de antes pesaba 3,8 MB y no encontraba a los que
 * quedaban fuera de los 5.000 más recientes.
 */
@Component({
  selector: 'app-leads',
  standalone: true,
  imports: [SELECTOR_CRM,
    FormsModule,
    NgTemplateOutlet,
    MatButtonModule,
    MatDialogModule,
    MatTooltipModule,
    RouterLink,
    TranslateModule,
    BadgeEstadoComponent,
    CabeceraPaginaComponent,
    EstadoVacioComponent,
    IconoComponent,
    LogoCanalComponent,
    LineasWhatsappComponent,
    CargandoMarcaComponent,
    AparecerDirective,
    VistaRespuestaComponent,
    VistaTemperaturaComponent,
  ],
  templateUrl: './leads.component.html',
  styleUrl: './leads.component.scss',
})
export class LeadsComponent implements OnInit {
  private traductor = inject(TranslateService);
  private leads = inject(LeadsService);
  private whatsapp = inject(WhatsappService);
  private destruir = inject(DestroyRef);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private ruta = inject(ActivatedRoute);
  private router = inject(Router);
  private almacen = inject(AlmacenDatos);

  /** La consulta de la URL: `?vista=` elige la vista y `?ficha=` abre una ficha. */
  private readonly consulta = toSignal(this.ruta.queryParamMap, { initialValue: this.ruta.snapshot.queryParamMap });

  /**
   * Última ficha pedida por enlace (`?ficha=`, desde Chatwoot o desde la vista
   * por tiempo de respuesta) que ya se abrió: los refrescos de fondo no la
   * vuelven a abrir.
   */
  private fichaAtendida: string | null = null;

  // ── Vistas ────────────────────────────────────────────────────────────────

  /** Las tres vistas se abren con `lead:leer`, el permiso del módulo. */
  readonly vistas = VISTAS_LEADS;

  /** La vista de `?vista=`; si no existe o no se puede abrir, la lista. */
  readonly vista = computed<VistaLeads>(() => {
    const pedida = this.consulta().get('vista');
    return this.vistas.find(opcion => opcion.valor === pedida)?.valor ?? 'lista';
  });

  /** La vista por temperatura, si está a la vista: tras escribir se le pide descartar lo de «Ver más». */
  private readonly vistaTemperatura = viewChild(VistaTemperaturaComponent);

  // ── Filtros ──────────────────────────────────────────────────────────────

  readonly filtro = signal<EstadoLead | 'todos'>('todos');
  /** Lo que hay escrito en «Buscar» (la vista por temperatura lo usa al momento). */
  readonly busqueda = signal('');
  /** Lo buscado cuando se deja de teclear ({@link ESPERA_BUSQUEDA_MS}): es lo que va al servidor. */
  private readonly busquedaEnviada = signal('');
  private esperaBusqueda: ReturnType<typeof setTimeout> | null = null;
  readonly filtroCanal = signal<string>('');
  readonly filtroCampana = signal<string>('');
  readonly filtroLlegada = signal<Llegada>('todos');
  /** Id de la etapa del pipeline; vacío, todas. */
  readonly filtroEtapa = signal<string>('');
  readonly filtroTratamiento = signal<string>('');
  readonly filtroResponde = signal<QuienResponde | ''>('');
  /** la línea de WhatsApp (id de la bandeja de Chatwoot) por la que escribió; vacío, todas. */
  readonly filtroLinea = signal<string>('');

  readonly quienes = QUIENES_RESPONDEN;
  readonly etiquetaResponde = ETIQUETA_RESPONDE;
  readonly llegadas = LLEGADAS;

  readonly puedeCrear = puedeEscribir(this.sesion, 'lead:leer');
  readonly puedeConvertir = puedeEscribir(this.sesion, 'lead:leer');
  readonly puedeEliminar = puedeEscribir(this.sesion, 'lead:eliminar');
  /** asignar o reasignar la asesora desde la lista (módulo Leads; AUDITORÍA solo mira). */
  readonly puedeAsignar = puedeEscribir(this.sesion, 'lead:leer');

  // ── La página, del servidor ─────────────────────────────────────

  readonly porPagina = LEADS_POR_PAGINA;

  /**
   * Página pedida. Vuelve sola a la 1 cuando cambia cualquier filtro: seguir
   * en la página 4 de un resultado que ahora tiene una sola página dejaría la
   * pantalla vacía. Una recarga en segundo plano (llega algo de Chatwoot) no
   * cuenta como filtro: no saca a la persona de la página donde está.
   */
  readonly pagina = linkedSignal<unknown[], number>({
    source: () => [
      this.filtro(),
      this.busquedaEnviada(),
      this.filtroCanal(),
      this.filtroCampana(),
      this.filtroLlegada(),
      this.filtroEtapa(),
      this.filtroTratamiento(),
      this.filtroResponde(),
      this.filtroLinea(),
    ],
    computation: () => 1,
  });

  /** Lo que se pide al servidor: la página y los filtros. El servidor no aplica los que no ofrece (como antes). */
  readonly consultaLeads = computed<ConsultaLeads>(() => ({
    pagina: this.pagina(),
    porPagina: this.porPagina,
    q: this.busquedaEnviada() || undefined,
    estado: this.filtro(),
    canal: this.filtroCanal() || undefined,
    campana: this.filtroCampana() || undefined,
    llegada: this.filtroLlegada(),
    etapa: this.filtroEtapa() || undefined,
    tratamiento: this.filtroTratamiento() || undefined,
    responde: this.filtroResponde() || undefined,
    linea: this.filtroLinea() || undefined,
  }));

  /**
   * la lista sale de `/conversaciones/leads?pagina=…`: el
   * servidor busca (el nombre va cifrado), filtra, cuenta y ordena todos los
   * leads de la cuenta y manda 12. Antes llegaban hasta 5.000 (3,8 MB con
   * 20.000 leads) y se filtraban aquí. Cada combinación de filtros es su
   * clave en la caché (`leads:…`), así que volver atrás es inmediato.
   */
  readonly recursoLeads = recurso(
    () => `leads:conversaciones:${claveConsultaLeads(this.consultaLeads())}`,
    () => this.whatsapp.paginaLeads(this.consultaLeads()),
  );

  /** La última página que llegó: mientras llega la de otra búsqueda o filtro, se sigue viendo la anterior (sin logo). */
  readonly datos = linkedSignal<PaginaLeads | null, PaginaLeads | null>({
    source: () => this.recursoLeads.datos(),
    computation: (nueva, previa) => nueva ?? previa?.value ?? null,
  });

  readonly sincronizacion = computed<EstadoSincronizacionVista | null>(() => this.datos()?.sincronizacion ?? null);
  /** los leads de la cuenta por estado, contados en la base. */
  readonly totales = computed<TotalesLeads | null>(() => this.datos()?.totales ?? null);
  /** La cuenta no tiene ningún lead (no es que los filtros no dejen ver ninguno). */
  readonly cuentaVacia = computed(() => (this.totales()?.todos ?? 0) === 0);
  /** Leads que pasan todos los filtros, también el de estado. */
  readonly total = computed(() => this.datos()?.total ?? 0);
  /** Solo la primera vez: con la lista en caché el refresco va por detrás. */
  readonly cargando = computed(() => this.datos() === null && this.recursoLeads.primeraCarga());
  readonly fallo = computed(() => this.recursoLeads.error() !== null && this.datos() === null);

  /**
   * Opciones del filtro «Etapa»: las etapas en las que hay leads (la API ya
   * manda solo los pipelines que la persona ve), agrupadas por pipeline.
   */
  readonly gruposEtapas = computed(() => this.datos()?.opciones.etapas ?? []);

  /**
   * Tratamiento y quién responde salen de la conversación de Chatwoot. Sin
   * sincronización activa o sin ningún lead con conversación no pueden
   * filtrar nada, así que no se enseñan (y no se aplican).
   */
  readonly hayConversaciones = computed(() => this.datos()?.opciones.hayConversaciones === true);

  /** Canales que tienen leads, en el orden del contrato (`CANALES`). */
  readonly canales = computed<string[]>(() => this.datos()?.opciones.canales ?? []);

  /** Campañas que tienen leads; vacía si ningún lead llegó por una. */
  readonly campanas = computed(() =>
    [...(this.datos()?.opciones.campanas ?? [])].sort((a, b) => nombreCampana(a).localeCompare(nombreCampana(b), 'es')),
  );

  /** las líneas de WhatsApp por las que escribió algún lead, para el filtro «Línea». */
  readonly lineas = computed(() => this.datos()?.opciones.lineas ?? []);

  /** Tratamientos que aparecen en las conversaciones, para el filtro. */
  readonly tratamientos = computed(() =>
    [...(this.datos()?.opciones.tratamientos ?? [])].sort((a, b) => nombreTratamiento(a).localeCompare(nombreTratamiento(b))),
  );

  /** Conteo por estado para las pestañas: con los demás filtros puestos (sin ninguno, los totales de la base). */
  readonly conteos = computed(() => {
    const conteos = this.datos()?.conteos;
    const conteo = { todos: conteos?.todos ?? 0 } as Record<EstadoLead | 'todos', number>;
    for (const estado of ESTADOS_LEAD) conteo[estado] = conteos?.porEstado[estado] ?? 0;
    return conteo;
  });

  /** Las tarjetas de esta página. */
  readonly enPagina = computed<LeadConConversacion[]>(() => this.datos()?.items ?? []);

  readonly hayFiltros = computed(() =>
    Boolean(
      this.busqueda() ||
        this.filtroCanal() ||
        this.filtroCampana() ||
        this.filtroLlegada() !== 'todos' ||
        this.filtroEtapa() ||
        this.filtroTratamiento() ||
        this.filtroResponde() ||
        this.filtroLinea(),
    ),
  );

  /**
   * En el celular los filtros (menos el buscador) van plegados detrás de «Filtrar»: abiertos ocupaban toda la primera
   * pantalla y el primer lead salía después de bajar. En pantallas anchas siempre se ven (lo decide el CSS).
   */
  readonly filtrosAbiertos = signal(false);

  /** Cuántos filtros plegados tienen valor, para el botón «Filtrar (2)». */
  readonly filtrosActivos = computed(
    () =>
      [
        this.filtroCanal(),
        this.filtroCampana(),
        this.filtroLlegada() !== 'todos',
        this.filtroEtapa(),
        this.filtroTratamiento(),
        this.filtroResponde(),
        this.filtroLinea(),
        this.filtro() !== 'todos',
      ].filter(Boolean).length,
  );

  /** La ficha del cliente en que se convirtió el lead: con el módulo Clientes. */
  readonly puedeVerClientes = this.sesion.puede('cliente:leer');

  /** Los filtros que comparte la vista por temperatura: búsqueda y canal. */
  readonly hayFiltrosComunes = computed(() => Boolean(this.busqueda() || this.filtroCanal()));

  /** En la vista por temperatura la tarjeta no trae lo que escribió el lead. */
  readonly ayudaBusqueda = computed(() => (this.vista() === 'lista' ? 'Nombre, celular o lo que escribió' : 'Nombre o celular'));

  /** Pestañas de estado: «Todos» y luego los estados del contrato, en su orden. */
  readonly filtros: { valor: EstadoLead | 'todos'; clave: string }[] = [
    { valor: 'todos', clave: 'LEADS.FILTRO_TODOS' },
    ...ESTADOS_LEAD.map(estado => ({ valor: estado, clave: CLAVE_FILTRO_ESTADO[estado] })),
  ];

  // ── Paginado ──────────────────────────────────────────────────────────────

  readonly totalPaginas = computed(() => Math.max(1, Math.ceil(this.total() / this.porPagina)));

  /** La página que se ve (la que devolvió el servidor: si la lista se acortó, la última que existe). */
  readonly paginaActual = computed(() => Math.min(Math.max(1, this.datos()?.pagina ?? this.pagina()), this.totalPaginas()));

  /** «13–24 de 57». */
  readonly rango = computed(() => {
    const total = this.total();
    const desde = total === 0 ? 0 : (this.paginaActual() - 1) * this.porPagina + 1;
    return { desde, hasta: desde === 0 ? 0 : desde + this.enPagina().length - 1, total };
  });

  /**
   * Números de página a mostrar, con `null` donde va «…»: la primera, la
   * última y las vecinas de la actual. Con 7 o menos se muestran todas.
   */
  readonly paginasVisibles = computed<(number | null)[]>(() => {
    const total = this.totalPaginas();
    const actual = this.paginaActual();
    if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
    const lista: (number | null)[] = [1];
    const desde = Math.max(2, Math.min(actual - 1, total - 4));
    const hasta = Math.min(total - 1, Math.max(actual + 1, 5));
    if (desde > 2) lista.push(null);
    for (let n = desde; n <= hasta; n++) lista.push(n);
    if (hasta < total - 1) lista.push(null);
    lista.push(total);
    return lista;
  });

  private readonly lista = viewChild<ElementRef<HTMLElement>>('lista');

  constructor() {
    // El enlace `?ficha=` (desde Chatwoot o desde la vista por tiempo de
    // respuesta) abre la ficha en cuanto llega la lista, una sola vez: los
    // refrescos de fondo no la vuelven a abrir. Después se quita de la URL,
    // así que pulsar otra vez el mismo enlace la vuelve a abrir.
    effect(() => {
      const pedida = this.consulta().get('ficha');
      if (!pedida) {
        this.fichaAtendida = null;
        return;
      }
      if (this.datos() === null) return;
      untracked(() => {
        if (pedida === this.fichaAtendida) return;
        this.fichaAtendida = pedida;
        // la lista llega por páginas; el lead pedido puede no estar en esta. Se pide él solo (`?id=`).
        const enEsta = this.enPagina().find(item => item.id === pedida);
        if (enEsta) this.abrirFicha(enEsta);
        else {
          // Si no llega (no está entre los que esta persona ve, o ya no existe), se dice; nunca se queda en silencio.
          this.whatsapp.paginaLeads({ id: pedida }).subscribe({
            next: respuesta => {
              const lead = respuesta.items[0];
              if (lead) this.abrirFicha(lead);
              else this.notificador.aviso(this.txt('APP.FICHA_NO_DISPONIBLE.LEAD'));
            },
            error: (error: unknown) =>
              esNoEncontrado(error)
                ? this.notificador.aviso(this.txt('APP.FICHA_NO_DISPONIBLE.LEAD'))
                : this.notificador.error(error, this.txt('LEADS.ERROR_ABRIR_FICHA')),
          });
        }
        void this.router.navigate([], {
          relativeTo: this.ruta,
          queryParams: { ficha: null },
          queryParamsHandling: 'merge',
          replaceUrl: true,
        });
      });
    });
  }

  ngOnInit(): void {
    // Casi en tiempo real (cada 15 s mira la versión de la sincronización):
    // cuando Chatwoot trae algo nuevo, la lista se rehace sin esperar al
    // refresco de 60 s y sin parpadeo. No pide la lista si nada cambió.
    this.whatsapp.cambios(this.destruir).subscribe(() => this.almacen.invalidar('leads'));
    this.destruir.onDestroy(() => {
      if (this.esperaBusqueda !== null) clearTimeout(this.esperaBusqueda);
    });
  }

  /**
   * Tras crear, convertir, eliminar o lo que cambie la ficha: la lista, las
   * vistas por temperatura y por tiempo de respuesta y lo que el Dashboard
   * cuenta de leads. Lo de «Ver más» de la vista por temperatura se descarta:
   * pudo cambiar de columna o dejar de existir.
   */
  private refrescarTrasCambio(...otros: string[]): void {
    this.vistaTemperatura()?.descartarExtras();
    this.almacen.invalidar('leads', 'scoring', 'panel', ...otros);
  }

  /** «Llegó» viene del select como texto: solo se aceptan los valores de `LLEGADAS`. */
  elegirLlegada(valor: string): void {
    const opcion = LLEGADAS.find(llegada => llegada.valor === valor);
    this.filtroLlegada.set(opcion?.valor ?? 'todos');
  }

  /** Pulsar el canal ya elegido lo quita (botones de alternar). */
  alternarCanal(canal: string): void {
    this.filtroCanal.set(this.filtroCanal() === canal ? '' : canal);
  }

  etiquetaCanal(canal: string): string {
    return ETIQUETA_CANAL[canal] ?? canal;
  }

  irAPagina(numero: number): void {
    const destino = Math.min(Math.max(1, numero), this.totalPaginas());
    if (destino === this.paginaActual()) return;
    this.pagina.set(destino);
    // Si la persona bajó hasta los controles, la página nueva empieza arriba:
    // se lleva el inicio de la lista a la vista. El foco se queda en el botón
    // pulsado, para poder seguir pasando páginas con el teclado.
    const lista = this.lista()?.nativeElement;
    if (!lista || typeof lista.scrollIntoView !== 'function') return;
    const marco = contenedorConScroll(lista);
    const tope = marco ? marco.getBoundingClientRect().top : 0;
    if (lista.getBoundingClientRect().top < tope) lista.scrollIntoView({ block: 'start' });
  }

  /** «Buscar»: se escribe al momento y se pide al servidor cuando se deja de teclear. */
  buscar(texto: string): void {
    this.busqueda.set(texto);
    if (this.esperaBusqueda !== null) clearTimeout(this.esperaBusqueda);
    this.esperaBusqueda = setTimeout(() => {
      this.esperaBusqueda = null;
      this.busquedaEnviada.set(texto.trim());
    }, ESPERA_BUSQUEDA_MS);
  }

  /** «Quitar filtros»: todos menos el estado, que tiene su propia pestaña «Todos». */
  limpiarFiltros(): void {
    if (this.esperaBusqueda !== null) clearTimeout(this.esperaBusqueda);
    this.esperaBusqueda = null;
    this.busqueda.set('');
    this.busquedaEnviada.set('');
    this.filtroCanal.set('');
    this.filtroCampana.set('');
    this.filtroLlegada.set('todos');
    this.filtroEtapa.set('');
    this.filtroTratamiento.set('');
    this.filtroResponde.set('');
    this.filtroLinea.set('');
  }

  tratamiento(id: string | null | undefined): string {
    return nombreTratamiento(id);
  }

  hace(iso: string | null | undefined): string {
    return haceCuanto(iso);
  }

  contar(valor: EstadoLead | 'todos'): number {
    return this.conteos()[valor] ?? 0;
  }

  /** Rótulo legible de `utmOrigen`; lo desconocido, tal cual. */
  origen(valor: string): string {
    return nombreOrigen(valor);
  }

  /**
   * Por dónde llegó, coherente con el canal de la tarjeta: «WhatsApp» o «WhatsApp · Anuncios de Meta». «Orgánico»
   * (sin campaña) no se dice: junto al logo de WhatsApp se leía como un canal distinto.
   */
  origenTarjeta(lead: Pick<LeadVista, 'canal' | 'utmOrigen'>): string {
    const canal = this.etiquetaCanal(lead.canal);
    if (!lead.utmOrigen || lead.utmOrigen === 'organico') return canal;
    const origen = nombreOrigen(lead.utmOrigen);
    return origen.toLowerCase() === canal.toLowerCase() ? canal : `${canal} · ${origen}`;
  }

  campana(valor: string | null): string {
    return nombreCampana(valor);
  }

  telefono(valor: string): string {
    return telefonoLegible(valor);
  }

  /** el lead no tiene celular (llegó por Instagram o Facebook; su «teléfono» es `chatwoot:<id>`). */
  sinCelular(valor: string): boolean {
    return !esCelular(valor);
  }
  etiquetaEstado(estado: string): string {
    return ETIQUETA_ESTADO_LEAD[estado] ?? estado;
  }

  crear(): void {
    // 40rem: nombre y celular caben lado a lado y los cinco canales en una
    // fila. En el celular el diálogo ocupa casi todo el ancho.
    const referencia = this.dialogo.open(FormularioLeadComponent, {
      width: '40rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe(resultado => {
      if (resultado) this.refrescarTrasCambio();
    });
  }

  /**
   * Clic en cualquier parte de la tarjeta: abre la ficha, salvo que la persona
   * esté seleccionando texto (copiar el celular no debe abrir nada). Con
   * teclado se usa el botón «Ver ficha»: la tarjeta no es un control.
   */
  alPulsarTarjeta(lead: LeadVista): void {
    const seleccion = typeof window.getSelection === 'function' ? (window.getSelection()?.toString() ?? '') : '';
    if (seleccion) return;
    this.abrirFicha(lead);
  }

  verFicha(lead: LeadVista, evento: Event): void {
    // Sin esto, el clic llegaría también a la tarjeta y la ficha se abriría dos veces.
    evento.stopPropagation();
    this.abrirFicha(lead);
  }

  /** Una tarjeta de la vista por temperatura: la misma ficha, en modo pipeline. */
  abrirTarjeta(pulsada: TarjetaPulsada): void {
    this.abrirFicha(pulsada.lead, pulsada.tarjeta);
  }

  /**
   * Ficha del lead en panel lateral.
   *
   * Las filas no llevaban a ninguna parte: se veía el nombre y el teléfono, y
   * para saber algo más había que adivinarlo.
   *
   * Con `tarjeta` (desde la vista por temperatura) la ficha va en modo
   * pipeline: el porqué del orden, cambiar la temperatura con motivo, «Ya le
   * respondí», convertir y eliminar. Convertir y eliminar los resuelve Leads,
   * con los mismos diálogos de la lista.
   */
  abrirFicha(lead: LeadVista, tarjeta?: TarjetaLead): void {
    const datos: DatosFichaLead = tarjeta
      ? { lead, puedeConvertir: this.puedeConvertir, pipeline: { tarjeta } }
      : { lead, puedeConvertir: this.puedeConvertir };
    const referencia = this.dialogo.open<FichaLeadComponent, DatosFichaLead, AccionFichaLead>(FichaLeadComponent, {
      data: datos,
      panelClass: 'crm-panel-lateral',
      position: { right: '0', top: '0' },
      height: '100%',
      width: '38rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe(accion => {
      if (accion === 'convertir') this.convertir(lead);
      else if (accion === 'pasar_cliente') this.pasarCliente(lead);
      else if (accion === 'eliminar') this.eliminar(lead);
      // Cambió la temperatura o se marcó «Ya le respondí» desde la ficha.
      else if (accion === 'actualizado') this.refrescarTrasCambio('clientes');
    });
  }

  /**
   * Convertir pide la ficha mínima del cliente porque sin documento no habrá
   * cita. El backend reutiliza el cliente si el teléfono ya existe,
   * así que convertir nunca duplica una ficha.
   */
  convertir(lead: LeadVista, evento?: Event): void {
    // Sin esto, pulsar «Convertir» abriría también la ficha de la tarjeta.
    evento?.stopPropagation();
    const referencia = this.dialogo.open(ConvertirLeadComponent, {
      data: { lead },
      width: '42rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe(resultado => {
      // Convertir crea (o reutiliza) un cliente: también cambia esa lista.
      if (resultado) this.refrescarTrasCambio('clientes');
    });
  }

  /**
   * «Pasar a cliente» con los datos que ya tiene el lead. Si le faltan datos y se elige completarlos,
   * el diálogo de «Convertir» de siempre.
   */
  pasarCliente(lead: LeadVista): void {
    this.dialogo
      .open<PasarClienteComponent, DatosPasarCliente, ResultadoPasarCliente>(PasarClienteComponent, {
        data: { lead },
        width: '34rem',
        maxWidth: '96vw',
        autoFocus: 'dialog',
      })
      .afterClosed()
      .subscribe(resultado => {
        if (resultado === 'convertir') this.convertir(lead);
        else if (resultado) this.refrescarTrasCambio('clientes');
      });
  }

  /** la asesora del lead; con conversación, se asigna también en Chatwoot (lo decide el servidor). */
  asignar(lead: LeadVista & { conversacion?: unknown }, evento?: Event): void {
    evento?.stopPropagation();
    this.dialogo
      .open<AsignarLeadComponent, DatosAsignarLead, ResultadoAsignarLead>(AsignarLeadComponent, {
        data: {
          lead: { id: lead.id, nombre: lead.nombre, asignadoA: lead.asignadoA ?? null },
          conConversacion: lead.conversacion !== undefined && lead.conversacion !== null,
        },
        width: '28rem',
        maxWidth: '94vw',
      })
      .afterClosed()
      .subscribe(resultado => {
        if (resultado) this.refrescarTrasCambio();
      });
  }

  eliminar(lead: LeadVista, evento?: Event): void {
    evento?.stopPropagation();
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: this.txt('LEADS.ELIMINAR_TITULO'),
        mensaje: this.txt('LEADS.ELIMINAR_MENSAJE'),
        detalle: `${lead.nombre} · ${this.telefono(lead.telefono)}`,
        textoConfirmar: this.txt('APP.ELIMINAR'),
        destructivo: true,
      },
      width: '28rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (!confirmado) return;
      this.leads.eliminar(lead.id).subscribe({
        next: () => {
          this.notificador.exito(this.txt('LEADS.ELIMINADO'));
          this.refrescarTrasCambio();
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

/**
 * Primer ancestro que se desplaza. La ventana del panel no scrollea (lo hace
 * el contenido, bajo la cabecera fija), así que «la lista quedó arriba, fuera
 * de la vista» se mide contra ese contenedor y no contra la ventana.
 */
function contenedorConScroll(elemento: HTMLElement): HTMLElement | null {
  for (let padre = elemento.parentElement; padre; padre = padre.parentElement) {
    const { overflowY } = getComputedStyle(padre);
    if (overflowY === 'auto' || overflowY === 'scroll') return padre;
  }
  return null;
}
