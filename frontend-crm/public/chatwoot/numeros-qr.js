/*
 * «Números por QR» en el menú de la izquierda de Chatwoot, solo para quien puede conectar. Lo carga
 * `cargador.js` (DASHBOARD_SCRIPTS). Sin fork de Chatwoot. Forma tomada del panel «Conectar un número» de
 *: mismo sitio en el menú, misma sesión en X-Cw-*, mismo tema de Chatwoot.
 *
 * El administrador conecta un número de WhatsApp (la app del celular) escaneando un código QR; cada número queda como una
 * bandeja de Chatwoot donde responden solo las asesoras (sin IA).: quién puede lo decide el CRM, con
 * un solo dueño (el permiso «Conexiones» del usuario del CRM vinculado; `backend/src/modulos/chatwoot-botones/
 * quien-conecta.ts`). El script lee de Chatwoot (GET /api/v1/profile) si la persona es de la cuenta de la URL (cualquier
 * rol: una asesora con el permiso en el CRM también puede) y le pregunta al CRM; con `{activo:false}` no enseña nada.
 * Quien no es de la cuenta de la URL: no se pregunta nada al CRM.
 *
 * CRM, `<origen del CRM>/api/chatwoot-botones/numeros-qr` (sesión de Chatwoot en X-Cw-*, sin cookies):
 *   GET  /                         → {activo:false} | {activo:true, numeros:[{instancia, nombre, bandejaId, estado, numero, perfil}]}
 *   POST /            {nombre}     → 201 {instancia} | 422 {errores:{nombre}}
 *   GET  /:instancia/qr            → {estado, qr:'data:image/…' | null}
 *   POST /:instancia/desconectar   → {estado:'close'}
 * POST /:instancia/cancelar →: {cancelado} | 409 (ya se conectó): borra un número que nunca se conectó
 * GET /:instancia/quitar →: {nombre, conversaciones, leads, contactos} (lo que se borraría, contado)
 *   POST /:instancia/quitar {confirmacion} → {completo, pasos:[{paso, estado, detalle}], conteos} | 422 {errores:{confirmacion}}
 *   401/403/502                    → {mensaje} | {errores:{general}}: se enseña tal cual.
 *
 * «Desconectar» solo cierra la sesión de WhatsApp y deja todo (lo correcto para una línea de la
 * negocio). «Quitar número» desvincula el número y BORRA lo asociado (la bandeja con sus conversaciones, los contactos que
 * se quedan sin otra conversación y los leads que nacieron en ella sin actividad en otra línea). Antes de borrar pide los
 * conteos reales, los enseña («Se borrarán N conversaciones y N leads de este número. No se puede deshacer.») y exige
 * escribir el nombre del número. Si algo falla a mitad, enseña qué quedó hecho y el botón se puede repetir.
 *
 * La vista del QR pide el código al abrir y cada 5 s mientras no esté conectado (tras el primer escaneo
 * WhatsApp manda `companion_reg_refresh` y Evolution con el arreglo de Baileys #2765 emite OTRO código al instante; hay que
 * enseñarlo enseguida, ops/compose/prod/evolution/imagen/LEEME.md) y mira el estado cada 3 s; deja de mirar al conectarse,
 * al cerrar la vista y, como mucho, a los 10 min («El código caducó»). Nunca pregunta para siempre.
 * la bandeja de Chatwoot nace SOLO cuando el número queda conectado (la crea el CRM). La vista del QR
 * de un número recién creado lo dice en llano y, mientras no se conecte, ofrece «Cancelar»: borra el número al momento
 * (POST /cancelar). Cerrar el panel (✕, Escape o clic fuera) sin escanear hace lo mismo. Si nadie cancela (se cerró la
 * pestaña), el CRM lo borra solo a los 30 min.
 * Seguridad: nada que venga del servidor va por innerHTML (solo textContent y atributos); la imagen solo si empieza por
 * `data:image/`. Pruebas: frontend-crm/src/app/chatwoot-botones/numeros-qr.spec.ts.
 */
(function () {
  'use strict';
  if (window.__negocioNumerosQr) return;

  var SRC = (document.currentScript && document.currentScript.src) || window.__negocioNumerosQrSrc || '';
  var API = '';
  try {
    API = SRC ? new URL('/api/chatwoot-botones/numeros-qr', SRC).toString() : '';
  } catch (e) {
    API = '';
  }
  if (!API) return;

  var ID_MENU = 'negocio-numeros-qr';
  var ID_CAPA = 'negocio-numeros-qr-capa';
  var ID_TITULO = 'negocio-numeros-qr-titulo';
  var ID_ESTILO = 'negocio-numeros-qr-estilo';
  var ID_NOMBRE = 'negocio-numeros-qr-nombre';
  var ID_CONFIRMA = 'negocio-numeros-qr-confirma';
  /** Junto a «IA de WhatsApp» (botones-ia.js) si está. */
  var ID_IA_GENERAL = 'negocio-ia-general';
  var TEXTO_MENU = 'Números por QR';
  var SUGERENCIA = 'WhatsApp · ';

  /** Los tiempos. Las pruebas los acortan con `window.__negocioNumerosQrTiempos` antes de cargar el script. */
  var T = (function () {
    var t = window.__negocioNumerosQrTiempos || {};
    return {
      /**
       * El QR cambia: caduca (Evolution 2.3.7 pasa al siguiente cada 45 s, `qrTimeout`) y, tras el primer escaneo, WhatsApp
       * lo renueva al momento. Se pide cada 5 s mientras no esté conectado. En `connecting` es solo una lectura del código
       * vigente (Evolution no genera otro, instance.controller.ts#L322-L324) y no se pisa: con una petición en vuelo, se
       * salta el turno.
       */
      qrMs: t.qrMs || 5000,
      /** Si ya se escaneó: cada 3 s. */
      estadoMs: t.estadoMs || 3000,
      /** Y se deja de mirar a los 10 min: «El código caducó». */
      maxMs: t.maxMs || 10 * 60 * 1000,
      /** Si sigue encendido en el CRM (solo para administradores y con el panel cerrado). */
      releerMs: t.releerMs || 5 * 60 * 1000,
    };
  })();

  var detenido = false;
  var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : function (f) { return setTimeout(f, 16); };
  var log = function (texto) { try { console.debug('[numeros-qr] ' + texto); } catch (e) { /* nada */ } };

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

  /** El error del servidor, tal cual: `errores.general`, `mensaje` o, si no hay, uno en español con el código. */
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

  /** Chatwoot (mismo origen): solo para leer el rol. */
  function chatwoot(ruta) {
    var s = sesion();
    if (!s) return Promise.reject(new Error('sin sesión de Chatwoot'));
    var h = { 'Content-Type': 'application/json', 'access-token': s['access-token'], client: s.client, uid: s.uid, 'token-type': s['token-type'] || 'Bearer' };
    if (s.expiry) h.expiry = String(s.expiry);
    return fetch(ruta, { method: 'GET', headers: h, credentials: 'same-origin' }).then(leerRespuesta);
  }

  /** la marca aleatoria de este navegador (la crea `cargador.js`), para el historial de accesos del CRM. */
  function dispositivo() {
    try {
      var d = window.localStorage.getItem('negocio.dispositivo');
      return d && /^[A-Za-z0-9-]{8,64}$/.test(d) ? d : '';
    } catch (e) {
      return '';
    }
  }

  /** El CRM (otro origen): la sesión va en X-Cw-*, sin cookies; el CRM la comprueba contra Chatwoot. */
  function crm(metodo, ruta, cuerpo) {
    var s = sesion();
    if (!s) return Promise.reject(new Error('No hay sesión de Chatwoot: vuelve a entrar.'));
    var h = {
      'Content-Type': 'application/json',
      'X-Cw-Access-Token': s['access-token'],
      'X-Cw-Client': s.client,
      'X-Cw-Uid': s.uid,
    };
    var d = dispositivo();
    if (d) h['X-Dispositivo'] = d;
    return fetch(API + ruta, {
      method: metodo,
      headers: h,
      credentials: 'omit',
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    }).then(leerRespuesta, function () { throw new Error(SIN_RED); });
  }

  function rutaDe(instancia, accion) { return '/' + encodeURIComponent(instancia) + '/' + accion; }

  // ───────────────────────────── reglas puras ─────────────────────────────

  /** Solo una imagen en `data:` se pinta (nunca una URL de fuera ni `javascript:`). */
  function qrValido(v) { return typeof v === 'string' && v.indexOf('data:image/') === 0 && v.length < 2000000; }

  /** «573001234567» → «+57 300 123 4567»; otro número, con «+»; lo que no sea un número, tal cual. */
  function numeroLegible(n) {
    var s = String(n || '').trim().replace(/@.*$/, '');
    var d = s.replace(/[\s+]/g, '');
    if (!/^\d{8,15}$/.test(d)) return s;
    if (d.length === 12 && d.indexOf('57') === 0) return '+57 ' + d.slice(2, 5) + ' ' + d.slice(5, 8) + ' ' + d.slice(8);
    return '+' + d;
  }

  var ESTADOS = {
    open: { texto: 'Conectado', tono: 'ok' },
    connecting: { texto: 'Esperando escaneo', tono: 'pendiente' },
    close: { texto: 'Desconectado', tono: 'gris' },
  };
  function estadoDe(e) { return ESTADOS[e] || ESTADOS.close; }

  // ───────────────────────────── rol y estado ─────────────────────────────

  /** El rol en la cuenta de la URL: una lectura por cuenta (como botones-ia.js); si falla, se reintenta en el siguiente turno. */
  var rol = { cuenta: null, admin: false, pidiendo: false, fallo: false };

  function cuentaDeLaUrl() {
    var m = /^\/app\/accounts\/(\d+)(?:\/|$)/.exec(window.location.pathname);
    return m ? Number(m[1]) : null;
  }

  function esAdmin() { return rol.admin && rol.cuenta !== null && rol.cuenta === cuentaDeLaUrl(); }
  function encendido() { return esAdmin() && !!(estado.info && estado.info.activo === true); }

  function nuevoVacio() { return { nombre: SUGERENCIA, error: '', errorGeneral: '', enviando: false }; }

  var estado = {
    /** Lo último que dijo el CRM (GET /), ya limpio. */
    info: null,
    abierto: false,
    /** lista | nuevo | qr | confirmar | quitar */
    vista: 'lista',
    cargandoLista: false,
    errorLista: '',
    /** Un aviso breve en la lista («… quedó desconectado»). */
    aviso: '',
    nuevo: nuevoVacio(),
    /** La vista del QR: {instancia, nombre, estado, imagen, numero, perfil, conectado, caducado, error, invalido}. */
    qr: null,
    /** La confirmación de «Desconectar»: {instancia, nombre, numero, enviando, error}. */
    confirmar: null,
    /**
     * «Quitar número»: {instancia, nombre, cargando, resumen:{nombre, conversaciones, leads, contactos} | null,
     * errorResumen, escrito, enviando, error, informe}.
     */
    quitar: null,
  };
  /** Los tres temporizadores de la vista del QR; `vuelta` invalida las respuestas que llegan tarde. */
  var relojes = { qr: null, estado: null, tope: null };
  var vuelta = 0;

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
        log('no se pudo leer el rol (' + e.message + '): no se enseña «' + TEXTO_MENU + '»');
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

  /** Guarda lo que dijo el CRM. false (y se quita todo) si ya no está encendido para quien mira. */
  function aplicarInfo(j) {
    estado.info = j && j.activo === true
      ? {
          activo: true,
          numeros: (Array.isArray(j.numeros) ? j.numeros : []).filter(function (n) { return n && texto(n.instancia); }),
          // el tope de números por QR (10 por defecto); sin el dato, sin tope en la vista (el CRM igual lo exige).
          maximo: Number(j.maximo) > 0 ? Number(j.maximo) : null,
        }
      : { activo: false };
    if (!encendido()) { quitarTodo(); return false; }
    asegurarMenu();
    return true;
  }

  /** En segundo plano (sin panel): un 401/403 quita la entrada; un CRM caído o sin la ruta deja las cosas como están. */
  function cargarInfo() {
    if (detenido || !esAdmin()) return Promise.resolve();
    return crm('GET', '').then(aplicarInfo, function (e) {
      if (e.status === 401 || e.status === 403) { estado.info = null; quitarTodo(); }
      log('el CRM no dijo si enseñar «' + TEXTO_MENU + '» (' + e.message + ')');
    });
  }

  function buscar(instancia) {
    var l = (estado.info && estado.info.numeros) || [];
    return l.filter(function (n) { return n.instancia === instancia; })[0] || null;
  }

  // ───────────────────────────── menú ─────────────────────────────

  /** Como botones-ia.js: un grupo VISIBLE de arriba del menú (Sidebar.vue de v4.17.1) sirve de modelo. */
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
    var base = String((cabecera && cabecera.className) || '').split(/\s+/).filter(function (c) {
      return c && CLASES_DE_ESTADO.indexOf(c) < 0;
    });
    return base.concat(['text-n-slate-11', 'hover:bg-n-alpha-2']).join(' ');
  }

  /** Lucide «qr-code» (los iconos de Chatwoot). Constante: nunca lleva datos del servidor. */
  var ICONO =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect width="5" height="5" x="3" y="3" rx="1"/><rect width="5" height="5" x="16" y="3" rx="1"/>' +
    '<rect width="5" height="5" x="3" y="16" rx="1"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/><path d="M21 21v.01"/>' +
    '<path d="M12 7v3a2 2 0 0 1-2 2H7"/><path d="M3 12h.01"/><path d="M12 3h.01"/><path d="M12 16v.01"/>' +
    '<path d="M16 12h1"/><path d="M21 12v.01"/><path d="M12 21v-1"/></svg>';

  function crearMenu(m) {
    var li = document.createElement('li');
    li.id = ID_MENU;
    li.className = m.modelo.className;
    var a = document.createElement('a');
    a.setAttribute('role', 'button');
    a.href = '#';
    a.className = clasesInactivas(m.cabecera);
    a.setAttribute('aria-haspopup', 'dialog');
    a.title = TEXTO_MENU + ': conectar números de WhatsApp escaneando un código.';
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
    a.addEventListener('click', function (e) {
      e.preventDefault();
      abrirPanel();
    });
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
        if (!avisoSinMenu) log('no encuentro el menú de la izquierda: no pongo «' + TEXTO_MENU + '»');
        avisoSinMenu = true;
        return;
      }
      avisoSinMenu = false;
      li = crearMenu(m);
    }
    // Justo después de «IA de WhatsApp», si está (lo pone botones-ia.js cuando el CRM le contesta).
    var ia = document.getElementById(ID_IA_GENERAL);
    if (ia && ia.parentElement === li.parentElement && ia.nextElementSibling !== li) ia.parentElement.insertBefore(li, ia.nextElementSibling);
  }

  // ───────────────────────────── estilo (el tema de Chatwoot, claro y oscuro) ─────────────────────────────

  /**
   * Solo las variables de Chatwoot (paleta Radix en RGB, como ficha-contacto.js), que cambian solas con `.dark`; cada una con
   * su valor claro de respaldo. El recuadro del QR es SIEMPRE blanco: un QR sobre fondo oscuro no lo lee la cámara.
   */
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
        ' --q-relleno: rgb(var(--slate-9, 139 141 152) / 0.12); --q-relleno-fuerte: rgb(var(--slate-9, 139 141 152) / 0.22);' +
        ' --q-accion: rgb(var(--blue-9, 39 129 246)); --q-foco: rgb(var(--blue-9, 39 129 246));' +
        ' --q-peligro: rgb(var(--ruby-9, 229 70 102)); --q-error: rgb(var(--ruby-11, 202 36 77));' +
        ' --q-ok-fondo: rgb(var(--teal-3, 224 248 243)); --q-ok-tinta: rgb(var(--teal-11, 0 133 115));' +
        ' --q-pend-fondo: rgb(var(--amber-3, 255 247 194)); --q-pend-tinta: rgb(var(--amber-11, 171 100 0));' +
        ' --q-gris-fondo: rgb(var(--slate-3, 240 240 243)); --q-gris-tinta: rgb(var(--slate-11, 96 100 108)); }',
      C + ' [hidden] { display: none !important; }',
      C + ' .q-caja { width: 100%; max-width: 580px; box-sizing: border-box; border-radius: 12px; padding: 20px 22px;' +
        ' background: var(--q-fondo); color: var(--q-texto); border: 1px solid var(--q-linea);' +
        ' box-shadow: 0 12px 40px rgb(0 0 0 / 0.35); font-size: 13.5px; line-height: 1.5; }',
      C + ' .q-cabeza { display: flex; align-items: center; justify-content: space-between; gap: 12px; }',
      C + ' .q-cabeza h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 16px; line-height: 24px; font-weight: 700; color: var(--q-texto); }',
      C + ' .q-cabeza h2:focus { outline: none; }',
      C + ' h3 { margin: 14px 0 4px; font-size: 14px; line-height: 20px; font-weight: 600; color: var(--q-texto); }',
      C + ' h3:focus { outline: none; }',
      C + ' p { margin: 6px 0 0; }',
      C + ' .q-suave { color: var(--q-suave); }',
      C + ' .q-solo-lector { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }',
      C + ' .q-error { color: var(--q-error); font-weight: 600; }',
      C + ' .q-aviso { margin-top: 10px; padding: 8px 10px; border-radius: 8px; background: var(--q-relleno); }',
      C + ' .q-lista { list-style: none; margin: 12px 0 0; padding: 0; }',
      C + ' .q-lista > li { display: flex; align-items: center; gap: 12px; padding: 10px 0; border-top: 1px solid var(--q-linea); }',
      C + ' .q-lista > li:last-child { border-bottom: 1px solid var(--q-linea); }',
      C + ' .q-lista > li { flex-wrap: wrap; }',
      C + ' .q-dato { flex: 1 1 auto; min-width: 0; }',
      C + ' .q-nombre { display: block; font-weight: 600; overflow-wrap: anywhere; }',
      C + ' .q-sub { display: block; font-size: 12.5px; color: var(--q-suave); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }',
      C + ' .q-chip { display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0; padding: 2px 9px; border-radius: 9999px;' +
        ' font-size: 12px; line-height: 18px; font-weight: 600; white-space: nowrap; background: var(--q-gris-fondo); color: var(--q-gris-tinta); }',
      C + ' .q-chip::before { content: ""; width: 7px; height: 7px; border-radius: 9999px; background: currentColor; }',
      C + ' .q-chip[data-tono="ok"] { background: var(--q-ok-fondo); color: var(--q-ok-tinta); }',
      C + ' .q-chip[data-tono="pendiente"] { background: var(--q-pend-fondo); color: var(--q-pend-tinta); }',
      C + ' .q-acciones { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }',
      C + ' .q-boton { display: inline-flex; align-items: center; justify-content: center; min-height: 32px; padding: 6px 12px;' +
        ' border-radius: 8px; border: 1px solid var(--q-linea); background: transparent; color: var(--q-texto);' +
        ' font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; white-space: nowrap; flex-shrink: 0; }',
      C + ' .q-boton:hover:not(:disabled) { background: var(--q-relleno); }',
      C + ' .q-boton.q-primario { background: var(--q-accion); border-color: var(--q-accion); color: #fff; }',
      C + ' .q-boton.q-primario:hover:not(:disabled) { background: var(--q-accion); filter: brightness(1.08); }',
      C + ' .q-boton.q-peligro { background: var(--q-peligro); border-color: var(--q-peligro); color: #fff; }',
      C + ' .q-boton.q-peligro:hover:not(:disabled) { background: var(--q-peligro); filter: brightness(1.08); }',
      C + ' .q-boton:disabled { opacity: 0.55; cursor: not-allowed; }',
      C + ' .q-cerrar { min-height: 32px; width: 32px; padding: 0; border-color: transparent; font-size: 16px; }',
      C + ' :is(button, a, input):focus-visible { outline: 2px solid var(--q-foco); outline-offset: 2px; }',
      C + ' label { display: block; margin-top: 12px; font-weight: 600; }',
      C + ' input[type="text"] { display: block; width: 100%; box-sizing: border-box; margin-top: 6px; padding: 8px 10px; border-radius: 8px;' +
        ' border: 1px solid var(--q-borde-entrada); background: var(--q-entrada); color: var(--q-texto); font: inherit; font-size: 14px; }',
      C + ' input[aria-invalid="true"] { border-color: var(--q-error); }',
      C + ' .q-zona { display: grid; grid-template-columns: 264px 1fr; gap: 18px; align-items: center; margin-top: 12px; }',
      C + ' .q-recuadro { width: 264px; height: 264px; box-sizing: border-box; display: grid; place-items: center; padding: 8px;' +
        ' border-radius: 10px; border: 1px solid var(--q-linea); background: #ffffff; color: #3c4149; text-align: center; font-weight: 600; }',
      C + ' .q-recuadro img { display: block; width: 248px; height: 248px; image-rendering: pixelated; }',
      C + ' .q-pasos { margin: 0; padding-left: 20px; list-style: decimal; }',
      C + ' .q-pasos li { margin: 6px 0; }',
      C + ' .q-estado-qr { margin-top: 12px; }',
      C + ' .q-conectado { margin-top: 12px; padding: 12px 14px; border-radius: 10px; background: var(--q-ok-fondo); color: var(--q-ok-tinta); }',
      C + ' .q-conectado strong { display: block; font-size: 15px; }',
      '@media (max-width: 560px) { ' + C + ' .q-zona { grid-template-columns: 1fr; justify-items: center; } }',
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

  /** Un <button> de verdad. `clave` (data-foco) sirve para devolverle el foco si la vista se repinta. */
  function boton(contenido, tipo, alPulsar, clave) {
    var b = el('button', contenido, 'q-boton' + (tipo ? ' q-' + tipo : ''));
    b.type = 'button';
    if (clave) b.setAttribute('data-foco', clave);
    b.addEventListener('click', function (e) { e.preventDefault(); alPulsar(); });
    return b;
  }

  function chip(e) {
    var d = estadoDe(e);
    var c = el('span', d.texto, 'q-chip');
    c.setAttribute('data-chip', '');
    c.setAttribute('data-tono', d.tono);
    return c;
  }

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

  function cerrarPanel() {
    detenerConsultas();
    // cerrar sin escanear un número recién creado = cancelarlo (sin esperar: el panel se va).
    var q = estado.qr;
    if (q && q.recienCreada && !q.conectado) {
      crm('POST', rutaDe(q.instancia, 'cancelar')).then(null, function (e) { log('no se pudo cancelar ' + q.instancia + ': ' + e.message); });
    }
    estado.abierto = false;
    estado.vista = 'lista';
    estado.qr = null;
    estado.confirmar = null;
    estado.quitar = null;
    estado.nuevo = nuevoVacio();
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

  /** Escape cierra; Tab no sale del panel (es modal). */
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
    if (e.shiftKey && (!dentro || activo === f[0] || activo === caja.querySelector('#' + ID_TITULO))) {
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

  /** Cambia de vista. Salir de la del QR detiene SIEMPRE sus temporizadores. */
  function irA(vista) {
    if (estado.vista === 'qr' && vista !== 'qr') detenerConsultas();
    estado.vista = vista;
    pintarVista(true);
  }

  /**
   * Repinta la vista entera. `enfocar`: el foco va al primer sitio útil de la vista (cambio de vista). Si no, quien tenía el
   * foco dentro del panel lo recupera (por su `data-foco`), para que un repintado no lo pierda.
   */
  function pintarVista(enfocar) {
    var cuerpo = cuerpoPanel();
    if (!cuerpo) return;
    var activo = document.activeElement;
    var clave = activo && cuerpo.contains(activo) ? activo.getAttribute('data-foco') : null;
    cuerpo.textContent = '';
    var foco = null;
    if (estado.vista === 'nuevo') foco = vistaNuevo(cuerpo);
    else if (estado.vista === 'qr') foco = vistaQr(cuerpo);
    else if (estado.vista === 'confirmar') foco = vistaConfirmar(cuerpo);
    else if (estado.vista === 'quitar') foco = vistaQuitar(cuerpo);
    else foco = vistaLista(cuerpo);
    var destino = enfocar ? foco : clave ? cuerpo.querySelector('[data-foco="' + clave.replace(/["\\]/g, '\\$&') + '"]') : null;
    if (destino) try { destino.focus(); } catch (e) { /* nada */ }
  }

  // ── lista ──

  function cargarLista() {
    estado.cargandoLista = true;
    estado.errorLista = '';
    return crm('GET', '').then(
      function (j) {
        estado.cargandoLista = false;
        if (!aplicarInfo(j)) return;
        if (estado.abierto && estado.vista === 'lista') pintarVista(false);
      },
      function (e) {
        estado.cargandoLista = false;
        estado.errorLista = e.message;
        if (estado.abierto && estado.vista === 'lista') pintarVista(false);
      }
    );
  }

  function vistaLista(c) {
    c.appendChild(el('p', 'Conecta un número de WhatsApp escaneando un código con su celular. Cada número es una línea que atienden solo las asesoras (sin IA).', 'q-suave'));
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
    var numeros = (estado.info && estado.info.numeros) || [];
    var lista = el('ul', '', 'q-lista');
    lista.setAttribute('data-lista', '');
    lista.setAttribute('aria-label', 'Números conectados por QR');
    if (estado.cargandoLista) lista.setAttribute('aria-busy', 'true');
    numeros.forEach(function (n) { lista.appendChild(filaNumero(n)); });
    if (numeros.length) c.appendChild(lista);
    else if (estado.cargandoLista) c.appendChild(el('p', 'Cargando…', 'q-suave'));
    else if (!estado.errorLista) {
      var vacio = el('p', 'No hay números conectados por QR.', 'q-suave');
      vacio.setAttribute('data-vacio', '');
      c.appendChild(vacio);
    }
    // «3 de 10 en uso»; con el tope lleno, no se conecta otro (el CRM también lo rechaza).
    var maximo = estado.info && estado.info.maximo;
    var lleno = !!maximo && numeros.length >= maximo;
    if (maximo) {
      var uso = el('p', numeros.length + ' de ' + maximo + ' en uso.' + (lleno ? ' Para conectar otro, quita uno.' : ''), lleno ? 'q-aviso' : 'q-suave');
      uso.setAttribute('data-uso', '');
      c.appendChild(uso);
    }
    var acciones = el('div', '', 'q-acciones');
    var conectar = boton('Conectar otro número', 'primario', function () {
      if (lleno) return;
      estado.nuevo = nuevoVacio();
      irA('nuevo');
    }, 'conectar');
    conectar.setAttribute('data-conectar', '');
    if (lleno) conectar.disabled = true;
    acciones.appendChild(conectar);
    c.appendChild(acciones);
    return conectar;
  }

  function filaNumero(n) {
    var li = el('li');
    li.setAttribute('data-instancia', n.instancia);
    var nombre = texto(n.nombre) || n.instancia;
    var dato = el('div', '', 'q-dato');
    dato.appendChild(el('span', nombre, 'q-nombre'));
    var partes = [];
    if (texto(n.numero)) partes.push(numeroLegible(n.numero));
    if (texto(n.perfil)) partes.push(n.perfil.trim());
    if (n.estado === 'open' && (n.bandejaId === null || n.bandejaId === undefined)) partes.push('conectado, pero sin bandeja en Chatwoot');
    if (partes.length) dato.appendChild(el('span', partes.join(' · '), 'q-sub'));
    li.appendChild(dato);
    li.appendChild(chip(n.estado));
    var accion;
    if (n.estado === 'open') {
      accion = boton('Desconectar', null, function () {
        estado.confirmar = { instancia: n.instancia, nombre: nombre, numero: n.numero || null, enviando: false, error: '' };
        irA('confirmar');
      }, 'desconectar:' + n.instancia);
      accion.setAttribute('data-desconectar', '');
      accion.setAttribute('aria-label', 'Desconectar «' + nombre + '»');
    } else {
      accion = boton('Mostrar QR', null, function () { abrirQr({ instancia: n.instancia, nombre: nombre, estado: n.estado }); }, 'qr:' + n.instancia);
      accion.setAttribute('data-mostrar-qr', '');
      accion.setAttribute('aria-label', 'Mostrar QR de «' + nombre + '»');
    }
    li.appendChild(accion);
    // en cualquier estado (también desconectado: «Desconectar» no borra nada).
    var quitarB = boton('Quitar número', null, function () { abrirQuitar(n.instancia, nombre); }, 'quitar:' + n.instancia);
    quitarB.setAttribute('data-quitar', '');
    quitarB.setAttribute('aria-label', 'Quitar «' + nombre + '» y borrar lo asociado');
    li.appendChild(quitarB);
    return li;
  }

  // ── nuevo ──

  function vistaNuevo(c) {
    var n = estado.nuevo;
    var h = el('h3', 'Conectar un número');
    h.tabIndex = -1;
    c.appendChild(h);
    var form = el('form');
    form.noValidate = true;
    form.setAttribute('data-form-nuevo', '');
    var etiqueta = el('label', 'Nombre de la línea');
    etiqueta.htmlFor = ID_NOMBRE;
    form.appendChild(etiqueta);
    var entrada = document.createElement('input');
    entrada.type = 'text';
    entrada.id = ID_NOMBRE;
    entrada.value = n.nombre;
    entrada.maxLength = 80;
    entrada.autocomplete = 'off';
    entrada.spellcheck = false;
    entrada.placeholder = 'WhatsApp · Línea norte';
    entrada.setAttribute('data-nombre', '');
    entrada.setAttribute('data-foco', 'nombre');
    var describe = [ID_NOMBRE + '-ayuda'];
    entrada.addEventListener('input', function () { n.nombre = entrada.value; });
    form.appendChild(entrada);
    var ayuda = el('p', 'Así la verán las asesoras. Por ejemplo: «WhatsApp · Línea norte» o «WhatsApp · Carolina». La bandeja aparece en Chatwoot cuando escanees el código y el número quede conectado.', 'q-suave');
    ayuda.id = ID_NOMBRE + '-ayuda';
    form.appendChild(ayuda);
    if (n.error) {
      var err = el('p', n.error, 'q-error');
      err.id = ID_NOMBRE + '-error';
      err.setAttribute('role', 'alert');
      err.setAttribute('data-error-nombre', '');
      form.appendChild(err);
      describe.unshift(err.id);
      entrada.setAttribute('aria-invalid', 'true');
    }
    entrada.setAttribute('aria-describedby', describe.join(' '));
    if (n.errorGeneral) {
      var general = el('p', n.errorGeneral, 'q-error');
      general.setAttribute('role', 'alert');
      general.setAttribute('data-error-general', '');
      form.appendChild(general);
    }
    var acciones = el('div', '', 'q-acciones');
    var crearB = el('button', n.enviando ? 'Creando…' : 'Crear y mostrar el QR', 'q-boton q-primario');
    crearB.type = 'submit';
    crearB.disabled = n.enviando;
    crearB.setAttribute('data-crear', '');
    crearB.setAttribute('data-foco', 'crear');
    acciones.appendChild(crearB);
    var cancelar = boton('Cancelar', null, function () { irA('lista'); }, 'cancelar');
    cancelar.setAttribute('data-cancelar', '');
    acciones.appendChild(cancelar);
    form.appendChild(acciones);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      crear(crearB);
    });
    c.appendChild(form);
    // El cursor, al final de «WhatsApp · ».
    setTimeout(function () { try { entrada.setSelectionRange(entrada.value.length, entrada.value.length); } catch (e) { /* nada */ } }, 0);
    return entrada;
  }

  function crear(crearB) {
    var n = estado.nuevo;
    if (n.enviando) return;
    var nombre = String(n.nombre || '').trim();
    n.errorGeneral = '';
    if (!nombre || nombre.replace(/[\s·]/g, '') === 'WhatsApp') {
      n.error = 'Escribe el nombre de la línea (el área o la persona de ese número).';
      pintarVista(true);
      return;
    }
    n.error = '';
    n.enviando = true;
    crearB.disabled = true;
    crearB.textContent = 'Creando…';
    crm('POST', '', { nombre: nombre }).then(
      function (j) {
        n.enviando = false;
        if (estado.nuevo !== n || estado.vista !== 'nuevo') return;
        var instancia = j && texto(j.instancia);
        if (!instancia) {
          n.errorGeneral = 'El CRM no devolvió el número creado. Mira la lista y vuelve a intentarlo.';
          pintarVista(true);
          return;
        }
        estado.nuevo = nuevoVacio();
        abrirQr({ instancia: instancia, nombre: nombre, estado: 'connecting', recienCreada: true });
      },
      function (e) {
        n.enviando = false;
        if (estado.nuevo !== n || estado.vista !== 'nuevo') return;
        if (e.status === 422 && e.errores && texto(e.errores.nombre)) n.error = e.errores.nombre.trim();
        else n.errorGeneral = e.message;
        pintarVista(true);
      }
    );
  }

  // ── QR ──

  function abrirQr(n) {
    estado.qr = {
      instancia: n.instancia,
      nombre: n.nombre || n.instancia,
      estado: n.estado || 'connecting',
      imagen: null,
      numero: null,
      perfil: null,
      conectado: false,
      caducado: false,
      error: '',
      invalido: false,
      pidiendoQr: false,
      consultando: false,
      /** creado en este momento: «Cancelar» lo borra; cerrar sin escanear, también. */
      recienCreada: !!n.recienCreada,
      cancelando: false,
    };
    irA('qr');
    empezarConsultas();
  }

  function detenerConsultas() {
    vuelta++;
    if (relojes.qr) clearInterval(relojes.qr);
    if (relojes.estado) clearInterval(relojes.estado);
    if (relojes.tope) clearTimeout(relojes.tope);
    relojes.qr = null;
    relojes.estado = null;
    relojes.tope = null;
    if (estado.qr) {
      estado.qr.pidiendoQr = false;
      estado.qr.consultando = false;
    }
  }

  function empezarConsultas() {
    detenerConsultas();
    var q = estado.qr;
    if (!q || detenido) return;
    q.caducado = false;
    q.error = '';
    q.invalido = false;
    pintarQr();
    pedirQr();
    relojes.qr = setInterval(pedirQr, T.qrMs);
    relojes.estado = setInterval(consultarEstado, T.estadoMs);
    relojes.tope = setTimeout(caducar, T.maxMs);
  }

  function vigente(q, mia) { return !detenido && mia === vuelta && estado.qr === q && estado.vista === 'qr'; }

  function pedirQr() {
    var q = estado.qr;
    var mia = vuelta;
    if (!q || q.conectado || q.caducado || q.pidiendoQr) return;
    q.pidiendoQr = true;
    crm('GET', rutaDe(q.instancia, 'qr')).then(
      function (j) {
        if (!vigente(q, mia)) return;
        q.pidiendoQr = false;
        q.error = '';
        if (j && j.estado === 'open') { marcarConectado(q, null); return; }
        if (j && ESTADOS[j.estado]) q.estado = j.estado;
        var img = j ? j.qr : null;
        if (qrValido(img)) {
          q.imagen = img;
          q.invalido = false;
        } else {
          // Sin código (se está generando) o algo que no es una imagen en `data:`: no se pinta nada.
          q.imagen = null;
          q.invalido = img !== null && img !== undefined;
        }
        pintarQr();
      },
      function (e) {
        if (!vigente(q, mia)) return;
        q.pidiendoQr = false;
        q.error = e.message;
        if (e.status === 401 || e.status === 403) detenerConsultas();
        pintarQr();
      }
    );
  }

  /** El estado sale de la lista (GET /): trae también el número cuando ya está conectado. */
  function consultarEstado() {
    var q = estado.qr;
    var mia = vuelta;
    if (!q || q.conectado || q.caducado || q.consultando) return;
    q.consultando = true;
    crm('GET', '').then(
      function (j) {
        if (!vigente(q, mia)) return;
        q.consultando = false;
        if (!aplicarInfo(j)) return;
        var n = buscar(q.instancia);
        if (n && n.estado === 'open') { marcarConectado(q, n); return; }
        if (n && ESTADOS[n.estado] && n.estado !== q.estado) {
          q.estado = n.estado;
          pintarQr();
        }
      },
      function (e) {
        if (!vigente(q, mia)) return;
        q.consultando = false;
        // Un fallo suelto: el siguiente turno vuelve a mirar. Sin permiso: se para y se dice.
        if (e.status === 401 || e.status === 403) {
          detenerConsultas();
          q.error = e.message;
          pintarQr();
        }
      }
    );
  }

  function marcarConectado(q, n) {
    detenerConsultas();
    q.conectado = true;
    q.estado = 'open';
    q.imagen = null;
    q.error = '';
    if (n) {
      q.numero = n.numero || null;
      q.perfil = n.perfil || null;
    }
    pintarQr();
    if (n) return;
    // Lo dijo /qr: una sola lectura de la lista para saber el número (sin temporizador).
    crm('GET', '').then(
      function (j) {
        if (detenido || estado.qr !== q) return;
        if (!aplicarInfo(j)) return;
        var m = buscar(q.instancia);
        if (m) {
          q.numero = m.numero || null;
          q.perfil = m.perfil || null;
          pintarQr();
        }
      },
      function () { /* sin el número: el «¡Conectado!» ya está */ }
    );
  }

  function caducar() {
    var q = estado.qr;
    detenerConsultas();
    if (!q || q.conectado) return;
    q.caducado = true;
    q.imagen = null;
    pintarQr();
  }

  var PASOS = [
    'Abre WhatsApp en el celular de ese número.',
    'Ve a Dispositivos vinculados › Vincular un dispositivo.',
    'Escanea este código.',
  ];

  function vistaQr(c) {
    var q = estado.qr;
    var h = el('h3', 'Conectar «' + q.nombre + '»');
    h.tabIndex = -1;
    h.setAttribute('data-titulo-qr', '');
    c.appendChild(h);

    var zona = el('div', '', 'q-zona');
    zona.setAttribute('data-zona-qr', '');
    var recuadro = el('div', '', 'q-recuadro');
    recuadro.setAttribute('data-recuadro', '');
    var img = document.createElement('img');
    img.setAttribute('data-qr', '');
    img.width = 248;
    img.height = 248;
    img.alt = 'Código QR para vincular «' + q.nombre + '»';
    img.hidden = true;
    recuadro.appendChild(img);
    var nota = el('span');
    nota.setAttribute('data-nota-qr', '');
    recuadro.appendChild(nota);
    zona.appendChild(recuadro);
    var pasos = el('ol', '', 'q-pasos');
    pasos.setAttribute('data-pasos', '');
    PASOS.forEach(function (t) { pasos.appendChild(el('li', t)); });
    zona.appendChild(pasos);
    c.appendChild(zona);

    var explica = el('p', 'La línea aparece en Chatwoot solo cuando el número queda conectado. Si cancelas o cierras sin escanear, no queda nada creado.', 'q-suave');
    explica.setAttribute('data-explica-bandeja', '');
    explica.hidden = !q.recienCreada;
    c.appendChild(explica);

    var estadoQr = el('p', '', 'q-estado-qr');
    estadoQr.setAttribute('role', 'status');
    estadoQr.setAttribute('aria-live', 'polite');
    estadoQr.setAttribute('data-estado-qr', '');
    c.appendChild(estadoQr);

    var listo = el('div', '', 'q-conectado');
    listo.setAttribute('data-conectado', '');
    listo.hidden = true;
    c.appendChild(listo);

    var acciones = el('div', '', 'q-acciones');
    var otro = boton('Mostrar otro código', 'primario', function () {
      empezarConsultas();
      var t = c.querySelector('[data-titulo-qr]');
      if (t) try { t.focus(); } catch (e) { /* nada */ }
    }, 'otro');
    otro.setAttribute('data-otro', '');
    otro.hidden = true;
    acciones.appendChild(otro);
    var volver = boton('Volver a la lista', null, function () {
      irA('lista');
      cargarLista();
    }, 'volver');
    volver.setAttribute('data-volver', '');
    acciones.appendChild(volver);
    var cancelarB = boton('Cancelar', null, cancelarQr, 'cancelar-qr');
    cancelarB.setAttribute('data-cancelar-qr', '');
    acciones.appendChild(cancelarB);
    c.appendChild(acciones);

    pintarQr();
    return h;
  }

  /** «Cancelar» sin escanear: el CRM borra el número al momento y se vuelve a la lista con un aviso. */
  function cancelarQr() {
    var q = estado.qr;
    if (!q || q.conectado || q.cancelando) return;
    q.cancelando = true;
    detenerConsultas();
    pintarQr();
    function cancelado() {
      estado.aviso = 'Se canceló «' + q.nombre + '». No quedó nada en Chatwoot.';
      irA('lista');
      estado.qr = null;
      cargarLista();
    }
    crm('POST', rutaDe(q.instancia, 'cancelar')).then(
      function () {
        if (detenido || estado.qr !== q) return;
        cancelado();
      },
      function (e) {
        if (detenido || estado.qr !== q) return;
        q.cancelando = false;
        // 404: ya no existe (lo borró el CRM): para quien mira es lo mismo.
        if (e.status === 404) { cancelado(); return; }
        if (e.status === 409) {
          // Escaneó justo antes de cancelar: ya está conectado.
          marcarConectado(q, null);
          return;
        }
        q.error = e.message;
        pintarQr();
      }
    );
  }

  /** Solo cambia lo que cambió (sin repintar la vista: el foco y el lector de pantalla no se pierden). */
  function poner(nodo, valor) { if (nodo && nodo.textContent !== valor) nodo.textContent = valor; }

  function pintarQr() {
    var q = estado.qr;
    var cuerpo = cuerpoPanel();
    if (!q || !cuerpo || estado.vista !== 'qr') return;
    var zona = cuerpo.querySelector('[data-zona-qr]');
    var img = cuerpo.querySelector('img[data-qr]');
    var nota = cuerpo.querySelector('[data-nota-qr]');
    var estadoQr = cuerpo.querySelector('[data-estado-qr]');
    var listo = cuerpo.querySelector('[data-conectado]');
    var otro = cuerpo.querySelector('[data-otro]');
    var volver = cuerpo.querySelector('[data-volver]');
    var cancelarB = cuerpo.querySelector('[data-cancelar-qr]');
    var explica = cuerpo.querySelector('[data-explica-bandeja]');
    if (!zona || !img) return;
    // el recién creado sin conectar se cancela (no se «vuelve» dejándolo a medias).
    var conCancelar = q.recienCreada && !q.conectado;
    if (cancelarB) {
      cancelarB.hidden = !conCancelar;
      cancelarB.disabled = !!q.cancelando;
      cancelarB.textContent = q.cancelando ? 'Cancelando…' : 'Cancelar';
    }
    if (volver) volver.hidden = conCancelar;
    if (explica) explica.hidden = !conCancelar;

    if (q.conectado) {
      zona.hidden = true;
      otro.hidden = true;
      img.hidden = true;
      img.removeAttribute('src');
      // El aviso para el lector de pantalla sigue en la región viva, pero oculto a la vista: el recuadro verde ya lo dice.
      estadoQr.className = 'q-estado-qr q-solo-lector';
      poner(estadoQr, '¡Conectado!' + (q.numero ? ' ' + numeroLegible(q.numero) : ''));
      listo.hidden = false;
      listo.textContent = '';
      listo.appendChild(el('strong', '¡Conectado!' + (q.numero ? ' ' + numeroLegible(q.numero) : '')));
      if (q.perfil) listo.appendChild(el('span', 'Perfil de WhatsApp: ' + q.perfil));
      var recuerda = el('p', 'Ahora agrega a las asesoras a la bandeja: Ajustes › Bandejas › ' + q.nombre + ' › Agentes.');
      recuerda.setAttribute('data-recordatorio', '');
      listo.appendChild(recuerda);
      volver.className = 'q-boton q-primario';
      return;
    }

    zona.hidden = false;
    listo.hidden = true;
    otro.hidden = !q.caducado;
    if (q.imagen && !q.caducado) {
      if (img.getAttribute('src') !== q.imagen) img.src = q.imagen;
      img.hidden = false;
      poner(nota, '');
      nota.hidden = true;
    } else {
      img.hidden = true;
      img.removeAttribute('src');
      nota.hidden = false;
      poner(nota, q.caducado ? 'El código caducó' : 'Preparando el código…');
    }

    var t;
    var error = false;
    if (q.caducado) t = 'El código caducó. Pulsa «Mostrar otro código» para seguir.';
    else if (q.error) { t = q.error; error = true; }
    else if (q.invalido) t = 'No llegó un código válido. Se vuelve a pedir en unos segundos.';
    else if (q.imagen) t = 'Esperando que escanees el código… (se renueva solo)';
    else t = 'Preparando el código…';
    estadoQr.className = 'q-estado-qr' + (error ? ' q-error' : '');
    if (error) estadoQr.setAttribute('data-error-qr', '');
    else estadoQr.removeAttribute('data-error-qr');
    poner(estadoQr, t);
  }

  // ── confirmar «Desconectar» ──

  function vistaConfirmar(c) {
    var cf = estado.confirmar;
    var h = el('h3', '¿Desconectar «' + cf.nombre + '»?');
    h.tabIndex = -1;
    h.id = ID_TITULO + '-confirmar';
    c.appendChild(h);
    if (cf.numero) c.appendChild(el('p', numeroLegible(cf.numero), 'q-suave'));
    var consecuencia = el('p', 'Las asesoras dejarán de recibir los mensajes de este número hasta que se vuelva a escanear.');
    consecuencia.setAttribute('data-consecuencia', '');
    c.appendChild(consecuencia);
    if (cf.error) {
      var err = el('p', cf.error, 'q-error');
      err.setAttribute('role', 'alert');
      err.setAttribute('data-error-confirmar', '');
      c.appendChild(err);
    }
    var acciones = el('div', '', 'q-acciones');
    var si = boton(cf.enviando ? 'Desconectando…' : 'Sí, desconectar', 'peligro', desconectar, 'si');
    si.disabled = cf.enviando;
    si.setAttribute('data-si', '');
    acciones.appendChild(si);
    var cancelar = boton('Cancelar', null, function () {
      estado.confirmar = null;
      irA('lista');
    }, 'cancelar');
    cancelar.disabled = cf.enviando;
    cancelar.setAttribute('data-cancelar', '');
    acciones.appendChild(cancelar);
    c.appendChild(acciones);
    // El foco, en «Cancelar»: lo seguro si se pulsa Enter sin leer.
    return cancelar;
  }

  function desconectar() {
    var cf = estado.confirmar;
    if (!cf || cf.enviando) return;
    cf.enviando = true;
    cf.error = '';
    pintarVista(false);
    crm('POST', rutaDe(cf.instancia, 'desconectar'), {}).then(
      function () {
        if (estado.confirmar !== cf) return;
        estado.confirmar = null;
        estado.aviso = '«' + cf.nombre + '» quedó desconectado. Para volver a usarlo, «Mostrar QR».';
        irA('lista');
        cargarLista();
      },
      function (e) {
        if (estado.confirmar !== cf) return;
        cf.enviando = false;
        cf.error = e.message;
        if (estado.vista === 'confirmar') pintarVista(true);
      }
    );
  }

  // ── «Quitar número» ──

  /** «1 conversación», «3 conversaciones». */
  function cuantos(n, uno, varios) { n = Number(n) || 0; return n + ' ' + (n === 1 ? uno : varios); }

  /** Para comparar lo escrito con el nombre: sin espacios de los extremos ni mayúsculas (como el CRM). */
  function claveNombre(t) { return String(t || '').normalize('NFC').trim().toLocaleLowerCase('es'); }

  var PASOS_QUITAR = {
    desconectar: 'Desconectar el número de WhatsApp',
    chatwoot: 'Borrar la línea en Chatwoot, sus conversaciones y los contactos sin otra conversación',
    crm: 'Borrar los leads de este número en el CRM',
    evolution: 'Quitar el número del servidor de WhatsApp',
  };
  var ESTADOS_PASO = { hecho: 'hecho', ya_estaba: 'ya estaba hecho', fallo: 'falló', pendiente: 'pendiente' };

  function abrirQuitar(instancia, nombre) {
    var qt = { instancia: instancia, nombre: nombre, cargando: true, resumen: null, errorResumen: '', escrito: '', enviando: false, error: '', informe: null };
    estado.quitar = qt;
    irA('quitar');
    crm('GET', rutaDe(instancia, 'quitar')).then(
      function (j) {
        if (estado.quitar !== qt) return;
        qt.cargando = false;
        qt.resumen = {
          nombre: texto(j && j.nombre) || nombre,
          conversaciones: Number(j && j.conversaciones) || 0,
          leads: Number(j && j.leads) || 0,
          contactos: Number(j && j.contactos) || 0,
        };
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
    var volver = function () { estado.quitar = null; irA('lista'); cargarLista(); };
    if (qt.cargando) {
      c.appendChild(el('p', 'Contando lo que se borraría…', 'q-suave'));
      var esperaC = el('div', '', 'q-acciones');
      var cancelarC = boton('Cancelar', null, volver, 'cancelar');
      cancelarC.setAttribute('data-cancelar', '');
      esperaC.appendChild(cancelarC);
      c.appendChild(esperaC);
      return cancelarC;
    }
    if (qt.errorResumen) {
      var errR = el('p', qt.errorResumen, 'q-error');
      errR.setAttribute('role', 'alert');
      errR.setAttribute('data-error-quitar', '');
      c.appendChild(errR);
      var accR = el('div', '', 'q-acciones');
      var cancelarR = boton('Volver a la lista', null, volver, 'cancelar');
      cancelarR.setAttribute('data-cancelar', '');
      accR.appendChild(cancelarR);
      c.appendChild(accR);
      return cancelarR;
    }
    var r = qt.resumen;
    var aviso = el('p', 'Se borrarán ' + cuantos(r.conversaciones, 'conversación', 'conversaciones') + ' y ' + cuantos(r.leads, 'lead', 'leads') +
      ' de este número. No se puede deshacer.', 'q-error');
    aviso.setAttribute('data-consecuencia-quitar', '');
    c.appendChild(aviso);
    c.appendChild(el('p', 'Se desconecta el número y se borran la línea en Chatwoot con sus conversaciones y mensajes, ' +
      cuantos(r.contactos, 'contacto que no tiene', 'contactos que no tienen') + ' otra conversación, y en el CRM los leads que nacieron ' +
      'en este número sin actividad en otra línea (con su pipeline, ficha y gestiones). Si solo quieres que deje de recibir mensajes, usa «Desconectar».', 'q-suave'));
    if (qt.informe) {
      var inf = el('ul', '', 'q-pasos');
      inf.setAttribute('data-informe-quitar', '');
      qt.informe.pasos.forEach(function (p) {
        var t = (PASOS_QUITAR[p.paso] || p.paso) + ': ' + (ESTADOS_PASO[p.estado] || p.estado) + (texto(p.detalle) ? ' (' + p.detalle.trim() + ')' : '');
        var li = el('li', t);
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
    var entradaC = document.createElement('input');
    entradaC.type = 'text';
    entradaC.id = ID_CONFIRMA;
    entradaC.value = qt.escrito;
    entradaC.maxLength = 80;
    entradaC.autocomplete = 'off';
    entradaC.spellcheck = false;
    entradaC.disabled = qt.enviando;
    entradaC.setAttribute('data-confirmacion', '');
    entradaC.setAttribute('data-foco', 'confirmacion');
    c.appendChild(entradaC);
    var acciones = el('div', '', 'q-acciones');
    var si = boton(qt.enviando ? 'Quitando…' : qt.informe ? 'Volver a intentar' : 'Quitar número', 'peligro', quitar, 'si-quitar');
    si.setAttribute('data-si-quitar', '');
    var coincide = function () { return claveNombre(qt.escrito) !== '' && claveNombre(qt.escrito) === claveNombre(r.nombre); };
    si.disabled = qt.enviando || !coincide();
    entradaC.addEventListener('input', function () {
      qt.escrito = entradaC.value;
      si.disabled = qt.enviando || !coincide();
    });
    acciones.appendChild(si);
    var cancelar = boton('Cancelar', null, volver, 'cancelar');
    cancelar.disabled = qt.enviando;
    cancelar.setAttribute('data-cancelar', '');
    acciones.appendChild(cancelar);
    c.appendChild(acciones);
    return entradaC;
  }

  function quitar() {
    var qt = estado.quitar;
    if (!qt || qt.enviando || !qt.resumen) return;
    qt.enviando = true;
    qt.error = '';
    pintarVista(false);
    crm('POST', rutaDe(qt.instancia, 'quitar'), { confirmacion: qt.escrito }).then(
      function (j) {
        if (estado.quitar !== qt) return;
        qt.enviando = false;
        if (j && j.completo === true) {
          var k = j.conteos || {};
          estado.quitar = null;
          estado.aviso = '«' + qt.nombre + '» se quitó: se borraron ' + cuantos(k.conversaciones, 'conversación', 'conversaciones') +
            ' y ' + cuantos(k.leadsBorrados, 'lead', 'leads') + '.';
          irA('lista');
          cargarLista();
          return;
        }
        qt.informe = { pasos: Array.isArray(j && j.pasos) ? j.pasos.filter(function (p) { return p && texto(p.paso); }) : [] };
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
    detenerConsultas();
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
      // Otra cuenta en la URL: se vuelve a leer el rol (y, si es otra persona, se quita lo de la anterior).
      if (rol.cuenta !== null && cuentaDeLaUrl() !== null && rol.cuenta !== cuentaDeLaUrl()) quitarTodo();
      comprobarRol();
      asegurarMenu();
    });
  });
  observador.observe(document.body, { childList: true, subtree: true });

  var visible = function () { return !document.visibilityState || document.visibilityState === 'visible'; };
  var relojInfo = setInterval(function () {
    if (detenido || !visible() || estado.abierto) return;
    if (rol.fallo && !rol.pidiendo) {
      rol.cuenta = null;
      comprobarRol();
      return;
    }
    if (esAdmin()) cargarInfo();
  }, T.releerMs);

  window.__negocioNumerosQr = {
    /** Para las pruebas y para volver a cargar el script sin recargar la página. */
    detener: function () {
      detenerConsultas();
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
    qrValido: qrValido,
    numeroLegible: numeroLegible,
    /** Los tiempos en uso (copia), para que las pruebas fijen los valores por defecto. */
    tiempos: function () { return { qrMs: T.qrMs, estadoMs: T.estadoMs, maxMs: T.maxMs, releerMs: T.releerMs }; },
  };

  comprobarRol();
})();
