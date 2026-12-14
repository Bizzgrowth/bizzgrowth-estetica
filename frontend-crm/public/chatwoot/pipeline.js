/*
 * «Pipeline» dentro de Chatwoot, en el menú de Conversaciones, al nivel
 * de «Todas las conversaciones».: «una pestaña, así como la que ocultaste,
 * dentro de las conversaciones, que se llame Pipeline, semejante a este [la página «Pipeline
 * asesoras» del CRM]. Quiero un pipeline nativo». Lo carga `cargador.js` , el único
 * script en `DASHBOARD_SCRIPTS`. Sin fork de Chatwoot.
 *
 * Cómo convive con Chatwoot:
 * - La entrada es un `<li>` copiado de `li[name="All"]` (SidebarGroupLeaf.vue; medido en producción
 * los grupos con hijos son `div[name="Conversation"]`, las hojas `li[name=…]`), con un
 *   enlace a `#pipeline`. Pulsarla es una navegación a un fragmento: el navegador la apunta en el
 *   historial y Vue Router la recibe como un cambio de URL más (sin recargar).
 * - El tablero se ve mientras la URL termina en `#pipeline`: encima del área principal (`main`, al
 *   lado del menú), con los colores de Chatwoot (sus variables `--slate-*`, `--surface-1`… que
 *   cambian solas en modo oscuro). Pulsar otra entrada del menú cambia la URL y el tablero se va;
 *   atrás y adelante del navegador lo quitan y lo vuelven a poner.
 * - Pulsar una tarjeta abre su conversación con el enrutador de Chatwoot.
 *
 * Los datos y las reglas son los del CRM: `/api/chatwoot-botones/pipeline` (backend
 * `modulos/pipeline-chatwoot/`), con la sesión de Chatwoot de quien mira en `X-Cw-*`, que el CRM
 * comprueba contra Chatwoot. Aquí no hay ningún secreto: la sesión es la cookie `cw_d_session_info`
 * que escribe el propio Chatwoot. Mover usa las mismas reglas del panel, con auditoría.
 *
 * Falla cerrado: si el CRM no contesta al cargar, o dice que está apagado (`CRM_PIPELINE_CHATWOOT`),
 * no pone la entrada; si no encuentra dónde ponerla, tampoco. Lo dice con `console.debug`. Con el
 * tablero abierto, un fallo del CRM es un aviso corto en la vista. Nunca toca el DOM de Chatwoot
 * salvo para añadir su `<li>`. Las pruebas (frontend-crm/src/app/chatwoot-pipeline-nativo/
 * pipeline.spec.ts) imitan el DOM medido.
 */
(function () {
  'use strict';
  if (window.__negocioPipeline) return;

  var SRC = (document.currentScript && document.currentScript.src) || window.__negocioPipelineSrc || '';
  var API = '';
  var CRM = '';
  try {
    if (SRC) {
      API = new URL('/api/chatwoot-botones/pipeline', SRC).toString();
      CRM = new URL(SRC).origin;
    }
  } catch (e) {
    API = '';
  }
  if (!API) return;

  var FRAGMENTO = '#pipeline';
  var ID_MENU = 'negocio-pipeline-menu';
  var ID_VISTA = 'negocio-pipeline-vista';
  var ID_ESTILO = 'negocio-pipeline-estilo';
  var MARCA_RAIZ = 'data-negocio-pipeline';
  var RUTA_EDITAR = '/panel/pipeline-asesoras';
  /** los equipos son una vista del Pipeline del CRM (la ruta vieja /panel/equipos lleva al Pipeline). */
  var RUTA_EQUIPOS = '/panel/pipeline-asesoras?vista=equipos';
  /** Reintentos del primer estado si el CRM no contestó (no se insiste más rápido que esto). */
  var REINTENTOS_MS = [30000, 120000, 300000];
  /** Con el tablero abierto, cada cuánto se mira si la URL sigue en `#pipeline` (Vue Router no avisa de sus `pushState`). */
  var CADA_MS_URL = 200;
  /** PIPELINE-AUTO: con el tablero abierto, cada cuánto se vuelve a pedir (el CRM mueve tarjetas solo). */
  var CADA_MS_TABLERO = 20000;

  // PIPELINE-AUTO: desde ya no hay pestaña «Pipeline asesoras»; las personas entran solas.
  var TEXTO_DESCRIPCION =
    'Cada conversación activa aparece sola en su etapa y avanza a medida que se atiende. Si la mueves a mano, se queda donde la pongas.';
  var TEXTO_AUTOMATICA = 'Colocada automáticamente. Si la mueves, se queda donde la pongas.';
  var TEMPERATURA = { frio: 'Frío', tibio: 'Tibio', caliente: 'Caliente' };
  var EQUIPO = { contact_center: 'Contact center', recepcion: 'Recepción', aplicaciones: 'Aplicaciones', marketing: 'Marketing' };
  var NOTA_PROVISIONAL = 'Etapa provisional: puede cambiar cuando el negocio confirme sus etapas';

  var detenido = false;
  var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : function (f) { return setTimeout(f, 16); };
  var log = function (texto) { try { console.debug('[pipeline] ' + texto); } catch (e) { /* nada */ } };

  /** Lo que dijo el CRM y lo que se está haciendo. Nada se supone: se vuelve a pedir después de mover. */
  var e = {
    /** El CRM contestó el estado al menos una vez. */
    visto: false,
    activo: false,
    administrador: false,
    cuentaChatwoot: null,
    pipelines: [],
    aviso: '',
    seleccionado: null,
    tablero: null,
    cargando: false,
    error: '',
    mensaje: '',
    mensajeError: false,
    moviendo: null,
    destinos: {},
    pedido: 0,
    reintentos: 0,
    /** se está volviendo a pedir la lista porque el tablero elegido dio 404 (una vez, sin bucles). */
    sinPipeline: false,
  };

  // ───────────────────────────── sesión de Chatwoot y CRM ─────────────────────────────

  function sesion() {
    var m = document.cookie.match(/(?:^|;\s*)cw_d_session_info=([^;]*)/);
    if (!m) return null;
    try {
      var h = JSON.parse(decodeURIComponent(m[1]));
      return h && h['access-token'] && h.client && h.uid ? h : null;
    } catch (x) {
      return null;
    }
  }

  function leerRespuesta(r) {
    return r.text().then(function (t) {
      var j = {};
      try { j = t ? JSON.parse(t) : {}; } catch (x) { j = {}; }
      if (!r.ok) {
        var err = new Error(j.mensaje || j.error || j.message || 'error ' + r.status);
        err.status = r.status;
        throw err;
      }
      return j;
    });
  }

  /** El CRM (otro origen): la sesión va en X-Cw-*, sin cookies; el CRM la comprueba contra Chatwoot. */
  function crm(metodo, url, cuerpo) {
    var s = sesion();
    if (!s) return Promise.reject(new Error('sin sesión de Chatwoot'));
    var h = { 'X-Cw-Access-Token': s['access-token'], 'X-Cw-Client': s.client, 'X-Cw-Uid': s.uid };
    if (cuerpo !== undefined) h['Content-Type'] = 'application/json';
    return fetch(url, {
      method: metodo,
      headers: h,
      credentials: 'omit',
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    }).then(leerRespuesta);
  }

  function textoError(err) {
    if (!err) return 'Vuelve a intentarlo.';
    if (err.status === 401) return 'Tu sesión caducó. Recarga la página.';
    if (!err.status) return 'No pudimos conectar con el CRM. Vuelve a intentarlo en un momento.';
    return err.message;
  }

  // ───────────────────────────── estilos (una vez) ─────────────────────────────

  var V = '#' + ID_VISTA;
  var CSS = [
    V + ' { position: fixed; z-index: 30; box-sizing: border-box; overflow: auto; padding: 20px 24px 24px;' +
      ' background: rgb(var(--surface-1, 254 254 254)); color: rgb(var(--slate-12, 28 32 36)); font-size: 14px; line-height: 1.4; }',
    V + ' *, ' + V + ' *::before, ' + V + ' *::after { box-sizing: border-box; }',
    V + ' .cp-cabecera { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 12px 24px; margin-bottom: 16px; }',
    V + ' .cp-titulo { margin: 0; font-size: 20px; font-weight: 600; color: rgb(var(--slate-12, 28 32 36)); }',
    V + ' .cp-texto, ' + V + ' .cp-descripcion { margin: 4px 0 0; max-width: 48rem; font-size: 13px; color: rgb(var(--slate-11, 96 100 108)); }',
    V + ' .cp-acciones { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }',
    V + ' .cp-enlace, ' + V + ' .cp-boton { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px; border-radius: 8px;' +
      ' border: 1px solid rgb(var(--border-weak, 234 234 234)); background: rgb(var(--solid-1, 255 255 255)); color: rgb(var(--slate-12, 28 32 36));' +
      ' font: inherit; font-size: 13px; font-weight: 500; text-decoration: none; cursor: pointer; white-space: nowrap; }',
    V + ' .cp-enlace:hover, ' + V + ' .cp-boton:hover:not(:disabled) { background: rgba(var(--alpha-2, 196, 197, 198, 0.22)); }',
    V + ' .cp-boton:disabled { opacity: 0.55; cursor: default; }',
    V + ' a:focus-visible, ' + V + ' button:focus-visible, ' + V + ' select:focus-visible { outline: 2px solid rgb(var(--blue-9, 39 129 246)); outline-offset: 1px; }',
    V + ' .cp-barra { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px 20px; margin-bottom: 16px; }',
    V + ' .cp-campo { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: rgb(var(--slate-11, 96 100 108)); }',
    // F5: el aspecto de los desplegables es el común de cargador.js (`negocio-select`), a lo ancho de su campo.
    V + ' .cp-campo { min-width: min(16rem, 100%); }',
    V + ' .cp-aviso { margin: 0 0 12px; padding: 8px 12px; border-radius: 8px; font-size: 13px; background: rgb(var(--blue-3, 233 243 255)); color: rgb(var(--blue-11, 8 109 224)); }',
    V + ' .cp-aviso--error { background: rgb(var(--ruby-3, 254 234 237)); color: rgb(var(--ruby-11, 202 36 77)); }',
    V + ' .cp-aviso--exito { background: rgb(var(--teal-3, 224 248 243)); color: rgb(var(--teal-11, 0 133 115)); }',
    V + ' .cp-aviso strong { display: block; margin-bottom: 2px; }',
    V + ' .cp-aviso .cp-boton { margin-top: 8px; }',
    V + ' .cp-tablero { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(15rem, 1fr); gap: 16px; align-items: start; overflow-x: auto; padding-bottom: 8px; }',
    V + ' .cp-columna { min-width: 0; padding: 12px; border-radius: 12px; border: 1px solid rgb(var(--border-weak, 234 234 234)); background: rgba(var(--alpha-1, 215, 215, 215, 0.22)); }',
    V + ' .cp-columna__cabecera { display: flex; align-items: center; gap: 8px; padding-bottom: 8px; margin-bottom: 12px; border-bottom: 1px solid rgb(var(--border-weak, 234 234 234)); }',
    V + ' .cp-columna__titulo { margin: 0; font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }',
    V + ' .cp-color { flex: none; width: 10px; height: 10px; border-radius: 50%; }',
    V + ' .cp-provisional { padding: 0 8px; border: 1px dashed rgb(var(--amber-9, 255 197 61)); border-radius: 9999px; background: rgb(var(--amber-3, 255 247 194));' +
      ' color: rgb(var(--amber-11, 171 100 0)); font-size: 11px; font-weight: 700; letter-spacing: 0.03em; text-transform: uppercase; }',
    V + ' .cp-conteo { margin-left: auto; font-size: 13px; font-weight: 700; color: rgb(var(--slate-11, 96 100 108)); font-variant-numeric: tabular-nums; }',
    V + ' .cp-limite { margin: 0 0 8px; font-size: 12px; color: rgb(var(--slate-11, 96 100 108)); }',
    V + ' .cp-lista { display: flex; flex-direction: column; gap: 8px; margin: 0; padding: 0; list-style: none; }',
    V + ' .cp-tarjeta { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border-radius: 10px; border: 1px solid rgb(var(--border-weak, 234 234 234));' +
      ' background: rgb(var(--solid-1, 255 255 255)); }',
    V + ' .cp-tarjeta--enlace { cursor: pointer; }',
    V + ' .cp-tarjeta--enlace:hover { border-color: rgb(var(--slate-7, 205 206 214)); }',
    V + ' .cp-tarjeta__nombre { font-weight: 600; color: rgb(var(--slate-12, 28 32 36)); text-decoration: none; overflow-wrap: anywhere; }',
    V + ' .cp-tarjeta__nombre:hover { text-decoration: underline; }',
    V + ' .cp-tarjeta__datos { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 12px; color: rgb(var(--slate-11, 96 100 108)); }',
    V + ' .cp-temp { padding: 1px 8px; border-radius: 9999px; font-size: 12px; font-weight: 600; }',
    V + ' .cp-temp--frio { background: rgb(var(--blue-3, 233 243 255)); color: rgb(var(--blue-11, 8 109 224)); }',
    V + ' .cp-temp--tibio { background: rgb(var(--amber-3, 255 247 194)); color: rgb(var(--amber-11, 171 100 0)); }',
    V + ' .cp-temp--caliente { background: rgb(var(--ruby-3, 254 234 237)); color: rgb(var(--ruby-11, 202 36 77)); }',
    V + ' .cp-auto { padding: 0 6px; border: 1px solid rgb(var(--border-weak, 234 234 234)); border-radius: 9999px; font-size: 11px; color: rgb(var(--slate-10, 128 131 141)); }',
    V + ' .cp-mover { display: flex; gap: 6px; align-items: center; }',
    V + ' .cp-mover .cp-select { flex: 1; min-width: 0; }',
    V + ' .cp-vacia { padding: 12px; text-align: center; font-size: 13px; color: rgb(var(--slate-11, 96 100 108)); border: 1px dashed rgb(var(--border-weak, 234 234 234)); border-radius: 10px; }',
    V + ' .cp-hueso { height: 64px; border-radius: 10px; margin-bottom: 8px; background: rgba(var(--alpha-2, 196, 197, 198, 0.22)); }',
    V + ' .cp-vacio { padding: 32px 16px; text-align: center; color: rgb(var(--slate-11, 96 100 108)); }',
    V + ' .cp-vacio strong { display: block; margin-bottom: 4px; font-size: 15px; color: rgb(var(--slate-12, 28 32 36)); }',
    V + ' .cp-oculto { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }',
    // Con el tablero abierto, la entrada activa del menú es «Pipeline», no la que había debajo.
    'html[' + MARCA_RAIZ + '] aside li:not(#' + ID_MENU + ') > a.active { background: transparent !important; color: rgb(var(--slate-11, 96 100 108)) !important; }',
  ].join('\n');

  function asegurarEstilo() {
    if (document.getElementById(ID_ESTILO)) return;
    var st = document.createElement('style');
    st.id = ID_ESTILO;
    st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  // ───────────────────────────── ayudas del DOM ─────────────────────────────

  function el(etiqueta, clase, texto) {
    var n = document.createElement(etiqueta);
    if (clase) n.className = clase;
    if (texto !== undefined && texto !== null) n.textContent = texto;
    return n;
  }

  function prueba(n, nombre) {
    n.setAttribute('data-prueba', nombre);
    return n;
  }

  function boton(texto, alPulsar, nombre) {
    var b = el('button', 'cp-boton', texto);
    b.type = 'button';
    if (nombre) prueba(b, nombre);
    b.addEventListener('click', function (ev) { ev.preventDefault(); alPulsar(); });
    return b;
  }

  var ICONO_FUERA =
    '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"' +
    ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>';

  /** Un enlace al CRM, en una pestaña nueva. */
  function enlaceCrm(texto, ruta, nombre) {
    var a = prueba(el('a', 'cp-enlace'), nombre);
    a.href = CRM + ruta;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.title = texto + ' (en el CRM, en una pestaña nueva)';
    a.appendChild(document.createTextNode(texto));
    a.insertAdjacentHTML('beforeend', ICONO_FUERA);
    return a;
  }

  function modificado(ev) {
    return ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || (ev.button !== undefined && ev.button !== 0);
  }

  function colorSeguro(c) {
    return /^#[0-9a-fA-F]{6}$/.test(String(c || '')) ? c : '#64748b';
  }

  function dias(n) {
    if (!(n > 0)) return 'Hoy';
    return n === 1 ? '1 día' : n + ' días';
  }

  function fecha(iso) {
    try {
      return new Date(iso).toLocaleString('es-CO', { timeZone: (window.BIZZ_CONFIG && window.BIZZ_CONFIG.zonaHoraria) || 'America/Bogota', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch (x) {
      return String(iso || '');
    }
  }

  function buscar(lista, id) {
    for (var i = 0; i < (lista || []).length; i++) if (lista[i].id === id) return lista[i];
    return null;
  }

  // ───────────────────────────── navegación ─────────────────────────────

  function vistaPedida() {
    return window.location.hash === FRAGMENTO;
  }

  /** El enrutador de Chatwoot (Vue Router), si se deja ver; si no, `null`. */
  function routerDeChatwoot() {
    try {
      var raiz = document.getElementById('app');
      var app = raiz && raiz.__vue_app__;
      var r = app && app.config && app.config.globalProperties && app.config.globalProperties.$router;
      return r && typeof r.push === 'function' ? r : null;
    } catch (x) {
      return null;
    }
  }

  function cuentaChatwoot() {
    if (e.cuentaChatwoot) return String(e.cuentaChatwoot);
    var m = /^\/app\/accounts\/(\d+)/.exec(window.location.pathname);
    return m ? m[1] : null;
  }

  function rutaConversacion(id) {
    var cuenta = cuentaChatwoot();
    return cuenta && typeof id === 'number' && id > 0 && Math.floor(id) === id ? '/app/accounts/' + cuenta + '/conversations/' + id : null;
  }

  /** Abre una ruta de Chatwoot sin recargar: con su enrutador; si no se deja ver, como un «atrás» del navegador, que él también escucha. */
  function irA(ruta) {
    var r = routerDeChatwoot();
    if (r) {
      try {
        var p = r.push(ruta);
        if (p && typeof p.then === 'function') {
          p.then(sincronizar, function (err) { log('Chatwoot no abrió ' + ruta + ': ' + (err && err.message)); });
        }
        return;
      } catch (err) {
        log('el enrutador de Chatwoot falló (' + err.message + '): abro ' + ruta + ' sin él');
      }
    }
    try {
      window.history.pushState(null, '', ruta);
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    } catch (err) {
      window.location.assign(ruta);
      return;
    }
    sincronizar();
  }

  // ───────────────────────────── el menú ─────────────────────────────

  /** «Todas las conversaciones» (`li[name="All"]`), la del grupo `[name="Conversation"]` si hay varias. */
  function sitioDelMenu() {
    var hojas = document.querySelectorAll('aside li[name="All"]');
    var elegida = null;
    for (var i = 0; i < hojas.length; i++) {
      var grupo = hojas[i].parentElement && hojas[i].parentElement.closest('li');
      if (grupo && grupo.querySelector('[name="Conversation"]')) {
        elegida = hojas[i];
        break;
      }
      if (!elegida) elegida = hojas[i];
    }
    return elegida && elegida.parentElement ? { lista: elegida.parentElement, todas: elegida } : null;
  }

  var ICONO_MENU =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"' +
    ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 5v11"/><path d="M12 5v6"/><path d="M18 5v14"/></svg>';
  var CLASES_ACTIVA = ['text-n-slate-12', 'bg-n-alpha-2', 'active'];
  var CLASES_FUERA = ['router-link-active', 'router-link-exact-active'];

  function crearMenu(sitio) {
    var li = document.createElement('li');
    li.id = ID_MENU;
    li.setAttribute('name', 'NegocioPipeline');
    li.className = sitio.todas.className;
    var modelo = sitio.todas.querySelector('a');
    var a = document.createElement('a');
    a.href = FRAGMENTO;
    a.title = 'Pipeline';
    a.className = modelo ? modelo.className : 'flex h-8 items-center gap-2 px-2 py-1 rounded-lg';
    CLASES_ACTIVA.concat(CLASES_FUERA).forEach(function (c) { a.classList.remove(c); });
    a.innerHTML = '<span class="size-4 grid place-content-center rounded-full">' + ICONO_MENU + '</span><div class="flex-1 truncate min-w-0 text-sm"></div>';
    a.lastChild.textContent = 'Pipeline';
    a.addEventListener('click', function (ev) {
      if (modificado(ev)) return; // pestaña nueva: la abre el navegador, con el tablero
      if (vistaPedida()) {
        // Ya está abierto: no hay navegación, solo se actualiza.
        ev.preventDefault();
        refrescar();
      }
      // Si no, el enlace hace lo suyo: navegar a `#pipeline` (sin recargar).
    });
    li.appendChild(a);
    return li;
  }

  function pintarMenu(li, sitio) {
    var a = li.firstElementChild;
    var abierta = !!document.getElementById(ID_VISTA);
    CLASES_ACTIVA.forEach(function (c) {
      if (a.classList.contains(c) !== abierta) a.classList.toggle(c, abierta);
    });
    if (abierta) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
    // Grupo plegado: Chatwoot esconde sus hojas (v-show) salvo la activa; esta, igual que «Todas».
    var mostrar = abierta || sitio.todas.style.display !== 'none';
    var display = mostrar ? '' : 'none';
    if (li.style.display !== display) li.style.display = display;
  }

  var avisoSinMenu = false;
  function asegurarMenu() {
    var li = document.getElementById(ID_MENU);
    if (!e.activo || !sesion()) {
      if (li) li.remove();
      return;
    }
    var sitio = sitioDelMenu();
    if (!sitio) {
      if (!avisoSinMenu) log('no encuentro «Todas las conversaciones» en el menú (aside li[name="All"]): no pongo «Pipeline»');
      avisoSinMenu = true;
      return;
    }
    avisoSinMenu = false;
    if (!li) li = crearMenu(sitio);
    if (li.parentElement !== sitio.lista || li.previousElementSibling !== sitio.todas) sitio.lista.insertBefore(li, sitio.todas.nextSibling);
    pintarMenu(li, sitio);
  }

  // ───────────────────────────── la vista ─────────────────────────────

  /** El área principal de Chatwoot (Dashboard.vue: `<main>` junto al menú). */
  function principal() {
    return document.querySelector('aside ~ main') || document.querySelector('main');
  }

  function colocar(v) {
    var m = principal();
    var r = m ? m.getBoundingClientRect() : null;
    if (r && r.width > 0 && r.height > 0) {
      v.style.top = r.top + 'px';
      v.style.left = r.left + 'px';
      v.style.width = r.width + 'px';
      v.style.height = r.height + 'px';
      v.style.right = '';
      v.style.bottom = '';
      return;
    }
    // Sin `main` medible: a la derecha del menú, sin taparlo.
    var aside = document.querySelector('aside');
    var borde = aside ? aside.getBoundingClientRect().right : 0;
    v.style.top = '0';
    v.style.bottom = '0';
    v.style.right = '0';
    v.style.left = Math.max(0, borde) + 'px';
    v.style.width = '';
    v.style.height = '';
  }

  var relojUrl = null;
  var relojTablero = null;
  var medidor = null;

  function alRedimensionar() {
    var v = document.getElementById(ID_VISTA);
    if (v) colocar(v);
  }

  function abrirVista() {
    var v = document.createElement('div');
    v.id = ID_VISTA;
    v.setAttribute('role', 'region');
    v.setAttribute('aria-labelledby', 'cp-titulo');
    document.body.appendChild(v);
    colocar(v);
    relojUrl = setInterval(function () {
      if (!vistaPedida() || !sesion()) sincronizar();
    }, CADA_MS_URL);
    relojTablero = setInterval(sondearTablero, CADA_MS_TABLERO);
    window.addEventListener('resize', alRedimensionar);
    var m = principal();
    if (m && window.ResizeObserver) {
      medidor = new window.ResizeObserver(alRedimensionar);
      medidor.observe(m);
    }
    document.documentElement.setAttribute(MARCA_RAIZ, 'abierto');
    pintarVista();
    refrescar();
  }

  function cerrarVista() {
    var v = document.getElementById(ID_VISTA);
    if (v) v.remove();
    if (relojUrl) clearInterval(relojUrl);
    relojUrl = null;
    if (relojTablero) clearInterval(relojTablero);
    relojTablero = null;
    if (medidor) medidor.disconnect();
    medidor = null;
    window.removeEventListener('resize', alRedimensionar);
    document.documentElement.removeAttribute(MARCA_RAIZ);
    e.mensaje = '';
    e.destinos = {};
  }

  // ───────────────────────────── datos ─────────────────────────────

  function elegirPipeline() {
    var lista = e.pipelines;
    if (buscar(lista, e.seleccionado)) return;
    var activo = null;
    for (var i = 0; i < lista.length; i++) if (lista[i].activo) { activo = lista[i]; break; }
    e.seleccionado = (activo || lista[0] || {}).id || null;
  }

  var reintento = null;
  /** Lo que ve quien está en Chatwoot. Resuelve `true` si el CRM dijo que está encendido. */
  function cargarEstado() {
    if (detenido || !sesion()) return Promise.resolve(false);
    if (reintento) clearTimeout(reintento);
    reintento = null;
    return crm('GET', API).then(
      function (j) {
        e.reintentos = 0;
        if (!j || j.activo !== true) {
          if (e.activo || !e.visto) log('el CRM tiene el pipeline apagado (CRM_PIPELINE_CHATWOOT): no pongo «Pipeline»');
          e.activo = false;
          e.visto = true;
          sincronizar();
          return false;
        }
        e.activo = true;
        e.visto = true;
        e.administrador = !!j.administrador;
        e.cuentaChatwoot = j.cuentaChatwoot || null;
        e.pipelines = Array.isArray(j.pipelines) ? j.pipelines : [];
        e.aviso = j.aviso || '';
        e.error = '';
        elegirPipeline();
        sincronizar();
        return true;
      },
      function (err) {
        if (!e.activo) {
          log('el CRM no dio el estado del pipeline (' + err.message + '): no pongo «Pipeline»');
          var espera = REINTENTOS_MS[Math.min(e.reintentos, REINTENTOS_MS.length - 1)];
          e.reintentos++;
          if (!detenido) reintento = setTimeout(cargarEstado, espera);
        } else {
          log('el CRM no dio el estado del pipeline (' + err.message + ')');
          e.error = textoError(err);
          pintarVista();
        }
        return false;
      }
    );
  }

  function cargarTablero() {
    var id = e.seleccionado;
    var pedido = ++e.pedido;
    if (!id) {
      e.tablero = null;
      e.cargando = false;
      pintarVista();
      return Promise.resolve();
    }
    e.cargando = true;
    pintarVista();
    return crm('GET', API + '/' + encodeURIComponent(id) + '/tablero').then(
      function (t) {
        if (pedido !== e.pedido) return;
        e.tablero = t && Array.isArray(t.columnas) ? t : null;
        e.cargando = false;
        e.error = '';
        pintarVista();
      },
      function (err) {
        if (pedido !== e.pedido) return;
        // el pipeline ya no existe (se eliminó en el CRM) o ya no se ve. Se vuelve a pedir la lista y, si
        // ya no está en ella, se pasa a otro sin mostrar error; si sigue en la lista, el aviso de siempre.
        if (err.status === 404 && !e.sinPipeline) {
          e.sinPipeline = true;
          return cargarEstado().then(function () {
            e.sinPipeline = false;
            if (pedido !== e.pedido) return;
            if (e.seleccionado !== id) return cargarTablero();
            mostrarFalloTablero(id, err);
          });
        }
        mostrarFalloTablero(id, err);
      }
    );
  }

  function mostrarFalloTablero(id, err) {
    log('no se pudo cargar el tablero ' + id + ': ' + err.message);
    e.tablero = null;
    e.cargando = false;
    e.error = textoError(err);
    pintarVista();
  }

  /**
   * PIPELINE-AUTO: vuelve a pedir el tablero mientras está abierto. No repinta bajo la mano de quien está eligiendo a
   * dónde mover a alguien, ni con la pestaña oculta, ni con otra carga o un movimiento en curso.
   */
  function sondearTablero() {
    var v = document.getElementById(ID_VISTA);
    if (detenido || !v || document.hidden || e.cargando || e.moviendo !== null) return;
    if (Object.keys(e.destinos).some(function (k) { return !!e.destinos[k]; })) return;
    var activo = document.activeElement;
    if (activo && activo.tagName === 'SELECT' && v.contains(activo)) return;
    cargarTablero();
  }

  function refrescar() {
    return cargarEstado().then(function (ok) {
      if (ok && document.getElementById(ID_VISTA)) return cargarTablero();
      return null;
    });
  }

  /** Los otros pipelines activos del mismo tipo de persona, con etapas: llevarla allí la traslada (v-07), como en el panel. */
  function otrosPipelines() {
    var actual = e.tablero && e.tablero.pipeline;
    if (!actual) return [];
    return e.pipelines.filter(function (p) {
      return p.id !== actual.id && p.activo && p.tipoPersona === actual.tipoPersona && p.etapas && p.etapas.length > 0;
    });
  }

  function otrasEtapas(etapaId) {
    var actual = e.tablero && e.tablero.pipeline;
    return ((actual && actual.etapas) || []).filter(function (x) { return x.id !== etapaId; });
  }

  function mover(p, desdeEtapaId) {
    var actual = e.tablero && e.tablero.pipeline;
    var etapaId = e.destinos[p.id];
    var destino = null;
    [actual].concat(otrosPipelines()).forEach(function (q) {
      if (!destino && q && buscar(q.etapas, etapaId)) destino = q;
    });
    if (!actual || !destino || !etapaId || e.moviendo !== null) return;
    e.moviendo = p.id;
    e.mensaje = '';
    pintarVista();
    crm('POST', API + '/' + encodeURIComponent(destino.id) + '/mover', {
      persona: { tipo: p.tipo, id: p.id },
      etapaId: etapaId,
      desdeEtapaId: desdeEtapaId,
    })
      .then(
        function () {
          var etapa = buscar(destino.etapas, etapaId);
          var otro = destino.id !== actual.id ? ' en ' + destino.nombre + '; salió de ' + actual.nombre : '';
          e.mensaje = (p.nombre || 'La persona') + ' pasó a «' + (etapa ? etapa.nombre : 'otra etapa') + '»' + otro + '.';
          e.mensajeError = false;
        },
        function (err) {
          log('no se pudo mover a la persona ' + p.id + ': ' + err.message);
          e.mensaje = 'No pudimos moverla: ' + textoError(err);
          e.mensajeError = true;
        }
      )
      .then(function () {
        e.moviendo = null;
        delete e.destinos[p.id];
        return cargarTablero(); // dónde quedó se mide, no se supone
      });
  }

  // ───────────────────────────── pintar ─────────────────────────────

  function pintarVista() {
    var v = document.getElementById(ID_VISTA);
    if (!v) return;
    v.textContent = '';

    var cab = el('header', 'cp-cabecera');
    var textos = el('div');
    var titulo = el('h1', 'cp-titulo', 'Pipeline');
    titulo.id = 'cp-titulo';
    textos.appendChild(titulo);
    textos.appendChild(el('p', 'cp-texto', TEXTO_DESCRIPCION));
    cab.appendChild(textos);
    var acciones = el('div', 'cp-acciones');
    if (e.administrador) {
      acciones.appendChild(enlaceCrm('Abrir en el CRM', RUTA_EDITAR + (e.seleccionado ? '?pipeline=' + encodeURIComponent(e.seleccionado) : ''), 'editar-pipelines'));
      acciones.appendChild(enlaceCrm('Equipos', RUTA_EQUIPOS, 'equipos-acciones'));
    }
    acciones.appendChild(boton('Actualizar', refrescar, 'actualizar'));
    cab.appendChild(acciones);
    v.appendChild(cab);

    if (e.aviso) v.appendChild(prueba(el('p', 'cp-aviso', e.aviso), 'aviso'));
    if (e.error) {
      var fallo = prueba(el('div', 'cp-aviso cp-aviso--error'), 'error');
      fallo.setAttribute('role', 'alert');
      fallo.appendChild(el('strong', null, 'No pudimos cargar el pipeline'));
      fallo.appendChild(el('span', null, e.error));
      fallo.appendChild(el('br'));
      fallo.appendChild(boton('Reintentar', refrescar, 'reintentar'));
      v.appendChild(fallo);
    }
    var estado = prueba(el('p', e.mensaje ? 'cp-aviso ' + (e.mensajeError ? 'cp-aviso--error' : 'cp-aviso--exito') : 'cp-oculto', e.mensaje), 'mensaje');
    estado.setAttribute('role', 'status');
    v.appendChild(estado);

    if (e.pipelines.length > 0) v.appendChild(barra());

    if (e.cargando && !e.tablero) {
      var huesos = el('div', 'cp-tablero');
      huesos.setAttribute('aria-busy', 'true');
      for (var i = 0; i < 3; i++) {
        var col = el('section', 'cp-columna');
        col.appendChild(el('div', 'cp-hueso'));
        col.appendChild(el('div', 'cp-hueso'));
        huesos.appendChild(col);
      }
      v.appendChild(huesos);
      return;
    }
    if (e.error) return;
    if (e.pipelines.length === 0) {
      if (!e.aviso) v.appendChild(vacio('No hay pipelines', e.administrador ? 'Créalo en el CRM, en Pipeline → Nuevo pipeline.' : 'Los crea en el CRM quien configura el Pipeline.'));
      return;
    }
    var t = e.tablero;
    if (!t) return;
    if (t.columnas.length === 0) {
      v.appendChild(vacio('Este pipeline no tiene etapas', e.administrador ? 'Añádelas en el CRM, en Pipeline → Editar.' : 'Las añade quien administra el CRM.'));
      return;
    }
    var tablero = prueba(el('div', 'cp-tablero'), 'tablero');
    t.columnas.forEach(function (c) { tablero.appendChild(columna(c)); });
    v.appendChild(tablero);
  }

  function vacio(titulo, texto) {
    var d = prueba(el('div', 'cp-vacio'), 'vacio');
    d.appendChild(el('strong', null, titulo));
    d.appendChild(el('span', null, texto));
    return d;
  }

  function barra() {
    var b = el('div', 'cp-barra');
    var campo = el('label', 'cp-campo');
    campo.appendChild(el('span', null, 'Pipeline'));
    var sel = prueba(el('select', 'cp-select negocio-select'), 'elegir-pipeline');
    e.pipelines.forEach(function (p) {
      var op = el('option', null, p.nombre + ' · ' + (EQUIPO[p.equipo] || p.equipo) + ' · ' + (p.tipoPersona === 'lead' ? 'Leads' : 'Clientes') + (p.activo ? '' : ' (desactivado)'));
      op.value = p.id;
      op.selected = p.id === e.seleccionado;
      sel.appendChild(op);
    });
    sel.addEventListener('change', function () {
      e.seleccionado = sel.value;
      e.destinos = {};
      e.mensaje = '';
      e.tablero = null;
      cargarTablero();
    });
    campo.appendChild(sel);
    b.appendChild(campo);
    var actual = buscar(e.pipelines, e.seleccionado);
    if (actual && actual.descripcion) b.appendChild(prueba(el('p', 'cp-descripcion', actual.descripcion), 'descripcion'));
    return b;
  }

  function columna(c) {
    var s = prueba(el('section', 'cp-columna'), 'columna');
    s.setAttribute('data-etapa', c.etapa.id);
    s.setAttribute('aria-labelledby', 'cp-col-' + c.etapa.id);
    var cab = el('header', 'cp-columna__cabecera');
    var punto = el('span', 'cp-color');
    punto.setAttribute('aria-hidden', 'true');
    punto.style.backgroundColor = colorSeguro(c.etapa.color);
    cab.appendChild(punto);
    var h = el('h2', 'cp-columna__titulo', c.etapa.nombre);
    h.id = 'cp-col-' + c.etapa.id;
    cab.appendChild(h);
    if (c.etapa.provisional) {
      var chapa = prueba(el('span', 'cp-provisional', 'provisional'), 'provisional');
      chapa.title = NOTA_PROVISIONAL;
      cab.appendChild(chapa);
    }
    var conteo = prueba(el('span', 'cp-conteo', String(c.total)), 'conteo');
    conteo.appendChild(el('span', 'cp-oculto', ' personas'));
    cab.appendChild(conteo);
    s.appendChild(cab);
    var personas = Array.isArray(c.personas) ? c.personas : [];
    if (c.total > personas.length) s.appendChild(el('p', 'cp-limite', 'Se ven ' + personas.length + ' de ' + c.total + ': las que llevan más tiempo.'));
    var lista = el('ul', 'cp-lista');
    personas.forEach(function (p) { lista.appendChild(tarjeta(p, c.etapa.id)); });
    if (personas.length === 0) lista.appendChild(el('li', 'cp-vacia', 'Nadie en esta etapa.'));
    s.appendChild(lista);
    return s;
  }

  function tarjeta(p, etapaId) {
    var li = prueba(el('li', 'cp-tarjeta'), 'tarjeta');
    li.setAttribute('data-persona', p.id);
    var nombre = p.nombre || 'Sin nombre';
    var ruta = rutaConversacion(p.conversacion);
    var a = prueba(el('a', 'cp-tarjeta__nombre', nombre), 'abrir');
    if (ruta) {
      a.href = ruta;
      a.title = 'Abrir la conversación en Chatwoot';
      a.addEventListener('click', function (ev) {
        if (modificado(ev)) return;
        ev.preventDefault();
        ev.stopPropagation();
        irA(ruta);
      });
      li.className += ' cp-tarjeta--enlace';
      li.setAttribute('data-conversacion', String(p.conversacion));
      li.addEventListener('click', function (ev) {
        var t = ev.target;
        if (t && t.closest && (t.closest('.cp-mover') || t.closest('a'))) return;
        irA(ruta);
      });
    } else {
      // Sin conversación conocida en Chatwoot: su ficha en el CRM, en una pestaña nueva.
      a.href = CRM + (/^\/panel\//.test(String(p.rutaCrm || '')) ? p.rutaCrm : RUTA_EDITAR);
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = 'Sin conversación en Chatwoot: abre su ficha en el CRM';
    }
    li.appendChild(a);

    var datos = el('div', 'cp-tarjeta__datos');
    if (p.temperatura) datos.appendChild(prueba(el('span', 'cp-temp cp-temp--' + p.temperatura, TEMPERATURA[p.temperatura] || p.temperatura), 'temperatura'));
    var d = prueba(el('span', 'cp-dias', dias(p.diasEnEtapa)), 'dias');
    d.title = 'En esta etapa desde ' + fecha(p.desde);
    datos.appendChild(d);
    if (p.automatica === true) {
      var auto = prueba(el('span', 'cp-auto', 'auto'), 'automatica');
      auto.title = TEXTO_AUTOMATICA;
      datos.appendChild(auto);
    }
    li.appendChild(datos);

    var etapas = otrasEtapas(etapaId);
    var otros = otrosPipelines();
    if (etapas.length === 0 && otros.length === 0) return li;

    var caja = el('div', 'cp-mover');
    var id = 'cp-mover-' + p.id;
    var etiqueta = el('label', 'cp-oculto', 'Mover a ' + nombre);
    etiqueta.htmlFor = id;
    caja.appendChild(etiqueta);
    var sel = prueba(el('select', 'cp-select negocio-select'), 'mover-a');
    sel.id = id;
    var vacia = el('option', null, 'Mover a…');
    vacia.value = '';
    sel.appendChild(vacia);
    etapas.forEach(function (x) {
      var op = el('option', null, x.nombre);
      op.value = x.id;
      sel.appendChild(op);
    });
    otros.forEach(function (q) {
      var grupo = el('optgroup');
      grupo.label = 'A otro pipeline: ' + q.nombre;
      grupo.setAttribute('data-pipeline', q.id);
      q.etapas.forEach(function (x) {
        var op = el('option', null, x.nombre);
        op.value = x.id;
        grupo.appendChild(op);
      });
      sel.appendChild(grupo);
    });
    if (e.destinos[p.id]) sel.value = e.destinos[p.id];
    var b = boton(e.moviendo === p.id ? 'Moviendo…' : 'Mover', function () { mover(p, etapaId); }, 'mover');
    b.disabled = !sel.value || e.moviendo !== null;
    sel.addEventListener('change', function () {
      e.destinos[p.id] = sel.value;
      b.disabled = !sel.value || e.moviendo !== null;
    });
    sel.disabled = e.moviendo !== null;
    caja.appendChild(sel);
    caja.appendChild(b);
    li.appendChild(caja);
    return li;
  }

  // ───────────────────────────── vigilancia ─────────────────────────────

  function sincronizar() {
    if (detenido) return;
    asegurarEstilo();
    if (!sesion()) {
      if (document.getElementById(ID_VISTA)) cerrarVista();
      asegurarMenu();
      return;
    }
    var quiere = e.activo && vistaPedida();
    var v = document.getElementById(ID_VISTA);
    if (quiere && !v) abrirVista();
    else if (!quiere && v) cerrarVista();
    else if (v) colocar(v);
    asegurarMenu();
  }

  var pendiente = false;
  // Sin `attributes`: lo que este script escribe en atributos no lo vuelve a despertar (sin bucles).
  var observador = new MutationObserver(function () {
    if (pendiente || detenido) return;
    pendiente = true;
    raf(function () { pendiente = false; sincronizar(); });
  });
  observador.observe(document.body, { childList: true, subtree: true });

  var alCambiarUrl = function () { sincronizar(); };
  var alVolver = function () {
    if (document.getElementById(ID_VISTA) && e.moviendo === null && !e.cargando) refrescar();
  };
  window.addEventListener('hashchange', alCambiarUrl);
  window.addEventListener('popstate', alCambiarUrl);
  window.addEventListener('focus', alVolver);

  window.__negocioPipeline = {
    /** Para las pruebas y para volver a cargar el script sin recargar la página. */
    detener: function () {
      detenido = true;
      observador.disconnect();
      if (reintento) clearTimeout(reintento);
      cerrarVista();
      var li = document.getElementById(ID_MENU);
      if (li) li.remove();
      window.removeEventListener('hashchange', alCambiarUrl);
      window.removeEventListener('popstate', alCambiarUrl);
      window.removeEventListener('focus', alVolver);
    },
  };

  asegurarEstilo();
  cargarEstado();
})();
