/**
 * H2 · El agente lee lo que pasó en Chatwoot antes de decidir.
 *
 * Al historial del modelo (Redis volátil, `llm/historial.ts`) solo llegaba lo
 * que pasaba por el agente: sus turnos y sus respuestas. Lo que una asesora le
 * escribió al cliente, o lo que ella contestó mientras la atendía una
 * persona, vive solo en Chatwoot: el agente retomaba sin saber qué se prometió
 * o qué se preguntó.
 *
 * El token del agent bot no puede leer mensajes (`BOT_ACCESSIBLE_ENDPOINTS`
 * solo permite `messages#create`, Chatwoot v4.17.1
 * `app/controllers/concerns/access_token_auth_helper.rb:2-7`); se lee con el
 * token del usuario técnico de lectura «Agente IA (lectura)», rol agente
 * Ese token NO es de solo lectura: en Chatwoot CE el rol agente lee y
 * edita todos los contactos de la cuenta (`app/policies/contact_policy.rb`) y
 * escribe en las conversaciones de sus bandejas. El agente solo lo usa para
 * `GET …/messages` (`ChatwootBot.leerMensajes`); el riesgo residual es su
 * filtración (vive solo en `/opt/agente-ia/.env`, 600, y nunca se imprime).
 *
 * Qué entra lo decide `planDelHistorial`, pura (se prueba sin red):
 *  · solo lo posterior al último mensaje que el historial ya tiene;
 *  · nunca notas privadas, actividad, plantillas del widget ni salientes que
 *    WhatsApp rechazó (`status: failed`): no son algo que el cliente leyó;
 * salvo dos clases de nota privada. La «nota de campaña» que deja
 *    «Cargar base a Chatwoot» del CRM, con lo que el negocio le mandó a esa
 *    persona por fuera de Chatwoot (Meta no se lo pasa). Entra solo si la
 *    escribió el usuario técnico configurado (`CHATWOOT_AUTOR_NOTAS_CAMPANA`,
 *    por su id: una asesora que copie la marca no la hace pasar) y empieza por
 *    la marca (`MARCA_NOTA_CAMPANA`). Va como autor `campana` y el modelo la ve
 *    como «[Campaña que el negocio le envió a esta persona] …»: es contexto,
 *    nunca fuente de precios, descuentos ni códigos (`H-REGLA-PROMOCIONES` y
 *    `promociones-verificar.ts`, que no la cuentan como publicada). No cuenta
 *    como salida del negocio (no cierra lo pendiente ni es «una asesora
 *    escribió») y tiene su propia ventana ({@link VENTANA_NOTA_CAMPANA_MS}): la
 *    respuesta a una campaña puede llegar semanas después;
 * y las NOTAS INTERNAS DEL EQUIPO: las notas privadas que
 *    escribe una persona del equipo en Chatwoot (`sender.type` `user`, que no
 *    es un usuario técnico ni el autor de las notas de campaña) en esta
 *    conversación, de los últimos 30 días, las 10 más recientes y cada una
 *    recortada (`llm/notas-equipo.ts`). Nunca las del propio agente: las
 *    escribe con el token del bot (`agent_bot`) y, por si acaso, también se
 *    reconocen por sus marcas («Agente de IA…», «La IA continúa (botón…»;
 *    `esNotaDelAgente`). Van como autor `equipo`; como la de campaña, no son
 *    salida del negocio (no cierran lo pendiente ni son «una asesora
 *    escribió») y el modelo las ve en un aviso del sistema, nunca como algo
 *    que el cliente leyó ni como fuente de condiciones;
 *  · los salientes de una persona van marcados «asesora»; los de un usuario
 *    técnico (el CRM, H4), «automático»;
 *  · lo que el cliente escribió después de la última salida (de quien sea)
 *    queda como PENDIENTE: no se importa (lo contestan sus propios turnos) y
 *    sirve a la ráfaga.
 *
 * Forma de `GET /conversations/:id/messages` (v4.17.1,
 * `app/views/api/v1/accounts/conversations/messages/index.json.jbuilder` y
 * `app/views/api/v1/models/_message.json.jbuilder`): `payload` con `id`,
 * `content`, `message_type` (número), `status` (texto), `private`,
 * `created_at` (segundos), `sender.type`, `attachments[].file_type`. Sin
 * parámetros devuelve los 20 más recientes; con `before=<id>`, los 20
 * anteriores (`app/finders/message_finder.rb:46-55`).
 */

/** Un mensaje del índice de Chatwoot, con lo que el plan necesita. */
export interface MensajeHistorial {
  id: number;
  /** 0 entrante, 1 saliente, 2 actividad, 3 plantilla del widget. */
  tipo: number;
  privado: boolean;
  texto: string;
  creadoEnMs: number;
  remitenteTipo: string | null;
  remitenteId: string | null;
  /** `sent`, `delivered`, `read` o `failed`. */
  estado: string | null;
  /** `file_type` de cada adjunto (`image`, `audio`, `video`, `file`, `location`…). */
  adjuntos: string[];
  /**
   * ANUNCIO: el anuncio de Meta de un entrante (`content_attributes.referral`, objeto en la API; anuncio.ts,
   * sin `ctwa_clid`). Ausente si no trae.
   */
  anuncio?: Anuncio;
}

/** `campana`, la nota de campaña del CRM;: `equipo`, una nota interna de una persona del equipo (ver la cabecera). */
export type Autor = 'cliente' | 'asesora' | 'agente' | 'automatico' | 'campana' | 'equipo';

export interface Importado {
  id: number;
  autor: Autor;
  /** En claro: se seudonimiza antes de salir de aquí hacia el historial del modelo. */
  texto: string;
  creadoEnMs: number;
}

export interface PlanHistorial {
  /** Lo que el historial no tenía y ya tuvo respuesta: va al historial del modelo (seudonimizado). */
  importar: Importado[];
  /** Lo que el cliente escribió después de la última salida y antes del mensaje del turno. */
  pendientes: Importado[];
  /** Una persona del equipo (no técnica) le escribió al cliente dentro de la ventana. */
  asesoraEscribio: boolean;
  /** el id de Chatwoot del último mensaje de una persona del equipo, o `null`. */
  ultimaAsesoraId?: number | null;
}

/** Hasta dónde se mira atrás: 7 días. Lo anterior es otra conversación. */
export const VENTANA_HISTORIAL_MS = 7 * 24 * 3_600_000;
/** hasta dónde se mira atrás para la nota de campaña (la respuesta a una campaña puede tardar). */
export const VENTANA_NOTA_CAMPANA_MS = 30 * 24 * 3_600_000;
/** Mensajes que se leen e importan como mucho. */
export const TOPE_HISTORIAL = 50;
/** Plazo de toda la lectura (todas las páginas): si Chatwoot tarda más, el turno sigue sin ella. */
export const PLAZO_HISTORIAL_MS = 1_500;

const ADJUNTOS: Record<string, string> = {
  image: 'una foto',
  audio: 'un audio',
  video: 'un video',
  file: 'un documento',
  location: 'una ubicación',
  contact: 'un contacto',
};

import { MARCA_NOTA_CAMPANA, tieneMarcaCampana } from '../comun/contratos';
import { esNotaDelAgente, recortarNota, TOPE_NOTAS_EQUIPO, VENTANA_NOTAS_EQUIPO_MS } from '../llm/notas-equipo';
import { anuncioDeAtributos, type Anuncio } from './anuncio';

type Objeto = Record<string, unknown>;
const objeto = (valor: unknown): Objeto | null => (valor && typeof valor === 'object' && !Array.isArray(valor) ? (valor as Objeto) : null);

/** El `payload` de `messages#index`, leído. Lo que no tiene id o fecha se descarta. */
export function leerMensajesChatwoot(cuerpo: unknown): MensajeHistorial[] {
  const lista = objeto(cuerpo)?.['payload'];
  if (!Array.isArray(lista)) return [];
  const mensajes: MensajeHistorial[] = [];
  for (const crudo of lista) {
    const m = objeto(crudo);
    const id = Number(m?.['id']);
    const creado = Number(m?.['created_at']);
    if (!m || !Number.isFinite(id) || !Number.isFinite(creado)) continue;
    const remitente = objeto(m['sender']);
    const tipo = m['message_type'];
    const entrante = tipo === 0 || tipo === 'incoming';
    const anuncio = entrante ? anuncioDeAtributos(m['content_attributes']) : null;
    mensajes.push({
      id,
      tipo: typeof tipo === 'number' ? tipo : tipo === 'incoming' ? 0 : tipo === 'outgoing' ? 1 : tipo === 'activity' ? 2 : 3,
      privado: m['private'] === true,
      texto: typeof m['content'] === 'string' ? m['content'] : '',
      creadoEnMs: creado < 1e12 ? creado * 1000 : creado,
      remitenteTipo: typeof remitente?.['type'] === 'string' ? (remitente['type'] as string) : null,
      remitenteId: remitente?.['id'] === undefined || remitente?.['id'] === null ? null : String(remitente['id']),
      estado: typeof m['status'] === 'string' ? m['status'] : null,
      adjuntos: (Array.isArray(m['attachments']) ? m['attachments'] : [])
        .map((a) => objeto(a)?.['file_type'])
        .filter((t): t is string => typeof t === 'string'),
      ...(anuncio ? { anuncio } : {}),
    });
  }
  return mensajes;
}

/** El texto con el que entra un mensaje: el suyo y, si trae adjuntos, cuáles (sin abrirlos). */
export function textoDelMensaje(m: Pick<MensajeHistorial, 'texto' | 'adjuntos' | 'tipo'>): string {
  const tipos = [...new Set(m.adjuntos.map((t) => ADJUNTOS[t] ?? 'un archivo'))];
  const nota = tipos.length ? (m.tipo === 0 ? `[envió ${tipos.join(' y ')}]` : `[se le envió ${tipos.join(' y ')}]`) : '';
  return [m.texto.trim(), nota].filter(Boolean).join(' ');
}

/**
 * ¿es la nota de campaña del CRM? Privada, saliente, de un usuario cuyo id es EXACTAMENTE el configurado y con la
 * marca al principio. Sin autor configurado, ninguna. Pura.
 */
export function esNotaDeCampana(m: Pick<MensajeHistorial, 'privado' | 'tipo' | 'remitenteTipo' | 'remitenteId' | 'texto'>, autorCampana: string | null | undefined): boolean {
  if (!autorCampana) return false;
  return m.privado && m.tipo === 1 && m.remitenteTipo === 'user' && m.remitenteId === autorCampana && tieneMarcaCampana(m.texto);
}

/** el texto de la nota sin la marca («(nombre de la campaña): …»); la marca para el modelo la pone quien importa. */
export function textoDeNotaDeCampana(texto: string): string {
  return texto.trimStart().slice(MARCA_NOTA_CAMPANA.length).trim();
}

/**
 * ¿es una nota interna de una persona del equipo? Privada, saliente, de un usuario de Chatwoot (`user`, con
 * id) que no es un usuario técnico (el CRM, la lectura) ni el autor de las notas de campaña, que no es una nota de campaña
 * y que no lleva una marca del agente (`esNotaDelAgente`). Las del agente salen con el token del bot (`agent_bot`): fuera
 * por el tipo. Pura.
 */
export function esNotaDelEquipo(
  m: Pick<MensajeHistorial, 'privado' | 'tipo' | 'remitenteTipo' | 'remitenteId' | 'texto'>,
  opciones: { tecnicos?: readonly string[]; autorCampana?: string | null } = {},
): boolean {
  if (!m.privado || m.tipo !== 1 || m.remitenteTipo !== 'user' || m.remitenteId === null) return false;
  if ((opciones.tecnicos ?? []).includes(m.remitenteId) || (opciones.autorCampana && m.remitenteId === opciones.autorCampana)) return false;
  const texto = m.texto.trim();
  return texto !== '' && !tieneMarcaCampana(texto) && !esNotaDelAgente(texto);
}

/** Quién escribió un mensaje visible. */
function autorDe(m: MensajeHistorial, tecnicos: readonly string[]): Autor {
  if (m.tipo === 0) return 'cliente';
  if (m.remitenteTipo === 'agent_bot') return 'agente';
  if (m.remitenteTipo === 'user' && m.remitenteId !== null && tecnicos.includes(m.remitenteId)) return 'automatico';
  // Una persona en Chatwoot, o el eco de lo que se escribió desde la app de WhatsApp (sin remitente).
  return 'asesora';
}

export interface OpcionesPlan {
  /** Id de Chatwoot del mensaje del turno: lo de después es de otros turnos. */
  actualId: number;
  /** El id más alto que el historial del modelo ya tiene (`null`: ninguno). */
  ultimoConocido: number | null;
  ahoraMs: number;
  ventanaMs?: number;
  tope?: number;
  tecnicos?: readonly string[];
  /** id del usuario técnico que firma las notas de campaña (`CHATWOOT_AUTOR_NOTAS_CAMPANA`); sin él, ninguna entra. */
  autorCampana?: string | null;
  ventanaCampanaMs?: number;
  /** hasta dónde se mira atrás para las notas del equipo (por defecto, 30 días). */
  ventanaNotasMs?: number;
}

/** Qué falta en el historial y qué le debe el agente al cliente. Pura: sin red ni Redis. */
export function planDelHistorial(mensajes: readonly MensajeHistorial[], opciones: OpcionesPlan): PlanHistorial {
  const ventana = opciones.ventanaMs ?? VENTANA_HISTORIAL_MS;
  const tope = opciones.tope ?? TOPE_HISTORIAL;
  const tecnicos = opciones.tecnicos ?? [];
  const desde = opciones.ahoraMs - ventana;
  const desdeCampana = opciones.ahoraMs - (opciones.ventanaCampanaMs ?? VENTANA_NOTA_CAMPANA_MS);
  const vistos = new Set<number>();
  const vistosNota = new Set<number>();
  // las notas de campaña, aparte (no cuentan como salida ni como «una asesora escribió»).
  const notas = mensajes
    .filter((m) => {
      if (vistosNota.has(m.id) || !esNotaDeCampana(m, opciones.autorCampana)) return false;
      vistosNota.add(m.id);
      return m.id < opciones.actualId && m.creadoEnMs >= desdeCampana && textoDeNotaDeCampana(m.texto) !== '';
    })
    .sort((a, b) => a.creadoEnMs - b.creadoEnMs || a.id - b.id);
  // las notas internas del equipo, también aparte; las TOPE_NOTAS_EQUIPO más recientes de la ventana.
  const desdeNotas = opciones.ahoraMs - (opciones.ventanaNotasMs ?? VENTANA_NOTAS_EQUIPO_MS);
  const vistosEquipo = new Set<number>();
  const notasEquipo = mensajes
    .filter((m) => {
      if (vistosEquipo.has(m.id) || !esNotaDelEquipo(m, { tecnicos, autorCampana: opciones.autorCampana ?? null })) return false;
      vistosEquipo.add(m.id);
      return m.id < opciones.actualId && m.creadoEnMs >= desdeNotas;
    })
    .sort((a, b) => a.creadoEnMs - b.creadoEnMs || a.id - b.id)
    .slice(-TOPE_NOTAS_EQUIPO);
  const visibles = mensajes
    .filter((m) => {
      if (vistos.has(m.id)) return false;
      vistos.add(m.id);
      return (
        (m.tipo === 0 || m.tipo === 1) &&
        !m.privado &&
        m.estado !== 'failed' &&
        m.id < opciones.actualId &&
        m.creadoEnMs >= desde &&
        textoDelMensaje(m) !== ''
      );
    })
    .sort((a, b) => a.creadoEnMs - b.creadoEnMs || a.id - b.id);

  const nuevo = (m: MensajeHistorial) => opciones.ultimoConocido === null || m.id > opciones.ultimoConocido;
  let ultimaSalida = -1;
  visibles.forEach((m, i) => {
    if (m.tipo === 1) ultimaSalida = i;
  });
  const comoImportado = (m: MensajeHistorial): Importado => ({ id: m.id, autor: autorDe(m, tecnicos), texto: textoDelMensaje(m), creadoEnMs: m.creadoEnMs });
  const comoNota = (m: MensajeHistorial): Importado => ({ id: m.id, autor: 'campana', texto: textoDeNotaDeCampana(m.texto), creadoEnMs: m.creadoEnMs });
  const comoNotaEquipo = (m: MensajeHistorial): Importado => ({ id: m.id, autor: 'equipo', texto: recortarNota(m.texto), creadoEnMs: m.creadoEnMs });
  const importar = [...visibles.slice(0, ultimaSalida + 1).filter(nuevo).map(comoImportado), ...notas.filter(nuevo).map(comoNota), ...notasEquipo.filter(nuevo).map(comoNotaEquipo)]
    .sort((a, b) => a.creadoEnMs - b.creadoEnMs || a.id - b.id)
    .slice(-tope);
  return {
    importar,
    pendientes: visibles.slice(ultimaSalida + 1).filter(nuevo).map(comoImportado),
    asesoraEscribio: visibles.some((m) => m.tipo === 1 && autorDe(m, tecnicos) === 'asesora'),
    ultimaAsesoraId: visibles.filter((m) => m.tipo === 1 && autorDe(m, tecnicos) === 'asesora').reduce<number | null>((max, m) => (max === null || m.id > max ? m.id : max), null),
  };
}
