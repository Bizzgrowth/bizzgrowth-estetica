import type { TonoAgente } from './modelo';

/**
 * Contrato entre agente-ia y la API interna del CRM (ADR-018).
 *
 * Vive aquí, en el paquete compartido, para que los dos servicios compilen
 * contra la misma definición: si una parte cambia un campo, la otra deja de
 * compilar en vez de fallar en producción con un `undefined`.
 *
 * Minimización: el agente recibe lo que necesita para un turno y nada más. Del
 * cliente, solo el nombre con el que se le saluda; los precios, solo para
 * que la guarda pueda detectar una fuga, nunca para decirlos.
 */

/** POST /api/interno/agente/contexto — quién escribe y con qué reglas se le responde. */
export interface PeticionContextoAgente {
  /** Teléfono tal como lo da Chatwoot (`+57…`). Puede faltar en IG/FB. */
  telefono: string | null;
  /** Id del contacto en Chatwoot: identifica a quien no trae teléfono. */
  chatwootContactoId: string | null;
  /** Nombre que muestra Chatwoot; se usa si hay que abrir un lead. */
  nombre: string | null;
  /** Id de la conversación en Chatwoot (display_id), para la auditoría. */
  chatwootConversacionId: string;
  /**
   * CIERRE-FINAL A-03 (kill switch por canal): id de la bandeja de Chatwoot del mensaje (4 = WhatsApp de producción,
   * 5 = pruebas). Opcional para no romper a un agente anterior: sin él, el CRM aplica solo el corte global.
   */
  bandejaId?: string | null;
  /**
   * la red del mensaje directo (`instagram` o `facebook`, del `channel` de la conversación en
   * Chatwoot). Con ella, el lead que se abre nace con ese origen. Sin ella (WhatsApp, o un agente anterior), como siempre.
   */
  canal?: 'instagram' | 'facebook' | null;
}

export interface ServicioParaAgente {
  nombre: string;
  descripcionPublica: string;
  /** Solo para la guarda de precios. El agente nunca lo dice. */
  precioReferenciaCop: number;
}

export interface ContextoAgente {
  cuentaId: string;
  /**
   * Quien escribe. `tipo`: `cliente` si está en «Clientes» del CRM por su celular, o si su lead ya pasó a
   * cliente (`leads.cliente_id`); si no, `lead`. Es el dato que usan el agente y las promociones por público; lo que la
   * persona diga en el chat («soy cliente») no lo cambia.
   */
  persona: {
    tipo: 'cliente' | 'lead';
    id: string;
    nombre: string | null;
    nueva: boolean;
    /**
     * el CRM ya tiene un celular de esta persona (el de WhatsApp o uno que dio por Instagram o Facebook). Solo va
     * en `false` cuando se sabe que no lo tiene (quien escribe por DM sin haberlo dado): el agente se lo pide para agendar.
     */
    conCelular?: boolean;
  };
  /** Si el cliente asistió a una cita dentro del umbral de recurrencia. */
  recurrente: boolean;
  ajustes: {
    tono: TonoAgente;
    costoAsesoriaCop: number;
    textoIdentificacion: string;
  };
  servicios: ServicioParaAgente[];
  /** Nombre visible del profesional referente, si lo hay. */
  referente: string | null;
  /**
   * Banderas del corte (kill switch). Si alguna está en `true` el agente no
   * responde y pasa la conversación a personas.
   */
  pausa: { global: boolean; cuenta: boolean; canal: boolean };
}

/** POST /api/interno/agente/consentimientos — la autorización de datos cambió. */
export interface PeticionConsentimiento {
  persona: { tipo: 'cliente' | 'lead'; id: string };
  estado: 'aceptado' | 'rechazado';
  chatwootConversacionId: string;
  chatwootMensajeId: string;
}

/**
 * POST /api/interno/agente/leads/:id/primera-respuesta — una persona del
 * equipo respondió por primera vez en Chatwoot. Sustituye al clic manual de
 * «respondido»: el SLA de leads se mide con la hora real del mensaje.
 */
export interface PeticionPrimeraRespuesta {
  /** `created_at` del mensaje en Chatwoot, en ISO 8601. */
  respondidoEn: string;
  chatwootConversacionId: string;
  chatwootMensajeId: string;
}

/** POST /api/interno/agente/clientes/:id/referente — el cliente pidió al referente. */
export interface RespuestaReferente {
  actualizado: boolean;
}
