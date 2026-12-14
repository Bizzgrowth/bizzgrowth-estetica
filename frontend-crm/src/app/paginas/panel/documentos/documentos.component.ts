import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatTooltipModule } from '@angular/material/tooltip';
import { RouterLink } from '@angular/router';
import {
  DIAS_POR_VENCER,
  ESTADOS_DOCUMENTO,
  HORAS_CHECK_OBLIGATORIO,
  LARGO_CONSULTA_DOCUMENTAL,
  MINIMO_RESPONSABLES,
  NOMBRE_ESTADO_DOCUMENTO,
  NOMBRE_ESTADO_VENCIMIENTO,
  NOMBRE_TIPO_AVISO,
  NOMBRE_TIPO_PERSONA,
  RESULTADOS_BUSQUEDA,
  type CatalogoDocumental,
  type CategoriaDocumentalVista,
  type CriticidadVencimiento,
  type DocumentoVista,
  type EstadoDocumento,
  type ResultadoBusquedaDocumental,
  type SemaforoVencimiento,
  type VencimientoVista,
} from '@bizzgrowth-crm/contratos';
import { BadgeEstadoComponent, type TonoBadge } from '../../../core/shared/components/badge-estado/badge-estado.component';
import { PestanasModuloComponent } from '../../../core/shared/components/pestanas-modulo/pestanas-modulo.component';
import { pestanasDocumentos } from './pestanas-documentos';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { ConfirmarDialogComponent, type DatosConfirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { DocumentalService } from '../../../core/shared/services/documental.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { AsistenteDocumentalComponent } from './asistente-documental.component';
import { CargarDocumentoComponent, enumerar } from './cargar-documento.component';
import { EditarDocumentoComponent } from './editar-documento.component';
import { EnviarDocumentoComponent } from './enviar-documento.component';
import { ResponsablesVencimientoComponent } from './responsables-vencimiento.component';
import { TONO_ESTADO_DOCUMENTO, avisoLecturaTexto, fechaDocumento } from './estado-documento';

/** Cómo se lee cada color del semáforo. El color nunca va solo: siempre con su texto. */
export const SEMAFORO: Readonly<Record<SemaforoVencimiento, { etiqueta: string; tono: TonoBadge }>> = {
  verde: { etiqueta: 'Verde', tono: 'exito' },
  amarillo: { etiqueta: 'Amarillo', tono: 'aviso' },
  rojo: { etiqueta: 'Rojo', tono: 'error' },
  vencido: { etiqueta: 'Vencido', tono: 'error' },
  resuelto: { etiqueta: 'Resuelto', tono: 'neutro' },
};

export { TONO_ESTADO_DOCUMENTO };

const NOMBRE_CRITICIDAD: Readonly<Record<CriticidadVencimiento, string>> = { critico: 'Crítico', alto: 'Alto' };

/**
 * «Documentos y vencimientos» (P7; frente E-P7). Con `documento:leer`, la ruta
 * y la API exigen lo mismo; además, cada documento solo se ve si la matriz rol
 * ↔ categoría se lo da al rol.
 *
 * **Vencimientos**: semáforo, filtros por responsable, categoría
 *   y estado, y el check («en trámite» o «resuelto») de quien es responsable o,
 *   con ámbito «todos», de cualquiera (lo decide el servidor: `puedeConfirmar`).
 * **Buscar**: lenguaje natural, top-5, con descarga.
 * **Documentos**: listado con su vigencia y el filtro de
 *   incompletos (pendientes de digitalización).
 * - **Cargar**: en un panel encima (`cargar-documento.component.ts`).
 * - **Responsables** de un vencimiento: se cambian en un panel encima
 *   (`responsables-vencimiento.component.ts`), así se arregla «Faltan
 *   responsables».
 * - Sin categorías para el rol, la pantalla lo dice y quién las asigna.
 *
 * El acceso por rol, las alarmas y la lectura del texto son la pestaña
 * «Configuración» (`configuracion-documental.component.ts`), con su permiso.
 *
 * El catálogo, los vencimientos y el listado van por el mecanismo común
 * (`core/shared/datos/recurso.ts`): se refrescan solos y por eso ya no hay
 * botón «Actualizar».
 */
@Component({
  selector: 'app-documentos',
  standalone: true,
  imports: [SELECTOR_CRM,
    RouterLink,
    MatButtonModule,
    MatDialogModule,
    MatTooltipModule,
    BadgeEstadoComponent,
    PestanasModuloComponent,
    EstadoVacioComponent,
    CargandoMarcaComponent,
    AparecerDirective,
    IconoComponent,
    AsistenteDocumentalComponent,
  ],
  templateUrl: './documentos.component.html',
  styleUrl: './documentos.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DocumentosComponent {
  private servicio = inject(DocumentalService);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);
  private dialogo = inject(MatDialog);
  private almacen = inject(AlmacenDatos);
  private raiz = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly puedeCargar = puedeEscribir(this.sesion, 'documento:leer');
  /** «Documentos» y, con `documento:administrar`, «Configuración». */
  readonly pestanas = pestanasDocumentos(p => this.sesion.puede(p));
  readonly semaforo = SEMAFORO;
  readonly tonoEstado = TONO_ESTADO_DOCUMENTO;
  readonly nombreEstadoDocumento = NOMBRE_ESTADO_DOCUMENTO;
  readonly nombreEstadoVencimiento = NOMBRE_ESTADO_VENCIMIENTO;
  readonly nombreCriticidad = NOMBRE_CRITICIDAD;
  readonly minimoResponsables = MINIMO_RESPONSABLES;
  /** Con `documento:administrar` elige qué categorías ve cada rol («Configuración»). */
  readonly puedeConfigurar = this.sesion.puede('documento:administrar');
  readonly nombreTipoAviso = NOMBRE_TIPO_AVISO;
  readonly estadosDocumento = ESTADOS_DOCUMENTO;
  readonly diasPorVencer = DIAS_POR_VENCER;
  readonly horasCheck = HORAS_CHECK_OBLIGATORIO;
  readonly resultadosBusqueda = RESULTADOS_BUSQUEDA;
  readonly largoConsulta = LARGO_CONSULTA_DOCUMENTAL;

  // ---- Catálogo ------------------------------------------------------
  private readonly recursoCatalogo = recurso('documentos:catalogo', () => this.servicio.catalogo());
  readonly catalogo = computed<CatalogoDocumental | null>(() => this.recursoCatalogo.datos());
  /** Las categorías que el rol puede ver, en el orden del catálogo. */
  readonly categoriasPermitidas = computed<CategoriaDocumentalVista[]>(() => {
    const c = this.catalogo();
    if (!c) return [];
    const permitidas = new Set(c.permitidas);
    return c.categorias.filter(cat => permitidas.has(cat.codigo));
  });
  /** El rol ve al menos una categoría (sin el catálogo todavía, se asume que sí para no parpadear). */
  readonly tieneCategorias = computed(() => !this.catalogo() || this.categoriasPermitidas().length > 0);

  // ---- Vencimientos --------------------------------------------------
  readonly filtroResponsable = signal('');
  readonly filtroCategoria = signal('');
  readonly filtroEstado = signal<'abiertos' | 'todos'>('abiertos');
  /** Una entrada de caché por combinación de filtros (`documentos:vencimientos:…`). */
  readonly recursoVencimientos = recurso(
    () =>
      `documentos:vencimientos:estado=${this.filtroEstado()}:responsable=${this.filtroResponsable()}:categoria=${this.filtroCategoria()}`,
    () =>
      this.servicio.vencimientos({ estado: this.filtroEstado(), responsableId: this.filtroResponsable(), categoria: this.filtroCategoria() }),
  );
  readonly vencimientos = computed<VencimientoVista[]>(() => this.recursoVencimientos.datos()?.items ?? []);
  /** La columna del check solo ocupa sitio si alguna fila lo tiene (quien es responsable o administra). */
  readonly hayCheck = computed(() => this.vencimientos().some(v => v.puedeConfirmar));
  readonly confirmando = signal<string | null>(null);
  /** El vencimiento que se acaba de abrir desde «Todos los documentos»: se resalta un momento. */
  readonly resaltado = signal<string | null>(null);
  /** Cada documento que tiene un vencimiento en la tabla de arriba (con los filtros de arriba), por su id. */
  private readonly vencimientoPorDocumento = computed(() => {
    const mapa = new Map<string, VencimientoVista>();
    for (const v of this.vencimientos()) if (v.documentoId && !mapa.has(v.documentoId)) mapa.set(v.documentoId, v);
    return mapa;
  });

  // ---- Búsqueda ------------------------------------------------------
  /** «Buscar» (lista de documentos) o «Preguntar a la IA» (respuesta con sus fuentes). */
  readonly pestanaBusqueda = signal<'buscar' | 'preguntar'>('buscar');
  readonly consulta = signal('');
  readonly busqueda = signal<ResultadoBusquedaDocumental | null>(null);
  readonly buscando = signal(false);
  readonly falloBusqueda = signal<string | null>(null);

  // ---- Documentos ----------------------------------------------------
  readonly filtroEstadoDocumento = signal<'' | EstadoDocumento>('');
  readonly recursoDocumentos = recurso(
    () => `documentos:lista:estado=${this.filtroEstadoDocumento()}`,
    () => this.servicio.listar({ estado: this.filtroEstadoDocumento() }),
  );
  readonly documentos = computed<DocumentoVista[]>(() => this.recursoDocumentos.datos()?.items ?? []);
  readonly descargando = signal<string | null>(null);

  /** Categorías del rol que exigen vencimiento: los ejemplos del estado vacío salen de aquí. */
  readonly categoriasConVencimiento = computed(() =>
    enumerar(this.categoriasPermitidas().filter(c => c.exigeVencimiento).map(c => c.nombre.toLowerCase())),
  );
  /** Ejemplo del buscador: la primera categoría del rol que no es negocio. */
  readonly ejemploBusqueda = computed(() => this.categoriasPermitidas().find(c => !c.negocio)?.nombre ?? '');

  fecha(dia: string | null): string {
    return fechaDocumento(dia);
  }

  cuenta(dias: number): string {
    if (dias > 1) return `faltan ${dias} días`;
    if (dias === 1) return 'vence mañana';
    if (dias === 0) return 'vence hoy';
    return dias === -1 ? 'venció hace 1 día' : `venció hace ${-dias} días`;
  }

  /** «Cargar documento» en un panel encima; al cargar, la lista (y los vencimientos, si trae uno) se vuelven a pedir. */
  abrirCarga(): void {
    if (!this.puedeCargar) return;
    this.dialogo
      .open<CargarDocumentoComponent, void, DocumentoVista | undefined>(CargarDocumentoComponent, {
        width: 'min(56rem, 96vw)',
        maxWidth: '96vw',
        maxHeight: '92vh',
        autoFocus: 'first-tabbable',
      })
      .afterClosed()
      .subscribe(documento => {
        if (!documento) return;
        this.notificador.exito(`Documento cargado: ${documento.titulo}.`);
        this.almacen.invalidar('documentos:lista', 'documentos:vencimientos');
      });
  }

  /** «Faltan responsables: asignar»: quiénes reciben las alarmas de este vencimiento, en un panel encima. */
  asignarResponsables(v: VencimientoVista): void {
    if (!v.puedeConfirmar) return;
    this.dialogo
      .open<ResponsablesVencimientoComponent, VencimientoVista, VencimientoVista | undefined>(ResponsablesVencimientoComponent, {
        data: v,
        width: 'min(36rem, 94vw)',
        autoFocus: 'first-tabbable',
      })
      .afterClosed()
      .subscribe(guardado => {
        if (!guardado) return;
        this.notificador.exito('Responsables guardados.');
        this.almacen.invalidar('documentos:vencimientos');
      });
  }

  readonly avisoLecturaTexto = avisoLecturaTexto;

  personas(d: DocumentoVista): string {
    if (d.personas.length === 0) return '—';
    return d.personas.map(p => (p.tipo === 'cliente' ? 'Cliente (ficha del CRM)' : `${p.nombre} (${NOMBRE_TIPO_PERSONA[p.tipo]})`)).join(', ');
  }

  // ---- Vencimientos --------------------------------------------------

  /** El vencimiento de la tabla de arriba que corresponde a un documento, si está a la vista. */
  vencimientoDe(documentoId: string): VencimientoVista | null {
    return this.vencimientoPorDocumento().get(documentoId) ?? null;
  }

  /** «Ver en Vencimientos»: lleva a la fila de arriba, la enfoca y la resalta un momento. */
  verVencimiento(id: string): void {
    const fila = this.raiz.nativeElement.querySelector<HTMLElement>(`[data-vencimiento="${CSS.escape(id)}"]`);
    if (!fila) return;
    fila.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    fila.focus({ preventScroll: true });
    this.resaltado.set(id);
    setTimeout(() => {
      if (this.resaltado() === id) this.resaltado.set(null);
    }, 2500);
  }

  /** Cambiar un filtro cambia la clave del recurso, que pide lo que no tenga fresco. */
  filtrarVencimientos(campo: 'responsable' | 'categoria' | 'estado', valor: string): void {
    if (campo === 'responsable') this.filtroResponsable.set(valor);
    else if (campo === 'categoria') this.filtroCategoria.set(valor);
    else this.filtroEstado.set(valor === 'todos' ? 'todos' : 'abiertos');
  }

  /** El check. «Resuelto» pide confirmación: cierra el vencimiento y sus alarmas. */
  confirmar(v: VencimientoVista, estado: 'en_tramite' | 'resuelto'): void {
    if (!v.puedeConfirmar || this.confirmando()) return;
    if (estado === 'en_tramite') {
      this.enviarConfirmacion(v, estado);
      return;
    }
    const datos: DatosConfirmar = {
      titulo: 'Marcar como resuelto',
      mensaje: 'El vencimiento queda cerrado y ya no envía alarmas. Para el próximo periodo, carga el documento nuevo con su vencimiento.',
      detalle: v.titulo,
      textoConfirmar: 'Marcar resuelto',
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos })
      .afterClosed()
      .subscribe(si => {
        if (si) this.enviarConfirmacion(v, estado);
      });
  }

  private enviarConfirmacion(v: VencimientoVista, estado: 'en_tramite' | 'resuelto'): void {
    this.confirmando.set(v.id);
    this.servicio.confirmar(v.id, estado).subscribe({
      next: () => {
        this.confirmando.set(null);
        this.notificador.exito(estado === 'resuelto' ? 'Vencimiento resuelto.' : 'Quedó registrado: en trámite.');
        this.almacen.invalidar('documentos:vencimientos');
      },
      error: (error: unknown) => {
        this.confirmando.set(null);
        this.notificador.error(error, 'No pudimos registrar la confirmación.');
      },
    });
  }

  // ---- Búsqueda ------------------------------------------------------

  escribirConsulta(evento: Event): void {
    this.consulta.set((evento.target as HTMLInputElement).value);
  }

  buscar(evento?: Event): void {
    evento?.preventDefault();
    const q = this.consulta().trim();
    if (!q || this.buscando()) return;
    this.buscando.set(true);
    this.falloBusqueda.set(null);
    this.servicio.buscar(q).subscribe({
      next: resultado => {
        this.busqueda.set(resultado);
        this.buscando.set(false);
      },
      error: (error: unknown) => {
        this.buscando.set(false);
        this.busqueda.set(null);
        this.falloBusqueda.set(this.mensaje(error, 'No pudimos buscar.'));
      },
    });
  }

  // ---- Documentos ----------------------------------------------------

  filtrarDocumentos(elegido: string): void {
    const valor = elegido as '' | EstadoDocumento;
    this.filtroEstadoDocumento.set(valor);
  }

  descargar(d: DocumentoVista): void {
    if (!d.archivo || this.descargando()) return;
    this.descargando.set(d.id);
    this.servicio.descargar(d.id).subscribe({
      next: blob => {
        this.descargando.set(null);
        const enlace = document.createElement('a');
        enlace.href = URL.createObjectURL(blob);
        enlace.download = d.archivo?.nombre ?? 'documento';
        enlace.click();
        setTimeout(() => URL.revokeObjectURL(enlace.href), 10_000);
      },
      error: (error: unknown) => {
        this.descargando.set(null);
        this.notificador.error(error, 'No pudimos descargar el documento.');
      },
    });
  }

  // ---- Editar y borrar ----------------------------------------------

  /** Borrar o anular es de quien configura Documentos (`documento:administrar`, como su API). */
  readonly puedeBorrar = puedeEscribir(this.sesion, 'documento:administrar');
  readonly borrando = signal<string | null>(null);

  /** «Editar datos»: título, descripción, fechas y referencia, en un overlay. Queda en Auditoría. */
  editar(d: DocumentoVista): void {
    if (!this.puedeCargar || d.anulado) return;
    this.dialogo
      .open(EditarDocumentoComponent, { data: d, width: 'min(36rem, 94vw)', autoFocus: 'first-tabbable' })
      .afterClosed()
      .subscribe(guardado => {
        if (!guardado) return;
        this.notificador.exito('Cambios guardados.');
        this.almacen.invalidar('documentos:lista', 'documentos:vencimientos');
      });
  }

  /** «Enviar por chat»: el documento le llega a un cliente en su conversación como un enlace que vence. */
  enviarPorChat(d: DocumentoVista): void {
    if (!this.puedeCargar || !d.envioChat?.permitido) return;
    this.dialogo
      .open(EnviarDocumentoComponent, { data: d, width: 'min(36rem, 94vw)', autoFocus: 'first-tabbable' })
      .afterClosed()
      .subscribe(envio => {
        if (envio) this.notificador.exito('Enviado. El enlace queda en la ficha del documento.');
      });
  }

  /**
   * «Borrar»: un overlay dice qué se pierde y qué se conserva. Si la categoría se conserva por ley, lo explica y la
   * acción es «Anular»: el documento sigue guardado, marcado como anulado, fuera de la búsqueda y del asistente.
   */
  borrar(d: DocumentoVista): void {
    if (!this.puedeBorrar || d.anulado || this.borrando()) return;
    const conservar = this.catalogo()?.categorias.find(c => c.codigo === d.categoria)?.conservarMotivo ?? null;
    const datos: DatosConfirmar = conservar
      ? {
          titulo: 'Anular el documento',
          mensaje: `${conservar} Por eso no se borra: queda anulado.`,
          detalle: d.titulo,
          avisos: [
            'Se conserva: el documento y su archivo, marcados «Anulado», y quién lo anuló y cuándo.',
            'Deja de salir en la búsqueda y en las respuestas del asistente, y ya no se puede editar.',
          ],
          textoConfirmar: 'Anular',
          destructivo: true,
        }
      : {
          titulo: 'Borrar el documento',
          mensaje: 'Se borran sus datos y su archivo. No se puede deshacer.',
          detalle: d.titulo,
          avisos: [
            'Se conserva en Auditoría quién lo cargó, lo abrió, lo descargó y lo borró.',
            'Si tenía un vencimiento, el vencimiento sigue en la lista, sin el documento.',
          ],
          textoConfirmar: 'Borrar',
          destructivo: true,
        };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos })
      .afterClosed()
      .subscribe(si => {
        if (!si) return;
        this.borrando.set(d.id);
        this.servicio.borrar(d.id).subscribe({
          next: resultado => {
            this.borrando.set(null);
            this.notificador.exito(resultado.resultado === 'anulado' ? 'Documento anulado.' : 'Documento borrado.');
            this.almacen.invalidar('documentos:lista', 'documentos:vencimientos');
          },
          error: (error: unknown) => {
            this.borrando.set(null);
            this.notificador.error(error, 'No pudimos borrar el documento.');
          },
        });
      });
  }

  private mensaje(error: unknown, respaldo: string): string {
    return esErrorApi(error) ? error.mensaje : respaldo;
  }
}
