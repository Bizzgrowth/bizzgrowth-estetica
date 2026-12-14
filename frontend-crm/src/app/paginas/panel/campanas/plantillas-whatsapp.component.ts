import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog, MatDialogModule } from '@angular/material/dialog';
import { MatMenuModule } from '@angular/material/menu';
import { forkJoin } from 'rxjs';
import type { EstadoMetaPlantillas, EstadoPlantilla, PlantillaWhatsappVista } from '@bizzgrowth-crm/contratos';
import { NOMBRE_CATEGORIA_PLANTILLA, NOMBRE_ESTADO_PLANTILLA, TEXTO_AVISO_REVISADO } from '@bizzgrowth-crm/contratos';
import { esTecnico } from './textos-campanas';
import { ConfirmarDialogComponent } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { EstadoVacioComponent } from '../../../core/shared/components/estado-vacio/estado-vacio.component';
import { IconoComponent } from '../../../core/shared/components/icono/icono.component';
import { BuscadorComponent, PaginacionComponent, listaPaginada } from '../../../core/shared/components/paginacion';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { FormularioPlantillaComponent } from './formulario-plantilla.component';
import { PlantillasWhatsappService } from './plantillas-whatsapp.service';

/**
 * Una plantilla tal como se ve en la lista. QA: Meta aprueba las plantillas por línea, así que la misma
 * (`dd_autorizacion_novedades_v1`, en la 300 y en la 304) llegaba dos o tres veces. Se ve una sola vez, con sus líneas.
 */
export interface GrupoPlantilla {
  /** `nombre|idioma`. */
  clave: string;
  /** La que se enseña: la aprobada y activa si la hay. */
  principal: PlantillaWhatsappVista;
  /** Todas las copias (una por línea). */
  copias: PlantillaWhatsappVista[];
  /** Los nombres de sus líneas, sin repetir; vacío si es del CRM y no salió de ninguna. */
  lineas: string[];
}

/** Agrupa por nombre e idioma, en el orden en que llegan (las más nuevas primero). */
export function agruparPlantillas(items: readonly PlantillaWhatsappVista[]): GrupoPlantilla[] {
  const grupos = new Map<string, PlantillaWhatsappVista[]>();
  for (const p of items) {
    const clave = `${p.nombre}|${p.idioma}`;
    grupos.set(clave, [...(grupos.get(clave) ?? []), p]);
  }
  const peso = (p: PlantillaWhatsappVista) => (p.estado === 'aprobada' ? 0 : 1) + (p.activa === false ? 2 : 0);
  return [...grupos.entries()].map(([clave, copias]) => {
    const principal = [...copias].sort((a, b) => peso(a) - peso(b))[0]!;
    const lineas = [...new Set(copias.map(nombreLinea).filter((l): l is string => l !== null))];
    return { clave, principal, copias, lineas };
  });
}

/** El nombre de la línea en llano: el de Chatwoot; si el CRM no lo conoce, «Otra línea» (nunca «bandeja 4»). */
function nombreLinea(p: PlantillaWhatsappVista): string | null {
  if (!p.bandejaOrigen) return null;
  return p.lineaNombre?.trim() || 'Otra línea';
}

/** Filtro por estado: lo que se usa, lo que espera a Meta y lo que no sirve. */
export type FiltroEstadoPlantilla = '' | 'aprobada' | 'pendiente' | 'no_disponible';
const PENDIENTES: readonly EstadoPlantilla[] = ['borrador', 'en_revision'];

/**
 * Plantillas de WhatsApp: la lista con su **categoría** y su estado, y
 * crear borradores. «Enviar a Meta para revisión» y «Sincronizar estado» van
 * detrás de `MEJORAS_PLANTILLAS_META`: apagado, los botones se ven
 * deshabilitados y dicen por qué.: sin costo por mensaje.
 *
 * los precios y las ofertas no dan aviso. Lo delicado o de los
 * ejemplos sale como una línea tranquila en la tarjeta, y «Enviar a Meta» pide
 * antes marcar «Lo revisé, apruebo el texto así».
 *
 * QA: buscar, filtrar por estado y por línea, paginar (la lista medía 7 000 a 12 500 px), una fila por
 * plantilla aunque esté en varias líneas, el texto largo plegado y un menú «⋯» con Editar (borradores) y Eliminar.
 */
@Component({
  selector: 'app-plantillas-whatsapp',
  standalone: true,
  imports: [
    MatButtonModule,
    MatDialogModule,
    MatMenuModule,
    EstadoVacioComponent,
    IconoComponent,
    BuscadorComponent,
    PaginacionComponent,
    SELECTOR_CRM,
  ],
  templateUrl: './plantillas-whatsapp.component.html',
  styleUrl: './plantillas-whatsapp.component.scss',
})
export class PlantillasWhatsappComponent implements OnInit {
  private servicio = inject(PlantillasWhatsappService);
  private dialogo = inject(MatDialog);
  private notificador = inject(NotificadorService);
  private sesion = inject(SesionService);

  readonly items = signal<PlantillaWhatsappVista[]>([]);
  readonly meta = signal<EstadoMetaPlantillas | null>(null);
  readonly cargando = signal(true);
  readonly fallo = signal(false);
  readonly ocupado = signal(false);

  /**
   * (111): crear, sincronizar, importar y «Enviar a Meta para revisión» son de quien administra las campañas
   * (`campana:administrar`: Gestión y Supervisión). Quien solo ve Campañas ve la lista, sin botones.
   */
  readonly puedeCrear = puedeEscribir(this.sesion, 'campana:administrar');
  readonly puedeEnviar = this.puedeCrear;
  readonly puedeEnviarAMeta = this.puedeCrear;
  readonly nombreCategoria = NOMBRE_CATEGORIA_PLANTILLA;
  /** un motivo con nombres de variables va en «Detalles». */
  readonly esTecnico = esTecnico;
  readonly nombreEstado = NOMBRE_ESTADO_PLANTILLA;

  readonly grupos = computed(() => agruparPlantillas(this.items()));
  /** Las líneas que hay, para el filtro (solo si hay más de una). */
  readonly lineas = computed(() => [...new Set(this.grupos().flatMap(g => g.lineas))].sort((a, b) => a.localeCompare(b, 'es')));
  readonly filtroEstado = signal<FiltroEstadoPlantilla>('');
  readonly filtroLinea = signal('');
  private readonly filtrados = computed(() => {
    const estado = this.filtroEstado();
    const linea = this.filtroLinea();
    return this.grupos().filter(g => {
      const e = g.principal.estado;
      if (estado === 'aprobada' && e !== 'aprobada') return false;
      if (estado === 'pendiente' && !PENDIENTES.includes(e)) return false;
      if (estado === 'no_disponible' && (e === 'aprobada' || PENDIENTES.includes(e))) return false;
      return !linea || g.lineas.includes(linea);
    });
  });
  readonly lista = listaPaginada(
    () => this.filtrados(),
    g => [g.principal.nombre, g.principal.cuerpo, g.principal.descripcion, ...g.lineas],
    10,
  );
  /** Los textos largos se ven plegados; estos, abiertos. */
  readonly abiertas = signal<ReadonlySet<string>>(new Set());

  ngOnInit(): void {
    this.cargar();
  }

  cargar(): void {
    this.cargando.set(true);
    this.fallo.set(false);
    this.servicio.listar().subscribe({
      next: lista => {
        this.items.set(lista.items);
        this.meta.set(lista.meta);
        this.cargando.set(false);
      },
      error: () => {
        this.cargando.set(false);
        this.fallo.set(true);
      },
    });
  }

  elegirEstado(valor: unknown): void {
    this.filtroEstado.set((typeof valor === 'string' ? valor : '') as FiltroEstadoPlantilla);
    this.lista.pagina.set(1);
  }

  elegirLinea(valor: unknown): void {
    this.filtroLinea.set(typeof valor === 'string' ? valor : '');
    this.lista.pagina.set(1);
  }

  /** ¿El texto es largo (se pliega)? Más de 4 líneas o de 320 caracteres. */
  esLargo(p: PlantillaWhatsappVista): boolean {
    return p.cuerpo.length > 320 || p.cuerpo.split('\n').length > 4;
  }

  alternarTexto(clave: string): void {
    const abiertas = new Set(this.abiertas());
    if (abiertas.has(clave)) abiertas.delete(clave);
    else abiertas.add(clave);
    this.abiertas.set(abiertas);
  }

  /** Por qué no se puede enviar esta, o `null` si se puede. */
  motivoNoEnviar(plantilla: PlantillaWhatsappVista): string | null {
    const meta = this.meta();
    if (plantilla.esEjemplo) return 'Es un dato de ejemplo: nunca se envía a Meta.';
    if (plantilla.estado !== 'borrador') return 'Ya se envió a Meta.';
    if (!meta || meta.motivo) return meta?.motivo ?? 'No pudimos comprobar la conexión con Meta. Vuelve a intentarlo en un momento.';
    return null;
  }

  /** Solo un borrador creado en el CRM se edita: lo que ya está en Meta se revisó así. */
  sePuedeEditar(plantilla: PlantillaWhatsappVista): boolean {
    return plantilla.estado === 'borrador' && (plantilla.origen ?? 'crm') === 'crm' && !plantilla.esEjemplo;
  }

  nueva(): void {
    this.abrirFormulario(null);
  }

  editar(plantilla: PlantillaWhatsappVista): void {
    if (!this.sePuedeEditar(plantilla)) return;
    this.abrirFormulario(plantilla);
  }

  private abrirFormulario(plantilla: PlantillaWhatsappVista | null): void {
    const referencia = this.dialogo.open(FormularioPlantillaComponent, {
      width: '40rem',
      maxWidth: '96vw',
      maxHeight: '92vh',
      autoFocus: 'first-tabbable',
      data: plantilla,
    });
    referencia.afterClosed().subscribe(guardada => {
      if (guardada) this.cargar();
    });
  }

  /** Quitar la plantilla (todas sus copias por línea) de la lista del CRM, con confirmación. */
  eliminar(grupo: GrupoPlantilla): void {
    const enMeta = grupo.copias.some(p => p.origen === 'meta' || p.metaId !== null);
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: `Eliminar «${grupo.principal.nombre}»`,
        mensaje: enMeta
          ? 'Sale de la lista del CRM y ya no se podrá elegir en una campaña nueva. En Meta sigue aprobada: si se vuelven a leer las plantillas de la línea, aparece otra vez.'
          : 'Se borra este borrador. No se puede deshacer.',
        textoConfirmar: 'Eliminar',
        destructivo: true,
      },
      width: '34rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (!confirmado) return;
      this.ocupado.set(true);
      forkJoin(grupo.copias.map(p => this.servicio.eliminar(p.id))).subscribe({
        next: () => {
          this.ocupado.set(false);
          this.notificador.exito('Plantilla eliminada de la lista.');
          this.cargar();
        },
        error: (error: unknown) => {
          this.ocupado.set(false);
          this.notificador.error(error);
          this.cargar();
        },
      });
    });
  }

  /** las líneas de aviso de la plantilla (vacío si no hay). */
  avisosDe(plantilla: PlantillaWhatsappVista): string[] {
    return (plantilla.avisos ?? []).map(aviso => aviso.texto);
  }

  enviar(plantilla: PlantillaWhatsappVista): void {
    if (this.motivoNoEnviar(plantilla)) return;
    const avisos = this.avisosDe(plantilla);
    if (avisos.length === 0) {
      this.mandar(plantilla, false);
      return;
    }
    // con avisos, se enseñan y hay que marcar la casilla para mandarla.
    const referencia = this.dialogo.open(ConfirmarDialogComponent, {
      data: {
        titulo: 'Enviar a Meta para revisión',
        mensaje: 'Antes de mandarla, revisa esto del texto:',
        detalle: plantilla.cuerpo,
        avisos,
        casilla: TEXTO_AVISO_REVISADO,
        textoConfirmar: 'Enviar a Meta',
      },
      width: '34rem',
      maxWidth: '94vw',
    });
    referencia.afterClosed().subscribe(confirmado => {
      if (confirmado) this.mandar(plantilla, true);
    });
  }

  private mandar(plantilla: PlantillaWhatsappVista, avisoRevisado: boolean): void {
    this.ocupado.set(true);
    this.servicio.enviarAMeta(plantilla.id, avisoRevisado).subscribe({
      next: () => {
        this.ocupado.set(false);
        this.notificador.exito('Plantilla enviada a Meta para revisión. Pulsa «Actualizar estado desde Meta» para ver si ya la aprobó.');
        this.cargar();
      },
      error: (error: unknown) => {
        this.ocupado.set(false);
        this.notificador.error(error);
        this.cargar();
      },
    });
  }

  sincronizar(): void {
    if (this.meta()?.motivo) return;
    this.ocupado.set(true);
    this.servicio.sincronizar().subscribe({
      next: resultado => {
        this.ocupado.set(false);
        this.notificador.exito(`Estado actualizado: ${resultado.revisadas} revisadas, ${resultado.cambiadas} cambiaron, ${resultado.fallidas} con error.`);
        this.cargar();
      },
      error: (error: unknown) => {
        this.ocupado.set(false);
        this.notificador.error(error);
      },
    });
  }
}
