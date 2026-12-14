import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Un Chatwoot falso por HTTP para «Cargar base a Chatwoot»: solo las rutas que usa
 * `chatwoot-carga-base.ts`, con el comportamiento de v4.17.1 que importa aquí (leído en el código de la etiqueta v4.17.1
 * ):
 *  - `POST /conversations` en una bandeja con bot la crea «pending» aunque se pida otro estado
 *    (`conversation.rb#determine_conversation_status` → `set_active_bot_conversation`); sin bot, con el estado pedido;
 *  - `POST /contacts` con un teléfono que ya existe responde 422 (`contact.rb`, teléfono único por cuenta);
 *  - `POST /labels` con un título que ya existe responde 422;
 *  - `toggle_status` a `open` hecho por un usuario con rol agente se la asigna a él (`handle_human_open`); el
 *    administrador, no.
 * Cuenta cada petición y cada mensaje público (que nunca debe haber).
 */

export interface ContactoFalso {
  id: number;
  name: string;
  phone_number: string;
}
export interface ConversacionFalsa {
  id: number;
  inbox_id: number;
  contact_id: number;
  status: string;
  assignee_id: number | null;
  team_id: number | null;
  source_id: string | null;
  labels: string[];
  last_activity_at: number;
}
export interface MensajeFalso {
  id: number;
  conversation_id: number;
  content: string;
  private: boolean;
  sender_id: number;
}

export const TOKEN_ADMIN = 'token-admin';
export const TOKEN_ENVIO = 'token-envio';
/** Ids de los usuarios técnicos (como en producción: envío 10, administración 12). */
export const ID_ENVIO = 10;
export const ID_ADMIN = 12;

export class ChatwootFalso {
  private servidor: Server | null = null;
  url = '';
  contactos: ContactoFalso[] = [];
  conversaciones: ConversacionFalsa[] = [];
  mensajes: MensajeFalso[] = [];
  etiquetas = new Set<string>();
  /** Bandejas: id → con bot activo y `lock_to_single_conversation`. */
  bandejas = new Map<number, { bot: boolean; unaSola: boolean }>([
    [6, { bot: true, unaSola: false }],
    [4, { bot: false, unaSola: false }],
  ]);
  peticiones: { metodo: string; ruta: string; token: string }[] = [];
  /** Las próximas N peticiones responden 429 con `Retry-After: 7`. */
  saturar = 0;
  /** El próximo `POST …/messages` se guarda y después responde 500 (el proceso «no supo» si quedó). */
  fallarTrasGuardarNota = false;
  latenciaMs = 0;
  private siguiente = 100;

  async arrancar(): Promise<void> {
    this.servidor = createServer((req, res) => void this.atender(req, res));
    await new Promise<void>(listo => this.servidor!.listen(0, '127.0.0.1', () => listo()));
    this.url = `http://127.0.0.1:${(this.servidor!.address() as AddressInfo).port}`;
  }

  async parar(): Promise<void> {
    await new Promise<void>(listo => (this.servidor ? this.servidor.close(() => listo()) : listo()));
  }

  limpiar(): void {
    this.contactos = [];
    this.conversaciones = [];
    this.mensajes = [];
    this.etiquetas.clear();
    this.peticiones = [];
    this.saturar = 0;
    this.fallarTrasGuardarNota = false;
    this.latenciaMs = 0;
  }

  /** Un contacto (y, si se pide, una conversación suya) que ya estaba en Chatwoot. */
  sembrar(telefono: string, conversacion?: { bandeja: number; status: string; assignee_id?: number | null; labels?: string[] }): { contacto: ContactoFalso; conversacion: ConversacionFalsa | null } {
    const contacto = { id: this.nuevoId(), name: 'Ya estaba', phone_number: telefono };
    this.contactos.push(contacto);
    let c: ConversacionFalsa | null = null;
    if (conversacion) {
      c = {
        id: this.nuevoId(),
        inbox_id: conversacion.bandeja,
        contact_id: contacto.id,
        status: conversacion.status,
        assignee_id: conversacion.assignee_id ?? null,
        team_id: null,
        source_id: telefono.replace('+', ''),
        labels: conversacion.labels ?? [],
        last_activity_at: 1_700_000_000,
      };
      this.conversaciones.push(c);
    }
    return { contacto, conversacion: c };
  }

  publicos(): MensajeFalso[] {
    return this.mensajes.filter(m => !m.private);
  }

  private nuevoId(): number {
    this.siguiente += 1;
    return this.siguiente;
  }

  private async cuerpo(req: IncomingMessage): Promise<Record<string, unknown>> {
    const trozos: Buffer[] = [];
    for await (const t of req) trozos.push(t as Buffer);
    const texto = Buffer.concat(trozos).toString('utf8');
    return texto ? (JSON.parse(texto) as Record<string, unknown>) : {};
  }

  private responder(res: ServerResponse, estado: number, cuerpo: unknown, cabeceras: Record<string, string> = {}): void {
    res.writeHead(estado, { 'Content-Type': 'application/json', ...cabeceras });
    res.end(JSON.stringify(cuerpo));
  }

  private vistaConversacion(c: ConversacionFalsa) {
    return {
      id: c.id,
      inbox_id: c.inbox_id,
      status: c.status,
      labels: c.labels,
      last_activity_at: c.last_activity_at,
      meta: c.assignee_id ? { assignee: { id: c.assignee_id }, assignee_type: 'User' } : {},
    };
  }

  private async atender(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const token = String(req.headers['api_access_token'] ?? '');
    const [ruta, consulta] = (req.url ?? '').split('?');
    const metodo = req.method ?? 'GET';
    const cuerpo = metodo === 'POST' ? await this.cuerpo(req) : {};
    this.peticiones.push({ metodo, ruta: ruta!, token });
    if (this.latenciaMs) await new Promise(listo => setTimeout(listo, this.latenciaMs));
    if (token !== TOKEN_ADMIN && token !== TOKEN_ENVIO) return this.responder(res, 401, { error: 'token' });
    if (this.saturar > 0) {
      this.saturar -= 1;
      return this.responder(res, 429, { error: 'espera' }, { 'Retry-After': '7' });
    }
    const usuario = token === TOKEN_ADMIN ? ID_ADMIN : ID_ENVIO;
    if (ruta === '/api/v1/profile') return this.responder(res, 200, { id: usuario });
    const m = /^\/api\/v1\/accounts\/1(\/.*)$/.exec(ruta ?? '');
    if (!m) return this.responder(res, 404, {});
    const r = m[1]!;
    let x: RegExpExecArray | null;

    if ((x = /^\/inboxes\/(\d+)$/.exec(r)) && metodo === 'GET') {
      const b = this.bandejas.get(Number(x[1]));
      if (!b) return this.responder(res, 404, {});
      return this.responder(res, 200, { id: Number(x[1]), name: `Línea ${x[1]}`, channel_type: 'Channel::Whatsapp', lock_to_single_conversation: b.unaSola });
    }
    if (r === '/contacts/search' && metodo === 'GET') {
      const q = decodeURIComponent(new URLSearchParams(consulta ?? '').get('q') ?? '');
      return this.responder(res, 200, { payload: this.contactos.filter(c => c.phone_number.includes(q)) });
    }
    if (r === '/contacts' && metodo === 'POST') {
      const telefono = String(cuerpo['phone_number']);
      if (this.contactos.some(c => c.phone_number === telefono)) return this.responder(res, 422, { message: 'Phone number has already been taken' });
      const c = { id: this.nuevoId(), name: String(cuerpo['name']), phone_number: telefono };
      this.contactos.push(c);
      return this.responder(res, 200, { payload: { contact: c } });
    }
    if ((x = /^\/contacts\/(\d+)\/conversations$/.exec(r)) && metodo === 'GET') {
      const id = Number(x[1]);
      return this.responder(res, 200, { payload: this.conversaciones.filter(c => c.contact_id === id).map(c => this.vistaConversacion(c)) });
    }
    if (r === '/conversations' && metodo === 'POST') {
      if ('message' in cuerpo) return this.responder(res, 400, { error: 'la prueba no acepta mensajes al crear' });
      const bandeja = this.bandejas.get(Number(cuerpo['inbox_id']));
      if (!bandeja) return this.responder(res, 404, {});
      const c: ConversacionFalsa = {
        id: this.nuevoId(),
        inbox_id: Number(cuerpo['inbox_id']),
        contact_id: Number(cuerpo['contact_id']),
        status: bandeja.bot ? 'pending' : String(cuerpo['status'] ?? 'open'),
        assignee_id: null,
        team_id: cuerpo['team_id'] === undefined ? null : Number(cuerpo['team_id']),
        source_id: typeof cuerpo['source_id'] === 'string' ? cuerpo['source_id'] : null,
        labels: [],
        last_activity_at: Math.floor(Date.now() / 1000),
      };
      this.conversaciones.push(c);
      return this.responder(res, 200, this.vistaConversacion(c));
    }
    if ((x = /^\/conversations\/(\d+)\/toggle_status$/.exec(r)) && metodo === 'POST') {
      const c = this.conversaciones.find(y => y.id === Number(x![1]));
      if (!c) return this.responder(res, 404, {});
      c.status = String(cuerpo['status']);
      if (c.status === 'open' && usuario === ID_ENVIO) c.assignee_id = ID_ENVIO;
      return this.responder(res, 200, { payload: { success: true } });
    }
    if ((x = /^\/conversations\/(\d+)\/messages$/.exec(r))) {
      const id = Number(x[1]);
      if (!this.conversaciones.some(c => c.id === id)) return this.responder(res, 404, {});
      if (metodo === 'GET') return this.responder(res, 200, { payload: this.mensajes.filter(y => y.conversation_id === id).slice(-20) });
      const msj = { id: this.nuevoId(), conversation_id: id, content: String(cuerpo['content']), private: cuerpo['private'] === true, sender_id: usuario };
      this.mensajes.push(msj);
      if (this.fallarTrasGuardarNota) {
        this.fallarTrasGuardarNota = false;
        return this.responder(res, 500, { error: 'se cayó tras guardar' });
      }
      return this.responder(res, 200, msj);
    }
    if (r === '/bulk_actions' && metodo === 'POST') {
      if (token !== TOKEN_ADMIN) return this.responder(res, 401, {});
      const add = (cuerpo['labels'] as { add?: string[] })?.add ?? [];
      for (const id of cuerpo['ids'] as number[]) {
        const c = this.conversaciones.find(y => y.id === id);
        if (c) for (const e of add) if (!c.labels.includes(e)) c.labels.push(e);
      }
      return this.responder(res, 200, {});
    }
    // La lista de etiquetas de una conversación (la relectura tras el delta).
    if ((x = /^\/conversations\/(\d+)\/labels$/.exec(r)) && metodo === 'GET') {
      const c = this.conversaciones.find(y => y.id === Number(x![1]));
      if (!c) return this.responder(res, 404, {});
      return this.responder(res, 200, { payload: [...c.labels] });
    }
    if (r === '/labels' && metodo === 'POST') {
      if (token !== TOKEN_ADMIN) return this.responder(res, 401, {});
      const t = String(cuerpo['title']);
      if (this.etiquetas.has(t)) return this.responder(res, 422, {});
      this.etiquetas.add(t);
      return this.responder(res, 200, { id: this.etiquetas.size, title: t });
    }
    return this.responder(res, 404, { ruta: r });
  }
}
