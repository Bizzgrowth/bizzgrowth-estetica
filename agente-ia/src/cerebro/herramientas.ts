/*
 * ─── Cerebro con herramientas: las herramientas que el modelo decide usar y que el CÓDIGO ejecuta y valida ──────────
 *
 * El modelo entiende lo que ella dijo y decide qué herramienta usar y con qué argumentos; el código ejecuta y verifica solo
 * HECHOS. Cada herramienta devuelve al modelo un JSON corto
 * con lo encontrado o con lo aceptado y lo rechazado (y por qué). Lo que verifica el código:
 *  · los datos los extrae el modelo; el código comprueba que estén escritos por ella (`anclaje.ts`) y su forma con las
 *    reglas duras (`validarDatosAgenda` sin léxico de palabras, `fusionarDatosAgenda`);
 *  · los datos de otra persona adulta (lo dice el modelo con `paraQuien`) no se guardan;
 *  · apartar: la opción que dice el modelo existe entre los horarios que ella ya vio y el CRM la aparta;
 *  · confirmar: hay horario apartado y los datos completos (y, si la IA confirma, el resumen se mostró antes);
 *  · pasar a una persona: se respeta siempre (lo pide el modelo); la nota lleva lo que ya se sabe, sin valores.
 * Ya no hay regex sobre lo que ella escribió: ni la elección del horario, ni su «sí», ni el día pedido, ni un léxico de
 * insultos para el nombre. Nada de lo que devuelven lleva valores personales.
 */
import {
  celularEnTexto,
  esCodigoPromocion,
  normalizarCodigoPromocion,
  PEDIDA_PROMOCION_MAX,
  pesosAgendaIa,
  rellenarPlantillaIa,
  type ContextoAgente,
  type FranjaAgendaIa,
  type ParteDelPerfilAgendaIa,
  type RespuestaApartarAgendaIa,
  type MotivoCitaNoGestionableAgendaIa,
  type MotivoNoCambiadaAgendaIa,
  type PeticionPromocionNoAplica,
  type PeticionPromocionesPersona,
  type PeticionValidarCodigoPromocion,
  type RedSocial,
} from '../comun/contratos';
import { mensajeFijo, textosDelAgente } from '../nucleo/textos-agente';
import { leerPromocionNoAplica, leerValidarCodigoPromocion, type MaterialCatalogo } from './contrato-catalogo';
import { descripcionComoDato } from './hechos';
import type { Herramienta } from '../llm/cliente';
import type { DatosAgendaExtraidos, TipoDocumento } from '../llm/extractor-agenda';
import { documentoEscrito, edadEscrita, fechaDeNacimientoEscrita, nombreEscrito } from './anclaje';
import { claveApartar, cupoApartado, FLAG_LIBERADA_POR_ELLA, FLAG_LIBERADA_TRAS_ENTREGA, FLAG_SIN_HORARIO_PROFESIONALES, franjasDe, mismoInstante, MOTIVO_CUPO_LIBERADO, MOTIVO_SIN_HORARIO_PROFESIONALES, notaSinHorarioProfesionales, TEXTO_MOTIVO_AGENDA_IA, tresOpciones } from '../motor/agenda-ia';
import { contraerDeEl, deInstante, diaHumano, enZonaNegocio, fueraDelHorarioPublicado } from '../motor/agenda-tiempo';
import { diceQueYaPagoSinComprobante, MOTIVO_PROMOCION_NO_APLICA, MOTIVO_AGENDA_COMPLETA, MOTIVO_AGENDA_IA_CONFIRMADA, MOTIVO_AGENDA_MENOS_2H, MOTIVO_AGENDA_OTRA_PERSONA, MOTIVO_GESTION_CITA, MOTIVO_PAGO } from '../motor/reglas';
import { normalizar } from '../motor/salida';
import { pidePersona } from '../motor/senales';
import { hablaDeUnPagoHecho, loDejaParaDespues, lunesDeLaOtraSemana, pideLaOtraSemana, pideVerHorariosOtraVez, preguntaMediosDePago, localizarLineas } from '../motor/senales-calidad';
import { datosParaLeer, fusionarDatosAgenda, validarDatosAgenda, type DatosValidados } from '../motor/validar-datos';
import { fechaDeNacimientoIso, valorDelMarcador } from './seudonimiza';
import { ErrorDependencia } from '../nucleo/errores';
import { describirPedido, encajaConElPedido } from './eleccion';
import type { PuertoConocimiento } from './catalogo';
import { medirEtapa } from '../nucleo/tiempos';
import {
  esAsesoriaSola,
  explicarFaltantes,
  faltanConElCrm,
  faltanDatosParaAgendar,
  mismoServicio,
  notaEligeElla,
  NOTA_SERVICIO_DEL_CATALOGO,
  servicioElegido,
  servicioVerificado,
  traspasoSinDatosPermitido,
  type FaltanteDato,
  type FaltanteDelCrm,
} from './politica-datos';
import { camposDeLaFicha, idDeBeneficiario, leerFicha, relacionParaElCrm, type FichaLeida, type FuenteFichaCrm, type PersonaDeFicha, type PersonaFicha } from './ficha';
import { llevaPalabraDeServicio } from './captura-ficha';
import { clavePregunta, PARECE_DATO_PERSONAL } from './servicios';
import { esTipoSolicitud, leerRespuestaSolicitud, ServiciosConRespaldo, type FuenteServiciosCrm } from './servicios';
import { cuandoHumano, diaSinAtencion, estadoDeLosDatos, faltanParaTraspaso, firmaDatos, partesQueFaltan, type EstadoCerebro, type MensajeAnterior, type OfrecidaCerebro } from './estado';
import { HORARIO_ATENCION, horarioAtencion } from '../motor/negocio';
import { FLAG_IA_DETENIDA, PREFIJO_ETIQUETA } from '../turnos/decidir';
import { descripcionPasarAAsesora, TEXTOS_NEGOCIO_POR_DEFECTO, type TextosNegocio } from './textos-negocio';

/** Días hacia adelante que mira ver_horarios sin un día pedido (como DIAS_AGENDA_IA de casos-turno.ts). */
export const DIAS_HORARIOS = 14;

/** Lo que el cerebro necesita del CRM para la agenda (las funciones de `CrmInterno` de siempre). */
export interface CrmAgendaCerebro {
  agendaIaFranjas?: NonNullable<import('../turnos/puertos').PuertoCrm['agendaIaFranjas']>;
  agendaIaApartar?: NonNullable<import('../turnos/puertos').PuertoCrm['agendaIaApartar']>;
  agendaIaLiberar?: NonNullable<import('../turnos/puertos').PuertoCrm['agendaIaLiberar']>;
  agendaIaConfirmar?: NonNullable<import('../turnos/puertos').PuertoCrm['agendaIaConfirmar']>;
  // ver, cancelar y mover una cita confirmada.
  agendaIaCitas?: NonNullable<import('../turnos/puertos').PuertoCrm['agendaIaCitas']>;
  agendaIaCancelar?: NonNullable<import('../turnos/puertos').PuertoCrm['agendaIaCancelar']>;
  agendaIaReagendar?: NonNullable<import('../turnos/puertos').PuertoCrm['agendaIaReagendar']>;
  /** (B): la lista de espera de cupos (encendida en el CRM; apagada por defecto). */
  listaEsperaActiva?: NonNullable<import('../turnos/puertos').PuertoCrm['listaEsperaActiva']>;
  listaEsperaAnotar?: NonNullable<import('../turnos/puertos').PuertoCrm['listaEsperaAnotar']>;
  /** validar el código de una promoción que escribió ella (el CRM cuenta los intentos). */
  agentePromocionValidarCodigo?(peticion: PeticionValidarCodigoPromocion): Promise<unknown>;
  /** Para la nota del equipo: cuál promoción nombró y por qué no le aplica. */
  agentePromocionNoAplica?(peticion: PeticionPromocionNoAplica): Promise<unknown>;
}

/** Lo que pasó en este turno por las herramientas (sin valores personales). */
export interface Efectos {
  /**
   * (producción, conversación de prueba 3373: «Servicio», «Día» y «Hora» salían «Falta» en «Qué hizo el agente» con
   * el cupo apartado): los campos que el agente escribió en la ficha de quien escribe en este turno (además de los de
   * registrar_datos), p. ej. el servicio, el día y la hora al apartar. Van a la traza.
   */
  fichaEscritos?: string[];
  /**
   * El turno pasa a una persona (pasar_a_asesora, o confirmar_cita cuando una asesora confirma o la confirmación falla). El
   * mensaje lo escribe el modelo; `flags`, las marcas de la agenda para el resto del agente.
   */
  traspaso: { motivo: string; nota: string | null; flags?: string[] } | null;
  ofrecidasEsteTurno: string[];
  apartadaEsteTurno: string | null;
  confirmadaEsteTurno: string | null;
  liberadas: string[];
  /** Cada llamada a registrar_datos: qué quedó aceptado, rechazado (motivo) y qué falta. Para el revisor. */
  registros: { aceptados: string[]; rechazados: { campo: string; motivo: string }[]; faltan: string[] }[];
  /** Cada herramienta llamada, con lo que devolvió (los argumentos de registrar_datos, tapados). Para el revisor y la traza. */
  llamadas: { nombre: string; argumentos: string; resultado: string; ms?: number; simulado?: boolean }[];
  fuentes: string[];
  /** Flags que dejan las guardas de las herramientas (otra persona). */
  marcas: string[];
  /** S3d: los textos `precioDecible` que devolvió el catálogo del CRM en este turno (lo único que la verificación deja decir). */
  preciosDecibles: string[];
  /** las notas para el equipo de este turno (anotar_para_equipo), sin pasar la conversación. Sin valores personales. */
  notas: { tipo: string; motivo: string; resumen: string; etiqueta?: string | null; urgente?: boolean; responsable?: string | null }[];
  /**
   * R7 (H-R7-11, conversación C02: «el martes en la tarde», lleno, recibió otros días sin decirle que el martes no hay): lo
   * que pidió y no tiene espacios («el martes 17 de noviembre en la tarde»), para que la respuesta lo diga. `null`: nada.
   */
  sinEspacioPedido: string | null;
  /** (transparencia): la clave del servicio del agente (skill) que aplicó el modelo en este turno, o ausente. */
  servicioAplicado?: string | null;
  /** el material que enviar_material dejó para mandar detrás de la respuesta (lo manda el código). */
  material?: MaterialCatalogo[];
}

export function efectosVacios(): Efectos {
  return { traspaso: null, ofrecidasEsteTurno: [], apartadaEsteTurno: null, confirmadaEsteTurno: null, liberadas: [], registros: [], llamadas: [], fuentes: [], marcas: [], preciosDecibles: [], notas: [], sinEspacioPedido: null };
}

export interface ContextoHerramientas {
  conversacionId: string;
  contexto: ContextoAgente;
  crm: CrmAgendaCerebro;
  conocimiento: PuertoConocimiento;
  /** Se modifican aquí: el cerebro los guarda al final del turno. */
  estado: EstadoCerebro;
  datos: DatosValidados | null;
  /** Los mensajes del cliente de ESTE turno, en claro (el anclaje de los datos). Nunca salen de aquí. */
  mensajesEnClaro: readonly string[];
  /**
   * R6 (H3): los de turnos anteriores, en claro (Redis volátil, `PuertoMensajesCerebro`), cada uno con lo que el agente le
   * había pedido. Un dato que no se registró en su turno se puede anclar aquí. Nunca salen de aquí.
   */
  mensajesAnteriores?: readonly MensajeAnterior[];
  /**
   * R6 (H4): los horarios que ella YA VIO (los ofrecidos en un turno anterior). apartar_horario solo elige entre estos: lo
   * que ver_horarios ofrece en este mismo turno todavía no se le ha mostrado.
   */
  ofrecidasVistas?: readonly OfrecidaCerebro[];
  /**
   * R6 (H8, `AGENTE_CEREBRO_SEUDONIMIZA=encendido`): los marcadores con los que el modelo vio sus identificadores
   * (`[DOC_1]`…) y su valor real. registrar_datos pone el valor antes de anclarlo. Solo en memoria del turno.
   */
  marcadoresEnClaro?: Record<string, string>;
  /** Lo que el agente le preguntó en su último mensaje (para anclar «30» a «¿qué edad tienes?»). */
  preguntaPendiente: string | null;
  ahora: Date;
  /** `AGENTE_AGENDA_IA_CONFIRMA`: la IA confirma (true) o aparta y una asesora confirma (false). */
  iaConfirma: boolean;
  efectos: Efectos;
  /** (modo prueba del CRM): las herramientas con efecto se simulan y la traza lo dice (`simulado: true`). */
  simulado?: boolean;
  /** (Datos para agendar): exigir los datos obligatorios antes de apartar y de pasar a una persona (por defecto, sí). */
  exigirDatos?: boolean;
  /** los servicios del agente (del CRM o los de por defecto). Sin ellos, los de por defecto. */
  servicios?: ServiciosConRespaldo;
  /** lo que el CRM ofrece para las solicitudes de datos y el consentimiento. */
  crmIa?: FuenteServiciosCrm;
  /** el id de Chatwoot del mensaje del turno (idempotencia de la solicitud de datos). */
  mensajeId?: string | null;
  /**
   * los datos de quien escribe que el código ya registró en ESTE turno desde lo que ella escribió (antes del modelo).
   * Si el modelo los vuelve a registrar con el mismo valor, registrar_datos los cuenta como aceptados (sin escribirlos otra vez).
   */
  capturados?: readonly string[];
  /** la ficha del cliente en el CRM (leer y actualizar), la persona y lo que el CRM dice que falta. */
  fichaCrm?: FuenteFichaCrm;
  personaFicha?: PersonaFicha | null;
  fichaFaltan?: FichaLeida['faltan'];
  /**
   * Formulario de Meta: los campos que su ficha del CRM ya tiene (valor y quién lo puso), para que registrar_datos
   * no pise el correo, la ciudad o la dirección que ya están (los de una persona del equipo, nunca). Se actualiza al escribir.
   */
  fichaCampos?: FichaLeida['campos'];
  /** (prefijo corto): las guías del negocio que se consultan con consultar_guia (del CRM o por defecto). */
  guias?: Readonly<Record<string, { titulo: string; origen: string; texto: string }>>;
  /** la red del motor marcó un síntoma suyo en este turno (solo escala): no se aparta una asesoría. */
  sintoma?: boolean;
  /**
   * Sandbox (caso 07): ¿hay una crisis o una urgencia en curso? (la sesión lo sabe por el estado y las redes
   * de seguridad). Mientras siga, no se ofrecen, apartan ni confirman cupos.
   */
  urgenciaEnCurso?: () => boolean;
  /** los datos del beneficiario (de su ficha) y lo que el CRM dice que le falta a ella. */
  datosBeneficiario?: DatosValidados | null;
  /**
   * el archivo que trae ESTE turno, según la lectura de la visión: `comprobante` (un comprobante de
   * pago leído), `otro` (una imagen o un PDF leído que no lo es), `ilegible` (no se pudo abrir: se le pide reenviarlo),
   * `sin_leer` (no se leyó: la visión apagada o sin respuesta) o `null` (no trae archivo). Ausente: quien llama no lo sabe
   * (el «Probar» del panel), y nada cambia.
   */
  archivoDelTurno?: ArchivoDelTurno | null;
  /**
   * los medios de pago están en los HECHOS del turno (el tema `hecho-h-010` publicado en el CRM). Lo pone la
   * sesión tras cargar los hechos; ausente o falso, pasar_a_asesora no cambia.
   */
  mediosDePagoPublicados?: boolean;
  fichaFaltanBeneficiario?: FichaLeida['faltan'];
  /** R18: los textos del negocio de este turno (del CRM; sin ellos, los de por defecto): qué le dice al pasarla. */
  textos?: TextosNegocio;
  /**
   * R18 (batería 24 y 36: una nota al equipo por cada mensaje de la queja): la conversación ya pasó al equipo en un turno
   * anterior y ninguna asesora la tomó (lo comprueba casos-turno), con su motivo.
   */
  trasTraspaso?: { motivo: string | null } | null;
  /** las ventanas del horario publicado en el CRM (`horarioDelEquipo`); sin ellas, las de `motor/negocio.ts`. */
  ventanas?: typeof HORARIO_ATENCION;
  /** las promociones vigentes de este turno que piden código (su hecho y su id en el CRM). Sin ellas, no se valida. */
  promocionesConCodigo?: readonly { id: string; ref: string | null }[];
  /** el material encendido en el CRM que aún no se le mandó en esta conversación. Sin él, enviar_material no manda nada. */
  material?: readonly MaterialCatalogo[];
  /** (B): lo que dijo el CRM al empezar el turno sobre la lista de espera (una sola lectura). Sin él, se le pregunta. */
  listaEsperaActiva?: boolean;
  /** quién escribe, para que el CRM valide el código solo contra las promociones que le aplican a ella. */
  personaPromociones?: { tipo: 'cliente' | 'lead'; id: string } | null;
  /** Quién escribe, para saber por qué no le aplica una promoción (la nota del equipo). */
  quienPidePromocion?: PeticionPromocionesPersona | null;
  /**
   * la conversación es un mensaje directo de Instagram o de Facebook; `sinCelular`: el CRM no tiene
   * el celular de la persona. Mientras no lo dé, no se aparta ni se confirma una cita (`faltaCelularRed`). En WhatsApp no
   * está y nada cambia.
   */
  canalRed?: { red: RedSocial; sinCelular: boolean } | null;
}

/** lo que responden apartar_horario y confirmar_cita mientras falta el celular (para el modelo). */
export const MOTIVO_FALTA_CELULAR_RED =
  'falta el celular de la persona: pídeselo (su número de WhatsApp) antes de apartar la cita, en el mismo mensaje en que pides los otros datos que falten';

/**
 * ¿falta el celular para apartar o confirmar? Solo por Instagram o Facebook, cuando el CRM no lo tiene y ella no
 * escribió un celular en los mensajes de este turno ni en los anteriores que se conservan. Pura.
 */
export function faltaCelularRed(c: Pick<ContextoHerramientas, 'canalRed' | 'mensajesEnClaro' | 'mensajesAnteriores'>): boolean {
  if (c.canalRed?.sinCelular !== true) return false;
  const textos = [...c.mensajesEnClaro, ...(c.mensajesAnteriores ?? []).map((m) => m.texto)];
  return !textos.some((t) => celularEnTexto(t) !== null);
}

/** R18: qué le dice al pasarla o al dejar su caso al equipo (CRM, «Qué le dice al pasarla»). Pura. */
function alPasar(c: Pick<ContextoHerramientas, 'textos'>): string {
  return (c.textos ?? TEXTOS_NEGOCIO_POR_DEFECTO).alPasarAPersona;
}

/*
 * ─── Los esquemas (lo que ve el modelo) ───────────────────────────────────────────────────────────────────────────
 */
// (petición corta): `required` solo cuando hay campos obligatorios (vacío no dice nada y ocupa en cada llamada).
const funcion = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []): Herramienta => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false } },
});

/**
 * Evidencia v2 (caso 3: «algo para mejorar mis ventas» → «Plan premium (tercio superior)» sin que ella lo
 * eligiera): el modelo declara si ELLA eligió o confirmó el servicio; el código solo registra el que ella escogió.
 */
const ELIGIO_ELLA = { type: 'boolean', description: 'true solo si ELLA eligió o confirmó ese servicio.' };

export const HERRAMIENTAS_CEREBRO: readonly Herramienta[] = [
  // R18 (batería 06): la búsqueda trae los más parecidos; si ninguno es lo que pidió, no está en el catálogo (se le dice).
  funcion('buscar_servicio', 'Busca un servicio o una necesidad en el catálogo; trae lo publicable y, si se permite, precioDecible. Si ninguno es lo que pidió, no está en el catálogo.', {
    consulta: { type: 'string', description: 'Lo que busca, con sus palabras.' },
  }, ['consulta']),
  funcion('datos_negocio', 'Busca en el conocimiento del negocio (pagos, sedes, políticas, cuidados generales, preguntas frecuentes…) con tus palabras.', {
    tema: { type: 'string' },
  }, ['tema']),
  // los profesionales y qué hacen.
  funcion('consultar_profesionales', 'Los profesionales del negocio y qué servicios hacen (sin prometer con quién será la asesoría).', {
    servicio: { type: 'string', description: 'El servicio, si lo sabes.' },
  }),
  // (prefijo corto): las guías de comportamiento del negocio (publicadas en el CRM), solo cuando hacen falta.
  funcion('consultar_guia', 'El texto completo de una guía del negocio (las claves, en el ÍNDICE).', {
    clave: { type: 'string' },
  }, ['clave']),
  funcion('consultar_reglas', 'Cómo tratar un tema según las reglas del negocio.', {
    tema: { type: 'string' },
  }, ['tema']),
  // (petición corta): «llámala antes de hablar de cupos» lo dice «Cupos» en las instrucciones.
  funcion('ver_horarios', 'Horarios reales para la asesoría (hasta 3); sin día, los próximos. Pásale lo que ella pidió.', {
    dia: { type: 'string', description: 'AAAA-MM-DD, si pidió un día (calcúlalo con la fecha de hoy del ESTADO).' },
    franja: { type: 'string', enum: ['manana', 'tarde', 'cualquiera'] },
    dias: { type: 'string', enum: ['entre_semana', 'sabado', 'cualquiera'], description: 'Si pidió entre semana o el sábado.' },
    desde: { type: 'string', description: 'AAAA-MM-DD desde la que puede («vuelvo el 20»): nada antes.' },
    servicio: { type: 'string', description: 'Para qué es la asesoría, si lo sabes (también si cambió).' },
  }),
  funcion('apartar_horario', 'Separa el horario que ELLA eligió entre los que ya vio (número de la opción); si tenía otro, lo cambia (también una cita confirmada). Exige el servicio.', {
    opcion: { type: 'integer', minimum: 1, maximum: 6 },
    servicio: { type: 'string', description: 'El de interés, deducido de toda la conversación: nombre EXACTO del catálogo (de H-CATALOGO sin buscarlo, o de buscar_servicio).' },
    eligioElla: ELIGIO_ELLA,
    virtual: { type: 'boolean' },
  }, ['opcion']),
  // U1 (Fase U): el modelo extrae y estructura; el código solo comprueba que cada valor esté en sus mensajes (`anclaje.ts`).
  funcion(
    'registrar_datos',
    'Registra los datos que ella escribió (en cualquier mensaje de la conversación, también un formulario) que el ESTADO no tiene, o los que corrige; dice qué falta. Si además eligió un horario, apartar_horario en la misma respuesta.',
    {
      nombres: { type: 'string' },
      apellidos: { type: 'string' },
      tipoDocumento: { type: 'string', enum: ['CC', 'CE', 'PA', 'PPT', 'TI', 'RC'] },
      numeroDocumento: { type: 'string' },
      edad: { type: 'integer' },
      fechaNacimiento: { type: 'string' },
      // Formulario de Meta: lo demás de su ficha (solo de quien escribe).
      correo: { type: 'string' },
      ciudad: { type: 'string' },
      direccion: { type: 'string' },
      paraQuien: { type: 'string', enum: ['ella', 'otra_persona'], description: 'ella: de quien escribe; otra_persona: de para quien es la cita.' },
      relacion: { type: 'string', description: 'Con otra_persona: su relación con quien escribe («mamá», «hija», «amiga»), sin nombres.' },
      corrige: { type: 'boolean' },
    },
  ),
  // (simulador: «quedó cancelado» sin herramienta): liberar el cupo apartado cuando ella lo pide.
  // también cancela la cita ya confirmada; si no se puede por aquí, lo dice.
  funcion('liberar_horario', 'Libera (cancela) su cupo apartado o su cita confirmada, cuando lo pide.', {}),
  //: «¿cuándo es mi cita?», «quiero cambiar mi cita»: sus citas vigentes del CRM.
  funcion('ver_mi_cita', 'Las citas que ya tiene y si se pueden cambiar o cancelar por aquí.', {}),
  funcion('confirmar_cita', 'Cierra la cita con el horario apartado, sus datos completos y su acuerdo.', {}),
  // (petición corta): la regla de «Pasar a una persona» de las instrucciones vive solo aquí.
  // R17: las situaciones («pide una persona») son del negocio («Cuándo pasa a una persona», CRM); `herramientasCerebro`
  // pone las publicadas. La urgencia de salud y lo demás de la descripción son del código.
  funcion('pasar_a_asesora', descripcionPasarAAsesora(TEXTOS_NEGOCIO_POR_DEFECTO), {
    // R18 (batería: la cita del sábado que quería mover, el saldo del plan trimestral): los motivos
    // que no son una cita nueva no exigen el servicio. Cuándo va cada
    // uno lo dicen las situaciones del negocio (descripción), la de apartar_horario.
    // (batería sobre f58a7706, 34 R5 y 38 R4: la nota decía «pidió hablar con una persona» y era la tercera insistencia
    // en el precio): `insiste` es su propio motivo.
    // `promocion`, una campaña o promoción que no conoce: traspaso interno sin pedirle datos (H-REGLA-PROMOCIONES).
    motivo: { type: 'string', enum: ['sensible', 'pide_persona', 'insiste', 'agenda', 'otra_persona', 'duda_sin_respuesta', 'promocion', 'queja', 'cambio_cita', 'pagos', 'otro'] },
    resumen: { type: 'string', description: 'Para el equipo, en una o dos frases, lo que necesita, sin datos personales.' },
    servicio: { type: 'string', description: 'Con motivo agenda u otra_persona: el de interés, nombre EXACTO del catálogo.' },
    eligioElla: ELIGIO_ELLA,
  }, ['motivo', 'resumen']),
  // los servicios del agente (skills) del módulo IA del CRM: el modelo los consulta y los aplica; el código ejecuta
  // su efecto (nota y etiqueta para la persona responsable).
  funcion('consultar_servicio', 'Qué hacer en un caso especial del negocio (las claves, en el ÍNDICE; sin clave, la lista).', {
    clave: { type: 'string' },
  }),
  funcion('aplicar_servicio', 'Aplica un servicio del negocio (lee antes qué hacer): deja su nota y su etiqueta para la persona responsable.', {
    clave: { type: 'string' },
    resumen: { type: 'string', description: 'Para el equipo, en una frase, sin datos personales.' },
  }, ['clave', 'resumen']),
  // (sandbox): la pregunta que no tiene respuesta en el catálogo ni en el conocimiento queda para el negocio.
  funcion('registrar_pregunta_sin_respuesta', 'Registra para el negocio una pregunta sin respuesta en el catálogo ni en el conocimiento (después de buscarla).', {
    clave: { type: 'string', description: '2 a 6 palabras con lo esencial, iguales para la misma pregunta dicha de otra forma (p. ej. «plan premium sudor axilas»).' },
    tema: { type: 'string', description: 'De qué trata, en pocas palabras (p. ej. «Plan premium»).' },
    pregunta: { type: 'string', description: 'La pregunta resumida, sin nombres, documentos, teléfonos ni correos.' },
  }, ['clave', 'tema', 'pregunta']),
  // (protección de datos): la solicitud sobre sus datos la entiende el modelo; el código la registra en el CRM. Que se lo confirme
  // antes lo dice la salvaguarda del prefijo (rama no-repetir-verde: aquí no se repite).
  funcion('registrar_solicitud_datos', 'Registra lo que pide sobre sus datos personales (protección de datos), con su tipo.', {
    tipo: { type: 'string', enum: ['revocar_autorizacion', 'no_publicidad', 'no_contacto', 'suprimir_datos', 'otra'] },
    resumen: { type: 'string', description: 'Lo que pide, en una frase, sin datos personales.' },
  }, ['tipo', 'resumen']),
  // la queja, la petición, la pregunta sin dato o la duda especializada quedan para el equipo SIN pasar la conversación.
  funcion('anotar_para_equipo', 'Nota al equipo sin pasar la conversación (queja, petición, pregunta sin dato, duda especializada para el equipo especializado).', {
    tipo: { type: 'string', enum: ['queja', 'peticion', 'pregunta', 'negocio'] },
    resumen: { type: 'string', description: 'Una frase, sin datos personales.' },
  }, ['tipo', 'resumen']),
];

/**
 * validar el código de una promoción que ella escribió. Solo va a las herramientas del turno cuando hay
 * alguna promoción vigente con código (así el prompt de siempre no crece).
 */
export const HERRAMIENTA_VALIDAR_CODIGO_PROMOCION: Herramienta = funcion(
  'validar_codigo_promocion',
  'Valida el código de promoción que ELLA escribió en su mensaje, tal como lo escribió. Solo si devuelve valido, esa promoción aplica.',
  { codigo: { type: 'string' } },
  ['codigo'],
);

/**
 * (fase 2): mandar el material del negocio que las asesoras mandaban (el PDF de términos de la asesoría, la
 * política de compra, fichas). Solo va en las herramientas del turno cuando hay material encendido en el CRM.
 */
export const HERRAMIENTA_ENVIAR_MATERIAL: Herramienta = funcion(
  'enviar_material',
  'Manda al cliente una pieza del MATERIAL del negocio (clave del hecho H-MATERIAL) cuando la conversación lo pide, como hacen las asesoras. El sistema la manda detrás de tu mensaje, con su texto: tú no escribas el enlace ni el nombre del archivo; si devuelve ok, basta una frase («Te comparto…»). Una vez por conversación cada una, como mucho dos por mensaje.',
  { clave: { type: 'string' } },
  ['clave'],
);
export const MAX_MATERIAL_POR_TURNO = 2;

/**
 * (B): sin cupo en lo que pide, anotarla en la lista de espera (solo si ella lo acepta y el negocio la encendió). Como
 * validar_codigo_promocion y enviar_material, solo va en las herramientas del turno cuando el CRM dice que la lista está
 * encendida: apagada por defecto, el prompt de siempre no crece (~700 caracteres por llamada; lo midieron los topes de
 * cerebro-herramientas y notas-equipo al unir `previsibles-turno`).
 */
export const HERRAMIENTA_LISTA_ESPERA: Herramienta = funcion(
  'anotar_lista_espera',
  'La anota en la lista de espera de cupos cuando no hubo cupo en lo que pidió Y ELLA aceptó que la anotes. Si la lista no está disponible, la herramienta lo dice.',
  {
    aceptaElla: { type: 'boolean', description: 'true solo si ella dijo que sí a que la anotes.' },
    servicio: { type: 'string', description: 'Para qué servicio, nombre del catálogo, si lo sabes.' },
    profesional: { type: 'string', description: 'Con qué profesional, solo si ella lo pidió.' },
    dia: { type: 'string', description: 'AAAA-MM-DD, si pidió un día.' },
    franja: { type: 'string', enum: ['manana', 'tarde', 'cualquiera'] },
  },
  ['aceptaElla'],
);

/**
 * R17: las herramientas de este turno: las de siempre, con la descripción de pasar_a_asesora armada con las situaciones de
 * el negocio publicadas en el CRM («Cuándo pasa a una persona»). Con las de por defecto, `HERRAMIENTAS_CEREBRO` tal cual. Pura.
 */
export function herramientasCerebro(textos: Pick<TextosNegocio, 'motivosTraspaso'>): readonly Herramienta[] {
  const descripcion = descripcionPasarAAsesora(textos);
  return HERRAMIENTAS_CEREBRO.map((h) => (h.function.name === 'pasar_a_asesora' && h.function.description !== descripcion ? { ...h, function: { ...h.function, description: descripcion } } : h));
}

/*
 * ─── La ejecución ─────────────────────────────────────────────────────────────────────────────────────────────────
 */

const json = (x: unknown) => JSON.stringify(x);

/**
 * valida con el CRM el código de promoción que ELLA escribió. Lo que comprueba el código antes de llamar al CRM:
 *  · hay alguna promoción vigente con código en este turno;
 *  · parece un código (3 a 32 letras o números, sin contar espacios ni guiones);
 *  · está ESCRITO en sus mensajes de este turno («ab1234», «AB-1234», «mi código es AB 1234»): «el que me diste», «la
 *    campaña lo decía» o un código que el modelo dedujo de otro sitio no se validan (ni cuentan como intento);
 *  · la conversación no está bloqueada hoy.
 * El CRM cuenta los fallidos (5 por conversación y día) y responde válido, inválido o bloqueado. Válido: la promoción queda
 * validada en el estado de la conversación (su `ref`, nunca el código). Bloqueado: pasa a una persona. Lo que vuelve al
 * modelo nunca lleva el código, y en la traza sus argumentos van tapados (`ejecutarSinRegistro`).
 */
/**
 * ¿ese código (normalizado) está escrito en sus mensajes? Se busca como 1 a 6 palabras seguidas («AB1234»,
 * «AB-1234», «AB 1234», «A B 1 2 3 4»). Sin un número, solo cuenta escrito como UNA palabra: «el que me diste» junta letras
 * pero es una frase (`'frase'`), no un código. Pura.
 */
export function codigoEscrito(codigo: string, mensajes: readonly string[]): boolean | 'frase' {
  let frase = false;
  for (const m of mensajes) {
    const palabras = [...m.matchAll(/[\p{L}\p{N}]+/gu)].map((x) => normalizarCodigoPromocion(x[0]));
    for (let i = 0; i < palabras.length; i += 1) {
      let junto = '';
      for (let j = i; j < Math.min(palabras.length, i + 6) && junto.length < codigo.length; j += 1) {
        junto += palabras[j];
        if (junto !== codigo) continue;
        if (j === i || /\d/.test(codigo)) return true;
        frase = true;
      }
    }
  }
  return frase ? 'frase' : false;
}

async function validarCodigoPromocion(a: Record<string, unknown>, c: ContextoHerramientas): Promise<string> {
  const conCodigo = c.promocionesConCodigo ?? [];
  if (!conCodigo.length) return json({ valido: false, nota: 'Hoy no hay ninguna promoción con código: no confirmes ninguna.' });
  const crudo = valorDelMarcador(typeof a['codigo'] === 'string' ? a['codigo'].slice(0, 80) : '', c.marcadoresEnClaro);
  const codigo = normalizarCodigoPromocion(typeof crudo === 'string' ? crudo : '');
  if (!esCodigoPromocion(codigo)) {
    return json({ valido: false, nota: 'Eso no es un código (de 3 a 32 letras o números). No confirmes la promoción ni le pidas un código concreto.' });
  }
  const escrito = codigoEscrito(codigo, c.mensajesEnClaro);
  if (escrito === 'frase') {
    return json({ valido: false, nota: 'Eso es una frase, no un código: no hay nada que validar. No confirmes la promoción ni le pidas un código concreto.' });
  }
  if (!escrito) {
    c.efectos.marcas.push('promocion:codigo_no_escrito');
    return json({
      valido: false,
      nota: 'Ella no escribió ese código en su mensaje: no lo deduzcas ni lo tomes de un mensaje anterior, de una campaña o de lo que diga que le dijeron. No confirmes la promoción ni le pidas un código concreto.',
    });
  }
  const hoy = enZonaNegocio(c.ahora).fecha;
  const bloqueada = () => {
    c.estado.codigoPromocionBloqueado = hoy;
    c.efectos.marcas.push('promocion:codigo_bloqueado');
    if (!c.efectos.traspaso) {
      c.estado.traspasadaEnTurno = c.estado.turnos;
      c.efectos.traspaso = { motivo: 'incierto', nota: 'Escribió varios códigos de promoción que no coinciden: por hoy ya no se validan por aquí. Revisa con ella si tiene un código válido.', flags: ['promocion:codigo_bloqueado'] };
    }
    return json({ valido: false, bloqueado: true, nota: `Ya no se pueden validar más códigos hoy en esta conversación: no confirmes la promoción ni des pistas del código. Dile que una persona del equipo lo revisa con ella. ${alPasar(c)}` });
  };
  if (c.estado.codigoPromocionBloqueado === hoy) return bloqueada();
  const validar = c.crm.agentePromocionValidarCodigo;
  const sinValidar = () => json({ valido: false, sinValidar: true, nota: 'Ahora no se pudo validar el código: no confirmes la promoción. Dile que una persona del equipo lo revisa y ofrécele seguir con la asesoría.' });
  if (!validar) return sinValidar();
  let r: ReturnType<typeof leerValidarCodigoPromocion>;
  try {
    r = leerValidarCodigoPromocion(await validar.call(c.crm, { conversacion: c.conversacionId, codigo, servicio: c.estado.servicio ?? null, ...(c.personaPromociones ? { persona: c.personaPromociones } : {}) }));
  } catch {
    r = null;
  }
  if (!r) {
    c.efectos.marcas.push('promocion:codigo_sin_validar');
    return sinValidar();
  }
  if (r.resultado === 'bloqueado') return bloqueada();
  if (r.resultado === 'invalido') {
    c.efectos.marcas.push('promocion:codigo_invalido');
    return json({
      valido: false,
      intentosRestantes: r.intentosRestantes,
      nota: 'No coincide con ninguna promoción vigente. Díselo con amabilidad, sin pistas de cómo es el código correcto y sin confirmar la promoción; puede revisarlo y escribirlo de nuevo.',
    });
  }
  const ref = r.promocion.ref ?? null;
  const hecho = conCodigo.find((p) => p.ref && p.ref === ref);
  if (ref) c.estado.promocionesValidadas = [...new Set([...(c.estado.promocionesValidadas ?? []), ref])].slice(-8);
  c.efectos.marcas.push('promocion:codigo_valido');
  const p = r.promocion;
  return json({
    valido: true,
    promocion: hecho?.id ?? null,
    texto: `${p.servicio}: «${descripcionComoDato(p.descripcion)}»`,
    nota: 'Válido: esa promoción aplica para ella en esta conversación. Confírmasela tal como está, sin escribir el código, y sigue hacia la asesoría.',
  });
}

/** el archivo del turno (ver `ContextoHerramientas.archivoDelTurno`). */
export type ArchivoDelTurno = 'comprobante' | 'otro' | 'ilegible' | 'sin_leer';
/** la clave del protocolo inicial «Comprobante de pago» (SERVICIOS_INICIALES_IA del contrato). */
export const CLAVE_PROTOCOLO_COMPROBANTE = 'comprobante-pago';
/**
 * «decir "ya pagué" no basta». La salvaguarda del código detrás del texto
 * del protocolo (el CRM, migración 098, dice cuándo aplica): el protocolo del comprobante solo pasa la conversación a una
 * persona si en este turno llegó un comprobante (o un archivo que la visión no pudo mirar). Sin archivo, con una imagen
 * que no es un comprobante o con uno que no se pudo abrir, no se aplica y se le dice al modelo qué pedirle. `null`: se
 * aplica. Pura.
 */
export function comprobanteQueFalta(archivo: ArchivoDelTurno | null | undefined): string | null {
  if (archivo === undefined || archivo === 'comprobante' || archivo === 'sin_leer') return null;
  if (archivo === 'ilegible') {
    return 'No se aplicó: el archivo que envió no se pudo abrir. Pídele con amabilidad que lo reenvíe como foto o captura de pantalla; no pases la conversación por esto.';
  }
  if (archivo === 'otro') {
    return 'No se aplicó: lo que envió no es un comprobante de pago (la lectura dice otra cosa), así que no lo trates como un pago. Si dice que ya pagó, pídele con amabilidad la foto, la captura o el PDF del comprobante; no pases la conversación por esto.';
  }
  return 'No se aplicó: en sus mensajes no llegó ningún comprobante, y decir que ya pagó no basta. Pídele con amabilidad que envíe por aquí la foto, la captura o el PDF del comprobante; no pases la conversación por esto.';
}
/** qué hacer cuando un dato no está publicado (nunca inventarlo). */
// (sandbox: «Ese dato no lo tengo confirmado en la información del negocio…»): sin decir «no lo tengo» ni «no está en
// la información»; lo evalúa el profesional en la asesoría, se sigue hacia agendar y la pregunta queda para el negocio.
const SIN_DATO = 'No lo inventes ni lo supongas, y no le digas que no lo tienes o que no está en la información: dile que eso lo evalúa el profesional en la asesoría y sigue hacia agendarla; registra la pregunta con registrar_pregunta_sin_respuesta (tema y pregunta resumida, sin datos personales), sin prometer que alguien la contactará.';

/**
 * lo que responde una herramienta de conocimiento sin el CRM y sin una respuesta anterior guardada. El
 * agente no afirma datos del negocio (nunca de los JSON locales): ofrece la asesoría. Deja la marca para la traza.
 */
export const NOTA_SIN_CRM =
  'Ahora no se pudo consultar el conocimiento del negocio (CRM sin respuesta) y no hay una copia anterior. No afirmes ni niegues servicios, servicios, precios ni políticas del negocio: dile que una asesora se lo confirma y ofrécele la asesoría con el profesional.';
function sinCrm(c: ContextoHerramientas, que: 'catalogo' | 'negocio' | 'reglas'): Record<string, unknown> {
  c.efectos.marcas.push('conocimiento:sin_crm');
  return { sinDatos: true, motivo: `sin_crm:${que}`, nota: NOTA_SIN_CRM };
}

/** los tipos de nota para el equipo (anotar_para_equipo) y el motivo de la marca que dejan (etiqueta de siempre). */
export const TIPOS_NOTA_EQUIPO = ['queja', 'peticion', 'pregunta', 'negocio'] as const;
const MOTIVO_DE_LA_NOTA: Readonly<Record<(typeof TIPOS_NOTA_EQUIPO)[number], string>> = { queja: 'queja', peticion: 'otro', pregunta: 'duda_sin_respuesta', negocio: 'nota_negocio' };

/**
 * una nota para el equipo SIN pasar la conversación (una queja, una petición, una pregunta sin dato publicado o una
 * duda especializada sin síntoma para el equipo especializado: «soy diabética, ¿me lo puedo hacer?»). El turno queda marcado (etiqueta y
 * nota) y el agente sigue conversando. El resumen no puede llevar valores personales (se tapa al cerrar, como toda nota).
 * Pura sobre el contexto.
 */
function anotarParaEquipo(tipo: string, resumen: string, c: ContextoHerramientas): string {
  const t = (TIPOS_NOTA_EQUIPO as readonly string[]).includes(tipo) ? (tipo as (typeof TIPOS_NOTA_EQUIPO)[number]) : 'peticion';
  if (!resumen) return json({ ok: false, motivo: 'falta el resumen para el equipo (una frase, sin datos personales)' });
  if (c.efectos.notas.length >= 2) return json({ ok: true, nota: 'Ya quedó anotado para el equipo en este turno.' });
  c.efectos.notas.push({ tipo: t, motivo: MOTIVO_DE_LA_NOTA[t], resumen: resumen.slice(0, 300) });
  return json({
    ok: true,
    nota:
      t === 'queja'
        ? `Quedó anotada para el equipo (la conversación sigue contigo). Reconoce lo que pasó y discúlpate sin culpar a nadie. Al decirle qué sigue: ${alPasar(c)} Si ella pide una persona o que alguien se haga cargo, pasar_a_asesora con motivo queja.`
        : t === 'negocio'
          ? 'Quedó anotado para el equipo especializado (la conversación sigue contigo). Sin indicaciones profesionales: eso lo revisa el profesional en la asesoría. Sigue con lo que ella necesita.'
          : `Quedó anotado para el equipo (la conversación sigue contigo). Al decirle qué sigue: ${alPasar(c)}`,
  });
}
const MOTIVOS_ASESORA: Readonly<Record<string, string>> = {
  // S3b: el motivo de salud del camino actual, para la nota y las etiquetas de siempre.
  sensible: 'especializado',
  pide_persona: 'pide_humano',
  insiste: 'precio',
  agenda: MOTIVO_AGENDA_COMPLETA,
  otra_persona: MOTIVO_AGENDA_OTRA_PERSONA,
  duda_sin_respuesta: 'duda_sin_respuesta',
  // la campaña que no conoce es una duda sin respuesta para el equipo (misma etiqueta y equipo), sin datos.
  promocion: 'duda_sin_respuesta',
  queja: 'queja',
  // R18: gestionar una cita que ya tiene, un pago: los motivos de siempre del agente (etiqueta y equipo).
  cambio_cita: MOTIVO_GESTION_CITA,
  pagos: MOTIVO_PAGO,
  otro: 'incierto',
};
/** Rev.: marca del turno en que se frenó un «insiste» que no lo era. */
const MARCA_NO_INSISTE = 'traspaso:no_insiste';
/** Rev.: ¿su mensaje insiste en el precio, acepta la oferta de una persona o la pide? Sobre lo normalizado. Pura. */
export function insisteDeVerdad(t: string): boolean {
  return /\b(?:precio|precios|cuesta|cuestan|cuanto|vale|valen|valor|caro|cara|costo|costos|costosa|pagar|pago|plata|presupuesto|aproximado|rango|mil|asesora|asesor|persona|alguien|humano)\b|\$/.test(t) || /^\W*(?:si|dale|ok|okay|listo|claro|por favor|porfa|bueno si|si por favor|si porfa|de una)\b/.test(t.trim()) || pidePersona(t);
}
/** Rev.: ¿el traspaso es para dejarle una cita (el único que exige sus datos)? */
function esParaCita(motivo: string): boolean {
  return motivo === MOTIVO_AGENDA_COMPLETA || motivo === MOTIVO_AGENDA_OTRA_PERSONA;
}
/**
 * Rev.: ¿este traspaso exige sus datos? Para dejarle una cita, o si un protocolo del negocio lo pide explícitamente
 * (`pideDatos` del servicio del agente,: p. ej. el del comprobante de pago). Lo demás pasa sin pedírselos.
 */
function pideDatosParaPasar(motivo: string, opciones: { conDatos?: boolean }): boolean {
  return esParaCita(motivo) || opciones.conDatos === true;
}
/** R18: los motivos de pasar_a_asesora que no son una cita nueva: no exigen el servicio de interés. */
const MOTIVOS_SIN_CITA: ReadonlySet<string> = new Set(['queja', MOTIVO_GESTION_CITA, MOTIVO_PAGO, 'precio']);

/**
 * R6 (H6) (verificación en vivo: «asesoría para plan premium» → «en nuestro negocio no realizamos Plan premium
 * botulínica (tercio superior)», porque la ficha dice en sus cuidados «Ese día no se hace otro servicio»): solo una
 * negación EXPLÍCITA de que el negocio ofrece el servicio («No se hace en el negocio», «no lo realizamos»), y solo en
 * la descripción de la ficha (antes de sus campos «Recuperación y cuidados:», «Sesiones:»…), nunca en cuidados ni en
 * restricciones del día. Lee el texto del CATÁLOGO (un hecho del negocio), no lo que escribió el cliente. Lo preferente
 * es el campo estructurado (`noSeHace` del CRM); esto es el respaldo para una ficha suelta.
 */
const NO_SE_HACE_EN_LA_NEGOCIO = /\bno se (?:hace|realiza|ofrece)n? en (?:la|esta|nuestra) negocio\b|^(?:el negocio |en el negocio |aqui )?no (?:lo |la |los |las )?(?:hacemos|realizamos|ofrecemos)\b/;
/** Dónde empiezan los campos de una ficha (`resumenAgente` del CRM): lo de antes es la descripción. */
const CAMPO_DE_FICHA = /\b(?:para quien|sesiones|tiempo del servicio|recuperacion y cuidados|recuperacion|cuidados|resultados|cuanto dura el efecto|duracion|ademas|contraindicaciones|no se agenda si)\s*:/;
/** ¿La descripción de la ficha dice que el negocio NO lo hace? (su primera frase, antes de los campos). Pura. */
export function fichaDiceQueNoSeHace(resumen: string): boolean {
  const n = normalizar(resumen).trim();
  const corte = n.search(CAMPO_DE_FICHA);
  const descripcion = corte >= 0 ? n.slice(0, corte) : n;
  return descripcion
    .split(/(?<=[.!?])\s+/)
    .slice(0, 2)
    .some((f) => NO_SE_HACE_EN_LA_NEGOCIO.test(f.trim()));
}

/** R18 (batería 06): lo que se le dice al modelo cuando lo que pidió no está en el catálogo del CRM. Estructura de la herramienta. */
// (batería sobre f58a7706, 06 R1: «no está en nuestro catálogo y el negocio aún no confirma si lo realiza» dejaba la duda y
// la reserva acabó con otro servicio): que no lo ofrece es un hecho del catálogo y se dice de entrada; lo que está «por
// confirmar» es interno del negocio y no se le dice.
export const NO_ESTA_POR_CONFIRMAR =
  'No está entre los servicios que ofrece el negocio: díselo desde ya, con claridad («eso no lo ofrecemos»), sin decir que está por confirmar ni que lo evalúa el profesional en la asesoría, y no lo agendes ni apartes otro servicio en su lugar; si quiere, preséntale los del catálogo que sirvan para lo que quiere lograr y que elija ella (solo con uno que ella elija se aparta). Registra la pregunta con registrar_pregunta_sin_respuesta, sin prometer contacto.';
export const NO_ESTA_EN_EL_CATALOGO =
  'Si lo que pidió es un servicio que no está en el catálogo (tampoco en H-CATALOGO ni buscándolo con otras palabras): díselo con claridad, que no está entre los servicios del negocio, sin mandarlo a la asesoría como si se hiciera; no lo agendes ni apartes otro servicio en su lugar, y si quiere, preséntale los del catálogo que sirvan para lo que quiere lograr y que elija ella.';

/** R18: ¿el nombre del catálogo contiene lo que se buscó, o al revés (sin tildes ni mayúsculas)? Pura. */
function nombraLaConsulta(nombre: string, consulta: string): boolean {
  const n = normalizar(nombre).trim();
  const q = normalizar(consulta).trim();
  return Boolean(q) && (n.includes(q) || q.includes(n));
}

/** ¿El nombre del catálogo y lo que buscó el modelo se nombran entre sí («plan premium» y «Plan premium (plan premium)»)? Pura. */
function coincideConLaConsulta(nombre: string, consulta: string): boolean {
  const n = normalizar(nombre);
  const q = normalizar(consulta).trim();
  if (!q) return false;
  if (n.includes(q) || q.includes(n)) return true;
  const palabras = (t: string) => t.split(/[^a-z0-9ñ]+/).filter((w) => w.length >= 4);
  const deLaConsulta = new Set(palabras(q));
  return palabras(n).some((w) => deLaConsulta.has(w));
}

/**
 * R6 (H1): el servicio de la cita tras buscar_servicio. Un resultado: su nombre (salvo una lista o las opciones
 * generales). Varios: el que nombra lo que buscó; si ninguno, lo que buscó con sus palabras (corto y sin cifras), si aún
 * no había uno. Sin resultados, el que ya había. Pura.
 */
export function servicioDeLaBusqueda(consulta: string, resultados: readonly { nombre: string }[], actual: string | null): string | null {
  const util = resultados.filter((p) => !/,/.test(p.nombre) && p.nombre !== 'Opciones del negocio');
  if (resultados.length === 1) return util[0]?.nombre ?? actual;
  if (!resultados.length) return actual;
  const coincide = util.filter((p) => coincideConLaConsulta(p.nombre, consulta));
  if (coincide.length === 1) return coincide[0]!.nombre;
  const propia = consulta.trim();
  return actual ?? (propia.length >= 3 && propia.length <= 60 && !/\d/.test(propia) ? propia : null);
}

function leerArgs(crudo: string): Record<string, unknown> {
  try {
    const v = JSON.parse(crudo || '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * (latencia): las herramientas que solo LEEN (catálogo, datos, reglas, horarios). Cuando el modelo pide varias en la
 * misma respuesta, estas corren a la vez; las que cambian algo (apartar, registrar, confirmar, pasar, anotar) siguen en
 * orden, porque una puede depender de la anterior (registrar_datos antes de confirmar_cita).
 */
/**
 * (simulador: el revisor veía los resultados cortados y daba por inventada la ficha de un servicio o los cupos de
 * ver_horarios): lo que se guarda de cada resultado para el revisor y la traza. Una ficha del catálogo cabe entera.
 */
export const LARGO_RESULTADO_REGISTRO = 4_000;
export const HERRAMIENTAS_DE_LECTURA: ReadonlySet<string> = new Set(['buscar_servicio', 'datos_negocio', 'consultar_reglas', 'ver_horarios', 'consultar_guia', 'consultar_servicio', 'consultar_profesionales', 'ver_mi_cita']);

/** Lo que queda de una llamada para el revisor y la traza (los argumentos con datos personales, tapados). */
export type LlamadaRegistrada = Efectos['llamadas'][number];

/** Ejecuta una herramienta sin anotarla en `efectos.llamadas` (quien llama la anota en orden). Nunca lanza. */
export async function ejecutarSinRegistro(nombre: string, argumentosCrudos: string, c: ContextoHerramientas): Promise<{ resultado: string; registro: LlamadaRegistrada }> {
  const args = leerArgs(argumentosCrudos);
  const desde = Date.now();
  let resultado: string;
  try {
    resultado = await medirEtapa(`herramienta:${nombre.slice(0, 40)}`, () => ejecutar(nombre, args, c));
  } catch {
    resultado = json({ error: 'no disponible en este momento' });
  }
  // Para el revisor: los argumentos de registrar_datos llevan valores personales y no se guardan.
  // el resumen de anotar_para_equipo tampoco (lo escribe el modelo y podría llevar un dato de ella); basta el tipo.
  // el código de una promoción tampoco (ni en la traza ni para el revisor).
  const argumentos = nombre === 'registrar_datos' ? '[datos tapados]' : nombre === 'validar_codigo_promocion' ? '[código tapado]' : nombre === 'anotar_para_equipo' ? json({ tipo: args['tipo'] ?? null, resumen: '[tapado]' }) : argumentosCrudos.slice(0, 300);
  return { resultado, registro: { nombre, argumentos, resultado: resultado.slice(0, LARGO_RESULTADO_REGISTRO), ms: Date.now() - desde, ...(c.simulado && !HERRAMIENTAS_DE_LECTURA.has(nombre) ? { simulado: true } : {}) } };
}

/** Ejecuta una herramienta. Nunca lanza: un fallo vuelve como `{"error": …}`. Devuelve el texto para el modelo. */
export async function ejecutarHerramienta(nombre: string, argumentosCrudos: string, c: ContextoHerramientas): Promise<string> {
  const { resultado, registro } = await ejecutarSinRegistro(nombre, argumentosCrudos, c);
  c.efectos.llamadas.push(registro);
  return resultado;
}

/**
 * (latencia): las llamadas de UNA respuesta del modelo. Las de lectura seguidas corren a la vez; las demás, en orden.
 * Devuelve los resultados en el orden de las llamadas y las anota en `efectos.llamadas` en ese mismo orden. `permitida(i)`
 * dice si la i-ésima cabe en el tope del turno (si no, su resultado es `tope`).
 */
export async function ejecutarLlamadas(
  llamadas: readonly { nombre: string; argumentos: string }[],
  c: ContextoHerramientas,
  permitida: (indice: number) => boolean,
  tope: string,
): Promise<string[]> {
  const resultados: string[] = new Array<string>(llamadas.length).fill(tope);
  const registros: (LlamadaRegistrada | null)[] = new Array<LlamadaRegistrada | null>(llamadas.length).fill(null);
  let i = 0;
  while (i < llamadas.length) {
    if (!permitida(i)) {
      i += 1;
      continue;
    }
    if (!HERRAMIENTAS_DE_LECTURA.has(llamadas[i]!.nombre)) {
      const r = await ejecutarSinRegistro(llamadas[i]!.nombre, llamadas[i]!.argumentos, c);
      resultados[i] = r.resultado;
      registros[i] = r.registro;
      i += 1;
      continue;
    }
    // Un grupo de lecturas seguidas (todas dentro del tope): a la vez.
    const grupo: number[] = [];
    while (i < llamadas.length && HERRAMIENTAS_DE_LECTURA.has(llamadas[i]!.nombre) && permitida(i)) grupo.push(i++);
    const hechos = await Promise.all(grupo.map((j) => ejecutarSinRegistro(llamadas[j]!.nombre, llamadas[j]!.argumentos, c)));
    grupo.forEach((j, k) => {
      resultados[j] = hechos[k]!.resultado;
      registros[j] = hechos[k]!.registro;
    });
  }
  for (const r of registros) if (r) c.efectos.llamadas.push(r);
  return resultados;
}

async function ejecutar(nombre: string, a: Record<string, unknown>, c: ContextoHerramientas): Promise<string> {
  const texto = (k: string) => (typeof a[k] === 'string' ? (a[k] as string).trim() : '');
  switch (nombre) {
    case 'buscar_servicio': {
      const consulta = texto('consulta');
      if (!consulta) return json({ error: 'falta la consulta' });
      const r = await c.conocimiento.buscarServicio(consulta);
      c.efectos.fuentes.push(`catalogo:${r.fuente}`);
      // sin el CRM ni una respuesta anterior guardada, no hay catálogo: no se afirma nada del negocio.
      if (r.fuente === 'sin_crm') return json(sinCrm(c, 'catalogo'));
      if (r.fuente === 'cache') c.efectos.marcas.push('conocimiento:cache');
      // S3d: `precioDecible` solo lo trae el catálogo del CRM (el negocio lo enciende en el panel; también su última respuesta).
      for (const p of r.valor) if (p.precioDecible) c.efectos.preciosDecibles.push(p.precioDecible);
      // R6 (H6): lo que el negocio NO hace, por un campo ESTRUCTURADO del CRM: las entradas `no_se_hace` (confirmadas;
      // el CRM ya las filtra por lo que buscó, con sus sinónimos); como respaldo, una ficha cuya DESCRIPCIÓN lo niega
      // explícitamente. Se le dice, no se agenda para eso y nunca es el servicio. (ya no la lista local.)
      const delCrm = (r.noSeHace ?? []).find((x) => !x.porConfirmar);
      const fichaNoSeHace = r.valor.find((p) => fichaDiceQueNoSeHace(p.resumen) && (r.valor.length === 1 || coincideConLaConsulta(p.nombre, consulta)));
      if (delCrm || fichaNoSeHace) {
        const nombre = delCrm?.pregunta ?? fichaNoSeHace!.nombre;
        const alternativa = delCrm?.alternativa ?? null;
        c.estado.noSeRealiza = nombre;
        if (c.estado.servicio && (normalizar(c.estado.servicio) === normalizar(nombre) || coincideConLaConsulta(nombre, c.estado.servicio))) c.estado.servicio = null;
        c.efectos.marcas.push(`no_se_realiza:${delCrm ? 'crm' : 'catalogo'}`);
        return json({
          noSeHace: true,
          servicio: nombre,
          ...(alternativa ? { alternativa } : {}),
          ...(delCrm ? { indicacionDelNegocio: delCrm.respuesta } : {}),
          resultados: r.valor,
          nota: 'El negocio NO hace esto: díselo con claridad, no ofrezcas agendarlo ni lo uses como el servicio de la cita, y ofrece la alternativa o una asesoría general.',
        });
      }
      // R6 (H1): el servicio de la cita: el único resultado; entre varios, el que nombra lo que buscó; si ninguno, lo
      // que buscó con sus palabras.
      const antesProc = c.estado.servicio;
      c.estado.servicio = servicioDeLaBusqueda(consulta, r.valor, c.estado.servicio);
      // R18 (batería 06: «microblading» → la búsqueda trajo «Diseño de sonrisa» y la reserva quedó con él): un nombre del
      // catálogo que no nombra lo que se buscó es una inferencia del código, no lo que ella pidió. Para apartar o pasarla con
      // él, el modelo tiene que nombrarlo (`eleccionDeElla`).
      if (c.estado.servicio && c.estado.servicio !== antesProc) {
        const nuevo = c.estado.servicio;
        c.estado.servicioInferido = r.valor.some((p) => p.nombre === nuevo) && !nombraLaConsulta(nuevo, consulta) ? nuevo : null;
      }
      // si el servicio es el nombre de un resultado del catálogo (uno solo, no una
      // lista ni las opciones generales, ni «Asesoría» sola), queda verificado. Lo que ella dijo con sus palabras, no.
      const delCatalogo = r.valor.find((p) => !/,/.test(p.nombre) && p.nombre !== 'Opciones del negocio' && mismoServicio(p.nombre, c.estado.servicio));
      if (delCatalogo && !esAsesoriaSola(delCatalogo.nombre)) c.estado.servicioCatalogo = delCatalogo.nombre;
      // Evidencia v2 (caso 3): buscar no es elegir: a la ficha solo va el servicio que ella eligió o confirmó.
      if (c.estado.servicio && c.estado.servicio !== antesProc && servicioElegido(c.estado)) await escribirEnLaFicha(c, [{ campo: 'servicioInteres', valor: c.estado.servicio }], paraLaBeneficiario(c));
      if (!r.valor.length) {
        // lo que no está no se inventa ni se niega: se dice y se ofrece lo que sí hay o que una asesora lo confirme.
        const indice = await c.conocimiento.indice();
        // R18 (batería 06: «el microblading lo evalúa el profesional en la asesoría»): lo que no está en el catálogo del
        // CRM se dice con claridad; no se manda a la asesoría como si se hiciera.
        // R18 (batería 06): el CRM tiene «microblading» como «no está en el catálogo», por confirmar. Que no está en el
        // catálogo es un hecho y se dice; que el negocio nunca lo hace, no (lo por confirmar no se afirma).
        const porConfirmar = (r.noSeHace ?? []).some((x) => x.porConfirmar);
        return json({ resultados: [], nota: porConfirmar ? NO_ESTA_POR_CONFIRMAR : `${NO_ESTA_EN_EL_CATALOGO} Si es una duda sobre uno que sí está: ${SIN_DATO}`, serviciosDelNegocio: indice.valor.slice(0, 40) });
      }
      // R18 (batería 06): lo que pidió está en el CRM como «no está en el catálogo», por confirmar, aunque la búsqueda traiga
      // otros servicios parecidos: se le dice, sin afirmar que nunca se hace.
      const noEsta = (r.noSeHace ?? []).find((x) => x.porConfirmar);
      return json(noEsta ? { resultados: r.valor, noEstaEnElCatalogo: noEsta.pregunta, nota: NO_ESTA_POR_CONFIRMAR } : { resultados: r.valor });
    }
    case 'datos_negocio': {
      const r = await c.conocimiento.datosNegocio(texto('tema') || 'negocio');
      c.efectos.fuentes.push(`negocio:${r.fuente}`);
      if (r.fuente === 'sin_crm') return json(sinCrm(c, 'negocio'));
      if (r.fuente === 'cache') c.efectos.marcas.push('conocimiento:cache');
      return json(r.valor.length ? { datos: r.valor } : { datos: [], nota: `No hay un dato publicado sobre ese tema. ${SIN_DATO}` });
    }
    case 'consultar_servicio':
      return consultarServicio(texto('clave'), c);
    case 'aplicar_servicio':
      return aplicarServicio(texto('clave'), texto('resumen'), c);
    case 'registrar_pregunta_sin_respuesta':
      return registrarPreguntaSinRespuesta(texto('clave'), texto('tema'), texto('pregunta'), c);
    case 'registrar_solicitud_datos':
      return registrarSolicitudDatos(texto('tipo'), texto('resumen'), c);
    case 'anotar_para_equipo':
      return anotarParaEquipo(texto('tipo'), texto('resumen'), c);
    case 'consultar_guia': {
      const clave = texto('clave').trim().toLowerCase();
      const g = c.guias?.[clave];
      // «asesorar» y «agendar» ya no son guías: van en el prefijo (CÓMO ASESORAR, CÓMO LLEVAR A AGENDAR).
      if (!g && (clave === 'asesorar' || clave === 'agendar')) return json({ ok: false, motivo: `«${clave}» ya está en tus instrucciones (${clave === 'asesorar' ? 'CÓMO ASESORAR' : 'CÓMO LLEVAR A AGENDAR'}): aplícala desde ahí, sin consultarla.`, claves: Object.keys(c.guias ?? {}) });
      if (!g) return json({ ok: false, motivo: 'no hay una guía con esa clave', claves: Object.keys(c.guias ?? {}) });
      c.efectos.fuentes.push(`guia:${g.origen}`);
      return json({ clave, titulo: g.titulo, texto: g.texto });
    }
    case 'consultar_profesionales': {
      const crm = c.crm as CrmAgendaCerebro & { iaProfesionales?(p: string | null): Promise<unknown> };
      if (!crm.iaProfesionales) return json({ profesionales: [], nota: 'No hay datos de los profesionales por aquí: el profesional de la asesoría lo asigna el negocio.' });
      try {
        const r = (await crm.iaProfesionales(texto('servicio') || null)) as { profesionales?: unknown };
        const lista = Array.isArray(r?.profesionales) ? r.profesionales.slice(0, 10) : [];
        c.efectos.fuentes.push('profesionales:crm');
        return json({ profesionales: lista, nota: 'No prometas con quién será la asesoría: lo asigna el negocio.' });
      } catch {
        return json({ profesionales: [], nota: 'Ahora no se pudo consultar: el profesional de la asesoría lo asigna el negocio.' });
      }
    }
    case 'consultar_reglas': {
      const r = await c.conocimiento.reglas(texto('tema') || 'temas');
      c.efectos.fuentes.push(`reglas:${r.fuente}`);
      if (r.fuente === 'sin_crm') return json(sinCrm(c, 'reglas'));
      if (r.fuente === 'cache') c.efectos.marcas.push('conocimiento:cache');
      return json({ reglas: r.valor });
    }
    // Sandbox (caso 07: «¿y si me hago otro relleno con ustedes?» con el labio morado → «claro que sí»): con una
    // crisis o una urgencia en curso, la agenda no se toca. Es un hecho del estado, no de lo que ella escribió.
    case 'ver_horarios':
    case 'apartar_horario':
    case 'confirmar_cita': {
      // Con un síntoma suyo, apartar_horario ya responde con su motivo propio (es del área especializada: , simulador).
      const sintomaSuyo = nombre === 'apartar_horario' && (c.sintoma || (c.estado.sintomaEnTurno !== null && c.estado.sintomaEnTurno !== undefined));
      if (!sintomaSuyo && c.urgenciaEnCurso?.()) return json({ ok: false, disponible: false, motivo: URGENCIA_SIN_AGENDA });
      return herramientaDeAgenda(nombre, a, texto, c);
    }
    case 'anotar_lista_espera':
      return anotarListaEspera(a, texto, c);
    case 'liberar_horario':
      return liberarHorario(c);
    case 'ver_mi_cita':
      return verMiCita(c);
    case 'registrar_datos': {
      // (latencia): la misma llamada con los mismos datos en el mismo turno no se repite (ni la escritura en el CRM): se
      // devuelve lo de antes y que no la vuelva a pedir.
      const clave = `${c.mensajesEnClaro.length}|${JSON.stringify(a)}`;
      const hechas = registrosDelTurno.get(c.efectos) ?? new Map<string, string>();
      registrosDelTurno.set(c.efectos, hechas);
      const previo = hechas.get(clave);
      if (previo !== undefined) return json({ ...(JSON.parse(previo) as Record<string, unknown>), repetida: true, nota: 'Ya registraste estos mismos datos en este turno: no la vuelvas a llamar con ellos; sigue con lo que falta o responde.' });
      const r = await registrarDatos(a, c);
      hechas.set(clave, r);
      return r;
    }
    case 'validar_codigo_promocion':
      return validarCodigoPromocion(a, c);
    case 'enviar_material':
      return enviarMaterial(texto('clave'), c);
    case 'pasar_a_asesora':
      // (15 de 15 «revisor_no_paso» del 22 y eran una campaña que no conocía: le pedía los datos «para
      // pasarla» y lo repetía): con motivo promocion, el traspaso interno no exige los datos para agendar.
      // Con motivo promocion, si el CRM encuentra en Promociones la que pidió y no le aplica, el traspaso lleva su propio
      // motivo y la nota dice cuál y por qué (la plantilla es del negocio).
      if (texto('motivo') === 'promocion') {
        const resumen = texto('resumen').slice(0, 300);
        const nota = await notaPromocionNoAplica(resumen, c);
        return pasarAAsesora(nota ? MOTIVO_PROMOCION_NO_APLICA : MOTIVOS_ASESORA['promocion']!, [nota, resumen].filter(Boolean).join(' ') || null, c, texto('servicio').slice(0, 120) || null, a['eligioElla'] === true, { conDatos: false });
      }
      return pasarAAsesora(MOTIVOS_ASESORA[texto('motivo')] ?? 'incierto', texto('resumen').slice(0, 300) || null, c, texto('servicio').slice(0, 120) || null, a['eligioElla'] === true);
    default:
      return json({ error: `no existe la herramienta ${nombre.slice(0, 40)}` });
  }
}

/** Lo que se le manda al CRM de lo que pidió, sin correos ni números largos (celular, documento). Pura. */
export function pedidaSinDatos(t: string): string {
  return t
    .replace(/\S+@\S+/g, ' ')
    .replace(/\d[\d\s.-]{5,}\d/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * La nota de una promoción que pidió y no le aplica: el CRM busca en Promociones cuál nombró (en su mensaje de este turno y
 * en el resumen de la IA) y dice por qué; el texto es la plantilla del negocio («Nota si pide una promoción que no le
 * aplica»). `null` si el CRM no la encuentra, le aplica, no responde o no tiene la ruta: el traspaso sigue como siempre.
 */
export async function notaPromocionNoAplica(resumen: string, c: ContextoHerramientas): Promise<string | null> {
  const crm = c.crm as CrmAgendaCerebro;
  if (!crm.agentePromocionNoAplica) return null;
  const pedida = pedidaSinDatos([resumen, ...c.mensajesEnClaro].join(' ')).slice(0, PEDIDA_PROMOCION_MAX);
  if (!pedida) return null;
  try {
    const quien = c.quienPidePromocion ?? null;
    const r = leerPromocionNoAplica(await crm.agentePromocionNoAplica.call(crm, { pedida, ...(quien ? { persona: quien.persona } : {}) }));
    if (r?.resultado !== 'no_aplica') return null;
    c.efectos.marcas.push(`promocion:no_aplica:${r.motivo}`);
    return rellenarPlantillaIa(textosDelAgente().notaPromocionNoAplica, { promocion: r.promocion, porque: r.porque });
  } catch {
    return null;
  }
}

/**
 * deja una pieza del material para mandar detrás de la respuesta. Solo lo encendido en el CRM, una vez por
 * conversación, como mucho dos por mensaje, y nunca con una crisis o una urgencia en curso.
 */
function enviarMaterial(clave: string, c: ContextoHerramientas): string {
  const m = (c.material ?? []).find((x) => x.clave === clave.trim());
  if (!m) return json({ ok: false, motivo: 'esa clave no está en el material de este turno (H-MATERIAL) o ya se lo mandaste en esta conversación' });
  if (c.urgenciaEnCurso?.()) return json({ ok: false, motivo: 'hay una crisis o una urgencia en curso: no se manda material' });
  const ya = c.efectos.material ?? [];
  if (ya.some((x) => x.clave === m.clave)) return json({ ok: true, repetida: true, nota: 'Ya quedó para mandar en este mensaje.' });
  if (ya.length >= MAX_MATERIAL_POR_TURNO) return json({ ok: false, motivo: `como mucho ${MAX_MATERIAL_POR_TURNO} piezas por mensaje` });
  c.efectos.material = [...ya, m];
  c.estado.materialEnviado = [...new Set([...(c.estado.materialEnviado ?? []), m.clave])];
  return json({ ok: true, titulo: m.titulo, nota: 'Lo manda el sistema detrás de tu mensaje, con su texto. No escribas el enlace ni el nombre del archivo.' });
}

/** (latencia): lo que devolvió registrar_datos en este turno, por sus argumentos (la clave es el `Efectos` del turno). */
const registrosDelTurno = new WeakMap<Efectos, Map<string, string>>();

/** Lo que responde una herramienta de la agenda con una urgencia en curso (para el modelo). */
export const URGENCIA_SIN_AGENDA = localizarLineas(
  'hay una crisis o una urgencia en curso: mientras siga, no se ofrecen, apartan ni confirman cupos ni servicios. Vuelve a urgencias o al 123 (en una crisis, también la Línea 106) y acompáñala.');

/** ver_horarios, apartar_horario y confirmar_cita (sin una urgencia en curso). */
async function herramientaDeAgenda(nombre: string, a: Record<string, unknown>, texto: (k: string) => string, c: ContextoHerramientas): Promise<string> {
  switch (nombre) {
    case 'ver_horarios': {
      // El servicio lo dice el modelo (como ella lo dijo; si cambió, el nuevo); nunca uno que el negocio no hace (H6:
      // la lista «no se realiza» es un hecho del catálogo, buscado con lo que pasó el modelo).
      const servicio = texto('servicio').slice(0, 80);
      // Regla: «Asesoría» sola no es el servicio (los horarios son para la asesoría): no borra el que
      // ya hay. El mismo del catálogo, con su nombre del catálogo.
      if (servicio && !esAsesoriaSola(servicio) && !(c.estado.noSeRealiza && coincideConLaConsulta(c.estado.noSeRealiza, servicio))) {
        c.estado.servicio = mismoServicio(servicio, c.estado.servicioCatalogo) ? c.estado.servicioCatalogo! : servicio;
      }
      return verHorarios(texto('dia'), texto('franja'), texto('dias'), c, texto('desde'));
    }
    case 'apartar_horario':
      // por Instagram o Facebook, sin su celular no se aparta (se le pide primero).
      if (faltaCelularRed(c)) return json({ ok: false, motivo: MOTIVO_FALTA_CELULAR_RED });
      // la modalidad la dice el modelo (ella pidió la asesoría virtual); va a la nota del equipo.
      if (a['virtual'] === true) c.estado.asesoriaVirtual = true;
      else if (a['virtual'] === false) c.estado.asesoriaVirtual = false;
      return apartarHorario(Number(a['opcion']), c, texto('servicio').slice(0, 120) || null, a['eligioElla'] === true);
    default:
      // tampoco se confirma sin su celular.
      if (faltaCelularRed(c)) return json({ ok: false, motivo: MOTIVO_FALTA_CELULAR_RED });
      return confirmarCita(c);
  }
}

/**
 * escribe campos en la ficha del CRM (`PATCH ficha`, fuente «cliente», con la conversación y el mensaje del turno) y
 * guarda lo que el CRM dice que falta. Sin CRM, en una prueba, o para otra persona: nada. Nunca lanza.
 */
async function escribirEnLaFicha(c: ContextoHerramientas, campos: readonly { campo: string; valor: string }[], deLaBeneficiario = false): Promise<FichaLeida | null> {
  // Sin la ficha del beneficiario (CRM sin la ruta), con la cita para otra persona no se escribe nada (como antes).
  if (!deLaBeneficiario && c.estado.paraOtraPersona && !c.estado.beneficiario) return null;
  const persona: PersonaDeFicha | null = deLaBeneficiario ? (c.estado.beneficiario ? { tipo: 'beneficiario', id: c.estado.beneficiario.id } : null) : (c.personaFicha ?? null);
  if (!campos.length || c.simulado || !c.fichaCrm?.actualizarFichaIa || !persona ) return null;
  try {
    const r = leerFicha(
      await c.fichaCrm.actualizarFichaIa({
        persona,
        campos: campos.map((x) => ({ ...x, fuente: 'cliente', chatwootConversacionId: c.conversacionId, chatwootMensajeId: c.mensajeId ?? null, turnoId: null })),
      }),
    );
    if (r?.faltan) {
      if (deLaBeneficiario) c.fichaFaltanBeneficiario = r.faltan;
      else c.fichaFaltan = r.faltan;
    }
    if (r) c.efectos.marcas.push(deLaBeneficiario ? 'ficha:beneficiario' : 'ficha:actualizada');
    // lo que quedó escrito en la ficha de quien escribe (lo que el CRM no rechazó), para la traza del turno.
    if (r && !deLaBeneficiario) c.efectos.fichaEscritos = [...new Set([...(c.efectos.fichaEscritos ?? []), ...campos.map((x) => x.campo).filter((k) => !r.rechazados.some((y) => y.campo === k))])];
    return r;
  } catch {
    c.efectos.marcas.push('ficha:sin_crm');
    return null;
  }
}

/**
 * el beneficiario de esta conversación (`POST beneficiarios`, con quien escribe y su relación): la
 * que ya hay o una nueva. En «Probar», una simulada. Sin la ruta o sin quien escribe en el CRM: `null` (como antes: sus
 * datos no se guardan). Nunca lanza.
 */
async function asegurarBeneficiario(c: ContextoHerramientas, relacion: string | null): Promise<{ id: string; relacion: string } | null> {
  if (c.estado.beneficiario) return c.estado.beneficiario;
  const rel = relacionParaElCrm(relacion ?? c.estado.citaPara);
  if (c.simulado) return (c.estado.beneficiario = { id: 'simulada', relacion: rel });
  if (!c.fichaCrm?.crearBeneficiario || !c.personaFicha) return null;
  try {
    const id = idDeBeneficiario(await c.fichaCrm.crearBeneficiario({ solicitante: c.personaFicha, relacion: rel, chatwootConversacionId: c.conversacionId }));
    if (!id) return null;
    c.efectos.marcas.push('ficha:beneficiario_creada');
    return (c.estado.beneficiario = { id, relacion: rel });
  } catch {
    return null;
  }
}

/** El primer detalle de un 422 del CRM (`CuerpoError`: `detalles[0]`), o `null`. Pura. */
function detalleDel422(error: unknown): { campo: string; mensaje: string } | null {
  if (!(error instanceof ErrorDependencia) || error.estado !== 422) return null;
  const d = (error.cuerpo as { detalles?: { campo?: unknown; mensaje?: unknown }[]; mensaje?: unknown } | null)?.detalles?.[0];
  const mensaje = typeof d?.mensaje === 'string' ? d.mensaje : typeof (error.cuerpo as { mensaje?: unknown } | null)?.mensaje === 'string' ? String((error.cuerpo as { mensaje: string }).mensaje) : null;
  return mensaje ? { campo: typeof d?.campo === 'string' ? d.campo : '', mensaje: mensaje.slice(0, 300) } : null;
}

/** ¿Es un marcador de la seudonimización ([NOMBRE], [DOC_1]…) en vez del dato? Un hecho de la forma del valor. */
const esMarcador = (v: string): boolean => /\[[A-Z]+(?:_\d+)?\]/.test(v);
/** El mismo valor, sin tildes, mayúsculas ni espacios de más (y el documento, solo sus cifras y letras). */
const mismoValor = (campo: string, a: string, b: string): boolean =>
  campo === 'numeroDocumento' ? a.replace(/[^A-Za-z0-9]/g, '').toUpperCase() === b.replace(/[^A-Za-z0-9]/g, '').toUpperCase() : normalizar(a).replace(/\s+/g, ' ').trim() === normalizar(b).replace(/\s+/g, ' ').trim();

/** La cita es para el beneficiario (con su ficha en el CRM): los datos para agendar y la reserva son de ella. */
function paraLaBeneficiario(c: ContextoHerramientas): boolean {
  return c.estado.paraOtraPersona && Boolean(c.estado.beneficiario);
}
/** Los datos de la persona que se atiende: el beneficiario, o quien escribe. */
function datosDeLaAtendida(c: ContextoHerramientas): DatosValidados | null {
  return paraLaBeneficiario(c) ? (c.datosBeneficiario ?? null) : c.datos;
}

/** la lista de servicios o uno con lo que hay que hacer. */
async function consultarServicio(clave: string, c: ContextoHerramientas): Promise<string> {
  const fuente = c.servicios ?? new ServiciosConRespaldo(c.crmIa ?? null);
  if (!clave) {
    const i = await fuente.indice();
    c.efectos.fuentes.push(`servicios:${i.fuente}`);
    return json({ servicios: i.servicios });
  }
  const r = await fuente.leer(clave);
  if (!r) return json({ error: 'no existe ese servicio: pide la lista (sin clave)' });
  c.efectos.fuentes.push(`servicios:${r.fuente}`);
  const p = r.servicio;
  return json({ clave: p.clave, nombre: p.nombre, cuandoAplica: p.cuandoAplica, queHace: p.queHace, mensajeCliente: p.mensajeCliente, sigueAtendiendo: p.sigueAtendiendo, pasaAPersona: p.pasaAPersona, registra: p.registra, pideDatos: p.pideDatos });
}

/** el motivo del traspaso que pide un protocolo del agente (`servicio:comprobante-pago`); la nota lo hace legible. */
export const PREFIJO_MOTIVO_PROTOCOLO = 'servicio:';
/** el nombre del protocolo aplicado, en los flags del turno (para el «Por qué» de la nota; no es un dato personal). */
export const PREFIJO_FLAG_PROTOCOLO = 'cerebro:protocolo=';

/**
 * aplica un servicio: la nota y la etiqueta para la persona responsable y la guía de lo que se le dice a la
 * cliente. El resumen no puede llevar datos personales (se tapa al cerrar, como toda nota). Lo que pidel servicio lo
 * decidió el modelo; el código solo ejecuta.
 *
 * (conversación 3464: el comprobante quedó en una nota y la conversación siguió con la IA): si el
 * protocolo dice `pasaAPersona` (lo edita el negocio en «Protocolos del agente»; por defecto, el comprobante de pago), la
 * conversación además pasa a una persona por el camino de siempre (`pasarAAsesora`), con la nota del protocolo y su
 * etiqueta; los datos que se exigen antes los decide el mismo protocolo (`pideDatos`). Nada se decide por el tipo de
 * protocolo: el comprobante pasa porque su configuración lo dice. Lo que la IA leyó en la foto lo suma el turno a la nota
 * (`notaDeFotos`).
 */
async function aplicarServicio(clave: string, resumen: string, c: ContextoHerramientas): Promise<string> {
  if (!clave || !resumen) return json({ ok: false, motivo: 'faltan la clave o el resumen' });
  const r = await (c.servicios ?? new ServiciosConRespaldo(c.crmIa ?? null)).leer(clave);
  if (!r) return json({ ok: false, motivo: 'no existe ese servicio: consulta la lista con consultar_servicio' });
  const p = r.servicio;
  // el comprobante solo con el comprobante (ni nota, ni etiqueta, ni traspaso sin él).
  const falta = p.clave === CLAVE_PROTOCOLO_COMPROBANTE ? comprobanteQueFalta(c.archivoDelTurno) : null;
  if (falta) return json({ ok: false, motivo: falta });
  if (c.efectos.notas.length >= 3) return json({ ok: true, nota: 'Ya quedó anotado para el equipo en este turno.' });
  c.efectos.servicioAplicado = p.clave;
  const responsable = p.responsable?.nombre ?? 'el equipo';
  const notaDelProtocolo = { tipo: 'servicio', motivo: `${PREFIJO_MOTIVO_PROTOCOLO}${p.clave}`, resumen: `${p.nombre}: ${resumen.slice(0, 300)}`, etiqueta: p.etiqueta, urgente: p.urgente, responsable: p.responsable?.nombre ?? null };
  const siguePara = (): string => `La conversación sigue contigo: responde también cualquier otra duda que tenga, sin prometer contacto ni plazos que no estén aquí. Al decirle qué sigue: ${alPasar(c)}`;
  const comun = {
    queHace: p.queHace,
    ...(p.mensajeCliente ? { guiaParaElla: p.mensajeCliente } : {}),
    sigueAtendiendo: p.sigueAtendiendo,
    ...(p.registra === 'solicitud_datos' ? { ademas: 'Registra la solicitud con registrar_solicitud_datos.' } : {}),
  };
  if (p.pasaAPersona && !c.efectos.traspaso) {
    const motivo = `${PREFIJO_MOTIVO_PROTOCOLO}${p.clave}`;
    const paso = JSON.parse(
      await pasarAAsesora(motivo, `${p.urgente ? 'URGENTE · ' : ''}${p.nombre} (protocolo del agente, para ${responsable}): ${resumen.slice(0, 300)}`, c, null, false, { conDatos: p.pideDatos }),
    ) as Record<string, unknown>;
    // pasarAAsesora acaba de poner el traspaso (TypeScript lo dejó en null por la comprobación de arriba).
    const t = c.efectos.traspaso as Efectos['traspaso'];
    if (paso['ok'] === true && t) {
      // un protocolo que pasa a una persona sin que la IA siga atendiendo (el negocio puso «Después, sigue atendiendo»
      // en No; por defecto, ninguno desde): al pasarla, la conversación queda con `ia-apagada` y la IA ya no
      // responde en ella hasta que una persona la devuelva.
      const detiene = !p.sigueAtendiendo;
      t.flags = [...(t.flags ?? []), ...(p.etiqueta ? [`${PREFIJO_ETIQUETA}${p.etiqueta}`] : []), `${PREFIJO_FLAG_PROTOCOLO}${p.nombre.slice(0, 80)}`, ...(detiene ? [FLAG_IA_DETENIDA] : [])];
      return json({
        ok: true,
        hecho: `Quedó la nota${p.etiqueta ? ` con la etiqueta ${p.etiqueta}` : ''} y la conversación pasó a ${responsable} para revisarlo.${detiene ? ' Desde ahora tú ya no respondes en esta conversación.' : ''}`,
        ...comun,
        nota: detiene
          ? 'Este es tu último mensaje en la conversación: despídete con respeto, sin anunciarle que la pasas con alguien (el traspaso es interno), sin prometer que le escriben, sin ofrecerle nada y sin decir que sigues ahí.'
          : // Lo de «lo que envió» es del comprobante; otro protocolo que pasa y sigue (la crisis, la amenaza de demanda) no lo lleva.
            `${p.clave === CLAVE_PROTOCOLO_COMPROBANTE ? 'Lo que ella envió lo revisa una persona: no lo des por bueno, por pagado ni por confirmado. ' : ''}${siguePara()}`,
      });
    }
    // Ya está con el equipo por lo mismo, o faltan los datos que el protocolo pide antes de pasarla: queda la nota (y lo que
    // diga el paso, que el modelo sigue).
    c.efectos.notas.push(notaDelProtocolo);
    return json({ ...paso, ...comun, hecho: `Quedó la nota${p.etiqueta ? ` con la etiqueta ${p.etiqueta}` : ''} para ${responsable}.` });
  }
  c.efectos.notas.push(notaDelProtocolo);
  return json({
    ok: true,
    hecho: `Quedó la nota${p.etiqueta ? ` con la etiqueta ${p.etiqueta}` : ''} para ${responsable}.`,
    ...comun,
    // R18 (batería 24 y 36: «no puedo decirte quién ni cuándo», sin decirle qué sigue): lo que le dice es del negocio.
    nota: p.sigueAtendiendo ? siguePara() : 'No le ofrezcas nada más en este mensaje.',
  });
}

/**
 * (sandbox del equipo): una pregunta sin respuesta en el catálogo ni en el conocimiento, para el negocio
 *, y una nota para el equipo. En «Probar», simulada; sin el CRM, queda la nota.
 */
async function registrarPreguntaSinRespuesta(claveDelModelo: string, temaCrudo: string, preguntaCruda: string, c: ContextoHerramientas): Promise<string> {
  const tema = temaCrudo.replace(/\s+/g, ' ').trim().slice(0, 120);
  const pregunta = preguntaCruda.replace(/\s+/g, ' ').trim().slice(0, 500);
  const clave = clavePregunta(claveDelModelo, tema);
  if (tema.length < 2 || pregunta.length < 5 || !clave) return json({ ok: false, motivo: 'faltan la clave, el tema (2 a 120) o la pregunta (5 a 500)' });
  // El CRM rechaza lo que parezca un dato personal: se le pide al modelo que lo quite, sin mandarlo.
  if (PARECE_DATO_PERSONAL.test(tema) || PARECE_DATO_PERSONAL.test(pregunta)) return json({ ok: false, motivo: 'el resumen parece traer un dato personal (documento, teléfono o correo): quítalo y vuelve a registrarla' });
  let registrada = false;
  let veces: number | null = null;
  if (!c.simulado && c.crmIa?.registrarPreguntaSinRespuesta) {
    const r = (await c.crmIa.registrarPreguntaSinRespuesta({ clave, tema, pregunta, chatwootMensajeId: c.mensajeId ?? null }).catch(() => null)) as { veces?: unknown } | null;
    registrada = r !== null;
    veces = typeof r?.veces === 'number' ? r.veces : null;
    if (veces !== null) c.efectos.marcas.push(`pregunta_sin_respuesta:veces=${veces}`);
  } else if (c.simulado) registrada = true;
  if (c.efectos.notas.length < 3) c.efectos.notas.push({ tipo: 'pregunta', motivo: 'duda_sin_respuesta', resumen: `${tema.slice(0, 120)}: ${pregunta.slice(0, 200)}` });
  c.efectos.marcas.push('pregunta_sin_respuesta');
  // R18 (batería 06): lo que se le dice lo indicó la búsqueda (un dato sin publicar lo evalúa el profesional; un servicio
  // que no está en el catálogo se dice con claridad); aquí no se repite «lo evalúa el profesional» para todo.
  return json({ ok: true, registrada, nota: 'Quedó para el negocio. Dile lo que te indicó la búsqueda (sin inventar ni decir que no tienes el dato), sin prometer contacto.' });
}

/**
 * (protección de datos): registra una solicitud sobre los datos en el CRM (`POST solicitudes-datos`), con la nota para la persona
 * responsable de datos personales; una revocación de la autorización, además, en `POST /consentimientos` (como hoy). En una
 * prueba («Probar»), simulada. Si el CRM no responde, la nota queda igual y se le dice que quedó anotada (sin cifras).
 */
async function registrarSolicitudDatos(tipo: string, resumen: string, c: ContextoHerramientas): Promise<string> {
  if (!esTipoSolicitud(tipo)) return json({ ok: false, motivo: 'tipo desconocido' });
  if (!resumen) return json({ ok: false, motivo: 'falta el resumen (una frase, sin datos personales)' });
  const persona = c.contexto.persona;
  const conPersona = persona.id && (persona.tipo === 'lead' || persona.tipo === 'cliente') ? { tipo: persona.tipo, id: persona.id } : null;
  let plazo: number | null = null;
  let registrada = false;
  if (!c.simulado && c.crmIa?.registrarSolicitudDatos) {
    try {
      const r = leerRespuestaSolicitud(
        await c.crmIa.registrarSolicitudDatos({ tipo, persona: conPersona, chatwootConversacionId: c.conversacionId, chatwootMensajeId: c.mensajeId ?? `turno-${c.estado.turnos}`, resumen: resumen.slice(0, 1_000) }),
      );
      plazo = r.plazoRespuestaDiasHabiles;
      registrada = true;
    } catch {
      registrada = false;
    }
    if (tipo === 'revocar_autorizacion' && conPersona && c.crmIa.registrarConsentimiento) {
      await c.crmIa.registrarConsentimiento({ persona: conPersona, estado: 'rechazado', chatwootConversacionId: c.conversacionId, chatwootMensajeId: c.mensajeId ?? `turno-${c.estado.turnos}` }).catch(() => undefined);
    }
  } else if (c.simulado) registrada = true;
  c.efectos.servicioAplicado = c.efectos.servicioAplicado ?? 'solicitud-datos';
  c.efectos.notas.push({ tipo: 'servicio', motivo: 'solicitud_datos', resumen: `Solicitud sobre los datos (${tipo})${registrada ? ', registrada en el CRM' : ', NO se pudo registrar en el CRM: registrarla a mano'}: ${resumen.slice(0, 300)}`, etiqueta: 'solicitud-datos', urgente: false, responsable: 'Datos personales' });
  c.efectos.marcas.push(`solicitud_datos:${tipo}`);
  return json({
    ok: true,
    registrada,
    plazo: plazo ? `${plazo} días hábiles` : 'el plazo de ley',
    nota: registrada
      ? `Dile que su solicitud quedó registrada y que el plazo de respuesta del negocio es ${plazo ? `de ${plazo} días hábiles` : 'el de la ley'} (sin otra cifra). No le ofrezcas nada más en este mensaje.`
      : 'Dile que su solicitud quedó anotada para la persona responsable de datos personales y que el plazo de respuesta del negocio es el de la ley. No le ofrezcas nada más en este mensaje.',
  });
}

/** Los datos para agendar como los lee la asesora (nunca su valor). Lo que no está aquí (un dato propio del CRM), por su clave. */
const DATO_LEGIBLE: Readonly<Record<string, string>> = {
  nombres: 'nombre',
  apellidos: 'apellidos',
  tipoDocumento: 'tipo de documento',
  numeroDocumento: 'número de documento',
  edad: 'edad',
};
/** Claves del CRM que ya cubre la lista de siempre o que no son un dato de la persona (el día y la hora van en el horario). */
const NO_EXTRA_EN_LA_NOTA = new Set(['nombres', 'apellidos', 'tipoDocumento', 'numeroDocumento', 'edad', 'fechaNacimiento', 'servicioInteres', 'diaPreferido', 'horaPreferida']);

/**
 * El horario en la nota de una cita: si se verificó en la Agenda de la IA (un cupo apartado o confirmado), si se le
 * ofrecieron horarios libres y no eligió, o si no se verificó (lo que haya pedido está en el resumen). Pura.
 */
export function horarioEnLaNota(e: Pick<ContextoHerramientas['estado'], 'reserva' | 'confirmada' | 'ofrecidas' | 'yaOfrecidas'>, ahora: Date): string {
  if (e.reserva) return `horario verificado en la Agenda de la IA: cupo apartado para ${cuandoHumano(e.reserva.inicio, ahora)}${e.confirmada ? ', cita confirmada' : ', sin confirmar'}`;
  if (e.ofrecidas.length || e.yaOfrecidas?.length) return 'horario sin apartar: se le ofrecieron horarios libres de la Agenda de la IA y no eligió ninguno';
  return 'horario sin verificar: la IA no consultó la agenda; el día o la hora que haya pedido hay que confirmarlo sobre la agenda real';
}

/**
 * Lo que ya se sabe de la conversación, para la nota de la asesora («pasar_a_asesora y nota con
 * todo lo que ya se sabe»). Sin valores personales (protección de datos): qué datos dio, el servicio, el horario y si es para
 * otra persona. Con `cita` (el paso a una persona para agendar), también si el horario se verificó en la
 * agenda y qué datos faltan para agendar (los de siempre y los que el CRM exige en «Datos para agendar»), aunque no haya
 * dado ninguno. Pura.
 */
export function loQueSeSabe(
  c: Pick<ContextoHerramientas, 'datos' | 'estado' | 'ahora' | 'datosBeneficiario'> & Partial<Pick<ContextoHerramientas, 'fichaFaltan' | 'fichaFaltanBeneficiario'>>,
  opciones: { cita?: boolean } = {},
): string {
  const e = c.estado;
  const cita = opciones.cita === true;
  // Sandbox (caso 3: «sin datos registrados» con los datos de la mamá en su ficha): con la cita para la
  // beneficiario, los datos que cuentan son los de ELLA, no los de quien escribe.
  const deElla = e.paraOtraPersona && Boolean(e.beneficiario);
  const d = estadoDeLosDatos(deElla ? (c.datosBeneficiario ?? null) : c.datos, []);
  const tiene = Object.entries(d).filter(([, v]) => v === 'tiene').map(([k]) => DATO_LEGIBLE[k] ?? k);
  const delCrm = cita ? ((deElla ? c.fichaFaltanBeneficiario : c.fichaFaltan)?.traspaso ?? []).map((f) => f.campo).filter((k) => !NO_EXTRA_EN_LA_NOTA.has(k)) : [];
  const falta = [...Object.entries(d).filter(([, v]) => v !== 'tiene').map(([k]) => DATO_LEGIBLE[k] ?? k), ...new Set(delCrm)];
  const de = deElla ? ` de su ${e.beneficiario!.relacion} (en su ficha)` : '';
  return [
    // (E9,; auditoría: dos notas de traspaso con un servicio que ella no había): la
    // nota dice si ella lo eligió o si es lo que se habló sin confirmarlo, para que la asesora no lo dé por hecho.
    e.servicio ? `servicio de interés: ${e.servicio}${servicioElegido(e) ? ' (lo eligió ella)' : ' (sin confirmar con ella)'}` : null,
    e.reserva || cita ? horarioEnLaNota(e, c.ahora) : null,
    tiene.length ? `datos dados${de}: ${tiene.join(', ')}` : `sin datos registrados${de}`,
    (tiene.length || cita) && falta.length ? `faltan para agendar${de}: ${falta.join(', ')}` : null,
    cita && !falta.length ? `datos para agendar${de}: completos` : null,
    e.paraOtraPersona ? (e.beneficiario ? `la cita es para su ${e.beneficiario.relacion} (beneficiario con ficha propia en el CRM; la reserva, a su nombre)` : 'la cita es para otra persona') : null,
    // (batería sobre f58a7706, 22 R6): que el equipo no la espere en la sede.
    e.asesoriaVirtual ? 'ASESORÍA VIRTUAL (videollamada), no presencial' : null,
  ]
    .filter(Boolean)
    .join('; ');
}

/** (E4): la marca del turno en que una pregunta de medios de pago no se pasó a una persona. */
export const MARCA_MEDIOS_DE_PAGO = 'traspaso:medios_de_pago_se_responde';
/** dijo que ya pagó sin comprobante y se le pidió (también deja la conversación en el paso del pago). */
export const MARCA_PAGO_SIN_COMPROBANTE = 'traspaso:pago_sin_comprobante';
/**
 * (E4): ¿los mensajes de ESTE turno solo preguntan por los medios de pago (publicados), sin hablar de un pago hecho, un
 * comprobante, un saldo o una devolución y sin traer un archivo? Pura (sobre el contexto).
 */
export function soloPreguntaMediosDePago(c: Pick<ContextoHerramientas, 'mensajesEnClaro' | 'mediosDePagoPublicados' | 'archivoDelTurno'>): boolean {
  if (!c.mediosDePagoPublicados || c.archivoDelTurno) return false;
  const t = normalizar(c.mensajesEnClaro.join('\n'));
  return preguntaMediosDePago(t) && !hablaDeUnPagoHecho(t);
}

/**
 * Pasar a una persona: lo decide el modelo y SIEMPRE se respeta, falten o no datos
 * (, «sin obstaculización»;. La nota lleva su resumen y lo que ya se sabe. Lo
 * único que el código comprueba es un hecho: con la IA que confirma y un horario apartado, la cita no se «pasa» por la
 * agenda (la confirma confirmar_cita). Antes el código rechazaba el traspaso si faltaban datos (fila 8), si la regex no veía
 * salud (fila 9) o si no era «de salud ni pedido» (filas 10 a 12).
 */
async function pasarAAsesora(motivo: string, resumen: string | null, c: ContextoHerramientas, propuesto: string | null = null, eligioElla = false, opciones: { conDatos?: boolean } = {}): Promise<string> {
  if (motivo === MOTIVO_AGENDA_COMPLETA && c.iaConfirma && c.estado.reserva && !c.estado.confirmada) {
    return json({ ok: false, nota: 'Su cita está apartada y la confirmas tú: si ella está de acuerdo, confirmar_cita. Si pide una persona, pasar_a_asesora con el motivo pide_persona.' });
  }
  // Sandbox (caso 01): la cita ya se entregó a una asesora con este cupo: pasarla otra vez por la agenda no añade
  // nada (ni otra nota). Otros motivos (pide una persona, una queja, salud) sí dejan su nota.
  if (c.estado.entregadaAAsesora && c.estado.reserva && !c.estado.confirmada && (motivo === 'agenda' || motivo === 'otra_persona' || motivo === MOTIVO_AGENDA_COMPLETA)) {
    return yaEntregada(c.estado.reserva, c);
  }
  // (Datos para agendar): no se pasa a una persona sin los datos obligatorios, salvo por salud urgente (riesgo vital o
  // urgencia: ahí no se piden datos; las redes de seguridad del código escalan igual).
  // Con la cita para el beneficiario, los datos que se exigen son los de ella.
  // (simulador SIM-4, punto 2): una queja no es una cita: no exige el servicio de interés.
  // R18: tampoco cambiar una cita que ya tiene, un pago.
  // lo que pide un protocolo del agente (un comprobante) tampoco es una cita nueva.
  const noEsCita = MOTIVOS_SIN_CITA.has(motivo) || motivo.startsWith(PREFIJO_MOTIVO_PROTOCOLO);
  // (E4,; auditoría: «¿qué medios de pago tienen?» pasó a una persona con la respuesta publicada):
  // preguntar cómo se paga no es un pago. Con motivo pagos, los medios de pago publicados y un mensaje que solo pregunta eso
  // (sin un pago hecho, un comprobante, un saldo ni un archivo), no pasa: lo responde el agente. Una vez por turno (si el
  // modelo insiste, pasa:) y nunca con otro motivo (pedir una persona pasa siempre).
  if (motivo === MOTIVO_PAGO && soloPreguntaMediosDePago(c) && !c.efectos.marcas.includes(MARCA_MEDIOS_DE_PAGO)) {
    c.efectos.marcas.push(MARCA_MEDIOS_DE_PAGO);
    return json({
      ok: false,
      motivo: 'pregunta por los medios de pago',
      nota: 'NO se pasó a una persona: preguntar cómo o con qué se paga no es un pago. Respóndele con los medios de pago publicados (en HECHOS) y sigue atendiéndola. Solo un pago que ya hizo, un comprobante, un saldo, una devolución o un cobro van con motivo pagos; si pide una persona, pide_persona.',
    });
  }
  // «ya pagué», «revisen el pago» o «listo, pagué» sin una imagen o un
  // documento no pasan a una persona: se le pide el comprobante con naturalidad y se sigue. Con el archivo, el traspaso lo hace
  // la foto (turnos/fotos.ts). El saldo, una devolución, un cobro o el enlace sí pasan (`diceQueYaPagoSinComprobante`).
  if (motivo === MOTIVO_PAGO && diceQueYaPagoSinComprobante(normalizar(c.mensajesEnClaro.join('\n')))) {
    c.efectos.marcas.push(MARCA_PAGO_SIN_COMPROBANTE);
    return json({
      ok: false,
      motivo: 'dice que ya pagó, sin comprobante',
      nota: 'NO se pasó a una persona: decir que ya pagó no basta. Pídele con naturalidad el comprobante (foto, captura o PDF) y sigue atendiéndola; nunca le confirmes el pago ni la cita.',
    });
  }
  // Rev.: el traspaso por insistir en el precio ya no exige datos (antes eso lo frenaba sin querer). Por eso, con motivo
  // insiste, su mensaje tiene que hablar del precio, aceptar la oferta o pedir una persona: «lo voy a pensar» o pedirle otra
  // vez un ensayo no la pasan a nadie (una vez por turno; si el modelo insiste, pasa:).
  if (motivo === 'precio' && !insisteDeVerdad(normalizar(c.mensajesEnClaro.join('\n'))) && !c.efectos.marcas.includes(MARCA_NO_INSISTE)) {
    c.efectos.marcas.push(MARCA_NO_INSISTE);
    return json({ ok: false, motivo: 'no insiste', nota: 'NO se pasó a una persona: en este mensaje no insiste en el precio ni acepta hablar con alguien. Respóndele lo que dijo, con calidez y sin presionarla.' });
  }
  // R18 (batería 24 y 36): ya está con el equipo por lo mismo y ninguna asesora la tomó: otra nota no añade nada.
  if (c.trasTraspaso && c.trasTraspaso.motivo === motivo && !c.efectos.traspaso) {
    c.efectos.marcas.push('traspaso:ya_con_el_equipo');
    return json({ ok: true, yaConElEquipo: true, nota: `Su caso ya está con el equipo por esto desde un mensaje anterior: no hace falta otra nota. Responde lo que pregunta; al decirle qué sigue: ${alPasar(c)}` });
  }
  //: con riesgo vital, o si ya se le pidieron y ella insiste, pasa sin
  // los datos.
  // pedir una persona pasa en el mismo turno, sin exigir los datos. También si el modelo eligió
  // otro motivo (caso dorado K09: «quiero hablar con la gerente» tras una queja, con motivo queja) y su mensaje la pide.
  const sinDatos = traspasoSinDatosPermitido(c.estado, { motivoTemaSensible: motivo === 'especializado', riesgo: Boolean(c.sintoma), pidePersona: motivo === 'pide_humano' || pidePersona(c.mensajesEnClaro.join(' ')) });
  // pasarla PARA AGENDAR (motivo agenda u otra persona) exige el servicio de
  // interés verificado contra el catálogo, también si insiste (para pedir una persona está pide_persona);
  // solo el riesgo vital o una urgencia de salud pasan sin él.
  const paraAgendar = (motivo === MOTIVO_AGENDA_COMPLETA || motivo === MOTIVO_AGENDA_OTRA_PERSONA) && c.exigirDatos !== false && sinDatos !== 'riesgo';
  if (paraAgendar) await verificarServicioDelCatalogo(c, propuesto);
  else if (propuesto && !esAsesoriaSola(propuesto) && !c.estado.servicio) c.estado.servicio = propuesto;
  // un protocolo que no pide los datos (`pideDatos` falso: el comprobante) pasa sin ellos; lo dice su configuración.
  // Rev. (revisión de conversaciones reales: «para pasarte con una asesora necesito tu nombre, tu apellido, el tipo y
  // el número de documento y tu edad» a quien preguntaba un precio, una factura o una promoción, y se iba): los datos solo se
  // exigen para dejarle una cita (motivo agenda u otra_persona). Con cualquier otro motivo, pasa ya; lo que falta va en la nota.
  const faltanDatos = (c.exigirDatos === false || opciones.conDatos === false || sinDatos !== null || !pideDatosParaPasar(motivo, opciones) ? [] : faltanConElCrm(faltanDatosParaAgendar(datosDeLaAtendida(c), c.estado, { catalogo: paraAgendar }), (paraLaBeneficiario(c) ? c.fichaFaltanBeneficiario : c.fichaFaltan)?.traspaso ?? [])).filter(
    (f) => !(noEsCita && (f.campo === 'servicio' || f.campo === 'servicioInteres')),
  );
  if (paraAgendar && !servicioVerificado(c.estado) && !faltanDatos.some((f) => f.campo === 'servicio')) {
    faltanDatos.unshift({ campo: 'servicio', motivo: c.estado.servicio ? 'no_cumple' : 'falta' });
  }
  if (paraAgendar && faltanDatos.some((f) => f.campo === 'servicio')) return faltaElServicio(c, propuesto, faltanDatos, 'pasar');
  // Evidencia v2 (caso 3): pasarla para agendar lleva el servicio que ELLA eligió o confirmó (lo declara el modelo).
  if (paraAgendar && !eleccionDeElla(c, eligioElla, propuesto)) return faltaLaEleccion(c, 'pasar');
  // (E6,; reunión: «la IA agenda sin tener nombre» y llegaban citas sin datos): pasarla PARA
  // AGENDAR lleva al menos su nombre, también cuando insiste sin dar los demás datos. Pedir una persona sigue pasando siempre
  //; una urgencia de salud, también (sinDatos «riesgo» no es paraAgendar).
  if (paraAgendar && sinDatos === 'insiste' && !datosDeLaAtendida(c)?.nombres?.trim()) {
    c.efectos.marcas.push('traspaso:agenda_sin_nombre');
    return json({
      ok: false,
      motivo: 'falta su nombre para pasarla a agendar',
      faltan: ['nombres'],
      nota: 'Para dejar la cita a su nombre, el equipo necesita al menos su nombre completo: pídeselo en una frase corta, solo eso (con él, vuelve a llamar pasar_a_asesora). Si no quiere darlo y pide una persona, pasar_a_asesora con motivo pide_persona (pasa igual). Todavía no digas que quedó con el equipo.',
    });
  }
  if (faltanDatos.length) {
    c.estado.traspasoPendiente = motivo;
    c.estado.traspasoPedidoEnTurno = c.estado.traspasoPedidoEnTurno ?? c.estado.turnos;
    return json({
      ok: false,
      motivo: 'faltan datos para pasar a una persona',
      faltan: faltanDatos.map((f) => f.campo),
      nota: `Todavía NO pasa a una persona. Explícale con amabilidad, una sola vez, que para pasarla con el equipo necesitas: ${explicarFaltantes(faltanDatos)}, y pídeselos. Con ellos, vuelve a llamar pasar_a_asesora; si en otro mensaje insiste en una persona sin darlos, llama pasar_a_asesora igual (pasa sin los datos). No digas todavía que su pedido quedó para el equipo.`,
    });
  }
  // Sandbox (caso 3): con la cita para el beneficiario, lo que falta es de ELLA (antes: los de quien escribe, y el
  // modelo y el revisor creían que faltaban los cinco datos).
  const faltan = paraLaBeneficiario(c) ? Object.entries(estadoDeLosDatos(c.datosBeneficiario ?? null, [])).filter(([, v]) => v !== 'tiene').map(([k]) => k) : faltanParaTraspaso(c.datos);
  c.estado.traspasoPendiente = null;
  c.estado.traspasoPedidoEnTurno = null;
  c.estado.traspasadaEnTurno = c.estado.turnos;
  if (sinDatos === 'insiste') c.efectos.marcas.push('traspaso:sin_datos_insiste');
  const sabe = loQueSeSabe(c, { cita: motivo === MOTIVO_AGENDA_COMPLETA || motivo === MOTIVO_AGENDA_OTRA_PERSONA });
  // con `insiste`, la nota dice que insiste en el precio (la marca `precio_insiste` del motivo de siempre).
  const flagsTraspaso = [...(c.estado.reserva && !c.estado.confirmada ? ['agenda_ia:reserva_pendiente'] : []), ...(motivo === 'precio' ? ['precio_insiste'] : [])];
  c.efectos.traspaso = { motivo, nota: [resumen, sabe ? `Lo que ya se sabe: ${sabe}.` : null].filter(Boolean).join(' ') || null, ...(flagsTraspaso.length ? { flags: flagsTraspaso } : {}) };
  return json({
    ok: true,
    // Rev.: sin una cita de por medio, no se le piden después («Listo, tu pedido quedó. ¿Me compartes tu documento…?»).
    ...(faltan.length && pideDatosParaPasar(motivo, opciones) ? { faltan } : {}),
    // R18 (#8): lo que le dice al pasarla es del negocio («Qué le dice al pasarla», CRM), no un texto del código.
    nota: `Hecho: el equipo recibió una nota con lo que ya se sabe. Tú sigues atendiéndola. Al decírselo: ${alPasar(c)}${faltan.length && pideDatosParaPasar(motivo, opciones) ? ' Si viene al caso, pídele lo que falta, sin esperarlo.' : ' No le pidas datos por esto.'}`,
  });
}

/**
 * el agente atiende a cualquier hora, pero solo ofrece y aparta cupos en horario
 * laboral (ni domingos ni festivos ni fuera de la ventana de atención, ni en el pasado). Los cupos salen del CRM (la Agenda
 * de la IA y sus bloqueos); el código verifica además el hecho del calendario con el horario publicado y los festivos de
 * Colombia (`fueraDelHorarioPublicado`).: `ventanas`, las del horario publicado en el CRM; sin ellas, las de
 * `motor/negocio.ts`. Pura.
 */
export function cupoHabil(inicio: string, ahora: Date, ventanas: typeof HORARIO_ATENCION = horarioAtencion()): boolean {
  const b = deInstante(inicio);
  return Boolean(b) && fueraDelHorarioPublicado(b!.fecha, b!.minutos, ahora, undefined, ventanas) === null;
}

/**
 * (latencia): los próximos horarios hábiles (hasta 3), consultados ANTES de llamar al modelo cuando la conversación va
 * hacia agendar. No cambian el estado: solo cuentan como ofrecidos si el modelo se los muestra (cita la fuente HORARIOS,
 * `SesionCerebro.aplicarHorariosMostrados`). `null` si no hay agenda, no responde a tiempo o no hay cupos.
 */
export async function horariosParaAdelantar(c: ContextoHerramientas, plazoMs: number): Promise<OfrecidaCerebro[] | null> {
  if (!c.crm.agendaIaFranjas) return null;
  let reloj: ReturnType<typeof setTimeout> | undefined;
  try {
    const consulta = c.crm.agendaIaFranjas({ dias: DIAS_HORARIOS, ...(c.estado.servicio ? { servicio: c.estado.servicio } : {}) });
    const tarde = new Promise<null>((r) => (reloj = setTimeout(() => r(null), plazoMs)));
    const r = await Promise.race([consulta, tarde]);
    if (!r || !r.activa) return null;
    const elegidas = tresOpciones(franjasDe(r.franjas, null, null).filter((f) => !mismoInstante(f.inicio, c.estado.reserva?.inicio) && cupoHabil(f.inicio, c.ahora, c.ventanas)));
    return elegidas.length ? elegidas.map((f, i) => ({ opcion: i + 1, inicio: f.inicio })) : null;
  } catch {
    return null;
  } finally {
    if (reloj) clearTimeout(reloj);
  }
}

/**
 * (producción, conversación 3654): «sería para diciembre», «este mes no estoy en el país», «después de eso
 * 20». Sin `desde`, ver_horarios solo sabía buscar un día o los próximos desde hoy: devolvió el 19 y el 20 de noviembre, el
 * modelo dijo «Para diciembre aún no tengo cupos abiertos» (falso: el 1 de diciembre tenía) y en el turno siguiente ofreció
 * el 1 de diciembre a quien vuelve el 20. Con `desde` (lo que ella dijo, como lo entiende el modelo), el código solo busca y
 * ofrece cupos desde esa fecha, hasta donde el negocio tiene abierta la agenda en el CRM (el horizonte del panel de la
 * Agenda de la IA, que la API aplica); si no hay ninguno, lo dice así y nunca ofrece uno anterior.
 */
async function verHorarios(dia: string, franja: string, dias: string, c: ContextoHerramientas, desdeTexto = ''): Promise<string> {
  if (!c.crm.agendaIaFranjas) return json({ disponible: false, nota: 'La agenda no está disponible: díselo y ofrécele dejarlo anotado para el equipo (anotar_para_equipo), sin prometer contacto.' });
  const hoy = enZonaNegocio(c.ahora).fecha;
  const delTurno = normalizar(c.mensajesEnClaro.join('\n'));
  const explicito = Boolean(dia || franja === 'manana' || franja === 'tarde' || dias === 'entre_semana' || dias === 'sabado' || desdeTexto);
  // (E6; auditoría, «yo viajo la próxima semana, yo llamo para apartar» → los mismos tres cupos
  // otra vez): si en este mensaje dice que lo deja para después o que ella llama o avisa, y no pide un día o una franja, los
  // horarios no se le muestran. Una vez por turno: si el modelo vuelve a llamar, la herramienta responde (ella puede haber
  // pedido verlos igual).
  if (!explicito && loDejaParaDespues(delTurno) && !pideVerHorariosOtraVez(delTurno) && !c.efectos.marcas.includes(MARCA_LO_DEJA_PARA_DESPUES)) {
    c.efectos.marcas.push(MARCA_LO_DEJA_PARA_DESPUES);
    return json({
      disponible: null,
      nota: 'Ella dijo que lo deja para después o que ella avisa o llama: no le muestres horarios ahora. Reconóceselo con calidez en una frase (aquí la esperas cuando quiera), sin insistir ni volver a pedirle datos y sin prometer que alguien la contactará; si pregunta algo más, respóndelo. Solo si en este mismo mensaje pidió ver horarios, vuelve a llamar ver_horarios.',
    });
  }
  // Lo que pidió lo dice el modelo en los argumentos (el día, la franja, entre semana o el sábado). El código solo calcula
  // con el calendario: un día pasado no se busca.
  // desde cuándo puede (solo si es después de hoy). Un día pedido anterior a esa fecha no se busca.
  // (E6): «la otra semana» (lo dijo en este mensaje, sin negarlo) y el modelo no pasó ni día ni `desde`: desde el lunes
  // de la otra semana. Antes se le ofrecían los próximos días.
  const otraSemana = !dia && !desdeTexto && pideLaOtraSemana(delTurno) ? lunesDeLaOtraSemana(c.ahora) : null;
  if (otraSemana) c.efectos.marcas.push('agenda:desde_otra_semana');
  const desdeDicho = otraSemana ?? desdeTexto;
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(desdeDicho) && desdeDicho > hoy ? desdeDicho : null;
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(dia) && dia >= hoy && !(desde && dia < desde) ? dia : null;
  const parte = franja === 'manana' || franja === 'tarde' ? franja : null;
  // (E6): la misma consulta que la anterior («¿tienes otros?», o el modelo que vuelve a llamar sin nada nuevo): primero
  // los que ella todavía no vio. Con un día o una franja distintos se busca como siempre (ella puede querer uno ya visto).
  const firma = [fecha ?? '', parte ?? '', dias === 'entre_semana' || dias === 'sabado' ? dias : '', desde ?? ''].join('|');
  const mismaConsulta = c.estado.pedidoHorarios === firma && Boolean(c.estado.yaOfrecidas?.length);
  c.estado.pedidoHorarios = firma;
  if (explicito || otraSemana) c.efectos.marcas.push(MARCA_CONSULTA_CON_PEDIDO);
  const pedido = { fecha, parte, entreSemana: !fecha && dias === 'entre_semana', soloSabado: !fecha && dias === 'sabado' } as const;
  const encaja = (fs: readonly FranjaAgendaIa[]) => fs.filter((f) => encajaConElPedido(f.inicio, pedido));
  const consultar = async (dia: string | null) => {
    const r = await c.crm.agendaIaFranjas!({ ...(dia ? { desde: dia, dias: 1 } : desde ? { desde, dias: DIAS_HORARIOS } : { dias: DIAS_HORARIOS }), ...(c.estado.servicio ? { servicio: c.estado.servicio } : {}) });
    return r;
  };
  let r;
  try {
    r = await consultar(fecha);
  } catch {
    return json({ disponible: false, nota: 'La agenda no responde ahora: díselo, ofrécele intentar en un momento y déjalo anotado para el equipo (anotar_para_equipo), sin prometer contacto.' });
  }
  if (!r.activa) return json({ disponible: false, nota: 'La agenda no está disponible por aquí: díselo y déjalo anotado para el equipo (anotar_para_equipo), sin prometer contacto.' });
  // la regla del negocio para este servicio (días, horas, duración o profesionales), si tiene: la API ya solo
  // da los cupos que la cumplen; aquí va en palabras para que el modelo explique por qué no hay un día u hora, sin inventarlo.
  const regla = conReglaDelServicio(r.reglaServicio?.resumen, c.estado.servicio);
  // sin ningún cupo porque ninguno de sus profesionales tiene horario cargado (y el negocio no los cuenta como
  // disponibles): no se inventan horarios; traspaso interno con su nota, sin anunciárselo al cliente.
  if (r.sinHorarioProfesionales && r.franjas.length === 0) return sinHorarioDeProfesionales(r.sinHorarioProfesionales, c);
  // y nunca uno anterior a la fecha desde la que puede (la API ya lo cumple; el código lo garantiza).
  const sinLaApartada = (fs: readonly FranjaAgendaIa[]) =>
    fs.filter((f) => !mismoInstante(f.inicio, c.estado.reserva?.inicio) && cupoHabil(f.inicio, c.ahora, c.ventanas) && !(desde && (deInstante(f.inicio)?.fecha ?? '') < desde));
  let elegidas = tresOpciones(encaja(sinLaApartada(franjasDe(r.franjas, fecha, parte))));
  let nota: string | null = null;
  const pidio = fecha || parte || pedido.entreSemana || pedido.soloSabado;
  // Un día pedido en que el negocio no atiende (domingo, festivo o, otro día sin atención en el horario del CRM): se
  // le dice y van los primeros cupos hábiles.
  const sinAtencion = fecha ? diaSinAtencion(fecha, c.ahora, c.ventanas) : null;
  if (!elegidas.length && pidio) {
    const dicho = describirPedido(pedido, c.ahora);
    nota =
      sinAtencion
        ? `El negocio no atiende ${dicho ?? 'ese día'} (${sinAtencion === 'cerrado' ? 'sin atención ese día' : sinAtencion}): díselo y ofrécele estos, los primeros cupos hábiles.`
        : `${dicho ? `${dicho.charAt(0).toUpperCase()}${dicho.slice(1)} no tiene` : 'Ese día o esa franja no tiene'} espacios: díselo y ofrécele estos, los más próximos.`;
    c.efectos.sinEspacioPedido = dicho;
    try {
      const otra = fecha ? await consultar(null) : r;
      // Lo más próximo, respetando lo que sí se pueda de lo pedido (entre semana sigue sin sábado).
      const todas = sinLaApartada(otra.franjas);
      elegidas = tresOpciones(encaja(todas).length ? encaja(todas) : todas);
    } catch {
      elegidas = [];
    }
  }
  if (!elegidas.length && desde) {
    c.efectos.marcas.push('agenda:sin_cupos_desde');
    return json({
      disponible: false,
      nota: `Todavía no hay cupos abiertos en la agenda desde ${diaHumano(desde, c.ahora)}, la fecha desde la que ella puede. Díselo así, sin ofrecerle ninguna fecha anterior y sin decir que hay cupos; ofrécele dejarlo anotado para el equipo (anotar_para_equipo) o que te escriba más cerca de esa fecha, sin prometer contacto.${await ofertaListaEspera(c)}`,
      ...regla,
    });
  }
  if (!elegidas.length) return json({ disponible: false, nota: `No hay espacios en la agenda: díselo y déjalo anotado para el equipo (anotar_para_equipo), sin prometer contacto.${await ofertaListaEspera(c)}`, ...regla });
  if (mismaConsulta) {
    const vistos = c.estado.yaOfrecidas ?? [];
    const yaVisto = (inicio: string) => vistos.some((v) => mismoInstante(v, inicio));
    // Todas las de la consulta (no solo las tres elegidas), menos las que ya vio.
    const candidatas = tresOpciones(encaja(sinLaApartada(franjasDe(r.franjas, fecha, parte))).filter((f) => !yaVisto(f.inicio)));
    if (!candidatas.length) {
      c.efectos.marcas.push(MARCA_SIN_HORARIOS_NUEVOS);
      return json({
        sinNuevos: true,
        nota: 'Para lo que pidió no hay otros horarios: son los mismos que ya le mostraste. No se los vuelvas a listar; pregúntale si alguno de esos le sirve o si prefiere otro día o franja (con eso, ver_horarios otra vez).',
      });
    }
    elegidas = candidatas;
    nota = `${nota ? `${nota} ` : ''}Estos son otros, distintos de los que ya le mostraste: muéstraselos solo si ella pidió otros horarios o quiere agendar (si solo agradeció, no).`;
  }
  c.estado.ofrecidas = elegidas.map((f, i) => ({ opcion: i + 1, inicio: f.inicio }));
  c.efectos.ofrecidasEsteTurno = elegidas.map((f) => f.inicio);
  return json({ opciones: c.estado.ofrecidas.map((o) => ({ opcion: o.opcion, cuando: cuandoHumano(o.inicio, c.ahora) })), nota: `${nota ? `${nota} ` : ''}${mismaConsulta ? 'Si se los muestras, que sean TODOS' : 'Muéstrale TODAS estas opciones'} con su día y su hora, y que elija ella.`, ...regla });
}

/**
 * el servicio se quedó sin cupos porque ninguno de sus profesionales tiene horario cargado en «Agenda» (y la
 * negocio apagó «contarlo como disponible»). Traspaso interno (nota «sin horario cargado para …» y asignación), una vez por
 * turno; al modelo, que no invente horarios ni anuncie el traspaso.
 */
function sinHorarioDeProfesionales(s: { servicio: string; profesionales: string[] }, c: ContextoHerramientas): string {
  c.efectos.marcas.push(FLAG_SIN_HORARIO_PROFESIONALES);
  if (!c.efectos.traspaso) {
    c.estado.traspasadaEnTurno = c.estado.turnos;
    c.efectos.traspaso = { motivo: MOTIVO_SIN_HORARIO_PROFESIONALES, nota: notaSinHorarioProfesionales(s.servicio.slice(0, 80), s.profesionales), flags: [FLAG_SIN_HORARIO_PROFESIONALES] };
  }
  return json({
    disponible: false,
    nota: `Para ${s.servicio.slice(0, 80)} no hay horarios para ofrecer por aquí todavía. No inventes días ni horas ni digas que hay cupos. Dile con naturalidad que lo estás revisando y sigue atendiendo lo que pregunte. ${alPasar(c)}`,
  });
}

/**
 * `{ reglaDelServicio }` con la regla del negocio para el servicio (la frase que manda el CRM en
 * `franjas`), o nada si no tiene. Pura.
 */
export function conReglaDelServicio(resumen: string | null | undefined, servicio: string | null | undefined): { reglaDelServicio?: string } {
  const texto = resumen?.trim();
  if (!texto) return {};
  return {
    reglaDelServicio: `${servicio ? `Para ${servicio}, el negocio` : 'El negocio'} lo agenda así: ${texto} Si pide un día o una hora fuera de eso, explícaselo con estas palabras y ofrécele los espacios que sí hay; no lo inventes ni lo cambies.`,
  };
}

/** (E6): la marca del turno en que ver_horarios no mostró cupos porque ella lo deja para después («yo llamo»). */
export const MARCA_LO_DEJA_PARA_DESPUES = 'agenda:lo_deja_para_despues';
/** (E6): ver_horarios se llamó con un día, una franja, «entre semana», el sábado o una fecha desde la que puede. */
export const MARCA_CONSULTA_CON_PEDIDO = 'agenda:consulta_con_pedido';
/** (E6): pidió «otros» y no hay más que los que ya vio. */
export const MARCA_SIN_HORARIOS_NUEVOS = 'agenda:sin_horarios_nuevos';

/**
 * antes de apartar un cupo o de pasarla para agendar, el servicio de interés es uno
 * del catálogo del negocio, deducido por el MODELO de toda la conversación (lo propone en `servicio`, o es el del
 * estado), y el CÓDIGO lo verifica contra el catálogo (`indice`: los servicios activos del CRM o, sin CRM, los de su última respuesta buena; nunca la base
 * local), con el nombre sin tildes ni mayúsculas. «Asesoría» sola no cuenta. Sin listas de palabras: el código no
 * interpreta lo que ella dijo, solo comprueba que el nombre exista. Devuelve el nombre del catálogo o `null`.
 */
async function verificarServicioDelCatalogo(c: ContextoHerramientas, propuesto: string | null): Promise<string | null> {
  // Lo que propone el modelo pasa a ser el servicio del que se habla (salvo «Asesoría» sola, que no borra el que hay).
  if (propuesto && !esAsesoriaSola(propuesto)) c.estado.servicio = mismoServicio(propuesto, c.estado.servicioCatalogo) ? c.estado.servicioCatalogo! : propuesto;
  const candidato = (propuesto ?? c.estado.servicio ?? '').trim();
  if (!candidato || esAsesoriaSola(candidato)) return null;
  const ya = servicioVerificado(c.estado);
  if (ya && mismoServicio(ya, candidato)) return ya;
  let indice: readonly string[] = [];
  try {
    indice = (await c.conocimiento.indice()).valor;
  } catch {
    indice = [];
  }
  const nombre = indice.find((n) => mismoServicio(n, candidato) && !esAsesoriaSola(n)) ?? null;
  if (!nombre) return null;
  c.estado.servicio = nombre;
  c.estado.servicioCatalogo = nombre;
  return nombre;
}

/**
 * Cuando falta el servicio del catálogo: los del catálogo que nombra lo que hay (si hay algo), para que el modelo los
 * presente; vacío si no hay nada (entonces el modelo busca por lo que ella quiere mejorar). Nunca lanza.
 */
async function opcionesDelCatalogo(c: ContextoHerramientas, propuesto: string | null): Promise<string[]> {
  const q = (propuesto ?? c.estado.servicio ?? '').trim();
  if (q.length < 2 || esAsesoriaSola(q)) return [];
  try {
    const r = await c.conocimiento.buscarServicio(q);
    return r.valor.map((p) => p.nombre).filter((n) => !/,/.test(n) && n !== 'Opciones del negocio' && !esAsesoriaSola(n)).slice(0, 5);
  } catch {
    return [];
  }
}

/** La respuesta al modelo cuando falta el servicio del catálogo (con lo demás que falte). */
async function faltaElServicio(c: ContextoHerramientas, propuesto: string | null, faltan: readonly (FaltanteDato | FaltanteDelCrm)[], accion: 'apartar' | 'pasar'): Promise<string> {
  const opciones = await opcionesDelCatalogo(c, propuesto);
  const otros = faltan.filter((f) => f.campo !== 'servicio' && f.campo !== 'servicioInteres');
  c.efectos.marcas.push('agenda:falta_servicio_catalogo');
  return json({
    ok: false,
    motivo: accion === 'apartar' ? 'falta el servicio de interés del catálogo para apartar' : 'falta el servicio de interés del catálogo para pasarla a agendar',
    faltan: faltan.map((f) => f.campo),
    ...(opciones.length ? { opcionesDelCatalogo: opciones } : {}),
    nota: `${NOTA_SERVICIO_DEL_CATALOGO}${otros.length ? ` Además necesitas: ${explicarFaltantes(otros)}; pídeselos en el mismo mensaje corto.` : ''}${accion === 'pasar' ? ' Si lo que pide es una persona (no agendar), pasar_a_asesora con motivo pide_persona.' : ''}`,
  });
}

/**
 * Evidencia v2 (caso 3: «algo para mejorar mis ventas» → el agente apartó «Plan premium (tercio superior)» sin
 * que ella lo eligiera): ¿el servicio verificado es el que ELLA eligió o confirmó? El modelo lo declara con `eligioElla`
 * y el código lo guarda para ese nombre (si cambia de servicio, se vuelve a preguntar). Sin listas de palabras.
 */
function eleccionDeElla(c: ContextoHerramientas, eligioElla: boolean, propuesto: string | null = null): boolean {
  const verificado = servicioVerificado(c.estado);
  if (!verificado) return false;
  // R18 (batería 06): el servicio lo infirió el código de una búsqueda y el modelo no lo nombró: su «eligió» no vale
  // para ese nombre (ella pidió microblading, no «Diseño de sonrisa»). Con el nombre en `servicio`, sí.
  const nombrado = Boolean(propuesto && !esAsesoriaSola(propuesto) && mismoServicio(c.estado.servicio, verificado));
  if (nombrado) c.estado.servicioInferido = null;
  const inferido = Boolean(c.estado.servicioInferido && mismoServicio(c.estado.servicioInferido, verificado));
  if (eligioElla && !inferido) c.estado.servicioElegido = verificado;
  // (caso dorado en vivo: «asesoría para plan personalizado» → «la asesoría es para plan personalizado,
  // ¿cierto?», y «rellenos para los surcos nasogenianos» → «¿qué te gustaría valorar?» hasta el final): si ELLA escribió el
  // nombre de ese servicio del catálogo (o uno de sus sinónimos), ya lo eligió: no se le vuelve a preguntar.
  if (!servicioElegido(c.estado) && loNombroElla(c, verificado)) {
    c.estado.servicioElegido = verificado;
    c.efectos.marcas.push('agenda:servicio_nombrado_por_ella');
  }
  return Boolean(servicioElegido(c.estado));
}

/**
 * ¿alguno de sus mensajes (este turno o los anteriores en claro) nombra este servicio del catálogo del CRM? Con
 * el nombre del CRM (H09: nada de `conocimiento/`): las palabras de lo que va antes de «con» (y lo que va entre paréntesis)
 * están todas en lo que escribió: «plan personalizado», «rellenos de labios» (Labios con plan base). Lo que solo dice lo
 * que quiere mejorar («algo para mejorar mis ventas») no lo nombra: no hay sinónimos.
 */
function loNombroElla(c: ContextoHerramientas, servicio: string): boolean {
  const palabras = palabrasDelNombre(servicio);
  if (!palabras.length) return false;
  const suyos = [...c.mensajesEnClaro, ...(c.mensajesAnteriores ?? []).map((m) => m.texto)].map((t) => ` ${normalizar(t).replace(/[^a-z0-9ñ]+/g, ' ')} `);
  return suyos.some((t) => palabras.every((p) => t.includes(` ${p} `)));
}
const SIN_PESO = new Set(['de', 'del', 'la', 'el', 'las', 'los', 'y', 'e', 'en', 'para', 'por', 'a', 'al', 'o', 'u']);
/** Las palabras que la nombran: lo de antes de «con», más lo de entre paréntesis («tercio superior»). Normalizadas. */
export function palabrasDelNombre(nombre: string): string[] {
  const n = normalizar(nombre);
  const parentesis = [...n.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]).join(' ');
  const cabeza = n.replace(/\([^)]*\)/g, ' ').split(/\s+con\s+/)[0] ?? '';
  return `${cabeza} ${parentesis}`.replace(/[^a-z0-9ñ]+/g, ' ').split(' ').filter((p) => p.length > 1 && !SIN_PESO.has(p));
}

/** La respuesta al modelo cuando el servicio es del catálogo pero ella no lo eligió: las opciones, y que elija ella. */
async function faltaLaEleccion(c: ContextoHerramientas, accion: 'apartar' | 'pasar'): Promise<string> {
  const opciones = await opcionesDelCatalogo(c, null);
  c.efectos.marcas.push('agenda:servicio_sin_eleccion');
  return json({
    ok: false,
    motivo: accion === 'apartar' ? 'ella no ha elegido ni confirmado el servicio: no se aparta' : 'ella no ha elegido ni confirmado el servicio: no se pasa a agendar',
    faltan: ['servicio'],
    ...(opciones.length ? { opcionesDelCatalogo: opciones } : {}),
    nota: notaEligeElla(),
  });
}

async function apartarHorario(opcion: number, c: ContextoHerramientas, propuesto: string | null = null, eligioElla = false): Promise<string> {
  // (simulador): con un síntoma o una complicación suya (un hecho del turno o de antes), no se agenda una asesoría pagada.
  if (c.sintoma || (c.estado.sintomaEnTurno !== null && c.estado.sintomaEnTurno !== undefined)) {
    return json({ ok: false, motivo: 'contó un síntoma o una complicación suya: no se le aparta una asesoría por eso. Es del área especializada: pasar_a_asesora con motivo sensible y una nota; sigue acompañándola, sin venderle' });
  }
  // R6 (H4): solo se elige entre los horarios que ella YA VIO en un mensaje anterior (un hecho: los que ver_horarios ofrece
  // en este mismo turno todavía no se le han mostrado). La opción la dice el modelo, que es quien entiende lo que ella eligió
  // («ese me sirve», «el del jueves», «la de las 9 no más»); antes una regex podía contradecirlo (fila 63 de la auditoría).
  // R18 (batería 01): una cita ya confirmada en la agenda del negocio no la mueve el agente (apartar otra y liberar esa
  // dejaría al negocio sin saberlo): el cambio lo hace el equipo.
  // con el CRM que sabe moverla, la cita confirmada se mueve por aquí (la anterior se suelta solo si la nueva
  // quedó); si no, como antes. En «IA aparta, asesora confirma», la que una persona confirmó desde el panel también cuenta.
  await sincronizarConfirmada(c);
  if (c.estado.confirmada && c.estado.reserva) {
    if (c.crm.agendaIaReagendar && c.crm.agendaIaApartar) return reagendarCita(opcion, c);
    return json({ ok: false, motivo: 'su cita ya está confirmada en la agenda del negocio: cambiarla lo hace el equipo. pasar_a_asesora con motivo cambio_cita y en el resumen el día u horario que quiere; no le apartes otro cupo ni digas que quedó cambiada' });
  }
  const vistas = c.ofrecidasVistas ?? c.estado.ofrecidas;
  if (!vistas.length) {
    return json({ ok: false, motivo: 'ella todavía no ha visto ningún horario: muéstrale los horarios (ver_horarios) y que elija ella' });
  }
  const opciones = vistas.map((o) => ({ opcion: o.opcion, cuando: cuandoHumano(o.inicio, c.ahora) }));
  const elegida = vistas.find((o) => o.opcion === opcion);
  if (!elegida) return json({ ok: false, motivo: 'esa opción no está entre los horarios que ella vio', opciones });
  // (Datos para agendar): sin los datos obligatorios no se aparta. Es un hecho
  // del registro (lo que registrar_datos aceptó), no del lenguaje.
  const deElla = paraLaBeneficiario(c);
  // el servicio de interés, verificado contra el catálogo (con los datos obligatorios).
  if (c.exigirDatos !== false) await verificarServicioDelCatalogo(c, propuesto);
  else if (propuesto && !esAsesoriaSola(propuesto)) c.estado.servicio = propuesto;
  const faltanDatos = c.exigirDatos === false ? [] : faltanConElCrm(faltanDatosParaAgendar(datosDeLaAtendida(c), c.estado, { catalogo: true }), (deElla ? c.fichaFaltanBeneficiario : c.fichaFaltan)?.apartar ?? []);
  if (faltanDatos.some((f) => f.campo === 'servicio')) return faltaElServicio(c, propuesto, faltanDatos, 'apartar');
  // Evidencia v2 (caso 3): solo se aparta con el servicio que ELLA eligió o confirmó (lo declara el modelo).
  if (c.exigirDatos !== false && !eleccionDeElla(c, eligioElla, propuesto)) return faltaLaEleccion(c, 'apartar');
  if (faltanDatos.length) {
    return json({
      ok: false,
      motivo: deElla ? `faltan datos de su ${c.estado.beneficiario!.relacion} (la persona que se atiende) para apartar` : 'faltan datos para apartar',
      faltan: faltanDatos.map((f) => f.campo),
      nota: `Para apartar ese cupo necesitas antes: ${explicarFaltantes(faltanDatos)}. Pídeselos con amabilidad (regístralos con registrar_datos en cuanto los diga); el cupo NO queda apartado todavía: no digas que lo está.`,
    });
  }
  if (!cupoHabil(elegida.inicio, c.ahora, c.ventanas)) return json({ ok: false, motivo: 'ese horario ya no es hábil (pasó o no hay atención ese día): ofrécele otros con ver_horarios', opciones });
  if (c.estado.reserva && mismoInstante(c.estado.reserva.inicio, elegida.inicio)) return json({ ok: true, apartado: cuandoHumano(elegida.inicio, c.ahora), nota: 'ya estaba apartado' });
  if (!c.crm.agendaIaApartar) return json({ ok: false, motivo: 'la agenda no está disponible' });
  const persona = c.contexto.persona;
  let ap: RespuestaApartarAgendaIa;
  try {
    ap = await c.crm.agendaIaApartar({
      inicio: elegida.inicio,
      conversacionId: c.conversacionId,
      servicio: c.estado.servicio,
      idempotencia: claveApartar(c.conversacionId, elegida.inicio, c.estado.intentos + 1),
      leadId: persona.tipo === 'lead' ? persona.id : null,
      clienteId: persona.tipo === 'cliente' ? persona.id : null,
      // la reserva queda a nombre del beneficiario (de esta misma conversación).
      ...(deElla && c.estado.beneficiario!.id !== 'simulada' ? { beneficiarioId: c.estado.beneficiario!.id } : {}),
    });
  } catch (error) {
    const d = detalleDel422(error);
    // Regla: el CRM no reconoce el servicio como uno activo del catálogo. Deja de contar como verificado
    // y el modelo asesora para definirlo con ella; el cupo NO quedó apartado.
    if (d && d.campo === 'servicioInteres') {
      c.estado.servicioCatalogo = null;
      c.efectos.marcas.push('agenda:crm_rechaza_servicio');
      const opciones = await opcionesDelCatalogo(c, null);
      return json({ ok: false, motivo: `el CRM no deja apartar: ${d.mensaje}`, campo: d.campo, faltan: ['servicio'], ...(opciones.length ? { opcionesDelCatalogo: opciones } : {}), nota: NOTA_SERVICIO_DEL_CATALOGO });
    }
    if (d) return json({ ok: false, motivo: `el CRM no deja apartar: ${d.mensaje}`, campo: d.campo, nota: 'Explícale con amabilidad lo que dice el CRM; el cupo NO quedó apartado.' });
    return json({ ok: false, motivo: 'la agenda no responde ahora: díselo y ofrécele intentar en un momento' });
  }
  c.estado.intentos += 1;
  if (cupoApartado(ap) && ap.ok) {
    const anterior = c.estado.reserva;
    const anteriorConElEquipo = anterior !== null && cupoConElEquipo(anterior.id, c);
    // La regla del abono del negocio: esta cita pide un abono antes de confirmarse (lo valida una persona en Pagos).
    c.estado.reserva = { id: ap.reservaId, inicio: ap.inicio, ...(ap.abono ? { abonoCop: ap.abono.montoCop } : {}) };
    // El horario cambió: el resumen anterior ya no vale, y si la cita ya se había pasado a una asesora, se vuelve a pasar.
    c.estado.resumen = null;
    c.estado.entregadaAAsesora = false;
    c.efectos.apartadaEsteTurno = ap.inicio;
    const b = deInstante(ap.inicio);
    // Con el cupo, el día, la hora y el servicio (el nombre exacto del catálogo) quedan en la ficha de quien se atiende.
    if (b) {
      await escribirEnLaFicha(
        c,
        [
          { campo: 'diaPreferido', valor: b.fecha },
          { campo: 'horaPreferida', valor: `${String(Math.floor(b.minutos / 60)).padStart(2, '0')}:${String(b.minutos % 60).padStart(2, '0')}` },
          ...(c.estado.servicio ? [{ campo: 'servicioInteres', valor: c.estado.servicio }] : []),
        ],
        deElla,
      );
    }
    if (anterior && anterior.id !== ap.reservaId) {
      const antes = c.efectos.liberadas.length;
      await liberar(anterior.id, c);
      // El equipo tenía el cupo anterior para confirmarlo: que sepa que ya no vale (el nuevo le llega con su propia nota).
      if (anteriorConElEquipo && c.efectos.liberadas.length > antes) {
        avisarCupoLiberado(`el cliente cambió de horario: el cupo ${contraerDeEl(`de ${cuandoHumano(anterior.inicio, c.ahora)}`)} quedó liberado en la Agenda de la IA. NO lo confirmes.`, c);
      }
    }
    const faltan = Object.entries(estadoDeLosDatos(datosDeLaAtendida(c), [])).filter(([, v]) => v !== 'tiene').map(([k]) => k);
    // (batería sobre f58a7706, caso fijo 4 y 25: «Todo quedó listo» y la cita se quedaba con la IA, sin pasar al equipo;
    // 04 R5: «¿te confirmo la cita?», que no puede hacer): en producción la IA aparta y el negocio confirma. Ella eligió
    // ese cupo y sus datos están completos (hechos del registro): la cita pasa al equipo en el mismo paso, sin esperar otro «sí».
    if (!c.iaConfirma && !faltan.length && c.exigirDatos !== false) {
      const entrega = JSON.parse(await confirmarCita(c)) as Record<string, unknown>;
      if (entrega['ok'] === true) return json({ ok: true, apartado: cuandoHumano(ap.inicio, c.ahora), ...(anterior ? { liberadoElAnterior: true } : {}), pasaAlEquipo: true, nota: entrega['nota'] });
    }
    return json({
      ok: true,
      apartado: cuandoHumano(ap.inicio, c.ahora),
      ...(anterior ? { liberadoElAnterior: true } : {}),
      datosQueFaltan: faltan,
      ...(ap.abono ? { abonoPendiente: pesosAgendaIa(ap.abono.montoCop), nota: 'Esta cita pide un abono antes de confirmarse: cuando tengas sus datos, confirmar_cita te da el mensaje para pedirlo. No digas que quedó confirmada.' } : {}),
    });
  }
  if (!ap.ok && (ap.escalarAPersona || ap.motivo === 'menos_de_margen')) {
    // Tan pronto no se aparta por aquí (regla del CRM): se le dice y se le ofrecen otros; queda una nota para el equipo.
    c.efectos.notas.push({ tipo: 'peticion', motivo: MOTIVO_AGENDA_MENOS_2H, resumen: `pidió ${cuandoHumano(elegida.inicio, c.ahora)}, a menos del margen para apartarlo por el chat.` });
    return json({ ok: false, motivo: TEXTO_MOTIVO_AGENDA_IA.menos_de_margen, nota: 'Dile que ese horario está muy cerca para apartarlo por aquí y ofrécele los siguientes (ver_horarios). Quedó una nota para el equipo; no le prometas contacto.' });
  }
  const alternativas = ap.ok ? [] : tresOpciones(ap.alternativas);
  if (alternativas.length) {
    c.estado.ofrecidas = alternativas.map((f, i) => ({ opcion: i + 1, inicio: f.inicio }));
    c.efectos.ofrecidasEsteTurno = alternativas.map((f) => f.inicio);
  }
  return json({
    ok: false,
    motivo: ap.ok ? 'ese espacio ya no está disponible' : TEXTO_MOTIVO_AGENDA_IA[ap.motivo],
    opciones: c.estado.ofrecidas.map((o) => ({ opcion: o.opcion, cuando: cuandoHumano(o.inicio, c.ahora) })),
  });
}

/**
 * liberar el cupo apartado (ella lo cancela). Una cita ya confirmada no la cancela el agente: la cancela el equipo.
 * Solo con la respuesta del CRM queda liberado; si no responde, se dice que no se pudo (nunca «quedó cancelado»).
 */
async function liberarHorario(c: ContextoHerramientas): Promise<string> {
  await sincronizarConfirmada(c);
  const reserva = c.estado.reserva;
  // una cita confirmada se cancela por aquí si el CRM sabe hacerlo; si no, el equipo.
  if (c.estado.confirmada) {
    if (reserva && c.crm.agendaIaCancelar) return cancelarConfirmada(c);
    return json({ ok: false, motivo: 'la cita ya está confirmada: cancelarla lo hace el equipo. Pásale el pedido con pasar_a_asesora (motivo cambio_cita) y no digas que quedó cancelada' });
  }
  if (!reserva) return json({ ok: false, motivo: 'no tiene ningún cupo apartado' });
  if (!c.crm.agendaIaLiberar) return json({ ok: false, motivo: 'la agenda no está disponible: no digas que quedó cancelado' });
  const antes = c.efectos.liberadas.length;
  await liberar(reserva.id, c);
  if (c.efectos.liberadas.length === antes) return json({ ok: false, motivo: 'la agenda no respondió: el cupo sigue apartado; no digas que quedó cancelado' });
  const cuando = cuandoHumano(reserva.inicio, c.ahora);
  const conElEquipo = cupoConElEquipo(reserva.id, c);
  c.estado.reserva = null;
  c.estado.resumen = null;
  c.estado.entregadaAAsesora = false;
  c.efectos.marcas.push(FLAG_LIBERADA_POR_ELLA);
  if (conElEquipo) avisarCupoLiberado(`el cliente canceló la cita del ${cuando}: el cupo quedó liberado en la Agenda de la IA. NO la confirmes (la nota anterior de confirmarla ya no vale).`, c);
  return json({ ok: true, liberado: cuando, ...(conElEquipo ? { equipoAvisado: true } : {}), nota: 'El cupo quedó liberado. Si quiere otro, ver_horarios.' });
}

//************************************************//
//**** la cita que ya tiene ****//
//************************************************//

/** quien escribe, para el CRM (la conversación y su lead o su cliente del contexto). Pura. */
function duenaDeLaCita(c: Pick<ContextoHerramientas, 'conversacionId' | 'contexto'>): { conversacionId: string; leadId: string | null; clienteId: string | null } {
  const p = c.contexto.persona;
  return { conversacionId: c.conversacionId, leadId: p.tipo === 'lead' ? p.id : null, clienteId: p.tipo === 'cliente' ? p.id : null };
}

/** por qué una cita no se cambia por aquí, en palabras para el modelo (no para ella tal cual). */
const TEXTO_CITA_NO_GESTIONABLE: Readonly<Record<MotivoCitaNoGestionableAgendaIa, string>> = {
  dentro_del_margen: 'es muy pronto para cambiarla por aquí: lo hace el equipo',
};

/** por qué el CRM no la canceló ni la movió (para el modelo). */
const TEXTO_NO_CAMBIADA: Readonly<Record<MotivoNoCambiadaAgendaIa, string>> = {
  agenda_apagada: 'la agenda no está disponible por aquí',
  no_encontrada: 'no se encontró esa cita',
  otra_persona: 'esa cita no es de esta conversación',
  no_confirmada: 'esa cita no está confirmada',
  pasado: 'esa cita ya pasó o ya empezó',
  dentro_del_margen: 'falta muy poco para la cita: un cambio tan cerca lo hace el equipo',
  nueva_no_apartada: 'la hora nueva ya no estaba apartada',
  horario_ocupado: 'la hora nueva se acaba de ocupar',
};

/**
 * en «IA aparta, asesora confirma» (en producción) la reserva que el equipo confirmó desde el panel no se ve
 * en el ESTADO como confirmada. Si el cupo ya se le pasó al equipo, se pregunta al CRM (una llamada). Nunca lanza.
 */
async function sincronizarConfirmada(c: ContextoHerramientas): Promise<void> {
  if (c.estado.confirmada || !c.estado.reserva || !c.estado.entregadaAAsesora || !c.crm.agendaIaCitas || c.simulado) return;
  try {
    const r = await c.crm.agendaIaCitas(duenaDeLaCita(c));
    if (r.citas.some((x) => x.reservaId === c.estado.reserva!.id)) c.estado.confirmada = true;
  } catch {
    // Sin respuesta, vale lo que dice el ESTADO.
  }
}

/**
 * (B): la frase que se suma a «no hay cupo» cuando el negocio encendió la lista de espera; vacía si está apagada o no se
 * pudo saber (entonces no se ofrece). Nunca lanza.
 */
async function ofertaListaEspera(c: ContextoHerramientas): Promise<string> {
  const crm = c.crm as CrmAgendaCerebro;
  if (!crm.listaEsperaActiva || !crm.listaEsperaAnotar) return '';
  try {
    return (c.listaEsperaActiva ?? (await crm.listaEsperaActiva()))
      ? ' Puedes ofrecerle anotarla en la lista de espera para que se le avise si se libera un cupo (pregúntale si quiere; solo si dice que sí, anotar_lista_espera con aceptaElla true), sin prometer que se libere ni cuándo.'
      : '';
  } catch {
    return '';
  }
}

/** (B): anotar_lista_espera. Solo con su aceptación y con la lista encendida en el CRM. */
async function anotarListaEspera(a: Record<string, unknown>, texto: (k: string) => string, c: ContextoHerramientas): Promise<string> {
  const crm = c.crm as CrmAgendaCerebro;
  if (a['aceptaElla'] !== true) return json({ ok: false, nota: 'Primero pregúntale si quiere que la anotes en la lista de espera; solo con su sí vuelve a llamar esta herramienta.' });
  if (!crm.listaEsperaAnotar) return json({ ok: false, nota: 'La lista de espera no está disponible por aquí: no se la ofrezcas.' });
  const dia = texto('dia');
  const franja = texto('franja');
  const servicio = texto('servicio') || c.estado.servicio || null;
  try {
    const r = await crm.listaEsperaAnotar({
      conversacionId: c.conversacionId,
      servicio,
      profesional: texto('profesional') || null,
      dia: /^\d{4}-\d{2}-\d{2}$/.test(dia) ? dia : null,
      franja: franja === 'manana' || franja === 'tarde' || franja === 'cualquiera' ? franja : null,
      ...(c.personaPromociones ? (c.personaPromociones.tipo === 'lead' ? { leadId: c.personaPromociones.id } : { clienteId: c.personaPromociones.id }) : {}),
    });
    if (r.estado === 'apagada') return json({ ok: false, nota: 'La lista de espera no está disponible: dile que lo dejas anotado para el equipo (anotar_para_equipo), sin prometer contacto.' });
    c.efectos.marcas.push('agenda:lista_espera');
    return json({ ok: true, estado: r.estado, nota: 'Quedó en la lista de espera. Díselo en una frase, sin prometer que se libere un cupo ni cuándo, y sigue atendiéndola.' });
  } catch {
    return json({ ok: false, nota: 'Ahora no se pudo anotar: dile que lo dejas anotado para el equipo (anotar_para_equipo), sin prometer contacto.' });
  }
}

/** ver_mi_cita. Si hay UNA que se puede cambiar por aquí, queda como su cita del ESTADO (para cancelarla o moverla). */
async function verMiCita(c: ContextoHerramientas): Promise<string> {
  const alEquipo = 'pasar_a_asesora con motivo cambio_cita y en el resumen lo que pide (qué cita y qué quiere hacer), sin datos personales';
  if (!c.crm.agendaIaCitas) return json({ citas: [], nota: `Por aquí no se pueden consultar sus citas. Si pregunta por una cita que ya tiene o quiere cambiarla: ${alEquipo}.` });
  let r;
  try {
    r = await c.crm.agendaIaCitas(duenaDeLaCita(c));
  } catch {
    return json({ citas: [], nota: `La agenda no responde ahora. Si quiere consultar o cambiar una cita: ${alEquipo}; no le digas que no tiene cita.` });
  }
  c.efectos.fuentes.push('citas:crm');
  if (!r.activa) return json({ citas: [], nota: `La agenda no está disponible por aquí. Si quiere consultar o cambiar una cita: ${alEquipo}.` });
  const citas = r.citas.map((x, i) => ({
    cita: i + 1,
    cuando: cuandoHumano(x.inicio, c.ahora),
    ...(x.profesional ? { con: x.profesional } : {}),
    ...(x.servicio ? { para: x.servicio } : {}),
    sePuedeCambiarPorAqui: x.gestionable,
    ...(x.gestionable || !x.motivoNoGestionable ? {} : { porQueNo: TEXTO_CITA_NO_GESTIONABLE[x.motivoNoGestionable] }),
  }));
  const gestionables = r.citas.filter((x) => x.gestionable && x.reservaId);
  // Una sola que se puede cambiar: es «su cita» para liberar_horario y apartar_horario. Un cupo apartado sin confirmar no se pisa.
  const unica = gestionables.length === 1 ? gestionables[0]! : null;
  if (unica && (!c.estado.reserva || c.estado.confirmada || c.estado.reserva.id === unica.reservaId)) {
    c.estado.reserva = { id: unica.reservaId!, inicio: unica.inicio };
    c.estado.confirmada = true;
    // El servicio de esa cita (el nombre del catálogo que guardó la reserva): para moverla no se vuelve a preguntar.
    if (unica.servicio && !c.estado.servicioCatalogo) {
      c.estado.servicio = unica.servicio;
      c.estado.servicioCatalogo = unica.servicio;
    }
  }
  if (!citas.length) return json({ citas, nota: `No aparece ninguna cita vigente suya por aquí. Si dice que tiene una: ${alEquipo}, sin decirle que no existe.` });
  const varias = gestionables.length > 1 ? ' Tiene varias que se pueden cambiar: si quiere cambiar o cancelar una, pasar_a_asesora con motivo cambio_cita diciendo cuál.' : '';
  return json({
    citas,
    nota: `Dile la(s) que tiene con su día y hora (y con quién, si viene), sin inventar nada más. Para cancelar la que se puede cambiar por aquí: liberar_horario; para moverla: ver_horarios y apartar_horario con la que ella elija (su cita sigue igual hasta que la nueva quede). Las que no se pueden cambiar por aquí: ${alEquipo}.${varias}`,
  });
}

/** liberar_horario con una cita CONFIRMADA: la cancela el CRM. Si no se puede, al equipo. */
async function cancelarConfirmada(c: ContextoHerramientas): Promise<string> {
  const reserva = c.estado.reserva!;
  const cuando = cuandoHumano(reserva.inicio, c.ahora);
  let r;
  try {
    r = await c.crm.agendaIaCancelar!({ reservaId: reserva.id, ...duenaDeLaCita(c) });
  } catch {
    return json({ ok: false, motivo: `la agenda no respondió: la cita del ${cuando} sigue confirmada. pasar_a_asesora con motivo cambio_cita y en el resumen que quiere cancelarla; no digas que quedó cancelada` });
  }
  if (!r.ok) {
    c.efectos.marcas.push(`agenda_ia:cancelar=${r.motivo}`);
    return json({ ok: false, motivo: `${TEXTO_NO_CAMBIADA[r.motivo]}: la cita del ${cuando} sigue confirmada. pasar_a_asesora con motivo cambio_cita y en el resumen que quiere cancelarla; no digas que quedó cancelada` });
  }
  c.estado.reserva = null;
  c.estado.confirmada = false;
  c.estado.resumen = null;
  c.estado.entregadaAAsesora = false;
  c.efectos.liberadas.push(reserva.id);
  c.efectos.marcas.push(FLAG_LIBERADA_POR_ELLA, 'agenda_ia:cancelada_por_ella');
  c.efectos.notas.push({
    tipo: 'cita',
    motivo: MOTIVO_CUPO_LIBERADO,
    resumen: `el cliente canceló por el chat su cita del ${cuando}: quedó cancelada en la Agenda de la IA.`,
  });
  return json({ ok: true, cancelada: cuando, nota: 'Su cita quedó cancelada: díselo así. Si quiere otra, ver_horarios.' });
}

/**
 * apartar_horario con una cita CONFIRMADA: aparta la hora nueva y pide al CRM moverla (la anterior se suelta solo si la nueva quedó). Su cita sigue igual si el cambio no se completa. Los datos ya se dieron
 * al confirmarla: no se vuelven a pedir.
 */
async function reagendarCita(opcion: number, c: ContextoHerramientas): Promise<string> {
  const anterior = c.estado.reserva!;
  const antes = cuandoHumano(anterior.inicio, c.ahora);
  const vistas = c.ofrecidasVistas ?? c.estado.ofrecidas;
  if (!vistas.length) return json({ ok: false, motivo: 'para moverla, primero muéstrale los horarios (ver_horarios) y que elija ella' });
  const opciones = vistas.map((o) => ({ opcion: o.opcion, cuando: cuandoHumano(o.inicio, c.ahora) }));
  const elegida = vistas.find((o) => o.opcion === opcion);
  if (!elegida) return json({ ok: false, motivo: 'esa opción no está entre los horarios que ella vio', opciones });
  if (mismoInstante(anterior.inicio, elegida.inicio)) return json({ ok: true, nota: `Esa es la hora que ya tiene (${antes}): no hay nada que mover.` });
  if (!cupoHabil(elegida.inicio, c.ahora, c.ventanas)) return json({ ok: false, motivo: 'ese horario ya no es hábil (pasó o no hay atención ese día): ofrécele otros con ver_horarios', opciones });
  const duena = duenaDeLaCita(c);
  let ap: RespuestaApartarAgendaIa;
  try {
    ap = await c.crm.agendaIaApartar!({
      inicio: elegida.inicio,
      conversacionId: c.conversacionId,
      servicio: c.estado.servicioCatalogo ?? c.estado.servicio,
      idempotencia: claveApartar(c.conversacionId, elegida.inicio, c.estado.intentos + 1),
      leadId: duena.leadId,
      clienteId: duena.clienteId,
    });
  } catch (error) {
    const d = detalleDel422(error);
    return json({ ok: false, motivo: d ? `el CRM no deja apartar la hora nueva: ${d.mensaje}` : 'la agenda no responde ahora', nota: `Su cita del ${antes} sigue como estaba; no digas que quedó movida. ${d ? 'pasar_a_asesora con motivo cambio_cita y en el resumen la hora a la que la quiere mover.' : 'Ofrécele intentar en un momento.'}` });
  }
  c.estado.intentos += 1;
  if (!ap.ok) {
    const alternativas = tresOpciones(ap.alternativas);
    if (alternativas.length) {
      c.estado.ofrecidas = alternativas.map((f, i) => ({ opcion: i + 1, inicio: f.inicio }));
      c.efectos.ofrecidasEsteTurno = alternativas.map((f) => f.inicio);
    }
    return json({ ok: false, motivo: `${TEXTO_MOTIVO_AGENDA_IA[ap.motivo]}; su cita del ${antes} sigue como estaba`, opciones: c.estado.ofrecidas.map((o) => ({ opcion: o.opcion, cuando: cuandoHumano(o.inicio, c.ahora) })) });
  }
  let r;
  try {
    r = await c.crm.agendaIaReagendar!({ reservaId: anterior.id, nuevaReservaId: ap.reservaId, ...duena });
  } catch {
    await liberar(ap.reservaId, c);
    return json({ ok: false, motivo: 'la agenda no respondió', nota: `Su cita del ${antes} sigue como estaba; no digas que quedó movida. Ofrécele intentar en un momento o pasar_a_asesora con motivo cambio_cita.` });
  }
  if (!r.ok) {
    // La nueva no se queda apartada (soltarla otra vez no cambia nada).
    await liberar(ap.reservaId, c);
    c.efectos.marcas.push(`agenda_ia:reagendar=${r.motivo}`);
    const alternativas = tresOpciones(r.alternativas);
    if (r.motivo === 'horario_ocupado' && alternativas.length) {
      c.estado.ofrecidas = alternativas.map((f, i) => ({ opcion: i + 1, inicio: f.inicio }));
      c.efectos.ofrecidasEsteTurno = alternativas.map((f) => f.inicio);
      return json({ ok: false, motivo: `esa hora se acaba de ocupar; su cita del ${antes} sigue como estaba`, opciones: c.estado.ofrecidas.map((o) => ({ opcion: o.opcion, cuando: cuandoHumano(o.inicio, c.ahora) })) });
    }
    return json({ ok: false, motivo: `${TEXTO_NO_CAMBIADA[r.motivo]}: su cita del ${antes} sigue como estaba`, nota: 'pasar_a_asesora con motivo cambio_cita y en el resumen la hora a la que la quiere mover; no digas que quedó movida' });
  }
  const despues = cuandoHumano(r.inicio, c.ahora);
  c.estado.reserva = { id: r.reservaId, inicio: r.inicio };
  c.estado.confirmada = true;
  c.estado.resumen = null;
  c.efectos.apartadaEsteTurno = r.inicio;
  c.efectos.confirmadaEsteTurno = r.inicio;
  c.efectos.liberadas.push(anterior.id);
  c.efectos.marcas.push('agenda_ia:reagendada');
  c.efectos.notas.push({
    tipo: 'cita',
    motivo: MOTIVO_CUPO_LIBERADO,
    resumen: `el cliente movió por el chat su cita del ${antes} al ${despues} (Agenda de la IA).`,
  });
  return json({ ok: true, movida: despues, antes, nota: `Dile que su cita quedó movida al ${despues} y que la del ${antes} quedó cancelada.` });
}

/**
 * Medido en producción (conversación 3462): ¿el equipo ya tiene una nota de este cupo para confirmarlo? Sí si la
 * cita se le pasó (`entregadaAAsesora`) o si un traspaso salió con este cupo apartado (`reservaConElEquipo`). Pura.
 */
function cupoConElEquipo(reservaId: string, c: Pick<ContextoHerramientas, 'estado'>): boolean {
  return c.estado.entregadaAAsesora === true || (c.estado.reservaConElEquipo ?? null) === reservaId;
}

/** La nota al equipo de que el cupo que tenía para confirmar quedó liberado, y la marca que ajusta la etiqueta. */
function avisarCupoLiberado(resumen: string, c: ContextoHerramientas): void {
  c.estado.reservaConElEquipo = null;
  c.efectos.marcas.push(FLAG_LIBERADA_TRAS_ENTREGA);
  c.efectos.notas.push({ tipo: 'cita', motivo: MOTIVO_CUPO_LIBERADO, resumen });
}

async function liberar(reservaId: string, c: ContextoHerramientas): Promise<void> {
  try {
    await c.crm.agendaIaLiberar?.({ reservaId });
    c.efectos.liberadas.push(reservaId);
  } catch {
    // La reserva caduca sola (CADUCIDAD_RESERVA_HORAS); la nota lo dice si el turno pasa a una persona.
  }
}

const CAMPOS_DATOS = ['nombres', 'apellidos', 'tipoDocumento', 'numeroDocumento', 'edad', 'fechaNacimiento'] as const;
/** Los tipos de documento que registrar_datos acepta (el modelo decide cuál: «cc», «cédula» = CC). */
const TIPOS_DOCUMENTO_REGISTRO: readonly TipoDocumento[] = ['CC', 'CE', 'PA', 'PPT', 'TI', 'RC'];

/** Los campos de su ficha que no son datos para agendar (formulario de Meta). */
const CAMPOS_EXTRA_FICHA = ['correo', 'ciudad', 'direccion'] as const;
const FORMA_CORREO = /^[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.[\p{L}]{2,}$/u;

/**
 * Formulario de Meta: el correo, la ciudad y la dirección que el modelo pasó a registrar_datos, comprobados
 * como los demás datos: el valor real detrás de su marcador, escrito por ELLA en la conversación y con su forma. Solo llena
 * lo que su ficha no tiene; con `corrige`, cambia lo que puso ella o la IA, nunca lo que puso una persona del equipo. Lo
 * que no pasa va a `rechazados` con su motivo. Pura salvo `rechazados`.
 */
function extrasDeLaFicha(argumentos: Record<string, unknown>, c: ContextoHerramientas, rechazados: { campo: string; motivo: string }[], suyos: readonly string[]): { campo: string; valor: string }[] {
  const salida: { campo: string; valor: string }[] = [];
  const planos = suyos.map((t) => normalizar(t).replace(/\s+/g, ' '));
  for (const campo of CAMPOS_EXTRA_FICHA) {
    const crudo = valorDelMarcador(argumentos[campo], c.marcadoresEnClaro);
    if (typeof crudo !== 'string' || !crudo.trim()) continue;
    const v = crudo.replace(/\s+/g, ' ').trim().slice(0, 120);
    if (/\[[A-Z]+(?:_\d+)?\]/.test(v)) {
      rechazados.push({ campo, motivo: 'es un marcador que no corresponde a un dato suyo: usa el de lo que ella escribió' });
      continue;
    }
    const forma = campo === 'correo' ? FORMA_CORREO.test(v) : campo === 'ciudad' ? /^[\p{L}\p{M} .'-]{2,60}$/u.test(v) : v.length >= 5;
    if (!forma) {
      rechazados.push({ campo, motivo: campo === 'correo' ? 'no es un correo' : campo === 'ciudad' ? 'no es el nombre de una ciudad' : 'no es una dirección' });
      continue;
    }
    if (!planos.some((t) => t.includes(normalizar(v)))) {
      rechazados.push({ campo, motivo: 'no está escrito así por ella en la conversación' });
      continue;
    }
    const actual = c.fichaCampos?.[campo];
    if (actual && normalizar(actual.valor) === normalizar(v)) continue;
    if (actual && (argumentos['corrige'] !== true || actual.fuente === 'equipo')) {
      rechazados.push({ campo, motivo: actual.fuente === 'equipo' ? 'ya está en su ficha (lo puso el equipo): no se cambia' : 'ya está en su ficha: solo se cambia si ella lo corrige (corrige)' });
      continue;
    }
    salida.push({ campo, valor: campo === 'correo' ? v.toLowerCase() : v });
  }
  return salida;
}

async function registrarDatos(argumentos: Record<string, unknown>, c: ContextoHerramientas): Promise<string> {
  // R6 (H8): con la seudonimización encendida, el modelo pasa el marcador («[DOC_1]») y el código pone el valor real.
  const a: Record<string, unknown> = { ...argumentos, numeroDocumento: valorDelMarcador(argumentos['numeroDocumento'], c.marcadoresEnClaro) };
  if (argumentos['numeroDocumento'] === undefined) delete a['numeroDocumento'];
  // la fecha de nacimiento también llega con su marcador («[FECHA_1]»): el código pone la fecha real, en AAAA-MM-DD.
  const fechaReal = valorDelMarcador(argumentos['fechaNacimiento'], c.marcadoresEnClaro);
  // Formulario de Meta: «Date of birth: 03/21/1990» va mes/día/año (`fechaDeNacimientoIso`).
  const textosSuyos = [...(c.mensajesAnteriores ?? []).map((m) => m.texto), ...c.mensajesEnClaro];
  if (typeof fechaReal === 'string' && fechaReal !== argumentos['fechaNacimiento']) a['fechaNacimiento'] = fechaDeNacimientoIso(fechaReal, textosSuyos) ?? fechaReal;
  const rechazados: { campo: string; motivo: string }[] = [];
  const dados = CAMPOS_DATOS.filter((k) => a[k] !== undefined && a[k] !== null && a[k] !== '');
  // Formulario de Meta: el correo, la ciudad y la dirección van solo a su ficha (no son datos para agendar).
  const extras = extrasDeLaFicha(argumentos, c, rechazados, textosSuyos);
  if (!dados.length && !extras.length && !rechazados.length) return json({ ok: false, motivo: 'no diste ningún dato' });
  // 1. Un marcador que el código no puede resolver no es el dato (R10, F2). Que un nombre sea un insulto o un apodo lo
  //    decide el modelo (sus instrucciones), no una lista de palabras (fila 74 de la auditoría).
  const crudo: Record<string, unknown> = {};
  for (const k of dados) {
    const v = a[k];
    if (typeof v === 'string' && /\[[A-Z]+(?:_\d+)?\]/.test(v)) {
      rechazados.push({ campo: k, motivo: 'es un marcador, no el dato: usa lo que ella escribió (el documento, con su marcador de este turno) o pídeselo' });
      continue;
    }
    crudo[k] = v;
  }
  // 2. U1 (Fase U): el modelo extrae; el código solo comprueba que cada valor ESTÁ en lo que ella escribió (este
  //    turno o los anteriores en claro), sin reglas de contexto (`anclaje.ts`). El tipo de documento lo decide el modelo.
  const suyos = [...(c.mensajesAnteriores ?? []).map((m) => m.texto), ...c.mensajesEnClaro];
  const cadena = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : null);
  const leidos: DatosAgendaExtraidos = { nombres: null, apellidos: null, tipoDocumento: null, numeroDocumento: null, edad: null, fechaNacimiento: null, datosDe: 'incierto', eleccion: null, servicio: null, correccion: a['corrige'] === true, ambiguo: false };
  const noEscrito = (campo: string) => rechazados.push({ campo, motivo: 'no está escrito así por ella en la conversación' });
  for (const k of ['nombres', 'apellidos'] as const) {
    const v = cadena(crudo[k]);
    if (v === null) continue;
    // (la 5290: «Expresiones» de «expresiones de la cara»): una palabra de lo que busca no es su nombre aunque esté escrita.
    if (llevaPalabraDeServicio(v)) {
      rechazados.push({ campo: k, motivo: 'es una palabra de lo que ella busca (un servicio o una zona), no su nombre: no la llames así y, si no lo sabes, pregúntale su nombre' });
      continue;
    }
    if (nombreEscrito(v, suyos)) leidos[k] = v;
    else noEscrito(k);
  }
  const tipo = cadena(crudo['tipoDocumento'])?.toUpperCase().replace(/\./g, '') ?? null;
  if (tipo) leidos.tipoDocumento = (TIPOS_DOCUMENTO_REGISTRO as readonly string[]).includes(tipo) ? (tipo as TipoDocumento) : null;
  if (tipo && !leidos.tipoDocumento) rechazados.push({ campo: 'tipoDocumento', motivo: 'no es CC, CE, PA, PPT, TI ni RC' });
  // R10/C01: el campo lo llena el modelo y a veces trae el tipo pegado («CC 1032456789»). Para los tipos que son solo cifras
  // (todos menos el pasaporte) el número es su parte en cifras: es la forma del campo. El pasaporte conserva letras y cifras.
  const tipoVigente = leidos.tipoDocumento ?? c.datos?.tipoDocumento ?? null;
  const numeroCrudo = cadena(crudo['numeroDocumento']);
  const soloCifras = numeroCrudo?.replace(/\D/g, '') ?? '';
  const numero = numeroCrudo !== null && tipoVigente !== null && tipoVigente !== 'PA' && soloCifras.length >= 5 ? soloCifras : numeroCrudo;
  if (numero !== null) {
    if (documentoEscrito(numero, suyos)) leidos.numeroDocumento = numero;
    else noEscrito('numeroDocumento');
  }
  const fecha = cadena(crudo['fechaNacimiento']);
  if (fecha !== null) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(fecha) && fechaDeNacimientoEscrita(fecha, suyos)) leidos.fechaNacimiento = fecha;
    else noEscrito('fechaNacimiento');
  }
  const edad = typeof crudo['edad'] === 'number' ? crudo['edad'] : typeof crudo['edad'] === 'string' && /^\d{1,3}$/.test(crudo['edad'].trim()) ? Number(crudo['edad']) : null;
  if (crudo['edad'] !== undefined) {
    // La edad: el número escrito, o la que da la fecha de nacimiento escrita (la calcula `validarDatosAgenda`).
    if (edad !== null && Number.isInteger(edad) && edadEscrita(edad, suyos)) leidos.edad = edad;
    else if (!leidos.fechaNacimiento) noEscrito('edad');
  }
  // Para quién es la cita: lo dice el modelo («ella» o «otra_persona»); sin decirlo, como antes.
  if (a['paraQuien'] === 'otra_persona') leidos.datosDe = 'otra_persona';
  else if (a['paraQuien'] === 'ella') leidos.datosDe = 'ella';
  const hoy = enZonaNegocio(c.ahora).fecha;
  // 3. Las reglas duras: forma, longitud, celular o valor en pesos; y la unión con lo de antes. Sin el léxico
  //    de palabras que «nunca son un nombre» (`sinLexico`): eso lo juzga el modelo.
  const nuevos = validarDatosAgenda(leidos, hoy, { sinLexico: true });
  // con el beneficiario ya creada, el modelo dice de quién son los datos (un hecho que no se adivina).
  if (c.estado.beneficiario && c.estado.paraOtraPersona && a['paraQuien'] !== 'ella' && a['paraQuien'] !== 'otra_persona') {
    return json({ ok: false, motivo: `la cita es para su ${c.estado.beneficiario.relacion}: di paraQuien (ella u otra_persona) para saber de quién son estos datos` });
  }
  // Los datos de la persona para quien es la cita (adulta): a SU ficha, sin tocar los de quien escribe.
  if (leidos.datosDe === 'otra_persona') {
    // El correo, la ciudad y la dirección de otra persona no van a la ficha de quien escribe.
    extras.length = 0;
    const benef = await asegurarBeneficiario(c, typeof a['relacion'] === 'string' ? a['relacion'] : null);
    if (benef) return registrarDeLaBeneficiario(c, nuevos, rechazados, hoy);
  }
  const antes = c.datos;
  const unidos = fusionarDatosAgenda(antes, nuevos, hoy);
  for (const r of unidos.rechazados) {
    if (rechazados.some((x) => x.campo === r.campo)) continue;
    // (ficha que se actualiza): un dato que choca con uno guardado sin que ella diga que corrige no lo reemplaza; el
    // modelo le pregunta cuál es el correcto (un hecho del registro: los dos valores son distintos).
    rechazados.push(/sin corregirlo/.test(r.motivo) ? { campo: r.campo, motivo: 'choca con el dato que ya está guardado y ella no dijo que corrige: pregúntale cuál es el correcto y, si corrige, regístralo con corrige' } : r);
  }

  // Los datos de otra persona adulta (la cita es para la mamá, la hermana…): no se guardan; el traspaso necesita los de
  // quien escribe.
  if (unidos.datosDe === 'otra_persona') {
    c.estado.paraOtraPersona = true;
    c.datos = antes;
    c.efectos.marcas.push('agenda_ia:otra_persona');
    c.efectos.registros.push({ aceptados: [], rechazados: [...rechazados, { campo: 'datos', motivo: 'son de otra persona: no se registran' }], faltan: faltanParaTraspaso(antes) });
    return json({ ok: false, otraPersona: true, nota: 'La cita es para otra persona y su ficha no está disponible: no se aparta por aquí ni se guardan sus datos. Pide los datos de quien escribe (nombres, apellidos, documento y edad) y, con ellos, pasar_a_asesora, sin prometer que alguien la contactará.' });
  }
  const aceptados = CAMPOS_DATOS.filter((k) => unidos[k] !== null && unidos[k] !== (antes?.[k] ?? null));
  // la ficha del CRM, campo por campo (también las correcciones); lo que el CRM rechaza no queda y su mensaje va al
  // modelo para que se lo explique y se lo pida de nuevo.
  const delCrm = await escribirEnLaFicha(c, [...camposDeLaFicha(unidos, aceptados), ...extras]);
  if (delCrm) c.fichaCampos = { ...(c.fichaCampos ?? {}), ...delCrm.campos };
  const mensajesDelCrm: { campo: string; mensaje: string }[] = [];
  for (const r of delCrm?.rechazados ?? []) {
    if (extras.some((x) => x.campo === r.campo)) {
      rechazados.push({ campo: r.campo, motivo: `el CRM no lo acepta: ${r.mensaje}` });
      continue;
    }
    if (!(CAMPOS_DATOS as readonly string[]).includes(r.campo)) continue;
    (unidos as unknown as Record<string, unknown>)[r.campo] = antes?.[r.campo as (typeof CAMPOS_DATOS)[number]] ?? null;
    rechazados.push({ campo: r.campo, motivo: `el CRM no lo acepta: ${r.mensaje}` });
    mensajesDelCrm.push(r);
  }
  const escritosAhora = aceptados.filter((k) => !mensajesDelCrm.some((r) => r.campo === k));
  // lo que el código ya registró en este turno y el modelo repite con el mismo valor también quedó registrado.
  const yaCapturados = CAMPOS_DATOS.filter((k) => (c.capturados ?? []).includes(k) && dados.includes(k) && !escritosAhora.includes(k) && unidos[k] !== null && unidos[k] === (antes?.[k] ?? null));
  const aceptadosFinal = CAMPOS_DATOS.filter((k) => escritosAhora.includes(k) || yaCapturados.includes(k));
  c.datos = unidos;
  if (escritosAhora.length) c.estado.versionDatos += 1;
  c.estado.rechazados = rechazados;
  const faltan = Object.entries(estadoDeLosDatos(unidos, [])).filter(([, v]) => v !== 'tiene').map(([k]) => k);
  // Formulario de Meta: el correo, la ciudad y la dirección que quedaron en su ficha (o que quedarían, en «Probar»).
  const enLaFicha = extras.map((x) => x.campo).filter((k) => !rechazados.some((r) => r.campo === k));
  c.efectos.registros.push({ aceptados: [...aceptadosFinal, ...enLaFicha], rechazados, faltan });
  return json({
    ok: true,
    aceptados: [...aceptadosFinal, ...enLaFicha],
    rechazados,
    faltan,
    completos: datosParaLeer(unidos) && !partesQueFaltan(unidos).length,
    // Evidencia v2 (caso 10: «ya tengo tus datos completos» sin un servicio del catálogo): `completos` son sus datos
    // personales; para agendar también hace falta el servicio del catálogo.
    ...(servicioVerificado(c.estado) ? {} : { faltaParaAgendar: ['servicio'] }),
    ...(mensajesDelCrm.length
      ? { mensajesDelCrm, nota: 'Explícale con amabilidad lo que dice el CRM de cada dato rechazado y pídeselo de nuevo.' }
      : { nota: `${servicioVerificado(c.estado) ? 'Acúsale recibo de lo que registraste.' : 'Acúsale recibo de lo que registraste. Para agendar falta además el servicio del catálogo: no digas que sus datos están completos.'}${faltan.length ? ' Si alguno de los que faltan ya lo escribió en la conversación (por ejemplo su edad en un mensaje anterior), regístralo ya con registrar_datos, sin pedírselo.' : ''}` }),
  });
}

/**
 * los datos del beneficiario (la persona para quien es la cita) a su ficha, unidos con los que ya
 * tenía (las correcciones reemplazan; un dato que choca, sin corregirlo, no). Lo que el CRM rechaza no queda y su mensaje
 * va al modelo. Los de quien escribe no se tocan.
 */
async function registrarDeLaBeneficiario(c: ContextoHerramientas, nuevos: DatosValidados, rechazados: { campo: string; motivo: string }[], hoy: string): Promise<string> {
  const relacion = c.estado.beneficiario!.relacion;
  c.estado.paraOtraPersona = true;
  c.estado.citaPara = relacion;
  const antes = c.datosBeneficiario ?? null;
  const unidos = fusionarDatosAgenda(antes, { ...nuevos, datosDe: 'ella' }, hoy);
  for (const r of unidos.rechazados) {
    if (rechazados.some((x) => x.campo === r.campo)) continue;
    rechazados.push(/sin corregirlo/.test(r.motivo) ? { campo: r.campo, motivo: 'choca con el dato que ya está guardado de esa persona y no se dijo que corrige: pregunta cuál es el correcto y, si corrige, regístralo con corrige' } : r);
  }
  const aceptados = CAMPOS_DATOS.filter((k) => unidos[k] !== null && unidos[k] !== (antes?.[k] ?? null));
  const sinCrmAntes = c.efectos.marcas.filter((m) => m === 'ficha:sin_crm').length;
  const delCrm = await escribirEnLaFicha(c, camposDeLaFicha(unidos, aceptados), true);
  // Sandbox (caso 3, «ya registré los datos de tu mamá»): sus datos viven SOLO en su ficha del CRM. Si el CRM no
  // respondió, no quedaron registrados y el modelo no puede decir que sí.
  if (aceptados.length && c.efectos.marcas.filter((m) => m === 'ficha:sin_crm').length > sinCrmAntes) {
    c.efectos.registros.push({ aceptados: [], rechazados: [...rechazados, ...aceptados.map((k) => ({ campo: k, motivo: 'la ficha del CRM no respondió' }))], faltan: Object.entries(estadoDeLosDatos(antes, [])).filter(([, v]) => v !== 'tiene').map(([k]) => k) });
    return json({ ok: false, motivo: `la ficha de su ${relacion} no respondió: sus datos NO quedaron registrados`, nota: 'No digas que los registraste. Dile que no se pudieron guardar ahora y pídele que te los repita en un momento.' });
  }
  const mensajesDelCrm: { campo: string; mensaje: string }[] = [];
  for (const r of delCrm?.rechazados ?? []) {
    if (!(CAMPOS_DATOS as readonly string[]).includes(r.campo)) continue;
    (unidos as unknown as Record<string, unknown>)[r.campo] = antes?.[r.campo as (typeof CAMPOS_DATOS)[number]] ?? null;
    rechazados.push({ campo: r.campo, motivo: `el CRM no lo acepta: ${r.mensaje}` });
    mensajesDelCrm.push(r);
  }
  const aceptadosFinal = aceptados.filter((k) => !mensajesDelCrm.some((r) => r.campo === k));
  c.datosBeneficiario = unidos;
  c.efectos.marcas.push('agenda_ia:otra_persona');
  const faltan = Object.entries(estadoDeLosDatos(unidos, [])).filter(([, v]) => v !== 'tiene').map(([k]) => k);
  c.efectos.registros.push({ aceptados: aceptadosFinal.map((k) => `beneficiario.${k}`), rechazados, faltan });
  return json({
    ok: true,
    paraQuien: 'otra_persona',
    beneficiario: relacion,
    aceptados: aceptadosFinal,
    rechazados,
    faltan,
    ...(mensajesDelCrm.length
      ? { mensajesDelCrm, nota: 'Explica con amabilidad lo que dice el CRM de cada dato rechazado y pídelo de nuevo.' }
      : { nota: `Son los datos de su ${relacion} (la persona que se atiende), en su propia ficha. Acusa recibo; con los que falten y el horario elegido, apartar_horario deja el cupo a su nombre.` }),
  });
}

/**
 * Cerrar la cita. Hechos que comprueba el código: hay horario apartado, los cinco datos validados y no es para
 * otra persona. Que ella esté de acuerdo lo entiende el modelo (antes una regex decidía si su «sí» valía: fila 64).
 * `iaConfirma` apagado (producción, «la IA aparta y la asesora confirma»): la conversación pasa a una asesora con
 *    la reserva y una nota; el mensaje lo escribe el modelo (que su cupo quedó apartado y una asesora se lo confirma).
 *  · `iaConfirma` encendido: además, el resumen con sus datos se mostró en un turno anterior (un hecho), y se confirma en
 *    el CRM.
 * Un fallo nunca lo tapa un texto fijo del código: el resultado le dice al modelo qué pasó y la conversación pasa a una
 * persona cuando hace falta.
 */
/**
 * Sandbox (caso 01: tras apartar y pasar a una asesora, «sí confirmo» repitió el mensaje del cupo y la nota de
 * traspaso completa): la cita ya se entregó a una asesora con este mismo cupo. No hay otro traspaso, ni otra nota, ni otra
 * reserva: el modelo le acusa recibo en una frase. Si ella cambia de horario, apartar_horario lo desmarca y se vuelve a pasar.
 */
function yaEntregada(reserva: { id: string; inicio: string }, c: ContextoHerramientas): string {
  const cuando = cuandoHumano(reserva.inicio, c.ahora);
  const para = paraLaBeneficiario(c) ? ` para tu ${c.estado.beneficiario!.relacion}` : '';
  c.efectos.marcas.push('agenda_ia:ya_entregada');
  return json({
    ok: true,
    yaEstaba: true,
    apartado: cuando,
    confirmada: false,
    nota: `Ya estaba hecho en un mensaje anterior: el cupo ${contraerDeEl(`de ${cuando}`)}${para} está apartado, pendiente de confirmación del negocio, y el equipo ya tiene la nota. No se repite nada. Acúsale recibo en UNA frase corta, así: «${rellenarPlantillaIa(mensajeFijo('cupoYaApartado'), { cuando, para })}». Sin repetir la dirección ni tu mensaje anterior.`,
  });
}

/**
 * cerrar la cita del beneficiario. Hechos: el cupo apartado (a su nombre), sus datos (los mismos que
 * exige apartar_horario) La confirma el negocio: la conversación pasa
 * a una asesora con la nota de lo que se sabe de ELLA.
 */
function confirmarParaLaBeneficiario(reserva: { id: string; inicio: string }, c: ContextoHerramientas): string {
  if (c.estado.entregadaAAsesora) return yaEntregada(reserva, c);
  const relacion = c.estado.beneficiario!.relacion;
  const faltan = c.exigirDatos === false ? [] : faltanConElCrm(faltanDatosParaAgendar(datosDeLaAtendida(c), c.estado), c.fichaFaltanBeneficiario?.apartar ?? []);
  if (faltan.length) return json({ ok: false, motivo: `faltan datos de su ${relacion} (la persona que se atiende)`, faltan: faltan.map((f) => f.campo), nota: `Pide solo esto: ${explicarFaltantes(faltan)}.` });
  const cuando = cuandoHumano(reserva.inicio, c.ahora);
  c.estado.entregadaAAsesora = true;
  const sabe = loQueSeSabe(c);
  c.efectos.traspaso = {
    motivo: MOTIVO_AGENDA_COMPLETA,
    nota: `cupo apartado para ${cuando} a nombre de su ${relacion} (beneficiario, con sus datos en su ficha)${c.estado.servicio ? ` (${c.estado.servicio})` : ''}. Confírmalo en el panel.${sabe ? ` Lo que ya se sabe: ${sabe}.` : ''}`,
    flags: ['cerebro:asesora_confirma', 'agenda_ia:reserva_pendiente'],
  };
  return json({ ok: true, apartado: cuando, paraQuien: relacion, confirmada: false, nota: `Dile lo que de verdad pasó, así: «${rellenarPlantillaIa(mensajeFijo('cupoApartadoBeneficiario'), { cuando, relacion })}». Apartado, no confirmado; dile también cuándo la revisa el equipo (la línea «equipo del negocio» del ESTADO), sin prometer que alguien la contactará.` });
}

async function confirmarCita(c: ContextoHerramientas): Promise<string> {
  const reserva = c.estado.reserva;
  if (c.estado.confirmada) return json({ ok: true, nota: 'ya estaba confirmada' });
  if (c.estado.paraOtraPersona && !c.estado.beneficiario) return json({ ok: false, motivo: 'la cita es para otra persona: no se confirma por aquí; con los datos de quien escribe, pasar_a_asesora' });
  if (!reserva) return json({ ok: false, motivo: 'no hay horario apartado: primero ver_horarios y que ella elija' });
  // Sandbox (caso 3: confirmar_cita rechazaba «para otra persona» con el beneficiario creada, el modelo gastaba
  // vueltas y el turno vencía su plazo): con la cita para el beneficiario, la reserva ya está a su
  // nombre y los datos que se exigen son los de ELLA. La confirma el negocio (como en producción): pasa a una asesora.
  if (paraLaBeneficiario(c)) return confirmarParaLaBeneficiario(reserva, c);
  // Sandbox (caso 01): ya entregada a una asesora con este cupo: un acuse, sin otro traspaso ni otra nota.
  if (!c.iaConfirma && c.estado.entregadaAAsesora) return yaEntregada(reserva, c);
  // Captura: los CINCO datos validados (nombres, apellidos, tipo, número y edad en número), no solo las partes.
  const faltan = partesQueFaltan(c.datos);
  if (!datosParaLeer(c.datos) || faltan.length) return json({ ok: false, motivo: 'faltan datos', faltan: Object.entries(estadoDeLosDatos(c.datos, c.estado.rechazados)).filter(([, v]) => v !== 'tiene').map(([k]) => k) });
  const cuando = cuandoHumano(reserva.inicio, c.ahora);
  // Regla del abono (Agenda › Lo que agenda la IA): la cita queda por confirmar hasta que una persona valide el abono en
  // Pagos. La IA lo pide con el mensaje fijo del negocio y pasa la conversación al equipo; nunca la confirma ella.
  if (reserva.abonoCop) {
    const monto = pesosAgendaIa(reserva.abonoCop);
    c.estado.entregadaAAsesora = true;
    c.efectos.traspaso = {
      motivo: MOTIVO_AGENDA_COMPLETA,
      nota: `cupo apartado para ${cuando}${c.estado.servicio ? ` (${c.estado.servicio})` : ''}${c.estado.asesoriaVirtual ? ', ASESORÍA VIRTUAL (videollamada)' : ''}, con los datos para agendar completos. ESPERA UN ABONO DE ${monto}: cuando llegue el comprobante, registra el pago en Pagos unido a esta reserva; al validarlo, la reserva queda confirmada.`,
      flags: ['cerebro:asesora_confirma', 'agenda_ia:reserva_pendiente', 'agenda_ia:abono_pendiente', ...(c.estado.asesoriaVirtual ? ['agenda:virtual'] : [])],
    };
    return json({ ok: true, apartado: cuando, confirmada: false, abono: monto, nota: `Dile lo que de verdad pasó y pídele el abono, así: «${rellenarPlantillaIa(mensajeFijo('pedirAbono'), { cuando, monto })}». Apartado, no confirmado: no digas que la cita quedó confirmada ni des por recibido un pago.` });
  }
  if (!c.iaConfirma) {
    // Producción: con todo listo pasa a una asesora con la reserva. No es una cita confirmada: es un cupo apartado.
    c.estado.entregadaAAsesora = true;
    c.efectos.traspaso = { motivo: MOTIVO_AGENDA_COMPLETA, nota: `horario verificado en la Agenda de la IA: cupo apartado para ${cuando}${c.estado.servicio ? ` (${c.estado.servicio})` : ''}${c.estado.asesoriaVirtual ? ', ASESORÍA VIRTUAL (videollamada)' : ''}. Datos para agendar completos (nombre, documento y edad). Confírmalo en el panel.`, flags: ['cerebro:asesora_confirma', 'agenda_ia:reserva_pendiente', ...(c.estado.asesoriaVirtual ? ['agenda:virtual'] : [])] };
    return json({ ok: true, apartado: cuando, confirmada: false, nota: `Dile lo que de verdad pasó, así: «${rellenarPlantillaIa(mensajeFijo('cupoApartado'), { cuando })}». Apartado, no confirmado; dile también cuándo la revisa el equipo (la línea «equipo del negocio» del ESTADO), sin prometer que alguien la contactará.` });
  }
  const resumenVigente = c.estado.resumen && mismoInstante(c.estado.resumen.inicio, reserva.inicio) && c.estado.resumen.firma === firmaDatos(c.datos, c.estado.versionDatos) && c.estado.resumen.turno < c.estado.turnos;
  if (!resumenVigente) return json({ ok: false, motivo: 'el resumen no se ha mostrado con estos datos y este horario; el sistema lo muestra al final de tu respuesta' });
  if (!c.crm.agendaIaConfirmar) return json({ ok: false, motivo: 'no disponible' });
  const partes: ParteDelPerfilAgendaIa[] = [...new Set(c.datos!.partes)];
  const aUnaAsesora = (motivoFlag: string, nota: string) => {
    c.efectos.traspaso = { motivo: MOTIVO_AGENDA_COMPLETA, nota, flags: [motivoFlag, 'agenda_ia:reserva_pendiente'] };
    return json({ ok: false, motivo: 'no se pudo confirmar', nota: `No digas que quedó agendada: «${rellenarPlantillaIa(mensajeFijo('cupoApartado'), { cuando })}».` });
  };
  try {
    const r = await c.crm.agendaIaConfirmar({ reservaId: reserva.id, conversacionId: c.conversacionId, perfil: partes });
    if (r.ok) {
      c.estado.confirmada = true;
      c.efectos.confirmadaEsteTurno = reserva.inicio;
      return json({ ok: true, confirmada: cuando });
    }
    const ofrecerAlternativas = (motivo: string) => {
      c.estado.reserva = null;
      c.estado.resumen = null;
      const alternativas = tresOpciones(r.alternativas);
      c.estado.ofrecidas = alternativas.map((f, i) => ({ opcion: i + 1, inicio: f.inicio }));
      c.efectos.ofrecidasEsteTurno = alternativas.map((f) => f.inicio);
      return json({ ok: false, motivo, opciones: c.estado.ofrecidas.map((o) => ({ opcion: o.opcion, cuando: cuandoHumano(o.inicio, c.ahora) })) });
    };
    if (r.motivo === 'no_apartada' || r.motivo === 'pasado') return ofrecerAlternativas('ese espacio ya no está disponible');
    if (r.motivo === 'datos_incompletos') return json({ ok: false, motivo: 'faltan datos', faltan: r.faltan });
    // La cita pide un abono que nadie ha validado: la confirma el pago validado en Pagos, no la IA.
    if (r.motivo === 'abono_pendiente') return aUnaAsesora('agenda_ia:abono_pendiente', `cita del ${cuando} apartada; espera el abono: regístralo en Pagos unido a esta reserva y, al validarlo, queda confirmada.`);
    return aUnaAsesora(`agenda_ia:confirmar=${r.motivo}`, `no se pudo confirmar (${r.motivo}). Confirmar en el panel.`);
  } catch (error) {
    // Regla: el CRM no confirma una reserva sin un servicio activo del catálogo (una apartada antes de la
    // regla, o uno que el negocio desactivó). Va al modelo como observación: se suelta ese cupo (no se puede confirmar así) y,
    // con el servicio definido con ella, se vuelve a apartar. No se dice que quedó agendada ni apartada.
    const d = detalleDel422(error);
    if (d && d.campo === 'servicioInteres') {
      await liberar(reserva.id, c);
      c.estado.reserva = null;
      c.estado.resumen = null;
      c.estado.servicioCatalogo = null;
      c.efectos.marcas.push('agenda:crm_rechaza_servicio');
      return json({ ok: false, motivo: `el CRM no deja confirmar: ${d.mensaje}`, campo: d.campo, faltan: ['servicio'], nota: `${NOTA_SERVICIO_DEL_CATALOGO} El cupo ${contraerDeEl(`de ${cuando}`)} se soltó: con el servicio elegido, apartar_horario otra vez (la misma opción, si ella la quiere).` });
    }
    return aUnaAsesora('agenda_ia:confirmar=error', 'la confirmación no respondió. Confirmar la reserva en el panel.');
  }
}

export { MOTIVO_AGENDA_IA_CONFIRMADA };
