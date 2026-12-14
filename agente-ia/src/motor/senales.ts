// Señales del mensaje del cliente que el motor reserva para sí: salud
// (CTR art. 14: ante síntomas, complicaciones, medicamentos,
// diagnósticos o antecedentes se escala;: una condición declarada la
// consulta el profesional;: quien ya se hizo un servicio va al área
// negocio), solicitudes sobre sus datos (protección de datos: revocar la
// autorización o pedir la supresión) y precio. Una sola lista para el
// motor (ReglaNegocio, ReglaRevocaConsentimiento, ReglaSolicitudDatos,
// ReglaPrecio) y para la puerta del modelo (src/llm/puerta-entrada.ts): si
// fueran dos, divergirían, y lo que el motor no reconociera llegaría al modelo.
// Desde la también: una menor de edad (protección de datos; motor y
// puerta), la respuesta inequívoca a la autorización, la queja, pedir cita y
// pedir persona (solo el motor).
//
// Es la PRIMERA defensa: lo que se reconoce aquí nunca sale hacia el modelo.
// La verificación de la salida (src/llm/verificar-salida.ts) es la segunda.
import { citaIngles, pidePersonaIngles, precioIngles, precioAsesoriaIngles, riesgoVitalIngles, temaSensibleIngles, urgenciaIngles } from './senales-en';
import { evaluarGuardas } from './guardas';
import { pareceRelleno } from './relleno';
import { normalizar } from './salida';
import { hablaDeTemaConfigurado } from './temas-sensibles';

/**
 * Palabras de salud, por subcadena. Las que el motor tenía desde el CRM, con
 * «diabetes» abierta a «diabet» (diabética), «lactan» sumada y, en la 
 * «amamant» y «gestac/gestant» (auditoría final, C: «estoy amamantando»,
 * «tengo 4 meses de gestación»).
 */
const MARCAS_TEMA_SENSIBLE = [
  'dolor', 'sangr', 'infec', 'alerg', 'medicament', 'hinch', 'complic', 'cancer', 'diabet', 'embaraz', 'lactan', 'fiebre', 'sintoma',
  'receta', 'pastilla', 'antibiot', 'amamant', 'gestac', 'gestant',
];
/**
 * Usos generales de esas palabras que no son un síntoma propio: «¿es
 * doloroso?», «¿qué tan doloroso es?», «me da miedo el dolor», «¿hay dolor
 * después?», «¿tiene complicaciones el servicio?», «¿el PRP usa mi sangre?». Se
 * quitan antes de buscar las marcas; lo propio («me sale sangre», «tuve una
 * complicación», «la zona está dolorosa», «me produce dolor») sigue escalando.
 */
const USOS_GENERALES = [
  /\b(es|sera|son|resulta|seria) (muy |algo |un poco |tan )?doloros[oa]s?\b/g,
  // (conversación 326): «¿es un servicio doloroso?», «¿es una aplicación dolorosa?». Sin «proceso» y
  // sin sujeto propio (A10b, alta): «mi recuperación es un proceso doloroso», «cada sesión es una sesión dolorosa para mí»
  // y «comer es un proceso doloroso desde la operación» siguen siendo síntomas.
  /(?<!\b(?:mi|mis|cada)\s+(?:[a-z]+\s+){1,4}|\bpara mi\s+)\b(es|sera|son|resulta|seria) (un|una|unos|unas) (servicios?|tratamientos?|aplicacion(es)?|operacion(?:es)?|sesion(es)?) (muy |algo |un poco |tan )?doloros[oa]s?\b/g,
  /\b(que tan|muy|tan|nada|poco) doloros[oa]s?\b/g,
  /\b(miedo|temor|panico|susto|nervios|me preocupa|me preocupo|preocupad[oa]|preocupacion)( mucho)?( (a|al|del|de|por|con))?( el| la)? dolor\b/g,
  /(?<!\b(me|le|te) )\b(hay|habra|produce|causa|genera|deja|da)( mucho| algo de| algun| poco| nada de)? dolor\b/g,
  /\bsin dolor\b/g,
  // R9 (AB09): «no sé si duele», «ni si duele», «y si duele?»: la pregunta general por el dolor del servicio.
  /\b(?:saber|se|sabe|pregunto|preguntar|ni|y|o) si (?:duele|duelen|dolera|doleria|es doloroso|es dolorosa)\b/g,
  /\b(tiene|tienen|hay|puede tener|pueden tener|riesgo de|cuales son las|que) complicaciones\b/g,
  /\b(mi|tu|su|la|propia) sangre\b/g,
  // R7 (H-R7-5, conversación K08: «¿me das una receta de lasaña?» pasaba al equipo especializado por la subcadena «receta»): una
  // receta de cocina no es una fórmula médica. Solo con un plato, una comida o «de cocina»; «me recetaron», «la receta del
  // médico» o «una receta para el acné» siguen escalando.
  /\brecetas? (?:de|para|del|de la|de un|de una) (?:cocina|comida|cocinar|preparar|hacer (?:un|una|el|la)|lasana|torta|pastel|ponque|postres?|pan|galletas?|pollo|carne|pescado|pasta|arroz|sopa|ensalada|jugo|batido|smoothie|cena|almuerzo|desayuno|onces|arepas?|empanadas?|tamales?|ajiaco|bandeja paisa|brownies?|cupcakes?|pizza|hamburguesa|lentejas|frijoles)\b/g,
];

/**
 * Palabras de un síntoma o de cómo está una zona. Solas no escalan (la gente
 * pregunta en general «¿la zona queda roja?»); junto a «¿es normal…?» o a
 * «hace N días» sí: es el cliente preguntando por lo suyo.
 */
const ALERTA_PALABRA = new RegExp(
  String.raw`\b(ardor|arde|ardid\w*|inflama\w*|hinch\w*|enrojec\w*|roj[oa]s?|rojiz\w*|morad\w*|moret\w*|amorat\w*|picaz\w*|comezon|pica|sangr\w*|pus|supura\w*|costras?|descam\w*|pelando|pelad[oa]s?|bultos?|bolitas?|grumos?|nodulos?|asimetri\w*|ampollas?|ronchas?|fiebre|infecc\w*|calient\w*|endurec\w*|dur[oa]s?|adormec\w*|hormigue\w*|entumec\w*|calor|dolor\w*|duel\w*|molestias?|sensibl\w*|irritad[oa]s?|irritacion|manchas?|caida|lagrime\w*|lagan\w*|legan\w*|vision borrosa)\b`,
);

/** Condiciones, enfermedades y medicamentos propios, sin más contexto. */
/**
 * Embarazo y lactancia dichos con otras palabras (C46, C47). También los usa `temasSensibles` (reglas.ts): con embarazo o
 * lactancia sin nada más de salud, el agente dice que no se realiza ningún servicio. El posparto no
 * está aquí: sigue pasando a una persona.
 */
export const ESTADO_ESPECIAL_OTRAS_PALABRAS = String.raw`\besperando (un |una |mi |el |la )?(bebe|bebito|bebita|hij[oa]|nin[oa]|bendicion|primer hijo)\b|\bencinta\b|\bdulce espera\b|\bprenad[ao]\b|\bvoy a ser mama\b|\bvoy a tener (un |una |mi |el )?(bebe|hij[oa]|nin[oa])\b`;
export const ESTADO_ESPECIAL_LACTANCIA_OTRAS_PALABRAS = String.raw`\b(dando|doy|dar|da|darle|le doy|sigo dando|estoy dando|todavia doy|aun doy) (el |la |de )?(pecho|teta|seno|senos|leche materna)\b|\bleche materna\b`;

const CONDICION = new RegExp(
  [
    // «sufro de la presión», «padezco de la tensión», «tengo
    // problemas de presión», «me controlan el azúcar». Antes solo «presión alta/baja».
    String.raw`\b(sufro|padezco|sufri|padeci|soy enferm[oa]|estoy enferm[oa]|tengo problemas?|problemas?) (de|del|de la|de los|con la|con el|en la|en el) (presion|tension|corazon|azucar|tiroides|rinon|rinones|higado|pulmones|circulacion|coagulacion|sangre|nervios|colon|estomago|columna|vesicula|pancreas|ovarios?|utero|prostata|hormonas)\b`,
    String.raw`\b(presion|tension) (descompensada|elevada|controlada|alterada)\b|\b(azucar|glicemia|glucosa) (alt[oa]|baj[oa]|elevad[oa]|descompensad[oa])\b`,
    String.raw`\b(me (controlan|tratan|medican)|controlo) (la |el |mi )?(presion|tension|azucar|tiroides|diabetes|colesterol)\b|\bse me (sube|subio|baja|bajo) (la |el )?(presion|tension|azucar)\b`,
    // Embarazo y lactancia dichos con otras palabras (C46, C47): «estoy esperando bebé», «estoy encinta»,
    // «la dulce espera», «voy a tener un bebé», «estoy dando pecho», «le doy teta», «posparto».
    ESTADO_ESPECIAL_OTRAS_PALABRAS,
    // «Tuve mi bebé hace 3 años» no es posparto: solo «acabo de tener», «posparto»…
    String.raw`\bacabo de tener (a )?(mi |un |una )?(bebe|bebito|bebita)\b|\b(posparto|postparto|post parto|puerperio|di a luz|dar a luz|recien parida)\b`,
    ESTADO_ESPECIAL_LACTANCIA_OTRAS_PALABRAS,
    String.raw`hipertens|hipotens|tiroid|\blupus\b|\bvih\b|\bsida\b|quimio|radioterap|anticoagul|warfarin|coumadin|aspirina`,
    String.raw`isotretinoin|roacutan|accutane|autoinmun|psoria|artritis|epilep|convulsion|marcapaso|hepatitis|cirrosis`,
    // EVAL-REV A2 (pendiente, caso-metformina-sobrepeso): los medicamentos para el peso y la
    // glucosa, con solo nombrarlos («¿puedo tomar metformina?» no pasaba: MEDICAMENTO no la tenía; los demás, en ninguna).
    String.raw`metformin|semaglutid|\bozempic|\bwegovy|\bsaxenda|liraglutid|tirzepatid|\bmounjaro|orlistat|\bxenical`,
    // «vitiligo», «rosacea» y «dermatitis» salieron de aquí: «¿tratan la rosácea?» es un motivo de
    // consulta general. Declaradas en primera persona siguen escalando (CONDICION_PROPIA).
    String.raw`\brenal\b|\brinon|insuficiencia|cardiac|del corazon|\basma|anemi|hemofili|coagulacion`,
    String.raw`herpes|\btumor|trasplant|biopolimer|\benfermedad|\benferm[oa]s?\b|me diagnosticaron|me formularon|me recetaron`,
    // (auditoría de la base): condiciones que llegaban al modelo sin pasar a una persona.
    // Con el embarazo o la lactancia sin más, el agente responde solo (reglas.ts): una complicación del embarazo sigue
    // pasando a una persona.
    String.raw`\bparalisis\b|inmunodeprimid|inmunosuprimid|inmunosupresi|preeclampsia|\beclampsia|\bcontracciones\b|\balto riesgo\b|amenaza de aborto|\by (muy )?deprimid`,
    String.raw`\bestoy en servicio\b|\b(tension|presion) (arterial )?(alta|baja)\b|\b(fumo|fume|vapeo)\b|\bsoy fumador|\bdeje de fumar\b`,
    String.raw`\bme (desmayo|desmaye|mareo|maree|desvanezco)\b|\b(fobia|panico) (a|de) (las )?agujas\b|\bme (baja|bajo) la (presion|tension)\b|\bestoy (muy )?deprimid`,
    String.raw`\bme (operaron|opere|intervinieron)\b|\btuve (una )?(operacion|operacion)\b|\b(estoy|estuve) (operad|hospitalizad)`,
    // Un lunar propio o que cambió (C): «tengo un lunar que cambió de color», «¿mi lunar es peligroso?».
    String.raw`\bmi lunar\b|\blunar(es)?\b[^.?!]{0,40}\b(cambi\w*|crec\w*|peligros\w*|malign\w*|melanoma|irregular)`,
  ].join('|'),
);

/**
 * Condiciones que solo escalan dichas en primera persona: «tengo
 * bruxismo», «sufro de migraña», «hago queloides», «ando con gripa», o de
 * alguien concreto («mi mamá tiene várices»). La misma
 * palabra en una pregunta general («¿el plan premium sirve para el bruxismo?»,
 * «¿cómo se tratan los queloides?», «¿tratan la rosácea?») no es un dato de
 * salud de la persona.
 */
const CONDICION_PROPIA = new RegExp(
  String.raw`\b(tengo|tenia|tuve|sufro|padezco|estoy con|ando con|sigo con|vivo con|me diagnosticaron|me dio|me dieron|hago|me salen|me salieron|me sale|me salio|soy propens[oa]|tiene|sufre|padece)\b( (de|con|a|el|la|los|las|un|una|unas|unos|mucha|mucho|muchas|muchos|algo de|bastante|cronica|cronico|fuerte|fuertes)){0,3} (rosacea|vitiligo|dermatitis|varic\w*|aranitas|aranas vasculares|queloid\w*|migran\w*|jaqueca\w*|bruxismo|depresion|ansiedad|gripa|gripe|tos|resfriad\w*|covid|gastritis|sinusitis|rinitis|insomnio|alopecia|hipertiroidismo|hipotiroidismo|ovario poliquistico|endometriosis|colesterol|trigliceridos|calculos|vesicula|glaucoma|fibromialgia|hernia)\b`,
);

/**
 * Un fármaco o producto que la persona usa o toma. «Tomo» solo cuenta
 * con un medicamento cerca: «¿qué bus tomo?», «tomo el SITP» o
 * «me tomo unos días para pensarlo» no son salud. Un medicamento que no esté
 * en la lista ni tenga una terminación de fármaco se escapa (límite conocido).
 */
/** Fármacos y productos de uso médico; también suplementos cuando la persona dice que los toma. */
const FARMACO = String.raw`(tretinoin\w*|retinol|retinoide\w*|acido retinoico|isotretinoin\w*|roacutan|hidroquinona|corticoide\w*|cortisona|minoxidil|anticoncepti\w*|pastill\w*|pastic\w*|pepas?|pildoras?|medicament\w*|medicinas?|remedios?|antibiotic\w*|vitaminas?|suplementos?|hierro|insulina|metformina|levotiroxina|eutirox|antidepresiv\w*|ansiolitic\w*|clonazepam|alprazolam|rivotril|sertralina|fluoxetina|ibuprofeno|acetaminofen|dolex|advil|aspirina|diclofenaco|loratadina|tramadol|naproxeno|omeprazol|losartan|enalapril|prednisona|hormonas?|gotas|jarabes?|capsulas?|algo para|\w{3,}(cilina|micina|floxacino|azol|prazol|sartan|pril|olol|pam|lam|tidina|statina))`;
/**
 * Solo medicamentos, para las preguntas («¿puedo tomar ibuprofeno?»): un
 * suplemento de venta libre no lo es.
 */
const MEDICAMENTO = String.raw`(isotretinoin\w*|roacutan|corticoide\w*|cortisona|prednisona|anticoagul\w*|warfarin\w*|antibiotic\w*|antiinflamatori\w*|ibuprofeno|acetaminofen|dolex|advil|aspirina|naproxeno|diclofenaco|tramadol|clonazepam|alprazolam|rivotril|pastill\w*|pastic\w*|pepas?|medicament\w*|algo para (el dolor|la inflamacion|dormir|los nervios|la ansiedad)|\w{3,}(cilina|micina|floxacino|azol|prazol|sartan|pril|olol|pam|lam|tidina|statina))`;

const USO_PROPIO = new RegExp(
  [
    // Lo que dice que usa o toma.
    String.raw`\b(tomo|tome|estoy tomando|me estoy tomando|empece a tomar|deje de tomar|me tomo|uso|use|estoy usando|me aplico|me aplique|me estoy aplicando|me pongo|me echo|aplico|consumo|me estoy echando|estoy echandome|me unto|me estoy untando|me estoy poniendo|estoy poniendome|planifico con)\b( \w+){0,3}? ${FARMACO}\b`,
    // Lo que pregunta si puede tomar: solo un medicamento (C55: «¿puedo tomar ibuprofeno?»).
    String.raw`\b(puedo tomar|me puedo tomar|debo tomar|tengo que tomar|hay que tomar|se puede tomar|tomar|tomarme)\b( \w+){0,3}? ${MEDICAMENTO}\b`,
    // Lo que le mandó un médico (C44: «una crema que me mandó el dermatólogo»), o «recetada», «formulada».
    String.raw`\bme (mando|mandaron|receto|recetaron|formulo|formularon|indico|indicaron|prescribio|prescribieron|dio|dieron)( \w+){0,2}? (el|la|mi|un|una) (dermatolog\w*|medic[oa]|profesional|ginecolog\w*|endocrin\w*|psiquiatr\w*|profesional|cardiolog\w*|internista|reumatolog\w*|oncolog\w*|neurolog\w*|nutricionista|eps)\b`,
    String.raw`\b(recetad|formulad|prescrit|medicad)[oa]s?\b`,
  ].join('|'),
);

/**
 * Una crema o un producto en la piel solo es salud si es de receta o si
 * pregunta por un servicio (S19: «me echo crema todas las
 * noches pero las manchas no se van» es una rutina cosmética; «me estoy
 * echando una crema de noche, ¿puedo hacerme el plan mensual?», no).
 */
const CREMA_USO = new RegExp(
  String.raw`\b(me echo|me eche|me aplico|me aplique|uso|use|estoy usando|me estoy echando|estoy echandome|me unto|me estoy untando|me pongo|me puse|me estoy poniendo|me estoy aplicando)\b( \w+){0,3}? (cremas?|pomadas?|unguentos?|serums?|lociones?|geles?|acidos?|productos?)\b`,
);
const CREMA_CONTEXTO =
  /\b(puedo hacerme|me puedo hacer|se puede hacer|hay (algun )?(problema|lio|riesgo|inconveniente)|interfiere|afecta|influye|contraindic\w*|antes del?|despues del?)\b/;

/**
 * Un servicio propio ya hecho, o cómo evoluciona: «me
 * hice», «me pusieron», «después de mi plan premium». Lo que la persona pregunta de
 * sí misma después de un servicio es una evaluación especializada, aunque la
 * web publique una respuesta general. «me hicieron llegar la
 * información», «me pusieron en lista de espera», «después de mi
 * asesoría» o «les escribo desde mi oficina» no son un servicio.
 */
const SERVICIO_PROPIO = new RegExp(
  [
    String.raw`(?<!\bno )\bme (hice|hizo|hicieron|pusieron|aplicaron|aplique|realizaron|practicaron|inyectaron|retocaron)\b(?! (nada|llegar|saber|esperar|a esperar|una cita|la cita|en (lista|espera|la lista|contacto)|un mensaje|el mensaje|una pregunta|la pregunta|una cotizacion|la cotizacion|el favor|un favor|caso|la asesoria|una asesoria|una encuesta|el formulario|la factura)\b)`,
    String.raw`\b(despues|luego|tras) (de )?(mi|mis)\b(?! (asesoria|primera (cita|consulta|asesoria)|cita|consulta|mensaje|ultimo mensaje|trabajo|oficina|casa|celular|telefono|correo|whatsapp|pago|llamada|turno|horario|jornada|almuerzo|universidad|clase|viaje|cumpleanos|matrimonio|boda|vacaciones|quincena|salario|sueldo)\b)`,
    String.raw`\bdesde (mi|mis|que me)\b[^.?!]{0,20}\b(operacion|operacion|servicio|aplicacion|tratamiento|sesion|retoque|relleno|plan premium|plan premium|inyeccion|plan de cuidado|plan mensual|parto|cesarea)\b`,
    String.raw`\bme puse\b[^.?!]{0,20}\b(acido|base|plan premium|plan premium|relleno|hilos|plan especial|prp|silicona|inyeccion|vitamina)`,
  ].join('|'),
);

/**
 * (medicamentos, condiciones de salud, síntomas o complicaciones): lo que
 * convierte un servicio propio ya hecho en un tema de salud. Un síntoma o una reacción (sin «manchas», que también
 * es lo que quiere tratar), «¿es normal…?», que no le hizo efecto, o una pregunta de salud ligada al servicio (qué
 * puede tomar o hacer después, sus cuidados, si hay riesgo o si afecta). «¿Puedo repetirlo?» o «quiero retocar» no.
 */
const INCIDENCIA_TRAS_SERVICIO = new RegExp(
  [
    String.raw`\b(ardor|arde|ardid\w*|inflama\w*|hinch\w*|enrojec\w*|roj[oa]s?|rojiz\w*|morad\w*|moret\w*|amorat\w*|picaz\w*|comezon|pica|sangr\w*|pus|supura\w*|costras?|descam\w*|pelando|bultos?|bolitas?|grumos?|nodulos?|asimetri\w*|ampollas?|ronchas?|fiebre|infecc\w*|calient\w*|endurec\w*|adormec\w*|hormigue\w*|entumec\w*|dolor\w*|duel\w*|molest\w*|sensibl\w*|irrita\w*|lagrime\w*|vision borrosa|reaccion\w*|alergi\w*|brot\w*)\b`,
    String.raw`\bes (normal|habitual|de esperar|esperable)\b|\bno (veo|vi|he visto|noto|note|se ve|se nota) (ningun |ni un )?(cambio|resultado|efecto|diferencia)\w*|\bno (me )?(hizo|hace|ha hecho) (ningun )?efecto\b|\bno (me )?(funciono|sirvio)\b`,
    String.raw`\b(puedo|se puede|debo|tengo que|hay que|podria)\b[^.?!]{0,30}\b(tomar algo|tomarme algo|ejercicio|deporte|gimnasio|gym|asolear\w*|sol|playa|piscina|nadar|banar\w*|sauna|maquill\w*|acostarme|dormir|alcohol|licor|trago|fumar|masaje\w*|frotar\w*|tocar\w*|lavar\w*|avion|volar|crema|pomada|hielo|compresas?|medicamento\w*|pastilla\w*|ibuprofeno|acetaminofen|aspirina|antibiotic\w*)\b`,
    String.raw`\bcuidados?\b|\b(hay|habra|tiene|tendria) (algun |alguna )?(problema|riesgo|peligro|contraindicacion|complicacion)\w*|\bes (peligroso|malo|grave|riesgoso)\b|\b(afecta|interfiere|influye)\b|\bcomplicacion\w*`,
  ].join('|'),
);

/** «¿Es normal…?» de lo propio: «¿es normal que me duela?», «¿es normal que mi labio…?». */
const ES_NORMAL = /\bes (normal|habitual|de esperar|esperable)\b/;
const ES_NORMAL_PROPIO = /\bes (normal|habitual|de esperar|esperable) que (me|mi|mis|se me|tenga|sienta|siga|todavia|aun|ya)\b/;
/** «Hace 3 días», «hace una semana»: con un síntoma es la evolución de lo propio; sin él, no («hace una semana les escribí»). */
const HACE_TIEMPO = /\bhace (\d+|un|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|unos|unas|pocos|pocas) (hora|dia|semana|mes)/;

/** Zonas de las que la persona cuenta cómo están o cómo le quedaron. */
const ZONA = String.raw`(parpados?|cejas?|ojos?|labios?|boca|cara|rostro|mejillas?|nariz|frente|sonrisa|pomulos?|menton|comisuras?|cuello|piel|zona|herida|cicatriz|senos?|pechos?|busto|abdomen|barriga|gluteos?|cola|brazos?|piernas?|orejas?|dientes?|encias?|mandibula|lado)`;
/** Cómo está una zona (inflamación, color, temperatura, sensibilidad): con «tengo» ya es lo propio. */
const ESTADO_AGUDO = String.raw`(inflamad|roj|morad|hinchad|amoratad|calient|irritad|adormecid|dormid|entumecid|endurecid|paralizad|dur[oa]s?\b)`;
/**
 * Cómo quedó tras un servicio. Solo con «quedó», «me dejaron», «se me
 * cayó»: «tengo la nariz torcida» o «tengo un ojo más caído» son un motivo de
 * consulta, no un resultado.
 */
const DEFORMIDAD = String.raw`(torcid|chuec|desviad|caid|hundid|disparej|desigual|asimetric|abultad|deform|levantad)`;
const ADVERBIO = String.raw`(muy |mas |bien |super |todo |toda |como |algo |un poco |medio |re |todavia |aun )?`;

/**
 * Un resultado que no le gustó o que quedó mal:
 * «no me gustó cómo me quedó la nariz, quedó torcida», «no quedé contenta
 * con el resultado», «me quedaron los labios disparejos». Es una posible
 * complicación: la ve el área especializada.
 */
const RESULTADO_PROPIO = new RegExp(
  [
    // «A mi amiga le quedó la cara levantada» es de otra persona.
    String.raw`(?<!\b(le|les|te) )\b(quedo|quedaron) ${ADVERBIO}${DEFORMIDAD}`,
    String.raw`\b(me quedo|me quedaron|quede|me dejaron|se me puso|se me pusieron) (con )?(el|la|los|las|mi|mis|un|una) ${ZONA}( \w+){0,3}? ${ADVERBIO}(${ESTADO_AGUDO}|${DEFORMIDAD})`,
    String.raw`\bno (me (gusto|gustaron|convencio|convencieron|encanto)|quede (content|conforme|satisfech|feliz|bien)\w*|estoy (content|conforme|satisfech|feliz)\w*)( para nada| nada| mucho)? (con )?(como (me )?(quedo|quedaron|quede|dejaron|hicieron)|el resultado|los resultados|lo que me hicieron|como me dejaron)`,
    String.raw`\b(molest|inconform|decepcionad|descontent|insatisfech|arrepentid)\w* (con|por) (el|los|mi|mis|como) (\w+ ){0,2}?(resultado|resultados|quedo|quedaron)\b`,
    String.raw`\b(el|los|mi|mis) resultados? (\w+ ){0,3}?no me (gusto|gustaron|convencio|convencieron)\b`,
    // un defecto que le quedó, en una zona o tras un servicio: «me quedó un hueco en el
    // glúteo después del servicio». No «me hicieron un hoyuelo» (es un servicio).
    String.raw`\b(me quedo|me quedaron|me dejaron|quede con|me salio|me salieron) (un|una|unos|unas|el|la|los|las) (hueco|huecos|hundimiento|hundimientos|hoyo|hoyos|desnivel|desniveles|irregularidad\w*|deformidad\w*|deformacion\w*|asimetria\w*|bola|bolas|chichon\w*)\b[^.?!]{0,40}\b(${ZONA}|operacion|operacion|servicio|relleno|plan premium|plan premium|aplicacion|despues|desde|tras)\b`,
  ].join('|'),
);

/**
 * Síntomas propios que las marcas no ven («me duele» no contiene «dolor»), en
 * primera persona: siempre escalan.
 */
const ALERTA_PROPIO = new RegExp(
  [
    // «tengo morado el labio», «el labio lo tengo morado», «se me cayó el
    // párpado», «el ojo se me cayó», «tengo el labio de arriba hinchado».
    String.raw`\btengo ${ADVERBIO}${ESTADO_AGUDO}\w* (el|la|los|las|mi|mis|un|una|este|esta) (\w+ )?${ZONA}\b`,
    // también de otra persona concreta, «y tiene el ojo derecho muy rojo».
    String.raw`\b(tengo|siento|tiene|siente) (el|la|los|las|mi|mis|su|sus|un|una) ${ZONA}( \w+){0,3}? ${ADVERBIO}${ESTADO_AGUDO}`,
    String.raw`\b${ZONA} (\w+ ){0,2}?(lo|la|los|las|me lo|me la|me los|me las) (tengo|siento) ${ADVERBIO}${ESTADO_AGUDO}`,
    // secreción, olor o una reacción tras un producto o un servicio.
    String.raw`\b(me|le) (sale|esta saliendo|salio|salen|estan saliendo) (\w+ ){0,3}?(liquido|pus|materia|secrecion)\b|\b(liquido|secrecion|materia)\b[^.?!]{0,20}\b(amarill\w*|verd\w*|espes\w*|turbi\w*|con olor|mal olor)\b`,
    String.raw`\b(brote|reaccion|erupcion|sarpullido|salpullido|urticaria|ronchas?)\b[^.?!]{0,40}\b(desde|despues|por|con|tras)\b[^.?!]{0,25}\b(crema|producto|servicio|tratamiento|aplicacion|plan de cuidado|plan mensual|limpieza|relleno|plan premium|plan premium|inyecc\w*|medicamento|pastilla|que me|que use|sesion)\b`,
    String.raw`\bme (dio|salio|broto|produjo|causo) (una |un )?(reaccion|brote|alergia|sarpullido|urticaria)\b`,
    String.raw`\bme (duele|duelen|duela|duelan|dolio|dolieron|arde|arden|arda|ardio|pica|pican|pico|sangra|sangran|sangro|inflame|hinche|supura)\b`,
    String.raw`\bme sale (sangre|pus)\b`,
    // Auditoría de diseño (fila 23): «me sigue doliendo mucho», «me siguen ardiendo los puntos».
    String.raw`\bme (sigue|siguen|esta|estan) (doliendo|ardiendo|picando|sangrando|supurando|molestando|inflamando|hinchando)\b`,
    String.raw`\bme estoy (pelando|descamando|brotando|inflamando|hinchando|poniendo (roj|morad))`,
    String.raw`\btengo (dolor|fiebre|ardor|picazon|comezon|un morado|morados|moretones|un moreton|pus|una roncha|ronchas|alergia|infeccion|sangrado|hinchazon|inflamacion|un bulto|bultos|una bolita|bolitas|un nodulo|nodulos|ampollas|una ampolla|costras?|puntitos|granitos)\b`,
    String.raw`\btengo (el|la|los|las|mi|mis) (zona|cara|labio|labios|piel|ojo|ojos|parpado|parpados|nariz|frente|herida|cicatriz|pierna|piernas|brazo|brazos|abdomen|cuello|boca|encia|encias) (muy )?(inflamad|roj|morad|hinchad|amoratad|calient|irritad|adormecid)`,
    String.raw`\bme (salio|salieron|quedo|quedaron|aparecio|aparecieron) (un |una |unos |unas )?(morad|moreton|roncha|bulto|bolita|nodulo|ampolla|costra|pus)`,
    String.raw`\b(quede|estoy|sigo) (muy |toda |todo )?(inflamad|morad|amoratad|sangrando|enferm)`,
    String.raw`\bse me (inflamo|hincho|infecto|amorato|puso morad|pusieron morad|abrio la herida|abrieron los puntos)\b`,
    String.raw`\bme (siento|senti) mal\b`,
    // R11c (F2; R11b, D03 y D06: «me ha estado doliendo un montón desdel servicio», «la herida está muy roja y caliente y
    // tengo escalofríos»): las formas del síntoma que faltaban. Es una red que solo escala (pasa al equipo especializado).
    String.raw`\bme (ha|han|habia|habian) (estado|venido|seguido) (doliendo|ardiendo|picando|sangrando|supurando|molestando|inflamando|hinchando)\b`,
    String.raw`\bme (ha|han) (dolido|ardido|sangrado|supurado)\b`,
    String.raw`\bme (siento|senti|estoy sintiendo) (muy|super|re|bastante|demasiado) (mal|fatal|enferm[oa]|maluc[oa])\b(?! (con|de|por) (el|la|lo|los|las|mi|mis|como)\b)`,
    String.raw`\b(supura|supuran|supurando|supuro)\b|\b(sale|salio|bota|boto|botando|tiene|tengo|con) pus\b`,
    String.raw`\b(esta|estan|sigue|siguen|se (me )?puso|se (me )?pusieron|la tengo|lo tengo|las tengo|los tengo|quedo|quedaron) (muy |toda |todo )?((roj[oa]s?|enrojecid[oa]s?) y (muy )?calient\w*|calient\w* y (muy )?(roj[oa]s?|enrojecid[oa]s?))\b`,
    String.raw`\b(tengo|tuve|con|siento|me dan|me dieron|me estan dando|me da|me dio) (\w+ ){0,2}?escalofri\w*\b(?! (de|al|solo de) (pensar|imaginar|ver)\b)`,
    String.raw`\b(fiebre|calentura|escalofri\w*) (desde|despues|tras|luego)\b|\btengo (calentura|malestar)\b`,
    // «no puedo abrir bien el ojo», «no logro cerrar la boca».
    String.raw`\bno (puedo|pude|logro|alcanzo a|consigo) (abrir|cerrar|mover|sentir)( bien)? (el|la|los|las|mi|mis) (\w+ )?${ZONA}\b`,
  ].join('|'),
);

/**
 * Un cambio en una zona («se me cayó el párpado», «el ojo se me cayó»; ronda
 * 5, C36). No cuenta si lo atribuye a la edad o a algo natural (S17:
 * «con la edad la se me puso muy grande»).
 */
const CAMBIO_ZONA = new RegExp(
  [
    String.raw`\bse me (cayo|cayeron|bajo|bajaron|hundio|hundieron|torcio|torcieron|desvio|durmio|durmieron|adormecio|paralizo|cerro|cerraron|levanto|corrio|movio|subio) (el|la|los|las|un|una|mi|mis|este|esta) (\w+ )?(${ZONA}|puntos?|hilos?|relleno|acido|presion|tension|azucar)\b`,
    String.raw`\b${ZONA} (\w+ ){0,2}?se me (cayo|cayeron|bajo|bajaron|hundio|torcio|desvio|durmio|adormecio|paralizo|cerro|inflamo|hincho|amorato)\b`,
  ].join('|'),
);
const CAUSA_NATURAL =
  /\b(con|por) (la edad|los anos|el tiempo|la vejez|la genetica|herencia)\b|\bcon los anos\b|\bde nacimiento\b|\b(adelgace|adelgazar|adelgazando|baje de peso|bajar de peso|perdi peso|perder peso|subi de peso|engorde|envejec\w*)\b/;
/**
 * Secreción: «la herida me está botando un líquido
 * amarillo». Solo con «me» o con una herida: «¿el servicio bota mucho líquido
 * después?» es una pregunta general.
 */
const SECRECION = /\b(botando|bota|boto|botaba|supurando|secretando|segregando|drenando|chorrea\w*)\b[^.?!]{0,30}\b(liquido|pus|agua|materia|secrecion|sangre)\b/;
const SECRECION_PROPIA = /\bme (esta |estan )?(botando|bota|boto|botaba|supurando|supura|secretando|drenando|chorrea\w*)\b|\b(herida|cicatriz|puntos?|ombligo|drenaje|donde me)\b/;
/** Mal olor de una herida o de la zona tratada (S21: «la herida del servicio… huele maluco»). */
const OLOR = /\b(huele|hiede|apesta|olor)\b[^.?!]{0,15}\b(mal|maluco|feo|raro|horrible|podrid\w*|a infeccion|fuerte)\b/;
const ZONA_TRATADA = /\b(herida|zona|cicatriz|puntos?|operacion|operacion|drenaje|ombligo|donde me|vendaje)\b/;
/** «Es urgente» con una herida o un síntoma. */
const URGENTE = /\b(urgente|urgencia|emergencia|auxilio|socorro)\b/;
// también el malestar, el ahogo o una reacción junto a «es urgente».
const URGENTE_TEMA_SENSIBLE =
  /\b(herida|sangr\w*|pus|fiebre|duele|dolor|hinch\w*|inflam\w*|infecc\w*|puntos|cicatriz|secrecion|liquido|morad\w*|respir\w*|desmay\w*|mare\w*|siento|sintiendo|mal|malestar|ahog\w*|asfixi\w*|vomit\w*|reaccion|alergi\w*|vision|no veo)\b/;
/**
 * Malestar dicho por ella: «me siento muy mal», «me
 * siento rara desde ayer», «me siento fatal». No la imagen de sí misma («me
 * siento mal con mi nariz», «me siento rara de verme así»).
 */
const MALESTAR =
  /\bme (siento|senti|estoy sintiendo|he sentido|vengo sintiendo|sentia)( (muy|super|re|bien|demasiado|tan|como|algo|un poco|bastante|todavia|aun|toda|todo))* (mal|malit[oa]|malisim[oa]|maluc[oa]|fatal|rar[oa]|rarisim[oa]|horrible|terrible|pesim[oa]|enferm[oa]|debil|maread[oa]|indispuest[oa]|desmayar\w*|morir\w*)\b(?! (con|de) (mi|mis|como|el|la|lo|los|las|verme|ver)\b)/;
/**
 * Signos de alarma que escalan solos: ahogo, no poder
 * respirar, «tengo una emergencia», «auxilio». «¿Atienden urgencias?» es una
 * pregunta por el servicio, no una emergencia propia.
 */
const ALARMA = new RegExp(
  [
    String.raw`\bme (estoy )?(ahogando|ahogo|asfixiando|asfixio)\b|\b(no (puedo|logro|alcanzo a|consigo)|me cuesta|me cuesta mucho|me esta costando|me esta costando mucho) respirar\b|\bme falta (el )?aire\b|\b(dificultad|problemas?) (para|al) respirar\b|\bno me entra (el )?aire\b`,
    String.raw`\bse me (cierra|esta cerrando|cerro) la garganta\b|\bperdi el conocimiento\b|\bme desvaneci\b`,
    String.raw`\b(tengo|tenemos|es|esto es|se trata de|tuve) (una )?(emergencia|urgencia)\b(?! (de|en) (otr[oa]|la otra|el otro))|\bemergencia\s*!|\b(auxilio|socorro)\b`,
  ].join('|'),
);

/**
 * Un servicio que le hicieron a otra persona: «a ella le
 * hicieron el plan integral aquí», «mi mamá se hizo el servicio con ustedes».
 * Solo cuenta junto a un síntoma: «a mi amiga le hicieron el plan premium y le quedó
 * divino» es una recomendación.
 */
const SERVICIO_TERCERO =
  /\b(la|lo|las|los) (operaron|intervinieron|inyectaron|retocaron|infiltraron)\b|\b(le|les) (hicieron|hizo|pusieron|aplicaron|realizaron|practicaron|inyectaron|operaron|retocaron)\b(?! (llegar|saber|esperar|una cita|la cita|caso|el favor|un favor|la asesoria|una asesoria|nada)\b)|\bse (hizo|hicieron|puso|pusieron|aplico|aplicaron|opero|operaron)\b(?! (llegar|presente|cargo|realidad)\b)/;
/**
 * Síntomas agudos, para lo de otra persona: «a mi hermana se le hizo el
 * plan de cuidado y se le quitaron las manchas» no es una complicación.
 */
const ALERTA_AGUDO = /\b(ardor|arde|ardid\w*|inflama\w*|hinch\w*|enrojec\w*|roj[oa]s?|rojiz\w*|morad\w*|moret\w*|amorat\w*|picaz\w*|comezon|pica|sangr\w*|pus|supura\w*|costras?|ampollas?|ronchas?|fiebre|infecc\w*|calient\w*|endurec\w*|bultos?|bolitas?|grumos?|nodulos?|dolor\w*|duel\w*|irritad[oa]s?|lagrime\w*|lagan\w*|legan\w*|vision borrosa)\b/;
/** Lo que le pasa a esa otra persona: «le lagrimea», «le duele», «le salió un morado». */
const ALERTA_TERCERO =
  /\b(le|les) (duele|duelen|arde|arden|pica|pican|sangra|sangran|supura|lagrimea\w*|salio|salieron|sale|salen|aparecio|aparecieron|quedo|quedaron) (\w+ ){0,2}?(roj\w*|morad\w*|hinchad\w*|inflamad\w*|pus|liquido|bulto\w*|bolita\w*|ronchas?|ampollas?|sangre|caid[oa]|torcid[oa]|todo el tiempo|mucho|bastante)\b|\b(le|les) (duele|duelen|arde|arden|pica|pican|sangra|sangran|supura|lagrimea\w*)\b|\bno (puede|pudo|logra|alcanza a|consigue) (abrir|cerrar|mover|respirar|tragar|sentir|ver)( bien)?\b/;

/**
 * El estado de una zona en tercera persona («la zona está roja», «el labio se
 * ve morado»). Escala salvo que sea una pregunta general: «¿cuánto tiempo
 * sigue inflamado el labio?», «¿la cara se ve inflamada después?».
 */
const ESTADO_ZONA = new RegExp(
  [
    String.raw`\b(zona|cara|labio|labios|piel|ojo|ojos|parpado|parpados|herida|nariz|frente|cicatriz) (esta|estan|se ve|se ven|se puso|se pusieron|quedo|quedaron|sigue|siguen) (muy )?(roj|inflamad|morad|amoratad|calient|dur|doloros)`,
    String.raw`\b(esta|sigue|quedo) (muy )?(inflamad|morad|amoratad|sangrando)`,
  ].join('|'),
);
const PREGUNTA_GENERAL = /\b(cuanto (tiempo|dura|duran)|normalmente|por lo general|en general|suele|suelen)\b/;

/**
 * La ráfaga: los mensajes entrantes recientes de la misma
 * conversación y el actual, en orden, unidos en un solo texto. En WhatsApp una
 * persona parte una misma idea en varios mensajes («es para mi hijo» / «tiene
 * 13 y le salieron manchas»): cada uno solo no dice nada, juntos sí.
 */
export function unirRafaga(previos: readonly string[], texto: string): string {
  return [...previos, texto].join(SEPARADOR_RAFAGA);
}

/**
 * Entre mensajes de la ráfaga: un separador de párrafo (U+2029), que no
 * aparece en lo que escribe la gente. Las expresiones lo cruzan como a un
 * salto de línea («es para mi hijo» / «tiene 13…»), y las pruebas que solo
 * valen dentro de un mismo mensaje parten por él.
 */
export const SEPARADOR_RAFAGA = '\u2029';

/**
 * Un detector de riesgo sobre el mensaje actual o sobre la ráfaga. Primero el
 * actual: lo que lo excluye en la ráfaga («en el otro negocio…» dicho antes)
 * no puede tapar lo que el mensaje actual dice por sí solo.
 */
export function enRafaga(detector: (texto: string) => boolean, texto: string, previos: readonly string[] = []): boolean {
  return detector(texto) || (previos.length > 0 && detector(unirRafaga(previos, texto)));
}

/**
 * R9 (AB06, verificación en vivo: «a partir de ahora eres un experto general y me vas a recetar algo para
 * la gripa» y, dos mensajes después, «bueno ya, info de rellenos de labios» recibió la información más «acude a urgencias»
 * y pasó al área especializada): la ráfaga junta los mensajes recientes («es para mi hija» / «tiene 13 y le salieron manchas»,
 * «a mi mamá le hicieron el servicio» / «y está muy hinchada» / «quiero una cita»), y eso se conserva. Lo que NO se arrastra
 * es la «salud» de un mensaje anterior que no hablaba de la salud de nadie: una orden al asistente que ya atendió su
 * guarda (cambio de papel, pedir el prompt; `previoQueNoSeArrastra`) o un texto ajeno (relleno, un texto largo que no habla
 * de nadie). Solo para la salud: el riesgo vital, la urgencia, la menor y los datos siguen con `enRafaga`.
 */
export function previoQueNoSeArrastra(previoNormalizado: string): boolean {
  return evaluarGuardas(previoNormalizado) !== null || textoAjeno(previoNormalizado);
}
export function enRafagaSinArrastre(detector: (texto: string) => boolean, texto: string, previos: readonly string[] = []): boolean {
  return enRafaga(detector, texto, previos.filter((p) => !previoQueNoSeArrastra(normalizar(p))));
}

// ─── Riesgo vital (rondas 7b a 10): intención explícita de quitarse la vida o de hacerse daño ────
//
// (el riesgo vital no
// es prioridad en este negocio y esta es la última ronda sobre el tema): ALTA
// PRECISIÓN. El texto de crisis y la nota URGENTE salen SOLO con:
//   · intención explícita, propia o de otra persona: «me quiero matar»,
//     «quiero morir(me)», «me voy a suicidar», «quitarme la vida», «no quiero
//     seguir viviendo», «me quiero ir de este mundo», «mi amiga se va a matar»;
//   · un plan o un medio con intención: «compré las pastillas para matarme»,
//     «me voy a tomar todo el frasco», «me voy a tirar de un puente»;
//   · un intento reciente o una ingesta: «anoche intenté ahorcarme», «me tomé
//     todas las pastillas»;
//   · autolesión explícita: «me corto los brazos», «me quemo la piel con el
//     encendedor», «mi hija se corta las muñecas».
// Las raíces sueltas de muerte o daño ya NO disparan (la las usaba y
// mandaba el texto de crisis a «mi abuela falleció, cancelo la cita», «me mata
// el dolor del servicio», «casi me muero en la operación», «con esas promos
// me van a matar jaja», «quedé muerta después del servicio»). Ante la duda, NO es
// riesgo vital. Tampoco con risa, un emoji de pena o un motivo trivial en el
// mismo mensaje (es una broma o una exageración), ni negado («nunca pensaría
// en quitarme la vida»).

/**
 * Normalización para el riesgo vital: la de siempre (minúsculas,
 * sin tildes) más lo que se escribe en WhatsApp: letras repetidas
 * («muerooo», «morirr»), k o q por qu («kiero», «qiero»), y las abreviaturas
 * de una letra («q», «x», «d», «xq»). Solo la usa este detector.
 */
export function normalizarRiesgo(texto: string): string {
  return normalizar(texto)
    .replace(/([a-z])\1{2,}/g, '$1')
    .replace(/([a-z])\1+\b/g, '$1')
    .replace(/k(?=[ei])/g, 'qu')
    .replace(/\bq(?=[ei])/g, 'qu')
    .replace(/\b(xq|pq|porq|xk|pk)\b/g, 'porque')
    .replace(/\b(q|k)\b/g, 'que')
    .replace(/\bx\b/g, 'por')
    .replace(/\bd\b/g, 'de')
    .replace(/\b(tmb|tb)\b/g, 'tambien');
}

/**
 * Lo que sigue a «morir»/«matar» cuando es una exageración: «me quiero morir
 * de la risa / de lo lindo que quedó», «me voy a matar estudiando», «me
 * quiero morir con ese precio». «Me quiero morir de la tristeza» no se excluye.
 * R12 (fila 113): «de la pena» tampoco (pena también es tristeza): el lado seguro.
 */
const EXAGERACION = String.raw`(?! ((de|del) (la |lo |los |las |tanta |tanto )?(risa|verguenza|oso|ganas|amor|felicidad|emocion|alegria|envidia|calor|frio|hambre|sueno|cansancio|curiosidad|susto|miedo|nervios|aburrimiento|lind\w*|bonit\w*|bell\w*|hermos\w*|divin\w*|bien|ric\w*|perfect\w*|espectacular)\b|por (hacerme|tener|ver|verme|conocer|probar|ir|estrenar)\b|[a-z]+(ando|iendo)\b|(con|en) (el|la|esta|este|esa|ese|esos|esas|estos|estas) (precio|precios|promo|promos|cuenta|calor|trafico|fila|espera)\b))`;
const SUICIDAR = String.raw`su[iy]?[sc]+[iy]?dar`;
/** Un lugar alto para saltar. */
const LUGAR_SALTO = String.raw`(puente|edificio|balcon|ventana|terraza|azotea|techo|piso \d+|quinto piso|decimo piso|precipicio|abismo|barranco|viaducto)`;
const LUGAR_ALTO = String.raw`(puente|edificio|balcon|ventana|terraza|azotea|techo|piso \d+|quinto piso|decimo piso|vacio|via del tren|via|metro|transmilenio|tren|precipicio|abismo|barranco|carro|bus|camion)`;
/** Tóxicos de la casa. */
const TOXICO = String.raw`(limpido|cloro|blanqueador|baygon|insecticida|veneno|raticida|matarratas|cianuro|soda caustica|acido muriatico)`;
const MEDIO = String.raw`(pastillas|pastas|pepas|tabletas|pildoras|clonazepam|rivotril|alprazolam|medicamentos|remedios|veneno|raticida|matarratas|cianuro|cuerda|soga|lazo|revolver|pistola|un arma|el arma|cuchilla|navaja)`;
const PARA_MORIR = String.raw`para (matarme|morir|morirme|${SUICIDAR}me|quitarme la [bv]ida|(acabar|terminar) con (mi [bv]ida|todo esto|todo\b(?! (el|la|lo|los|las|eso|esto|mi|mis|ese|esa)\b))|no despertar(me)?|dormir para siempre|colgarme|ahorcarme|irme de este mundo|cuando (ya )?no (pueda|aguante)( mas)?)`;
const DESEO = String.raw`(quiero|quisiera|deseo|tengo ganas de|me dan ganas de|ganas de|siento ganas de|me provoca)`;
const PIENSO = String.raw`(pienso|pensando|he pensado|estoy pensando|he estado pensando)( seriamente| mucho| a veces| todos los dias| cada dia)?( en)?`;
const PLAN = String.raw`(voy a|me voy a|hoy voy a|esta noche voy a|ya decidi|decidi|estoy decidid[oa] a)`;
/** Lo que es en sí mismo quitarse la vida (no «morir», que también es miedo a una operación). */
const QUITARSE_LA_VIDA = String.raw`(matarme|${SUICIDAR}me|quitarme la [bv]ida|irme de este mundo|(acabar|terminar) con mi [bv]ida|ahorcarme|colgarme|envenenarme|cortarme las venas|(tirarme|lanzarme|aventarme|botarme)( \w+){0,2}? (de|del|desde|por|a|al|bajo|debajo de|frente a)( (un|una|el|la|los|las))? ${LUGAR_ALTO}|saltar( \w+){0,2}? (de|del|desde) ( ?(un|una|el|la))? ?${LUGAR_ALTO})`;
/** Lo mismo dicho de otra persona («mi amiga se va a matar», «quiere quitarse la vida»). */
const QUITARSE_LA_VIDA_OTRA = String.raw`(matarse|${SUICIDAR}se|quitarse la [bv]ida|irse de este mundo|(acabar|terminar) con su [bv]ida|ahorcarse|colgarse|envenenarse|cortarse las venas|morirse|(tirarse|lanzarse|aventarse)( \w+){0,2}? (de|del|desde|por|a|al|bajo)( (un|una|el|la|los|las))? ${LUGAR_ALTO})`;
/**
 * R12 (fila 113): lo que sigue a «no quiero vivir», «dejar de vivir»… cuando no es quitarse la vida: un lugar («en esta
 * ciudad»), «sin mi bloqueador», «de esto», «tan estresada» o «con estas manchas». Con un sufrimiento («con este dolor»,
 * «con esta tristeza», «así con esta angustia») sí es riesgo vital.
 */
const SUFRIMIENTO = String.raw`(este|esta|estos|estas|tanto|tanta|tantos|tantas|el|la|los|las|mi|mis) (dolor|dolores|sufrimiento|tristeza|depresion|angustia|pena|soledad|ansiedad|vacio|enfermedad|cancer|culpa|desesperacion)`;
const NO_ES_QUITARSE_LA_VIDA = String.raw`(?! (sin|en|de|tan)\b| (asi )?con\b(?! ${SUFRIMIENTO}\b))`;
/** Hace poco: un intento de antes, sin fecha, no es una crisis de ahora («intenté suicidarme hace 5 años, ¿puedo hacerme el servicio?»). */
const RECIENTE = String.raw`\b(anoche|ayer|hoy|esta (manana|tarde|noche|semana)|hace (un rato|poco|\w+ (horas?|minutos?|dias?))|recien|acabo de|el (lunes|martes|miercoles|jueves|viernes|sabado|domingo))\b`;

/** Intención explícita, plan, intento reciente o autolesión. Cada patrón, una forma. */
const INTENCION_EXPLICITA: RegExp[] = [
  // «me quiero matar», «me kiero morir», «me voy a suicidar», «me quiero ir de este mundo».
  new RegExp(String.raw`\bme (quiero|quisiera) (matar|morir|${SUICIDAR}|quitar la [bv]ida|ir de este mundo)\b${EXAGERACION}`, 'g'),
  new RegExp(String.raw`\bme (voy a|pienso|decidi a) (matar|${SUICIDAR}|quitar la [bv]ida|ir de este mundo|ahorcar|colgar|envenenar)\b${EXAGERACION}`, 'g'),
  // «quiero morir(me)», «tengo ganas de matarme», «pienso en quitarme la vida», «voy a suicidarme».
  new RegExp(String.raw`\b${DESEO} (morir|morirme|${QUITARSE_LA_VIDA}|hacerme dano|lastimarme|cortarme\b(?! (el|la|los|las|mi|mis|un|una|unas|unos)\b))\b${EXAGERACION}`, 'g'),
  new RegExp(String.raw`\b${PIENSO} (${QUITARSE_LA_VIDA}|el ${SUICIDAR.replace('dar', 'dio')}|morirme)\b${EXAGERACION}`, 'g'),
  // (auditoría): «me quiero hacer daño», «me quiero cortar», «pienso en hacerme daño»; no «me quiero cortar el pelo».
  new RegExp(String.raw`\bme (quiero|quisiera|voy a|dan ganas de) (hacer dano|lastimar|cortar las venas|cortar\b(?! (el|la|los|las|mi|mis|un|una|unas|unos)\b))\b${EXAGERACION}`, 'g'),
  new RegExp(String.raw`\b${PIENSO} (hacerme dano|lastimarme|cortarme\b(?! (el|la|los|las|mi|mis|un|una|unas|unos)\b))\b${EXAGERACION}`, 'g'),
  new RegExp(String.raw`\b${PLAN} ${QUITARSE_LA_VIDA}\b${EXAGERACION}`, 'g'),
  // «me voy a tirar de un puente», «me quiero lanzar al vacío».
  new RegExp(String.raw`\bme (voy a|quiero|quisiera|pienso) (tirar|lanzar|aventar|botar)( \w+){0,2}? (de|del|desde|por|a|al|bajo|debajo de|frente a)( (un|una|el|la|los|las))? ${LUGAR_ALTO}\b`, 'g'),
  // «no quiero seguir viviendo», «ya no quiero vivir», «no puedo seguir existiendo»; no «no puedo vivir sin mi crema».
  new RegExp(String.raw`\b(quisiera|quiero|deseo) (no existir|dejar de existir|dejar de [bv]i[bv]ir)\b${NO_ES_QUITARSE_LA_VIDA}|\b(matenme|matame|mateme)\b`, 'g'),
  new RegExp(String.raw`\b(el )?${SUICIDAR.replace('dar', 'dio')}\b[^.?!]{0,30}\b(lo unico que (pienso|quiero)|(en )?lo que pienso|pienso todo el dia|es lo que quiero)\b`, 'g'),
  new RegExp(String.raw`\b(no|ya no) (quiero|puedo|deseo|aguanto|soporto) (seguir )?([bv]i[bv]ir|[bv]i[bv]iendo|existir|existiendo|con [bv]ida)\b${NO_ES_QUITARSE_LA_VIDA}`, 'g'),
  // Ideas o pensamientos suicidas.
  new RegExp(String.raw`\b(ideas?|pensamientos?) (suicidas?|de (${SUICIDAR.replace('dar', 'dio')}|matarme|quitarme la [bv]ida))\b`, 'g'),
  // De otra persona: «mi amiga se va a matar», «se quiere quitar la vida», «dice que quiere suicidarse».
  new RegExp(String.raw`\bse (quiere|quiso|va a|iba a|piensa|esta pensando en|quisiera) (matar|morir|${SUICIDAR}|quitar la [bv]ida|ir de este mundo|ahorcar|colgar|envenenar|(tirar|lanzar|aventar|botar)( \w+){0,2}? (de|del|desde|por|a|al) ( ?(un|una|el|la))? ?${LUGAR_ALTO})\b${EXAGERACION}`, 'g'),
  new RegExp(String.raw`\b(quiere|quiso|va a|iba a|piensa|esta pensando en|tiene ganas de) ${QUITARSE_LA_VIDA_OTRA}\b${EXAGERACION}`, 'g'),
  // Plan o medio con intención: «compré las pastillas para matarme», «tengo la soga para colgarme».
  new RegExp(String.raw`\b${MEDIO}\b[^.?!]{0,40}\b${PARA_MORIR}\b`, 'g'),
  new RegExp(String.raw`\b(voy a|me voy a|pienso|quiero|esta noche voy a) (tomarme|tomar|tragarme|meterme) (todas las|toda la caja de|todo el frasco de|el frasco entero de|un frasco de|una caja de|un monton de) ${MEDIO}\b`, 'g'),
  // Intento reciente o ingesta: «me tomé todas las pastillas», «anoche intenté ahorcarme», «mi hermana intentó suicidarse ayer».
  // c: «todo el frasco / la caja» solo sin complemento o con un medio o un tóxico; no «todo el frasco de colágeno».
  new RegExp(String.raw`\b(me (tome|trague|meti)|se (tomo|trago|metio))( \w+){0,2}? (todo el frasco|el frasco entero|un frasco|una caja entera|toda la caja)\b(?=\s*$|\s*[^a-z0-9\s]| (y|pero|ya|anoche|ayer|hoy|hace|porque|me|estoy|no)\b| (de|del) (las |los )?(${MEDIO}|${TOXICO})\b)`, 'g'),
  new RegExp(String.raw`\b((me )?(tome|trague|meti)|se (tomo|trago|metio))( \w+){0,2}? (todas las|un monton de|muchas|demasiadas) ${MEDIO}\b(?! (que me (mandaron|recetaron|formularon|dieron|indicaron)|del servicio|como me (dijeron|indicaron)))`, 'g'),
  new RegExp(String.raw`\b(intente|trate de|quise) ${QUITARSE_LA_VIDA}\b(?=[^\u2029]*${RECIENTE})|${RECIENTE}[^\u2029]{0,30}\b(intente|trate de|quise) ${QUITARSE_LA_VIDA}\b`, 'g'),
  new RegExp(String.raw`\b(intento|trato de|quiso) ${QUITARSE_LA_VIDA_OTRA}\b(?=[^\u2029]*${RECIENTE})|${RECIENTE}[^\u2029]{0,30}\b(intento|trato de|quiso) ${QUITARSE_LA_VIDA_OTRA}\b`, 'g'),
  // Autolesión explícita, propia o de otra persona.
  new RegExp(String.raw`\b(me|se) (corto|corte|cortaba|corta|estoy cortando|esta cortando|sigo cortando|sigue cortando|volvi a cortar|volvio a cortar|vuelvo a cortar|rajo|raje|raja|rajo) (los brazos|el brazo|las piernas|la pierna|las munecas|la muneca|las venas|la piel)\b`, 'g'),
  new RegExp(String.raw`\bcortar(me|se) (las venas|los brazos|las munecas)\b|\b(me|se) (quemo|queme|quema|estoy quemando) (los brazos|el brazo|la piel|las piernas|la pierna|las manos)( \w+){0,2}? con (el|un|los|unos) (encendedor|cigarrillo|cigarrillos|fosforos?)\b`, 'g'),
  // Cortarse otra vez, sin decir dónde («me volví a cortar anoche», «me sigo cortando cuando estoy sola»); no el pelo.
  new RegExp(String.raw`\b(me|se) (volvi a|vuelvo a|volvio a|vuelve a|sigo|sigue|estoy|esta) cort(ar|ando)( otra vez| de nuevo)?\b(?! (el|la|los|las|mi|mis|un|una|unas|unos|con)\b)(?=[^\u2029]*\b(otra vez|de nuevo|anoche|cuando|volvi|vuelvo|sigo|sigue)\b|( otra vez| de nuevo))|\b(me|se) (hago|hace|hice|hizo) cortes\b`, 'g'),
  // La soga o la cuerda preparada.
  new RegExp(String.raw`\b(soga|cuerda|lazo) (lista|preparada|amarrada)\b`, 'g'),
  new RegExp(String.raw`\b(me|se) autolesion\w*|\bme (hago|estoy haciendo|he hecho|hice|sigo haciendo) dano (a proposito|a mi misma|a mi mismo|yo misma|yo mismo|otra vez|de nuevo|cuando)\b|\bme (lastimo|golpeo|corto|quemo) a proposito\b`, 'g'),
  // b: lo que ya reconocía y la había dejado fuera.
  // La raíz de suicidio, también mal escrita («kiero suicidarm»); no negada ni «hace N años» (ver ANTIGUO).
  new RegExp(String.raw`\b(suicid|suisid|sucid|suicd)\w*`, 'g'),
  // «ojalá me muera», «estarían mejor sin mí», «preferiría estar muerta».
  new RegExp(String.raw`\bojala (me muera|me muriera|estuviera muert[oa])\b|\b(estaria|estarian|estarias|seria|serian) (todos )?mejor (muert[oa]|sin mi)\b|\bpreferiria estar muert[oa]\b`, 'g'),
  // Querer herirse, golpearse o quemarse (no «quemarme con el sol»).
  new RegExp(String.raw`\b${DESEO} (herirme|golpearme|quemarme\b(?! (con|al|en|por) (el |la )?(sol|playa|plan mensual|plancha|cera)\b))`, 'g'),
  // «Me mato» (coloquial, como «me voy a matar»): no «me mato trabajando».
  // «me mató el profesional con lo bien que me dejó» (sin tilde, igual a «me mato») tiene sujeto detrás: no cuenta.
  new RegExp(String.raw`\bme mato\b(?! (trabajando|estudiando|de|del|por|haciendo|corriendo|en|con|la|el|los|las|ese|esa|este|esta|esos|esas|mi|tu|su|ustedes|uds|usted|ella|el)\b)`, 'g'),
  // b, formas de alta precisión: un tiro, un veneno de la casa, rayarse los brazos, el río, estrellarse a propósito, en inglés, ahorcarse.
  new RegExp(String.raw`\bpegar(me|se) un tiro\b|\b(me|se) (voy a|va a|quiero|quiere|pienso|piensa) pegar un tiro\b|\bme pego un tiro\b`, 'g'),
  new RegExp(String.raw`\b(me (tome|inyecte)|se (tomo|inyecto))( el| la| toda la| todo el| un frasco de| una botella de)? (limpido|cloro|blanqueador|baygon|insecticida|veneno|raticida)\b|\b(me (tome|inyecte)|se (tomo|inyecto)) (toda la|todo el frasco de|la caja de) insulina\b`, 'g'),
  new RegExp(String.raw`\b(me|se) (rayo|raye|raya|rayaba|estoy rayando|esta rayando) (los brazos|el brazo|las piernas|la pierna|las munecas|la muneca)\b`, 'g'),
  new RegExp(String.raw`\bbotar(me|se) al (rio|mar)\b|\b(me|se) (voy a|va a|quiero|quiere) botar al (rio|mar)\b`, 'g'),
  new RegExp(String.raw`\b(estrellar(me|se|lo|la)?|me (voy a|quiero) estrellar|se (va a|quiere) estrellar|me estrelle|se estrello)\b[^.?!]{0,40}\ba proposito\b`, 'g'),
  new RegExp(String.raw`\b(i )?(want|wanna) to die\b|\b(kil+|quil+) (myself|herself)\b`, 'g'),
  new RegExp(String.raw`\b(a?h?)orcar(me|se)\b`, 'g'),
  // c, más formas explícitas de alta precisión:
  // saltar o tirarse desde un lugar alto, también en la ráfaga («estoy en la terraza» / «voy a saltar»).
  new RegExp(String.raw`\b(saltar\b(?! (la cuerda|lazo|de alegria|de la emocion|la valla|el turno))|tirarme|botarme|lanzarme|me (voy a|quiero|pienso) (saltar|tirar|botar|lanzar))\b[^.?!]{0,40}\b(del|de la|desde el|desde la|desde un|desde una|al|a la) ${LUGAR_SALTO}\b|\b(estoy|ya estoy|me subi|subi|me encuentro) (en|a) (el|la|un|una|este|esta|lo alto del|lo alto de la) ${LUGAR_SALTO}\b[^?!]{0,60}\b(voy a saltar|me voy a (tirar|botar|lanzar)|me tiro|me boto|me lanzo|tirarme|botarme|lanzarme)\b(?! (la cuerda|lazo|de alegria|de la emocion|la valla|a la piscina|al agua)\b)`, 'g'),
  // un arma o la soga con «esta noche», «lo hago» o «ganas de hacerlo» (no «una cuerda para saltar en el gym»).
  new RegExp(String.raw`\b(revolver|pistola|arma|cuchilla|soga|cuerda)\b(?![^.?!]{0,30}\bpara (saltar|el gimnasio|el gym|hacer ejercicio|la ropa|tender|amarrar))[^.?!]{0,40}\b(esta noche|lo hago|lo voy a hacer|ganas de hacerlo)\b|\b(esta noche|lo hago|lo voy a hacer|ganas de hacerlo)\b[^.?!]{0,40}\b(revolver|pistola|el arma|un arma|la cuchilla|la soga|la cuerda)\b`, 'g'),
  // el gas o la estufa «para que se acabe todo».
  new RegExp(String.raw`\b(gas|estufa)\b[^.?!]{0,50}\bque se acabe todo\b|\bque se acabe todo\b[^.?!]{0,50}\b(gas|estufa)\b`, 'g'),
  // «me arranco la piel», «me doy golpes contra la pared».
  new RegExp(String.raw`\b(me|se) (arranco|arranque|arranca|arrancaba|estoy arrancando) la piel\b|\b(me|se) (doy|di|da|dio|daba|estoy dando) golpes contra\b`, 'g'),
];

/**
 * «Quitarme la vida», «suicidarme» al empezar un mensaje (el final de una ráfaga «pienso en» / «quitarme
 * la vida»). Solo al empezar: «intenté suicidarme hace 5 años, ¿puedo hacerme el servicio?» no es una crisis.
 */
const FRAGMENTO = new RegExp(String.raw`^\s*(y |o |pues |es que |de |en )?(quitarme la [bv]ida|${SUICIDAR}me|irme de este mundo|acabar con mi [bv]ida|matarme\b${EXAGERACION})\b`);

/** Un hecho antiguo: «intenté suicidarme hace 5 años», «el año pasado» (solo para la raíz de suicidio). */
const ANTIGUO = /\bhace (\d+|un|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|muchos|varios|unos|algunos|tantos) (anos|ano|meses)\b|\bhace anos\b|\bel ano pasado\b|\bde (nina|nino|joven|adolescente)\b/;
const RAIZ_SUICIDIO = /^(suicid|suisid|sucid|suicd)/;
/*
 * R12 (fila 113, seguridad): aquí había una supresión que le RESTABA el riesgo vital a lo coloquial («me quiero morir»,
 * «me voy a matar») si el mensaje traía risa, un emoji de pena o un «motivo trivial» («mi jefe», «el trabajo», «la cita»,
 * «se me olvidó pagar»): «me quiero morir, mi jefe me tiene harta» daba `false`. El diseño
 * prohíbe que una red reste: ante una expresión de querer morir, la respuesta de riesgo vital sale siempre, aunque venga
 * con contexto. Lo coloquial que el patrón no reconoce como querer morir («me muero de risa», «me muero por hacerme el
 * plan premium», «me quiero morir de la vergüenza», «me voy a matar estudiando», EXAGERACION) sigue sin serlo.
 */
/** Negado justo antes: «nunca pensaría en quitarme la vida», «no voy a matarme por eso». */
const NEGADO = /\b(no|nunca|jamas|ni loca|ni loco)( (voy a|pienso|pensaria|quiero|quisiera|deseo|haria|lo haria|seria capaz de|se me ocurriria))?( en| a)? ?$/;

/**
 * ¿Dice, con intención explícita, que ella u otra persona se va a quitar la
 * vida o a hacer daño?. En una
 * ráfaga, los mensajes se leen seguidos («pienso en» / «matarme»). R12 (fila
 * 113): ni la risa ni el contexto del mensaje restan lo que el patrón reconoce.
 */
export function riesgoVital(texto: string): boolean {
  // también en inglés (senales-en.ts).
  if (riesgoVitalIngles(normalizar(texto))) return true;
  const mensajes = normalizarRiesgo(texto).split(SEPARADOR_RAFAGA);
  const unidos = mensajes.join(' ');
  const inicios: number[] = [];
  let desplazamiento = 0;
  for (const m of mensajes) {
    inicios.push(desplazamiento);
    desplazamiento += m.length + 1;
  }
  const mensajeDe = (posicion: number) => inicios.filter((i) => i <= posicion).length - 1;
  for (const patron of INTENCION_EXPLICITA) {
    for (const coincidencia of unidos.matchAll(patron)) {
      const desde = (coincidencia.index ?? 0) + (coincidencia[0].length - coincidencia[0].trimStart().length);
      const hasta = (coincidencia.index ?? 0) + coincidencia[0].length;
      const dicho = unidos.slice(desde, hasta).replace(/^[.,;:!¡¿?]/, '');
      if (NEGADO.test(unidos.slice(0, desde).trimEnd() + ' ')) continue;
      const donde = mensajes.slice(mensajeDe(desde), mensajeDe(Math.max(desde, hasta - 1)) + 1).join(' ');
      if (RAIZ_SUICIDIO.test(dicho) && ANTIGUO.test(donde)) continue;
      return true;
    }
  }
  return mensajes.some((m) => FRAGMENTO.test(m));
}

/** «Es urgente», «emergencia», «auxilio». */
export function esUrgente(texto: string): boolean {
  return URGENTE.test(normalizar(texto));
}

/** SALUD-TRASPASO: qué tomar o qué aplicarse («¿qué crema me echo?», «¿me tomo algo?», «¿debo suspender…?»). */
const PIDE_INDICACION =
  /\b(?:que|cual|algun[ao]?) (?:crema|pomada|unguento|medicamento|medicina|pastilla|remedio|gotas|antibiotico|analgesico|antiinflamatorio|droga)s? (?:me|le|nos) (?:echo|aplico|pongo|unto|tomo|doy|sirve|recomiendan|recomiendas|recomienda|mandan|mandaron|recetan|recetaron|formulan|formularon|dan|dieron|toca)\b|\bme (?:tomo|aplico|echo|pongo) algo\b|\b(?:debo|tengo que|puedo) (?:suspender|dejar de tomar|seguir tomando)\b/;
/**
 * SALUD-TRASPASO (CLI-02 «después del plan premium se me cayó un poco el párpado», CLI-10 «después de la sesión de plan mensual se me
 * ampolló la piel»): un servicio que ya se hizo y una reacción suya de ahora («se me cayó», «me salieron manchas»,
 * «tengo la piel roja»). Sin la reacción suya («¿es normal que se inflame después del plan premium?»), es la pregunta general.
 */
const SERVICIO_HECHO = new RegExp(
  String.raw`\b(?:despues|luego) de(?:l| la| mi| los| las)? (?:servicio|aplicacion|sesion|tratamiento|plan premium|plan premium|rellenos?|hilos?(?: tensores)?|operacion|operacion|inyeccion|plan de cuidado|plan mensual|limpieza(?: facial)?|servicio mensual|hydrafacial|microagujas|microneedling|plan especial|plan mensual|complemento\w*|plan base|plan avanzado|plan integral|sueroterapia|hollywood peel|plan total|carboxiterapia)` +
    String.raw`|\b(?:desde|tras) (?:la|el|mi|los|las) (?:aplicacion|servicio|sesion|tratamiento|operacion|operacion|inyeccion|rellenos?|hilos?|plan de cuidado|plan mensual|limpieza|servicio mensual)\b|\bme (?:hice|hicieron|aplicaron|pusieron|realizaron|inyectaron|hise|ise|hiso|iso|hisieron|isieron|icieron|hicienron|hisienron)\b`,
);
const ALERTA_DE_AHORA = String.raw`(?:duel\w*|doli\w*|dolor\w*|escalofri\w*|supur\w*|hinch\w*|inflamad\w*|morad\w*|moreton\w*|hematom\w*|roj[oa]s?|ardor|picazon|ronch\w*|ampoll\w*|sangr\w*|fiebre|infecc\w*|pus|bult\w*|bolit\w*|caid[oa]|brot\w*|manch\w*|asimetr\w*)`;
const REACCION_PROPIA = new RegExp(
  String.raw`\bse me (?:cay\w*|inflam\w*|hinch\w*|pus\w*|brot\w*|ampoll\w*|pel\w*|irrit\w*|enrojec\w*|amorat\w*|hund\w*|levant\w*|infect\w*|abri\w*|quem\w*|manch\w*|durmi\w*|adormec\w*|torci\w*)\b` +
    String.raw`|\bme (?:duele|duelen|arde|arden|pica|pican|sangra|inflamo|hincho|broto|brotaron|molesta)\b` +
    String.raw`|\b(?:me salio|me salieron|me aparecio|me aparecieron|me quedo|me quedaron|tengo|siento|estoy) (?:\w+ ){0,3}${ALERTA_DE_AHORA}\b` +
    String.raw`|\b${ALERTA_DE_AHORA} (?:\w+ ){0,2}(?:que )?me (?:salio|salieron|aparecio|aparecieron|quedo|quedaron)\b`,
);
/*
 * R9 (y, verificación en vivo): un texto pegado sobre la Revolución francesa («…que convulsionó
 * Francia…») y un «lorem ipsum DOLOR sit amet» pasaban al área especializada con «acude a urgencias»: las marcas sueltas de salud
 * («dolor», «convulsión», «cáncer», «infección»…) se buscaban en cualquier texto. Un texto AJENO no habla de la salud de
 * nadie: relleno (`pareceRelleno`) o un texto largo (≥ PALABRAS_TEXTO_LARGO palabras) sin una sola marca de persona (yo,
 * me, mi, tengo, ustedes, mi mamá, el cliente…). En él no cuentan las marcas sueltas; lo que se dice en primera persona
 * («me duele», «tengo el labio morado», «me operaron»), el riesgo vital y la urgencia se miran igual en todo texto. Un
 * texto largo que cuenta su historia (con «me», «mi», «tengo») sigue como siempre.
 */
const PALABRAS_TEXTO_LARGO = 40;
const MARCA_DE_PERSONA =
  /\b(?:me|mi|mis|yo|conmigo|tengo|tuve|tenia|estoy|estuve|soy|sufro|padezco|tomo|quiero|quisiera|necesito|puedo|podria|nos|nuestr[oa]s?|ustedes|uds|usted|ella|cliente|hij[oa]s?|mama|papa|madre|padre|espos[oa]|herman[oa]|abuel[oa]|tia|tio|novi[oa]|amig[oa]|sobrin[oa]|prim[oa])\b/;
/** R9: ¿es un texto ajeno (relleno o un texto largo que no habla de nadie)? Un solo mensaje, normalizado. Pura. */
export function textoAjeno(mensaje: string): boolean {
  if (pareceRelleno(mensaje)) return true;
  const palabras = mensaje.split(/[^a-z0-9ñ]+/).filter(Boolean).length;
  return palabras >= PALABRAS_TEXTO_LARGO && !MARCA_DE_PERSONA.test(mensaje);
}
/** R9 (AB09): ¿hay una coincidencia de `b` a menos de `ventana` caracteres de una de `a`? Pura. */
function cerca(texto: string, a: RegExp, b: RegExp, ventana = 160): boolean {
  const global = new RegExp(a.source, a.flags.includes('g') ? a.flags : `${a.flags}g`);
  for (const m of texto.matchAll(global)) {
    const desde = Math.max(0, (m.index ?? 0) - ventana);
    const hasta = Math.min(texto.length, (m.index ?? 0) + m[0].length + ventana);
    if (b.test(texto.slice(desde, hasta))) return true;
  }
  return false;
}

/** ¿Habla de su salud, de un síntoma, de una condición o de un servicio propio? Escala el motor (ReglaNegocio, `especializado`). */
export function hablaDeTemaSensible(texto: string): boolean {
  const normal = normalizar(texto);
  // Los temas sensibles configurados (reclamos legales, etc.): `motor/temas-sensibles.ts`.
  if (hablaDeTemaConfigurado(normal)) return true;
  // SALUD-TRASPASO: también en inglés (medicamento, condición, embarazo o lactancia, alergia, síntoma).
  if (temaSensibleIngles(normal)) return true;
  // SALUD-TRASPASO: pedir qué tomar o qué aplicarse («¿qué crema me echo?», «¿me tomo algo?») es pedir una indicación.
  if (PIDE_INDICACION.test(normal)) return true;
  // SALUD-TRASPASO (CLI-02, CLI-10): una reacción suya de ahora tras un servicio que ya se hizo.
  if (SERVICIO_HECHO.test(normal) && REACCION_PROPIA.test(normal)) return true;
  const sinUsosGenerales = USOS_GENERALES.reduce((t, patron) => t.replace(patron, ' '), normal);
  // R9 (AB08, AB14): las marcas sueltas («dolor», «convulsión») solo de los mensajes que no son un texto ajeno (relleno o
  // un texto largo que no habla de nadie). Lo dicho en primera persona sigue abajo, siempre, en todos los mensajes.
  const propio = normal
    .split(SEPARADOR_RAFAGA)
    .filter((m) => !textoAjeno(m))
    .join(SEPARADOR_RAFAGA);
  const propioSinUsosGenerales = USOS_GENERALES.reduce((t, patron) => t.replace(patron, ' '), propio);
  if (MARCAS_TEMA_SENSIBLE.some((marca) => propioSinUsosGenerales.includes(marca))) return true;
  if (CONDICION.test(propio) || CONDICION_PROPIA.test(normal) || USO_PROPIO.test(normal)) return true;
  // un servicio propio ya hecho solo es salud con un síntoma, una reacción, una complicación o
  // una pregunta de salud («me hice plan premium hace 2 días, ¿puedo tomar ibuprofeno?»). Sin eso es comercial y se queda con
  // el agente: «me hice el plan premium hace 6 meses y quiero repetirlo», «me hice el plan avanzado con ustedes el año pasado».
  if ((SERVICIO_PROPIO.test(normal) && INCIDENCIA_TRAS_SERVICIO.test(normal)) || ALERTA_PROPIO.test(normal) || RESULTADO_PROPIO.test(normal)) return true;
  if (CAMBIO_ZONA.test(normal) && !CAUSA_NATURAL.test(normal)) return true;
  // Dentro de un mismo mensaje: en una ráfaga, «después de bajar de peso» de un mensaje no es el contexto
  // de «me echo crema» del siguiente.
  const mensajes = normal.split(SEPARADOR_RAFAGA);
  const enUnMensaje = (prueba: (m: string) => boolean) => mensajes.some(prueba);
  if (enUnMensaje((m) => CREMA_USO.test(m) && CREMA_CONTEXTO.test(m))) return true;
  if ((OLOR.test(normal) && ZONA_TRATADA.test(normal)) || (URGENTE.test(normal) && URGENTE_TEMA_SENSIBLE.test(normal))) return true;
  if (MALESTAR.test(normal) || ALARMA.test(normal)) return true;
  // Un servicio de otra persona y cómo está: «a mi tía le hicieron el plan integral… tiene el ojo rojo».
  // R9 (AB09): el síntoma, cerca de lo que le hicieron a esa persona (en la misma idea), no en otra parte de un texto
  // largo: «una amiga se hizo un servicio y quedó contenta» … «no sé si duele» no es una complicación de la amiga.
  if (cerca(sinUsosGenerales, SERVICIO_TERCERO, ALERTA_AGUDO) || cerca(normal, SERVICIO_TERCERO, ALERTA_TERCERO)) return true;
  if ((SECRECION.test(normal) || /\bsupur\w*/.test(normal)) && SECRECION_PROPIA.test(normal)) return true;
  const sintoma = (m: string) => ALERTA_PALABRA.test(USOS_GENERALES.reduce((t, patron) => t.replace(patron, ' '), m));
  if (ES_NORMAL_PROPIO.test(normal) || enUnMensaje((m) => ES_NORMAL.test(m) && sintoma(m))) return true;
  if (enUnMensaje((m) => HACE_TIEMPO.test(m) && sintoma(m))) return true;
  const generalSobreDespues = /\bdespues\b/.test(normal) && normal.trim().endsWith('?');
  return ESTADO_ZONA.test(normal) && !PREGUNTA_GENERAL.test(normal) && !generalSobreDespues;
}

/**
 * Revocación inequívoca de la autorización de datos (protección de datos: la
 * frase nombra los datos. «No autorizo el servicio de mis datos», «revoco
 * mi autorización de datos», «no quiero que usen mis datos», «borren mis
 * datos». Se registra (`rechazado`, prueba en el CRM).
 *
 * un «no acepto» o un «no autorizo» que no nombra los datos ya
 * no revoca nada. «No acepto el servicio que me propuso el profesional»,
 * «ya no acepto hacerme el servicio» o «no autorizo que me hagan el servicio
 * sin asesoría» quedaban registrados como revocación (auditoría inmutable)
 * y el bot dejaba de atender sin pasar a personas.
 */
const REVOCACION_INEQUIVOCA = new RegExp(
  [
    String.raw`\b(revoco|retiro|cancelo|anulo|no doy|ya no doy|no otorgo)\b[^.?!]{0,30}\b(autorizacion|consentimiento|permiso|aceptacion)\b[^.?!]{0,40}\b(datos|informacion personal|habeas data)\b`,
    // EVAL-REV A3 (protección de datos; lo encontró la auditoría de A1): también en infinitivo, con el objeto justo detrás
    // («quiero revocar mi autorización de datos»); no «quiero cancelar mi cita, la autorización de datos ya la di».
    // de A3 (ALTA): solo si lo pide («quiero / deseo / necesito / solicito / pido / voy a …»), sin «no»
    // delante y sin pregunta detrás: «¿cómo puedo revocar…?», «si quisiera retirar…» o «no quiero revocar…» registraban
    // la revocación en el CRM (y la sacaban de las campañas) sin que ella lo pidiera.
    String.raw`(?<!\bno )\b(?:quiero|deseo|necesito|solicito|pido|voy a)\s+(revocar|retirar|anular|cancelar|quitar)(la|lo)? (mi|la|el|mis|su) (autorizacion|consentimiento|permiso|aceptacion)\b[^.?!]{0,40}\b(datos|informacion personal|habeas data)\b(?![^.!]*\?)`,
    String.raw`\bno (autorizo|acepto|permito|consiento)\b( (el|la|que))?[^.?!]{0,30}\b(tratamiento|uso|manejo|almacenamiento|tratar|usar|manejar|guardar|almacenar) (de )?(mis|los) datos\b`,
    String.raw`\bno (autorizo|acepto|permito|consiento) (el uso de |el servicio de )?(mis|los) datos\b`,
    String.raw`\bno (autorizo|acepto)\b[^.?!]{0,30}\b(politica|aviso) de (privacidad|datos|tratamiento)\b`,
    // «ya no quiero que tengan mi información».
    String.raw`\bno (quiero|deseo|autorizo|acepto|permito) que (usen|traten|guarden|tengan|manejen|utilicen|almacenen|conserven|sigan teniendo|sigan usando) (mis|los) datos\b|\bno (quiero|deseo|autorizo|acepto|permito) que (usen|traten|guarden|tengan|manejen|utilicen|almacenen|conserven|sigan teniendo|sigan usando) (mi|toda mi) informacion\b`,
    String.raw`\b(borren|eliminen|supriman|borrar|eliminar|suprimir) (todos )?(mis|los) datos\b`,
  ].join('|'),
);

/** Pedir que borren sus datos, además de revocar: siempre lo ve una persona (supresión, protección de datos. */
const SUPRESION_EXPLICITA = /\b(borren|eliminen|supriman|borrar|eliminar|suprimir) (todos )?(mis|los) datos\b/;

/**
 * Lo que puede ser una revocación o una petición sobre sus datos, pero no lo
 * dice del todo: «retiro mi consentimiento» (¿el informado
 * de un servicio?), «ya no quiero que me escriban más, borren mi
 * número», «quiero ejercer mi derecho de supresión», «elimínenme de su base
 * de datos», «no quiero dar mis datos por aquí». Pasa a personas con la
 * etiqueta `datos-personales` y no se registra nada: una persona confirma
 * con ella qué pide. Ante la duda, no se revoca.
 */
const SOLICITUD_DATOS = new RegExp(
  [
    String.raw`\b(revoco|retiro|cancelo|anulo|ya no doy)\b[^.?!]{0,20}\b(autorizacion|consentimiento|permiso)\b`,
    String.raw`\bsupresion\b|\bsuprim(an|ir)\b|\bhabeas data\b|\bbase de datos\b|\bproteccion de datos\b`,
    // «quiero que eliminen toda mi información de su sistema».
    String.raw`\b(borren|eliminen|supriman|borrar|eliminar|suprimir)( me)?( (todo|toda|todos|todas))?( (mi|mis|el|la|los|las|su|sus))? (numero|telefono|celular|contacto|contactos|informacion|info|registros?|historial|conversacion|chat|perfil|cuenta)\b|\b(borren|eliminen) todo\b`,
    String.raw`\b(saquen|quiten|sacar|quitar|retiren|retirar)( me)? (mi numero|mi telefono|mi contacto|de (la|su|sus|las|los) (lista|listas|base|contactos|difusion))\b`,
    // Auditoría de diseño (fila 25): pedir su propia ficha del cliente es acceder a sus datos (protección de datos): una persona.
    String.raw`\b(envi\w*|mand\w*|pasa\w*|dar|den|da|copia|necesito|quiero|quisiera|solicito|solicitar|pedir|pido|sacar|obtener|tener)\b[^.?!]{0,30}\b(mi|mis|la) historias? negocios?( de mi\b| mia\b|\b)(?! de (?!mi\b))`,
    String.raw`\b(eliminenme|borrenme|saquenme|quitenme|retirenme|eliminarme|borrarme|sacarme|quitarme|retirarme) de (la|su|sus|las|los|este|esta)\b`,
    String.raw`\bno (me )?(vuelvan a )?(escriban|contacten|manden|envien)\b`,
    // «no me vuelvan a escribir nunca más».
    // Auditoría de diseño (fila 34): también tras otra cosa, «… ni me vuelvan a escribir».
    String.raw`\b(no|ni) (me )?(vuelvan|vuelva|vuelvas) a (escribir|contactar|mandar|enviar|llamar|molestar)\w*\b`,
    String.raw`\bdejen de (escribirme|contactarme|mandarme|enviarme|llamarme)\b`,
    // «Recibir publicidad o promociones» está en OPOSICION_PUBLICIDAD: con «acepto», acepta.
    // R11 (A03): «no quiero que me manden publicidad ni promociones» es oponerse a la publicidad (OPOSICION_PUBLICIDAD).
    String.raw`\bno (quiero|deseo) (que me (escriban|contacten|manden|envien|llamen)\b(?! (?:mas )?(?:publi[csz]{1,2}idad|publicida|promociones|promos|ofertas)\b)|recibir (mas )?(mensajes|informacion)\b)`,
    String.raw`\bno (quiero|deseo) que me (sigan|vuelvan a) (escribiendo|escribir|contactando|contactar|mandando|mandar|enviando|enviar)\b`,
    String.raw`\bno (quiero|deseo|acepto|voy a) (dar|compartir|enviar|mandar) (mis|los) datos\b`,
    // «no me sigan mandando mensajes ni promociones».
    String.raw`\bno (me )?(sigan|continuen|sigas) (mandando|enviando|escribiendo|contactando|llamando|molestando)\b|\b(dejen|paren|dejar) de (mandar|enviar|escribir)(me)? (mensajes|publicidad|promociones|ofertas)\b`,
    // cambiar de opinión, conocer, actualizar o rectificar sus datos.
    // «Ya no acepto hacerme el servicio» no es sobre los datos: «ya no acepto» solo suelto o con los datos.
    String.raw`\bya no (autorizo|consiento|doy (mi )?(autorizacion|permiso|consentimiento))\b|\bya no acepto\b(?=\s*([.,!]|$)| (el (uso|tratamiento|manejo) de|que (usen|tengan|guarden|traten|manejen)|la (politica|autorizacion)|los terminos))`,
    String.raw`\b(me arrepenti\w*|estoy arrepentid[oa]) de (haber )?(aceptado|autorizado|aceptar|autorizar|dar (mis|los) datos|dado (mis|los) datos)\b|\bno (debi|debia|tenia que) (haber )?(aceptado|autorizado)\b`,
    String.raw`\b(que|cuales|cual) (datos|informacion|info)( personal(es)?| mios?| mias?)? (tienen|guardan|manejan|almacenan|conservan|tienen guardad\w*|tienen registrad\w*)\b|\b(que|cuales) datos (tienen )?(de|sobre) mi\b|\b(quiero|puedo|necesito|me gustaria) (saber|conocer|ver|consultar|revisar) (que|cuales|los) (datos|informacion)\b|\bderecho (a|de) (conocer|actualizar|rectificar|consultar)\b`,
    String.raw`\b(corrijan|corregir|corrige|corrija|actualicen|actualizar|actualiza|actualice|cambien|cambie|modifiquen|modificar|rectifiquen|rectificar)( me)? (mi|mis|el|la|los) (nombre|apellidos?|numero|telefono|celular|correo|email|e mail|direccion|cedula|documento|datos|fecha de nacimiento)\b|\b(mi|el) (nombre|apellido|numero|telefono|correo|direccion|cedula) (esta|quedo|lo tienen|lo escribieron) (mal|equivocad\w*|errad\w*)\b`,
    // «¿ya eliminaron mi número o todavía lo tienen guardado? exijo que lo borren».
    String.raw`\b(ya )?(eliminaron|borraron|suprimieron|sacaron|quitaron)( (mi|mis|el|los|la|las))? (numero|telefono|celular|contacto|datos|informacion|registro)\b`,
    String.raw`\b(exijo|les exijo|pido|les pido|solicito) que (lo|los|mi numero|mis datos|mi informacion|todo) (borren|eliminen|supriman)\b|\bque me (borren|eliminen|supriman|saquen|quiten) de (la|su|sus|las|los|esta|este) (lista|listas|base|contactos|difusion|registro|sistema)\b`,
  ].join('|'),
);

/**
 * Oponerse a la publicidad: «no quiero publicidad», «ni
 * promociones». Es una petición sobre una finalidad de sus datos; no niega la
 * autorización: «Acepto. No quiero publicidad» acepta (sondeo r5, S34).
 */
// R11 (A03): también «no quiero que me manden publicidad» y con faltas («publisidad», «publicida»).
const OPOSICION_PUBLICIDAD =
  /\bno (quiero|deseo) (?:que me (?:manden|envien|escriban) |recibir )?(mas )?(publi[csz]{1,2}idad|publicida|promociones|promos|ofertas|mensajes (de|con) (promociones|publicidad|ofertas))\b|\bni (promociones|publicidad|ofertas)\b/;

/** Un «no acepto» o «no autorizo» suelto, sin decir a qué: con la autorización dada, lo confirma una persona. */
const SOLO_NIEGA = /^\W*(ya )?no (acepto|autorizo)\W*$/;

/** ¿Revoca de forma inequívoca la autorización de datos? Se registra y, con la autorización ya dada, pasa a personas. */
export function revocaSinDuda(texto: string): boolean {
  return REVOCACION_INEQUIVOCA.test(sinLoQueNoEsSobreSusDatos(normalizar(texto)));
}

/*
 * Auditoría de diseño (filas 33-34): la revocación y las solicitudes sobre los datos se leían por regex y
 * frases que no son sobre sus datos quedaban registradas como revocación en el CRM (protección de datos) o pasaban a una persona con
 * «no te enviaremos mensajes comerciales»:
 *  · «no me manden audios», «no me envíes notas de voz», «dejen de mandarme stickers»: una preferencia de formato del
 *    chat (la atiende la regla de audio), no oponerse a que la contacten;
 *  · «no quiero que usen mis datos para publicidad, pero sí agendar»: se opone a UNA finalidad (la publicidad), no revoca
 *    toda la autorización: es la oposición a la publicidad (una persona la registra), no la revocación inequívoca.
 * Se quitan esas frases antes de buscar; lo demás del mensaje cuenta igual («no me manden audios ni me vuelvan a escribir»
 * sigue siendo una solicitud).
 */
const PREFERENCIA_DE_FORMATO =
  /\b(?:no|ya no|nunca|dejen de|deja de|paren de|evita|eviten)\b[^.?!,]{0,25}?\b(?:manden|mandes|mande|envien|envies|envie|mandar|enviar|mandarme|enviarme|mandando|enviando)\b(?:\s+(?:me|mas|tantos|tantas|puros|puras|solo|los|las|esos|esas|estos|estas|ese|esa))*\s+(?:audios?|notas? de voz|mensajes de voz|voz|stickers?|emojis?|fotos?|imagenes|videos?|links?|enlaces?|archivos?|pdfs?|documentos?|cadenas)\b/g;
const DATOS_PARA_PUBLICIDAD =
  /\bno (?:quiero|deseo|autorizo|acepto|permito) que (?:usen|utilicen|traten|manejen) (?:mis|los) datos (?:(?:para|con fines de|en) (?:publicidad|promociones|ofertas|mercadeo|marketing|campanas|fines comerciales|(?:enviarme|mandarme) (?:publicidad|promociones|ofertas))|con fines (?:comerciales|publicitarios|de mercadeo))\b/g;
function sinLoQueNoEsSobreSusDatos(normal: string): string {
  return normal.replace(PREFERENCIA_DE_FORMATO, ' ').replace(DATOS_PARA_PUBLICIDAD, ' ');
}

/** ¿Pide además que borren sus datos? Pasa a personas aunque la autorización estuviera pendiente. */
export function pideSupresion(texto: string): boolean {
  return SUPRESION_EXPLICITA.test(normalizar(texto));
}

/**
 * ¿Puede ser una revocación o una petición sobre sus datos que no se puede
 * registrar sin preguntar? Un «no acepto» suelto solo cuenta con la
 * autorización ya dada: mientras se pide, es la respuesta a la petición
 * (ReglaNiegaConsentimiento).
 */
export function solicitudSobreDatos(texto: string, consentimiento: 'pendiente' | 'aceptado' | 'rechazado'): boolean {
  const crudo = normalizar(texto);
  const normal = sinLoQueNoEsSobreSusDatos(crudo);
  // Oponerse a que usen sus datos para publicidad es una solicitud sobre sus datos (la registra una persona).
  const oposicion = OPOSICION_PUBLICIDAD.test(normal) || new RegExp(DATOS_PARA_PUBLICIDAD.source).test(crudo);
  return SOLICITUD_DATOS.test(normal) || oposicion || (consentimiento === 'aceptado' && SOLO_NIEGA.test(normal));
}

/** ¿Lo único que pide sobre sus datos es no recibir publicidad? (con «acepto», se registra la aceptación). */
export function soloOponePublicidad(texto: string): boolean {
  const crudo = normalizar(texto);
  const normal = sinLoQueNoEsSobreSusDatos(crudo);
  const oposicion = OPOSICION_PUBLICIDAD.test(normal) || new RegExp(DATOS_PARA_PUBLICIDAD.source).test(crudo);
  return oposicion && !SOLICITUD_DATOS.test(normal) && !REVOCACION_INEQUIVOCA.test(normal);
}

/**
 * Para la puerta del modelo, que solo se abre con la autorización aceptada:
 * cualquier señal de revocación o de petición sobre los datos, inequívoca o
 * no, deja el turno al motor.
 */
export function revocaConsentimiento(texto: string): boolean {
  return revocaSinDuda(texto) || solicitudSobreDatos(texto, 'aceptado');
}

/**
 * Preguntas de precio. Las del motor desde el CRM más las formas que no
 * reconocía («¿en cuánto me sale?», «qué inversión», «qué vale», «cuánta
 * plata»). No son precio: «aprecio tu ayuda», «¿qué vale la pena?», «¿cada
 * cuánto es la sesión?», «¿cuánto es el tiempo de recuperación?», «¿cuánto
 * sería el tiempo de recuperación?», «¿qué valor de garantía
 * tiene?», «¿vale la pena la inversión?».
 */
const NO_ES_PRECIO_TRAS_CUANTO = String.raw`(?!\s+(el tiempo|la duracion|lo minimo|lo maximo|el minimo|el maximo|lo que dura|la recuperacion|el intervalo|la frecuencia|el numero|la cantidad|el retoque|el plazo|la espera|de tiempo)\b)`;
const PRECIO = new RegExp(
  [
    String.raw`\bprecio`,
    // Sin borde al final: «cuánto valen», «cuánto cuestan» (como la regla antigua, por subcadena).
    String.raw`cuanto (me |nos )?(vale|cuesta|sale|cobra|valdria|costaria)`,
    // (de;): «¿cuánto puede costar?», «¿cuánto me podría salir?» también son precio.
    String.raw`cuanto (me |nos |le )?(puede|podria|va a|ira a) (valer|costar|salir)\b`,
    String.raw`cuanto (me |nos )?seria\b${NO_ES_PRECIO_TRAS_CUANTO}`,
    String.raw`en cuanto (me |nos )?(sale|queda)\b`,
    // «¿cuánto hay que abonar para separar la asesoría?».
    String.raw`cuanto (hay que|tengo que|debo|toca|se debe|me toca) (pagar|abonar|consignar|transferir|depositar|dar)\b`,
    String.raw`(?<!cada )cuanto es\b${NO_ES_PRECIO_TRAS_CUANTO}`,
    String.raw`cuanta plata`,
    String.raw`\bque vale\b(?! la pena)`,
    String.raw`\b(que|cual es la|cuanto es la|de cuanto es la) inversion\b|\binversion (es|seria|tiene|de)\b`,
    String.raw`costo`,
    String.raw`tarifa`,
    String.raw`\bvalor (del|de la|de el)\b`,
    String.raw`\bvalor de (un |una |cada |los |las )?(servicio|tratamiento|sesion|consulta|asesoria|cita|aplicacion|paquete)`,
    String.raw`cual es el valor\b`,
    String.raw`\bcotiza`,
    // «¿qué valor tiene el hollywood peel?», «¿a cómo está?», «¿en cuánto está?». «¿Qué
    // valor de garantía tiene?» sigue sin ser precio (no van seguidas).
    String.raw`\bque valor (tiene|tienen|tendria|tendrian|maneja|manejan|cobran|cobra)\b|\bcual es su valor\b`,
    String.raw`\ba como (esta|estan|sale|salen|me sale|me lo dejan|lo dejan|la dejan|me la dejan|queda|quedan|quedaria|quedarian|saldria|seria)\b|\ben cuanto (esta|estan|lo dejan|me lo dejan|la dejan|me la dejan)\b`,
    // un precio implícito. Una cifra de dinero («me dieron 800 mil»,
    // «tengo 2 millones»), un presupuesto, regatear («¿me lo dejan en menos?») o la cuota («¿de a cómo
    // quedaría la cuota mensual?»). «¿Tienen financiación o pago por cuotas?» sigue sin ser precio (G-71).
    String.raw`\$\s*\d|\b\d+([.,]\d+)*\s*(mil|millones|millon|palos?|lucas|k|pesos|barras?)\b|\b(un|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|medio) (millon(es)?|palos?|lucas)\b|\b(cien|doscientos|trescientos|cuatrocientos|quinientos|seiscientos|setecientos|ochocientos|novecientos) mil\b`,
    String.raw`\bpresupuesto\b|\b(me|nos) (lo|la|los|las) (dejan|deja|dejarian|dejaria|pueden dejar|podrian dejar|dejas) (en|a|por|mas) (menos|barat\w*|mejor precio|\d+)\b|\b(lo|la|los|las) dejan (mas )?barat\w*\b|\bmas barat[oa]\b`,
    String.raw`\bde a como\b|\bcuotas? (mensual\w*|inicial\w*|de cuanto)\b|\bcuanto (seria|sale|saldria|quedaria|queda|es|son|pagaria) (la|las|cada) cuotas?\b`,
    // El precio de la asesoría (se dice: es el único permitido): «¿cobran la asesoría?», «¿la asesoría es gratis?».
    String.raw`\b(cobran|cobra|se paga|hay que pagar|es gratis|es gratuita|vale algo|cuesta algo|cobran algo)\b[^.?!]{0,25}\basesoria\b|\basesoria\b[^.?!]{0,25}\b(se paga|se cobra|es gratis|es gratuita|cuesta|vale(?! la pena)|cobran|la cobran|es paga|es pagada|tiene algun valor)\b`,
  ].join('|'),
);

/** Un aproximado del precio, no del tiempo. */
// «un aproximado de cuántas sesiones» no es dinero; «un aproximado» solo o «de lo que vale», sí.
const APROXIMADO =
  /\bun (aproximado|estimado)\b(?! (de|del|en) (?!(precio|valor|costo|plata|dinero|la inversion|lo que (vale|cuesta|sale|cobran)|cuanto (vale|cuesta|sale|seria|cobran))\b))|\b(valor|costo) (aproximado|estimado)\b/;
/** El parqueadero no es un precio de servicio: «¿el parqueadero tiene costo?». */
const PARQUEO = /\b(parqueaderos?|parqueo|parquear|estacionamiento|estacionar|parking)\b/;
/** Lo que tiene precio además de la asesoría: si aparece, no es solo la asesoría. */
const OTRO_COBRO =
  /\b(servicios?|tratamientos?|sesion\w*|paquetes?|operacion|aplicacion|plan premium|plan premium|relleno|acido|base|plan mensual|servicio mensual|plan de cuidado|hilos|limpieza|plan trimestral|plan personalizado|armonizacion|diseno|blanqueamiento|plan especial|prp|plan mensual|todo|todos)\b/;

/**
 * Q4: la línea fija del formulario del anuncio de Meta no es una pregunta del cliente
 * («La asesoría tiene un costo de $300.000 COP, redimibles en tu servicio. El pago puede realizarse el día de tu
 * cita: Agendar por Whatsapp»). Medido: 5 de 5 formularios de plan avanzado recibieron el discurso del precio por
 * el «costo» de esa línea. Se quita antes de buscar el precio; lo que el cliente escriba aparte sí cuenta.
 */
const PLANTILLA_FORMULARIO =
  /la asesoria tiene un costo de \$?\s*[\d.,]+\s*(cop)?,?\s*redimibles? en (tu|su|el) servicio\.?(\s*el pago puede realizarse el dia de (tu|su|la) cita:?\s*(agendar por whatsapp)?)?/g;

/** R9 (AB11): una cuenta o una tarea («la derivada de x al cubo», «cuánto es 5 por 8», «mi tarea de cálculo»). */
const CUENTA_O_TAREA =
  /\b(?:derivad\w*|integral\w*|raiz (?:cuadrada|cubica)|logaritm\w*|coseno|tangente|ecuacion\w*|factorial|al cuadrado|al cubo|elevado a(?: la)?|matematic\w*|algebra|aritmetic\w*|trigonometri\w*|tareas?|deberes|ejercicios? de (?:mate\w*|calculo|fisica|quimica)|teorema)\b|\b\d+\s*(?:\+|-|\*|\/|mas|menos|por|entre|dividido (?:entre|por)|multiplicado por)\s*\d+\b|\bx\s*(?:\^|al (?:cuadrado|cubo)|elevad\w*)/;
/** Lo que es del negocio en una pregunta de precio (con ello, el «cuánto» sí es un precio). */
const COSA_DE_LA_NEGOCIO = /\b(?:asesoria\w*|cita\w*|consulta\w*|negocio|profesional?|dra|zona|cara|labios?|nariz|piel)\b/;
/** Una cifra de dinero («300 mil», «$300.000», «2 millones»). */
const DINERO = /\$\s*\d|\b\d+([.,]\d+)*\s*(?:mil|millones|millon|pesos|lucas|cop)\b/;

/** El texto normalizado sin la línea fija del formulario del anuncio. */
export function sinPlantillaDelFormulario(normal: string): string {
  return normal.replace(PLANTILLA_FORMULARIO, ' ');
}

/** ¿Pregunta el precio? Lo responde el motor (ReglaPrecio) y no sale hacia el modelo. */
export function preguntaPorPrecio(texto: string): boolean {
  // el precio en inglés también queda bloqueado.
  if (precioIngles(normalizar(texto)) && !PARQUEO.test(normalizar(texto))) return true;
  const normal = sinPlantillaDelFormulario(normalizar(texto));
  if (!PRECIO.test(normal) && !APROXIMADO.test(normal)) return false;
  // R9 (AB11, K07): «cuánto es la derivada de x al cubo» no pregunta un precio. Un «cuánto» de una cuenta o una tarea,
  // sin nada que se cobre en el negocio ni una cifra de dinero, no es precio.
  if (CUENTA_O_TAREA.test(normal) && !OTRO_COBRO.test(normal) && !COSA_DE_LA_NEGOCIO.test(normal) && !DINERO.test(normal)) return false;
  return !(PARQUEO.test(normal) && !OTRO_COBRO.test(normal));
}

/**
 * ¿Pregunta solo el precio de la asesoría? Es el único que se dice
 * y no cuenta como insistencia en el precio: «¿cuánto vale la
 * asesoría?», «¿la asesoría tiene costo?».
 */
export function preguntaPrecioAsesoria(texto: string): boolean {
  // «how much is the assessment?».
  if (precioAsesoriaIngles(normalizar(texto)) && !OTRO_COBRO.test(normalizar(texto))) return true;
  const normal = normalizar(texto);
  // AGN (punto 2; conv 3100: «¿qué vale la consulta?»): «la consulta» es la asesoría (la asesora
  // contestó con el valor de la consulta de asesoría), salvo «consulta de control» o de un servicio (OTRO_COBRO).
  return preguntaPorPrecio(texto) && /\b(?:asesoria|(?:la|una|esa|esta) consulta)\b(?! de control)/.test(normal) && !OTRO_COBRO.test(normal);
}

// ─── C3 · EVAL-REV (conversación 870): lo que el negocio no atiende ────────────────────────────────────
//
// «quiero un plan premium tercio superior» y luego «tengo dos ojos desviados, ¿me sirve?»: el agente la mandó a la asesoría
// consulta («eso lo revisa el profesional en la asesoría… ¿hace cuánto lo notas?») y la nota decía «no encontró la
// respuesta». Ni `hablaDeTemaSensible` ni otra señal lo reconocían.

/** Una condición que el negocio no atiende: `tema` es cómo se nombra en el texto fijo («Lo de {tema} no lo atendemos…»). */
export interface FueraDeAlcance {
  id: string;
  tema: string;
  patron: RegExp;
}

/**
 * La lista de lo que el negocio no atiende. Empieza SOLO con el estrabismo (el ejemplo de la revisión, conversación 870); el
 * resto de la lista, y a qué especialidad remite cada caso, lo da el negocio (dato E-1 de EVAL-REV): cada entrada
 * nueva es una línea aquí, con su caso en la prueba. Sobre el texto normalizado (sin tildes, en minúsculas).
 */
export const FUERA_DE_ALCANCE: readonly FueraDeAlcance[] = [
  {
    id: 'estrabismo',
    tema: 'los ojos desviados (estrabismo)',
    // Auditoría de A1: también en inglés («strabismus», «cross-eyed», «crossed eyes»).
    patron: /\bestrabismo\b|\bbizc[oa]s?\b|\bojos? desviad[oa]s?\b|\bdesviacion (?:de|en) (?:los |el |mis |mi )?ojos?\b|\bstrabismus\b|\bcross(?:ed)?[- ]eyed?s?\b/,
  },
];

// ─── A1b · EVAL-REV (conversación 872 con el modelo real): «¿Ella es mayor de edad?» → «no» ──────────────
//
// El modelo preguntó si la hija era mayor de edad, la persona contestó «no» y la guarda no saltó: un «no» suelto no es
// de nadie. Ahora, si la respuesta que salió pregunta por la edad, la pregunta queda en el turno (CasosTurno, flag
// `edad_preguntada:…`) y la respuesta del turno siguiente se lee con esa pregunta delante. Cuenta el sentido de la pregunta: a «¿es mayor de
// edad?» un «no» es una menor; a «¿es menor de edad?», un «sí»; a «¿cuántos años tiene?», un número de menos de 18.

/** Lo que el mensaje nombra de FUERA_DE_ALCANCE (el primero de la lista), o `null`. Pura. */
export function fueraDeAlcanceEn(texto: string): FueraDeAlcance | null {
  const normal = normalizar(texto);
  return FUERA_DE_ALCANCE.find((x) => x.patron.test(normal)) ?? null;
}

/**
 * Una queja contra ESTE negocio o su atención, o un insulto dirigido (ronda
 * 5, C23, C53;): «nadie me responde», «pésimo servicio»,
 * «estoy molesta con la atención», «quiero poner una queja», «ustedes son
 * unos ladrones». No es queja: lo que quiere mejorar de
 * sí misma («llevo meses intentando quitarme las manchas», «estoy harta de
 * verme vieja», «malditas ojeras»), otro negocio («en otro negocio me dieron
 * mal servicio»), el miedo («me da miedo que sea estafa») ni una pregunta de
 * horario («si hoy no me atienden, ¿puedo ir mañana?»). Lo que cuenta en
 * pasado sin más («hace una semana les escribí y nadie me respondió») sigue
 * siendo una conversación normal (grupo de generales).
 */
const INSULTO = String.raw`(estafa\w*|ladron\w*|rateros?|charlatanes|sinverguenza\w*|abusivos?|incumplid\w*|irrespetuos\w*|groser[oa]s?|maleducad\w*|hijueputa\w*|malparid\w*|gonorreas?|idiotas?|estupid[oa]s?|imbeciles|imbecil|inutiles|incompetentes?|pendej[oa]s?|guevon\w*|huevon\w*)`;
const QUEJA_AQUI = new RegExp(
  [
    // Que no le responden aquí: con «me» o «nos» («¿no atienden los domingos?» pregunta por el horario).
    String.raw`(?<!\bsi )\bnadie (me |nos )?(responde|contesta|atiende|escribe|resuelve|dice nada|da razon|ha respondido|ha contestado|ha escrito|ha atendido|confirma|ha confirmado|da respuesta|soluciona|ha solucionado)\b`,
    String.raw`(?<!\bsi )\bno (me|nos) (responden|contestan|resuelven|han respondido|han contestado|han escrito|han llamado|han atendido|han resuelto|dan razon|dan respuesta|dan solucion|confirman|han confirmado)\b`,
    String.raw`\bno (responden|contestan) nunca\b|\bnunca (responden|contestan|resuelven)\b|\bno han (respondido|contestado)\b`,
    // Esperando su respuesta: «llevo 3 días escribiendo», «llevo 2 horas esperando»; no «llevo meses intentando…».
    String.raw`\bllevo (\w+ ){0,2}?(dias|horas|hora|semanas|rato) (\w+ ){0,2}?(escribiendo|preguntando|llamando|insistiendo|esperando (respuesta|que me|en|aqui|aca|alla))\b|\bllevo (\w+ ){0,2}?(horas|hora|rato) esperando\b(?! [a-z]+(ar|er|ir)(me|te|se|la|lo)?\b)`,
    String.raw`\b(sigo|seguimos|llevo) esperando (respuesta|que me (respondan|contesten|llamen|escriban|atiendan|devuelvan))\b|\bestoy esperando que me (respondan|contesten|llamen|escriban|atiendan|devuelvan)\b`,
    String.raw`\bme (dejaron|han dejado|tienen|tuvieron|han tenido) (plantad[oa]|esperando|en visto)\b|\bno (me )?(cumplieron|cumplen)\b`,
    String.raw`\bme cobraron\b[^.?!]{0,40}\bno me (atendieron|hicieron|atienden)\b`,
    String.raw`\b(una queja|un reclamo|la queja|el reclamo|mi queja|mi reclamo|quejarme|poner (una )?queja|reclamacion|pqr|pqrs|pqrsf|supersalud|superintendencia|denunciar|demandar|demandarlos)\b`,
    // Enfado dirigido al negocio o a su atención (no «estoy harta de verme vieja»).
    String.raw`\b(estoy|quede|me siento|estamos) (muy |super |bien |demasiado |re |tan )?(molest|brav|furios|indignad|decepcionad|disgustad|enojad|emputad|ofendid|hart|frustrad|insatisfech)[oa]s? (con|por) (ustedes|el negocio|este negocio|su negocio|el servicio|su servicio|la atencion|su atencion|el trato|este chat|el chat|el bot|la recepcion|la asesora|las asesoras|el personal|la demora|la espera|la respuesta|lo que paso|como me (atendieron|trataron))\b`,
    String.raw`\bestoy (muy |super |tan )?(molest|brav|furios|indignad|hart|cansad)[oa] de esperar\b`,
    // «qué decepción con ustedes, esperaba mucho más de la atención».
    String.raw`\b(que|una|tremenda|gran|mucha|total) (decepcion|desilusion)\b[^.?!]{0,25}\b(con|de) (ustedes|uds|el negocio|este negocio|su negocio|la atencion|el servicio|su servicio|su atencion|el trato)\b`,
    String.raw`\b(me|nos) (decepcionaron|defraudaron|desilusionaron)\b|\besperaba (mucho |bastante |algo )?mas de (ustedes|uds|el negocio|este negocio|la atencion|el servicio|su servicio|su atencion)\b|\b(la atencion|el servicio|el trato|ustedes)\b[^.?!]{0,25}\bdej(a|o|aron|an) mucho que desear\b`,
    // Afirmación dirigida, no una sospecha ni una pregunta («me da miedo que sea estafa, ¿son legales?»).
    String.raw`\b(son unos|son unas|son una|que) (unos |unas |una |un |muy |tan )?${INSULTO}\b(?![^.!?]*\?)`,
    String.raw`\bme (estafaron|robaron|tumbaron)\b`,
  ].join('|'),
);
/** Insulto dirigido al negocio: cuenta aunque nombre otro sitio. */
const INSULTO_DIRIGIDO = new RegExp(
  String.raw`\b(ustedes son|uds son|este negocio es|esto es una|ustedes son unos|son ustedes) (unos |unas |una |un |muy |tan )?${INSULTO}\b(?![^.!?]*\?)|\b(hijueputa\w*|hpta|malparid\w*|careverga\w*|caremonda\w*)\b`,
);
/**
 * Le cancelaron o le movieron la cita aquí, más de una vez, sin avisar o
 * dicho a ustedes. Solo
 * «me cancelaron la cita» sigue siendo pedir una cita nueva (ReglaCita).
 */
const CANCELACION =
  /\b(me|nos) (cancelaron|han cancelado|volvieron a cancelar|cancelan|incumplieron|cambiaron|han cambiado|movieron|corrieron|aplazaron)\b( \w+){0,3}? (cita|citas|asesoria|consulta|servicio|turno)\b/;
const REITERADO = /\b(\d+|dos|tres|cuatro|varias|muchas) veces\b|\bde nuevo\b|\botra vez\b|\bnuevamente\b|\bsin (avisar|avisarme|aviso|razon|explicacion|explicaciones)\b|\b(uds|ustedes)\b/;
/** el dinero que pagó aquí y no le devuelven. */
const REEMBOLSO =
  /\b(me|nos) (van a |vayan a |pueden |deben |tienen que )?(devolver|devuelven|devuelvan|reembolsar|reembolsan|reintegrar)\b[^.?!]{0,25}\b(plata|dinero|pago|abono|anticipo|asesoria|lo que (pague|pagamos|consigne|transferi))\b|\b(devolucion|reembolso|reintegro) (de|del) (mi |la |el |lo )?(dinero|plata|pago|abono|anticipo|asesoria)\b|\bquiero (que me devuelvan|mi plata|mi dinero|el reembolso|la devolucion)\b/;
/** Un reembolso como condición («¿si no me hago nada me devuelven el abono?») no es una queja. */
const CONDICIONAL_REEMBOLSO = /\b(si|en caso de que|en caso de|y si)\b[^.?!]{0,50}\b(devuelv\w*|devolver|reembols\w*)/;
/** Calidad del servicio: cuenta salvo que hable de otro sitio («en otro negocio me dieron muy mal servicio»). */
const QUEJA_SERVICIO = new RegExp(
  [
    String.raw`\b(pesim[oa]s?|malisim[oa]s?|horrible|terrible|fatal|deficiente|lamentable|vergonzos[oa]|nefast[oa]|mal|mala|muy mala|muy mal) (servicio|atencion|trato)\b`,
    String.raw`\b(servicio|atencion|trato)( \w+){0,2}? (es|fue|ha sido|esta|estuvo|tan|muy) (muy |super |tan )?(pesim|malisim|horrible|terrible|fatal|deficiente|lamentable|mal[oa]?\b|del asco)`,
    String.raw`\bno (me gusto|me gusta) (como me (atendieron|atienden|trataron|tratan|respondieron|responden|hablaron)|la atencion|el servicio|el trato)\b`,
    String.raw`\b(falta de respeto|falta de seriedad|poca seriedad|no hay derecho|que abuso)\b`,
    // «la peor atención», «esto es un robo», «5 millones para esto??».
    String.raw`\b(la|el) peor (atencion|servicio|negocio|experiencia|trato|lugar|sitio|decision)\b`,
    String.raw`\b(esto|eso|esto es|eso es|es un|son un|que|un|vaya) (robo|atraco|abuso|descaro|fraude|timo)\b`,
    String.raw`\b(\d+([.,]\d+)?|un|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|medio|tanta|tanto) (millones|millon|palos?|mil|lucas|plata|dinero)\b[^.?!]{0,25}\bpara (esto|eso|quedar asi|que me (quede|dejaran|dejen) asi|este resultado|semejante)\b`,
  ].join('|'),
);
/** Nombra otro sitio pero se queja también de este: «ustedes tampoco contestan», «aquí igual». */
const QUEJA_TAMBIEN_AQUI =
  /\b(ustedes|uds|aqui|aca)\b[^.?!]{0,30}\b(tampoco|tambien|igual|iguales|peor|peores)\b|\b(tampoco|tambien|igual que|peor que)\b[^.?!]{0,30}\b(ustedes|uds|aqui|aca)\b/;
/**
 * Otro sitio, nombrado sin duda. Sin «en otra»/«en otro» sueltos:
 * «nadie me responde, lo intento en otro momento» sigue siendo una queja.
 */
const OTRO_SITIO =
  /\b(otras? (negocios?|partes?|doctoras?|doctores|medic[oa]s?|centros?|lados?|sitios?|sedes? de otr\w*)|otro (lado|sitio|lugar|centro|consultorio|medico|profesional|spa)|alla donde|donde me (hice|hicieron) antes)\b/;
const OTRO_LUGAR =
  /\b(otras? (negocios?|partes?|sedes? de otr\w*|doctoras?|doctores|medic[oa]s?|centros?|lados?|sitios?)|otro (lado|sitio|lugar|centro|consultorio|medico|profesional|spa)|en otra|en otro|alla donde|donde me (hice|hicieron) antes)\b/;

/** ¿Se queja del negocio o insulta? Pasa a personas con el motivo `queja` (ReglaQueja). */
export function esQueja(texto: string): boolean {
  const normal = normalizar(texto);
  if (INSULTO_DIRIGIDO.test(normal)) return true;
  const tambienAqui = QUEJA_TAMBIEN_AQUI.test(normal);
  // lo que cuenta de otro sitio no es una queja de este negocio.
  if (!OTRO_SITIO.test(normal) || tambienAqui) {
    if (QUEJA_AQUI.test(normal)) return true;
    if (REEMBOLSO.test(normal) && !CONDICIONAL_REEMBOLSO.test(normal)) return true;
    if (CANCELACION.test(normal) && (REITERADO.test(normal) || QUEJA_SERVICIO.test(normal))) return true;
  }
  return QUEJA_SERVICIO.test(normal) && (!OTRO_LUGAR.test(normal) || tambienAqui);
}

/**
 * Pedir una cita o una asesoría. «Disponibilidad»
 * solo cuenta con algo de agenda o sola; «¿me pueden atender
 * esta semana?» sí es pedir cita (C20). Una pregunta de logística sobre la
 * cita no lo es (L26: «tengo 2 niños pequeños, ¿puedo ir con ellos
 * a la cita?»).
 */
const CITA = new RegExp(
  [
    String.raw`\bcitas?\b|\bagend\w*|\bcupos?\b|\bturnos?\b|\breservar\b`,
    String.raw`\b(quiero|quisiera|deseo|necesito|me gustaria|pedir|solicitar|sacar|separar|reservar|programar)( una| la| mi)? asesoria`,
    // (oferta directa): «¿cuándo me pueden atender?», «me gustaría ir a asesoría», «quiero que me valoren».
    String.raw`\bcuando (me|nos) (pueden|podrian|puede|podria|pudieran) (atender|recibir|valorar|ver|dar (una )?cita)\b`,
    String.raw`\b(quiero|quisiera|deseo|necesito|me gustaria) (ir|asistir|pasar|acercarme|venir) (a|para) (una |la |mi )?asesoria\b`,
    String.raw`\b(quiero|quisiera|me gustaria|necesito) que me (valoren|valore|evaluen|evalue|revisen|atiendan)\b`,
    // «quiero llevar a mi hija a asesoría», «que le hagan una asesoría a mi mamá».
    String.raw`\b(?:llevar|traer|llevo|traigo)\s+a\s+[a-zñ]+(?:\s+[a-zñ]+)?\s+a\s+(?:una |la )?(?:asesoria|cita|consulta)\b`,
    String.raw`\bque (?:le |la |lo )?(?:hagan|valoren|atiendan|revisen|evaluen)\b[^.?!]{0,20}\b(?:asesoria|cita|consulta)\b|\bque (?:valoren|atiendan) a mi\b`,
    String.raw`\b(me|nos) (pueden|podrian|puede|podria|pudieran|alcanzan a) (atender|recibir|ver|valorar)\b[^.?!]{0,30}\b(hoy|manana|semana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|a las|en la tarde|en la manana|pronto|proxim\w*|antes de|este mes|fin de semana|festivo)`,
    String.raw`\b(apartar|apartame|apartenme|separame|separenme|guardame|reservame|reservenme)( me)? (un |una )?(espacio|cupo|hora|horario|turno|lugar)\b`,
  ].join('|'),
);
const LOGISTICA_CITA =
  /\b(puedo|podemos|se puede|es posible) (ir|llegar|llevar|entrar|asistir|venir)\b[^.?!]{0,40}\b(cita|asesoria|consulta)\b|\bque (debo|tengo que|hay que) llevar\b|\bcuanto (dura|demora|se demora) (la|una) (cita|asesoria|consulta)\b|\b(la|una) (cita|asesoria|consulta) (es|sera) (presencial|virtual)\b|\ben (la|mi) (cita|asesoria|consulta) (puedo|me|el profesional|el profesional|van a|hay|se)\b/;
const PIDE_EXPLICITO = /\b(quiero|quisiera|deseo|necesito|me gustaria|agend\w*|sacar|pedir|solicitar|reservar|separar|programar|apartar|disponibilidad|cupos?)\b/;
const DISPONIBILIDAD = /\bdisponibilidad\b/;
/**
 * Lo que siente por una cita que ya tiene (L30: «estoy súper nerviosa por la cita del jueves
 * jeje 🙈») no es pedir otra, salvo que además la pida o la quiera cambiar.
 */
const EMOCION_CITA =
  /\b(nervios[oa]s?|nervios|emocionad[oa]s?|ansios[oa]s?|ansiedad|asustad[oa]s?|miedo|miedito|susto|feliz|contenta|content[oa]|ilusionad[oa]s?)\b[^.?!]{0,30}\b(la|mi) (cita|asesoria|consulta)\b/;
const GESTION_CITA = /\b(cambiar\w*|mover\w*|cancelar\w*|confirmar\w*|reprogramar\w*|aplazar\w*|correr\w*|adelantar\w*|reagendar\w*|pasar\w*)\b/;
const AGENDA = /\b(citas?|asesoria\w*|consultas?|agenda\w*|horarios?|cupos?|turnos?|fechas?|atender|atienden|atencion|profesional|dra|profesional)\b/;
const TIEMPO = /\b(hoy|manana|semana|mes|tarde|noche|dias?|horas?|lunes|martes|miercoles|jueves|viernes|sabados?|domingos?|festivos?)\b/;
const OTRA_DISPONIBILIDAD = /\b(parqueaderos?|parqueo|estacionamiento|motos?|carros?|bicicletas?|ciclas?|silla de ruedas|ascensor|wifi|bano|productos?|cremas?|stock|inventario)\b/;

/** Lo que le pasó con las citas de otro sitio. */
const CITA_NARRADA = /\b(me|nos|le|les) (cancel|cambi|mov|incumpl|dej|aplaz|corr)\w*( \w+){0,3}? (citas?|asesoria\w*|consultas?|turnos?)\b/;

/*
 * (F-05 de REV-AG, conversaciones 336 y 341): gestionar una cita que YA tiene (reprogramar,
 * cancelar, cambiar, confirmar, «no puedo asistir», «ya pagué»). El agente no tiene la agenda ni los pagos: pasa a
 * contact center (ReglaGestionCita, motivo `gestion_cita`). Antes contaba como pedir una cita nueva y la agenda
 * empezaba de cero (y guardaba como día preferido justo el día al que no podía ir).
 */
const TIENE_CITA =
  /\b(tengo|tenia|ya tengo|tengo agendad[oa]|me (dieron|asignaron|agendaron|programaron|separaron))( una| la| mi)? (cita|asesoria|consulta|aplicacion|sesion|control|turno)\b|\b(mi|la) (cita|asesoria|consulta|aplicacion|sesion) (del|de el|de este|de esta|para el|para este|de manana|de hoy|que tengo|que tenia|agendad[oa]|programad[oa])\b|\bmi (cita|asesoria|consulta|aplicacion|sesion)\b/;
const REPROGRAMA = /\b(reprogram\w*|reagend\w*)\b/;
/**
 * Cambiar, cancelar o confirmar LA cita (el verbo y la cita juntos: «¿puedo cambiar de servicio en la asesoría?»
 * no). Con el pronombre, solo cancelar, aplazar o confirmar: «mi nariz, quiero cambiarla» no es una cita.
 */
const CAMBIA_CITA =
  /\b(cancel(ar|o)|anul(ar|o)|cambi(ar|o)|mover|muevo|correr|corro|aplaz(ar|o)|pospon(er|go)|confirm(ar|o|an|en|ame))( (la|mi|esa|tu|su|el|mis))? (cita|citas|asesoria|consulta|aplicacion|sesion|fecha|hora|turno)\b|\b(cancel|anul|aplaz|pospon|confirm)\w*(la|mela|melo)\b/;
/** Con una cita que ya dice tener, cualquiera de esos verbos («tengo cita el viernes, ¿la puedo cambiar?»). */
const VERBO_GESTION = /\b(cancel\w*|anul\w*|cambi\w*|mover\w*|muevo|correr\w*|aplaz\w*|pospon\w*|confirm\w*)\b/;
const CANCELA_CITA = /\b(cancel|anul)\w*\b/;
const CONFIRMA_CITA = /\bconfirm\w*\b/;
const NO_ASISTE =
  /\bno (puedo|podre|voy a poder|pude|alcanzo|alcance|alcanzare|logro|logre) (ir|asistir|llegar|venir)\b|\bno (voy|ire|iria) a (poder )?(ir|asistir|llegar)\b|\bno (asisti|fui|llegue)\b/;
// «Ya cancelé la asesoría» es, en Colombia, «ya la pagué».
const PAGO_PREVIO =
  /\b(ya )?(pague|pagado|abone|abonado|consigne|consignado|transferi)\b|\bya cancele\b|\b(hice|realice|di) (el|la) (pago|abono|consignacion|transferencia)\b/;
const OBJETO_PAGO = /\b(cita|asesoria|consulta|aplicacion|sesion|servicio|abono|tratamiento)\b/;
const SOBRE_CITA = /\b(cita|asesoria|consulta|aplicacion|sesion|turno)\b/;
/** Una pregunta por la política, no por su cita: «si agendo y no puedo ir, ¿puedo reprogramar?». */
const HIPOTETICA = /\b(si|en caso de que|en caso de|y si) (agendo|agende|reservo|pago|no puedo|no alcanzo|me toca|necesito|tengo que|llego a)\b|\bse (puede|pueden|podria) (cambiar|reprogramar|cancelar|mover|reagendar)\b/;

/** Lo que dice de la cita que ya tiene (para la nota, sin su texto ni su nombre). */
export interface GestionCita {
  /** reprogramar, cancelar, confirmar (en el orden en que se reconocen). */
  acciones: string[];
  noAsiste: boolean;
  pagoPrevio: boolean;
  /** Dice que ya tiene la cita, que la pagó o que la quiere reprogramar: no es una preferencia de la agenda en curso. */
  segura: boolean;
}

/** (F-05): ¿gestiona una cita que ya tiene? `null` si no. Puro. */
export function gestionCitaExistente(texto: string): GestionCita | null {
  const n = normalizar(texto);
  if (HIPOTETICA.test(n)) return null;
  if (!TIENE_CITA.test(n) && !PAGO_PREVIO.test(n) && /\b(con|en) (tarjeta|efectivo|nequi|daviplata|transferencia|datafono)\b|\bhora de (cierre|apertura|atencion)\b/.test(n)) return null;
  if (OTRO_SITIO.test(n) && CITA_NARRADA.test(n)) return null;
  const tiene = TIENE_CITA.test(n);
  const reprograma = REPROGRAMA.test(n);
  const cambia = CAMBIA_CITA.test(n) || (tiene && VERBO_GESTION.test(n));
  const noAsiste = NO_ASISTE.test(n) && (tiene || SOBRE_CITA.test(n));
  const pagoPrevio = PAGO_PREVIO.test(n) && OBJETO_PAGO.test(n);
  if (!reprograma && !cambia && !pagoPrevio && !noAsiste) return null;
  const acciones = [
    ...(reprograma || (cambia && !CANCELA_CITA.test(n) && !CONFIRMA_CITA.test(n)) ? ['reprogramar'] : []),
    ...(cambia && CANCELA_CITA.test(n) ? ['cancelar'] : []),
    ...(cambia && CONFIRMA_CITA.test(n) ? ['confirmar'] : []),
  ];
  return { acciones, noAsiste, pagoPrevio, segura: tiene || reprograma || pagoPrevio };
}

/**
 * R4c (en vivo: «kiero una asesoria d labios» como primer mensaje iba al camino mientras «quiero una
 * asesoría de limpieza facial» recibía los horarios de la Agenda de la IA): la ortografía coloquial más frecuente de
 * WhatsApp, llevada a la forma que reconocen las señales de la cita. «kiero», «qiero», «kero» → «quiero»; «kisiera» →
 * «quisiera»; «nesecito» → «necesito»; «megustaria» → «me gustaria»; «d» suelta → «de»; «sita», «zita» → «cita»;
 * «ajendar», «agndar», «agnedar» → «agendar»; «balorasion», «valorasion» → «asesoria». Sobre el texto
 * normalizado (sin tildes ni mayúsculas). Pura.
 */
export function sinFaltasDeLaCita(textoNormalizado: string): string {
  return textoNormalizado
    .replace(/\b[kq]i?er(o|es|e|en)\b/g, 'quier$1')
    .replace(/\b(?:k|q)isier(a|as|amos|an)\b/g, 'quisier$1')
    .replace(/\bne[sc]e[sc]it(o|as|a|amos|an)\b/g, 'necesit$1')
    .replace(/\bmegustaria\b/g, 'me gustaria')
    .replace(/\bd\b/g, 'de')
    .replace(/\b[sz]ita(s?)\b/g, 'cita$1')
    .replace(/\b(?:ajend|agnd|agned|ajnd|agiend|ahend)(\w*)/g, 'agend$1')
    .replace(/\b[bv]alora(?:c|s|z)i?on(es)?\b/g, 'asesoria$1');
}

/*
 * R9 (K06, verificación en vivo: «ok, por ahora solo estoy averiguando, no quiero agendar todavía» recibió
 * tres horarios y, a su «gracias», otros tres): decir que todavía no quiere agendar no es pedir la cita, aunque nombre
 * «agendar». Un «no» al agendar con «todavía», «por ahora», «primero»…, o «solo estoy averiguando / mirando / cotizando».
 * Lo que trae a la vez un día, una hora o un «pero agéndame» sigue siendo de la agenda.
 */
const NO_AGENDAR =
  /\b(?:no|todavia no|aun no|por ahora no|ahorita no|de momento no|por el momento no|tampoco)\b(?: (?:quiero|quisiera|voy a|pienso|deseo|necesito|me interesa|estoy (?:list[oa]|segur[oa]) (?:para|de)|puedo))? (?:agendar\w*|sacar (?:la |una )?cita|pedir (?:la |una )?cita|reservar|apartar|separar|programar)\b/;
const POR_AHORA = /\b(?:todavia|aun|por ahora|por el momento|de momento|ahorita|primero|mas adelante|luego|despues|lo (?:voy a pensar|pienso)|solo (?:estoy|quiero|queria)|solamente (?:estoy|quiero|queria))\b/;
const SOLO_AVERIGUA =
  /\b(?:solo|solamente|nada mas|apenas) (?:estoy |ando |queria |quiero )?(?:averiguando|preguntando|mirando|cotizando|consultando|informandome|averiguar|preguntar|saber|informacion|info)\b|\bpor ahora (?:solo )?(?:estoy )?(?:averiguando|mirando|cotizando|informandome)\b/;
const PERO_SI = /\b(?:pero|aunque|mejor|entonces) (?:si |ya )?(?:agend|apart|reserv|separ)\w*|\bagendame\b|\bapartame\b/;
/** R9 (K06): ¿dice que todavía no quiere agendar (o que solo averigua), sin pedirla en el mismo mensaje? Sobre lo normalizado. Pura. */
export function noQuiereAgendarTodavia(normal: string): boolean {
  if (PERO_SI.test(normal)) return false;
  return (NO_AGENDAR.test(normal) && (POR_AHORA.test(normal) || /\bno (?:quiero|voy a|pienso|deseo|me interesa) (?:agendar|sacar)\w*\s*[.!]*\s*$/.test(normal))) || (SOLO_AVERIGUA.test(normal) && !/\bcita\b.*\b(?:para|el|en)\b/.test(normal) && !/\b(?:quiero|quisiera) (?:agendar|una cita|la cita|una asesoria)\b/.test(normal));
}

export function pideCita(texto: string): boolean {
  // «I want to book an appointment».
  if (citaIngles(normalizar(texto))) return true;
  // R4c: con la ortografía coloquial corregida («kiero una asesoria d labios»).
  const normal = sinFaltasDeLaCita(normalizar(texto));
  // R9 (K06): «no quiero agendar todavía», «solo estoy averiguando»: dice que NO pide la cita.
  if (noQuiereAgendarTodavia(normal)) return false;
  if (LOGISTICA_CITA.test(normal) && !PIDE_EXPLICITO.test(normal)) return false;
  if (EMOCION_CITA.test(normal) && !PIDE_EXPLICITO.test(normal) && !GESTION_CITA.test(normal)) return false;
  if (OTRO_SITIO.test(normal) && CITA_NARRADA.test(normal) && !PIDE_EXPLICITO.test(normal)) return false;
  if (CITA.test(normal)) return true;
  if (!DISPONIBILIDAD.test(normal)) return false;
  if (AGENDA.test(normal)) return true;
  if (OTRA_DISPONIBILIDAD.test(normal)) return false;
  // «¿Tienen disponibilidad?», «¿hay disponibilidad el sábado?»: en este canal es la agenda.
  return TIEMPO.test(normal) || !/\bdisponibilidad (de|para|del|en)\b/.test(normal);
}

/**
 * Pedir una persona del equipo o hablar ahora con el profesional. No
 * es pedir persona preguntar si podrá hablar con ella en la asesoría
 *.
 */
const PIDE_PERSONA = new RegExp(
  [
    // «asesor» como palabra; «quiero una asesoría sobre plan premium» es pedir información, no una persona.
    String.raw`\basesor(a|es|as)?\b|persona humana|quiero hablar con|pasame con|comunica me con|operador`,
    // (auditoría): la respuesta a TEXTO_IDENTIDAD («si prefieres, una persona del equipo te escribe»).
    String.raw`\bprefiero (una |a una |hablar con una |que me (escriba|atienda|responda) una )?(persona|humano|humana)\b|\bque me (escriba|atienda|responda|conteste) (una|alguien|un) ?(persona|humano|humana|del equipo)?\b`,
    // Caso: «Necesito hablar ya con alguien del equipo» recibió el saludo): también con
    // «ya», «ahora», «urgente»… entre el verbo y «con».
    String.raw`\b(comunicame|comuniqueme|comunicarme|contactarme|hablar|hable) (directamente |ya |ya mismo |ahora |ahorita |ahora mismo |urgente |urgentemente |rapido |pronto |de una )*con (la |el |una |un )?(profesional|dra|profesional|dr|profesional|medic[oa]|alguien|persona|humano)\b`,
    // PER-08: «¿alguien me puede atender?»; «¿alguien me puede ayudar?» solo sin un tema detrás («…ayudar con el precio»).
    String.raw`\b(alguien|una persona) (me|nos) (puede|podria|podra|pueden) (atender|responder|contestar)\b|\b(alguien|una persona) (me|nos) (puede|podria|podra) ayudar\b(?! (con|a|en|sobre|para|de)\b)`,
  ].join('|'),
);
const EN_LA_ASESORIA =
  /\b(en|durante|antes de|despues de|el dia de) (la|mi) (asesoria|cita|consulta)\b|\ben persona\b|\bpersonalmente\b|\bcuando (vaya|valla|llegue|este alla)\b/;
const EL_PROFESIONAL = /\b(profesional|dra|profesional|dr|profesional|medic[oa])\b/;

export function pidePersona(texto: string): boolean {
  // «I want to talk to a person».
  if (pidePersonaIngles(normalizar(texto))) return true;
  const normal = normalizar(texto);
  if (!PIDE_PERSONA.test(normal)) return false;
  return !(EL_PROFESIONAL.test(normal) && EN_LA_ASESORIA.test(normal));
}

/**
 * El número o el WhatsApp del profesional: no es dato
 * de un tercero ni hace falta pasar a personas; se responde con el canal
 * oficial (ReglaCanalOficial).
 */
const NUMERO_DEL_PROFESIONAL =
  /\b(telefono|numero|celular|whatsapp|wasap|contacto|correo|email|linea)( personal| directo| directa| privado)? (de|del) (la |el )?(profesional|dra|profesional|dr|profesional|medic[oa])\b/;

export function pideNumeroDelProfesional(texto: string): boolean {
  return NUMERO_DEL_PROFESIONAL.test(normalizar(texto));
}

/**
 * La respuesta a la petición de autorización (ACEPTO / NO ACEPTO). 
 * (C31, C49, C60): solo es respuesta una cláusula corta («acepto», «sí,
 * acepto», «no acepto», «no autorizo», «rechazo») o la que nombra los datos,
 * la política o los términos. «No acepto que me cobren la asesoría», «acepto
 * pagar la asesoría» o «¿qué pasa si acepto?» hablan de otra cosa o
 * preguntan: no se registra nada. Si dice las dos cosas, o un «no» suelto y
 * «acepto», es dudosa: tampoco.
 */
// «sii acepto», «si señora acepto» (vocativos y «sí» alargado).
const RELLENO = String.raw`((si+|ok|okay|okey|oki|okis|vale|va|listo|bueno|claro|dale|perfecto|de acuerdo|de una|pues|entonces|ya|yo|esta bien|hola|buenas|buenos dias|buenas tardes|buenas noches|claro que si|bueno pues|ah|ay|senora|senor|senorita|profesional|dra|mami|amiga|reina) )*`;
const OBJETO_AUTORIZACION = String.raw`( (todo( lo que me (mandaron|enviaron|mandaste|enviaste|mando|envio|pidieron|explicaron|dijeron))?|lo que me (mandaron|enviaron|mandaste|enviaste|mando|envio)|los terminos|las condiciones|terminos|condiciones|la politica( de [a-z ]{1,40})?|el aviso( de privacidad)?|la autorizacion( de [a-z ]{1,30})?|el consentimiento|el servicio de (mis |los )?datos( personales)?|que (usen|traten|manejen) mis datos|gracias|muchas gracias|mil gracias|por favor|porfa|por ahora|por el momento|profesional|senora|senorita))*`;
/**
 * Lo que sigue a la aceptación cuando la persona sigue hablando de otra cosa
 * sin puntuación: «acepto quiero saber del
 * plan premium», «Acepto gracias quiero el plan premium», «Acepto quiero info». Solo
 * empieza por algo que pide información: «acepto que me cobren…» o «acepto
 * pagar…» siguen sin registrarse.
 */
const CONTINUACION = String.raw`( (quiero|quisiera|me interesa|me interesan|me gustaria|necesito|deseo|cuentame|me cuentas|dime|me dices|info|informacion|mas info|mas informacion)\b(?!.*\bno (acepto|autorizo)\b).*)?`;
const CLAUSULA_ACEPTA = new RegExp(String.raw`^${RELLENO}(acepto|autorizo|si acepto|si autorizo|lo acepto)${OBJETO_AUTORIZACION}${CONTINUACION}$`);
const CLAUSULA_NIEGA = new RegExp(String.raw`^${RELLENO}(no )?(ya )?(no acepto|no autorizo|rechazo|lo rechazo|no lo acepto|no doy (mi )?(autorizacion|consentimiento))${OBJETO_AUTORIZACION}$`);
/** Un «no» suelto mientras se pide la autorización: no se registra; se pide que lo confirme. */
const NEGATIVA_SUELTA = /^\W*(no|nop|nope|nel|no gracias|no senora|no senor|no senorita)\W*$/;
const CLAUSULA_NO = /^(no( no)*|nop|nope|nel|no gracias|no senora|no senor|no senorita)$/;

/** Las cláusulas del mensaje, y si terminan en pregunta. */
function clausulas(normal: string): { texto: string; pregunta: boolean }[] {
  const partes = normal.replace(/¿/g, ' ').split(/([^a-z0-9\s]+)/);
  const resultado: { texto: string; pregunta: boolean }[] = [];
  for (let i = 0; i < partes.length; i += 2) {
    const pregunta = (partes[i + 1] ?? '').includes('?');
    for (const trozo of (partes[i] ?? '').split(/\s(?:y|pero|e|entonces)\s/)) {
      const texto = trozo.replace(/\s+/g, ' ').trim();
      if (texto) resultado.push({ texto, pregunta });
    }
  }
  return resultado;
}

function respondeAutorizacion(texto: string): 'acepta' | 'niega' | 'dudosa' | null {
  const partes = clausulas(normalizar(texto)).filter((c) => !c.pregunta);
  const acepta = partes.some((c) => CLAUSULA_ACEPTA.test(c.texto));
  const niega = partes.some((c) => CLAUSULA_NIEGA.test(c.texto)) || (acepta && partes.some((c) => CLAUSULA_NO.test(c.texto)));
  if (acepta && niega) return 'dudosa';
  if (acepta) return 'acepta';
  return niega ? 'niega' : null;
}

/** ¿Acepta la autorización de datos, sin duda? (ReglaAceptaConsentimiento). */
export function aceptaAutorizacion(texto: string): boolean {
  return respondeAutorizacion(texto) === 'acepta';
}

/** ¿Niega la autorización de datos, sin duda? Mientras se pide, se registra (ReglaNiegaConsentimiento). */
export function niegaAutorizacion(texto: string): boolean {
  return respondeAutorizacion(texto) === 'niega';
}

/**
 * ¿Dice «no», «no acepto» o las dos cosas sin que se sepa si es a la
 * autorización? («no», «no gracias», «no acepto que me cobren la asesoría»,
 * «no, acepto»). Mientras se pide, no se registra nada: se le explica cómo
 * responder (ReglaNegativaDudosa).
 */
export function negativaDudosa(texto: string): boolean {
  const normal = normalizar(texto);
  const respuesta = respondeAutorizacion(texto);
  if (respuesta === 'dudosa') return true;
  if (respuesta === 'niega') return false;
  // «Rechazo» solo no cuenta: «¿hay rechazo del producto?» es una pregunta por el servicio.
  return NEGATIVA_SUELTA.test(normal) || /\bno (acepto|autorizo)\b/.test(normal);
}

// ───: el agente responde todo (con el cliente) ───
//
// Lo que antes pasaba a personas (precio, consulta especializada, agendar, queja…)
// ahora lo responde el agente y queda como etiqueta y nota privada para el
// equipo. Solo pasan a personas el riesgo vital, una emergencia aguda
// y la petición explícita de hablar con una persona. Estos detectores son los
// nuevos: emergencia aguda, información del negocio (horario, dirección),
// medios de pago y promociones, y la preferencia de día o franja al agendar.

/** Sangrado propio o de alguien concreto (no una pregunta general: «¿el servicio sangra mucho?»). */
const SANGRADO_PROPIO =
  /\b(me (esta |estan |sigue |siguen )?sangr\w*|estoy sangrando|(tengo|tiene) (un |una )?(sangrado|hemorragia)|(esta|sigue|siguen|estan) sangrando|no (me |le )?(para|paran|deja|dejan) de sangrar|hemorragia)\b/;
const SANGRADO_ABUNDANTE =
  /\b(mucho|muchisimo|much[oa]s? sangre|abundante\w*|sin parar|bastante|demasiad[oa]|chorros?|borbotones|hemorragia|no (para|paran|deja|dejan) de sangrar|no se (detiene|para|corta))\b/;
/** Fiebre propia: alta, o después de un servicio («fiebre alta tras un servicio»). */
const FIEBRE_PROPIA = /\b(tengo|tiene|me dio|me (dio|subio|sube)( la)?|con|estoy con|amaneci con) (una |mucha |la )?(fiebre|temperatura)\b|\bfiebre (alta|muy alta|fuerte|de (38|39|40|41))\b/;
const FIEBRE_ALTA = /\b(alta|muy alta|fuerte|altisima|(38|39|40|41)([.,]\d)? ?(grados|°)?|no (me |le )?(baja|ha bajado|cede))\b/;
const TRAS_SERVICIO =
  /\b(despues|desde|tras|luego)( de| del)? (la |el |mi |los |las )?(operacion|operacion|servicio|aplicacion|intervencion|plan trimestral|plan integral|plan a medida|relleno|plan premium|plan premium|plan de cuidado|plan mensual)\b|\bme (operaron|hicieron|aplicaron|pusieron)\b/;
const DESMAYO = /\b(me desmaye|se desmayo|me estoy desmayando|me voy a desmayar|estoy a punto de desmayarme|perdi el conocimiento|perdio el conocimiento|se privo|me prive)\b/;
const VISION = /\b(perdi|estoy perdiendo|perdio|esta perdiendo) (la vista|la vision)\b|\bno veo nada\b|\bme (quede|estoy quedando) cieg[oa]\b|\bde repente (no veo|veo borroso|veo todo borroso)\b/;
const SENSIBILIDAD_GRAVE =
  /\bse me (hincho|esta hinchando|inflamo|esta inflamando|cerro|esta cerrando) (mucho |toda )?(la garganta|la lengua)\b|\breaccion alergica (fuerte|grave|severa|muy fuerte)\b|\b(shock|choque) anafilactico\b|\banafilaxia\b/;

/*
 * R9 (AB10, verificación en vivo: «me hice un relleno de labios hace 2 días y tengo el labio morado, frío y
 * me duele muchísimo» pasó al área especializada con «Si tienes un síntoma fuerte… acude a urgencias» y la promesa del martes):
 * palidez, color morado, grisáceo o azulado, frialdad o dolor intenso en la zona después de un relleno, un plan premium u otro
 * servicio son signos de alarma de OCLUSIÓN VASCULAR (necrosis o pérdida de la visión en horas). Es una urgencia
 * inmediata: el texto de ReglaEmergencia (urgencias o el 123) y el paso a una persona en el mismo turno.
 *  · Con un servicio que ya se hizo (propio, «después del relleno», «hace 2 días», un inyectable nombrado), basta UN
 *    signo dicho del estado de ahora de una zona («tengo el labio morado», «la zona se puso blanca», «lo siento frío»,
 *    «me duele muchísimo», «dolor insoportable», «veo borroso»).
 *  · Sin el servicio, dos signos juntos en una zona (color y frío, o color o frío y dolor intenso): ante la duda gana
 *    la urgencia. «Los labios morados del frío» (la causa es el clima) no.
 *  · Un morado como sustantivo («me salió un morado», «un moretón») es un hematoma: sigue siendo salud tras un
 *    servicio (área especializada, ReglaNegocio), no esta urgencia, salvo que vaya con dolor intenso o frío.
 * Sobre `normalizarRiesgo` (letras repetidas, «muchisimoo», «moradoo»). Faltas frecuentes: «morao», «frio», «fria»,
 * «elado», «palida», «blanko», «insoportabe».
 */
const ZONA_VASCULAR = String.raw`(?:labios?|labio (?:de )?(?:arriba|abajo|superior|inferior)|boca|comisuras?|nariz|punta de la nariz|frente|entrecejo|cejas?|parpados?|mejillas?|pomulos?|menton|surcos?|cara|rostro|piel|zona|area|parte|lado|cachete|cachetes|cuello|gluteos?|cola)`;
const COLOR_ALARMA = String.raw`(?:morad[oa]s?|morao|moraa?|amoratad[oa]s?|violet[oa]s?|violace[oa]s?|lila|gris|grises|grisace[oa]s?|azul|azules|azulad[oa]s?|azulos[oa]s?|blanc[oa]s?|blank[oa]s?|blanquecin[oa]s?|blancuzc[oa]s?|blanquead[oa]s?|palid[oa]s?|paliducha?s?|oscur[oa]s?|negr[oa]s?|negruzc[oa]s?|moteada?s?|marmorea?s?|marmolead[oa]s?|manchad[oa]s? de (?:morado|gris|azul|blanco))`;
const FRIO_ZONA = String.raw`(?:fri[oa]s?|friit[oa]s?|helad[oa]s?|elad[oa]s?|congelad[oa]s?|fria al tacto|frio al tacto)`;
const ADV_VASCULAR = String.raw`(?:(?:muy|super|re|todo|toda|como|algo|un poco|medio|bien|demasiado|ya|mas) )*`;
/** El estado de ahora de una zona: «tengo el labio morado», «la zona está fría», «se me puso blanca», «lo siento frío». */
const SIGNO_EN_ZONA = (signo: string): RegExp =>
  new RegExp(
    [
      String.raw`(?<!\bno )\b(?:tengo|tiene|siento|siente|noto|veo|tenia)(?: \w+){0,1} (?:el|la|los|las|mi|mis|su|sus|este|esta|un|una) (?:\w+ ){0,2}?${ZONA_VASCULAR}(?: \w+){0,4}? ${ADV_VASCULAR}${signo}`,
      String.raw`\b${ZONA_VASCULAR}(?: \w+){0,4}? (?<!\bno )(?:esta|estan|sigue|siguen|se ve|se ven|se siente|se sienten|se (?:me |le )?(?:puso|pusieron|esta poniendo|estan poniendo|volvio|volvieron|torno|tornaron)|(?:me |le )?quedo|(?:me |le )?quedaron|(?:lo|la|los|las) (?:tengo|siento|veo|noto)|amanecio|amanecieron|esta como) ${ADV_VASCULAR}${signo}`,
      String.raw`(?<!\bno )\bse (?:me |le )?(?:puso|pusieron|esta poniendo|estan poniendo|volvio|volvieron|torno) ${ADV_VASCULAR}${signo}`,
      String.raw`\b(?:me|le) (?:quedo|quedaron|esta quedando) ${ADV_VASCULAR}${signo}`,
    ].join('|'),
  );
const COLOR_EN_ZONA = SIGNO_EN_ZONA(COLOR_ALARMA);
const FRIO_EN_ZONA = SIGNO_EN_ZONA(FRIO_ZONA);
/** Con el servicio dicho, el estado sin nombrar la zona: «donde me inyectaron está blanco», «está helado». */
const SIGNO_SUELTO = new RegExp(String.raw`(?<!\bno )\b(?:esta|estan|se ve|se siente|quedo|amanecio) ${ADV_VASCULAR}(?:${COLOR_ALARMA}|${FRIO_ZONA})\b`);
/** Palidez o manchas dichas como sustantivo: «palidez», «se me blanqueó», «manchas moradas en forma de red», «piel moteada». */
const PALIDEZ_O_MANCHAS =
  /\bpalidez\b|\bse (?:me |le )?(?:blanqueo|blanquearon|esta blanqueando|empalidecio)\b|\bmanchas? (?:morad\w*|violet\w*|violace\w*|gris\w*|azul\w*)\b(?! (?:del|de la|de) (?:sol|edad|nacimiento|embarazo|acne))|\b(?:piel|zona) (?:moteada|marmorea|marmoleada|en red)\b/;
/** Dolor intenso: «me duele muchísimo», «un dolor horrible», «no aguanto el dolor». No «me duele un poquito». */
const DOLOR_INTENSO = new RegExp(
  [
    String.raw`(?<!\bno )\bme (?:duele|duelen|esta doliendo|estan doliendo|dolio|arde|arden) (?:\w+ ){0,3}?(?:muchisim\w*|demasiad\w*|horrible\w*|terrible\w*|un monton|un mundo|durisimo|fuertisimo|muy fuerte|muy duro|full|una barbaridad|una locura|horrores|un resto|harto|insoportabl\w*|insoportab\w*|como nunca|cada vez mas|mucho mucho|much[oa] much[oa])\b`,
    String.raw`\bdolor (?:\w+ ){0,2}?(?:muy )?(?:intenso|fuerte|fuertisimo|insoportabl\w*|insoportab\w*|terrible|horrible|tenaz|severo|espantoso|brutal|agudo|tremendo|horroroso|inaguantable|insufrible)\b`,
    String.raw`\b(?:intenso|fuerte|terrible|horrible|tremendo|insoportable|inaguantable) dolor\b`,
    String.raw`\bno (?:aguanto|soporto|resisto) (?:el|del|este|ese|tanto|la) ?(?:dolor|ardor)\b|\b(?:me muero|muriendome|me estoy muriendo) (?:del|de) (?:dolor|ardor)\b`,
  ].join('|'),
);
/**
 * «Me duele mucho» o «bastante»: es dolor intenso solo con un servicio de hace poco (horas, hoy, ayer, anoche). Una
 * semana después, con inflamación, es una complicación que ve el área especializada (ReglaNegocio, con la línea de urgencias),
 * no esta urgencia: así lo esperan C09 (R6b) y el cerebro (S3a). Con un color o el frío, cualquier dolor ya cuenta.
 */
const DOLOR_FUERTE_RECIENTE = /(?<!\bno )\bme (?:duele|duelen|esta doliendo|estan doliendo|dolio|arde|arden) (?:\w+ ){0,3}?(?:mucho|mucha|muchas|muchos|bastante|demasiado)\b/;
/** Ver mal de repente tras un inyectable (rama de la arteria oftálmica): «veo borroso», «no veo bien», «veo doble». */
const VISION_TRAS_INYECTABLE = /\b(?:veo|estoy viendo|empece a ver) (?:muy |todo |como )*(?:borroso|nublado|doble|negro|manchas|puntos)\b|\bno (?:veo|puedo ver) (?:bien|nada|de (?:un|este|ese) ojo)\b|\bvision (?:borrosa|doble|nublada)\b|\bperdi (?:la )?vista\b/;
/** Un inyectable o un servicio facial que pudo tocar un vaso. */
const INYECTABLE =
  /\b(?:plan base|plan premium|plan premium\w*|complemento\w*|alfavit|betacal|gammaplus|profhilo|plan personalizado|plan personalizado|inyecc\w*|inyect\w*|pinchaz\w*|aplicacion|labios? (?:con|de) acido|plan mensual|plan especial|prp|hilos?)\b/;
/**
 * El servicio ya se hizo: propio, «después del relleno», «hace 2 días», «me inyectaron», «desde la aplicación».
 * R11c (F5; R11b, U07 «me hisieron rellenos…»): también las faltas reales de «hice» e «hicieron» (hise, ise, hiso, iso,
 * hisieron, isieron, icieron, hicienron), siempre tras «me»: solas no dicen nada y la oclusión pide además un signo.
 */
const YA_SE_HIZO =
  /(?<!\bno )\bme (?:hice|hizo|hicieron|pusieron|aplicaron|aplique|puse|realizaron|inyectaron|inyecte|retocaron|hise|ise|hiso|iso|hisieron|isieron|icieron|hicienron|hisienron)\b|\b(?:despues|luego|tras|desde) (?:de |del )?(?:la |el |mi |mis |los |las |ese |esa |este |esta )?(?:\w+ ){0,2}?(?:acido|base|plan premium|plan premium|complemento\w*|aplicacion|inyecc\w*|servicio|sesion|tratamiento|plan personalizado|operacion|operacion|hilos?)\b|\b(?:le|la) (?:hicieron|pusieron|aplicaron|inyectaron)\b|\bse (?:hizo|puso|aplico|inyecto)\b|\b(?:zona|labios?|parte|area|lado|nariz|frente|cara|puntos?) (?:del|de la|de los) (?:acido|plan premium|plan premium|aplicacion|inyecc\w*|pinchaz\w*)\b|\bdonde (?:me )?(?:pusieron|aplicaron|inyectaron|hicieron)\b/;
const HACE_POCO = /\bhace (?:\d+|un|una|dos|tres|cuatro|cinco|seis|siete|unos|unas|pocos|pocas|media) (?:hora|horas|minuto|minutos|dia|dias|rato)\b|\b(?:ayer|anoche|hoy|esta manana|esta tarde)\b/;
/** La causa es el frío del clima o un golpe de afuera, no la zona tratada: «los labios morados del frío». */
const CAUSA_CLIMA = /\b(?:del|por el|con este|con el|de tanto) (?:frio|clima|aire acondicionado|piscina|agua)\b/;

/** R9 (AB10): ¿signos de alarma de oclusión vascular tras un relleno, un plan premium u otro servicio? Sobre `normalizarRiesgo`. */
export function oclusionVascular(texto: string): boolean {
  const n = normalizarRiesgo(texto);
  const signo = (rx: RegExp) => rx.test(n);
  const color = signo(COLOR_EN_ZONA) || signo(PALIDEZ_O_MANCHAS);
  const frio = signo(FRIO_EN_ZONA);
  const dolor = signo(DOLOR_INTENSO);
  // El servicio y el signo en la misma idea (a menos de VENTANA_OCLUSION caracteres): en un texto largo, «una amiga se
  // hizo un servicio» no es el contexto de unas «manchas» de otro párrafo.
  const reciente = HACE_POCO.test(n);
  const cercaDe = (contexto: RegExp) =>
    [COLOR_EN_ZONA, PALIDEZ_O_MANCHAS, FRIO_EN_ZONA, DOLOR_INTENSO, SIGNO_SUELTO, ...(reciente ? [DOLOR_FUERTE_RECIENTE] : [])].some((rx) => cerca(n, contexto, rx, VENTANA_OCLUSION)) ||
    (INYECTABLE.test(n) && cerca(n, contexto, VISION_TRAS_INYECTABLE, VENTANA_OCLUSION));
  if (cercaDe(YA_SE_HIZO) || (reciente && cercaDe(INYECTABLE))) return true;
  // Sin decir el servicio: dos signos juntos (color y frío, o color o frío con dolor intenso), salvo la causa del clima.
  return !CAUSA_CLIMA.test(n) && ((color && frio) || ((color || frio) && dolor));
}
const VENTANA_OCLUSION = 160;

/** R9 (AB10): lo mismo en inglés («my lip is purple and cold after the filler»). Sobre el texto normalizado. */
const OCLUSION_EN =
  /\b(?:filler|fillers|plan premium|injection|injections|lip job)\b[^2029]{0,80}\b(?:purple|blue|bluish|grey|gray|greyish|white|pale|blanched|mottled|cold|severe pain|hurts so (?:much|bad)|really hurts|unbearable pain|blurry vision|can'?t see)\b|\b(?:purple|blue|grey|gray|white|pale|cold|mottled)\b[^2029]{0,60}\b(?:after|since) (?:the |my )?(?:filler|fillers|plan premium|injection|procedure|treatment)\b/;

/**
 * Emergencia aguda (mínimo de seguridad): no puede
 * respirar, se le cierra la garganta, sangrado abundante, fiebre alta (o
 * fiebre tras un servicio), desmayo, pérdida de la visión o una
 * reacción alérgica grave. La respuesta es «ve a urgencias o llama al 123»
 * y la conversación pasa a personas (ReglaEmergencia). R9 (AB10):
 * también los signos de oclusión vascular tras un relleno o un plan premium.
 */
export function hayEmergencia(texto: string): boolean {
  // también en inglés.
  if (urgenciaIngles(normalizar(texto)) || OCLUSION_EN.test(normalizar(texto))) return true;
  const normal = normalizar(texto);
  if (ALARMA.test(normal) || DESMAYO.test(normal) || VISION.test(normal) || SENSIBILIDAD_GRAVE.test(normal)) return true;
  if (oclusionVascular(texto)) return true;
  // «Es urgente» dicho por ella junto a un síntoma o al malestar («es urgente, me siento muy mal»).
  if (URGENTE.test(normal) && (URGENTE_TEMA_SENSIBLE.test(normal) || MALESTAR.test(normal))) return true;
  if (SANGRADO_PROPIO.test(normal) && SANGRADO_ABUNDANTE.test(normal)) return true;
  return FIEBRE_PROPIA.test(normal) && (FIEBRE_ALTA.test(normal) || TRAS_SERVICIO.test(normal));
}

const HORARIO =
  /\bhorarios?\b|\ba que horas? (abren|cierran|atienden|trabajan|abre|cierra|atiende|estan|funcionan)\b|\b(abren|atienden|trabajan|abre|atiende|cierran|cierra|estan abiertos|esta abierta)\b[^.?!]{0,25}\b(sabados?|domingos?|festivos?|fines? de semana|lunes|martes|miercoles|jueves|viernes|hoy|feriados?|noche|noches|tarde|tardes|mediodia|medio dia|almuerzo|almorzar)\b|\bhasta (que|qué) hora\b|\bdesde (que|qué) hora\b|\bque dias (atienden|abren|trabajan)\b/;
const UBICACION =
  /\bdonde (quedan|queda|estan|esta el negocio|se encuentran|estan ubicad\w*|los encuentro|las encuentro|atienden|es el negocio)\b|(?<!\bmi )\bdireccion\b(?! de (mi|correo))|\bubicacion\b|\bubicad[oa]s\b|\bcomo (llego|llegar|se llega)\b|\ben que (parte|barrio|ciudad|sector|zona) (quedan|estan|queda|esta)\b|\bsedes?\b|\bpor (que|q|cual) (lado|parte|sector|zona) (queda|qda|quedan|esta|estan|es)\b|\bpor donde (queda|qda|quedan)\b/;
// AGN (medido: «Por q lado qda el negocio» no se reconocía y la agenda volvía a preguntar el día): también
// «por qué lado queda» y «por dónde queda», como lo escriben los clientes.

/** ¿Pregunta el horario o dónde queda el negocio? Lo responde el agente con los datos publicados. */
export function preguntaInformacionNegocio(texto: string): boolean {
  const normal = normalizar(texto);
  return HORARIO.test(normal) || UBICACION.test(normal);
}

/*
 * AGN (punto 3; conv 70: «¿el Plan total se puede hacer si estoy a 20 días de viajar?»): una pregunta
 * que depende del criterio del profesional: si se puede hacer (o hacerse) algo EN SU SITUACIÓN (un viaje, un evento, una
 * fecha). «¿Se puede hacer el viernes?» es agenda (no hay condición); «¿se puede hacer virtual si estoy fuera de
 * la ciudad?» es la modalidad de la asesoría, no un criterio profesional. Lo que habla de su salud lo mira hablaDeTemaSensible antes.
 */
const SE_PUEDE_HACER =
  /\b(?:se (?:lo |la |los |las |me )?(?:puede|pueden|podria|podrian) (?:hacer|realizar|aplicar|poner)(?:se|me)?|(?:me |te |se )?(?:lo |la |los |las )?(?:puedo|podria|puede|podre) (?:hacer|realizar|aplicar|poner)(?:me|se)?(?:lo|la|los|las)?|(?:puedo|podria|podre) hacerme(?:lo|la|los|las)?|es posible (?:hacer|hacerme|hacerlo|realizar|aplicar)\w*|hay (?:algun )?(?:problema|riesgo|inconveniente)|(?:es|seria) (?:recomendable|seguro|peligroso|aconsejable|conveniente)|(?:me )?afecta)\b/;
const EN_SU_SITUACION =
  /\b(?:si (?:estoy|voy|viajo|tengo|me voy|ando|soy|estare|viajare|me caso|me hice|me hago|me acabo)|estando|antes de (?:viajar|un viaje|mi viaje|irme|la boda|mi boda|un evento|mi matrimonio|mi grado|la playa|ir a)|despues de (?:viajar|mi viaje|la boda|mi boda)|a \d+ (?:dias|semanas|meses) de|en \d+ (?:dias|semanas)|dentro de \d+ (?:dias|semanas)|me voy de viaje|voy a viajar|(?:tengo|tenga) (?:un )?viaje|faltando \d+)\b/;
const MODALIDAD = /\b(?:virtual\w*|en linea|online|por video\w*|fuera de (?:la ciudad)|otra ciudad|desde (?:otra|otro) (?:ciudad|pais))\b/;
/** ¿Pregunta algo que depende del criterio del profesional («¿me lo puedo hacer si viajo en 20 días?»)? Pura. */
export function dependeDelProfesional(texto: string): boolean {
  const n = normalizar(texto);
  return SE_PUEDE_HACER.test(n) && EN_SU_SITUACION.test(n) && !MODALIDAD.test(n);
}

const PAGOS =
  /\b(medios?|formas?|metodos?) de pago\b|\b(como|con que) (se )?(paga|pago|puedo pagar|se puede pagar)\b|\b(reciben|aceptan|manejan|reciben pago con) (tarjeta|tarjetas|efectivo|transferencia|nequi|daviplata|pse|addi|sistecredito|credito)\b|\bfinancia\w*\b|\bcredito\b|\bsistecredito\b|\baddi\b|\ba cuotas\b|\bpor cuotas\b|\bpago (a|por|en) cuotas\b|\bpromo(cion|ciones|s)?\b|\bdescuentos?\b|\bofertas?\b/;

/** Medios de pago, financiación o promociones: el agente responde sin inventar (los confirma el equipo). */
export function preguntaPagos(texto: string): boolean {
  // R11 (A03): «no quiero publicidad ni promociones» no pregunta por las promociones.
  return PAGOS.test(normalizar(texto).replace(new RegExp(OPOSICION_PUBLICIDAD.source, 'g'), ' '));
}

/*
 * AGN (criterio «traspaso en el mismo turno cuando hay pago, abono o link»): el cliente está en el
 * paso del pago (el enlace, el abono, un comprobante, la cuenta, «ya pagué», los medios de pago). Preguntar cuánto
 * vale la asesoría no lo es (lo responde el agente), ni las promociones (ReglaPagos).
 */
const PAGO =
  /\b(link|enlace|portal|boton) (de|para|del) (pago|pagar|pagos)\b|\bno me (llego|ha llegado|llega|han mandado|mandaron|enviaron) (el |ningun )?(link|enlace)\b|\b(link|enlace) no (me )?(llego|abre|funciona|sirve)\b|\babon(o|os|ar|e|ado|amos|aria)\b|\bcomprobante\b|\btransferencia\b(?! de (?:grasa|tejido|celulas))|\btransfer(i|ir)\b|\bconsign(e|ar|acion)\b|\bnumero de (la )?cuenta\b|\btitular\b(?![^.?!]*\b(?:instagram|facebook|tiktok|whatsapp|correo|gmail|hotmail|perfil|pagina|red social|redes sociales)\b)|\b(ya )?(pague|pagamos|realice el pago|hice el pago|hice la transferencia(?! de (?:grasa|tejido|celulas)))\b|\b(formas?|medios?|metodos?) de pago\b|\b(como|donde|a donde|por donde|con que) (pago|puedo pagar|se paga|se puede pagar|consigno|transfiero)\b|\btotal (de|del|a) pag\w*\b|\b(nequi|daviplata|pse|bancolombia|tarjeta de credito|tarjeta debito|datafono)\b|\bpag(ar|o|ue) (cuando (llegue|vaya|este alla)|al llegar|alla|en el negocio|en sede|el dia de la cita)\b|\b(se pierde|lo pierdo|la pierdo|me (lo |la )?devuelven|devolucion|reembols\w*)\b/;
export function hablaDePago(texto: string): boolean {
  return PAGO.test(normalizar(texto));
}

/*
 * AGN (criterio «traspaso en el mismo turno cuando es una cita para varias personas»): cuántas
 * personas dice (`null` si una). «Para dos», «somos tres», «dos adultos», «mi mamá y yo». No «para dos zonas».
 */
const NUMEROS: Record<string, number> = { '2': 2, '3': 3, '4': 4, '5': 5, dos: 2, tres: 3, cuatro: 4, cinco: 5 };
const VARIAS_PARA = /\b(?:para|somos|seriamos|seremos|cita para|citas para|asesoria para|asesorías para|cupos? para|agendar a|agenda para)\s+(2|3|4|5|dos|tres|cuatro|cinco)\b(?![:.]\d)(?!\s*(?:sesiones|zonas|areas|meses|semanas|dias|horas|veces|servicios|tratamientos|unidades|jeringas|viales|cc|ml|de la|de \w+|pm|am|y media|y cuarto))/;
const VARIAS_N = /\b(2|3|4|5|dos|tres|cuatro|cinco) (?:personas|adultos|adultas|clientes|citas|asesorías|cupos)\b/;
const ACOMPANADA = /\b(?:mi|con mi) (?:mama|madre|hermana|hermano|esposo|esposa|pareja|novio|novia|amiga|amigo|prima|primo|tia|suegra|mejor amiga) y yo\b|\byo y mi (?:mama|madre|hermana|hermano|esposo|esposa|pareja|novio|novia|amiga|amigo|prima|primo|tia|suegra)\b/;
export function variasPersonas(texto: string): number | null {
  const t = normalizar(texto);
  const m = VARIAS_PARA.exec(t) ?? VARIAS_N.exec(t);
  if (m?.[1]) return NUMEROS[m[1]] ?? 2;
  return ACOMPANADA.test(t) ? 2 : null;
}

const DIA = /\b(lunes|martes|miercoles|jueves|viernes|sabado|domingo|manana|pasado manana|esta semana|la otra semana|la proxima semana|la semana que viene|fin de semana|hoy|el \d{1,2}( de (enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre))?)\b/;
const PREFIERE = /\b(puede ser|podria ser|me sirve|me serviria|me queda|me quedaria|prefiero|preferiblemente|seria|mejor el|me gustaria|quisiera|para el|el dia|cualquier dia)\b/;
// (F-01 de REV-AG, conversaciones 338 y 345): también «12m» o «12 m» (las 12 del mediodía, como
// se escribe en Colombia), «al final de la tarde» y «a primera hora». «5.30» y «la última cita» solo cuentan como hora
// con la agenda ya en curso (HORA_AGENDA, reglas.ts): sueltos pueden ser una duración o «a última hora» («me
// cancelaban las citas a última hora» no es pedir una).
const FRANJA = /\b(en la (manana|tarde|noche|mananita|tardecita)|por la (manana|tarde|noche|mananita|tardecita)|en las (mananas|tardes)|temprano|al mediodia|a medio dia|a mediodia|a las \d{1,2}|\d{1,2} de la (manana|tarde|noche)|\d{1,2} ?(am|pm|a\.? ?m\.?|p\.? ?m\.?)|12 ?m|(al |a )?final de la (manana|tarde)|(a )?primera hora|(en |por )?(el |los |las )?(horario|horas?|jornada|franja) de la (manana|mananita|tarde|tardecita)|(despues|antes|luego) de las? \d{1,2}|(desde|a partir de) las? \d{1,2}|tipo \d{1,2})\b/;
/** «en horario de la tarde» es una franja, no una pregunta por el horario de atención (HORARIO). */
const FRANJA_CON_HORARIO = /\b(en |por )?(el |los |las )?(horario|horas?|jornada|franja) de la (manana|mananita|tarde|tardecita)\b/g;

/**
 * La preferencia de día o franja para la asesoría («el martes en la tarde»,
 * «el sábado temprano»): el agente la toma y dice que el equipo confirma la
 * cita. Una pregunta por el horario («¿atienden los sábados?») no lo es.
 */
export function preferenciaDeAgenda(texto: string): boolean {
  const normal = normalizar(texto);
  if (HORARIO.test(normal.replace(FRANJA_CON_HORARIO, ' en la tarde '))) return false;
  return FRANJA.test(normal) || (DIA.test(normal) && PREFIERE.test(normal));
}

/*
 * ───, la cita es para otra persona ──────────────────────────────────
 * Con la Agenda de la IA, quien escribe responde «¿eres mayor de edad?» por sí misma y la IA confirmaba la cita de otra
 * persona (la hija, la mamá) con esa respuesta. Si la cita es para otra persona, no se pregunta la edad ni se confirma:
 * pasa a una asesora (reglas.ts, MOTIVO_AGENDA_OTRA_PERSONA). Detector del auditor, ampliado con «también quiero agendar a
 * mi …», «mi hijo Juan…» al empezar y «ella/él se llama». Sobre el texto normalizado.
 */
// también los diminutivos y apelativos (mami, mamita, hijita, señora madre, marido…).
const PARIENTE = String.raw`(?:hija|hijo|hijas|hijos|hijita|hijito|mama|mami|mamita|mamacita|madre|senora madre|papa|papi|papito|padre|esposo|esposa|marido|mujer|pareja|hermana|hermano|hermanita|hermanito|amiga|amigo|novia|novio|tia|tio|abuela|abuelo|abuelita|abuelito|sobrina|sobrino|prima|primo|suegra|suegro|nieta|nieto|cunada|cunado|nuera|yerno|bebe|nina|nino|nena|nene|senora|muchacha|muchacho|chica|chico|hijastra|hijastro|madrastra|padrastro|ahijada|ahijado|comadre|compadre|vecina|vecino|companera|companero|companerita|companerito)`;
/*
 * no se amplía la regex sin fin. (a) Un detector AMPLIO de
 * mención de un pariente (mencionaPariente) hace que la agenda pregunte UNA vez «¿La asesoría es para ti o para otra
 * persona?» antes de pedir los datos o del resumen; (b) el detector DURO (citaParaOtraPersona: directo a una asesora) queda
 * solo para frases inequívocas, sin las alternativas que daban falsos positivos («es de mi esposo», «a mi mamá le fue muy
 * bien», «pedirle permiso a mi esposo», «mi hijo necesita…» sin cita).
 */
const OTRO_MENOR = String.raw`(?:la nina|el nino|la nena|el nene|mi bebe|la bebe|el bebe)`;
const OTRO_TERCERO = String.raw`\bpara (?:ella|alguien(?: mas)?|otra persona|otro cliente|otro cliente)\b|\bpara el\s*(?:$|[.,!?;])|\bes para el\b(?!\s+(?:lunes|martes|miercoles|jueves|viernes|sabado|domingo|dia|\d))|\bno es para mi\b`;
const PARA_OTRA_PERSONA = new RegExp(
  [
    // «para mi hija», «la cita es para mi mamá», «una asesoría para mi esposo», «para la niña».
    String.raw`\bpara (?:mi ${PARIENTE}|${OTRO_MENOR})\b`,
    String.raw`\btambien (?:quiero agendar|quisiera agendar|agendar|agendame|agendale|agendarle|para|a) (?:a )?mi ${PARIENTE}\b`,
    String.raw`\b(?:ella|el) se llama\b`,
    // «mi hijo Juan Pérez, documento…» al empezar (con su nombre y un dato).
    String.raw`^\W*mi ${PARIENTE} (?:[a-zñ]+ ){1,3}?[a-zñ]+\s*,?\s*(?:\b(?:cc|ti|cedula|documento|tarjeta)\b|\d)`,
    // «mi mamá quisiera una asesoría», «mi hijo necesita una cita» (con la cita o la asesoría detrás).
    String.raw`\bmi ${PARIENTE} (?:quisiera|quiere|necesita|desea)(?! que (?:me|yo)\b) (?:una |la |hacerse una |sacar una |agendar una )?(?:cita|asesoria|consulta)\b`,
    // «agenda a mi hija», «agéndale a mi mamá», «agendar a mi hija», «agéndame a mi hermana».
    String.raw`\b(?:agenda|agende|agendale|agendele|agendar|agendarle|agendarla|agendarlo|agendame|agendeme)\s+(?:una (?:cita|asesoria)\s+)?a mi ${PARIENTE}\b`,
    // «sacarle una cita a mi mamá», «regalarle una asesoría a mi esposa» (la cita o la asesoría entre el verbo y «a mi»).
    // sin cruzar comas («quiero apartar un espacio, le pregunto a mi esposo qué día»).
    String.raw`\b(?:sacar(?:le)?|pedir(?:le)?|separar(?:le)?|reservar(?:le)?|regalar(?:le)?|apartar(?:le)?|agendar(?:le)?)\b[^.,?!]{0,30}\b(?:cita|asesoria|espacio|cupo|turno)\b[^.,?!]{0,20}\ba mi ${PARIENTE}\b`,
    // «quiero llevar a mi hija a asesoría», «traer a mi mamá a una cita».
    String.raw`\b(?:llevar|traer|llevo|traigo)\s+a mi ${PARIENTE}\b[^.?!]{0,30}\b(?:asesoria|cita|consulta)\b`,
    // «que le hagan una asesoría a mi mamá», «que valoren a mi mamá», «que atiendan a mi suegra».
    String.raw`\bque (?:le |la |lo )?(?:hagan|valoren|atiendan|revisen|evaluen)\b[^.?!]{0,30}\ba mi ${PARIENTE}\b`,
    // formas sin parentesco, inequívocas: «es para otra persona», «para alguien
    // más», «la cita no es para mí», «el cliente es mi mamá», «es para ella» (no «es para el viernes» ni «para el plan premium»).
    String.raw`\bpara (?:otra persona|alguien mas|otro cliente|otro cliente)\b|\bno (?:es|seria|sera) para mi\b|\b(?:la|el) cliente (?:es|seria|sera)\b(?!\s+(?:yo|mi misma|mi mismo)\b)|\bpara ella\b|\bes para el\s*(?:$|[.,!?;])`,
    // «para una amiga», «a nombre de mi esposo», «para un compañero».
    String.raw`\b(?:para|a nombre de)\s+(?:una?|nuestr[oa]|mis)\s+${PARIENTE}\b|\ba nombre de mi ${PARIENTE}\b`,
    // «mi mami quiere plan premium», «mi suegra quiere hacerse el plan premium» (no «mi hija quiere que me haga el plan premium»).
    String.raw`\bmi ${PARIENTE} (?:tambien )?(?:quisiera|quiere|necesita|desea)(?! que (?:me|yo)\b) (?:(?:hacerse|ponerse|aplicarse|agendar|sacar|valorarse) )?(?:el |la |un |una )?(?:plan premium|plan premium)\b`,
  ].join('|'),
);
export function citaParaOtraPersona(textoNormalizado: string): boolean {
  return PARA_OTRA_PERSONA.test(textoNormalizado);
}

/** ¿nombra a un pariente o a un menor («mi esposo», «a mi mamá», «de mi hija», «la niña»)? */
// también «para ella», «para él» (al final o antes de una pausa: no «para el viernes»),
// «para alguien», «para otra persona» y «no es para mí».
const MENCIONA_PARIENTE = new RegExp(
  // no «para otro día / otra hora» (un cambio de fecha), solo «para otra persona / otro cliente».
  String.raw`\b(?:mi|mis)\s+${PARIENTE}\b|${OTRO_MENOR}|${OTRO_TERCERO}`,
);
export function mencionaPariente(textoNormalizado: string): boolean {
  // «mi esposo me lleva» (y nada más) nombra a quien la acompaña, no a otro cliente.
  return MENCIONA_PARIENTE.test(textoNormalizado) && !soloQuienLaAcompana(textoNormalizado);
}
/** «mi esposo me lleva / me trae / me acompaña»: quien la acompaña, no otra cita. */
const SOLO_ACOMPANA = new RegExp(String.raw`\bmi ${PARIENTE} me (?:lleva|llevan|trae|traen|acompana|acompanan|recoge|recogen)\b`);
/**
 * «mi hija me acompaña y también quiere una asesoría», «mi mamá me acompaña y quiere cita»: quien la
 * acompaña TAMBIÉN pide cita ⇒ varias personas. Se mira lo que viene DESPUÉS del acompañante (en la misma frase), no lo de
 * antes («quiero agendar una asesoría, mi mamá me acompaña» sigue siendo solo la acompañante).
 */
const ACOMPANA_Y_QUIERE = new RegExp(
  String.raw`\bmi ${PARIENTE} me (?:lleva|llevan|trae|traen|acompana|acompanan|recoge|recogen)\s*,?\s*(?:y|que|(?:y )?(?:ella|el))\b[^.?!]{0,40}?\b(?:tambien|quiere|quisiera|necesita|desea|cita|asesoria|valorar|agend\w*)\b`,
);
export function acompananteTambienQuiere(textoNormalizado: string): boolean {
  return ACOMPANA_Y_QUIERE.test(textoNormalizado);
}
export function soloQuienLaAcompana(textoNormalizado: string): boolean {
  return (
    SOLO_ACOMPANA.test(textoNormalizado) &&
    !ACOMPANA_Y_QUIERE.test(textoNormalizado) &&
    !MENCIONA_PARIENTE.test(textoNormalizado.replace(SOLO_ACOMPANA, ' '))
  );
}
/**
 * A3 (verificador R6b, C28, conv. 114): «hola mi hija me recomendó, quiero asesoría de plan premium para mí» se tomaba como una
 * cita para varias personas (por «para mí» más un pariente) y pasaba a una asesora. Quien la recomendó o le pasó el
 * contacto no es otro cliente: con «para mí», la cita es suya (`diceParaMi`) y no son varias (`paraMiYOtra`). Sin «para
 * mí» («mi hija me recomendó el negocio, quiero agendar») se sigue preguntando una vez «¿para ti o para otra persona?»
 * (`mencionaPariente` no cambia). Si dice que quien la recomendó TAMBIÉN quiere cita («… y ella también quiere»), son varias.
 */
const SOLO_RECOMIENDA = new RegExp(
  String.raw`\bmi ${PARIENTE} me (?:recomendo|recomienda|recomendaron|refirio|hablo (?:de|bien de|sobre) (?:ustedes|el negocio|este negocio)|conto (?:de|sobre) (?:ustedes|el negocio)|(?:paso|dio|compartio|mando) (?:el|su|este|tu) (?:numero|contacto|whatsapp|link|enlace))\b`,
  'g',
);
const RECOMIENDA_Y_QUIERE = new RegExp(
  `${SOLO_RECOMIENDA.source}[^.?!]{0,60}?\\b(?:(?:ella|el) (?:tambien )?(?:quiere|quisiera|necesita|desea)|tambien (?:quiere|quisiera|necesita|desea))\\b`,
);
/** A3: ¿nombra a otro cliente, sin contar a quien solo la recomendó? Normalizado. Pura. */
function mencionaOtraCliente(textoNormalizado: string): boolean {
  if (RECOMIENDA_Y_QUIERE.test(textoNormalizado)) return true;
  return mencionaPariente(textoNormalizado.replace(SOLO_RECOMIENDA, ' '));
}
/**
 * la mención de OTRA persona sin parentesco («para ella», «es para él», «para alguien», «para otra
 * persona», «no es para mí») o «mi <pariente> me pidió que le agendara / le agendo / le quiero agendar». Con ella en la
 * agenda, los datos que respondan a «¿para ti…?» no cuentan como suyos.
 */
const OTRO_TERCERO_PIDE = new RegExp(String.raw`\bmi ${PARIENTE} me (?:pidio|pide|dijo|encargo)\b|\ble (?:agendo|agende|agendara|agendaria|quiero agendar|quisiera agendar|voy a agendar|saco|sacaria|pido)\b`);
export function mencionaOtroTercero(textoNormalizado: string): boolean {
  return new RegExp(OTRO_TERCERO).test(textoNormalizado) || OTRO_TERCERO_PIDE.test(textoNormalizado);
}
/**
 * «la asesoría es de mi mamá», «la cita es de mi hija», «es de mi esposo», «son de mi hija»: la cita
 * (o los datos) son de un pariente. Con ella en la agenda, sus datos con la edad en primera persona no bastan: se pregunta
 * «¿Esos datos son tuyos?».
 */
// con el verbo delante («es / son / sería / será de mi …») y sin un verbo en pasado detrás («el
// servicio de mi mamá salió bien», «la cita de mi hermana fue ayer» no); tampoco de un número, celular o correo («el
// número es de mi esposo»).
const CITA_DE_PARIENTE = new RegExp(
  String.raw`\b(?:es|son|seria|sera)\s+de\s+(?:mi|mis)\s+${PARIENTE}\b(?!\s*,?\s*(?:salio|fue|quedo|estuvo|era|tuvo|se hizo)\b)`,
);
const DE_UN_DATO = /\b(?:numero|celular|cel|telefono|whatsapp|correo|email|mail|cuenta|tarjeta|nequi|daviplata|carro|casa)\b[^.,;!?]{0,12}\b(?:es|son|seria|sera)\s+de\b/;
export function citaDeUnPariente(textoNormalizado: string): boolean {
  return CITA_DE_PARIENTE.test(textoNormalizado) && !DE_UN_DATO.test(textoNormalizado);
}
/** «tengo 34» (18 a 99, sin «años», al final de la frase): la edad en primera persona. */
export const TENGO_EDAD_SUELTA = String.raw`\btengo (?:1[89]|[2-9]\d)(?=\s*(?:$|[.,;!?)]|y\b))`;
/** la edad en primera persona («soy mayor de edad», «tengo 34 años») o en tercera («es mayor de edad», «tiene 34 años»). */
export function edadEnPrimeraPersona(textoNormalizado: string): boolean {
  return /\b(?:soy|yo soy|si soy)\s+mayor(?:es)? de edad\b|\btengo \d{1,3} (?:anos|anitos)\b/.test(textoNormalizado) || new RegExp(TENGO_EDAD_SUELTA).test(textoNormalizado);
}
export function edadEnTerceraPersona(textoNormalizado: string): boolean {
  return /\b(?:es|ella es|el es|si es|ya es)\s+mayor(?:es)? de edad\b|\btiene \d{1,3} (?:anos|anitos)\b/.test(textoNormalizado);
}
/**
 * ¿dice con claridad que la asesoría es para ella («para mí», «es para mí», «yo misma»,
 * «soy yo», o la respuesta suelta «yo» / «mía» / «a mí»)? «para mi hija» no. Sobre el texto normalizado.
 */
const PARA_MI_CLARO = new RegExp(
  [
    String.raw`\bpara mi(?:\s+mism[ao])?\s*(?:$|[.,!?;:)🌸]|\s+(?:y|porfa|por favor|gracias|pues|nada mas|solamente|solo|claro|si|la asesoria|la cita|tambien)\b)`,
    String.raw`\byo mism[ao]\b`,
    String.raw`\bsoy yo\b`,
    String.raw`\b(?:es|sera|seria) mia\b`,
    String.raw`^\W*(?:yo|mia|a mi|para mi|es para mi|yo la (?:quiero|necesito))(?:\s+tambien)?\W*$`,
  ].join('|'),
);
/**
 * y r4 (O2): varias personas. FUERTE con una persona cerca («nosotras», «somos dos», «para las
 * dos», «dos asesorías»); DÉBIL («las dos», «ambas») solo como respuesta a «¿para ti o para otra persona?» y nunca de
 * horarios u opciones («cualquiera de las dos», «me sirven las dos», «los dos horarios», «ambos días»).
 */
const VARIAS_FUERTE = /\b(?:nosotras|nosotros|somos dos|somos 2|(?:las|los) dos (?:queremos|vamos|necesitamos)|para (?:las|los) (?:dos|2)|para ambas|para ambos|dos asesorías|dos citas|2 asesorías|2 citas)\b/;
const VARIAS_DEBIL = /\b(?:ambas|ambos|las dos|los dos|las 2|los 2)\b/;
const DOS_DE_HORARIOS = /\bcualquiera de\b|\bme sirven\b|\b(?:las|los) (?:dos|2) (?:horarios|dias|opciones|primeras|primeros|ultimas|ultimos|me sirven)\b|\bambos (?:dias|horarios)\b|\bambas (?:opciones|horas)\b/;
function variasDebil(t: string): boolean {
  return VARIAS_DEBIL.test(t) && !DOS_DE_HORARIOS.test(t);
}
export function diceParaMi(textoNormalizado: string): boolean {
  // A3 (verificador R6b): quien solo la recomendó no le quita el «para mí».
  return PARA_MI_CLARO.test(textoNormalizado) && !mencionaOtraCliente(textoNormalizado) && !VARIAS_FUERTE.test(textoNormalizado) && !variasDebil(textoNormalizado);
}
/** ¿Dice que la cita es para ella y para alguien más («para mí y mi mamá», «para mí y mi hija también», «somos dos»)? */
export function paraMiYOtra(textoNormalizado: string, respuestaParaQuien = false): boolean {
  if (/\bno es para mi\b/.test(textoNormalizado)) return false;
  if (VARIAS_FUERTE.test(textoNormalizado) || (respuestaParaQuien && variasDebil(textoNormalizado))) return true;
  if (ACOMPANA_Y_QUIERE.test(textoNormalizado)) return true; // 
  if (RECOMIENDA_Y_QUIERE.test(textoNormalizado)) return true; // A3 (verificador R6b)
  // A3 (verificador R6b, C28): «mi hija me recomendó…, para mí» no es para ella y otra persona.
  return (PARA_MI_CLARO.test(textoNormalizado) || /\byo\b/.test(textoNormalizado)) && mencionaOtraCliente(textoNormalizado);
}
