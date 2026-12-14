import { Injectable, NgZone, inject } from '@angular/core';
import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  DoughnutController,
  Filler,
  LineController,
  LineElement,
  LinearScale,
  PointElement,
  Tooltip,
  type ChartConfiguration,
  type ChartType,
} from 'chart.js';

/**
 * Gráficas del Dashboard con Chart.js.
 *
 * Solo se registran los controladores, elementos y escalas que usan las
 * gráficas de `inicio/` (línea, dona y barras), para no cargar Chart.js entero.
 * Los componentes no crean el `Chart` directamente sino con esta fábrica: así
 * las pruebas la sustituyen y comprueban los datos que se pasan, sin canvas.
 */

/** Acento de marca (`--crm-acento`, rosa malva en Aura): línea del área y barras del embudo. */
export const AZUL = '#B0577A';
/** El mismo azul al 10 %: relleno del área. */
export const AZUL_AREA = 'rgba(176, 87, 122, 0.1)';
/** Un punto más oscuro (`--crm-acento-fuerte` aproximado) para la barra bajo el mouse. */
export const AZUL_ACTIVO = '#93405F';
/** Texto de títulos (`--crm-texto-titulo`): fondo del tooltip y cifras sobre el lienzo. */
export const TEXTO_TITULO = '#2B1A21';
/** Texto secundario de los ejes. */
export const TEXTO_EJE = '#66535A';
/** Cuadrícula casi invisible: guía sin competir con la serie. */
export const CUADRICULA = 'rgba(43, 26, 33, 0.06)';

/** Tooltip oscuro común a todas las gráficas. */
export const TOOLTIP_OSCURO = {
  backgroundColor: TEXTO_TITULO,
  titleColor: '#FFFFFF',
  bodyColor: '#FFFFFF',
  displayColors: false,
  padding: 10,
  cornerRadius: 8,
  caretPadding: 6,
};

let registrado = false;

function registrar(): void {
  if (registrado) return;
  Chart.register(
    LineController,
    LineElement,
    PointElement,
    Filler,
    BarController,
    BarElement,
    DoughnutController,
    ArcElement,
    CategoryScale,
    LinearScale,
    Tooltip,
  );
  Chart.defaults.font.family = "'Open Sans', sans-serif";
  Chart.defaults.font.size = 12;
  Chart.defaults.color = TEXTO_EJE;
  registrado = true;
}

/**
 * Valor de un token `--crm-*` en el elemento, para pintar en el canvas con los
 * mismos colores que el resto del panel. Se lee al crear la gráfica, nunca en
 * el constructor.
 */
export function leerColor(elemento: Element, token: string, respaldo: string): string {
  return getComputedStyle(elemento).getPropertyValue(token).trim() || respaldo;
}

@Injectable({ providedIn: 'root' })
export class FabricaGraficas {
  private readonly zona = inject(NgZone);

  /**
   * Crea la gráfica fuera de la zona de Angular: cada movimiento del mouse
   * sobre el canvas no repinta la aplicación entera. Lo que el componente
   * necesita reflejar (p. ej. el segmento activo de la dona) va en signals.
   */
  crear<T extends ChartType>(lienzo: HTMLCanvasElement, configuracion: ChartConfiguration<T>): Chart<T> {
    registrar();
    return this.zona.runOutsideAngular(() => new Chart<T>(lienzo, configuracion));
  }

  /** Vuelve a pintar con los datos ya cambiados, sin recrear la gráfica. `none`: sin animación. */
  actualizar(grafica: { update(modo?: 'none'): void }, modo?: 'none'): void {
    this.zona.runOutsideAngular(() => grafica.update(modo));
  }

  /** Con movimiento reducido las gráficas aparecen sin animar. */
  movimientoReducido(): boolean {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
}
