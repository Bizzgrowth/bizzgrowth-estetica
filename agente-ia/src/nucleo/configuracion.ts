import { SENALES_TOMA_CONTROL, SENALES_TOMA_CONTROL_POR_DEFECTO, senalesDeTexto, type SenalTomaControl } from './operacion';
import { configuracionConsumo, topeTokensDia, type ConfiguracionSaldo } from '../llm/saldo';

import { Injectable } from '@nestjs/common';
import { configuracionContexto, type ModoContexto } from '../llm/contexto-modular';
import { configuracionProveedores, type Proveedor } from '../llm/proveedores';
import { configuracionEquipoPorArea, type ConfiguracionEquipoPorArea } from '../turnos/areas';
import { configuracionHorarioIa, type ConfiguracionHorarioIa } from '../turnos/horario';
import { configuracionAudios, type ConfiguracionAudios } from '../voz/configuracion-audios'; // 
import { AVISO_SIN_BANDEJAS, bandejasDelAgente } from '../turnos/bandejas-agente'; //

/** 2.14 /: tope diario de caracteres enviados a voz por defecto (`ELEVENLABS_TTS_CARACTERES_DIA`). */
export const TOPE_VOZ_CARACTERES_DIA_POR_DEFECTO = 50_000;
import { decisionesDelCrm, modoEfectivo, modoServidor, type ModoServidorInterruptor } from './interruptores-crm';

/**
 * Configuración del agente (ADR-018). Todo por entorno; nada por defecto que
 * pueda servir en producción por accidente.
 */
@Injectable()
export class Configuracion {
  readonly puerto: number;
  /** Base `agente`: solo de este servicio. */
  readonly databaseUrl: string;
  /** Redis propio: la cola de turnos (con persistencia: un turno no se pierde al reiniciar). */
  readonly redisUrl: string;
  /**
   * Redis SIN persistencia (rondas 8 y 9, privacidad): la ráfaga (texto de la
   * cliente, 5 minutos) y el historial seudonimizado del modelo (24 h). En
   * `agente.yml` es el servicio `redis-volatil` (`--save ""`, `--appendonly
   * no`, sin volumen). si falta, `null`, y la ráfaga y el historial
   * no se escriben (se decide con el mensaje suelto, `/salud` lo dice); nunca
   * se cae al Redis de la cola, que tiene AOF.
   */
  readonly redisVolatilUrl: string | null;
  /**
   * Clave AES-256-GCM de la carga de la cola de turnos: el trabajo
   * lleva texto, teléfono y nombre del cliente, y la cola vive en un Redis
   * con AOF. `AGENTE_CLAVE_COLA`, 64 caracteres hexadecimales; la genera
   * `despliegue/preparar-entorno.sh` si falta. Sin ella la cola no arranca.
   */
  readonly claveCola: Buffer | null;
  /**
   * (campañas de 1.000 o más sin que la IA se atrase): cuántos turnos procesa la
   * cola a la vez, de conversaciones distintas (`AGENTE_TURNOS_PARALELOS`, 1 a 100, por defecto 40; antes, fijo en 5).
   * Una misma conversación nunca corre en paralelo: la decisión va con `FOR UPDATE` de su fila y la redacción con el
   * modelo, fuera del candado. Medido en producción del 16 al: p50 3,7 s, p90 5,6 s y p99 11,7 s por turno con
   * modelo. Prueba de carga (80 personas a la vez en la bandeja de
   * pruebas) con 5: p50 75 s y máximo 137 s, todo por la cola. El equipo: «no pongas topes… la máquina tiene buenos
   * recursos». El trabajo de cada turno es casi todo espera de red (modelo y Chatwoot): 40 a la vez no cargan el VPS. El
   * pool de la base (`base-datos.ts`) se dimensiona con este valor.
   */
  readonly turnosParalelos: number;
  readonly chatwoot: {
    /** Por la red `interna` (`http://chatwoot:3000`), nunca por Caddy. */
    url: string;
    cuentaId: string;
    /** Token del agent bot: sus mensajes salen firmados como el bot. */
    tokenBot: string;
    /** Secreto con el que Chatwoot firma los webhooks del bot. */
    secretoBot: string;
    /**
     * Equipo que recibe lo que el agente escala (contact center).
     * `null` si aún no se creó: entonces se escala sin equipo, como antes.
     */
    equipoEscaladoId: string | null;
    /**
     * Usuarios técnicos de Chatwoot (H4): ids de los usuarios con los que
     * escriben las automatizaciones («CRM (automático)») o lee el agente
     * («Agente IA (lectura)»). Un saliente de uno de ellos no es una
     * respuesta humana ni «una persona tomó la conversación». Los escribe
     * configurar-chatwoot.sh en `CHATWOOT_USUARIOS_TECNICOS` (ids separados
     * por comas). Vacío: ninguno.
     */
    usuariosTecnicos: string[];
    /**
     * id en Chatwoot del usuario técnico que firma las notas de campaña de «Cargar base a
     * Chatwoot» (el de `CHATWOOT_TOKEN_ENVIO` del CRM, «CRM (automático)»; en producción, 10 según la bitácora del
     * `[VERIFICAR]` con `GET /api/v1/profile`). Solo una nota PRIVADA de ESE usuario que empieza por la marca
     * de campaña entra al historial del modelo (`historial-chatwoot.ts`); por el texto solo, nunca. `null` (vacío, por
     * defecto): ninguna nota entra, como hasta hoy. Opcional en el tipo para las configuraciones de las pruebas.
     */
    autorNotasCampana?: string | null;
    /**
     * Token del usuario técnico de lectura «Agente IA (lectura)», rol agente
     * el agente solo lo usa para leer los mensajes de la
     * conversación del turno. No es de solo lectura en Chatwoot CE (el rol
     * agente edita contactos y escribe en sus bandejas). Lo escribe configurar-chatwoot.sh
     * en `CHATWOOT_TOKEN_LECTURA`. `null`: el agente no lee el historial de
     * Chatwoot y se comporta como antes.
     */
    tokenLectura: string | null;
  };
  readonly crm: {
    /** API interna del CRM: `http://crm-api:4000/api/interno/agente`. */
    url: string;
    token: string;
    /** URL pública del panel, para el enlace a la ficha que ven las asesoras. */
    panelUrl: string | null;
  };
  /** Días que se conservan las trazas de turnos antes de borrarlas. */
  readonly retencionTurnosDias: number;

  /**
   * Modelo de lenguaje. IA28 («solo un modo, produccion»): siempre encendido en todas las bandejas;
   * `AGENTE_LLM`, `LLM_INBOXES_PRUEBA`, `AGENTE_MODO` y `AGENTE_MODO_BANDEJAS` ya no existen.
   */
  readonly llm: {
    /** Gateway LiteLLM por la red interna (ADR-005): http://llm-gateway:4000 */
    url: string | null;
    clave: string | null;
    /** El alias del gateway del proveedor principal (`agente` = DeepSeek por defecto; T3, `llm/proveedores.ts`). */
    modelo: string;
    /**
     * T3: `LLM_PROVEEDOR` (deepseek | anthropic | openai | gemini; por defecto deepseek) y `LLM_RESPALDO`
     * (proveedores autorizados si el principal falla, en orden; por defecto ninguno). Opcionales para los dobles de las
     * pruebas: sin ellos, DeepSeek y sin respaldo, como antes.
     */
    proveedor?: Proveedor;
    respaldo?: Proveedor[];
    /** `LLM_MODELO`: el alias de DeepSeek en el gateway (por defecto `agente`). Sin él, `agente`. */
    aliasDeepseek?: string;
    /** `LLM_TOKENS_DIA`: tokens al día; `Infinity` = «sin_tope» (, por defecto). */
    tokensDia: number;
    turnosConversacion: number;
    /** IA28: `LLM_TEMPERATURA` (por defecto 0.3). */
    temperatura?: number;
    /** IA28: `LLM_PLAZO_MS`, el plazo del ciclo del modelo en un turno (por defecto PLAZO_MODELO_MS, 20 s). */
    plazoMs?: number;
  };

  /**
   * Notas de voz con ElevenLabs (responsable del CRM). Con
   * `modo: 'produccion'` el agente responde también con nota de voz (además
   * del texto, nunca en su lugar) una de cada `cadaRespuestas` respuestas de
   * la conversación (orden del cliente: «de cada tres mensajes un
   * audio»). `AGENTE_VOZ` por defecto `apagado`; sin `ELEVENLABS_API_KEY`
   * o sin `ELEVENLABS_VOICE_ID` queda apagado aunque diga `produccion`
   * (`motivoApagado` dice por qué). (E26, responsable del CRM):
   * la transcripción de las notas de voz del cliente tiene su propio
   * interruptor, `transcripcion` (`AGENTE_VOZ_TRANSCRIPCION`), apagado por
   * defecto: con la TTS encendida, el audio del cliente no va a ElevenLabs
   * mientras no estén la fila de la lista y el aviso.
   */
  /** la alerta de saldo del proveedor del modelo (`src/llm/saldo.ts`). */
  readonly saldo: ConfiguracionSaldo;
  readonly voz: {
    modo: 'apagado' | 'produccion';
    motivoApagado: string | null;
    /**
     * 195: `AGENTE_VOZ=panel`: el servidor tiene la voz lista y la enciende el negocio en «Inteligencia artificial › Voz y
     * fotos» (sin valor publicado, apagada). Con `produccion`, lo de siempre: el panel solo apaga.
     */
    soloPanel?: boolean;
    /** 195: lo mismo para escuchar las notas de voz (`AGENTE_VOZ_TRANSCRIPCION=panel`). */
    transcripcionSoloPanel?: boolean;
    /** `https://api.elevenlabs.io`; `ELEVENLABS_URL` solo para las pruebas (doble HTTP local). */
    url: string;
    clave: string | null;
    vozId: string | null;
    modeloTts: string;
    modeloStt: string;
    /** Tope diario de caracteres enviados a TTS (hora del negocio). */
    caracteresDia: number;
    /** Tope diario de minutos de audio enviados a STT. */
    minutosDia: number;
    /**
     * `AGENTE_VOZ_CADA` (N, entero de 1 a 10; 3 por defecto). Lleva nota de voz la
     * respuesta N.ª, 2N.ª… del agente en la conversación (`razonDeVoz`). Sustituye a la regla del
     * saludo y de las respuestas de más de 280 caracteres.
     */
    cadaRespuestas: number;
    /**
     * Propuesta: `AGENTE_VOZ_PROBABILIDAD_AUDIO` (0 a 100; 85 por defecto): de las respuestas a una nota de voz de la
     * cliente, el porcentaje que va también en voz. `AGENTE_VOZ_PROBABILIDAD` (la voz al azar para quien ESCRIBE) se quitó
     * quien escribe recibe solo texto, y la variable ya no se lee.
     */
    probabilidadConAudio: number;
    /** `AGENTE_VOZ_UMBRAL_CARACTERES` sigue en el entorno: ya no se usa (el arranque lo avisa). */
    umbralObsoleto: boolean;
    /**
     * (E26): `AGENTE_VOZ_TRANSCRIPCION` (`apagado` por defecto | `encendido`). Lo pedido;
     * la STT solo funciona si además `modo` es `produccion` (`Voz.escucha`). Apagada, la nota de voz
     * del cliente ni se descarga de Chatwoot: es un adjunto sin texto, igual que con la voz apagada.
     */
    transcripcion: boolean;
  };

  /**
   * el cerebro del negocio (conocimiento/cerebro/). Encendido
   * por defecto (integrarlo ya);
   * `AGENTE_CEREBRO=apagado` lo quita sin desplegar otra imagen. Si no valida,
   * el agente arranca sin él aunque diga encendido.
   */
  readonly cerebro: 'encendido' | 'apagado';

  /**
   * (el cliente en la sede: «que el agente dé toda la
   * información y toda la asesoría»). `AGENTE_CEREBRO_POR_CONFIRMAR`:
   * `neutra` (por defecto, lo de antes: lo POR CONFIRMAR no se afirma y deja
   * nota) o `afirmar` (las respuestas modelo de las asesoras POR CONFIRMAR se
   * usan como las VIGENTES, sin nota ni etiqueta). Los hechos POR CONFIRMAR,
   * lo CONTRADICTORIO y las guardas de salud, precio y datos no cambian.
   */
  readonly porConfirmar: 'neutra' | 'afirmar';

  /** PLAN-CONTEXTO fase 2: `AGENTE_CONTEXTO`, «completo» (por defecto) o «modular» (contexto por temas). */
  readonly contexto: ModoContexto;

  /**
   * (el cliente se molestó porque el agente pasó la
   * conversación a una asesora). `AGENTE_PIDE_PERSONA`: `pasar` (por defecto,
   * lo de antes) u `ofrecer`: la primera vez que el cliente pide una persona,
   * el agente le ofrece resolverlo él; si insiste, pasa a personas. Con
   * urgencia, la pasa siempre de inmediato.
   */
  readonly pidePersona: 'pasar' | 'ofrecer';

  /**
   * «Que siga la IA» : cuando una persona devuelve la conversación al bot de `open` a `pending` y lo último es
   * del cliente, el agente le responde en el acto (con todo el historial y las mismas puertas que un turno). Envía un
   * mensaje a WhatsApp sin que ella vuelva a escribir. Lo decide el negocio en «Inteligencia artificial» (195);
   * `AGENTE_QUE_SIGA_LA_IA` queda de freno (`interruptores-crm.ts`). Apagado por defecto.
   */
  readonly queSigaLaIaServidor: ModoServidorInterruptor;
  get queSigaLaIa(): boolean {
    return modoEfectivo(this.queSigaLaIaServidor, decisionesDelCrm().queSigaLaIa) === 'encendido';
  }

  /**
   * `AGENTE_INGLES` (`apagado` por defecto | `encendido`). Encendido, si el cliente escribe
   * en inglés la conversación sigue en inglés hasta que cambie: los textos fijos y las plantillas más usadas salen en
   * inglés (conocimiento/ingles.json, pendiente de revisión del negocio); lo que no tiene traducción sale en español
   * con una línea en inglés que lo avisa y una nota «escribe en inglés» para la asesora; el modelo responde en inglés.
   * Apagado, todo en español como antes. Las protecciones de seguridad en inglés (senales-en.ts) van siempre.
   */
  readonly ingles: boolean;

  /**
   * EVAL-REV A3 (cambio 1, D-A2 (b); auditoría de A3, punto 4): `AGENTE_ACUSE_TRASPASO` (`apagado` por defecto |
   * `encendido`). Encendido, tras un traspaso del agente, si el cliente escribe y nadie del equipo le ha respondido,
   * recibe UNA vez por traspaso un acuse fijo (TEXTO_ACUSE_TRASPASO, acuse-traspaso.ts). Es un mensaje automático a
   * clientes: se enciende tras probarlo en la bandeja 5. Las notas privadas (pago tras el traspaso, protección de datos) van siempre.
   */
  readonly acuseTraspaso: boolean;

  /**
   * R9 (punto 5): `AGENTE_INFO_TRAS_TRASPASO` (`apagado` por defecto | `encendido`). Encendido, tras un traspaso del agente
   * y mientras ninguna persona del equipo haya escrito, la IA responde las preguntas informativas de catálogo (valor de la
   * asesoría y si se abona, dirección y horario, parqueadero, medios de pago) con el texto publicado, sin el modelo y sin
   * tocar la agenda ni lo especializado; la conversación sigue con las personas (turnos/info-tras-traspaso.ts). Es un mensaje
   * automático a clientes con la conversación abierta: se enciende tras probarlo en la bandeja 5.
   */
  readonly infoTrasTraspaso?: boolean;
  /**
   * Auditoría de diseño (filas 1-2): `AGENTE_INFO_TRAS_TRASPASO_SENALES`, las señales de que una asesora tomó el control y
   * la IA deja de responder lo informativo: `escribe`, `asigna`, `nota` (por defecto `escribe,asigna`). El panel del CRM
   * las puede cambiar (bloque `operacion.trasTraspaso`, `nucleo/operacion.ts`). Una señal desconocida hace fallar el arranque.
   */
  readonly senalesTomaControl?: SenalTomaControl[];

  /**
   * si el cliente no contesta a la última respuesta de la IA, UNA vez por conversación, entre 3 y 22 horas después
   * y en horario de chat, se le escribe el texto de seguimiento (turnos/seguimiento.ts). `sombra` solo registra a quién se
   * le escribiría. Lo decide el negocio en «Inteligencia artificial» (195); `AGENTE_SEGUIMIENTO` queda de freno (y
   * `sombra` lo deja en prueba). Apagado por defecto.
   */
  readonly seguimientoServidor: ModoServidorInterruptor;
  get seguimiento(): 'apagado' | 'sombra' | 'encendido' {
    return modoEfectivo(this.seguimientoServidor, decisionesDelCrm().seguimiento);
  }
  /**
   * si la IA quedó esperando al cliente en la agenda (los 3 horarios, los datos o el resumen), UNA vez
   * por espera y como mucho una cada 24 h, en horario de chat y en las bandejas de AGENTE_SEGUIMIENTO_BANDEJAS, un texto
   * fijo por etapa (turnos/seguimiento.ts). Independiente del otro seguimiento. Lo decide el negocio (195);
   * `AGENTE_SEGUIMIENTO_AGENDA` queda de freno.
   */
  readonly seguimientoAgendaServidor: ModoServidorInterruptor;
  get seguimientoAgenda(): 'apagado' | 'sombra' | 'encendido' {
    return modoEfectivo(this.seguimientoAgendaServidor, decisionesDelCrm().seguimientoAgenda);
  }
  /**
   * `AGENTE_AGENDA_VISIBLE` (`encendido` | `apagado`). La agenda que espera al cliente más
   * de 6 h recibe agenda-asesora y una nota (turnos/seguimiento.ts, hacerVisibles). Sin la variable: encendido si la IA
   * confirma (AGENTE_AGENDA_IA_CONFIRMA encendido, el valor por defecto), apagado si no.
   */
  readonly agendaVisible: boolean;
  /**
   * R3-A (propuesta por defecto como): `AGENTE_EXTRACCION` (`reglas` por defecto | `modelo`).
   * Con `modelo`, en los turnos de la Agenda de la IA los datos para agendar (nombre, documento, edad, la elección y el
   * servicio) los lee el modelo (`llm/extractor-agenda.ts`) y los valida el código (`motor/validar-datos.ts`); si el
   * modelo no responde, las reglas de hoy. Con `reglas`, lo de hoy.
   */
  readonly extraccion: ModoExtraccion;


  /**
   * (CIERRE): área de interés antes del reparto. `AGENTE_EQUIPO_POR_AREA`:
   * `apagado` (por defecto: ni anota el área ni toca el equipo, como antes), `anotar` (atributos
   * `area_interes` y `area_principal` en la conversación, antes de pasar a personas) o `asignar` (además,
   * al pasar a personas, el equipo del área principal de `AGENTE_EQUIPOS_AREA` en vez del de escalado;
   * sin equipo para el área, o con uno de ejemplo, como hoy). `AGENTE_EQUIPOS_AREA`: «área=id,…».
   */
  readonly equipoPorArea: ConfiguracionEquipoPorArea;

  /**
   * horario de la IA. `AGENTE_HORARIO_IA`: `24-7` (por defecto: responde a
   * cualquier hora, como hoy) o `en-horario` (solo dentro de `AGENTE_HORARIO_IA_VENTANA`, en hora de
   * la ciudad; fuera, pasa la conversación al equipo sin responder, salvo riesgo vital, urgencia y menor de
   * edad). `en-horario` contradice y C-35: necesita una D-nn antes de encenderlo.
   */
  readonly horarioIa: ConfiguracionHorarioIa;

  /**
   * AGN (responsable del CRM: «que responda una sola vez como las asesoras, deberías colocarle un
   * buffer o algo»): espera por silencio antes de responder una ráfaga. `AGENTE_RAFAGA_ESPERA_S` (0 por defecto: cada
   * mensaje es un turno, como hoy; el de producción, en ops/compose/prod/README.md): segundos sin mensajes nuevos del cliente antes de responder,
   * una sola vez, a todo lo que escribió. `AGENTE_RAFAGA_TOPE_S` (90 por defecto): desde el primer mensaje de la
   * ráfaga; pasado el tope se responde aunque siga escribiendo. Ver `CasosTurno` (casos-turno.ts) y el README.
   */
  readonly rafaga: ConfiguracionRafaga;

  /**
   * material que el agente puede enviar tras su respuesta (el PDF
   * de términos de la asesoría y el enlace de la política de retracto, MAT-001
   * y MAT-002 del cerebro). Apagado por defecto. Las fotos de antes y después
   * tienen su propio interruptor y, además, no salen mientras el cerebro no
   * tenga H-036 (autorización de uso) en VIGENTE.
   */
  readonly material: {
    documentos: boolean;
    imagenes: boolean;
    /** Ruta del PDF de términos de la asesoría dentro del contenedor; sin él, va el enlace de la web. */
    pdfTerminos: string | null;
    /** Carpeta con las imágenes del material (por nombre de archivo de `material.json`). */
    carpetaImagenes: string | null;
  };

  /**
   * biblioteca de audios aprobados de las asesoras (`voz/biblioteca.ts`).
   * `AGENTE_AUDIOS_BIBLIOTECA` (`apagado` por defecto | `encendido`) y `AGENTE_AUDIOS_MANIFIESTO` (ruta del
   * manifiesto en el contenedor). Apagada, ningún audio de la biblioteca sale.
   */
  readonly audios: ConfiguracionAudios;

  /**
   * las bandejas donde trabaja el agente (`AGENTE_BANDEJAS`, `turnos/bandejas-agente.ts`). `null`:
   * todas, como antes (aviso al arrancar). Opcional para los dobles de las pruebas: sin ella, todas.
   */
  readonly bandejas?: ReadonlySet<number> | null;

  constructor() {
    this.puerto = Number(process.env.PORT ?? 4100);
    this.databaseUrl = exigir('DATABASE_URL');
    this.redisUrl = exigir('REDIS_URL');
    this.redisVolatilUrl = (process.env.REDIS_VOLATIL_URL ?? '').trim() || null;
    const claveCola = (process.env.AGENTE_CLAVE_COLA ?? '').trim();
    if (claveCola && !/^[0-9a-fA-F]{64}$/.test(claveCola)) throw new Error('AGENTE_CLAVE_COLA debe tener 64 caracteres hexadecimales (32 bytes).');
    this.claveCola = claveCola ? Buffer.from(claveCola, 'hex') : null;
    this.turnosParalelos = turnosParalelosDe(process.env.AGENTE_TURNOS_PARALELOS);
    this.chatwoot = {
      url: sinBarra(exigir('CHATWOOT_URL')),
      cuentaId: exigir('CHATWOOT_CUENTA_ID'),
      tokenBot: exigir('CHATWOOT_BOT_TOKEN'),
      secretoBot: exigir('CHATWOOT_BOT_SECRETO'),
      equipoEscaladoId: (process.env.CHATWOOT_EQUIPO_ESCALADO_ID ?? '').trim() || null,
      usuariosTecnicos: idsDeUsuarios(process.env.CHATWOOT_USUARIOS_TECNICOS ?? ''),
      autorNotasCampana: autorNotasCampanaDe(process.env.CHATWOOT_AUTOR_NOTAS_CAMPANA),
      tokenLectura: (process.env.CHATWOOT_TOKEN_LECTURA ?? '').trim() || null,
    };
    const token = exigir('AGENTE_TOKEN_SERVICIO');
    if (token.length < 32) throw new Error('AGENTE_TOKEN_SERVICIO debe tener al menos 32 caracteres.');
    const panel = (process.env.CRM_PANEL_URL ?? '').trim();
    this.crm = { url: sinBarra(exigir('CRM_URL')), token, panelUrl: panel ? sinBarra(panel) : null };
    const dias = Number(process.env.TURNOS_RETENCION_DIAS ?? 90);
    if (!Number.isInteger(dias) || dias < 1) throw new Error('TURNOS_RETENCION_DIAS debe ser un entero positivo.');
    this.retencionTurnosDias = dias;

    const url = (process.env.LLM_URL ?? '').trim();
    const clave = (process.env.LLM_CLAVE ?? '').trim();
    if (!url || !clave) throw new Error('Faltan LLM_URL o LLM_CLAVE: el agente siempre responde con el modelo.');
    const obsoletas = ['AGENTE_LLM', 'LLM_INBOXES_PRUEBA', 'AGENTE_MODO', 'AGENTE_MODO_BANDEJAS'].filter((v) => process.env[v] !== undefined);
    if (obsoletas.length) console.warn(`Variables obsoletas (se ignoran; un solo modo desde IA28): ${obsoletas.join(', ')}`);
    // T3: el proveedor principal y el respaldo (lanza con un valor que no vale).
    const proveedores = configuracionProveedores(process.env);
    this.llm = {
      url: url ? sinBarra(url) : null,
      clave: clave || null,
      modelo: proveedores.modelo,
      proveedor: proveedores.proveedor,
      respaldo: proveedores.respaldo,
      aliasDeepseek: proveedores.aliasDeepseek,
      // 2.14 /: 20.000.000 por defecto (antes, «sin_tope»); «sin_tope» (Infinity) sigue disponible; un número, como antes.
      tokensDia: topeTokensDia(process.env['LLM_TOKENS_DIA']),
      turnosConversacion: entero('LLM_TURNOS_CONVERSACION', 20),
      // IA28: la temperatura, configurable para medirla (DeepSeek sugiere 1.3 para conversación); por
      // defecto la de siempre (0.3). Fuera de 0–2 hace fallar el arranque.
      temperatura: temperaturaDe(process.env['LLM_TEMPERATURA']),
      ...((process.env['LLM_PLAZO_MS'] ?? '').trim() ? { plazoMs: entero('LLM_PLAZO_MS', 20_000) } : {}),
    };
    this.voz = configuracionVoz(process.env);
    this.saldo = configuracionConsumo(process.env, (aviso) => console.warn(aviso)).saldo;
    this.cerebro = configuracionCerebro(process.env);
    this.porConfirmar = configuracionPorConfirmar(process.env);
    this.contexto = configuracionContexto(process.env);
    this.pidePersona = configuracionPidePersona(process.env);
    this.queSigaLaIaServidor = modoServidor(process.env, 'AGENTE_QUE_SIGA_LA_IA', false);
    this.ingles = configuracionIngles(process.env);
    this.acuseTraspaso = configuracionAcuseTraspaso(process.env);
    this.infoTrasTraspaso = configuracionInfoTrasTraspaso(process.env); // R9 (punto 5)
    this.senalesTomaControl = configuracionSenalesTomaControl(process.env); // auditoría de diseño (filas 1-2)
    this.seguimientoServidor = modoServidor(process.env, 'AGENTE_SEGUIMIENTO', true); // ; 195: el negocio decide
    this.seguimientoAgendaServidor = modoServidor(process.env, 'AGENTE_SEGUIMIENTO_AGENDA', true); //  
    this.agendaVisible = configuracionAgendaVisible(process.env); // 
    this.extraccion = configuracionExtraccion(process.env); // R3-A
    this.material = configuracionMaterial(process.env);
    this.equipoPorArea = configuracionEquipoPorArea(process.env);
    this.horarioIa = configuracionHorarioIa(process.env);
    this.rafaga = configuracionRafaga(process.env); // AGN 
    this.audios = configuracionAudios(process.env); // 
    this.bandejas = bandejasDelAgente(process.env); // : lanza con un valor que no es una lista de ids
    if (!this.bandejas) console.warn(AVISO_SIN_BANDEJAS);
  }
}

/** AGN la espera por silencio de la ráfaga, en milisegundos. `esperaMs` 0: sin espera (como hoy). */
export interface ConfiguracionRafaga {
  esperaMs: number;
  topeMs: number;
}

/** AGN límites de `AGENTE_RAFAGA_ESPERA_S` (0 = apagado) y de `AGENTE_RAFAGA_TOPE_S`. */
export const RAFAGA_ESPERA_MAX_S = 120;
export const RAFAGA_TOPE_POR_DEFECTO_S = 90;
export const RAFAGA_TOPE_MAX_S = 600;

/**
 * AGN `AGENTE_RAFAGA_ESPERA_S` (vacío o ausente: 0, el comportamiento de hoy; si no, un entero de 0 a 120
 * escrito con cifras) y `AGENTE_RAFAGA_TOPE_S` (vacío o ausente: 90; si no, un entero de 1 a 600, no menor que la
 * espera). Otro valor hace fallar el arranque, también con la espera en 0: un error de escritura no puede dejar al
 * agente esperando de más ni respondiendo a cada mensaje sin que nadie lo vea. Pura.
 */
export function configuracionRafaga(entorno: Record<string, string | undefined>): ConfiguracionRafaga {
  const leer = (nombre: string, porDefecto: number, minimo: number, maximo: number): number => {
    const texto = (entorno[nombre] ?? '').trim();
    if (texto === '') return porDefecto;
    const n = /^\d{1,3}$/.test(texto) ? Number(texto) : Number.NaN;
    if (!Number.isInteger(n) || n < minimo || n > maximo) throw new Error(`${nombre} debe ser un entero de ${minimo} a ${maximo} (segundos), no «${texto.slice(0, 20)}».`);
    return n;
  };
  const espera = leer('AGENTE_RAFAGA_ESPERA_S', 0, 0, RAFAGA_ESPERA_MAX_S);
  const tope = leer('AGENTE_RAFAGA_TOPE_S', RAFAGA_TOPE_POR_DEFECTO_S, 1, RAFAGA_TOPE_MAX_S);
  if (tope < espera) throw new Error(`AGENTE_RAFAGA_TOPE_S (${tope}) no puede ser menor que AGENTE_RAFAGA_ESPERA_S (${espera}).`);
  return { esperaMs: espera * 1000, topeMs: tope * 1000 };
}

/** `AGENTE_CEREBRO_POR_CONFIRMAR`: «neutra» (por defecto) o «afirmar». Un valor raro hace fallar el arranque. */
export function configuracionPorConfirmar(entorno: Record<string, string | undefined>): Configuracion['porConfirmar'] {
  const valor = (entorno['AGENTE_CEREBRO_POR_CONFIRMAR'] ?? '').trim().toLowerCase() || 'neutra';
  if (valor !== 'neutra' && valor !== 'afirmar') throw new Error(`AGENTE_CEREBRO_POR_CONFIRMAR debe ser «neutra» o «afirmar», no «${valor}».`);
  return valor;
}

/** `AGENTE_PIDE_PERSONA`: «pasar» (por defecto) u «ofrecer». Un valor raro hace fallar el arranque. */
export function configuracionPidePersona(entorno: Record<string, string | undefined>): Configuracion['pidePersona'] {
  const valor = (entorno['AGENTE_PIDE_PERSONA'] ?? '').trim().toLowerCase() || 'pasar';
  if (valor !== 'pasar' && valor !== 'ofrecer') throw new Error(`AGENTE_PIDE_PERSONA debe ser «pasar» u «ofrecer», no «${valor}».`);
  return valor;
}

/**
 * `AGENTE_QUE_SIGA_LA_IA` sin decisión del negocio: encendido solo con «encendido» (vacía o «panel»: lo
 * decide el negocio; sin decisión, apagado). Un valor raro hace fallar el arranque.
 */
export function configuracionQueSigaLaIa(entorno: Record<string, string | undefined>): boolean {
  return modoServidor(entorno, 'AGENTE_QUE_SIGA_LA_IA', false) === 'encendido';
}

/** IA28: `LLM_TEMPERATURA` (0 a 2; vacía, 0.3). Pura. */
export function temperaturaDe(valor: string | undefined): number {
  const crudo = (valor ?? '').trim();
  if (!crudo) return 0.3;
  const n = Number(crudo);
  if (!Number.isFinite(n) || n < 0 || n > 2) throw new Error(`LLM_TEMPERATURA debe ser un número entre 0 y 2, no «${crudo.slice(0, 20)}».`);
  return n;
}

/** `AGENTE_INGLES`: «apagado» (por defecto) o «encendido». Un valor raro hace fallar el arranque. */
export function configuracionIngles(entorno: Record<string, string | undefined>): boolean {
  const valor = (entorno['AGENTE_INGLES'] ?? '').trim().toLowerCase() || 'apagado';
  if (valor !== 'apagado' && valor !== 'encendido') throw new Error(`AGENTE_INGLES debe ser «apagado» o «encendido», no «${valor.slice(0, 20)}».`);
  return valor === 'encendido';
}

/**
 * `AGENTE_SEGUIMIENTO` (o `AGENTE_SEGUIMIENTO_AGENDA`) sin decisión del negocio: «apagado» (vacía o «panel»,
 * mientras el negocio no decida), «sombra» o «encendido». Un valor raro hace fallar el arranque.
 */
export function configuracionSeguimiento(entorno: Record<string, string | undefined>, variable = 'AGENTE_SEGUIMIENTO'): 'apagado' | 'sombra' | 'encendido' {
  return modoEfectivo(modoServidor(entorno, variable, true), null);
}

/** `AGENTE_AGENDA_VISIBLE`; sin ella, encendido si AGENTE_AGENDA_IA_CONFIRMA no es «apagado». */
export function configuracionAgendaVisible(entorno: Record<string, string | undefined>): boolean {
  const valor = (entorno['AGENTE_AGENDA_VISIBLE'] ?? '').trim().toLowerCase();
  if (valor === 'encendido') return true;
  if (valor === 'apagado') return false;
  if (valor) throw new Error(`AGENTE_AGENDA_VISIBLE debe ser «encendido» o «apagado», no «${valor.slice(0, 20)}».`);
  return (entorno['AGENTE_AGENDA_IA_CONFIRMA'] ?? '').trim().toLowerCase() !== 'apagado';
}

/** R3-A: `AGENTE_EXTRACCION`, «reglas» (lo de hoy) o «modelo» (el extractor y el validador de la agenda). */
export type ModoExtraccion = 'reglas' | 'modelo';

/** R3-A: `AGENTE_EXTRACCION`: «reglas» (por defecto, vacío o ausente) o «modelo». Un valor raro hace fallar el arranque. */
export function configuracionExtraccion(entorno: Record<string, string | undefined>): ModoExtraccion {
  const valor = (entorno['AGENTE_EXTRACCION'] ?? '').trim().toLowerCase() || 'reglas';
  if (valor !== 'reglas' && valor !== 'modelo') throw new Error(`AGENTE_EXTRACCION debe ser «reglas» o «modelo», no «${valor.slice(0, 20)}».`);
  return valor;
}

/** EVAL-REV A3 (cambio 1): `AGENTE_ACUSE_TRASPASO`: «apagado» (por defecto) o «encendido». Un valor raro hace fallar el arranque. */
/** R9 (punto 5): `AGENTE_INFO_TRAS_TRASPASO`: «apagado» (por defecto) o «encendido». Un valor raro hace fallar el arranque. */
export function configuracionInfoTrasTraspaso(entorno: Record<string, string | undefined>): boolean {
  const valor = (entorno['AGENTE_INFO_TRAS_TRASPASO'] ?? '').trim().toLowerCase() || 'apagado';
  if (valor !== 'apagado' && valor !== 'encendido') throw new Error(`AGENTE_INFO_TRAS_TRASPASO debe ser «apagado» o «encendido», no «${valor.slice(0, 20)}».`);
  return valor === 'encendido';
}

/** Auditoría (filas 1-2): `AGENTE_INFO_TRAS_TRASPASO_SENALES`; vacía, las de por defecto. Una desconocida hace fallar el arranque. */
export function configuracionSenalesTomaControl(entorno: Record<string, string | undefined>): SenalTomaControl[] {
  const { senales, desconocidas } = senalesDeTexto(entorno['AGENTE_INFO_TRAS_TRASPASO_SENALES'] ?? '');
  if (desconocidas.length) throw new Error(`AGENTE_INFO_TRAS_TRASPASO_SENALES solo admite ${SENALES_TOMA_CONTROL.join(', ')}.`);
  return senales.length ? senales : [...SENALES_TOMA_CONTROL_POR_DEFECTO];
}

export function configuracionAcuseTraspaso(entorno: Record<string, string | undefined>): boolean {
  const valor = (entorno['AGENTE_ACUSE_TRASPASO'] ?? '').trim().toLowerCase() || 'apagado';
  if (valor !== 'apagado' && valor !== 'encendido') throw new Error(`AGENTE_ACUSE_TRASPASO debe ser «apagado» o «encendido», no «${valor.slice(0, 20)}».`);
  return valor === 'encendido';
}

/**
 * `AGENTE_CEREBRO`: «encendido» (por defecto), «apagado» o «herramientas». Un valor raro hace fallar el arranque, como
 * `AGENTE_LLM`.: «herramientas» es «encendido» para el cerebro de conocimiento y, además, enciende el cerebro
 * con herramientas (`src/cerebro/enganche.ts`, `modoCerebro`).
 */
export function configuracionCerebro(entorno: Record<string, string | undefined>): Configuracion['cerebro'] {
  const valor = (entorno['AGENTE_CEREBRO'] ?? '').trim().toLowerCase() || 'encendido';
  if (valor === 'herramientas') return 'encendido';
  if (valor !== 'encendido' && valor !== 'apagado') throw new Error(`AGENTE_CEREBRO debe ser «encendido», «apagado» o «herramientas», no «${valor}».`);
  return valor;
}

/**
 * `AGENTE_MATERIAL` («apagado» por defecto, o «documentos»),
 * `AGENTE_MATERIAL_IMAGENES` («apagado» por defecto, o «encendido»),
 * `AGENTE_MATERIAL_PDF_TERMINOS` y `AGENTE_MATERIAL_CARPETA`. Pura.
 */
export function configuracionMaterial(entorno: Record<string, string | undefined>): Configuracion['material'] {
  const documentos = (entorno['AGENTE_MATERIAL'] ?? '').trim().toLowerCase() || 'apagado';
  if (documentos !== 'apagado' && documentos !== 'documentos') throw new Error(`AGENTE_MATERIAL debe ser «apagado» o «documentos», no «${documentos}».`);
  const imagenes = (entorno['AGENTE_MATERIAL_IMAGENES'] ?? '').trim().toLowerCase() || 'apagado';
  if (imagenes !== 'apagado' && imagenes !== 'encendido') throw new Error(`AGENTE_MATERIAL_IMAGENES debe ser «apagado» o «encendido», no «${imagenes}».`);
  return {
    documentos: documentos === 'documentos',
    imagenes: imagenes === 'encendido',
    pdfTerminos: (entorno['AGENTE_MATERIAL_PDF_TERMINOS'] ?? '').trim() || null,
    carpetaImagenes: (entorno['AGENTE_MATERIAL_CARPETA'] ?? '').trim() || null,
  };
}

/** (orden del cliente, por el equipo): «de cada tres mensajes un audio». */
export const VOZ_CADA_POR_DEFECTO = 3;
/** Límites de `AGENTE_VOZ_CADA`: 1 (todas las respuestas) a 10. */
export const VOZ_CADA_MIN = 1;
export const VOZ_CADA_MAX = 10;

/**
 * `AGENTE_VOZ_CADA`: vacío o ausente, 3; si no, un entero de 1 a 10 escrito
 * con cifras («3», no «3.0» ni «tres»). Otro valor hace fallar el arranque,
 * aunque la voz esté apagada (como los topes): un error de escritura no puede
 * dejar la voz en cada respuesta.
 */
export function cadaRespuestasDeVoz(valor: string | undefined): number {
  const texto = (valor ?? '').trim();
  if (texto === '') return VOZ_CADA_POR_DEFECTO;
  const n = /^\d{1,2}$/.test(texto) ? Number(texto) : Number.NaN;
  if (!Number.isInteger(n) || n < VOZ_CADA_MIN || n > VOZ_CADA_MAX) {
    throw new Error(`AGENTE_VOZ_CADA debe ser un entero de ${VOZ_CADA_MIN} a ${VOZ_CADA_MAX}, no «${texto.slice(0, 20)}».`);
  }
  return n;
}

/**
 * Propuesta: `AGENTE_VOZ_PROBABILIDAD_AUDIO` vacío o ausente, 85; si no, un entero de 0 a 100. Un valor raro hace
 * fallar el arranque (como `AGENTE_VOZ_CADA`): un error de escritura no puede dejar la voz en todas las respuestas.
 */
export const VOZ_PROBABILIDAD_CON_AUDIO_POR_DEFECTO = 85;
export function probabilidadDeVoz(valor: string | undefined, porDefecto = VOZ_PROBABILIDAD_CON_AUDIO_POR_DEFECTO): number {
  const texto = (valor ?? '').trim();
  if (texto === '') return porDefecto;
  const n = Number(texto);
  if (!Number.isInteger(n) || n < 0 || n > 100) throw new Error(`AGENTE_VOZ_PROBABILIDAD* debe ser un entero de 0 a 100, no «${texto.slice(0, 20)}».`);
  return n;
}

/**
 * («Apagar la transcripción»): `AGENTE_VOZ_TRANSCRIPCION`
 * vacío, ausente o `apagado` → sin STT; `encendido` → STT (si `AGENTE_VOZ=produccion`). Otro valor hace
 * fallar el arranque, también con la voz apagada: un error de escritura no puede dejarla encendida.
 */
export function transcripcionDeVoz(valor: string | undefined): boolean {
  const texto = (valor ?? '').trim().toLowerCase() || 'apagado';
  if (texto !== 'apagado' && texto !== 'encendido' && texto !== 'panel') {
    throw new Error(`AGENTE_VOZ_TRANSCRIPCION debe ser «apagado», «encendido» o «panel», no «${texto.slice(0, 20)}».`);
  }
  // 195: «panel» deja escuchar las notas de voz si el negocio lo enciende en «Voz y fotos».
  return texto !== 'apagado';
}

/**
 * La configuración de las notas de voz, leída de un entorno. Pura (se prueba
 * sin tocar `process.env`). Un `AGENTE_VOZ` desconocido hace fallar el
 * arranque, como `AGENTE_LLM`; la falta de clave o de voz no: el agente
 * arranca con la voz apagada y solo texto.
 */
export function configuracionVoz(entorno: Record<string, string | undefined>): Configuracion['voz'] {
  const crudo = (entorno['AGENTE_VOZ'] ?? 'apagado').trim().toLowerCase() || 'apagado';
  if (crudo !== 'apagado' && crudo !== 'produccion' && crudo !== 'panel') throw new Error(`AGENTE_VOZ debe ser «apagado», «produccion» o «panel», no «${crudo}».`);
  // 195: «panel» es «produccion» que enciende el negocio en «Voz y fotos» (sin valor publicado, apagada).
  const pedido = crudo === 'panel' ? 'produccion' : crudo;
  const clave = (entorno['ELEVENLABS_API_KEY'] ?? '').trim() || null;
  const vozId = (entorno['ELEVENLABS_VOICE_ID'] ?? '').trim() || null;
  const motivoApagado = pedido === 'apagado' ? 'AGENTE_VOZ=apagado' : !clave ? 'falta ELEVENLABS_API_KEY' : !vozId ? 'falta ELEVENLABS_VOICE_ID' : null;
  const numero = (nombre: string, porDefecto: number) => {
    const valor = Number((entorno[nombre] ?? '').trim() || porDefecto);
    if (!Number.isInteger(valor) || valor < 1) throw new Error(`${nombre} debe ser un entero positivo.`);
    return valor;
  };
  return {
    modo: motivoApagado ? 'apagado' : 'produccion',
    motivoApagado,
    url: sinBarra((entorno['ELEVENLABS_URL'] ?? '').trim() || 'https://api.elevenlabs.io'),
    clave,
    vozId,
    modeloTts: (entorno['ELEVENLABS_MODELO_TTS'] ?? '').trim() || 'eleven_multilingual_v2',
    modeloStt: (entorno['ELEVENLABS_MODELO_STT'] ?? '').trim() || 'scribe_v2',
    // 2.14 /: máximo real 15.635 caracteres (consumo_voz); 50.000 es 3 veces eso. Antes, 10.000 por
    // defecto (por debajo del máximo) y 10.000.000 en producción (sin efecto).
    caracteresDia: numero('ELEVENLABS_TTS_CARACTERES_DIA', TOPE_VOZ_CARACTERES_DIA_POR_DEFECTO),
    minutosDia: numero('ELEVENLABS_STT_MINUTOS_DIA', 60),
    cadaRespuestas: cadaRespuestasDeVoz(entorno['AGENTE_VOZ_CADA']),
    probabilidadConAudio: probabilidadDeVoz(entorno['AGENTE_VOZ_PROBABILIDAD_AUDIO'], VOZ_PROBABILIDAD_CON_AUDIO_POR_DEFECTO),
    // la regla de los 280 caracteres dejó de aplicarse; su variable ya no se lee (ni hace fallar).
    umbralObsoleto: (entorno['AGENTE_VOZ_UMBRAL_CARACTERES'] ?? '').trim() !== '',
    transcripcion: transcripcionDeVoz(entorno['AGENTE_VOZ_TRANSCRIPCION']),
    soloPanel: crudo === 'panel',
    transcripcionSoloPanel: (entorno['AGENTE_VOZ_TRANSCRIPCION'] ?? '').trim().toLowerCase() === 'panel',
  };
}

/**
 * El Redis de la ráfaga y del historial: el volátil o ninguno. Una
 * configuración que no lo declare (una parcial de prueba) no tiene ninguno.
 */
export function urlRedisVolatil(configuracion: Partial<Pick<Configuracion, 'redisVolatilUrl'>>): string | null {
  return configuracion.redisVolatilUrl ?? null;
}

/**
 * Lo que dice un Redis de su persistencia (`CONFIG GET appendonly` y `save`),
 * juzgado: vacío si no guarda nada en disco; si no, qué guarda. Pura: se
 * prueba sin Redis.
 */
export function persistenciaDeRedis(appendonly: string | null, save: string | null): string[] {
  const hallazgos: string[] = [];
  if (appendonly === null || appendonly.trim().toLowerCase() !== 'no') hallazgos.push(`appendonly=${appendonly ?? 'desconocido'}`);
  if (save === null || save.trim() !== '') hallazgos.push(`save=«${save ?? 'desconocido'}»`);
  return hallazgos;
}

/**
 * `CHATWOOT_USUARIOS_TECNICOS`: ids de Chatwoot separados por comas (H4). Un
 * valor que no es un id hace fallar el arranque: un error de escritura no
 * puede dejar contando como persona a un usuario técnico.
 */
export function idsDeUsuarios(valor: string): string[] {
  const ids = valor.split(',').map((x) => x.trim()).filter(Boolean);
  const malo = ids.find((id) => !/^\d+$/.test(id));
  if (malo !== undefined) throw new Error(`CHATWOOT_USUARIOS_TECNICOS debe tener ids numéricos separados por comas («${malo.slice(0, 20)}» no lo es).`);
  return [...new Set(ids)];
}

function exigir(nombre: string): string {
  const valor = (process.env[nombre] ?? '').trim();
  if (!valor) throw new Error(`Falta la variable ${nombre}.`);
  return valor;
}

function sinBarra(url: string): string {
  return url.replace(/\/+$/, '');
}

function entero(nombre: string, porDefecto: number): number {
  const valor = Number(process.env[nombre] ?? porDefecto);
  if (!Number.isInteger(valor) || valor < 1) throw new Error(`${nombre} debe ser un entero positivo.`);
  return valor;
}

/** `AGENTE_TURNOS_PARALELOS`: vacía, 40; un entero de 1 a 100; otra cosa, error al arrancar (no se adivina). */
export function turnosParalelosDe(crudo: string | undefined): number {
  const texto = (crudo ?? '').trim();
  if (!texto) return 40;
  const n = Number(texto);
  if (!Number.isInteger(n) || n < 1 || n > 100) throw new Error('AGENTE_TURNOS_PARALELOS debe ser un entero de 1 a 100.');
  return n;
}

/**
 * `CHATWOOT_AUTOR_NOTAS_CAMPANA`, un id numérico de Chatwoot, o `null` si está vacío. Un valor que no es un id no
 * enciende nada a medias: el agente no arranca y lo dice (mismo criterio que `CHATWOOT_USUARIOS_TECNICOS`).
 */
export function autorNotasCampanaDe(valor: string | undefined): string | null {
  const limpio = (valor ?? '').trim();
  if (!limpio) return null;
  if (!/^\d+$/.test(limpio)) throw new Error(`CHATWOOT_AUTOR_NOTAS_CAMPANA debe ser el id numérico de un usuario de Chatwoot («${limpio.slice(0, 20)}» no lo es).`);
  return limpio;
}
