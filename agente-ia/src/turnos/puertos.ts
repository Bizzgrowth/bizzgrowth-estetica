import type {
  ConsultaFranjasAgendaIa,
  ContextoAgente,
  PeticionApartarAgendaIa,
  PeticionConfirmarAgendaIa,
  PeticionConsentimiento,
  PeticionContextoAgente,
  PeticionUnirCelular,
  PeticionAlertaTurno,
  PeticionAnotarListaEspera,
  PeticionBienvenidaAnuncio,
  RespuestaAlertaTurno,
  RespuestaAnotarListaEspera,
  RespuestaBienvenidaAnuncio,
  RespuestaUnirCelular,
  PeticionLiberarAgendaIa,
  PeticionPrimeraRespuesta,
  PeticionValidarAgendaIa,
  RespuestaApartarAgendaIa,
  RespuestaConfirmarAgendaIa,
  RespuestaFranjasAgendaIa,
  RespuestaLiberarAgendaIa,
  RespuestaValidarAgendaIa,
  PeticionCitasAgendaIa,
  PeticionCancelarAgendaIa,
  PeticionReagendarAgendaIa,
  RespuestaCitasAgendaIa,
  RespuestaCancelarAgendaIa,
  RespuestaReagendarAgendaIa,
} from '../comun/contratos';
import type { Anuncio } from './anuncio';
import type { MensajeHistorial } from './historial-chatwoot';
import type { EstadoChatwoot } from './relectura';

/** Lo que el agente necesita de Chatwoot. La implementación real va por la red `interna`. */
export interface PuertoChatwoot {
  /** Envía un mensaje visible para el cliente. Devuelve el id del mensaje en Chatwoot. */
  enviar(conversacionId: string, texto: string): Promise<string>;
  /**
   * nota de voz (OGG/Opus) visible para el cliente, después del
   * texto. Devuelve el id del mensaje. Opcional: sin ella, solo texto.
   */
  enviarNotaDeVoz?(conversacionId: string, audio: Uint8Array): Promise<string>;
  /** el indicador «escribiendo…» del bot en la conversación (`toggle_typing_status`). Opcional. */
  escribiendo?(conversacionId: string, encendido: boolean): Promise<void>;
  /**
   * (cerebro): un archivo (el PDF de términos de la asesoría, o
   * una ficha cuando se autoricen las fotos) con su texto, visible para la
   * cliente. Opcional: sin él, el material de archivo no sale.
   */
  enviarArchivo?(conversacionId: string, archivo: { datos: Uint8Array; nombre: string; tipo: string }, texto: string): Promise<string>;
  /**
   * el archivo de un adjunto (la nota de voz del cliente),
   * SOLO del origen interno de Chatwoot, con tope de bytes. Opcional: sin
   * ella, el audio se trata como hoy (adjunto sin texto).
   */
  descargarAdjunto?(url: string, topeBytes: number): Promise<{ datos: Uint8Array; tipo: string | null }>;
  /** Nota privada: la ven las asesoras, nunca el cliente. */
  nota(conversacionId: string, texto: string): Promise<void>;
  /** Paso a personas: la conversación pasa de «pending» a «open». */
  abrir(conversacionId: string): Promise<void>;
  /** Asigna la conversación a un equipo (contact center). */
  asignarEquipo(conversacionId: string, equipoId: string): Promise<void>;
  /**
   * Suma etiquetas sin quitar las que ya tenga (Chatwoot reemplaza la lista
   * entera). H7: en cola por conversación, relee después de escribir y
   * reintenta una vez; lanza si la lectura falla (sin escribir) o si la
   * etiqueta pedida sigue sin estar.
   */
  sumarEtiquetas(conversacionId: string, etiquetas: string[]): Promise<void>;
  /**
   * Atributos de la conversación visibles en la barra lateral; se fusionan con los que haya.: una
   * clave en `null` se quita, si está; si no está, no pasa nada.
   */
  atributos(conversacionId: string, valores: Record<string, string | null>): Promise<void>;
  /** H3: estado de la conversación ahora mismo (`conversations#show`, con el token del bot). */
  conversacion(conversacionId: string): Promise<EstadoChatwoot>;
  /**
   * «La IA continúa» (`ia-continua.ts`): la respuesta cruda de `conversations#show`, pasar la conversación
   * a `pending` (vuelve al bot; la asignación no se toca) y quitar una etiqueta sin tocar las demás. Opcionales: un
   * puerto sin ellos no ofrece «La IA continúa» (responde que no puede).
   */
  conversacionCruda?(conversacionId: string): Promise<unknown>;
  pasarAPendiente?(conversacionId: string): Promise<void>;
  quitarEtiqueta?(conversacionId: string, etiqueta: string): Promise<void>;
  /**
   * Quita a la persona asignada (`assignments` con `assignee_id: null`; el estado no cambia). Lo usa la conversación
   * resuelta que el cliente reabre: vuelve al bot sin la asesora de antes. Opcional: sin él, la asignación se queda.
   */
  desasignar?(conversacionId: string): Promise<void>;
  /**
   * H2: los mensajes de la conversación, de los más nuevos hacia
   * atrás, hasta `tope`, hasta pasar `desdeMs` o hasta llegar a
   * `ultimoConocido`, con el token del usuario técnico de lectura. `null` si
   * ese token no está configurado (el agente se comporta como antes). Lanza si
   * Chatwoot no responde en `plazoMs`.
   */
  leerMensajes(
    conversacionId: string,
    opciones: { ultimoConocido: number | null; desdeMs: number; tope: number; plazoMs: number },
  ): Promise<MensajeHistorial[] | null>;
  /**
   * A-HIST H6: los mensajes de la conversación ANTERIOR del mismo contacto (la más reciente distinta de
   * esta, con actividad desde `desdeMs`), con el mismo token de lectura y la misma forma que `leerMensajes`. `[]` si no
   * hay o sin el token. Opcional: un puerto sin él se comporta como antes (solo la conversación actual).
   */
  conversacionAnterior?(
    contactoId: string,
    conversacionId: string,
    opciones: { desdeMs: number; tope: number; plazoMs: number },
  ): Promise<MensajeHistorial[]>;
  /**
   * ANUNCIO: el anuncio de origen de la conversación (`content_attributes.referral` de su primer entrante
   * que lo traiga), leído de sus PRIMEROS mensajes con el token del usuario técnico de lectura. Sin `ctwa_clid` (lo quita
   * el lector). `null` si no hay; lanza si Chatwoot no responde en `plazoMs`. Opcional: sin él, solo cuenta el anuncio
   * que trae el webhook.
   */
  anuncioDelHistorial?(conversacionId: string, plazoMs: number): Promise<Anuncio | null>;
}

/** Lo que el agente necesita del CRM, por su API interna (ADR-018). */
export interface PuertoCrm {
  contexto(peticion: PeticionContextoAgente): Promise<ContextoAgente>;
  /**
   * Solo las banderas del corte, para volver a mirarlas antes de enviar lo
   * que redactó el modelo. Misma petición que `contexto`.
   */
  pausa(peticion: PeticionContextoAgente): Promise<ContextoAgente['pausa']>;
  registrarConsentimiento(peticion: PeticionConsentimiento): Promise<void>;
  marcarReferente(clienteId: string): Promise<void>;
  registrarPrimeraRespuesta(leadId: string, peticion: PeticionPrimeraRespuesta): Promise<void>;
  /** el archivo de una pieza del material encendida (`{ nombreArchivo, tipoMime, base64 }`). Opcional: sin él, no sale. */
  agenteMaterialArchivo?(id: string): Promise<unknown>;
  /**
   * Un documento que la IA puede enviar: el CRM crea un enlace que vence para esa conversación y devuelve el mensaje
   * listo (`{ texto, venceEn }`). Opcional: sin él, el documento no sale.
   */
  agenteDocumentoEnlace?(documentoId: string, conversacionId: number): Promise<unknown>;
  /**
   * el calendario propio de la IA en el CRM (`contratos/src/agenda-ia.ts`,).
   * Opcionales: un puerto sin ellos se comporta como con la agenda apagada (la asesora confirma). Lanzan si el CRM no
   * responde o si la respuesta no cumple el contrato.
   */
  agendaIaFranjas?(consulta: ConsultaFranjasAgendaIa): Promise<RespuestaFranjasAgendaIa>;
  agendaIaValidar?(peticion: PeticionValidarAgendaIa): Promise<RespuestaValidarAgendaIa>;
  agendaIaApartar?(peticion: PeticionApartarAgendaIa): Promise<RespuestaApartarAgendaIa>;
  agendaIaLiberar?(peticion: PeticionLiberarAgendaIa): Promise<RespuestaLiberarAgendaIa>;
  /**
   * confirmar la reserva apartada con las partes del perfil que dio el cliente (nunca sus valores).
   * Opcional: sin él, con los datos completos la reserva pasa a la asesora como antes. Lanza si el CRM no responde (plazo
   * de 4 s), si la ruta no existe (404) o si la respuesta no cumple el contrato; el turno pasa entonces a una asesora.
   */
  agendaIaConfirmar?(peticion: PeticionConfirmarAgendaIa): Promise<RespuestaConfirmarAgendaIa>;
  /**
   * las citas vigentes de quien escribe, y cancelar o mover una confirmada por el chat.
   * Opcionales: sin ellos, como antes (cambiar o cancelar una cita confirmada lo hace el equipo: pasar_a_asesora).
   */
  agendaIaCitas?(peticion: PeticionCitasAgendaIa): Promise<RespuestaCitasAgendaIa>;
  agendaIaCancelar?(peticion: PeticionCancelarAgendaIa): Promise<RespuestaCancelarAgendaIa>;
  agendaIaReagendar?(peticion: PeticionReagendarAgendaIa): Promise<RespuestaReagendarAgendaIa>;
  /**
   * S3d: la búsqueda en el catálogo del CRM (`cerebro/contrato-catalogo.ts`), para el precio que el negocio
   * marcó como decible (`precioDecible`). Opcional: sin ella, ningún precio de servicio se dice (como antes).
   */
  agenteCatalogoBuscar?(consulta: string): Promise<unknown>;
  /**
   * une al MISMO lead (o cliente) el celular que dio quien escribe por Instagram o Facebook sin él
   * (`POST /api/interno/agente/celular`). Opcional: sin él, el celular no se une (el equipo lo ve en el chat). Lanza si el
   * CRM no responde; quien llama nunca deja que eso pare el turno.
   */
  unirCelular?(peticion: PeticionUnirCelular): Promise<RespuestaUnirCelular>;
  /**
   * alertas al turno, lista de espera y bienvenida por anuncio (todo apagado en el CRM por defecto).
   * Opcionales: un puerto sin ellos se comporta como antes. Ninguno lleva texto del cliente.
   */
  alertaTurno?(peticion: PeticionAlertaTurno): Promise<RespuestaAlertaTurno>;
  listaEsperaActiva?(): Promise<boolean>;
  listaEsperaAnotar?(peticion: PeticionAnotarListaEspera): Promise<RespuestaAnotarListaEspera>;
  listaEsperaPorAvisar?(): Promise<{ id: string; conversacionId: string; servicio: string | null; cupoInicio: string }[]>;
  listaEsperaAvisada?(peticion: { id: string; resultado: 'enviada' | 'fallo'; motivo?: string }): Promise<void>;
  bienvenidaAnuncio?(peticion: PeticionBienvenidaAnuncio): Promise<RespuestaBienvenidaAnuncio>;
}

export const PUERTO_CHATWOOT = Symbol('PUERTO_CHATWOOT');
export const PUERTO_CRM = Symbol('PUERTO_CRM');
