/**
 * T2 (fase T): la configuración de la protección contra el abuso (`src/abuso`). Todo por variables de
 * entorno con valores por defecto pensados para que un cliente real nunca los alcance:
 *  · hoy, una conversación media gasta unas 17,5 llamadas al modelo (R7); el tope por conversación es ~8 veces eso;
 *  · un cliente que agenda manda 10–25 mensajes en total, no en 10 minutos.
 * Un valor que no es un entero positivo no hace fallar el arranque: se usa el de por defecto y queda un aviso.
 * Pura salvo el aviso.
 */
export interface ConfiguracionAbuso {
  /** `ABUSO_PROTECCION` (`encendido` por defecto; `apagado`: el turno sigue exactamente como antes). */
  activo: boolean;
  /** `ABUSO_VENTANA_MIN`: la ventana de los límites de mensajes y de la repetición, en minutos. */
  ventanaMin: number;
  /** `ABUSO_MENSAJES_CONVERSACION`: mensajes de una conversación en la ventana antes de pedir que escriba en uno solo. */
  mensajesConversacion: number;
  /** `ABUSO_MENSAJES_CONTACTO`: lo mismo para un contacto (todas sus conversaciones juntas). */
  mensajesContacto: number;
  /** `ABUSO_LLAMADAS_CONVERSACION_DIA`: llamadas al modelo de una conversación en 24 h; después responde el motor sin modelo. */
  llamadasConversacionDia: number;
  /** `ABUSO_LLAMADAS_CONTACTO_DIA`: lo mismo para un contacto. */
  llamadasContactoDia: number;
  /** `ABUSO_INTENTOS`: intentos de abuso (fuera de tema, manipulación, relleno) que abren la pausa sin modelo. */
  intentos: number;
  /** `ABUSO_VENTANA_INTENTOS_MIN`: en cuántos minutos se cuentan esos intentos. */
  ventanaIntentosMin: number;
  /** `ABUSO_PAUSA_MIN`: minutos sin llamar al modelo para ese contacto tras los intentos (lo protegido sigue). */
  pausaMin: number;
  /** `ABUSO_REPETICIONES`: el mismo mensaje (o casi) estas veces en la ventana es repetición. */
  repeticiones: number;
  /** `ABUSO_CARACTERES_MENSAJE`: un mensaje más largo que esto y sin tema del negocio no va al modelo. */
  caracteresMensaje: number;
}

export const ABUSO_POR_DEFECTO: Readonly<ConfiguracionAbuso> = Object.freeze({
  activo: true,
  ventanaMin: 10,
  mensajesConversacion: 30,
  mensajesContacto: 40,
  llamadasConversacionDia: 150,
  llamadasContactoDia: 200,
  intentos: 3,
  ventanaIntentosMin: 30,
  pausaMin: 30,
  repeticiones: 3,
  caracteresMensaje: 1500,
});

/** Las variables, con el campo que llenan (para el aviso y para quien documente). */
export const VARIABLES_ABUSO: Readonly<Record<Exclude<keyof ConfiguracionAbuso, 'activo'>, string>> = Object.freeze({
  ventanaMin: 'ABUSO_VENTANA_MIN',
  mensajesConversacion: 'ABUSO_MENSAJES_CONVERSACION',
  mensajesContacto: 'ABUSO_MENSAJES_CONTACTO',
  llamadasConversacionDia: 'ABUSO_LLAMADAS_CONVERSACION_DIA',
  llamadasContactoDia: 'ABUSO_LLAMADAS_CONTACTO_DIA',
  intentos: 'ABUSO_INTENTOS',
  ventanaIntentosMin: 'ABUSO_VENTANA_INTENTOS_MIN',
  pausaMin: 'ABUSO_PAUSA_MIN',
  repeticiones: 'ABUSO_REPETICIONES',
  caracteresMensaje: 'ABUSO_CARACTERES_MENSAJE',
});
export const VARIABLE_PROTECCION = 'ABUSO_PROTECCION';

const APAGADO = new Set(['apagado', 'off', 'no', 'false', '0']);
const ENCENDIDO = new Set(['', 'encendido', 'on', 'si', 'sí', 'true', '1']);

/** La configuración desde el entorno. `avisar` recibe un texto por cada variable con un valor que no sirve. */
export function configuracionAbuso(env: Record<string, string | undefined>, avisar: (texto: string) => void = () => undefined): ConfiguracionAbuso {
  const proteccion = (env[VARIABLE_PROTECCION] ?? '').trim().toLowerCase();
  let activo = ABUSO_POR_DEFECTO.activo;
  if (APAGADO.has(proteccion)) activo = false;
  else if (!ENCENDIDO.has(proteccion)) avisar(`${VARIABLE_PROTECCION} no es «encendido» ni «apagado»: queda encendido.`);
  const salida: ConfiguracionAbuso = { ...ABUSO_POR_DEFECTO, activo };
  for (const [campo, variable] of Object.entries(VARIABLES_ABUSO) as [keyof typeof VARIABLES_ABUSO, string][]) {
    const crudo = (env[variable] ?? '').trim();
    if (!crudo) continue;
    const n = Number(crudo);
    if (Number.isInteger(n) && n > 0) salida[campo] = n;
    else avisar(`${variable} no es un entero positivo: se usa ${ABUSO_POR_DEFECTO[campo]}.`);
  }
  return salida;
}
