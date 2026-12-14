import { ChangeDetectionStrategy, Component, Input, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import {
  CATEGORIAS_CORRECCION_IA,
  LARGO_COMENTARIO_CORRECCION_MAX,
  LARGO_COMENTARIO_CORRECCION_MIN,
  LARGO_NOMBRE_BUSQUEDA_IA_MIN,
  NOMBRE_CATEGORIA_CORRECCION_IA,
  PERSONAS_BUSQUEDA_IA_MAX,
  type BusquedaClienteIaVista,
  type CategoriaCorreccionIa,
  type EstadoSincronizacionVista,
  type FiltroMarcaRespuestaIa,
  type FiltroPersonaRespuestaIa,
  type PaginaRespuestasIa,
  type RespuestaIaVista,
} from '@bizzgrowth-crm/contratos';
import type { Observable } from 'rxjs';
import { BadgeEstadoComponent } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { PERMISO_IA } from '../ia/vistas-ia';
import { CorreccionesIaComponent } from './correcciones-ia.component';
import { horaNegocio } from './hora-negocio';
import { InformeIaComponent } from './informe-ia.component';
import { RespuestasIaService, type FiltrosRespuestasIa } from './respuestas-ia.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';

/** Texto de un campo de un formulario enviado; vacío si no está. */
function campo(datos: FormData, nombre: string): string {
  const valor = datos.get(nombre);
  return typeof valor === 'string' ? valor.trim() : '';
}

function numero(texto: string): number | null {
  return /^[1-9]\d{0,11}$/.test(texto) ? Number(texto) : null;
}

export interface GrupoConversacion {
  conversacion: number;
  bandeja: string;
  conPersona: boolean;
  enlace: string | null;
  respuestas: RespuestaIaVista[];
}

/**
 * «Respuestas de la IA» (/008; [ENT l.696–714]).
 *
 * Lo que respondió el agent bot en un rango de días, con la pregunta de la
 * cliente a la que responde, agrupado por conversación y filtrable por
 * fecha, bandeja, conversación, si la IA ya la pasó a una persona y si está
 * marcada. El texto se lee de Chatwoot al abrir la vista; el CRM solo guarda
 * la marca (categoría, qué debía decir, quién y cuándo).
 *
 * Quien tiene `ia:gestionar` marca una respuesta para corregir; volver
 * a marcarla la sustituye. La pestaña «Correcciones pendientes» es la cola de
 * quien responde por el cerebro.
 *
 * 31B: el filtro «Cliente» (nombre o teléfono) se resuelve
 * en el servidor y va en el cuerpo de un `POST`, nunca en la URL; y la pestaña
 * «Informe mensual» resume las correcciones por mes, bandeja y
 * categoría, con su CSV.
 *
 * Los textos van literales y no en `es.json`, que editan varios frentes.
 *
 * Esta lista NO va por la caché común (`recurso()`) a propósito: pagina con
 * «Cargar más», el backend rellena las fechas del formulario, la búsqueda por
 * cliente va en un `POST` y cada respuesta tiene su formulario de marca. Un
 * refresco automático la devolvería a la primera página o movería lo que se
 * está marcando. No tiene botón «Actualizar»; «Filtrar» vuelve a pedirla. Las
 * pestañas «Correcciones» e «Informe» sí van por la caché.
 */
@Component({
  selector: 'app-respuestas-ia',
  standalone: true,
  imports: [SELECTOR_CRM,
    MatButtonModule,
    BadgeEstadoComponent,
    CabeceraPaginaComponent,
    CargandoMarcaComponent,
    EstadoVacioComponent,
    CorreccionesIaComponent,
    InformeIaComponent,
  ],
  templateUrl: './respuestas-ia.component.html',
  styleUrl: './respuestas-ia.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RespuestasIaComponent implements OnInit {
  /**
   * Dentro de «Inteligencia artificial › Qué hizo la IA»: la
   * cabecera de página la pone la sección; aquí queda una frase corta.
   */
  @Input() enCategoria = false;

  private servicio = inject(RespuestasIaService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private almacen = inject(AlmacenDatos);

  readonly puedeMarcar = puedeEscribir(this.sesion, PERMISO_IA);
  readonly categorias = CATEGORIAS_CORRECCION_IA;
  readonly nombreCategoria = NOMBRE_CATEGORIA_CORRECCION_IA;
  readonly largoMin = LARGO_COMENTARIO_CORRECCION_MIN;
  readonly largoMax = LARGO_COMENTARIO_CORRECCION_MAX;
  readonly hora = horaNegocio;
  readonly personasBusquedaMax = PERSONAS_BUSQUEDA_IA_MAX;

  readonly vista = signal<'respuestas' | 'correcciones' | 'informe'>('respuestas');
  readonly filtros = signal<FiltrosRespuestasIa>({});
  readonly items = signal<RespuestaIaVista[]>([]);
  readonly sincronizacion = signal<EstadoSincronizacionVista | null>(null);
  readonly siguiente = signal<string | null>(null);
  readonly conversacionesEnRango = signal(0);
  readonly conversacionesLeidas = signal(0);
  readonly conversacionesConError = signal(0);
  /** Qué se buscó por cliente (el tipo, no el término) y cuántas conversaciones tiene esa persona. */
  readonly busqueda = signal<BusquedaClienteIaVista | null>(null);
  readonly cargando = signal(true);
  readonly cargandoMas = signal(false);
  readonly fallo = signal<string | null>(null);
  /** Respuesta con el formulario de marca abierto. */
  readonly marcando = signal<number | null>(null);
  readonly guardando = signal(false);

  readonly bandejas = computed(() => this.sincronizacion()?.bandejas ?? []);

  /** Las respuestas agrupadas por conversación, en el orden en que llegan. */
  readonly grupos = computed<GrupoConversacion[]>(() => {
    const cuenta = this.sincronizacion()?.cuentaChatwoot ?? null;
    const grupos: GrupoConversacion[] = [];
    const porId = new Map<number, GrupoConversacion>();
    for (const item of this.items()) {
      let grupo = porId.get(item.conversacion);
      if (!grupo) {
        grupo = {
          conversacion: item.conversacion,
          bandeja: item.bandeja,
          conPersona: item.conPersona,
          enlace: this.servicio.enlace(cuenta, item.conversacion),
          respuestas: [],
        };
        porId.set(item.conversacion, grupo);
        grupos.push(grupo);
      }
      grupo.respuestas.push(item);
    }
    return grupos;
  });

  ngOnInit(): void {
    this.cargar();
  }

  elegirVista(vista: 'respuestas' | 'correcciones' | 'informe'): void {
    this.vista.set(vista);
  }

  /** Primera página con los filtros actuales (el backend pone el rango por defecto: los últimos 7 días). */
  cargar(): void {
    this.cargando.set(true);
    this.fallo.set(null);
    this.marcando.set(null);
    this.pedir().subscribe({
      next: pagina => {
        this.items.set(pagina.items);
        this.busqueda.set(pagina.busqueda ?? null);
        this.sincronizacion.set(pagina.sincronizacion);
        this.siguiente.set(pagina.siguiente);
        this.conversacionesEnRango.set(pagina.conversacionesEnRango);
        this.conversacionesLeidas.set(pagina.conversacionesLeidas);
        this.conversacionesConError.set(pagina.conversacionesConError);
        // Las fechas que aplicó el backend quedan en el formulario.
        this.filtros.update(f => ({ ...f, desde: pagina.desde, hasta: pagina.hasta }));
        this.cargando.set(false);
      },
      error: (error: unknown) => {
        this.fallo.set(this.textoError(error, 'No pudimos cargar las respuestas de la IA. Vuelve a intentarlo.'));
        this.cargando.set(false);
      },
    });
  }

  cargarMas(): void {
    const cursor = this.siguiente();
    if (!cursor || this.cargandoMas()) return;
    this.cargandoMas.set(true);
    this.pedir(cursor).subscribe({
      next: pagina => {
        this.items.update(actuales => [...actuales, ...pagina.items]);
        this.siguiente.set(pagina.siguiente);
        this.conversacionesLeidas.update(n => n + pagina.conversacionesLeidas);
        this.conversacionesConError.update(n => n + pagina.conversacionesConError);
        this.cargandoMas.set(false);
      },
      error: (error: unknown) => {
        this.notificador.error(error, 'No pudimos cargar más respuestas. Vuelve a intentarlo.');
        this.cargandoMas.set(false);
      },
    });
  }

  filtrar(evento: Event): void {
    evento.preventDefault();
    const datos = new FormData(evento.target as HTMLFormElement);
    const conversacionTexto = campo(datos, 'conversacion');
    const conversacion = numero(conversacionTexto);
    if (conversacionTexto && conversacion === null) {
      this.notificador.aviso('Escribe el número de la conversación, el que sale en Chatwoot.');
      return;
    }
    const cliente = campo(datos, 'cliente');
    // La misma regla que el backend: un nombre necesita al menos 3 letras (con menos, casi todo coincide).
    if (cliente && !/\d/.test(cliente) && (cliente.match(/\p{L}/gu) ?? []).length < LARGO_NOMBRE_BUSQUEDA_IA_MIN) {
      this.notificador.aviso(`Escribe al menos ${LARGO_NOMBRE_BUSQUEDA_IA_MIN} letras del nombre, o el teléfono.`);
      return;
    }
    this.filtros.set({
      desde: campo(datos, 'desde') || undefined,
      hasta: campo(datos, 'hasta') || undefined,
      bandeja: numero(campo(datos, 'bandeja')),
      conversacion,
      persona: (campo(datos, 'persona') || 'todas') as FiltroPersonaRespuestaIa,
      marca: (campo(datos, 'marca') || 'todas') as FiltroMarcaRespuestaIa,
      ...(cliente ? { cliente } : {}),
    });
    this.cargar();
  }

  /** Con cliente, la búsqueda (`POST`, el término en el cuerpo); sin él, la lista de siempre. */
  private pedir(cursor: string | null = null): Observable<PaginaRespuestasIa> {
    const filtros = this.filtros();
    const cliente = filtros.cliente?.trim();
    if (cliente) return cursor ? this.servicio.buscar({ ...filtros, cliente }, cursor) : this.servicio.buscar({ ...filtros, cliente });
    return cursor ? this.servicio.listar(filtros, cursor) : this.servicio.listar(filtros);
  }

  //**** Marcar ****//

  abrirMarca(item: RespuestaIaVista): void {
    this.marcando.set(this.marcando() === item.mensajeId ? null : item.mensajeId);
  }

  guardarMarca(evento: Event, item: RespuestaIaVista): void {
    evento.preventDefault();
    if (this.guardando()) return;
    const datos = new FormData(evento.target as HTMLFormElement);
    const categoria = campo(datos, 'categoria') as CategoriaCorreccionIa;
    const comentario = campo(datos, 'comentario');
    if (!(CATEGORIAS_CORRECCION_IA as readonly string[]).includes(categoria)) {
      this.notificador.aviso('Elige una categoría.');
      return;
    }
    const largo = Array.from(comentario).length;
    if (largo < LARGO_COMENTARIO_CORRECCION_MIN || largo > LARGO_COMENTARIO_CORRECCION_MAX) {
      this.notificador.aviso(`Escribe qué debía decir (entre ${LARGO_COMENTARIO_CORRECCION_MIN} y ${LARGO_COMENTARIO_CORRECCION_MAX} caracteres).`);
      return;
    }
    this.guardando.set(true);
    this.servicio.marcar(item.mensajeId, { conversacion: item.conversacion, categoria, comentario }).subscribe({
      next: marca => {
        this.items.update(lista => lista.map(i => (i.mensajeId === item.mensajeId ? { ...i, marca } : i)));
        this.marcando.set(null);
        this.guardando.set(false);
        // La cola y el informe de correcciones cambian.
        this.almacen.invalidar('respuestas-ia:correcciones', 'respuestas-ia:informe');
        this.notificador.exito(item.marca ? 'Marca cambiada. Vuelve a la cola de correcciones.' : 'Marcada para corregir. Quedó en la cola de correcciones.');
      },
      error: (error: unknown) => {
        this.notificador.error(error, 'No pudimos guardar la marca. Vuelve a intentarlo.');
        this.guardando.set(false);
      },
    });
  }

  private textoError(error: unknown, respaldo: string): string {
    if (esErrorApi(error) && error.estado === 403) return 'Tu usuario no tiene permiso para ver las respuestas de la IA. Pídelo a administración.';
    return esErrorApi(error) ? error.mensaje : respaldo;
  }
}
