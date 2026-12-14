import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import {
  MAXIMO_CARACTERES_BASE,
  type CargaBaseVista,
  type IniciarCargaBaseEntrada,
  type ModoCargaBase,
  type OpcionesCargaBase,
  type ResumenCargaBase,
} from '@bizzgrowth-crm/contratos';
import { confirmar } from '../../../core/shared/components/confirmar-dialog/confirmar-dialog.component';
import { NotificadorService } from '../../../core/shared/services/notificador.service';
import { SesionService, puedeEscribir } from '../../../core/shared/services/sesion.service';
import { CargaBaseService } from './carga-base.service';
import { ErrorArchivoLista, textoDeArchivoLista } from './leer-xlsx';
import { PASOS_CARGA_BASE, esTecnico } from './textos-campanas';
import { SELECTOR_CRM } from '../../../core/shared/components/selector';
import { ArchivoComponent } from '../../../core/shared/components/archivo/archivo.component';

/** Cada cuánto se vuelve a pedir el avance mientras hay una carga en marcha. */
export const CADA_MS_AVANCE_CARGA = 10_000;

/**
 * «Cargar base a Chatwoot», pestaña de Campañas.
 *
 * El negocio sube su lista (Excel o CSV: teléfono y nombre; si quiere, «etiqueta» y «nota»), elige la línea, escribe (si
 * quiere) el mensaje que les mandó y cómo quedan los chats, revisa el resumen y confirma. El CRM deja a cada persona en
 * Chatwoot en segundo plano: contacto, chat en la línea, la etiqueta `base-<nombre>` y, con el mensaje, una NOTA PRIVADA
 * con lo que se le envió (la IA la lee como contexto). Nunca se le escribe a nadie por WhatsApp.
 *
 * El Excel se lee en el navegador con el mismo lector de las listas de campañas (`leer-xlsx.ts`); las reglas de qué número
 * vale viven en el servidor.
 */
@Component({
  selector: 'app-cargar-base',
  standalone: true,
  imports: [ArchivoComponent, SELECTOR_CRM, FormsModule, MatButtonModule],
  templateUrl: './cargar-base.component.html',
  styleUrl: './cargar-base.component.scss',
})
export class CargarBaseComponent implements OnInit {
  private servicio = inject(CargaBaseService);
  private notificador = inject(NotificadorService);
  private dialogo = inject(MatDialog);
  private sesion = inject(SesionService);
  private destruir = inject(DestroyRef);
  private sondeo: ReturnType<typeof setInterval> | null = null;

  /**
   * (111; decide el punto 5): revisar, poner en marcha, pausar, reanudar y cancelar una carga es de quien
   * administra las campañas (`campana:administrar`: Gestión y Supervisión). No le escribe a nadie por WhatsApp.
   */
  readonly puedeCargar = puedeEscribir(this.sesion, 'campana:administrar');
  readonly puedePausar = this.puedeCargar;
  /** «¿Cómo funciona?». */
  readonly pasos = PASOS_CARGA_BASE;
  /** un motivo con nombres de variables va en «Detalles», no tal cual. */
  readonly esTecnico = esTecnico;

  readonly opciones = signal<OpcionesCargaBase | null>(null);
  readonly cargas = signal<CargaBaseVista[]>([]);
  readonly archivo = signal<string | null>(null);
  readonly contenido = signal<string | null>(null);
  readonly resumen = signal<ResumenCargaBase | null>(null);
  readonly error = signal<string | null>(null);
  readonly revisando = signal(false);
  readonly confirmando = signal(false);
  readonly iniciando = signal(false);

  nombre = '';
  bandeja = '';
  modo: ModoCargaBase = 'cerradas';
  textoCampana = '';
  nombreCampana = '';
  fechaCampana = '';

  readonly enMarcha = computed(() => this.cargas().find(c => c.estado === 'en_curso' || c.estado === 'pausada') ?? null);

  ngOnInit(): void {
    this.cargarOpciones();
    this.cargarLista();
    this.destruir.onDestroy(() => this.pararSondeo());
  }

  /** Si la carga está encendida y con qué líneas: se relee al encenderla o apagarla arriba. */
  cargarOpciones(): void {
    this.servicio.opciones().subscribe({
      next: o => {
        this.opciones.set(o);
        this.bandeja = o.lineas.find(l => l.porDefecto)?.bandeja ?? o.lineas[0]?.bandeja ?? '';
      },
      error: (e: unknown) => this.notificador.error(e),
    });
  }

  cargarLista(): void {
    this.servicio.listar().subscribe({
      next: r => {
        this.cargas.set(r.items);
        if (r.items.some(c => c.estado === 'en_curso')) this.empezarSondeo();
        else this.pararSondeo();
      },
      error: () => undefined,
    });
  }

  private empezarSondeo(): void {
    if (this.sondeo) return;
    this.sondeo = setInterval(() => this.cargarLista(), CADA_MS_AVANCE_CARGA);
  }

  private pararSondeo(): void {
    if (this.sondeo) clearInterval(this.sondeo);
    this.sondeo = null;
  }

  nombreLinea(bandeja: string): string {
    return this.opciones()?.lineas.find(l => l.bandeja === bandeja)?.nombre ?? `Línea ${bandeja}`;
  }

  async elegirArchivo(evento: Event): Promise<void> {
    const archivo = (evento.target as HTMLInputElement).files?.[0] ?? null;
    await this.revisarArchivo(archivo);
  }

  async revisarArchivo(archivo: File | null): Promise<void> {
    this.resumen.set(null);
    this.contenido.set(null);
    this.error.set(null);
    this.confirmando.set(false);
    this.archivo.set(archivo?.name ?? null);
    if (!archivo) return;
    if (!this.nombre.trim()) this.nombre = archivo.name.replace(/\.[^.]+$/, '').slice(0, 120);
    let contenido: string;
    try {
      contenido = await textoDeArchivoLista(archivo);
    } catch (error) {
      this.error.set(error instanceof ErrorArchivoLista ? error.message : 'No pudimos leer el archivo. Guárdalo como Excel (.xlsx) o como CSV e inténtalo otra vez.');
      return;
    }
    if (contenido.length > MAXIMO_CARACTERES_BASE) {
      this.error.set(`El archivo es demasiado grande: hasta ${(this.opciones()?.maximoFilas ?? 10_000).toLocaleString('es-CO')} filas. Pártelo en varias.`);
      return;
    }
    this.contenido.set(contenido);
    this.revisar();
  }

  /** Revisa (o vuelve a revisar al cambiar de línea): el cruce con Chatwoot depende de la línea. */
  revisar(): void {
    const contenido = this.contenido();
    if (!contenido) return;
    this.revisando.set(true);
    this.confirmando.set(false);
    this.servicio.revisar(contenido, this.bandeja).subscribe({
      next: r => {
        this.revisando.set(false);
        this.resumen.set(r);
      },
      error: (e: unknown) => {
        this.revisando.set(false);
        this.error.set(mensajeDe(e, 'No pudimos revisar la lista. Vuelve a intentarlo en un momento.'));
      },
    });
  }

  /** Los chats que llegan a las asesoras con «Abiertas»: los nuevos (los que ya tienen chat abierto no cambian). */
  chatsParaAsesoras(r: ResumenCargaBase): string {
    return r.chatsNuevos === null ? `hasta ${r.lista.validas.toLocaleString('es-CO')}` : r.chatsNuevos.toLocaleString('es-CO');
  }

  lineas(lista: number[], total: number): string {
    const texto = lista.join(', ');
    return total > lista.length ? `${texto}…` : texto;
  }

  puedeConfirmar(): boolean {
    const r = this.resumen();
    return Boolean(this.puedeCargar && this.opciones()?.configurada && r && r.lista.validas > 0 && this.nombre.trim().length >= 3 && !this.enMarcha());
  }

  entrada(): IniciarCargaBaseEntrada {
    const texto = this.textoCampana.trim();
    return {
      nombre: this.nombre.trim(),
      contenido: this.contenido() ?? '',
      bandeja: this.bandeja,
      modo: this.modo,
      campana: texto ? { texto, ...(this.nombreCampana.trim() ? { nombre: this.nombreCampana.trim() } : {}), ...(this.fechaCampana ? { fecha: this.fechaCampana } : {}) } : null,
    };
  }

  confirmar(): void {
    if (!this.puedeConfirmar()) return;
    this.iniciando.set(true);
    this.servicio.iniciar(this.entrada()).subscribe({
      next: carga => {
        this.iniciando.set(false);
        this.confirmando.set(false);
        this.resumen.set(null);
        this.contenido.set(null);
        this.archivo.set(null);
        this.cargas.set([carga, ...this.cargas().filter(c => c.id !== carga.id)]);
        this.empezarSondeo();
      },
      error: (e: unknown) => {
        this.iniciando.set(false);
        this.error.set(mensajeDe(e, 'No pudimos iniciar la carga. Vuelve a intentarlo en un momento.'));
      },
    });
  }

  /** Pausar y reanudar van directo; cancelar pide confirmación porque no se puede reanudar. */
  accion(carga: CargaBaseVista, accion: 'pausar' | 'reanudar' | 'cancelar'): void {
    if (accion !== 'cancelar') {
      this.aplicar(carga, accion);
      return;
    }
    confirmar(this.dialogo, {
      titulo: 'Cancelar lo que falta',
      mensaje:
        'Los contactos que faltan no se cargan a Chatwoot y esta carga no se puede reanudar. Si solo quieres detenerla un rato, usa «Pausar». Las conversaciones y notas ya creadas se quedan.',
      detalle: `${carga.nombre} · ${carga.cifras.hechas} de ${carga.cifras.total} hechos`,
      textoConfirmar: 'Cancelar lo que falta',
      destructivo: true,
    }).subscribe(si => {
      if (si) this.aplicar(carga, accion);
    });
  }

  private aplicar(carga: CargaBaseVista, accion: 'pausar' | 'reanudar' | 'cancelar'): void {
    this.servicio.accion(carga.id, accion).subscribe({
      next: nueva => {
        this.cargas.set(this.cargas().map(c => (c.id === nueva.id ? nueva : c)));
        if (nueva.estado === 'en_curso') this.empezarSondeo();
      },
      error: (e: unknown) => this.notificador.error(e),
    });
  }

  avance(c: CargaBaseVista): number {
    return c.cifras.total ? Math.round(((c.cifras.hechas + c.cifras.fallidas) / c.cifras.total) * 100) : 0;
  }

  readonly nombreEstado: Record<CargaBaseVista['estado'], string> = {
    en_curso: 'En marcha',
    pausada: 'Pausada',
    terminada: 'Terminada',
    cancelada: 'Cancelada',
  };
}

/** El mensaje del servidor (y sus detalles por campo), o uno por defecto. */
function mensajeDe(error: unknown, porDefecto: string): string {
  if (typeof error === 'object' && error !== null && 'mensaje' in error) {
    const detalles =
      'detalles' in error && Array.isArray(error.detalles)
        ? (error.detalles as { mensaje?: string }[]).map(d => d.mensaje).filter((m): m is string => Boolean(m))
        : [];
    return [String(error.mensaje), ...detalles].join(' ');
  }
  return porDefecto;
}
