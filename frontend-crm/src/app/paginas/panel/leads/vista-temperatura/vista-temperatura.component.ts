import {
  CdkDrag,
  CdkDragPlaceholder,
  CdkDropList,
  type CdkDragDrop,
} from '@angular/cdk/drag-drop';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterLink } from '@angular/router';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  PERMISO_PIPELINE,
  SIN_ASIGNAR,
  type Canal,
  type ColumnaKanban,
  type EstadoLead,
  type EstadoSla,
  type LeadVista,
  type NivelLead,
  type TarjetaLead,
} from '@bizzgrowth-crm/contratos';
import { AyudaComponent } from '../../../../core/shared/components/ayuda/ayuda.component';
import { AparecerDirective } from '../../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../../core/shared/components/icono/icono.component';
import { LogoCanalComponent } from '../../../../core/shared/components/logo-canal/logo-canal.component';
import { PedirTextoDialogComponent } from '../../../../core/shared/components/pedir-texto-dialog/pedir-texto-dialog.component';
import { AlmacenDatos } from '../../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../../core/shared/datos/recurso';
import { NotificadorService } from '../../../../core/shared/services/notificador.service';
import { ScoringService } from '../../../../core/shared/services/scoring.service';
import { SesionService, puedeEscribir } from '../../../../core/shared/services/sesion.service';
import { ETIQUETA_TIEMPO_RESPUESTA, horaNegocio } from '../../../../core/shared/utilidades/formato';
import { coincideBusqueda, plano } from '../busqueda-lead';
import { SELECTOR_CRM } from '../../../../core/shared/components/selector';
import { ConfigurarScoringComponent } from '../reglas-temperatura/configurar-scoring.component';
import { ZONA } from '../../../../core/shared/utilidades/formato';

/** Lo que el panel sabe de una columna: lo cargado, el total real y por dónde seguir. */
interface EstadoColumna {
  tarjetas: TarjetaLead[];
  total: number;
  siguienteCursor: string | null;
  cargandoMas: boolean;
}

type Tablero = Record<NivelLead, EstadoColumna>;

/**
 * Lo que trajo «Ver más» en una columna, aparte de la respuesta del recurso:
 * el refresco de fondo cambia las primeras 20 y esto se vuelve a juntar
 * encima sin perderlo ni duplicarlo.
 */
interface ExtraColumna {
  tarjetas: TarjetaLead[];
  /** Se pulsó «Ver más» en esta columna: el cursor ya es el de lo extra, no el de la primera página. */
  usada: boolean;
  siguienteCursor: string | null;
  cargandoMas: boolean;
}

type Extras = Record<NivelLead, ExtraColumna>;

/** Una columna tal como se dibuja, ya filtrada. */
export interface ColumnaVista {
  nivel: NivelLead;
  titulo: string;
  descripcion: string;
  total: number;
  cargadas: number;
  visibles: TarjetaLead[];
  quedan: number;
  siguienteCursor: string | null;
  cargandoMas: boolean;
}

/** Lo que la vista le pide a Leads al pulsar una tarjeta: abrir su ficha en modo pipeline. */
export interface TarjetaPulsada {
  lead: LeadVista;
  tarjeta: TarjetaLead;
}

const NIVELES: readonly NivelLead[] = ['caliente', 'tibio', 'frio'];

/** Estados del tiempo de respuesta, en su orden, para el filtro (textos del mapa único). */
const PLAZOS_EN_ORDEN: readonly EstadoSla[] = ['a_tiempo', 'por_vencer', 'vencido', 'critico'];

function tableroVacio(): Tablero {
  const columna = (): EstadoColumna => ({ tarjetas: [], total: 0, siguienteCursor: null, cargandoMas: false });
  return { caliente: columna(), tibio: columna(), frio: columna() };
}

function extrasVacios(): Extras {
  const columna = (): ExtraColumna => ({ tarjetas: [], usada: false, siguienteCursor: null, cargandoMas: false });
  return { caliente: columna(), tibio: columna(), frio: columna() };
}

/**
 * Leads · vista «Por temperatura».
 *
 * Hasta era la página suelta «Pipeline» (`/panel/pipeline`,
 * que ahora lleva aquí). Se movió dentro de Leads y se le quitó lo que Leads
 * ya hace: crear un lead, abrir la ficha, convertir, eliminar y los filtros
 * por texto y canal (llegan como entradas desde Leads). Al pulsar una tarjeta
 * se avisa a Leads (`abrir`), que abre la ficha en modo pipeline con el porqué
 * del orden, el cambio de temperatura con motivo y «Ya le respondí».
 *
 * Las tres columnas cuentan todo lo abierto: el score ordena la atención y
 * nunca descarta a nadie («aquí no hay cliente pequeño»). Por eso
 * la columna más baja se llama «Frío» y no «Descartado». Los leads `perdido`
 * se ocultan por defecto y vuelven con
 * «Mostrar perdidos»: no se borra nada.
 *
 * Rediseño:
 * - cada columna trae 20 tarjetas y «Ver más» trae otras 20; el total real va
 *   en su cabecera (antes llegaban hasta 300 de golpe y la columna no tenía fin);
 * - filtros sobre lo cargado (los de Leads, más tiempo de respuesta y
 *   asesora); por debajo de ~1100 px, pestañas en vez de tres listas apiladas;
 * - sin «Recalcular» ni «Actualizar»: el servidor recalcula solo y la lectura
 *   va con caché y refresco automático (`core/shared/datos/recurso.ts`).
 *
 * Arrastrar una tarjeta a otra columna es reclasificar a mano: siempre pide
 * una justificación, porque contradice al motor y alguien tendrá que explicarlo
 * después.
 *
 * una tarjeta con la temperatura puesta a mano
 * (`temperaturaFijada`: en la ficha o con la etiqueta de Chatwoot, o aquí) lleva la
 * insignia «a mano», con quién, dónde y cuándo, y se puede volver a arrastrar: la
 * última decisión de una persona manda (antes, a, el CRM respondía 409).
 *
 * Las reglas de temperatura (criterios, columnas y plazo de respuesta) se abren aquí,
 * con el engranaje «Reglas de temperatura», para quien tiene `routing:leer` (la API exige lo mismo).
 */
@Component({
  selector: 'app-vista-temperatura',
  standalone: true,
  imports: [SELECTOR_CRM,
    CdkDrag,
    CdkDragPlaceholder,
    CdkDropList,
    FormsModule,
    MatButtonModule,
    MatDialogModule,
    MatTooltipModule,
    RouterLink,
    TranslateModule,
    AparecerDirective,
    AyudaComponent,
    CargandoMarcaComponent,
    EstadoVacioComponent,
    IconoComponent,
    LogoCanalComponent,
  ],
  templateUrl: './vista-temperatura.component.html',
  styleUrl: './vista-temperatura.component.scss',
})
export class VistaTemperaturaComponent {
  private traductor = inject(TranslateService);
  private scoring = inject(ScoringService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private almacen = inject(AlmacenDatos);

  /** Búsqueda de Leads (nombre o celular). */
  readonly busqueda = input('');
  /** Canal elegido en Leads; vacío, todos. */
  readonly canal = input('');

  /** Se pulsó una tarjeta: Leads abre la ficha y resuelve convertir y eliminar. */
  readonly abrir = output<TarjetaPulsada>();

  // Filtros propios de esta vista, sobre lo cargado. «Mostrar perdidos» es el
  // único que vuelve a pedir datos: los perdidos no llegan si no se piden (y
  // cambian la clave).
  readonly mostrarPerdidos = signal(false);
  readonly filtroPlazo = signal<EstadoSla | ''>('');
  readonly filtroAsesora = signal<string>('');

  /** Columna visible en pantallas estrechas (pestañas). */
  readonly pestana = signal<NivelLead>('caliente');

  readonly plazos = PLAZOS_EN_ORDEN.map(valor => ({ valor, texto: ETIQUETA_TIEMPO_RESPUESTA[valor] }));
  readonly sinAsignar = SIN_ASIGNAR;

  readonly puedeReclasificar = puedeEscribir(this.sesion, 'lead:leer');
  readonly puedeVerPipelineAsesoras = this.sesion.puede(PERMISO_PIPELINE.leer);
  /** El engranaje de las reglas de temperatura: con el permiso que exige su API. */
  readonly verReglas = this.sesion.puede('routing:leer');

  /**
   * El tablero (primeras 20 de cada columna, total y cursor) con caché y
   * refresco automático: sin botón «Actualizar». Con un diálogo modal abierto
   * (la ficha, las reglas, el motivo del arrastre) el mecanismo no pide nada.
   * La vista se abre con `lead:leer`, el permiso del módulo y de su API.
   */
  readonly kanban = recurso(
    () => `scoring:kanban:${this.mostrarPerdidos()}`,
    () => this.scoring.kanban({ incluirPerdidos: this.mostrarPerdidos() }),
  );

  /** Lo que trajo «Ver más», por columna. Se vacía al escribir y al cambiar «Mostrar perdidos». */
  private readonly extras = signal<Extras>(extrasVacios());

  /**
   * Foto del tablero mientras dura un arrastre. El mecanismo pausa con
   * diálogos pero no con un arrastre, así que un refresco que llegue a medio
   * arrastre no debe redibujar las listas que el CDK está moviendo: se pinta
   * la foto hasta soltar (y al soltar se abre el diálogo del motivo, que sí
   * pausa).
   */
  private readonly congelado = signal<Tablero | null>(null);

  /** Tras soltar una tarjeta, el navegador dispara un clic: no debe abrir la ficha. */
  private arrastreReciente = false;

  /**
   * Primeras 20 del recurso + lo de «Ver más». Si el refresco trae entre las
   * primeras un lead que estaba en lo extra (de cualquier columna), manda el
   * dato nuevo y el extra se descarta: ni se pierde lo cargado ni se repite.
   */
  private readonly tableroVivo = computed<Tablero>(() => {
    const datos = this.kanban.datos();
    const extras = this.extras();
    const tablero = tableroVacio();
    if (!datos) return tablero;
    const enPrimeras = new Set(NIVELES.flatMap(nivel => datos[nivel].map(t => t.leadId)));
    for (const nivel of NIVELES) {
      const primeras = datos[nivel];
      const resumen = datos.columnas?.[nivel];
      const extra = extras[nivel];
      tablero[nivel] = {
        tarjetas: [...primeras, ...extra.tarjetas.filter(t => !enPrimeras.has(t.leadId))],
        // Con un backend anterior (sin `columnas`), el total es lo que llegó.
        total: resumen?.total ?? primeras.length,
        siguienteCursor: extra.usada ? extra.siguienteCursor : (resumen?.siguienteCursor ?? null),
        cargandoMas: extra.cargandoMas,
      };
    }
    return tablero;
  });

  readonly tablero = computed<Tablero>(() => this.congelado() ?? this.tableroVivo());

  readonly slaMinutos = computed(() => this.kanban.datos()?.slaMinutos ?? 30);

  /** Hora de lo que se ve, para el aviso de refresco fallido. */
  readonly horaDatos = computed(() => {
    const fecha = this.kanban.actualizadoEn();
    return fecha ? horaNegocio(fecha.toISOString()) : '';
  });

  /** Asesoras que aparecen en lo cargado, para el filtro. */
  readonly asesoras = computed(() => {
    const vistas = new Map<string, string>();
    for (const nivel of NIVELES) {
      for (const tarjeta of this.tablero()[nivel].tarjetas) {
        if (tarjeta.asignadoA) vistas.set(tarjeta.asignadoA.id, tarjeta.asignadoA.nombre || 'Sin nombre');
      }
    }
    return [...vistas.entries()].map(([id, nombre]) => ({ id, nombre })).sort((a, b) => a.nombre.localeCompare(b.nombre));
  });

  /** Los filtros propios de esta vista (los de Leads los quita Leads). */
  readonly hayFiltrosPropios = computed(() => Boolean(this.filtroPlazo() || this.filtroAsesora()));

  /** Cualquier filtro sobre lo cargado, también los de Leads: para avisar de que se ve una parte. */
  readonly hayFiltros = computed(() => Boolean(this.busqueda().trim() || this.canal() || this.hayFiltrosPropios()));

  readonly columnas = computed<ColumnaVista[]>(() => {
    const tablero = this.tablero();
    const pasa = this.filtro();
    return NIVELES.map(nivel => {
      const columna = tablero[nivel];
      return {
        nivel,
        titulo: this.txt(`PIPELINE.${nivel.toUpperCase()}`),
        descripcion: this.txt(`PIPELINE.${nivel.toUpperCase()}_AYUDA`),
        total: columna.total,
        cargadas: columna.tarjetas.length,
        visibles: columna.tarjetas.filter(pasa),
        quedan: Math.max(0, columna.total - columna.tarjetas.length),
        siguienteCursor: columna.siguienteCursor,
        cargandoMas: columna.cargandoMas,
      };
    });
  });

  readonly total = computed(() => NIVELES.reduce((suma, nivel) => suma + this.tablero()[nivel].total, 0));

  /** Leads cargados cuyo plazo de primera respuesta ya se incumplió. */
  readonly enRiesgo = computed(() =>
    NIVELES.flatMap(nivel => this.tablero()[nivel].tarjetas).filter(
      tarjeta => tarjeta.sla === 'vencido' || tarjeta.sla === 'critico',
    ).length,
  );

  /**
   * «Ver más»: las siguientes tarjetas de una columna (petición suelta, fuera
   * de la caché). Lo nuevo manda: si un lead ya estaba en lo extra de otra
   * columna (cambió de temperatura), se quita de allí; si está entre las
   * primeras 20 del recurso, no se repite.
   */
  verMas(nivel: NivelLead): void {
    const columna = this.tablero()[nivel];
    if (!columna.siguienteCursor || columna.cargandoMas) return;
    const perdidos = this.mostrarPerdidos();
    this.actualizarExtra(nivel, { cargandoMas: true });
    this.scoring.columna(nivel, columna.siguienteCursor, { incluirPerdidos: perdidos }).subscribe({
      next: (pagina: ColumnaKanban) => {
        // La persona cambió «Mostrar perdidos» mientras tanto: esta página es de otra vista.
        if (perdidos !== this.mostrarPerdidos()) return;
        const nuevos = new Set(pagina.tarjetas.map(t => t.leadId));
        const datos = this.kanban.datos();
        const enPrimeras = new Set(NIVELES.flatMap(n => (datos?.[n] ?? []).map(t => t.leadId)));
        this.extras.update(extras => {
          const siguiente: Extras = { ...extras };
          for (const otro of NIVELES) {
            siguiente[otro] = { ...extras[otro], tarjetas: extras[otro].tarjetas.filter(t => !nuevos.has(t.leadId)) };
          }
          siguiente[nivel] = {
            tarjetas: [...siguiente[nivel].tarjetas, ...pagina.tarjetas.filter(t => !enPrimeras.has(t.leadId))],
            usada: true,
            siguienteCursor: pagina.siguienteCursor,
            cargandoMas: false,
          };
          return siguiente;
        });
      },
      error: (error: unknown) => {
        this.actualizarExtra(nivel, { cargandoMas: false });
        this.notificador.error(error);
      },
    });
  }

  /** «Reglas de temperatura»: el servidor recalcula al guardar y el diálogo invalida `scoring`. */
  abrirReglas(): void {
    this.dialogo.open(ConfigurarScoringComponent, { width: '46rem', maxWidth: '96vw', autoFocus: 'first-tabbable' });
  }

  alternarPerdidos(valor: boolean): void {
    // Otra clave del recurso: lo de «Ver más» era de la vista anterior.
    this.extras.set(extrasVacios());
    this.mostrarPerdidos.set(valor);
  }

  /** Quita los filtros propios; búsqueda y canal se quitan en Leads. */
  limpiarFiltros(): void {
    this.filtroPlazo.set('');
    this.filtroAsesora.set('');
  }

  /**
   * Leads llama aquí después de escribir desde la ficha o sus diálogos
   * (cambiar temperatura, «Ya le respondí», convertir, eliminar, crear): lo de
   * «Ver más» se descarta porque pudo cambiar de columna o dejar de existir.
   * Las lecturas las invalida Leads.
   */
  descartarExtras(): void {
    this.extras.set(extrasVacios());
  }

  identidad(_indice: number, tarjeta: TarjetaLead): string {
    return tarjeta.leadId;
  }

  /** la temperatura la puso una persona (no el cálculo automático). */
  fijada(tarjeta: TarjetaLead): boolean {
    return !!tarjeta.temperaturaFijada;
  }

  /** Se puede arrastrar con permiso, a mano o no (la última decisión de una persona manda). */
  arrastrable(_tarjeta: TarjetaLead): boolean {
    return this.puedeReclasificar;
  }

  /** Quién la fijó y cuándo, para la ayuda de la insignia. */
  ayudaFijada(tarjeta: TarjetaLead): string {
    const fijada = tarjeta.temperaturaFijada;
    if (!fijada) return '';
    const fecha = new Date(fijada.en);
    return this.txt('PIPELINE.FIJADA_AYUDA', {
      donde: this.txt(`PIPELINE.FIJADA_DONDE_${String(fijada.vista ?? 'ficha_chatwoot').toUpperCase()}`),
      por: fijada.por || this.txt('PIPELINE.FIJADA_ALGUIEN'),
      fecha: Number.isNaN(fecha.getTime()) ? '' : fecha.toLocaleDateString('es-CO', { timeZone: ZONA, day: 'numeric', month: 'short' }),
    });
  }

  idColumna(nivel: NivelLead): string {
    return `columna-${nivel}`;
  }

  idsConectados(): string[] {
    return this.puedeReclasificar
      ? ['columna-caliente', 'columna-tibio', 'columna-frio']
      : [];
  }


  /** Texto del tiempo de respuesta (mapa único de `formato.ts`). */
  etiquetaPlazo(sla: EstadoSla): string {
    return ETIQUETA_TIEMPO_RESPUESTA[sla] ?? sla;
  }

  /** Espera en horas o minutos, según lo que se lea mejor. */
  espera(horas: number): string {
    if (horas < 1) {
      return this.txt('PIPELINE.ESPERA_MINUTOS', { minutos: Math.max(1, Math.round(horas * 60)) });
    }
    if (horas < 48) return this.txt('PIPELINE.ESPERA_HORAS', { horas: Math.round(horas) });
    return this.txt('PIPELINE.ESPERA_DIAS', { dias: Math.round(horas / 24) });
  }

  alEmpezarArrastre(): void {
    this.arrastreReciente = true;
    this.congelado.set(this.tableroVivo());
  }

  alTerminarArrastre(): void {
    this.congelado.set(null);
    // El clic que sigue al soltar llega en esta misma vuelta del bucle de eventos.
    setTimeout(() => (this.arrastreReciente = false));
  }

  /**
   * Clic en la tarjeta: pide a Leads la ficha, salvo que venga de un arrastre
   * o que la persona esté seleccionando texto (copiar el celular no abre
   * nada). Con teclado se usa el botón del nombre.
   */
  alPulsarTarjeta(tarjeta: TarjetaLead): void {
    if (this.arrastreReciente) return;
    const seleccion = typeof window.getSelection === 'function' ? (window.getSelection()?.toString() ?? '') : '';
    if (seleccion) return;
    this.pedirFicha(tarjeta);
  }

  verFicha(tarjeta: TarjetaLead, evento: Event): void {
    // Sin esto, el clic llegaría también a la tarjeta y la ficha se pediría dos veces.
    evento.stopPropagation();
    if (this.arrastreReciente) return;
    this.pedirFicha(tarjeta);
  }

  /** La ficha la abre Leads (la misma de la lista), en modo pipeline con esta tarjeta. */
  pedirFicha(tarjeta: TarjetaLead): void {
    this.abrir.emit({ lead: this.leadDe(tarjeta), tarjeta });
  }

  /**
   * Soltar una tarjeta en otra columna. Se pide justificación antes de mover
   * nada: si la persona cancela, el tablero se queda como estaba.
   */
  soltar(evento: CdkDragDrop<TarjetaLead[]>, destino: NivelLead): void {
    const tarjeta = evento.item.data as TarjetaLead;
    // también una puesta a mano (la última decisión de una persona manda; el CRM ya no responde 409).
    if (!tarjeta || tarjeta.nivel === destino) return;

    const referencia = this.dialogo.open(PedirTextoDialogComponent, {
      data: {
        titulo: this.txt('PIPELINE.RECLASIFICAR_TITULO'),
        etiqueta: this.txt('PIPELINE.RECLASIFICAR_ETIQUETA'),
        ayuda: this.txt('PIPELINE.RECLASIFICAR_AYUDA', {
          nombre: tarjeta.nombre,
          nivel: this.txt(`PIPELINE.${destino.toUpperCase()}`),
        }),
        minimo: 3,
        maximo: 300,
        textoConfirmar: this.txt('PIPELINE.RECLASIFICAR_CONFIRMAR'),
      },
      width: '32rem',
      maxWidth: '94vw',
      autoFocus: 'first-tabbable',
    });

    referencia.afterClosed().subscribe((justificacion: string | undefined) => {
      if (!justificacion) {
        // Sin justificación no se mueve nada; se vuelve a pedir para deshacer
        // el arrastre que el CDK ya dibujó.
        this.kanban.recargar();
        return;
      }
      this.scoring.reclasificar(tarjeta.leadId, destino, justificacion).subscribe({
        next: () => {
          this.notificador.exito(this.txt('PIPELINE.RECLASIFICADO'));
          this.trasEscribir();
        },
        error: (error: unknown) => {
          this.notificador.error(error);
          this.kanban.recargar();
        },
      });
    });
  }

  /**
   * Después de reclasificar arrastrando: lo de «Ver más» se descarta y se
   * invalidan las lecturas que dependen de los leads, aquí y en las demás
   * pantallas (la lista de Leads, el Dashboard y Clientes), como hace Leads.
   */
  private trasEscribir(): void {
    this.descartarExtras();
    this.almacen.invalidar('scoring', 'leads', 'panel', 'clientes');
  }

  /**
   * Predicado de los filtros sobre lo cargado. Búsqueda y canal son los de
   * Leads, con la misma regla de búsqueda (`coincideBusqueda`): la tarjeta no
   * trae lo que escribió el lead, así que aquí busca por nombre y celular.
   */
  private filtro(): (tarjeta: TarjetaLead) => boolean {
    const aguja = plano(this.busqueda());
    const digitos = this.busqueda().replace(/\D/g, '');
    const canal = this.canal();
    const plazo = this.filtroPlazo();
    const asesora = this.filtroAsesora();
    return tarjeta => {
      if (aguja && !coincideBusqueda({ nombre: tarjeta.nombre, telefono: tarjeta.telefono, notas: null }, aguja, digitos)) {
        return false;
      }
      if (canal && tarjeta.canal !== canal) return false;
      if (plazo && tarjeta.sla !== plazo) return false;
      if (asesora === SIN_ASIGNAR && tarjeta.asignadoA) return false;
      if (asesora && asesora !== SIN_ASIGNAR && tarjeta.asignadoA?.id !== asesora) return false;
      return true;
    };
  }

  private actualizarExtra(nivel: NivelLead, cambios: Partial<ExtraColumna>): void {
    this.extras.update(extras => ({ ...extras, [nivel]: { ...extras[nivel], ...cambios } }));
  }

  /** La ficha y los diálogos de Leads piden un `LeadVista`: se arma con lo que trae la tarjeta. */
  private leadDe(tarjeta: TarjetaLead): LeadVista {
    return {
      id: tarjeta.leadId,
      nombre: tarjeta.nombre,
      telefono: tarjeta.telefono,
      canal: tarjeta.canal as Canal,
      estado: tarjeta.estado as EstadoLead,
      // El tablero no muestra convertidos: si está aquí, no tiene cliente.
      clienteId: null,
      // Lo que escribió no viaja en la tarjeta (minimización); la ficha no lo muestra en este modo.
      notas: null,
      utmOrigen: tarjeta.utmOrigen ?? '',
      utmCampana: tarjeta.utmCampana ?? null,
      asignadoA: tarjeta.asignadoA ?? null,
      // La tarjeta no trae el servicio de interés: la edición lo deja como está si no se toca.
      servicioInteresId: null,
    };
  }

  private txt(clave: string, params?: Record<string, unknown>): string {
    return String(this.traductor.instant(clave, params));
  }
}
