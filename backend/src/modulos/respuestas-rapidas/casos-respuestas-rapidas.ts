import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  validarEntradaRespuestaRapida,
  type EstadoSincronizacionRespuestas,
  type ListaRespuestasRapidas,
  type RespuestaRapidaVista,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorConflicto, ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';
import { asegurarEstado, comoVista, leerDatosRespuestas, leerEstado, leerRespuestas, sembrarSiFalta } from './repositorio-respuestas-rapidas';
import { SincronizadorRespuestasRapidas, errorEnPalabras, type PlanVisible } from './sincronizador-respuestas-rapidas';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const esUnica = (e: unknown) => !!e && typeof e === 'object' && (e as { code?: unknown }).code === '23505';

/** Lo que ve la auditoría de una respuesta (sin nada de clientes: es un texto del negocio). */
const foto = (r: RespuestaRapidaVista) => ({ codigo: r.codigo, titulo: r.titulo, grupo: r.grupo, texto: r.texto, activa: r.activa, servicioId: r.servicioId });

/**
 * «Inteligencia artificial › Respuestas rápidas de Chatwoot» (184). El negocio crea, edita, apaga y borra las respuestas
 * rápidas de las asesoras; cada cambio pide la sincronización con Chatwoot (`SincronizadorRespuestasRapidas`), que la
 * hace en segundo plano. Todo con el permiso del módulo, `ia:gestionar`, y en la auditoría.
 */
@Injectable()
export class CasosRespuestasRapidas {
  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    @Inject(SincronizadorRespuestasRapidas) private readonly sincronizador: SincronizadorRespuestasRapidas,
  ) {}

  async listar(contexto: Contexto): Promise<ListaRespuestasRapidas> {
    const cuentaId = exigirCuenta(contexto);
    await sembrarSiFalta(this.db, cuentaId, this.sincronizador.raiz);
    const [filas, datos, sincronizacion] = await Promise.all([
      leerRespuestas(this.db, cuentaId),
      leerDatosRespuestas(this.db, cuentaId),
      leerEstado(this.db, cuentaId, this.sincronizador.conectado()),
    ]);
    return { sincronizacion, datos, items: filas.map(comoVista) };
  }

  async crear(contexto: Contexto, cuerpo: unknown): Promise<RespuestaRapidaVista> {
    const cuentaId = exigirCuenta(contexto);
    const datos = await leerDatosRespuestas(this.db, cuentaId);
    const { valor, detalles } = validarEntradaRespuestaRapida(cuerpo, datos);
    if (!valor) throw new ErrorValidacion('Revisa la respuesta.', detalles);
    const id = randomUUID();
    const orden = await this.db.query<{ siguiente: number }>(`SELECT coalesce(max(orden), 0) + 10 AS siguiente FROM respuestas_rapidas WHERE cuenta_id = $1`, [cuentaId]);
    await this.db
      .query(
        `INSERT INTO respuestas_rapidas (id, cuenta_id, codigo, titulo, grupo, texto, activa, servicio_id, orden, origen, actualizado_por)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'panel', $10)`,
        [id, cuentaId, valor.codigo, valor.titulo, valor.grupo, valor.texto, valor.activa, valor.servicioId, Number(orden.rows[0]?.siguiente ?? 10), contexto.actor.id],
      )
      .catch(e => {
        if (esUnica(e)) throw codigoUsado(valor.codigo);
        throw e;
      });
    const nueva = await this.una(cuentaId, id);
    await this.auditar(contexto, 'respuesta_rapida_creada', id, null, foto(nueva));
    await this.sincronizador.solicitar(cuentaId, 'respuesta creada');
    return nueva;
  }

  async editar(contexto: Contexto, id: string, cuerpo: unknown): Promise<RespuestaRapidaVista> {
    const cuentaId = exigirCuenta(contexto);
    const antes = await this.una(cuentaId, id);
    const datos = await leerDatosRespuestas(this.db, cuentaId);
    const { valor, detalles } = validarEntradaRespuestaRapida({ ...antes, ...(cuerpo && typeof cuerpo === 'object' ? cuerpo : {}) }, datos);
    if (!valor) throw new ErrorValidacion('Revisa la respuesta.', detalles);
    if (valor.version !== null && valor.version !== antes.version) {
      throw new ErrorConflicto('Otra persona cambió esta respuesta mientras la editabas. Recarga para ver la versión actual.', [{ campo: 'version', mensaje: `La versión actual es ${antes.version}.` }]);
    }
    const r = await this.db
      .query(
        `UPDATE respuestas_rapidas SET codigo = $3, titulo = $4, grupo = $5, texto = $6, activa = $7, servicio_id = $8,
                version = version + 1, actualizado_por = $9, estado_chatwoot = 'por_publicar', motivo = NULL
          WHERE id = $1 AND cuenta_id = $2 AND eliminada_en IS NULL AND version = $10`,
        [id, cuentaId, valor.codigo, valor.titulo, valor.grupo, valor.texto, valor.activa, valor.servicioId, contexto.actor.id, antes.version],
      )
      .catch(e => {
        if (esUnica(e)) throw codigoUsado(valor.codigo);
        throw e;
      });
    if ((r.rowCount ?? 0) === 0) throw new ErrorConflicto('Otra persona cambió esta respuesta mientras la editabas. Recarga para ver la versión actual.');
    const despues = await this.una(cuentaId, id);
    await this.auditar(contexto, 'respuesta_rapida_editada', id, foto(antes), foto(despues));
    await this.sincronizador.solicitar(cuentaId, 'respuesta editada');
    return despues;
  }

  /**
   * Borra una respuesta. Si estaba en Chatwoot, queda marcada hasta que la sincronización la quite de allí (y entonces
   * desaparece); si no, se borra ya.
   */
  async eliminar(contexto: Contexto, id: string): Promise<{ eliminada: true }> {
    const cuentaId = exigirCuenta(contexto);
    const antes = await this.una(cuentaId, id);
    const r = await this.db.query(`DELETE FROM respuestas_rapidas WHERE id = $1 AND cuenta_id = $2 AND chatwoot_id IS NULL`, [id, cuentaId]);
    if ((r.rowCount ?? 0) === 0) {
      await this.db.query(`UPDATE respuestas_rapidas SET eliminada_en = now(), actualizado_por = $3 WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId, contexto.actor.id]);
    }
    await this.auditar(contexto, 'respuesta_rapida_eliminada', id, foto(antes), null);
    await this.sincronizador.solicitar(cuentaId, 'respuesta eliminada');
    return { eliminada: true };
  }

  /** El negocio pide poner la del CRM sobre la de Chatwoot con el mismo código (hecha o cambiada a mano). */
  async reemplazarAjena(contexto: Contexto, id: string): Promise<RespuestaRapidaVista> {
    const cuentaId = exigirCuenta(contexto);
    const antes = await this.una(cuentaId, id);
    if (antes.estado !== 'ajena') throw new ErrorReglaNegocio('Esta respuesta no choca con ninguna de Chatwoot.');
    await this.db.query(`UPDATE respuestas_rapidas SET reemplazar_ajena = true, chatwoot_id = NULL, codigo_publicado = NULL, texto_publicado = NULL, actualizado_por = $3 WHERE id = $1 AND cuenta_id = $2`, [
      id,
      cuentaId,
      contexto.actor.id,
    ]);
    await this.auditar(contexto, 'respuesta_rapida_reemplaza_chatwoot', id, { codigo: antes.codigo }, { codigo: antes.codigo, reemplazar: true });
    await this.sincronizador.solicitar(cuentaId, 'reemplazar la de Chatwoot');
    return this.una(cuentaId, id);
  }

  /** Lo que haría la sincronización ahora (para la confirmación de encender). Sin escribir nada en Chatwoot. */
  async plan(contexto: Contexto): Promise<PlanVisible> {
    const cuentaId = exigirCuenta(contexto);
    try {
      return await this.sincronizador.plan(cuentaId);
    } catch (error) {
      throw new ErrorReglaNegocio(`${errorEnPalabras(error)} Inténtalo de nuevo en unos minutos.`);
    }
  }

  /** El interruptor «Mantener Chatwoot al día». Al encender, sincroniza en el momento. */
  async interruptor(contexto: Contexto, cuerpo: unknown): Promise<EstadoSincronizacionRespuestas> {
    const cuentaId = exigirCuenta(contexto);
    const activa = (cuerpo && typeof cuerpo === 'object' ? (cuerpo as Record<string, unknown>)['activa'] : undefined) as unknown;
    if (typeof activa !== 'boolean') throw new ErrorValidacion('Falta si se enciende o se apaga.', [{ campo: 'activa', mensaje: 'Sí o no.' }]);
    if (activa && !this.sincronizador.conectado()) throw new ErrorReglaNegocio('Chatwoot no está conectado al CRM.');
    await asegurarEstado(this.db, cuentaId);
    const antes = await leerEstado(this.db, cuentaId, true);
    await this.db.query(`UPDATE respuestas_rapidas_sincronizacion SET activa = $2, activa_por = $3, activa_en = now() WHERE cuenta_id = $1`, [cuentaId, activa, contexto.actor.id]);
    await this.auditar(contexto, activa ? 'respuestas_rapidas_encendidas' : 'respuestas_rapidas_apagadas', null, { activa: antes.activa }, { activa });
    if (activa && !antes.activa) await this.sincronizar(cuentaId, contexto, 'encendido').catch(() => undefined);
    return leerEstado(this.db, cuentaId, this.sincronizador.conectado());
  }

  /** «Actualizar ahora». */
  async actualizarAhora(contexto: Contexto): Promise<EstadoSincronizacionRespuestas> {
    const cuentaId = exigirCuenta(contexto);
    const r = await this.sincronizar(cuentaId, contexto, 'manual');
    if (r === 'apagada') throw new ErrorReglaNegocio('Enciende «Mantener Chatwoot al día» para actualizar.');
    if (r === 'sin_chatwoot') throw new ErrorReglaNegocio('Chatwoot no está conectado al CRM.');
    return leerEstado(this.db, cuentaId, this.sincronizador.conectado());
  }

  /** Corre la sincronización y, si Chatwoot falla, lo deja en el estado (el panel lo muestra) sin lanzar. */
  private async sincronizar(cuentaId: string, contexto: Contexto, origen: 'manual' | 'encendido'): Promise<string> {
    try {
      return (await this.sincronizador.sincronizar(cuentaId, origen, contexto.actor.id, contexto.solicitudId)).estado;
    } catch {
      return 'error';
    }
  }

  private async una(cuentaId: string, id: string): Promise<RespuestaRapidaVista> {
    if (!UUID.test(id)) throw new ErrorNoEncontrado('No encontramos esa respuesta.');
    const fila = (await leerRespuestas(this.db, cuentaId)).find(f => f.id === id);
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa respuesta.');
    return comoVista(fila);
  }

  private async auditar(contexto: Contexto, accion: string, id: string | null, antes: Record<string, unknown> | null, despues: Record<string, unknown> | null): Promise<void> {
    await this.auditor.registrar({ cuentaId: contexto.cuentaId, actorId: contexto.actor.id, accion, recurso: 'respuestas_rapidas', recursoId: id, antes, despues, solicitudId: contexto.solicitudId });
  }
}

function codigoUsado(codigo: string): ErrorConflicto {
  return new ErrorConflicto(`Ya hay una respuesta con el código /${codigo}. Usa otro.`, [{ campo: 'codigo', mensaje: 'Código ya usado.' }]);
}
