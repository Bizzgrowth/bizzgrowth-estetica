/**
 * Frente CHATWOOT-UI: lo que el panel de Chatwoot pide al CRM con la sesión de Chatwoot de quien mira
 * (cabeceras `X-Cw-*`, como y ), bajo `/api/chatwoot-botones/` (el prefijo al que `cors.ts` da
 * CORS solo para `CRM_CHATWOOT_ORIGEN`):
 *
 *   GET  /api/chatwoot-botones/ia-continua            {activo}: si se enseña el botón «La IA continúa»
 *   POST /api/chatwoot-botones/ia-continua            {conversacion}: la IA retoma esa conversación (`ia-continua.ts`)
 *   GET  /api/chatwoot-botones/ficha?conversacion=N   la ficha del panel «Contacto» (`ficha-contacto.ts`)
 *   PATCH /api/chatwoot-botones/ficha/datos           {conversacion, campos}: completa los datos de la persona (ficha v2)
 * POST /api/chatwoot-botones/ficha/llenar-ia {conversacion}: «Llenar con IA», los datos que faltan
 *
 * Interruptores del negocio (Etiquetas de Chatwoot › En Chatwoot, migración 195), APAGADOS por defecto; la variable
 * del servidor de cada uno queda de freno (`apagado` lo frena siempre). Se miran en cada petición:
 *  · `ia_continua` (`CRM_IA_CONTINUA`): apagado, el GET dice `{activo:false}` (el botón no aparece) y el POST responde 404;
 *  · `ficha_chatwoot` (`CRM_FICHA_CHATWOOT`): apagado, la ficha dice `{activo:false}` y el script no toca el panel nativo;
 *    el PATCH, 404;
 * `llenar_con_ia` (`CRM_FICHA_LLENAR_IA`): apagado, la ficha dice `llenarIa: false` (el botón no aparece) y el
 *    POST responde 404. Encendido, los mensajes del cliente salen al proveedor del modelo: la pantalla lo confirma
 *    con esas palabras antes de encenderlo.
 *
 * El permiso de quien mira es el de Chatwoot: su sesión tiene que ser de la cuenta del negocio y Chatwoot le tiene
 * que dejar leer ESA conversación con su propia sesión (`conversacionConSesion`): una asesora solo ve y actúa sobre
 * las conversaciones de sus bandejas, como en Chatwoot. Lo que se enseña es solo de la persona de esa conversación,
 * resuelta en el servidor (nunca con ids que mande el navegador).
 */
import { Logger } from '@nestjs/common';
import type { Configuracion } from '../../nucleo/configuracion';
import { ErrorNoAutenticado, ErrorNoEncontrado, ErrorProhibido } from '../../nucleo/errores-http';
import { ErrorChatwootNoDisponible } from '../chatwoot-app/consulta-chatwoot';
import { validarConversacionId } from '../chatwoot-app/reglas';
import { interruptorDelPanelEncendido } from '../interruptores/estado';
import { leerBandejasIa, VARIABLE_BANDEJAS_IA } from './bandejas-ia';
import type { CuentaChatwoot } from './interruptores';
import { conversacionConSesion, quienEnChatwoot, sesionDeCabeceras, type CredencialChatwoot, type PersonaDeChatwoot } from './sesion-chatwoot';

export const INTERRUPTOR_IA_CONTINUA = 'CRM_IA_CONTINUA';
export const INTERRUPTOR_FICHA_CHATWOOT = 'CRM_FICHA_CHATWOOT';
export const INTERRUPTOR_LLENAR_IA = 'CRM_FICHA_LLENAR_IA';

export interface OpcionesPanelChatwoot {
  /** `null` si el CRM no tiene CHATWOOT_URL, CHATWOOT_TOKEN y CHATWOOT_CUENTA_ID. */
  cuenta: CuentaChatwoot | null;
  iaContinua: boolean;
  ficha: boolean;
  /** «Llenar con IA» en la ficha (`CRM_FICHA_LLENAR_IA`). Ausente = apagado. */
  llenarIa?: boolean;
  /**
   * las bandejas con IA (`CRM_BANDEJAS_IA`, `bandejas-ia.ts`). «La IA continúa» en otra da 409.
   * Ausente (sin `CRM_BANDEJAS_IA`, o los dobles de las pruebas): sin esa comprobación (queda la del Agent Bot).
   */
  bandejasIa?: ReadonlySet<number>;
}

export const OPCIONES_PANEL_CHATWOOT = Symbol('OPCIONES_PANEL_CHATWOOT');

export function opcionesPanelChatwoot(chatwoot: Configuracion['chatwoot'], entorno: NodeJS.ProcessEnv = process.env): OpcionesPanelChatwoot {
  // Se leen en cada uso (el negocio los cambia en el CRM sin reiniciar nada).
  const o: OpcionesPanelChatwoot = {
    cuenta: chatwoot ? { baseUrl: chatwoot.url, accountId: chatwoot.cuentaId, token: chatwoot.token } : null,
    get iaContinua() {
      return interruptorDelPanelEncendido('ia_continua', entorno);
    },
    get ficha() {
      return interruptorDelPanelEncendido('ficha_chatwoot', entorno);
    },
    get llenarIa() {
      return interruptorDelPanelEncendido('llenar_con_ia', entorno);
    },
  };
  const registro = new Logger('PanelChatwoot');
  // mal escrita, ninguna línea con IA (lo más cerrado), como en `lineasConIa`.
  let bandejasIa: string[] | null = [];
  try {
    bandejasIa = leerBandejasIa(entorno[VARIABLE_BANDEJAS_IA]);
  } catch (e) {
    registro.error(`${(e as Error).message}: «La IA continúa» no se ofrece en ninguna línea`);
  }
  if (bandejasIa) o.bandejasIa = new Set(bandejasIa.map(Number));
  registro.log(
    `«La IA continúa» ${o.iaContinua ? 'ENCENDIDA' : 'apagada'} (líneas con IA: ${bandejasIa ? bandejasIa.join(',') || 'ninguna' : 'sin restringir'}) · ficha del panel «Contacto» ${o.ficha ? 'ENCENDIDA' : 'apagada'} · «Llenar con IA» ${o.llenarIa ? 'ENCENDIDO' : 'apagado'}`,
  );
  return o;
}

export type Cabeceras = Record<string, string | string[] | undefined>;

/** Quién mira, qué conversación y lo que Chatwoot le deja leer de ella con SU sesión (o, con el token del CRM). */
export interface Mirada {
  persona: PersonaDeChatwoot;
  /** La sesión de quien mira; en una mirada de servicio (`mirarComoServicio`), el token de administración del CRM. */
  sesion: CredencialChatwoot;
  conversacion: number;
  /** `conversations#show` leído con la sesión de quien mira. */
  datos: Record<string, unknown>;
}

/**
 * 401 si la sesión no vale para la cuenta; 422 si la conversación no es un número; 403 si Chatwoot no le deja leer esa
 * conversación; 502 si Chatwoot no contesta. Lo primero, la sesión: sin ella no se le pregunta nada más a Chatwoot.
 */
export async function mirarConversacion(cuenta: CuentaChatwoot | null, cabeceras: Cabeceras, conversacionCruda: unknown): Promise<Mirada> {
  if (!cuenta) throw new ErrorChatwootNoDisponible('Chatwoot no está conectado al CRM.');
  const sesion = sesionDeCabeceras((n) => cabeceras[n]);
  let persona: PersonaDeChatwoot | null;
  try {
    persona = await quienEnChatwoot(cuenta.baseUrl, cuenta.accountId, sesion);
  } catch (e) {
    throw new ErrorChatwootNoDisponible(`No pudimos comprobar la sesión en Chatwoot: ${(e as Error).message}`);
  }
  if (!persona) throw new ErrorNoAutenticado('Sesión de Chatwoot no válida para esta cuenta.');
  const conversacion = validarConversacionId(conversacionCruda);
  let leida: Awaited<ReturnType<typeof conversacionConSesion>>;
  try {
    leida = await conversacionConSesion(cuenta.baseUrl, cuenta.accountId, sesion, conversacion);
  } catch (e) {
    throw new ErrorChatwootNoDisponible(`No pudimos leer la conversación en Chatwoot: ${(e as Error).message}`);
  }
  if (leida.estado !== 200) {
    throw leida.estado === 401 ? new ErrorNoAutenticado('Sesión de Chatwoot no válida para esta cuenta.') : new ErrorProhibido('Chatwoot no te deja ver esta conversación.');
  }
  if (Number(leida.cuerpo['id']) !== conversacion) throw new ErrorChatwootNoDisponible('Chatwoot devolvió una conversación que no es la pedida.');
  return { persona, sesion, conversacion, datos: leida.cuerpo };
}

/**
 * quien «mira» en un trabajo del CRM, sin persona de Chatwoot detrás (id 0, que no existe en
 * Chatwoot). Las auditorías de una mirada de servicio dicen `chatwootUsuarioId: null` y su origen.
 */
export const PERSONA_SERVICIO: PersonaDeChatwoot = { id: 0, nombre: 'CRM (servicio)', rol: 'servicio' };

/** `true` si la mirada es la de un trabajo del CRM (token de servicio), no la de una persona de Chatwoot. */
export function esMiradaDeServicio(mirada: Mirada): boolean {
  return 'apiAccessToken' in mirada.sesion;
}

/**
 * la conversación leída con el token de administración del CRM (`CHATWOOT_TOKEN`), para un trabajo del CRM que
 * no tiene la sesión de nadie (el llenado de la ficha cuando la IA confirma una cita). Ve todas las conversaciones de la
 * cuenta: quien la llama decide antes que le toca (la reserva es de esa conversación). 502 si Chatwoot no contesta o
 * rechaza el token; 404 si la conversación no existe.
 */
export async function mirarComoServicio(cuenta: CuentaChatwoot | null, conversacionCruda: unknown): Promise<Mirada> {
  if (!cuenta) throw new ErrorChatwootNoDisponible('Chatwoot no está conectado al CRM.');
  const conversacion = validarConversacionId(conversacionCruda);
  const sesion: CredencialChatwoot = { apiAccessToken: cuenta.token };
  let leida: Awaited<ReturnType<typeof conversacionConSesion>>;
  try {
    leida = await conversacionConSesion(cuenta.baseUrl, cuenta.accountId, sesion, conversacion);
  } catch (e) {
    throw new ErrorChatwootNoDisponible(`No pudimos leer la conversación en Chatwoot: ${(e as Error).message}`);
  }
  if (leida.estado === 401) throw new ErrorChatwootNoDisponible('Chatwoot no aceptó la conexión del CRM.');
  if (leida.estado !== 200) throw new ErrorNoEncontrado('Chatwoot no tiene esa conversación.');
  if (Number(leida.cuerpo['id']) !== conversacion) throw new ErrorChatwootNoDisponible('Chatwoot devolvió una conversación que no es la pedida.');
  return { persona: PERSONA_SERVICIO, sesion, conversacion, datos: leida.cuerpo };
}
