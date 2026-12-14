import { BaseDatos } from '../../nucleo/base-datos';
import type { ConversacionDerivada } from '../crm/conversaciones-derivadas';
import { ORIGENES_A_MANO, esEtapaDeCita } from './embudo-ia';

/**
 * La persona de cada conversación en el CRM: el lead o el cliente de la ficha que enlazó el agente (`ficha_crm`) y
 * los del mismo teléfono (hash), con el cliente del lead convertido (la regla de `PersonaDeConversacion`, sin elegir
 * una sola). De ellas: si alguna tiene los cinco datos y si alguna fue movida a mano a una etapa de cita después de
 * crearse la conversación (con el primer momento en que lo fue). De las columnas cifradas solo se pregunta si están
 * vacías. La usa el Rendimiento de la IA: una sola regla para «movida a una etapa de asesoría».
 */
export async function personasDeCohorte(
  db: Pick<BaseDatos, 'query'>,
  cuentaId: string,
  cohorte: readonly ConversacionDerivada[],
): Promise<{ datosEnFicha: Set<number>; citaEnPipeline: Map<number, number> }> {
  const datosEnFicha = new Set<number>();
  const citaEnPipeline = new Map<number, number>();
  const hashes = [...new Set(cohorte.map(c => c.identidadHash).filter((h): h is string => !!h))];
  const fichaLeads = [...new Set(cohorte.filter(c => c.ficha?.tipo === 'lead').map(c => c.ficha!.id))];
  const fichaClientes = cohorte.filter(c => c.ficha?.tipo === 'cliente').map(c => c.ficha!.id);
  if (hashes.length === 0 && fichaLeads.length === 0 && fichaClientes.length === 0) return { datosEnFicha, citaEnPipeline };

  const completos = (t: string) =>
    `(${t}.nombres_cifrado IS NOT NULL AND ${t}.nombres_cifrado <> '' AND ${t}.primer_apellido_cifrado IS NOT NULL AND ${t}.primer_apellido_cifrado <> ''
      AND ${t}.tipo_documento IS NOT NULL AND ${t}.tipo_documento <> '' AND ${t}.documento_cifrado IS NOT NULL AND ${t}.documento_cifrado <> ''
      AND ${t}.telefono_cifrado IS NOT NULL AND ${t}.telefono_cifrado <> '') AS completos`;
  const leads = await db.query<{ id: string; telefono_hash: string | null; cliente_id: string | null; completos: boolean }>(
    `SELECT l.id, l.telefono_hash, l.cliente_id, ${completos('l')}
     FROM leads l WHERE l.cuenta_id = $1 AND (l.telefono_hash = ANY($2::text[]) OR l.id = ANY($3::uuid[]))`,
    [cuentaId, hashes, fichaLeads],
  );
  const idsClientes = [...new Set([...fichaClientes, ...leads.rows.map(l => l.cliente_id).filter((p): p is string => !!p)])];
  const clientes = await db.query<{ id: string; telefono_hash: string | null; completos: boolean }>(
    `SELECT p.id, p.telefono_hash, ${completos('p')}
     FROM clientes p WHERE p.cuenta_id = $1 AND (p.telefono_hash = ANY($2::text[]) OR p.id = ANY($3::uuid[]))`,
    [cuentaId, hashes, idsClientes],
  );

  // Las personas de cada conversación.
  const deConversacion = new Map<number, { leads: Set<string>; clientes: Set<string> }>();
  for (const c of cohorte) {
    const p = { leads: new Set<string>(), clientes: new Set<string>() };
    if (c.ficha?.tipo === 'lead') p.leads.add(c.ficha.id);
    if (c.ficha?.tipo === 'cliente') p.clientes.add(c.ficha.id);
    for (const l of leads.rows) if ((c.identidadHash && l.telefono_hash === c.identidadHash) || p.leads.has(l.id)) p.leads.add(l.id);
    for (const l of leads.rows) if (p.leads.has(l.id) && l.cliente_id) p.clientes.add(l.cliente_id);
    for (const q of clientes.rows) if (c.identidadHash && q.telefono_hash === c.identidadHash) p.clientes.add(q.id);
    deConversacion.set(c.id, p);
  }
  const leadCompleto = new Set(leads.rows.filter(l => l.completos === true).map(l => l.id));
  const clienteCompleto = new Set(clientes.rows.filter(q => q.completos === true).map(q => q.id));
  for (const [id, p] of deConversacion) {
    if ([...p.leads].some(l => leadCompleto.has(l)) || [...p.clientes].some(q => clienteCompleto.has(q))) datosEnFicha.add(id);
  }

  const todosLeads = [...new Set([...deConversacion.values()].flatMap(p => [...p.leads]))];
  const todosClientes = [...new Set([...deConversacion.values()].flatMap(p => [...p.clientes]))];
  if (todosLeads.length === 0 && todosClientes.length === 0) return { datosEnFicha, citaEnPipeline };
  const masVieja = Math.min(...cohorte.map(c => c.creadaEn));
  const movimientos = await db.query<{ lead_id: string | null; cliente_id: string | null; destino: string; actual: string | null; movido_en: Date | string }>(
    `SELECT m.lead_id, m.cliente_id, m.etapa_destino_nombre AS destino, e.nombre AS actual, m.movido_en
     FROM pipeline_movimientos m LEFT JOIN pipeline_etapas e ON e.id = m.etapa_destino_id
     WHERE m.cuenta_id = $1 AND m.origen = ANY($2::text[]) AND m.movido_en >= $3
       AND (m.lead_id = ANY($4::uuid[]) OR m.cliente_id = ANY($5::uuid[]))`,
    [cuentaId, [...ORIGENES_A_MANO], new Date(masVieja).toISOString(), todosLeads, todosClientes],
  );
  const aCita = movimientos.rows.filter(m => esEtapaDeCita(m.destino) || esEtapaDeCita(m.actual));
  for (const c of cohorte) {
    const p = deConversacion.get(c.id)!;
    const momentos = aCita
      .filter(m => (m.lead_id && p.leads.has(m.lead_id)) || (m.cliente_id && p.clientes.has(m.cliente_id)))
      .map(m => new Date(m.movido_en).getTime())
      .filter(t => t >= c.creadaEn);
    if (momentos.length > 0) citaEnPipeline.set(c.id, Math.min(...momentos));
  }
  return { datosEnFicha, citaEnPipeline };
}
