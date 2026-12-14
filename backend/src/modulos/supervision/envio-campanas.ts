import { ZONA_HORARIA, inicioDiaEnZona } from '../../nucleo/zona';
import { Logger, type Provider } from '@nestjs/common';
import { variablesDelCuerpo } from '../../comun/contratos';
import { estadoDelInterruptor, modoDelInterruptor, parametroNegocio } from '../interruptores/estado';
import { diaSemanaBogota, esHabil, FESTIVOS_NACIONALES, fechaBogota } from '../protocolos/motor-protocolos';
// presupuesto de mensajería con alerta 80/100 % (prerrequisito 4).
import { type ConfigPresupuesto, presupuestoActivo, presupuestoDesdeEntorno, PRESUPUESTO_SIN_TARIFA } from './campanas-presupuesto';

/**
 * Envío real de campañas.
 *
 * Aquí vive todo lo que decide **si** se puede enviar y **con qué**: el
 * interruptor `CRM_ENVIO_CAMPANAS` (apagado por defecto), la configuración
 * explícita que exige encendido, la ventana horaria, el primer nombre que
 * rellena {{1}} y la marca de los datos de ejemplo. El recorrido por lotes está
 * en `casos-campanas.ts` (`despachar`).
 *
 * Sin dependencias de `casos-campanas.ts`: este archivo es la base y aquel lo
 * importa (y reexporta `OPCIONES_ENVIO_CAMPANAS` para quien ya lo usaba).
 */

//*****************************************************//
//****  Interruptor y configuración (puerta humana) ****//
//*****************************************************//

/** El interruptor. Solo `encendido` envía; vacío, `apagado` o cualquier otro valor, no. */
export const INTERRUPTOR_ENVIO_CAMPANAS = 'CRM_ENVIO_CAMPANAS';
/** Id de la bandeja de WhatsApp de la línea en Chatwoot. Obligatoria encendido. */
export const VARIABLE_BANDEJA_CAMPANAS = 'CRM_ENVIO_CAMPANAS_BANDEJA';
/** Tope duro de envíos por campaña y por día (hora del negocio). */
export const VARIABLE_TOPE_DIARIO = 'CRM_ENVIO_CAMPANAS_TOPE_DIARIO';
/** Destinatarios por lote; cada «Enviar» manda un lote. */
export const VARIABLE_LOTE = 'CRM_ENVIO_CAMPANAS_LOTE';
/** Ritmo: mensajes por minuto dentro del lote. */
export const VARIABLE_POR_MINUTO = 'CRM_ENVIO_CAMPANAS_POR_MINUTO';
/** mensajes en curso a la vez en el envío en segundo plano (el ritmo sigue mandando). */
export const VARIABLE_EN_PARALELO = 'CRM_ENVIO_CAMPANAS_EN_PARALELO';
/**
 * freno suave para la IA. Si en la bandeja de campañas hay más de estas conversaciones esperando respuesta
 * de la IA (leídas de Chatwoot por el CRM), el envío espera a que bajen. 0 lo apaga.
 */
export const VARIABLE_FRENO_IA = 'CRM_ENVIO_CAMPANAS_FRENO_IA';

/**
 * Valores por defecto. y («no pongas topes… la máquina tiene buenos
 * recursos»): sin tope diario práctico (100.000 por campaña y día; máximo 1.000.000), 1.200 mensajes por minuto
 * (máximo 6.000) y 16 en curso a la vez (máximo 64): 1.000 personas salen en pocos minutos, lo que tarde Chatwoot en
 * crear cada mensaje. El único límite real es el de Meta por número (el «nivel de mensajería» de la línea, según su
 * calidad; una línea puede estar en calidad verde y haber mandado cientos de mensajes): el texto de los niveles no está
 * descargado `[VERIFICAR]`. El freno de la IA (150 conversaciones esperando) solo baja el ritmo si la IA se atrasa.
 * Antes: 1.000/día, 60/min y 6 en curso (inicial); 50/día y 20/min.
 */
export const TOPE_DIARIO_POR_DEFECTO = 100_000;
export const LOTE_POR_DEFECTO = 10;
export const POR_MINUTO_POR_DEFECTO = 1200;
export const EN_PARALELO_POR_DEFECTO = 16;
export const FRENO_IA_POR_DEFECTO = 150;
const TOPE_DIARIO_MAXIMO = 1_000_000;
const POR_MINUTO_MAXIMO = 6000;
const EN_PARALELO_MAXIMO = 64;
const FRENO_IA_MAXIMO = 100_000;
/**
 * Un lote se manda dentro de la petición de «Enviar»: tiene que caber en
 * menos de lo que aguanta el proxy del panel (`frontend-crm/nginx.conf` no
 * fija `proxy_read_timeout`; el valor por defecto de nginx, `[VERIFICAR]`).
 * Con 45 s de ritmo como máximo, el lote se recorta si no cabe.
 */
const SEGUNDOS_MAXIMOS_POR_LOTE = 45;

/** Apagado (`CRM_ENVIO_CAMPANAS` distinto de «encendido»).: sin el nombre de la variable en la pantalla. */
export const ENVIO_APAGADO =
  'El envío de campañas está apagado: puedes escribirlas y aprobarlas, pero no sale ningún mensaje. Lo enciendes en Campañas › «Enviar las campañas por WhatsApp».';
/** Apagado porque el servidor lo frena: el negocio no lo puede encender. */
export const ENVIO_FRENADO =
  'El envío de campañas está apagado desde el servidor por seguridad: puedes escribirlas y aprobarlas, pero no sale ningún mensaje.';
export const ENVIO_SIN_BANDEJA =
  'El envío está encendido, pero falta elegir la línea de WhatsApp por la que salen las campañas: no se envía nada.';
export const ENVIO_SIN_TOKEN =
  'El envío está encendido, pero falta el usuario con el que el CRM escribe en Chatwoot: no se envía nada.';
export const ENVIO_SIN_CHATWOOT =
  'El envío está encendido, pero Chatwoot no está conectado al CRM: no se envía nada. Su estado se ve en Conexiones.';
/** sin leer Chatwoot el CRM no ve las bajas por WhatsApp (prerrequisito 6). */
export const ENVIO_SIN_LECTURA_CHATWOOT =
  'El envío está encendido, pero el CRM no está leyendo las conversaciones de Chatwoot: sin esa lectura no vemos quién pidió la baja por WhatsApp, y no se envía nada.';
export function envioBandejaNoLeida(bandeja: string, leidas: string): string {
  return `El envío está encendido, pero el CRM no lee la línea de las campañas (${bandeja}; lee ${leidas}): no veríamos las respuestas «BAJA», y no se envía nada.`;
}

export type EstadoInterruptorEnvio = 'apagado' | 'sin_configurar' | 'encendido';

/** Lo que el CRM sabe del envío al arrancar, para la pantalla y para los mensajes de «Enviar». */
export interface EstadoEnvioCampanas {
  estado: EstadoInterruptorEnvio;
  /** El interruptor vale `encendido`. */
  encendido: boolean;
  /** Encendido y con toda la configuración que exige. */
  configurado: boolean;
  /** Por qué no envía (`null` si puede). */
  motivo: string | null;
  variable: typeof INTERRUPTOR_ENVIO_CAMPANAS;
  bandeja: string | null;
  topeDiario: number;
  lote: number;
  porMinuto: number;
  /** mensajes en curso a la vez en segundo plano. */
  enParalelo: number;
  /** conversaciones esperando a la IA a partir de las que el envío espera (0 = sin freno). */
  frenoIa: number;
  ventana: string;
  // sin `costo` (lo que cuesta un mensaje no se dice en el panel).
  /** Avisos de configuración que no impiden arrancar (valores que no se entienden). */
  avisos: string[];
  /**
   * presupuesto de mensajería del mes (prerrequisito 4). Importes
   * en millonésimas; `activo` solo con tarifa y presupuesto (vacíos por
   * defecto: sin tarifa descargada no hay alerta ni pausa).
   */
  presupuesto: ConfigPresupuesto & { activo: boolean; motivo: string | null };
}

/**
 * Activación del envío real. `CasosCampanas` solo envía si este proveedor está
 * registrado, y solo lo registra `proveedoresEnvioCampanas` con el interruptor
 * encendido y la configuración completa.
 *
 * Estado de los prerrequisitos que se medían en el código (`casos-campanas.ts`
 * hasta; spec en
 *),
 * uno por uno, tras (los que cambió R3 lo
 * dicen):
 *
 * 1. Plantilla de marketing aprobada y el número en Chatwoot.
 *    **Código hecho**: solo sale una campaña con plantilla propia aprobada en
 * el CRM y aprobada en la bandeja de Chatwoot, por la bandeja que se
 *    configura aparte. **Operación pendiente** (responsable): aprobarla en
 *    Meta y tener el número en Chatwoot.
 * 2. Ventana horaria y frecuencia (Ley 2300/2023 Arts. 3 y 5; texto
 * descargado, ver `VENTANA_LEGAL`). **Hecho**: la ventana
 *    del piso de la spec (lun–vie 7–19, sáb 8–15, nunca domingos ni festivos)
 *    y un contacto comercial por día y por persona (mismo teléfono, entre
 * campañas). los festivos salen de una sola lista
 *    (`FESTIVOS_NACIONALES` de `motor-protocolos.ts`) y `FESTIVOS_CONOCIDOS_HASTA`
 *    se deriva de ella; E-P4 (K-25) la amplió hasta el fin de 2027
 *    con la Ley 51 de 1983. **Falta**: estrecharla por configuración
 * (`[PENDIENTE CLIENTE]`), topes semanales o mensuales.
 * 3. Kill switch por campaña. **Hecho**: «Detener envío» y
 *    «Reanudar», revisado antes de cada mensaje. **Falta** el ensayo en
 *    staging con evidencia (spec l.81-83).
 * 4. Presupuesto con alerta al 80 % y pausa al 100 %. 
 *    **mecanismo hecho, sin tarifa** (`campanas-presupuesto.ts`): costo por
 *    mensaje (`CRM_ENVIO_CAMPANAS_COSTO_MENSAJE`) y presupuesto del mes
 *    (`CRM_ENVIO_CAMPANAS_PRESUPUESTO_MES`) configurables y **vacíos** por
 *    defecto; vacíos, no hay alerta ni pausa y la pantalla lo dice. Con los
 *    dos: alerta al 80 % (registrada y auditada una vez por mes) y pausa al
 *    100 % antes de cada mensaje y dentro de la reserva. **Falta**: la tarifa
 *    descargada de Meta, el presupuesto (Gerencia) y a qué roles se avisa
 *    (`[PENDIENTE CLIENTE]`). Sigue el tope diario por campaña.
 * 5. Envío en dos fases. **Hecho**: se reserva el envío con un token antes de
 *    llamar, se confirma con ese token después; lo reservado y sin confirmar
 *    (el proceso murió a mitad) se cierra como fallido y **nunca** se repite.
 *    «Enviado» es «Chatwoot lo aceptó» (Chatwoot manda a Meta en un trabajo
 * aparte).: **conciliado aparte**, sin tocar el
 *    envío: `TrabajoEntregasCampanas` le pregunta a Chatwoot si Meta lo
 *    entregó, si se leyó o por qué no llegó (`envios_campana.entrega_*`, 113).
 * 6. Opt-out por palabra clave o enlace. **palabra
 *    clave hecha** (`campanas-baja.ts`): el CRM lee lo que escribe la persona
 *    en Chatwoot y, si pide la baja («BAJA», «STOP», «no me escriban más»…;
 *    lista inicial razonada y ampliable con `CRM_BAJA_CAMPANAS_*`), la registra
 *    por teléfono con auditoría; queda fuera de toda campaña y se vuelve a
 *    mirar antes de cada mensaje. Sin leer Chatwoot (o sin la bandeja de la
 *    línea en esa lectura) no se envía. Una baja la levanta una persona, con
 *    motivo. **Falta**: el enlace de baja, la confirmación al cliente por
 *    el chat (texto propuesto, otro frente) y el webhook `user_preferences`
 *    de Meta («Stop promotions» desde los ajustes de WhatsApp).
 * 7. Opt-in comercial distinto del consentimiento de datos.
 * **Hecho por ** («Solo con plantilla»;
 *    `campanas-autorizacion.ts`, migración 053): «Sí, acepto» a la plantilla
 *    `autorizacion_novedades_v1` enviada por el CRM registra la
 *    autorización; «No, gracias», el rechazo; BAJA, el retiro. Toda campaña
 *    exige la autorización vigente, salvo la propia plantilla de autorización,
 *    que sale a quien no ha respondido. **Por qué**: el consentimiento de
 *    datos no es una aceptación explícita de promociones (Ley 2300/2023 Art. 5
 *    par. 2). El consentimiento de datos se sigue exigiendo además, como hasta
 *    hoy (ver `calcularExclusiones`). **Falta**: confirmar al cliente por el
 *    chat y que el agente de IA no tome «Sí, acepto» por el consentimiento de
 *    datos si la conversación está con el bot (otro frente). **Puerta:** no
 *    sale la primera campaña de autorización sin medir antes, en la bandeja 5,
 *    qué responde el agente a «Sí, acepto», «No, gracias» y «BAJA».
 * 8. Evidencia por envío. **Hecho**: `id_externo`, `conversacion_externa`, el
 *    contenido exacto (cifrado) y la plantilla (036); las variables {{n}} se
 *    rellenan ({{1}} = primer nombre).
 * 9. Concurrencia. **Hecho en el código**: la reserva es una sola sentencia
 *    `UPDATE … WHERE reservado_en IS NULL`, que PostgreSQL no deja ganar a dos.
 *    Probada con dos envíos simultáneos sobre PGlite (una sesión). **Falta**
 *    la prueba contra PostgreSQL 16 real.
 * 10. Índice de consentimiento en `auditoria`. **Hecho** (036).
 * 11. «Escribió y sigue sin respuesta» para clientes registrados (vive en
 *     Chatwoot). **No hecho.**
 * 12. Segmentación de. **No hecho** (fuera de este frente).
 * 13. Filtro de contenido sensible. **hecho** (`campanas-contenido.ts`):
 *     promesas de resultado, diagnósticos y datos de salud, e indicaciones
 * de dosis o medicamentos. no bloquea: es un aviso que quien
 *     aprueba la campaña (o manda la plantilla a Meta) marca como revisado;
 *     sin esa marca no se aprueba, y al enviar se comprueba que nada del texto
 *     que sale quedó sin revisar. Las variables solo llevan el primer nombre.
 *     Lo que no detecta está escrito en el archivo; lo cubren la persona que
 *     aprueba y Meta.
 * 14. Detector de montos. **reforzado** (`contienePrecio`,
 *     `casos-campanas.ts`): normaliza ancho completo, espacios raros,
 *     invisibles y teclas de emoji; emojis de dinero, «gratis», «cuotas»,
 *     cifras cortas en contexto de precio… y se mira también en los ejemplos
 *     de la plantilla que van a Meta. «Sin falsos negativos» no se puede
 * prometer: lo que no detecta está escrito junto a la regla.
 *     ya no decide: un precio o una oferta en una campaña es lo normal y no da
 * aviso (y la regla son de las respuestas de la IA).
 * 15. Parámetros y categoría. **Hecho**: la categoría es la de la plantilla en
 *     la bandeja y las variables viajan por el puerto.
 * 16. Costo estimado: la pantalla dice «[VERIFICAR] tarifa de Meta». Umbral
 *     masivo: cada «Enviar» manda **un lote**: una persona decide cada lote.
 *     Ensayo en staging: pendiente.
 * 18. Cola. **Parcial**: el lote va dentro de la petición, acotado a 45 s, con
 * los cortes revisados antes de cada mensaje. BullMQ: pendiente.
 * «Enviar campaña» deja la campaña en marcha y
 *     `TrabajoEnvioCampanas` (proceso de la API) manda todo lo pendiente, lote a
 *     lote, al ritmo y con el tope diario de aquí; la persona confirma una vez.
 *
 * Encender el interruptor es la puerta humana; lo que sigue «no hecho» es lo
 * que el equipo acepta a sabiendas al encenderlo.
 */
export const OPCIONES_ENVIO_CAMPANAS = Symbol('OpcionesEnvioCampanas');

/** Lo que sabe el CRM del interruptor (siempre registrado; lo lee la pantalla). */
export const ESTADO_ENVIO_CAMPANAS = Symbol('EstadoEnvioCampanas');

export interface OpcionesEnvioCampanas {
  /**
   * Plantilla para campañas sin plantilla propia. En producción va vacía: una
   * campaña sin plantilla propia aprobada no sale.
   */
  plantilla: string;
  /** Destinatarios por lote. Cada lote reevalúa exclusiones y consentimiento. Por defecto 100. */
  tamanoLote?: number;
  /** Lotes por cada «Enviar». En producción, 1; sin valor, todos. */
  lotesPorEnvio?: number;
  /** Tope duro de envíos por campaña y día del negocio. Por defecto `TOPE_DIARIO_POR_DEFECTO`. */
  topeDiario?: number;
  /** Pausa entre mensajes (ritmo). Por defecto 0. */
  intervaloMs?: number;
  /** mensajes en curso a la vez (envío en segundo plano). Por defecto 1: uno detrás de otro. */
  enParalelo?: number;
  /** freno suave de la IA (conversaciones esperando su respuesta). `null` o 0: sin freno. */
  frenoIa?: number | null;
  /** cuántas conversaciones esperan a la IA ahora (pruebas). Sin él, las de la lectura de Chatwoot. */
  esperandoIa?: () => number | null;
  /** Bandeja de Chatwoot por la que sale. Sin ella, la del conector. */
  bandeja?: string;
  /** Mirar la ventana horaria del piso legal (spec P5 l.55). En producción, sí. */
  ventanaLegal?: boolean;
  /** presupuesto del mes (alerta al 80 %, pausa al 100 %). Sin tarifa o sin presupuesto, no hay ni alerta ni pausa. */
  presupuesto?: ConfigPresupuesto | null;
  /** Reloj (pruebas). */
  reloj?: () => Date;
  /** Espera entre mensajes (pruebas). */
  dormir?: (ms: number) => Promise<void>;
}

function entero(valor: string | undefined, porDefecto: number, minimo: number, maximo: number): number | null {
  const texto = (valor ?? '').trim();
  if (texto === '') return porDefecto;
  if (!/^\d+$/.test(texto)) return null;
  const n = Number(texto);
  return n >= minimo && n <= maximo ? n : null;
}

/** Lee el entorno. No lanza: un valor raro deja el envío sin configurar y lo dice. */
export function estadoEnvioDesdeEntorno(entorno: NodeJS.ProcessEnv = process.env): EstadoEnvioCampanas {
  const avisos: string[] = [];
  // Lo enciende el negocio en Campañas (interruptor `envio_campanas`, 195); `CRM_ENVIO_CAMPANAS` queda de freno.
  const valor = modoDelInterruptor('envio_campanas', entorno);
  if (valor === 'desconocido') {
    avisos.push('El interruptor del envío de campañas tiene un valor que no entendemos: queda apagado.');
  }
  const encendido = valor === 'encendido';
  const bandejaCruda = (entorno[VARIABLE_BANDEJA_CAMPANAS] ?? '').trim();
  const bandeja = /^\d+$/.test(bandejaCruda) ? bandejaCruda : null;
  // El tope que guardó el negocio junto al interruptor manda; sin él, el del servidor.
  const topeCrm = parametroNegocio('envio_campanas', 'tope_diario', entorno);
  const topeDiario = topeCrm.origen === 'crm' ? topeCrm.valor : entero(entorno[VARIABLE_TOPE_DIARIO], TOPE_DIARIO_POR_DEFECTO, 1, TOPE_DIARIO_MAXIMO);
  const porMinuto = entero(entorno[VARIABLE_POR_MINUTO], POR_MINUTO_POR_DEFECTO, 1, POR_MINUTO_MAXIMO);
  const loteCrudo = entero(entorno[VARIABLE_LOTE], LOTE_POR_DEFECTO, 1, 100);
  const enParalelo = entero(entorno[VARIABLE_EN_PARALELO], EN_PARALELO_POR_DEFECTO, 1, EN_PARALELO_MAXIMO);
  const frenoIa = entero(entorno[VARIABLE_FRENO_IA], FRENO_IA_POR_DEFECTO, 0, FRENO_IA_MAXIMO);
  const presupuesto = presupuestoDesdeEntorno(entorno);
  avisos.push(...presupuesto.avisos);

  const base = {
    encendido,
    variable: INTERRUPTOR_ENVIO_CAMPANAS,
    bandeja,
    topeDiario: topeDiario ?? TOPE_DIARIO_POR_DEFECTO,
    porMinuto: porMinuto ?? POR_MINUTO_POR_DEFECTO,
    enParalelo: enParalelo ?? EN_PARALELO_POR_DEFECTO,
    frenoIa: frenoIa ?? FRENO_IA_POR_DEFECTO,
    ventana: VENTANA_LEGAL,
    avisos,
    presupuesto: {
      ...presupuesto.config,
      activo: presupuestoActivo(presupuesto.config),
      motivo: presupuestoActivo(presupuesto.config) ? null : PRESUPUESTO_SIN_TARIFA,
    },
  } satisfies Partial<EstadoEnvioCampanas>;
  const maximoLote = Math.max(1, Math.floor((SEGUNDOS_MAXIMOS_POR_LOTE * (porMinuto ?? POR_MINUTO_POR_DEFECTO)) / 60));
  const lote = Math.min(loteCrudo ?? LOTE_POR_DEFECTO, maximoLote);
  if (loteCrudo !== null && loteCrudo > maximoLote) {
    avisos.push(`Un lote de ${loteCrudo} mensajes no cabe en ${SEGUNDOS_MAXIMOS_POR_LOTE} s a ${base.porMinuto} por minuto: se mandan ${lote} por lote.`);
  }

  if (!encendido) {
    // apagado no bloquea nada, pero un presupuesto que no se entiende se dice.
    avisos.push(...presupuesto.faltas);
    const motivo = estadoDelInterruptor('envio_campanas', entorno).origen === 'freno' ? ENVIO_FRENADO : ENVIO_APAGADO;
    return { ...base, lote, estado: 'apagado', configurado: false, motivo };
  }

  const faltas: string[] = [];
  const url = (entorno.CHATWOOT_URL ?? '').trim();
  const token = (entorno.CHATWOOT_TOKEN ?? '').trim();
  const cuenta = (entorno.CHATWOOT_CUENTA_ID ?? '').trim();
  if (!url || !token || !cuenta) faltas.push(ENVIO_SIN_CHATWOOT);
  if (!(entorno.CHATWOOT_TOKEN_ENVIO ?? '').trim()) faltas.push(ENVIO_SIN_TOKEN);
  if (!bandeja) faltas.push(ENVIO_SIN_BANDEJA);
  if (topeDiario === null) faltas.push(`El tope diario de envíos está mal configurado (va de 1 a ${TOPE_DIARIO_MAXIMO}): sin tope claro no se envía.`);
  if (porMinuto === null) faltas.push(`El ritmo de envíos por minuto está mal configurado (va de 1 a ${POR_MINUTO_MAXIMO}): sin ritmo claro no se envía.`);
  if (loteCrudo === null) faltas.push('El tamaño del lote de envío está mal configurado (va de 1 a 100): sin lote claro no se envía.');
  if (enParalelo === null) faltas.push(`Las campañas que salen a la vez están mal configuradas (va de 1 a ${EN_PARALELO_MAXIMO}): no se envía.`);
  if (frenoIa === null) faltas.push(`El freno de envíos por carga de la IA está mal configurado (va de 0 a ${FRENO_IA_MAXIMO}): no se envía.`);
  // un presupuesto o una tarifa que no se entienden no se ignoran.
  faltas.push(...presupuesto.faltas);
  // las bajas por WhatsApp (prerrequisito 6) se leen de Chatwoot. Sin esa lectura, o sin la bandeja de la línea en ella, no se ven.
  if ((entorno.CRM_LEER_CHATWOOT ?? '').trim().toLowerCase() === 'apagado') faltas.push(ENVIO_SIN_LECTURA_CHATWOOT);
  const bandejasLeidas = (entorno.CHATWOOT_BANDEJAS_CRM ?? '').trim();
  if (bandeja && bandejasLeidas) {
    const leidas = bandejasLeidas.split(',').map(x => x.trim());
    if (!leidas.includes(bandeja)) faltas.push(envioBandejaNoLeida(bandeja, bandejasLeidas));
  }
  if (faltas.length > 0) return { ...base, lote, estado: 'sin_configurar', configurado: false, motivo: faltas.join(' ') };
  return { ...base, lote, estado: 'encendido', configurado: true, motivo: null };
}

/** Las opciones del envío real, solo si está encendido y configurado. */
export function opcionesDesdeEstado(estado: EstadoEnvioCampanas): OpcionesEnvioCampanas | null {
  if (estado.estado !== 'encendido' || !estado.bandeja) return null;
  return {
    plantilla: '',
    tamanoLote: estado.lote,
    lotesPorEnvio: 1,
    topeDiario: estado.topeDiario,
    intervaloMs: Math.ceil(60_000 / estado.porMinuto),
    enParalelo: estado.enParalelo,
    frenoIa: estado.frenoIa,
    bandeja: estado.bandeja,
    ventanaLegal: true,
    // solo con tarifa y presupuesto (si no, no hay alerta ni pausa: no se pasa nada).
    ...(estado.presupuesto.activo
      ? {
          presupuesto: {
            costoMensaje: estado.presupuesto.costoMensaje,
            presupuestoMes: estado.presupuesto.presupuestoMes,
            moneda: estado.presupuesto.moneda,
          },
        }
      : {}),
  };
}

/**
 * El estado y las opciones «vivos»: se recalculan en cada uso, porque el negocio enciende y apaga el envío en el CRM
 * sin reiniciar nada. Quien recibe esta marca la resuelve con {@link estadoVigente} y {@link opcionesVigentes}; las
 * pruebas siguen pasando un estado y unas opciones fijos.
 */
export const ENVIO_VIVO = Symbol('EnvioVivo');
export interface EnvioVivo {
  readonly [ENVIO_VIVO]: NodeJS.ProcessEnv;
}

export function esEnvioVivo(valor: unknown): valor is EnvioVivo {
  return typeof valor === 'object' && valor !== null && ENVIO_VIVO in valor;
}

/** El estado de ahora: el fijo que se inyectó o, si es vivo, el que dicen ahora el entorno y el negocio. */
export function estadoVigente(inyectado: EstadoEnvioCampanas | EnvioVivo | null | undefined): EstadoEnvioCampanas | null {
  if (esEnvioVivo(inyectado)) return estadoEnvioDesdeEntorno(inyectado[ENVIO_VIVO]);
  return inyectado ?? null;
}

/** Las opciones de ahora: las fijas que se inyectaron o, si son vivas, las del estado de ahora (null: no envía). */
export function opcionesVigentes(inyectado: OpcionesEnvioCampanas | EnvioVivo | null | undefined): OpcionesEnvioCampanas | null {
  if (esEnvioVivo(inyectado)) return opcionesDesdeEstado(estadoEnvioDesdeEntorno(inyectado[ENVIO_VIVO]));
  return inyectado ?? null;
}

/**
 * El estado y las opciones fijos de un momento: **apagado no se registra `OPCIONES_ENVIO_CAMPANAS`** y
 * `CasosCampanas` no envía. Lo usan las pruebas para montar los casos con un entorno dado.
 */
export function proveedoresEnvioCampanas(entorno: NodeJS.ProcessEnv = process.env): Provider[] {
  const estado = estadoEnvioDesdeEntorno(entorno);
  if (estado.avisos.length > 0) new Logger('EnvioCampanas').warn(estado.avisos.join(' '));
  const proveedores: Provider[] = [{ provide: ESTADO_ENVIO_CAMPANAS, useValue: estado }];
  const opciones = opcionesDesdeEstado(estado);
  if (opciones) proveedores.push({ provide: OPCIONES_ENVIO_CAMPANAS, useValue: opciones });
  return proveedores;
}

/**
 * Lo que registra `app.module.ts`: el estado y las opciones vivos (ver {@link ENVIO_VIVO}). Apagado,
 * `opcionesVigentes` da null y `CasosCampanas` no envía; la pantalla dice por qué.
 */
export function proveedoresEnvioCampanasVivos(entorno: NodeJS.ProcessEnv = process.env): Provider[] {
  const estado = estadoEnvioDesdeEntorno(entorno);
  if (estado.avisos.length > 0) new Logger('EnvioCampanas').warn(estado.avisos.join(' '));
  const vivo: EnvioVivo = { [ENVIO_VIVO]: entorno };
  return [
    { provide: ESTADO_ENVIO_CAMPANAS, useValue: vivo },
    { provide: OPCIONES_ENVIO_CAMPANAS, useValue: vivo },
  ];
}

//*************************************************//
//****  Ventana horaria (spec de P5 l.55)      ****//
//*************************************************//

/**
 * Ventana por defecto para contactar con fines comerciales: lunes a viernes de 7:00 a 19:00 y sábados de 8:00 a 15:00,
 * nunca domingos ni festivos. Es un piso prudente; cada negocio debe ajustarlo a la normativa de su país.
 */
export const VENTANA_LEGAL = 'lunes a viernes de 7:00 a 19:00 y sábados de 8:00 a 15:00, hora del negocio; nunca domingos ni festivos';

/**
 * Último día que cubre la lista de festivos del CRM
 * (`modulos/protocolos/motor-protocolos.ts`, `FESTIVOS_NACIONALES`, citada en
 *. Después de esa fecha el CRM no sabe qué días son festivos y
 * no envía: ante la duda, no se escribe.
 *
 * se **deriva** de aquella lista (su último festivo), que es la
 * única fuente de festivos del CRM: al ampliarla, esta fecha se mueve sola.
 * E-P4 (K-25): la lista llega al 2027-12-25 (2027 sale de la Ley 51
 * de 1983, descargada; ver el comentario de `FESTIVOS_NACIONALES`). Después de
 * ese día no sale ninguna campaña y la pantalla dice por qué, hasta que se
 * pegue la lista del año siguiente.
 */
export const FESTIVOS_CONOCIDOS_HASTA: string = [...FESTIVOS_NACIONALES].sort().reverse()[0] ?? '9999-12-31';

function minutoBogota(momento: Date): number {
  const partes = new Intl.DateTimeFormat('en-GB', {
    timeZone: ZONA_HORARIA,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(momento);
  const hora = Number(partes.find(p => p.type === 'hour')?.value ?? '0');
  const minuto = Number(partes.find(p => p.type === 'minute')?.value ?? '0');
  return hora * 60 + minuto;
}

/** `null` si `momento` está dentro de la ventana; si no, por qué no se envía. */
export function fueraDeVentana(momento: Date): string | null {
  const fecha = fechaBogota(momento);
  const prefijo = 'Fuera del horario de envío';
  if (fecha > FESTIVOS_CONOCIDOS_HASTA) {
    // Ante la duda no se envía; hay que pegar en el CRM los festivos del año siguiente (`FESTIVOS_NACIONALES`).
    return `${prefijo}: el calendario de festivos del CRM llega hasta el ${FESTIVOS_CONOCIDOS_HASTA} y no sabe si hoy (${fecha}) es festivo. No se envía hasta actualizarlo.`;
  }
  const dia = diaSemanaBogota(momento);
  if (dia === 0) return `${prefijo}: los domingos no se envían mensajes comerciales (${VENTANA_LEGAL}).`;
  if (!esHabil(momento)) return `${prefijo}: hoy (${fecha}) es festivo (${VENTANA_LEGAL}).`;
  const minuto = minutoBogota(momento);
  const [desde, hasta] = dia === 6 ? [8 * 60, 15 * 60] : [7 * 60, 19 * 60];
  if (minuto < desde || minuto >= hasta) return `${prefijo}: ${VENTANA_LEGAL}.`;
  return null;
}

/** Medianoche (zona del negocio) del día de `momento`. */
export function inicioDelDiaBogota(momento: Date): Date {
  return inicioDiaEnZona(fechaBogota(momento));
}

//*************************************************//
//****  Variables: solo datos permitidos       ****//
//*************************************************//

/**
 * Las variables que el CRM sabe rellenar, y con qué. **Solo el primer
 * nombre**, y nada sensible (encargo; spec de P5 l.43: sin
 * diagnósticos ni planes). Una plantilla que pide {{2}} o más no sale.
 */
export const VARIABLES_PERMITIDAS: Readonly<Record<number, 'primer_nombre'>> = { 1: 'primer_nombre' };

/** Las variables del cuerpo que el CRM no sabe rellenar con un dato permitido. */
export function variablesNoPermitidas(cuerpo: string | null | undefined): number[] {
  return variablesDelCuerpo(cuerpo ?? '').filter(n => !(n in VARIABLES_PERMITIDAS));
}

/** Marcas de datos inventados en el nombre de una persona (demo, semilla y cierre). */
const MARCAS_DE_PERSONA_INVENTADA = /\[EJEMPLO\]|\(ejemplo\)|\(demo\)/i;

export function nombreInventado(nombre: string | null | undefined): boolean {
  return MARCAS_DE_PERSONA_INVENTADA.test(nombre ?? '');
}

/**
 * El primer nombre para {{1}}: la primera palabra del nombre, si es una
 * palabra de letras (con tildes, apóstrofo o guion) de 2 a 30, con mayúscula
 * inicial. Un número, un correo, un emoji o una inicial no es un nombre:
 * `null`, y ese destinatario no recibe el mensaje (queda fallido con motivo).
 * Nunca el apellido, el teléfono ni nada más.
 */
export function primerNombre(nombreCompleto: string | null | undefined): string | null {
  const texto = (nombreCompleto ?? '').normalize('NFC').trim();
  if (!texto || nombreInventado(texto)) return null;
  const primera = texto.split(/\s+/)[0] ?? '';
  if (!/^\p{L}[\p{L}'’-]{1,29}$/u.test(primera)) return null;
  return primera.charAt(0).toLocaleUpperCase('es-CO') + primera.slice(1).toLocaleLowerCase('es-CO');
}

/** El cuerpo con {{n}} sustituido por los valores (posición n−1). Lo que se guarda como contenido exacto. */
export function rellenarCuerpo(cuerpo: string, valores: readonly string[]): string {
  return cuerpo.replace(/\{\{\s*(\d+)\s*\}\}/g, (entera, n: string) => valores[Number(n) - 1] ?? entera);
}

/**
 * R3 F-CW-CAMP (F-18): ¿le queda al texto alguna variable sin rellenar
 * (`{{1}}`, `{{ 2 }}`, `{{nombre}}`)? El salió a un cliente un
 * «Hola 1,»: nada que se parezca a una variable sale tal cual.
 */
export function quedanVariables(texto: string | null | undefined): boolean {
  return /\{\{[^{}]*\}\}/.test(texto ?? '');
}

//*************************************************//
//****  Datos de ejemplo: nunca salen          ****//
//*************************************************//

/**
 * Mismas marcas que `casos-plantillas-whatsapp.ts` (`PREFIJO_EJEMPLO`,
 * `MARCA_EJEMPLO`); aquí sin importarlas para no cerrar un ciclo de módulos
 * (aquel importa `casos-campanas.ts`). Una prueba fija que coinciden.
 */
export const PREFIJO_PLANTILLA_EJEMPLO = 'ejemplo_';
export const MARCA_DATO_EJEMPLO = '[EJEMPLO]';

/**
 * ¿La campaña usa algo inventado? Plantilla `ejemplo_…` o con
 * «[EJEMPLO]» en la descripción, campaña o segmento con «[EJEMPLO]». Se usa
 * antes de enviar y antes de cada mensaje; la base tiene su propia barrera
 * (`envio_campana_ejemplo_no_sale`, 036).
 */
export function campanaDeEjemplo(campana: {
  nombre?: string | null;
  plantilla_nombre?: string | null;
  plantilla_descripcion?: string | null;
  segmento_nombre?: string | null;
}): boolean {
  return (
    (campana.plantilla_nombre ?? '').startsWith(PREFIJO_PLANTILLA_EJEMPLO) ||
    (campana.plantilla_descripcion ?? '').includes(MARCA_DATO_EJEMPLO) ||
    (campana.nombre ?? '').includes(MARCA_DATO_EJEMPLO) ||
    (campana.segmento_nombre ?? '').includes(MARCA_DATO_EJEMPLO)
  );
}

export const EJEMPLO_NO_SE_ENVIA =
  'Esta campaña usa un dato de ejemplo ([EJEMPLO]: la plantilla, su nombre o su segmento): nunca se envía, ni con el envío encendido. Crea una campaña con datos reales.';
