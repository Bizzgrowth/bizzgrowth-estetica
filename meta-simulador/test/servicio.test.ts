import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { crearAplicacion, type Aplicacion } from '../src/aplicacion';
import type { Configuracion } from '../src/configuracion';
import { ANA, basic, ChatwootFalso, CLAVE, configuracion, esperar, NUMERO, PNID, sinRegistro, WABA } from './apoyo';
import {
  chatwootConstruye,
  chatwootDescarga,
  chatwootLee,
  chatwootProcesaRespuesta,
  chatwootSincronizaPlantillas,
  chatwootValidaCanal,
} from './oraculo-chatwoot';

const MUESTRAS = join(__dirname, '..', 'muestras');

async function puertoLibre(): Promise<number> {
  const s = createServer();
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  const p = (s.address() as AddressInfo).port;
  await new Promise<void>((ok) => s.close(() => ok()));
  return p;
}

describe('servicio por HTTP (Chatwoot falso que juzga con el oráculo)', () => {
  let cw: ChatwootFalso;
  let conf: Configuracion;
  let app: Aplicacion;
  let graph: string;
  let pagina: string;

  const pedir = async (ruta: string, cuerpo?: unknown, metodo = 'POST') => {
    const r = await fetch(pagina + ruta, {
      method: metodo,
      headers: { Authorization: basic(), 'Content-Type': 'application/json', Origin: pagina },
      body: metodo === 'GET' ? undefined : JSON.stringify(cuerpo ?? {}),
    });
    const texto = await r.text();
    return { status: r.status, json: texto ? JSON.parse(texto) : null };
  };
  const enviarComoChatwoot = async (cuerpo: unknown, phoneNumberId = PNID, version = 'v13.0') => {
    const r = await fetch(`${graph}/${version}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ', 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
    });
    return { status: r.status, json: await r.json() };
  };
  /** El webhook de un mensaje de cliente (los de estados llegan en paralelo: no vale «el último»). */
  const de = (wamid: string) => {
    const r = cw.recibidos.filter((x) => x.json?.entry?.[0]?.changes?.[0]?.value?.messages?.[0]?.id === wamid).at(-1);
    assert.ok(r, `no llegó a Chatwoot el webhook de ${wamid}`);
    return r;
  };

  before(async () => {
    cw = await new ChatwootFalso().iniciar();
    const puerto = await puertoLibre();
    conf = configuracion({ PUERTO_GRAPH: String(puerto), URL_PROPIA: `http://127.0.0.1:${puerto}`, CHATWOOT_URL: cw.url, CHATWOOT_URL_PUBLICA: 'https://chat.ejemplo' });
    app = await crearAplicacion(conf, { registrar: sinRegistro });
    graph = `http://127.0.0.1:${app.puertoGraph}`;
    pagina = `http://127.0.0.1:${app.puertoPagina}`;
  });

  after(async () => {
    await app.cerrar();
    await cw.cerrar();
  });

  it('texto de un cliente: llega firmado a /webhooks/whatsapp/+número, Chatwoot encuentra el canal y lee el texto', async () => {
    const r = await pedir('/simular/entrante', { telefono: ANA, tipo: 'texto', texto: 'hola, quiero información' });
    assert.equal(r.status, 200);
    assert.equal(r.json.entrega.ok, true);
    const llegado = de(r.json.wamid);
    assert.equal(llegado.ruta, `/webhooks/whatsapp/${NUMERO}`);
    assert.ok(llegado.firmaValida, 'Chatwoot rechazaría la firma');
    assert.ok(llegado.canalEncontrado, 'Chatwoot no encontraría el canal');
    const l = chatwootLee(llegado.json);
    assert.ok(l.tipo === 'mensaje');
    assert.equal(l.content, 'hola, quiero información');
    assert.equal(l.sourceId, r.json.wamid);
    assert.equal(l.contacto.nombre, 'Ana Prueba (SIMULADOR)');
  });

  it('idempotencia: la misma clave devuelve el mismo wamid y no reenvía', async () => {
    const antes = cw.recibidos.length;
    const a = await pedir('/simular/entrante', { telefono: ANA, tipo: 'texto', texto: 'una vez', idempotencia: 'clave-1' });
    const b = await pedir('/simular/entrante', { telefono: ANA, tipo: 'texto', texto: 'una vez', idempotencia: 'clave-1' });
    assert.equal(a.json.wamid, b.json.wamid);
    assert.equal(b.json.repetido, true);
    assert.equal(cw.recibidos.length, antes + 1);
  });

  it('solo datos sintéticos: teléfono fuera de las cinco clientes o archivo que no es de muestra → 400 y nada sale', async () => {
    const antes = cw.recibidos.length;
    assert.equal((await pedir('/simular/entrante', { telefono: '573001234567', nombre: 'X', tipo: 'texto', texto: 'x' })).status, 400);
    // Mismo prefijo, pero no es una de las cinco: crearía un lead nuevo en el CRM.
    assert.equal((await pedir('/simular/entrante', { telefono: '573909990150', tipo: 'texto', texto: 'x' })).status, 400);
    assert.equal((await pedir('/simular/entrante', { telefono: ANA, tipo: 'imagen', muestra: '../../etc/passwd' })).status, 400);
    assert.equal((await pedir('/simular/entrante', { telefono: ANA, tipo: 'imagen', muestra: 'nota-de-voz' })).status, 400);
    assert.equal((await pedir('/api/clientes', { telefono: '573909990150', nombre: 'Otra' })).status, 404, 'ya no se pueden añadir clientes');
    // El nombre no se cambia desde fuera.
    const r = await pedir('/simular/entrante', { telefono: ANA, nombre: 'Otro nombre', tipo: 'texto', texto: 'hola' });
    const l = chatwootLee(de(r.json.wamid).json);
    assert.ok(l.tipo === 'mensaje');
    assert.equal(l.contacto.nombre, 'Ana Prueba (SIMULADOR)');
    assert.equal(cw.recibidos.length, antes + 1);
  });

  it('CSRF en la página: escrituras solo JSON (415) y del mismo origen (403)', async () => {
    const antes = cw.recibidos.length;
    const enviar = (cabeceras: Record<string, string>, cuerpo = JSON.stringify({ telefono: ANA, tipo: 'texto', texto: 'csrf' })) =>
      fetch(`${pagina}/simular/entrante`, { method: 'POST', headers: { Authorization: basic(), ...cabeceras }, body: cuerpo }).then((r) => r.status);
    assert.equal(await enviar({ 'Content-Type': 'text/plain', Origin: pagina }), 415);
    assert.equal(await enviar({ 'Content-Type': 'application/x-www-form-urlencoded', Origin: pagina }, 'telefono=1'), 415);
    assert.equal(await enviar({ 'Content-Type': 'application/json', Origin: 'https://atacante.ejemplo' }), 403);
    assert.equal(await enviar({ 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site', Origin: pagina }), 403);
    // Otra página del mismo sitio (p. ej. otro puerto de localhost por el túnel) tampoco.
    assert.equal(await enviar({ 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-site', Origin: pagina }), 403);
    assert.equal(await enviar({ 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'none', Origin: pagina }), 403);
    assert.equal(await enviar({ 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', Origin: 'https://atacante.ejemplo' }), 403);
    assert.equal(await enviar({ 'Content-Type': 'application/json' }), 403, 'sin Origin ni Sec-Fetch-Site');
    assert.equal(cw.recibidos.length, antes, 'nada llegó a Chatwoot');
    assert.equal(await enviar({ 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', Origin: pagina }), 200);
    const borrar = await fetch(`${pagina}/api/datos`, { method: 'DELETE', headers: { Authorization: basic() } });
    assert.equal(borrar.status, 415, 'DELETE sin JSON');
  });

  it('imagen de un cliente: Chatwoot la descarga por la API simulada y recibe los bytes de la muestra', async () => {
    const r = await pedir('/simular/entrante', { telefono: ANA, tipo: 'imagen', muestra: 'foto-ejemplo', pie: 'foto de prueba' });
    assert.equal(r.status, 200);
    const l = chatwootLee(de(r.json.wamid).json);
    assert.ok(l.tipo === 'mensaje' && l.adjunto);
    assert.equal(l.adjunto.fileType, 'image');
    assert.equal(l.content, 'foto de prueba');
    const d = await chatwootDescarga(graph, l.adjunto.id);
    assert.ok(d.ok, !d.ok ? d.motivo : '');
    assert.deepEqual(d.bytes, readFileSync(join(MUESTRAS, 'foto-ejemplo.jpg')));
    assert.equal(d.contentType, 'image/jpeg');
    assert.equal(d.nombre, 'foto-ejemplo.jpg');
    // Una URL de descarga manipulada no sirve.
    const info = await (await fetch(`${graph}/v13.0/${l.adjunto.id}`)).json();
    assert.equal((await fetch(info.url.replace(/hash=[^&]+/, 'hash=xxxxxxxxxxxxxxxxxxxxxx'))).status, 404);
  });

  it('nota de voz y documento: adjuntos audio y file', async () => {
    const ra = await pedir('/simular/entrante', { telefono: ANA, tipo: 'audio', muestra: 'nota-de-voz' });
    const audio = chatwootLee(de(ra.json.wamid).json);
    assert.ok(audio.tipo === 'mensaje' && audio.adjunto?.fileType === 'audio');
    const rd = await pedir('/simular/entrante', { telefono: ANA, tipo: 'documento', muestra: 'documento', pie: 'mi documento' });
    const doc = chatwootLee(de(rd.json.wamid).json);
    assert.ok(doc.tipo === 'mensaje' && doc.adjunto?.fileType === 'file');
    const d = await chatwootDescarga(graph, doc.adjunto.id);
    assert.ok(d.ok && d.nombre === 'documento-prueba.pdf');
    // En la página: lo que no es imagen ni audio se descarga, nunca se abre en el origen del simulador.
    const verDoc = await fetch(`${pagina}/api/media/${doc.adjunto.id}`, { headers: { Authorization: basic() } });
    assert.match(verDoc.headers.get('content-disposition') ?? '', /^attachment; filename="documento-prueba\.pdf"/);
    assert.equal(verDoc.headers.get('x-content-type-options'), 'nosniff');
    const verAudio = await fetch(`${pagina}/api/media/${audio.adjunto!.id}`, { headers: { Authorization: basic() } });
    assert.equal(verAudio.headers.get('content-disposition'), null, 'el audio se reproduce en la página');
    assert.equal(verAudio.headers.get('x-content-type-options'), 'nosniff');
  });

  it('texto de Chatwoot: respuesta como Meta y estados sent → delivered → read, firmados y en orden', async () => {
    const r = await enviarComoChatwoot(chatwootConstruye.texto(ANA, 'Hola Ana, ¿en qué te ayudo?'));
    assert.equal(r.status, 200);
    const w = chatwootProcesaRespuesta(r.status, r.json).sourceId!;
    assert.match(w, /^wamid\./);
    await esperar(() => cw.estados(w).length === 3, 'tres estados');
    assert.deepEqual(cw.estados(w), ['sent', 'delivered', 'read']);
    const recibidos = cw.recibidos.filter((x) => x.json?.entry?.[0]?.changes?.[0]?.value?.statuses?.[0]?.id === w);
    assert.ok(recibidos.every((x) => x.firmaValida && x.canalEncontrado));
    for (const x of recibidos) assert.equal(chatwootLee(x.json).tipo, 'estado');
  });

  it('SSRF: enlaces fuera de Chatwoot se rechazan sin descargar; redirecciones no se siguen; > 16 MB se corta', async () => {
    // Fuera de Chatwoot (aquí, un puerto local cualquiera): ni se intenta.
    const fuera = await enviarComoChatwoot(chatwootConstruye.adjunto(ANA, 'image', 'http://127.0.0.1:1/latest/meta-data/'), PNID, 'v24.0');
    assert.equal(fuera.status, 400);
    assert.equal(fuera.json.error.code, 131009);

    // Una redirección a un archivo que SÍ existe: si se siguiera, la descarga funcionaría.
    cw.archivos.set('/rails/active_storage/disk/destino.jpg', { tipo: 'image/jpeg', datos: Buffer.from('jpg') });
    cw.redirecciones.set('/rails/active_storage/disk/redirige.jpg', `${cw.url}/rails/active_storage/disk/destino.jpg`);
    const r = await enviarComoChatwoot(chatwootConstruye.adjunto(ANA, 'image', 'https://chat.ejemplo/rails/active_storage/disk/redirige.jpg'), PNID, 'v24.0');
    const w = r.json.messages[0].id;
    await esperar(() => cw.estados(w).length === 1 && !!app.almacen.mensaje(w)?.errorEstado, 'failed por redirección');
    assert.deepEqual(cw.estados(w), ['failed']);
    assert.match(app.almacen.mensaje(w)!.errorEstado!.details, /redirige/);
    assert.ok(!cw.descargas.includes('/rails/active_storage/disk/destino.jpg'), 'la redirección no se siguió');

    const g = await enviarComoChatwoot(chatwootConstruye.adjunto(ANA, 'image', 'https://chat.ejemplo/rails/active_storage/disk/enorme'), PNID, 'v24.0');
    const w2 = g.json.messages[0].id;
    await esperar(() => cw.estados(w2).length === 1 && !!app.almacen.mensaje(w2)?.errorEstado, 'failed por tamaño', 10_000);
    assert.match(app.almacen.mensaje(w2)!.errorEstado!.details, /pasa de 16777216 bytes/);
  });

  it('nombres de archivo no latin1 y SVG: la descarga no rompe la cabecera y el SVG nunca se abre en línea', async () => {
    const nombre = 'Fórmula 処方 «final».pdf';
    cw.archivos.set('/rails/active_storage/disk/doc/formula.pdf', { tipo: 'application/pdf', datos: Buffer.from('%PDF-1.4 prueba') });
    cw.archivos.set('/rails/active_storage/disk/img/dibujo.svg', { tipo: 'image/svg+xml', datos: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') });
    const doc = await enviarComoChatwoot(chatwootConstruye.adjunto(ANA, 'document', 'https://chat.ejemplo/rails/active_storage/disk/doc/formula.pdf', '', nombre), PNID, 'v24.0');
    const svg = await enviarComoChatwoot(chatwootConstruye.adjunto(ANA, 'image', 'https://chat.ejemplo/rails/active_storage/disk/img/dibujo.svg'), PNID, 'v24.0');
    const wd = doc.json.messages[0].id;
    const ws = svg.json.messages[0].id;
    await esperar(() => !!app.almacen.mensaje(wd)?.mediaId && !!app.almacen.mensaje(ws)?.mediaId, 'adjuntos descargados');
    const verDoc = await fetch(`${pagina}/api/media/${app.almacen.mensaje(wd)!.mediaId}`, { headers: { Authorization: basic() } });
    assert.equal(verDoc.status, 200);
    assert.equal(verDoc.headers.get('content-disposition'), `attachment; filename="F_rmula __ _final_.pdf"; filename*=UTF-8''${encodeURIComponent(nombre)}`);
    // Chatwoot (Down) se queda con el nombre real, por filename*.
    const d = await chatwootDescarga(graph, app.almacen.mensaje(wd)!.mediaId!);
    assert.ok(d.ok && d.nombre === nombre, JSON.stringify(d.ok ? d.nombre : d));
    const verSvg = await fetch(`${pagina}/api/media/${app.almacen.mensaje(ws)!.mediaId}`, { headers: { Authorization: basic() } });
    assert.match(verSvg.headers.get('content-disposition') ?? '', /^attachment; filename="dibujo\.svg"/);
    assert.equal(verSvg.headers.get('x-content-type-options'), 'nosniff');
  });

  it('adjunto de Chatwoot por enlace público: se baja por la URL interna; enlace roto → failed 131053', async () => {
    const foto = readFileSync(join(MUESTRAS, 'foto-producto.jpg'));
    cw.archivos.set('/rails/active_storage/disk/abc/foto.jpg', { tipo: 'image/jpeg', datos: foto });
    const r = await enviarComoChatwoot(chatwootConstruye.adjunto(ANA, 'image', 'https://chat.ejemplo/rails/active_storage/disk/abc/foto.jpg', 'tu foto'), PNID, 'v24.0');
    const w = r.json.messages[0].id;
    await esperar(() => cw.estados(w).length === 3, 'estados del adjunto');
    const m = app.almacen.mensaje(w)!;
    assert.ok(m.mediaId, 'el adjunto quedó descargado');
    const servido = await fetch(`${pagina}/api/media/${m.mediaId}`, { headers: { Authorization: basic() } });
    assert.deepEqual(Buffer.from(await servido.arrayBuffer()), foto);

    const roto = await enviarComoChatwoot(chatwootConstruye.adjunto(ANA, 'image', 'https://chat.ejemplo/rails/active_storage/disk/no-existe.jpg'), PNID, 'v24.0');
    const w2 = roto.json.messages[0].id;
    await esperar(() => cw.estados(w2).length === 1, 'estado failed');
    const l = chatwootLee(cw.recibidos.find((x) => x.json?.entry?.[0]?.changes?.[0]?.value?.statuses?.[0]?.id === w2)!.json);
    assert.deepEqual(l, { tipo: 'estado', id: w2, status: 'failed', externalError: '131053: Unable to upload the media used in the message' });
  });

  it('plantilla de Chatwoot y botón del cliente: Chatwoot recibe button.text enlazado a la plantilla', async () => {
    const r = await enviarComoChatwoot(
      chatwootConstruye.plantilla(ANA, 'sim_recordatorio_cita', 'es', [
        { type: 'body', parameters: ['Ana', 'asesoría', 'lunes 12', '10:00'].map((t) => ({ type: 'text', text: t })) },
      ]),
    );
    assert.equal(r.status, 200);
    const t = r.json.messages[0].id;
    assert.equal(app.almacen.mensaje(t)?.plantilla?.texto.startsWith('Hola Ana, te recordamos tu cita de asesoría'), true);
    assert.equal((await pedir('/simular/entrante', { telefono: ANA, tipo: 'boton', responde_a: t, texto: 'Cancelar' })).status, 400);
    const b = await pedir('/simular/entrante', { telefono: ANA, tipo: 'boton', responde_a: t, texto: 'Confirmar' });
    assert.equal(b.status, 200);
    const l = chatwootLee(de(b.json.wamid).json);
    assert.ok(l.tipo === 'mensaje');
    assert.deepEqual([l.messageType, l.content, l.inReplyToExternalId], ['button', 'Confirmar', t]);
    assert.equal(app.almacen.mensaje(t)?.respondidoCon, b.json.wamid);
  });

  it('interactivo de Chatwoot (action como cadena) y respuesta del cliente', async () => {
    const r = await enviarComoChatwoot(chatwootConstruye.interactivo(ANA, '¿Qué horario prefieres?', [{ title: 'Mañana', value: 'manana' }, { title: 'Tarde', value: 'tarde' }]));
    const w = r.json.messages[0].id;
    assert.equal((await pedir('/simular/entrante', { telefono: ANA, tipo: 'respuesta_interactiva', responde_a: w, id: 'noche' })).status, 400);
    const ri = await pedir('/simular/entrante', { telefono: ANA, tipo: 'respuesta_interactiva', responde_a: w, id: 'tarde' });
    const l = chatwootLee(de(ri.json.wamid).json);
    assert.ok(l.tipo === 'mensaje');
    assert.deepEqual([l.messageType, l.content, l.inReplyToExternalId], ['interactive', 'Tarde', w]);
  });

  it('plantillas y validación del canal como las hace Chatwoot', async () => {
    const s = await chatwootSincronizaPlantillas(graph, WABA);
    assert.equal(s.plantillas?.length, 3);
    assert.equal(s.llamadas, 2, 'la recursión de Chatwoot termina en la segunda llamada');
    assert.ok(await chatwootValidaCanal(graph, { business_account_id: WABA, phone_number_id: PNID, api_key: '' }));
    assert.ok(!(await chatwootValidaCanal(graph, { business_account_id: '123456', phone_number_id: PNID, api_key: '' })));
    assert.ok(!(await chatwootValidaCanal(graph, { business_account_id: WABA, phone_number_id: '123456', api_key: '' })));
  });

  it('API Graph: lo no imitado y los ids ajenos responden error con formato de Meta', async () => {
    for (const [metodo, ruta] of [
      ['POST', `/v22.0/${PNID}/media`],
      ['GET', '/v13.0/123456789'],
      ['POST', `/v22.0/${PNID}/register`],
      ['GET', `/v24.0/${WABA}/subscribed_apps`],
    ] as const) {
      const r = await fetch(graph + ruta, { method: metodo });
      const j = await r.json();
      assert.equal(r.status, 400, `${metodo} ${ruta}`);
      assert.equal(j.error.code, 100);
      assert.equal(j.error.error_data.messaging_product, 'whatsapp');
    }
    const ajeno = await enviarComoChatwoot(chatwootConstruye.texto(ANA, 'x'), '111111');
    assert.equal(ajeno.status, 400);
    assert.equal(chatwootProcesaRespuesta(ajeno.status, ajeno.json).externalError, '(#100) Invalid parameter');
  });

  it('Basic Auth en la página, /salud libre, y un puerto para cada cosa', async () => {
    const sin = await fetch(`${pagina}/`);
    assert.equal(sin.status, 401);
    assert.match(sin.headers.get('www-authenticate') ?? '', /^Basic /);
    assert.equal((await fetch(`${pagina}/api/estado`, { headers: { Authorization: basic('otra-clave-cualquiera-123') } })).status, 401);
    assert.equal((await fetch(`${pagina}/simular/entrante`, { method: 'POST' })).status, 401);
    const con = await fetch(`${pagina}/`, { headers: { Authorization: basic() } });
    assert.equal(con.status, 200);
    assert.match(await con.text(), /SIMULADOR — datos ficticios/);
    assert.match(con.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.equal(con.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal((await fetch(`${pagina}/salud`)).status, 200);
    // La API Graph no existe en el puerto de la página (el del túnel SSH)…
    assert.equal((await fetch(`${pagina}/v13.0/${PNID}/messages`, { method: 'POST', headers: { Authorization: basic() } })).status, 404);
    // …y la página no existe en el de Graph.
    assert.equal((await fetch(`${graph}/`)).status, 400);
    assert.equal((await fetch(`${graph}/api/estado`, { headers: { Authorization: basic() } })).status, 400);
  });

  it('verificación del webhook con hub.challenge, como Meta al configurarlo', async () => {
    const r = await pedir('/api/suscripcion');
    assert.deepEqual(r.json, { ok: true, codigo: 200 });
  });

  it('Chatwoot rechaza → queda «error»; Reintentar reenvía los mismos bytes', async () => {
    cw.responder = () => 401;
    const r = await pedir('/simular/entrante', { telefono: ANA, tipo: 'texto', texto: 'esto no entra' });
    assert.equal(r.json.entrega.ok, false);
    assert.equal(app.almacen.mensaje(r.json.wamid)?.entrega?.estado, 'error');
    const primero = de(r.json.wamid).cuerpo;
    cw.responder = (x) => (x.firmaValida ? 200 : 401);
    const again = await pedir(`/api/mensajes/${encodeURIComponent(r.json.wamid)}/reenviar`);
    assert.equal(again.json.entrega.ok, true);
    assert.equal(de(r.json.wamid).cuerpo, primero, 'mismos bytes, mismo wamid');
    assert.equal(cw.recibidos.filter((x) => x.cuerpo === primero).length, 2, 'dos entregas del mismo cuerpo');
    assert.equal(app.almacen.mensaje(r.json.wamid)?.entrega?.estado, 'entregado');
  });

  it('/api/estado: 204 si la versión no cambió', async () => {
    const e = await pedir('/api/estado', undefined, 'GET');
    assert.equal(e.status, 200);
    assert.equal((await pedir(`/api/estado?version=${e.json.version}`, undefined, 'GET')).status, 204);
  });
});

describe('reinicio: los estados pendientes se reanudan (checkpoint en estado.json)', () => {
  it('un mensaje sin estados al caer el proceso los recibe al arrancar de nuevo', async () => {
    const cw = await new ChatwootFalso().iniciar();
    const abiertas: Aplicacion[] = [];
    try {
      const puerto = await puertoLibre();
      const conf = configuracion({ PUERTO_GRAPH: String(puerto), URL_PROPIA: `http://127.0.0.1:${puerto}`, CHATWOOT_URL: cw.url });
      // Primer proceso: se «cae» antes del primer estado (la espera nunca termina).
      const a = await crearAplicacion(conf, { registrar: sinRegistro, dormir: () => new Promise<void>(() => {}) });
      abiertas.push(a);
      const r = await fetch(`http://127.0.0.1:${a.puertoGraph}/v13.0/${PNID}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(chatwootConstruye.texto(ANA, 'antes de caer')),
      });
      const w = (await r.json()).messages[0].id;
      await abiertas.pop()!.cerrar();
      assert.deepEqual(cw.estados(w), []);
      // Segundo proceso, mismo DATOS_DIR (y mismo puerto, ya libre).
      abiertas.push(await crearAplicacion(conf, { registrar: sinRegistro }));
      await esperar(() => cw.estados(w).length === 3, 'estados reanudados');
      assert.deepEqual(cw.estados(w), ['sent', 'delivered', 'read']);
    } finally {
      for (const x of abiertas) await x.cerrar();
      await cw.cerrar();
    }
  });
});

describe('límites de frecuencia en el puerto Graph (DoS)', () => {
  it('pasado el límite por minuto, 429 con el error de límite de Meta (130429); los adjuntos tienen su propio límite', async () => {
    const cw = await new ChatwootFalso().iniciar();
    const puerto = await puertoLibre();
    const conf = configuracion({
      PUERTO_GRAPH: String(puerto), URL_PROPIA: `http://127.0.0.1:${puerto}`, CHATWOOT_URL: cw.url,
      LIMITE_GRAPH_POR_MINUTO: '4', LIMITE_DESCARGAS_POR_MINUTO: '1',
    });
    const app = await crearAplicacion(conf, { registrar: sinRegistro });
    try {
      const graph = `http://127.0.0.1:${app.puertoGraph}`;
      const enviar = (cuerpo: unknown) =>
        fetch(`${graph}/v24.0/${PNID}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
      cw.archivos.set('/rails/active_storage/disk/a.jpg', { tipo: 'image/jpeg', datos: Buffer.from('x') });
      const adjunto = chatwootConstruye.adjunto(ANA, 'image', `${cw.url}/rails/active_storage/disk/a.jpg`);
      assert.equal((await enviar(adjunto)).status, 200);
      const segunda = await enviar(adjunto);
      assert.equal(segunda.status, 429, 'segundo adjunto en el mismo minuto');
      assert.equal((await segunda.json()).error.code, 130429);
      assert.equal((await enviar(chatwootConstruye.texto(ANA, 'x'))).status, 200);
      assert.equal((await fetch(`${graph}/v14.0/${WABA}/phone_numbers`)).status, 200);
      const quinta = await fetch(`${graph}/v14.0/${WABA}/phone_numbers`);
      assert.equal(quinta.status, 429, 'quinta petición del minuto');
      const j = await quinta.json();
      assert.deepEqual([j.error.code, j.error.message], [130429, '(#130429) Rate limit hit']);
    } finally {
      await app.cerrar();
      await cw.cerrar();
    }
  });
});

describe('fuerza bruta en la contraseña de la página', () => {
  it('pasadas N claves equivocadas en un minuto desde una IP, 429 aunque la siguiente sea la buena; sin cabecera no cuenta', async () => {
    const cw = await new ChatwootFalso().iniciar();
    const app = await crearAplicacion(configuracion({ CHATWOOT_URL: cw.url, LIMITE_INTENTOS_CLAVE_POR_MINUTO: '3' }), { registrar: sinRegistro });
    try {
      const pagina = `http://127.0.0.1:${app.puertoPagina}`;
      const con = (clave?: string) => fetch(`${pagina}/api/estado`, { headers: clave ? { Authorization: basic(clave) } : {} }).then((r) => r.status);
      assert.equal(await con(), 401);
      assert.equal(await con(), 401, 'sin cabecera (el primer 401 del navegador) no gasta intentos');
      assert.equal(await con(), 401);
      assert.equal(await con(), 401);
      assert.equal(await con(CLAVE), 200, 'aún no hubo ninguna clave equivocada');
      for (let i = 0; i < 3; i++) assert.equal(await con('clave-equivocada-0000'), 401);
      assert.equal(await con('clave-equivocada-0000'), 429);
      assert.equal(await con(CLAVE), 429, 'bloqueada aunque ahora sea la buena');
      assert.equal(await con(), 401, 'sin cabecera sigue respondiendo 401 (el navegador puede volver a pedirla)');
    } finally {
      await app.cerrar();
      await cw.cerrar();
    }
  });
});
