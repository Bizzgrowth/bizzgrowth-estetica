/*
 * «las horas» de la lista de conversaciones de Chatwoot, dichas en palabras
 * Portado de abogados (`panel-incrustado/public/chatwoot/fechas-de-la-lista.js`,
 * que viene de una instalación real) con los nombres del negocio.
 *
 * Chatwoot pinta «2h • 7m»: cuándo se creó la conversación y cuándo fue su último mensaje
 * (`TimeAgo.vue` de v4.17.1, línea 117: `${createdAtTime} • ${lastActivityTime}` dentro de
 * `.text-xxs`, con `now`, `7m`, `2h`, `3d`, `1mo`, `1y` de `shortTimestamp`). Esto lo cambia por dos
 * renglones:
 *
 *     Último mensaje hace 7 min
 *     Creada hace 2 h
 *
 * El texto de Chatwoot no se toca: se esconde y se pinta el nuestro al lado. Chatwoot lo actualiza
 * cada minuto y el nuestro lo sigue; si se escribiera encima, el siguiente minuto lo pisaría. Lo
 * carga `cargador.js` (el único que está en `DASHBOARD_SCRIPTS`).
 */
(function () {
  'use strict';
  if (window.__negocioFechasLista) return;
  var yo = {};
  // La ventana de ESTA carga: el observador puede dispararse cuando el entorno ya se desmontó.
  var w = window;
  w.__negocioFechasLista = yo;
  var raf = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : function (f) { return setTimeout(f, 16); };

  var PAR = /^\s*(\S+(?:\s\S+)?)\s+•\s+(\S+(?:\s\S+)?)\s*$/;
  var CORTO = /^\s*(?:(now|ahora)|(\d+)\s*(mo|m|h|d|y))\s*$/i;
  var UNIDADES = { m: ['min', 'min'], h: ['h', 'h'], d: ['día', 'días'], mo: ['mes', 'meses'], y: ['año', 'años'] };

  /** «7m» → «hace 7 min»; «now» → «ahora mismo». Lo que no reconoce, tal cual. */
  function enPalabras(t) {
    var m = CORTO.exec(t);
    if (!m) return t.trim();
    if (m[1]) return 'ahora mismo';
    var n = Number(m[2]);
    var u = UNIDADES[m[3].toLowerCase()];
    return 'hace ' + n + ' ' + (n === 1 ? u[0] : u[1]);
  }

  function adornar(span) {
    var m = PAR.exec(span.textContent || '');
    if (!m) return;
    var nuestro = span.nextElementSibling;
    if (!nuestro || !nuestro.hasAttribute('data-negocio-fechas')) {
      nuestro = document.createElement('span');
      nuestro.setAttribute('data-negocio-fechas', '');
      // 8 px: 2 menos que el `text-xxs` (10 px) de Chatwoot; a 10 px los dos renglones montaban
      // sobre el nombre (medido en instalaciones reales).
      nuestro.style.cssText = 'display:flex;flex-direction:column;align-items:flex-end;white-space:nowrap;font-size:8px;line-height:1.3';
      span.parentNode.insertBefore(nuestro, span.nextSibling);
      span.style.display = 'none';
      // QA (#33): en la lista a lo ancho (sin conversación abierta) la hora va en una columna fija de
      // 4.375rem pensada para «2h • 7m»; nuestros dos renglones se salían por la izquierda y tapaban las etiquetas de la
      // fila. Ahí la columna toma el ancho de su texto (las etiquetas, que encogen, se apartan) y la letra es la de Chatwoot.
      var columna = span.parentNode && span.parentNode.parentNode;
      if (columna && columna.classList && columna.classList.contains('w-[4.375rem]')) {
        columna.style.width = 'auto';
        columna.style.minWidth = '4.375rem';
        nuestro.style.fontSize = '0.625rem';
        nuestro.style.lineHeight = '1.25';
      }
    }
    var renglones = ['Último mensaje ' + enPalabras(m[2]), 'Creada ' + enPalabras(m[1])];
    var clave = renglones.join('|');
    if (nuestro.getAttribute('data-texto') === clave) return;
    nuestro.setAttribute('data-texto', clave);
    nuestro.innerHTML = '';
    renglones.forEach(function (t) {
      var r = document.createElement('span');
      r.textContent = t;
      nuestro.appendChild(r);
    });
  }

  function revisar() {
    var spans = document.querySelectorAll('.text-xxs > span:first-child');
    for (var i = 0; i < spans.length; i++) adornar(spans[i]);
  }

  var pendiente = false;
  var observador = new MutationObserver(function () {
    if (w.__negocioFechasLista !== yo || pendiente) return;
    pendiente = true;
    raf(function () { pendiente = false; revisar(); });
  });
  observador.observe(document.body, { childList: true, subtree: true, characterData: true });
  /** Para las pruebas. */
  yo.detener = function () { observador.disconnect(); };

  revisar();
})();
