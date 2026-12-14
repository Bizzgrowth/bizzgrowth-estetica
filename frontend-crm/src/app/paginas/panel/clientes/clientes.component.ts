import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { ActivatedRoute } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { Subject, debounceTime, distinctUntilChanged } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  CANALES,
  ESTADOS_CLIENTE,
  ETAPAS_EMBUDO,
  type ClienteVista,
  type ResumenConversacionesVista,
} from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { PaginacionComponent } from '../../../core/shared/components/paginacion';
import { ConfirmarDialogComponent } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { ClientesService } from '../../../core/shared/services/clientes.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import {
  ETIQUETA_CANAL,
  ETIQUETA_ESTADO_CLIENTE,
  horaNegocio,
  nombreCompleto,
  telefonoLegible,
} from '../../../core/shared/utilidades/formato';
import { FichaClienteComponent } from './ficha-cliente.component';
import { FormularioClienteComponent } from './formulario-cliente.component';
import { CargarClientesComponent, type ResultadoCargarClientes } from './cargar-clientes.component';
import { PosiblesClientesComponent, puedeVerPosibles } from './posibles-clientes.component';
import { ETIQUETA_ETAPA, haceCuanto, nombreTratamiento } from '../whatsapp/etiquetas-whatsapp';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/** Filtro por documento: sin cédula no se puede agendar, así que recepción busca a quién le falta. */
export type FiltroDocumento = '' | 'con' | 'sin';

/** Lo que se eligió en la barra de filtros (todo vacío = sin filtrar). */
export interface FiltrosClientes {
  estado: string;
  canal: string;
  documento: FiltroDocumento;
  etapa: string;
}

/**
 * Aplica los filtros a los clientes ya cargados. Es una función aparte para
 * probarla sin montar la pantalla. La etapa sale de la conversación de
 * WhatsApp; un cliente sin conversación no coincide con ninguna etapa.
 */
export function filtrarClientes(
  clientes: readonly ClienteVista[],
  filtros: FiltrosClientes,
  conversacionDe: (id: string) => ResumenConversacionesVista | undefined,
): ClienteVista[] {
  return clientes.filter(cliente => {
    if (filtros.estado && cliente.estado !== filtros.estado) return false;
    if (filtros.canal && cliente.canalOrigen !== filtros.canal) return false;
    if (filtros.documento === 'con' && !cliente.documento) return false;
    if (filtros.documento === 'sin' && cliente.documento) return false;
    if (filtros.etapa && conversacionDe(cliente.id)?.etapa !== filtros.etapa) return false;
    return true;
  });
}

/** Clientes por página de la lista. */
export const CLIENTES_POR_PAGINA = 25;
/** Coincidencias que trae una búsqueda (el tope de la API). */
export const COINCIDENCIAS_MAXIMAS = 50;

/**
 * Clientes: buscar, acotar y abrir la ficha en el menor número de clics.
 *
 * Rediseño, con el mismo lenguaje que Leads:
 * - el buscador sigue yendo al backend, que resuelve teléfono o cédula por
 *   HMAC (la PII está cifrada) y el nombre descifrando un bloque acotado;
 * - los filtros (estado, canal de origen, documento y etapa en WhatsApp)
 *   trabajan sobre los clientes ya cargados y solo enseñan las opciones que
 *   hay en la lista: un filtro sin nada que separar no aparece (REGLAS.md,
 *   «Nada que no se use»);
 * - sin búsqueda, la API pagina de 25 en 25 (los más recientes primero) y se
 * pasa de página con «Anterior» y «Siguiente»; los filtros
 *   acotan la página a la vista.
 *
 * Las lecturas van por la caché común (`recurso()`, solo en memoria): lo
 * buscado va en la clave, volver a la lista es instantáneo y se refresca sola
 * cada 60 s. Crear, editar o eliminar invalida `clientes` (y `panel`, que
 * cuenta clientes en el Dashboard).
 */
@Component({
  selector: 'app-clientes',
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
    PosiblesClientesComponent,
    PaginacionComponent,
  ],
  templateUrl: './clientes.component.html',
  styleUrl: './clientes.component.scss',
})
export class ClientesComponent implements OnInit {
  private traductor = inject(TranslateService);
  private clientes = inject(ClientesService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private ruta = inject(ActivatedRoute);
  private almacen = inject(AlmacenDatos);

  /** Lo que hay escrito en el buscador. */
  readonly busqueda = signal('');
  /** Lo buscado cuando se deja de teclear: es lo que va a la API y a la clave de la caché. */
  private readonly consulta = signal('');

  /**
   * QA #25: páginas de 25 que pagina el servidor (`GET /clientes?limite&cursor`). La página 1 no lleva
   * cursor; la página n usa el `siguienteCursor` que devolvió la n-1, guardado aquí para poder volver con «Anterior».
   * Buscar vuelve a la página 1 (la búsqueda no se pagina en el servidor: devuelve las coincidencias).
   */
  readonly pagina = signal(1);
  private readonly cursores = signal<readonly (string | null)[]>([null]);

  readonly lista = recurso(
    () => (this.consulta() ? `clientes:busqueda:${this.consulta()}` : `clientes:pagina:${this.pagina()}:${this.cursorDe(this.pagina()) ?? ''}`),
    () =>
      this.consulta()
        ? this.clientes.listar(this.consulta(), COINCIDENCIAS_MAXIMAS)
        : this.clientes.listar(undefined, CLIENTES_POR_PAGINA, this.cursorDe(this.pagina()) ?? undefined),
  );
  readonly items = computed<ClienteVista[]>(() => this.lista.datos()?.items ?? []);
  /** Cuántas clientes hay en total (todas las páginas); al buscar, las que salieron. */
  readonly total = computed(() => (this.consulta() ? this.items().length : (this.lista.datos()?.total ?? this.items().length)));
  /** ¿Alguna cliente de esta página tiene conversación de WhatsApp? Si ninguna, no hay columna «WhatsApp». */
  readonly hayConversaciones = computed(() => this.items().some(p => this.conversacionDe(p.id) !== undefined));

  /** «1 cliente», «26 clientes». */
  conteo(n: number): string {
    return `${n.toLocaleString('es-CO')} ${n === 1 ? 'cliente' : 'clientes'}`;
  }
  readonly porPagina = CLIENTES_POR_PAGINA;

  // WhatsApp de cada cliente (frente A, demo): la lista sigue
  // saliendo de `/clientes` (búsqueda por HMAC); esto solo añade la columna.
  // Si falla, la lista sigue sin la columna: no se tapa la lista por esto.
  private whatsapp = inject(WhatsappService);
  private destruir = inject(DestroyRef);
  readonly lecturaWhatsapp = recurso('conversaciones:clientes', () => this.whatsapp.resumenesClientes());
  private readonly conversaciones = computed<ReadonlyMap<string, ResumenConversacionesVista>>(
    () => new Map((this.lecturaWhatsapp.datos()?.items ?? []).map(i => [i.id, i.conversacion])),
  );
  readonly etiquetaEtapa = ETIQUETA_ETAPA;

  // ── Filtros sobre lo cargado ──────────────────────────────────────────
  readonly filtroEstado = signal('');
  readonly filtroCanal = signal('');
  readonly filtroDocumento = signal<FiltroDocumento>('');
  readonly filtroEtapa = signal('');

  /** Estados presentes en la lista, en el orden del contrato. */
  readonly estados = computed(() => {
    const vistos = new Set(this.items().map(p => p.estado));
    return ESTADOS_CLIENTE.filter(e => vistos.has(e));
  });

  /** Canales de origen presentes en la lista, en el orden del contrato. */
  readonly canales = computed(() => {
    const vistos = new Set(this.items().map(p => p.canalOrigen));
    return CANALES.filter(c => vistos.has(c));
  });

  /** El filtro de documento solo sirve si en la lista hay de los dos tipos. */
  readonly hayMezclaDocumento = computed(() => {
    const items = this.items();
    return items.some(p => p.documento) && items.some(p => !p.documento);
  });

  /** Etapas de WhatsApp presentes entre los clientes cargados (vacío sin Chatwoot). */
  readonly etapas = computed(() => {
    const vistas = new Set(this.items().map(p => this.conversacionDe(p.id)?.etapa).filter(Boolean));
    return ETAPAS_EMBUDO.filter(e => vistas.has(e));
  });

  readonly visibles = computed(() =>
    filtrarClientes(
      this.items(),
      {
        estado: this.filtroEstado(),
        canal: this.filtroCanal(),
        documento: this.filtroDocumento(),
        etapa: this.filtroEtapa(),
      },
      id => this.conversacionDe(id),
    ),
  );

  /** Hay algún filtro de la barra puesto (sin contar el buscador). */
  readonly hayFiltrosLista = computed(() =>
    Boolean(this.filtroEstado() || this.filtroCanal() || this.filtroDocumento() || this.filtroEtapa()),
  );

  readonly hayFiltros = computed(() => Boolean(this.busqueda() || this.hayFiltrosLista()));

  /** Sin búsqueda la API entrega una página: si quedan más, «Siguiente» se habilita. */
  readonly hayMas = computed(() => !this.consulta() && Boolean(this.lista.datos()?.siguienteCursor));
  /** Hay más de una página: se muestra la paginación (también en la página 1 si hay siguiente). */
  readonly paginada = computed(() => !this.consulta() && (this.pagina() > 1 || this.hayMas()));

  /** El cursor con el que se pide la página `n` (la 1, sin cursor). */
  private cursorDe(n: number): string | null {
    return this.cursores()[n - 1] ?? null;
  }

  /** Cambia de página. Al avanzar, guarda el cursor que devolvió la página actual para poder volver. */
  irAPagina(n: number): void {
    const actual = this.pagina();
    if (n < 1 || n === actual) return;
    if (n === actual + 1) {
      const siguiente = this.lista.datos()?.siguienteCursor ?? null;
      if (!siguiente) return;
      this.cursores.update(lista => [...lista.slice(0, actual), siguiente]);
    }
    this.pagina.set(n);
  }

  /** Vuelve a la primera página (al buscar o al quitar la búsqueda). */
  private aLaPrimera(): void {
    this.pagina.set(1);
    this.cursores.set([null]);
  }

  private readonly teclas = new Subject<string>();

  readonly puedeCrear = puedeEscribir(this.sesion, 'cliente:leer');
  /** cargar la base desde un Excel o CSV es del nivel de administración de Clientes. */
  readonly puedeCargar = puedeEscribir(this.sesion, 'cliente:eliminar');
  /** «Posibles clientes»: Clientes y Leads, lo mismo que pide la API (cada propuesta es un lead). */
  readonly verPosibles = puedeVerPosibles(this.sesion);
  readonly puedeEditar = puedeEscribir(this.sesion, 'cliente:leer');
  readonly puedeEliminar = puedeEscribir(this.sesion, 'cliente:eliminar');

  constructor() {
    // Escribir y ya: se espera a que el usuario deje de teclear. Cada búsqueda
    // tiene su clave, así que una respuesta vieja nunca pisa la de ahora.
    this.teclas
      .pipe(debounceTime(280), distinctUntilChanged(), takeUntilDestroyed())
      .subscribe(texto => {
        this.aLaPrimera();
        this.consulta.set(texto);
      });
  }

  ngOnInit(): void {
    // Mantiene vivo el vigilante de Chatwoot: al haber algo nuevo invalida `conversaciones`.
    this.whatsapp.cambios(this.destruir).subscribe();
    // Enlace directo desde la barra lateral de Chatwoot (atributo `ficha_crm`).
    const ficha = this.ruta.snapshot.queryParamMap.get('ficha');
    if (ficha) this.abrirFichaPorId(ficha);
  }

  /** Hora de la lista a la vista, para el aviso de refresco fallido. */
  horaLista(): string {
    const fecha = this.lista.actualizadoEn();
    return fecha ? horaNegocio(fecha.toISOString()) : '';
  }

  /** Tras crear, editar o eliminar: la lista (y cualquier otra de clientes) y el conteo del Dashboard. */
  private invalidar(): void {
    this.almacen.invalidar('clientes', 'panel');
  }

  conversacionDe(id: string): ResumenConversacionesVista | undefined {
    return this.conversaciones().get(id);
  }

  tratamiento(id: string | null | undefined): string {
    return nombreTratamiento(id);
  }

  hace(iso: string | null | undefined): string {
    return haceCuanto(iso);
  }

  alEscribir(valor: string): void {
    this.busqueda.set(valor);
    this.teclas.next(valor);
  }

  limpiar(): void {
    this.alEscribir('');
  }

  /** «Quitar filtros»: el buscador y los selectores, de una vez. */
  limpiarFiltros(): void {
    this.limpiar();
    this.filtroEstado.set('');
    this.filtroCanal.set('');
    this.filtroDocumento.set('');
    this.filtroEtapa.set('');
  }

  elegirDocumento(valor: string): void {
    this.filtroDocumento.set(valor === 'con' || valor === 'sin' ? valor : '');
  }

  nombre(cliente: ClienteVista): string {
    return nombreCompleto(cliente);
  }

  telefono(valor: string): string {
    return telefonoLegible(valor);
  }

  etiquetaEstado(estado: string): string {
    return ETIQUETA_ESTADO_CLIENTE[estado] ?? estado;
  }

  etiquetaCanal(canal: string): string {
    return ETIQUETA_CANAL[canal] ?? canal;
  }

  /** Ficha 360 en panel lateral: se consulta sin perder la lista de atrás. */
  abrirFicha(cliente: ClienteVista): void {
    this.abrirFichaPorId(cliente.id);
  }

  private abrirFichaPorId(clienteId: string): void {
    const referencia = this.dialogo.open(FichaClienteComponent, {
      data: { clienteId },
      width: '46rem',
      maxWidth: '96vw',
      height: '100vh',
      position: { right: '0' },
      panelClass: 'crm-panel-lateral',
      autoFocus: 'first-heading',
    });
    referencia.afterClosed().subscribe(resultado => {
      if (resultado === 'cambiado') this.invalidar();
    });
  }

  /** «Cargar clientes» desde un Excel o CSV (listado de las asesoras o de otro sistema). */
  cargarClientes(): void {
    this.dialogo
      .open<CargarClientesComponent, undefined, ResultadoCargarClientes>(CargarClientesComponent, { width: '44rem', maxWidth: '96vw', autoFocus: 'dialog' })
      .afterClosed()
      .subscribe(cambio => {
        if (cambio) this.invalidar();
      });
  }

  crear(): void {
    const referencia = this.dialogo.open(FormularioClienteComponent, {
      width: '42rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe(resultado => {
      if (resultado) this.invalidar();
    });
  }

  editar(cliente: ClienteVista, evento: Event): void {
    evento.stopPropagation();
    const referencia = this.dialogo.open(FormularioClienteComponent, {
      data: { cliente },
      width: '42rem',
      maxWidth: '96vw',
      autoFocus: 'first-tabbable',
    });
    referencia.afterClosed().subscribe(resultado => {
      if (resultado) this.invalidar();
    });
  }

  eliminar(cliente: ClienteVista, evento: Event): void {
    evento.stopPropagation();
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: this.txt('CLIENTES.ELIMINAR_TITULO'),
        mensaje: this.txt('CLIENTES.ELIMINAR_MENSAJE'),
        detalle: this.nombre(cliente),
        textoConfirmar: this.txt('APP.ELIMINAR'),
        destructivo: true,
      },
      width: '28rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (!confirmado) return;
      this.clientes.eliminar(cliente.id).subscribe({
        next: () => {
          this.notificador.exito(this.txt('CLIENTES.ELIMINADO'));
          this.invalidar();
        },
        error: (fallo: unknown) => this.notificador.error(fallo),
      });
    });
  }

  /** Texto traducido, para los mensajes que no salen de una plantilla. */
  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
