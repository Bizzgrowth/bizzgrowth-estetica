/*
 * S2b · Agente revisor. Lo que usan el cerebro con herramientas (`src/cerebro/`) y el camino
 * actual (`src/llm/agente-llm.ts`, a través de `src/llm/validador.ts`):
 *  · `revisarAntesDeEnviar(entrada, modelo, plazo)`: el veredicto sobre una candidata (o `null` sin veredicto);
 *  · `bucleDeRevision(generar, revisar, opciones)`: generar → revisar → corregir (máximo 2) → respuesta segura, con
 *    la comprobación de mensajes nuevos;
 *  · `correccionParaElAgente(veredicto)`: el mensaje de sistema para regenerar;
 *  · `vigiaDeMensajesNuevos(rafaga, conversacionId, desdeId)`: el enganche con la ráfaga de `src/turnos/`;
 *  · `revisorParaElCerebro(modelo)`: el `PuertoRevisor` que espera `src/cerebro/cerebro.ts` (su bucle ya hace las 2
 *    correcciones y la respuesta que sigue).
 */
export * from './tipos';
export { tramosDeLaConversacion, conMensajesNuevos } from './tramos';
export { Marcadores, aMarcadoresGenericos, numeroDeEdad, NO_SON_NOMBRES, noEsNombre, MARCADOR_NUMERADO } from './marcadores';
export { prepararVista, faltanSegunElTexto, type VistaRevisor, type VistaPreparada } from './vista';
export { comprobaciones, INTENTO_DE_CAMBIAR_REGLAS, type Hallazgo } from './comprobaciones';
export {
  revisarAntesDeEnviar,
  correccionParaElAgente,
  leerVeredictoRevisor,
  mensajesRevisor,
  datosCorregidosValidos,
  INSTRUCCIONES_REVISOR,
  PLAZO_REVISOR_MS,
  MAX_TOKENS_REVISOR,
  type OpcionesRevision,
} from './revisor';
export * from './bucle';
export { mensajesNuevosDesde, vigiaDeMensajesNuevos } from './rafaga';
export { revisorParaElCerebro, entradaDesdeMaterialDelCerebro, estadoDesdeBloqueDelCerebro } from './cerebro';
