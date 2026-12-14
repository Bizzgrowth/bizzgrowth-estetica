import type { Contexto } from '../../nucleo/contexto';

/**
 * Lo que «Enviar por chat» del panel usa de las conversaciones (`CasosConversaciones.esDeLaPersona`): si la conversación
 * elegida es de la persona elegida, con la persona visible para quien envía. Va por un símbolo para que Documentos no
 * importe el módulo de conversaciones.
 */
export const CONVERSACIONES_PERSONA = Symbol('ConversacionesPersona');

export interface PuertoConversacionesPersona {
  esDeLaPersona(contexto: Contexto, tipo: 'lead' | 'cliente', id: string, conversacionId: number): Promise<boolean>;
}
