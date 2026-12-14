import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, output, signal } from '@angular/core';
import type { DiaResumenAgenda } from '@bizzgrowth-crm/contratos';
import { NOMBRES_MES, mayusculaInicial, sumarDias } from '../../../../core/shared/utilidades/formato';
import { diaSemanaDe } from './geometria';
import { diasDelMes, etiquetaDia, sumarMeses, textoCitas } from './mes-agenda.component';

/**
 * Vista Año de la agenda (vistas Mes y Año): los 12 meses en
 * miniatura con un mapa de calor de citas por día. Solo para ver; no se
 * agenda nada desde aquí.
 *
 * Componente «tonto»: recibe el año, los días del resumen (del 1-ene al
 * lo pide la página) y hoy, y avisa del mes elegido (`elegirMes`,
 * AAAA-MM). La página abre la vista Mes de ese mes.
 */

/** Niveles con color del mapa de calor (más el 0, sin color): 5 tonos en la leyenda. */
export const NIVELES_CALOR = 4;

/**
 * Nivel de un día (0-4) frente al día más ocupado del año: 0 sin citas; si
 * no, el cuarto en que cae (1 hasta el 25 % del máximo, 4 por encima del 75 %).
 */
export function nivelCalor(citas: number, maximo: number): number {
  if (citas <= 0 || maximo <= 0) return 0;
  return Math.min(NIVELES_CALOR, Math.max(1, Math.ceil((citas / maximo) * NIVELES_CALOR)));
}

interface DiaAno {
  fecha: string;
  numero: number;
  /** Columna 1 (lunes) … 7 (domingo); solo se usa en el día 1 para colocar el mes. */
  columna: number;
  nivel: number;
  esHoy: boolean;
  /** Jueves a domingo: el globo se abre hacia la izquierda para no salirse de la tarjeta. */
  derecha: boolean;
  /** «Martes 14 de marzo, 6 citas», para el lector de pantalla. */
  etiqueta: string;
  /** «14 de marzo: 6 citas», el globo al pasar el mouse o enfocar. */
  detalle: string;
}

interface MesAno {
  /** AAAA-MM. */
  clave: string;
  nombre: string;
  citas: number;
  etiqueta: string;
  dias: DiaAno[];
}

@Component({
  selector: 'app-ano-agenda',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './ano-agenda.component.html',
  styleUrl: './ano-agenda.component.scss',
})
export class AnoAgendaComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly anio = input.required<number>();
  /** Días del resumen; los que falten cuentan como 0 citas. */
  readonly dias = input<readonly DiaResumenAgenda[]>([]);
  /** Hoy en hora del negocio, AAAA-MM-DD. */
  readonly hoy = input.required<string>();

  /** El mes elegido, AAAA-MM: la página abre la vista Mes. */
  readonly elegirMes = output<string>();

  protected readonly iniciales = ['L', 'M', 'M', 'J', 'V', 'S', 'D'] as const;
  /** Los tonos de la leyenda, de menos a más. */
  protected readonly nivelesLeyenda = Array.from({ length: NIVELES_CALOR + 1 }, (_, i) => i);

  protected readonly meses = computed<MesAno[]>(() => {
    const anio = this.anio();
    const hoy = this.hoy();
    const porFecha = new Map<string, number>();
    let maximo = 0;
    for (const dia of this.dias()) {
      if (!dia.fecha.startsWith(`${anio}-`)) continue;
      porFecha.set(dia.fecha, Math.max(0, dia.citas));
      maximo = Math.max(maximo, dia.citas);
    }
    const festivos = new Set(this.dias().filter(d => d.festivo).map(d => d.fecha));

    return NOMBRES_MES.map((nombreMes, i): MesAno => {
      const mes = i + 1;
      const clave = `${anio}-${String(mes).padStart(2, '0')}`;
      const nombre = mayusculaInicial(nombreMes);
      let total = 0;
      const dias: DiaAno[] = [];
      for (let numero = 1; numero <= diasDelMes(anio, mes); numero++) {
        const fecha = `${clave}-${String(numero).padStart(2, '0')}`;
        const citas = porFecha.get(fecha) ?? 0;
        const columna = ((diaSemanaDe(fecha) + 6) % 7) + 1;
        const esHoy = fecha === hoy;
        total += citas;
        dias.push({
          fecha,
          numero,
          columna,
          nivel: nivelCalor(citas, maximo),
          esHoy,
          derecha: columna >= 4,
          etiqueta: etiquetaDia(fecha, citas, { esHoy, festivo: festivos.has(fecha) }),
          detalle: `${numero} de ${nombreMes}: ${textoCitas(citas)}`,
        });
      }
      return {
        clave,
        nombre,
        citas: total,
        etiqueta: `Ver ${nombreMes} de ${anio} en la vista Mes, ${textoCitas(total)}`,
        dias,
      };
    });
  });

  // ── Teclado: un solo día del año entra en el orden de tabulación ─────────

  private readonly enfocada = signal<string | null>(null);

  /** El último día enfocado si es de este año; si no, hoy si lo es, y si no, el 1 de enero. */
  protected readonly tabulable = computed(() => {
    const prefijo = `${this.anio()}-`;
    const enfocada = this.enfocada();
    if (enfocada?.startsWith(prefijo)) return enfocada;
    const hoy = this.hoy();
    return hoy.startsWith(prefijo) ? hoy : `${prefijo}01-01`;
  });

  protected alEnfocar(fecha: string): void {
    this.enfocada.set(fecha);
  }

  /**
   * Flechas: un día a los lados, una semana arriba y abajo; Re Pág y Av Pág,
   * un mes; Inicio y Fin, el primer y el último día del mes. No sale del año:
   * para eso están las flechas de la página.
   */
  protected alTecla(evento: KeyboardEvent, fecha: string): void {
    let destino: string;
    switch (evento.key) {
      case 'ArrowLeft':
        destino = sumarDias(fecha, -1);
        break;
      case 'ArrowRight':
        destino = sumarDias(fecha, 1);
        break;
      case 'ArrowUp':
        destino = sumarDias(fecha, -7);
        break;
      case 'ArrowDown':
        destino = sumarDias(fecha, 7);
        break;
      case 'PageUp':
        destino = sumarMeses(fecha, -1);
        break;
      case 'PageDown':
        destino = sumarMeses(fecha, 1);
        break;
      case 'Home':
        destino = `${fecha.slice(0, 7)}-01`;
        break;
      case 'End': {
        const [anio, mes] = fecha.split('-').map(Number);
        destino = `${fecha.slice(0, 7)}-${String(diasDelMes(anio ?? 1970, mes ?? 1)).padStart(2, '0')}`;
        break;
      }
      default:
        return;
    }
    evento.preventDefault();
    if (!destino.startsWith(`${this.anio()}-`)) return;
    this.enfocada.set(destino);
    this.host.nativeElement.querySelector<HTMLButtonElement>(`[data-fecha="${destino}"]`)?.focus();
  }
}
