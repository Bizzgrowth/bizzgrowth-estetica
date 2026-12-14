import { Inject, Injectable, Optional } from '@nestjs/common';
import { MensajeriaSimulada } from '../../integraciones/mocks';
import { PROVEEDOR_MENSAJERIA, type ProveedorMensajeria } from '../../integraciones/puertos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
// bajas por WhatsApp y presupuesto de mensajería (prerrequisitos 6 y 4).
import { CONECTANDO_CHATWOOT } from '../crm/sincronizador-chatwoot';
import { type BajaVista, CasosBajasCampanas, SIN_LECTURA_DE_BAJAS, type VistaBajas } from './campanas-baja';
import { alertasDelMes, type EstadoPresupuestoCampanas, leerPresupuesto } from './campanas-presupuesto';
import { PROVEEDOR_SIMULADO } from './casos-campanas';
import {
  ENVIO_APAGADO,
  ESTADO_ENVIO_CAMPANAS,
  type EnvioVivo,
  type EstadoEnvioCampanas,
  estadoEnvioDesdeEntorno,
  estadoVigente,
  fueraDeVentana,
  inicioDelDiaBogota,
  OPCIONES_ENVIO_CAMPANAS,
  opcionesVigentes,
  type OpcionesEnvioCampanas,
  TOPE_DIARIO_POR_DEFECTO,
} from './envio-campanas';

/**
 * Lo que ve la pantalla del interruptor (`GET /api/envio-campanas/estado`).: del presupuesto, solo si hay límite
 * y por qué no (nada de tarifa, presupuesto en dinero ni moneda).
 */
export interface EstadoEnvioCampanasVista extends Omit<EstadoEnvioCampanas, 'presupuesto'> {
  presupuesto: { activo: boolean; motivo: string | null };
  /** `chatwoot` o `simulado`: con el simulador no sale nada aunque esté encendido. */
  proveedor: string;
  /** `null` dentro de la ventana; si no, por qué no se envía ahora. */
  fueraDeVentana: string | null;
  /**
   * no sale nada todavía porque la lectura de Chatwoot está arrancando (primera pasada tras un
   * despliegue). No es una falta de configuración: la pantalla lo dice en neutro y lo aprobado sale solo al terminar.
   */
  conectando: boolean;
}

/**
 * cómo va el límite de mensajes del mes y los escalones ya registrados (`GET /api/envio-campanas/presupuesto`).
 * sin dinero (tarifa, presupuesto, consumo, moneda) ni cifras que salen de él (porcentaje, mensajes del mes,
 * restantes); el freno sigue igual.
 */
export interface PresupuestoCampanasVista
  extends Pick<EstadoPresupuestoCampanas, 'activo' | 'motivo' | 'mes' | 'alerta' | 'agotado'> {
  alertasRegistradas: { umbral: number; en: string }[];
}

/** Cuántos envíos de una campaña hay en cada estado, y si alguien la detuvo (`GET /api/envio-campanas/campanas/:id`). */
export interface DetalleEnvioCampana {
  campanaId: string;
  estadoCampana: string;
  pendientes: number;
  /** Pendientes tomados por un envío en curso (o sin confirmar si el proceso murió). */
  enTransito: number;
  enviados: number;
  fallidos: number;
  excluidos: number;
  /** Envíos tomados hoy (hora del negocio), contra el tope diario. */
  hoy: number;
  topeDiario: number;
  restantesHoy: number;
  fallidosPorMotivo: { motivo: string; total: number }[];
  ultimoEnvioEn: string | null;
  detenida: { en: string; por: string | null; motivo: string | null } | null;
  /**
   * el envío en segundo plano («Enviar»): desde cuándo, quién lo puso en
   * marcha, cuándo terminó y por qué no sale nada ahora (`null` mientras envía).
   * `null` si nunca se puso en marcha.
   */
  automatico: { desde: string; por: string | null; terminadoEn: string | null; espera: string | null; revisadoEn: string | null } | null;
}

/**
 * Lo que rodea al envío real de campañas: qué dice el interruptor,
 * cómo va el envío de una campaña y el kill switch por campaña.
 * El envío en sí está en `CasosCampanas.enviar`.
 */
@Injectable()
export class CasosEnvioCampanas {
  private readonly estadoInyectado: EstadoEnvioCampanas | EnvioVivo | null;
  private readonly opcionesInyectadas: OpcionesEnvioCampanas | EnvioVivo | null;
  /** El estado de ahora (vivo: lo que decidió el negocio en este momento). Sin nada inyectado, el del entorno. */
  private get estadoInterruptor(): EstadoEnvioCampanas {
    return estadoVigente(this.estadoInyectado) ?? estadoEnvioDesdeEntorno();
  }
  private get opciones(): OpcionesEnvioCampanas | null {
    return opcionesVigentes(this.opcionesInyectadas);
  }
  private readonly bajas: CasosBajasCampanas | null;

  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    @Inject(PROVEEDOR_MENSAJERIA) private readonly mensajeria: ProveedorMensajeria,
    @Optional() @Inject(ESTADO_ENVIO_CAMPANAS) estado?: EstadoEnvioCampanas | EnvioVivo | null,
    @Optional() @Inject(OPCIONES_ENVIO_CAMPANAS) opciones?: OpcionesEnvioCampanas | EnvioVivo | null,
    // bajas por WhatsApp (si no se lee Chatwoot, no se ofrece «Enviar»).
    @Optional() @Inject(CasosBajasCampanas) bajas?: CasosBajasCampanas | null,
  ) {
    // Sin el estado registrado (no debería pasar), se lee del entorno: nunca se inventa «encendido».
    this.estadoInyectado = estado ?? null;
    this.opcionesInyectadas = opciones ?? null;
    this.bajas = bajas ?? null;
  }

  private ahora(): Date {
    return this.opciones?.reloj?.() ?? new Date();
  }

  private esSimulador(): boolean {
    return this.mensajeria instanceof MensajeriaSimulada || /simulad/i.test(this.mensajeria.nombre);
  }

  /** El interruptor tal como lo vio el CRM al arrancar, con el proveedor real o simulado. */
  estado(): EstadoEnvioCampanasVista {
    const base = this.estadoInterruptor;
    const simulado = this.esSimulador();
    // Encendido y configurado pero sin las opciones registradas: no envía, y se dice como apagado.
    const sinOpciones = base.estado === 'encendido' && !this.opciones;
    // encendido pero sin leer Chatwoot, no se ven las bajas: no se ofrece «Enviar».
    const sinBajas = base.estado === 'encendido' && this.bajas !== null && !this.bajas.lecturaActiva();
    // sin leer todavía porque la lectura arranca: neutro, no «falta configuración».
    const conectando = sinBajas && base.configurado && !simulado && !sinOpciones && this.bajas !== null && this.bajas.lecturaConectando();
    const motivo = sinOpciones
      ? ENVIO_APAGADO
      : base.estado === 'encendido' && simulado
        ? PROVEEDOR_SIMULADO
        : conectando
          ? CONECTANDO_CHATWOOT
          : sinBajas && base.configurado
            ? SIN_LECTURA_DE_BAJAS
            : base.motivo;
    const { presupuesto, ...resto } = base;
    return {
      ...resto,
      avisos: [...base.avisos],
      presupuesto: { activo: presupuesto.activo, motivo: presupuesto.motivo },
      configurado: base.configurado && !simulado && !sinOpciones && !sinBajas,
      motivo,
      proveedor: simulado ? 'simulado' : this.mensajeria.nombre,
      fueraDeVentana: fueraDeVentana(this.ahora()),
      conectando,
    };
  }

  /**
   * cómo va el presupuesto de mensajería del mes (prerrequisito 4).
   * Solo lee: las alertas se registran al enviar.
   */
  async presupuesto(contexto: Contexto): Promise<PresupuestoCampanasVista> {
    const cuentaId = exigirCuenta(contexto);
    const config = this.opciones?.presupuesto ?? this.estadoInterruptor.presupuesto;
    const e = await leerPresupuesto(this.db, cuentaId, config, this.ahora());
    return {
      activo: e.activo,
      motivo: e.motivo,
      mes: e.mes,
      alerta: e.alerta,
      agotado: e.agotado,
      alertasRegistradas: await alertasDelMes(this.db, cuentaId, e.mes),
    };
  }

  /** las bajas por WhatsApp de la cuenta y la lista que se usa (prerrequisito 6). */
  async bajasDeLaCuenta(contexto: Contexto): Promise<VistaBajas> {
    if (!this.bajas) throw new ErrorReglaNegocio('La baja por WhatsApp no está disponible en este proceso.');
    return this.bajas.listar(contexto);
  }

  /** levantar una baja (con motivo, auditado). */
  async levantarBaja(contexto: Contexto, id: string, cuerpo: unknown): Promise<BajaVista> {
    if (!this.bajas) throw new ErrorReglaNegocio('La baja por WhatsApp no está disponible en este proceso.');
    return this.bajas.levantar(contexto, id, cuerpo);
  }

  /** confirmar una baja tras revisar el mensaje. */
  async confirmarBaja(contexto: Contexto, id: string): Promise<BajaVista> {
    if (!this.bajas) throw new ErrorReglaNegocio('La baja por WhatsApp no está disponible en este proceso.');
    return this.bajas.confirmar(contexto, id);
  }

  /** el texto del mensaje que disparó la baja. */
  async mensajeDeBaja(contexto: Contexto, id: string): Promise<{ texto: string | null; disponible: boolean }> {
    if (!this.bajas) throw new ErrorReglaNegocio('La baja por WhatsApp no está disponible en este proceso.');
    return this.bajas.mensajeDe(contexto, id);
  }

  async detalle(contexto: Contexto, campanaId: string): Promise<DetalleEnvioCampana> {
    const cuentaId = exigirCuenta(contexto);
    const campana = await this.campana(cuentaId, campanaId);
    const inicioDia = inicioDelDiaBogota(this.ahora());
    const conteo = await this.db.query<{
      pendientes: number;
      en_transito: number;
      enviados: number;
      fallidos: number;
      excluidos: number;
      hoy: number;
      ultimo: Date | string | null;
    }>(
      `SELECT count(*) FILTER (WHERE estado = 'pendiente')::int AS pendientes,
              count(*) FILTER (WHERE estado = 'pendiente' AND reservado_en IS NOT NULL)::int AS en_transito,
              count(*) FILTER (WHERE estado = 'enviado')::int AS enviados,
              count(*) FILTER (WHERE estado = 'fallido')::int AS fallidos,
              count(*) FILTER (WHERE estado = 'excluido')::int AS excluidos,
              count(*) FILTER (WHERE reservado_en >= $3)::int AS hoy,
              max(enviado_en) AS ultimo
       FROM envios_campana WHERE campana_id = $1 AND cuenta_id = $2`,
      [campanaId, cuentaId, inicioDia],
    );
    const motivos = await this.db.query<{ motivo: string | null; total: number }>(
      `SELECT motivo_fallo AS motivo, count(*)::int AS total FROM envios_campana
       WHERE campana_id = $1 AND cuenta_id = $2 AND estado = 'fallido'
       GROUP BY motivo_fallo ORDER BY count(*) DESC, motivo_fallo LIMIT 20`,
      [campanaId, cuentaId],
    );
    const fila = conteo.rows[0];
    const tope = this.opciones?.topeDiario ?? this.estadoInterruptor.topeDiario ?? TOPE_DIARIO_POR_DEFECTO;
    const hoy = fila?.hoy ?? 0;
    return {
      campanaId,
      estadoCampana: campana.estado,
      pendientes: fila?.pendientes ?? 0,
      enTransito: fila?.en_transito ?? 0,
      enviados: fila?.enviados ?? 0,
      fallidos: fila?.fallidos ?? 0,
      excluidos: fila?.excluidos ?? 0,
      hoy,
      topeDiario: tope,
      restantesHoy: Math.max(0, tope - hoy),
      fallidosPorMotivo: motivos.rows.map(m => ({ motivo: m.motivo ?? 'Sin motivo registrado (anterior a la 036).', total: m.total })),
      ultimoEnvioEn: fila?.ultimo ? new Date(fila.ultimo).toISOString() : null,
      automatico: campana.envio_automatico_desde
        ? {
            desde: new Date(campana.envio_automatico_desde).toISOString(),
            por: campana.automatico_por_nombre,
            terminadoEn: campana.envio_automatico_terminado_en ? new Date(campana.envio_automatico_terminado_en).toISOString() : null,
            espera: campana.envio_automatico_espera,
            revisadoEn: campana.envio_automatico_revisado_en ? new Date(campana.envio_automatico_revisado_en).toISOString() : null,
          }
        : null,
      detenida: campana.envio_detenido_en
        ? {
            en: new Date(campana.envio_detenido_en).toISOString(),
            por: campana.detenida_por_nombre,
            motivo: campana.envio_motivo_detencion,
          }
        : null,
    };
  }

  /**
   * «Detener envío» (spec P5 l.75). Lo pendiente no sale: el envío
   * en curso termina el mensaje que tiene en la mano y no manda el siguiente
   * (`CasosCampanas.paradas`). Queda quién, cuándo y por qué.
   */
  async detener(contexto: Contexto, campanaId: string, cuerpo: unknown): Promise<DetalleEnvioCampana> {
    const cuentaId = exigirCuenta(contexto);
    const campana = await this.campana(cuentaId, campanaId);
    if (campana.estado !== 'aprobada') throw new ErrorReglaNegocio('Solo se detiene el envío de una campaña aprobada.');
    if (campana.envio_detenido_en) throw new ErrorReglaNegocio('El envío de esta campaña ya está detenido.');
    const motivo = leerMotivo(cuerpo);
    await this.db.query(
      `UPDATE campanas SET envio_detenido_en = now(), envio_detenido_por = $3, envio_motivo_detencion = $4
       WHERE id = $1 AND cuenta_id = $2 AND envio_detenido_en IS NULL`,
      [campanaId, cuentaId, contexto.actor.id, motivo],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'campana_envio_detenido_por_persona',
      recurso: 'campana',
      recursoId: campanaId,
      solicitudId: contexto.solicitudId,
      despues: { motivo },
    });
    return this.detalle(contexto, campanaId);
  }

  /**
   * «Reanudar»: lo pendiente vuelve a poder salir. Con el envío en segundo plano
   * en marcha sigue solo en la próxima vuelta; si no, con otro «Enviar».
   */
  async reanudar(contexto: Contexto, campanaId: string): Promise<DetalleEnvioCampana> {
    const cuentaId = exigirCuenta(contexto);
    const campana = await this.campana(cuentaId, campanaId);
    if (!campana.envio_detenido_en) throw new ErrorReglaNegocio('El envío de esta campaña no está detenido.');
    await this.db.query(
      `UPDATE campanas SET envio_detenido_en = NULL, envio_detenido_por = NULL, envio_motivo_detencion = NULL
       WHERE id = $1 AND cuenta_id = $2`,
      [campanaId, cuentaId],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'campana_envio_reanudado',
      recurso: 'campana',
      recursoId: campanaId,
      solicitudId: contexto.solicitudId,
      antes: { detenidaEn: new Date(campana.envio_detenido_en).toISOString(), motivo: campana.envio_motivo_detencion },
    });
    return this.detalle(contexto, campanaId);
  }

  private async campana(
    cuentaId: string,
    campanaId: string,
  ): Promise<FilaCampanaEnvio> {
    if (!ES_UUID.test(campanaId)) throw new ErrorNoEncontrado('No encontramos esa campaña.');
    const filas = await this.db.query<FilaCampanaEnvio>(
      `SELECT c.estado, c.envio_detenido_en, c.envio_motivo_detencion, u.nombre_completo AS detenida_por_nombre,
              c.envio_automatico_desde, c.envio_automatico_terminado_en, c.envio_automatico_espera, c.envio_automatico_revisado_en,
              a.nombre_completo AS automatico_por_nombre
       FROM campanas c LEFT JOIN usuarios u ON u.id = c.envio_detenido_por
       LEFT JOIN usuarios a ON a.id = c.envio_automatico_por
       WHERE c.id = $1 AND c.cuenta_id = $2`,
      [campanaId, cuentaId],
    );
    const fila = filas.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa campaña.');
    return fila;
  }
}

interface FilaCampanaEnvio {
  estado: string;
  envio_detenido_en: Date | string | null;
  envio_motivo_detencion: string | null;
  detenida_por_nombre: string | null;
  envio_automatico_desde: Date | string | null;
  envio_automatico_terminado_en: Date | string | null;
  envio_automatico_espera: string | null;
  envio_automatico_revisado_en: Date | string | null;
  automatico_por_nombre: string | null;
}

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Motivo opcional de la detención: en una emergencia no se pide escribir. Hasta 300. */
function leerMotivo(cuerpo: unknown): string | null {
  if (cuerpo === undefined || cuerpo === null) return null;
  if (typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
    throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' }]);
  }
  const valor = (cuerpo as Record<string, unknown>).motivo;
  if (valor === undefined || valor === null || valor === '') return null;
  if (typeof valor !== 'string' || valor.trim().length > 300) {
    throw new ErrorValidacion('Revisa el motivo.', [{ campo: 'motivo', mensaje: 'Hasta 300 caracteres.' }]);
  }
  return valor.trim() || null;
}
