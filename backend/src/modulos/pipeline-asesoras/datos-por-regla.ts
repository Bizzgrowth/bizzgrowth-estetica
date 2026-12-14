import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import { NOMBRE_VALOR_DATO_REGLA, PERSONA_DATO_REGLA, VALORES_DATO_REGLA, type CampoDatoRegla, type NivelLead } from '../../comun/contratos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { SQL_PERSONA_DE_LA_NEGOCIO } from '../crm/asesora-del-lead';
import type { PersonaPipeline } from './persona-de-conversacion';

type Consultable = Pick<BaseDatos, 'query'>;

/** Lo que pasó: hecho (con el detalle para el registro) o no se hizo (con el motivo, sin error). */
export type ResultadoDato = { resultado: 'hecho'; detalle: string } | { resultado: 'no'; motivo: string };

/** Leads abiertos a cargo de cada persona: los sin convertir, sin perder y que no son de demostración. */
const SQL_CARGA = `(SELECT count(*)::int FROM leads l
   WHERE l.cuenta_id = u.cuenta_id AND l.asignado_a = u.id AND l.cliente_id IS NULL AND NOT l.es_demo
     AND l.estado NOT IN ('convertido', 'perdido'))`;

/**
 * Las personas activas de un equipo del CRM, de la que menos leads abiertos tiene hoy a la que más (a igualdad, por
 * nombre). Es el orden en que «Asignar a quien menos leads tenga del equipo» las prueba.
 */
export async function candidatasDeEquipo(db: Consultable, cuentaId: string, equipoId: string): Promise<string[]> {
  const r = await db.query<{ id: string }>(
    `SELECT u.id FROM equipo_miembros m
     JOIN equipos e ON e.id = m.equipo_id AND e.cuenta_id = m.cuenta_id AND e.activo
     JOIN usuarios u ON u.id = m.usuario_id
     WHERE m.cuenta_id = $1 AND m.equipo_id = $2 AND ${SQL_PERSONA_DE_LA_NEGOCIO}
     ORDER BY ${SQL_CARGA}, lower(u.nombre_completo), u.id`,
    [cuentaId, equipoId],
  );
  return r.rows.map(f => String(f.id).toLowerCase());
}

/** La asesora de la persona: la del lead; de un cliente, la del lead del que vino (la más reciente). Solo si sigue activa. */
export async function asesoraDe(db: Consultable, cuentaId: string, persona: PersonaPipeline): Promise<{ id: string; nombre: string } | null> {
  const r = await db.query<{ id: string; nombre_completo: string }>(
    `SELECT u.id, u.nombre_completo FROM leads l JOIN usuarios u ON u.id = l.asignado_a
     WHERE l.cuenta_id = $1 AND ${persona.tipo === 'lead' ? 'l.id' : 'l.cliente_id'} = $2 AND ${SQL_PERSONA_DE_LA_NEGOCIO}
     ORDER BY l.creado_en DESC LIMIT 1`,
    [cuentaId, persona.id],
  );
  const f = r.rows[0];
  return f ? { id: String(f.id), nombre: f.nombre_completo } : null;
}

const nombreValor = (v: string) => NOMBRE_VALOR_DATO_REGLA[v] ?? v;

/**
 * «Cambiar un dato» desde una regla, solo con la lista blanca de `CAMPOS_DATO_REGLA` (quitar una etiqueta va por
 * Chatwoot en el motor). Cada cambio queda en la auditoría sin actor (lo hizo la regla), con el valor de antes y el de
 * después. Lo que la persona decidió sobre sí misma no se toca: un cliente que pidió que no se le escriba conserva su
 * trato y su estado.
 */
@Injectable()
export class DatosPorRegla {
  constructor(
    @Inject(BaseDatos) private readonly db: Consultable,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
  ) {}

  async aplicar(cuentaId: string, persona: PersonaPipeline, campo: Exclude<CampoDatoRegla, 'quitar_etiqueta'>, valor: string, regla: { id: string; nombre: string }): Promise<ResultadoDato> {
    const para = PERSONA_DATO_REGLA[campo];
    if (para !== 'ambos' && para !== persona.tipo) {
      return { resultado: 'no', motivo: para === 'lead' ? 'Es cliente: ese dato es de los leads.' : 'Es lead: ese dato es de los clientes.' };
    }
    if (!VALORES_DATO_REGLA[campo].includes(valor)) return { resultado: 'no', motivo: 'Ese valor ya no se admite: cambia la regla.' };
    switch (campo) {
      case 'temperatura':
        return this.temperatura(cuentaId, persona.id, valor as NivelLead, regla);
      case 'estado_lead':
        return this.columna(cuentaId, persona, 'estado', valor, regla, `SELECT estado AS v, cliente_id IS NOT NULL OR estado = 'convertido' AS bloqueo FROM leads WHERE id = $1 AND cuenta_id = $2`, 'Ya es cliente: su estado de lead no se cambia.');
      case 'estado_cliente':
        return this.columna(cuentaId, persona, 'estado', valor, regla, `SELECT estado AS v, estado = 'no_contactar' OR anonimizada_en IS NOT NULL AS bloqueo FROM clientes WHERE id = $1 AND cuenta_id = $2`, 'Pidió que no la contacten: su estado no lo cambia una regla.');
      case 'trato':
        return this.columna(cuentaId, persona, 'modo_comunicacion', valor, regla, `SELECT modo_comunicacion AS v, modo_comunicacion = 'no_escribir' OR anonimizada_en IS NOT NULL AS bloqueo FROM clientes WHERE id = $1 AND cuenta_id = $2`, 'Pidió que no se le escriba: su trato no lo cambia una regla.');
    }
  }

  /** La temperatura queda fija como si la pusiera una persona («puesta por la regla …»); el recálculo no la pisa. */
  private async temperatura(cuentaId: string, leadId: string, nivel: NivelLead, regla: { id: string; nombre: string }): Promise<ResultadoDato> {
    const r = await this.db.query<{ nivel: NivelLead | null; nivel_fijado: NivelLead | null; score: number | null; es_demo: boolean; cliente_id: string | null }>(
      `SELECT s.nivel, s.nivel_fijado, s.score, l.es_demo, l.cliente_id FROM leads l LEFT JOIN lead_scores s ON s.lead_id = l.id WHERE l.id = $1 AND l.cuenta_id = $2`,
      [leadId, cuentaId],
    );
    const f = r.rows[0];
    if (!f) return { resultado: 'no', motivo: 'No encontramos el lead.' };
    if (f.cliente_id) return { resultado: 'no', motivo: 'Ya es cliente: la temperatura es de los leads.' };
    if (f.nivel === nivel && f.nivel_fijado === nivel) return { resultado: 'no', motivo: `Ya estaba ${nombreValor(nivel).toLowerCase()}.` };
    await this.db.query(
      `INSERT INTO lead_scores (lead_id, cuenta_id, score, nivel, detalle, es_demo, nivel_fijado, fijado_por_nombre, fijado_por_usuario_id, fijado_vista, fijado_en)
       VALUES ($1, $2, $3, $4, '[]'::jsonb, $5, $4, $6, NULL, 'panel_crm', now())
       ON CONFLICT (lead_id) DO UPDATE SET nivel = EXCLUDED.nivel, calculado_en = now(), nivel_fijado = EXCLUDED.nivel,
         fijado_por_nombre = EXCLUDED.fijado_por_nombre, fijado_por_usuario_id = NULL, fijado_por_chatwoot_id = NULL,
         fijado_vista = 'panel_crm', fijado_en = now()`,
      [leadId, cuentaId, f.score ?? 0, nivel, f.es_demo === true, `Regla «${regla.nombre}»`.slice(0, 120)],
    );
    await this.auditar(cuentaId, 'lead', leadId, 'temperatura', f.nivel, nivel, regla);
    return { resultado: 'hecho', detalle: `La temperatura quedó en ${nombreValor(nivel).toLowerCase()}.` };
  }

  private async columna(
    cuentaId: string,
    persona: PersonaPipeline,
    columna: 'estado' | 'modo_comunicacion',
    valor: string,
    regla: { id: string; nombre: string },
    consulta: string,
    motivoBloqueo: string,
  ): Promise<ResultadoDato> {
    const r = await this.db.query<{ v: string; bloqueo: boolean }>(consulta, [persona.id, cuentaId]);
    const f = r.rows[0];
    if (!f) return { resultado: 'no', motivo: 'No encontramos a la persona.' };
    if (f.bloqueo) return { resultado: 'no', motivo: motivoBloqueo };
    if (f.v === valor) return { resultado: 'no', motivo: `Ya estaba en «${nombreValor(valor)}».` };
    const tabla = persona.tipo === 'lead' ? 'leads' : 'clientes';
    await this.db.query(`UPDATE ${tabla} SET ${columna} = $3, actualizado_en = now() WHERE id = $1 AND cuenta_id = $2`, [persona.id, cuentaId, valor]);
    await this.auditar(cuentaId, persona.tipo, persona.id, columna === 'estado' ? 'estado' : 'trato', f.v, valor, regla);
    return { resultado: 'hecho', detalle: `Quedó en «${nombreValor(valor)}».` };
  }

  private auditar(cuentaId: string, recurso: 'lead' | 'cliente', id: string, dato: string, antes: string | null, despues: string, regla: { id: string; nombre: string }): Promise<void> {
    return this.auditor.registrar({
      cuentaId,
      actorId: null,
      accion: 'dato_cambiado_por_regla',
      recurso,
      recursoId: id,
      solicitudId: randomUUID(),
      antes: { dato, valor: antes },
      despues: { dato, valor: despues, disparadorId: regla.id },
    });
  }
}
