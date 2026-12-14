import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { cambiarEtiquetasConRelectura, cambiarEtiquetasPorDelta, etiquetasDeRespuesta, type CandadoEtiquetas, type OpcionesDelta } from '../comun/contratos';
import { Configuracion } from '../nucleo/configuracion';
import { candadoEtiquetasDelProceso, cerrarCandadoEtiquetas } from './candado-etiquetas';
import {
  ErrorEnvioNoIntentado,
  ErrorProveedorSaturado,
  type MensajeEnviado,
  type MensajeSaliente,
  type ProveedorMensajeria,
  type VariablesPlantilla,
} from './puertos';

/**
 * Variables de una plantilla de WhatsApp (C16a). Desde viven en el
 * puerto (`puertos.ts`); se reexportan aquí para quien ya las importaba de
 * este archivo. Los encabezados multimedia y los botones con parámetro no
 * están soportados.
 */
export type { VariablesPlantilla } from './puertos';

/**
 * Lo que acepta el conector. Desde `variables`, `plantillaIdioma` y
 * `bandeja` están en `MensajeSaliente`: el alias se conserva para quien ya lo
 * usaba.
 */
export type MensajeChatwoot = MensajeSaliente;

/**
 * La plantilla no está en la bandeja o no está APROBADA por Meta, o no se
 * puede armar. Se lanza antes de crear contacto, conversación o
 * mensaje: no quedó nada en Chatwoot. No es `reintentable` (los recordatorios
 * la siguen tratando como antes: un fallo).
 */
export class ErrorPlantillaChatwoot extends ErrorEnvioNoIntentado {}

/** Una plantilla tal como la guarda Chatwoot en `message_templates` (copia de lo que devuelve Meta). */
export interface PlantillaWhatsapp {
  name?: string;
  language?: string;
  status?: string;
  category?: string;
  parameter_format?: string;
  components?: { type?: string; format?: string; text?: string; buttons?: { type?: string; url?: string }[] }[];
}

/** `template_params` del mensaje, con la forma que procesa Chatwoot (`Whatsapp::TemplateProcessorService`). */
export interface ParametrosPlantilla {
  name: string;
  category: string;
  language: string;
  processed_params: { body?: Record<string, string>; header?: Record<string, string> };
}

/** Idiomas preferidos cuando la misma plantilla está aprobada en varios. */
const IDIOMAS_PREFERIDOS = ['es_CO', 'es', 'es_419', 'es_MX', 'es_ES'];

/**
 * Elige la plantilla que Chatwoot va a encontrar: mismo nombre, APROBADA, y
 * su idioma exacto (Chatwoot compara nombre, idioma sin mayúsculas y estado
 * `approved`; v4.17.1 `app/services/whatsapp/template_processor_service.rb:21-27`).
 * Si no la encuentra, Chatwoot envía la plantilla SIN parámetros y Meta la
 * rechaza después: por eso aquí se falla antes, con un error claro.
 *
 * `idioma`: el de la plantilla que guardó el CRM. Con él solo vale
 * esa plantilla en ese idioma, comparado sin mayúsculas como Chatwoot
 * (`template_processor_service.rb:24`); aprobada en otro idioma no cuenta.
 */
export function elegirPlantilla(
  plantillas: readonly PlantillaWhatsapp[],
  nombre: string,
  idioma?: string,
): PlantillaWhatsapp & { name: string; language: string } {
  const delNombre = plantillas.filter(p => p.name === nombre);
  if (delNombre.length === 0) {
    const hay = [...new Set(plantillas.map(p => p.name).filter(Boolean))].join(', ') || 'ninguna';
    throw new ErrorPlantillaChatwoot(
      'plantilla_no_aprobada',
      `La plantilla «${nombre}» no existe en la línea de Chatwoot (hay: ${hay}). Vuelve a leer las plantillas de la línea o corrige el nombre.`,
    );
  }
  const candidatas = idioma ? delNombre.filter(p => (p.language ?? '').toLowerCase() === idioma.toLowerCase()) : delNombre;
  const aprobadas = candidatas.filter(p => (p.status ?? '').toLowerCase() === 'approved' && typeof p.language === 'string' && p.language);
  if (aprobadas.length === 0) {
    const estados = delNombre.map(p => `${p.language ?? '?'}: ${p.status ?? 'sin estado'}`).join(', ');
    const enIdioma = idioma ? ` en «${idioma}»` : '';
    throw new ErrorPlantillaChatwoot('plantilla_no_aprobada', `La plantilla «${nombre}» no está APROBADA por Meta${enIdioma} (${estados}): no se envía.`);
  }
  if (aprobadas.length === 1) return aprobadas[0] as PlantillaWhatsapp & { name: string; language: string };
  for (const preferido of IDIOMAS_PREFERIDOS) {
    const elegida = aprobadas.find(p => p.language === preferido);
    if (elegida) return elegida as PlantillaWhatsapp & { name: string; language: string };
  }
  throw new ErrorPlantillaChatwoot(
    'plantilla_no_enviable',
    `La plantilla «${nombre}» está aprobada en varios idiomas (${aprobadas.map(p => p.language).join(', ')}) y ninguno es español: indicar cuál.`,
  );
}

/** Las variables que pide un texto de plantilla, en orden de aparición y sin repetir (`{{1}}`, `{{nombre}}`). */
export function variablesDelTexto(texto: string | undefined): string[] {
  const vistas: string[] = [];
  for (const m of (texto ?? '').matchAll(/\{\{\s*([^{}\s]+)\s*\}\}/g)) {
    const clave = m[1] ?? '';
    if (clave && !vistas.includes(clave)) vistas.push(clave);
  }
  return vistas;
}

/**
 * `template_params` completo para una plantilla real: su nombre, su idioma y
 * su categoría (no una fija) y `processed_params` con el formato «enhanced»
 * de Chatwoot (`{ body: { '1': … }, header: { '1': … } }`; v4.17.1
 * `template_parameter_converter_service.rb:38-49` y
 * `template_processor_service.rb:43-55,84-97`). Falla si falta una variable,
 * si la plantilla tiene un encabezado multimedia o un botón con parámetro.
 */
export function parametrosDePlantilla(plantilla: PlantillaWhatsapp & { name: string; language: string }, variables: VariablesPlantilla = {}): ParametrosPlantilla {
  const componentes = plantilla.components ?? [];
  const nombrada = (plantilla.parameter_format ?? '').toUpperCase() === 'NAMED';
  const processed: ParametrosPlantilla['processed_params'] = {};
  const rellenar = (seccion: 'body' | 'header', texto: string | undefined) => {
    const pedidas = variablesDelTexto(texto);
    if (pedidas.length === 0) return;
    const dadas = variables[seccion];
    const valores: Record<string, string> = {};
    for (const clave of pedidas) {
      // Una lista solo sirve para una plantilla posicional ({{1}} es el primero); una nombrada pide un objeto.
      const valor = Array.isArray(dadas)
        ? nombrada ? undefined : (dadas as readonly string[])[Number(clave) - 1]
        : (dadas as Readonly<Record<string, string>> | undefined)?.[clave];
      if (valor === undefined || String(valor).trim() === '') {
        throw new ErrorPlantillaChatwoot(
          'plantilla_no_enviable',
          `La plantilla «${plantilla.name}» necesita la variable {{${clave}}} del ${seccion === 'body' ? 'cuerpo' : 'encabezado'} y no se dio.`,
        );
      }
      valores[clave] = String(valor);
    }
    processed[seccion] = valores;
  };
  for (const c of componentes) {
    const tipo = (c.type ?? '').toUpperCase();
    if (tipo === 'HEADER') {
      const formato = (c.format ?? 'TEXT').toUpperCase();
      if (formato !== 'TEXT') {
        throw new ErrorPlantillaChatwoot('plantilla_no_enviable', `La plantilla «${plantilla.name}» tiene un encabezado ${formato}: el CRM aún no envía encabezados multimedia.`);
      }
      rellenar('header', c.text);
    } else if (tipo === 'BODY') {
      rellenar('body', c.text);
    } else if (tipo === 'BUTTONS' && (c.buttons ?? []).some(b => variablesDelTexto(b.url).length > 0)) {
      throw new ErrorPlantillaChatwoot('plantilla_no_enviable', `La plantilla «${plantilla.name}» tiene un botón con parámetro: el CRM aún no lo envía.`);
    }
  }
  return {
    name: plantilla.name,
    category: (plantilla.category ?? '').toUpperCase() || 'UTILITY',
    language: plantilla.language,
    processed_params: processed,
  };
}

/**
 * Falta configuración para enviar (sin `CHATWOOT_TOKEN_ENVIO` o sin
 * `CHATWOOT_INBOX_ID`): no se intentó nada en Chatwoot. `reintentable`: quien
 * envía (recordatorios) no lo da por fallido para siempre, lo reintenta.
 *
 * es un `ErrorEnvioNoIntentado` (`configuracion`), para que una
 * campaña devuelva el envío a pendiente y se detenga en vez de marcar fallidos
 * a todos. El mensaje y `reintentable` no cambian.
 */
export class ErrorConfiguracionMensajeria extends ErrorEnvioNoIntentado {
  readonly reintentable = true;

  constructor(mensaje: string) {
    super('configuracion', mensaje);
  }
}

/** Lo que el CRM lee de una conversación de Chatwoot (`_conversation.json.jbuilder`). */
interface ConversacionChatwoot {
  id: number;
  status: string;
  meta?: { assignee?: { id?: number } | null; assignee_type?: string | null };
}

/** Estado y persona asignada (un agent bot asignado no es una persona). */
function estadoDe(c: ConversacionChatwoot): { id: number; estado: string; asignado: number | null } {
  const persona = c.meta?.assignee && (c.meta.assignee_type ?? 'User') === 'User' ? c.meta.assignee.id ?? null : null;
  return { id: c.id, estado: c.status, asignado: persona };
}

/**
 * Mensajería real contra Chatwoot (ADR-015).
 *
 * Chatwoot es la bandeja de los asesores: el número institucional entra como
 * canal «WhatsApp Cloud» y el CRM habla con él por su API. **Toda la lógica de
 * negocio sigue viviendo aquí**; Chatwoot solo transporta y muestra.
 *
 * Endpoint verificado contra la documentación oficial:
 *
 *   POST /api/v1/accounts/{cuenta}/conversations/{conversacion}/messages
 *   api_access_token: <token>
 *   { content, message_type: 'outgoing', content_type: 'text' }
 *
 * H4: el CRM escribe en las conversaciones con el token del usuario técnico
 * «CRM (automático)» (`CHATWOOT_TOKEN_ENVIO`, rol agente, miembro solo de la
 * bandeja de envío; lo crea `configurar-chatwoot.sh`), nunca con el del
 * administrador (`CHATWOOT_TOKEN`), que queda para la configuración. Así un
 * recordatorio o una campaña no cuentan como la primera respuesta de una
 * persona ni callan al agente. Sin `CHATWOOT_TOKEN_ENVIO`, `enviar`
 * lanza `ErrorConfiguracionMensajeria` (reintentable: el recordatorio no queda
 * «fallido», se intenta en la siguiente pasada) y `disponible()` dice que no.
 *
 * **Sin credenciales no se activa.** Sin `CHATWOOT_URL`, `CHATWOOT_TOKEN` y
 * `CHATWOOT_CUENTA_ID`, `app.module.ts` deja puesto el simulador, de modo que
 * el CRM arranca igual en una máquina de desarrollo sin Chatwoot.
 * `disponible()` (credenciales, token de envío y `/health`) no lo usa hoy
 * ningún caso de uso.
 */
@Injectable()
export class MensajeriaChatwoot implements ProveedorMensajeria {
  readonly nombre = 'chatwoot';
  private readonly log = new Logger('MensajeriaChatwoot');
  /**
   * Candado de etiquetas por conversación (`contratos/src/etiquetas-chatwoot.ts`): el de Redis, compartido con el
   * resto de la plataforma. Las pruebas ponen el suyo.
   */
  candadoEtiquetas: CandadoEtiquetas | null = null;

  constructor(private readonly configuracion: Configuracion) {}

  /**
   * Hay credenciales (también la de envío) **y** Chatwoot responde.
   *
   * Se consulta `/health`, que es lo que el propio runbook usa para dar por
   * bueno el arranque (`{"status":"woot"}`). Un `catch` amplio a propósito:
   * aquí cualquier fallo —DNS, certificado, red— significa lo mismo, que no
   * se puede enviar, y el CRM tiene que seguir funcionando sin la bandeja.
   */
  async disponible(): Promise<boolean> {
    const config = this.configuracion.chatwoot;
    if (!config || !this.tokenEnvio()) return false;
    try {
      const respuesta = await fetch(`${config.url}/health`, {
        signal: AbortSignal.timeout(5_000),
      });
      return respuesta.ok;
    } catch {
      return false;
    }
  }

  /**
   * Envía un aviso a un cliente por Chatwoot.
   *
   * `destinatario` es el **teléfono** (E.164). Hasta este método
   * esperaba el id de la conversación mientras los recordatorios le pasaban el
   * teléfono: con Chatwoot conectado habrían fallado todos. Ahora resuelve:
   *
   *  0. si va con plantilla, la busca en la bandeja (aprobada, su idioma y su
   *     categoría) y arma sus parámetros ANTES de tocar nada (C16a);
   *  1. el contacto por teléfono, o lo crea;
   *  2. su conversación activa en el inbox, o abre una;
   *  3. con `conversacion` `abrir` (por defecto): la deja **abierta** y
   *     asignada al equipo indicado (Recepción): la respuesta del cliente
   *     («sí, confirmo») es para una persona, y en `pending` la contestaría el
   *     bot. Con `como_esta` (campañas y confirmación al agendar, decisiones
   * del equipo «La IA» y «Sigue con la IA») no la
   *     abre ni la asigna: ver {@link MensajeriaChatwoot.conversacion};
   *  4. suma la etiqueta sin pisar las que ya tenga (H7);
   *  5. envía.
   *
   * **Escribir no saca la conversación del bot** (medido en el código de la
   * imagen v4.17.1-ce de vps2, en solo lectura): al crear el
   * mensaje, `execute_after_create_commit_callbacks` (`app/models/message.rb:325-333`)
   * llama a `mark_pending_conversation_as_open_for_human_response`
   * (l.413-419), que no hace nada porque `captain_pending_conversation?`
   * devuelve `false` (l.421-423; la imagen CE no trae `/app/enterprise`), y
   * `reopen_conversation` (l.404-411) solo actúa con mensajes entrantes. Ni
   * `Messages::MessageBuilder#perform` ni `conversations/messages_controller#create`
   * tocan el estado o la asignación; la autoasignación solo corre cuando la
   * conversación pasa a `open` (`app/models/concerns/auto_assignment_handler.rb:26`),
   * y la cuenta no tiene reglas de automatización (`automation_rules`: 0 filas).
   * Lo que quita el bot es `toggle_status` a `open` hecho por una persona
   * (`conversations_controller.rb:92` → `handle_human_open`, l.178-184).
   *
   * Todo con el token del usuario técnico de envío (H4).
   *
   * `mensaje.bandeja` cambia la bandeja (las campañas salen por la
   * de la línea, `CRM_ENVIO_CAMPANAS_BANDEJA`; el usuario técnico de envío
   * tiene que ser miembro de ella) y `mensaje.plantillaIdioma` fija el idioma
   * de la plantilla. Sin ellos, todo es como antes.
   *
   * Devuelve el id del mensaje en Chatwoot, que guarda el CRM como prueba, y
   * la conversación. Ojo: Chatwoot crea el mensaje y lo manda a WhatsApp
   * después, en un trabajo aparte (v4.17.1 `app/models/message.rb:398-401`,
   * `SendReplyJob`); si Meta lo rechaza, Chatwoot lo marca `failed` en la
   * conversación (`app/services/whatsapp/providers/base_service.rb:44-55`,
   * `handle_error`). «Enviado» aquí es «Chatwoot lo aceptó», no «le llegó».
   */
  async enviar(mensaje: MensajeChatwoot): Promise<MensajeEnviado> {
    const config = this.configuracion.chatwoot;
    if (!config) throw new ErrorConfiguracionMensajeria('Chatwoot no está conectado al CRM: no se envió el mensaje.');
    const token = this.tokenEnvio();
    if (!token) {
      throw new ErrorConfiguracionMensajeria(
        'Falta el usuario con el que el CRM escribe en Chatwoot: no se envió el mensaje.',
      );
    }
    const bandeja = mensaje.bandeja ?? config.inboxId;
    if (!bandeja) throw new ErrorConfiguracionMensajeria('Falta la línea de WhatsApp por la que sale el mensaje: no se envió.');
    // Solo se valida la bandeja que pide el mensaje (campañas); CHATWOOT_INBOX_ID sigue como antes.
    if (mensaje.bandeja !== undefined && !/^\d+$/.test(mensaje.bandeja)) {
      throw new ErrorConfiguracionMensajeria(`La línea «${mensaje.bandeja}» no existe en Chatwoot: no se envió el mensaje.`);
    }
    if (!/^\+\d{8,15}$/.test(mensaje.destinatario)) {
      throw new Error('El destinatario debe ser un teléfono en E.164 (+57…).');
    }
    // Campañas y confirmación al agendar: la conversación se queda con quien la tenga (la IA, si está en pending).
    const comoEsta = mensaje.conversacion === 'como_esta';
    if (comoEsta && mensaje.equipo) {
      throw new ErrorConfiguracionMensajeria('Este mensaje no puede pasar la conversación a un equipo: no se envió.');
    }

    // Fuera de la ventana de 24 h de Meta solo se puede escribir con plantilla
    // aprobada; Chatwoot la reenvía a la Cloud API. Se valida antes de crear
    // contacto o conversación: una plantilla que no existe no deja rastro.
    const plantilla = mensaje.plantilla
      ? await this.plantilla(token, bandeja, mensaje.plantilla, mensaje.variables, mensaje.plantillaIdioma)
      : null;

    const contacto = await this.contacto(token, mensaje.destinatario, mensaje.nombre);
    const { id: conversacion, estado, asignado } = await this.conversacion(token, contacto, bandeja, comoEsta ? 'como_esta' : 'abrir');
    const equipo = !comoEsta && mensaje.equipo === 'recepcion' ? config.equipoRecepcionId : null;
    if (equipo) await this.llamar(token, 'POST', `/conversations/${conversacion}/assignments`, { team_id: Number(equipo) });
    if (!comoEsta && estado !== 'open') {
      await this.llamar(token, 'POST', `/conversations/${conversacion}/toggle_status`, { status: 'open' });
      // H4: al abrirla un usuario con rol agente, Chatwoot se la asigna a él
      // (v4.17.1 conversations_controller.rb:92 y :180-186, handle_human_open): el
      // usuario técnico quedaría como «asesora» de la conversación. Se devuelve a
      // quien la tenía, o a nadie (`assignee_id: null` desasigna,
      // assignments_controller.rb:4-5 y assignment_service.rb:16-27). Ya abierta,
      // no se vuelve a abrir: así no se toca su asignación.
      await this.llamar(token, 'POST', `/conversations/${conversacion}/assignments`, { assignee_id: asignado });
    } else if (equipo && asignado !== null) {
      // Pasar la conversación a un equipo le quita la asesora si no es de ese equipo (v4.17.1 assignment_handler.rb,
      // ensure_assignee_is_from_team): se le devuelve. Un envío del CRM no le quita la conversación a nadie.
      await this.llamar(token, 'POST', `/conversations/${conversacion}/assignments`, { assignee_id: asignado });
    }
    if (mensaje.etiqueta) {
      // Una etiqueta que no se puede poner no impide el aviso al cliente: queda en el log.
      await this.sumarEtiqueta(token, conversacion, mensaje.etiqueta).catch(error =>
        this.log.warn(`No se pudo poner la etiqueta «${mensaje.etiqueta}» en la conversación ${conversacion}: ${String(error).slice(0, 200)}`),
      );
    }

    const cuerpo: Record<string, unknown> = {
      content: mensaje.texto,
      message_type: 'outgoing',
      content_type: 'text',
      // Nunca privado: una nota privada no le llega al cliente.
      private: false,
    };
    if (plantilla) cuerpo['template_params'] = plantilla;
    const enviado = await this.llamar<{ id?: number | string }>(token, 'POST', `/conversations/${conversacion}/messages`, cuerpo);
    if (enviado.id === undefined || enviado.id === null) {
      throw new Error('Chatwoot aceptó el envío pero no devolvió id de mensaje.');
    }
    return { idExterno: String(enviado.id), estado: 'enviado', conversacionId: String(conversacion) };
  }

  /**
   * C16a: la plantilla real de la bandeja (`GET /inboxes/:id`, que trae
   * `message_templates` en las bandejas de WhatsApp; v4.17.1
   * `app/views/api/v1/models/_inbox.json.jbuilder:143-146`) y sus parámetros.
   *
   * todo fallo de este paso es `ErrorPlantillaChatwoot` (no se
   * escribió nada en Chatwoot): si la bandeja no responde, `configuracion`.
   */
  private async plantilla(
    token: string,
    inboxId: string,
    nombre: string,
    variables: VariablesPlantilla | undefined,
    idioma?: string,
  ): Promise<ParametrosPlantilla> {
    let bandeja: { message_templates?: unknown };
    try {
      bandeja = await this.llamar<{ message_templates?: unknown }>(token, 'GET', `/inboxes/${inboxId}`);
    } catch (error) {
      // un 429 al leer la bandeja es «espera», no configuración.
      if (error instanceof ErrorProveedorSaturado) throw error;
      throw new ErrorPlantillaChatwoot(
        'configuracion',
        `No pudimos leer las plantillas de la línea ${inboxId}: puede que el CRM no tenga permiso en esa línea.`,
      );
    }
    if (!Array.isArray(bandeja.message_templates)) {
      throw new ErrorPlantillaChatwoot(
        'plantilla_no_enviable',
        `La línea ${inboxId} no es una línea oficial de WhatsApp: no tiene plantillas y no se puede enviar «${nombre}».`,
      );
    }
    return parametrosDePlantilla(elegirPlantilla(bandeja.message_templates as PlantillaWhatsapp[], nombre, idioma), variables);
  }

  /** El token del usuario técnico de envío (H4), o `null`. */
  private tokenEnvio(): string | null {
    const config = this.configuracion.chatwoot as ({ tokenEnvio?: string | null } & object) | null;
    const valor = (config?.tokenEnvio ?? process.env.CHATWOOT_TOKEN_ENVIO ?? '').trim();
    return valor || null;
  }

  private async contacto(token: string, telefono: string, nombre: string | undefined): Promise<number> {
    const busqueda = await this.llamar<{ payload?: Array<{ id: number; phone_number?: string | null }> }>(
      token,
      'GET',
      `/contacts/search?q=${encodeURIComponent(telefono)}`,
    );
    // La búsqueda de Chatwoot es por coincidencia parcial: se exige el teléfono exacto.
    const existente = (busqueda.payload ?? []).find(c => c.phone_number === telefono);
    if (existente) return existente.id;
    const creado = await this.llamar<{ payload?: { contact?: { id: number } } }>(token, 'POST', '/contacts', {
      name: (nombre ?? '').trim() || telefono,
      phone_number: telefono,
    });
    const id = creado.payload?.contact?.id;
    if (!id) throw new Error('Chatwoot no devolvió el id del contacto creado.');
    return id;
  }

  /**
   * La conversación activa del contacto en el inbox (con su estado y la
   * persona asignada, `meta.assignee`), o una nueva.
   *
   * La nueva se pide `open` con `abrir`; con `como_esta` se pide sin estado,
   * y Chatwoot la crea como cualquier conversación de la bandeja: en una
   * bandeja con el bot activo, `pending` y con el bot asignado
   * (`conversation.rb:313-331`, `determine_conversation_status` y
   * `set_active_bot_conversation`); en una sin bot, abierta.
   */
  private async conversacion(
    token: string,
    contacto: number,
    inboxId: string,
    modo: 'abrir' | 'como_esta',
  ): Promise<{ id: number; estado: string; asignado: number | null }> {
    const lista = await this.llamar<{ payload?: Array<ConversacionChatwoot & { inbox_id: number; last_activity_at?: number }> }>(
      token,
      'GET',
      `/contacts/${contacto}/conversations`,
    );
    const activa = (lista.payload ?? [])
      .filter(c => String(c.inbox_id) === inboxId && c.status !== 'resolved')
      .sort((a, b) => (b.last_activity_at ?? 0) - (a.last_activity_at ?? 0))[0];
    if (activa) return estadoDe(activa);
    const enlace = await this.llamar<{ source_id?: string }>(token, 'POST', `/contacts/${contacto}/contact_inboxes`, {
      inbox_id: Number(inboxId),
    });
    if (!enlace.source_id) throw new Error('Chatwoot no devolvió el source_id del contacto en el inbox.');
    // En una bandeja con el bot activo, Chatwoot ignora el `status` pedido y la crea en «pending»
    // con el agent bot asignado (v4.17.1 conversation.rb:138 y :318-325, determine_conversation_status):
    // se trata como una existente, con lo que devuelve (la misma vista que GET, create.json.jbuilder).
    const nueva = await this.llamar<Partial<ConversacionChatwoot>>(token, 'POST', '/conversations', {
      source_id: enlace.source_id,
      inbox_id: Number(inboxId),
      contact_id: contacto,
      ...(modo === 'abrir' ? { status: 'open' } : {}),
    });
    if (!nueva.id) throw new Error('Chatwoot no devolvió el id de la conversación creada.');
    return estadoDe({ id: nueva.id, status: nueva.status ?? 'desconocido', meta: nueva.meta });
  }

  /**
   * H7: Chatwoot reemplaza la lista de etiquetas entera y otros procesos (el agente, las reglas del pipeline)
   * etiquetan la misma conversación. Dentro del candado por conversación que comparten todos: leer, sumar, escribir,
   * releer; si no quedó, un reintento (`cambiarEtiquetasConRelectura`). Si la lectura falla, no se escribe.
   */
  private sumarEtiqueta(token: string, conversacion: number, etiqueta: string): Promise<void> {
    const candado = this.candadoEtiquetas ?? candadoEtiquetasDelProceso(this.configuracion.chatwoot?.cuentaId ?? '');
    return candado.en(conversacion, async () => {
      await cambiarEtiquetasConRelectura(
        async () => etiquetasDeRespuesta(await this.llamar(token, 'GET', `/conversations/${conversacion}/labels`)),
        async lista => {
          await this.llamar(token, 'POST', `/conversations/${conversacion}/labels`, { labels: lista });
        },
        [],
        [etiqueta],
      );
    });
  }

  private async llamar<T = unknown>(token: string, metodo: 'GET' | 'POST', ruta: string, cuerpo?: unknown): Promise<T> {
    const config = this.configuracion.chatwoot;
    if (!config) throw new Error('Chatwoot no está configurado.');
    const respuesta = await fetch(`${config.url}/api/v1/accounts/${config.cuentaId}${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', api_access_token: token },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(15_000),
    });
    if (respuesta.status === 429) {
      // Chatwoot pide esperar (rack-attack o su propio límite). La petición entera se rechazó: el mensaje no se
      // creó. `Retry-After` en segundos, si viene.
      const segundos = Number(respuesta.headers.get('retry-after') ?? '');
      throw new ErrorProveedorSaturado(
        `Chatwoot pidió esperar (429) en ${metodo} ${ruta.split('?')[0]}.`,
        Number.isFinite(segundos) && segundos > 0 ? Math.min(segundos, 600) * 1000 : null,
      );
    }
    if (!respuesta.ok) {
      // El cuerpo explica qué rechazó Chatwoot o Meta (plantilla, ventana,
      // número bloqueado); sin él, el fallo parece de red.
      const detalle = await respuesta.text().catch(() => '');
      throw new Error(`Chatwoot rechazó ${metodo} ${ruta.split('?')[0]} (${respuesta.status}): ${detalle.slice(0, 300)}`);
    }
    return (await respuesta.json().catch(() => ({}))) as T;
  }
}

/**
 * Lo que el CRM usa de `GET /agents` (v4.17.1
 * `app/views/api/v1/models/_agent.json.jbuilder`). **Sin correo:** Chatwoot lo
 * devuelve, pero aquí no entra; lo que no se guarda no se filtra al panel.
 */
export interface AgenteChatwoot {
  id: number;
  nombre: string;
  /** `administrator` o `agent`. */
  rol: string;
  /**
   * `availability_status`: con `auto_offline=false` es la columna
   * `availability`; con `true` depende de que tenga Chatwoot abierto
   * (`availability_statusable.rb:23-29`).
   */
  disponibilidad: string | null;
  autoOffline: boolean | null;
  /**
   * Cuenta técnica: «CRM (automático)», «Agente IA
   * (lectura)», «Sistema · …». Lo es si su id está en
   * `CHATWOOT_USUARIOS_TECNICOS` o si su correo termina en `.invalid`, que es
   * como las crea `configurar-chatwoot.sh` (ops/compose/prod/README.md:100-103).
   * Se marca aquí, antes de descartar el correo. Nunca se vincula ni se toca:
   * en línea, entraría en la rueda y recibiría conversaciones que nadie lee.
   */
  tecnico: boolean;
  /**
   * F5: el correo en minúsculas, SOLO para sugerir el vínculo con el usuario del CRM del mismo correo
   * («Asesoras en Chatwoot»). No sale del backend.
   */
  correo?: string | null;
}

/** Ids de `CHATWOOT_USUARIOS_TECNICOS` (la misma lista que lee `sincronizador-chatwoot.ts`). */
export function idsTecnicosChatwoot(entorno: NodeJS.ProcessEnv = process.env): Set<number> {
  const ids = new Set<number>();
  for (const parte of (entorno.CHATWOOT_USUARIOS_TECNICOS ?? '').split(',')) {
    const n = Number(parte.trim());
    if (Number.isInteger(n) && n > 0) ids.add(n);
  }
  return ids;
}

/** Chatwoot respondió con error (o no respondió: `estado` null). El mensaje no lleva el cuerpo. */
export class ErrorChatwootAdministracion extends Error {
  constructor(
    readonly estado: number | null,
    mensaje: string,
  ) {
    super(mensaje);
  }
}

/**
 * Administración de Chatwoot desde el CRM.
 *
 * Usa `CHATWOOT_TOKEN`, el del administrador (desde la Fase A, el técnico
 * «Sistema · CRM administración»), y no el de envío, por dos razones medidas
 * en el código de v4.17.1:
 *
 *  - `PATCH /agents/:id` exige administrador (`user_policy.rb:10-12`).
 *  - Las etiquetas van por `bulk_actions`, cuyo trabajo solo toca las
 *    conversaciones que ve quien llama: todas para un administrador, las de
 *    sus bandejas para un agente (`permission_filter_service.rb:12,19-23`). El
 *    de envío solo es miembro de `CHATWOOT_INBOX_ID` (ops/compose/prod/README.md:106),
 *    que no tiene por qué ser la bandeja de producción (4): con él, el trabajo
 *    no encontraría la conversación y no haría nada, sin error.
 *
 * Nada de esto envía mensajes a un cliente: cambiar etiquetas deja en la
 * conversación un mensaje de actividad (tipo 2,
 * `label_activity_message_handler.rb:14-18`), que no cuenta como respuesta de
 * nadie ni calla al agente.
 */
@Injectable()
export class AdministracionChatwoot implements OnModuleDestroy {
  constructor(@Inject(Configuracion) private readonly configuracion: Configuracion) {}

  /** Hay URL, token de administración y cuenta. */
  configurada(): boolean {
    return this.configuracion.chatwoot !== null;
  }

  /** Personas de la cuenta de Chatwoot, sin correo (con la marca `tecnico`, que sale del correo y de la lista). */
  async agentes(): Promise<AgenteChatwoot[]> {
    const lista = await this.llamar<unknown>('GET', '/agents');
    if (!Array.isArray(lista)) throw new ErrorChatwootAdministracion(null, 'Chatwoot devolvió una lista de agentes que el CRM no entiende.');
    const tecnicos = idsTecnicosChatwoot();
    return lista
      .filter((a): a is Record<string, unknown> => typeof a === 'object' && a !== null && Number.isInteger(Number((a as Record<string, unknown>)['id'])))
      .map(a => ({
        id: Number(a['id']),
        nombre: String(a['available_name'] ?? a['name'] ?? '').trim() || `Usuario ${String(a['id'])}`,
        rol: String(a['role'] ?? ''),
        disponibilidad: typeof a['availability_status'] === 'string' ? a['availability_status'] : null,
        autoOffline: typeof a['auto_offline'] === 'boolean' ? a['auto_offline'] : null,
        tecnico: tecnicos.has(Number(a['id'])) || String(a['email'] ?? '').trim().toLowerCase().endsWith('.invalid'),
        correo: String(a['email'] ?? '').trim().toLowerCase() || null,
      }));
  }

  /**
   * Quita y pone etiquetas sin tocar las demás, aunque otro proceso etiquete la misma conversación a la vez (A14).
   *
   * Chatwoot no tiene un «agregar» atómico: `POST /conversations/:id/labels` reemplaza la lista entera y
   * `POST /bulk_actions` (`labels: { add, remove }`) lo aplica después un trabajo que reescribe la lista con la que
   * cargó (`bulk_actions_job.rb`): dos de esos trabajos a la vez se pisan (una regla del pipeline y una acción de
   * etapa, con un segundo de diferencia, dejaron una sola etiqueta). Por eso, dentro del candado por conversación que
   * comparten la API, el worker y el agente (`contratos/src/etiquetas-chatwoot.ts`): leer; si ya está, nada; si no,
   * pedir a `bulk_actions` solo lo que falta (sin `remove` si no hay que quitar nada: un `remove` vacío también
   * reescribe la lista) y releer hasta verlo hecho antes de soltar el candado. Así lo que pone a la vez alguien que no
   * pasa por el candado (la macro «Apagar IA», una persona) lo sigue respetando el delta, y dos pedidos de la
   * plataforma nunca corren a la vez en Chatwoot. Si no se ve hecho a tiempo, error reintentable.
   *
   * Medido en v4.17.1 (cw-src): `POST /api/v1/accounts/:id/bulk_actions` (config/routes.rb:47-57) deja pasar `type`,
   * `ids` y `labels: { add: [], remove: [] }` (bulk_actions_controller.rb:62-67), encola `BulkActionsJob` y responde 200
   * sin cuerpo. El trabajo busca por `display_id` y, con el administrador, ve todas (permission_filter_service.rb:12).
   */
  async cambiarEtiquetas(conversacionId: number, quitar: readonly string[], poner: readonly string[]): Promise<void> {
    await this.candado().en(conversacionId, async () => {
      await cambiarEtiquetasPorDelta(
        async () => etiquetasDeRespuesta(await this.llamar<unknown>('GET', `/conversations/${conversacionId}/labels`)),
        async (quitarAhora, ponerAhora) => {
          await this.llamar('POST', '/bulk_actions', {
            type: 'Conversation',
            ids: [conversacionId],
            labels: { add: ponerAhora, ...(quitarAhora.length > 0 ? { remove: quitarAhora } : {}) },
          });
        },
        quitar,
        poner,
        this.esperaEtiquetas,
      );
    });
  }

  /** Cuánto se espera a ver aplicado un cambio de etiquetas (las pruebas lo acortan). */
  esperaEtiquetas: OpcionesDelta = {};

  /** Candado de etiquetas por conversación: el compartido del proceso, o el que pongan las pruebas. */
  candadoEtiquetas: CandadoEtiquetas | null = null;

  private candado(): CandadoEtiquetas {
    return this.candadoEtiquetas ?? candadoEtiquetasDelProceso(this.configuracion.chatwoot?.cuentaId ?? '');
  }

  /** Al apagar el proceso, cierra el cliente de Redis del candado. */
  async onModuleDestroy(): Promise<void> {
    await cerrarCandadoEtiquetas();
  }

  /**
   * Fija o quita la prioridad de una conversación (R-15 y plan 5.1 del informe del negocio, «alerta prioritaria»;
   * la usa la vigilancia de traspasos). `POST /conversations/:id/toggle_priority { priority }`. Medido en v4.17.1 de
   * producción, en solo lectura: la ruta es `post:toggle_priority` (config/routes.rb:185); el
   * controlador llama a `@conversation.toggle_priority(params[:priority])` y responde `head :ok`
   * (conversations_controller.rb:101-104); el modelo guarda `priority.presence` (conversation.rb:178-181), así que
   * `null` o vacío la quitan; el enum es `low|medium|high|urgent` (conversation.rb:86). Es síncrono. Con el
   * administrador ve todas (`conversation_policy.rb:10-11`). Si la prioridad cambia deja un mensaje de actividad
   * (tipo 2, sin `content_attributes`; priority_activity_message_handler.rb), que no es respuesta de nadie; no envía
   * nada al cliente.
   */
  async cambiarPrioridad(conversacionId: number, prioridad: 'urgent' | null): Promise<void> {
    await this.llamar('POST', `/conversations/${conversacionId}/toggle_priority`, { priority: prioridad });
  }

  /**
   * Pone atributos de una conversación SIN tocar los demás: `POST /conversations/:id/custom_attributes` con
   * `merge: true` (`ConversationCustomAttributesConcern#custom_attributes` de v4.17.1, leído en producción el
   * con `merge`, solo cambian las claves enviadas). Lo usa el alta desde Chatwoot
   * (`interno/alta-desde-chatwoot.ts`, decisión 3) para `ficha_crm`, el mismo enlace que pone el agente
   * (`agente-ia/src/turnos/decidir.ts`, `atributosConversacion`). No envía nada a nadie ni deja mensaje de actividad.
   */
  /**
   * (asignar desde el CRM): asigna la conversación a un usuario de Chatwoot, o a nadie con `null`
   * (`POST /conversations/:id/assignments` con `assignee_id`; `assignments_controller.rb:4-5` y
   * `assignment_service.rb:16-27` de v4.17.1, el mismo camino que usa el envío para devolverla a quien la tenía). No
   * envía nada al cliente.
   */
  async asignarConversacion(conversacionId: number, usuarioChatwootId: number | null): Promise<void> {
    await this.llamar('POST', `/conversations/${conversacionId}/assignments`, { assignee_id: usuarioChatwootId });
  }

  /**
   * La persona del equipo que tiene la conversación AHORA (`GET /conversations/:id`, `meta.assignee`), o `null` si no
   * tiene o la tiene el Agent Bot. La leen los repartos automáticos del CRM justo antes de asignar: una conversación con
   * asesora no se le quita a nadie sin que lo decida una persona.
   */
  async asesoraActual(conversacionId: number): Promise<{ id: number; nombre: string } | null> {
    const c = await this.llamar<Record<string, unknown>>('GET', `/conversations/${conversacionId}`);
    const meta = c && typeof c === 'object' && c['meta'] && typeof c['meta'] === 'object' ? (c['meta'] as Record<string, unknown>) : {};
    const a = meta['assignee'] && typeof meta['assignee'] === 'object' ? (meta['assignee'] as Record<string, unknown>) : null;
    if (!a || meta['assignee_type'] === 'AgentBot') return null;
    const id = Number(a['id']);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    return { id, nombre: String(a['available_name'] ?? a['name'] ?? '').trim() || `Usuario ${id}` };
  }

  /**
   * pone nombre a un contacto de Instagram o Facebook que Chatwoot dejó sin nombre (o con el de relleno),
   * `PATCH /contacts/:id` (`contacts_controller.rb#update`). Solo el nombre; no toca nada más.
   */
  async renombrarContacto(contactoId: number, nombre: string): Promise<void> {
    await this.llamar('PATCH', `/contacts/${contactoId}`, { name: nombre.slice(0, 120) });
  }

  /**
   * Contactos que coinciden con `q` (`GET /contacts/search`: nombre, correo, teléfono o identificador). Solo el id, el
   * teléfono y el correo, para que quien llama compare exacto; nada sale del backend.
   */
  async buscarContactos(q: string): Promise<{ id: number; telefono: string | null; correo: string | null }[]> {
    const respuesta = await this.llamar<{ payload?: unknown } | unknown[]>('GET', `/contacts/search?q=${encodeURIComponent(q)}`);
    const lista = Array.isArray(respuesta) ? respuesta : Array.isArray((respuesta as { payload?: unknown }).payload) ? ((respuesta as { payload: unknown[] }).payload) : [];
    return lista
      .filter((c): c is Record<string, unknown> => typeof c === 'object' && c !== null && Number.isSafeInteger(Number((c as Record<string, unknown>)['id'])))
      .map(c => ({
        id: Number(c['id']),
        telefono: typeof c['phone_number'] === 'string' && c['phone_number'] ? c['phone_number'] : null,
        correo: typeof c['email'] === 'string' && c['email'] ? c['email'].toLowerCase() : null,
      }));
  }

  /**
   * Borra un contacto (`DELETE /contacts/:id`, solo administrador): Chatwoot borra con él sus conversaciones, mensajes,
   * adjuntos y notas, en segundo plano. Un contacto que ya no existe (404) cuenta como borrado.
   */
  async borrarContacto(contactoId: number): Promise<void> {
    try {
      await this.llamar('DELETE', `/contacts/${contactoId}`);
    } catch (error) {
      if (error instanceof ErrorChatwootAdministracion && error.estado === 404) return;
      throw error;
    }
  }

  /** Quita del contacto el nombre, el teléfono y el correo (`PATCH /contacts/:id`). Lo que se hace si no se pudo borrar. */
  async vaciarContacto(contactoId: number, nombre: string): Promise<void> {
    await this.llamar('PATCH', `/contacts/${contactoId}`, { name: nombre.slice(0, 120), phone_number: '', email: '' });
  }

  async ponerAtributosConversacion(conversacionId: number, atributos: Record<string, string>): Promise<void> {
    await this.llamar('POST', `/conversations/${conversacionId}/custom_attributes`, { custom_attributes: atributos, merge: true });
  }

  //**** Catálogo de etiquetas ****//
  //
  // Leído en el código de v4.17.1 de producción (mismas sumas md5 que el clon local para estos archivos):
  // `labels_controller.rb` (index, create, destroy) y `label_policy.rb` (crear y borrar: solo administrador, por eso va
  // con este token). Borrar una etiqueta encola `Labels::RemoveAssociationsJob` → `Labels::DestroyService`, que se la
  // quita a TODAS las conversaciones y contactos con `update_column` (sin callbacks: no deja mensaje de actividad ni
  // dispara webhooks de conversación). No se puede deshacer desde Chatwoot.

  /** `GET /labels` (`labels/index.json.jbuilder`: `payload` con id, title, description, color, show_on_sidebar). */
  async etiquetas(): Promise<EtiquetaChatwoot[]> {
    const respuesta = await this.llamar<{ payload?: unknown }>('GET', '/labels');
    if (!Array.isArray(respuesta.payload)) throw new ErrorChatwootAdministracion(null, 'Chatwoot devolvió una lista de etiquetas que el CRM no entiende.');
    return respuesta.payload.filter(esObjeto).map(etiquetaDe).filter((e): e is EtiquetaChatwoot => e !== null);
  }

  /**
   * `POST /labels`. Sin raíz, como `configurar-chatwoot.sh`: Rails lo envuelve en `label`
   * (`wrap_parameters`) y el controlador deja pasar title, description, color y show_on_sidebar. Chatwoot pasa el
   * título a minúsculas y responde 422 si ya existe (`label.rb`, unicidad por cuenta).
   */
  async crearEtiqueta(datos: { titulo: string; color: string; descripcion: string }): Promise<EtiquetaChatwoot> {
    const creada = await this.llamar<unknown>('POST', '/labels', {
      title: datos.titulo,
      description: datos.descripcion,
      color: datos.color,
      show_on_sidebar: true,
    });
    const etiqueta = esObjeto(creada) ? etiquetaDe(creada) : null;
    if (!etiqueta) throw new ErrorChatwootAdministracion(null, 'Chatwoot creó la etiqueta pero devolvió algo que el CRM no entiende.');
    return etiqueta;
  }

  /**
   * `PATCH /labels/:id` con la descripción y el color (lo mismo que deja pasar al crear). El título no cambia: lo
   * usan por su nombre las reglas del CRM, las carpetas y el agente.
   */
  async actualizarEtiqueta(id: number, datos: { color: string; descripcion: string }): Promise<EtiquetaChatwoot> {
    const hecha = await this.llamar<unknown>('PATCH', `/labels/${id}`, { description: datos.descripcion, color: datos.color });
    const etiqueta = esObjeto(hecha) ? etiquetaDe(hecha) : null;
    if (!etiqueta) throw new ErrorChatwootAdministracion(null, 'Chatwoot guardó la etiqueta pero devolvió algo que el CRM no entiende.');
    return etiqueta;
  }

  /**
   * Respuestas predefinidas de la cuenta (las que se insertan con «/» y el código): `GET /canned_responses`, una lista
   * con id, short_code y content. Son de toda la cuenta; el código es único por cuenta.
   */
  async respuestasPredefinidas(): Promise<RespuestaPredefinidaChatwoot[]> {
    const lista = await this.llamar<unknown>('GET', '/canned_responses');
    if (!Array.isArray(lista)) throw new ErrorChatwootAdministracion(null, 'Chatwoot devolvió una lista de respuestas predefinidas que el CRM no entiende.');
    return lista.filter(esObjeto).map(respuestaPredefinidaDe).filter((r): r is RespuestaPredefinidaChatwoot => r !== null);
  }

  /** `POST /canned_responses` con `{ canned_response: { short_code, content } }`. 422 si el código ya existe. */
  async crearRespuestaPredefinida(codigo: string, contenido: string): Promise<RespuestaPredefinidaChatwoot> {
    const creada = await this.llamar<unknown>('POST', '/canned_responses', { canned_response: { short_code: codigo, content: contenido } });
    const r = esObjeto(creada) ? respuestaPredefinidaDe(creada) : null;
    if (!r) throw new ErrorChatwootAdministracion(null, 'Chatwoot creó la respuesta predefinida pero devolvió algo que el CRM no entiende.');
    return r;
  }

  /** `PATCH /canned_responses/:id`: el código y el texto. */
  async actualizarRespuestaPredefinida(id: number, codigo: string, contenido: string): Promise<void> {
    await this.llamar('PATCH', `/canned_responses/${id}`, { canned_response: { short_code: codigo, content: contenido } });
  }

  /** `DELETE /canned_responses/:id`. */
  async eliminarRespuestaPredefinida(id: number): Promise<void> {
    await this.llamar('DELETE', `/canned_responses/${id}`);
  }

  /** `DELETE /labels/:id` (`head :ok`). Ver arriba: Chatwoot se la quita a todas las conversaciones y contactos. */
  async eliminarEtiqueta(id: number): Promise<void> {
    await this.llamar('DELETE', `/labels/${id}`);
  }

  /**
   * `GET /macros`: las globales y las personales de la cuenta técnica (`Macro.with_visibility`, macro.rb). Las
   * personales de las demás personas no salen por la API. **Sin `created_by`/`updated_by`**: traen el correo.
   */
  async macros(): Promise<MacroChatwoot[]> {
    const respuesta = await this.llamar<{ payload?: unknown }>('GET', '/macros');
    if (!Array.isArray(respuesta.payload)) throw new ErrorChatwootAdministracion(null, 'Chatwoot devolvió una lista de macros que el CRM no entiende.');
    return respuesta.payload.filter(esObjeto).map(m => ({
      id: Number(m['id']),
      nombre: String(m['name'] ?? ''),
      visibilidad: String(m['visibility'] ?? ''),
      acciones: accionesDe(m['actions']),
    }));
  }

  /** `GET /automation_rules` (solo administrador, `automation_rule_policy.rb`): todas las de la cuenta. */
  async automatizaciones(): Promise<AutomatizacionChatwoot[]> {
    const respuesta = await this.llamar<{ payload?: unknown }>('GET', '/automation_rules');
    if (!Array.isArray(respuesta.payload)) throw new ErrorChatwootAdministracion(null, 'Chatwoot devolvió una lista de automatizaciones que el CRM no entiende.');
    return respuesta.payload.filter(esObjeto).map(a => ({
      id: Number(a['id']),
      nombre: String(a['name'] ?? ''),
      activa: a['active'] === true,
      evento: String(a['event_name'] ?? ''),
      condiciones: condicionesDe(a['conditions']),
      acciones: accionesDe(a['actions']),
    }));
  }

  /**
   * `GET /custom_filters?filter_type=conversation`: SOLO las carpetas de la cuenta técnica. Una carpeta es de un
   * usuario y la API lista las de quien llama (`custom_filters_controller.rb:29-33`); las de cada persona las crea
   * `ops/compose/prod/chatwoot/vistas-guardadas.sh` por `rails runner`.
   */
  async carpetas(): Promise<CarpetaChatwoot[]> {
    const respuesta = await this.llamar<unknown>('GET', '/custom_filters?filter_type=conversation');
    if (!Array.isArray(respuesta)) throw new ErrorChatwootAdministracion(null, 'Chatwoot devolvió una lista de carpetas que el CRM no entiende.');
    return respuesta.filter(esObjeto).map(c => {
      const consulta = esObjeto(c['query']) ? c['query']['payload'] : null;
      return { id: Number(c['id']), nombre: String(c['name'] ?? ''), condiciones: condicionesDe(consulta) };
    });
  }

  /**
   * Cuántas conversaciones llevan la etiqueta, en cualquier estado: `GET /conversations/meta?status=all&labels[]=…`
   * (`conversation_finder.rb`: `filter_by_labels` con `tagged_with(any: true)`; con el administrador ve todas).
   */
  async contarConversacionesConEtiqueta(titulo: string): Promise<number> {
    const respuesta = await this.llamar<{ meta?: { all_count?: unknown } }>(
      'GET',
      `/conversations/meta?status=all&labels[]=${encodeURIComponent(titulo)}`,
    );
    const n = Number(respuesta.meta?.all_count);
    if (!Number.isInteger(n) || n < 0) throw new ErrorChatwootAdministracion(null, 'Chatwoot no devolvió el conteo de conversaciones.');
    return n;
  }

  /**
   * los equipos de la cuenta (`GET /teams`, `teams_controller.rb#index` y `_team.json.jbuilder` de v4.17.1,
   * leídos en producción: id, name, allow_auto_assign). `asignaSolo` = `allow_auto_assign`: al pasar una
   * conversación a ese equipo, Chatwoot la asigna a una persona (`assignment_handler.rb#find_assignee_from_team`).
   */
  async equipos(): Promise<EquipoChatwoot[]> {
    const respuesta = await this.llamar<unknown>('GET', '/teams');
    const lista = Array.isArray(respuesta) ? respuesta : esObjeto(respuesta) && Array.isArray(respuesta['payload']) ? respuesta['payload'] : null;
    if (!lista) throw new ErrorChatwootAdministracion(null, 'Chatwoot devolvió una lista de equipos que el CRM no entiende.');
    return lista
      .filter(esObjeto)
      .filter(e => Number.isSafeInteger(Number(e['id'])) && Number(e['id']) > 0)
      .map(e => ({ id: Number(e['id']), nombre: String(e['name'] ?? '').trim() || `Equipo ${String(e['id'])}`, asignaSolo: e['allow_auto_assign'] === true }));
  }

  /**
   * pasa la conversación a un equipo (`POST /conversations/:id/assignments { team_id }`, `assignments_controller.rb#set_team`
   * de v4.17.1). No envía nada al cliente: deja un mensaje de actividad. Si el equipo tiene asignación automática,
   * Chatwoot además pone a una persona; por eso el disparador solo usa equipos sin ella (lo comprueba quien llama).
   */
  async asignarEquipo(conversacionId: number, equipoId: number): Promise<void> {
    await this.llamar('POST', `/conversations/${conversacionId}/assignments`, { team_id: equipoId });
  }

  /**
   * las bandejas con su reparto automático (`GET /inboxes`; `_inbox.json.jbuilder` de v4.17.1 trae
   * `enable_auto_assignment`, leído en producción). Solo id, nombre y reparto: el resto (con el token de
   * Meta para un administrador) no se copia.
   */
  async bandejasConReparto(): Promise<{ id: number; nombre: string; repartoAutomatico: boolean }[]> {
    const respuesta = await this.llamar<{ payload?: unknown }>('GET', '/inboxes');
    if (!Array.isArray(respuesta.payload)) throw new ErrorChatwootAdministracion(null, 'Chatwoot respondió una lista de líneas que no entendemos. Vuelve a intentarlo en un momento.');
    return respuesta.payload
      .filter(esObjeto)
      .filter(b => Number.isSafeInteger(Number(b['id'])) && Number(b['id']) > 0)
      .map(b => ({ id: Number(b['id']), nombre: String(b['name'] ?? '').trim() || `Línea ${String(b['id'])}`, repartoAutomatico: b['enable_auto_assignment'] === true }));
  }

  /** quién es miembro de una bandeja (`GET /inbox_members/:inbox_id`, `inbox_members_controller.rb#show`): solo ids. */
  async miembrosBandeja(bandejaId: number): Promise<number[]> {
    const respuesta = await this.llamar<{ payload?: unknown }>('GET', `/inbox_members/${bandejaId}`);
    if (!Array.isArray(respuesta.payload)) throw new ErrorChatwootAdministracion(null, 'Chatwoot devolvió una lista de miembros que el CRM no entiende.');
    return respuesta.payload.filter(esObjeto).map(a => Number(a['id'])).filter(id => Number.isSafeInteger(id) && id > 0);
  }

  /**
   * Reparto de las líneas registradas: suma personas a una bandeja (`POST /inbox_members`,
   * `inbox_members_controller.rb#create` de v4.17.1, solo administrador: añade las que faltan y no quita a nadie).
   */
  async agregarMiembrosBandeja(bandejaId: number, usuarios: readonly number[]): Promise<void> {
    if (usuarios.length === 0) return;
    await this.llamar('POST', '/inbox_members', { inbox_id: bandejaId, user_ids: [...usuarios] });
  }

  /** Reparto de las líneas registradas: enciende el reparto automático de la bandeja (`PATCH /inboxes/:id`). */
  async activarRepartoBandeja(bandejaId: number): Promise<void> {
    await this.llamar('PATCH', `/inboxes/${bandejaId}`, { enable_auto_assignment: true });
  }

  private async llamar<T = unknown>(metodo: 'GET' | 'POST' | 'PATCH' | 'DELETE', ruta: string, cuerpo?: unknown): Promise<T> {
    const config = this.configuracion.chatwoot;
    if (!config) throw new ErrorChatwootAdministracion(null, 'Chatwoot no está conectado al CRM.');
    let respuesta: Response;
    try {
      respuesta = await fetch(`${config.url}/api/v1/accounts/${config.cuentaId}${ruta}`, {
        method: metodo,
        headers: { 'Content-Type': 'application/json', api_access_token: config.token },
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new ErrorChatwootAdministracion(null, `Chatwoot no respondió a ${metodo} ${rutaSinIds(ruta)}: ${(error as Error).message}`);
    }
    if (!respuesta.ok) {
      // Sin el cuerpo: puede traer nombres o correos. El código basta.
      throw new ErrorChatwootAdministracion(respuesta.status, `Chatwoot respondió ${respuesta.status} a ${metodo} ${rutaSinIds(ruta)}`);
    }
    return (await respuesta.json().catch(() => ({}))) as T;
  }
}

/** Un equipo de Chatwoot. */
export interface EquipoChatwoot {
  id: number;
  nombre: string;
  /** `allow_auto_assign`. */
  asignaSolo: boolean;
}

/** Una etiqueta del catálogo de Chatwoot (`labels/index.json.jbuilder`). */
export interface EtiquetaChatwoot {
  id: number;
  titulo: string;
  descripcion: string;
  color: string;
}

/** Una acción de macro o de automatización: `{ action_name, action_params }` (`macro.rb`, `automation_rule.rb`). */
export interface AccionChatwoot {
  accion: string;
  parametros: unknown[];
}

/** Una condición de automatización o de carpeta: `{ attribute_key, filter_operator, values }`. */
export interface CondicionChatwoot {
  atributo: string;
  operador: string;
  valores: unknown[];
}

export interface MacroChatwoot {
  id: number;
  nombre: string;
  /** `global` o `personal`. */
  visibilidad: string;
  acciones: AccionChatwoot[];
}

export interface AutomatizacionChatwoot {
  id: number;
  nombre: string;
  activa: boolean;
  evento: string;
  condiciones: CondicionChatwoot[];
  acciones: AccionChatwoot[];
}

export interface CarpetaChatwoot {
  id: number;
  nombre: string;
  condiciones: CondicionChatwoot[];
}

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

/** Una respuesta predefinida de Chatwoot (`canned_responses`). */
export interface RespuestaPredefinidaChatwoot {
  id: number;
  codigo: string;
  contenido: string;
}

function respuestaPredefinidaDe(r: Record<string, unknown>): RespuestaPredefinidaChatwoot | null {
  const id = Number(r['id']);
  const codigo = typeof r['short_code'] === 'string' ? r['short_code'] : '';
  if (!Number.isInteger(id) || id <= 0 || codigo === '') return null;
  return { id, codigo, contenido: typeof r['content'] === 'string' ? r['content'] : '' };
}

function etiquetaDe(e: Record<string, unknown>): EtiquetaChatwoot | null {
  const id = Number(e['id']);
  const titulo = typeof e['title'] === 'string' ? e['title'] : '';
  if (!Number.isInteger(id) || id <= 0 || titulo === '') return null;
  return {
    id,
    titulo,
    descripcion: typeof e['description'] === 'string' ? e['description'] : '',
    color: typeof e['color'] === 'string' ? e['color'] : '',
  };
}

function accionesDe(valor: unknown): AccionChatwoot[] {
  if (!Array.isArray(valor)) return [];
  return valor.filter(esObjeto).map(a => ({
    accion: String(a['action_name'] ?? ''),
    parametros: Array.isArray(a['action_params']) ? a['action_params'] : [],
  }));
}

function condicionesDe(valor: unknown): CondicionChatwoot[] {
  if (!Array.isArray(valor)) return [];
  return valor.filter(esObjeto).map(c => ({
    atributo: String(c['attribute_key'] ?? ''),
    operador: String(c['filter_operator'] ?? ''),
    valores: Array.isArray(c['values']) ? c['values'] : [],
  }));
}

/** `/agents/12` → `/agents/:id`: el registro dice qué falló sin repetir ids en cada línea. */
function rutaSinIds(ruta: string): string {
  return ruta.split('?')[0]!.replace(/\/\d+/g, '/:id');
}

/**
 * Interruptor de una integración nueva con Chatwoot (`CRM_ETIQUETAS_TEMPERATURA`).
 * Solo `encendido` actúa; vacío o `apagado`, no.
 * Cualquier otro valor cuenta como apagado (y quien lo lee lo avisa): un
 * error de tecleo no puede poner a escribir en Chatwoot algo que nadie
 * encendió, ni tumbar el arranque del CRM.
 */
export function interruptor(nombre: string, entorno: NodeJS.ProcessEnv = process.env): 'encendido' | 'apagado' | 'desconocido' {
  const valor = (entorno[nombre] ?? '').trim().toLowerCase();
  if (valor === 'encendido') return 'encendido';
  if (valor === '' || valor === 'apagado') return 'apagado';
  return 'desconocido';
}
