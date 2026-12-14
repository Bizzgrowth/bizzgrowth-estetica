import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Colas, type NombreCola } from '../../nucleo/colas';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { puedeEfectivo } from '../../nucleo/guardia';
import { multicuentaEncendida } from '../../nucleo/instalacion';
import { CasosMfa } from '../identidad/casos-mfa';
import { exigirCuenta } from '../exigir';

/**
 * Colas que llevan mensajes hacia fuera. Son las que el contrato exige cortar
 * en ≤ 60 s: `wa-outbound` es la que habla con el cliente y `campaigns` la
 * que envía remarketing. `wa-inbound` no se corta porque dejar de **recibir**
 * no protege a nadie —el mensaje llega igual— y perderíamos lo que la gente
 * escribe durante el incidente.
 */
const COLAS_SALIDA: NombreCola[] = ['wa-outbound', 'campaigns'];

/** Objetivo contractual del corte en colas de mensajería. */
const OBJETIVO_MS = 60_000;

export interface ResultadoCorte {
  corteId: string;
  alcance: 'cuenta' | 'canal' | 'plataforma';
  canal: string | null;
  esSimulacro: boolean;
  colasDetenidas: string[];
  trabajosDescartados: number;
  duracionMs: number;
  /** ¿Se cumplió el objetivo de ≤ 60 s del contrato? */
  dentroDelObjetivo: boolean;
}

/**
 * Kill switch del agente.
 *
 * Tres cosas que lo hacen un kill switch y no una casilla:
 *
 * 1. **Corta de verdad**: además de levantar la bandera en PostgreSQL, pausa y
 *    vacía las colas de salida. Sin eso, los mensajes ya encolados saldrían
 *    igual y el corte sería aparente.
 * 2. **Se mide**: cada activación guarda cuánto tardó. «Funciona» sin un
 *    número no es verificable, y el contrato pide ≤ 60 s.
 * 3. **Se ensaya**: el ensayo corta de verdad y se registra como ensayo,
 *    porque la única forma de saber que el corte corta es cortarlo.
 *
 * Exige segundo factor en el momento, no al iniciar sesión: apagar la
 * operación no puede depender de una sesión abierta hace horas. 2.3 /:
 * mientras la MFA no sea obligatoria, una administradora sin MFA activa puede
 * hacerlo sin código, y queda en la auditoría (`segundoFactor`).
 */
@Injectable()
export class CasosKillSwitch {
  constructor(
    private readonly db: BaseDatos,
    private readonly colas: Colas,
    private readonly auditor: Auditor,
    private readonly mfa: CasosMfa,
  ) {}

  /** Activa el corte. Devuelve el tiempo, que es la prueba. */
  async cortar(contexto: Contexto, cuerpo: unknown): Promise<ResultadoCorte> {
    const datos = this.leerCorte(cuerpo);

    // Cortar la plataforma entera afecta a todos los negocios: no basta con
    // poder cortar la propia.
    if (datos.alcance === 'plataforma' && !(await puedeEfectivo(this.db, contexto, 'chatbot:pausar-plataforma'))) {
      throw new ErrorProhibido('No puedes apagar la IA de todos los negocios: solo la de la tuya.');
    }

    // 2.3 /: con código si la MFA está activa; sin ella, solo una administradora y mientras la MFA no sea
    // obligatoria (CasosMfa.segundoFactorParaCorte). Cómo se comprobó va a la auditoría.
    const segundoFactor = await this.mfa.segundoFactorParaCorte(contexto, datos.codigo);

    const cuentaId = datos.alcance === 'plataforma' ? null : exigirCuenta(contexto);
    const inicio = Date.now();

    // Primero la bandera y después las colas: si algo falla a mitad, es mejor
    // que el agente quede marcado como pausado con la cola aún viva que al
    // revés. Lo primero se nota y se corrige; lo segundo pasa inadvertido.
    await this.levantarBandera(cuentaId, datos.alcance, datos.canal, datos.motivo, contexto.actor.id);
    const corte = await this.colas.cortar(COLAS_SALIDA);

    const duracionMs = Date.now() - inicio;
    const corteId = randomUUID();
    await this.db.query(
      `INSERT INTO cortes_agente
         (id, cuenta_id, alcance, canal, motivo, es_simulacro, duracion_ms, colas_detenidas,
          trabajos_descartados, activado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        corteId,
        cuentaId,
        datos.alcance,
        datos.canal,
        datos.motivo,
        datos.esSimulacro,
        duracionMs,
        corte.detenidas,
        corte.descartados,
        contexto.actor.id,
      ],
    );

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: datos.esSimulacro ? 'kill_switch_simulacro' : 'kill_switch_activado',
      recurso: 'agente',
      recursoId: corteId,
      solicitudId: contexto.solicitudId,
      despues: {
        alcance: datos.alcance,
        canal: datos.canal,
        motivo: datos.motivo,
        duracionMs,
        trabajosDescartados: corte.descartados,
        segundoFactor,
      },
    });

    return {
      corteId,
      alcance: datos.alcance,
      canal: datos.canal,
      esSimulacro: datos.esSimulacro,
      colasDetenidas: corte.detenidas,
      trabajosDescartados: corte.descartados,
      duracionMs,
      dentroDelObjetivo: duracionMs <= OBJETIVO_MS,
    };
  }

  /**
   * Reanuda el agente. Exige segundo factor y motivo, igual que cortar:
   * volver a encender el agente tras un incidente es una decisión tan seria
   * como apagarlo.
   */
  async reanudar(contexto: Contexto, corteId: string, cuerpo: unknown): Promise<{ reanudado: true }> {
    const origen = this.objeto(cuerpo);
    const motivo = typeof origen.motivo === 'string' ? origen.motivo.trim() : '';
    if (motivo.length < 10 || motivo.length > 300) {
      throw new ErrorValidacion('Revisa el motivo.', [
        { campo: 'motivo', mensaje: 'Entre 10 y 300 caracteres: explica qué se resolvió.' },
      ]);
    }
    const segundoFactor = await this.mfa.segundoFactorParaCorte(contexto, origen.codigo);

    const corte = await this.db.query<{
      cuenta_id: string | null;
      alcance: string;
      canal: string | null;
    }>(
      `SELECT cuenta_id, alcance, canal FROM cortes_agente
       WHERE id = $1 AND reanudado_en IS NULL`,
      [corteId],
    );
    const fila = corte.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos ese corte activo.');

    // Aislamiento: un corte de otra cuenta no se reanuda desde aquí. El de
    // plataforma exige el permiso global cuando la instalación tiene varias
    // instituciones. Con una sola, ese permiso no existe (`instalacion.ts`):
    // un corte de plataforma que siga activo lo reanuda quien puede cortar el
    // de su institución, porque no alcanza a nadie más y, si no, nadie podría.
    if (fila.cuenta_id !== null && fila.cuenta_id !== contexto.cuentaId) {
      throw new ErrorNoEncontrado('No encontramos ese corte activo.');
    }
    if (
      fila.cuenta_id === null &&
      multicuentaEncendida() &&
      !(await puedeEfectivo(this.db, contexto, 'chatbot:pausar-plataforma'))
    ) {
      throw new ErrorProhibido('No puedes volver a encender la IA de todos los negocios: solo la de la tuya.');
    }

    await this.bajarBandera(fila.cuenta_id, fila.alcance, fila.canal);
    await this.colas.reanudar(COLAS_SALIDA);

    await this.db.query(
      `UPDATE cortes_agente
       SET reanudado_por = $2, reanudado_en = now(), motivo_reanudacion = $3
       WHERE id = $1`,
      [corteId, contexto.actor.id, motivo],
    );

    await this.auditor.registrar({
      cuentaId: fila.cuenta_id,
      actorId: contexto.actor.id,
      accion: 'kill_switch_reanudado',
      recurso: 'agente',
      recursoId: corteId,
      solicitudId: contexto.solicitudId,
      despues: { motivo, segundoFactor },
    });
    return { reanudado: true };
  }

  /**
   * Estado actual: qué está cortado, desde cuándo y quién lo apagó; y, si está encendido, cuándo y quién lo volvió a
   * encender por última vez (la línea de «Supervisión»).
   */
  async estado(contexto: Contexto): Promise<{
    cortesActivos: {
      id: string;
      alcance: string;
      canal: string | null;
      motivo: string;
      esSimulacro: boolean;
      activadoEn: string;
      /** Nombre de quien lo apagó (null si su usuario ya no existe). */
      activadoPor: string | null;
      duracionMs: number | null;
    }[];
    /** El último «Volver a encender»; null si nunca se apagó. */
    ultimoEncendido: { en: string; por: string | null } | null;
    colasPausadas: Record<string, boolean>;
    botPausadoGlobal: boolean;
  }> {
    const cuentaId = contexto.cuentaId;
    const cortes = await this.db.query<{
      id: string;
      alcance: string;
      canal: string | null;
      motivo: string;
      es_simulacro: boolean;
      activado_en: Date;
      activado_por_nombre: string | null;
      duracion_ms: number | null;
    }>(
      `SELECT c.id, c.alcance, c.canal, c.motivo, c.es_simulacro, c.activado_en, c.duracion_ms,
              u.nombre_completo AS activado_por_nombre
       FROM cortes_agente c LEFT JOIN usuarios u ON u.id = c.activado_por
       WHERE c.reanudado_en IS NULL AND (c.cuenta_id = $1 OR c.cuenta_id IS NULL)
       ORDER BY c.activado_en DESC LIMIT 20`,
      [cuentaId],
    );
    const encendido = await this.db.query<{ reanudado_en: Date; reanudado_por_nombre: string | null }>(
      `SELECT c.reanudado_en, u.nombre_completo AS reanudado_por_nombre
       FROM cortes_agente c LEFT JOIN usuarios u ON u.id = c.reanudado_por
       WHERE c.reanudado_en IS NOT NULL AND (c.cuenta_id = $1 OR c.cuenta_id IS NULL)
       ORDER BY c.reanudado_en DESC LIMIT 1`,
      [cuentaId],
    );
    const ultimo = encendido.rows[0];
    const global = await this.db.query<{ bot_pausado_global: boolean }>(
      `SELECT bot_pausado_global FROM ajustes_plataforma WHERE id = 1`,
    );

    return {
      cortesActivos: cortes.rows.map(fila => ({
        id: fila.id,
        alcance: fila.alcance,
        canal: fila.canal,
        motivo: fila.motivo,
        esSimulacro: fila.es_simulacro,
        activadoEn: fila.activado_en.toISOString(),
        activadoPor: fila.activado_por_nombre,
        duracionMs: fila.duracion_ms,
      })),
      ultimoEncendido: ultimo ? { en: ultimo.reanudado_en.toISOString(), por: ultimo.reanudado_por_nombre } : null,
      colasPausadas: await this.colas.pausadas(),
      botPausadoGlobal: global.rows[0]?.bot_pausado_global === true,
    };
  }

  /**
   * Historial de cortes y ensayos. Es lo que se entrega como evidencia de
   * que el kill switch se ensayó antes de producción.
   */
  async historial(contexto: Contexto): Promise<{
    items: {
      id: string;
      alcance: string;
      motivo: string;
      esSimulacro: boolean;
      duracionMs: number | null;
      dentroDelObjetivo: boolean;
      trabajosDescartados: number;
      activadoEn: string;
      reanudadoEn: string | null;
    }[];
    simulacros: number;
    objetivoMs: number;
  }> {
    const cuentaId = contexto.cuentaId;
    const consulta = await this.db.query<{
      id: string;
      alcance: string;
      motivo: string;
      es_simulacro: boolean;
      duracion_ms: number | null;
      trabajos_descartados: number;
      activado_en: Date;
      reanudado_en: Date | null;
    }>(
      `SELECT id, alcance, motivo, es_simulacro, duracion_ms, trabajos_descartados,
              activado_en, reanudado_en
       FROM cortes_agente
       WHERE cuenta_id = $1 OR cuenta_id IS NULL
       ORDER BY activado_en DESC LIMIT 100`,
      [cuentaId],
    );

    const items = consulta.rows.map(fila => ({
      id: fila.id,
      alcance: fila.alcance,
      motivo: fila.motivo,
      esSimulacro: fila.es_simulacro,
      duracionMs: fila.duracion_ms,
      dentroDelObjetivo: (fila.duracion_ms ?? Number.MAX_SAFE_INTEGER) <= OBJETIVO_MS,
      trabajosDescartados: fila.trabajos_descartados,
      activadoEn: fila.activado_en.toISOString(),
      reanudadoEn: fila.reanudado_en ? fila.reanudado_en.toISOString() : null,
    }));

    return {
      items,
      simulacros: items.filter(item => item.esSimulacro).length,
      objetivoMs: OBJETIVO_MS,
    };
  }

  private async levantarBandera(
    cuentaId: string | null,
    alcance: string,
    canal: string | null,
    motivo: string,
    actorId: string,
  ): Promise<void> {
    if (alcance === 'plataforma') {
      await this.db.query(
        `UPDATE ajustes_plataforma SET bot_pausado_global = true, actualizado_por = $1 WHERE id = 1`,
        [actorId],
      );
      return;
    }
    if (alcance === 'canal' && canal && cuentaId) {
      await this.db.query(
        `INSERT INTO canales_pausados (cuenta_id, canal, motivo, pausado_por)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (cuenta_id, canal) DO UPDATE SET motivo = EXCLUDED.motivo, pausado_en = now()`,
        [cuentaId, canal, motivo, actorId],
      );
      return;
    }
    await this.db.query(
      `UPDATE ajustes_cuenta SET bot_pausado = true, actualizado_por = $2 WHERE cuenta_id = $1`,
      [cuentaId, actorId],
    );
  }

  private async bajarBandera(
    cuentaId: string | null,
    alcance: string,
    canal: string | null,
  ): Promise<void> {
    if (alcance === 'plataforma') {
      await this.db.query(`UPDATE ajustes_plataforma SET bot_pausado_global = false WHERE id = 1`);
      return;
    }
    if (alcance === 'canal' && canal && cuentaId) {
      await this.db.query(`DELETE FROM canales_pausados WHERE cuenta_id = $1 AND canal = $2`, [
        cuentaId,
        canal,
      ]);
      return;
    }
    await this.db.query(`UPDATE ajustes_cuenta SET bot_pausado = false WHERE cuenta_id = $1`, [
      cuentaId,
    ]);
  }

  private leerCorte(cuerpo: unknown): {
    alcance: 'cuenta' | 'canal' | 'plataforma';
    canal: string | null;
    motivo: string;
    esSimulacro: boolean;
    codigo: unknown;
  } {
    const origen = this.objeto(cuerpo);
    const alcance = origen.alcance;
    const canal = typeof origen.canal === 'string' && origen.canal ? origen.canal : null;
    const motivo = typeof origen.motivo === 'string' ? origen.motivo.trim() : '';
    const detalles: { campo: string; mensaje: string }[] = [];

    if (alcance !== 'cuenta' && alcance !== 'canal' && alcance !== 'plataforma') {
      detalles.push({ campo: 'alcance', mensaje: 'Usa cuenta, canal o plataforma.' });
    }
    if (alcance === 'canal' && !canal) {
      detalles.push({ campo: 'canal', mensaje: 'Indica qué canal se corta.' });
    }
    // Un corte sin motivo escrito no se puede revisar después, y después es
    // cuando alguien pregunta por qué el agente estuvo caído.
    if (motivo.length < 10 || motivo.length > 300) {
      detalles.push({ campo: 'motivo', mensaje: 'Entre 10 y 300 caracteres: explica qué pasó.' });
    }
    // La confirmación explícita evita el corte accidental: el contrato la pide
    // y aquí es un campo, no un diálogo que el panel podría saltarse.
    if (origen.confirmo !== true) {
      detalles.push({ campo: 'confirmo', mensaje: 'Confirma que quieres apagar la IA.' });
    }
    if (detalles.length > 0) throw new ErrorValidacion('Revisa el corte.', detalles);

    return {
      alcance: alcance as 'cuenta' | 'canal' | 'plataforma',
      canal,
      motivo,
      esSimulacro: origen.esSimulacro === true,
      codigo: origen.codigo,
    };
  }

  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
      throw new ErrorValidacion('El cuerpo debe ser un objeto.', [
        { campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' },
      ]);
    }
    return cuerpo as Record<string, unknown>;
  }
}
