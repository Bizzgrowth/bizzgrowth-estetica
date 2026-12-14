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

/**
 * Colores de las gráficas. El acento NO se fija aquí: se lee en tiempo de ejecución del token `--crm-acento-marca`
 * (sale de `$marca-acento`, la única variable del acento en `_colors.scss`), así un cambio de acento llega también al
 * canvas. Los neutros son fijos: no dependen de la marca.
 */
const ACENTO_RESPALDO = '#3B82F6';

function tokenRaiz(token: string, respaldo: string): string {
  if (typeof document === 'undefined') return respaldo;
  return leerColor(document.documentElement, token, respaldo);
}

/** Acento de marca: línea principal, barras y anillos. */
export function colorAcento(): string {
  return tokenRaiz('--crm-acento-marca', ACENTO_RESPALDO);
}

/** El acento más hondo (`--crm-acento-fuerte`): la barra bajo el mouse. */
export function colorAcentoFuerte(): string {
  return tokenRaiz('--crm-acento-fuerte', '#2A5FB3');
}

/** Un tono de apoyo de la paleta (`--crm-tono-teal`, `--crm-tono-ambar`…). */
export function colorTono(tono: 'azul' | 'teal' | 'ambar' | 'verde' | 'morado' | 'rosa' | 'gris', respaldo = '#9AA0AE'): string {
  return tokenRaiz(`--crm-tono-${tono}`, respaldo);
}

/** Un color `#rrggbb` con transparencia (el canvas no entiende `color-mix`). */
export function conAlfa(color: string, alfa: number): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!hex) return color;
  const n = parseInt(hex[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alfa})`;
}

/** Texto de títulos (`--crm-texto-titulo`): fondo del tooltip y cifras sobre el lienzo. */
export const TEXTO_TITULO = '#2E3140';
/** Texto secundario de los ejes (AA sobre blanco). */
export const TEXTO_EJE = '#6B6F7E';
/** Cuadrícula casi invisible: guía sin competir con la serie. */
export const CUADRICULA = 'rgba(46, 49, 64, 0.06)';
/** Serie secundaria («equipo»): gris frío. */
export const GRIS_SERIE = '#A9ADBA';

/** Tooltip oscuro común a todas las gráficas. */
export const TOOLTIP_OSCURO = {
  backgroundColor: TEXTO_TITULO,
  titleColor: '#FFFFFF',
  bodyColor: '#FFFFFF',
  displayColors: false,
  padding: 10,
  cornerRadius: 10,
  caretPadding: 6,
};

/** Tooltip claro (referencia de diseño): tarjeta blanca con borde fino y texto oscuro. */
export const TOOLTIP_CLARO = {
  backgroundColor: '#FFFFFF',
  titleColor: TEXTO_TITULO,
  bodyColor: '#4A4E5C',
  borderColor: 'rgba(46, 49, 64, 0.12)',
  borderWidth: 1,
  displayColors: false,
  padding: 10,
  cornerRadius: 12,
  caretPadding: 8,
  titleFont: { weight: 600 as const },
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
  Chart.defaults.font.family = "'Inter', sans-serif";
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
