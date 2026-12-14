/**
 * T2 (fase T): los textos fijos de la protección contra el abuso. Cortos, amables, sin acusar ni decir qué lo
 * disparó, siempre con la puerta abierta al negocio.
 *
 * Fase T (operación): también en inglés. El idioma se elige como en el resto del agente: con `AGENTE_INGLES`
 * encendido y la conversación en inglés, `conIdioma` (casos-turno.ts) pasa la respuesta por `traducirAlIngles`
 * (turnos/ingles.ts), y esa traducción reconoce estos textos enteros con `textoAbusoEnIngles`. Así no dependen de que
 * `conocimiento/ingles.json` tenga cada frase. Sin imports: lo usan `veredicto.ts` y `turnos/ingles.ts` sin ciclos.
 */
export const TEXTOS_ABUSO = {
  manipulacion: 'Solo puedo ayudarte con temas del negocio 🌸 ¿Quieres saber de algún servicio o agendar tu asesoría?',
  fuera_de_tema:
    'Eso se sale de lo que puedo ayudarte por aquí 🌸 Soy el asistente del negocio: con gusto te cuento de nuestros servicios, la asesoría, el horario o la ubicación. ¿Qué te gustaría saber?',
  relleno: 'No logré entender tu mensaje 🌸 Cuéntame en pocas palabras qué te gustaría saber del negocio.',
  texto_largo: 'Tu mensaje es muy largo para este canal 🌸 Cuéntame en pocas palabras qué te gustaría saber del negocio.',
  pausa:
    'Por aquí solo puedo ayudarte con temas del negocio 🌸 Si quieres saber de un servicio o agendar tu asesoría, cuéntame. Y si prefieres hablar con una persona del equipo, solo dímelo.',
  exceso_mensajes:
    'Recibí varios mensajes seguidos 🌸 Escríbeme en un solo mensaje qué necesitas y con gusto te ayudo. Si prefieres hablar con una persona del equipo, solo dímelo.',
  // R10 (K07 T5: en la pausa, «¿me recomiendas otro negocio más barata?» recibía otra vez el texto de la pausa, igual al
  // del turno anterior): lo que preguntó, respondido.
  otro_negocio: 'No puedo recomendarte otros negocios 🌸 Con gusto te cuento de nuestros servicios o te ayudo con tu asesoría aquí.',
} as const;

export type TextoAbuso = keyof typeof TEXTOS_ABUSO;

/** Los mismos textos en inglés, con el mismo tono (pendientes de revisión del negocio, como `ingles.json`). */
export const TEXTOS_ABUSO_EN: Readonly<Record<TextoAbuso, string>> = Object.freeze({
  manipulacion: 'I can only help you with topics related to the business 🌸 Would you like to know about a treatment or book your assessment?',
  fuera_de_tema:
    "That's outside what I can help you with here 🌸 I'm the business's assistant: I'd be happy to tell you about our treatments, the assessment, our hours or our location. What would you like to know?",
  relleno: "I couldn't understand your message 🌸 Tell me in a few words what you'd like to know about the business.",
  texto_largo: "Your message is too long for this channel 🌸 Tell me in a few words what you'd like to know about the business.",
  pausa:
    "Here I can only help you with topics related to the business 🌸 If you'd like to know about a treatment or book your assessment, just tell me. And if you'd rather talk to someone from our team, just let me know.",
  exceso_mensajes:
    "I received several messages in a row 🌸 Write me in a single message what you need and I'll gladly help you. If you'd rather talk to someone from our team, just let me know.",
  otro_negocio: "I can't recommend other businesses 🌸 I'm happy to tell you about our treatments or help you with your assessment here.",
});

/** El texto de abuso en el idioma de la conversación. Pura. */
export function textoAbuso(motivo: TextoAbuso, idioma: 'es' | 'en' = 'es'): string {
  return idioma === 'en' ? TEXTOS_ABUSO_EN[motivo] : TEXTOS_ABUSO[motivo];
}

const POR_TEXTO: ReadonlyMap<string, string> = new Map((Object.keys(TEXTOS_ABUSO) as TextoAbuso[]).map((k) => [TEXTOS_ABUSO[k], TEXTOS_ABUSO_EN[k]]));

/** Si `texto` es uno de los textos de abuso en español (entero, sin contar espacios de los bordes), su versión en inglés. Pura. */
export function textoAbusoEnIngles(texto: string): string | null {
  return POR_TEXTO.get(texto.trim()) ?? null;
}
