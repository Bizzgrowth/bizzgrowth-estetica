import { inicioDiaEnZona } from '../../nucleo/zona';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import {
  AJUSTE_CUENTA_DEL_AGENTE,
  ValidadorAjusteCuenta,
  leerMotivoApagarMeta,
  type AjusteCuentaVista,
  type InterruptorMetaCapiVista,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorAplicacion, ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { Cifrador } from '../../nucleo/cifrador';
import { sobreEventos } from './sobre-auditoria';
import { exigirCuenta } from '../exigir';
import { ACCIONES_AUDITORIA_CONSUMO, RECURSOS_AUDITORIA_CONSUMO, sinCamposDeConsumo } from '../../nucleo/sin-consumo';
import { PATRON_ACCION_CONSULTA, type TipoActorAuditoria } from '../../comun/contratos';
import { leerEstadoEnvioMeta } from '../meta-capi/estado-envio-meta';
import { modoConPanel } from '../meta-capi/reglas-meta-capi';
import { AvisosMarketing } from '../conectores-servicios/avisos-marketing';

/**
 * Rango de fechas mal pedido en `GET /auditoria` (400). Es la petición la que
 * está mal escrita, no un dato que haya que corregir en un formulario: por eso
 * no es el 422 de `ErrorValidacion`. Lleva el mismo cuerpo de error que el
 * resto (`codigo`, `mensaje`, `detalles`) para que el panel lo muestre tal cual.
 */
export class ErrorRangoAuditoria extends ErrorAplicacion {
  readonly codigo = 'validacion' as const;
  readonly estadoHttp = 400;
}

/** Filtro opcional de fechas de la auditoría: días del negocio, AAAA-MM-DD. */
export interface RangoAuditoria {
  desde?: unknown;
  hasta?: unknown;
  /** `cambios` (sin las consultas), `consultas` o, vacío, todo. */
  tipo?: unknown;
}

/** zona del negocio no tiene horario de verano: el día empieza siempre a las 05:00 UTC. */
const UN_DIA_MS = 24 * 60 * 60 * 1000;

/**
 * Por qué el panel no puede encender el envío a Meta: el tope del servidor (`CRM_META_CAPI`) está apagado.:
 * en palabras neutras de la pantalla (la capa «General»); el cómo, en `ops/compose/prod/README.md`.
 */
export const MENSAJE_TOPE_APAGADO = 'Falta activar: General. Requiere autorización escrita del negocio.';

@Injectable()
export class CasosAjustes {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    // para saber si Instagram o Facebook ya tienen su bandeja en Chatwoot. Opcional: las pruebas no lo dan.
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?: Pick<SincronizadorChatwoot, 'bandejasRedes'> | null,
    // Apagar el envío a Meta deja en cola el correo a marketing con el motivo. Opcional: sin él, no hay correo.
    @Optional() @Inject(AvisosMarketing) private readonly avisosMarketing?: Pick<AvisosMarketing, 'apagadoMeta'> | null,
    // Para nombrar en Auditoría al cliente o al lead de cada evento (sus nombres van cifrados). Opcional: sin él,
    // esos eventos dicen solo el tipo («Cliente»).
    @Optional() @Inject(Cifrador) private readonly cifrador?: Pick<Cifrador, 'descifrar'> | null,
  ) {}

  async leerCuenta(contexto: Contexto): Promise<AjusteCuentaVista> {
    const cuentaId = exigirCuenta(contexto);
    return this.cuenta(cuentaId);
  }

  /**
   * Solo los datos de la operación (`umbralRecurrenteMeses`, `capacidadDia`).
   *
   * Tono, precio de la asesoría, texto de identificación y pausa del agente
   * ya no se escriben aquí: cada uno tiene un solo
   * escritor en el módulo IA o en el corte (`AJUSTE_CUENTA_DEL_AGENTE`). Si
   * llegan, el validador responde 422 diciendo dónde se editan.
   */
  async guardarCuenta(contexto: Contexto, cuerpo: unknown): Promise<AjusteCuentaVista> {
    const cuentaId = exigirCuenta(contexto);
    const validado = new ValidadorAjusteCuenta().validar(cuerpo);
    if (!validado.valor) throw new ErrorValidacion('Revisa los ajustes.', validado.detalles);
    const antes = await this.cuenta(cuentaId);
    const valor = validado.valor;
    await this.db.query(
      `UPDATE ajustes_cuenta SET umbral_recurrente_meses=$2, capacidad_dia=$3, actualizado_por=$4 WHERE cuenta_id=$1`,
      [cuentaId, valor.umbralRecurrenteMeses, valor.capacidadDia, contexto.actor.id],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'ajuste_cuenta',
      recurso: 'ajuste_cuenta',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: { umbralRecurrenteMeses: antes.umbralRecurrenteMeses, capacidadDia: antes.capacidadDia },
      despues: { umbralRecurrenteMeses: valor.umbralRecurrenteMeses, capacidadDia: valor.capacidadDia },
    });
    return this.cuenta(cuentaId);
  }

  /**
   * El interruptor del envío a Meta en el panel, con el tope de
   * `CRM_META_CAPI` y quién lo cambió por última vez. Lo ve quien ve
   * «Dirección» (`panel:ejecutivo`); lo cambian Dirección y Administración.
   */
  async leerMetaCapi(contexto: Contexto, entorno: NodeJS.ProcessEnv = process.env): Promise<InterruptorMetaCapiVista> {
    return this.metaCapi(exigirCuenta(contexto), entorno);
  }

  /**
   * Enciende o apaga el envío a Meta de la cuenta (`{ "encendido": true|false, "motivo"? }`).
   * Vale al instante: el ejecutor y el receptor lo leen en cada envío. Con
   * `CRM_META_CAPI=apagado` en el servidor no se puede encender (422) y se dice
   * por qué; apagarlo, siempre, con un motivo (`leerMotivoApagarMeta`) que se le
   * envía por correo a marketing (`AvisosMarketing`). Cada cambio queda en la
   * auditoría (`meta_capi_panel`) con quién, cuándo y, al apagar, el motivo y el
   * id del correo; repetir el mismo valor no escribe ni avisa.
   */
  async guardarMetaCapi(contexto: Contexto, cuerpo: unknown, entorno: NodeJS.ProcessEnv = process.env): Promise<InterruptorMetaCapiVista> {
    const cuentaId = exigirCuenta(contexto);
    const valor = cuerpo && typeof cuerpo === 'object' ? (cuerpo as Record<string, unknown>)['encendido'] : undefined;
    if (typeof valor !== 'boolean') {
      throw new ErrorValidacion('Revisa el interruptor.', [{ campo: 'encendido', mensaje: 'Debe ser verdadero o falso.' }]);
    }
    const motivo = valor ? null : leerMotivoApagarMeta((cuerpo as Record<string, unknown>)['motivo']);
    if (motivo && !motivo.ok) throw new ErrorValidacion('Falta el motivo.', [{ campo: 'motivo', mensaje: motivo.mensaje }]);
    const antes = await this.metaCapi(cuentaId, entorno);
    if (valor && !antes.puedeEncender) {
      throw new ErrorValidacion('El servidor tiene el envío a Meta apagado.', [
        { campo: 'encendido', mensaje: MENSAJE_TOPE_APAGADO },
      ]);
    }
    if (antes.encendidoEnPanel === valor) return antes;
    await this.db.query(
      `UPDATE ajustes_cuenta SET meta_capi_activo = $2, meta_capi_cambiado_en = now(), meta_capi_cambiado_por = $3 WHERE cuenta_id = $1`,
      [cuentaId, valor, contexto.actor.id],
    );
    const aviso = motivo?.ok && this.avisosMarketing ? await this.avisosMarketing.apagadoMeta(contexto, cuentaId, { alcance: 'cuenta' }, motivo.motivo) : null;
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'meta_capi_panel',
      recurso: 'ajuste_cuenta',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      antes: { encendido: antes.encendidoEnPanel, tope: antes.tope },
      despues: { encendido: valor, tope: antes.tope, ...(motivo?.ok ? { motivo: motivo.motivo, avisoMarketing: aviso } : {}) },
    });
    return this.metaCapi(cuentaId, entorno);
  }

  /**
   * Los 200 eventos más recientes, opcionalmente dentro de un rango de días.
   *
   * `desde` y `hasta` son días del negocio (AAAA-MM-DD) y los dos incluyen el
   * día entero: `desde` empieza a las 00:00 del negocio y `hasta` llega hasta
   * las 23:59:59.999 (en la consulta, «antes de las 00:00 del día siguiente»).
   * El tope de 200 se aplica sobre el rango, no antes.
   */
  async auditoria(contexto: Contexto, cuentaFiltro: string | null, rango: RangoAuditoria = {}): Promise<{ items: Array<Record<string, unknown>> }> {
    const cuentaId = contexto.actor.rol === 'user' ? exigirCuenta(contexto) : cuentaFiltro;
    const desde = this.leerDiaAuditoria(rango.desde, 'desde');
    const hasta = this.leerDiaAuditoria(rango.hasta, 'hasta');
    if (desde && hasta && desde > hasta) {
      throw new ErrorRangoAuditoria('Revisa el rango de fechas.', [
        { campo: 'desde', mensaje: 'La fecha «desde» no puede ser posterior a «hasta».' },
      ]);
    }
    const tipo = rango.tipo === 'cambios' || rango.tipo === 'consultas' ? rango.tipo : null;
    const inicio = desde ? inicioDiaEnZona(desde).toISOString() : null;
    const finExclusivo = hasta ? new Date(inicioDiaEnZona(hasta).getTime() + UN_DIA_MS).toISOString() : null;
    const consulta = await this.db.query<{
      id: string; cuenta_id: string | null; actor_id: string | null; accion: string; recurso: string; recurso_id: string | null; antes: Record<string, unknown> | null; despues: Record<string, unknown> | null; ocurrido_en: Date;
      actor_nombre: string | null; actor_correo: string | null; chatwoot_nombre: string | null;
    }>(
      `SELECT a.id, a.cuenta_id, a.actor_id, a.accion, a.recurso, a.recurso_id, a.antes, a.despues, a.ocurrido_en,
              u.nombre_completo AS actor_nombre, u.email AS actor_correo, x.chatwoot_nombre
         FROM auditoria a
         LEFT JOIN usuarios u ON u.id = a.actor_id
         LEFT JOIN auditoria_contexto x ON x.auditoria_id = a.id
       WHERE ($1::uuid IS NULL OR a.cuenta_id = $1)
         AND ($2::timestamptz IS NULL OR a.ocurrido_en >= $2::timestamptz)
         AND ($3::timestamptz IS NULL OR a.ocurrido_en < $3::timestamptz)
         AND a.recurso <> ALL($4::text[]) AND a.accion <> ALL($5::text[])
         AND ($6::text IS NULL OR ($6 = 'consultas') = (a.accion ~ $7))
       ORDER BY a.ocurrido_en DESC LIMIT 200`,
      // los eventos del contador de voz no salen, y de los demás se quitan los campos de consumo (tokens,
      // minutos facturados, cuota…). Siguen en la tabla `auditoria`: solo no llegan al panel ni a su CSV.
      // «Cambios» / «Consultas»: el tope de 200 se aplica después del filtro, así las lecturas no tapan los cambios.
      [cuentaId, inicio, finExclusivo, RECURSOS_AUDITORIA_CONSUMO, ACCIONES_AUDITORIA_CONSUMO, tipo, PATRON_ACCION_CONSULTA],
    );
    // «Sobre qué» en palabras (el nombre del cliente, del documento…), solo de lo que quien mira puede ver.
    const sobre = await sobreEventos(this.db, this.cifrador ?? null, contexto, consulta.rows);
    return {
      items: consulta.rows.map((fila) => ({
        id: fila.id,
        cuentaId: fila.cuenta_id,
        actorId: fila.actor_id,
        ...quienDeEvento(fila),
        sobre: sobre.get(fila.id) ?? null,
        accion: fila.accion,
        recurso: fila.recurso,
        recursoId: fila.recurso_id,
        antes: sinCamposDeConsumo(fila.antes, fila.accion),
        despues: sinCamposDeConsumo(fila.despues, fila.accion),
        ocurridoEn: fila.ocurrido_en.toISOString(),
      })),
    };
  }

  /**
   * «Descargar CSV» de Auditoría: deja en la auditoría quién descargó, cuántas filas y con qué filtros (el rango y el
   * recurso; de la búsqueda, solo si había una, nunca su texto). El panel arma el archivo solo si esto respondió bien.
   */
  async registrarDescargaAuditoria(contexto: Contexto, cuerpo: unknown): Promise<{ registrada: true }> {
    const c = typeof cuerpo === 'object' && cuerpo !== null && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : {};
    const filas = c['filas'];
    if (!(Number.isInteger(filas) && (filas as number) >= 0 && (filas as number) <= 200)) {
      throw new ErrorValidacion('Revisa la descarga.', [{ campo: 'filas', mensaje: 'Un número entero entre 0 y 200.' }]);
    }
    const desde = this.leerDiaAuditoria(c['desde'], 'desde');
    const hasta = this.leerDiaAuditoria(c['hasta'], 'hasta');
    const recurso = typeof c['recurso'] === 'string' && /^[a-z_]{1,80}$/.test(c['recurso']) ? c['recurso'] : null;
    await this.auditor.registrar({
      cuentaId: contexto.cuentaId ?? null,
      actorId: contexto.actor.id,
      accion: 'auditoria_descargada',
      recurso: 'auditoria',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: { filas, desde, hasta, recurso, conBusqueda: c['conBusqueda'] === true },
    });
    return { registrada: true };
  }

  /** AAAA-MM-DD que exista de verdad, o nulo si no se pidió. */
  private leerDiaAuditoria(valor: unknown, campo: 'desde' | 'hasta'): string | null {
    if (valor === undefined || valor === null || valor === '') return null;
    if (
      typeof valor !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(valor) ||
      Number.isNaN(Date.parse(valor)) ||
      new Date(`${valor}T12:00:00Z`).toISOString().slice(0, 10) !== valor
    ) {
      throw new ErrorRangoAuditoria('Revisa el rango de fechas.', [
        { campo, mensaje: `La fecha «${campo}» debe ser un día real con el formato AAAA-MM-DD.` },
      ]);
    }
    return valor;
  }

  /** de la misma fuente que «Conexiones» (`leerEstadoEnvioMeta`): el tope, la cuenta y cuántas líneas lo tienen activo. */
  private async metaCapi(cuentaId: string, entorno: NodeJS.ProcessEnv): Promise<InterruptorMetaCapiVista> {
    const existe = await this.db.query(`SELECT 1 FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId]);
    if (!existe.rows[0]) throw new ErrorNoEncontrado('No encontramos los ajustes de este negocio.');
    const estado = await leerEstadoEnvioMeta(this.db, cuentaId, entorno);
    return {
      encendidoEnPanel: estado.cuenta.activo,
      tope: estado.tope,
      efectivo: modoConPanel(estado.tope, estado.cuenta.activo),
      puedeEncender: estado.tope !== 'apagado',
      cambiadoEn: estado.cuenta.cambiadoEn,
      cambiadoPor: estado.cuenta.cambiadoPor,
      lineasActivas: [...estado.lineas.values()].filter(l => l.activo).length,
      avisosMarketing: estado.avisosMarketing,
    };
  }

  private async cuenta(cuentaId: string): Promise<AjusteCuentaVista> {
    const consulta = await this.db.query<{
      tono: AjusteCuentaVista['tono']; costo_asesoria_cop: number; texto_identificacion: string; bot_pausado: boolean; umbral_recurrente_meses: number; capacidad_dia: number;
    }>(`SELECT tono, costo_asesoria_cop, texto_identificacion, bot_pausado, umbral_recurrente_meses, capacidad_dia FROM ajustes_cuenta WHERE cuenta_id = $1`, [cuentaId]);
    const fila = consulta.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos los ajustes de este negocio.');
    return {
      tono: fila.tono,
      costoAsesoriaCop: fila.costo_asesoria_cop,
      textoIdentificacion: fila.texto_identificacion,
      botPausado: fila.bot_pausado,
      umbralRecurrenteMeses: fila.umbral_recurrente_meses,
      capacidadDia: fila.capacidad_dia,
      canalWhatsapp: 'no_conectado',
      // «conectado» en cuanto Chatwoot tiene una bandeja de Instagram o de Facebook (la lista de la última pasada).
      canalInstagram: (this.sincronizador?.bandejasRedes().size ?? 0) > 0 ? 'conectado' : 'no_conectado',
    };
  }
}

/**
 * Lo que la IA anota sin usuario: las acciones de la agenda de la IA y de los datos que llena el agente. Las de los
 * botones de Chatwoot («IA de una línea», «IA de un chat», «la IA sigue») las hace una persona desde Chatwoot.
 */
const ACCION_DE_LA_IA = /(^|_)ia(_|$)/;
const ACCIONES_DE_PERSONA_EN_CHATWOOT = /^ia_(linea|chat|continua)_/;
const ACCIONES_DEL_AGENTE: ReadonlySet<string> = new Set(['consentimiento_datos_aceptado', 'consentimiento_datos_rechazado']);

/**
 * Quién hizo una acción registrada, en palabras del panel:
 * - con usuario del CRM: esa persona (su nombre; `null` si el usuario ya no existe);
 * - sin usuario y desde Chatwoot: la persona de Chatwoot (su nombre allí);
 * - sin usuario, marcada por el agente (`origen: 'agente'`) o propia de la IA: la IA;
 * - lo demás (tareas automáticas, recordatorios, liberaciones por tiempo): el sistema.
 */
export function quienDeEvento(fila: {
  actor_id: string | null;
  actor_nombre: string | null;
  actor_correo?: string | null;
  chatwoot_nombre?: string | null;
  accion: string;
  despues: Record<string, unknown> | null;
}): { actorTipo: TipoActorAuditoria; actorNombre: string | null; actorCorreo: string | null; actorOrigen: 'crm' | 'chatwoot' | null } {
  if (fila.actor_id) return { actorTipo: 'persona', actorNombre: fila.actor_nombre, actorCorreo: fila.actor_correo ?? null, actorOrigen: 'crm' };
  if (fila.chatwoot_nombre) return { actorTipo: 'persona', actorNombre: fila.chatwoot_nombre, actorCorreo: null, actorOrigen: 'chatwoot' };
  const delAgente = fila.despues?.['origen'] === 'agente';
  const deLaIa = ACCION_DE_LA_IA.test(fila.accion) && !ACCIONES_DE_PERSONA_EN_CHATWOOT.test(fila.accion);
  if (delAgente || deLaIa || ACCIONES_DEL_AGENTE.has(fila.accion)) return { actorTipo: 'ia', actorNombre: null, actorCorreo: null, actorOrigen: null };
  return { actorTipo: 'sistema', actorNombre: null, actorCorreo: null, actorOrigen: null };
}
