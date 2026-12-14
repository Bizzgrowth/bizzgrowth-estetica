import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import {
  estadoVisualCita,
  type CalendarioAgenda,
  type CitaCalendario,
  type ProfesionalCalendario,
  type EstadoVisualCita,
  type ReservaIaCalendario,
} from '@bizzgrowth-crm/contratos';
import { ETIQUETA_ESTADO_VISUAL, ETIQUETA_TIPO_CITA, fechaNegocioDe, horaCortaNegocio, nombreClienteVisible } from './geometria';

/** Una fila de la lista: una cita que se abre, o una reserva de la IA de solo lectura. */
type FilaLista =
  | {
      clase: 'cita';
      clave: string;
      inicioMs: number;
      cita: CitaCalendario;
      profesional: ProfesionalCalendario;
      estado: EstadoVisualCita;
      horas: string;
    }
  | { clase: 'reserva'; clave: string; inicioMs: number; reserva: ReservaIaCalendario; horas: string };

interface DiaLista {
  fecha: string;
  titulo: string;
  esHoy: boolean;
  /** Citas del día (sin contar las reservas de la IA), para el «N citas» del encabezado. */
  citas: number;
  filas: FilaLista[];
}

/** No se listan, igual que no se dibujan en la rejilla (respuesta 4.16). */
const NO_SE_MUESTRAN = new Set(['cancelada', 'liberada']);

/** «lunes, 16 de noviembre». La fecha se lee a mediodía UTC para que ninguna zona la cambie de día. */
const TITULO_DIA = new Intl.DateTimeFormat('es-CO', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });

/** Minúsculas y sin tildes: «maria» encuentra a «María». */
function normalizar(texto: string): string {
  return texto.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('es-CO').trim();
}

/**
 * Vista Lista de la agenda: las citas del periodo (la semana de la fecha
 * elegida; lo decide la página al pedir `calendario`) agrupadas por día.
 *
 * Es la vista para revisar y buscar, y la que mejor se lee en un celular: la
 * rejilla necesita ancho, una lista no. Solo pinta y avisa (`abrirCita`); la
 * página abre el panel lateral.
 *
 * - Respeta el selector de profesionales de la página (`visibles`).
 * - Las canceladas y liberadas no salen (como en la rejilla).
 * - Las reservas de la IA salen en gris y no se abren: no tienen cliente ni
 *   profesional en el CRM. Al buscar por cliente se ocultan, porque no
 *   pueden coincidir.
 * - El estado sale de `estadoVisualCita` con `ahora`: «sin llegar» se calcula
 *   y cambia con el reloj, no se guarda.
 */
@Component({
  selector: 'app-lista-agenda',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './lista-agenda.component.html',
  styleUrl: './lista-agenda.component.scss',
})
export class ListaAgendaComponent {
  readonly calendario = input.required<CalendarioAgenda>();
  /** Ids de los profesionales elegidos en la página. Vacío = ninguno elegido. */
  readonly visibles = input<ReadonlySet<string>>(new Set<string>());
  readonly ahora = input<Date>(new Date());
  /** La cita recién agendada: su fila se resalta. */
  readonly resaltada = input<string | null>(null);

  readonly abrirCita = output<CitaCalendario>();

  protected readonly etiquetaEstado = ETIQUETA_ESTADO_VISUAL;
  protected readonly etiquetaTipo = ETIQUETA_TIPO_CITA;

  /** Búsqueda local por nombre de cliente. */
  protected readonly busqueda = signal('');

  protected readonly dias = computed<DiaLista[]>(() => {
    const calendario = this.calendario();
    const visibles = this.visibles();
    const ahora = this.ahora();
    const buscado = normalizar(this.busqueda());
    const hoy = fechaNegocioDe(ahora);

    const filas: FilaLista[] = [];
    for (const profesional of calendario.profesionales) {
      if (!visibles.has(profesional.id)) continue;
      for (const cita of profesional.citas) {
        if (NO_SE_MUESTRAN.has(cita.estado)) continue;
        // Sin nombre (sin `cliente:leer` sobre ella) no hay nada que buscar.
        if (buscado && !normalizar(cita.clienteNombre ?? '').includes(buscado)) continue;
        filas.push({
          clase: 'cita',
          clave: cita.id,
          inicioMs: Date.parse(cita.inicio),
          cita,
          profesional,
          estado: estadoVisualCita(cita, ahora),
          horas: `${horaCortaNegocio(cita.inicio)} – ${horaCortaNegocio(cita.fin)}`,
        });
      }
    }
    if (!buscado) {
      for (const reserva of calendario.reservasIa) {
        filas.push({
          clase: 'reserva',
          clave: `ia-${reserva.id}`,
          inicioMs: Date.parse(reserva.inicio),
          reserva,
          horas: `${horaCortaNegocio(reserva.inicio)} – ${horaCortaNegocio(reserva.fin)}`,
        });
      }
    }
    filas.sort((a, b) => a.inicioMs - b.inicioMs);

    // Agrupar por día del negocio, ya en orden porque las filas lo están.
    const porDia = new Map<string, DiaLista>();
    for (const fila of filas) {
      const fecha = fechaNegocioDe(new Date(fila.inicioMs));
      let dia = porDia.get(fecha);
      if (!dia) {
        const titulo = TITULO_DIA.format(new Date(`${fecha}T12:00:00Z`));
        dia = { fecha, titulo: titulo.charAt(0).toLocaleUpperCase('es-CO') + titulo.slice(1), esHoy: fecha === hoy, citas: 0, filas: [] };
        porDia.set(fecha, dia);
      }
      dia.filas.push(fila);
      if (fila.clase === 'cita') dia.citas += 1;
    }
    return [...porDia.values()];
  });

  /** Hay texto buscado: el vacío dice que nada coincide, no que la semana esté libre. */
  protected readonly buscando = computed(() => normalizar(this.busqueda()) !== '');
  /** El nombre, o «Cliente» si la API no lo manda (sin `cliente:leer` sobre ella). */
  protected readonly nombreCliente = nombreClienteVisible;

  protected conteo(n: number): string {
    return `${n} ${n === 1 ? 'cita' : 'citas'}`;
  }

  protected buscar(evento: Event): void {
    this.busqueda.set((evento.target as HTMLInputElement).value);
  }
}
