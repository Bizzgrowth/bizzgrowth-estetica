import { A11yModule } from '@angular/cdk/a11y';
import { Component, DestroyRef, ElementRef, HostListener, afterNextRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import {
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationStart,
  RouteConfigLoadStart,
  Router,
  RouterModule,
} from '@angular/router';
import { filter, map } from 'rxjs';
import { MatTooltipModule } from '@angular/material/tooltip';
import { TranslateModule } from '@ngx-translate/core';
import { PERMISO_CONEXIONES, PERMISO_ETIQUETAS, PERMISO_PIPELINE, type CodigoPermiso } from '@bizzgrowth-crm/contratos';
import { BienvenidaComponent } from '../../shared/components/bienvenida/bienvenida.component';
import { animarEntrada } from '../../shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../shared/components/cargando-marca/cargando-marca.component';
import { AvisoMfaComponent } from '../aviso-mfa/aviso-mfa.component';
import { HeaderComponent, type Miga, type SaludoCabecera } from '../header/header.component';
import { MenuUsuarioComponent } from '../menu-usuario/menu-usuario.component';
import { IconoComponent, NombreIcono } from '../../shared/components/icono/icono.component';
import { LogotipoComponent } from '../../shared/components/logotipo/logotipo.component';
import { recurso } from '../../shared/datos/recurso';
import { CuentasService } from '../../shared/services/cuentas.service';
import { InactivityService } from '../../shared/services/inactivity.service';
import { PerfilNegocioService } from '../../shared/services/perfil-negocio.service';
import { SesionService } from '../../shared/services/sesion.service';
import { urlChatwoot } from '../../shared/utilidades/chatwoot';
import { diaLargoNegocio, hoyNegocio } from '../../shared/utilidades/formato';
import { ENTRADAS_IA, entradaIa, hayAlgunaSeccionIa } from '../../../paginas/panel/ia/ia-secciones';
import { PERMISO_IA } from '../../../paginas/panel/ia/vistas-ia';

const URL_CHATWOOT = urlChatwoot();

/**
 * Por debajo de este ancho la barra es un cajón (drawer) a la izquierda: se ve
 * plegada, con el isotipo, el botón de abrir y los iconos de las secciones; al
 * abrirla, la barra completa queda encima del contenido. Es el mismo corte de la tira horizontal que había
 * antes (pedido del usuario: «déjalo igualmente a la izquierda,
 * oculto y solo con el icono de la marca»). Va igual que el `@media` del
 * SCSS: si cambia uno, cambia el otro.
 */
const CONSULTA_ESTRECHO = '(max-width: 64rem)';

interface SeccionMenu {
  ruta: string;
  clave: string;
  icono: NombreIcono;
  /**
   * El permiso del módulo (`MODULOS` de contratos), el mismo que su ruta y su
   * API; sin él no se pinta el enlace. Sin permiso: la entrada es de la sesión
   * (el Inicio).
   */
  permiso?: CodigoPermiso;
  /** Enlace fuera del panel (la bandeja de Chatwoot); se abre en otra pestaña. */
  externa?: string;
  /**
   * Rótulo literal en vez de clave de i18n. Para las secciones nuevas de la
   * demo: así no se toca `es.json`, que editan varios frentes.
   */
  texto?: string;
  /**
   * En lugar de `permiso`: la entrada sale si esta función dice que sí. Para
   * «Inteligencia artificial», que abre con el permiso de cualquiera de sus
   * secciones (`hayAlgunaSeccionIa`).
   */
  visibleSi?: (puede: (permiso: CodigoPermiso) => boolean) => boolean;
}

/**
 * Pantallas que no están en el sidebar pero sí tienen miga propia: se abren
 * desde el pie de la barra («Mi cuenta», desde el avatar).
 */
const RUTAS_FUERA_DEL_MENU: readonly Miga[] = [
  { ruta: '/panel/ajustes', clave: 'PANEL.AJUSTES' },
];

/**
 * La entrada del menú que corresponde a una ruta: la de la ruta más larga que es la misma o su prefijo por segmentos
 * (`/panel/documentos/configuracion` es de «Documentos», `/panel/ia/protocolos` de «Inteligencia artificial»). El
 * Inicio (`/panel`) solo cuando es exactamente él. Una sola regla para todo el menú: nunca hay dos encendidas.
 */
export function rutaDelMenu(ruta: string, candidatas: readonly string[]): string | null {
  const limpia = ruta.split(/[?#]/)[0].replace(/\/+$/, '') || '/panel';
  let mejor: string | null = null;
  for (const candidata of candidatas) {
    const coincide = candidata === '/panel' ? limpia === '/panel' : limpia === candidata || limpia.startsWith(candidata + '/');
    if (coincide && (mejor === null || candidata.length > mejor.length)) mejor = candidata;
  }
  return mejor;
}

interface GrupoMenu {
  /** Clave de i18n del rótulo. Vacía en el primer grupo, que no lo lleva. */
  clave: string;
  secciones: SeccionMenu[];
}

@Component({
  selector: 'app-main-layout',
  standalone: true,
  imports: [
    A11yModule,
    RouterModule,
    TranslateModule,
    MatTooltipModule,
    BienvenidaComponent,
    CargandoMarcaComponent,
    HeaderComponent,
    AvisoMfaComponent,
    MenuUsuarioComponent,
    IconoComponent,
    LogotipoComponent,
  ],
  templateUrl: './main-layout.component.html',
  styleUrls: ['./main-layout.component.scss'],
})
export class MainLayoutComponent {
  private sesion = inject(SesionService);
  private perfilNegocio = inject(PerfilNegocioService);
  /** Marca propia del negocio para la cabecera del menú (perfil de negocio), si la trae. */
  readonly marcaNegocio = this.perfilNegocio.marca;

  /**
   * El menú va agrupado por el trabajo que se hace, en el orden del día del negocio: atender a quien escribe,
   * agendar y confirmar, cobrar, el negocio, el asistente, el control y, al final, lo que se configura una vez. Cada
   * rol ve solo las entradas de sus módulos, siempre en este orden; un grupo sin entradas desaparece con su rótulo.
   *
   * Cada entrada lleva un ícono propio: con la barra plegada y en el celular solo se ven los íconos. El rótulo es el
   * título de la pantalla que abre.
   */
  private get grupos(): GrupoMenu[] {
    return this.gruposDelNegocio();
  }

  /**
   * Los grupos con el perfil de negocio aplicado (`assets/negocio.json`): sin las rutas que oculta y con sus rótulos
   * propios. Se recalcula si el perfil llega después de pintar el menú.
   */
  private readonly gruposDelNegocio = computed<GrupoMenu[]>(() => {
    const perfil = this.perfilNegocio;
    perfil.perfil();
    return this.gruposBase.map(grupo => ({
      ...grupo,
      secciones: grupo.secciones
        .filter(seccion => !perfil.oculta(seccion.ruta))
        .map(seccion => {
          const rotulo = perfil.rotulo(seccion.ruta);
          return rotulo ? { ...seccion, texto: rotulo } : seccion;
        }),
    }));
  });

  private readonly gruposBase: GrupoMenu[] = [
    {
      clave: '',
      secciones: [{ ruta: '/panel', clave: 'PANEL.INICIO', icono: 'inicio' }],
    },
    {
      // Lo que se usa todo el día: hablar con quien escribe, seguir a los leads, los clientes y su agenda.
      clave: 'PANEL.GRUPO_ATENCION',
      secciones: [
        // La bandeja vive en Chatwoot: se abre en otra pestaña.
        ...(URL_CHATWOOT
          ? [
              {
                ruta: 'chatwoot',
                clave: 'PANEL.BANDEJA_CHATWOOT',
                icono: 'conversaciones' as NombreIcono,
                permiso: 'conversacion:leer' as CodigoPermiso,
                externa: URL_CHATWOOT,
              },
            ]
          : []),
        // Leads con sus vistas (lista, por temperatura y por tiempo de respuesta).
        { ruta: '/panel/leads', clave: 'PANEL.LEADS', icono: 'leads', permiso: 'lead:leer' },
        // El tablero de las asesoras; quien tiene `pipeline:administrar` configura ahí mismo pipelines, etapas y
        // automatizaciones. La ruta no cambia porque la usan Chatwoot y `public/chatwoot/pipeline.js`.
        { ruta: '/panel/pipeline-asesoras', clave: '', texto: 'Pipeline', icono: 'pipeline', permiso: PERMISO_PIPELINE.leer },
        { ruta: '/panel/clientes', clave: 'PANEL.CLIENTES', icono: 'clientes', permiso: 'cliente:leer' },
        // Un solo módulo «Agenda» con sus pestañas: citas, por confirmar, lo que agenda la IA y el
        // horario de los profesionales.
        { ruta: '/panel/agenda', clave: 'PANEL.AGENDA', icono: 'agenda', permiso: 'cita:leer' },
        // El cuidado después del servicio (llamadas, controles y retoques) y sus protocolos.
        { ruta: '/panel/seguimiento', clave: 'PANEL.SEGUIMIENTO', icono: 'seguimiento', permiso: 'protocolo:leer' },
      ],
    },
    {
      clave: 'PANEL.GRUPO_VENTAS',
      secciones: [
        { ruta: '/panel/pagos', clave: 'PANEL.PAGOS', icono: 'pago', permiso: 'pago:leer' },
        { ruta: '/panel/ordenes', clave: 'PANEL.ORDENES', icono: 'orden', permiso: 'orden:leer' },
        { ruta: '/panel/campanas', clave: 'PANEL.CAMPANAS', icono: 'campana', permiso: 'campana:leer' },
        // Las promociones que conoce el asistente; mismo permiso que su guarda y su API.
        { ruta: '/panel/promociones', clave: '', texto: 'Promociones', icono: 'promocion', permiso: 'promociones:ver' },
      ],
    },
    {
      clave: 'PANEL.GRUPO_NEGOCIO',
      secciones: [
        { ruta: '/panel/servicios', clave: 'PANEL.SERVICIOS', icono: 'servicios', permiso: 'servicio:leer' },
        // Productos e insumos; mismo permiso que su guarda y su API.
        { ruta: '/panel/inventario', clave: '', texto: 'Inventario', icono: 'caja', permiso: 'inventario:gestionar' },
        // Documentos y sus vencimientos; su configuración es una pestaña dentro (con su permiso).
        { ruta: '/panel/documentos', clave: '', texto: 'Documentos', icono: 'documento', permiso: 'documento:leer' },
      ],
    },
    {
      clave: 'PANEL.GRUPO_IA',
      secciones: [
        // Un solo lugar para el asistente: abre con el permiso de cualquiera de sus secciones y tiene su propio menú.
        {
          ruta: '/panel/ia',
          clave: '',
          texto: 'Inteligencia artificial',
          icono: 'bot',
          permiso: PERMISO_IA,
          visibleSi: hayAlgunaSeccionIa,
        },
      ],
    },
    {
      clave: 'PANEL.GRUPO_CONTROL',
      secciones: [
        // Si el asistente responde, su apagado de emergencia, las conexiones, las agendadas de hoy y su rendimiento.
        { ruta: '/panel/ejecutivo', clave: 'PANEL.EJECUTIVO', icono: 'grafica', permiso: 'panel:ejecutivo' },
        { ruta: '/panel/auditoria', clave: 'PANEL.AUDITORIA', icono: 'escudo', permiso: 'auditoria:leer' },
        { ruta: '/panel/exportar', clave: '', texto: 'Exportar datos', icono: 'descargar', permiso: 'exportar:gestionar' },
      ],
    },
    {
      clave: 'PANEL.GRUPO_CONFIGURACION',
      secciones: [
        // Lo que se configura una vez, no trabajo del día. Cada una es un módulo con su permiso.
        { ruta: '/panel/usuarios', clave: 'PANEL.USUARIOS', icono: 'usuarios', permiso: 'usuario:leer' },
        // El catálogo de etiquetas de Chatwoot; mismo permiso que su guarda y su API.
        { ruta: '/panel/etiquetas', clave: '', texto: 'Etiquetas de Chatwoot', icono: 'etiqueta', permiso: PERMISO_ETIQUETAS },
        // WhatsApp, Facebook, Instagram y los demás conectores; mismo permiso que su guarda y su API.
        { ruta: '/panel/conexiones', clave: '', texto: 'Conexiones', icono: 'conexiones', permiso: PERMISO_CONEXIONES },
        { ruta: '/panel/cuentas', clave: 'PANEL.CUENTAS', icono: 'cuentas', permiso: 'cuenta:leer' },
        // «Mi cuenta» (/panel/ajustes) no va en el menú: se abre al pie de la barra, junto al avatar.
      ],
    },
  ];

  private router = inject(Router);
  private cuentas = inject(CuentasService);

  /**
   * Negocios, solo para quien puede verlas (owner y admin). Misma clave que la
   * pantalla «Negocios»: «Usar» o un cambio allí la refrescan. Sin sondeo.
   */
  private readonly listaNegocios = recurso('cuentas:lista', () => this.cuentas.listar(), {
    cuando: () => this.sesion.puede('cuenta:leer'),
    intervaloMs: 0,
  });

  /**
   * Nombre del negocio con la que se trabaja, para la cabecera. Solo con más
   * de una activa: con una sola es ruido (pedido del usuario).
   */
  readonly negocio = computed(() => {
    const activas = (this.listaNegocios.datos()?.items ?? []).filter(cuenta => cuenta.estado === 'activa');
    if (activas.length < 2) return null;
    const id = this.sesion.cuentaActiva()?.id ?? this.sesion.cuentaId();
    return activas.find(cuenta => cuenta.id === id)?.nombre ?? null;
  });

  /** Ruta actual sin consulta ni ancla; se recalcula en cada navegación. */
  private readonly rutaActual = toSignal(
    this.router.events.pipe(
      filter((evento): evento is NavigationEnd => evento instanceof NavigationEnd),
      map(evento => evento.urlAfterRedirects),
    ),
    { initialValue: this.router.url },
  );

  /**
   * Miga de pan del topbar: Dashboard › grupo › sección.
   *
   * Sale de la misma lista que pinta el sidebar, así que el rótulo de la miga
   * y el del menú son siempre el mismo. Gana la sección cuya ruta coincide con
   * más segmentos (para que `/panel` no se quede con todo). Una ruta que no
   * está en el menú ni en RUTAS_FUERA_DEL_MENU deja solo «Dashboard».
   */
  /** La ruta de la única entrada del menú encendida (ver `rutaDelMenu`), o null si la pantalla no está en el menú. */
  readonly rutaActiva = computed(() =>
    rutaDelMenu(
      this.rutaActual(),
      this.grupos.flatMap(grupo => grupo.secciones.filter(s => !s.externa && this.visible(s)).map(s => s.ruta)),
    ),
  );

  readonly migas = computed<Miga[]>(() => {
    const ruta = this.rutaActual().split(/[?#]/)[0].replace(/\/+$/, '') || '/panel';
    const inicio: Miga = { clave: 'PANEL.INICIO', ruta: '/panel' };
    if (ruta === '/panel') return [inicio];

    const activa = this.rutaActiva();
    let mejor: { grupo: GrupoMenu; seccion: SeccionMenu } | null = null;
    for (const grupo of this.grupos) {
      const seccion = grupo.secciones.find(s => !s.externa && s.ruta === activa);
      if (seccion) mejor = { grupo, seccion };
    }
    if (!mejor || activa === '/panel') {
      const fuera = RUTAS_FUERA_DEL_MENU.find(r => ruta === r.ruta || ruta.startsWith(r.ruta + '/'));
      return fuera ? [inicio, { clave: fuera.clave, texto: fuera.texto }] : [inicio];
    }

    // «Inteligencia artificial › <Sección>»: la categoría es la
    // única entrada de su grupo, así que el grupo no se repite en la miga, y la
    // sección abierta sale con su título del menú lateral.
    if (mejor.seccion.ruta === '/panel/ia') {
      const entrada = entradaIa(ruta.slice('/panel/ia/'.length).split('/')[0] ?? '');
      if (!entrada) return [inicio, { texto: mejor.seccion.texto }];
      const ia: Miga = { texto: mejor.seccion.texto, ruta: '/panel/ia' };
      // La entrada del menú de la IA es el grupo («Avisos al equipo»); sus secciones son pestañas («Protocolos de la
      // IA»). La miga dice los dos, así el nombre del menú y el título de la pantalla se leen juntos.
      const delGrupo = ENTRADAS_IA.filter(e => e.grupo === entrada.grupo);
      if (delGrupo.length > 1 && entrada.grupo !== entrada.titulo) {
        return [inicio, ia, { texto: entrada.grupo, ruta: `/panel/ia/${delGrupo[0]!.ruta}` }, { texto: entrada.titulo }];
      }
      return [inicio, ia, { texto: entrada.titulo }];
    }

    const migas: Miga[] = [inicio];
    if (mejor.grupo.clave) migas.push({ clave: mejor.grupo.clave });
    migas.push({ clave: mejor.seccion.texto ? undefined : mejor.seccion.clave, texto: mejor.seccion.texto });
    return migas;
  });

  /**
   * Se está bajando el código de la sección a la que se va (las rutas del
   * panel son perezosas). Mientras, el área de contenido enseña el logo con
   * el círculo en vez de quedarse en la pantalla anterior sin dar señal.
   * Las cargas rápidas no lo llegan a enseñar: aparece a los 180 ms.
   */
  readonly cargandoSeccion = signal(false);

  private readonly contenido = viewChild<ElementRef<HTMLElement>>('contenido');

  /** Las secciones del menú (lo único de la barra que se desplaza). */
  private readonly menu = viewChild<ElementRef<HTMLElement>>('menu');
  /**
   * Queda menú por debajo de lo que se ve (QA: «Auditoría» quedaba cortada abajo sin ninguna señal de que el
   * menú se desplaza). Con esto se ve un desvanecido más largo y una flecha «Más» que baja el menú.
   */
  readonly menuHayMas = signal(false);

  /** Vuelve a medir si queda menú por debajo (al desplazarlo o cuando cambia de tamaño). */
  medirMenu(): void {
    const elemento = this.menu()?.nativeElement;
    if (!elemento) return;
    // Medio rem de holgura: el relleno de abajo del menú no cuenta como «más».
    const holgura = parseFloat(getComputedStyle(elemento).fontSize || '16') / 2;
    this.menuHayMas.set(elemento.scrollTop + elemento.clientHeight < elemento.scrollHeight - holgura);
  }

  /** La flecha «Más»: baja el menú casi una pantalla. */
  bajarMenu(): void {
    const elemento = this.menu()?.nativeElement;
    if (!elemento) return;
    elemento.scrollBy({ top: elemento.clientHeight * 0.75, behavior: 'smooth' });
  }

  constructor() {
    // Cierre por inactividad (24 h) solo con el panel montado: el login y
    // las pantallas `/chatwoot-*` van fuera de este layout y no lo arrancan.
    const inactividad = inject(InactivityService);
    inactividad.iniciar();
    const destruir = inject(DestroyRef);
    destruir.onDestroy(() => inactividad.detener());

    // Pantalla estrecha: la barra pasa a cajón. Al volver a escritorio se
    // cierra el cajón, que allí no existe.
    try {
      const consulta = matchMedia(CONSULTA_ESTRECHO);
      const alCambiar = (evento: MediaQueryListEvent): void => {
        this.estrecho.set(evento.matches);
        if (!evento.matches) this.drawerAbierto.set(false);
      };
      consulta.addEventListener('change', alCambiar);
      destruir.onDestroy(() => consulta.removeEventListener('change', alCambiar));
    } catch {
      // Sin `matchMedia` (entornos de prueba antiguos): se queda en escritorio.
    }

    // El menú cambia de alto al plegar grupos, al plegar la barra o al cambiar la ventana: se vuelve a medir.
    afterNextRender(() => {
      const elemento = this.menu()?.nativeElement;
      if (!elemento) return;
      this.medirMenu();
      if (typeof ResizeObserver === 'undefined') return;
      const observador = new ResizeObserver(() => this.medirMenu());
      observador.observe(elemento);
      for (const hijo of Array.from(elemento.children)) observador.observe(hijo);
      destruir.onDestroy(() => observador.disconnect());
    });

    // Una sola entrada encendida; al cambiar, se despliega su grupo y se trae a la vista.
    effect(() => {
      const ruta = this.rutaActiva();
      untracked(() => this.alActivarse(ruta));
    });

    let navegando = false;
    let rutaAnterior: string | null = null;
    this.router.events.pipe(takeUntilDestroyed()).subscribe(evento => {
      if (evento instanceof NavigationStart) {
        navegando = true;
      } else if (evento instanceof RouteConfigLoadStart) {
        // Solo dentro de una navegación: una precarga en segundo plano no
        // debe tapar la pantalla que se está usando.
        if (navegando) this.cargandoSeccion.set(true);
      } else if (
        evento instanceof NavigationEnd ||
        evento instanceof NavigationCancel ||
        evento instanceof NavigationError
      ) {
        // Hasta el final de la navegación y no hasta `RouteConfigLoadEnd`:
        // una ruta con varios trozos perezosos haría parpadear el logo.
        navegando = false;
        this.cargandoSeccion.set(false);
        if (evento instanceof NavigationEnd) {
          // Elegir una sección (o «Mi cuenta» desde el usuario) cierra el cajón.
          this.cerrarDrawer('contenido');
          const ruta = this.sinConsulta(evento.urlAfterRedirects);
          if (rutaAnterior !== null && ruta !== rutaAnterior) this.fundirContenido();
          rutaAnterior = ruta;
        }
      }
    });
  }

  /**
   * Fundido corto del contenido al cambiar de sección, para que el cambio no
   * sea un corte seco. No en la primera carga del panel (la cubre la
   * bienvenida) ni si solo cambian los filtros de la URL.
   */
  private fundirContenido(): void {
    const elemento = this.contenido()?.nativeElement;
    if (elemento) animarEntrada(elemento);
  }

  private sinConsulta(url: string): string {
    return url.split(/[?#]/)[0];
  }

  /** Clave de almacenamiento de los grupos plegados. */
  private static readonly LLAVE = 'crm.menu.plegados';

  /** Clave de almacenamiento del estado de la barra entera. */
  private static readonly LLAVE_BARRA = 'crm.menu.barra-plegada';

  /**
   * Barra lateral plegada a solo iconos.
   *
   * En un portátil de 1366×768 —y más en una pantalla pequeña— la barra se
   * come 240 px de ancho que le hacen falta a las tablas de clientes y de
   * pagos. Plegándola quedan 64 px con los iconos, que siguen siendo
   * navegables, y el contenido recupera el ancho.
   */
  readonly barraPlegada = signal(this.leerBarra());

  /**
   * Grupos plegados por la persona. Se recuerda entre sesiones porque quien
   * trabaja siempre en agenda no quiere volver a plegar «Ventas y cobros» cada mañana.
   */
  private readonly plegados = signal<ReadonlySet<string>>(this.leerPlegados());

  /**
   * El menú se recorta al rol: una asesora no ve Usuarios ni Auditoría, y así
   * no descubre secciones a las que el backend le negaría la entrada. Un grupo
   * que se queda sin entradas desaparece con su rótulo.
   */
  readonly gruposVisibles = computed(() => {
    const plegados = this.plegados();
    return this.grupos
      .map(grupo => {
        const secciones = grupo.secciones.filter(seccion => this.visible(seccion));
        return {
          clave: grupo.clave,
          secciones,
          // El primer grupo no lleva rótulo, así que tampoco se puede plegar.
          plegable: grupo.clave !== '',
          // Se respeta lo que la persona decidió, incluso en el grupo donde
          // está trabajando. Antes se forzaba a mostrarlo abierto «para no
          // desorientar», y el resultado era peor: el clic no hacía nada y el
          // botón parecía roto. Al llegar a una sección, su grupo sí se
          // despliega una vez (ver `alActivarse`), pero como cambio de estado:
          // plegarlo después se respeta.
          plegado: grupo.clave !== '' && plegados.has(grupo.clave),
        };
      })
      .filter(grupo => grupo.secciones.length > 0);
  });

  /** El rol tiene el permiso de la sección (o, si la sección lo define, lo dice `visibleSi`). */
  private visible(seccion: SeccionMenu): boolean {
    if (seccion.visibleSi) return seccion.visibleSi(p => this.sesion.puede(p));
    return seccion.permiso === undefined || this.sesion.puede(seccion.permiso);
  }

  /**
   * La entrada encendida cambió (al llegar a su sección, también al cargar o recargar la página). Si su grupo estaba
   * plegado (se recuerda entre sesiones) se despliega una vez, como cambio de estado: quien lo pliegue de nuevo lo deja
   * plegado. Y se trae a la vista dentro del menú (`nearest`: si ya se ve, no se mueve), esperando a que termine la
   * animación de altura del grupo (180 ms) para medir la posición final.
   */
  private alActivarse(ruta: string | null): void {
    if (!ruta) return;
    const grupo = this.grupos.find(g => g.secciones.some(s => s.ruta === ruta));
    const clave = grupo?.clave ?? '';
    const estabaPlegado = clave !== '' && this.plegados().has(clave);
    if (estabaPlegado) this.alternarGrupo(clave);
    setTimeout(() => {
      const enlace = this.menu()?.nativeElement.querySelector<HTMLElement>(`[data-ruta="${ruta}"]`);
      enlace?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }, estabaPlegado ? 220 : 0);
  }

  alternarGrupo(clave: string): void {
    if (!clave) return;
    this.plegados.update(actual => {
      const siguiente = new Set(actual);
      if (siguiente.has(clave)) siguiente.delete(clave);
      else siguiente.add(clave);
      this.guardarPlegados(siguiente);
      return siguiente;
    });
  }

  /**
   * Si toca enseñar la bienvenida.
   *
   * Solo tras iniciar sesión: la marca la pone el login y se apaga en cuanto
   * la animación termina. Recargar el panel no vuelve a mostrarla.
   */
  readonly mostrarBienvenida = this.sesion.recienEntrado;

  /**
   * Cómo saludar a quien entra.
   *
   * Manda el nombre corto si la persona lo puso en su perfil: para eso está.
   * Si no, el primer nombre del completo —«Hola, Ana», no «Hola, Ana
   * Carolina Pérez Restrepo»—, y se salta el tratamiento cuando lo lleva
   * delante: «Hola, Sra.» no saluda a nadie.
   */
  readonly nombreDePila = computed(() => {
    const usuario = this.sesion.usuario();
    const corto = usuario?.nombreCorto?.trim();
    if (corto) return corto;

    const partes = (usuario?.nombreCompleto ?? '').trim().split(/\s+/).filter(Boolean);
    const tratamientos = new Set(['dr.', 'dra.', 'dr', 'dra', 'sr.', 'sra.', 'lic.']);
    const primero = partes.find(parte => !tratamientos.has(parte.toLowerCase()));
    return primero ?? '';
  });

  /**
   * En el Inicio la cabecera saluda en vez de enseñar la miga (que ahí sería solo «Inicio»): «Hola, Ana» y debajo la
   * fecha del negocio, su nombre y el del producto. Sin nombre de pila, vuelve la miga.
   */
  readonly saludo = computed<SaludoCabecera | null>(() => {
    const ruta = this.rutaActual().split(/[?#]/)[0].replace(/\/+$/, '') || '/panel';
    const nombre = this.nombreDePila();
    if (ruta !== '/panel' || !nombre) return null;
    // «lunes 14 de diciembre»: en minúscula y sin la coma, porque va dentro de la frase.
    const dia = diaLargoNegocio(hoyNegocio()).replace(',', '').toLocaleLowerCase('es-CO');
    const marca = this.marcaNegocio();
    const partes = [`Así va el negocio hoy, ${dia}`, marca?.nombre, marca?.subtitulo].filter((parte): parte is string => !!parte);
    return { nombre, linea: partes.join(' · ') };
  });

  cerrarBienvenida(): void {
    this.sesion.bienvenidaVista();
  }

  /** Está cerrando sesión: se enseña la despedida antes de salir. */
  readonly mostrarDespedida = this.sesion.saliendo;

  /**
   * La despedida terminó: ahora sí se sale.
   *
   * La navegación va aquí y no en el header porque el panel es quien sabe
   * cuándo acabó la animación. Si se navegara antes, el componente se
   * destruiría a media animación y se vería un corte.
   */
  cerrarDespedida(): void {
    this.sesion.salidaVista();
    void this.router.navigate(['/entrar']);
  }

  //*****************************//
  //**** Cajón (pantalla estrecha)
  //*****************************//

  /** Ventana por debajo de 64rem: la barra es un cajón y no una columna. */
  readonly estrecho = signal(this.leerEstrecho());

  /** El cajón está abierto encima del contenido (solo en pantalla estrecha). */
  readonly drawerAbierto = signal(false);

  /**
   * En escritorio, la preferencia de la persona. En pantalla estrecha la barra
   * se ve plegada (iconos) y se despliega entera, encima del contenido, solo
   * mientras el cajón está abierto (pedido del usuario).
   */
  readonly plegada = computed(() =>
    this.estrecho() ? !this.drawerAbierto() : this.barraPlegada(),
  );

  private readonly botonPlegar = viewChild<ElementRef<HTMLButtonElement>>('botonPlegar');
  /** «Menú» de la cabecera: en el celular es el único botón que abre el menú (no hay riel de íconos). */
  private readonly botonMenuMovil = viewChild<ElementRef<HTMLButtonElement>>('botonMenuMovil');

  /** El botón que abre y cierra el cajón y se ve ahora: «Menú» en el celular, el de la barra en lo demás. */
  private botonDelCajon(): HTMLButtonElement | undefined {
    const movil = this.botonMenuMovil()?.nativeElement;
    if (movil && movil.offsetParent !== null) return movil;
    return this.botonPlegar()?.nativeElement;
  }

  /** El botón de plegar abre el cajón; el foco queda dentro (`cdkTrapFocus`). */
  abrirDrawer(): void {
    this.drawerAbierto.set(true);
    setTimeout(() => {
      this.botonPlegar()?.nativeElement.focus();
      // En el celular la barra estaba oculta: la entrada encendida se trae a la vista al abrir el menú.
      const activa = this.rutaActiva();
      this.menu()?.nativeElement.querySelector<HTMLElement>(`[data-ruta="${activa}"]`)?.scrollIntoView?.({ block: 'nearest' });
      this.medirMenu();
    });
  }

  /**
   * Se cierra con el botón, el velo, Escape o al elegir una sección. Cerrado a
   * mano, el foco vuelve al botón; al elegir una sección va al contenido nuevo,
   * que es lo que la persona quería ver.
   */
  cerrarDrawer(enfocar: 'boton' | 'contenido' = 'boton'): void {
    if (!this.drawerAbierto()) return;
    this.drawerAbierto.set(false);
    setTimeout(() => (enfocar === 'contenido' ? this.contenido()?.nativeElement : this.botonDelCajon())?.focus());
  }

  @HostListener('document:keydown.escape')
  alPulsarEscape(): void {
    // Con un menú de Material abierto (p. ej. el del usuario), Escape cierra
    // solo ese menú; el cajón sigue abierto.
    if (document.querySelector('.cdk-overlay-container .mat-mdc-menu-panel')) return;
    this.cerrarDrawer();
  }

  private leerEstrecho(): boolean {
    try {
      return matchMedia(CONSULTA_ESTRECHO).matches;
    } catch {
      return false;
    }
  }

  /** Pliega o despliega la barra completa; en pantalla estrecha, abre o cierra el cajón. */
  alternarBarra(): void {
    if (this.estrecho()) {
      if (this.drawerAbierto()) this.cerrarDrawer();
      else this.abrirDrawer();
      return;
    }
    this.barraPlegada.update(actual => {
      const siguiente = !actual;
      try {
        localStorage.setItem(MainLayoutComponent.LLAVE_BARRA, siguiente ? '1' : '0');
      } catch {
        // Sin almacenamiento sigue funcionando; solo no se recuerda.
      }
      return siguiente;
    });
  }

  private leerBarra(): boolean {
    try {
      // Por defecto, solo iconos (barra flotante de la referencia): se despliega con el botón y se recuerda.
      return localStorage.getItem(MainLayoutComponent.LLAVE_BARRA) !== '0';
    } catch {
      return true;
    }
  }

  private leerPlegados(): ReadonlySet<string> {
    try {
      const crudo = localStorage.getItem(MainLayoutComponent.LLAVE);
      return new Set<string>(crudo ? (JSON.parse(crudo) as string[]) : []);
    } catch {
      // Un almacenamiento no disponible o corrupto no puede tumbar el menú:
      // se arranca con todo desplegado, que es el estado seguro.
      return new Set<string>();
    }
  }

  private guardarPlegados(claves: ReadonlySet<string>): void {
    try {
      localStorage.setItem(MainLayoutComponent.LLAVE, JSON.stringify([...claves]));
    } catch {
      // Sin almacenamiento el menú sigue funcionando; solo no se recuerda.
    }
  }
}
