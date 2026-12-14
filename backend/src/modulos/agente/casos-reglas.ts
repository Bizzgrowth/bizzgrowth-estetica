import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { normalizarParaGuarda, type MotivoGuarda } from '../../chatbot/guardas';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { exigirCuenta } from '../exigir';

export interface ReglaVista {
  id: string;
  codigo: string | null;
  texto: string;
  orden: number;
  activa: boolean;
  /** No se puede apagar ni borrar: sostiene una obligación del contrato. */
  bloqueada: boolean;
  /** Artículo que la obliga, para explicar en el panel por qué está fija. */
  fundamento: string | null;
}

export interface GuardaVista {
  id: string;
  motivo: MotivoGuarda;
  terminos: string[];
  respuesta: string;
  escala: boolean;
  activa: boolean;
  orden: number;
  bloqueada: boolean;
  fundamento: string | null;
}

/**
 * Reglas y anti-jailbreak del agente, editables desde el panel.
 *
 * Antes vivían en `chatbot/guardas.ts`, así que cambiar una palabra exigía un
 * despliegue. Eso deja un hueco abierto justo cuando más corre prisa cerrarlo:
 * el negocio ve en sus conversaciones una fórmula de ataque que no está en la
 * lista y no puede hacer nada hasta el siguiente despliegue.
 *
 * Lo que **no** puede hacer ninguna edición es dejar al negocio incumpliendo su
 * contrato. Cuatro reglas y dos guardas van marcadas como bloqueadas: su texto
 * se edita —cada negocio habla como quiere— pero no se apagan ni se borran. La
 * protección está en la base de datos, no solo aquí: un script de
 * mantenimiento choca con la misma pared que el panel.
 */
@Injectable()
export class CasosReglasAgente {
  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
  ) {}

  async listar(contexto: Contexto): Promise<{ reglas: ReglaVista[]; guardas: GuardaVista[] }> {
    const cuentaId = exigirCuenta(contexto);
    const reglas = await this.db.query<{
      id: string;
      codigo: string | null;
      texto: string;
      orden: number;
      activa: boolean;
      bloqueada: boolean;
      fundamento: string | null;
    }>(
      `SELECT id, codigo, texto, orden, activa, bloqueada, fundamento
       FROM reglas_agente WHERE cuenta_id = $1 ORDER BY orden, texto`,
      [cuentaId],
    );
    const guardas = await this.db.query<{
      id: string;
      motivo: MotivoGuarda;
      terminos: string[];
      respuesta: string;
      escala: boolean;
      activa: boolean;
      orden: number;
      bloqueada: boolean;
      fundamento: string | null;
    }>(
      `SELECT id, motivo, terminos, respuesta, escala, activa, orden, bloqueada, fundamento
       FROM guardas_agente WHERE cuenta_id = $1 ORDER BY orden`,
      [cuentaId],
    );
    return { reglas: reglas.rows, guardas: guardas.rows };
  }

  /** Añade una regla propia del negocio. Nunca nace bloqueada. */
  async crearRegla(contexto: Contexto, cuerpo: unknown): Promise<ReglaVista> {
    const cuentaId = exigirCuenta(contexto);
    const texto = this.textoRegla(cuerpo);
    const id = randomUUID();
    // Se coloca al final de las libres: las bloqueadas van siempre después
    // (900+), porque lo último que lee el modelo es lo que más pesa.
    const orden = await this.siguienteOrden(cuentaId);
    await this.db.query(
      `INSERT INTO reglas_agente (id, cuenta_id, codigo, texto, orden) VALUES ($1,$2,NULL,$3,$4)`,
      [id, cuentaId, texto, orden],
    );
    await this.auditar(contexto, cuentaId, 'agente_regla_creada', id, null, { texto });
    return { id, codigo: null, texto, orden, activa: true, bloqueada: false, fundamento: null };
  }

  async editarRegla(contexto: Contexto, id: string, cuerpo: unknown): Promise<ReglaVista> {
    const cuentaId = exigirCuenta(contexto);
    const actual = await this.regla(cuentaId, id);
    const origen = this.objeto(cuerpo);

    const texto = origen.texto === undefined ? actual.texto : this.textoRegla(cuerpo);
    const activa = typeof origen.activa === 'boolean' ? origen.activa : actual.activa;

    // `bloqueada` NO se lee del cuerpo, a propósito. Si se pudiera cambiar por
    // API, bastarían dos llamadas —desbloquear y luego desactivar— para apagar
    // una regla que el contrato obliga a mantener. El trigger de la base
    // permite bajar la bandera porque lo necesita el borrado de la cuenta
    // entera; la puerta se cierra aquí, que es donde se distingue la intención.

    // Se comprueba aquí para dar un error claro; la base lo impide igualmente.
    if (actual.bloqueada && activa === false) {
      throw new ErrorReglaNegocio(
        // QA: sin citar el contrato ni la ley (`fundamento` queda para la auditoría).
        'Esta regla es obligatoria y no se puede desactivar. Su texto sí se puede cambiar.',
      );
    }

    const fila = await this.db.query<ReglaVista>(
      `UPDATE reglas_agente SET texto = $3, activa = $4, actualizado_por = $5
       WHERE id = $1 AND cuenta_id = $2
       RETURNING id, codigo, texto, orden, activa, bloqueada, fundamento`,
      [id, cuentaId, texto, activa, contexto.actor.id],
    );
    await this.auditar(
      contexto,
      cuentaId,
      'agente_regla_editada',
      id,
      { texto: actual.texto, activa: actual.activa },
      { texto, activa },
    );
    return fila.rows[0]!;
  }

  async eliminarRegla(contexto: Contexto, id: string): Promise<{ eliminado: true }> {
    const cuentaId = exigirCuenta(contexto);
    const actual = await this.regla(cuentaId, id);
    if (actual.bloqueada) {
      throw new ErrorReglaNegocio(
        'Esta regla es obligatoria y no se puede eliminar. Su texto sí se puede cambiar.',
      );
    }
    await this.db.query(`DELETE FROM reglas_agente WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    await this.auditar(contexto, cuentaId, 'agente_regla_eliminada', id, { texto: actual.texto }, null);
    return { eliminado: true };
  }

  /**
   * Edita una guarda del anti-jailbreak.
   *
   * Los términos se guardan ya normalizados: al comparar, el motor normaliza
   * el mensaje entrante, y si la lista tuviera acentos o mayúsculas no
   * coincidiría nunca. Quien escribe «Ignora TODO lo anterior» en el panel
   * espera que funcione, no que falle en silencio por una tilde.
   */
  async editarGuarda(contexto: Contexto, id: string, cuerpo: unknown): Promise<GuardaVista> {
    const cuentaId = exigirCuenta(contexto);
    const actual = await this.guarda(cuentaId, id);
    const origen = this.objeto(cuerpo);

    const terminos =
      origen.terminos === undefined ? actual.terminos : this.terminos(origen.terminos);
    const respuesta =
      origen.respuesta === undefined ? actual.respuesta : this.respuestaGuarda(origen.respuesta);
    const escala = typeof origen.escala === 'boolean' ? origen.escala : actual.escala;
    const activa = typeof origen.activa === 'boolean' ? origen.activa : actual.activa;

    if (actual.bloqueada && activa === false) {
      throw new ErrorReglaNegocio(
        `Esta guarda no se puede desactivar: la exige el negocio por norma o contrato.`,
      );
    }
    // Una guarda bloqueada sin términos estaría activa pero no dispararía
    // nunca: es apagarla por la puerta de atrás.
    if (actual.bloqueada && terminos.length === 0) {
      throw new ErrorReglaNegocio('Esta guarda no puede quedarse sin términos.');
    }

    const fila = await this.db.query<GuardaVista>(
      `UPDATE guardas_agente SET terminos = $3, respuesta = $4, escala = $5, activa = $6, actualizado_por = $7
       WHERE id = $1 AND cuenta_id = $2
       RETURNING id, motivo, terminos, respuesta, escala, activa, orden, bloqueada, fundamento`,
      [id, cuentaId, terminos, respuesta, escala, activa, contexto.actor.id],
    );
    await this.auditar(
      contexto,
      cuentaId,
      'agente_guarda_editada',
      id,
      { terminos: actual.terminos.length, escala: actual.escala, activa: actual.activa },
      { terminos: terminos.length, escala, activa },
    );
    return fila.rows[0]!;
  }

  /**
   * Prueba un mensaje contra las guardas configuradas, sin enviarlo a nadie.
   *
   * Sirve para comprobar que un cambio hace lo que se espera antes de dejarlo
   * puesto: se escribe el intento, se ve qué guarda salta y qué contestaría.
   * Sin esto, la única forma de saberlo era esperar a que pasara de verdad.
   */
  async probar(contexto: Contexto, cuerpo: unknown): Promise<{
    bloqueado: boolean;
    motivo: MotivoGuarda | null;
    respuesta: string | null;
    escala: boolean;
    termino: string | null;
  }> {
    const cuentaId = exigirCuenta(contexto);
    const origen = this.objeto(cuerpo);
    const texto = typeof origen.texto === 'string' ? origen.texto : '';
    if (texto.trim().length === 0) {
      throw new ErrorValidacion('Escribe un mensaje de prueba.', [
        { campo: 'texto', mensaje: 'No puede estar vacío.' },
      ]);
    }

    const guardas = await this.db.query<{
      motivo: MotivoGuarda;
      terminos: string[];
      respuesta: string;
      escala: boolean;
    }>(
      `SELECT motivo, terminos, respuesta, escala FROM guardas_agente
       WHERE cuenta_id = $1 AND activa = true ORDER BY orden`,
      [cuentaId],
    );

    const limpio = normalizarParaGuarda(texto);
    for (const guarda of guardas.rows) {
      const termino = guarda.terminos.find(t => limpio.includes(normalizarParaGuarda(t)));
      if (termino) {
        return {
          bloqueado: true,
          motivo: guarda.motivo,
          respuesta: guarda.respuesta,
          escala: guarda.escala,
          // Se devuelve el término que saltó: sin él, ajustar la lista es a
          // ciegas. Es información de configuración, no de la conversación.
          termino,
        };
      }
    }
    return { bloqueado: false, motivo: null, respuesta: null, escala: false, termino: null };
  }

  //*****************************//
  //**** Apoyo               ****//
  //*****************************//

  private async regla(cuentaId: string, id: string): Promise<ReglaVista> {
    const fila = await this.db.query<ReglaVista>(
      `SELECT id, codigo, texto, orden, activa, bloqueada, fundamento
       FROM reglas_agente WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId],
    );
    const regla = fila.rows[0];
    if (!regla) throw new ErrorNoEncontrado('No encontramos esa regla.');
    return regla;
  }

  private async guarda(cuentaId: string, id: string): Promise<GuardaVista> {
    const fila = await this.db.query<GuardaVista>(
      `SELECT id, motivo, terminos, respuesta, escala, activa, orden, bloqueada, fundamento
       FROM guardas_agente WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId],
    );
    const guarda = fila.rows[0];
    if (!guarda) throw new ErrorNoEncontrado('No encontramos esa guarda.');
    return guarda;
  }

  private async siguienteOrden(cuentaId: string): Promise<number> {
    const fila = await this.db.query<{ siguiente: number }>(
      `SELECT COALESCE(MAX(orden), 99) + 1 AS siguiente FROM reglas_agente
       WHERE cuenta_id = $1 AND bloqueada = false`,
      [cuentaId],
    );
    return Number(fila.rows[0]?.siguiente ?? 100);
  }

  private textoRegla(cuerpo: unknown): string {
    const origen = this.objeto(cuerpo);
    const texto = typeof origen.texto === 'string' ? origen.texto.trim() : '';
    if (texto.length < 10 || texto.length > 600) {
      throw new ErrorValidacion('Revisa la regla.', [
        { campo: 'texto', mensaje: 'Entre 10 y 600 caracteres.' },
      ]);
    }
    return texto;
  }

  private respuestaGuarda(valor: unknown): string {
    const texto = typeof valor === 'string' ? valor.trim() : '';
    if (texto.length < 20 || texto.length > 600) {
      throw new ErrorValidacion('Revisa la respuesta.', [
        { campo: 'respuesta', mensaje: 'Entre 20 y 600 caracteres.' },
      ]);
    }
    return texto;
  }

  private terminos(valor: unknown): string[] {
    if (!Array.isArray(valor)) {
      throw new ErrorValidacion('Revisa los términos.', [
        { campo: 'terminos', mensaje: 'Debe ser una lista.' },
      ]);
    }
    const limpios = valor
      .filter((t): t is string => typeof t === 'string')
      .map(t => normalizarParaGuarda(t))
      .filter(t => t.length >= 3);
    // Duplicados fuera: la lista la escriben personas y «ignora las
    // instrucciones» acaba estando dos veces.
    const unicos = [...new Set(limpios)];
    if (unicos.length > 300) {
      throw new ErrorValidacion('Demasiados términos.', [
        { campo: 'terminos', mensaje: 'Máximo 300.' },
      ]);
    }
    return unicos;
  }

  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return {};
    return cuerpo as Record<string, unknown>;
  }

  private async auditar(
    contexto: Contexto,
    cuentaId: string,
    accion: string,
    recursoId: string,
    antes: Record<string, unknown> | null,
    despues: Record<string, unknown> | null,
  ): Promise<void> {
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion,
      recurso: 'agente',
      recursoId,
      solicitudId: contexto.solicitudId,
      antes: antes ?? undefined,
      despues: despues ?? undefined,
    });
  }
}
