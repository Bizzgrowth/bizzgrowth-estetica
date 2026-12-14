import type { BaseDatos } from '../../nucleo/base-datos';
import type { ConversacionDerivada } from '../crm/conversaciones-derivadas';
import type { PersonaPipeline } from '../pipeline-asesoras/persona-de-conversacion';

/** Lo que se usa del `SincronizadorChatwoot`: las conversaciones que ya leyó (en memoria, sin red). */
export interface FuenteConversaciones {
  todas(): ConversacionDerivada[];
}

type Consultable = Pick<BaseDatos, 'query'>;

/** `lead:<uuid>` o `cliente:<uuid>`. */
export const claveDePersona = (p: PersonaPipeline): string => `${p.tipo}:${p.id}`;

/** La más reciente de dos (por última actividad; a igualdad, la de número mayor). */
function masReciente(a: ConversacionDerivada | undefined, b: ConversacionDerivada | undefined): ConversacionDerivada | undefined {
  if (!a) return b;
  if (!b) return a;
  if (b.ultimaActividad !== a.ultimaActividad) return b.ultimaActividad > a.ultimaActividad ? b : a;
  return b.id > a.id ? b : a;
}

/**
 * la conversación de Chatwoot de cada tarjeta del tablero, para
 * que pulsarla abra esa conversación. La decide el servidor, nunca el
 * navegador, con lo que el CRM ya sabe sin pedir nada a Chatwoot:
 *
 * - las conversaciones que el `SincronizadorChatwoot` tiene en memoria (las de
 *   `CHATWOOT_BANDEJAS_CRM`), con su `identidadHash` (el mismo HMAC del
 *   teléfono que `leads.telefono_hash` y `clientes.telefono_hash`) y su
 *   atributo `ficha_crm` (el enlace a la ficha que pone el agente);
 * - para un cliente, también los teléfonos de los leads que se convirtieron en él.
 *
 * Si hay varias, la de actividad más reciente. Sin ninguna (o con
 * `CRM_LEER_CHATWOOT` apagado), `null`: la tarjeta lleva a la ficha del CRM.
 */
export class ConversacionesDePersonas {
  constructor(
    private readonly db: Consultable,
    private readonly fuente: FuenteConversaciones,
  ) {}

  async deTarjetas(cuentaId: string, personas: readonly PersonaPipeline[]): Promise<Map<string, number>> {
    const salida = new Map<string, number>();
    const conversaciones = this.fuente.todas();
    if (personas.length === 0 || conversaciones.length === 0) return salida;

    const porHash = new Map<string, ConversacionDerivada>();
    const porFicha = new Map<string, ConversacionDerivada>();
    for (const c of conversaciones) {
      if (c.identidadHash) porHash.set(c.identidadHash, masReciente(porHash.get(c.identidadHash), c)!);
      if (c.ficha) {
        const clave = `${c.ficha.tipo}:${c.ficha.id}`;
        porFicha.set(clave, masReciente(porFicha.get(clave), c)!);
      }
    }

    const leads = personas.filter((p) => p.tipo === 'lead').map((p) => p.id);
    const clientes = personas.filter((p) => p.tipo === 'cliente').map((p) => p.id);
    const hashes = new Map<string, string[]>();
    const anotar = (clave: string, hash: string | null) => {
      if (!hash) return;
      hashes.set(clave, [...(hashes.get(clave) ?? []), hash]);
    };
    if (leads.length > 0) {
      const r = await this.db.query<{ id: string; telefono_hash: string | null }>(
        `SELECT id, telefono_hash FROM leads WHERE cuenta_id = $1 AND id = ANY($2::uuid[])`,
        [cuentaId, leads],
      );
      for (const f of r.rows) anotar(`lead:${f.id}`, f.telefono_hash);
    }
    if (clientes.length > 0) {
      const r = await this.db.query<{ id: string; telefono_hash: string | null }>(
        `SELECT id, telefono_hash FROM clientes WHERE cuenta_id = $1 AND id = ANY($2::uuid[])
         UNION ALL
         SELECT cliente_id AS id, telefono_hash FROM leads WHERE cuenta_id = $1 AND cliente_id = ANY($2::uuid[])`,
        [cuentaId, clientes],
      );
      for (const f of r.rows) anotar(`cliente:${f.id}`, f.telefono_hash);
    }

    for (const persona of personas) {
      const clave = claveDePersona(persona);
      let elegida = porFicha.get(clave);
      for (const hash of hashes.get(clave) ?? []) elegida = masReciente(elegida, porHash.get(hash));
      if (elegida) salida.set(clave, elegida.id);
    }
    return salida;
  }
}
