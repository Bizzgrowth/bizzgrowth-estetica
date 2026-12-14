import { ZONA_HORARIA } from '../../nucleo/zona';
import {
  type ArgumentsHost,
  Body,
  Catch,
  Controller,
  type ExceptionFilter,
  Get,
  Header,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseFilters,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DATOS_PERSONA, FabricaRol, UMBRAL_REINCIDENCIA_NO_ASISTIO, type CodigoPermiso, type NombreRol, ValidadorClienteParcial, type DetalleCampo, type DocumentosParaEnviar, type EnvioDocumentoVista, type PasoAClienteVista, type PasoClientePendiente, type ResultadoPasoACliente } from '../../comun/contratos';
import { pasoClientePendienteDe } from '../crm/paso-cliente-pendiente';
import type { ConversacionChatwootLeida } from '../../integraciones/lector-chatwoot';
import { Auditor } from '../../nucleo/auditor';
import type { Contexto } from '../../nucleo/contexto';
import { BaseDatos } from '../../nucleo/base-datos';
import { Cifrador, SelladorBusqueda } from '../../nucleo/cifrador';
import { Publico } from '../../nucleo/decoradores';
import { esDeSoloLectura, puedeEfectivo } from '../../nucleo/guardia';
import { ambitoDe, idsVisibles, type QuienAmbito } from '../../nucleo/ambito-propios';
import { ErrorConflicto, ErrorNoEncontrado, ErrorValidacion } from '../../nucleo/errores-http';
import { caducaEnDe, horasDeCaducidad } from '../agenda-ia/casos-agenda-ia';
import { comparable } from '../catalogo-agente/busqueda';
import { personaPorHash, type PersonaDeConversacion } from '../chatwoot-app/persona-de-conversacion';
import { ID_ANUNCIO_VALIDO, titularLimpio, urlSegura, type AnuncioDerivado } from '../crm/anuncio-derivado';
import { CasosTareasContacto, personaDeGestion, type SujetoGestion } from '../crm/casos-tareas-contacto';
import { CasosCrm, CELULAR_CONTACTO_INVALIDO, celularDeContacto, vaciosQueSeEscriben, type ClaveVaciaCliente } from '../crm/casos-crm';
import { identidadDe } from '../crm/conversaciones-derivadas';
import { EtiquetasTemperatura } from '../crm/etiquetas-temperatura';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { CasosPipelineAsesoras } from '../pipeline-asesoras/casos-pipeline-asesoras';
import { promocionesVigentes } from '../promociones/casos-promociones';
import { bandejasDelCrm, pipelineEstandar } from '../pipeline-asesoras/pipeline-estandar';
import { CasosScoring } from '../scoring/casos-scoring';
import { decisionComercialDe } from '../supervision/campanas-autorizacion';
import {
  CLAVES_LLENABLES,
  CLIENTE_EXTRAER_DATOS,
  ErrorExtraccionRechazada,
  type ClaveLlenable,
  type ClienteExtraerDatos,
  type ExtraccionAgente,
  type PropuestaAgente,
} from './llenar-con-ia';
import { ENVIO_DOCUMENTAL_FICHA, type PuertoEnvioDocumentalFicha } from '../documental/puerto-envio-ficha';
import { mirarComoServicio, mirarConversacion, OPCIONES_PANEL_CHATWOOT, type Cabeceras, type Mirada, type OpcionesPanelChatwoot } from './panel-comun';
import { contactoConSesion, conversacionConSesion } from './sesion-chatwoot';

/**
 * La ficha del panel «Contacto» de Chatwoot (: «mejórala, agrega notas de toda la
 * información, las citas, los nombres y todos los datos que le sirvan a la asesora, hasta un botón de copiar todos los
 * datos, y quita todas estas secciones»). La pinta `frontend-crm/public/chatwoot/ficha-contacto.js`.
 *
 * `GET /api/chatwoot-botones/ficha?conversacion=N`, con la sesión de Chatwoot de quien mira (`X-Cw-*`). Con
 * `CRM_FICHA_CHATWOOT` apagado: `{activo:false}` y el script deja el panel nativo como está.
 *
 * Los datos son los que daba la Ficha CRM de la Dashboard App (quitada: la misma regla para
 * hallar a la persona, `personaPorHash`, y las mismas tablas), más lo que faltaba para la asesora: etapa del pipeline,
 * consentimiento de datos (la prueba en la auditoría del CRM), autorización comercial, el último resumen de
 * traspaso de la IA (su nota privada en Chatwoot) y el interés que anotó el agente en la conversación.
 *
 * Ficha v2 (brief y contrato confirmados por el equipo): además, para agendar rápido,
 *  · `alertas`: las etiquetas de la conversación en Chatwoot (`consulta-negocio`, `ia-apagada`,
 *    `riesgo-vital`, leídas con la sesión de quien mira, como el resumen), la edad por la fecha de nacimiento y la
 *    atención reciente que manda la cita al equipo del negocio;
 *  · `agendar`: servicio, profesional preferido, el cupo que apartó la IA, la próxima cita, el valor de la asesoría que aplica y el último pago;
 *  · `antiguedad`: la última cita asistida y su tramo;
 *  · `datosPersona`: los datos de la persona, con ✔/✖, que la asesora completa con
 *    `PATCH /api/chatwoot-botones/ficha/datos`, en la ficha del cliente o, si todavía es un lead, en el lead (056).
 *
 * CRM-ANUNCIO («el cliente vino de esta publicidad, debo obtener todos los datos
 * de por donde vino»): `origen`, el anuncio de clic a WhatsApp por el que llegó (`origenDe`). Nunca el `ctwa_clid`.
 *
 * (: «que las asesoras simplemente opriman el botón y automáticamente se llene
 * el texto que esté en la conversación»): «Llenar con IA», `POST /api/chatwoot-botones/ficha/llenar-ia` (`llenarConIa`).
 * La misma puerta que el PATCH de datos y, además, una bandeja del CRM; el agente extrae los datos de los mensajes de la
 * cliente con el modelo externo (`llenar-con-ia.ts`); aquí se llena SOLO lo que está vacío, cada dato validado aparte
 * con la regla del PATCH (lo que no pasa queda «para revisar», sin su valor) y se guarda por el mismo camino. Lo
 * enciende `CRM_FICHA_LLENAR_IA`; la ficha dice si se ofrece (`llenarIa`).
 * Auditoría («apto con correcciones»): no se ofrece ni se acepta (422) con el corte del agente activo
 * (global, de cuenta o de canal); un documento igual al celular de la
 * conversación, a revisar; y la escritura solo llena lo que sigue vacío con la fila bloqueada (cliente:
 * `CasosCrm.llenarVaciosClienteDe`; lead: `llenarVaciosEnLead`): lo que no se escribió no cuenta ni se audita.
 *
 * Requerimiento 03 del negocio, «Datos mínimos»: tras el PATCH de datos y tras «Llenar con IA», si la
 * ficha tiene los obligatorios y el celular (`datosMinimosCompletos`), la conversación recibe la etiqueta
 * `datos-minimos` de Chatwoot. La pone `EtiquetaDatosMinimos` (`etiqueta-datos-minimos.ts`), que además la reconcilia
 * cada 5 min para lo que ya constaba. Solo la pone, nunca la quita. Interruptor `CRM_ETIQUETA_DATOS_MINIMOS`.
 *
 * LLENAR-IA-9NOV:
 * · H2, el celular. (literal): «el número que escribe en el chat la persona, y por fallback el
 *    que envía chatwoot y si no se encuentra NO COLOQUES EL USUARIO, solo se debe colocar el número». El celular de la
 *    ficha es el de contacto (061, `celular_contacto_cifrado`, en el lead o en el cliente), o el de WhatsApp solo si es
 *    un número, o nada (`celularMostrado`). Nunca `chatwoot:<id>`. Se edita con el PATCH (vacío lo borra y vuelve el de
 *    WhatsApp) y lo llena «Llenar con IA» si el de contacto está vacío. `telefono_cifrado` y `telefono_hash` (la
 *    identidad con que la conversación encuentra a la persona) no se tocan nunca.
 *
 * Permiso (decisión de este frente, en la entrega): quien mira es una persona de Chatwoot, no un usuario del CRM; el
 * permiso es el de Chatwoot: si Chatwoot le deja leer ESA conversación con su sesión, ve la ficha de ESA persona y de
 * nadie más, y solo a ESA persona le puede completar los datos. La persona se resuelve aquí con el contacto que da
 * Chatwoot (nunca con ids del navegador). Cada lectura queda en la auditoría (`ficha_contacto_chatwoot_leida`) y cada
 * cambio también (`ficha_contacto_chatwoot_editada`, con las claves que cambiaron y nunca sus valores).
 */

/** Las citas que caben en la ficha: las próximas primero y luego las más recientes (como la Ficha CRM). */
const CITAS_EN_FICHA = 5;
const GESTIONES_EN_FICHA = 3;
/** Páginas de 20 mensajes que se leen hacia atrás buscando la nota del traspaso. */
const PAGINAS_TRASPASO = 3;
/**
 * El comienzo de la nota con que el agente pasa una conversación a una persona (agente-ia/src/turnos/decidir.ts,
 * `notaDeEscalado`). La prueba `chatwoot-botones-ficha.test.ts` comprueba que el agente lo sigue escribiendo así.
 */
export const INICIO_NOTA_TRASPASO = 'Agente de IA: paso esta conversación a una persona.';
/** Estados de una cita que ya no va a pasar: no cuentan como «próxima». */
const CITA_TERMINADA = ['cancelada', 'liberada', 'asistio', 'no_asistio'];
/** Estados de una reserva de la IA que siguen ocupando o pidiendo un cupo (`agenda_ia_reservas`, 042). */
const RESERVA_VIGENTE = ['apartada', 'confirmada', 'escalada'];
/**
 * Etiquetas de Chatwoot que pone el agente (`etiquetaDeMotivo` y `ETIQUETA_IA_APAGADA` de
 * `agente-ia/src/turnos/decidir.ts`). La prueba comprueba que el agente las sigue usando.
 */
export const ETIQUETAS_ALERTA = { negocio: 'consulta-negocio', iaApagada: 'ia-apagada', riesgoVital: 'riesgo-vital' } as const;
const ZONA = ZONA_HORARIA;
const TEXTO_MAXIMO_LINEA = 300;

export interface CitaContacto {
  inicio: string;
  tipo: string;
  estado: string;
  profesional: string | null;
}

export type ClaveAlerta = 'consulta_negocio' | 'area_negocio' | 'ia_apagada' | 'riesgo_vital' | 'no_asiste';
export interface Alerta {
  clave: ClaveAlerta;
  texto: string;
}

export type TramoAntiguedad = 'menos_1' | 'menos_2' | '2_a_3' | 'mas_3';

export interface ValorAsesoria {
  montoCop: number;
  motivo: 'nueva' | 'antigua_menos_2' | 'antigua_2_a_3' | 'promocion';
  texto: string;
}

export interface Agendar {
  servicio: string | null;
  profesionalPreferido: string | null;
  cupoIa: { inicio: string; estado: string; vence: string | null; servicio: string | null } | null;
  cita: { inicio: string; tipo: string; estado: string; profesional: string | null; confirmoCliente: boolean } | null;
  valor: ValorAsesoria | null;
  pago: { montoCop: number; estado: string; fecha: string } | null;
}

/** Los datos de la persona, en el orden acordado. */
/** la lista de los datos de la persona es una sola, la de `contratos/src/datos-agendar.ts` (la ficha, la IA y el agente). */
const CAMPOS = DATOS_PERSONA;

export type ClaveCampo = (typeof CAMPOS)[number]['clave'];
/**
 * Los datos guardados de la persona. `celular` es el celular de contacto (061), no el que se muestra: el que se
 * muestra sale de `celularMostrado` (LLENAR-IA-9NOV).
 */
type Valores = Record<ClaveCampo, string | null>;

/** LLENAR-IA-9NOV, H2: de dónde sale el celular que se muestra. `ficha`: el de contacto (061); `whatsapp`: el de WhatsApp. */
export type FuenteCelular = 'ficha' | 'whatsapp';

export interface CampoPersona {
  clave: ClaveCampo;
  etiqueta: string;
  valor: string | null;
  obligatorio: boolean;
  editable: boolean;
  opciones?: string[];
  /** Solo `fecha_nacimiento`. */
  edad?: number | null;
  cumpleMes?: boolean;
  /** Solo `celular`, y solo si tiene valor (LLENAR-IA-9NOV, H2): para que el panel diga de dónde sale. */
  fuente?: FuenteCelular;
}

export interface DatosPersona {
  editable: boolean;
  /** Por qué no se puede editar (`null` si se puede). */
  aviso: string | null;
  faltanObligatorios: number;
  faltan: number;
  campos: CampoPersona[];
}

/**
 * CRM-ANUNCIO: el anuncio por el que llegó. `fuente`: `lead`, el primer anuncio guardado en su lead (058, primer toque);
 * `conversacion`, el de ESTA conversación, que tiene en memoria el sincronizador (un cliente sin lead, o un lead que
 * aún no se ha escrito); `atributos`, el que publicó el agente en la conversación (`anuncio`, `anuncio_id`), sin enlace.
 */
export interface OrigenAnuncio {
  tipo: 'anuncio';
  anuncioId: string;
  titular: string | null;
  /** Solo `https://`. */
  url: string | null;
  tipoMedio: string | null;
  /** Cuándo escribió por ese anuncio (ISO), o `null` si la fuente no lo sabe. */
  fecha: string | null;
  fuente: 'lead' | 'conversacion' | 'atributos';
}

/**
 * la conversación es de un número conectado por QR; `linea`, el rótulo que se enseña.:
 * también una línea oficial adicional (Cloud API conectada desde «Números oficiales»), con su rótulo «WhatsApp · …»: el
 * navegador solo enseña el rótulo.
 */
export interface OrigenLineaQr {
  tipo: 'linea_qr';
  linea: string;
}

/** Las columnas de la 058 del lead. */
export interface AnuncioDelLead {
  anuncio_id: string | null;
  anuncio_titular: string | null;
  anuncio_url: string | null;
  anuncio_tipo_medio: string | null;
  anuncio_en: Date | string | null;
}

export type FichaContacto =
  | { activo: false }
  | {
      activo: true;
      conversacion: number;
      /** `null`: el contacto no tiene ficha en el CRM (ni cliente ni lead). */
      persona: { tipo: 'cliente' | 'lead'; nombre: string; estado: string; rutaCrm: string } | null;
      /**
       * Lo que da Chatwoot del contacto (ya lo ve quien mira). F5: `usuario`, su usuario en la red (WhatsApp
       * sin número, Instagram o Facebook), para enseñar algo cuando no hay nombre; `id`, el del contacto en Chatwoot, para
       * que la ficha liste sus otras conversaciones (con la sesión de quien mira).
       */
      contacto: { nombre: string | null; telefono: string | null; usuario?: string | null; id?: number | null };
      /** El servicio que el equipo le puso al lead en el CRM y el interés que anotó el agente en la conversación. */
      intereses: string[];
      /** Solo clientes: las leads no tienen citas. */
      citas: { proxima: CitaContacto | null; lista: CitaContacto[] };
      pipeline: { pipeline: string; etapa: string; desde: string }[];
      temperatura: string | null;
      /**
       * 059 (decisión 2): la temperatura la fijó a mano una asesora (su nombre en Chatwoot y cuándo); el
       * recálculo no la pisa hasta «Volver a automático». `null`: la calcula el motor.
       */
      temperaturaFijada: { por: string | null; en: string } | null;
      /**
       * Decisión 2 («Etapa y temperatura» editables desde la ficha): lo que la asesora puede cambiar
       * aquí. `null`: nada (contacto sin ficha, teléfono sin verificar, cliente o lead ya convertido: el pipeline
       * estandarizado es de leads). `etapa`: el pipeline estandarizado con sus etapas y la actual de la persona en él
       * (`null`: sin etapa, o en otro pipeline: `enOtroPipeline`).
       */
      editar: {
        temperatura: boolean;
        etapa: { pipelineId: string; pipeline: string; actualId: string | null; enOtroPipeline: boolean; etapas: { id: string; nombre: string }[] } | null;
      } | null;
      /**
       * Por qué `editar` es `null` en un lead que por lo demás se podría editar (corrección (c) de la auditoría del
       * coherente con): hoy, que la conversación es de una bandeja que no lee el CRM
       * (`CHATWOOT_BANDEJAS_CRM`). `null` en cualquier otro caso.
       */
      motivoNoEditable: string | null;
      consentimientoDatos: { estado: 'aceptado' | 'rechazado' | 'sin_registro'; fecha: string | null };
      /** `sin_dato`: la tabla aún no existe (migración 053 sin aplicar) o no se pudo leer. */
      autorizacionComercial: 'aceptada' | 'rechazada' | 'retirada' | 'sin_registro' | 'sin_dato';
      /** `linea`: motivo y lo que ya dio, en una línea (`lineaDeTraspaso`). */
      resumenTraspaso: { texto: string; fecha: string; linea: string | null } | null;
      /**
       * el resumen breve y vigente del caso que deja el agente en la ficha del CRM al cerrar cada tramo (qué
       * busca, qué se le respondió y en qué quedó), el más reciente del lead o del cliente. `null` si no hay.
       */
      resumenCaso: { texto: string; fecha: string } | null;
      notas: { texto: string | null; gestiones: { fecha: string; tipo: string; resultado: string; nota: string | null }[] };
      alertas: Alerta[];
      agendar: Agendar;
      antiguedad: { ultimaAtencion: string | null; tramo: TramoAntiguedad | null };
      datosPersona: DatosPersona;
      /**
       * se ofrece «Llenar con IA» (interruptor encendido, agente configurado, datos editables y una bandeja del
       * CRM). El script lo pinta solo si además falta algún dato.
       */
      llenarIa: boolean;
      /**
       * «Pasar a cliente» desde aquí. `null`: no aplica (no es un lead sin convertir de una bandeja del
       * CRM, o el teléfono no está verificado). `puede`: quien mira está vinculado a un usuario del CRM con acceso a
       * Clientes (`usuarios_chatwoot`, Pipeline › Asesoras en Chatwoot) y el lead tiene los datos; si no, `motivo`.
       * `plan`: qué haría (crear o unir) y con qué datos (el documento, enmascarado).
       */
      pasarACliente: { puede: boolean; motivo: string | null; plan: PasoAClienteVista | null; pendiente?: PasoClientePendiente | null } | null;
      /**
       * CRM-ANUNCIO: el anuncio de clic a WhatsApp por el que llegó;: si no, la línea por QR de esta conversación
       * («WhatsApp QR · <nombre de la bandeja>»); `null` si no hay ninguno.
       */
      origen: OrigenAnuncio | OrigenLineaQr | null;
      /**
       * Tareas con fecha y llamadas: las tareas pendientes de la persona, cuántas citas no asistió y si quien mira puede
       * registrar llamadas y tareas aquí (`puede`: su usuario de Chatwoot está vinculado a un usuario del CRM con el
       * módulo de la persona, Leads o Clientes; si no, `motivo`). `null`: el contacto no está en el CRM.
       */
      seguimiento: SeguimientoFicha | null;
      /**
       * «Enviar documento»: quien mira está vinculado a un usuario del CRM activo con el módulo Documentos. Sin vínculo o
       * sin el módulo, `false` y la ficha no enseña el botón (como el módulo en el panel).
       */
      enviarDocumentos: boolean;
    };

/** Una tarea pendiente, como la pinta la ficha. */
export interface TareaFicha {
  id: string;
  titulo: string;
  fecha: string;
  hora: string | null;
  responsable: string | null;
  vencida: boolean;
  automatica: boolean;
}

export interface SeguimientoFicha {
  tareas: TareaFicha[];
  noAsistio: number;
  puede: boolean;
  motivo: string | null;
}

type FichaActiva = Extract<FichaContacto, { activo: true }>;
type Obj = Record<string, unknown>;
const o = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const texto = (x: unknown): string | null => (typeof x === 'string' && x.trim() ? x.trim() : null);

/**
 * F5: el usuario del contacto en su red, de lo que Chatwoot guarda en `additional_attributes`
 * (`social_whatsapp_user_name` para WhatsApp sin número, `social_instagram_user_name`, o `social_profiles`). Sin «@».
 */
function usuarioDeRedes(remitente: Record<string, unknown>): string | null {
  const a = remitente['additional_attributes'];
  if (!a || typeof a !== 'object') return null;
  const atributos = a as Record<string, unknown>;
  const perfiles = atributos['social_profiles'] && typeof atributos['social_profiles'] === 'object' ? (atributos['social_profiles'] as Record<string, unknown>) : {};
  for (const v of [atributos['social_whatsapp_user_name'], atributos['social_instagram_user_name'], perfiles['instagram'], perfiles['facebook']]) {
    const t = texto(v);
    if (t) return t.replace(/^@/, '');
  }
  return null;
}

export const AVISO_SIN_PERSONA = 'Este contacto no está en el CRM: sus datos no se pueden guardar desde aquí.';
/** Auditoría F2-2: el teléfono del contacto no es el de su WhatsApp (alguien lo cambió en Chatwoot) o no se pudo comprobar. */
export const AVISO_SIN_VERIFICAR = 'El teléfono de este contacto no coincide con el de su WhatsApp: la ficha no muestra ni guarda datos del CRM.';
/**
 * Un lead NO se convierte en cliente desde la ficha («Guardarlos en el
 * lead»): sus datos se guardan en el propio lead (056), sin sacarlo del pipeline «Contact center», y pasan
 * al cliente cuando se convierte (`CasosCrm.convertirLead`). Solo un lead ya convertido (que no debería llegar aquí:
 * su teléfono lleva al cliente) no se edita.
 */
export const AVISO_LEAD_CONVERTIDO = 'Este lead ya se convirtió en cliente: completa sus datos en la ficha del cliente en el CRM.';
const DOCUMENTO_REPETIDO = 'Ese documento ya está en otra ficha del CRM. Revisa si el cliente está duplicada.';
/** Decisión 2: la etapa y la temperatura se cambian en un lead sin convertir (el pipeline estandarizado y el scoring son de leads). */
/** por qué no se ofrece «Pasar a cliente» a quien mira en Chatwoot. */
export const AVISO_SIN_USUARIO_CRM = 'Para pasar a cliente desde aquí, tu usuario de Chatwoot tiene que estar vinculado a tu usuario del CRM (Pipeline › Asesoras en Chatwoot).';
export const AVISO_SIN_CLIENTES = 'Tu usuario del CRM no tiene acceso a Clientes: pídelo a quien administra el CRM.';
/** Llamadas y tareas desde la ficha: las registra un usuario del CRM, con el módulo de la persona. */
export const AVISO_SEGUIMIENTO_SIN_USUARIO = 'Para registrar llamadas y tareas desde aquí, tu usuario de Chatwoot tiene que estar vinculado a tu usuario del CRM (Pipeline › Asesoras en Chatwoot).';
export const AVISO_SIN_LEADS = 'Tu usuario del CRM no tiene acceso a Leads: pídelo a quien administra el CRM.';
/** La persona de la conversación es de otra persona del equipo: con «solo lo suyo» no se registra nada en su ficha. */
export const AVISO_DE_OTRA_PERSONA = 'A esta persona la atiende otra persona del equipo: pídele a ella o a coordinación que lo registre.';
export const AVISO_SEGUIMIENTO_FUERA = 'Esta conversación es de una bandeja que el CRM no gestiona: las llamadas y tareas se registran en el CRM.';
/** «Enviar documento» desde la ficha: lo envía el usuario del CRM vinculado, con el módulo Documentos. */
export const AVISO_DOCUMENTOS_SIN_USUARIO = 'Para enviar documentos desde aquí, tu usuario de Chatwoot tiene que estar vinculado a tu usuario del CRM (Pipeline › Asesoras en Chatwoot).';
export const AVISO_SIN_DOCUMENTOS = 'Tu usuario del CRM no tiene acceso a Documentos: pídelo a quien administra el CRM.';
export const AVISO_DOCUMENTOS_SOLO_LECTURA = 'Tu rol del CRM solo consulta: no envía documentos.';
export const AVISO_DOCUMENTOS_FUERA = 'Esta conversación es de una bandeja que el CRM no gestiona: el documento se envía desde Documentos en el CRM.';
export const AVISO_SOLO_LEAD = 'La etapa y la temperatura se cambian en un lead sin convertir: esta persona ya es cliente.';
export const AVISO_SIN_ESTANDAR = 'Todavía no hay un pipeline de las asesoras elegido: la etapa no se puede cambiar desde aquí. Pídeselo a quien administra el CRM.';
/** En otro pipeline (no el estandarizado): la ficha solo la enseña («Ahora: X › Y»); se mueve desde el panel Pipeline. */
export const AVISO_OTRO_PIPELINE = 'Esta persona está en otro pipeline: muévela desde el panel Pipeline.';
/**
 * Corrección (c) de la auditoría, coherente con: la etapa y la temperatura solo se cambian en las
 * conversaciones de las bandejas que lee el CRM (`CHATWOOT_BANDEJAS_CRM`).
 */
export const AVISO_BANDEJA_FUERA = 'Esta conversación es de una línea que el CRM aún no gestiona: la etapa y la temperatura no se cambian desde aquí.';
/** las líneas por QR las atienden solo personas: ni «Llenar con IA» ni ninguna otra lectura de la IA. */
export const AVISO_LLENAR_LINEA_QR = 'Esta línea la atienden solo personas: «Llenar con IA» no está disponible aquí. Completa los datos a mano.';
/** «Llenar con IA» solo en las conversaciones de las bandejas que lee el CRM (como la etapa y la temperatura). */
export const AVISO_LLENAR_BANDEJA_FUERA = 'Esta conversación es de una línea que el CRM aún no gestiona: «Llenar con IA» no está disponible aquí. Completa los datos a mano.';
export const NADA_QUE_LLENAR = 'Ya están todos los datos: no hay nada que llenar.';
/** Auditoría: el corte del agente (pausa global, de cuenta o de canal; `supervision/casos-kill-switch.ts`) detiene también el botón. */
export const AVISO_LLENAR_PAUSA = 'La IA está apagada: «Llenar con IA» no está disponible. Completa los datos a mano.';
/** El canal del corte: el mismo que mira el agente (`CANAL` de `interno/casos-agente-interno.ts`). */
const CANAL_DEL_CORTE = 'whatsapp';
/**
 * («nombres de solo letras», «fecha real con edad razonable»): además de la regla del PATCH, lo que llena la IA
 * pasa por estas. La edad propuesta debe quedar entre `EDAD_MINIMA_IA` y `EDAD_MAXIMA_IA`.
 */
export const EDAD_MINIMA_IA = 0;
export const EDAD_MAXIMA_IA = 110;
const SOLO_LETRAS = /^\p{L}[\p{L}\p{M}' .-]*$/u;
export const MOTIVO_SOLO_LETRAS = 'Solo letras: revísalo en la conversación.';
export const MOTIVO_EDAD = `La edad no queda entre ${EDAD_MINIMA_IA} y ${EDAD_MAXIMA_IA} años: revisa la fecha en la conversación.`;
export const MOTIVO_CELULAR = 'Es el mismo número del celular de la conversación: revisa el documento en la conversación.';
const NOMBRES_IA: readonly ClaveLlenable[] = ['nombres', 'primer_apellido', 'segundo_apellido'];
/** Cada dato se valida aparte; el tipo y el número de un documento, juntos (como en el PATCH). */
const GRUPOS_IA: readonly (readonly ClaveLlenable[])[] = [
  ['nombres'],
  ['primer_apellido'],
  ['segundo_apellido'],
  ['tipo_documento', 'documento'],
  ['fecha_nacimiento'],
  // LLENAR-IA-9NOV, H2: el celular que la persona escribió en el chat.
  ['celular'],
  ['correo'],
  ['direccion'],
];

export interface ParaRevisar {
  clave: ClaveLlenable;
  /** El motivo de la regla, nunca el valor. */
  motivo: string;
}

/** Lo que responde `POST …/ficha/llenar-ia`: la ficha ya guardada y qué pasó con cada dato. */
export interface ResultadoLlenarIa {
  ficha: FichaContacto;
  llenados: ClaveLlenable[];
  para_revisar: ParaRevisar[];
  /** Nada que llenar ni que revisar entre los datos que faltaban. */
  sin_datos: boolean;
}

const NIVELES = ['frio', 'tibio', 'caliente'] as const;
type NivelFicha = (typeof NIVELES)[number];
const OBLIGATORIO_PERSONA = 'Es obligatorio.';

//*********************************************//
//****  Piezas puras (probadas una a una)  ****//
//*********************************************//

/** La última nota de traspaso del agente entre estos mensajes (`messages#index`), o `null`. Pura. */
export function notaDeTraspaso(mensajes: readonly unknown[]): { texto: string; fecha: string } | null {
  let mejor: { id: number; texto: string; creado: number } | null = null;
  for (const crudo of mensajes) {
    const m = o(crudo);
    const contenido = texto(m['content']);
    const id = Number(m['id']);
    if (!contenido || m['private'] !== true || o(m['sender'])['type'] !== 'agent_bot' || !contenido.startsWith(INICIO_NOTA_TRASPASO)) continue;
    if (!mejor || id > mejor.id) mejor = { id, texto: contenido, creado: Number(m['created_at']) };
  }
  if (!mejor) return null;
  const ms = mejor.creado < 1e12 ? mejor.creado * 1000 : mejor.creado;
  return { texto: mejor.texto.slice(0, 2_000), fecha: Number.isFinite(ms) ? new Date(ms).toISOString() : '' };
}

/**
 * UNA línea con el motivo del traspaso y lo que ya dio (servicio, día, hora), para la ficha (el texto completo va
 * en «ver más»). Lee el formato de `notaDeEscalado` y `loQueYaDio` (agente-ia/src/turnos/decidir.ts) y los resúmenes
 * de agenda («Servicio: X. Día: Y. Hora: Z.», agente-ia/src/motor/reglas.ts). Pura; `null` si no hay motivo.
 */
export function lineaDeTraspaso(nota: string): string | null {
  const [cabeza = '', ...resto] = nota.split('\nResumen del agente:');
  const resumen = resto.join('\nResumen del agente:');
  const inicioDio = cabeza.indexOf('Lo que ya dio: ');
  const conPorQue = /Por qué: /.exec(cabeza);
  let porQue = conPorQue ? cabeza.slice(conPorQue.index + 'Por qué: '.length, inicioDio >= 0 ? inicioDio : undefined).trim() : '';
  const urgente = porQue.startsWith('URGENTE: ');
  if (urgente) porQue = porQue.slice('URGENTE: '.length);
  const corte = porQue.search(/[:;]| \(|\.\s|\.$/);
  let motivo = (corte >= 0 ? porQue.slice(0, corte) : porQue).trim();
  if (motivo) motivo = `${urgente ? 'URGENTE: ' : ''}${motivo.charAt(0).toUpperCase()}${motivo.slice(1)}`;

  let partes: string[] = [];
  if (inicioDio >= 0) {
    partes = cabeza
      .slice(inicioDio + 'Lo que ya dio: '.length)
      .trim()
      .replace(/\.$/, '')
      .split(';')
      .map((p) => p.trim())
      .filter(Boolean);
  } else {
    // «Servicio: X. Día: Y. Hora: 10:00 a. m. El nombre…»: cada valor llega hasta «. » seguido de mayúscula.
    const dato = (etiqueta: string, nombre: string) => {
      const m = new RegExp(`${etiqueta}: (.+?)\\.(?:\\s+(?=[A-ZÁÉÍÓÚÑ¿])|\\s*$)`).exec(resumen);
      // «10:00 a. m.»: el punto final de la hora es también el de la frase.
      const valor = m?.[1]?.trim().replace(/\b([ap])\. m$/, '$1. m.');
      return valor && !/^sin /i.test(valor) ? [`${nombre} ${valor}`] : [];
    };
    partes = [...dato('Servicio', 'servicio'), ...dato('Día', 'día'), ...dato('Hora', 'hora')];
  }
  if (!motivo && !partes.length) return null;
  const linea = [motivo, partes.join('; ')].filter(Boolean).join(' · ');
  return linea.length > TEXTO_MAXIMO_LINEA ? `${linea.slice(0, TEXTO_MAXIMO_LINEA - 1)}…` : linea;
}

/** Las etiquetas de la conversación (`labels` de `conversations#show`, leída con la sesión de quien mira). Pura. */
function etiquetasDe(mirada: Mirada): string[] {
  return Array.isArray(mirada.datos['labels']) ? (mirada.datos['labels'] as unknown[]).filter((e): e is string => typeof e === 'string') : [];
}

/**
 * La conversación es de una bandeja que lee el CRM (`CHATWOOT_BANDEJAS_CRM`, las líneas por QR; vacía: todas).
 * Corrección (c). `filtro`: el del sincronizador si lo hay (`filtroBandejas`), si no, el de la variable.
 */
function enBandejaDelCrm(mirada: Mirada, filtro: Set<number> | null): boolean {
  return !filtro || filtro.has(Number(mirada.datos['inbox_id']));
}

/**
 * Auditoría F2-2: el teléfono del contacto es el de su WhatsApp. Verdadero solo si `contacto` (el `payload` de
 * `contacts#show`) es ese contacto, su `phone_number` es `telefono`, y tiene un `contact_inbox` de la bandeja
 * `bandejaId`, de tipo `Channel::Whatsapp`, cuyo `source_id` (el wa_id, sin «+») son los mismos dígitos. Pura.
 *
 * (`lineaQr`): en una línea por QR la bandeja es `Channel::Api` y Chatwoot le pone al contacto un `source_id`
 * aleatorio (`SecureRandom.uuid`, `app/builders/contact_inbox_builder.rb#L24-L25`, v4.17.1). Lo que dice el número es el
 * `identifier` que escribe Evolution, el JID de WhatsApp `<dígitos>@s.whatsapp.net` (`createContact` y
 * `createConversation` de `chatwoot.service.ts`, tag 2.3.7, L293-L334 y L632-L660), que `contacts#show` trae
 * (`_contact.json.jbuilder#L8`, v4.17.1; los dos leídos). Se exige ese `identifier` con los mismos dígitos y un `contact_inbox` de esa bandeja `Channel::Api`. Es
 * más débil que el wa_id: un agente de Chatwoot puede editar el `identifier` (lo acepta y lo deja escrito). Un JID
 * `@lid` (sin el número) no se verifica.
 */
export function telefonoVerificadoEnWhatsapp(
  contacto: Record<string, unknown>,
  contactoId: number,
  telefono: string,
  bandejaId: number,
  opciones: { lineaQr?: boolean } = {},
): boolean {
  if (Number(contacto['id']) !== contactoId || texto(contacto['phone_number']) !== telefono) return false;
  const digitos = telefono.replace(/^\+/, '');
  if (!/^\d{8,15}$/.test(digitos)) return false;
  const bandejas = Array.isArray(contacto['contact_inboxes']) ? (contacto['contact_inboxes'] as unknown[]) : [];
  if (opciones.lineaQr) {
    if (contacto['identifier'] !== `${digitos}@s.whatsapp.net`) return false;
    return bandejas.some((crudo) => {
      const bandeja = o(o(crudo)['inbox']);
      return Number(bandeja['id']) === bandejaId && bandeja['channel_type'] === 'Channel::Api';
    });
  }
  return bandejas.some((crudo) => {
    const ci = o(crudo);
    const bandeja = o(ci['inbox']);
    return Number(bandeja['id']) === bandejaId && bandeja['channel_type'] === 'Channel::Whatsapp' && ci['source_id'] === digitos;
  });
}

/**
 * quien escribe por WhatsApp con nombre de usuario no comparte su número: Chatwoot crea el contacto sin
 * teléfono y con un `source_id` que no es un número (el identificador de usuario de WhatsApp, p. ej. «CO…»). Es una
 * persona real de esa línea: se identifica por su contacto de Chatwoot (`chatwoot:<id>`), que ningún agente puede editar.
 * `true` solo si el contacto es ese, no tiene teléfono y tiene un `contact_inbox` de WhatsApp en esa bandeja con ese
 * `source_id` no numérico. Pura.
 */
export function usuarioWhatsappSinTelefono(contacto: Record<string, unknown>, contactoId: number, bandejaId: number): boolean {
  return !texto(contacto['phone_number']) && usuarioWhatsapp(contacto, contactoId, bandejaId);
}

/**
 * el contacto escribe por WhatsApp con nombre de usuario en esa bandeja (su `source_id` no es un número),
 * tenga o no un teléfono escrito a mano en Chatwoot. Ese teléfono no lo identifica (lo edita cualquier agente): la
 * identidad es su contacto (`chatwoot:<id>`). Pura.
 */
export function usuarioWhatsapp(contacto: Record<string, unknown>, contactoId: number, bandejaId: number): boolean {
  if (Number(contacto['id']) !== contactoId) return false;
  const bandejas = Array.isArray(contacto['contact_inboxes']) ? (contacto['contact_inboxes'] as unknown[]) : [];
  return bandejas.some((crudo) => {
    const ci = o(crudo);
    const bandeja = o(ci['inbox']);
    const fuente = typeof ci['source_id'] === 'string' ? ci['source_id'].trim() : '';
    return Number(bandeja['id']) === bandejaId && bandeja['channel_type'] === 'Channel::Whatsapp' && fuente !== '' && !/^\+?\d+$/.test(fuente);
  });
}

/**
 * en una línea por QR, quien escribe con el número oculto (WhatsApp manda solo su identificador interno,
 * típico de quien llega por un anuncio). Evolution crea el contacto sin teléfono y con el `identifier` `<dígitos>@lid`.
 * Es una persona real de esa línea: se identifica por su contacto de Chatwoot (`chatwoot:<id>`). Cuando WhatsApp da el
 * número, Evolution le pone al MISMO contacto el teléfono y el `identifier` `<número>@s.whatsapp.net`.
 * `true` solo si el contacto es ese, no tiene teléfono, su `identifier` es un `@lid` y tiene un `contact_inbox` de esa
 * bandeja `Channel::Api`. Pura.
 */
export function usuarioQrSinNumero(contacto: Record<string, unknown>, contactoId: number, bandejaId: number): boolean {
  if (Number(contacto['id']) !== contactoId || texto(contacto['phone_number'])) return false;
  const identificador = typeof contacto['identifier'] === 'string' ? contacto['identifier'].trim() : '';
  if (!/^\d{5,20}@lid$/.test(identificador)) return false;
  const bandejas = Array.isArray(contacto['contact_inboxes']) ? (contacto['contact_inboxes'] as unknown[]) : [];
  return bandejas.some((crudo) => {
    const bandeja = o(o(crudo)['inbox']);
    return Number(bandeja['id']) === bandejaId && bandeja['channel_type'] === 'Channel::Api';
  });
}

/** Los intereses sin repetir (sin mayúsculas ni espacios de más), en el orden en que llegan. Pura. */
export function interesesDe(...fuentes: (string | null | undefined)[]): string[] {
  const vistos = new Set<string>();
  const salida: string[] = [];
  for (const f of fuentes) {
    for (const parte of String(f ?? '').split(',')) {
      const limpio = parte.trim();
      const clave = limpio.toLowerCase();
      if (!limpio || vistos.has(clave)) continue;
      vistos.add(clave);
      salida.push(limpio);
    }
  }
  return salida;
}

/** `AAAA-MM-DD` de hoy en la zona del negocio. */
export function hoyEnBogota(ahora: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ahora);
}

/** Años cumplidos el día `hoy` (los dos `AAAA-MM-DD`). Pura. */
export function edadDe(fechaNacimiento: string, hoy: string): number {
  const [a, m, d] = fechaNacimiento.split('-').map(Number) as [number, number, number];
  const [ha, hm, hd] = hoy.split('-').map(Number) as [number, number, number];
  return ha - a - (hm < m || (hm === m && hd < d) ? 1 : 0);
}

/**
 * El tramo desde la última atención (cita `asistio`). El primero es el umbral de recurrencia del CRM
 * (`ajustes_cuenta.umbral_recurrente_meses`, 12 en producción medido): la misma regla con que el agente
 * manda la cita al equipo del negocio (`recurrente` en `interno/casos-agente-interno.ts`). Los de 2 y 3 años son los
 * de «Clientes antiguas» en `agente-ia/conocimiento/base-conocimiento.json` (`datos_negocio`). Pura.
 *
 * [VERIFICAR] la base dice «si se hizo un SERVICIO hace menos de un año»; aquí, como el agente, cuenta cualquier
 * cita asistida (asesoría, servicio o control).
 */
export function tramoDeAntiguedad(ultima: Date | null, ahora: Date, umbralMeses: number): TramoAntiguedad | null {
  if (!ultima) return null;
  // `ultima` + N meses, con el día recortado al último del mes (31-ago + 6 meses = 28-feb), como `make_interval` en SQL.
  const mas = (meses: number) => {
    const d = new Date(ultima.getTime());
    const dia = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + meses);
    d.setUTCDate(Math.min(dia, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
    return d.getTime();
  };
  const t = ahora.getTime();
  if (t < mas(umbralMeses)) return 'menos_1';
  if (t < mas(24)) return 'menos_2';
  if (t <= mas(36)) return '2_a_3';
  return 'mas_3';
}

/** «$150.000»: el monto al comienzo de `valor.texto`, que la ficha quita para no repetirlo (`porqueValor` en ficha-contacto.js). */
/**
 * Auditoría de la ficha v2 (F2-12): con el valor completo, recordar a la asesora que revise si aplica una promoción.
 * Hasta el texto estaba escrito aquí («spa o corporal: 50 % si agenda dentro de 7 días», de
 * `base-conocimiento.json`). Desde la 099 la única fuente es el módulo «Promociones»: el recordatorio sale solo si hay
 * una promoción encendida y vigente hoy para lo que le interesa (o, sin interés conocido, si hay alguna). Pura.
 */
export function recordatorioPromociones(vigentes: readonly { servicio: string }[], intereses: readonly string[]): string | null {
  if (!vigentes.length) return null;
  const buscados = intereses.map(comparable).filter(Boolean);
  if (!buscados.length) return 'Hay promociones vigentes: revisa en Promociones si alguna aplica.';
  const nombres = [...new Set(vigentes.map(v => v.servicio).filter(n => {
    const c = comparable(n);
    return c && buscados.some(b => b.includes(c) || c.includes(b));
  }))];
  return nombres.length ? `Promoción vigente de ${nombres.join(', ')}: revisa en Promociones si aplica.` : null;
}
const pesos = (n: number) => `$${new Intl.NumberFormat('es-CO').format(n)}`;
const periodo = (meses: number) => (meses % 12 === 0 ? (meses === 12 ? '1 año' : `${meses / 12} años`) : `${meses} meses`);

/**
 * El valor de la asesoría que aplica. Reglas de `agente-ia/conocimiento/base-conocimiento.json` (`datos_negocio`):
 *  · «Asesoría»: «300.000 pesos para clientes nuevas» (el monto es `ajustes_cuenta.costo_asesoria_cop`, el mismo
 * que da el agente; 300000 en producción, medido);
 *  · «Clientes antiguas»: «hace menos de un año: se remite directo al equipo del negocio […]. Menos de 2 años: la asesoría
 *    es gratis. De 2 a 3 años: 50 % de descuento, 150.000, que podrían abonarse al servicio».
 * Más de 3 años: la base no da descuento, valor completo. Con el valor completo, `promocion`: el recordatorio del
 * módulo «Promociones» (`recordatorioPromociones`), si hay una vigente; el CRM no decide si aplica: lo decide la asesora.
 * Sin monto configurado, `null`. Pura.
 */
export function valorDeAsesoria(tramo: TramoAntiguedad | null, costoCop: number, umbralMeses: number, promocion: string | null = null): ValorAsesoria | null {
  const conPromocion = (t: string) => (promocion ? `${t} ${promocion}` : t);
  if (!Number.isInteger(costoCop) || costoCop <= 0) return null;
  switch (tramo) {
    case 'menos_1':
      return { montoCop: 0, motivo: 'antigua_menos_2', texto: `Gratis: la atendieron hace menos de ${periodo(umbralMeses)}. La agenda el equipo del negocio, no el contact center.` };
    case 'menos_2':
      return { montoCop: 0, motivo: 'antigua_menos_2', texto: 'Gratis: la atendieron hace menos de 2 años.' };
    case '2_a_3': {
      const mitad = Math.round(costoCop / 2);
      return { montoCop: mitad, motivo: 'antigua_2_a_3', texto: `${pesos(mitad)} (50 %): la atendieron hace 2 a 3 años; podría abonarse al servicio.` };
    }
    case 'mas_3':
      return { montoCop: costoCop, motivo: 'nueva', texto: conPromocion(`${pesos(costoCop)}: su última atención fue hace más de 3 años.`) };
    default:
      return { montoCop: costoCop, motivo: 'nueva', texto: conPromocion(`${pesos(costoCop)} (cliente nueva).`) };
  }
}

/** Las alertas, en el orden del brief: consulta especializada, equipo del negocio, IA apagada, riesgo vital. Pura. */
/** Un 422 del CRM (validación de la llamada o de la tarea) como el 422 de la ficha, con su texto en `general`. */
async function enErroresDeFicha<T>(trabajo: () => Promise<T>): Promise<T> {
  try {
    return await trabajo();
  } catch (error) {
    if (error instanceof ErrorDatosFicha) throw error;
    if (error instanceof ErrorValidacion) {
      const texto = error.detalles.map((d) => d.mensaje).join(' ') || error.message;
      throw new ErrorDatosFicha({ general: texto });
    }
    throw error;
  }
}

/** Quien agenda varias veces sin ir: la ficha lo avisa para confirmar bien la próxima cita. */
export function alertaNoAsiste(noAsistio: number): Alerta {
  return { clave: 'no_asiste', texto: `No asistió a ${noAsistio} citas: confírmale bien la próxima antes de agendar.` };
}

export function alertasDe(entrada: { etiquetas: readonly string[]; edad: number | null; tramo: TramoAntiguedad | null; ultimaAtencion: Date | null; umbralMeses: number }): Alerta[] {
  const { etiquetas, edad, tramo, ultimaAtencion, umbralMeses } = entrada;
  const salida: Alerta[] = [];
  if (etiquetas.includes(ETIQUETAS_ALERTA.negocio)) {
    salida.push({ clave: 'consulta_negocio', texto: 'Consulta especializada pendiente: la responde el equipo del negocio (el profesional responsable) antes de seguir.' });
  }
  if (tramo === 'menos_1' && ultimaAtencion) {
    const fecha = new Intl.DateTimeFormat('es-CO', { timeZone: ZONA, day: 'numeric', month: 'long', year: 'numeric' }).format(ultimaAtencion);
    salida.push({ clave: 'area_negocio', texto: `Atendida hace menos de ${periodo(umbralMeses)} (última atención: ${fecha}): la agenda el equipo del negocio, no el contact center.` });
  }
  if (etiquetas.includes(ETIQUETAS_ALERTA.iaApagada)) {
    salida.push({ clave: 'ia_apagada', texto: 'IA apagada en esta conversación: la atiende una persona.' });
  }
  if (etiquetas.includes(ETIQUETAS_ALERTA.riesgoVital)) {
    salida.push({ clave: 'riesgo_vital', texto: 'Riesgo vital: escríbele ya y avisa al profesional responsable.' });
  }
  return salida;
}

/**
 * CRM-ANUNCIO: el origen que enseña la ficha, en este orden: el anuncio del lead (primer toque, lo que el CRM guarda),
 * el de esta conversación (del `referral` de su primer mensaje, que lee el sincronizador) y, de respaldo, el que publicó
 * el agente en los atributos de la conversación. Todo pasa otra vez por las mismas reglas (id de dígitos, titular sin
 * caracteres de control, enlace solo https): un dato raro se descarta, nunca se pinta. Pura.
 */
export function origenDe(entrada: { lead: AnuncioDelLead | null; conversacion: AnuncioDerivado | null | undefined; atributos: unknown }): OrigenAnuncio | null {
  const { lead, conversacion } = entrada;
  const fecha = (x: Date | string | number | null | undefined) => {
    const ms = x instanceof Date ? x.getTime() : typeof x === 'number' ? x : typeof x === 'string' ? Date.parse(x) : NaN;
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  };
  const medio = (x: unknown) => (typeof x === 'string' && /^[a-z_]{1,20}$/.test(x) ? x : null);
  if (lead?.anuncio_id && ID_ANUNCIO_VALIDO.test(lead.anuncio_id)) {
    return {
      tipo: 'anuncio',
      anuncioId: lead.anuncio_id,
      titular: titularLimpio(lead.anuncio_titular),
      url: urlSegura(lead.anuncio_url),
      tipoMedio: medio(lead.anuncio_tipo_medio),
      fecha: fecha(lead.anuncio_en),
      fuente: 'lead',
    };
  }
  if (conversacion && ID_ANUNCIO_VALIDO.test(conversacion.id)) {
    return {
      tipo: 'anuncio',
      anuncioId: conversacion.id,
      titular: titularLimpio(conversacion.titular),
      url: urlSegura(conversacion.url),
      tipoMedio: medio(conversacion.tipoMedio),
      fecha: fecha(conversacion.en),
      fuente: 'conversacion',
    };
  }
  const atributos = o(entrada.atributos);
  const crudo = atributos['anuncio_id'];
  const id = typeof crudo === 'number' && Number.isSafeInteger(crudo) ? String(crudo) : texto(crudo);
  if (id && ID_ANUNCIO_VALIDO.test(id)) {
    return { tipo: 'anuncio', anuncioId: id, titular: titularLimpio(atributos['anuncio']), url: null, tipoMedio: null, fecha: null, fuente: 'atributos' };
  }
  return null;
}

/**
 * Los campos de la persona con su ✔/✖ y las cuentas. `valores.celular` es el que se muestra (`celularMostrado`) y
 * `fuenteCelular`, de dónde sale (LLENAR-IA-9NOV: el celular es editable como los demás). Pura.
 */
export function datosPersonaDe(valores: Valores, editable: boolean, aviso: string | null, hoy: string, fuenteCelular: FuenteCelular | null = null): DatosPersona {
  const campos: CampoPersona[] = CAMPOS.map((c) => {
    const valor = valores[c.clave];
    const campo: CampoPersona = {
      clave: c.clave,
      etiqueta: c.etiqueta,
      valor,
      obligatorio: c.obligatorio,
      editable,
    };
    if ('opciones' in c) campo.opciones = [...c.opciones];
    if (c.clave === 'fecha_nacimiento') {
      campo.edad = valor ? edadDe(valor, hoy) : null;
      campo.cumpleMes = valor ? valor.slice(5, 7) === hoy.slice(5, 7) : false;
    }
    if (c.clave === 'celular' && valor !== null && fuenteCelular) campo.fuente = fuenteCelular;
    return campo;
  });
  return {
    editable,
    aviso: editable ? null : aviso,
    faltanObligatorios: campos.filter((c) => c.obligatorio && c.valor === null).length,
    faltan: campos.filter((c) => c.valor === null).length,
    campos,
  };
}

//**************************************************//
//****  Validación del PATCH (la del CRM)        ****//
//**************************************************//

/** Las claves de la ficha que van a columnas de `clientes` que ya edita el CRM, con su nombre en `ValidadorCliente`. */
const AL_CRM = {
  nombres: 'nombres',
  primer_apellido: 'primerApellido',
  segundo_apellido: 'segundoApellido',
  tipo_documento: 'tipoDocumento',
  documento: 'documento',
  fecha_nacimiento: 'fechaNacimiento',
  correo: 'email',
  direccion: 'direccion',
} as const satisfies Partial<Record<ClaveCampo, string>>;
type ClaveCrm = keyof typeof AL_CRM;
const DEL_CRM: Record<string, ClaveCampo> = Object.fromEntries(Object.entries(AL_CRM).map(([k, v]) => [v, k as ClaveCampo]));
/** (B2): cada clave de la ficha que «Llenar con IA» llena en un cliente, con su nombre en `CasosCrm.llenarVaciosClienteDe`. */
const A_VACIAS_CLIENTE: Partial<Record<ClaveCampo, ClaveVaciaCliente>> = {
  segundo_apellido: 'segundoApellido',
  tipo_documento: 'tipoDocumento',
  documento: 'documento',
  fecha_nacimiento: 'fechaNacimiento',
  correo: 'email',
  direccion: 'direccion',
  // LLENAR-IA-9NOV, H2: el celular de contacto (061), nunca la identidad.
  celular: 'celularContacto',
};
/** Las parejas que van juntas (tipo y número de documento). */
const PAREJAS_FICHA: readonly (readonly [ClaveCampo, ClaveCampo])[] = [
  ['tipo_documento', 'documento'],
];
/**
 * La columna de la 056 de cada clave de la ficha. El celular va a su columna propia de la 061 (LLENAR-IA-9NOV, H2);
 * el teléfono del lead (`telefono_cifrado`, la identidad) no se escribe nunca desde aquí.
 */
const COLUMNA_EN_LEAD: Partial<Record<ClaveCampo, { columna: string; cifrada: boolean }>> = {
  nombres: { columna: 'nombres_cifrado', cifrada: true },
  primer_apellido: { columna: 'primer_apellido_cifrado', cifrada: true },
  segundo_apellido: { columna: 'segundo_apellido_cifrado', cifrada: true },
  tipo_documento: { columna: 'tipo_documento', cifrada: false },
  documento: { columna: 'documento_cifrado', cifrada: true },
  fecha_nacimiento: { columna: 'fecha_nacimiento', cifrada: false },
  celular: { columna: 'celular_contacto_cifrado', cifrada: true },
  correo: { columna: 'email_cifrado', cifrada: true },
  direccion: { columna: 'direccion_cifrado', cifrada: true },
};
const esClaveCrm = (k: string): k is ClaveCrm => k in AL_CRM;
const OBLIGATORIOS = new Set<string>(CAMPOS.filter((c) => c.obligatorio).map((c) => c.clave));

//**************************************************//
//****  «Datos mínimos»       ****//
//**************************************************//

/**
 * Requerimiento 03 del negocio (R-06 y R-07 del informe): los datos sin los que no se puede
 * agendar. Son los obligatorios de «Datos de la persona» ({@link CAMPOS}: nombres, primer apellido, tipo y número de
 * documento) más el celular. Salen de la misma lista que la sección: si cambia un obligatorio, cambian los dos.
 */
export const CLAVES_DATOS_MINIMOS: readonly ClaveCampo[] = [...CAMPOS.filter((c) => c.obligatorio).map((c) => c.clave), 'celular'];
export type ValoresDatosMinimos = Partial<Record<ClaveCampo, string | null>>;
/**
 * El celular que muestra la ficha (`celularMostrado`: el de contacto o el de WhatsApp): de 8 a 15 cifras, con o sin «+».
 * No se exige que sea colombiano. `chatwoot:<id>` nunca pasa (LLENAR-IA-9NOV, H2).
 */
const CELULAR_VALIDO = /^\+?\d{8,15}$/;

/**
 * LLENAR-IA-9NOV, H2: el número de WhatsApp de una identidad del CRM (`+<cifras>`) o del contacto de
 * Chatwoot, solo si es un número. `chatwoot:<id>` (la llave de un contacto sin teléfono) o un usuario, `null`. Pura.
 */
export function numeroDeWhatsapp(identidad: string | null | undefined): string | null {
  const t = typeof identidad === 'string' ? identidad.trim() : '';
  return t && /^\+?\d+$/.test(t.replace(/[\s-]/g, '')) ? t : null;
}

/**
 * LLENAR-IA-9NOV, H2: el celular que muestra la ficha y de dónde sale. (literal):
 * «el número que escribe en el chat la persona, y por fallback el que envía chatwoot y si no se encuentra NO COLOQUES EL
 * USUARIO, solo se debe colocar el número». En este orden: el celular de contacto (061, `ficha`), el primero de
 * `whatsapp` que sea un número (`numeroDeWhatsapp`) o nada. Lo usan la ficha, «Copiar todo» (los valores de la ficha) y
 * `datos-minimos` (también la vuelta periódica). Pura.
 */
export function celularMostrado(celularContacto: string | null, ...whatsapp: (string | null | undefined)[]): { valor: string | null; fuente: FuenteCelular | null } {
  if (celularContacto?.trim()) return { valor: celularContacto, fuente: 'ficha' };
  for (const w of whatsapp) {
    const numero = numeroDeWhatsapp(w);
    if (numero) return { valor: numero, fuente: 'whatsapp' };
  }
  return { valor: null, fuente: null };
}

/** LLENAR-IA-9NOV, H1: el mismo número de documento (sin signos ni espacios, sin mayúsculas). Pura. */
function mismoDocumento(a: string | null | undefined, b: string | null | undefined): boolean {
  const limpio = (x: string | null | undefined) => (x ?? '').replace(/[^0-9a-z]/gi, '').toUpperCase();
  return limpio(a) !== '' && limpio(a) === limpio(b);
}

/**
 * ¿Están los datos mínimos y son válidos? Los obligatorios, con la validación del PATCH de la ficha
 * (`ValidadorClienteParcial`, la misma del CRM: largo de nombres, tipo de documento de la lista y número según su
 * tipo); el celular que se muestra (`celularMostrado`), con {@link CELULAR_VALIDO}. Pura. La usa la etiqueta
 * `datos-minimos` (`etiqueta-datos-minimos.ts`).
 */
export function datosMinimosCompletos(valores: ValoresDatosMinimos): boolean {
  if (CLAVES_DATOS_MINIMOS.some((k) => !valores[k]?.trim())) return false;
  const delCrm = CLAVES_DATOS_MINIMOS.filter(esClaveCrm);
  const r = new ValidadorClienteParcial().validar(Object.fromEntries(delCrm.map((k) => [AL_CRM[k], valores[k]])));
  return r.valor !== null && CELULAR_VALIDO.test(valores.celular!.replace(/[\s-]/g, ''));
}

/**
 * Requerimiento 03: quien pone `datos-minimos` en la conversación tras guardar datos desde la ficha o con «Llenar con
 * IA» (`EtiquetaDatosMinimos`, registrada en `panel.ts`). Es un símbolo y no la clase porque esa clase importa de aquí
 * la regla: así no hay un ciclo de importación. Nunca debe lanzar; si lo hace, la ficha lo deja en el registro.
 */
export const ETIQUETADOR_DATOS_MINIMOS = Symbol('EtiquetadorDatosMinimos');
export interface EntradaDatosMinimos {
  cuentaId: string;
  conversacionId: number;
  bandejaId: number;
  /** Las etiquetas de la conversación, leídas con la sesión de quien mira (`conversations#show`). */
  etiquetas: readonly string[];
  persona: { tipo: 'lead' | 'cliente'; id: string };
  valores: ValoresDatosMinimos;
  /** `agenda_ia`, el llenado que dispara la IA al confirmar una cita (sin sesión de nadie). */
  origen: 'ficha' | 'llenar_ia' | 'agenda_ia';
}
export interface EtiquetadorDatosMinimos {
  alGuardar(entrada: EntradaDatosMinimos): Promise<unknown>;
}

/** 422 de la ficha: el cuerpo del CRM más `errores: {<clave>: mensaje}` (contrato de la ficha v2). */
export class ErrorDatosFicha extends ErrorValidacion {
  constructor(readonly errores: Record<string, string>) {
    super(errores['general'] ?? 'Revisa los datos marcados.', Object.entries(errores).map(([campo, mensaje]) => ({ campo, mensaje })));
  }
}

/** Solo para el PATCH de la ficha: el 422 con `errores`. Lo demás sigue al filtro global del CRM. */
@Catch(ErrorDatosFicha)
export class FiltroDatosFicha implements ExceptionFilter {
  catch(error: ErrorDatosFicha, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const respuesta = http.getResponse<{ status(codigo: number): { json(cuerpo: unknown): void } }>();
    const peticion = http.getRequest<{ solicitudId?: string }>();
    respuesta.status(error.estadoHttp).json({ codigo: error.codigo, mensaje: error.message, detalles: error.detalles, errores: error.errores, solicitudId: peticion.solicitudId ?? 'sin-id' });
  }
}

/** Errores del validador del CRM (`campo` en camelCase) a claves de la ficha. */
function aErrores(detalles: readonly DetalleCampo[], renombrar: Record<string, string> = DEL_CRM): Record<string, string> {
  const salida: Record<string, string> = {};
  for (const d of detalles) {
    const clave = renombrar[d.campo] ?? 'general';
    salida[clave] ??= d.mensaje;
  }
  return salida;
}

@Injectable()
export class CasosFichaContacto {
  private readonly registro = new Logger('FichaContacto');
  private cuentaCrm: { id: string | null; hasta: number } | null = null;

  constructor(
    @Inject(OPCIONES_PANEL_CHATWOOT) private readonly opciones: OpcionesPanelChatwoot,
    @Inject(BaseDatos) private readonly db: Pick<BaseDatos, 'query' | 'transaccion'>,
    @Inject(Cifrador) private readonly cifrador: Pick<Cifrador, 'descifrar' | 'abrir' | 'sellar'>,
    @Inject(SelladorBusqueda) private readonly sellador: Pick<SelladorBusqueda, 'hash'>,
    @Inject(Auditor) private readonly auditor: Pick<Auditor, 'registrar'>,
    // `planPasoAClienteDe` y `pasarAClienteDe`, para «Pasar a cliente». Sin ellos (dobles antiguos), no se ofrece.
    @Inject(CasosCrm) private readonly crm: Pick<CasosCrm, 'actualizarClienteDe' | 'llenarVaciosClienteDe'> & Partial<Pick<CasosCrm, 'planPasoAClienteDe' | 'pasarAClienteDe' | 'registrarInteraccion'>>,
    // CRM-ANUNCIO: el anuncio de ESTA conversación, si el lead aún no lo tiene. Sin sincronizador (pruebas, o
    // CRM_LEER_CHATWOOT=apagado), la ficha usa el del lead o el de los atributos.
    // también qué bandejas lee el CRM (con las líneas por QR) y cuál es de un número por QR.
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?:
      | (Pick<SincronizadorChatwoot, 'conversacion'> & Partial<Pick<SincronizadorChatwoot, 'filtroBandejas' | 'lineaQr' | 'lineaSinIa'>>)
      | null,
    // Decisión 2: etapa (por el mismo camino que el panel Pipeline) y temperatura fijada (scoring, 059).
    // Sin ellos (pruebas antiguas), la ficha no ofrece editarlas.
    @Optional() @Inject(CasosPipelineAsesoras) private readonly pipelines?: Pick<CasosPipelineAsesoras, 'moverDesdeFicha'> | null,
    @Optional() @Inject(CasosScoring) private readonly scoring?: Pick<CasosScoring, 'fijarNivel' | 'soltarNivel'> | null,
    // La etiqueta de temperatura de Chatwoot, al instante tras fijarla o soltarla.
    // Opcional: sin ella (pruebas, o el worker), la pone la vuelta periódica (CRM_ETIQUETAS_TEMPERATURA).
    @Optional() @Inject(EtiquetasTemperatura) private readonly etiquetas?: Pick<EtiquetasTemperatura, 'reconciliarLead'> | null,
    // el cliente del agente para «Llenar con IA». Sin él (pruebas antiguas), la ficha no lo ofrece.
    @Optional() @Inject(CLIENTE_EXTRAER_DATOS) private readonly extractor?: ClienteExtraerDatos | null,
    // Requerimiento 03: la etiqueta `datos-minimos` al guardar. Sin él (pruebas antiguas), la pone solo la
    // vuelta periódica; con CRM_ETIQUETA_DATOS_MINIMOS apagado, nadie.
    @Optional() @Inject(ETIQUETADOR_DATOS_MINIMOS) private readonly datosMinimos?: EtiquetadorDatosMinimos | null,
    // Tareas con fecha y llamadas desde la ficha. Sin él (pruebas antiguas), la ficha no las muestra.
    @Optional() @Inject(CasosTareasContacto) private readonly tareas?: Pick<CasosTareasContacto, 'seguimientoDe' | 'crearDe' | 'cambiarDe'> | null,
    // «Enviar documento»: el mismo caso de uso que «Enviar por chat» de Documentos. Sin él (pruebas antiguas), la ficha no lo ofrece.
    @Optional() @Inject(ENVIO_DOCUMENTAL_FICHA) private readonly envioDocumentos?: PuertoEnvioDocumentalFicha | null,
  ) {}

  async ficha(cabeceras: Cabeceras, conversacionCruda: unknown): Promise<FichaContacto> {
    if (!this.opciones.ficha) return { activo: false };
    const mirada = await mirarConversacion(this.opciones.cuenta, cabeceras, conversacionCruda);
    // en una bandeja que el CRM no lee no hay ficha: el script deja el panel nativo de Chatwoot, en
    // vez de una ficha vacía con el aviso de teléfono no verificado.: las líneas por QR ya las lee (`filtroCrm`).
    if (!enBandejaDelCrm(mirada, this.filtroCrm())) return { activo: false };
    const cuentaId = await this.cuentaDelCrm();
    const { persona, hash, verificado } = await this.personaDe(cuentaId, mirada);
    const ficha = await this.armarFicha(cuentaId, mirada, persona, hash, verificado);
    await this.auditor.registrar({
      cuentaId,
      actorId: null,
      accion: 'ficha_contacto_chatwoot_leida',
      recurso: persona?.tipo ?? 'conversacion_chatwoot',
      recursoId: persona?.id ?? null,
      solicitudId: randomUUID(),
      despues: { chatwootConversacionId: mirada.conversacion, chatwootUsuarioId: mirada.persona.id, encontrada: persona !== null },
    });
    return ficha;
  }

  /**
   * `PATCH /api/chatwoot-botones/ficha/datos` `{conversacion, campos: {<clave>: valor}}`: guarda los datos que faltan
   * de la persona de esa conversación. Mismo permiso que el GET (la sesión de Chatwoot que puede ver ESA conversación).
   *  · Cliente: por el caso de uso del CRM (`CasosCrm.actualizarClienteDe`: misma validación, mismas columnas
   *    cifradas, misma auditoría).
   * · Lead sin convertir (decisión, «Guardarlos en el lead»): a sus columnas de la 056, cifradas con
   *    el mismo cifrador y validadas con la misma regla del CRM; pasan al cliente al convertirlo.
   * · LLENAR-IA-9NOV: `celular` va al celular de contacto (061) del lead o del cliente, normalizado
   *    (`celularDeContacto`) y cifrado; vacío o `null` lo borra y la ficha vuelve a mostrar el de WhatsApp.
   * Devuelve la ficha completa; 422 con `errores` por clave. Sin cambios reales, no escribe ni audita.
   */
  async guardarDatos(cabeceras: Cabeceras, cuerpo: unknown): Promise<FichaContacto> {
    if (!this.opciones.ficha) throw new ErrorNoEncontrado();
    const datos = o(cuerpo);
    const { mirada, cuentaId, persona, hash, verificado, actual } = await this.puertaDatos(cabeceras, datos['conversacion']);
    const pedido = this.leerCampos(datos['campos']);
    // El tipo y el número van juntos (como en el CRM): si llega uno solo, el otro es el que ya tiene.
    if ('tipo_documento' in pedido && !('documento' in pedido)) pedido.documento = actual.documento;
    if ('documento' in pedido && !('tipo_documento' in pedido)) pedido.tipo_documento = actual.tipo_documento;
    const nuevos = this.validar(pedido);

    const cambios = (Object.keys(nuevos) as ClaveCampo[]).filter((k) => nuevos[k] !== actual[k]);
    if (cambios.length) {
      const solicitudId = randomUUID();
      await this.escribirDatos(cuentaId, persona, actual, nuevos, cambios, solicitudId, false);
      await this.auditor.registrar({
        cuentaId,
        actorId: null,
        accion: 'ficha_contacto_chatwoot_editada',
        recurso: persona.tipo,
        recursoId: persona.id,
        solicitudId,
        // Las claves que cambiaron y quién (en Chatwoot); NUNCA los valores.
        despues: { chatwootConversacionId: mirada.conversacion, chatwootUsuarioId: mirada.persona.id, claves: cambios },
      });
      this.registro.log(`Ficha del panel «Contacto»: el usuario ${mirada.persona.id} de Chatwoot cambió ${cambios.join(', ')} en la conversación ${mirada.conversacion}.`);
    }
    const ficha = await this.armarFicha(cuentaId, mirada, persona, hash, verificado);
    // Requerimiento 03: también sin cambios, por si los datos ya constaban y a la conversación le falta la etiqueta.
    await this.marcarDatosMinimos(cuentaId, mirada, persona, ficha, 'ficha');
    return ficha;
  }

  /**
   * · `POST /api/chatwoot-botones/ficha/llenar-ia` `{conversacion}`«Llenar con IA».
   *  · La puerta del PATCH de datos (`puertaDatos`: sesión de Chatwoot, conversación visible para ella, teléfono
   *    verificado, persona del CRM y lead sin convertir) y, además, una bandeja del CRM. Luego (auditoría del
   * ), 422 sin llamar al agente con el corte del agente activo
   *    (`iaEnPausa`) o si no falta nada.
   *  · El agente lee los mensajes del cliente y propone (`ClienteExtraerDatos`). Si falla o tarda, el error tal cual
   *    (502) y nada guardado; si no la lee por la revocación, 422 con su mensaje.
   *  · Con lo propuesto se llenan SOLO los datos que siguen vacíos AHORA (se releen tras la respuesta del agente y,
   *    al escribir, se vuelven a mirar con la fila bloqueada: lo que la asesora haya completado mientras tanto no se
   *    toca y no cuenta como llenado). Cada dato se valida aparte con la regla del PATCH (`leerCampos` y `validar`) y,
   * por, nombres de solo letras y una edad razonable; el que no pasa va a `para_revisar` con el motivo (nunca
   *    el valor) y no tumba a los demás. Una TI o menos de 18 años propuestos mandan todo a revisar.
   *  · Se guarda solo en lo vacío (`escribirDatos` con `soloVacios`: cliente por `CasosCrm.llenarVaciosClienteDe`,
   *    lead en la 056 con `llenarVaciosEnLead`).
   * · LLENAR-IA-9NOV, H2: el celular que la persona escribió en el chat se llena si el celular de
   *    contacto (061) está vacío, aunque haya número de WhatsApp: el número escrito manda. A8 de la auditoría
   *    independiente: «nada que llenar» se decide como el panel, con el celular que se muestra (el de contacto o el de
   *    WhatsApp de la conversación); con todo lo demás lleno y WhatsApp, 422 sin llamar al agente.
   *  · Auditoría `ficha_contacto_chatwoot_llenada_ia`: quién lo pulsó (id de Chatwoot), las claves que de verdad se
   *    escribieron y las que quedaron para revisar, y los tokens; nunca los valores.
   */
  async llenarConIa(cabeceras: Cabeceras, cuerpo: unknown): Promise<ResultadoLlenarIa> {
    if (!this.opciones.ficha || this.opciones.llenarIa !== true || !this.extractor) throw new ErrorNoEncontrado();
    const datos = o(cuerpo);
    const mirada = await mirarConversacion(this.opciones.cuenta, cabeceras, datos['conversacion']);
    return this.llenarNucleo(mirada, null);
  }

  /**
   * el mismo «Llenar con IA» cuando la IA confirma una cita (trabajo `agenda-ia:llenar-ficha`),
   * SIN sesión de Chatwoot: la conversación se lee con el token de administración del CRM (`mirarComoServicio`). Las
   * mismas puertas que el botón (`CRM_FICHA_CHATWOOT` y `CRM_FICHA_LLENAR_IA` encendidos, bandeja del CRM, teléfono
   * verificado con el wa_id, persona del CRM, corte del agente, nada que llenar), la misma validación
   * dato por dato, solo lo vacío, la misma auditoría (`origen: 'agenda_ia'`, sin usuario de Chatwoot, con la reserva)
   * y después `datos-minimos`. Lanza lo mismo que el botón: `ErrorDatosFicha` (una regla: no se reintenta),
   * `ErrorNoEncontrado` (apagado o sin conversación) o el error del agente o de Chatwoot (se reintenta).
   */
  async llenarDesdeAgendaIa(conversacion: number, reservaId: string): Promise<ResultadoLlenarIa> {
    if (!this.opciones.ficha || this.opciones.llenarIa !== true || !this.extractor) {
      throw new ErrorNoEncontrado('«Llenar con IA» está apagado.');
    }
    const mirada = await mirarComoServicio(this.opciones.cuenta, conversacion);
    return this.llenarNucleo(mirada, { origen: 'agenda_ia', reservaId });
  }

  /**
   * El núcleo de «Llenar con IA», con la conversación ya leída (con la sesión de quien pulsa, o con el token del CRM en
   * el trabajo de). `agenda` es `null` para el botón (su comportamiento y su auditoría no cambian).
   */
  private async llenarNucleo(mirada: Mirada, agenda: { origen: 'agenda_ia'; reservaId: string } | null): Promise<ResultadoLlenarIa> {
    const extractor = this.extractor;
    if (!extractor) throw new ErrorNoEncontrado();
    const { cuentaId, persona, hash, verificado, actual: antes } = await this.puertaDeMirada(mirada, { bandejaDelCrm: true });
    const quien = agenda ? `la Agenda de la IA (reserva ${agenda.reservaId})` : `el usuario ${mirada.persona.id} de Chatwoot`;
    // El corte del agente también detiene el botón.
    if (await this.iaEnPausa(cuentaId)) throw new ErrorDatosFicha({ general: AVISO_LLENAR_PAUSA });
    // LLENAR-IA-9NOV, A8 de la auditoría independiente: el servidor decide como el panel. El celular falta
    // solo si no hay de contacto (061) NI número de WhatsApp de la conversación (`celularMostrado`, como la ficha).
    const remitente = texto(o(o(mirada.datos['meta'])['sender'])['phone_number']);
    const celularVisto = celularMostrado(antes.celular, identidadDe(mirada.datos as unknown as ConversacionChatwootLeida), remitente).valor;
    if (!CLAVES_LLENABLES.some((k) => (k === 'celular' ? celularVisto === null : antes[k] === null))) throw new ErrorDatosFicha({ general: NADA_QUE_LLENAR });

    let extraido: ExtraccionAgente;
    try {
      extraido = await extractor.extraer(mirada.conversacion);
    } catch (e) {
      this.registro.warn(`Ficha del panel «Contacto»: «Llenar con IA» de ${quien} en la conversación ${mirada.conversacion} falló; no se guardó nada.`);
      // B1: el agente no lee esta conversación (revocación): es una regla, 422 con su mensaje.
      if (e instanceof ErrorExtraccionRechazada) throw new ErrorDatosFicha({ general: e.message });
      throw e;
    }

    const actual = await this.valoresActuales(cuentaId, persona);
    // El de WhatsApp (verificado con el wa_id: es la identidad) y el de contacto; `validarPropuestos` añade el propuesto.
    const telefonos = [texto(o(o(mirada.datos['meta'])['sender'])['phone_number']), actual.celular];
    const { nuevos, llenados: validos, paraRevisar } = await this.validarPropuestos(cuentaId, persona, actual, extraido.propuestos, telefonos);
    const solicitudId = randomUUID();
    // B2: solo cuenta (y se audita) lo que de verdad se escribió.
    const escritos = validos.length ? await this.escribirDatos(cuentaId, persona, actual, nuevos, validos, solicitudId, true) : [];
    const llenados = validos.filter((k) => escritos.includes(k));
    await this.auditor.registrar({
      cuentaId,
      actorId: null,
      accion: 'ficha_contacto_chatwoot_llenada_ia',
      recurso: persona.tipo,
      recursoId: persona.id,
      solicitudId,
      // Quién lo pulsó (en Chatwoot) y qué claves; NUNCA los valores.: sin persona, el origen y la reserva.
      despues: {
        chatwootConversacionId: mirada.conversacion,
        chatwootUsuarioId: agenda ? null : mirada.persona.id,
        ...(agenda ? { origen: agenda.origen, reservaId: agenda.reservaId } : {}),
        claves: llenados,
        paraRevisar: paraRevisar.map((x) => x.clave),
        tokens: extraido.tokens,
        // si lo que salió al modelo iba seudonimizado (lo confirma el agente).
        seudonimizado: extraido.seudonimizado === true,
      },
    });
    this.registro.log(
      `Ficha del panel «Contacto»: «Llenar con IA» de ${quien} en la conversación ${mirada.conversacion}: ` +
        `${llenados.length ? `llenó ${llenados.join(', ')}` : 'no llenó nada'}${paraRevisar.length ? `; para revisar: ${paraRevisar.map((x) => x.clave).join(', ')}` : ''}; ${extraido.tokens} tokens.`,
    );
    const ficha = await this.armarFicha(cuentaId, mirada, persona, hash, verificado);
    await this.marcarDatosMinimos(cuentaId, mirada, persona, ficha, agenda ? agenda.origen : 'llenar_ia');
    return { ficha, llenados, para_revisar: paraRevisar, sin_datos: llenados.length === 0 && paraRevisar.length === 0 };
  }

  /**
   * Requerimiento 03: `datos-minimos` en ESTA conversación si la ficha recién guardada tiene los datos mínimos
   * (`datosMinimosCompletos`, con los valores que devuelve la propia ficha). Decide y escribe `EtiquetaDatosMinimos`
   * (interruptor, bandeja del CRM, delta y una sola escritura por conversación). Nunca lanza ni cambia la respuesta.
   */
  private async marcarDatosMinimos(cuentaId: string, mirada: Mirada, persona: PersonaDeConversacion, ficha: FichaActiva, origen: EntradaDatosMinimos['origen']): Promise<void> {
    if (!this.datosMinimos) return;
    try {
      await this.datosMinimos.alGuardar({
        cuentaId,
        conversacionId: mirada.conversacion,
        bandejaId: Number(mirada.datos['inbox_id']),
        etiquetas: etiquetasDe(mirada),
        persona: { tipo: persona.tipo, id: persona.id },
        valores: Object.fromEntries(ficha.datosPersona.campos.map((c) => [c.clave, c.valor])),
        origen,
      });
    } catch (e) {
      this.registro.warn(`Ficha del panel «Contacto»: no se pudo comprobar «datos-minimos» en la conversación ${mirada.conversacion} (${(e as Error).message.slice(0, 120)}).`);
    }
  }

  /**
   * La puerta del PATCH de datos (y de «Llenar con IA»): la sesión de Chatwoot y la conversación que puede ver
   * (`mirarConversacion`), el teléfono verificado con el wa_id, la persona del CRM y, si es lead, sin convertir; con
   * `bandejaDelCrm`, también una bandeja que lee el CRM (antes de preguntar nada más a Chatwoot). 401/403/404/422.
   */
  private async puertaDatos(cabeceras: Cabeceras, conversacionCruda: unknown, opciones: { bandejaDelCrm?: boolean } = {}) {
    const mirada = await mirarConversacion(this.opciones.cuenta, cabeceras, conversacionCruda);
    return this.puertaDeMirada(mirada, opciones);
  }

  /** La puerta de `puertaDatos` con la conversación ya leída (también la de servicio). */
  private async puertaDeMirada(mirada: Mirada, opciones: { bandejaDelCrm?: boolean } = {}) {
    if (opciones.bandejaDelCrm && !enBandejaDelCrm(mirada, this.filtroCrm())) throw new ErrorDatosFicha({ general: AVISO_LLENAR_BANDEJA_FUERA });
    // en una línea por QR la IA no lee nada (esta puerta con `bandejaDelCrm` es la de «Llenar con IA» y su
    // variante de la agenda de la IA).: tampoco en una línea oficial adicional.
    if (opciones.bandejaDelCrm && this.lineaSinIaDe(mirada) !== null) throw new ErrorDatosFicha({ general: AVISO_LLENAR_LINEA_QR });
    const cuentaId = await this.cuentaDelCrm();
    const { persona, hash, verificado } = await this.personaDe(cuentaId, mirada);
    if (!verificado) throw new ErrorDatosFicha({ general: AVISO_SIN_VERIFICAR });
    if (!persona) throw new ErrorDatosFicha({ general: AVISO_SIN_PERSONA });
    const actual = await this.valoresActuales(cuentaId, persona);
    return { mirada, cuentaId, persona, hash, verificado, actual };
  }

  /** Los datos que tiene hoy la persona: los del cliente o los del lead (056); 422 si el lead ya se convirtió. */
  private async valoresActuales(cuentaId: string, persona: PersonaDeConversacion): Promise<Valores> {
    const esLead = persona.tipo === 'lead';
    const lead = esLead ? await this.filaLead(cuentaId, persona.id) : null;
    if (esLead && lead?.estado === 'convertido') throw new ErrorDatosFicha({ general: AVISO_LEAD_CONVERTIDO });
    const actual = esLead ? (lead ? this.valoresDe(lead) : null) : await this.valoresCliente(cuentaId, persona.id);
    if (!actual) throw new ErrorNoEncontrado('No encontramos la ficha de esta persona en el CRM.');
    return actual;
  }

  /**
   * Escribe los datos ya validados por el camino del PATCH: un lead sin convertir, en sus columnas de la 056
   * (`guardarEnLead`); un cliente, por el caso de uso del CRM (`CasosCrm.actualizarClienteDe`). Devuelve las claves
   * que se escribieron.
   * `soloVacios` (B2 de la auditoría): solo las columnas que siguen vacías, vueltas a mirar con
   * la fila bloqueada (cliente: `CasosCrm.llenarVaciosClienteDe`; lead: `llenarVaciosEnLead`); un dato que alguien
   * escribió mientras la IA leía no se pisa ni se devuelve.
   */
  private async escribirDatos(
    cuentaId: string,
    persona: PersonaDeConversacion,
    actual: Valores,
    nuevos: Partial<Valores>,
    cambios: ClaveCampo[],
    solicitudId: string,
    soloVacios: boolean,
  ): Promise<ClaveCampo[]> {
    if (soloVacios) {
      return persona.tipo === 'lead'
        ? this.llenarVaciosEnLead(cuentaId, persona.id, nuevos, cambios)
        : this.llenarVaciosEnCliente(cuentaId, persona.id, nuevos, cambios, solicitudId);
    }
    if (persona.tipo === 'lead') {
      await this.guardarEnLead(cuentaId, persona.id, actual, nuevos, cambios);
      return cambios;
    }
    if (cambios.some(esClaveCrm)) {
      // Se mandan las claves pedidas (con su pareja de documento): el caso de uso mezcla con lo que ya tiene.
      const paraCrm = Object.fromEntries((Object.keys(nuevos) as ClaveCampo[]).filter(esClaveCrm).map((k) => [AL_CRM[k], nuevos[k]]));
      try {
        await this.crm.actualizarClienteDe({ cuentaId, actorId: null, solicitudId }, persona.id, paraCrm);
      } catch (e) {
        if (e instanceof ErrorConflicto) throw new ErrorDatosFicha({ documento: DOCUMENTO_REPETIDO });
        if (e instanceof ErrorValidacion) throw new ErrorDatosFicha(aErrores(e.detalles));
        throw e;
      }
    }
    // LLENAR-IA-9NOV, H2: el celular, a su columna propia (061), cifrado; `null` lo borra. Nunca a
    // `telefono_cifrado` ni `telefono_hash` (la identidad).
    if (cambios.includes('celular')) {
      await this.db.query(`UPDATE clientes SET celular_contacto_cifrado = $3 WHERE id = $1 AND cuenta_id = $2 AND anonimizada_en IS NULL`, [
        persona.id,
        cuentaId,
        this.cifrador.sellar(nuevos.celular ?? null),
      ]);
    }
    return cambios;
  }

  /**
   * B2 (auditoría): «Llenar con IA» en un cliente, por el caso de uso del CRM que solo llena lo vacío
   * con la fila bloqueada (`CasosCrm.llenarVaciosClienteDe`: datos de la 001 y la 061, en una sola
   * transacción). Las claves de la ficha que de verdad se escribieron.
   */
  private async llenarVaciosEnCliente(cuentaId: string, clienteId: string, nuevos: Partial<Valores>, cambios: ClaveCampo[], solicitudId: string): Promise<ClaveCampo[]> {
    const valores = Object.fromEntries(
      (Object.keys(nuevos) as ClaveCampo[]).filter((k) => A_VACIAS_CLIENTE[k] !== undefined).map((k) => [A_VACIAS_CLIENTE[k]!, nuevos[k] ?? null]),
    ) as Partial<Record<ClaveVaciaCliente, string | null>>;
    let escritos: ClaveVaciaCliente[];
    try {
      escritos = await this.crm.llenarVaciosClienteDe({ cuentaId, actorId: null, solicitudId }, clienteId, valores);
    } catch (e) {
      if (e instanceof ErrorConflicto) throw new ErrorDatosFicha({ documento: DOCUMENTO_REPETIDO });
      if (e instanceof ErrorValidacion) throw new ErrorDatosFicha(aErrores(e.detalles));
      throw e;
    }
    return cambios.filter((k) => A_VACIAS_CLIENTE[k] !== undefined && escritos.includes(A_VACIAS_CLIENTE[k]!));
  }

  /**
   * B2 (auditoría): «Llenar con IA» en un lead sin convertir (056). Un documento que ya tiene un
   * cliente de la cuenta se rechaza ya (como en `guardarEnLead`). En una transacción: la fila bloqueada
   * (`SELECT … FOR UPDATE`), lo que sigue vacío vuelto a mirar (`vaciosQueSeEscriben`: el documento con su tipo,
   * juntos) y solo eso escrito, cifrado. 422 si el lead se convirtió. Las claves que de verdad se escribieron.
   */
  private async llenarVaciosEnLead(cuentaId: string, leadId: string, nuevos: Partial<Valores>, cambios: ClaveCampo[]): Promise<ClaveCampo[]> {
    const documento = nuevos.documento ?? null;
    if (cambios.includes('documento') && documento) {
      const choque = await this.db.query(`SELECT 1 FROM clientes WHERE cuenta_id = $1 AND documento_hash = $2 LIMIT 1`, [cuentaId, this.sellador.hash(documento)]);
      if ((choque.rowCount ?? choque.rows.length) > 0) throw new ErrorDatosFicha({ documento: DOCUMENTO_REPETIDO });
    }
    return this.db.transaccion(async (cliente) => {
      const fila = (
        await cliente.query<FilaDatosPersona & { cliente_id: string | null }>(
          `SELECT ${COLUMNAS_DATOS('l')}, l.cliente_id FROM leads l WHERE l.id = $1 AND l.cuenta_id = $2 FOR UPDATE`,
          [leadId, cuentaId],
        )
      ).rows[0];
      if (!fila || fila.cliente_id !== null) throw new ErrorDatosFicha({ general: AVISO_LEAD_CONVERTIDO });
      const valores = Object.fromEntries((Object.keys(nuevos) as ClaveCampo[]).filter((k) => COLUMNA_EN_LEAD[k]).map((k) => [k, nuevos[k] ?? null])) as Partial<Valores>;
      const escribir = vaciosQueSeEscriben(this.valoresDe(fila), valores, PAREJAS_FICHA).filter((k) => cambios.includes(k));
      if (!escribir.length) return [];
      const sets: string[] = [];
      const parametros: unknown[] = [leadId, cuentaId];
      for (const clave of escribir) {
        const destino = COLUMNA_EN_LEAD[clave]!;
        const valor = nuevos[clave] ?? null;
        parametros.push(destino.cifrada ? this.cifrador.sellar(valor) : valor);
        sets.push(`${destino.columna} = $${parametros.length}`);
      }
      await cliente.query(`UPDATE leads SET ${sets.join(', ')} WHERE id = $1 AND cuenta_id = $2 AND cliente_id IS NULL`, parametros);
      return escribir;
    });
  }

  /** El corte del agente para la cuenta: pausa global, de la cuenta o del canal (las tres banderas que lee el agente). */
  private async iaEnPausa(cuentaId: string): Promise<boolean> {
    const fila = (
      await this.db.query<{ global: boolean | null; cuenta: boolean | null; canal: boolean | null }>(
        `SELECT
           (SELECT bot_pausado_global FROM ajustes_plataforma WHERE id = 1) AS global,
           (SELECT bot_pausado FROM ajustes_cuenta WHERE cuenta_id = $1) AS cuenta,
           EXISTS (SELECT 1 FROM canales_pausados WHERE cuenta_id = $1 AND canal = $2) AS canal`,
        [cuentaId, CANAL_DEL_CORTE],
      )
    ).rows[0];
    return fila?.global === true || fila?.cuenta === true || fila?.canal === true;
  }

  /**
   * lo que propone la IA para los datos que están vacíos, validado dato por dato con la regla del PATCH (el tipo
   * y el número de un documento, juntos: el que falta se valida con el otro, propuesto o ya guardado), más nombres de
   * solo letras, edad razonable y un documento que no esté en otra ficha. Lo que no pasa, a `para_revisar` con el motivo.
   * Un documento igual al celular de la conversación (`telefonos`) o al propuesto, a revisar.
   * LLENAR-IA-9NOV: el celular se valida con la regla del PATCH (`celularDeContacto`) y es candidato si el
   * de contacto está vacío.
   * `nuevos` lleva, como el PATCH, la pareja ya guardada de un documento que se llena (sin cambiarla: la exige el caso de
   * uso del CRM); `llenados`, solo lo que se llena.
   */
  private async validarPropuestos(
    cuentaId: string,
    persona: PersonaDeConversacion,
    actual: Valores,
    propuestos: PropuestaAgente,
    telefonos: readonly (string | null)[] = [],
  ): Promise<{ nuevos: Partial<Valores>; llenados: ClaveLlenable[]; paraRevisar: ParaRevisar[] }> {
    const candidatos = new Set(CLAVES_LLENABLES.filter((k) => actual[k] === null && propuestos[k] !== null));
    const nuevos: Partial<Valores> = {};
    const motivos = new Map<ClaveLlenable, string>();
    const etiqueta = (k: ClaveLlenable) => CAMPOS.find((c) => c.clave === k)?.etiqueta ?? k;
    const grupoDe = (k: ClaveLlenable) => GRUPOS_IA.find((g) => g.includes(k)) ?? [k];
    /** Fuera `k` y su pareja (no se guarda un tipo sin su número); la pareja propuesta, a revisar con él. */
    const descartar = (k: ClaveLlenable, motivo: string) => {
      motivos.set(k, motivo);
      for (const x of grupoDe(k)) {
        delete nuevos[x];
        if (x !== k && candidatos.has(x) && !motivos.has(x)) motivos.set(x, `Va junto con «${etiqueta(k)}», que hay que revisar.`);
      }
    };
    for (const grupo of GRUPOS_IA) {
      const llenar = grupo.filter((k) => candidatos.has(k));
      if (!llenar.length) continue;
      const pedido = Object.fromEntries(grupo.map((k) => [k, candidatos.has(k) ? propuestos[k] : actual[k]]));
      const r = this.validarAparte(pedido);
      if ('valores' in r) {
        // Lo propuesto, normalizado; la pareja ya guardada, tal cual.
        for (const k of grupo) nuevos[k] = candidatos.has(k) ? (r.valores[k] ?? null) : actual[k];
        continue;
      }
      for (const k of llenar) {
        const otra = grupo.find((x) => x !== k);
        const deLaPareja = otra ? (candidatos.has(otra) ? `Va junto con «${etiqueta(otra)}», que hay que revisar.` : `Falta «${etiqueta(otra)}» para guardarlo.`) : null;
        motivos.set(k, r.errores[k] ?? deLaPareja ?? r.errores['general'] ?? 'No pasa la validación de la ficha.');
      }
    }
    for (const k of NOMBRES_IA) {
      const v = candidatos.has(k) ? nuevos[k] : null;
      if (v && !SOLO_LETRAS.test(v)) descartar(k, MOTIVO_SOLO_LETRAS);
    }
    if (candidatos.has('fecha_nacimiento') && nuevos.fecha_nacimiento) {
      const edad = edadDe(nuevos.fecha_nacimiento, hoyEnBogota());
      if (edad < EDAD_MINIMA_IA || edad > EDAD_MAXIMA_IA) descartar('fecha_nacimiento', MOTIVO_EDAD);
    }
    // S3 y S4: un documento que son las cifras del celular de la conversación (con o sin el indicativo) va a revisar.
    // LLENAR-IA-9NOV: también el celular que propone la IA.
    const cifras = (t: string | null | undefined) => (t ?? '').replace(/\D/g, '');
    const delCelular = new Set([...telefonos, propuestos.celular].map(cifras).filter((d) => d.length >= 7).flatMap((d) => [d, d.slice(-10)]));
    if (candidatos.has('documento') && nuevos.documento && delCelular.has(cifras(nuevos.documento))) descartar('documento', MOTIVO_CELULAR);
    // Un documento que ya está en otra ficha: el PATCH lo rechaza (422); aquí va a revisar (con su tipo) y lo demás se guarda.
    if (candidatos.has('documento') && nuevos.documento && (await this.documentoEnOtraFicha(cuentaId, persona, nuevos.documento))) {
      descartar('documento', DOCUMENTO_REPETIDO);
    }
    const llenados = CLAVES_LLENABLES.filter((k) => candidatos.has(k) && !motivos.has(k) && k in nuevos);
    return { nuevos, llenados, paraRevisar: CLAVES_LLENABLES.filter((k) => motivos.has(k)).map((k) => ({ clave: k, motivo: motivos.get(k)! })) };
  }

  /** `leerCampos` y `validar` del PATCH sobre unos pocos datos: los valores normalizados o los errores por clave. */
  private validarAparte(pedido: Record<string, string | null>): { valores: Partial<Valores> } | { errores: Record<string, string> } {
    try {
      return { valores: this.validar(this.leerCampos(pedido)) };
    } catch (e) {
      if (e instanceof ErrorDatosFicha) return { errores: e.errores };
      throw e;
    }
  }

  /** ¿Tiene otro cliente de la cuenta este documento? (`clientes.documento_hash` es único.) */
  private async documentoEnOtraFicha(cuentaId: string, persona: PersonaDeConversacion, documento: string): Promise<boolean> {
    const r = await this.db.query(`SELECT 1 FROM clientes WHERE cuenta_id = $1 AND documento_hash = $2 AND ($3::uuid IS NULL OR id <> $3::uuid) LIMIT 1`, [
      cuentaId,
      this.sellador.hash(documento),
      persona.tipo === 'cliente' ? persona.id : null,
    ]);
    return (r.rowCount ?? r.rows.length) > 0;
  }

  /**
   * `PATCH /api/chatwoot-botones/ficha/etapa` `{conversacion, etapaId, desdeEtapaId}` ( del
   * ): la etapa de la persona de ESA conversación en el pipeline estandarizado de las asesoras, por el mismo
   * camino que el panel Pipeline (`CasosPipelineAsesoras.moverDesdeFicha` → `moverNucleo`: historial, auditoría con el
   * id de Chatwoot, una persona en un solo pipeline, 409 si alguien la movió mientras tanto). Mismo permiso que el
   * PATCH de datos: la sesión de Chatwoot que puede ver esa conversación y el teléfono verificado con el wa_id.
   */
  async cambiarEtapa(cabeceras: Cabeceras, cuerpo: unknown): Promise<FichaContacto> {
    if (!this.opciones.ficha || !this.pipelines) throw new ErrorNoEncontrado();
    const datos = o(cuerpo);
    const { cuentaId, mirada, persona, hash, verificado, leadId } = await this.leadEditable(cabeceras, datos['conversacion']);
    const estandar = await pipelineEstandar(this.db, cuentaId);
    if (!estandar) throw new ErrorDatosFicha({ general: AVISO_SIN_ESTANDAR });
    const etapaId = texto(datos['etapaId']);
    if (!etapaId || !estandar.etapas.some((e) => e.id === etapaId)) throw new ErrorDatosFicha({ etapa: 'Elige una etapa del pipeline de las asesoras.' });
    // En otro pipeline: la ficha no la saca de allí (tampoco un administrador de Chatwoot); el JS ni ofrece el desplegable.
    const pos = await this.posicionDe(cuentaId, leadId);
    if (pos && pos.pipeline_id !== estandar.pipelineId) throw new ErrorDatosFicha({ etapa: AVISO_OTRO_PIPELINE });
    const desdeCrudo = datos['desdeEtapaId'];
    if (desdeCrudo !== null && typeof desdeCrudo !== 'string') throw new ErrorDatosFicha({ etapa: 'Falta la etapa en la que la viste (recarga la ficha).' });
    const hecho = await this.pipelines.moverDesdeFicha({
      cuentaId,
      pipelineId: estandar.pipelineId,
      etapaId,
      leadId,
      desdeEtapaId: desdeCrudo,
      // [ (c): la ficha no aplica la visibilidad por equipos del menú «Pipeline» (`exigirVisibleChatwoot`,
      // ): quien ve la conversación en Chatwoot cambia su etapa en el pipeline estandarizado. Decide el equipo.]
      mirada: { usuarioId: mirada.persona.id, administrador: mirada.persona.rol === 'administrator', areas: [] },
      conversacionId: mirada.conversacion,
    });
    if (hecho.cambio) this.registro.log(`Ficha del panel «Contacto»: el usuario ${mirada.persona.id} de Chatwoot cambió la etapa en la conversación ${mirada.conversacion}.`);
    return this.armarFicha(cuentaId, mirada, persona, hash, verificado);
  }

  /**
   * `PATCH /api/chatwoot-botones/ficha/temperatura` `{conversacion, nivel}` (decisión 2): `frio`, `tibio`
   * o `caliente` la fija a mano (queda «fijada por <nombre en Chatwoot>, <fecha>» y el recálculo no la pisa);
   * `automatica` la devuelve al motor. Por `CasosScoring` (059): cambian con ella las etiquetas de Chatwoot y los
   * segmentos de campañas, que leen `lead_scores.nivel`. Mismo permiso que el PATCH de datos.
   */
  async cambiarTemperatura(cabeceras: Cabeceras, cuerpo: unknown): Promise<FichaContacto> {
    if (!this.opciones.ficha || !this.scoring) throw new ErrorNoEncontrado();
    const datos = o(cuerpo);
    const nivel = datos['nivel'];
    if (nivel !== 'automatica' && !(NIVELES as readonly unknown[]).includes(nivel)) {
      throw new ErrorDatosFicha({ temperatura: 'Elige frío, tibio, caliente o automática.' });
    }
    const { cuentaId, mirada, persona, hash, verificado, leadId } = await this.leadEditable(cabeceras, datos['conversacion']);
    const quien = { chatwootUsuarioId: mirada.persona.id, nombre: mirada.persona.nombre, conversacionId: mirada.conversacion };
    const hecho = nivel === 'automatica' ? await this.scoring.soltarNivel(cuentaId, leadId, quien) : await this.scoring.fijarNivel(cuentaId, leadId, nivel as NivelFicha, quien);
    if (hecho.cambio) {
      this.registro.log(`Ficha del panel «Contacto»: el usuario ${mirada.persona.id} de Chatwoot cambió la temperatura en la conversación ${mirada.conversacion}.`);
      // La etiqueta de Chatwoot, sin esperar (nunca lanza; si falla, la pone la vuelta periódica).
      void this.etiquetas?.reconciliarLead(leadId).catch(() => undefined);
    }
    return this.armarFicha(cuentaId, mirada, persona, hash, verificado);
  }

  /**
   * · `POST /api/chatwoot-botones/ficha/pasar-a-cliente` `{conversacion}`«Pasar a cliente» desde el
   * panel «Contacto». La puerta de la etapa (`leadEditable`: sesión de Chatwoot que ve esa conversación, bandeja del CRM,
   * teléfono verificado con el wa_id y lead sin convertir) y, además, el permiso del CRM: quien lo pulsa tiene que estar
   * vinculado a un usuario del CRM con acceso a Clientes (`cliente:leer`). El paso es el del panel del CRM
   * (`CasosCrm.pasarAClienteDe`, origen `chatwoot`, con ese usuario en la auditoría y su id de Chatwoot). Devuelve el
   * resultado y la ficha ya como cliente; si faltan datos, 422 con `errores.general`.
   */
  async pasarACliente(cabeceras: Cabeceras, cuerpo: unknown): Promise<{ resultado: ResultadoPasoACliente; ficha: FichaContacto }> {
    if (!this.opciones.ficha || !this.crm.pasarAClienteDe) throw new ErrorNoEncontrado();
    const datos = o(cuerpo);
    const { cuentaId, mirada, leadId } = await this.leadEditable(cabeceras, datos['conversacion']);
    const usuario = await this.usuarioCrmConClientes(cuentaId, mirada.persona.id, leadId);
    if (!usuario.id) throw new ErrorDatosFicha({ general: usuario.motivo ?? AVISO_SIN_USUARIO_CRM });
    let resultado: ResultadoPasoACliente;
    try {
      resultado = await this.crm.pasarAClienteDe(
        { cuentaId, actorId: usuario.id, solicitudId: randomUUID(), origen: 'chatwoot', detalle: { chatwootUsuarioId: mirada.persona.id, chatwootConversacionId: mirada.conversacion } },
        leadId,
      );
    } catch (error) {
      if (error instanceof ErrorDatosFicha) throw error;
      if (error instanceof ErrorValidacion || error instanceof ErrorConflicto) throw new ErrorDatosFicha({ general: error.message });
      throw error;
    }
    this.registro.log(`Ficha del panel «Contacto»: el usuario ${mirada.persona.id} de Chatwoot pasó a cliente la persona de la conversación ${mirada.conversacion} (${resultado.resultado}).`);
    const { persona, hash, verificado } = await this.personaDe(cuentaId, mirada);
    return { resultado, ficha: await this.armarFicha(cuentaId, mirada, persona, hash, verificado) };
  }

  /** Lo que la ficha dice de «Pasar a cliente» para quien mira (sin escribir nada). Nunca lanza: si falla, no se ofrece. */
  private async ofertaPasoCliente(
    cuentaId: string,
    leadId: string,
    mirada: Mirada,
  ): Promise<{ puede: boolean; motivo: string | null; plan: PasoAClienteVista | null; pendiente?: PasoClientePendiente | null } | null> {
    if (!this.crm.planPasoAClienteDe || !this.crm.pasarAClienteDe) return null;
    try {
      // «Marcar como cliente» de una etapa lo dejó pendiente por falta de datos (lo ve cualquiera que mire).
      const pendiente = await pasoClientePendienteDe(this.db, cuentaId, leadId);
      const conPendiente = pendiente ? { pendiente } : {};
      const usuario = await this.usuarioCrmConClientes(cuentaId, mirada.persona.id, leadId);
      if (!usuario.id) return { puede: false, motivo: usuario.motivo, plan: null, ...conPendiente };
      const plan = await this.crm.planPasoAClienteDe(cuentaId, leadId);
      return { puede: plan.accion === 'crear' || plan.accion === 'enlazar', motivo: plan.accion === 'faltan_datos' ? plan.mensaje : null, plan, ...conPendiente };
    } catch (e) {
      this.registro.warn(`Ficha del panel «Contacto»: no se pudo preparar «Pasar a cliente» (${(e as Error).message.slice(0, 120)}).`);
      return null;
    }
  }

  /**
   * El usuario del CRM de quien mira en Chatwoot (`usuarios_chatwoot`, 094), activo, con `cliente:leer` y que ve el lead
   * (`ambito-propios.ts`). Un usuario de Chatwoot sin vínculo no pasa a nadie a cliente: los permisos del CRM no le
   * llegan.
   */
  private async usuarioCrmConClientes(cuentaId: string, chatwootUsuarioId: number, leadId: string): Promise<{ id: string | null; motivo: string | null }> {
    const fila = (
      await this.db.query<{ id: string; rol: string; estado: string }>(
        `SELECT u.id, u.rol, u.estado FROM usuarios_chatwoot v JOIN usuarios u ON u.id = v.usuario_id
         WHERE v.cuenta_id = $1 AND v.chatwoot_user_id = $2 LIMIT 1`,
        [cuentaId, chatwootUsuarioId],
      )
    ).rows[0];
    if (!fila || fila.estado !== 'activo') return { id: null, motivo: AVISO_SIN_USUARIO_CRM };
    const quien = { actor: { id: fila.id }, rol: FabricaRol.desde(fila.rol as never) };
    const puede = await puedeEfectivo(this.db, quien, 'cliente:leer');
    if (!puede) return { id: null, motivo: AVISO_SIN_CLIENTES };
    if (!(await this.ve(quien, cuentaId, 'lead', leadId))) return { id: null, motivo: AVISO_DE_OTRA_PERSONA };
    return { id: fila.id, motivo: null };
  }

  /** ¿El usuario del CRM ve a esta persona con el ámbito de su módulo (`ambito-propios.ts`)? */
  private async ve(quien: QuienAmbito, cuentaId: string, tipo: SujetoGestion, id: string): Promise<boolean> {
    const ambito = await ambitoDe(this.db, quien, [tipo === 'lead' ? 'lead:leer' : 'cliente:leer']);
    if (!ambito) return false;
    return (await idsVisibles(this.db, cuentaId, quien.actor.id, tipo, [id], ambito)).has(id);
  }

  /**
   * Llamadas y tareas desde la ficha: el usuario del CRM de quien mira (`usuarios_chatwoot`), activo, con el módulo de
   * la persona (Leads para un lead, Clientes para un cliente) y que la ve con su ámbito (`ambito-propios.ts`). Sin
   * vínculo, sin el módulo o ajena, `motivo`.
   */
  private async usuarioCrmCon(
    cuentaId: string,
    chatwootUsuarioId: number,
    sujeto: SujetoGestion,
    personaId: string,
  ): Promise<{ id: string | null; rol: string | null; motivo: string | null }> {
    const fila = (
      await this.db.query<{ id: string; rol: string; estado: string }>(
        `SELECT u.id, u.rol, u.estado FROM usuarios_chatwoot v JOIN usuarios u ON u.id = v.usuario_id
         WHERE v.cuenta_id = $1 AND v.chatwoot_user_id = $2 LIMIT 1`,
        [cuentaId, chatwootUsuarioId],
      )
    ).rows[0];
    if (!fila || fila.estado !== 'activo') return { id: null, rol: null, motivo: AVISO_SEGUIMIENTO_SIN_USUARIO };
    const permiso: CodigoPermiso = sujeto === 'lead' ? 'lead:leer' : 'cliente:leer';
    const quien = { actor: { id: fila.id }, rol: FabricaRol.desde(fila.rol as never) };
    const puede = await puedeEfectivo(this.db, quien, permiso);
    if (!puede) return { id: null, rol: null, motivo: sujeto === 'lead' ? AVISO_SIN_LEADS : AVISO_SIN_CLIENTES };
    if (!(await this.ve(quien, cuentaId, sujeto, personaId))) return { id: null, rol: null, motivo: AVISO_DE_OTRA_PERSONA };
    return { id: fila.id, rol: fila.rol, motivo: null };
  }

  /** Las tareas pendientes, las citas sin asistir y si quien mira puede registrar. Nunca lanza: si falla, sin esta parte. */
  private async seguimiento(cuentaId: string, persona: PersonaDeConversacion, mirada: Mirada): Promise<SeguimientoFicha | null> {
    if (!this.tareas) return null;
    try {
      const [datos, usuario] = await Promise.all([
        this.tareas.seguimientoDe(cuentaId, persona.tipo, persona.id),
        this.usuarioCrmCon(cuentaId, mirada.persona.id, persona.tipo, persona.id),
      ]);
      return {
        tareas: datos.tareas
          .filter((t) => t.estado === 'pendiente')
          .map((t) => ({
            id: t.id,
            titulo: t.titulo,
            fecha: t.fecha,
            hora: t.hora,
            responsable: t.responsable?.nombre ?? null,
            vencida: t.vencida,
            automatica: t.origen === 'no_asistio',
          })),
        noAsistio: datos.noAsistio,
        puede: usuario.id !== null && !!this.crm.registrarInteraccion,
        motivo: usuario.motivo,
      };
    } catch (e) {
      this.registro.warn(`Ficha del panel «Contacto»: sin tareas ni llamadas (${(e as Error).message.slice(0, 120)}).`);
      return null;
    }
  }

  /**
   * La puerta de llamadas y tareas: la sesión de Chatwoot que ve esa conversación, una bandeja del CRM, el teléfono
   * verificado, la persona en el CRM y quien mira vinculado a un usuario del CRM con el módulo de la persona.
   */
  private async puertaSeguimiento(cabeceras: Cabeceras, conversacionCruda: unknown) {
    if (!this.opciones.ficha || !this.tareas) throw new ErrorNoEncontrado();
    const mirada = await mirarConversacion(this.opciones.cuenta, cabeceras, conversacionCruda);
    if (!enBandejaDelCrm(mirada, this.filtroCrm())) throw new ErrorDatosFicha({ general: AVISO_SEGUIMIENTO_FUERA });
    const cuentaId = await this.cuentaDelCrm();
    const { persona, hash, verificado } = await this.personaDe(cuentaId, mirada);
    if (!verificado) throw new ErrorDatosFicha({ general: AVISO_SIN_VERIFICAR });
    if (!persona) throw new ErrorDatosFicha({ general: AVISO_SIN_PERSONA });
    const usuario = await this.usuarioCrmCon(cuentaId, mirada.persona.id, persona.tipo, persona.id);
    if (!usuario.id || !usuario.rol) throw new ErrorDatosFicha({ general: usuario.motivo ?? AVISO_SEGUIMIENTO_SIN_USUARIO });
    const autor = {
      cuentaId,
      actorId: usuario.id,
      solicitudId: randomUUID(),
      detalle: { chatwootUsuarioId: mirada.persona.id, chatwootConversacionId: mirada.conversacion },
    };
    return { mirada, cuentaId, persona, hash, verificado, usuario: { id: usuario.id, rol: usuario.rol }, autor };
  }

  /**
   * `POST /api/chatwoot-botones/ficha/llamada` `{conversacion, resultado, nota?, tipo?, volverEl?}`: registra una
   * llamada con su resultado por el mismo camino que la ficha del CRM (`CasosCrm.registrarInteraccion`: SLA, auditoría
   * y, con «volver a llamar» y un día, la tarea de llamar). Sin `tipo`, saliente. Devuelve la ficha.
   */
  async registrarLlamada(cabeceras: Cabeceras, cuerpo: unknown): Promise<FichaContacto> {
    const datos = o(cuerpo);
    const g = await this.puertaSeguimiento(cabeceras, datos['conversacion']);
    if (!this.crm.registrarInteraccion) throw new ErrorNoEncontrado();
    const contexto: Contexto = {
      solicitudId: g.autor.solicitudId,
      cuentaId: g.cuentaId,
      actor: { id: g.usuario.id, rol: g.usuario.rol as NombreRol, cuentaId: g.cuentaId, email: '', nombreCompleto: '', estado: 'activo' },
      rol: FabricaRol.desde(g.usuario.rol as never),
    };
    await enErroresDeFicha(() =>
      this.crm.registrarInteraccion!(contexto, g.persona.tipo, g.persona.id, {
        tipo: datos['tipo'] ?? 'llamada_saliente',
        resultado: datos['resultado'],
        nota: datos['nota'] ?? null,
        volverEl: datos['volverEl'] ?? null,
      }),
    );
    this.registro.log(`Ficha del panel «Contacto»: el usuario ${g.mirada.persona.id} de Chatwoot registró una llamada en la conversación ${g.mirada.conversacion}.`);
    return this.armarFicha(g.cuentaId, g.mirada, g.persona, g.hash, g.verificado);
  }

  /**
   * El usuario del CRM de quien mira en Chatwoot (`usuarios_chatwoot`), activo y con el módulo Documentos
   * (`documento:leer`), como contexto para «Enviar por chat»: las categorías que ve son las de su rol. Sin vínculo, sin
   * el módulo o con un rol que solo consulta (en el panel la guardia le niega lo que escribe), `motivo`.
   */
  private async usuarioConDocumentos(cuentaId: string, chatwootUsuarioId: number): Promise<{ contexto: Contexto | null; motivo: string }> {
    const fila = (
      await this.db.query<{ id: string; rol: string; estado: string; email: string | null; nombre_completo: string | null }>(
        `SELECT u.id, u.rol, u.estado, u.email, u.nombre_completo FROM usuarios_chatwoot v JOIN usuarios u ON u.id = v.usuario_id
         WHERE v.cuenta_id = $1 AND v.chatwoot_user_id = $2 LIMIT 1`,
        [cuentaId, chatwootUsuarioId],
      )
    ).rows[0];
    if (!fila || fila.estado !== 'activo') return { contexto: null, motivo: AVISO_DOCUMENTOS_SIN_USUARIO };
    const contexto: Contexto = {
      solicitudId: randomUUID(),
      cuentaId,
      actor: { id: fila.id, rol: fila.rol as NombreRol, cuentaId, email: fila.email ?? '', nombreCompleto: fila.nombre_completo ?? '', estado: 'activo' },
      rol: FabricaRol.desde(fila.rol as never),
    };
    if (!(await puedeEfectivo(this.db, contexto, 'documento:leer'))) return { contexto: null, motivo: AVISO_SIN_DOCUMENTOS };
    if (await esDeSoloLectura(this.db, fila.id)) return { contexto: null, motivo: AVISO_DOCUMENTOS_SOLO_LECTURA };
    return { contexto, motivo: '' };
  }

  /** La puerta de «Enviar documento»: la sesión de Chatwoot que ve esa conversación, una bandeja del CRM y el usuario del CRM con Documentos. */
  private async puertaDocumentos(cabeceras: Cabeceras, conversacionCruda: unknown): Promise<{ mirada: Mirada; contexto: Contexto; envio: PuertoEnvioDocumentalFicha }> {
    const envio = this.envioDocumentos;
    if (!this.opciones.ficha || !envio) throw new ErrorNoEncontrado();
    const mirada = await mirarConversacion(this.opciones.cuenta, cabeceras, conversacionCruda);
    if (!enBandejaDelCrm(mirada, this.filtroCrm())) throw new ErrorDatosFicha({ general: AVISO_DOCUMENTOS_FUERA });
    const cuentaId = await this.cuentaDelCrm();
    const usuario = await this.usuarioConDocumentos(cuentaId, mirada.persona.id);
    if (!usuario.contexto) throw new ErrorDatosFicha({ general: usuario.motivo });
    return { mirada, contexto: usuario.contexto, envio };
  }

  /**
   * `GET /api/chatwoot-botones/ficha/documentos?conversacion=N`: los documentos que quien mira puede enviar (los mismos de
   * «Enviar por chat» en Documentos, con las categorías de su rol) y lo de la configuración para la vista previa.
   */
  async documentosParaEnviar(cabeceras: Cabeceras, conversacionCruda: unknown): Promise<DocumentosParaEnviar> {
    const g = await this.puertaDocumentos(cabeceras, conversacionCruda);
    return enErroresDeFicha(() => g.envio.enviables(g.contexto));
  }

  /**
   * `POST /api/chatwoot-botones/ficha/documentos/:id/enviar` `{conversacion, texto?}`: envía el documento a ESTA
   * conversación como un enlace que vence, por el mismo camino que «Enviar por chat» (Auditoría y nota para el equipo,
   * a nombre del usuario del CRM vinculado).
   */
  async enviarDocumento(cabeceras: Cabeceras, documentoId: string, cuerpo: unknown): Promise<EnvioDocumentoVista> {
    const datos = o(cuerpo);
    const g = await this.puertaDocumentos(cabeceras, datos['conversacion']);
    const texto = typeof datos['texto'] === 'string' ? datos['texto'] : null;
    const enviado = await enErroresDeFicha(() => g.envio.enviar(g.contexto, documentoId, { conversacionId: g.mirada.conversacion, texto }));
    this.registro.log(`Ficha del panel «Contacto»: el usuario ${g.mirada.persona.id} de Chatwoot envió un documento a la conversación ${g.mirada.conversacion}.`);
    return enviado;
  }

  /** `POST /api/chatwoot-botones/ficha/tarea` `{conversacion, titulo, fecha, hora?}`: una tarea con fecha, de quien la crea. */
  async crearTarea(cabeceras: Cabeceras, cuerpo: unknown): Promise<FichaContacto> {
    const datos = o(cuerpo);
    const g = await this.puertaSeguimiento(cabeceras, datos['conversacion']);
    await enErroresDeFicha(() =>
      this.tareas!.crearDe(g.autor, g.persona.tipo, g.persona.id, { titulo: datos['titulo'], fecha: datos['fecha'], hora: datos['hora'] ?? null }),
    );
    return this.armarFicha(g.cuentaId, g.mirada, g.persona, g.hash, g.verificado);
  }

  /** `PATCH /api/chatwoot-botones/ficha/tarea` `{conversacion, tareaId, estado}`: marcarla hecha (o cancelarla). Solo de esta persona. */
  async cambiarTarea(cabeceras: Cabeceras, cuerpo: unknown): Promise<FichaContacto> {
    const datos = o(cuerpo);
    const g = await this.puertaSeguimiento(cabeceras, datos['conversacion']);
    const mitades = await personaDeGestion(this.db, g.cuentaId, g.persona.tipo, g.persona.id);
    const persona = { leadId: g.persona.leadId ?? mitades.leadId, clienteId: mitades.clienteId };
    await enErroresDeFicha(() => this.tareas!.cambiarDe(g.autor, String(datos['tareaId'] ?? ''), { estado: datos['estado'] }, persona));
    return this.armarFicha(g.cuentaId, g.mirada, g.persona, g.hash, g.verificado);
  }

  /**
   * La sesión, la conversación, una bandeja del CRM, el teléfono verificado y un lead sin convertir; si no,
   * 401/403/404/422 como el PATCH de datos.
   */
  private async leadEditable(cabeceras: Cabeceras, conversacionCruda: unknown) {
    const mirada = await mirarConversacion(this.opciones.cuenta, cabeceras, conversacionCruda);
    // Corrección (c), coherente con: fuera de las bandejas del CRM no se mueve nada (antes de preguntar a Chatwoot).
    if (!enBandejaDelCrm(mirada, this.filtroCrm())) throw new ErrorDatosFicha({ general: AVISO_BANDEJA_FUERA });
    const cuentaId = await this.cuentaDelCrm();
    const { persona, hash, verificado } = await this.personaDe(cuentaId, mirada);
    if (!verificado) throw new ErrorDatosFicha({ general: AVISO_SIN_VERIFICAR });
    if (!persona) throw new ErrorDatosFicha({ general: AVISO_SIN_PERSONA });
    if (persona.tipo !== 'lead' || !persona.leadId) throw new ErrorDatosFicha({ general: AVISO_SOLO_LEAD });
    const lead = await this.filaLead(cuentaId, persona.leadId);
    if (!lead) throw new ErrorNoEncontrado('No encontramos la ficha de esta persona en el CRM.');
    if (lead.estado === 'convertido') throw new ErrorDatosFicha({ general: AVISO_LEAD_CONVERTIDO });
    return { cuentaId, mirada, persona, hash, verificado, leadId: persona.leadId };
  }

  /**
   * Los datos de un lead sin convertir, en sus columnas de la 056, cifrados como en `clientes` (`sellar`). Un documento
   * que ya tiene un cliente de la cuenta se rechaza ya (al convertir chocaría con `clientes.documento_hash`, único).
   * Solo si el lead sigue sin cliente: si se convirtió a la vez, no escribe y lo dice.
   */
  private async guardarEnLead(cuentaId: string, leadId: string, actual: Valores, nuevos: Partial<Valores>, cambios: ClaveCampo[]): Promise<void> {
    const v = (k: ClaveCampo) => (k in nuevos ? (nuevos[k] ?? null) : actual[k]);
    const documento = v('documento');
    if (cambios.includes('documento') && documento) {
      const choque = await this.db.query(`SELECT 1 FROM clientes WHERE cuenta_id = $1 AND documento_hash = $2 LIMIT 1`, [cuentaId, this.sellador.hash(documento)]);
      if ((choque.rowCount ?? choque.rows.length) > 0) throw new ErrorDatosFicha({ documento: DOCUMENTO_REPETIDO });
    }
    // Auditoría F2-9: solo las columnas que cambiaron (dos PATCH a la vez sobre claves distintas no se pisan), con el
    // nombre de la columna de un mapa fijo y el valor como parámetro posicional.
    const sets: string[] = [];
    const parametros: unknown[] = [leadId, cuentaId];
    for (const clave of cambios) {
      const destino = COLUMNA_EN_LEAD[clave];
      if (!destino) continue;
      parametros.push(destino.cifrada ? this.cifrador.sellar(v(clave)) : v(clave));
      sets.push(`${destino.columna} = $${parametros.length}`);
    }
    if (!sets.length) return;
    const hecho = await this.db.query(`UPDATE leads SET ${sets.join(', ')} WHERE id = $1 AND cuenta_id = $2 AND cliente_id IS NULL`, parametros);
    if ((hecho.rowCount ?? 0) === 0) throw new ErrorDatosFicha({ general: AVISO_LEAD_CONVERTIDO });
  }

  private async filaLead(cuentaId: string, leadId: string): Promise<(FilaDatosPersona & { estado: string }) | null> {
    return (
      (
        await this.db.query<FilaDatosPersona & { estado: string }>(
          `SELECT ${COLUMNAS_DATOS('l')}, l.estado FROM leads l WHERE l.id = $1 AND l.cuenta_id = $2`,
          [leadId, cuentaId],
        )
      ).rows[0] ?? null
    );
  }

  /** `campos`: un objeto con al menos una clave conocida y editable; cada valor, texto o `null` (`""` = `null`). */
  private leerCampos(crudo: unknown): Partial<Valores> {
    if (!crudo || typeof crudo !== 'object' || Array.isArray(crudo) || Object.keys(crudo).length === 0) {
      throw new ErrorDatosFicha({ general: 'No llegó ningún dato para guardar.' });
    }
    const errores: Record<string, string> = {};
    const salida: Partial<Valores> = {};
    for (const [clave, valor] of Object.entries(crudo as Obj)) {
      // LLENAR-IA-9NOV: el celular ya se edita (es el de contacto, 061); los demás de la lista también.
      const campo = CAMPOS.find((c) => c.clave === clave);
      if (!campo) {
        errores[clave] = 'Ese dato no se puede cambiar desde la ficha.';
        continue;
      }
      if (valor !== null && typeof valor !== 'string') {
        errores[clave] = 'Debe ser texto.';
        continue;
      }
      const limpio = valor === null ? null : valor.trim() || null;
      if (limpio === null && OBLIGATORIOS.has(clave)) {
        errores[clave] = OBLIGATORIO_PERSONA;
        continue;
      }
      salida[campo.clave] = limpio;
    }
    if (Object.keys(errores).length) throw new ErrorDatosFicha(errores);
    return salida;
  }

  /**
   * La validación es la del CRM (`ValidadorClienteParcial`, `contratos/src/validar.ts`), sin copiarla: la misma que
   * corre `CasosCrm.actualizarClienteDe`. Devuelve los valores normalizados (como quedarán guardados) o lanza 422 con todos los errores.
   */
  private validar(pedido: Partial<Valores>): Partial<Valores> {
    const errores: Record<string, string> = {};
    const nuevos: Partial<Valores> = {};

    const delCrm = (Object.keys(pedido) as ClaveCampo[]).filter(esClaveCrm);
    if (delCrm.length) {
      const r = new ValidadorClienteParcial().validar(Object.fromEntries(delCrm.map((k) => [AL_CRM[k], pedido[k]])));
      if (r.valor) {
        const valor = r.valor as unknown as Record<string, string | null>;
        for (const k of delCrm) nuevos[k] = valor[AL_CRM[k]] ?? null;
      } else Object.assign(errores, aErrores(r.detalles));
    }

    // LLENAR-IA-9NOV, H2: el celular de contacto, normalizado («+57 300 123 4567» → «3001234567»); `null`
    // lo borra. Nunca un usuario ni `chatwoot:<id>`.
    if ('celular' in pedido) {
      const crudo = pedido.celular ?? null;
      const celular = crudo === null ? null : celularDeContacto(crudo);
      if (crudo === null || celular) nuevos.celular = celular;
      else errores.celular = CELULAR_CONTACTO_INVALIDO;
    }

    if (Object.keys(errores).length) throw new ErrorDatosFicha(errores);
    return nuevos;
  }

  /**
   * La persona del CRM de esa conversación. Auditoría F2-2 (seguridad): el teléfono del contacto lo puede editar
   * cualquier agente de Chatwoot (v4.17.1, `contact_policy.rb`: `update? true`), así que por sí solo no identifica a
   * nadie: una asesora podría poner el teléfono de otro cliente y ver o escribir su ficha. Solo cuenta si coincide
   * con el `source_id` (wa_id) de un `contact_inbox` de WhatsApp de ese contacto EN la bandeja de la conversación, que
   * pone Chatwoot al recibir el mensaje y el agente no edita (`telefonoVerificadoEnWhatsapp`). Si no coincide, o la
   * bandeja no es de WhatsApp, o no se puede comprobar: sin persona (ni ficha ni PATCH) y sin hash. Sin teléfono, la
   * identidad es `chatwoot:<id del contacto>`, que el agente no puede cambiar, y no hace falta comprobarla.
   */
  private async personaDe(cuentaId: string, mirada: Mirada): Promise<{ persona: PersonaDeConversacion | null; hash: string | null; verificado: boolean }> {
    const conv = mirada.datos as unknown as ConversacionChatwootLeida;
    const identidad = identidadDe(conv);
    if (!identidad) return { persona: null, hash: null, verificado: true };
    if (!identidad.startsWith('chatwoot:')) {
      const comprobado = await this.telefonoVerificado(mirada);
      if (comprobado === 'usuario') {
        const contactoId = Number(o(o(mirada.datos['meta'])['sender'])['id']);
        const hashUsuario = this.sellador.hash(`chatwoot:${contactoId}`);
        return { persona: await personaPorHash(this.db, cuentaId, hashUsuario), hash: hashUsuario, verificado: true };
      }
      if (!comprobado) return { persona: null, hash: null, verificado: false };
    }
    const hash = this.sellador.hash(identidad);
    return { persona: await personaPorHash(this.db, cuentaId, hash), hash, verificado: true };
  }

  /** `contacts#show` con la sesión de quien mira. Nunca lanza: si Chatwoot falla, no está verificado. */
  private async telefonoVerificado(mirada: Mirada): Promise<boolean | 'usuario'> {
    const remitente = o(o(mirada.datos['meta'])['sender']);
    const contactoId = Number(remitente['id']);
    const telefono = texto(remitente['phone_number']);
    if (!Number.isSafeInteger(contactoId) || contactoId <= 0 || !telefono) return false;
    try {
      const cuenta = this.opciones.cuenta!;
      const r = await contactoConSesion(cuenta.baseUrl, cuenta.accountId, mirada.sesion, contactoId);
      if (r.estado !== 200) return false;
      const ok = telefonoVerificadoEnWhatsapp(o(r.cuerpo['payload']), contactoId, telefono, Number(mirada.datos['inbox_id']), {
        lineaQr: this.lineaQrDe(mirada) !== null,
      });
      if (!ok && usuarioWhatsapp(o(r.cuerpo['payload']), contactoId, Number(mirada.datos['inbox_id']))) return 'usuario';
      if (!ok) this.registro.warn(`Ficha del panel «Contacto»: el teléfono del contacto ${contactoId} no coincide con su WhatsApp en la conversación ${mirada.conversacion}; sin ficha.`);
      return ok;
    } catch (e) {
      this.registro.warn(`Ficha del panel «Contacto»: no se pudo comprobar el contacto de ${mirada.conversacion} (${(e as Error).message.slice(0, 120)}); sin ficha.`);
      return false;
    }
  }

  private async armarFicha(cuentaId: string, mirada: Mirada, persona: PersonaDeConversacion | null, hash: string | null, verificado: boolean): Promise<FichaActiva> {
    const conv = mirada.datos as unknown as ConversacionChatwootLeida & { custom_attributes?: unknown };
    const remitente = o(o(mirada.datos['meta'])['sender']);
    const etiquetas = etiquetasDe(mirada);
    const interesAgente = texto(o(conv.custom_attributes)['interes']);
    const telefonoChatwoot = texto(remitente['phone_number']);

    const [armada, resumenTraspaso, autorizacionComercial, ajustes, cupoIa, promociones, resumenCaso, seguimiento, conDocumentos] = await Promise.all([
      persona ? this.armar(cuentaId, persona) : Promise.resolve(null),
      this.resumenTraspaso(mirada),
      this.autorizacion(cuentaId, hash),
      this.ajustes(cuentaId),
      this.cupoIa(cuentaId, mirada.conversacion, persona),
      // Promociones (099): las encendidas y vigentes hoy, la única fuente. Si falla o el módulo está apagado, ninguna.
      promocionesVigentes(this.db, cuentaId, hoyEnBogota()).catch(() => []),
      // el resumen del caso de la ficha del CRM.
      persona ? this.resumenCaso(cuentaId, persona) : Promise.resolve(null),
      persona ? this.seguimiento(cuentaId, persona, mirada) : Promise.resolve(null),
      // «Enviar documento»: solo con el módulo Documentos del usuario del CRM vinculado. Si falla, sin el botón.
      this.envioDocumentos
        ? this.usuarioConDocumentos(cuentaId, mirada.persona.id).then((u) => u.contexto !== null, () => false)
        : Promise.resolve(false),
    ]);

    const ahora = new Date();
    const hoy = hoyEnBogota(ahora);
    // LLENAR-IA-9NOV, H2: el celular que se muestra es el de contacto (061) o, si falta, el de WhatsApp solo
    // si es un número (la identidad de la persona y, sin ficha, el del contacto de Chatwoot); si no, nada (nunca
    // `chatwoot:<id>`). Con él se cuentan los faltantes, «Copiar todo» y `datos-minimos`.
    const valores: Valores = armada?.valores ?? vacios();
    const celular = celularMostrado(valores.celular, armada?.whatsapp, telefonoChatwoot);
    valores.celular = celular.valor;
    const ultima = armada?.ultimaAtencion ?? null;
    const tramo = tramoDeAntiguedad(ultima, ahora, ajustes.umbralMeses);
    const edad = valores.fecha_nacimiento ? edadDe(valores.fecha_nacimiento, hoy) : null;
    const intereses = interesesDe(armada?.servicio, interesAgente);
    // Cliente, o lead sin convertir (sus datos van al lead: 056). Sin ficha en el CRM, nada que guardar.
    const editable = persona !== null && !(persona.tipo === 'lead' && armada?.persona.estado === 'convertido');
    // Etapa y temperatura: un lead sin convertir, en una conversación de una bandeja del CRM (corrección (c)).
    const leadAbierto = persona?.tipo === 'lead' && !!persona.leadId && armada?.persona.estado !== 'convertido';
    const bandejaFuera = leadAbierto && !enBandejaDelCrm(mirada, this.filtroCrm());
    // la línea por QR de esta conversación, si lo es (sin IA y con su origen a la vista).: o la línea
    // oficial adicional («WhatsApp · <bandeja>»), igual.
    const lineaQr = this.lineaSinIaDe(mirada);

    return {
      activo: true,
      conversacion: mirada.conversacion,
      persona: armada?.persona ?? null,
      contacto: {
        nombre: texto(remitente['name']),
        telefono: telefonoChatwoot,
        usuario: usuarioDeRedes(remitente),
        id: Number.isSafeInteger(Number(remitente['id'])) && Number(remitente['id']) > 0 ? Number(remitente['id']) : null,
      },
      intereses,
      citas: armada?.citas ?? { proxima: null, lista: [] },
      pipeline: armada?.pipeline ?? [],
      temperatura: armada?.temperatura?.nivel ?? null,
      temperaturaFijada: armada?.temperatura?.fijada ?? null,
      editar: leadAbierto && !bandejaFuera
        ? { temperatura: !!this.scoring, etapa: this.pipelines ? await this.etapaEditable(cuentaId, persona.leadId!) : null }
        : null,
      motivoNoEditable: bandejaFuera ? AVISO_BANDEJA_FUERA : null,
      consentimientoDatos: armada?.consentimiento ?? { estado: 'sin_registro', fecha: null },
      autorizacionComercial,
      resumenTraspaso: resumenTraspaso ? { ...resumenTraspaso, linea: lineaDeTraspaso(resumenTraspaso.texto) } : null,
      resumenCaso,
      notas: armada?.notas ?? { texto: null, gestiones: [] },
      alertas: [
        ...alertasDe({ etiquetas, edad, tramo, ultimaAtencion: ultima, umbralMeses: ajustes.umbralMeses }),
        ...(seguimiento && seguimiento.noAsistio >= UMBRAL_REINCIDENCIA_NO_ASISTIO ? [alertaNoAsiste(seguimiento.noAsistio)] : []),
      ],
      agendar: {
        servicio: intereses.join(', ') || cupoIa?.servicio || null,
        profesionalPreferido: armada?.profesionalPreferido ?? null,
        cupoIa,
        cita: armada?.citaAgendar ?? null,
        valor: valorDeAsesoria(tramo, ajustes.costoCop, ajustes.umbralMeses, recordatorioPromociones(promociones, intereses)),
        pago: armada?.pago ?? null,
      },
      antiguedad: { ultimaAtencion: ultima ? ultima.toISOString() : null, tramo },
      datosPersona: datosPersonaDe(valores, editable, !verificado ? AVISO_SIN_VERIFICAR : persona ? AVISO_LEAD_CONVERTIDO : AVISO_SIN_PERSONA, hoy, celular.fuente),
      // nunca en una línea por QR (la atienden solo personas).
      llenarIa:
        this.opciones.llenarIa === true &&
        !!this.extractor &&
        editable &&
        enBandejaDelCrm(mirada, this.filtroCrm()) &&
        lineaQr === null,
      pasarACliente: leadAbierto && !bandejaFuera && verificado ? await this.ofertaPasoCliente(cuentaId, persona.leadId!, mirada) : null,
      origen:
        origenDe({
          lead: armada?.anuncio ?? null,
          conversacion: this.anuncioDeConversacion(mirada.conversacion),
          atributos: conv.custom_attributes,
        }) ?? (lineaQr ? { tipo: 'linea_qr', linea: lineaQr } : null),
      seguimiento,
      enviarDocumentos: conDocumentos,
    };
  }

  /** las bandejas que lee el CRM (con las líneas por QR) según el sincronizador; sin él, `CHATWOOT_BANDEJAS_CRM`. */
  private filtroCrm(): Set<number> | null {
    return this.sincronizador?.filtroBandejas ? this.sincronizador.filtroBandejas() : bandejasDelCrm();
  }

  /**
   * el rótulo de la línea sin IA de la conversación (por QR u oficial adicional); `null` si no lo es (o sin
   * sincronizador). Sin `lineaSinIa` (dobles de las pruebas), la de QR.
   */
  private lineaSinIaDe(mirada: Mirada): string | null {
    const bandeja = Number(mirada.datos['inbox_id']);
    if (!Number.isSafeInteger(bandeja) || bandeja <= 0) return null;
    return this.sincronizador?.lineaSinIa ? this.sincronizador.lineaSinIa(bandeja) : (this.sincronizador?.lineaQr?.(bandeja) ?? null);
  }

  /** «WhatsApp QR · <bandeja>» si la conversación es de un número por QR; si no (o sin sincronizador), `null`. */
  private lineaQrDe(mirada: Mirada): string | null {
    const bandeja = Number(mirada.datos['inbox_id']);
    return Number.isSafeInteger(bandeja) && bandeja > 0 ? (this.sincronizador?.lineaQr?.(bandeja) ?? null) : null;
  }

  /** El anuncio de esta conversación según el sincronizador (en memoria). Nunca lanza: sin él, la ficha sale igual. */
  private anuncioDeConversacion(conversacion: number): AnuncioDerivado | null {
    try {
      return this.sincronizador?.conversacion(conversacion)?.anuncio ?? null;
    } catch {
      return null;
    }
  }

  private async armar(cuentaId: string, persona: PersonaDeConversacion) {
    const lead = persona.leadId
      ? (
          await this.db.query<FilaDatosPersona & AnuncioDelLead & { nombre_cifrado: string; estado: string; notas: string | null; servicio: string | null; profesional_preferido: string | null }>(
            `SELECT ${COLUMNAS_DATOS('l')}, l.nombre_cifrado, l.estado, l.notas, p.nombre AS servicio, e.nombre_visible AS profesional_preferido,
                    l.anuncio_id, l.anuncio_titular, l.anuncio_url, l.anuncio_tipo_medio, l.anuncio_en
             FROM leads l
             LEFT JOIN servicios p ON p.id = l.servicio_interes_id AND p.cuenta_id = l.cuenta_id
             LEFT JOIN profesionales e ON e.id = l.profesional_preferido_id AND e.cuenta_id = l.cuenta_id
             WHERE l.id = $1 AND l.cuenta_id = $2`,
            [persona.leadId, cuentaId],
          )
        ).rows[0] ?? null
      : null;
    let nombre = '';
    let estado = lead?.estado ?? 'nuevo';
    let notas = lead?.notas ?? null;
    let profesionalPreferido = lead?.profesional_preferido ?? null;
    // Del lead (056) mientras no es cliente; del cliente cuando lo es.
    let valores: Valores = lead ? this.valoresDe(lead) : vacios();
    // LLENAR-IA-9NOV, H2: el número de WhatsApp de la identidad, solo si es un número (no `chatwoot:<id>`).
    let whatsapp = lead ? this.whatsappDe(lead) : null;
    if (persona.tipo === 'cliente') {
      const p = await this.filaCliente(cuentaId, persona.id);
      if (p) {
        valores = this.valoresDe(p);
        whatsapp = this.whatsappDe(p) ?? whatsapp;
        nombre = [valores.nombres, valores.primer_apellido, valores.segundo_apellido].filter(Boolean).join(' ');
        estado = p.estado;
        notas = p.notas_comerciales;
        profesionalPreferido = p.profesional_preferido ?? profesionalPreferido;
      }
    } else if (lead) {
      nombre = this.cifrador.descifrar(lead.nombre_cifrado);
    }
    const clienteId = persona.tipo === 'cliente' ? persona.id : null;
    const [citas, pipeline, temperatura, consentimiento, gestiones, ultimaAtencion, pago] = await Promise.all([
      clienteId ? this.citas(cuentaId, clienteId) : Promise.resolve({ proxima: null, lista: [], agendar: null }),
      this.pipeline(cuentaId, persona),
      persona.leadId ? this.temperatura(cuentaId, persona.leadId) : Promise.resolve(null),
      this.consentimiento(cuentaId, persona),
      this.gestiones(cuentaId, persona),
      clienteId ? this.ultimaAtencion(cuentaId, clienteId) : Promise.resolve(null),
      clienteId ? this.pago(cuentaId, clienteId) : Promise.resolve(null),
    ]);
    const pagina = persona.tipo === 'cliente' ? 'clientes' : 'leads';
    return {
      persona: { tipo: persona.tipo, nombre, estado, rutaCrm: `/panel/${pagina}?ficha=${encodeURIComponent(persona.id)}` },
      servicio: lead?.servicio ?? null,
      profesionalPreferido,
      citas: { proxima: citas.proxima, lista: citas.lista },
      citaAgendar: citas.agendar,
      pipeline,
      temperatura,
      consentimiento,
      notas: { texto: notas, gestiones },
      valores,
      whatsapp,
      ultimaAtencion,
      pago,
      anuncio: lead
        ? { anuncio_id: lead.anuncio_id, anuncio_titular: lead.anuncio_titular, anuncio_url: lead.anuncio_url, anuncio_tipo_medio: lead.anuncio_tipo_medio, anuncio_en: lead.anuncio_en }
        : null,
    };
  }

  private async filaCliente(cuentaId: string, clienteId: string) {
    return (
      (
        await this.db.query<FilaClienteFicha>(
          `SELECT ${COLUMNAS_DATOS('p')}, p.estado, p.notas_comerciales, e.nombre_visible AS profesional_preferido
           FROM clientes p LEFT JOIN profesionales e ON e.id = p.profesional_preferido_id AND e.cuenta_id = p.cuenta_id
           WHERE p.id = $1 AND p.cuenta_id = $2`,
          [clienteId, cuentaId],
        )
      ).rows[0] ?? null
    );
  }

  /**
   * Los datos de un cliente o de un lead (056), descifrados con el cifrador del CRM (el mismo de `CasosCrm`).
   * LLENAR-IA-9NOV, H2: `celular` es el de contacto (061), no `telefono_cifrado` (la identidad, que podía ser
   * `chatwoot:<id>`); el de WhatsApp sale aparte (`whatsappDe`).
   */
  private valoresDe(p: FilaDatosPersona): Valores {
    return {
      nombres: this.cifrador.abrir(p.nombres_cifrado),
      primer_apellido: this.cifrador.abrir(p.primer_apellido_cifrado),
      segundo_apellido: this.cifrador.abrir(p.segundo_apellido_cifrado),
      tipo_documento: p.tipo_documento,
      documento: this.cifrador.abrir(p.documento_cifrado),
      fecha_nacimiento: p.fecha_nacimiento,
      celular: this.cifrador.abrir(p.celular_contacto_cifrado),
      correo: this.cifrador.abrir(p.email_cifrado),
      direccion: this.cifrador.abrir(p.direccion_cifrado),
    };
  }

  /** LLENAR-IA-9NOV, H2: el número de WhatsApp de la identidad de la fila, o `null` si no es un número. */
  private whatsappDe(p: Pick<FilaDatosPersona, 'telefono_cifrado'>): string | null {
    return numeroDeWhatsapp(this.cifrador.descifrar(p.telefono_cifrado));
  }

  private async valoresCliente(cuentaId: string, clienteId: string): Promise<Valores | null> {
    const p = await this.filaCliente(cuentaId, clienteId);
    return p ? this.valoresDe(p) : null;
  }

  /**
   * Próximas primero (de la más cercana a la más lejana) y luego las pasadas (de la más reciente); «próxima», la
   * primera que sigue en pie. `agendar`: la próxima, con si el cliente pulsó «Confirmo» (054).
   */
  private async citas(cuentaId: string, clienteId: string): Promise<{ proxima: CitaContacto | null; lista: CitaContacto[]; agendar: Agendar['cita'] }> {
    const filas = await this.db.query<{ inicio: Date; tipo: string; estado: string; profesional: string | null; confirmo_cliente_en: Date | null }>(
      `SELECT c.inicio, c.tipo, c.estado, e.nombre_visible AS profesional, c.confirmo_cliente_en
       FROM citas c LEFT JOIN profesionales e ON e.id = c.profesional_id
       WHERE c.cuenta_id = $1 AND c.cliente_id = $2
       ORDER BY (c.inicio >= now()) DESC, CASE WHEN c.inicio >= now() THEN c.inicio END ASC, c.inicio DESC
       LIMIT ${CITAS_EN_FICHA}`,
      [cuentaId, clienteId],
    );
    const ahora = Date.now();
    const completas = filas.rows.map((f) => ({
      inicio: new Date(f.inicio).toISOString(),
      tipo: f.tipo,
      estado: f.estado,
      profesional: f.profesional,
      confirmoCliente: f.confirmo_cliente_en !== null,
    }));
    const lista = completas.map(({ inicio, tipo, estado, profesional }) => ({ inicio, tipo, estado, profesional }));
    const i = completas.findIndex((c) => Date.parse(c.inicio) >= ahora && !CITA_TERMINADA.includes(c.estado));
    return { proxima: i >= 0 ? lista[i]! : null, lista, agendar: i >= 0 ? completas[i]! : null };
  }

  /** La última cita asistida: la misma regla que `recurrente` en `interno/casos-agente-interno.ts`. */
  private async ultimaAtencion(cuentaId: string, clienteId: string): Promise<Date | null> {
    const fila = await this.db.query<{ ultima: Date | null }>(
      `SELECT max(inicio) AS ultima FROM citas WHERE cuenta_id = $1 AND cliente_id = $2 AND estado = 'asistio'`,
      [cuentaId, clienteId],
    );
    const ultima = fila.rows[0]?.ultima;
    return ultima ? new Date(ultima) : null;
  }

  /** El último pago o abono del cliente (los pagos son solo de clientes: `pagos.cliente_id` NOT NULL). */
  private async pago(cuentaId: string, clienteId: string): Promise<Agendar['pago']> {
    const fila = (
      await this.db.query<{ monto_cop: number; estado: string; creado_en: Date }>(
        `SELECT monto_cop, estado, creado_en FROM pagos WHERE cuenta_id = $1 AND cliente_id = $2 ORDER BY creado_en DESC, id DESC LIMIT 1`,
        [cuentaId, clienteId],
      )
    ).rows[0];
    return fila ? { montoCop: Number(fila.monto_cop), estado: fila.estado, fecha: new Date(fila.creado_en).toISOString() } : null;
  }

  /**
   * El cupo que apartó (o escaló) la IA para esta conversación o esta persona, el más cercano que no ha pasado. `vence`,
   * solo si está apartada: apartada en + `caducidad_horas` (la regla de `agenda-ia/casos-agenda-ia.ts`).
   */
  private async cupoIa(cuentaId: string, conversacion: number, persona: PersonaDeConversacion | null): Promise<Agendar['cupoIa']> {
    const fila = (
      await this.db.query<{ inicio: Date; estado: string; servicio: string | null; creado_en: Date; caducidad_horas: number | null }>(
        `SELECT r.inicio, r.estado, r.servicio, r.creado_en, a.caducidad_horas
         FROM agenda_ia_reservas r LEFT JOIN agenda_ia_ajustes a ON a.cuenta_id = r.cuenta_id
         WHERE r.cuenta_id = $1 AND r.estado = ANY($2::text[]) AND r.inicio >= now()
           AND (r.chatwoot_conversacion_id = $3 OR r.lead_id = $4::uuid OR r.cliente_id = $5::uuid)
         ORDER BY r.inicio ASC, r.creado_en DESC LIMIT 1`,
        [cuentaId, RESERVA_VIGENTE, String(conversacion), persona?.leadId ?? null, persona?.tipo === 'cliente' ? persona.id : null],
      )
    ).rows[0];
    if (!fila) return null;
    return {
      inicio: new Date(fila.inicio).toISOString(),
      estado: fila.estado,
      vence: fila.estado === 'apartada' ? caducaEnDe(fila.creado_en, horasDeCaducidad(fila.caducidad_horas)).toISOString() : null,
      servicio: fila.servicio,
    };
  }

  /** El valor de la asesoría y el umbral de recurrencia de la cuenta (`ajustes_cuenta`). */
  private async ajustes(cuentaId: string): Promise<{ costoCop: number; umbralMeses: number }> {
    const fila = (
      await this.db.query<{ costo_asesoria_cop: number; umbral_recurrente_meses: number }>(
        `SELECT costo_asesoria_cop, umbral_recurrente_meses FROM ajustes_cuenta WHERE cuenta_id = $1`,
        [cuentaId],
      )
    ).rows[0];
    return { costoCop: Number(fila?.costo_asesoria_cop ?? 0), umbralMeses: Number(fila?.umbral_recurrente_meses ?? 12) };
  }

  private async pipeline(cuentaId: string, persona: PersonaDeConversacion) {
    const filas = await this.db.query<{ pipeline: string; etapa: string; movido_en: Date }>(
      `SELECT p.nombre AS pipeline, e.nombre AS etapa, pp.movido_en
       FROM pipeline_posiciones pp
       JOIN pipelines p ON p.id = pp.pipeline_id AND p.cuenta_id = pp.cuenta_id
       JOIN pipeline_etapas e ON e.id = pp.etapa_id
       WHERE pp.cuenta_id = $1 AND p.activo
         AND ((pp.tipo_persona = 'lead' AND pp.lead_id = $2::uuid) OR (pp.tipo_persona = 'cliente' AND pp.cliente_id = $3::uuid))
       ORDER BY pp.movido_en DESC LIMIT 5`,
      [cuentaId, persona.leadId, persona.tipo === 'cliente' ? persona.id : null],
    );
    return filas.rows.map((f) => ({ pipeline: f.pipeline, etapa: f.etapa, desde: new Date(f.movido_en).toISOString() }));
  }

  private async temperatura(cuentaId: string, leadId: string): Promise<{ nivel: string; fijada: { por: string | null; en: string } | null } | null> {
    const fila = (
      await this.db.query<{ nivel: string; nivel_fijado: string | null; fijado_por_nombre: string | null; fijado_en: Date | string | null }>(
        `SELECT nivel, nivel_fijado, fijado_por_nombre, fijado_en FROM lead_scores WHERE lead_id = $1 AND cuenta_id = $2`,
        [leadId, cuentaId],
      )
    ).rows[0];
    if (!fila) return null;
    const fijada = fila.nivel_fijado && fila.fijado_en ? { por: fila.fijado_por_nombre, en: new Date(fila.fijado_en).toISOString() } : null;
    return { nivel: fila.nivel, fijada };
  }

  /**
   * El pipeline estandarizado con sus etapas y dónde está el lead (decisión 2); `null` si no hay
   * estandarizado. Con `enOtroPipeline` el JS no ofrece el desplegable (solo «Ahora: X › Y») y el PATCH lo rechaza.
   */
  private async etapaEditable(cuentaId: string, leadId: string): Promise<NonNullable<FichaActiva['editar']>['etapa']> {
    const estandar = await pipelineEstandar(this.db, cuentaId);
    if (!estandar) return null;
    const pos = await this.posicionDe(cuentaId, leadId);
    const enEste = pos?.pipeline_id === estandar.pipelineId;
    return {
      pipelineId: estandar.pipelineId,
      pipeline: estandar.nombre,
      actualId: enEste ? pos!.etapa_id : null,
      enOtroPipeline: !!pos && !enEste,
      etapas: estandar.etapas,
    };
  }

  /** La posición del lead en cualquier pipeline de la cuenta (hay a lo sumo una: 030). */
  private async posicionDe(cuentaId: string, leadId: string): Promise<{ pipeline_id: string; etapa_id: string } | undefined> {
    return (
      await this.db.query<{ pipeline_id: string; etapa_id: string }>(
        `SELECT pipeline_id, etapa_id FROM pipeline_posiciones WHERE cuenta_id = $1 AND lead_id = $2`,
        [cuentaId, leadId],
      )
    ).rows[0];
  }

  /** La última constancia en la auditoría del CRM (la deja el agente: `registrarConsentimiento`), de la persona o de su lead. */
  private async consentimiento(cuentaId: string, persona: PersonaDeConversacion): Promise<{ estado: 'aceptado' | 'rechazado' | 'sin_registro'; fecha: string | null }> {
    const ids = [...new Set([persona.id, persona.leadId].filter((x): x is string => !!x))];
    const fila = (
      await this.db.query<{ accion: string; ocurrido_en: Date }>(
        `SELECT accion, ocurrido_en FROM auditoria
         WHERE cuenta_id = $1 AND recurso IN ('lead', 'cliente') AND recurso_id = ANY($2::uuid[])
           AND accion IN ('consentimiento_datos_aceptado', 'consentimiento_datos_rechazado')
         ORDER BY ocurrido_en DESC, id DESC LIMIT 1`,
        [cuentaId, ids],
      )
    ).rows[0];
    if (!fila) return { estado: 'sin_registro', fecha: null };
    return { estado: fila.accion === 'consentimiento_datos_aceptado' ? 'aceptado' : 'rechazado', fecha: new Date(fila.ocurrido_en).toISOString() };
  }

  private async gestiones(cuentaId: string, persona: PersonaDeConversacion) {
    const filas = await this.db.query<{ tipo: string; resultado: string; nota: string | null; creado_en: Date }>(
      `SELECT i.tipo, i.resultado, i.nota, i.creado_en FROM interacciones i
       WHERE i.cuenta_id = $1 AND (i.cliente_id = $2::uuid OR i.lead_id = $3::uuid)
       ORDER BY i.creado_en DESC, i.id DESC LIMIT ${GESTIONES_EN_FICHA}`,
      [cuentaId, persona.tipo === 'cliente' ? persona.id : null, persona.leadId],
    );
    return filas.rows.map((f) => ({ fecha: new Date(f.creado_en).toISOString(), tipo: f.tipo, resultado: f.resultado, nota: f.nota }));
  }

  /** la última decisión del teléfono. Sin la tabla (053 sin aplicar) o si falla, `sin_dato`: la ficha sale igual. */
  private async autorizacion(cuentaId: string, hash: string | null): Promise<FichaActiva['autorizacionComercial']> {
    if (!hash) return 'sin_registro';
    try {
      return (await decisionComercialDe(this.db, cuentaId, hash)) ?? 'sin_registro';
    } catch (e) {
      this.registro.warn(`Ficha del panel «Contacto»: sin la autorización comercial (${(e as Error).message.slice(0, 120)}).`);
      return 'sin_dato';
    }
  }

  /**
   * el resumen del caso que escribió el agente en la ficha del CRM (`ficha_ia_campos`, campo `resumenCaso`),
   * el más reciente entre el cliente y el lead del que vino. Nunca lanza.
   */
  private async resumenCaso(cuentaId: string, persona: PersonaDeConversacion): Promise<{ texto: string; fecha: string } | null> {
    try {
      const r = await this.db.query<{ valor_cifrado: string; actualizado_en: Date }>(
        `SELECT valor_cifrado, actualizado_en FROM ficha_ia_campos
          WHERE cuenta_id = $1 AND campo = 'resumenCaso'
            AND ((persona_tipo = $2 AND persona_id = $3) OR (persona_tipo = 'lead' AND persona_id = $4))
          ORDER BY actualizado_en DESC LIMIT 1`,
        [cuentaId, persona.tipo, persona.id, persona.leadId],
      );
      const fila = r.rows[0];
      if (!fila) return null;
      const texto = this.cifrador.descifrar(fila.valor_cifrado)?.trim();
      return texto ? { texto: texto.slice(0, 2_000), fecha: new Date(fila.actualizado_en).toISOString() } : null;
    } catch (e) {
      this.registro.warn(`Ficha del panel «Contacto»: sin el resumen del caso (${(e as Error).message.slice(0, 120)}).`);
      return null;
    }
  }

  /** La última nota de traspaso del agente, leída con la sesión de quien mira (sus mensajes, como en Chatwoot). Nunca lanza. */
  private async resumenTraspaso(mirada: Mirada): Promise<{ texto: string; fecha: string } | null> {
    const cuenta = this.opciones.cuenta!;
    const vistos: unknown[] = [];
    let antes: number | null = null;
    try {
      for (let pagina = 0; pagina < PAGINAS_TRASPASO; pagina++) {
        const r = await conversacionConSesion(cuenta.baseUrl, cuenta.accountId, mirada.sesion, mirada.conversacion, `/messages${antes === null ? '' : `?before=${antes}`}`);
        if (r.estado !== 200) return null;
        const lote = Array.isArray(r.cuerpo['payload']) ? (r.cuerpo['payload'] as unknown[]) : [];
        vistos.push(...lote);
        const nota = notaDeTraspaso(vistos);
        if (nota || lote.length < 20) return nota;
        const ids = lote.map((m) => Number(o(m)['id'])).filter(Number.isFinite);
        if (!ids.length) return null;
        antes = Math.min(...ids);
      }
      return notaDeTraspaso(vistos);
    } catch (e) {
      this.registro.warn(`Ficha del panel «Contacto»: sin el resumen de traspaso de ${mirada.conversacion} (${(e as Error).message.slice(0, 120)}).`);
      return null;
    }
  }

  /** La cuenta activa más antigua del CRM (la del negocio), un minuto en memoria (la regla de ). */
  private async cuentaDelCrm(): Promise<string> {
    const ahora = Date.now();
    if (!this.cuentaCrm || this.cuentaCrm.hasta <= ahora) {
      const fila = await this.db.query<{ id: string }>(`SELECT id FROM cuentas WHERE estado = 'activa' ORDER BY creado_en, id LIMIT 1`);
      this.cuentaCrm = { id: fila.rows[0]?.id ?? null, hasta: ahora + 60_000 };
    }
    if (!this.cuentaCrm.id) throw new ErrorNoEncontrado('No hay ningún negocio activo en el CRM.');
    return this.cuentaCrm.id;
  }
}

/** Las columnas de los datos de la persona: las mismas en `clientes` (001 + 061) y en `leads` (056 + 061). */
const COLUMNAS_DATOS = (t: 'p' | 'l') =>
  `${t}.nombres_cifrado, ${t}.primer_apellido_cifrado, ${t}.segundo_apellido_cifrado, ${t}.tipo_documento, ${t}.documento_cifrado,
   to_char(${t}.fecha_nacimiento, 'YYYY-MM-DD') AS fecha_nacimiento, ${t}.telefono_cifrado, ${t}.celular_contacto_cifrado, ${t}.email_cifrado, ${t}.direccion_cifrado`;

interface FilaDatosPersona {
  /** NOT NULL en `clientes`; en `leads` (056), nulos hasta que la asesora los escribe. */
  nombres_cifrado: string | null;
  primer_apellido_cifrado: string | null;
  segundo_apellido_cifrado: string | null;
  tipo_documento: string | null;
  documento_cifrado: string | null;
  fecha_nacimiento: string | null;
  /** La identidad (`+<cifras>` o `chatwoot:<id>`): solo para el número de WhatsApp (`whatsappDe`), nunca se escribe aquí. */
  telefono_cifrado: string;
  /** LLENAR-IA-9NOV (061): el celular que la persona escribió en el chat, normalizado. */
  celular_contacto_cifrado: string | null;
  email_cifrado: string | null;
  direccion_cifrado: string | null;
}

interface FilaClienteFicha extends FilaDatosPersona {
  estado: string;
  notas_comerciales: string | null;
  profesional_preferido: string | null;
}

function vacios(): Valores {
  return Object.fromEntries(CAMPOS.map((c) => [c.clave, null])) as Valores;
}

interface PeticionConCabeceras {
  headers: Cabeceras;
}

/**
 * `GET   /api/chatwoot-botones/ficha?conversacion=N` → la ficha.
 * `PATCH /api/chatwoot-botones/ficha/datos` `{conversacion, campos}` → la ficha con los datos guardados, o 422 con `errores`.
 * `POST /api/chatwoot-botones/ficha/llenar-ia` `{conversacion}` → `{ficha, llenados, para_revisar, sin_datos}`.
 * `@Publico()`: la sesión es la de Chatwoot y se comprueba en el caso.
 */
@Controller('chatwoot-botones/ficha')
export class ControladorFichaContacto {
  constructor(@Inject(CasosFichaContacto) private readonly casos: CasosFichaContacto) {}

  @Get()
  @Publico()
  @Header('Cache-Control', 'no-store')
  ficha(@Req() peticion: PeticionConCabeceras, @Query('conversacion') conversacion?: string): Promise<FichaContacto> {
    return this.casos.ficha(peticion.headers, conversacion);
  }

  @Patch('datos')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseFilters(FiltroDatosFicha)
  guardarDatos(@Req() peticion: PeticionConCabeceras, @Body() cuerpo: unknown): Promise<FichaContacto> {
    return this.casos.guardarDatos(peticion.headers, cuerpo);
  }

  /** «Llenar con IA» (los datos que faltan, de los mensajes del cliente). */
  @Post('llenar-ia')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseFilters(FiltroDatosFicha)
  llenarConIa(@Req() peticion: PeticionConCabeceras, @Body() cuerpo: unknown): Promise<ResultadoLlenarIa> {
    return this.casos.llenarConIa(peticion.headers, cuerpo);
  }

  /** «Pasar a cliente» con los datos que ya tiene el lead. */
  @Post('pasar-a-cliente')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseFilters(FiltroDatosFicha)
  pasarACliente(@Req() peticion: PeticionConCabeceras, @Body() cuerpo: unknown): Promise<{ resultado: ResultadoPasoACliente; ficha: FichaContacto }> {
    return this.casos.pasarACliente(peticion.headers, cuerpo);
  }

  /** Decisión 2: la etapa en el pipeline estandarizado. */
  @Patch('etapa')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseFilters(FiltroDatosFicha)
  cambiarEtapa(@Req() peticion: PeticionConCabeceras, @Body() cuerpo: unknown): Promise<FichaContacto> {
    return this.casos.cambiarEtapa(peticion.headers, cuerpo);
  }

  /** Registrar una llamada con su resultado (y, con «volver a llamar», la tarea de llamar). */
  @Post('llamada')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseFilters(FiltroDatosFicha)
  registrarLlamada(@Req() peticion: PeticionConCabeceras, @Body() cuerpo: unknown): Promise<FichaContacto> {
    return this.casos.registrarLlamada(peticion.headers, cuerpo);
  }

  /** Una tarea con fecha sobre la persona de la conversación. */
  @Post('tarea')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseFilters(FiltroDatosFicha)
  crearTarea(@Req() peticion: PeticionConCabeceras, @Body() cuerpo: unknown): Promise<FichaContacto> {
    return this.casos.crearTarea(peticion.headers, cuerpo);
  }

  /** Marcar una tarea como hecha (o cancelarla). */
  @Patch('tarea')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseFilters(FiltroDatosFicha)
  cambiarTarea(@Req() peticion: PeticionConCabeceras, @Body() cuerpo: unknown): Promise<FichaContacto> {
    return this.casos.cambiarTarea(peticion.headers, cuerpo);
  }

  /** «Enviar documento»: lo que quien mira puede enviar a esta conversación. */
  @Get('documentos')
  @Publico()
  @Header('Cache-Control', 'no-store')
  @UseFilters(FiltroDatosFicha)
  documentos(@Req() peticion: PeticionConCabeceras, @Query('conversacion') conversacion?: string): Promise<DocumentosParaEnviar> {
    return this.casos.documentosParaEnviar(peticion.headers, conversacion);
  }

  /** «Enviar documento»: el documento a esta conversación, como un enlace que vence. */
  @Post('documentos/:id/enviar')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseFilters(FiltroDatosFicha)
  enviarDocumento(@Req() peticion: PeticionConCabeceras, @Param('id') id: string, @Body() cuerpo: unknown): Promise<EnvioDocumentoVista> {
    return this.casos.enviarDocumento(peticion.headers, id, cuerpo);
  }

  /** Decisión 2: la temperatura fijada a mano (o de vuelta a automática). */
  @Patch('temperatura')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseFilters(FiltroDatosFicha)
  cambiarTemperatura(@Req() peticion: PeticionConCabeceras, @Body() cuerpo: unknown): Promise<FichaContacto> {
    return this.casos.cambiarTemperatura(peticion.headers, cuerpo);
  }
}
