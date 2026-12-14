/**
 * el horario de la IA. «Activar el bot solo en ciertas horas» [ENT l.715]
 * es una idea que choca con (el agente atiende la línea de
 * producción 24/7 y responde todo; C-35 de `contexto-negocio/reglas-de-negocio.md`: «Rige hasta que
 * se decida otra cosa») y con la disponibilidad 24/7 del agente.
 *
 * Por eso el interruptor se entrega con el comportamiento de hoy:
 *  · `AGENTE_HORARIO_IA=24-7` (por defecto, o sin la variable): la IA responde a cualquier hora, idéntico
 * al agente de antes de.
 *  · `AGENTE_HORARIO_IA=en-horario`: la IA responde solo dentro de `AGENTE_HORARIO_IA_VENTANA`, en hora de
 * la ciudad. Encenderlo contradice y C-35: necesita antes una D-nn.
 *
 * Lo que pasa fuera de la ventana lo decide `fueraDeHorario` (decidir.ts); aquí solo la ventana. Pura:
 * nada de red ni de base, y el instante lo da quien llama (CasosTurno usa su reloj).
 *
 * la IA sigue 24/7, pero un traspaso fuera del horario de atención humana dice con verdad cuándo
 * escribe una persona (`cuandoEscribeUnaPersona`, `sinPromesaInmediata`), nunca «ya te comunico». El horario humano no
 * es otra configuración: es `HORARIO_CHAT_PERSONAS` de motor/negocio.ts con los festivos del CRM
 * (`fueraDelHorarioPublicado`), y su reloj (`relojAgenda`: CasosTurno lo pasa a `decidir` como `ahora`).
 * (sábados, literal): «a la 1 se deja de recibir personas, a las 2 cierran». El chat
 * con personas acaba el sábado a la 1:00 p. m. (como la bandeja 4 de Chatwoot, sábado 08–13); el horario publicado
 * (`HORARIO_ATENCION` y `DATOS_NEGOCIO`: lo que el agente dice y lo que la agenda valida) sigue en sábado 8:00–14:00.
 */
import { ZONA_HORARIA } from '../zona';
import { normalizar } from '../motor/salida';
import { aLaHora, conPuntoFinal, diaSemanaDe, enZonaNegocio, fueraDelHorarioPublicado, sumarDias } from '../motor/agenda-tiempo';
import { festivosDePersonas, horarioChatPersonas, HORARIO_CHAT_PERSONAS } from '../motor/negocio';
import { ventanasDeDias } from '../nucleo/operacion-negocio';
import { frasesDe } from './formato';

/** `AGENTE_HORARIO_IA`. */
export type ModoHorarioIa = '24-7' | 'en-horario';

/** Una franja de un día: de `desde` (incluido) a `hasta` (excluido), en minutos desde las 00:00 de la ciudad del negocio. */
export interface FranjaHorario {
  /** 1 lunes … 7 domingo. */
  dia: number;
  desde: number;
  hasta: number;
}

export interface ConfiguracionHorarioIa {
  modo: ModoHorarioIa;
  /** Las franjas de `AGENTE_HORARIO_IA_VENTANA` (vacía si no se escribió). */
  ventana: readonly FranjaHorario[];
}

/** La zona de la ventana: la del negocio (sin horario de verano). La misma que usan los topes diarios del agente. */
export const ZONA_HORARIA_IA = ZONA_HORARIA;

/** Marca de un dato inventado: una ventana con ella no se acepta como el horario real del negocio. */
const MARCA_EJEMPLO = /\[EJEMPLO\]/i;

const DIAS: Record<string, number> = { lun: 1, mar: 2, mie: 3, jue: 4, vie: 5, sab: 6, dom: 7 };
const NOMBRE_DIA = ['', 'lun', 'mar', 'mie', 'jue', 'vie', 'sab', 'dom'] as const;
const DIA_INGLES: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
const FORMATO_EJEMPLO = 'p. ej. «lun-vie 07:00-19:00, sab 08:00-15:00»';

/**
 * `AGENTE_HORARIO_IA` y `AGENTE_HORARIO_IA_VENTANA`, leídos de un entorno. Pura. Un valor raro hace fallar
 * el arranque (como `AGENTE_LLM`), también la ventana con `24-7` (como `AGENTE_VOZ_CADA` con la voz
 * apagada): un error de escritura no puede dejar a la IA callada sin querer. Con `en-horario`, la ventana
 * es obligatoria: no hay una por defecto que se tome por el horario real.
 */
export function configuracionHorarioIa(entorno: Record<string, string | undefined>): ConfiguracionHorarioIa {
  const modo = (entorno['AGENTE_HORARIO_IA'] ?? '').trim().toLowerCase() || '24-7';
  if (modo !== '24-7' && modo !== 'en-horario') {
    throw new Error(`AGENTE_HORARIO_IA debe ser «24-7» o «en-horario», no «${modo.slice(0, 20)}».`);
  }
  const texto = (entorno['AGENTE_HORARIO_IA_VENTANA'] ?? '').trim();
  const ventana = texto ? leerVentana(texto) : [];
  if (modo === 'en-horario' && ventana.length === 0) {
    throw new Error(`AGENTE_HORARIO_IA=en-horario necesita AGENTE_HORARIO_IA_VENTANA con el horario que decida el negocio (${FORMATO_EJEMPLO}); no hay uno por defecto.`);
  }
  if (modo === 'en-horario') horaDelNegocio(new Date()); // la zona tiene que existir en este Node (si no, lanza aquí y no en el primer turno)
  return { modo, ventana };
}

/**
 * `AGENTE_HORARIO_IA_VENTANA`: franjas separadas por comas (o punto y coma), cada una «días HH:MM-HH:MM»
 * en hora del negocio. Días: lun, mar, mie, jue, vie, sab, dom (con o sin tilde), uno solo o un rango de
 * lunes a domingo («lun-vie»; uno que da la vuelta, «vie-lun», no). La hora de inicio cuenta; la de fin
 * ya no («07:00-19:00»: 18:59 sí, 19:00 no). «24:00» solo como fin. Para varias franjas el mismo día, o
 * una que pase de medianoche, se escriben varias («lun 20:00-24:00, mar 00:00-02:00»). Lanza con un
 * mensaje claro en el primer error.
 */
export function leerVentana(texto: string): FranjaHorario[] {
  if (MARCA_EJEMPLO.test(texto)) {
    throw new Error('AGENTE_HORARIO_IA_VENTANA tiene la marca [EJEMPLO]: es el ejemplo del .env.example, no el horario del negocio. Escribir el horario que decida el negocio (sin la marca).');
  }
  const franjas: FranjaHorario[] = [];
  for (const crudo of texto.split(/[,;]/)) {
    const segmento = crudo.trim();
    if (!segmento) continue;
    const m = /^(\S+)\s+(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/.exec(segmento);
    if (!m) throw new Error(`AGENTE_HORARIO_IA_VENTANA: «${segmento.slice(0, 40)}» no es «días HH:MM-HH:MM» (${FORMATO_EJEMPLO}).`);
    const [, dias = '', inicio = '', fin = ''] = m;
    const desde = minutos(inicio, segmento, false);
    const hasta = minutos(fin, segmento, true);
    if (desde >= hasta) throw new Error(`AGENTE_HORARIO_IA_VENTANA: en «${segmento.slice(0, 40)}» la hora de inicio tiene que ser anterior a la de fin (para pasar de medianoche, dos franjas).`);
    for (const dia of diasDe(dias, segmento)) franjas.push({ dia, desde, hasta });
  }
  if (franjas.length === 0) throw new Error(`AGENTE_HORARIO_IA_VENTANA no tiene ninguna franja (${FORMATO_EJEMPLO}).`);
  return franjas;
}

function diasDe(texto: string, segmento: string): number[] {
  const partes = texto.split('-');
  const numero = (nombre: string): number => {
    const limpio = nombre.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const n = DIAS[limpio];
    if (!n) throw new Error(`AGENTE_HORARIO_IA_VENTANA: «${nombre.slice(0, 12)}» (en «${segmento.slice(0, 40)}») no es un día: lun, mar, mie, jue, vie, sab o dom.`);
    return n;
  };
  if (partes.length === 1) return [numero(partes[0] ?? '')];
  if (partes.length !== 2) throw new Error(`AGENTE_HORARIO_IA_VENTANA: «${texto.slice(0, 20)}» no es un día ni un rango de días («lun-vie»).`);
  const a = numero(partes[0] ?? '');
  const b = numero(partes[1] ?? '');
  if (a > b) throw new Error(`AGENTE_HORARIO_IA_VENTANA: el rango «${texto.slice(0, 20)}» va al revés; los rangos van de lunes a domingo («vie-dom»; para «dom-lun», dos franjas).`);
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

function minutos(hhmm: string, segmento: string, esFin: boolean): number {
  const [h = Number.NaN, m = Number.NaN] = hhmm.split(':').map(Number);
  const valida = Number.isInteger(h) && Number.isInteger(m) && m >= 0 && m <= 59 && h >= 0 && (h <= 23 || (esFin && h === 24 && m === 0));
  if (!valida) throw new Error(`AGENTE_HORARIO_IA_VENTANA: «${hhmm}» (en «${segmento.slice(0, 40)}») no es una hora de 00:00 a 23:59${esFin ? ' (o 24:00 como fin)' : ''}.`);
  return h * 60 + m;
}

const FORMATO_HORA_NEGOCIO = new Intl.DateTimeFormat('en-US', { timeZone: ZONA_HORARIA_IA, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** El día (1 lunes … 7 domingo) y el minuto del día de un instante, en hora del negocio (nunca la del servidor ni UTC). */
export function horaDelNegocio(instante: Date): { dia: number; minuto: number } {
  const partes = FORMATO_HORA_NEGOCIO.formatToParts(instante);
  const valor = (tipo: string) => partes.find((p) => p.type === tipo)?.value ?? '';
  const dia = DIA_INGLES[valor('weekday')];
  const hora = Number(valor('hour'));
  const minuto = Number(valor('minute'));
  if (!dia || !Number.isInteger(hora) || !Number.isInteger(minuto)) throw new Error(`No se pudo leer la hora del negocio de ${instante.toISOString()}.`);
  return { dia, minuto: hora * 60 + minuto };
}

/** ¿Cae el instante dentro de alguna franja? Pura. */
export function dentroDeLaVentana(instante: Date, ventana: readonly FranjaHorario[]): boolean {
  const { dia, minuto } = horaDelNegocio(instante);
  return ventana.some((f) => f.dia === dia && minuto >= f.desde && minuto < f.hasta);
}

/**
 * ¿Responde la IA en este instante? Con `24-7` (o una configuración que no lo trae, como las de las
 * pruebas de antes de), siempre y sin mirar la hora. Con `en-horario`, solo dentro de la ventana.
 */
export function iaResponde(configuracion: ConfiguracionHorarioIa | undefined, instante: Date): boolean {
  if (configuracion?.modo !== 'en-horario') return true;
  return dentroDeLaVentana(instante, configuracion.ventana);
}

/** La ventana escrita de vuelta, para el log de arranque («lun 07:00-19:00, …»). */
export function describirVentana(ventana: readonly FranjaHorario[]): string {
  const hhmm = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
  return ventana.map((f) => `${NOMBRE_DIA[f.dia] ?? '?'} ${hhmm(f.desde)}-${hhmm(f.hasta)}`).join(', ');
}

/** el nombre del día como lo lee el cliente (0 domingo … 6 sábado, como `diaSemanaDe`). */
const NOMBRE_DEL_DIA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'] as const;

/**
 * cuándo escribe una persona del equipo si el turno pasa a una persona en este instante. `null` dentro del horario
 * de atención por chat (el traspaso, como siempre); fuera (de noche, el sábado desde la 1:00 p. m., domingos y festivos),
 * la siguiente apertura: «hoy desde las 8:00 a. m.», «mañana desde las 8:00 a. m.», «el lunes desde las 8:00 a. m.» (
 * «a la 1 se deja de recibir personas, a las 2 cierran»), «el martes…» si el lunes es festivo. Solo el nombre del día, sin la fecha:
 * la siguiente apertura está siempre a menos de una semana, y una fecha («3 de noviembre») la marca la seudonimización
 * como `[FECHA]` antes de llegar al modelo. Sin el instante (las pruebas que no lo dan), `null`. Pura.
 */
export function cuandoEscribeUnaPersona(ahora: Date | undefined): string | null {
  if (!ahora) return null;
  const hoy = enZonaNegocio(ahora);
  // El horario en que el equipo atiende el chat: el del negocio, con sus festivos.
  const personas = horarioChatPersonas();
  const festivos = festivosDePersonas();
  if (fueraDelHorarioPublicado(hoy.fecha, hoy.minutos, ahora, festivos, personas) === null) return null;
  for (let d = 0; d <= 6; d++) {
    const fecha = sumarDias(hoy.fecha, d);
    const abre = personas[diaSemanaDe(fecha)]?.[0];
    // Hoy, solo si aún no abre; un festivo o un domingo, nunca (lo dice la misma función que valida la agenda).
    if (abre !== undefined && fueraDelHorarioPublicado(fecha, abre, ahora, festivos, personas) === null) {
      const dia = d === 0 ? 'hoy' : d === 1 ? 'mañana' : `el ${NOMBRE_DEL_DIA[diaSemanaDe(fecha)]}`;
      return `${dia} desde ${aLaHora(abre).replace(/^a /, '')}`;
    }
  }
  return 'en el siguiente horario de atención';
}

/**
 * (batería sobre f58a77: tras pasarla, «lo revisan en su horario de atención» sin decir cuándo):
 * el horario de las personas del equipo para decirle qué sigue y cuándo. Es el horario laboral publicado en el CRM
 * («Inteligencia artificial › Horario laboral», `horarioLaboral`: 0 domingo … 6 sábado, «HH:MM»); sin él, el de siempre
 * (`HORARIO_CHAT_PERSONAS`).: es también la única conversión del horario del CRM a ventanas por día del modo con IA
 * (calendario del ESTADO, `hoyAtiende`, corrección de días y cupos hábiles), que pasa `respaldo` = `HORARIO_ATENCION`. Pura.
 */
export function horarioDelEquipo(laboral?: readonly { dia: number; activo: boolean; desde: string; hasta: string }[] | null, respaldo: typeof HORARIO_CHAT_PERSONAS = horarioChatPersonas()): typeof HORARIO_CHAT_PERSONAS {
  // la conversión es la de `ventanasDeDias` (nucleo/operacion-negocio.ts), la misma del horario de las personas.
  return ventanasDeDias(laboral) ?? respaldo;
}

/**
 * la línea «equipo del negocio» del ESTADO: si el equipo atiende ahora (y hasta qué hora) o cuándo abre
 * («mañana a las 8:00 a. m.», «el lunes…», con los festivos del país configurado). Sin prometer contacto: es el horario. Pura.
 */
export function lineaEquipoNegocio(ahora: Date, horario: typeof HORARIO_CHAT_PERSONAS = horarioChatPersonas(), festivos?: ReadonlySet<string>): string {
  const hoy = enZonaNegocio(ahora);
  const ventana = horario[diaSemanaDe(hoy.fecha)];
  if (ventana && fueraDelHorarioPublicado(hoy.fecha, hoy.minutos, ahora, festivos, horario) === null) {
    return `atiende ahora, hasta ${aLaHora(ventana[1]).replace(/^a /, '')}`;
  }
  for (let d = 0; d <= 7; d++) {
    const fecha = sumarDias(hoy.fecha, d);
    const abre = horario[diaSemanaDe(fecha)]?.[0];
    if (abre !== undefined && fueraDelHorarioPublicado(fecha, abre, ahora, festivos, horario) === null) {
      const dia = d === 0 ? 'hoy' : d === 1 ? 'mañana' : `el ${NOMBRE_DEL_DIA[diaSemanaDe(fecha)]}`;
      return `abre ${dia} ${aLaHora(abre)}`;
    }
  }
  return 'abre el siguiente día de atención';
}

/** la frase del traspaso fuera del horario de atención («El equipo atiende el chat mañana desde las 8:00 a. m.»). */
export function textoCuandoEscribe(cuando: string): string {
  return conPuntoFinal(`El equipo atiende el chat ${cuando}`);
}

/**
 * R6 (H18, conversación C09: una complicación tras un relleno un sábado en la tarde recibió «te escribe el martes desde las
 * 8:00 a. m.», con el lunes festivo): con un tema de salud fuera del horario y la próxima atención a más de un día, no se
 * le promete un día lejano: la línea de urgencias primero. La nota al equipo sale igual.
 * R11c Q2 (V04): la línea no reemplaza al día: fuera de horario se dice siempre cuándo escribe una persona, y con un
 * síntoma, además, esta línea («no esperes a que te escribamos»).
 */
export const TEXTO_URGENCIAS_FUERA_DE_HORARIO =
  'Si tienes un síntoma fuerte o que empeora, no esperes: acude a urgencias.';
export const TEXTO_URGENCIAS_FUERA_DE_HORARIO_EN =
  "If you have a strong or worsening symptom, don't wait: go to the emergency room.";
/** R6 (H18): ¿la próxima atención por chat es después de mañana (`cuandoEscribeUnaPersona` no dice «hoy» ni «mañana»)? Pura. */
export function cuandoEsLejos(cuando: string | null | undefined): boolean {
  return Boolean(cuando) && !/^(?:hoy|mañana)\b/.test(cuando ?? '');
}

/*
 * R7 (K09, verificación en vivo: «me hice el plan con ustedes hace dos meses y no me gustó el resultado,
 * quedó disparejo», un sábado en la tarde, recibió «Si tienes un síntoma fuerte o que empeora… acude a urgencias»): el aviso
 * de urgencias fuera de horario es para un SÍNTOMA o un riesgo vital, no para cualquier tema de salud. Un resultado que no
 * le gustó, una pregunta de un medicamento o «es urgente» sin nada del cuerpo es un traspaso normal: una persona le escribe
 * el día que abre. Lo que cuenta como síntoma: dolor, hinchazón, inflamación, sangrado, morado, fiebre, infección o pus,
 * enrojecimiento, ardor, picazón o ronchas, una reacción alérgica, mareo, desmayo, vómito, ahogo, adormecimiento,
 * ampollas, cambio de color, un bulto, algo en la vista o sentirse mal; con las faltas de ortografía y sin tildes de verdad
 * («inchado», «imflamado», «moreton», «fievre»), y en inglés. «Urgente», «emergencia» o «ya» no son síntomas.
 */
const SINTOMA = new RegExp(
  [
    // Dolor y molestia («me duele», «dolorcito», «adolorida», «me dolió»), sin «¿duele?» en general (eso no llega aquí: el
    // motivo de salud ya lo decidió el código) ni «molesta» de fastidio («me molesta que no me respondan»).
    String.raw`\b(?:dolor\w*|duel[eo]n?|dolio|dolia|doliendo|dolid[oa]|adolorid\w*|molestias?|punzad\w*)\b`,
    // Hinchazón e inflamación, también sin la h y con m.
    String.raw`\bh?inch(?:ad[oa]s?|azon\w*|o|aron|ando|ada|e)\b|\bi[nm]flam\w*|\bedema\b`,
    // Sangrado, morados, hematomas (no «mi sangre» ni «examen de sangre»).
    String.raw`\bsangr(?:a|an|ando|ado|o)\b|\b(?:sale|salio|bota|boto|botando|tengo|hay|con|mucha) sangre\b|\b(?:moret\w*|morad[oa]s?|amoratad\w*|h?ematoma\w*)\b`,
    // Fiebre, infección, pus.
    String.raw`\b(?:fiebre|fievre|calentura|escalofri\w*|infecc\w*|infeccion|infectad\w*|pus|supur\w*|absceso|botando (?:pus|liquido|materia))\b`,
    // Rojo, caliente, ardor, picazón, ronchas, reacción alérgica.
    String.raw`\b(?:enrojec\w*|rojiz\w*|ardor|arde|ardiendo|quemazon|me quema|picazon|comezon|me pica|ronchas?|urticaria|sarpullido|brote|reaccion alergica|me dio (?:una )?(?:alergia|reaccion)|(?:tuve|tengo|me salio) (?:una )?reaccion)\b`,
    String.raw`\b(?:esta|estan|quedo|quedaron|se (?:me )?puso|se (?:me )?pusieron|muy|super|toda|todo) (?:muy )?(?:roj[oa]s?|calient\w*|negr[oa]s?|blanc[oa]s?|morad[oa]s?)\b`,
    // Mareo, desmayo, vómito, ahogo, adormecimiento.
    String.raw`\b(?:mareo|mareos|maread[oa]s?|mareando|desmay\w*|desvaneci\w*|vomit\w*|nauseas?|ahog\w*|asfixi\w*|entumec\w*|adormec\w*|hormigue\w*)\b`,
    String.raw`\b(?:no (?:puedo|logro|alcanzo a) respirar|me falta (?:el )?aire|no siento (?:la|el|los|las|mi|mis)|vision borrosa|veo borroso|no veo bien|parpado caido|ptosis)\b`,
    // Lesiones y bultos.
    String.raw`\b(?:ampollas?|necrosis|herida|se (?:me )?abrio|bultos?|bolitas?|nodulos?|grumos?|endurec\w*|sintomas?)\b`,
    // Sentirse mal (no «mal con el resultado») y complicaciones propias.
    String.raw`\bme (?:siento|senti|estoy sintiendo) (?:muy |super |re |bastante |demasiado )?(?:mal|fatal|enferm[oa]|maluc[oa]|horrible)\b(?! (?:con|de|por) (?:el|la|lo|los|las|mi|mis|como)\b)|\bmalestar\b|\b(?:tengo|tuve|presento|me dio|me salio) (?:una )?complicacion\b`,
    // En inglés.
    String.raw`\b(?:pain\w*|hurts?|hurting|swell\w*|swollen|bleed\w*|fever|rash|infect\w*|bruis\w*|numb\w*|itch\w*|burning|dizz\w*|faint\w*|vomit\w*|blisters?|allergic reaction|can'?t breathe|short(?:ness)? of breath)\b`,
  ].join('|'),
);

/**
 * R7 (K09): ¿habla de un síntoma o de cómo está una zona del cuerpo (lo de `SINTOMA`)? Para decidir el aviso de urgencias
 * fuera del horario, no para decidir si es un tema de salud (eso es de `hablaDeTemaSensible`). Sobre el texto crudo. Pura.
 */
/**
 * R11c (F2; R11b, D03 y D06): el modelo (camino actual) dejó una marca especializada (`anotar_para_equipo` con motivo `especializado`).
 * Lo pone `AgenteLlm`; `aplicarRedaccionModelo` la convierte en un traspaso al equipo especializado: una marca de salud que pone
 * el modelo escala, nunca se queda en una nota.
 */
export const FLAG_MARCA_NEGOCIO_DEL_MODELO = 'llm_marca_negocio';

export function hablaDeUnaAlerta(texto: string): boolean {
  return SINTOMA.test(normalizar(texto));
}

/**
 * R7 (K09): ¿lleva el aviso de urgencias un traspaso fuera del horario? Solo con un tema de salud, la próxima atención lejos
 * Y un síntoma o un riesgo vital (`sintoma`). `sintoma` sin decir (quien llama no leyó el mensaje): como antes de K09. Pura.
 */
export function avisaUrgencias(cuando: string | null | undefined, opciones: { sensible?: boolean; sintoma?: boolean }): boolean {
  return opciones.sensible === true && opciones.sintoma !== false && cuandoEsLejos(cuando);
}

/**
 * lo que promete que una persona escribe ya (los textos fijos del motor y lo que redacte el modelo, también en
 * inglés). No decide nada: solo se mira en un traspaso fuera del horario de atención.:
 *  · `PROMESA_SIEMPRE` promete aunque la frase no nombre a nadie («Dame un momento», «Ahorita te comunico»…);
 *  · `PROMESA_AMBIGUA` solo cuenta si la misma frase habla de una persona (`HABLA_DE_UNA_PERSONA`): «El ácido
 *    base se ve de inmediato.» (base-conocimiento.json) no es una promesa y se queda.
 */
const PROMESA_SIEMPRE =
  /\b(?:ya te (?:comunico|paso|escribe|atiende)|te (?:comunico|paso|escribe|atiende) ya|la atiende ya|dame un momento|en un moment(?:o|ico)|en unos momentos|enseguida|en seguida|ya (?:le|la|lo|te) (?:paso|pongo en contacto)|ya una (?:asesora|persona)|right away|in a moment|connect(?:ing)? you\b[^.]*\bnow)\b/iu;
const PROMESA_AMBIGUA =
  /\b(?:en unos minutos|en breve|de inmediato|inmediatamente|ahora mismo|ya mismo|ahorita|muy pronto|right now|immediately|shortly|soon|in a few minutes)\b/iu;
const HABLA_DE_UNA_PERSONA = /asesor|persona|equipo|comunic|te escrib|te atiend|contact|advisor|someone|team|connect|transfer/iu;
const MARCA = '\u0000';

/** la promesa de inmediatez de una frase, o `null`. */
function promesaEn(frase: string, previa = ''): RegExpExecArray | null {
  const siempre = PROMESA_SIEMPRE.exec(frase);
  if (siempre) return siempre;
  const ambigua = PROMESA_AMBIGUA.exec(frase);
  return ambigua && (HABLA_DE_UNA_PERSONA.test(frase) || HABLA_DE_UNA_PERSONA.test(previa)) ? ambigua : null;
}

const DIA_EN: Readonly<Record<string, string>> = { hoy: 'today', manana: 'tomorrow', domingo: 'on sunday', lunes: 'on monday', martes: 'on tuesday', miercoles: 'on wednesday', jueves: 'on thursday', viernes: 'on friday', sabado: 'on saturday' };

/**
 * (auditoría): ¿dice ya el texto cuándo escribe una persona? `cuando` tal cual, o el mismo día (en español o en
 * inglés) con la misma hora de apertura a menos de 40 caracteres: «mañana a las 8 a. m.», «tomorrow from 8:00 a.m.».
 * Otro día no cuenta (sería decir una apertura falsa: se añade la verdadera). Pura.
 */
function yaDiceCuando(texto: string, cuando: string): boolean {
  const n = normalizar(texto);
  const c = normalizar(cuando);
  if (n.includes(c)) return true;
  const m = /^(?:el )?(hoy|manana|domingo|lunes|martes|miercoles|jueves|viernes|sabado) desde las? (\d{1,2}):(\d{2})/.exec(c);
  if (!m) return false;
  const [, dia = '', h = '', min = ''] = m;
  const es = dia === 'hoy' || dia === 'manana' ? dia : `el ${dia}`;
  const hora = `${Number(h) % 12 || 12}(?::${min})?\\s*${Number(h) < 12 ? 'a' : 'p'}\\.?\\s*m`;
  return new RegExp(`\\b(?:${es}|${DIA_EN[dia]})\\b[^.]{0,40}\\b${hora}`).test(n);
}

/**
 * (conversación 671): un dato que el cliente necesita y no se puede perder al quitar una promesa: una
 * hora, una fecha, un precio, una cifra, un día o un enlace.
 */
const DATO_UTIL = /\d|https?:\/\/\S+|\bwww\.\S+|\b(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b/iu;
/** (conversación 671): donde puede empezar la oración de la promesa dentro de la frase: «…, y ya…», «… y una asesora…», «…, ya…». */
const ANTES_DE_LA_ORACION = /(?:\s*,\s*|\s+)(?:y|e|pero)\s+|\s*,\s+/giu;

/**
 * (conversación 671): dónde un «;» o un «:» separa dos partes de la frase antes de `hasta`. Los «:» de una hora
 * («1:50», «8:00») o de una URL («https://») no separan nada: cortar ahí dejaba «para las 1.».
 */
function separadores(frase: string, hasta: number): number[] {
  const posiciones: number[] = [];
  for (let i = 1; i < hasta; i++) {
    const c = frase[i];
    if (c === ';') posiciones.push(i);
    if (c !== ':') continue;
    const deHora = /\d/.test(frase[i - 1] ?? '') && /\d/.test(frase[i + 1] ?? '');
    if (!deHora && frase[i + 1] !== '/') posiciones.push(i);
  }
  return posiciones;
}

/** Lo que queda de una frase cortada, con su punto final (sin repetirlo tras «p. m.» ni dejar una coma colgando). */
function cerrarFrase(parte: string): string {
  const t = parte.replace(/[\s,;:]+$/u, '');
  if (!/\p{L}/u.test(t)) return '';
  return /[.!?…]["»”’)\]]*$/u.test(t) ? t : `${t}.`;
}

/**
 * (conversación 671): la frase sin las palabras que prometen inmediatez («ya», «en un momento», «enseguida»…), para
 * cuando no hay dónde cortarla y lleva un dato que no se puede perder. «Ya te comunico» → «Te comunico»; «Dame un momento y
 * te comunico» → «Te comunico». Si lo que queda aún promete o no dice nada, ''.
 */
function sinLasPalabrasDeLaPromesa(frase: string, m: RegExpExecArray): string {
  const dicho = m[0];
  let ini = m.index;
  let fin = m.index + dicho.length;
  const yaDelante = /^ya\s+(?!mismo\b)/iu.exec(dicho);
  const yaDetras = /\s+ya$/iu.exec(dicho);
  const ahoraDetras = /^connect/iu.test(dicho) ? /\s+now$/iu.exec(dicho) : null;
  if (ahoraDetras) ini = fin - ahoraDetras[0].length;
  else if (yaDelante) fin = ini + yaDelante[0].length;
  else if (yaDetras) ini = fin - yaDetras[0].length;
  const izquierda = frase.slice(0, ini).trimEnd();
  let derecha = frase.slice(fin).trimStart();
  // Si lo quitado abría la frase, lo que sigue la abre ahora, con mayúscula y sin la «y» («Ya te comunico…» → «Te comunico…»).
  if (!izquierda || /[.!?…]["»”’)\]]*$/u.test(izquierda)) {
    derecha = derecha.replace(/^(?:y|e)\s+/iu, '').replace(/^([¡¿«“"(]*)(\p{Ll})/u, (_x, signos: string, letra: string) => `${signos}${letra.toUpperCase()}`);
  }
  const queda = `${izquierda} ${derecha}`
    .replace(/\s+/gu, ' ')
    .replace(/\s+([,.;:!?…])/gu, '$1')
    .replace(/,([.!?…])/gu, '$1')
    .replace(/^[\s,;:]+/u, '')
    .trim();
  // H-3: quitar «en un momento» de «te confirmamos la cita» la convertiría en una cita confirmada: se va entera.
  return !/\p{L}/u.test(queda) || promesaEn(queda) || /\bte (?:confirmo|confirmamos|agendo|agendamos|reservo|reservamos|aparto|apartamos|separo|separamos|programo|programamos)\b|\bquedar[aá] (?:confirmad|agendad|reservad|programad|apartad)/iu.test(queda) ? '' : queda;
}

/**
 * lo que queda de una frase que promete inmediatez ('' si se va entera). Conversación 671: nunca se
 * corta por los «:» de una hora, y un dato (la hora, el día, el precio) delante de la promesa se conserva.
 *  1. Sin dato delante: «…: ya te comunico» o «…; ya te comunico», queda lo de antes del último separador (como antes).
 *  2. Con un dato delante («Quedó tu interés para las 1:50 p. m. y ya te comunico con una asesora»): queda la frase hasta
 *     el primer «;», «:», «y», «pero» o coma tras el último dato, o hasta el «ya…» o el «dame un momento» que la abre.
 *  3. Si la frase lleva un dato y no hay dónde cortar, queda la frase sin las palabras de la promesa.
 *  4. Si no, la frase se va entera (en su sitio va cuándo escribe una persona).
 */
function sinLaPromesa(frase: string, m: RegExpExecArray): string {
  const antes = frase.slice(0, m.index);
  const cortes = separadores(frase, m.index);
  if (!DATO_UTIL.test(antes)) {
    const ultimo = cortes.at(-1);
    if (ultimo !== undefined) return cerrarFrase(antes.slice(0, ultimo));
    return DATO_UTIL.test(frase) ? sinLasPalabrasDeLaPromesa(frase, m) : '';
  }
  let ultimoDato = 0;
  for (const d of antes.matchAll(new RegExp(DATO_UTIL.source, 'giu'))) ultimoDato = (d.index ?? 0) + d[0].length;
  // H-5: un «;» o «:» de verdad después del dato manda (se conserva todo lo de antes, como antes del arreglo).
  const sep = cortes.filter((i) => i >= ultimoDato);
  if (sep.length) return cerrarFrase(antes.slice(0, Math.max(...sep)));
  const tras = [...antes.matchAll(ANTES_DE_LA_ORACION)].map((b) => b.index ?? 0).filter((i) => i >= ultimoDato);
  if (tras.length) return cerrarFrase(antes.slice(0, Math.min(...tras)));
  if (/^(?:ya|dame)\s/iu.test(m[0])) return cerrarFrase(antes);
  return sinLasPalabrasDeLaPromesa(frase, m);
}

/**
 * el texto de un traspaso fuera del horario de atención. De cada frase que promete inmediatez queda lo que no es la
 * promesa (`sinLaPromesa`: «… no puedo darte indicaciones profesionales.», «Quedó tu interés para las 1:50 p. m.»; nada si toda
 * ella es la promesa), y en el sitio de la primera va `textoCuandoEscribe(cuando)`, salvo que el texto ya lo diga
 * (`yaDiceCuando`); sin ninguna, se añade al final. Las demás frases y líneas quedan intactas. Con `cuando` nulo (en horario
 * o sin la hora), el texto tal cual. Idempotente. Pura.
 */
export function sinPromesaInmediata(texto: string, cuando: string | null | undefined, opciones: { sensible?: boolean; sintoma?: boolean } = {}): string {
  if (!cuando) return texto;
  // R6 (H18): con un tema de salud y la próxima atención lejos, el aviso lleva la línea de urgencias (R11c Q2: y cuándo).
  // R7 (K09): solo con un síntoma o un riesgo vital (`sintoma`). Si quien llama no lo sabe y el texto ya dice el día real en
  // que escribe una persona, quien lo escribió (el cerebro, que sí leyó el mensaje) ya decidió que no hay síntoma: no se le
  // añade urgencias a un traspaso honesto sin síntoma (un resultado que no le gustó, «es urgente» sin nada del cuerpo).
  const urgencias = avisaUrgencias(cuando, opciones) && (opciones.sintoma === true || !yaDiceCuando(texto, cuando));
  let marcada = false;
  const lineas = texto.split('\n').map((linea) => {
    if ((!PROMESA_SIEMPRE.test(linea) && !PROMESA_AMBIGUA.test(linea)) || /^\s*(?:[-•*·]|\d{1,2}[.)])\s+/.test(linea)) return linea;
    const frases = frasesDe(linea, { horaCierra: true });
    // H-1/H-2 (auditoría): una promesa ambigua tras una hora («…3 p. m. Ahorita te confirma.») mira la
    // persona en la frase anterior, y lo que queda de una frase no puede seguir prometiendo.
    const previa = (i: number) => (i > 0 && /(?:[ap]\.\s?m|\d)\.$/iu.test(frases[i - 1] ?? '') ? frases[i - 1] : '');
    if (!frases.some((frase, i) => promesaEn(frase, previa(i)))) return linea;
    return frases
      .map((frase, i) => {
        const m = promesaEn(frase, previa(i));
        if (!m) return frase;
        const resto = sinLaPromesa(frase, m);
        const queda = promesaEn(resto) ? '' : resto;
        const marca = marcada ? '' : MARCA;
        marcada = true;
        return [queda, marca].filter(Boolean).join(' ');
      })
      .filter(Boolean)
      .join(' ');
  });
  // R11c Q2 (V04, conv. 574: «me arde mucho la cara desde el plan de cuidado» un domingo, con el lunes festivo): el texto del motor
  // traía la línea corta de urgencias y, al ver «urgencias», no se añadía nada: no supo que nadie le escribe hasta el
  // martes. Fuera de horario se dice SIEMPRE cuándo escribe una persona; con un síntoma, la línea corta pasa a ser la larga
  // («no esperes a que te escribamos»), y la larga se añade si el texto no habla ya de urgencias.
  const conLaLarga = urgencias ? lineas.map((l) => l.replace(LINEA_CORTA_DE_URGENCIAS, TEXTO_URGENCIAS_FUERA_DE_HORARIO)) : lineas;
  const limpio = conLaLarga.join('\n');
  // sin «El equipo atiende el chat el martes…»: el traspaso es interno. Se quitan
  // las promesas de inmediatez y, con un síntoma, va la línea de urgencias.
  const cuandoEscribe = '';
  const lineaDeUrgencias = urgencias && !/urgencias|emergency room/i.test(limpio) ? TEXTO_URGENCIAS_FUERA_DE_HORARIO : '';
  const aviso = [cuandoEscribe, lineaDeUrgencias].filter(Boolean).join(' ');
  // Solo se retoca la línea donde va el aviso: las demás quedan intactas (también sus espacios).
  if (marcada) {
    const sinMarca = conLaLarga.map((l) => (l.includes(MARCA) ? l.replace(MARCA, aviso).replace(/ {2,}/g, ' ').trim() : l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    // si todo el texto era la promesa («Listo, ya le paso tu caso a una asesora.»), algo natural, sin anunciar nada.
    // Lo mismo si solo queda una interjección («¡Claro!», «Listo 🌸»).
    const palabras = sinMarca.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
    return palabras.length > 2 ? sinMarca : TEXTO_SOLO_PROMESA;
  }
  if (!aviso) return limpio;
  // Cuándo escribe una persona va delante de la línea larga que ya está en el texto («…te escribe el martes… Si tienes un
  // síntoma fuerte…, no esperes a que te escribamos»).
  if (!lineaDeUrgencias && limpio.includes(TEXTO_URGENCIAS_FUERA_DE_HORARIO)) return limpio.replace(TEXTO_URGENCIAS_FUERA_DE_HORARIO, `${aviso} ${TEXTO_URGENCIAS_FUERA_DE_HORARIO}`);
  // sin una promesa que reemplazar, cuándo atiende el equipo va delante de la línea corta de urgencias, no después.
  const corta = limpio.indexOf(LINEA_CORTA_DE_URGENCIAS);
  if (!lineaDeUrgencias && corta >= 0) {
    const antes = limpio.slice(0, corta);
    return `${antes.trimEnd()}${antes.endsWith('\n') ? '\n\n' : ' '}${aviso}${antes.endsWith('\n') ? '\n\n' : ' '}${limpio.slice(corta)}`;
  }
  return limpio.includes('\n') ? `${limpio.trimEnd()}\n\n${aviso}` : `${limpio.trimEnd()} ${aviso}`;
}
/** lo que queda cuando el texto entero era la promesa de que una persona le escribe ya. */
export const TEXTO_SOLO_PROMESA = 'Listo, quedó anotado 🌸';
/** R11c Q2: la línea corta de urgencias de los textos del motor (TEXTO_ALERTA_URGENCIAS, motor/reglas.ts). */
const LINEA_CORTA_DE_URGENCIAS = 'Si tienes un síntoma fuerte o que empeora, acude a urgencias.';
