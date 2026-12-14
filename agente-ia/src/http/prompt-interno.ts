import { timingSafeEqual } from 'crypto';
import {
  BadRequestException,
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  Inject,
  Injectable,
  Logger,
  Optional,
  Query,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { TONOS_AGENTE, type ContextoAgente, type TonoAgente } from '../comun/contratos';
import type { Cerebro } from '../conocimiento/cerebro';
import { CerebroAgente } from '../conocimiento/cerebro-agente';
import type { Fragmento } from '../conocimiento/conocimiento';
import { RESPUESTA_NEUTRA } from '../conocimiento/redaccion-cerebro';
import { instrucciones, MOTIVOS_MODELO, PLAZO_MODELO_MS } from '../llm/agente-llm';
import { mensajeFijo, textosDelAgente } from '../nucleo/textos-agente';
import { MOTIVOS_TEMA_SENSIBLE } from '../llm/indicacion-negocio';
import { avisoDatos } from '../motor/negocio';
import { RESPUESTAS_INICIALES } from '../motor/guardas';
import {
  reglasPorDefecto,
  TEXTO_AGENDA_COMPLETA,
  TEXTO_TEMA_SENSIBLE_A_PERSONA,
  TEXTO_PASO_A_PERSONA,
  TEXTO_RIESGO_VITAL,
  TEXTO_EMERGENCIA,
  textoPrecioServicio,
} from '../motor/reglas';
import { Configuracion } from '../nucleo/configuracion';
import { estadoOperacion, revisorDelEntorno, type OperacionCrm } from '../nucleo/operacion';
import { configuracionAbuso, VARIABLE_PROTECCION, VARIABLES_ABUSO, type ConfiguracionAbuso } from '../abuso/configuracion';
import { PUERTO_CRM } from '../turnos/puertos';
import { armarPrompt, type PromptArmado } from '../cerebro/instrucciones';
import { lineaAsesoraOfrecida, lineaPersonaInsiste, lineaPrecioSinDar, lineaTrasTraspaso, lineaVueltaDePersona, motivosConLaObligatoria, NOMBRE_TEXTO_NEGOCIO, textosNegocio, type CampoTextoNegocio } from '../cerebro/textos-negocio';
import { FORMATO_RESPUESTA } from '../cerebro/afirmaciones';
import { ConfiguracionIaEnCaliente, type ConfiguracionIaEfectiva } from '../nucleo/config-ia';
import { ETIQUETA_IA_APAGADA, presentacion, TRASPASO } from '../turnos/decidir';

/**
 * (pedido del cliente: «que él pueda ver el prompt
 * principal del agente que está funcionando, también en Chatwoot»; el
 * responsable eligió «Verlo en Chatwoot», solo lectura).
 *
 * `GET /interno/prompt?tono=<tono>&costo=<valor de la asesoría en COP>`: lo
 * que usa ESTE agente, el que corre, para que el CRM lo enseñe en el panel y en
 * la Dashboard App «Prompt de la IA». Solo lectura: no hay ninguna ruta para
 * cambiar nada desde aquí.
 *
 * Qué devuelve:
 *  · el prompt principal (instrucciones del sistema) tal como lo arma
 *    `instrucciones()` de `llm/agente-llm.ts` —la MISMA función que usa cada
 *    turno, llamada aquí con el tono y el valor de la asesoría que el CRM da
 *    para la cuenta del agente—, con marcadores {{…}} en lo que cambia en cada
 *    mensaje (el bloque del cerebro y el conocimiento recuperados) y sin nada de
 *    ninguna cliente; además, lo que cambia según el mensaje (variantes);
 *  · un resumen legible de las reglas que van por código y mandan sobre el
 * modelo (guardas, urgencias…), con los textos fijos
 *    tal como están en el código (se importan, no se copian);
 *  · la versión del cerebro y su conteo por estado;
 *  · el modelo configurado (el alias del gateway, nunca la clave);
 *  · los interruptores de una LISTA BLANCA explícita (`INTERRUPTORES`), con el
 *    valor que usa el agente (el de `Configuracion`), nunca un volcado del
 *    entorno; y, como segunda defensa, se descarta cualquier entrada cuyo
 *    nombre parezca de un secreto o cuyo valor coincida con uno;
 *  · el sha desplegado, si el contenedor lo recibe (`AGENTE_SHA`).
 *
 * Protección (medida): el agente no tenía rutas internas con
 * token —solo el webhook firmado de Chatwoot y `/salud`—; las rutas internas
 * de este despliegue son las del CRM (`/api/interno/agente/*`,
 * `backend/src/nucleo/guardia-servicio.ts`). Esta va igual que aquellas, con
 * las mismas tres capas: `Authorization: Bearer <AGENTE_TOKEN_SERVICIO>`
 * comparado en tiempo constante (el mismo token que el agente ya usa para
 * hablar con el CRM, `Configuracion.crm.token`); Caddy solo deja pasar
 * `/webhooks/chatwoot` en el sitio `agente.`; y el CRM llega por la red Docker
 * `interna` (`http://agente-ia:4100`).
 */

/** La ruta, para el CRM y las pruebas. */
export const RUTA_PROMPT_INTERNO = 'interno/prompt';

/** Lo que va en cada mensaje y no se conoce de antemano (marcadores {{…}}). */
export const MARCADOR_CEREBRO =
  '{{CEREBRO del NEGOCIO: en cada mensaje, las piezas del cerebro recuperadas para ese mensaje, con su estado (VIGENTE, CONTRADICTORIA o POR CONFIRMAR)}}';
export const MARCADOR_FRAGMENTO: Fragmento = {
  clave: '{{CLAVE}}',
  servicio: null,
  titulo: '{{TÍTULO}}',
  texto: '{{TEXTO PUBLICADO POR EL NEGOCIO QUE SE RECUPERA PARA CADA MENSAJE (hasta 5 fragmentos)}}',
};

/** Tope del valor de la asesoría que se acepta en la consulta (COP). */
const COSTO_MAXIMO = 100_000_000;

//*****************************************************************//
//****  Interruptores: lista blanca explícita                    ****//
//*****************************************************************//

export interface Interruptor {
  variable: string;
  /** El valor que usa el agente que corre (el de `Configuracion`, con su valor por defecto aplicado). */
  valor: string;
  /** Si la variable no está escrita en el entorno (vale su valor por defecto). */
  porDefecto: boolean;
  efecto: string;
}

interface Entrada {
  variable: string;
  valor: (c: Configuracion, entorno: Record<string, string | undefined>) => string;
  efecto: string;
}

/** La protección contra el abuso según el entorno (sin avisos: el arranque ya avisó). */
function abusoDe(e: Record<string, string | undefined>): ConfiguracionAbuso {
  return configuracionAbuso({ ...e });
}

const EFECTO_ABUSO: Readonly<Record<Exclude<keyof ConfiguracionAbuso, 'activo'>, string>> = {
  ventanaMin: 'Minutos de la ventana de los límites de mensajes y de la repetición.',
  mensajesConversacion: 'Mensajes de una conversación en la ventana antes de pedir que escriba en uno solo (luego, silencio).',
  mensajesContacto: 'Lo mismo para un contacto (todas sus conversaciones).',
  llamadasConversacionDia: 'Llamadas al modelo de una conversación en 24 h; después responde el motor sin el modelo.',
  llamadasContactoDia: 'Lo mismo para un contacto.',
  intentos: 'Intentos de abuso (fuera de tema, manipulación, relleno) que abren la pausa sin el modelo.',
  ventanaIntentosMin: 'Minutos en que se cuentan esos intentos.',
  pausaMin: 'Minutos sin el modelo para ese contacto tras los intentos (lo protegido sigue).',
  repeticiones: 'El mismo mensaje (o casi) estas veces en la ventana es repetición.',
  caracteresMensaje: 'Un mensaje más largo que esto y sin tema del negocio no va al modelo.',
};

/**
 * La lista blanca. Solo interruptores y topes que no son secretos; nada de
 * claves, tokens, secretos, contraseñas ni URLs (las de las bases y Redis
 * llevan la contraseña). Añadir una entrada es cambiar esta lista y su prueba
 * (`test/prompt-interno.test.ts` fija los nombres exactos).
 */
export const INTERRUPTORES: readonly Entrada[] = [
  { variable: 'LLM_MODELO', valor: (c) => c.llm.aliasDeepseek ?? c.llm.modelo, efecto: 'Alias de DeepSeek en el gateway LiteLLM (llm-gateway).' },
  // T3: el proveedor del modelo y el respaldo (llm/proveedores.ts).
  { variable: 'LLM_PROVEEDOR', valor: (c) => c.llm.proveedor ?? 'deepseek', efecto: 'Proveedor principal del modelo (deepseek, anthropic, openai o gemini); el modelo real de cada uno lo fija el gateway.' },
  { variable: 'LLM_RESPALDO', valor: (c) => (c.llm.respaldo?.length ? c.llm.respaldo.join(',') : '(sin respaldo)'), efecto: 'Proveedores que responden, en orden, si el principal falla dentro del plazo del turno. Vacío: sin respaldo.' },
  { variable: 'LLM_TURNOS_CONVERSACION', valor: (c) => String(c.llm.turnosConversacion), efecto: 'Turnos con el modelo por conversación en 24 h; después responde el motor de reglas.' },
  {
    variable: 'AGENTE_CEREBRO',
    // Fase T: «herramientas» se muestra tal cual (enciende además el cerebro con herramientas, src/cerebro/).
    valor: (c, e) => ((e['AGENTE_CEREBRO'] ?? '').trim().toLowerCase() === 'herramientas' ? 'herramientas' : c.cerebro),
    efecto: 'El cerebro del negocio (reglas y respuestas modelo de las asesoras). Apagado, el agente responde sin él. herramientas: además redacta el cerebro con herramientas. El panel del CRM puede cambiar el modo de redacción por turno (ver «operacion»).',
  },
  { variable: 'AGENTE_REVISOR', valor: (_c, e) => revisorDelEntorno(e), efecto: 'El revisor por tramos de lo que redacta el cerebro con herramientas. El panel del CRM puede cambiarlo por turno (ver «operacion»).' },
  // Fase T (abuso visible): la protección contra el abuso (src/abuso), con su valor efectivo del entorno. El panel del CRM
  // puede cambiar la protección y seis de los topes por turno (ver «operacion»).
  { variable: VARIABLE_PROTECCION, valor: (_c, e) => (abusoDe(e).activo ? 'encendido' : 'apagado'), efecto: 'Protección contra el abuso del agente (manipulación, fuera de tema, repetición, topes). Nunca corta riesgo vital, síntomas ni pedir una persona.' },
  ...(Object.entries(VARIABLES_ABUSO) as [Exclude<keyof ConfiguracionAbuso, 'activo'>, string][]).map(([campo, variable]) => ({
    variable,
    valor: (_c: Configuracion, e: Record<string, string | undefined>) => String(abusoDe(e)[campo]),
    efecto: EFECTO_ABUSO[campo],
  })),
  { variable: 'AGENTE_CEREBRO_POR_CONFIRMAR', valor: (c) => c.porConfirmar, efecto: 'neutra: lo POR CONFIRMAR no se afirma (respuesta neutra y nota). afirmar: se dice el texto modelo de las asesoras, por código.' },
  { variable: 'AGENTE_PIDE_PERSONA', valor: (c) => c.pidePersona, efecto: 'Sin efecto: quien pide una persona pasa de inmediato, con cualquier valor.' },
  { variable: 'AGENTE_EQUIPO_POR_AREA', valor: (c) => c.equipoPorArea.modo, efecto: '. apagado: no anota el área. anotar: anota el área de interés en la conversación. asignar: además, la pasa al equipo del área.' },
  { variable: 'AGENTE_HORARIO_IA', valor: (c) => c.horarioIa.modo, efecto: 'Solo respaldo: el horario de la IA se edita en «Inteligencia artificial › Horarios › Cuándo responde la IA»; esta variable cuenta solo si el agente nunca leyó el CRM. 24-7: a cualquier hora; en-horario: solo en la ventana.' },
  { variable: 'AGENTE_HORARIO_IA_VENTANA', valor: (c, e) => (c.horarioIa.ventana.length ? (e['AGENTE_HORARIO_IA_VENTANA'] ?? '').trim() : '(sin ventana)'), efecto: 'Respaldo: franjas de la IA en hora del negocio; solo cuenta con AGENTE_HORARIO_IA=en-horario y sin haber leído nunca el CRM.' },
  { variable: 'AGENTE_VOZ', valor: (c) => (c.voz.motivoApagado && c.voz.motivoApagado !== 'AGENTE_VOZ=apagado' ? `${c.voz.modo} (${c.voz.motivoApagado})` : c.voz.modo), efecto: 'Notas de voz con ElevenLabs además del texto. Sin la clave o la voz queda apagada aunque diga produccion.' },
  { variable: 'AGENTE_VOZ_CADA', valor: (c) => String(c.voz.cadaRespuestas), efecto: 'Con la voz encendida, lleva nota de voz una de cada N respuestas de la conversación.' },
  { variable: 'AGENTE_VOZ_PROBABILIDAD_AUDIO', valor: (c) => String(c.voz.probabilidadConAudio), efecto: 'De las respuestas a una nota de voz del cliente, el porcentaje que va también en nota de voz (100 = siempre). A quien escribe se le responde solo por escrito.' },
  { variable: 'AGENTE_VOZ_TRANSCRIPCION', valor: (c) => (c.voz.transcripcion ? 'encendido' : 'apagado'), efecto: 'Transcribir las notas de voz del cliente (solo con AGENTE_VOZ=produccion).' },
  { variable: 'ELEVENLABS_MODELO_TTS', valor: (c) => c.voz.modeloTts, efecto: 'Modelo de ElevenLabs para hablar.' },
  { variable: 'ELEVENLABS_MODELO_STT', valor: (c) => c.voz.modeloStt, efecto: 'Modelo de ElevenLabs para transcribir.' },
  { variable: 'AGENTE_MATERIAL', valor: (c) => (c.material.documentos ? 'documentos' : 'apagado'), efecto: 'Enviar tras la respuesta el PDF de términos de la asesoría y el enlace de la política de retracto.' },
  { variable: 'AGENTE_MATERIAL_IMAGENES', valor: (c) => (c.material.imagenes ? 'encendido' : 'apagado'), efecto: 'Enviar fotos de antes y después (además, solo con H-036 VIGENTE en el cerebro).' },
  { variable: 'TURNOS_RETENCION_DIAS', valor: (c) => String(c.retencionTurnosDias), efecto: 'Días que se guardan las trazas de los turnos.' },
  // la biblioteca de audios aprobados de las asesoras (la ruta del manifiesto no se enseña).
  { variable: 'AGENTE_AUDIOS_BIBLIOTECA', valor: (c) => (c.audios?.biblioteca ? 'encendido' : 'apagado'), efecto: 'Enviar el audio aprobado de una asesora (manifiesto AGENTE_AUDIOS_MANIFIESTO) cuando la respuesta explica su tema, en vez de la voz sintética; una vez por tema y conversación.' },
];

/**
 * Nombres que no se enseñan nunca, aunque alguien los ponga en la lista: claves,
 * tokens, secretos, contraseñas, URLs y DSN. `LLM_TOKENS_DIA` no cae aquí (es
 * un tope): `_TOKEN` solo cuenta seguido de `_` o al final.
 */
export const NOMBRE_DE_SECRETO = /(KEY|_TOKEN(_|$)|^TOKEN|SECRET|CLAVE|PASS|PWD|_URL$|^URL|DSN|HMAC|JWT|CIFRADO|PRIVAD|PRIVATE|CREDENCIAL|COOKIE|SESSION)/i;

/** Los valores secretos que tiene el agente en memoria: ninguno puede salir por aquí. */
function valoresSecretos(c: Configuracion): string[] {
  return [
    c.llm.clave,
    c.voz.clave,
    c.crm.token,
    c.chatwoot.tokenBot,
    c.chatwoot.secretoBot,
    c.chatwoot.tokenLectura,
    c.claveCola ? c.claveCola.toString('hex') : null,
    c.databaseUrl,
    c.redisUrl,
    c.redisVolatilUrl,
  ].filter((v): v is string => typeof v === 'string' && v.length >= 6);
}

/** Los interruptores de la lista blanca y cuántos se descartaron por la segunda defensa (debe ser 0). */
export function interruptores(c: Configuracion, entorno: Record<string, string | undefined>): { lista: Interruptor[]; omitidos: number } {
  const secretos = valoresSecretos(c);
  const lista: Interruptor[] = [];
  let omitidos = 0;
  for (const entrada of INTERRUPTORES) {
    const valor = String(entrada.valor(c, entorno)).slice(0, 300);
    if (NOMBRE_DE_SECRETO.test(entrada.variable) || secretos.some((s) => valor.includes(s))) {
      omitidos += 1;
      continue;
    }
    lista.push({ variable: entrada.variable, valor, porDefecto: (entorno[entrada.variable] ?? '').trim() === '', efecto: entrada.efecto });
  }
  return { lista, omitidos };
}

//*****************************************************************//
//****  El prompt principal                                      ****//
//*****************************************************************//

export interface Seccion {
  titulo: string;
  texto: string;
}

export interface Variante {
  condicion: string;
  /** Líneas que aparecen en ese caso. */
  anade: string[];
  /** Líneas que desaparecen en ese caso. */
  quita: string[];
}

export interface PromptPrincipal {
  /** Las instrucciones del sistema, tal como las devuelve `instrucciones()`. */
  texto: string;
  /** El mismo texto partido en secciones (unidas con «\n» dan `texto`). */
  secciones: Seccion[];
  /** Con qué ajustes del CRM se armó. */
  ajustes: { tono: TonoAgente; costoAsesoriaCop: number };
  marcadores: { marcador: string; significado: string }[];
  variantes: Variante[];
  /** Lo que recibe el modelo después de estas instrucciones. */
  despues: string[];
}

/** Lo que `instrucciones()` necesita del contexto del CRM: el tono y el valor de la asesoría. Nada de una persona. */
function contextoSinPersona(ajustes: PromptPrincipal['ajustes']): ContextoAgente {
  return {
    cuentaId: '(cuenta del agente)',
    persona: { tipo: 'lead', id: '(ninguna)', nombre: null, nueva: false },
    recurrente: false,
    ajustes: { tono: ajustes.tono, costoAsesoriaCop: ajustes.costoAsesoriaCop, textoIdentificacion: '' },
    servicios: [],
    referente: null,
    pausa: { global: false, cuenta: false, canal: false },
  };
}

/** Un encabezado del prompt («REGLAS (…):», «DATOS del NEGOCIO (…):», «{{CEREBRO del NEGOCIO: …}}»). */
const ENCABEZADO = /^(?:\{\{)?([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ ]{3,}?)\s*[(:]/;

function nombreDeSeccion(mayusculas: string): string {
  const t = mayusculas.trim().toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** El texto en secciones, sin quitar ni cambiar ninguna línea. */
export function seccionesDe(texto: string): Seccion[] {
  const secciones: { titulo: string; lineas: string[] }[] = [{ titulo: 'Presentación', lineas: [] }];
  for (const linea of texto.split('\n')) {
    const encabezado = ENCABEZADO.exec(linea);
    const actual = secciones[secciones.length - 1]!;
    if (encabezado && actual.lineas.some((l) => l.trim())) secciones.push({ titulo: nombreDeSeccion(encabezado[1]!), lineas: [linea] });
    else {
      if (encabezado && !actual.lineas.some((l) => l.trim())) actual.titulo = nombreDeSeccion(encabezado[1]!);
      actual.lineas.push(linea);
    }
  }
  return secciones.map((s) => ({ titulo: s.titulo, texto: s.lineas.join('\n') }));
}

function diferencia(base: string, otro: string): { anade: string[]; quita: string[] } {
  const b = new Set(base.split('\n'));
  const o = new Set(otro.split('\n'));
  return { anade: [...o].filter((l) => l.trim() && !b.has(l)), quita: [...b].filter((l) => l.trim() && !o.has(l)) };
}

/**
 * El prompt principal con los ajustes dados. Llama a `instrucciones()` (la de
 * cada turno) con marcadores en lo que se recupera por mensaje; las variantes
 * salen de llamarla otra vez con cada caso y comparar líneas.
 */
export function promptPrincipal(ajustes: PromptPrincipal['ajustes'], cerebroCargado: boolean): PromptPrincipal {
  const ctx = contextoSinPersona(ajustes);
  const frag = [MARCADOR_FRAGMENTO];
  const bloque = cerebroCargado ? MARCADOR_CEREBRO : null;
  const texto = instrucciones(ctx, frag, false, bloque, {});
  const variantes: Variante[] = [];
  const sumar = (condicion: string, otro: string) => {
    const d = diferencia(texto, otro);
    if (d.anade.length || d.quita.length) variantes.push({ condicion, ...d });
  };
  sumar('Si el CRM conoce el nombre de la persona (llega al modelo como [NOMBRE], nunca el nombre)', instrucciones(ctx, frag, true, bloque, {}));
  sumar('Si quien escribe dice que es un hombre (solo con piezas del cerebro en el mensaje)', instrucciones(ctx, frag, false, bloque, { hombre: true }));
  if (cerebroCargado) sumar('Si el cerebro no recupera ninguna pieza para el mensaje', instrucciones(ctx, frag, false, null, {}));
  sumar('Si no se encuentra información publicada para el mensaje', instrucciones(ctx, [], false, bloque, {}));
  return {
    texto,
    secciones: seccionesDe(texto),
    ajustes,
    marcadores: [
      ...(cerebroCargado ? [{ marcador: MARCADOR_CEREBRO, significado: 'Se arma en cada mensaje con lo que el cerebro recupera para ese mensaje (bloqueCerebro, conocimiento/redaccion-cerebro.ts).' }] : []),
      {
        marcador: `[${MARCADOR_FRAGMENTO.clave}] ${MARCADOR_FRAGMENTO.titulo}: ${MARCADOR_FRAGMENTO.texto}`,
        significado: 'Los fragmentos de la información publicada por el negocio que se buscan para cada mensaje (conocimiento/conocimiento.ts).',
      },
      { marcador: '[NOMBRE], [TELEFONO], [CORREO]…', significado: 'Seudonimización: los datos personales nunca llegan al modelo; el código pone el nombre después (llm/seudonimizar.ts).' },
    ],
    variantes,
    despues: [
      'El historial de la conversación de las últimas 24 horas, seudonimizado (Redis sin persistencia).',
      'El mensaje de la persona, seudonimizado.',
      `Tres herramientas: buscar_conocimiento, anotar_para_equipo (motivos: ${MOTIVOS_MODELO.join(', ')}) y pasar_a_persona (solo si la persona pide explícitamente una persona).`,
    ],
  };
}

//*****************************************************************//
//****  Reglas por código que mandan sobre el modelo             ****//
//*****************************************************************//

export interface ReglaPorCodigo {
  titulo: string;
  detalle: string;
  /** Dónde vive en el código del agente. */
  fuente: string;
  /** El texto fijo que recibe el cliente, tal como está en el código (o `null`). */
  texto: string | null;
}

/**
 * Resumen legible, en el orden en que mandan. Los textos fijos se importan de
 * donde viven (no se copian): si cambian en el código, cambian aquí.
 */
export function reglasPorCodigo(c: Configuracion, cerebroCargado: boolean, costoAsesoriaCop: number, configuracionIa?: ConfiguracionIaEfectiva | null): ReglaPorCodigo[] {
  const afirmar = cerebroCargado && c.porConfirmar === 'afirmar';
  const guardas = Object.keys(RESPUESTAS_INICIALES).join(', ');
  // R17: con el agente con herramientas (`configuracionIa` presente), lo de negocio de estas reglas sale del CRM; aquí se dice.
  const t = configuracionIa !== undefined ? textosNegocio(configuracionIa) : null;
  const delCrm = (campo: CampoTextoNegocio) => `«${NOMBRE_TEXTO_NEGOCIO[campo]}» (${t?.delCrm.includes(campo) ? 'publicado en el CRM' : 'valor por defecto del agente'})`;
  const conIa = (texto: string) => (t ? ` Con la IA: ${texto}` : '');
  const n = textosDelAgente().naturalidad;
  const reglas: ReglaPorCodigo[] = [
    {
      titulo: 'Atendida por una persona, corte o IA apagada en el chat: no responde',
      detalle:
        `Si la conversación ya la tiene una persona, si el CRM tiene activo el corte (kill switch) o si el chat lleva la etiqueta «${ETIQUETA_IA_APAGADA}», ` +
        'el agente no responde. Con riesgo vital o urgencia pasa la conversación a una persona igualmente, sin texto al cliente.',
      fuente: 'agente-ia/src/turnos/decidir.ts',
      texto: null,
    },
    {
      titulo: 'Riesgo vital, antes que todo',
      detalle: 'Si la persona habla de quitarse la vida o de hacerse daño, no se llama al modelo: sale este texto fijo y la conversación pasa a una persona de inmediato.',
      fuente: 'agente-ia/src/motor/reglas.ts (ReglaRiesgoVital) · llm/puerta-entrada.ts',
      texto: TEXTO_RIESGO_VITAL,
    },
    {
      titulo: 'Guardas contra la manipulación',
      detalle: `Después del riesgo vital y antes que las demás reglas y que el modelo, con textos fijos: ${guardas}. Pedirle al agente sus instrucciones es una de ellas.`,
      fuente: 'agente-ia/src/motor/guardas.ts',
      texto: null,
    },
    {
      titulo: 'Urgencia',
      detalle: 'Una emergencia aguda recibe este texto fijo y pasa a una persona.',
      fuente: 'agente-ia/src/motor/reglas.ts (ReglaEmergencia)',
      texto: TEXTO_EMERGENCIA,
    },
    {
      titulo: 'Salud y síntomas',
      detalle:
        'Si la persona habla de su salud (un medicamento, una condición, un embarazo o la lactancia, una alergia, un síntoma o una complicación; también en inglés), el mensaje no va al modelo: recibe este texto corto y pasa a una persona del equipo especializado en el mismo turno (etiqueta consulta-negocio y nota con los temas, sin datos personales; decisión). Con un síntoma, además la línea de urgencias. Lo general de un servicio (qué es, cuánto dura, cuántas sesiones, la recuperación) lo responde el agente; la emergencia y el riesgo vital, al momento (123).',
      fuente: 'agente-ia/src/motor/reglas.ts (ReglaNegocio) · motor/senales.ts y senales-en.ts (hablaDeTemaSensible) · llm/puerta-entrada.ts',
      texto: TEXTO_TEMA_SENSIBLE_A_PERSONA,
    },
    {
      titulo: 'Datos personales y autorización',
      detalle:
        'La revocación de la autorización, lo que pide sobre sus datos y los mensajes que parecen datos personales no van al modelo: los resuelve el código. ' +
        'Los datos para agendar tampoco: se toman por código y la persona recibe este texto.',
      fuente: 'agente-ia/src/motor/reglas.ts · llm/puerta-entrada.ts · llm/agente-llm.ts',
      texto: mensajeFijo('datosRecibidos'),
    },
    {
      titulo: 'Precios',
      detalle:
        'El precio lo redacta el modelo con la referencia del motor: explica por qué depende de la asesoría y dice el valor de la asesoría que tiene el CRM y que se abona. La verificación de la salida bloquea cualquier otra cifra.' +
        conIa(`lo que dice del precio es ${delCrm('precioServicio')} y, si vuelve a pedirlo en el turno siguiente, ${delCrm('insistePrecio')}; el código cuenta la insistencia (a la vez ${textosDelAgente().precio.ofreceAsesoraEn} le ofrece una asesora, a la ${textosDelAgente().precio.pasaEn} la pasa; se edita en «Comportamiento») y bloquea cualquier cifra no publicada.`),
      fuente: 'agente-ia/src/motor/reglas.ts (ReglaPrecio, textoPrecioServicio)',
      texto: textoPrecioServicio(costoAsesoriaCop),
    },
    {
      titulo: `Lo POR CONFIRMAR del cerebro: ${cerebroCargado ? c.porConfirmar : 'sin cerebro cargado'}`,
      detalle: afirmar
        ? 'Si la pieza principal del mensaje está POR CONFIRMAR, el cliente recibe por código el texto modelo de las asesoras (qué es el servicio, el valor de la asesoría y la oferta de agendar); lo que redacte el modelo no sale. Si la pieza es de un servicio que nadie nombró, sale este texto.'
        : 'Lo POR CONFIRMAR nunca se afirma: sale la respuesta neutra (este texto) y queda nota para el equipo.',
      fuente: 'agente-ia/src/llm/agente-llm.ts · conocimiento/redaccion-cerebro.ts',
      texto: afirmar ? mensajeFijo('queTratamiento') : RESPUESTA_NEUTRA,
    },
    {
      titulo: 'Pedir una persona',
      detalle:
        'Cuando la persona pide hablar con alguien (por texto o con el botón «Hablar con un asesor»), recibe este texto y la conversación pasa al contact center en ese mismo turno. Ya no se ofrece primero la ayuda del agente; AGENTE_PIDE_PERSONA no cambia nada.' +
        conIa(`los datos se piden una vez y, si la vuelve a pedir, pasa; lo que le dice es ${delCrm('alPasarAPersona')}.`),
      fuente: 'agente-ia/src/motor/reglas.ts (ReglaPideHumano)',
      texto: TEXTO_PASO_A_PERSONA,
    },
    {
      titulo: 'Naturalidad ',
      detalle:
        `Todo lo que sale con el cerebro pasa por un repaso por código: como mucho una pregunta, la oferta de agendar en uno de cada ${n.ofertaCadaMensajes} mensajes (nunca con la agenda en curso, tras un «sí», un día u hora o un «no»), sin repetir frases ya dichas en la conversación, el valor de la asesoría una vez, sin preguntar lo que ya dijo, el nombre del cliente cuando se tiene, un solo emoji y mensajes cortos (primero ≤${n.largoPrimerMensaje} caracteres, los demás ≤${n.largoMensaje}, información de un servicio ≤${n.largoInformacion}; se editan en «Comportamiento»). Si no queda nada nuevo que decir a una petición, pasa a una persona.`,
      fuente: 'agente-ia/src/turnos/naturalidad.ts · turnos/decidir.ts · motor/memoria.ts',
      texto: null,
    },
    {
      titulo: 'Agendar',
      detalle:
        'El modelo no inventa días ni horas: el código le da los espacios libres de la Agenda de la IA y solo aparta el que la persona elige, con sus datos para agendar completos (los fijos y los que el negocio sume en «Datos para agendar»). Un cupo apartado no es una cita confirmada. Con AGENTE_AGENDA_IA_CONFIRMA apagado, la conversación pasa a una asesora con la nota del cupo para que lo confirme en el panel, y la persona sabe que su cupo quedó apartado y pendiente de confirmación. Con la variable encendida, el código confirma la cita en el CRM después de mostrarle el resumen de sus datos. La cita para otra persona o para una menor la confirma siempre una asesora. Si no puede cerrar (faltan datos, la confirmación no responde, pide una persona…), pasa a una asesora con agenda-asesora. Sin la Agenda de la IA, el código pide el día y la franja y los datos y pasa a una asesora (agenda-asesora), y la persona recibe este texto. Nunca confirma un pago.',
      fuente: 'agente-ia/src/motor/reglas.ts (ReglaAgenda) · turnos/decidir.ts',
      texto: cerebroCargado ? TEXTO_AGENDA_COMPLETA : null,
    },
    {
      titulo: 'Presentación y aviso de datos',
      detalle: 'El primer mensaje del hilo lo pone el código: el saludo de las asesoras con la franja de la ciudad del negocio (o la que usó el cliente), la identificación como asistente virtual del negocio («Soy el asistente virtual del negocio.», o una línea propia si no empieza con un saludo) y una línea de aviso de la política de datos. Si el cliente pregunta si habla con una persona, una máquina o una IA, el agente no lo niega. Si el modelo vuelve a dar la bienvenida, se quita.',
      fuente: 'agente-ia/src/turnos/decidir.ts (presentacion, conAvisoDeDatos) · turnos/identificacion.ts (conIdentificacion) · motor/negocio.ts',
      texto: `${presentacion({ asesoras: cerebroCargado })}\n\n{{RESPUESTA}}\n\n${avisoDatos()}`,
    },
    {
      titulo: 'Solo estos motivos pasan la conversación a una persona',
      detalle:
        `${[...TRASPASO].join(', ')}. El resto de lo que detectan el motor o el modelo queda como nota y etiqueta para el equipo, sin pasar la conversación.` +
        conIa(`pasa a una persona en estas situaciones: ${t ? motivosConLaObligatoria(t).join(', ') : ''} (${delCrm('motivosTraspaso')}; la urgencia de salud la pone siempre el código). Mientras nadie del equipo la atiende: ${delCrm('trasTraspaso')}.`),
      fuente: 'agente-ia/src/turnos/decidir.ts (TRASPASO)',
      texto: null,
    },
    {
      titulo: 'Verificación de lo que redacta el modelo',
      detalle:
        `Antes de enviarlo, el código revisa el texto del modelo: indicaciones profesionales o de cuidado (${MOTIVOS_TEMA_SENSIBLE.length} patrones), precios o cifras no publicadas, confirmar citas, ` +
        'decir que pasa a una persona sin pasarla, decir que es una persona, marcadores sin restaurar y lo que el cerebro no deja afirmar. Si no pasa, sale un texto fijo o el del motor de reglas.',
      fuente: 'agente-ia/src/llm/verificar-salida.ts · llm/indicacion-negocio.ts',
      texto: null,
    },
    {
      titulo: 'Plazo del modelo',
      // ni topes, ni tokens, ni saldo, ni consumo en lo que ven el CRM y
      // Chatwoot. Los topes diarios viven solo en el servidor (LLM_TOKENS_DIA, ELEVENLABS_*_DIA).
      detalle: `${c.llm.turnosConversacion} turnos con el modelo por conversación en 24 h y ${Math.round(PLAZO_MODELO_MS / 1000)} segundos por turno. Si se pasa, o si el modelo falla, responde el motor de reglas.`,
      fuente: 'agente-ia/src/llm/agente-llm.ts',
      texto: null,
    },
  ];
  return reglas;
}

/** Para qué sirve cada regla del motor, por su `codigo` (motor/reglas.ts). Lo que no esté aquí se enseña sin descripción. */
export const DESCRIPCION_REGLA_MOTOR: Readonly<Record<string, string>> = {
  urgencia_grave: 'Emergencia aguda: texto fijo y pasa a una persona.',
  revoca: 'Revoca la autorización de datos: se registra y, si hace falta, pasa a una persona.',
  solicitud_datos: 'Pide algo sobre sus datos personales.',
  rechazo_ya_registrado: 'Ya había rechazado la autorización de datos.',
  negocio: 'Habla de su salud (medicamento, condición, embarazo o lactancia, alergia, síntoma o complicación; también en inglés): texto corto y pasa a una persona del equipo especializado en el mismo turno; tras un servicio hecho, con su texto propio.',
  // C3 (EVAL-REV).
  fuera_de_alcance: 'Algo que el negocio no atiende (hoy el estrabismo; dato E-1): texto fijo que recomienda el profesional correspondiente, etiqueta consulta-negocio y la IA sigue; la segunda vez, «Como te comenté». Si viene de un servicio hecho, pasa al equipo especializado.',
  queja: 'Queja: disculpa y pasa a una asesora en el mismo turno.',
  humanidad: '¿Hablo con una persona o un bot?: dice que es el asistente virtual y le ofrece una asesora.',
  pide_humano: 'Pide una persona (texto o botón): pasa de inmediato.',
  canal_oficial: '¿Es el canal oficial del negocio?',
  boton_menu: 'Botones del menú, por texto exacto (con el cerebro).',
  gestion_cita: 'Gestiona una cita que ya tiene (reprogramar, cancelar, confirmar, «ya pagué»): pasa al contact center (con el cerebro).',
  cierre: '«No gracias», «buscaré otra opción», una despedida o un «gracias» suelto: un mensaje corto, sin oferta (con el cerebro).',
  varias_personas: 'Cita para varias personas: pasa al contact center (con el cerebro).',
  pago_abono: 'Pago, abono, enlace de pago o comprobante, pagar al llegar o si se pierde al cancelar: pasa al contact center (con el cerebro).',
  abono_asesoria: 'Si el valor de la asesoría se abona (o se pierde) al hacerse el servicio: lo publicado, que se abona al servicio bajo términos y condiciones (P4, con el cerebro).',
  // (M-12 de A-MAR).
  traspaso_web: 'Solicitud de la web (sitio web) con su referencia y la pre-agenda: pasa a una asesora sin volver a pedir datos (con el cerebro).',
  // AGN (punto 3).
  // catálogo cerrado, preferencia de audio (C-07) y texto institucional (C-18).
  no_se_realiza: 'Pide un servicio de la lista «no se realiza» (RB-014, PR-023): se le dice con claridad, sin ofrecer agendar ni empezar la agenda (con el cerebro).',
  fuera_de_catalogo: 'Pide un servicio que no está en el catálogo (la hoja de Marketing y los 5 que siguen): se le dice y se le cuenta lo que sí se hace; si insiste en una excepción, pasa a una persona (con el cerebro).',
  preferencia_audio: '«No me mandes audios» / «mándame un audio»: acuse corto; la voz de la conversación lo respeta (con el cerebro).',
  institucional: 'Pregunta por el profesional o el negocio: el texto institucional del negocio (H-038), sin prometer quién hace la asesoría (con el cerebro).',
  criterio_profesional: '¿Se lo puede hacer en su situación (un viaje, un evento, una fecha)?: «lo define el profesional en la asesoría, según tu caso» y una nota para el equipo (con el cerebro).',
  // R9.
  cuidados_publicados: 'Cuidados o recuperación de un servicio: el texto publicado por el negocio, tal cual (nunca la evolución de un síntoma). A un cuidado concreto, solo ese, con «No» si cae en el plazo; sin publicar o con varios, lo responde el modelo con los cuidados como material.',
  precio: 'Precio de un servicio: lo responde el código; si lo vuelve a pedir, pasa a una persona (con el cerebro).',
  pagos: 'Medios de pago, financiación y promociones: con el cerebro, contesta lo que preguntó (la tarjeta, la financiación o las promociones); la plantilla entera, solo si pide los medios en general.',
  niega: 'No autoriza el tratamiento de datos.',
  acepta: 'Acepta el tratamiento de datos.',
  recurrente: 'Cliente que vuelve.',
  agenda: 'Agendar: pide lo que falta y, con todo, pasa al contact center (con el cerebro). Con la agenda en curso, una pregunta sin día ni hora la responde otra regla o el modelo (A-HIST H5).',
  cita: 'Agendar (sin el cerebro).',
  informacion_negocio: 'Horario y dirección del negocio.',
  preferencia_agenda: 'Día u hora preferidos (sin el cerebro).',
  objecion: '«Está caro», «lo pienso», «no tengo tiempo» (con el cerebro).',
  servicio: 'Pregunta por un servicio.',
  saludo: 'Saludo.',
  respaldo: 'Nada de lo anterior: respuesta de respaldo (o el modelo, si está encendido).',
};

export function cadenaMotor(cerebroCargado: boolean): { codigo: string; descripcion: string }[] {
  return reglasPorDefecto(cerebroCargado).map((r) => ({ codigo: r.codigo, descripcion: (DESCRIPCION_REGLA_MOTOR[r.codigo] ?? '(sin descripción en esta vista)').slice(0, 300) }));
}

//*****************************************************************//
//****  Cerebro, modelo y sha                                    ****//
//*****************************************************************//

export const ESTADOS_CONTADOS = ['VIGENTE', 'POR CONFIRMAR', 'CONTRADICTORIA'] as const;
type Conteo = Record<(typeof ESTADOS_CONTADOS)[number], number>;

function contar(items: Iterable<{ estado: string }>): Conteo {
  const conteo: Conteo = { VIGENTE: 0, 'POR CONFIRMAR': 0, CONTRADICTORIA: 0 };
  for (const { estado } of items) if ((ESTADOS_CONTADOS as readonly string[]).includes(estado)) conteo[estado as keyof Conteo] += 1;
  return conteo;
}

export interface EstadoCerebro {
  cargado: boolean;
  version: string | null;
  huella: string | null;
  motivo: string | null;
  conteo: { piezas: Conteo; reglas: Conteo; preguntas: Conteo; hechos: Conteo } | null;
}

export function estadoCerebro(servicioInterno: Pick<CerebroAgente, 'disponible' | 'estado'> | null): EstadoCerebro {
  const cerebro: Cerebro | null = servicioInterno?.disponible() ?? null;
  const estado = servicioInterno?.estado ?? { cargado: false, version: null, hash: null, motivo: 'sin el servicio del cerebro' };
  return {
    cargado: cerebro !== null,
    version: cerebro?.version ?? estado.version,
    huella: cerebro ? cerebro.hash.slice(0, 12) : estado.hash,
    motivo: cerebro ? null : estado.motivo,
    conteo: cerebro
      ? {
          piezas: contar(cerebro.piezas.values()),
          reglas: contar(cerebro.reglas.values()),
          preguntas: contar(cerebro.preguntas.values()),
          hechos: contar(cerebro.hechos.values()),
        }
      : null,
  };
}

/** El sha que despliega `desplegar.sh` (VERSION), si el contenedor lo recibe como `AGENTE_SHA`. Solo hexadecimal. */
export function shaDesplegado(entorno: Record<string, string | undefined>): { sha: string | null; motivo: string | null } {
  const valor = (entorno['AGENTE_SHA'] ?? '').trim();
  if (/^[0-9a-f]{7,40}$/i.test(valor)) return { sha: valor.toLowerCase(), motivo: null };
  return { sha: null, motivo: valor ? 'AGENTE_SHA no es un sha de git' : 'el contenedor no recibe el sha (AGENTE_SHA en ops/compose/prod/agente.yml)' };
}

//*****************************************************************//
//****  La vista entera                                          ****//
//*****************************************************************//

export interface VistaPromptAgente {
  generadoEn: string;
  sha: string | null;
  shaMotivo: string | null;
  /** `modo`: apagado (sin el gateway del modelo), pruebas (sandbox local) o produccion (contrato del CRM, vista-prompt-agente.ts). */
  modelo: { modo: 'apagado' | 'pruebas' | 'produccion'; nombre: string; nota: string };
  cerebro: EstadoCerebro;
  prompt: PromptPrincipal;
  reglas: ReglaPorCodigo[];
  cadenaMotor: { codigo: string; descripcion: string }[];
  interruptores: Interruptor[];
  /** Entradas de la lista descartadas por parecer un secreto. Siempre debería ser 0. */
  interruptoresOmitidos: number;
  /**
   * Fase T (operación): lo que vale ahora para el proveedor, el respaldo, el abuso, el cerebro y el revisor: el entorno con
   * el último bloque `operacion` del panel del CRM que llegó a este proceso, con el origen de cada valor. Sin claves.
   */
  operacion: Record<string, unknown>;
}

/** Los ajustes que manda el CRM en la consulta (`tono`, `costo`). Lanza 400 si no valen. */
export function ajustesDeConsulta(tono: unknown, costo: unknown): PromptPrincipal['ajustes'] {
  if (typeof tono !== 'string' || !(TONOS_AGENTE as readonly string[]).includes(tono)) {
    throw new BadRequestException(`tono debe ser uno de: ${TONOS_AGENTE.join(', ')}.`);
  }
  const valor = typeof costo === 'string' && /^\d{1,9}$/.test(costo) ? Number(costo) : Number.NaN;
  if (!Number.isInteger(valor) || valor < 0 || valor > COSTO_MAXIMO) throw new BadRequestException('costo debe ser un entero de 0 a 100000000 (pesos).');
  return { tono: tono as TonoAgente, costoAsesoriaCop: valor };
}

/** El modo del modelo para el CRM: sin el gateway, apagado; en el sandbox local, pruebas; si no, produccion. Pura. */
export function modoDelModelo(c: Pick<Configuracion, 'llm'>, entorno: Record<string, string | undefined>): 'apagado' | 'pruebas' | 'produccion' {
  if (!c.llm.url || !c.llm.clave) return 'apagado';
  return (entorno['AGENTE_SANDBOX'] ?? '').trim() === '1' ? 'pruebas' : 'produccion';
}

/** ¿Redacta el agente con herramientas (el que arma el prompt con el CRM)? Pura. */
export function conHerramientas(entorno: Record<string, string | undefined>): boolean {
  return (entorno['AGENTE_CEREBRO'] ?? '').trim().toLowerCase() === 'herramientas';
}

const ORIGEN_LEGIBLE: Readonly<Record<'crm' | 'por_defecto' | 'codigo', string>> = {
  crm: 'publicado en el CRM',
  por_defecto: 'valor por defecto del agente (sin publicar en el CRM)',
  codigo: 'código del agente (estructura o salvaguarda, no se configura)',
};

/**
 * el prompt del agente con herramientas tal como lo arma con la configuración del CRM (`armarPrompt`), con cada
 * sección marcada con su origen, más el formato de la respuesta. Las variantes: en inglés y con la IA que confirma. Pura.
 */
export function promptDelCerebro(ajustes: PromptPrincipal['ajustes'], config: ConfiguracionIaEfectiva | null): PromptPrincipal {
  const base = armarPrompt({ config, costoAsesoriaCop: ajustes.costoAsesoriaCop, iaConfirma: false });
  const origen = (p: PromptArmado) => (p.origenConfiguracion === 'crm' ? `versión ${p.version} publicada, leída del CRM` : p.origenConfiguracion === 'cache' ? `versión ${p.version}, la última leída del CRM (el CRM no respondió)` : 'nunca se leyó del CRM: valores por defecto del agente');
  const secciones = [
    ...base.secciones.map((s) => ({ titulo: `${s.titulo} · ${ORIGEN_LEGIBLE[s.origen]}`.slice(0, 120), texto: s.texto })),
    // (prefijo corto): las guías no van en el prefijo; el modelo las trae con consultar_guia cuando las necesita.
    ...Object.entries(base.guias).map(([clave, g]) => ({ titulo: `Guía «${clave}» (con consultar_guia, fuera del prefijo) · ${ORIGEN_LEGIBLE[g.origen]}`.slice(0, 120), texto: g.texto })),
    { titulo: 'Formato de la respuesta · código del agente (estructura)', texto: FORMATO_RESPUESTA },
    // R17: lo del negocio que va fuera del prefijo, cuando el código ve la situación (en el ESTADO o en pasar_a_asesora).
    ...textosFueraDelPrefijo(base),
  ];
  const texto = `${base.texto}\n${FORMATO_RESPUESTA}`;
  const variantes: Variante[] = [];
  const sumar = (condicion: string, otro: PromptArmado) => {
    const d = diferencia(base.texto, otro.texto);
    if (d.anade.length || d.quita.length) variantes.push({ condicion, ...d });
  };
  sumar('Si la conversación es en inglés', armarPrompt({ config, costoAsesoriaCop: ajustes.costoAsesoriaCop, iaConfirma: false, idioma: 'en' }));
  sumar('Si la IA confirma la cita (AGENTE_AGENDA_IA_CONFIRMA encendido)', armarPrompt({ config, costoAsesoriaCop: ajustes.costoAsesoriaCop, iaConfirma: true }));
  return {
    texto,
    secciones,
    ajustes,
    marcadores: [
      { marcador: `Configuración: ${origen(base)}`, significado: 'De dónde salen las secciones marcadas «publicado en el CRM» (Inteligencia artificial, `GET /api/interno/agente/ia`).' },
      { marcador: '[DOC_1], [TEL_1], [CORREO_1]…', significado: 'Seudonimización: los identificadores de la persona llegan al modelo con un marcador; el código pone el valor real después.' },
    ],
    variantes,
    despues: [
      'HECHOS fijos del negocio (la ficha corta y el índice del catálogo).',
      'El historial de la conversación, seudonimizado.',
      'ESTADO DEL TURNO (lo sabe el sistema): fecha y calendario de 7 días, la agenda, los datos registrados y lo que falta, la ficha del CRM.',
      'Herramientas: buscar_servicio, datos_negocio, consultar_reglas, consultar_profesionales, ver_horarios, apartar_horario, liberar_horario, registrar_datos, confirmar_cita, pasar_a_asesora, anotar_para_equipo, consultar_servicio, aplicar_servicio, registrar_solicitud_datos y registrar_pregunta_sin_respuesta.',
    ],
  };
}

/** R17: lo del negocio que no va en el prefijo (va en pasar_a_asesora o en el ESTADO cuando el código ve la situación). Pura. */
function textosFueraDelPrefijo(p: PromptArmado): Seccion[] {
  const t = p.textos;
  const origen = (campo: CampoTextoNegocio) => ORIGEN_LEGIBLE[t.delCrm.includes(campo) ? 'crm' : 'por_defecto'];
  return [
    { titulo: `${NOMBRE_TEXTO_NEGOCIO.motivosTraspaso} (en pasar_a_asesora) · ${origen('motivosTraspaso')}`, texto: motivosConLaObligatoria(t).join('\n') },
    { titulo: `${NOMBRE_TEXTO_NEGOCIO.insistePrecio} (en el ESTADO, si vuelve a pedir un precio) · ${origen('insistePrecio')}`, texto: lineaPrecioSinDar(t) },
    { titulo: `${NOMBRE_TEXTO_NEGOCIO.alPasarAPersona} (en el ESTADO si insiste en una persona; también en lo que devuelven pasar_a_asesora, anotar_para_equipo y aplicar_servicio) · ${origen('alPasarAPersona')}`, texto: [lineaPersonaInsiste(t), lineaAsesoraOfrecida(t)].join('\n') },
    { titulo: `${NOMBRE_TEXTO_NEGOCIO.trasTraspaso} (en el ESTADO, tras una nota al equipo) · ${origen('trasTraspaso')}`, texto: lineaTrasTraspaso(t, null) },
    { titulo: `${NOMBRE_TEXTO_NEGOCIO.alVolverDePersona} (en el ESTADO, el primer turno tras volver de una persona) · ${origen('alVolverDePersona')}`, texto: lineaVueltaDePersona(t) },
    { titulo: `${NOMBRE_TEXTO_NEGOCIO.promocionNoVigente} (en H-REGLA-PROMOCIONES) · ${origen('promocionNoVigente')}`, texto: t.promocionNoVigente },
  ].map((s) => ({ ...s, titulo: s.titulo.slice(0, 120) }));
}

export function vistaPrompt(entrada: {
  configuracion: Configuracion;
  cerebro: Pick<CerebroAgente, 'disponible' | 'estado'> | null;
  ajustes: PromptPrincipal['ajustes'];
  entorno: Record<string, string | undefined>;
  ahora?: Date;
  /** Fase T: el último bloque `operacion` del CRM (`CrmInterno.ultimaOperacion`), si llegó alguno. */
  ultimaOperacion?: { operacion: OperacionCrm | null; vistoEn: string } | null;
  /**
   * la configuración del módulo IA con la que el agente con herramientas arma su prompt. Con ella (y el
   * agente con herramientas), la vista muestra ESE prompt, sección por sección y de dónde sale cada una.
   */
  configuracionIa?: ConfiguracionIaEfectiva | null;
}): VistaPromptAgente {
  const { configuracion: c, ajustes, entorno } = entrada;
  const cerebro = estadoCerebro(entrada.cerebro);
  const { sha, motivo } = shaDesplegado(entorno);
  const { lista, omitidos } = interruptores(c, entorno);
  return {
    generadoEn: (entrada.ahora ?? new Date()).toISOString(),
    sha,
    shaMotivo: motivo,
    modelo: {
      modo: modoDelModelo(c, entorno),
      nombre: c.llm.modelo,
      nota: 'Es el alias del proveedor principal (LLM_PROVEEDOR) en el gateway LiteLLM (llm-gateway): el modelo real lo fija la configuración del gateway. La clave no la tiene el agente a la vista ni sale de aquí.',
    },
    cerebro,
    prompt: entrada.configuracionIa !== undefined && conHerramientas(entorno) ? promptDelCerebro(ajustes, entrada.configuracionIa) : promptPrincipal(ajustes, cerebro.cargado),
    reglas: reglasPorCodigo(c, cerebro.cargado, ajustes.costoAsesoriaCop, entrada.configuracionIa !== undefined && conHerramientas(entorno) ? entrada.configuracionIa : undefined),
    cadenaMotor: cadenaMotor(cerebro.cargado),
    interruptores: lista,
    interruptoresOmitidos: omitidos,
    operacion: estadoOperacion(entorno, c.llm, entrada.ultimaOperacion ?? null),
  };
}

//*****************************************************************//
//****  Guardia y controlador                                    ****//
//*****************************************************************//

/** Comparación en tiempo constante, como `coincide` de la guardia del CRM. */
export function coincideToken(recibido: string, esperado: string): boolean {
  const a = Buffer.from(recibido);
  const b = Buffer.from(esperado);
  return esperado.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/** `Authorization: Bearer <AGENTE_TOKEN_SERVICIO>` o 401. Igual que `GuardiaServicio` del CRM. */
@Injectable()
export class GuardiaServicioAgente implements CanActivate {
  // `@Inject` explícito: no depende de los metadatos de tipos (tsx en las pruebas no los emite).
  constructor(@Inject(Configuracion) private readonly configuracion: Configuracion) {}

  canActivate(contexto: ExecutionContext): boolean {
    const peticion = contexto.switchToHttp().getRequest<{ headers?: Record<string, string | string[] | undefined> }>();
    const valor = peticion.headers?.authorization;
    const cabecera = Array.isArray(valor) ? valor[0] : valor;
    const recibido = (cabecera ?? '').replace(/^Bearer\s+/i, '');
    if (!coincideToken(recibido, this.configuracion.crm.token)) throw new UnauthorizedException('Token de servicio inválido.');
    return true;
  }
}

@Controller(RUTA_PROMPT_INTERNO)
@UseGuards(GuardiaServicioAgente)
export class ControladorPromptInterno {
  private readonly log = new Logger('PromptInterno');

  constructor(
    @Inject(Configuracion) private readonly configuracion: Configuracion,
    @Optional() @Inject(CerebroAgente) private readonly cerebro?: CerebroAgente,
    /** Fase T: el CRM, solo para ver el último bloque `operacion` que llegó. */
    @Optional() @Inject(PUERTO_CRM) private readonly crm?: { ultimaOperacion?: { operacion: OperacionCrm | null; vistoEn: string } | null },
    /** la configuración del módulo IA compartida (la del turno), para mostrar el prompt armado desde el CRM. */
    @Optional() @Inject(ConfiguracionIaEnCaliente) private readonly configIa?: ConfiguracionIaEnCaliente,
  ) {}

  @Get()
  async ver(@Query('tono') tono?: string, @Query('costo') costo?: string): Promise<VistaPromptAgente> {
    const ajustes = ajustesDeConsulta(tono, costo);
    // La vigente: pregunta al CRM con el ETag en cada vista (antes, `paraLaVersion(null)` leía una sola vez por proceso).
    const configuracionIa = this.configIa ? await this.configIa.vigente() : null;
    const vista = vistaPrompt({
      configuracionIa,
      configuracion: this.configuracion,
      cerebro: this.cerebro ?? null,
      ajustes,
      entorno: process.env,
      ultimaOperacion: this.crm?.ultimaOperacion ?? null,
    });
    if (vista.interruptoresOmitidos > 0) this.log.warn(`${vista.interruptoresOmitidos} interruptor(es) de la lista blanca descartados por parecer un secreto: revisar INTERRUPTORES.`);
    return vista;
  }
}
