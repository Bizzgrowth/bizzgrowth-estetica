import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import {
  ESTADOS_SOLICITUD_DATOS,
  LIMITES_IA,
  TIPOS_SOLICITUD_DATOS,
  TRANSICIONES_SOLICITUD_DATOS,
  type EstadoSolicitudDatos,
  type RespuestaSolicitudDatosAgente,
  type SolicitudDatosVista,
  type TipoSolicitudDatos,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
import { leerPersona, type PersonaFicha } from './casos-ficha-ia';
import { leerDocumento, type Consultable } from './repositorio-ia';
import { venceEnDiasHabiles } from './tiempo-ia';

interface FilaSolicitud {
  id: string;
  tipo: TipoSolicitudDatos;
  estado: EstadoSolicitudDatos;
  persona_tipo: 'lead' | 'cliente' | null;
  persona_id: string | null;
  chatwoot_conversacion_id: string | null;
  canal: string;
  origen: 'agente' | 'panel';
  resumen: string;
  recibida_en: Date;
  vence_en: Date | null;
  respondida_en: Date | null;
  responsable: string | null;
  nota_cierre: string | null;
}

const POR_PAGINA = 50;

/**
 * MODULO-IA : la bandeja de solicitudes sobre datos personales (protección de datos). El agente registra lo
 * que pidió el cliente (revocar la autorización, no recibir publicidad, no ser contactada, suprimir sus datos) y la
 * persona responsable lo tramita y lo cierra con su nota.
 *
 * El vencimiento sale del plazo que publique el negocio (`datosPersonales.plazoRespuestaDiasHabiles`); sin plazo
 * queda sin vencimiento: aquí no hay ningún plazo de memoria. Cada registro, cambio y consulta queda en la auditoría.
 */
@Injectable()
export class CasosSolicitudesDatos {
  constructor(
    private readonly db: BaseDatos,
    private readonly cifrador: Cifrador,
    private readonly auditor: Auditor,
  ) {}

  /** Desde el agente: idempotente por `chatwootMensajeId` (Chatwoot puede reentregar un evento). */
  async registrarDesdeAgente(cuentaId: string, cuerpo: unknown): Promise<RespuestaSolicitudDatosAgente> {
    const o = objeto(cuerpo);
    const detalles: { campo: string; mensaje: string }[] = [];
    const tipo = tipoDe(o.tipo, detalles);
    const resumen = resumenDe(o.resumen, detalles);
    const conversacion = idChatwoot(o.chatwootConversacionId, 'chatwootConversacionId', detalles, true);
    const mensaje = idChatwoot(o.chatwootMensajeId, 'chatwootMensajeId', detalles, true);
    if (detalles.length) throw new ErrorValidacion('Revisa la solicitud de datos.', detalles);
    const persona = o.persona === null || o.persona === undefined ? null : leerPersona(o.persona);
    if (persona) await this.exigirPersona(cuentaId, persona);
    const plazo = await this.plazo(this.db, cuentaId);
    const ya = await this.db.query<{ id: string; estado: EstadoSolicitudDatos; recibida_en: Date; vence_en: Date | null }>(
      `SELECT id, estado, recibida_en, vence_en FROM solicitudes_datos WHERE cuenta_id = $1 AND chatwoot_mensaje_id = $2`,
      [cuentaId, mensaje],
    );
    if (ya.rows[0]) return respuesta(ya.rows[0], plazo, false);
    const id = randomUUID();
    const recibida = new Date();
    const vence = plazo ? venceEnDiasHabiles(recibida, plazo, await this.festivosNegocio(cuentaId)) : null;
    const insertada = await this.db.query<{ id: string; estado: EstadoSolicitudDatos; recibida_en: Date; vence_en: Date | null }>(
      `INSERT INTO solicitudes_datos (id, cuenta_id, tipo, persona_tipo, persona_id, chatwoot_conversacion_id, chatwoot_mensaje_id, origen, resumen, recibida_en, vence_en)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'agente',$8,$9,$10)
       ON CONFLICT (cuenta_id, chatwoot_mensaje_id) DO NOTHING
       RETURNING id, estado, recibida_en, vence_en`,
      [id, cuentaId, tipo, persona?.tipo ?? null, persona?.id ?? null, conversacion, mensaje, resumen, recibida, vence],
    );
    if (!insertada.rows[0]) {
      const otra = await this.db.query<{ id: string; estado: EstadoSolicitudDatos; recibida_en: Date; vence_en: Date | null }>(
        `SELECT id, estado, recibida_en, vence_en FROM solicitudes_datos WHERE cuenta_id = $1 AND chatwoot_mensaje_id = $2`,
        [cuentaId, mensaje],
      );
      return respuesta(otra.rows[0]!, plazo, false);
    }
    await this.auditor.registrar({
      cuentaId,
      actorId: null,
      accion: 'solicitud_datos_registrada',
      recurso: 'solicitud_datos',
      recursoId: id,
      solicitudId: randomUUID(),
      despues: { tipo, origen: 'agente', persona: persona ? { tipo: persona.tipo, id: persona.id } : null, chatwootConversacionId: conversacion, venceEn: vence?.toISOString() ?? null },
    });
    return respuesta(insertada.rows[0], plazo, true);
  }

  async listar(contexto: Contexto, filtros: Record<string, unknown>): Promise<{
    items: SolicitudDatosVista[];
    siguiente: string | null;
    conteo: Record<EstadoSolicitudDatos | 'vencidas', number>;
  }> {
    const cuentaId = exigirCuenta(contexto);
    const detalles: { campo: string; mensaje: string }[] = [];
    const estado = filtros.estado === undefined || filtros.estado === '' ? null : (ESTADOS_SOLICITUD_DATOS as readonly unknown[]).includes(filtros.estado) ? (filtros.estado as string) : (detalles.push({ campo: 'estado', mensaje: ESTADOS_SOLICITUD_DATOS.join(', ') }), null);
    const tipo = filtros.tipo === undefined || filtros.tipo === '' ? null : (TIPOS_SOLICITUD_DATOS as readonly unknown[]).includes(filtros.tipo) ? (filtros.tipo as string) : (detalles.push({ campo: 'tipo', mensaje: TIPOS_SOLICITUD_DATOS.join(', ') }), null);
    const vencidas = filtros.vencidas === 'true' || filtros.vencidas === true;
    const desde = filtros.cursor === undefined || filtros.cursor === '' ? 0 : Number(filtros.cursor);
    if (!Number.isInteger(desde) || desde < 0) detalles.push({ campo: 'cursor', mensaje: 'Cursor inválido.' });
    if (detalles.length) throw new ErrorValidacion('Revisa los filtros.', detalles);
    const filas = await this.db.query<FilaSolicitud>(
      `SELECT s.id, s.tipo, s.estado, s.persona_tipo, s.persona_id, s.chatwoot_conversacion_id, s.canal, s.origen, s.resumen,
              s.recibida_en, s.vence_en, s.respondida_en, u.nombre_completo AS responsable, s.nota_cierre
         FROM solicitudes_datos s LEFT JOIN usuarios u ON u.id = s.responsable_id
        WHERE s.cuenta_id = $1 AND ($2::text IS NULL OR s.estado = $2) AND ($3::text IS NULL OR s.tipo = $3)
          AND (NOT $4::boolean OR (s.estado <> 'respondida' AND s.vence_en < now()))
        ORDER BY s.recibida_en DESC, s.id LIMIT $5 OFFSET $6`,
      [cuentaId, estado, tipo, vencidas, POR_PAGINA + 1, desde],
    );
    const conteo = await this.db.query<{ estado: string; n: number }>(
      `SELECT estado, count(*)::int AS n FROM solicitudes_datos WHERE cuenta_id = $1 GROUP BY estado
       UNION ALL SELECT 'vencidas', count(*)::int FROM solicitudes_datos WHERE cuenta_id = $1 AND estado <> 'respondida' AND vence_en < now()`,
      [cuentaId],
    );
    const items = await Promise.all(filas.rows.slice(0, POR_PAGINA).map(f => this.vista(cuentaId, f)));
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'solicitudes_datos_consultadas',
      recurso: 'solicitud_datos',
      recursoId: null,
      solicitudId: contexto.solicitudId,
      despues: { filtros: { estado, tipo, vencidas }, vistas: items.length },
    });
    const cuenta = Object.fromEntries(conteo.rows.map(f => [f.estado, Number(f.n)]));
    return {
      items,
      siguiente: filas.rows.length > POR_PAGINA ? String(desde + POR_PAGINA) : null,
      conteo: { recibida: cuenta.recibida ?? 0, en_tramite: cuenta.en_tramite ?? 0, respondida: cuenta.respondida ?? 0, vencidas: cuenta.vencidas ?? 0 },
    };
  }

  /** Una que llegó por otro canal (correo, presencial): la registra la persona responsable. */
  async registrarDesdePanel(contexto: Contexto, cuerpo: unknown): Promise<SolicitudDatosVista> {
    const cuentaId = exigirCuenta(contexto);
    const o = objeto(cuerpo);
    const detalles: { campo: string; mensaje: string }[] = [];
    const tipo = tipoDe(o.tipo, detalles);
    const resumen = resumenDe(o.resumen, detalles);
    const canal = typeof o.canal === 'string' && /^[a-z_]{2,20}$/.test(o.canal) ? o.canal : o.canal === undefined ? 'otro' : (detalles.push({ campo: 'canal', mensaje: 'whatsapp, correo, presencial, telefono u otro.' }), 'otro');
    if (detalles.length) throw new ErrorValidacion('Revisa la solicitud de datos.', detalles);
    const persona = o.persona === null || o.persona === undefined ? null : leerPersona(o.persona);
    if (persona) await this.exigirPersona(cuentaId, persona);
    const plazo = await this.plazo(this.db, cuentaId);
    const recibida = new Date();
    const vence = plazo ? venceEnDiasHabiles(recibida, plazo, await this.festivosNegocio(cuentaId)) : null;
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO solicitudes_datos (id, cuenta_id, tipo, persona_tipo, persona_id, canal, origen, resumen, recibida_en, vence_en, responsable_id)
       VALUES ($1,$2,$3,$4,$5,$6,'panel',$7,$8,$9,$10)`,
      [id, cuentaId, tipo, persona?.tipo ?? null, persona?.id ?? null, canal, resumen, recibida, vence, contexto.actor.id],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'solicitud_datos_registrada',
      recurso: 'solicitud_datos',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { tipo, origen: 'panel', canal, persona: persona ? { tipo: persona.tipo, id: persona.id } : null, venceEn: vence?.toISOString() ?? null },
    });
    return this.porId(cuentaId, id);
  }

  async actualizar(contexto: Contexto, id: string, cuerpo: unknown): Promise<SolicitudDatosVista> {
    const cuentaId = exigirCuenta(contexto);
    const o = objeto(cuerpo);
    const actual = await this.porId(cuentaId, id);
    const estado = o.estado;
    if (typeof estado !== 'string' || !(ESTADOS_SOLICITUD_DATOS as readonly string[]).includes(estado)) {
      throw new ErrorValidacion('Revisa el estado.', [{ campo: 'estado', mensaje: 'en_tramite o respondida.' }]);
    }
    const nuevo = estado as EstadoSolicitudDatos;
    if (!TRANSICIONES_SOLICITUD_DATOS[actual.estado].includes(nuevo)) {
      throw new ErrorReglaNegocio(
        actual.estado === 'respondida' ? 'Una solicitud respondida no se reabre: registra una nueva.' : `No se puede pasar de «${actual.estado}» a «${nuevo}».`,
      );
    }
    const nota = o.notaCierre === undefined || o.notaCierre === null ? null : typeof o.notaCierre === 'string' ? o.notaCierre.trim() || null : undefined;
    const { min, max } = LIMITES_IA.notaCierreSolicitud;
    if (nota === undefined || (nota !== null && (nota.length < min || nota.length > max))) {
      throw new ErrorValidacion('Revisa la nota.', [{ campo: 'notaCierre', mensaje: `Entre ${min} y ${max} caracteres.` }]);
    }
    if (nuevo === 'respondida' && !nota) throw new ErrorValidacion('Para cerrarla hace falta la nota de respuesta.', [{ campo: 'notaCierre', mensaje: 'Qué se respondió y cómo.' }]);
    await this.db.query(
      `UPDATE solicitudes_datos SET estado = $3::varchar, responsable_id = $4, nota_cierre = COALESCE($5::varchar, nota_cierre),
              respondida_en = CASE WHEN $3::varchar = 'respondida' THEN now() ELSE respondida_en END
        WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId, nuevo, contexto.actor.id, nota],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'solicitud_datos_actualizada',
      recurso: 'solicitud_datos',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { estado: actual.estado },
      despues: { estado: nuevo, conNota: !!nota },
    });
    return this.porId(cuentaId, id);
  }

  //*****************************************//
  //****  Apoyo                           ****//
  //*****************************************//

  private async porId(cuentaId: string, id: string): Promise<SolicitudDatosVista> {
    const r = await this.db.query<FilaSolicitud>(
      `SELECT s.id, s.tipo, s.estado, s.persona_tipo, s.persona_id, s.chatwoot_conversacion_id, s.canal, s.origen, s.resumen,
              s.recibida_en, s.vence_en, s.respondida_en, u.nombre_completo AS responsable, s.nota_cierre
         FROM solicitudes_datos s LEFT JOIN usuarios u ON u.id = s.responsable_id
        WHERE s.id = $1 AND s.cuenta_id = $2`,
      [id, cuentaId],
    );
    if (!r.rows[0]) throw new ErrorNoEncontrado('No encontramos esa solicitud.');
    return this.vista(cuentaId, r.rows[0]);
  }

  private async vista(cuentaId: string, f: FilaSolicitud): Promise<SolicitudDatosVista> {
    let persona: SolicitudDatosVista['persona'] = null;
    if (f.persona_tipo && f.persona_id) {
      const sql =
        f.persona_tipo === 'lead'
          ? `SELECT nombre_cifrado AS sobre FROM leads WHERE id = $1 AND cuenta_id = $2`
          : `SELECT nombres_cifrado AS sobre FROM clientes WHERE id = $1 AND cuenta_id = $2`;
      const fila = (await this.db.query<{ sobre: string | null }>(sql, [f.persona_id, cuentaId])).rows[0];
      persona = { tipo: f.persona_tipo, id: f.persona_id, nombre: fila?.sobre ? this.cifrador.descifrar(fila.sobre) : null };
    }
    return {
      id: f.id,
      tipo: f.tipo,
      estado: f.estado,
      persona,
      chatwootConversacionId: f.chatwoot_conversacion_id,
      canal: f.canal,
      origen: f.origen,
      resumen: f.resumen,
      recibidaEn: new Date(f.recibida_en).toISOString(),
      venceEn: f.vence_en ? new Date(f.vence_en).toISOString() : null,
      respondidaEn: f.respondida_en ? new Date(f.respondida_en).toISOString() : null,
      responsable: f.responsable,
      notaCierre: f.nota_cierre,
    };
  }

  private async plazo(db: Consultable, cuentaId: string): Promise<number | null> {
    const doc = await leerDocumento(db, cuentaId, 'publicada');
    return doc.contenido.datosPersonales?.plazoRespuestaDiasHabiles ?? null;
  }

  /** Festivos del negocio (bloqueos de tipo `festivo` de día completo en la agenda de la IA). */
  private async festivosNegocio(cuentaId: string): Promise<Set<string>> {
    const r = await this.db.query<{ fecha: string }>(
      `SELECT fecha::text AS fecha FROM agenda_ia_bloqueos WHERE cuenta_id = $1 AND tipo = 'festivo' AND desde IS NULL AND fecha >= current_date`,
      [cuentaId],
    );
    return new Set(r.rows.map(f => f.fecha));
  }

  private async exigirPersona(cuentaId: string, persona: PersonaFicha): Promise<void> {
    const tabla = persona.tipo === 'lead' ? 'leads' : 'clientes';
    const r = await this.db.query(`SELECT 1 FROM ${tabla} WHERE id = $1 AND cuenta_id = $2`, [persona.id, cuentaId]);
    if (!r.rowCount) throw new ErrorValidacion('No encontramos esa persona.', [{ campo: 'persona', mensaje: 'No encontramos ese lead o ese cliente.' }]);
  }
}

function respuesta(f: { id: string; estado: EstadoSolicitudDatos; recibida_en: Date; vence_en: Date | null }, plazo: number | null, nueva: boolean): RespuestaSolicitudDatosAgente {
  return {
    id: f.id,
    estado: f.estado,
    recibidaEn: new Date(f.recibida_en).toISOString(),
    venceEn: f.vence_en ? new Date(f.vence_en).toISOString() : null,
    plazoRespuestaDiasHabiles: plazo,
    nueva,
  };
}

function objeto(cuerpo: unknown): Record<string, unknown> {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'Debe ser un objeto.' }]);
  return cuerpo as Record<string, unknown>;
}

function tipoDe(valor: unknown, detalles: { campo: string; mensaje: string }[]): TipoSolicitudDatos {
  if (typeof valor === 'string' && (TIPOS_SOLICITUD_DATOS as readonly string[]).includes(valor)) return valor as TipoSolicitudDatos;
  detalles.push({ campo: 'tipo', mensaje: `Uno de: ${TIPOS_SOLICITUD_DATOS.join(', ')}.` });
  return 'otra';
}

function resumenDe(valor: unknown, detalles: { campo: string; mensaje: string }[]): string {
  const texto = typeof valor === 'string' ? valor.trim() : '';
  const { min, max } = LIMITES_IA.resumenSolicitud;
  if (texto.length < min || texto.length > max) detalles.push({ campo: 'resumen', mensaje: `Entre ${min} y ${max} caracteres, sin datos personales en claro.` });
  return texto;
}

function idChatwoot(valor: unknown, campo: string, detalles: { campo: string; mensaje: string }[], obligatorio: boolean): string | null {
  if (valor === undefined || valor === null || valor === '') {
    if (obligatorio) detalles.push({ campo, mensaje: 'Falta.' });
    return null;
  }
  if ((typeof valor !== 'string' && typeof valor !== 'number') || String(valor).length > LIMITES_IA.chatwootId.max) {
    detalles.push({ campo, mensaje: `Texto de hasta ${LIMITES_IA.chatwootId.max} caracteres.` });
    return null;
  }
  return String(valor);
}
