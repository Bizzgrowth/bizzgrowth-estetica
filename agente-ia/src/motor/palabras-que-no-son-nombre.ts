/**
 * R3-K: palabras que NUNCA son un nombre ni un apellido, para no aceptar como nombre del cliente una
 * grosería, un insulto, un apodo, un piropo, una parte del cuerpo o una palabra de relleno («Puta Zorra», «Perra López»,
 * «Hijueputa Malparida» pasaban `validarDatosAgenda`: solo había una lista corta).
 *
 * Reglas del léxico:
 *  · se compara por PALABRA COMPLETA, nunca por subcadena: «Puentes», «Zorrilla», «Perrone», «Gordillo», «Bobadilla»,
 *    «Marín», «Vergara», «Culma» o «Penagos» pasan;
 *  · no entra nada que sea un nombre o un apellido real en Colombia aunque también sea un apodo o una palabra común:
 * Linda, Reina, Nina, Mona, Nena, Princesa, Negra, Bella, Cielo, Concha, Zorro,
 *    Cabeza, Cabezas, Barriga, Cuello, Calvo, Delgado, Rubio, Moreno, Blanco, Bueno, Rico, Chica, Vaca, Toro, Guerra…;
 *  · todo va sin tildes y en minúsculas (la «ñ» queda «n»: así llega tras `normalizar`); el plural se añade solo.
 */
import { normalizar } from './salida';

/** Groserías e insultos (español de Colombia y general), con sus variantes, diminutivos y faltas de ortografía. */
const GROSERIAS =
  'puta puto putica putita putito puton putona putota putisima putas putos prostituta prostituto ramera golfa zorra zorrita zorrona zorron zorrota ' +
  'perra perrita perrota perro perris gonorrea gonorreas gonorrea gonorriento gonorrienta gonorreita gonorre gonorea gonorrrea ' +
  'malparida malparido malparidos malparidas malparidita malparidito malpario malparia malnacida malnacido ' +
  'hijueputa hijueputas hijuepucha hijueputica hijoeputa hijodeputa hijaeputa hijadeputa hijoputa hijaputa hijueperra hijuemadre hijuemil hijuepuerca ' +
  'jueputa jueputas juepucha juemadre hpta hptas hp hps hdp hdpt hjpt gnrr mlp mk mka marica maricas marika marik maricon maricona maricones mariconazo mariquita mariquitas ' +
  'pirobo piroba pirobos pirobas pirovo pirova careverga carevergas carechimba carechimbas caremonda caremondas caremonda careculo caremierda carepicha carepija ' +
  'monda mondaquera verga vergas vergajo vergaja vergon vergona chimba chimbo chimbas chimbita culo culos culito culon culona culote culicagado culicagada culiado culiada culero culera ' +
  'cagada cagado cagon cagona cagar caca mierda mierdas mierdero mierdera mierdoso mierdosa mrd pendejo pendeja pendejos pendejas pendejada pendejito pendejita ' +
  'guevon guevona guevones guevonazo guebon guebona huevon huevona huevones webon webona wevon wevona guevonada huevonada guevas huevas ' +
  'imbecil imbeciles idiota idiotas ydiota estupido estupida estupidos estupidas estupidez tarado tarada tarados retrasado retrasada mongolico mongolica ' +
  'bobo boba bobos bobas bobito bobita bobazo bobaza bobalicon bobalicona tonto tonta tontos tontas tontito tontita tontazo bruto bruta brutos brutas brutico brutica ' +
  'cabron cabrona cabrones pinche pinches chingada chingado chingar chingon chingona cono conazo joder jodido jodida jodete carajo carajos careloco ' +
  'guisa guiso guisas guisos nero nera neros neras gamin gamina gamines garbimba gurrupleta gurrupleto chichipato chichipata sapo sapa sapos sapas lambon lambona lameculos ' +
  'baboso babosa babosos babosas cochino cochina cochinos cochinas asqueroso asquerosa asquerosos asquerosas basura basuras escoria desgraciado desgraciada desgraciados desgraciadas ' +
  'infeliz infelices maldito maldita malditos malditas bastardo bastarda bastardos mamon mamona mamones mamerto mamerta mamaguevo mamahuevo mamaguevos mamahuevos ' +
  'cacorro cacorra cacorros arepera areperas loca loco locas locos loquita loquito fea feo feas feos feita horrible horrorosa horroroso ' +
  'ladrona ladron ladrones ratera ratero rata ratas estafadora estafador estafadores mentirosa mentiroso sinverguenza descarada descarado ' +
  'inutil inutiles ignorante ignorantes animal bestia bestias marrana marrano marranos puerca puerco puercos cucaracha payasa payaso payasos ' +
  'lacra lacras piltrafa hedionda hediondo tragona tragon chismosa chismoso metida metido vagabunda vagabundo fufurufa fufa bandida bandido buscona ' +
  'fuck fucking fucker shit bitch bitches asshole pussy cunt bastard whore slut motherfucker wtf stfu';

/** Palabras sexuales y partes del cuerpo (las que no son apellido: «Cabeza», «Barriga», «Cuello» y «Concha» no están). */
const CUERPO_Y_SEXO =
  'sexo sexy sexi sexual porno pornografia xxx anal ano vagina vaginas vulva pene penes teta tetas tetica teticas tetona tetonas tetota pezon pezones ' +
  'nalga nalgas nalgona nalgon chocha chochas chochita cuca cucas cuquita panocha panochas pija pijas polla pollas pito pitos picha pichas pipi pirulo ' +
  'bolas cojones testiculos semen orgasmo masturbar masturbacion culiar culear follar follada coger cogida mamada mamadas chupada chupar chupamela mamamela ' +
  'pajazo pajero pajera pajizo arrecha arrecho caliente cachonda cachondo puteria putear puteada putiza ' +
  'nariz boca labios labio ojo ojos oreja orejas pierna piernas brazo brazos manos dedo dedos pies rodilla rodillas codo codos espalda abdomen cintura ' +
  'cadera caderas pecho pechos busto senos seno gluteo gluteos muslo muslos piel cachete cachetes menton pelo cabello ombligo axila axilas panza ' +
  'trasero rostro estomago vientre barrigota barrigon barrigona';

/** Apodos y piropos. Fuera Linda, Reina, Nina, Mona, Nena, Princesa, Negra, Bella y Cielo: son nombres. */
const APODOS =
  'gorda gordita gordo gordito gordis gordi gordota gordote flaca flaco flaquita flaquito flaquis negrita negrito monita monito muneca munequita munequito ' +
  'bebe bebecita bebecito bebesita bebesito bebita bebito baby babe bb bby diosa mamacita mamasita mamasota mamazota mamita mami mamis papi papito papacito papasito papasote ' +
  'amor amorcito amorcita amore morcito carino tesoro tesorito hermosa hermoso hermosura hermosota preciosa precioso preciosura bonita bonito guapa guapo guapisima ' +
  'bombon bomboncito reinita reinota cosita cosota chiquita chiquito chiquitica chiquis ricura mamor miamor mivida nenita nenito nene corazoncito ' +
  'parcera parcero parce parcerita llave llavecita llaveria socia socio vecina vecino veci amiga amigo amiguita amiguito senora senor senorita dona sra srta profesional profesional dra ' +
  'jefa jefe mija mijo mijita mijito mamor';

/** Palabras de relleno o de prueba. */
const RELLENO =
  'demo prueba pruebas probando test testing tester ejemplo nombre nombres apellido apellidos usuario usuaria cliente clientes cliente clienta ' +
  'fulana fulano fulanita fulanito mengana mengano menganita perengana perengano zutana zutano sutana sutano xx xxxx asdf asdfg asdfgh qwerty qwert abc abcd abcde ' +
  'nn ninguno ninguna nadie anonimo anonima desconocido desconocida incognito incognita hola gracias ok okay okey listo lista jaja jajaja jajajaja jeje jejeje jiji lol ' +
  'null none undefined nada algo cualquiera equis blabla bla lorem ipsum foo admin root bot robot chatbot whatsapp mensaje dato datos cedula documento edad anos';

/** Frases que no son un nombre («mi amor», «sin nombre»): se buscan como palabras seguidas. */
const FRASES = ['mi amor', 'mi vida', 'mi reina', 'mi cielo', 'mi corazon', 'mi rey', 'mi nina', 'mi negra', 'mi gorda', 'sin nombre', 'no tengo', 'no se', 'no aplica', 'no importa', 'que te importa', 'no te importa', 'tu mama', 'tu madre'];

/** Una letra repetida: todas las repeticiones a una sola («putaaa» → «puta», «perra» → «pera»). */
const sinRepetidas = (palabra: string) => palabra.replace(/(.)\1+/g, '$1');
/** Dobles que sí existen en nombres («ll», «rr», «cc», «nn», «ee», «oo»): por sí solas no dicen que la palabra esté estirada. */
const ESTIRADA = /(.)\1\1|([^lrcneo])\2/;

const LEXICO: ReadonlySet<string> = (() => {
  const palabras = `${GROSERIAS} ${CUERPO_Y_SEXO} ${APODOS} ${RELLENO}`.split(/\s+/).filter(Boolean);
  const todas = new Set<string>();
  for (const p of palabras) {
    todas.add(p);
    // El plural («bobas», «imbeciles»); el de una palabra que ya termina en «s» no cambia.
    if (!p.endsWith('s')) todas.add(/[aeiou]$/.test(p) ? `${p}s` : `${p}es`);
  }
  return todas;
})();
/** El mismo léxico con las letras repetidas colapsadas, para las palabras estiradas («puuuta», «zoorrraaa»). */
const LEXICO_SIN_REPETIDAS: ReadonlySet<string> = new Set([...LEXICO].map(sinRepetidas));

/** ¿Es esta palabra (normalizada, solo letras) una del léxico, también estirada? */
function palabraQueNoEsNombre(palabra: string): boolean {
  if (LEXICO.has(palabra)) return true;
  // Tres o más iguales seguidas: a dos («perrra» → «perra») y a una («putaaa» → «puta»).
  if (LEXICO.has(palabra.replace(/(.)\1{2,}/g, '$1$1')) || LEXICO.has(palabra.replace(/(.)\1{2,}/g, '$1'))) return true;
  // Estirada («puuta», «zzorra», «perrraaa»): todas las repeticiones a una, contra el léxico colapsado igual.
  return ESTIRADA.test(palabra) && LEXICO_SIN_REPETIDAS.has(sinRepetidas(palabra));
}

/**
 * ¿Lleva el texto una palabra que nunca es un nombre ni un apellido (una grosería, un insulto, un apodo, un piropo, una
 * parte del cuerpo, una palabra sexual, de relleno o de prueba)? Normaliza (minúsculas, sin tildes, letras repetidas) y
 * compara por palabra completa: «Zorra Gómez» sí; «Zorrilla Gómez» no. Pura.
 */
export function noEsNombre(texto: string): boolean {
  const palabras = normalizar(texto)
    .split(/[^a-z]+/)
    .filter(Boolean);
  if (palabras.some(palabraQueNoEsNombre)) return true;
  const seguido = ` ${palabras.map((p) => p.replace(/(.)\1{2,}/g, '$1')).join(' ')} `;
  return FRASES.some((f) => seguido.includes(` ${f} `));
}
