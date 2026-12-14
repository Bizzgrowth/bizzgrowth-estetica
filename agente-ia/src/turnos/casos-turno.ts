import { createHash, randomUUID } from 'crypto';
import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { ContextoAgente, PeticionContextoAgente, TrazaTurno } from '../comun/contratos';
import { celularEnTexto, motivoAlertaDeAgente, NOMBRE_RED, VENTANA_RED_MS, type RedSocial } from '../comun/contratos';
import { CerebroHerramientas, FLAG_VUELTA_DE_PERSONA, redaccionDelCerebro, yaRespondioElAgente, type ResultadoCerebro, type TrasTraspaso } from '../cerebro/cerebro';
import { decisionParaElCerebro, marcasDelMotor, paraElCerebro } from '../cerebro/enganche';
import { citaDichaPorElEquipo, type CitaDelEquipo } from '../cerebro/calidad-turno';
import type { MarcasGuarda } from '../cerebro/estado';
import { vigiaDeMensajesNuevos } from '../revisor/rafaga';
import { leerBuscarCatalogo } from '../cerebro/contrato-catalogo';
import { conIdentificacionDelPrimero, FLAG_IDENTIFICACION, FLAG_IDENTIFICACION_CEREBRO, textoDeIdentificacion } from './identificacion';
import { AgenteLlm, datosConocidos, motivoParaOmitirDelHistorial, entradasDeCodigo, historialConLoEnviado, nombresDeLaAgenda, type Redaccion } from '../llm/agente-llm';
import { Historial, type EntradaHistorial } from '../llm/historial';
import { PUERTO_MODELO, type PuertoModelo } from '../llm/cliente';
import { camposDados, extraerDatosAgenda, PLAZO_EXTRACTOR_AGENDA_MS, respaldoDeLasReglas, type DatosAgendaExtraidos } from '../llm/extractor-agenda';
import { fusionarDatosAgenda, tipoDocumentoSuelto, validarDatosAgenda, type DatosValidados } from '../motor/validar-datos';
import { BaseDatos } from '../nucleo/base-datos';
import { Colas, EsperarRafaga, EsperarTurno } from '../nucleo/colas';
import { cierreSinRepetir } from './sin-repetir';
import { Configuracion, configuracionExtraccion, type ConfiguracionRafaga, type ModoExtraccion } from '../nucleo/configuracion';
import { ErrorDependencia } from '../nucleo/errores';
import { conCronometro, Cronometro, cronometroDelTurno, lineaDeTiempos, medirEtapa } from '../nucleo/tiempos';
import { seudonimizar } from '../llm/seudonimizar';
import { AlmacenTrazas, construirTraza, decisionDeTraza, diasDeTrazas, modelosDelTurno, type DatosTrazaCerebro } from '../transparencia/trazas';
import { configuracionEscribiendo, IndicadorEscribiendo } from '../integraciones/escribiendo';
import { ConfiguracionIaEnCaliente, datosDelNegocio, huellaIaDelContexto, interruptoresDeVoz, protocoloDetieneIa, versionIaDelContexto, type ConfiguracionIaEfectiva, type FuenteConfiguracionIa } from '../nucleo/config-ia';
import { operacionNegocio } from '../nucleo/operacion-negocio';
import {
  hayEmergencia,
  enRafaga,
  citaParaOtraPersona,
  diceParaMi,
  mencionaPariente,
  paraMiYOtra,
  mencionaOtroTercero,
  citaDeUnPariente,
  pidePersona,
  pideSupresion,
  preguntaPorPrecio,
  revocaSinDuda,
  riesgoVital,
  solicitudSobreDatos,
  unirRafaga,
} from '../motor/senales';
import { normalizar } from '../motor/salida';
import {
  agendaDeFlags,
  agendaIaEnCurso,
  preguntaPorLoQueFalta,
  FLAG_AGENDA_CERRADA,
  FLAG_AGENDA_COMPLETA,
  FLAG_AGENDA_EN_CURSO,
  FLAG_AGENDA_TRASPASADA,
  FLAG_OFRECIO_AGENDAR,
  FLAG_PERSONA_OFRECIDA,
  ofreceAgendar,
  PREFIJO_AGENDA,
  PREFIJO_PREGUNTA_AGENDA,
  FLAG_AGENDA_D196,
  PREFIJO_FUERA_DE_CATALOGO,
  PREFIJO_FUERA_DE_ALCANCE,
  FLAG_AGENDA,
  MOTIVO_AGENDA_MENOS_2H,
  planAgendaIa,
  pasoDeAgenda,
  perfilIaDelMensaje,
  flagsDeAgenda,
  FLAG_AGENDA_PERFIL,
  FLAG_AGENDA_PERFIL_SIN_PEDIR,
  FLAG_AGENDA_PERFIL_SIN_RESPUESTA,
  MOTIVO_AGENDA_IA_CONFIRMADA,
  MOTIVO_AGENDA_IA_SIN_DATOS,
  textoResumenConDatos,
  TEXTO_RIESGO_VITAL,
  type EstadoAgenda,
  FLAG_CUIDADOS_MATERIAL,
  FLAG_OPONE_PUBLICIDAD,
  MOTIVO_OPONE_PUBLICIDAD,
  FLAG_ABONO_ASESORIA,
  FLAG_PIDE_COMPROBANTE,
  FLAG_PAGOS_MEDIOS,
  MOTIVO_PAGO,
} from '../motor/reglas';
import { esNoRealizado } from '../conocimiento/catalogo';
import type { ParteDelPerfilAgendaIa, RespuestaApartarAgendaIa, RespuestaConfirmarAgendaIa } from '../comun/contratos';
import {
  claveApartar,
  cupoApartado,
  ETIQUETA_AGENDA_ASESORA,
  ETIQUETA_AGENDAR_ASESORIA,
  ETIQUETA_IA_AGENDANDO,
  FLAG_AGENDA_IA_AFINA,
  FLAG_AGENDA_IA_APAGADA,
  FLAG_APARTADA,
  FLAG_ERROR_AGENDA_IA,
  FLAG_IA_AGENDANDO,
  FLAG_IA_EXPLICO_DATOS,
  FLAG_IA_PIDE_CONFIRMAR,
  FLAG_IA_PIDE_DATOS,
  FLAG_IA_CONFIRMADA,
  FLAG_OTRA_PERSONA,
  FLAG_MENCIONA_PARIENTE,
  FLAG_PARA_MI,
  FLAG_PREGUNTA_PARA_QUIEN,
  FLAG_MENCIONA_VARIAS,
  FLAG_MENCIONA_OTRO,
  FLAG_CITA_DE_PARIENTE,
  CLAVE_PARA_QUIEN,
  CLAVE_CONFIRMAR_IA,
  CLAVE_DATOS_TUYOS,
  CLAVE_DATOS_TUYOS_PARCIAL,
  CLAVE_PIDE_DATOS_IA,
  loQueSePide,
  TEXTO_PARA_QUIEN,
  FLAG_SIN_RESERVA,
  FLAG_IA_AVANCE_DATOS,
  FLAG_IA_DESAMBIGUA,
  FLAG_IA_DATOS_SIN_ELEGIR,
  textoSeguimientoResumen,
  PREFIJO_LIBERADA,
  mismoInstante,
  PREFIJO_PIDE_CONFIRMAR,
  modoAgendaIaConfirma,
  ofrecidasDeFlags,
  PREFIJO_APORTE,
  PREFIJO_INICIO,
  FLAG_RESERVA_PENDIENTE,
  FLAG_LIBERADA_TRAS_ENTREGA,
  MOTIVO_CUPO_LIBERADO,
  reservaDeFlags,
  type ModoAgendaIaConfirma,
  type ResultadoAgendaIa,
} from '../motor/agenda-ia';
import { enZonaNegocio, franjaHumana, relojAgenda } from '../motor/agenda-tiempo';
import { PREFIJO_MEMORIA } from '../motor/memoria';
import type { EstadoValidador } from '../llm/validador';
import { frases as frasesDeTexto } from '../llm/verificar-salida';
import { modoAgendaTraspaso, nombreDePilaDicho, paraElModelo, PARTES_DEL_PERFIL, pasoD196DeFlags, preguntaDelPaso, textoSinElPerfil, type ModoAgendaTraspaso } from '../motor/agenda-perfil';
import {
  bienvenidaSegunGenero,
  
  atributosConversacion,
  pasoAgendaDe,
  decidir,
  DIAS_CONTACTO_CONOCIDO,
  
  etiquetasDelPaso,
  excepcionDeHorario,
  FLAG_CONTENIDO_SEXUAL,
  FLAG_SIN_NOTA,
  FLAG_TRAS_FUERA_DE_HORARIO,
  fueraDeHorario,
  HORAS_PARA_VOLVER_A_SALUDAR,
  MOTIVO_CONTENIDO_SEXUAL,
  MOTIVO_FUERA_DE_HORARIO,
  MOTIVO_IA_APAGADA,
  FLAG_IA_DETENIDA,
  notaDeEscalado,
  PREFIJO_INTERES,
  redactaElModeloEnModo,
  aplicarRedaccionModelo,
  conMemoriaDeLoEnviado,
  guiaParaElModelo,
  primerInteresDe,
  PREFIJO_REF_YA_ENVIADA,
  referenciaDelTurno,
  
  
  
  type Decision,
  type EstadoConversacion,
  type PerfilSaludo,
} from './decidir';
import { readFile } from 'fs/promises';
import { escribeUnaMujer, escribeUnHombre, tratamientosEn, tratamientosEnOrden } from '../conocimiento/clasificar';
import { areasDeInteres, atributosDeArea, cargarMapaAreas, equipoDelArea, type MapaAreas, type ModoEquipoPorArea } from './areas';
import { cuandoEscribeUnaPersona, describirVentana, iaResponde, textoCuandoEscribe, ZONA_HORARIA_IA } from './horario';
import {
  conNotaTrasTraspaso,
  cuentaSuTemaSensibleOServicio,
  decisionTrasTraspaso,
  decisionUrgenciasTrasTraspaso,
  decisionUrgenteTrasTraspaso,
  ETIQUETA_PIDIO_URGENTE,
  FLAG_ACUSE_BLOQUEADO,
  FLAG_ACUSE_INCIERTO,
  FLAG_ACUSE_TRASPASO,
  FLAG_DATOS_TRAS_TRASPASO,
  FLAG_PAGO_TRAS_TRASPASO,
  FLAG_PAGO_SOLO_ARCHIVO,
  FLAG_URGENCIAS_TRAS_TRASPASO,
  notaTrasTraspaso,
  pagoTrasTraspaso,
  pideAcuse,
  pideAtencionUrgente,
  riesgoTrasTraspaso,
  type RiesgoTrasTraspaso,
  FLAG_URGENTE_TRAS_TRASPASO,
} from './acuse-traspaso';
import { PREFIJO_MATERIAL, type EnvioMaterial } from '../conocimiento/material';
import type { TrabajoEnvioRechazado, TrabajoRespuestaHumana } from './evento';
import { esNotaDelEquipo, PLAZO_HISTORIAL_MS, planDelHistorial, TOPE_HISTORIAL, VENTANA_HISTORIAL_MS, type Importado, type MensajeHistorial, type PlanHistorial } from './historial-chatwoot';
import { PUERTO_CHATWOOT, PUERTO_CRM, type PuertoChatwoot, type PuertoCrm } from './puertos';
import { conPlazo, instanteMs, previosDeLaRafaga, Rafaga, RAFAGA_MAX_CARACTERES, ttlEsperaSegundos, type EntradaEspera, type MensajeRafaga } from './rafaga';
import { decidirSpam, LIMITE_RESPUESTAS, mensajeProtegido, MOTIVO_SPAM_VELOCIDAD, PREFIJO_HUELLA, VENTANA_VELOCIDAD_MIN } from './antispam';
import { decidirContestador, MOTIVO_CONTESTADOR_NUEVO, NOTA_CONTESTADOR, VENTANA_CONTESTADOR_H, type VeredictoContestador } from './contestador';
import { aplicarVeredicto, claveContacto, FLAG_PAUSA, GuardiaAbuso, type TurnoParaAbuso } from '../abuso';
import { formatearMensaje, unSoloSaludo } from './formato';
import { citaTrasTraspaso, FLAG_INFO_MODELO, FLAG_INFO_TRAS_TRASPASO, guiaInfoTrasTraspaso, lineaDeLaPersonaConLaCita, MOTIVO_INFO_TRAS_TRASPASO, MOTIVOS_TRASPASO_DE_AGENDA, PREFIJO_INFO, preguntaParaElModeloTrasTraspaso, respuestaInformativa, temaInformativo, type CitaTrasTraspaso } from './info-tras-traspaso';
import { motivoParaNoEnviar } from './relectura';
import { esAudioDeBiblioteca, notaDeVozDelTurno, Voz } from '../voz/elevenlabs';
import { textoParaHablar } from '../voz/hablado';
import { noPuedeEscuchar } from '../motor/preferencia-audio';
import { FLAG_NOTA_DE_VOZ, FLAG_VOZ_AZAR, FLAG_VOZ_FORZADA, FLAG_VOZ_NO, FLAG_VOZ_SI, preferenciaDeAudio, preferenciaDeLaConversacion, razonDeVoz, textoFueraDelAudio, textoParaVoz, VOZ_MAX_BYTES } from '../voz/voz';
import { FLAG_DATOS_AGENDA, FLAG_VOZ_CON_TEXTO, fueraDeLaVoz, textoParaReenviar } from '../voz/voz';

// AGN INT-AG (parte 2): la lectura de las fotos de los clientes.
import { LectorImagenes, MARCA_ARCHIVO_ILEGIBLE, pideReenviar, type AdjuntoImagen } from '../vision/lector-imagenes';
import { accionAlReabrir, type AccionAlReabrir } from './reabierta';
import { conArchivoIlegible, conComprobanteSinLeer, conFotos, esTextoDePago, preguntaDeUbicacion, FLAG_ARCHIVO_ILEGIBLE, FLAG_HABLA_DE_PAGO, fotoDeLectura, notaDeFotos, soloTextoDeFotos, traeArchivoIlegible, type FotoLeida, type FotoSinLeer } from './fotos';
import { CLAVE_PROTOCOLO_COMPROBANTE, MARCA_MEDIOS_DE_PAGO, MARCA_PAGO_SIN_COMPROBANTE, PREFIJO_MOTIVO_PROTOCOLO, type ArchivoDelTurno } from '../cerebro/herramientas';
/**
 * las marcas de un turno que dejan la conversación en el paso del pago (para leer la foto que sigue).
 * (conversación 5373): también las del agente con IA. Antes solo contaban las del motor, que con el cerebro casi
 * nunca salen: le pedía el comprobante, ella lo mandaba sin pie, la foto no se leía y el modelo contestaba «No pude abrir la
 * foto; ¿me escribes qué necesitas?» a cada reenvío.
 */
export const FLAGS_DE_PAGO = [
  FLAG_PIDE_COMPROBANTE,
  FLAG_ABONO_ASESORIA,
  FLAG_PAGOS_MEDIOS,
  FLAG_PAGO_TRAS_TRASPASO,
  FLAG_PAGO_SOLO_ARCHIVO,
  FLAG_HABLA_DE_PAGO,
  MARCA_PAGO_SIN_COMPROBANTE,
  MARCA_MEDIOS_DE_PAGO,
  `cerebro:servicio=${CLAVE_PROTOCOLO_COMPROBANTE}`,
];
import { resumenDeConversacion } from './resumen-traspaso';
import { FLAG_EN_SIN_TRADUCCION, FLAG_EN_TRADUCIDA, FLAG_IDIOMA_EN, FLAG_IDIOMA_ES, idiomaDeLaConversacion, idiomaDelTexto, MOTIVO_IDIOMA_INGLES, traducirAlIngles } from './ingles';
import { conLaFranjaDelNegocio, relojNatural } from './naturalidad';
import { baseOperacion, conOperacion, operacionEfectiva, SENALES_TOMA_CONTROL_POR_DEFECTO, type ContextoConOperacion, type OperacionEfectiva, type SenalTomaControl } from '../nucleo/operacion';
import { atributosDelAnuncio, fraseDelAnuncio, FLAG_ANUNCIO, FLAG_ANUNCIO_SALUDO, FLAG_ANUNCIO_SIN_MENCION, interesDelAnuncio, leerAnuncioGuardado, mencionaElAnuncio, type Anuncio } from './anuncio';

/** la nota de voz salió (flag del turno, con su id aparte en el log). */
export const PASO_VOZ_ENVIADA = 'voz_enviada';
/** la nota de voz no salió (el texto sí): solo para la traza. */
export const PASO_VOZ_FALLIDA = 'voz_fallida';
/** la respuesta salió solo como nota de voz (sin el mismo texto). */
export const PASO_SOLO_AUDIO = 'solo_audio';
/** (C-06): la nota privada con el texto de la nota de voz, para la asesora (el cliente solo recibió el audio). */
export const NOTA_TEXTO_DEL_AUDIO = 'Agente de IA: esta respuesta salió solo como nota de voz. Su texto: ';
/** IA28: este turno reenvía en texto la última respuesta que salió en audio (no puede escucharla). */
export const FLAG_REENVIO_TEXTO = 'voz:reenvio_texto';
/** (F2): WhatsApp rechazó la nota de voz de este turno y ya se atendió (texto reenviado, o ya había salido). */
export const PASO_VOZ_RECHAZADA = 'voz_rechazada';
/**
 * el turno va también con nota de voz. Mientras está `decidido` o `enviando` (la TTS
 * puede tardar hasta 8 s), los mensajes posteriores de la conversación esperan, como con el modelo.
 */
export const FLAG_CON_VOZ = 'con_voz';
/** el texto del turno es la transcripción de una nota de voz del cliente (D-A1: abre la voz; voz/voz.ts). */
export { FLAG_NOTA_DE_VOZ };

/**
 * de qué texto sale la nota de voz del turno. Lo que escribió el código o el cerebro con herramientas
 * (`propia`), de la respuesta final; lo que redactó el modelo del camino de siempre, de su `voz` (sin restaurar), ajustada.
 * Sin ninguna de las dos, `null` (solo texto). Pura.
 */
export function baseDeLaVoz(o: { propia: boolean; respuesta: string | null; vozModelo: string | null }, ajustar: (voz: string) => string): string | null {
  if (o.propia) return o.respuesta;
  return o.vozModelo ? ajustar(o.vozModelo) : null;
}
/** A-HIST H7: el turno se decidió sin el historial de Chatwoot (plazo, error o Redis). Solo con el token de lectura. */
export const FLAG_HISTORIAL_SIN_LEER = 'historial_sin_leer';
/** «Que siga la IA» : el turno responde lo que el cliente esperaba al volver la conversación al bot. */
export const FLAG_QUE_SIGA_LA_IA = 'que_siga_la_ia';
/** «Que siga la IA»: la ventana de 24 h de WhatsApp desde su último mensaje está cerrada: no se envía nada. */
export const FLAG_VENTANA_CERRADA = 'ventana_24h_cerrada';
/** «Que siga la IA»: la ventana de servicio de WhatsApp (24 h desde el último mensaje del cliente). */
export const VENTANA_WHATSAPP_MS = 24 * 3_600_000;
/** «Que siga la IA»: la nota privada cuando la ventana está cerrada (el agente no le escribe). */
export const NOTA_VENTANA_CERRADA = 'Agente de IA: la conversación volvió al bot, pero pasaron más de 24 h desde el último mensaje del cliente (ventana de WhatsApp cerrada): no le escribí. Para retomarla, usar una plantilla aprobada.';

/**
 * la nota privada cuando un mensaje directo de Instagram o de Facebook tiene más de 24 h
 * (`VENTANA_RED_MS`): la IA no le escribe. Allí no hay plantillas: solo puede responder una persona del equipo.
 */
export function notaVentanaRed(red: RedSocial): string {
  return `Agente de IA: pasaron más de 24 horas desde el último mensaje de la persona por ${NOMBRE_RED[red]}. Meta no deja que el asistente le escriba; si hace falta, que le responda una persona del equipo.`;
}

/** ¿pasó la ventana de Meta (24 h) desde el mensaje de la persona? Sin hora (un trabajo viejo), no se sabe: no. Pura. */
export function ventanaRedCerrada(creadoEn: string | null | undefined, ahoraMs: number): boolean {
  const creado = creadoEn ? Date.parse(creadoEn) : NaN;
  return Number.isFinite(creado) && ahoraMs - creado > VENTANA_RED_MS;
}

/**
 * La petición de contexto (y de corte) al CRM para un turno.: con la red del mensaje directo si es de Instagram o
 * de Facebook (el lead nace con ese origen); en WhatsApp, la misma de siempre. Pura.
 */
export function peticionContexto(trabajo: TrabajoTurno): PeticionContextoAgente {
  return {
    telefono: trabajo.telefono,
    chatwootContactoId: trabajo.contactoId,
    nombre: trabajo.nombre,
    chatwootConversacionId: trabajo.conversacionId,
    ...(trabajo.canalRed ? { canal: trabajo.canalRed } : {}),
  };
}

/**
 * Formulario de Meta: lo que el cliente escribió en Chatwoot antes de la primera respuesta de la IA y el modelo
 * no vio (`importar` del plan del historial), en claro y en orden, para el cerebro (`anterioresDeElla`). Nada si alguno trae
 * una revocación (la misma puerta que el historial: eso no sale hacia el modelo). Pura.
 */
export function anterioresSinVer(importar: readonly Importado[]): string[] {
  const deElla = importar.filter((m) => m.autor === 'cliente' && m.texto.trim()).map((m) => m.texto.trim());
  for (const t of deElla) {
    if (motivoParaOmitirDelHistorial(t) !== null) return [];
  }
  return deElla.slice(-20);
}

/** Lo que se encola por cada mensaje entrante. Solo lo necesario. */
export interface TrabajoTurno {
  mensajeId: string;
  conversacionId: string;
  texto: string;
  /** Estado de la conversación en Chatwoot cuando llegó el mensaje. */
  estadoChatwoot: string;
  telefono: string | null;
  contactoId: string | null;
  nombre: string | null;
  /**
   * Inbox de Chatwoot del mensaje (`null` si no se conoce).
   */
  inboxId: string | null;
  /**
   * Hora del mensaje en Chatwoot (ISO), para la ventana de la ráfaga (ronda
   * 7). Los trabajos encolados antes no la traen: se mide desde ahora.
   */
  creadoEn?: string | null;
  /** el id del mensaje en WhatsApp (`source_id` en Chatwoot: «wamid…»), para el indicador «escribiendo…». */
  fuenteId?: string | null;
  /**
   * H13: el mensaje no trae texto, solo adjuntos (sus `file_type`, o
   * `no_soportado` si WhatsApp no deja leerlo). Ausente en los mensajes con
   * texto y en los trabajos encolados antes.
   */
  adjunto?: string[] | null;
  /**
   * H3: la persona asignada a la conversación cuando llegó el mensaje (`null`:
   * nadie). Antes de enviar, una asignación solo cuenta si CAMBIÓ desde
   * entonces: Chatwoot no desasigna al devolver una conversación a «pending»
   * ni al reabrirla. Ausente en los trabajos encolados antes (la asignación no
   * se mira).
   */
  asignadoAlLlegar?: string | null;
  /**
   * el mensaje es una nota de voz (un único adjunto de audio):
   * dónde está en Chatwoot, su tipo y su tamaño. Con la voz encendida se
   * transcribe antes de decidir y el turno sigue como uno de texto.
   */
  audio?: { url: string; tipo: string | null; bytes: number | null } | null;
  /** `texto` es la transcripción de la nota de voz (solo en memoria, nunca se encola). */
  transcrito?: boolean;
  /**
   * en una ráfaga, si el ÚLTIMO mensaje es una nota de voz transcrita (`transcrito` dice si lo es alguno). Solo
   * entonces la respuesta puede ir también en voz (FLAG_NOTA_DE_VOZ): a quien terminó escribiendo se le responde por
   * escrito. Sin ráfaga no viene y vale `transcrito`.
   */
  audioAlFinal?: boolean;
  /**
   * AGN INT-AG (parte 2): el mensaje es una foto sola (un único adjunto de imagen, sin texto ni sticker):
   * dónde está en Chatwoot, su tipo y su tamaño, como `audio`. Con AGENTE_VISION encendido se lee antes de decidir
   * (`leerFoto`) y el turno sigue como uno de texto. Los trabajos encolados antes no lo traen: no se lee.
   * también un documento con una imagen o un PDF, y también con el texto que lo acompaña (su pie).
   */
  imagen?: AdjuntoImagen | null;
  /**
   * AGN INT-AG (parte 2): las fotos leídas de este turno (la suya o, si responde una ráfaga, las de todos sus
   * mensajes). Solo en memoria, nunca se encola, como `transcrito`; su texto ya va en `texto`.
   */
  fotos?: FotoLeida[] | null;
  /**
   * (conversaciones 5373 y 4715): por qué la imagen o el documento de este turno no se leyó (`FotoSinLeer`, en
   * turnos/fotos.ts). Decide lo que se le dice al modelo (`avisoDeAdjunto`, `avisoDeArchivoSinLeer`). Solo en memoria.
   */
  fotoSinLeer?: FotoSinLeer | null;
  /**
   * (v-06): la conversación tenía la etiqueta `ia-apagada` cuando llegó el mensaje
   * (`conversation.labels` del evento, evento.ts). Ausente: no la tenía (o un trabajo encolado antes).
   */
  iaApagada?: boolean;
  /**
   * «Que siga la IA» (INV-OTROS top 1): el turno no es de un mensaje nuevo sino de la vuelta al bot
   * (`open` → `pending`) con lo último sin responder del cliente: el id en Chatwoot de ese mensaje. `mensajeId` es
   * entonces su negativo (la llave del turno: una vuelta repetida sobre el mismo mensaje no se responde dos veces).
   */
  retomaDe?: number;
  /**
   * ANUNCIO (conv 816): el anuncio de Meta del mensaje (`content_attributes.referral`, evento.ts), sin
   * `ctwa_clid`. Solo lo trae el primer mensaje: el turno lo guarda en `conversaciones.anuncio` (sql/009) en cuanto llega.
   */
  anuncio?: Anuncio | null;
  /**
   * el mensaje es un directo de Instagram o de Facebook (el `channel` de la conversación en Chatwoot,
   * evento.ts). Solo va con una de esas dos redes: en WhatsApp (y en los trabajos encolados antes) no está y nada cambia.
   * Con él, el lead nace con ese origen, la IA no escribe pasadas 24 h del último mensaje de la persona (`VENTANA_RED_MS`)
   * y, si el CRM no tiene su celular, se lo pide para agendar.
   */
  canalRed?: RedSocial | null;
}

/**
 * (V-08): horas en que vale lo que se dijo para agendar en una conversación (ESTIMACIÓN sin medir):
 * pasado ese tiempo sin terminar, la agenda vuelve a empezar.
 */
export const HORAS_AGENDA_VIGENTE = 72;

/** (fase 2): los días que se piden al calendario de la IA (el horizonte inicial del CRM, 14; la API recorta al suyo). */
export const DIAS_AGENDA_IA = 14;
/**: el mensaje con datos del perfil fue al modelo sin ellos (para medir). */
export const FLAG_PERFIL_SIN_VALORES_AL_MODELO = 'agenda_ia:perfil_sin_valores_al_modelo';
/** con un día dicho sin hora, las franjas de ese día y de los siguientes (alternativas cercanas, diseño N2). */
export const DIAS_AGENDA_IA_DESDE_DIA = 7;

/** (V-08): los flags del turno más, si la respuesta ofrece agendar, FLAG_OFRECIO_AGENDAR (un «sí» después empieza la agenda). */
export function conOfertaDeAgenda(flags: string[], respuesta: string | null): string[] {
  return ofreceAgendar(respuesta) && !flags.includes(FLAG_OFRECIO_AGENDAR) ? [...flags, FLAG_OFRECIO_AGENDAR] : flags;
}

/**
 * (F-02 de REV-AG, conversación 345): horas en que la agenda sigue en curso aunque en medio
 * responda el modelo (su turno no lleva la marca), mientras no se complete, no pase al equipo ni la deje el cliente.
 * Antes solo contaba la última respuesta: tras un turno del modelo, «Lunes 26 octubre» ya no lo tomaba la agenda y
 * recibía el respaldo genérico, en bucle. Es la ventana que propone REV-AG (ESTIMACIÓN sin medir).
 */
export const HORAS_AGENDA_EN_CURSO = 24;

/**
 * (F-06 de -r1/flujo.md), cableado: horas en que vale la memoria de la naturalidad
 * (`agenda:nat=…`: qué se ofreció, si ya se dijo el valor, las frases ya dichas). Es el olvido del historial del modelo
 * (24 h, `historial.ts`): con un solo horizonte, la memoria no dice «ya se dijo» algo que el modelo ya no ve en su
 * historial. Coincide con HORAS_AGENDA_EN_CURSO (se leen los mismos turnos una vez).
 */
export const HORAS_MEMORIA_CONVERSACION = HORAS_AGENDA_EN_CURSO;

/** PIPELINE-AUTO: cuántos turnos anteriores se miran para el paso de la agenda (`pasoAgendaDe`). */
export const TURNOS_PASO_AGENDA = 200;

/**
 * (V-08): la agenda de la conversación desde sus turnos (del más nuevo al más viejo): lo dicho hasta
 * el último turno que la completó, y si la última respuesta pidió datos u ofreció agendar. Pura.
 * además, si sigue en curso en las últimas HORAS_AGENDA_EN_CURSO horas (F-02), el último
 * tratamiento de interés (`interes:`, F-16 y F-13) y cuántas veces seguidas se preguntó por lo mismo (F-01). Los campos
 * nuevos solo aparecen si tienen valor.
 */
/** C3 (auditoría de A1): los `fuera_de_alcance:<id>` de los turnos (lo que ya se le dijo que el negocio no atiende). Pura. */
function dichoFueraDeAlcance(filas: readonly { flags: string[] | null }[]): string[] {
  return [...new Set(filas.flatMap((f) => (f.flags ?? []).filter((x) => x.startsWith(PREFIJO_FUERA_DE_ALCANCE)).map((x) => x.slice(PREFIJO_FUERA_DE_ALCANCE.length))))];
}

/**
 * se le preguntó para quién es la asesoría y respondió con otra pregunta («¿cuánto cuesta?»):
 * la respondió el modelo y, al final, se le repite la pregunta (una vez: con la segunda, ReglaAgenda ya la toma). Pura.
 */
export function conPreguntaParaQuien(agenda: EstadoAgenda | null, decision: Decision, aplicada: Decision): Decision {
  if (agenda?.ultimaPregunta !== CLAVE_PARA_QUIEN || !agenda.reservaIa || decision.flags.includes(FLAG_AGENDA) || aplicada.escalar || !aplicada.respuesta) return aplicada;
  if (aplicada.respuesta.includes(TEXTO_PARA_QUIEN)) return aplicada;
  // Ya está agendando: sin la oferta de agendar del final («¿Quieres que te ayude a agendar…?»), una sola pregunta.
  // R4c: con el separador único (no parte en «a. m.» / «p. m.»).
  const frases = frasesConSuEmoji(aplicada.respuesta);
  while (frases.length > 1 && esPregunta(frases.at(-1) ?? '') && ofreceAgendar(frases.at(-1) ?? null)) frases.pop();
  return {
    ...aplicada,
    respuesta: `${frases.join(' ').trimEnd()}\n\n${TEXTO_PARA_QUIEN}`,
    flags: [...aplicada.flags, FLAG_AGENDA_EN_CURSO, FLAG_PREGUNTA_PARA_QUIEN, `${PREFIJO_PREGUNTA_AGENDA}${CLAVE_PARA_QUIEN}`],
  };
}

/** R4c: ¿termina la frase en «?» (con un emoji o dos detrás)? */
function esPregunta(frase: string): boolean {
  return /\?\s*\S{0,3}$/u.test(frase);
}

/**
 * R4c: las frases de un texto con el separador único (`frases` de verificar-salida.ts: nunca parte en «a. m.»
 * ni en «p. m.»); un tramo sin letras ni números (el emoji que sigue a una pregunta) va con la frase anterior. Pura.
 */
function frasesConSuEmoji(texto: string): string[] {
  const salida: string[] = [];
  for (const f of frasesDeTexto(texto.trimEnd())) {
    if (salida.length && !/[\p{L}\p{N}]/u.test(f)) salida[salida.length - 1] = `${salida[salida.length - 1]} ${f}`;
    else salida.push(f);
  }
  return salida;
}

/**
 * P1: una frase que habla de la cita o de la agenda (normalizada): la cita, una nota o un registro, una asesora, el
 * equipo o el sistema, confirmar, apartar, separar, reservar o agendar, los espacios, los cupos, sus datos o lo que vendrá
 * «en un momento». En el turno de la oferta directa todo eso lo dice el código (la oferta); no «aparte de».
 */
const HABLA_DE_LA_CITA =
  /\b(?:citas?|notas?|anot\w*|apunt\w*|registr\w*|asesor(?:a|as|es)?|equipo|sistema|confirm\w*|apart(?:o|a|as|ad[oa]s?|ar\w*|amos|e(?! de\b)|es)|separ\w*|reserv\w*|agend\w*|espacios?|cupos?|horarios? disponibles?|(?:tus|sus|los|esos|estos) datos|tu informacion|en un momento|todo listo|cual (?:prefieres|te sirve|te queda))\b/;

/**
 * P1 (verificación en vivo , C06, conv. 611, T3): lo que va delante de la oferta directa de la Agenda de la IA.
 * El cliente dio nombre, cédula y edad sin elegir cupo; el modelo marcó «agendar» y escribió «Te dejo la nota para que
 * una asesora confirme tu cita.», y el código lo dejaba delante de los tres cupos (sin cupo, ni reserva, ni nota). El
 * modelo escribe sin saber que el código ofrece los cupos en ese mismo mensaje, así que lo que diga de la cita es una
 * suposición. Aquí:
 *  · si el mensaje trajo sus datos (la agenda los reconoció: `agenda:perfil=…`) y no pregunta nada, solo se le agradece,
 *    como en C03 («¡Gracias!» o «¡Gracias, Yesica!»), diga lo que diga el modelo;
 *  · si no, se queda lo que el modelo responde sin su pregunta final (la oferta trae la suya) y sin las frases que hablan
 *    de la cita (`HABLA_DE_LA_CITA`); con sus datos, detrás del agradecimiento.
 * Vacío: la entrada de la oferta del código. Pura.
 */
export function cuerpoDeLaOfertaDirecta(respuesta: string, texto: string, flagsDeLaOferta: readonly string[]): string {
  const dioDatos = flagsDeLaOferta.some((f) => f.startsWith(`${PREFIJO_AGENDA}perfil=`));
  const nombre = nombreDePilaDicho(normalizar(texto));
  const gracias = `¡Gracias${nombre ? `, ${nombre}` : ''}!`;
  if (dioDatos && !/[¿?]/u.test(texto)) return gracias;
  const frases = frasesConSuEmoji(respuesta);
  while (frases.length && esPregunta(frases.at(-1) ?? '')) frases.pop();
  const quedan = frases.filter((f) => !HABLA_DE_LA_CITA.test(normalizar(f)));
  return [...(dioDatos ? [gracias] : []), ...quedan].join(' ');
}

/**
 * H-A (verificador r4b): tras el resumen («¿La dejo agendada? Responde sí…»), una pregunta («¿cuánto dura la
 * asesoría?», «¿hay parqueadero?») la responde el modelo y, detrás, se repite SOLO la petición de confirmar (no el resumen
 * entero), con su inicio en `agenda_ia:pide_confirmar=<inicio>`: así el «sí» del turno siguiente confirma. Sin la marca
 * FLAG_IA_PIDE_CONFIRMAR, no cuenta como otro resumen para el tope. Pura.
 */
export function conPeticionDeConfirmar(agenda: EstadoAgenda | null, decision: Decision, aplicada: Decision): Decision {
  const reserva = agenda?.reservaIa ?? null;
  if (!reserva || !agenda?.pideConfirmarIa || !mismoInstante(agenda.pideConfirmarIa, reserva.inicio)) return aplicada;
  if (decision.flags.includes(FLAG_AGENDA) || aplicada.escalar || !aplicada.respuesta || /Responde sí/.test(aplicada.respuesta)) return aplicada;
  // Sin otra pregunta al final (la del modelo: «¿Te ayudo a agendar…?», «¿algo más?»): un «sí» después solo puede responder
  // a la petición de confirmar.
  // R4c (en vivo: «…¿Te dejo confirmada la cita del martes 17 a las 12:00 p.» + la petición): el corte casero
  // partía en «p. m.» y quitaba solo «m.?». Ahora el separador único de verificar-salida.ts (protege «a. m.» / «p. m.»), y
  // la pregunta del modelo sale entera (con el emoji que la sigue).
  const frases = frasesConSuEmoji(aplicada.respuesta);
  while (frases.length > 1 && esPregunta(frases.at(-1) ?? '')) frases.pop();
  const sinPregunta = frases.filter((f) => !esPregunta(f));
  return {
    ...aplicada,
    respuesta: `${(sinPregunta.length ? sinPregunta : frases).join(' ').trimEnd()}\n\n${textoSeguimientoResumen(reserva.inicio, relojAgenda.ahora())}`,
    flags: [
      ...new Set([
        ...aplicada.flags.filter((f) => f !== FLAG_OFRECIO_AGENDAR),
        FLAG_AGENDA_EN_CURSO,
        FLAG_IA_AGENDANDO,
        'agenda_ia:repite_confirmar',
        `${PREFIJO_PIDE_CONFIRMAR}${reserva.inicio}`,
        `${PREFIJO_PREGUNTA_AGENDA}${CLAVE_CONFIRMAR_IA}`,
      ]),
    ],
  };
}

/**
 * (conversación 32): ¿es este turno el paso a una asesora porque no se consiguieron los datos
 * (`agenda_ia_sin_datos`: sin respuesta, sin pedirlos o no quiso darlos por el chat) con la reserva todavía apartada?
 * No cuentan los traspasos con la reserva pendiente por otro motivo (varias personas, para quién, sin elegir). Pura.
 */
export function esTraspasoSinDatosConReserva(flags: readonly string[]): boolean {
  if (!flags.includes(FLAG_AGENDA_TRASPASADA) || flags.includes(FLAG_RESERVA_PENDIENTE) || !reservaDeFlags(flags)) return false;
  return flags.some((f) => f === FLAG_AGENDA_PERFIL_SIN_RESPUESTA || f === FLAG_AGENDA_PERFIL_SIN_PEDIR || f === `${PREFIJO_AGENDA}perfil_no` || f === 'tambien_datos');
}

/** lo de los turnos de antes del traspaso que la agenda retomada conserva (para quién es, si ya se explicó…). */
const CONSERVA_AL_RETOMAR: ReadonlySet<string> = new Set([
  FLAG_IA_EXPLICO_DATOS,
  FLAG_PARA_MI,
  FLAG_MENCIONA_PARIENTE,
  FLAG_PREGUNTA_PARA_QUIEN,
  FLAG_OTRA_PERSONA,
  FLAG_CITA_DE_PARIENTE,
  FLAG_MENCIONA_VARIAS,
  FLAG_MENCIONA_OTRO,
]);

/**
 * los turnos con la agenda retomada. El traspaso por datos incompletos (el primero que cortaría la agenda) pasa a
 * contar como el turno que apartó la reserva, en curso: lo dicho hasta él (sus `agenda:` y lo de CONSERVA_AL_RETOMAR de los
 * turnos de antes) sigue, pero las cuentas de peticiones, preguntas repetidas y resúmenes empiezan de nuevo (si no, el
 * primer mensaje tras volver ya llegaba con el tope y pasaba otra vez a la asesora). Sin ese traspaso, los turnos tal cual.
 */
function conAgendaRetomada(filas: readonly { flags: string[] | null }[]): readonly { flags: string[] | null }[] {
  const corta = (flags: readonly string[]) => flags.includes(FLAG_AGENDA_COMPLETA) || flags.includes(FLAG_AGENDA_TRASPASADA);
  const k = filas.findIndex((f) => corta(f.flags ?? []));
  if (k < 0 || !esTraspasoSinDatosConReserva(filas[k]!.flags ?? [])) return filas;
  const traspaso = (filas[k]!.flags ?? []).filter((f) => f !== FLAG_AGENDA_TRASPASADA);
  const claves = new Set(traspaso.filter((f) => f.startsWith(PREFIJO_AGENDA)).map((f) => f.split('=')[0]));
  const conservadas: string[] = [];
  // La última pregunta de la agenda antes del traspaso (la de los datos), contada UNA vez: así lo que responda se lee como
  // respuesta a la petición de los datos (`perfilIaDelMensaje`, `pidio`), como si se la acabara de hacer.
  let pregunta = traspaso.some((f) => f.startsWith(PREFIJO_PREGUNTA_AGENDA));
  for (const fila of filas.slice(k + 1)) {
    const flags = fila.flags ?? [];
    if (corta(flags)) break;
    for (const f of flags) {
      if (!pregunta && f.startsWith(PREFIJO_PREGUNTA_AGENDA)) {
        pregunta = true;
        conservadas.push(f);
      } else if (CONSERVA_AL_RETOMAR.has(f) && !conservadas.includes(f)) conservadas.push(f);
      else if (f.startsWith(PREFIJO_AGENDA) && !claves.has(f.split('=')[0])) {
        claves.add(f.split('=')[0]);
        conservadas.push(f);
      }
    }
  }
  return [...filas.slice(0, k), { flags: [...new Set([...traspaso, FLAG_APARTADA, FLAG_AGENDA_EN_CURSO, ...conservadas])] }];
}

/**
 * , cableado: lo que `casos-turno.ts` sabe del estado REAL de la agenda para la guarda de la
 * cita inventada y el validador (`PeticionRedaccion.citaConfirmada` y `estadoValidador`), mejor que lo que `redactar`
 * deduce del texto del motor:
 *  · la cita está confirmada si este turno la confirma o si la última agenda de la conversación terminó confirmada por la
 *    IA (`citaConfirmadaIa`) y no hay otra agenda en curso;
 *  · el punto de la agenda por las marcas de ESTE turno: pasa a una asesora con la reserva apartada, envía el resumen
 *    para confirmar, ofrece horarios o pide los datos. Lo que no se sabe queda fuera (lo deduce `estadoParaValidar`).
 * Pura.
 */
export function estadoRealDeLaAgenda(
  decision: Pick<Decision, 'motivo' | 'flags'>,
  agenda: Pick<EstadoAgenda, 'enCurso' | 'reservaIa'> | null | undefined,
  citaConfirmadaIa: boolean,
  /** R3-K (H4): el instante de la cita que la IA confirmó en un turno anterior (si se sabe). */
  inicioConfirmadoIa: string | null = null,
): { citaConfirmada?: true; citaInicio?: string; estadoValidador?: Partial<EstadoValidador> } {
  const flags = decision.flags;
  const confirmaAhora = decision.motivo === MOTIVO_AGENDA_IA_CONFIRMADA || flags.includes(FLAG_IA_CONFIRMADA);
  // Otra agenda: en curso desde antes, o este turno empieza una (ofrece horarios, pide datos…).
  const otraAgenda = Boolean(agenda?.enCurso || agenda?.reservaIa) || flags.includes(FLAG_AGENDA) || ofrecidasDeFlags(flags).length > 0;
  const confirmada = confirmaAhora || (citaConfirmadaIa && !otraAgenda);
  const punto: EstadoValidador['agenda'] | null = confirmada
    ? 'confirmada'
    : decision.motivo === MOTIVO_AGENDA_IA_SIN_DATOS || flags.includes(FLAG_RESERVA_PENDIENTE)
      ? 'apartada_para_asesora'
      : flags.some((f) => f.startsWith(PREFIJO_PIDE_CONFIRMAR))
        ? 'esperando_confirmacion'
        : ofrecidasDeFlags(flags).length
          ? 'ofreciendo'
          : flags.includes(FLAG_IA_PIDE_DATOS)
            ? 'pidiendo_datos'
            : null;
  // R3-K (H4 de verificador-r4c.md): el instante de la reserva REAL, para que la guarda de la cita inventada compare el día
  // y la hora que afirme la respuesta: la de las marcas de ESTE turno (aparta, cambia o confirma), la que ya estaba
  // apartada o, con la cita confirmada en un turno anterior, la de ese turno.
  const citaInicio =
    flags.find((f) => f.startsWith(PREFIJO_INICIO))?.slice(PREFIJO_INICIO.length) || agenda?.reservaIa?.inicio || (confirmada && !confirmaAhora ? inicioConfirmadoIa : null) || null;
  return { ...(confirmada ? { citaConfirmada: true as const } : {}), ...(citaInicio ? { citaInicio } : {}), ...(punto ? { estadoValidador: { agenda: punto } } : {}) };
}

/** los valores de la agenda que importan aquí (los recordados en la memoria volátil, C3). */
export type DatosAgendaRecordados = Pick<DatosValidados, 'nombres' | 'apellidos' | 'numeroDocumento' | 'edad'>;

/**
 * la cláusula del resumen que le lee sus datos al cliente (`textoResumenConDatos`, reglas.ts):
 * « a nombre de <Nombre Apellido>, <tipo> <número>, <edad> años,». Sin ella el resumen queda como el de siempre.
 */
// R6 (H10): también la del resumen en inglés del cerebro («… for Emily Carter, PA AB123456, 41 years old, at …»).
const CLAUSULA_DATOS_DEL_RESUMEN = / a nombre de [^,\n]+, (?:CC|TI|CE|PA|PPT|RC) [0-9A-Za-z]+, \d{1,3} años,| for [^,\n]+, (?:CC|TI|CE|PA|PPT|RC) [0-9A-Za-z]+, \d{1,3} years old,/u;

/** el texto sin la cláusula de los datos del resumen (para el historial del modelo y para la base). Pura. */
export function sinLosDatosDelResumen(texto: string): string {
  // En vivo A: «Gracias, Maria Jose. ¿Me compartes también tu apellido…?» lleva el nombre leído: a la base y al historial
  // del modelo, sin él.
  return texto.replace(CLAUSULA_DATOS_DEL_RESUMEN, '').replace(/^Gracias, [^?!\n]{1,80}?\.(?= ¿Me compartes también tu apellido)/u, '¡Gracias!');
}

/**
 * lo que se guarda en `turnos.respuesta_pendiente` (la base `agente`, con WAL y copias) de una
 * respuesta. Con `AGENTE_EXTRACCION=modelo`, el resumen antes de confirmar le lee su nombre, su documento y su edad: esos
 * valores solo viven en la memoria volátil de 24 h (C3), así que a la base va sin la cláusula de los datos (lo que la
 * cliente recibe sale de la memoria del proceso, no de la base). Si después quedara algún valor reconocible (el número
 * del documento, el nombre completo o «<edad> años»), no se guarda nada (`null`): un reintento tras una caída no lo
 * reenvía (queda omitido) antes que dejar un valor en la base. Sin valores recordados, el texto tal cual. Pura.
 */
export function respuestaParaLaBase(texto: string | null, datos: DatosAgendaRecordados | null): string | null {
  if (texto === null || !datos) return texto;
  const limpio = sinLosDatosDelResumen(texto);
  const plano = normalizar(limpio);
  const digitos = limpio.replace(/[^0-9A-Za-z]+/g, '');
  const documento = datos.numeroDocumento?.replace(/[^0-9A-Za-z]+/g, '') ?? '';
  const nombre = [datos.nombres, datos.apellidos?.split(/\s+/)[0]].filter((x): x is string => Boolean(x?.trim()));
  const completo = nombre.length === 2 ? normalizar(nombre.join(' ')) : '';
  const quedaValor =
    (documento.length >= 5 && digitos.includes(documento)) ||
    (completo !== '' && plano.includes(completo)) ||
    (datos.edad !== null && new RegExp(`\\b${datos.edad} anos\\b`).test(plano));
  return quedaValor ? null : limpio;
}

/**
 * (F-04), cableado: los nombres que se tapan en el historial del modelo, con el nombre y los apellidos validados.
 * R4 (H12): los recordados y también los de ESTE turno (`extraccionIa`), con `nombresDeLaAgenda` de agente-llm.ts.
 */
function nombresParaElHistorial(nombres: readonly (string | null | undefined)[], agenda: Pick<EstadoAgenda, 'datosRecordadosIa' | 'extraccionIa'> | null | undefined): (string | null | undefined)[] {
  return [...nombres, ...nombresDeLaAgenda(agenda)].filter((n, i, todos) => !n || todos.indexOf(n) === i);
}

/**
 * (F-10), cableado: ¿la agenda de estos turnos (del más nuevo al más viejo, como los lee el antispam)
 * está pidiendo algo al cliente? En curso y con una pregunta suya pendiente, horarios ofrecidos, una reserva apartada o
 * el resumen por confirmar. Solo los turnos decididos (no los omitidos ni los que esperan). Pura.
 */
export function agendaPideAlgo(filas: readonly { estado: string; flags: string[] | null }[]): boolean {
  const decididas = filas.filter((f) => ['decidido', 'redactando', 'enviando', 'enviado', 'escalado'].includes(f.estado));
  const a = agendaDeTurnos(decididas);
  return Boolean(a?.enCurso && (a.reservaIa || a.pideConfirmarIa || a.ofrecidasIa?.length || a.ultimaPregunta));
}

export function agendaDeTurnos(
  filasLeidas: readonly { flags: string[] | null }[],
  /** (F-02): los turnos de las últimas HORAS_AGENDA_EN_CURSO horas (los mismos, del más nuevo al más viejo); sin ellos, todos. */
  recientesLeidos?: readonly { flags: string[] | null }[],
  /**
   * la conversación volvió a la IA después de que la agenda pasara a una asesora por datos incompletos (y la reserva
   * sigue apartada): la agenda se retoma (`conAgendaRetomada`). Lo decide quien llama (`devuelta_al_bot_en`).
   */
  opciones: {
    retomadaTrasSinDatos?: boolean;
    /**
     * (F-06): los turnos de las últimas HORAS_MEMORIA_CONVERSACION horas (del más nuevo al más viejo): la memoria
     * `agenda:nat=…` sale solo de ellos (un solo horizonte con el historial del modelo). Ausente: de `filas`, como antes.
     */
    memoriaDe?: readonly { flags: string[] | null }[];
  } = {},
): EstadoAgenda | null {
  const filas = opciones.retomadaTrasSinDatos ? conAgendaRetomada(filasLeidas) : filasLeidas;
  const recientes = opciones.retomadaTrasSinDatos && recientesLeidos ? conAgendaRetomada(recientesLeidos) : recientesLeidos;
  if (!filas.length) return null;
  const ultima = filas[0]?.flags ?? [];
  const juntos: string[] = [];
  const corta = (flags: readonly string[]) => flags.includes(FLAG_AGENDA_COMPLETA) || flags.includes(FLAG_AGENDA_TRASPASADA);
  const deMemoria = opciones.memoriaDe ? (opciones.retomadaTrasSinDatos ? conAgendaRetomada(opciones.memoriaDe) : opciones.memoriaDe) : null;
  for (const fila of filas) {
    const flags = fila.flags ?? [];
    if (corta(flags)) break;
    // Del más nuevo al más viejo: el primer valor de cada campo es el último que dijo.
    for (const f of flags) {
      if (deMemoria && f.startsWith(PREFIJO_MEMORIA)) continue;
      if (f.startsWith(PREFIJO_AGENDA) && !juntos.some((j) => j.split('=')[0] === f.split('=')[0])) juntos.push(f);
    }
  }
  if (deMemoria) {
    for (const fila of deMemoria) {
      const flags = fila.flags ?? [];
      if (corta(flags)) break;
      const memoria = flags.find((f) => f.startsWith(PREFIJO_MEMORIA));
      if (memoria) {
        juntos.push(memoria);
        break;
      }
    }
  }
  // F-02: en curso si la última respuesta pidió datos o si una respuesta de la agenda los pidió hace menos de
  // HORAS_AGENDA_EN_CURSO, sin que después se completara, pasara al equipo o el cliente la dejara.
  let enCurso = ultima.includes(FLAG_AGENDA_EN_CURSO);
  if (!enCurso) {
    for (const fila of recientes ?? filas) {
      const flags = fila.flags ?? [];
      if (corta(flags) || flags.includes(FLAG_AGENDA_CERRADA)) break;
      if (flags.includes(FLAG_AGENDA_EN_CURSO)) {
        enCurso = true;
        break;
      }
    }
  }
  // F-01: lo que pidió la última pregunta de la agenda y cuántas veces seguidas se preguntó por eso mismo (si dio algo
  // de lo pedido, lo que falta cambia y la cuenta empieza). Los turnos sin pregunta de la agenda (p. ej. una respuesta
  // del modelo) no cortan la cuenta.
  let ultimaPregunta: string | null = null;
  let repeticiones = 0;
  //: de esas, las ofertas de la IA que no respondían a un día, una franja o
  // una hora nuevos (sin `agenda_ia:afina`): solo esas cuentan para el tope de ofertas sin elegir.
  let ofertasSinAportar = 0;
  for (const fila of filas) {
    const flags = fila.flags ?? [];
    if (corta(flags) || flags.includes(FLAG_AGENDA_CERRADA)) break;
    const pregunta = flags.find((f) => f.startsWith(PREFIJO_PREGUNTA_AGENDA))?.slice(PREFIJO_PREGUNTA_AGENDA.length);
    if (pregunta === undefined) continue;
    if (ultimaPregunta === null) ultimaPregunta = pregunta;
    if (pregunta !== ultimaPregunta) break;
    repeticiones += 1;
    if (!flags.includes(FLAG_AGENDA_IA_AFINA)) ofertasSinAportar += 1;
  }
  // las franjas que ofreció la última oferta de esta agenda, también si después respondió el modelo (una pregunta en
  // medio): de la más nueva hacia atrás, hasta un turno de la agenda sin oferta o uno que apartó (la oferta ya se usó).
  let ofrecidasIa: string[] = [];
  for (const fila of filas) {
    const flags = fila.flags ?? [];
    if (corta(flags) || flags.includes(FLAG_AGENDA_CERRADA)) break;
    const ofrecidas = ofrecidasDeFlags(flags);
    if (ofrecidas.length) {
      ofrecidasIa = ofrecidas;
      break;
    }
    if (flags.includes(FLAG_AGENDA) || flags.includes(FLAG_APARTADA)) break;
  }
  // la reserva apartada y sin confirmar de esta agenda (la del último turno que apartó), salvo que después un turno
  // dijera que ya no está (FLAG_SIN_RESERVA); los inicios ya apartados en la conversación (para la clave de otro intento) y
  // si ya se le explicó para qué son los datos.
  // la reserva sigue aunque después dejara la agenda («déjame pensarlo»): sigue apartada en el CRM y,
  // si vuelve, no se aparta otra igual; para confirmarla hace falta su «sí» (`reservaCerradaIa`).
  let reservaIa: { id: string; inicio: string } | null = null;
  let reservaCerradaIa = false;
  for (const fila of filas) {
    const flags = fila.flags ?? [];
    if (corta(flags) || flags.includes(FLAG_SIN_RESERVA)) break;
    if (flags.includes(FLAG_APARTADA)) {
      reservaIa = reservaDeFlags(flags);
      break;
    }
    if (flags.includes(FLAG_AGENDA_CERRADA)) reservaCerradaIa = true;
  }
  const apartadasIa = filas.filter((f) => (f.flags ?? []).includes(FLAG_APARTADA)).map((f) => (f.flags ?? []).find((x) => x.startsWith(PREFIJO_INICIO))?.slice(PREFIJO_INICIO.length)).filter((x): x is string => Boolean(x));
  // las peticiones de los datos desde que se apartó la reserva (la del cupo cuenta).
  // En vivo A: para el tope, solo las peticiones SIN avance (las que respondían a un mensaje sin un dato nuevo:
  // sin FLAG_IA_AVANCE_DATOS); todas, para el tope duro.
  let peticionesDatosIa = 0;
  let peticionesDatosIaTotal = 0;
  if (reservaIa) {
    for (const fila of filas) {
      const flags = fila.flags ?? [];
      if (corta(flags)) break;
      if (flags.includes(FLAG_IA_PIDE_DATOS)) {
        peticionesDatosIaTotal += 1;
        if (!flags.includes(FLAG_IA_AVANCE_DATOS)) peticionesDatosIa += 1;
      }
      if (flags.includes(FLAG_APARTADA)) break;
    }
  }
  // la última respuesta del agente fue el resumen de confirmación de esta reserva (solo
  // entonces un «sí» confirma) y cuántos resúmenes se le enviaron desde que se apartó.
  const pideConfirmarIa = reservaIa ? (ultima.find((f) => f.startsWith(PREFIJO_PIDE_CONFIRMAR))?.slice(PREFIJO_PIDE_CONFIRMAR.length) ?? null) : null;
  let resumenesIa = 0;
  if (reservaIa) {
    for (const fila of filas) {
      const flags = fila.flags ?? [];
      if (corta(flags)) break;
      // el turno que deja el seguimiento de la espera no cuenta como un resumen más.
      if (flags.includes(FLAG_IA_PIDE_CONFIRMAR) && !flags.includes('agenda_ia:seguimiento')) resumenesIa += 1;
      if (flags.includes(FLAG_APARTADA)) break;
    }
  }
  // en esta agenda nombró a un pariente, dijo «para mí» o ya se le preguntó para quién es.
  const enEstaAgenda = (flag: string) => {
    for (const fila of filas) {
      const flags = fila.flags ?? [];
      if (corta(flags)) break;
      if (flags.includes(flag)) return true;
    }
    return false;
  };
  const mencionaParienteIa = enEstaAgenda(FLAG_MENCIONA_PARIENTE);
  const paraMiIa = enEstaAgenda(FLAG_PARA_MI);
  const preguntoParaQuienIa = enEstaAgenda(FLAG_PREGUNTA_PARA_QUIEN);
  const variasIa = enEstaAgenda(FLAG_MENCIONA_VARIAS);
  const mencionaOtroIa = enEstaAgenda(FLAG_MENCIONA_OTRO);
  // E2E final (S4): el último turno de la agenda (con pregunta) fue un «¿Cuál de estos prefieres?» repetido.
  const ultimoDeAgenda = filas.find((f) => (f.flags ?? []).some((x) => x.startsWith(PREFIJO_PREGUNTA_AGENDA)));
  const reofrecidasIa = Boolean(ultimoDeAgenda && !corta(ultimoDeAgenda.flags ?? []) && (ultimoDeAgenda.flags ?? []).includes('agenda_ia:reofrecidas'));
  const citaDeParienteIa = enEstaAgenda(FLAG_CITA_DE_PARIENTE);
  // en esta agenda dijo que la cita es para otra persona.
  let otraPersonaIa = false;
  for (const fila of filas) {
    const flags = fila.flags ?? [];
    if (corta(flags)) break;
    if (flags.includes(FLAG_OTRA_PERSONA)) {
      otraPersonaIa = true;
      break;
    }
  }
  let explicoDatosIa = false;
  for (const fila of filas) {
    const flags = fila.flags ?? [];
    if (corta(flags)) break;
    if (flags.includes(FLAG_IA_EXPLICO_DATOS)) {
      explicoDatosIa = true;
      break;
    }
  }
  // F-16 y F-13: el servicio de interés más reciente (el primero que nombró ese turno: la principal).
  const interes = filas.map((f) => (f.flags ?? []).find((x) => x.startsWith(PREFIJO_INTERES))).find(Boolean)?.slice(PREFIJO_INTERES.length) || null;
  // C8 (EVAL-REV A-09, conv 868): el primer interés desde la última agenda completada o pasada al equipo, y si
  // después de nombrarlo por última vez algún turno se desvió (la guía del turno lo recuerda).
  const desdeLaUltimaAgenda: string[][] = [];
  for (const fila of filas) {
    if (corta(fila.flags ?? [])) break;
    desdeLaUltimaAgenda.push(fila.flags ?? []);
  }
  const primero = primerInteresDe(desdeLaUltimaAgenda);
  // lo que aportó en las ofertas de esta agenda y cuántas ofertas lleva (tope total).
  const aportesIa = [...new Set(desdeLaUltimaAgenda.flatMap((f) => f.filter((x) => x.startsWith(PREFIJO_APORTE)).map((x) => x.slice(PREFIJO_APORTE.length))))];
  const ofertasIa = desdeLaUltimaAgenda.filter((f) => ofrecidasDeFlags(f).length > 0).length;
  return {
    ...agendaDeFlags(juntos),
    enCurso,
    ofrecida: ultima.includes(FLAG_OFRECIO_AGENDAR),
    // (C-03): la última respuesta dijo que un servicio no está en el catálogo (si insiste, a una persona).
    ...(ultima.some((f) => f.startsWith(PREFIJO_FUERA_DE_CATALOGO)) ? { fueraDeCatalogo: true } : {}),
    // C3 (auditoría de A1): lo que el negocio no atiende ya dicho en la conversación (la segunda vez, «Como te comenté»).
    ...(dichoFueraDeAlcance(filas).length ? { fueraDeAlcanceDicho: dichoFueraDeAlcance(filas) } : {}),
    // (fase 2): las franjas del calendario de la IA que ofreció la última oferta (el cliente puede elegir una).
    ...(ofrecidasIa.length ? { ofrecidasIa } : {}),
    // la reserva apartada sin confirmar, los inicios ya apartados y si ya se le explicó para qué son los datos.
    ...(reservaIa ? { reservaIa } : {}),
    ...(reservaIa && reservaCerradaIa ? { reservaCerradaIa } : {}),
    ...(aportesIa.length ? { aportesIa } : {}),
    ...(ofertasIa ? { ofertasIa } : {}),
    ...(apartadasIa.length ? { apartadasIa } : {}),
    ...(explicoDatosIa ? { explicoDatosIa } : {}),
    ...(peticionesDatosIa ? { peticionesDatosIa } : {}),
    ...(peticionesDatosIaTotal ? { peticionesDatosIaTotal } : {}),
    // En vivo C: el último turno desambiguó entre ofrecidas iguales o guardó los datos sin elección.
    ...(ultima.includes(FLAG_IA_DESAMBIGUA) ? { desambiguaIa: true } : {}),
    ...(ultima.includes(FLAG_IA_DATOS_SIN_ELEGIR) ? { datosSinElegirIa: true } : {}),
    ...(pideConfirmarIa ? { pideConfirmarIa } : {}),
    ...(resumenesIa ? { resumenesIa } : {}),
    ...(otraPersonaIa ? { otraPersonaIa } : {}),
    ...(mencionaParienteIa ? { mencionaParienteIa } : {}),
    ...(paraMiIa ? { paraMiIa } : {}),
    ...(preguntoParaQuienIa ? { preguntoParaQuienIa } : {}),
    ...(variasIa ? { variasIa } : {}),
    ...(mencionaOtroIa ? { mencionaOtroIa } : {}),
    ...(reofrecidasIa ? { reofrecidasIa } : {}),
    ...((ultima ?? []).includes('agenda_ia:misma_oferta') ? { mismaOfertaIa: true } : {}),
    ...(citaDeParienteIa ? { citaDeParienteIa } : {}),
    ...(interes ? { interes } : {}),
    ...(primero ? primero : {}),
    ...(ultimaPregunta !== null ? { ultimaPregunta, repeticiones, ofertasSinAportar } : {}),
  };
}

/**
 * Pasos del paso a personas ya hechos en Chatwoot, guardados en los flags del
 * turno en cuanto se hacen: un reintento no los
 * repite (una sola nota) y sabe si la respuesta al cliente ya salió.
 */
export const PASO_RESPUESTA_ENVIADA = 'respuesta_enviada';
/** R9 (V05): al cliente se le avisó que una persona le escribe porque su turno agotó los reintentos. */
export const FLAG_AVISO_AGOTADO = 'aviso_agotado_enviado';
/**
 * R9 (V05): lo que lee el cliente cuando su turno no se pudo procesar (el CRM o el modelo caídos): humano, sin datos
 * técnicos, con cuándo le escribe una persona (fuera del horario, el día y la hora reales; en horario, «en breve»). Pura.
 */
export function textoTurnoAgotado(cuando: string | null): string {
  // sin anunciar que una persona la atiende ni cuándo.
  void cuando;
  return 'Disculpa, en este momento no pude atender tu mensaje por aquí 🌸 Quedó anotado y lo estamos revisando.';
}
export const PASO_NOTA_ESCRITA = 'nota_escrita';
/** con riesgo vital, la etiqueta es un paso obligatorio (si falla, el turno se reintenta). */
export const PASO_ETIQUETA_PUESTA = 'etiqueta_puesta';
/**
 * el envío del texto de riesgo vital falló sin duda (Chatwoot
 * respondió 4xx/5xx: no se creó el mensaje). El reintento lo reenvía (se
 * acepta un duplicado). Un plazo vencido o un corte de red no dejan esta
 * marca: no se sabe si llegó y el turno queda `incierto`.
 */
export const PASO_ENVIO_FALLIDO = 'envio_fallido';
/**
 * H3: la respuesta no se envió porque una persona tomó la conversación
 * mientras el turno se decidía o redactaba. El flag lleva el motivo
 * (`omitido_estado_open`, `omitido_asignada_a_persona`,
 * `omitido_persona_respondio`): un reintento sabe que no hay nada dudoso y que
 * la conversación ya la atiende alguien (no se reasigna ni se reabre).
 */
export const PREFIJO_OMITIDO = 'omitido_';
/** H5: WhatsApp rechazó la respuesta del turno; flags de los pasos ya hechos (idempotencia). */
export const PASO_RECHAZO = 'envio_rechazado';
export const PASO_RECHAZO_NOTA = 'rechazo_nota';
export const PASO_RECHAZO_AVISADO = 'rechazo_avisado';

/**
 * el turno deja una marca para el equipo (etiqueta y nota
 * privada) sin pasar la conversación. Va en los flags guardados del turno,
 * con su motivo en `motivo`, para que un reintento la termine.
 */
export const FLAG_MARCA = 'marca_equipo';

/** Flags que se guardan del turno: los de la decisión y, si deja marca, FLAG_MARCA. */
export function flagsGuardados(decision: Pick<Decision, 'flags' | 'marca'>): string[] {
  return decision.marca && !decision.flags.includes(FLAG_MARCA) ? [...decision.flags, FLAG_MARCA] : decision.flags;
}

/** Nota breve cuando no se envía la respuesta porque una persona ya atiende (H3). */
export const NOTA_OMITIDA = 'Agente de IA: no envié mi respuesta automática porque una persona del equipo ya atiende esta conversación.';

/** ¿Falló el envío sin duda? Chatwoot respondió con un error HTTP: el mensaje no se creó. */
export function envioFallidoSinDuda(error: unknown): boolean {
  return error instanceof ErrorDependencia && error.estado !== null && error.estado >= 400;
}

/**
 * Un episodio de riesgo vital en una conversación que ya no es del bot (la
 * atiende una persona o ya estaba escalada): mientras dura, los mensajes
 * siguientes no dejan otra nota URGENTE (: «una vez por
 * episodio, no una por mensaje»). solo
 * cuenta un aviso CONFIRMADO (la nota ya escrita, flag `nota_escrita`); uno en
 * curso o que falló no calla el siguiente (se acepta una nota duplicada).
 * Media hora desde ese aviso. Si la conversación vuelve al bot, el siguiente
 * riesgo vital avisa siempre (pasa a personas de nuevo).
 */
export const EPISODIO_RIESGO_VITAL = `interval '30 minutes'`;

export interface ResultadoTurno {
  estado: 'enviado' | 'escalado' | 'omitido' | 'incierto' | 'repetido';
  motivo: string | null;
}

/** (continuidad tras el traspaso): lo que `infoTrasTraspaso` le pide al modelo (fuera de la transacción). */
interface InfoAlModelo {
  alModelo: true;
  contexto: ContextoAgente;
  /** Cuándo escribe una persona, fuera del horario (`null`: en horario). */
  cuando: string | null;
  /** R12 (P1 y P2): en qué quedó la cita en el traspaso, si fue de la agenda (`null`: otro traspaso). */
  cita: CitaTrasTraspaso | null;
  operacion: OperacionEfectiva;
}
/** : el turno que queda `redactando` mientras el modelo responde lo informativo tras el traspaso. */
interface InfoModeloPorRedactar extends InfoAlModelo {
  turnoId: string;
  flags: string[];
}

interface FilaTurno {
  id: string;
  estado: string;
  escalar: boolean;
  motivo: string | null;
  respuesta_pendiente: string | null;
  /**
   * Resumen del modelo para la nota privada al pasar a personas. Como la
   * respuesta, se guarda solo hasta ejecutar el turno: si el envío se
   * reintenta, la asesora no pierde el resumen.
   */
  nota_pendiente: string | null;
  /** Peticiones al modelo en este turno (las que salieron, aunque fallaran o vencieran). */
  llamadas_modelo: number;
  /**
   * Flags del turno. Uno que empieza por `llm` dice que el turno pasó por
   * `redactando` (redactó el modelo, falló, venció el plazo, se omitió o se
   * interrumpió): antes de enviar se vuelve a mirar el corte.
   */
  flags?: string[];
  /** Un reintento lo retomó ya decidido: antes de enviar también se vuelve a mirar el corte. */
  retomado?: boolean;
  /** Datos del CRM para la barra lateral (`null`: se quita). Solo en memoria: si el turno se retoma, no se repiten. */
  atributos?: Record<string, string | null>;
  /**
   * Lo que entra en el historial del modelo (seudonimizado). Solo en
   * memoria, y se escribe solo después de enviar: una respuesta que no llegó
   * (corte, `incierto`, `fallido`, reintento) nunca entra en el historial.
   */
  historial?: EntradaHistorial[] | null;
  /**
   * el texto para la nota de voz (sin nombre ni datos
   * personales), o nada si este turno va solo con texto. Solo en memoria: un
   * turno retomado por un reintento va solo con texto.
   */
  voz?: string | null;
  /**
   * IA28: dijo que no puede escuchar los audios y la última respuesta salió solo en audio: su texto, que
   * sale antes de la respuesta de este turno. Solo en memoria (un reintento no lo repite).
   */
  reenviarAudio?: string | null;
  /**
   * (cerebro): material que sale detrás de la respuesta (PDF de
   * términos, enlace de la política de retracto). Solo en memoria, como la voz:
   * un turno retomado por un reintento va solo con texto.
   */
  material?: EnvioMaterial[];
  /**
   * AGN INT-AG (parte 2): la nota de la foto para el paso a personas («El cliente envió una foto (<tipo>):
   * <descripción>; revisarla»). Solo en memoria: la descripción nunca va a la tabla `turnos`. Un turno retomado por un
   * reintento pasa sin ella (la nota del motivo dice igual que hay una foto que revisar).
   */
  notaFoto?: string | null;
  /**
   * S3a: los ids de Chatwoot de los mensajes que llegaron mientras el cerebro generaba y que esta respuesta ya respondió
   * (quedan `omitido` con `rafaga_agrupada`). Solo en memoria: C7 no cede el turno por ellos.
   */
  absorbidos?: string[];
  /**
   * R6 (H12): sus textos, en el mismo orden (solo en memoria). Si el turno cede ante un mensaje aún más nuevo, vuelven a la
   * ráfaga con el suyo: el turno que lo responde todo los ve.
   */
  absorbidosTexto?: string[];
}

/**
 * Un turno que pasaba a personas y se cortó a mitad:
 * se reanuda con su motivo, su etiqueta y su nota. `incierto`: la respuesta a
 * el cliente pudo no llegar (no se reenvía nunca).
 */
type TurnoPorReanudar = FilaTurno & { incierto: boolean; reenviar?: boolean };

/** Lo que la transacción de decidir deja para redactar con el modelo, fuera del candado. */
interface PorRedactar {
  turnoId: string;
  decision: Decision;
  contexto: ContextoAgente;
  actual: EstadoConversacion;
  atributos: Record<string, string | null>;
  /** Los entrantes recientes de la ráfaga, solo en memoria: la puerta del modelo los mira también. */
  previos: string[];
  /** H2: lo que pasó en Chatwoot y el historial del modelo no tenía (en claro: se seudonimiza al importarlo). */
  importar: Importado[];
  /** A-HIST H4: lo que escribió sin respuesta y no es de este turno (en claro: se seudonimiza al redactar). */
  pendientes?: Importado[];
  /** (cerebro): para el saludo (bienvenido/bienvenida, de nuevo tras días). */
  saludo: PerfilSaludo;
  /** (cerebro): horas desde la última actividad de la conversación (`null`: primera vez). */
  inactivaHoras: number | null;
  /**
   * H2: una persona del equipo ya le escribió.: el primer mensaje redactado por el modelo
   * lleva entonces la identificación sin el saludo de bienvenida, como el del motor.
   */
  asesoraEscribio: boolean;
  /** (V-08): la misma persona tuvo otra conversación identificada hace poco: encabezado corto y sin aviso. */
  contactoConocido: boolean;
  /**
   * Sandbox: este mensaje lleva la identificación: el primero de la conversación (sin otro turno
   * que ya la llevara) o, con el agente con IA, al volver tras HORAS_PARA_VOLVER_A_SALUDAR. Sin el campo, `!actual.identificada`.
   */
  identificarse?: boolean;
  /**
   * (F-02, F-03 y F-04): lo que se sabe para agendar, solo con el cerebro (la agenda por código). Sin el
   * cerebro, `undefined`: el modelo se comporta como.
   */
  agenda?: EstadoAgenda | null;
  /** (C-07): la preferencia de audio de la conversación (`no`: sin voz; `si`: la siguiente con contenido, en voz). */
  preferenciaAudio?: 'no' | 'si' | null;
  /** el idioma de la conversación (`en` solo con AGENTE_INGLES encendido). */
  idioma?: 'es' | 'en';
  /** IA28: el texto de la última respuesta que salió en audio, para reenviarlo (no puede escuchar). */
  reenviarAudio?: string | null;
  /** ANUNCIO: el anuncio de origen de la conversación ; el modelo lo ve filtrado. */
  anuncio?: Anuncio | null;
  /** (F-03), cableado: la última agenda de la conversación terminó con la cita confirmada por la IA. */
  citaConfirmadaIa?: boolean;
  /** R3-K (H4): el instante ISO de esa cita confirmada (de las marcas del turno que la confirmó). */
  citaInicioIa?: string;
  /**
   * S3a (AGENTE_CEREBRO=herramientas): el turno lo redacta el cerebro con herramientas sobre la decisión neutra
   * (`decisionParaElCerebro`). `respaldo`: la decisión del motor tal cual, por si el cerebro devuelve `null` (responde el
   * camino actual); `marcas`: lo que las guardas del motor dejaron para el modelo (pide una persona, salud, queja…).
   */
  /** `vueltaDePersona`, el primer turno del cerebro después de que una persona del equipo devolvió la conversación. */
  cerebro?: { respaldo: Decision; marcas: MarcasGuarda; trasTraspaso?: TrasTraspaso; abusoIntentos?: number; vueltaDePersona?: boolean };
  /** Fase T (operación): la configuración efectiva de este turno (el panel del CRM sobre el entorno; `nucleo/operacion.ts`). */
  operacion?: OperacionEfectiva;
}

/** el agente con IA atiende tras un traspaso (`cerebroTrasTraspaso`): su contexto, su operación y el traspaso. */
interface CerebroTrasTraspaso {
  contexto: ContextoAgente;
  operacion: OperacionEfectiva;
  tras: TrasTraspaso;
}
/**
 * lo importado de Chatwoot desde la última respuesta del propio agente (lo que hablaron la asesora y el cliente);
 * lo del agente ya está en su historial. Pura.
 */
export function despuesDelAgente(importados: readonly Importado[]): Importado[] {
  const i = importados.map((m) => m.autor).lastIndexOf('agente');
  return importados.slice(i + 1);
}
/** ¿es una nota de contexto (la de campaña del CRM o una interna del equipo), no un mensaje del chat? Pura. */
export function esNotaDeContexto(m: Pick<Importado, 'autor'>): boolean {
  return m.autor === 'campana' || m.autor === 'equipo';
}
/** el lote con las notas de contexto que le falten (sin repetir ids), en orden de Chatwoot. Pura. */
export function conLasNotas(lote: readonly Importado[], notas: readonly Importado[]): Importado[] {
  const ids = new Set(lote.map((m) => m.id));
  return [...lote, ...notas.filter((m) => !ids.has(m.id))].sort((a, b) => a.creadoEnMs - b.creadoEnMs || a.id - b.id);
}
/**
 * ¿atiende el agente con IA tras un traspaso? Sí, salvo que el panel del CRM (`operacion.trasTraspaso.responde`) o
 * `AGENTE_INFO_TRAS_TRASPASO` lo apaguen explícitamente. Pura.
 */
export function respondeTrasTraspaso(operacion: Pick<OperacionEfectiva, 'trasTraspaso' | 'origenTrasTraspaso'>, entorno: Readonly<Record<string, string | undefined>>): boolean {
  const explicito = operacion.origenTrasTraspaso === 'crm' || (entorno['AGENTE_INFO_TRAS_TRASPASO'] ?? '').trim() !== '';
  return explicito ? operacion.trasTraspaso.responde : true;
}

/**
 * (E5,; auditoría: «no me llegan los audios», 11 notas de voz sin transcribir): el aviso de una nota
 * de voz decía «no lo puedes abrir» y el modelo lo generalizaba a todos los audios. Las notas de voz sí llegan y se transcriben;
 * lo que falló es ESA.
 */
export const AVISO_AUDIO_SIN_ESCUCHAR =
  '[El cliente envió una nota de voz que esta vez no se pudo escuchar (falló la transcripción de ESE audio; las notas de voz sí te llegan): dile que ese audio no lo pudiste escuchar y pídele con amabilidad que lo reenvíe o te lo escriba. Nunca digas que no te llegan o que no puedes escuchar audios]';
/** (E5; auditoría, un mensaje «no disponible» de WhatsApp recibió «gracias por el archivo»): un mensaje que WhatsApp no deja ver no es un archivo. */
export const AVISO_MENSAJE_NO_DISPONIBLE =
  '[Llegó un mensaje del cliente que WhatsApp no deja ver por aquí (no es un archivo ni una foto): dile que ese mensaje no te llegó completo y pídele que te lo escriba de nuevo; no le agradezcas ningún archivo]';

/**
 * (conversaciones 5373 y 4715): una foto o un documento que el agente no abre. Antes el aviso decía «una foto que
 * no se pudo ver; no lo puedes abrir: pídele que te lo escriba» y el modelo contestaba «No pude abrir la foto que enviaste;
 * ¿me escribes por aquí qué necesitas?» a cada foto (también a los comprobantes, que ella reenviaba una y otra vez). No hubo
 * ningún fallo: por la regla solo se leen las imágenes de un pago. Ahora no se le dice que falló ni se le pide
 * reenviarla.
 */
export const AVISO_ARCHIVO_SIN_ABRIR =
  '[El cliente envió una foto o un documento. Por cuidado de sus datos no abres fotos ni documentos, salvo los comprobantes de pago, así que no sabes qué muestra: no digas que no pudiste abrirlo, que no lo ves o que falló, y no le pidas que lo reenvíe ni que te lo escriba. Si por la conversación puede ser el comprobante de un pago, aplica el servicio del comprobante de pago; si no, agradéceselo en pocas palabras y, si no sabes para qué lo envió, pregúntale en una frase qué quiere consultar]';
/**
 * en el paso del pago, la imagen o el documento no se pudo leer por algo nuestro (descarga, plazo, el modelo) o
 * porque ya se le pidió reenviarlo una vez y tampoco se pudo: va el protocolo del comprobante (una persona lo revisa), sin
 * pedirle otra vez que lo reenvíe (sin bucles).
 */
export const AVISO_COMPROBANTE_SIN_LEER =
  '[El cliente envió una imagen o un documento que no pudiste ver; por la conversación es el comprobante de un pago: aplica el servicio del comprobante de pago para que una persona del equipo lo revise. No le pidas que lo reenvíe ni que te lo escriba y no le digas que falló]';

/**
 * Una foto que no se abre y lo que escribió pregunta por el sitio («¿es aquí?», «ya llegué»): casi siempre la fachada o la
 * entrada. Es una pregunta de ubicación, no una foto especializada.
 */
export const AVISO_FOTO_DE_UBICACION =
  '[El cliente envió una foto y pregunta por el sitio (si es aquí, si llegó o cómo llegar): es una pregunta de ubicación, no una consulta especializada. Por cuidado de sus datos no abres fotos, así que no sabes qué muestra: no digas que no la ves ni le pidas que la reenvíe. Respóndele con la dirección del negocio y cómo llegar, con lo que tienes en HECHOS]';

/** el aviso al modelo por una imagen o un documento sin leer, según por qué (`fotoSinLeer`). Pura. */
export function avisoDeArchivoSinLeer(sinLeer: FotoSinLeer | null | undefined): string {
  return sinLeer === 'pago' ? AVISO_COMPROBANTE_SIN_LEER : AVISO_ARCHIVO_SIN_ABRIR;
}

/**
 * El aviso al modelo por la foto o el documento del turno que no se leyó, o `null` si no hace falta (no hay archivo, ya se
 * leyó o trae la marca de ilegible). `mensajes`: lo que escribió en este tramo. Con un comprobante del paso del pago, el
 * protocolo del comprobante; con una foto y una pregunta por el sitio, el de ubicación (aunque la lectura de fotos esté
 * apagada); si no, el de siempre. Pura.
 */
export function avisoDelArchivoDelTurno(
  trabajo: Pick<TrabajoTurno, 'adjunto' | 'imagen' | 'fotos' | 'fotoSinLeer' | 'texto'>,
  mensajes: readonly string[],
): string | null {
  if (trabajo.fotos?.length || traeArchivoIlegible(trabajo.texto)) return null;
  if (!mensajes.length && trabajo.adjunto?.length) return avisoDeAdjunto(trabajo.adjunto, trabajo.fotoSinLeer);
  if (trabajo.imagen && trabajo.fotoSinLeer !== 'pago' && preguntaDeUbicacion(normalizar(mensajes.join('\n')))) return AVISO_FOTO_DE_UBICACION;
  if (trabajo.imagen && trabajo.fotoSinLeer) return avisoDeArchivoSinLeer(trabajo.fotoSinLeer);
  return null;
}

/** lo que ve el modelo cuando el cliente mandó un archivo que no se pudo abrir. Pura. */
export function avisoDeAdjunto(tipos: readonly string[], sinLeer?: FotoSinLeer | null): string {
  const unicos = [...new Set(tipos)];
  // (E5): la nota de voz sola y el mensaje no disponible tienen su aviso propio.
  if (unicos.length === 1 && unicos[0] === 'audio') return AVISO_AUDIO_SIN_ESCUCHAR;
  if (unicos.length === 1 && unicos[0] === 'no_soportado') return AVISO_MENSAJE_NO_DISPONIBLE;
  // una foto o un documento (solos o juntos) no se «pudo ver»: no se abre (o, en el pago, va el protocolo).
  if (unicos.every((t) => t === 'image' || t === 'file')) return avisoDeArchivoSinLeer(sinLeer);
  const nombres: Record<string, string> = { audio: 'una nota de voz que no se pudo transcribir', image: 'una foto', video: 'un video', file: 'un documento', location: 'una ubicación', contact: 'un contacto' };
  const lista = [...new Set(tipos.map((t) => nombres[t] ?? 'un archivo'))].join(' y ');
  return `[El cliente envió ${lista}; no lo puedes abrir: pídele con amabilidad que te lo escriba]`;
}

/**
 * el archivo que trae el turno, según la visión: un comprobante leído, otro archivo leído, uno que no
 * se pudo abrir (su marca en el texto), uno sin leer (la visión apagada o sin respuesta: `adjunto` imagen o documento) o
 * ninguno. Pura.
 */
export function archivoDelTurno(trabajo: Pick<TrabajoTurno, 'fotos' | 'texto' | 'adjunto' | 'imagen'>): ArchivoDelTurno | null {
  if (trabajo.fotos?.some((f) => f.tipo === 'comprobante_pago')) return 'comprobante';
  if (trabajo.adjunto?.some((t) => t === 'image' || t === 'file')) return 'sin_leer';
  if (traeArchivoIlegible(trabajo.texto)) return 'ilegible';
  if (trabajo.fotos?.length) return 'otro';
  // Con su pie («ya pagué, aquí está») y la visión apagada o sin respuesta: el archivo está, pero nadie lo miró.
  if (trabajo.imagen) return 'sin_leer';
  return null;
}

/** La marca de un turno que atendió el agente con IA tras un traspaso (como `info_tras_traspaso`, con el cerebro). */
export const FLAG_CEREBRO_TRAS_TRASPASO = 'cerebro:tras_traspaso';

/** S3d: plazo de la consulta del precio decible al catálogo del CRM (el turno espera). */
const PLAZO_PRECIO_DECIBLE_MS = 1_500;

/**
 * Cuánto se espera a que termine el turno anterior de la misma conversación
 * que pasó por el modelo, y cuánto vale ese turno como «en curso». Pasado ese
 * tiempo (un proceso que murió a mitad) ya no bloquea a los siguientes.
 */
export const ESPERA_TURNO_ANTERIOR_MS = 1_500;
const VIGENCIA_TURNO_EN_CURSO = `interval '2 minutes'`;
/**
 * cuánto frena al siguiente un turno que respondió el motor (sin el modelo ni la voz) mientras se envía: lo que puede
 * tardar de verdad (el POST a Chatwoot, hasta PLAZO_ENVIO_MS = 25 s, más el paso a personas) con margen. Pasado eso está
 * atascado (un proceso que murió a mitad del envío) y deja de bloquear; antes no frenaba nunca.
 */
const VIGENCIA_TURNO_DEL_MOTOR = `interval '45 seconds'`;

/** ¿Pasó el turno por `redactando`? Lo dicen sus flags (`llm`, `llm_error`, `llm_omitido_…`, `llm_interrumpido`…). */
const pasoPorElModelo = (turno: FilaTurno) => turno.llamadas_modelo > 0 || (turno.flags ?? []).some(flag => flag.startsWith('llm'));
/**
 * (DEF-M2-07): anota en la traza del turno en curso la versión, el estado y el origen de la configuración del módulo IA
 * con la que se atiende. Devuelve la misma configuración (para usarla en línea).
 */
function anotarConfiguracionIa<T extends { version: number; estado: 'publicada' | 'borrador'; origen?: 'crm' | 'cache' | 'por_defecto' }>(ia: T): T {
  const notas = cronometroDelTurno()?.notas;
  if (notas) notas['configuracionIa'] = { version: ia.version, estado: ia.estado, origen: ia.origen ?? 'por_defecto' };
  return ia;
}

/**
 * (kill switch): ¿lo tomó el cerebro con herramientas (`cerebro:…`)? También cuando no respondió y sale el texto fijo
 * del motor (`cerebro:sin_respuesta`, sin ninguna llamada contada): el turno estuvo en `redactando` el tiempo del cerebro y
 * el corte pudo llegar mientras tanto.
 */
const pasoPorElCerebro = (turno: FilaTurno) => (turno.flags ?? []).some((flag) => flag.startsWith('cerebro:'));

const FINALES = new Set(['enviado', 'escalado', 'omitido', 'incierto', 'fallido']);

/*
 * ─── AGN responder UNA vez a cada ráfaga ─────────────────────────────────────────────────────
 *
 * El equipo: «que responda una sola vez como las asesoras, deberías colocarle un buffer o
 * algo». Medido en una reproducción con conversaciones reales: 18 de 55 turnos recibieron varias respuestas seguidas
 * (hasta 4); en 5.000 conversaciones, entre mensajes seguidos del cliente pasan 16 s de mediana y 30 s en el p75.
 *
 * Con `AGENTE_RAFAGA_ESPERA_S` > 0 (0 por defecto: todo como hoy) y el Redis volátil activo:
 *  · cada mensaje que podría recibir respuesta (conversación del bot, en `pending`, sin `ia-apagada`) se apunta en
 *    `conversaciones.rafaga_en_espera` (ids y horas, sin texto; la fila que el turno ya bloquea con FOR UPDATE, así
 *    que varias réplicas y los reintentos se ordenan ahí) y su texto en el Redis volátil (`guardarEspera`);
 *  · el trabajo de cada mensaje sigue siendo uno por mensaje en la cola de hoy, pero solo el del MÁS NUEVO responde:
 *    espera (`EsperarRafaga`, sin gastar intentos) hasta `min(último + espera, primero + tope)`; los de los anteriores
 *    terminan sin hacer nada cuando ven uno más nuevo. Cada mensaje nuevo, por tanto, reprograma el único turno
 *    pendiente de la conversación;
 *  · al vencer, un solo turno con TODOS los mensajes desde la última respuesta, en orden (`texto` unido con saltos de
 *    línea): la decisión, las reglas, la agenda y el modelo ven la ráfaga entera, y sale una respuesta (más su nota
 *    de voz si la regla de hoy lo decide). Los demás mensajes quedan `omitido` con motivo `rafaga_agrupada`: un
 *    reintento o una segunda réplica no responde otra vez (deduplica la fila de cada mensaje, `UNIQUE`);
 *  · sin esperar: urgencia, riesgo vital o «quiero hablar con una persona» en cualquier mensaje de la ráfaga;
 *  · cancelada (sin nada al cliente) si antes de responder una persona respondió o la tomó, se escaló, se apagó
 *    la IA o la conversación dejó de ser del bot;
 *  · traza sin datos del cliente: flags `rafaga_mensajes:n`, `rafaga_espera_s:s` y `rafaga_disparo:<motivo>`.
 * El reloj es `CasosTurno.ahoraMs` (las pruebas y la reproducción lo sustituyen; nadie duerme: la espera la hace la
 * cola con `EsperarRafaga`).
 */
/** AGN un mensaje de la ráfaga en espera, como se guarda en la base (sin texto): id, hora y asignada al llegar. */
interface MensajeEnEspera {
  id: string;
  en: number;
  /** H3: la persona asignada cuando llegó (ausente si el evento no lo decía). */
  asig?: string | null;
}
/** AGN `conversaciones.rafaga_en_espera`. */
interface RafagaEnEspera {
  /** Hora del primer mensaje (para el tope). */
  inicio: number;
  /** Del más viejo al más nuevo (id de Chatwoot). */
  mensajes: MensajeEnEspera[];
}
/** AGN por qué se respondió la ráfaga. */
export type DisparoRafaga = 'silencio' | 'tope' | 'urgencia' | 'persona';
/** AGN la ráfaga que este turno responde. */
interface RafagaDisparada {
  /** Todos sus mensajes, en orden (incluido el del turno). */
  ids: string[];
  motivo: DisparoRafaga;
  /** Segundos desde el primer mensaje hasta responder. */
  esperaS: number;
  /** Los archivos sin texto de una ráfaga que además trae texto (van como marca para el equipo). */
  adjuntosMixtos: string[];
  /** El texto del último mensaje (para la despedida, `ajustarARafaga`). */
  ultimo: string;
}
/** AGN un turno en curso: el trabajo (la ráfaga unida, si se disparó) y lo que hay que limpiar al terminar. */
interface ProcesoTurno {
  trabajo: TrabajoTurno;
  espera: ConfiguracionRafaga | null;
  rafaga: RafagaDisparada | null;
  /** Ids cuyos textos en espera se borran del Redis volátil cuando la transacción queda confirmada. */
  consumidos: string[];
}
/** AGN motivos de las filas de los mensajes que no reciben respuesta propia. */
export const MOTIVO_RAFAGA_AGRUPADA = 'rafaga_agrupada';
/**
 * C7 (EVAL-REV A-06, conversaciones 872 y 8): la respuesta no se envió porque, mientras el modelo
 * redactaba, llegó un mensaje más nuevo del cliente. Su texto vuelve a la ráfaga en espera y el turno de ese mensaje
 * responde los dos. Antes salían dos respuestas seguidas y contradictorias (la neutra tras dos rechazos y la del modelo).
 */
export const MOTIVO_MENSAJE_NUEVO = 'mensaje_nuevo';
export const MOTIVO_RAFAGA_CANCELADA = 'rafaga_cancelada';
export const MOTIVO_RAFAGA_CADUCADA = 'rafaga_caducada';
/** AGN mensajes de una ráfaga en espera como mucho: con más, se responde ya (motivo `tope`). */
export const RAFAGA_ESPERA_MAX_MENSAJES = 20;
/**
 * AGN cuánto se espera, como mucho, a que aparezca el texto de un mensaje ya apuntado (una nota de voz que
 * se está transcribiendo); pasado ese tiempo se responde sin él. Y cada cuánto se vuelve a mirar.
 */
export const RAFAGA_PLAZO_TEXTO_MS = 30_000;
export const RAFAGA_REINTENTO_TEXTO_MS = 1_000;

/** AGN la ráfaga en espera leída de la base, o `null` si no hay o no se entiende. Pura. */
export function leerRafagaEnEspera(valor: unknown): RafagaEnEspera | null {
  const v = typeof valor === 'string' ? (() => { try { return JSON.parse(valor) as unknown; } catch { return null; } })() : valor;
  if (!v || typeof v !== 'object') return null;
  const { inicio, mensajes } = v as { inicio?: unknown; mensajes?: unknown };
  if (typeof inicio !== 'number' || !Array.isArray(mensajes)) return null;
  const leidos = mensajes
    .filter((m): m is MensajeEnEspera => !!m && typeof m === 'object' && typeof (m as MensajeEnEspera).id === 'string' && typeof (m as MensajeEnEspera).en === 'number')
    .map((m) => ({ id: m.id, en: m.en, ...(m.asig !== undefined ? { asig: m.asig } : {}) }))
    .sort((a, b) => Number(a.id) - Number(b.id));
  return leidos.length ? { inicio, mensajes: leidos } : null;
}

/**
 * AGN ¿puede este mensaje esperar en la ráfaga? Solo si podría recibir respuesta del agente: conversación del
 * bot (en el agente y en Chatwoot) y sin `ia-apagada`. Lo demás sigue el camino de hoy, al momento. Pura.
 */
export function elegibleParaEspera(trabajo: Pick<TrabajoTurno, 'estadoChatwoot' | 'iaApagada'>, estadoConversacion: EstadoConversacion['estado']): boolean {
  return trabajo.estadoChatwoot === 'pending' && estadoConversacion === 'bot' && trabajo.iaApagada !== true;
}

/** AGN ¿hay que responder ya? Urgencia o riesgo vital, o pide una persona, en algún mensaje de la ráfaga. Pura. */
export function disparoInmediato(
  textos: readonly string[],
  /**
   * A-INTAG H1 (aplicado en AGN): lo que escribió el cliente (sin las lecturas de sus fotos). Una frase citada
   * dentro de una foto («quiero hablar con una persona» en una captura) no es que ella lo pida: no responde al momento.
   * La urgencia y el riesgo vital, en cambio, se miran en todo (seguridad).
   */
  delCliente: readonly string[] = textos,
): DisparoRafaga | null {
  if (!textos.length) return null;
  const ultimo = textos[textos.length - 1] ?? '';
  const previos = textos.slice(0, -1);
  const hay = (detector: (texto: string) => boolean) => textos.some(detector) || enRafaga(detector, ultimo, previos);
  if (hay(riesgoVital) || hay(hayEmergencia)) return 'urgencia';
  if (delCliente.some(pidePersona)) return 'persona';
  return null;
}

/**
 * AGN cuándo se responde la ráfaga del mensaje más nuevo: `último + espera`, sin pasar de `primero + tope`.
 * `llegandoMs`: la hora de un mensaje más nuevo que el webhook ya apuntó y su trabajo aún no (también reprograma).
 * Pura.
 */
export function venceRafaga(
  r: RafagaEnEspera,
  espera: ConfiguracionRafaga,
  llegandoMs: number | null = null,
): { vence: number; topeEn: number; ultimo: number } {
  // IA28 («bájalo a tres segundos… ese es el recurso más importante»): el saludo
  // suelto («Hola», «Buenas») ya no espera hasta el tope (AGN punto 8 lo hacía: el primer mensaje tardaba 18 s);
  // espera lo mismo que cualquier mensaje (AGENTE_RAFAGA_ESPERA_S).
  const ultimo = Math.max(...r.mensajes.map((m) => m.en), llegandoMs ?? Number.NEGATIVE_INFINITY);
  const topeEn = r.inicio + espera.topeMs;
  return { vence: Math.min(ultimo + espera.esperaMs, topeEn), topeEn, ultimo };
}

/**
 * Un turno de conversación, de principio a fin (ADR-018, fase 1).
 *
 * Dos pasos, a propósito separados:
 *
 *  1. **Decidir**, en una transacción corta que bloquea la fila de la
 *     conversación (`FOR UPDATE`). Dos mensajes seguidos de la misma cliente
 *     se deciden en orden, cada uno con el estado que dejó el anterior;
 *     mensajes de conversaciones distintas no se esperan entre sí. Decide el
 *     motor de reglas y el turno queda `decidido`, con la respuesta lista.
 * Si es de información general y redacta el modelo (fase 2), queda
 *     `redactando` con la respuesta del motor de respaldo, y:
 *  1b. **Redactar**, SIN candado ni transacción: el modelo puede tardar hasta
 *     20 s, y con el candado tomado los mensajes siguientes de la misma
 *     persona esperaban, se cancelaban por `statement_timeout` y gastaban
 *     reintentos (N6). Luego una segunda transacción corta comprueba que el
 *     turno sigue `redactando` (nadie lo retomó ni lo dio por agotado) y lo
 *     deja `decidido` con lo redactado. Mientras un turno de la conversación
 *     está redactando o tiene sin enviar una respuesta del modelo, el
 *     siguiente mensaje se aplaza (sin gastar reintentos), para responder en
 *     orden y con el historial del anterior.
 *  2. **Ejecutar**, fuera del candado: enviar a Chatwoot y, si toca, pasar a
 *     personas. Antes de enviar se marca `enviando`. Si el turno pasó por el
 *     modelo, antes se vuelve a pedir el corte al CRM: con el corte activo no
 *     se envía y pasa a personas (`pausa`).
 *
 * Recuperación, sin reintentar para siempre:
 *  · reentrega del mismo mensaje → el `UNIQUE` del id de Chatwoot la reconoce;
 *  · fallo antes de decidir (CRM caído) → se deshace todo y la cola reintenta;
 *  · fallo después de decidir → el reintento retoma la respuesta guardada;
 *  · fallo a mitad de un envío (`enviando`) → no se sabe si llegó: en vez de
 *    arriesgar un duplicado, se pasa a personas con una nota (`incierto`);
 *  · un turno que pasaba a personas y se cortó a mitad (falló la nota o
 *    «abrir») → el reintento lo reanuda con su motivo, sin repetir lo hecho
 *    ni reenviar la respuesta, y sin reabrir una conversación atendida
 *;
 *  · reintentos agotados → `fallido` y a personas, con el motivo del turno.
 */
@Injectable()
export class CasosTurno implements OnModuleInit {
  private readonly log = new Logger('Turnos');
  /** los celulares ya mandados al CRM (`unirCelular`), por conversación y huella del número (nunca el número). */
  private readonly celularesUnidos = new Set<string>();
  /**
   * H7: con riesgo vital, cuánto se espera para volver a mirar que la
   * etiqueta `riesgo-vital` sigue puesta. Entre procesos (el CRM etiqueta la
   * misma conversación) la cola no protege: una escritura del CRM con una
   * lectura de antes puede llegar justo después de la relectura. Solo las
   * pruebas lo cambian.
   */
  recomprobacionVitalMs = 1_000;
  /**
   * esperas antes de reintentar la descarga de una nota de voz
   * (Chatwoot avisa antes de terminar de guardar el archivo). Solo las
   * pruebas lo cambian.
   */
  esperasDescargaMs: readonly number[] = [1_000, 2_000];
  /**
   * (CIERRE): de dónde sale el mapa tratamiento → área. Solo se lee con
   * `AGENTE_EQUIPO_POR_AREA` encendido (una vez, la primera vez que hace falta). Solo las pruebas lo cambian.
   */
  cargarAreas: () => MapaAreas = () => cargarMapaAreas();
  private areas: MapaAreas | null = null;
  /**
   * el reloj con que se mira la ventana de `AGENTE_HORARIO_IA=en-horario` (cuenta
   * el momento en que se decide el turno). Con `24-7` no se usa. Solo las pruebas lo cambian (reloj fijo).
   */
  reloj: () => Date = () => new Date();
  /**
   * AGN el reloj de la espera por silencio de la ráfaga, en milisegundos (por defecto `Date.now()`). Solo las
   * pruebas y la reproducción que simula el tiempo lo cambian; nadie duerme: la espera la hace la cola (`EsperarRafaga`).
   */
  ahoraMs: () => number = () => Date.now();
  /** AGN el aviso de «espera pedida pero sin Redis volátil», una vez por proceso. */
  private avisoSinEspera = false;
  /** S3a: el cerebro con herramientas (`null`: apagado, el camino actual). Las pruebas lo ponen a mano. */
  cerebroHerramientas: CerebroHerramientas | null;
  /**
   * T2 (fase T): la protección contra el abuso (`src/abuso`; variables `ABUSO_*`, encendida por defecto). Las
   * pruebas la cambian (otra configuración, otro reloj).
   */
  abuso: GuardiaAbuso = new GuardiaAbuso();
  /** el indicador «escribiendo…» mientras redacta el modelo (`AGENTE_ESCRIBIENDO`, apagado por defecto). Las pruebas lo cambian. */
  escribiendo: IndicadorEscribiendo;
  /** (transparencia): la traza de cada turno, seudonimizada (`AGENTE_TRAZAS_DIAS`). Las pruebas la cambian. */
  trazas: AlmacenTrazas;
  /** la configuración del módulo IA del CRM en caliente (`src/nucleo/config-ia.ts`). Las pruebas la cambian. */
  configIa: ConfiguracionIaEnCaliente;

  constructor(
    private readonly db: BaseDatos,
    private readonly colas: Colas,
    private readonly configuracion: Configuracion,
    @Inject(PUERTO_CHATWOOT) private readonly chatwoot: PuertoChatwoot,
    @Inject(PUERTO_CRM) private readonly crm: PuertoCrm,
    private readonly agenteLlm: AgenteLlm,
    /** Los entrantes recientes de cada conversación, en el Redis sin persistencia del agente (rondas 7b y 8). */
    private readonly rafaga: Rafaga,
    /** notas de voz (ElevenLabs). Sin ella, o apagada, solo texto como antes. */
    @Optional() private readonly voz?: Voz,
    /** AGN INT-AG (parte 2): lectura de fotos. Sin ella, o con AGENTE_VISION apagado, la foto como hoy. */
    @Optional() private readonly vision?: LectorImagenes,
    /** R3-A: la memoria volátil de los valores de la agenda. Sin ella, no se recuerdan ni se leen. */
    @Optional() private readonly historial?: Historial,
    /** R3-A (C1): el modelo del extractor de la agenda (`AGENTE_EXTRACCION=modelo`). Sin él, las reglas. */
    @Optional() @Inject(PUERTO_MODELO) private readonly modelo?: PuertoModelo,
    /**
     * S3a: el cerebro con herramientas, solo con `AGENTE_CEREBRO=herramientas` (la fábrica de app.module.ts
     * devuelve `null` con cualquier otro valor). Sin él, el camino actual sin ningún cambio.
     */
    @Optional() @Inject(CerebroHerramientas) cerebroHerramientas?: CerebroHerramientas | null,
    /** la configuración del módulo IA compartida (app.module.ts). Sin ella (las pruebas), una propia sin caché en la base. */
    @Optional() @Inject(ConfiguracionIaEnCaliente) configIa?: ConfiguracionIaEnCaliente,
  ) {
    this.cerebroHerramientas = cerebroHerramientas ?? null;
    this.escribiendo = new IndicadorEscribiendo(configuracionEscribiendo(process.env, (aviso) => this.log.warn(aviso)), this.chatwoot);
    this.configIa = configIa ?? new ConfiguracionIaEnCaliente(typeof (this.crm as Partial<FuenteConfiguracionIa>).configuracionIa === 'function' ? (this.crm as unknown as FuenteConfiguracionIa) : null, this.log);
    // el proveedor de la transcripción que fije el panel del CRM (módulo IA, `voz.proveedorTranscripcion`).
    if (this.voz) this.voz.proveedorSttDelPanel = () => this.configIa.actual.voz.proveedorTranscripcion;
    // los interruptores de «Voz y fotos» del CRM (la publicada; `alDia` la renueva antes de una foto o un audio).
    // 195: con AGENTE_VOZ, AGENTE_VOZ_TRANSCRIPCION o AGENTE_VISION en «panel», esos conmutadores también encienden.
    const soloPanel = () => ({
      voz: this.configuracion.voz?.soloPanel === true,
      transcribir: this.configuracion.voz?.transcripcionSoloPanel === true,
      fotos: this.vision?.soloPanel === true,
    });
    if (this.voz) this.voz.interruptoresDelPanel = () => interruptoresDeVoz(this.configIa.actual, soloPanel());
    if (this.vision) this.vision.permitidaDelPanel = () => interruptoresDeVoz(this.configIa.actual, soloPanel()).leerFotos;
    this.trazas = new AlmacenTrazas(this.db, diasDeTrazas(process.env, (aviso) => this.log.warn(aviso)), this.log, this.configuracion.claveCola ?? null);
    // `AGENTE_AGENDA_TRASPASO` (encendido por defecto). Lo que traiga la configuración (las pruebas) manda; si no,
    // el entorno. Un valor raro hace fallar el arranque, como los demás interruptores.
    const dado = (this.configuracion as Configuracion & { agendaTraspaso?: unknown }).agendaTraspaso;
    this.modoAgenda = dado === undefined ? modoAgendaTraspaso(process.env) : modoAgendaTraspaso({ AGENTE_AGENDA_TRASPASO: String(dado) });
    // `AGENTE_AGENDA_IA_CONFIRMA` (encendido por defecto), igual: la configuración de las pruebas manda; si no, el entorno.
    const confirma = (this.configuracion as Configuracion & { agendaIaConfirma?: unknown }).agendaIaConfirma;
    this.modoConfirma = confirma === undefined ? modoAgendaIaConfirma(process.env) : modoAgendaIaConfirma({ AGENTE_AGENDA_IA_CONFIRMA: String(confirma) });
    // R3-A: `AGENTE_EXTRACCION` («reglas» por defecto). La configuración manda; las de las pruebas sin el campo, el entorno.
    const extraccion = (this.configuracion as Configuracion & { extraccion?: unknown }).extraccion;
    this.modoExtraccion = extraccion === undefined ? configuracionExtraccion(process.env) : configuracionExtraccion({ AGENTE_EXTRACCION: String(extraccion) });
  }

  /** R3-A: los datos de la agenda los lee el modelo («modelo») o las reglas de hoy («reglas»). */
  private readonly modoExtraccion: ModoExtraccion;

  /** con la Agenda de la IA, la IA confirma la reserva con los datos de. Respaldo del entorno. */
  private readonly modoConfirma: ModoAgendaIaConfirma;
  /**
   * Si la IA confirma las citas de la Agenda de la IA: lo que diga el CRM («Agenda › Lo que agenda la IA › Reglas», `agenda.
   * iaConfirma` de la configuración leída en este turno); si el agente nunca pudo leerlo, `AGENTE_AGENDA_IA_CONFIRMA`.
   * Sin el token de lectura de Chatwoot no confirma nunca: no podría ver si una asesora escribió antes del «sí».
   */
  private agendaIaConfirma(): boolean {
    const delCrm = this.configIa.actual.agenda?.iaConfirma;
    const quiere = typeof delCrm === 'boolean' ? delCrm : this.modoConfirma === 'encendido';
    if (!quiere) return false;
    return typeof delCrm !== 'boolean' || Boolean(this.configuracion.chatwoot?.tokenLectura);
  }

  /**
   * la agenda pregunta el día y la franja, pide los datos del perfil y pasa a una asesora. Pendiente de
   * mover a `nucleo/configuracion.ts` (fuera del alcance de este cambio): hoy se lee aquí.
   */
  private readonly modoAgenda: ModoAgendaTraspaso;
  private agendaTraspaso(): boolean {
    return this.modoAgenda === 'encendido';
  }

  onModuleInit(): void {
    // sin el token de lectura, la IA confirma sin poder ver si una asesora escribió antes del
    // «sí» (solo la relectura de conversations#show). En producción el token es obligatorio para confirmar.
    if (this.modoConfirma === 'encendido' && !this.configuracion.chatwoot?.tokenLectura) {
      this.log.error(
        'AGENTE_AGENDA_IA_CONFIRMA está encendido y falta CHATWOOT_TOKEN_LECTURA: la IA confirmará citas sin poder ver si una asesora escribió antes del «sí». Configura el token de lectura (obligatorio en producción).',
      );
    }
    // el arranque dice qué agenda corre.
    this.log.log(
      this.agendaTraspaso()
        ? 'AGENTE_AGENDA_TRASPASO=encendido: la agenda pregunta el día y la franja, pide los datos del perfil y pasa la conversación a una asesora.'
        : 'AGENTE_AGENDA_TRASPASO=apagado: la agenda de antes de  (día y hora; pasa con los dos).',
    );
    // el arranque dice el respaldo; en cada turno manda «La IA confirma las citas» del CRM, si lo leyó.
    this.log.log(
      this.modoConfirma === 'encendido'
        ? 'AGENTE_AGENDA_IA_CONFIRMA=encendido (respaldo): manda «La IA confirma las citas» del CRM; si nunca se leyó, la IA aparta, pide los datos del perfil y confirma la cita.'
        : 'AGENTE_AGENDA_IA_CONFIRMA=apagado (respaldo): manda «La IA confirma las citas» del CRM; si nunca se leyó, la IA aparta el cupo y pasa a una asesora, que confirma.',
    );
    // el log de arranque dice el horario de la IA si no es el de siempre.
    const horario = this.configuracion.horarioIa;
    if (horario?.modo === 'en-horario') {
      this.log.warn(
        `AGENTE_HORARIO_IA=en-horario: la IA responde solo ${describirVentana(horario.ventana)} (${ZONA_HORARIA_IA}); fuera, pasa la conversación al equipo sin responder, salvo riesgo vital, urgencia y menor de edad. Contradice  y C-35: necesita una D-nn.`,
      );
    } else if (horario?.ventana.length) {
      this.log.log(`AGENTE_HORARIO_IA=24-7: la IA responde a cualquier hora; AGENTE_HORARIO_IA_VENTANA (${describirVentana(horario.ventana)}) no se usa.`);
    }
    // AGN el arranque dice si responde una vez por ráfaga (con 0, nada: cada mensaje es un turno, como siempre).
    const rafaga = this.configuracion.rafaga;
    if (rafaga && rafaga.esperaMs > 0) {
      this.log.log(
        `AGENTE_RAFAGA_ESPERA_S=${rafaga.esperaMs / 1000}: responde una vez por ráfaga, tras ${rafaga.esperaMs / 1000} s sin mensajes nuevos (tope ${rafaga.topeMs / 1000} s desde el primero; urgencia, riesgo vital y «una persona», al momento). Solo con el Redis volátil activo.`,
      );
    }
    this.colas.registrar(
      'turno',
      datos => this.procesar(datos as unknown as TrabajoTurno),
      (datos, error) => this.agotado(datos as unknown as TrabajoTurno, error),
    );
    // Sin `alAgotar`: si el CRM no registra la primera respuesta tras los
    // reintentos, queda el clic manual de «respondido» como respaldo.
    this.colas.registrar('respuesta-humana', datos => this.respuestaHumana(datos as unknown as TrabajoRespuestaHumana));
    // H5: si el turno aún no tiene el id de su respuesta (el aviso llegó antes de guardarlo), se
    // reintenta; agotados los reintentos, se encola el paso a personas sin turno como un trabajo
    // propio (con sus reintentos y su llave por mensaje), no dentro de este «agotado».
    this.colas.registrar(
      'envio-rechazado',
      datos => this.envioRechazado(datos as unknown as TrabajoEnvioRechazado),
      datos => this.encolarRechazoSinTurno(datos as unknown as TrabajoEnvioRechazado),
    );
    this.colas.registrar(
      'rechazo-sin-turno',
      datos => this.rechazoSinTurno(datos as unknown as TrabajoEnvioRechazado),
      async (datos) => {
        const t = datos as unknown as TrabajoEnvioRechazado;
        this.log.error(`WhatsApp rechazó la respuesta ${t.mensajeId} de la conversación ${t.conversacionId} y no se pudo avisar en Chatwoot: revisarla a mano.`);
      },
    );
  }

  /** H5: el paso a personas de un rechazo sin turno, como trabajo propio de la cola (llave: el id del mensaje). */
  async encolarRechazoSinTurno(trabajo: TrabajoEnvioRechazado): Promise<void> {
    await this.colas.encolar('rechazo-sin-turno', trabajo as unknown as Record<string, unknown>, `rechazo-sin-turno-${trabajo.mensajeId}`);
  }

  /**
   * H5 · WhatsApp rechazó una respuesta del agente que Chatwoot ya había
   * aceptado (el turno la dio por enviada). El turno pasa a `fallido` con
   * motivo `envio_rechazado` y la conversación a personas con
   * `revisar-agente`: el cliente no recibió nada. Idempotente: cada paso
   * queda en los flags del turno y un aviso repetido no repite nada.
   */
  async envioRechazado(trabajo: TrabajoEnvioRechazado): Promise<{ estado: 'fallido' | 'repetido' | 'reenviado'; motivo: string }> {
    const fila = (
      await this.db.query<Pick<FilaTurno, 'id' | 'estado' | 'motivo' | 'flags'>>(
        `SELECT id, estado, motivo, flags FROM turnos WHERE respuesta_chatwoot_id = $1::bigint AND chatwoot_conversacion_id = $2::bigint`,
        [trabajo.mensajeId, trabajo.conversacionId],
      )
    ).rows[0];
    // Sin turno con ese id de respuesta: el aviso llegó antes de que el turno lo guardara. Se reintenta.
    if (!fila) throw new Error(`ningún turno tiene la respuesta ${trabajo.mensajeId} (todavía)`);
    const flags = fila.flags ?? [];
    if (flags.includes(PASO_RECHAZO_AVISADO)) return { estado: 'repetido', motivo: 'rechazo ya avisado' };
    // (F2): lo rechazado es la nota de voz de la respuesta: se le reenvía el texto. Si no se puede, como cualquier
    // rechazo (abajo): el turno falla y la conversación pasa a una persona.
    if (trabajo.notaDeVoz && !flags.includes(PASO_RECHAZO)) {
      const reenvio = await this.reenviarTextoDeLaVoz(trabajo, { id: fila.id, flags });
      if (reenvio) return reenvio;
    }
    const motivoTurno = flags.includes(PASO_RECHAZO) ? (flags.find((f) => f.startsWith('motivo_previo_'))?.slice('motivo_previo_'.length) ?? null) : fila.motivo;
    if (!flags.includes(PASO_RECHAZO)) {
      await this.db.transaccion(async (cliente) => {
        await cliente.query(
          `UPDATE turnos SET estado = 'fallido', motivo = 'envio_rechazado', flags = flags || $2::jsonb, respuesta_pendiente = NULL, nota_pendiente = NULL,
             terminado_en = COALESCE(terminado_en, now())
           WHERE id = $1 AND NOT flags ? 'envio_rechazado'`,
          [fila.id, JSON.stringify([PASO_RECHAZO, ...(fila.motivo ? [`motivo_previo_${fila.motivo}`] : [])])],
        );
        await cliente.query(
          `UPDATE conversaciones SET estado = 'escalada', motivo_escalado = 'envio_rechazado', actualizada_en = now() WHERE chatwoot_conversacion_id = $1`,
          [trabajo.conversacionId],
        );
      });
      flags.push(PASO_RECHAZO);
    }
    await this.avisarRechazo(trabajo, { id: fila.id, flags }, motivoTurno);
    await this.marcarPaso({ id: fila.id, flags }, PASO_RECHAZO_AVISADO);
    return { estado: 'fallido', motivo: 'envio_rechazado' };
  }

  /**
   * WhatsApp rechazó la nota de voz de un turno. Si la respuesta también salió en texto (sin
   * `solo_audio`), el cliente ya la tiene. Si salió solo en audio, su texto (del historial del modelo, solo si es lo
   * último que el historial conoce de la conversación: si no, sería otra respuesta) se reenvía por escrito; el turno apunta
   * ese mensaje como su respuesta (un rechazo del texto sigue el camino de siempre) y la asesora lo ve en una nota. `null`
   * si no hay texto que reenviar o no sale: el rechazo sigue como cualquier otro (pasa a una persona).
   */
  private async reenviarTextoDeLaVoz(trabajo: TrabajoEnvioRechazado, turno: Pick<FilaTurno, 'id' | 'flags'>): Promise<{ estado: 'reenviado' | 'repetido'; motivo: string } | null> {
    const flags = turno.flags ?? [];
    if (flags.includes(PASO_VOZ_RECHAZADA)) return { estado: 'repetido', motivo: 'nota de voz rechazada ya atendida' };
    if (!flags.includes(PASO_SOLO_AUDIO)) {
      await this.marcarPaso(turno, PASO_VOZ_RECHAZADA);
      return { estado: 'repetido', motivo: 'nota de voz rechazada; el texto de la respuesta ya había salido' };
    }
    const ultimo = (await this.agenteLlm.ultimoConocido?.(trabajo.conversacionId)) ?? null;
    const enviados = ultimo !== null && ultimo === Number(trabajo.mensajeId) ? ((await this.agenteLlm.textosEnviados?.(trabajo.conversacionId)) ?? []) : [];
    const texto = textoParaReenviar(enviados.at(-1));
    if (!texto) {
      this.log.warn(`WhatsApp rechazó la nota de voz ${trabajo.mensajeId} de ${trabajo.conversacionId} y su texto no está en el historial: pasa a una persona.`);
      return null;
    }
    let id: string;
    try {
      id = await this.chatwoot.enviar(trabajo.conversacionId, texto);
    } catch (error) {
      this.log.warn(`WhatsApp rechazó la nota de voz ${trabajo.mensajeId} de ${trabajo.conversacionId} y su texto no salió: pasa a una persona. ${String(error).slice(0, 160)}`);
      return null;
    }
    await this.db.query(`UPDATE turnos SET respuesta_chatwoot_id = $2, flags = flags || $3::jsonb WHERE id = $1`, [turno.id, id, JSON.stringify([PASO_VOZ_RECHAZADA])]);
    await this.chatwoot
      .nota(trabajo.conversacionId, `Agente de IA: WhatsApp rechazó la nota de voz de mi respuesta (error: ${trabajo.error}); se la reenvié por escrito.`)
      .catch((error: unknown) => this.log.warn(`Nota del rechazo de la nota de voz en ${trabajo.conversacionId}: ${String(error).slice(0, 160)}`));
    return { estado: 'reenviado', motivo: 'nota de voz rechazada: texto reenviado' };
  }

  /**
   * H5, reintentos agotados sin encontrar el turno: el cliente igual no
   * recibió el mensaje. Pasa a personas sin turno (nota, equipo, «open» si no
   * la atiende nadie y `revisar-agente`). Idempotente por el id del mensaje
   * (`rechazos_sin_turno`): un segundo aviso del mismo mensaje no deja otra
   * nota; si el aviso falla, la marca se quita para que el siguiente lo haga.
   */
  async rechazoSinTurno(trabajo: TrabajoEnvioRechazado): Promise<void> {
    const nuevo = await this.db.query(
      `INSERT INTO rechazos_sin_turno (chatwoot_mensaje_id, chatwoot_conversacion_id) VALUES ($1::bigint, $2::bigint) ON CONFLICT DO NOTHING RETURNING 1`,
      [trabajo.mensajeId, trabajo.conversacionId],
    );
    if (nuevo.rows.length === 0) {
      this.log.warn(`Rechazo del mensaje ${trabajo.mensajeId} ya avisado sin turno; no se repite.`);
      return;
    }
    try {
      await this.db.query(
        `UPDATE conversaciones SET estado = 'escalada', motivo_escalado = 'envio_rechazado', actualizada_en = now() WHERE chatwoot_conversacion_id = $1`,
        [trabajo.conversacionId],
      );
      await this.avisarRechazo(trabajo, { id: '', flags: [] }, null);
    } catch (error) {
      await this.db.query(`DELETE FROM rechazos_sin_turno WHERE chatwoot_mensaje_id = $1::bigint`, [trabajo.mensajeId]).catch(() => undefined);
      throw error;
    }
  }

  /** Nota, equipo, «open» (si no la atiende ya una persona) y `revisar-agente`, sin repetir la nota. */
  private async avisarRechazo(trabajo: TrabajoEnvioRechazado, turno: Pick<FilaTurno, 'id' | 'flags'>, motivoTurno: string | null): Promise<void> {
    const conversacionId = trabajo.conversacionId;
    const atendida = trabajo.estadoChatwoot !== 'pending';
    if (!(turno.flags ?? []).includes(PASO_RECHAZO_NOTA)) {
      const urgente = motivoTurno === 'riesgo_vital' ? 'URGENTE: era la respuesta a un mensaje de riesgo vital. ' : '';
      await this.chatwoot.nota(
        conversacionId,
        `Agente de IA: ${urgente}WhatsApp rechazó mi última respuesta y la persona NO la recibió (error: ${trabajo.error}). Paso la conversación a una persona.`,
      );
      await this.marcarPaso(turno, PASO_RECHAZO_NOTA);
    }
    const equipo = atendida ? null : await this.equipoDelPaso(conversacionId);
    if (equipo && !atendida) {
      await this.chatwoot.asignarEquipo(conversacionId, equipo).catch(error => this.log.warn(`No se pudo asignar el equipo en ${conversacionId}: ${String(error)}`));
    }
    if (!atendida) await this.chatwoot.abrir(conversacionId);
    await this.chatwoot
      .sumarEtiquetas(conversacionId, ['revisar-agente'])
      .catch(error => this.log.warn(`No se pudo etiquetar ${conversacionId}: ${String(error)}`));
  }

  /**
   * Una persona del equipo respondió en Chatwoot. Si la conversación es de un
   * lead, el CRM registra la primera respuesta con la hora real del mensaje
   * Si el agente no sabe quién es (nunca atendió esa conversación),
   * no hay nada que registrar.
   */
  async respuestaHumana(trabajo: TrabajoRespuestaHumana): Promise<{ registrada: boolean; motivo?: string }> {
    const fila = await this.db.query<{ persona_tipo: string | null; persona_id: string | null }>(
      `SELECT persona_tipo, persona_id FROM conversaciones WHERE chatwoot_conversacion_id = $1`,
      [trabajo.conversacionId],
    );
    const persona = fila.rows[0];
    if (!persona?.persona_id) return { registrada: false, motivo: 'conversación sin persona conocida' };
    if (persona.persona_tipo !== 'lead') return { registrada: false, motivo: 'no es un lead' };
    await this.crm.registrarPrimeraRespuesta(persona.persona_id, {
      respondidoEn: trabajo.respondidoEn,
      chatwootConversacionId: trabajo.conversacionId,
      chatwootMensajeId: trabajo.mensajeId,
    });
    return { registrada: true };
  }

  /**
   * (latencia): cada turno corre con su cronómetro (`src/nucleo/tiempos.ts`): el contexto del CRM, la transcripción, el
   * modelo, cada herramienta, el revisor, las comprobaciones y el envío anotan su etapa. Al terminar, una línea de log sin
   * datos del cliente con el tiempo por etapa y el tiempo desde su último mensaje.
   */
  async procesar(entrante: TrabajoTurno): Promise<ResultadoTurno> {
    const cronometro = new Cronometro();
    let resultado: ResultadoTurno | null = null;
    try {
      resultado = await conCronometro(cronometro, () => this.procesarTurno(entrante));
      return resultado;
    } finally {
      this.registrarTiempos(entrante, cronometro, resultado);
    }
  }

  /** la línea de tiempos del turno (solo si llegó a algo más que esperar la ráfaga). Nunca lanza. */
  private registrarTiempos(trabajo: TrabajoTurno, cronometro: Cronometro, resultado: ResultadoTurno | null): void {
    try {
      const etapas = cronometro.resumen();
      if (!resultado || !Object.keys(etapas).some((e) => e === 'modelo' || e === 'envio' || e === 'decidir')) return;
      const llegada = instanteMs(trabajo.creadoEn);
      const desde = llegada !== null ? ` · desde_su_mensaje=${Math.max(0, this.ahoraMs() - llegada)}ms` : '';
      this.log.log(`Tiempos del turno de ${trabajo.conversacionId} (${resultado.estado}): ${lineaDeTiempos(etapas, cronometro.totalMs)}${desde}`);
      void this.guardarTraza(trabajo, cronometro, resultado);
    } catch {
      // El registro de tiempos nunca tumba un turno.
    }
  }

  /**
   * (transparencia): la traza del turno, seudonimizada, en la base del agente (`AlmacenTrazas`, retención
   * `AGENTE_TRAZAS_DIAS`). Solo de un turno que llegó a ejecutarse (tiene fila). Nunca lanza ni se espera.
   */
  private async guardarTraza(entrante: TrabajoTurno, cronometro: Cronometro, resultado: ResultadoTurno): Promise<void> {
    try {
      const n = cronometro.notas;
      const turno = n['turno'] as { id: string; escalar: boolean; motivo: string | null; respuesta: string | null; flags: string[] } | undefined;
      if (!turno) return;
      const trabajo = (n['trabajo'] as TrabajoTurno | undefined) ?? entrante;
      const cerebro = (n['cerebro'] as DatosTrazaCerebro | undefined) ?? null;
      // también el nombre del CRM (el de su ficha), no solo el del perfil de WhatsApp.
      const conocidos = [trabajo.nombre, ...((n['nombresConocidos'] as (string | null | undefined)[] | undefined) ?? [])];
      const tapar = (t: string | null) => (t === null ? null : seudonimizar(t, conocidos, { fechasDeAgenda: true }).texto);
      const ia = n['configuracionIa'] as TrazaTurno['configuracion'] | undefined;
      await this.trazas.guardar(
        construirTraza({
          turnoId: turno.id,
          conversacionId: trabajo.conversacionId,
          inicio: new Date(cronometro.inicio),
          duracionMs: cronometro.totalMs,
          etapas: cronometro.resumen(),
          configuracion: ia ?? { version: 0, estado: 'publicada' },
          recibido: { texto: tapar(trabajo.texto) ?? '', adjuntos: trabajo.adjunto ?? [], rafaga: Number(n['rafaga'] ?? 1) },
          decision: decisionDeTraza({ ...turno, estado: resultado.estado }),
          cerebro,
          respuesta: tapar(turno.respuesta),
          // (DEF-M2-07): los modelos que respondieron de verdad en el turno.
          modelos: modelosDelTurno(n),
        }),
      );
    } catch (error) {
      this.log.warn(`No se pudo armar la traza del turno de ${entrante.conversacionId}: ${String(error).slice(0, 120)}`);
    }
  }

  private async procesarTurno(entrante: TrabajoTurno): Promise<ResultadoTurno> {
    // AGN con AGENTE_RAFAGA_ESPERA_S > 0 (y el Redis volátil activo) se responde una vez por ráfaga. Una nota
    // de voz que hay que transcribir se apunta ANTES en la ráfaga: los demás mensajes la saben en camino.
    // AGN INT-AG (parte 2): una foto que hay que leer, igual.
    // «Que siga la IA»: la vuelta al bot se responde en el acto, sin esperar el silencio de la ráfaga.
    const espera = entrante.retomaDe !== undefined ? null : this.esperaRafaga();
    // antes de mandar una nota de voz o una foto a un proveedor, la configuración publicada al día (ETag; 304 si nada
    // cambió): un interruptor de «Voz y fotos» apagado en el CRM vale desde este mismo mensaje.
    if ((entrante.audio && this.voz) || (entrante.imagen && this.vision)) await this.configIa.alDia();
    const enEspera =
      espera !== null && (this.vaATranscribir(entrante) || this.vaALeerFoto(entrante)) ? await this.db.transaccion((cliente) => this.registrarNotaDeVoz(cliente, entrante, espera)) : false;
    // una nota de voz del cliente se transcribe antes de decidir (fuera de toda transacción).
    // AGN INT-AG (parte 2): y una foto sola se lee, en el mismo punto y con las mismas reglas.
    const escuchado = await this.leerFoto(await this.escucharNotaDeVoz(entrante, enEspera), enEspera);
    const proceso: ProcesoTurno = { trabajo: escuchado, espera, rafaga: null, consumidos: [] };
    const paso = await medirEtapa('decidir', () => this.db.transaccion(cliente => this.decidirEnTransaccion(cliente, proceso)));
    // AGN confirmada la transacción, los textos de la ráfaga respondida (o cancelada) se borran del Redis volátil.
    if (proceso.consumidos.length) await this.rafaga.borrarEspera(entrante.conversacionId, proceso.consumidos);
    // AGN con una ráfaga disparada, lo que sigue (modelo, envío) es el turno de toda la ráfaga.
    const trabajo = proceso.trabajo;
    // (transparencia): cuántos mensajes responde este turno y qué recibió, para su traza.
    const notas = cronometroDelTurno()?.notas;
    if (notas) {
      notas['rafaga'] = proceso.rafaga?.ids.length ?? 1;
      notas['trabajo'] = trabajo;
    }
    // El turno quedó `esperando` (guardado): la cola lo aplaza sin gastar un intento (colas.ts).
    // AGN o espera el silencio de la ráfaga (sin fila), también sin gastar un intento.
    if ('esperar' in paso) throw paso.rafaga ? new EsperarRafaga(paso.ms ?? ESPERA_TURNO_ANTERIOR_MS, paso.esperar) : new EsperarTurno(paso.ms ?? ESPERA_TURNO_ANTERIOR_MS, paso.esperar);
    if ('final' in paso) {
      // «Que siga la IA»: con la ventana de 24 h cerrada no se envía nada; la asesora lo ve en una nota privada.
      if (paso.final.motivo === FLAG_VENTANA_CERRADA) {
        // en Instagram y Facebook no hay plantillas: la nota lo dice con la red.
        await this.chatwoot.nota(trabajo.conversacionId, trabajo.canalRed ? notaVentanaRed(trabajo.canalRed) : NOTA_VENTANA_CERRADA).catch((error: unknown) => this.log.warn(`Nota de la ventana cerrada en ${trabajo.conversacionId}: ${String(error).slice(0, 160)}`));
      }
      // un contestador automático, la primera vez: el equipo lo ve en una nota privada (después, silencio).
      if (paso.final.motivo === MOTIVO_CONTESTADOR_NUEVO) {
        await this.chatwoot.nota(trabajo.conversacionId, NOTA_CONTESTADOR).catch((error: unknown) => this.log.warn(`Nota del contestador automático en ${trabajo.conversacionId}: ${String(error).slice(0, 160)}`));
      }
      return paso.final;
    }
    if ('reanudar' in paso) return this.reanudar(trabajo, paso.reanudar);
    if ('infoModelo' in paso) {
      const info = paso.infoModelo;
      const cerrado = await conOperacion(info.operacion, () => this.informativaTrasTraspaso(trabajo, info));
      if ('final' in cerrado) return cerrado.final;
      return this.ejecutar(trabajo, cerrado.turno);
    }
    if ('redactar' in paso) {
      // Fase T (operación): el modelo (proveedor y respaldo) con la configuración efectiva de este turno.
      const redactar = paso.redactar;
      const cerrado = await conOperacion(redactar.operacion, () => this.redactarYCerrar(trabajo, redactar));
      if ('final' in cerrado) return cerrado.final;
      return this.ejecutar(trabajo, cerrado.turno);
    }
    return this.ejecutar(trabajo, paso.turno);
  }

  /**
   * la nota de voz del cliente, transcrita con ElevenLabs STT,
   * pasa a ser el texto del turno: sigue por la puerta, la seudonimización y
   * el motor como cualquier texto, y se apunta en la ráfaga (Redis volátil).
   * No se guarda en la base. Solo con la STT encendida (`Voz.escucha`), en una conversación del
   * bot y si el turno aún no se decidió. Si algo falla (descarga, tope,
   * ElevenLabs), el trabajo sigue como hoy: adjunto sin texto. Nunca lanza.
   */
  private async escucharNotaDeVoz(trabajo: TrabajoTurno, enEspera = false): Promise<TrabajoTurno> {
    const audio = trabajo.audio;
    // (v-06): con la IA apagada en el chat, la nota de voz no sale hacia ElevenLabs.
    if (!this.voz || !this.vaATranscribir(trabajo) || !audio) return trabajo;
    try {
      if (audio.bytes !== null && audio.bytes > VOZ_MAX_BYTES) return trabajo;
      const previo = (await this.db.query<{ estado: string }>(`SELECT estado FROM turnos WHERE chatwoot_mensaje_id = $1`, [trabajo.mensajeId])).rows[0];
      if (previo && previo.estado !== 'esperando') return trabajo;
      // AGN en una ráfaga en espera, la transcripción de un intento anterior de este trabajo ya está guardada.
      if (enEspera) {
        const guardada = (await this.rafaga.leerEspera(trabajo.conversacionId, [trabajo.mensajeId])).get(trabajo.mensajeId);
        if (guardada?.transcrito && guardada.texto) return { ...trabajo, texto: guardada.texto, adjunto: null, transcrito: true };
      }
      // Auditoría: mientras se baja y se transcribe, la nota de voz ya tiene su turno
      // `esperando`: la regla de orden hace esperar a los mensajes posteriores de la misma conversación
      // (no se responde un texto posterior antes que el audio). Sin texto: nada del cliente en la base.
      // AGN en una ráfaga en espera no hace falta (ya está apuntada en ella y nadie la responde antes).
      if (!previo && !enEspera) {
        await this.db.query(`INSERT INTO conversaciones (chatwoot_conversacion_id) VALUES ($1) ON CONFLICT DO NOTHING`, [trabajo.conversacionId]);
        await this.db.query(
          `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado) VALUES ($1, $2, $3, 'esperando') ON CONFLICT (chatwoot_mensaje_id) DO NOTHING`,
          [randomUUID(), trabajo.mensajeId, trabajo.conversacionId],
        );
      }
      const texto = await medirEtapa('transcripcion', () => this.voz!.transcripcionDe(trabajo.mensajeId, () => this.descargarNotaDeVoz(audio.url)));
      if (!texto) return trabajo;
      await this.rafaga.anotar(trabajo.conversacionId, trabajo.mensajeId, texto, instanteMs(trabajo.creadoEn) ?? Date.now());
      return { ...trabajo, texto, adjunto: null, transcrito: true };
    } catch (error) {
      this.log.warn(`Nota de voz del mensaje ${trabajo.mensajeId} sin transcribir; se trata como hoy: ${String(error).slice(0, 160)}`);
      return trabajo;
    }
  }

  /** La nota de voz desde Chatwoot, con reintentos cortos (un 404 o un corte: aún no terminó de guardarla). */
  private async descargarNotaDeVoz(url: string): Promise<{ datos: Uint8Array; tipo: string | null }> {
    const descargar = this.chatwoot.descargarAdjunto;
    if (!descargar) throw new Error('sin descarga de adjuntos');
    for (let intento = 0; ; intento++) {
      try {
        return await descargar.call(this.chatwoot, url, VOZ_MAX_BYTES);
      } catch (error) {
        const reintentable = error instanceof ErrorDependencia && (error.estado === 404 || (error.estado !== null && error.estado >= 500));
        const espera = this.esperasDescargaMs[intento];
        if (!reintentable || espera === undefined) throw error;
        await new Promise((r) => setTimeout(r, espera));
      }
    }
  }

  /**
   * AGN INT-AG (parte 2): la foto sola del cliente, leída con el modelo (LectorImagenes),
   * pasa a ser el texto del turno («[El cliente envió una foto: …]», o la marca de o de menores sin descripción):
   * sigue por el motor, la puerta del modelo y la seudonimización como cualquier texto, y se apunta en la ráfaga (Redis
   * volátil), en el mismo orden que una nota de voz transcrita. Lo que hace la decisión con ella: `conFotos`
   * (turnos/fotos.ts). Solo con AGENTE_VISION encendido (`vaALeerFoto`), en una conversación del bot y si el turno aún
   * no se decidió. `apagada` (tope diario) o `no_se_pudo_leer`: el trabajo sigue como hoy (adjunto sin texto). Ni la
   * imagen ni la descripción van a la base ni al log. Nunca lanza.
   */
  /** ¿la foto de este turno es de un pago? Por su pie o porque la conversación está en el paso del pago (24 h). */
  private async imagenDePago(trabajo: TrabajoTurno): Promise<boolean> {
    if (esTextoDePago(normalizar(trabajo.texto ?? ''))) return true;
    const r = await this.db.query(
      `SELECT 1 FROM turnos WHERE chatwoot_conversacion_id = $1 AND recibido_en > now() - interval '24 hours'
         AND (motivo = $2 OR motivo = $4 OR flags ?| $3::text[]) LIMIT 1`,
      [trabajo.conversacionId, MOTIVO_PAGO, FLAGS_DE_PAGO, `${PREFIJO_MOTIVO_PROTOCOLO}${CLAVE_PROTOCOLO_COMPROBANTE}`],
    );
    return r.rows.length > 0;
  }

  /**
   * (sin bucles): ¿ya se le pidió en las últimas 24 h que reenviara un archivo que no se pudo abrir? Entonces no
   * se le vuelve a pedir: va el protocolo del comprobante.
   */
  private async yaPidioReenviar(trabajo: TrabajoTurno): Promise<boolean> {
    const r = await this.db.query(
      `SELECT 1 FROM turnos WHERE chatwoot_conversacion_id = $1 AND chatwoot_mensaje_id <> $2 AND recibido_en > now() - interval '24 hours'
         AND flags ? $3 LIMIT 1`,
      [trabajo.conversacionId, trabajo.mensajeId, FLAG_ARCHIVO_ILEGIBLE],
    );
    return r.rows.length > 0;
  }

  private async leerFoto(trabajo: TrabajoTurno, enEspera = false): Promise<TrabajoTurno> {
    const imagen = trabajo.imagen;
    if (!this.vision || !this.vaALeerFoto(trabajo) || !imagen) return trabajo;
    try {
      const previo = (await this.db.query<{ estado: string }>(`SELECT estado FROM turnos WHERE chatwoot_mensaje_id = $1`, [trabajo.mensajeId])).rows[0];
      if (previo && previo.estado !== 'esperando') return trabajo;
      // A-INTAG H2 (aplicado en AGN): con la autorización de datos rechazada o revocada, o con el corte del CRM
      // activo, la foto no sale hacia el modelo de visión (el turno sigue con el respaldo de hoy). Si mirar el corte falla,
      // el catch la deja sin leer (falla cerrado).
      const permiso = (await this.db.query<{ consentimiento: string }>(`SELECT consentimiento FROM conversaciones WHERE chatwoot_conversacion_id = $1`, [trabajo.conversacionId])).rows[0];
      if (permiso?.consentimiento === 'rechazado') {
        this.log.log(`Foto del mensaje ${trabajo.mensajeId} sin leer (autorización de datos rechazada); se trata como hoy.`);
        return trabajo;
      }
      if (await this.corteActivo(trabajo)) {
        this.log.log(`Foto del mensaje ${trabajo.mensajeId} sin leer (corte del agente activo); se trata como hoy.`);
        return trabajo;
      }
      // (responsable): solo se leen imágenes de pagos, nunca fotos de personas. Sale hacia el modelo si el pie
      // habla de un pago o si la conversación está en el paso del pago en las últimas 24 h; si no, se trata como hoy (la ve
      // una persona) sin mandarla a leer.
      if (!(await this.imagenDePago(trabajo))) {
        this.log.log(`Foto del mensaje ${trabajo.mensajeId} sin leer (no es de un pago); el modelo no dice que falló.`);
        return { ...trabajo, fotoSinLeer: 'no_es_pago' };
      }
      if (enEspera) {
        // Como la nota de voz: en una ráfaga en espera, lo leído en un intento anterior de este trabajo ya está guardado.
        const guardada = (await this.rafaga.leerEspera(trabajo.conversacionId, [trabajo.mensajeId])).get(trabajo.mensajeId);
        if (guardada?.foto && guardada.texto) return { ...trabajo, texto: guardada.texto, adjunto: null, fotos: [guardada.foto] };
      } else {
        // Una conversación que ya no es del bot no responde a la foto: no se manda a leer (dato de salud hacia el proveedor).
        const conversacion = (await this.db.query<{ estado: string }>(`SELECT estado FROM conversaciones WHERE chatwoot_conversacion_id = $1`, [trabajo.conversacionId])).rows[0];
        if (conversacion && conversacion.estado !== 'bot') return trabajo;
        // Como la nota de voz: mientras se lee, el mensaje ya tiene su turno `esperando` (sin texto) y los posteriores esperan.
        if (!previo) {
          await this.db.query(`INSERT INTO conversaciones (chatwoot_conversacion_id) VALUES ($1) ON CONFLICT DO NOTHING`, [trabajo.conversacionId]);
          await this.db.query(
            `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado) VALUES ($1, $2, $3, 'esperando') ON CONFLICT (chatwoot_mensaje_id) DO NOTHING`,
            [randomUUID(), trabajo.mensajeId, trabajo.conversacionId],
          );
        }
      }
      const r = await medirEtapa('vision', () => this.vision!.leer(trabajo.mensajeId, imagen, { inboxId: trabajo.inboxId ?? null }));
      // lo que ella escribió con la foto o el documento (su pie) va antes de lo leído, como dos mensajes de la ráfaga.
      const conPie = (leido: string) => (trabajo.texto.trim() ? `${trabajo.texto.trim()}\u2029\n${leido}` : leido);
      if (r.estado !== 'leida') {
        // un archivo que no se pudo abrir (formato, conversión, tamaño o nada que ver) no pasa a una persona: se le pide
        // que lo reenvíe como foto o captura (la marca es su mensaje). Los fallos nuestros (descarga, plazo, gateway), como hoy.
        if (r.estado === 'no_se_pudo_leer' && pideReenviar(r.motivo) && !(await this.yaPidioReenviar(trabajo))) {
          const texto = conPie(MARCA_ARCHIVO_ILEGIBLE);
          this.log.log(`Archivo del mensaje ${trabajo.mensajeId} sin leer (${r.motivo}); se le pide reenviarlo como foto o captura.`);
          await this.rafaga.anotar(trabajo.conversacionId, trabajo.mensajeId, texto, instanteMs(trabajo.creadoEn) ?? Date.now());
          return { ...trabajo, texto, adjunto: null };
        }
        // (sin bucles): en el paso del pago, lo que no se pudo leer por algo nuestro (descarga, plazo, el modelo),
        // con la lectura apagada en el panel o pasado el tope, o ilegible por segunda vez, va al protocolo del comprobante.
        const otraVez = r.estado === 'no_se_pudo_leer' && pideReenviar(r.motivo);
        this.log.warn(`Foto del mensaje ${trabajo.mensajeId} sin leer (${r.estado}: ${r.motivo}${otraVez ? ', otra vez' : ''}); va el protocolo del comprobante.`);
        return { ...trabajo, fotoSinLeer: 'pago' };
      }
      const texto = conPie(r.texto);
      await this.rafaga.anotar(trabajo.conversacionId, trabajo.mensajeId, texto, instanteMs(trabajo.creadoEn) ?? Date.now());
      return { ...trabajo, texto, adjunto: null, fotos: [fotoDeLectura(r)] };
    } catch (error) {
      // Solo el nombre del error: nada de la foto.
      this.log.warn(`Foto del mensaje ${trabajo.mensajeId} sin leer; se trata como hoy: ${String((error as Error)?.name ?? 'error').slice(0, 40)}`);
      return trabajo;
    }
  }

  /**
   * ¿es este mensaje de un contestador automático? Lee los turnos de las últimas VENTANA_CONTESTADOR_H horas
   * (sus marcas: huella del texto, señales, ya detectado) y cuántos segundos pasaron desde la última respuesta de la IA
   * hasta este mensaje. Nunca lanza: si la consulta falla, no hay señales de historia (se responde como siempre).
   */
  private async contestadorAutomatico(cliente: PoolClient, trabajo: TrabajoTurno, turnoId: string): Promise<VeredictoContestador> {
    const llegada = instanteMs(trabajo.creadoEn);
    const filas = await Promise.resolve()
      .then(() =>
        cliente.query<{ flags: string[] | null; hace_h: number; respuesta_seg: number | null }>(
          `SELECT flags, EXTRACT(EPOCH FROM (now() - recibido_en)) / 3600 AS hace_h,
                  CASE WHEN estado IN ('enviado', 'escalado') AND $4::timestamptz IS NOT NULL
                       THEN EXTRACT(EPOCH FROM ($4::timestamptz - terminado_en)) END AS respuesta_seg
             FROM turnos
            WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND chatwoot_mensaje_id < $3 AND estado <> 'esperando'
              AND recibido_en > now() - make_interval(hours => $5)
            ORDER BY chatwoot_mensaje_id DESC LIMIT 60`,
          [trabajo.conversacionId, turnoId, Number(trabajo.mensajeId), llegada !== null ? new Date(llegada).toISOString() : null, VENTANA_CONTESTADOR_H],
        ),
      )
      .catch((error: unknown) => {
        this.log.warn(`No se pudo mirar si ${trabajo.conversacionId} es un contestador automático: ${String(error).slice(0, 120)}`);
        return { rows: [] as { flags: string[] | null; hace_h: number; respuesta_seg: number | null }[] };
      });
    // La última respuesta enviada por la IA: la del turno respondido más nuevo.
    const ultima = filas.rows.find((f) => f.respuesta_seg !== null && f.respuesta_seg !== undefined);
    return decidirContestador(
      { texto: trabajo.texto, segundosTrasRespuesta: ultima ? Number(ultima.respuesta_seg) : null },
      filas.rows.map((f) => ({ flags: f.flags ?? [], haceH: Number(f.hace_h) })),
      mensajeProtegido(trabajo.texto),
    );
  }

  /**
   * el texto de la nota de voz de este turno, o `null` (solo
   * texto). `base` es lo que se diría: la respuesta del motor, o lo que
   * redactó el modelo sin restaurar. En los dos casos se quitan otra vez los
   * nombres conocidos y todo dato personal (`textoParaVoz`). D-A1 (EVAL-REV,
   * ): lleva voz solo si responde a una nota de voz del cliente o
   * ella pidió un audio (`razonDeVoz`); antes, una de cada `AGENTE_VOZ_CADA`.
   */
  /**
   * Propuesta (audio natural): el azar de la voz a una nota de voz del cliente (`razonDeVoz`, `probabilidadAudio`).
   * Inyectable: las pruebas lo fijan. Quien escribe ya no recibe voz al azar.
   */
  azarVoz: () => number = Math.random;

  private vozDelTurno(decision: Decision, base: string | null, trabajo: TrabajoTurno, contexto: ContextoAgente | null, preferencia: 'no' | 'si' | null = null): { texto: string | null; flags: string[] } | null {
    // `habla`: la voz del entorno y el interruptor «Responder con notas de voz» del CRM.
    if (!this.voz?.habla || !base) return null;
    // (C-07): «no me mandes audios» se respeta en toda la conversación. (F4): en la respuesta a una nota de voz
    // queda `voz:no`, que también calla el audio de la biblioteca (`audioPermitido`).
    if (preferencia === 'no') return decision.flags.includes(FLAG_NOTA_DE_VOZ) && !decision.flags.includes(FLAG_VOZ_NO) ? { texto: null, flags: [FLAG_VOZ_NO] } : null;
    const razon = razonDeVoz(
      { respuesta: decision.respuesta, escalar: decision.escalar, motivo: decision.motivo, flags: decision.flags, consentimiento: decision.consentimiento, siguienteConsentimiento: decision.siguiente.consentimiento },
      { forzar: preferencia === 'si', azar: this.azarVoz, probabilidadAudio: this.configuracion.voz?.probabilidadConAudio ?? 100 },
    );
    if (!razon) return null;
    const nombres = [trabajo.nombre, contexto?.persona.nombre, contexto?.referente];
    const texto = textoParaVoz(formatearMensaje(base), nombres);
    if (texto.length < 2) return null;
    // (propuesta): lo que se dice se reescribe para hablarse (sin formatos, frases cortas, números dichos, muletilla).
    const hablado = textoParaHablar(texto);
    if (hablado.length < 2) return null;
    // lo que el cliente leería y el audio no dice. Con una fecha o una hora (horarios ofrecidos, el
    // resumen de la cita), solo texto y `datos_agenda` (también calla la biblioteca). Con otro dato, el audio y, aparte, SOLO
    // esas frases en texto (el negocio: «que no se dupliquen texto y audio»; antes salía el texto completo).
    const fuera = fueraDeLaVoz(formatearMensaje(decision.respuesta ?? base), hablado, nombres);
    if (fuera.esencial) return { texto: null, flags: [FLAG_DATOS_AGENDA] };
    return { texto: hablado, flags: [...(razon === 'azar' ? [FLAG_VOZ_AZAR] : []), ...(fuera.frases.length ? [FLAG_VOZ_CON_TEXTO] : [])] };
  }

  /**
   * R3-A (`AGENTE_EXTRACCION=modelo`; C1 a C3 de -r1/diseno-r2.md): en un turno de la Agenda de
   * la IA (con horarios ofrecidos o un cupo apartado), el modelo lee los datos de este mensaje (`extraerDatosAgenda`), el
   * código los valida (`validarDatosAgenda`) y se unen con los ya recordados (`fusionarDatosAgenda`: un dato no se pierde
   * salvo corrección explícita). Lo validado va en la agenda del turno (`extraccionIa`, `datosRecordadosIa`) y los valores,
   * en la memoria volátil de 24 h (C3). Con «reglas», sin el modelo, o con la autorización rechazada (no se le
   * piden datos), o si el extractor no responde: la agenda tal cual (las reglas de hoy). Nunca lanza.
   */
  private async conExtraccionIa(
    cliente: PoolClient,
    trabajo: TrabajoTurno,
    agenda: EstadoAgenda | null,
    contexto: ContextoAgente,
    marcas: { rechazada: boolean },
  ): Promise<EstadoAgenda | null> {
    if (this.modoExtraccion !== 'modelo' || !this.modelo || !agenda?.enCurso || marcas.rechazada) return agenda;
    if (!agenda.reservaIa && !agenda.ofrecidasIa?.length) return agenda;
    const mensajes = trabajo.texto.split('\u2029').map((m) => m.trim()).filter(Boolean);
    if (!mensajes.length) return agenda;
    try {
      const hoy = enZonaNegocio(relojAgenda.ahora()).fecha;
      const catalogo = contexto.servicios.map((x) => x.nombre);
      const ofrecidas = agenda.ofrecidasIa ?? [];
      const recordados = (await this.historial?.datosAgendaRecordados(trabajo.conversacionId)) ?? null;
      // En vivo B: con el número ya dado y sin el tipo, la pregunta pendiente es el tipo; una respuesta corta
      // («cédula», «cc», «ti», «pasaporte»…) lo completa, la lea o no el extractor (y aunque no responda).
      const faltaElTipo = Boolean(agenda.reservaIa && recordados?.numeroDocumento && !recordados.tipoDocumento);
      const tipoSuelto = faltaElTipo ? tipoDocumentoSuelto(normalizar(trabajo.texto)) : null;
      const preguntaPendiente = preguntaPendienteDeLaAgenda(agenda.ultimaPregunta ?? null, faltaElTipo);
      // A2 (verificador R6b, C20): el extractor ve también lo que escribió en los turnos anteriores de esta agenda (la memoria
      // volátil de 24 h, con los valores). Cada valor sigue anclado a lo que ella escribió.
      const anteriores = (await this.historial?.mensajesAgendaRecordados?.(trabajo.conversacionId)) ?? [];
      const leidos = await extraerDatosAgenda(
        { mensajes, anteriores, preguntaPendiente, ofrecidas, catalogo, hoy },
        this.modelo,
        AbortSignal.timeout(PLAZO_EXTRACTOR_AGENDA_MS),
        // El tope del día se mira con la conexión de la transacción y lo gastado se anota fuera, sin esperar (extractor-agenda.ts).
        { db: this.db, dbLectura: cliente, esperarAnotacion: false, tokensDia: this.configuracion.llm.tokensDia, log: this.log },
      );
      // A2 (C20: «29» y el modelo «ningún campo»; C03: «ceduala 1018234567 y tengo 27» y el modelo solo la edad): lo que el
      // modelo no leyó y el código sí, con el mismo anclaje, completa lo del modelo (nunca lo cambia).
      const reglas = respaldoDeLasReglas(mensajes, preguntaPendiente);
      const base = leidos ?? (tipoSuelto || reglas.numeroDocumento || reglas.edad !== null ? EXTRACCION_VACIA : null);
      const numeroDocumento = base?.numeroDocumento ?? reglas.numeroDocumento;
      const extraidos = base
        ? {
            ...base,
            numeroDocumento,
            tipoDocumento: base.tipoDocumento ?? tipoSuelto ?? (reglas.numeroDocumento && numeroDocumento === reglas.numeroDocumento ? reglas.tipoDocumento : null),
            edad: base.edad ?? reglas.edad,
          }
        : null;
      if (!extraidos) return agenda;
      const validados = validarDatosAgenda(extraidos, hoy, { ofrecidas, catalogo });
      const unidos = fusionarDatosAgenda(recordados, validados, hoy, { catalogo });
      // En vivo A: ¿trajo este mensaje un dato nuevo y válido (un campo que no estaba en lo recordado)? Con él, la petición que
      // sigue no cuenta para el tope; sin él, lo recordado no es «aportó datos en este mensaje» (H-A de r4b).
      const avanceDatosIa = hayDatoNuevo(recordados, unidos);
      await this.historial?.recordarDatosAgenda(trabajo.conversacionId, unidos);
      // A2: sus mensajes de este turno, para el extractor de los siguientes.
      await this.historial?.recordarMensajesAgenda?.(trabajo.conversacionId, mensajes);
      // Solo qué campos y por qué se rechazó alguno; nunca los valores.
      const rechazados = validados.rechazados.map((r) => `${r.campo} (${r.motivo})`).join(', ');
      this.log.log(`Extractor de la agenda en ${trabajo.conversacionId}: ${camposDados(validados)}${rechazados ? `; no pasaron: ${rechazados}` : ''}.`);
      return { ...agenda, extraccionIa: validados, datosRecordadosIa: unidos, ...(avanceDatosIa ? { avanceDatosIa } : {}) };
    } catch (error) {
      this.log.warn(`Extractor de la agenda en ${trabajo.conversacionId}: sigue con las reglas (${String(error).slice(0, 120)}).`);
      return agenda;
    }
  }

  /** (fase 2): tras un 404 (el CRM aún no tiene la agenda de la IA), no se vuelve a preguntar hasta esta hora. */
  private agendaIaSinApiHasta = 0;
  /** (fase 2): lo último que dijo el calendario (`activa`) y cuándo; para la regla 6 de las instrucciones del modelo. */
  agendaIaActiva: { activa: boolean; en: number } | null = null;

  /**
   * (fase 2,.3): lo que dice el calendario de la IA para este paso de la agenda. `ia` `null`:
   * apagada (`agenda_apagada`), sin la API o si falló (con su flag para medir). Si eligió o pidió una hora: `validar` y,
   * si vale, `apartar` (idempotente por conversación + inicio: un reintento no aparta dos veces). Nunca lanza.
   *
   * las franjas desde el día que dijo (sin hora: ese día y los 7 siguientes, para alternativas
   * cercanas); si cambia de hora, aparta la nueva y LIBERA la anterior; con la reserva apartada y los datos de
   * completos (con este mensaje), `confirmar` (solo qué partes dio, nunca sus valores). Si la reserva ya no está apartada y
   * la misma hora sigue libre, la vuelve a apartar con una clave nueva y confirma en el mismo turno. Un fallo de
   * `confirmar` (también un 404) no apaga la agenda: la decisión pasa a una asesora (`agenda-asesora`).
   */
  private async consultarAgendaIa(
    trabajo: TrabajoTurno,
    agenda: EstadoAgenda | null,
    contexto: ContextoAgente,
    consentimiento: EstadoConversacion['consentimiento'] = 'aceptado',
  ): Promise<{ ia: ResultadoAgendaIa | null; flag: string | null }> {
    const crm = this.crm;
    if (!crm.agendaIaFranjas || Date.now() < this.agendaIaSinApiHasta) return { ia: null, flag: null };
    try {
      const ahora = relojAgenda.ahora();
      const plan = planAgendaIa(agenda, trabajo.texto, contexto.servicios, ahora);
      const franjas = await crm.agendaIaFranjas(plan.desde ? { desde: plan.desde, dias: DIAS_AGENDA_IA_DESDE_DIA } : { dias: DIAS_AGENDA_IA });
      this.agendaIaActiva = { activa: franjas.activa, en: Date.now() };
      if (!franjas.activa) return { ia: null, flag: FLAG_AGENDA_IA_APAGADA };
      const ia: ResultadoAgendaIa = { franjas: franjas.franjas, pedida: null };
      const anterior = agenda?.reservaIa ?? null;
      // si dijo otro día (sin hora), se le ofrecen sus franjas y no se confirma la de antes.
      // tampoco si después de apartar se le ofrecieron otras franjas y este mensaje no eligió ninguna.
      let vigente = plan.desde || (anterior && agenda?.ofrecidasIa?.length && !plan.inicio) ? null : anterior;
      if (plan.inicio && crm.agendaIaValidar) {
        const validar = await crm.agendaIaValidar({ inicio: plan.inicio });
        let apartar: RespuestaApartarAgendaIa | null = null;
        if (validar.valida && crm.agendaIaApartar) apartar = await this.apartarIa(trabajo, contexto, agenda, plan.inicio, plan.servicio);
        ia.pedida = { inicio: plan.inicio, validar, apartar };
        if (apartar?.ok && cupoApartado(apartar)) {
          vigente = { id: apartar.reservaId, inicio: apartar.inicio };
          // Cambió de hora: la nueva ya está apartada; se suelta la anterior (si no se puede, caduca sola).
          if (anterior && anterior.id !== apartar.reservaId && crm.agendaIaLiberar) {
            try {
              await crm.agendaIaLiberar({ reservaId: anterior.id });
              ia.liberada = anterior.id;
            } catch (error) {
              this.log.warn(`No se pudo liberar la reserva anterior en ${trabajo.conversacionId}; caducará sola: ${String(error).slice(0, 160)}`);
            }
          }
        } else {
          // No se pudo la nueva: no se confirma la anterior en este turno (quería otra hora).
          vigente = null;
        }
      }
      const sinPedir = consentimiento === 'rechazado';
      // `completos` ya exige el «sí» corto al resumen de ESTA reserva en el turno anterior, sin día
      // ni hora nuevos y sin que la cita sea para otra persona (planAgendaIa). Además, la vigente es la del resumen.
      const delResumen = Boolean(vigente && agenda?.pideConfirmarIa && mismoInstante(agenda.pideConfirmarIa, vigente.inicio));
      if (this.agendaIaConfirma() && vigente && delResumen && plan.completos && !sinPedir && crm.agendaIaConfirmar) {
        const confirmada = await this.confirmarIa(trabajo, contexto, agenda, vigente, plan.partes, plan.servicio);
        ia.confirmar = confirmada.confirmar;
        if (confirmada.pedida) ia.pedida = confirmada.pedida;
      }
      return { ia, flag: null };
    } catch (error) {
      if (error instanceof ErrorDependencia && error.estado === 404) this.agendaIaSinApiHasta = Date.now() + 10 * 60_000;
      this.log.warn(`Agenda de la IA sin respuesta en ${trabajo.conversacionId}; sigue como apagada: ${String(error).slice(0, 160)}`);
      return { ia: null, flag: FLAG_ERROR_AGENDA_IA };
    }
  }

  /**
   * `apartar` con la clave de la conversación y la hora; con `intento` > 1 si esa hora ya se apartó antes en la
   * conversación (la clave de antes devolvería la reserva liberada). Si aun así vuelve una reserva que ya no ocupa cupo
   *, un intento más. Lanza si el CRM falla (como antes).
   */
  private async apartarIa(trabajo: TrabajoTurno, contexto: ContextoAgente, agenda: EstadoAgenda | null, inicio: string, servicio: string | null, extra = 0): Promise<RespuestaApartarAgendaIa> {
    const crm = this.crm;
    const previos = (agenda?.apartadasIa ?? []).filter((x) => mismoInstante(x, inicio)).length;
    const pedir = (intento: number) =>
      crm.agendaIaApartar!({
        inicio,
        conversacionId: trabajo.conversacionId,
        servicio,
        idempotencia: claveApartar(trabajo.conversacionId, inicio, intento),
        leadId: contexto.persona.tipo === 'lead' ? contexto.persona.id : null,
        clienteId: contexto.persona.tipo === 'cliente' ? contexto.persona.id : null,
      });
    const intento = 1 + previos + extra;
    const primera = await pedir(intento);
    if (primera.ok && !cupoApartado(primera)) return pedir(intento + 1);
    return primera;
  }

  /**
   * `confirmar` (plazo de 4 s, como las demás llamadas del calendario). Nunca lanza: `respuesta: null` si falla, si
   * vence el plazo o si el CRM aún no tiene la ruta (404; la agenda NO se da por apagada). Con `no_apartada` y la misma
   * hora primera en las alternativas, la aparta otra vez con una clave nueva y confirma (la nueva va en `pedida`).
   */
  private async confirmarIa(
    trabajo: TrabajoTurno,
    contexto: ContextoAgente,
    agenda: EstadoAgenda | null,
    reserva: { id: string; inicio: string },
    partes: ParteDelPerfilAgendaIa[],
    servicio: string | null,
  ): Promise<{ confirmar: NonNullable<ResultadoAgendaIa['confirmar']>; pedida?: ResultadoAgendaIa['pedida'] }> {
    const crm = this.crm;
    // confirmar es irreversible (cita-agendada, hash a Meta, ficha). Si la conversación ya
    // no es del bot (el corte, una persona la tomó o le puso ia-apagada), no se confirma: la decisión pasa a una asesora.
    try {
      // la relectura falla cerrado aquí (si Chatwoot no responde, no se confirma) y una persona
      // asignada (aunque siga en pending) también impide confirmar.
      const leido = await this.chatwoot.conversacion(trabajo.conversacionId);
      const razon = motivoParaNoEnviar(leido, trabajo.mensajeId, this.configuracion.chatwoot.usuariosTecnicos ?? [], trabajo.asignadoAlLlegar);
      const asignadaAPersona = Boolean(leido.asignada && leido.asignada.tipo !== 'AgentBot' && !(this.configuracion.chatwoot.usuariosTecnicos ?? []).includes(String(leido.asignada.id)));
      if ((await this.corteActivo(trabajo)) || razon || asignadaAPersona) {
        this.log.warn(`La conversación ${trabajo.conversacionId} ya no es del bot (o hay corte): no se confirma la reserva de la IA.`);
        return { confirmar: { reservaId: reserva.id, inicio: reserva.inicio, respuesta: null } };
      }
    } catch (error) {
      this.log.warn(`No se pudo comprobar si ${trabajo.conversacionId} sigue con el bot; no se confirma: ${String(error).slice(0, 160)}`);
      return { confirmar: { reservaId: reserva.id, inicio: reserva.inicio, respuesta: null } };
    }
    const pedir = async (r: { id: string; inicio: string }): Promise<RespuestaConfirmarAgendaIa | null> => {
      try {
        return await crm.agendaIaConfirmar!({ reservaId: r.id, conversacionId: trabajo.conversacionId, perfil: partes });
      } catch (error) {
        this.log.warn(`No se pudo confirmar la reserva de la IA en ${trabajo.conversacionId}; pasa a una asesora: ${String(error).slice(0, 160)}`);
        return null;
      }
    };
    const respuesta = await pedir(reserva);
    // E2E del seguimiento (S1): solo una reserva LIBERADA (caducó o la soltó el agente) se vuelve a apartar a la misma hora; una
    // que una persona rechazó o escaló, nunca.
    const misma =
      respuesta && !respuesta.ok && respuesta.motivo === 'no_apartada' && (respuesta.estado === 'liberada' || respuesta.estado === null) && mismoInstante(respuesta.alternativas[0]?.inicio, reserva.inicio);
    if (misma && crm.agendaIaApartar) {
      try {
        // Otro intento de la misma hora: la reserva de un turno anterior ya cuenta en `apartadasIa`; la de este turno, no.
        const apartar = await this.apartarIa(trabajo, contexto, agenda, reserva.inicio, servicio, reserva.id === agenda?.reservaIa?.id ? 0 : 1);
        if (apartar.ok && cupoApartado(apartar)) {
          const nueva = { id: apartar.reservaId, inicio: apartar.inicio };
          return { confirmar: { reservaId: nueva.id, inicio: nueva.inicio, respuesta: await pedir(nueva) }, pedida: { inicio: reserva.inicio, validar: null, apartar } };
        }
      } catch (error) {
        this.log.warn(`No se pudo volver a apartar la hora en ${trabajo.conversacionId}: ${String(error).slice(0, 160)}`);
      }
    }
    return { confirmar: { reservaId: reserva.id, inicio: reserva.inicio, respuesta } };
  }

  /** el idioma de la conversación por sus turnos (el último `idioma:`), `es` si no hay. Nunca lanza. */
  private async idiomaConversacion(cliente: PoolClient, conversacionId: string, turnoId: string): Promise<'es' | 'en'> {
    try {
      const filas = await cliente.query<{ flags: string[] | null }>(
        `SELECT flags FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND (flags ? '${FLAG_IDIOMA_EN}' OR flags ? '${FLAG_IDIOMA_ES}')
         ORDER BY recibido_en DESC, chatwoot_mensaje_id DESC LIMIT 1`,
        [conversacionId, turnoId],
      );
      return idiomaDeLaConversacion(filas.rows) ?? 'es';
    } catch (error) {
      this.log.warn(`Sin el idioma de ${conversacionId}: ${String(error).slice(0, 160)}`);
      return 'es';
    }
  }

  /**
   * (punto 9): la oferta directa tras una marca «agendar» del modelo. Solo con la Agenda de la IA encendida, con
   * el cerebro, en una conversación ya identificada (no el primer mensaje: lleva el saludo y el aviso de datos), sin
   * traspaso, y si el turno no era ya un paso de la agenda. Lee las franjas (no aparta nada) y arma la oferta
   * con `pasoDeAgenda` (el día y la parte del día que haya dicho). Nunca lanza: si algo falla, lo del modelo.
   */
  private async conOfertaDirectaIa(trabajo: TrabajoTurno, p: { decision: Decision; agenda?: EstadoAgenda | null; actual: EstadoConversacion; contexto: ContextoAgente }, aplicada: Decision): Promise<Decision> {
    const crm = this.crm;
    if (
      aplicada.escalar ||
      aplicada.motivo !== 'agendar' ||
      p.agenda === undefined ||
      !p.actual.identificada ||
      p.decision.flags.includes(FLAG_AGENDA) ||
      ofrecidasDeFlags(aplicada.flags).length > 0 ||
      aplicada.flags.some((f) => f === FLAG_OTRA_PERSONA) ||
      p.agenda?.reservaIa ||
      !crm.agendaIaFranjas ||
      // Con el calendario apagado hace menos de 10 min, ni se pregunta (la respuesta `activa` del calendario lo decide).
      (this.agendaIaActiva?.activa === false && Date.now() - this.agendaIaActiva.en < 10 * 60_000) ||
      !this.iaEnHorario() ||
      Date.now() < this.agendaIaSinApiHasta
    ) {
      return aplicada;
    }
    try {
      const franjas = await crm.agendaIaFranjas({ dias: DIAS_AGENDA_IA });
      this.agendaIaActiva = { activa: franjas.activa, en: Date.now() };
      if (!franjas.activa || !franjas.franjas.length) return aplicada;
      const salida = pasoDeAgenda(null, trabajo.texto, p.contexto.servicios, { agendaIa: { franjas: franjas.franjas, pedida: null }, perfilIa: true, ahora: relojAgenda.ahora() });
      if (!salida.texto || !ofrecidasDeFlags(salida.flags).length) return aplicada;
      // Lo que respondió el modelo, sin su pregunta final (la oferta trae la suya) ni la entrada repetida de la oferta.
      // R4c: con el separador único (antes uno propio que partía en «p. m.» tras «12:00»).
      // P1 (C06, conv. 611): sin lo que el modelo cuente de la cita (la oferta es del código) y, si trajo sus datos, el
      // agradecimiento de C03.
      const cuerpo = cuerpoDeLaOfertaDirecta(aplicada.respuesta ?? '', trabajo.texto, salida.flags);
      const oferta = cuerpo ? salida.texto.replace(/^¡Con gusto te ayudo a agendar tu asesoría! /u, '') : salida.texto;
      const flags = [
        ...aplicada.flags.filter((f) => f !== FLAG_AGENDA_D196 && !f.startsWith(PREFIJO_PREGUNTA_AGENDA)),
        ...salida.flags.filter((f) => !aplicada.flags.includes(f)),
        'agenda_ia:oferta_directa',
      ];
      return { ...aplicada, respuesta: formatearMensaje([cuerpo, oferta].filter(Boolean).join('\n\n')), marca: true, motivo: 'agendar', flags };
    } catch (error) {
      this.log.warn(`Sin la oferta directa de la Agenda de la IA en ${trabajo.conversacionId}: ${String(error).slice(0, 160)}`);
      return aplicada;
    }
  }

  /**
   * si no se sabe (o hace más de 10 min) si la Agenda de la IA está encendida, se pregunta al CRM (un día de franjas,
   * plazo de 3 s). Falla abierto: sin respuesta, queda como estaba.
   */
  private async refrescarEstadoAgendaIa(): Promise<void> {
    const crm = this.crm;
    if (!crm.agendaIaFranjas || Date.now() < this.agendaIaSinApiHasta) return;
    if (this.agendaIaActiva && Date.now() - this.agendaIaActiva.en < 10 * 60_000) return;
    try {
      const franjas = await Promise.race([
        crm.agendaIaFranjas({ dias: 1 }),
        new Promise<never>((_, rechazar) => setTimeout(() => rechazar(new Error('plazo')), 3_000)),
      ]);
      this.agendaIaActiva = { activa: franjas.activa, en: Date.now() };
    } catch {
      // Sin respuesta: la regla 6 queda como estaba.
    }
  }

  /**
   *: ¿está encendida la Agenda de la IA? Lo pregunta al calendario en este turno (un día de
   * franjas, plazo de las llamadas del calendario). Nunca lanza: si falla o no hay calendario, `false` (la marca, visible).
   */
  private async calendarioEncendido(trabajo: TrabajoTurno): Promise<boolean> {
    const crm = this.crm;
    if (!crm.agendaIaFranjas || Date.now() < this.agendaIaSinApiHasta) return false;
    try {
      const r = await crm.agendaIaFranjas({ dias: 1 });
      this.agendaIaActiva = { activa: r.activa, en: Date.now() };
      return r.activa;
    } catch (error) {
      this.log.warn(`Agenda de la IA sin respuesta al marcar «agendar» en ${trabajo.conversacionId}; la marca queda visible: ${String(error).slice(0, 160)}`);
      return false;
    }
  }

  /** (fase 2): ¿dijo el calendario hace menos de 10 minutos que está encendido? (Regla 6 de las instrucciones.) */
  private agendaIaVigente(): boolean {
    return this.agendaIaActiva?.activa === true && Date.now() - this.agendaIaActiva.en < 10 * 60_000;
  }

  /**
   * la preferencia de audio de la conversación (este mensaje primero; si no dice nada, la de
   * sus turnos: `voz:no` manda hasta un `voz:si`; un `voz:si` vale hasta que sale una nota de voz). Nunca lanza.
   */
  /**
   * IA28: si la última respuesta enviada en esta conversación salió solo en audio (`solo_audio`), su texto (del historial
   * del modelo, con el nombre que se conoce). `null` si no. Nunca lanza.
   */
  private async textoDelUltimoAudio(cliente: PoolClient, conversacionId: string, turnoId: string, nombre: string | null): Promise<string | null> {
    try {
      const ultimo = await cliente.query<{ flags: string[] | null }>(
        `SELECT flags FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND estado IN ('enviado', 'escalado') AND respuesta_chatwoot_id IS NOT NULL
         ORDER BY chatwoot_mensaje_id DESC LIMIT 1`,
        [conversacionId, turnoId],
      );
      if (!(ultimo.rows[0]?.flags ?? []).includes(PASO_SOLO_AUDIO)) return null;
      // (F4): `textoParaReenviar` (antes `ultimaRespuestaDelHistorial`, que daba por vacía la respuesta que empieza
      // por el nombre: «[NOMBRE], estamos en…»).
      const enviados = (await this.agenteLlm.textosEnviados?.(conversacionId)) ?? [];
      return textoParaReenviar(enviados.at(-1), nombre && !/^\[/.test(nombre) ? nombre : null);
    } catch (error) {
      this.log.warn(`No se pudo leer la última respuesta en audio de ${conversacionId}: ${String(error).slice(0, 160)}`);
      return null;
    }
  }

  private async preferenciaVoz(cliente: PoolClient, conversacionId: string, turnoId: string, texto: string): Promise<'no' | 'si' | null> {
    const ahora = preferenciaDeAudio(normalizar(texto));
    if (ahora) return ahora;
    try {
      const filas = await cliente.query<{ flags: string[] | null }>(
        `SELECT flags FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2
           AND (flags ? '${FLAG_VOZ_NO}' OR flags ? '${FLAG_VOZ_SI}' OR flags ? '${PASO_VOZ_ENVIADA}')
         ORDER BY recibido_en DESC, chatwoot_mensaje_id DESC LIMIT 40`,
        [conversacionId, turnoId],
      );
      return preferenciaDeLaConversacion(filas.rows, PASO_VOZ_ENVIADA);
    } catch (error) {
      this.log.warn(`Sin la preferencia de audio de ${conversacionId}: ${String(error).slice(0, 160)}`);
      return null;
    }
  }

  /**
   * Chatwoot resolvió la conversación o la devolvió a «pending»: vuelve a ser
   * del bot. Sin esto, una conversación escalada una vez quedaría muda para
   * el agente para siempre.
   */
  async devolverAlBot(conversacionId: string, resuelta = false): Promise<void> {
    // con la hora de la devolución, para que la ráfaga de antes no vuelva a avisar. 
    // solo cuando una PERSONA la resolvió; el paso a «pending» con que Chatwoot reabre una conversación
    // al llegar un mensaje nuevo no mueve la hora (si no, se perdía el mensaje que la reabrió).
    await this.db.query(
      `UPDATE conversaciones SET estado = 'bot', motivo_escalado = NULL,
         devuelta_al_bot_en = CASE WHEN $2::boolean THEN now() ELSE devuelta_al_bot_en END, actualizada_en = now()
       WHERE chatwoot_conversacion_id = $1`,
      [conversacionId, resuelta],
    );
  }


  /**
   * El cliente reabrió una conversación resuelta (Chatwoot la dejó en `pending` con la asignación de antes): vuelve al
   * bot y, según `accionAlReabrir`, sin la asesora de antes o, con la IA apagada en ese chat, abierta para una persona.
   * Devuelve lo que hizo. Si Chatwoot falla, lanza (el webhook responde error y Chatwoot lo registra).
   */
  async reabiertaPorElCliente(r: { conversacionId: string; persona: string | null; iaApagada: boolean }): Promise<AccionAlReabrir> {
    await this.devolverAlBot(r.conversacionId, false);
    const accion = accionAlReabrir(r, this.configuracion.chatwoot.usuariosTecnicos ?? []);
    if (accion === 'abrir') await this.chatwoot.abrir(r.conversacionId);
    else if (accion === 'desasignar') {
      if (!this.chatwoot.desasignar) return 'nada';
      await this.chatwoot.desasignar(r.conversacionId);
    }
    return accion;
  }

  /**
   * ¿ya se le ofreció en esta conversación la ayuda del agente
   * en vez de una persona (flag FLAG_PERSONA_OFRECIDA de un turno anterior) y fue
   * lo último que respondió? Como `pc:` y el contenido sexual, se mira en las trazas.
   * Solo cuenta un ofrecimiento que llegó a enviarse (A10): si su envío falló, se ofrece otra vez.
   */
  private async ofrecimientoPersona(cliente: PoolClient, conversacionId: string, turnoId: string): Promise<{ ofrecerAntesDePasar: boolean; personaRecienOfrecida: boolean }> {
    const filas = await cliente.query<{ ofrecida: boolean; ultima: boolean | null }>(
      `SELECT EXISTS (SELECT 1 FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND estado = 'enviado' AND flags ? '${FLAG_PERSONA_OFRECIDA}') AS ofrecida,
              (SELECT flags ? '${FLAG_PERSONA_OFRECIDA}' FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND estado IN ('enviado', 'enviando')
               ORDER BY recibido_en DESC LIMIT 1) AS ultima`,
      [conversacionId, turnoId],
    );
    const fila = filas.rows[0];
    return { ofrecerAntesDePasar: !fila?.ofrecida, personaRecienOfrecida: fila?.ultima === true };
  }

  /**
   * (V-08): ¿la misma persona del CRM tuvo otra conversación identificada en los últimos
   * DIAS_CONTACTO_CONOCIDO días? El agente no guarda el contacto de Chatwoot, pero sí `persona_id` (sql/001).
   */
  private async contactoConocido(cliente: PoolClient, conversacionId: string, persona: ContextoAgente['persona']): Promise<boolean> {
    const filas = await cliente.query(
      `SELECT 1 FROM conversaciones WHERE persona_id::text = $1 AND persona_tipo = $2 AND chatwoot_conversacion_id <> $3 AND identificada
         AND actualizada_en > now() - make_interval(days => $4::int) LIMIT 1`,
      [persona.id, persona.tipo, conversacionId, DIAS_CONTACTO_CONOCIDO],
    );
    return filas.rows.length > 0;
  }

  /**
   * (V-08, B-6): los servicios de interés ya anotados en los turnos de esta conversación
   * (flags `interes:`), en el orden en que aparecieron. Nunca lanza: sin ellos, solo los de este turno.
   */
  private async interesAnterior(cliente: PoolClient, conversacionId: string, turnoId: string): Promise<string[]> {
    try {
      const filas = await cliente.query<{ flags: string[] | null }>(
        `SELECT flags FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND flags::text LIKE '%${PREFIJO_INTERES}%' ORDER BY recibido_en LIMIT 40`,
        [conversacionId, turnoId],
      );
      return filas.rows.flatMap((f) => (f.flags ?? []).filter((x) => x.startsWith(PREFIJO_INTERES)).map((x) => x.slice(PREFIJO_INTERES.length)));
    } catch (error) {
      this.log.warn(`Sin los servicios de interés anteriores de ${conversacionId}: ${String(error).slice(0, 160)}`);
      return [];
    }
  }

  /**
   * PIPELINE-AUTO: los flags de los turnos anteriores de la conversación, del más viejo al más nuevo, para
   * `pasoAgendaDe`. Los mismos estados que la agenda (`estadoAgenda`); los últimos TURNOS_PASO_AGENDA. Nunca lanza: sin
   * ellos, el paso sale solo de este turno (y Chatwoot conserva el anterior, porque el atributo va con `merge`).
   */
  /**
   * Sandbox (casos 07 y 08): ¿un turno anterior de la conversación ya llevó la identificación? La
   * marca la pone `conIdentificacionDelPrimero` (motor o cierre de la redacción) o el cerebro (`cerebro:identificacion`). Un
   * turno omitido (su respuesta no salió) no cuenta. Si no se puede leer, `false`: se identifica de nuevo (nunca falta).
   */
  private async identificacionYaDicha(cliente: PoolClient, conversacionId: string, turnoId: string): Promise<boolean> {
    try {
      const filas = await cliente.query(
        `SELECT 1 FROM turnos
          WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND estado IN ('decidido', 'redactando', 'enviando', 'enviado', 'escalado')
            AND (flags ? $3 OR flags ? $4)
          LIMIT 1`,
        [conversacionId, turnoId, FLAG_IDENTIFICACION, FLAG_IDENTIFICACION_CEREBRO],
      );
      return filas.rows.length > 0;
    } catch (error) {
      this.log.warn(`Sin los turnos anteriores de ${conversacionId} para la identificación: ${String(error).slice(0, 160)}`);
      return false;
    }
  }

  private async flagsAnteriores(cliente: PoolClient, conversacionId: string, turnoId: string): Promise<(string[] | null)[]> {
    try {
      const filas = await cliente.query<{ flags: string[] | null }>(
        `SELECT flags FROM (
           SELECT flags, recibido_en, chatwoot_mensaje_id FROM turnos
            WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND estado IN ('decidido', 'redactando', 'enviando', 'enviado', 'escalado')
            ORDER BY recibido_en DESC, chatwoot_mensaje_id DESC LIMIT ${TURNOS_PASO_AGENDA}
         ) t ORDER BY recibido_en, chatwoot_mensaje_id`,
        [conversacionId, turnoId],
      );
      return filas.rows.map((f) => f.flags);
    } catch (error) {
      this.log.warn(`Sin los turnos anteriores de ${conversacionId} para el paso de la agenda: ${String(error).slice(0, 160)}`);
      return [];
    }
  }

  /** (V-08): lo dicho para agendar en esta conversación (flags `agenda:` de sus turnos recientes). */
  private async estadoAgenda(
    cliente: PoolClient,
    conversacionId: string,
    turnoId: string,
    ultimaAsesoraId: number | null = null,
    sinHistorial = false,
    /** (F-03), cableado: aquí se anota si la última agenda de la conversación terminó con la cita CONFIRMADA por la IA. */
    salida: { citaConfirmada?: boolean; citaInicio?: string } = {},
  ): Promise<EstadoAgenda | null> {
    const leer = async (horas: number) =>
      (
        await cliente.query<{ flags: string[] | null }>(
          `SELECT flags FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2
             AND estado IN ('decidido', 'redactando', 'enviando', 'enviado', 'escalado')
             AND recibido_en > now() - make_interval(hours => $3::int)
           ORDER BY recibido_en DESC, chatwoot_mensaje_id DESC LIMIT 40`,
          [conversacionId, turnoId, horas],
        )
      ).rows;
    const filas = await leer(HORAS_AGENDA_VIGENTE);
    // (F-02): si la última respuesta no pidió datos pero otra de la agenda sí, ¿fue en las últimas
    // HORAS_AGENDA_EN_CURSO horas? (La misma consulta con esa ventana: solo cuando hace falta.)
    const ultima = filas[0]?.flags ?? [];
    const mirar = filas.length > 0 && !ultima.includes(FLAG_AGENDA_EN_CURSO) && filas.some((f) => (f.flags ?? []).includes(FLAG_AGENDA_EN_CURSO));
    // si la agenda pasó a una asesora por datos incompletos con la reserva apartada, ¿la devolvieron a la IA después?
    const retomadaTrasSinDatos = await this.retomadaTrasSinDatos(cliente, conversacionId, turnoId, filas);
    // Retomada, la ventana de HORAS_AGENDA_EN_CURSO no aplica: la devolvió una persona y la reserva sigue apartada.
    // (F-06), cableado: la memoria `agenda:nat=…` solo de los turnos de las últimas HORAS_MEMORIA_CONVERSACION horas,
    // el mismo horizonte que el historial del modelo (24 h): antes valía 72 h y decía «ya se dijo» lo que el modelo ya no veía.
    const conMemoria = filas.some((f) => (f.flags ?? []).some((x) => x.startsWith(PREFIJO_MEMORIA)));
    const recientes = (mirar && !retomadaTrasSinDatos) || conMemoria ? await leer(HORAS_MEMORIA_CONVERSACION) : undefined;
    const estado = agendaDeTurnos(filas, mirar && !retomadaTrasSinDatos ? recientes : undefined, { retomadaTrasSinDatos, ...(conMemoria ? { memoriaDe: recientes ?? [] } : {}) });
    const ultimoCorte = filas.find((f) => (f.flags ?? []).includes(FLAG_AGENDA_COMPLETA) || (f.flags ?? []).includes(FLAG_AGENDA_TRASPASADA));
    salida.citaConfirmada = Boolean(ultimoCorte?.flags?.includes(FLAG_IA_CONFIRMADA));
    // R3-K (H4): y cuándo es esa cita (la marca `agenda_ia:inicio=` del turno que la confirmó), para la guarda de la cita inventada.
    const inicioConfirmado = salida.citaConfirmada ? ultimoCorte?.flags?.find((f) => f.startsWith(PREFIJO_INICIO))?.slice(PREFIJO_INICIO.length) : undefined;
    if (inicioConfirmado) salida.citaInicio = inicioConfirmado;
    // el «sí» solo confirma si el resumen fue de verdad lo último: el último turno de la
    // conversación también entre los omitidos, inciertos o fallidos; posterior a la devolución al bot; y sin que una
    // persona del equipo le escribiera después. Si no, el resumen se vuelve a enviar.
    // con el token de lectura y el historial de Chatwoot ilegible (error o plazo), no se sabe si
    // una persona escribió después: no se confirma (se reenvía el resumen; flag agenda_ia:sin_historial en la decisión).
    if (estado?.pideConfirmarIa && sinHistorial) return { ...estado, pideConfirmarIa: null, sinHistorialIa: true };
    if (estado?.pideConfirmarIa && !(await this.resumenEsLoUltimo(cliente, conversacionId, turnoId, ultimaAsesoraId))) return { ...estado, pideConfirmarIa: null };
    return estado;
  }

  /**
   * el primer turno que corta la agenda (del más nuevo al más viejo) es el paso a una asesora por datos
   * incompletos con la reserva apartada (`esTraspasoSinDatosConReserva`) y una PERSONA devolvió la conversación a la IA
   * después (`devuelta_al_bot_en`, que solo mueve quien la resuelve). Falla cerrado: si no se puede saber, `false` (como
   * antes: la agenda no se retoma).
   */
  private async retomadaTrasSinDatos(cliente: PoolClient, conversacionId: string, turnoId: string, filas: readonly { flags: string[] | null }[]): Promise<boolean> {
    const corte = filas.find((f) => (f.flags ?? []).includes(FLAG_AGENDA_COMPLETA) || (f.flags ?? []).includes(FLAG_AGENDA_TRASPASADA));
    if (!corte || !esTraspasoSinDatosConReserva(corte.flags ?? [])) return false;
    try {
      const r = await cliente.query<{ retomada: boolean | null }>(
        `SELECT (c.devuelta_al_bot_en IS NOT NULL AND c.devuelta_al_bot_en > t.recibido_en) AS retomada FROM conversaciones c
           JOIN LATERAL (SELECT recibido_en FROM turnos WHERE chatwoot_conversacion_id = c.chatwoot_conversacion_id AND id <> $2
                          AND flags ? '${FLAG_AGENDA_TRASPASADA}' ORDER BY recibido_en DESC LIMIT 1) t ON true
          WHERE c.chatwoot_conversacion_id = $1`,
        [conversacionId, turnoId],
      );
      return r.rows[0]?.retomada === true;
    } catch (error) {
      this.log.warn(`Sin saber si ${conversacionId} volvió a la IA tras la asesora; la agenda no se retoma: ${String(error).slice(0, 160)}`);
      return false;
    }
  }

  /**
   * ¿el último turno de la conversación (también omitido, incierto o fallido) es el del resumen
   * (lleva `agenda_ia:pide_confirmar=`), es posterior a la devolución al bot y ninguna persona del equipo escribió después
   * (ids de Chatwoot)? Falla cerrado: si no se puede saber, `false` (se vuelve a enviar el resumen, nunca se confirma).
   */
  private async resumenEsLoUltimo(cliente: PoolClient, conversacionId: string, turnoId: string, ultimaAsesoraId: number | null): Promise<boolean> {
    try {
      const r = await cliente.query<{ flags: string[] | null; recibido_en: Date | string | null; mensaje: string | number | null; devuelta: Date | string | null }>(
        `SELECT t.flags, t.recibido_en, t.chatwoot_mensaje_id AS mensaje, c.devuelta_al_bot_en AS devuelta FROM conversaciones c
           LEFT JOIN LATERAL (SELECT flags, recibido_en, chatwoot_mensaje_id FROM turnos
                               WHERE chatwoot_conversacion_id = c.chatwoot_conversacion_id AND id <> $2
                               ORDER BY recibido_en DESC, chatwoot_mensaje_id DESC LIMIT 1) t ON true
          WHERE c.chatwoot_conversacion_id = $1`,
        [conversacionId, turnoId],
      );
      const fila = r.rows[0];
      if (!fila || !(fila.flags ?? []).some((f) => String(f).startsWith(PREFIJO_PIDE_CONFIRMAR))) return false;
      const resumenMs = momentoMs(fila.recibido_en);
      const devueltaMs = momentoMs(fila.devuelta);
      if (devueltaMs !== null && resumenMs !== null && resumenMs <= devueltaMs) return false;
      // Los ids de Chatwoot crecen: una persona escribió después si su mensaje es posterior al del cliente del resumen.
      const delResumen = Number(fila.mensaje ?? 0);
      return ultimaAsesoraId === null || !delResumen || ultimaAsesoraId < delResumen;
    } catch (error) {
      this.log.warn(`Sin comprobar si el resumen es lo último en ${conversacionId}; no se confirma: ${String(error).slice(0, 160)}`);
      return false;
    }
  }

  private async decidirEnTransaccion(
    cliente: PoolClient,
    proceso: ProcesoTurno,
  ): Promise<{ final: ResultadoTurno } | { turno: FilaTurno } | { redactar: PorRedactar } | { infoModelo: InfoModeloPorRedactar } | { esperar: string; ms?: number; rafaga?: boolean } | { reanudar: TurnoPorReanudar }> {
    // con la bandeja de Chatwoot (el webhook la trae), para que el seguimiento filtre por ella en el SQL.
    const bandeja = /^\d+$/.test(String(proceso.trabajo.inboxId ?? '')) ? String(proceso.trabajo.inboxId) : null;
    await cliente.query(
      `INSERT INTO conversaciones (chatwoot_conversacion_id, inbox_id) VALUES ($1, $2::bigint) ON CONFLICT (chatwoot_conversacion_id) DO UPDATE SET inbox_id = EXCLUDED.inbox_id WHERE EXCLUDED.inbox_id IS NOT NULL AND conversaciones.inbox_id IS DISTINCT FROM EXCLUDED.inbox_id`,
      [proceso.trabajo.conversacionId, bandeja],
    );
    const conversacion = await cliente.query<{
      consentimiento: EstadoConversacion['consentimiento'];
      identificada: boolean;
      insistencias_precio: number;
      estado: EstadoConversacion['estado'];
      devuelta_al_bot_en: Date | string | null;
      actualizada_en: Date | string | null;
      /** por qué está escalada (MOTIVO_FUERA_DE_HORARIO: la pasó al equipo el horario de la IA). */
      motivo_escalado?: string | null;
      /** ANUNCIO (sql/009): el anuncio de origen (`null`: ninguno conocido) y si ya se buscó en Chatwoot. */
      anuncio?: unknown;
      anuncio_buscado?: boolean | null;
    }>(
      `SELECT consentimiento, identificada, insistencias_precio, estado, devuelta_al_bot_en, actualizada_en, motivo_escalado, anuncio, anuncio_buscado FROM conversaciones WHERE chatwoot_conversacion_id = $1 FOR UPDATE`,
      [proceso.trabajo.conversacionId],
    );
    const fila = conversacion.rows[0];
    if (!fila) throw new Error(`la conversación ${proceso.trabajo.conversacionId} no existe tras crearla`);
    // ANUNCIO (conv 816): el referral solo viene en el primer mensaje y, con la espera de la ráfaga, ese
    // mensaje puede no ser el que responde (en la 816, el 7134 se agrupó y respondió el 7135). Se guarda aquí, antes de
    // la ráfaga, en la misma transacción: el turno que responda lo lee de la conversación. Solo si no había otro: manda
    // el PRIMER anuncio que tocó, como la atribución del CRM (primer toque) [: primer o último anuncio que
    // tocó; por defecto, el primero].
    let anuncio = leerAnuncioGuardado(fila.anuncio);
    const anuncioDelMensaje = anuncio ? null : leerAnuncioGuardado(proceso.trabajo.anuncio);
    if (anuncioDelMensaje) {
      await cliente.query(`UPDATE conversaciones SET anuncio = $2::jsonb, anuncio_buscado = true WHERE chatwoot_conversacion_id = $1 AND anuncio IS NULL`, [
        proceso.trabajo.conversacionId,
        JSON.stringify(anuncioDelMensaje),
      ]);
      anuncio = anuncioDelMensaje;
    }
    const actual: EstadoConversacion = {
      consentimiento: fila.consentimiento,
      identificada: fila.identificada,
      insistenciasPrecio: fila.insistencias_precio,
      estado: fila.estado,
    };
    // lo que el cliente escribió antes de que una persona devolviera la conversación al bot no cuenta en la ráfaga.
    const devueltaMs = momentoMs(fila.devuelta_al_bot_en);

    // AGN con la espera encendida, el mensaje entra en la ráfaga de la conversación (con la fila ya bloqueada):
    // espera el silencio, lo responde otro más nuevo, se cancela, o se dispara y el turno sigue con TODA la ráfaga.
    if (proceso.espera) {
      const enRafagaPaso = await this.pasoDeRafaga(cliente, proceso, fila);
      if (enRafagaPaso) return enRafagaPaso;
    }
    const trabajo = proceso.trabajo;

    let turnoId: string = randomUUID();
    const insertado = await cliente.query<{ id: string }>(
      `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado)
       VALUES ($1, $2, $3, 'decidido') ON CONFLICT (chatwoot_mensaje_id) DO NOTHING RETURNING id`,
      [turnoId, trabajo.mensajeId, trabajo.conversacionId],
    );
    if (!insertado.rows[0]) {
      const previo = await this.retomar(cliente, trabajo);
      // Un mensaje que esperaba a otro anterior: se decide ahora, en su misma fila.
      if (!('esperando' in previo)) return previo;
      turnoId = previo.esperando;
    }

    // ¿Espera este mensaje? Sí, si un turno de la conversación sigue con el
    // modelo (redactando, o con su respuesta sin enviar), o si un mensaje
    // ANTERIOR (id de Chatwoot menor) aún espera sin decidir: con dos o más
    // mensajes en espera, el que despertaba primero se respondía primero
    //. El turno queda guardado `esperando` (sin texto)
    // para que los siguientes lo vean; la cola lo aplaza sin gastar un
    // intento. Pasados 2 minutos, un turno atascado deja de bloquear.
    if (await this.hayTurnoAnterior(cliente, trabajo.conversacionId, turnoId, trabajo.mensajeId, disparoInmediato([trabajo.texto]) === 'urgencia')) {
      await cliente.query(`UPDATE turnos SET estado = 'esperando' WHERE id = $1`, [turnoId]);
      return { esperar: `la conversación ${trabajo.conversacionId} tiene un turno anterior en curso o sin decidir` };
    }

    // Solo se pide contexto al CRM si el turno puede acabar en respuesta. La
    // ráfaga se lee a la vez en el Redis del agente, con un plazo
    // de 0,5 s: no alarga el turno, y si falla no lo para. (
    // 3): también cuando la conversación no es del bot (la atiende una
    // persona, ya está escalada o hay un corte), solo para el riesgo vital
    // (decidir no mira otra cosa en ese caso): «pienso en» / «quitarme la vida».
    // H2: a la vez, lo que pasó en Chatwoot (con el usuario técnico de lectura, plazo
    // corto, falla abierto). Sus pendientes se suman a la ráfaga; si una asesora ya le escribió,
    // la primera respuesta no repite el saludo de bienvenida.
    const delBot = trabajo.estadoChatwoot === 'pending' && actual.estado === 'bot';
    // (v-06): con la IA apagada en el chat no se pide el contexto al CRM (no se va a responder).
    const iaApagada = trabajo.iaApagada === true;
    const [contextoDelBot, cruda, plan, buscado] = await Promise.all([
      delBot && !iaApagada
        ? this.crm.contexto(peticionContexto(trabajo))
        : Promise.resolve(null),
      this.rafagaCruda(trabajo),
      this.leerHistorialChatwoot(trabajo),
      // ANUNCIO: una conversación que ya existía sin él (o cuyo primer mensaje llegó antes de este código): se busca UNA
      // vez en el historial de Chatwoot. `undefined`: no se pudo mirar (se intenta en el turno siguiente).
      delBot && !iaApagada && !anuncio && fila.anuncio_buscado !== true ? this.buscarAnuncio(trabajo) : Promise.resolve(undefined),
    ]);
    if (buscado !== undefined) {
      await cliente.query(`UPDATE conversaciones SET anuncio = COALESCE(anuncio, $2::jsonb), anuncio_buscado = true WHERE chatwoot_conversacion_id = $1`, [
        trabajo.conversacionId,
        buscado ? JSON.stringify(buscado) : null,
      ]);
      if (buscado) anuncio = buscado;
    }
    // «Que siga la IA» : si ya llegó un mensaje nuevo del cliente (su turno lo responde con este de
    // contexto) o la ventana de 24 h de WhatsApp está cerrada, la vuelta al bot no envía nada (lo segundo queda marcado).
    if (trabajo.retomaDe !== undefined) {
      const omitir = await this.razonParaNoRetomar(cliente, trabajo, turnoId, cruda);
      if (omitir) {
        await cliente.query(`UPDATE turnos SET estado = 'omitido', motivo = $2, flags = $3::jsonb, terminado_en = now() WHERE id = $1`, [turnoId, omitir, JSON.stringify([FLAG_QUE_SIGA_LA_IA, omitir])]);
        return { final: { estado: 'omitido', motivo: omitir } };
      }
    }
    // un mensaje directo de Instagram o de Facebook con más de 24 h (la cola lo retrasó): Meta no deja
    // escribirle. No se envía nada; queda omitido con FLAG_VENTANA_CERRADA y `procesarTurno` deja la nota al equipo. En
    // WhatsApp (sin `canalRed`) nada cambia.
    if (trabajo.canalRed && trabajo.retomaDe === undefined && delBot && !iaApagada && ventanaRedCerrada(trabajo.creadoEn, this.ahoraMs())) {
      await cliente.query(`UPDATE turnos SET estado = 'omitido', motivo = $2, flags = $3::jsonb, terminado_en = now() WHERE id = $1`, [turnoId, FLAG_VENTANA_CERRADA, JSON.stringify([FLAG_VENTANA_CERRADA])]);
      return { final: { estado: 'omitido', motivo: FLAG_VENTANA_CERRADA } };
    }
    // ruido repetido o demasiadas respuestas seguidas: no se responde ni se llama al modelo. Nunca con
    // una urgencia (riesgo vital o emergencia), que sigue su camino.
    let marcasSpam: string[] = [];
    if (delBot && !iaApagada && trabajo.retomaDe === undefined && !riesgoVital(trabajo.texto) && !hayEmergencia(trabajo.texto)) {
      // Si la consulta falla, el turno sigue como siempre (el antispam nunca deja a nadie sin respuesta por un error).
      const recientes = await Promise.resolve().then(() => cliente.query<{ estado: string; flags: string[] | null; hace_min: number }>(
        `SELECT estado, flags, EXTRACT(EPOCH FROM (now() - recibido_en)) / 60 AS hace_min FROM turnos
          WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND recibido_en > now() - interval '30 minutes'
            -- Solo los mensajes ANTERIORES y ya decididos: en una ráfaga, los siguientes quedan «esperando» y no cuentan.
            AND chatwoot_mensaje_id < $3 AND estado <> 'esperando'
          ORDER BY chatwoot_mensaje_id DESC LIMIT 40`,
        [trabajo.conversacionId, turnoId, Number(trabajo.mensajeId)],
      )).catch((error: unknown) => {
        this.log.warn(`no se pudo leer los turnos recientes de ${trabajo.conversacionId}: ${String(error).slice(0, 120)}`);
        return { rows: [] as { estado: string; flags: string[] | null; hace_min: number }[] };
      });
      // (F-10), cableado: la agenda de esos mismos turnos está pidiendo algo (datos, la franja, la confirmación),
      // aunque el último respondido fuera del modelo: un dato repetido es la respuesta que se le pidió, no ruido.
      const spam = decidirSpam(
        trabajo.texto,
        trabajo.adjunto,
        recientes.rows.map((r) => ({ estado: r.estado, flags: r.flags ?? [], haceMin: Number(r.hace_min) })),
        { agendaPideDatos: agendaPideAlgo(recientes.rows) },
      );
      marcasSpam = spam.marcas;
      if (spam.omitir) {
        if (spam.omitir === MOTIVO_SPAM_VELOCIDAD && !recientes.rows.some((r) => r.estado === 'omitido' && (r.flags ?? []).includes(MOTIVO_SPAM_VELOCIDAD))) {
          this.log.warn(`la conversación ${trabajo.conversacionId} superó ${LIMITE_RESPUESTAS} respuestas en ${VENTANA_VELOCIDAD_MIN} min; la IA calla hasta que baje.`);
        }
        await cliente.query(`UPDATE turnos SET estado = 'omitido', motivo = $2, flags = $3::jsonb, terminado_en = now() WHERE id = $1`, [
          turnoId,
          spam.omitir,
          JSON.stringify([...spam.marcas, spam.omitir]),
        ]);
        return { final: { estado: 'omitido', motivo: spam.omitir } };
      }
      // Revisión de conversaciones reales: un contestador automático de otra empresa (menús, «haz clic aquí»,
      // «un placer poder ayudarte», el mismo texto cada 30 min) no se responde: la IA calla en esa conversación y deja una
      // nota al equipo la primera vez (`procesarTurno`). Pide varias señales (`decidirContestador`). Si falla la consulta,
      // se responde como siempre.
      const contestador = await this.contestadorAutomatico(cliente, trabajo, turnoId);
      marcasSpam = [...marcasSpam, ...contestador.marcas];
      if (contestador.omitir) {
        this.log.warn(`La conversación ${trabajo.conversacionId} parece un contestador automático: la IA no responde (${contestador.omitir}).`);
        await cliente.query(`UPDATE turnos SET estado = 'omitido', motivo = $2, flags = $3::jsonb, terminado_en = now() WHERE id = $1`, [
          turnoId,
          contestador.omitir,
          JSON.stringify([...marcasSpam, contestador.omitir]),
        ]);
        return { final: { estado: 'omitido', motivo: contestador.omitir } };
      }
    }
    // AGN los mensajes de la ráfaga que responde este turno ya van en su texto: no se cuentan otra vez como previos.
    const enEsteTurno = new Set(proceso.rafaga?.ids ?? []);
    const previos = this.previos(trabajo, [...cruda, ...pendientesComoRafaga(plan)].filter((m) => !enEsteTurno.has(m.id)), devueltaMs);
    //: una conversación que pasó al equipo el horario de la IA
    // (y no una persona) sigue escalada y `open`, y decidir callaría lo que llegue después. Riesgo vital, urgencia
    // médica se atienden entonces como en una conversación del bot (lo de hoy), a cualquier hora,
    // mientras nadie del equipo le haya escrito desde ese traspaso. Solo entonces se pide el contexto al CRM.
    // Nunca pasa con 24-7: ninguna conversación tiene ese motivo.
    let trasHorario = await this.atenderTrasHorario(cliente, trabajo, fila, actual, previos, plan, iaApagada);
    let contexto = contextoDelBot;
    if (trasHorario) {
      contexto = await this.crm.contexto(peticionContexto(trabajo));
      // (módulo IA del CRM, ): si cambió la versión publicada, se relee la configuración antes de responder.
      const ia = await this.configIa.paraLaVersion(versionIaDelContexto(contexto), huellaIaDelContexto(contexto));
      anotarConfiguracionIa(ia);
    }
    // el celular que dio por Instagram o Facebook va al CRM, al mismo lead (sin esperar ni parar el turno).
    if (contexto) this.unirCelularDicho(trabajo, contexto);
    // (DEF-M2-07): la configuración del módulo IA vigente en el agente queda en la traza de todo turno con contexto (el
    // cerebro la reemplaza por la que usó, releída para la versión de este turno).
    if (contexto && !cronometroDelTurno()?.notas['configuracionIa']) anotarConfiguracionIa(this.configIa.actual);
    // Fase T (operación): la configuración del panel del CRM de ESTE turno (su bloque `operacion`, ya validado por
    // CrmInterno) sobre el entorno. El contexto se pide antes de todo lo que gobierna (abuso, cerebro, revisor, extractor y
    // redacción): vale desde este mismo turno. Sin contexto o sin el bloque, la del entorno.
    const operacion = this.operacionDelTurno(contexto);
    const cerebroTurno = this.cerebroDelTurno(operacion);
    // (cerebro, perfiles por código): quien vuelve tras días sin escribir y quien dice ser un hombre.
    // Solo con el cerebro encendido y cargado; sin él, el saludo y el motor son los de antes (vuelta atrás).
    const conCerebro = this.agenteLlm.cerebroCargado?.() ?? false;
    // AGN (punto 6; medido en las 20 conversaciones de la reproducción: en la conv 3940 salió «Qué
    // gusto saludarte de nuevo» 16 h después de que una asesora le escribiera): la última actividad es el último mensaje
    // de CUALQUIERA en la conversación (el cliente, el agente o una asesora), no solo lo último que hizo el agente. Lo
    // de Chatwoot que el agente no vio (H2) cuenta; los mensajes de la ráfaga de este turno, no.
    const ultimaMs = actual.identificada ? ultimaActividadMs(momentoMs(fila.actualizada_en), plan, new Set([trabajo.mensajeId, ...(proceso.rafaga?.ids ?? [])])) : null;
    const inactivaHoras = ultimaMs === null ? null : Math.max(0, (Date.now() - ultimaMs) / 3_600_000);
    const textosDelPerfil = [trabajo.texto, ...previos];
    const hombre = textosDelPerfil.some(escribeUnHombre);
    const saludo: PerfilSaludo = conCerebro
      ? {
          asesoras: true,
          hombre,
          // AGN (punto 7): «Bienvenida» solo si dice que es una mujer; si no se sabe, la bienvenida neutra.
          mujer: !hombre && textosDelPerfil.some(escribeUnaMujer),
          vuelve: inactivaHoras !== null && inactivaHoras >= HORAS_PARA_VOLVER_A_SALUDAR,
        }
      : {};
    // IA28 («solo un modo, produccion»): el modelo redacta siempre; el motor solo decide la acción.
    // (F-03), cableado: si la última agenda terminó con la cita confirmada por la IA (lo anota estadoAgenda).
    const salidaAgenda: { citaConfirmada?: boolean; citaInicio?: string } = {};
    const opcionesDecidir = {
      // la hora del turno, para decir con verdad cuándo escribe una persona fuera del horario de atención (horario.ts).
      ahora: relojAgenda.ahora(),
      // Q4 cambio 8: la bienvenida del primer mensaje varía por conversación.
      varianteSaludo: Number(trabajo.conversacionId) || undefined,
      adjunto: trabajo.adjunto ?? null,
      asesoraEscribio: plan?.asesoraEscribio ?? false,
      saludo,
      cerebro: conCerebro,
      // con «ofrecer», si pide una persona se le ofrece antes la ayuda del agente, una vez por conversación.
      ...(this.configuracion.pidePersona === 'ofrecer' ? await this.ofrecimientoPersona(cliente, trabajo.conversacionId, turnoId) : {}),
      // (V-08 y v-06): contacto conocido (solo para el primer mensaje), agenda e IA apagada en el chat.
      contactoConocido: contexto !== null && !actual.identificada ? await this.contactoConocido(cliente, trabajo.conversacionId, contexto.persona) : false,
      // R3-A: con `AGENTE_EXTRACCION=modelo`, lo que el extractor leyó y el código validó de este mensaje (conExtraccionIa).
      // S3a: con el cerebro con herramientas, sin el extractor de la agenda por código (registrar_datos del cerebro lee y valida
      // los datos; dos escritores sobre la misma memoria volátil se pisarían).
      agenda:
        contexto !== null && cerebroTurno !== null
          ? await this.estadoAgenda(cliente, trabajo.conversacionId, turnoId, plan?.ultimaAsesoraId ?? null, plan === null && Boolean(this.configuracion.chatwoot.tokenLectura), salidaAgenda)
          : contexto !== null
          ? await conOperacion(operacion, async () => this.conExtraccionIa(
              cliente,
              trabajo,
              await this.estadoAgenda(cliente, trabajo.conversacionId, turnoId, plan?.ultimaAsesoraId ?? null, plan === null && Boolean(this.configuracion.chatwoot.tokenLectura), salidaAgenda),
              contexto!,
              { rechazada: actual.consentimiento === 'rechazado' },
            ))
          : null,
      // la agenda que pasa a una asesora con el día y los datos del perfil (AGENTE_AGENDA_TRASPASO).
      agendaTraspaso: this.agendaTraspaso(),
      // la IA confirma la reserva de la Agenda de la IA (AGENTE_AGENDA_IA_CONFIRMA).
      agendaIaConfirma: this.agendaIaConfirma(),
      iaApagada,
      // AGN una ráfaga de varios mensajes se responde una vez (ajustarARafaga, decidir.ts).
      ...(proceso.rafaga && proceso.rafaga.ids.length >= 2 ? { rafaga: { mensajes: proceso.rafaga.ids.length, ultimo: proceso.rafaga.ultimo } } : {}),
      // ANUNCIO: la frase del anuncio para el primer mensaje que solo saluda.
      ...(anuncio ? { fraseAnuncio: fraseDelAnuncio(anuncio) } : {}),
    };
    let decision = trasHorario
      ? decidir(trabajo.texto, 'pending', { ...actual, estado: 'bot' }, contexto, previos, opcionesDecidir)
      : decidir(trabajo.texto, trabajo.estadoChatwoot, actual, contexto, previos, opcionesDecidir);
    if (trasHorario && !excepcionDeHorario(decision)) {
      // no era ninguna de las tres (p. ej. el corte del CRM está activo): lo de hoy con una conversación
      // de personas, sin contexto y sin texto.
      trasHorario = false;
      contexto = null;
      decision = decidir(trabajo.texto, trabajo.estadoChatwoot, actual, null, previos, { ...opcionesDecidir, contactoConocido: false, agenda: null });
    }
    // S3a (AGENTE_CEREBRO=herramientas): si este turno lo va a redactar el cerebro con herramientas (no es del motor ni una
    // guarda de seguridad), la agenda por código no se consulta: el cerebro tiene sus propias herramientas de agenda.
    // Apagado (`cerebroHerramientas` nulo), nada de esto cambia.
    const cerebroCandidato = cerebroTurno !== null && !trasHorario && this.iaEnHorario() && paraElCerebro(decision, contexto !== null);
    // (fase 2,.3): un paso de la agenda con el calendario de la IA encendido. Se le pregunta al calendario (las
    // franjas y, si eligió o pidió una hora, validar y apartar) y se decide otra vez con lo que respondió. Apagado o si
    // falla, la decisión de siempre (la asesora confirma), con un flag para medir. Nunca fuera del horario de la IA.
    if (!cerebroCandidato && !trasHorario && contexto && conCerebro && decision.flags.includes(FLAG_AGENDA) && decision.motivo !== MOTIVO_AGENDA_MENOS_2H && this.iaEnHorario()) {
      const { ia, flag } = await this.consultarAgendaIa(trabajo, opcionesDecidir.agenda ?? null, contexto, actual.consentimiento);
      if (ia) decision = decidir(trabajo.texto, trabajo.estadoChatwoot, actual, contexto, previos, { ...opcionesDecidir, agendaIa: ia });
      // el calendario falló o se apagó a mitad de una agenda de la IA: a una asesora (`agenda-asesora`
      // y nota), nunca la agenda de con solo `ia-agendando`.
      else if (agendaIaEnCurso(opcionesDecidir.agenda)) {
        decision = decidir(trabajo.texto, trabajo.estadoChatwoot, actual, contexto, previos, { ...opcionesDecidir, agendaIa: { franjas: [], pedida: null, caida: true } });
      }
      if (flag) decision = { ...decision, flags: [...decision.flags, flag] };
    }
    // tras «¿para ti o para otra persona?», otra pregunta se responde y la pregunta se repite
    // una vez (también si responde el motor sin el modelo; tras el modelo se vuelve a mirar en redactarYCerrar).
    if (!cerebroCandidato) decision = conPeticionDeConfirmar(opcionesDecidir.agenda ?? null, decision, conPreguntaParaQuien(opcionesDecidir.agenda ?? null, decision, decision));
    // H-K (verificador r4b): los valores de los datos de la agenda se borran de la memoria volátil al confirmar la cita, al
    // revocar o rechazar la autorización y al pedir algo sobre sus datos (supresión): no esperan al olvido de 24 h.
    if (olvidaLosDatosDeLaAgenda(decision)) await this.historial?.olvidarDatosAgenda(trabajo.conversacionId);
    if (trasHorario) {
      // Sigue siendo del equipo (no vuelve al bot) aunque la decisión de hoy no la pase.
      decision = {
        ...decision,
        flags: [...decision.flags, FLAG_TRAS_FUERA_DE_HORARIO],
        siguiente: decision.escalar ? decision.siguiente : { ...decision.siguiente, estado: 'escalada' },
      };
    }
    // EVAL-REV A3 (cambio 1, D-A2 (b); conv 864 y 872; auditoría de A3): tras un traspaso del agente, si el cliente
    // escribe y nadie del equipo le ha respondido desde entonces, un acuse fijo UNA vez por traspaso (AGENTE_ACUSE_TRASPASO)
    // y las notas privadas (pago: URGENTE; sus datos: protección de datos). Sin contexto del CRM: la conversación sigue con las personas.
    // R11c (F3; R11b, D05): tras un traspaso del agente, un síntoma, una urgencia o el riesgo vital nunca quedan en silencio
    // mientras ninguna asesora tomó el control: la línea de urgencias (o el 123) al momento y el aviso al equipo. Con la
    // continuidad tras el traspaso encendida o apagada; antes que lo informativo y el acuse.
    let infoAlModelo: InfoAlModelo | null = null;
    // (agente con IA en producción, puntos 5 y 7 del equipo): con el cerebro con herramientas y la
    // continuidad encendida (AGENTE_INFO_TRAS_TRASPASO o el panel), tras un traspaso del agente y mientras ninguna asesora
    // tomó el control, el AGENTE CON IA sigue atendiendo (informa, agenda, pasa otra nota) y, tras un traspaso por riesgo
    // vital, la acompaña en cada mensaje. Antes van las redes que solo escalan (un síntoma o el riesgo vital nuevos: su texto
    // al instante, `urgenciasTrasTraspaso`); sin el cerebro, lo de siempre (lo informativo, el acuse).
    let cerebroTras: CerebroTrasTraspaso | null = null;
    if (!contexto && !trasHorario && actual.estado === 'escalada' && calladaTrasTraspaso(decision)) {
      const urgencias = await this.urgenciasTrasTraspaso(cliente, trabajo, turnoId, fila, actual, plan, iaApagada, decision, this.cerebroHerramientas !== null);
      if (urgencias) decision = urgencias;
      else cerebroTras = await this.cerebroTrasTraspaso(cliente, trabajo, turnoId, fila, actual, plan, iaApagada);
      if (!urgencias && !cerebroTras && this.cerebroHerramientas !== null) {
        // Sin el cerebro en este turno (el panel lo apaga o la continuidad está apagada): la red de un síntoma, como antes.
        const sintoma = await this.urgenciasTrasTraspaso(cliente, trabajo, turnoId, fila, actual, plan, iaApagada, decision);
        if (sintoma) decision = sintoma;
      }
      // R11c Q5 (opción C): «es urgente» sin nada del cuerpo, fuera de horario: cuándo escribe una persona y «¿Me
      // cuentas qué pasa?», una vez, con la nota y la etiqueta `pidio-urgente` (sin el cerebro: él ya lo atiende).
      const urgente = urgencias || cerebroTras ? null : await this.urgenteSinAlertaTrasTraspaso(cliente, trabajo, turnoId, fila, actual, plan, iaApagada, decision);
      if (urgente) decision = urgente;
      if (cerebroTras) {
        decision = { ...decision, respuesta: null, escalar: false, marca: false, motivo: MOTIVO_INFO_TRAS_TRASPASO, nota: null, flags: [...decision.flags, FLAG_INFO_TRAS_TRASPASO, FLAG_CEREBRO_TRAS_TRASPASO], consentimiento: null, siguiente: actual };
      }
    }
    if (!cerebroTras && !contexto && !trasHorario && decision.respuesta === null && !decision.escalar && (decision.motivo === 'atendida_por_personas' || decision.motivo === 'ya_escalada')) {
      // R9 (punto 5, AGENTE_INFO_TRAS_TRASPASO): una pregunta informativa de catálogo, mientras ninguna persona escribió.
      const info = await this.infoTrasTraspaso(cliente, trabajo, turnoId, fila, actual, plan, iaApagada, decision);
      // (continuidad): una pregunta general la responde el modelo FUERA de la transacción (como redactarYCerrar); el
      // turno queda `redactando` y, si el modelo no la da por informativa, `omitido` (como antes).
      if (info && 'alModelo' in info) {
        infoAlModelo = info;
        decision = { ...decision, motivo: MOTIVO_INFO_TRAS_TRASPASO, flags: [...decision.flags, FLAG_INFO_TRAS_TRASPASO, FLAG_INFO_MODELO], consentimiento: null, siguiente: actual };
      } else if (info) decision = info;
    }
    if (!cerebroTras && !contexto && !trasHorario && decision.respuesta === null && !decision.escalar && (decision.motivo === 'atendida_por_personas' || decision.motivo === 'ya_escalada')) {
      const acuse = await this.acuseTrasTraspaso(cliente, trabajo, turnoId, fila, actual, previos, plan, iaApagada, decision);
      if (acuse) decision = acuse;
    }
    // contenido sexual explícito por segunda vez en la conversación → sin respuesta (solo la
    // etiqueta). Se mira en la base solo cuando este turno lo es (flag de un turno anterior, como `pc:`).
    if (decision.motivo === MOTIVO_CONTENIDO_SEXUAL) {
      const previo = await cliente.query(
        `SELECT 1 FROM turnos WHERE flags ? '${FLAG_CONTENIDO_SEXUAL}' AND chatwoot_conversacion_id = $1 AND id <> $2 LIMIT 1`,
        [trabajo.conversacionId, turnoId],
      );
      if (previo.rows.length > 0) decision = decidir(trabajo.texto, trabajo.estadoChatwoot, actual, contexto, previos, { ...opcionesDecidir, contenidoSexualPrevio: true });
    }
    // con AGENTE_HORARIO_IA=en-horario y fuera de la ventana, la IA no conversa
    // (fueraDeHorario): pasa al equipo sin ningún texto nuevo; riesgo vital y urgencia, igual que hoy.
    // Solo en una conversación del bot (con contexto): en las demás el agente ya no responde. Con 24-7, nada cambia.
    if (contexto && !trasHorario && !this.iaEnHorario()) {
      // Con «ofrecer», ofrecer su ayuda en vez de una persona es conversar: fuera de horario, el traspaso de hoy.
      if (decision.flags.includes(FLAG_PERSONA_OFRECIDA) && !excepcionDeHorario(decision)) {
        decision = decidir(trabajo.texto, trabajo.estadoChatwoot, actual, contexto, previos, { ...opcionesDecidir, ofrecerAntesDePasar: false });
      }
      decision = fueraDeHorario(decision, actual);
    }
    // la respuesta va en voz solo si lo último que mandó el cliente fue una nota de voz (`audioAlFinal`).
    if (trabajo.audioAlFinal ?? trabajo.transcrito) decision = { ...decision, flags: [...decision.flags, FLAG_NOTA_DE_VOZ] };
    // «Que siga la IA» : lo mismo que un turno normal (kill switch, ia-apagada, horario de la IA, consentimiento,
    // riesgo vital), pero si el turno no tiene nada que decirle (el corte, ia-apagada, fuera de horario, ya escalada), no
    // pasa a nadie ni deja nota: una persona acaba de devolverla al bot. Riesgo vital y urgencia sí responden (su texto).
    if (trabajo.retomaDe !== undefined) {
      // U-3 de la auditoría CHATWOOT-UI no se aplica: choca con la regla probada «con el corte del CRM no reabre ni pasa a
      // personas» (e-mejora.test.ts:494). El botón «La IA continúa» no se puede pulsar con la IA apagada en la línea.
      decision = decision.respuesta === null
        ? { ...decision, escalar: false, marca: false, flags: [...decision.flags, FLAG_QUE_SIGA_LA_IA], siguiente: { ...decision.siguiente, estado: actual.estado } }
        : { ...decision, flags: [...decision.flags, FLAG_QUE_SIGA_LA_IA] };
    }
    // AGN INT-AG (parte 2): las fotos leídas (flags sin la descripción y, si alguna necesita a una persona,
    // el paso a contact center con «¡Gracias por la foto! 🌸»; manda). La nota de la foto, solo en memoria.
    let notaFoto: string | null = null;
    if (trabajo.fotos?.length) {
      // A-INTAG H1 (aplicado en AGN): si el turno solo trae fotos, lo que el motor sacó de su texto leído no es una petición.
      const conFoto = conFotos(decision, trabajo.fotos, { actual, contexto, opciones: opcionesDecidir, soloFotos: soloTextoDeFotos(trabajo.texto) });
      decision = conFoto.decision;
      notaFoto = conFoto.nota;
    } else if (trabajo.fotoSinLeer === 'pago') {
      // (sin bucles): el comprobante del paso del pago que no se pudo leer va al protocolo del comprobante.
      const conFoto = conComprobanteSinLeer(decision, { actual, contexto, opciones: opcionesDecidir });
      decision = conFoto.decision;
      notaFoto = conFoto.nota;
    }
    // un archivo que no se pudo abrir: se le pide reenviarlo como foto o captura, sin pasar a nadie por eso (con el
    // cerebro, lo redacta el modelo con la marca de su mensaje).
    if (traeArchivoIlegible(trabajo.texto)) decision = conArchivoIlegible(decision, { actual, contexto, opciones: opcionesDecidir });
    // AGN la traza de la ráfaga (sin datos del cliente) y, si además mandó archivos, la marca de hoy.
    if (proceso.rafaga) decision = conRafaga(decision, proceso.rafaga);
    // A-HIST H7: el turno se decidió sin el historial de Chatwoot (plazo, error o Redis): queda en la traza.
    if (plan === null && this.configuracion.chatwoot.tokenLectura && Number.isFinite(this.idDeChatwoot(trabajo))) decision = { ...decision, flags: [...decision.flags, FLAG_HISTORIAL_SIN_LEER] };

    // con la conversación fuera del bot, un riesgo
    // vital deja nota y etiqueta una vez por episodio, no una por mensaje (la
    // ráfaga hace que el mensaje siguiente lo vuelva a ver).
    // (v-06): también con la IA apagada en el chat (sin contexto, como una conversación de personas).
    if (decision.escalar && decision.motivo === 'riesgo_vital' && decision.respuesta === null && (!delBot || iaApagada) && !contexto) {
      const avisado = await cliente.query(
        `SELECT 1 FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND motivo = 'riesgo_vital'
           AND flags ? 'nota_escrita' AND recibido_en > now() - ${EPISODIO_RIESGO_VITAL} LIMIT 1`,
        [trabajo.conversacionId, turnoId],
      );
      if (avisado.rows.length > 0) decision = { ...decision, escalar: false, flags: [...decision.flags, 'riesgo_vital_ya_avisado'] };
    }

    // T2 (fase T): la protección contra el abuso (src/abuso), con la decisión del motor ya tomada y antes de
    // que el modelo o el cerebro redacten. Solo en una conversación del bot con contexto (las demás no llaman al modelo).
    // Lo protegido (riesgo vital, urgencia, salud, pedir una persona, una queja, la agenda, las guardas) sigue
    // igual. Si la lectura de los turnos falla, decide con la memoria del contacto (nunca deja a nadie sin respuesta).
    let marcasAbuso: string[] = [];
    let intentosAbuso = 0;
    // Fase T (operación): con la configuración efectiva del turno (el panel del CRM sobre las ABUSO_*).
    if (contexto && delBot && !iaApagada && !trasHorario && trabajo.retomaDe === undefined && operacion.abuso.activo) {
      const turnosAbuso = await Promise.resolve()
        .then(() =>
          cliente.query<{ hace_min: number | string; llamadas_modelo: number | string | null; flags: string[] | null }>(
            `SELECT EXTRACT(EPOCH FROM (now() - recibido_en)) / 60 AS hace_min, llamadas_modelo, flags FROM turnos
              WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND recibido_en > now() - interval '24 hours'
              ORDER BY recibido_en DESC LIMIT 1000`,
            [trabajo.conversacionId, turnoId],
          ),
        )
        .then((r) => r.rows.map((f): TurnoParaAbuso => ({ haceMin: Number(f.hace_min), llamadas: Number(f.llamadas_modelo ?? 0), flags: f.flags ?? [] })))
        .catch((error: unknown) => {
          this.log.warn(`T2: no se pudo leer los turnos para la protección contra abuso: ${String(error).slice(0, 120)}`);
          return [] as TurnoParaAbuso[];
        });
      const veredicto = this.abuso.evaluar({
        texto: trabajo.texto,
        adjunto: trabajo.adjunto ?? null,
        contacto: claveContacto(trabajo),
        conversacion: trabajo.conversacionId,
        decision,
        turnos: turnosAbuso,
        huellaTexto: marcasSpam.find((f) => f.startsWith(PREFIJO_HUELLA)) ?? null,
        config: operacion.abuso,
        // con el agente con IA, el abuso de lenguaje lo clasifica el modelo; aquí solo la medición.
        porModelo: cerebroCandidato,
      });
      intentosAbuso = veredicto.intentosPrevios ?? 0;
      decision = aplicarVeredicto(decision, veredicto);
      // `seguir`: las marcas van aparte (como las del antispam) y sobreviven a la redacción; si no, ya van en la decisión.
      if (veredicto.accion === 'seguir') marcasAbuso = veredicto.marcas;
    }

    // S3a: el cerebro con herramientas redacta este turno sobre la decisión neutra (sin el texto, el traspaso ni las marcas
    // de agenda del motor); lo que el motor decidió queda como respaldo (si el cerebro devuelve `null`, responde el camino
    // actual con él) y sus guardas, como marcas para el modelo. Se vuelve a mirar: las fotos o el horario pudieron
    // convertirla en una guarda de seguridad.
    let porCerebro: PorRedactar['cerebro'];
    if (cerebroCandidato && paraElCerebro(decision, contexto !== null)) {
      porCerebro = {
        respaldo: decision,
        marcas: marcasDelMotor(decision, { spam: marcasSpam.includes('spam:ruido') }),
        // la conversación volvió al bot después de estar con personas (y aún no se retomó): el cerebro cierra el traspaso.
        ...(delBot && (await this.vueltaDePersona(cliente, trabajo.conversacionId, turnoId)) ? { vueltaDePersona: true } : {}),
      };
      decision = decisionParaElCerebro(decision, actual.estado, actual.consentimiento);
    }

    if (contexto) {
      // Dentro de la transacción a propósito: si el CRM no registra la prueba
      // del consentimiento, el turno entero se reintenta en vez de quedar el
      // estado cambiado aquí y sin evidencia allí.
      if (decision.consentimiento) {
        await this.crm.registrarConsentimiento({
          persona: { tipo: contexto.persona.tipo, id: contexto.persona.id },
          estado: decision.consentimiento,
          chatwootConversacionId: trabajo.conversacionId,
          chatwootMensajeId: trabajo.mensajeId,
        });
      }
      if (decision.marcarReferente) await this.crm.marcarReferente(contexto.persona.id);

      await cliente.query(
        `UPDATE conversaciones SET persona_tipo = $2, persona_id = $3, consentimiento = $4,
           consentimiento_en = CASE WHEN $5::boolean THEN now() ELSE consentimiento_en END,
           identificada = $6, insistencias_precio = $7, estado = $8::text,
           motivo_escalado = CASE WHEN $8::text = 'escalada' THEN $9 ELSE motivo_escalado END,
           actualizada_en = now()
         WHERE chatwoot_conversacion_id = $1`,
        [
          trabajo.conversacionId,
          contexto.persona.tipo,
          contexto.persona.id,
          decision.siguiente.consentimiento,
          decision.consentimiento !== null,
          decision.siguiente.identificada,
          decision.siguiente.insistenciasPrecio,
          decision.siguiente.estado,
          // una marca tras el traspaso por horario deja el motivo de ese traspaso (si no, la siguiente
          // urgencia ya no se reconocería como «tras el horario»). Lo que pasa a personas deja el suyo, como hoy.
          trasHorario && !decision.escalar ? MOTIVO_FUERA_DE_HORARIO : decision.motivo,
        ],
      );
    } else if (iaApagada && decision.escalar && decision.siguiente.estado === 'escalada') {
      // A13: sin contexto (IA apagada), el paso a personas por urgencia también deja la conversación escalada: sin notas repetidas en la ráfaga.
      await cliente.query(`UPDATE conversaciones SET estado = 'escalada', motivo_escalado = $2, actualizada_en = now() WHERE chatwoot_conversacion_id = $1`, [trabajo.conversacionId, decision.motivo]);
    }

    // (V-08, B-6): los servicios que nombra este mensaje (por código). Van
    // en los flags de la decisión: así los conserva también el cierre de un turno que redacta el modelo.
    // con el área encendida, en el orden en que el texto los nombra (la principal es la del primero).
    // (C-03): lo de la lista «no se realiza» no es un interés (no va al atributo ni siembra la agenda).
    const interesNuevo = (contexto ? (this.modoArea() === 'apagado' ? tratamientosEn(trabajo.texto) : tratamientosEnOrden(trabajo.texto)) : []).filter((id) => !esNoRealizado(id));
    // ANUNCIO: el anuncio de origen, en el contexto del modelo, el interés y los atributos de este turno;
    // Sus tratamientos van al atributo `interes` (detrás de lo
    // que ella nombró) pero NO como flags `interes:`: el paso de la agenda (`paso_agenda`) y el equipo por área siguen
    // saliendo solo de lo que dijo ella.
    const anuncioTurno = contexto ? anuncio : null;
    const interesAnuncio = interesDelAnuncio(anuncioTurno, this.modoArea() !== 'apagado');
    const interes = contexto ? [...(await this.interesAnterior(cliente, trabajo.conversacionId, turnoId)), ...interesNuevo, ...interesAnuncio] : [];
    if (interesNuevo.length) decision = { ...decision, flags: [...decision.flags, ...interesNuevo.map((id) => `${PREFIJO_INTERES}${id}`)] };
    if (anuncioTurno) decision = { ...decision, flags: [...decision.flags, FLAG_ANUNCIO] };
    // la cita es para otra persona («para mi hija», «es para mi mamá», «también quiero agendar a
    // mi hermana»), aunque lo dijera en un turno que respondió el modelo: la agenda de esta conversación no confirma.
    if (citaParaOtraPersona(normalizar(trabajo.texto)) && !decision.flags.includes(FLAG_OTRA_PERSONA)) decision = { ...decision, flags: [...decision.flags, FLAG_OTRA_PERSONA] };
    // la mención de un pariente y el «para mí», para la pregunta de la agenda.
    if (mencionaPariente(normalizar(trabajo.texto)) && !decision.flags.includes(FLAG_MENCIONA_PARIENTE)) decision = { ...decision, flags: [...decision.flags, FLAG_MENCIONA_PARIENTE] };
    if (diceParaMi(normalizar(trabajo.texto)) && !decision.flags.includes(FLAG_PARA_MI)) decision = { ...decision, flags: [...decision.flags, FLAG_PARA_MI] };
    if (paraMiYOtra(normalizar(trabajo.texto)) && !decision.flags.includes(FLAG_MENCIONA_VARIAS)) decision = { ...decision, flags: [...decision.flags, FLAG_MENCIONA_VARIAS] };
    if (mencionaOtroTercero(normalizar(trabajo.texto)) && !decision.flags.includes(FLAG_MENCIONA_OTRO)) decision = { ...decision, flags: [...decision.flags, FLAG_MENCIONA_OTRO] };
    if (citaDeUnPariente(normalizar(trabajo.texto)) && !decision.flags.includes(FLAG_CITA_DE_PARIENTE)) decision = { ...decision, flags: [...decision.flags, FLAG_CITA_DE_PARIENTE] };

    // una marca sin respuesta (contenido sexual repetido) no es «nada»: deja la etiqueta.
    // EVAL-REV A3 (cambio 1): la nota URGENTE de un pago tras el traspaso, sin acuse, tampoco.
    const nada = !infoAlModelo && !cerebroTras && decision.respuesta === null && !decision.escalar && !decision.marca && !conNotaTrasTraspaso(decision.flags);
    // ¿Redacta el modelo? Se decide aquí y se hace fuera (redactarYCerrar).
    // S3a: con el cerebro con herramientas, redacta él (siempre fuera del candado, en redactarYCerrar).
    const redacta = porCerebro !== undefined || redactaElModeloEnModo(decision, contexto);
    // el idioma de la conversación (flag `idioma:en`/`idioma:es` cuando el mensaje lo deja claro) y, con
    // AGENTE_INGLES encendido y en inglés, la respuesta del motor en inglés (lo que redacta el modelo, en redactarYCerrar).
    const idiomaTexto = contexto ? idiomaDelTexto(trabajo.texto) : null;
    if (idiomaTexto) decision = { ...decision, flags: [...decision.flags, idiomaTexto === 'en' ? FLAG_IDIOMA_EN : FLAG_IDIOMA_ES] };
    const idioma = contexto && this.configuracion.ingles ? (idiomaTexto ?? (await this.idiomaConversacion(cliente, trabajo.conversacionId, turnoId))) : 'es';
    if (!redacta) decision = conIdioma(decision, idioma);
    // Sandbox (casos 07 y 08: «Te escribe el asistente virtual… 🌸» en cada mensaje de una crisis): ¿lleva
    // este mensaje la identificación? Solo el primero de la conversación o al volver tras HORAS_PARA_VOLVER_A_SALUDAR (el
    // criterio del saludo de vuelta, solo con el agente con IA). `identificada` no alcanza: tras un primer mensaje de riesgo
    // vital o urgencia sigue en `false` a propósito (el aviso de datos y el saludo quedan para el primer mensaje sin
    // urgencia), aunque ese mensaje ya llevaba la identificación. Por eso también cuenta un turno anterior que la llevó.
    const firmaDicha = actual.identificada || (await this.identificacionYaDicha(cliente, trabajo.conversacionId, turnoId));
    const identificarse = !firmaDicha || (porCerebro !== undefined && saludo.vuelve === true);
    // S3c; deshace en este punto): el primer mensaje de la conversación dice que es el asistente virtual
    // del negocio. Lo que redacta el modelo (o el cerebro) se identifica al cerrar la redacción (redactarYCerrar).
    if (!redacta && contexto && identificarse) decision = conIdentificacionDelPrimero(decision, true, idioma, textoDeIdentificacion(contexto.ajustes, idioma), this.configIa.actual.comportamiento.nombreAsistente ?? null, datosDelNegocio(this.configIa.actual).nombre);
    // la nota de voz del motor. Con ella el turno lleva FLAG_CON_VOZ: mientras genera el
    // audio sigue `decidido` y los mensajes posteriores esperan (no se responden antes que este).
    // una de cada AGENTE_VOZ_CADA respuestas; el número de esta se cuenta aquí, con la conversación bloqueada.
    // (C-07): lo que pide sobre los audios queda en el turno (`voz:no` / `voz:si`) y manda en la voz.
    const pideAudio = preferenciaDeAudio(normalizar(trabajo.texto));
    if (pideAudio) decision = { ...decision, flags: [...decision.flags, pideAudio === 'no' ? FLAG_VOZ_NO : FLAG_VOZ_SI] };
    // IA28: no puede escuchar los audios: solo texto (lo de arriba) y la última respuesta que salió en audio,
    // otra vez en texto, antes de la de este turno.
    const reenviarAudio = contexto && noPuedeEscuchar(normalizar(trabajo.texto)) ? await this.textoDelUltimoAudio(cliente, trabajo.conversacionId, turnoId, contexto.persona.nombre) : null;
    if (reenviarAudio) decision = { ...decision, flags: [...decision.flags, FLAG_REENVIO_TEXTO] };
    const preferenciaAudio = this.voz?.activa ? await this.preferenciaVoz(cliente, trabajo.conversacionId, turnoId, trabajo.texto) : null;
    // sin notas de voz en inglés (la voz del negocio es en español).
    // EVAL-REV A3 (cambio 1): el acuse tras el traspaso es un texto fijo, nunca una nota de voz.
    const vozTurno = redacta || idioma === 'en' || decision.flags.includes(FLAG_ACUSE_TRASPASO) || decision.flags.includes(FLAG_INFO_TRAS_TRASPASO) || decision.flags.includes(FLAG_URGENTE_TRAS_TRASPASO) ? null : this.vozDelTurno(decision, decision.respuesta, trabajo, contexto, preferenciaAudio);
    const voz = vozTurno?.texto ?? null;
    const guardados = conOfertaDeAgenda(flagsGuardados(decision), decision.respuesta);
    const flags = [...(voz ? [...guardados, FLAG_CON_VOZ, ...(preferenciaAudio === 'si' ? [FLAG_VOZ_FORZADA] : [])] : guardados), ...(vozTurno?.flags ?? []), ...marcasSpam, ...marcasAbuso];
    await cliente.query(
      // `::text` en los dos usos de $2: PostgreSQL no puede deducir un solo
      // tipo para un parámetro que se asigna a un varchar y se compara con un
      // literal («inconsistent types deduced for parameter»), y el turno fallaba.
      `UPDATE turnos SET estado = $2::text, motivo = $3, flags = $4::jsonb, escalar = $5, respuesta_pendiente = $6,
         redactado_por = $7, nota_pendiente = $8, llamadas_modelo = $9,
         terminado_en = CASE WHEN $2::text = 'omitido' THEN now() ELSE NULL END
       WHERE id = $1`,
      [
        turnoId,
        nada ? 'omitido' : redacta || infoAlModelo || cerebroTras ? 'redactando' : 'decidido',
        decision.motivo,
        JSON.stringify(flags),
        decision.escalar,
        // sin los valores del resumen que se los lee (solo viven en la memoria volátil de 24 h).
        respuestaParaLaBase(decision.respuesta, opcionesDecidir.agenda?.datosRecordadosIa ?? null),
        'reglas',
        // (V-08): el resumen por código (agenda completa) va en la nota del paso a personas.
        decision.nota ?? null,
        0,
      ],
    );
    if (nada) return { final: { estado: 'omitido', motivo: decision.motivo } };
    if (infoAlModelo) return { infoModelo: { ...infoAlModelo, turnoId, flags } };
    // tras el traspaso, el agente con IA (fuera de la transacción, como cualquier turno del cerebro). La
    // conversación sigue de las personas (`siguiente` igual); si el cerebro la pasa otra vez, queda otra nota.
    if (cerebroTras) {
      return {
        redactar: {
          turnoId,
          decision: { ...decision, flags },
          contexto: cerebroTras.contexto,
          actual,
          atributos: {},
          previos,
          importar: plan?.importar ?? [],
          saludo: {},
          inactivaHoras,
          asesoraEscribio: plan?.asesoraEscribio ?? false,
          contactoConocido: true,
          identificarse,
          pendientes: (plan?.pendientes ?? []).filter((m) => !enEsteTurno.has(String(m.id)) && String(m.id) !== trabajo.mensajeId),
          idioma: this.configuracion.ingles ? (idiomaDelTexto(trabajo.texto) ?? (await this.idiomaConversacion(cliente, trabajo.conversacionId, turnoId))) : 'es',
          // La red de un síntoma tras el traspaso (solo escala): el cerebro añade urgencias, la nota especializada y el traspaso.
          // R14: lo que ve la regex es una sospecha que clasifica el modelo (escala si dice síntoma o no clasifica).
          cerebro: { respaldo: decision, marcas: riesgoTrasTraspaso(trabajo.texto) === 'alerta' ? { sospechaAlerta: true } : {}, trasTraspaso: cerebroTras.tras },
          operacion: cerebroTras.operacion,
        },
      };
    }
    // PIPELINE-AUTO: el paso de la agenda, de los turnos anteriores y este (el más avanzado; nunca retrocede).
    const pasoAgenda = contexto ? pasoAgendaDe([...(await this.flagsAnteriores(cliente, trabajo.conversacionId, turnoId)), guardados]) : null;
    const atributos = contexto
      ? this.conArea(
          atributosConversacion(contexto.persona, decision.siguiente.consentimiento, this.configuracion.crm.panelUrl, interes, pasoAgenda, atributosDelAnuncio(anuncioTurno)),
          interes,
        )
      : undefined;
    if (redacta && contexto && atributos) {
      return {
        redactar: {
          turnoId, decision, contexto, actual, atributos, previos, importar: plan?.importar ?? [], saludo, inactivaHoras, asesoraEscribio: plan?.asesoraEscribio ?? false, preferenciaAudio, idioma,
          ...(reenviarAudio ? { reenviarAudio } : {}),
          // A-HIST H4: lo que escribió sin respuesta y no es de este turno (ni de su ráfaga).
          pendientes: (plan?.pendientes ?? []).filter((m) => !enEsteTurno.has(String(m.id)) && String(m.id) !== trabajo.mensajeId),
          contactoConocido: opcionesDecidir.contactoConocido,
          identificarse,
          // la agenda solo con el cerebro (agenda por código).
          ...(conCerebro ? { agenda: opcionesDecidir.agenda ?? null } : {}),
          ...(anuncioTurno ? { anuncio: anuncioTurno } : {}),
          ...(salidaAgenda.citaConfirmada ? { citaConfirmadaIa: true } : {}),
          ...(salidaAgenda.citaConfirmada && salidaAgenda.citaInicio ? { citaInicioIa: salidaAgenda.citaInicio } : {}),
          ...(porCerebro ? { cerebro: { ...porCerebro, abusoIntentos: intentosAbuso } } : {}),
          operacion,
        },
      };
    }
    return {
      turno: {
        id: turnoId,
        estado: 'decidido',
        escalar: decision.escalar,
        motivo: decision.motivo,
        respuesta_pendiente: decision.respuesta,
        nota_pendiente: decision.nota ?? null,
        llamadas_modelo: 0,
        flags,
        atributos,
        voz,
        ...(reenviarAudio ? { reenviarAudio } : {}),
        ...(notaFoto ? { notaFoto } : {}),
        // A-HIST H1: también lo que respondió el código entra en el historial del modelo (con la misma puerta
        // que lo importado), para que el turno siguiente sepa lo que se le acaba de decir.
        historial: this.historialDeCodigo(trabajo, decision, contexto, opcionesDecidir.agenda ?? null, await this.nombreRecordadoParaTapar(trabajo.conversacionId)),
      },
    };
  }

  /**
   * «Que siga la IA» : por qué la vuelta al bot no responde, o `null`. (1) Ya hay un mensaje más nuevo de la
   * cliente: en la ráfaga (Redis volátil) o con su propio turno (en la base, con el mismo candado de la conversación):
   * ese turno la responde y nunca hay dos respuestas. (2) La ventana de 24 h de WhatsApp desde su último mensaje está
   * cerrada (o no se sabe cuándo lo escribió): no se envía nada y queda la marca en el turno.
   */
  private async razonParaNoRetomar(cliente: PoolClient, trabajo: TrabajoTurno, turnoId: string, cruda: readonly MensajeRafaga[]): Promise<string | null> {
    const desde = trabajo.retomaDe ?? 0;
    const nuevoEnRafaga = cruda.some((m) => Number(m.id) > desde);
    const nuevoConTurno = (
      await cliente.query(`SELECT 1 FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND chatwoot_mensaje_id > $3::bigint LIMIT 1`, [trabajo.conversacionId, turnoId, desde])
    ).rows.length > 0;
    if (nuevoEnRafaga || nuevoConTurno) return 'que_siga_la_ia_mensaje_nuevo';
    // Auditoría CHATWOOT-UI (U-1): el propio mensaje (o uno más nuevo) espera el silencio de la ráfaga, sin fila en
    // turnos: ese turno lo responde; si este también, el cliente recibiría dos respuestas.
    const enEspera = await this.leerEnEspera(cliente, trabajo.conversacionId);
    if (enEspera?.mensajes.some((m) => Number(m.id) >= desde)) return 'que_siga_la_ia_ya_en_curso';
    // «La IA continúa»: el mismo mensaje ya tiene su propio turno en curso o respondido (la IA lo atendía
    // cuando alguien pulsó el botón o lo devolvió al bot): retomarlo sería responderle dos veces.
    const propioEnCurso = (
      await cliente.query(
        `SELECT 1 FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND chatwoot_mensaje_id = $3::bigint
           AND estado IN ('esperando', 'decidido', 'redactando', 'enviando', 'enviado', 'incierto') LIMIT 1`,
        [trabajo.conversacionId, turnoId, desde],
      )
    ).rows.length > 0;
    if (propioEnCurso) return 'que_siga_la_ia_ya_en_curso';
    const creado = instanteMs(trabajo.creadoEn);
    if (creado === null || this.ahoraMs() - creado > VENTANA_WHATSAPP_MS) return FLAG_VENTANA_CERRADA;
    return null;
  }

  /**
   * H-J (verificador r4b): el nombre que el cliente dijo y quedó recordado. Antes no estaba entre los
   * nombres que se tapan en el historial del modelo, y «¡Hola, Marcela!» llegaba en claro en los turnos siguientes. `null`
   * sin historial o si Redis falla. Nunca lanza.
   */
  private async nombreRecordadoParaTapar(conversacionId: string): Promise<string | null> {
    try {
      return (await this.historial?.nombreRecordado(conversacionId)) ?? null;
    } catch {
      return null;
    }
  }

  /** A-HIST H1: las entradas del historial de un turno que respondió el código (o `null`: nada que anotar). */
  private historialDeCodigo(trabajo: TrabajoTurno, decision: Decision, contexto: ContextoAgente | null, agenda: Pick<EstadoAgenda, 'datosRecordadosIa' | 'extraccionIa'> | null = null, nombreRecordado: string | null = null): EntradaHistorial[] | null {
    // Solo si el modelo puede redactar en este inbox (con el modelo apagado no se escribe nada en Redis, como hoy).
    if (!contexto || decision.respuesta === null || decision.escalar) return null;
    // (F-04 y F-12), cableado: también el nombre y los apellidos que validó el extractor, para que el texto de
    // el negocio que los nombra (el resumen) no llegue con ellos al modelo que conversa; y sin la cláusula de los datos.
    // R4 (pendiente heredado): y su edad validada («34 años» → «[EDAD] años»).
    const nombres = nombresParaElHistorial([contexto.persona.nombre, trabajo.nombre, nombreRecordado], agenda);
    // R3-I (H-G de r4b): también el documento validado (`datosConocidos`), no solo la edad.
    const edad = datosConocidos(agenda);
    const enviado = sinLosDatosDelResumen(decision.respuesta);
    return historialConLoEnviado(entradasDeCodigo(trabajo.texto, enviado, nombres, decision.flags, decision.siguiente.consentimiento, edad), enviado, nombres, edad);
  }

  /** El id de Chatwoot del mensaje del turno (A-HIST/«que siga la IA»: el del mensaje que retoma, si es una vuelta al bot). */
  private idDeChatwoot(trabajo: TrabajoTurno): number {
    return trabajo.retomaDe ?? Number(trabajo.mensajeId);
  }

  /**
   * ¿Espera este mensaje a otro turno de la conversación? Sí, si uno sigue en curso (redactando, o decidido o enviándose,
   * con o sin el modelo) o un mensaje ANTERIOR aún espera sin decidir (ver decidirEnTransaccion). Pasados 2 minutos, un
   * turno atascado deja de bloquear (el vencimiento del candado: un proceso que muere no deja muda la conversación). AGN
   * la misma consulta sirve a la ráfaga antes de dispararse (`turnoId` es entonces uno que no existe: el mensaje aún
   * no tiene fila).
   *
   * Es el candado por conversación entre turnos, y vale entre procesos y réplicas: vive en la base (la fila de la
   * conversación con `FOR UPDATE` y el estado de los turnos), no en la memoria del proceso.: antes, un
   * turno que respondió el motor sin el modelo no frenaba al siguiente mientras se enviaba; el siguiente podía decidir sin
   * esa respuesta en el historial (que se anota al enviarla). Ahora espera a que salga, como con el modelo, pero solo
   * VIGENCIA_TURNO_DEL_MOTOR (un envío del motor atascado no frena 2 minutos) y nunca a un mensaje urgente (`urgente`: riesgo
   * vital o urgencia en su texto): el texto de ayuda no espera a un turno del motor colgado, ni a un mensaje anterior
   * que espera detrás de él (sale antes que ese; el anterior se decide después, ya con la conversación escalada).
   */
  private async hayTurnoAnterior(cliente: PoolClient, conversacionId: string, turnoId: string, mensajeId: string, urgente = false): Promise<boolean> {
    const anterior = await cliente.query(
      `SELECT 1 FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND recibido_en > now() - ${VIGENCIA_TURNO_EN_CURSO}
         AND (estado = 'redactando' OR (estado IN ('decidido', 'enviando') AND (llamadas_modelo > 0 OR flags ? '${FLAG_CON_VOZ}'))
              OR (NOT $4::boolean AND estado IN ('decidido', 'enviando') AND recibido_en > now() - ${VIGENCIA_TURNO_DEL_MOTOR})
              OR (NOT $4::boolean AND estado = 'esperando' AND chatwoot_mensaje_id < $3::bigint)) LIMIT 1`,
      [conversacionId, turnoId, mensajeId, urgente],
    );
    return anterior.rows.length > 0;
  }

  /**
   * cuánto espera el turno que retoma la conversación devuelta por una persona
   * antes de empezar: la misma espera de la ráfaga de un turno normal (la del panel, `rafagaEsperaS`, o la del entorno). Así,
   * lo que la asesora o el cliente escriban justo en el cambio entra junto: si el cliente escribe, su propio turno responde
   * con este de contexto (`razonParaNoRetomar`); lo de la asesora se lee de Chatwoot al empezar. 0: sin espera.
   */
  esperaDeRetomaMs(): number {
    return this.esperaRafaga()?.esperaMs ?? 0;
  }

  /**
   * AGN la espera de la ráfaga, o `null` si no se espera (0, el defecto: cada mensaje es un turno, como hoy).
   * Sin el Redis volátil no hay dónde guardar los textos de la ráfaga: tampoco se espera (y se avisa una vez).
   */
  private esperaRafaga(): ConfiguracionRafaga | null {
    // (módulo IA del CRM: «Horarios del agente», rafagaEsperaS): la espera publicada en el panel manda sobre
    // AGENTE_RAFAGA_ESPERA_S; sin ella, la del entorno. El tope nunca queda por debajo de la espera.
    const delPanel = this.configIa?.actual.rafagaEsperaS ?? null;
    const base = this.configuracion.rafaga;
    const rafaga = delPanel === null || !base ? base : { esperaMs: delPanel * 1000, topeMs: Math.max(base.topeMs, delPanel * 1000) };
    if (!rafaga || rafaga.esperaMs <= 0) return null;
    if (!this.rafaga.disponible()) {
      if (!this.avisoSinEspera) {
        this.avisoSinEspera = true;
        this.log.warn('AGENTE_RAFAGA_ESPERA_S está encendida pero el Redis volátil no está activo: se responde cada mensaje, como antes.');
      }
      return null;
    }
    return rafaga;
  }

  /** ¿Se transcribe la nota de voz de este trabajo? (STT encendida, sin texto, con audio, del bot y sin `ia-apagada`.) */
  private vaATranscribir(trabajo: TrabajoTurno): boolean {
    return Boolean(this.voz?.escucha && !trabajo.texto && trabajo.audio && trabajo.estadoChatwoot === 'pending' && !trabajo.iaApagada && this.chatwoot.descargarAdjunto);
  }

  /**
   * AGN INT-AG (parte 2): ¿se lee la foto de este trabajo? AGENTE_VISION encendido y con el modelo para su inbox
   * (`LectorImagenes.activaPara`), sin texto, con una imagen, en `pending` y sin `ia-apagada`. Con la lectura apagada
   * (el defecto), nunca: ni una consulta más.
   */
  private vaALeerFoto(trabajo: TrabajoTurno): boolean {
    // también con texto (el pie de la foto o del documento: «ya pagué, aquí está»), salvo el de una transcripción.
    return Boolean(this.vision?.activaPara(trabajo.inboxId ?? null) && !trabajo.transcrito && trabajo.imagen && trabajo.estadoChatwoot === 'pending' && !trabajo.iaApagada);
  }

  /** AGN una nota de voz por transcribir se apunta en la ráfaga antes de la STT. `true` si quedó apuntada. */
  private async registrarNotaDeVoz(cliente: PoolClient, trabajo: TrabajoTurno, espera: ConfiguracionRafaga): Promise<boolean> {
    await cliente.query(`INSERT INTO conversaciones (chatwoot_conversacion_id) VALUES ($1) ON CONFLICT DO NOTHING`, [trabajo.conversacionId]);
    const fila = (await cliente.query<{ estado: EstadoConversacion['estado'] }>(`SELECT estado FROM conversaciones WHERE chatwoot_conversacion_id = $1 FOR UPDATE`, [trabajo.conversacionId])).rows[0];
    if (!fila || !elegibleParaEspera(trabajo, fila.estado) || (await this.tieneTurno(cliente, trabajo.mensajeId))) return false;
    await this.anotarEnEspera(cliente, trabajo, espera, []);
    return true;
  }

  /** AGN ¿tiene ya este mensaje su fila de turno (decidido, agrupado, cancelado…)? */
  private async tieneTurno(cliente: PoolClient, mensajeId: string): Promise<boolean> {
    return (await cliente.query(`SELECT 1 FROM turnos WHERE chatwoot_mensaje_id = $1`, [mensajeId])).rows.length > 0;
  }

  /** AGN la ráfaga en espera de la conversación (la fila ya está bloqueada por esta transacción). */
  private async leerEnEspera(cliente: PoolClient, conversacionId: string): Promise<RafagaEnEspera | null> {
    const fila = (await cliente.query<{ rafaga_en_espera: unknown }>(`SELECT rafaga_en_espera FROM conversaciones WHERE chatwoot_conversacion_id = $1`, [conversacionId])).rows[0];
    return leerRafagaEnEspera(fila?.rafaga_en_espera ?? null);
  }

  /**
   * AGN apunta el mensaje en la ráfaga en espera (idempotente: si ya estaba, nada). Una ráfaga cuyos textos ya
   * caducaron (se perdió el trabajo que la iba a responder) se cierra sin respuesta antes: su conversación ya pasó a
   * personas por los reintentos agotados de ese trabajo. Devuelve la ráfaga como queda.
   */
  private async anotarEnEspera(cliente: PoolClient, trabajo: TrabajoTurno, espera: ConfiguracionRafaga, consumidos: string[]): Promise<RafagaEnEspera> {
    const ahora = this.ahoraMs();
    let rafaga = await this.leerEnEspera(cliente, trabajo.conversacionId);
    // (red): un mensaje de la ráfaga en espera que ya tiene su fila de turno (agrupado, absorbido por el cerebro,
    // cancelado, respondido) ya está atendido y no entra en esta ráfaga ni cuenta para su tope. La única fila que sí sigue
    // en espera es la de un turno que cedió su respuesta a un mensaje más nuevo (C7, `mensaje_nuevo`).
    if (rafaga) {
      const otros = rafaga.mensajes.map((m) => m.id).filter((id) => id !== trabajo.mensajeId);
      const atendidos = otros.length
        ? (
            await cliente.query<{ id: string }>(
              `SELECT chatwoot_mensaje_id::text AS id FROM turnos WHERE chatwoot_mensaje_id = ANY($1::bigint[]) AND estado <> 'esperando' AND NOT (estado = 'omitido' AND motivo IS NOT DISTINCT FROM $2)`,
              [otros, MOTIVO_MENSAJE_NUEVO],
            )
          ).rows.map((f) => String(f.id))
        : [];
      if (atendidos.length) {
        rafaga = await this.quitarDeLaEspera(cliente, trabajo.conversacionId, atendidos);
        consumidos.push(...atendidos);
        this.log.warn(`Conversación ${trabajo.conversacionId}: ${atendidos.length} mensaje(s) ya atendido(s) seguían en la ráfaga en espera; se quitan.`);
      }
    }
    if (rafaga?.mensajes.some((m) => m.id === trabajo.mensajeId)) return rafaga;
    if (rafaga && ahora - Math.max(...rafaga.mensajes.map((m) => m.en)) > ttlEsperaSegundos(espera.esperaMs, espera.topeMs) * 1000) {
      const ids = rafaga.mensajes.map((m) => m.id);
      this.log.warn(`Ráfaga caducada en la conversación ${trabajo.conversacionId}: ${ids.length} mensaje(s) sin respuesta automática (su turno no llegó).`);
      await this.cerrarRafaga(cliente, trabajo.conversacionId, ids, MOTIVO_RAFAGA_CADUCADA, [MOTIVO_RAFAGA_CADUCADA]);
      consumidos.push(...ids);
      rafaga = null;
    }
    const en = Math.min(instanteMs(trabajo.creadoEn) ?? ahora, ahora);
    const nuevo: MensajeEnEspera = { id: trabajo.mensajeId, en, ...(trabajo.asignadoAlLlegar !== undefined ? { asig: trabajo.asignadoAlLlegar } : {}) };
    const siguiente: RafagaEnEspera = rafaga
      ? { inicio: Math.min(rafaga.inicio, en), mensajes: [...rafaga.mensajes, nuevo].sort((a, b) => Number(a.id) - Number(b.id)) }
      : { inicio: en, mensajes: [nuevo] };
    await cliente.query(`UPDATE conversaciones SET rafaga_en_espera = $2::jsonb WHERE chatwoot_conversacion_id = $1`, [trabajo.conversacionId, JSON.stringify(siguiente)]);
    return siguiente;
  }

  /**
   * quita de la ráfaga en espera los mensajes ya atendidos (la fila de la conversación ya está bloqueada por esta
   * transacción). El tope vuelve a contar desde el primero que queda. Devuelve la ráfaga como queda (`null`: vacía).
   */
  private async quitarDeLaEspera(cliente: PoolClient, conversacionId: string, ids: readonly string[]): Promise<RafagaEnEspera | null> {
    const rafaga = await this.leerEnEspera(cliente, conversacionId);
    if (!rafaga) return null;
    const fuera = new Set(ids);
    const quedan = rafaga.mensajes.filter((m) => !fuera.has(m.id));
    if (quedan.length === rafaga.mensajes.length) return rafaga;
    // El inicio se recalcula solo si lo marcaba uno de los que salen (el de un turno cedido, C7, puede ser anterior a su `en`).
    const marcabaElInicio = rafaga.mensajes.some((m) => fuera.has(m.id) && m.en <= rafaga.inicio);
    const siguiente: RafagaEnEspera | null = quedan.length ? { inicio: marcabaElInicio ? Math.min(...quedan.map((m) => m.en)) : rafaga.inicio, mensajes: quedan } : null;
    await cliente.query(`UPDATE conversaciones SET rafaga_en_espera = $2::jsonb WHERE chatwoot_conversacion_id = $1`, [conversacionId, siguiente ? JSON.stringify(siguiente) : null]);
    return siguiente;
  }

  /**
   * AGN los mensajes que no reciben respuesta propia quedan con su fila final `omitido` (con su motivo): un
   * reintento o una reentrega de su trabajo la encuentra y no responde. Y la ráfaga en espera queda vacía.
   */
  private async cerrarRafaga(cliente: PoolClient, conversacionId: string, ids: readonly string[], motivo: string, flags: readonly string[]): Promise<void> {
    for (const id of ids) {
      await cliente.query(
        `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, motivo, flags, terminado_en)
         VALUES ($1, $2, $3, 'omitido', $4, $5::jsonb, now()) ON CONFLICT (chatwoot_mensaje_id) DO NOTHING`,
        [randomUUID(), id, conversacionId, motivo, JSON.stringify(flags)],
      );
    }
    await cliente.query(`UPDATE conversaciones SET rafaga_en_espera = NULL WHERE chatwoot_conversacion_id = $1`, [conversacionId]);
  }

  /**
   * AGN la hora del mensaje más reciente que el webhook ya apuntó (ráfaga de hoy, Redis volátil), es más nuevo
   * que este y su trabajo todavía no llegó a la ráfaga en espera (la cola puede ir con retraso): también reprograma.
   * `null` si no hay ninguno o si Redis no responde.
   */
  private async llegandoMs(cliente: PoolClient, trabajo: TrabajoTurno, rafaga: RafagaEnEspera, ahora: number): Promise<number | null> {
    let apuntados: MensajeRafaga[];
    try {
      apuntados = await this.rafaga.leer(trabajo.conversacionId);
    } catch {
      return null;
    }
    const enRafaga = new Set(rafaga.mensajes.map((m) => m.id));
    const candidatos = apuntados.filter((m) => Number(m.id) > Number(trabajo.mensajeId) && !enRafaga.has(m.id) && m.creadoEnMs >= rafaga.inicio);
    if (!candidatos.length) return null;
    const conTurno = await cliente.query<{ id: string }>(`SELECT chatwoot_mensaje_id::text AS id FROM turnos WHERE chatwoot_mensaje_id = ANY($1::bigint[])`, [candidatos.map((m) => m.id)]);
    const ya = new Set(conTurno.rows.map((f) => String(f.id)));
    const llegando = candidatos.filter((m) => !ya.has(m.id));
    return llegando.length ? Math.max(...llegando.map((m) => Math.min(m.creadoEnMs, ahora))) : null;
  }

  /**
   * AGN lo que le toca a este mensaje en la ráfaga de su conversación, con su fila bloqueada (ver el comentario
   * de arriba). `null`: sigue el camino de hoy, con `proceso.trabajo` (la ráfaga entera si se disparó). Si no,
   * espera (sin fila), o termina sin responder (lo responde otro, o se canceló).
   */
  private async pasoDeRafaga(
    cliente: PoolClient,
    proceso: ProcesoTurno,
    conversacion: { estado: EstadoConversacion['estado'] },
  ): Promise<{ esperar: string; ms: number; rafaga?: boolean } | { final: ResultadoTurno } | null> {
    const espera = proceso.espera;
    const t = proceso.trabajo;
    const conversacionId = t.conversacionId;
    if (!espera) return null;
    // 1. Ya tiene fila: un reintento o una reentrega. El camino de hoy (retomar) sabe qué hacer.
    if (await this.tieneTurno(cliente, t.mensajeId)) return null;
    // 2. Una conversación que ya no es del bot (una persona la tiene, está escalada, IA apagada): lo que esperaba se
    //    cancela sin responder, y este mensaje sigue el camino de hoy (que no responde salvo riesgo vital).
    if (!elegibleParaEspera(t, conversacion.estado)) {
      const pendiente = await this.leerEnEspera(cliente, conversacionId);
      if (pendiente && Number(t.mensajeId) > Math.max(...pendiente.mensajes.map((m) => Number(m.id)))) {
        const ids = pendiente.mensajes.map((m) => m.id);
        await this.cerrarRafaga(cliente, conversacionId, ids, MOTIVO_RAFAGA_CANCELADA, [MOTIVO_RAFAGA_CANCELADA, `${MOTIVO_RAFAGA_CANCELADA}_conversacion`]);
        proceso.consumidos.push(...ids);
        this.log.log(`Ráfaga de la conversación ${conversacionId} cancelada (la conversación ya no es del bot): ${ids.length} mensaje(s) sin respuesta automática.`);
      }
      return null;
    }
    // 3. Se apunta (idempotente) y su texto se guarda en el Redis volátil.
    const rafaga = await this.anotarEnEspera(cliente, t, espera, proceso.consumidos);
    // AGN INT-AG (parte 2): con su foto leída, si la tiene (sin foto, lo de antes).
    const fotoPropia = t.fotos?.[0];
    const propia: EntradaEspera = { texto: t.texto, adjunto: t.adjunto ?? null, transcrito: t.transcrito === true, ...(fotoPropia ? { foto: fotoPropia } : {}) };
    await this.rafaga.guardarEspera(conversacionId, t.mensajeId, propia, ttlEsperaSegundos(espera.esperaMs, espera.topeMs));
    const ids = rafaga.mensajes.map((m) => m.id);
    const otros = ids.filter((id) => id !== t.mensajeId);
    const guardados = await this.rafaga.leerEspera(conversacionId, otros);
    const entradas = ids.map((id) => (id === t.mensajeId ? propia : (guardados.get(id) ?? null)));
    const textos = entradas.map((e) => e?.texto.trim() ?? '').filter(Boolean);
    const ahora = this.ahoraMs();
    // 4. Sin esperar: urgencia, riesgo vital o pide una persona en cualquier mensaje de la ráfaga.
    let motivo = disparoInmediato(textos, entradas.flatMap((e) => (e && !e.foto && e.texto.trim() ? [e.texto.trim()] : [])));
    if (!motivo) {
      // 5. La responde el mensaje más nuevo: este termina sin hacer nada (no deja fila: la deja quien responda).
      if (ids[ids.length - 1] !== t.mensajeId) return { final: { estado: 'omitido', motivo: MOTIVO_RAFAGA_AGRUPADA } };
      // 6. Silencio (último + espera) o tope (primero + tope). Cada mensaje nuevo reprograma.
      // IA28: el saludo suelto espera lo mismo que cualquier mensaje (antes, punto 8, hasta el tope).
      const { vence, topeEn, ultimo } = venceRafaga(rafaga, espera, await this.llegandoMs(cliente, t, rafaga, ahora));
      const llena = rafaga.mensajes.length >= RAFAGA_ESPERA_MAX_MENSAJES;
      if (ahora < vence && !llena) return { esperar: `ráfaga de la conversación ${conversacionId}: ${ids.length} mensaje(s) esperando el silencio`, ms: vence - ahora, rafaga: true };
      motivo = llena || (ahora >= topeEn && ultimo + espera.esperaMs > topeEn) ? 'tope' : 'silencio';
    }
    // 7. Un turno anterior sigue con el modelo o la voz: se espera SIN consumir la ráfaga (el reintento la vuelve a ver).
    if (await this.hayTurnoAnterior(cliente, conversacionId, '00000000-0000-0000-0000-000000000000', t.mensajeId, motivo === 'urgencia')) {
      return { esperar: `la conversación ${conversacionId} tiene un turno anterior en curso`, ms: ESPERA_TURNO_ANTERIOR_MS };
    }
    if (motivo === 'silencio' || motivo === 'tope') {
      // 8. Un mensaje apuntado cuyo texto aún no está (una nota de voz que se transcribe): se espera un poco.
      const faltan = rafaga.mensajes.filter((m) => m.id !== t.mensajeId && !guardados.has(m.id));
      if (faltan.some((m) => ahora - m.en < RAFAGA_PLAZO_TEXTO_MS)) {
        return { esperar: `ráfaga de la conversación ${conversacionId}: falta el texto de un mensaje`, ms: RAFAGA_REINTENTO_TEXTO_MS, rafaga: true };
      }
      if (faltan.length) this.log.warn(`Ráfaga de la conversación ${conversacionId}: ${faltan.length} mensaje(s) sin texto guardado (una nota de voz que aún se transcribe, caducado o Redis); se responde sin ellos y quedan para su propio turno.`);
      // 9. ¿Sigue siendo del bot? Si mientras esperaba una persona respondió o la tomó, o se apagó la IA, no se
      //    responde nada. La persona se mira desde el PRIMER mensaje de la ráfaga.
      const primero = rafaga.mensajes[0] ?? { id: t.mensajeId };
      const razon = await this.razonParaNoEnviar({ ...t, mensajeId: primero.id, asignadoAlLlegar: 'asig' in primero ? primero.asig : t.asignadoAlLlegar });
      if (razon) {
        await this.cerrarRafaga(cliente, conversacionId, ids, MOTIVO_RAFAGA_CANCELADA, [MOTIVO_RAFAGA_CANCELADA, `${MOTIVO_RAFAGA_CANCELADA}_${razon}`]);
        proceso.consumidos.push(...ids);
        this.log.log(`Ráfaga de la conversación ${conversacionId} cancelada (${razon}): ${ids.length} mensaje(s), ${Math.round((ahora - rafaga.inicio) / 1000)} s de espera; sin respuesta automática.`);
        return { final: { estado: 'omitido', motivo: MOTIVO_RAFAGA_CANCELADA } };
      }
    }
    // 10. Se dispara: un solo turno con todos los mensajes, en orden. Los demás quedan agrupados en este. (F3,
    // ): menos los que no tienen su texto guardado (una nota de voz cuya transcripción pasó del plazo): no se
    //     cierran como agrupados, porque esta respuesta no los incluye. Quedan sin fila y, cuando su transcripción termina,
    //     su propio trabajo los responde como un turno nuevo (antes quedaban `omitido` y nadie los atendía).
    const sinTexto = new Set(otros.filter((id) => !guardados.has(id)));
    await this.cerrarRafaga(cliente, conversacionId, otros.filter((id) => !sinTexto.has(id)), MOTIVO_RAFAGA_AGRUPADA, [MOTIVO_RAFAGA_AGRUPADA, `rafaga_en:${t.mensajeId}`]);
    proceso.consumidos.push(...ids.filter((id) => !sinTexto.has(id)));
    const adjuntos = [...new Set(entradas.flatMap((e) => (e && !e.texto.trim() ? (e.adjunto ?? []) : [])))];
    // AGN INT-AG (fase 2): un sticker junto a un texto no es un archivo que revisar: sin la marca para el equipo.
    const adjuntosConTexto = adjuntos.filter((a) => a !== 'sticker');
    const ultimaEntrada = entradas[entradas.length - 1];
    proceso.rafaga = {
      ids: ids.filter((id) => !sinTexto.has(id)),
      motivo,
      esperaS: Math.max(0, Math.round((ahora - rafaga.inicio) / 1000)),
      adjuntosMixtos: textos.length ? adjuntosConTexto : [],
      ultimo: ultimaEntrada?.texto.trim() ?? '',
    };
    // AGN INT-AG (parte 2): las fotos leídas de toda la ráfaga, en orden (sin ninguna, lo de antes).
    const fotos = entradas.flatMap((e) => (e?.foto ? [e.foto] : []));
    proceso.trabajo = {
      ...t,
      texto: textos.join('\u2029\n'),
      adjunto: textos.length ? null : adjuntos.length ? adjuntos : (t.adjunto ?? null),
      transcrito: entradas.some((e) => e?.transcrito === true),
      audioAlFinal: ultimaEntrada?.transcrito === true,
      fotos: fotos.length ? fotos : null,
    };
    this.log.log(`Ráfaga de la conversación ${conversacionId}: ${ids.length} mensaje(s), ${proceso.rafaga.esperaS} s de espera, disparo: ${motivo}.`);
    return null;
  }

  /**
   * Los mensajes entrantes recientes de la conversación (contexto de ráfaga,
   * b): los apuntó el webhook en el Redis del agente, caducan a los 5
   * minutos y aquí solo se leen (nunca van a la base). Nunca lanza: si Redis
   * no responde en el plazo, se decide con el mensaje actual y queda un aviso
   * en el log (sin texto del cliente).
   */
  private async leerRafaga(trabajo: TrabajoTurno, desdeMs: number | null = null): Promise<string[]> {
    return this.previos(trabajo, await this.rafagaCruda(trabajo), desdeMs);
  }

  /** Los entrantes apuntados en Redis, tal cual. Nunca lanza: sin Redis, ninguno. */
  private async rafagaCruda(trabajo: TrabajoTurno): Promise<MensajeRafaga[]> {
    try {
      return await this.rafaga.leer(trabajo.conversacionId);
    } catch (error) {
      this.log.warn(`Sin la ráfaga de la conversación ${trabajo.conversacionId}: se decide con el mensaje actual (${String(error).slice(0, 160)})`);
      return [];
    }
  }

  /** Los textos de la ráfaga del mensaje actual (sin lo anterior a la devolución al bot). */
  private previos(trabajo: TrabajoTurno, mensajes: readonly MensajeRafaga[], desdeMs: number | null): string[] {
    return previosDeLaRafaga(
      mensajes.filter((m) => desdeMs === null || m.creadoEnMs > desdeMs),
      { id: trabajo.mensajeId, creadoEnMs: instanteMs(trabajo.creadoEn) ?? Date.now() },
    );
  }

  /**
   * H2: los mensajes de Chatwoot que el historial del modelo no tiene,
   * leídos con el usuario técnico de lectura y decididos por `planDelHistorial`
   * (pura). Sin el token, `null` sin tocar nada: el agente se comporta como
   * antes. Falla abierto: si Chatwoot o Redis no responden en el plazo, el
   * turno se decide sin ellos.
   */
  private async leerHistorialChatwoot(trabajo: TrabajoTurno): Promise<PlanHistorial | null> {
    if (!this.configuracion.chatwoot.tokenLectura) return null;
    const actualId = this.idDeChatwoot(trabajo);
    if (!Number.isFinite(actualId)) return null;
    try {
      const ahoraMs = Date.now();
      const ultimoConocido = await conPlazo(this.agenteLlm.ultimoConocido(trabajo.conversacionId), PLAZO_HISTORIAL_MS);
      const mensajes = await conPlazo(
        this.chatwoot.leerMensajes(trabajo.conversacionId, { ultimoConocido, desdeMs: ahoraMs - VENTANA_HISTORIAL_MS, tope: TOPE_HISTORIAL, plazoMs: PLAZO_HISTORIAL_MS }),
        PLAZO_HISTORIAL_MS + 250,
      );
      if (mensajes === null) return null;
      const tecnicos = this.configuracion.chatwoot.usuariosTecnicos ?? [];
      // la nota de campaña del CRM entra solo si la firmó este usuario (por su id, nunca por el texto).
      const autorCampana = this.configuracion.chatwoot.autorNotasCampana ?? null;
      // A-HIST H6: conversación nueva del mismo contacto (nada anterior aquí ni en el historial): lo de su
      // conversación anterior (la última con actividad en la ventana de 7 días) entra con el mismo plan y la misma
      // puerta. Sus ids son menores que el actual (Chatwoot numera los mensajes de la cuenta). El saludo («una asesora ya
      // le escribió») sale solo de ESTA conversación. Falla abierto: sin ella, como antes.
      if (ultimoConocido === null && trabajo.contactoId && this.chatwoot.conversacionAnterior && !mensajes.some((x) => x.id < actualId && (x.tipo === 0 || x.tipo === 1) && !x.privado)) {
        const previa = await conPlazo(
          this.chatwoot.conversacionAnterior(trabajo.contactoId, trabajo.conversacionId, { desdeMs: ahoraMs - VENTANA_HISTORIAL_MS, tope: TOPE_HISTORIAL, plazoMs: PLAZO_HISTORIAL_MS }),
          PLAZO_HISTORIAL_MS + 250,
        ).catch((error: unknown) => {
          this.log.warn(`Sin la conversación anterior del contacto de ${trabajo.conversacionId}: ${String(error).slice(0, 160)}`);
          return [] as MensajeHistorial[];
        });
        // las notas internas del equipo son de SU conversación: las de la anterior no entran.
        const deLaAnterior = previa.filter((x) => !esNotaDelEquipo(x, { tecnicos, autorCampana }));
        if (deLaAnterior.length) {
          const propio = planDelHistorial(mensajes, { actualId, ultimoConocido, ahoraMs, tecnicos, autorCampana });
          return { ...planDelHistorial([...deLaAnterior, ...mensajes], { actualId, ultimoConocido, ahoraMs, tecnicos, autorCampana }), asesoraEscribio: propio.asesoraEscribio };
        }
      }
      return planDelHistorial(mensajes, { actualId, ultimoConocido, ahoraMs, tecnicos, autorCampana });
    } catch (error) {
      this.log.warn(`Sin el historial de Chatwoot de la conversación ${trabajo.conversacionId}: se decide sin él (${String(error).slice(0, 160)})`);
      return null;
    }
  }

  /**
   * ANUNCIO: el anuncio de una conversación que ya existía sin él, leído UNA vez del historial de Chatwoot
   * (`anuncioDelHistorial`: sus primeros mensajes, con el token del usuario técnico de lectura, como `leerMensajes`).
   * `null`: se miró y no hay (no se vuelve a mirar); `undefined`: no se pudo mirar (sin token, sin el método, plazo o
   * error), se intenta en el turno siguiente. Nunca lanza. El log no lleva nada del anuncio.
   */
  private async buscarAnuncio(trabajo: TrabajoTurno): Promise<Anuncio | null | undefined> {
    if (!this.configuracion.chatwoot.tokenLectura || !this.chatwoot.anuncioDelHistorial) return undefined;
    try {
      return leerAnuncioGuardado(await conPlazo(this.chatwoot.anuncioDelHistorial(trabajo.conversacionId, PLAZO_HISTORIAL_MS), PLAZO_HISTORIAL_MS + 250));
    } catch (error) {
      // Un 4xx (salvo 429) no se arregla reintentando (token sin permiso, conversación que ya no existe): se da por mirado.
      const estado = (error as { estado?: unknown })?.estado;
      const definitivo = typeof estado === 'number' && estado >= 400 && estado < 500 && estado !== 429;
      this.log.warn(`Sin el anuncio de origen de la conversación ${trabajo.conversacionId} (${definitivo ? 'no se vuelve a mirar' : 'se mira en el turno siguiente'}): ${String((error as Error)?.message ?? error).slice(0, 120)}`);
      return definitivo ? null : undefined;
    }
  }

  /**
   * Fase T (operación): la configuración efectiva de un turno: el bloque `operacion` del contexto del CRM (ya
   * validado) sobre la base de este proceso (el entorno, o lo que el montaje de las pruebas inyecta: el abuso de
   * `this.abuso` y el cerebro de `this.cerebroHerramientas`). No muta nada compartido. Pura salvo `process.env`.
   */
  private operacionDelTurno(contexto: ContextoAgente | null): OperacionEfectiva {
    const cerebro = this.cerebroHerramientas;
    const base = baseOperacion(process.env, {
      ...(this.configuracion.llm.proveedor ? { proveedor: this.configuracion.llm.proveedor } : {}),
      respaldo: this.configuracion.llm.respaldo ?? [],
      abuso: this.abuso.config,
      cerebro: cerebro !== null && !cerebro.apagadoPorEntorno ? 'herramientas' : 'actual',
      // Auditoría (filas 1-2): lo informativo tras el traspaso, con lo leído al arrancar (el panel manda sobre esto).
      ...(this.configuracion.infoTrasTraspaso !== undefined || this.configuracion.senalesTomaControl !== undefined
        ? { trasTraspaso: { responde: this.configuracion.infoTrasTraspaso === true, senales: [...(this.configuracion.senalesTomaControl ?? SENALES_TOMA_CONTROL_POR_DEFECTO)] } }
        : {}),
    });
    return operacionEfectiva((contexto as ContextoConOperacion | null)?.operacion ?? null, base);
  }

  /**
   * quien escribe por Instagram o Facebook y el CRM no tiene su celular (`persona.conCelular ===
   * false`) lo dio en este turno (`celularEnTexto`): se une a su lead (`unirCelular`). Una vez por número y conversación
   * (en memoria del proceso). No espera la respuesta y nunca lanza: si falla, solo queda en el log, sin el número.
   */
  private unirCelularDicho(trabajo: TrabajoTurno, contexto: ContextoAgente): void {
    const red = trabajo.canalRed;
    const crm = this.crm;
    if (!red || !crm.unirCelular || contexto.persona.conCelular !== false || !trabajo.contactoId) return;
    const celular = celularEnTexto(trabajo.texto);
    if (!celular) return;
    const llave = `${trabajo.conversacionId}:${createHash('sha256').update(celular).digest('hex').slice(0, 16)}`;
    if (this.celularesUnidos.has(llave)) return;
    if (this.celularesUnidos.size >= 5_000) this.celularesUnidos.clear();
    this.celularesUnidos.add(llave);
    const conversacion = trabajo.conversacionId;
    const peticion = { chatwootContactoId: trabajo.contactoId, chatwootConversacionId: conversacion, celular, red };
    void Promise.resolve()
      .then(() => crm.unirCelular!(peticion))
      .then((r) => this.log.log(`celular de la conversación ${conversacion} en el CRM: ${r?.resultado ?? 'sin respuesta'}.`))
      .catch((error: unknown) => this.log.warn(`no se pudo unir el celular de la conversación ${conversacion}: ${String(error).replace(/\d[\d\s.+-]{6,}\d/g, '…').slice(0, 160)}`));
  }

  /** Fase T: el cerebro con herramientas de este turno (`null`: el camino actual). Necesita la instancia (app.module la crea siempre). */
  private cerebroDelTurno(operacion: OperacionEfectiva): CerebroHerramientas | null {
    return operacion.cerebro === 'herramientas' ? this.cerebroHerramientas : null;
  }

  /**
   * El modelo redacta, sin candado ni transacción (N6), y una transacción
   * corta guarda lo redactado solo si el turno sigue `redactando`: si otro
   * intento lo retomó o la cola lo dio por agotado mientras tanto, lo
   * redactado se descarta (el consumo ya quedó anotado). Un fallo inesperado
   * del modelo deja la respuesta del motor: el modelo mejora la respuesta, no
   * puede impedir que llegue.
   */
  /**
   * S3a (AGENTE_CEREBRO=herramientas): el turno del cerebro con herramientas, fuera del candado como el modelo de siempre.
   * Recibe los mensajes de este turno (la ráfaga y lo pendiente, en claro), el historial seudonimizado, las marcas de las
   * guardas del motor, si es el primer mensaje y cómo mirar los mensajes nuevos llegados mientras genera
   * (`vigiaDeMensajesNuevos`). `null` si no responde: entonces el camino actual con la decisión del motor. Nunca lanza.
   */
  private async turnoDelCerebro(trabajo: TrabajoTurno, p: PorRedactar): Promise<ResultadoCerebro | null> {
    const cerebro = this.cerebroHerramientas;
    if (!cerebro || !p.cerebro) return null;
    try {
      const nombres = [p.contexto.persona.nombre, trabajo.nombre];
      // la traza del turno tapa también estos nombres (`guardarTraza`).
      const notasTurno = cronometroDelTurno()?.notas;
      if (notasTurno) notasTurno['nombresConocidos'] = nombres;
      // al volver de una persona, lo que hablaron la asesora y el cliente en Chatwoot entra al historial del modelo
      // (seudonimizado y con la misma puerta que el camino de siempre); sin esto el cerebro solo veía su propio traspaso.
      // las notas de contexto (la de campaña del CRM y las internas del equipo) entran siempre que se ven por
      // primera vez, también las de antes de la última respuesta del agente (`despuesDelAgente` las dejaría fuera).
      const deContexto = (p.importar ?? []).filter(esNotaDeContexto);
      if (p.cerebro.vueltaDePersona && p.importar?.length) await this.agenteLlm.importarDeChatwoot?.(
          trabajo.conversacionId,
          conLasNotas(despuesDelAgente(p.importar).map((x) => (x.autor === 'cliente' ? { ...x, texto: paraElModelo(x.texto) } : x)), deContexto),
          nombres,
        );
      // fuera de la vuelta de una persona, el cerebro no importa lo de Chatwoot; la nota de campaña del CRM
      // (lo que el negocio le mandó por fuera de Chatwoot) sí entra, la primera vez que se ve (`planDelHistorial` solo la
      // da si el historial aún no la tiene). Es contexto: la verificación de promociones no la cuenta como fuente.
      // y las notas internas del equipo (una asesora la dejó sin tomar el chat, y ella vuelve a escribir).
      else if (deContexto.length) await this.agenteLlm.importarDeChatwoot?.(trabajo.conversacionId, deContexto, nombres);
      const historial = (await this.agenteLlm.historialParaElCerebro?.(trabajo.conversacionId, nombres)) ?? [];
      // Formulario de Meta: en la primera respuesta de la IA, lo que ella escribió antes en Chatwoot y el modelo
      // nunca vio (lo contestó el equipo o un mensaje automático) va al cerebro en claro, para que registre lo que ya dio.
      const anterioresDeElla = p.cerebro.vueltaDePersona || yaRespondioElAgente(historial) ? [] : anterioresSinVer(p.importar ?? []);
      // El tramo actual: lo pendiente sin respuesta (Chatwoot, H4) y el texto del turno (con la espera de la ráfaga, ya unida).
      // Nunca los `previos` de la ráfaga de Redis: traen mensajes ya respondidos (captura, hallazgo 7).
      const mensajes = [...(p.pendientes ?? []).map((m) => m.texto), trabajo.texto].map((t) => t.trim()).filter(Boolean);
      // (adjuntos): un archivo que no se pudo abrir (audio sin transcribir, documento, video…) llega al modelo como un
      // aviso del sistema entre corchetes; él le pide que lo escriba (antes: «¡Gracias por el audio!» y pasaba a una asesora).
      // Con su pie («ya pagué») y la imagen sin leer, el modelo también sabe que llegó y qué hacer con ella; con una pregunta
      // por el sitio («¿es aquí?»), que es una pregunta de ubicación.
      const aviso = avisoDelArchivoDelTurno(trabajo, mensajes);
      if (aviso) mensajes.push(aviso);
      return await cerebro.turno({
        // qué archivo trae el turno, para la salvaguarda del protocolo del comprobante (decir «ya pagué» no basta).
        archivoDelTurno: archivoDelTurno(trabajo),
        // (E5): el mensaje era una nota de voz ya transcrita (el modelo no debe decir que no le llegan los audios).
        ...(trabajo.transcrito ? { notaDeVoz: true } : {}),
        // (E7): la cita que una persona del equipo le confirmó por el chat (de lo leído de Chatwoot en este turno).
        ...((): { citaDelEquipo?: CitaDelEquipo } => {
          const cita = citaDichaPorElEquipo(p.importar ?? []);
          return cita ? { citaDelEquipo: cita } : {};
        })(),
        conversacionId: trabajo.conversacionId,
        mensajes: mensajes.length ? mensajes : [trabajo.texto],
        historial,
        ...(anterioresDeElla.length ? { anterioresDeElla } : {}),
        contexto: p.contexto,
        nombresConocidos: nombres,
        idioma: p.idioma ?? 'es',
        iaConfirma: this.agendaIaConfirma(),
        ahora: relojAgenda.ahora(),
        // El punto de la agenda sale del estado del propio cerebro (sus herramientas apartan y confirman).
        marcas: p.cerebro.marcas,
        primerMensaje: !p.cerebro.trasTraspaso && (p.identificarse ?? !p.actual.identificada),
        ...(p.cerebro.trasTraspaso ? { trasTraspaso: p.cerebro.trasTraspaso } : {}),
        ...(p.cerebro.vueltaDePersona ? { vueltaDePersona: true } : {}),
        // desde el id de Chatwoot del mensaje (en un turno que retoma, `mensajeId` es su negativo y la vigía tomaba como
        // «nuevos» los mensajes ya respondidos de la ráfaga, y el propio mensaje).
        mensajesNuevos: vigiaDeMensajesNuevos(this.rafaga, trabajo.conversacionId, String(this.idDeChatwoot(trabajo))),
        // (sandbox: el agente seguía en la v2 con la v3 publicada): en CADA turno, la versión que trae el
        // contexto de este turno; si cambió, se relee antes de responder (con ETag: 304 si nada cambió).
        configuracionIa: anotarConfiguracionIa(await this.configIa.paraLaVersion(versionIaDelContexto(p.contexto), huellaIaDelContexto(p.contexto))),
        mensajeId: trabajo.mensajeId,
        // (kill switch): antes de cada herramienta que cambia algo, el corte del CRM (sin ejecutar acciones pendientes).
        corteActivo: () => this.corteActivo(trabajo),
        // por Instagram o Facebook, si el CRM no tiene su celular, se lo pide para agendar.
        ...(trabajo.canalRed ? { canalRed: { red: trabajo.canalRed, sinCelular: p.contexto.persona.conCelular === false } } : {}),
        // Fase T (operación): el revisor, solo si el panel del CRM lo fija; si no, el del entorno (AGENTE_REVISOR).
        ...(p.operacion?.origen.revisor === 'crm' ? { revisor: p.operacion.revisor === 'encendido' } : {}),
      }).then((r) => {
        // (transparencia): lo que el cerebro aporta a la traza del turno.
        const notas = cronometroDelTurno()?.notas;
        if (notas && r) notas['cerebro'] = r.traza;
        return r;
      });
    } catch (error) {
      this.log.warn(`El cerebro con herramientas no respondió en ${trabajo.conversacionId}; responde el camino actual: ${String(error).slice(0, 160)}`);
      return null;
    }
  }

  /**
   * S3d: los precios que el catálogo del CRM marca como decibles para lo que pregunta este mensaje
   * (`precioDecible`: solo si el negocio lo encendió en el panel y hay una regla vigente). Plazo corto; si el CRM no tiene la
   * ruta o no responde, ninguno (como antes: ningún precio de servicio). Nunca lanza.
   */
  /**
   * (C): el anuncio con el enfoque que el negocio escribió para él en «Promociones › Bienvenida por anuncio». Sin CRM,
   * sin enfoque o con un error, el anuncio de siempre. Nunca lanza ni retrasa el turno más del plazo corto.
   */
  private async conEnfoqueDelAnuncio(anuncio: Anuncio): Promise<Anuncio> {
    if (!this.crm.bienvenidaAnuncio || (!anuncio.id && !anuncio.titular)) return anuncio;
    try {
      const r = await conPlazo(this.crm.bienvenidaAnuncio({ anuncioId: anuncio.id, titular: anuncio.titular }), PLAZO_PRECIO_DECIBLE_MS);
      const enfoque = typeof r?.enfoque === 'string' ? r.enfoque.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
      return enfoque ? { ...anuncio, enfoque, enfoqueConPromocion: r.promocionId !== null && r.promocionId !== undefined } : anuncio;
    } catch (error) {
      this.log.warn(`Sin el enfoque del anuncio (se saluda como siempre): ${String((error as Error)?.message ?? error).slice(0, 120)}`);
      return anuncio;
    }
  }

  private async preciosDeciblesDelTurno(texto: string): Promise<{ servicio: string; texto: string }[]> {
    if (!this.crm.agenteCatalogoBuscar || !texto.trim()) return [];
    try {
      const r = leerBuscarCatalogo(await conPlazo(this.crm.agenteCatalogoBuscar(paraElModelo(texto).slice(0, 120)), PLAZO_PRECIO_DECIBLE_MS));
      return (r?.resultados ?? []).filter((x) => x.precioDecible).map((x) => ({ servicio: x.nombre, texto: x.precioDecible! }));
    } catch (error) {
      this.log.warn(`Sin el precio decible del catálogo del CRM: ${String(error).slice(0, 120)}`);
      return [];
    }
  }

  /**
   * (latencia percibida): mientras el modelo redacta, el indicador «escribiendo…» (si está encendido). Se apaga al
   * terminar la redacción; el de WhatsApp se apaga solo cuando sale la respuesta.
   */
  private async redactarYCerrar(trabajo: TrabajoTurno, p: PorRedactar): Promise<{ final: ResultadoTurno } | { turno: FilaTurno }> {
    this.escribiendo.encender(trabajo.conversacionId, trabajo.fuenteId ?? null);
    try {
      const cerrado = await this.redactarYCerrarTurno(trabajo, p);
      // los textos de lo absorbido (ya fuera de la ráfaga en espera) se borran del Redis volátil, confirmada la
      // transacción (si `ejecutar` cede este turno a un mensaje más nuevo, los lleva en `absorbidosTexto`, en memoria).
      if ('turno' in cerrado && cerrado.turno.absorbidos?.length) await this.rafaga.borrarEspera(trabajo.conversacionId, cerrado.turno.absorbidos);
      return cerrado;
    } finally {
      this.escribiendo.apagar(trabajo.conversacionId);
    }
  }

  private async redactarYCerrarTurno(trabajo: TrabajoTurno, p: PorRedactar): Promise<{ final: ResultadoTurno } | { turno: FilaTurno }> {
    let redaccion: Redaccion | null = null;
    // S3a: con el cerebro con herramientas, redacta él; si no responde, el camino actual con la decisión del motor (tal cual
    // la tomó: su texto, su traspaso y su guía), y si esa decisión no la redactaría el modelo, su texto fijo.
    let delCerebro: ResultadoCerebro | null = null;
    if (p.cerebro) {
      delCerebro = await this.turnoDelCerebro(trabajo, p);
      // Tras el traspaso sin respuesta del cerebro (solo el tope de turnos o un fallo de infraestructura): como antes del
      // cerebro, la conversación sigue con las personas y el turno queda `omitido`.
      if (!delCerebro && p.cerebro.trasTraspaso) return this.omitirTrasTraspasoSinCerebro(p);
      if (!delCerebro) {
        const respaldo = p.cerebro.respaldo;
        p = { ...p, decision: respaldo, cerebro: undefined };
        if (!redactaElModeloEnModo(respaldo, p.contexto)) {
          redaccion = { texto: respaldo.respuesta ?? '', escalar: false, marcar: false, motivo: null, nota: null, redactadoPor: 'reglas', flags: ['cerebro:sin_respuesta'], llamadas: 0, historial: null };
        }
      }
    }
    // Q1: lo que el agente ya envió en la conversación (su historial): la referencia del motor no lo repite, y cuántas
    // frases se quitaron queda en la traza del turno (`ref_ya_enviada:N`).
    const dichos = (await this.agenteLlm.textosEnviados?.(trabajo.conversacionId)) ?? [];
    const quitadas = referenciaDelTurno(p.decision, !p.actual.identificada, dichos).quitadas;
    if (quitadas) p = { ...p, decision: { ...p.decision, flags: [...p.decision.flags, `${PREFIJO_REF_YA_ENVIADA}${quitadas}`] } };
    // el paso de la agenda de este turno (qué pide), si lo es.
    const pasoD196 = pasoD196DeFlags(p.decision.flags, PREFIJO_PREGUNTA_AGENDA, FLAG_AGENDA_D196);
    //: con la agenda en curso (la Agenda de la IA o), si este
    // mensaje los trae y lo toma otra regla (el precio, la salud, una persona) y lo redacta el modelo, al modelo va sin ellos
    // (un marcador en su lugar) y las partes quedan anotadas para no volver a pedirlas. Nunca sus valores.
    // Con la agenda en curso (también si aún no se pidieron: los da con la oferta delante); el formulario del anuncio que la
    // empieza sigue como en (seudonimizado).
    const conPerfilPedido = p.agenda?.enCurso === true;
    const delPerfil = conPerfilPedido && !p.decision.flags.includes(FLAG_AGENDA_PERFIL) ? perfilIaDelMensaje(p.agenda, trabajo.texto) : null;
    const conDatosDelPerfil = Boolean(delPerfil && delPerfil.partes.length);
    // con o sin la agenda en curso, si el mensaje trae un dato del perfil
    // (documento, fecha, correo, «mayor de edad», «me llamo…»), al modelo va sin ellos; también lo previo, lo importado de
    // Chatwoot y lo pendiente.
    const textoParaElModelo = conDatosDelPerfil ? textoSinElPerfil(trabajo.texto) : paraElModelo(trabajo.texto);
    if (conDatosDelPerfil && delPerfil && !delCerebro) {
      const perfil = PARTES_DEL_PERFIL.filter((x) => (p.agenda?.perfil ?? []).includes(x) || delPerfil.partes.includes(x));
      const anotadas = flagsDeAgenda({ servicio: null, dia: null, hora: null, nombre: false, perfil });
      p = { ...p, decision: { ...p.decision, flags: [...p.decision.flags.filter((f) => !f.startsWith(`${PREFIJO_AGENDA}perfil=`)), ...anotadas, FLAG_PERFIL_SIN_VALORES_AL_MODELO] } };
    }
    // S3d: en un turno de precio, lo que el catálogo del CRM marca como decible para lo que pregunta (solo eso puede decir).
    const pidePrecioTurno = (p.decision.flags.includes('precio_bloqueado') || preguntaPorPrecio(normalizar(trabajo.texto))) && !p.decision.escalar;
    // (C): el enfoque de saludo que el negocio definió para este anuncio o campaña (apagado por defecto en el CRM).
    const anuncioConEnfoque = p.anuncio ? await this.conEnfoqueDelAnuncio(p.anuncio) : null;
    const decibles = !delCerebro && !redaccion && pidePrecioTurno ? await this.preciosDeciblesDelTurno(trabajo.texto) : [];
    // S3a: lo que redactó el cerebro, con la forma de la redacción de siempre (`aplicarRedaccionModelo` aplica su traspaso).
    if (delCerebro) redaccion = redaccionDelCerebro(delCerebro);
    // (abuso clasificado por el modelo): cuenta en el contacto y, con los intentos anteriores, abre la pausa sin el
    // modelo (los mensajes siguientes los responde el motor durante ABUSO_PAUSA_MIN; lo protegido sigue).
    if (delCerebro?.abuso && redaccion && p.operacion?.abuso.activo !== false) {
      const cfg = p.operacion?.abuso ?? this.abuso.config;
      this.abuso.anotarSenal(claveContacto(trabajo), delCerebro.abuso, cfg);
      if ((p.cerebro?.abusoIntentos ?? 0) + 1 >= cfg.intentos) redaccion = { ...redaccion, flags: [...redaccion.flags, FLAG_PAUSA] };
    }
    // (protección de datos): el modelo registró la revocación de la autorización (registrar_solicitud_datos, que ya la anotó en el
    // CRM): la conversación del agente también queda sin autorización (como cuando la registraba la regla del motor).
    if (delCerebro?.flags.includes('solicitud_datos:revocar_autorizacion')) {
      await this.db
        .query(`UPDATE conversaciones SET consentimiento = 'rechazado' WHERE chatwoot_conversacion_id = $1`, [trabajo.conversacionId])
        .catch((error: unknown) => this.log.warn(`No se pudo anotar la revocación en ${trabajo.conversacionId}: ${String(error).slice(0, 120)}`));
    }
    else if (!redaccion) try {
      // la regla 6 depende de si la Agenda de la IA está encendida, y eso solo se sabía tras consultar
      // los horarios en los últimos 10 min: en un «hola» el modelo recibía «no tienes la agenda, una asesora confirma».
      await this.refrescarEstadoAgendaIa();
      redaccion = await this.agenteLlm.redactar({
        conversacionId: trabajo.conversacionId,
        texto: textoParaElModelo,
        contexto: p.contexto,
        respaldo: p.decision.respuesta ?? '',
        nombreChatwoot: trabajo.nombre,
        previos: p.previos?.map(paraElModelo),
        // H2: entra en el historial solo si el turno pasa la puerta y los topes, mensaje a mensaje.
        // solo lo que escribió el cliente (no los salientes del bot ni de las asesoras).
        importar: p.importar?.map((x) => (x.autor === 'cliente' ? { ...x, texto: paraElModelo(x.texto) } : x)),
        ...(p.pendientes?.length ? { pendientes: p.pendientes.map((x) => ({ ...x, texto: paraElModelo(x.texto) })) } : {}),
        inactivaHoras: p.inactivaHoras,
        // (F-02, F-03 y F-04): la agenda de la conversación, solo con el cerebro.
        ...(p.agenda !== undefined ? { agenda: p.agenda } : {}),
        // C6 (EVAL-REV A-13): si este turno es un paso de la agenda por código, lo que falta después de él.: la
        // pregunta del paso (el día y la franja, o los datos del perfil), que el código pone si el modelo no la hizo.
        ...(p.decision.flags.includes(FLAG_AGENDA) && !p.decision.escalar
          ? pasoD196
            ? { faltaParaAgendar: preguntaDelPaso(pasoD196), pasoAgenda: pasoD196 }
            : { faltaParaAgendar: faltaTrasEsteTurno(p.decision.flags, p.agenda ?? null) }
          : {}),
        // las reglas 6, 10 y 12 de las instrucciones y la verificación del paso de la agenda.
        ...(this.agendaTraspaso() ? { agendaTraspaso: true } : {}),
        // (2 y fase 2): el idioma y si la agenda de la IA está encendida (reglas 9 y 6 de las instrucciones).
        ...(p.idioma === 'en' ? { idioma: 'en' as const } : {}),
        ...(this.agendaIaVigente() ? { agendaIaActiva: true, agendaIaConfirma: this.agendaIaConfirma() } : {}),
        // la oferta de la Agenda de la IA: si lo redactado no nombra todos los horarios, sale el texto del código.
        ...(ofrecidasDeFlags(p.decision.flags).length && !p.decision.escalar && p.decision.respuesta
          ? { ofertaAgendaIa: { texto: p.decision.respuesta, inicios: ofrecidasDeFlags(p.decision.flags), ahora: relojAgenda.ahora() } }
          : {}),
        // IA28: la guía del turno (lo que decidió el motor y su texto como referencia) y si pasa a una persona.
        // C8 (EVAL-REV A-09): con la agenda, la guía recuerda el primer interés tras un desvío.
        // Q1: y no repite como referencia lo que el agente ya envió (su historial).
        // (conversación 47): al pasar a una asesora desde la agenda sin un cupo apartado, que no diga que eligió.
        guia: [
          guiaParaElModelo(p.decision, !p.actual.identificada, p.agenda ?? null, dichos),
          ...(traspasoSinReserva(p.decision, p.agenda) ? [GUIA_SIN_RESERVA] : []),
          // S3d: el precio decible del catálogo del CRM (el negocio lo encendió en el panel); ningún otro.
          ...(decibles.length ? [`Precio que el negocio permite decir (catálogo del negocio): ${decibles.map((d) => `${d.servicio}: ${d.texto}`).join(' · ')}. Ningún otro precio de servicio.`] : []),
        ].join('\n'),
        traspaso: p.decision.escalar,
        // IA28 (conv 439): un turno de precio sin traspaso: la respuesta lleva el valor de la asesoría y su abono.
        // Conv 447: también si el motor no lo reconoció como precio (lo pregunta el mensaje del cliente).
        ...(pidePrecioTurno ? { pidePrecio: true } : {}),
        // R11 (AB09): los cuidados publicados van en la referencia y su frase, tal cual, pasa la verificación.
        ...(p.decision.flags.includes(FLAG_CUIDADOS_MATERIAL) ? { indicacionesPublicadas: true } : {}),
        // P4 (K03): el abono de la asesoría es lo publicado; si lo del modelo se rechaza, sale eso.
        ...(p.decision.flags.includes(FLAG_ABONO_ASESORIA) && !p.decision.escalar ? { respaldoPublicado: true } : {}),
        ...(decibles.length ? { preciosDecibles: decibles } : {}),
        // ANUNCIO: el anuncio de origen (lo filtra agente-llm.ts; nunca es información publicada).
        ...(anuncioConEnfoque ? { anuncio: anuncioConEnfoque } : {}),
        // (F-03 y C4), cableado: el estado REAL de la cita y de la agenda (la guarda de la cita inventada y el validador).
        ...estadoRealDeLaAgenda(p.decision, p.agenda, p.citaConfirmadaIa === true, p.citaInicioIa ?? null),
      });
    } catch (error) {
      this.log.warn(`El modelo no pudo redactar en la conversación ${trabajo.conversacionId}; responde el motor: ${String(error)}`);
    }
    // ANUNCIO (conv 816): verificador del primer mensaje que solo saluda con anuncio. Si lo que escribió el
    // modelo no nombra el tema del anuncio, sale la respuesta del motor (saludo, la frase del anuncio y el aviso de datos).
    if (
      !delCerebro &&
      redaccion &&
      redaccion.redactadoPor === 'modelo' &&
      !redaccion.escalar &&
      p.decision.respuesta &&
      p.decision.flags.includes(FLAG_ANUNCIO_SALUDO) &&
      !mencionaElAnuncio(redaccion.texto, p.anuncio)
    ) {
      redaccion = { ...redaccion, texto: p.decision.respuesta, redactadoPor: 'reglas', flags: [...redaccion.flags, FLAG_ANUNCIO_SIN_MENCION], voz: null, historial: null, material: [] };
    }
    // (conversación 47, «Gracias por elegir ese espacio 🌸» sin ningún cupo apartado): en un traspaso desde la
    // agenda sin reserva, se quitan las frases que dicen que eligió o que se apartó un espacio; si no queda nada, el texto
    // del motor. El historial del modelo recibe lo mismo.
    if (redaccion && redaccion.redactadoPor === 'modelo' && traspasoSinReserva(p.decision, p.agenda)) {
      const limpio = sinEspacioElegido(redaccion.texto);
      if (limpio !== null) {
        const texto = limpio.trim() ? limpio : (p.decision.respuesta ?? '');
        const historial = redaccion.historial?.map((e, i, todas) => {
          if (e.rol !== 'assistant' || i !== todas.map((x) => x.rol).lastIndexOf('assistant')) return e;
          const h = sinEspacioElegido(e.texto);
          return h === null ? e : { ...e, texto: h.trim() ? h : (p.decision.respuesta ?? '') };
        });
        redaccion = { ...redaccion, texto, voz: null, historial: historial ?? null, flags: [...redaccion.flags, FLAG_SIN_ESPACIO_ELEGIDO] };
      }
    }
    // R4c (en vivo: «Ya tengo tus datos, Maria 🌸 Solo me falta que me digas cuál de estos espacios quieres:
    // [lista] Una persona del equipo te escribe…»): en un traspaso desde la agenda, lo redactado no le pide que elija un horario
    // ni repite la lista (ya no lo va a agendar la IA). Se quitan esas frases; si no queda nada, el texto del motor.
    if (redaccion && redaccion.redactadoPor === 'modelo' && p.decision.escalar && p.decision.flags.includes(FLAG_AGENDA)) {
      const limpio = sinPedirElegir(redaccion.texto);
      if (limpio !== null) {
        const texto = limpio.trim() ? limpio : (p.decision.respuesta ?? '');
        const historial = redaccion.historial?.map((e, i, todas) => {
          if (e.rol !== 'assistant' || i !== todas.map((x) => x.rol).lastIndexOf('assistant')) return e;
          const h = sinPedirElegir(e.texto);
          return h === null ? e : { ...e, texto: h.trim() ? h : (p.decision.respuesta ?? '') };
        });
        redaccion = { ...redaccion, texto, voz: null, historial: historial ?? null, flags: [...redaccion.flags, FLAG_SIN_PEDIR_ELEGIR] };
      }
    }
    // IA28: la acción del motor manda y el texto es del modelo (o una frase neutra que pasa a una persona).
    // la marca «agendar» (también la del modelo) es `ia-agendando` y sin nota (marcarEnSilencio).
    // R11c (F1): con lo que escribió el cliente (la ráfaga), para saber si cuenta un síntoma (la línea de urgencias).
    const aplicadaModelo: Decision = aplicarRedaccionModelo(
      p.decision,
      redaccion ?? { texto: '', escalar: false, motivo: null, flags: ['llm_error'] },
      !p.actual.identificada,
      !p.contactoConocido,
      unirRafaga(p.previos ?? [], trabajo.texto),
    );
    // (punto 9, oferta directa; e2e con el modelo real: tras «¿Cuánto cuesta…?» → «sí» salió «¿Qué día te queda
    // mejor y en qué franja…?»): si el modelo marcó «agendar» fuera de un paso de la agenda y la Agenda de la IA está
    // encendida, el mismo mensaje lleva los tres horarios del código (nunca «qué día te queda bien»).
    // S3a: con el cerebro, nada de la agenda por código (sus herramientas ofrecen, apartan y confirman).
    const aplicada: Decision = delCerebro
      ? aplicadaModelo
      : conPeticionDeConfirmar(p.agenda ?? null, p.decision, conPreguntaParaQuien(p.agenda ?? null, p.decision, await this.conOfertaDirectaIa(trabajo, p, aplicadaModelo)));
    const ofertaDirecta = aplicada !== aplicadaModelo;
    // el saludo del modelo con la franja de la ciudad del negocio (o la del cliente), no la que adivine.
    const delModelo = !!redaccion && redaccion.texto !== p.decision.respuesta && redaccion.redactadoPor !== 'reglas';
    const ahoraSaludo = relojNatural.ahora();
    // C4 (EVAL-REV A-11): y la bienvenida según lo que se sabe de quien escribe (neutra si no se sabe).
    // (punto 18): una sola frase de saludo (sin «Espero que estés muy bien. Qué gusto saludarte…» apilados).
    // (agente con IA): con el cerebro, su texto tal cual (ni el saludo por la franja, ni la bienvenida según el
    // género que leía una regex, ni la traducción por diccionario: el modelo ya escribe en su idioma).
    const redactada: Decision =
      !delCerebro && delModelo && aplicada.respuesta ? { ...aplicada, respuesta: unSoloSaludo(bienvenidaSegunGenero(conLaFranjaDelNegocio(aplicada.respuesta, trabajo.texto, ahoraSaludo), p.saludo)) } : aplicada;
    // en inglés, lo que salió por código (plantillas, el repaso) también en inglés.
    const enIdioma = delCerebro ? redactada : conIdioma(redactada, p.idioma ?? 'es');
    // (F-06), cableado: `aplicarRedaccionModelo` deja la memoria `agenda:nat=…` sobre lo que redactó el modelo; si aquí
    // cambió el texto (la oferta directa, la pregunta de para quién, el saludo, el idioma), se rehace sobre lo que de verdad
    // se envía.
    const conMemoria: Decision =
      enIdioma.respuesta !== aplicadaModelo.respuesta ? { ...enIdioma, flags: conMemoriaDeLoEnviado(p.decision, enIdioma.flags, enIdioma.respuesta) } : enIdioma;
    // S3c; deshace en este punto): el primer mensaje de la conversación dice que es el asistente virtual
    // del negocio, lo escriba el modelo, el cerebro o, si fallaron, el motor.
    // Sandbox: solo si este mensaje la lleva (`identificarse`), con el texto del CRM si lo hay.
    const identificada: Decision = conIdentificacionDelPrimero(conMemoria, p.identificarse ?? !p.actual.identificada, p.idioma ?? 'es', textoDeIdentificacion(p.contexto.ajustes, p.idioma ?? 'es'), this.configIa.actual.comportamiento.nombreAsistente ?? null, datosDelNegocio(this.configIa.actual).nombre);
    // (conversación 3655): un cierre o un saludo idéntico al último mensaje del agente no se repite (otra frase de las
    // del motor o, si ya se dijeron todas, nada). Lo que se envía es entonces texto del código: su voz sale de él.
    const sinRepetir = identificada.escalar ? null : cierreSinRepetir(identificada.respuesta, identificada.flags, dichos);
    const decision: Decision = sinRepetir ? { ...identificada, respuesta: sinRepetir.respuesta, flags: [...identificada.flags, sinRepetir.flag] } : identificada;
    // los datos que el resumen le lee no van a la base (con el cerebro, los de su turno, solo en memoria).
    const datosDelResumen = delCerebro?.datos ?? p.agenda?.datosRecordadosIa ?? null;
    // la nota de voz de lo que redactó el modelo sale de su texto SIN restaurar (con el
    // saludo si es el primer mensaje, como aplicarRedaccion): nunca va a la TTS un texto del modelo ya restaurado.
    // Si respondió el motor, de su respuesta. («afirmar»): un texto escrito por código
    // (`redactadoPor: 'reglas'`: plantilla de las asesoras, respuesta neutra, opción por defecto, texto fijo de la
    // verificación) no trae `voz`; su nota sale de la respuesta final, como la del motor (textoParaVoz vuelve a
    // quitar los nombres conocidos y toda frase con un dato personal). Paso a personas: nunca voz (razonDeVoz).
    const propia = sinRepetir !== null || ofertaDirecta || !redaccion || redaccion.texto === p.decision.respuesta || redaccion.redactadoPor === 'reglas';
    // con el cerebro con herramientas la redacción no trae `voz` (`redaccionDelCerebro`), y desde que se
    // encendió no salía ninguna nota de voz aunque el cliente mandara audios: su nota sale de la respuesta final, como la de
    // un texto del código (textoParaVoz quita nombres y datos; razonDeVoz decide si va).
    const baseVoz = baseDeLaVoz({ propia: propia || delCerebro !== null, respuesta: decision.respuesta, vozModelo: redaccion?.voz ?? null }, (v) => bienvenidaSegunGenero(conLaFranjaDelNegocio(v, trabajo.texto, ahoraSaludo), p.saludo));
    const vozTurno = p.idioma === 'en' ? null : this.vozDelTurno(decision, baseVoz, trabajo, p.contexto, p.preferenciaAudio ?? null);
    const voz = vozTurno?.texto ?? null;
    //: la marca «agendar» que pone el
    // modelo es `ia-agendando` (sin nota) solo si la IA agenda por código: el cerebro está cargado y el calendario dice EN
    // ESTE TURNO que está encendido (no la caché de 10 min). Si no, o si el calendario no responde, `agenda-asesora` y la
    // nota: nadie agenda por ella.
    const marcaAgendar = decision.marca && decision.motivo === 'agendar' && !decision.flags.includes(FLAG_IA_AGENDANDO) && (this.agenteLlm.cerebroCargado?.() ?? false);
    const iaAgenda = marcaAgendar && (await this.calendarioEncendido(trabajo));
    const conMarcaIa: Decision = iaAgenda ? { ...decision, flags: [...decision.flags, FLAG_IA_AGENDANDO] } : decision;
    const guardados = conOfertaDeAgenda(flagsGuardados(conMarcaIa), decision.respuesta);
    const flags = [...(voz ? [...guardados, FLAG_CON_VOZ, ...(p.preferenciaAudio === 'si' ? [FLAG_VOZ_FORZADA] : [])] : guardados), ...(vozTurno?.flags ?? [])];
    // el resumen del modelo va en la nota del paso a personas o en la de la marca.
    const nota = decision.nota ?? (redaccion?.escalar || redaccion?.marcar ? redaccion.nota : null);
    const llamadas = redaccion?.llamadas ?? 0;
    // T2: las llamadas al modelo de este turno cuentan para el tope por contacto (el de la conversación sale de la base).
    this.abuso.anotarLlamadas(claveContacto(trabajo), llamadas, p.operacion?.abuso);

    // H-J (verificador r4b): el nombre recordado («me llamo Marcela») también se tapa en el historial del modelo.
    const nombreRecordado = await this.nombreRecordadoParaTapar(trabajo.conversacionId);
    return this.db.transaccion(async cliente => {
      // Mismo orden de candados que al decidir: conversación y luego turno.
      await cliente.query(`SELECT 1 FROM conversaciones WHERE chatwoot_conversacion_id = $1 FOR UPDATE`, [trabajo.conversacionId]);
      const fila = await cliente.query<{ estado: string }>(`SELECT estado FROM turnos WHERE id = $1 FOR UPDATE`, [p.turnoId]);
      const estado = fila.rows[0]?.estado ?? 'desaparecido';
      if (estado !== 'redactando') {
        this.log.warn(`Turno ${p.turnoId} ya no estaba redactando (${estado}): se descarta lo que redactó el modelo.`);
        return { final: { estado: 'repetido' as const, motivo: `retomado mientras redactaba (${estado})` } };
      }
      if (decision.escalar) {
        await cliente.query(
          `UPDATE conversaciones SET estado = 'escalada', motivo_escalado = $2, actualizada_en = now() WHERE chatwoot_conversacion_id = $1`,
          [trabajo.conversacionId, decision.motivo],
        );
      }
      await cliente.query(
        // las marcas del antispam (huella y ruido) se pusieron al decidir; la redacción no las borra.
        // T2: tampoco las de la protección contra abuso (`abuso:…`), sin repetirlas si la redacción ya las trae.:
        // ni las señales de contestador automático (`contestador:…`), que cuentan en los mensajes siguientes.
        `UPDATE turnos SET estado = 'decidido', motivo = $2, flags = $3::jsonb || COALESCE((SELECT jsonb_agg(f) FROM jsonb_array_elements_text(turnos.flags) AS f WHERE f LIKE 'huella:%' OR f = 'spam:ruido' OR ((f LIKE 'abuso:%' OR f LIKE 'contestador:%') AND NOT ($3::jsonb ? f))), '[]'::jsonb), escalar = $4, respuesta_pendiente = $5,
           redactado_por = $6, nota_pendiente = $7, llamadas_modelo = $8
         WHERE id = $1`,
        // a la base, la respuesta sin los valores del resumen (lo que se envía va en memoria, en `turno`).
        [p.turnoId, decision.motivo, JSON.stringify(flags), decision.escalar, respuestaParaLaBase(decision.respuesta, datosDelResumen), redaccion?.redactadoPor ?? 'reglas', nota, llamadas],
      );
      // S3a: los mensajes que llegaron mientras el cerebro generaba ya quedan respondidos por este turno: `omitido` con
      // `rafaga_agrupada` (también si su trabajo ya esperaba, `esperando`), para que sus propios turnos no los respondan otra vez.
      const absorbidos = (delCerebro?.mensajesNuevos ?? []).map((m) => m.id).filter((id): id is string => Boolean(id) && id !== trabajo.mensajeId);
      for (const id of absorbidos) {
        await cliente.query(
          `INSERT INTO turnos (id, chatwoot_mensaje_id, chatwoot_conversacion_id, estado, motivo, flags, terminado_en)
           VALUES ($1, $2, $3, 'omitido', $4, $5::jsonb, now())
           ON CONFLICT (chatwoot_mensaje_id) DO UPDATE SET estado = 'omitido', motivo = EXCLUDED.motivo, flags = EXCLUDED.flags, terminado_en = now()
           WHERE turnos.estado = 'esperando'`,
          [randomUUID(), id, trabajo.conversacionId, MOTIVO_RAFAGA_AGRUPADA, JSON.stringify([MOTIVO_RAFAGA_AGRUPADA, `rafaga_en:${trabajo.mensajeId}`, 'cerebro:mensajes_nuevos'])],
        );
      }
      // (producción, conversaciones 3654 y 3658): y salen de la ráfaga en espera. Antes seguían en
      // `conversaciones.rafaga_en_espera` con su hora: el siguiente mensaje del cliente se unía a ellos, la ráfaga se
      // disparaba por el tope contado desde el mensaje ya respondido y su texto se respondía otra vez («Para diciembre aún no
      // tengo cupos» y, 27 s después, otra respuesta al mismo «este mes no estoy en el país»).
      if (absorbidos.length) await this.quitarDeLaEspera(cliente, trabajo.conversacionId, absorbidos);
      return {
        turno: {
          id: p.turnoId,
          estado: 'decidido',
          escalar: decision.escalar,
          motivo: decision.motivo,
          respuesta_pendiente: decision.respuesta,
          nota_pendiente: nota,
          llamadas_modelo: llamadas,
          flags,
          atributos: p.atributos,
          // AGN (punto 1c): al historial del modelo, lo que de verdad se le envió (no lo que el modelo escribió).
          // A-HIST H1: si respondió el código (plantilla, respaldo, agenda, verificación), sus entradas con la misma puerta.
          // (F-04), cableado: con el nombre y los apellidos validados por el extractor, que también se tapan.
          historial: redaccion?.historial
            ? historialConLoEnviado(
                redaccion.historial,
                decision.respuesta === null ? null : sinLosDatosDelResumen(decision.respuesta),
                nombresParaElHistorial([p.contexto.persona.nombre, trabajo.nombre, nombreRecordado], p.agenda),
                datosConocidos(p.agenda),
              )
            : this.historialDeCodigo(trabajo, decision, p.contexto, p.agenda ?? null),
          voz,
          ...(p.reenviarAudio ? { reenviarAudio: p.reenviarAudio } : {}),
          // (conversación 3464): lo que se leyó en las fotos que piden a una persona (el comprobante, con su
          // monto, fecha, medio, destino y referencia, por verificar) va también en la nota del traspaso que decidió el modelo.
          // Antes solo llegaba por el camino de reglas. Solo en memoria, como allí.
          ...notaFotoDelTrabajo(trabajo),
          material: redaccion?.material ?? [],
          ...(absorbidos.length
            ? { absorbidos, absorbidosTexto: (delCerebro?.mensajesNuevos ?? []).filter((m) => m.id && absorbidos.includes(m.id)).map((m) => m.texto) }
            : {}),
        },
      };
    });
  }

  /**
   * El mensaje ya tenía turno: es una reentrega o un reintento. Un turno
   * retomado ya decidido vuelve a mirar el corte antes de enviar (
   * F): pudo pasar un buen rato desde que se decidió.
   */
  /**
   * un turno decidido que se retoma (un envío que falló y se reintenta) lee su respuesta de la base, que guarda el
   * resumen SIN los datos (`respuestaParaLaBase`). Si es ese resumen, se le vuelven a poner los datos desde la memoria
   * volátil (C3), solo si al quitárselos queda exactamente lo guardado; si no hay memoria, sale el resumen sin los datos.
   */
  private async conLosDatosDelResumen(conversacionId: string, turno: Pick<FilaTurno, 'respuesta_pendiente' | 'flags'>): Promise<string | null> {
    const guardada = turno.respuesta_pendiente;
    const inicio = (turno.flags ?? []).find((f) => f.startsWith(PREFIJO_INICIO))?.slice(PREFIJO_INICIO.length);
    if (!guardada || !inicio || !(turno.flags ?? []).some((f) => f.startsWith(PREFIJO_PIDE_CONFIRMAR))) return guardada;
    const datos = (await this.historial?.datosAgendaRecordados(conversacionId)) ?? null;
    const conDatos = datos ? textoResumenConDatos(inicio, datos) : null;
    return conDatos && sinLosDatosDelResumen(conDatos) === guardada ? conDatos : guardada;
  }

  private async retomar(
    cliente: PoolClient,
    trabajo: TrabajoTurno,
  ): Promise<{ final: ResultadoTurno } | { turno: FilaTurno } | { esperando: string } | { reanudar: TurnoPorReanudar }> {
    const existente = await cliente.query<FilaTurno>(
      `SELECT id, estado, escalar, motivo, respuesta_pendiente, nota_pendiente, llamadas_modelo, flags FROM turnos WHERE chatwoot_mensaje_id = $1 FOR UPDATE`,
      [trabajo.mensajeId],
    );
    const turno = existente.rows[0];
    if (!turno) throw new Error(`turno del mensaje ${trabajo.mensajeId} desaparecido`);
    if (FINALES.has(turno.estado)) return { final: { estado: 'repetido', motivo: `ya ${turno.estado}` } };
    if (turno.estado === 'esperando') return { esperando: turno.id };
    if (turno.estado === 'decidido') return { turno: { ...turno, respuesta_pendiente: await this.conLosDatosDelResumen(trabajo.conversacionId, turno), retomado: true } };
    if (turno.estado === 'redactando') {
      // Un intento anterior se cortó mientras redactaba el modelo: responde el
      // motor con lo que ya había decidido (guardado al decidir). Si aquel
      // intento sigue vivo, su cierre verá que ya no está `redactando` y
      // descartará lo suyo.
      await cliente.query(
        `UPDATE turnos SET estado = 'decidido', flags = flags || '["llm_interrumpido"]'::jsonb WHERE id = $1`,
        [turno.id],
      );
      return { turno: { ...turno, estado: 'decidido', flags: [...(turno.flags ?? []), 'llm_interrumpido'], retomado: true } };
    }

    // `enviando`: un intento anterior se cortó a mitad del envío.
    // un turno que pasaba a personas (riesgo vital o
    // cualquier motivo) no se degrada a «incierto»/«revisar-agente»: se
    // reanuda con su motivo, su etiqueta y su nota (sin repetir la nota si ya
    // se escribió) y, en una conversación atendida, sin reasignar ni reabrir.
    // La respuesta al cliente nunca se reenvía: si no consta que salió, la
    // nota lo dice.
    if (turno.escalar) {
      const flags = turno.flags ?? [];
      // H3: si se decidió no enviar (una persona la tomó), no hay respuesta dudosa.
      const omitida = flags.some((f) => f.startsWith(PREFIJO_OMITIDO));
      const pendiente = turno.respuesta_pendiente !== null && !flags.includes(PASO_RESPUESTA_ENVIADA) && !omitida;
      // con riesgo vital, si Chatwoot rechazó el envío (4xx/5xx), se reenvía el texto; solo un plazo vencido deja la duda.
      const reenviar = pendiente && turno.motivo === 'riesgo_vital' && flags.includes(PASO_ENVIO_FALLIDO);
      return { reanudar: { ...turno, incierto: pendiente && !reenviar, reenviar } };
    }
    // EVAL-REV A3 (auditoría, punto 9): tras el traspaso, un acuse que quedó a medias (no se sabe si salió) no vuelve a
    // pasar la conversación a personas (ya es de ellas; una nota de traspaso nueva reiniciaría la vigilancia del CRM):
    // queda `omitido` con FLAG_ACUSE_INCIERTO. Si llevaba una nota (pago, datos) que no consta escrita, se intenta una vez.
    const tras = turno.flags ?? [];
    // R11c Q5: «es urgente» tras el traspaso (FLAG_URGENTE_TRAS_TRASPASO), como el acuse.
    if (tras.includes(FLAG_ACUSE_TRASPASO) || tras.includes(FLAG_INFO_TRAS_TRASPASO) || tras.includes(FLAG_URGENTE_TRAS_TRASPASO) || conNotaTrasTraspaso(tras)) {
      const nota = tras.includes(PASO_NOTA_ESCRITA) ? null : notaTrasTraspaso(tras);
      if (nota) await this.chatwoot.nota(trabajo.conversacionId, nota).catch((error) => this.log.warn(`Nota tras el traspaso al reanudar en ${trabajo.conversacionId}: ${String(error).slice(0, 160)}`));
      // (opción C): la etiqueta `pidio-urgente` (sumarla otra vez no cambia nada).
      if (tras.includes(FLAG_URGENTE_TRAS_TRASPASO)) await this.chatwoot.sumarEtiquetas(trabajo.conversacionId, [ETIQUETA_PIDIO_URGENTE]).catch((error) => this.log.warn(`No se pudo etiquetar ${trabajo.conversacionId}: ${String(error).slice(0, 160)}`));
      await cliente.query(
        `UPDATE turnos SET estado = 'omitido', flags = flags || $2::jsonb, respuesta_pendiente = NULL, nota_pendiente = NULL, terminado_en = now() WHERE id = $1 AND estado = 'enviando'`,
        [turno.id, JSON.stringify([...(tras.includes(FLAG_ACUSE_TRASPASO) && turno.respuesta_pendiente !== null ? [FLAG_ACUSE_INCIERTO] : []), ...(nota ? [PASO_NOTA_ESCRITA] : [])])],
      );
      return { final: { estado: 'omitido', motivo: turno.motivo } };
    }
    // una marca sin respuesta (contenido sexual repetido) no tenía nada que enviar: no hay
    // duda que pasar a personas. Queda `omitido` (la etiqueta ya la puso la primera vez).
    if (turno.respuesta_pendiente === null) {
      await cliente.query(
        `UPDATE turnos SET estado = 'omitido', motivo = $2, respuesta_pendiente = NULL, nota_pendiente = NULL, terminado_en = now() WHERE id = $1 AND estado = 'enviando'`,
        [turno.id, turno.motivo],
      );
      return { final: { estado: 'omitido', motivo: turno.motivo } };
    }
    await cliente.query(
      `UPDATE turnos SET estado = 'incierto', motivo = 'incierto', respuesta_pendiente = NULL, nota_pendiente = NULL, terminado_en = now() WHERE id = $1`,
      [turno.id],
    );
    await cliente.query(
      `UPDATE conversaciones SET estado = 'escalada', motivo_escalado = 'incierto', actualizada_en = now() WHERE chatwoot_conversacion_id = $1`,
      [trabajo.conversacionId],
    );
    // Dentro de la transacción del turno.
    await this.pasarAPersonas(trabajo.conversacionId, 'incierto', null, [], cliente);
    return { final: { estado: 'incierto', motivo: 'incierto' } };
  }

  private async ejecutar(trabajo: TrabajoTurno, turno: FilaTurno): Promise<ResultadoTurno> {
    // (transparencia): lo decidido, para la traza (el estado final lo pone `procesar`).
    const notas = cronometroDelTurno()?.notas;
    if (notas) notas['turno'] = { id: turno.id, escalar: turno.escalar, motivo: turno.motivo, respuesta: turno.respuesta_pendiente, flags: turno.flags ?? [] };
    const conversacionId = trabajo.conversacionId;
    // Lo que pasó por el modelo pudo tardar hasta 20 s desde que se miró el
    // corte: se vuelve a mirar antes de enviarlo. siempre que el turno haya pasado por
    // `redactando` —también si la llamada falló o venció, o si se omitió— y
    // siempre que lo retome un reintento. Antes de marcar `enviando`: si el
    // CRM no responde, el turno sigue `decidido` y la cola lo reintenta.
    const mirarCorte = turno.respuesta_pendiente !== null && (pasoPorElModelo(turno) || pasoPorElCerebro(turno) || turno.retomado === true || (turno.flags ?? []).includes(FLAG_CON_VOZ) || (turno.flags ?? []).includes(FLAG_QUE_SIGA_LA_IA));
    // (auditoría): la nota de voz se genera PRIMERO (hasta 8 s) y el corte y la relectura H3
    // se miran DESPUÉS, justo antes de enviar: una asesora que toma la conversación o un corte activado
    // mientras ElevenLabs responde se ven. Se espera antes de marcar `enviando` (el texto sale primero y
    // el audio justo detrás, sin alargar la ventana `incierto`). Nunca lanza (fallo abierto: `null`).
    // el audio del turno: el aprobado de la biblioteca si la respuesta explica su tema, o la voz sintética
    // si le tocaba y no repite un texto ya enviado (Voz.notaDelTurno). Nunca lanza.
    const audio = turno.respuesta_pendiente !== null && !turno.escalar && this.voz
      ? await medirEtapa('voz', () => notaDeVozDelTurno(this.voz!, { conversacionId, turnoId: turno.id, respuesta: turno.respuesta_pendiente!, voz: turno.voz ?? null, motivo: turno.motivo, flags: turno.flags ?? [], forzar: (turno.flags ?? []).includes(FLAG_VOZ_FORZADA) }))
      : null;
    // H3: justo antes de enviar, ¿sigue siendo del bot? Una persona pudo tomarla mientras el modelo
    // o el motor decidía. Con riesgo vital se envía igual (el texto de ayuda no se calla).
    const releer = turno.respuesta_pendiente !== null && turno.motivo !== 'riesgo_vital';
    // C7 (EVAL-REV A-06): ¿llegó un mensaje más nuevo del cliente mientras el modelo redactaba? Solo con la espera de
    // la ráfaga encendida, en un turno que pasó por el modelo o la voz (esos frenan la ráfaga siguiente) y que no pasa a
    // una persona: un traspaso, una urgencia o el riesgo vital salen igual.
    const espera = this.esperaRafaga();
    const mirarNuevos =
      espera !== null && turno.respuesta_pendiente !== null && !turno.escalar && turno.motivo !== 'riesgo_vital' && trabajo.retomaDe === undefined &&
      (pasoPorElModelo(turno) || (turno.flags ?? []).includes(FLAG_CON_VOZ));
    // (latencia): las tres comprobaciones antes de enviar (el corte del CRM, la relectura de Chatwoot y los mensajes más
    // nuevos) son lecturas independientes: a la vez. Se aplican en el mismo orden de siempre (corte > tomada > nuevo).
    const [corte, relectura, masNuevos] = await medirEtapa('comprobaciones_envio', () =>
      Promise.all([
        mirarCorte ? this.corteActivo(trabajo) : Promise.resolve(false),
        releer
          ? this.razonParaNoEnviar(
              trabajo,
              (turno.flags ?? []).includes(FLAG_TRAS_FUERA_DE_HORARIO) || (turno.flags ?? []).includes(FLAG_ACUSE_TRASPASO) || (turno.flags ?? []).includes(FLAG_INFO_TRAS_TRASPASO) || (turno.flags ?? []).includes(FLAG_URGENCIAS_TRAS_TRASPASO) || (turno.flags ?? []).includes(FLAG_URGENTE_TRAS_TRASPASO),
            )
          : Promise.resolve(null),
        mirarNuevos ? this.mensajesMasNuevos(trabajo) : Promise.resolve([] as string[]),
      ]),
    );
    const cortado = mirarCorte && corte;
    const tomada = !cortado ? relectura : null;
    const nuevo = !cortado && !tomada ? masNuevos.filter((id) => !(turno.absorbidos ?? []).includes(id)) : [];
    const marcado = await this.db.query(`UPDATE turnos SET estado = 'enviando' WHERE id = $1 AND estado = 'decidido'`, [turno.id]);
    if ((marcado.rowCount ?? 0) === 0) return { estado: 'repetido', motivo: 'otro intento lo está ejecutando' };
    if (cortado) return this.cortar(trabajo, turno);
    if (tomada) return this.omitir(trabajo, turno, tomada);
    if (nuevo.length && espera && (await this.cederAlMensajeNuevo(trabajo, turno, espera))) return { estado: 'omitido', motivo: MOTIVO_MENSAJE_NUEVO };

    let respuestaId: string | null = null;
    // IA28: no puede escuchar los audios: la última respuesta que salió en audio, en texto, antes de la de este turno.
    if (turno.reenviarAudio) {
      await this.chatwoot
        .enviar(conversacionId, turno.reenviarAudio)
        .catch((error) => this.log.warn(`No salió en texto la respuesta que antes fue en audio en ${conversacionId}: ${String(error).slice(0, 160)}`));
    }
    if (turno.respuesta_pendiente) {
      // (1; confirmado por el negocio: «que no se dupliquen texto y audio»):
      // con nota de voz, va SOLO el audio (antes salían el texto y, detrás, el mismo texto en audio). Solo la lleva quien mandó
      // una nota de voz o la pidió (`razonDeVoz`, `audioAlFinal`): a quien escribe, siempre texto. Lo que no puede ir en audio (un enlace, el aviso de datos) sale en texto, y el texto entero queda
      // en una nota privada para la asesora. Si la nota de voz no sale, sale el texto (fallo abierto).
      // el audio aprobado de la biblioteca no dice la respuesta (explica el tema): la respuesta sale entera por
      // escrito y el audio detrás, como lo diseñó. Lo de abajo (solo el audio) es para la voz de esta respuesta.
      const deBiblioteca = audio !== null && !turno.escalar && esAudioDeBiblioteca(audio);
      const idVoz = audio && !turno.escalar && !deBiblioteca ? await this.enviarNotaDeVoz(conversacionId, turno, audio) : null;
      if (deBiblioteca) {
        respuestaId = await this.enviarRespuesta(conversacionId, turno);
        await this.enviarNotaDeVoz(conversacionId, turno, audio);
      } else if (idVoz) {
        respuestaId = idVoz;
        // (F1): la voz no dice algo de la respuesta (un dato que `textoParaVoz` quitó). (propuesta; el negocio: «que no
        // se dupliquen texto y audio»): detrás del audio salen SOLO esas frases (antes, el texto completo, que repetía lo que el
        // audio ya decía), junto con lo que no va en audio (un enlace, el aviso de datos). Como C-06: el texto entero queda en la
        // nota para la asesora.
        const respuesta = turno.respuesta_pendiente;
        {
          await this.marcarPaso(turno, PASO_SOLO_AUDIO, idVoz).catch((error) => this.log.warn(`No se pudo anotar el audio del turno ${turno.id}: ${String(error).slice(0, 160)}`));
          const sinDecir = (turno.flags ?? []).includes(FLAG_VOZ_CON_TEXTO) ? fueraDeLaVoz(formatearMensaje(respuesta), turno.voz ?? '', []).frases : [];
          const resto = [...sinDecir, textoFueraDelAudio(respuesta)].filter((p): p is string => Boolean(p)).join('\n\n') || null;
          if (resto) {
            await this.chatwoot
              .enviar(conversacionId, resto)
              .catch((error) => this.log.warn(`No salió el texto que acompaña la nota de voz en ${conversacionId} (el audio sí): ${String(error).slice(0, 160)}`));
          }
          await this.chatwoot
            .nota(conversacionId, `${NOTA_TEXTO_DEL_AUDIO}${respuesta}`)
            .catch((error) => this.log.warn(`No se pudo dejar el texto del audio en la nota de ${conversacionId}: ${String(error).slice(0, 160)}`));
        }
      } else {
        respuestaId = await this.enviarRespuesta(conversacionId, turno);
        // en un turno que pasa a personas, que la respuesta ya salió queda guardado antes
        // de seguir. Si la nota o «abrir» fallan, el reintento sabe que no hay nada dudoso.
        if (turno.escalar) await this.marcarPaso(turno, PASO_RESPUESTA_ENVIADA, respuestaId);
      }
      // (cerebro): y el material que pidió la respuesta (apagado por defecto). Nunca lanza.
      if (turno.material?.length && !turno.escalar) await this.enviarMaterial(conversacionId, turno, turno.material);
    }
    // El historial del modelo, solo con la respuesta ya enviada (H9), y antes
    // de dar el turno por terminado: el siguiente mensaje de la persona espera
    // a que este acabe y así ya la ve. Si Redis falla, se sigue sin historial.
    if (turno.historial && respuestaId !== null) await this.agenteLlm.recordar(conversacionId, trabajo.mensajeId, turno.historial, Number(respuestaId));
    // con el área encendida, los atributos (con el área) van ANTES del paso a personas,
    // para que la conversación llegue al reparto ya clasificada. Apagado, donde siempre (al final).
    // Solo en el traspaso: en un turno normal, un POST más antes de cerrar el
    // turno abriría una ventana de «incierto» sin necesidad (A-AREA).
    const atributosAntes = this.modoArea() !== 'apagado' && turno.escalar;
    if (atributosAntes) await this.ponerAtributos(conversacionId, turno.atributos);
    // Paso a personas idempotente. Con riesgo vital en una conversación que ya atiende
    // una persona: nota y etiqueta, sin reasignar ni reabrir.
    if (turno.escalar) await this.avisar(trabajo, turno);
    // marca para el equipo, sin abrir ni reasignar (el agente sigue con la conversación).
    else if ((turno.flags ?? []).includes(FLAG_MARCA)) await this.marcarEnSilencio(trabajo, turno);
    // EVAL-REV A3 (cambio 1): tras el traspaso, la nota de un pago (URGENTE) o de sus datos (protección de datos). La alerta es del CRM.
    else if (conNotaTrasTraspaso(turno.flags ?? [])) await this.notaTrasElTraspaso(trabajo, turno);
    // una marca sin respuesta (contenido sexual repetido) no envió nada: `omitido`.
    const estado = turno.escalar ? 'escalado' : turno.respuesta_pendiente ? 'enviado' : 'omitido';
    await this.db.query(
      `UPDATE turnos SET estado = $2, respuesta_chatwoot_id = $3, respuesta_pendiente = NULL, nota_pendiente = NULL, terminado_en = now() WHERE id = $1`,
      [turno.id, estado, respuestaId],
    );
    // Después de responder y fuera del estado del turno: si fallan, la
    // cliente ya tiene su respuesta y no se reintenta por esto.
    if (!atributosAntes) await this.ponerAtributos(conversacionId, turno.atributos);
    return { estado, motivo: turno.motivo };
  }

  /**
   *: ¿se atiende este mensaje como en una conversación del bot
   * aunque esté escalada? Solo si (1) la pasó al equipo el horario de la IA (`motivo_escalado` MOTIVO_FUERA_DE_HORARIO;
   * con otro motivo, o resuelta, lo de hoy), (2) sigue en `pending` u `open` y sin `ia-apagada`, (3) el mensaje (o la
   * ráfaga) es riesgo vital o urgencia —los mismos detectores que usa el motor—, y (4) nadie del equipo le escribió desde ese traspaso. Lo decide del todo la decisión de hoy
   * (`excepcionDeHorario`): si no es una de las dos, se vuelve a lo de hoy con personas.
   */
  private async atenderTrasHorario(
    cliente: PoolClient,
    trabajo: TrabajoTurno,
    fila: { motivo_escalado?: string | null },
    actual: EstadoConversacion,
    previos: readonly string[],
    plan: PlanHistorial | null,
    iaApagada: boolean,
  ): Promise<boolean> {
    if (iaApagada || actual.estado !== 'escalada' || fila.motivo_escalado !== MOTIVO_FUERA_DE_HORARIO) return false;
    if (trabajo.estadoChatwoot !== 'pending' && trabajo.estadoChatwoot !== 'open') return false;
    const puede = [riesgoVital, hayEmergencia].some((detector) => enRafaga(detector, trabajo.texto, previos));
    if (!puede) return false;
    return !(await this.personaEscribioTrasHorario(cliente, trabajo, plan));
  }

  /**
   * ¿le escribió una persona del equipo después del traspaso por horario? Mira los mensajes que leyó
   * el usuario técnico de lectura (H2, si está configurado) y la relectura de la conversación (el último saliente);
   * cuenta lo posterior al mensaje que causó ese traspaso (el último turno con MOTIVO_FUERA_DE_HORARIO). Lo de antes
   * (una asesora que la atendió ayer) no cuenta. Falla abierto: si Chatwoot no responde, nadie escribió (se atiende).
   */
  private async personaEscribioTrasHorario(cliente: PoolClient, trabajo: TrabajoTurno, plan: PlanHistorial | null): Promise<boolean> {
    const fila = await cliente.query<{ id: string | null }>(
      `SELECT max(chatwoot_mensaje_id)::text AS id FROM turnos WHERE chatwoot_conversacion_id = $1 AND motivo = $2`,
      [trabajo.conversacionId, MOTIVO_FUERA_DE_HORARIO],
    );
    const desde = Number(fila.rows[0]?.id ?? 0) || 0;
    return this.personaEscribioDesde(trabajo, plan, desde, false, 'tras el traspaso por horario; se atiende como hoy');
  }

  /**
   * ¿Le escribió una persona del equipo (no un usuario técnico) después del mensaje `desde`? Lo leído del historial (H2)
   * y la relectura de la conversación. Si Chatwoot no responde, `siFalla` (falla abierto; el acuse: cerrado).
   */
  private async personaEscribioDesde(trabajo: TrabajoTurno, plan: PlanHistorial | null, desde: number, siFalla: boolean, contexto: string): Promise<boolean> {
    if ((plan?.importar ?? []).some((m) => m.autor === 'asesora' && m.id > desde)) return true;
    const tecnicos = this.configuracion.chatwoot.usuariosTecnicos ?? [];
    try {
      const estado = await this.chatwoot.conversacion(trabajo.conversacionId);
      return estado.recientes.some(
        (m) => m.saliente && !m.privado && m.remitenteTipo === 'user' && !(m.remitenteId !== null && tecnicos.includes(m.remitenteId)) && Number(m.id) > desde,
      );
    } catch (error) {
      this.log.warn(`No se pudo releer la conversación ${trabajo.conversacionId} ${contexto}: ${String(error).slice(0, 160)}`);
      return siFalla;
    }
  }

  /**
   * EVAL-REV A3 (cambio 1, D-A2 (b); conv 864 y 872; auditoría de A3, puntos 1 a 4 y 7): lo que se hace cuando la
   * cliente escribe tras un traspaso del agente, o `null` (lo de hoy: callar). Solo si la IA no está apagada en el chat,
   * el agente pasó la conversación a personas (estado `escalada`, con un turno que pasó a personas que no es de riesgo
   * vital) y no porque WhatsApp rechazó un envío, y sigue `open` o `pending` (resuelta o pospuesta, nada).
   *
   *  · Pide no ser contactada, revoca o pide algo sobre sus datos (en la ráfaga): nunca el acuse; la nota de protección de datos,
   *    una vez por traspaso, y la revocación inequívoca se registra como en el flujo normal (CRM y conversación).
   *  · Pago o comprobante: la nota URGENTE, una vez por traspaso, si nadie del equipo le escribió desde el traspaso.
   *  · El acuse, una vez por traspaso, solo con AGENTE_ACUSE_TRASPASO encendido, y nunca si: hubo riesgo vital en la
   *    conversación en las últimas 24 h; hay una urgencia o algo sobre sus datos (en este
   *    mensaje o en uno anterior del traspaso: FLAG_ACUSE_BLOQUEADO); la autorización está rechazada; escribe en inglés
   *    (no hay texto aprobado); es solo una cortesía; el mensaje tiene más de 24 h; una persona del equipo le escribió
   *    desde el traspaso (sin el historial de Chatwoot no se sabe: nada); el corte del CRM está activo (o no se sabe).
   */
  /**
   * R9 (punto 5, `AGENTE_INFO_TRAS_TRASPASO`, apagado por defecto): tras un traspaso del agente, una pregunta informativa
   * de catálogo (`temaInformativo`) se responde con el texto publicado, sin el modelo, si ninguna persona del equipo
   * escribió desde el traspaso (sin el historial de Chatwoot no se sabe: nada), la IA no está apagada en el chat, no hay la autorización rechazada, el traspaso no fue por riesgo vital, una urgencia o un envío rechazado, el corte
   * del CRM no está activo y el CRM da el valor de la asesoría. La conversación sigue de las personas (`siguiente` igual,
   * sin reabrir ni reasignar ni nota). `null`: lo de siempre.
   */
  private async infoTrasTraspaso(
    cliente: PoolClient,
    trabajo: TrabajoTurno,
    turnoId: string,
    fila: { motivo_escalado?: string | null },
    actual: EstadoConversacion,
    plan: PlanHistorial | null,
    iaApagada: boolean,
    base: Decision,
  ): Promise<Decision | InfoAlModelo | null> {
    if (iaApagada || actual.estado !== 'escalada') return null;
    if (trabajo.estadoChatwoot !== 'open' && trabajo.estadoChatwoot !== 'pending') return null;
    if (actual.consentimiento === 'rechazado') return null;
    if (['riesgo_vital', 'urgencia_grave', 'envio_rechazado', 'incierto'].includes(fila.motivo_escalado ?? '')) return null;
    if (trabajo.adjunto?.length) return null;
    const tema = temaInformativo(trabajo.texto);
    // (continuidad): una pregunta general que no es de los temas fijos, al modelo (que decide si es informativa).
    // R12 P1 (N13 y C01 de R11e): nunca sus datos ni lo de la agenda; tras un traspaso de la agenda, solo una pregunta
    // explícita (`preguntaParaElModeloTrasTraspaso`).
    const deAgendaPorMotivo = MOTIVOS_TRASPASO_DE_AGENDA.has(fila.motivo_escalado ?? '');
    // R12 («¿ya quedó?»): la pregunta por su cita, si el traspaso fue de la agenda (se comprueba abajo con sus marcas).
    let alModelo = !tema && preguntaParaElModeloTrasTraspaso(trabajo.texto, { deAgenda: deAgendaPorMotivo, cita: true });
    if (!tema && !alModelo) return null;
    const creado = instanteMs(trabajo.creadoEn);
    if (creado === null || this.ahoraMs() - creado > VENTANA_WHATSAPP_MS) return null;
    // El traspaso de este episodio (como el acuse) y que nadie del equipo haya escrito desde él.
    // R12 (P1 y P2): con su motivo y sus marcas: si fue de la agenda y en qué quedó la cita (`citaTrasTraspaso`).
    const traspaso = (
      await cliente.query<{ mensaje: string; motivo: string | null; flags: string[] | null }>(
        `SELECT chatwoot_mensaje_id::text AS mensaje, motivo, flags FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND escalar AND estado = 'escalado'
         ORDER BY recibido_en DESC, chatwoot_mensaje_id DESC LIMIT 1`,
        [trabajo.conversacionId, turnoId],
      )
    ).rows[0];
    const desde = Number(traspaso?.mensaje ?? NaN);
    if (!Number.isFinite(desde) || plan === null) return null;
    const cita = citaTrasTraspaso(traspaso?.motivo ?? fila.motivo_escalado ?? null, traspaso?.flags ?? []);
    // R12 P1: el motivo de la conversación pudo cambiar después; las marcas del traspaso dicen si fue de la agenda. R12
    // («¿ya quedó?»): la pregunta por su cita, solo si se sabe en qué quedó.
    if (alModelo) alModelo = preguntaParaElModeloTrasTraspaso(trabajo.texto, { deAgenda: deAgendaPorMotivo || cita !== null, cita: cita !== null });
    if (!tema && !alModelo) return null;
    // Auditoría (filas 1-2): ¿se responde, y con qué señales una asesora tomó el control? Lo dice el panel del CRM (bloque
    // `operacion.trasTraspaso`) sobre el entorno; por eso el contexto va antes.
    let ctx: ContextoAgente;
    let tras: OperacionEfectiva['trasTraspaso'];
    try {
      if (await this.corteActivo(trabajo)) return null;
      ctx = await this.crm.contexto(peticionContexto(trabajo));
      tras = this.operacionDelTurno(ctx).trasTraspaso;
    } catch (error) {
      this.log.warn(`Conversación ${trabajo.conversacionId}: sin el CRM no se responde lo informativo tras el traspaso: ${String(error).slice(0, 160)}`);
      return null;
    }
    if (!tras.responde) return null;
    if (await this.asesoraTomoElControl(trabajo, plan, desde, tras.senales)) return null;
    const cuando = cuandoEscribeUnaPersona(relojAgenda.ahora());
    if (!tema) return { alModelo: true, contexto: ctx, cuando, cita, operacion: this.operacionDelTurno(ctx) };
    return {
      ...base,
      respuesta: formatearMensaje(`${respuestaInformativa(tema, trabajo.texto, ctx.ajustes.costoAsesoriaCop, cuando)}`),
      escalar: false,
      marca: false,
      motivo: MOTIVO_INFO_TRAS_TRASPASO,
      flags: [...base.flags, FLAG_INFO_TRAS_TRASPASO, `${PREFIJO_INFO}${tema}`],
      consentimiento: null,
      siguiente: actual,
    };
  }

  /**
   * (continuidad tras el traspaso): fuera de la transacción de la decisión (el modelo tarda y usa la base), lo que
   * responde el modelo y el cierre del turno, como `redactarYCerrar`: si el turno ya no está `redactando`, se descarta; si
   * el modelo no la da por informativa, `omitido` (como antes); si responde, su texto y cuándo escribe una persona. La
   * conversación sigue de las personas (sin reabrir, reasignar ni nota).
   */
  private async informativaTrasTraspaso(trabajo: TrabajoTurno, p: InfoModeloPorRedactar): Promise<{ final: ResultadoTurno } | { turno: FilaTurno }> {
    const r = await this.informativaDelModelo(trabajo, p.contexto, p.cuando, p.cita);
    const llamadas = r?.llamadas ?? 0;
    this.abuso.anotarLlamadas(claveContacto(trabajo), llamadas, p.operacion.abuso);
    // R12 («¿ya quedó?»): si dijo el hecho de la cita, la persona le escribe para confirmarlo o para terminar de agendar.
    const linea = r?.texto ? lineaDeLaPersonaConLaCita(p.cuando, p.cita, r.texto) : '';
    const respuesta = r?.texto ? formatearMensaje(linea ? `${r.texto}\n\n${linea}` : r.texto) : null;
    const flags = [...p.flags, 'llm', ...(respuesta ? [] : ['llm_info_no_informativa'])];
    // R12 P2 (NG5A y NG5B de R11e: «¿y cuánto dura?» perdía el plan avanzado de la pregunta anterior): la pregunta y lo que se
    // le envió entran en el historial del modelo, como en `redactarYCerrar` (lo enviado, con los nombres tapados). Lo que
    // no se responde (no informativo), no.
    const nombreRecordado = respuesta ? await this.nombreRecordadoParaTapar(trabajo.conversacionId) : null;
    const historial = respuesta && r?.historial ? historialConLoEnviado(r.historial, respuesta, nombresParaElHistorial([p.contexto.persona.nombre, trabajo.nombre, nombreRecordado], null), datosConocidos(null)) : null;
    return this.db.transaccion(async (cliente) => {
      await cliente.query(`SELECT 1 FROM conversaciones WHERE chatwoot_conversacion_id = $1 FOR UPDATE`, [trabajo.conversacionId]);
      const fila = await cliente.query<{ estado: string }>(`SELECT estado FROM turnos WHERE id = $1 FOR UPDATE`, [p.turnoId]);
      const estado = fila.rows[0]?.estado ?? 'desaparecido';
      if (estado !== 'redactando') {
        this.log.warn(`Turno ${p.turnoId} ya no estaba redactando (${estado}): se descarta lo informativo tras el traspaso.`);
        return { final: { estado: 'repetido' as const, motivo: `retomado mientras redactaba (${estado})` } };
      }
      if (!respuesta) {
        await cliente.query(
          `UPDATE turnos SET estado = 'omitido', motivo = $2, flags = $3::jsonb, redactado_por = 'reglas', llamadas_modelo = $4, terminado_en = now() WHERE id = $1`,
          [p.turnoId, 'atendida_por_personas', JSON.stringify(flags), llamadas],
        );
        return { final: { estado: 'omitido' as const, motivo: 'atendida_por_personas' } };
      }
      await cliente.query(
        `UPDATE turnos SET estado = 'decidido', motivo = $2, flags = $3::jsonb, escalar = false, respuesta_pendiente = $4, redactado_por = 'modelo', nota_pendiente = NULL, llamadas_modelo = $5 WHERE id = $1`,
        [p.turnoId, MOTIVO_INFO_TRAS_TRASPASO, JSON.stringify(flags), respuesta, llamadas],
      );
      return {
        turno: { id: p.turnoId, estado: 'decidido', escalar: false, motivo: MOTIVO_INFO_TRAS_TRASPASO, respuesta_pendiente: respuesta, nota_pendiente: null, llamadas_modelo: llamadas, flags, historial, voz: null },
      };
    });
  }

  /**
   * (continuidad tras el traspaso): la respuesta del modelo a una pregunta general después del traspaso, con lo
   * publicado y la guía de que la conversación es de las personas (`guiaInfoTrasTraspaso`). Lo decide el modelo: si la
   * anota o pasa a una persona (no es informativa), si la verificación la rechaza o si falla, `null` (no se envía nada).
   * Sin preguntas: la conversación ya no es del bot. Nunca lanza.
   */
  private async informativaDelModelo(
    trabajo: TrabajoTurno,
    contexto: ContextoAgente,
    cuando: string | null,
    cita: CitaTrasTraspaso | null,
  ): Promise<{ texto: string | null; llamadas: number; historial?: EntradaHistorial[] | null } | null> {
    try {
      const r = await this.agenteLlm.redactar({
        conversacionId: trabajo.conversacionId,
        texto: paraElModelo(trabajo.texto),
        contexto,
        // Sin respaldo: si el modelo no responde o su texto no pasa la verificación, no se envía nada (como antes).
        respaldo: '',
        nombreChatwoot: trabajo.nombre,
        guia: guiaInfoTrasTraspaso(cuando, cita),
        traspaso: false,
        // R12 («¿ya quedó?»): el estado real de la cita, para que la verificación rechace lo que no coincida (otro día u
        // otra hora, «agendada» con el cupo solo apartado, un cupo que no existe).
        ...(cita?.estado === 'confirmada' ? { citaConfirmada: true } : {}),
        ...(cita?.estado === 'apartada' ? { citaApartada: true } : {}),
        ...(cita && cita.estado !== 'sin_cupo' && cita.inicio ? { citaInicio: cita.inicio } : {}),
        ...(cita ? { estadoValidador: { agenda: cita.estado === 'confirmada' ? ('confirmada' as const) : cita.estado === 'apartada' ? ('apartada_para_asesora' as const) : ('nada' as const) } } : {}),
      });
      if (r.redactadoPor !== 'modelo' || r.escalar || r.marcar) return { texto: null, llamadas: r.llamadas };
      const texto = frasesConSuEmoji(r.texto).filter((f) => !esPregunta(f)).join(' ').trim();
      return { texto: texto || null, llamadas: r.llamadas, historial: r.historial };
    } catch (error) {
      this.log.warn(`Conversación ${trabajo.conversacionId}: el modelo no respondió lo informativo tras el traspaso: ${String(error).slice(0, 160)}`);
      return null;
    }
  }

  /**
   * (agente con IA en producción y ; puntos 5 y 7 del equipo): ¿atiende el cerebro con
   * herramientas este mensaje que llegó tras un traspaso del agente? Sí si: el cerebro está encendido en este turno (entorno o
   * panel), la continuidad tras el traspaso también (`AGENTE_INFO_TRAS_TRASPASO` o el panel), la IA no está apagada en el
   * chat, la conversación sigue `open` o `pending`, no fue un envío rechazado, la autorización no está rechazada, el mensaje
   * está dentro de la ventana de 24 h, el corte del CRM no está activo y NINGUNA asesora tomó el control desde el traspaso
   * (las señales del panel: escribe, se asigna, deja una nota). Tras un traspaso por riesgo vital (`crisis`), si Chatwoot no
   * responde se responde igual (la acompaña). `null`: lo de siempre. Nunca lanza.
   */
  private async cerebroTrasTraspaso(
    cliente: PoolClient,
    trabajo: TrabajoTurno,
    turnoId: string,
    fila: { motivo_escalado?: string | null },
    actual: EstadoConversacion,
    plan: PlanHistorial | null,
    iaApagada: boolean,
  ): Promise<CerebroTrasTraspaso | null> {
    if (!this.cerebroHerramientas || iaApagada || actual.estado !== 'escalada') return null;
    if (trabajo.estadoChatwoot !== 'open' && trabajo.estadoChatwoot !== 'pending') return null;
    if (actual.consentimiento === 'rechazado' || fila.motivo_escalado === 'envio_rechazado') return null;
    if (!trabajo.texto.trim()) return null;
    const creado = instanteMs(trabajo.creadoEn);
    if (creado === null || this.ahoraMs() - creado > VENTANA_WHATSAPP_MS) return null;
    try {
      // R16 (batería sobre 2137e6c0, conversación 20261117-20): también el paso a personas por un envío dudoso (`incierto`: el
      // reintento no supo si la respuesta salió). Antes ese turno no contaba como traspaso y la conversación quedaba muda
      // («atendida_por_personas») aunque ninguna asesora la tomara: tres mensajes del cliente sin respuesta.
      const traspaso = (
        await cliente.query<{ mensaje: string; motivo: string | null }>(
          `SELECT chatwoot_mensaje_id::text AS mensaje, motivo FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND ((escalar AND estado = 'escalado') OR estado = 'incierto')
           ORDER BY recibido_en DESC, chatwoot_mensaje_id DESC LIMIT 1`,
          [trabajo.conversacionId, turnoId],
        )
      ).rows[0];
      const desde = Number(traspaso?.mensaje ?? NaN);
      if (!Number.isFinite(desde)) return null;
      const motivo = fila.motivo_escalado ?? traspaso?.motivo ?? null;
      const crisis = motivo === 'riesgo_vital' || traspaso?.motivo === 'riesgo_vital';
      // Sin el historial de Chatwoot no se sabe si una asesora escribió: solo se responde a una crisis (se relee la conversación).
      if (plan === null && !crisis) return null;
      if (await this.corteActivo(trabajo)) return null;
      const contexto = await this.crm.contexto(peticionContexto(trabajo));
      const operacion = this.operacionDelTurno(contexto);
      // (sandbox del equipo: tras un traspaso por urgencia, el cliente siguió escribiendo y nadie respondió;
      //: el agente con IA sigue atendiendo mientras ninguna asesora tome el control, salvo que el panel del
      // CRM o AGENTE_INFO_TRAS_TRASPASO lo apaguen EXPLÍCITAMENTE.
      if (!this.cerebroDelTurno(operacion) || !respondeTrasTraspaso(operacion, process.env)) return null;
      if (await this.asesoraTomoElControl(trabajo, plan, desde, operacion.trasTraspaso.senales, !crisis)) return null;
      return { contexto, operacion, tras: { motivo, crisis } };
    } catch (error) {
      this.log.warn(`Conversación ${trabajo.conversacionId}: el agente con IA no atiende tras el traspaso (sin el CRM o la base): ${String(error).slice(0, 160)}`);
      return null;
    }
  }

  /**
   * (producción, conversación 3441): ¿es este el primer turno después de que la conversación estuvo con
   * personas? Sí si, desde el último turno que ya la retomó (marca FLAG_VUELTA_DE_PERSONA), hubo un turno que la pasó a
   * personas (`escalar`, o un envío incierto) o que calló porque la atendían personas, en los últimos 7 días. Quien llama ya
   * comprobó que hoy es del bot. Así cada ida y vuelta se cierra una vez. Si la consulta falla, no (como antes).
   */
  private async vueltaDePersona(cliente: PoolClient, conversacionId: string, turnoId: string): Promise<boolean> {
    try {
      const r = await cliente.query<{ vuelta: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM turnos t
            WHERE t.chatwoot_conversacion_id = $1 AND t.id <> $2
              AND (t.escalar OR t.estado = 'incierto' OR t.motivo IN ('atendida_por_personas', 'ya_escalada'))
              -- Lo de más de 7 días atrás es otra conversación (como el historial de Chatwoot, VENTANA_HISTORIAL_MS).
              AND t.recibido_en > now() - interval '7 days'
              AND t.recibido_en > COALESCE(
                (SELECT max(v.recibido_en) FROM turnos v WHERE v.chatwoot_conversacion_id = $1 AND v.id <> $2 AND v.flags ? '${FLAG_VUELTA_DE_PERSONA}'),
                '-infinity'::timestamptz)
         ) AS vuelta`,
        [conversacionId, turnoId],
      );
      return r.rows[0]?.vuelta === true;
    } catch (error) {
      this.log.warn(`no se pudo saber si ${conversacionId} vuelve de una persona: ${String(error).slice(0, 120)}`);
      return false;
    }
  }

  /** Tras el traspaso, el cerebro no respondió (el tope de turnos o un fallo de infraestructura): `omitido`, como antes. */
  private async omitirTrasTraspasoSinCerebro(p: PorRedactar): Promise<{ final: ResultadoTurno }> {
    await this.db.query(
      `UPDATE turnos SET estado = 'omitido', motivo = 'ya_escalada', flags = flags || $2::jsonb, terminado_en = now() WHERE id = $1 AND estado = 'redactando'`,
      [p.turnoId, JSON.stringify(['cerebro:sin_respuesta'])],
    );
    return { final: { estado: 'omitido', motivo: 'ya_escalada' } };
  }

  /**
   * R11c (F3; R11b, D05): tras un traspaso del agente, el síntoma, la urgencia o el riesgo vital del mensaje reciben al
   * momento su texto de seguridad y el equipo, la nota (`decisionUrgenciasTrasTraspaso`), si: la IA no está apagada en el
   * chat, la conversación sigue `open` o `pending`, no fue un envío rechazado por WhatsApp, el corte del CRM no está activo y
   * ninguna asesora tomó el control desde el traspaso (las señales del panel o del entorno, como la continuidad, que puede
   * estar apagada). Nunca silencio ante un síntoma: si Chatwoot o el CRM no responden, se responde (falla abierto). `null`:
   * lo de siempre (nada del cuerpo, o ya la tiene una persona).
   */
  private async urgenciasTrasTraspaso(
    cliente: PoolClient,
    trabajo: TrabajoTurno,
    turnoId: string,
    fila: { motivo_escalado?: string | null },
    actual: EstadoConversacion,
    plan: PlanHistorial | null,
    iaApagada: boolean,
    base: Decision,
    /**
     * con el agente con IA, un síntoma (no el riesgo vital ni la urgencia, que salen al instante con su texto)
     * lo atiende el cerebro con la red de salud encendida (escala, urgencias y nota especializada, sin prometer contacto).
     */
    sintomaAlCerebro = false,
  ): Promise<Decision | null> {
    if (iaApagada || actual.estado !== 'escalada') return null;
    if (trabajo.estadoChatwoot !== 'open' && trabajo.estadoChatwoot !== 'pending') return null;
    if (fila.motivo_escalado === 'envio_rechazado') return null;
    // El riesgo vital que `decidir` vio en la ráfaga (dicho en dos mensajes) cuenta aunque este mensaje solo no lo diga.
    let riesgo: RiesgoTrasTraspaso | null = base.motivo === 'riesgo_vital' ? 'vital' : riesgoTrasTraspaso(trabajo.texto);
    if (sintomaAlCerebro && riesgo === 'alerta') return null;
    // (opción C): tras «¿Me cuentas qué pasa?», lo de su salud o de un servicio que se hizo cuenta como un
    // síntoma (más abajo, solo si en este traspaso ya pidió atención urgente).
    const trasPedirUrgencia = !riesgo && cuentaSuTemaSensibleOServicio(trabajo.texto);
    if (!riesgo && !trasPedirUrgencia) return null;
    // /9: dentro de un episodio de riesgo vital ya avisado (nota URGENTE confirmada hace menos de media hora), el
    // mensaje siguiente no repite el aviso (EPISODIO_RIESGO_VITAL): lo de siempre.
    if (riesgo === 'vital') {
      const avisado = await cliente.query(
        `SELECT 1 FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND motivo = 'riesgo_vital'
           AND flags ? 'nota_escrita' AND recibido_en > now() - ${EPISODIO_RIESGO_VITAL} LIMIT 1`,
        [trabajo.conversacionId, turnoId],
      );
      if (avisado.rows.length > 0) return null;
    }
    // El traspaso de este episodio (no un aviso de urgencias anterior) y que nadie del equipo haya tomado el control desde él.
    const traspaso = (
      await cliente.query<{ mensaje: string }>(
        `SELECT chatwoot_mensaje_id::text AS mensaje FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND escalar AND estado = 'escalado'
           AND NOT flags ? '${FLAG_URGENCIAS_TRAS_TRASPASO}'
         ORDER BY recibido_en DESC, chatwoot_mensaje_id DESC LIMIT 1`,
        [trabajo.conversacionId, turnoId],
      )
    ).rows[0];
    const desde = Number(traspaso?.mensaje ?? 0) || 0;
    if (trasPedirUrgencia) {
      const pidio = await cliente.query(
        `SELECT 1 FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND chatwoot_mensaje_id > $3::bigint AND flags ? '${FLAG_URGENTE_TRAS_TRASPASO}' LIMIT 1`,
        [trabajo.conversacionId, turnoId, desde],
      );
      if (pidio.rows.length === 0) return null;
      riesgo = 'alerta';
    }
    if (!riesgo) return null;
    let senales: readonly SenalTomaControl[] = this.operacionDelTurno(null).trasTraspaso.senales;
    try {
      if (await this.corteActivo(trabajo)) return null;
      const ctx = await this.crm.contexto(peticionContexto(trabajo));
      senales = this.operacionDelTurno(ctx).trasTraspaso.senales;
    } catch (error) {
      this.log.warn(`Conversación ${trabajo.conversacionId}: sin el CRM, el síntoma tras el traspaso se atiende con las señales del entorno: ${String(error).slice(0, 160)}`);
    }
    if (await this.asesoraTomoElControl(trabajo, plan, desde, senales, false)) return null;
    const cuando = cuandoEscribeUnaPersona(relojAgenda.ahora());
    return decisionUrgenciasTrasTraspaso(base, actual, riesgo, { cuando, idioma: idiomaDelTexto(trabajo.texto) });
  }

  /**
   * R11c Q5 (NG4, conv. 596;, opción C del equipo): tras un traspaso del agente, FUERA del
   * horario de atención humana, «es urgente, que me escriban ya» sin nada del cuerpo (lo del cuerpo es de
   * `urgenciasTrasTraspaso`) recibe al momento cuándo le escribe una persona y «¿Me cuentas qué pasa?» (con la nota y la
   * etiqueta `pidio-urgente`),
   * UNA vez por traspaso (la marca FLAG_URGENTE_TRAS_TRASPASO), mientras ninguna asesora tomó el control. En horario, como
   * siempre (una persona responde pronto). `null`: lo de siempre.
   */
  private async urgenteSinAlertaTrasTraspaso(
    cliente: PoolClient,
    trabajo: TrabajoTurno,
    turnoId: string,
    fila: { motivo_escalado?: string | null },
    actual: EstadoConversacion,
    plan: PlanHistorial | null,
    iaApagada: boolean,
    base: Decision,
  ): Promise<Decision | null> {
    if (iaApagada || actual.estado !== 'escalada') return null;
    if (trabajo.estadoChatwoot !== 'open' && trabajo.estadoChatwoot !== 'pending') return null;
    if (fila.motivo_escalado === 'envio_rechazado' || !pideAtencionUrgente(trabajo.texto)) return null;
    const cuando = cuandoEscribeUnaPersona(relojAgenda.ahora());
    if (!cuando) return null;
    const traspaso = (
      await cliente.query<{ mensaje: string }>(
        `SELECT chatwoot_mensaje_id::text AS mensaje FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND escalar AND estado = 'escalado'
           AND NOT flags ? '${FLAG_URGENCIAS_TRAS_TRASPASO}'
         ORDER BY recibido_en DESC, chatwoot_mensaje_id DESC LIMIT 1`,
        [trabajo.conversacionId, turnoId],
      )
    ).rows[0];
    const desde = Number(traspaso?.mensaje ?? 0) || 0;
    // Una vez por traspaso: si ya se le dijo desde este traspaso, lo de siempre.
    const dicho = await cliente.query(
      `SELECT 1 FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND chatwoot_mensaje_id > $3::bigint AND flags ? '${FLAG_URGENTE_TRAS_TRASPASO}' LIMIT 1`,
      [trabajo.conversacionId, turnoId, desde],
    );
    if (dicho.rows.length > 0) return null;
    let senales: readonly SenalTomaControl[] = this.operacionDelTurno(null).trasTraspaso.senales;
    try {
      if (await this.corteActivo(trabajo)) return null;
      const ctx = await this.crm.contexto(peticionContexto(trabajo));
      senales = this.operacionDelTurno(ctx).trasTraspaso.senales;
    } catch (error) {
      this.log.warn(`Conversación ${trabajo.conversacionId}: sin el CRM, «es urgente» tras el traspaso se atiende con las señales del entorno: ${String(error).slice(0, 160)}`);
    }
    if (await this.asesoraTomoElControl(trabajo, plan, desde, senales, false)) return null;
    return decisionUrgenteTrasTraspaso(base, actual, cuando, idiomaDelTexto(trabajo.texto));
  }

  /**
   * Auditoría (filas 1-2): ¿una asesora tomó el control desde el traspaso, según las señales elegidas? `escribe`: le escribió
   * al cliente (historial de Chatwoot o relectura); `asigna`: la conversación está asignada a una persona (no a un equipo
   * ni a un bot ni a un usuario técnico); `nota`: dejó una nota privada. Si Chatwoot no responde, `siFalla` (lo informativo:
   * se da por tomada y calla; el síntoma de R11c F3: no, y se responde).
   */
  private async asesoraTomoElControl(trabajo: TrabajoTurno, plan: PlanHistorial | null, desde: number, senales: readonly SenalTomaControl[], siFalla = true): Promise<boolean> {
    if (senales.includes('escribe') && (plan?.importar ?? []).some((m) => m.autor === 'asesora' && m.id > desde)) return true;
    const tecnicos = this.configuracion.chatwoot.usuariosTecnicos ?? [];
    const persona = (tipo: string | null | undefined, id: string | null | undefined) => tipo?.toLowerCase() === 'user' && !(id !== null && id !== undefined && tecnicos.includes(id));
    try {
      const estado = await this.chatwoot.conversacion(trabajo.conversacionId);
      const despues = estado.recientes.filter((m) => m.saliente && persona(m.remitenteTipo, m.remitenteId) && Number(m.id) > desde);
      if (senales.includes('escribe') && despues.some((m) => !m.privado)) return true;
      if (senales.includes('nota') && despues.some((m) => m.privado)) return true;
      if (senales.includes('asigna') && estado.asignada && persona(estado.asignada.tipo, estado.asignada.id)) return true;
      return false;
    } catch (error) {
      this.log.warn(`No se pudo releer la conversación ${trabajo.conversacionId} tras el traspaso (${siFalla ? 'no se responde' : 'se responde igual'}): ${String(error).slice(0, 160)}`);
      return siFalla;
    }
  }

  private async acuseTrasTraspaso(
    cliente: PoolClient,
    trabajo: TrabajoTurno,
    turnoId: string,
    fila: { motivo_escalado?: string | null },
    actual: EstadoConversacion,
    previos: readonly string[],
    plan: PlanHistorial | null,
    iaApagada: boolean,
    base: Decision,
  ): Promise<Decision | null> {
    if (iaApagada || actual.estado !== 'escalada') return null;
    if (trabajo.estadoChatwoot !== 'open' && trabajo.estadoChatwoot !== 'pending') return null;
    if (fila.motivo_escalado === 'riesgo_vital' || fila.motivo_escalado === 'envio_rechazado') return null;
    const texto = trabajo.texto;
    const rechazada = actual.consentimiento === 'rechazado';
    // Lo de sus datos, como senalesAdicionales (decidir.ts): con la autorización rechazada, solo pedir que los borren.
    const datos = enRafaga((t) => revocaSinDuda(t) || solicitudSobreDatos(t, actual.consentimiento) || pideSupresion(t), texto, rechazada ? [] : previos);
    const revoca = !rechazada && revocaSinDuda(texto);
    const bloqueaAhora = datos || enRafaga(hayEmergencia, texto, previos) || enRafaga(riesgoVital, texto, previos);
    const pago = pagoTrasTraspaso(texto, trabajo.adjunto);
    const creado = instanteMs(trabajo.creadoEn);
    const idioma = idiomaDelTexto(texto) ?? (await this.idiomaConversacion(cliente, trabajo.conversacionId, turnoId));
    const puedeAcusar =
      this.configuracion.acuseTraspaso === true &&
      !bloqueaAhora &&
      !rechazada &&
      idioma !== 'en' &&
      pideAcuse(texto, trabajo.adjunto) &&
      creado !== null &&
      this.ahoraMs() - creado <= VENTANA_WHATSAPP_MS;
    if (!puedeAcusar && !pago && !datos && !bloqueaAhora) return null;
    // El traspaso de este episodio: el último turno que pasó a personas, sin contar un riesgo vital (auditoría, punto 2:
    // el riesgo vital tras el traspaso no abre otro acuse).
    const traspaso = (
      await cliente.query<{ mensaje: string }>(
        `SELECT chatwoot_mensaje_id::text AS mensaje FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND escalar AND estado = 'escalado'
           AND motivo IS DISTINCT FROM 'riesgo_vital' AND NOT flags ? 'riesgo_vital' AND NOT flags ? '${FLAG_URGENCIAS_TRAS_TRASPASO}'
         ORDER BY recibido_en DESC, chatwoot_mensaje_id DESC LIMIT 1`,
        [trabajo.conversacionId, turnoId],
      )
    ).rows[0];
    const desde = Number(traspaso?.mensaje ?? NaN);
    if (!Number.isFinite(desde)) return null;
    const hechos = (
      await cliente.query<{ flags: string[] | null }>(
        `SELECT flags FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND chatwoot_mensaje_id > $3::bigint
           AND (flags ? '${FLAG_ACUSE_TRASPASO}' OR flags ? '${FLAG_PAGO_TRAS_TRASPASO}' OR flags ? '${FLAG_DATOS_TRAS_TRASPASO}' OR flags ? '${FLAG_ACUSE_BLOQUEADO}')`,
        [trabajo.conversacionId, turnoId, desde],
      )
    ).rows.map((f) => f.flags ?? []);
    const ya = (flag: string) => hechos.some((f) => f.includes(flag));
    // Auditoría, punto 2: con un riesgo vital en las últimas 24 h, nunca el acuse.
    const vitalReciente =
      puedeAcusar &&
      (
        await cliente.query(
          `SELECT 1 FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND (motivo = 'riesgo_vital' OR flags ? 'riesgo_vital')
             AND recibido_en > now() - interval '24 hours' LIMIT 1`,
          [trabajo.conversacionId, turnoId],
        )
      ).rows.length > 0;
    let acuse = puedeAcusar && !vitalReciente && !ya(FLAG_ACUSE_TRASPASO) && !ya(FLAG_ACUSE_BLOQUEADO);
    let notaPago = pago && !ya(FLAG_PAGO_TRAS_TRASPASO) ? pago : null;
    const notaDatos = datos && !ya(FLAG_DATOS_TRAS_TRASPASO);
    if (acuse || notaPago) {
      // Si una persona del equipo ya le escribió desde el traspaso, ni el acuse ni la nota del pago (lo ve ella).
      if (plan === null) this.log.warn(`Conversación ${trabajo.conversacionId}: sin el historial de Chatwoot no se sabe si una persona respondió tras el traspaso; sin acuse.`);
      if (plan === null || (await this.personaEscribioDesde(trabajo, plan, desde, true, 'para el acuse tras el traspaso; sin acuse'))) {
        acuse = false;
        notaPago = null;
      }
    }
    if (acuse) {
      try {
        acuse = !(await this.corteActivo(trabajo));
      } catch (error) {
        acuse = false;
        this.log.warn(`Conversación ${trabajo.conversacionId}: sin el corte del CRM no hay acuse tras el traspaso: ${String(error).slice(0, 160)}`);
      }
    }
    // La revocación inequívoca se registra como en el flujo normal: prueba en el CRM y la conversación queda con la
    // autorización rechazada. de A3 (baja): si el CRM falla, no se reintenta el turno (la conversación es de
    // las personas): la nota dice que NO quedó registrada y hay que registrarla a mano.
    let revocada = false;
    if (revoca) {
      try {
        const ctx = await this.crm.contexto(peticionContexto(trabajo));
        await this.crm.registrarConsentimiento({
          persona: { tipo: ctx.persona.tipo, id: ctx.persona.id },
          estado: 'rechazado',
          chatwootConversacionId: trabajo.conversacionId,
          chatwootMensajeId: trabajo.mensajeId,
        });
        await cliente.query(
          `UPDATE conversaciones SET persona_tipo = $2, persona_id = $3, consentimiento = 'rechazado', consentimiento_en = now(), actualizada_en = now()
           WHERE chatwoot_conversacion_id = $1`,
          [trabajo.conversacionId, ctx.persona.tipo, ctx.persona.id],
        );
        revocada = true;
      } catch (error) {
        this.log.warn(`Conversación ${trabajo.conversacionId}: la revocación tras el traspaso no quedó registrada en el CRM; la nota lo dice: ${String(error).slice(0, 160)}`);
      }
    }
    return decisionTrasTraspaso(base, actual, {
      acuse,
      pago: notaPago,
      datos: notaDatos,
      revocada,
      revocacionFallida: revoca && !revocada,
      bloqueado: bloqueaAhora,
      cuando: cuandoEscribeUnaPersona(relojAgenda.ahora()),
    });
  }

  /**
   * EVAL-REV A3 (cambio 1): la nota privada tras el traspaso (protección de datos y la URGENTE del pago), una vez por turno
   * (PASO_NOTA_ESCRITA); con lo de los datos, la etiqueta `datos-personales`, como el flujo normal. (opción C): la
   * nota de «es urgente» fuera de horario y la etiqueta `pidio-urgente`. Nunca lanza.
   */
  private async notaTrasElTraspaso(trabajo: TrabajoTurno, turno: Pick<FilaTurno, 'id' | 'flags'>): Promise<void> {
    const flags = turno.flags ?? [];
    const nota = notaTrasTraspaso(flags);
    if (!nota || flags.includes(PASO_NOTA_ESCRITA)) return;
    try {
      await this.chatwoot.nota(trabajo.conversacionId, nota);
      await this.marcarPaso(turno, PASO_NOTA_ESCRITA);
    } catch (error) {
      this.log.warn(`Nota tras el traspaso en ${trabajo.conversacionId}: ${String(error).slice(0, 160)}`);
    }
    // (opción C): con «es urgente» fuera de horario, la etiqueta `pidio-urgente`.
    const etiquetas = [...(flags.includes(FLAG_DATOS_TRAS_TRASPASO) ? ['datos-personales'] : []), ...(flags.includes(FLAG_URGENTE_TRAS_TRASPASO) ? [ETIQUETA_PIDIO_URGENTE] : [])];
    if (etiquetas.length) {
      await this.chatwoot.sumarEtiquetas(trabajo.conversacionId, etiquetas).catch((error) => this.log.warn(`No se pudo etiquetar ${trabajo.conversacionId}: ${String(error).slice(0, 160)}`));
    }
  }

  /**
   * (A): avisa al CRM para que alerte a quien está de turno. Solo lleva el número de la conversación, el motivo y la
   * línea: nada de lo que escribió el cliente. En una marca (la IA sigue), solo los motivos que no son «otro»: no se llama al
   * CRM por cada marca de rutina. Mejor esfuerzo: nunca lanza ni cambia el turno.
   */
  private async alertarAlTurno(trabajo: TrabajoTurno, motivo: string | null, traspaso: boolean): Promise<void> {
    if (!this.crm.alertaTurno) return;
    if (!traspaso && motivoAlertaDeAgente(motivo) === 'otro') return;
    try {
      await conPlazo(this.crm.alertaTurno({ conversacionId: trabajo.conversacionId, motivo, bandejaId: trabajo.inboxId ?? null }), 4_000);
    } catch (error) {
      this.log.warn(`Alerta al turno de ${trabajo.conversacionId} (la nota ya quedó): ${String((error as Error)?.message ?? error).slice(0, 120)}`);
    }
  }

  /**
   * ¿responde la IA ahora? Con `24-7`, o una configuración que no lo trae (las pruebas de antes), siempre.
   * (reemplaza esa parte): el horario es el de «Inteligencia artificial › Horarios › Cuándo responde», leído en
   * caliente; `AGENTE_HORARIO_IA` solo cuenta si el agente nunca pudo leer el CRM (respaldo).
   */
  private iaEnHorario(): boolean {
    return iaResponde(this.horarioIa(), this.reloj());
  }

  /** el horario de la IA vigente: el publicado en el CRM o, si nunca se leyó, el del servidor (`AGENTE_HORARIO_IA`). */
  private horarioIa() {
    return operacionNegocio().horarioIa ?? this.configuracion.horarioIa;
  }

  /** `AGENTE_EQUIPO_POR_AREA`; una configuración que no lo trae (las pruebas de antes) es `apagado`. */
  private modoArea(): ModoEquipoPorArea {
    return this.configuracion.equipoPorArea?.modo ?? 'apagado';
  }

  /** el mapa de áreas, leído una vez. Si no se puede leer, ninguno (sin áreas; el turno sigue). */
  private mapaAreas(): MapaAreas {
    if (!this.areas) {
      try {
        this.areas = this.cargarAreas();
        this.log.log(`Áreas de interés (, ${this.modoArea()}): ${this.areas.areaDe.size} tratamientos con área (${this.areas.origen}).`);
      } catch (error) {
        this.log.error(`Sin el mapa de áreas: no se anota ningún área ni se pone ningún equipo por área. ${String(error).slice(0, 200)}`);
        this.areas = { areaDe: new Map(), equipoNombre: new Map(), equipoDeEjemplo: new Set(), origen: 'ninguno (error al leerlo)' };
      }
    }
    return this.areas;
  }

  /**
   * con el área encendida, los atributos llevan además `area_interes` y `area_principal`. Apagado, los mismos.
   *    */
  private conArea(atributos: Record<string, string>, interes: readonly string[]): Record<string, string | null> {
    if (this.modoArea() === 'apagado') return atributos;
    return { ...atributos, ...atributosDeArea(areasDeInteres(interes, this.mapaAreas())) };
  }

  /**
   * Los atributos de la barra lateral. Nunca lanza: el cliente ya tiene su respuesta.
   */
  private async ponerAtributos(conversacionId: string, atributos: Record<string, string | null> | undefined): Promise<void> {
    if (!atributos) return;
    await this.chatwoot.atributos(conversacionId, atributos).catch((error) => {
      this.log.warn(`No se pudieron poner los atributos en la conversación ${conversacionId}: ${String(error)}`);
    });
  }

  /**
   * El equipo del paso a personas. Apagado o `anotar`: el de escalado (contact center), como siempre.
   * con `asignar`: el del área principal de la conversación (sus flags `interes:`), si
   * tiene id en AGENTE_EQUIPOS_AREA y no es de ejemplo; si no, el de escalado (sigue igual). Con una
   * Nunca lanza: si la base falla, el de escalado.
   */
  private async equipoDelPaso(conversacionId: string): Promise<string | null> {
    const escalado = this.configuracion.chatwoot.equipoEscaladoId;
    if (this.modoArea() !== 'asignar') return escalado;
    try {
      const filas = await this.db.query<{ flags: string[] | null }>(
        `SELECT t.flags FROM turnos t
          WHERE t.chatwoot_conversacion_id = $1 AND t.flags::text LIKE '%${PREFIJO_INTERES}%' ORDER BY t.recibido_en, t.chatwoot_mensaje_id LIMIT 40`,
        [conversacionId],
      );
      const interes = filas.rows.flatMap((f) => (f.flags ?? []).filter((x) => x.startsWith(PREFIJO_INTERES)).map((x) => x.slice(PREFIJO_INTERES.length)));
      const mapa = this.mapaAreas();
      return equipoDelArea(areasDeInteres(interes, mapa).principal, this.configuracion.equipoPorArea, mapa) ?? escalado;
    } catch (error) {
      this.log.warn(`Sin el área de la conversación ${conversacionId}: equipo de escalado. ${String(error).slice(0, 160)}`);
      return escalado;
    }
  }

  /**
   * C7 (EVAL-REV A-06): los mensajes del cliente más nuevos que el de este turno que nadie ha respondido: los que
   * apuntó el webhook (Redis volátil) y los que esperan en la ráfaga (la base). Nunca lanza: si no se puede mirar, ninguno
   * (se envía como hoy).
   */
  private async mensajesMasNuevos(trabajo: TrabajoTurno): Promise<string[]> {
    const desde = Number(trabajo.mensajeId);
    if (!Number.isFinite(desde)) return [];
    const apuntados = await this.rafaga.leer(trabajo.conversacionId).catch(() => [] as MensajeRafaga[]);
    try {
      const fila = await this.db.query<{ rafaga_en_espera: unknown }>(`SELECT rafaga_en_espera FROM conversaciones WHERE chatwoot_conversacion_id = $1`, [trabajo.conversacionId]);
      const enEspera = leerRafagaEnEspera(fila.rows[0]?.rafaga_en_espera)?.mensajes.map((m) => m.id) ?? [];
      return [...new Set([...apuntados.filter((m) => m.texto.trim()).map((m) => m.id), ...enEspera])].filter((id) => Number(id) > desde);
    } catch (error) {
      this.log.warn(`No se pudo mirar si hay un mensaje más nuevo en ${trabajo.conversacionId}; se envía: ${String(error).slice(0, 160)}`);
      return [];
    }
  }

  /**
   * C7 (EVAL-REV A-06): la respuesta no se envía y el texto de este turno (toda su ráfaga, ya unida) vuelve a la ráfaga
   * en espera con su id: el turno del mensaje más nuevo responde los dos, como una sola ráfaga. Con la conversación
   * bloqueada (el disparo de la ráfaga también la bloquea). Si el mensaje nuevo ya tiene turno (se respondió o se
   * canceló), o si no se puede guardar el texto, `false`: se envía como hoy y nada queda sin responder. No deja nota ni
   * entra en el historial: el cliente nunca la recibió.
   */
  private async cederAlMensajeNuevo(trabajo: TrabajoTurno, turno: FilaTurno, espera: ConfiguracionRafaga): Promise<boolean> {
    const conversacionId = trabajo.conversacionId;
    const fotos = trabajo.fotos ?? [];
    // R6 (H12, conversación C31: tres mensajes seguidos y dos respuestas): lo que este turno absorbió mientras el cerebro
    // generaba vuelve a la ráfaga con su texto, y sus filas (`omitido` por este mismo turno) no cuentan como «ya respondido»:
    // antes, por ellas no se cedía y salían dos respuestas.
    const absorbidos = turno.absorbidos ?? [];
    const texto = [trabajo.texto, ...(turno.absorbidosTexto ?? [])].filter((t) => t.trim()).join('\n');
    const entrada: EntradaEspera = { texto, adjunto: trabajo.adjunto ?? null, transcrito: trabajo.transcrito === true, ...(fotos[0] ? { foto: fotos[0] } : {}) };
    if (!(await this.rafaga.guardarEspera(conversacionId, trabajo.mensajeId, entrada, ttlEsperaSegundos(espera.esperaMs, espera.topeMs)))) return false;
    try {
      return await this.db.transaccion(async (cliente) => {
        const fila = await cliente.query<{ rafaga_en_espera: unknown }>(`SELECT rafaga_en_espera FROM conversaciones WHERE chatwoot_conversacion_id = $1 FOR UPDATE`, [conversacionId]);
        const respondido = await cliente.query(
          `SELECT 1 FROM turnos WHERE chatwoot_conversacion_id = $1 AND chatwoot_mensaje_id > $2::bigint AND NOT (chatwoot_mensaje_id::text = ANY($3::text[])) LIMIT 1`,
          [conversacionId, trabajo.mensajeId, absorbidos],
        );
        if (respondido.rows.length > 0) return false;
        const ahora = this.ahoraMs();
        const antes = leerRafagaEnEspera(fila.rows[0]?.rafaga_en_espera);
        const propio: MensajeEnEspera = { id: trabajo.mensajeId, en: ahora, ...(trabajo.asignadoAlLlegar !== undefined ? { asig: trabajo.asignadoAlLlegar } : {}) };
        const siguiente: RafagaEnEspera = {
          // Auditoría de A2 (baja 6): desde la llegada de su primer mensaje; el tope no se reinicia en cada cesión.
          inicio: Math.min(antes?.inicio ?? ahora, instanteMs(trabajo.creadoEn) ?? ahora, ahora),
          mensajes: [...(antes?.mensajes ?? []).filter((m) => m.id !== trabajo.mensajeId), propio].sort((a, b) => Number(a.id) - Number(b.id)),
        };
        // Auditoría de A2 (alta 1): si era el primer mensaje, ya había guardado `identificada` y el turno que lo absorbe salía
        // sin el aviso de datos (protección de datos) ni la presentación. Sin ninguna respuesta enviada, la conversación sigue sin
        // identificar (este turno aún está `enviando`: no cuenta).
        await cliente.query(
          `UPDATE conversaciones SET rafaga_en_espera = $2::jsonb,
             identificada = identificada AND EXISTS (SELECT 1 FROM turnos WHERE chatwoot_conversacion_id = $1 AND estado IN ('enviado', 'escalado') AND respuesta_chatwoot_id IS NOT NULL)
           WHERE chatwoot_conversacion_id = $1`,
          [conversacionId, JSON.stringify(siguiente)],
        );
        // Auditoría de A2 (baja 5): sin las marcas de «una vez por conversación» (lo POR CONFIRMAR anotado, el audio de la
        // biblioteca): la respuesta no salió y el turno que la absorbe debe poder dejarlas.
        const cedido = await cliente.query(
          `UPDATE turnos SET estado = 'omitido', motivo = $2,
             flags = COALESCE((SELECT jsonb_agg(f) FROM jsonb_array_elements_text(flags) AS f WHERE f NOT LIKE 'pc:%' AND f NOT LIKE 'audio_biblioteca:%'), '[]'::jsonb) || $3::jsonb,
             respuesta_pendiente = NULL, nota_pendiente = NULL, terminado_en = now()
           WHERE id = $1 AND estado = 'enviando'`,
          [turno.id, MOTIVO_MENSAJE_NUEVO, JSON.stringify([`${PREFIJO_OMITIDO}${MOTIVO_MENSAJE_NUEVO}`])],
        );
        if ((cedido.rowCount ?? 0) === 0) throw new Error('el turno ya no estaba enviando');
        this.log.log(`Conversación ${conversacionId}: llegó un mensaje más nuevo mientras se redactaba; la respuesta no se envía y su texto vuelve a la ráfaga.`);
        return true;
      });
    } catch (error) {
      this.log.warn(`No se pudo devolver el turno a la ráfaga en ${conversacionId}; se envía: ${String(error).slice(0, 160)}`);
      return false;
    }
  }

  /**
   * H3: el motivo para no enviar si la conversación dejó de ser del bot
   * (relectura con `conversations#show`), o `null`. Falla abierto: si Chatwoot
   * no responde, se envía como antes (es una cortesía con la asesora, no una
   * guarda de seguridad; el corte del CRM sí lo es y se mira aparte).
   */
  private async razonParaNoEnviar(trabajo: TrabajoTurno, trasHorario = false): Promise<string | null> {
    try {
      const leido = await this.chatwoot.conversacion(trabajo.conversacionId);
      // tras el traspaso por horario, el `open` y la asignación del reparto los dejó el agente, no una
      // persona: solo cuenta que una persona haya respondido (o la IA apagada en el chat). Resuelta o pospuesta, sí.
      const estado = trasHorario ? { ...leido, estado: leido.estado === 'open' ? 'pending' : leido.estado, asignada: null } : leido;
      return motivoParaNoEnviar(estado, trabajo.mensajeId, this.configuracion.chatwoot.usuariosTecnicos ?? [], trabajo.asignadoAlLlegar);
    } catch (error) {
      this.log.warn(`No se pudo releer la conversación ${trabajo.conversacionId} antes de enviar; se envía: ${String(error).slice(0, 160)}`);
      return null;
    }
  }

  /**
   * H3: una persona tomó la conversación: la respuesta no se envía y el turno
   * queda `omitido` con el motivo en sus flags. Si el turno pasaba a personas,
   * se termina el paso a personas (nota y etiqueta; si la conversación sigue
   * en «pending», además equipo y «open»; si ya no, sin reasignar ni
   * reabrir); si no, una nota breve para que la asesora sepa que el agente
   * calló (salvo en una conversación ya resuelta). No entra en el historial:
   * el cliente nunca la recibió.
   */
  private async omitir(trabajo: TrabajoTurno, turno: FilaTurno, razon: string): Promise<ResultadoTurno> {
    await this.marcarPaso(turno, `${PREFIJO_OMITIDO}${razon}`);
    // (v-06, A13): la IA se apagó en el chat mientras el turno estaba en curso: no sale nada (ni la
    // nota de respuesta omitida ni la marca). Un paso a personas sí se termina (nota, equipo, «open»).
    const apagada = razon === MOTIVO_IA_APAGADA;
    if (turno.escalar) {
      // con el área encendida, también aquí el área va antes del paso a personas.
      if (this.modoArea() !== 'apagado') await this.ponerAtributos(trabajo.conversacionId, turno.atributos);
      await this.avisar(trabajo, turno);
    } else if (razon !== 'estado_resolved' && !apagada && !(turno.flags ?? []).includes(FLAG_ACUSE_TRASPASO) && !(turno.flags ?? []).includes(FLAG_INFO_TRAS_TRASPASO) && !(turno.flags ?? []).includes(FLAG_URGENTE_TRAS_TRASPASO)) {
      // EVAL-REV A3 (cambio 1): un acuse tras el traspaso que no salió (una persona respondió) no deja nota.
      await this.chatwoot.nota(trabajo.conversacionId, NOTA_OMITIDA).catch(error => this.log.warn(`Nota de respuesta omitida en ${trabajo.conversacionId}: ${String(error).slice(0, 160)}`));
      // la marca (etiqueta y nota) también le sirve a la persona que la tomó.
      if ((turno.flags ?? []).includes(FLAG_MARCA)) await this.marcarEnSilencio(trabajo, turno);
    }
    const motivo = turno.escalar ? turno.motivo : apagada ? MOTIVO_IA_APAGADA : 'tomada_por_persona';
    await this.db.query(
      `UPDATE turnos SET estado = 'omitido', motivo = $2, respuesta_pendiente = NULL, nota_pendiente = NULL, terminado_en = now() WHERE id = $1 AND estado = 'enviando'`,
      [turno.id, motivo],
    );
    return { estado: 'omitido', motivo };
  }

  private async corteActivo(trabajo: TrabajoTurno): Promise<boolean> {
    const pausa = await this.crm.pausa(peticionContexto(trabajo));
    return pausa.global || pausa.cuenta || pausa.canal;
  }

  /**
   * El corte se activó mientras redactaba el modelo: la respuesta no se envía
   * y la conversación pasa a personas, como si el corte hubiera llegado antes
   * (motivo `pausa`), con el resumen del modelo si lo dejó. No entra en el
   * historial: la persona nunca la recibió. Si algo falla a mitad, el turno
   * está en `enviando` y el reintento lo pasa a personas como `incierto`.
   */
  private async cortar(trabajo: TrabajoTurno, turno: FilaTurno): Promise<ResultadoTurno> {
    const conversacionId = trabajo.conversacionId;
    await this.pasarAPersonas(conversacionId, 'pausa', turno.nota_pendiente);
    await this.db.query(
      `UPDATE turnos SET estado = 'escalado', motivo = 'pausa', escalar = true, flags = flags || '["pausa_tras_modelo"]'::jsonb,
         respuesta_pendiente = NULL, nota_pendiente = NULL, terminado_en = now()
       WHERE id = $1`,
      [turno.id],
    );
    await this.db.query(
      `UPDATE conversaciones SET estado = 'escalada', motivo_escalado = 'pausa', actualizada_en = now() WHERE chatwoot_conversacion_id = $1`,
      [conversacionId],
    );
    return { estado: 'escalado', motivo: 'pausa' };
  }

  /**
   * Reintentos agotados: el turno queda `fallido` y la conversación pasa a
   * personas, con el motivo del turno. Si ni siquiera Chatwoot
   * responde, queda en el log como error (con riesgo vital, «URGENTE»): es el
   * caso que tiene que ver una persona.
   */
  private async agotado(trabajo: TrabajoTurno, error: Error): Promise<void> {
    const fila = (
      await this.db.query<FilaTurno>(
        `SELECT id, estado, escalar, motivo, respuesta_pendiente, nota_pendiente, llamadas_modelo, flags FROM turnos WHERE chatwoot_mensaje_id = $1`,
        [trabajo.mensajeId],
      )
    ).rows[0];
    if (fila && FINALES.has(fila.estado)) {
      this.log.warn(`Turno del mensaje ${trabajo.mensajeId} agotó los reintentos ya ${fila.estado}; no se repite el paso a personas.`);
      return;
    }
    // el paso a personas conserva el motivo del turno.
    // Si el turno ya estaba decidido y pasaba a personas, el suyo; si no llegó
    // a decidirse (el CRM no respondía), se mira aquí si era riesgo vital
    // (mensaje y ráfaga): un fallo transitorio no puede tapar ese aviso.
    const atendida = trabajo.estadoChatwoot !== 'pending';
    let aviso: Pick<FilaTurno, 'id' | 'motivo' | 'nota_pendiente' | 'flags'>;
    if (fila?.escalar && fila.motivo) {
      aviso = fila;
    } else {
      const devuelta = await this.db
        .query<{ devuelta_al_bot_en: Date | string | null }>(`SELECT devuelta_al_bot_en FROM conversaciones WHERE chatwoot_conversacion_id = $1`, [trabajo.conversacionId])
        .then((r) => momentoMs(r.rows[0]?.devuelta_al_bot_en ?? null))
        .catch(() => null);
      const vital = enRafaga(riesgoVital, trabajo.texto, await this.leerRafaga(trabajo, devuelta));
      const hechos = (fila?.flags ?? []).filter(f => f === PASO_NOTA_ESCRITA || f === PASO_ETIQUETA_PUESTA);
      aviso = vital
        ? { id: fila?.id ?? '', motivo: 'riesgo_vital', nota_pendiente: null, flags: ['riesgo_vital', ...(atendida ? ['riesgo_vital_con_personas'] : []), ...hechos] }
        : { id: fila?.id ?? '', motivo: 'fallido', nota_pendiente: null, flags: hechos };
    }
    await this.db.query(
      `UPDATE turnos SET estado = 'fallido', motivo = left($2, 80), flags = flags || $3::jsonb, respuesta_pendiente = NULL, nota_pendiente = NULL, terminado_en = now()
       WHERE chatwoot_mensaje_id = $1 AND estado NOT IN ('enviado', 'escalado', 'omitido', 'incierto', 'fallido')`,
      [
        trabajo.mensajeId,
        aviso.motivo === 'fallido' ? error.message : aviso.motivo,
        JSON.stringify(['agotado', ...(aviso.motivo === 'riesgo_vital' && !(fila?.flags ?? []).includes('riesgo_vital') ? ['riesgo_vital'] : [])]),
      ],
    );
    // R9 (V05, verificación en vivo: con el CRM entero caído, el turno agotó los reintentos y pasó a
    // personas con la nota «no pudo procesar» SIN ningún mensaje al cliente): si la conversación está con la IA y este
    // turno no le respondió, recibe un mensaje humano, sin datos técnicos, que dice que una persona le escribe y cuándo
    // (con riesgo vital, el texto de siempre con las líneas de ayuda). Mejor esfuerzo: si Chatwoot tampoco responde, el
    // paso a personas sigue igual.
    if (!atendida && !(fila?.flags ?? []).includes(PASO_RESPUESTA_ENVIADA)) {
      const texto = aviso.motivo === 'riesgo_vital' ? TEXTO_RIESGO_VITAL : textoTurnoAgotado(cuandoEscribeUnaPersona(relojAgenda.ahora()));
      await this.chatwoot
        .enviar(trabajo.conversacionId, formatearMensaje(texto))
        .then(() => this.db.query(`UPDATE turnos SET flags = flags || $2::jsonb WHERE chatwoot_mensaje_id = $1`, [trabajo.mensajeId, JSON.stringify([FLAG_AVISO_AGOTADO])]))
        .catch((fallo) => this.log.warn(`No se pudo avisar al cliente del turno agotado en ${trabajo.conversacionId}: ${String(fallo).slice(0, 160)}`));
    }
    try {
      // al agotar, cada paso se intenta aunque falle otro (también abrir si la nota no se pudo escribir).
      await this.avisar(trabajo, aviso, aviso.motivo === 'fallido' ? null : 'agotado', true);
    } catch (fallo) {
      // Chatwoot tampoco responde: el aviso solo queda en el log. Con riesgo vital, que se vea.
      if (aviso.motivo === 'riesgo_vital') {
        this.log.error(`URGENTE: riesgo vital en la conversación ${trabajo.conversacionId} y Chatwoot no responde: avisar al equipo por otro medio.`);
      }
      throw fallo;
    }
    this.log.error(
      `Turno del mensaje ${trabajo.mensajeId} agotó los reintentos; conversación ${trabajo.conversacionId} pasada a personas (motivo ${aviso.motivo}${atendida ? ', sin reabrir: la atiende una persona' : ''}).`,
    );
  }

  /**
   * Un turno que pasaba a personas y se cortó a mitad (
   * 2): se terminan los pasos que faltan con su motivo, nunca se reenvía la
   * respuesta al cliente.
   */
  private async reanudar(trabajo: TrabajoTurno, turno: TurnoPorReanudar): Promise<ResultadoTurno> {
    // el texto de riesgo vital que Chatwoot rechazó se reenvía antes de seguir.
    if (turno.reenviar && turno.respuesta_pendiente) {
      const respuestaId = await this.enviarRespuesta(trabajo.conversacionId, turno);
      await this.marcarPaso(turno, PASO_RESPUESTA_ENVIADA, respuestaId);
    }
    await this.avisar(trabajo, turno, turno.incierto ? 'incierto' : null);
    const estado = turno.incierto ? 'incierto' : (turno.flags ?? []).some((f) => f.startsWith(PREFIJO_OMITIDO)) ? 'omitido' : 'escalado';
    await this.db.query(
      `UPDATE turnos SET estado = $2, flags = flags || $3::jsonb, respuesta_pendiente = NULL, nota_pendiente = NULL, terminado_en = now()
       WHERE id = $1 AND estado = 'enviando'`,
      [turno.id, estado, JSON.stringify(['reanudado'])],
    );
    return { estado, motivo: turno.motivo };
  }

  /**
   * Envía la respuesta al cliente. Con riesgo vital, si Chatwoot la rechaza
   * sin duda (4xx/5xx), lo deja anotado para que el reintento la reenvíe
   *; el error sigue hacia la cola.
   */
  private async enviarRespuesta(conversacionId: string, turno: FilaTurno): Promise<string> {
    try {
      return await this.chatwoot.enviar(conversacionId, turno.respuesta_pendiente ?? '');
    } catch (error) {
      if (turno.escalar && turno.motivo === 'riesgo_vital' && envioFallidoSinDuda(error) && !(turno.flags ?? []).includes(PASO_ENVIO_FALLIDO)) {
        await this.marcarPaso(turno, PASO_ENVIO_FALLIDO);
      }
      throw error;
    }
  }

  /**
   * la nota de voz. (C-06): va SOLA, en lugar del texto; devuelve su id, o `null` si no salió (entonces
   * sale el texto). Nunca lanza.
   */
  private async enviarNotaDeVoz(conversacionId: string, turno: FilaTurno, audio: Uint8Array): Promise<string | null> {
    let paso = PASO_VOZ_FALLIDA;
    let id: string | null = null;
    try {
      if (!this.chatwoot.enviarNotaDeVoz) throw new Error('Chatwoot sin notas de voz');
      id = await this.chatwoot.enviarNotaDeVoz(conversacionId, audio);
      paso = PASO_VOZ_ENVIADA;
      this.log.log(`Nota de voz ${id} enviada en la conversación ${conversacionId}.`);
    } catch (error) {
      id = null;
      this.log.warn(`No se pudo enviar la nota de voz en la conversación ${conversacionId} (sale el texto): ${String(error).slice(0, 160)}`);
    }
    await this.marcarPaso(turno, paso).catch((error) => this.log.warn(`No se pudo anotar la nota de voz en el turno ${turno.id}: ${String(error).slice(0, 160)}`));
    return id;
  }

  /**
   * (cerebro): el material detrás de la respuesta, uno a uno. Cada pieza enviada queda en los flags
   * del turno (`material:MAT-nnn`): no se vuelve a mandar en la conversación. Nunca lanza: el texto ya salió.
   */
  private async enviarMaterial(conversacionId: string, turno: FilaTurno, envios: readonly EnvioMaterial[]): Promise<void> {
    for (const envio of envios) {
      try {
        if (envio.tipo === 'texto') {
          await this.chatwoot.enviar(conversacionId, envio.texto);
        } else if (envio.tipo === 'archivo_crm') {
          // el archivo del material encendido en el CRM, leído al enviar (el CRM vuelve a mirar que esté encendido).
          if (!this.chatwoot.enviarArchivo || !this.crm.agenteMaterialArchivo) throw new Error('sin envío de archivos o sin la ruta del material');
          const datos = archivoDelMaterial(await this.crm.agenteMaterialArchivo(envio.materialId));
          if (!datos) throw new Error('el CRM no devolvió el archivo');
          await this.chatwoot.enviarArchivo(conversacionId, { datos, nombre: envio.nombre, tipo: envio.mime }, envio.texto);
        } else if (envio.tipo === 'enlace_documento') {
          // Un documento de Documentos: el CRM vuelve a mirar que la IA lo pueda enviar y arma el mensaje con el enlace.
          if (!this.crm.agenteDocumentoEnlace) throw new Error('sin la ruta de los documentos');
          const texto = textoDelEnlace(await this.crm.agenteDocumentoEnlace(envio.documentoId, Number(conversacionId)));
          if (!texto) throw new Error('el CRM no devolvió el mensaje del documento');
          await this.chatwoot.enviar(conversacionId, texto);
        } else {
          if (!this.chatwoot.enviarArchivo) throw new Error('Chatwoot sin envío de archivos');
          const datos = await readFile(envio.ruta);
          await this.chatwoot.enviarArchivo(conversacionId, { datos: new Uint8Array(datos), nombre: envio.nombre, tipo: envio.mime }, envio.texto);
        }
        await this.marcarPaso(turno, `${PREFIJO_MATERIAL}${envio.id}`);
      } catch (error) {
        this.log.warn(`No se pudo enviar el material ${envio.id} en la conversación ${conversacionId} (la respuesta sí salió): ${String(error).slice(0, 160)}`);
      }
    }
  }

  /** Guarda en el turno que un paso ya se hizo en Chatwoot (y, al enviar, el id de la respuesta). */
  private async marcarPaso(turno: Pick<FilaTurno, 'id' | 'flags'>, paso: string, respuestaId: string | null = null): Promise<void> {
    if (!turno.id) return;
    await this.db.query(
      `UPDATE turnos SET flags = flags || $2::jsonb, respuesta_chatwoot_id = COALESCE($3::bigint, respuesta_chatwoot_id) WHERE id = $1`,
      [turno.id, JSON.stringify([paso]), respuestaId],
    );
    turno.flags = [...(turno.flags ?? []), paso];
  }

  /**
   * Paso a personas de un turno, idempotente: nota privada con el
   * motivo (una sola vez: si ya se escribió, no se repite), equipo y «open» si
   * la conversación no la atiende ya una persona, y etiquetas. En una
   * conversación atendida solo nota
   * y etiqueta: nunca reasigna ni reabre. `extra` añade a la nota lo que
   * pasó (`incierto`: la respuesta pudo no llegar; `agotado`: el turno no
   * terminó) y la etiqueta `revisar-agente`.
   *
   * se asigna y se abre ANTES de etiquetar, así que una etiqueta
   * que falla siempre no deja la conversación cerrada. Con `mejorEsfuerzo`
   * (al agotar los reintentos) se intenta cada paso aunque falle el anterior
   * —también abrir si la nota no se pudo escribir— y al final se lanza el
   * primer error.
   */
  private async avisar(
    trabajo: TrabajoTurno,
    turno: Pick<FilaTurno, 'id' | 'motivo' | 'nota_pendiente' | 'flags' | 'notaFoto'>,
    extra: 'incierto' | 'agotado' | null = null,
    mejorEsfuerzo = false,
  ): Promise<void> {
    const conversacionId = trabajo.conversacionId;
    // con riesgo vital, si el protocolo «Crisis o riesgo vital» lo dice (el negocio puso «Sigue atendiendo» en No), la
    // IA deja de responder (ia-apagada y la nota). Por defecto, no: avisa y sigue.
    const flags = conIaDetenida(turno.motivo, turno.flags ?? [], this.configIa.actual);
    // H3: un turno omitido porque la conversación ya no está en «pending» (una persona la abrió) no
    // reasigna ni reabre. Si sigue en «pending» (una persona se la asignó o respondió), sí: el paso
    // a personas la abre y le pone el equipo.
    // tras el traspaso por horario la conversación está `open` por el agente: el paso de hoy (equipo y open) igual.
    const atendida =
      flags.includes('riesgo_vital_con_personas') ||
      flags.some((f) => f.startsWith(`${PREFIJO_OMITIDO}estado_`)) ||
      (trabajo.estadoChatwoot !== 'pending' && !flags.includes(FLAG_TRAS_FUERA_DE_HORARIO));
    const errores: unknown[] = [];
    const paso = async (accion: () => Promise<void>, obligatorio: boolean) => {
      try {
        await accion();
      } catch (error) {
        if (obligatorio && !mejorEsfuerzo) throw error;
        if (obligatorio) errores.push(error);
        else this.log.warn(`Paso a personas en ${conversacionId}: ${String(error).slice(0, 160)}`);
      }
    };
    // FLAG_SIN_NOTA, la nota ya se dejó en un traspaso anterior (la menor de edad que vuelve al bot).
    if (!flags.includes(PASO_NOTA_ESCRITA) && !flags.includes(FLAG_SIN_NOTA)) {
      const ademas =
        extra === 'incierto'
          ? ' Además: no se pudo confirmar si la última respuesta automática llegó.'
          : extra === 'agotado'
            ? ' Además: el agente no pudo terminar este turno; revisar.'
            : '';
      await paso(async () => {
        // AGN INT-AG (parte 2): lo leído de la foto, en su propia línea (solo si el turno lo trae en memoria).
        const foto = turno.notaFoto ? `\n${turno.notaFoto}` : '';
        // (C-05): el resumen de toda la conversación, sin nombre, en su propia línea.
        const resumen = await this.resumenDeLaConversacion(conversacionId);
        await this.chatwoot.nota(conversacionId, notaDeEscalado(turno.motivo, turno.nota_pendiente, flags) + ademas + foto + (resumen ? `\n${resumen}` : ''));
        await this.marcarPaso(turno, PASO_NOTA_ESCRITA);
      }, true);
    }
    const equipo = atendida ? null : await this.equipoDelPaso(conversacionId);
    if (equipo && !atendida) await paso(() => this.chatwoot.asignarEquipo(conversacionId, equipo), false);
    if (!atendida) await paso(() => this.chatwoot.abrir(conversacionId), true);
    // (A): la persona de turno, además de la nota (el CRM decide con su configuración; apagado por defecto).
    await this.alertarAlTurno(trabajo, turno.motivo, true);
    // un paso a personas nunca lleva `ia-agendando` (la IA ya no agenda): con el motivo `agendar` (p. ej. el modelo
    // pasó la conversación), `agenda-asesora`.
    const etiquetas = [...new Set([...etiquetasDelPaso(turno.motivo, flags), ...(extra && turno.motivo !== 'fallido' ? ['revisar-agente'] : [])].map((e) => (e === ETIQUETA_IA_AGENDANDO ? ETIQUETA_AGENDA_ASESORA : e)))];
    // con riesgo vital la etiqueta es obligatoria (las asesoras filtran la bandeja por ella): si falla,
    // el turno se reintenta y reanuda sin repetir la nota. Para los demás motivos, no para el paso a personas.
    const vital = turno.motivo === 'riesgo_vital';
    if (!vital || !(turno.flags ?? []).includes(PASO_ETIQUETA_PUESTA)) {
      await paso(async () => {
        await this.chatwoot.sumarEtiquetas(conversacionId, etiquetas);
        if (vital) await this.marcarPaso(turno, PASO_ETIQUETA_PUESTA);
      }, vital);
    }
    // la IA ya no agenda (cita confirmada o a una asesora): fuera `ia-agendando`. Mejor esfuerzo: si no se puede, se
    // queda junto a la etiqueta nueva.
    if ((etiquetas.includes(ETIQUETA_AGENDAR_ASESORIA) || etiquetas.includes(ETIQUETA_AGENDA_ASESORA)) && this.chatwoot.quitarEtiqueta) {
      await this.chatwoot
        .quitarEtiqueta(conversacionId, ETIQUETA_IA_AGENDANDO)
        .catch((error) => this.log.warn(`No se pudo quitar ${ETIQUETA_IA_AGENDANDO} en ${conversacionId}: ${String(error).slice(0, 160)}`));
    }
    await this.quitarAgendaAsesoraSiSeLibero(conversacionId, flags, etiquetas);
    // la cita confirmada por la IA no se queda también con `agenda-asesora` (la que pone la
    // visibilidad de la agenda que esperaba): una asesora podría agendarla otra vez.
    if (etiquetas.includes(ETIQUETA_AGENDAR_ASESORIA) && this.chatwoot.quitarEtiqueta) {
      await this.chatwoot
        .quitarEtiqueta(conversacionId, ETIQUETA_AGENDA_ASESORA)
        .catch((error) => this.log.warn(`No se pudo quitar ${ETIQUETA_AGENDA_ASESORA} en ${conversacionId}: ${String(error).slice(0, 160)}`));
    }
    if (errores.length) throw errores[0];
    // H7: un momento después, `riesgo-vital` tiene que seguir ahí (si otra escritura la quitó, se repone).
    if (vital) {
      if (this.recomprobacionVitalMs > 0) await new Promise((r) => setTimeout(r, this.recomprobacionVitalMs));
      await this.chatwoot
        .sumarEtiquetas(conversacionId, ['riesgo-vital'])
        .catch(error => this.log.error(`URGENTE: no se pudo volver a comprobar la etiqueta riesgo-vital en ${conversacionId}: ${String(error).slice(0, 160)}`));
    }
  }

  /**
   * el resumen de la conversación para la nota del traspaso (los flags de sus turnos, sin
   * nombre). Nunca lanza: sin él, la nota de siempre.
   */
  private async resumenDeLaConversacion(conversacionId: string): Promise<string | null> {
    try {
      const filas = await this.db.query<{ flags: string[] | null }>(
        `SELECT flags FROM turnos WHERE chatwoot_conversacion_id = $1 ORDER BY recibido_en, chatwoot_mensaje_id LIMIT 120`,
        [conversacionId],
      );
      return resumenDeConversacion(filas.rows, { titulo: (clave) => this.agenteLlm.tituloDePieza?.(clave) ?? null });
    } catch (error) {
      this.log.warn(`Sin el resumen de la conversación ${conversacionId}: ${String(error).slice(0, 160)}`);
      return null;
    }
  }

  /**
   * (el agente responde todo): etiqueta del motivo y nota privada
   * para el equipo, SIN asignar equipo, sin «open» y sin decirle nada a la
   * cliente: la conversación sigue en `pending` y el agente sigue
   * respondiendo. Idempotente (la nota se escribe una vez por turno, flag
   * `nota_escrita`) y nunca lanza: la respuesta ya salió, y un fallo aquí no
   * puede convertir el turno en un paso a personas (`incierto`).
   */
  private async marcarEnSilencio(trabajo: TrabajoTurno, turno: Pick<FilaTurno, 'id' | 'motivo' | 'nota_pendiente' | 'flags' | 'notaFoto'>): Promise<void> {
    const conversacionId = trabajo.conversacionId;
    const flags = turno.flags ?? [];
    try {
      // FLAG_SIN_NOTA, la nota ya se dejó la primera vez (contenido sexual repetido): solo la etiqueta.
      // EVAL-REV A3 (B cambio 2, #866: 4 notas iguales de «quiere agendar»): una nota por conversación y motivo.
      //: la marca `agendar` nunca deja nota (la nota «sigue
      // atendiendo… para el equipo» hacía que una asesora la retomara mientras la IA agenda); solo `ia-agendando`.
      // sin nota solo cuando la agenda por código está activa (FLAG_IA_AGENDANDO); si no, la nota y
      // `agenda-asesora` (etiquetasDelPaso), para que una asesora la vea.
      const sinNota = flags.includes(FLAG_SIN_NOTA) || (turno.motivo === 'agendar' && flags.includes(FLAG_IA_AGENDANDO));
      // R11 (A03): mientras la IA agenda, la oposición a la publicidad sí deja su nota (solo esa), para que una persona la
      // registre; la nota dice que la IA sigue atendiendo.
      const soloOposicion = sinNota && !flags.includes(FLAG_SIN_NOTA) && flags.includes(FLAG_OPONE_PUBLICIDAD);
      if (!flags.includes(PASO_NOTA_ESCRITA) && (!sinNota || soloOposicion) && !(await this.marcaYaAnotada(conversacionId, turno))) {
        await this.chatwoot.nota(conversacionId, soloOposicion ? notaDeEscalado(MOTIVO_OPONE_PUBLICIDAD, null, [], true) : notaDeEscalado(turno.motivo, turno.nota_pendiente, flags, true) + (turno.notaFoto ? `\n${turno.notaFoto}` : ''));
        await this.marcarPaso(turno, PASO_NOTA_ESCRITA);
      }
    } catch (error) {
      this.log.warn(`Nota de la marca para el equipo en ${conversacionId}: ${String(error).slice(0, 160)}`);
    }
    // (A): una marca por urgencia, caso de salud o queja también alerta a la persona de turno (la IA sigue atendiendo).
    await this.alertarAlTurno(trabajo, turno.motivo, false);
    // EVAL-REV A3 (B cambio 3,; decisión «sin escalado-agente»): una marca (la IA sigue) no lleva la etiqueta del
    // traspaso real. Medido: ningún filtro ni regla de Chatwoot la usa; la vigilancia de traspasos solo la
    // usa para preseleccionar y decide por la nota del traspaso (regla-traspasos.ts).
    const etiquetas = etiquetasDelPaso(turno.motivo, flags).filter((e) => e !== 'escalado-agente');
    await this.quitarAgendaAsesoraSiSeLibero(conversacionId, flags, etiquetas);
    if (!etiquetas.length) return;
    await this.chatwoot
      .sumarEtiquetas(conversacionId, etiquetas)
      .catch(error => this.log.warn(`No se pudo etiquetar ${conversacionId}: ${String(error).slice(0, 160)}`));
    // la agenda vuelve a ser de la IA (ia-agendando): fuera `agenda-asesora` (la puso la
    // visibilidad de la agenda que esperaba, o un paso anterior); mejor esfuerzo.
    if (etiquetas.includes(ETIQUETA_IA_AGENDANDO) && this.chatwoot.quitarEtiqueta) {
      await this.chatwoot
        .quitarEtiqueta(conversacionId, ETIQUETA_AGENDA_ASESORA)
        .catch((error) => this.log.warn(`No se pudo quitar ${ETIQUETA_AGENDA_ASESORA} en ${conversacionId}: ${String(error).slice(0, 160)}`));
    }
  }

  /**
   * Medido en producción (conversación 3462): la IA liberó el cupo que el equipo tenía para confirmar
   * (`agenda_ia:liberada_tras_entrega`). La nota de la cancelación ya va en el turno; aquí sale `agenda-asesora`, para que
   * la conversación no quede como una cita pendiente de confirmar. Si el mismo turno vuelve a pasar otro cupo al equipo (la
   * etiqueta está en las de este turno), se queda. Mejor esfuerzo: nunca lanza.
   */
  private async quitarAgendaAsesoraSiSeLibero(conversacionId: string, flags: readonly string[], etiquetas: readonly string[]): Promise<void> {
    if (!flags.includes(FLAG_LIBERADA_TRAS_ENTREGA) || etiquetas.includes(ETIQUETA_AGENDA_ASESORA) || !this.chatwoot.quitarEtiqueta) return;
    await this.chatwoot
      .quitarEtiqueta(conversacionId, ETIQUETA_AGENDA_ASESORA)
      .catch((error) => this.log.warn(`No se pudo quitar ${ETIQUETA_AGENDA_ASESORA} en ${conversacionId}: ${String(error).slice(0, 160)}`));
  }

  /**
   * EVAL-REV A3 (B cambio 2): ¿ya hay una nota de marca de este motivo en la conversación? Entonces la de este
   * turno sobra (en la #866 salieron 4 iguales de «quiere agendar», una por turno). Sí se escribe: lo POR CONFIRMAR (se
   * anota una vez por tema, `pc:`) y una agenda que suma el día o la hora. Si la base falla, se escribe (como antes).
   */
  private async marcaYaAnotada(conversacionId: string, turno: Pick<FilaTurno, 'id' | 'motivo' | 'flags'>): Promise<boolean> {
    if (!turno.motivo || turno.motivo === 'por_confirmar') return false;
    // cada cupo liberado que el equipo tenía para confirmar es un hecho nuevo (otro cupo, otra cita): su nota va siempre.
    if (turno.motivo === MOTIVO_CUPO_LIBERADO) return false;
    if ((turno.flags ?? []).some((f) => f.startsWith(`${PREFIJO_AGENDA}dia=`) || f.startsWith(`${PREFIJO_AGENDA}hora=`))) return false;
    try {
      const filas = await this.db.query(
        `SELECT 1 FROM turnos WHERE chatwoot_conversacion_id = $1 AND id <> $2 AND motivo = $3 AND flags ? '${PASO_NOTA_ESCRITA}' LIMIT 1`,
        [conversacionId, turno.id, turno.motivo],
      );
      return filas.rows.length > 0;
    } catch {
      return false;
    }
  }

  /**
   * Paso a personas: nota privada con el motivo, equipo de contact center
   * etiqueta del motivo para filtrar la bandeja y conversación
   * abierta. Lo imprescindible es la nota y abrirla; equipo y etiqueta no
   * pueden impedir que el cliente llegue a una persona. `resumen` es lo que
   * dejó el modelo para la asesora, si fue él quien la pasó.
   */
  private async pasarAPersonas(conversacionId: string, motivo: string | null, resumen: string | null = null, flags: readonly string[] = [], db: Pick<BaseDatos, 'query'> = this.db): Promise<void> {
    // con las etiquetas y la nota de lo que además dice el mensaje (`tambien_*`).
    await this.chatwoot.nota(conversacionId, notaDeEscalado(motivo, resumen, flags));
    const equipo = await this.equipoDelPaso(conversacionId);
    if (equipo) {
      await this.chatwoot
        .asignarEquipo(conversacionId, equipo)
        .catch(error => this.log.warn(`No se pudo asignar el equipo en ${conversacionId}: ${String(error)}`));
    }
    await this.chatwoot
      .sumarEtiquetas(conversacionId, etiquetasDelPaso(motivo, flags))
      .catch(error => this.log.warn(`No se pudo etiquetar ${conversacionId}: ${String(error)}`));
    await this.chatwoot.abrir(conversacionId);
  }
}

/** la nota de las fotos leídas del turno que piden a una persona (`notaDeFotos`), para `FilaTurno.notaFoto`. Pura. */
export function notaFotoDelTrabajo(trabajo: Pick<TrabajoTurno, 'fotos'>): { notaFoto?: string } {
  const nota = trabajo.fotos?.length ? notaDeFotos(trabajo.fotos) : null;
  return nota ? { notaFoto: nota } : {};
}

/**
 * AGN la decisión del turno que responde una ráfaga, con su traza (sin datos del cliente: cuántos mensajes,
 * cuántos segundos de espera y por qué se respondió) y, si junto al texto mandó archivos sin texto, la marca de hoy
 * para el equipo (etiqueta `adjunto-sin-texto` y nota): hoy cada archivo sin texto la deja (decidir.ts, H13). Pura.
 */
export function conRafaga(decision: Decision, r: Pick<RafagaDisparada, 'ids' | 'motivo' | 'esperaS' | 'adjuntosMixtos'>): Decision {
  const traza = ['rafaga', `rafaga_mensajes:${r.ids.length}`, `rafaga_espera_s:${r.esperaS}`, `rafaga_disparo:${r.motivo}`];
  const adjuntos = r.adjuntosMixtos.length ? ['tambien_adjunto', ...r.adjuntosMixtos.map((a) => `adjunto_${a}`)].filter((f) => !decision.flags.includes(f)) : [];
  const marcar = r.adjuntosMixtos.length > 0 && decision.respuesta !== null && !decision.escalar && !decision.marca;
  return { ...decision, flags: [...decision.flags, ...traza, ...adjuntos], ...(marcar ? { marca: true, motivo: decision.motivo ?? 'adjunto_sin_texto' } : {}) };
}

/**
 * H2: lo que el cliente escribió en Chatwoot tras la última salida (de quien
 * sea), como entrantes de la ráfaga. Solo en memoria: completa lo que el
 * webhook apuntó en Redis (si Redis se perdió, la ráfaga sigue viéndolo).
 */
/**
 * AGN (punto 6): la hora del último mensaje de cualquiera en la conversación antes de este turno: lo
 * último que hizo el agente (`conversaciones.actualizada_en`) o lo último que se ve en Chatwoot (H2: lo que escribió
 * una asesora, lo que el cliente escribió antes), sin los mensajes de la ráfaga que responde este turno. Pura.
 */
export function ultimaActividadMs(delAgente: number | null, plan: PlanHistorial | null, deEsteTurno: ReadonlySet<string>): number | null {
  const vistos = [...(plan?.importar ?? []), ...(plan?.pendientes ?? [])].filter((m) => !deEsteTurno.has(String(m.id))).map((m) => m.creadoEnMs);
  const todos = [...(delAgente === null ? [] : [delAgente]), ...vistos];
  return todos.length ? Math.max(...todos) : null;
}

/**
 * C6 (EVAL-REV A-13): lo que falta para agendar después de un paso de la agenda por código: los datos de este turno
 * (flags `agenda:<campo>=…`) y, si no los trae, los de antes. `null` si ya no falta el día ni la hora. Pura.
 */
export function faltaTrasEsteTurno(flags: readonly string[], antes: Pick<EstadoAgenda, 'servicio' | 'dia' | 'hora' | 'nombre'> | null): string | null {
  const este = agendaDeFlags(flags);
  return preguntaPorLoQueFalta(
    { servicio: este.servicio ?? antes?.servicio ?? null, dia: este.dia ?? antes?.dia ?? null, hora: este.hora ?? antes?.hora ?? null, nombre: este.nombre || antes?.nombre === true },
    true,
  );
}

export function pendientesComoRafaga(plan: PlanHistorial | null): MensajeRafaga[] {
  return (plan?.pendientes ?? [])
    .filter((p) => p.autor === 'cliente')
    .map((p) => ({ id: String(p.id), texto: normalizar(p.texto).slice(0, RAFAGA_MAX_CARACTERES), creadoEnMs: p.creadoEnMs }));
}

/** Una fecha de PostgreSQL (Date, o texto si el controlador no la convierte) en milisegundos. */
function momentoMs(valor: Date | string | null | undefined): number | null {
  if (valor instanceof Date) return Number.isNaN(valor.getTime()) ? null : valor.getTime();
  return instanteMs(valor ?? null);
}

/**
 * la decisión en inglés. Con la conversación en inglés (AGENTE_INGLES encendido), la respuesta se
 * traduce frase a frase (turnos/ingles.ts); si algo no tiene traducción, sale en español con la línea en inglés que lo
 * avisa y una marca para el equipo («escribe en inglés»). En español, tal cual. Pura.
 */
export function conIdioma(decision: Decision, idioma: 'es' | 'en'): Decision {
  if (idioma !== 'en' || decision.respuesta === null) return decision;
  const t = traducirAlIngles(decision.respuesta);
  if (t.completo) return { ...decision, respuesta: t.texto, flags: [...decision.flags, FLAG_EN_TRADUCIDA] };
  const marca = !decision.escalar;
  return {
    ...decision,
    respuesta: t.texto,
    marca: decision.marca || marca,
    motivo: decision.escalar || decision.marca ? decision.motivo : (decision.motivo ?? MOTIVO_IDIOMA_INGLES),
    flags: [...decision.flags, FLAG_EN_SIN_TRADUCCION],
  };
}

/**
 * (sandbox, conversación 47): al pasar a una asesora sin ningún cupo apartado, el modelo escribió «Gracias por
 * elegir ese espacio 🌸 A esta hora nadie del equipo atiende…» (el cliente había dicho «la primera», pero no se apartó
 * nada). ¿Pasa este turno a una persona desde la agenda SIN una reserva apartada? Pura.
 */
export function traspasoSinReserva(decision: Pick<Decision, 'escalar' | 'flags'>, agenda: Pick<EstadoAgenda, 'enCurso' | 'ofrecidasIa' | 'reservaIa'> | null | undefined): boolean {
  if (!decision.escalar) return false;
  const f = decision.flags;
  if (f.includes(FLAG_APARTADA) || f.includes(FLAG_RESERVA_PENDIENTE) || f.some((x) => x.startsWith(PREFIJO_INICIO)) || agenda?.reservaIa) return false;
  return f.includes(FLAG_AGENDA) || Boolean(agenda?.enCurso || agenda?.ofrecidasIa?.length);
}

/** Marca del turno: se quitó del traspaso una frase que decía que eligió o que se apartó un espacio. */
export const FLAG_SIN_ESPACIO_ELEGIDO = 'traspaso:sin_espacio_elegido';

/** Lo que el modelo no puede decir en ese traspaso: que eligió, apartó, separó, reservó o agendó un espacio. */
export const GUIA_SIN_RESERVA =
  'No se apartó, separó ni reservó ningún horario: no le digas que eligió, apartó, separó o reservó un espacio, ni le agradezcas por elegirlo; la asesora le ayuda a escoger uno.';
const AFIRMA_ESPACIO =
  /\b(?:gracias por (?:elegir|escoger|seleccionar|tomar)|elegiste|escogiste|seleccionaste|(?:has|ha) (?:elegido|escogido|seleccionado)|(?:ya )?(?:te |lo |la )?(?:aparte|aparto|separe|separo|reserve|reservo|agende|apartamos|separamos|reservamos|agendamos)\b|(?:quedo|queda|quedaste|esta|ya esta|ya quedo) (?:apartad|separad|reservad|agendad)\w*|(?:espacio|cupo|horario|cita) (?:elegid|escogid|apartad|separad|reservad|agendad)\w*|ese espacio)/;

/**
 * el texto del traspaso sin las frases que dicen que eligió o que se apartó un espacio (`traspasoSinReserva`).
 * `null` si no hay nada que quitar; `''` si no queda nada (quien llama pone el texto del motor). Pura.
 */
export function sinEspacioElegido(texto: string): string | null {
  const todas = frasesDeTexto(texto);
  const quedan = todas.filter((f) => !AFIRMA_ESPACIO.test(normalizar(f)));
  if (quedan.length === todas.length) return null;
  if (quedan.length) quedan[0] = quedan[0]!.replace(/^(\W*)(\p{Ll})/u, (_m, antes: string, letra: string) => `${antes}${letra.toUpperCase()}`);
  return quedan.join(' ');
}

/** R4c: marca del turno: se quitó del traspaso de la agenda la frase que le pedía elegir un horario (o la lista). */
export const FLAG_SIN_PEDIR_ELEGIR = 'traspaso:sin_pedir_elegir';
/** R4c: lo que le pide elegir un horario («cuál de estos espacios quieres», «¿Cuál prefieres?», «elige uno»). Normalizado. */
const PIDE_ELEGIR =
  /\b(?:cual de (?:estos|estas|esos|esas|los|las)\b|cual (?:prefieres|te queda|te sirve|eliges|escoges|quieres|te gusta)\b|(?:que|cual) (?:horario|espacio|opcion|franja) (?:prefieres|te queda|quieres|eliges)\b|(?:elige|escoge|elijas|escojas|selecciona|escogeme|eligeme)\b|(?:me )?digas cual\b|dime cual\b)/;
/** R4c: una línea de la lista de horarios («- Lunes 26 de octubre a las 12:00 p. m.», «• Martes…, 8:00 a. m.»). */
const LINEA_DE_HORARIO = /^\s*(?:[-•*·]|\d+[.)])\s.*(?:\d{1,2}(?::\d{2})?\s*(?:a|p)\.?\s?m\.?|\d{1,2}:\d{2})/iu;

/**
 * R4c: el texto de un traspaso desde la agenda sin las frases que le piden elegir un horario ni la lista de
 * horarios (la IA ya no la agenda: la asesora le ayuda). `null` si no hay nada que quitar; `''` si no queda nada (quien
 * llama pone el texto del motor). Pura.
 */
export function sinPedirElegir(texto: string): string | null {
  const todas = frasesConSuEmoji(texto);
  const quedan = todas.filter((f) => !PIDE_ELEGIR.test(normalizar(f)) && !LINEA_DE_HORARIO.test(f));
  if (quedan.length === todas.length) return null;
  if (quedan.length) quedan[0] = quedan[0]!.replace(/^(\W*)(\p{Ll})/u, (_m, antes: string, letra: string) => `${antes}${letra.toUpperCase()}`);
  return quedan.join(' ');
}

/**
 * H-K (verificador r4b): ¿este turno deja sin uso los valores de los datos de la agenda? La cita confirmada por la IA, la
 * autorización revocada o rechazada, o una solicitud sobre sus datos (supresión, `revocacion_datos`, `solicitud_datos`,
 * `tambien_datos`). Pura.
 */
export function olvidaLosDatosDeLaAgenda(decision: Pick<Decision, 'motivo' | 'flags' | 'consentimiento'>): boolean {
  return (
    decision.motivo === MOTIVO_AGENDA_IA_CONFIRMADA ||
    decision.motivo === 'revocacion_datos' ||
    decision.motivo === 'solicitud_datos' ||
    decision.consentimiento === 'rechazado' ||
    decision.flags.some((f) => f === 'tambien_datos' || f === 'revocacion_datos' || f === 'solicitud_datos')
  );
}

/** En vivo B: lo que no leyó nada (para completar el tipo del documento cuando el extractor no responde). */
const EXTRACCION_VACIA: DatosAgendaExtraidos = {
  nombres: null,
  apellidos: null,
  tipoDocumento: null,
  numeroDocumento: null,
  edad: null,
  fechaNacimiento: null,
  datosDe: 'incierto',
  eleccion: null,
  servicio: null,
  correccion: false,
  ambiguo: false,
};

/** Los campos del cliente que cuentan como un dato nuevo (la elección y el servicio no). */
const CAMPOS_DE_LA_CLIENTE = ['nombres', 'apellidos', 'tipoDocumento', 'numeroDocumento', 'edad', 'fechaNacimiento'] as const;

/**
 * En vivo A y H-A (verificador r4b): ¿trajo este mensaje un dato nuevo y válido? Un campo que lo unido tiene y lo
 * recordado no (el nombre sin el apellido, el número sin el tipo…). Lo ya recordado no cuenta. Pura.
 */
export function hayDatoNuevo(recordados: Pick<DatosValidados, (typeof CAMPOS_DE_LA_CLIENTE)[number]> | null, unidos: Pick<DatosValidados, (typeof CAMPOS_DE_LA_CLIENTE)[number]>): boolean {
  return CAMPOS_DE_LA_CLIENTE.some((c) => unidos[c] !== null && (recordados?.[c] ?? null) === null);
}

/**
 * R3-A: lo que la IA le pidió en su último mensaje de la agenda (la clave `agenda_pregunta:`), dicho para el
 * extractor (C1, `preguntaPendiente`). `null` si no fue una pregunta de la agenda. Pura.
 */
export function preguntaPendienteDeLaAgenda(clave: string | null, faltaElTipo = false): string | null {
  if (!clave) return null;
  if (clave.startsWith(`${CLAVE_PIDE_DATOS_IA}:`)) {
    const faltan = clave.slice(CLAVE_PIDE_DATOS_IA.length + 1).split('+').filter((p): p is ParteDelPerfilAgendaIa => ['nombre', 'documento', 'fecha', 'correo'].includes(p));
    // En vivo B: dio el número y se le preguntó solo el tipo («cédula», «cc», «pasaporte»…). A2 (verificador R6b, C20): y lo
    // demás que faltaba (la edad): antes solo el tipo, y un «29» suelto no se leía como la edad.
    if (faltaElTipo && faltan.includes('documento')) {
      const resto = faltan.filter((p) => p !== 'documento');
      return `su tipo de documento (ya dio el número): cédula de ciudadanía, cédula de extranjería, pasaporte o PPT${resto.length ? `; y además ${loQueSePide(resto)}` : ''}`;
    }
    return faltan.length ? `sus datos para agendar: ${loQueSePide(faltan)}` : 'sus datos para agendar';
  }
  if (clave === 'franja') return 'que elija uno de los horarios ofrecidos';
  if (clave === CLAVE_CONFIRMAR_IA) return 'que confirme la cita con un «sí» tras leerle el resumen';
  if (clave === CLAVE_PARA_QUIEN) return 'si la asesoría es para ella o para otra persona';
  if (clave === CLAVE_DATOS_TUYOS || clave === CLAVE_DATOS_TUYOS_PARCIAL) return 'si los datos que dio son suyos';
  return null;
}

/**
 * R11c (F3): ¿la decisión de hoy calla en una conversación que ya es de las personas? Sin respuesta y sin pasar (`callar`:
 * atendida por personas o ya escalada), o el riesgo vital que solo deja la nota (`riesgo_vital_con_personas`,
 * `ya_escalada`). Pura.
 */
export function calladaTrasTraspaso(decision: Pick<Decision, 'respuesta' | 'escalar' | 'motivo' | 'flags'>): boolean {
  if (decision.respuesta !== null) return false;
  if (!decision.escalar) return decision.motivo === 'atendida_por_personas' || decision.motivo === 'ya_escalada';
  return decision.motivo === 'riesgo_vital' && decision.flags.some((f) => f === 'riesgo_vital_con_personas' || f === 'ya_escalada');
}

/** la clave del protocolo de riesgo vital (`IA_POR_DEFECTO` y la siembra 071/072). */
export const CLAVE_PROTOCOLO_CRISIS = 'crisis';
/**
 * (reunión, E3-60: «pasan etiqueta a persona pero la IA sigue atendiendo»): el paso a personas de un
 * riesgo vital (lo vea la red del motor o lo clasifique el modelo) lleva FLAG_IA_DETENIDA si el protocolo «Crisis o riesgo
 * vital» del CRM pasa a una persona sin que la IA siga atendiendo (`detieneIa`; por defecto, no: cambio de decisión del
 * responsable, «la IA no se calla… notifica, pero continúa»). El resto de motivos, igual:
 * los demás protocolos lo ponen al aplicarse (aplicar_servicio). Pura.
 */
export function conIaDetenida(motivo: string | null, flags: readonly string[], config: Pick<ConfiguracionIaEfectiva, 'protocolosQueDetienen'> | null | undefined): string[] {
  if (motivo !== 'riesgo_vital' || flags.includes(FLAG_IA_DETENIDA) || !protocoloDetieneIa(config, CLAVE_PROTOCOLO_CRISIS)) return [...flags];
  return [...flags, FLAG_IA_DETENIDA];
}

/** los bytes del archivo del material (`{ base64 }` del CRM), o `null` si no tiene esa forma o pasa de 5 MB. Pura. */
/** El mensaje que armó el CRM para un documento (`{ texto }`), o `null` si no tiene la forma. Pura. */
export function textoDelEnlace(crudo: unknown): string | null {
  const texto = (crudo as { texto?: unknown } | null)?.texto;
  return typeof texto === 'string' && texto.trim() && texto.length <= 2000 ? texto : null;
}

export function archivoDelMaterial(crudo: unknown): Uint8Array | null {
  const b = (crudo as { base64?: unknown } | null)?.base64;
  if (typeof b !== 'string' || !b || b.length > 7_200_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b)) return null;
  const datos = Buffer.from(b, 'base64');
  return datos.length ? new Uint8Array(datos) : null;
}
