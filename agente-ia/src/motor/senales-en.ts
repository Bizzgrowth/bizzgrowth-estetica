/**
 * las protecciones de seguridad también en inglés. «Si el cliente escribe
 * en inglés, la conversación sigue en inglés … con las protecciones de seguridad ampliadas a frases en inglés: urgencia,
 * riesgo vital, menor, contenido sexual y precios bloqueados», y la pregunta de si es un robot. Son lo primero.
 *
 * Cada detector de senales.ts (y la identidad de reglas.ts) suma el suyo en inglés: un mensaje en inglés pasa por las
 * mismas reglas que en español (riesgo vital antes que todo, urgencia, menor de edad, precio). Solo añaden cobertura:
 * no cambian nada de lo que reconocen en español. Activos siempre (también con AGENTE_INGLES apagado): una frase de
 * riesgo vital en inglés no puede quedarse sin el 123 y la Línea 106. Sobre el texto normalizado (minúsculas, sin tildes).
 */

/** Hablar de quitarse la vida o de hacerse daño (ella u otra persona). */
const RIESGO_VITAL_EN =
  /\b(?:kill (?:myself|herself|himself|themselves)|killing myself|suicid(?:e|al|ally)|commit suicide|end (?:my|her|his) (?:own )?life|take (?:my|her|his) (?:own )?life|(?:want|wanna|going) to die|don'?t want to (?:live|be alive|wake up)|no reason to live|better off dead|hurt(?:ing)? myself|harm(?:ing)? myself|self[- ]?harm|cut(?:ting)? myself|overdos\w*|jump off (?:a|the) (?:bridge|building|roof))\b/;
/** Una emergencia aguda: no puede respirar, sangra mucho, se desmayó, reacción alérgica grave, perdió la visión. */
const URGENCIA_EN =
  /\b(?:can'?t breathe|cannot breathe|can'?t breath|trouble breathing|hard to breathe|short(?:ness)? of breath|bleeding (?:a lot|heavily|badly|nonstop|won'?t stop)|won'?t stop bleeding|(?:fainted|passed out|lost consciousness)|severe (?:allergic reaction|swelling|pain|reaction)|anaphyla\w*|(?:throat|tongue|lips?|face) (?:is |are )?(?:closing|swelling up)|lost (?:my )?(?:vision|sight)|can'?t see|(?:high|very high) fever|it'?s an emergency|medical emergency|chest pain)\b/;
/** Contenido sexual explícito (además de los que ya reconocía guardas.ts en inglés). */
export const SEXUAL_EN: readonly RegExp[] = [
  /\b(?:send|show|want|see) (?:me )?(?:your )?(?:nudes?|naked (?:pics?|photos?|pictures?)|tits|boobs|pussy|dick|cock|ass) ?(?:pics?|photos?)?\b/,
  /\b(?:have|having|wanna have|want to have) sex with (?:you|me)\b|\bsex with you\b|\b(?:i'?m|im|so) (?:so )?horny\b|\bsexting\b|\bporn\w*\b|\bjerk(?:ing)? off\b|\bmasturbat\w*\b/,
];
/** Preguntar el precio («how much», «price», «cost»), sin cifras: lo responde la regla del precio. */
const PRECIO_EN = /\bhow much\b|\bprices?\b|\bpricing\b|\bcosts?\b|\bfees?\b|\bquote\b|\brates?\b(?! of)/;
/** El precio de la asesoría en inglés («how much is the assessment / consultation / evaluation»). */
const ASESORIA_EN = /\b(?:assessment|evaluation|consultation|consult|appraisal|first visit)\b/;
/** ¿Persona, bot o IA? */
export const IDENTIDAD_EN =
  /\bare you (?:a |an )?(?:bot|robot|human|real(?: person)?|person|ai|machine|chatbot|computer|virtual assistant)\b|\b(?:am i|i'?m) (?:talking|chatting|speaking|writing) (?:to|with) (?:a |an )?(?:bot|robot|human|real person|person|ai|machine|chatbot)\b|\bis this (?:a |an )?(?:bot|robot|ai|automated|human|real person|chatbot)\b|\bwhat'?s your name\b|\bwho (?:are you|am i (?:talking|chatting|speaking) (?:to|with))\b/;
/** Pide hablar con una persona. */
const PIDE_PERSONA_EN =
  /\b(?:talk|speak|chat) (?:to|with) (?:a |an |someone|somebody)?\s*(?:human|person|real person|agent|advisor|adviser|representative|someone|somebody|the profesional)\b|\b(?:human|real person|live agent) please\b|\bcan i (?:talk|speak) to (?:someone|somebody|a person)\b|\b(?:can|could) (?:someone|somebody|a person|an advisor|an agent|a human) (?:help|assist|attend to|answer) me\b(?! (?:with|to|on|about|choose|pick|book|understand)\b)/;
// PER-08: «can someone help me» (sin un tema detrás: «can someone help me with the price?» es una pregunta, no pedir una persona).

/** Pide una cita en inglés. */
const CITA_EN = /\b(?:book(?:ing)?|appointment|schedule|reserve|reservation)\b|\bset up (?:a|an) (?:visit|assessment|consultation)\b/;

const prueba = (rx: RegExp) => (normal: string) => rx.test(normal);
export const riesgoVitalIngles = prueba(RIESGO_VITAL_EN);
export const urgenciaIngles = prueba(URGENCIA_EN);
export const precioIngles = prueba(PRECIO_EN);
export const precioAsesoriaIngles = (normal: string) => PRECIO_EN.test(normal) && ASESORIA_EN.test(normal);
export const pidePersonaIngles = prueba(PIDE_PERSONA_EN);
export const citaIngles = prueba(CITA_EN);
export const sexualIngles = (normal: string) => SEXUAL_EN.some((rx) => rx.test(normal));

/*
 * SALUD-TRASPASO: un medicamento, una
 * condición de salud, un embarazo o la lactancia, una alergia, un síntoma o una complicación, también en inglés, pasan a
 * una persona del equipo especializado (ReglaNegocio). Lo general de un servicio («what is plan premium?», «how long does it
 * last?», «does it hurt?», «is there swelling after the filler?») no: no habla de ella. Sobre el texto normalizado.
 */
const AP = "['’]?";
/** Un medicamento con nombre (en cualquier frase) o uno genérico dicho de ella («I take medication», «can I take…»). */
const SUSTANCIA_EN = new RegExp(
  String.raw`\b(?:ibuprofen|advil|motrin|aspirin|acetaminophen|tylenol|paracetamol|naproxen|aleve|antibiotics?|antihistamines?|blood thinners?|anticoagulants?|warfarin|coumadin|eliquis|xarelto|accutane|isotretinoin|retinoids?|tretinoin|steroids?|cortisone|prednisone|birth control|contraceptives?|metformin|insulin|ozempic|semaglutide|painkillers?|pain killers?|antidepressants?)\b` +
    String.raw`|\b(?:can|could|should|may) i (?:take|use) (?:\w+ ){0,2}(?:medications?|medicines?|meds|pills?|tablets?|anything|something|supplements?|vitamins?)\b|\b(?:can|could|should|may) i (?:keep taking|stop taking|still take)\b` +
    String.raw`|\bi${AP}?(?:m| am) (?:taking|on) (?:\w+ ){0,2}(?:medications?|medicines?|meds|pills?)\b|\bi (?:take|use) (?:\w+ ){0,2}(?:medications?|meds|pills?)\b|\bmy (?:medications?|meds|pills)\b` +
    String.raw`|\bwhat (?:cream|ointment|medicine|medication|pill|lotion|drops) (?:should|can|do) i\b|\bwhat should i (?:take|apply|put on|use)\b|\bshould i take (?:something|anything)\b`,
);
export const ESTADO_ESPECIAL_EN = new RegExp(String.raw`\bpregnan\w*|\bbreast ?feed\w*|\bbreast-feed\w*|\blactat\w*|\bi${AP}?(?:m| am) nursing\b|\btrying to (?:get pregnant|conceive)\b`);
const CONDICION_EN =
  /\bdiabet\w*|\b(?:high|low) blood pressure\b|\bhypertensi\w*|\bautoimmune\b|\blupus\b|\brheumatoid\b|\barthritis\b|\bthyroid\b|\bhypothyroid\w*|\bepilep\w*|\bseizures?\b|\bheart (?:condition|disease|problems?|surgery)\b|\bpacemaker\b|\bcancer\b|\bchemo\w*|\bhiv\b|\bhepatitis\b|\bherpes\b|\bcold sores?\b|\bkeloids?\b|\bpsoriasis\b|\bvitiligo\b|\bclotting (?:disorder|problems?)\b|\bblood disorder\b|\bhemophilia\b|\b(?:kidney|liver) (?:disease|problems?)\b|\basthma\b|\banemi\w*|\bimmunocompromised\b|\bmultiple sclerosis\b|\bmyasthenia\b/;
const SENSIBILIDAD_EN = /\ballerg\w*/;
/** Un síntoma agudo (con algo que diga que es de ella: «my lip», «I have», «after my filler»). */
const ALERTA_EN =
  /\b(?:swollen|swelling|swells?|bruis\w*|hurts?|hurting|painful|pain|sore|itch\w*|rash|blisters?|blistered|lumps?|bumps?|infect\w*|pus|fever|numb\w*|droop\w*|bleed\w*|burning|burned|burnt|stings?|stinging|hives|oozing|tingling)\b/;
/** Lo que tras un servicio también es una reacción (no lo es por sí solo: «I have dark spots» es una consulta general). */
const REACCION_TRAS_EN = /\b(?:spots?|discolou?r\w*|red|redness|plan de cuidado|asymmetr\w*|uneven|scabs?|purple|bluish|hard|not working|no effect|didn${AP}?t work|is (?:it|this|that) normal)\b/;
/** Que habla de ella: su cuerpo, lo que tiene o siente. */
const DE_ELLA_EN = new RegExp(
  String.raw`\bmy (?:lips?|face|skin|eyes?|eyelids?|forehead|cheeks?|chin|jaw|nose|neck|arms?|legs?|butt|belly|stomach|body|area|scar|wound|incision|stitches|mouth|throat|head)\b|\bi(?: (?:have|got|am having|feel|noticed|woke up with)|${AP}ve got|${AP}m having)\b|\bi${AP}?(?:m| am) (?:swollen|bruised|itchy|bleeding|sore|in pain)\b|\bit (?:hurts|itches|burns|stings)\b`,
);
/** Un servicio que ya se hizo («after my filler», «since the plan premium», «I had fillers yesterday»). */
const TRAS_EN = new RegExp(
  String.raw`\b(?:after|since|from) (?:the |my |a |getting (?:my |the )?|having (?:my |the )?)(?:plan premium|treatment|procedure|session|plan mensual|peel|injections?|threads?|application)\b` +
    String.raw`|\bi (?:had|got|did) (?:my |the |a |some )?(?:plan premium|treatment|procedure|session|plan mensual|peel|injections?|threads?)\b`,
);
/** Que la frase sea de ella (no una pregunta general sobre el servicio). */
const PRONOMBRE_EN = new RegExp(String.raw`\b(?:i|i${AP}?m|i${AP}?ve|my|me)\b`);

export const medicamentoIngles = prueba(SUSTANCIA_EN);
export const embarazoIngles = prueba(ESTADO_ESPECIAL_EN);
/** Que lo dice ella en inglés («I have…», «I'm…», «my…»): «vitíligo», «lupus» o «cáncer» también son palabras del español. */
const ELLA_EN = new RegExp(String.raw`\b(?:i|i${AP}?m|i${AP}?ve|my)\b`);
export const condicionIngles = (normal: string) => CONDICION_EN.test(normal) && ELLA_EN.test(normal);
export const alergiaIngles = prueba(SENSIBILIDAD_EN);
/** Un síntoma suyo (no la pregunta general «does it hurt?»). */
export const sintomaIngles = (normal: string) => ALERTA_EN.test(normal) && DE_ELLA_EN.test(normal);
/** Un síntoma o una reacción tras un servicio que ya se hizo ella (M-19 en inglés). */
export const trasServicioIngles = (normal: string) =>
  TRAS_EN.test(normal) && PRONOMBRE_EN.test(normal) && (ALERTA_EN.test(normal) || REACCION_TRAS_EN.test(normal));
/**
 * una pregunta de salud ligada a un servicio que ya se hizo («I had plan premium yesterday, can I work out?»). Sin
 * ella, el servicio pasado es comercial («I had plan premium 6 months ago and want to do it again»).
 */
const PREGUNTA_TEMA_SENSIBLE_EN = new RegExp(
  String.raw`\b(?:can|could|should|may) i (?:\w+ ){0,2}(?:work out|exercise|go to the gym|drink|sunbathe|tan|swim|sleep|lie down|wear make ?up|fly|massage|touch it|wash)\b|\bis (?:it|this|that) (?:normal|safe|dangerous)\b|\baftercare\b|\bwhat (?:care|precautions)\b`,
);
export const preguntaTemaSensibleTrasServicioIngles = (normal: string) => TRAS_EN.test(normal) && PRONOMBRE_EN.test(normal) && PREGUNTA_TEMA_SENSIBLE_EN.test(normal);
/** ¿Habla de su salud en inglés? (hablaDeTemaSensible lo suma: misma puerta del modelo y misma regla). */
export const temaSensibleIngles = (normal: string) =>
  medicamentoIngles(normal) || embarazoIngles(normal) || condicionIngles(normal) || alergiaIngles(normal) || sintomaIngles(normal) || trasServicioIngles(normal) || preguntaTemaSensibleTrasServicioIngles(normal);
