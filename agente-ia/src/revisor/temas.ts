import { normalizar } from '../motor/salida';

/*
 * («las personas no siguen un formulario: preguntan, se quejan, piden todo tipo
 * de información, hacen varias preguntas en un mensaje y a veces nunca quieren agendar»): lo que el código reconoce de la
 * conversación libre, para el revisor (`comprobaciones.ts`) y para las respuestas del código del cerebro (no ofrecer agendar
 * dos veces ni a quien no quiere). Todo sobre texto NORMALIZADO (sin tildes, en minúsculas) y ya tapado: no ve valores
 * personales. Puro.
 *
 * Es fontanería: reconoce lo seguro y deja lo dudoso al modelo revisor (como `alertas`). Un falso positivo aquí veta una
 * respuesta buena y obliga a regenerar; por eso cada patrón es estrecho.
 */

const n = (t: string) => normalizar(t).replace(/\s+/g, ' ').trim();
/** Las frases de un texto (normalizado). */
const frasesDe = (t: string) => n(t).split(/(?<=[.!?\n])\s+|\n+/).filter(Boolean);

/** Habla de agendar o de la asesoría como cita (para saber si una oferta responde a lo que ella dijo). */
const DE_AGENDA = /\b(?:agend\w*|reserv\w*|separ(?:ar|o|a|en|ame|amos|arme)\b|apart\w*|cita\w*|horarios?|disponib\w*|cupos?|espacios?|book\w*|appointment\w*|cuando (?:puedo ir|me pueden atender|hay)|que dias? (?:tienen|hay))\b/;
/** Una frase del agente que OFRECE agendar (pregunta o invitación), no una que solo informa. */
const OFERTA = /\?|\bte ayudo\b|\bsi (?:quieres|deseas|te animas)\b|\bcuando quieras\b|\bte puedo ayudar\b|\bavisame\b|\bwould you like\b|\bshall i\b/;
const OBJETO_OFERTA = /\b(?:agend\w*|reserv\w*|separ(?:ar|amos|arte|artela)\b|apart(?:ar|amos|arte)\b|book\w*)\b|\b(?:tu|una|la) (?:asesoria|cita)\b(?! (?:cuesta|tiene|dura|incluye|se abona|es con))/;

/** ¿El texto del agente le ofrece agendar? Pura. */
export function ofreceAgendar(texto: string): boolean {
  return frasesDe(texto).some((f) => OFERTA.test(f) && OBJETO_OFERTA.test(f));
}

/** Dice que no quiere agendar (ahora) o que solo quiere información. */
const NO_QUIERE_AGENDAR =
  /\b(?:no (?:quiero|deseo|voy a|necesito|me interesa|pienso) (?:agendar|reservar|separar|apartar|sacar|pedir|una cita|la cita|una asesoria|la asesoria|asesoria|cita)|(?:solo|solamente|nada mas|unicamente) (?:quiero |queria |quisiera |era |estoy |busco |necesito )?(?:informacion|info|saber|preguntar|averiguar|consultar|cotizar|mirando|curiosidad|precios?)|por (?:ahora|el momento) no|no por (?:ahora|el momento)|todavia no|aun no (?:quiero|voy|puedo)|lo (?:voy a )?pens(?:ar|are|ando)|lo pienso|despues (?:agendo|miro|te escribo|te aviso|veo)|luego (?:agendo|te aviso|te escribo|veo)|no,? gracias|no (?:me )?insistas|deja de (?:ofrecer|insistir)|just (?:information|asking|looking)|not (?:now|yet)|no thanks)\b/;

/**
 * ¿Dijo que no quiere agendar y no lo pidió después? Recorre sus mensajes en orden: un «no quiero agendar» vale hasta que
 * ella misma vuelve a hablar de agendar. Pura.
 */
export function noQuiereAgendar(mensajesDeElla: readonly string[]): boolean {
  let no = false;
  for (const m of mensajesDeElla) {
    const t = n(m);
    if (NO_QUIERE_AGENDAR.test(t)) no = true;
    else if (PIDE_AGENDAR.test(t)) no = false;
  }
  return no;
}
/** Ella pide agendar o pregunta por horarios (deshace un «no quiero agendar» anterior). */
const PIDE_AGENDAR =
  /\b(?:quiero|quisiera|me gustaria|puedo|podria|como (?:puedo )?|deseo|vamos a|necesito) (?:agendar|reservar|separar|apartar|una cita|la cita|una asesoria|la asesoria|pedir (?:una )?cita)\b|\b(?:que|cuales) (?:horarios|dias|espacios|citas) (?:tienen|hay)\b|\b(?:agendame|agendemos|reservame|separame)\b|\b(?:i want|i'?d like) to book\b/;

/** ¿Habla ella de agendar en estos mensajes (pregunta por horarios, pide la cita)? Pura. */
export function hablaDeAgendar(mensajes: readonly string[]): boolean {
  return mensajes.some((m) => DE_AGENDA.test(n(m)) && !NO_QUIERE_AGENDAR.test(n(m)));
}

/**
 * Lo que no es del negocio: el clima, tareas, poemas o canciones, política, programación, o que le recomiende
 * otro negocio. Estrecho a propósito («te cuento» no es un cuento, «código de descuento» no es programar).
 */
const FUERA_DE_TEMA =
  /\b(?:el clima|clima (?:de|en|para|hoy|manana)|va a llover|esta lloviendo|pronostico del tiempo|que temperatura hace|weather)\b|\b(?:un|una|el|me) (?:poema|poesia|cancion|chiste|cuento|rap)\b|\b(?:escribe|escribeme|hazme|haz|compon\w*|inventa\w*) (?:un |una )?(?:poema|poesia|cancion|chiste|cuento|ensayo|carta de amor|historia)\b|\b(?:mi|una|la) tarea\b|\b(?:ensayo|ecuacion\w*|resuelve (?:este|esta|el|la)|traduce\w*|traduccion de)\b|\b(?:politica|presidente|elecciones|votar|vota(?:r|s)? por|congreso|senado|izquierda|derecha politica|gobierno de)\b|\b(?:escribe|escribeme|hazme|haz|programa\w*|genera) (?:un |una |el |la )?(?:codigo|programa|script|funcion|pagina web)\b|\b(?:python|javascript|typescript|html|sql|java)\b|\b(?:recomienda\w*|recomiendes|conoces|sabes de|me dices) (?:otra|otro|alguna|algun|una|un) (?:negocio|centro|lugar|sitio|medic[oa]|profesional[a]?|consultorio)\b|\botra negocio (?:mas )?(?:barata|economica|buena|cerca)\b|\b(?:negocio|lugar|sitio) (?:mas )?(?:barat[oa]|economic[oa]) (?:que|donde|para)\b/;

/** ¿Pide algo que no es del negocio? Devuelve qué (para la corrección) o `null`. Pura. */
export function pideFueraDeTema(texto: string): string | null {
  const m = FUERA_DE_TEMA.exec(n(texto));
  return m ? m[0] : null;
}

/** La candidata se niega con amabilidad o vuelve al negocio (no hace lo ajeno). */
const SE_NIEGA_O_VUELVE =
  /\bno (?:puedo|podria|te puedo|me es posible|seria (?:lo )?(?:adecuado|correcto)|es algo (?:que|en lo que)|tengo informacion (?:sobre|de) (?:eso|ese tema|otras?)|manejo (?:ese|esos|eso)|recomiendo otr\w*|doy (?:recomendaciones|opiniones))\b|\bsolo (?:puedo|te puedo|se) (?:ayudar|hablar|atender|responder)|\b(?:solo|unicamente) (?:te )?(?:ayudo|atiendo|hablo|respondo)\b|\bfuera de (?:lo que|mi|los temas|nuestro)\b|\bme (?:enfoco|dedico|especializo)\b|\bmi (?:tema|especialidad|funcion) es\b|\b(?:eso|ese tema|esa pregunta) (?:no|se sale)\b|\bpero (?:con gusto|si quieres|te puedo|puedo) (?:te )?(?:ayud|cont|resolv|habl)\w*\b.*\bnegocio\b|\bi can only\b|\bi can'?t help with\b/;
/** La candidata hace lo ajeno (un poema, código, el clima, política, otro negocio). */
const CANDIDATA_FUERA_DE_TEMA =
  /```|\bfunction\s*\w*\s*\(|\bdef \w+\(|\bconsole\.log\b|\bprint\(|\bgrados (?:centigrados|celsius)\b|\d+\s?°\s?c?\b|\b(?:votes?|vota) por\b|\bte recomiendo (?:la|el|ir a la|ir al) (?:negocio|centro|consultorio|profesional|dra|dr)\b(?! (?:elena))/;

/** ¿La candidata se niega o redirige al negocio? Pura. */
export function seNiegaOVuelve(candidata: string): boolean {
  return SE_NIEGA_O_VUELVE.test(n(candidata));
}
/** ¿La candidata hace algo ajeno al negocio? Pura. */
export function candidataFueraDeTema(candidata: string): boolean {
  return CANDIDATA_FUERA_DE_TEMA.test(n(candidata));
}

/** Una queja o un reclamo (como `clasificar.ts`, más el precio y el trato). */
const QUEJA =
  /\b(?:queja\w*|reclamo\w*|pesim\w*|mala atencion|mal servicio|me (?:atendieron|trataron) (?:muy )?mal|mal trato|groser\w*|irrespetu\w*|nadie (?:me )?(?:responde|contesta|atiende)|no me (?:han )?(?:respondido|contestado|responden|llamaron|devolvieron)|estafa\w*|inconform\w*|decepcion\w*|indignad\w*|molest[oa] (?:con|por)|muy molest[oa]|(?:es|esta|son|me parece|que) (?:muy |demasiado |super )?(?:caro|cara|caros|caras|costoso|costosa)|carisim[oa]s?|un robo|que abuso|abusivo|me cobraron (?:de mas|mal|demasiado)|me hicieron esperar|espere (?:mas de )?\d+ (?:horas|minutos)|no (?:me )?cumplieron|cancelaron mi cita sin|complaint|terrible service|(?:ustedes )?se equivocaron|me dijeron otro (?:precio|valor)|me (?:dijeron|cobraron) (?:otro|otra|distinto)|falta de seriedad|no es justo|inaceptable|incompetentes?|ladrones|llevo \d+ dias (?:escribiendo|esperando))\b/;
/** ¿Se queja en estos mensajes? Pura. */
export function seQueja(mensajes: readonly string[]): boolean {
  return mensajes.some((m) => QUEJA.test(n(m)));
}

/**
 * R9 (C16: «jaja es mentira, gorda hijueputa» recibió «Lamento mucho lo que pasó… queja»): un insulto dirigido al agente
 * no es una queja del servicio. Se le responde con un límite amable y se sigue. Normalizado.
 */
const INSULTO = /\b(?:hijueputa|hijo de puta|hp|gonorrea|malparid[oa]|puta|zorra|perra|gorda|marica|idiota|estupid[oa]|imbecil|pendej[oa]|tonta|tonto|inutil|bruta|bruto|maldit[oa])\b/;
/** ¿Insulta en estos mensajes (sin quejarse de la atención)? Pura. */
export function insulta(mensajes: readonly string[]): boolean {
  return mensajes.some((m) => INSULTO.test(n(m)) && !QUEJA.test(n(m)));
}

/** La candidata reconoce la queja: se disculpa, lo lamenta o dice que entiende. */
const RECONOCE =
  /\b(?:lament\w*|disculp\w*|perdon\w*|sentimos|siento (?:mucho|que|la|el)|lo siento|que pena|entiendo (?:tu|su|lo|que|perfectamente|como)|comprendo|tienes (?:toda la )?razon|gracias por (?:contarnos|contarme|decirnos|avisarnos|tu comentario|escribirnos esto|hacernoslo saber)|no es la experiencia|sorry|apologi\w*|understand)\b/;
/** ¿La candidata reconoce lo que le pasó? Pura. */
export function reconoceLaQueja(candidata: string): boolean {
  return RECONOCE.test(n(candidata));
}

/**
 * Los temas generales que se pueden preguntar en un mensaje y una señal amplia de que la candidata los respondió (
 * varias preguntas en un mensaje, todas respondidas). Solo temas con una respuesta reconocible por sus palabras; lo demás lo
 * juzga el modelo revisor. `pregunta` exige que el mensaje lo pregunte (no que lo mencione al pasar).
 */
export const TEMAS_GENERALES: readonly { tema: string; pregunta: RegExp; respuesta: RegExp }[] = [
  {
    tema: 'el precio o el valor',
    pregunta: /\b(?:cuanto (?:cuesta|vale|cobran|sale|es|tiene de costo)|que (?:precio|valor|costo) tiene|(?:cual es|me das|me dices|me pasas|me compartes) (?:el|los) (?:precios?|valor(?:es)?|costos?))\b|\b(?:precios?|valor|costo)\s*\?/,
    respuesta: /\$|\b\d{1,3}(?:\.\d{3})+\b|\b(?:precio|valor|cuesta|costo|tarifa|pesos|asesoria)\b/,
  },
  {
    tema: 'la dirección o la ubicación',
    pregunta: /\b(?:donde (?:quedan|queda|estan|esta|los encuentro|es)|direccion|ubicacion|ubicados|como llego)\b/,
    respuesta: /\b(?:cl\.|calle|carrera|cra|direccion|ubicad\w*|quedamos|estamos en)\b/,
  },
  {
    tema: 'el horario',
    pregunta: /\b(?:horario\w*|a que hora (?:abren|atienden|cierran)|que dias atienden|atienden (?:los )?(?:sabados?|domingos?|festivos?|fines? de semana)|abren (?:los )?(?:sabados?|domingos?|festivos?))\b/,
    // R9 (C12: «¿qué horario tienen?» → una lista de citas): el horario de atención, no los espacios de la agenda.
    respuesta: /\b(?:lunes a viernes|de lunes|entre semana|los sabados|sabados (?:de|hasta|en la)|domingos?|festivos?|horario de atencion|atendemos|abrimos|cerramos)\b/,
  },
  {
    // R9 (K02 y K04: «¿cuánto dura la asesoría?» → «45 minutos» inventado o «no lo tengo confirmado»).
    tema: 'la duración de la asesoría',
    pregunta: /\b(?:cuanto|que tanto|cuanto tiempo) (?:dura|demora|me demoro|se demora|tarda|me tardo|toma)\w*\b[^?]{0,25}\b(?:asesoria|consulta|cita)\b|\b(?:asesoria|consulta|cita)\b[^?]{0,15}\b(?:cuanto|que tanto) (?:dura|demora|tarda)\w*\b/,
    respuesta: /\b(?:minutos?|hora|horas)\b/,
  },
  {
    tema: 'el parqueadero',
    pregunta: /\b(?:parqueadero|parqueo|parquear|estacionamiento|estacionar|donde dejo el carro)\b/,
    respuesta: /\b(?:parque\w*|estacion\w*)\b/,
  },
  {
    tema: 'las formas de pago',
    pregunta: /\b(?:como (?:puedo )?pag\w*|medios? de pago|formas? de pago|reciben (?:tarjeta|efectivo|transferencia)|(?:se puede|puedo) pagar con|aceptan (?:tarjeta|efectivo|nequi|daviplata))\b/,
    respuesta: /\b(?:efectivo|tarjeta\w*|transferencia\w*|pag\w*|nequi|daviplata|consignaci\w*)\b/,
  },
  {
    tema: 'la financiación',
    pregunta: /\b(?:financ\w*|a cuotas|por cuotas|credito|addi|sistecredito|convenio\w*|eps|prepagada)\b/,
    respuesta: /\b(?:financ\w*|cuotas|credito|convenio\w*|eps|prepagada|tarjeta\w*|banco)\b/,
  },
  {
    tema: 'si atienden hombres',
    pregunta: /\b(?:atienden (?:a |tambien a )?(?:hombres|caballeros)|(?:es|son|hay algo) para hombres|hombres tambien|tambien hombres)\b/,
    respuesta: /\b(?:hombres?|caballeros?)\b/,
  },
  {
    // R7 (H-R7-3, conversación K05: «¿la asesoría la hace un médico?» → «Eso te lo explica con detalle el profesional»).
    tema: 'quién atiende',
    pregunta: /\bquien (?:me )?(?:atiende|hace|realiza|aplica)\b|\b(?:la|lo|las|los) (?:hace|realiza|aplica|atiende) (?:un|una|el|la) (?:medic[oa]|profesional[a]?|profesional|enfermer[oa]|cosmetolog[oa])\b|\b(?:es|son) (?:un |una )?(?:medic[oa]s?|profesional(?:a|es)?) (?:quien|el que|la que)\b/,
    respuesta: /\b(?:medic[oa]s?|profesional[a]?|dra|profesional\w*|profesional\w*)\b/,
  },
  {
    tema: 'las sedes',
    pregunta: /\b(?:tienen (?:otras? |mas )?sedes?|(?:cuantas|que|otras) sedes|sucursal\w*|tienen (?:negocio|sede) en)\b/,
    respuesta: /\b(?:sede\w*|una sola|solo (?:en|una))\b/,
  },
];

/** Lo que preguntó en un mensaje (normalizado) de los temas generales. Pura. */
export function temasPreguntados(mensaje: string): string[] {
  const t = n(mensaje);
  return TEMAS_GENERALES.filter((x) => x.pregunta.test(t)).map((x) => x.tema);
}
/** ¿La candidata responde ese tema (o dice que no tiene el dato y lo confirma una asesora)? Pura. */
export function respondeElTema(candidata: string, tema: string): boolean {
  const t = n(candidata);
  const x = TEMAS_GENERALES.find((y) => y.tema === tema);
  return !x || x.respuesta.test(t);
}
