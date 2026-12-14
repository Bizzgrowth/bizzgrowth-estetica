import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import {
  CRITICIDADES_VENCIMIENTO,
  DIAS_ESCALAMIENTO_DIARIO,
  HITOS_ALARMA_DIAS,
  HORAS_CHECK_OBLIGATORIO,
  LARGO_DESCRIPCION_DOCUMENTO,
  LARGO_REFERENCIA_EXTERNA,
  LARGO_TITULO_DOCUMENTO,
  MINIMO_RESPONSABLES,
  NOMBRE_TIPO_PERSONA,
  TAMANO_MAXIMO_DOCUMENTO,
  TIPOS_ARCHIVO_DOCUMENTO,
  type CategoriaDocumentalVista,
  type CriticidadVencimiento,
  type DetalleCampo,
  type DocumentoVista,
  type TipoArchivoDocumento,
  type TipoPersonaDocumento,
} from '@bizzgrowth-crm/contratos';
import { ArchivoComponent } from '../../../core/shared/components/archivo/archivo.component';
import { AyudaComponent } from '../../../core/shared/components/ayuda/ayuda.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { recurso } from '../../../core/shared/datos/recurso';
import { esErrorApi } from '../../../core/shared/services/api.service';
import { DocumentalService, type DatosCargaDocumento } from '../../../core/shared/services/documental.service';
import { NotificadorService } from '../../../core/shared/services/notificador.service';

const NOMBRE_CRITICIDAD: Readonly<Record<CriticidadVencimiento, string>> = { critico: 'Crítico', alto: 'Alto' };

/** Tipos de persona que se escriben por nombre (el cliente se asocia desde su ficha). */
const TIPOS_CON_NOMBRE: readonly Exclude<TipoPersonaDocumento, 'cliente'>[] = ['empleado', 'proveedor', 'institucion'];

/** Cómo se nombra cada tipo de archivo que acepta la API y qué extensiones le corresponden. */
const ARCHIVO: Readonly<Record<TipoArchivoDocumento, { nombre: string; extensiones: readonly string[] }>> = {
  'application/pdf': { nombre: 'PDF', extensiones: ['.pdf'] },
  'image/jpeg': { nombre: 'JPG', extensiones: ['.jpg', '.jpeg'] },
  'image/png': { nombre: 'PNG', extensiones: ['.png'] },
  'text/plain': { nombre: 'TXT', extensiones: ['.txt'] },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { nombre: 'Word (.docx)', extensiones: ['.docx'] },
};

/** El tamaño máximo del contrato, en MB (10 * 1024 * 1024 → 10). */
const MEGAS_MAXIMOS = Math.round(TAMANO_MAXIMO_DOCUMENTO / (1024 * 1024));

/** «a, b o c». */
export function enumerar(lista: readonly string[]): string {
  if (lista.length <= 1) return lista.join('');
  return `${lista.slice(0, -1).join(', ')} o ${lista[lista.length - 1]}`;
}

/** «PDF, JPG, PNG, TXT o Word (.docx)», de los tipos que acepta la API. */
export const TIPOS_ARCHIVO_TEXTO = enumerar(TIPOS_ARCHIVO_DOCUMENTO.map(t => ARCHIVO[t].nombre));

/**
 * «Cargar documento», en un panel encima de la pantalla: el archivo o, si la categoría es negocio, solo dónde está en
 * Documenti; de quién es; y, si se quiere, el vencimiento con al menos dos responsables. Cierra con el
 * documento cargado.
 */
@Component({
  selector: 'app-cargar-documento',
  standalone: true,
  imports: [ArchivoComponent, SELECTOR_CRM, MatButtonModule, MatDialogModule, AyudaComponent, IconoComponent],
  templateUrl: './cargar-documento.component.html',
  styleUrls: ['./documentos.component.scss', './cargar-documento.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CargarDocumentoComponent {
  private servicio = inject(DocumentalService);
  private notificador = inject(NotificadorService);
  private referenciaDialogo = inject(MatDialogRef<CargarDocumentoComponent, DocumentoVista | undefined>);

  readonly nombreCriticidad = NOMBRE_CRITICIDAD;
  readonly nombreTipoPersona = NOMBRE_TIPO_PERSONA;
  readonly criticidades = CRITICIDADES_VENCIMIENTO;
  readonly tiposConNombre = TIPOS_CON_NOMBRE;
  readonly minimoResponsables = MINIMO_RESPONSABLES;
  readonly horasCheck = HORAS_CHECK_OBLIGATORIO;
  readonly largoTitulo = LARGO_TITULO_DOCUMENTO;
  readonly largoDescripcion = LARGO_DESCRIPCION_DOCUMENTO;
  readonly largoReferencia = LARGO_REFERENCIA_EXTERNA;
  readonly megasMaximos = MEGAS_MAXIMOS;
  readonly tiposArchivo = TIPOS_ARCHIVO_TEXTO;
  /** El `accept` del selector de archivo: extensiones y tipos MIME de la API. */
  readonly aceptaArchivo = [...TIPOS_ARCHIVO_DOCUMENTO.flatMap(t => ARCHIVO[t].extensiones), ...TIPOS_ARCHIVO_DOCUMENTO].join(',');
  /** «60, 30, 15, 7 y 1 días antes, y a diario los últimos 15 días», de los hitos del contrato. */
  readonly textoAlarmas = `${HITOS_ALARMA_DIAS.slice(0, -1).join(', ')} y ${HITOS_ALARMA_DIAS[HITOS_ALARMA_DIAS.length - 1]} días antes, y a diario los últimos ${DIAS_ESCALAMIENTO_DIARIO} días`;

  /** El mismo catálogo que la pantalla (misma clave de caché): no se pide dos veces. */
  private readonly recursoCatalogo = recurso('documentos:catalogo', () => this.servicio.catalogo());
  readonly categoriasPermitidas = computed<CategoriaDocumentalVista[]>(() => {
    const c = this.recursoCatalogo.datos();
    if (!c) return [];
    const permitidas = new Set(c.permitidas);
    return c.categorias.filter(cat => permitidas.has(cat.codigo));
  });
  readonly responsablesPosibles = computed(() => this.recursoCatalogo.datos()?.responsables ?? []);

  readonly categoriaCarga = signal('');
  readonly titulo = signal('');
  readonly descripcion = signal('');
  readonly fechaExpedicion = signal('');
  readonly fechaVencimiento = signal('');
  readonly referencia = signal('');
  readonly tipoPersona = signal<Exclude<TipoPersonaDocumento, 'cliente'>>('empleado');
  readonly nombrePersona = signal('');
  readonly archivo = signal<File | null>(null);
  readonly vigilar = signal(false);
  readonly responsables = signal<ReadonlySet<string>>(new Set());
  readonly criticidad = signal<'' | CriticidadVencimiento>('');
  readonly escalamiento = signal('');
  readonly enviando = signal(false);
  readonly erroresCarga = signal<DetalleCampo[]>([]);

  readonly categoriaElegida = computed(() => this.categoriasPermitidas().find(c => c.codigo === this.categoriaCarga()) ?? null);
  readonly esNegocio = computed(() => this.categoriaElegida()?.negocio === true);

  /** Lo que falta para poder enviar, en palabras; vacío si se puede. */
  readonly faltaParaCargar = computed<string[]>(() => {
    const falta: string[] = [];
    if (!this.categoriaElegida()) falta.push('la categoría');
    if (this.titulo().trim().length < 3) falta.push('un título de al menos 3 caracteres');
    if (this.esNegocio()) {
      if (!this.referencia().trim()) falta.push('dónde está en Documenti');
    } else if (!this.archivo()) {
      falta.push('el archivo');
    }
    if (this.vigilar()) {
      if (this.responsables().size < MINIMO_RESPONSABLES) falta.push(`al menos ${MINIMO_RESPONSABLES} responsables`);
      if (!this.fechaVencimiento()) falta.push('la fecha de vencimiento (es la fecha límite de la alarma)');
    }
    return falta;
  });

  campo(
    nombre: 'categoria' | 'titulo' | 'descripcion' | 'fechaExpedicion' | 'fechaVencimiento' | 'referencia' | 'nombrePersona' | 'tipoPersona' | 'criticidad' | 'escalamiento',
    evento: Event | string,
  ): void {
    const valor = typeof evento === 'string' ? evento : (evento.target as HTMLInputElement | HTMLTextAreaElement).value;
    switch (nombre) {
      case 'categoria': {
        this.categoriaCarga.set(valor);
        const cat = this.categoriasPermitidas().find(c => c.codigo === valor);
        if (cat?.negocio) this.archivo.set(null);
        break;
      }
      case 'titulo': this.titulo.set(valor); break;
      case 'descripcion': this.descripcion.set(valor); break;
      case 'fechaExpedicion': this.fechaExpedicion.set(valor); break;
      case 'fechaVencimiento': this.fechaVencimiento.set(valor); break;
      case 'referencia': this.referencia.set(valor); break;
      case 'nombrePersona': this.nombrePersona.set(valor); break;
      case 'tipoPersona':
        this.tipoPersona.set((TIPOS_CON_NOMBRE as readonly string[]).includes(valor) ? (valor as Exclude<TipoPersonaDocumento, 'cliente'>) : 'empleado');
        break;
      case 'criticidad': this.criticidad.set(valor === 'critico' || valor === 'alto' ? valor : ''); break;
      case 'escalamiento': this.escalamiento.set(valor); break;
    }
  }

  elegirArchivo(evento: Event): void {
    const entrada = evento.target as HTMLInputElement;
    const archivo = entrada.files?.[0] ?? null;
    if (archivo && archivo.size > TAMANO_MAXIMO_DOCUMENTO) {
      // El motivo se queda debajo del campo, no en un aviso que se va solo.
      this.erroresCarga.update(e => [...e.filter(d => d.campo !== 'archivo'), { campo: 'archivo', mensaje: `El archivo pesa más de ${MEGAS_MAXIMOS} MB.` }]);
      entrada.value = '';
      this.archivo.set(null);
      return;
    }
    this.erroresCarga.update(e => e.filter(d => d.campo !== 'archivo'));
    this.archivo.set(archivo);
  }

  alternarVigilar(evento: Event): void {
    this.vigilar.set((evento.target as HTMLInputElement).checked);
  }

  alternarResponsable(id: string, evento: Event): void {
    const siguiente = new Set(this.responsables());
    if ((evento.target as HTMLInputElement).checked) siguiente.add(id);
    else siguiente.delete(id);
    this.responsables.set(siguiente);
  }

  errorDe(campo: string): string | null {
    return this.erroresCarga().find(d => d.campo === campo)?.mensaje ?? null;
  }

  enviar(evento?: Event): void {
    evento?.preventDefault();
    if (this.enviando() || this.faltaParaCargar().length > 0) return;
    const nombre = this.nombrePersona().trim();
    const datos: DatosCargaDocumento = {
      categoria: this.categoriaCarga(),
      titulo: this.titulo().trim(),
      descripcion: this.descripcion().trim() || null,
      fechaExpedicion: this.fechaExpedicion() || null,
      fechaVencimiento: this.fechaVencimiento() || null,
      referenciaExterna: this.esNegocio() ? this.referencia().trim() : null,
      personas: nombre ? [{ tipo: this.tipoPersona(), nombre }] : undefined,
      vencimiento: this.vigilar()
        ? { responsables: [...this.responsables()], criticidad: this.criticidad() || null, escalamientoUsuarioId: this.escalamiento() || null }
        : null,
    };
    this.enviando.set(true);
    this.erroresCarga.set([]);
    this.servicio.cargar(datos, this.esNegocio() ? null : this.archivo()).subscribe({
      next: documento => {
        this.enviando.set(false);
        this.referenciaDialogo.close(documento);
      },
      error: (error: unknown) => {
        this.enviando.set(false);
        if (esErrorApi(error)) this.erroresCarga.set(error.detalles);
        this.notificador.error(error, 'No pudimos cargar el documento.');
      },
    });
  }
}
