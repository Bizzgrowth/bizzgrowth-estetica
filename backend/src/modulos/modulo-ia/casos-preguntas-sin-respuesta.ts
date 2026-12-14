import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import {
  ESTADOS_PREGUNTA_SIN_RESPUESTA,
  validarPreguntaSinRespuesta,
  type EstadoPreguntaSinRespuesta,
  type ListaPreguntasSinRespuestaIa,
  type PreguntaSinRespuestaVista,
  type RespuestaPreguntaSinRespuestaAgente,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Lo que trae una consulta de la bandeja, como mucho. */
const LIMITE_BANDEJA = 200;

interface FilaPregunta {
  id: string;
  clave: string;
  tema: string;
  pregunta: string;
  veces: number;
  primera_en: Date | string;
  ultima_en: Date | string;
  estado: EstadoPreguntaSinRespuesta;
  tema_conocimiento_id: string | null;
  resuelta_por: string | null;
  resuelta_en: Date | string | null;
}

const SQL_PREGUNTA = `
  SELECT p.id, p.clave, p.tema, p.pregunta, p.veces, p.primera_en, p.ultima_en, p.estado, p.tema_conocimiento_id,
         u.nombre_completo AS resuelta_por, p.resuelta_en
    FROM ia_preguntas_sin_respuesta p
    LEFT JOIN usuarios u ON u.id = p.resuelta_por`;

/**
 * MODULO-IA : «Preguntas que el agente no supo responder». Cuando el cliente pregunta algo que no
 * está en el conocimiento, el agente registra la pregunta resumida y sin datos personales; el negocio ve la bandeja por
 * frecuencia y carga la respuesta en «Conocimiento». Desde la siguiente consulta, el agente ya la sabe.
 *
 * El CRM no interpreta las preguntas: agrupa por la `clave` que normaliza el agente. Un mismo mensaje de Chatwoot
 * cuenta una sola vez (reintentos). Una resuelta que se vuelve a preguntar vuelve a `pendiente` (el conocimiento no
 * bastó); una descartada sigue descartada, pero cuenta.
 */
@Injectable()
export class CasosPreguntasSinRespuesta {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
  ) {}

  /** Desde el agente (`POST /api/interno/agente/preguntas-sin-respuesta`). */
  async registrarDesdeAgente(cuentaId: string, cuerpo: unknown): Promise<RespuestaPreguntaSinRespuestaAgente> {
    const { detalles, valor } = validarPreguntaSinRespuesta(cuerpo);
    if (!valor) throw new ErrorValidacion('Revisa la pregunta sin respuesta.', detalles);
    const resultado = await this.db.transaccion(async cliente => {
      if (valor.chatwootMensajeId) {
        const aviso = await cliente.query(
          `INSERT INTO ia_preguntas_avisos (cuenta_id, chatwoot_mensaje_id, clave) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING clave`,
          [cuentaId, valor.chatwootMensajeId, valor.clave],
        );
        if (!aviso.rowCount) {
          // Ya contado: un reintento del mismo mensaje. Se devuelve cómo está, sin contar otra vez.
          const ya = await cliente.query<{ clave: string }>(`SELECT clave FROM ia_preguntas_avisos WHERE cuenta_id = $1 AND chatwoot_mensaje_id = $2`, [cuentaId, valor.chatwootMensajeId]);
          const fila = await cliente.query<{ id: string; clave: string; veces: number; estado: EstadoPreguntaSinRespuesta }>(
            `SELECT id, clave, veces, estado FROM ia_preguntas_sin_respuesta WHERE cuenta_id = $1 AND clave = $2`,
            [cuentaId, ya.rows[0]?.clave ?? valor.clave],
          );
          if (fila.rows[0]) return { ...fila.rows[0], veces: Number(fila.rows[0].veces), nueva: false, contada: false };
        }
      }
      const fila = await cliente.query<{ id: string; clave: string; veces: number; estado: EstadoPreguntaSinRespuesta }>(
        `INSERT INTO ia_preguntas_sin_respuesta (id, cuenta_id, clave, tema, pregunta)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (cuenta_id, clave) DO UPDATE SET
           veces = ia_preguntas_sin_respuesta.veces + 1,
           ultima_en = GREATEST(now(), ia_preguntas_sin_respuesta.primera_en),
           estado = CASE WHEN ia_preguntas_sin_respuesta.estado = 'resuelta' THEN 'pendiente' ELSE ia_preguntas_sin_respuesta.estado END
         RETURNING id, clave, veces, estado`,
        [randomUUID(), cuentaId, valor.clave, valor.tema, valor.pregunta],
      );
      const f = fila.rows[0]!;
      return { ...f, veces: Number(f.veces), nueva: Number(f.veces) === 1, contada: true };
    });
    if (resultado.nueva) {
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'ia_pregunta_sin_respuesta_registrada',
        recurso: 'ia',
        recursoId: resultado.id,
        solicitudId: randomUUID(),
        despues: { seccion: 'preguntasSinRespuesta', campos: { clave: resultado.clave } },
      });
    }
    return resultado;
  }

  /** La bandeja del panel (`GET /api/ia/preguntas-sin-respuesta?estado=`): por frecuencia. */
  async listar(contexto: Contexto, filtros: Record<string, unknown>): Promise<ListaPreguntasSinRespuestaIa> {
    const cuentaId = exigirCuenta(contexto);
    const estado = filtros.estado === undefined || filtros.estado === '' ? null : estadoDe(filtros.estado);
    const filas = await this.db.query<FilaPregunta>(
      `${SQL_PREGUNTA}
        WHERE p.cuenta_id = $1 AND ($2::text IS NULL OR p.estado = $2)
        ORDER BY p.veces DESC, p.ultima_en DESC, p.id
        LIMIT ${LIMITE_BANDEJA}`,
      [cuentaId, estado],
    );
    const conteo = await this.db.query<{ estado: EstadoPreguntaSinRespuesta; n: string }>(
      `SELECT estado, count(*)::text AS n FROM ia_preguntas_sin_respuesta WHERE cuenta_id = $1 GROUP BY estado`,
      [cuentaId],
    );
    const porEstado = Object.fromEntries(ESTADOS_PREGUNTA_SIN_RESPUESTA.map(e => [e, 0])) as Record<EstadoPreguntaSinRespuesta, number>;
    for (const c of conteo.rows) porEstado[c.estado] = Number(c.n);
    return { items: filas.rows.map(vista), conteo: porEstado };
  }

  /**
   * Resolver, descartar o volver a pendiente (`PATCH /api/ia/preguntas-sin-respuesta/:id`). Con `resuelta` puede venir el
   * dato de conocimiento que la responde (el que el panel acaba de crear con «Crear dato de conocimiento»).
   */
  async actualizar(contexto: Contexto, id: string, cuerpo: unknown): Promise<PreguntaSinRespuestaVista> {
    const cuentaId = exigirCuenta(contexto);
    if (!UUID.test(id)) throw new ErrorNoEncontrado('No encontramos esa pregunta.');
    const o = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>) : null;
    if (!o) throw new ErrorValidacion('El cuerpo debe ser un objeto.', [{ campo: 'cuerpo', mensaje: 'Debe ser un objeto.' }]);
    const estado = estadoDe(o.estado);
    let temaId: string | null = null;
    if (o.temaConocimientoId !== undefined && o.temaConocimientoId !== null) {
      if (estado !== 'resuelta') throw new ErrorValidacion('Revisa el cambio.', [{ campo: 'temaConocimientoId', mensaje: 'Solo al resolverla.' }]);
      if (typeof o.temaConocimientoId !== 'string' || !UUID.test(o.temaConocimientoId)) {
        throw new ErrorValidacion('Revisa el cambio.', [{ campo: 'temaConocimientoId', mensaje: 'El id del dato de conocimiento.' }]);
      }
      const tema = await this.db.query(`SELECT 1 FROM negocio_temas_agente WHERE id = $1 AND cuenta_id = $2`, [o.temaConocimientoId, cuentaId]);
      if (!tema.rowCount) throw new ErrorValidacion('Revisa el cambio.', [{ campo: 'temaConocimientoId', mensaje: 'Ese dato de conocimiento ya no existe.' }]);
      temaId = o.temaConocimientoId;
    }
    const antes = await this.db.query<{ estado: EstadoPreguntaSinRespuesta; tema_conocimiento_id: string | null }>(
      `SELECT estado, tema_conocimiento_id FROM ia_preguntas_sin_respuesta WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId],
    );
    if (!antes.rows[0]) throw new ErrorNoEncontrado('No encontramos esa pregunta.');
    const resuelta = estado === 'resuelta';
    await this.db.query(
      `UPDATE ia_preguntas_sin_respuesta
          SET estado = $3::text,
              tema_conocimiento_id = CASE WHEN $3::text = 'resuelta' THEN COALESCE($4::uuid, tema_conocimiento_id) ELSE tema_conocimiento_id END,
              resuelta_por = CASE WHEN $3::text = 'pendiente' THEN NULL ELSE $5::uuid END,
              resuelta_en = CASE WHEN $3::text = 'pendiente' THEN NULL ELSE now() END
        WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId, estado, temaId, contexto.actor.id],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'ia_pregunta_sin_respuesta_actualizada',
      recurso: 'ia',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { seccion: 'preguntasSinRespuesta', campos: { estado: antes.rows[0].estado } },
      despues: { seccion: 'preguntasSinRespuesta', campos: { estado, ...(resuelta && temaId ? { temaConocimientoId: temaId } : {}) } },
    });
    const fila = (await this.db.query<FilaPregunta>(`${SQL_PREGUNTA} WHERE p.id = $1 AND p.cuenta_id = $2`, [id, cuentaId])).rows[0]!;
    return vista(fila);
  }
}

function estadoDe(valor: unknown): EstadoPreguntaSinRespuesta {
  if (typeof valor !== 'string' || !(ESTADOS_PREGUNTA_SIN_RESPUESTA as readonly string[]).includes(valor)) {
    throw new ErrorValidacion('Estado inválido.', [{ campo: 'estado', mensaje: `Uno de: ${ESTADOS_PREGUNTA_SIN_RESPUESTA.join(', ')}.` }]);
  }
  return valor as EstadoPreguntaSinRespuesta;
}

function iso(valor: Date | string): string {
  return new Date(valor).toISOString();
}

function vista(f: FilaPregunta): PreguntaSinRespuestaVista {
  return {
    id: f.id,
    clave: f.clave,
    tema: f.tema,
    pregunta: f.pregunta,
    veces: Number(f.veces),
    primeraEn: iso(f.primera_en),
    ultimaEn: iso(f.ultima_en),
    estado: f.estado,
    temaConocimientoId: f.tema_conocimiento_id,
    resueltaPor: f.resuelta_por,
    resueltaEn: f.resuelta_en ? iso(f.resuelta_en) : null,
  };
}
