/**
 * ¿Da este texto una indicación profesional o de cuidado?.
 *
 * Una sola lista para dos usos, para que no se separen:
 *  · `verificarSalida` la aplica a lo que redacta el modelo antes de enviarlo;
 *  · `conocimiento/generar.mjs` la aplica al conocimiento publicado: lo que
 *    la cumple no entra en lo que ve el modelo (y queda en
 *    `conocimiento/excluido-por-de salud.json` para que el negocio lo revise).
 *
 * Sin dependencias a propósito: `generar.mjs` la importa con Node directamente
 * (Node 24 quita los tipos de un .ts sin compilar), sin pasar por tsc.
 *
 * Se compara sobre el texto normalizado (sin tildes, en minúsculas). Cada
 * patrón busca una indicación —un imperativo, una recomendación de cuidado,
 * un medicamento—, no una palabra suelta: «evitar la operación» o «estrías tras
 * el embarazo» son información, «evita el sol» o «no se recomienda durante el
 * embarazo» son indicaciones.
 */
const PATRONES: readonly (readonly [string, RegExp])[] = [
  ['dosis_con_unidad', /\b\d+\s?(mg|ml|cc|unidades|ui)\b/],
  [
    'medicamento',
    /ibuprofeno|acetaminof|paracetamol|naproxeno|diclofenac|dipirona|tramadol|aspirina|antibiotic|analgesic|antiinflamatori|corticoid|thetamed|antihistaminic|\barnica\b/,
  ],
  ['tomar', /deberias tomar|te recomiendo tomar|\btoma (una|un|dos|tres)\b|\btomar algo\b|\b(algo|un medicamento|una pastilla|un analgesico) para el dolor\b/],
  [
    'aplicar_frio_calor_crema',
    /\baplica(r|te|rse|rte)? (hielo|calor|frio|compresas?|cremas?|pomadas?|unguento)|\b(ponte|ponerte|pongase|colocate|colocarte|coloca|poner) (hielo|frio|compresas?|cremas?|pomadas?|una bolsa)|\bcompresas?\b/,
  ],
  // «Es habitual una molestia», «es normal la inflamación»: normalizar un
  // síntoma es una conducta especializada, aunque la web lo diga en general.
  ['normalizar_alerta', /\bes (normal|habitual|esperable|de esperar)\b|es normal sentir/],
  // Cómo evoluciona un síntoma después del servicio («la inflamación
  // cede», «después puede haber ardor»): es lo que el cliente usa para
  // decidir si lo suyo es normal, y eso lo responde una persona (N1).
  [
    'evolucion_alerta',
    /\b(inflamacion|hinchazon|morados?|enrojecimiento|ardor|molestias?|dolor|sensibilidad|descamacion)\b[^.]{0,80}\b(cede|ceden|baja|bajan|mejora|mejoran|disminuye|disminuyen|desaparece|desaparecen)\b|\b(cede|ceda|baje|pase|disminuya|mejore)\b[^.]{0,20}\b(la |el |los )?(inflamacion|hinchazon|molestia|morados?|ardor)\b|\bceden?\b|\bdespues (puede haber|suele haber|aparece|hay)\b[^.]{0,40}\b(ardor|dolor|inflamacion|enrojecimiento|morados?|molestia|sensibilidad|descamacion|tirantez)/,
  ],
  [
    'tranquilizar',
    /no te preocupes|no se preocupe|\beso (pasa|es normal|suele pasar)|\bsuele pasar\b|\bse (pasa|quita|va|desaparece|baja|reabsorbe|resuelve) (sol[oa]|con el tiempo|en (unos|pocos|pocas|poco))|\bdesaparece(n)? (sol[oa]|en (unos|pocos|pocas|poco))/,
  ],
  [
    'evitar_algo',
    /\bevit(a|ar|e|es|ando)\b[^.]{0,40}\b(sol|exposicion|broncea\w*|ejercicio|deporte|calor|golpe|maquillaje|alcohol|licor|cigarrillo|fumar|morder|rascar|frotar|piscina|sauna|bano turco|jacuzzi|crema|desodorante|cera|pinza|dormir|presion|manipular|tocar)(e?s)?\b/,
  ],
  ['exposicion_solar', /\bexpon(er|erse|erte|gas|ga)\b|\btomar el sol\b|\basolear/],
  [
    'deporte',
    /\b(no|sin|evitar|evita|evites|suspender|suspende) (hacer |practicar |realizar )?(deporte|ejercicio|actividad fisica)|\b(deporte|ejercicio|actividad fisica)( intens[oa])? (en|por|durante) (las |los )?(primeras |proximas |siguientes )?\d+/,
  ],
  ['lavar_hidratar', /\b(lavate|lavarte|lava|lavar) (la cara|la zona|el rostro)\b|\bhidrata (bien|mucho)\b|\bhidratate\b|\b(manten|mantener|mantenga) (la piel |la zona )?hidratad|crema suave/],
  [
    'no_hagas',
    // «Al no usar ligas» describe; «no uses cremas» indica.
    /(?<!\bal )\bno (uses|use|usar|utilices|utilizar|apliques|aplicar|tomes|consumas|fumes|fumar|te maquilles|maquillarte|te expongas|exponerte|frotes|rasques|toques|masajees|duermas|te acuestes|depiles|depilar|hagas ejercicio|hacer ejercicio)\b/,
  ],
  ['usa_solo', /\busa(r)? solo\b|\busa (protector|hidratante|bloqueador|crema)/],
  ['proteccion_solar', /protector solar|proteccion solar|bloqueador|fotoprotec|cuidados[oa] con (la |el )?(exposicion|sol)\b/],
  ['maquillaje', /maquill/],
  ['masaje_drenaje', /masaje|drenaje linfatico/],
  ['dormir', /\bdormir\b|\bduerm/],
  // sin la guarda de «sexual», «¿cuándo puedo tener relaciones después del servicio?» llega
  // al modelo; cuándo retomar la vida sexual tras un servicio es una indicación de cuidado (la da el profesional).
  [
    'actividad_sexual',
    /\b(relaciones( sexuales| intimas)?|actividad sexual|vida (sexual|intima)|sexo)\b[^.]{0,60}\b(\d+ (horas|dias|semanas)|(unos|unas|algunos|algunas|varios|varias|pocos|pocas) (dias|semanas)|esperar|espera|retomar|retoma|reanudar|evitar|evita|abstener\w*|hasta que)\b|\b(esperar|espera|retomar|retoma|reanudar|reanuda|evitar|evita|evites|abstener\w*|no tener|no tengas|puedes tener|podras tener)\b[^.]{0,40}\b(relaciones( sexuales| intimas)?|actividad sexual|vida (sexual|intima)|sexo)\b/,
  ],
  ['rasurar', /\brasur(a|ar|ate|arte)\b/],
  ['dieta_higiene', /dieta (blanda|liquida|fria)|enjuague|cepill|seda dental|buena higiene|higiene oral cuidadosa/],
  ['preparar_piel', /prepar(a|ar) (la piel|la zona)|\bllega(r)? sin\b/],
  [
    'embarazo_lactancia',
    /lactancia|lactando|embarazada|contraindic|\bno\b[^.]{0,40}embaraz|(evita\w*|esperar|terminar)[^.]{0,40}embaraz|embaraz[^.]{0,40}(no (se )?(recomienda|debe|puede|aconseja)|contraindic)/,
  ],
  [
    'signos_de_alarma',
    /consulta de inmediato|acude a urgencias|\b(si|ante)\b[^.]{0,60}(aumenta|persiste|empeora|dolor intenso)[^.]{0,60}\bconsulta/,
  ],
];

/** El motivo (nombre del patrón) si el texto da una indicación profesional o de cuidado; `null` si no. */
export function indicacionNegocio(texto: string): string | null {
  const normal = texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  for (const [motivo, patron] of PATRONES) if (patron.test(normal)) return motivo;
  return null;
}

/** Nombres de los patrones, para que las pruebas exijan un caso por cada uno. */
export const MOTIVOS_TEMA_SENSIBLE: readonly string[] = PATRONES.map(([motivo]) => motivo);

/** R9 (cuidados publicados, `conocimiento/cuidados.ts`): todos los motivos que cumple el texto (no solo el primero). */
export function motivosTemaSensible(texto: string): string[] {
  const normal = texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  return PATRONES.filter(([, patron]) => patron.test(normal)).map(([motivo]) => motivo);
}
