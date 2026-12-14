/*
 * el ÚNICO script que está en `DASHBOARD_SCRIPTS` de Chatwoot
 * (ops/compose/prod/chatwoot/registrar-botones-ia.sh). Carga los demás ajustes del negocio desde
 * su mismo origen, así que añadir uno es añadir su nombre a AJUSTES y desplegar el panel, sin tocar
 * Chatwoot otra vez. Patrón de instalaciones reales (`encender-agente.js`, líneas 24-33).
 *
 * Si la etiqueta de DASHBOARD_SCRIPTS lleva `?v=…`, se pasa a cada ajuste (para saltarse la caché
 * del navegador tras un despliegue).
 */
(function () {
  'use strict';
  if (window.__negocioCargadorChatwoot) return;
  window.__negocioCargadorChatwoot = true;

  var SRC = (document.currentScript && document.currentScript.src) || window.__negocioCargadorChatwootSrc || '';
  if (!SRC) return;

  /**
   * Los ajustes, en `/chatwoot/<nombre>.js` junto a este. (CHATWOOT-UI): `ficha-contacto` (la ficha del panel
   * «Contacto», apagada en el CRM por defecto) y `audio-guardia` (la nota de voz: mono, aviso de audio mudo y «Enviar»
   * mientras se graba).: `numeros-qr` («Números por QR», solo administradores; sin rol `administrator`
   * no pregunta nada al CRM, y el CRM lo apaga con `{activo:false}`).: `funciones-nativas` (Bots,
   * Macros, Automatización, Integraciones, Captain, «Añadir bandeja» y «Configuración del bot» de una entrada, ocultos
   * salvo a los técnicos de `CRM_CHATWOOT_TECNICOS`).: `numeros-oficiales` («Números oficiales (API de
   * Meta)», solo administradores, como `numeros-qr`).
   */
  var AJUSTES = ['botones-ia', 'fechas-de-la-lista', 'pipeline', 'ficha-contacto', 'audio-guardia', 'textos-chatwoot', 'numeros-qr', 'numeros-oficiales', 'funciones-nativas'];

  /**
   * QA (carga en frío de 8 a 19 s): no todos hacen falta para arrancar. Primero `funciones-nativas` (que no se
   * vea lo oculto ni un instante), `botones-ia` y `fechas-de-la-lista` (la lista). Lo de una conversación (`ficha-contacto`,
   * `audio-guardia`, `textos-chatwoot`) va en cuanto se abre una (o ya, si la página arranca en una). Lo demás (`pipeline`,
   * `numeros-qr`, `numeros-oficiales`: entradas del menú) cuando el navegador queda libre tras la carga de Chatwoot, o ya si la
   * página arranca en el tablero (`#pipeline`). Al final se cargan todos: nada se queda sin cargar.
   */
  var PRIMERO = ['funciones-nativas', 'botones-ia', 'fechas-de-la-lista'];
  var DE_CONVERSACION = ['ficha-contacto', 'audio-guardia', 'textos-chatwoot'];
  /** Una conversación abierta en la URL (como `conversacionActual` de la ficha). */
  var RUTA_CONVERSACION = /^\/app\/accounts\/\d+\/(?:.*\/)?(?:conversations|inbox-view\/conversation)\/\d+(?:\/|$)/;
  /** Tras la carga, lo que espera al navegador libre no espera más que esto. */
  var ESPERA_LIBRE_MS = 2500;
  /** Cada cuánto mira si se abrió una conversación mientras falta cargar algo (se para cuando están todos). */
  var CADA_MS_RUTA = 300;

  /**
   * «se abrió el panel de Chatwoot», para el historial de accesos del CRM. Chatwoot (sin fork,
   * ) solo recuerda el último inicio de sesión de cada persona; esto deja, cada vez que se abre el panel, quién
   * (el CRM lo comprueba contra Chatwoot con la sesión), desde qué IP (la ve el CRM), con qué navegador y con qué
   * equipo (`negocio.dispositivo`, una marca ALEATORIA que se guarda en este navegador; no es una huella). Sin
   * ubicación. Si cambia la sesión (otra persona entra en el mismo navegador), se avisa otra vez. Nada bloquea el panel:
   * si el CRM no contesta, no pasa nada.
   */
  var CLAVE_DISPOSITIVO = 'negocio.dispositivo';
  function dispositivo() {
    try {
      var d = window.localStorage.getItem(CLAVE_DISPOSITIVO);
      if (d && /^[A-Za-z0-9-]{8,64}$/.test(d)) return d;
      d = window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : Date.now().toString(16) + '-' + Math.random().toString(16).slice(2, 14);
      window.localStorage.setItem(CLAVE_DISPOSITIVO, d);
      return d;
    } catch (e) {
      return '';
    }
  }
  function sesionChatwoot() {
    var m = document.cookie.match(/(?:^|;\s*)cw_d_session_info=([^;]*)/);
    if (!m) return null;
    try {
      var h = JSON.parse(decodeURIComponent(m[1]));
      return h && h['access-token'] && h.client && h.uid ? h : null;
    } catch (e) {
      return null;
    }
  }
  var avisadaCon = null;
  function avisarPanel() {
    var s = sesionChatwoot();
    if (!s || s.client === avisadaCon || typeof fetch !== 'function') return;
    avisadaCon = s.client;
    var h = { 'Content-Type': 'application/json', 'X-Cw-Access-Token': s['access-token'], 'X-Cw-Client': s.client, 'X-Cw-Uid': s.uid };
    var d = dispositivo();
    if (d) h['X-Dispositivo'] = d;
    try {
      fetch(new URL('/api/chatwoot-botones/traza/panel', SRC).toString(), { method: 'POST', headers: h, credentials: 'omit', body: '{}' }).catch(function () {
        avisadaCon = null; // se reintenta en la siguiente vuelta
      });
    } catch (e) {
      avisadaCon = null;
    }
  }
  /**
   * F5: el aspecto de TODOS los desplegables de los ajustes (`.negocio-select`: el `select` nativo o el botón del desplegable propio), en un solo sitio: el
   * de los campos de Chatwoot (borde suave, esquinas redondeadas, su flecha) y a lo ancho de su caja. Cada ajuste solo
   * pone la clase (y, si va en una fila de filtros, `negocio-select--compacto`). Colores de Chatwoot (`--solid-1`,
   * `--slate-*`, `--border-weak`), que cambian solos con el tema oscuro.
   */
  var ID_ESTILO_COMUN = 'negocio-estilo-comun';
  var FLECHA = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%238b8d98' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")";
  function estiloComun() {
    if (document.getElementById(ID_ESTILO_COMUN)) return;
    var st = document.createElement('style');
    st.id = ID_ESTILO_COMUN;
    st.textContent =
      '.negocio-select { -webkit-appearance: none; appearance: none; box-sizing: border-box; display: block; width: 100%; max-width: 100%;' +
      ' min-width: 0; height: 2rem; margin: 0; padding: 0 2rem 0 0.625rem; border: 1px solid rgb(var(--border-weak, 228 228 231)); border-radius: 0.5rem;' +
      ' background-color: rgb(var(--solid-1, 255 255 255)); background-image: ' + FLECHA + '; background-repeat: no-repeat;' +
      ' background-position: right 0.625rem center; background-size: 0.875rem; color: rgb(var(--slate-12, 28 32 36)); font: inherit;' +
      ' font-size: 0.8125rem; line-height: 1.25; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; box-shadow: none;' +
      ' transition: border-color 0.12s, box-shadow 0.12s; }\n' +
      '.negocio-select:hover:not(:disabled) { border-color: rgb(var(--slate-8, 185 187 198)); }\n' +
      '.negocio-select:focus, .negocio-select:focus-visible { outline: none; border-color: rgb(var(--blue-9, 39 129 246));' +
      ' box-shadow: 0 0 0 0.125rem rgba(39, 129, 246, 0.25); }\n' +
      '.negocio-select:disabled { opacity: 0.55; cursor: not-allowed; }\n' +
      '.negocio-select[aria-invalid="true"] { border-color: rgb(var(--ruby-9, 229 70 102)); }\n' +
      '.negocio-select.negocio-select--compacto { height: 1.75rem; padding-left: 0.5rem; padding-right: 1.75rem; border-radius: 0.375rem;' +
      ' background-position: right 0.5rem center; background-size: 0.75rem; font-size: 0.75rem; }\n' +
      // QA: el desplegable propio (botón `.negocio-select` + lista `role=listbox`), para que la lista que
      // se abre tenga el mismo aspecto que el campo y no el del sistema. La lista va justo debajo, a lo ancho del campo.
      '.negocio-desplegable { position: relative; width: 100%; min-width: 0; }\n' +
      '.negocio-opciones { position: absolute; z-index: 60; left: 0; right: 0; top: calc(100% + 0.25rem); max-height: 16rem; overflow-y: auto;' +
      ' margin: 0; padding: 0.25rem; list-style: none; border: 1px solid rgb(var(--border-weak, 228 228 231)); border-radius: 0.5rem;' +
      ' background: rgb(var(--solid-1, 255 255 255)); box-shadow: 0 0.5rem 1.5rem rgb(0 0 0 / 0.14); font-size: 0.8125rem; line-height: 1.25; }\n' +
      '.negocio-opciones[hidden] { display: none; }\n' +
      '.negocio-opcion { display: flex; align-items: center; gap: 0.5rem; padding: 0.375rem 0.5rem; border-radius: 0.375rem; cursor: pointer;' +
      ' color: rgb(var(--slate-12, 28 32 36)); overflow-wrap: anywhere; }\n' +
      '.negocio-opcion:hover, .negocio-opcion[data-activa] { background: rgb(var(--slate-4, 232 232 236)); }\n' +
      '.negocio-opcion[aria-selected="true"] { font-weight: 600; color: rgb(var(--blue-11, 8 109 224)); }\n' +
      '.negocio-opcion[aria-selected="true"]::after { content: "✓"; margin-left: auto; }\n';
    (document.head || document.documentElement).appendChild(st);
  }
  estiloComun();

  avisarPanel();
  // Cada minuto: si alguien entró (o cambió la sesión) sin recargar, se avisa.
  window.__negocioCargadorAviso = setInterval(avisarPanel, 60 * 1000);

  // Configuración de ejecución del panel (zona horaria): `config.js` está un nivel por encima de `/chatwoot/`.
  if (!window.BIZZ_CONFIG && !document.querySelector('script[data-negocio-config]')) {
    var cfg = document.createElement('script');
    cfg.src = new URL('../config.js', SRC).toString();
    cfg.async = true;
    cfg.setAttribute('data-negocio-config', '1');
    cfg.onerror = function () { /* sin él se usa la zona por defecto */ };
    (document.head || document.documentElement).appendChild(cfg);
  }

  function cargarAjuste(nombre) {
    if (document.querySelector('script[data-negocio-chatwoot="' + nombre + '"]')) return;
    var url = new URL(nombre + '.js', SRC);
    url.search = new URL(SRC).search;
    var s = document.createElement('script');
    s.src = url.toString();
    s.async = true;
    s.setAttribute('data-negocio-chatwoot', nombre);
    // Si uno no está (404) o falla, los demás siguen: cada etiqueta carga por su cuenta.
    s.onerror = function () {
      try { console.debug('[cargador] no se pudo cargar ' + s.src + ': los demás ajustes siguen'); } catch (e) { /* nada */ }
    };
    (document.head || document.documentElement).appendChild(s);
  }
  var faltan = function () { return AJUSTES.filter(function (n) { return !document.querySelector('script[data-negocio-chatwoot="' + n + '"]'); }); };
  var enConversacion = function () { return RUTA_CONVERSACION.test(window.location.pathname); };

  PRIMERO.forEach(cargarAjuste);
  if (enConversacion()) DE_CONVERSACION.forEach(cargarAjuste);
  if (window.location.hash === '#pipeline') cargarAjuste('pipeline');

  var relojRuta = null;
  function cargarElResto() {
    faltan().forEach(cargarAjuste);
    if (relojRuta) { clearInterval(relojRuta); relojRuta = null; }
  }
  if (faltan().length) {
    relojRuta = setInterval(function () {
      if (enConversacion()) DE_CONVERSACION.forEach(cargarAjuste);
      if (!faltan().length) cargarElResto();
    }, CADA_MS_RUTA);
    var cuandoLibre = function () {
      if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(cargarElResto, { timeout: ESPERA_LIBRE_MS });
      else setTimeout(cargarElResto, 300);
    };
    if (document.readyState === 'complete') cuandoLibre();
    else window.addEventListener('load', cuandoLibre, { once: true });
  }
})();
