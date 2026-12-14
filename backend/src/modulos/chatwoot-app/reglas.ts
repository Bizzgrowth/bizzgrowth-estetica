import { ErrorValidacion } from '../../nucleo/errores-http';

/**
 * Regla pura de las páginas y paneles del CRM dentro de Chatwoot. Nació con la
 * Ficha CRM (Dashboard App), que se quitó; la siguen usando el
 * pipeline de las asesoras y los botones del panel.
 *
 * La identidad de la persona NO se define aquí: se usa `identidadDe` del
 * frente A (`crm/conversaciones-derivadas.ts`), que repite la regla con la que
 * el CRM abre el lead cuando el agente pregunta (`interno/casos-agente-interno.ts`,
 * `identificar`: `telefono || chatwoot:<id>`). La prueba de paridad de
 * `test/consulta-chatwoot.test.ts` comprueba que las dos encuentran a la misma persona.
 */

/**
 * El id de conversación que manda el iframe es el `display_id` de Chatwoot
 * (`conversation.id` del contexto, v4.17.1 `_conversation.json.jbuilder:29`).
 * Solo dígitos: va a una URL de la API de Chatwoot y no puede llevar `/`, `?`
 * ni `..`.
 */
export function validarConversacionId(valor: unknown): number {
  const texto = typeof valor === 'string' || typeof valor === 'number' ? String(valor).trim() : '';
  if (!/^[1-9]\d{0,9}$/.test(texto)) {
    throw new ErrorValidacion('Conversación de Chatwoot inválida.', [{ campo: 'conversacion', mensaje: 'Debe ser el número de la conversación.' }]);
  }
  return Number(texto);
}
