import type { Consultable } from './repositorio-ia';
import { profesionalVigente } from '../agenda/ficha-profesional';

/**
 * Una sola consulta de profesionales para el módulo de IA. El panel («Profesionales y
 * catálogo»), la herramienta del agente (`ia/profesionales`) y el conteo del resumen la usan; así las tres listas
 * son la misma. Solo cuenta a quien el agente puede ofrecer: profesional con usuario activo, y de sus
 * servicios solo los activos, no de demostración y con asignación activa.
 */
export interface ProfesionalIaFila {
  id: string;
  nombre: string;
  especialidades: string[];
  esReferente: boolean;
  servicios: { id: string; nombre: string; prioridad: number }[];
  bloqueos: number;
}

// vigente según la agenda (desactivado no; con usuario, que esté activo; sin usuario, también cuenta).
const DEL_AGENTE = `FROM profesionales e
        WHERE e.cuenta_id = $1 AND ${profesionalVigente('e')}`;

export async function consultarProfesionalesIa(db: Consultable, cuentaId: string): Promise<ProfesionalIaFila[]> {
  const r = await db.query<{ id: string; nombre: string; especialidades: string[] | null; es_referente: boolean; servicios: { id: string; nombre: string; prioridad: number }[] | null; bloqueos: number }>(
    `SELECT e.id, e.nombre_visible AS nombre, e.especialidades, e.es_referente,
            (SELECT json_agg(json_build_object('id', p.id, 'nombre', p.nombre, 'prioridad', m.prioridad) ORDER BY m.prioridad, p.nombre)
               FROM matriz_routing m JOIN servicios p ON p.id = m.servicio_id
              WHERE m.profesional_id = e.id AND m.activo AND p.activo AND NOT p.es_demo) AS servicios,
            (SELECT count(*)::int FROM bloqueos_profesional b WHERE b.profesional_id = e.id) AS bloqueos
       ${DEL_AGENTE}
      ORDER BY e.es_referente DESC, e.nombre_visible`,
    [cuentaId],
  );
  return r.rows.map(f => ({
    id: f.id,
    nombre: f.nombre,
    especialidades: f.especialidades ?? [],
    esReferente: f.es_referente,
    servicios: f.servicios ?? [],
    bloqueos: Number(f.bloqueos ?? 0),
  }));
}

export async function contarProfesionalesIa(db: Consultable, cuentaId: string): Promise<number> {
  const r = await db.query<{ n: number }>(`SELECT count(*)::int AS n ${DEL_AGENTE}`, [cuentaId]);
  return Number(r.rows[0]?.n ?? 0);
}
