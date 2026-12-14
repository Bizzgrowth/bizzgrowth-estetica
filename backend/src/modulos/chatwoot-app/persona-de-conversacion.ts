import type { BaseDatos } from '../../nucleo/base-datos';

/**
 * La persona del CRM detrás de una conversación de Chatwoot, por el hash de su identidad (`identidadDe` del frente A +
 * `SelladorBusqueda.hash`). Un solo sitio para la regla: la usa la ficha del panel «Contacto» de Chatwoot
 * (`chatwoot-botones/ficha-contacto.ts`); antes también la Ficha CRM de la Dashboard App, quitada.
 *
 * Cliente por teléfono; si no, lead por teléfono, y si el lead ya se convirtió, su cliente. Es el orden de
 * `identificar` en `interno/casos-agente-interno.ts`, sin abrir nada: solo lee.
 */
export interface PersonaDeConversacion {
  tipo: 'cliente' | 'lead';
  id: string;
  /** El lead de la persona (el propio, o del que vino el cliente): de él salen estado, origen y temperatura. */
  leadId: string | null;
}

type Consulta = Pick<BaseDatos, 'query'>;

export async function personaPorHash(db: Consulta, cuentaId: string, hash: string): Promise<PersonaDeConversacion | null> {
  const cliente = await db.query<{ id: string }>(`SELECT id FROM clientes WHERE cuenta_id = $1 AND telefono_hash = $2 LIMIT 1`, [cuentaId, hash]);
  const lead = await db.query<{ id: string; cliente_id: string | null }>(
    `SELECT id, cliente_id FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2 LIMIT 1`,
    [cuentaId, hash],
  );
  const clienteId = cliente.rows[0]?.id ?? lead.rows[0]?.cliente_id ?? null;
  if (clienteId) {
    const suLead = lead.rows[0]?.id ?? (await leadDelCliente(db, cuentaId, clienteId));
    return { tipo: 'cliente', id: clienteId, leadId: suLead };
  }
  const leadId = lead.rows[0]?.id;
  return leadId ? { tipo: 'lead', id: leadId, leadId } : null;
}

async function leadDelCliente(db: Consulta, cuentaId: string, clienteId: string): Promise<string | null> {
  const fila = await db.query<{ id: string }>(`SELECT id FROM leads WHERE cuenta_id = $1 AND cliente_id = $2 ORDER BY creado_en DESC LIMIT 1`, [cuentaId, clienteId]);
  return fila.rows[0]?.id ?? null;
}
