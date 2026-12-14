/**
 * un Chatwoot falso por HTTP con CONVERSACIONES=5000 conversaciones, para medir el CRM con la
 * lectura en memoria (`SincronizadorChatwoot`) llena, como en producción (2.776 el y creciendo). Sirve solo
 * lo que lee `integraciones/lector-chatwoot.ts`, con las formas de Chatwoot v4.17.1 que ese archivo documenta:
 *  - `GET /api/v1/accounts/:c/conversations?page=N` (25 por página, `created_at_asc`) y `?updated_within=` (vacío: nada
 *    cambia entre pasadas);
 *  - `GET …/conversations/:id/messages?after=X` (6 mensajes por conversación: el cliente, el agente y una asesora);
 *  - `GET …/inboxes`, `GET /api/v1/profile`; cualquier otra petición responde `{}` (las escrituras de los oyentes del
 *    CRM no importan para medir).
 * La conversación n.º i es del lead n.º LEADS − i + 1 (`telefonoLead`): las 5.000 más recientes de la siembra.
 *
 * Uso: `npx tsx scripts/rendimiento/chatwoot-falso.ts` (puerto CHATWOOT_FALSO_PUERTO, 4499 por defecto) y en el CRM
 * `CHATWOOT_URL=http://127.0.0.1:4499`, cualquier `CHATWOOT_TOKEN` y `CHATWOOT_CUENTA_ID=1`.
 */
import { createServer } from 'node:http';
import { telefonoLead } from './datos-sinteticos';

const PUERTO = Number(process.env.CHATWOOT_FALSO_PUERTO ?? 4499);
const CONVERSACIONES = Number(process.env.CONVERSACIONES ?? 5_000);
const LEADS = Number(process.env.LEADS ?? 20_000);
const POR_PAGINA = 25;
const ahora = Math.floor(Date.now() / 1000);
const TEXTOS = ['Hola, quiero información de la servicio de ejemplo', '¿Cuánto cuesta la asesoría?', 'Quiero agendar una cita para plan premium', 'Gracias, lo pienso', '¿Tienen cita el sábado?'];
const ASESORAS = [{ id: 11, name: 'Lina Asesora' }, { id: 12, name: 'Paola Asesora' }, { id: 13, name: 'Camila Asesora' }];

function conversacion(i: number) {
  const creada = ahora - Math.floor(((CONVERSACIONES - i) / CONVERSACIONES) * 120 * 86_400);
  return {
    id: i,
    inbox_id: 1,
    status: i % 5 === 0 ? 'resolved' : i % 3 === 0 ? 'pending' : 'open',
    created_at: creada,
    updated_at: creada + 600,
    last_activity_at: creada + 600,
    labels: i % 4 === 0 ? ['interes-plan'] : [],
    custom_attributes: i % 4 === 0 ? { interes: ['plan'] } : {},
    additional_attributes: {},
    meta: { sender: { id: 100_000 + i, phone_number: telefonoLead(LEADS - i + 1) }, assignee: i % 2 ? { id: ASESORAS[i % 3]!.id } : null, assignee_type: i % 2 ? 'User' : null },
  };
}

function mensajes(i: number) {
  const base = conversacion(i).created_at;
  const asesora = ASESORAS[i % 3]!;
  return [0, 1, 2, 3, 4, 5].map(k => ({
    id: i * 10 + k,
    content: k % 2 === 0 ? TEXTOS[(i + k) % TEXTOS.length] : k === 3 ? 'Con gusto te ayudo, ¿qué día te sirve?' : 'Hola, soy la asistente virtual del negocio.',
    message_type: k % 2 === 0 ? 0 : 1,
    private: false,
    created_at: base + k * 90,
    sender: k % 2 === 0 ? { id: 100_000 + i, type: 'contact' } : k === 3 ? { ...asesora, type: 'user' } : { id: 1, name: 'Agente', type: 'agent_bot' },
    content_attributes: {},
  }));
}

const servidor = createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PUERTO}`);
  const responder = (cuerpo: unknown) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(cuerpo));
  };
  const ruta = url.pathname.replace(/^\/api\/v1\/accounts\/\d+/, '');
  if (req.method !== 'GET') return responder({});
  if (url.pathname === '/api/v1/profile') return responder({ id: 2, name: 'CRM' });
  if (ruta === '/inboxes') return responder({ payload: [{ id: 1, name: 'WhatsApp negocio', channel_type: 'Channel::Whatsapp', provider: 'whatsapp_cloud' }] });
  if (ruta === '/conversations') {
    if (url.searchParams.has('updated_within')) return responder({ data: { payload: [] } });
    const pagina = Number(url.searchParams.get('page') ?? 1);
    const desc = url.searchParams.get('sort_by') === 'created_at_desc';
    const ids = Array.from({ length: POR_PAGINA }, (_, k) => (pagina - 1) * POR_PAGINA + k + 1)
      .filter(n => n <= CONVERSACIONES)
      .map(n => (desc ? CONVERSACIONES - n + 1 : n));
    return responder({ data: { payload: ids.map(conversacion) } });
  }
  const m = /^\/conversations\/(\d+)\/messages$/.exec(ruta);
  if (m) {
    const i = Number(m[1]);
    const despues = Number(url.searchParams.get('after') ?? 0);
    return responder({ payload: i >= 1 && i <= CONVERSACIONES ? mensajes(i).filter(x => x.id > despues) : [] });
  }
  const c = /^\/conversations\/(\d+)$/.exec(ruta);
  if (c) return responder(conversacion(Number(c[1])));
  return responder({ payload: [] });
});

servidor.listen(PUERTO, '127.0.0.1', () => console.log(`Chatwoot falso en http://127.0.0.1:${PUERTO} con ${CONVERSACIONES} conversaciones.`));
