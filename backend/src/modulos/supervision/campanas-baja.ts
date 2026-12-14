import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, type OnModuleInit, Optional, type Provider } from '@nestjs/common';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador } from '../../nucleo/cifrador';
import type { Contexto } from '../../nucleo/contexto';
import { ErrorNoEncontrado, ErrorReglaNegocio, ErrorValidacion } from '../../nucleo/errores-http';
import { LectorChatwoot } from '../../integraciones/lector-chatwoot';
import { type MensajesEntrantes, SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { exigirCuenta } from '../exigir';
import { listaNegocio } from '../interruptores/estado';
import { registrarRetiroPorBaja } from './campanas-autorizacion';
import { CANAL_CAMPANAS } from './campanas-exclusiones';
import { primerNombre } from './envio-campanas';

/**
 * Baja de las campañas por palabra clave en WhatsApp (spec de P5
 * l.31: «opt-out por palabra clave o link … y exclusión de todas las
 * comunicaciones comerciales de P5 en ese canal»; prerrequisito 6 de
 * `OPCIONES_ENVIO_CAMPANAS`)..
 *
 * **Por qué.** La política de WhatsApp Business: «You must respect all
 * requests (either on or off WhatsApp) by a person to block, discontinue, or
 * otherwise opt out of communications from you via WhatsApp»
 * (WhatsApp Business Messaging Policy). Y el equipo debe poner a
 * disposición del titular «mecanismos gratuitos y de fácil acceso para
 * presentar … la revocatoria de la autorización otorgada» (D.1377/2013
 * Art. 9 = D.1074/2015 Art. 2.2.2.25.2.6).
 * Responder «BAJA» por el mismo chat es el mecanismo más fácil que hay.
 *
 * **Cómo.** El CRM ya lee las conversaciones de Chatwoot
 * (`crm/sincronizador-chatwoot.ts`); este servicio se suscribe a los
 * mensajes que escribe la persona (`alMensajesEntrantes`), antes de que el
 * texto se descarte, y si uno pide la baja la registra en `bajas_campanas`
 * (038) por el hash del teléfono, con auditoría. Desde ese momento ese
 * teléfono queda fuera de toda campaña (`campanas-exclusiones.ts`, motivo
 * «Pidió no recibir mensajes») y se vuelve a mirar justo antes de cada
 * mensaje (`casos-campanas.ts`, `enviarUno`). **No responde nada a la
 * cliente**: confirmar la baja por el chat es otro frente (texto propuesto
 * en el informe del frente). Los mensajes operacionales (recordatorios,
 * confirmaciones) no cambian: la baja es de las campañas.
 *
 * Una baja la levanta solo una persona, con motivo y auditoría (un falso
 * positivo, o el cliente que pide volver a recibir promociones). El texto
 * del mensaje no se guarda: solo qué regla saltó y dónde está el mensaje en
 * Chatwoot.
 */

//*************************************************//
//****  El detector (puro)                     ****//
//*************************************************//

/** Lo que se configura (`CRM_BAJA_CAMPANAS_*`), además de las reglas del código. Ya normalizado. */
export interface ListaBaja {
  /** El mensaje entero (sin saludos, «por favor», «gracias», signos ni emojis) es uno de estos. */
  mensajes: readonly string[];
  /** Frases que, dentro del mensaje, piden la baja. Literales. */
  frases: readonly string[];
  /** Si el mensaje contiene una de estas, las frases y las reglas no cuentan (los mensajes enteros sí). */
  excepciones: readonly string[];
}

/**
 * Mensajes enteros que piden la baja: las palabras de baja de siempre en
 * SMS y WhatsApp («BAJA», «STOP», «SALIR»), en inglés las dos que llegan
 * («unsubscribe», «stop promotions», que es además el texto del botón de
 * baja de marketing de Meta en inglés `[VERIFICAR]` su texto en español) y
 * los cortes secos («basta», «no más»).
 *
 * Fuera a propósito, porque en un negocio son otra cosa: «cancelar» (la
 * cita), «alto» (dolor «alto»), «no» y «no gracias» (rechazan una oferta, no
 * piden la baja), «no me interesa» (ídem; si el negocio quiere que cuente,
 * se añade en `CRM_BAJA_CAMPANAS_MENSAJES`).
 */
export const MENSAJES_BAJA_INICIALES: readonly string[] = [
  'baja',
  'darme de baja',
  'stop',
  'salir',
  'basta',
  'ya basta',
  'no mas',
  'no mas mensajes',
  'no mas publicidad',
  'no mas promociones',
  'unsubscribe',
  'desuscribir',
  'desuscribirme',
  'detener promociones',
  'stop promotions',
];

export interface ReglaBaja {
  id: string;
  /** Lo que cubre, en palabras (se muestra en la pantalla). */
  descripcion: string;
  patron: RegExp;
}

const OBJETO_COMERCIAL =
  '(?:(?:sus|estos?|esos?|los|las|tus|mas)\\s+)?(?:mensajes?|mensajitos?|msjs?|promociones?|promos?|publicidad|informacion|info|notificaciones?|ofertas?|campanas?|novedades|whatsapps?|chats?|spam)\\b';
/** «mensajes de voz», «audios»: es una preferencia de formato, no una baja. */
const NO_ES_FORMATO = '(?!\\s+de\\s+(?:voz|audio))';

/**
 * Frases que piden la baja dentro de un mensaje más largo. Cada una exige
 * una intención explícita sobre los mensajes («no me escriban», «no quiero
 * recibir más promociones», «denme de baja», «sáquenme de la lista»,
 * «revoco mi autorización»). Lo que **no** dispara, a propósito: «bájale el
 * precio», «quiero bajar de peso», «baja la inflamación», «stop, espera»
 * (solo «stop» como mensaje entero), «no me escriben» o «no me han escrito»
 * (es una queja, no una baja), «no me envió la cotización», «no quiero
 * recibir mensajes de voz», «no me interesa», y cualquier frase negada en la
 * misma oración («no quiero darme de baja», «no dejen de escribirme»).
 */
export const REGLAS_BAJA: readonly ReglaBaja[] = [
  {
    id: 'darse-de-baja',
    descripcion: '«darme de baja», «denme de baja», «me doy de baja», «quiero la baja»',
    patron:
      /\b(?:darme|darse|darnos|denme|deme|dame|me\s+doy|nos\s+damos|me\s+quiero\s+dar|quiero\s+dar(?:me)?|quisiera\s+dar(?:me)?|dar)\s+de\s+baja\b|\b(?:quiero|quisiera|deseo|necesito|pido|solicito)\s+(?:la\s+|mi\s+)?baja\b(?!\s+(?:(?:de|del|la|el|las|los|mi|su|tu)\s+){0,3}(?:peso|grasa|medidas|tallas?|kilos?|abdomen|barriga|papada|inflamacion|hinchazon|precio|presion))/,
  },
  {
    id: 'desuscribirse',
    descripcion: '«desuscribirme», «cancelar mi suscripción», «salir de la lista»',
    patron:
      /\bdesuscrib\w*|\bdesinscrib\w*|\bunsubscribe\b|\bcancelar\s+(?:la\s+|mi\s+)?suscripcion\b|\bsalir\s+de\s+(?:(?:la|su|sus|esta|esa)\s+)?(?:lista|listas|difusion|base\s+de\s+datos)\b(?!\s+de\s+espera)/,
  },
  {
    id: 'no-recibir',
    descripcion: '«no quiero recibir más mensajes / promociones / publicidad», «para no recibir más mensajes»',
    patron: new RegExp(
      `\\bno\\s+(?:(?:quiero|quisiera|deseo|me\\s+interesa|necesito)\\s+(?:seguir\\s+)?)?recibi(?:r|endo)\\s+(?:mas\\s+)?${OBJETO_COMERCIAL}${NO_ES_FORMATO}`,
    ),
  },
  {
    id: 'no-quiero-mas',
    descripcion: '«no quiero más mensajes / promociones»',
    patron: new RegExp(`\\bno\\s+(?:quiero|quisiera|deseo|necesito)\\s+mas\\s+${OBJETO_COMERCIAL}${NO_ES_FORMATO}`),
  },
  {
    id: 'no-me-escriban',
    descripcion: '«no me escriban», «no me contacten», «no me molesten», «no me vuelvan a escribir»',
    patron:
      /\bno\s+(?:me\s+|nos\s+)?(?:vuelvan|vuelva|vuelvas)\s+a\s+(?:escribir|contactar|molestar|enviar|mandar)\w*|\bno\s+(?:me|nos)\s+(?:sigan\s+)?(?:escriban|escribas|escriba|contacten|contactes|contacte|molesten|molestes|moleste|escribiendo|contactando|molestando)\b|\bno\s+(?:escriban|molesten|contacten)\s+mas\b|\bno\s+molestar\b|\bno\s+(?:quiero|quisiera|deseo)\s+que\s+(?:me|nos)\s+(?:sigan\s+)?(?:escriban|contacten|molesten|envien|manden|escribiendo|contactando|molestando|enviando|mandando)\b/,
  },
  {
    id: 'no-me-envien',
    descripcion: '«no me envíen / manden más (mensajes, publicidad, nada)»',
    patron:
      /\bno\s+(?:me|nos)\s+(?:sigan\s+)?(?:envien|envies|envie|manden|mandes|mande|enviando|mandando)\s+(?:mas|nada|mensajes?|publicidad|promociones?|informacion|ofertas?|esto|eso|spam)\b/,
  },
  {
    id: 'dejen-de',
    descripcion: '«dejen de escribirme / enviarme / llamarme», «dejar de recibir mensajes»',
    patron: new RegExp(
      '\\b(?:dejen|deja|deje|dejar|dejes)\\s+de\\s+(?:escribirme|enviarme|mandarme|contactarme|molestarme|llamarme|fastidiarme|escribirnos|enviarnos|mandarnos|contactarnos|molestarnos)\\b' +
        `|\\b(?:dejen|deja|deje|dejar|dejes)\\s+de\\s+(?:enviar|mandar|recibir)\\s+${OBJETO_COMERCIAL}`,
    ),
  },
  {
    id: 'borrar-de-la-lista',
    descripcion: '«sáquenme de la lista», «bórrenme de su base de datos», «eliminen mi número»',
    patron:
      /\b(?:borren|borrenme|borreme|borrame|eliminen|eliminenme|elimineme|eliminame|saquen|saquenme|saqueme|sacame|quiten|quitenme|quiteme|quitame|retiren|retirenme|retireme|borrarme|eliminarme|sacarme|quitarme|retirarme|que\s+me\s+(?:borren|eliminen|saquen|quiten|retiren))\s+(?:de\s+)?(?:(?:la|las|su|sus|esta|esa|tu|tus|el|del|mi|mis)\s+)?(?:listas?|base\s+de\s+datos|base|difusion(?:es)?|numero|contactos?|celular|datos)\b(?!\s+de\s+espera)/,
  },
  {
    id: 'revocar',
    descripcion: '«revoco mi autorización», «retiro mi consentimiento»',
    patron:
      /\b(?:revoco|revocar|revocamos|retiro|retirar|retiramos|cancelo)\s+(?:(?:mi|el|la|nuestra|nuestro)\s+)?(?:autorizacion|consentimiento|permiso)\b/,
  },
];

/** Las reglas con la marca `g` para `matchAll`, compiladas una vez (al arrancar se leen miles de mensajes). */
const REGLAS_GLOBALES: readonly { id: string; patron: RegExp }[] = REGLAS_BAJA.map(r => ({ id: r.id, patron: new RegExp(r.patron.source, 'g') }));

/** Lo que se quita alrededor de un mensaje entero: saludos, cortesía, asentimiento. */
const RELLENO = new Set([
  'hola', 'buenas', 'buenos', 'buen', 'dia', 'dias', 'tardes', 'noches', 'por', 'favor', 'porfa', 'porfis', 'porfavor', 'plis', 'please', 'pls',
  'gracias', 'muchas', 'mil', 'ok', 'okay', 'oki', 'vale', 'listo', 'si', 'ya', 'senores', 'senora', 'senor',
]);

/** Lo que niega una frase si va justo antes, en la misma oración. */
const NEGACIONES = new Set(['no', 'nunca', 'jamas', 'tampoco', 'ni']);
/** Cuántas palabras antes de la frase se mira la negación («no se si quiero darme de baja»). */
const VENTANA_NEGACION = 4;

/**
 * Minúsculas, sin tildes, sin signos ni emojis (quedan espacios), con las
 * letras repetidas tres o más veces una sola vez («bajaaaa» → «baja»).
 */
export function normalizarBaja(texto: string): string {
  return texto
    .normalize('NFKC')
    .replace(/[​-‍⁠﻿­]/g, '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/(\p{L})\1{2,}/gu, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** El mensaje entero sin relleno, con las palabras repetidas seguidas una sola vez («baja baja» → «baja»). */
function nucleo(normal: string): string {
  const palabras = normal.split(' ').filter(p => p && !RELLENO.has(p));
  return palabras.filter((p, i) => p !== palabras[i - 1]).join(' ');
}

/** Las oraciones del mensaje: lo que va entre signos de puntuación o saltos de línea. */
function oraciones(texto: string): string[] {
  return texto
    .split(/[.,;:!?¡¿\n\r…]+/u)
    .map(normalizarBaja)
    .filter(Boolean);
}

/** ¿Hay una negación en las palabras de `oracion` justo antes de `inicio`? */
function negadaAntes(oracion: string, inicio: number): boolean {
  const antes = oracion.slice(0, inicio).trim().split(' ').filter(Boolean);
  return antes.slice(-VENTANA_NEGACION).some(p => NEGACIONES.has(p));
}

/** ¿`frase` (normalizada) está en `oracion` como palabras enteras, sin negación delante? */
function fraseSinNegar(oracion: string, frase: string): boolean {
  const relleno = ` ${oracion} `;
  let desde = 0;
  for (;;) {
    const posicion = relleno.indexOf(` ${frase} `, desde);
    if (posicion < 0) return false;
    if (!negadaAntes(oracion, posicion)) return true;
    desde = posicion + 1;
  }
}

export interface BajaDetectada {
  /** `mensaje:<palabra>`, el id de la regla o `frase:<frase>`. */
  regla: string;
}

/**
 * ¿Este mensaje de la persona pide la baja de las campañas? `null` si no.
 * Primero el mensaje entero; después, oración por oración, las reglas y las
 * frases configuradas, salvo que vayan negadas o que el mensaje tenga una
 * excepción configurada.
 */
export function detectarBaja(texto: string | null | undefined, lista: ListaBaja = LISTA_BAJA_VACIA): BajaDetectada | null {
  const normal = normalizarBaja(texto ?? '');
  if (!normal) return null;
  const entero = nucleo(normal);
  for (const mensaje of [...MENSAJES_BAJA_INICIALES, ...lista.mensajes]) {
    if (entero && entero === nucleo(mensaje)) return { regla: `mensaje:${mensaje}`.slice(0, 80) };
  }
  if (lista.excepciones.some(excepcion => ` ${normal} `.includes(` ${excepcion} `))) return null;
  for (const oracion of oraciones(texto ?? '')) {
    for (const regla of REGLAS_GLOBALES) {
      for (const coincidencia of oracion.matchAll(regla.patron)) {
        if (!negadaAntes(oracion, coincidencia.index ?? 0)) return { regla: regla.id };
      }
    }
    for (const frase of lista.frases) {
      if (fraseSinNegar(oracion, frase)) return { regla: `frase:${frase}`.slice(0, 80) };
    }
  }
  return null;
}

export const LISTA_BAJA_VACIA: ListaBaja = { mensajes: [], frases: [], excepciones: [] };

//*************************************************//
//****  Configuración (entorno)                ****//
//*************************************************//

export const VARIABLE_BAJA_MENSAJES = 'CRM_BAJA_CAMPANAS_MENSAJES';
export const VARIABLE_BAJA_FRASES = 'CRM_BAJA_CAMPANAS_FRASES';
export const VARIABLE_BAJA_EXCEPCIONES = 'CRM_BAJA_CAMPANAS_EXCEPCIONES';
/** Cómo se nombra cada lista en los avisos de la pantalla. */
const NOMBRE_LISTA_BAJA: Readonly<Record<string, string>> = {
  [VARIABLE_BAJA_MENSAJES]: 'los mensajes de baja',
  [VARIABLE_BAJA_FRASES]: 'las frases de baja',
  [VARIABLE_BAJA_EXCEPCIONES]: 'las excepciones de baja',
};
const MAXIMO_POR_LISTA = 100;
/** El ajuste de «Cómo reconocemos que alguien no quiere más campañas» de cada lista. */
const PARAMETRO_DE_LISTA: Readonly<Record<string, string>> = {
  [VARIABLE_BAJA_MENSAJES]: 'mensajes',
  [VARIABLE_BAJA_FRASES]: 'frases',
  [VARIABLE_BAJA_EXCEPCIONES]: 'excepciones',
};

/** La lista configurada, normalizada, con avisos de lo que no se entendió. Separador: «|» o salto de línea. */
export function listaBajaDesdeEntorno(entorno: NodeJS.ProcessEnv = process.env): { lista: ListaBaja; avisos: string[] } {
  const avisos: string[] = [];
  const leer = (variable: string): string[] => {
    // La lista que guardó el negocio en Campañas (195) manda; sin ella, la del servidor.
    const delNegocio = listaNegocio('bajas_campanas', PARAMETRO_DE_LISTA[variable] ?? '');
    const crudo = delNegocio ? delNegocio.join('\n') : (entorno[variable] ?? '');
    const valores: string[] = [];
    for (const parte of crudo.split(/[|\n]/)) {
      if (!parte.trim()) continue;
      const normal = normalizarBaja(parte);
      if (normal.length < 2 || normal.length > 80) {
        avisos.push(`En ${NOMBRE_LISTA_BAJA[variable] ?? 'la lista de bajas'}, «${parte.trim().slice(0, 40)}» no se usa (de 2 a 80 letras).`);
        continue;
      }
      if (!valores.includes(normal)) valores.push(normal);
    }
    if (valores.length > MAXIMO_POR_LISTA) {
      avisos.push(`De ${NOMBRE_LISTA_BAJA[variable] ?? 'la lista de bajas'} solo se usan las primeras ${MAXIMO_POR_LISTA}.`);
      return valores.slice(0, MAXIMO_POR_LISTA);
    }
    return valores;
  };
  return {
    lista: { mensajes: leer(VARIABLE_BAJA_MENSAJES), frases: leer(VARIABLE_BAJA_FRASES), excepciones: leer(VARIABLE_BAJA_EXCEPCIONES) },
    avisos,
  };
}

/** La lista que se relee en cada uso: el negocio la cambia en Campañas sin reiniciar nada. */
export function listaBajaViva(entorno: NodeJS.ProcessEnv = process.env): { lista: ListaBaja; avisos: string[] } {
  return {
    get lista() {
      return listaBajaDesdeEntorno(entorno).lista;
    },
    get avisos() {
      return listaBajaDesdeEntorno(entorno).avisos;
    },
  };
}

/** Token de la lista configurada. Las pruebas pasan la suya. */
export const LISTA_BAJA = Symbol('ListaBajaCampanas');

//*************************************************//
//****  El registro (base y auditoría)         ****//
//*************************************************//

type Consulta = Pick<BaseDatos, 'query'>;

/** ¿Ese teléfono (hash) tiene una baja activa en la cuenta? */
export async function bajaActiva(db: Consulta, cuentaId: string, telefonoHash: string): Promise<boolean> {
  const filas = await db.query(
    `SELECT 1 FROM bajas_campanas WHERE cuenta_id = $1 AND telefono_hash = $2 AND levantada_en IS NULL LIMIT 1`,
    [cuentaId, telefonoHash],
  );
  return filas.rows.length > 0;
}

/** Lo que dice el CRM si no está leyendo Chatwoot: sin esa lectura no ve las bajas. */
export const SIN_LECTURA_DE_BAJAS =
  'El CRM no está leyendo las conversaciones de Chatwoot ahora: sin esa lectura no vemos quién escribió «BAJA» por WhatsApp, y no se envía ninguna campaña.';

export interface PersonaDeBaja {
  tipo: 'cliente' | 'lead';
  id: string;
  /** Solo el primer nombre. */
  nombre: string | null;
}

export interface BajaVista {
  id: string;
  regla: string;
  escritoEn: string;
  registradaEn: string;
  conversacion: string;
  levantada: { en: string; por: string | null; motivo: string } | null;
  /** una persona revisó el mensaje y confirma que es una baja de verdad. */
  confirmada: { en: string; por: string | null } | null;
  personas: PersonaDeBaja[];
}

export interface VistaBajas {
  activas: number;
  /** Las últimas 100. */
  items: BajaVista[];
  /** la cuenta de Chatwoot, para armar el enlace al chat de cada baja. */
  cuentaChatwoot: string | null;
  /** Si el CRM está leyendo Chatwoot (sin eso no ve bajas nuevas). */
  lecturaActiva: boolean;
  /** no está leyendo porque la lectura arranca (primera pasada): se dice en neutro. */
  conectando: boolean;
  lista: {
    mensajes: string[];
    reglas: { id: string; descripcion: string }[];
    frases: string[];
    excepciones: string[];
  };
  avisos: string[];
}

@Injectable()
export class CasosBajasCampanas implements OnModuleInit {
  private readonly log = new Logger('BajasCampanas');
  private readonly configuracion: { lista: ListaBaja; avisos: string[] };
  /** La lista de ahora (la del negocio, si la guardó; si no, la del servidor). */
  private get lista(): ListaBaja {
    return this.configuracion.lista;
  }
  private get avisos(): string[] {
    return this.configuracion.avisos;
  }
  /** Los registros van en fila, uno detrás de otro: el oyente del sincronizador no espera. */
  private cola: Promise<unknown> = Promise.resolve();
  private cuentaCache: { id: string | null; expira: number } | null = null;

  constructor(
    private readonly db: BaseDatos,
    private readonly auditor: Auditor,
    private readonly cifrador: Cifrador,
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?: SincronizadorChatwoot | null,
    @Optional() @Inject(LISTA_BAJA) configuracion?: { lista: ListaBaja; avisos: string[] } | null,
    @Optional() @Inject(LectorChatwoot) private readonly lector?: LectorChatwoot | null,
  ) {
    this.configuracion = configuracion ?? listaBajaViva();
    if (this.avisos.length > 0) this.log.warn(this.avisos.join(' '));
  }

  onModuleInit(): void {
    this.sincronizador?.alMensajesEntrantes(lectura => {
      this.cola = this.cola
        .then(() => this.registrar(lectura))
        .catch(error => this.log.warn(`No se pudo registrar una baja: ${error instanceof Error ? error.message : String(error)}`));
    });
  }

  /** Espera a que se registre lo que ya llegó (pruebas y cierre ordenado). */
  async alDia(): Promise<void> {
    await this.cola;
  }

  /** ¿El CRM está leyendo Chatwoot? Sin eso no ve las bajas nuevas, y no se envía. */
  lecturaActiva(): boolean {
    return Boolean(this.sincronizador?.estado().disponible);
  }

  /** ¿la lectura de Chatwoot está arrancando (primera pasada en curso)? No es una falla. */
  lecturaConectando(): boolean {
    return !this.lecturaActiva() && Boolean(this.sincronizador?.estado().conectando);
  }

  /**
   * Registra las bajas que haya en los mensajes de una conversación. Solo si
   * la identidad es un teléfono (WhatsApp). Idempotente por mensaje: releer la
   * conversación (al arrancar se relee todo) no duplica ni reactiva una baja
   * que una persona levantó. Devuelve cuántas bajas nuevas.
   */
  async registrar(lectura: MensajesEntrantes, cuentaIdDada?: string): Promise<number> {
    if (!lectura.porTelefono || !lectura.identidadHash) return 0;
    const detectadas = lectura.mensajes
      .map(m => ({ mensaje: m, baja: detectarBaja(m.texto, this.lista) }))
      .filter((d): d is { mensaje: (typeof lectura.mensajes)[number]; baja: BajaDetectada } => d.baja !== null);
    if (detectadas.length === 0) return 0;
    const cuentaId = cuentaIdDada ?? (await this.cuentaDeChatwoot());
    if (!cuentaId) return 0;
    let nuevas = 0;
    for (const { mensaje, baja } of detectadas) {
      const id = randomUUID();
      const insertada = await this.db.query<{ id: string }>(
        `INSERT INTO bajas_campanas (id, cuenta_id, canal, telefono_hash, regla, conversacion_externa, mensaje_externo, bandeja_externa, escrito_en)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (cuenta_id, conversacion_externa, mensaje_externo) DO NOTHING
         RETURNING id`,
        [
          id,
          cuentaId,
          CANAL_CAMPANAS,
          lectura.identidadHash,
          baja.regla,
          String(lectura.conversacionId),
          String(mensaje.id),
          String(lectura.bandejaId),
          new Date(mensaje.en),
        ],
      );
      // la baja retira la autorización comercial («responde BAJA cuando
      // quieras», texto de la plantilla). Se intenta aunque la baja ya
      // estuviera (idempotente por mensaje): así un retiro que no llegó a
      // escribirse se escribe al releer la conversación.
      await registrarRetiroPorBaja(this.db, this.auditor, cuentaId, String(lectura.conversacionId), String(mensaje.id));
      if (insertada.rows.length === 0) continue;
      nuevas += 1;
      const personas = await this.personasDe(cuentaId, lectura.identidadHash);
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'campana_baja_por_whatsapp',
        recurso: 'baja_campanas',
        recursoId: id,
        solicitudId: randomUUID(),
        despues: {
          canal: CANAL_CAMPANAS,
          regla: baja.regla,
          conversacion: String(lectura.conversacionId),
          mensaje: String(mensaje.id),
          escritoEn: new Date(mensaje.en).toISOString(),
          clientes: personas.filter(p => p.tipo === 'cliente').map(p => p.id),
          leads: personas.filter(p => p.tipo === 'lead').map(p => p.id),
        },
      });
    }
    return nuevas;
  }

  async listar(contexto: Contexto): Promise<VistaBajas> {
    const cuentaId = exigirCuenta(contexto);
    const activas = await this.db.query<{ total: number }>(
      `SELECT count(DISTINCT telefono_hash)::int AS total FROM bajas_campanas WHERE cuenta_id = $1 AND levantada_en IS NULL`,
      [cuentaId],
    );
    const filas = await this.db.query<FilaBaja>(
      `SELECT b.id, b.regla, b.escrito_en, b.registrada_en, b.conversacion_externa, b.telefono_hash,
              b.levantada_en, b.motivo_levantamiento, u.nombre_completo AS levantada_por_nombre,
              b.mensaje_externo, b.confirmada_en, cu.nombre_completo AS confirmada_por_nombre
       FROM bajas_campanas b LEFT JOIN usuarios u ON u.id = b.levantada_por
       LEFT JOIN usuarios cu ON cu.id = b.confirmada_por
       WHERE b.cuenta_id = $1
       ORDER BY b.escrito_en DESC, b.id LIMIT 100`,
      [cuentaId],
    );
    const items: BajaVista[] = [];
    for (const fila of filas.rows) items.push(await this.vista(cuentaId, fila));
    return {
      activas: activas.rows[0]?.total ?? 0,
      items,
      cuentaChatwoot: this.sincronizador?.estado().cuentaChatwoot ?? null,
      lecturaActiva: this.lecturaActiva(),
      conectando: this.lecturaConectando(),
      lista: {
        mensajes: [...MENSAJES_BAJA_INICIALES, ...this.lista.mensajes],
        reglas: REGLAS_BAJA.map(r => ({ id: r.id, descripcion: r.descripcion })),
        frases: [...this.lista.frases],
        excepciones: [...this.lista.excepciones],
      },
      avisos: [...this.avisos],
    };
  }

  /**
   * Levanta una baja: ese teléfono vuelve a poder recibir campañas (si no
   * tiene otra baja activa ni otra exclusión). Solo una persona, con motivo.
   */
  async levantar(contexto: Contexto, id: string, cuerpo: unknown): Promise<BajaVista> {
    const cuentaId = exigirCuenta(contexto);
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos esa baja.');
    const motivo = leerMotivo(cuerpo);
    const actual = await this.db.query<FilaBaja>(
      `SELECT id, regla, escrito_en, registrada_en, conversacion_externa, telefono_hash, levantada_en, motivo_levantamiento,
              NULL AS levantada_por_nombre, mensaje_externo, confirmada_en, NULL AS confirmada_por_nombre
       FROM bajas_campanas WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId],
    );
    const fila = actual.rows[0];
    if (!fila) throw new ErrorNoEncontrado('No encontramos esa baja.');
    if (fila.levantada_en) throw new ErrorReglaNegocio('Esa baja ya está levantada.');
    await this.db.query(
      `UPDATE bajas_campanas SET levantada_en = now(), levantada_por = $3, motivo_levantamiento = $4
       WHERE id = $1 AND cuenta_id = $2 AND levantada_en IS NULL`,
      [id, cuentaId, contexto.actor.id, motivo],
    );
    await this.auditor.registrar({
      cuentaId,
      actorId: contexto.actor.id,
      accion: 'campana_baja_levantada',
      recurso: 'baja_campanas',
      recursoId: id,
      solicitudId: contexto.solicitudId,
      antes: { regla: fila.regla, escritoEn: new Date(fila.escrito_en).toISOString(), conversacion: fila.conversacion_externa },
      despues: { motivo },
    });
    const releida = await this.db.query<FilaBaja>(
      `SELECT b.id, b.regla, b.escrito_en, b.registrada_en, b.conversacion_externa, b.telefono_hash,
              b.levantada_en, b.motivo_levantamiento, u.nombre_completo AS levantada_por_nombre,
              b.mensaje_externo, b.confirmada_en, cu.nombre_completo AS confirmada_por_nombre
       FROM bajas_campanas b LEFT JOIN usuarios u ON u.id = b.levantada_por
       LEFT JOIN usuarios cu ON cu.id = b.confirmada_por WHERE b.id = $1`,
      [id],
    );
    return this.vista(cuentaId, releida.rows[0]!);
  }

  /** una persona revisó el mensaje y confirma la baja (queda en la auditoría). Sin efecto sobre el envío: la baja ya frena. */
  async confirmar(contexto: Contexto, id: string): Promise<BajaVista> {
    const cuentaId = exigirCuenta(contexto);
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos esa baja.');
    const hecho = await this.db.query(
      `UPDATE bajas_campanas SET confirmada_en = COALESCE(confirmada_en, now()), confirmada_por = COALESCE(confirmada_por, $3)
       WHERE id = $1 AND cuenta_id = $2 AND levantada_en IS NULL RETURNING id`,
      [id, cuentaId, contexto.actor.id],
    );
    if (hecho.rows.length === 0) throw new ErrorReglaNegocio('Esa baja no existe o ya se levantó.');
    await this.auditor.registrar({
      cuentaId, actorId: contexto.actor.id, accion: 'campana_baja_confirmada', recurso: 'baja_campanas', recursoId: id,
      solicitudId: contexto.solicitudId,
    });
    return this.vistaDe(cuentaId, id);
  }

  /** el texto del mensaje que disparó la baja, leído de Chatwoot (el CRM no lo guarda). */
  async mensajeDe(contexto: Contexto, id: string): Promise<{ texto: string | null; disponible: boolean }> {
    const cuentaId = exigirCuenta(contexto);
    if (!ES_UUID.test(id)) throw new ErrorNoEncontrado('No encontramos esa baja.');
    const fila = await this.db.query<{ conversacion_externa: string; mensaje_externo: string }>(
      `SELECT conversacion_externa, mensaje_externo FROM bajas_campanas WHERE id = $1 AND cuenta_id = $2`,
      [id, cuentaId],
    );
    const baja = fila.rows[0];
    if (!baja) throw new ErrorNoEncontrado('No encontramos esa baja.');
    if (!this.lector?.configurado()) return { texto: null, disponible: false };
    try {
      const respuesta = await this.lector.mensajesDesde(Number(baja.conversacion_externa), Number(baja.mensaje_externo));
      if (!respuesta.ok) return { texto: null, disponible: false };
      const hallado = (respuesta.mensajes as { id?: number; content?: string | null }[]).find(m => String(m.id) === baja.mensaje_externo);
      return { texto: hallado?.content ? hallado.content.slice(0, 500) : null, disponible: Boolean(hallado) };
    } catch {
      return { texto: null, disponible: false };
    }
  }

  private async vistaDe(cuentaId: string, id: string): Promise<BajaVista> {
    const releida = await this.db.query<FilaBaja>(
      `SELECT b.id, b.regla, b.escrito_en, b.registrada_en, b.conversacion_externa, b.telefono_hash,
              b.levantada_en, b.motivo_levantamiento, u.nombre_completo AS levantada_por_nombre,
              b.mensaje_externo, b.confirmada_en, cu.nombre_completo AS confirmada_por_nombre
       FROM bajas_campanas b LEFT JOIN usuarios u ON u.id = b.levantada_por
       LEFT JOIN usuarios cu ON cu.id = b.confirmada_por WHERE b.id = $1`,
      [id],
    );
    return this.vista(cuentaId, releida.rows[0]!);
  }

  private async vista(cuentaId: string, fila: FilaBaja): Promise<BajaVista> {
    return {
      id: fila.id,
      regla: fila.regla,
      escritoEn: new Date(fila.escrito_en).toISOString(),
      registradaEn: new Date(fila.registrada_en).toISOString(),
      conversacion: fila.conversacion_externa,
      confirmada: fila.confirmada_en ? { en: new Date(fila.confirmada_en).toISOString(), por: fila.confirmada_por_nombre } : null,
      levantada: fila.levantada_en
        ? { en: new Date(fila.levantada_en).toISOString(), por: fila.levantada_por_nombre, motivo: fila.motivo_levantamiento ?? '' }
        : null,
      personas: await this.personasDe(cuentaId, fila.telefono_hash),
    };
  }

  /** Clientes y leads de la cuenta con ese teléfono (hash), con su primer nombre. Sin teléfono ni apellidos. */
  private async personasDe(cuentaId: string, telefonoHash: string): Promise<PersonaDeBaja[]> {
    const filas = await this.db.query<{ tipo: 'cliente' | 'lead'; id: string; nombre_cifrado: string | null }>(
      `SELECT 'cliente' AS tipo, id, nombres_cifrado AS nombre_cifrado FROM clientes WHERE cuenta_id = $1 AND telefono_hash = $2
       UNION ALL
       SELECT 'lead' AS tipo, id, nombre_cifrado FROM leads WHERE cuenta_id = $1 AND telefono_hash = $2
       ORDER BY tipo DESC, id
       LIMIT 20`,
      [cuentaId, telefonoHash],
    );
    return filas.rows.map(f => ({ tipo: f.tipo, id: f.id, nombre: this.nombre(f.nombre_cifrado) }));
  }

  private nombre(cifrado: string | null): string | null {
    if (!cifrado) return null;
    try {
      return primerNombre(this.cifrador.descifrar(cifrado));
    } catch {
      return null;
    }
  }

  /** La cuenta de Chatwoot es la cuenta activa del CRM (misma regla que `CasosConversaciones` y el scoring), con caché de 60 s. */
  private async cuentaDeChatwoot(): Promise<string | null> {
    const ahora = Date.now();
    if (!this.cuentaCache || ahora >= this.cuentaCache.expira) {
      const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en LIMIT 1`);
      this.cuentaCache = { id: fila.rows[0]?.id ?? null, expira: ahora + 60_000 };
    }
    return this.cuentaCache.id;
  }
}

interface FilaBaja {
  id: string;
  regla: string;
  escrito_en: Date | string;
  registrada_en: Date | string;
  conversacion_externa: string;
  telefono_hash: string;
  levantada_en: Date | string | null;
  motivo_levantamiento: string | null;
  levantada_por_nombre: string | null;
  mensaje_externo: string;
  confirmada_en: Date | string | null;
  confirmada_por_nombre: string | null;
}

const ES_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Levantar una baja exige decir por qué: de 5 a 300 caracteres. */
function leerMotivo(cuerpo: unknown): string {
  const valor = cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo) ? (cuerpo as Record<string, unknown>).motivo : undefined;
  const motivo = typeof valor === 'string' ? valor.trim() : '';
  if (motivo.length < 5 || motivo.length > 300) {
    throw new ErrorValidacion('Di por qué se levanta la baja.', [
      { campo: 'motivo', mensaje: 'Entre 5 y 300 caracteres: p. ej. «el cliente pidió por escrito volver a recibir promociones».' },
    ]);
  }
  return motivo;
}

/** Lo que registra `app.module.ts`: la lista leída del entorno y el servicio. */
export function proveedoresBajasCampanas(entorno: NodeJS.ProcessEnv = process.env): Provider[] {
  return [{ provide: LISTA_BAJA, useValue: listaBajaViva(entorno) }, CasosBajasCampanas];
}
