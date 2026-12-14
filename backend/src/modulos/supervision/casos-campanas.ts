import { randomUUID } from 'crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { AvisoContenido, CampanaVistaAmpliada, CategoriaPlantilla, ClaveMotivoExclusion, CodigoPermiso, EstadoPlantilla, TipoCampana } from '../../comun/contratos';
import { CLAVES_MOTIVO_EXCLUSION, TEXTO_AVISO_REVISADO, estadoMetaEnPalabras, variablesDelCuerpo } from '../../comun/contratos';
import { MensajeriaSimulada } from '../../integraciones/mocks';
import { ErrorEnvioNoIntentado, ErrorProveedorSaturado, PROVEEDOR_MENSAJERIA, type ProveedorMensajeria } from '../../integraciones/puertos';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { permisosDeNegocio } from '../../nucleo/guardia';
import {
  ErrorNoEncontrado,
  ErrorProhibido,
  ErrorReglaNegocio,
  ErrorValidacion,
} from '../../nucleo/errores-http';
import { CONECTANDO_CHATWOOT, SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { exigirCuenta } from '../exigir';
import {
  CANAL_CAMPANAS,
  calcularExclusiones,
  clavePersona,
  contarMotivos,
  etapasExcluidasDe,
  leerEtapasDeCuenta,
  type OpcionesExclusion,
  type PersonaCampana,
  MOTIVO_DEMOSTRACION,
  TEXTO_MOTIVO,
  textoDeMotivos,
} from './campanas-exclusiones';
import {
  definicionGuardada,
  EvaluadorSegmentos,
  LECTURA_CONVERSACIONES_CAMPANAS,
  lecturaDesde,
  type LecturaConversaciones,
} from './campanas-segmentos';
// baja por palabra clave, contenido sensible y presupuesto (prerrequisitos 6, 13, 14 y 4).
import { bajaActiva, CasosBajasCampanas, SIN_LECTURA_DE_BAJAS } from './campanas-baja';
// autorización comercial «solo con plantilla».
import { decisionComercialDe, type ModoAutorizacionComercial, modoAutorizacionDe, motivoComercial } from './campanas-autorizacion';
// lo sensible ya no bloquea: es un aviso que quien aprueba reconoce.
import { avisosDeTextos, claveAviso, contenidoSalud, conteoDeAvisos, normalizarContenido, type ProblemaContenido } from './campanas-contenido';
import { leerPresupuesto, mensajesQueCaben, presupuestoActivo, inicioDelMesBogota, registrarAlertasPresupuesto } from './campanas-presupuesto';
// R3 F-CW-CAMP (F-18): la fecha del texto coincide con su día de la semana, y ningún {{n}} sale sin rellenar.
import { campanaConFechaIncoherente, fechasIncoherentes, textoFechasIncoherentes } from './campanas-fechas';
import {
  leerProgramacion,
  MARGEN_PROGRAMADA_MS,
  NO_SALIO_ATRASADA,
  NO_SALIO_SIN_APROBAR,
  NO_SALIO_SIN_PENDIENTES,
  NO_SALIO_SIN_PERSONA,
  NO_SALIO_YA_EN_MARCHA,
  noSalio,
  PROGRAMADAS_POR_VUELTA,
  vistaProgramacion,
} from './campanas-programacion';
import { estadoDelInterruptor } from '../interruptores/estado';
import { quedanVariables } from './envio-campanas';
import {
  campanaDeEjemplo,
  EJEMPLO_NO_SE_ENVIA,
  ENVIO_APAGADO,
  ESTADO_ENVIO_CAMPANAS,
  ENVIO_VIVO,
  type EnvioVivo,
  esEnvioVivo,
  estadoVigente,
  type EstadoEnvioCampanas,
  fueraDeVentana,
  inicioDelDiaBogota,
  nombreInventado,
  OPCIONES_ENVIO_CAMPANAS,
  opcionesVigentes,
  type OpcionesEnvioCampanas,
  primerNombre,
  rellenarCuerpo,
  TOPE_DIARIO_POR_DEFECTO,
  VARIABLES_PERMITIDAS,
  variablesNoPermitidas,
} from './envio-campanas';

// Siguen saliendo de aquí: las pruebas y otros módulos los importan de este archivo.
export { MOTIVOS_EXCLUSION, MOTIVOS_T19, VENTANA_SIN_RESPONDER_HORAS } from './campanas-exclusiones';

export type SegmentoCampana =
  | 'no_asistio'
  | 'valorado_sin_servicio'
  | 'parcial_con_saldo'
  | 'control_vencido'
  | 'reactivacion_vida_util';

const SEGMENTOS: SegmentoCampana[] = [
  'no_asistio',
  'valorado_sin_servicio',
  'parcial_con_saldo',
  'control_vencido',
  'reactivacion_vida_util',
];

/**
 * Señales de que alguien metió un precio en el mensaje.
 *
 * Por canal automático no salen precios de servicios; solo el costo de la
 * asesoría, que se informa desde los ajustes de la cuenta (,
 * ). Se revisa el texto porque la regla se rompe escribiendo, no
 * configurando: nadie va a «activar los precios», los va a teclear.
 *
 * «Descuento» y «promoción» **no** están en la lista: la spec de P5 permite
 * promociones en las plantillas de campañas aprobadas por el negocio
 * y toda campaña de este módulo pasa por la aprobación de otra persona antes de
 * salir. Lo que sigue prohibido es el monto: «promoción de aniversario» pasa;
 * «servicio a $900.000» no.
 *
 * Ante la duda, fuera: un falso positivo cuesta reescribir una frase; un
 * precio que sale por WhatsApp no se recoge. Lo que se acepta a sabiendas:
 * un teléfono o cualquier cifra de 4 o más dígitos también se rechaza, salvo
 * un año suelto (1900–2099) y las fechas (12.10.2026, 12/10/2026).
 *
 * El texto se compara en minúsculas y sin tildes («inversión» = «inversion»),
 * salvo la «M» de millones, que solo cuenta en mayúscula («1.5M»): en
 * minúscula es la de metros.
 *
 * (prerrequisito 14, «detector de montos sin falsos negativos»):
 * antes de comparar se normalizan los dígitos y signos de ancho completo
 * («９００．０００», «＄»), los espacios duros y finos como separador de miles,
 * los invisibles que parten una cifra y las teclas de emoji («9️⃣0️⃣0️⃣»). Se
 * añaden los emojis de dinero, «£», «eur», «dólares» y «euros» sueltos,
 * «gratis», «barato», «económico», «cuotas», «financiación», «sin
 * intereses», «abono», «paga solo/menos», «lukas» y «barras», y las cifras
 * cortas en contexto de precio: «desde 90», «solo 900», «a 900.»,
 * «en 900 la sesión». Qué **no** detecta, a sabiendas: una cifra de 1 a 3
 * dígitos sin unidad ni contexto de precio («Plan 900»), un monto en
 * letras sin unidad («novecientos»), cifras disfrazadas con letras o guiones
 * («9OO mil», «9-0-0»), otros idiomas, imágenes y botones (la plantilla del
 * CRM solo lleva cuerpo), y los porcentajes (una promoción con «50 %» está
 * permitida, spec de P5 l.51).
 *
 * **: ya no decide nada en las campañas ni en las
 * plantillas.** Un precio, un monto, un porcentaje, «gratis» o «sin costo» en
 * el texto de una campaña o de una plantilla ya no impide crearla, mandarla a
 * Meta ni enviarla, y no da aviso: el remarketing del negocio siempre lleva
 * ofertas, Meta aprueba la plantilla y otra persona aprueba la campaña. y
 * la regla son de las respuestas de la IA, y esas no cambian (`agente-ia`).
 * El detector se conserva, probado, por si se vuelve a necesitar.
 */
const SIMBOLOS_MONEDA =
  /\$|€|£|\bcop\b|\busd\b|\beur\b|\u{1F4B2}|\u{1F4B5}|\u{1F4B4}|\u{1F4B6}|\u{1F4B7}|\u{1F4B8}|\u{1F4B0}|\u{1F911}/u;
const PALABRAS_PRECIO =
  /\b(?:precios?|preciazos?|cuestan?|costos?|costes?|tarifas?|valor|valores|inversion(?:es)?|gratis|gratuit[oa]s?|barat[oa]s?|baratisim[oa]s?|economic[oa]s?|low\s+cost|cuotas?|financia\w*|abonos?|dolares|euros?)\b|\bsin\s+intereses\b|\bpaga\w*\s+(?:solo|apenas|menos|desde)\b/;
/** Unidades que, detrás de un número, lo vuelven un monto: «900 mil», «900k», «300 USD». */
const UNIDAD_MONTO = '(?:mil|millon|millones|k|pesos?|cop|usd|dolar|dolares|euros?|lucas?|lukas?|palos?|barras?)';
const CIFRA_CON_UNIDAD = new RegExp(`\\d+(?:[.,'’]\\d+)*\\s*${UNIDAD_MONTO}\\b`);
/** «un millón», «quinientos mil», «medio millón». «Mil gracias» pasa: no lleva número delante. */
const LETRAS_CON_UNIDAD = new RegExp(
  '\\b(?:un|una|uno|medio|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|quince|veinte|veinti\\w+|' +
    'treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien|ciento|doscientos|trescientos|' +
    'cuatrocientos|quinientos|seiscientos|setecientos|ochocientos|novecientos)\\s+' +
    '(?:mil|millon|millones|pesos|dolares|euros|lucas|lukas|palos|barras)\\b',
);
/** «1.5M», «2MM»: millones con M mayúscula, sobre el texto original. */
const MILLONES_CON_M = /\d(?:[.,]\d+)?\s?M{1,2}\b/;
/** Fechas con separadores, que se quitan antes de buscar cifras largas. */
const FECHA = /\b\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\b/g;
/** Tramos de dígitos, con separadores de miles de un carácter: punto, coma, espacio o apóstrofo. */
const TRAMO_DE_DIGITOS = /\d+(?:[.,'’ ]\d+)*/g;
/** 1.500.000 · 1,500,000 · 1 500 000 · 1'500.000 · 80.000 · 1.500,50 */
const CIFRA_AGRUPADA = /^\d{1,3}(?:[.,'’ ]\d{3})+(?:[.,]\d{1,2})?$/;
const ANIO = /^(?:19|20)\d{2}$/;
/**
 * una cifra corta en contexto de precio. «desde 90», «solo 900»,
 * «apenas 900» (2 o 3 dígitos), y «a 900», «en 900», «por 900», «x 900» (3
 * dígitos) cuando detrás no viene nada más que un signo, el final o «la/el/
 * cada/por/c/u». No cuenta si detrás va «%», una hora o una unidad de tiempo
 * o de cantidad («desde 8 am», «solo 3 cupos», «en 100 días»).
 */
const CIFRA_CORTA_DESDE =
  /\b(?:desde|solo|apenas|tan\s+solo)\s+\$?\s*(\d{2,3})(?!\d)(?![.,]?\d*\s*(?:%|a\.?\s?m\b|p\.?\s?m\b|h\b|hrs?\b|horas?\b|:|de\s+la\s+(?:manana|tarde|noche)|dias?\b|semanas?\b|meses?\b|anos?\b|sesion(?:es)?\b|minutos?\b|cupos?\b|personas?\b|clientes?\b|zonas?\b|unidades\b|al\b|hasta\b|y\b|o\b|a\b|(?:de\s+)?(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre|ene|feb|mar|abr|may|jun|jul|ago|sep|sept|oct|nov|dic)\b))/;
const CIFRA_CORTA_PREPOSICION = /\b(?:a|en|por|x)\s+\$?\s*(\d{3})(?!\d)(?=\s*(?:$|[.,;!?)\]]|\s(?:la|el|cada|por|c\/u)\b))/;

/** Normaliza para comparar: la de `campanas-contenido.ts` (ancho completo, invisibles, teclas de emoji, tildes, minúsculas). */
function normalizar(texto: string): string {
  return normalizarContenido(texto);
}

/** «desde 90», «solo 900», «a 900.»: una cifra corta en contexto de precio, que no es un año. */
function cifraCortaConContexto(texto: string): boolean {
  for (const patron of [CIFRA_CORTA_DESDE, CIFRA_CORTA_PREPOSICION]) {
    const coincidencia = patron.exec(texto);
    if (coincidencia && !ANIO.test(coincidencia[1] ?? '')) return true;
  }
  return false;
}

/** ¿Hay una cifra de 4 o más dígitos, con o sin separadores, que no sea un año ni una fecha? */
function hayCifraLarga(texto: string): boolean {
  const sinFechas = texto.replace(FECHA, ' ');
  for (const [tramo] of sinFechas.matchAll(TRAMO_DE_DIGITOS)) {
    if (CIFRA_AGRUPADA.test(tramo)) return true;
    const grupos = tramo.split(/[.,'’ ]/);
    if (grupos.some(grupo => grupo.length >= 4 && !ANIO.test(grupo))) return true;
  }
  return false;
}

/**
 * «Vale» como precio («¿cuánto vale?», «la plan vale…») y no como
 * interjección («¿vale?», «Vale, te esperamos») ni en «vale la pena».
 * Interjección = va sola entre signos: empieza frase o sigue a «¿¡,;:» y
 * termina en signo o al final del texto.
 */
function valeComoPrecio(texto: string): boolean {
  for (const coincidencia of texto.matchAll(/\bvalen?\b/g)) {
    const inicio = coincidencia.index ?? 0;
    const antes = texto.slice(0, inicio).trimEnd();
    const despues = texto.slice(inicio + coincidencia[0].length);
    if (/^\s+la\s+pena\b/.test(despues)) continue;
    const sola = (antes === '' || /[.!?¡¿,;:]$/.test(antes)) && /^\s*(?:[,.!?…]|$)/.test(despues);
    if (!sola) return true;
  }
  return false;
}

/** ¿El texto lleva un precio o un monto? no frena campañas ni plantillas. */
export function contienePrecio(mensaje: string): boolean {
  const texto = normalizar(mensaje);
  return (
    SIMBOLOS_MONEDA.test(texto) ||
    PALABRAS_PRECIO.test(texto) ||
    CIFRA_CON_UNIDAD.test(texto) ||
    LETRAS_CON_UNIDAD.test(texto) ||
    MILLONES_CON_M.test(mensaje.normalize('NFKC')) ||
    hayCifraLarga(texto) ||
    valeComoPrecio(texto) ||
    cifraCortaConContexto(texto)
  );
}

/**
 * los montos (`contienePrecio`) y lo sensible (`campanas-contenido.ts`)
 * de un texto, con el trozo que saltó. no impide nada: lo sensible
 * se enseña como aviso (`avisosDeContenido`) y los montos no se enseñan.
 */
export function problemasDeContenido(texto: string | null | undefined): ProblemaContenido[] {
  const valor = texto ?? '';
  const problemas: ProblemaContenido[] = [];
  if (contienePrecio(valor)) problemas.push({ tipo: 'monto', regla: 'precio', fragmento: fragmentoDePrecio(valor) });
  return [...problemas, ...contenidoSalud(valor)];
}

/** Un trozo del texto para decir dónde está el monto (o el texto entero, recortado). */
function fragmentoDePrecio(texto: string): string {
  const normal = normalizarContenido(texto);
  for (const patron of [SIMBOLOS_MONEDA, PALABRAS_PRECIO, CIFRA_CON_UNIDAD, LETRAS_CON_UNIDAD, CIFRA_CORTA_DESDE, CIFRA_CORTA_PREPOSICION]) {
    const coincidencia = patron.exec(normal);
    if (coincidencia) return coincidencia[0].trim().slice(0, 80);
  }
  return normal.trim().slice(0, 80);
}

/**
 * lo que responde `aprobar` si el texto tiene avisos y no llega la marca
 * «Lo revisé, apruebo el texto así» (`avisoRevisado: true`).
 */
export function avisoSinMarcar(avisos: readonly AvisoContenido[]): string {
  const cuantos = avisos.length === 1 ? 'un aviso' : `${avisos.length} avisos`;
  return `El texto de esta campaña tiene ${cuantos} para revisar (${avisos.map(a => `«${a.fragmento}»`).join(', ')}). Léelo y, si está bien así, marca «${TEXTO_AVISO_REVISADO}» para aprobarla.`;
}

/**
 * lo que responde `enviar` si el texto que sale tiene un aviso que nadie
 * marcó como revisado al aprobar: el cuerpo de la plantilla cambió después, o
 * la campaña se aprobó antes de.
 */
export function avisoSinRevisar(avisos: readonly AvisoContenido[]): string {
  return `El texto que saldría menciona ${avisos.map(a => `«${a.fragmento}»`).join(', ')} y nadie lo revisó al aprobar (cambió después o se aprobó antes de los avisos). No se envió a nadie: crea la campaña otra vez para que alguien la revise.`;
}

/** Lo que responde `enviar` si el puerto de mensajería es el simulador. */
export const PROVEEDOR_SIMULADO =
  'WhatsApp no está conectado: el CRM está usando el simulador de mensajería y una campaña no se «envía» de mentira. Nadie ha recibido nada.';

/**
 * Por qué alguien queda fuera de una campaña: `MOTIVOS_EXCLUSION` (las cinco
 * de siempre) y `MOTIVOS_T19` (etapa del pipeline y lead que ya es cliente)
 * viven en `campanas-exclusiones.ts`. El texto se guarda en
 * `envios_campana.motivo_exclusion` (varchar(200), se recorta si no cabe) y
 * los códigos, completos, en `envios_campana.motivos_codigos` (033).
 */

/** Lo que responde `enviar` si la plantilla de la campaña no está aprobada por Meta. */
export const PLANTILLA_NO_APROBADA =
  'La plantilla de esta campaña no está aprobada por Meta: solo una plantilla aprobada se puede enviar. No se envió a nadie.';

/**
 * una plantilla sale siempre por la bandeja de su WABA (`plantillas_whatsapp.bandeja_origen`)
 * y las campañas salen por la de `CRM_ENVIO_CAMPANAS_BANDEJA`. Una campaña con una plantilla leída de otra bandeja (otra línea
 * cuando las campañas salen por otra) no sale: por esa línea Meta no la tiene.
 */
export function plantillaDeOtraBandeja(plantilla: string, bandejaPlantilla: string, bandejaCampanas: string): string {
  return `La plantilla «${plantilla}» es de la línea ${bandejaPlantilla} y las campañas salen por la línea ${bandejaCampanas}: por esa línea Meta no la tiene aprobada. Elige una plantilla de la línea ${bandejaCampanas}. No se envió a nadie.`;
}

/**
 * Cortes del agente (kill switch) que detienen una campaña: los
 * mismos tres que mira el agente antes de responder
 * (`modulos/interno/casos-agente-interno.ts`, `pausa`).
 */
export const CORTES = {
  plataforma: 'plataforma',
  cuenta: 'cuenta',
  canal: `canal:${CANAL_CAMPANAS}`,
} as const;

/**
 * Lo que dice el CRM cuando se pide enviar y el envío real no está activo.
 * Decirlo es la mitad del control: un «enviada a 0 personas» se lee como éxito.
 * Desde, apagado es el defecto (`CRM_ENVIO_CAMPANAS`); si está
 * encendido sin configurar, se dice qué falta (`ESTADO_ENVIO_CAMPANAS`).
 */
export const ENVIO_NO_ACTIVO = ENVIO_APAGADO;

/** Lo que responde `enviar` si la campaña no tiene plantilla propia y no hay ninguna configurada. */
export const CAMPANA_SIN_PLANTILLA =
  'Esta campaña no tiene plantilla de WhatsApp aprobada por Meta: fuera de la ventana de 24 h solo sale una plantilla aprobada. Crea la campaña con una plantilla aprobada. No se envió a nadie.';

/** Lo que responde `enviar` si la plantilla pide variables que el CRM no rellena con datos permitidos. */
export function variablesNoPermitidasTexto(numeros: readonly number[]): string {
  const lista = numeros.map(n => (Number.isNaN(n) ? '{{?}}' : `{{${n}}}`)).join(', ');
  return `La plantilla pide ${lista}, y el CRM solo rellena {{1}} con el primer nombre (ningún dato sensible ni de contacto). No se envió a nadie: usa una plantilla con {{1}} como única variable, o sin variables.`;
}

/** Lo que responde `enviar` si una persona detuvo el envío de la campaña. */
export const ENVIO_DETENIDO_POR_PERSONA =
  'El envío de esta campaña está detenido por una persona. Lo pendiente no sale hasta que alguien con permiso lo reanude.';

/** Motivo de exclusión de quien comparte teléfono con otro destinatario de la misma campaña. */
export const MOTIVO_MISMO_TELEFONO = 'Mismo teléfono que otro destinatario de esta campaña: no se escribe dos veces.';

/** Motivos de fallo que no vienen del proveedor. Sin datos de la persona. */
export const FALLO_SIN_PRIMER_NOMBRE = 'Sin primer nombre utilizable para {{1}}: no se envió. Corrige el nombre en el CRM.';
export const FALLO_SIN_CONFIRMAR =
  'Sin confirmar: el proceso se cortó entre la llamada a Chatwoot y su registro. Puede haber salido: revisar la conversación en Chatwoot antes de escribirle. No se reintenta.';
export const FALLO_PROVEEDOR = 'El proveedor respondió «fallido».';

/**
 * Por qué se paró un envío además de los cortes del agente (`detenidaPor`).
 * Lo pendiente sigue pendiente y sale en otro «Enviar» cuando se levante.
 */
export const PARADAS = {
  campana: 'campana',
  plantillaNoAprobada: 'plantilla_no_aprobada',
  plantillaNoEnviable: 'plantilla_no_enviable',
  configuracion: 'configuracion',
  topeDiario: 'tope_diario',
  fueraDeVentana: 'fuera_de_ventana',
  frecuencia: 'frecuencia',
  siguienteLote: 'siguiente_lote',
  fallosSeguidos: 'fallos_seguidos',
  enOtroEnvio: 'en_otro_envio',
  /** el presupuesto de mensajería del mes no da para un mensaje más (prerrequisito 4). */
  presupuesto: 'presupuesto',
  /** la plantilla es de otra bandeja (WABA) que la de campañas. */
  plantillaOtraBandeja: 'plantilla_otra_bandeja',
  /** Chatwoot pidió esperar (429): lo pendiente sigue pendiente y se espera antes de seguir. */
  proveedorSaturado: 'proveedor_saturado',
  /** freno suave: demasiadas conversaciones de la línea esperan respuesta de la IA. */
  frenoIa: 'freno_ia',
} as const;

/**
 * Minutos tras los que un envío reservado y sin confirmar se da por muerto.
 * Un envío a Chatwoot son hasta ~16 llamadas de 15 s como mucho (≈ 4 min): 10 min es
 * holgura de sobra para no cerrar uno que sigue en curso.
 */
export const RESERVA_VENCIDA_MINUTOS = 10;

/** Fallos seguidos del proveedor que paran el lote: algo está mal, no es un destinatario. */
export const FALLOS_SEGUIDOS_PARA_PARAR = 3;

/**
 * Activación del envío real: el símbolo, las opciones y el estado de los
 * prerrequisitos viven en `envio-campanas.ts`. Se reexportan aquí
 * porque las pruebas y otros módulos los importan de este archivo.
 */
export { OPCIONES_ENVIO_CAMPANAS, type OpcionesEnvioCampanas };

/** Lo que devuelve `enviar`. */
export interface ResultadoEnvioCampana {
  /** Aceptados por el proveedor. */
  enviados: number;
  /** Excluidos al reevaluar en el lote (consentimiento, opt-out, control, cita, sin respuesta). */
  excluidos: number;
  /** Rechazados por el proveedor o con error, sin primer nombre o sin confirmar. No se reintentan solos. */
  fallidos: number;
  /**
   * Los que siguen pendientes al terminar esta llamada (leído de la
   * base): por un corte, una persona, el tope, la ventana, la frecuencia, el
   * siguiente lote o porque otro envío los tiene tomados.
   */
  pendientes: number;
  /** Por qué se paró: cortes (`CORTES`) y paradas (`PARADAS`); vacío si terminó. */
  detenidaPor: string[];
  /** si Chatwoot pidió esperar (429), cuánto (ms) según su `Retry-After`; `null` si no lo dijo. */
  esperaMs?: number | null;
}

/** lo que devuelve «Enviar» (`iniciarEnvio`): la campaña queda en marcha en segundo plano. */
export interface InicioEnvioCampana {
  pendientes: number;
  /** Ritmo configurado (`CRM_ENVIO_CAMPANAS_POR_MINUTO`); `null` sin pausa (pruebas). */
  porMinuto: number | null;
  topeDiario: number;
  /** Por qué no empieza ya (fuera de la ventana horaria), o `null`. */
  espera: string | null;
}

/** una vuelta del envío en segundo plano de una campaña. */
export interface VueltaEnvioAutomatico {
  enviados: number;
  terminada: boolean;
  espera: string | null;
  /** Chatwoot pidió esperar (429): el trabajo no vuelve a esta campaña antes de tiempo. */
  saturado?: boolean;
  esperaMs?: number | null;
}

/** lo que queda en «Detener envío» cuando el envío en segundo plano se pausa solo. */
export const PAUSA_POR_FALLOS =
  'Pausa automática: varios mensajes seguidos fallaron en Chatwoot o Meta. Revisa los fallos antes de reanudar.';

/**
 * por qué espera un envío en segundo plano, para la pantalla (`envio_automatico_espera`).
 * Las claves son las de `CORTES` y `PARADAS`.
 */
const TEXTO_ESPERA: Readonly<Record<string, string>> = {
  plataforma: 'El apagado de emergencia de la plataforma está activo: no sale nada hasta que se levante.',
  cuenta: 'El apagado de emergencia de la cuenta está activo: no sale nada hasta que se levante.',
  [`canal:whatsapp`]: 'WhatsApp está pausado en el apagado de emergencia: no sale nada hasta que se levante.',
  campana: 'Envío pausado por una persona: sigue al reanudarlo.',
  plantilla_no_aprobada: 'La plantilla dejó de estar aprobada por Meta: no sale nada hasta que vuelva a estarlo.',
  plantilla_no_enviable: 'La plantilla no se puede enviar tal como está en la línea (variables, encabezado o botones).',
  configuracion: 'Falta configurar el envío en Chatwoot (el usuario que escribe o la línea): no sale nada.',
  tope_diario: 'Llegó al tope de mensajes de hoy para esta campaña: sigue solo el próximo día de envío.',
  fuera_de_ventana: 'Fuera del horario de envío: sigue sola cuando se abra.',
  frecuencia: 'Algunas personas ya recibieron otra campaña hoy: les llega otro día (un contacto comercial por día).',
  fallos_seguidos: PAUSA_POR_FALLOS,
  presupuesto: 'Se alcanzó el límite de mensajes de campaña de este mes; los envíos siguen el mes próximo.',
  plantilla_otra_bandeja: 'La plantilla es de otra línea de WhatsApp que la de las campañas: no sale nada.',
  proveedor_saturado: 'Chatwoot pidió ir más despacio: el envío espera un momento y sigue solo.',
  freno_ia: 'Muchas personas están respondiendo y esperan a la IA: el envío espera a que la IA se ponga al día y sigue solo.',
};

function textoDeEspera(codigo: string): string {
  return TEXTO_ESPERA[codigo] ?? `Detenido (${codigo}).`;
}

/** Paradas que impiden poner en marcha una campaña programada a su hora (las demás las espera el envío). */
const PARADAS_QUE_IMPIDEN_LANZAR: ReadonlySet<string> = new Set([
  CORTES.plataforma,
  CORTES.cuenta,
  CORTES.canal,
  PARADAS.campana,
  PARADAS.plantillaNoAprobada,
  PARADAS.plantillaOtraBandeja,
  PARADAS.fueraDeVentana,
  PARADAS.presupuesto,
]);

/**
 * Lo que devuelve la lista. `segmento` es el del ciclo, o `'guardado'` si la
 * campaña usa un segmento guardado (`segmentoGuardado`). El resto de campos
 * nuevos los describe `CampanaVistaAmpliada`.
 */
export type CampanaVista = CampanaVistaAmpliada;

/** `segmento` en la vista de una campaña que usa un segmento guardado. */
export const SEGMENTO_GUARDADO = 'guardado';

/**
 * Lo que lleva `campanas.segmento` (NOT NULL y con lista cerrada desde la 011)
 * cuando la campaña usa un segmento guardado: un relleno que este código no
 * lee (`campana_publico_guardado`, migración 033). El público sale de
 * `segmento_guardado_id`.
 */
export const SEGMENTO_DE_RELLENO = 'no_asistio';

/**
 * Campañas de remarketing (P5).
 *
 * Dos controles que no se pueden saltar:
 *
 * 1. **Ninguna campaña sale sin aprobación humana**, y quien la aprueba no
 *    puede ser quien la escribió. Revisarse a uno mismo no es revisar, y la
 *    restricción está también en la tabla por si la aplicación falla.
 * 2. **Nadie recibe mensajes comerciales si tiene un control pendiente**
 * **si pidió no recibir mensajes** (modo «no escribirle» o
 *    estado «no contactar»), **si no tiene consentimiento aceptado** en el
 * canal, **si no tiene la autorización comercial vigente**
 * («Sí, acepto» a la plantilla de autorización; la propia plantilla
 *    de autorización sale a quien no ha respondido), **si tiene una cita
 *    próxima**, **si escribió y sigue
 * sin respuesta** (spec de P5 l.23), **si está en una etapa
 *    excluida del pipeline de las asesoras** (por defecto las de compra y
 * asesoría) o **si es un lead que ya es cliente**. Las
 *    exclusiones van encima de cualquier público: segmento del ciclo,
 * segmento por filtros, por pipeline o selección manual. Se calculan
 *    al preparar, para que quien aprueba vea el alcance real, y se vuelven a
 *    calcular por destinatario en cada lote de envío (spec de P5, l.23 y
 *    l.67): entre la aprobación y el envío alguien puede retirar su
 *    consentimiento, agendar, escribir o pasar de etapa.
 *
 * Y uno que es honestidad: **lo que no se envió no queda como enviado**. El
 * envío real va por el puerto de mensajería y solo si el interruptor
 * `CRM_ENVIO_CAMPANAS` está encendido y configurado (lo único que registra
 * `OPCIONES_ENVIO_CAMPANAS`, `envio-campanas.ts`) y el puerto no es el
 * simulador; mientras no, `enviar` lo dice y no toca nada. Un corte del agente
 * o una persona («Detener envío») paran lo que falta. Los precios y las
 * ofertas no frenan nada; lo sensible es un aviso que quien aprueba
 * tiene que marcar como revisado, y al enviar se comprueba que el texto que
 * sale no tenga un aviso que nadie revisó. Si la campaña lleva plantilla
 * solo sale si sigue aprobada por Meta. Un ejemplo ([EJEMPLO]) no sale
 * nunca.
 */

/** Un mensaje automático no tiene «Enviar» ni «Programar envío». */
const AUTOMATICO_NO_SE_ENVIA = 'Un mensaje automático no se envía a mano: lo mandan las reglas del pipeline que lo usan.';

/** El permiso que necesita quien activa una regla que manda WhatsApp (el mismo que «Enviar campaña»). */
const PERMISO_ENVIAR_DESDE_REGLA = 'campana:enviar' as CodigoPermiso;
@Injectable()
export class CasosCampanas {
  private readonly envioInyectado: OpcionesEnvioCampanas | EnvioVivo | null;
  /** El envío de ahora (null: no envía). Vivo: lo que decidió el negocio en este momento. */
  private get envio(): OpcionesEnvioCampanas | null {
    return opcionesVigentes(this.envioInyectado);
  }
  private readonly lectura: LecturaConversaciones;
  private readonly estadoInyectado: EstadoEnvioCampanas | EnvioVivo | null;
  private get estadoEnvio(): EstadoEnvioCampanas | null {
    return estadoVigente(this.estadoInyectado);
  }
  private readonly bajas: CasosBajasCampanas | null;
  /** la foto de Chatwoot, para el freno suave de la IA (conversaciones que esperan su respuesta). */
  private readonly sincronizador: Pick<SincronizadorChatwoot, 'todas'> | null;

  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    private readonly cifrador: Cifrador,
    @Inject(PROVEEDOR_MENSAJERIA) private readonly mensajeria: ProveedorMensajeria,
    @Optional() @Inject(OPCIONES_ENVIO_CAMPANAS) envio?: OpcionesEnvioCampanas | EnvioVivo | null,
    // Solo lectura: etiquetas y última actividad de Chatwoot para los segmentos por filtros.
    @Optional() @Inject(SincronizadorChatwoot) sincronizador?: SincronizadorChatwoot | null,
    // Las pruebas pasan aquí una lectura falsa en vez del sincronizador.
    @Optional() @Inject(LECTURA_CONVERSACIONES_CAMPANAS) lectura?: LecturaConversaciones | null,
    // por qué no envía (apagado o sin configurar), para decirlo.
    @Optional() @Inject(ESTADO_ENVIO_CAMPANAS) estadoEnvio?: EstadoEnvioCampanas | EnvioVivo | null,
    // las bajas por WhatsApp; sin su lectura de Chatwoot activa no se envía.
    @Optional() @Inject(CasosBajasCampanas) bajas?: CasosBajasCampanas | null,
  ) {
    this.envioInyectado = envio ?? null;
    this.lectura = lectura ?? lecturaDesde(sincronizador);
    this.sincronizador = sincronizador ?? null;
    this.estadoInyectado = estadoEnvio ?? null;
    this.bajas = bajas ?? null;
  }

  /** la bandeja de campañas: la del envío encendido o, apagado, la que dice el entorno (`ESTADO_ENVIO_CAMPANAS`). */
  private bandejaCampanas(): string | null {
    return this.envio?.bandeja ?? this.estadoEnvio?.bandeja ?? null;
  }

  async listar(contexto: Contexto, estado?: string, archivadas = false): Promise<{ items: CampanaVista[] }> {
    const cuentaId = exigirCuenta(contexto);
    const consulta = await this.db.query<{
      id: string;
      nombre: string;
      segmento: string;
      mensaje: string;
      estado: string;
      creada_en: Date;
      aprobada_en: Date | null;
      motivo_rechazo: string | null;
      destinatarios: number;
      excluidos_por_control: number;
      enviada_en: Date | null;
      autor: string;
      aprobador: string | null;
      segmento_guardado_id: string | null;
      segmento_guardado_nombre: string | null;
      plantilla_id: string | null;
      plantilla_nombre: string | null;
      plantilla_categoria: CategoriaPlantilla | null;
      plantilla_categoria_meta: CategoriaPlantilla | null;
      plantilla_estado: EstadoPlantilla | null;
      plantilla_cuerpo: string | null;
      plantilla_motivo_meta: string | null;
      plantilla_ejemplos: unknown;
      tipo: TipoCampana;
      exclusion_etapas_propia: boolean;
      archivada: boolean;
      en_curso: boolean;
      etapas_excluidas: string[];
      programada_para: Date | null;
      programada_por_nombre: string | null;
      programacion_resuelta_en: Date | null;
      programacion_motivo: string | null;
    }>(
      `SELECT c.id, c.nombre, c.segmento, c.mensaje, c.estado, c.creada_en, c.aprobada_en,
              c.motivo_rechazo, c.destinatarios, c.excluidos_por_control, c.enviada_en,
              COALESCE(autor.nombre_completo, 'Usuario eliminado') AS autor, aprobador.nombre_completo AS aprobador,
              c.segmento_guardado_id, s.nombre AS segmento_guardado_nombre,
              c.plantilla_id, t.nombre AS plantilla_nombre, t.categoria AS plantilla_categoria,
              t.categoria_meta AS plantilla_categoria_meta, t.estado AS plantilla_estado,
              t.cuerpo AS plantilla_cuerpo, t.motivo_meta AS plantilla_motivo_meta, t.ejemplos AS plantilla_ejemplos,
              c.tipo, c.exclusion_etapas_propia,
              (c.archivada_en IS NOT NULL) AS archivada,
              ${SQL_EN_CURSO} AS en_curso,
              COALESCE((SELECT array_agg(e.etapa_id::text) FROM campanas_etapas_excluidas e WHERE e.campana_id = c.id), '{}') AS etapas_excluidas,
              c.programada_para, programador.nombre_completo AS programada_por_nombre, c.programacion_resuelta_en, c.programacion_motivo
       FROM campanas c
       LEFT JOIN usuarios autor ON autor.id = c.creada_por
       LEFT JOIN usuarios aprobador ON aprobador.id = c.aprobada_por
       LEFT JOIN usuarios programador ON programador.id = c.programada_por
       LEFT JOIN segmentos_campana s ON s.id = c.segmento_guardado_id
       LEFT JOIN plantillas_whatsapp t ON t.id = c.plantilla_id
       WHERE c.cuenta_id = $1 AND ($2::text IS NULL OR c.estado = $2::text)
         AND (c.archivada_en IS NOT NULL) = $3::boolean
       ORDER BY c.creada_en DESC LIMIT 100`,
      [cuentaId, estado ?? null, archivadas],
    );
    const fuera = await this.excluidosPorMotivo(cuentaId, consulta.rows.map(fila => fila.id));
    // Una programada que ya pasó su hora con el envío apagado en este proceso no va a salir: se dice ya.
    const motivoApagado = this.envio ? null : (this.estadoEnvio?.motivo ?? ENVIO_NO_ACTIVO);
    const ahora = this.ahora();

    return {
      items: consulta.rows.map(fila => ({
        id: fila.id,
        nombre: fila.nombre,
        tipo: fila.tipo,
        segmento: fila.segmento_guardado_id ? SEGMENTO_GUARDADO : fila.segmento,
        mensaje: fila.mensaje,
        estado: fila.estado,
        creadaPor: fila.autor,
        creadaEn: fila.creada_en.toISOString(),
        aprobadaPor: fila.aprobador,
        aprobadaEn: fila.aprobada_en ? fila.aprobada_en.toISOString() : null,
        motivoRechazo: fila.motivo_rechazo,
        destinatarios: fila.destinatarios,
        excluidosPorControl: fila.excluidos_por_control,
        enviadaEn: fila.enviada_en ? fila.enviada_en.toISOString() : null,
        segmentoGuardado:
          fila.segmento_guardado_id && fila.segmento_guardado_nombre
            ? { id: fila.segmento_guardado_id, nombre: fila.segmento_guardado_nombre }
            : null,
        plantilla:
          fila.plantilla_id && fila.plantilla_nombre && fila.plantilla_categoria && fila.plantilla_estado
            ? {
                id: fila.plantilla_id,
                nombre: fila.plantilla_nombre,
                categoria: fila.plantilla_categoria,
                categoriaMeta: fila.plantilla_categoria_meta,
                estado: fila.plantilla_estado,
                motivoMeta: fila.plantilla_motivo_meta,
                ejemplos: Array.isArray(fila.plantilla_ejemplos) ? fila.plantilla_ejemplos.map(String) : [],
              }
            : null,
        excluidos: fuera.get(fila.id)?.total ?? 0,
        excluidosPorMotivo: fuera.get(fila.id)?.porMotivo ?? [],
        exclusionEtapasPropia: fila.exclusion_etapas_propia,
        archivada: fila.archivada,
        // Un mensaje automático queda «en marcha» esperando a las reglas: no es un envío que haya que detener.
        enCurso: fila.tipo === 'automatico' ? false : fila.en_curso,
        etapasExcluidas: fila.etapas_excluidas,
        // lo sensible del texto que sale, para quien aprueba.
        avisos: avisosDeTextos(fila.mensaje, fila.plantilla_cuerpo),
        programacion: vistaProgramacion(fila, ahora, motivoApagado),
      })),
    };
  }

  /**
   * Cuántos quedan fuera de cada campaña y por qué, leído de `envios_campana`
   * (lo que se calculó al preparar y lo que se excluyó al enviar). El motivo
   * sale de `motivos_codigos` (033); las filas preparadas antes de la 033 no
   * las tienen y se reconocen por su texto.
   */
  private async excluidosPorMotivo(
    cuentaId: string,
    campanaIds: string[],
  ): Promise<Map<string, { total: number; porMotivo: CampanaVista['excluidosPorMotivo'] }>> {
    const resultado = new Map<string, { total: number; porMotivo: CampanaVista['excluidosPorMotivo'] }>();
    if (campanaIds.length === 0) return resultado;
    const filas = await this.db.query<{ campana_id: string; motivos_codigos: string[] | null; motivo_exclusion: string | null }>(
      `SELECT campana_id, motivos_codigos, motivo_exclusion FROM envios_campana
       WHERE cuenta_id = $1 AND campana_id = ANY($2::uuid[]) AND estado = 'excluido'`,
      [cuentaId, campanaIds],
    );
    const porCampana = new Map<string, ClaveMotivoExclusion[][]>();
    for (const fila of filas.rows) {
      const claves =
        fila.motivos_codigos ??
        CLAVES_MOTIVO_EXCLUSION.filter(clave => (fila.motivo_exclusion ?? '').includes(TEXTO_MOTIVO[clave]));
      porCampana.set(fila.campana_id, [...(porCampana.get(fila.campana_id) ?? []), claves as ClaveMotivoExclusion[]]);
    }
    for (const [campanaId, listas] of porCampana) {
      resultado.set(campanaId, { total: listas.length, porMotivo: contarMotivos(listas) });
    }
    return resultado;
  }

  async crear(contexto: Contexto, cuerpo: unknown): Promise<CampanaVista> {
    const cuentaId = exigirCuenta(contexto);
    const datos = await this.leerCampana(cuentaId, cuerpo);

    const id = randomUUID();
    await this.db.transaccion(async cliente => {
      await cliente.query(
        `INSERT INTO campanas (id, cuenta_id, nombre, segmento, segmento_guardado_id, plantilla_id, mensaje, estado, creada_por,
                               exclusion_etapas_propia, tipo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'borrador',$8,$9,$10)`,
        [
          id,
          cuentaId,
          datos.nombre,
          datos.segmento ?? SEGMENTO_DE_RELLENO,
          datos.segmentoGuardadoId,
          datos.plantillaId,
          datos.mensaje,
          contexto.actor.id,
          datos.etapasExcluidas !== null,
          datos.tipo,
        ],
      );
      for (const etapaId of datos.etapasExcluidas ?? []) {
        await cliente.query(`INSERT INTO campanas_etapas_excluidas (campana_id, etapa_id) VALUES ($1, $2)`, [id, etapaId]);
      }
    });

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'campana_creada',
      recurso: 'campana',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: {
        nombre: datos.nombre,
        tipo: datos.tipo,
        segmento: datos.segmento,
        segmentoGuardadoId: datos.segmentoGuardadoId,
        plantillaId: datos.plantillaId,
        etapasExcluidas: datos.etapasExcluidas,
      },
    });

    return this.obtener(contexto, id);
  }


  /** editar una campaña que aún es borrador (o devuelta). Las demás se duplican, no se tocan. */
  async editar(contexto: Contexto, id: string, cuerpo: unknown): Promise<CampanaVista> {
    const cuentaId = exigirCuenta(contexto);
    const actual = await this.filaDe(cuentaId, id);
    // Un mensaje automático se corrige en cualquier estado (p. ej. cuando Meta rechaza su plantilla): vuelve a borrador y
    // otra persona lo aprueba otra vez. Una campaña, solo en borrador o devuelta.
    const automatico = actual.tipo === 'automatico';
    if (!automatico && actual.estado !== 'borrador' && actual.estado !== 'rechazada') {
      throw new ErrorReglaNegocio('Solo se edita una campaña en borrador. Duplícala para hacer una nueva.');
    }
    const datos = await this.leerCampana(cuentaId, { ...this.objeto(cuerpo), tipo: actual.tipo });
    let quitadas = 0;
    await this.db.transaccion(async cliente => {
      if (automatico) {
        // Lo que esperaba salir con el texto anterior ya no sale; las reglas suman a las personas nuevas cuando vuelva a
        // estar aprobado. Lo ya enviado se queda: una vez por persona y mensaje.
        const r = await cliente.query(`DELETE FROM envios_campana WHERE campana_id = $1 AND estado = 'pendiente' AND reservado_en IS NULL`, [id]);
        quitadas = r.rowCount ?? 0;
        await cliente.query(
          `UPDATE campanas SET envio_automatico_terminado_en = COALESCE(envio_automatico_terminado_en, now()), envio_automatico_espera = NULL
           WHERE id = $1 AND envio_automatico_desde IS NOT NULL`,
          [id],
        );
      }
      await cliente.query(
        `UPDATE campanas SET nombre = $3, segmento = $4, segmento_guardado_id = $5, plantilla_id = $6, mensaje = $7,
                exclusion_etapas_propia = $8, estado = 'borrador', motivo_rechazo = NULL, preparada_en = NULL,
                aprobada_por = NULL, aprobada_en = NULL, avisos_revisados = NULL
         WHERE id = $1 AND cuenta_id = $2`,
        [id, cuentaId, datos.nombre, datos.segmento ?? SEGMENTO_DE_RELLENO, datos.segmentoGuardadoId, datos.plantillaId, datos.mensaje, datos.etapasExcluidas !== null],
      );
      await cliente.query(`DELETE FROM campanas_etapas_excluidas WHERE campana_id = $1`, [id]);
      for (const etapaId of datos.etapasExcluidas ?? []) {
        await cliente.query(`INSERT INTO campanas_etapas_excluidas (campana_id, etapa_id) VALUES ($1, $2)`, [id, etapaId]);
      }
    });
    await this.auditor.registrar({
      cuentaId, actorId: contexto.actor.id, accion: 'campana_editada', recurso: 'campana', recursoId: id,
      solicitudId: contexto.solicitudId, antes: { estado: actual.estado },
      despues: { nombre: datos.nombre, ...(automatico ? { pendientesQuitadas: quitadas } : {}) },
    });
    return this.obtener(contexto, id);
  }

  /** una copia en borrador, a nombre de quien la duplica. Sirve para cualquier estado. */
  async duplicar(contexto: Contexto, id: string): Promise<CampanaVista> {
    const cuentaId = exigirCuenta(contexto);
    const original = await this.filaDe(cuentaId, id);
    const nuevo = randomUUID();
    const nombre = `Copia de ${original.nombre}`.slice(0, 160);
    await this.db.transaccion(async cliente => {
      await cliente.query(
        `INSERT INTO campanas (id, cuenta_id, nombre, segmento, segmento_guardado_id, plantilla_id, mensaje, estado, creada_por,
                               exclusion_etapas_propia, tipo)
         SELECT $3, cuenta_id, $4, segmento, segmento_guardado_id, plantilla_id, mensaje, 'borrador', $5, exclusion_etapas_propia, tipo
           FROM campanas WHERE id = $1 AND cuenta_id = $2`,
        [id, cuentaId, nuevo, nombre, contexto.actor.id],
      );
      await cliente.query(
        `INSERT INTO campanas_etapas_excluidas (campana_id, etapa_id) SELECT $2, etapa_id FROM campanas_etapas_excluidas WHERE campana_id = $1`,
        [id, nuevo],
      );
    });
    await this.auditor.registrar({
      cuentaId, actorId: contexto.actor.id, accion: 'campana_duplicada', recurso: 'campana', recursoId: nuevo,
      solicitudId: contexto.solicitudId, despues: { origen: id },
    });
    return this.obtener(contexto, nuevo);
  }

  /** ocultar de la lista (o volver a mostrar). No borra nada; no se archiva lo que está saliendo ni un borrador. */
  async archivar(contexto: Contexto, id: string, archivar: boolean): Promise<CampanaVista> {
    const cuentaId = exigirCuenta(contexto);
    const actual = await this.filaDe(cuentaId, id);
    if (archivar) {
      if (actual.estado === 'borrador') throw new ErrorReglaNegocio('Un borrador no se archiva: bórralo o envíalo a revisión.');
      if (actual.tipo === 'automatico') await this.exigirSinReglas(cuentaId, actual, 'archivarlo');
      else if (this.estaEnCurso(actual)) throw new ErrorReglaNegocio('Se está enviando ahora. Detén el envío antes de archivarla.');
      if (actual.programada_para && !actual.programacion_resuelta_en) {
        throw new ErrorReglaNegocio('Está programada. Cancela la programación antes de archivarla.');
      }
    }
    await this.db.query(`UPDATE campanas SET archivada_en = CASE WHEN $3::boolean THEN now() ELSE NULL END WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId, archivar]);
    await this.auditor.registrar({
      cuentaId, actorId: contexto.actor.id, accion: archivar ? 'campana_archivada' : 'campana_desarchivada', recurso: 'campana', recursoId: id,
      solicitudId: contexto.solicitudId, antes: { estado: actual.estado },
    });
    return this.obtener(contexto, id);
  }

  /**
   * borrar. Un borrador se borra sin más. Una campaña que ya salió (o aprobada) se borra solo con
   * `confirmar` (pensado para las de prueba): lleva sus envíos, y queda en la auditoría con lo que había.
   */
  async eliminar(contexto: Contexto, id: string, confirmar: boolean): Promise<{ eliminado: true }> {
    const cuentaId = exigirCuenta(contexto);
    const actual = await this.filaDe(cuentaId, id);
    if (actual.tipo === 'automatico') {
      await this.exigirSinReglas(cuentaId, actual, 'borrarlo');
      const saliendo = await this.db.query(`SELECT 1 FROM envios_campana WHERE campana_id = $1 AND estado = 'pendiente' AND reservado_en IS NOT NULL LIMIT 1`, [id]);
      if (saliendo.rows.length > 0) throw new ErrorReglaNegocio('Está saliendo un mensaje ahora mismo. Inténtalo de nuevo en un minuto.');
    } else if (this.estaEnCurso(actual)) throw new ErrorReglaNegocio('Se está enviando ahora. Detén el envío antes de borrarla.');
    const envios = await this.db.query<{ enviados: string; total: string }>(
      `SELECT count(*) FILTER (WHERE estado = 'enviado') AS enviados, count(*) AS total FROM envios_campana WHERE campana_id = $1`,
      [id],
    );
    const enviados = Number(envios.rows[0]?.enviados ?? 0);
    const sale = actual.estado === 'enviada' || actual.estado === 'aprobada' || enviados > 0;
    if (sale && !confirmar) {
      throw new ErrorReglaNegocio('Esta campaña ya tiene envíos o está aprobada. Confirma que quieres borrarla.');
    }
    await this.db.query(`DELETE FROM campanas WHERE id = $1 AND cuenta_id = $2`, [id, cuentaId]);
    await this.auditor.registrar({
      cuentaId, actorId: contexto.actor.id, accion: 'campana_eliminada', recurso: 'campana', recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { nombre: actual.nombre, estado: actual.estado, enviados, totalEnvios: Number(envios.rows[0]?.total ?? 0) },
    });
    return { eliminado: true };
  }

  /** Saliendo ahora: en marcha en segundo plano, sin terminar ni detener. */
  private estaEnCurso(c: Pick<FilaCampana, 'envio_automatico_desde' | 'envio_automatico_terminado_en' | 'envio_detenido_en'>): boolean {
    return Boolean(c.envio_automatico_desde) && !c.envio_automatico_terminado_en && !c.envio_detenido_en;
  }

  /**
   * Prepara el envío: calcula a quién le tocaría y a quién se excluye.
   *
   * Se hace **antes** de aprobar para que quien aprueba vea el alcance real.
   * Aprobar un texto sin saber a cuántas personas va es aprobar a ciegas.
   */
  async preparar(contexto: Contexto, id: string): Promise<{
    destinatarios: number;
    excluidosPorControl: number;
    /** Todos los excluidos, por cualquier motivo (`MOTIVOS_EXCLUSION`). */
    excluidos: number;
    estado: string;
  }> {
    const cuentaId = exigirCuenta(contexto);
    const campana = await this.filaDe(cuentaId, id);
    if (campana.estado !== 'borrador' && campana.estado !== 'en_revision') {
      throw new ErrorReglaNegocio('Solo se prepara una campaña en borrador o en revisión.');
    }
    // Un mensaje automático no tiene lista: pasa a revisión sin calcular a nadie y sin tocar lo ya enviado (que es lo que
    // impide repetirle el mensaje a una persona).
    if (campana.tipo === 'automatico') {
      await this.db.query(
        `UPDATE campanas SET destinatarios = 0, excluidos_por_control = 0, estado = 'en_revision', preparada_en = now() WHERE id = $1`,
        [id],
      );
      await this.auditor.registrar({
        cuentaId, actorId: contexto.actor.id, accion: 'campana_preparada', recurso: 'campana', recursoId: id,
        solicitudId: contexto.solicitudId, despues: { tipo: 'automatico' },
      });
      return { destinatarios: 0, excluidosPorControl: 0, excluidos: 0, estado: 'en_revision' };
    }

    const candidatos = await this.publico(cuentaId, campana);
    const etapas = await etapasExcluidasDe(this.db, cuentaId, { id, exclusion_etapas_propia: campana.exclusion_etapas_propia });
    // la plantilla que saldría decide si se exige la autorización comercial o se pide.
    const modo = modoAutorizacionDe(campana.plantilla_nombre ?? (this.envio?.plantilla.trim() || null));
    const motivos = await calcularExclusiones(this.db, cuentaId, candidatos, etapas, process.env, modo, opcionesExclusionDe(campana));

    let destinatarios = 0;
    let excluidos = 0;
    let excluidosPorControl = 0;
    await this.db.transaccion(async cliente => {
      await cliente.query(`DELETE FROM envios_campana WHERE campana_id = $1`, [id]);
      for (const candidato of candidatos) {
        const claves = motivos.get(clavePersona(candidato)) ?? [];
        if (claves.length > 0) excluidos += 1;
        else destinatarios += 1;
        if (claves.includes('control')) excluidosPorControl += 1;
        // Sin destino del conflicto: hay dos únicos, (campana, cliente) de la
        // 011 y (campana, lead) de la 033.
        await cliente.query(
          `INSERT INTO envios_campana (id, campana_id, cuenta_id, cliente_id, lead_id, estado, motivo_exclusion, motivos_codigos)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT DO NOTHING`,
          [
            randomUUID(),
            id,
            cuentaId,
            candidato.tipo === 'cliente' ? candidato.id : null,
            candidato.tipo === 'lead' ? candidato.id : null,
            claves.length > 0 ? 'excluido' : 'pendiente',
            claves.length > 0 ? textoDeMotivos(claves) : null,
            claves.length > 0 ? claves : null,
          ],
        );
      }
      await cliente.query(
        // `preparada_en`: sin ella, una campaña de segmento guardado no sale del
        // borrador (`campana_guardada_inerte`, 033).
        `UPDATE campanas SET destinatarios = $2, excluidos_por_control = $3, estado = 'en_revision', preparada_en = now()
         WHERE id = $1`,
        [id, destinatarios, excluidosPorControl],
      );
    });

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'campana_preparada',
      recurso: 'campana',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: {
        destinatarios,
        excluidosPorControl,
        excluidos,
        porMotivo: contarMotivos(motivos.values()).map(({ clave, total }) => ({ clave, total })),
        etapasExcluidas: etapas,
      },
    });

    return { destinatarios, excluidosPorControl, excluidos, estado: 'en_revision' };
  }

  /**
   * Aprueba la campaña. Quien la escribió no puede aprobarla.
   *
   * La comprobación está aquí y en la restricción de la tabla: es el control
   * que separa «alguien lo revisó» de «alguien le dio a un botón».
   *
   * si el texto que sale tiene avisos (lo sensible; los precios no dan
   * aviso), solo se aprueba con `avisoRevisado: true` («Lo revisé, apruebo el
   * texto así»). Se guarda qué avisos se revisaron (`avisos_revisados`) y la
   * auditoría dice cuántos y de qué tipo, sin el texto.
   */
  async aprobar(contexto: Contexto, id: string, cuerpo: unknown): Promise<CampanaVista> {
    const cuentaId = exigirCuenta(contexto);
    const campana = await this.filaDe(cuentaId, id);

    if (campana.creada_por === contexto.actor.id) {
      throw new ErrorProhibido('No puedes aprobar una campaña que escribiste tú.');
    }
    if (campana.estado !== 'en_revision') {
      throw new ErrorReglaNegocio('Solo se aprueba una campaña que esté en revisión.');
    }

    const origen = this.objeto(cuerpo);
    const aprueba = origen.aprobar !== false;
    const motivo = typeof origen.motivo === 'string' ? origen.motivo.trim() : '';

    if (!aprueba && (motivo.length < 5 || motivo.length > 300)) {
      throw new ErrorValidacion('Revisa el motivo del rechazo.', [
        { campo: 'motivo', mensaje: 'Entre 5 y 300 caracteres: dile a quien la escribió qué corregir.' },
      ]);
    }
    // lo sensible no impide aprobar, pero hay que decir que se leyó.
    const avisos = avisosDeTextos(campana.mensaje, campana.plantilla_cuerpo);
    if (aprueba && avisos.length > 0 && origen.avisoRevisado !== true) {
      throw new ErrorValidacion(avisoSinMarcar(avisos), [{ campo: 'avisoRevisado', mensaje: `Marca «${TEXTO_AVISO_REVISADO}».` }]);
    }
    const revisados = avisos.length > 0 ? avisos.map(claveAviso) : null;

    await this.db.query(
      aprueba
        ? `UPDATE campanas SET estado = 'aprobada', aprobada_por = $2, aprobada_en = now(), avisos_revisados = $3 WHERE id = $1`
        : `UPDATE campanas SET estado = 'rechazada', motivo_rechazo = $2, aprobada_por = NULL WHERE id = $1`,
      // Rechazar: antes pasaba también el actor como $2 sin usarlo y PostgreSQL no podía tipar el parámetro (42P18):
      // «Rechazar» fallaba siempre. Lo destapó la prueba de; quién rechazó queda en la auditoría.
      aprueba ? [id, contexto.actor.id, revisados] : [id, motivo],
    );

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: aprueba ? 'campana_aprobada' : 'campana_rechazada',
      recurso: 'campana',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { estado: campana.estado },
      despues: {
        estado: aprueba ? 'aprobada' : 'rechazada',
        motivo: aprueba ? null : motivo,
        // que había avisos y que se marcaron como revisados (cuántos, de qué tipo y qué regla; sin el texto).
        avisos: {
          total: avisos.length,
          porTipo: conteoDeAvisos(avisos),
          reglas: avisos.map(claveAviso),
          revisados: aprueba && avisos.length > 0,
        },
      },
    });

    return this.obtener(contexto, id);
  }

  /**
   * Envía una campaña aprobada, si el envío real está activo.
   *
   * Mientras no lo esté (interruptor `CRM_ENVIO_CAMPANAS` apagado o sin
   * configurar: nadie registró `OPCIONES_ENVIO_CAMPANAS`), no toca nada: deja
   * constancia en la auditoría y responde por qué. Hasta este
   * método marcaba a todos los destinatarios como «enviado» sin enviar nada, y
   * el panel decía «enviada a N personas».
   *
   * Con el envío activo, cada lote vuelve a calcular exclusiones y
   * consentimiento por destinatario, y solo queda «enviado» lo que el
   * proveedor aceptó. Lo que falla queda «fallido» con su motivo y no se
   * reintenta solo. En producción cada «Enviar» manda **un lote**, al ritmo
   * configurado y sin pasar del tope diario de la campaña.
   *
   * Se niega, dejando constancia, si el texto que sale tiene un aviso de
   * contenido que nadie marcó como revisado al aprobar (un precio o una
   * oferta ya no frenan), si la fecha no cuadra, si la plantilla ya no está aprobada, si la campaña
   * usa un dato de ejemplo, si el puerto es el simulador, si no hay plantilla,
   * si la plantilla pide variables que no son el primer nombre, si una persona
   * detuvo el envío o si está fuera de la ventana horaria. Si se para a mitad
   * (un corte, una persona, el tope, la ventana), lo que falta sigue pendiente
   * y sale en otro «Enviar» (lo ya enviado no se repite).
   */
  async enviar(contexto: Contexto, id: string): Promise<ResultadoEnvioCampana> {
    const cuentaId = exigirCuenta(contexto);
    const campana = await this.filaDe(cuentaId, id);
    if (campana.tipo === 'automatico') throw new ErrorReglaNegocio(AUTOMATICO_NO_SE_ENVIA);
    if (campana.estado !== 'aprobada') {
      throw new ErrorReglaNegocio('Esta campaña no está aprobada: una persona tiene que aprobarla antes de enviarla.');
    }

    const negarse = async (accion: string, motivo: string): Promise<never> => {
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion,
        recurso: 'campana',
        recursoId: id,
        solicitudId: contexto.solicitudId,
        despues: { motivo },
      });
      throw new ErrorReglaNegocio(motivo);
    };

    // las comprobaciones viven en `bloqueoDeEnvio`, compartidas con el envío en segundo plano.
    const bloqueo = this.bloqueoDeEnvio(campana, { ventana: true });
    if ('accion' in bloqueo) return negarse(bloqueo.accion, bloqueo.motivo);
    const { plantilla } = bloqueo;

    // «Enviar lote» por la API: uno detrás de otro, como siempre; los mensajes en paralelo son del envío en segundo plano.
    const resultado = await this.despachar(cuentaId, id, campana, { ...bloqueo.envio, enParalelo: 1 }, plantilla, {
      actorId: contexto.actor.id,
      solicitudId: contexto.solicitudId,
    });

    // Lo que queda pendiente se lee de la base: incluye lo que otro proceso
    // tenga tomado ahora mismo y lo que se dejó para mañana.
    const quedan = await this.db.query<{ pendientes: number; enviados: number }>(
      `SELECT count(*) FILTER (WHERE estado = 'pendiente')::int AS pendientes,
              count(*) FILTER (WHERE estado = 'enviado')::int AS enviados
       FROM envios_campana WHERE campana_id = $1 AND cuenta_id = $2`,
      [id, cuentaId],
    );
    const pendientes = quedan.rows[0]?.pendientes ?? 0;
    const enviadosTotal = quedan.rows[0]?.enviados ?? 0;
    resultado.pendientes = pendientes;
    if (pendientes > 0 && resultado.detenidaPor.length === 0) resultado.detenidaPor.push(PARADAS.enOtroEnvio);

    if (resultado.detenidaPor.length > 0) {
      const porCorte = resultado.detenidaPor.some(motivo => (Object.values(CORTES) as string[]).includes(motivo));
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: porCorte ? 'campana_detenida_por_corte' : 'campana_envio_parcial',
        recurso: 'campana',
        recursoId: id,
        solicitudId: contexto.solicitudId,
        despues: { ...resultado },
      });
      return resultado;
    }

    // «Enviada» cuando ya no queda nadie pendiente y le llegó a alguien. Si
    // todo falló, sigue aprobada y los fallidos quedan a la vista para que una
    // persona decida.
    if (enviadosTotal > 0) {
      await this.db.query(
        `UPDATE campanas SET estado = 'enviada', enviada_en = now() WHERE id = $1 AND estado = 'aprobada'`,
        [id],
      );
    }

    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: resultado.enviados > 0 ? 'campana_enviada' : 'campana_sin_envios',
      recurso: 'campana',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { ...resultado },
    });
    return resultado;
  }

  /**
   * Lo que impide enviar una campaña aprobada, en el orden de siempre (
   * antes vivía dentro de `enviar`; ahora lo usan también «Enviar» en segundo
   * plano y cada vuelta del trabajo): un aviso de contenido que nadie revisó
   * al aprobar, una fecha incoherente, la plantilla no aprobada, un dato de ejemplo, el envío apagado
   * o sin configurar, la plantilla de otra bandeja, el simulador, sin lectura
   * de bajas, sin plantilla, variables no permitidas, una persona que la detuvo
   * y (con `ventana`) fuera de la ventana horaria. Devuelve la acción de
   * auditoría y el motivo, o la plantilla y las opciones con las que sale.
   */
  private bloqueoDeEnvio(
    campana: FilaCampana,
    opciones: { ventana: boolean },
  ): { accion: string; motivo: string } | { plantilla: string; envio: OpcionesEnvioCampanas } {
    const bloqueo = (accion: string, motivo: string) => ({ accion, motivo });
    // los precios no frenan. Lo sensible del texto aprobado y del cuerpo de la plantilla que de verdad sale,
    // solo si quien aprobó lo marcó como revisado: un aviso que no está en `avisos_revisados` (el cuerpo cambió
    // después, o se aprobó antes de) no lo revisó nadie.
    const revisados = new Set(campana.avisos_revisados ?? []);
    const sinRevisar = avisosDeTextos(campana.mensaje, campana.plantilla_cuerpo).filter(a => !revisados.has(claveAviso(a)));
    if (sinRevisar.length > 0) return bloqueo('campana_aviso_sin_revisar', avisoSinRevisar(sinRevisar));
    // R3 F-CW-CAMP (F-18): la fecha del texto que sale, contada desde hoy: una fecha vieja o mal escrita no sale.
    // Con plantilla, el texto de la campaña es su cuerpo: cada motivo se dice una vez.
    const fechas = [
      ...new Map(
        [...fechasIncoherentes(campana.mensaje, this.ahora()), ...fechasIncoherentes(campana.plantilla_cuerpo, this.ahora())].map(f => [f.motivo, f]),
      ).values(),
    ];
    if (fechas.length > 0) return bloqueo('campana_fecha_incoherente', campanaConFechaIncoherente(fechas));
    // «una campaña solo usa plantillas aprobadas». Se mira aquí y no
    // solo al crear: Meta puede pausar o deshabilitar una plantilla después.
    if (campana.plantilla_id && campana.plantilla_estado !== 'aprobada') {
      return bloqueo('campana_plantilla_no_aprobada', PLANTILLA_NO_APROBADA);
    }
    // un ejemplo no sale nunca, esté como esté el interruptor.
    if (campanaDeEjemplo(campana)) return bloqueo('campana_ejemplo_no_sale', EJEMPLO_NO_SE_ENVIA);
    if (!this.envio) return bloqueo('campana_envio_no_activo', this.estadoEnvio?.motivo ?? ENVIO_NO_ACTIVO);
    // la plantilla sale por su bandeja; si no es la de campañas, no sale.
    if (campana.plantilla_bandeja && this.envio.bandeja && campana.plantilla_bandeja !== this.envio.bandeja) {
      return bloqueo('campana_plantilla_otra_bandeja', plantillaDeOtraBandeja(campana.plantilla_nombre ?? '', campana.plantilla_bandeja, this.envio.bandeja));
    }
    if (this.esSimulador()) return bloqueo('campana_envio_simulado', PROVEEDOR_SIMULADO);
    // sin leer Chatwoot el CRM no ve quién pidió la baja por WhatsApp (prerrequisito 6).
    // mientras la lectura arranca sigue sin salir nada, pero la espera se dice en neutro.
    if (this.bajas && !this.bajas.lecturaActiva()) {
      return bloqueo('campana_sin_lectura_de_bajas', this.bajas.lecturaConectando() ? CONECTANDO_CHATWOOT : SIN_LECTURA_DE_BAJAS);
    }
    const plantilla = campana.plantilla_nombre ?? (this.envio.plantilla.trim() || null);
    if (!plantilla) return bloqueo('campana_sin_plantilla', CAMPANA_SIN_PLANTILLA);
    const noPermitidas = variablesNoPermitidas(campana.plantilla_cuerpo);
    if (noPermitidas.length > 0) return bloqueo('campana_variables_no_permitidas', variablesNoPermitidasTexto(noPermitidas));
    if (campana.envio_detenido_en) return bloqueo('campana_envio_detenido', ENVIO_DETENIDO_POR_PERSONA);
    if (opciones.ventana && this.envio.ventanaLegal) {
      const fuera = fueraDeVentana(this.ahora());
      if (fuera) return bloqueo('campana_fuera_de_ventana', fuera);
    }
    return { plantilla, envio: this.envio };
  }

  //*************************************************//
  //****: envío completo en segundo plano ****//
  //*************************************************//

  /**
   * ¿Puede encenderse el envío sin reiniciar? Solo con el registro vivo (el de `app.module.ts`) y sin el freno del
   * servidor: entonces el trabajo se programa aunque esté apagado y cada vuelta mira si el negocio lo encendió.
   */
  envioEncendible(): boolean {
    const vivo = this.envioInyectado;
    return esEnvioVivo(vivo) && estadoDelInterruptor('envio_campanas', vivo[ENVIO_VIVO]).origen !== 'freno';
  }

  /** ¿Está el envío real activo en este proceso (`CRM_ENVIO_CAMPANAS` encendido y configurado)? Sin él, el trabajo no manda nada. */
  envioActivo(): boolean {
    return this.envio !== null;
  }

  /** Pausa entre mensajes (ritmo `CRM_ENVIO_CAMPANAS_POR_MINUTO`), para que el trabajo espere lo mismo entre una vuelta y la siguiente. */
  ritmoMs(): number {
    return Math.max(0, this.envio?.intervaloMs ?? 0);
  }

  /**
   * «Enviar»: pone en marcha el envío completo de una campaña aprobada.
   * No manda nada aquí: lo pendiente sale en segundo plano (`TrabajoEnvioCampanas`),
   * con el ritmo, el tope diario por campaña (sigue solo al día siguiente), la
   * ventana horaria y las paradas de siempre, y cada destinatario se vuelve a
   * revisar justo antes de su mensaje (`enviarUno`). Se niega, dejando
   * constancia, por lo mismo que `enviar` salvo la ventana horaria: fuera de
   * ella queda en marcha y empieza cuando se abra. La aprobación sigue siendo de
   * otra persona (`aprobar`).
   */
  async iniciarEnvio(contexto: Contexto, id: string): Promise<InicioEnvioCampana> {
    const cuentaId = exigirCuenta(contexto);
    const campana = await this.filaDe(cuentaId, id);
    if (campana.tipo === 'automatico') throw new ErrorReglaNegocio(AUTOMATICO_NO_SE_ENVIA);
    if (campana.estado !== 'aprobada') throw new ErrorReglaNegocio('Esta campaña no está aprobada: una persona tiene que aprobarla antes de enviarla.');
    if (campana.envio_automatico_desde && !campana.envio_automatico_terminado_en) {
      throw new ErrorReglaNegocio('Esta campaña ya se está enviando. Para pararla, «Pausar envío».');
    }
    const bloqueo = this.bloqueoDeEnvio(campana, { ventana: false });
    if ('accion' in bloqueo) {
      await this.auditor.registrar({
        cuentaId,
        actorId: contexto.actor.id,
        accion: bloqueo.accion,
        recurso: 'campana',
        recursoId: id,
        solicitudId: contexto.solicitudId,
        despues: { motivo: bloqueo.motivo, modo: 'segundo_plano' },
      });
      throw new ErrorReglaNegocio(bloqueo.motivo);
    }
    const pendientes = await this.pendientesDe(cuentaId, id);
    if (pendientes === 0) throw new ErrorReglaNegocio('En esta campaña no queda nadie pendiente de envío.');

    const espera = bloqueo.envio.ventanaLegal ? fueraDeVentana(this.ahora()) : null;
    // Enviarla ahora reemplaza la programación que tuviera: no sale dos veces.
    if (!(await this.ponerEnMarcha(cuentaId, id, contexto.actor.id, espera, true))) {
      throw new ErrorReglaNegocio('Esta campaña ya se está enviando. Para pararla, «Pausar envío».');
    }

    const porMinuto = this.ritmoMs() > 0 ? Math.round(60_000 / this.ritmoMs()) : null;
    const topeDiario = bloqueo.envio.topeDiario ?? TOPE_DIARIO_POR_DEFECTO;
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'campana_envio_automatico_iniciado',
      recurso: 'campana',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      despues: { pendientes, porMinuto, topeDiario, fueraDeVentana: espera !== null },
    });
    return { pendientes, porMinuto, topeDiario, espera };
  }

  /**
   * Deja la campaña en marcha en segundo plano (una sola sentencia: si ya está en marcha, no hace nada y devuelve
   * `false`). Con `quitarProgramacion`, la programación que tuviera deja de existir (se envió a mano).
   */
  private async ponerEnMarcha(cuentaId: string, id: string, por: string, espera: string | null, quitarProgramacion: boolean): Promise<boolean> {
    const marcada = await this.db.query<{ id: string }>(
      `UPDATE campanas
       SET envio_automatico_desde = $3, envio_automatico_por = $4, envio_automatico_terminado_en = NULL,
           envio_automatico_espera = $5, envio_automatico_revisado_en = NULL,
           envio_automatico_tomado_hasta = NULL, envio_automatico_tomado_por = NULL
           ${quitarProgramacion ? ', programada_para = NULL, programada_por = NULL, programada_en = NULL, programacion_resuelta_en = NULL, programacion_motivo = NULL' : ''}
       WHERE id = $1 AND cuenta_id = $2 AND estado = 'aprobada'
         AND (envio_automatico_desde IS NULL OR envio_automatico_terminado_en IS NOT NULL)
       RETURNING id`,
      [id, cuentaId, this.ahora(), por, espera ? espera.slice(0, 400) : null],
    );
    return marcada.rows.length > 0;
  }

  //*************************************************//
  //****  Envío programado (170)                 ****//
  //*************************************************//

  /**
   * «Programar envío»: la campaña aprobada sale sola el día y la hora elegidos (hora de Colombia), puesta en marcha
   * por `TrabajoEnvioCampanas` con las reglas de siempre. Cambiar la fecha es volver a programar. La hora tiene que
   * caer en el horario de envío. Mismo permiso que «Enviar campaña» (`campana:enviar`).
   */
  async programar(contexto: Contexto, id: string, cuerpo: unknown): Promise<CampanaVista> {
    const cuentaId = exigirCuenta(contexto);
    const campana = await this.filaDe(cuentaId, id);
    if (campana.tipo === 'automatico') throw new ErrorReglaNegocio(AUTOMATICO_NO_SE_ENVIA);
    if (campana.estado !== 'aprobada') throw new ErrorReglaNegocio('Solo se programa una campaña aprobada por otra persona.');
    if (campana.archivada_en) throw new ErrorReglaNegocio('Está archivada: quítala de archivadas para programarla.');
    if (campana.envio_automatico_desde && !campana.envio_automatico_terminado_en) {
      throw new ErrorReglaNegocio('Esta campaña ya se está enviando. Para pararla, «Pausar envío».');
    }
    const para = leerProgramacion(cuerpo, this.ahora(), this.envio?.ventanaLegal ?? true);
    if ((await this.pendientesDe(cuentaId, id)) === 0) throw new ErrorReglaNegocio('En esta campaña no queda nadie pendiente de envío.');
    const antes = campana.programada_para && !campana.programacion_resuelta_en ? new Date(campana.programada_para).toISOString() : null;
    await this.db.query(
      `UPDATE campanas SET programada_para = $3, programada_por = $4, programada_en = $5,
              programacion_resuelta_en = NULL, programacion_motivo = NULL
       WHERE id = $1 AND cuenta_id = $2 AND estado = 'aprobada'`,
      [id, cuentaId, para, contexto.actor.id, this.ahora()],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: antes ? 'campana_programacion_cambiada' : 'campana_programada',
      recurso: 'campana',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: antes ? { para: antes } : undefined,
      despues: { para: para.toISOString() },
    });
    return this.obtener(contexto, id);
  }

  /** «Cancelar programación»: antes de su hora. No envía nada (`campana:administrar`, como «Pausar envío»). */
  async cancelarProgramacion(contexto: Contexto, id: string): Promise<CampanaVista> {
    const cuentaId = exigirCuenta(contexto);
    const campana = await this.filaDe(cuentaId, id);
    if (!campana.programada_para || campana.programacion_resuelta_en) throw new ErrorReglaNegocio('Esta campaña no está programada.');
    const cancelada = await this.db.query<{ id: string }>(
      `UPDATE campanas SET programada_para = NULL, programada_por = NULL, programada_en = NULL
       WHERE id = $1 AND cuenta_id = $2 AND programada_para IS NOT NULL AND programacion_resuelta_en IS NULL
       RETURNING id`,
      [id, cuentaId],
    );
    if (cancelada.rows.length === 0) throw new ErrorReglaNegocio('Ya llegó su hora: si se está enviando, usa «Pausar envío».');
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'campana_programacion_cancelada',
      recurso: 'campana',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { para: new Date(campana.programada_para).toISOString() },
    });
    return this.obtener(contexto, id);
  }

  /**
   * Las campañas cuya hora llegó, de todas las cuentas (lo llama `TrabajoEnvioCampanas` en cada vuelta). Cada una se
   * toma una sola vez (una sentencia: dos réplicas no la toman las dos) y, a su hora, o se pone en marcha a nombre de
   * quien la programó, o no sale y queda el motivo: la plantilla ya no está aprobada, el envío está apagado, el
   * apagado de emergencia (plataforma, cuenta o WhatsApp) está activo, fuera del horario, el límite del mes, la
   * pausa de la campaña o pasó el margen (`MARGEN_PROGRAMADA_MS`). Devuelve cuántas se pusieron en marcha.
   */
  async lanzarProgramadas(): Promise<number> {
    if (!this.envio) return 0;
    const ahora = this.ahora();
    const vencidas = await this.db.query<{ id: string; cuenta_id: string }>(
      `SELECT id, cuenta_id FROM campanas
       WHERE programada_para IS NOT NULL AND programacion_resuelta_en IS NULL AND programada_para <= $1 AND NOT es_demo
       ORDER BY programada_para, id
       LIMIT ${PROGRAMADAS_POR_VUELTA}`,
      [ahora],
    );
    let lanzadas = 0;
    for (const { id, cuenta_id: cuentaId } of vencidas.rows) {
      const tomada = await this.db.query<{ id: string }>(
        `UPDATE campanas SET programacion_resuelta_en = $2 WHERE id = $1 AND programacion_resuelta_en IS NULL AND programada_para IS NOT NULL RETURNING id`,
        [id, ahora],
      );
      if (tomada.rows.length === 0) continue;
      const solicitudId = randomUUID();
      let campana: FilaCampana;
      try {
        campana = await this.filaDe(cuentaId, id);
      } catch {
        continue;
      }
      const motivo = await this.motivoParaNoLanzar(cuentaId, campana, ahora, solicitudId);
      const lanzada = motivo === null && campana.programada_por ? await this.ponerEnMarcha(cuentaId, id, campana.programada_por, null, false) : false;
      const motivoFinal = lanzada ? null : (motivo ?? NO_SALIO_YA_EN_MARCHA);
      if (motivoFinal) await this.db.query(`UPDATE campanas SET programacion_motivo = $2 WHERE id = $1`, [id, motivoFinal]);
      else lanzadas += 1;
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: lanzada ? 'campana_programada_en_marcha' : 'campana_programada_no_salio',
        recurso: 'campana',
        recursoId: id,
        solicitudId,
        despues: {
          para: campana.programada_para ? new Date(campana.programada_para).toISOString() : null,
          programadaPor: campana.programada_por ?? null,
          motivo: motivoFinal,
        },
      });
    }
    return lanzadas;
  }

  /**
   * Por qué una campaña programada no sale a su hora, o `null` si sale. Lo mismo que frena «Enviar campaña»
   * (`bloqueoDeEnvio`, con la ventana) y las paradas que no se arreglan solas (cortes, pausa, plantilla, ventana,
   * límite del mes). El tope de hoy y el freno de la IA no impiden empezar: el envío en segundo plano los espera.
   */
  private async motivoParaNoLanzar(cuentaId: string, campana: FilaCampana, ahora: Date, solicitudId: string): Promise<string | null> {
    if (campana.estado !== 'aprobada') return NO_SALIO_SIN_APROBAR;
    if (!campana.programada_por) return NO_SALIO_SIN_PERSONA;
    if (campana.programada_para && ahora.getTime() - new Date(campana.programada_para).getTime() > MARGEN_PROGRAMADA_MS) return NO_SALIO_ATRASADA;
    if (campana.envio_automatico_desde && !campana.envio_automatico_terminado_en) return NO_SALIO_YA_EN_MARCHA;
    const bloqueo = this.bloqueoDeEnvio(campana, { ventana: true });
    if ('accion' in bloqueo) return noSalio(bloqueo.motivo);
    const paradas = await this.paradas(cuentaId, campana.id, inicioDelDiaBogota(ahora), bloqueo.envio, { actorId: null, solicitudId });
    const impiden = paradas.filter(codigo => PARADAS_QUE_IMPIDEN_LANZAR.has(codigo));
    if (impiden.length > 0) return noSalio(impiden.map(textoDeEspera).join(' '));
    if ((await this.pendientesDe(cuentaId, campana.id)) === 0) return NO_SALIO_SIN_PENDIENTES;
    return null;
  }

  /**
   * Una vuelta del envío en segundo plano de UNA campaña (la llama
   * `TrabajoEnvioCampanas`, que ya tomó su turno). Manda como mucho lo que cabe
   * en un lote de 45 s al ritmo configurado, con `despachar` (la misma reserva
   * de una sola sentencia, las mismas paradas antes de cada mensaje y las
   * mismas exclusiones por destinatario que «Enviar lote»). Nunca lanza por una
   * regla: deja escrito por qué espera. Al no quedar nadie pendiente, la
   * campaña termina («enviada» si le llegó a alguien).
   */
  async avanzarEnvioAutomatico(cuentaId: string, id: string): Promise<VueltaEnvioAutomatico> {
    let campana: FilaCampana;
    try {
      campana = await this.filaDe(cuentaId, id);
    } catch {
      return { enviados: 0, terminada: true, espera: null };
    }
    if (campana.estado !== 'aprobada' || !campana.envio_automatico_desde || campana.envio_automatico_terminado_en) {
      return { enviados: 0, terminada: true, espera: null };
    }
    const quien = { actorId: null, solicitudId: randomUUID() };
    if (campana.envio_detenido_en) return this.anotarEspera(cuentaId, campana, [PARADAS.campana], null);

    const bloqueo = this.bloqueoDeEnvio(campana, { ventana: true });
    if ('accion' in bloqueo) return this.anotarEspera(cuentaId, campana, [], bloqueo.motivo);

    // Lo que cabe en el plazo de un lote (45 s) al ritmo configurado: el ritmo manda, no el lote de «Enviar lote».
    const ritmo = Math.max(0, bloqueo.envio.intervaloMs ?? 0);
    const tamano = ritmo > 0 ? Math.max(1, Math.min(600, Math.floor(45_000 / ritmo))) : 600;
    const resultado = await this.despachar(cuentaId, id, campana, { ...bloqueo.envio, tamanoLote: tamano, lotesPorEnvio: 1 }, bloqueo.plantilla, quien);
    const pendientes = await this.pendientesDe(cuentaId, id);

    if (resultado.enviados + resultado.excluidos + resultado.fallidos > 0) {
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'campana_envio_automatico_lote',
        recurso: 'campana',
        recursoId: id,
        solicitudId: quien.solicitudId,
        despues: { ...resultado, pendientes },
      });
    }

    // Un mensaje automático (o una campaña que usa una regla) no se cierra: espera a la próxima persona que sume la regla.
    if (pendientes === 0 && (campana.tipo === 'automatico' || (await this.usadaPorReglas(cuentaId, id)))) {
      if (campana.envio_automatico_espera) await this.db.query(`UPDATE campanas SET envio_automatico_espera = NULL WHERE id = $1`, [id]);
      return { enviados: resultado.enviados, terminada: false, espera: null };
    }
    if (pendientes === 0) {
      const enviados = (
        await this.db.query<{ total: number }>(`SELECT count(*)::int AS total FROM envios_campana WHERE campana_id = $1 AND estado = 'enviado'`, [id])
      ).rows[0]?.total ?? 0;
      await this.db.query(
        `UPDATE campanas SET envio_automatico_terminado_en = $2, envio_automatico_espera = NULL, envio_automatico_revisado_en = $2,
                estado = CASE WHEN $3::int > 0 AND estado = 'aprobada' THEN 'enviada' ELSE estado END,
                enviada_en = CASE WHEN $3::int > 0 AND estado = 'aprobada' THEN now() ELSE enviada_en END
         WHERE id = $1 AND estado = 'aprobada'`,
        [id, this.ahora(), enviados],
      );
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: enviados > 0 ? 'campana_envio_automatico_terminado' : 'campana_sin_envios',
        recurso: 'campana',
        recursoId: id,
        solicitudId: quien.solicitudId,
        despues: { enviados, iniciadaPor: campana.envio_automatico_por ?? null },
      });
      return { enviados: resultado.enviados, terminada: true, espera: null };
    }

    // Varios fallos seguidos del proveedor: algo está mal con la campaña, no con una persona. Se pausa sola, con
    // constancia, para que nadie siga quemando la lista sin mirar (en «Enviar lote» lo decidía la persona que pulsaba).
    if (resultado.detenidaPor.includes(PARADAS.fallosSeguidos)) {
      await this.db.query(
        `UPDATE campanas SET envio_detenido_en = now(), envio_detenido_por = envio_automatico_por, envio_motivo_detencion = $2
         WHERE id = $1 AND envio_detenido_en IS NULL`,
        [id, PAUSA_POR_FALLOS],
      );
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'campana_envio_automatico_pausado_por_fallos',
        recurso: 'campana',
        recursoId: id,
        solicitudId: quien.solicitudId,
        despues: { motivo: PAUSA_POR_FALLOS },
      });
    }
    let esperas = resultado.detenidaPor.filter(codigo => codigo !== PARADAS.siguienteLote && codigo !== PARADAS.enOtroEnvio);
    // Con varios en curso, el último que topó con el tope (o con otra parada) no la dejó dicha: se mira una vez aquí.
    if (esperas.length === 0 && !resultado.detenidaPor.includes(PARADAS.siguienteLote)) {
      esperas = await this.paradas(cuentaId, id, inicioDelDiaBogota(this.ahora()), bloqueo.envio, quien);
    }
    const vuelta = await this.anotarEspera(cuentaId, campana, esperas, null);
    const saturado = resultado.detenidaPor.includes(PARADAS.proveedorSaturado);
    return { ...vuelta, enviados: resultado.enviados, saturado, esperaMs: saturado ? (resultado.esperaMs ?? null) : null };
  }

  //*************************************************//
  //****  Destinatarias que suma una regla (180)  ****//
  //*************************************************//

  /**
   * Lo que impide hoy que un mensaje automático sirva para una regla del pipeline («Mandarle un WhatsApp»), en palabras;
   * `null` si sirve. Tiene que ser un mensaje automático (no una campaña con su lista), aprobado por otra persona, sin
   * archivar, con su plantilla aprobada por Meta, y pasar las mismas comprobaciones que «Enviar» (`bloqueoDeEnvio`), sin
   * la ventana horaria: fuera de horario la persona queda pendiente y sale cuando se abre.
   */
  async motivoParaRegla(cuentaId: string, id: string): Promise<string | null> {
    let campana: FilaCampana;
    try {
      campana = await this.filaDe(cuentaId, id);
    } catch (error) {
      return error instanceof ErrorNoEncontrado ? 'El mensaje automático ya no existe: elige otro.' : (error as Error).message;
    }
    const nombre = `«${campana.nombre}»`;
    if (campana.tipo !== 'automatico') return `${nombre} es una campaña con su propia lista, no un mensaje automático: crea uno en Campañas.`;
    if (campana.archivada_en) return `El mensaje automático ${nombre} está archivado.`;
    if (campana.estado === 'rechazada') return `El mensaje automático ${nombre} fue devuelto: corrígelo en Campañas.`;
    if (campana.estado !== 'aprobada') return `Falta que otra persona apruebe el mensaje automático ${nombre} en Campañas.`;
    if (!campana.plantilla_id) return `El mensaje automático ${nombre} no tiene plantilla de WhatsApp.`;
    if (campana.plantilla_estado !== 'aprobada') {
      return `El mensaje automático ${nombre} no puede salir: ${estadoMetaEnPalabras(campana.plantilla_estado as EstadoPlantilla | 'inactiva', campana.plantilla_motivo_meta)}.`;
    }
    const bloqueo = this.bloqueoDeEnvio(campana, { ventana: false });
    return 'accion' in bloqueo ? bloqueo.motivo : null;
  }

  /**
   * Una regla del pipeline suma a una persona como destinataria de esta campaña y la deja en marcha. No manda nada
   * aquí: sale en segundo plano (`TrabajoEnvioCampanas` → `despachar` → `enviarUno`) con TODAS las reglas de las
   * campañas: autorización comercial y consentimiento, bajas, exclusiones por etapa, cita próxima y «ya gestionado»,
   * horario de envío, tope diario, un contacto comercial por día, freno de la IA, presupuesto, plantilla aprobada,
   * «Pausar envío» y los cortes del agente. Una sola vez por campaña y persona (`envio_unico` / `envio_unico_lead`):
   * si ya estaba, `ya_estaba` y no se repite. Queda en la auditoría con la regla que la sumó.
   */
  async encolarDesdeRegla(datos: {
    cuentaId: string;
    campanaId: string;
    persona: { tipo: 'lead' | 'cliente'; id: string };
    disparadorId: string;
    /** Quien activó la regla: queda como quien puso la campaña en marcha. */
    porUsuarioId: string | null;
  }): Promise<{ resultado: 'encolado' | 'ya_estaba' } | { resultado: 'no'; motivo: string }> {
    const motivo = await this.motivoParaRegla(datos.cuentaId, datos.campanaId);
    if (motivo) return { resultado: 'no', motivo };
    // Quien activó la regla tiene que seguir activo y poder enviar campañas cada vez que la regla actúa.
    if (!(await this.puedeEnviarCampanas(datos.porUsuarioId))) {
      return { resultado: 'no', motivo: 'Quien activó esta regla ya no puede enviar campañas: que la vuelva a guardar alguien que sí pueda.' };
    }
    const tabla = datos.persona.tipo === 'lead' ? 'leads' : 'clientes';
    const persona = await this.db.query<{ es_demo: boolean }>(`SELECT es_demo FROM ${tabla} WHERE id = $1 AND cuenta_id = $2`, [datos.persona.id, datos.cuentaId]);
    if (!persona.rows[0]) return { resultado: 'no', motivo: 'No encontramos a esa persona en el CRM.' };
    if (persona.rows[0].es_demo) return { resultado: 'no', motivo: 'Es una persona de demostración: no se le escribe.' };
    const insertado = await this.db.query(
      `INSERT INTO envios_campana (id, campana_id, cuenta_id, cliente_id, lead_id, estado, por_disparador)
       VALUES ($1, $2, $3, $4, $5, 'pendiente', $6)
       ON CONFLICT DO NOTHING`,
      [
        randomUUID(),
        datos.campanaId,
        datos.cuentaId,
        datos.persona.tipo === 'cliente' ? datos.persona.id : null,
        datos.persona.tipo === 'lead' ? datos.persona.id : null,
        datos.disparadorId,
      ],
    );
    if ((insertado.rowCount ?? 0) === 0) {
      // Ya estaba en la campaña: se dice en qué quedó (enviado, pendiente o fuera y por qué).
      const previo = await this.db.query<{ estado: string; motivo_exclusion: string | null }>(
        `SELECT estado, motivo_exclusion FROM envios_campana WHERE campana_id = $1 AND ${datos.persona.tipo === 'lead' ? 'lead_id' : 'cliente_id'} = $2`,
        [datos.campanaId, datos.persona.id],
      );
      const f = previo.rows[0];
      if (f?.estado === 'excluido') return { resultado: 'no', motivo: `No se le envía: ${f.motivo_exclusion ?? 'no cumple las reglas de envío.'}` };
      return { resultado: 'ya_estaba' };
    }
    const por = datos.porUsuarioId!;
    const espera = this.envio?.ventanaLegal ? fueraDeVentana(this.ahora()) : null;
    // Si ya estaba en marcha, sigue igual; si no (o había terminado), se pone en marcha con la persona pendiente.
    const enMarcha = await this.db.query(
      `SELECT 1 FROM campanas WHERE id = $1 AND estado = 'aprobada' AND envio_automatico_desde IS NOT NULL AND envio_automatico_terminado_en IS NULL`,
      [datos.campanaId],
    );
    if (enMarcha.rows.length === 0 && !(await this.ponerEnMarcha(datos.cuentaId, datos.campanaId, por, espera, false))) {
      // Se cerró o dejó de estar aprobada entre medias: la persona no se queda pendiente para siempre.
      await this.db.query(`DELETE FROM envios_campana WHERE campana_id = $1 AND por_disparador = $2 AND estado = 'pendiente' AND reservado_en IS NULL AND ${datos.persona.tipo === 'lead' ? 'lead_id' : 'cliente_id'} = $3`, [datos.campanaId, datos.disparadorId, datos.persona.id]);
      return { resultado: 'no', motivo: 'El mensaje automático dejó de estar disponible: elige otro en la regla.' };
    }
    await this.auditor.registrar({
      cuentaId: datos.cuentaId,
      actorId: null,
      accion: 'campana_destinataria_por_regla',
      recurso: datos.persona.tipo,
      recursoId: datos.persona.id,
      solicitudId: randomUUID(),
      despues: { campanaId: datos.campanaId, disparadorId: datos.disparadorId },
    });
    return { resultado: 'encolado' };
  }

  /**
   * Pausar, cambiar o borrar una regla: lo que había sumado y todavía no salió deja de salir (nunca lo ya tomado por el
   * envío). Devuelve cuántas.
   */
  async cancelarPendientesDeRegla(cuentaId: string, disparadorId: string): Promise<number> {
    const r = await this.db.query(
      `DELETE FROM envios_campana WHERE cuenta_id = $1 AND por_disparador = $2 AND estado = 'pendiente' AND reservado_en IS NULL`,
      [cuentaId, disparadorId],
    );
    return r.rowCount ?? 0;
  }

  /** ¿Este usuario está activo y puede enviar campañas (su rol de plataforma o un rol de negocio con `campana:enviar`)? */
  private async puedeEnviarCampanas(usuarioId: string | null): Promise<boolean> {
    if (!usuarioId) return false;
    const r = await this.db.query<{ estado: string; rol: string }>(`SELECT estado, rol FROM usuarios WHERE id = $1`, [usuarioId]);
    const u = r.rows[0];
    if (!u || u.estado !== 'activo') return false;
    if (u.rol === 'owner' || u.rol === 'admin') return true;
    return (await permisosDeNegocio(this.db, usuarioId)).includes(PERMISO_ENVIAR_DESDE_REGLA);
  }

  /**
   * ¿Alguna regla (activa o pausada) suma personas a esta campaña? Entonces no se cierra al quedar sin pendientes: pausar
   * una regla un rato no debe dejarla sin campaña. Al borrar la regla, la campaña se cierra en la vuelta siguiente.
   */
  private async usadaPorReglas(cuentaId: string, id: string): Promise<boolean> {
    const accion = JSON.stringify([{ tipo: 'plantilla', campanaId: id }]);
    const r = await this.db.query(
      `SELECT 1 FROM disparadores WHERE cuenta_id = $1 AND (acciones @> $2::jsonb OR acciones_si_no @> $2::jsonb) LIMIT 1`,
      [cuentaId, accion],
    );
    return r.rows.length > 0;
  }

  /** Un mensaje automático que usa alguna regla no se borra ni se archiva: la regla se quedaría sin mensaje. */
  private async exigirSinReglas(cuentaId: string, campana: FilaCampana, que: string): Promise<void> {
    const accion = JSON.stringify([{ tipo: 'plantilla', campanaId: campana.id }]);
    const r = await this.db.query<{ nombre: string }>(
      `SELECT nombre FROM disparadores WHERE cuenta_id = $1 AND (acciones @> $2::jsonb OR acciones_si_no @> $2::jsonb) ORDER BY nombre LIMIT 3`,
      [cuentaId, accion],
    );
    if (r.rows.length === 0) return;
    const reglas = r.rows.map(f => `«${f.nombre}»`).join(', ');
    throw new ErrorReglaNegocio(`Lo usa${r.rows.length === 1 ? ' la regla' : 'n las reglas'} ${reglas} del pipeline: quítalo de ahí antes de ${que}.`);
  }

  /** Cuántos siguen pendientes (también los que otro proceso tiene tomados). */
  private async pendientesDe(cuentaId: string, id: string): Promise<number> {
    const fila = await this.db.query<{ pendientes: number }>(
      `SELECT count(*)::int AS pendientes FROM envios_campana WHERE campana_id = $1 AND cuenta_id = $2 AND estado = 'pendiente'`,
      [id, cuentaId],
    );
    return fila.rows[0]?.pendientes ?? 0;
  }

  /** Deja escrito por qué no sale nada ahora (o `NULL` si va saliendo), y lo audita cuando cambia. */
  private async anotarEspera(cuentaId: string, campana: FilaCampana, codigos: string[], texto: string | null): Promise<VueltaEnvioAutomatico> {
    const espera = (texto ?? (codigos.length > 0 ? codigos.map(textoDeEspera).join(' ') : null))?.slice(0, 400) ?? null;
    await this.db.query(`UPDATE campanas SET envio_automatico_espera = $2, envio_automatico_revisado_en = $3 WHERE id = $1`, [campana.id, espera, this.ahora()]);
    if (espera && espera !== (campana.envio_automatico_espera ?? null)) {
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'campana_envio_automatico_en_espera',
        recurso: 'campana',
        recursoId: campana.id,
        solicitudId: randomUUID(),
        despues: { motivo: espera, paradas: codigos },
      });
    }
    return { enviados: 0, terminada: false, espera };
  }

  /** El reloj de las opciones (pruebas) o el de verdad. */
  private ahora(): Date {
    return this.envio?.reloj?.() ?? new Date();
  }

  /**
   * ¿El puerto de mensajería es el simulador? Con él, «enviar» marcaría como
   * enviados mensajes que no salieron: es lo que el CRM usa cuando no hay
   * credenciales de Chatwoot (`app.module.ts`).
   */
  private esSimulador(): boolean {
    return this.mensajeria instanceof MensajeriaSimulada || /simulad/i.test(this.mensajeria.nombre);
  }

  /**
   * Lo que para el envío antes de cada mensaje, en este orden: los cortes del
   * agente (los mismos tres que mira el agente, `casos-agente-interno.ts`,
   * `pausa`), una persona que detuvo la campaña, la plantilla que dejó de
   * estar aprobada, el tope diario y la ventana horaria. Una sola consulta.
   * y, con tarifa y presupuesto, el presupuesto del mes (otra
   * consulta; deja constancia del 80 % y del 100 % al alcanzarlos).
   * Vacío si no hay nada.
   */
  private async paradas(
    cuentaId: string,
    campanaId: string,
    inicioDia: Date,
    envio: OpcionesEnvioCampanas,
    quien: { actorId: string | null; solicitudId: string },
  ): Promise<string[]> {
    const consulta = await this.db.query<{
      global: boolean | null;
      cuenta: boolean | null;
      canal: boolean;
      detenida: boolean | null;
      plantilla_estado: string | null;
      con_plantilla: boolean | null;
      plantilla_bandeja: string | null;
      hoy: number;
    }>(
      `SELECT
         (SELECT bot_pausado_global FROM ajustes_plataforma WHERE id = 1) AS global,
         (SELECT bot_pausado FROM ajustes_cuenta WHERE cuenta_id = $1) AS cuenta,
         EXISTS (SELECT 1 FROM canales_pausados WHERE cuenta_id = $1 AND canal = $2) AS canal,
         (SELECT envio_detenido_en IS NOT NULL FROM campanas WHERE id = $3) AS detenida,
         (SELECT c.plantilla_id IS NOT NULL FROM campanas c WHERE c.id = $3) AS con_plantilla,
         -- (050): una plantilla inactiva (la bandeja ya no la trae aprobada) cuenta como no aprobada.
         (SELECT CASE WHEN t.activa THEN t.estado ELSE 'inactiva' END FROM campanas c JOIN plantillas_whatsapp t ON t.id = c.plantilla_id WHERE c.id = $3) AS plantilla_estado,
         -- la bandeja (WABA) de la plantilla, revisada antes de cada mensaje como su estado.
         (SELECT t.bandeja_origen FROM campanas c JOIN plantillas_whatsapp t ON t.id = c.plantilla_id WHERE c.id = $3) AS plantilla_bandeja,
         (SELECT count(*)::int FROM envios_campana WHERE campana_id = $3 AND reservado_en >= $4) AS hoy`,
      [cuentaId, CANAL_CAMPANAS, campanaId, inicioDia],
    );
    const fila = consulta.rows[0];
    const activas: string[] = [];
    if (fila?.global === true) activas.push(CORTES.plataforma);
    if (fila?.cuenta === true) activas.push(CORTES.cuenta);
    if (fila?.canal === true) activas.push(CORTES.canal);
    if (fila?.detenida === true) activas.push(PARADAS.campana);
    if (fila?.con_plantilla === true && fila.plantilla_estado !== 'aprobada') activas.push(PARADAS.plantillaNoAprobada);
    if (fila?.plantilla_bandeja && envio.bandeja && fila.plantilla_bandeja !== envio.bandeja) activas.push(PARADAS.plantillaOtraBandeja);
    if ((fila?.hoy ?? 0) >= (envio.topeDiario ?? TOPE_DIARIO_POR_DEFECTO)) activas.push(PARADAS.topeDiario);
    if (envio.ventanaLegal && fueraDeVentana(this.ahora())) activas.push(PARADAS.fueraDeVentana);
    // freno suave de la IA. Solo frena: sin lectura de Chatwoot no hay cifra y no se frena (sin esa lectura
    // `enviar` ya no envía: SIN_LECTURA_DE_BAJAS).
    if ((envio.frenoIa ?? 0) > 0) {
      const esperando = this.esperandoIa(envio);
      if (esperando !== null && esperando > (envio.frenoIa ?? 0)) activas.push(PARADAS.frenoIa);
    }
    // presupuesto del mes (prerrequisito 4). Sin tarifa o sin presupuesto, nada.
    if (presupuestoActivo(envio.presupuesto)) {
      const presupuesto = await leerPresupuesto(this.db, cuentaId, envio.presupuesto, this.ahora());
      await registrarAlertasPresupuesto(this.db, this.auditor, cuentaId, presupuesto, quien);
      if (presupuesto.agotado) activas.push(PARADAS.presupuesto);
    }
    return activas;
  }

  /**
   * cuántas conversaciones de la bandeja de campañas esperan ahora una
   * respuesta de la IA, leídas de la foto de Chatwoot que ya mantiene el CRM
   * (se refresca cada 15 s; no hay llamada nueva a nadie): en `pending` (las
   * lleva el bot), sin persona asignada, con un mensaje del cliente en los
   * últimos 30 minutos posterior al último del negocio. `null` si no hay foto.
   */
  private esperandoIa(envio: OpcionesEnvioCampanas): number | null {
    if (envio.esperandoIa) return envio.esperandoIa();
    if (!this.sincronizador || !envio.bandeja) return null;
    const desde = this.ahora().getTime() - 30 * 60_000;
    let total = 0;
    for (const c of this.sincronizador.todas()) {
      if (String(c.bandejaId) !== envio.bandeja || c.estado !== 'pending' || c.asignadaA !== null) continue;
      if (c.ultimoEntrante !== null && c.ultimoEntrante >= desde && c.ultimoEntrante > (c.ultimoNegocio ?? 0)) total += 1;
    }
    return total;
  }

  /**
   * Cierra como fallidos «sin confirmar» los envíos que un proceso reservó y no
   * llegó a registrar (murió entre la llamada y el registro). Puede que hayan
   * salido: **nunca** se repiten; una persona lo mira en Chatwoot.
   */
  private async cerrarSinConfirmar(cuentaId: string, campanaId: string): Promise<number> {
    // Con el reloj del CRM, el mismo que escribe `reservado_en` (y el que usan las pruebas).
    const vencidaAntesDe = new Date(this.ahora().getTime() - RESERVA_VENCIDA_MINUTOS * 60_000);
    const cerrados = await this.db.query<{ id: string }>(
      `UPDATE envios_campana SET estado = 'fallido', motivo_fallo = $3
       WHERE campana_id = $1 AND cuenta_id = $2 AND estado = 'pendiente'
         AND reservado_en IS NOT NULL AND reservado_en < $4
       RETURNING id`,
      [campanaId, cuentaId, FALLO_SIN_CONFIRMAR, vencidaAntesDe],
    );
    return cerrados.rows.length;
  }

  /**
   * Recorre los destinatarios pendientes por lotes y los envía por el puerto.
   *
   * Se toma la lista una sola vez, al empezar, y el recorrido termina siempre.
   * Antes de cada mensaje se miran las paradas (`paradas`: cortes, persona,
   * plantilla, tope, ventana): con una activa, lo que falta no sale y sigue
   * pendiente. Así el corte llega al siguiente mensaje, no al siguiente lote
   * (spec P5 l.75: ≤ 60 s).
   *
   * **Idempotente por envío**: cada mensaje se
   * reserva con un token en una sola sentencia (`reservado_en IS NULL`) antes
   * de llamar al proveedor, y se confirma con ese token después. Ningún
   * proceso toma un envío ya reservado, aunque el primero haya muerto a mitad:
   * ese queda «sin confirmar» y se cierra como fallido (`cerrarSinConfirmar`).
   * Nunca hay una transacción abierta mientras se espera al proveedor.
   *
   * Por lote, además de las exclusiones de siempre, se mira el teléfono: dos
   * destinatarios de la misma campaña con el mismo teléfono reciben uno; quien
   * ya recibió otra campaña hoy queda para otro día (spec P5 l.55: un contacto
   * comercial por día y por persona).
   */
  private async despachar(
    cuentaId: string,
    campanaId: string,
    campana: FilaCampana,
    envio: OpcionesEnvioCampanas,
    plantilla: string,
    quien: { actorId: string | null; solicitudId: string },
  ): Promise<ResultadoEnvioCampana> {
    const cuenta: ResultadoEnvioCampana = { enviados: 0, excluidos: 0, fallidos: 0, pendientes: 0, detenidaPor: [] };
    const parar = (...motivos: string[]) => {
      for (const motivo of motivos) if (!cuenta.detenidaPor.includes(motivo)) cuenta.detenidaPor.push(motivo);
    };
    cuenta.fallidos += await this.cerrarSinConfirmar(cuentaId, campanaId);

    const pendientes = await this.db.query<{ id: string; cliente_id: string | null; lead_id: string | null }>(
      `SELECT id, cliente_id, lead_id FROM envios_campana
       WHERE campana_id = $1 AND cuenta_id = $2 AND estado = 'pendiente' AND reservado_en IS NULL
         AND (cliente_id IS NOT NULL OR lead_id IS NOT NULL)
       ORDER BY creado_en, id`,
      [campanaId, cuentaId],
    );
    const tamano = Math.max(1, envio.tamanoLote ?? 100);
    const maximoLotes = Math.max(1, envio.lotesPorEnvio ?? Number.POSITIVE_INFINITY);
    const intervalo = Math.max(0, envio.intervaloMs ?? 0);
    const dormir = envio.dormir ?? ((ms: number) => new Promise<void>(listo => setTimeout(listo, ms)));
    const inicioDia = inicioDelDiaBogota(this.ahora());
    const pedidas = variablesDelCuerpo(campana.plantilla_cuerpo ?? '');
    const contexto: ContextoEnvio = {
      cuentaId,
      campanaId,
      campana,
      envio,
      plantilla,
      pedidas,
      autorizacion: modoAutorizacionDe(plantilla),
      telefonosEnCampana: await this.telefonosDeLaCampana(campanaId),
      contactadosHoy: new Set(),
    };

    let fallosSeguidos = 0;
    let lotes = 0;
    let llamo = false;
    recorrido: for (let inicio = 0; inicio < pendientes.rows.length; inicio += tamano) {
      if (lotes >= maximoLotes) {
        parar(PARADAS.siguienteLote);
        break;
      }
      lotes += 1;
      const lote = pendientes.rows.slice(inicio, inicio + tamano);
      // Spec de P5 l.23 y l.67: se reevalúa por destinatario en cada lote,
      // no solo al armar la audiencia. La etapa también: quien pasó a
      // «Ya compró» entre la aprobación y el envío no recibe nada.
      const etapas = await etapasExcluidasDe(this.db, cuentaId, { id: campanaId, exclusion_etapas_propia: campana.exclusion_etapas_propia });
      contexto.motivos = await calcularExclusiones(
        this.db,
        cuentaId,
        lote.map(personaDeEnvio),
        etapas,
        process.env,
        contexto.autorizacion,
        opcionesExclusionDe(campana),
      );
      contexto.contactadosHoy = await this.contactadosHoyEnOtras(cuentaId, campanaId, inicioDia);

      // El lote entero (pausas + llamadas a Chatwoot) cabe en 45 s, no solo sus pausas (A-ENV).
      const plazoLote = Date.now() + 45_000;
      // en segundo plano, varios en curso a la vez, con las salidas espaciadas por el ritmo.
      if ((envio.enParalelo ?? 1) > 1) {
        const fin = await this.loteEnParalelo(contexto, lote, { plazoLote, intervalo, dormir, inicioDia, quien });
        cuenta.enviados += fin.enviados;
        cuenta.excluidos += fin.excluidos;
        cuenta.fallidos += fin.fallidos;
        if (fin.esperaMs !== undefined) cuenta.esperaMs = fin.esperaMs;
        parar(...fin.detenidaPor);
        if (fin.detenidaPor.length > 0) break recorrido;
        continue;
      }
      for (const fila of lote) {
        // Ritmo: entre una llamada al proveedor y la siguiente. Antes de mirar
        // las paradas, para que un corte durante la espera llegue a tiempo.
        if (llamo && intervalo > 0) {
          await dormir(intervalo);
          llamo = false;
        }
        if (Date.now() >= plazoLote) {
          parar(PARADAS.siguienteLote);
          break recorrido;
        }
        const activas = await this.paradas(cuentaId, campanaId, inicioDia, envio, quien);
        if (activas.length > 0) {
          parar(...activas);
          break recorrido;
        }
        const salida = await this.enviarUno(contexto, fila);
        // Lo que no llamó (excluido, pospuesto…) no reinicia la espera pendiente.
        if (salida.llamo) llamo = true;
        switch (salida.resultado) {
          case 'enviado':
            cuenta.enviados += 1;
            fallosSeguidos = 0;
            break;
          case 'excluido':
            cuenta.excluidos += 1;
            break;
          case 'fallido':
            cuenta.fallidos += 1;
            if (salida.llamo) fallosSeguidos += 1;
            break;
          case 'pospuesto':
            parar(PARADAS.frecuencia);
            break;
          case 'no_intentado':
            parar(salida.parada ?? PARADAS.configuracion);
            break recorrido;
          case 'saturado':
            // Chatwoot pidió esperar; nada se escribió y la persona sigue pendiente.
            cuenta.esperaMs = salida.esperaMs ?? null;
            parar(PARADAS.proveedorSaturado);
            break recorrido;
          case 'omitido':
            break;
        }
        if (fallosSeguidos >= FALLOS_SEGUIDOS_PARA_PARAR) {
          parar(PARADAS.fallosSeguidos);
          break recorrido;
        }
      }
    }
    // el último mensaje del lote pudo cruzar el 80 % (o agotar el presupuesto): queda constancia ya, no en el próximo «Enviar».
    if (presupuestoActivo(envio.presupuesto) && cuenta.enviados > 0) {
      const presupuesto = await leerPresupuesto(this.db, cuentaId, envio.presupuesto, this.ahora());
      await registrarAlertasPresupuesto(this.db, this.auditor, cuentaId, presupuesto, quien);
    }
    return cuenta;
  }

  /**
   * un lote con hasta `enParalelo` mensajes en curso a la vez. Las
   * salidas se espacian por el ritmo (`intervalo`): se reserva el turno de
   * salida antes de esperar, así nunca salen más de `CRM_ENVIO_CAMPANAS_POR_MINUTO`
   * aunque Chatwoot tarde. Antes de cada mensaje, las paradas de siempre y
   * `enviarUno` de siempre (reserva de una sola sentencia y exclusiones de la
   * persona). Lo primero que pare el lote (una parada, tres fallos seguidos,
   * un 429, el plazo) deja de lanzar mensajes; los que ya están en curso
   * terminan.
   */
  private async loteEnParalelo(
    contexto: ContextoEnvio,
    lote: { id: string; cliente_id: string | null; lead_id: string | null }[],
    o: { plazoLote: number; intervalo: number; dormir: (ms: number) => Promise<void>; inicioDia: Date; quien: { actorId: string | null; solicitudId: string } },
  ): Promise<{ enviados: number; excluidos: number; fallidos: number; detenidaPor: string[]; esperaMs?: number | null }> {
    const fin: { enviados: number; excluidos: number; fallidos: number; detenidaPor: string[]; esperaMs?: number | null } = {
      enviados: 0,
      excluidos: 0,
      fallidos: 0,
      detenidaPor: [],
    };
    const parar = (...motivos: string[]) => {
      for (const motivo of motivos) if (!fin.detenidaPor.includes(motivo)) fin.detenidaPor.push(motivo);
    };
    let siguiente = 0;
    let proximaSalida = Date.now();
    let fallosSeguidos = 0;
    const trabajador = async (): Promise<void> => {
      while (fin.detenidaPor.length === 0) {
        const indice = siguiente++;
        const fila = lote[indice];
        if (!fila) return;
        // El turno de salida se toma antes de esperar: dos trabajadores no salen en el mismo instante.
        const ahora = Date.now();
        const turno = Math.max(ahora, proximaSalida);
        proximaSalida = turno + o.intervalo;
        if (turno > ahora) await o.dormir(turno - ahora);
        if (fin.detenidaPor.length > 0) return;
        if (Date.now() >= o.plazoLote) {
          parar(PARADAS.siguienteLote);
          return;
        }
        const activas = await this.paradas(contexto.cuentaId, contexto.campanaId, o.inicioDia, contexto.envio, o.quien);
        if (activas.length > 0) {
          parar(...activas);
          return;
        }
        const salida = await this.enviarUno(contexto, fila);
        switch (salida.resultado) {
          case 'enviado':
            fin.enviados += 1;
            fallosSeguidos = 0;
            break;
          case 'excluido':
            fin.excluidos += 1;
            break;
          case 'fallido':
            fin.fallidos += 1;
            if (salida.llamo) fallosSeguidos += 1;
            break;
          case 'pospuesto':
            // Sigue pendiente para otro día; no para el lote (como en el recorrido de uno en uno, se anota al final).
            pospuestos.add(PARADAS.frecuencia);
            break;
          case 'no_intentado':
            parar(salida.parada ?? PARADAS.configuracion);
            return;
          case 'saturado':
            fin.esperaMs = salida.esperaMs ?? null;
            parar(PARADAS.proveedorSaturado);
            return;
          case 'omitido':
            break;
        }
        if (fallosSeguidos >= FALLOS_SEGUIDOS_PARA_PARAR) {
          parar(PARADAS.fallosSeguidos);
          return;
        }
      }
    };
    const pospuestos = new Set<string>();
    const enCurso = Math.max(1, Math.min(contexto.envio.enParalelo ?? 1, lote.length));
    await Promise.all(Array.from({ length: enCurso }, () => trabajador()));
    // «Un contacto comercial al día»: los pospuestos no paran el lote, pero se dicen (como en el recorrido de uno en uno).
    if (pospuestos.size > 0) parar(...pospuestos);
    return fin;
  }

  /** Hashes de teléfono de quienes ya tienen un envío tomado o enviado en esta campaña (cualquier día). */
  private async telefonosDeLaCampana(campanaId: string): Promise<Set<string>> {
    const filas = await this.db.query<{ hash: string | null }>(
      `SELECT coalesce(p.telefono_hash, l.telefono_hash) AS hash
       FROM envios_campana e
       LEFT JOIN clientes p ON p.id = e.cliente_id
       LEFT JOIN leads l ON l.id = e.lead_id
       WHERE e.campana_id = $1 AND (e.reservado_en IS NOT NULL OR e.estado = 'enviado')`,
      [campanaId],
    );
    return new Set(filas.rows.map(f => f.hash).filter((h): h is string => Boolean(h)));
  }

  /** Hashes de teléfono a los que otra campaña de la cuenta ya escribió (o intentó) hoy. */
  private async contactadosHoyEnOtras(cuentaId: string, campanaId: string, inicioDia: Date): Promise<Set<string>> {
    const filas = await this.db.query<{ hash: string | null }>(
      `SELECT coalesce(p.telefono_hash, l.telefono_hash) AS hash
       FROM envios_campana e
       LEFT JOIN clientes p ON p.id = e.cliente_id
       LEFT JOIN leads l ON l.id = e.lead_id
       WHERE e.cuenta_id = $1 AND e.campana_id <> $2 AND e.reservado_en >= $3`,
      [cuentaId, campanaId, inicioDia],
    );
    return new Set(filas.rows.map(f => f.hash).filter((h): h is string => Boolean(h)));
  }

  /** Marca un envío como excluido, solo si sigue pendiente y nadie lo tomó. Una transacción por envío, como siempre. */
  private async excluir(id: string, motivo: string, claves: readonly string[] | null): Promise<void> {
    await this.db.transaccion(async cliente => {
      await cliente.query(
        `UPDATE envios_campana SET estado = 'excluido', motivo_exclusion = $2, motivos_codigos = $3
         WHERE id = $1 AND estado = 'pendiente' AND reservado_en IS NULL`,
        [id, motivo, claves],
      );
    });
  }

  /**
   * Un destinatario: comprueba, reserva, llama y registra. Devuelve qué pasó y
   * si llegó a llamar al proveedor (para el ritmo y los fallos seguidos).
   */
  private async enviarUno(
    contexto: ContextoEnvio,
    fila: { id: string; cliente_id: string | null; lead_id: string | null },
  ): Promise<{
    resultado: 'enviado' | 'excluido' | 'fallido' | 'pospuesto' | 'no_intentado' | 'omitido' | 'saturado';
    llamo: boolean;
    parada?: string;
    esperaMs?: number | null;
  }> {
    // Un ejemplo no sale nunca (también comprobado en `enviar`; la base tiene
    // su propia barrera en la reserva, `envio_campana_ejemplo_no_sale`).
    if (campanaDeEjemplo(contexto.campana)) return { resultado: 'no_intentado', llamo: false, parada: PARADAS.plantillaNoEnviable };

    const tomado = await this.db.query<{ nombre_cifrado: string; telefono_cifrado: string; es_demo: boolean; telefono_hash: string | null }>(
      fila.lead_id
        ? `SELECT l.nombre_cifrado, l.telefono_cifrado, l.es_demo, l.telefono_hash
           FROM envios_campana e JOIN leads l ON l.id = e.lead_id
           WHERE e.id = $1 AND e.estado = 'pendiente' AND e.reservado_en IS NULL`
        : `SELECT p.nombres_cifrado AS nombre_cifrado, p.telefono_cifrado, p.es_demo, p.telefono_hash
           FROM envios_campana e JOIN clientes p ON p.id = e.cliente_id
           WHERE e.id = $1 AND e.estado = 'pendiente' AND e.reservado_en IS NULL`,
      [fila.id],
    );
    const persona = tomado.rows[0];
    // Otro proceso lo tomó o ya no está pendiente: no es de esta vuelta.
    if (!persona) return { resultado: 'omitido', llamo: false };

    // Última barrera antes del proveedor: una persona de ejemplo (nombre marcado) no sale.
    const destinatario = this.cifrador.descifrar(persona.telefono_cifrado);
    const nombre = this.cifrador.descifrar(persona.nombre_cifrado);
    if (nombreInventado(nombre)) {
      await this.excluir(fila.id, MOTIVO_DEMOSTRACION, ['demostracion']);
      return { resultado: 'excluido', llamo: false };
    }

    const claves = contexto.motivos?.get(clavePersona(personaDeEnvio(fila))) ?? [];
    if (claves.length > 0) {
      await this.excluir(fila.id, textoDeMotivos(claves), claves);
      return { resultado: 'excluido', llamo: false };
    }

    // la baja por WhatsApp que llegó después de calcular el lote
    // (el sincronizador la registra en segundos): se mira otra vez aquí, justo
    // antes de tomar el envío (prerrequisito 6).
    if (persona.telefono_hash && (await bajaActiva(this.db, contexto.cuentaId, persona.telefono_hash))) {
      await this.excluir(fila.id, TEXTO_MOTIVO.noContactar, ['noContactar']);
      return { resultado: 'excluido', llamo: false };
    }
    // la autorización comercial, otra vez justo antes de tomar el envío
    // («No, gracias» o un retiro que llegó después de calcular el lote).
    const comercial = motivoComercial(contexto.autorizacion, await decisionComercialDe(this.db, contexto.cuentaId, persona.telefono_hash));
    if (comercial) {
      await this.excluir(fila.id, TEXTO_MOTIVO[comercial], [comercial]);
      return { resultado: 'excluido', llamo: false };
    }

    // Mismo teléfono que otro destinatario de esta campaña: ya recibió (o se
    // le está enviando) esta campaña con otro registro.
    const hash = persona.telefono_hash;
    if (hash && contexto.telefonosEnCampana.has(hash)) {
      await this.excluir(fila.id, MOTIVO_MISMO_TELEFONO, null);
      return { resultado: 'excluido', llamo: false };
    }
    // Ya le escribió otra campaña hoy: para otro día (sigue pendiente).
    if (hash && contexto.contactadosHoy.has(hash)) return { resultado: 'pospuesto', llamo: false };
    // el teléfono se toma ya, sin esperar a la reserva: con varios mensajes en curso a la vez, otro registro con
    // el mismo teléfono no pasa la comprobación de arriba mientras este sigue en camino. Se suelta si no se reserva.
    if (hash) contexto.telefonosEnCampana.add(hash);
    const soltar = () => {
      if (hash) contexto.telefonosEnCampana.delete(hash);
    };

    // Variables: solo el primer nombre, y solo si la plantilla lo pide.
    const valores: string[] = [];
    for (const numero of contexto.pedidas) {
      if (VARIABLES_PERMITIDAS[numero] !== 'primer_nombre') {
        // `enviar` ya lo comprobó; si llega aquí, no se envía nada.
        soltar();
        return { resultado: 'no_intentado', llamo: false, parada: PARADAS.plantillaNoEnviable };
      }
      const primero = primerNombre(nombre);
      if (!primero) {
        soltar();
        await this.db.transaccion(async cliente => {
          await cliente.query(
            `UPDATE envios_campana SET estado = 'fallido', motivo_fallo = $2 WHERE id = $1 AND estado = 'pendiente' AND reservado_en IS NULL`,
            [fila.id, FALLO_SIN_PRIMER_NOMBRE],
          );
        });
        return { resultado: 'fallido', llamo: false };
      }
      valores[numero - 1] = primero;
    }
    const texto = contexto.campana.plantilla_cuerpo && valores.length > 0 ? rellenarCuerpo(contexto.campana.plantilla_cuerpo, valores) : contexto.campana.mensaje;
    // R3 F-CW-CAMP (F-18): última barrera antes del proveedor. Un {{n}} sin rellenar no sale a nadie
    // («Hola {{1}},»): se para el envío sin tocar a esta persona, como una plantilla que no se puede enviar.
    if (quedanVariables(texto)) {
      soltar();
      return { resultado: 'no_intentado', llamo: false, parada: PARADAS.plantillaNoEnviable };
    }

    // Fase 1: reservar. Una sola sentencia: si otro proceso lo tomó, no hay fila.
    // `reservado_en` con el reloj del CRM: con él se cuentan el tope diario,
    // la frecuencia y las reservas vencidas.
    const token = randomUUID();
    // con presupuesto, cuántos mensajes caben este mes en la cuenta (prerrequisito 4).
    const presupuesto = contexto.envio.presupuesto;
    const caben = presupuestoActivo(presupuesto) ? mensajesQueCaben(presupuesto) : null;
    const reservado = await this.db.transaccion(async cliente => {
      // Tope diario sin carrera entre dos «Enviar»: una reserva por campaña a la vez (A-ENV).
      await cliente.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [contexto.campanaId]);
      // el presupuesto es de la cuenta: una reserva por cuenta a la vez mientras haya presupuesto.
      if (caben !== null) await cliente.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`campanas-presupuesto:${contexto.cuentaId}`]);
      return cliente.query<{ id: string }>(
        `UPDATE envios_campana SET reservado_en = $3, token_envio = $2
         WHERE id = $1 AND estado = 'pendiente' AND reservado_en IS NULL
           AND (SELECT count(*) FROM envios_campana WHERE campana_id = $4 AND reservado_en >= $5) < $6
           AND ($7::bigint IS NULL OR (SELECT count(*) FROM envios_campana WHERE cuenta_id = $8 AND reservado_en >= $9) < $7::bigint)
         RETURNING id`,
        [
          fila.id,
          token,
          this.ahora(),
          contexto.campanaId,
          inicioDelDiaBogota(this.ahora()),
          contexto.envio.topeDiario ?? TOPE_DIARIO_POR_DEFECTO,
          caben,
          contexto.cuentaId,
          inicioDelMesBogota(this.ahora()),
        ],
      );
    });
    if (reservado.rows.length === 0) {
      soltar();
      return { resultado: 'omitido', llamo: false };
    }

    // Fase 2: el proveedor.
    let respuesta: Awaited<ReturnType<ProveedorMensajeria['enviar']>>;
    try {
      respuesta = await this.mensajeria.enviar({
        destinatario,
        nombre,
        texto,
        plantilla: contexto.plantilla,
        plantillaIdioma: contexto.campana.plantilla_idioma ?? undefined,
        variables: valores.length > 0 ? { body: valores } : undefined,
        // por la bandeja de la WABA de la plantilla (la de campañas: otra no llega aquí, ver `enviar` y `paradas`).
        bandeja: contexto.campana.plantilla_bandeja ?? contexto.envio.bandeja,
        // («La IA»): a una campaña le contesta la IA. El envío no
        // abre la conversación ni la asigna: si estaba en `pending` con el bot, sigue así (`chatwoot.ts`, `enviar`).
        conversacion: 'como_esta',
        etiqueta: 'campana',
        referencia: `campana:${contexto.campanaId}:${fila.id}:${token}`,
      });
    } catch (error) {
      if (error instanceof ErrorProveedorSaturado) {
        // un 429 rechaza la petición entera: no se escribió nada. Vuelve a pendiente, como «no intentado».
        await this.db.query(`UPDATE envios_campana SET reservado_en = NULL, token_envio = NULL WHERE id = $1 AND token_envio = $2`, [fila.id, token]);
        soltar();
        return { resultado: 'saturado', llamo: true, esperaMs: error.esperaMs };
      }
      if (error instanceof ErrorEnvioNoIntentado) {
        // No se escribió nada en el canal: el envío vuelve a pendiente y se
        // para todo (el problema es de la campaña, no de esta persona).
        await this.db.query(`UPDATE envios_campana SET reservado_en = NULL, token_envio = NULL WHERE id = $1 AND token_envio = $2`, [fila.id, token]);
        soltar();
        const parada =
          error.motivo === 'plantilla_no_aprobada'
            ? PARADAS.plantillaNoAprobada
            : error.motivo === 'plantilla_no_enviable'
              ? PARADAS.plantillaNoEnviable
              : PARADAS.configuracion;
        return { resultado: 'no_intentado', llamo: false, parada };
      }
      await this.registrarFallo(fila.id, token, motivoDeError(error));
      return { resultado: 'fallido', llamo: true };
    }
    if (respuesta.estado === 'fallido') {
      await this.registrarFallo(fila.id, token, FALLO_PROVEEDOR);
      return { resultado: 'fallido', llamo: true };
    }

    // Fase 3: confirmar con el token. Una transacción por envío.
    await this.db.transaccion(async cliente => {
      await cliente.query(
        `UPDATE envios_campana
         SET estado = 'enviado', enviado_en = now(), id_externo = $3, conversacion_externa = $4,
             contenido_cifrado = $5, plantilla_nombre = $6, plantilla_idioma = $7
         WHERE id = $1 AND token_envio = $2`,
        [
          fila.id,
          token,
          String(respuesta.idExterno).slice(0, 100),
          respuesta.conversacionId ? String(respuesta.conversacionId).slice(0, 40) : null,
          this.cifrador.cifrar(texto),
          contexto.plantilla.slice(0, 512),
          contexto.campana.plantilla_idioma,
        ],
      );
    });
    return { resultado: 'enviado', llamo: true };
  }

  private async registrarFallo(id: string, token: string, motivo: string): Promise<void> {
    await this.db.transaccion(async cliente => {
      await cliente.query(`UPDATE envios_campana SET estado = 'fallido', motivo_fallo = $3 WHERE id = $1 AND token_envio = $2`, [
        id,
        token,
        motivo,
      ]);
    });
  }

  async obtener(contexto: Contexto, id: string): Promise<CampanaVista> {
    const lista = await this.listar(contexto);
    const campana = lista.items.find(item => item.id === id) ?? (await this.listar(contexto, undefined, true)).items.find(item => item.id === id);
    if (!campana) throw new ErrorNoEncontrado('No encontramos esa campaña.');
    return campana;
  }

  /**
   * A quién apunta la campaña hoy: un segmento del ciclo del cliente (P4) o
   * un segmento guardado (filtros, pipeline o selección manual).
   */
  private async publico(cuentaId: string, campana: FilaCampana): Promise<PersonaCampana[]> {
    // Primero el segmento guardado: con él, `segmento` es solo el relleno.
    if (campana.segmento_guardado_id) {
      const definicion = await definicionGuardada(this.db, cuentaId, campana.segmento_guardado_id);
      return (await new EvaluadorSegmentos(this.db, this.lectura).personas(cuentaId, definicion, campana.segmento_guardado_id)).personas;
    }
    return (await this.candidatos(cuentaId, campana.segmento as SegmentoCampana)).map(c => ({ tipo: 'cliente', id: c.clienteId }));
  }

  /** A quién apunta cada segmento del ciclo. Sale del ciclo del cliente (P4). */
  private async candidatos(
    cuentaId: string,
    segmento: SegmentoCampana,
  ): Promise<{ clienteId: string }[]> {
    const consultas: Record<SegmentoCampana, string> = {
      // Citó y no llegó. Es el caso que hoy cae en una base genérica y se
      // pierde.
      no_asistio: `SELECT DISTINCT cliente_id FROM citas
                   WHERE cuenta_id = $1 AND estado = 'no_asistio'`,
      // Vino a asesoría y no se hizo nada (caso a).
      valorado_sin_servicio: `SELECT DISTINCT c.cliente_id FROM citas c
                   WHERE c.cuenta_id = $1 AND c.tipo = 'asesoria' AND c.estado = 'asistio'
                     AND NOT EXISTS (
                       SELECT 1 FROM citas p
                       WHERE p.cliente_id = c.cliente_id AND p.tipo = 'servicio'
                     )`,
      // «Con pendientes de su orden» (caso b): una orden de servicio emitida, sin anular, con al menos un
      // servicio sin hacer. Lo marca una persona en «Órdenes»; se haya hecho algo o todavía nada.
      parcial_con_saldo: `SELECT DISTINCT o.cliente_id FROM ordenes_servicio o
                   JOIN items_orden i ON i.orden_id = o.id
                   WHERE o.cuenta_id = $1 AND o.emitida_en IS NOT NULL AND o.estado <> 'anulada'
                     AND NOT i.ejecutado AND NOT o.es_demo AND NOT i.es_demo`,
      // «Control vencido»: tenía un control del protocolo y se le pasó el margen sin hacerlo. Solo calendarios
      // en curso (uno abandonado o completado ya no espera ese control).
      control_vencido: `SELECT DISTINCT i.cliente_id FROM tareas_protocolo t
                   JOIN instancias_protocolo i ON i.id = t.instancia_id
                   WHERE t.cuenta_id = $1 AND t.tipo = 'control' AND i.estado = 'en_curso' AND NOT i.es_demo
                     AND t.estado IN ('pendiente','enviada') AND t.ventana_hasta < now()`,
      // «Apto para nueva aplicación»: llegó el aviso de nueva aplicación de su protocolo (mes 4, 8, 12 o
      // 16 de plan, mes 10 del ácido…) y sigue sin hacerse. va encima: si tiene un control pendiente, la
      // exclusión «control» lo saca.
      reactivacion_vida_util: `SELECT DISTINCT i.cliente_id FROM tareas_protocolo t
                   JOIN instancias_protocolo i ON i.id = t.instancia_id
                   WHERE t.cuenta_id = $1 AND t.tipo = 'reactivacion' AND i.estado = 'en_curso' AND NOT i.es_demo
                     AND t.estado IN ('pendiente','enviada') AND t.objetivo_en <= now()`,
    };

    const consulta = await this.db.query<{ cliente_id: string }>(
      `SELECT s.cliente_id FROM (${consultas[segmento]}) s
       JOIN clientes p ON p.id = s.cliente_id
       WHERE NOT p.es_demo`,
      [cuentaId],
    );
    return consulta.rows.map(fila => ({ clienteId: fila.cliente_id }));
  }

  /**
   * La campaña, para preparar, aprobar o enviar. Una de demostración no pasa
   * de aquí: sus destinatarios son inventados y la base tampoco la dejaría
   * avanzar (`campana_demo_no_sale`, migración 025).
   */
  private async filaDe(cuentaId: string, id: string): Promise<FilaCampana> {
    const consulta = await this.db.query<FilaCampana & { es_demo: boolean }>(
      `SELECT c.id, c.nombre, c.estado, c.segmento, c.segmento_guardado_id, c.creada_por, c.mensaje, c.es_demo,
              c.exclusion_etapas_propia, c.plantilla_id, t.nombre AS plantilla_nombre,
              -- (050): inactiva cuenta como no aprobada (PLANTILLA_NO_APROBADA), también al enviar.
              CASE WHEN t.id IS NULL THEN NULL WHEN t.activa THEN t.estado ELSE 'inactiva' END AS plantilla_estado,
              t.cuerpo AS plantilla_cuerpo, t.idioma AS plantilla_idioma, t.descripcion AS plantilla_descripcion,
              t.bandeja_origen AS plantilla_bandeja, s.nombre AS segmento_nombre, c.envio_detenido_en,
              c.envio_automatico_desde, c.envio_automatico_por, c.envio_automatico_terminado_en, c.envio_automatico_espera,
              c.avisos_revisados, c.archivada_en, c.programada_para, c.programada_por, c.programacion_resuelta_en,
              c.tipo, t.motivo_meta AS plantilla_motivo_meta
       FROM campanas c
       LEFT JOIN plantillas_whatsapp t ON t.id = c.plantilla_id
       LEFT JOIN segmentos_campana s ON s.id = c.segmento_guardado_id
       WHERE c.id = $1 AND c.cuenta_id = $2`,
      [id, cuentaId],
    );
    const fila = consulta.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa campaña.');
    return fila;
  }

  /**
   * Lee el cuerpo de `crear`: un segmento del ciclo **o** un segmento guardado
   * de la cuenta; una plantilla aprobada (opcional; con ella el mensaje es su
   * cuerpo, para que quien aprueba lea lo que de verdad sale); y, si se dan,
   * las etapas que excluye, que tienen que ser de la cuenta.
   */
  private async leerCampana(cuentaId: string, cuerpo: unknown): Promise<{
    nombre: string;
    tipo: TipoCampana;
    segmento: SegmentoCampana | null;
    segmentoGuardadoId: string | null;
    plantillaId: string | null;
    mensaje: string;
    etapasExcluidas: string[] | null;
  }> {
    const origen = this.objeto(cuerpo);
    const tipo: TipoCampana = origen.tipo === 'automatico' ? 'automatico' : 'campana';
    const automatico = tipo === 'automatico';
    const nombre = typeof origen.nombre === 'string' ? origen.nombre.trim() : '';
    const segmento = origen.segmento === undefined || origen.segmento === null || origen.segmento === '' ? null : (origen.segmento as SegmentoCampana);
    const segmentoGuardadoId = typeof origen.segmentoGuardadoId === 'string' && origen.segmentoGuardadoId ? origen.segmentoGuardadoId : null;
    const plantillaId = typeof origen.plantillaId === 'string' && origen.plantillaId ? origen.plantillaId : null;
    let mensaje = typeof origen.mensaje === 'string' ? origen.mensaje.trim() : '';
    const detalles: { campo: string; mensaje: string }[] = [];

    if (nombre.length < 3 || nombre.length > 160) {
      detalles.push({ campo: 'nombre', mensaje: 'Entre 3 y 160 caracteres.' });
    }
    // Un mensaje automático no tiene lista: a quién le llega lo decide cada regla que lo usa.
    if (automatico) {
      if (segmento !== null || segmentoGuardadoId !== null) {
        detalles.push({ campo: 'segmento', mensaje: 'Un mensaje automático no tiene lista: a quién le llega lo deciden las reglas.' });
      }
      if (plantillaId === null) detalles.push({ campo: 'plantillaId', mensaje: 'Elige la plantilla de WhatsApp del mensaje (o escribe el texto y la creamos).' });
    } else if ((segmento === null) === (segmentoGuardadoId === null)) {
      detalles.push({ campo: 'segmento', mensaje: 'Elige un segmento del ciclo o un segmento guardado (uno de los dos).' });
    } else if (segmento !== null && !SEGMENTOS.includes(segmento)) {
      detalles.push({ campo: 'segmento', mensaje: 'Elige un segmento válido.' });
    } else if (segmentoGuardadoId !== null) {
      const existe = ES_UUID.test(segmentoGuardadoId)
        ? await this.db.query(`SELECT 1 FROM segmentos_campana WHERE id = $1 AND cuenta_id = $2`, [segmentoGuardadoId, cuentaId])
        : { rows: [] };
      if (existe.rows.length === 0) detalles.push({ campo: 'segmentoGuardadoId', mensaje: 'Ese segmento ya no existe.' });
    }

    if (plantillaId !== null) {
      const plantilla = ES_UUID.test(plantillaId)
        ? (
            await this.db.query<{ estado: string; cuerpo: string; descripcion: string | null; nombre: string; activa: boolean; bandeja_origen: string | null }>(
              `SELECT estado, cuerpo, descripcion, nombre, activa, bandeja_origen FROM plantillas_whatsapp WHERE id = $1 AND cuenta_id = $2`,
              [plantillaId, cuentaId],
            )
          ).rows[0]
        : undefined;
      if (!plantilla) {
        detalles.push({ campo: 'plantillaId', mensaje: 'Esa plantilla ya no existe.' });
      } else if (automatico && plantilla.estado === 'en_revision') {
        // Un mensaje automático puede esperar a Meta: se aprueba aquí y sale solo cuando Meta apruebe su plantilla.
        mensaje = plantilla.cuerpo.trim();
      } else if (plantilla.estado !== 'aprobada') {
        // «Una campaña solo usa plantillas aprobadas».
        detalles.push({
          campo: 'plantillaId',
          mensaje: automatico ? 'Elige una plantilla aprobada por Meta o que ya esté en revisión en Meta.' : 'Solo se usan plantillas aprobadas por Meta.',
        });
      } else if (plantilla.activa === false) {
        // (050): la última lectura de la bandeja ya no la trae aprobada.
        detalles.push({ campo: 'plantillaId', mensaje: 'Esa plantilla ya no está aprobada en la bandeja de WhatsApp (última lectura): elige otra.' });
      } else if (plantilla.bandeja_origen && this.bandejaCampanas() && plantilla.bandeja_origen !== this.bandejaCampanas()) {
        // solo plantillas de la bandeja por la que salen las campañas.
        detalles.push({
          campo: 'plantillaId',
          mensaje: `Esa plantilla es de la línea ${plantilla.bandeja_origen} y las campañas salen por la ${this.bandejaCampanas()}: elige una de esa línea.`,
        });
      } else {
        mensaje = plantilla.cuerpo.trim();
      }
    }

    if (mensaje.length < 10 || mensaje.length > 1000) {
      detalles.push({ campo: 'mensaje', mensaje: 'Entre 10 y 1000 caracteres.' });
    }
    // un precio o una oferta no impiden crearla, y lo sensible tampoco: es un aviso que verá quien la apruebe
    // (`avisos` en la vista; `aprobar` pide la marca de revisado).
    // R3 F-CW-CAMP (F-18): «este viernes 25» tiene que ser viernes. `enviar` lo vuelve a mirar el día que sale.
    const fechas = fechasIncoherentes(mensaje, this.ahora());
    if (fechas.length > 0) detalles.push({ campo: 'mensaje', mensaje: textoFechasIncoherentes(fechas) });

    let etapasExcluidas: string[] | null = null;
    if (origen.etapasExcluidas !== undefined && origen.etapasExcluidas !== null) {
      etapasExcluidas = await leerEtapasDeCuenta(this.db, cuentaId, origen.etapasExcluidas, detalles);
    } else if (automatico) {
      // Sin etapas excluidas por defecto: la regla ya eligió a quién (p. ej. «confirmar la asesoría» le escribe a quien
      // está en la etapa de asesoría, que las campañas excluyen por defecto). Se pueden poner en «Etapas excluidas».
      etapasExcluidas = [];
    }
    if (detalles.length > 0) throw new ErrorValidacion(automatico ? 'Revisa el mensaje automático.' : 'Revisa la campaña.', detalles);
    return { nombre, tipo, segmento, segmentoGuardadoId, plantillaId, mensaje, etapasExcluidas };
  }

  private objeto(cuerpo: unknown): Record<string, unknown> {
    if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) {
      throw new ErrorValidacion('El cuerpo debe ser un objeto.', [
        { campo: 'cuerpo', mensaje: 'El cuerpo debe ser un objeto.' },
      ]);
    }
    return cuerpo as Record<string, unknown>;
  }
}

/** La fila de la campaña que usan preparar, aprobar y enviar. */
/** el recordatorio del control vencido (`OpcionesExclusion`). Un segmento guardado no lo es nunca. */
function opcionesExclusionDe(campana: Pick<FilaCampana, 'segmento' | 'segmento_guardado_id'>): OpcionesExclusion {
  return { recordatorioControl: !campana.segmento_guardado_id && campana.segmento === 'control_vencido' };
}

interface FilaCampana {
  id: string;
  nombre: string;
  estado: string;
  /** `automatico`: un mensaje automático (solo lo usan las reglas; sin lista ni «Enviar»). */
  tipo: TipoCampana;
  /** Lo que dijo Meta al rechazar su plantilla. */
  plantilla_motivo_meta?: string | null;
  segmento: string;
  segmento_guardado_id: string | null;
  creada_por: string;
  mensaje: string;
  exclusion_etapas_propia: boolean;
  plantilla_id: string | null;
  plantilla_nombre: string | null;
  plantilla_estado: string | null;
  /** cuerpo con sus {{n}}, idioma y descripción de la plantilla. */
  plantilla_cuerpo: string | null;
  plantilla_idioma: string | null;
  plantilla_descripcion: string | null;
  /** la bandeja (WABA) de la que se leyó la plantilla; `null` si es del CRM y nunca se leyó de una. */
  plantilla_bandeja?: string | null;
  /** nombre del segmento guardado (para reconocer un [EJEMPLO]). */
  segmento_nombre: string | null;
  /** una persona detuvo el envío. */
  envio_detenido_en: Date | string | null;
  /** en marcha en segundo plano desde, por quién, cuándo terminó y por qué espera. */
  envio_automatico_desde?: Date | string | null;
  envio_automatico_por?: string | null;
  envio_automatico_terminado_en?: Date | string | null;
  envio_automatico_espera?: string | null;
  /** las claves de los avisos que quien aprobó marcó como revisados; `null` si no había. */
  avisos_revisados?: string[] | null;
  archivada_en?: Date | string | null;
  /** Envío programado (170): para cuándo, quién lo programó y cuándo lo tomó el trabajo. */
  programada_para?: Date | string | null;
  programada_por?: string | null;
  programacion_resuelta_en?: Date | string | null;
}

/** Lo que comparte cada envío de una misma vuelta de `despachar`. */
interface ContextoEnvio {
  cuentaId: string;
  campanaId: string;
  campana: FilaCampana;
  envio: OpcionesEnvioCampanas;
  plantilla: string;
  /** Variables que pide el cuerpo de la plantilla. */
  pedidas: number[];
  /** `pedir` si la plantilla es la de autorización comercial; si no, `exigir`. */
  autorizacion: ModoAutorizacionComercial;
  /** Exclusiones del lote en curso. */
  motivos?: Map<string, ClaveMotivoExclusion[]>;
  /** Teléfonos (hash) que ya tienen un envío tomado o enviado en esta campaña. */
  telefonosEnCampana: Set<string>;
  /** Teléfonos (hash) a los que otra campaña escribió hoy. */
  contactadosHoy: Set<string>;
}

/**
 * El motivo de un fallo del proveedor, sin datos de la persona: el error de
 * Chatwoot puede repetir el teléfono, así que las cifras largas se tapan, y
 * los ids de la ruta (`/conversations/123/…`) se quitan para que el mismo
 * fallo se agrupe en el detalle.
 */
export function motivoDeError(error: unknown): string {
  const texto = error instanceof Error ? error.message : String(error);
  return (
    texto
      .replace(/\+?\d[\d\s-]{6,}\d/g, '[número]')
      .replace(/\/\d+(?=[/\s(]|$)/g, '/:id')
      .slice(0, 300) || 'Error sin detalle del proveedor.'
  );
}

/** la campaña está saliendo ahora (mismo criterio que `estaEnCurso`). */
const SQL_EN_CURSO = `(c.envio_automatico_desde IS NOT NULL AND c.envio_automatico_terminado_en IS NULL AND c.envio_detenido_en IS NULL)`;

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function personaDeEnvio(fila: { cliente_id: string | null; lead_id: string | null }): PersonaCampana {
  return fila.lead_id ? { tipo: 'lead', id: fila.lead_id } : { tipo: 'cliente', id: fila.cliente_id! };
}
