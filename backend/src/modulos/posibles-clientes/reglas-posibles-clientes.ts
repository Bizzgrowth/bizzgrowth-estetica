import { SENALES_POSIBLE_CLIENTE, type SenalPosibleCliente } from '../../comun/contratos';
import { interruptorDelPanelEncendido } from '../interruptores/estado';

/**
 * Las señales de «posible cliente», puras: un mensaje entra, sale la señal o nada. Salen de revisar
 * todos los aciertos de cada señal sobre las conversaciones de Chatwoot: aquí solo están las de mejor precisión, y cada una exige algo que la ate a ESTE negocio. Lo que el análisis
 * descartó por impreciso no está: «tengo cita» (casi siempre una asesoría apartada), «soy cliente nueva» (el botón
 * del anuncio), «me hice…» sin decir dónde (muchas fueron a otro negocio) y la etiqueta `consulta-negocio`.
 *
 * Se mira frase por frase y una frase con pregunta no cuenta («¿te agendo la cita?», «¿cuánto vale el control?»).
 * Nada de esto se guarda: quien llama guarda la señal y la fecha, nunca el texto.
 */

export interface MensajeParaSenales {
  texto: string;
  autor: 'cliente' | 'asesora';
  privado: boolean;
}

/** Minúsculas, sin tildes y con un solo espacio. */
export function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Las frases de un texto (antes de normalizarlo: los saltos de línea separan). Una pregunta conserva sus signos. */
function frases(texto: string): string[] {
  return texto
    .split(/(?<=[.!?\n])|(?=¿)/u)
    .map(f => f.trim())
    .filter(f => f.length > 0);
}

const ES_PREGUNTA = /[¿?]/u;

/** «aquí», «con ustedes», «la doctora»: lo que ata lo dicho a este negocio. */
const ESTA_NEGOCIO = /\b(con ustedes|donde ustedes|alla con ustedes|en (la|su) negocio|con la (doctora|dra\.?)|con (la )?dra\b|aqui con ustedes|aca con ustedes|aqui|aca|alla|ustedes me)\b/u;

/** Una asesora dice que la cita quedó confirmada o agendada (no que la va a agendar). */
const ASESORA_CONFIRMA_CITA = [
  /\b(tu|su) (cita|asesoria|consulta|control)( de [a-z]+)? (queda|quedo|esta|ha quedado|ya quedo|ya esta|fue) (confirmad[ao]|agendad[ao]|programad[ao]|asignad[ao]|reservad[ao])\b/u,
  /\b(te|le) (confirmo|confirmamos) (tu|su|la) (cita|asesoria|consulta|control)\b/u,
  /\b(te|le) (agende|agendamos|programe|programamos|asigne|asignamos|reserve|reservamos) (tu|su|la|una) (cita|asesoria|consulta|control)\b/u,
  /\b(queda|quedas|queda usted|quedaste) (agendad[ao]|confirmad[ao]) (para|el)\b/u,
  /\bcita (confirmada|agendada) (para|el)\b/u,
];

/** Una oferta o un condicional («si quieres te agendamos…», «podemos agendarte»): todavía no hay cita. */
const OFERTA = /\b(si (quieres|deseas|gustas|desea|gusta|prefieres|prefiere)|podemos|puedo|quieres que|desea que|te gustaria|le gustaria|para (agendar|agendarte|agendarle))\b/u;

/** Una nota privada de una asesora dice que ya es cliente. */
const NOTA_CLIENTE = [
  /\bcliente (antigu[ao]|recurrente|del negocio|de la (doctora|dra))\b/u,
  /\bya (es|era) cliente\b/u,
];

/** La persona cuenta que ya se atendió aquí. Siempre con algo de {@link ESTA_NEGOCIO} o «de la doctora». */
const ATENDIDA_VERBO = /\b(me (hice|realice|hicieron|aplicaron|aplique|atendieron|atendio|opere|operaron|opero|inyectaron|trataron)|me (lo|la|los|las) (hice|hicieron|aplicaron|realice)|ustedes me (hicieron|atendieron|aplicaron|operaron)|la (doctora|dra) me (hizo|atendio|aplico|opero))\b/u;
const SOY_CLIENTE = /\b(soy|fui|era|he sido) (su )?cliente (de la (doctora|dra|negocio)|de ustedes|suya|antigua|antiguo|hace)\b/u;
const CLIENTE_NUEVA = /\bcliente nuev[ao]\b/u;

const HISTORIA_O_ABONO = [/\bmi ficha del cliente\b/u, /\b(hice|di|deje|pague|consigne|tengo|realice) (un|el|mi) abono\b/u, /\bya (abone|pague el abono)\b/u];

const ASESORIA_PREVIA = [
  /\b(ya )?(fui|asisti|vine|estuve) (a|en) (la |una |mi )?(asesoria|consulta de asesoria)\b/u,
  /\bme hicieron (la|una|mi) asesoria\b/u,
  /\b(ya )?(tuve|me hice) (la|mi|una) asesoria\b/u,
];

const CONTROL = [/\b(mi|el) (control|cita de control)( con)?\b.*\b(doctora|dra|ustedes|negocio|me toca|tengo|agendad[ao]|pendiente)\b/u, /\b(me toca|tengo) (el |mi )?control\b/u, /\bvengo (a|al) (mi )?control\b/u];

/** Las señales de UN mensaje (en el orden de `SENALES_POSIBLE_CLIENTE`). */
export function senalesDeMensaje(m: MensajeParaSenales): SenalPosibleCliente[] {
  const encontradas = new Set<SenalPosibleCliente>();
  for (const frase of frases(m.texto).map(normalizar)) {
    if (ES_PREGUNTA.test(frase)) continue;
    if (m.autor === 'asesora') {
      if (m.privado) {
        if (NOTA_CLIENTE.some(r => r.test(frase))) encontradas.add('nota_cliente_antigua');
      } else if (!OFERTA.test(frase) && ASESORA_CONFIRMA_CITA.some(r => r.test(frase))) {
        encontradas.add('asesora_confirmo_cita');
      }
      continue;
    }
    if (CLIENTE_NUEVA.test(frase)) continue;
    if ((ATENDIDA_VERBO.test(frase) && ESTA_NEGOCIO.test(frase)) || SOY_CLIENTE.test(frase)) encontradas.add('dice_atendida_en_el_negocio');
    if (HISTORIA_O_ABONO.some(r => r.test(frase))) encontradas.add('dice_historia_o_abono');
    if (ASESORIA_PREVIA.some(r => r.test(frase))) encontradas.add('dice_asesoria_previa');
    if (CONTROL.some(r => r.test(frase))) encontradas.add('dice_control');
  }
  return SENALES_POSIBLE_CLIENTE.filter(s => encontradas.has(s));
}

/** Un motivo guardado: la señal, la última vez (ISO) y la conversación. */
export interface MotivoGuardado {
  senal: SenalPosibleCliente;
  en: string;
  conversacion: number;
}

/**
 * Junta lo guardado con lo nuevo: una entrada por señal, con la vez más reciente; en el orden de
 * `SENALES_POSIBLE_CLIENTE`. Lo que no es una señal conocida se descarta (una fila escrita a mano, un cambio de versión).
 */
export function juntarMotivos(guardados: readonly unknown[], nuevos: readonly MotivoGuardado[]): MotivoGuardado[] {
  const porSenal = new Map<SenalPosibleCliente, MotivoGuardado>();
  for (const crudo of [...guardados, ...nuevos]) {
    const m = crudo as Partial<MotivoGuardado> | null;
    if (!m || typeof m !== 'object' || !(SENALES_POSIBLE_CLIENTE as readonly string[]).includes(String(m.senal))) continue;
    const en = typeof m.en === 'string' && !Number.isNaN(Date.parse(m.en)) ? m.en : null;
    const conversacion = Number(m.conversacion);
    if (!en || !Number.isSafeInteger(conversacion)) continue;
    const previo = porSenal.get(m.senal as SenalPosibleCliente);
    if (!previo || Date.parse(en) > Date.parse(previo.en)) porSenal.set(m.senal as SenalPosibleCliente, { senal: m.senal as SenalPosibleCliente, en, conversacion });
  }
  return SENALES_POSIBLE_CLIENTE.flatMap(s => (porSenal.has(s) ? [porSenal.get(s)!] : []));
}

/** Freno del servidor de la búsqueda. La enciende el negocio en Clientes › Posibles clientes (interruptor `posibles_clientes`, 195). */
export const INTERRUPTOR_POSIBLES_CLIENTES = 'CRM_POSIBLES_CLIENTES';

export function busquedaPosiblesEncendida(entorno: NodeJS.ProcessEnv = process.env): boolean {
  return interruptorDelPanelEncendido('posibles_clientes', entorno);
}
