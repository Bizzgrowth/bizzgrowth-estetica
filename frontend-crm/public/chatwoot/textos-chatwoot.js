/*
 * QA (#32 y #34): textos de Chatwoot que el negocio ve en una conversación y no le dicen nada, en español
 * llano. Lo carga `cargador.js` (el único script en `DASHBOARD_SCRIPTS`) al abrir una conversación. Sin fork de Chatwoot.
 *
 * Las notas de actividad («Asignado a Janet por Automation System via Reparto contact center», «… estableció la
 * prioridad a urgent»): sin referencias internas entre paréntesis («», «»…), «por el reparto
 *    automático», la prioridad en español y sin «(no borrar)» en el nombre del usuario del CRM.
 * Las ayudas (`title`) de cualquier elemento, p. ej. la descripción de una etiqueta («… La escribe el CRM.»):
 *    sin esas referencias.
 *  · El cuadro de respuesta fuera de las 24 horas de WhatsApp: el texto en inglés («You can only reply using a template
 *    message…») y el aviso rojo, que partía la frase y dejaba una «a» suelta antes de un enlace a una página en inglés:
 *    una sola frase corta y sin el enlace.
 *  · «Macros» (un nombre que nadie del negocio entiende) se llama «Acciones rápidas»: el título de la sección del panel
 *    de la conversación, la hoja del menú de Configuración, el título de su página y el buscador del selector «#». Solo
 *    los ven los usuarios técnicos (funciones-nativas.js las oculta a los demás y reconoce los dos nombres).
 *
 * Solo se cambia el texto que se ve (nunca los datos): Chatwoot lo vuelve a pintar a veces y aquí se vuelve a cambiar.
 * Lo que no se reconoce se queda como está. Las pruebas: frontend-crm/src/app/chatwoot-botones/textos-chatwoot.spec.ts.
 */
(function () {
  'use strict';
  if (window.__negocioTextosChatwoot) return;
  var yo = {};
  var w = window;
  w.__negocioTextosChatwoot = yo;
  var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : function (f) { return setTimeout(f, 16); };

  /** «», «», «», «», «»: referencias internas del proyecto. */
  var REFERENCIA = /\s*\((?:D|P|T|RN|HU)-[A-Z0-9-]*\d[a-z]?\)/g;
  var CON_REFERENCIA = ['D', 'P', 'T', 'RN', 'HU'].map(function (p) { return '[title*="(' + p + '-"]'; }).join(', ');
  var PRIORIDAD = { urgent: 'urgente', high: 'alta', medium: 'media', low: 'baja', none: 'ninguna' };
  var FUERA_DE_24H = 'Pasaron más de 24 horas desde su último mensaje: solo puedes responder con una plantilla.';
  /** Ayudas del cuadro de respuesta que Chatwoot (v4.17.1) deja en inglés aunque esté en español. */
  var AYUDAS = {
    'You can only reply using a template message due to 24-hour message window restriction': FUERA_DE_24H,
  };
  /** «Macros» con un nombre que se entiende (Chatwoot v4.17.1: CONVERSATION_SIDEBAR.ACCORDION.MACROS, SIDEBAR.MACROS y MACROS.HEADER). */
  var MACROS = 'Acciones rápidas';
  /** Dónde sale el título «Macros»: la sección del panel, la hoja del menú de Configuración y el título de su página. */
  var DONDE_MACROS = 'button.drag-handle h5, li[name="Settings Macros"] a, li[name="Settings Macros"] span, a[href$="/settings/macros"], h1, h2';
  /** El buscador del selector «#» (CONVERSATION.PICKER.MACRO.SEARCH_PLACEHOLDER) y el de la página (MACROS.SEARCH_PLACEHOLDER). */
  var BUSCAR_MACROS = /^\s*(?:search|buscar) macros(?:\.\.\.|…)?\s*$/i;
  var BUSCAR_ACCIONES = 'Buscar acciones rápidas';
  /** El aviso rojo de Chatwoot en español (su texto antes del enlace). */
  var AVISO_24H = /^\s*S[óo]lo puede responder a esta conversaci[óo]n usando una plantilla/i;

  /** El texto de una nota de actividad, en llano. Si no hay nada que cambiar, el mismo. */
  function actividad(t) {
    var n = String(t).replace(REFERENCIA, '');
    n = n.replace(/\s+por Automation System via (.+?)\s*$/i, function (m, regla) {
      return /^reparto\b/i.test(regla) ? ' por el reparto automático' : ' por la regla «' + regla + '»';
    });
    n = n.replace(/\bAutomation System\b/g, 'el sistema');
    n = n.replace(/(prioridad a) (urgent|high|medium|low|none)\b/i, function (m, a, p) { return a + ' ' + PRIORIDAD[p.toLowerCase()]; });
    n = n.replace(/\s*\(no borrar\)/gi, '');
    return n;
  }

  /** Los nodos de texto hijos directos: se cambia su valor y no se quitan (Vue los sigue teniendo como suyos). */
  function textosDe(el) {
    return Array.prototype.filter.call(el.childNodes, function (x) { return x.nodeType === 3; });
  }

  function revisarActividad() {
    var burbujas = document.querySelectorAll('[data-bubble-name="activity"]');
    for (var i = 0; i < burbujas.length; i++) {
      var b = burbujas[i];
      var spans = b.querySelectorAll('span');
      for (var k = 0; k < spans.length; k++) {
        var s = spans[k];
        textosDe(s).forEach(function (nodoTexto) {
          var t = nodoTexto.nodeValue || '';
          var n = actividad(t);
          if (n !== t) nodoTexto.nodeValue = n;
        });
        if (s.hasAttribute('title')) {
          var ti = s.getAttribute('title');
          var tn = actividad(ti);
          if (tn !== ti) s.setAttribute('title', tn);
        }
      }
      var c = b.getAttribute('content');
      if (c) {
        var cn = actividad(c);
        if (cn !== c) b.setAttribute('content', cn);
      }
    }
  }

  function revisarAyudas() {
    var conRef = document.querySelectorAll(CON_REFERENCIA);
    for (var i = 0; i < conRef.length; i++) {
      var t = conRef[i].getAttribute('title');
      var n = t.replace(REFERENCIA, '');
      if (n !== t) conRef[i].setAttribute('title', n);
    }
    var vacias = document.querySelectorAll('[data-placeholder]');
    for (var k = 0; k < vacias.length; k++) {
      var nueva = AYUDAS[String(vacias[k].getAttribute('data-placeholder') || '').trim()];
      if (nueva) vacias[k].setAttribute('data-placeholder', nueva);
    }
  }

  /** «Macros» como título, solo cuando es todo el texto del nodo (un mensaje o un nombre con esa palabra no se toca). */
  function revisarMacros() {
    var titulos = document.querySelectorAll(DONDE_MACROS);
    for (var i = 0; i < titulos.length; i++) {
      textosDe(titulos[i]).forEach(function (nodoTexto) {
        var t = nodoTexto.nodeValue || '';
        if (/^\s*Macros\s*$/.test(t)) nodoTexto.nodeValue = t.replace('Macros', MACROS);
      });
    }
    var buscadores = document.querySelectorAll('input[placeholder]');
    for (var k = 0; k < buscadores.length; k++) {
      if (BUSCAR_MACROS.test(buscadores[k].getAttribute('placeholder') || '')) buscadores[k].setAttribute('placeholder', BUSCAR_ACCIONES);
    }
  }

  function revisarAviso() {
    var avisos = document.querySelectorAll('.banner-message');
    for (var i = 0; i < avisos.length; i++) {
      var a = avisos[i];
      var textos = textosDe(a);
      var primero = textos.filter(function (x) { return /\S/.test(x.nodeValue || ''); })[0];
      if (!primero || !AVISO_24H.test(primero.nodeValue)) continue;
      primero.nodeValue = FUERA_DE_24H;
      // Sin el enlace a la página en inglés de WhatsApp (se esconde; el nodo sigue siendo de Vue).
      Array.prototype.forEach.call(a.querySelectorAll('a'), function (x) { x.style.display = 'none'; });
    }
  }

  function revisar() {
    if (w.__negocioTextosChatwoot !== yo) return;
    try {
      revisarActividad();
      revisarAyudas();
      revisarAviso();
      revisarMacros();
    } catch (e) {
      try { console.debug('[textos-chatwoot] ' + (e && e.message)); } catch (e2) { /* nada */ }
    }
  }

  var pendiente = false;
  var observador = new MutationObserver(function () {
    if (w.__negocioTextosChatwoot !== yo || pendiente) return;
    pendiente = true;
    raf(function () { pendiente = false; revisar(); });
  });
  observador.observe(document.body, {
    childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-placeholder', 'placeholder', 'title', 'content'],
  });
  /** Para las pruebas. */
  yo.detener = function () { observador.disconnect(); };
  yo.actividad = actividad;

  revisar();
})();
