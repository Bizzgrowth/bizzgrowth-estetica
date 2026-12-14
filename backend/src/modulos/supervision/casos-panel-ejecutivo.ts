import { Inject, Injectable, Optional } from '@nestjs/common';
import { BaseDatos } from '../../nucleo/base-datos';
import { Configuracion } from '../../nucleo/configuracion';
import type { Contexto } from '../../nucleo/contexto';
import { puedeEfectivo } from '../../nucleo/guardia';
import { exigirCuenta } from '../exigir';
import { PagosMercadoPago } from '../mercadopago/pagos-mercadopago';
import { sondearTodo, TIEMPO_SONDA_MS, type FetchSonda, type ItemIntegracion } from './sondas-integraciones';

export interface Kpi {
  codigo: string;
  etiqueta: string;
  valor: number;
  /** Unidad para que el panel no tenga que adivinar cómo formatear. */
  unidad: 'cantidad' | 'cop';
  /** Cómo se calcula. Un KPI sin fórmula visible no se puede discutir. */
  formula: string;
}

export interface PanelEjecutivo {
  kpis: Kpi[];
  /** Momento del cálculo: el contrato pide frescura ≤ 5 min. */
  calculadoEn: string;
  /** Si el valor estimado de cartera viaja o no, según el rol. */
  incluyeValores: boolean;
}

/** Lo que devuelve el semáforo: cada integración con su estado, el momento y el tiempo máximo de las sondas. */
export interface SemaforoIntegraciones {
  items: ItemIntegracion[];
  comprobadoEn: string;
  tiempoMaximoMs: number;
}

/**
 * Panel ejecutivo: Indicadores es control y supervisión.
 *
 * Cada KPI viaja con su fórmula. No es documentación: es lo que permite que la
 * gerencia discuta un número en vez de desconfiar de él. Un tablero cuyos
 * números nadie sabe de dónde salen se deja de mirar a la segunda semana.
 *
 * Los importes solo se incluyen para quien puede ver valores: el panel
 * no los esconde en la plantilla, el servidor no los envía.
 *
 * Solo van aquí los números que el Dashboard (`GET /api/panel/metricas`) no
 * tiene: los seguimientos del protocolo y la cartera. Los leads, el embudo, la
 * conversión, el SLA de primera respuesta, los clientes y las citas tienen su
 * única fuente en el Dashboard; los tiempos de primera respuesta, en «Tiempos
 * de atención» (se quitaron de aquí `leads_totales`,
 * `primera_respuesta`, `minutos_primera_respuesta` y `asistencia`). Quien ve
 * Dirección (`panel:ejecutivo`: ADMIN, SUPERVISOR, AUDITORÍA y la plataforma)
 * también ve el Dashboard con Leads.
 */
@Injectable()
export class CasosPanelEjecutivo {
  /** El entorno de las sondas (URLs e interruptores). Solo las pruebas lo cambian. */
  entorno: Record<string, string | undefined> = process.env;
  /** `fetch` de las sondas. Solo las pruebas lo cambian. */
  fetchSonda: FetchSonda = (url, init) => fetch(url, init);
  /** Tiempo máximo de cada sonda (K-12: un servicio caído da «error» en ≤ 5 s). */
  tiempoSondaMs = TIEMPO_SONDA_MS;
  /**
   * Cuánto vale una comprobación. Varias personas mirando Dirección a la vez
   * no multiplican las llamadas a Chatwoot, ni al agente: comparten
   * la última comprobación (o la que está en curso) durante este tiempo.
   */
  cacheMs = 15_000;
  private ultima: { hasta: number; promesa: Promise<SemaforoIntegraciones> } | null = null;

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    // (K-12): las sondas leen Chatwoot y el token del agente de aquí.
    @Inject(Configuracion) private readonly configuracion: Pick<Configuracion, 'chatwoot' | 'agenteTokenServicio'>,
    // Mercado Pago según su fila de «Conexiones»; sin ella (algunas pruebas), se informa como simulado.
    @Optional() @Inject(PagosMercadoPago) private readonly mercadoPago?: Pick<PagosMercadoPago, 'estadoSemaforo'>,
  ) {}

  async resumen(contexto: Contexto): Promise<PanelEjecutivo> {
    const cuentaId = exigirCuenta(contexto);
    // El valor pendiente de las órdenes es un dato del módulo Órdenes: se muestra a quien también lo tiene.
    const verValores = await puedeEfectivo(this.db, contexto, 'orden:leer');

    const [protocolos, cartera] = await Promise.all([
      this.db.query<{ pendientes: string; escaladas: string; vencidas: string }>(
        `SELECT count(*) FILTER (WHERE estado IN ('pendiente','enviada'))::text AS pendientes,
                count(*) FILTER (WHERE escalada_en IS NOT NULL AND completada_en IS NULL)::text AS escaladas,
                -- E-P8H (KPI «vencidas»): con CRM_P4_AUTOMATICO encendido, la vuelta de
                -- seguimiento pasa las tareas a 'vencida' (E-P4, K-26); sin esto saldrían del KPI.
                count(*) FILTER (WHERE estado = 'vencida' OR (estado IN ('pendiente','enviada') AND ventana_hasta < now()))::text AS vencidas
         FROM tareas_protocolo WHERE cuenta_id = $1`,
        [cuentaId],
      ),
      // Sin permiso para ver importes, la cartera ni se calcula.
      verValores
        ? this.db.query<{ pendiente_cop: string }>(
            `SELECT coalesce(sum(i.precio_unitario_cop * i.cantidad), 0)::text AS pendiente_cop
             FROM ordenes_servicio o
             JOIN items_orden i ON i.orden_id = o.id
             WHERE o.cuenta_id = $1 AND o.emitida_en IS NOT NULL AND NOT i.ejecutado`,
            [cuentaId],
          )
        : null,
    ]);

    const filaProtocolos = protocolos.rows[0];

    const kpis: Kpi[] = [
      {
        codigo: 'seguimientos_pendientes',
        etiqueta: 'Seguimientos por hacer',
        valor: Number(filaProtocolos?.pendientes ?? 0),
        unidad: 'cantidad',
        formula: 'Tareas de protocolo pendientes o ya enviadas sin cerrar.',
      },
      {
        codigo: 'seguimientos_escalados',
        etiqueta: 'Seguimientos esperando a una persona',
        valor: Number(filaProtocolos?.escaladas ?? 0),
        unidad: 'cantidad',
        formula: 'Tareas escaladas a una persona que siguen sin cerrarse.',
      },
      {
        codigo: 'seguimientos_vencidos',
        etiqueta: 'Seguimientos fuera de fecha',
        valor: Number(filaProtocolos?.vencidas ?? 0),
        unidad: 'cantidad',
        formula: 'Tareas cuya ventana ya pasó y siguen abiertas, más las que el protocolo automático ya marcó «vencida».',
      },
    ];

    // La cartera solo viaja si el rol puede ver importes.
    if (cartera) {
      kpis.push({
        codigo: 'cartera_pendiente',
        etiqueta: 'Cartera por ejecutar',
        valor: Number(cartera.rows[0]?.pendiente_cop ?? 0),
        unidad: 'cop',
        formula:
          'Suma de precio × cantidad de los ítems no ejecutados en órdenes ya emitidas, ' +
          'con los precios que tenían al emitir la orden.',
      });
    }

    return {
      kpis,
      calculadoEn: new Date().toISOString(),
      incluyeValores: verValores,
    };
  }

  /**
   * Semáforo de salud de integraciones ( M6, «incluido
   * Chatwoot»; K-12).
   *
   * Sondas reales con tiempo máximo (`sondas-integraciones.ts`): la propia
   * API del CRM, base de datos, Chatwoot, WhatsApp en su
   * bandeja de Chatwoot, agente de IA,
   * pasarela del modelo y
   * Mercado Pago según su fila de «Conexiones». Mientras Mercado Pago no esté
   * conectado, se reporta como simulado, no «en verde»: un
   * semáforo que dice que todo va bien cuando no hay nada conectado es peor
   * que no tener semáforo.
   */
  async integraciones(contexto: Contexto): Promise<SemaforoIntegraciones> {
    exigirCuenta(contexto);
    return this.semaforo();
  }

  /**
   * El mismo semáforo sin sesión, con la misma caché. Lo usa el muestreo del
   * histórico de disponibilidad: corre ESTAS
   * sondas, no unas suyas. Con `fresca` no usa la caché (la muestra es de
   * su ventana), pero deja su comprobación en ella para quien mire Dirección
   * desde el mismo proceso (en producción el muestreo va en el worker).
   */
  semaforo(opciones: { fresca?: boolean } = {}): Promise<SemaforoIntegraciones> {
    const ahora = Date.now();
    if (!opciones.fresca && this.ultima && this.ultima.hasta > ahora) return this.ultima.promesa;
    const promesa = this.comprobar();
    this.ultima = { hasta: ahora + this.cacheMs, promesa };
    // Una comprobación que falla entera no se guarda: la siguiente vuelve a probar.
    promesa.catch(() => {
      if (this.ultima?.promesa === promesa) this.ultima = null;
    });
    return promesa;
  }

  private async comprobar(): Promise<SemaforoIntegraciones> {
    const items = await sondearTodo({
      entorno: this.entorno,
      configuracion: this.configuracion,
      consultarBase: () => this.db.query('SELECT 1'),
      fetch: this.fetchSonda,
      tiempoMs: this.tiempoSondaMs,
      ...(this.mercadoPago ? { mercadoPago: this.mercadoPago } : {}),
    });
    return { items, comprobadoEn: new Date().toISOString(), tiempoMaximoMs: this.tiempoSondaMs };
  }
}
