/**
 * «la única línea de clientes con IA es una». Qué bandejas de Chatwoot
 * tienen IA lo dice UNA variable del CRM, `CRM_BANDEJAS_IA` («5,6»), con el mismo valor que `AGENTE_BANDEJAS` del
 * agente (`agente-ia/src/turnos/bandejas-agente.ts`). La usan:
 *
 *  · el menú «IA de WhatsApp» (`controlador-botones-ia.ts`): solo enseña las líneas con interruptor
 *    (`CRM_INTERRUPTORES_IA`), y un interruptor de una bandeja que no está aquí se descarta;
 *  · las pestañas de la lista de Chatwoot (`frontend-crm/public/chatwoot/botones-ia.js`, por `GET /interruptores`): en
 *    una línea sin IA no hay «La lleva la IA» y se avisa «Línea atendida solo por asesoras»;
 *  · «IA en este chat» y «La IA continúa» (`ia-continua.ts`): en una línea sin IA no se ofrecen y el POST da 409.
 *
 * Las demás líneas (las líneas oficiales, las de QR) siguen entrando al CRM como leads (`CHATWOOT_BANDEJAS_CRM`), sin IA.
 *
 * Sin la variable (o vacía): `null`, el CRM no restringe nada, como antes de (un despliegue que aún no la tiene no
 * cambia: menú con los interruptores de `CRM_INTERRUPTORES_IA`, las cuatro pestañas en todas las líneas). Mal escrita:
 * NINGUNA bandeja tiene IA para el CRM y se dice en el registro; no tumba el CRM (es producción, como
 * `CRM_INTERRUPTORES_IA`), pero tampoco abre la IA en una línea por una errata.
 */
import { Logger } from '@nestjs/common';
import { leerInterruptores, type InterruptorDeLinea } from './interruptores';

export const VARIABLE_BANDEJAS_IA = 'CRM_BANDEJAS_IA';

/** `" 5, 6 "` → `['5', '6']` (sin repetidas, en orden). `null`: sin definir o vacía. Lanza si no es una lista de ids. */
export function leerBandejasIa(crudo: string | undefined): string[] | null {
  const texto = (crudo ?? '').trim();
  if (!texto) return null;
  const partes = texto.split(',').map((p) => p.trim());
  if (partes.some((p) => !/^\d{1,6}$/.test(p) || Number(p) === 0)) {
    throw new Error(`${VARIABLE_BANDEJAS_IA} debe ser una lista de ids de bandeja separados por comas («6» o «5,6»), no «${texto.slice(0, 40)}»`);
  }
  return [...new Set(partes.map((p) => String(Number(p))))].sort((a, b) => Number(a) - Number(b));
}

export interface LineasConIa {
  /** Las bandejas con IA (ids de Chatwoot como texto, en orden); `null`: sin `CRM_BANDEJAS_IA`, no se restringe. */
  bandejasIa: string[] | null;
  /** Los interruptores del menú: los de `CRM_INTERRUPTORES_IA` cuya bandeja tiene IA. */
  interruptores: InterruptorDeLinea[];
}

/**
 * Las dos variables juntas. Nunca lanza: una variable mal escrita se dice en el registro (`registro`) y se toma lo más
 * cerrado (sin interruptores, o sin bandejas con IA).
 */
export function lineasConIa(entorno: NodeJS.ProcessEnv = process.env, registro: Pick<Logger, 'error'> = new Logger('BandejasIa')): LineasConIa {
  let interruptores: InterruptorDeLinea[] = [];
  try {
    interruptores = leerInterruptores(entorno.CRM_INTERRUPTORES_IA);
  } catch (e) {
    registro.error(`${(e as Error).message}: el interruptor general queda sin líneas`);
  }
  let configuradas: string[] | null;
  try {
    configuradas = leerBandejasIa(entorno[VARIABLE_BANDEJAS_IA]);
  } catch (e) {
    registro.error(`${(e as Error).message}: ninguna bandeja tiene IA para el CRM`);
    configuradas = [];
  }
  if (configuradas === null) return { bandejasIa: null, interruptores };
  const conIa = new Set(configuradas);
  const fuera = interruptores.filter((l) => !conIa.has(l.bandeja));
  if (fuera.length > 0) {
    registro.error(
      `CRM_INTERRUPTORES_IA tiene ${fuera.map((l) => `la bandeja ${l.bandeja}`).join(', ')}, que no ${fuera.length === 1 ? 'está' : 'están'} en ` +
        `${VARIABLE_BANDEJAS_IA} (${configuradas.join(',') || 'vacía'}): sin interruptor en el menú`,
    );
  }
  return { bandejasIa: configuradas, interruptores: interruptores.filter((l) => conIa.has(l.bandeja)) };
}
