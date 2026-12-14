import type { AnonimizacionClienteVista } from './anonimizar-cliente';
import type { CodigoPermiso, NombreRol } from './permisos';

export const ESTADOS_USUARIO = ['activo', 'suspendido', 'retirado'] as const;
export type EstadoUsuario = (typeof ESTADOS_USUARIO)[number];

export const ESTADOS_CUENTA = ['activa', 'archivada'] as const;
export type EstadoCuenta = (typeof ESTADOS_CUENTA)[number];

export const ESTADOS_CLIENTE = ['activo', 'inactivo', 'no_contactar'] as const;
export type EstadoCliente = (typeof ESTADOS_CLIENTE)[number];

export const ESTADOS_LEAD = ['nuevo', 'en_atencion', 'convertido', 'perdido'] as const;
export type EstadoLead = (typeof ESTADOS_LEAD)[number];

export const MODOS_COMUNICACION = ['formal', 'calido', 'no_escribir'] as const;
export type ModoComunicacion = (typeof MODOS_COMUNICACION)[number];

export const TONOS_AGENTE = ['formal', 'calido', 'personalizado'] as const;
export type TonoAgente = (typeof TONOS_AGENTE)[number];

export const CANALES = ['local', 'whatsapp', 'instagram', 'facebook', 'referido'] as const;
export type Canal = (typeof CANALES)[number];

export const TIPOS_DOCUMENTO = ['CC', 'CE', 'PA', 'TI'] as const;
export type TipoDocumento = (typeof TIPOS_DOCUMENTO)[number];

export const SEXOS = ['femenino', 'masculino', 'otro', 'no_declara'] as const;
export type SexoGenero = (typeof SEXOS)[number];

export const TIPOS_CITA = ['asesoria', 'servicio', 'control'] as const;
export type TipoCita = (typeof TIPOS_CITA)[number];

export const ESTADOS_CITA = [
  'propuesta',
  'confirmada_local',
  'asistio',
  'no_asistio',
  'cancelada',
  'liberada',
] as const;
export type EstadoCita = (typeof ESTADOS_CITA)[number];

/**
 * Estados de una cita que ya no ocupan la agenda: no se pintan en el
 * calendario, no chocan con otra cita, no cuentan en la capacidad del día ni en
 * «citas de hoy». Una sola lista para todo el CRM.
 */
export const ESTADOS_CITA_QUE_NO_OCUPAN: readonly EstadoCita[] = ['cancelada', 'liberada'];

export const CONSENTIMIENTOS = ['pendiente', 'aceptado', 'rechazado'] as const;
export type EstadoConsentimiento = (typeof CONSENTIMIENTOS)[number];

export interface UsuarioVista {
  id: string;
  nombreCompleto: string;
  /**
   * Cómo prefiere que le llamen. Es lo que usa el panel para saludar: el
   * nombre completo de la base suele ser el legal («el profesional
   * Pérez»), que no es como se dirige uno a una persona.
   */
  nombreCorto?: string | null;
  /**
   * Foto de perfil que subió la persona, como data URL
   * (`data:image/webp;base64,…`, 256×256, ≤ 200 KB; migración 066). `null` o
   * ausente: el panel pinta el avatar generado. Solo viene en la vista de la
   * sesión (`/sesion`, `/sesion/yo`), no en los listados de usuarios.
   */
  foto?: string | null;
  email: string;
  rol: NombreRol;
  cuentaId: string | null;
  estado: EstadoUsuario;
  permisos: CodigoPermiso[];
  /**
   * El único rol de negocio de una persona del equipo (`user`), o `null` si no
   * tiene. Viene en la lista de Usuarios, en el alta y en la vista de la sesión:
   * con él la lista y el menú dicen el rol de la cuenta, no «Equipo».
   */
  rolNegocio?: string | null;
  /**
   * Su rol solo consulta: ve sus módulos sin cambiar nada.
   * Viene en la vista de la sesión; el panel esconde lo que escribe.
   */
  soloLectura?: boolean;
  /**
   * tiene la verificación en dos pasos activa. Solo en la lista de Usuarios: con él la fila ofrece
   * «Restablecer la verificación en dos pasos» a quien administra. Ausente en la vista de la sesión.
   */
  segundoFactorActivo?: boolean;
  /**
   * La contraseña la puso otra persona (Gestión al crear la cuenta) y todavía no la cambió. Viene en la vista de la
   * sesión: el panel lleva a «Cambiar la contraseña» antes de cualquier otra pantalla, y la API responde 403
   * `contrasena_por_cambiar` a todo lo que no sea el perfil propio.
   */
  debeCambiarContrasena?: boolean;
}

export interface CuentaVista {
  id: string;
  nombre: string;
  zonaHoraria: string;
  estado: EstadoCuenta;
  /**
   * Datos de la sede. Todos opcionales: un negocio se da de alta en un minuto
   * y se completa después. Exigirlos en el alta solo consigue que alguien
   * invente un NIT para pasar de pantalla.
   */
  nit?: string | null;
  ciudad?: string | null;
  departamento?: string | null;
  direccion?: string | null;
  telefono?: string | null;
  emailContacto?: string | null;
  /** Registro del prestador ante la Secretaría de Salud. */
  codigoRegistro?: string | null;
  notas?: string | null;
}

export interface SesionEmitida {
  accessToken: string;
  refreshToken: string;
  expiraEn: number;
  usuario: UsuarioVista;
  cuentaActiva: CuentaVista | null;
  /**
   * Al entrar con la contraseña: el código de seguridad ya se le exige y no lo tiene activo. El panel la lleva directo a
   * activarlo y, después, entra. Solo viene cuando es verdadero.
   */
  mfaPorActivar?: true;
}

export interface ClienteVista {
  id: string;
  nombres: string;
  primerApellido: string;
  segundoApellido: string | null;
  tipoDocumento: TipoDocumento | null;
  documento: string | null;
  telefono: string;
  email: string | null;
  fechaNacimiento: string | null;
  sexoGenero: SexoGenero | null;
  direccion: string | null;
  canalOrigen: Canal;
  notasComerciales: string | null;
  modoComunicacion: ModoComunicacion;
  estado: EstadoCliente;
  profesionalPreferidoId: string | null;
  /** Anonimizada (183): cuándo y qué falta en Chatwoot. Ausente o null: no lo está. */
  anonimizacion?: AnonimizacionClienteVista | null;
}

/**
 * Ficha v2 (auditoría F2-): lo que la asesora guardó en el lead desde la ficha del panel «Contacto» de
 * Chatwoot (migración 056) y precarga el diálogo de conversión (`GET /leads/:id/datos-ficha`). Los mismos nombres que
 * el cuerpo de `POST /leads/:id/convertir`. `null` donde no escribió nada.
 */
export interface DatosFichaLead {
  nombres: string | null;
  primerApellido: string | null;
  segundoApellido: string | null;
  tipoDocumento: TipoDocumento | null;
  documento: string | null;
}

/**
 * lo que la edición del lead precarga y no viaja en la lista (`GET /api/leads/:id/edicion`). Aparte de
 * `DatosFichaLead`, que solo lleva lo que necesita la conversión (F2-8).
 */
export interface DatosEdicionLead {
  correo: string | null;
}

export interface LeadVista {
  id: string;
  nombre: string;
  telefono: string;
  canal: Canal;
  estado: EstadoLead;
  clienteId: string | null;
  notas: string | null;
  /** Atribución de origen, inmutable desde el primer contacto. */
  utmOrigen: string;
  utmCampana: string | null;
  /** la asesora del lead (`leads.asignado_a`; con conversación, la de Chatwoot). */
  asignadoA: { id: string; nombre: string } | null;
  /** el servicio de interés (`leads.servicio_interes_id`). */
  servicioInteresId: string | null;
}

/**
 * `PATCH /api/leads/:id`. Lo del formulario de alta que se puede cambiar, más el correo y el servicio de
 * interés; solo los campos que llegan. El canal y el origen no se editan: son la atribución.
 */
export interface EditarLeadEntrada {
  nombre?: string;
  telefono?: string;
  correo?: string | null;
  servicioInteresId?: string | null;
  notas?: string | null;
}

/** a quién se le puede asignar un lead (`GET /api/leads/asesoras`). */
export interface AsesoraLeadVista {
  usuarioId: string;
  nombre: string;
  /** Tiene su usuario de Chatwoot vinculado: hace falta para asignar un lead con conversación. */
  enChatwoot: boolean;
}

/** `PUT /api/leads/:id/asesora`. `null` lo deja sin asesora. */
export interface AsignarLeadEntrada {
  usuarioId: string | null;
}

/**
 * Scoring de leads (P3).
 *
 * No existe un nivel «descartado» y no es un olvido: el score ordena la
 * atención y nunca excluye a nadie.
 */
export type NivelLead = 'frio' | 'tibio' | 'caliente';
/** dónde se puso a mano una temperatura (`lead_scores.fijado_vista`, migración 120). */
export const VISTAS_TEMPERATURA_MANUAL = ['ficha_chatwoot', 'etiqueta_chatwoot', 'panel_crm'] as const;
export type VistaTemperaturaManual = (typeof VISTAS_TEMPERATURA_MANUAL)[number];

/** Alertas del SLA de primera respuesta, al 50 / 100 / 150 %. */
export type EstadoSla = 'a_tiempo' | 'por_vencer' | 'vencido' | 'critico';

export type TipoCriterio =
  | 'servicio_interes'
  | 'ticket_potencial'
  | 'intencion'
  | 'capacidad_pago'
  | 'urgencia_comercial'
  | 'recencia'
  | 'canal'
  // Señales derivadas de las conversaciones de WhatsApp.
  | 'respuesta_whatsapp'
  | 'etapa_embudo'
  | 'recencia_actividad_whatsapp'
  | 'intencion_agendar_o_precio'
  | 'tomada_por_asesora'
  // Señal definida por el negocio: si el lead escribe alguna de sus palabras, suma su peso.
  | 'palabras_clave';

export interface CriterioScoring {
  codigo: string;
  nombre: string;
  tipo: TipoCriterio;
  peso: number;
  /**
   * Un criterio apagado no suma al puntaje. `GET scoring/criterios` devuelve también los apagados para que se puedan
   * volver a encender (antes, poner un peso en 0 lo hacía desaparecer de la pantalla para siempre). Opcional: un
   * backend anterior solo mandaba los activos.
   */
  activo?: boolean;
  /** Las palabras de una señal del negocio (`palabras_clave`); vacío en los demás. Opcional: un backend anterior no lo manda. */
  terminos?: string[];
}

/** Cuerpo de `POST scoring/senales` y `PATCH scoring/senales/:codigo`. */
export interface SenalNegocioEntrada {
  nombre: string;
  terminos: string[];
  peso: number;
}

export interface UmbralesScoring {
  umbralTibio: number;
  umbralCaliente: number;
  slaMinutos: number;
  /** Temperatura por señales. Al guardar es opcional: sin él se queda lo que ya tenía la cuenta. */
  temperatura?: ReglasTemperaturaScoring;
}

/** Cuándo un lead pasa a caliente, tibio o frío por lo que hace el cliente, y cuánto tarda en enfriarse. */
export interface ReglasTemperaturaScoring {
  porSenales: boolean;
  diasEnfriarCaliente: number;
  diasEnfriarTibio: number;
  minMensajesTibio: number;
}

/** Quién cambió por última vez las reglas de prioridad y cuándo; `por` es `null` si fue la configuración inicial. */
export interface ActualizacionScoring {
  en: string;
  por: string | null;
}

/** Respuesta de `GET` y `PATCH scoring/criterios`. */
export interface ConfiguracionScoringVista {
  items: CriterioScoring[];
  umbrales: UmbralesScoring;
  /** Opcional: un backend anterior no lo manda. */
  actualizacion?: ActualizacionScoring | null;
}

/**
 * cómo quedarían los leads con unas reglas, SIN guardar nada ni tocar Chatwoot
 * (`POST scoring/simular`). Solo conteos: ningún nombre, teléfono ni mensaje.
 */
export interface SimulacionTemperaturaVista {
  /** Leads abiertos que se miraron. */
  leads: number;
  porSenales: boolean;
  /** Cómo están hoy (lo guardado). */
  actual: Record<NivelLead, number>;
  /** Cómo quedarían (respeta la temperatura puesta a mano). */
  distribucion: Record<NivelLead, number>;
  /** Leads que cambiarían de columna. */
  cambianDeTemperatura: number;
  /** Por qué quedaría cada uno, contado por columna (de más a menos). */
  motivos: Record<NivelLead, { motivo: string; texto: string; cantidad: number }[]>;
  /** Etiquetas de Chatwoot que cambiarían (`encendidas` = el CRM las copia hoy a Chatwoot). */
  etiquetas: { encendidas: boolean; cambian: number; conversaciones: number };
  /** Lo que el CRM tiene leído de Chatwoot ahora. */
  foto: { conversaciones: number; leadsConConversacion: number };
}

/**
 * (adenda): el freno de las etiquetas de temperatura en Chatwoot (`GET ejecutivo/etiquetas-temperatura`). Si una
 * vuelta fuera a cambiar demasiadas conversaciones, no se aplica hasta que alguien lo confirme en Supervisión.
 */
export interface FrenoEtiquetasVista {
  /** El CRM copia la temperatura a las etiquetas de Chatwoot. */
  encendidas: boolean;
  frenado: boolean;
  /** Conversaciones cuya etiqueta cambiaría en la última vuelta, de cuántas con lead. */
  porCambiar: number;
  conversaciones: number;
  desde: string | null;
  limite: { maximo: number; porcentaje: number };
  /** Alguien confirmó y se están aplicando (de a poco). */
  autorizado: { en: string; por: string | null; porCambiar: number } | null;
}

export interface AporteCriterio {
  codigo: string;
  nombre: string;
  aporte: number;
}

export interface TarjetaLead {
  leadId: string;
  nombre: string;
  telefono: string;
  canal: string;
  estado: string;
  score: number;
  nivel: NivelLead;
  detalle: AporteCriterio[];
  horasEspera: number;
  sla: EstadoSla;
  primeraRespuestaEn: string | null;
  creadoEn: string;
  /**
   * 059: una persona puso a mano la temperatura (su nombre y cuándo) y el recálculo no la cambia. `vista`: dónde
   * la ficha de Chatwoot, la etiqueta `frio`/`tibio`/`caliente` de la conversación o este tablero; `null` en lo
   * fijado antes de la 120 (era la ficha). reclasificar ya no responde 409: la última decisión de una persona
   * manda, la tome donde la tome. `null`: automática (la calcula el motor). Opcional: un backend anterior no lo manda.
   */
  temperaturaFijada?: { por: string | null; en: string; vista?: VistaTemperaturaManual | null } | null;
  /**
   * «Marcar como cliente» la dejó pendiente porque le faltan datos (qué falta, desde cuándo y en qué etapa). El
   * CRM la pasa sola en cuanto estén. `null`: nada pendiente. Opcional: un backend anterior no lo manda.
   */
  pasoClientePendiente?: { motivo: string; desde: string; etapa: string | null } | null;
  /** Asesora asignada al lead (`leads.asignado_a`), para filtrar por ella en el tablero. `null`: sin asignar. Opcional: un backend anterior no lo manda. */
  asignadoA?: { id: string; nombre: string } | null;
  /** Atribución de origen, para la ficha que se abre desde el tablero. Opcional: un backend anterior no lo manda. */
  utmOrigen?: string | null;
  utmCampana?: string | null;
}

/**
 * Una columna del tablero por temperatura: su total real y las primeras tarjetas. Es lo que devuelve
 * `GET scoring/kanban?nivel=…&cursor=…` («Ver más»).
 */
export interface ColumnaKanban {
  nivel: NivelLead;
  /** Cuántos leads hay de verdad en la columna (con el mismo filtro de perdidos), no cuántos llegaron. */
  total: number;
  tarjetas: TarjetaLead[];
  /** Cursor opaco para pedir las siguientes; `null` si ya no hay más. */
  siguienteCursor: string | null;
}

/**
 * Respuesta de `GET scoring/kanban`. `caliente`, `tibio` y `frio` traen las primeras tarjetas de cada columna (antes
 * traían todo, hasta 300 en total) y se conservan con esa forma para no romper a quien ya las lee; `columnas` añade el
 * total real y el cursor de cada una.
 */
export interface KanbanLeads {
  caliente: TarjetaLead[];
  tibio: TarjetaLead[];
  frio: TarjetaLead[];
  slaMinutos: number;
  /** Total y cursor por columna. Opcional: un backend anterior no lo manda (el total era el largo de la lista). */
  columnas?: Record<NivelLead, Omit<ColumnaKanban, 'tarjetas'>>;
  /** Cuántas tarjetas llegan por columna y por cada «Ver más». */
  porColumna?: number;
}

/** Matriz servicio → profesionales habilitados. */
export interface FilaMatrizRouting {
  servicioId: string;
  servicio: string;
  profesionales: { profesionalId: string; nombre: string; prioridad: number }[];
}

/**
 * Lead que nadie tiene asignado. El motivo distingue «no sabemos qué quiere»
 * de «sabemos qué quiere y nadie lo atiende»: son dos problemas distintos.
 */
export interface LeadSinRouting {
  leadId: string;
  nombre: string;
  servicio: string | null;
  motivo: 'sin_servicio' | 'sin_cobertura';
  creadoEn: string;
}

/** Contexto que recibe quien atiende un lead escalado. */
export interface ContextoEscalamiento {
  leadId: string;
  nombre: string;
  telefono: string;
  canal: string;
  servicio: string | null;
  nivel: string;
  score: number;
  origen: string | null;
  campana: string | null;
  resumen: string;
  /**: si el resumen lo redactó un modelo, se dice. */
  resumenGeneradoPorIa: boolean;
  venceEn: string | null;
  destinatario: { id: string; nombre: string } | null;
}

/** Ciclo del cliente (P4): protocolos, seguimiento y CSAT. */
export interface HitoProtocoloVista {
  id: string;
  orden: number;
  nombre: string;
  tipo: string;
  diasDesdeServicio: number;
  ventanaDias: number;
  pideFoto: boolean;
  /** Texto de referencia para quien escribe al cliente; no es el mensaje literal. Opcional: un backend anterior no lo manda. */
  guiaMensaje?: string;
  /** A quién le llega la tarea si hay que escalarla (problema, foto, duda). Opcional: un backend anterior (sin la 122) no lo manda. */
  escalarA?: EscalarAProtocolo;
}

/** Tipos de paso de un protocolo: seguimiento, control con el mismo profesional y aviso de nueva aplicación. */
export type TipoHitoProtocolo = 'seguimiento' | 'control' | 'reactivacion';

/**
 * A quién se escala un paso del protocolo (migración 122). `profesional` es quien hizo el servicio (
 * «la foto se muestra al profesional»;: el control lo hace el mismo profesional).
 */
export type EscalarAProtocolo = 'profesional' | 'auxiliar' | 'recepcion' | 'asesor';
export const ESCALAR_A_PROTOCOLO: readonly EscalarAProtocolo[] = ['profesional', 'auxiliar', 'recepcion', 'asesor'];

/** Cuerpo de `PATCH protocolos/:id`. Si cambian los pasos, nace una versión nueva y los flujos en curso siguen con la suya. */
export interface ProtocoloEdicion {
  nombre: string;
  descripcion: string;
  servicioId: string | null;
  confirmadoPorNegocio: boolean;
  hitos: {
    nombre: string;
    tipo: TipoHitoProtocolo;
    diasDesdeServicio: number;
    ventanaDias: number;
    pideFoto: boolean;
    guiaMensaje: string;
    /** Opcional para no romper a quien manda el cuerpo de antes: vacío = el profesional. */
    escalarA?: EscalarAProtocolo;
  }[];
}

/** Respuesta de `GET protocolos`: los protocolos vigentes y los servicios del catálogo a los que se puede enganchar uno. */
export interface ProtocolosVista {
  items: ProtocoloVista[];
  /** Opcional: un backend anterior no lo manda. */
  servicios?: { id: string; nombre: string }[];
}

export interface ProtocoloVista {
  id: string;
  codigo: string;
  nombre: string;
  descripcion: string;
  version: number;
  /** false mientras el negocio no confirme las cifras por escrito. */
  confirmadoPorNegocio: boolean;
  /** De qué regla de negocio sale cada cifra, para poder reconciliarla. */
  fuente: string;
  /** Servicio del catálogo que lo abre al marcarse ejecutado; `null` = no cuelga de uno. Opcional: un backend anterior no lo manda. */
  servicioId?: string | null;
  servicioNombre?: string | null;
  hitos: HitoProtocoloVista[];
}

export interface TareaProtocoloVista {
  id: string;
  instanciaId: string;
  cliente: string;
  protocolo: string;
  nombre: string;
  tipo: string;
  objetivoEn: string;
  ventanaHasta: string;
  pideFoto: boolean;
  estado: string;
  escalada: boolean;
  motivoEscalada: string | null;
  /** A quién se escaló (o se escalaría) la tarea. Opcional: un backend anterior (sin la 122) no lo manda. */
  escalarA?: EscalarAProtocolo;
  /** Nombre del profesional que hizo el servicio, si se sabe. */
  profesional?: string | null;
  /** Cliente inventada de la demostración del ciclo: el panel la marca. */
  esDemo?: boolean;
}

export interface CsatPendienteVista {
  id: string;
  /** Para abrir su ficha. Opcional: un backend anterior no lo manda. */
  clienteId?: string;
  cliente: string;
  puntaje: number;
  comentario: string | null;
  creadoEn: string;
  /** Hasta cuándo hay que llamarla (24 h desde que respondió). */
  contactoHumanoAntesDe?: string;
}

/** Supervisión y remarketing (P5/P8). */
export interface KpiEjecutivo {
  codigo: string;
  etiqueta: string;
  valor: number;
  unidad: 'cantidad' | 'cop';
  /** Cómo se calcula. Un KPI sin fórmula visible no se puede discutir. */
  formula: string;
}

/**
 * `GET /api/ejecutivo/resumen` (Indicadores): solo lo que el Dashboard no tiene, los seguimientos del protocolo y la
 * cartera. Leads, embudo, conversión, SLA, clientes y citas viven solo en el Dashboard (`MetricasDashboard`).
 */
export interface PanelEjecutivoVista {
  kpis: KpiEjecutivo[];
  calculadoEn: string;
  incluyeValores: boolean;
}

export interface IntegracionVista {
  codigo: string;
  nombre: string;
  estado: string;
  detalle: string;
  /** solo en «Modelo de IA» (`llm-gateway`): el proveedor en uso, el último que respondió y las últimas 24 h. */
  modelo?: ResumenModeloVista | null;
  /** (fila 18): un aviso que no cambia el color, p. ej. en Chatwoot «El CRM no lee la línea 8…». */
  aviso?: string | null;
}

/** el modelo de IA visto desde el agente, con los proveedores por su nombre (sin códigos ni variables). */
export interface ResumenModeloVista {
  enUso: string | null;
  ultimo: string | null;
  ultimoEn: string | null;
  modo: 'orden' | 'rotar';
  respaldos24h: number;
  /** los que fallaron o no respondieron en 24 h, sin el motivo (nunca «sin saldo»). */
  fallaron: string[];
  claveRechazada: string[];
  enPausa: string[];
  /** Lo que hay que mirar, en una frase; null si todo va bien. */
  aviso: string | null;
}

export interface CorteAgenteVista {
  id: string;
  alcance: string;
  canal?: string | null;
  motivo: string;
  esSimulacro: boolean;
  activadoEn: string;
  /** Nombre de quien lo apagó. */
  activadoPor?: string | null;
  duracionMs: number | null;
}

export interface EstadoAgenteVista {
  cortesActivos: CorteAgenteVista[];
  /** El último «Volver a encender», con quién; null si nunca se apagó. */
  ultimoEncendido?: { en: string; por: string | null } | null;
  colasPausadas: Record<string, boolean>;
  botPausadoGlobal: boolean;
}

export interface HistorialCorteVista {
  id: string;
  alcance: string;
  motivo: string;
  esSimulacro: boolean;
  duracionMs: number | null;
  /** ¿Cumplió el ≤ 60 s del contrato? */
  dentroDelObjetivo: boolean;
  trabajosDescartados: number;
  activadoEn: string;
  reanudadoEn: string | null;
}

export interface CampanaVista {
  id: string;
  nombre: string;
  segmento: string;
  mensaje: string;
  estado: string;
  creadaPor: string;
  creadaEn: string;
  aprobadaPor: string | null;
  aprobadaEn: string | null;
  motivoRechazo: string | null;
  destinatarios: number;
  /** Excluidos por tener un control pendiente. */
  excluidosPorControl: number;
  enviadaEn: string | null;
}

/** Consumo de minutos de voz del mes. */
export interface ConsumoVozVista {
  minutosConsumidos: number;
  minutosCuota: number;
  porcentaje: number;
  minutosRestantes: number;
  umbralesCruzados: number[];
  /** false cuando se agotó la cuota o la cola está pausada a mano. */
  admiteNuevas: boolean;
  nivel: 'normal' | 'aviso' | 'critico' | 'agotado';
  periodo: string;
  colaPausada: boolean;
  proyeccionFinDeMes: number;
  llamadasEnCurso: number;
  /** Lo que reporta el proveedor, si ya se concilió. */
  minutosProveedor: number | null;
  conciliadoEn: string | null;
}

export interface ServicioVista {
  id: string;
  codigo: string;
  nombre: string;
  categoria: string;
  descripcionPublica: string;
  requiereAsesoria: boolean;
  activo: boolean;
  precioReferenciaCop?: number;
  /**
   * «Servicio de alto valor» (migración 122): lo usa el criterio «ticket» del scoring en vez de los precios.
   * Nunca se le muestra al cliente ni al asistente. Opcional: un backend anterior no lo manda.
   */
  altoValor?: boolean;
  /** La marca es la propuesta del CRM y el negocio aún no la revisó («Propuesto: por confirmar por el negocio»). */
  altoValorPropuesto?: boolean;
  /**
   * Es la asesoría: su precio es el mismo que dice la IA (un solo dato, el de «Inteligencia artificial › Asesoría»).
   * Cambiarlo aquí o allá cambia los dos.
   */
  esAsesoria?: boolean;
}

/** Quita tildes y pasa a minúsculas, para comparar nombres y categorías escritos de formas distintas. */
export function claveTexto(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** ¿Es el servicio de la asesoría? Por su código de siempre (`VAL`) o por su nombre («Asesoría»). */
export function esServicioAsesoria(p: { codigo?: string | null; nombre: string }): boolean {
  return (p.codigo ?? '').toUpperCase() === 'VAL' || claveTexto(p.nombre) === 'asesoria';
}

/** Una categoría como se guarda y se muestra: sin espacios de más y con la primera letra en mayúscula. */
export function categoriaVisible(categoria: string): string {
  const limpia = categoria.replace(/\s+/g, ' ').trim();
  return limpia ? limpia.charAt(0).toLocaleUpperCase('es') + limpia.slice(1) : limpia;
}

export interface ProfesionalVista {
  id: string;
  /** null si el profesional no usa el CRM (sin usuario vinculado). */
  usuarioId: string | null;
  nombreVisible: string;
  registroProfesional: string | null;
  especialidades: string[];
  esReferente: boolean;
  /** «Llenar el día desde» (`HH:MM` de Bogotá), o `null` si el día se llena sin orden. */
  preferencias: { llenarDesde: string | null };
  disponibilidad: DisponibilidadVista[];
}

export interface DisponibilidadVista {
  id: string;
  profesionalId: string;
  diaSemana: number;
  horaInicio: string;
  horaFin: string;
  tipo: 'habitual' | 'maraton' | 'eventualidad';
}

export interface HuecoVista {
  inicio: string;
  fin: string;
  /** Empieza antes de «llenar el día desde» del profesional: solo sale cuando ese día ya no le queda hueco desde esa hora. */
  desborde: boolean;
}

/** Por dónde entró una cita. */
export const CANALES_CREACION_CITA = ['asesor', 'agente_ia', 'recepcion'] as const;
export type CanalCreacionCita = (typeof CANALES_CREACION_CITA)[number];

export interface CitaVista {
  id: string;
  clienteId: string;
  profesionalId: string;
  tipo: TipoCita;
  motivo: string;
  inicio: string;
  fin: string;
  estado: EstadoCita;
  intentosConfirmacion: number;
  /** Quién la creó y por qué canal. Nulos en citas anteriores a la migración 024. */
  creadaPor: string | null;
  canalCreacion: CanalCreacionCita | null;
  /**
   * Llamadas del contact center ligadas a esta cita. Se cuentan aparte
   * de `intentosConfirmacion` y no liberan el cupo: ese contador es de los
   * recordatorios automáticos y una cita pagada no se libera por
   * llamadas sin respuesta (sigue abierta).
   */
  llamadasSinRespuesta: number;
  /** Última llamada ligada a la cita en la que alguien contestó o agendó. */
  ultimaLlamadaContestadaEn: string | null;
}

//*****************************************************//
//**** Gestiones manuales del contact center ****//
//*****************************************************//

/** llamadas de seguimiento (salientes) y llamadas entrantes. */
export const TIPOS_INTERACCION = ['llamada_saliente', 'llamada_entrante'] as const;
export type TipoInteraccion = (typeof TIPOS_INTERACCION)[number];

/** «contestó / no contestó / agendó», más «volver a llamar» y «no le interesa». */
export const RESULTADOS_INTERACCION = ['contesto', 'no_contesto', 'volver_a_llamar', 'agendo', 'no_interesa'] as const;
export type ResultadoInteraccion = (typeof RESULTADOS_INTERACCION)[number];

/** Largo máximo de la nota de una gestión: es una nota corta, no una historia. */
export const NOTA_INTERACCION_MAX = 300;

export interface InteraccionVista {
  id: string;
  leadId: string | null;
  clienteId: string | null;
  /** Cita a la que se refiere la llamada, si se indicó. */
  citaId: string | null;
  tipo: TipoInteraccion;
  resultado: ResultadoInteraccion;
  nota: string | null;
  creadaPor: string | null;
  /** Nombre de quien la registró; nulo si esa persona ya no está en el CRM. */
  creadaPorNombre: string | null;
  creadoEn: string;
}

//*****************************************************************//
//**** Ítems ejecutados del día, para gerencia ****//
//*****************************************************************//

export interface ItemEjecutadoVista {
  itemId: string;
  ordenId: string;
  ordenNumero: number;
  estadoOrden: 'borrador' | 'emitida' | 'ejecutada' | 'anulada';
  clienteId: string;
  clienteNombre: string;
  descripcion: string;
  cantidad: number;
  /** Precio congelado al emitir la orden. */
  precioUnitarioCop: number | null;
  /**
   * Valor aplicado = cantidad × precio congelado. El CRM marca el ítem entero
   * como ejecutado (no hay ejecución parcial ni un valor ejecutado aparte).
   */
  valorAplicadoCop: number;
  ejecutadoEn: string;
  responsableId: string | null;
  responsableNombre: string | null;
  /** de la demostración del piloto de órdenes (`es_demo`); el panel lo marca «Demostración». Opcional para dobles antiguos. */
  esDemo?: boolean;
}

export interface EjecutadosDiaVista {
  /** Día de Bogotá, AAAA-MM-DD. */
  dia: string;
  items: ItemEjecutadoVista[];
  totalCop: number;
}

/**
 * Estado del anticipo de la cita («si abonó o no»), leído de `pagos`.
 * Solo `validado` es abono: un pago espera a una persona.
 */
export type AbonoCita = 'validado' | 'por_validar' | 'enlace_enviado' | 'sin_pago';

/**
 * `GET /api/ajustes/cuenta`. `tono`, `costoAsesoriaCop`, `textoIdentificacion`
 * y `botPausado` son lo que el agente recibe hoy; aquí solo se leen: sus
 * escritores están en `AJUSTE_CUENTA_DEL_AGENTE` (validar.ts).
 */
export interface AjusteCuentaVista {
  tono: TonoAgente;
  costoAsesoriaCop: number;
  textoIdentificacion: string;
  botPausado: boolean;
  umbralRecurrenteMeses: number;
  capacidadDia: number;
  canalWhatsapp: 'no_conectado';
  /** `conectado` cuando Chatwoot ya tiene la bandeja de Instagram o de Facebook (pantalla «Instagram y Facebook»). */
  canalInstagram: 'no_conectado' | 'conectado';
}

/** Qué implica encender el envío a Meta, en una línea (a través de la página del negocio). Sin citar el anexo: QA #4. */
export const TEXTO_INTERRUPTOR_META_CAPI =
  'Envía el aviso de cita agendada a la página web del negocio, que lo pasa a Meta. Úsalo solo si el negocio lo autorizó.';

/** Los modos de `CRM_META_CAPI`. */
export type ModoMetaCapiVista = 'apagado' | 'prueba' | 'encendido';

/**
 * `GET` y `PATCH /api/ajustes/meta-capi` (migración 096): el interruptor
 * del envío a Meta en el panel. `CRM_META_CAPI` (`tope`) manda por encima:
 * con `apagado` el panel no puede encenderlo (`puedeEncender: false`).
 * `efectivo` es lo que vale de verdad en cada envío.
 */
export interface InterruptorMetaCapiVista {
  encendidoEnPanel: boolean;
  tope: ModoMetaCapiVista;
  efectivo: ModoMetaCapiVista;
  puedeEncender: boolean;
  /** Último cambio desde el panel (ISO), o `null` si nunca se cambió. */
  cambiadoEn: string | null;
  /** Nombre de quien lo cambió por última vez, o `null`. */
  cambiadoPor: string | null;
  /** cuántas líneas de WhatsApp tienen «Enviar citas a Meta» activo (la tercera capa; se cambian en Conexiones). */
  lineasActivas: number;
  /** Cuántos correos reciben el aviso a marketing cuando se apaga el envío (Conexiones › Avisos de marketing). */
  avisosMarketing: number;
}

/** Quién hizo una acción registrada: una persona (del CRM o de Chatwoot), la IA o el sistema (tareas automáticas). */
export type TipoActorAuditoria = 'persona' | 'ia' | 'sistema';

export interface EventoAuditoriaVista {
  id: string;
  cuentaId: string | null;
  actorId: string | null;
  actorTipo: TipoActorAuditoria;
  /**
   * Persona: su nombre en el CRM o, si la acción vino de Chatwoot sin usuario del CRM, su nombre en Chatwoot. `null` si
   * el usuario ya no existe. La IA y el sistema: `null` (el panel dice «La IA» o «El sistema»).
   */
  actorNombre: string | null;
  /** Correo de la persona del CRM que lo hizo (nulo si vino de Chatwoot, de la IA o del sistema). */
  actorCorreo?: string | null;
  /** De dónde actuó la persona: el CRM o Chatwoot (nulo para la IA y el sistema). */
  actorOrigen?: 'crm' | 'chatwoot' | null;
  accion: string;
  recurso: string;
  recursoId: string | null;
  /**
   * Sobre qué, en palabras: el nombre del cliente o del lead, el título del documento, el servicio… Solo si
   * quien mira tiene el módulo de ese dato; nunca un identificador. Nulo: el panel dice solo el tipo.
   */
  sobre?: string | null;
  antes: Record<string, unknown> | null;
  despues: Record<string, unknown> | null;
  ocurridoEn: string;
}

export interface Lista<T> {
  items: T[];
  siguienteCursor: string | null;
  /** Cuántos hay en total, en todas las páginas, cuando la API lo cuenta (Clientes). */
  total?: number;
}
