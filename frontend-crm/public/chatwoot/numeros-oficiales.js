/*
 * «Números oficiales (API de Meta)» en el menú de la izquierda de Chatwoot, solo para quien puede
 * conectar. Lo carga `cargador.js` (DASHBOARD_SCRIPTS). Sin fork de Chatwoot. Hermano de `numeros-qr.js`
 * mismo sitio en el menú (justo después), misma sesión en X-Cw-*, mismo tema de Chatwoot, mismas reglas de rol.
 *
 * El negocio conecta un número de WhatsApp por la API oficial de Meta (Cloud API) con los datos de su cuenta de Meta
 * (identificador del número, identificador de la cuenta de WhatsApp y token permanente de un usuario del sistema); ve si
 * está conectado, su calidad y su límite de mensajes; cambia el token o el nombre; y lo quita. Cada número es una bandeja
 * de Chatwoot donde responden las asesoras (sin IA).: quién puede lo decide el CRM (el permiso
 * «Conexiones» del usuario del CRM vinculado; `quien-conecta.ts`). El script mira en Chatwoot (GET /api/v1/profile) si la
 * persona es de la cuenta de la URL (cualquier rol) y le pregunta al CRM; con `{activo:false}` no enseña nada.
 *
 * CRM, `<origen del CRM>/api/chatwoot-botones/numeros-oficiales` (sesión de Chatwoot en X-Cw-*, sin cookies):
 *   GET  /                              → {activo:false} | {activo:true, lineas:[{bandejaId, nombre, numero}]}
 *   POST / {nombre, phoneNumberId, wabaId, token} → 201 {linea, estado} | 422 {errores:{campo: texto}}
 *   GET  /:bandeja/estado               → {conectado, motivo, estado, calidad, limite, webhook, enAppWhatsapp, tokenRechazado…}
 *   POST /:bandeja/webhook              → el estado, con el webhook vuelto a registrar
 *   POST /:bandeja/actualizar {nombre?, token?} → {linea, estado|null} | 422 {errores}
 *   GET  /:bandeja/quitar               → {nombre, conversaciones, leads, contactos}
 *   POST /:bandeja/quitar {confirmacion} → {completo, pasos:[{paso, estado, detalle}], conteos} | 422 {errores:{confirmacion}}
 *
 * El token: se escribe en un campo de contraseña, va UNA vez al CRM y se borra del formulario al terminar (bien o mal no
 * importa: al salir de la vista). Nunca se vuelve a enseñar (el CRM no lo devuelve). Nada que venga del servidor va por
 * innerHTML (solo textContent). Pruebas: frontend-crm/src/app/chatwoot-botones/numeros-oficiales.spec.ts.
 */
(function () {
  'use strict';
  if (window.__negocioNumerosOficiales) return;

  var SRC = (document.currentScript && document.currentScript.src) || window.__negocioNumerosOficialesSrc || '';
  var API = '';
  try {
    API = SRC ? new URL('/api/chatwoot-botones/numeros-oficiales', SRC).toString() : '';
  } catch (e) {
    API = '';
  }
  if (!API) return;

  var ID_MENU = 'negocio-numeros-oficiales';
  var ID_CAPA = 'negocio-numeros-oficiales-capa';
  var ID_TITULO = 'negocio-numeros-oficiales-titulo';
  var ID_ESTILO = 'negocio-numeros-oficiales-estilo';
  var ID_CONFIRMA = 'negocio-numeros-oficiales-confirma';
  /** Justo después de «Números por QR» (numeros-qr.js) o, si no está, de «IA de WhatsApp» (botones-ia.js). */
  var ID_ANTERIORES = ['negocio-numeros-qr', 'negocio-ia-general'];
  var TEXTO_MENU = 'Números oficiales (API de Meta)';
  var SUGERENCIA = 'WhatsApp · ';
  var RELEER_MS = (window.__negocioNumerosOficialesTiempos && window.__negocioNumerosOficialesTiempos.releerMs) || 5 * 60 * 1000;

  var detenido = false;
  var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : function (f) { return setTimeout(f, 16); };
  var log = function (t) { try { console.debug('[numeros-oficiales] ' + t); } catch (e) { /* nada */ } };

  // ───────────────────────────── sesión de Chatwoot y CRM ─────────────────────────────

  function sesion() {
    var m = document.cookie.match(/(?:^|;\s*)cw_d_session_info=([^;]*)/);
    if (!m) return null;
    try {
      var h = JSON.parse(decodeURIComponent(m[1]));
      return h && h['access-token'] && h.client && h.uid ? h : null;
    } catch (e) {
      return null;
    }
  }

  function texto(v) { return typeof v === 'string' && v.trim() ? v.trim() : ''; }

  function leerRespuesta(r) {
    return r.text().then(function (t) {
      var j = {};
      try { j = t ? JSON.parse(t) : {}; } catch (e) { j = {}; }
      if (!r.ok) {
        var errores = j && j.errores && typeof j.errores === 'object' ? j.errores : {};
        var err = new Error(texto(errores.general) || texto(j && j.mensaje) || 'El servidor respondió con un error (' + r.status + ').');
        err.status = r.status;
        err.errores = errores;
        throw err;
      }
      return j;
    });
  }

  var SIN_RED = 'No se pudo contactar con el CRM. Revisa la conexión e inténtalo de nuevo.';

  function chatwoot(ruta) {
    var s = sesion();
    if (!s) return Promise.reject(new Error('sin sesión de Chatwoot'));
    var h = { 'Content-Type': 'application/json', 'access-token': s['access-token'], client: s.client, uid: s.uid, 'token-type': s['token-type'] || 'Bearer' };
    if (s.expiry) h.expiry = String(s.expiry);
    return fetch(ruta, { method: 'GET', headers: h, credentials: 'same-origin' }).then(leerRespuesta);
  }

  function dispositivo() {
    try {
      var d = window.localStorage.getItem('negocio.dispositivo');
      return d && /^[A-Za-z0-9-]{8,64}$/.test(d) ? d : '';
    } catch (e) {
      return '';
    }
  }

  function crm(metodo, ruta, cuerpo) {
    var s = sesion();
    if (!s) return Promise.reject(new Error('No hay sesión de Chatwoot: vuelve a entrar.'));
    var h = { 'Content-Type': 'application/json', 'X-Cw-Access-Token': s['access-token'], 'X-Cw-Client': s.client, 'X-Cw-Uid': s.uid };
    var d = dispositivo();
    if (d) h['X-Dispositivo'] = d;
    return fetch(API + ruta, {
      method: metodo,
      headers: h,
      credentials: 'omit',
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    }).then(leerRespuesta, function () { throw new Error(SIN_RED); });
  }

  function rutaDe(bandeja, accion) { return '/' + encodeURIComponent(String(bandeja)) + '/' + accion; }

  // ───────────────────────────── reglas puras ─────────────────────────────

  /** «+573001234567» → «+57 300 123 4567»; otro número, con «+». */
  function numeroLegible(n) {
    var d = String(n || '').replace(/[^\d]/g, '');
    if (!/^\d{8,15}$/.test(d)) return String(n || '');
    if (d.length === 12 && d.indexOf('57') === 0) return '+57 ' + d.slice(2, 5) + ' ' + d.slice(5, 8) + ' ' + d.slice(8);
    return '+' + d;
  }

  var CALIDAD = { GREEN: 'alta', YELLOW: 'media', RED: 'baja' };
  function calidadLegible(c) { return CALIDAD[c] || 'sin calificar'; }

  var LIMITES = { TIER_50: '50', TIER_250: '250', TIER_1K: '1.000', TIER_2K: '2.000', TIER_10K: '10.000', TIER_100K: '100.000' };
  /** El límite de Meta de personas a las que se puede escribir primero en 24 h. */
  function limiteLegible(l) {
    if (l === 'TIER_UNLIMITED') return 'sin límite de personas al día';
    return LIMITES[l] ? 'hasta ' + LIMITES[l] + ' personas nuevas al día' : '';
  }

  /** El chip: conectado, revisar o comprobando. */
  function tonoDe(e) {
    if (!e) return { texto: 'Comprobando…', tono: 'gris' };
    if (e.error) return { texto: 'Sin revisar', tono: 'gris' };
    return e.conectado ? { texto: 'Conectado', tono: 'ok' } : { texto: 'Revisar', tono: 'pendiente' };
  }

  // ───────────────────────────── rol y estado ─────────────────────────────

  var rol = { cuenta: null, admin: false, pidiendo: false, fallo: false };

  function cuentaDeLaUrl() {
    var m = /^\/app\/accounts\/(\d+)(?:\/|$)/.exec(window.location.pathname);
    return m ? Number(m[1]) : null;
  }

  function esAdmin() { return rol.admin && rol.cuenta !== null && rol.cuenta === cuentaDeLaUrl(); }
  function encendido() { return esAdmin() && !!(estado.info && estado.info.activo === true); }

  function nuevoVacio() { return { nombre: SUGERENCIA, phoneNumberId: '', wabaId: '', token: '', errores: {}, enviando: false }; }

  var estado = {
    info: null,
    abierto: false,
    /** lista | nuevo | actualizar | quitar */
    vista: 'lista',
    cargandoLista: false,
    errorLista: '',
    aviso: '',
    /** El estado de cada línea: {bandejaId: {...} | {error}}. */
    estados: {},
    registrando: {},
    nuevo: nuevoVacio(),
    /** {bandejaId, nombreActual, nombre, token, errores, enviando} */
    actualizar: null,
    /** {bandejaId, nombre, cargando, resumen, errorResumen, escrito, enviando, error, informe} */
    quitar: null,
  };

  function comprobarRol() {
    if (detenido) return;
    var cuenta = cuentaDeLaUrl();
    if (cuenta === null) return;
    if (!sesion()) {
      if (rol.admin) { rol.admin = false; rol.cuenta = null; quitarTodo(); }
      return;
    }
    if (rol.pidiendo || rol.cuenta === cuenta) return;
    rol.pidiendo = true;
    chatwoot('/api/v1/profile').then(
      function (p) {
        var a = ((p && p.accounts) || []).filter(function (x) { return Number(x.id) === cuenta; })[0];
        // basta ser de la cuenta de la URL (administrador o asesora); el permiso lo decide el CRM.
        var r = a ? a.role : p && !Array.isArray(p.accounts) ? p.role : null;
        rol.admin = r === 'administrator' || r === 'agent';
        rol.fallo = false;
      },
      function (e) {
        rol.admin = false;
        rol.fallo = true;
        log('no se pudo leer el rol (' + e.message + ')');
      }
    ).then(function () {
      rol.pidiendo = false;
      rol.cuenta = cuenta;
      estado.info = null;
      if (detenido) return;
      if (!esAdmin()) { quitarTodo(); return; }
      cargarInfo();
    });
  }

  function aplicarInfo(j) {
    estado.info = j && j.activo === true
      ? { activo: true, lineas: (Array.isArray(j.lineas) ? j.lineas : []).filter(function (l) { return l && Number(l.bandejaId) > 0; }) }
      : { activo: false };
    if (!encendido()) { quitarTodo(); return false; }
    asegurarMenu();
    return true;
  }

  function cargarInfo() {
    if (detenido || !esAdmin()) return Promise.resolve();
    return crm('GET', '').then(aplicarInfo, function (e) {
      if (e.status === 401 || e.status === 403) { estado.info = null; quitarTodo(); }
      log('el CRM no dijo si enseñar «' + TEXTO_MENU + '» (' + e.message + ')');
    });
  }

  // ───────────────────────────── menú ─────────────────────────────

  var ANCLAS = ['Settings', 'Reports', 'Inbox', 'Conversation', 'Contacts'];
  function menu() {
    var respaldo = null;
    for (var i = 0; i < ANCLAS.length; i++) {
      var cabecera = document.querySelector('aside nav > ul > li > [name="' + ANCLAS[i] + '"]');
      var li = cabecera && cabecera.parentElement;
      if (!li || !li.parentElement) continue;
      var m = { lista: li.parentElement, modelo: li, cabecera: cabecera };
      if (window.getComputedStyle(li).display !== 'none') return m;
      if (!respaldo) respaldo = m;
    }
    return respaldo;
  }

  var CLASES_DE_ESTADO = ['text-n-slate-12', 'text-n-slate-11', 'bg-n-alpha-2', 'font-medium', 'hover:bg-n-alpha-2'];
  function clasesInactivas(cabecera) {
    var base = String((cabecera && cabecera.className) || '').split(/\s+/).filter(function (c) { return c && CLASES_DE_ESTADO.indexOf(c) < 0; });
    return base.concat(['text-n-slate-11', 'hover:bg-n-alpha-2']).join(' ');
  }

  /** Lucide «shield-check». Constante: nunca lleva datos del servidor. */
  var ICONO =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>' +
    '<path d="m9 12 2 2 4-4"/></svg>';

  function crearMenu(m) {
    var li = document.createElement('li');
    li.id = ID_MENU;
    li.className = m.modelo.className;
    var a = document.createElement('a');
    a.setAttribute('role', 'button');
    a.href = '#';
    a.className = clasesInactivas(m.cabecera);
    a.setAttribute('aria-haspopup', 'dialog');
    a.title = TEXTO_MENU + ': conectar números de WhatsApp por la API oficial de Meta.';
    var icono = document.createElement('div');
    icono.className = 'relative flex items-center gap-2';
    icono.innerHTML = ICONO;
    var caja = document.createElement('div');
    caja.className = 'flex items-center gap-1.5 flex-grow justify-between min-w-0 flex-1';
    var span = document.createElement('span');
    span.className = 'truncate text-body-main';
    span.textContent = TEXTO_MENU;
    caja.appendChild(span);
    a.appendChild(icono);
    a.appendChild(caja);
    a.addEventListener('click', function (e) { e.preventDefault(); abrirPanel(); });
    li.appendChild(a);
    m.lista.appendChild(li);
    return li;
  }

  var avisoSinMenu = false;
  function asegurarMenu() {
    if (detenido || !encendido()) return;
    var li = document.getElementById(ID_MENU);
    if (!li) {
      var m = menu();
      if (!m) {
        if (!avisoSinMenu) log('no encuentro el menú de la izquierda');
        avisoSinMenu = true;
        return;
      }
      avisoSinMenu = false;
      li = crearMenu(m);
    }
    for (var i = 0; i < ID_ANTERIORES.length; i++) {
      var antes = document.getElementById(ID_ANTERIORES[i]);
      if (antes && antes.parentElement === li.parentElement) {
        if (antes.nextElementSibling !== li) antes.parentElement.insertBefore(li, antes.nextElementSibling);
        return;
      }
    }
  }

  // ───────────────────────────── estilo (el de numeros-qr.js, sin lo del QR) ─────────────────────────────

  function asegurarEstilo() {
    if (document.getElementById(ID_ESTILO)) return;
    var C = '#' + ID_CAPA;
    var s = document.createElement('style');
    s.id = ID_ESTILO;
    s.textContent = [
      C + ' { position: fixed; inset: 0; z-index: 10000; display: flex; align-items: flex-start; justify-content: center;' +
        ' padding: 6vh 16px; overflow: auto; background: rgb(0 0 0 / 0.45);' +
        ' --q-texto: rgb(var(--slate-12, 28 32 36)); --q-suave: rgb(var(--slate-11, 96 100 108));' +
        ' --q-linea: rgb(var(--slate-6, 223 225 230)); --q-borde-entrada: rgb(var(--slate-8, 185 187 198));' +
        ' --q-fondo: rgb(var(--solid-2, 255 255 255)); --q-entrada: rgb(var(--solid-1, 255 255 255));' +
        ' --q-relleno: rgb(var(--slate-9, 139 141 152) / 0.12);' +
        ' --q-accion: rgb(var(--blue-9, 39 129 246)); --q-foco: rgb(var(--blue-9, 39 129 246));' +
        ' --q-peligro: rgb(var(--ruby-9, 229 70 102)); --q-error: rgb(var(--ruby-11, 202 36 77));' +
        ' --q-ok-fondo: rgb(var(--teal-3, 224 248 243)); --q-ok-tinta: rgb(var(--teal-11, 0 133 115));' +
        ' --q-pend-fondo: rgb(var(--amber-3, 255 247 194)); --q-pend-tinta: rgb(var(--amber-11, 171 100 0));' +
        ' --q-gris-fondo: rgb(var(--slate-3, 240 240 243)); --q-gris-tinta: rgb(var(--slate-11, 96 100 108)); }',
      C + ' [hidden] { display: none !important; }',
      C + ' .q-caja { width: 100%; max-width: 620px; box-sizing: border-box; border-radius: 12px; padding: 20px 22px;' +
        ' background: var(--q-fondo); color: var(--q-texto); border: 1px solid var(--q-linea);' +
        ' box-shadow: 0 12px 40px rgb(0 0 0 / 0.35); font-size: 13.5px; line-height: 1.5; }',
      C + ' .q-cabeza { display: flex; align-items: center; justify-content: space-between; gap: 12px; }',
      C + ' .q-cabeza h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 16px; line-height: 24px; font-weight: 700; color: var(--q-texto); }',
      C + ' .q-cabeza h2:focus, ' + C + ' h3:focus { outline: none; }',
      C + ' h3 { margin: 14px 0 4px; font-size: 14px; line-height: 20px; font-weight: 600; color: var(--q-texto); }',
      C + ' p { margin: 6px 0 0; }',
      C + ' .q-suave { color: var(--q-suave); }',
      C + ' .q-error { color: var(--q-error); font-weight: 600; }',
      C + ' .q-aviso { margin-top: 10px; padding: 8px 10px; border-radius: 8px; background: var(--q-relleno); }',
      C + ' .q-lista { list-style: none; margin: 12px 0 0; padding: 0; }',
      C + ' .q-lista > li { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; padding: 10px 0; border-top: 1px solid var(--q-linea); }',
      C + ' .q-lista > li:last-child { border-bottom: 1px solid var(--q-linea); }',
      C + ' .q-dato { flex: 1 1 240px; min-width: 0; }',
      C + ' .q-nombre { display: block; font-weight: 600; overflow-wrap: anywhere; }',
      C + ' .q-sub { display: block; font-size: 12.5px; color: var(--q-suave); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }',
      C + ' .q-chip { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; padding: 2px 9px; border-radius: 9999px;' +
        ' font-size: 12px; line-height: 18px; font-weight: 600; white-space: nowrap; background: var(--q-gris-fondo); color: var(--q-gris-tinta); }',
      C + ' .q-chip::before { content: ""; width: 7px; height: 7px; border-radius: 9999px; background: currentColor; }',
      C + ' .q-chip[data-tono="ok"] { background: var(--q-ok-fondo); color: var(--q-ok-tinta); }',
      C + ' .q-chip[data-tono="pendiente"] { background: var(--q-pend-fondo); color: var(--q-pend-tinta); }',
      C + ' .q-acciones { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }',
      C + ' .q-fila-acciones { display: flex; flex-wrap: wrap; gap: 8px; }',
      C + ' .q-boton { display: inline-flex; align-items: center; justify-content: center; min-height: 32px; padding: 6px 12px;' +
        ' border-radius: 8px; border: 1px solid var(--q-linea); background: transparent; color: var(--q-texto);' +
        ' font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; white-space: nowrap; flex-shrink: 0; }',
      C + ' .q-boton:hover:not(:disabled) { background: var(--q-relleno); }',
      C + ' .q-boton.q-primario { background: var(--q-accion); border-color: var(--q-accion); color: #fff; }',
      C + ' .q-boton.q-peligro { background: var(--q-peligro); border-color: var(--q-peligro); color: #fff; }',
      C + ' .q-boton:disabled { opacity: 0.55; cursor: not-allowed; }',
      C + ' .q-cerrar { min-height: 32px; width: 32px; padding: 0; border-color: transparent; font-size: 16px; }',
      C + ' :is(button, a, input):focus-visible { outline: 2px solid var(--q-foco); outline-offset: 2px; }',
      C + ' label { display: block; margin-top: 12px; font-weight: 600; }',
      C + ' input[type="text"], ' + C + ' input[type="password"] { display: block; width: 100%; box-sizing: border-box; margin-top: 6px; padding: 8px 10px;' +
        ' border-radius: 8px; border: 1px solid var(--q-borde-entrada); background: var(--q-entrada); color: var(--q-texto); font: inherit; font-size: 14px; }',
      C + ' input[aria-invalid="true"] { border-color: var(--q-error); }',
      C + ' .q-pasos { margin: 8px 0 0; padding-left: 20px; list-style: decimal; }',
      C + ' .q-pasos li { margin: 4px 0; }',
    ].join('\n');
    (document.head || document.documentElement).appendChild(s);
  }

  // ───────────────────────────── piezas ─────────────────────────────

  function el(etiqueta, contenido, clase) {
    var e = document.createElement(etiqueta);
    if (contenido) e.textContent = contenido;
    if (clase) e.className = clase;
    return e;
  }

  function boton(contenido, tipo, alPulsar, clave) {
    var b = el('button', contenido, 'q-boton' + (tipo ? ' q-' + tipo : ''));
    b.type = 'button';
    if (clave) b.setAttribute('data-foco', clave);
    b.addEventListener('click', function (e) { e.preventDefault(); alPulsar(); });
    return b;
  }

  function cuantos(n, uno, varios) { n = Number(n) || 0; return n + ' ' + (n === 1 ? uno : varios); }
  function claveNombre(t) { return String(t || '').normalize('NFC').trim().toLocaleLowerCase('es'); }

  // ───────────────────────────── panel ─────────────────────────────

  function capa() { return document.getElementById(ID_CAPA); }
  function cuerpoPanel() { var c = capa(); return c && c.querySelector('[data-cuerpo]'); }

  function abrirPanel() {
    if (!encendido()) return;
    estado.abierto = true;
    estado.aviso = '';
    estado.vista = 'lista';
    asegurarEstilo();
    construirCapa();
    pintarVista(false);
    cargarLista();
  }

  /** Al salir de una vista con formulario, el token se borra de la memoria del script. */
  function olvidarFormularios() {
    estado.nuevo = nuevoVacio();
    estado.actualizar = null;
    estado.quitar = null;
  }

  function cerrarPanel() {
    estado.abierto = false;
    estado.vista = 'lista';
    olvidarFormularios();
    var c = capa();
    if (c) c.remove();
    document.removeEventListener('keydown', alTeclear, true);
    var a = document.querySelector('#' + ID_MENU + ' a');
    if (a) try { a.focus(); } catch (e) { /* nada */ }
  }

  function enfocables(caja) {
    return Array.prototype.filter.call(caja.querySelectorAll('button, [href], input, [tabindex]:not([tabindex="-1"])'), function (x) {
      return !x.disabled && !x.closest('[hidden]');
    });
  }

  function alTeclear(e) {
    var c = capa();
    if (!c) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cerrarPanel();
      return;
    }
    if (e.key !== 'Tab') return;
    var caja = c.querySelector('[role="dialog"]');
    var f = enfocables(caja);
    if (!f.length) return;
    var activo = document.activeElement;
    var dentro = caja.contains(activo);
    if (e.shiftKey && (!dentro || activo === f[0])) {
      e.preventDefault();
      f[f.length - 1].focus();
    } else if (!e.shiftKey && (!dentro || activo === f[f.length - 1])) {
      e.preventDefault();
      f[0].focus();
    }
  }

  function construirCapa() {
    var vieja = capa();
    if (vieja) vieja.remove();
    var fondo = el('div');
    fondo.id = ID_CAPA;
    fondo.addEventListener('mousedown', function (e) { if (e.target === fondo) cerrarPanel(); });
    var caja = el('div', '', 'q-caja');
    caja.setAttribute('role', 'dialog');
    caja.setAttribute('aria-modal', 'true');
    caja.setAttribute('aria-labelledby', ID_TITULO);
    var cabeza = el('div', '', 'q-cabeza');
    var titulo = el('h2');
    titulo.id = ID_TITULO;
    titulo.tabIndex = -1;
    var icono = el('span');
    icono.innerHTML = ICONO;
    titulo.appendChild(icono);
    titulo.appendChild(document.createTextNode(TEXTO_MENU));
    cabeza.appendChild(titulo);
    var x = boton('✕', 'cerrar', cerrarPanel, 'cerrar');
    x.setAttribute('aria-label', 'Cerrar');
    x.setAttribute('data-cerrar', '');
    cabeza.appendChild(x);
    caja.appendChild(cabeza);
    var cuerpo = el('div');
    cuerpo.setAttribute('data-cuerpo', '');
    caja.appendChild(cuerpo);
    fondo.appendChild(caja);
    document.body.appendChild(fondo);
    document.addEventListener('keydown', alTeclear, true);
    try { titulo.focus(); } catch (e) { /* nada */ }
  }

  function irA(vista) {
    if (vista === 'lista') olvidarFormularios();
    estado.vista = vista;
    pintarVista(true);
  }

  function pintarVista(enfocar) {
    var cuerpo = cuerpoPanel();
    if (!cuerpo) return;
    var activo = document.activeElement;
    var clave = activo && cuerpo.contains(activo) ? activo.getAttribute('data-foco') : null;
    cuerpo.textContent = '';
    var foco;
    if (estado.vista === 'nuevo') foco = vistaNuevo(cuerpo);
    else if (estado.vista === 'actualizar') foco = vistaActualizar(cuerpo);
    else if (estado.vista === 'quitar') foco = vistaQuitar(cuerpo);
    else foco = vistaLista(cuerpo);
    var destino = enfocar ? foco : clave ? cuerpo.querySelector('[data-foco="' + clave.replace(/["\\]/g, '\\$&') + '"]') : null;
    if (destino) try { destino.focus(); } catch (e) { /* nada */ }
  }

  function repintarSi(vista) { if (estado.abierto && estado.vista === vista) pintarVista(false); }

  // ── lista ──

  function cargarLista() {
    estado.cargandoLista = true;
    estado.errorLista = '';
    return crm('GET', '').then(
      function (j) {
        estado.cargandoLista = false;
        if (!aplicarInfo(j)) return;
        repintarSi('lista');
        estado.info.lineas.forEach(function (l) { cargarEstado(l.bandejaId); });
      },
      function (e) {
        estado.cargandoLista = false;
        estado.errorLista = e.message;
        repintarSi('lista');
      }
    );
  }

  function cargarEstado(bandejaId) {
    delete estado.estados[bandejaId];
    repintarSi('lista');
    return crm('GET', rutaDe(bandejaId, 'estado')).then(
      function (j) { estado.estados[bandejaId] = j || {}; repintarSi('lista'); },
      function (e) { estado.estados[bandejaId] = { error: e.message }; repintarSi('lista'); }
    );
  }

  function vistaLista(c) {
    c.appendChild(el('p', 'Conecta números de WhatsApp por la API oficial de Meta, con los datos de la cuenta de Meta del negocio. ' +
      'Cada número es una línea que atienden solo las asesoras (sin IA); sus conversaciones entran al CRM como leads.', 'q-suave'));
    if (estado.aviso) {
      var aviso = el('p', estado.aviso, 'q-aviso');
      aviso.setAttribute('role', 'status');
      aviso.setAttribute('data-aviso', '');
      c.appendChild(aviso);
    }
    if (estado.errorLista) {
      var err = el('p', estado.errorLista, 'q-error');
      err.setAttribute('role', 'alert');
      err.setAttribute('data-error-lista', '');
      c.appendChild(err);
    }
    var lineas = (estado.info && estado.info.lineas) || [];
    var lista = el('ul', '', 'q-lista');
    lista.setAttribute('data-lista', '');
    lista.setAttribute('aria-label', 'Números oficiales conectados');
    lineas.forEach(function (l) { lista.appendChild(filaLinea(l)); });
    if (lineas.length) c.appendChild(lista);
    else if (estado.cargandoLista) c.appendChild(el('p', 'Cargando…', 'q-suave'));
    else if (!estado.errorLista) {
      var vacio = el('p', 'No hay números oficiales conectados desde aquí.', 'q-suave');
      vacio.setAttribute('data-vacio', '');
      c.appendChild(vacio);
    }
    var acciones = el('div', '', 'q-acciones');
    var conectar = boton('Conectar un número', 'primario', function () { estado.nuevo = nuevoVacio(); irA('nuevo'); }, 'conectar');
    conectar.setAttribute('data-conectar', '');
    acciones.appendChild(conectar);
    c.appendChild(acciones);
    return conectar;
  }

  function filaLinea(l) {
    var li = el('li');
    li.setAttribute('data-bandeja', String(l.bandejaId));
    var nombre = texto(l.nombre) || 'Bandeja ' + l.bandejaId;
    var e = estado.estados[l.bandejaId];
    var dato = el('div', '', 'q-dato');
    dato.appendChild(el('span', nombre, 'q-nombre'));
    var partes = [];
    if (texto(l.numero)) partes.push(numeroLegible(l.numero));
    if (e && !e.error) {
      if (texto(e.calidad)) partes.push('Calidad ' + calidadLegible(e.calidad));
      var lim = limiteLegible(e.limite);
      if (lim) partes.push(lim);
    }
    if (partes.length) dato.appendChild(el('span', partes.join(' · '), 'q-sub'));
    var motivo = e ? (e.error ? e.error : texto(e.motivo)) : '';
    if (motivo) {
      var m = el('span', motivo, 'q-sub');
      m.setAttribute('data-motivo', '');
      dato.appendChild(m);
    }
    if (e && e.enAppWhatsapp === true) dato.appendChild(el('span', 'Meta dice que el número sigue en la app WhatsApp Business del teléfono.', 'q-sub'));
    li.appendChild(dato);
    var t = tonoDe(e);
    var chip = el('span', t.texto, 'q-chip');
    chip.setAttribute('data-chip', '');
    chip.setAttribute('data-tono', t.tono);
    li.appendChild(chip);
    var acc = el('div', '', 'q-fila-acciones');
    if (e && !e.error && e.webhook && e.webhook !== 'registrado' && !e.tokenRechazado) {
      var w = boton(estado.registrando[l.bandejaId] ? 'Registrando…' : 'Volver a registrar el webhook', null, function () { registrar(l.bandejaId); }, 'webhook:' + l.bandejaId);
      w.disabled = !!estado.registrando[l.bandejaId];
      w.setAttribute('data-webhook', '');
      acc.appendChild(w);
    }
    var act = boton('Actualizar datos', null, function () {
      estado.actualizar = { bandejaId: l.bandejaId, nombreActual: nombre, nombre: nombre, token: '', errores: {}, enviando: false };
      irA('actualizar');
    }, 'actualizar:' + l.bandejaId);
    act.setAttribute('data-actualizar', '');
    act.setAttribute('aria-label', 'Actualizar los datos de «' + nombre + '»');
    acc.appendChild(act);
    var q = boton('Quitar número', null, function () { abrirQuitar(l.bandejaId, nombre); }, 'quitar:' + l.bandejaId);
    q.setAttribute('data-quitar', '');
    q.setAttribute('aria-label', 'Quitar «' + nombre + '» y borrar lo asociado');
    acc.appendChild(q);
    li.appendChild(acc);
    return li;
  }

  function registrar(bandejaId) {
    if (estado.registrando[bandejaId]) return;
    estado.registrando[bandejaId] = true;
    repintarSi('lista');
    crm('POST', rutaDe(bandejaId, 'webhook'), {}).then(
      function (j) { estado.registrando[bandejaId] = false; estado.estados[bandejaId] = j || {}; repintarSi('lista'); },
      function (e) { estado.registrando[bandejaId] = false; estado.estados[bandejaId] = { error: e.message }; repintarSi('lista'); }
    );
  }

  // ── formulario (conectar y actualizar) ──

  /** Un campo con su etiqueta, ayuda y error. `tipo` 'password' para el token. */
  function campo(form, o) {
    var id = 'negocio-numeros-oficiales-' + o.clave;
    var etiqueta = el('label', o.etiqueta);
    etiqueta.htmlFor = id;
    form.appendChild(etiqueta);
    var entrada = document.createElement('input');
    entrada.type = o.tipo || 'text';
    entrada.id = id;
    entrada.value = o.valor || '';
    entrada.maxLength = o.max || 80;
    entrada.autocomplete = o.tipo === 'password' ? 'new-password' : 'off';
    entrada.spellcheck = false;
    if (o.inputmode) entrada.setAttribute('inputmode', o.inputmode);
    if (o.placeholder) entrada.placeholder = o.placeholder;
    entrada.disabled = !!o.deshabilitado;
    entrada.setAttribute('data-campo', o.clave);
    entrada.setAttribute('data-foco', o.clave);
    var describe = [];
    entrada.addEventListener('input', function () { o.alCambiar(entrada.value); });
    form.appendChild(entrada);
    if (o.ayuda) {
      var ayuda = el('p', o.ayuda, 'q-suave');
      ayuda.id = id + '-ayuda';
      form.appendChild(ayuda);
      describe.push(ayuda.id);
    }
    if (o.error) {
      var err = el('p', o.error, 'q-error');
      err.id = id + '-error';
      err.setAttribute('role', 'alert');
      err.setAttribute('data-error', o.clave);
      form.appendChild(err);
      describe.unshift(err.id);
      entrada.setAttribute('aria-invalid', 'true');
    }
    if (describe.length) entrada.setAttribute('aria-describedby', describe.join(' '));
    return entrada;
  }

  function errorGeneral(form, t) {
    if (!t) return;
    var g = el('p', t, 'q-error');
    g.setAttribute('role', 'alert');
    g.setAttribute('data-error', 'general');
    form.appendChild(g);
  }

  function vistaNuevo(c) {
    var n = estado.nuevo;
    var h = el('h3', 'Conectar un número oficial');
    h.tabIndex = -1;
    c.appendChild(h);
    c.appendChild(el('p', 'Hace falta un número que no esté en uso en la app de WhatsApp, la cuenta de WhatsApp (WABA) verificada en Meta y un token ' +
      'permanente de un usuario del sistema con acceso a esa cuenta. Los identificadores están en WhatsApp Manager › Números de teléfono.', 'q-suave'));
    var form = el('form');
    form.noValidate = true;
    form.setAttribute('data-form-nuevo', '');
    var e = n.errores || {};
    var primero = campo(form, { clave: 'nombre', etiqueta: 'Nombre de la línea', valor: n.nombre, error: e.nombre, deshabilitado: n.enviando,
      placeholder: 'WhatsApp · Línea norte', ayuda: 'Así la verán las asesoras.', alCambiar: function (v) { n.nombre = v; } });
    campo(form, { clave: 'phoneNumberId', etiqueta: 'Identificador del número (Phone Number ID)', valor: n.phoneNumberId, error: e.phoneNumberId,
      deshabilitado: n.enviando, inputmode: 'numeric', max: 30, alCambiar: function (v) { n.phoneNumberId = v; } });
    campo(form, { clave: 'wabaId', etiqueta: 'Identificador de la cuenta de WhatsApp (WABA ID)', valor: n.wabaId, error: e.wabaId,
      deshabilitado: n.enviando, inputmode: 'numeric', max: 30, alCambiar: function (v) { n.wabaId = v; } });
    campo(form, { clave: 'token', etiqueta: 'Token permanente', tipo: 'password', valor: n.token, error: e.token, deshabilitado: n.enviando, max: 2048,
      ayuda: 'Se guarda en Chatwoot y no se vuelve a mostrar.', alCambiar: function (v) { n.token = v; } });
    errorGeneral(form, e.general);
    var acciones = el('div', '', 'q-acciones');
    var enviar = el('button', n.enviando ? 'Conectando…' : 'Conectar', 'q-boton q-primario');
    enviar.type = 'submit';
    enviar.disabled = n.enviando;
    enviar.setAttribute('data-enviar', '');
    acciones.appendChild(enviar);
    var cancelar = boton('Cancelar', null, function () { irA('lista'); }, 'cancelar');
    cancelar.disabled = n.enviando;
    cancelar.setAttribute('data-cancelar', '');
    acciones.appendChild(cancelar);
    form.appendChild(acciones);
    form.addEventListener('submit', function (ev) { ev.preventDefault(); conectar(); });
    c.appendChild(form);
    return primero;
  }

  function conectar() {
    var n = estado.nuevo;
    if (n.enviando) return;
    var errores = {};
    var nombre = String(n.nombre || '').trim();
    if (!nombre || nombre.replace(/[\s·]/g, '') === 'WhatsApp') errores.nombre = 'Escribe el nombre de la línea (el área o la persona de ese número).';
    if (!/^\d{5,25}$/.test(String(n.phoneNumberId || '').trim())) errores.phoneNumberId = 'Pega el identificador del número: solo números.';
    if (!/^\d{5,25}$/.test(String(n.wabaId || '').trim())) errores.wabaId = 'Pega el identificador de la cuenta de WhatsApp: solo números.';
    if (!String(n.token || '').trim()) errores.token = 'Pega el token permanente.';
    n.errores = errores;
    if (Object.keys(errores).length) { pintarVista(true); return; }
    n.enviando = true;
    pintarVista(false);
    crm('POST', '', { nombre: nombre, phoneNumberId: String(n.phoneNumberId).trim(), wabaId: String(n.wabaId).trim(), token: String(n.token).trim() }).then(
      function (j) {
        if (estado.nuevo !== n) return;
        var linea = (j && j.linea) || {};
        var est = (j && j.estado) || null;
        if (Number(linea.bandejaId) > 0 && est) estado.estados[linea.bandejaId] = est;
        estado.aviso = '«' + (texto(linea.nombre) || nombre) + '» quedó conectado' +
          (est && est.conectado ? '.' : ', pero hay algo que revisar: ' + (texto(est && est.motivo) || 'mira su estado en la lista.'));
        irA('lista');
        cargarLista();
      },
      function (e) {
        if (estado.nuevo !== n) return;
        n.enviando = false;
        n.errores = e.status === 422 && e.errores && Object.keys(e.errores).length ? e.errores : { general: e.message };
        pintarVista(true);
      }
    );
  }

  function vistaActualizar(c) {
    var a = estado.actualizar;
    var h = el('h3', 'Actualizar «' + a.nombreActual + '»');
    h.tabIndex = -1;
    c.appendChild(h);
    c.appendChild(el('p', 'Cambia el nombre o pega un token nuevo (por ejemplo, si el anterior venció o se revocó). Lo que dejes igual no cambia.', 'q-suave'));
    var form = el('form');
    form.noValidate = true;
    form.setAttribute('data-form-actualizar', '');
    var e = a.errores || {};
    var primero = campo(form, { clave: 'nombre', etiqueta: 'Nombre de la línea', valor: a.nombre, error: e.nombre, deshabilitado: a.enviando, alCambiar: function (v) { a.nombre = v; } });
    campo(form, { clave: 'token', etiqueta: 'Token nuevo (opcional)', tipo: 'password', valor: a.token, error: e.token, deshabilitado: a.enviando, max: 2048,
      ayuda: 'Déjalo vacío para conservar el actual. El token guardado no se muestra.', alCambiar: function (v) { a.token = v; } });
    errorGeneral(form, e.general);
    var acciones = el('div', '', 'q-acciones');
    var guardar = el('button', a.enviando ? 'Guardando…' : 'Guardar', 'q-boton q-primario');
    guardar.type = 'submit';
    guardar.disabled = a.enviando;
    guardar.setAttribute('data-guardar', '');
    acciones.appendChild(guardar);
    var cancelar = boton('Cancelar', null, function () { irA('lista'); }, 'cancelar');
    cancelar.disabled = a.enviando;
    cancelar.setAttribute('data-cancelar', '');
    acciones.appendChild(cancelar);
    form.appendChild(acciones);
    form.addEventListener('submit', function (ev) { ev.preventDefault(); actualizar(); });
    c.appendChild(form);
    return primero;
  }

  function actualizar() {
    var a = estado.actualizar;
    if (!a || a.enviando) return;
    var cuerpo = {};
    var nombre = String(a.nombre || '').trim();
    if (nombre && nombre !== a.nombreActual) cuerpo.nombre = nombre;
    if (String(a.token || '').trim()) cuerpo.token = String(a.token).trim();
    if (!cuerpo.nombre && !cuerpo.token) { a.errores = { general: 'No hay nada que cambiar.' }; pintarVista(true); return; }
    a.enviando = true;
    a.errores = {};
    pintarVista(false);
    crm('POST', rutaDe(a.bandejaId, 'actualizar'), cuerpo).then(
      function (j) {
        if (estado.actualizar !== a) return;
        if (j && j.estado) estado.estados[a.bandejaId] = j.estado;
        estado.aviso = '«' + (texto(j && j.linea && j.linea.nombre) || a.nombreActual) + '» quedó actualizado' + (cuerpo.token ? ' con el token nuevo.' : '.');
        irA('lista');
        cargarLista();
      },
      function (e) {
        if (estado.actualizar !== a) return;
        a.enviando = false;
        a.errores = e.status === 422 && e.errores && Object.keys(e.errores).length ? e.errores : { general: e.message };
        pintarVista(true);
      }
    );
  }

  // ── quitar ──

  var PASOS_QUITAR = {
    chatwoot: 'Borrar la línea en Chatwoot, sus conversaciones y los contactos sin otra conversación',
    crm: 'Borrar los leads de este número en el CRM',
  };
  var ESTADOS_PASO = { hecho: 'hecho', ya_estaba: 'ya estaba hecho', fallo: 'falló', pendiente: 'pendiente' };

  function abrirQuitar(bandejaId, nombre) {
    var qt = { bandejaId: bandejaId, nombre: nombre, cargando: true, resumen: null, errorResumen: '', escrito: '', enviando: false, error: '', informe: null };
    estado.quitar = qt;
    irA('quitar');
    crm('GET', rutaDe(bandejaId, 'quitar')).then(
      function (j) {
        if (estado.quitar !== qt) return;
        qt.cargando = false;
        qt.resumen = { nombre: texto(j && j.nombre) || nombre, conversaciones: Number(j && j.conversaciones) || 0, leads: Number(j && j.leads) || 0, contactos: Number(j && j.contactos) || 0 };
        if (estado.vista === 'quitar') pintarVista(true);
      },
      function (e) {
        if (estado.quitar !== qt) return;
        qt.cargando = false;
        qt.errorResumen = e.message;
        if (estado.vista === 'quitar') pintarVista(true);
      }
    );
  }

  function vistaQuitar(c) {
    var qt = estado.quitar;
    var h = el('h3', '¿Quitar «' + qt.nombre + '»?');
    h.tabIndex = -1;
    c.appendChild(h);
    var volver = function () { irA('lista'); cargarLista(); };
    if (qt.cargando || qt.errorResumen) {
      if (qt.cargando) c.appendChild(el('p', 'Contando lo que se borraría…', 'q-suave'));
      else {
        var errR = el('p', qt.errorResumen, 'q-error');
        errR.setAttribute('role', 'alert');
        errR.setAttribute('data-error-quitar', '');
        c.appendChild(errR);
      }
      var acc0 = el('div', '', 'q-acciones');
      var cancelar0 = boton(qt.cargando ? 'Cancelar' : 'Volver a la lista', null, volver, 'cancelar');
      cancelar0.setAttribute('data-cancelar', '');
      acc0.appendChild(cancelar0);
      c.appendChild(acc0);
      return cancelar0;
    }
    var r = qt.resumen;
    var aviso = el('p', 'Se borrarán ' + cuantos(r.conversaciones, 'conversación', 'conversaciones') + ' y ' + cuantos(r.leads, 'lead', 'leads') +
      ' de este número. No se puede deshacer.', 'q-error');
    aviso.setAttribute('data-consecuencia-quitar', '');
    c.appendChild(aviso);
    c.appendChild(el('p', 'Se borran la línea en Chatwoot con sus conversaciones y mensajes, ' +
      cuantos(r.contactos, 'contacto que no tiene', 'contactos que no tienen') + ' otra conversación, y en el CRM los leads que nacieron ' +
      'en este número sin actividad en otra línea. Meta deja de mandar sus mensajes a Chatwoot; el número sigue en la cuenta de Meta del negocio.', 'q-suave'));
    if (qt.informe) {
      var inf = el('ul', '', 'q-pasos');
      inf.setAttribute('data-informe-quitar', '');
      qt.informe.forEach(function (p) {
        var li = el('li', (PASOS_QUITAR[p.paso] || p.paso) + ': ' + (ESTADOS_PASO[p.estado] || p.estado) + (texto(p.detalle) ? ' (' + p.detalle.trim() + ')' : ''));
        li.setAttribute('data-paso', p.paso);
        li.setAttribute('data-estado', p.estado);
        inf.appendChild(li);
      });
      c.appendChild(inf);
    }
    if (qt.error) {
      var err = el('p', qt.error, 'q-error');
      err.setAttribute('role', 'alert');
      err.setAttribute('data-error-quitar', '');
      c.appendChild(err);
    }
    var etiqueta = el('label', 'Para confirmar, escribe el nombre del número: ' + r.nombre);
    etiqueta.htmlFor = ID_CONFIRMA;
    c.appendChild(etiqueta);
    var entrada = document.createElement('input');
    entrada.type = 'text';
    entrada.id = ID_CONFIRMA;
    entrada.value = qt.escrito;
    entrada.maxLength = 80;
    entrada.autocomplete = 'off';
    entrada.spellcheck = false;
    entrada.disabled = qt.enviando;
    entrada.setAttribute('data-confirmacion', '');
    entrada.setAttribute('data-foco', 'confirmacion');
    c.appendChild(entrada);
    var acciones = el('div', '', 'q-acciones');
    var si = boton(qt.enviando ? 'Quitando…' : qt.informe ? 'Volver a intentar' : 'Quitar número', 'peligro', quitar, 'si-quitar');
    si.setAttribute('data-si-quitar', '');
    var coincide = function () { return claveNombre(qt.escrito) !== '' && claveNombre(qt.escrito) === claveNombre(r.nombre); };
    si.disabled = qt.enviando || !coincide();
    entrada.addEventListener('input', function () { qt.escrito = entrada.value; si.disabled = qt.enviando || !coincide(); });
    acciones.appendChild(si);
    var cancelar = boton('Cancelar', null, volver, 'cancelar');
    cancelar.disabled = qt.enviando;
    cancelar.setAttribute('data-cancelar', '');
    acciones.appendChild(cancelar);
    c.appendChild(acciones);
    return entrada;
  }

  function quitar() {
    var qt = estado.quitar;
    if (!qt || qt.enviando || !qt.resumen) return;
    qt.enviando = true;
    qt.error = '';
    pintarVista(false);
    crm('POST', rutaDe(qt.bandejaId, 'quitar'), { confirmacion: qt.escrito }).then(
      function (j) {
        if (estado.quitar !== qt) return;
        qt.enviando = false;
        if (j && j.completo === true) {
          var k = j.conteos || {};
          delete estado.estados[qt.bandejaId];
          estado.aviso = '«' + qt.nombre + '» se quitó: se borraron ' + cuantos(k.conversaciones, 'conversación', 'conversaciones') + ' y ' + cuantos(k.leadsBorrados, 'lead', 'leads') + '.';
          irA('lista');
          cargarLista();
          return;
        }
        qt.informe = Array.isArray(j && j.pasos) ? j.pasos.filter(function (p) { return p && texto(p.paso); }) : [];
        qt.error = 'No se terminó de quitar el número. Lo hecho queda hecho; pulsa «Volver a intentar» para seguir.';
        if (estado.vista === 'quitar') pintarVista(true);
      },
      function (e) {
        if (estado.quitar !== qt) return;
        qt.enviando = false;
        qt.error = (e.status === 422 && e.errores && texto(e.errores.confirmacion)) || e.message;
        if (estado.vista === 'quitar') pintarVista(true);
      }
    );
  }

  // ───────────────────────────── vigilancia ─────────────────────────────

  function quitarTodo() {
    if (capa()) cerrarPanel();
    var li = document.getElementById(ID_MENU);
    if (li) li.remove();
  }

  var pendiente = false;
  var observador = new MutationObserver(function () {
    if (pendiente || detenido) return;
    pendiente = true;
    raf(function () {
      pendiente = false;
      if (detenido) return;
      if (rol.cuenta !== null && cuentaDeLaUrl() !== null && rol.cuenta !== cuentaDeLaUrl()) quitarTodo();
      comprobarRol();
      asegurarMenu();
    });
  });
  observador.observe(document.body, { childList: true, subtree: true });

  var visible = function () { return !document.visibilityState || document.visibilityState === 'visible'; };
  var relojInfo = setInterval(function () {
    if (detenido || !visible() || estado.abierto) return;
    if (rol.fallo && !rol.pidiendo) { rol.cuenta = null; comprobarRol(); return; }
    if (esAdmin()) cargarInfo();
  }, RELEER_MS);

  window.__negocioNumerosOficiales = {
    /** Para las pruebas y para volver a cargar el script sin recargar la página. */
    detener: function () {
      detenido = true;
      observador.disconnect();
      clearInterval(relojInfo);
      document.removeEventListener('keydown', alTeclear, true);
      var li = document.getElementById(ID_MENU);
      if (li) li.remove();
      var c = capa();
      if (c) c.remove();
      var s = document.getElementById(ID_ESTILO);
      if (s) s.remove();
    },
    numeroLegible: numeroLegible,
    calidadLegible: calidadLegible,
    limiteLegible: limiteLegible,
  };

  comprobarRol();
})();
