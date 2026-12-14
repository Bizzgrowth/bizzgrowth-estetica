import { ChangeDetectionStrategy, Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { MatDialog, type MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { MatTooltipModule } from '@angular/material/tooltip';
import {
  NOMBRE_LUGAR_USO,
  problemaTituloEtiqueta,
  validarEdicionEtiqueta,
  validarEntradaEtiqueta,
  type EtiquetaVista,
  type UsosEtiqueta,
} from '@bizzgrowth-crm/contratos';
import { CabeceraPaginaComponent } from '../../../core/shared/components/cabecera-pagina/cabecera-pagina.component';
import { AparecerDirective } from '../../../core/shared/components/cargando-marca/aparecer.directive';
import { CargandoMarcaComponent } from '../../../core/shared/components/cargando-marca/cargando-marca.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { InterruptoresComponent } from '../../../core/shared/components/interruptores/interruptores.component';
import { BuscadorComponent, PaginacionComponent, listaPaginada } from '../../../core/shared/components/paginacion';
import { AlmacenDatos } from '../../../core/shared/datos/almacen-datos.service';
import { recurso } from '../../../core/shared/datos/recurso';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { EtiquetasService } from './etiquetas.service';
import { BandejaAsesorasComponent } from './bandeja/bandeja.component';

/** Una etiqueta que se está por eliminar y lo que se sabe de dónde se usa. */
interface Revision {
  etiqueta: EtiquetaVista;
  usos: UsosEtiqueta | null;
  cargando: boolean;
  fallo: string | null;
}

/**
 * `/panel/etiquetas`: «Gestionar etiquetas».
 *
 * Solo con `etiqueta:administrar`: la guarda de la ruta (`app.routes.ts`) y el menú lo exigen, igual que la API. Se
 * administra el CATÁLOGO de Chatwoot (crear y eliminar etiquetas para todo el negocio); APLICAR una etiqueta a una
 * conversación o a un lead sigue en Chatwoot y en la ficha, y la página lo dice.
 *
 * Eliminar nunca es un clic: primero se pide al servidor dónde se usa (reglas del CRM, macros, automatizaciones y
 * carpetas de Chatwoot, y cuántas conversaciones la llevan), se enseña, y solo se habilita el botón cuando la
 * persona escribe el nombre exacto. Las del sistema no tienen botón: se explica quién las usa.
 */
@Component({
  selector: 'app-etiquetas',
  standalone: true,
  imports: [
    MatButtonModule,
    MatTooltipModule,
    CabeceraPaginaComponent,
    CargandoMarcaComponent,
    AparecerDirective,
    EstadoVacioComponent,
    IconoComponent,
    BandejaAsesorasComponent,
    InterruptoresComponent,
    BuscadorComponent,
    PaginacionComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './etiquetas.component.html',
  styleUrl: './etiquetas.component.scss',
})
export class EtiquetasComponent {
  private servicio = inject(EtiquetasService);
  private notificador = inject(NotificadorService);
  private almacen = inject(AlmacenDatos);
  private dialogo = inject(MatDialog);
  private readonly plantillaRevision = viewChild.required<TemplateRef<unknown>>('plantillaRevision');
  /** El diálogo abierto de «Eliminar», si lo hay. */
  private refRevision: MatDialogRef<unknown> | null = null;

  /**
   * El catálogo va por el mecanismo común (`core/shared/datos/recurso.ts`):
   * se refresca solo, así una etiqueta creada en Chatwoot aparece sin recargar.
   */
  private readonly lista = recurso('etiquetas:lista', () => this.servicio.listar());
  readonly items = computed<EtiquetaVista[]>(() => this.lista.datos()?.items ?? []);
  /** QA #3: buscador y 25 por página (la lista pasaba de 4 000 px de alto). */
  readonly vista = listaPaginada(
    () => this.items(),
    e => [e.titulo, e.descripcion, e.significadoPropuesto],
  );
  readonly cargando = computed(() => this.lista.primeraCarga());
  /** Solo sin nada a la vista: con la lista ya pintada, un refresco fallido no la quita. */
  readonly fallo = computed(() => (this.lista.tieneDatos() ? null : this.lista.error()));

  /** la pestaña a la vista. */
  readonly pestana = signal<'etiquetas' | 'bandeja' | 'chatwoot'>('etiquetas');
  /** Los títulos del catálogo, para añadir una lista por etiqueta en la bandeja. */
  readonly titulos = computed(() => this.items().map(e => e.titulo));

  readonly titulo = signal('');
  readonly color = signal('#b0577a');
  readonly descripcion = signal('');
  readonly creando = signal(false);
  /** Errores por campo que devolvió el servidor (o la validación local al enviar). */
  readonly errores = signal<Record<string, string>>({});

  /** la etiqueta cuyo significado (descripción) y color se están cambiando. */
  readonly edicion = signal<{ id: number; color: string; descripcion: string; error: string | null } | null>(null);
  readonly guardandoEdicion = signal(false);

  readonly revision = signal<Revision | null>(null);
  readonly confirmacion = signal('');
  readonly eliminando = signal(false);

  /** El problema del nombre mientras se escribe (vacío no se marca como error), o el del servidor. */
  readonly errorTitulo = computed(() => {
    const escrito = this.titulo().trim().toLowerCase();
    if (escrito === '') return this.errores()['titulo'] ?? null;
    return problemaTituloEtiqueta(escrito) ?? this.errores()['titulo'] ?? null;
  });
  readonly puedeCrear = computed(() => problemaTituloEtiqueta(this.titulo().trim().toLowerCase()) === null);

  /** «Reintentar» del aviso de fallo. */
  cargar(): void {
    this.lista.recargar();
  }

  lugar(codigo: keyof typeof NOMBRE_LUGAR_USO): string {
    return NOMBRE_LUGAR_USO[codigo] ?? codigo;
  }

  escribirTitulo(evento: Event): void {
    this.titulo.set((evento.target as HTMLInputElement).value);
    this.quitarError('titulo');
  }

  escribirColor(evento: Event): void {
    this.color.set((evento.target as HTMLInputElement).value);
    this.quitarError('color');
  }

  escribirDescripcion(evento: Event): void {
    this.descripcion.set((evento.target as HTMLInputElement).value);
    this.quitarError('descripcion');
  }

  escribirConfirmacion(evento: Event): void {
    this.confirmacion.set((evento.target as HTMLInputElement).value);
  }

  crear(evento: Event): void {
    evento.preventDefault();
    // La misma validación que el servidor (contratos/src/etiquetas.ts): lo que sale de aquí ya va normalizado.
    const { valor, detalles } = validarEntradaEtiqueta({ titulo: this.titulo(), color: this.color(), descripcion: this.descripcion() });
    if (!valor) {
      this.errores.set(Object.fromEntries(detalles.map(d => [d.campo, d.mensaje])));
      return;
    }
    this.creando.set(true);
    this.servicio.crear(valor).subscribe({
      next: creada => {
        this.creando.set(false);
        this.titulo.set('');
        this.descripcion.set('');
        this.errores.set({});
        this.notificador.exito(`Etiqueta «${creada.titulo}» creada en Chatwoot.`);
        this.almacen.invalidar('etiquetas');
      },
      error: (error: unknown) => {
        this.creando.set(false);
        if (esErrorApi(error) && error.detalles.length > 0) {
          this.errores.set(Object.fromEntries(error.detalles.map(d => [d.campo, d.mensaje])));
        }
        this.notificador.error(error);
      },
    });
  }

  /** editar qué significa una etiqueta (y su color). Con la propuesta del CRM si aún no tiene descripción. */
  editar(e: EtiquetaVista): void {
    this.edicion.set({ id: e.id, color: e.color, descripcion: e.descripcion || e.significadoPropuesto || '', error: null });
  }

  escribirEdicion(evento: Event): void {
    const actual = this.edicion();
    if (actual) this.edicion.set({ ...actual, descripcion: (evento.target as HTMLInputElement).value, error: null });
  }

  escribirColorEdicion(evento: Event): void {
    const actual = this.edicion();
    if (actual) this.edicion.set({ ...actual, color: (evento.target as HTMLInputElement).value, error: null });
  }

  cancelarEdicion(): void {
    this.edicion.set(null);
  }

  guardarEdicion(e: EtiquetaVista): void {
    const actual = this.edicion();
    if (!actual || actual.id !== e.id) return;
    const { valor, detalles } = validarEdicionEtiqueta({ color: actual.color, descripcion: actual.descripcion });
    if (!valor) {
      this.edicion.set({ ...actual, error: detalles[0]?.mensaje ?? 'Revisa los campos marcados.' });
      return;
    }
    this.guardandoEdicion.set(true);
    this.servicio.actualizar(e.id, valor).subscribe({
      next: hecha => {
        this.guardandoEdicion.set(false);
        this.edicion.set(null);
        this.notificador.exito(`Etiqueta «${hecha.titulo}» guardada en Chatwoot.`);
        this.almacen.invalidar('etiquetas');
      },
      error: (error: unknown) => {
        this.guardandoEdicion.set(false);
        const m = esErrorApi(error) && error.detalles.length > 0 ? error.detalles[0]!.mensaje : null;
        this.edicion.set({ ...actual, error: m });
        this.notificador.error(error);
      },
    });
  }

  /** Pide al servidor dónde se usa antes de dejar eliminar. */
  revisar(etiqueta: EtiquetaVista): void {
    this.confirmacion.set('');
    this.revision.set({ etiqueta, usos: null, cargando: true, fallo: null });
    if (!this.refRevision) {
      const ref = this.dialogo.open(this.plantillaRevision(), { width: '36rem', maxWidth: '94vw', ariaLabelledBy: 'etq-revision-titulo' });
      this.refRevision = ref;
      ref.afterClosed().subscribe(() => {
        if (this.refRevision === ref) this.refRevision = null;
        this.revision.set(null);
        this.confirmacion.set('');
      });
    }
    this.servicio.usos(etiqueta.id).subscribe({
      next: usos => this.revision.set({ etiqueta, usos, cargando: false, fallo: null }),
      error: (error: unknown) =>
        this.revision.set({ etiqueta, usos: null, cargando: false, fallo: esErrorApi(error) ? error.mensaje : 'No pudimos revisar dónde se usa.' }),
    });
  }

  cancelar(): void {
    this.revision.set(null);
    this.confirmacion.set('');
    this.refRevision?.close();
  }

  eliminar(etiqueta: EtiquetaVista, nombre: string): void {
    if (this.confirmacion() !== nombre) return;
    this.eliminando.set(true);
    this.servicio.eliminar(etiqueta.id, nombre).subscribe({
      next: resultado => {
        this.eliminando.set(false);
        this.cancelar();
        this.notificador.exito(`Etiqueta «${resultado.titulo}» eliminada de Chatwoot.`);
        this.almacen.invalidar('etiquetas');
      },
      error: (error: unknown) => {
        this.eliminando.set(false);
        this.notificador.error(error);
        // Pudo cambiar algo entre la revisión y el clic (409): se vuelve a revisar con lo de ahora.
        if (esErrorApi(error) && error.estado === 409) this.revisar(etiqueta);
      },
    });
  }

  private quitarError(campo: string): void {
    if (!(campo in this.errores())) return;
    const resto = { ...this.errores() };
    delete resto[campo];
    this.errores.set(resto);
  }
}
