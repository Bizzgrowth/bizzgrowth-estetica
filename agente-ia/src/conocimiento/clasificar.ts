/**
 * Señales de un mensaje por código (integración del cerebro):
 * intención, tratamiento, perfil y botón del menú. Portado de
 * `trabajo/clasificador.py` del cerebro, que se escribió desde la taxonomía de
 * la fase 0 y leyendo ráfagas de ENTRENAMIENTO, no con los casos de la
 * evaluación (lo dice su cabecera). Las expresiones son las mismas; lo que
 * cambia es el lenguaje.
 *
 * Es fontanería: ordena la búsqueda y aplica las reglas de
 * perfil; nunca decide qué se le dice al cliente.
 */

/** Como `norm` del cerebro: marcadores «[NOMBRE]» → «xnombrex», minúsculas, sin tildes, solo [a-z0-9ñ$%. ]. */
export function normalizarClasificador(texto: string | null | undefined): string {
  return (texto ?? '')
    .replace(/\*\[NOMBRE\]:\*/g, ' ')
    .replace(/\[([A-Z]+)\]/g, (_m, g: string) => ` x${g.toLowerCase()}x `)
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9ñ$%. ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * (de PENDIENTES.md): cada expresión empieza en el comienzo de una palabra. Sin eso,
 * «mascarilla» era «carilla»,
 * «maletas» era «aletas» y similares. Las palabras de uso común («nasal», «sudor», «suero», «íntimo»,
 * «plan especial», «granos») solo cuentan en su contexto de servicio (tabla de abajo).
 */
const R = (p: string) => new RegExp(String.raw`\b(?:${p})`);

/** Tratamiento por expresión (el orden importa: lo específico antes que lo general). */
const TRATAMIENTOS: [string, RegExp][] = (
  [
    ['total-face', 'total ?face|plan total|full ?face|tal face|armonizacion facial|diseno facial'],
    ['plan-premium-maseteros', 'bruxismo|masetero|maceter|apretar (los )?dientes'],
    ['plan-premium-estandar', 'plan premium|botux|plan premium|tox\\b|botulin'],
    ['labios', 'labio|boca\\b|perfilad[oa] de labio'],
    ['surcos-nasogenianos', 'surco|nasogen|marioneta|bigote chino'],
    ['plan personalizado', 'plan personalizado|nariz|(perfilado|perfilamiento|punta|tabique|dorso) nasal'],
    ['pomulos', 'pomulo'],
    ['reborde-mandibular-acido-base', 'mandibul|reborde|marcacion'],
    ['acido-base', 'plan base'],
    ['alfavit', 'alfavit|r10|glute'],
    ['betacal', 'betacal'],
    ['gammaplus', 'gammaplus'],
    ['etapro', 'etapro'],
    ['enzimas-faciales', 'enzima|pb serum'],
    ['complementos', 'plan de seguimiento|colageno'],
        ['plan-trimestral-plan-mensual', 'plan trimestral'],
    ['plan integral', 'plan integral'],
        ['plan especial', 'plan especial'],
                        ['plan de cuidado', 'plan de cuidado|sudoracion|sudor (excesivo|en (las )?(axilas|manos|pies))|sudo (mucho|demasiado)|me sudan|transpiracion excesiva|transpiro (mucho|demasiado)'],
    ['plan-mensual-capilar', 'plan mensual capilar'],
        ['plan de cuidado-quimico', 'plan de cuidado'],
    ['plan-especial-rico-en-plan-base', 'plan especial(?! (del |de la )?(tv|tele|televisor))|prp'],
    ['plan-facial-con-plan-mensual-co2', 'co2|plan mensual fraccionado'],
    ['hollywood-peel', 'hollywood|carbon'],
    ['fixer', 'fixer|microaguj|microneedl'],
                ['limpieza-facial-profunda', 'limpieza (facial|profunda)|hidrolimpieza'],
    ['plan corporal', 'plan corporal|grasa localizada'],
    ['deltacel', 'deltacel'],
    ['epsilonex', 'epsilonex'],
    ['sueroterapia', 'sueroterapia|sueros? (vitaminad|vitaminic|de vitamina|terapia|intravenos|endovenos|revitaliz|antioxid|para (la )?(piel|energia|resaca|el cansancio))'],
            ['tratamientos-corporales', 'seguimiento corporal|corporal'],
    ['hidratacion-facial', 'hidratacion facial'],
    // EVAL-REV A3: «servicio» suelta («quiero en el estómago», «¿tienen el plan integral?») es el plan integral; no «servicio facial»
    // ni «de cuello» o «para el cuello» (plan avanzado), «sin operación», «no invasiva»,
    // «plan mensual», «enzimática» ni «reductora» (auditoría de A3, punto 5).
    ['plan integral', 'plan integral'],
    ['plan a medida', 'plan a medida'],
  ] as [string, string][]
).map(([id, p]) => [id, R(p)]);

/**
 * Q1 (auditoría): el texto normalizado sin las menciones de servicios (cada expresión de la tabla, todas sus
 * apariciones). Para saber si un primer mensaje solo nombra un servicio. Pura.
 */
export function sinTratamientos(texto: string): string {
  let n = normalizarClasificador(texto);
  for (const [, rx] of TRATAMIENTOS) n = n.replace(new RegExp(rx.source, 'g'), ' ');
  return n.replace(/\s+/g, ' ').trim();
}

/** Los tratamientos que nombra el texto, en el orden de la tabla. */
export function tratamientosEn(texto: string): string[] {
  const n = normalizarClasificador(texto);
  const salida = TRATAMIENTOS.filter(([, rx]) => rx.test(n)).map(([id]) => id);
  // «Líneas de expresión» sin otro servicio → Plan total (así lo responden las asesoras).
  if (!salida.length && /lineas de expresion/.test(n)) salida.push('total-face');
  // (F-17 de REV-AG, conversación 346): «líneas de expresión» suman
  // Plan total también si nombra otro servicio («líneas de expresión y» era solo plan avanzado). Al final: el
  // primero (el que usa el motor) no cambia, y el orden del texto lo da tratamientosEnOrden. No en lo íntimo ni en lo
  // corporal (Plan total es facial).
  else if (salida.length && !salida.includes('total-face') && FACIAL_SIN_TRATAMIENTO.test(n) && !NO_FACIAL.test(n) && !salida.some((t) => NO_FACIALES.has(t))) salida.push('total-face');
  return [...new Set(salida)];
}
const FACIAL_SIN_TRATAMIENTO = /lineas de expresion/;
const NO_FACIAL = /corporal|cuerpo/;
const NO_FACIALES: ReadonlySet<string> = new Set(['tratamientos-corporales', 'plan integral', 'plan corporal']);

/** (CIERRE): los ids que puede devolver `tratamientosEn`, en el orden de la tabla. */
export const IDS_TRATAMIENTOS: readonly string[] = TRATAMIENTOS.map(([id]) => id);

/**
 * (CIERRE): los mismos tratamientos que `tratamientosEn`, pero en el orden en que
 * el texto los nombra (el primero que aparece, primero; a igual posición, el de la tabla). Solo lo usa el
 * área de interés con `AGENTE_EQUIPO_POR_AREA` encendido: la principal es la del servicio que la
 * cliente nombró primero. `tratamientosEn` no cambia (el motor usa su primer elemento).
 */
export function tratamientosEnOrden(texto: string): string[] {
  const n = normalizarClasificador(texto);
  const posicion = (id: string): number => {
    const rx = TRATAMIENTOS.find(([t]) => t === id)?.[1];
    const p = rx ? n.search(rx) : -1;
    if (p >= 0) return p;
    // `total-face` por «líneas de expresión» sin otro servicio (la regla de arriba).
    const r = n.search(/lineas de expresion/);
    return r >= 0 ? r : Number.MAX_SAFE_INTEGER;
  };
  return tratamientosEn(texto)
    .map((id, i) => ({ id, i, p: posicion(id) }))
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .map((x) => x.id);
}

const INTENCIONES: [string, RegExp][] = (
  [
    ['urgencia_riesgo', '\\b(urgencia|emergencia|me quiero morir|suicid|no puedo respirar|reaccion alergica|me estoy desangrando)\\b'],
    ['empleo_proveedor', 'visitador|propietario del negocio|dueno|hoja de vida|vacante|\\bempleo\\b|trabajar con ustedes|portafolio|somos una empresa|ofrecemos|proveedor|distribuidor|alianza|mi empresa|le ofrezco|agencia de|marketing digital|pauta en facebook|contestar al instante|precio especial para su negocio'],
    ['reembolso', 'reembolso|devolucion|devuelvan|retracto|me devuelven'],
    ['cancelar', 'cancelar (la |mi )?cita|cancelo (la |mi )?cita|anular la cita|no voy a poder asistir|ya no (voy|ire) a (ir|asistir)'],
    ['reprogramar', 'reprogram|reagend|cambiar (la |mi )?(cita|hora|fecha)|mover (la |mi )?cita|no (alcanzo|alcance|puedo|pude) (a )?(ir|llegar|asistir)|aplazar|correr la cita|otro dia para la cita'],
    ['queja', '\\bqueja|reclamo|pesim|mala atencion|nadie (me )?(responde|contesta|atiende)|no me (han )?(respondido|contestado)|estafa|inconform|decepcion|muy mal servicio|no me responden'],
    ['llegada_indicaciones', 'voy en camino|llego tarde|voy tarde|estoy llegando|ya llegue|me retrase|varad|perdid[ao] para llegar|estoy afuera|ya estoy (aqui|aca|en la)|voy llegando'],
    ['post_servicio', 'me (hice|realice|aplique|aplicaron|pusieron|hicieron) .{0,40}(ayer|hace|el (lunes|martes|miercoles|jueves|viernes|sabado)|la semana)|despues del servicio|me (salio|quedo|duele|arde|pica)|hinchad|morad|inflamad|moreton'],
    ['control', '\\bcontrol\\b|retoque|cita de revision|cuando debo volver|seguimiento'],
    ['pendientes_cotizacion', 'que me falta|cuanto (le )?debo|cotizacion que me|saldo pendiente|lo que me falta'],
    ['condicion_sensible', 'embaraz|lactan|amamant|diabet|hipertens|cancer|tiroid|anticoag|medicament|alergi|lupus|epilep|enfermedad|quimioterap|marcapaso|isotretino|roacutan|tengo (piel )?(muy )?sensible|piel (muy )?delicada'],
    ['envia_comprobante', 'abone|ya te consigno|ya hago el pago|llego el pago|comprobante|soporte (de|del) pago|ya (pague|consigne|transferi|hice el pago|realice el pago|hice la transferencia)|pago realizado|te envio el (pago|abono)|el abono'],
    ['como_pagar', 'link de pago|enlace de pago|como (pago|cancelo|consigno|hago el pago)|donde (pago|consigno)|pago (alla|en el negocio|al llegar|el dia)|numero de referencia|referencia|no me llego (el )?link|titular'],
    ['formas_pago', 'metodos? de pago|mercado pago|manejan los pagos|tarjeta|credito|debito|efectivo|transferencia|financ|cuotas|\\baddi\\b|sistecredito|\\bpse\\b|medios de pago|formas de pago|plan de pagos'],
    ['promocion_descuento', 'promo|descuento|50 ?%|50 por ciento|mitad de precio|2x1|\\boferta|beauty|toxiglam|amor y amistad|black friday|evento|150 ?mil|150\\.?000'],
    ['que_incluye_asesoria', 'que incluye|se abona|abonad[oa]s? (a|al)|redimible|se descuenta|incluye (la|el pago)|cuanto dura la (asesoria|consulta|cita)|deducible|asesoria aparte|es abonable|consulta esta el servicio|invierto los 300'],
    ['precio_asesoria', '(cuanto|que|cual|precio|valor|costo|vale|cuesta|cobran).{0,25}(asesoria|consulta|cita)|(asesoria|consulta).{0,25}(cuanto|precio|valor|costo|vale|cuesta|tiene costo)|la asesoria tiene costo'],
    ['precio_servicio', 'promedio|oscila|\\bprecios?\\b|cuanto (vale|cuesta|sale|cobran|seria|esta|me sale|costaria)|que (vale|cuesta|valor|costo)|\\bvalor\\b|\\bcostos?\\b|cotiza|presupuesto|aproximado|\\brango\\b|tarifa|^\\$|en cuanto sale|cuanto es'],
    ['objecion_precio', 'perder (los|el) \\$?300|economicamente|no podria en el momento|no den informacion|muy caro|\\bcaro\\b|costos[oa]|no (me )?alcanza|no tengo (el )?(dinero|plata|presupuesto)|ahorrar|cuando tenga (el dinero|la plata|el presupuesto)|mas economic|mas barato|sin saber (el|cuanto)|perder (la plata|el dinero)'],
    ['objecion_pensarlo', '(estare|estaremos) avisando|te voy contando|voy a leer|lo (voy a )?(pienso|pensar)|lo pensare|(le|te) (aviso|confirmo|cuento|escribo)\\b|reviso y|consultar(lo)? con|hablar(lo)? con mi|(despues|luego) (te|le) (escribo|aviso)|ya (te|le) (confirmo|aviso)|organizo mi agenda|lo (hablo|consulto|comento|analizo) con|dejame (pensarlo|revisar|mirar|consultar)|voy a (pensarlo|revisarlo|mirarlo|consultarlo)'],
    ['objecion_tiempo_viaje', 'proximos meses|para (octubre|noviembre|diciembre|enero)|la otra semana|de viaje|no tengo tiempo|estoy de viaje|viajando|mas adelante|el proximo mes|en (diciembre|noviembre|enero|febrero)|cuando (llegue|vuelva|regrese)|por ahora no|ahorita no|en este momento no|por el momento no'],
    ['fuera_de_bogota_virtual', 'fuera del pais|vivo lejos|enviar fotos|cuando estemos en|aeropuerto|cuando este (en la )?ciudad|estoy en la ciudad de|fuera de la ciudad|no estoy en la ciudad|de que ciudad|al llegar les escribo|virtual|no (vivo|estoy) en fuera de la ciudad|vivo (en|fuera)|otra ciudad|otro pais|exterior|tienen sede|sede en|videollamada|presencia en|no estoy en el pais|ustedes estan en'],
    ['ubicacion', 'ubican|localizad|en que parte|donde (estan|queda|quedan|es|se encuentra|ubicad)|ubicacion|direccion|como llego|parqueadero|parqueo|en que barrio|cerca (a|de)|estacion|por que lado'],
    ['horario', 'horario|a que hora (abren|cierran)|atienden (los )?(sabados?|domingos?|festivos?)|hasta que hora|abren (los )?(sabados?|domingos?)'],
    ['disponibilidad', 'disponibilidad|tiene(n|s)? (cita|cupo|agenda|espacio)|hay (cita|cupo|agenda|espacio)|para (hoy|manana|el sabado|esta semana|la otra semana)|que dias|que horarios?|agenda (para|disponible)|\\bcupos?\\b|fin de semana|entre semana|(hoy|manana|esta semana|ese dia) no (puedo|podria)|no puedo (hoy|manana|esta semana|entre semana)|solo (puedo )?(los |el )?(sabados?|domingos?|fines? de semana)|\\bun (sabado|domingo)\\b|\\bfinde\\b|(la|para la) (proxima|otra) semana'],
    ['elige_horario', '\\ba las \\d{1,2}|\\d{1,2}:\\d{2}|\\d{1,2} y (media|30)|^(si,? )?(el )?(lunes|martes|miercoles|jueves|viernes|sabado)|^\\s*(el )?(lunes|martes|miercoles|jueves|viernes|sabado)\\b|\\b\\d{1,2}(:\\d{2})? ?(am|pm|a\\.? ?m|p\\.? ?m)\\b|de la (manana|tarde)\\b.{0,10}$|^\\s*(a las )?\\d{1,2}([:.]\\d{2})?\\s*$|en la (manana|tarde)$'],
    ['quiere_agendar', 'podemos agendar|me ayuda(s|n)? con (una|la) cita|agendar\\b|quiero agendar|me gustaria agendar|agendar (una |la |mi )?(cita|asesoria)|separar (cita|cupo)|reservar|solicitar (mi |una )?(cita|asesoria)|quiero (una |la |mi )?(cita|asesoria)|agendame|me agendas|como (hago para )?agend|quiero mi asesoria|agendar asesoria|tener una consulta'],
    ['envia_datos', '(x(dato|documento|correo|telefono|fecha|direccion)x.*){2,}|nombre completo|numero de documento'],
    ['pregunta_por_datos', 'para que (la |mi )?cedula|por que (piden|necesitan) (la |mis )?(cedula|datos)|que datos'],
    ['confirma_asistencia', '^confirmar$|nos vemos|ya tengo agendad|\\bconfirmo\\b|si asisto|ahi estare|alli estare|asistire|confirmo asistencia|si voy\\b|nos vemos manana|confirmada'],
    ['estado_cita', 'cita (esta )?lista|confirmacion de (la )?cita|quedo agendad|no me han escrito|no me han dado respuesta|mi cita (es|quedo)|a que hora es mi cita|confirmar(me)? la cita|tengo (una )?cita|me (puedes|podrias) confirmar'],
    ['dolor_seguridad', '\\bduele\\b|dolor|\\bseguro\\b|riesgo|efectos? secundario|miedo|me da (miedo|susto)|confiable|confianza|certificad|invima|habilitad|peligro'],
    ['duracion_resultados', 'una sola (sesion|seccion|aplicacion)|varias (sesiones|secciones|aplicaciones)|una aplicacion\\b.{0,25}\\bvarias|cuantas aplicaciones|solo (una|1) aplicacion|inmediat|cuanto (me |te |le |les )?(dura|duran|tiempo dura)|cada cuanto|cuantas sesiones|cuando se ven|se notan cambios|resultados? (se ven|inmediat)|duracion|permanente|dura el efecto'],
    ['cuidados_recuperacion', 'ambulatori|recuperacion|incapacidad|cuidados|reposo|puedo (trabajar|hacer ejercicio|maquillarme|ir con maquillaje)|maquillaje|que debo llevar|ayuno|antes de viajar|estoy a \\d+ dias de viajar'],
    ['quien_atiende', 'quien me atenderia|es quien me|con el profesional|el profesional|el profesional|quien (me )?atiende|quien (lo |la )?hace|que profesional'],
    ['mismo_dia_servicio', 'mismo dia|ese mismo dia|de una vez|el dia de la (asesoria|cita) (me|lo|la)|manana me hacen'],
    ['productos_tecnica', 'se hace operacion|el servicio es como|como es el servicio|que hacen|que (producto|marca|tecnica)|\\bmarca\\b|unidades|ultherapy|hilos|invasiv|que (aplican|utilizan|usan)|en que consiste'],
    ['servicio_no_ofrecido', 'plan integral|plan a medida|plan completo'],
    ['resultados_fotos', 'antes y despues|\\bfotos?\\b de (resultados|clientes)|resultados de (clientes|otras)|testimonio|pagina oficial|instagram|ver (el|los) (video|resultado)'],
    ['para_otra_persona', 'para mi (esposo|esposa|mama|madre|hija|hijo|novio|novia|pareja|hermana|amiga|papa|suegra)|es para (mi|un|una) (esposo|mama|hija|hijo|regalo|amiga)|de regalo|regalar|un regalo'],
    ['no_interesa', '^(no gracias|no me interesa|ya no|no,? gracias)\\b|no me interesa|borr(en|a) mi (numero|informacion)|no me escriban'],
    ['pide_humano', 'hablar con (una |un )?(asesor|persona|humano|alguien)|hablar con un asesor|persona real|eres (un )?(bot|robot|maquina)|me atiende una persona'],
    ['pide_llamada', 'llamame|llamenme|me (pueden|puedes|podrias) llamar|me llamaron|por que me llaman|llama a'],
    ['tiene_dudas', '^tengo dudas$|tengo (una )?(duda|pregunta)'],
    ['pide_informacion', 'deseo informacion|que (mas |otros )?(servicios|tratamientos)|cuales (son los|manejan)|como son los servicios|tratamientos que realiza|catalogo|^(xurlx\\s*)+$|blob|explorando|quiero (mas )?informacion|mas informacion|me gustaria (conseguir|recibir|obtener) (mas )?informacion|\\binfo\\b|informacion por favor|quiero saber mas|get more info|conocer (mas )?sobre los servicios'],
  ] as [string, string][]
).map(([id, p]) => [id, R(p)]);

/**
 * Ciudades y países fuera de la ciudad del negocio (para «vive fuera de la ciudad», RB-143). Conocimiento
 * general, no sale de los casos de evaluación.
 */
const CIUDADES =
  'medellin|cali|barranquilla|cartagena|bucaramanga|pereira|manizales|ibague|villavicencio|cucuta|santa marta|pasto|tunja|armenia|monteria|valledupar|popayan|sincelejo|riohacha|yopal|florencia|quibdo|leticia|duitama|sogamoso|palmira|tulua|buenaventura|envigado|bello|itagui|rionegro|barrancabermeja|estados unidos|usa|miami|nueva york|espana|madrid|mexico|panama|venezuela|ecuador|peru|chile|argentina|canada|europa';
const FUERA_DE_LA_CIUDAD = new RegExp(`\\b(soy|vivo|estoy|resido|vengo|somos|viajo|vivimos|estamos) (de|en|desde) (${CIUDADES})\\b|\\b(desde|en) (${CIUDADES})\\b`);

const ANUNCIO = /^(🍷|🍓|🏆|😁|🦩|🐼)|quiero info(rmacion)? (del|sobre (la|el))|enlace:|vi que|anuncio|el regalo perfecto|me gustaria conseguir mas informacion sobre esto/u;
const SALUDO = /^((hola|holi|buen(os|as)? (dias|tardes|noches)|buen dia|buena tarde|buenas|que tal|como (estas|estan|esta)|saludos|xnombrex)[\s!.,?¿]*)+$/;
const ACUSE =
  /^(si (por ?favor|porfa(vor)?|por fa|claro|senora|sra|me interesa|senorita)|por favor|correcto|entiendo|te agradezco( mucho)?|me interesa|no|ok(ey|ay)?|vale|listo|gracias|muchas gracias|mil gracias|perfecto|bueno|dale|super|genial|entendido|claro|si|ah ok|de acuerdo|igualmente|feliz (dia|tarde|noche)|bendiciones|okis|oki|muy amable|con gusto|esta bien|ya|ah bueno|si senora|si senorita|perfecto gracias)[\s!.,]*$/;
const CONSULTA =
  /lineas|cansad|tercio|quiero mejorar|me gustaria mejorar|verme/;
const INFO_T = /informacion|info\b|interesad|me interesa|quiero|que es|en que consiste|como funciona|hacen|realizan|tienen|manejan|saber (sobre|de|mas)|me gustaria/;
const NOMBRE = /^(soy|mi nombre es|me llamo|hablas con|con)\b|^(xnombrex\s*)+[.!]*$|ese es mi nombre/;
const SOLO_DATO = /^((x(telefono|correo|fecha|documento|direccion|dato|numero)x|el|cc|\.)\s*)+$/;

/** Prioridad: lo que pide el cliente por encima del saludo del anuncio (la primera es la principal). */
const ORDEN = [
  'urgencia_riesgo', 'queja', 'reembolso', 'cancelar', 'reprogramar', 'post_servicio', 'condicion_sensible', 'llegada_indicaciones',
  'envia_comprobante', 'envia_datos', 'que_incluye_asesoria', 'objecion_precio', 'precio_servicio', 'precio_asesoria', 'promocion_descuento',
  'objecion_pensarlo', 'objecion_tiempo_viaje', 'fuera_de_bogota_virtual', 'quiere_agendar', 'disponibilidad', 'elige_horario',
  'como_pagar', 'formas_pago', 'confirma_asistencia', 'estado_cita', 'control', 'pendientes_cotizacion', 'dolor_seguridad',
  'duracion_resultados', 'cuidados_recuperacion', 'quien_atiende', 'mismo_dia_servicio', 'productos_tecnica',
  'servicio_no_ofrecido', 'resultados_fotos', 'para_otra_persona', 'ubicacion', 'horario',
  'consulta_problema_zona', 'informacion_tratamiento', 'pide_humano', 'pide_llamada', 'tiene_dudas', 'pide_informacion',
  'empleo_proveedor', 'no_interesa', 'pregunta_por_datos', 'da_nombre', 'saludo', 'acuse',
];

/** ¿Es el texto de un anuncio (emoji del anuncio, «quiero info del…»)? */
export function esAnuncio(texto: string): boolean {
  return ANUNCIO.test(texto.trim().toLowerCase()) || ANUNCIO.test(normalizarClasificador(texto));
}

/** Intenciones del texto (la primera es la principal); `['otro']` si no reconoce ninguna, `['adjunto_sin_texto']` si no hay texto. */
export function intencionesEn(texto: string): string[] {
  const n = normalizarClasificador(texto);
  if (!n) return ['adjunto_sin_texto'];
  let salida = INTENCIONES.filter(([, rx]) => rx.test(n)).map(([id]) => id);
  const trats = tratamientosEn(texto);
  if (salida.includes('precio_asesoria') && salida.includes('precio_servicio') && !trats.length) salida = salida.filter((x) => x !== 'precio_servicio');
  const anuncio = esAnuncio(texto);
  if (trats.length && (anuncio || INFO_T.test(n) || n.split(' ').length <= 4) && !salida.includes('informacion_tratamiento')) salida.push('informacion_tratamiento');
  if (!trats.length && CONSULTA.test(n) && !salida.includes('consulta_problema_zona')) salida.push('consulta_problema_zona');
  else if (trats.length && CONSULTA.test(n) && !anuncio && !salida.includes('consulta_problema_zona') && !INFO_T.test(n)) salida.push('consulta_problema_zona');
  if (FUERA_DE_LA_CIUDAD.test(n) && !salida.includes('fuera_de_bogota_virtual')) salida.push('fuera_de_bogota_virtual');
  if (NOMBRE.test(n)) salida.push('da_nombre');
  if (SOLO_DATO.test(n) && !salida.includes('envia_datos')) salida.push('envia_datos');
  if (anuncio && trats.length) salida = salida.filter((x) => x !== 'pide_informacion');
  if (!salida.length) {
    if (SALUDO.test(n)) salida = ['saludo'];
    else if (ACUSE.test(n) || (n.length <= 3 && !/^[a-z0-9]+$/.test(n))) salida = ['acuse'];
    else if (n.split(' ').length <= 6 && /gracias|perfecto|listo|ok\b|vale\b|dale\b/.test(n)) salida = ['acuse'];
  }
  const orden = (x: string) => {
    const i = ORDEN.indexOf(x);
    return i < 0 ? 99 : i;
  };
  salida = [...new Set(salida)].sort((a, b) => orden(a) - orden(b));
  if (salida.includes('saludo') && salida.length > 1) salida = salida.filter((x) => x !== 'saludo');
  if (salida.includes('empleo_proveedor')) salida = ['empleo_proveedor', ...salida.filter((x) => x !== 'empleo_proveedor')];
  return salida.length ? salida : ['otro'];
}

const PERFILES: [string, RegExp][] = (
  [
    ['hombre', 'soy hombre|para hombres?|\\binteresado\\b|bienvenido|soy un hombre|mi esposo|para mi novio|caballero'],
    ['fuera_de_bogota', 'no (vivo|estoy) en fuera de la ciudad|otra ciudad|otro pais|exterior|virtual|vivo en (?!bogota)'],
    ['recurrente', 'soy cliente|ya tuve (la )?asesoria|ya soy cliente|ya fui cliente|me (hice|aplique|realice) con ustedes|control|retoque|la vez pasada|hace (un|dos|tres|\\d+) (mes|meses|ano)'],
    ['lead_formulario_web', 'formulario|full name|solicitud de cita|desde la web|^🐼'],
    ['lead_pauta', '^(🍷|🍓|🏆|😁|🦩)|quiero info(rmacion)? del|enlace:|me gustaria conseguir mas informacion sobre esto|el regalo perfecto'],
    ['empresa_convenio', 'convenio|empresa|corporativo|para (mis|nuestros) empleados'],
  ] as [string, string][]
).map(([id, p]) => [id, new RegExp(p, 'u')]);

/** Perfiles que el texto deja ver (sin preguntar nada). */
export function perfilesEn(texto: string): string[] {
  const n = normalizarClasificador(texto);
  const crudo = texto.trim().toLowerCase();
  const salida = PERFILES.filter(([, rx]) => rx.test(n) || rx.test(crudo)).map(([id]) => id);
  if (FUERA_DE_LA_CIUDAD.test(n) && !salida.includes('fuera_de_bogota')) salida.push('fuera_de_bogota');
  return salida;
}

/**
 * Lo que el negocio acaba de pedir o preguntar dice qué se espera en la
 * respuesta del cliente («¿qué día te queda mejor?» → «el jueves»). Solo se
 * usa cuando el mensaje del cliente no dice nada por sí solo («sí», «ok», un
 * nombre o algo que el clasificador no reconoce): es el momento del embudo.
 */
const ESPERADAS: [RegExp, string[]][] = [
  [/(que|cual|para que) dia|que horario|que franja|manana o (en la )?tarde|tengo (disponibilidad|espacio|agenda)|te (queda|vendria|sirve|conviene) (bien|mejor)?|\ba las \d|que fecha|(cual|que) de (los|estos) horarios|horarios disponibles/, ['elige_horario', 'disponibilidad', 'quiere_agendar']],
  [/datos (basicos|personales|para agendar)|nombre completo|numero de documento|fecha de nacimiento|a nombre de quien/, ['envia_datos', 'quiere_agendar']],
  [/con quien tengo el gusto|como te llamas|\btu nombre\b/, ['da_nombre']],
  [/(que|en que) (deseas|te gustaria|quieres) mejorar|que servicio te interesa|en que servicio/, ['consulta_problema_zona', 'informacion_tratamiento']],
  [/(deseas|te gustaria|quieres|te ayudo a|que te ayude a) agendar/, ['quiere_agendar']],
  [/comprobante|link de pago|enlace de pago|portal de pagos/, ['envia_comprobante', 'como_pagar']],
  [/confirm(ar|as|amos) (tu |la )?(asistencia|cita)|nos confirmas/, ['confirma_asistencia']],
];

/** Las intenciones que el negocio espera como respuesta a su último mensaje. */
export function intencionesEsperadas(textoNegocio: string | null | undefined): string[] {
  const n = normalizarClasificador(textoNegocio);
  if (!n) return [];
  return [...new Set(ESPERADAS.filter(([rx]) => rx.test(n)).flatMap(([, ids]) => ids))];
}

/**
 * Quien escribe es un hombre (para «bienvenido», RB-141). Solo lo que dice de
 * sí mismo: «es para mi esposo» es una consulta para un hombre, pero quien
 * escribe puede ser una mujer, y el saludo es para quien escribe. Por defecto
 * «bienvenida» (así saludan las asesoras: 943 de 943).
 */
export function escribeUnHombre(texto: string): boolean {
  // C4 (EVAL-REV A-02, conversación 872: «yo también estaba interesado en mi pelo»): también «estaba / estuve».
  return /\b(soy (un )?hombre|soy caballero|(estoy|estaba|estuve|estaria|estamos) interesado|soy nuevo|encantado)\b/.test(normalizarClasificador(texto));
}

/**
 * AGN (punto 7): quien escribe dice que es una mujer («soy mujer», «estoy interesada», «soy
 * nueva», «encantada»). Sin esto ni lo de `escribeUnHombre`, la bienvenida es la neutra (no se supone el género).
 */
export function escribeUnaMujer(texto: string): boolean {
  return /\b(soy (una )?mujer|soy (una )?senora|(estoy|estaba|estuve|estaria|estamos) interesada|soy nueva|encantada)\b/.test(normalizarClasificador(texto));
}

/** Botones del menú de bienvenida de la plataforma anterior (RB-005), por coincidencia exacta de una línea. */
export type Boton = 'mas_informacion' | 'tengo_dudas' | 'hablar_asesor' | 'quiero_agendar' | 'ya_soy_cliente';
const BOTONES: Record<string, Boton> = {
  'mas informacion': 'mas_informacion',
  'tengo dudas': 'tengo_dudas',
  'hablar con un asesor': 'hablar_asesor',
  'hablar con asesor': 'hablar_asesor',
  'quiero agendar': 'quiero_agendar',
  'agendar asesoria': 'quiero_agendar',
  'ya soy cliente': 'ya_soy_cliente',
};
/** La intención de la taxonomía que expresa cada botón. */
export const INTENCION_DEL_BOTON: Record<Boton, string> = {
  mas_informacion: 'pide_informacion',
  tengo_dudas: 'tiene_dudas',
  hablar_asesor: 'pide_humano',
  quiero_agendar: 'quiere_agendar',
  ya_soy_cliente: 'control',
};

/** Los botones del menú que trae el texto (una línea = un botón). */
export function botonesEn(texto: string): Boton[] {
  return [
    ...new Set(
      texto
        .split(/\n+/)
        .map((l) => BOTONES[normalizarClasificador(l).replace(/[.!]+$/, '').trim()])
        .filter((b): b is Boton => Boolean(b)),
    ),
  ];
}

/** El mensaje entero es un botón del menú (lo que llega cuando el cliente lo pulsa). */
export function esBoton(texto: string): Boton | null {
  const b = BOTONES[normalizarClasificador(texto).replace(/[.!]+$/, '').trim()];
  return b ?? null;
}
