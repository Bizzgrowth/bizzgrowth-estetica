import { ChangeDetectionStrategy, Component, ElementRef, HostListener, afterEveryRender, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatDialog } from '@angular/material/dialog';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter } from 'rxjs';
import { LIMITES_IA, TIPOS_ELEMENTO_IA, type CambioIa } from '@bizzgrowth-crm/contratos';
import {
  ConfirmarDialogComponent,
  type DatosConfirmar,
} from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { fechaHoraNegocio } from '../../../core/shared/utilidades/formato';
import { IaApi } from './ia-api';
import { IaEstado } from './ia-estado.service';
import { ENTRADAS_IA, GRUPOS_IA, enMenuIa, entradaIa, tituloCampo, tituloSeccion, type EntradaIa } from './ia-secciones';
import { ajustarAlto, esCampoDeTexto, prepararParaCelular, seccionDeUrl } from './celular-ia';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { actorLegible } from './secciones/historial-texto';

/**
 * Categoría «Inteligencia artificial» del panel (contrato 21, v0.2): lo que
 * configura al agente de WhatsApp, editable desde el CRM, con borrador,
 * publicación, versiones y transparencia.
 *
 * Este componente es el marco: el menú interno de secciones (cada una con el
 * mismo permiso que su ruta en el backend), la barra del borrador («hay
 * cambios sin publicar», Publicar, Descartar e Historial) y el contenido.
 */
@Component({
  selector: 'app-ia',
  standalone: true,
  imports: [SELECTOR_CRM, RouterOutlet, RouterLink, RouterLinkActive, IconoComponent],
  templateUrl: './ia.component.html',
  styleUrl: './ia.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class IaComponent {
  private api = inject(IaApi);
  readonly estado = inject(IaEstado);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);

  readonly maximoNota = LIMITES_IA.notaPublicacion.max;
  readonly fecha = fechaHoraNegocio;

  /** Quién publicó, en palabras: la carga inicial no es una persona («por la carga inicial»). */
  quienPublico(actor: string): string {
    const legible = actorLegible(actor) ?? actor;
    return legible === 'Carga inicial' ? 'la carga inicial' : legible;
  }
  readonly tituloSeccion = tituloSeccion;
  readonly tituloCampo = tituloCampo;

  readonly permisos = this.estado.permisos;

  /** El menú interno, ya recortado al rol y agrupado (una entrada por grupo, en el orden de `GRUPOS_IA`). */
  readonly grupos = computed(() => {
    const p = this.permisos();
    return GRUPOS_IA.map(g => ({ ...g, entradas: ENTRADAS_IA.filter(e => e.grupo === g.titulo && enMenuIa(e, p)) })).filter(g => g.entradas.length > 0);
  });

  /** el grupo de la sección abierta, cuyas secciones van como pestañas arriba del contenido. */
  readonly grupoActual = computed(() => this.grupos().find(g => g.entradas.some(e => e.ruta === this.seccionActual())) ?? null);

  /** ¿Alguna sección del grupo tiene cambios sin publicar? */
  grupoCambiado(g: { entradas: EntradaIa[] }): boolean {
    return g.entradas.some(e => this.cambiada(e));
  }

  readonly panelPublicar = signal(false);
  readonly cambios = signal<CambioIa[] | null>(null);
  readonly nota = signal('');
  readonly publicando = signal(false);
  readonly errorPublicar = signal<string | null>(null);

  readonly cambiosPorSeccion = computed(() => {
    const grupos = new Map<string, CambioIa[]>();
    for (const c of this.cambios() ?? []) grupos.set(c.seccion, [...(grupos.get(c.seccion) ?? []), c]);
    return [...grupos.entries()].map(([seccion, lista]) => ({ seccion, lista }));
  });

  private router = inject(Router);
  private raiz = inject<ElementRef<HTMLElement>>(ElementRef);

  /** La sección abierta (`/panel/ia/<sección>`), para el selector del celular. */
  readonly seccionActual = signal(seccionDeUrl(this.router.url));

  /**
   * La barra del borrador (Publicar, Descartar) solo en las secciones que pasan por el borrador y en el historial de
   * versiones. En las que aplican al instante (Asesoría, Modelo y protección, Conocimiento…) no sale: allí «Guardar» ya
   * deja el cambio en uso, y un segundo botón para publicar hacía dudar. Los cambios sin publicar de otras secciones se
   * ven igual en el menú (el punto junto a su nombre).
   */
  readonly barraVisible = computed(() => {
    const entrada = entradaIa(this.seccionActual());
    return !entrada || entrada.modo === 'borrador' || entrada.modo === 'mixto' || entrada.ruta === 'historial-de-versiones';
  });

  /**
   * Se está escribiendo en un campo de la sección. En el celular la barra del
   * borrador va fija abajo y, con el teclado abierto, taparía el campo: se
   * esconde mientras tanto.
   */
  readonly escribiendo = signal(false);

  constructor() {
    this.estado.cargar();
    // Al cambiar de sección se cierra el panel de publicar: lo que se ve abajo ya es otra cosa.
    this.router.events.pipe(filter(e => e instanceof NavigationEnd), takeUntilDestroyed()).subscribe(e => {
      this.cerrarPublicar();
      this.seccionActual.set(seccionDeUrl(e.urlAfterRedirects));
      this.escribiendo.set(false);
    });
    // Tablas como tarjetas y textos que crecen, en lo que pinte cada sección.
    afterEveryRender(() => prepararParaCelular(this.raiz.nativeElement));
    // «Publicar…» del pie de un formulario abre el panel de publicar (al final) y lo trae a la vista.
    effect(() => {
      if (this.estado.pedirPublicar() > 0) untracked(() => this.abrirPublicar());
    });
    effect(() => {
      const panel = this.panelPublicarEl();
      if (panel) untracked(() => panel.nativeElement.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }));
    });
  }

  private readonly panelPublicarEl = viewChild<ElementRef<HTMLElement>>('panelPublicar');

  /** Selector de sección del celular. */
  irASeccion(ruta: string): void {
    if (ruta && ruta !== this.seccionActual()) void this.router.navigate(['/panel/ia', ruta]);
  }

  @HostListener('focusin', ['$event'])
  alEnfocar(evento: FocusEvent): void {
    this.escribiendo.set(esCampoDeTexto(evento.target) && !!(evento.target as HTMLElement).closest('.ia-contenido, .ia-publicar'));
  }

  @HostListener('focusout')
  alDesenfocar(): void {
    this.escribiendo.set(false);
  }

  /** Un área de texto crece con lo que se escribe, para leerlo entero sin desplazarse dentro. */
  @HostListener('input', ['$event'])
  alEscribir(evento: Event): void {
    if (evento.target instanceof HTMLTextAreaElement) ajustarAlto(evento.target);
  }

  /** Un cambio de la lista de «Publicar», en palabras: qué elemento y qué campos cambiaron. */
  describir(c: CambioIa): { titulo: string; detalle: string } {
    const nombre = (v: unknown): string | null => {
      if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        const n = o.nombre ?? o.etiqueta;
        if (typeof n === 'string') return n;
      }
      return null;
    };
    // Las listas (servicios, responsables, datos para agendar) cambian por elemento; el documento, por campo.
    if (!(TIPOS_ELEMENTO_IA as readonly string[]).includes(c.seccion)) {
      return { titulo: tituloCampo(c.campo), detalle: `«${this.resumenValor(c.publicada)}» → «${this.resumenValor(c.borrador)}»` };
    }
    if (c.campo === 'orden') return { titulo: tituloCampo('orden'), detalle: 'cambia el orden.' };
    const titulo = nombre(c.borrador) ?? nombre(c.publicada) ?? c.campo;
    if (c.borrador === null) return { titulo, detalle: 'se quita.' };
    if (c.publicada === null) return { titulo, detalle: 'nuevo.' };
    const a = c.publicada as Record<string, unknown>;
    const b = c.borrador as Record<string, unknown>;
    const campos = Object.keys({ ...a, ...b }).filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
    return { titulo, detalle: campos.length ? `cambia ${campos.map(tituloCampo).join(', ').toLowerCase()}.` : 'se activa o desactiva.' };
  }

  cambiada(entrada: EntradaIa): boolean {
    return entrada.claves.length > 0 && this.estado.cambiada(...entrada.claves);
  }

  abrirPublicar(): void {
    this.panelPublicar.set(true);
    this.errorPublicar.set(null);
    this.cambios.set(null);
    this.api.diferencias().subscribe({
      next: r => this.cambios.set(r.cambios),
      error: (error: unknown) => this.errorPublicar.set(esErrorApi(error) ? error.mensaje : 'No pudimos cargar los cambios. Vuelve a intentarlo en un momento.'),
    });
  }

  cerrarPublicar(): void {
    this.panelPublicar.set(false);
    this.nota.set('');
    this.errorPublicar.set(null);
  }

  escribirNota(evento: Event): void {
    this.nota.set((evento.target as HTMLTextAreaElement).value);
  }

  publicar(): void {
    if (this.publicando() || !this.permisos().gestionar) return;
    const nota = this.nota().trim();
    if (nota.length > this.maximoNota) return;
    this.publicando.set(true);
    this.errorPublicar.set(null);
    this.api.publicar(this.estado.revision(), nota || null).subscribe({
      next: r => {
        this.publicando.set(false);
        this.cerrarPublicar();
        this.estado.cargar();
        this.notificador.exito(`Versión ${r.version} publicada. La IA la usa desde su siguiente respuesta.`);
      },
      error: (error: unknown) => {
        this.publicando.set(false);
        if (esErrorApi(error) && error.estado === 409) {
          this.errorPublicar.set('Otra persona cambió el borrador mientras revisabas. Actualizamos la lista: revísala y vuelve a publicar.');
          this.estado.cargar();
          this.abrirPublicarSinLimpiar();
        } else {
          this.errorPublicar.set(esErrorApi(error) ? error.mensaje : 'No pudimos publicar. Revisa tu conexión y vuelve a intentarlo.');
        }
      },
    });
  }

  private abrirPublicarSinLimpiar(): void {
    this.api.diferencias().subscribe({ next: r => this.cambios.set(r.cambios), error: () => undefined });
  }

  descartar(): void {
    if (!this.permisos().gestionar) return;
    const datos: DatosConfirmar = {
      titulo: 'Descartar los cambios sin publicar',
      mensaje: 'El borrador vuelve a quedar igual a lo publicado. La IA no cambia.',
      detalle: 'Se pierde lo guardado en el borrador desde la última publicación. Queda registrado en el historial.',
      textoConfirmar: 'Descartar',
      destructivo: true,
    };
    this.dialogo
      .open(ConfirmarDialogComponent, { data: datos, width: '30rem', maxWidth: '94vw' })
      .afterClosed()
      .subscribe(confirmado => {
        if (!confirmado) return;
        this.api.descartar(this.estado.revision()).subscribe({
          next: () => {
            this.estado.borradorReemplazado();
            this.notificador.exito('Cambios descartados.');
          },
          error: (error: unknown) => {
            if (esErrorApi(error) && error.estado === 409) {
              this.estado.cargar();
              this.notificador.aviso('Otra persona cambió el borrador. Revisa los cambios y vuelve a intentarlo.');
            } else this.notificador.error(error, 'No pudimos descartar los cambios. Vuelve a intentarlo en un momento.');
          },
        });
      });
  }

  /** Un valor de un cambio, corto y legible. */
  resumenValor(valor: unknown): string {
    if (valor === null || valor === undefined) return 'por defecto';
    if (typeof valor === 'boolean') return valor ? 'sí' : 'no';
    if (typeof valor === 'string') return valor.length > 90 ? valor.slice(0, 90) + '…' : valor;
    if (typeof valor === 'number') return String(valor);
    if (typeof valor === 'object' && 'nombre' in valor) return String((valor).nombre);
    if (typeof valor === 'object' && 'etiqueta' in valor) return String((valor).etiqueta);
    if (typeof valor === 'object' && 'modo' in valor) return (valor as { modo: string }).modo === '24x7' ? 'las 24 horas' : 'por franjas';
    return 'cambiado';
  }
}
