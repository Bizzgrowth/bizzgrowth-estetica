/*
 * funciones nativas de Chatwoot que NO están en el contrato, fuera de la vista de todos salvo los
 * técnicos. Lo carga `cargador.js` (DASHBOARD_SCRIPTS). Sin fork de Chatwoot.
 *
 * «que el negocio no pida que funcionen ni abuse de ellas». El asistente de IA
 * es UNO (el nuestro) y solo atiende las líneas oficiales de Meta; los números por QR los atienden solo personas; nadie de
 * el negocio conecta otra línea ni le pone el bot a otra entrada. Se oculta a quien NO es técnico:
 *  · Bots (Configuración › Bots, `agent_bots`, settings/agent-bots) y, dentro de cada entrada, la pestaña «Configuración
 *    del bot» (asignar el bot a la entrada);
 *  · Macros: el menú, la sección «Macros» del panel de la conversación, el selector «#» de la caja de respuesta y los
 *    comandos de macros de la barra Ctrl+K;
 *  · Automatización, Integraciones (también Aplicaciones del panel y Webhooks, que cuelgan de settings/integrations) y
 *    Captain (la IA nativa: en la edición comunitaria sale en el menú aunque no funcione);
 * Campañas de Chatwoot (tras la campaña Gran Venta): su envío de WhatsApp sale
 *    directo a Meta y NO deja el mensaje en la conversación, así que la IA no lo vería. Las campañas se envían desde el
 *    CRM (Supervisión › Campañas). Sidebar.vue v4.17.1 #L706 (`name: 'Campaigns'`, `i-lucide-megaphone`), rutas
 *    `campaigns/…` (campaigns.routes.js) y el comando `goto_campaigns` (useGoToCommandHotKeys.js#L75);
 *  · «Añadir bandeja de entrada» y todo el asistente de canales nuevos (settings/inboxes/new: Twilio, SMS, correo, API,
 *    sitio web, Telegram, WhatsApp…). Las entradas existentes se siguen viendo y editando (miembros, horario): la
 *    negocio asigna sus asesoras a cada línea.
 * Si alguien llega por URL a una de esas rutas, vuelve a la lista de conversaciones con «Esta función no está
 * habilitada en su plan».
 *
 * Quién es técnico: lo dice el CRM (`GET <origen del CRM>/api/chatwoot-botones/funciones-nativas` → `{tecnico}`), que
 * comprueba la sesión de Chatwoot (cabeceras X-Cw-*) y busca el id en `CRM_CHATWOOT_TECNICOS` (como
 * `CRM_NUMEROS_QR_USUARIOS` en numeros-qr.js). A quien no es `administrator` en la cuenta de la URL no se le pregunta al
 * CRM: no es técnico. Mientras no se sabe, o si el CRM falla, NO es técnico (todo oculto: falla cerrado).
 *
 * ⚠️ Es solo VISTA. La API de Chatwoot sigue dejando a un administrador crear bots, macros, automatizaciones,
 * integraciones y bandejas. La defensa real es que las cuentas del negocio sean `agent` (salvo quien decida el
 * responsable): Chatwoot no deja a un `agent` entrar en Configuración ni usar esas rutas de la API.
 *
 * Selectores y rutas, de Chatwoot v4.17.1 (github.com/chatwoot/chatwoot, tag v4.17.1, app/javascript/dashboard/):
 *  · components-next/sidebar/Sidebar.vue: hojas de Configuración `name: 'Settings Automation'` (#L865-L869),
 *    `'Settings Agent Bots'` (#L871-L875), `'Settings Macros'` (#L877-L881), `'Settings Integrations'` (#L889-L893);
 *    grupo `name: 'Captain'`, icono `i-woot-captain` (#L496-L499). SidebarGroup.vue#L323-L328: la hoja recibe el `name`
 *    con v-bind, y queda en su <li>. Menú plegado: los enlaces del popover (`.fixed li > a[href]`).
 *  · Rutas: settings/agentBots/agentBot.routes.js#L9 (`settings/agent-bots`), settings/macros/macros.routes.js#L16 y
 *    #L31 (`settings/macros`), settings/automation/automation.routes.js#L9 (`settings/automation`),
 *    settings/integrations/integrations.routes.js#L16 y #L50 (`settings/integrations`, con `dashboard_apps` y `webhook`),
 *    captain/captain.routes.js#L53-L103 (`captain/…`), settings/captain/captain.routes.js#L10 (`settings/captain`),
 *    settings/inbox/inbox.routes.js#L52-L87 (`settings/inboxes/new`, con `:sub_page`, `:inbox_id/finish` y
 *    `:inbox_id/agents`) y #L97 (`settings/inboxes/:inboxId/:tab?`).
 *  · settings/inbox/Index.vue#L108-L110: «Añadir bandeja» es `<router-link :to="{name:'settings_inbox_new'}">` → un
 *    `a[href$="/settings/inboxes/new"]`.
 *  · settings/inbox/Settings.vue#L229-L236: la pestaña `bot-configuration` (título INBOX_MGMT.TABS.BOT_CONFIGURATION, es
 *    «Configuración del bot», en «Bot Configuration»); #L646-L660: al pulsarla la URL pasa a `…/bot-configuration`.
 *    ui/Tabs/TabsItem.vue: `li > a` con el título, sin otro atributo estable: se reconoce por el título y, de respaldo,
 *    por la ruta.
 *  · conversation/ContactPanel.vue#L241-L252: la sección «Macros» (AccordionItem con `<h5>` de título; es y en
 *    «Macros»). components/Accordion/AccordionItem.vue: `div > button.drag-handle h5`.
 *  · components/widgets/WootWriter/Editor.vue#L370-L375 y #L977-L984: el disparador `#` abre MacroList, un
 *    CaretAnchoredPicker (components-next/preview-picker/CaretAnchoredPicker.vue#L151-L155: se cierra con Escape en
 *    `document`) cuyo buscador lleva el placeholder CONVERSATION.PICKER.MACRO.SEARCH_PLACEHOLDER («Search macros»; es
 *    no lo traduce). Mientras esté, Intro y Tab no llegan a Chatwoot (no se ejecuta una macro a ciegas).
 *  · composables/commands/useMacroHotKeys.js#L48-L66 (`execute_a_macro`, `macro-<id>`) y useGoToCommandHotKeys.js
 *    (`goto_captain`, `open_automation_settings`, `open_macro_settings`, `open_applications_settings`): se quitan de
 *    `ninja-keys.data` (routes/dashboard/commands/commandbar.vue).
 * Pruebas: frontend-crm/src/app/chatwoot-botones/funciones-nativas.spec.ts.
 */
(function () {
  'use strict';
  if (window.__negocioFuncionesNativas) return;

  var SRC = (document.currentScript && document.currentScript.src) || window.__negocioFuncionesNativasSrc || '';
  var API = '';
  try {
    API = SRC ? new URL('/api/chatwoot-botones/funciones-nativas', SRC).toString() : '';
  } catch (e) {
    API = '';
  }

  /** En <html> SOLO cuando el CRM dice que quien mira es técnico. Sin él, todo oculto. */
  var ATR_TECNICO = 'data-negocio-tecnico';
  /** En lo que solo se reconoce por su texto (pestaña, sección, selector «#»). */
  var MARCA = 'data-negocio-fuera-de-plan';
  var ID_ESTILO = 'negocio-funciones-nativas-estilo';
  var ID_AVISO = 'negocio-funciones-nativas-aviso';
  var AVISO = 'Esta función no está habilitada en su plan';
  var AVISO_MS = 6000;

  /** Hojas de Configuración, por su `name` de Sidebar.vue. */
  var HOJAS = ['Settings Agent Bots', 'Settings Automation', 'Settings Macros', 'Settings Integrations'];
  /** Grupos de arriba, por su `name` de Sidebar.vue. */
  var GRUPOS = ['Captain', 'Campaigns'];
  /** Las mismas, por la ruta de su enlace (menú plegado y popover). */
  var RUTAS_MENU = ['/settings/agent-bots', '/settings/automation', '/settings/macros', '/settings/integrations', '/settings/captain', '/captain/', '/campaigns'];
  /** Las rutas que no se dejan abrir (la cuenta va en el grupo 1). */
  var RUTA_BLOQUEADA = /^\/app\/accounts\/(\d+)\/(?:captain(?:\/|$)|campaigns(?:\/|$)|settings\/(?:agent-bots|automation|macros|integrations|captain)(?:\/|$)|settings\/inboxes\/(?:new(?:\/|$)|\d+\/bot-configuration\/?$))/;
  var RUTA_ENTRADA = /^\/app\/accounts\/\d+\/settings\/inboxes\/\d+(?:\/|$)/;
  var TITULOS_PESTANA_BOT = ['configuración del bot', 'bot configuration'];
  /** Con el nombre de Chatwoot o con el que les pone textos-chatwoot.js («Acciones rápidas»), según cuál corra antes. */
  var TITULOS_MACROS = ['macros', 'acciones rápidas'];
  var BUSCADOR_MACROS = ['search macros', 'buscar macros', 'search macros...', 'buscar acciones rápidas'];
  var COMANDO_FUERA = /^(?:execute_a_macro|macro-.+|goto_captain|goto_campaigns|open_automation_settings|open_macro_settings|open_applications_settings)$/;
  var CADA_MS = 400;

  var detenido = false;
  var estado = 'pendiente'; // pendiente | tecnico | no
  var cuentaVista = null;
  var reloj = null;
  var observador = null;
  var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : function (f) { return setTimeout(f, 16); };
  var programado = false;
  var log = function (texto) { try { console.debug('[funciones-nativas] ' + texto); } catch (e) { /* nada */ } };

  // ───────────────────────────── sesión y quién es ─────────────────────────────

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

  function json(r) {
    return r.text().then(function (t) {
      var j = {};
      try { j = t ? JSON.parse(t) : {}; } catch (e) { j = {}; }
      if (!r.ok) throw new Error('respondió ' + r.status);
      return j;
    });
  }

  function cuentaDeLaUrl() {
    var m = /^\/app\/accounts\/(\d+)(?:\/|$)/.exec(window.location.pathname);
    return m ? Number(m[1]) : null;
  }

  function esTecnico() { return estado === 'tecnico'; }

  function fijar(nuevo) {
    estado = nuevo;
    if (nuevo === 'tecnico') document.documentElement.setAttribute(ATR_TECNICO, '1');
    else document.documentElement.removeAttribute(ATR_TECNICO);
    programar();
  }

  /** El rol en la cuenta de la URL (Chatwoot) y, si es administrador, el CRM. Cualquier fallo: no es técnico. */
  function averiguar() {
    var cuenta = cuentaDeLaUrl();
    cuentaVista = cuenta;
    fijar('pendiente');
    var s = sesion();
    if (!s || cuenta === null) { fijar('no'); return; }
    var h = { 'Content-Type': 'application/json', 'access-token': s['access-token'], client: s.client, uid: s.uid, 'token-type': s['token-type'] || 'Bearer' };
    if (s.expiry) h.expiry = String(s.expiry);
    fetch('/api/v1/profile', { method: 'GET', headers: h, credentials: 'same-origin' })
      .then(json)
      .then(function (p) {
        if (detenido || cuenta !== cuentaVista) return null;
        var a = ((p && p.accounts) || []).filter(function (x) { return Number(x.id) === cuenta; })[0];
        if (!a || a.role !== 'administrator' || !API) { fijar('no'); return null; }
        return fetch(API, {
          method: 'GET',
          headers: { 'Content-Type': 'application/json', 'X-Cw-Access-Token': s['access-token'], 'X-Cw-Client': s.client, 'X-Cw-Uid': s.uid },
          credentials: 'omit',
        })
          .then(json)
          .then(function (r) {
            if (detenido || cuenta !== cuentaVista) return;
            fijar(r && r.tecnico === true ? 'tecnico' : 'no');
          });
      })
      .catch(function (e) {
        if (detenido || cuenta !== cuentaVista) return;
        log('no se pudo saber si es técnico (' + e.message + '): todo oculto');
        fijar('no');
      });
  }

  // ───────────────────────────── estilos ─────────────────────────────

  function css() {
    var p = 'html:not([' + ATR_TECNICO + '="1"]) ';
    var reglas = [];
    HOJAS.forEach(function (n) { reglas.push(p + 'aside li[name="' + n + '"]'); });
    GRUPOS.forEach(function (n) { reglas.push(p + 'aside li:has(> [name="' + n + '"])'); });
    // Plegado: el icono del grupo Captain y los enlaces de los popovers (`.fixed`) y del menú, por la ruta.
    reglas.push(p + 'aside li:has(> div > :is(a, button) > .i-woot-captain)');
    // lo mismo para el grupo «Campañas» de Chatwoot (icono del megáfono).
    reglas.push(p + 'aside li:has(> div > :is(a, button) > .i-lucide-megaphone)');
    RUTAS_MENU.forEach(function (r) {
      reglas.push(p + 'aside li:has(> a[href*="' + r + '"])', p + '.fixed li:has(> a[href*="' + r + '"])');
    });
    // «Añadir bandeja de entrada» (y cualquier otro enlace al asistente de canales nuevos).
    reglas.push(p + 'a[href$="/settings/inboxes/new"]', p + 'a[href*="/settings/inboxes/new/"]');
    reglas.push(p + '[' + MARCA + ']');
    return reglas.join(',\n') + ' { display: none !important; }\n' +
      '#' + ID_AVISO + ' { position: fixed; top: 16px; left: 50%; transform: translateX(-50%); z-index: 10000; ' +
      'background: #1f2937; color: #fff; padding: 10px 16px; border-radius: 8px; font-size: 14px; ' +
      'box-shadow: 0 4px 16px rgba(0,0,0,.2); max-width: calc(100vw - 32px); }\n';
  }

  function ponerEstilo() {
    if (document.getElementById(ID_ESTILO)) return;
    var s = document.createElement('style');
    s.id = ID_ESTILO;
    s.textContent = css();
    (document.head || document.documentElement).appendChild(s);
  }

  // ───────────────────────────── lo que se reconoce por su texto ─────────────────────────────

  function texto(el) { return String((el && el.textContent) || '').replace(/\s+/g, ' ').trim().toLowerCase(); }

  function marcar(el) { if (el && !el.hasAttribute(MARCA)) el.setAttribute(MARCA, '1'); }

  function quitarMarcas() {
    Array.prototype.forEach.call(document.querySelectorAll('[' + MARCA + ']'), function (el) { el.removeAttribute(MARCA); });
  }

  /** Un selector «#» de macros abierto (su buscador). */
  function buscadoresDeMacros() {
    return Array.prototype.filter.call(document.querySelectorAll('input[placeholder]'), function (i) {
      return BUSCADOR_MACROS.indexOf(String(i.getAttribute('placeholder') || '').trim().toLowerCase()) >= 0;
    });
  }

  function cerrarSelector() {
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    } catch (e) { /* nada */ }
  }

  function revisarTextos() {
    if (esTecnico()) { quitarMarcas(); return; }
    // La pestaña «Configuración del bot» de una entrada.
    if (RUTA_ENTRADA.test(window.location.pathname)) {
      Array.prototype.forEach.call(document.querySelectorAll('li > a'), function (a) {
        if (TITULOS_PESTANA_BOT.indexOf(texto(a)) >= 0) marcar(a.parentElement);
      });
    }
    // La sección «Macros» del panel de la conversación (AccordionItem: div > button.drag-handle h5).
    Array.prototype.forEach.call(document.querySelectorAll('button.drag-handle h5'), function (h) {
      if (TITULOS_MACROS.indexOf(texto(h)) >= 0) marcar(h.closest('button').parentElement);
    });
    // El selector «#»: se oculta y se cierra.
    var abiertos = buscadoresDeMacros();
    abiertos.forEach(function (i) { marcar(i.closest('[data-popover-content]') || i.parentElement); });
    if (abiertos.length) cerrarSelector();
  }

  /** Intro y Tab no llegan a Chatwoot mientras haya un selector de macros (no se ejecuta una a ciegas). */
  function alTeclear(ev) {
    if (detenido || esTecnico()) return;
    if (ev.key !== 'Enter' && ev.key !== 'Tab') return;
    if (!buscadoresDeMacros().length) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    cerrarSelector();
  }

  /** La barra Ctrl+K (ninja-keys): sin comandos de macros ni accesos a lo que no está en el plan. */
  function limpiarComandos() {
    if (esTecnico()) return;
    var nk = document.querySelector('ninja-keys');
    var datos = nk && nk.data;
    if (!Array.isArray(datos)) return;
    var fuera = function (c) { return c && typeof c.id === 'string' && COMANDO_FUERA.test(c.id); };
    if (datos.some(fuera)) nk.data = datos.filter(function (c) { return !fuera(c); });
  }

  // ───────────────────────────── rutas ─────────────────────────────

  function avisar() {
    var viejo = document.getElementById(ID_AVISO);
    if (viejo) viejo.remove();
    var d = document.createElement('div');
    d.id = ID_AVISO;
    d.setAttribute('role', 'status');
    d.textContent = AVISO;
    document.body.appendChild(d);
    setTimeout(function () { d.remove(); }, AVISO_MS);
  }

  /** A la lista de conversaciones por el router de Chatwoot (sin recargar); si no se movió, recargando. */
  function aLaLista(cuenta) {
    var destino = '/app/accounts/' + cuenta + '/dashboard';
    avisar();
    try {
      var st = history.state && typeof history.state === 'object' ? Object.assign({}, history.state, { current: destino }) : null;
      history.replaceState(st, '', destino);
      window.dispatchEvent(new PopStateEvent('popstate', { state: st }));
    } catch (e) { /* abajo */ }
    setTimeout(function () {
      if (!detenido && RUTA_BLOQUEADA.test(window.location.pathname)) window.location.replace(destino);
    }, 1500);
  }

  function revisarRuta() {
    var cuenta = cuentaDeLaUrl();
    if (cuenta !== null && cuenta !== cuentaVista) averiguar();
    if (estado !== 'no') return; // técnico, o aún no se sabe
    var m = RUTA_BLOQUEADA.exec(window.location.pathname);
    if (m) aLaLista(m[1]);
  }

  // ───────────────────────────── ciclo ─────────────────────────────

  function revisar() {
    if (detenido) return;
    revisarRuta();
    revisarTextos();
    limpiarComandos();
  }

  function programar() {
    if (programado || detenido) return;
    programado = true;
    raf(function () { programado = false; revisar(); });
  }

  function arrancar() {
    ponerEstilo();
    averiguar();
    window.addEventListener('keydown', alTeclear, true);
    window.addEventListener('popstate', programar);
    if (window.MutationObserver) {
      observador = new MutationObserver(programar);
      observador.observe(document.documentElement, { childList: true, subtree: true });
    }
    reloj = setInterval(revisar, CADA_MS);
  }

  window.__negocioFuncionesNativas = {
    detener: function () {
      detenido = true;
      if (reloj) clearInterval(reloj);
      if (observador) observador.disconnect();
      window.removeEventListener('keydown', alTeclear, true);
      window.removeEventListener('popstate', programar);
      var e = document.getElementById(ID_ESTILO);
      if (e) e.remove();
      var a = document.getElementById(ID_AVISO);
      if (a) a.remove();
      quitarMarcas();
      document.documentElement.removeAttribute(ATR_TECNICO);
    },
    estado: function () { return estado; },
    rutaBloqueada: function (ruta) { return RUTA_BLOQUEADA.test(String(ruta || '')); },
  };

  arrancar();
})();
