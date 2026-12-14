import { Inject, Injectable } from '@nestjs/common';
import {
  MAX_DESTINATARIOS_AVISOS,
  leerDestinatariosAvisos,
  type AvisosParaServidor,
  type GrupoAvisos,
  type VistaAvisosPlataforma,
} from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorValidacion } from '../../nucleo/errores-http';
import { objeto } from './casos-conectores';

/** La tabla de cada grupo: una sola fila (`id = 1`) con la misma forma. */
const TABLA: Readonly<Record<GrupoAvisos, string>> = { plataforma: 'avisos_plataforma', marketing: 'avisos_marketing' };

/**
 * Las dos listas de correos de «Conexiones», con las mismas reglas:
 *  · `plataforma` (162): a quién le llegan los correos del monitoreo del servidor cuando algo falla. El script del
 *    servidor la lee por la ruta interna del respaldo (`/api/interno/respaldo/avisos-destinatarios`).
 *  · `marketing` (168): a quién le llega el correo cuando alguien apaga el envío a Meta, con el motivo
 *    (`AvisosMarketing`).
 * Un solo dueño de cada lista: su fila de «Conexiones» (`/api/conexiones/avisos-plataforma` y `…/avisos-marketing`) la lee
 * y la cambia.
 *
 * Una sola fila por grupo (`id = 1`). Lista vacía: no le llega aviso a nadie (se permite y la vista lo dice).
 * La auditoría (`avisos_<grupo>_cambiados`) no guarda los correos: cuántos había, cuántos hay y los dominios.
 */
@Injectable()
export class CasosAvisosPlataforma {
  constructor(
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  async vista(grupo: GrupoAvisos = 'plataforma'): Promise<VistaAvisosPlataforma> {
    const fila = await this.leer(grupo);
    return {
      destinatarios: fila?.destinatarios ?? [],
      actualizadoEn: fila?.actualizadoEn ?? null,
      actualizadoPor: fila?.actualizadoPor ?? null,
      maximo: MAX_DESTINATARIOS_AVISOS,
    };
  }

  async guardar(contexto: Contexto, cuerpo: unknown, grupo: GrupoAvisos = 'plataforma'): Promise<VistaAvisosPlataforma> {
    const lectura = leerDestinatariosAvisos(objeto(cuerpo)['destinatarios']);
    if (!lectura.ok) throw new ErrorValidacion(lectura.motivo, [{ campo: 'destinatarios', mensaje: lectura.motivo }]);
    const antes = (await this.leer(grupo))?.destinatarios ?? [];
    await this.db.query(
      `INSERT INTO ${TABLA[grupo]} (id, destinatarios, actualizado_por, actualizado_en) VALUES (1, $1::text[], $2, now())
       ON CONFLICT (id) DO UPDATE SET destinatarios = EXCLUDED.destinatarios, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
      [lectura.destinatarios, contexto.actor.id],
    );
    await this.auditor.registrar({
      cuentaId: contexto.cuentaId,
      actorId: contexto.actor.id,
      accion: `avisos_${grupo}_cambiados`,
      recurso: TABLA[grupo],
      recursoId: null,
      antes: resumen(antes),
      despues: resumen(lectura.destinatarios),
      solicitudId: contexto.solicitudId,
    });
    return this.vista(grupo);
  }

  /** Para el script del monitoreo del servidor: exactamente `{ destinatarios, actualizadoEn }`. */
  async paraElServidor(): Promise<AvisosParaServidor> {
    const fila = await this.leer();
    return { destinatarios: fila?.destinatarios ?? [], actualizadoEn: fila?.actualizadoEn ?? null };
  }

  private async leer(grupo: GrupoAvisos = 'plataforma'): Promise<{ destinatarios: string[]; actualizadoEn: string; actualizadoPor: string | null } | null> {
    const r = await this.db.query<{ destinatarios: string[] | string; actualizado_en: Date | string; actualizado_por: string | null }>(
      `SELECT a.destinatarios, a.actualizado_en, u.nombre_completo AS actualizado_por
         FROM ${TABLA[grupo]} a LEFT JOIN usuarios u ON u.id = a.actualizado_por WHERE a.id = 1`,
    );
    const f = r.rows[0];
    if (!f) return null;
    return {
      destinatarios: Array.isArray(f.destinatarios) ? f.destinatarios : [],
      actualizadoEn: (f.actualizado_en instanceof Date ? f.actualizado_en : new Date(String(f.actualizado_en))).toISOString(),
      actualizadoPor: f.actualizado_por ?? null,
    };
  }
}

/** Sin los correos: cuántos y los dominios (sin repetir, en orden). */
function resumen(lista: readonly string[]): { cuantos: number; dominios: string[] } {
  return { cuantos: lista.length, dominios: [...new Set(lista.map(c => c.slice(c.lastIndexOf('@') + 1)))].sort() };
}
