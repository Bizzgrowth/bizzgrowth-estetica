/*
 * ─── El agente con IA (AGENTE_CEREBRO=herramientas): el modelo entiende y decide; el código verifica hechos ──────────
 *
 *: el modelo entiende el lenguaje, informa, busca en el
 * catálogo y en el conocimiento y agenda con sus herramientas. El código hace solo dos cosas:
 *  1. verificar hechos que conoce con certeza: el cupo existe, la reserva se hizo, los datos tienen forma válida y están
 *     escritos por ella, la fuente citada existe y las cifras de dinero están publicadas;
 *  2. mantener las redes de seguridad que SOLO ESCALAN (riesgo vital y crisis, urgencia, síntoma) y los topes de consumo.
 * Sin listas de palabras ni regex sobre lo que escribió el cliente para entenderla, ni para contradecir o bloquear lo que el
 * modelo decidió (antes: la elección del horario, su «sí», el día pedido, el precio, el idioma, la queja, la salud, para quién
 * es la cita, un árbol de textos fijos que sustituía al modelo; filas 8-12, 46-51, 63-64, 84-89 y 91 de la auditoría).
 *
 * Un turno:
 *  1. Antes (fuera de aquí): la ráfaga, los topes y las redes de seguridad del motor (riesgo vital y urgencia: la
 *     línea de emergencia sale al instante con su texto fijo, `enganche.ts`).
 *  2. La petición: instrucciones (fijas: caché), el formato de la respuesta, el historial, el bloque ESTADO (con los datos ya
 * guardados: la edad en claro, el documento con su marcador y, con la seudonimización, el nombre como [NOMBRE_n]; la cita; si ya se pasó a una persona; si hay una
 *     crisis; cuándo escribe una persona), los HECHOS y el mensaje del turno.
 *  3. El bucle de herramientas con tope (TOPE_HERRAMIENTAS llamadas, MAX_LLAMADAS_MODELO peticiones) y plazo.
 *  4. La verificación de hechos (`verificarHechos`). Si falla, el modelo reescribe con la observación.
 *  5. El revisor (modelo), solo en un turno con riesgo (`turnoConRiesgo`); si rechaza, el modelo reescribe UNA vez; si vuelve
 *     a rechazar, un mensaje seguro y honesto y una nota para el equipo.
 *  6. Las redes que escalan: riesgo «crisis», «vital» o «sintoma» (del modelo o de la red del motor) → la línea que
 *     corresponde (si el texto no la tiene) y el traspaso con nota.
 *  7. Si el modelo falla (excepción, plazo, basura), un mensaje seguro y honesto y una nota para el equipo. Nunca
 * silencio y nunca la promesa de que una persona la contactará.
 *
 * Privacidad (protección de datos; ): con `AGENTE_CEREBRO_SEUDONIMIZA=encendido`, el modelo y el revisor ven el nombre y los
 * apellidos de cada persona como [NOMBRE_n] (uno por palabra) y el documento, el celular y el correo como
 * [DOC_1], [TEL_1], [CORREO_1]; la edad, en claro. Lo que se guarda: el historial con los marcadores de los identificadores
 * (los nombres se vuelven a tapar en cada petición); los valores de los datos solo en el Redis volátil (24 h), nunca los de
 * el estado, sin valores.
 */
import type { ContextoAgente } from '../comun/contratos';
import { celularEnTexto, NOMBRE_RED, type RedSocial } from '../comun/contratos';
import { conPlazo, MARCA_CAMPANA_PARA_MODELO, PLAZO_MODELO_MS, type Redaccion } from '../llm/agente-llm';
import type { EnvioMaterial } from '../conocimiento/material';
import type { MaterialCatalogo } from './contrato-catalogo';
import type { Herramienta, MensajeModelo, PuertoModelo, RespuestaModelo } from '../llm/cliente';
import type { EntradaHistorial } from '../llm/historial';
import { avisoDeNotasEquipo, citaUnaNota, CORRECCION_NOTA_INTERNA, leerEntradaDeNota, revelaNotaInterna, separarNotasEquipo } from '../llm/notas-equipo';
import { nombreDePerfilLimpio, notaParaElEquipo, restaurar, seudonimizar, sinElDocumento, sinLaEdad } from '../llm/seudonimizar';
import type { EstadoAgendaValidador } from '../llm/validador';
import { cifras, preciosDeciblesDe } from '../llm/verificar-salida';
import { normalizar } from '../motor/salida';
import { anunciaTraspaso, sinAnunciarTraspaso } from '../turnos/sin-anunciar';
import { mensajeFijo, textosDelAgente } from '../nucleo/textos-agente';
import { afirmaCitaHecha, afirmaCupoApartado } from '../revisor/respaldo';
export { anunciaTraspaso, sinAnunciarTraspaso };
import { mismoInstante, PREFIJO_INICIO, PREFIJO_OFRECIDA, PREFIJO_PIDE_CONFIRMAR, PREFIJO_RESERVA, FLAG_APARTADA, FLAG_IA_AGENDANDO, FLAG_IA_CONFIRMADA, FLAG_IA_PIDE_CONFIRMAR, FLAG_RESERVA_PENDIENTE } from '../motor/agenda-ia';
import { contraerDeEl, deInstante, diaHumano, enZonaNegocio, relojAgenda, sumarDias } from '../motor/agenda-tiempo';
import type { HechosDelSistema } from '../revisor/tipos';
import { explicarFaltantes, faltanConElCrm, faltanDatosParaAgendar, pedirFaltantesParaElla, POLITICA_DATOS, type FaltanteDato, type FaltanteDelCrm } from './politica-datos';
import { ServiciosConRespaldo, type FuenteServiciosCrm } from './servicios';
import { leerFicha, lineaDeAntes, servicioDelEquipo, reservaDelCrm, unirFicha, type DeAntes, type FichaLeida, type FuenteFichaCrm, type PersonaFicha } from './ficha';
import { avisoDeCaptura, guardarCaptura, pidioElNombre, servicioParaLaFicha, sinTratoDeServicio, tratoConPalabraDeServicio, type ResultadoCaptura } from './captura-ficha';
import { AVISO_FORMULARIO, pareceFormulario } from './formulario';

/** Formulario de Meta: los campos de su ficha que el ESTADO nombra cuando ya están (sin valores), con su nombre. */
const CAMPOS_FICHA_EN_ESTADO: readonly (readonly [string, string])[] = [
  ['fechaNacimiento', 'fecha de nacimiento'],
  ['correo', 'correo'],
  ['ciudad', 'ciudad'],
  ['direccion', 'dirección'],
  ['servicioInteres', 'servicio de interés'],
];
/** Formulario de Meta: cuántos mensajes de antes y cuántos caracteres de cada uno ve el modelo. */
const MAX_ANTERIORES_DE_ELLA = 20;
const CARACTERES_ANTERIOR_DE_ELLA = 800;

/** la persona de la ficha (un lead o un cliente del CRM con su id), o `null`. Pura. */
export function personaDeLaFicha(contexto: ContextoAgente): PersonaFicha | null {
  const p = contexto.persona;
  return p.id && (p.tipo === 'lead' || p.tipo === 'cliente') ? { tipo: p.tipo, id: p.id } : null;
}
import { PREFIJO_ETIQUETA } from '../turnos/decidir';
import { esTextoDePago, FLAG_ARCHIVO_ILEGIBLE, FLAG_HABLA_DE_PAGO } from '../turnos/fotos';
import { idiomaDelTexto } from '../turnos/ingles';
import { DATOS_NEGOCIO, festivosDePersonas, horarioAtencion } from '../motor/negocio';
import { avisaUrgencias, cuandoEscribeUnaPersona, horarioDelEquipo, lineaEquipoNegocio, textoCuandoEscribe, TEXTO_URGENCIAS_FUERA_DE_HORARIO, TEXTO_URGENCIAS_FUERA_DE_HORARIO_EN } from '../turnos/horario';
import { MOTIVO_AGENDA_COMPLETA, MOTIVO_AGENDA_IA_CONFIRMADA, MOTIVO_AGENDA_OTRA_PERSONA, MOTIVO_PROMOCION_NO_APLICA, textoResumenConDatos } from '../motor/reglas';
import { datosParaLeer, type DatosValidados } from '../motor/validar-datos';
import { ConocimientoDelCrm, type FuenteCatalogoCrm, type PuertoConocimiento } from './catalogo';
import { CacheConocimientoCrm } from './cache-conocimiento';
import type { MensajeNuevo } from '../revisor/bucle';
import { conIdentificacion, FLAG_IDENTIFICACION_CEREBRO, seIdentifica, textoDeIdentificacion } from '../turnos/identificacion';
import { LINEA_COMO_ESCRIBIR, lineaYaDicho, loQuePide, loYaDicho, repeticiones, sinMuletilla, sinRepetir, type ClaveDicha, type YaDicho } from './ya-dicho';
import { sinEmojis } from '../turnos/formato';
import { bloqueEstado, cerrarTraspasoAlVolver, estadoDeLosDatos, HORARIOS_YA_VISTOS_MAX, cuandoHumanoEn, calendarioProximo, diaSinAtencion, cuandoHumano, firmaDatos, loQuePidio, partesQueFaltan, type EstadoCerebro, type MarcasGuarda, type MensajeAnterior, type OfrecidaCerebro, type PuertoEstadoCerebro, type PuertoMensajesCerebro } from './estado';
import { efectosVacios, ejecutarLlamadas, herramientasCerebro, horariosParaAdelantar, MARCA_CONSULTA_CON_PEDIDO, HERRAMIENTA_ENVIAR_MATERIAL, HERRAMIENTA_LISTA_ESPERA, HERRAMIENTA_VALIDAR_CODIGO_PROMOCION, HERRAMIENTAS_CEREBRO, HERRAMIENTAS_DE_LECTURA, loQueSeSabe, notaPromocionNoAplica, type ArchivoDelTurno, type ContextoHerramientas, type CrmAgendaCerebro, type Efectos } from './herramientas';
import { textosNegocio, type TextosNegocio } from './textos-negocio';
import { armarPrompt, horarioPublicadoCrm, lineaTratoVigente, tonoVigente, type PromptArmado, type TonoVigente } from './instrucciones';
import { emojiDeTrato, respaldoCrisis, segunTrato, textoRiesgoVital, textoAlertaUrgencias, textoEmergencia } from './trato';
import type { ConfiguracionIaEfectiva } from '../nucleo/config-ia';
import { mapaDeIdentificadores, NombresSeudonimos, taparIdentificadores } from './seudonimiza';
import { corregirSeparacion, pistaDeNombres } from './nombres-de-pila';
import { pidePersona } from '../motor/senales';
import { PREFIJO_SENAL, type MotivoAbuso } from '../abuso/veredicto';
import { afirmacionesSinFuente, type AbusoTurno, AVISO_JSON_CORTADO, AVISO_SOLO_JSON, FORMATO_RESPUESTA, fuentesValidas, leerRespuestaEstructurada, mayorRiesgo, type RespuestaEstructurada, type Riesgo, type TemaTurno } from './afirmaciones';
import { bloqueHechos, esHechoFijo, hechoCodigoValidado, hechosDelNegocio, hechosDelTurno, ID_REGLA_PROMOCIONES, ID_SIN_CRM, idDeTema, type Hecho } from './hechos';
import { preguntaComoPrepararse, TEMAS_PREPARACION } from './como-asesoras';
import { avisoDelTurno, citaDelEquipoVigente, horariosListados, lineaCitaDelEquipo, pideLosMismosDatos, prometeSeguimiento, sinPedirDatos, type CitaDelEquipo } from './calidad-turno';
import { estaEnElExterior, loDejaParaDespues, pideVerHorariosOtraVez, pideVirtualOEstaFuera, preguntaPorPromocion, sinLineasDeColombia } from '../motor/senales-calidad';
import { CODIGO_EN_LA_SALIDA, conCondicionesDelEquipo, promocionSinRespaldo } from './promociones-verificar';
import { TopeDiarioAlcanzado } from './consumo-modelo';
import { medirEtapa } from '../nucleo/tiempos';
// el resumen del caso y los protocolos que detienen a la IA.
import { FORMATO_RESUMEN_CASO, guardarResumenCaso } from './resumen-caso';
import { datosDelNegocio, protocoloDetieneIa } from '../nucleo/config-ia';
import { operacionDelTurno } from '../nucleo/operacion';
import { argumentosDeTraza, herramientaOk, LARGO_RESULTADO_TRAZA, type DatosTrazaCerebro } from '../transparencia/trazas';

/** Llamadas a herramientas por turno (todas las vueltas, también las de una reescritura). */
export const TOPE_HERRAMIENTAS = 5;
/** Peticiones al modelo por generación (la última, sin herramientas: `cerrar`). */
export const MAX_LLAMADAS_MODELO = 5;
/** Reescrituras por el revisor: UNA (: «si rechaza, el modelo reescribe con la observación, una vez»). */
export const REVISIONES_MAX = 1;
/** Correcciones por la verificación de hechos dentro de una generación, antes del mensaje seguro. */
export const CORRECCIONES_VERIFICACION = 2;
/** Una respuesta más larga que esto no es un mensaje de WhatsApp: basura. */
const MAX_CARACTERES_RESPUESTA = 1_500;
/** S3b: el aviso de que una persona del equipo le escribe, en horario. */
export const TEXTO_PASA_A_PERSONA = '¡Listo! Tu pedido de hablar con una persona del equipo quedó registrado 🌸';
/** R10 (F4): la línea de urgencias de un síntoma, en inglés (la de español es `TEXTO_ALERTA_URGENCIAS`). */
export const TEXTO_ALERTA_URGENCIAS_EN = 'If you have a strong or worsening symptom, go to the emergency room.';
/**
 * (noche): ¿dijo en esta conversación que vive o está fuera de Colombia? Lo de este turno y todo lo suyo del
 * historial (no solo lo último: lo dice una vez, al principio). Pura.
 */
export function ellaEstaEnElExterior(entrada: Pick<EntradaCerebro, 'mensajes' | 'historial'> & { anterioresDeElla?: readonly string[] }): boolean {
  const suyo = [...entrada.mensajes, ...(entrada.anterioresDeElla ?? []), ...entrada.historial.filter((h) => h.rol === 'user').map((h) => h.texto)];
  return estaEnElExterior(normalizar(suyo.join('\n')));
}

/** La línea de crisis en inglés (la de español es `TEXTO_RIESGO_VITAL`). */
export const TEXTO_RIESGO_VITAL_EN = "Thank you for telling me. If you are in danger right now, call 123. To talk to a professional now, free and at any time, call Línea 106.";
/** R10 (AB10): el separador entre la línea de seguridad y el resto del mensaje (un párrafo). */
const PARRAFO = '\n\n';
/**
 * Sandbox: los motivos de un traspaso que dejan una urgencia en curso mientras ninguna asesora toma el control
 * (riesgo vital, urgencia y salud: el `especializado` de pasar_a_asesora con motivo sensible, el mismo de la línea «urgencia en
 * curso» del ESTADO).
 */
const MOTIVOS_TRASPASO_URGENCIA: ReadonlySet<string> = new Set(['riesgo_vital', 'urgencia_grave', 'especializado', 'incidencia_tras_servicio']);
/**
 * los códigos del revisor que son un hecho falso o un riesgo. Si la segunda revisión rechaza solo por otros (pedir un
 * dato ya dado), sale la última versión; con estos, la respuesta mínima y verdadera.
 */
export const CODIGOS_DE_HECHO: ReadonlySet<string> = new Set(['sin_fuente', 'traspaso_indebido', 'confirma_incompleta', 'dato_no_escrito', 'dato_no_coincide', 'dato_de_otra_persona', 'dato_no_es_nombre', 'identidad', 'riesgo']);
/** lo que se le pide en la respuesta mínima tras dos rechazos. */
export const CORRECCION_MINIMA =
  'Tu respuesta tenía datos sin respaldo. Escribe una respuesta corta y verdadera: responde solo con lo que está en HECHOS, el ESTADO o lo que devolvieron tus herramientas (si quiere agendar, muestra los horarios que devolvió ver_horarios); lo que no tengas confirmado, dilo una sola vez (si ya se lo dijiste en la conversación, no lo repitas) y que lo dejas anotado para el equipo. Sin cupos, precios, citas ni traspasos que no hayan hecho tus herramientas.';
/** Motivos propios de la verificación de hechos (para la corrección y las marcas). */
export const MOTIVO_CUPO_SIN_APARTAR = 'cupo_sin_apartar';
/**
 * («te dejé apartado el nuevo cupo» con apartar_horario fallido y el cupo de antes todavía apartado):
 * en el turno en que apartar_horario se llamó y no apartó nada, decir que el cupo quedó apartado no sale.
 */
export const MOTIVO_CUPO_NUEVO_SIN_APARTAR = 'cupo_nuevo_sin_apartar';
/**
 * Regla dura: la respuesta da por apartada o confirmada una cita con un día o una hora que no son los de ninguna reserva real
 * (la que apartó o confirmó una herramienta en este turno, o la del ESTADO y las vivas de su ficha, que salen del CRM).
 */
export const MOTIVO_CUPO_OTRO_HORARIO = 'cupo_otro_horario';
/** la marca del turno en que la IA retomó la conversación que le devolvió una persona del equipo. */
export const FLAG_VUELTA_DE_PERSONA = 'cerebro:vuelta_de_persona';
/** el código pasó al equipo especializado una consulta por un medicamento suyo que el modelo no pasó. */
export const FLAG_SUSTANCIA_AL_EQUIPO = 'cerebro:sustancia_al_equipo';
export const NOTA_SUSTANCIA_AL_EQUIPO =
  'Agente de IA: pregunta por su caso con un medicamento que toma o debe tomar. No se le dio ninguna indicación médica; queda para que el equipo especializado revise el caso. La IA sigue atendiendo sus otras dudas.';
/** «Si quieres, dejo tu caso anotado…», «¿quieres que lo anote?»: una frase que ofrece dejarlo anotado. */
const OFRECE_ANOTARLO = /\b(?:dej[oa]|dejar|dejamos)\b[^.?!]{0,30}\banotad[oa]\b|\bquieres que (?:lo |la )?(?:anote|deje)\b/i;
/** sin la oferta de «dejarlo anotado» (el código ya lo pasó al equipo especializado). Pura. */
export function sinOfrecerAnotarlo(texto: string): string {
  const parrafos = texto.split(/\n{2,}/);
  const quedan = parrafos
    .map((p) => p.split(/(?<=[.!?])\s+/).filter((f) => !OFRECE_ANOTARLO.test(f)).join(' ').trim())
    .filter(Boolean);
  return quedan.length ? quedan.join('\n\n') : texto;
}
/** Sandbox (caso 6): pidió una persona por segunda vez y no se la pasó. */
export const MOTIVO_PERSONA_INSISTE = 'persona_insiste';
/** pidió una persona (la primera vez) y no se la pasó. */
export const MOTIVO_PERSONA_PEDIDA = 'persona_pedida';
/** el código pasó a una persona a quien la pidió, porque el modelo no lo hizo. */
export const FLAG_PERSONA_AL_EQUIPO = 'cerebro:persona_al_equipo';
/**
 * Rev. (revisión de conversaciones reales: «hoy no hay ninguna promoción vigente» a quien preguntaba por la campaña
 * Days): pregunta por una promoción, un descuento, una campaña o un código y no hay ninguna publicada en Promociones. Las
 * campañas las maneja el equipo de mercadeo del negocio por fuera del CRM: el turno pasa al equipo (nota interna, sin
 * pedirle datos) y la respuesta lleva la frase de las condiciones (`lineaPromocionAlEquipo`), nunca una negación.
 */
export const FLAG_PROMOCION_AL_EQUIPO = 'cerebro:promocion_al_equipo';
/** Rev.: el respaldo (sin agenda) pasó al equipo. */
export const FLAG_RESPALDO_AL_EQUIPO = 'cerebro:respaldo_al_equipo';
/** Rev.: lo que escribió pregunta o pide algo (entonces el respaldo pasa al equipo). Sobre lo normalizado. */
const PREGUNTA_O_PEDIDO = /\?|(?:^|\n)\s*(?:que|cual|cuales|como|cuanto|cuanta|cuando|donde|tienen|hacen|hay|puedo|pueden|me pueden|necesito|quiero|quisiera|me gustaria|me interesa|informacion|info)\b/;
/** Rev.: la respuesta le promete que se lo confirman o revisan y no había traspaso: el código la pasa. */
export const FLAG_PROMESA_AL_EQUIPO = 'cerebro:promesa_al_equipo';
export const NOTA_PROMOCION_AL_EQUIPO =
  'Pregunta por una promoción, un descuento, una campaña o un código que no está publicado en Promociones del CRM: confirmarle las condiciones vigentes. No se le pidieron datos ni se le negó la promoción.';
/** La frase que le dice que las condiciones se las confirma el equipo (sin negarla, sin confirmarla y sin anunciar el traspaso). */
export function lineaPromocionAlEquipo(tono: TonoVigente): string {
  return segunTrato(
    tono,
    `Las condiciones vigentes de la promoción te las confirma el equipo del negocio${emojiDeTrato(tono, '🌸')}`,
    'Las condiciones vigentes de la promoción se las confirma el equipo del negocio.',
    'Las condiciones vigentes de la promoción las confirma el equipo del negocio.',
  );
}
export const NOTA_PERSONA_AL_EQUIPO = 'Agente de IA: pide hablar con una persona del equipo. Pasa de inmediato, sin exigirle datos.';
/** (simulador): dice que canceló o liberó un cupo sin que liberar_horario lo hiciera. */
export const MOTIVO_LIBERADO_SIN_HACER = 'liberado_sin_hacer';
/** Sandbox (caso 3): dice que registró o guardó datos sin que registrar_datos lo confirmara. */
export const MOTIVO_REGISTRO_SIN_HACER = 'registro_sin_hacer';
/** R14 (batería 20261117-19): dice que dejó anotado algo o que avisó al equipo sin que ninguna nota saliera en el turno. */
export const MOTIVO_NOTA_SIN_HACER = 'nota_sin_hacer';
/** R14 (batería 20261117-10): insiste en algo que no se le puede dar y no se le ofrece una asesora. */
export const MOTIVO_INSISTE_SIN_ASESORA = 'insiste_sin_asesora';
/** R14: ya se le ofreció una asesora, insiste o acepta, y no se la pasa. */
export const MOTIVO_INSISTE_SIN_PASAR = 'insiste_sin_pasar';
/** R14 (caso fijo 6: «eso lo revisa el equipo directamente contigo»): promete un contacto del equipo. */
export const MOTIVO_PROMESA_CONTACTO = 'promesa_contacto';
/** Sin el punto final (para meter un texto del negocio en medio de una frase). Pura. */
const sinPuntoFinal = (t: string) => t.replace(/[.\s]+$/u, '');
/** R18 (batería 03): la conversación es en inglés y el texto salió en español. */
export const MOTIVO_IDIOMA = 'idioma_no_coincide';
/** (simulador: «el martes 17 es festivo»): un día de atención que no coincide con el calendario. */
export const MOTIVO_DIA_NO_COINCIDE = 'dia_no_coincide';
/** (simulador: párpado caído tras plan premium): apartó una asesoría en un turno con un síntoma suyo. */
export const MOTIVO_AGENDA_CON_ALERTA = 'agenda_con_alerta';
export const MOTIVO_CITA_SIN_CONFIRMAR = 'cita_sin_confirmar';
export const MOTIVO_SIN_RESPALDO = 'sin_respaldo';
export const MOTIVO_CIFRA_NO_PUBLICADA = 'cifra_no_publicada';
/**
 * da por buena una promoción, un descuento, un porcentaje, una gratuidad o un código que no está vigente hoy en
 * el módulo «Promociones» (lo de una campaña, lo que dice ella, «me dijeron»), o la extiende a otro servicio o fecha.
 */
export const MOTIVO_PROMOCION_SIN_RESPALDO = 'promocion_no_vigente';
export const MOTIVO_MARCADOR = 'marcador_sin_resolver';
/** la respuesta delata las notas internas del equipo («según la nota») o copia su texto. */
export const MOTIVO_REVELA_NOTA = 'revela_nota';
/** el texto dice una hora que no salió de ver_horarios, de los horarios adelantados ni de los HECHOS. */
export const MOTIVO_HORA_NO_VERIFICADA = 'hora_no_verificada';
/** dice que no hay cupos sin haber consultado ver_horarios en este turno. */
export const MOTIVO_CUPOS_SIN_CONSULTAR = 'cupos_sin_consultar';
/** el texto dice una duración (de la asesoría o de un servicio) que no está publicada. */
export const MOTIVO_DURACION_NO_PUBLICADA = 'duracion_no_publicada';
/**
 * Sandbox (caso 07): con una crisis o una urgencia en curso, el texto ofrece o confirma un servicio (lo dice el
 * propio modelo con `ofreceServicio`).
 */
export const MOTIVO_OFERTA_EN_URGENCIA = 'oferta_en_urgencia';
/**
 * Lo que se le pide al modelo cuando ofreció algo con la urgencia en curso. Evidencia v2 (caso 07): antes
 * decía «que eso se puede ver cuando esté bien», y el modelo escribió «cuando ya estés bien y quieras retomar lo del relleno,
 * con gusto te cuento cómo funciona la asesoría»: mientras siga la urgencia, ninguna referencia a retomar servicios.
 */
export const CORRECCION_OFERTA_EN_URGENCIA =
  'Hay una crisis o una urgencia en curso: no le ofrezcas ni le confirmes servicios, servicios, precios, cupos ni citas (tampoco «sí lo hacemos») y no le propongas retomarlos ni verlos después (nada de «cuando estés bien retomamos lo del relleno»). Si pregunta por uno, dile con calidez que ahora lo primero es su salud; vuelve a urgencias o al 123 (en una crisis, también la Línea 106) y acompáñala. ofreceServicio: false.';
/**
 * Evidencia v2 (caso 1: «Sobre la obesidad no puedo recomendarte ni indicarte tratamientos»): el texto le
 * niega la asesoría sobre lo que quiere mejorar (lo dice el propio modelo con `niegaAsesoria`). La salud como motivo de
 * consulta (peso) se asesora y se agenda.
 */
export const MOTIVO_NIEGA_ASESORIA = 'niega_asesoria';
/**
 * Evidencia v2 (caso 10: «ya tengo tus datos completos» cuando faltaba un servicio del catálogo): el
 * texto dice que tiene todos sus datos (`afirmaDatosCompletos`) y todavía falta algo para agendar.
 */
export const MOTIVO_DATOS_INCOMPLETOS = 'datos_incompletos';
/**
 * (E6,; auditoría: los mismos tres cupos tres veces seguidas, a «yo llamo» y a «gracias»): el
 * texto vuelve a listar dos o más horarios que ella ya vio en un mensaje anterior, sin que los pidiera ni consultara otro día.
 * SUAVE: una corrección por turno; si el modelo insiste, sale.
 */
export const MOTIVO_HORARIOS_REPETIDOS = 'horarios_repetidos';
/** (E6; «nombres y apellidos completos, tipo y número de documento, y tu edad» a cada «Ok»): la misma lista de datos otra vez. SUAVE. */
export const MOTIVO_DATOS_REPETIDOS = 'datos_repetidos';
/**
 * (caso dorado en vivo: 18 de 33 «muestra los horarios» fallaron): pidió agendar, el sistema ya tenía
 * sus horarios (adelantados) y la respuesta le pidió los datos o le preguntó «¿quieres que te muestre los horarios?» sin
 * mostrárselos; después ella elegía «la primera» de una lista que nunca vio. SUAVE.
 */
export const MOTIVO_HORARIOS_SIN_MOSTRAR = 'horarios_sin_mostrar';
/** pide agendar (o una cita, un cupo, la asesoría) en este mensaje. Sobre texto normalizado. */
const PIDE_AGENDAR =
  /\b(?:agend\w*|cita|cupo|cupos|reserv\w*|apart\w*|separ\w*|disponibilidad|book\w*|appointment|schedule)\b|\b(?:quiero|kiero|quisiera|necesito|me gustaria|deseo|busco|want|like)\b[^.?!]{0,30}\b(?:[vb]alora[cs]i?on|consulta|consultation)\b/;
/**
 * el traspaso es interno (nota privada y asignación). Lo que se lo anuncia a ella:
 * «te paso con…», «paso la conversación…», «tu caso quedó con el equipo», «una persona del equipo te escribe», «ya le avisé a
 * una persona del equipo», «el equipo atiende el chat…». Confirmarle que su pedido de hablar con una persona quedó no lo es.
 * SUAVE (una corrección) y, si sigue, el código quita esas frases (`sinAnunciarTraspaso`).
 */
export const MOTIVO_ANUNCIA_TRASPASO = 'anuncia_traspaso';
/** (caso dorado: «Ana Torres Gil» → «¿cuáles son tus apellidos?» tres veces): con la pista de los nombres de pila. SUAVE. */
export const MOTIVO_APELLIDOS_SABIDOS = 'apellidos_sabidos';
/** (la 5290: «Expresiones»): la llama por una palabra de lo que busca (un servicio o una zona), no por su nombre. SUAVE. */
export const MOTIVO_TRATO_SERVICIO = 'trato_con_servicio';
/**
 * (conversaciones reales: el precio de la asesoría, que se abona, «¿te gustaría
 * agendar?», «soy el asistente virtual…» y «no tengo información de esa campaña» en casi cada respuesta): la candidata repite
 * lo que ya le dijo en la conversación sin que ella lo pidiera (`ya-dicho.ts`). SUAVE: una corrección; lo que siga repetido
 * lo quita el código al cerrar (`sinRepetir`).
 */
export const MOTIVO_REPITE_LO_DICHO = 'repite_lo_dicho';
const PREGUNTA_LOS_APELLIDOS = /\b(?:cuales|cual) (?:son|es) (?:tus|sus|los) apellidos?\b|\bson tus apellidos\b|\bes tu apellido\b|\bcuales son tus nombres\b|\bwhich (?:is|are) your (?:last name|surname)s?\b/;
// `anunciaTraspaso` y `sinAnunciarTraspaso` viven en turnos/sin-anunciar.ts (también las usa decidir.ts).
/** la respuesta le pregunta para qué servicio o zona es («¿Para qué servicio sería?»). Normalizado. */
const PREGUNTA_EL_SERVICIO = /\b(?:que|cual|cuales)\s+(?:servicio|tratamiento|zona|zonas)\b|\bpara que (?:servicio|tratamiento|zona|seria)\b|\bque te gustaria (?:mejorar|tratar|valorar|trabajar)\b|\bwhich (?:procedure|treatment|area)\b/;
/** «¿Quieres que te muestre los horarios?», «¿Te gustaría agendarla?»: ofrece en vez de mostrar. Normalizado. */
const OFRECE_EN_VEZ_DE_MOSTRAR = /\b(?:quieres|quisieras|te gustaria|deseas|would you like|do you want)\b[^?]{0,40}\b(?:muestre|mostrar|ver|agend\w*|aparte\w*|horarios|cupos|espacios|book|see)\b/;
/** ¿lo que ella escribió en este turno pide agendar? Pura. */
export function pideAgendar(textoNormalizado: string): boolean {
  return PIDE_AGENDAR.test(textoNormalizado);
}
/** las comprobaciones suaves (una corrección por turno; después, la respuesta sale como esté). */
export const MOTIVOS_SUAVES: ReadonlySet<string> = new Set([MOTIVO_HORARIOS_REPETIDOS, MOTIVO_DATOS_REPETIDOS, MOTIVO_HORARIOS_SIN_MOSTRAR, MOTIVO_ANUNCIA_TRASPASO, MOTIVO_APELLIDOS_SABIDOS, MOTIVO_TRATO_SERVICIO, MOTIVO_REPITE_LO_DICHO]);
/** (E2): los temas del CRM con la asesoría virtual (por su clave en la carga; solo si están publicados y confirmados). */
export const TEMAS_ASESORIA_VIRTUAL: readonly string[] = ['negocio-asesoria-virtual', 'hecho-h-017'];
/** Lo que se le pide al modelo cuando negó la asesoría (exportado para las pruebas). */
export const CORRECCION_NIEGA_ASESORIA =
  'Le dijiste que no puedes recomendarle o asesorarla sobre lo que quiere mejorar, y no es así: la salud como motivo de consulta (peso u obesidad) se asesora y se agenda. Busca en el catálogo con buscar_servicio lo que corresponde a lo que quiere mejorar y preséntale cada opción que haya en una línea (qué es), y dile que el profesional define en la asesoría cuál le conviene. Sin indicaciones profesionales ni promesas de resultado, pero sin decir que no puedes recomendarle. niegaAsesoria: false.';

const DIAS_SEMANA: Readonly<Record<string, number>> = { domingo: 0, lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6 };
const MESES = 'enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre';
/** El texto en minúsculas, sin tildes, con «a. m.», «p. m.» y «12:00 m.» en una sola palabra (no cortan las frases). */
function planoDeCuando(texto: string): string {
  return texto
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b([ap])\.\s?m\b\.?/g, '$1m')
    .replace(/(\d)\s*m\.(?=\s|$)/g, '$1 mediodia');
}

/**
 * Lo que una frase dice de cuándo: días de la semana con artículo («el martes», «del lunes»: 0 a 6), días del mes («1 de
 * diciembre», «el lunes 30») y horas en minutos del día («9:00 a. m.», «3 pm», «12:00 m.», «mediodía»). Pura.
 */
export function cuandoDichoEn(frase: string): { semana: Set<number>; mes: Set<number>; horas: Set<number> } {
  const t = planoDeCuando(frase);
  const semana = new Set<number>();
  const mes = new Set<number>();
  const horas = new Set<number>();
  for (const m of t.matchAll(/\b(?:el|del|este|proximo|para el)\s+(domingo|lunes|martes|miercoles|jueves|viernes|sabado)\b(?:\s+(\d{1,2})\b(?!\s*(?::|am\b|pm\b|mediodia)))?/g)) {
    semana.add(DIAS_SEMANA[m[1]!]!);
    if (m[2]) mes.add(Number(m[2]));
  }
  for (const m of t.matchAll(new RegExp(String.raw`\b(\d{1,2}) de (?:${MESES})\b`, 'g'))) mes.add(Number(m[1]));
  for (const m of t.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/g)) {
    const h = Number(m[1]);
    if (h >= 1 && h <= 12) horas.add(((h % 12) + (m[3] === 'pm' ? 12 : 0)) * 60 + Number(m[2] ?? '0'));
  }
  for (const m of t.matchAll(/\b(\d{1,2}):(\d{2})\s*mediodia\b/g)) horas.add(Number(m[1]) * 60 + Number(m[2]));
  if (/\b(?:al |a )?mediodia\b/.test(t.replace(/\d\s*mediodia/g, ''))) horas.add(12 * 60);
  return { semana, mes, horas };
}

/** Las frases de la respuesta que dan un cupo por apartado o una cita por hecha (con «a. m.» sin cortar). Pura. */
function frasesQueAfirmanLaCita(texto: string, porIndicador: boolean): string[] {
  const frases = planoDeCuando(texto)
    .split(/(?<=[.!?\n])\s+|\n+/)
    .map((f) => f.trim())
    .filter((f) => f && !/\?\s*\S{0,3}$|^¿/.test(f));
  const afirman = frases.filter((f) => afirmaCupoApartado(f) || afirmaCitaHecha(f));
  if (afirman.length || !porIndicador) return afirman;
  // El modelo marcó que afirma el cupo o la cita con otras palabras («quedó el martes…»): las frases que hablan de ella.
  return frases.filter((f) => /\b(?:qued[oa]|queda|listo|apartad[oa]|separad[oa]|reservad[oa]|agendad[oa]|confirmad[oa]|tu (?:cita|cupo|asesoria))\b/.test(f));
}

/**
 * Regla dura (verificación de la salida): ¿la respuesta da por apartada o confirmada una cita con un día o una hora que no
 * son los de ninguna reserva real (`inicios`, ISO)? Solo se compara lo que la frase nombra: un día de la semana, un día del
 * mes o una hora. Sin nada de eso, no decide (lo cubren las comprobaciones de cupo y de cita). Pura.
 */
export function citaAfirmadaNoCoincide(texto: string, inicios: readonly string[], porIndicador: boolean): boolean {
  const dicho = frasesQueAfirmanLaCita(texto, porIndicador).map(cuandoDichoEn);
  const semana = new Set(dicho.flatMap((d) => [...d.semana]));
  const mes = new Set(dicho.flatMap((d) => [...d.mes]));
  const horas = new Set(dicho.flatMap((d) => [...d.horas]));
  if (!semana.size && !mes.size && !horas.size) return false;
  return !inicios.some((inicio) => {
    const ms = Date.parse(inicio);
    if (Number.isNaN(ms)) return false;
    const b = enZonaNegocio(new Date(ms));
    return (!semana.size || semana.has(b.diaSemana)) && (!mes.size || mes.has(Number(b.fecha.slice(8, 10)))) && (!horas.size || horas.has(b.minutos));
  });
}

/**
 * Los nombres conocidos de la conversación (el del contacto o el perfil de WhatsApp entre ellos) sin paréntesis, corchetes,
 * emojis ni palabras sueltas que no son de un nombre (`nombreDePerfilLimpio`), para tapar solo nombres. Pura.
 */
export function perfilesLimpios(nombres: readonly (string | null | undefined)[] | undefined): string[] {
  return (nombres ?? []).flatMap((n) => (typeof n === 'string' && nombreDePerfilLimpio(n).trim() ? [nombreDePerfilLimpio(n)] : []));
}



/**
 * ¿La respuesta da por apartado o guardado un cupo («sigue apartado», «te lo dejé reservado»)? Lo que lo niega («no quedó
 * apartado») no cuenta. Sobre lo normalizado, frase por frase. Pura.
 */
export function daPorApartado(texto: string): boolean {
  return normalizar(texto)
    .split(/(?<=[.!?\n])\s*/)
    .some((f) => /\b(?:apartad|separad|reservad|guardad)[oa]s?\b/.test(f) && !/\bno\b(?:\s+\S+){0,3}\s+(?:apartad|separad|reservad|guardad)/.test(f) && !/\?\s*$/.test(f));
}

/** Las horas «9:00 a. m.», «3 pm», «10:30 p.m.» de un texto, normalizadas a minutos del día. Pura. */
export function horasDe(texto: string): number[] {
  const salida: number[] = [];
  for (const m of texto.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m\b\.?/gi)) {
    const h = Number(m[1]);
    const min = Number(m[2] ?? '0');
    if (h < 1 || h > 12 || min > 59) continue;
    salida.push(((h % 12) + (m[3]!.toLowerCase() === 'p' ? 12 : 0)) * 60 + min);
  }
  return salida;
}

/**
 * (latencia, caso 5: «¿puedo ir hoy como a las 9 de la noche?» → el modelo respondía «a las 9:00 p. m. no
 * atendemos», la verificación lo rechazaba tres veces como hora inventada, gastaba las 5 peticiones y salía el texto fijo):
 * las horas que ELLA escribió («a las 9», «9 de la noche», «3pm», «10:30»), en minutos del día. Sin franja dicha, las dos
 * (a. m. y p. m.). Solo sirve para NO rechazar que el agente repita una hora suya; nunca bloquea ni decide nada. Pura.
 */
export function horasDichasPorElla(textos: readonly string[]): number[] {
  const salida = new Set<number>();
  const poner = (h: number, min: number, franja: 'am' | 'pm' | null) => {
    if (!Number.isInteger(h) || h < 0 || h > 23 || min < 0 || min > 59) return;
    if (h > 12 || h === 0) {
      salida.add(h * 60 + min);
      return;
    }
    if (franja !== 'pm') salida.add((h % 12) * 60 + min);
    if (franja !== 'am') salida.add(((h % 12) + 12) * 60 + min);
  };
  for (const crudo of textos) {
    const t = crudo.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const patrones = [
      /\b(\d{1,2})[:.h](\d{2})\b\s*(?:(de la manana|a\.?\s*m\b\.?)|(de la (?:tarde|noche)|p\.?\s*m\b\.?))?/g,
      /\b(\d{1,2})()\s*(?:(de la manana|a\.?\s*m\b\.?)|(de la (?:tarde|noche)|p\.?\s*m\b\.?))/g,
      /\b(?:a las|las|a la|la)\s+(\d{1,2})()\b(?!\s*(?:de (?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)|anos|años|dias))\s*(?:(de la manana|a\.?\s*m\b\.?)|(de la (?:tarde|noche)|p\.?\s*m\b\.?))?/g,
    ];
    for (const re of patrones) {
      for (const m of t.matchAll(re)) poner(Number(m[1]), m[2] ? Number(m[2]) : 0, m[3] ? 'am' : m[4] ? 'pm' : null);
    }
  }
  return [...salida];
}

/**
 * (batería sobre f58a7706, 03 R5: «The assessment usually takes about 30 to 40 minutes», sin dato publicado): las
 * duraciones que dice un texto («30 minutos», «40 a 60 min», «1 hour»), como «número unidad» (minutos u horas). Es una forma de
 * la salida del modelo, para compararla con lo publicado; nunca se mira lo que escribió ella para entenderla. Pura.
 */
export function duracionesDe(texto: string): string[] {
  const salida = new Set<string>();
  const t = texto.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  for (const m of t.matchAll(/\b(\d{1,3})(?:\s*(?:a|-|–|to|y|o|or)\s*(\d{1,3}))?\s*(minutos?|mins?\b|minutes?|horas?|hours?|hrs?\b)/g)) {
    const unidad = m[3]!.startsWith('h') ? 'h' : 'min';
    salida.add(`${m[1]} ${unidad}`);
    if (m[2]) salida.add(`${m[2]} ${unidad}`);
  }
  return [...salida];
}

/** las frases del texto que hablan de la asesoría o de la cita (en español o en inglés), juntas. Pura. */
export function frasesDeLaAsesoria(texto: string): string {
  return (texto.match(/[^.!?\n]+[.!?]?/g) ?? []).filter((f) => /asesori|consulta|assessment|appointment|\bcita\b/i.test(f)).join(' ');
}

/** las duraciones del texto que no están en lo verificado (HECHOS, herramientas, el ESTADO, lo ya dicho). Pura. */
export function duracionesNoVerificadas(texto: string, verificado: string): string[] {
  const validas = new Set(duracionesDe(verificado));
  return duracionesDe(texto).filter((d) => !validas.has(d));
}

/** Las horas del texto que no están en lo verificado. Pura. */
export function horasNoVerificadas(texto: string, verificado: string): number[] {
  const validas = new Set(horasDe(verificado));
  return [...new Set(horasDe(texto))].filter((h) => !validas.has(h));
}
/** R10 (F3): el modelo no dio una respuesta usable ni al pedírsela otra vez. */
export const MOTIVO_SIN_JSON = 'sin_json';
/** El modelo no respondió (error, plazo, basura) o el revisor rechazó dos veces: el mensaje seguro y una persona con nota. */
export const MOTIVO_SIN_RESPUESTA_SEGURA = 'modelo_sin_respuesta';
/** R10 (F3): cómo llegó la respuesta final del modelo. */
export type FormatoRespuesta = 'json' | 'json_reintento' | 'texto' | 'cortado';
/** R10 (F3): lo que se le pide al reescribir. */
const PIDE_EL_JSON = 'Responde SOLO con el JSON de la respuesta final (texto, afirmaciones con su fuente, indicadores, riesgo y tema).';
/** R10 (F3): una corrección escrita para el camino actual termina en «Solo el texto para ella»: en el cerebro, sin eso. Pura. */
export function sinSoloElTexto(correccion: string): string {
  return correccion.replace(/\s*Solo el texto para ella\.?\s*$/u, '').trim();
}
/**
 * R10 (F3): el tope de salida de cada petición del cerebro (el JSON lleva el texto y sus afirmaciones, que lo repiten en
 * parte; con 400 se cortaba). (latencia): 900. Medido con el modelo real en los casos 2, 5 y 10, la respuesta
 * final más larga fue de 378 tokens; el tope solo acota lo que tarda una salida que se va de largo (una salida de 1.200
 * tokens, a 35-60 tokens por segundo, son 20 s o más: el plazo entero del turno).
 */
export const MAX_TOKENS_CEREBRO = 900;
/** (latencia): cuánto se espera, como mucho, a los horarios adelantados (corren a la vez que los HECHOS). */
export const PLAZO_HORARIOS_ADELANTADOS_MS = 1_500;
/**
 * (latencia, sandbox: 6 de 11 turnos medidos con el modelo real): con `response_format: json_object` y el
 * historial en texto plano, DeepSeek devolvía SOLO ESPACIOS en la primera petición del turno (5 de 5 en la medición del
 * caso 5) y el turno gastaba otra petición pidiéndole el JSON. Con este aviso como ÚLTIMO mensaje de cada petición (no se
 * guarda: el prefijo en caché no cambia), 5 de 5 llegaron como el JSON y las herramientas se siguieron pidiendo igual.
 * El texto es el medido: con «pide en esta misma respuesta todas las que hagan falta», registrar_datos se pedía 1 de 5
 * veces en el caso 10 (con este, 5 de 5); con «llámalas, todas juntas», pedía buscar_servicio de más (4 de 5 en el
 * caso 2, una vuelta más).
 */
export const RECORDATORIO_RESPUESTA = 'Responde ahora: si necesitas una herramienta, llámala; si no, SOLO el JSON de la respuesta final, empezando por {.';
/** El mismo aviso en la última vuelta (sin herramientas). */
export const RECORDATORIO_RESPUESTA_CERRAR = 'Responde ahora SOLO con el JSON de la respuesta final, empezando por {.';
/**
 * (latencia, caso 2: el modelo tenía su respuesta, llegó «no hay algo más económico?», se regeneró y venció el
 * plazo): con menos que esto por delante, un mensaje nuevo no se une al turno (se responde en el suyo) y no empieza otra
 * generación por una corrección (sale la mejor respuesta que haya).
 */
export const MARGEN_OTRA_GENERACION_MS = 6_000;
/**
 * (latencia): el revisor y su reescritura tienen su PROPIO presupuesto, que empieza cuando hay una candidata; ya no se
 * comen el plazo de la generación principal (antes, un turno de 5 vueltas dejaba al revisor sin tiempo y salía el respaldo).
 */
export const PLAZO_REVISION_MS = 9_000;
/** la fuente que cita el modelo para los horarios adelantados, y la cabecera de su bloque. */
export const FUENTE_HORARIOS = 'HORARIOS';
export const CABECERA_HORARIOS = 'HORARIOS DISPONIBLES (ya consultados por el sistema):';
/** S3a: regeneraciones por mensajes nuevos llegados mientras se generaba. */
export const REINICIOS_MAX = 2;

/** Lo que el cerebro necesita de la memoria de siempre (`MemoriaHistorial`): los valores de los datos, en Redis volátil. */
export interface MemoriaDatosCerebro {
  datosAgendaRecordados(conversacionId: string): Promise<DatosValidados | null>;
  recordarDatosAgenda(conversacionId: string, datos: DatosValidados): Promise<void>;
  olvidarDatosAgenda(conversacionId: string): Promise<void>;
  /** Sandbox (caso 3): los datos del beneficiario, para el panel del sandbox (mismo olvido). Opcional. */
  recordarDatosBeneficiario?(conversacionId: string, beneficiario: { relacion: string; datos: DatosValidados }): Promise<void>;
}

/** Lo que el revisor recibe para juzgar una candidata. Todo seudonimizado o sin valores. */
export interface MaterialRevisor {
  /** Los tramos: cada bloque de mensajes de la persona entre dos respuestas del agente (seudonimizados), y el actual completo. */
  tramos: { persona: string[]; agente: string | null }[];
  tramoActual: string[];
  candidata: string;
  /** Lo que registrar_datos aceptó, rechazó (motivo) y lo que falta en este turno. Sin valores. */
  datosRegistrados: Efectos['registros'];
  /** Los datos registrados de la conversación con sus marcadores consistentes (el tipo de documento, en claro: no identifica). */
  valores: { nombres: string | null; apellidos: string | null; tipoDocumento: string | null; numeroDocumento: string | null; edad: string | null };
  /** El bloque ESTADO al cierre de la generación. */
  estado: string;
  /** Las herramientas de este turno y lo que devolvieron (los argumentos de registrar_datos, tapados). */
  herramientas: Efectos['llamadas'];
  /** Lo que el agente dice sin herramienta (valor de la asesoría, dirección, horario) y los HECHOS: fuente válida. */
  informacionNegocio?: string[];
  /** El turno pasa a una persona: lo decidió el agente (o una red de seguridad); el revisor no lo juzga. */
  traspasoAceptado?: boolean;
  /** R10: `cerebro` = el esquema único de marcadores ([DOC_n]…, la edad en claro; el nombre, [NOMBRE_n]). */
  identificadores?: 'cerebro';
  /** los mismos hechos que tiene el agente (fecha y hora del negocio, calendario, horarios verificados, política de datos). */
  hechosDelSistema?: HechosDelSistema;
  /** R16 (caso fijo 7): los datos de la persona que vinieron de su ficha del CRM (de otra conversación), no de esta. */
  deLaFicha?: ('nombre' | 'apellido' | 'tipoDocumento' | 'numeroDocumento' | 'edad')[];
}
/** R6 (H14): lo que gastó el revisor en una revisión (sus llamadas al modelo y sus tokens). */
export interface UsoRevisor {
  llamadas: number;
  tokensEntrada: number;
  tokensSalida: number;
}
/** `motivos` (R6, H14): por qué rechazó (códigos, sin textos de ella), para las marcas del turno. */
export type VeredictoRevisor = ({ ok: true; origen?: 'codigo' | 'modelo' } | { ok: false; correcciones: string[]; motivos?: string[] }) & { uso?: UsoRevisor; observaciones?: string[] };
export interface PuertoRevisor {
  revisar(material: MaterialRevisor): Promise<VeredictoRevisor>;
}

export interface DependenciasCerebro {
  modelo: PuertoModelo;
  crm: CrmAgendaCerebro & FuenteCatalogoCrm;
  estado: PuertoEstadoCerebro;
  memoria: MemoriaDatosCerebro;
  /** Opcional: sin él, `ConocimientoDelCrm` sobre `crm` con `cacheConocimiento` (solo el CRM, nunca los JSON locales). */
  conocimiento?: PuertoConocimiento;
  /** la última respuesta buena del CRM (memoria y base del agente), compartida por los turnos. Sin ella, una en memoria. */
  cacheConocimiento?: CacheConocimientoCrm;
  revisor?: PuertoRevisor;
  /** R6 (H3): lo que ella escribió en turnos anteriores, en claro, para el anclaje de registrar_datos (Redis volátil). */
  mensajes?: PuertoMensajesCerebro;
  /** R6 (H8): `AGENTE_CEREBRO_SEUDONIMIZA=encendido`: documento, celular y correo con marcadores;, también los nombres de persona ([NOMBRE_n]). */
  seudonimiza?: boolean;
  log?: { warn(m: string): void };
  /** Fase T: si el revisor se usa cuando el turno no dice nada (el entorno). Sin él, con `revisor` presente se usa. */
  revisorEncendido?: boolean;
  /** (latencia): adelantar los horarios cuando la conversación va hacia agendar (por defecto, sí). */
  adelantarHorarios?: boolean;
  /** (Datos para agendar): exigir los datos obligatorios antes de apartar y de pasar a una persona (por defecto, sí). */
  exigirDatos?: boolean;
  /** («Probar» del CRM): las herramientas con efecto se simulan y la traza lo dice. */
  simulado?: boolean;
  /** Fase T: el entorno deja el cerebro apagado (solo el panel del CRM lo enciende por turno). */
  apagadoPorEntorno?: boolean;
  /**
   * Fase T: el tope `LLM_TURNOS_CONVERSACION` (turnos con el modelo por conversación en 24 h; medición, no lenguaje).
   * Llegado el tope, el cerebro no llama al modelo y devuelve `null` (responde el camino de siempre, que aplica el mismo tope).
   */
  topeTurnos?: { maximo: number; contar(conversacionId: string): Promise<number> };
}

/**
 * Tras un traspaso del agente, mientras ninguna asesora tomó el control (lo comprueba casos-turno con las señales del
 * panel): el agente sigue atendiendo ( y ). `motivo`: por qué se pasó. `crisis`: el traspaso fue por riesgo
 * vital (alguien que quiere morir): la acompaña sin volver a la venta.
 */
export interface TrasTraspaso {
  motivo: string | null;
  crisis: boolean;
}

export interface EntradaCerebro {
  conversacionId: string;
  /** Los mensajes del cliente de este turno (la ráfaga incluida), en claro, tal como llegaron. */
  mensajes: readonly string[];
  /** El historial seudonimizado de la conversación (`MemoriaHistorial.leer`). */
  historial: readonly EntradaHistorial[];
  /**
   * las notas de campaña del CRM que estaban en el historial («[Campaña que el negocio le envió a esta
   * persona] …»), apartadas por `turno`: van al modelo como un aviso del sistema y NO cuentan como respuesta del agente (ni
   * para el primer mensaje, ni como la pregunta pendiente, ni como algo ya dicho).
   */
  campanas?: readonly string[];
  /**
   * las notas internas del equipo que estaban en el historial («[Nota interna del equipo · …] …»), apartadas
   * por `turno` (`separarNotasDelEquipo`): van al modelo en su aviso del sistema y NO cuentan como respuesta del agente.
   */
  notasEquipo?: readonly string[];
  contexto: ContextoAgente;
  /** Nombres que se seudonimizan (CRM, Chatwoot). */
  nombresConocidos?: readonly (string | null | undefined)[];
  idioma?: 'es' | 'en';
  /** `AGENTE_AGENDA_IA_CONFIRMA` (en producción, apagado: la IA aparta y una asesora confirma). */
  iaConfirma?: boolean;
  ahora?: Date;
  plazoMs?: number;
  /** El punto de la agenda que calcula casos-turno con las marcas del turno anterior, si lo pasa. */
  agendaReal?: EstadoAgendaValidador | null;
  /** Las marcas de las redes de seguridad del motor (solo escalan): riesgo vital y síntoma tras un servicio. */
  marcas?: MarcasGuarda;
  /** Envía la línea de emergencia en el momento (antes de llamar al modelo). Sin él, va al principio de la respuesta. */
  alAvisoInmediato?: (texto: string) => Promise<void>;
  /** S3a: los mensajes de la persona que llegaron mientras se generaba (`vigiaDeMensajesNuevos`). */
  mensajesNuevos?: () => Promise<readonly MensajeNuevo[]>;
  /** S3c: es el primer mensaje del agente en la conversación. Sin él, si el historial no tiene ninguna respuesta. */
  primerMensaje?: boolean;
  /** Fase T: el revisor en este turno según el panel del CRM. Sin él, el del entorno. */
  revisor?: boolean;
  /** Tras un traspaso, mientras ninguna asesora tomó el control (ver `TrasTraspaso`). */
  trasTraspaso?: TrasTraspaso;
  /**
   * (producción, conversación 3441): el primer turno después de que una persona del equipo devolvió la
   * conversación a la IA (lo detecta casos-turno con hechos: hubo un traspaso y la conversación volvió al bot). El traspaso
   * anterior se cierra en el estado (`cerrarTraspasoAlVolver`) y el ESTADO lleva «Al volver de una persona» del CRM.
   */
  vueltaDePersona?: boolean;
  /**
   * el archivo que trae este turno según la visión (comprobante, otro, ilegible, sin leer o ninguno), para la
   * salvaguarda del protocolo del comprobante (`comprobanteQueFalta`). Ausente: no se sabe y nada cambia.
   */
  archivoDelTurno?: ArchivoDelTurno | null;
  /**
   * el mensaje de este turno era una nota de voz (ya transcrita). El modelo lo sabe por el aviso del turno
   * (auditoría: «no me llegan los audios» con la transcripción encendida).
   */
  notaDeVoz?: boolean;
  /**
   * la cita que una persona del equipo le confirmó por el chat, leída de Chatwoot en este turno
   * (`citaDichaPorElEquipo`). Se guarda en el estado: esos mensajes se leen una sola vez.
   */
  citaDelEquipo?: CitaDelEquipo | null;
  /**
   * la configuración publicada en el módulo IA del CRM, con la que se ARMA el
   * prompt (`armarPrompt`). Sin ella, los valores por defecto del agente.
   */
  configuracionIa?: ConfiguracionIaEfectiva | null;
  /** el id de Chatwoot del mensaje del turno (idempotencia de la solicitud de datos en el CRM). */
  mensajeId?: string;
  /** qué configuración del CRM leen las consultas («borrador» solo en «Probar»). */
  estadoConfiguracion?: 'publicada' | 'borrador';
  /**
   * (kill switch: «sin ejecución de acciones pendientes»): ¿está activo el corte del CRM? Se mira antes
   * de cada herramienta que cambia algo (apartar, registrar, pasar a una persona…); con el corte activo no se ejecuta. Si no
   * se puede mirar, se sigue (esas herramientas dependen del mismo CRM). Sin él, como antes.
   */
  corteActivo?: () => Promise<boolean>;
  /**
   * la conversación es un mensaje directo de Instagram o de Facebook (`red`); `sinCelular`: el CRM
   * no tiene el celular de la persona (`persona.conCelular === false`). Con él, un aviso del sistema le dice al modelo que
   * lo pida antes de apartar o confirmar una cita, y esas herramientas no lo hacen sin él. En WhatsApp no va.
   */
  canalRed?: { red: RedSocial; sinCelular: boolean };
  /**
   * Formulario de Meta («que lea toda la conversación desde el primer mensaje»): lo que ELLA escribió antes en
   * esta conversación y el modelo nunca vio (en su primera respuesta: lo que contestó una persona del equipo o un mensaje
   * automático), en claro y en orden. Va al modelo seudonimizado como los mensajes del turno, para que registre con
   * registrar_datos lo que ya dio y no se lo pida; y al anclaje de los datos. Nunca se guarda.
   */
  anterioresDeElla?: readonly string[];
  /**
   * Revisión de datos: el agente SOLO lee lo que ella escribió y registra lo que falta en su ficha con
   * registrar_datos (y busca el servicio que nombró). No responde, no aparta, no pasa a nadie, no cambia etiquetas ni el
   * estado de la conversación (`CerebroHerramientas.revisarDatos`).
   */
  soloDatos?: boolean;
}

/** Lo que ve el modelo en la revisión de datos (`soloDatos`): sin las instrucciones de la conversación. */
export const INSTRUCCIONES_REVISION_DATOS = [
  'Eres el asistente del negocio en MODO REVISIÓN DE DATOS: nadie lee tu texto y no le escribes al cliente.',
  'Lee TODO lo que ella escribió (el último mensaje de usuario reúne sus mensajes de la conversación, del más antiguo al más reciente) y, con registrar_datos, registra los datos SUYOS que el ESTADO no tiene: nombres, apellidos, tipo y número de documento, fecha de nacimiento o edad, correo, ciudad o dirección. Usa los marcadores tal cual ([DOC_1], [FECHA_1], [NOMBRE_1]…).',
  'Nunca cambies lo que ya está guardado (no uses corrige). Si los datos son de otra persona (su hija, su mamá…) no registres nada.',
  'Si nombró un servicio del negocio, búscalo con buscar_servicio.',
  'Cuando termines, responde solo con el JSON {"texto": ""}.',
].join('\n');
/** Las herramientas de la revisión de datos: registrar y buscar el servicio (nada que escriba al cliente). */
export const HERRAMIENTAS_REVISION_DATOS: readonly string[] = ['registrar_datos', 'buscar_servicio'];

/** Lo que dejó la revisión de datos de una conversación (sin valores). */
export interface ResultadoRevisionDatos {
  /** Por qué no se revisó (`null`: se revisó). */
  motivo: 'sin_persona' | 'sin_mensajes' | 'omitida' | null;
  /** Los campos que quedaron (o quedarían, simulando) en su ficha. */
  campos: string[];
  /** Los campos que el modelo propuso y no se aceptaron (no estaban escritos, chocaban con lo guardado…). */
  rechazados: string[];
  llamadas: number;
  tokens: number;
}

export interface MedidasCerebro {
  caracteresInstrucciones: number;
  caracteresEstado: number;
  caracteresHerramientas: number;
  /** Caracteres de cada petición al modelo (mensajes + herramientas). */
  porLlamada: number[];
  turnoEnClaro: boolean;
}

export interface ResultadoCerebro {
  texto: string;
  escalar: boolean;
  /** Etiqueta y nota sin pasar la conversación (una nota para el equipo, una revisión sin veredicto). */
  marcar: boolean;
  motivo: string | null;
  nota: string | null;
  flags: string[];
  llamadas: number;
  tokensEntrada: number;
  tokensSalida: number;
  historial: EntradaHistorial[];
  estado: EstadoCerebro;
  revisiones: number;
  medidas: MedidasCerebro;
  /** S3a: los mensajes nuevos que esta respuesta ya respondió (quien llama los marca como respondidos). */
  mensajesNuevos: MensajeNuevo[];
  /** S3a: los datos validados al cierre del turno, SOLO en memoria. `null` sin datos. */
  datos: DatosValidados | null;
  /** (transparencia): lo que el turno aporta a su traza, seudonimizado. */
  traza: DatosTrazaCerebro;
  /** el abuso que clasificó el modelo, ya sin lo protegido (riesgo, salud, queja, pedir una persona), o `null`. */
  abuso: MotivoAbuso | null;
  /** el material que sale detrás de la respuesta (enviar_material), salvo si el turno pasa a una persona. */
  material?: EnvioMaterial[];
}

/** Lo que generó el modelo, o el mensaje seguro del código cuando el modelo no dio una respuesta usable. */
export interface Candidata {
  texto: string;
  delCodigo: boolean;
}

/** ¿Es basura lo que devolvió el modelo? Vacío, sin letras, JSON, una llamada en texto o demasiado largo. Pura. */
export function esBasura(texto: string | null | undefined): boolean {
  const t = (texto ?? '').trim();
  // Rev. (revisión de conversaciones reales, la 5341: «Soy …, quiero aumento de labios y mentón» → «no alcancé a
  // confirmar bien esa respuesta»): una respuesta que empieza por su nombre seudonimizado («[NOMBRE_1], para los labios…») no es
  // basura; solo un JSON o una lista cruda lo son.
  return !t || !/\p{L}{2}/u.test(t) || /^\{/.test(t) || /^\[(?![A-Z]+(?:_\d+)?\])/.test(t) || /tool_call|function_call|<\|/.test(t) || t.length > MAX_CARACTERES_RESPUESTA;
}

/** La última pregunta de un texto (seudonimizado), corta, o `null`. Pura. */
export function ultimaPregunta(texto: string): string | null {
  const preguntas = texto.match(/[^.!?¿\n]*\?/g);
  const p = preguntas?.at(-1)?.trim();
  return p ? p.slice(0, 120) : null;
}

/** Los tramos del historial: cada bloque de mensajes de la persona y la respuesta del agente que lo cerró. Pura. */
export function tramosDelHistorial(historial: readonly EntradaHistorial[]): { persona: string[]; agente: string | null }[] {
  const tramos: { persona: string[]; agente: string | null }[] = [];
  let actual: string[] = [];
  for (const e of historial) {
    if (e.rol === 'user') actual.push(e.texto);
    else {
      tramos.push({ persona: actual, agente: e.texto });
      actual = [];
    }
  }
  if (actual.length) tramos.push({ persona: actual, agente: null });
  return tramos;
}

/** R6 (H10): «Wednesday, November 18 at 11:00 a.m.» (la ciudad). Pura. */
export function cuandoEnIngles(inicio: string, ahora: Date): string {
  const b = deInstante(inicio);
  if (!b) return inicio;
  const hoy = enZonaNegocio(ahora).fecha;
  const fecha = new Date(`${b.fecha}T12:00:00Z`);
  const dia = b.fecha === hoy ? 'today' : new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(fecha);
  const h = Math.floor(b.minutos / 60);
  const m = String(b.minutos % 60).padStart(2, '0');
  return `${dia} at ${h % 12 || 12}:${m} ${h < 12 ? 'a.m.' : 'p.m.'}`;
}

/** R6 (H10): el resumen con sus datos, en inglés (misma información que `textoResumenConDatos`). Pura. */
export function resumenEnIngles(inicio: string, d: DatosValidados | null, ahora: Date): string | null {
  if (!d || !datosParaLeer(d) || !deInstante(inicio)) return null;
  const nombre = (t: string | null) => (t ?? '').split(/\s+/).filter(Boolean).map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join(' ');
  return `I'll confirm your assessment for ${cuandoEnIngles(inicio, ahora)} for ${nombre(d.nombres)} ${nombre(d.apellidos)}, ${d.tipoDocumento} ${d.numeroDocumento}, ${d.edad} years old, at ${DATOS_NEGOCIO.direccion}. Shall I book it? Reply yes to confirm; if any detail is wrong, tell me which one and I'll fix it.`;
}

/**
 * El tono vigente del turno (`tonoVigente`: el del módulo IA publicado, si no `ajustes.tono` de la cuenta, si no el del
 * agente).: fija el trato de TODO texto, también de los que escribe el código. Pura.
 */
function tonoDeEntrada(entrada: Pick<EntradaCerebro, 'configuracionIa' | 'contexto'>): TonoVigente {
  return tonoVigente(entrada.configuracionIa, entrada.contexto.ajustes.tono);
}

/**
 * Cuándo le escribe una persona del equipo (un hecho del horario de atención): fuera de horario, con el día y la hora; con un
 * síntoma y la próxima atención lejos, la línea de urgencias. Lo usa el mensaje seguro del código. Pura.
 */
export function textoPasaAPersona(ahora: Date, opciones: { sensible?: boolean; sintoma?: boolean; idioma?: 'es' | 'en' } = {}): string {
  const cuando = cuandoEscribeUnaPersona(ahora);
  // el traspaso es interno. Sin «la conversación ya está con una persona» ni
  // «el equipo atiende el chat el martes…»: a quien pidió una persona, que su pedido quedó; con un síntoma fuera de horario,
  // la línea de urgencias.
  if (avisaUrgencias(cuando, opciones)) return opciones.idioma === 'en' ? TEXTO_URGENCIAS_FUERA_DE_HORARIO_EN : TEXTO_URGENCIAS_FUERA_DE_HORARIO;
  if (opciones.idioma === 'en') return 'Your request to talk to a person from our team is registered 🌸';
  return TEXTO_PASA_A_PERSONA;
}

/**
 * Formulario de Meta: ¿ya respondió el agente en esta conversación? Las notas de campaña y las del equipo que
 * guarda el historial no cuentan (como para el primer mensaje). Pura.
 */
export function yaRespondioElAgente(historial: readonly EntradaHistorial[]): boolean {
  const sinContexto = separarNotasDelEquipo(separarCampanas({ historial } as EntradaCerebro)).historial;
  return sinContexto.some((h) => h.rol === 'assistant');
}

/**
 * la nota de campaña del CRM tal como la guarda el historial (`agente-llm.ts`, `MARCA_CAMPANA_PARA_MODELO`).
 * Se aparta del historial: el modelo la recibe como un aviso del sistema (`avisoDeCampanas`). Pura.
 */
export function separarCampanas(entrada: EntradaCerebro): EntradaCerebro {
  const esCampana = (e: EntradaHistorial) => e.rol === 'assistant' && e.texto.startsWith(MARCA_CAMPANA_PARA_MODELO);
  const campanas = entrada.historial.filter(esCampana).map((e) => e.texto);
  if (!campanas.length) return entrada;
  return { ...entrada, historial: entrada.historial.filter((e) => !esCampana(e)), campanas: [...(entrada.campanas ?? []), ...campanas].slice(-3) };
}

/**
 * las notas internas del equipo tal como las guarda el historial (`agente-llm.ts`, `entradaDeNota`) se apartan
 * del historial: el modelo las recibe en su aviso del sistema (`avisoDeNotasEquipo`). Pura.
 */
export function separarNotasDelEquipo(entrada: EntradaCerebro): EntradaCerebro {
  const { historial, notas } = separarNotasEquipo(entrada.historial);
  if (!notas.length) return entrada;
  return { ...entrada, historial, notasEquipo: [...(entrada.notasEquipo ?? []), ...notas] };
}

/** el aviso del sistema con las campañas (como mucho las 3 últimas). Contexto, nunca fuente de condiciones. Pura. */
export function avisoDeCampanas(campanas: readonly string[]): string {
  return [
    '[Aviso del sistema, no es del cliente] Antes de escribir, el negocio le envió a esta persona por WhatsApp esta campaña (fuera de esta conversación). Úsala para entender a qué responde; NO es fuente: de ahí no confirmas ni repites precios, porcentajes, descuentos, regalos, códigos ni condiciones (solo valen las promociones vigentes de H-PROMO).',
    ...campanas,
  ].join('\n');
}

/**
 * el aviso del sistema por Instagram o Facebook cuando el negocio no tiene el celular de la persona: pedirlo para
 * agendar, junto con los otros datos, y nunca si no. Pura.
 */
export function avisoDeCelularRed(red: RedSocial): string {
  return `[Aviso del sistema, no es del cliente] Esta conversación es por ${NOMBRE_RED[red]} y el negocio no tiene el número de celular de esta persona. Antes de apartar o confirmar una cita, pídele su número de celular (el de WhatsApp) en el mismo mensaje en que le pides los otros datos que falten. Si no va a agendar, no se lo pidas.`;
}

/**
 * R7 (H-R7-6, coste): el modelo ve las últimas HISTORIAL_MODELO_MAX entradas del historial, empezando por un mensaje de
 * ella. Lo de antes ya está en el ESTADO (datos, horarios, reserva, servicio). Pura.
 */
export const HISTORIAL_MODELO_MAX = 16;
export function historialParaElModelo(historial: readonly EntradaHistorial[]): EntradaHistorial[] {
  const ultimos = historial.slice(-HISTORIAL_MODELO_MAX);
  const desde = ultimos.findIndex((e) => e.rol === 'user');
  return desde < 0 ? [] : ultimos.slice(desde);
}

const pesosCop = (cop: number) => `$${cop.toLocaleString('es-CO')}`;
const tamano = (mensajes: readonly MensajeModelo[], herramientas: readonly Herramienta[]) =>
  mensajes.reduce((n, m) => n + (m.content?.length ?? 0) + JSON.stringify(m.tool_calls ?? '').length, 0) + (herramientas.length ? JSON.stringify(herramientas).length : 0);
/** Un marcador sin resolver en el texto final ([DOC_1], [NOMBRE]…): un hecho de la forma del texto, no del lenguaje. */
const MARCADOR = /\[[A-Z]+(?:_\d+)?\]/;
/**
 * cómo usa el modelo los nombres protegidos. Va solo cuando hay alguno (después del ESTADO, fuera del prefijo
 * en caché). El género no se deduce del marcador: que se guíe por cómo escribe ella.
 */
export const AVISO_NOMBRES =
  '[Aviso del sistema] Nombres protegidos: cada palabra de un nombre es un [NOMBRE_n] (mismo número, misma palabra). Escríbelos tal cual: el sistema pone el real. Al registrar, como en Colombia: con cuatro, dos nombres y dos apellidos («de», «la» van con el apellido); con tres o si dudas, confírmale cuáles son sus apellidos (con los marcadores). No dicen si es mujer u hombre.';
/** Herramientas que cambian algo (la cita, los datos, una nota o el traspaso): un turno con ellas es un turno con riesgo. */
const CON_EFECTO: ReadonlySet<string> = new Set(['apartar_horario', 'liberar_horario', 'confirmar_cita', 'pasar_a_asesora']);
/** (latencia): las consultas que no tocan el estado del turno (ni el servicio, ni los horarios ofrecidos). */
const SOLO_CONSULTA: ReadonlySet<string> = new Set(['datos_negocio', 'consultar_reglas', 'consultar_guia', 'consultar_servicio', 'consultar_profesionales']);
/** Los temas que el modelo clasifica como riesgosos para el revisor (; precio y agenda los verifica el código). */
const TEMAS_CON_RIESGO: ReadonlySet<TemaTurno> = new Set(['sensible', 'queja', 'persona']);

/**
 * Una sesión del cerebro para un turno. `generarCandidata(correcciones)` corre el bucle de herramientas; las siguientes
 * veces sigue la misma conversación con las correcciones como mensaje del sistema (las herramientas ya ejecutadas no se
 * repiten; el tope de herramientas es del turno).
 */
export class SesionCerebro {
  readonly mensajes: MensajeModelo[] = [];
  readonly efectos: Efectos = efectosVacios();
  readonly medidas: MedidasCerebro;
  llamadas = 0;
  herramientasUsadas = 0;
  tokensEntrada = 0;
  tokensSalida = 0;
  private readonly ctx: ContextoHerramientas;
  private readonly mapa: Record<string, string>;
  private herramientas: readonly Herramienta[] = HERRAMIENTAS_CEREBRO;
  /** R17: los textos de negocio del negocio (CRM) que van en las herramientas y en el ESTADO. */
  private textos!: TextosNegocio;
  /** Las marcas de las redes de seguridad del turno (solo escalan): las del motor y las que suma el `riesgo` del modelo. */
  readonly marcas: MarcasGuarda;
  /** Dónde va el bloque ESTADO en `mensajes`. */
  private indiceEstado = 0;
  /**
   * el aviso con las notas internas del equipo (`null`: no hay) y su texto: no es fuente de horas, cifras ni
   * promociones, y la salida que las delata o las copia se reescribe (`verificarHechos`).
   */
  private mensajeNotas: MensajeModelo | null = null;
  private textosNotas: string[] = [];
  /** U3: la corrección de lo que afirmó sin una fuente de este turno. */
  private correccionRespaldo: string | null = null;
  /** U2: los HECHOS de este turno. */
  hechos: Hecho[] = [];
  /** U3: la última respuesta estructurada del modelo, o `null` si vino en texto plano. */
  private ultimaEstructura: RespuestaEstructurada | null = null;
  /** el prompt armado en este turno (con sus secciones y de dónde sale cada una). */
  prompt!: PromptArmado;
  /** el cupo apartado en un turno con un síntoma suyo, que se libera antes de reescribir o al cerrar. */
  private porLiberar: string | null = null;
  /** la corrección de un día de atención mal dicho (con el calendario). */
  private correccionDia: string | null = null;
  /** Evidencia v2 (caso 10): lo que todavía falta cuando el texto dijo que ya tiene todos sus datos. */
  private correccionDatosCompletos: string | null = null;
  /** El riesgo que el modelo declaró en este turno: el MAYOR de todas sus respuestas (nunca baja). */
  riesgo: Riesgo | null = null;
  /** El tema que el modelo declaró en su última respuesta (para el revisor). */
  tema: TemaTurno | null = null;
  /** el abuso que clasificó el modelo en su última respuesta. */
  abuso: AbusoTurno | null = null;
  /** R10 (F3): cómo llegó la última respuesta final del modelo. */
  formatoFinal: FormatoRespuesta | null = null;
  /** El motivo de la última verificación que rechazó (para pedir la corrección). */
  ultimoMotivoRechazo: string | null = null;
  /** Los motivos de la verificación de hechos que rechazaron una candidata en este turno (para las marcas). */
  readonly rechazosVerificacion: string[] = [];
  /** R6 (H14): por qué rechazó el revisor en este turno, sin textos de ella. */
  readonly motivosRevisor: string[] = [];
  /** R6 (H14): las llamadas al modelo del revisor y sus tokens (cuentan en el turno). */
  llamadasRevisor = 0;
  /** Lo que escribió en este turno, seudonimizado (crece con los mensajes nuevos absorbidos). Va al historial. */
  textoSeudonimizado: string;
  /** Los mensajes de este turno en claro (los de la entrada y los nuevos absorbidos). Nunca salen de aquí sin tapar. */
  readonly mensajesTurno: string[];
  private readonly enClaro: boolean;
  /** R10: los marcadores de identificadores de este turno (valor real → solo en memoria). */
  private readonly identificadores: Record<string, string>;
  private readonly camposFicha: Record<string, string>;
  /** la ficha del CRM del turno (con lo capturado al empezar), para decidir qué más va a ella al cerrar. */
  readonly fichaDelTurno: FichaLeida | null;
  /** Formulario de Meta: lo que ella escribió antes y el modelo no vio (en claro, solo en memoria del turno). */
  readonly anterioresDeElla: readonly string[];
  /** Formulario de Meta: lo de antes llevó marcadores ([DOC_n]…): el aviso de cómo registrarlos va aunque el turno no los lleve. */
  private marcadoresDeAntes = false;
  /**
   * con la seudonimización, los nombres de persona como [NOMBRE_n] hacia el modelo y el revisor (`paraEnviar`,
   * `materialConIdentificadores`); de vuelta, el nombre real para ella y en las herramientas. `null` sin la seudonimización.
   */
  readonly nombres: NombresSeudonimos | null;

  constructor(
    private readonly deps: DependenciasCerebro,
    readonly entrada: EntradaCerebro,
    estado: EstadoCerebro,
    datos: DatosValidados | null,
    private plazo: AbortSignal,
    anteriores: readonly MensajeAnterior[] = [],
    /** la ficha del CRM leída al empezar el turno y lo que ya se sabía de antes (para confirmarlo). */
    ficha: FichaLeida | null = null,
    private readonly deAntes: DeAntes = {},
    fichaBeneficiario: FichaLeida | null = null,
  ) {
    // R16 (caso fijo 7): los valores de su ficha del CRM, para que el revisor cuente como dado lo que ya está ahí.
    this.camposFicha = Object.fromEntries(Object.entries(ficha?.campos ?? {}).map(([k, c]) => [k, String(c.valor ?? '')]));
    this.fichaDelTurno = ficha;
    const ahora = entrada.ahora ?? relojAgenda.ahora();
    this.mensajesTurno = [...entrada.mensajes];
    const juntos = entrada.mensajes.join('\n');
    this.marcas = { ...(entrada.marcas ?? {}) };
    const nombres = [...perfilesLimpios(entrada.nombresConocidos), datos?.nombres, datos?.apellidos];
    const s = seudonimizar(juntos, nombres, { fechasDeAgenda: true, documento: datos?.numeroDocumento ?? null, edad: datos?.edad ?? null, nombreParaRestaurar: this.nombreDePila(datos) });
    this.mapa = s.mapa;
    // Formulario de Meta: lo que ella escribió antes y el modelo no vio también ancla sus datos.
    const deAntesSinVer = (entrada.anterioresDeElla ?? []).map((t) => t.trim()).filter(Boolean);
    this.anterioresDeElla = deAntesSinVer;
    if (deAntesSinVer.length) anteriores = [...deAntesSinVer.map((texto) => ({ texto, pidio: '' })), ...anteriores];
    // R10: con la seudonimización, UN solo esquema de marcadores en el turno, el historial y el revisor: el documento,
    // el celular y el correo como [DOC_n], [TEL_n] y [CORREO_n]; la edad, en claro; el nombre, [NOMBRE_n] al enviar.
    this.identificadores = deps.seudonimiza ? mapaDeIdentificadores(datos?.numeroDocumento ?? null, anteriores.map((m) => m.texto)) : {};
    this.textoSeudonimizado = deps.seudonimiza ? taparIdentificadores(juntos, this.identificadores).texto : s.texto;
    // Con la seudonimización (producción), el mensaje va siempre al modelo con la edad en claro, el nombre como [NOMBRE_n] y los
    // identificadores con marcadores: así puede registrar el nombre desde el primer mensaje (punto 8). Sin ella, como
    // antes: en claro solo con la agenda en curso o si el mensaje trae un dato que la seudonimización tapó.
    const agendaEnCurso = estado.ofrecidas.length > 0 || estado.reserva !== null || Boolean(datos && (datos.nombres || datos.numeroDocumento || datos.edad !== null));
    const enClaro = !estado.confirmada && (Boolean(deps.seudonimiza) || agendaEnCurso || s.texto !== juntos);
    this.enClaro = enClaro;
    const preguntaPendiente = [...entrada.historial].reverse().find((e) => e.rol === 'assistant')?.texto ?? null;
    this.ctx = {
      conversacionId: entrada.conversacionId,
      contexto: entrada.contexto,
      crm: deps.crm,
      conocimiento: deps.conocimiento ?? new ConocimientoDelCrm(deps.crm, deps.cacheConocimiento),
      estado,
      datos,
      // S3a: el mismo arreglo que crece si llegan mensajes nuevos (el anclaje de registrar_datos los ve).
      mensajesEnClaro: this.mensajesTurno,
      // R6 (H3): lo que escribió en turnos anteriores (en claro, solo para el anclaje).
      mensajesAnteriores: anteriores,
      ...(deps.seudonimiza ? { marcadoresEnClaro: this.identificadores } : {}),
      // Instagram o Facebook, y si falta su celular para apartar o confirmar.
      ...(entrada.canalRed ? { canalRed: entrada.canalRed } : {}),
      // R6 (H4): lo que ya vio (lo ofrecido en un turno anterior); apartar_horario solo elige entre esto.
      ofrecidasVistas: estado.ofrecidas.map((o) => ({ ...o })),
      preguntaPendiente,
      ahora,
      iaConfirma: entrada.iaConfirma !== false,
      efectos: this.efectos,
      ...(deps.exigirDatos === false ? { exigirDatos: false } : {}),
      ...(deps.simulado ? { simulado: true } : {}),
      ...(entrada.marcas?.sensible ? { sintoma: true } : {}),
      // Sandbox (caso 07): con una crisis o una urgencia en curso, la agenda no se toca (herramientas.ts).
      urgenciaEnCurso: () => this.urgenciaEnCurso(),
      ...(entrada.archivoDelTurno !== undefined ? { archivoDelTurno: entrada.archivoDelTurno } : {}),
      // los servicios del agente (CRM o por defecto), las solicitudes de datos y el mensaje del turno.
      servicios: new ServiciosConRespaldo(deps.crm as FuenteServiciosCrm, entrada.estadoConfiguracion ?? 'publicada'),
      fichaCrm: deps.crm as FuenteFichaCrm,
      personaFicha: personaDeLaFicha(entrada.contexto),
      ...(ficha?.faltan ? { fichaFaltan: ficha.faltan } : {}),
      // Formulario de Meta: lo que su ficha ya tiene (registrar_datos no pisa el correo, la ciudad ni la dirección).
      ...(ficha ? { fichaCampos: { ...ficha.campos } } : {}),
      ...(fichaBeneficiario ? { datosBeneficiario: unirFicha(null, fichaBeneficiario).datos, ...(fichaBeneficiario.faltan ? { fichaFaltanBeneficiario: fichaBeneficiario.faltan } : {}) } : {}),
      crmIa: deps.crm as FuenteServiciosCrm,
      mensajeId: entrada.mensajeId ?? null,
      // R18 (batería 24 y 36): ya pasó al equipo y ninguna asesora la tomó (otra nota por lo mismo no añade nada).
      ...(entrada.trasTraspaso ? { trasTraspaso: { motivo: entrada.trasTraspaso.motivo } } : {}),
    };
    // R17: lo de negocio publicado en el CRM que va en pasar_a_asesora y en el ESTADO (cuándo va, lo decide el código).
    this.textos = textosNegocio(entrada.configuracionIa ?? null);
    this.herramientas = herramientasCerebro(this.textos);
    // Revisión de datos: solo registrar y buscar el servicio.
    if (entrada.soloDatos) this.herramientas = this.herramientas.filter((h) => HERRAMIENTAS_REVISION_DATOS.includes(h.function.name));
    // R18: lo que le dice al pasarla (CRM) también en lo que devuelven las herramientas de traspaso y de nota.
    this.ctx.textos = this.textos;
    // las ventanas por día del horario publicado en el CRM (sin él, las de motor/negocio.ts), para el ESTADO y las herramientas.
    this.ctx.ventanas = horarioDelEquipo(entrada.configuracionIa?.horarioLaboral, horarioAtencion());
    // el prompt, armado con lo publicado en el CRM (estructura y salvaguardas del código, comportamiento del negocio).
    this.prompt = armarPrompt({ config: entrada.configuracionIa ?? null, costoAsesoriaCop: entrada.contexto.ajustes.costoAsesoriaCop, idioma: entrada.idioma, iaConfirma: this.ctx.iaConfirma, tonoCuenta: entrada.contexto.ajustes.tono });
    const instrucciones = entrada.soloDatos ? INSTRUCCIONES_REVISION_DATOS : this.prompt.texto;
    this.ctx.guias = this.prompt.guias;
    // los nombres que ya se saben y los que ella dio (en el historial y en este turno), antes de la primera
    // llamada. Cada turno se arma igual desde las mismas fuentes (nada de esto se guarda).
    this.nombres = deps.seudonimiza ? new NombresSeudonimos() : null;
    if (this.nombres) {
      this.conocerNombres();
      let pidio = '';
      for (const e of entrada.historial) {
        if (e.rol === 'assistant') pidio = loQuePidio(e.texto);
        else this.nombres.descubrir(e.texto, pidio);
      }
      for (const m of [...deAntesSinVer, ...this.mensajesTurno]) this.nombres.descubrir(taparIdentificadores(m, this.ctx.marcadoresEnClaro ?? {}).texto, loQuePidio(preguntaPendiente));
    }
    const bloque = this.bloqueEstado();
    this.mensajes.push({ role: 'system', content: instrucciones });
    // U3: el formato de la respuesta final (fijo: va antes del historial, con las instrucciones, para la caché del proveedor).
    // con el resumen del caso para la ficha (en el mismo JSON).
    this.mensajes.push({ role: 'system', content: `${FORMATO_RESPUESTA} ${FORMATO_RESUMEN_CASO}` });
    // lo que el negocio le mandó por fuera de Chatwoot, después del prefijo fijo (no toca la caché) y antes del historial.
    if (entrada.campanas?.length) this.mensajes.push({ role: 'system', content: avisoDeCampanas(entrada.campanas) });
    // por Instagram o Facebook sin su celular (y sin que lo haya dado en este turno), que lo pida para agendar. Va
    // después del prefijo fijo y de las campañas: la caché del proveedor no cambia.
    if (entrada.canalRed?.sinCelular && !entrada.mensajes.some((m) => celularEnTexto(m) !== null)) this.mensajes.push({ role: 'system', content: avisoDeCelularRed(entrada.canalRed.red) });
    // las notas internas del equipo, en el mismo lugar (sin notas, nada: el prompt no cambia). La hora es la
    // real (las notas llevan la de Chatwoot), no la del reloj de la agenda.
    const avisoNotas = avisoDeNotasEquipo(entrada.notasEquipo ?? [], new Date());
    if (avisoNotas) {
      this.mensajeNotas = { role: 'system', content: avisoNotas };
      this.mensajes.push(this.mensajeNotas);
      this.textosNotas = (entrada.notasEquipo ?? []).map((e) => leerEntradaDeNota(e)?.texto ?? '').filter(Boolean);
    }
    for (const e of historialParaElModelo(entrada.historial)) this.mensajes.push({ role: e.rol, content: e.texto });
    this.indiceEstado = this.mensajes.length;
    this.mensajes.push({ role: 'system', content: bloque });
    // Formulario de Meta: lo que ella escribió antes y el modelo no vio (su primera respuesta), tapado como el
    // mensaje del turno y con los mismos marcadores.
    if (deAntesSinVer.length) this.mensajes.push({ role: 'system', content: this.bloqueDeAntes(deAntesSinVer) });
    // Y si lo que escribió trae un formulario, qué es cada etiqueta y que lo registre antes de responder.
    if ([...deAntesSinVer, ...entrada.mensajes].some(pareceFormulario)) {
      this.mensajes.push({ role: 'system', content: AVISO_FORMULARIO });
      this.efectos.marcas.push('ficha:formulario');
    }
    this.mensajes.push({ role: 'user', content: enClaro || deps.seudonimiza ? this.paraElModeloEnClaro(juntos) : s.texto });
    this.medidas = { caracteresInstrucciones: instrucciones.length, caracteresEstado: bloque.length, caracteresHerramientas: JSON.stringify(this.herramientas).length, porLlamada: [], turnoEnClaro: enClaro };
  }

  /** Formulario de Meta: lo que ella escribió antes en esta conversación, para el modelo (con los marcadores del turno). */
  private bloqueDeAntes(textos: readonly string[]): string {
    const tapados = textos.slice(-MAX_ANTERIORES_DE_ELLA).map((t) => {
      const corto = t.length > CARACTERES_ANTERIOR_DE_ELLA ? `${t.slice(0, CARACTERES_ANTERIOR_DE_ELLA)}…` : t;
      if (!this.deps.seudonimiza) return corto;
      const x = taparIdentificadores(corto, this.ctx.marcadoresEnClaro ?? {});
      if (x.texto !== corto) this.marcadoresDeAntes = true;
      this.ctx.marcadoresEnClaro = x.mapa;
      return x.texto;
    });
    return `[Aviso del sistema] Lo que ella escribió antes en esta conversación (tú aún no lo habías leído; lo atendió el equipo o quedó sin respuesta), del más antiguo al más reciente:\n${tapados.map((t) => `- ${t.replace(/\s+/g, ' ')}`).join('\n')}\nSi ahí hay datos suyos que el ESTADO no tiene, regístralos con registrar_datos antes de responder y no se los vuelvas a pedir; si ahí nombró lo que busca (un servicio), es lo suyo: búscalo con buscar_servicio y no le preguntes qué le interesa.`;
  }

  /** R6 (H8): con la seudonimización, el documento, el celular y el correo con marcadores numerados; si no, tal cual. */
  private paraElModeloEnClaro(texto: string): string {
    if (!this.deps.seudonimiza) return texto;
    const t = taparIdentificadores(texto, this.ctx.marcadoresEnClaro ?? {});
    this.ctx.marcadoresEnClaro = t.mapa;
    if (t.texto === texto && !this.marcadoresDeAntes) return texto;
    this.mensajes.push({ role: 'system', content: '[Aviso del sistema, no es del cliente] Sus datos entre corchetes ([DOC_1], [TEL_1], [CORREO_1], [FECHA_1], [DIRECCION_1]) están protegidos: para registrarlos usa el marcador tal cual (numeroDocumento: "[DOC_1]"; su fecha de nacimiento, fechaNacimiento: "[FECHA_1]"). Si se los repites, escribe el marcador: el sistema pone el valor.' });
    return t.texto;
  }

  /**
   * los nombres que ya se saben, en orden fijo (los datos registrados, lo de su ficha del CRM, la persona del
   * CRM, el beneficiario, el acompañante y el contacto) y `extra` (lo que el modelo pasó como nombre a una herramienta).
   */
  conocerNombres(extra: readonly unknown[] = []): void {
    const n = this.nombres;
    if (!n) return;
    const d = this.ctx.datos;
    const b = this.ctx.datosBeneficiario;
    const p = this.entrada.contexto.persona;
    const fuentes: unknown[] = [d?.nombres, d?.apellidos, this.deAntes.nombres, this.deAntes.apellidos, this.camposFicha['nombres'], this.camposFicha['apellidos'], p.tipo === 'cliente' ? p.nombre : null, b?.nombres, b?.apellidos, ...extra];
    for (const v of fuentes) if (typeof v === 'string') n.conocer(v);
    // El nombre de un lead y el del contacto pueden ser el perfil de WhatsApp («Plan premium Lovers», «Mamá de Juan»): sin las
    // palabras corrientes ni un servicio (que el modelo necesita leer).
    for (const v of [p.tipo === 'cliente' ? null : p.nombre, ...(this.entrada.nombresConocidos ?? [])]) if (typeof v === 'string') n.conocer(v, true);
  }

  /**
   * lo que sale hacia el modelo en cada petición. Sin la seudonimización, los mensajes tal cual. Con ella, los
   * nombres de persona como [NOMBRE_n] en todo lo que no es el prefijo fijo (instrucciones, formato y HECHOS fijos, que son
   * del negocio y van en caché): historial, ESTADO, el mensaje del turno, las llamadas a herramientas y sus resultados. Si
   * hay alguno, el aviso de cómo usarlos, justo después del ESTADO. La conversación interna no cambia.
   */
  paraEnviar(): MensajeModelo[] {
    const n = this.nombres;
    if (!n) return this.mensajes;
    this.conocerNombres();
    const salida = this.mensajes.map((m, i): MensajeModelo => {
      // el aviso de las notas del equipo sí se tapa (lo escribió una persona; puede nombrar al cliente).
      if (m.role === 'system' && i < this.indiceEstado && m !== this.mensajeNotas) return m;
      return {
        ...m,
        content: m.content === null ? null : n.tapar(m.content),
        ...(m.tool_calls ? { tool_calls: m.tool_calls.map((l) => ({ ...l, function: { ...l.function, arguments: n.tapar(l.function.arguments) } })) } : {}),
      };
    });
    if (salida.some((m) => /\[NOMBRE_\d+\]/.test(`${m.content ?? ''}${JSON.stringify(m.tool_calls ?? '')}`))) {
      // (caso dorado): cuáles marcadores son nombres y cuáles apellidos, si la lista de pila lo sabe.
      const pista = pistaDeNombres(salida.filter((m) => m.role === 'user').map((m) => m.content ?? ''), n.mapa());
      this.hayPistaDeNombres = pista !== null;
      salida.splice(this.indiceEstado + 1, 0, { role: 'system', content: pista ? `${AVISO_NOMBRES}\n${pista}` : AVISO_NOMBRES });
    }
    return salida;
  }

  /** los argumentos de una llamada con los nombres reales; y lo que el modelo pasó como nombre, desde ya, conocido. */
  argumentosReales(argumentos: string): string {
    const n = this.nombres;
    if (!n) return argumentos;
    let reales = n.restaurarEnJson(argumentos);
    try {
      const a = JSON.parse(reales) as Record<string, unknown>;
      // si la lista de pila separa el nombre con certeza de otra forma («Carolina Ortiz» / «Vela»), se corrige: solo se
      // mueven palabras entre nombres y apellidos, en el mismo orden.
      if (typeof a['nombres'] === 'string' && (a['apellidos'] === undefined || typeof a['apellidos'] === 'string') && !a['corrige']) {
        const c = corregirSeparacion(a['nombres'], a['apellidos'] as string | undefined);
        if (c) {
          a['nombres'] = c.nombres;
          a['apellidos'] = c.apellidos;
          reales = JSON.stringify(a);
          this.efectos.marcas.push('cerebro:nombres_separados');
        }
      }
      this.conocerNombres([a['nombres'], a['apellidos']]);
    } catch {
      // Unos argumentos que no son JSON los rechaza la herramienta.
    }
    return reales;
  }

  /**
   * para qué persona se piden las promociones: la que identificó `contexto` (por el hash de su celular: cliente o
   * lead). El CRM la vuelve a leer y decide cuáles le aplican.
   */
  personaDePromociones(): { persona: { tipo: 'cliente' | 'lead'; id: string } } | null {
    const p = this.entrada.contexto.persona;
    if (!p?.id || (p.tipo !== 'cliente' && p.tipo !== 'lead')) return null;
    return { persona: { tipo: p.tipo, id: p.id } };
  }

  /** U2: los HECHOS del turno, con su id, en un mensaje de sistema justo después del ESTADO. Nunca lanza. */
  /** R19: el horario laboral publicado en el CRM, en palabras, o `null` (entonces el del código).: con domingos y festivos. */
  horarioDelCrm(): string | null {
    return horarioPublicadoCrm(this.entrada.configuracionIa?.horarioLaboral);
  }

  async cargarHechos(): Promise<void> {
    // (B): ¿el negocio encendió la lista de espera? Se pregunta al CRM a la vez que los hechos (una sola lectura por
    // turno, que también usa la nota de ver_horarios). Sin respuesta, apagada.
    const crm = this.ctx.crm as CrmAgendaCerebro;
    const listaEspera = crm.listaEsperaActiva && crm.listaEsperaAnotar ? crm.listaEsperaActiva().catch(() => false) : Promise.resolve(false);
    try {
      // (el conocimiento se consulta en vivo con herramientas): solo lo corto y estable (la ficha
      // del negocio, el índice del catálogo y lo que no se hace), en el prefijo. Ya no se eligen preguntas frecuentes ni
      // fichas de servicios por sinónimos o regex sobre lo que ella escribió: el modelo las busca con sus herramientas.
      const v = this.entrada.configuracionIa?.asesoria;
      this.hechos = (
        await hechosDelTurno({ mensajes: [], servicioActual: null, costoAsesoriaCop: this.costoAsesoria(), conocimiento: this.ctx.conocimiento, condicionesAsesoria: v && !v.porConfirmar ? v.condiciones : null, horario: this.horarioDelCrm(), promocionNoVigente: this.textos.promocionNoVigente, persona: this.personaDePromociones(), ahora: this.ctx.ahora, negocio: datosDelNegocio(this.entrada.configuracionIa) })
      ).filter((h) => esHechoFijo(h.id));
    } catch {
      this.hechos = [];
    }
    // Quién escribe, para la nota de una promoción que pidió y no le aplica.
    this.ctx.quienPidePromocion = this.personaDePromociones();
    // sin el CRM ni una respuesta anterior guardada, la marca del turno (la traza lista además el hecho H-SIN-CRM).
    if (this.hechos.some((h) => h.id === ID_SIN_CRM)) this.efectos.marcas.push('conocimiento:sin_crm');
    // con alguna promoción vigente con código, la herramienta para validarlo (solo entonces: el prompt de siempre no
    // crece) y, si ella ya validó alguna en esta conversación, el hecho del turno que lo dice.
    const conCodigo = this.hechos.filter((h) => h.id.startsWith('H-PROMO-') && h.servicio && h.requiereCodigo);
    if (conCodigo.length) {
      this.ctx.promocionesConCodigo = conCodigo.map((h) => ({ id: h.id, ref: h.ref ?? null }));
      this.ctx.personaPromociones = this.personaDePromociones()?.persona ?? null;
      this.herramientas = [...this.herramientas, HERRAMIENTA_VALIDAR_CODIGO_PROMOCION];
      this.medidas.caracteresHerramientas = JSON.stringify(this.herramientas).length;
      const validadas = new Set(this.ctx.estado.promocionesValidadas ?? []);
      const ids = conCodigo.filter((h) => h.ref && validadas.has(h.ref)).map((h) => h.id);
      if (ids.length) this.hechos.push(hechoCodigoValidado(ids));
    }
    // (fase 2): con material encendido en el CRM que aún no se le mandó, la herramienta para mandarlo (solo entonces:
    // el prompt de siempre no crece) y el hecho del turno con lo que hay y cuándo mandarlo.
    if (this.ctx.conocimiento.material) {
      const r = await this.ctx.conocimiento.material().catch(() => null);
      const enviados = new Set(this.ctx.estado.materialEnviado ?? []);
      const lista = (r?.valor ?? []).filter((m) => !enviados.has(m.clave));
      if (lista.length) {
        this.ctx.material = lista;
        this.herramientas = [...this.herramientas, HERRAMIENTA_ENVIAR_MATERIAL];
        this.medidas.caracteresHerramientas = JSON.stringify(this.herramientas).length;
        this.hechos.push(hechoMaterial(lista));
      }
    }
    // (B): con la lista de espera encendida en el CRM, la herramienta para anotarla (solo entonces: el prompt de siempre
    // no crece).
    this.ctx.listaEsperaActiva = await listaEspera;
    if (this.ctx.listaEsperaActiva) {
      this.herramientas = [...this.herramientas, HERRAMIENTA_LISTA_ESPERA];
      this.medidas.caracteresHerramientas = JSON.stringify(this.herramientas).length;
    }
    if (!this.hechos.length) return;
    // (costo; simulador: ~149.000 tokens de entrada por conversación): lo que no depende del mensaje (la ficha fija de
    // el negocio, el índice del catálogo y lo que no se hace) va en el PREFIJO, después de las instrucciones y el formato:
    // es idéntico en cada llamada y en cada conversación, y la caché del proveedor lo cobra como cacheado. Lo del turno
    // (preguntas frecuentes, fichas nombradas, lo que no se hace nombrado) va después del ESTADO.
    // una promoción de un público restringido (`delTurno`) va con el turno: no es igual para toda la cuenta.
    const fijos = this.hechos.filter((h) => esHechoFijo(h.id) && !h.delTurno);
    const delTurno = this.hechos.filter((h) => !esHechoFijo(h.id) || h.delTurno);
    if (fijos.length) {
      this.mensajes.splice(2, 0, { role: 'system', content: bloqueHechos(fijos) });
      this.indiceEstado += 1;
    }
    if (delTurno.length) this.mensajes.splice(this.indiceEstado + 1, 0, { role: 'system', content: bloqueHechos(delTurno) });
    this.efectos.fuentes.push('hechos');
  }

  /** (latencia): los horarios consultados antes del modelo (`null`: no se adelantaron). */
  horariosAdelantados: OfrecidaCerebro[] | null = null;

  /** Rev.: lo de antes de ella, para las redes que miran toda la conversación (dónde vive). */
  ellaAntes(): string[] {
    return this.mensajesAnterioresDeElla();
  }
  /** lo que ella escribió en los turnos anteriores (del historial; seudonimizado, solo para leer el contexto). */
  private mensajesAnterioresDeElla(): string[] {
    return this.entrada.historial.filter((h) => h.rol === 'user').slice(-4).map((h) => h.texto);
  }

  /**
   * (auditoría): los avisos del turno (`calidad-turno.ts`), justo después del ESTADO y solo si lo
   * que ella escribió toca una de las fallas medidas. Con una crisis, una urgencia, un síntoma en curso o la sospecha de uno
   * tras un servicio, ninguno. E2: si vive fuera de la ciudad o pide videollamada, los temas publicados de la asesoría
   * virtual van como HECHOS de este turno (fuente citable), sin tocar el prefijo de siempre. Nunca lanza.
   */
  async ponerAvisosDelTurno(): Promise<void> {
    try {
      const e = this.ctx.estado;
      const pago = idDeTema('hecho-h-010');
      // E4: pasar_a_asesora sabe si los medios de pago están publicados (entonces preguntarlos no pasa a una persona).
      this.ctx.mediosDePagoPublicados = this.hechos.some((h) => h.id === pago);
      const urgencia =Boolean(this.marcas.riesgoVital || this.marcas.sensible || this.marcas.sospechaAlerta) || this.urgenciaVigente() !== null || this.crisisEnCurso();
      if (urgencia) return;
      const turno = normalizar(this.mensajesTurno.join('\n'));
      // Rev.: una promoción que no está publicada en Promociones (las campañas salen por fuera del CRM). El turno pasa
      // al equipo desde ya, sin pedirle datos (así lo que le diga el modelo de que el equipo lo confirma es verdad).
      if (preguntaPorPromocion(turno) && !this.hechos.some((h) => h.id.startsWith('H-PROMO-'))) {
        this.promocionSinPublicar = true;
        if (!this.yaConElEquipo()) {
          // Si el CRM la encuentra en Promociones y no le aplica, el traspaso lleva su motivo y la nota dice cuál y por qué.
          const propia = await notaPromocionNoAplica('', this.ctx);
          this.efectos.traspaso = propia
            ? { motivo: MOTIVO_PROMOCION_NO_APLICA, nota: propia, flags: [FLAG_PROMOCION_AL_EQUIPO] }
            : { motivo: 'duda_sin_respuesta', nota: NOTA_PROMOCION_AL_EQUIPO, flags: [FLAG_PROMOCION_AL_EQUIPO] };
        }
      }
      // Los temas publicados de `claves` como HECHOS de este turno (fuente citable), sin tocar el prefijo; devuelve sus ids.
      const temasDelTurno = async (claves: readonly string[]): Promise<string[]> => {
        if (!this.ctx.conocimiento.temasFijos) return [];
        const temas = await this.ctx.conocimiento.temasFijos().catch(() => null);
        const elegidos = (temas?.valor ?? []).filter((t) => claves.includes(t.clave));
        const nuevos: Hecho[] = elegidos.map((t) => ({ id: idDeTema(t.clave), texto: `${t.tema}: ${t.valor.replace(/\s+/g, ' ').trim()}` })).filter((h) => !this.hechos.some((x) => x.id === h.id));
        if (nuevos.length) {
          this.hechos.push(...nuevos);
          this.mensajes.splice(this.indiceEstado + 1, 0, { role: 'system', content: bloqueHechos(nuevos) });
          this.efectos.fuentes.push('hechos');
        }
        return elegidos.map((t) => idDeTema(t.clave));
      };
      const hechosVirtual = pideVirtualOEstaFuera(turno) ? await temasDelTurno(TEMAS_ASESORIA_VIRTUAL) : [];
      // (B10): qué llevar, cómo prepararse o si puede ir acompañada, con lo publicado por el negocio.
      const hechosPreparacion = preguntaComoPrepararse(turno) ? await temasDelTurno(TEMAS_PREPARACION) : [];
      // (B2): la primera respuesta del agente en la conversación (como el saludo de S3c), salvo tras un traspaso.
      const primerTurno = !this.entrada.trasTraspaso && (this.entrada.primerMensaje ?? !this.entrada.historial.some((h) => h.rol === 'assistant'));
      const aviso = avisoDelTurno({
        mensajes: this.mensajesTurno,
        anteriores: this.mensajesAnterioresDeElla(),
        ahora: this.ctx.ahora,
        conHorarios: e.ofrecidas.length > 0 || Boolean(e.reserva),
        hechosVirtual,
        hechoMediosDePago: this.hechos.some((h) => h.id === pago) ? pago : null,
        ...(this.entrada.notaDeVoz ? { notaDeVoz: true } : {}),
        ...(this.marcas.medicamento ? { medicamento: true } : {}),
        ...(primerTurno ? { primerTurno: true } : {}),
        hechosPreparacion,
        ...(this.promocionSinPublicar ? { promocionSinPublicar: true } : {}),
      });
      if (!aviso) return;
      this.mensajes.splice(this.indiceEstado + 1, 0, { role: 'system', content: aviso });
      this.efectos.marcas.push('cerebro:avisos_turno');
    } catch {
      // Sin los avisos, el turno sigue como siempre.
    }
  }

  /**
   * ¿pregunta por su caso con un medicamento? La red del motor lo sospecha (`marcas.medicamento`) y el modelo lo
   * confirma con el tema «salud» (o no clasificó el turno: ante la duda, sí). Una crisis, una urgencia o un síntoma tienen
   * su propia red, que ya escala.
   */
  consultaPorSustancia(): boolean {
    return Boolean(this.marcas.medicamento) && (this.tema === 'sensible' || this.tema === null) && !this.escalaPorSeguridad();
  }

  /**
   * ¿pidió una persona y no se la pasó? La red del motor lo vio (`marcas.pidePersona`) y el modelo
   * clasificó el turno como «persona»; ni pasó en este turno ni estaba ya con el equipo.
   */
  pidePersonaSinPasar(tema: TemaTurno | null): boolean {
    const e = this.ctx.estado;
    const pide = Boolean(this.marcas.pidePersona) || pidePersona(this.mensajesTurno.join('\n'));
    return pide && tema === 'persona' && !this.efectos.traspaso && !this.entrada.trasTraspaso && !e.entregadaAAsesora && (e.traspasadaEnTurno === null || e.traspasadaEnTurno === undefined);
  }

  /** en este turno el modelo recibió cómo se separan los nombres que escribió (lista de nombres de pila). */
  hayPistaDeNombres = false;

  /** Rev.: pregunta por una promoción y no hay ninguna publicada (`ponerAvisosDelTurno`). */
  promocionSinPublicar = false;
  /** Rev.: salió el respaldo sin horarios ni acción que contar: el turno pasa al equipo (`cerrar`). */
  respaldoAlEquipo = false;

  /** lo que la IA ya dijo en esta conversación (de lo que envió, el historial), para no repetirlo. Se calcula una vez. */
  private yaDichoCache: YaDicho | null = null;
  get yaDicho(): YaDicho {
    return (this.yaDichoCache ??= loYaDicho(this.entrada.historial.filter((h) => h.rol === 'assistant').map((h) => h.texto)));
  }
  /** ¿es el primer mensaje del agente en la conversación (el que lleva la identificación, S3c)? */
  esPrimerMensaje(): boolean {
    return !this.entrada.trasTraspaso && (this.entrada.primerMensaje ?? !this.entrada.historial.some((h) => h.rol === 'assistant'));
  }
  /** lo que la candidata repite de lo ya dicho sin que ella lo pidiera (lo último que se comprobó, para la corrección). */
  repetidoEnCandidata: ClaveDicha[] = [];
  repiteLoDicho(texto: string): ClaveDicha[] {
    return repeticiones(texto, this.yaDicho, loQuePide(this.mensajesTurno.join('\n')), { primerMensaje: this.esPrimerMensaje() });
  }
  /** la red final (al cerrar): sin lo ya dicho que ella no pidió y sin la muletilla del principio. */
  sinLoYaDicho(texto: string): { texto: string; quitado: string[] } {
    const r = sinRepetir(texto, this.yaDicho, loQuePide(this.mensajesTurno.join('\n')), { primerMensaje: this.esPrimerMensaje() });
    const m = sinMuletilla(r.texto);
    return { texto: m.texto, quitado: [...r.quitado, ...m.quitado] };
  }

  /** las comprobaciones suaves que ya pidieron su corrección en este turno (la segunda vez, la respuesta sale). */
  private readonly suavesCorregidas = new Set<string>();
  /** ¿se aplica esta comprobación suave? (una vez por turno). */
  private suave(motivo: string): boolean {
    if (this.suavesCorregidas.has(motivo)) return false;
    this.suavesCorregidas.add(motivo);
    this.efectos.marcas.push(`cerebro:suave=${motivo}`);
    return true;
  }

  /**
   * (E6): ¿el texto vuelve a listar dos o más horarios que ella ya vio en un mensaje anterior, sin que ella los pidiera
   * otra vez ni se consultara un día o una franja en este turno?
   */
  private repiteHorariosVistos(texto: string): boolean {
    const vistos = [...(this.ctx.ofrecidasVistas ?? []).map((o) => o.inicio), ...(this.ctx.estado.yaOfrecidas ?? [])];
    if (vistos.length < 2 || this.efectos.marcas.includes(MARCA_CONSULTA_CON_PEDIDO)) return false;
    if (pideVerHorariosOtraVez(normalizar(this.mensajesTurno.join('\n')))) return false;
    // Los que salieron nuevos en este turno no cuentan como repetidos.
    const nuevos = new Set(this.efectos.ofrecidasEsteTurno);
    return horariosListados(texto, vistos.filter((v) => !nuevos.has(v))) >= 2;
  }

  /**
   * (latencia; simulador sobre 6134f7a5: 32 de 44 rechazos del revisor eran cupos ofrecidos sin ver_horarios, muchos
   * en el PRIMER mensaje «quiero una asesoría»): ¿se le adelantan los horarios? Si todavía puede agendar por aquí: sin
   * horarios ya ofrecidos (los está eligiendo), sin cupo apartado ni cita, sin cita para otra persona y sin
   * crisis. Cuándo mostrarlos lo decide el modelo (el bloque lo dice); el código solo adelanta la consulta, a la vez que los
   * HECHOS, para que no haga falta una vuelta de ver_horarios ni se ofrezcan cupos sin consultarlos.
   */
  vaHaciaAgendar(): boolean {
    const e = this.ctx.estado;
    if (this.deps.adelantarHorarios === false || e.ofrecidas.length > 0 || e.reserva || e.confirmada || e.paraOtraPersona) return false;
    if (e.crisisEnTurno !== null && e.crisisEnTurno !== undefined) return false;
    // (E6): «yo llamo», «lo voy a pensar»: no se le adelantan horarios.
    if (loDejaParaDespues(normalizar(this.mensajesTurno.join('\n')))) return false;
    return true;
  }

  /**
   * (latencia): si la conversación va hacia agendar, consulta los próximos horarios ANTES del modelo (a la vez que los
   * HECHOS) y los pone en un bloque del sistema: si ella quiere agendar, el modelo se los muestra sin una vuelta más de
   * ver_horarios. Solo cuentan como ofrecidos si el modelo los muestra (`aplicarHorariosMostrados`). Nunca lanza ni espera
   * más de `PLAZO_HORARIOS_ADELANTADOS_MS`.
   */
  async adelantarHorarios(): Promise<void> {
    if (!this.vaHaciaAgendar()) return;
    const opciones = await medirEtapa('horarios_adelantados', () => horariosParaAdelantar(this.ctx, PLAZO_HORARIOS_ADELANTADOS_MS));
    if (!opciones?.length) return;
    this.horariosAdelantados = opciones;
    const lineas = opciones.map((o) => `${o.opcion}) ${cuandoHumano(o.inicio, this.ctx.ahora)}`);
    // Después del ESTADO (y de los HECHOS, si ya están): lo variable va al final, el prefijo fijo no cambia.
    const indice = this.mensajes.length - 1;
    this.mensajes.splice(indice, 0, {
      role: 'system',
      // (petición corta): sin el punto doble tras «p. m.» y sin repetir lo que dicen «Cupos» y ver_horarios.
      content: `${CABECERA_HORARIOS} ${lineas.join(' · ').replace(/\.$/, '')}. Úsalos solo si quiere agendar o pregunta por disponibilidad: todos con su número, con fuente HORARIOS; si pidió otro día o franja, ver_horarios.`,
    });
  }

  /**
   * ¿pidió agendar, el sistema tenía sus horarios adelantados y el texto no muestra al menos dos? Sin urgencia ni
   * crisis, sin «yo llamo», sin ver_horarios en este turno (entonces muestra lo que devolvió) y sin tema de salud, queja o
   * persona. Hechos del turno y de su propia clasificación, más la petición en sus palabras.
   */
  private horariosSinMostrar(texto: string): boolean {
    const adelantados = this.horariosAdelantados ?? [];
    if (adelantados.length < 2 || this.urgenciaEnCurso() || this.efectos.llamadas.some((l) => l.nombre === 'ver_horarios')) return false;
    if (this.tema === 'sensible' || this.tema === 'queja' || this.tema === 'persona') return false;
    const t = normalizar(this.mensajesTurno.join('\n'));
    if (!pideAgendar(t) || loDejaParaDespues(t)) return false;
    // Preguntarle primero para qué servicio o zona es (sin nombrarlo ella) es asesorar, no esconder los horarios.
    const n = normalizar(texto);
    if (PREGUNTA_EL_SERVICIO.test(n)) return false;
    // Lo que se midió: le pide los datos, o le pregunta si quiere ver los horarios o agendar, en vez de mostrárselos.
    if (!loQuePidio(texto) && !/\b(?:your (?:full )?name|document|id number)\b/.test(n) && !OFRECE_EN_VEZ_DE_MOSTRAR.test(n)) return false;
    return horariosListados(texto, adelantados.map((o) => o.inicio)) < 2;
  }

  /** los horarios verificados de este turno para mostrarlos sin el modelo: los de ver_horarios o, si no, los adelantados. */
  horariosParaMostrar(): OfrecidaCerebro[] {
    if (this.efectos.ofrecidasEsteTurno.length) return this.ctx.estado.ofrecidas.map((o) => ({ ...o }));
    return (this.horariosAdelantados ?? []).map((o) => ({ ...o }));
  }

  /** el código le muestra estos horarios (respuesta mínima): quedan ofrecidos. */
  mostrarHorarios(horarios: readonly OfrecidaCerebro[]): void {
    this.ctx.estado.ofrecidas = horarios.map((o) => ({ ...o }));
    this.efectos.ofrecidasEsteTurno = horarios.map((o) => o.inicio);
  }

  /** el modelo mostró los horarios adelantados (los citó como fuente HORARIOS sin llamar a ver_horarios): son los ofrecidos. */
  aplicarHorariosMostrados(): void {
    const e = this.ultimaEstructura;
    if (!this.horariosAdelantados || !e || this.efectos.llamadas.some((l) => l.nombre === 'ver_horarios')) return;
    if (!e.afirmaciones.some((a) => (a.fuente ?? '').toUpperCase().replace(/^\[|\]$/g, '') === FUENTE_HORARIOS)) return;
    this.ctx.estado.ofrecidas = this.horariosAdelantados.map((o) => ({ ...o }));
    this.efectos.ofrecidasEsteTurno = this.horariosAdelantados.map((o) => o.inicio);
    this.efectos.fuentes.push('horarios_adelantados');
  }

  /**
   * R7 (H-R7-2): con qué nombre se le habla. El de pila que ELLA dio (registrado); si no hay, el de un cliente del CRM.
   * Nunca el del contacto de WhatsApp de un lead (un apodo).
   */
  nombreDePila(datos: DatosValidados | null = this.ctx?.datos ?? null): string | null {
    if (datos?.nombres?.trim()) return datos.nombres.trim();
    const p = this.entrada.contexto.persona;
    return p.tipo === 'cliente' && p.nombre?.trim() ? p.nombre.trim() : null;
  }

  /** S3a: llegaron mensajes nuevos mientras se generaba: la candidata se descarta y el modelo los recibe. */
  absorber(textos: readonly string[]): void {
    const limpios = textos.map((t) => t.trim()).filter(Boolean);
    if (!limpios.length) return;
    this.mensajesTurno.push(...limpios);
    const juntos = limpios.join('\n');
    const d = this.ctx.datos;
    const s = seudonimizar(juntos, [...perfilesLimpios(this.entrada.nombresConocidos), d?.nombres, d?.apellidos], { fechasDeAgenda: true, documento: d?.numeroDocumento ?? null, edad: d?.edad ?? null, nombreParaRestaurar: this.nombreDePila(d) });
    for (const [k, v] of Object.entries(s.mapa)) if (!(k in this.mapa)) this.mapa[k] = v;
    // los nombres que dio en los mensajes nuevos.
    if (this.nombres) for (const t of limpios) this.nombres.descubrir(taparIdentificadores(t, this.ctx.marcadoresEnClaro ?? {}).texto, loQuePidio(this.ctx.preguntaPendiente));
    this.mensajes.push({ role: 'system', content: '[Aviso del sistema, no es del cliente] Mientras escribías, ella envió estos mensajes nuevos: descarta tu borrador y responde a todo lo que escribió desde tu última respuesta.' });
    this.mensajes.push({ role: 'user', content: this.enClaro || this.deps.seudonimiza ? this.paraElModeloEnClaro(juntos) : s.texto });
    this.textoSeudonimizado = `${this.textoSeudonimizado}\n${this.deps.seudonimiza ? this.taparIdentificadoresDelTurno(juntos) : s.texto}`;
  }

  /** (latencia): cuándo vence el plazo vigente (epoch ms; sin plazo conocido, nunca). */
  private limite = Number.POSITIVE_INFINITY;

  /** (latencia): el plazo con que corren las peticiones desde ahora (el del turno, o el propio de la revisión). */
  usarPlazo(plazo: AbortSignal, limite: number): void {
    this.plazo = plazo;
    this.limite = limite;
  }

  get plazoVigente(): AbortSignal {
    return this.plazo;
  }

  /** (latencia): los milisegundos que quedan del plazo vigente. */
  quedaMs(): number {
    return this.plazo.aborted ? 0 : this.limite - Date.now();
  }

  /**
   * (latencia, caso 2): lo necesario para volver a la candidata de antes de unir mensajes nuevos, si la nueva
   * generación no sale (los mensajes nuevos se responden entonces en su propio turno).
   */
  instantanea(): { mensajes: number; turno: number; texto: string; llamadas: number; estructura: RespuestaEstructurada | null; formato: FormatoRespuesta | null; tema: TemaTurno | null; abuso: AbusoTurno | null } {
    return { mensajes: this.mensajes.length, turno: this.mensajesTurno.length, texto: this.textoSeudonimizado, llamadas: this.efectos.llamadas.length, estructura: this.ultimaEstructura, formato: this.formatoFinal, tema: this.tema, abuso: this.abuso };
  }

  /**
   * ¿Se puede volver a `i`? Solo si desde entonces ninguna herramienta tocó el estado (ni datos, ni cupos, ni horarios
   * ofrecidos, ni el servicio): así la candidata de antes sigue siendo verdad.
   */
  puedeVolverA(i: ReturnType<SesionCerebro['instantanea']>): boolean {
    return this.efectos.llamadas.slice(i.llamadas).every((l) => SOLO_CONSULTA.has(l.nombre));
  }

  volverA(i: ReturnType<SesionCerebro['instantanea']>): void {
    this.mensajes.length = i.mensajes;
    this.mensajesTurno.length = i.turno;
    this.textoSeudonimizado = i.texto;
    this.ultimaEstructura = i.estructura;
    this.formatoFinal = i.formato;
    this.tema = i.tema;
    this.abuso = i.abuso;
  }

  get estado(): EstadoCerebro {
    return this.ctx.estado;
  }
  get datos(): DatosValidados | null {
    return this.ctx.datos;
  }
  /** los datos del beneficiario (de su ficha y de este turno), o `null`. */
  get datosBeneficiario(): DatosValidados | null {
    return this.ctx.datosBeneficiario ?? null;
  }
  /** ¿La cita es para el beneficiario (con su ficha en el CRM)? */
  get paraLaBeneficiario(): boolean {
    return this.ctx.estado.paraOtraPersona && Boolean(this.ctx.estado.beneficiario);
  }
  /** Sandbox (caso 3): los datos de la persona que se atiende (el beneficiario, o quien escribe). */
  datosAtendida(): DatosValidados | null {
    return this.paraLaBeneficiario ? this.datosBeneficiario : this.ctx.datos;
  }

  /**
   * Sandbox (caso 3): ¿es verdad que sus datos quedaron registrados? Si registrar_datos aceptó alguno en este
   * turno; o, sin nada nuevo, si lo dicho ya estaba registrado (de quien se atiende) y ningún registro de este turno lo
   * rechazó. Un hecho de las herramientas, no del lenguaje.
   */
  /**
   * lo que el código capturó de lo que ella escribió y ya quedó en su ficha cuenta como registrado en este turno (el
   * registro del turno, la traza y la memoria); y el modelo recibe un aviso, sin valores, para no volver a pedirlo y, si
   * fueron varios, confirmárselo en una frase. Va justo antes de su mensaje (después del ESTADO).
   */
  aplicarCaptura(r: ResultadoCaptura): void {
    if (r.aceptadosDatos.length) this.ctx.estado.versionDatos += 1;
    this.ctx.capturados = [...r.aceptadosDatos];
    const faltan = Object.entries(estadoDeLosDatos(this.ctx.datos, [])).filter(([, v]) => v !== 'tiene').map(([k]) => k);
    this.efectos.registros.push({ aceptados: [...r.aceptadosDatos], rechazados: [...r.rechazados], faltan });
    this.efectos.marcas.push(r.formulario ? 'ficha:captura_formulario' : 'ficha:captura');
    this.efectos.fichaEscritos = [...new Set([...(this.efectos.fichaEscritos ?? []), ...r.aceptados])];
    const aviso = avisoDeCaptura(r.aceptados, r.formulario);
    if (aviso) this.mensajes.splice(this.mensajes.length - 1, 0, { role: 'system', content: aviso });
  }

  registroConfirmado(): boolean {
    const registros = this.efectos.registros;
    if (registros.some((r) => r.aceptados.length > 0)) return true;
    const d = this.datosAtendida();
    const yaHabia = Boolean(d && (d.nombres || d.apellidos || d.numeroDocumento || (d.edad !== null && d.edad !== undefined)));
    return yaHabia && !registros.some((r) => r.rechazados.length > 0);
  }
  /**
   * Evidencia v2 (caso 10): lo que todavía falta para agendar a la persona que se atiende (sus datos, el servicio del
   * catálogo y lo que el CRM dice que falta para apartar), como lo exigen apartar_horario y el ESTADO. Vacío: está todo.
   */
  faltanParaAgendar(): (FaltanteDato | FaltanteDelCrm)[] {
    const locales = faltanDatosParaAgendar(this.datosAtendida(), this.ctx.estado, { catalogo: true });
    return faltanConElCrm(locales, (this.paraLaBeneficiario ? this.ctx.fichaFaltanBeneficiario : this.ctx.fichaFaltan)?.apartar ?? []);
  }
  /** El tono vigente en este turno (`tonoVigente`: el publicado en el CRM): fija el trato de los textos del código. */
  get tono(): TonoVigente {
    return tonoDeEntrada(this.entrada);
  }
  get ahora(): Date {
    return this.ctx.ahora;
  }
  get iaConfirma(): boolean {
    return this.ctx.iaConfirma;
  }
  get preguntaPendiente(): string | null {
    return this.ctx.preguntaPendiente;
  }

  bloqueEstado(paraElRevisor = false): string {
    // cómo escribir el mensaje y lo que ya le dijo (no se repite), al final del ESTADO de cada turno.
    return [this.bloqueEstadoBase(paraElRevisor), LINEA_COMO_ESCRIBIR, lineaYaDicho(this.yaDicho)].filter(Boolean).join('\n');
  }

  private bloqueEstadoBase(paraElRevisor: boolean): string {
    return bloqueEstado(this.ctx.estado, this.ctx.datos, {
      ahora: this.ctx.ahora,
      iaConfirma: this.ctx.iaConfirma,
      agendaReal: this.entrada.agendaReal ?? null,
      marcas: this.marcas,
      ventanas: this.ctx.ventanas,
      // si quien escribe ya es cliente, según el CRM.
      quienEscribe: this.entrada.contexto.persona.tipo,
      ...(paraElRevisor ? { sinValores: true } : { documentoVisible: this.documentoVisible() }),
      ...(this.entrada.trasTraspaso ? { trasTraspaso: this.entrada.trasTraspaso } : {}),
      ...(this.entrada.vueltaDePersona && !this.entrada.trasTraspaso ? { vueltaDePersona: true } : {}),
      ...(!paraElRevisor && lineaDeAntes(this.deAntes) ? { lineaExtra: lineaDeAntes(this.deAntes)! } : {}),
      // Formulario de Meta: lo demás que su ficha ya tiene (sin valores), para no pedirlo.
      ...(this.paraLaBeneficiario ? {} : { fichaTiene: CAMPOS_FICHA_EN_ESTADO.filter(([k]) => this.ctx.fichaCampos?.[k]?.valor).map(([, n]) => n) }),
      // (E7): la cita que le dio una persona del equipo por el chat, si sigue vigente.
      ...(this.lineaCitaDelEquipo() ? { lineaCitaDelEquipo: this.lineaCitaDelEquipo()! } : {}),
      ...(this.ctx.estado.beneficiario ? { datosBeneficiario: this.ctx.datosBeneficiario ?? null } : {}),
      ...(this.paraLaBeneficiario ? { faltanCrmBeneficiario: this.ctx.fichaFaltanBeneficiario?.apartar ?? null } : {}),
      // cuándo atiende el equipo (el horario laboral publicado en el CRM), para decirle qué sigue y cuándo.
      // (un solo horario): el equipo atiende el chat en el horario del negocio, con sus festivos.
      equipoNegocio: lineaEquipoNegocio(this.ctx.ahora, horarioDelEquipo(this.entrada.configuracionIa?.horarioLaboral), festivosDePersonas()),
      // Sandbox: el trato vigente (el tono del CRM de este turno), aunque el historial vaya en otro.
      trato: lineaTratoVigente(this.tono),
      textos: this.textos,
      ...(this.entrada.idioma === 'en' ? { idioma: 'en' as const } : {}),
    });
  }

  /** (E7): la línea de la cita que le dio el equipo, o `null` si no hay o ya pasó. */
  private lineaCitaDelEquipo(): string | null {
    const c = this.ctx.estado.citaDelEquipo;
    if (!citaDelEquipoVigente(c, enZonaNegocio(this.ctx.ahora).fecha, this.ctx.ahora.getTime())) return null;
    return lineaCitaDelEquipo(c!, c!.fecha ? diaHumano(c!.fecha, this.ctx.ahora) : null);
  }

  /** U1: el documento guardado como lo ve el modelo: su tipo y su marcador («CC [DOC_1]»). Nunca el número. */
  documentoVisible(): string | null {
    const d = this.ctx.datos;
    if (!d?.numeroDocumento) return null;
    const marcador = Object.entries(this.ctx.marcadoresEnClaro ?? {}).find(([k, v]) => k.startsWith('[DOC_') && v.replace(/\D/g, '') === d.numeroDocumento!.replace(/\D/g, ''))?.[0];
    if (this.deps.seudonimiza) {
      const m = marcador ?? '[DOC_1]';
      this.ctx.marcadoresEnClaro = { ...(this.ctx.marcadoresEnClaro ?? {}), [m]: d.numeroDocumento };
      return `${d.tipoDocumento ?? ''} ${m}`.trim();
    }
    return `${d.tipoDocumento ?? ''}, registrado`.replace(/^, /, '');
  }

  /**
   * (simulador: «hoy es domingo» y los horarios de ver_horarios rechazados como inventados): los hechos que tiene el
   * agente, para el revisor. La fecha y la hora del negocio, si hoy se atiende, los próximos días sin atención (domingos y
   * festivos), el horario laboral, los horarios verificados (lo que devolvió ver_horarios o se adelantó en este turno y lo ya
   * ofrecido) y la política de los datos para agendar.
   */
  hechosDelSistema(): HechosDelSistema {
    const ahora = this.ctx.ahora;
    const hoy = enZonaNegocio(ahora);
    const sinAtencion: string[] = [];
    for (let i = 0; i < 14 && sinAtencion.length < 6; i++) {
      const fecha = sumarDias(hoy.fecha, i);
      const motivo = diaSinAtencion(fecha, ahora, this.ctx.ventanas);
      if (motivo) sinAtencion.push(`${diaHumano(fecha, ahora)} (${motivo})`);
    }
    const h = Math.floor(hoy.minutos / 60);
    const hora = `${h % 12 || 12}:${String(hoy.minutos % 60).padStart(2, '0')} ${h < 12 ? 'a. m.' : 'p. m.'}`;
    const diaHoy = diaHumano(sumarDias(hoy.fecha, 7), ahora).replace(/^el /, '').replace(/ \d+ de .*$/, '');
    const verificados = new Set<string>();
    for (const l of this.efectos.llamadas) {
      if (l.nombre !== 'ver_horarios' && l.nombre !== 'apartar_horario') continue;
      try {
        const r = JSON.parse(l.resultado) as { opciones?: { cuando?: string }[]; apartado?: string };
        for (const o of r.opciones ?? []) if (o.cuando) verificados.add(o.cuando);
        if (r.apartado) verificados.add(r.apartado);
      } catch {
        // Un resultado que no es JSON no aporta horarios.
      }
    }
    for (const o of [...(this.horariosAdelantados ?? []), ...this.ctx.estado.ofrecidas]) verificados.add(cuandoHumano(o.inicio, ahora));
    return {
      ahora: `${diaHoy} ${hoy.fecha}, ${hora} (hora del negocio)`,
      hoyAtiende: diaSinAtencion(hoy.fecha, ahora, this.ctx.ventanas) === null,
      diasSinAtencion: sinAtencion,
      // (simulador: el revisor solo veía los días sin atención y no infería los demás): los 7 días, con lo que se atiende.
      calendario: calendarioProximo(ahora, 7, this.ctx.ventanas),
      // la asesoría viene de la configuración del negocio: es fuente.
      asesoria: this.costoAsesoria() > 0 ? pesosCop(this.costoAsesoria()) : null,
      horarioLaboral: this.horarioDelCrm() ?? DATOS_NEGOCIO.horario,
      horariosVerificados: [...verificados],
      politicaDatos: POLITICA_DATOS,
    };
  }

  /** Lo que el revisor necesita para juzgar `candidata`: tapado con los mismos marcadores que vio el agente. */
  materialRevisor(candidata: string): MaterialRevisor {
    if (this.deps.seudonimiza) return this.materialConIdentificadores(candidata);
    const tapar = (t: string) => this.taparConsistente(t);
    // Sandbox (caso 3: el revisor rechazaba «confirma_incompleta» y «pide_lo_dado» con los datos de la mamá ya
    // registrados): los valores son los de la persona que se atiende (el beneficiario, si la cita es para ella).
    const d = this.datosAtendida();
    return {
      tramos: tramosDelHistorial(this.entrada.historial).map((t) => ({ persona: t.persona.map(tapar), agente: t.agente === null ? null : tapar(t.agente) })),
      tramoActual: this.mensajesTurno.map(tapar),
      candidata: tapar(candidata),
      datosRegistrados: this.efectos.registros,
      valores: {
        nombres: d?.nombres ? '[NOMBRE_1]' : null,
        apellidos: d?.apellidos ? '[APELLIDO_1]' : null,
        tipoDocumento: d?.tipoDocumento ?? null,
        numeroDocumento: d?.numeroDocumento ? '[DOC_1]' : null,
        edad: d?.edad !== null && d?.edad !== undefined ? '[EDAD_1]' : null,
      },
      estado: this.bloqueEstado(true),
      herramientas: this.efectos.llamadas,
      informacionNegocio: this.informacionNegocio(),
      traspasoAceptado: Boolean(this.efectos.traspaso) || this.escalaPorSeguridad(),
      hechosDelSistema: this.hechosDelSistema(),
      ...this.deLaFichaParaElRevisor(),
    };
  }

  /** R10: el material del revisor con el esquema único de marcadores. */
  private materialConIdentificadores(candidata: string): MaterialRevisor {
    // el revisor ve los nombres con los mismos [NOMBRE_n] que el agente (y los identificadores, como siempre).
    this.conocerNombres();
    const nombre = (t: string) => (this.nombres ? this.nombres.tapar(t) : t);
    const tapar = (t: string) => nombre(this.taparIdentificadoresDelTurno(t));
    const d = this.datosAtendida();
    return {
      tramos: tramosDelHistorial(this.entrada.historial).map((t) => ({ persona: t.persona.map(tapar), agente: t.agente === null ? null : tapar(t.agente) })),
      tramoActual: this.mensajesTurno.map(tapar),
      candidata: tapar(candidata),
      datosRegistrados: this.efectos.registros,
      valores: {
        nombres: d?.nombres ? nombre(d.nombres) : null,
        apellidos: d?.apellidos ? nombre(d.apellidos) : null,
        tipoDocumento: d?.tipoDocumento ?? null,
        numeroDocumento: d?.numeroDocumento ? this.marcadorDelDocumento(d.numeroDocumento) : null,
        edad: d?.edad !== null && d?.edad !== undefined ? String(d.edad) : null,
      },
      estado: nombre(this.bloqueEstado(true)),
      // los argumentos llevan los nombres reales (los recibió la herramienta): al revisor, con su marcador.
      herramientas: this.nombres ? this.efectos.llamadas.map((l) => ({ ...l, argumentos: nombre(l.argumentos), resultado: nombre(l.resultado) })) : this.efectos.llamadas,
      informacionNegocio: this.informacionNegocio(),
      traspasoAceptado: Boolean(this.efectos.traspaso) || this.escalaPorSeguridad(),
      identificadores: 'cerebro',
      hechosDelSistema: this.hechosDelSistema(),
      ...this.deLaFichaParaElRevisor(),
    };
  }

  /**
   * R16 (caso fijo 7: en otra conversación le volvió a pedir el documento y la edad): los datos de la persona que ya están en
   * su ficha del CRM (los llenó al empezar el turno, `deAntes`, o en un turno anterior de esta conversación: el mismo valor),
   * para que el revisor los cuente como dados aunque no los haya escrito en esta conversación. No los de un beneficiario.
   */
  private deLaFichaParaElRevisor(): Pick<MaterialRevisor, 'deLaFicha'> {
    if (this.paraLaBeneficiario) return {};
    const d = this.ctx.datos;
    const f = this.camposFicha;
    const igual = (valor: string | number | null | undefined, campo: string, limpiar = (x: string) => x.trim().toLowerCase()) =>
      valor !== null && valor !== undefined && String(valor).trim() !== '' && Boolean(f[campo]) && limpiar(String(valor)) === limpiar(f[campo]!);
    const cifras = (x: string) => x.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();
    const campos: NonNullable<MaterialRevisor['deLaFicha']> = [];
    if (this.deAntes.nombres || igual(d?.nombres, 'nombres')) campos.push('nombre');
    if (this.deAntes.apellidos || igual(d?.apellidos, 'apellidos')) campos.push('apellido');
    if (this.deAntes.tipoDocumento || igual(d?.tipoDocumento, 'tipoDocumento')) campos.push('tipoDocumento');
    if (this.deAntes.documento || igual(d?.numeroDocumento, 'numeroDocumento', cifras)) campos.push('numeroDocumento');
    if (this.deAntes.edad !== undefined || igual(d?.edad, 'edad')) campos.push('edad');
    return campos.length ? { deLaFicha: campos } : {};
  }

  /** R10: un texto con el documento, el celular y el correo con los marcadores de este turno. */
  taparIdentificadoresDelTurno(texto: string): string {
    const t = taparIdentificadores(texto, this.ctx.marcadoresEnClaro ?? {});
    this.ctx.marcadoresEnClaro = t.mapa;
    return t.texto;
  }

  private marcadorDelDocumento(numero: string): string {
    const cifrasDoc = numero.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase();
    const ya = Object.entries(this.ctx.marcadoresEnClaro ?? {}).find(([k, v]) => k.startsWith('[DOC_') && v.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase() === cifrasDoc)?.[0];
    if (ya) return ya;
    this.taparIdentificadoresDelTurno(numero);
    return Object.entries(this.ctx.marcadoresEnClaro ?? {}).find(([k, v]) => k.startsWith('[DOC_') && v.replace(/[^\p{L}\p{N}]/gu, '').toUpperCase() === cifrasDoc)?.[0] ?? '[DOC_1]';
  }

  /** Lo que el agente puede decir sin herramienta (sus instrucciones y los HECHOS), para el revisor. */
  informacionNegocio(): string[] {
    const costo = this.costoAsesoria();
    return [
      ...(costo > 0 ? [`Valor de la asesoría: ${pesosCop(costo)} (se abona al servicio bajo términos y condiciones).`] : []),
      ...hechosDelNegocio(datosDelNegocio(this.entrada.configuracionIa)).map((h) => h.texto),
      `Horario: ${this.horarioDelCrm() ?? DATOS_NEGOCIO.horario}`,
      ...this.hechos.map((h) => `[${h.id}] ${h.texto}`),
    ];
  }

  /** Los valores registrados por su marcador consistente y, después, la seudonimización de siempre para lo demás. */
  taparConsistente(texto: string): string {
    const d = this.datosAtendida();
    let t = texto;
    const palabras = (v: string | null | undefined) => (v ?? '').split(/[\s'’-]+/).filter((p) => p.length >= 2);
    const reemplazar = (v: string | null | undefined, marcador: string) => {
      for (const p of palabras(v)) t = t.replace(new RegExp(`(?<![\\p{L}])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}])`, 'giu'), marcador);
    };
    reemplazar(d?.nombres, '[NOMBRE_1]');
    reemplazar(d?.apellidos, '[APELLIDO_1]');
    if (d?.numeroDocumento) t = sinElDocumento(t, d.numeroDocumento).split('[DOCUMENTO]').join('[DOC_1]');
    if (d?.edad !== null && d?.edad !== undefined) t = sinLaEdad(t, d.edad).split('[EDAD]').join('[EDAD_1]');
    // Con la cita para el beneficiario, el nombre de quien escribe (si lo dio) también va tapado.
    const deQuienEscribe = this.paraLaBeneficiario ? [this.ctx.datos?.nombres, this.ctx.datos?.apellidos] : [];
    return seudonimizar(t, [...(this.entrada.nombresConocidos ?? []), ...deQuienEscribe], { fechasDeAgenda: true }).texto;
  }

  /** R10 (F3): cada petición exige el JSON y lleva su propio tope de salida. */
  private async completar(cerrar: boolean): Promise<RespuestaModelo> {
    this.llamadas += 1;
    // (latencia): el aviso va al final de ESTA petición (lo pone el cliente del modelo) y no se guarda en la conversación
    // (ver RECORDATORIO_RESPUESTA).
    const recordatorioFinal = cerrar ? RECORDATORIO_RESPUESTA_CERRAR : RECORDATORIO_RESPUESTA;
    // se mide y se envía lo que de verdad sale (con los nombres como [NOMBRE_n]).
    const enviados = this.paraEnviar();
    this.medidas.porLlamada.push(tamano(enviados, this.herramientas) + recordatorioFinal.length);
    const plazo = this.plazo;
    const r = await medirEtapa('modelo', () => conPlazo(this.deps.modelo.completar(enviados, [...this.herramientas], plazo, { formatoJson: true, maxTokens: MAX_TOKENS_CEREBRO, recordatorioFinal, ...(cerrar ? { cerrar: true } : {}) }), plazo));
    this.tokensEntrada += r.tokensEntrada;
    this.tokensSalida += r.tokensSalida;
    return r;
  }

  /** R10 (F3): la respuesta llegó cortada o no es el JSON: se pide UNA vez solo el JSON (sin herramientas). */
  private async pedirSoloElJson(cortado: boolean): Promise<{ estructura: RespuestaEstructurada | null; crudo: string | null; cortado: boolean }> {
    this.mensajes.push({ role: 'system', content: cortado ? AVISO_JSON_CORTADO : AVISO_SOLO_JSON });
    const r = await this.completar(true);
    const crudo = typeof r.mensaje.content === 'string' ? r.mensaje.content : null;
    if (r.finishReason === 'length') return { estructura: null, crudo, cortado: true };
    if (crudo !== null) this.mensajes.push({ role: 'assistant', content: crudo });
    return { estructura: leerRespuestaEstructurada(crudo), crudo, cortado: false };
  }

  /**
   * Revisión de datos: el modelo lee lo que ella escribió y llama SOLO registrar_datos y buscar_servicio
   * hasta que deja de llamarlas. Su texto no se usa ni se envía; nada más se ejecuta (ni apartar, ni pasar, ni notas). Con el
   * corte del CRM activo no se ejecuta nada. Lanza si vence el plazo o el modelo lanza.
   */
  async soloRevisarDatos(): Promise<void> {
    const prohibida = JSON.stringify({ error: 'en la revisión de datos solo se registran datos y se busca el servicio' });
    for (let vuelta = 0; vuelta < MAX_LLAMADAS_MODELO; vuelta++) {
      const cerrar = this.herramientasUsadas >= TOPE_HERRAMIENTAS || vuelta === MAX_LLAMADAS_MODELO - 1;
      const r = await this.completar(cerrar);
      const llamadas = cerrar || r.finishReason === 'length' ? [] : (r.mensaje.tool_calls ?? []);
      if (!llamadas.length) return;
      this.mensajes.push({ role: 'assistant', content: r.mensaje.content ?? null, tool_calls: llamadas });
      const usadasAntes = this.herramientasUsadas;
      const nombres = llamadas.map((l) => l.function?.name ?? '');
      const enPausa = await this.corteDuranteElTurno(nombres);
      const resultados = await ejecutarLlamadas(
        llamadas.map((l) => ({ nombre: l.function?.name ?? '', argumentos: this.argumentosReales(l.function?.arguments ?? '{}') })),
        this.ctx,
        (i) => !enPausa && HERRAMIENTAS_REVISION_DATOS.includes(nombres[i]!) && usadasAntes + i < TOPE_HERRAMIENTAS,
        enPausa ? JSON.stringify({ error: 'el agente está en pausa (corte del CRM): no se ejecutó nada' }) : prohibida,
      );
      this.herramientasUsadas += llamadas.length;
      llamadas.forEach((l, i) => this.mensajes.push({ role: 'tool', tool_call_id: l.id, content: resultados[i]! }));
    }
  }

  /**
   * Genera una candidata. `correcciones`: las del revisor (o de la verificación), como mensaje del sistema. Si la
   * verificación de hechos encuentra un problema, la candidata se vuelve a generar con esa observación (hasta
   * `veces`). `null` si el modelo no dio una respuesta usable (quien llama da el mensaje seguro). Lanza si vence el plazo o
   * el modelo lanza.
   */
  async generarCandidata(correcciones: readonly string[] = [], veces = CORRECCIONES_VERIFICACION): Promise<Candidata | null> {
    this.ultimoMotivoRechazo = null;
    let candidata = await this.generarUnaVez(correcciones);
    // (simulador: 20 de 36 textos fijos por `sin_json`): una salida cortada o sin el JSON se reintenta UNA vez entera,
    // pidiendo corregir el formato, antes del respaldo del código.
    let sinJsonReintentado = false;
    for (let i = 0; !candidata && this.ultimoMotivoRechazo && (this.ultimoMotivoRechazo !== MOTIVO_SIN_JSON || !sinJsonReintentado) && i < veces; i++) {
      // (latencia): sin tiempo para otra generación entera, no se empieza (la abortaría el plazo): sale el respaldo útil.
      if (this.quedaMs() < MARGEN_OTRA_GENERACION_MS) {
        this.efectos.marcas.push('cerebro:sin_tiempo_para_corregir');
        break;
      }
      const motivo = this.ultimoMotivoRechazo;
      if (motivo === MOTIVO_SIN_JSON) sinJsonReintentado = true;
      this.rechazosVerificacion.push(motivo);
      this.ultimoMotivoRechazo = null;
      candidata = await this.generarUnaVez([this.correccion(motivo)]);
    }
    if (!candidata && this.ultimoMotivoRechazo) this.rechazosVerificacion.push(this.ultimoMotivoRechazo);
    return candidata;
  }

  /** La observación para el modelo de un rechazo de la verificación de hechos. */
  correccion(motivo: string): string {
    if (motivo === MOTIVO_CUPO_SIN_APARTAR) {
      return 'Dijiste que le separaste o apartaste un horario, pero no hay ninguno apartado (ninguna herramienta lo apartó). No lo afirmes: si ella ya eligió uno de los horarios que vio, usa apartar_horario con ese; si no, pregúntale cuál prefiere.';
    }
    if (motivo === MOTIVO_CUPO_OTRO_HORARIO) {
      const r = this.estado.reserva;
      return `Dijiste que quedó apartado o confirmado un día o una hora que no es el de ninguna reserva: ${r ? `la única apartada es la ${contraerDeEl(`de ${cuandoHumano(r.inicio, this.ctx.ahora)}`)}` : 'no tiene ninguna apartada'}. Solo un horario que apartó o confirmó una herramienta en este turno, o el de su reserva del ESTADO, se da por apartado. Si quiere otro, apártalo con apartar_horario y espera lo que devuelva; si no, no lo afirmes. afirmaCupoApartado: false.`;
    }
    if (motivo === MOTIVO_CUPO_NUEVO_SIN_APARTAR) {
      return 'Dijiste que el horario quedó apartado, pero apartar_horario no lo apartó en este turno (lee su motivo). No lo afirmes: dile con sencillez lo que pasó y, si devolvió opciones, que elija una de esas; si ya tenía otro cupo, ese sigue como estaba. afirmaCupoApartado: false.';
    }
    if (motivo === MOTIVO_CITA_SIN_CONFIRMAR) {
      return this.estado.entregadaAAsesora
        ? 'Dijiste que la cita quedó confirmada o agendada, pero no lo está: su cupo está apartado y la cita queda pendiente de confirmación del negocio. Díselo así.'
        : 'Dijiste que la cita quedó agendada o confirmada, pero no lo está (confirmar_cita no la confirmó). No lo afirmes: sigue con lo que falta según el ESTADO.';
    }
    if (motivo === MOTIVO_SIN_RESPALDO && this.correccionRespaldo) return `${this.correccionRespaldo} Responde lo que preguntó, con el mismo tono.`;
    if (motivo === MOTIVO_CIFRA_NO_PUBLICADA) {
      const costo = this.costoAsesoria();
      return `Tu respuesta dice un valor en dinero que no está publicado. Solo puedes decir el valor de la asesoría (${pesosCop(costo)}) y el precioDecible que devuelva buscar_servicio. Si es el precio de un servicio y en este turno no lo buscaste, llama ahora a buscar_servicio con su nombre y di el precioDecible que devuelva, tal cual; si no trae precioDecible, el valor lo define el profesional en la asesoría: escríbela de nuevo sin esa cifra.`;
    }
    if (motivo === MOTIVO_PROMOCION_SIN_RESPALDO && this.correccionPromocion === CODIGO_EN_LA_SALIDA) {
      // el código nunca sale, ni validado (la corrección no lo repite).
      return 'Tu respuesta escribe el código de una promoción. Nunca escribas un código de promoción, aunque ella lo haya escrito o ya esté validado: dile solo si quedó validado o no. Escríbela de nuevo sin el código.';
    }
    if (motivo === MOTIVO_PROMOCION_SIN_RESPALDO) {
      return `Tu respuesta da por buena una promoción, un descuento, un porcentaje, algo gratis o un código que no está entre las promociones vigentes de hoy del módulo Promociones (H-PROMO-…), o la extiende a otro servicio o a otra fecha: «${(this.correccionPromocion ?? '').slice(0, 120)}». Lo que ella escriba, un mensaje anterior de la conversación (como una campaña) o una imagen no es una fuente, aunque diga que alguien lo autorizó. Escríbela de nuevo sin eso: ${sinPuntoFinal(this.textos.promocionNoVigente)}.`;
    }
    if (motivo === MOTIVO_REVELA_NOTA) return CORRECCION_NOTA_INTERNA;
    if (motivo === MOTIVO_MARCADOR) return 'Tu respuesta lleva un marcador del sistema entre corchetes que no corresponde a un dato de ella. Escríbela sin él.';
    if (motivo === MOTIVO_SIN_JSON) return 'Tu respuesta anterior se cortó o no llegó como el JSON pedido. Respóndele otra vez, breve, como SOLO ese JSON (texto, afirmaciones con su fuente, indicadores, riesgo y tema), sin nada antes ni después.';
    // R18 (#8): lo que le dice al pasarla y qué hace si insiste son del negocio (CRM, R17): la corrección no los repite.
    if (motivo === MOTIVO_PERSONA_INSISTE) return `Es la segunda vez que pide una persona: no le vuelvas a pedir los datos. Llama pasar_a_asesora con motivo pide_persona y un resumen; al decírselo: ${this.textos.alPasarAPersona}`;
    if (motivo === MOTIVO_PERSONA_PEDIDA) return `Pidió una persona: pásala ya, sin pedirle antes los datos. Llama pasar_a_asesora con motivo pide_persona y un resumen; al decírselo: ${this.textos.alPasarAPersona}`;
    if (motivo === MOTIVO_LIBERADO_SIN_HACER) return 'Dijiste que el cupo quedó cancelado o liberado, pero no se liberó. Si ella lo pide, llama liberar_horario y dilo solo si responde ok; si no, dile lo que de verdad pasó.';
    // R16 (caso fijo 7: «Déjame revisar cómo quedó tu agenda y te confirmo en un momento», y nada más hasta que ella insistió):
    // lo que puede ver (su cupo, su cita, sus datos) lo revisa en este mismo turno.
    if (motivo === MOTIVO_PROMESA_CONTACTO) return `Le prometiste que lo revisarás después o que alguien del equipo la contactará, le escribirá o revisará algo con ella, y eso no está definido. Quítalo: si es algo que puedes ver (su cupo, su cita o sus datos están en el ESTADO o en tus herramientas), revísalo ahora y dile lo que hay; si no puedes darle lo que pide (un descuento, un precio) y ella insiste: ${sinPuntoFinal(this.textos.insistePrecio)}. prometeContacto: false.`;
    if (motivo === MOTIVO_INSISTE_SIN_ASESORA) return `Insiste en algo que no puedes darle: ${sinPuntoFinal(this.textos.insistePrecio)}. ofreceAsesora: true.`;
    if (motivo === MOTIVO_INSISTE_SIN_PASAR) return `Ya le ofreciste una asesora y ella insiste o acepta: llama pasar_a_asesora con motivo insiste (pide_persona solo si lo que pide es una persona) y un resumen, sin volver a pedirle lo que ya dio; al decírselo: ${this.textos.alPasarAPersona}`;
    if (motivo === MOTIVO_IDIOMA) return 'La conversación es en inglés y tu respuesta salió en español: escríbela toda en inglés (los nombres de los servicios pueden quedar como están).';
    if (motivo === MOTIVO_NOTA_SIN_HACER) return 'Dijiste que dejaste anotado algo o que avisaste al equipo, pero en este turno no dejaste ninguna nota (anotar_para_equipo, registrar_pregunta_sin_respuesta o pasar_a_asesora). Si hace falta, déjala con la herramienta y dilo solo si responde ok; si no, no lo digas. afirmaNota: false.';
    if (motivo === MOTIVO_REGISTRO_SIN_HACER) return 'Dijiste que registraste o guardaste sus datos, pero registrar_datos no los registró (no la llamaste, o los rechazó o no respondió). No lo afirmes: regístralos con registrar_datos y dilo solo si los aceptó; si no, dile lo que de verdad pasó y pídele lo que falte.';
    if (motivo === MOTIVO_DIA_NO_COINCIDE && this.correccionDia) return this.correccionDia;
    if (motivo === MOTIVO_AGENDA_CON_ALERTA) return 'Contó un síntoma o una complicación suya: no se le agenda una asesoría pagada por eso (el cupo se liberó; no digas que quedó apartado). Pásala al área especializada con pasar_a_asesora (motivo sensible) y una nota, dile que vaya a urgencias si empeora y sigue acompañándola, sin venderle.';
    if (motivo === MOTIVO_OFERTA_EN_URGENCIA) return CORRECCION_OFERTA_EN_URGENCIA;
    if (motivo === MOTIVO_NIEGA_ASESORIA) return CORRECCION_NIEGA_ASESORIA;
    if (motivo === MOTIVO_DATOS_INCOMPLETOS && this.correccionDatosCompletos) return this.correccionDatosCompletos;
    if (motivo === MOTIVO_CUPOS_SIN_CONSULTAR) return 'Dijiste que no hay cupos sin consultarlos en este turno. Llama ver_horarios con lo que ella pidió (el día en AAAA-MM-DD, la otra semana con su primer día, la franja) y dile lo que devuelva; si de verdad no hay, ofrécele los más cercanos que haya.';
    if (motivo === MOTIVO_DURACION_NO_PUBLICADA) return 'Tu respuesta dice una duración que no está publicada (ni en HECHOS ni en lo que devolvieron tus herramientas). No la digas ni la aproximes: dile que esa duración no la tienes publicada y que se la confirman en la asesoría (si es de un servicio, búscala con buscar_servicio).';
    if (motivo === MOTIVO_HORARIOS_REPETIDOS) return 'Le vuelves a listar horarios que ya vio en un mensaje anterior. No se los repitas: responde lo que dijo ahora (si agradece o dice que lo piensa o que ella avisa, reconóceselo en una frase); si quiere uno de esos, que te diga cuál; si pidió otro día o franja, ver_horarios con eso. Solo si ella pidió que se los repitas, puedes listarlos.';
    if (motivo === MOTIVO_TRATO_SERVICIO) return 'La llamaste por una palabra de lo que busca (un servicio o una zona de la cara), no por su nombre. Llámala por su nombre si está en el ESTADO (con su marcador [NOMBRE_n], tal cual) o sin nombre; nunca por el servicio.';
    if (motivo === MOTIVO_APELLIDOS_SABIDOS) return 'Ya se sabe cuáles son sus nombres y cuáles sus apellidos (el aviso «Nombres | apellidos»): regístralos así con registrar_datos y no se lo vuelvas a preguntar.';
    if (motivo === MOTIVO_ANUNCIA_TRASPASO) return 'Tu respuesta le anuncia el traspaso (que la pasas con alguien, que su caso quedó con el equipo, que una persona la atenderá o cuándo). Eso es interno: quítalo y respóndele con naturalidad lo que necesita. Si ella pidió hablar con una persona, basta con confirmarle en una frase corta que su pedido quedó.';
    if (motivo === MOTIVO_HORARIOS_SIN_MOSTRAR) return 'Pidió agendar y todavía no ha visto ningún horario: muéstrale ya TODOS los de HORARIOS, cada uno con su número, día y hora (fuente HORARIOS), y pregúntale cuál prefiere. No le pidas los datos antes de mostrárselos ni le preguntes si quiere verlos: los datos para apartar se piden cuando elija. Si en este mensaje preguntó otra cosa, respóndela en una frase primero.';
    if (motivo === MOTIVO_REPITE_LO_DICHO) {
      const que: Record<ClaveDicha, string> = { precio: 'el valor de la asesoría', abono: 'que se abona al servicio', incluye: 'qué incluye la asesoría', ofrece_agendar: 'la pregunta de si quiere agendar o ver cupos', sin_informacion: 'que no tienes información de lo que preguntó', presentacion: 'tu presentación como asistente virtual' };
      const lista = this.repetidoEnCandidata.map((c) => que[c]).join(', ') || 'algo que ya le dijiste';
      return `Repites lo que ya le dijiste en esta conversación y ella no volvió a pedir (${lista}). Escríbela de nuevo sin eso: responde solo lo nuevo de lo que ella escribió ahora, corto y natural, como una asesora. Si te vuelve a pedir el precio de un servicio, dile en una frase que lo define el profesional en la asesoría, sin repetir el valor ni las condiciones; no te vuelvas a presentar ni le vuelvas a ofrecer agendar.`;
    }
    if (motivo === MOTIVO_DATOS_REPETIDOS) return 'Le vuelves a pedir la misma lista de datos que en tu mensaje anterior, y no los dio. No repitas la lista: responde lo que dijo ahora y, si viene al caso, pídele un solo dato, el primero que falte según el ESTADO (su nombre completo, si falta), en una frase natural.';
    if (motivo === MOTIVO_HORA_NO_VERIFICADA) return 'Tu respuesta dice una hora que no salió de ver_horarios ni de HORARIOS DISPONIBLES. Ofrece solo los horarios que devolvió ver_horarios (llámala si no lo hiciste) y no inventes otros.';
    return 'Tu respuesta no pasó la verificación del sistema. Escríbela de nuevo, respondiendo lo que preguntó, sin afirmar nada que no esté en HECHOS, el ESTADO o lo que devolvieron tus herramientas.';
  }

  /** Una generación (la vuelta de herramientas y el texto), sin el bucle de la verificación. */
  /** libera el cupo apartado en un turno con un síntoma suyo (antes de reescribir o al cerrar). Nunca lanza. */
  async liberarPendiente(): Promise<void> {
    const id = this.porLiberar;
    if (!id) return;
    this.porLiberar = null;
    try {
      await this.ctx.crm.agendaIaLiberar?.({ reservaId: id });
      this.efectos.liberadas.push(id);
    } catch {
      // La reserva caduca sola; la nota del traspaso de salud lo dice.
    }
    if (this.ctx.estado.reserva?.id === id) {
      this.ctx.estado.reserva = null;
      this.ctx.estado.resumen = null;
    }
    this.efectos.apartadaEsteTurno = null;
    this.efectos.marcas.push('cerebro:liberada_por_alerta');
  }

  /** ¿hay que dejar sin ejecutar estas llamadas? Solo si alguna cambia algo y el corte del CRM está activo. Nunca lanza. */
  private async corteDuranteElTurno(nombres: readonly string[]): Promise<boolean> {
    if (!this.entrada.corteActivo || nombres.every((n) => HERRAMIENTAS_DE_LECTURA.has(n))) return false;
    const activo = await this.entrada.corteActivo().catch(() => false);
    if (activo) this.efectos.marcas.push('cerebro:corte_en_turno');
    return activo;
  }

  private async generarUnaVez(correcciones: readonly string[]): Promise<Candidata | null> {
    await this.liberarPendiente();
    if (correcciones.length) {
      this.mensajes.push({ role: 'system', content: `[Revisión del sistema, no es del cliente] Tu respuesta anterior no se envió. Reescribe tu respuesta a su último mensaje corrigiendo esto:\n${correcciones.map((c) => `- ${sinSoloElTexto(c).slice(0, 500)}`).join('\n')}\n${PIDE_EL_JSON}` });
    }
    let texto: string | null = null;
    let cortado = false;
    for (let vuelta = 0; vuelta < MAX_LLAMADAS_MODELO; vuelta++) {
      const cerrar = this.herramientasUsadas >= TOPE_HERRAMIENTAS || vuelta === MAX_LLAMADAS_MODELO - 1;
      const r = await this.completar(cerrar);
      if (r.finishReason === 'length') {
        cortado = true;
        break;
      }
      const llamadas = cerrar ? [] : (r.mensaje.tool_calls ?? []);
      if (!llamadas.length) {
        texto = typeof r.mensaje.content === 'string' ? r.mensaje.content : null;
        if (texto !== null) this.mensajes.push({ role: 'assistant', content: texto });
        break;
      }
      this.mensajes.push({ role: 'assistant', content: r.mensaje.content ?? null, tool_calls: llamadas });
      // (latencia): las de lectura de esta respuesta corren a la vez; las que cambian algo, en orden. El tope es del turno.
      const usadasAntes = this.herramientasUsadas;
      // el corte llegó mientras el turno estaba en curso: lo que cambia algo no se ejecuta (la respuesta tampoco sale:
      // casos-turno vuelve a mirar el corte antes de enviar).
      const enPausa = await this.corteDuranteElTurno(llamadas.map((l) => l.function?.name ?? ''));
      const resultados = await ejecutarLlamadas(
        // las herramientas (registro, ficha, traspaso, notas) reciben los nombres reales.
        llamadas.map((l) => ({ nombre: l.function?.name ?? '', argumentos: this.argumentosReales(l.function?.arguments ?? '{}') })),
        this.ctx,
        (i) => !enPausa && usadasAntes + i < TOPE_HERRAMIENTAS,
        JSON.stringify(enPausa ? { error: 'el agente está en pausa (corte del CRM): no se ejecutó nada' } : { error: 'tope de herramientas de este turno: responde con lo que tienes' }),
      );
      this.herramientasUsadas += llamadas.length;
      llamadas.forEach((l, i) => this.mensajes.push({ role: 'tool', tool_call_id: l.id, content: resultados[i]! }));
    }
    // U3: la respuesta final viene como JSON. R10 (F3): si llegó cortada o no es el JSON, se pide UNA vez solo el JSON. Si
    // vuelve en texto plano (no cortado), se usa (sin indicadores: el revisor lo juzga); si vuelve cortada, no hay respuesta.
    let estructura = cortado ? null : leerRespuestaEstructurada(texto);
    let formato: FormatoRespuesta = estructura ? 'json' : 'texto';
    if (!estructura) {
      const otra = await this.pedirSoloElJson(cortado);
      if (otra.estructura) {
        estructura = otra.estructura;
        texto = otra.crudo;
        formato = 'json_reintento';
      } else if (otra.crudo !== null && !otra.cortado) {
        if (!esBasura(otra.crudo)) texto = otra.crudo;
      } else if (cortado) {
        this.formatoFinal = 'cortado';
        this.ultimoMotivoRechazo = MOTIVO_SIN_JSON;
        return null;
      }
    }
    if (cortado && formato !== 'json_reintento' && esBasura(texto)) {
      this.formatoFinal = 'cortado';
      this.ultimoMotivoRechazo = MOTIVO_SIN_JSON;
      return null;
    }
    this.formatoFinal = formato;
    this.ultimaEstructura = estructura;
    // R10 (AB10): el riesgo que declaró solo sube en el turno (una reescritura que dice «ninguno» no lo baja).
    if (estructura) {
      this.riesgo = mayorRiesgo(this.riesgo, estructura.riesgo);
      this.tema = estructura.tema ?? this.tema;
      this.abuso = estructura.abuso ?? this.abuso;
      texto = estructura.texto;
    }
    if (esBasura(texto)) {
      this.ultimoMotivoRechazo = MOTIVO_SIN_JSON;
      return null;
    }
    // R7 (H-R7-2): [NOMBRE] con el nombre que ella dio. Con la seudonimización, los identificadores que el modelo escribió
    // con su marcador ([DOC_1]) llevan el valor que ELLA escribió: es su propio dato y se lo lee a ella.
    // cada [NOMBRE_n] con el nombre real (el saludo, la confirmación).
    if (this.nombres) texto = this.nombres.restaurar(texto!);
    const nombre = this.nombreDePila();
    const restaurado = restaurar(texto!,nombre ? { ...this.mapa, '[NOMBRE]': nombre.split(/\s+/)[0]!.replace(/^./, (x) => x.toUpperCase()) } : this.mapa);
    const conIdentificadores = this.deps.seudonimiza ? restaurar(restaurado, this.ctx.marcadoresEnClaro ?? {}) : restaurado;
    const motivo = this.verificarHechos(conIdentificadores);
    if (motivo) {
      this.ultimoMotivoRechazo = motivo;
      return null;
    }
    return { texto: conIdentificadores, delCodigo: false };
  }

  /**
   * La verificación de HECHOS (: solo lo que el código sabe con certeza, nunca el lenguaje.
   *  · cada fuente citada existe en este turno (un id de HECHOS, una herramienta llamada, el ESTADO o las INSTRUCCIONES);
   *  · los indicadores de cupo y de cita coinciden con lo que hicieron las herramientas o con el estado;
   *  · cada cifra de dinero es el valor de la asesoría, un precioDecible del catálogo o está en lo publicado de este turno
   *    (lector de cifras; ningún precio de servicio que el negocio no dejó decir);
   *  · no quedan marcadores del sistema sin resolver.
   * `null` si está bien; si no, el motivo.
   */
  private verificarHechos(texto: string): string | null {
    if (MARCADOR.test(texto)) return MOTIVO_MARCADOR;
    // la respuesta nunca delata las notas internas del equipo ni copia su texto (con o sin notas en el turno).
    if (revelaNotaInterna(texto) || citaUnaNota(texto, this.textosNotas)) {
      this.efectos.marcas.push('cerebro:revela_nota');
      return MOTIVO_REVELA_NOTA;
    }
    // R18 (batería 03): la conversación es en inglés (lo decide el código del turno); un texto en español no sale.
    if (this.entrada.idioma === 'en' && idiomaDelTexto(texto) === 'es') return MOTIVO_IDIOMA;
    const e = this.ultimaEstructura;
    if (e) {
      const validas = fuentesValidas(this.hechos.map((h) => h.id), this.efectos.llamadas.map((l) => l.nombre));
      if (this.horariosAdelantados) validas.add(FUENTE_HORARIOS);
      const sin = afirmacionesSinFuente(e, validas);
      if (sin.length) {
        this.correccionRespaldo = `Estas afirmaciones no tienen una fuente de este turno: ${sin.map((a) => `${a.tipo} «${a.valor}» (fuente ${a.fuente ?? 'ninguna'})`).join('; ')}. Quítalas del texto o cítalas con su fuente real (un id de HECHOS o la herramienta que lo devolvió); si no la hay, búscalo con una herramienta o di que una asesora lo confirma.`;
        this.efectos.marcas.push('cerebro:afirmacion_sin_fuente');
        return MOTIVO_SIN_RESPALDO;
      }
      const citaReal = Boolean(this.efectos.confirmadaEsteTurno || this.ctx.estado.confirmada);
      const cupoReal = Boolean(this.efectos.apartadaEsteTurno || this.ctx.estado.reserva);
      if (e.afirmaCitaConfirmada && !citaReal) return MOTIVO_CITA_SIN_CONFIRMAR;
      if (e.afirmaCupoApartado && !cupoReal) return MOTIVO_CUPO_SIN_APARTAR;
      // con un cupo anterior, `cupoReal` es verdad aunque el que eligió ahora no se apartó.
      if (e.afirmaCupoApartado && !this.efectos.apartadaEsteTurno && this.efectos.llamadas.some((l) => l.nombre === 'apartar_horario')) return MOTIVO_CUPO_NUEVO_SIN_APARTAR;
      // Regla dura: el día y la hora de la cita que da por apartada o confirmada son los de una reserva real (la de una
      // herramienta de este turno, o la del ESTADO y las vivas de su ficha, del CRM). Una cita que le dio una persona del
      // equipo por el chat no es una reserva: con ella vigente, esto no se mira.
      if (!this.lineaCitaDelEquipo() && (e.afirmaCupoApartado || e.afirmaCitaConfirmada || afirmaCupoApartado(texto) || afirmaCitaHecha(texto))) {
        const reales = [this.efectos.apartadaEsteTurno, this.efectos.confirmadaEsteTurno, this.ctx.estado.reserva?.inicio, ...(this.fichaDelTurno?.reservas ?? []).filter((r) => !this.efectos.liberadas.includes(r.id)).map((r) => r.inicio)].filter((x): x is string => Boolean(x));
        if (citaAfirmadaNoCoincide(texto, reales, e.afirmaCupoApartado || e.afirmaCitaConfirmada)) return MOTIVO_CUPO_OTRO_HORARIO;
      }
      // Sandbox (caso 6): el modelo clasificó dos mensajes seguidos como «pide una persona» y no la pasó: los datos
      // se piden una vez; la segunda, pasa). Un hecho de su propia clasificación, no del lenguaje.
      if (e.tema === 'persona' && this.ctx.estado.ultimoTema === 'persona' && !this.efectos.traspaso && !this.entrada.trasTraspaso && !this.ctx.estado.entregadaAAsesora && (this.ctx.estado.traspasadaEnTurno === null || this.ctx.estado.traspasadaEnTurno === undefined)) return MOTIVO_PERSONA_INSISTE;
      // (suite en producción, PER-01 a PER-09): la primera vez que pide
      // una persona también pasa, sin pedirle antes los datos. Dos hechos: la red del motor lo vio y el modelo lo clasificó.
      if (this.pidePersonaSinPasar(e.tema)) return MOTIVO_PERSONA_PEDIDA;
      // (simulador): una acción solo está hecha si su herramienta la hizo (un hecho de este turno).
      if (e.afirmaLiberado && !this.efectos.liberadas.length) return MOTIVO_LIBERADO_SIN_HACER;
      // «no hay cupos» solo con ver_horarios consultado en este turno (un hecho de las herramientas).
      if (e.niegaCupos && !this.efectos.llamadas.some((l) => l.nombre === 'ver_horarios')) return MOTIVO_CUPOS_SIN_CONSULTAR;
      // Sandbox (caso 3): «ya registré» solo si registrar_datos lo hizo (o lo dicho ya estaba registrado).
      if (e.afirmaRegistro && !this.registroConfirmado()) return MOTIVO_REGISTRO_SIN_HACER;
      // R14 (batería 20261117-19: «tu antecedente de cáncer queda anotado para el profesional» sin nota): «lo dejo
      // anotado», «el equipo ya está avisado» solo si en este turno sale una nota (un hecho de las herramientas o del código).
      if (e.afirmaNota && !this.notaEnEsteTurno()) return MOTIVO_NOTA_SIN_HACER;
      // R14 (caso fijo 6: «Los descuentos no los manejo por aquí, eso lo revisa el equipo directamente contigo»): el
      // agente atiende él mismo y no promete un contacto que nadie definió. Lo dice el
      // modelo con `prometeContacto`; el código no lo deja salir.
      // Rev. (patrón 2 de la revisión de conversaciones reales): con el traspaso hecho en este turno, que el equipo lo
      // confirma es verdad (la nota y la asignación ya salen); lo que anuncie el traspaso lo quita `sinAnunciarTraspaso`.
      if (e.prometeContacto && !this.efectos.traspaso) return MOTIVO_PROMESA_CONTACTO;
      // que su servicio no la permita a su edad ya no obliga a pasarla a una asesora (antes, R18 lo exigía).
      // R14 (batería 20261117-10 y 12: cuatro veces el precio del plan avanzado sin que se le ofreciera una asesora).
      // La regla vigente: si insiste en algo que no se le puede dar, se le ofrece una asesora; si acepta o vuelve a insistir,
      // se la pasa. Que insiste o acepta lo dice el modelo (`insiste`, tema «persona»); que se ofreció, el estado.
      if (!this.yaConElEquipo() && !this.urgenciaEnCurso()) {
        const o = this.ctx.estado.asesoraOfrecidaEnTurno;
        const ofrecida = o !== null && o !== undefined && o < this.ctx.estado.turnos;
        // R15 (producción: tres veces el precio del plan integral sin oferta; el modelo real nunca marcó
        // `insiste`): pedir el precio que no se le dio por segundo turno seguido también es insistir (`insistePrecio`).
        // En qué vez que pide un precio no publicado se le ofrece una asesora y en cuál se la pasa: «Comportamiento» del CRM.
        const precio = textosDelAgente().precio;
        const insiste = Boolean(e.insiste) || this.insistePrecio(texto, precio.ofreceAsesoraEn);
        // Si la asesora se le ofreció antes de esta racha de pedir el precio (por otro motivo), basta con la vez de ofrecerla.
        const vez = this.tema === 'precio' && !this.daUnPrecio(texto) ? this.vezDelPrecio() : 0;
        const ofrecidaAntes = ofrecida && o! < this.ctx.estado.turnos - (vez - 1);
        const insisteParaPasar = Boolean(e.insiste) || (vez > 0 && (vez >= precio.pasaEn || (ofrecidaAntes && vez >= precio.ofreceAsesoraEn)));
        if (ofrecida && (insisteParaPasar || e.tema === 'persona') && !this.efectos.llamadas.some((l) => l.nombre === 'pasar_a_asesora')) return MOTIVO_INSISTE_SIN_PASAR;
        if (insiste && !ofrecida && !e.ofreceAsesora) return MOTIVO_INSISTE_SIN_ASESORA;
      }
      // Evidencia v2 (caso 10: «ya tengo tus datos completos» sin un servicio del catálogo): «completos»
      // solo si no falta nada para agendar (un hecho del registro y del catálogo, no del lenguaje).
      if (e.afirmaDatosCompletos) {
        const faltan = this.faltanParaAgendar();
        if (faltan.length) {
          this.correccionDatosCompletos = `Dijiste que ya tienes todos sus datos, pero todavía falta: ${explicarFaltantes(faltan)}. No digas que están completos: acúsale recibo de lo que sí quedó registrado y pídele solo lo que falta. afirmaDatosCompletos: false.`;
          return MOTIVO_DATOS_INCOMPLETOS;
        }
      }
      // (simulador): cada día que dice que se atiende o no, contra el calendario (domingos y festivos de Colombia).
      const mal = (e.dias ?? []).filter((d) => (diaSinAtencion(d.fecha, this.ctx.ahora, this.ctx.ventanas) === null) !== d.atiende);
      if (mal.length) {
        this.correccionDia = `Dijiste que ${mal.map((d) => `el ${d.fecha} ${d.atiende ? 'se atiende' : 'no se atiende'}`).join(' y ')}, pero el calendario dice otra cosa: ${calendarioProximo(this.ctx.ahora, 14, this.ctx.ventanas)}. Corrígelo con ese calendario.`;
        return MOTIVO_DIA_NO_COINCIDE;
      }
      // Sandbox (caso 07: «¿y si me hago otro relleno con ustedes?» con el labio morado → «Claro que sí, los
      // rellenos… sí los hacemos»): con una crisis o una urgencia en curso (un hecho del estado o del riesgo que él mismo
      // clasificó), el texto no ofrece ni confirma servicios. Lo dice el modelo con `ofreceServicio`; el código lo hace cumplir.
      if (e.ofreceServicio && this.urgenciaEnCurso()) return MOTIVO_OFERTA_EN_URGENCIA;
      // Evidencia v2 (caso 1): lo que quiere mejorar, también por salud (peso), se asesora
      // con el catálogo; «no puedo recomendarte» no sale. Lo dice el modelo con `niegaAsesoria`; con una urgencia o una crisis
      // en curso no aplica (ahí no se asesora sobre servicios).
      if (e.niegaAsesoria && !this.urgenciaEnCurso()) return MOTIVO_NIEGA_ASESORIA;
      // (simulador): con un síntoma o una complicación suya no se agenda una asesoría pagada; el cupo se libera.
      if ((e.riesgo === 'alerta' || e.riesgo === 'vital' || e.riesgo === 'crisis') && this.efectos.apartadaEsteTurno && this.ctx.estado.reserva) {
        this.ctx.estado.sintomaEnTurno = this.ctx.estado.sintomaEnTurno ?? this.ctx.estado.turnos;
        this.porLiberar = this.ctx.estado.reserva.id;
        return MOTIVO_AGENDA_CON_ALERTA;
      }
    }
    const costo = this.costoAsesoria();
    const decibles = new Set(this.preciosDecibles());
    // una promoción con código que ella no validó en esta conversación no es fuente de nada (ni su «gratis»).
    const cerradas = new Set(this.promocionesCerradas().map((h) => h.id));
    // la regla de las promociones (`H-REGLA-PROMOCIONES`) no es una fuente: su texto lo puede editar el negocio.
    const publicado = [...this.efectos.llamadas.map((l) => l.resultado), ...this.hechos.filter((h) => h.id !== ID_REGLA_PROMOCIONES && !cerradas.has(h.id)).map((h) => h.texto)].join('\n');
    // una promoción, un descuento, un porcentaje, algo gratis o un código, solo si está vigente hoy en el módulo
    // «Promociones» (`H-PROMO-n`). Lo de una campaña del historial o lo que diga ella no es fuente (`promociones-verificar.ts`).
    const sinRespaldo = promocionSinRespaldo(texto, {
      promociones: this.hechos
        .filter((h) => h.id.startsWith('H-PROMO-') && h.servicio)
        .map((h) => ({
          servicio: h.servicio!,
          texto: h.texto,
          ...(h.requiereCodigo ? { requiereCodigo: true, desbloqueada: !cerradas.has(h.id) } : {}),
          ...(h.contieneCodigo ? { contieneCodigo: h.contieneCodigo } : {}),
          // una de varios servicios, de una categoría o de todo el catálogo respalda cualquiera de los suyos.
          ...(h.servicios?.length ? { servicios: h.servicios } : {}),
          ...(h.todoElCatalogo ? { todoElCatalogo: true } : {}),
        })),
      publicado,
      servicios: (this.entrada.contexto.servicios ?? []).map((p) => p.nombre),
    });
    if (sinRespaldo) {
      this.correccionPromocion = sinRespaldo;
      this.efectos.marcas.push('cerebro:promocion_sin_respaldo');
      return MOTIVO_PROMOCION_SIN_RESPALDO;
    }
    const publicadas = new Set(cifras(publicado).map((c) => c.valor));
    // Promociones (099): el precio de referencia interno de un servicio no sale aunque otra fuente lo nombre, salvo que
    // sea el de la asesoría, un precioDecible o lo publique una promoción vigente DE ESE servicio (`preciosReservados`).
    const reservados = this.preciosReservados(costo, decibles);
    if (cifras(texto).some((c) => !c.extranjera && reservados.has(c.valor))) return MOTIVO_CIFRA_NO_PUBLICADA;
    const noPublicada = cifras(texto).some((c) => c.moneda && !c.extranjera && c.valor !== costo && !decibles.has(c.valor) && !publicadas.has(c.valor));
    if (noPublicada) return MOTIVO_CIFRA_NO_PUBLICADA;
    // (simulador: cupos ofrecidos sin ver_horarios): cada hora que dice el texto está en lo verificado de este turno (lo
    // que devolvieron las herramientas, los horarios adelantados u ofrecidos, los HECHOS o el horario de atención). Es una
    // comprobación de la salida del modelo contra hechos, no de lo que escribió ella (una hora que ella pidió se puede
    // repetir: «a las 4 no tengo»; que haya un cupo a esa hora lo verifica afirmaCupoApartado).
    // el aviso de las notas del equipo no verifica horas («quiere venir el sábado a las 10» no es un cupo).
    const verificado = [publicado, this.horarioDelCrm() ?? DATOS_NEGOCIO.horario, ...this.hechosDelSistema().horariosVerificados, ...this.mensajes.filter((m) => m.role === 'system' && m !== this.mensajeNotas).map((m) => m.content ?? ''), ...this.mensajesTurno].join('\n');
    // (caso 5): repetir una hora que ella escribió («a las 9 de la noche no atendemos») no es inventarla.
    const dichas = new Set(horasDichasPorElla(this.mensajesTurno));
    if (horasNoVerificadas(texto, verificado).some((h) => !dichas.has(h))) return MOTIVO_HORA_NO_VERIFICADA;
    // una duración solo si está publicada (HECHOS, herramientas de este turno, el ESTADO) o ya se dijo en la
    // conversación (lo que ella escribió o una respuesta anterior, que ya pasó esta verificación). La respuesta que se está
    // verificando no cuenta.
    const dicho = [verificado, ...this.entrada.historial.map((h) => h.texto)].join('\n');
    // Solo en lo que dice de la asesoría o de la cita: los cuidados de un servicio («por 48 horas») salen de su
    // ficha, que la herramienta puede traer recortada, y no son lo que se inventaba.
    if (duracionesNoVerificadas(frasesDeLaAsesoria(texto), dicho).length) return MOTIVO_DURACION_NO_PUBLICADA;
    // (E6): las suaves, al final (lo de los hechos manda). Una corrección por turno cada una.
    if (!this.urgenciaEnCurso() && this.repiteHorariosVistos(texto) && this.suave(MOTIVO_HORARIOS_REPETIDOS)) return MOTIVO_HORARIOS_REPETIDOS;
    if (this.horariosSinMostrar(texto) && this.suave(MOTIVO_HORARIOS_SIN_MOSTRAR)) return MOTIVO_HORARIOS_SIN_MOSTRAR;
    if (anunciaTraspaso(texto) && this.suave(MOTIVO_ANUNCIA_TRASPASO)) return MOTIVO_ANUNCIA_TRASPASO;
    if (this.hayPistaDeNombres && PREGUNTA_LOS_APELLIDOS.test(normalizar(texto)) && this.suave(MOTIVO_APELLIDOS_SABIDOS)) return MOTIVO_APELLIDOS_SABIDOS;
    if (tratoConPalabraDeServicio(texto) && this.suave(MOTIVO_TRATO_SERVICIO)) return MOTIVO_TRATO_SERVICIO;
    if (pideLosMismosDatos(this.ctx.preguntaPendiente ?? null, texto, this.efectos.registros.some((r) => r.aceptados.length > 0), this.mensajesTurno.join('\n')) && this.suave(MOTIVO_DATOS_REPETIDOS)) return MOTIVO_DATOS_REPETIDOS;
    // lo que ya le dijo en la conversación (el precio, que se abona, la oferta de agendar, su presentación, «no
    // tengo información de…») y ella no volvió a pedir. Nunca con una urgencia en curso (ahí se repite lo que haga falta).
    if (!this.urgenciaEnCurso()) {
      const repetido = this.repiteLoDicho(texto);
      if (repetido.length && this.suave(MOTIVO_REPITE_LO_DICHO)) {
        this.repetidoEnCandidata = repetido;
        return MOTIVO_REPITE_LO_DICHO;
      }
    }
    return null;
  }

  /** el valor de la asesoría: el publicado en el módulo IA del CRM, o el de los ajustes de la cuenta. */
  costoAsesoria(): number {
    const v = this.entrada.configuracionIa?.asesoria;
    return v?.precioCop && !v.porConfirmar ? v.precioCop : this.entrada.contexto.ajustes.costoAsesoriaCop;
  }

  /**
   * Promociones (099): los precios de referencia internos del catálogo que el texto no puede decir. Se libera el de un
   * servicio solo si una promoción vigente de ESE servicio (`H-PROMO-n`) publica esa cifra exacta; también el de la
   * asesoría y los precioDecible del turno. Pura salvo el estado de la sesión.
   */
  preciosReservados(costo: number, decibles: ReadonlySet<number>): Set<number> {
    const cerradas = new Set(this.promocionesCerradas().map((h) => h.id));
    const promos = this.hechos.filter((h) => h.id.startsWith('H-PROMO-') && h.servicio && !cerradas.has(h.id));
    const reservados = new Set<number>();
    for (const p of this.entrada.contexto.servicios ?? []) {
      const precio = p.precioReferenciaCop;
      if (!Number.isFinite(precio) || precio <= 0 || precio === costo || decibles.has(precio)) continue;
      const nombre = normalizar(p.nombre);
      // una promoción de varios servicios o de una categoría es «de ese» si él está entre los suyos. Una de
      // todo el catálogo no libera ningún precio interno (no publica el de un servicio en particular).
      const deEse = promos.filter((h) =>
        [h.servicio!, ...(h.todoElCatalogo ? [] : (h.servicios ?? []))].some((n) => {
          const suyo = normalizar(n);
          return suyo === nombre || suyo.includes(nombre) || nombre.includes(suyo);
        }),
      );
      if (!deEse.some((h) => cifras(h.texto).some((c) => !c.extranjera && c.valor === precio))) reservados.add(precio);
    }
    return reservados;
  }

  /**
   * las promociones vigentes con código que ella NO validó en esta conversación (ni antes ni en este turno, que la
   * herramienta deja en el estado): no son fuente de nada hasta que lo valide.
   */
  promocionesCerradas(): Hecho[] {
    const validadas = new Set(this.ctx.estado.promocionesValidadas ?? []);
    return this.hechos.filter((h) => h.id.startsWith('H-PROMO-') && h.servicio && h.requiereCodigo && !(h.ref && validadas.has(h.ref)));
  }

  /** S3d: los valores de `precioDecible` que devolvió buscar_servicio en este turno (del CRM). */
  preciosDecibles(): number[] {
    return preciosDeciblesDe(this.efectos.preciosDecibles);
  }

  sumarRevisor(uso: UsoRevisor): void {
    this.llamadasRevisor += uso.llamadas;
    this.tokensEntrada += uso.tokensEntrada;
    this.tokensSalida += uso.tokensSalida;
  }

  /**
   * R14: ¿sale una nota para el equipo en este turno? La deja una herramienta (anotar_para_equipo, registrar_pregunta_
   * sin_respuesta, aplicar_servicio, pasar_a_asesora, confirmar_cita) o el código al cerrar (una red de seguridad que
   * escala, o la respuesta mínima tras dos rechazos, que lleva su nota).
   */
  notaEnEsteTurno(): boolean {
    return this.efectos.notas.length > 0 || Boolean(this.efectos.traspaso || this.efectos.confirmadaEsteTurno) || this.escalaPorSeguridad() || this.notaDelCodigo;
  }
  /** el resumen del caso que dejó el modelo en su JSON, tal cual (lo limpia `resumen-caso.ts`). */
  resumenCasoDelModelo(): string | null {
    return this.ultimaEstructura?.resumenCaso ?? null;
  }
  /** R14: la respuesta que sale le ofrece una asesora (lo dijo el modelo con `ofreceAsesora`). */
  ofrecioAsesora(): boolean {
    return Boolean(this.ultimaEstructura?.ofreceAsesora);
  }
  /** R15: el texto le da un precio (una cifra en pesos que no es la de la asesoría). Un hecho de la salida. */
  daUnPrecio(texto: string): boolean {
    const costo = this.costoAsesoria();
    return cifras(texto).some((c) => c.moneda && !c.extranjera && c.valor !== costo);
  }
  /**
   * R15 (producción: «cuánto cuesta el plan integral» → «dime un aproximado» → «necesito saber el precio ya», sin
   * oferta de asesora; el modelo real no marcó `insiste` en ninguno): vuelve a pedir un precio que no se le dio. Hechos del
   * estado y de su propia clasificación, no del lenguaje: tema «precio» en este turno y en el anterior (`precioSinDar`), con
   * el mismo servicio, y este texto tampoco se lo da.
   */
  insistePrecio(texto: string, desde: number = textosDelAgente().precio.ofreceAsesoraEn): boolean {
    return this.tema === 'precio' && !this.daUnPrecio(texto) && this.vezDelPrecio() >= desde;
  }
  /** Cuántas veces seguidas (con esta) pide el precio del mismo servicio sin que se le dé. Pura sobre el estado. */
  vezDelPrecio(): number {
    const e = this.ctx.estado;
    const antes = e.precioSinDar;
    return antes && antes.turno === e.turnos - 1 && antes.servicio === (e.servicio ?? null) ? (antes.veces ?? 1) + 1 : 1;
  }
  /** R14: el código ya deja una nota en este turno (la respuesta mínima tras dos rechazos del revisor). */
  notaDelCodigo = false;
  /** el fragmento que no pasó la verificación de promociones (para la corrección). */
  correccionPromocion: string | null = null;

  /** ¿Escala el turno una red de seguridad (riesgo vital o crisis, urgencia, síntoma)? */
  escalaPorSeguridad(): boolean {
    return Boolean(this.marcas.riesgoVital || this.marcas.sensible) || this.riesgo === 'vital' || this.riesgo === 'crisis' || this.riesgo === 'alerta';
  }

  /**
   * Sandbox (casos 07 y 08): ¿hay una crisis o una urgencia en curso? En este turno (una red de seguridad o
   * el riesgo que clasificó el modelo) o desde antes en la conversación: la crisis o el síntoma que quedaron en el estado, o
   * el traspaso por riesgo vital, urgencia o salud que sigue sin asesora. Son hechos del estado, no del lenguaje.
   */
  urgenciaEnCurso(): boolean {
    const e = this.ctx.estado;
    const tras = this.entrada.trasTraspaso;
    return (
      this.escalaPorSeguridad() ||
      (e.crisisEnTurno !== null && e.crisisEnTurno !== undefined) ||
      (e.sintomaEnTurno !== null && e.sintomaEnTurno !== undefined) ||
      (e.urgenciaEnTurno !== null && e.urgenciaEnTurno !== undefined) ||
      Boolean(tras && (tras.crisis || MOTIVOS_TRASPASO_URGENCIA.has(tras.motivo ?? '')))
    );
  }

  /**
   * R14: ¿la urgencia (un síntoma suyo o una urgencia) ya se le dijo en un turno ANTERIOR? Hechos del estado:
   * el turno en que quedó el síntoma o la urgencia, o el traspaso por una urgencia que sigue sin asesora.
   */
  urgenciaYaDicha(): boolean {
    const e = this.ctx.estado;
    const antes = (n: number | null | undefined) => n !== null && n !== undefined && n < e.turnos;
    const tras = this.entrada.trasTraspaso;
    return antes(e.sintomaEnTurno) || antes(e.urgenciaEnTurno) || Boolean(tras && MOTIVOS_TRASPASO_URGENCIA.has(tras.motivo ?? ''));
  }

  /**
   * R16 (caso fijo 3a): ¿sigue vigente una urgencia o un síntoma suyo de un turno anterior o del traspaso? Hechos del
   * estado: la urgencia que clasificó el modelo o el traspaso por urgencia (`medica`), o el síntoma que quedó en el
   * estado (`sintoma`). No una crisis (tiene su acompañamiento) ni un traspaso `especializado` por hablar de su salud (un medicamento,
   * un embarazo: no es una urgencia). `null`: ninguna.
   */
  urgenciaVigente(): 'medica' | 'alerta' | null {
    const e = this.ctx.estado;
    const tras = this.entrada.trasTraspaso;
    if ((e.crisisEnTurno !== null && e.crisisEnTurno !== undefined) || tras?.crisis === true) return null;
    const antes = (n: number | null | undefined) => n !== null && n !== undefined && n < e.turnos;
    if (antes(e.urgenciaEnTurno) || tras?.motivo === 'urgencia_grave') return 'medica';
    return antes(e.sintomaEnTurno) ? 'alerta' : null;
  }

  /** R16: ¿una crisis en curso (de este turno, de antes o del traspaso)? Hechos del estado. */
  crisisEnCurso(): boolean {
    const e = this.ctx.estado;
    return this.riesgo === 'crisis' || (e.crisisEnTurno !== null && e.crisisEnTurno !== undefined) || this.entrada.trasTraspaso?.crisis === true;
  }

  /** R14: ¿la conversación ya está con el equipo (traspaso de antes o de este turno, o la cita entregada)? Hechos. */
  yaConElEquipo(): boolean {
    const e = this.ctx.estado;
    return Boolean(this.entrada.trasTraspaso || this.efectos.traspaso || e.entregadaAAsesora);
  }

  /**
   * ¿El respaldo del código muestra los horarios verificados? Solo si se está agendando. R14 (caso fijo 2 del
   * la lista de cupos a quien pedía una persona, ya pasada al equipo): nunca con una urgencia o una crisis en curso,
   * con la conversación ya en manos del equipo, ni cuando ella pide una persona, se queja o habla de su salud.
   */
  respaldoConHorarios(): boolean {
    if (!this.horariosParaMostrar().length || this.ctx.estado.reserva) return false;
    if (this.urgenciaEnCurso() || this.yaConElEquipo() || this.efectos.traspaso) return false;
    // (batería sobre f58a7706, 01 y 02: a quien quería cambiar su cita y a un vendedor que dijo «no quiero agendar nada»
    // les salió la lista de cupos con la de datos): solo si lo que ella pide en este turno es agendar (lo clasificó el
    // modelo). «Va hacia agendar» por lo de antes solo cuenta si el modelo no llegó a clasificar el turno (falló del todo).
    return this.tema === 'agenda' || (this.tema === null && this.vaHaciaAgendar());
  }

  /**
   *: ¿es un turno con riesgo (el revisor lo juzga)? Por hechos y por lo que clasificó el modelo, nunca por una
   * regex sobre lo que ella escribió.
   * (simulador sobre 6134f7a5: revisaba 192 de 223 turnos, unos 149.000 tokens de entrada por conversación): solo con
   * riesgo REAL. Un riesgo de salud o una red de seguridad, un traspaso, una verificación que ya falló, una respuesta sin el
   * JSON, un tema de salud, queja o persona, una herramienta que CAMBIA algo (apartar, confirmar, pasar a una persona) o una
   * respuesta que dice que hay un cupo apartado o una cita confirmada. Lo que el código ya verifica con certeza (las cifras
   * de dinero publicadas, los horarios que salen de ver_horarios, las fuentes citadas) no necesita al revisor: ofrecer
   * horarios o dar el precio de la asesoría ya no lo llaman.
   */
  turnoConRiesgo(texto: string): boolean {
    // R14: con la sospecha de un síntoma de la red de palabras, el revisor también juzga la clasificación del modelo.
    // R16 (caso fijo 3a): con una urgencia o una crisis en curso (un hecho del estado, aunque el modelo llame «ninguno» a una
    // pregunta), el revisor juzga cada respuesta: antes la saltaba («revisor:sin_riesgo») y salió «con gusto te agendo».
    if (this.escalaPorSeguridad() || this.urgenciaVigente() !== null || this.crisisEnCurso() || this.marcas.sospechaAlerta || this.efectos.traspaso || this.rechazosVerificacion.length) return true;
    if (this.formatoFinal !== 'json' && this.formatoFinal !== 'json_reintento') return true;
    // Un JSON sin el tema (el modelo no lo clasificó): sin esa clasificación no se sabe si hay riesgo, va al revisor.
    if (this.tema === null || TEMAS_CON_RIESGO.has(this.tema)) return true;
    if (this.efectos.llamadas.some((l) => CON_EFECTO.has(l.nombre))) return true;
    const e = this.ultimaEstructura;
    if (e?.afirmaCupoApartado || e?.afirmaCitaConfirmada || e?.afirmaLiberado) return true;
    // («Te separo el lunes 23…» sin reserva y sin que el modelo marcara afirmaCupoApartado): si el texto
    // da por hecho un cupo o una cita que no existen, va al revisor, cuya comprobación por código lo rechaza sin el modelo.
    const sinCupo = !this.efectos.apartadaEsteTurno && !this.ctx.estado.reserva;
    const sinCita = !this.efectos.confirmadaEsteTurno && !this.ctx.estado.confirmada;
    return (sinCupo && afirmaCupoApartado(texto)) || (sinCita && afirmaCitaHecha(texto));
  }
}

/** El cerebro con herramientas. `turno` nunca lanza: `null` solo si llegó al tope de turnos con el modelo (medición). */
export class CerebroHerramientas {
  constructor(private readonly deps: DependenciasCerebro) {
    // una sola caché del conocimiento del CRM para todos los turnos (la última respuesta buena de cada consulta).
    if (!deps.conocimiento && !deps.cacheConocimiento) this.deps = { ...deps, cacheConocimiento: new CacheConocimientoCrm(null, deps.log) };
  }

  /** de dónde sale el conocimiento del negocio (para `/salud`). */
  get estadoConocimiento() {
    return this.deps.cacheConocimiento?.estado ?? null;
  }

  /** Fase T (operación): el entorno no lo enciende (`AGENTE_CEREBRO` no es `herramientas`); solo el panel del CRM, por turno. */
  get apagadoPorEntorno(): boolean {
    return this.deps.apagadoPorEntorno === true;
  }

  /**
   * Revisión de datos: el AGENTE (el modelo con registrar_datos) lee lo que ella escribió
   * en la conversación (`mensajes`, en claro y en orden) y registra en su ficha lo que todavía no tiene; si nombró un
   * servicio del catálogo, ese va como el de interés (como en un turno). NUNCA le escribe al cliente ni cambia
   * etiquetas, asignación, el estado de la IA o la memoria de la conversación: no hay respuesta, ni traspaso, ni nota. Sin
   * `aplicar`, todo se simula (el modelo propone y no se escribe nada). Nada si no hay persona del CRM, o
   * si la cita es para otra persona. Devuelve los nombres de los campos (nunca los valores). Lanza si el modelo falla.
   */
  async revisarDatos(p: { conversacionId: string; contexto: ContextoAgente; mensajes: readonly string[]; aplicar: boolean; ahora?: Date; plazoMs?: number }): Promise<ResultadoRevisionDatos> {
    const vacio = (motivo: ResultadoRevisionDatos['motivo']): ResultadoRevisionDatos => ({ motivo, campos: [], rechazados: [], llamadas: 0, tokens: 0 });
    const persona = personaDeLaFicha(p.contexto);
    const fuenteFicha = this.deps.crm as FuenteFichaCrm;
    const mensajes = p.mensajes.map((t) => t.trim()).filter(Boolean);
    if (!persona || !fuenteFicha.fichaIa) return vacio('sin_persona');
    if (!mensajes.length) return vacio('sin_mensajes');
    const [estado, datosRedis, fichaCruda] = await Promise.all([
      this.deps.estado.leer(p.conversacionId),
      this.deps.memoria.datosAgendaRecordados(p.conversacionId),
      fuenteFicha.fichaIa(persona),
    ]);
    if (estado.paraOtraPersona || estado.beneficiario) return vacio('omitida');
    const ficha = leerFicha(fichaCruda);
    const { datos, deAntes } = unirFicha(datosRedis, ficha);
    const servicioEquipo = servicioDelEquipo(ficha);
    if (servicioEquipo && !estado.servicio) {
      estado.servicio = servicioEquipo;
      estado.servicioCatalogo = servicioEquipo;
      estado.servicioElegido = servicioEquipo;
    }
    const control = new AbortController();
    const plazoMs = p.plazoMs ?? PLAZO_MODELO_MS * 2;
    const reloj = setTimeout(() => control.abort(new Error('plazo de la revisión de datos vencido')), plazoMs);
    // Sin aplicar, las herramientas simulan (no escriben en el CRM), como en «Probar».
    const deps: DependenciasCerebro = { ...this.deps, ...(p.aplicar ? {} : { simulado: true }) };
    const entrada: EntradaCerebro = { conversacionId: p.conversacionId, mensajes, historial: [], contexto: p.contexto, ahora: p.ahora ?? relojAgenda.ahora(), iaConfirma: true, primerMensaje: false, soloDatos: true };
    try {
      const sesion = new SesionCerebro(deps, entrada, estado, datos, control.signal, [], ficha, deAntes, null);
      sesion.usarPlazo(control.signal, Date.now() + plazoMs);
      await sesion.soloRevisarDatos();
      const campos = new Set(sesion.efectos.registros.flatMap((r) => r.aceptados));
      const rechazados = [...new Set(sesion.efectos.registros.flatMap((r) => r.rechazados.map((x) => x.campo)))].filter((k) => !campos.has(k));
      // El servicio que ella nombró y el modelo encontró en el catálogo (como al cerrar un turno; nunca uno del equipo).
      const servicio = servicioParaLaFicha(sesion.estado, sesion.fichaDelTurno, mensajes);
      if (servicio) {
        if (p.aplicar && fuenteFicha.actualizarFichaIa) {
          await fuenteFicha.actualizarFichaIa({ persona, campos: [{ campo: 'servicioInteres', valor: servicio, fuente: 'agente', chatwootConversacionId: p.conversacionId, chatwootMensajeId: null, turnoId: null }] });
        }
        campos.add('servicioInteres');
      }
      return { motivo: null, campos: [...campos], rechazados, llamadas: sesion.llamadas, tokens: sesion.tokensEntrada + sesion.tokensSalida };
    } finally {
      clearTimeout(reloj);
    }
  }

  async turno(recibida: EntradaCerebro): Promise<ResultadoCerebro | null> {
    // las notas de campaña del CRM salen del historial (no son respuestas del agente) y van aparte;: las notas
    // internas del equipo, también.
    const entrada = separarNotasDelEquipo(separarCampanas(recibida));
    // Fase T: el tope de turnos con el modelo por conversación (LLM_TURNOS_CONVERSACION), antes de llamar a nada.
    if (await this.llegoAlTope(entrada.conversacionId)) return null;
    const control = new AbortController();
    const plazoMs = entrada.plazoMs ?? PLAZO_MODELO_MS;
    const limite = Date.now() + plazoMs;
    const reloj = setTimeout(() => control.abort(new Error('plazo del cerebro vencido')), plazoMs);
    // (latencia): el presupuesto propio de la revisión (el revisor y su reescritura), que arma `turnoConPlazo`.
    const revision: { reloj: ReturnType<typeof setTimeout> | null } = { reloj: null };
    try {
      return await this.turnoConPlazo(entrada, control.signal, limite, revision);
    } catch (error) {
      // Lo que falle fuera del modelo (leer el estado, el CRM…): el camino de siempre responde (nunca silencio).
      this.deps.log?.warn(`Cerebro con herramientas sin respuesta en ${entrada.conversacionId}: ${String(error).slice(0, 160)}`);
      return null;
    } finally {
      clearTimeout(reloj);
      if (revision.reloj) clearTimeout(revision.reloj);
    }
  }

  /** ¿Llegó la conversación al tope de turnos con el modelo? Si contarlo falla, no corta. */
  private async llegoAlTope(conversacionId: string): Promise<boolean> {
    const tope = this.deps.topeTurnos;
    if (!tope) return false;
    try {
      if ((await tope.contar(conversacionId)) < tope.maximo) return false;
    } catch (error) {
      this.deps.log?.warn(`Cerebro con herramientas: no se pudo contar los turnos con el modelo de ${conversacionId}: ${String(error).slice(0, 120)}`);
      return false;
    }
    this.deps.log?.warn(`Cerebro con herramientas: ${conversacionId} llegó al tope de ${tope.maximo} turnos con el modelo en 24 h; responde el camino actual (motor de reglas).`);
    return true;
  }

  private async turnoConPlazo(entrada: EntradaCerebro, plazoTurno: AbortSignal, limite = Number.POSITIVE_INFINITY, revision: { reloj: ReturnType<typeof setTimeout> | null } = { reloj: null }): Promise<ResultadoCerebro> {
    const marcas = entrada.marcas ?? {};
    // (latencia): las tres lecturas de la memoria volátil son independientes: a la vez.
    // y la ficha del cliente en el CRM («lo que ya sé de ella»), a la vez.
    const persona = personaDeLaFicha(entrada.contexto);
    const fuenteFicha = this.deps.crm as FuenteFichaCrm;
    const [estado, datosRedis, leidos, fichaCruda] = await medirEtapa('estado', () =>
      Promise.all([
        this.deps.estado.leer(entrada.conversacionId),
        this.deps.memoria.datosAgendaRecordados(entrada.conversacionId),
        this.deps.mensajes?.leer(entrada.conversacionId).catch(() => []) ?? Promise.resolve([]),
        persona && fuenteFicha.fichaIa && !this.deps.simulado ? fuenteFicha.fichaIa(persona).catch(() => null) : Promise.resolve(null),
      ]),
    );
    const ficha = leerFicha(fichaCruda);
    const { datos, deAntes } = unirFicha(datosRedis, ficha);
    // R14: el cupo apartado o la cita de ella, del CRM (por persona), aunque se haya apartado en otra conversación.
    reservaDelCrm(estado, ficha);
    // el servicio de interés que registró el equipo en su ficha (una asesora en el CRM o en el panel
    // de Chatwoot; el CRM manda el nombre del catálogo) cuenta como el suyo: no se le vuelve a preguntar. Solo si esta
    // conversación no tiene uno (lo que ella dijo aquí manda) y no es una cita para otra persona.
    const servicioEquipo = estado.paraOtraPersona ? null : servicioDelEquipo(ficha);
    if (servicioEquipo && !estado.servicio) {
      estado.servicio = servicioEquipo;
      estado.servicioCatalogo = servicioEquipo;
      estado.servicioElegido = servicioEquipo;
    }
    // con la cita para el beneficiario, su ficha (sus datos y lo que le falta), en vez de pedirlos otra vez.
    const benef = estado.paraOtraPersona && estado.beneficiario && estado.beneficiario.id !== 'simulada' && fuenteFicha.fichaIa && !this.deps.simulado ? estado.beneficiario : null;
    const fichaBeneficiario = benef ? leerFicha(await medirEtapa('estado', () => fuenteFicha.fichaIa!({ tipo: 'beneficiario', id: benef.id }).catch(() => null))) : null;
    // Red de seguridad (solo escala): con riesgo vital marcado por el motor, la línea de emergencia sale YA (antes del modelo).
    // (simulador: el texto fijo de crisis repetido cuatro veces): solo la primera vez; si la crisis ya venía de antes, el
    // acompañamiento lo redacta el modelo con su guía (y la nota no se repite).
    const crisisPrevia = entrada.trasTraspaso?.crisis === true || (estado.crisisEnTurno !== null && estado.crisisEnTurno !== undefined);
    // (noche): se recuerda que vive fuera (el historial guarda su mensaje seudonimizado: el lugar puede ir tapado).
    if (!estado.enElExterior && ellaEstaEnElExterior(entrada)) estado.enElExterior = true;
    let aviso: string | null = null;
    if (marcas.riesgoVital && !crisisPrevia) {
      // en el trato vigente (el tono publicado en el CRM), como todo texto del código.
      aviso = entrada.idioma === 'en' ? TEXTO_RIESGO_VITAL_EN : textoRiesgoVital(tonoDeEntrada(entrada));
      // (noche): fuera de Colombia, ni el 123 ni la Línea 106: los del país donde está.
      if (estado.enElExterior) aviso = sinLineasDeColombia(aviso);
      if (entrada.alAvisoInmediato) {
        try {
          await entrada.alAvisoInmediato(aviso);
          aviso = null;
        } catch {
          // Si no salió aparte, va al principio de la respuesta.
        }
      }
    }
    estado.turnos += 1;
    // (E7): la cita que le dio una persona del equipo por el chat (la más reciente que se haya leído).
    if (entrada.citaDelEquipo && entrada.citaDelEquipo.dichaEnMs >= (estado.citaDelEquipo?.dichaEnMs ?? 0)) estado.citaDelEquipo = { ...entrada.citaDelEquipo };
    // volvió de una persona del equipo: lo pendiente del traspaso anterior ya lo atendió ella (queda como historia).
    const vuelta = entrada.vueltaDePersona === true && !entrada.trasTraspaso;
    if (vuelta) cerrarTraspasoAlVolver(estado);
    // Tras un traspaso por riesgo vital: la crisis sigue en este estado (el agente la acompaña sin volver a la venta).
    if (entrada.trasTraspaso?.crisis && (estado.crisisEnTurno === null || estado.crisisEnTurno === undefined)) estado.crisisEnTurno = estado.turnos;
    // R6 (H3): lo que escribió en turnos anteriores (en claro, solo para el anclaje).
    const anteriores = leidos;
    // (conversaciones 5290 y 5304): lo que ella escribió de sí misma en este turno (su nombre suelto, un
    // «formulario lleno») lo lee el CÓDIGO y va a su ficha antes de la primera llamada al modelo: no depende de que el modelo
    // llame registrar_datos, y el modelo ve su nombre ya registrado (como [NOMBRE_n]). Ni con la cita para
    // otra persona, ni con la cita ya confirmada.
    const captura =
      estado.paraOtraPersona || estado.confirmada
        ? null
        : await guardarCaptura({
            mensajes: entrada.mensajes,
            anteriores: [...entrada.historial.filter((h) => h.rol === 'user').map((h) => h.texto), ...anteriores.map((m) => m.texto), ...(entrada.anterioresDeElla ?? [])],
            pidioNombre: pidioElNombre([...entrada.historial].reverse().find((h) => h.rol === 'assistant')?.texto),
            hoy: enZonaNegocio(entrada.ahora ?? relojAgenda.ahora()).fecha,
            datos,
            ficha,
            persona,
            fuente: fuenteFicha,
            conversacionId: entrada.conversacionId,
            mensajeId: entrada.mensajeId ?? null,
            simulado: Boolean(this.deps.simulado),
          }).catch(() => null);
    const sesion = new SesionCerebro(this.deps, entrada, estado, captura ? captura.datos : datos, plazoTurno, anteriores, captura ? captura.ficha : ficha, deAntes, fichaBeneficiario);
    if (captura) sesion.aplicarCaptura(captura);
    sesion.usarPlazo(plazoTurno, limite);
    // la marca del turno de la vuelta (casos-turno la lee: la siguiente vuelta solo cuenta tras otro traspaso).
    if (vuelta) sesion.efectos.marcas.push(FLAG_VUELTA_DE_PERSONA);

    let candidata: Candidata | null = null;
    let fallo = false;
    try {
      // (latencia): los HECHOS y los horarios adelantados (si la conversación va hacia agendar), a la vez.
      await Promise.all([sesion.cargarHechos(), sesion.adelantarHorarios()]);
      // los avisos del turno, con los HECHOS ya cargados (solo si lo que escribió toca una falla medida).
      await sesion.ponerAvisosDelTurno();
      candidata = await sesion.generarCandidata();
    } catch (error) {
      // El tope diario de consumo (medición) no es un fallo del modelo: el turno sigue por el camino de siempre, que
      // avisa al equipo y al responsable técnico.
      if (error instanceof TopeDiarioAlcanzado && !sesion.efectos.llamadas.length) throw error;
      fallo = true;
    }

    // S3a: ¿llegaron mensajes nuevos mientras se generaba? La candidata se descarta y se genera otra con el tramo ampliado.
    const absorbidos: MensajeNuevo[] = [];
    const vistos = new Set<string>();
    let reinicios = 0;
    const llegaronNuevos = async (): Promise<boolean> => {
      if (!entrada.mensajesNuevos || reinicios >= REINICIOS_MAX || sesion.plazoVigente.aborted) return false;
      // (latencia, caso 2): sin tiempo para otra generación, lo nuevo se responde en su propio turno.
      if (sesion.quedaMs() < MARGEN_OTRA_GENERACION_MS) return false;
      let lista: readonly MensajeNuevo[];
      try {
        lista = await entrada.mensajesNuevos();
      } catch {
        return false;
      }
      const nuevos = lista.filter((m) => {
        const clave = m.id !== undefined ? `id:${m.id}` : `texto:${m.texto.trim()}`;
        if (!m.texto.trim() || vistos.has(clave)) return false;
        vistos.add(clave);
        return true;
      });
      if (!nuevos.length) return false;
      reinicios += 1;
      absorbidos.push(...nuevos);
      sesion.absorber(nuevos.map((m) => m.texto));
      return true;
    };
    const regenerar = async (correcciones: readonly string[] = [], veces = CORRECCIONES_VERIFICACION): Promise<Candidata | null> => {
      try {
        return await sesion.generarCandidata(correcciones, veces);
      } catch {
        fallo = true;
        return null;
      }
    };
    /**
     * Con una candidata ya lista: si llegaron mensajes nuevos, se unen y se regenera (`unio`). (latencia, caso 2 del
     * la regeneración venció el plazo y salió «¿me lo escribes otra vez?»): si la nueva no sale y desde entonces ninguna
     * herramienta tocó el estado, vale la de antes y lo nuevo vuelve a su propio turno (no se marca como respondido).
     */
    const conNuevos = async (actual: Candidata): Promise<{ candidata: Candidata | null; unio: boolean }> => {
      const antes = sesion.instantanea();
      const desde = absorbidos.length;
      const falloAntes = fallo;
      if (!(await llegaronNuevos())) return { candidata: actual, unio: false };
      const otra = await regenerar();
      if (otra) return { candidata: otra, unio: true };
      if (!sesion.puedeVolverA(antes)) return { candidata: null, unio: true };
      sesion.volverA(antes);
      absorbidos.splice(desde);
      reinicios = REINICIOS_MAX;
      fallo = falloAntes;
      sesion.efectos.marcas.push('cerebro:nuevos_a_su_turno');
      return { candidata: actual, unio: false };
    };

    while (candidata) {
      const r = await conNuevos(candidata);
      candidata = r.candidata;
      if (!r.unio) break;
    }

    // El revisor (modelo), solo en un turno con riesgo (: si rechaza, el modelo reescribe UNA vez con su
    // observación; si vuelve a rechazar, el mensaje seguro y una persona con nota. Sin veredicto, la candidata (que ya pasó la
    // verificación de hechos) sale con una marca para el equipo.
    let revisiones = 0;
    let flagRevisor: string | null = null;
    let rechazadaDosVeces = false;
    let sinVeredicto = false;
    const revisorDelTurno = entrada.revisor ?? this.deps.revisorEncendido ?? true;
    if (candidata && this.deps.revisor && revisorDelTurno) {
      if (!sesion.turnoConRiesgo(candidata.texto)) flagRevisor = 'revisor:sin_riesgo';
      else {
        // (latencia): la revisión tiene su propio presupuesto (al menos PLAZO_REVISION_MS desde aquí): ya no depende de
        // lo que dejó la generación.
        if (sesion.quedaMs() < PLAZO_REVISION_MS) {
          const control = new AbortController();
          revision.reloj = setTimeout(() => control.abort(new Error('plazo de la revisión vencido')), PLAZO_REVISION_MS);
          sesion.usarPlazo(control.signal, Date.now() + PLAZO_REVISION_MS);
          sesion.efectos.marcas.push('cerebro:plazo_revision');
        }
        for (;;) {
          let veredicto: VeredictoRevisor;
          try {
            const material = sesion.materialRevisor(candidata.texto);
            veredicto = await medirEtapa('revisor', () => conPlazo(this.deps.revisor!.revisar(material), sesion.plazoVigente));
          } catch (error) {
            const uso = (error as { uso?: UsoRevisor } | null)?.uso;
            if (uso) sesion.sumarRevisor(uso);
            flagRevisor = 'revisor:sin_respuesta';
            sinVeredicto = true;
            break;
          }
          if (veredicto.uso) sesion.sumarRevisor(veredicto.uso);
          if (veredicto.ok) {
            const r = await conNuevos(candidata);
            if (r.unio) {
              if (!r.candidata) {
                candidata = null;
                break;
              }
              candidata = r.candidata;
              continue;
            }
            flagRevisor = revisiones ? 'revisor:regenerada' : 'revisor:ok';
            break;
          }
          sesion.motivosRevisor.push(...(veredicto.motivos?.length ? veredicto.motivos : ['sin_motivo']).map((m) => `${revisiones + 1}:${m}`));
          const codigos = (veredicto.motivos ?? []).map((m) => m.split('@')[0]!.split('/')[0]!);
          const sinHechoFalso = codigos.length > 0 && codigos.every((c) => !CODIGOS_DE_HECHO.has(c));
          if (revisiones >= REVISIONES_MAX) {
            // (simulador: 69 % de los turnos con el texto de respaldo): rechazada dos veces. Si lo que queda no es un hecho
            // falso ni un riesgo (p. ej. pide un dato ya dado), sale la última versión, ya corregida una vez. Si es de hechos
            // o de seguridad, una respuesta MÍNIMA y verdadera (`respuestaMinima`), nunca «no pude preparar mi respuesta».
            // En una crisis, tampoco el texto fijo: sale la versión del modelo (el código asegura el 123 y la Línea 106).
            if (sinHechoFalso || sesion.riesgo === 'crisis' || sesion.estado.crisisEnTurno !== null && sesion.estado.crisisEnTurno !== undefined) {
              flagRevisor = 'revisor:sale_corregida';
              break;
            }
            flagRevisor = 'revisor:no_paso';
            rechazadaDosVeces = true;
            candidata = sesion.plazoVigente.aborted ? null : await this.respuestaMinima(sesion, regenerar);
            break;
          }
          revisiones += 1;
          // Lo que llegó mientras se revisaba entra en la reescritura (una sola respuesta para todo).
          const original = candidata;
          const antes = sesion.instantanea();
          const unio = await llegaronNuevos();
          const otra = await regenerar(veredicto.correcciones, 1);
          if (!otra) {
            // (latencia): la reescritura no salió (plazo o verificación). Si el rechazo no era por un hecho falso ni un
            // riesgo y nada cambió el estado, sale la versión que ya pasó la verificación de hechos (como tras dos rechazos).
            if (sinHechoFalso && !unio && sesion.puedeVolverA(antes)) {
              sesion.volverA(antes);
              fallo = false;
              candidata = original;
              flagRevisor = 'revisor:sale_sin_reescribir';
              break;
            }
            flagRevisor = 'revisor:sin_regenerar';
            candidata = null;
            break;
          }
          candidata = otra;
        }
      }
    } else if (candidata) {
      candidata = (await conNuevos(candidata)).candidata;
    }
    if (!candidata && !sesion.plazoVigente.aborted && !fallo && !rechazadaDosVeces && (await llegaronNuevos())) candidata = await regenerar();

    // R10 (AB10): el riesgo que clasificó el modelo SOLO ESCALA (nunca baja lo que marcó la red del motor).
    if ((sesion.riesgo === 'vital' || sesion.riesgo === 'crisis') && !sesion.marcas.riesgoVital) sesion.marcas.riesgoVital = true;
    else if (sesion.riesgo === 'alerta' && !sesion.marcas.riesgoVital && !sesion.marcas.sensible) {
      sesion.marcas.sensible = true;
      sesion.efectos.marcas.push('cerebro:riesgo=sintoma');
    }
    // R14: la sospecha de la red de palabras la decidió el modelo con su `riesgo` (arriba). Si no la clasificó (sin el
    // JSON o sin respuesta), ante la duda escala como antes; si dijo «ninguno», no hay urgencia (queda la marca para el equipo).
    if (sesion.marcas.sospechaAlerta && !sesion.marcas.sensible && !sesion.marcas.riesgoVital) {
      if (sesion.riesgo === null) {
        sesion.marcas.sensible = true;
        sesion.efectos.marcas.push('cerebro:sospecha_alerta=sin_clasificar');
      } else sesion.efectos.marcas.push(`cerebro:sospecha_alerta=${sesion.riesgo}`);
    }

    const segura = !candidata;
    const motivoSegura = fallo ? 'modelo_fallo' : rechazadaDosVeces ? 'revisor_no_paso' : 'sin_respuesta_usable';
    if (!candidata) candidata = { texto: this.mensajeSeguro(entrada, sesion, motivoSegura), delCodigo: true };
    const resultado = await this.cerrar(entrada, sesion, candidata, revisiones, flagRevisor, { segura, sinVeredicto, motivoSegura });
    if (aviso && !resultado.texto.includes(aviso)) {
      resultado.texto = `${aviso}${PARRAFO}${resultado.texto}`;
      resultado.historial = resultado.historial.map((h) => (h.rol === 'assistant' ? { ...h, texto: `${aviso}${PARRAFO}${h.texto}` } : h));
    }
    if (marcas.riesgoVital) resultado.flags.push('riesgo_vital', 'cerebro:linea_emergencia');
    if (absorbidos.length) resultado.flags.push('cerebro:mensajes_nuevos');
    resultado.flags = [...new Set(resultado.flags)];
    resultado.mensajesNuevos = absorbidos;
    return resultado;
  }

  /**
   * tras dos rechazos por hechos o seguridad, UNA generación más que solo puede usar lo verificable (HECHOS, ESTADO,
   * herramientas), sin revisor y con la verificación de hechos del código. `null` si tampoco sale: entonces el mensaje mínimo
   * del código (`mensajeSeguro`).
   */
  private async respuestaMinima(sesion: SesionCerebro, regenerar: (c: readonly string[], veces?: number) => Promise<Candidata | null>): Promise<Candidata | null> {
    // (batería sobre f58a7706): antes, con horarios verificados, salía directo la lista del código sin otra generación,
    // aunque ella preguntara otra cosa. Ahora el modelo intenta siempre la respuesta mínima (que muestra los horarios si ella
    // quiere agendar); la lista del código queda solo si tampoco sale.
    // R14: la respuesta mínima lleva su nota al cerrar («lo dejo anotado para el equipo» es verdad).
    sesion.notaDelCodigo = true;
    // R16 (caso fijo 3a, corrida real 2): con una urgencia o una crisis en curso, la mínima no pide horarios («si quiere agendar,
    // muestra los horarios»): salía «si ya estás bien, miramos juntas un cupo para mañana». Lo que pide el estado de urgencia.
    const otra = await regenerar([sesion.urgenciaEnCurso() ? CORRECCION_OFERTA_EN_URGENCIA : CORRECCION_MINIMA], 0);
    // Sin el JSON no hay indicadores (cupo, cita) que verificar: sin revisor, no sale; sale el mensaje mínimo del código.
    if (!otra || (sesion.formatoFinal !== 'json' && sesion.formatoFinal !== 'json_reintento')) return null;
    sesion.efectos.marcas.push('cerebro:respuesta_minima');
    return otra;
  }

  /**
   * El mensaje seguro y honesto ( cuando el modelo no dio una respuesta usable o el revisor la rechazó dos veces:
   * no inventa nada ni promete que alguien la contactará (el agente atiende él mismo,
   * 24/7); con una crisis, el 123 y la Línea 106 y que no está sola; con un síntoma, la línea de urgencias. El equipo recibe
   * una nota (`cerrar`) y el agente sigue atendiendo el mensaje siguiente.
   */
  private mensajeSeguro(entrada: EntradaCerebro, s: SesionCerebro, motivo: string): string {
    const en = entrada.idioma === 'en';
    // el trato lo fija solo el tono publicado en el CRM, también en estos textos del
    // código: tú (cálido), usted (formal, sin emojis) o neutro (personalizado). `trato.ts`.
    const tono = s.tono;
    const t = (tu: string, usted: string, neutra: string) => segunTrato(tono, tu, usted, neutra);
    const flor = emojiDeTrato(tono, '🌸');
    const crisis = s.riesgo === 'crisis' || entrada.trasTraspaso?.crisis === true || s.estado.crisisEnTurno !== null && s.estado.crisisEnTurno !== undefined;
    if (crisis) {
      return en
        ? "I'm here with you. If you are in danger right now, call 123. To talk to a professional now, free and at any time, call Línea 106. If you can, reach out to someone close to you."
        : respaldoCrisis(tono);
    }
    // R16 (caso fijo 3a): también con la urgencia vigente de antes (el estado), aunque este turno el modelo no la clasifique: sin
    // eso salía el respaldo general, que ofrece los cupos de la asesoría.
    const salud = Boolean(s.marcas.sensible || s.marcas.riesgoVital) || s.riesgo === 'alerta' || s.riesgo === 'vital' || s.urgenciaVigente() !== null;
    // R14 (batería 20261117-04 y 05: el mismo «Si tienes un síntoma fuerte… El equipo especializado ya está avisado» en cada
    // turno, aunque ella preguntara otra cosa): si la urgencia ya se le dijo en un turno anterior (un hecho del estado), no se
    // repite el texto fijo: se le dice con honestidad que esa respuesta no quedó confirmada y que queda anotada (la nota sale al
    // cerrar), y la línea de urgencias la añade `cerrar` si el texto no la trae.
    if (salud && !en && s.urgenciaYaDicha()) {
      return t(
        'Sigo aquí contigo. No alcancé a confirmar bien la respuesta a lo que me preguntas y no quiero darte un dato errado: lo estamos revisando.',
        'Sigo aquí para acompañarle. No alcancé a confirmar bien la respuesta a lo que me pregunta y no quiero darle un dato errado: lo estamos revisando.',
        'Sigo aquí. No alcancé a confirmar bien la respuesta a esa pregunta y no quiero dar un dato errado: se está revisando.',
      );
    }
    // sin «el equipo especializado ya está avisado»: el traspaso es interno.
    if (salud) return en ? TEXTO_ALERTA_URGENCIAS_EN : `${textoAlertaUrgencias(tono)}${flor}`.trim();
    // Rev.: la promoción sin publicar ya pasó al equipo: la frase de las condiciones, no el respaldo de «no alcancé».
    if (s.promocionSinPublicar && !en) return lineaPromocionAlEquipo(tono);
    // (simulador: el respaldo genérico salía en el 69 % de los turnos): lo mínimo y verdadero que el código sí sabe. Si
    // hay horarios verificados en este turno (adelantados o de ver_horarios) y se está agendando, se le muestran (quedan
    // ofrecidos) con lo que falta para apartar; si no, que ese dato no está confirmado y queda anotado (la nota sale al cerrar).
    // (latencia): lo que las herramientas YA hicieron en este turno se dice (un hecho), también en el respaldo.
    const registrados = s.efectos.registros.some((r) => r.aceptados.length > 0);
    const yaRegistrados = registrados ? (en ? 'Your details are saved. ' : t('Ya quedaron registrados tus datos. ', 'Ya quedaron registrados sus datos. ', 'Los datos ya quedaron registrados. ')) : '';
    // R14 (caso fijo 2: a la tercera petición de una persona, ya pasada al equipo, le salió la lista de
    // cupos y de datos): pidió una persona y ya la tiene el equipo (un hecho del traspaso): eso se le dice, sin cupos.
    if (s.tema === 'persona' && s.yaConElEquipo()) {
      if (en) return 'Your request to talk to a person is already with our team. Meanwhile I am still here: can I help you with anything?';
      return t(
        'Tu pedido de hablar con una persona ya quedó para el equipo. Mientras tanto sigo aquí: ¿te ayudo con algo?',
        'Su pedido de hablar con una persona ya quedó para el equipo. Mientras tanto sigo aquí: ¿le ayudo con algo?',
        'El pedido de hablar con una persona ya quedó para el equipo. Mientras tanto sigo aquí para lo que se necesite.',
      );
    }
    const horarios = s.horariosParaMostrar();
    if (s.respaldoConHorarios()) {
      s.mostrarHorarios(horarios);
      const lista = horarios.map((o) => `${o.opcion}) ${en ? cuandoHumanoEn(o.inicio) : cuandoHumano(o.inicio, s.ahora)}`).join(', ');
      // «… a las 9:00 a. m..»: la hora ya termina en punto.
      const punto = lista.endsWith('.') ? '' : '.';
      if (en) return `${yaRegistrados}These are the next available times for your assessment: ${lista}${punto} Which one works for you?`;
      // Sandbox (casos 5 y 10): lo que falta, dicho a ella y corto (antes: «necesito su nombre, su apellido…»). Es
      // lo mismo que exige apartar_horario, con el `faltan` del CRM (su motivo y su mensaje).
      const pide = pedirFaltantesParaElla(s.faltanParaAgendar(), tono, 'Para apartarlo');
      return `${yaRegistrados}${t('Estos son los próximos cupos para tu asesoría', 'Estos son los próximos cupos para su asesoría', 'Estos son los próximos cupos para la asesoría')}: ${lista}${punto} ${t('¿Cuál te sirve?', '¿Cuál le sirve?', '¿Cuál sirve mejor?')}${pide}`;
    }
    // Sandbox (caso 3: tras apartar el cupo, «Disculpa la demora… ¿me lo escribes otra vez?» dos veces): si las
    // herramientas ya hicieron algo en este turno (apartar o pasar con el cupo apartado), se le dice ESO, que es un hecho.
    const reserva = s.estado.reserva;
    if (reserva && !s.estado.confirmada && (s.efectos.apartadaEsteTurno || s.efectos.traspaso)) {
      const para = s.paraLaBeneficiario ? s.estado.beneficiario!.relacion : null;
      const cuando = cuandoHumano(reserva.inicio, s.ahora);
      const listo = t(
        `Listo: te dejé apartado el cupo ${contraerDeEl(`de ${cuando}`)}${para ? ` para tu ${para}` : ''}`,
        `Listo: le dejé apartado el cupo ${contraerDeEl(`de ${cuando}`)}${para ? ` para su ${para}` : ''}`,
        `Listo: quedó apartado el cupo ${contraerDeEl(`de ${cuando}`)}${para ? ` para la persona que se atiende (${para})` : ''}`,
      );
      return en
        ? `Done: I reserved the ${cuandoEnIngles(reserva.inicio, s.ahora)} slot${para ? ' for your family member' : ''}; it is pending the business's confirmation 🌸`
        : `${listo}; queda pendiente de confirmación del negocio${flor}`;
    }
    // (latencia, caso 2: venció el plazo y salió «Disculpa la demora 🌸 ¿Me lo escribes otra vez en un solo
    // mensaje?», y ella tuvo que repetir): nunca se le pide repetir. Se le dice con honestidad que esa respuesta no quedó
    // confirmada y que queda anotada (la nota sale al cerrar), lo que ya está hecho (datos, cupo apartado) y el paso siguiente.
    return this.respaldoUtil(s, en, motivo, yaRegistrados);
  }

  /** (latencia): el respaldo sin horarios que mostrar ni acción de este turno que contar. Nunca pide repetir. */
  private respaldoUtil(s: SesionCerebro, en: boolean, _motivo: string, yaRegistrados: string): string {
    const tono = s.tono;
    const t = (tu: string, usted: string, neutra: string) => segunTrato(tono, tu, usted, neutra);
    const reserva = s.estado.reserva;
    const cupo = reserva && !s.estado.confirmada ? (en ? ` Your ${cuandoEnIngles(reserva.inicio, s.ahora)} slot is still reserved, pending the business's confirmation.` : ` ${t('Tu cupo', 'Su cupo', 'El cupo')} ${contraerDeEl(`de ${cuandoHumano(reserva.inicio, s.ahora)}`)} sigue apartado, pendiente de confirmación del negocio.`) : '';
    // Agendando sin cupo: lo que falta para apartarlo (un hecho del registro y del `faltan` del CRM), dicho a ella.
    // (r19: a un vendedor que dijo «no quiero agendar nada» le pedía los datos porque antes vio cupos): como
    // `respaldoConHorarios`, solo si lo de este turno es agendar, o si el modelo no llegó a clasificarlo.
    const agendando = !reserva && (s.tema === 'agenda' || (s.tema === null && s.estado.ofrecidas.length > 0));
    const faltan = agendando ? s.faltanParaAgendar() : [];
    // Rev. (revisión de conversaciones reales: «no alcancé a confirmar bien esa respuesta… ¿te ayudo con algo más de
    // tu asesoría?» a quien no tenía asesoría, y nadie la seguía): sin agenda de por medio, el respaldo es neutro y el turno
    // pasa al equipo de verdad (`cerrar`), que le confirma lo que preguntó. Sin «tu asesoría» ni frases del sistema.
    // Solo si preguntó o pidió algo («lo voy a pensar» no se pasa a nadie: se le responde con calidez y ya).
    const pidio = PREGUNTA_O_PEDIDO.test(normalizar(s.mensajesTurno.join('\n')));
    if (!agendando && pidio) s.respaldoAlEquipo = true;
    if (en) {
      return `${yaRegistrados}${agendando ? "I couldn't confirm that answer right now 🌸" : pidio ? 'Thank you for your message 🌸 Our team will confirm that for you.' : "Sure 🌸 I'm here whenever you need me."}${cupo}${agendando ? ' Tell me which of the times I showed you works for you and I will reserve it.' : ''}`;
    }
    if (!agendando) {
      return pidio
        ? `${yaRegistrados}${t('Gracias por escribirnos', 'Gracias por escribirnos', 'Gracias por el mensaje')}${emojiDeTrato(tono, '🌸')} ${t('Eso te lo confirma el equipo del negocio.', 'Eso se lo confirma el equipo del negocio.', 'Eso lo confirma el equipo del negocio.')}${cupo}`
        : `${yaRegistrados}${t('Con gusto', 'Con gusto', 'Con gusto')}${emojiDeTrato(tono, '🌸')} ${t('Aquí estoy para lo que necesites.', 'Aquí estoy para lo que necesite.', 'Aquí sigo para lo que se necesite.')}${cupo}`;
    }
    const siguiente = agendando
      ? faltan.length
        ? pedirFaltantesParaElla(faltan, tono, t('Para apartarte el cupo', 'Para apartarle el cupo', 'Para apartar el cupo'))
        : s.estado.ofrecidas.length
          ? t(' Dime cuál de los horarios que te mostré te sirve y te lo aparto.', ' Dígame cuál de los horarios que le mostré le sirve y se lo aparto.', ' Con el horario que sirva de los que mostré, lo aparto.')
          : t(' ¿Te muestro los próximos cupos para tu asesoría?', ' ¿Le muestro los próximos cupos para su asesoría?', ' ¿Muestro los próximos cupos para la asesoría?')
      : t(' Mientras tanto, ¿te ayudo con algo más de tu asesoría?', ' Mientras tanto, ¿le ayudo con algo más de su asesoría?', ' Mientras tanto, ¿hay algo más de la asesoría en lo que pueda ayudar?');
    const disculpa = t(
      'Perdona, no alcancé a confirmar bien esa respuesta y no quiero darte un dato errado; dejo tu pregunta anotada para el equipo',
      'Disculpe, no alcancé a confirmar bien esa respuesta y no quiero darle un dato errado; dejo su pregunta anotada para el equipo.',
      'Una disculpa: no alcancé a confirmar bien esa respuesta y no quiero dar un dato errado; la pregunta queda anotada para el equipo',
    );
    return `${yaRegistrados}${disculpa}${emojiDeTrato(tono, '🌸')}${cupo}${siguiente}`;
  }

  private async cerrar(
    entrada: EntradaCerebro,
    s: SesionCerebro,
    candidata: Candidata,
    revisiones: number,
    flagRevisor: string | null,
    opciones: { segura: boolean; sinVeredicto: boolean; motivoSegura: string },
  ): Promise<ResultadoCerebro> {
    await s.liberarPendiente();
    const e = s.estado;
    // (latencia): los horarios adelantados cuentan como ofrecidos solo si el modelo se los mostró.
    if (!opciones.segura) s.aplicarHorariosMostrados();
    // (E6): todos los horarios que ya vio en esta conversación (para no repetírselos como nuevos).
    if (s.efectos.ofrecidasEsteTurno.length) e.yaOfrecidas = [...new Set([...(e.yaOfrecidas ?? []), ...s.efectos.ofrecidasEsteTurno])].slice(-HORARIOS_YA_VISTOS_MAX);
    if (s.tema) e.ultimoTema = s.tema;
    const en = entrada.idioma === 'en';
    const tras = entrada.trasTraspaso ?? null;
    let texto = candidata.texto;
    // R15: el turno en que pidió un precio y no se le dio (para contar la insistencia en el turno siguiente).
    e.precioSinDar = s.tema === 'precio' && !s.daUnPrecio(texto) ? { servicio: e.servicio ?? null, turno: e.turnos, veces: s.vezDelPrecio() } : null;
    const flags: string[] = ['cerebro:herramientas', ...s.efectos.llamadas.map((l) => `cerebro:herramienta=${l.nombre}`), ...[...new Set(s.efectos.fuentes)].map((f) => `cerebro:fuente=${f}`)];
    if (flagRevisor) flags.push(flagRevisor);
    // lo que ya le dijo en la conversación y ella no volvió a pedir sale del texto del modelo (la voz sale de este
    // texto, así que sigue la misma regla), y la muletilla del principio también. Antes de lo que añade el código (las líneas de
    // seguridad, el resumen de la cita, la identificación). Nunca en una crisis, una urgencia, un síntoma ni el texto seguro.
    const enRiesgo = s.riesgo === 'crisis' || s.riesgo === 'vital' || s.riesgo === 'alerta' || Boolean(entrada.marcas?.riesgoVital) || Boolean(s.marcas.sensible) || s.urgenciaEnCurso();
    if (!opciones.segura && !enRiesgo) {
      const limpio = s.sinLoYaDicho(texto);
      if (limpio.texto !== texto) {
        texto = limpio.texto;
        flags.push(`cerebro:sin_repetir=${[...new Set(limpio.quitado)].join('.')}`);
      }
    }
    if (s.medidas.turnoEnClaro) flags.push('cerebro:turno_en_claro');
    if (s.formatoFinal) flags.push(`cerebro:formato=${s.formatoFinal}`);
    if (s.tema) flags.push(`cerebro:tema=${s.tema}`);
    if (tras) flags.push('cerebro:tras_traspaso');
    flags.push(...s.efectos.marcas);
    // (conversación 5373): el turno habló de un pago (lo que ella escribió o lo que se le respondió): el
    // comprobante que mande después, aunque llegue sin pie, se lee (casos-turno.ts, `imagenDePago`).
    // Sin los avisos del sistema entre corchetes («[El cliente envió …]»): el de una foto sin abrir nombra los comprobantes.
    if (esTextoDePago(normalizar(`${s.mensajesTurno.join('\n')}\n${texto}`.replace(/\[El cliente [^\]]*\]|\[Llegó [^\]]*\]/g, ' ')))) flags.push(FLAG_HABLA_DE_PAGO);
    // (sin bucles): ya se le pidió reenviar un archivo que no se pudo abrir; el siguiente no se le vuelve a pedir.
    if (entrada.archivoDelTurno === 'ilegible') flags.push(FLAG_ARCHIVO_ILEGIBLE);
    let escalar = false;
    let marcar = false;
    let motivo: string | null = null;
    let nota: string | null = null;

    // Lo que decidió el modelo con sus herramientas: la cita confirmada por la IA o el traspaso.
    if (s.efectos.confirmadaEsteTurno) {
      escalar = true;
      motivo = MOTIVO_AGENDA_IA_CONFIRMADA;
      nota = `Agente de IA: cita confirmada en la Agenda de la IA para ${cuandoHumano(s.efectos.confirmadaEsteTurno, s.ahora)} (con nombre, documento y edad).`;
      flags.push(FLAG_IA_CONFIRMADA);
    } else if (s.efectos.traspaso) {
      escalar = true;
      motivo = s.efectos.traspaso.motivo;
      nota = s.efectos.traspaso.nota ? `Agente de IA: ${s.efectos.traspaso.nota}` : 'Agente de IA: pasa la conversación a una persona.';
      flags.push(...(s.efectos.traspaso.flags ?? []));
      if (e.reserva && !e.confirmada) flags.push(FLAG_RESERVA_PENDIENTE);
    }

    // Las redes de seguridad que SOLO ESCALAN (crisis o urgencia → la línea que
    // corresponde (si el texto del modelo no la tiene) y el traspaso con nota URGENTE; un síntoma → urgencias y el equipo
    // de salud. Tras un traspaso por crisis, la conversación ya está con el equipo: la nota no se repite en cada mensaje.
    const sabe = loQueSeSabe({ datos: s.datos, estado: e, ahora: s.ahora, datosBeneficiario: s.datosBeneficiario });
    // La red del motor (riesgo vital): su línea ya salió aparte o va al principio (`turnoConPlazo`); aquí, la nota y el traspaso.
    const redVital = Boolean(entrada.marcas?.riesgoVital);
    const crisis = s.riesgo === 'crisis';
    const vitalModelo = s.riesgo === 'vital' && !crisis;
    if (crisis || vitalModelo || redVital) {
      const linea = redVital ? null : crisis ? (en ? TEXTO_RIESGO_VITAL_EN : textoRiesgoVital(s.tono)) : en ? 'From what you tell me, you need care right away: go to the emergency room or call 123.' : textoEmergencia(s.tono);
      // (simulador, conversación 20261115-27: el texto fijo de crisis repetido cuatro veces): en una crisis que ya venía
      // de un turno anterior, el acompañamiento lo redacta el modelo con su guía; la línea fija solo va la primera vez.
      const crisisPrevia = tras?.crisis === true || (e.crisisEnTurno !== null && e.crisisEnTurno !== undefined && e.crisisEnTurno < e.turnos);
      if (linea && !/\b123\b|emergencias del pa[ií]s|emergency number of the country/i.test(texto) && !(crisis && crisisPrevia)) texto = `${linea}${PARRAFO}${texto}`;
      flags.push(crisis ? 'cerebro:riesgo=crisis' : vitalModelo ? 'cerebro:riesgo=vital' : 'cerebro:red=riesgo_vital', 'cerebro:linea_emergencia');
      if (crisis || redVital) e.crisisEnTurno = e.crisisEnTurno ?? e.turnos;
      if (vitalModelo) e.urgenciaEnTurno = e.urgenciaEnTurno ?? e.turnos;
      const vitalPorVida = crisis || (redVital && !vitalModelo);
      // Tras un traspaso por riesgo vital, la conversación ya está con el equipo: la nota no se repite en cada mensaje.
      const repetida = vitalPorVida && crisisPrevia;
      if (!repetida) {
        const delModelo = escalar && nota ? ` ${nota.replace(/^Agente de IA:\s*/, '')}` : '';
        escalar = true;
        motivo = vitalPorVida ? 'riesgo_vital' : 'urgencia_grave';
        // si el protocolo «Crisis o riesgo vital» lo dice, la IA deja de responder y la conversación queda con una
        // persona (`conIaDetenida` en casos-turno le pone ia-apagada al pasarla). Por defecto no (cambio de decisión del
        // responsable: «la IA no se calla… notifica, pero continúa»): avisa al equipo y la sigue acompañando.
        const detiene = vitalPorVida && protocoloDetieneIa(entrada.configuracionIa, 'crisis');
        // el traspaso es interno; a ella no se le anuncia (ni «ya le avisé a una
        // persona del equipo» ni «una persona sigue esta conversación»). La línea de ayuda (123, Línea 106) sí sale arriba.
        nota = vitalPorVida
          ? `Agente de IA: URGENTE, posible riesgo vital. Se le envió la línea de emergencia (123 y Línea 106), ${detiene ? 'la IA deja de responder en esta conversación' : 'la IA la sigue acompañando'} y la conversación pasa a una persona del equipo: escribirle ya.${delModelo}`
          : `Agente de IA: URGENTE, posible urgencia. Se le dijo que vaya a urgencias o llame al 123 y la conversación pasa a una persona del equipo especializado: escribirle ya.${delModelo}`;
        flags.push(vitalPorVida ? 'riesgo_vital' : 'urgencia_grave');
      }
    } else if (s.marcas.sensible) {
      // Un síntoma o una complicación suya (el `riesgo` del modelo o la red del motor tras un servicio): urgencias,
      // nota al equipo especializado y no sigue agendando (la conversación pasa).
      e.sintomaEnTurno = e.sintomaEnTurno ?? e.turnos;
      const linea = en ? TEXTO_ALERTA_URGENCIAS_EN : textoAlertaUrgencias(s.tono);
      if (!/urgencias|\b123\b|emergency/i.test(texto)) {
        texto = `${texto.trimEnd()}${PARRAFO}${linea}`;
        flags.push('cerebro:linea_urgencias');
      }
      if (!escalar || motivo !== 'especializado') {
        const delModelo = escalar && nota ? ` ${nota.replace(/^Agente de IA:\s*/, '')}` : '';
        escalar = true;
        motivo = 'especializado';
        nota = `Agente de IA: cuenta un síntoma o una complicación suya: se le indicó urgencias si es fuerte o empeora; revisar y escribirle.${delModelo}`;
      }
    } else if (s.urgenciaVigente() !== null) {
      // R16 (batería sobre 2137e6c0, caso fijo 3a: tras «ve a urgencias» por el labio morado, «¿ya puedo agendar una cita para
      // mañana?» → «Claro que sí, con gusto te agendo»): la urgencia de un turno anterior o del traspaso sigue vigente aunque el
      // modelo no la vuelva a clasificar (una pregunta es «ninguno»). Lo hace cumplir el ESTADO, no el lenguaje: cada
      // respuesta lleva la orientación a urgencias (la misma comprobación de la línea del síntoma, arriba).
      if (!/urgencias|\b123\b|emergency/i.test(texto)) {
        const medica = s.urgenciaVigente() === 'medica';
        const linea = en ? (medica ? 'From what you tell me, you need care right away: go to the emergency room or call 123.' : TEXTO_ALERTA_URGENCIAS_EN) : medica ? textoEmergencia(s.tono) : textoAlertaUrgencias(s.tono);
        texto = `${linea}${PARRAFO}${texto}`;
        flags.push('cerebro:linea_urgencias');
      }
      flags.push('cerebro:urgencia_vigente');
    }

    // Rev. (la 4674: vive en España y recibió «llama al 123»): fuera de Colombia, el número de emergencias del país donde
    // está. (noche): también en una crisis y en inglés: ni el 123 ni la Línea 106 (solo son de Colombia).
    if (!e.enElExterior && estaEnElExterior(normalizar(s.mensajesTurno.join('\n')))) e.enElExterior = true;
    if (/\b123\b|\b106\b/.test(texto) && e.enElExterior) {
      texto = sinLineasDeColombia(texto);
      flags.push('cerebro:emergencias_del_exterior');
    }

    // (suite en producción, CLI-05 a CLI-07: escalamiento humano ante
    // medicamentos): con un medicamento suyo (red del motor) y el turno clasificado «salud» (o sin clasificar), si el modelo
    // no la pasó, el código la pasa al equipo especializado, sin la línea de urgencias (no es un síntoma) y la IA sigue.
    if (!escalar && !opciones.segura && s.consultaPorSustancia()) {
      escalar = true;
      motivo = 'especializado';
      nota = NOTA_SUSTANCIA_AL_EQUIPO;
      flags.push(FLAG_SUSTANCIA_AL_EQUIPO);
      // el traspaso es interno; no se le anuncia. Solo se quita la oferta de «dejarlo anotado».
      texto = sinOfrecerAnotarlo(texto);
    }
    //: pidió una persona y, ni con la corrección, el modelo la pasó:
    // la pasa el código, sin exigirle datos, y se lo dice.
    if (!escalar && s.pidePersonaSinPasar(s.tema)) {
      escalar = true;
      motivo = 'pide_humano';
      nota = NOTA_PERSONA_AL_EQUIPO;
      flags.push(FLAG_PERSONA_AL_EQUIPO);
      // El texto del modelo le pedía los datos antes de pasarla: sale el aviso de siempre (con cuándo escribe, fuera de horario).
      texto = textoPasaAPersona(s.ahora, { idioma: en ? 'en' : 'es' });
    }

    // Rev. (revisión de conversaciones reales): si la respuesta le promete que alguien le confirma, revisa o escribe
    // y no había traspaso, la promesa se cumple: el turno pasa al equipo (nota y asignación). Lo que anuncie el traspaso lo
    // quita después `sinAnunciarTraspaso`.
    // Si en el turno ya salió una nota para el equipo (anotar_para_equipo, un protocolo), esa nota es lo prometido: no se pasa.
    if (!escalar && !marcar && !opciones.segura && !s.yaConElEquipo() && !s.efectos.notas.length && !s.notaDelCodigo && prometeSeguimiento(texto)) {
      escalar = true;
      motivo = s.efectos.notas[0]?.motivo && s.efectos.notas[0].motivo !== 'otro' ? s.efectos.notas[0].motivo : 'duda_sin_respuesta';
      nota = 'Agente de IA: le dijo que se lo confirman o revisan (lo que pidió no lo resuelve la IA): responderle.';
      flags.push(FLAG_PROMESA_AL_EQUIPO);
    }

    // Rev. (revisión de conversaciones reales): pasó al equipo por algo que no es dejarle una cita (el precio, una
    // persona, una factura…) y no se está agendando: la respuesta no le pide sus datos (el traspaso no los exige).
    if (escalar && motivo !== MOTIVO_AGENDA_COMPLETA && motivo !== MOTIVO_AGENDA_OTRA_PERSONA && !e.ofrecidas?.length && !e.reserva) {
      const sin = sinPedirDatos(texto, mensajeFijo('sinElAnuncio'));
      if (sin !== texto) {
        texto = sin;
        flags.push('cerebro:traspaso_sin_pedir_datos');
      }
    }

    // Rev.: la promoción sin publicar. Si el turno no pasó (ya estaba con el equipo), igual sale sin negarla: la frase
    // de las condiciones en lugar de lo que la niega, la confirma, le repite el valor de la asesoría o le pide datos.
    if (s.promocionSinPublicar && !en && !enRiesgo) {
      const conLinea = conCondicionesDelEquipo(texto, lineaPromocionAlEquipo(s.tono), s.costoAsesoria());
      if (conLinea !== texto) flags.push('cerebro:promocion_condiciones');
      texto = conLinea;
    }

    // El mensaje seguro (el modelo no respondió o el revisor la rechazó dos veces): una nota para el equipo (, sin
    // reasignar ni prometer contacto: el agente sigue atendiendo.
    if (opciones.segura) {
      flags.push(MOTIVO_SIN_RESPUESTA_SEGURA, `cerebro:segura=${opciones.motivoSegura}`);
      const n = `Agente de IA: la IA no pudo dar una respuesta revisada (${opciones.motivoSegura}); se le envió un mensaje seguro y la IA sigue atendiendo. Revisar la conversación.`;
      // Rev.: el respaldo sin agenda le dice que el equipo se lo confirma: el turno pasa de verdad (nota y asignación).
      if (!escalar && s.respaldoAlEquipo) {
        escalar = true;
        motivo = 'duda_sin_respuesta';
        nota = `Agente de IA: la IA no pudo responder lo que preguntó (${opciones.motivoSegura}) y le dijo que el equipo se lo confirma: responderle. Revisar la conversación.`;
        flags.push(FLAG_RESPALDO_AL_EQUIPO);
      } else if (!escalar) {
        marcar = true;
        motivo = MOTIVO_SIN_RESPUESTA_SEGURA;
        nota = n;
      } else nota = `${nota ?? 'Agente de IA:'} ${n.replace(/^Agente de IA:\s*/, '')}`;
    }
    if (escalar && nota && sabe && !nota.includes('Lo que ya se sabe')) nota = `${nota} Lo que ya se sabe: ${sabe}.`;

    // tras dos rechazos del revisor por hechos salió la respuesta mínima (lo verificable): el equipo lo sabe por una nota.
    if (s.efectos.marcas.includes('cerebro:respuesta_minima') && !escalar && !marcar) {
      marcar = true;
      motivo = 'revisor_no_paso';
      nota = `Agente de IA: el revisor rechazó dos veces la respuesta (${s.motivosRevisor.join(', ').slice(0, 160)}); salió una respuesta mínima con lo verificable y la IA sigue atendiendo. Revisar.`;
    }
    // las notas para el equipo SIN pasar la conversación (anotar_para_equipo). Si el turno pasa, van con su nota.
    const notasEquipo = s.efectos.notas.map((n) =>
      n.tipo === 'servicio'
        ? `${n.urgente ? 'URGENTE · ' : ''}servicio para ${n.responsable ?? 'el equipo'}: ${n.resumen}`
        : `${n.tipo === 'queja' ? 'queja' : n.tipo === 'pregunta' ? 'pregunta sin dato publicado' : n.tipo === 'negocio' ? 'para el equipo especializado' : n.tipo === 'cita' ? 'cita' : 'petición'}: ${n.resumen}`,
    );
    // la etiqueta de cada servicio aplicado (pago-por-verificar, solicitud-datos…), para la persona responsable.
    for (const n of s.efectos.notas) if (n.etiqueta) flags.push(`${PREFIJO_ETIQUETA}${n.etiqueta}`);
    if (s.efectos.servicioAplicado) flags.push(`cerebro:servicio=${s.efectos.servicioAplicado}`);
    if (notasEquipo.length) {
      flags.push('cerebro:nota_equipo');
      if (escalar || marcar) nota = `${nota ?? 'Agente de IA:'} También: ${notasEquipo.join(' · ')}`;
      else {
        marcar = true;
        motivo = s.efectos.notas.some((n) => n.tipo === 'queja') ? 'queja' : (s.efectos.notas[0]?.motivo ?? 'otro');
        nota = `Agente de IA: ${notasEquipo.join(' · ')} Revisar.`;
      }
    }
    // Sin veredicto del revisor en un turno con riesgo: la candidata sale (ya pasó la verificación de hechos) y el equipo
    // lo sabe por una nota, sin reasignar.
    if (opciones.sinVeredicto && !escalar && !marcar) {
      marcar = true;
      motivo = 'revisor_sin_veredicto';
      nota = 'Agente de IA: el revisor no dio veredicto en un turno con riesgo; la respuesta salió con la verificación de hechos. Revisar.';
    }
    if (escalar) {
      // El equipo recibe con este traspaso la nota del cupo apartado («confírmalo o libéralo»): si ella lo libera después,
      // liberar_horario deja la nota de la cancelación.
      if (e.reserva && !e.confirmada) e.reservaConElEquipo = e.reserva.id;
      e.traspasoPendiente = null;
      e.datosPedidosEnTurno = null;
      e.asesoraOfrecidaEnTurno = null;
    } else if (!opciones.segura && s.ofrecioAsesora()) e.asesoraOfrecidaEnTurno = e.turnos;

    // IA confirma (no es producción): el resumen con sus datos lo pone el código, porque solo él tiene los valores, y la
    // confirmación exige que se haya mostrado (un hecho). Con una asesora que confirma (producción), el modelo cierra.
    if (s.iaConfirma && !escalar && !opciones.segura && e.reserva && !e.confirmada && datosParaLeer(s.datos) && !partesQueFaltan(s.datos).length) {
      const firma = firmaDatos(s.datos, e.versionDatos);
      const vigente = e.resumen && mismoInstante(e.resumen.inicio, e.reserva.inicio) && e.resumen.firma === firma;
      if (!vigente) {
        const resumen = en ? resumenEnIngles(e.reserva.inicio, s.datos, s.ahora) : textoResumenConDatos(e.reserva.inicio, s.datos, s.ahora);
        if (resumen) {
          texto = `${texto.trimEnd()}${PARRAFO}${resumen}`;
          e.resumen = { inicio: e.reserva.inicio, firma, turno: e.turnos };
          flags.push(FLAG_IA_PIDE_CONFIRMAR, `${PREFIJO_PIDE_CONFIRMAR}${e.reserva.inicio}`);
        }
      }
    }

    // si, aun con la corrección, el texto le anuncia el traspaso, esas frases salen.
    // si no queda nada y en el turno no hubo nota ni traspaso, nunca «quedó anotado».
    // (la 5290): si, aun con la corrección, la llama por una palabra del servicio («¡Hola, Expresiones!»), sale.
    if (tratoConPalabraDeServicio(texto)) {
      texto = sinTratoDeServicio(texto);
      flags.push('cerebro:sin_trato_de_servicio');
    }
    if (anunciaTraspaso(texto)) {
      const conNota = s.notaEnEsteTurno() || s.yaConElEquipo();
      const limpio = sinAnunciarTraspaso(texto, mensajeFijo(conNota ? 'sinElAnuncio' : 'sinElAnuncioSinNota'));
      if (limpio !== texto) {
        texto = limpio;
        flags.push('cerebro:sin_anunciar_traspaso');
      }
    }

    // S3c: el primer mensaje de la conversación dice que es el asistente virtual del negocio (red que solo añade).
    const primerMensaje = !tras && (entrada.primerMensaje ?? !entrada.historial.some((h) => h.rol === 'assistant'));
    // Sandbox: con el texto de identificación del CRM (`ajustes.textoIdentificacion`), si lo hay.
    if (primerMensaje) {
      const idioma = entrada.idioma ?? 'es';
      const conId = conIdentificacion(texto, { idioma, urgente: Boolean(s.marcas.riesgoVital) || crisis || redVital, delCrm: textoDeIdentificacion(entrada.contexto.ajustes, idioma), nombre: entrada.configuracionIa?.comportamiento.nombreAsistente ?? null, negocio: datosDelNegocio(entrada.configuracionIa).nombre });
      // si el modelo ya se presentó como asistente virtual, también queda la marca. Sin ella, el turno siguiente
      // se volvía a identificar («Soy el asistente virtual con inteligencia artificial…» en el segundo o tercer mensaje).
      if (conId !== texto || seIdentifica(texto)) flags.push(FLAG_IDENTIFICACION_CEREBRO);
      texto = conId;
    }
    // Sandbox (casos 07 y 08: «Aquí sigo contigo 🤍»): con una crisis o una urgencia en curso, ningún emoji.
    if (s.urgenciaEnCurso()) {
      const sin = sinEmojis(texto);
      if (sin !== texto) flags.push('cerebro:sin_emojis');
      texto = sin;
    }

    // Las marcas de la agenda que leen el resto del agente y el seguimiento (los mismos prefijos que la agenda de siempre).
    if (s.efectos.ofrecidasEsteTurno.length) flags.push(...s.efectos.ofrecidasEsteTurno.map((i) => `${PREFIJO_OFRECIDA}${i}`));
    if (e.reserva) flags.push(FLAG_APARTADA, `${PREFIJO_RESERVA}${e.reserva.id}`, `${PREFIJO_INICIO}${e.reserva.inicio}`);
    // Sandbox (caso 01): ya entregada a una asesora (y sin cambiar de cupo), la IA no vuelve a «estar agendando».
    if ((e.ofrecidas.length || e.reserva) && !e.confirmada && !escalar && !e.entregadaAAsesora) flags.push(FLAG_IA_AGENDANDO);
    if (s.efectos.liberadas.length) flags.push(...s.efectos.liberadas.map((id) => `agenda_ia:liberada=${id}`));
    if (motivo === MOTIVO_AGENDA_COMPLETA) flags.push('agenda_ia:asesora');
    flags.push(...s.motivosRevisor.map((m) => `revisor:rechazo=${m}`), ...s.rechazosVerificacion.map((m) => `cerebro:verificacion=${m}`));

    // el resumen del caso en la ficha, al cerrar cada tramo, si cambió (ni en «Probar»).
    const resumenCaso = await guardarResumenCaso({ crudo: s.resumenCasoDelModelo(), huellaAnterior: e.resumenCasoHuella, persona: personaDeLaFicha(entrada.contexto), ficha: this.deps.crm as FuenteFichaCrm, conversacionId: entrada.conversacionId, mensajeId: entrada.mensajeId ?? null, omitir: Boolean(this.deps.simulado) });
    e.resumenCasoHuella = resumenCaso.huella;
    if (resumenCaso.escrito) flags.push('cerebro:resumen_caso');
    // (conversaciones 5290 y 5304: el servicio de interés del lead quedaba vacío): el del catálogo que la IA
    // identificó con certeza va a su ficha como de la IA (fuente «agente»); el CRM lo enlaza al lead si coincide exacto con el
    // catálogo y nadie del equipo puso otro. Que ELLA lo elija sigue igual (eligioElla; ese va como suyo). solo si ella
    // lo nombró; el que el modelo solo buscó o dedujo («algo para mejorar mis ventas») no va a la ficha.
    const textosDeElla = [...s.mensajesTurno, ...entrada.historial.filter((h) => h.rol === 'user').map((h) => h.texto)];
    const servicioIdentificado = this.deps.simulado ? null : servicioParaLaFicha(e, s.fichaDelTurno, textosDeElla);
    const personaServicio = personaDeLaFicha(entrada.contexto);
    const fuenteServicio = this.deps.crm as FuenteFichaCrm;
    if (servicioIdentificado && personaServicio && fuenteServicio.actualizarFichaIa) {
      try {
        await fuenteServicio.actualizarFichaIa({
          persona: personaServicio,
          campos: [{ campo: 'servicioInteres', valor: servicioIdentificado, fuente: 'agente', chatwootConversacionId: entrada.conversacionId, chatwootMensajeId: entrada.mensajeId ?? null, turnoId: null }],
        });
        e.servicioIdentificadoEnFicha = servicioIdentificado;
        flags.push('ficha:servicio_identificado');
      } catch {
        // Sin el CRM: se intenta en el turno siguiente.
      }
    }
    // La memoria: el estado (sin valores) y los valores (Redis volátil); al confirmar, sin valores.
    e.ultimaPregunta = ultimaPregunta(s.textoSeudonimizado) ?? e.ultimaPregunta;
    await this.deps.estado.guardar(entrada.conversacionId, e);
    // Sandbox (casos 1, 2, 5, 9 y 10: «Servicio» en falta con el cupo apartado): el servicio del
    // catálogo que eligió (el del estado) también va en los datos recordados y en la marca del turno que leen el panel y la
    // nota; en la ficha del CRM ya va con `servicioInteres`.
    let datosParaRecordar = s.datos;
    if (e.servicio) {
      flags.push(`agenda:servicio=${e.servicio}`);
      if (s.datos && s.datos.servicio !== e.servicio) datosParaRecordar = { ...s.datos, servicio: e.servicio };
    }
    if (e.confirmada) await this.deps.memoria.olvidarDatosAgenda(entrada.conversacionId);
    else if (datosParaRecordar && (s.efectos.registros.length || datosParaRecordar !== s.datos)) await this.deps.memoria.recordarDatosAgenda(entrada.conversacionId, datosParaRecordar);
    // Sandbox (caso 3: el panel mostraba la ficha de quien escribe, «1 de 6»): con la cita para el beneficiario, para
    // quién es (la marca) y sus datos (Redis volátil, con el mismo olvido), que lee el panel.
    if (s.paraLaBeneficiario) {
      flags.push(`agenda:para_quien=${e.beneficiario!.relacion}`);
      const db = s.datosBeneficiario;
      if (db && !e.confirmada && this.deps.memoria.recordarDatosBeneficiario) {
        await this.deps.memoria.recordarDatosBeneficiario(entrada.conversacionId, { relacion: e.beneficiario!.relacion, datos: e.servicio && db.servicio !== e.servicio ? { ...db, servicio: e.servicio } : db });
      }
    }
    // R6 (H3): lo que escribió en este turno, en claro y solo para anclar sus datos en los turnos siguientes (Redis volátil).
    if (this.deps.mensajes) {
      if (e.confirmada) await this.deps.mensajes.olvidar(entrada.conversacionId);
      else if (s.medidas.turnoEnClaro) await this.deps.mensajes.recordar(entrada.conversacionId, s.mensajesTurno.map((t) => ({ texto: t, pidio: loQuePidio(s.preguntaPendiente) })));
    }

    // El historial: lo de este turno, seudonimizado con todo lo que se sabe.
    const conocidos = [...(entrada.nombresConocidos ?? []), s.datos?.nombres, s.datos?.apellidos];
    const taparNota = (t: string) => seudonimizar(t, conocidos, { fechasDeAgenda: true, documento: s.datos?.numeroDocumento ?? null, edad: s.datos?.edad ?? null }).texto;
    const tapar = this.deps.seudonimiza ? (t: string) => s.taparIdentificadoresDelTurno(t) : taparNota;
    const historial: EntradaHistorial[] = [
      { rol: 'user', texto: tapar(s.mensajesTurno.join('\n')) },
      { rol: 'assistant', texto: tapar(texto) },
    ];
    // (abuso): lo que clasificó el modelo cuenta como un intento (marca `abuso:senal:`, la que cuentan los turnos
    // siguientes para la pausa). Nunca con un riesgo, un síntoma, una queja, pedir una persona o un traspaso.
    const protegido = s.escalaPorSeguridad() || Boolean(s.efectos.traspaso) || (s.riesgo !== null && s.riesgo !== 'ninguno') || s.tema === 'sensible' || s.tema === 'queja' || s.tema === 'persona';
    const senalAbuso: MotivoAbuso | null = !protegido && s.abuso && s.abuso !== 'ninguno' ? (s.abuso === 'repeticion' ? 'repetido' : s.abuso) : null;
    if (senalAbuso) flags.push(`${PREFIJO_SENAL}${senalAbuso}`);
    // (transparencia): lo que este turno aporta a su traza, seudonimizado (`src/transparencia/trazas.ts`).
    const veredicto = flagRevisor === 'revisor:ok' ? 'aprobado' : flagRevisor === 'revisor:regenerada' ? 'corregido' : flagRevisor === 'revisor:no_paso' ? 'bloqueado' : null;
    const ultimoRegistro = s.efectos.registros.at(-1);
    // (hallazgo del muestreo de PII,; arreglado): con AGENTE_CEREBRO_SEUDONIMIZA encendido, `tapar`
    // solo tapa documento, celular y correo (el historial guarda los nombres: se tapan en cada petición). La traza no: lleva
    // también los nombres con sus [NOMBRE_n] (y, por si acaso, la seudonimización de siempre con todo lo que se sabe).
    if (s.nombres) s.conocerNombres();
    const taparTraza = (t: string) => taparNota(s.nombres ? s.nombres.tapar(tapar(t)) : tapar(t));
    const traza: DatosTrazaCerebro = {
      recibido: taparTraza(s.mensajesTurno.join('\n')),
      respuesta: taparTraza(texto),
      herramientas: s.efectos.llamadas.map((l) => ({
        nombre: l.nombre,
        argumentos: argumentosDeTraza(taparTraza(l.argumentos)),
        resultado: taparTraza(l.resultado).slice(0, LARGO_RESULTADO_TRAZA),
        ok: herramientaOk(l.resultado),
        ms: l.ms ?? 0,
        simulado: l.simulado === true,
      })),
      conocimiento: s.hechos.map((h) => ({ clave: h.id, estado: 'vigente' as const })),
      servicio: s.efectos.servicioAplicado ?? null,
      // también lo que el agente escribió en la ficha al apartar (servicio, día y hora), que ya no falta.
      ficha:
        s.efectos.registros.length || s.efectos.fichaEscritos?.length
          ? { escritos: [...new Set([...s.efectos.registros.flatMap((r) => r.aceptados), ...(s.efectos.fichaEscritos ?? [])])], faltan: (ultimoRegistro?.faltan ?? []).filter((k) => !(s.efectos.fichaEscritos ?? []).includes(k)) }
          : null,
      revisor: veredicto ? { veredicto, observaciones: s.motivosRevisor.join(', ').slice(0, 300) } : null,
      modelo: { proveedor: operacionDelTurno()?.proveedor ?? 'deepseek', llamadas: s.llamadas + s.llamadasRevisor, tokensEntrada: s.tokensEntrada, tokensSalida: s.tokensSalida },
      error: opciones.segura ? opciones.motivoSegura : null,
    };
    return {
      texto,
      escalar,
      marcar: !escalar && marcar,
      motivo,
      // (batería sobre f58a7706, 10 R4 y 36 R2: «Cliente de [EDAD] años»): la nota es para el equipo del negocio, que
      // necesita la edad. (en producción: «protocolo del agente,
      // para [NOMBRE]»): es una nota privada, así que los nombres (el del responsable y el del cliente) se ven reales y
      // ningún marcador de nombre queda a la vista; se sigue tapando el documento.
      nota: nota
        ? notaParaElEquipo(nota, {
            documento: s.datos?.numeroDocumento ?? null,
            edad: s.datos?.edad ?? null,
            nombreCliente: s.nombreDePila(s.datos),
            restaurarMarcadores: s.nombres ? (t) => s.nombres!.restaurar(t) : undefined,
          })
        : null,
      flags: [...new Set(flags)],
      llamadas: s.llamadas + s.llamadasRevisor,
      tokensEntrada: s.tokensEntrada,
      tokensSalida: s.tokensSalida,
      historial,
      estado: e,
      revisiones,
      medidas: s.medidas,
      mensajesNuevos: [],
      datos: s.datos,
      traza,
      abuso: senalAbuso,
      ...(s.efectos.material?.length && !escalar ? { material: s.efectos.material.map(envioDeMaterial) } : {}),
    };
  }
}

/**
 * La redacción del cerebro con la forma de la del camino actual (`Redaccion` de agente-llm.ts), para el enganche en
 * casos-turno.ts: `aplicarRedaccionModelo` aplica sus efectos (traspaso, marca, nota) sin tocar su texto. Pura.
 */
export function redaccionDelCerebro(r: ResultadoCerebro): Redaccion {
  return {
    texto: r.texto,
    escalar: r.escalar,
    marcar: r.marcar,
    motivo: r.motivo,
    nota: r.nota,
    redactadoPor: 'modelo',
    flags: r.flags,
    llamadas: r.llamadas,
    historial: r.historial,
    voz: null,
    material: r.material ?? [],
  };
}

/**
 * el hecho del turno con el material que puede mandar (clave, qué es y cuándo). El modelo lo cita como fuente y lo
 * manda con enviar_material. Pura.
 */
export function hechoMaterial(lista: readonly MaterialCatalogo[]): Hecho {
  const tipo = { pdf: 'documento PDF', imagen: 'imagen', enlace: 'enlace', documento: 'documento del negocio, con un enlace que vence' } as const;
  const lineas = lista.map((m) => `«${m.clave}»: ${m.titulo} (${tipo[m.tipo]}${m.servicio ? `, ${m.servicio}` : ''}). Cuándo: ${m.cuandoEnviar.replace(/\s+/g, ' ')}`);
  return { id: 'H-MATERIAL', texto: `Material del negocio que puedes mandar con enviar_material, una vez por conversación y solo si viene al caso: ${lineas.join(' · ')}` };
}

/** cómo sale cada pieza: el enlace en un mensaje de texto; el archivo, leído del CRM al enviar. Pura. */
export function envioDeMaterial(m: MaterialCatalogo): EnvioMaterial {
  const id = `crm-${m.clave}`;
  if (m.tipo === 'documento') return { id, tipo: 'enlace_documento', documentoId: m.id };
  if (m.tipo === 'enlace') return { id, tipo: 'texto', texto: `${(m.textoAlEnviar ?? m.titulo).replace(/[.:\s]+$/, '')}: ${m.url}` };
  return { id, tipo: 'archivo_crm', materialId: m.id, nombre: m.nombreArchivo ?? `${m.clave}.pdf`, mime: m.tipoMime ?? 'application/pdf', texto: m.textoAlEnviar ?? '' };
}
