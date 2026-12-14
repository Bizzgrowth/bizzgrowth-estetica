import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MAT_DIALOG_DATA, MatDialog, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { Observable, of, switchMap, tap, throwError } from 'rxjs';
import type { CampanaVistaAmpliada, CategoriaPlantilla, MensajeAutomaticoSugerido, PlantillaWhatsappVista } from '@bizzgrowth-crm/contratos';
import { ESPERA_REVISION_META, TEXTO_AVISO_REVISADO, estadoMetaEnPalabras, variablesDelCuerpo } from '@bizzgrowth-crm/contratos';
import { confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SupervisionService } from '../../../core/shared/services/supervision.service';
import { PlantillasWhatsappService } from './plantillas-whatsapp.service';
import { SegmentacionCampanasService } from './segmentacion-campanas.service';

/** Lo que abre el formulario: nada (uno nuevo), un texto sugerido (las recetas) o uno que se corrige. */
export interface DatosMensajeAutomatico {
  sugerencia?: MensajeAutomaticoSugerido | null;
  /** Corregir uno que ya existe: vuelve a revisión y su texto nuevo va a Meta. */
  mensaje?: {
    id: string;
    nombre: string;
    mensaje: string;
    estado: string;
    categoria?: CategoriaPlantilla | null;
    exclusionEtapasPropia?: boolean;
    etapasExcluidas?: string[];
  } | null;
}

/** El nombre de ejemplo con el que se ve el {{1}} y el ejemplo que pide Meta. */
const NOMBRE_EJEMPLO = 'Laura';

/** «Recordatorio: retomar» → `recordatorio_retomar_k3x9`: el nombre de la plantilla como lo pide Meta, sin repetirse. */
export function nombrePlantillaDe(nombre: string, sufijo = Date.now().toString(36).slice(-5)): string {
  const base = nombre
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return `${base || 'mensaje_automatico'}_${sufijo}`;
}

/**
 * «Nuevo mensaje automático» (Campañas): el WhatsApp que mandan las reglas del pipeline. Se escribe el texto (o se elige
 * una plantilla que ya existe), se manda a Meta en el mismo paso y queda para que otra persona lo apruebe. No tiene lista
 * ni «Enviar». Al corregir uno (p. ej. porque Meta rechazó el texto), el texto nuevo va a Meta como plantilla nueva y el
 * mensaje vuelve a revisión.
 */
@Component({
  selector: 'app-formulario-mensaje-automatico',
  standalone: true,
  imports: [SELECTOR_CRM, MatButtonModule, MatDialogModule, IconoComponent],
  templateUrl: './formulario-mensaje-automatico.component.html',
  styleUrl: './formulario-mensaje-automatico.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FormularioMensajeAutomaticoComponent {
  private plantillasServicio = inject(PlantillasWhatsappService);
  private segmentacion = inject(SegmentacionCampanasService);
  private supervision = inject(SupervisionService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);
  private referencia = inject<MatDialogRef<FormularioMensajeAutomaticoComponent, CampanaVistaAmpliada | undefined>>(MatDialogRef);
  readonly datos = inject<DatosMensajeAutomatico | null>(MAT_DIALOG_DATA, { optional: true }) ?? {};

  readonly corrigiendo = this.datos.mensaje ?? null;
  readonly esperaMeta = ESPERA_REVISION_META;
  readonly ejemplo = NOMBRE_EJEMPLO;

  readonly nombre = signal(this.corrigiendo?.nombre ?? this.datos.sugerencia?.nombre ?? '');
  /** `escribir`: el texto nuevo va a Meta; `existente`: una plantilla que ya está en Meta. */
  readonly modo = signal<'escribir' | 'existente'>('escribir');
  readonly cuerpo = signal(this.corrigiendo?.mensaje ?? this.datos.sugerencia?.cuerpo ?? '');
  readonly categoria = signal<CategoriaPlantilla>(this.corrigiendo?.categoria ?? this.datos.sugerencia?.categoria ?? 'utility');
  readonly plantillas = signal<PlantillaWhatsappVista[]>([]);
  readonly plantillaId = signal('');
  readonly guardando = signal(false);
  readonly intento = signal(false);
  /** Si Meta falló después de crear la plantilla, al reintentar no se crea otra. */
  private plantillaCreada: { cuerpo: string; categoria: CategoriaPlantilla; plantilla: PlantillaWhatsappVista } | null = null;

  readonly elegida = computed(() => this.plantillas().find(p => p.id === this.plantillaId()) ?? null);
  /** El texto que sale: el escrito o el de la plantilla elegida. */
  readonly texto = computed(() => (this.modo() === 'escribir' ? this.cuerpo().trim() : (this.elegida()?.cuerpo ?? '')));
  readonly vistaPrevia = computed(() => this.texto().replace(/\{\{\s*1\s*\}\}/g, NOMBRE_EJEMPLO));
  /** Solo {{1}} (el primer nombre): es lo único que el CRM sabe rellenar. */
  readonly variablesMal = computed(() => variablesDelCuerpo(this.texto()).some(n => n !== 1));
  readonly falta = computed(() => {
    const nombre = this.nombre().trim();
    if (nombre.length < 3 || nombre.length > 160) return 'Ponle un nombre de 3 a 160 caracteres (solo lo ve el equipo).';
    if (this.modo() === 'existente') return this.plantillaId() ? null : 'Elige la plantilla.';
    const largo = this.cuerpo().trim().length;
    if (largo < 10 || largo > 1000) return 'El texto va de 10 a 1000 caracteres.';
    if (this.variablesMal()) return 'Entre llaves solo va {{1}}, el primer nombre de la persona.';
    return null;
  });

  readonly estadoMeta = estadoMetaEnPalabras;

  constructor() {
    // Las plantillas de la línea de campañas que ya están en Meta (aprobadas o en revisión).
    this.plantillasServicio.listar('campana').subscribe({
      next: lista => this.plantillas.set(lista.items.filter(p => !p.esEjemplo && (p.estado === 'aprobada' || p.estado === 'en_revision'))),
      error: () => this.plantillas.set([]),
    });
  }

  escribir(senal: { set(v: string): void }, evento: Event): void {
    senal.set((evento.target as HTMLInputElement | HTMLTextAreaElement).value);
  }

  guardar(): void {
    this.intento.set(true);
    if (this.falta() || this.guardando()) return;
    const actual = this.corrigiendo;
    // Corregir uno que ya estaba en revisión o aprobado lo saca de las reglas hasta que lo aprueben otra vez.
    if (actual && (actual.estado === 'aprobada' || actual.estado === 'en_revision')) {
      confirmar(this.dialogo, {
        titulo: 'Corregir el mensaje automático',
        mensaje:
          'Vuelve a revisión: hasta que otra persona lo apruebe (y Meta apruebe el texto nuevo), las reglas no lo mandan. A quien estaba esperando el texto anterior ya no le llega. Se conserva: a quien ya le llegó no se le repite.',
        detalle: actual.nombre,
        textoConfirmar: 'Sí, corregirlo',
        destructivo: true,
      }).subscribe(si => {
        if (si) this.seguir();
      });
      return;
    }
    this.seguir();
  }

  private seguir(): void {
    this.guardando.set(true);
    const plantilla$ = this.modo() === 'existente' ? of(this.plantillaId()) : this.plantillaEnMeta();
    plantilla$
      .pipe(
        switchMap(plantillaId => this.guardarMensaje(plantillaId)),
        switchMap(mensaje => this.supervision.prepararCampana(mensaje.id).pipe(switchMap(() => of(mensaje)))),
      )
      .subscribe({
        next: mensaje => {
          this.guardando.set(false);
          this.notificador.exito(
            this.modo() === 'escribir'
              ? `Listo: mandamos el texto a Meta y «${mensaje.nombre}» queda para que otra persona lo apruebe.`
              : `Listo: «${mensaje.nombre}» queda para que otra persona lo apruebe.`,
          );
          this.referencia.close(mensaje);
        },
        error: (error: unknown) => {
          this.guardando.set(false);
          if (error !== CANCELADO) this.notificador.error(error, 'No pudimos guardar el mensaje automático.');
        },
      });
  }

  /** Crea la plantilla con el texto escrito y la manda a Meta (con la casilla de revisado si el texto tiene avisos). */
  private plantillaEnMeta(): Observable<string> {
    const cuerpo = this.cuerpo().trim();
    const categoria = this.categoria();
    const previa = this.plantillaCreada && this.plantillaCreada.cuerpo === cuerpo && this.plantillaCreada.categoria === categoria ? this.plantillaCreada.plantilla : null;
    const creada$ = previa
      ? of(previa)
      : this.plantillasServicio
          .crear({
            nombre: nombrePlantillaDe(this.nombre()),
            categoria,
            idioma: 'es',
            cuerpo,
            ejemplos: variablesDelCuerpo(cuerpo).map(() => NOMBRE_EJEMPLO),
            descripcion: `Mensaje automático: ${this.nombre().trim()}`.slice(0, 300),
          })
          .pipe(tap(plantilla => (this.plantillaCreada = { cuerpo, categoria, plantilla })));
    return creada$.pipe(
      switchMap(plantilla => {
        if (plantilla.estado !== 'borrador') return of(plantilla);
        const avisos = (plantilla.avisos ?? []).map(a => a.texto);
        const revisado$ = avisos.length === 0
          ? of(false)
          : confirmar(this.dialogo, {
              titulo: 'Antes de mandarlo a Meta',
              mensaje: 'Revisa esto del texto:',
              detalle: plantilla.cuerpo,
              avisos,
              casilla: TEXTO_AVISO_REVISADO,
              textoConfirmar: 'Mandar a Meta',
            }).pipe(switchMap(si => (si ? of(true) : throwError(() => CANCELADO))));
        return revisado$.pipe(switchMap(revisado => this.plantillasServicio.enviarAMeta(plantilla.id, revisado)));
      }),
      tap(plantilla => {
        if (this.plantillaCreada) this.plantillaCreada.plantilla = plantilla;
      }),
      switchMap(plantilla => of(plantilla.id)),
    );
  }

  private guardarMensaje(plantillaId: string): Observable<CampanaVistaAmpliada> {
    const nombre = this.nombre().trim();
    const actual = this.corrigiendo;
    if (actual) {
      return this.supervision.editarCampana(actual.id, {
        nombre,
        plantillaId,
        ...(actual.exclusionEtapasPropia ? { etapasExcluidas: actual.etapasExcluidas ?? [] } : {}),
      }) as Observable<CampanaVistaAmpliada>;
    }
    return this.segmentacion.crearCampana({ tipo: 'automatico', nombre, mensaje: this.texto(), plantillaId });
  }

  cancelar(): void {
    this.referencia.close(undefined);
  }
}

/** Cancelar la casilla de avisos no es un error: no se avisa nada. */
const CANCELADO = Symbol('cancelado');
