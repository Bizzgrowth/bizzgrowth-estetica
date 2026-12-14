/**
 * «Números por QR» dentro de Chatwoot. Cada número de WhatsApp normal (la app del celular) es una
 * instancia de Evolution API v2.3.7 (Baileys) con su bandeja `Channel::Api` de Chatwoot, donde solo responden asesoras.
 * Con `CHATWOOT_BOT_CONTACT=false` no hay conversación del bot ni comandos (`/init`, `/desconectar`): el QR solo sale por
 * la API de Evolution, y la pide el CRM para el panel que el script del navegador pinta en Chatwoot
 * (`frontend-crm/public/chatwoot/`). Quién puede:, un solo dueño, el permiso `conexiones:administrar`
 * del CRM para quien tiene su usuario de Chatwoot vinculado; `CRM_NUMEROS_QR_USUARIOS` solo como respaldo para un
 * administrador de Chatwoot sin vínculo (`quien-conecta.ts`). Antes: rol `administrator` y esa lista.
 *
 *   GET  /api/chatwoot-botones/numeros-qr                     apagado o quien mira no es un administrador permitido:
 *                                                             `{activo:false}`. Si lo es: `{activo:true, numeros:[…]}`.
 *   POST /api/chatwoot-botones/numeros-qr                     `{nombre}` → crea la instancia `qr-<16 hex>` SIN bandeja
 * (la bandeja nace cuando el número queda `open`).
 *   GET  /api/chatwoot-botones/numeros-qr/:instancia/qr       `{estado, qr}`: el QR vigente (data:image/png;base64,…).
 *   POST /api/chatwoot-botones/numeros-qr/:instancia/desconectar   logout en WhatsApp → `{estado:'close'}`.
 * GET /api/chatwoot-botones/numeros-qr/:instancia/quitar: lo que borraría «Quitar número» (conteos reales).
 * POST /api/chatwoot-botones/numeros-qr/:instancia/quitar: `{confirmacion}` (el nombre del número) → borra el
 *                                                             número y lo asociado; informe por pasos (ver `quitar`).
 * POST /api/chatwoot-botones/numeros-qr/:instancia/cancelar: «Cancelar» del QR: borra al momento un número que
 *                                                             NUNCA se conectó (409 si ya se conectó: eso es «Quitar»).
 *
 * (arreglo en caliente): la bandeja de Chatwoot se crea SOLO cuando el número queda conectado. Antes
 * se creaba con la instancia (`chatwootAutoCreate: true`) y, si nadie escaneaba, quedaba una bandeja huérfana en Chatwoot
 * («WhatsApp · ejemplo»). Lo que dice el código de Evolution (el código de la imagen de producción
 * `evolution-negocio:2.3.7-emparejamiento-d019873`, cuyo `src/` es el del tag 2.3.7; «CS» = src/api/integrations/chatbot/
 * chatwoot/services/chatwoot.service.ts, leído):
 *  · `POST /instance/create` con los campos `chatwoot*` llama `chatwootService.create` con
 *    `autoCreate: instanceData.chatwootAutoCreate !== false` (IC#L231-L248). `create` guarda SIEMPRE la configuración
 *    (`setChatwoot`, CS#L114 → src/api/services/channel.service.ts#L252-L320, con `nameInbox`) y SOLO con `autoCreate`
 *    llama `initInstanceChatwoot` (CS#L116-L129), el único sitio de Evolution que crea una bandeja
 *    (`client.inboxes.create`, CS#L199). Con `chatwootAutoCreate: false` la instancia nace con su configuración de
 *    Chatwoot (y el nombre elegido en `Chatwoot.nameInbox`) pero sin bandeja.
 *  · `POST /chatwoot/set/:instancia` (src/api/routes/index.router.ts#L229 → src/api/integrations/chatbot/chatbot.router.ts
 *    #L19 → chatwoot/routes/chatwoot.router.ts#L13-L22, 201; esquema chatwoot/validate/chatwoot.schema.ts#L23-L45:
 *    obligatorios `enabled, accountId (texto), token, url, signMsg, reopenConversation, conversationPending`) llama el
 *    mismo `create` (chatwoot.controller.ts#L14-L49) y, con `autoCreate: true`, ESPERA a `initInstanceChatwoot`
 *    (CS#L120): crea la bandeja `Channel::Api` con el webhook de la instancia o, si ya hay una con ese nombre exacto, se
 *    engancha a ella (CS#L184-L222). `setChatwoot` borra la caché de Chatwoot de la instancia (channel.service.ts#L291 y
 *    #L359-L363), así que los mensajes siguientes ya encuentran la bandeja (`getInbox` busca por nombre y no guarda un
 *    «no encontrada», CS#L887-L918). Un 201 no garantiza la bandeja (`initInstanceChatwoot` puede volver `null` sin
 *    error): el CRM vuelve a leer las bandejas para confirmarlo.
 *  · Conectar es escribir `ownerJid` en la fila de la instancia (whatsapp.baileys.service.ts#L490-L498); nada en Evolution
 *    lo vuelve a poner a `null` (ni el logout). `ownerJid` nulo = el número NUNCA se conectó. `fetchInstances` trae las
 *    columnas de la fila, también `createdAt` (monitor.service.ts#L109-L127; prisma/postgresql-schema.prisma#L63-L79).
 *  · Mientras no hay bandeja, un mensaje que llegue no encuentra dónde ir (`getInbox` → null) y Evolution lo descarta: por
 *    eso el CRM activa la bandeja en cuanto ve `open` (en `qr()`, en `listar()` y en el vigilante de cada minuto).
 * Limpieza: un número creado aquí que en `CRM_NUMEROS_QR_ABANDONO_MIN` minutos (30 por defecto) no se conectó
 * (`ownerJid` nulo y estado real distinto de `open`) se borra solo con el mismo servicio de «Quitar número»; si tiene
 * una bandeja (instancias de antes de este arreglo) solo se toca con 0 conversaciones, así que no se borra ningún contacto.
 *
 * Puerta de cada petición: sesión de Chatwoot verificada contra Chatwoot (`sesion-chatwoot.ts`, cabeceras `X-Cw-*`; 401
 * si no vale o no es de la cuenta) y la regla de `quien-conecta.ts` (403, con el motivo en palabras del negocio). El GET de la
 * lista no da 403: dice `{activo:false}` y el script no enseña nada. Apagado, nadie se entera (ni Chatwoot ni Evolution)
 * y las demás rutas dan 404. Todas las respuestas, también los errores, llevan `Cache-Control: no-store`.
 *
 * Lo que dice el código de Evolution API en el tag 2.3.7 (github.com/evolution-foundation/evolution-api, leído el
 * «IR» = src/api/routes/instance.router.ts, «IC» = src/api/controllers/instance.controller.ts):
 *  · Rutas (IR#L17-L98; montadas en `/instance`, src/api/routes/index.router.ts#L217), todas con la cabecera `apikey`
 *    (src/api/guards/auth.guard.ts#L10-L21): `POST /instance/create` (201), `GET /instance/connect/:i`,
 *    `GET /instance/connectionState/:i`, `GET /instance/fetchInstances`, `DELETE /instance/logout/:i`.
 *  · Una instancia que no existe da 404 antes de mirar la clave (src/api/guards/instance.guard.ts#L25-L40, primer guard
 *    de index.router.ts#L41). Los errores salen como `{status, error, response:{message}}` (src/main.ts#L110-L116).
 *  · `connectionState` (IC#L393-L400): `{instance:{instanceName, state}}`, el estado EN MEMORIA. La base guarda otro
 *    (`connectionStatus` de fetchInstances) que puede quedarse atrás: al agotar los QR, la memoria pasa a `close` y la base
 *    sigue en `connecting` (src/api/services/monitor.service.ts#L428-L447). Por eso el estado se pide a connectionState.
 *  · `connect` (IC#L309-L344): `open` → lo mismo que connectionState; `connecting` → el QR vigente; `close` → conecta,
 *    espera 2 s y devuelve el QR. El QR es `{pairingCode, code, base64, count}` (whatsapp.baileys.service.ts#L325-L332) y
 *    `base64` es `data:image/png;base64,…` (`qrcode.toDataURL`, #L382-L389). Un fallo NO es un código HTTP: es un 200
 *    con `{error:true, message}` (IC#L340-L343).
 *  · `fetchInstances` (IC#L402-L430 → monitor.service.ts#L86-L130): las filas de Prisma con `include: {Chatwoot: true}`;
 *    trae `name`, `ownerJid` y `profileName` (los escribe la conexión `open`, whatsapp.baileys.service.ts#L490-L498) y
 *    `Chatwoot.nameInbox`, así que no hace falta `GET /chatwoot/find/:i`. Trae también `token` (la clave de la
 *    instancia) y `Chatwoot.token`: de esa respuesta solo se leen campos sueltos, nunca se reenvía.
 *  · `logout` (IC#L436-L450): 400 «instance is not connected» si ya está en `close`; si no, `{status:'SUCCESS', …}`.
 * (leído): `DELETE /instance/delete/:i` (IR#L89-L98 → IC#L452-L476) hace el logout si está en
 *    `connecting`/`open` y emite `remove.instance`, que borra en segundo plano la sesión, los datos y la fila de la
 *    instancia en la base de Evolution (monitor.service.ts#L159-L227 y #L393-L408). NO toca la bandeja de Chatwoot.
 *    Instancia que no existe: 404 del guard (instance.guard.ts#L25-L40).
 *  · La respuesta de `create` (IC#L253-L301) lleva `hash` (la clave de la instancia) y `chatwoot.token`: no se reenvía.
 *  · La bandeja la crea Evolution EN SEGUNDO PLANO (IC#L231, `chatwootService.create` sin await) y, si ya hay una con
 *    ese nombre, se engancha a ella (chatwoot.service.ts#L184-L205); después la busca siempre por nombre exacto (#L909).
 *    Por eso un nombre que ya existe en Chatwoot es un 422, y la bandeja de una instancia se reconoce por su webhook
 *    (`<SERVER_URL>/chatwoot/webhook/<instancia>`, IC#L299) o, si no, por ese nombre.
 * Chatwoot v4.17.1 (`app/views/api/v1/models/_inbox.json.jbuilder#L120-L123`): las bandejas API traen `webhook_url` y, a
 * un administrador, `hmac_token` y `secret`; de la lista de bandejas solo se leen id, nombre, tipo y webhook.
 *
 * «Quitar número», lo que dice el código de Chatwoot en el tag v4.17.1 (github.com/chatwoot/chatwoot, leído el
 * «IBC» = app/controllers/api/v1/accounts/inboxes_controller.rb):
 *  · `DELETE /api/v1/accounts/:id/inboxes/:inbox_id` (config/routes.rb#L83 y #L293; solo administrador,
 *    app/policies/inbox_policy.rb#L53-L55) encola `DeleteObjectJob` y contesta 200 al momento (IBC#L85-L88): el borrado
 *    es ASÍNCRONO. El job (app/jobs/delete_object_job.rb) destruye antes, por lotes, las conversaciones, los
 *    `contact_inboxes` y los eventos de informes de la bandeja (#L18-L41) y luego la bandeja; cada conversación se lleva
 *    sus mensajes (`has_many :messages, dependent: :destroy_async`, app/models/conversation.rb#L128) y la bandeja sus
 *    mensajes, miembros, webhooks y bot (app/models/inbox.rb#L64-L79). Los CONTACTOS no se borran (son de la cuenta).
 *  · Por eso el CRM borra antes los contactos que solo tienen conversaciones en esa bandeja: `GET /contacts/:id/
 *    conversations` (las 20 más recientes del contacto en cualquier bandeja, app/controllers/api/v1/accounts/contacts/
 *    conversations_controller.rb) y `DELETE /contacts/:id` (contacts_controller.rb#L100-L110: `destroy!` al momento, 422
 *    si el contacto está en línea; sus conversaciones se van con `dependent: :destroy_async`, app/models/contact.rb#L59).
 *  · Las conversaciones de la bandeja: `GET /conversations?inbox_id=…&status=all&assignee_type=all&page=n`, 25 por
 *    página (app/finders/conversation_finder.rb#L163-L166 y #L226), `data.meta.all_count` y, en cada una, `inbox_id` y
 *    `meta.sender.id` (app/views/api/v1/conversations/partials/_conversation.json.jbuilder).
 *
 * La API key de Evolution y el token de Chatwoot que usa Evolution viven solo en el `.env` del CRM: nunca van al
 * navegador, al log ni a la auditoría. La auditoría guarda el id de Chatwoot de quien actúa y la instancia; nunca el
 * nombre de la bandeja (lo escribe una persona y podría llevar un nombre propio) ni el número.
 */
import { Body, Catch, Controller, Get, Header, HttpCode, Inject, Logger, Optional, Param, Post, Req, UseFilters } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Configuracion } from '../../nucleo/configuracion';
import { Auditor } from '../../nucleo/auditor';
import { BaseDatos } from '../../nucleo/base-datos';
import { Publico } from '../../nucleo/decoradores';
import { ErrorAplicacion, ErrorConflicto, ErrorNoAutenticado, ErrorNoEncontrado, ErrorProhibido, ErrorValidacion } from '../../nucleo/errores-http';
import { FiltroErrores } from '../../nucleo/filtro-errores';
import { ErrorChatwootNoDisponible } from '../chatwoot-app/consulta-chatwoot';
import { instanciaDeBandeja, ORIGEN_LEAD_QR, PATRON_INSTANCIA } from '../crm/bandejas-qr';
import { SincronizadorChatwoot } from '../crm/sincronizador-chatwoot';
import { api, type CuentaChatwoot } from './interruptores';
import type { Cabeceras } from './panel-comun';
import { comoQuien, QuitarLinea, textoQuien, type EstadoPaso, type PlanQuitar, type QuienQuita } from './quitar-linea';
// lo común de «Quitar número» vive en `quitar-linea.ts`; se reexporta lo que ya se importaba de aquí.
export { ErrorFotoNoLista, leadsQueSeBorran, type ConversacionDeFoto, type EstadoPaso, type QuienQuita } from './quitar-linea';
import { decidirQuienConecta } from './quien-conecta';
import { quienEnChatwoot, sesionDeCabeceras, type PersonaDeChatwoot } from './sesion-chatwoot';

export const INTERRUPTOR_NUMEROS_QR = 'CRM_NUMEROS_QR';
export const USUARIOS_NUMEROS_QR = 'CRM_NUMEROS_QR_USUARIOS';
/** minutos tras los que un número creado aquí que no se conectó se borra solo (0/«apagado» = nunca). */
export const ABANDONO_NUMEROS_QR = 'CRM_NUMEROS_QR_ABANDONO_MIN';
export const ABANDONO_POR_DEFECTO_MIN = 30;
/** Menos que esto cortaría a quien está escaneando (el panel enseña el QR hasta 10 min). */
export const ABANDONO_MINIMO_MIN = 15;
export const ABANDONO_MAXIMO_MIN = 1440;
/** cada cuánto mira el vigilante (bandejas de los números que ya se conectaron y números abandonados). */
export const VIGILANTE_NUMEROS_QR_MS = 60_000;

/** tope de números por QR (`CRM_NUMEROS_QR_MAX`); lo fijó el negocio en 10. */
export const MAXIMO_NUMEROS_QR = 'CRM_NUMEROS_QR_MAX';
export const MAXIMO_NUMEROS_QR_POR_DEFECTO = 10;

/** `CRM_NUMEROS_QR_MAX`: un entero de 1 a 50; vacío o mal escrito, 10 (y lo dice el registro). Pura salvo el aviso. */
export function maximoNumerosQr(entorno: NodeJS.ProcessEnv = process.env, aviso: (t: string) => void = () => undefined): number {
  const crudo = (entorno[MAXIMO_NUMEROS_QR] ?? '').trim();
  if (!crudo) return MAXIMO_NUMEROS_QR_POR_DEFECTO;
  const n = /^\d{1,3}$/.test(crudo) ? Number(crudo) : NaN;
  if (Number.isInteger(n) && n >= 1 && n <= 50) return n;
  aviso(`${MAXIMO_NUMEROS_QR}=«${crudo.slice(0, 20)}» no es un número de 1 a 50: se usa ${MAXIMO_NUMEROS_QR_POR_DEFECTO}`);
  return MAXIMO_NUMEROS_QR_POR_DEFECTO;
}
/** El nombre de una instancia de este panel: el webhook de Evolution no lleva autenticación, el nombre es aleatorio (64 bits).: vive en `crm/bandejas-qr.ts`. */
export { PATRON_INSTANCIA };
/** El nombre del contacto «organización» que Evolution pone en la bandeja (`chatwootOrganization`). */
export const ORGANIZACION_CHATWOOT = 'Negocio Ejemplo';
/** Una fila de `numero_qr_qr_pedido` por instancia como mucho cada tanto (el panel pide el QR varias veces por minuto). */
export const AUDITORIA_QR_CADA_MS = 60_000;
/** Tope del QR que se acepta de Evolution (un PNG de QR ocupa unos pocos KB). */
const MAX_QR = 512 * 1024;
const QR_PNG = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

export type EstadoNumero = 'open' | 'connecting' | 'close';

export interface ConexionEvolution {
  /** `EVOLUTION_URL` sin barra final, p. ej. `http://evolution-api:8080`. */
  url: string;
  /** `EVOLUTION_API_KEY` (AUTHENTICATION_API_KEY de Evolution). Nunca sale del CRM. */
  apiKey: string;
  /** `EVOLUTION_CHATWOOT_TOKEN`: el token del usuario de Chatwoot de con el que Evolution crea y usa la bandeja. */
  chatwootToken: string;
  /** `EVOLUTION_CHATWOOT_URL`: Chatwoot visto DESDE Evolution, p. ej. `http://chatwoot-negocio-rails:3000`. */
  chatwootUrl: string;
}

export interface OpcionesNumerosQr {
  /** true solo con `CRM_NUMEROS_QR=encendido` y todo lo necesario bien configurado. */
  activo: boolean;
  /** `null` si el CRM no tiene CHATWOOT_URL, CHATWOOT_TOKEN y CHATWOOT_CUENTA_ID. */
  cuenta: CuentaChatwoot | null;
  /**
   * respaldo del servidor (`CRM_NUMEROS_QR_USUARIOS`), solo para un administrador de Chatwoot SIN vínculo con un
   * usuario del CRM; con vínculo decide el permiso del CRM (`quien-conecta.ts`). Vacía: nadie sin vínculo.
   */
  usuarios: number[];
  /** `null` si falta o está mal alguna de las cuatro variables de Evolution. */
  evolution: ConexionEvolution | null;
  /** minutos sin conectarse tras los que un número creado aquí se borra solo; 0 = nunca. Sin el campo: 0. */
  abandonoMin?: number;
  /** true = el vigilante corre cada VIGILANTE_NUMEROS_QR_MS (solo en la API, no en el worker). Sin el campo: no. */
  vigilante?: boolean;
  /** cuántos números por QR puede haber a la vez (`CRM_NUMEROS_QR_MAX`, 10 por defecto). */
  maximo?: number;
}

/** `CRM_NUMEROS_QR_ABANDONO_MIN`. Vacía: 30. `0`/`apagado`: nunca. Un entero de 15 a 1440. Lo demás: 30 y error en el log. */
export function minutosAbandono(crudo: string | undefined, registro?: Pick<Logger, 'error'>): number {
  const t = (crudo ?? '').trim().toLowerCase();
  if (!t) return ABANDONO_POR_DEFECTO_MIN;
  if (t === '0' || t === 'apagado') return 0;
  const n = /^\d{1,4}$/.test(t) ? Number(t) : NaN;
  if (Number.isInteger(n) && n >= ABANDONO_MINIMO_MIN && n <= ABANDONO_MAXIMO_MIN) return n;
  registro?.error(`${ABANDONO_NUMEROS_QR}=«${t}» no es 0 ni un número de ${ABANDONO_MINIMO_MIN} a ${ABANDONO_MAXIMO_MIN}: se usan ${ABANDONO_POR_DEFECTO_MIN} minutos`);
  return ABANDONO_POR_DEFECTO_MIN;
}

export const OPCIONES_NUMEROS_QR = Symbol('OPCIONES_NUMEROS_QR');

/** `http(s)://host[:puerto][/ruta]` sin credenciales, consulta ni fragmento; sin barra final. `null` si no vale. */
function urlBase(crudo: string | undefined): string | null {
  const t = (crudo ?? '').trim();
  if (!t) return null;
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return null;
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.search || u.hash) return null;
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

/** Un secreto para una cabecera: sin espacios ni caracteres de control. `null` si falta o no vale. */
function secreto(crudo: string | undefined): string | null {
  const t = (crudo ?? '').trim();
  return t && !/[\s\u0000-\u001f\u007f]/.test(t) ? t : null;
}

/**
 * Lee el `.env`. Un valor mal escrito NO tumba el CRM: deja el panel apagado y lo dice en el log (solo los NOMBRES de lo
 * que falta, nunca un valor). Una `CRM_NUMEROS_QR_USUARIOS` con algo que no es un id también lo apaga: leerla como vacía
 * abriría el panel a cualquier administrador por una errata.
 */
export function opcionesNumerosQr(chatwoot: Configuracion['chatwoot'], entorno: NodeJS.ProcessEnv = process.env): OpcionesNumerosQr {
  const registro = new Logger('NumerosQr');
  const crudo = (entorno[INTERRUPTOR_NUMEROS_QR] ?? '').trim().toLowerCase();
  const encendido = crudo === 'encendido';
  if (crudo && !encendido && crudo !== 'apagado') registro.error(`${INTERRUPTOR_NUMEROS_QR}=«${crudo}» no es «encendido» ni «apagado»: queda apagado`);
  const cuenta = chatwoot ? { baseUrl: chatwoot.url, accountId: chatwoot.cuentaId, token: chatwoot.token } : null;

  const listaCruda = (entorno[USUARIOS_NUMEROS_QR] ?? '').trim();
  const partes = listaCruda ? listaCruda.split(',').map((p) => p.trim()) : [];
  const usuariosOk = partes.every((p) => /^[1-9]\d{0,9}$/.test(p));
  const usuarios = usuariosOk ? [...new Set(partes.map(Number))] : [];

  const url = urlBase(entorno.EVOLUTION_URL);
  const apiKey = secreto(entorno.EVOLUTION_API_KEY);
  const chatwootToken = secreto(entorno.EVOLUTION_CHATWOOT_TOKEN);
  const chatwootUrl = urlBase(entorno.EVOLUTION_CHATWOOT_URL);
  const evolution = url && apiKey && chatwootToken && chatwootUrl ? { url, apiKey, chatwootToken, chatwootUrl } : null;

  let activo = encendido;
  if (encendido) {
    const faltan = [
      ...(cuenta ? [] : ['CHATWOOT_URL/CHATWOOT_TOKEN/CHATWOOT_CUENTA_ID']),
      ...(url ? [] : ['EVOLUTION_URL']),
      ...(apiKey ? [] : ['EVOLUTION_API_KEY']),
      ...(chatwootToken ? [] : ['EVOLUTION_CHATWOOT_TOKEN']),
      ...(chatwootUrl ? [] : ['EVOLUTION_CHATWOOT_URL']),
      ...(usuariosOk ? [] : [`${USUARIOS_NUMEROS_QR} (solo ids de Chatwoot separados por comas)`]),
    ];
    if (faltan.length) {
      registro.error(`${INTERRUPTOR_NUMEROS_QR}=encendido, pero falta o no vale: ${faltan.join(', ')}. Queda apagado.`);
      activo = false;
    }
  }
  const abandonoMin = minutosAbandono(entorno[ABANDONO_NUMEROS_QR], registro);
  // El worker levanta los mismos módulos (src/main.ts): el vigilante corre solo en la API.
  const vigilante = (entorno.MODO_PROCESO ?? '').trim().toLowerCase() !== 'worker';
  registro.log(
    `«Números por QR» ${activo ? 'ENCENDIDO' : 'apagado'}` +
      (activo ? ` · ${textoQuienConecta(usuarios)}` : '') +
      (activo ? ` · sin conectar se borra a los ${abandonoMin ? `${abandonoMin} min` : '(nunca)'}` : ''),
  );
  return { activo, cuenta, usuarios, evolution, abandonoMin, vigilante, maximo: maximoNumerosQr(entorno, (t) => registro.warn(t)) };
}

/** lo que dice el registro de quién puede conectar (sin datos de nadie, solo ids de Chatwoot). */
export function textoQuienConecta(respaldo: readonly number[]): string {
  return `quien tiene el permiso «Conexiones» en el CRM (usuario de Chatwoot vinculado)${respaldo.length ? `; sin vínculo, respaldo del servidor: los usuarios ${respaldo.join(', ')} de Chatwoot si son administradores` : ''}`;
}

/** 502 cuando Evolution no contesta, contesta un 5xx, rechaza la clave o contesta algo que no se entiende. */
export class ErrorEvolutionNoDisponible extends ErrorAplicacion {
  readonly codigo = 'error_interno' as const;
  readonly estadoHttp = 502;
  constructor(mensaje = 'El servicio de números por QR no responde. Vuelve a intentarlo en un momento.') {
    super(mensaje);
  }
}

/** 422 del nombre: el cuerpo del CRM más `errores: {nombre}` (el contrato del script del navegador). */
export class ErrorNombreNumeroQr extends ErrorValidacion {
  constructor(readonly errores: { nombre: string }) {
    super(errores.nombre, [{ campo: 'nombre', mensaje: errores.nombre }]);
  }
}

/** 422 de «Quitar número» cuando lo escrito no es el nombre del número: `errores: {confirmacion}`. */
export class ErrorConfirmacionQuitar extends ErrorValidacion {
  constructor(readonly errores: { confirmacion: string }) {
    super(errores.confirmacion, [{ campo: 'confirmacion', mensaje: errores.confirmacion }]);
  }
}

/** Todas las respuestas de error de estas rutas: `Cache-Control: no-store` y, en el 422 del nombre o de la confirmación, `errores`. */
@Catch()
export class FiltroNumerosQr implements ExceptionFilter {
  private readonly general = new FiltroErrores();

  catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const respuesta = http.getResponse<{ setHeader(nombre: string, valor: string): unknown; status(codigo: number): { json(cuerpo: unknown): void } }>();
    respuesta.setHeader('Cache-Control', 'no-store');
    if (error instanceof ErrorNombreNumeroQr || error instanceof ErrorConfirmacionQuitar) {
      const peticion = http.getRequest<{ solicitudId?: string }>();
      respuesta.status(error.estadoHttp).json({ codigo: error.codigo, mensaje: error.message, detalles: error.detalles, errores: error.errores, solicitudId: peticion.solicitudId ?? 'sin-id' });
      return;
    }
    this.general.catch(error, host);
  }
}

/** El nombre de la bandeja: 3–60 caracteres tras quitar los espacios de los extremos, en una línea. Lanza el 422. */
export function validarNombreNumero(crudo: unknown): string {
  if (typeof crudo !== 'string' || !crudo.trim()) throw new ErrorNombreNumeroQr({ nombre: 'Escribe el nombre de la línea.' });
  const nombre = crudo.trim();
  if (/[\r\n\u2028\u2029]/.test(nombre)) throw new ErrorNombreNumeroQr({ nombre: 'El nombre no puede tener saltos de línea.' });
  if (/[\u0000-\u001f\u007f]/.test(nombre)) throw new ErrorNombreNumeroQr({ nombre: 'El nombre no puede tener caracteres de control.' });
  const largo = [...nombre].length;
  if (largo < 3 || largo > 60) throw new ErrorNombreNumeroQr({ nombre: 'El nombre tiene que tener entre 3 y 60 caracteres.' });
  return nombre;
}

/** 422 si no es `qr-` y 16 hexadecimales (antes de llamar a Evolution). */
export function validarInstancia(crudo: unknown): string {
  if (typeof crudo !== 'string' || !PATRON_INSTANCIA.test(crudo)) {
    throw new ErrorValidacion('Ese número no es de este panel. Vuelve a cargar la lista.', [{ campo: 'instancia', mensaje: 'qr-<16 hexadecimales>' }]);
  }
  return crudo;
}

/** Para comparar nombres de bandeja sin que cuenten mayúsculas ni formas Unicode distintas. */
const clave = (nombre: string) => nombre.normalize('NFC').trim().toLocaleLowerCase('es');

type Obj = Record<string, unknown>;
const o = (x: unknown): Obj => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const texto = (x: unknown): string | null => (typeof x === 'string' && x.trim() ? x.trim() : null);

/** Una fecha de Evolution (ISO) en ms; `null` si no se entiende. */
function fechaMs(x: unknown): number | null {
  const t = typeof x === 'string' ? Date.parse(x) : NaN;
  return Number.isFinite(t) ? t : null;
}

export function normalizarEstado(x: unknown): EstadoNumero | null {
  return x === 'open' || x === 'connecting' || x === 'close' ? x : null;
}

/** Los dígitos del número de un `ownerJid` (`573001112233@s.whatsapp.net` → `573001112233`). */
export function digitosDeJid(jid: unknown): string | null {
  const m = typeof jid === 'string' ? /^(\d{6,20})(?::\d+)?@/.exec(jid.trim()) : null;
  return m ? m[1]! : null;
}

interface RespuestaEvolution {
  estado: number;
  cuerpo: unknown;
  /** true si el cuerpo no estaba vacío y no era JSON. */
  roto: boolean;
}

/** Lo que Evolution cuenta de un error (`response.message`), corto, sin controles y sin ningún secreto. Solo para el log. */
function detalleDeEvolution(cuerpo: unknown, secretos: string[]): string {
  const m = o(o(cuerpo).response).message ?? o(cuerpo).message;
  let t = (Array.isArray(m) ? m.map(String).join('; ') : typeof m === 'string' ? m : '').replace(/[\u0000-\u001f\u007f]/g, ' ');
  for (const s of secretos) if (s) t = t.split(s).join('***');
  return t.slice(0, 200);
}

/** Cliente mínimo de la API de Evolution (cabecera `apikey`). Solo lanza si no hay respuesta. */
async function pedirEvolution(c: ConexionEvolution, metodo: 'GET' | 'POST' | 'DELETE', ruta: string, cuerpo?: unknown, tiempoMs = 20_000): Promise<RespuestaEvolution> {
  let r: Response;
  try {
    r = await fetch(`${c.url}${ruta}`, {
      method: metodo,
      headers: { apikey: c.apiKey, Accept: 'application/json', ...(cuerpo === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      redirect: 'error',
      signal: AbortSignal.timeout(tiempoMs),
    });
  } catch {
    throw new ErrorEvolutionNoDisponible('El servicio de números por QR no responde. Vuelve a intentarlo en un momento.');
  }
  const crudo = await r.text().catch(() => '');
  if (!crudo) return { estado: r.status, cuerpo: undefined, roto: false };
  try {
    return { estado: r.status, cuerpo: JSON.parse(crudo) as unknown, roto: false };
  } catch {
    return { estado: r.status, cuerpo: undefined, roto: true };
  }
}

/**
 * el estado real de un número por QR (en memoria de Evolution, `connectionState`), para «Conexiones» del CRM.
 * `null` si la instancia no existe, Evolution no contesta o contesta algo que no se entiende: quien llama se queda con lo
 * que mide en Chatwoot. Nunca lanza.
 */
export async function estadoInstanciaQr(c: ConexionEvolution, instancia: string): Promise<EstadoNumero | null> {
  if (!PATRON_INSTANCIA.test(instancia)) return null;
  try {
    const r = await pedirEvolution(c, 'GET', `/instance/connectionState/${instancia}`, undefined, 8_000);
    if (r.estado < 200 || r.estado >= 300 || r.roto) return null;
    return normalizarEstado(o(o(r.cuerpo).instance).state);
  } catch {
    return null;
  }
}

/** Una instancia de este panel según `fetchInstances` (solo lo que se usa). */
interface InstanciaEvolution {
  instancia: string;
  /** `connectionStatus` guardado en la base de Evolution (puede ir por detrás del real). */
  estadoGuardado: EstadoNumero | null;
  ownerJid: string | null;
  perfil: string | null;
  /** `Chatwoot.nameInbox`: el nombre con que Evolution busca su bandeja. */
  nombreBandeja: string | null;
  /** `createdAt` de la fila en Evolution (ms); `null` si no viene o no se entiende. */
  creadaEn: number | null;
}

interface BandejaChatwoot {
  id: number;
  nombre: string;
  tipo: string;
  webhook: string | null;
}

export interface NumeroQr {
  instancia: string;
  nombre: string;
  bandejaId: number | null;
  estado: EstadoNumero;
  /** Solo con `estado: 'open'`. */
  numero: string | null;
  /** El nombre del perfil de WhatsApp del número; solo con `estado: 'open'`. */
  perfil: string | null;
}

/** `maximo`, el tope de números por QR (con `numeros.length` el panel dice «3 de 10» y bloquea al llegar). */
export type EstadoNumerosQr = { activo: false } | { activo: true; numeros: NumeroQr[]; maximo: number };

interface PeticionConCabeceras {
  headers: Cabeceras;
}

/** lo que borraría «Quitar número» (GET `/:instancia/quitar`): conteos, sin datos de personas. */
export interface ResumenQuitar {
  instancia: string;
  /** Lo que hay que escribir para confirmar: el nombre con que sale en la lista. */
  nombre: string;
  bandejaId: number | null;
  /** Conversaciones de la bandeja en Chatwoot (todas, de cualquier estado). */
  conversaciones: number;
  /** Leads del CRM que nacieron en esa bandeja y no tienen actividad en otra línea. */
  leads: number;
  /** Contactos de Chatwoot que se quedan sin ninguna conversación en otra bandeja. */
  contactos: number;
}

export type PasoQuitar = 'desconectar' | 'chatwoot' | 'crm' | 'evolution';

/** el informe de «Quitar número». `completo: false` → se puede repetir (cada paso es idempotente). */
export interface InformeQuitar {
  completo: boolean;
  pasos: { paso: PasoQuitar; estado: EstadoPaso; detalle: string | null }[];
  conteos: {
    conversaciones: number;
    contactosBorrados: number;
    contactosConservados: number;
    leadsBorrados: number;
    leadsConservados: number;
  };
}

/** Lo que se resolvió antes de tocar nada: la instancia, su bandeja y, si se quitó a medias, el plan anterior. */
interface ObjetivoQuitar {
  instancia: string;
  nombre: string;
  enEvolution: boolean;
  bandeja: BandejaChatwoot | null;
  anterior: { bandejaId: number | null; leads: string[] } | null;
}

/** quién hace algo en un número por QR; `null` = el vigilante (no una persona). */
const quienDe = (chatwootUsuarioId: number | null): QuienQuita => ({ chatwootUsuarioId, actorId: null });

/**
 * el corazón de «Números por QR», sin la puerta: leer Evolution y las bandejas, y «Quitar número»
 * Lo usan la ruta de Chatwoot (sesión de Chatwoot, `ControladorNumerosQr`) y el módulo «Conexiones» del CRM
 * (permiso `conexiones:administrar`): una sola lógica para quitar una línea, venga de donde venga.
 */
export class NucleoNumerosQr {
  /** los números que se están quitando ahora, desde Chatwoot o desde el CRM (dos a la vez sobre el mismo: 409). */
  static readonly quitando = new Set<string>();
  private piezasQuitar: QuitarLinea | null = null;

  constructor(
    private readonly opciones: OpcionesNumerosQr,
    private readonly db: Pick<BaseDatos, 'query' | 'transaccion'> | undefined,
    private readonly auditor: Pick<Auditor, 'registrar'> | undefined,
    private readonly sincronizador: Pick<SincronizadorChatwoot, 'estado' | 'todas'> | undefined,
    private readonly registro: Logger,
  ) {}

  /** Encendido (`CRM_NUMEROS_QR`) con Evolution y Chatwoot configurados. */
  get activo(): boolean {
    return !!this.opciones.activo && !!this.opciones.evolution && !!this.opciones.cuenta;
  }

  get evolution(): ConexionEvolution {
    return this.opciones.evolution as ConexionEvolution;
  }

  get cuenta(): CuentaChatwoot {
    return this.opciones.cuenta as CuentaChatwoot;
  }

  /** lo común de «Quitar número» con el menú de líneas oficiales (`quitar-linea.ts`). */
  get piezas(): QuitarLinea {
    this.piezasQuitar ??= new QuitarLinea(this.cuenta, this.db, this.auditor, this.sincronizador, this.registro);
    return this.piezasQuitar;
  }


  // ── Evolution ──────────────────────────────────────────────────────────────

  /** Un 502 con lo que pasó; el detalle de Evolution, sin secretos, solo al log. */
  fallo(que: string, r: RespuestaEvolution): ErrorEvolutionNoDisponible {
    const detalle = detalleDeEvolution(r.cuerpo, [this.evolution.apiKey, this.evolution.chatwootToken]);
    this.registro.warn(`Evolution respondió ${r.estado}${r.roto ? ' (no JSON)' : ''} al ${que}${detalle ? `: ${detalle}` : ''}`);
    if (r.estado === 401 || r.estado === 403) return new ErrorEvolutionNoDisponible('El servicio de números por QR no reconoce la clave del CRM.');
    if (r.roto) return new ErrorEvolutionNoDisponible(`El servicio de números por QR respondió algo que no entendemos al ${que}. Vuelve a intentarlo en un momento.`);
    return new ErrorEvolutionNoDisponible(`El servicio de números por QR falló al ${que}. Vuelve a intentarlo en un momento.`);
  }

  /** `GET /instance/fetchInstances`: TODAS las instancias de Evolution, crudas (solo para leer campos sueltos). */
  async todasLasInstancias(): Promise<Obj[]> {
    const r = await pedirEvolution(this.evolution, 'GET', '/instance/fetchInstances', undefined, 15_000);
    if (r.estado < 200 || r.estado >= 300) throw this.fallo('leer los números', r);
    if (r.roto || !Array.isArray(r.cuerpo)) throw this.fallo('leer los números', { ...r, roto: true });
    return (r.cuerpo as unknown[]).map(o);
  }

  async leerInstancias(): Promise<InstanciaEvolution[]> {
    return (await this.todasLasInstancias())
      .filter((x) => typeof x.name === 'string' && PATRON_INSTANCIA.test(x.name))
      .map((x) => ({
        instancia: x.name as string,
        estadoGuardado: normalizarEstado(x.connectionStatus),
        ownerJid: texto(x.ownerJid),
        perfil: texto(x.profileName),
        nombreBandeja: texto(o(x.Chatwoot).nameInbox),
        creadaEn: fechaMs(x.createdAt),
      }));
  }

  /** Los `nameInbox` de TODAS las instancias de Evolution (también las que no son de este panel). */
  async nombresEnEvolution(): Promise<string[]> {
    return (await this.todasLasInstancias()).map((x) => texto(o(x.Chatwoot).nameInbox)).filter((x): x is string => !!x);
  }

  /** El estado real (en memoria de Evolution); `null` si la instancia no existe (404). */
  async estadoDe(instancia: string): Promise<EstadoNumero | 'desconocido' | null> {
    const r = await pedirEvolution(this.evolution, 'GET', `/instance/connectionState/${instancia}`, undefined, 10_000);
    if (r.estado === 404) return null;
    if (r.estado < 200 || r.estado >= 300 || r.roto) throw this.fallo('leer el estado del número', r);
    // Sin estado en memoria (instancia en la base pero sin cargar): «desconocido», quien llama decide.
    return normalizarEstado(o(o(r.cuerpo).instance).state) ?? 'desconocido';
  }

  // ── Chatwoot ───────────────────────────────────────────────────────────────

  /** Las bandejas de la cuenta con el token del CRM (solo GET); solo id, nombre, tipo y webhook. */
  async leerBandejas(): Promise<BandejaChatwoot[]> {
    let r: Obj;
    try {
      r = await api(this.cuenta, '/inboxes');
    } catch (e) {
      throw new ErrorChatwootNoDisponible(`No pudimos leer las líneas de Chatwoot: ${(e as Error).message}`);
    }
    const lista = Array.isArray(r.payload) ? (r.payload as unknown[]).map(o) : [];
    return lista
      .filter((b) => Number.isInteger(Number(b.id)) && Number(b.id) > 0)
      .map((b) => ({ id: Number(b.id), nombre: String(b.name ?? ''), tipo: String(b.channel_type ?? ''), webhook: texto(b.webhook_url) }));
  }

  // ── Quitar número ──────────────────────────────────────────────────

  /**
   * Qué número se quita, antes de tocar nada. La bandeja es la que `crm/bandejas-qr.ts` reconoce como la de ESTA instancia
   * (su webhook). Si Evolution la nombra como una bandeja de Chatwoot que no es esa (una oficial u otra por QR): 422
   * y no se toca. Ni instancia, ni bandeja, ni un quitar anterior a medias: 404.
   */
  async objetivo(instancia: string): Promise<ObjetivoQuitar> {
    const [instancias, bandejas] = await Promise.all([this.leerInstancias(), this.leerBandejas()]);
    const ev = instancias.find((i) => i.instancia === instancia) ?? null;
    const bandeja = bandejas.find((b) => instanciaDeBandeja({ canal: b.tipo, webhook: b.webhook }) === instancia) ?? null;
    if (!bandeja && ev?.nombreBandeja && bandejas.some((b) => b.nombre === ev.nombreBandeja)) {
      throw new ErrorValidacion('Esa no es una línea por QR de este número: no se cambia desde aquí.', [
        { campo: 'bandeja', mensaje: 'No es la línea por QR de este negocio.' },
      ]);
    }
    const anterior = bandeja ? null : await this.quitarAnterior(instancia);
    if (!ev && !bandeja && !anterior) throw new ErrorNoEncontrado('Ese número no existe.');
    return { instancia, nombre: bandeja?.nombre || ev?.nombreBandeja || instancia, enEvolution: !!ev, bandeja, anterior };
  }

  /** El último `numero_qr_quitar_iniciado` de la instancia sin `numero_qr_quitado` detrás (`quitar-linea.ts`). */
  quitarAnterior(instancia: string): Promise<ObjetivoQuitar['anterior']> {
    return this.piezas.anterior('numero_qr_quitar_iniciado', 'numero_qr_quitado', 'instancia', instancia);
  }

  /** El plan (`quitar-linea.ts`): los leads que nacieron en la bandeja son los de `utm_origen = 'whatsapp_qr'`. */
  planificar(obj: ObjetivoQuitar): Promise<PlanQuitar> {
    return this.piezas.planificar(obj.bandeja?.id ?? null, obj.anterior, ORIGEN_LEAD_QR);
  }

  /** Paso 1: logout en Evolution (que no entre nada nuevo mientras se borra). 400 «not connected» o 404: ya estaba. */
  async pasoDesconectar(obj: ObjetivoQuitar): Promise<EstadoPaso> {
    if (!obj.enEvolution) return 'ya_estaba';
    const r = await pedirEvolution(this.evolution, 'DELETE', `/instance/logout/${obj.instancia}`, undefined, 20_000);
    if (r.estado >= 200 && r.estado < 300) return 'hecho';
    if (r.estado === 404 || r.estado === 400) return 'ya_estaba';
    throw this.fallo('desconectar el número', r);
  }

  /** Paso 2: en Chatwoot, los contactos que solo estaban en esta bandeja y, al final, la bandeja (con sus conversaciones). */
  pasoChatwoot(obj: ObjetivoQuitar, plan: PlanQuitar): Promise<{ estado: EstadoPaso; contactosBorrados: number }> {
    return this.piezas.borrarEnChatwoot(obj.bandeja?.id ?? null, plan);
  }

  /** Paso 3: en el CRM, cada lead del plan con el mismo borrado que `lead:eliminar` y su fila `lead_eliminado`. */
  pasoCrm(obj: ObjetivoQuitar, plan: PlanQuitar, quien: QuienQuita): Promise<{ estado: EstadoPaso; leadsBorrados: number }> {
    return this.piezas.borrarEnCrm(plan, {
      origen: 'numero_qr_quitado',
      instancia: obj.instancia,
      bandejaId: plan.bandejaId,
      chatwootUsuarioId: quien.chatwootUsuarioId,
      ...(quien.actorId ? { actorId: quien.actorId, desde: 'conexiones' } : {}),
    });
  }

  /** Paso 4, el último (el número sigue en la lista hasta que lo demás está hecho): borrar la instancia en Evolution. */
  async pasoEvolution(obj: ObjetivoQuitar): Promise<EstadoPaso> {
    if (!obj.enEvolution) return 'ya_estaba';
    const r = await pedirEvolution(this.evolution, 'DELETE', `/instance/delete/${obj.instancia}`, undefined, 20_000);
    if (r.estado === 404) return 'ya_estaba';
    if (r.estado < 200 || r.estado >= 300 || r.roto) throw this.fallo('borrar el número en Evolution', r);
    return 'hecho';
  }

  // ── Quitar número: resumen y ejecución (sin la puerta) ─────────────────────

  /** lo que borraría «Quitar número», con los conteos reales (no toca nada). */
  async resumenQuitar(instancia: string): Promise<ResumenQuitar> {
    const obj = await this.objetivo(instancia);
    const plan = await this.planificar(obj);
    return { instancia, nombre: obj.nombre, bandejaId: plan.bandejaId, conversaciones: plan.conversaciones, leads: plan.leads.length, contactos: plan.contactosBorrar.length };
  }

  /** «Quitar número» con la confirmación (el nombre tal cual); un segundo a la vez sobre el mismo número, 409. */
  async quitar(instancia: string, confirmacion: unknown, quien: QuienQuita): Promise<InformeQuitar> {
    if (NucleoNumerosQr.quitando.has(instancia)) throw new ErrorConflicto('Ya se está quitando ese número. Espera a que termine.');
    NucleoNumerosQr.quitando.add(instancia);
    try {
      const obj = await this.objetivo(instancia);
      if (typeof confirmacion !== 'string' || clave(confirmacion) !== clave(obj.nombre)) {
        throw new ErrorConfirmacionQuitar({ confirmacion: `Para confirmar, escribe el nombre del número tal cual: «${obj.nombre}».` });
      }
      return await this.ejecutarQuitar(obj, quien);
    } finally {
      NucleoNumerosQr.quitando.delete(instancia);
    }
  }


  async ejecutarQuitar(obj: ObjetivoQuitar, quien: QuienQuita): Promise<InformeQuitar> {
    const pasos: InformeQuitar['pasos'] = (['desconectar', 'chatwoot', 'crm', 'evolution'] as PasoQuitar[]).map((paso) => ({ paso, estado: 'pendiente', detalle: null }));
    const conteos: InformeQuitar['conteos'] = { conversaciones: 0, contactosBorrados: 0, contactosConservados: 0, leadsBorrados: 0, leadsConservados: 0 };
    let plan: PlanQuitar | null = null;
    const correr = async (i: number, trabajo: () => Promise<EstadoPaso>): Promise<boolean> => {
      const paso = pasos[i]!;
      try {
        paso.estado = await trabajo();
        return true;
      } catch (e) {
        paso.estado = 'fallo';
        paso.detalle = e instanceof ErrorAplicacion ? e.message : 'Error inesperado del CRM.';
        if (!(e instanceof ErrorAplicacion)) this.registro.error(`Quitar ${obj.instancia}, paso ${paso.paso}: ${(e as Error).message}`);
        return false;
      }
    };
    const ok =
      (await correr(0, () => this.pasoDesconectar(obj))) &&
      (await correr(1, async () => {
        // El plan, con el número ya desconectado: nada nuevo entra entre el plan y el borrado.
        const p = await this.planificar(obj);
        plan = p;
        conteos.conversaciones = p.conversaciones;
        conteos.contactosConservados = p.contactosConservados;
        conteos.leadsConservados = p.leadsConservados;
        // Antes de borrar nada en Chatwoot: si esto no se escribe, no se sigue (sin él no se podría terminar un reintento).
        await this.auditar(
          'numero_qr_quitar_iniciado',
          quien,
          obj.instancia,
          { bandejaId: p.bandejaId, leads: p.leads, conversaciones: p.conversaciones, contactos: p.contactosBorrar.length },
          true,
        );
        const r = await this.pasoChatwoot(obj, p);
        conteos.contactosBorrados = r.contactosBorrados;
        return r.estado;
      })) &&
      (await correr(2, async () => {
        const r = await this.pasoCrm(obj, plan as PlanQuitar, quien);
        conteos.leadsBorrados = r.leadsBorrados;
        return r.estado;
      })) &&
      (await correr(3, () => this.pasoEvolution(obj)));
    const bandejaId = (plan as PlanQuitar | null)?.bandejaId ?? obj.bandeja?.id ?? obj.anterior?.bandejaId ?? null;
    this.registro.log(
      `número ${obj.instancia} ${ok ? 'QUITADO' : 'quitado A MEDIAS'} (${textoQuien(quien)}): ` +
        pasos.map((p) => `${p.paso}=${p.estado}`).join(' ') +
        ` · conversaciones=${conteos.conversaciones} contactos=${conteos.contactosBorrados} leads=${conteos.leadsBorrados}`,
    );
    await this.auditar(ok ? 'numero_qr_quitado' : 'numero_qr_quitar_incompleto', quien, obj.instancia, {
      bandejaId,
      ...conteos,
      pasos: Object.fromEntries(pasos.map((p) => [p.paso, p.estado])),
    });
    return { completo: ok, pasos, conteos };
  }

  /**
   * La auditoría del CRM. Si falla, lo hecho se queda y queda en el log. Sin nombre de bandeja, número ni secretos.
   * `estricta` (`numero_qr_quitar_iniciado`): si no se puede escribir, lanza, y lo que venía detrás no se hace.
   */
  async auditar(accion: string, actor: number | QuienQuita, instancia: string, datos: Record<string, unknown>, estricta = false): Promise<void> {
    const quien = comoQuien(actor);
    if (!this.db || !this.auditor) {
      this.registro.error(`sin auditoría (el módulo no tiene BaseDatos o Auditor): ${accion} ${instancia} por el ${textoQuien(quien)}`);
      if (estricta) throw new Error(`sin auditoría para ${accion}`);
      return;
    }
    try {
      const cuentaId = await this.piezas.cuentaDelCrm();
      await this.auditor.registrar({
        cuentaId,
        actorId: quien.actorId,
        accion,
        recurso: 'numero_whatsapp_qr',
        recursoId: null,
        solicitudId: randomUUID(),
        despues: { chatwootUsuarioId: quien.chatwootUsuarioId, instancia, ...datos, ...(quien.actorId ? { desde: 'conexiones' } : {}) },
      });
    } catch (e) {
      this.registro.error(`No se pudo auditar ${accion} (${instancia}, ${textoQuien(quien)}): ${(e as Error).message}`);
      if (estricta) throw e;
    }
  }
}
@Controller('chatwoot-botones/numeros-qr')
@UseFilters(FiltroNumerosQr)
export class ControladorNumerosQr implements OnModuleInit, OnModuleDestroy {
  private readonly registro = new Logger('NumerosQr');
  /** las instancias cuya bandeja se está activando ahora (qr, lista y vigilante a la vez: una sola bandeja). */
  private readonly activando = new Set<string>();
  private temporizador: NodeJS.Timeout | null = null;
  private vigilando = false;
  /** La última fila de `numero_qr_qr_pedido` de cada instancia (AUDITORIA_QR_CADA_MS). */
  private readonly qrAuditado = new Map<string, number>();

  constructor(
    @Optional() @Inject(OPCIONES_NUMEROS_QR) private readonly opciones?: OpcionesNumerosQr,
    @Optional() @Inject(BaseDatos) private readonly db?: Pick<BaseDatos, 'query' | 'transaccion'>,
    @Optional() @Inject(Auditor) private readonly auditor?: Pick<Auditor, 'registrar'>,
    @Optional() @Inject(SincronizadorChatwoot) private readonly sincronizador?: Pick<SincronizadorChatwoot, 'estado' | 'todas'>,
  ) {}

  private nucleoInterno: NucleoNumerosQr | null = null;
  /** el corazón compartido con «Conexiones» (`NucleoNumerosQr`). Solo se usa después de `activo`. */
  private get nucleo(): NucleoNumerosQr {
    this.nucleoInterno ??= new NucleoNumerosQr(this.opciones as OpcionesNumerosQr, this.db, this.auditor, this.sincronizador, this.registro);
    return this.nucleoInterno;
  }

  private get activo(): boolean {
    return !!this.opciones?.activo && !!this.opciones.evolution && !!this.opciones.cuenta;
  }

  /** el vigilante, cada minuto y solo en la API (`vigilante`), si el panel está encendido. */
  onModuleInit(): void {
    if (!this.activo || !this.opciones?.vigilante) return;
    this.temporizador = setInterval(() => void this.vigilar(), VIGILANTE_NUMEROS_QR_MS);
    this.temporizador.unref?.();
  }

  onModuleDestroy(): void {
    if (this.temporizador) clearInterval(this.temporizador);
    this.temporizador = null;
  }

  // Sin `!`: hay pruebas que leen las propiedades del prototipo (sin-clave-llm.test.ts) y un getter que lanza las rompe.
  // Quien los usa ya pasó por `activo`, que exige las dos.
  private get evolution(): ConexionEvolution {
    return this.opciones?.evolution as ConexionEvolution;
  }

  private get cuenta(): CuentaChatwoot {
    return this.opciones?.cuenta as CuentaChatwoot;
  }

  // ── La bandeja nace al conectar ────────────────────────────────────

  /** La bandeja de una instancia: la de su webhook (`crm/bandejas-qr.ts`) o, si no, la que lleva su `nameInbox`. */
  private bandejaDe(i: InstanciaEvolution, bandejas: BandejaChatwoot[]): BandejaChatwoot | undefined {
    return (
      bandejas.find((b) => instanciaDeBandeja({ canal: b.tipo, webhook: b.webhook }) === i.instancia) ??
      (i.nombreBandeja ? bandejas.find((b) => b.nombre === i.nombreBandeja) : undefined)
    );
  }

  /**
   * un número que ya está `open` y no tiene su bandeja → `POST /chatwoot/set/:instancia` con `autoCreate: true` y el
   * nombre guardado al crearlo (`Chatwoot.nameInbox`); Evolution crea la bandeja y espera a tenerla (CS#L113-L131). Una
   * bandeja con su webhook: ya estaba, no se toca (las de antes). Una bandeja con ese nombre
   * que NO es la suya: no se llama (Evolution se engancharía a ella, CS#L213-L222) y queda en el log. Lanza si Evolution
   * falla; quien llama decide (el vigilante vuelve a intentarlo al minuto siguiente).
   */
  private async asegurarBandeja(i: InstanciaEvolution, bandejas: BandejaChatwoot[], chatwootUsuarioId: number | null): Promise<'ya_estaba' | 'creada' | 'pendiente'> {
    if (bandejas.some((b) => instanciaDeBandeja({ canal: b.tipo, webhook: b.webhook }) === i.instancia)) return 'ya_estaba';
    if (!i.nombreBandeja) {
      this.registro.warn(`número ${i.instancia} conectado sin nombre de bandeja en Evolution: no se crea ninguna`);
      return 'pendiente';
    }
    const nombre = i.nombreBandeja;
    if (bandejas.some((b) => b.nombre === nombre)) {
      this.registro.warn(`número ${i.instancia} conectado, pero ya hay en Chatwoot otra bandeja con su nombre: no se engancha a ella`);
      return 'pendiente';
    }
    if (this.activando.has(i.instancia)) return 'pendiente';
    this.activando.add(i.instancia);
    try {
      const c = this.evolution;
      const r = await pedirEvolution(
        c,
        'POST',
        `/chatwoot/set/${i.instancia}`,
        {
          enabled: true,
          accountId: this.cuenta.accountId,
          token: c.chatwootToken,
          url: c.chatwootUrl,
          signMsg: false,
          reopenConversation: true,
          conversationPending: false,
          importContacts: false,
          importMessages: false,
          mergeBrazilContacts: false,
          nameInbox: nombre,
          autoCreate: true,
          organization: ORGANIZACION_CHATWOOT,
        },
        30_000,
      );
      if (r.estado === 404) return 'pendiente';
      // 201 = hecho; la respuesta repite el token de Chatwoot: no se lee ni se reenvía.
      if (r.estado < 200 || r.estado >= 300) throw this.nucleo.fallo('crear la bandeja del número', r);
      const creada = (await this.nucleo.leerBandejas()).find((b) => instanciaDeBandeja({ canal: b.tipo, webhook: b.webhook }) === i.instancia);
      if (!creada) {
        this.registro.warn(`Evolution aceptó la bandeja de ${i.instancia}, pero aún no está en Chatwoot: se vuelve a mirar`);
        return 'pendiente';
      }
      this.registro.log(`número ${i.instancia} conectado: bandeja ${creada.id} CREADA en Chatwoot`);
      await this.nucleo.auditar('numero_qr_bandeja_creada', quienDe(chatwootUsuarioId), i.instancia, { bandejaId: creada.id });
      return 'creada';
    } finally {
      this.activando.delete(i.instancia);
    }
  }

  /** Igual que `asegurarBandeja`, sin lanzar: un fallo queda en el log y lo repite el vigilante. */
  private async asegurarBandejaSinFallar(i: InstanciaEvolution, bandejas: BandejaChatwoot[] | null, chatwootUsuarioId: number | null): Promise<void> {
    try {
      await this.asegurarBandeja(i, bandejas ?? (await this.nucleo.leerBandejas()), chatwootUsuarioId);
    } catch (e) {
      this.registro.warn(`No se pudo crear la bandeja de ${i.instancia}: ${(e as Error).message}`);
    }
  }

  /**
   * borra un número que NUNCA se conectó («Cancelar» del panel o el vigilante), con el servicio de «Quitar
   * número» (`NucleoNumerosQr.ejecutarQuitar`, el mismo de para Chatwoot y «Conexiones»). No toca uno que se conectó
   * alguna vez (`ownerJid`), que esté `open` o cuya bandeja tenga conversaciones (solo pueden ser de antes): así
   * no se borra ningún contacto ni lead. Comparte con «Quitar número» el candado `NucleoNumerosQr.quitando`.
   */
  private async descartar(
    instancia: string,
    chatwootUsuarioId: number | null,
    motivo: 'cancelado' | 'abandonado',
  ): Promise<{ resultado: 'borrado' | 'a_medias' | 'conectado' | 'con_conversaciones' | 'ocupado' | 'no_existe'; informe?: InformeQuitar }> {
    if (NucleoNumerosQr.quitando.has(instancia)) return { resultado: 'ocupado' };
    NucleoNumerosQr.quitando.add(instancia);
    try {
      const ev = (await this.nucleo.leerInstancias()).find((i) => i.instancia === instancia);
      if (!ev) return { resultado: 'no_existe' };
      const real = await this.nucleo.estadoDe(instancia);
      if (real === null) return { resultado: 'no_existe' };
      if (ev.ownerJid || real === 'open' || real === 'desconocido') return { resultado: 'conectado' };
      const obj = await this.nucleo.objetivo(instancia);
      if (obj.bandeja && (await this.nucleo.piezas.conversacionesDeBandeja(obj.bandeja.id)).total > 0) return { resultado: 'con_conversaciones' };
      const quien = quienDe(chatwootUsuarioId);
      const informe = await this.nucleo.ejecutarQuitar(obj, quien);
      const minutos = motivo === 'abandonado' ? { minutos: this.opciones?.abandonoMin ?? 0 } : {};
      await this.nucleo.auditar(motivo === 'cancelado' ? 'numero_qr_cancelado' : 'numero_qr_abandonado', quien, instancia, {
        completo: informe.completo,
        bandejaId: obj.bandeja?.id ?? null,
        ...minutos,
      });
      return { resultado: informe.completo ? 'borrado' : 'a_medias', informe };
    } finally {
      NucleoNumerosQr.quitando.delete(instancia);
    }
  }

  /**
   * cada minuto: a los números `open` sin bandeja se les crea (por si se cerró el panel justo al escanear) y los que
   * se crearon aquí y no se conectaron en `abandonoMin` minutos se borran (`descartar`). Nunca dos vueltas a la vez. Un
   * fallo con un número no para a los demás. Devuelve lo que hizo (para las pruebas y el log).
   */
  async vigilar(ahora = Date.now()): Promise<{ bandejas: string[]; borrados: string[] }> {
    const hecho = { bandejas: [] as string[], borrados: [] as string[] };
    if (!this.activo || this.vigilando) return hecho;
    this.vigilando = true;
    try {
      const [instancias, bandejas] = await Promise.all([this.nucleo.leerInstancias(), this.nucleo.leerBandejas()]);
      const limiteMs = (this.opciones?.abandonoMin ?? 0) * 60_000;
      for (const i of instancias) {
        try {
          const real = await this.nucleo.estadoDe(i.instancia);
          if (real === 'open') {
            if ((await this.asegurarBandeja(i, bandejas, null)) === 'creada') hecho.bandejas.push(i.instancia);
            continue;
          }
          if (!limiteMs || real === null || real === 'desconocido' || i.ownerJid || i.creadaEn === null || ahora - i.creadaEn < limiteMs) continue;
          const r = await this.descartar(i.instancia, null, 'abandonado');
          if (r.resultado === 'borrado') hecho.borrados.push(i.instancia);
          if (r.resultado === 'con_conversaciones') this.registro.warn(`número ${i.instancia} sin conectar con conversaciones en su bandeja: no se borra solo`);
        } catch (e) {
          this.registro.warn(`Vigilante, número ${i.instancia}: ${(e as Error).message}`);
        }
      }
    } catch (e) {
      this.registro.warn(`Vigilante de números por QR: ${(e as Error).message}`);
    } finally {
      this.vigilando = false;
    }
    if (hecho.bandejas.length || hecho.borrados.length) {
      this.registro.log(`vigilante: bandejas creadas ${hecho.bandejas.length}, números sin conectar borrados ${hecho.borrados.length}`);
    }
    return hecho;
  }

  /** La persona de Chatwoot que llama; 401 si la sesión no vale para esta cuenta, 502 si Chatwoot no contesta. */
  private async identificar(peticion: PeticionConCabeceras): Promise<PersonaDeChatwoot> {
    let persona: PersonaDeChatwoot | null;
    try {
      persona = await quienEnChatwoot(this.cuenta.baseUrl, this.cuenta.accountId, sesionDeCabeceras((n) => peticion.headers[n]));
    } catch (e) {
      throw new ErrorChatwootNoDisponible(`No pudimos comprobar la sesión en Chatwoot: ${(e as Error).message}`);
    }
    if (!persona) throw new ErrorNoAutenticado('Sesión de Chatwoot no válida para esta cuenta.');
    return persona;
  }

  /** el permiso del CRM (con vínculo) o el respaldo del servidor (sin vínculo); `quien-conecta.ts`. */
  private permitido(persona: PersonaDeChatwoot) {
    return decidirQuienConecta(this.db, persona, this.opciones?.usuarios ?? []);
  }

  /** Apagado: 404 sin preguntar a nadie. Encendido: sesión (401) y permiso (403, con el motivo). */
  private async puerta(peticion: PeticionConCabeceras): Promise<PersonaDeChatwoot> {
    if (!this.activo) throw new ErrorNoEncontrado();
    const persona = await this.identificar(peticion);
    const decision = await this.permitido(persona);
    if (!decision.permitido) throw new ErrorProhibido(decision.motivo ?? 'No puedes conectar números de WhatsApp.');
    return persona;
  }

  // ── Rutas ──────────────────────────────────────────────────────────────────

  @Get()
  @Publico()
  @Header('Cache-Control', 'no-store')
  async listar(@Req() peticion: PeticionConCabeceras): Promise<EstadoNumerosQr> {
    if (!this.activo) return { activo: false };
    const persona = await this.identificar(peticion);
    if (!(await this.permitido(persona)).permitido) return { activo: false };
    const [instancias, bandejas] = await Promise.all([this.nucleo.leerInstancias(), this.nucleo.leerBandejas()]);
    const numeros = await Promise.all(
      instancias.map(async (i): Promise<NumeroQr> => {
        // El estado en memoria; si no se puede leer, el guardado en la base (mejor algo que nada en una lista).
        let estado: EstadoNumero;
        try {
          const real = await this.nucleo.estadoDe(i.instancia);
          estado = real === null || real === 'desconocido' ? (i.estadoGuardado ?? 'close') : real;
        } catch {
          estado = i.estadoGuardado ?? 'close';
        }
        // la misma regla que usa el CRM para saber qué bandeja es de un número por QR (`crm/bandejas-qr.ts`).
        let bandeja = this.bandejaDe(i, bandejas);
        const abierto = estado === 'open';
        // conectado y sin bandeja → se crea ahora (y se enseña si ya está).
        if (abierto && !bandeja) {
          await this.asegurarBandejaSinFallar(i, bandejas, persona.id);
          bandeja = this.bandejaDe(i, await this.nucleo.leerBandejas().catch(() => bandejas));
        }
        return {
          instancia: i.instancia,
          nombre: bandeja?.nombre || i.nombreBandeja || i.instancia,
          bandejaId: bandeja?.id ?? null,
          estado,
          numero: abierto ? digitosDeJid(i.ownerJid) : null,
          perfil: abierto ? i.perfil : null,
        };
      }),
    );
    numeros.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es') || a.instancia.localeCompare(b.instancia));
    return { activo: true, numeros, maximo: this.opciones?.maximo ?? MAXIMO_NUMEROS_QR_POR_DEFECTO };
  }

  @Post()
  @Publico()
  @Header('Cache-Control', 'no-store')
  async crear(@Req() peticion: PeticionConCabeceras, @Body() cuerpo: unknown): Promise<{ instancia: string }> {
    const persona = await this.puerta(peticion);
    const nombre = validarNombreNumero(o(cuerpo).nombre);
    // el tope de números por QR (10 por defecto, `CRM_NUMEROS_QR_MAX`), contado en Evolution (también los que
    // aún esperan el escaneo).
    const maximo = this.opciones?.maximo ?? MAXIMO_NUMEROS_QR_POR_DEFECTO;
    if ((await this.nucleo.leerInstancias()).length >= maximo) {
      throw new ErrorConflicto(`Ya hay ${maximo} de ${maximo} números por QR. Quita uno para conectar otro.`);
    }
    // Evolution se engancha a una bandeja que ya se llame así (y la busca siempre por nombre): ni en Chatwoot, ni
    // pendiente de crear en Evolution (la bandeja se crea en segundo plano).
    const [bandejas, enEvolution] = await Promise.all([this.nucleo.leerBandejas(), this.nucleo.nombresEnEvolution()]);
    const buscado = clave(nombre);
    if (bandejas.some((b) => clave(b.nombre) === buscado) || enEvolution.some((n) => clave(n) === buscado)) {
      throw new ErrorNombreNumeroQr({ nombre: 'Ya hay una línea con ese nombre en Chatwoot. Usa otro nombre.' });
    }
    const instancia = `qr-${randomBytes(8).toString('hex')}`;
    const c = this.evolution;
    const r = await pedirEvolution(
      c,
      'POST',
      '/instance/create',
      {
        instanceName: instancia,
        integration: 'WHATSAPP-BAILEYS',
        qrcode: true,
        groupsIgnore: true,
        rejectCall: false,
        alwaysOnline: false,
        readMessages: false,
        readStatus: false,
        syncFullHistory: false,
        chatwootAccountId: this.cuenta.accountId,
        chatwootToken: c.chatwootToken,
        chatwootUrl: c.chatwootUrl,
        chatwootSignMsg: false,
        chatwootReopenConversation: true,
        chatwootConversationPending: false,
        chatwootImportContacts: false,
        chatwootImportMessages: false,
        chatwootNameInbox: nombre,
        // sin bandeja hasta que el número quede `open` (IC#L247 → CS#L116); la crea `asegurarBandeja`.
        chatwootAutoCreate: false,
        chatwootOrganization: ORGANIZACION_CHATWOOT,
        chatwootMergeBrazilContacts: false,
      },
      30_000,
    );
    // 2xx = creada (la respuesta lleva la clave de la instancia y el token de Chatwoot: no se lee ni se reenvía).
    if (r.estado < 200 || r.estado >= 300) throw this.nucleo.fallo('crear el número', r);
    this.registro.log(`número ${instancia} CREADO por el usuario ${persona.id} de Chatwoot (la bandeja se crea cuando quede conectado)`);
    await this.nucleo.auditar('numero_qr_creado', persona.id, instancia, {});
    return { instancia };
  }

  @Get(':instancia/qr')
  @Publico()
  @Header('Cache-Control', 'no-store')
  async qr(@Req() peticion: PeticionConCabeceras, @Param('instancia') crudo: string): Promise<{ estado: EstadoNumero; qr: string | null }> {
    const persona = await this.puerta(peticion);
    const instancia = validarInstancia(crudo);
    const antes = await this.nucleo.estadoDe(instancia);
    if (antes === null) throw new ErrorNoEncontrado('Ese número no existe en Evolution.');
    if (antes === 'open') {
      await this.bandejaAlConectar(instancia, persona.id);
      return { estado: 'open', qr: null };
    }

    const r = await pedirEvolution(this.evolution, 'GET', `/instance/connect/${instancia}`, undefined, 20_000);
    if (r.estado === 404) throw new ErrorNoEncontrado('Ese número no existe en Evolution.');
    if (r.estado < 200 || r.estado >= 300 || r.roto) throw this.nucleo.fallo('pedir el QR', r);
    const datos = o(r.cuerpo);
    if (datos.error === true) {
      this.registro.warn(`Evolution no pudo iniciar la conexión de ${instancia}: ${detalleDeEvolution(r.cuerpo, [this.evolution.apiKey, this.evolution.chatwootToken])}`);
      throw new ErrorEvolutionNoDisponible('El servicio de números por QR no pudo iniciar la conexión del número. Vuelve a intentarlo en un momento.');
    }
    let qr: string | null = null;
    if (datos.base64 !== undefined && datos.base64 !== null && datos.base64 !== '') {
      if (typeof datos.base64 !== 'string' || datos.base64.length > MAX_QR || !QR_PNG.test(datos.base64)) {
        throw new ErrorEvolutionNoDisponible('El servicio de números por QR mandó un código QR que no se puede leer. Genera otro.');
      }
      qr = datos.base64;
    }
    // Tras `connect` el estado cambia (close → connecting, o ya open): se vuelve a leer en vez de suponerlo.
    const despues = normalizarEstado(o(datos.instance).state) === 'open' ? 'open' : await this.nucleo.estadoDe(instancia);
    if (despues === null) throw new ErrorNoEncontrado('Ese número no existe en Evolution.');
    const estado: EstadoNumero = despues === 'desconocido' ? (qr ? 'connecting' : 'close') : despues;
    if (estado === 'open') {
      qr = null;
      await this.bandejaAlConectar(instancia, persona.id);
    }
    await this.auditarQr(persona.id, instancia, estado, qr !== null);
    return { estado, qr };
  }

  /** el QR dice `open` → la bandeja, si falta (sin lanzar: el panel enseña «¡Conectado!» igual). */
  private async bandejaAlConectar(instancia: string, chatwootUsuarioId: number): Promise<void> {
    try {
      const i = (await this.nucleo.leerInstancias()).find((x) => x.instancia === instancia);
      if (i) await this.asegurarBandejaSinFallar(i, null, chatwootUsuarioId);
    } catch (e) {
      this.registro.warn(`No se pudo mirar la bandeja de ${instancia}: ${(e as Error).message}`);
    }
  }

  /**
   * «Cancelar» en la vista del QR (o cerrarla sin escanear): borra al momento un número que nunca se conectó, con
   * el servicio de «Quitar número». Si ya se conectó: 409 (para eso está «Quitar número», que pide confirmación).
   */
  @Post(':instancia/cancelar')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async cancelar(@Req() peticion: PeticionConCabeceras, @Param('instancia') crudo: string): Promise<{ cancelado: boolean }> {
    const persona = await this.puerta(peticion);
    const instancia = validarInstancia(crudo);
    const r = await this.descartar(instancia, persona.id, 'cancelado');
    if (r.resultado === 'no_existe') throw new ErrorNoEncontrado('Ese número no existe en Evolution.');
    if (r.resultado === 'ocupado') throw new ErrorConflicto('Ya se está quitando ese número. Espera a que termine.');
    if (r.resultado === 'conectado' || r.resultado === 'con_conversaciones') {
      throw new ErrorConflicto('Este número ya se conectó. Para quitarlo usa «Quitar número» en la lista.');
    }
    this.registro.log(`número ${instancia} CANCELADO sin conectar (usuario ${persona.id} de Chatwoot)${r.resultado === 'a_medias' ? ', a medias' : ''}`);
    return { cancelado: r.resultado === 'borrado' };
  }

  @Post(':instancia/desconectar')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async desconectar(@Req() peticion: PeticionConCabeceras, @Param('instancia') crudo: string): Promise<{ estado: 'close' }> {
    const persona = await this.puerta(peticion);
    const instancia = validarInstancia(crudo);
    const r = await pedirEvolution(this.evolution, 'DELETE', `/instance/logout/${instancia}`, undefined, 20_000);
    if (r.estado === 404) throw new ErrorNoEncontrado('Ese número no existe en Evolution.');
    let resultado: 'desconectado' | 'ya-desconectado';
    if (r.estado >= 200 && r.estado < 300 && !r.roto) {
      resultado = 'desconectado';
    } else if (r.estado >= 200 && r.estado < 300) {
      // 2xx con un cuerpo que no es JSON: no se da por bueno a ciegas; se mira el estado (si también falla, 502).
      if ((await this.nucleo.estadoDe(instancia)) !== 'close') throw this.nucleo.fallo('desconectar el número', r);
      resultado = 'desconectado';
    } else if (r.estado === 400) {
      // Evolution da 400 si ya estaba en `close` (IC#L436-L441): se comprueba antes de darlo por bueno.
      const ahora = await this.nucleo.estadoDe(instancia);
      if (ahora === null) throw new ErrorNoEncontrado('Ese número no existe en Evolution.');
      if (ahora !== 'close') throw this.nucleo.fallo('desconectar el número', r);
      resultado = 'ya-desconectado';
    } else {
      throw this.nucleo.fallo('desconectar el número', r);
    }
    this.registro.log(`número ${instancia} ${resultado === 'desconectado' ? 'DESCONECTADO' : 'ya estaba desconectado'} (usuario ${persona.id} de Chatwoot)`);
    await this.nucleo.auditar('numero_qr_desconectado', persona.id, instancia, { resultado });
    return { estado: 'close' };
  }

  /** lo que borraría «Quitar número», con los conteos reales (no toca nada). */
  @Get(':instancia/quitar')
  @Publico()
  @Header('Cache-Control', 'no-store')
  async resumenQuitar(@Req() peticion: PeticionConCabeceras, @Param('instancia') crudo: string): Promise<ResumenQuitar> {
    await this.puerta(peticion);
    return this.nucleo.resumenQuitar(validarInstancia(crudo));
  }

  /**
   * «Quitar número». Desvincula el número y borra lo asociado, en este orden y parando en el primer fallo:
   * 1. logout en Evolution; 2. en Chatwoot, los contactos que solo tenían conversaciones en la bandeja y la bandeja (sus
   * conversaciones y mensajes los borra Chatwoot en segundo plano); 3. en el CRM, los leads que nacieron en ella sin
   * actividad en otra línea, como `lead:eliminar`; 4. la instancia en Evolution. Todo es idempotente: si algo falla, el
   * informe dice qué quedó hecho, el número sigue en la lista y se puede repetir. Auditoría: `numero_qr_quitar_iniciado`
   * (la bandeja y los ids de los leads, para poder terminar si la bandeja ya no está), un `lead_eliminado` por lead y
   * `numero_qr_quitado` (o `numero_qr_quitar_incompleto`) con los conteos. Sin nombres ni números.
   */
  @Post(':instancia/quitar')
  @Publico()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async quitar(@Req() peticion: PeticionConCabeceras, @Param('instancia') crudo: string, @Body() cuerpo: unknown): Promise<InformeQuitar> {
    const persona = await this.puerta(peticion);
    return this.nucleo.quitar(validarInstancia(crudo), o(cuerpo).confirmacion, { chatwootUsuarioId: persona.id, actorId: null });
  }

  // ── Auditoría ──────────────────────────────────────────────────────────────

  /** Como mucho una fila por instancia cada AUDITORIA_QR_CADA_MS. */
  private async auditarQr(chatwootUsuarioId: number, instancia: string, estado: EstadoNumero, conQr: boolean): Promise<void> {
    const ahora = Date.now();
    for (const [i, t] of this.qrAuditado) if (ahora - t >= AUDITORIA_QR_CADA_MS) this.qrAuditado.delete(i);
    if (this.qrAuditado.has(instancia)) return;
    this.qrAuditado.set(instancia, ahora);
    await this.nucleo.auditar('numero_qr_qr_pedido', chatwootUsuarioId, instancia, { estado, conQr });
  }

}
