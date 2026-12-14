import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import type { CitaCalendario, ReservaIaCalendario } from '@bizzgrowth-crm/contratos';
import { BloqueCitaComponent } from './bloque-cita.component';
import { RouterLink } from '@angular/router';
import {
  PX_POR_HORA,
  ajustarAIntervalo,
  isoEn,
  lineaAhora,
  posicion,
  type ColumnaAgenda,
  type HorarioRejilla,
} from './geometria';
import { ZONA } from '../../../../core/shared/utilidades/formato';

/** Lo que pide «Crear cita» al hacer clic en un hueco: profesional, día y hora ya puestos. */
export interface AgendarEnHueco {
  profesionalId: string;
  /** AAAA-MM-DD de la columna. */
  fecha: string;
  /** ISO 8601 del inicio. */
  inicio: string;
}

/** El hueco libre bajo el ratón, ya ajustado al intervalo de la columna. */
interface Hueco {
  clave: string;
  top: number;
  alto: number;
  /** Minutos desde la medianoche (el negocio). */
  minutos: number;
}

/** Un tramo ocupado de la columna, en píxeles desde arriba de la rejilla. */
interface Tramo {
  desde: number;
  hasta: number;
}

/** Ancho mínimo de una columna: en Día cabe el nombre del cliente; en Semana entran siete. */
const ANCHO_MINIMO = { dia: 200, semana: 120 } as const;

/**
 * Margen al comparar tramos en píxeles: las posiciones salen de divisiones
 * (58 px por hora) y un hueco que termina justo donde empieza otra cita no
 * debe contarse como encima por una milésima.
 */
const TOLERANCIA_PX = 0.5;

/** Estados que no se dibujan en la rejilla (respuesta 4.16). */
const NO_SE_DIBUJAN = new Set(['cancelada', 'liberada']);

/**
 * `HH:MM` o minutos → minutos desde la medianoche. El horario de la respuesta
 * llega como `HH:MM` (`CalendarioAgenda.horario`); se acepta también un número
 * por si la geometría lo da ya convertido.
 */
function minutosDe(valor: unknown): number {
  if (typeof valor === 'number') return valor;
  const [horas, minutos] = String(valor).split(':');
  return Number(horas) * 60 + Number(minutos ?? 0);
}

/** Minutos desde la medianoche → `HH:MM`. */
function hhmm(minutos: number): string {
  const total = Math.round(minutos);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** Hora del negocio de un instante, `HH:MM` en 24 h (el negocio no cambia de hora en el año). */
const HORA_NEGOCIO = new Intl.DateTimeFormat('es-CO', { timeZone: ZONA, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/**
 * Rejilla del calendario de la agenda (fase 2: vista Día; lista para Semana).
 *
 * Solo dibuja: recibe las columnas ya armadas (`ColumnaAgenda`, de la
 * geometría) y avisa de dos cosas, abrir una cita y agendar en un hueco. La
 * página decide qué columnas hay, pide los datos y abre los paneles.
 *
 * - Una tarjeta blanca con la columna de horas fija a la izquierda y la fila
 *   de cabeceras fija arriba: si no cabe, la rejilla se desplaza por dentro
 *   y nunca se pierde a qué hora ni a quién corresponde lo que se ve.
 * - Las líneas de hora y media hora son el fondo de cada columna (degradados
 *   repetidos): dos divs por hora en cada columna serían cientos de nodos.
 * - El hueco «+ Agendar» solo existe bajo el ratón y no se puede tabular:
 *   serían cientos de paradas. Con teclado se agenda desde el botón «Agendar
 *   cita» de la página. Las citas sí se tabulan: son botones.
 */
@Component({
  selector: 'app-rejilla-agenda',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BloqueCitaComponent, RouterLink],
  templateUrl: './rejilla-agenda.component.html',
  styleUrl: './rejilla-agenda.component.scss',
})
export class RejillaAgendaComponent {
  readonly horario = input.required<HorarioRejilla>();
  readonly columnas = input.required<ColumnaAgenda[]>();
  readonly modo = input<'dia' | 'semana'>('dia');
  /** Lo actualiza la página cada minuto: mueve la línea de ahora y recalcula «sin llegar». */
  readonly ahora = input<Date>(new Date());
  /** Sin el permiso de agendar no se ofrece ningún hueco. Apagado por defecto: el permiso lo da la página. */
  readonly puedeAgendar = input(false);
  /** La cita recién agendada: se resalta y se trae a la vista. */
  readonly resaltada = input<string | null>(null);

  readonly abrirCita = output<CitaCalendario>();
  readonly agendar = output<AgendarEnHueco>();

  protected readonly pxPorHora = PX_POR_HORA;
  protected readonly hhmm = hhmm;

  /** El hueco bajo el ratón, o ninguno. */
  protected readonly hueco = signal<Hueco | null>(null);

  private readonly inicioMin = computed(() => minutosDe(this.horario().inicio));
  private readonly finMin = computed(() => minutosDe(this.horario().fin));

  /** Alto de la rejilla: 58 px por hora del horario. */
  protected readonly altoTotal = computed(() => Math.max(0, ((this.finMin() - this.inicioMin()) / 60) * PX_POR_HORA));

  /** Una etiqueta por cada hora en punto del horario (la última hora no se rotula: es el borde). */
  protected readonly horas = computed(() => {
    const inicio = this.inicioMin();
    const salida: { minutos: number; top: number; etiqueta: string }[] = [];
    for (let m = Math.ceil(inicio / 60) * 60; m < this.finMin(); m += 60) {
      salida.push({ minutos: m, top: ((m - inicio) / 60) * PX_POR_HORA, etiqueta: hhmm(m) });
    }
    return salida;
  });

  /**
   * Dónde cae la primera hora en punto y la primera media hora: los
   * degradados del fondo empiezan ahí. Un horario que arranca a las 7:30 no
   * puede pintar la línea de las 8 a las 7:30.
   */
  protected readonly desfaseHora = computed(() => this.desfase(60));
  protected readonly desfaseMedia = computed(() => this.desfase(30));

  protected readonly plantillaColumnas = computed(
    () => `var(--rejilla-ancho-horas) repeat(${this.columnas().length}, minmax(${ANCHO_MINIMO[this.modo()]}px, 1fr))`,
  );

  /**
   * Lo que se pinta en cada columna, en píxeles. No depende de `ahora`: la
   * línea de ahora va aparte para no recolocar todas las citas cada minuto.
   */
  protected readonly vista = computed(() => {
    const horario = this.horario();
    return this.columnas().map(columna => {
      const citas = columna.citas
        .filter(cita => !NO_SE_DIBUJAN.has(cita.estado))
        .map(cita => ({ cita, ...posicion(cita.inicio, cita.fin, columna.fecha, horario) }));
      const reservas = columna.reservasIa.map((reserva: ReservaIaCalendario) => ({
        reserva,
        ...posicion(reserva.inicio, reserva.fin, columna.fecha, horario),
      }));
      // Donde no puede caer un hueco: donde el profesional ya está ocupado (sus citas) y lo
      // que apartó la IA. Las zonas rayadas (fuera de jornada, pausas, festivos, cierres) solo
      // informan: no impiden agendar.
      const ocupado: Tramo[] = [
        ...citas.map(c => ({ desde: c.top, hasta: c.top + c.alto })),
        ...reservas.map(r => ({ desde: r.top, hasta: r.top + r.alto })),
      ];
      return { columna, citas, reservas, ocupado };
    });
  });

  /** Posición de la línea de ahora en cada columna (null si la columna no es de hoy o la hora está fuera). */
  protected readonly lineas = computed(() => {
    const ahora = this.ahora();
    const horario = this.horario();
    return this.columnas().map(columna => lineaAhora(ahora, columna.fecha, horario));
  });

  /** La etiqueta naranja de la columna de horas: solo si alguna columna muestra la línea. */
  protected readonly ahoraEnHoras = computed(() => {
    const top = this.lineas().find((linea): linea is number => linea !== null);
    return top === undefined ? null : { top, etiqueta: HORA_NEGOCIO.format(this.ahora()) };
  });

  /** En Semana, la columna de hoy lleva fondo levemente azulado (en Día todas son de hoy y sobraría). */
  protected esHoyResaltado(columna: ColumnaAgenda): boolean {
    return this.modo() === 'semana' && columna.cabecera.esHoy;
  }

  protected conteo(n: number): string {
    return `${n} ${n === 1 ? 'cita' : 'citas'}`;
  }

  /**
   * El ratón se mueve por una columna: calcula el hueco del intervalo que hay
   * debajo. No hay hueco sin permiso, en una columna que no se agenda (la de
   * la IA), fuera del horario, ni encima de algo ocupado.
   */
  protected moverSobre(evento: MouseEvent, columna: ColumnaAgenda, ocupado: Tramo[]): void {
    if (!this.puedeAgendar() || !columna.agendable || columna.cabecera.tipo === 'ia' || !columna.profesionalId) {
      this.limpiarHueco();
      return;
    }
    const caja = (evento.currentTarget as HTMLElement).getBoundingClientRect();
    const inicio = this.inicioMin();
    const intervalo = columna.intervaloMinutos > 0 ? columna.intervaloMinutos : 30;
    const minutos = ajustarAIntervalo(inicio + ((evento.clientY - caja.top) / PX_POR_HORA) * 60, intervalo);
    if (minutos < inicio || minutos + intervalo > this.finMin()) {
      this.limpiarHueco();
      return;
    }
    const top = ((minutos - inicio) / 60) * PX_POR_HORA;
    const alto = (intervalo / 60) * PX_POR_HORA;
    const encima = ocupado.some(t => top < t.hasta - TOLERANCIA_PX && top + alto > t.desde + TOLERANCIA_PX);
    if (encima) {
      this.limpiarHueco();
      return;
    }
    const actual = this.hueco();
    // El mismo hueco: no se toca la señal, así no se repinta en cada píxel del ratón.
    if (actual && actual.clave === columna.clave && actual.minutos === minutos) return;
    this.hueco.set({ clave: columna.clave, top, alto, minutos });
  }

  protected limpiarHueco(): void {
    if (this.hueco() !== null) this.hueco.set(null);
  }

  /** Clic en «+ Agendar HH:MM»: abre «Crear cita» con profesional, día y hora ya llenos. */
  protected agendarEn(columna: ColumnaAgenda): void {
    const hueco = this.hueco();
    if (!hueco || hueco.clave !== columna.clave || !columna.profesionalId || !this.puedeAgendar()) return;
    this.agendar.emit({ profesionalId: columna.profesionalId, fecha: columna.fecha, inicio: isoEn(columna.fecha, hueco.minutos) });
  }

  private desfase(paso: number): number {
    const inicio = this.inicioMin();
    return ((Math.ceil(inicio / paso) * paso - inicio) / 60) * PX_POR_HORA;
  }
}
