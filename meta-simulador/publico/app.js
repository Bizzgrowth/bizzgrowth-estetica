// Página del simulador: escribe como un cliente ficticia y muestra lo
// que Chatwoot envía. Sin frameworks; todo el texto se pinta con textContent.
'use strict';

const $ = (sel) => document.querySelector(sel);
const estado = { version: null, datos: null, seleccion: null };
const COLORES = ['#25a3a1', '#d66a6a', '#7f66c4', '#c48a2f', '#4f8fd6', '#5aa05a'];

function el(etiqueta, atributos = {}, ...hijos) {
  const n = document.createElement(etiqueta);
  for (const [k, v] of Object.entries(atributos)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'texto') n.textContent = v;
    // Por CSSOM: la CSP (style-src 'self') bloquea el atributo style.
    else if (k === 'fondo') n.style.background = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const h of hijos.flat()) if (h !== null && h !== undefined && h !== false) n.append(h);
  return n;
}

function avisar(texto) {
  const t = $('#aviso-error');
  t.textContent = texto;
  t.hidden = false;
  clearTimeout(avisar.t);
  avisar.t = setTimeout(() => (t.hidden = true), 6000);
}

async function api(metodo, ruta, cuerpo) {
  // Toda escritura va como JSON: el servidor rechaza con 415 lo demás (CSRF).
  const escribe = metodo !== 'GET';
  const r = await fetch(ruta, {
    method: metodo,
    headers: escribe ? { 'Content-Type': 'application/json' } : {},
    body: escribe ? JSON.stringify(cuerpo ?? {}) : undefined,
    credentials: 'same-origin',
  });
  if (r.status === 204) return null;
  const datos = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(datos.error || `Error ${r.status}`);
  return datos;
}

const hora = (iso) => new Date(iso).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' });
const iniciales = (nombre) => nombre.replace(/\(.*?\)/g, '').trim().split(/\s+/).map((p) => p[0] || '').join('').slice(0, 2).toUpperCase();
const color = (tel) => COLORES[[...tel].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORES.length];
const conTelefono = (tel) => `+${tel.slice(0, 2)} ${tel.slice(2, 5)} ${tel.slice(5, 8)} ${tel.slice(8)}`;
const nuevaClave = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

function previa(m) {
  const quien = m.direccion === 'entrante' ? 'Tú: ' : '';
  const porTipo = { imagen: 'Foto', audio: 'Nota de voz', documento: 'Documento', video: 'Video', sticker: 'Sticker' };
  return quien + (m.texto || porTipo[m.tipo] || m.tipo);
}

// ------------------------------------------------------------------ sondeo

async function sondear() {
  try {
    const datos = await api('GET', `/api/estado${estado.version === null ? '' : `?version=${estado.version}`}`);
    if (datos) {
      estado.datos = datos;
      estado.version = datos.version;
      pintar();
    }
  } catch (e) {
    avisar(`Sin conexión con el simulador: ${e.message}`);
  } finally {
    setTimeout(sondear, 1500);
  }
}

function pintar() {
  const d = estado.datos;
  $('#negocio').textContent = d.negocio.nombre;
  $('#numero').textContent = `Número de la bandeja: ${d.negocio.numero}`;
  $('#ttl').textContent = `Las conversaciones se borran solas a las ${d.ttlHoras} h.`;
  pintarLista();
  pintarChat();
  pintarMenu();
}

function pintarLista() {
  const d = estado.datos;
  const ultimo = (tel) => d.mensajes.filter((m) => m.telefono === tel).at(-1);
  const clientes = [...d.clientes].sort((a, b) => (ultimo(b.telefono)?.creado || '').localeCompare(ultimo(a.telefono)?.creado || ''));
  const ul = $('#clientes');
  ul.replaceChildren(
    ...clientes.map((p) => {
      const u = ultimo(p.telefono);
      return el('li', {}, el('button', {
        type: 'button',
        'aria-current': p.telefono === estado.seleccion ? 'true' : 'false',
        onclick: () => seleccionar(p.telefono),
      },
      el('span', { class: 'avatar', fondo: color(p.telefono), texto: iniciales(p.nombre) }),
      el('span', { class: 'nombre', texto: p.nombre }),
      el('span', { class: 'hora', texto: u ? hora(u.creado) : '' }),
      el('span', { class: 'previa', texto: u ? previa(u) : conTelefono(p.telefono) })));
    }),
  );
}

function seleccionar(tel) {
  estado.seleccion = tel;
  $('#app').dataset.vista = 'chat';
  pintarLista();
  pintarChat(true);
  $('#texto').focus();
}

// ------------------------------------------------------------------ chat

function pintarChat(bajar = false) {
  const d = estado.datos;
  const p = d.clientes.find((x) => x.telefono === estado.seleccion);
  const caja = $('#mensajes');
  const alFinal = caja.scrollHeight - caja.scrollTop - caja.clientHeight < 80;
  $('#escribir').toggleAttribute('disabled', !p);
  for (const c of $('#escribir').elements) c.disabled = !p;
  if (!p) {
    caja.replaceChildren(el('p', { class: 'vacio', texto: 'Elige un cliente de prueba. Lo que escribas llegará a la bandeja «WhatsApp SIMULADOR» de Chatwoot y verás aquí la respuesta.' }));
    return;
  }
  $('#chat-nombre').textContent = p.nombre;
  $('#chat-tel').textContent = `${conTelefono(p.telefono)} · ficticio`;
  const av = $('#chat-avatar');
  av.textContent = iniciales(p.nombre);
  av.style.background = color(p.telefono);

  const mensajes = d.mensajes.filter((m) => m.telefono === p.telefono);
  caja.replaceChildren(...(mensajes.length ? mensajes.map((m) => burbuja(m, d.mensajes)) : [el('p', { class: 'vacio', texto: 'Sin mensajes todavía. Escribe el primero.' })]));
  if (bajar || alFinal) caja.scrollTop = caja.scrollHeight;
}

function contenidoMedia(m) {
  if (!m.mediaId) {
    if (m.direccion === 'saliente' && !m.errorEstado) return el('div', { class: 'etiqueta', texto: 'Descargando el adjunto…' });
    return null;
  }
  const src = `/api/media/${encodeURIComponent(m.mediaId)}`;
  // Al cargar, la burbuja crece: si se estaba al final, se sigue al final.
  const seguir = () => { const c = $('#mensajes'); if (c.scrollHeight - c.scrollTop - c.clientHeight < 400) c.scrollTop = c.scrollHeight; };
  if (m.tipo === 'imagen' || m.tipo === 'sticker') return el('img', { src, alt: m.pie || 'Imagen de prueba', onload: seguir });
  if (m.tipo === 'audio') return el('audio', { src, controls: true, preload: 'none' });
  if (m.tipo === 'video') return el('video', { src, controls: true, preload: 'none' });
  return el('a', { class: 'documento', href: src, target: '_blank', rel: 'noopener', texto: m.nombreArchivo || 'Documento' });
}

function burbuja(m, todos) {
  const propia = m.direccion === 'entrante';
  const partes = [];

  if (m.tipo === 'boton' || m.tipo === 'respuesta_interactiva') partes.push(el('div', { class: 'etiqueta', texto: 'Respuesta con botón' }));
  if (['imagen', 'audio', 'documento', 'video', 'sticker'].includes(m.tipo)) {
    partes.push(contenidoMedia(m));
    if (m.pie) partes.push(el('div', { texto: m.pie }));
  } else if (m.tipo === 'plantilla' && m.plantilla) {
    partes.push(el('div', { class: 'etiqueta', texto: `Plantilla ${m.plantilla.nombre}` }));
    if (m.plantilla.encabezado) partes.push(el('div', { class: 'encabezado', texto: m.plantilla.encabezado }));
    partes.push(el('div', { texto: m.plantilla.texto }));
    if (m.plantilla.pie) partes.push(el('div', { class: 'pie-plantilla', texto: m.plantilla.pie }));
  } else {
    partes.push(el('div', { texto: m.texto || '' }));
  }

  // Botones: de plantilla (respuesta rápida) o de un interactivo.
  const elegido = m.respondidoCon ? todos.find((x) => x.wamid === m.respondidoCon) : null;
  if (!propia && m.tipo === 'plantilla' && m.plantilla?.botones?.length) {
    partes.push(el('div', { class: 'botones' }, m.plantilla.botones.map((b) =>
      el('button', { type: 'button', disabled: !!elegido, class: elegido?.texto === b ? 'elegido' : undefined, texto: b, onclick: () => responder({ tipo: 'boton', responde_a: m.wamid, texto: b }) }))));
  }
  if (!propia && m.tipo === 'interactivo' && m.opciones?.length) {
    const botonDe = (o) => el('button', { type: 'button', disabled: !!elegido, class: elegido?.texto === o.titulo ? 'elegido' : undefined, onclick: () => responder({ tipo: 'respuesta_interactiva', responde_a: m.wamid, id: o.id }) },
      o.titulo, o.descripcion ? el('small', { texto: o.descripcion }) : null);
    if (m.subtipo === 'list') {
      const filas = el('div', { class: 'filas', hidden: true }, m.opciones.map(botonDe));
      partes.push(el('div', { class: 'botones' }, el('button', { type: 'button', texto: m.botonLista || 'Ver opciones', onclick: () => (filas.hidden = !filas.hidden) })), filas);
    } else {
      partes.push(el('div', { class: 'botones' }, m.opciones.map(botonDe)));
    }
  }

  // Pie de la burbuja: hora y estado.
  const meta = [el('span', { texto: hora(m.creado) })];
  if (propia) {
    const e = m.entrega || {};
    if (e.estado === 'entregado') meta.push(el('span', { title: 'Chatwoot aceptó el webhook (200)', texto: '✓ Chatwoot' }));
    else if (e.estado === 'error') {
      meta.push(el('span', { class: 'no-entregado', title: e.detalle || '', texto: `no llegó (${e.codigo ?? 'red'})` }));
      meta.push(el('button', { type: 'button', class: 'reintentar', texto: 'Reintentar', onclick: () => reintentar(m.wamid) }));
    } else meta.push(el('span', { texto: 'enviando…' }));
  } else {
    const s = m.estados || {};
    if (s.failed) meta.push(el('span', { class: 'ticks failed', title: 'Estado failed enviado a Chatwoot', texto: '✗ falló' }));
    else if (s.read) meta.push(el('span', { class: 'ticks read', title: 'Chatwoot recibió: leído', texto: '✓✓' }));
    else if (s.delivered) meta.push(el('span', { class: 'ticks', title: 'Chatwoot recibió: entregado', texto: '✓✓' }));
    else if (s.sent) meta.push(el('span', { class: 'ticks', title: 'Chatwoot recibió: enviado', texto: '✓' }));
    else meta.push(el('span', { title: 'Aún no se ha mandado ningún estado', texto: '…' }));
  }
  const errorEstado = m.errorEstado ? el('div', { class: 'error-detalle', texto: `${m.errorEstado.code}: ${m.errorEstado.details}` }) : null;
  const errorEntrega = !propia && m.entregaEstados?.estado === 'error' ? el('div', { class: 'error-detalle', texto: `El estado no llegó a Chatwoot (${m.entregaEstados.codigo ?? 'red'})` }) : null;

  return el('article', { class: `burbuja${propia ? ' propia' : ''}`, 'data-wamid': m.wamid }, partes, errorEstado, errorEntrega, el('div', { class: 'meta' }, meta));
}

// ------------------------------------------------------------------ acciones

async function enviarEntrante(cuerpo) {
  const p = estado.datos.clientes.find((x) => x.telefono === estado.seleccion);
  if (!p) return;
  try {
    const r = await api('POST', '/simular/entrante', { telefono: p.telefono, idempotencia: nuevaClave(), ...cuerpo });
    if (r.entrega && r.entrega.ok === false) avisar(`Chatwoot no aceptó el mensaje (${r.entrega.codigo ?? 'sin respuesta'}). Puedes reintentar desde la burbuja.`);
  } catch (e) {
    avisar(e.message);
  }
  estado.version = null;
}

const responder = (cuerpo) => enviarEntrante(cuerpo);

async function reintentar(wamid) {
  try {
    await api('POST', `/api/mensajes/${encodeURIComponent(wamid)}/reenviar`);
  } catch (e) {
    avisar(e.message);
  }
}

function pintarMenu() {
  const menu = $('#menu-adjuntos');
  if (menu.childElementCount) return;
  menu.append(
    el('small', { texto: 'Solo archivos de muestra (sin datos de nadie). El texto escrito va como pie.' }),
    ...estado.datos.muestras.map((mu) => el('button', { type: 'button', role: 'menuitem', texto: mu.titulo, onclick: () => adjuntar(mu) })),
  );
}

function abrirMenu(abrir) {
  $('#menu-adjuntos').hidden = !abrir;
  $('#clip').setAttribute('aria-expanded', String(abrir));
}

async function adjuntar(muestra) {
  abrirMenu(false);
  const pie = $('#texto').value.trim();
  $('#texto').value = '';
  await enviarEntrante({ tipo: muestra.tipo, muestra: muestra.id, pie: muestra.tipo === 'audio' ? undefined : pie || undefined });
}

$('#clip').addEventListener('click', () => abrirMenu($('#menu-adjuntos').hidden));
document.addEventListener('keydown', (e) => e.key === 'Escape' && abrirMenu(false));
document.addEventListener('click', (e) => !e.target.closest('.adjuntar') && abrirMenu(false));

$('#escribir').addEventListener('submit', async (e) => {
  e.preventDefault();
  const texto = $('#texto').value.trim();
  if (!texto) return;
  $('#texto').value = '';
  await enviarEntrante({ tipo: 'texto', texto });
});

$('#volver').addEventListener('click', () => ($('#app').dataset.vista = 'lista'));

$('#borrar').addEventListener('click', async () => {
  if (!confirm('¿Borrar todas las conversaciones, adjuntos y trazas del simulador? (No borra nada en Chatwoot ni en el CRM.)')) return;
  try {
    await api('DELETE', '/api/datos');
    estado.version = null;
    // La página no llega al CRM (a propósito): los leads de prueba se cierran en el servidor.
    avisar('Borrado. Falta cerrar los leads de prueba en el CRM: en el servidor, /opt/plataforma/simulador/cerrar-leads-crm.sh');
  } catch (e) {
    avisar(e.message);
  }
});

$('#ver-trazas').addEventListener('click', async () => {
  try {
    const t = await api('GET', '/api/trazas');
    $('#trazas').textContent = t.slice().reverse().map((x) =>
      `${x.en}  ${x.tipo.padEnd(7)} ${[x.metodo, x.ruta].filter(Boolean).join(' ')} → ${x.codigo ?? '-'}${x.wamid ? `  ${x.wamid}` : ''}${x.detalle ? `  · ${x.detalle}` : ''}`).join('\n') || 'Sin trazas.';
    $('#dlg-trazas').showModal();
  } catch (e) {
    avisar(e.message);
  }
});

sondear();
