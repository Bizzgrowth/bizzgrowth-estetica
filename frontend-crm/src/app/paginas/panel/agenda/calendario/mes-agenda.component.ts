import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, input, output, signal } from '@angular/core';
import type { DiaResumenAgenda } from '@bizzgrowth-crm/contratos';
import {
  ETIQUETA_DIA_SEMANA,
  NOMBRES_MES,
  ORDEN_LUNES_A_DOMINGO,
  mayusculaInicial,
  sumarDias,
} from '../../../../core/shared/utilidades/formato';
import { diaSemanaDe, lunesDe } from './geometria';

/**
 * Vista Mes de la agenda (vistas Mes y Año): solo para ver de un
 * vistazo qué días tienen algo agendado y cuánto. No se agenda, no se mueve
 * ni se edita nada desde aquí.
 *
 * Componente «tonto»: recibe el mes, los días del resumen
 * (`GET /agenda/resumen` de las 6 semanas visibles; lo pide la página) y el
 * día de hoy, y avisa del día elegido (`elegirDia`). La página abre la vista
 * Día de esa fecha.
 *
 * Todas las fechas son días civiles del negocio en AAAA-MM-DD: se suman con
 * `sumarDias` y nunca pasan por la hora del navegador.
 */

/** La cuadrícula del mes: 6 semanas de lunes a domingo, siempre (el mes más largo cabe). */
export const DIAS_CUADRICULA_MES = 42;

function dos(numero: number): string {
  return String(numero).padStart(2, '0');
}

/** AAAA-MM-DD → [año, mes 1-12, día]. */
function partes(fecha: string): [number, number, number] {
  const [anio, mes, dia] = fecha.split('-').map(Number);
  return [anio ?? 1970, mes ?? 1, dia ?? 1];
}

/** Días que tiene un mes (1-12); el día 0 del mes siguiente es el último de este. Febrero bisiesto, 29. */
export function diasDelMes(anio: number, mes: number): number {
  return new Date(Date.UTC(anio, mes, 0)).getUTCDate();
}

/**
 * Suma meses a una fecha AAAA-MM-DD conservando el día; si el mes de llegada
 * es más corto, se queda en su último día (31-ene + 1 mes = 28-feb, o 29 en
 * bisiesto). Cruza de año en los dos sentidos.
 */
export function sumarMeses(fecha: string, meses: number): string {
  const [anio, mes, dia] = partes(fecha);
  const indice = anio * 12 + (mes - 1) + meses;
  const nuevoAnio = Math.floor(indice / 12);
  const nuevoMes = indice - nuevoAnio * 12 + 1;
  const nuevoDia = Math.min(dia, diasDelMes(nuevoAnio, nuevoMes));
  return `${String(nuevoAnio).padStart(4, '0')}-${dos(nuevoMes)}-${dos(nuevoDia)}`;
}

/** Las 6 semanas que pinta la vista Mes del mes de `fecha`: del lunes de la semana del día 1, 42 días. */
export function rangoMes(fecha: string): { desde: string; hasta: string } {
  const desde = lunesDe(`${fecha.slice(0, 7)}-01`);
  return { desde, hasta: sumarDias(desde, DIAS_CUADRICULA_MES - 1) };
}

/** Del 1 de enero al 31 de diciembre (365 o 366 días: dentro del máximo de la API). */
export function rangoAno(anio: number): { desde: string; hasta: string } {
  return { desde: `${anio}-01-01`, hasta: `${anio}-12-31` };
}

/** «Noviembre de 2026», el título de la vista Mes. */
export function textoPeriodoMes(fecha: string): string {
  const [anio, mes] = partes(fecha);
  return `${mayusculaInicial(NOMBRES_MES[mes - 1] ?? '')} de ${anio}`;
}

/** «8 citas», «1 cita» o «sin citas». */
export function textoCitas(citas: number): string {
  if (citas <= 0) return 'sin citas';
  return `${citas} ${citas === 1 ? 'cita' : 'citas'}`;
}

/** «Martes 14 de marzo». */
export function nombreDia(fecha: string): string {
  const [, mes, dia] = partes(fecha);
  return `${ETIQUETA_DIA_SEMANA[diaSemanaDe(fecha)] ?? ''} ${dia} de ${NOMBRES_MES[mes - 1] ?? ''}`;
}

/**
 * Lo que oye el lector de pantalla en cada día: «Martes 14 de marzo, 6 citas»,
 * con «hoy» y «festivo» delante del conteo cuando tocan.
 */
export function etiquetaDia(fecha: string, citas: number, marcas: { esHoy?: boolean; festivo?: boolean } = {}): string {
  const piezas = [nombreDia(fecha)];
  if (marcas.esHoy) piezas.push('hoy');
  if (marcas.festivo) piezas.push('festivo');
  piezas.push(textoCitas(citas));
  return piezas.join(', ');
}

/** Un día de la cuadrícula, ya con todo lo que se pinta. */
interface CeldaMes {
  fecha: string;
  numero: number;
  /** Del mes elegido; los de los meses vecinos van atenuados. */
  delMes: boolean;
  esHoy: boolean;
  festivo: boolean;
  domingo: boolean;
  citas: number;
  /** Largo de la barrita: las citas del día frente al día más ocupado del mes (0-100). */
  porcentaje: number;
  etiqueta: string;
}

/** Cabeceras de lunes a domingo, sacadas de la única lista de días («Lun», «L», «Lunes»). */
const CABECERAS = ORDEN_LUNES_A_DOMINGO.map(indice => {
  const nombre = ETIQUETA_DIA_SEMANA[indice] ?? '';
  return { largo: nombre.slice(0, 3), corto: nombre.charAt(0), nombre };
});

@Component({
  selector: 'app-mes-agenda',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './mes-agenda.component.html',
  styleUrl: './mes-agenda.component.scss',
})
export class MesAgendaComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** El mes a la vista, AAAA-MM. */
  readonly mes = input.required<string>();
  /** Días del resumen; los que falten cuentan como 0 citas y no festivos. */
  readonly dias = input<readonly DiaResumenAgenda[]>([]);
  /** Hoy en hora del negocio, AAAA-MM-DD. Va como entrada para que las pruebas no dependan del reloj. */
  readonly hoy = input.required<string>();

  /** El día elegido (AAAA-MM-DD): la página abre la vista Día de esa fecha. */
  readonly elegirDia = output<string>();

  protected readonly cabeceras = CABECERAS;
  protected readonly titulo = computed(() => textoPeriodoMes(`${this.mes()}-01`));

  protected readonly semanas = computed<CeldaMes[][]>(() => {
    const mes = this.mes();
    const prefijo = `${mes}-`;
    const hoy = this.hoy();
    const { desde } = rangoMes(`${mes}-01`);

    const porFecha = new Map<string, DiaResumenAgenda>();
    let maximo = 0;
    for (const dia of this.dias()) {
      porFecha.set(dia.fecha, dia);
      if (dia.fecha.startsWith(prefijo)) maximo = Math.max(maximo, dia.citas);
    }

    const semanas: CeldaMes[][] = [];
    for (let semana = 0; semana < DIAS_CUADRICULA_MES / 7; semana++) {
      const fila: CeldaMes[] = [];
      for (let columna = 0; columna < 7; columna++) {
        const fecha = sumarDias(desde, semana * 7 + columna);
        const dato = porFecha.get(fecha);
        const citas = Math.max(0, dato?.citas ?? 0);
        const festivo = dato?.festivo ?? false;
        const delMes = fecha.startsWith(prefijo);
        const esHoy = fecha === hoy;
        fila.push({
          fecha,
          numero: Number(fecha.slice(8, 10)),
          delMes,
          esHoy,
          festivo,
          domingo: columna === 6,
          citas,
          // Solo los días del mes llevan barrita: los vecinos se comparan con otro mes.
          porcentaje: delMes && maximo > 0 ? Math.round((citas / maximo) * 100) : 0,
          etiqueta: etiquetaDia(fecha, citas, { esHoy, festivo }),
        });
      }
      semanas.push(fila);
    }
    return semanas;
  });

  // ── Teclado: un solo día entra en el orden de tabulación ─────────────────

  /** El último día enfocado; las flechas se mueven desde ahí. */
  private readonly enfocada = signal<string | null>(null);

  /**
   * El día que recibe el Tab: el último enfocado si sigue en la cuadrícula; si
   * no, hoy si es de este mes, y si no, el día 1.
   */
  protected readonly tabulable = computed(() => {
    const mes = this.mes();
    const { desde, hasta } = rangoMes(`${mes}-01`);
    const enfocada = this.enfocada();
    if (enfocada && enfocada >= desde && enfocada <= hasta) return enfocada;
    const hoy = this.hoy();
    return hoy.startsWith(`${mes}-`) ? hoy : `${mes}-01`;
  });

  protected alEnfocar(fecha: string): void {
    this.enfocada.set(fecha);
  }

  /**
   * Flechas: un día a los lados, una semana arriba y abajo; Inicio y Fin, el
   * lunes y el domingo de la semana. Enter y Espacio los resuelve el botón.
   * No se sale de las 6 semanas: para cambiar de mes están las flechas de la página.
   */
  protected alTecla(evento: KeyboardEvent, fecha: string): void {
    const columna = (diaSemanaDe(fecha) + 6) % 7;
    let salto: number;
    switch (evento.key) {
      case 'ArrowLeft':
        salto = -1;
        break;
      case 'ArrowRight':
        salto = 1;
        break;
      case 'ArrowUp':
        salto = -7;
        break;
      case 'ArrowDown':
        salto = 7;
        break;
      case 'Home':
        salto = -columna;
        break;
      case 'End':
        salto = 6 - columna;
        break;
      default:
        return;
    }
    evento.preventDefault();
    const destino = sumarDias(fecha, salto);
    const { desde, hasta } = rangoMes(`${this.mes()}-01`);
    if (destino < desde || destino > hasta) return;
    this.enfocada.set(destino);
    this.host.nativeElement.querySelector<HTMLButtonElement>(`[data-fecha="${destino}"]`)?.focus();
  }
}
