import { Inject, Injectable } from '@nestjs/common';
import type { TipoPersonaPipeline } from '../../comun/contratos';
import { BaseDatos } from '../../nucleo/base-datos';
import { SelladorBusqueda } from '../../nucleo/cifrador';
import { ConsultaChatwoot } from '../chatwoot-app/consulta-chatwoot';
import { validarConversacionId } from '../chatwoot-app/reglas';
import { identidadDe, type ConversacionDerivada } from '../crm/conversaciones-derivadas';

export interface PersonaPipeline {
  tipo: TipoPersonaPipeline;
  id: string;
}

/**
 * La conversación más reciente de una persona entre las que lee el CRM: la que tiene su ficha o, si no, la de su
 * teléfono (`telefonoHash`, el mismo HMAC de `identidadHash`). `null` si no tiene ninguna. Pura.
 */
export function conversacionMasReciente(
  conversaciones: readonly ConversacionDerivada[],
  persona: PersonaPipeline,
  telefonoHash: string | null,
): ConversacionDerivada | null {
  const id = persona.id.toLowerCase();
  const candidatas = conversaciones
    .filter(c => (c.ficha?.tipo === persona.tipo && c.ficha.id === id) || (telefonoHash !== null && c.identidadHash === telefonoHash))
    .sort((a, b) => b.ultimaActividad - a.ultimaActividad);
  return candidatas[0] ?? null;
}

/**
 * La persona de una conversación de Chatwoot, resuelta en el servidor.
 *
 * Del navegador solo se acepta el número de la conversación
 * (`validarConversacionId`, `chatwoot-app/reglas.ts`): el contexto que Chatwoot manda
 * al iframe por `postMessage` no va firmado. La conversación se lee de
 * Chatwoot con el token del CRM (`ConsultaChatwoot`), la
 * identidad sale de `identidadDe` (frente A) y la persona, de la base del CRM.
 *
 * La búsqueda repite la regla de `personaPorHash`
 * (`modulos/chatwoot-app/persona-de-conversacion.ts`, la del panel «Contacto»):
 * cliente por teléfono; si no, lead por teléfono, y si el lead ya se
 * convirtió, su cliente. La prueba de paridad de
 * `test/pipeline-asesoras-chatwoot.test.ts` comprueba que las dos encuentran
 * a la misma persona.
 */
@Injectable()
export class PersonaDeConversacion {
  constructor(
    @Inject(BaseDatos) private readonly db: BaseDatos,
    @Inject(SelladorBusqueda) private readonly sellador: SelladorBusqueda,
    @Inject(ConsultaChatwoot) private readonly chatwoot: ConsultaChatwoot,
  ) {}

  async resolver(cuentaId: string, conversacionCruda: unknown): Promise<{ conversacionId: number; persona: PersonaPipeline | null }> {
    const conversacionId = validarConversacionId(conversacionCruda);
    const conversacion = await this.chatwoot.conversacion(conversacionId);
    const identidad = identidadDe(conversacion);
    const persona = identidad ? await this.buscar(cuentaId, this.sellador.hash(identidad)) : null;
    return { conversacionId, persona };
  }

  private async buscar(cuentaId: string, hash: string): Promise<PersonaPipeline | null> {
    const cliente = await this.db.query<{ id: string }>(
      `SELECT id FROM clientes WHERE cuenta_id = $1 AND telefono_hash = $2 LIMIT 1`,
      [cuentaId, hash],
    );
    const lead = await this.db.query<{ id: string; cliente_id: string | null }>(
      `SELECT id, cliente_id FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2 LIMIT 1`,
      [cuentaId, hash],
    );
    const clienteId = cliente.rows[0]?.id ?? lead.rows[0]?.cliente_id ?? null;
    if (clienteId) return { tipo: 'cliente', id: clienteId };
    const leadId = lead.rows[0]?.id;
    return leadId ? { tipo: 'lead', id: leadId } : null;
  }
}
