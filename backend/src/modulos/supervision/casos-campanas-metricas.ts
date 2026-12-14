import { Inject, Injectable, Optional } from '@nestjs/common';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorReglaNegocio } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
import {
  atribuir,
  AVISO_ART_55,
  type DatosCampana,
  type DetalleMetricasCampana,
  type EnvioMedido,
  type EventoAtribuido,
  type EventoPersona,
  metricasDe,
  OPCIONES_METRICAS_CAMPANAS,
  type OpcionesMetricasCampanas,
  opcionesMetricasDesdeEntorno,
  reglaAtribucion,
  type ReporteMetricasCampanas,
  ventanaMs,
} from './campanas-metricas';
import type { EstadoEntrega } from './campanas-entregas';

/** Campañas que pueden tener envíos: las demás aún no han salido (borrador, en revisión, rechazada). */
const ESTADOS_CON_ENVIOS = ['aprobada', 'enviada', 'cancelada'];
/** Tope del reporte: las 200 campañas más recientes. */
const MAXIMO_CAMPANAS = 200;
/** Tope de eventos en el detalle de una campaña. */
const MAXIMO_EVENTOS = 200;

interface FilaCampana {
  id: string;
  nombre: string;
  estado: string;
  segmento: string;
  segmento_nombre: string | null;
  tomados: number;
  es_demo: boolean;
}

interface Medicion {
  envios: EnvioMedido[];
  atribuidos: EventoAtribuido[];
}

/**
 * Medición por campaña. **Solo lee**: campañas,
 * envíos, citas, avisos de reagendamiento (045), pagos validados y, si el
 * registro está encendido, las respuestas (049). Las reglas y las fórmulas
 * están en `campanas-metricas.ts`.
 *
 * El último contacto se decide con **todos** los envíos de la cuenta, no solo
 * los de la campaña que se mira: si otra campaña escribió después a la misma
 * persona, el evento es de aquella.
 */
@Injectable()
export class CasosMetricasCampanas {
  private readonly opciones: OpcionesMetricasCampanas;

  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Optional() @Inject(OPCIONES_METRICAS_CAMPANAS) opciones?: OpcionesMetricasCampanas | null,
  ) {
    this.opciones = opciones ?? opcionesMetricasDesdeEntorno();
    // sin tarifa ni costo: las métricas no dicen lo que cuestan los mensajes.
  }

  private ahora(): Date {
    return this.opciones.reloj?.() ?? new Date();
  }

  /** El reporte por campaña (escenario «reporte por campaña»). */
  async reporte(contexto: Contexto): Promise<ReporteMetricasCampanas> {
    const cuentaId = exigirCuenta(contexto);
    const campanas = await this.db.query<FilaCampana>(
      `${SELECT_CAMPANAS}
       WHERE c.cuenta_id = $1 AND NOT c.es_demo
         AND (c.estado = ANY($2::text[]) OR EXISTS (SELECT 1 FROM envios_campana e WHERE e.campana_id = c.id AND e.estado = 'enviado'))
       ORDER BY c.creada_en DESC, c.id
       LIMIT ${MAXIMO_CAMPANAS}`,
      [cuentaId, ESTADOS_CON_ENVIOS],
    );
    const medicion = await this.medir(cuentaId);
    const ahora = this.ahora();
    return {
      ...this.cabecera(),
      generadoEn: ahora.toISOString(),
      items: campanas.rows.map(fila => metricasDe(this.datos(fila, medicion), medicion.atribuidos, this.opciones, ahora)),
    };
  }

  /** Una campaña, con los eventos que se le atribuyen (trazabilidad de origen). */
  async detalle(contexto: Contexto, campanaId: string): Promise<DetalleMetricasCampana> {
    const cuentaId = exigirCuenta(contexto);
    if (!ES_UUID.test(campanaId)) throw new ErrorNoEncontrado('No encontramos esa campaña.');
    const campanas = await this.db.query<FilaCampana>(`${SELECT_CAMPANAS} WHERE c.cuenta_id = $1 AND c.id = $2`, [cuentaId, campanaId]);
    const fila = campanas.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa campaña.');
    const medicion = await this.medir(cuentaId);
    const cabecera = this.cabecera();
    const metricas = metricasDe(this.datos(fila, medicion), medicion.atribuidos, this.opciones, this.ahora());
    const eventos = medicion.atribuidos
      .filter(e => e.campanaId === campanaId && (e.tipo !== 'respuesta' || this.opciones.respuestas))
      .slice(0, MAXIMO_EVENTOS)
      .map(e => ({
        tipo: e.tipo,
        en: new Date(e.en).toISOString(),
        envioId: e.envioId,
        citaId: e.citaId ?? null,
        citaTipo: e.citaTipo ?? null,
        pagoId: e.pagoId ?? null,
        montoCop: e.tipo === 'pago' ? (e.montoCop ?? null) : null,
      }));
    return { ...metricas, aviso: cabecera.aviso, regla: cabecera.regla, eventos };
  }

  private cabecera(): Omit<ReporteMetricasCampanas, 'generadoEn' | 'items'> {
    return {
      aviso: AVISO_ART_55,
      regla: reglaAtribucion(this.opciones.ventanaDias, this.opciones.ventanaPropuesta),
      ventanaDias: this.opciones.ventanaDias,
      ventanaPropuesta: this.opciones.ventanaPropuesta,
      respuestasRegistradas: this.opciones.respuestas,
      avisos: [...this.opciones.avisos],
    };
  }

  private datos(fila: FilaCampana, medicion: Medicion): DatosCampana {
    return {
      id: fila.id,
      nombre: fila.nombre,
      estado: fila.estado,
      publico: fila.segmento_nombre ? `Segmento guardado: ${fila.segmento_nombre}` : `Segmento del ciclo del cliente: ${fila.segmento}`,
      envios: medicion.envios.filter(e => e.campanaId === fila.id),
      tomados: fila.tomados,
    };
  }

  /** Todos los envíos enviados de la cuenta y los eventos de sus destinatarios, atribuidos. */
  private async medir(cuentaId: string): Promise<Medicion> {
    const filas = await this.db.query<{
      id: string;
      campana_id: string;
      enviado_en: Date | string;
      cliente_id: string | null;
      lead_id: string | null;
      entrega_estado: EstadoEntrega | null;
      entrega_codigo: string | null;
    }>(
      // La persona: el cliente del envío, el del lead convertido o el cliente con el mismo teléfono que el lead.
      `SELECT e.id, e.campana_id, e.enviado_en, e.lead_id, e.entrega_estado, e.entrega_codigo,
              coalesce(e.cliente_id, l.cliente_id, pt.id) AS cliente_id
       FROM envios_campana e
       LEFT JOIN leads l ON l.id = e.lead_id
       LEFT JOIN clientes pt ON e.cliente_id IS NULL AND l.cliente_id IS NULL
                             AND pt.cuenta_id = e.cuenta_id AND pt.telefono_hash = l.telefono_hash
       WHERE e.cuenta_id = $1 AND e.estado = 'enviado' AND e.enviado_en IS NOT NULL AND NOT e.es_demo`,
      [cuentaId],
    );
    const envios: EnvioMedido[] = filas.rows.map(f => ({
      id: f.id,
      campanaId: f.campana_id,
      persona: f.cliente_id ? `p:${f.cliente_id}` : f.lead_id ? `l:${f.lead_id}` : null,
      enviadoEn: new Date(f.enviado_en).getTime(),
      entrega: f.entrega_estado,
      codigo: f.entrega_codigo,
    }));
    // un mensaje que Meta no entregó no lo vio nadie: no es «último contacto» de nadie.
    const recibidos = envios.filter(e => e.entrega !== 'no_entregado');
    if (recibidos.length === 0) return { envios, atribuidos: [] };

    const ventana = ventanaMs(this.opciones.ventanaDias);
    // Con `reduce` y no `Math.min(...)`: miles de envíos no deben agotar la pila.
    const desde = new Date(recibidos.reduce((menor, e) => Math.min(menor, e.enviadoEn), Number.POSITIVE_INFINITY));
    const hasta = new Date(recibidos.reduce((mayor, e) => Math.max(mayor, e.enviadoEn), Number.NEGATIVE_INFINITY) + ventana);
    const clientes = [...new Set(filas.rows.map(f => f.cliente_id).filter((id): id is string => Boolean(id)))];
    const eventos: EventoPersona[] = [];

    if (this.opciones.respuestas) {
      const personaDe = new Map(recibidos.map(e => [e.id, e.persona]));
      const respuestas = await this.db.query<{ envio_id: string; respondida_en: Date | string; conversacion_externa: string; mensaje_externo: string }>(
        `SELECT envio_id, respondida_en, conversacion_externa, mensaje_externo
         FROM respuestas_envio_campana WHERE cuenta_id = $1 AND respondida_en > $2 AND respondida_en <= $3`,
        [cuentaId, desde, hasta],
      );
      for (const r of respuestas.rows) {
        const persona = personaDe.get(r.envio_id);
        if (!persona) continue;
        eventos.push({ tipo: 'respuesta', persona, en: new Date(r.respondida_en).getTime(), ref: `${r.conversacion_externa}:${r.mensaje_externo}` });
      }
    }

    if (clientes.length > 0) {
      const citas = await this.db.query<{ id: string; cliente_id: string; creado_en: Date | string; tipo: string }>(
        `SELECT id, cliente_id, creado_en, tipo FROM citas
         WHERE cuenta_id = $1 AND NOT es_demo AND cliente_id = ANY($2::uuid[]) AND creado_en > $3 AND creado_en <= $4`,
        [cuentaId, clientes, desde, hasta],
      );
      for (const c of citas.rows) {
        eventos.push({ tipo: 'cita_nueva', persona: `p:${c.cliente_id}`, en: new Date(c.creado_en).getTime(), ref: c.id, citaId: c.id, citaTipo: c.tipo });
      }
      const reagendadas = await this.db.query<{ id: string; cita_id: string; cliente_id: string; creado_en: Date | string; tipo: string }>(
        `SELECT a.id, a.cita_id, c.cliente_id, a.creado_en, c.tipo
         FROM avisos_agenda a JOIN citas c ON c.id = a.cita_id
         WHERE a.cuenta_id = $1 AND a.evento = 'cita_reagendada' AND NOT c.es_demo
           AND c.cliente_id = ANY($2::uuid[]) AND a.creado_en > $3 AND a.creado_en <= $4`,
        [cuentaId, clientes, desde, hasta],
      );
      for (const a of reagendadas.rows) {
        eventos.push({ tipo: 'cita_reagendada', persona: `p:${a.cliente_id}`, en: new Date(a.creado_en).getTime(), ref: a.id, citaId: a.cita_id, citaTipo: a.tipo });
      }
      // Solo pagos que validó una persona (005: `pago_validado_exige_persona`), nunca de demostración.
      const pagos = await this.db.query<{ id: string; cliente_id: string; creado_en: Date | string; monto_cop: number; cita_id: string | null; cita_tipo: string | null }>(
        `SELECT p.id, p.cliente_id, p.creado_en, p.monto_cop, p.cita_id, c.tipo AS cita_tipo
         FROM pagos p LEFT JOIN citas c ON c.id = p.cita_id
         WHERE p.cuenta_id = $1 AND p.estado = 'validado_humano' AND NOT p.es_demo
           AND p.cliente_id = ANY($2::uuid[]) AND p.creado_en > $3 AND p.creado_en <= $4`,
        [cuentaId, clientes, desde, hasta],
      );
      for (const p of pagos.rows) {
        eventos.push({
          tipo: 'pago',
          persona: `p:${p.cliente_id}`,
          en: new Date(p.creado_en).getTime(),
          ref: p.id,
          pagoId: p.id,
          montoCop: Number(p.monto_cop),
          citaId: p.cita_id,
          citaTipo: p.cita_tipo,
        });
      }
    }
    return { envios, atribuidos: atribuir(recibidos, eventos, ventana) };
  }
}

const SELECT_CAMPANAS = `SELECT c.id, c.nombre, c.estado, c.segmento, s.nombre AS segmento_nombre, c.es_demo,
       (SELECT count(*)::int FROM envios_campana e
        WHERE e.campana_id = c.id AND (e.reservado_en IS NOT NULL OR e.estado = 'enviado')) AS tomados
FROM campanas c LEFT JOIN segmentos_campana s ON s.id = c.segmento_guardado_id`;

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
