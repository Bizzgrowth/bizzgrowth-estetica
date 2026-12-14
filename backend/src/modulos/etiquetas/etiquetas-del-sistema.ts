import { ETIQUETA_DATOS_MINIMOS } from '../chatwoot-botones/etiqueta-datos-minimos';
import { ETIQUETAS_ALERTA } from '../chatwoot-botones/ficha-contacto';
import { ETIQUETA_DE_NIVEL } from '../crm/etiquetas-temperatura';
import { ETIQUETA_CITA_AGENDADA } from '../meta-capi/reglas-meta-capi';
import { ETIQUETAS_RETORNO_CAPI } from '../meta-capi/reglas-retorno-chatwoot';
import { ETIQUETAS_AGENDA_IA } from '../../comun/contratos';
import { ETIQUETAS_AGENDAR } from '../pipeline-asesoras/reglas-pipeline-automatico';
import { ETIQUETAS_TRASPASO, ETIQUETA_SIN_RESPUESTA } from '../vigilancia-traspasos/regla-traspasos';

/**
 * Etiquetas del sistema: las que el CRM o el agente de IA escriben o leen
 * POR SU NOMBRE. Eliminarlas desde `/panel/etiquetas` rompería un interruptor o al agente sin que nadie lo viera, así
 * que ahí no se pueden eliminar y se explica por qué.
 *
 * Se arma con las constantes que ya usa cada módulo (una sola fuente por etiqueta). Las que solo escribe el agente o
 * que el CRM pone con un literal van aquí con su origen; `test/etiquetas.test.ts` lee el código del agente
 * (`ETIQUETAS_DEL_AGENTE` e `ETIQUETA_IA_APAGADA` de `agente-ia/src/turnos/decidir.ts`) y las carpetas de
 * `ops/compose/prod/chatwoot/vistas-guardadas.json`, y falla si una no está aquí.
 *
 * Si mañana el CRM o el agente empiezan a usar otra etiqueta por su nombre, se añade aquí.
 */
// QA: el motivo lo lee el negocio en «Etiquetas de Chatwoot › Quién la usa». Frase corta, en
// español llano, sin referencias internas ni nombres de variables: el origen técnico va en el comentario de cada grupo.
const GRUPOS: { etiquetas: readonly string[]; motivo: string }[] = [
  // agente-ia/src/turnos/decidir.ts, ETIQUETAS_DEL_AGENTE; el CRM la lee en la vigilancia de traspasos y el embudo.
  { etiquetas: [...ETIQUETAS_TRASPASO], motivo: 'La pone la IA al pasar el chat a una persona.' },
  // agente-ia/src/turnos/decidir.ts, ETIQUETAS_DEL_AGENTE: marca y nunca pasa a una persona.
  { etiquetas: ['filtro-contenido'], motivo: 'La pone la IA cuando filtra contenido sexual explícito.' },
  // Macros «IA: apagar/encender en este chat» (v-06).
  { etiquetas: [ETIQUETAS_ALERTA.iaApagada], motivo: 'Apaga la IA en ese chat (botones «IA: apagar/encender»).' },
  { etiquetas: [ETIQUETAS_ALERTA.negocio, ETIQUETAS_ALERTA.riesgoVital], motivo: 'La ficha del chat muestra una alerta con ella.' },
  // pipeline-asesoras/reglas-pipeline-automatico.ts.
  { etiquetas: [...ETIQUETAS_AGENDAR], motivo: 'El pipeline la usa para colocar a la persona.' },
  // Agenda de la IA; la lee el embudo de la IA.
  {
    etiquetas: [ETIQUETAS_AGENDA_IA.agendando, ETIQUETAS_AGENDA_IA.agendada, ETIQUETAS_AGENDA_IA.asesora],
    motivo: 'La pone la IA mientras agenda la asesoría.',
  },
  // vigilancia-traspasos/regla-traspasos.ts; carpeta «Sin respuesta».
  { etiquetas: [ETIQUETA_SIN_RESPUESTA], motivo: 'La pone el CRM si nadie respondió a tiempo; la usa la carpeta «Sin respuesta».' },
  // chatwoot-botones/etiqueta-datos-minimos.ts.
  { etiquetas: [ETIQUETA_DATOS_MINIMOS], motivo: 'La pone el CRM cuando la ficha tiene los datos para agendar.' },
  // meta-capi/reglas-meta-capi.ts: cuenta en el embudo y dispara la API de conversiones.
  { etiquetas: [ETIQUETA_CITA_AGENDADA], motivo: 'Cuenta como cita y avisa a Meta que se agendó.' },
  { etiquetas: [...ETIQUETAS_RETORNO_CAPI], motivo: 'La pone el CRM con el resultado del aviso a Meta.' },
  // crm/etiquetas-temperatura.ts.
  { etiquetas: Object.values(ETIQUETA_DE_NIVEL), motivo: 'Temperatura del lead: la usan las carpetas Calientes, Tibios y Fríos.' },
  // modulos/agenda/casos-confirmaciones.ts (`etiqueta: 'recordatorio-cita'`).
  { etiquetas: ['recordatorio-cita'], motivo: 'La pone el CRM al enviar el recordatorio de una cita.' },
  // modulos/supervision/casos-campanas.ts (`etiqueta: 'campana'`).
  { etiquetas: ['campana'], motivo: 'La pone el CRM en la conversación al enviar una campaña.' },
];

const MOTIVOS: ReadonlyMap<string, readonly string[]> = (() => {
  const mapa = new Map<string, string[]>();
  for (const grupo of GRUPOS) {
    for (const etiqueta of grupo.etiquetas) {
      const lista = mapa.get(etiqueta) ?? [];
      if (!lista.includes(grupo.motivo)) lista.push(grupo.motivo);
      mapa.set(etiqueta, lista);
    }
  }
  return mapa;
})();

/** Todas las etiquetas del sistema, ordenadas. */
export const ETIQUETAS_DEL_SISTEMA: readonly string[] = [...MOTIVOS.keys()].sort();

/** Por qué es del sistema (quién la usa), o `null` si no lo es. Compara en minúsculas, como Chatwoot guarda el título. */
export function motivosDeSistema(titulo: string): string[] | null {
  const motivos = MOTIVOS.get(titulo.trim().toLowerCase());
  return motivos ? [...motivos] : null;
}

/**
 * (lista única fila 27, «etiquetas por comportamiento»): qué significa cada etiqueta de
 * comportamiento, dicho para el negocio. Es la propuesta para la descripción de la etiqueta en Chatwoot (el negocio la
 * puede cambiar en «Etiquetas de Chatwoot › Editar»); no cambia lo que hace la etiqueta.
 */
const SIGNIFICADOS: Readonly<Record<string, string>> = {
  [ETIQUETAS_AGENDA_IA.agendando]: 'La IA está buscando fecha y hora con el cliente: está cerca de agendar.',
  [ETIQUETAS_AGENDA_IA.agendada]: 'La IA dejó la asesoría agendada con los datos completos.',
  [ETIQUETAS_AGENDA_IA.asesora]: 'La IA no pudo cerrar la cita: la tiene que agendar una asesora.',
  [ETIQUETA_CITA_AGENDADA]: 'Una asesora dejó la cita agendada.',
  'pide-humano': 'El cliente pidió hablar con una persona.',
  [ETIQUETA_SIN_RESPUESTA]: 'La IA pasó la conversación a una persona y nadie le respondió a tiempo.',
  [ETIQUETA_DE_NIVEL.caliente]: 'Muy cerca de agendar.',
  [ETIQUETA_DE_NIVEL.tibio]: 'Interesada, todavía no lista para agendar.',
  [ETIQUETA_DE_NIVEL.frio]: 'Poco interés por ahora.',
  [ETIQUETAS_ALERTA.iaApagada]: 'La IA no responde en esta conversación: la atiende una persona.',
  [ETIQUETA_DATOS_MINIMOS]: 'La ficha ya tiene los datos mínimos para agendar.',
  'recordatorio-cita': 'Se le envió el recordatorio o la confirmación de su cita.',
  campana: 'Recibió un mensaje de campaña.',
};

/** El significado propuesto de una etiqueta de comportamiento, o `null`. */
export function significadoPropuesto(titulo: string): string | null {
  return SIGNIFICADOS[titulo.trim().toLowerCase()] ?? null;
}
